/**
 * The contract that HUI's managed browser does not announce itself as an
 * automation client: no `webdriver` flag, no headless user agent, client hints
 * that agree with the page's own brands, a viewport that fits a real screen,
 * element probes the page can neither see nor break, input a person could have
 * made, and console entries from before the caller asked for them.
 *
 * Every check lands in one `failures` list instead of stopping at the first,
 * so a single run names every tell the browser still gives away.
 */
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import type { BrowserSettings } from "../hui-settings.ts";
import { resolveBrowserExecutable } from "./executable.ts";
import { ManagedBrowser, type BrowserToolResult } from "./manager.ts";

/**
 * One page that measures what the browser says about itself, poisons the main
 * world's element probes and counts their use, and records what the input it
 * receives looked like. It never calls a method it poisoned itself.
 */
const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Automation tells</title>
<style>
  body { margin: 0; font: 14px/1.4 system-ui, sans-serif; }
  #text { position: absolute; left: 20px; top: 56px; width: 320px; }
  #pick { position: absolute; left: 20px; top: 96px; }
  #go { position: absolute; left: 20px; top: 136px; width: 160px; height: 44px; }
  #out, #out2 { position: absolute; left: 260px; }
  #out { top: 148px; }
  #out2 { top: 176px; }
  #tells { position: absolute; left: 20px; top: 220px; width: 1240px; overflow: hidden; white-space: pre; font: 11px monospace; }
  #log { position: absolute; left: 20px; top: 460px; width: 1240px; overflow: hidden; white-space: pre; font: 11px monospace; }
</style>
<script>
  // A page can poison its own main world; a browser that probes the page from
  // there is both visible to it and breakable by it. Count every hit.
  window.__poison = 0;
  window.__emptyList = function () {
    return { length: 0, item: function () { return null; }, [Symbol.iterator]: function* () {} };
  };
  Element.prototype.getClientRects = function () { window.__poison += 1; return window.__emptyList(); };
  Element.prototype.getBoundingClientRect = function () {
    window.__poison += 1;
    return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  };
  Element.prototype.closest = function () { window.__poison += 1; return null; };
  document.querySelectorAll = function () { window.__poison += 1; return window.__emptyList(); };
</script>
</head>
<body>
<h1>Automation tells</h1>
<input id="text" aria-label="Message">
<select id="pick" aria-label="Pick">
  <option value="a">Apple</option>
  <option value="b">Banana</option>
  <option value="c">Cherry</option>
  <option value="d">Date</option>
