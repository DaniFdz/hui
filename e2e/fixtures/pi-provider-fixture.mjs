#!/usr/bin/env node
/** Deterministic Anthropic-compatible provider for Browser E2E.
 * It is not a PI replacement: the real `pi --mode rpc` process talks to this
 * local provider, executes its real read tool and persists its real JSONL. */
import { appendFile, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { DICTATION_FIXTURE_KEY, DICTATION_FIXTURE_TEXT } from "./dictation-fixture.mjs";

let port = Number(process.env.HUI_E2E_PROVIDER_PORT ?? 43127);

/** What the export reviewer flags in fixture bots: a teammate's name, the repositories to watch and an approval rule. */
const REVIEW_PASSAGES = [
  { quote: "Pat Doe", group: "remove", reason: "A teammate's name.", replacement: "a teammate" },
  { quote: "acme/widgets", group: "ask", reason: "The owner's own repository.", label: "the repositories to watch", question: "Which repositories should I watch for pull requests?" },
  { quote: "Approve only when CI is green", group: "confirm", reason: "An approval rule.", question: "Should I approve only when CI is green, or do you want other rules?" },
];

const workspace = process.env.HUI_E2E_WORKSPACE;
const logFile = process.env.HUI_E2E_PROVIDER_LOG;
if (!workspace || !logFile) throw new Error("HUI_E2E_WORKSPACE and HUI_E2E_PROVIDER_LOG are required");

/** Dictation requests this provider has answered, and those that carried the models.json key as a bearer. */
const dictation = { requests: 0, authorized: 0 };
const replayWaiters = new Set();
const replayReadyWaiters = new Set();
/** Responses held so far, and who waits for a count of them: a resent request held again is told apart by count. */
let heldCount = 0;
/** Sessions E2E_FAIL_ONCE already failed, so a journey can watch its own retry answer. */
const failedOnce = new Set();
/** What follows a chosen tool call's result, by call id: E2E_SAY in the message that made the call chooses it. */
const afterCall = new Map();
const heldCountWaiters = new Set();
const signalReplayReady = () => {
  for (const ready of replayReadyWaiters) ready();
  replayReadyWaiters.clear();
};
const subagentSteeringWaiters = new Set();
let subagentParentWaiting = false;
const json = (response, status, body) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};
const event = (response, value) => response.write(`event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`);
const messageStart = (response, usage = undefined) => event(response, {
  type: "message_start",
  message: { id: `msg_${Date.now()}`, type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0, ...usage } },
});
const finish = (response, reason = "end_turn") => {
  event(response, { type: "message_delta", delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 1 } });
  event(response, { type: "message_stop" });
  response.end();
};
/** `holdAfterTokenMs` waits out the rest of the block after the token, so Durable's next progress commit carries the
 * token: a measured time to first token then has a real wait behind it, and the answer is not the first thing HUI
 * sees. Only the call that passes one awaits the promise. */
const text = (response, value, index = 0, holdAfterTokenMs = 0) => {
  event(response, { type: "content_block_start", index, content_block: { type: "text", text: "", citations: null } });
  event(response, { type: "content_block_delta", index, delta: { type: "text_delta", text: value } });
  const close = () => { event(response, { type: "content_block_stop", index }); };
  if (holdAfterTokenMs <= 0) { close(); return; }
  return new Promise((resolve) => setTimeout(() => { close(); resolve(); }, holdAfterTokenMs));
};
const toolUse = (response, id, name, input, index = 0) => {
  event(response, { type: "content_block_start", index, content_block: { type: "tool_use", id, name, input: {} } });
  event(response, { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
  event(response, { type: "content_block_stop", index });
};
const flattenedText = (value) => JSON.stringify(value ?? []);
/** An OptChat turn opens its first user message with the memory's view (one text block, or several where cache marks
 * split it); fixtures answer what follows it, never the summaries of earlier turns. */
const withoutView = (message) => {
  const content = Array.isArray(message?.content) ? message.content : undefined;
  if (content?.[0]?.type !== "text" || !String(content[0].text).startsWith("<chat>\n")) return message;
  const end = content.findIndex((block) => block?.type === "text" && String(block.text).endsWith("\n</chat>"));
  return end === -1 ? message : { ...message, content: content.slice(end + 1) };
};
/** Plain text of every tool result so far, so a multi-step fixture can reuse
 * refs from an earlier browser snapshot without JSON escaping. */
const toolResultTexts = (messages) => (Array.isArray(messages) ? messages : []).flatMap((message) =>
  (Array.isArray(message?.content) ? message.content : []).filter((block) => block?.type === "tool_result").map((block) =>
    typeof block.content === "string" ? block.content : Array.isArray(block.content) ? block.content.map((item) => item?.text ?? "").join("") : ""));
/** `E2E_BROWSER_SLOW` paces each browser step like a model that thinks for a
 * moment, so the chat's live browser preview can be observed mid-run. */
const browserPace = (body) => flattenedText(body.messages).includes("E2E_BROWSER_SLOW")
  ? new Promise((resolve) => setTimeout(resolve, 1_500))
  : Promise.resolve();
/** For an antibot check: a Cloudflare-shaped challenge document, served with the
 * vendor's own mitigation header, so a navigation reports a block instead of a page. */
const BROWSER_CHALLENGE_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Just a moment...</title>
</head>
<body>
  <h1>Just a moment...</h1>
  <noscript>Enable JavaScript and cookies to continue</noscript>
  <script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script>
</body>
</html>`;
const BROWSER_FIXTURE_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>HUI browser fixture</title>
  <style>
    body { margin: 0; font: 16px/1.5 system-ui, sans-serif; color: #1f2328; background: #f6f8fa; }
    main { max-width: 560px; margin: 48px auto; padding: 32px; border-radius: 12px; background: #fff; box-shadow: 0 1px 3px rgb(0 0 0 / 12%); }
    h1 { margin-top: 0; font-size: 28px; }
    label { display: block; margin: 20px 0 8px; font-weight: 600; }
    input { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid #d0d7de; border-radius: 6px; font: inherit; }
    button { margin-top: 16px; padding: 10px 18px; border: 0; border-radius: 6px; color: #fff; background: #0969da; font: inherit; cursor: pointer; }
    #greeting { min-height: 1.5em; margin: 20px 0 0; font-size: 20px; font-weight: 600; color: #1a7f37; }
  </style>
</head>
<body>
  <main>
    <h1>HUI browser fixture</h1>
    <p>Served by the deterministic E2E provider and driven by an agent through HUI's managed browser.</p>
    <label for="name">Name</label>
    <input id="name" autocomplete="off">
    <button type="button" id="greet">Greet</button>
    <p id="greeting" role="status"></p>
  </main>
  <script>
    document.getElementById("greet").addEventListener("click", () => {
      const name = document.getElementById("name").value;
      document.getElementById("greeting").textContent = "Hello, " + name + "! Rendered by page JavaScript.";
      console.log("greeted", name);
    });
  </script>
</body>
</html>`;
/** For an imported-login check: the request's own `Cookie` header decides the page's text, so an imported cookie the
 * managed browser sends is the only thing that turns "signed out" into "signed in". The decision is the server's, so the
 * page never holds a cookie's value and the fixture never echoes one. */
const COOKIE_FIXTURE_PAGE = (signedIn) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>HUI cookie fixture</title>
  <style>body { margin: 48px; font: 18px/1.5 system-ui, sans-serif; }</style>
</head>
<body>
  <p>${signedIn ? "signed in" : "signed out"}</p>
</body>
</html>`;
/** For a frame check: a same-origin frame and one from another origin, each with a button. */
const FRAME_FIXTURE_PAGE = (crossOrigin) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>HUI frame fixture</title>
<style>body{margin:0;font:16px/1.5 system-ui,sans-serif} iframe{width:100%;height:180px;border:0} button{padding:8px 14px}</style></head>
<body>
  <h1>HUI frame fixture</h1>
  <iframe src="/browser-frame-inner" title="Same frame"></iframe>
  <iframe src="${crossOrigin}/browser-frame-inner" title="Cross frame"></iframe>
</body>
</html>`;
const FRAME_INNER_PAGE = (label) => `<!doctype html><title>${label}</title>
  <button onclick="document.getElementById('out').textContent = '${label} clicked'">${label} button</button>
  <p id="out">idle</p>`;

/** For a handoff check: the Name field sits at the viewport's centre, so the
 * operator's click on the middle of the live view lands on it; Greet follows it. */
const HANDOFF_FIXTURE_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>HUI handoff fixture</title>
  <style>
    body { margin: 0; font: 16px/1.5 system-ui, sans-serif; color: #1f2328; background: #f6f8fa; }
    header { padding: 24px 32px; }
    h1 { margin: 0 0 4px; font-size: 22px; }
    header p { margin: 0; }
    /* The field's centre is the viewport's centre: a click on the middle of the
       live view lands in it, which is where a person would click anyway. */
    label { position: fixed; left: 50%; top: calc(50% - 54px); transform: translateX(-50%); font-weight: 600; }
    input { position: fixed; left: 50%; top: 50%; width: 320px; height: 48px; box-sizing: border-box; transform: translate(-50%, -50%); padding: 12px; border: 1px solid #d0d7de; border-radius: 6px; background: #fff; font: inherit; }
    button { position: fixed; left: 50%; top: calc(50% + 42px); transform: translateX(-50%); padding: 10px 18px; border: 0; border-radius: 6px; color: #fff; background: #0969da; font: inherit; cursor: pointer; }
    #greeting { position: fixed; left: 50%; top: calc(50% + 108px); transform: translateX(-50%); min-height: 1.5em; margin: 0; font-size: 18px; font-weight: 600; color: #1a7f37; }
  </style>
</head>
<body>
  <header>
    <h1>HUI handoff fixture</h1>
    <p>Only a person can finish this page.</p>
  </header>
  <label for="name">Name</label>
  <input id="name" autocomplete="off">
  <button type="button" id="greet">Greet</button>
  <p id="greeting" role="status"></p>
  <script>
    document.getElementById("greet").addEventListener("click", () => {
      const name = document.getElementById("name").value;
      document.getElementById("greeting").textContent = "Hello, " + name + "! Typed by the operator.";
      console.log("greeted", name);
    });
  </script>
</body>
</html>`;

/** A scrollable takeover page: title markers expose what the remote page actually received. */
const SCROLL_TAKEOVER_FIXTURE_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>scroll 0 clicks 0 selected 0 menus 0</title>
<style>
  body { margin: 0; height: 4000px; font: 24px system-ui; }
  #link, #selectable { position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); white-space: nowrap; }
  #selectable { visibility: hidden; margin: 0; }
</style></head><body>
<a id="link" href="#clicked">Scroll over this link</a>
<p id="selectable">Select this fixture text with one finger</p>
<script>
  let clicks = 0;
  let menus = 0;
  const link = document.getElementById("link");
  const selectable = document.getElementById("selectable");
  function report(ack = false) {
    document.title = (ack ? "ack " : "") + "scroll " + Math.round(scrollY) + " clicks " + clicks + " selected " + String(getSelection()).length + " menus " + menus;
    location.hash = document.title.replace(/ /g, "-");
  }
  link.addEventListener("click", event => { event.preventDefault(); clicks++; report(); });
  link.addEventListener("contextmenu", event => { event.preventDefault(); menus++; report(); });
  // The key is an ordered marker after the operator releases the pointer; its report exposes any late click.
  addEventListener("keydown", event => { if (event.key === "a") report(true); });
  addEventListener("scroll", () => { if (scrollY > 0) { link.style.visibility = "hidden"; selectable.style.visibility = "visible"; } report(); });
  document.addEventListener("selectionchange", () => report());
</script></body></html>`;

/** For a takeover check: a link at the top, a Name field at 40% and a Password field at 60% of the 1280x800
 * viewport. Every handler reports only a word and a length in the title and the status line, never the value. */
const TAKEOVER_FIXTURE_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>HUI takeover fixture</title>
  <style>
    body { margin: 0; font: 16px/1.5 system-ui, sans-serif; color: #1f2328; background: #f6f8fa; }
    #next { display: block; height: 80px; line-height: 80px; text-align: center; background: #0969da; color: #fff; font-weight: 600; }
    input { position: fixed; left: 50%; width: 320px; height: 48px; box-sizing: border-box; transform: translateX(-50%); padding: 12px; border: 1px solid #d0d7de; border-radius: 6px; background: #fff; font: inherit; }
    #name { top: calc(30% - 24px); }
    #password { top: calc(75% - 24px); }
    #selectable { position: fixed; left: 50%; top: 50%; transform: translate(-50%, -50%); margin: 0; font-size: 22px; }
    #report { position: fixed; left: 12px; bottom: 12px; margin: 0; color: #57606a; }
  </style>
</head>
<body>
  <a id="next" href="/browser-fixture">Next page</a>
  <input id="name" aria-label="Name" autocomplete="off">
  <input id="password" aria-label="Password" type="password" autocomplete="off">
  <p id="selectable">Copy this fixture text.</p>
  <p id="report" role="status">idle</p>
  <script>
    const name = document.getElementById("name");
    const password = document.getElementById("password");
    const report = (text) => {
      document.getElementById("report").textContent = text;
      document.title = "HUI takeover fixture (" + text + ")";
      // A same-document navigation HUI's live view already reports; the page title alone is not broadcast.
      location.hash = text.replace(/ /g, "-");
    };
    name.addEventListener("focus", () => report("focused"));
    name.addEventListener("input", () => report("typed " + name.value.length));
    password.addEventListener("focus", () => report("password focused"));
    password.addEventListener("input", () => report("pasted " + password.value.length));
    let menuUntil = 0;
    document.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      menuUntil = Date.now() + 1_000;
      report("menu");
    });
    document.addEventListener("selectionchange", () => {
      const selected = String(document.getSelection ? document.getSelection().toString() : "");
      if (selected && Date.now() >= menuUntil) report("selected " + selected.length);
    });
  </script>
</body>
</html>`;

/** For a stored-secret check: a password field and a submit that reports its length only. */
const SECRET_FIXTURE_PAGE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>HUI secret fixture</title>
  <style>
    body { margin: 0; font: 16px/1.5 system-ui, sans-serif; color: #1f2328; background: #f6f8fa; }
    main { max-width: 420px; margin: 48px auto; padding: 24px; border-radius: 12px; background: #fff; box-shadow: 0 1px 3px rgb(0 0 0 / 12%); }
    h1 { margin: 0 0 16px; font-size: 22px; }
    label { display: block; margin: 0 0 6px; font-weight: 600; }
    input { width: 100%; box-sizing: border-box; padding: 12px; border: 1px solid #d0d7de; border-radius: 6px; font: inherit; }
    button { margin-top: 12px; padding: 10px 18px; border: 0; border-radius: 6px; color: #fff; background: #0969da; font: inherit; cursor: pointer; }
    #out { min-height: 1.5em; margin: 16px 0 0; font-weight: 600; color: #1a7f37; }
  </style>
</head>
<body>
  <main>
    <h1>Sign in</h1>
    <label for="password">Password</label>
    <input id="password" type="password" autocomplete="off">
    <button type="button" id="sign-in">Sign in</button>
    <p id="out" role="status"></p>
  </main>
  <script>
    document.getElementById("sign-in").addEventListener("click", () => {
      const length = document.getElementById("password").value.length;
      document.getElementById("out").textContent = "signed in with " + length + " characters";
    });
  </script>
</body>
</html>`;

/** A small built-in widget for show_widget checks. */
const COUNTER_WIDGET = `<div id="counter" class="row">
<style>#counter{gap:12px}#counter output{min-width:3ch;font:600 22px/1 var(--font-mono);color:var(--text-strong)}</style>
<button type="button" class="primary" id="counter-add">Add one</button>
<output id="counter-value" aria-live="polite">0</output>
<span class="muted">Clicks stay inside the sandbox.</span>
<script>
let count = 0;
document.getElementById("counter-add").addEventListener("click", () => {
  count += 1;
  document.getElementById("counter-value").textContent = String(count);
});
</script>
</div>`;
const optionalFile = (path) => readFile(path, "utf8").catch(() => undefined);
const toolResultFrom = (message) => {
  const blocks = Array.isArray(message?.content) ? message.content : [];
  const block = blocks.find((item) => item?.type === "tool_result");
  if (!block) return undefined;
  const content = typeof block.content === "string"
    ? block.content
    : Array.isArray(block.content)
      ? block.content.map((item) => item?.text ?? "").join("")
      : "";
  let result;
  try { result = JSON.parse(content); } catch { result = content; }
  return { id: block.tool_use_id, result };
};

/** True once POST /control/release-replay frees the response, false if the
 * client disconnected first (an abort). */
const heldUntilRelease = (response) => new Promise((resolve) => {
  heldCount += 1;
  for (const waiter of heldCountWaiters) waiter();
  const release = () => {
    replayWaiters.delete(release);
    response.off("close", disconnected);
    resolve(true);
  };
  const disconnected = () => {
    replayWaiters.delete(release);
    resolve(false);
  };
  replayWaiters.add(release);
  response.once("close", disconnected);
  signalReplayReady();
});

let frameOrigin = "";
const frameServer = createServer((_request, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  response.end(FRAME_INNER_PAGE("Cross"));
});
frameServer.listen(0, "127.0.0.1", () => {
  frameOrigin = `http://127.0.0.1:${frameServer.address().port}`;
});

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${port}`);
  if (request.method === "GET" && url.pathname === "/health") return json(response, 200, { ok: true });
  if (request.method === "GET" && url.pathname === "/browser-fixture") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return response.end(BROWSER_FIXTURE_PAGE);
  }
  if (request.method === "GET" && url.pathname === "/browser-challenge-fixture") {
    response.writeHead(403, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "cf-mitigated": "challenge" });
    return response.end(BROWSER_CHALLENGE_PAGE);
  }
  if (request.method === "GET" && url.pathname === "/browser-cookie-fixture") {
    const signedIn = (request.headers.cookie ?? "").split(";").some((pair) => pair.split("=")[0]?.trim() === "hui_import");
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return response.end(COOKIE_FIXTURE_PAGE(signedIn));
  }
  if (request.method === "GET" && url.pathname === "/browser-handoff-fixture") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return response.end(HANDOFF_FIXTURE_PAGE);
  }
  if (request.method === "GET" && url.pathname === "/browser-scroll-takeover-fixture") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return response.end(SCROLL_TAKEOVER_FIXTURE_PAGE);
  }
  if (request.method === "GET" && url.pathname === "/browser-takeover-fixture") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return response.end(TAKEOVER_FIXTURE_PAGE);
  }
  if (request.method === "GET" && url.pathname === "/browser-annotate-fixture") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return response.end(`<!doctype html><title>HUI annotate fixture</title>
      <h1>HUI annotate fixture</h1>
      <p id="note">unchanged</p>
      <button id="save">Save draft</button>
      <button id="send">Send</button>
      <a href="#details">Open details</a>
      <script>
        document.getElementById("save").addEventListener("click", () => {
          document.getElementById("note").textContent = "clicked";
        });
      </script>`);
  }
  if (request.method === "GET" && url.pathname === "/browser-storage-fixture") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return response.end(`<!doctype html><title>HUI storage fixture</title>
      <h1>HUI storage fixture</h1>
      <p>The page keeps a cookie and some storage it never shows.</p>
      <script>
        document.cookie = "sid=cookie-secret-fixture; path=/";
        document.cookie = "theme=light; path=/";
        localStorage.setItem("draft", "draft-secret-fixture");
        sessionStorage.setItem("tab-token", "tab-secret-fixture");
      </script>`);
  }
  if (request.method === "GET" && url.pathname === "/browser-perf-fixture") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return response.end(`<!doctype html><title>HUI performance fixture</title>
      <h1>HUI performance fixture</h1>
      <div id="rows"></div>
      <script>
        const rows = document.getElementById("rows");
        for (let index = 0; index < 250; index += 1) {
          const row = document.createElement("div");
          row.textContent = "row " + index;
          rows.append(row);
        }
      </script>`);
  }
  if (request.method === "GET" && url.pathname === "/browser-upload-fixture") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return response.end(`<!doctype html><title>HUI upload fixture</title>
      <h1>HUI upload fixture</h1>
      <input id="doc" type="file" aria-label="Attach document">
      <p id="picked">nothing picked</p>
      <script>
        document.getElementById("doc").addEventListener("change", (event) => {
          document.getElementById("picked").textContent = "picked: " + [...event.target.files].map((file) => file.name).join(", ");
        });
      </script>`);
  }
  if (request.method === "GET" && url.pathname === "/browser-diff-fixture") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return response.end(`<!doctype html><title>HUI diff fixture</title>
      <h1>HUI diff fixture</h1>
      <p id="count">2 items</p>
      <button id="add">Add item</button>
      <button id="confirm" hidden>Confirm</button>
      <script>
        document.getElementById("add").onclick = () => {
          document.getElementById("count").textContent = "3 items";
          document.getElementById("confirm").hidden = false;
        };
        document.getElementById("confirm").onclick = () => {
          document.getElementById("count").textContent = "confirmed";
        };
      </script>`);
  }
  if (request.method === "GET" && url.pathname === "/browser-network-fixture") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return response.end(`<!doctype html><title>HUI network fixture</title>
      <h1>HUI network fixture</h1>
      <p id="out">loading</p>
      <script>
        Promise.all([
          fetch("/browser-network-api?token=fixture-secret", { headers: { authorization: "Bearer fixture-secret" } }),
          fetch("/browser-network-missing"),
        ]).then(() => { document.getElementById("out").textContent = "fetched"; });
      </script>`);
  }
  if (request.method === "GET" && url.pathname === "/browser-network-api") {
    response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    return response.end(JSON.stringify({ ok: true }));
  }
  if (request.method === "GET" && url.pathname === "/browser-network-missing") {
    response.writeHead(404, { "content-type": "text/plain" });
    return response.end("missing");
  }
  if (request.method === "GET" && url.pathname === "/browser-frame-fixture") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return response.end(FRAME_FIXTURE_PAGE(frameOrigin));
  }
  if (request.method === "GET" && url.pathname === "/browser-frame-inner") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return response.end(FRAME_INNER_PAGE("Same"));
  }
    if (request.method === "GET" && url.pathname === "/browser-secret-fixture") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return response.end(SECRET_FIXTURE_PAGE);
  }
  if (request.method === "GET" && url.pathname === "/control/wait-subagent-parent") {
    subagentParentWaiting = true;
    const release = () => json(response, 200, { command: "released" });
    replayWaiters.add(release);
    request.on("close", () => replayWaiters.delete(release));
    for (const complete of subagentSteeringWaiters) complete();
    subagentSteeringWaiters.clear();
    return;
  }
  if (request.method === "GET" && url.pathname === "/control/wait-command") {
    const release = () => json(response, 200, { command: "released" });
    replayWaiters.add(release);
    signalReplayReady();
    request.on("close", () => replayWaiters.delete(release));
    return;
  }
  if (request.method === "GET" && url.pathname === "/control/wait-replay-ready") {
    const ready = () => json(response, 200, { ready: true });
    if (replayWaiters.size > 0) return ready();
    replayReadyWaiters.add(ready);
    request.on("close", () => replayReadyWaiters.delete(ready));
    return;
  }
  if (request.method === "GET" && url.pathname === "/control/wait-held") {
    const count = Number(url.searchParams.get("count") ?? 1);
    const check = () => {
      if (heldCount < count) return;
      heldCountWaiters.delete(check);
      json(response, 200, { held: heldCount });
    };
    heldCountWaiters.add(check);
    request.on("close", () => heldCountWaiters.delete(check));
    return check();
  }
  if (request.method === "POST" && url.pathname === "/control/release-replay") {
    for (const release of replayWaiters) release();
    replayWaiters.clear();
    return json(response, 200, { ok: true });
  }
  if (request.method === "GET" && url.pathname === "/control/dictation") return json(response, 200, dictation);
  // An OpenAI-compatible transcription: a multipart upload with a `file` part, answered with one fixed sentence.
  if (request.method === "POST" && (url.pathname === "/audio/transcriptions" || url.pathname === "/v1/audio/transcriptions")) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const upload = Buffer.concat(chunks);
    dictation.requests += 1;
    if (request.headers.authorization !== `Bearer ${DICTATION_FIXTURE_KEY}`) return json(response, 401, { error: { message: "fixture provider: wrong API key" } });
    dictation.authorized += 1;
    const multipart = String(request.headers["content-type"] ?? "").startsWith("multipart/form-data");
    if (!multipart || !upload.includes('name="file"')) return json(response, 400, { error: { message: "fixture provider: a multipart upload with a file is required" } });
    return json(response, 200, { text: DICTATION_FIXTURE_TEXT });
  }
  if (request.method !== "POST" || url.pathname !== "/v1/messages") {
    process.stderr.write(`HUI E2E provider rejected ${request.method} ${url.pathname}\n`);
    return json(response, 404, { error: "not found" });
  }

  // Opt-in credential check, e.g. to prove a remote worker got the key.
  const requiredKey = process.env.HUI_E2E_PROVIDER_KEY;
  if (requiredKey && request.headers["x-api-key"] !== requiredKey) {
    return json(response, 401, { type: "error", error: { type: "authentication_error", message: "fixture provider: wrong API key" } });
  }
  // Opt-in OpenCode routing check: OpenCode rejects a request without its session header.
  const opencodeSession = request.headers["x-opencode-session"];
  if (process.env.HUI_E2E_PROVIDER_OPENCODE === "1" && opencodeSession === undefined) {
    return json(response, 400, { type: "MissingSessionID", message: "Request is missing x-opencode-session and cannot be routed efficiently." });
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  // A fixture provider whose x-client-session-id header interpolates `${PI_CLIENT_SESSION_ID}`
  // logs the identity HUI resolved for the request.
  const clientSessionId = request.headers["x-client-session-id"];
  // And one with an x-e2e-token header logs that, e.g. to prove a remote worker got it.
  const header = request.headers["x-e2e-token"];
  await appendFile(logFile, `${JSON.stringify({ ...body, ...(clientSessionId === undefined ? {} : { clientSessionId }), ...(header === undefined ? {} : { header }), ...(opencodeSession === undefined ? {} : { opencodeSession }) })}\n`, "utf8");
  const source = flattenedText(withoutView(body.messages?.at(-1)));
  const latestToolResult = toolResultFrom(body.messages?.at(-1));
  const naming = source.includes("Generate a concise session title") || source.includes("Name this coding-agent session");

  // OptChat's compactor: one short kind-tagged line per step, naming the step's first marker. A message holding
  // E2E_HOLD_MEMORY waits for POST /control/release-replay; E2E_OVERSIZE_MEMORY gets one line over the limit first.
  if (flattenedText(body.system).includes("You write the memory of")) {
    const blocks = Array.isArray(body.messages?.at(-1)?.content) ? body.messages.at(-1).content : [];
    const step = String(blocks.at(-1)?.text ?? "");
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    messageStart(response);
    if (step.startsWith("That line is ")) { text(response, "FIXTURE_MEMORY retried, now short"); return finish(response); }
    // After the ruler paragraph and the instruction: the message, or the two lines to merge.
    const input = step.split("\n").slice(4).join("\n");
    const marker = /\b(?:E2E|OPT)_[A-Z0-9_]+/u.exec(input)?.[0] ?? "lines";
    const compress = step.includes("\nCompress this message into one line");
    if (compress && input.includes("E2E_HOLD_MEMORY") && !(await heldUntilRelease(response))) return;
    if (compress && input.includes("E2E_OVERSIZE_MEMORY")) { text(response, `FIXTURE_MEMORY ${"oversize ".repeat(70)}`); return finish(response); }
    text(response, compress ? `${input.slice(0, input.indexOf(":"))}: FIXTURE_MEMORY ${marker}` : `FIXTURE_MEMORY merged ${marker}`);
    return finish(response);
  }
  // A recovery turn ("The previous run was interrupted while handling this request: …") quotes the request the
  // interrupted run was answering, so the markers below must not fail it a second time: it answers the continuation.
  const recovering = source.includes("The previous run was interrupted while handling this request:");
  // PI retries 5xx answers and messages that look transient, so E2E_ERROR_LONG fails at once with a 400, and its
  // message is longer than the run error card's summary, so the card offers Details.
  if (!recovering && source.includes("E2E_ERROR_LONG")) return json(response, 400, { type: "error", error: { type: "invalid_request_error",
    message: `fixture provider error: ${"the fixture refuses this request on purpose; ".repeat(4)}see the fixture for why` } });
  // E2E_ERROR_QUOTA fails at once with a 400 whose message names the quota, as a provider out of credits does, so a
  // routine's run records the rate-limit kind that needs the operator.
  if (!recovering && source.includes("E2E_ERROR_QUOTA")) return json(response, 400, { type: "error", error: { type: "invalid_request_error",
    message: "fixture quota exhausted: the fixture's plan has no credits left" } });
  // E2E_CAPACITY is a provider 429 that asks for a retry, as OpenCode Go does when its upstream cell is full.
  if (!recovering && source.includes("E2E_CAPACITY") && body.model === "fixture") {
    response.writeHead(429, { "content-type": "application/json", "retry-after": "0" });
    response.end(JSON.stringify({ type: "server_error", message: "Upstream request failed: [prefill_cap_refused] the cell is at capacity; retry shortly (after 1 s)" }));
    return;
  }
  // E2E_OVERFLOW overflows the context window until PI's summary is in the request, so PI compacts and retries the turn.
  if (!recovering && source.includes("E2E_OVERFLOW") && !flattenedText(body.messages).includes("FIXTURE_SUMMARY") && !flattenedText(body.system).includes("context summarization assistant")) {
    return json(response, 400, { type: "error", error: { type: "invalid_request_error", message: "prompt is too long: 213462 tokens > 200000 maximum" } });
  }
  // E2E_TOO_LONG is Amazon Bedrock's bare refusal of a request past the size the provider takes: it names neither the
  // images nor a limit, so only the history's own images can be what filled it.
  if (!recovering && source.includes("E2E_TOO_LONG")) {
    return json(response, 400, { type: "error", error: { type: "invalid_request_error", message: "Input is too long." } });
  }
  // E2E_ERROR fails the request with a retryable 500 from the fixture provider.
  if (!recovering && source.includes("E2E_ERROR")) return json(response, 500, { type: "error", error: { type: "api_error", message: "fixture provider error" } });
  // E2E_FAIL_ONCE fails the first run of each session that mentions it, so a journey can watch a recovered run
  // finish. It is an expired key rather than E2E_ERROR's retryable 500, because the run has to fail, not be retried.
  const failKey = clientSessionId ?? source;
  if (!naming && source.includes("E2E_FAIL_ONCE") && !failedOnce.has(failKey)) {
    failedOnce.add(failKey);
    return json(response, 401, { type: "error", error: { type: "authentication_error", message: "fixture provider: the API key expired" } });
  }

  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
  // A test can give PI prompt-cache counts: E2E_CACHE:<read>:<write> credits those tokens to this request.
  const cache = /E2E_CACHE:(\d+):(\d+)/u.exec(source);
  messageStart(response, cache ? { cache_read_input_tokens: Number(cache[1]), cache_creation_input_tokens: Number(cache[2]) } : undefined);

  if (flattenedText(body.system).includes("context summarization assistant")) {
    if (source.includes("E2E_SLOW_COMPACT") && !(await heldUntilRelease(response))) return;
    text(response, "FIXTURE_SUMMARY");
    return finish(response);
  }

  // A bot export's reviewer (Settings' utility model): a change for each fixture passage the part holds, and a need for a
  // part that runs gh.
  if (flattenedText(body.system).includes("You check a HUI bot before its owner shares it")) {
    const changes = REVIEW_PASSAGES.filter((change) => source.includes(change.quote));
    text(response, JSON.stringify({ changes, needs: source.includes("gh pr") ? ["The GitHub CLI signed in, with access to the repositories it reviews"] : [] }));
    return finish(response);
  }

  const reply = /E2E_REPLY:([A-Za-z0-9_-]+)/u.exec(source)?.[1];
  if (reply) {
    text(response, Buffer.from(reply, "base64url").toString("utf8"));
    return finish(response);
  }

  // Tool calls a test chooses: E2E_CALL:<base64url JSON of { name, input }, or an array of them> calls them all in one
  // response, and the next answer quotes every result. E2E_HOLD:<the same> does too, and a `fixture_echo` call among
  // them runs until POST /control/release-replay. E2E_SAY:<base64url text> in the same message answers with that text
  // instead of the quoted results, so a turn can call a tool and then speak.
  // E2E_ASK_USER:<name> does the same with ask_user_question and the workspace's `ask-<name>.json`: its input, or an
  // array of inputs for parallel calls.
  const chosen = /E2E_(CALL|HOLD):([A-Za-z0-9_-]+)/u.exec(source);
  const said = /E2E_SAY:([A-Za-z0-9_-]+)/u.exec(source)?.[1];
  const asked = /E2E_ASK_USER:([a-z0-9-]+)/u.exec(source)?.[1];
  if (chosen || asked) {
    const calls = asked
      ? [JSON.parse(await readFile(`${workspace}/ask-${asked}.json`, "utf8"))].flat().map((input) => ({ name: "ask_user_question", input }))
      : [JSON.parse(Buffer.from(chosen[2], "base64url").toString("utf8"))].flat();
    const id = chosen?.[1] === "HOLD" ? "tool-e2e-hold" : "tool-e2e-call";
    calls.forEach((call, index) => {
      const callId = `${id}-${index}`;
      // The model speaks once, after its last call's result.
      if (said && index === calls.length - 1) afterCall.set(callId, Buffer.from(said, "base64url").toString("utf8"));
      toolUse(response, callId, call.name, call.input ?? {}, index);
    });
    return finish(response, "tool_use");
  }
  if (/^tool-e2e-(call|hold)-/u.test(String(latestToolResult?.id ?? ""))) {
    const said = afterCall.get(latestToolResult.id);
    afterCall.delete(latestToolResult.id);
    text(response, said ?? `tool answered: ${toolResultTexts([body.messages?.at(-1)]).join(" | ")}`);
    return finish(response);
  }

  // A bot asking the operator for the shell through request_access; its reply is the tool's answer.
  if (source.includes("E2E_REQUEST_ACCESS")) {
    toolUse(response, "tool-e2e-request-access", "request_access", { tools: ["bash"], reason: "I need the shell to run the test suite before I report back." });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-request-access") {
    text(response, typeof latestToolResult.result === "string" ? latestToolResult.result : JSON.stringify(latestToolResult.result));
    return finish(response);
  }

  // A bot messaging another bot through HUI's message_bot tool: @bob, or the handle after it (E2E_MESSAGE_BOT @home).
  if (source.includes("E2E_MESSAGE_BOT")) {
    const to = /E2E_MESSAGE_BOT (@[a-z0-9-]+)/u.exec(source)?.[1] ?? "@bob";
    toolUse(response, "tool-e2e-message-bot", "message_bot", { to, message: "hello from the fixture" });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-message-bot") {
    text(response, `message_bot answered: ${typeof latestToolResult.result === "string" ? latestToolResult.result : JSON.stringify(latestToolResult.result)}`);
    return finish(response);
  }
  // A bot imported from a HUI template: its first turn greets and starts on its setup document (BOOTSTRAP.md), or on
  // the open points closing its soul when the template carried no document.
  if (source.includes("[HUI bot created]") && source.includes("from: template") && (source.includes("# Setting up ") || source.includes("Not agreed yet"))) {
    text(response, "Hi! I came from a template someone shared. First thing to agree: which repositories should I watch for pull requests?");
    return finish(response);
  }
  // An imported bot's first turn, which HUI starts to send its template's opener: the opener, as written.
  if (source.includes("[HUI bot created]") && source.includes("Your template opens with the message below")) {
    const opener = "and reply with that message only.";
    const blocks = Array.isArray(body.messages?.at(-1)?.content) ? body.messages.at(-1).content : [];
    const said = blocks.filter((block) => block?.type === "text").map((block) => block.text).join("\n");
    text(response, said.slice(said.lastIndexOf(opener) + opener.length).trim());
    return finish(response);
  }
  // A new bot's first turn, which HUI starts: the first conversation's opening question. A bot still called
  // "New Bot", whose soul section says it has no name yet, asks what to call it first, as its prompt tells it to.
  if (source.includes("[HUI bot created]")) {
    text(response, flattenedText(body.system).includes("You have no name yet")
      ? "Hi, I'm new here and I don't have a name yet. What would you like to call me?"
      : "Hi, I'm new here. What would you like me to look after for you?");
    return finish(response);
  }
  // A bot saving its own SOUL.md with its write_soul tool: the default soul, or the text after E2E_WRITE_SOUL:.
  const soul = /E2E_WRITE_SOUL:([A-Za-z0-9_-]+)/u.exec(source)?.[1];
  if (source.includes("E2E_WRITE_SOUL")) {
    toolUse(response, "tool-e2e-write-soul", "write_soul", { soul: soul ? Buffer.from(soul, "base64url").toString("utf8") : "# Who I am\nE2E_SOUL_TEXT: a terse fixture bot.\n" });
    return finish(response, "tool_use");
  }
  // A rewrite says what it changed, read from the soul the request now holds.
  if (latestToolResult?.id === "tool-e2e-write-soul") {
    text(response, flattenedText(body.system).includes("E2E_SOUL_V2")
      ? "I rewrote my SOUL.md: from now on I answer in one line."
      : "I wrote my SOUL.md. To change it, just tell me.");
    return finish(response);
  }
  // A bot naming itself with set_profile, as the operator said: its default name and title, or the JSON after
  // E2E_SET_PROFILE: for a later rename that changes its look too.
  const profile = /E2E_SET_PROFILE:([A-Za-z0-9_-]+)/u.exec(source)?.[1];
  if (source.includes("E2E_SET_PROFILE")) {
    toolUse(response, "tool-e2e-set-profile", "set_profile", profile
      ? JSON.parse(Buffer.from(profile, "base64url").toString("utf8"))
      : { name: "Echo", title: "Fixture tester" });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-set-profile") {
    text(response, `set_profile answered: ${typeof latestToolResult.result === "string" ? latestToolResult.result : JSON.stringify(latestToolResult.result)}`);
    return finish(response);
  }
  // A bot scheduling itself with its routines tool, "every 5 minutes until #82 is green": a temporary routine, every 5
  // minutes for at most 3 runs or 3 hours. That routine's own turn (its prompt carries E2E_ROUTINE_DONE) removes it.
  if (String(latestToolResult?.id ?? "").startsWith("tool-e2e-routine-")) {
    text(response, `routines answered: ${typeof latestToolResult.result === "string" ? latestToolResult.result : JSON.stringify(latestToolResult.result)}`);
    return finish(response);
  }
  if (source.includes("E2E_ROUTINE_DONE")) {
    toolUse(response, "tool-e2e-routine-remove", "routines", { action: "remove", routine: "Watch #82" });
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_ROUTINE_ADD")) {
    toolUse(response, "tool-e2e-routine-add", "routines", {
      action: "add", name: "Watch #82", prompt: "E2E_ROUTINE_DONE Check whether PR #82 is green, and remove this routine once it is.",
      every: "5m", until: new Date(Date.now() + 3 * 3_600_000).toISOString(), runs: 3,
    });
    return finish(response, "tool_use");
  }

  if (source.includes("E2E_SHARED_TERMINAL")) {
    toolUse(response, "tool-terminal-list", "terminal", { action: "list" });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-terminal-list") {
    const terminal = latestToolResult.result?.terminals?.[0];
    if (!terminal) { text(response, "No shared terminal was opened."); return finish(response); }
    toolUse(response, "tool-terminal-read", "terminal", { action: "read", sessionId: terminal.id });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-terminal-read") {
    toolUse(response, "tool-terminal-input", "terminal", { action: "input", sessionId: latestToolResult.result.terminal.id, data: "printf '%s%s\\n' PI_SHARED_ TERMINAL; printf 'Shared variable: %s\\n' \"$shared_from_user\"\r" });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-terminal-input") {
    text(response, "I sent the command to your shared terminal. The output appears in the same panel; your shell state is preserved.");
    return finish(response);
  }

  // The agent tries a host the allowlist keeps out, and reports the refusal it gets.
  if (source.includes("E2E_BROWSER_BLOCKED") && !source.includes("Name this coding-agent session")) {
    if (!(Array.isArray(body.tools) ? body.tools : []).some((tool) => tool?.name === "browser")) {
      text(response, "The browser tool is not available in this session.");
      return finish(response);
    }
    await browserPace(body);
    toolUse(response, "tool-e2e-blocked-open", "browser", { action: "open", url: `http://127.0.0.1:${port}/browser-fixture` });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-blocked-open") {
    await browserPace(body);
    toolUse(response, "tool-e2e-blocked-navigate", "browser", { action: "navigate", url: "https://example.com/" });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-blocked-navigate") {
    const refusal = /[\w.-]+ is not in this browser's allowed origins[^\n]*/u.exec(toolResultTexts(body.messages).join("\n"))?.[0];
    text(response, refusal
      ? `The browser refused the navigation: **${refusal}**`
      : "The navigation was not refused, so the allowlist did not apply.");
    return finish(response);
  }

  // The agent types the operator's stored secret into the sign-in form and reports what the page said.
  if (source.includes("E2E_BROWSER_SECRET") && !source.includes("Name this coding-agent session")) {
    if (!(Array.isArray(body.tools) ? body.tools : []).some((tool) => tool?.name === "browser")) {
      text(response, "The browser tool is not available in this session.");
      return finish(response);
    }
    await browserPace(body);
    toolUse(response, "tool-e2e-secret-open", "browser", { action: "open", url: `http://127.0.0.1:${port}/browser-secret-fixture` });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-secret-open") {
    await browserPace(body);
    const password = /textbox "Password" \[ref=(e\d+)\]/u.exec(toolResultTexts(body.messages).join("\n"))?.[1];
    if (!password) {
      text(response, "The sign-in field was not in the page snapshot.");
      return finish(response);
    }
    toolUse(response, "tool-e2e-secret-type", "browser", { action: "secret", name: "fixture-secret", ref: password, submit: true });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-secret-type") {
    await browserPace(body);
    const signIn = /button "Sign in" \[ref=(e\d+)\]/u.exec(toolResultTexts(body.messages).join("\n"))?.[1];
    if (!signIn) {
      text(response, "The sign-in button was not in the page snapshot.");
      return finish(response);
    }
    toolUse(response, "tool-e2e-secret-click", "browser", { action: "act", kind: "click", ref: signIn });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-secret-click") {
    await browserPace(body);
    toolUse(response, "tool-e2e-secret-read", "browser", { action: "text", selector: "#out" });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-secret-read") {
    const texts = toolResultTexts(body.messages).join("\n");
    const typed = /Typed the site secret "fixture-secret"[^\n]*/u.exec(texts)?.[0];
    const outcome = /signed in with [^\n]*/u.exec(texts)?.[0];
    text(response, typed && outcome
      ? `The stored secret was typed: **${typed}**. The page said "${outcome}".`
      : `The stored secret was not typed cleanly: ${typed ?? "no type confirmation"}; ${outcome ?? "no page result"}.`);
    return finish(response);
  }

  // The agent runs a dependent flow as one steps call and reports each step it ran.
  if (source.includes("E2E_BROWSER_STEPS") && !source.includes("Name this coding-agent session")) {
    if (!(Array.isArray(body.tools) ? body.tools : []).some((tool) => tool?.name === "browser")) {
      text(response, "The browser tool is not available in this session.");
      return finish(response);
    }
    await browserPace(body);
    toolUse(response, "tool-e2e-steps-open", "browser", { action: "open", url: `http://127.0.0.1:${port}/browser-fixture` });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-steps-open") {
    await browserPace(body);
    const snapshots = toolResultTexts(body.messages).join("\n");
    const name = /textbox "Name" \[ref=(e\d+)\]/u.exec(snapshots)?.[1];
    const greet = /button "Greet" \[ref=(e\d+)\]/u.exec(snapshots)?.[1];
    if (!name || !greet) {
      text(response, "The form was not in the page snapshot.");
      return finish(response);
    }
    toolUse(response, "tool-e2e-steps-run", "browser", {
      action: "steps",
      steps: [
        { kind: "type", ref: name, text: "Step by step" },
        { kind: "click", ref: greet },
        { kind: "wait", text: "Hello, Step by step!" },
      ],
    });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-steps-run") {
    const log = /Ran 3 steps in tab t\d+\.[\s\S]*?3\. wait: [^\n]*/u.exec(toolResultTexts(body.messages).join("\n"))?.[0];
    text(response, log
      ? `The flow ran in one call:\n\n${log}`
      : "The steps call did not report three steps.");
    return finish(response);
  }

  // The agent captures a picture whose numbers are the refs it can act on.
  if (source.includes("E2E_BROWSER_ANNOTATE") && !source.includes("Name this coding-agent session")) {
    if (!(Array.isArray(body.tools) ? body.tools : []).some((tool) => tool?.name === "browser")) {
      text(response, "The browser tool is not available in this session.");
      return finish(response);
    }
    await browserPace(body);
    toolUse(response, "tool-e2e-annotate-open", "browser", { action: "open", url: `http://127.0.0.1:${port}/browser-annotate-fixture` });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id?.startsWith("tool-e2e-annotate-")) {
    await browserPace(body);
    const step = latestToolResult.id.slice("tool-e2e-annotate-".length);
    const results = toolResultTexts(body.messages).join("\n");
    const ref = (pattern) => pattern.exec(results)?.[1];
    const next = {
      open: ["shot", { action: "screenshot", annotate: true, path: "shots/annotated.png" }],
      shot: ["count", { action: "get", what: "count", selector: "[data-hui-annotations]" }],
      count: ["click", { action: "act", kind: "click", ref: ref(/button "Save draft" \[ref=(e\d+)\]/u) }],
      click: ["note", { action: "get", what: "text", selector: "#note" }],
    }[step];
    if (next && (next[1].action !== "act" || next[1].ref)) {
      toolUse(response, `tool-e2e-annotate-${next[0]}`, "browser", next[1]);
      return finish(response, "tool_use");
    }
    const numbers = Number(/Annotated with (\d+) numbers?/u.exec(results)?.[1]);
    const saved = /Saved to [^\n]*shots\/annotated\.png/u.test(results);
    const cleaned = /0 elements match \[data-hui-annotations\]/u.test(results);
    const stillActs = /note of .*: "clicked"/u.test(results) || /clicked/u.test(results);
    text(response, numbers >= 3 && saved && cleaned && stillActs
      ? `The annotated picture drew ${numbers} numbers, its overlay was gone afterwards, and the refs still acted.`
      : `The annotate check did not complete: numbers=${numbers}, saved=${saved}, cleaned=${cleaned}, acts=${stillActs}.`);
    return finish(response);
  }

  // The agent lists a page's cookies and storage without their values.
  if (source.includes("E2E_BROWSER_STORAGE") && !source.includes("Name this coding-agent session")) {
    if (!(Array.isArray(body.tools) ? body.tools : []).some((tool) => tool?.name === "browser")) {
      text(response, "The browser tool is not available in this session.");
      return finish(response);
    }
    await browserPace(body);
    toolUse(response, "tool-e2e-storage-open", "browser", { action: "open", url: `http://127.0.0.1:${port}/browser-storage-fixture` });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id?.startsWith("tool-e2e-storage-")) {
    await browserPace(body);
    const step = latestToolResult.id.slice("tool-e2e-storage-".length);
    const results = toolResultTexts(body.messages).join("\n");
    const next = {
      open: ["cookies", { action: "storage", what: "cookies" }],
      cookies: ["local", { action: "storage", what: "local" }],
    }[step];
    if (next) {
      toolUse(response, `tool-e2e-storage-${next[0]}`, "browser", next[1]);
      return finish(response, "tool_use");
    }
    const cookies = /2 cookies for [^\n]+, values hidden:/u.test(results);
    const local = /1 localStorage key on [^\n]+, values hidden:/u.test(results);
    const names = /^ {2}sid ·/mu.test(results) && /^ {2}theme ·/mu.test(results) && /^ {2}draft ·/mu.test(results);
    const hidden = !/cookie-secret-fixture|draft-secret-fixture|tab-secret-fixture/u.test(results);
    text(response, cookies && local && names && hidden
      ? "The page holds 2 cookies (sid, theme) and one localStorage key (draft), and none of their values reached the transcript."
      : `The storage check did not complete: cookies=${cookies}, local=${local}, names=${names}, hidden=${hidden}.`);
    return finish(response);
  }

  // The agent measures what a page costs instead of guessing.
  if (source.includes("E2E_BROWSER_PERFORMANCE") && !source.includes("Name this coding-agent session")) {
    if (!(Array.isArray(body.tools) ? body.tools : []).some((tool) => tool?.name === "browser")) {
      text(response, "The browser tool is not available in this session.");
      return finish(response);
    }
    await browserPace(body);
    toolUse(response, "tool-e2e-perf-open", "browser", { action: "open", url: `http://127.0.0.1:${port}/browser-perf-fixture` });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id?.startsWith("tool-e2e-perf-")) {
    await browserPace(body);
    const step = latestToolResult.id.slice("tool-e2e-perf-".length);
    const results = toolResultTexts(body.messages).join("\n");
    const next = {
      open: ["metrics", { action: "performance", operation: "metrics" }],
      metrics: ["timings", { action: "performance", operation: "timings" }],
    }[step];
    if (next) {
      toolUse(response, `tool-e2e-perf-${next[0]}`, "browser", next[1]);
      return finish(response, "tool_use");
    }
    const nodes = Number(/nodes (\d+)/u.exec(results)?.[1]);
    const load = /Load: [^\n]+/u.exec(results)?.[0];
    const resources = /Resources: \d+ requests?, [\d.]+ (B|KB|MB) transferred\./u.exec(results)?.[0];
    const accum = /Counters accumulate from this tab's first performance call\./u.test(results);
    text(response, nodes >= 250 && load && resources && accum
      ? `The page reports ${nodes} DOM nodes, and ${load}. ${resources} Counters accumulate from the tab's first performance call.`
      : `The performance check did not complete: nodes=${nodes}, load=${Boolean(load)}, resources=${Boolean(resources)}, counters=${accum}.`);
    return finish(response);
  }

  // The agent uploads a local file into the page's file input.
  if (source.includes("E2E_BROWSER_UPLOAD") && !source.includes("Name this coding-agent session")) {
    if (!(Array.isArray(body.tools) ? body.tools : []).some((tool) => tool?.name === "browser")) {
      text(response, "The browser tool is not available in this session.");
      return finish(response);
    }
    await browserPace(body);
    toolUse(response, "tool-e2e-upload-write", "bash", { command: "printf 'hello upload\\n' > upload-note.txt && ls -l upload-note.txt" });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id?.startsWith("tool-e2e-upload-")) {
    await browserPace(body);
    const step = latestToolResult.id.slice("tool-e2e-upload-".length);
    const results = toolResultTexts(body.messages).join("\n");
    const ref = (pattern) => pattern.exec(results)?.[1];
    const next = {
      write: ["open", { action: "open", url: `http://127.0.0.1:${port}/browser-upload-fixture` }],
      open: ["snapshot", { action: "snapshot" }],
      snapshot: ["upload", { action: "act", kind: "upload", ref: ref(/button "Attach document" \[ref=(e\d+)\]/u), files: ["upload-note.txt"] }],
      upload: ["picked", { action: "get", what: "text", selector: "#picked" }],
    }[step];
    const needsRef = (step) => step[1].action === "act" && step[1].kind === "upload";
    if (next && (!needsRef(next) || next[1].ref)) {
      toolUse(response, `tool-e2e-upload-${next[0]}`, "browser", next[1]);
      return finish(response, "tool_use");
    }
    const uploaded = /Uploaded upload-note\.txt to e\d+ \(button "Attach document"\) \(1 file\)\./u.test(results);
    const picked = /picked: upload-note\.txt/u.test(results);
    text(response, uploaded && picked
      ? "Uploaded upload-note.txt to the file input, and the page's change handler shows **picked: upload-note.txt**."
      : `The upload check did not complete: uploaded=${uploaded}, picked=${picked}.`);
    return finish(response);
  }

  // The agent reads only what an action changed, then acts on a ref from the diff.
  if (source.includes("E2E_BROWSER_SNAPSHOT_DIFF") && !source.includes("Name this coding-agent session")) {
    if (!(Array.isArray(body.tools) ? body.tools : []).some((tool) => tool?.name === "browser")) {
      text(response, "The browser tool is not available in this session.");
      return finish(response);
    }
    await browserPace(body);
    toolUse(response, "tool-e2e-diff-open", "browser", { action: "open", url: `http://127.0.0.1:${port}/browser-diff-fixture` });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id?.startsWith("tool-e2e-diff-")) {
    await browserPace(body);
    const step = latestToolResult.id.slice("tool-e2e-diff-".length);
    const results = toolResultTexts(body.messages).join("\n");
    const ref = (pattern) => pattern.exec(results)?.[1];
    const next = {
      open: ["baseline", { action: "snapshot" }],
      baseline: ["add", { action: "act", kind: "click", ref: ref(/button "Add item" \[ref=(e\d+)\]/u) }],
      add: ["diff", { action: "snapshot", diff: true }],
      diff: ["confirm", { action: "act", kind: "click", ref: ref(/\+ - button "Confirm" \[ref=(e\d+)\]/u) }],
      confirm: ["confirmed", { action: "snapshot", diff: true }],
    }[step];
    const needsRef = (step) => step[1].action === "act" && step[1].kind === "click";
    if (next && (!needsRef(next) || next[1].ref)) {
      toolUse(response, `tool-e2e-diff-${next[0]}`, "browser", next[1]);
      return finish(response, "tool_use");
    }
    const revealed = /Page changed since the previous snapshot: \d+ lines added, \d+ removed\./u.test(results)
      && /\+ - paragraph: 3 items/u.test(results)
      && /\+ - button "Confirm" \[ref=e\d+\]/u.test(results)
      && !/\+ - heading "HUI diff fixture"/u.test(results);
    const confirmed = /\+ - paragraph: confirmed/u.test(results);
    text(response, revealed && confirmed
      ? "The diff after Add item showed only the added lines (3 items, Confirm), the ref it carried clicked, and the next diff showed **confirmed**."
      : `The snapshot diff check did not complete: revealed=${revealed}, confirmed=${confirmed}.`);
    return finish(response);
  }

  // The agent captures the page's requests and writes a HAR whose values are redacted.
  if (source.includes("E2E_BROWSER_NETWORK") && !source.includes("Name this coding-agent session")) {
    if (!(Array.isArray(body.tools) ? body.tools : []).some((tool) => tool?.name === "browser")) {
      text(response, "The browser tool is not available in this session.");
      return finish(response);
    }
    await browserPace(body);
    toolUse(response, "tool-e2e-network-open", "browser", { action: "open", url: `http://127.0.0.1:${port}/browser-network-fixture` });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id?.startsWith("tool-e2e-network-")) {
    await browserPace(body);
    const step = latestToolResult.id.slice("tool-e2e-network-".length);
    const results = toolResultTexts(body.messages).join("\n");
    const next = {
      open: ["start", { action: "network", operation: "start" }],
      start: ["reload", { action: "reload" }],
      reload: ["requests", { action: "network", operation: "requests" }],
      requests: ["har", { action: "network", operation: "har", path: "net/fixture.har" }],
    }[step];
    if (next) {
      toolUse(response, `tool-e2e-network-${next[0]}`, "browser", next[1]);
      return finish(response, "tool_use");
    }
    const captured = /\d+ requests captured in tab t\d+/u.exec(results)?.[0];
    const api = /n\d+ · GET 200 OK · Fetch[^\n]*\n\s+http:\/\/127\.0\.0\.1:\d+\/browser-network-api\?token=%5Bredacted%5D/u.test(results);
    const missing = /GET 404 Not Found[^\n]*\n\s+http:\/\/127\.0\.0\.1:\d+\/browser-network-missing/u.test(results);
    const har = /Wrote \d+ requests to [^\n]+\.har[^\n]*redacted/u.exec(results)?.[0];
    text(response, api && missing && har
      ? `${captured}. The API request shows token=%5Bredacted%5D, the missing one 404, and ${har}`
      : `The network check did not complete: captured=${captured ?? "none"}, api=${api}, missing=${missing}, har=${Boolean(har)}.`);
    return finish(response);
  }

  // Both frames are inlined in the snapshot; a click inside each lands on its own button.
  if (source.includes("E2E_BROWSER_FRAME") && !source.includes("Name this coding-agent session")) {
    if (!(Array.isArray(body.tools) ? body.tools : []).some((tool) => tool?.name === "browser")) {
      text(response, "The browser tool is not available in this session.");
      return finish(response);
    }
    await browserPace(body);
    toolUse(response, "tool-e2e-frame-open", "browser", { action: "open", url: `http://127.0.0.1:${port}/browser-frame-fixture` });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id?.startsWith("tool-e2e-frame-")) {
    await browserPace(body);
    const step = latestToolResult.id.slice("tool-e2e-frame-".length);
    const results = toolResultTexts(body.messages).join("\n");
    const ref = (pattern) => pattern.exec(results)?.[1];
    const next = {
      open: ["snapshot", { action: "snapshot" }],
      snapshot: ["same", { action: "act", kind: "click", ref: ref(/button "Same button" \[ref=(e\d+)\]/u) }],
      same: ["afterSame", { action: "snapshot" }],
      afterSame: ["cross", { action: "act", kind: "click", ref: ref(/button "Cross button" \[ref=(e\d+)\]/u) }],
      cross: ["afterCross", { action: "snapshot" }],
    }[step];
    const needsRef = (step) => step[1].action === "act" && step[1].kind === "click";
    if (next && (!needsRef(next) || next[1].ref)) {
      toolUse(response, `tool-e2e-frame-${next[0]}`, "browser", next[1]);
      return finish(response, "tool_use");
    }
    const sameClicked = /Same clicked/u.test(results);
    const crossClicked = /Cross clicked/u.test(results);
    const inlined = /Iframe "Same frame"[\s\S]*button "Same button"/u.test(results) && /Iframe "Cross frame"[\s\S]*button "Cross button"/u.test(results);
    text(response, sameClicked && crossClicked && inlined
      ? "Both frames were in the snapshot, and a click inside each one landed: **Same clicked** and **Cross clicked**."
      : `The frame check did not complete: inlined=${inlined}, same=${sameClicked}, cross=${crossClicked}.`);
    return finish(response);
  }

  // The agent reads and verifies one property at a time instead of re-snapshotting.
  if (source.includes("E2E_BROWSER_LOOP") && !source.includes("Name this coding-agent session")) {
    if (!(Array.isArray(body.tools) ? body.tools : []).some((tool) => tool?.name === "browser")) {
      text(response, "The browser tool is not available in this session.");
      return finish(response);
    }
    await browserPace(body);
    toolUse(response, "tool-e2e-loop-open", "browser", { action: "open", url: `http://127.0.0.1:${port}/browser-fixture` });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id?.startsWith("tool-e2e-loop-")) {
    await browserPace(body);
    const step = latestToolResult.id.slice("tool-e2e-loop-".length);
    const results = toolResultTexts(body.messages).join("\n");
    const ref = (pattern) => pattern.exec(results)?.[1];
    const next = {
      open: ["snapshot", { action: "snapshot", selector: "main", depth: 3 }],
      snapshot: ["title", { action: "get", what: "title" }],
      title: ["count", { action: "get", what: "count", selector: "button" }],
      count: ["enabled", { action: "is", state: "enabled", ref: ref(/button "Greet" \[ref=(e\d+)\]/u) }],
      enabled: ["type", { action: "act", kind: "type", ref: ref(/textbox "Name" \[ref=(e\d+)\]/u), text: "Loop" }],
      type: ["value", { action: "get", what: "value", ref: ref(/textbox "Name" \[ref=(e\d+)\]/u) }],
      value: ["click", { action: "act", kind: "click", ref: ref(/button "Greet" \[ref=(e\d+)\]/u) }],
      click: ["wait", { action: "act", kind: "wait", state: "visible", selector: "#greeting", text: "Hello, Loop!" }],
      wait: ["text", { action: "get", what: "text", selector: "#greeting" }],
    }[step];
    const needsRef = (step) => (step[1].action === "act" && (step[1].kind === "type" || step[1].kind === "click")) || step[1].action === "is";
    if (next && (!needsRef(next) || next[1].ref)) {
      toolUse(response, `tool-e2e-loop-${next[0]}`, "browser", next[1]);
      return finish(response, "tool_use");
    }
    const boundary = /--- HUI_PAGE_CONTENT nonce=[0-9a-f]{16} origin=\S+ ---/u.exec(results)?.[0];
    const title = /Title: [^\n]+/u.exec(results)?.[0];
    const count = /\d+ element[s]? match[^\n]*/u.exec(results)?.[0];
    const enabled = /button "Greet"\) is enabled\./u.exec(results)?.[0];
    const value = /value of e\d+ \(textbox "Name"\): "[^"]*"/u.exec(results)?.[0];
    const greeting = /Hello, Loop![^\n]*/u.exec(results)?.[0];
    const summary = [boundary, title, count, enabled, value, greeting].filter(Boolean);
    text(response, summary.length >= 6
      ? `The page was read one property at a time:\n\n${summary.map((line) => `- ${line}`).join("\n")}`
      : `The reading loop did not complete: step "${step}", reached ${summary.length} of 6 facts.`);
    return finish(response);
  }

  // The agent opens the page, then waits inside a browser call so the operator can take the tab while the run runs.
  if (source.includes("E2E_BROWSER_TAKEOVER") && !source.includes("Name this coding-agent session")) {
    if (!(Array.isArray(body.tools) ? body.tools : []).some((tool) => tool?.name === "browser")) {
      text(response, "The browser tool is not available in this session.");
      return finish(response);
    }
    await browserPace(body);
    toolUse(response, "tool-e2e-takeover-open", "browser", { action: "open", url: `http://127.0.0.1:${port}/${source.includes("E2E_BROWSER_TAKEOVER_SCROLL") ? "browser-scroll-takeover-fixture" : "browser-takeover-fixture"}` });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-takeover-open") {
    await browserPace(body);
    toolUse(response, "tool-e2e-takeover-wait", "browser", { action: "act", kind: "wait", selector: "#never", timeoutMs: 30000 });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-takeover-wait") {
    text(response, "The takeover flow ended.");
    return finish(response);
  }

  // The agent opens the page, then hands the tab to the operator when only a person can finish.
  if (source.includes("E2E_BROWSER_HANDOFF") && !source.includes("Name this coding-agent session")) {
    if (!(Array.isArray(body.tools) ? body.tools : []).some((tool) => tool?.name === "browser")) {
      text(response, "The browser tool is not available in this session.");
      return finish(response);
    }
    await browserPace(body);
    toolUse(response, "tool-e2e-handoff-open", "browser", { action: "open", url: `http://127.0.0.1:${port}/browser-handoff-fixture` });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-handoff-open") {
    await browserPace(body);
    toolUse(response, "tool-e2e-handoff-wait", "browser", {
      action: "handoff",
      message: "Type your name into the Name field and click Greet, then press I'm done — continue.",
      timeoutMs: 300_000,
    });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-handoff-wait") {
    // The handoff's result carries the page as the operator left it.
    const greeting = /Hello, [^\n]*/u.exec(toolResultTexts(body.messages).join("\n"))?.[0];
    text(response, greeting
      ? `The operator finished in the browser: **${greeting}**`
      : "The handoff returned without the greeting page state.");
    return finish(response);
  }

  // The agent lands on a served antibot challenge: the call tells it once, so it reports the block instead of
  // reloading or retrying the page; the follow-up below reloads only when that report never reached it.
  if (source.includes("E2E_BROWSER_CHALLENGE") && !source.includes("Name this coding-agent session")) {
    if (!(Array.isArray(body.tools) ? body.tools : []).some((tool) => tool?.name === "browser")) {
      text(response, "The browser tool is not available in this session.");
      return finish(response);
    }
    await browserPace(body);
    toolUse(response, "tool-e2e-challenge-open", "browser", { action: "open", url: `http://127.0.0.1:${port}/browser-challenge-fixture` });
    return finish(response, "tool_use");
  }
  // The agent reads what the call reported: the block line and the handoff line under it make it stop, and it quotes
  // both; without them it does what an uninformed agent does and reloads the same tab once, so a hint that never
  // reaches it shows up as a retry instead of passing quietly.
  if (latestToolResult?.id === "tool-e2e-challenge-open") {
    const lines = toolResultTexts(body.messages).join("\n").split("\n");
    const at = lines.findIndex((line) => /^Blocked by antibot challenge \([a-z]+\):/u.test(line));
    if (at < 0) {
      await browserPace(body);
      toolUse(response, "tool-e2e-challenge-reload", "browser", { action: "reload" });
      return finish(response, "tool_use");
    }
    text(response, `The page was blocked: ${lines.slice(at, at + 2).join("\n")}\n\nI stopped after one page; I did not reload and I did not try to get past the check.`);
    return finish(response);
  }
  if (latestToolResult?.id === "tool-e2e-challenge-reload") {
    text(response, "The challenge page was not reported as an antibot block, so I retried once.");
    return finish(response);
  }

  // A real PI browser tool call against HUI's managed headless browser:
  // open the fixture page, type into the field found in the snapshot, click,
  // read the text page JavaScript rendered, then capture a screenshot.
  if (source.includes("E2E_BROWSER") && !source.includes("E2E_BROWSER_CHALLENGE") && !source.includes("E2E_BROWSER_HANDOFF") && !source.includes("E2E_BROWSER_TAKEOVER") && !source.includes("E2E_BROWSER_BLOCKED") && !source.includes("E2E_BROWSER_SECRET") && !source.includes("E2E_BROWSER_STEPS") && !source.includes("E2E_BROWSER_LOOP") && !source.includes("E2E_BROWSER_FRAME") && !source.includes("E2E_BROWSER_NETWORK") && !source.includes("E2E_BROWSER_SNAPSHOT_DIFF") && !source.includes("E2E_BROWSER_UPLOAD") && !source.includes("E2E_BROWSER_PERFORMANCE") && !source.includes("E2E_BROWSER_SKILL") && !source.includes("E2E_BROWSER_STORAGE") && !source.includes("E2E_BROWSER_ANNOTATE") && !source.includes("Name this coding-agent session")) {
    if (!(Array.isArray(body.tools) ? body.tools : []).some((tool) => tool?.name === "browser")) {
      text(response, "The browser tool is not available in this session.");
      return finish(response);
    }
    await browserPace(body);
    toolUse(response, "tool-e2e-browser-open", "browser", { action: "open", url: `http://127.0.0.1:${port}/browser-fixture` });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id?.startsWith("tool-e2e-browser-")) {
    await browserPace(body);
    const snapshots = toolResultTexts(body.messages).join("\n");
    const ref = (pattern) => pattern.exec(snapshots)?.[1];
    const step = latestToolResult.id.slice("tool-e2e-browser-".length);
    const next = {
      open: ["type", { action: "act", kind: "type", ref: ref(/textbox "Name" \[ref=(e\d+)\]/u), text: "HUI agent" }],
      type: ["click", { action: "act", kind: "click", ref: ref(/button "Greet" \[ref=(e\d+)\]/u) }],
      click: ["text", { action: "text", selector: "#greeting" }],
      text: ["screenshot", { action: "screenshot" }],
    }[step];
    if (next && (next[1].action !== "act" || next[1].ref)) {
      toolUse(response, `tool-e2e-browser-${next[0]}`, "browser", next[1]);
      return finish(response, "tool_use");
    }
    const greeting = /Hello, [^\n]*/u.exec(snapshots)?.[0];
    text(response, greeting
      ? `The headless browser rendered: **${greeting}**\n\nI opened the fixture page, typed into the Name field, clicked Greet and captured a screenshot, all without a browser window.`
      : `The browser fixture did not reach the expected state after ${step}.`);
    return finish(response);
  }

  if (source.includes("E2E_CODE_PARITY")) {
    text(response, `\`\`\`unknown\n${Array.from({ length: 10 }, (_, index) => `line ${index + 1}: ${"fixture ".repeat(24)}`).join("\n")}\n\`\`\``);
    return finish(response);
  }

  if (source.includes("E2E_FILE_LINKS")) {
    text(response, [
      "I looked at `src/lib/greeting.ts:3`, `README.md` and the folder `docs/`; the filler ends at `src/lib/greeting.ts#L58`.",
      "",
      "`src/lib/missing.ts` and `notes/todo.md:12` do not exist; run `npm test`, call `greet()` and keep version `1.2.3`.",
      "",
      "See [the design notes](docs/design.md#L2), [a missing page](docs/missing.md) and [the website](https://example.com/docs/design.md).",
      "",
      "```ts",
      "import { greet } from \"./src/lib/greeting.ts\";",
      "```",
    ].join("\n"));
    return finish(response);
  }

  // A reply naming another chat by the id the prompt carried: two chips (the full id and its 8-character prefix), the
  // same text in an inline code span and a fenced block, an id no session has, and an ordinary link to the chat's own
  // address. Only the text after the marker is searched, so a UUID elsewhere in the request cannot name the chat.
  const reference = /E2E_SESSION_REFERENCE/u.test(source)
    ? /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu.exec(source.slice(source.indexOf("E2E_SESSION_REFERENCE")))?.[0]
    : undefined;
  if (!naming && reference) {
    const typed = `session:${reference}`;
    text(response, [
      "Two ways to name the chat:",
      "",
      `- By id: ${typed}`,
      `- By prefix: session:${reference.slice(0, 8)}`,
      "",
      `The inline code \`${typed}\` and the block below stay plain:`,
      "",
      "```text",
      typed,
      "```",
      "",
      `An unknown id stays plain: session:0badc0de`,
      "",
      `[the same chat](/sessions/${reference})`,
    ].join("\n"));
    return finish(response);
  }

  if (source.includes("E2E_MARKDOWN_PARITY")) {
    text(response, "# Markdown parity\n\nParagraph with **bold**, *emphasis*, ~~removed~~, `inline code` and [a link](https://example.com).\n\n## Subheading\n\n- First item\n- Second item\n\n1. First ordered\n2. Second ordered\n\n> A quoted paragraph.\n> Its second line.\n\n---\n\n```text\nfixture code\nsecond line\n```\n\nFinal paragraph.");
    return finish(response);
  }

  if (source.includes("E2E_RICH_EMBEDS")) {
    text(response, "# Model the idea\n\n```mermaid\nflowchart LR\n  Idea[Idea] --> Model{Useful model}\n  Model -->|yes| Explain[Explain clearly]\n  Model -->|no| Prose[Use concise prose]\n```\n\n## Compare the evidence\n\n```chart\n{\"$schema\":\"https://vega.github.io/schema/vega-lite/v6.json\",\"title\":\"Clarity by format\",\"width\":\"container\",\"height\":220,\"data\":{\"values\":[{\"format\":\"Prose\",\"score\":48},{\"format\":\"Diagram\",\"score\":82},{\"format\":\"Chart\",\"score\":91}]},\"mark\":{\"type\":\"bar\",\"cornerRadiusEnd\":4},\"encoding\":{\"x\":{\"field\":\"format\",\"type\":\"nominal\",\"axis\":{\"labelAngle\":0}},\"y\":{\"field\":\"score\",\"type\":\"quantitative\",\"scale\":{\"domain\":[0,100]}},\"color\":{\"field\":\"format\",\"legend\":null}}}\n```\n\nInline identity: $e^{i\\pi}+1=0$.\n\n$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$\n\n> [!TIP]\n> Pick the smallest visual model that makes the relationship obvious.\n\nhttps://x.com/jack/status/20\n\n[This labeled X link stays a link](https://x.com/jack/status/20)");
    return finish(response);
  }

  if (source.includes("https://acme.slack.com/archives/C01234567/p1723456789012345")) {
    text(response, "https://app.slack.com/client/T01234567/C01234567");
    return finish(response);
  }

  if (source.includes("E2E_PRESENT_MEDIA")) {
    toolUse(response, "tool-e2e-present-media", "present_media", {
      paths: [
        `${workspace}/media-sample.png`,
        `${workspace}/media-sample.mp4`,
        `${workspace}/media-sample.mp3`,
        `${workspace}/media-notes.pdf`,
      ],
    });
    return finish(response, "tool_use");
  }

  if (latestToolResult?.id === "tool-e2e-present-media") {
    text(response, "The image, video, audio and download are attached above using HUI's media contract.");
    return finish(response);
  }

  // show_widget. E2E_SHOW_WIDGET shows `widget.html` from the workspace, titled
  // by `widget-title.txt`, or the built-in counter; E2E_WIDGET_PROBE shows the
  // committed sandbox probe; E2E_WIDGET_SYNTAX first sends a script with a
  // syntax error, then the fixed counter once HUI rejects it. Session-naming
  // requests quote the prompt and are left to their own branches below.
  if (!naming && source.includes("E2E_WIDGET_PROBE")) {
    toolUse(response, "tool-e2e-widget", "show_widget", { title: "Sandbox probe", widget_code: await readFile(new URL("./widget-probe.html", import.meta.url), "utf8") });
    return finish(response, "tool_use");
  }
  if (!naming && source.includes("E2E_WIDGET_SYNTAX")) {
    toolUse(response, "tool-e2e-widget-broken", "show_widget", { title: "Counter", widget_code: COUNTER_WIDGET.replace("count += 1;", "count += ;") });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-widget-broken") {
    toolUse(response, "tool-e2e-widget", "show_widget", { title: "Counter", widget_code: COUNTER_WIDGET });
    return finish(response, "tool_use");
  }
  if (!naming && source.includes("E2E_SHOW_WIDGET")) {
    const code = await optionalFile(`${workspace}/widget.html`);
    const title = (await optionalFile(`${workspace}/widget-title.txt`))?.trim() || (code ? "Fixture widget" : "Counter");
    toolUse(response, "tool-e2e-widget", "show_widget", { title, widget_code: code ?? COUNTER_WIDGET });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-widget") {
    text(response, "The widget is shown above. It runs in HUI's sandbox, so I cannot see what you do in it.");
    return finish(response);
  }

  // secret_request. E2E_SECRET_REQUEST asks the operator for a secret; once it
  // is provided, a real bash call reads the file and prints only its length,
  // so the value itself never reaches this provider, then deletes the file.
  if (!naming && source.includes("E2E_SECRET_REQUEST")) {
    toolUse(response, "tool-e2e-secret", "secret_request", { label: "Fixture API key", reason: "The fixture proves an agent can use a secret without seeing it." });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-secret") {
    const path = /It is in (\S+) until/u.exec(String(latestToolResult.result))?.[1];
    if (!path) { text(response, `No secret to use: ${latestToolResult.result}`); return finish(response); }
    toolUse(response, "tool-e2e-secret-use", "bash", { command: `printf 'Secret length: %s\\n' "$(wc -c < '${path}' | tr -d ' ')" && rm '${path}'` });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-secret-use") {
    text(response, "I used the secret in a command without seeing it, then deleted its file.");
    return finish(response);
  }

  // The shipped browser skill is in a session's prompt and readable from its folder.
  if (source.includes("E2E_BROWSER_SKILL") && !source.includes("Name this coding-agent session")) {
    const prompt = flattenedText(body.system);
    const description = /reading a site that needs JavaScript or a login/u.test(prompt);
    const path = /<location>([^<]*\/skills\/browser\/SKILL\.md)<\/location>/u.exec(prompt)?.[1];
    if (!description || !path) {
      text(response, `The browser skill is not in this session's prompt: described=${description}, path=${path ?? "none"}.`);
      return finish(response);
    }
    toolUse(response, "tool-e2e-skill", "bash", { command: `sed -n '1,3p' '${path}' && grep -c '^## The loop that works' '${path}'` });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-skill") {
    const result = String(latestToolResult.result ?? "");
    const named = /name: browser/u.test(result);
    const loop = /^1$/mu.test(result.trim().split("\n").at(-1) ?? "");
    text(response, named && loop
      ? "The browser skill is listed in this session's prompt, and its file opens with **name: browser** and the loop section."
      : `The browser skill file did not read as expected: ${result.slice(0, 200)}`);
    return finish(response);
  }

  if (source.includes("[HUI subagent completion event]") && source.includes("E2E_STEERING_CHILD")) {
    text(response, "Parent incorporated the child result through steering.");
    return finish(response);
  }
  if (latestToolResult?.id === "tool-e2e-steering-spawn") {
    toolUse(response, "tool-e2e-steering-parent-work", "bash", {
      command: `curl --silent --show-error --noproxy '*' --fail http://127.0.0.1:${port}/control/wait-subagent-parent`,
      timeout: 120,
    });
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_STEERING_CHILD")) {
    const complete = () => {
      text(response, "Child steering result ready.");
      finish(response);
    };
    if (subagentParentWaiting) complete();
    else subagentSteeringWaiters.add(complete);
    response.on("close", () => subagentSteeringWaiters.delete(complete));
    return;
  }
  if (source.includes("E2E_SUBAGENTS_STEERING")) {
    subagentParentWaiting = false;
    toolUse(response, "tool-e2e-steering-spawn", "sessions_spawn", {
      task: "E2E_STEERING_CHILD",
      label: "Steering researcher",
    });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-subagent-spawn") {
    text(response, "Subagent started in its own session.");
    return finish(response);
  }
  if (source.includes("[HUI subagent completion event]")) {
    const count = /count: (\d+)/.exec(source)?.[1] ?? "1";
    text(response, `Parent reviewed ${count} subagent result(s) against the task and continued on its own.`);
    return finish(response);
  }
  // Parallel helpers reporting progress, findings and votes to the parent's Run status (AGENT-082, AGENT-083).
  // Tool results carry no prompt marker in the last message, so each continuation is keyed by its call id.
  if (latestToolResult?.id === "tool-e2e-findings-progress-a") {
    toolUse(response, "tool-e2e-findings-finding-a", "report_finding", { title: "Session index misses archived rows", severity: "warning", location: "fixture.txt:1" });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-findings-finding-a") {
    toolUse(response, "tool-e2e-findings-progress-a2", "report_progress", { step: "Checked the call sites", done: 2, total: 2 });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-findings-progress-a2") {
    text(response, "Reviewer finished: one warning in the session index.");
    return finish(response);
  }
  if (latestToolResult?.id === "tool-e2e-findings-progress-b") {
    toolUse(response, "tool-e2e-findings-finding-b", "report_finding", { title: "Guide shows the old route", severity: "note" });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-findings-finding-b") {
    toolUse(response, "tool-e2e-findings-progress-b2", "report_progress", { step: "Ran the suite", done: 2, total: 2 });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-findings-progress-b2") {
    text(response, "Verifier finished: the suite passed with a docs note.");
    return finish(response);
  }
  if (String(latestToolResult?.id ?? "").startsWith("tool-e2e-findings-spawn-")) {
    text(response, "The helpers are checking the change.");
    return finish(response);
  }
  if (source.includes("E2E_FINDINGS_CHILD_REVIEWER")) {
    toolUse(response, "tool-e2e-findings-progress-a", "report_progress", { step: "Checking call sites", done: 1, total: 2 });
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_FINDINGS_CHILD_VERIFIER")) {
    toolUse(response, "tool-e2e-findings-progress-b", "report_progress", { step: "Running the suite", done: 1, total: 2 });
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_AGENT_FINDINGS")) {
    toolUse(response, "tool-e2e-findings-spawn-a", "sessions_spawn", { task: "E2E_FINDINGS_CHILD_REVIEWER check the index path", label: "Reviewer", collect: true }, 0);
    toolUse(response, "tool-e2e-findings-spawn-b", "sessions_spawn", { task: "E2E_FINDINGS_CHILD_VERIFIER check the suite", label: "Verifier", collect: true }, 1);
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-consensus-vote-a") {
    text(response, "Architect voted for the index.");
    return finish(response);
  }
  if (latestToolResult?.id === "tool-e2e-consensus-vote-b1") {
    toolUse(response, "tool-e2e-consensus-vote-b2", "cast_vote", { option: "Add the index" });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-consensus-vote-b2") {
    text(response, "Verifier changed its vote to the index.");
    return finish(response);
  }
  if (latestToolResult?.id === "tool-e2e-consensus-vote-c") {
    text(response, "Cost agent voted for pagination.");
    return finish(response);
  }
  if (latestToolResult?.id === "tool-e2e-consensus-open") {
    toolUse(response, "tool-e2e-consensus-spawn-a", "sessions_spawn", { task: "E2E_CONSENSUS_CHILD_ARCHITECT pick a fix", label: "Architect", collect: true }, 0);
    toolUse(response, "tool-e2e-consensus-spawn-b", "sessions_spawn", { task: "E2E_CONSENSUS_CHILD_VERIFIER pick a fix", label: "Verifier", collect: true }, 1);
    toolUse(response, "tool-e2e-consensus-spawn-c", "sessions_spawn", { task: "E2E_CONSENSUS_CHILD_COST pick a fix", label: "Cost agent", collect: true }, 2);
    return finish(response, "tool_use");
  }
  if (String(latestToolResult?.id ?? "").startsWith("tool-e2e-consensus-spawn-")) {
    text(response, "The panel is voting.");
    return finish(response);
  }
  if (source.includes("E2E_CONSENSUS_CHILD_ARCHITECT")) {
    toolUse(response, "tool-e2e-consensus-vote-a", "cast_vote", { option: "Add the index" });
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_CONSENSUS_CHILD_VERIFIER")) {
    toolUse(response, "tool-e2e-consensus-vote-b1", "cast_vote", { option: "Paginate the list", reason: "Not sure yet" });
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_CONSENSUS_CHILD_COST")) {
    toolUse(response, "tool-e2e-consensus-vote-c", "cast_vote", { option: "Paginate the list", reason: "Avoids a migration on the hot table" });
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_AGENT_CONSENSUS")) {
    toolUse(response, "tool-e2e-consensus-open", "convene_consensus", {
      question: "Which fix should we ship?",
      options: [{ label: "Add the index", detail: "one migration" }, { label: "Paginate the list", detail: "no migration" }],
      quorum: 0.5,
      round: 1,
    });
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_SUBAGENTS_COORDINATE")) {
    toolUse(response, "tool-e2e-sessions-list", "sessions_list", {});
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-sessions-list") {
    const sessions = latestToolResult.result?.sessions ?? [];
    const child = sessions.find((session) => session.parentSessionKey || session.subagentStatus);
    if (!child?.sessionKey) {
      text(response, "No child session was visible.");
      return finish(response);
    }
    toolUse(response, "tool-e2e-sessions-history", "sessions_history", {
      sessionKey: child.sessionKey,
      limit: 20,
    });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-sessions-history") {
    const sessionKey = latestToolResult.result?.sessionKey;
    toolUse(response, "tool-e2e-sessions-send", "sessions_send", {
      sessionKey,
      message: "E2E_CROSS_SESSION",
      timeoutSeconds: 10,
    });
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-sessions-send") {
    text(response, `Coordination complete: ${latestToolResult.result?.reply ?? "no reply"}`);
    return finish(response);
  }
  // Inter-session prompts include the sender title. Check the payload before
  // the title-based launch fixture so a parent named E2E_SUBAGENTS_START does
  // not make its child spawn another agent.
  if (source.includes("E2E_CROSS_SESSION")) {
    text(response, "Cross-session reply from child.");
    return finish(response);
  }
  if (source.includes("E2E_SUBAGENTS_MULTI")) {
    toolUse(response, "tool-e2e-subagent-a", "sessions_spawn", { task: "E2E_SUBAGENT_CHILD quick", label: "Quick researcher" }, 0);
    toolUse(response, "tool-e2e-subagent-b", "sessions_spawn", { task: "E2E_SUBAGENT_CHILD_SLOW", label: "Slow verifier" }, 1);
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_SUBAGENT_CHILD_SLOW")) {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    text(response, "Slow verifier result: all checks passed.");
    return finish(response);
  }
  if (latestToolResult?.id === "tool-e2e-route-typo") {
    text(response, "The deep route started a subagent; the typo route was refused.");
    return finish(response);
  }
  if (source.includes("E2E_SUBAGENTS_ROUTE")) {
    toolUse(response, "tool-e2e-route-spawn", "sessions_spawn", { task: "E2E_SUBAGENT_CHILD routed", label: "Routed worker", route: "deep" }, 0);
    toolUse(response, "tool-e2e-route-typo", "sessions_spawn", { task: "E2E_SUBAGENT_CHILD typo", label: "Typo route", route: "no-such-route" }, 1);
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_SUBAGENTS_START")) {
    toolUse(response, "tool-e2e-subagent-spawn", "sessions_spawn", {
      task: "E2E_SUBAGENT_CHILD",
      label: "Fixture researcher",
    });
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_SUBAGENT_CHILD")) {
    text(response, "Subagent child result: the fixture contract is working.");
    return finish(response);
  }
  // A tool result means PI has completed the real tool call and is asking the
  // fixture for the final assistant message.
  if (latestToolResult?.id === "tool-e2e-suggest-b" || latestToolResult?.id === "tool-e2e-suggest-a") {
    text(response, "I flagged two follow-ups as suggestion cards instead of doing them now.");
    return finish(response);
  }
  // Text, a tool call, then the final answer, in one turn.
  if (!naming && source.includes("E2E_MIDTURN_MESSAGE")) {
    text(response, "**What to check** for the checkout alert\n\n1. Is the error rate up on every host or only a few? Look at the [service dashboard](https://example.com/dashboard/checkout).\n2. Any new error patterns in the [error logs](https://example.com/logs?query=status%3Aerror).", 0);
    toolUse(response, "tool-e2e-midturn", "read", { path: `${workspace}/fixture.txt` }, 1);
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id === "tool-e2e-midturn") {
    text(response, "Started two helpers in the background; I'll report when they're back.");
    return finish(response);
  }
  if (source.includes("tool_result")) {
    text(response, "# Tool complete\n\n- output received\n- **Markdown verified**\n\n```text\nfixture-ok\n```\n\n| Check | Result |\n| --- | --- |\n| Tool | Passed |");
    return finish(response);
  }
  if (source.includes("Draft a Jira work item")) {
    // Utility-model draft for the Jira create dialog: picks CI-1 when offered.
    // "Docs cleanup" names a key outside the candidates to show that state.
    const parent = source.includes("SESSION TITLE: Docs cleanup") ? "DOCS-7" : source.includes("CI-1 | Epic") ? "CI-1" : "";
    const description = "## Context\n\nThe retry wrapper in `ci/run.sh` hides flaky failures.\n\n## Scope\n\n- Surface the first failure\n- Keep one retry for network errors\n\n## Acceptance criteria\n\n- Flaky jobs report the original error\n- Retries are logged with their cause";
    text(response, JSON.stringify({ summary: "Surface flaky CI failures instead of retrying silently", description, parent }));
    return finish(response);
  }
  if (source.includes("Name this coding-agent session and its Git branch")) {
    // Utility-model names for a new worktree session without an operator
    // branch name: a descriptive title plus a branch HUI must strip of its prefix.
    // A prompt containing E2E_HOLD_NAMING waits for POST
    // /control/release-replay, so a check can observe "Naming worktree".
    if (source.includes("E2E_HOLD_NAMING")) {
      const released = await new Promise((resolve) => {
        const release = () => { replayWaiters.delete(release); resolve(true); };
        replayWaiters.add(release);
        response.once("close", () => { replayWaiters.delete(release); resolve(false); });
        signalReplayReady();
      });
      if (!released) return;
    }
    text(response, "Title: Improve session naming\nBranch: feature/improve-session-naming");
    return finish(response);
  }
  // HUI's own Task progress card: the utility model answers in a summary and a plan.
  if (source.includes("Track the task progress of this coding-agent session")) {
    if (source.includes("E2E_PROGRESS_DONE")) {
      text(response, "Summary: Browser fixture, the plan is complete\nPlan:\n- done: Read fixture\n- done: Verify presentation\n- done: Report the plan");
      return finish(response);
    }
    const second = source.includes("E2E_PROGRESS_TWO");
    text(response, second
      ? "Summary: Browser fixture, the plan moved on\nPlan:\n- done: Read fixture\n- done: Verify presentation\n- doing: Report the plan"
      : "Summary: Browser fixture, HUI's utility model writes this\nPlan:\n- done: Read fixture\n- doing: Verify presentation");
    return finish(response);
  }
  if (source.includes("Generate a concise session title (3-6 words, max 60 characters)")) {
    // E2E_HOLD_NAMING waits for POST /control/release-replay, so a check can
    // see a plain session open under its provisional title before this answer.
    if (source.includes("E2E_HOLD_NAMING")) {
      const released = await new Promise((resolve) => {
        const release = () => { replayWaiters.delete(release); resolve(true); };
        replayWaiters.add(release);
        response.once("close", () => { replayWaiters.delete(release); resolve(false); });
        signalReplayReady();
      });
      if (!released) return;
    }
    text(response, "Improve session naming");
    return finish(response);
  }
  if (source.includes("Name the Git branch")) {
    // Utility-model worktree name for a session started in a new worktree, deliberately
    // with a prefix, type word and Jira key that HUI must strip.
    text(response, "feature/CI-2-fix-rate-limit-jira-proxy");
    return finish(response);
  }
  if (source.includes("E2E_PULL_REQUEST")) {
    // Prints a PR URL from a command HUI recognizes as `gh pr create`, so the
    // session row gets a pull request badge without touching GitHub.
    const input = { command: "printf '%s\\n' 'https://github.com/hui-e2e/fixture/pull/7' # gh pr create", timeout: 120 };
    event(response, { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "tool-e2e-pull-request", name: "bash", input: {} } });
    event(response, { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
    event(response, { type: "content_block_stop", index: 0 });
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_PRINT_ENV")) {
    // The HUI and PI directories and HUI-held secrets an agent shell inherits, if any.
    const input = { command: "env | grep -E '^(HUI_CONFIG_DIR|HUI_DURABLE_DIR|PI_CODING_AGENT_DIR|HUI_SECRET_[0-9A-F]+|HUI_WORKER_SECRETS)=' ; echo env-done", timeout: 120 };
    event(response, { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "tool-e2e-env", name: "bash", input: {} } });
    event(response, { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
    event(response, { type: "content_block_stop", index: 0 });
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_PRINT_INTEGRATIONS")) {
    // The gateway's integration logins a shell on the worker reads, as HUI's mirror points it at them.
    const input = { command: "printf 'GH=%s\\nPUP=%s\\nSTORAGE=%s\\nATLASSIAN=%s\\n' \"$GH_CONFIG_DIR\" \"$PUP_CONFIG_DIR\" \"$DD_TOKEN_STORAGE\" \"$ATLASSIAN_API_TOKEN\" ; echo integrations-done", timeout: 120 };
    event(response, { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "tool-e2e-integrations", name: "bash", input: {} } });
    event(response, { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
    event(response, { type: "content_block_stop", index: 0 });
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_COMMAND")) {
    const command = source.includes("E2E_COMMAND_RUNNING")
      ? `curl --silent --show-error --noproxy '*' --fail http://127.0.0.1:${port}/control/wait-command`
      : source.includes("E2E_COMMAND_FAILURE") ? "false" : "printf '%s\\n' 'command fixture' 42 | head -n 2";
    const input = { command, timeout: 120 };
    event(response, { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "tool-e2e-command", name: "bash", input: {} } });
    event(response, { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } });
    event(response, { type: "content_block_stop", index: 0 });
    return finish(response, "tool_use");
  }
  // OptChat's own tools on the conversation's first two messages, and on a line that does not exist.
  if (source.includes("E2E_ZOOM")) {
    toolUse(response, "tool-e2e-zoom-message", "zoom", { id: 0, n: 1 }, 0);
    toolUse(response, "tool-e2e-zoom-lines", "zoom", { id: 0, n: 2 }, 1);
    toolUse(response, "tool-e2e-zoom-missing", "zoom", { id: 1, n: 2 }, 2);
    toolUse(response, "tool-e2e-date", "date", { id: 0 }, 3);
    return finish(response, "tool_use");
  }
  // OptChat's search: a hit, no hit, nothing to search for, and a limit it reports.
  if (source.includes("E2E_SEARCH")) {
    toolUse(response, "tool-e2e-search-hits", "search_chat", { query: "OPT_SEARCH_TARGET" }, 0);
    toolUse(response, "tool-e2e-search-none", "search_chat", { query: "nothing here mentions this phrase" }, 1);
    toolUse(response, "tool-e2e-search-empty", "search_chat", { query: "   " }, 2);
    toolUse(response, "tool-e2e-search-limited", "search_chat", { query: "OPT_SEARCH_TARGET", limit: 1 }, 3);
    return finish(response, "tool_use");
  }
  if (latestToolResult?.id?.startsWith("tool-e2e-watcher-")) {
    text(response, "Watchers are running; HUI shows them in this conversation.");
    return finish(response);
  }
  if (source.includes("E2E_WATCHER")) {
    toolUse(response, "tool-e2e-watcher-quick", "watcher", {
      action: "start",
      purpose: "Post /merge when approved",
      target: "https://github.com/ddoghq/web-ui/pull/21532",
      outcome: "post /merge",
      command: "printf 'posted /merge\\n'",
    }, 0);
    toolUse(response, "tool-e2e-watcher-long", "watcher", {
      action: "start",
      purpose: "Wait for #21532 review signals",
      command: "printf 'watching #21532\\n'; sleep 600",
    }, 1);
    return finish(response, "tool_use");
  }
  // A gateway extension's tool, which only exists when the enabled extension declared it.
  if (source.includes("E2E_GATEWAY_TOOL")) {
    toolUse(response, "tool-e2e-gateway", "ext_hello_greet", { name: "Ada" });
    return finish(response, "tool_use");
  }
  // A tool a PI extension registers, which only exists when the runtime loaded it.
  if (source.includes("E2E_EXTENSION_TOOL")) {
    toolUse(response, "tool-e2e-extension", "fixture_echo", { text: "from the model" });
    return finish(response, "tool_use");
  }
  // A cost investigation ends with follow-ups; the fixture files one as a suggestion card.
  if (source.includes("cost-investigation")) {
    toolUse(response, "tool-e2e-cost-followup", "suggest_task", {
      title: "Add a lint that fails on whole-file reads of generated files",
      problem: "The history's `bash` calls returned 8.4M characters over 120 calls, and half of that came from reading two generated files whole. A check would catch the next session that does it.",
      fix: "Add a lint rule to the service that fails on whole-file reads under `generated/` and names the narrower command to use, then run it in CI.",
      cwd: workspace,
    });
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_SUGGEST_TASK")) {
    toolUse(response, "tool-e2e-suggest-a", "suggest_task", {
      title: "Replace native terminal switcher select with HUI picker",
      problem: "The terminal pane header in `src/components/terminal-pane.ts` still switches terminals with a native `<select>`. It renders the browser's own dropdown, so it looks different from every other HUI picker and ignores the theme.",
      fix: "Render the switcher with `renderPicker` from `src/views/settings-picker.ts`, as the panel selector already does, and cover keyboard selection with a focused test.",
    }, 0);
    toolUse(response, "tool-e2e-suggest-b", "suggest_task", {
      title: "Investigate transcript jump after reconnect",
      problem: "After the event stream reconnects, the transcript sometimes scrolls back to the top even though auto-follow was on. Seen twice with long sessions; not reproduced on demand yet.",
    }, 1);
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_PROGRESS")) {
    text(response, "Working through the fixture.");
    return finish(response);
  }
  if (source.includes("E2E_RICH") || source.includes("E2E_TOOL_FAILURE")) {
    event(response, { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } });
    event(response, { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Inspecting the fixture." } });
    event(response, { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "e2e-signature" } });
    event(response, { type: "content_block_stop", index: 0 });
    const path = source.includes("E2E_TOOL_FAILURE") ? `${workspace}/missing.txt` : `${workspace}/fixture.txt`;
    event(response, { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "tool-e2e-1", name: "read", input: {} } });
    event(response, { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify({ path }) } });
    event(response, { type: "content_block_stop", index: 1 });
    return finish(response, "tool_use");
  }
  if (source.includes("E2E_ABORT")) {
    event(response, { type: "content_block_start", index: 0, content_block: { type: "text", text: "", citations: null } });
    event(response, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Abort prefix" } });
    request.on("close", () => response.end());
    return;
  }
  if (source.includes("E2E_THINKING")) {
    event(response, { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } });
    event(response, { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Weighing the fixture." } });
    event(response, { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "e2e-signature" } });
    event(response, { type: "content_block_stop", index: 0 });
    text(response, "Thought it through.", 1);
    return finish(response);
  }
  if (source.includes("E2E_REPLAY")) {
    event(response, { type: "content_block_start", index: 0, content_block: { type: "text", text: "", citations: null } });
    event(response, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Replay prefix — " } });
    if (!(await heldUntilRelease(response))) return;
    event(response, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "replay suffix" } });
    event(response, { type: "content_block_stop", index: 0 });
    return finish(response);
  }

  // PI's compaction summarizer; a distinct reply shows where the summary lands.
  // E2E_SLOW_COMPACT in the conversation holds it until POST
  // /control/release-replay, so a check can watch, queue into or cancel it.
  if (flattenedText(body.system).includes("context summarization assistant")) {
    if (source.includes("E2E_SLOW_COMPACT") && !(await heldUntilRelease(response))) return;
    text(response, "FIXTURE_SUMMARY");
    return finish(response);
  }
  // E2E_CONTEXT_HOLDS followed by words answers which of them the request holds outside that question.
  const wanted = /E2E_CONTEXT_HOLDS(?: [A-Z0-9_]+)+/u.exec(source)?.[0];
  if (wanted) {
    const rest = JSON.stringify([body.system, body.messages]).replaceAll(wanted, "");
    text(response, `Earlier context: ${wanted.split(" ").slice(1).map((word) => `${word} ${rest.includes(word) ? "yes" : "no"}`).join(", ")}`);
    return finish(response);
  }
  // A prompt that is only a file attachment (CHAT-098): HUI's message carries the file's absolute path, so the reply
  // names it. Only a file whose name the journey marks `file-only-` takes this branch; every other request falls
  // through to the replies below unchanged.
  const promptText = (Array.isArray(body.messages?.at(-1)?.content) ? body.messages.at(-1).content : [])
    .filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n");
  const manifest = /<!-- hui-attachments:v1:([A-Za-z0-9_-]+) -->/u.exec(promptText)?.[1];
  let manifestFiles = [];
  if (manifest !== undefined) {
    try { manifestFiles = JSON.parse(Buffer.from(manifest, "base64url").toString("utf8")); } catch { manifestFiles = []; }
  }
  const fileOnly = Array.isArray(manifestFiles)
    ? manifestFiles.find((entry) => entry?.kind === "file" && typeof entry.name === "string" && entry.name.startsWith("file-only-"))
    : undefined;
  if (fileOnly) {
    await text(response, `File received: ${fileOnly.path}`);
    return finish(response);
  }
  // Attachment requests reach this branch. The request log is the proof that
  // PI, not merely HUI's HTTP boundary, received the image/file-expanded input.
  // E2E_SLOW_TTFT keeps the answer going 600 ms after its first token, so the token reaches HUI in its own partial.
  await text(response, source.includes("image") ? "Attachment received by PI." : "Fixture response.", 0, source.includes("E2E_SLOW_TTFT") ? 600 : 0);
  finish(response);
}).listen(port, "127.0.0.1", () => {
  port = server.address().port;
  process.stdout.write(`HUI E2E provider: http://127.0.0.1:${port}/v1\n`);
});