</select>
<button id="go">Go</button>
<p id="out">idle</p>
<p id="out2">unpicked</p>
<pre id="tells" aria-hidden="true">pending</pre>
<pre id="settled" aria-hidden="true">pending</pre>
<pre id="log" aria-hidden="true">{}</pre>
<div style="height:3000px"></div>
<script>
(function () {
  const tells = document.getElementById('tells');
  const mirrorSlot = document.getElementById('log');
  const out = document.getElementById('out');
  const out2 = document.getElementById('out2');
  const pick = document.getElementById('pick');

  window.__log = { moves: [], mouse: [], keys: [], inputs: [], changes: [], poison: 0 };
  const mirror = function () {
    window.__log.poison = window.__poison;
    mirrorSlot.textContent = JSON.stringify(window.__log);
  };

  addEventListener('mousemove', function (event) {
    window.__log.moves.push([event.clientX, event.clientY, event.movementX, event.movementY, event.isTrusted]);
    mirror();
  }, true);
  addEventListener('mousedown', function (event) {
    window.__log.mouse.push({ type: 'mousedown', isTrusted: event.isTrusted, at: performance.now() });
    mirror();
  }, true);
  addEventListener('mouseup', function (event) {
    window.__log.mouse.push({ type: 'mouseup', isTrusted: event.isTrusted, at: performance.now() });
    mirror();
  }, true);
  addEventListener('click', function (event) {
    window.__log.mouse.push({ type: 'click', isTrusted: event.isTrusted, at: performance.now() });
    mirror();
  }, true);
  addEventListener('keydown', function (event) {
    window.__log.keys.push([event.type, event.key, event.code, event.isTrusted, event.shiftKey]);
    mirror();
  }, true);
  addEventListener('keyup', function (event) {
    window.__log.keys.push([event.type, event.key, event.code, event.isTrusted, event.shiftKey]);
    mirror();
  }, true);
  addEventListener('input', function (event) {
    window.__log.inputs.push([event.target && event.target.id ? event.target.id : '', event.isTrusted]);
    mirror();
  }, true);
  addEventListener('change', function (event) {
    window.__log.changes.push([event.target.tagName, event.target.value, event.isTrusted]);
    mirror();
  }, true);

  document.getElementById('go').addEventListener('click', function () {
    out.textContent = 'clicked';
    console.log('hi from the click handler');
  });
  pick.addEventListener('change', function () {
    out2.textContent = 'picked ' + pick.value;
  });

  console.log('hi from the fixture');

  // Read once, before anything else can act, so the poison count is a baseline.
  const facts = {
    webdriver: navigator.webdriver,
    ua: navigator.userAgent,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    screenWidth: screen.width,
    screenHeight: screen.height,
    screenAvailWidth: screen.availWidth,
    dpr: window.devicePixelRatio,
    brands: navigator.userAgentData ? navigator.userAgentData.brands : null,
    poisoned: {
      getClientRects: String(Element.prototype.getClientRects).indexOf('__poison') !== -1,
      getBoundingClientRect: String(Element.prototype.getBoundingClientRect).indexOf('__poison') !== -1,
      closest: String(Element.prototype.closest).indexOf('__poison') !== -1,
      querySelectorAll: String(document.querySelectorAll).indexOf('__poison') !== -1,
    },
    poison: window.__poison,
    ready: true,
  };
  const publish = function (high) {
    facts.high = high;
    tells.textContent = JSON.stringify(facts);
  };
  const failed = function (error) {
    facts.highError = String(error);
    publish(null);
  };
  if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
    navigator.userAgentData
      .getHighEntropyValues(['fullVersionList', 'platformVersion', 'architecture', 'bitness', 'model', 'uaFullVersion'])
      .then(publish, failed);
  } else {
    publish(null);
  }

  // The window once the document and its frame have settled, which is the
  // state a page's own script reads. Why the parse-time read is not the one
  // asserted: see the note above this test.
  addEventListener('load', function () {
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        document.getElementById('settled').textContent = JSON.stringify({
          settled: true,
          outerWidth: window.outerWidth,
          outerHeight: window.outerHeight,
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          screenWidth: screen.width,
          screenHeight: screen.height,
        });
      });
    });
  });
})();
</script>
</body>
</html>`;

/** The page's own text, without the boundary markers a tool result wraps it in. */
const pageText = (text: string): string => {
  const match = /--- HUI_PAGE_CONTENT nonce=[0-9a-f]+ origin=\S* ---\n([\s\S]*?)\n--- END_HUI_PAGE_CONTENT nonce=[0-9a-f]+ ---/u.exec(text);
  return (match?.[1] ?? text).trimEnd();
};

/** A `<pre>` the fixture fills with JSON, or undefined when the page has not written it yet. */
const readJson = (text: string): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = JSON.parse(pageText(text));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
};

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");
const numberOf = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : Number.NaN);
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const tupleOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const recordOf = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {});

/** `"Chromium";v="158", "Not=A?Brand";v="24"` as sorted `brand version` pairs. */
const secChUaPairs = (header: string): string[] => [...header.matchAll(/"([^"]*)";v="([^"]*)"/gu)].map((match) => `${match[1]} ${match[2]}`).sort();
const brandPairs = (brands: unknown): string[] => listOf(brands)
  .map((entry) => recordOf(entry))
  .map((entry) => `${textOf(entry["brand"])} ${textOf(entry["version"])}`)
  .sort();

const detected = await resolveBrowserExecutable("");

test("the managed browser gives a page no sign that an automation client drives it", {
  skip: !detected.executable,
  timeout: 120_000,
}, async (t) => {
  let documentHeaders: IncomingHttpHeaders | undefined;
  const dir = await mkdtemp(join(tmpdir(), "hui-browser-tells-"));
  const server = createServer((request, response) => {
    if ((request.url ?? "/") === "/") documentHeaders ??= request.headers;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(PAGE);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const settings: BrowserSettings = { enabled: true, headless: true, executablePath: "", mirrorState: false, allowedOrigins: [] };
  const browser = new ManagedBrowser({ profileDir: join(dir, "profile"), readSettings: async () => settings });
  t.onTestFinished(async () => {
    await browser.stop();
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const failures: string[] = [];
  const check = (acceptable: boolean, entry: string): void => {
    if (!acceptable) failures.push(entry);
  };
  const call = (params: Record<string, unknown>) => browser.tool("alpha", params, { cwd: dir });
  /** One tool call whose failure is a named entry: a tell must never turn into a crash. */
  const attempt = async (label: string, params: Record<string, unknown>): Promise<BrowserToolResult | undefined> => {
    try {
      return await call(params);
    } catch (error) {
      failures.push(`${label}: the tool refused: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  };
  const readText = async (what: string, selector: string, maxChars: number): Promise<string> => {
    const result = await attempt(`${what} of ${selector}`, { action: "get", what, selector, maxChars });
    return result ? pageText(result.text) : "";
  };

  // ── The fixture answers ──────────────────────────────────────────────────
  const opened = await attempt("open", { action: "open", url: `${origin}/` });
  assert.ok(opened, "the managed browser did not open the fixture page at all");
  await attempt("wait for the fixture", { action: "act", kind: "wait", text: '"ready":true', timeoutMs: 30_000 });
  const tells = readJson(await readText("text", "#tells", 20_000));
  assert.ok(tells, "the fixture never published its facts; nothing below could be measured");
  const high = recordOf(tells["high"]);
  const poisoned = recordOf(tells["poisoned"]);
  // The window as it stands once the document has settled, which is what the
  // page's own script and every later read see; the same object at parse time
  // rides along in `tells` so the transient stays on the record.
  //
  // `outerWidth` is asserted here rather than at parse time on purpose: Chromium
  // 158 headless reads it as 0 for the first frame of a fresh document, with and
  // without `dontSetVisibleSize`, with and without a window position, in one
  // reused tab as much as in a window created per document (measured 3 of 14
  // runs, and 1 of 5). No launch switch or emulation payload removes it, so what
  // a page is asked for is the value it sees once its window has settled.
  // The fixture writes that window after its load event, so the read waits for
  // it rather than racing it.
  await attempt("wait for the settled window", { action: "act", kind: "wait", text: '"settled":true', timeoutMs: 30_000 });
  const settled = readJson(await readText("text", "#settled", 4_000));
  assert.ok(settled, "the fixture never published the window it settled into");
  assert.ok(settled["settled"] === true, "the fixture never published the window it settled into");

  // ── Identity ─────────────────────────────────────────────────────────────
  check(tells["webdriver"] === false, `navigator.webdriver: expected false, got ${JSON.stringify(tells["webdriver"])}`);
  for (const name of ["getClientRects", "getBoundingClientRect", "closest", "querySelectorAll"]) {
    check(poisoned[name] === true, `fixture poison ${name}: expected the page's own override to be in place, got ${JSON.stringify(poisoned[name])}`);
  }
  const headers = documentHeaders ?? {};
  const userAgentHeader = textOf(headers["user-agent"]);
  check(!/headlesschrome/iu.test(userAgentHeader), `user-agent request header: expected no HeadlessChrome, got ${JSON.stringify(userAgentHeader)}`);
  check(!/headlesschrome/iu.test(textOf(tells["ua"])), `navigator.userAgent: expected no HeadlessChrome, got ${JSON.stringify(tells["ua"])}`);
  const hints = textOf(headers["sec-ch-ua"]);
  check(hints.length > 0, `sec-ch-ua request header: expected the page request to carry one, got ${JSON.stringify(hints)}`);
  const headerPairs = secChUaPairs(hints);
  const pagePairs = brandPairs(tells["brands"]);
  check(JSON.stringify(headerPairs) === JSON.stringify(pagePairs), `sec-ch-ua brands: expected the page's ${JSON.stringify(pagePairs)}, got ${JSON.stringify(headerPairs)}`);
  const fullVersions = listOf(high["fullVersionList"]).map(recordOf);
  check(fullVersions.length > 0, `high.fullVersionList: expected a non-empty list, got ${JSON.stringify(fullVersions)}`);
  for (const entry of fullVersions) {
    check(textOf(entry["version"]).length > 0, `high.fullVersionList ${JSON.stringify(entry["brand"])}: expected a non-empty version, got ${JSON.stringify(entry["version"])}`);
  }
  check(textOf(high["platformVersion"]).length > 0, `high.platformVersion: expected a non-empty string, got ${JSON.stringify(high["platformVersion"])}`);

  // ── Geometry ─────────────────────────────────────────────────────────────
  check(numberOf(tells["screenWidth"]) >= numberOf(tells["innerWidth"]), `screen.width: expected at least innerWidth ${JSON.stringify(tells["innerWidth"])}, got ${JSON.stringify(tells["screenWidth"])}`);
  check(numberOf(tells["screenHeight"]) >= numberOf(tells["innerHeight"]), `screen.height: expected at least innerHeight ${JSON.stringify(tells["innerHeight"])}, got ${JSON.stringify(tells["screenHeight"])}`);
  check(numberOf(settled["outerWidth"]) > 0, `outerWidth: expected more than 0, got ${JSON.stringify(settled["outerWidth"])} (at parse ${JSON.stringify(tells["outerWidth"])})`);
  check(numberOf(settled["outerHeight"]) > 0, `outerHeight: expected more than 0, got ${JSON.stringify(settled["outerHeight"])}`);

  // ── Probes are neither visible to the page nor breakable by it ───────────
  check(tells["poison"] === 0, `__poison before the first action: expected 0, got ${JSON.stringify(tells["poison"])}`);
  const snapshot = await attempt("snapshot", { action: "snapshot" });
  const snapshotText = snapshot?.text ?? "";
  const refOf = (pattern: RegExp, name: string): string | undefined => {
    const ref = pattern.exec(snapshotText)?.[1];
    if (!ref) failures.push(`snapshot: no ref for ${name}, so the page could not be acted on`);
    return ref;
  };
  const goRef = refOf(/button "Go" \[ref=(e\d+)\]/u, "button Go");
  const textRef = refOf(/textbox "Message" \[ref=(e\d+)\]/u, "textbox Message");
  const pickRef = refOf(/combobox "Pick" \[ref=(e\d+)\]/u, "combobox Pick");

  const visible = goRef ? await attempt("is visible #go", { action: "is", state: "visible", ref: goRef }) : undefined;
  if (visible) check(visible.details["value"] === true, `is visible of #go: expected true, got ${JSON.stringify(visible.details["value"])}`);
  const box = goRef ? await attempt("get box #go", { action: "get", what: "box", ref: goRef }) : undefined;
  if (box) {
    const measured = recordOf(box.details["box"]);
    check(numberOf(measured["width"]) > 0 && numberOf(measured["height"]) > 0, `get box of #go: expected a box bigger than 0×0, got ${JSON.stringify(measured["width"])}×${JSON.stringify(measured["height"])}`);
  }
  const count = await attempt("get count #go", { action: "get", what: "count", selector: "#go" });
  if (count) check(count.details["count"] === 1, `get count of #go: expected 1, got ${JSON.stringify(count.details["count"])}`);

  if (goRef) await attempt("act click #go", { action: "act", kind: "click", ref: goRef });
  if (textRef) await attempt("act type #text", { action: "act", kind: "type", ref: textRef, text: "Hello 3" });
  if (pickRef) await attempt("act select #pick", { action: "act", kind: "select", ref: pickRef, values: ["c"] });

  const clicked = await readText("text", "#out", 2_000);
  check(clicked === "clicked", `#out after clicking Go: expected "clicked", got ${JSON.stringify(clicked)}`);
  const pickedOut = await readText("text", "#out2", 2_000);
  check(pickedOut === "picked c", `#out2 after selecting: expected "picked c", got ${JSON.stringify(pickedOut)}`);
  const typed = textRef ? await attempt("get value #text", { action: "get", what: "value", ref: textRef }) : undefined;
  if (typed) {
    const value = (/: ([\s\S]*)$/u.exec(typed.text)?.[1] ?? "").trim();
    check(value === "\"Hello 3\"", `#text value after typing: expected ${JSON.stringify("Hello 3")}, got ${value || JSON.stringify(typed.text)}`);
  }
  const picked = pickRef ? await attempt("get value #pick", { action: "get", what: "value", ref: pickRef }) : undefined;
  if (picked) {
    const value = (/: ([\s\S]*)$/u.exec(picked.text)?.[1] ?? "").trim();
    check(value === "\"c\"", `#pick value after selecting: expected ${JSON.stringify("c")}, got ${value || JSON.stringify(picked.text)}`);
  }

  // One more event after every read above: the fixture mirrors its log on each
  // event, so this refresh makes the poison count below cover every probe.
  if (goRef) await attempt("act hover #go", { action: "act", kind: "hover", ref: goRef });
  const scrolled = await attempt("act scroll", { action: "act", kind: "scroll", deltaY: 900 });
  if (scrolled) {
    const reached = Number(/the page is at y=(\d+)/u.exec(scrolled.text)?.[1] ?? 0);
    check(reached > 0, `scroll by 900 px: expected the page to move below y=0, got ${JSON.stringify(scrolled.text)}`);
  }

  // ── Input is a person's ─────────────────────────────────────────────────
  const log = readJson(await readText("text", "#log", 30_000)) ?? {};
  const moves = listOf(log["moves"]).map(tupleOf);
  check(moves.length >= 6, `mousemove entries around the click: expected at least 6, got ${moves.length}`);
  const untrustedMoves = moves.filter((move) => move[4] !== true);
  check(moves.length > 0 && untrustedMoves.length === 0, `mousemove isTrusted: expected every entry trusted, got ${untrustedMoves.length} untrusted of ${moves.length}`);
  const distinct = new Set(moves.map((move) => `${String(move[0])},${String(move[1])}`));
  check(distinct.size >= 4, `mousemove coordinates: expected at least 4 distinct positions, got ${distinct.size}`);
  const travelled = moves.filter((move) => numberOf(move[2]) !== 0 || numberOf(move[3]) !== 0);
  check(travelled.length >= 4, `mousemove movement: expected at least 4 entries with a non-zero movementX or movementY, got ${travelled.length}`);

  const mouse = listOf(log["mouse"]).map(recordOf);
  const dwells: number[] = [];
  let pressedAt: number | undefined;
  for (const entry of mouse) {
    if (entry["type"] === "mousedown") pressedAt = numberOf(entry["at"]);
    if (entry["type"] === "mouseup" && pressedAt !== undefined) {
      dwells.push(numberOf(entry["at"]) - pressedAt);
      pressedAt = undefined;
    }
  }
  check(dwells.length > 0, `mouse dwell: expected a mousedown and a mouseup to press and release, got ${dwells.length} pairs`);
  for (const [index, dwell] of dwells.entries()) {
    check(dwell >= 40, `mouse dwell ${index + 1}: expected at least 40 ms between press and release, got ${dwell.toFixed(1)} ms`);
  }
  for (const type of ["mousedown", "mouseup", "click"]) {
    const entries = mouse.filter((entry) => entry["type"] === type);
    const untrusted = entries.filter((entry) => entry["isTrusted"] !== true);
    check(entries.length > 0 && untrusted.length === 0, `${type} isTrusted: expected at least one trusted entry, got ${entries.length} entries with ${untrusted.length} untrusted`);
  }

  const keys = listOf(log["keys"]).map(tupleOf);
  check(keys.length >= 14, `key events for "Hello 3": expected at least 14 (a keydown and a keyup per character), got ${keys.length}`);
  const untrustedKeys = keys.filter((entry) => entry[3] !== true);
  check(keys.length > 0 && untrustedKeys.length === 0, `key isTrusted: expected every key entry trusted, got ${untrustedKeys.length} untrusted of ${keys.length}`);
  // A capital is Shift's own doing: a page that sees `key: "H"` without `shiftKey` has seen a
  // keyboard no person owns, so the modifier has to agree with the character on every key event.
  const shifted = new Map<string, boolean | undefined>();
  for (const entry of keys) shifted.set(textOf(entry[1]), entry[4] === true);
  check(shifted.get("H") === true, `shift for "H": expected shiftKey true, got ${JSON.stringify(shifted.get("H"))}`);
  for (const plain of ["e", "l", "o", " ", "3"]) {
    check(shifted.get(plain) === false, `shift for ${JSON.stringify(plain)}: expected shiftKey false, got ${JSON.stringify(shifted.get(plain))}`);
  }
  const inputs = listOf(log["inputs"]).map(tupleOf);
  const untrustedInputs = inputs.filter((entry) => entry[1] !== true);
  check(inputs.length > 0 && untrustedInputs.length === 0, `input isTrusted: expected every input entry trusted, got ${untrustedInputs.length} untrusted of ${JSON.stringify(inputs)}`);
  const changes = listOf(log["changes"]).map(tupleOf).filter((entry) => entry[1] === "c");
  check(changes.length > 0, `change entry for the select: expected one with value "c", got ${JSON.stringify(listOf(log["changes"]))}`);
  check(changes.length > 0 && changes.every((entry) => entry[2] === true), `change isTrusted: expected true, got ${JSON.stringify(changes.map((entry) => entry[2]))}`);

  // The fixture mirrors its log on every event, and the hover above came after
  // every read, so this count covers every probe this test made.
  check(log["poison"] === 0, `__poison after a snapshot, is visible, get box, get count, click, type, select and the reads above: expected 0, got ${JSON.stringify(log["poison"])}`);

  // ── Console from before the caller asked ────────────────────────────────
  const consoleOutput = await attempt("console", { action: "console" });
  if (consoleOutput) check(consoleOutput.text.includes("hi from the fixture"), `console: expected the load-time "hi from the fixture" message, got ${JSON.stringify(consoleOutput.text)}`);

  console.log(JSON.stringify({
    tells,
    log,
    headers: { "user-agent": userAgentHeader, "sec-ch-ua": hints },
    console: consoleOutput?.text,
    failures,
  }, null, 2));
  assert.deepEqual(failures, [], "automation tells");
});
