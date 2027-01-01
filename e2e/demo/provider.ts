#!/usr/bin/env node
/**
 * The scripted model behind HUI's demo videos: an Anthropic-compatible
 * provider that plays a fixed script for each demo prompt, streaming text at a
 * readable pace. Like e2e/fixtures/pi-provider-fixture.mjs it replaces only the model:
 * PI runs every tool call for real. Started by
 * `visual-verification.mjs launch --demo`. It also serves the demo's pages, and
 * the Datadog graph the recorder draws before a clip (the fake pup's snapshot).
 */
import { appendFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { agentReplyTo } from "../../server/bots-format.ts";
import { chiefsScripts } from "./chiefs-scene.ts";

const logFile = process.env["HUI_E2E_PROVIDER_LOG"] || (() => { throw new Error("HUI_E2E_PROVIDER_LOG is required"); })();
let port = Number(process.env["HUI_E2E_PROVIDER_PORT"] ?? 0);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const workspace = process.env["HUI_E2E_WORKSPACE"] ?? "";

type Call = { name: string; input: Record<string, unknown> };
/** One model response: optional thinking, text, then tool calls. Text and calls can depend on the tool results so far, latest first,
 * and a script's first calls on the message that started it. */
type Turn = { wait?: number; think?: string; say?: string | ((results: string[]) => string); calls?: Call[] | ((results: string[], prompt: string) => Call[]) };
/** A script starts when the latest user message contains `when`; `title` and `branch` answer HUI's naming prompts. */
export type Script = { when: string; title?: string; branch?: string; turns: Turn[] };

const page = (path: string) => `http://127.0.0.1:${port}${path}`;
/** The Datadog widget graph the recorder uploads (PUT /demo/datadog-graph.png) and HUI fetches as its snapshot. */
let datadogGraph: Buffer | undefined;
/** A link to Acme's signup widget over the past hour, the range its graph is drawn for. */
function signupWidget(): string {
  const to = Date.now();
  return `https://app.datadoghq.com/dashboard/sgn-fnl-acm/signup-funnel?from_ts=${to - 60 * 60_000}&to_ts=${to}&live=true&tile_focus=1001`;
}
/** The shared terminal a terminal tool result names, latest first; none fails the turn. */
function terminalId(results: string[]): string {
  for (const result of results) {
    try {
      const value = JSON.parse(result) as { terminals?: { id: string }[]; terminal?: { id: string } };
      const id = value.terminals?.[0]?.id ?? value.terminal?.id;
      if (id) return id;
    } catch { /* Not a terminal result. */ }
  }
  throw new Error("No shared terminal is open in this conversation.");
}
function replyTo(prompt: string): string {
  return agentReplyTo(prompt.slice(prompt.indexOf("[from agent: "))) ?? (() => { throw new Error("The tag carries no return address."); })();
}
/** The task progress card HUI asks the utility model for after a settled turn: the summary and plan its parser reads,
 * picked by what the conversation is about. */
const PROGRESS_CARDS: readonly [match: string, summary: string, steps: string[]][] = [
  // The tour clip's Owl page flow, Scout's routine (matched before its note, which the routine's digest also holds)
  // and Scout's seeded note. Every step is done: these turns settle.
  ["Investigate this page", "Owl found the refunds error, Piper reverted #148, and refunds are back to normal.",
    ["done: trace the refund errors to #148", "done: hand the revert to Piper", "done: confirm refunds are back to normal"]],
  ["Morning digest", "Morning digest runs weekdays at 9:00 and its digest is posted in Scout's chat.",
    ["done: set Morning digest to weekdays at 9:00", "done: post the open-PR and rollout digest"]],
  ["Heads-up: refunds roll out", "The Monday rollout is noted: refunds reach 10% of stores, with Priya owning the rollback.",
    ["done: note Monday's refunds rollout at 10%", "done: record Priya as the rollback owner"]],
  ["Start the orders CSV export", "The storefront work is split across two sessions, one brief each.",
    ["done: start Orders CSV export", "done: start Flaky checkout test", "done: report both sessions are up"]],
  ["toCsv", "The CSV export is written; the tests are running in the project.",
    ["done: read the orders page", "done: write the CSV formatter", "doing: run the tests", "todo: report back"]],
  ["formatTotal", "Totals are formatted, and the tests in your terminal come next.",
    ["done: write the currency formatter", "doing: use it on the orders page", "todo: run the tests"]],
  ["merchant validation", "Apple Pay is in the payment sheet; merchant validation is the last piece.",
    ["done: wire Apple Pay into the payment sheet", "doing: add the merchant validation endpoint", "todo: cover it with a Safari test"]],
  ["ownership check", "The reviews are in; the ownership check is the next fix.",
    ["done: read the refund endpoint", "done: run the three reviews", "doing: add the ownership check", "todo: leave partial-refund tests"]],
];
/** What HUI's rewrite asks for: the operator's draft, deepened. The draft is matched by what it is about, since the
 * rewrite prompt carries the session's context and the operator's own words under its `DRAFT PROMPT` heading. */
const REWRITES: readonly [match: string, rewrite: string][] = [
  ["build times", "Chart this week's build times from the `ci` export in the storefront repository. Compare main with pull requests day by day, and name the Wednesday cache change if that is what made builds faster. Show the chart in the reply and say which command read the export."],
  ["refund", "Rewrite the refund confirmation email in `emails/refund.js` so it names the amount and the day the money arrives. Keep it under 60 words, leave the existing template helpers alone, and prove it with the email test."],
];
/** What the demo's fake microphone transcribes to: one sentence, the way a provider answers a recording. */
const DICTATION_TEXT = "Put the slowest job under it as a table.";

function progressAnswer(digest: string): string {
  const [, summary, steps] = PROGRESS_CARDS.find(([match]) => digest.includes(match))
    ?? ["", "The change is underway.", ["done: read the request", "doing: work through the change", "todo: report back"]];
  return [`Summary: ${summary}`, "Plan:", ...steps.map((step) => `- ${step}`)].join("\n");
}

/** A browser snapshot's ref for an element, from the latest result that has it; a page without it fails the turn. */
function ref(results: string[], pattern: RegExp): string {
  for (const result of results) {
    const found = pattern.exec(result)?.[1];
    if (found) return found;
  }
  throw new Error(`The page has no ${pattern.source}.`);
}

const WIDGET = `<div id="builds">
<style>
#builds{display:grid;gap:14px}
#builds .bar{fill:var(--accent)}#builds .bar.pr{fill:var(--info)}
#builds .bar:hover{opacity:.8}
#builds text{fill:var(--muted);font:12px var(--font-body)}
#builds .value{fill:var(--text-strong);font-weight:600}
#builds .toggle{display:flex;gap:8px}
#builds .toggle button[aria-pressed=true]{background:var(--accent-fill);color:var(--accent-fg);border-color:transparent}
#builds .note{color:var(--muted)}
</style>
<div class="toggle" role="group" aria-label="Branch"><button type="button" aria-pressed="true" data-set="main">main</button><button type="button" aria-pressed="false" data-set="pr">Pull requests</button></div>
<svg viewBox="0 0 560 220" width="100%" style="max-height:200px" role="img" aria-label="Median build minutes per day"></svg>
<div class="note" id="builds-note"></div>
<script>
const data={main:[14.2,13.8,8.9,8.6,8.4],pr:[11.5,11.9,7.2,6.8,6.9]};
const days=["Mon","Tue","Wed","Thu","Fri"];
const svg=document.querySelector("#builds svg"),note=document.getElementById("builds-note");
function draw(set){
  const values=data[set],max=16;
  svg.innerHTML=values.map((v,i)=>{const h=v/max*160,x=30+i*105;return '<rect class="bar '+set+'" x="'+x+'" y="'+(180-h)+'" width="64" height="'+h+'" rx="6"></rect><text class="value" x="'+(x+32)+'" y="'+(172-h)+'" text-anchor="middle">'+v+' min</text><text x="'+(x+32)+'" y="204" text-anchor="middle">'+days[i]+'</text>'}).join("");
  const drop=Math.round((1-values[4]/values[0])*100);
  note.textContent=(set==="main"?"main":"Pull request")+" builds are "+drop+"% faster since Wednesday's cache change.";
  document.querySelectorAll("#builds button").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.set===set)));
}
document.querySelectorAll("#builds button").forEach(b=>b.addEventListener("click",()=>draw(b.dataset.set)));
draw("main");
</script>
</div>`;

const SIGNUP_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Acme · Create your account</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 -apple-system,system-ui,sans-serif;background:linear-gradient(160deg,#eef2ff,#f8fafc);color:#0f172a}
main{width:380px;padding:36px;border-radius:16px;background:#fff;box-shadow:0 20px 50px rgb(15 23 42/12%)}
h1{margin:0 0 6px;font-size:26px}p{margin:0 0 22px;color:#64748b}
label{display:block;margin:14px 0 6px;font-weight:600;font-size:14px}
input{width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid #cbd5e1;border-radius:8px;font:inherit}
button{width:100%;margin-top:22px;padding:12px;border:0;border-radius:8px;background:#4f46e5;color:#fff;font:600 16px system-ui;cursor:pointer}
#result{margin-top:16px;font-weight:600;color:#15803d;min-height:1.5em}
</style></head>
<body><main><h1>Create your account</h1><p>Start your 14-day Acme trial.</p>
<label for="email">Work email</label><input id="email" type="email" placeholder="you@company.com">
<label for="team">Team name</label><input id="team" placeholder="Acme Inc.">
<button id="create">Create account</button><div id="result" role="status"></div></main>
<script>document.getElementById("create").addEventListener("click",()=>{const email=document.getElementById("email").value;document.getElementById("result").textContent=email?"Welcome aboard! We sent a link to "+email+".":"Enter your email."});</script>
</body></html>`;

/** The checkout page the phone clip pays on: one order, its total, and a Confirm button whose status line is the only
 * proof the payment went through. Its layout is fixed so a tap through the live view lands on the button: the operator
 * sees the page's image, never its DOM. */
const CHECKOUT_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Acme · Checkout</title>
<style>
html,body{margin:0;height:100%;overflow:hidden;background:#f8fafc;color:#0f172a}
body{font:16px/1.5 -apple-system,system-ui,sans-serif}
main{position:relative;height:100vh;box-sizing:border-box;padding:28px 26px}
header{font-size:13px;font-weight:600;letter-spacing:.09em;text-transform:uppercase;color:#94a3b8}
h1{margin:24px 0 8px;font-size:28px;letter-spacing:-.01em}
.order{margin:0;font-size:17px;color:#475569}
.total{position:absolute;left:26px;right:26px;top:210px;font-size:58px;font-weight:700;letter-spacing:-.02em}
.terms{position:absolute;left:26px;right:26px;top:294px;font-size:15px;color:#64748b}
button{position:absolute;left:26px;right:26px;top:560px;height:76px;border:0;border-radius:14px;background:#4f46e5;color:#fff;font:600 21px system-ui;cursor:pointer}
button:disabled{background:#a5b4fc}
#result{position:absolute;left:26px;right:26px;top:660px;font-size:15px;font-weight:600;line-height:1.45;color:#15803d}
</style></head>
<body><main>
<header>Acme Store · Secure checkout</header>
<h1>Order #A-1042</h1>
<p class="order">Acme annual plan for the storefront team.</p>
<div class="total">$240.00</div>
<div class="terms">Billed once, renews in 12 months.</div>
<button id="confirm">Confirm payment</button>
<p id="result" role="status"></p>
</main>
<script>document.getElementById("confirm").addEventListener("click",()=>{document.getElementById("result").textContent="Payment confirmed. $240.00 charged to the card ending 4242.";document.getElementById("confirm").disabled=true;});</script>
</body></html>`;

const scripts: Script[] = [
  // Voice mode: a spoken question about the Apple Pay fix, answered in short spoken sentences.
  {
    when: "blocking the Apple Pay",
    title: "Apple Pay voice question",
    turns: [
      { wait: 1_200, say: "The Apple Pay fix is ready. The payment sheet passed its tests, and the change is waiting for your review." },
    ],
  },
  // Integrations: an interactive widget from real data.
  {
    when: "Chart this week's build times",
    title: "Chart this week's build times",
    turns: [
      { wait: 500, think: "The CI export is in ci/build-times.csv. I'll summarize it per day.", calls: [{ name: "bash", input: { command: "cat ci/build-times.csv", timeout: 30 } }] },
      { wait: 500, calls: [{ name: "show_widget", input: { title: "Median build time this week", widget_code: WIDGET } }] },
      { say: "Builds dropped from **14 to 8 minutes** after Wednesday's dependency cache landed, on `main` and on pull requests alike. Toggle the series above to compare." },
    ],
  },
  // Integrations: the managed browser, with the live preview in the chat.
  {
    when: "Check that signup still works",
    title: "Check signup on staging",
    turns: [
      { wait: 700, think: "I'll open the staging signup page in HUI's browser and go through the form.", calls: () => [{ name: "browser", input: { action: "open", url: page("/demo/signup") } }] },
      { wait: 1_200, calls: (results) => [{ name: "browser", input: { action: "act", kind: "type", ref: ref(results, /textbox "Work email" \[ref=(e\d+)\]/u), text: "dana@acme.dev" } }] },
      { wait: 1_000, calls: (results) => [{ name: "browser", input: { action: "act", kind: "type", ref: ref(results, /textbox "Team name" \[ref=(e\d+)\]/u), text: "Acme Labs" } }] },
      { wait: 1_000, calls: (results) => [{ name: "browser", input: { action: "act", kind: "click", ref: ref(results, /button "Create account" \[ref=(e\d+)\]/u) } }] },
      { wait: 900, calls: [{ name: "browser", input: { action: "text", selector: "#result" } }] },
      { say: (results) => results[0]?.includes("Welcome aboard! We sent a link to dana@acme.dev")
        ? `Signup works on staging: the form accepted **dana@acme.dev** and showed *Welcome aboard! We sent a link to dana@acme.dev.* That's the fix for the report in #support, which shipped here:\n\nhttps://github.com/acme/storefront/pull/482\n\nhttps://acme.slack.com/archives/C05SIGNUP/p1760351234567890\n\nTrial signups are back to normal since the deploy: [signup funnel](${signupWidget()}).`
        : `Signup is broken on staging; the page said: ${results[0] ?? "nothing"}` },
    ],
  },
  // Subagents: three reviewers in parallel that the parent waits for (children first: their tasks name the PR too), and a watcher.
  {
    when: "Security review of PR #142",
    turns: [
      { wait: 1_200, think: "Start with who can call the endpoint.", calls: [{ name: "read", input: { path: "src/refunds/route.js" } }] },
      { wait: 2_000, calls: [{ name: "bash", input: { command: "grep -rn 'customerId' src/", timeout: 30 } }] },
      { wait: 2_400, say: "1 blocking issue: `POST /refunds` never checks that the order belongs to the caller, so any signed-in user can refund any order. Add an ownership check before `issueRefund()`." },
    ],
  },
  {
    when: "Performance review of PR #142",
    turns: [
      { wait: 900, calls: [{ name: "bash", input: { command: "grep -n 'await' src/refunds/route.js", timeout: 30 } }] },
      { wait: 2_200, say: "No blockers. The refund loop awaits one query per line item; batching them saves about 40 ms on large orders. Worth a follow-up." },
    ],
  },
  {
    when: "Test coverage review of PR #142",
    turns: [
      { wait: 1_000, calls: [{ name: "bash", input: { command: "ls test/", timeout: 30 } }] },
      { wait: 2_200, calls: [{ name: "read", input: { path: "test/refunds.test.js" } }] },
      { wait: 3_400, say: "Coverage is good for full refunds, but partial refunds and the over-refund guard have no tests. Two cases would cover them." },
    ],
  },
  {
    when: "Review PR #142",
    title: "Review PR #142 in parallel",
    turns: [
      { wait: 600, think: "Three independent angles: run them in parallel, then wait for all three.", say: "I'll split the review into three parallel reviewers.", calls: [
        { name: "sessions_spawn", input: { label: "Security review", task: "Security review of PR #142 (refund endpoint): auth checks, input validation, secrets.", collect: true } },
        { name: "sessions_spawn", input: { label: "Performance review", task: "Performance review of PR #142 (refund endpoint): queries, N+1s, hot paths.", collect: true } },
        { name: "sessions_spawn", input: { label: "Test coverage review", task: "Test coverage review of PR #142 (refund endpoint): missing cases and flaky tests.", collect: true } },
      ] },
      { calls: (results) => [{ name: "agents_wait", input: { ids: results.slice(0, 3).map((result) => (JSON.parse(result) as { taskId: string }).taskId) } }] },
      { wait: 600, say: "All three reviews are in:\n\n| Review | Verdict |\n| --- | --- |\n| Security | **Blocking:** missing ownership check on `POST /refunds` |\n| Performance | OK, batch the line-item queries later |\n| Tests | Add partial and over-refund cases |\n\nI'd fix the ownership check before merging." },
    ],
  },
  // Subagents: a goal the conversation keeps pursuing after the reviews are in.
  {
    when: "Continue the goal.",
    turns: [
      { wait: 900, think: "The ownership check is in and the watcher merges #142 when CI is green. Two follow-ups are left.", calls: [{ name: "read", input: { path: "src/refunds/route.js" } }] },
      { wait: 1_400, say: "Goal update: the ownership check is in, and **#142** merges when CI passes. Left to do: batch the line-item queries, and add the partial-refund and over-refund tests." },
    ],
  },
  {
    when: "Fix the ownership check",
    title: "Review PR #142 in parallel",
    turns: [
      { wait: 600, calls: [{ name: "edit", input: { path: "src/refunds/route.js", edits: [{ oldText: "  const order = await orders.get(request.body.orderId);\n", newText: "  const order = await orders.get(request.body.orderId);\n  if (order.customerId !== request.user.id) return response.status(404).end();\n" }] } }] },
      { wait: 500, calls: [{ name: "watcher", input: {
        action: "start", purpose: "Merge #142 when CI is green", target: "https://github.com/acme/payments-api/pull/142", outcome: "merge #142",
        command: "for job in lint unit-tests integration e2e; do sleep 1.5; echo \"✓ $job passed\"; done; echo 'CI green, merged #142'",
      } }] },
      { say: "Pushed the ownership check. A watcher is waiting for CI and will merge **#142** as soon as it's green; you can close this tab." },
    ],
  },
  // Work pane: the agent changes the code, then runs the tests in the terminal the operator opened.
  {
    when: "Go ahead, and run the tests in my terminal",
    turns: [
      { wait: 900, think: "A formatter on Intl.NumberFormat, used by the orders page, with tests.", calls: [{ name: "write", input: { path: "src/orders/format-total.js", content: "/** An order total as currency, in the store's locale. */\nexport function formatTotal(amount, currency = \"USD\", locale = \"en-US\") {\n  return new Intl.NumberFormat(locale, { style: \"currency\", currency }).format(amount);\n}\n" } }] },
      { wait: 700, calls: [{ name: "edit", input: { path: "src/orders/orders-page.js", edits: [
        { oldText: "import { listOrders } from \"../api.js\";\n", newText: "import { listOrders } from \"../api.js\";\nimport { formatTotal } from \"./format-total.js\";\n" },
        { oldText: "rows: orders };", newText: "rows: orders.map((order) => ({ ...order, total: formatTotal(order.total, order.currency) })) };" },
      ] } }] },
      { wait: 700, calls: [{ name: "write", input: { path: "test/format-total.test.js", content: "import { test } from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { formatTotal } from \"../src/orders/format-total.js\";\n\ntest(\"formats dollars\", () => assert.equal(formatTotal(1234.5), \"$1,234.50\"));\ntest(\"formats euros\", () => assert.equal(formatTotal(42, \"EUR\"), \"€42.00\"));\ntest(\"formats yen without decimals\", () => assert.equal(formatTotal(1500, \"JPY\"), \"¥1,500\"));\n" } }] },
      { wait: 600, calls: [{ name: "terminal", input: { action: "list" } }] },
      { wait: 300, calls: (results) => [{ name: "terminal", input: { action: "read", sessionId: terminalId(results) } }] },
      { wait: 300, calls: (results) => [{ name: "terminal", input: { action: "input", sessionId: terminalId(results), data: "node --test test/format-total.test.js\r" } }] },
      { wait: 2_500, calls: (results) => [{ name: "terminal", input: { action: "read", sessionId: terminalId(results) } }] },
      { say: (results) => /pass 3\b/u.test(results[0] ?? "")
        ? "Done: totals now show as **$1,234.50**. The formatter is in `src/orders/format-total.js`, and its 3 tests pass in your terminal."
        : `The tests did not pass in your terminal: ${(results[0] ?? "").slice(-300)}` },
    ],
  },
  // Share: a link shared from a phone opens a session, whose agent reads the code the post is about.
  {
    when: "Look this post in Instagram",
    title: "Order totals from an Instagram post",
    branch: "order-totals-currency",
    turns: [
      { wait: 700, think: "An order total shown as 1234.5. Let me read how the orders page builds its rows.", calls: [{ name: "read", input: { path: "src/orders/orders-page.js" } }] },
      { wait: 500, say: "That's a real one: the orders page returns `rows: orders`, so `total` prints as **1234.5**. I'd put a currency formatter in front of it and cover the rounding with a test. Want me to start?" },
    ],
  },
  // Phone: checking in on a session.
  {
    when: "Quick status on Apple Pay?",
    turns: [
      { wait: 800, calls: [{ name: "bash", input: { command: "git log --oneline -3", timeout: 30 } }] },
      { say: "Merchant validation is in and the unit tests pass.\n\n- **Done:** payment sheet, merchant validation\n- **Next:** the Safari e2e test\n\nWant me to open the pull request?" },
    ],
  },
  // Bots: an agent tags Scout, and Scout answers that agent through the return address its tag carries.
  {
    when: "@scout make sure Apple Pay",
    turns: [
      { wait: 600, calls: [{ name: "message_bot", input: { to: "@scout", message: "Apple Pay ships behind the payments flag this week. Please add it to Monday's rollout, and tell me if anything clashes." } }] },
      { say: "Asked Scout to put Apple Pay on Monday's rollout." },
    ],
  },
  {
    when: "[from agent: Apple Pay at checkout",
    turns: [
      // A bot takes a moment: its answer lands after the agent's handoff has had the screen.
      { wait: 3_500, think: "Monday already has refunds at 10%; Apple Pay can follow it.", calls: (_, prompt) => [{ name: "message_bot", input: {
        to: replyTo(prompt),
        message: "Apple Pay is on Monday's rollout, right after refunds reach 10%. Priya owns both rollbacks, so keep the Safari test green.",
      } }] },
      { say: "Added Apple Pay to Monday's rollout and told its agent." },
    ],
  },
  {
    when: "[from @scout",
    turns: [{ wait: 600, say: "Scout put Apple Pay on Monday's rollout, right after refunds. I'll have the Safari e2e test passing before then." }],
  },
  // Bots: a remembered note, a routine the bot schedules itself, and its run.
  {
    when: "Heads-up: refunds roll out",
    turns: [{ wait: 300, say: "Noted: refunds go to 10% of stores on Monday, and Priya owns the rollback." }],
  },
  {
    when: "Every weekday at 9",
    turns: [
      { wait: 700, think: "A cron routine on weekdays at 9:00 that posts the digest here.", calls: [{ name: "routines", input: { action: "add", name: "Morning digest", cron: "0 9 * * 1-5", prompt: "Post a short digest of open pull requests and today's rollouts." } }] },
      { say: "Done. Morning digest runs every weekday at 9:00, right here in our chat." },
    ],
  },
  {
    when: "[routine: Morning digest]",
    turns: [{ wait: 900, say: "Good morning! Today's digest:\n\n- Refunds go to 10% of stores today; Priya owns the rollback.\n- #142 Partial refunds endpoint is merged and CI is green.\n- #482 Signup double-submit fix is live on staging.\n\nNothing is blocked." }],
  },
  {
    when: "ask @piper to watch it",
    turns: [
      { wait: 700, think: "Tests pass, so the pull request can go up, and Piper can watch it from there.", say: "Opened acme/payments-api#151.", calls: [{ name: "message_bot", input: { to: "@piper", message: "Please watch acme/payments-api#151 until it merges: keep CI green, and send me reviewers' questions." } }] },
      { say: "Piper is watching **#151**. I'll answer reviewers' questions as they come in." },
    ],
  },
  {
    when: "Please watch acme/payments-api#151",
    turns: [
      { wait: 3_500, think: "CI is green. Lee left a question only the agent can answer.", calls: (_, prompt) => [{ name: "message_bot", input: { to: replyTo(prompt), message: "Watching #151: CI is green. Lee asks whether 7 days is long enough to keep event ids, since Stripe retries for up to 3 days. Your call?" } }] },
      { say: "Watching #151. I passed Lee's question to its agent." },
    ],
  },
  {
    when: "Lee asks whether 7 days",
    turns: [
      { wait: 1_500, think: "Stripe stops retrying after 3 days, so 7 days covers it with room to spare.", calls: [{ name: "message_bot", input: { to: "@piper", message: "7 days is enough: Stripe stops retrying after 3. Please tell Lee, and merge once it's approved." } }] },
      { say: "Answered Lee through Piper: 7 days covers Stripe's 3 days of retries." },
    ],
  },
  {
    when: "7 days is enough",
    turns: [{ wait: 900, say: "Told Lee. I'll merge #151 as soon as it's approved." }],
  },
  {
    when: "[trigger: Pages · High error rate on POST /refunds]",
    turns: [
      { wait: 1_200, think: "Errors started at 14:02. What shipped just before?", calls: [{ name: "bash", input: { command: `git -C ${workspace}/payments-api log --oneline -3`, timeout: 30 } }] },
      { wait: 1_500, say: "The errors started right after **#148, Partial refunds endpoint**, went out. I'm asking Piper to revert it.", calls: [{ name: "message_bot", input: { to: "@piper", message: "Please revert acme/payments-api#148: since it deployed, 12% of POST /refunds requests fail. Watch the revert until it merges, and tell me." } }] },
      { say: "Piper is reverting #148. I'll confirm once errors are back to normal." },
    ],
  },
  {
    when: "Please revert acme/payments-api#148",
    turns: [
      { wait: 1_500, calls: [{ name: "bash", input: { command: `git -C ${workspace}/payments-api revert --no-edit HEAD`, timeout: 30 } }] },
      { wait: 2_500, calls: [{ name: "message_bot", input: { to: "@owl", message: "Reverted acme/payments-api#148 in #152. CI is green, and it's merged." } }] },
      { say: "Reverted #148 and told Owl." },
    ],
  },
  {
    when: "Reverted acme/payments-api#148",
    turns: [{ wait: 900, say: "Resolved: #148 is reverted, and POST /refunds is back to 0.1% errors. Closing the page." }],
  },
  // Bots: a chief starts the sessions itself, with one brief each.
  {
    when: "Start the orders CSV export",
    turns: [
      { wait: 900, think: "Two pieces of storefront work, two sessions: the export and the flaky test.", say: "Splitting this into two sessions, one brief each.", calls: [
        { name: "create_session", input: {
          title: "Orders CSV export",
          group: "Storefront",
          watch: false,
          prompt: "Add the CSV export button to the orders page. Read src/orders/orders-page.js, build the CSV from the rows the page already holds, cover it in test/export-csv.test.js, and run `node --test`. Report what you saw.",
        } },
        { name: "create_session", input: {
          title: "Flaky checkout test",
          group: "Storefront",
          watch: false,
          prompt: "Fix the flaky checkout e2e test: it clicks Pay before the totals request settles. Read test/checkout.spec.js, make the click wait for the totals response, then run the spec ten times.",
        } },
      ] },
      { wait: 1_800, say: "Two sessions are up: **Orders CSV export** and **Flaky checkout test**, each with its own brief. They work in the storefront checkout, and I keep an eye on both." },
    ],
  },
  {
    when: "Add the CSV export button",
    title: "Orders CSV export",
    turns: [{ wait: 600, say: "The export is ready: `toCsv()` writes the header and one row per order, and `node --test` passes all four tests." }],
  },
  {
    when: "Fix the flaky checkout e2e test",
    title: "Flaky checkout test",
    turns: [{ wait: 600, say: "The test is fixed: the click waits for the totals response, and the spec passed ten runs in a row." }],
  },
  // Bots, the work queue: nine sessions in one turn, one of them asking the operator a question and one still running, so
  // the panel's lanes are all three and the roster row has something in flight to count.
  {
    when: "Queue this week's storefront chores",
    turns: [
      { wait: 900, think: "Nine pieces of storefront work: one brief each, and they can run side by side.", say: "Nine briefs, one session each.", calls: [
        { name: "create_session", input: { title: "Refund email copy", group: "Storefront", watch: false, prompt: "Rewrite the refund confirmation email in emails/refund.js so it names the amount and the day the money arrives, and keep it under 60 words." } },
        { name: "create_session", input: { title: "Storefront sitemap", group: "Storefront", watch: false, prompt: "Rebuild the storefront sitemap after the URL change: list every product route the router declares and write it to public/sitemap.xml." } },
        { name: "create_session", input: { title: "Cart abandon metrics", group: "Storefront", watch: false, prompt: "Count abandoned carts in the checkout telemetry, and report every place the counter is incremented." } },
        { name: "create_session", input: { title: "Order search filters", group: "Storefront", watch: false, prompt: "Add a status filter to the orders table's toolbar: a picker for paid, refunded and pending, defaulting to every order." } },
        { name: "create_session", input: { title: "Pricing page spacing", group: "Storefront", watch: false, prompt: "Tighten the pricing page's card spacing at 390 px wide, and check that the three tiers still line up." } },
        { name: "create_session", input: { title: "Docs: refund states", group: "Storefront", watch: false, prompt: "Document the refund states in docs/payments.md, and link the page from the README." } },
        { name: "create_session", input: { title: "Stale test fixtures", group: "Storefront", watch: false, prompt: "Find the test fixtures nothing imports any more and remove them, then run the suite." } },
        { name: "create_session", input: { title: "Refund button copy", group: "Storefront", watch: false, prompt: "Draft the new refund button copy, and ask me which line you should use." } },
        { name: "create_session", input: { title: "Checkout telemetry audit", group: "Storefront", watch: false, prompt: "Audit the checkout telemetry for duplicate add-to-cart events across last week's schema." } },
      ] },
      { wait: 1_800, say: "Nine sessions are up, one brief each. The queue in my panel keeps them in lane order, and its badge counts what needs you." },
    ],
  },
  // The queue's question: a session that needs the operator, which is what the Needs you lane and the roster badge read.
  {
    when: "Draft the new refund button copy",
    title: "Refund button copy",
    turns: [
      { wait: 900, think: "Two lines read well here, and the call is the operator's.", calls: [{ name: "ask_user_question", input: { questions: [{
        header: "Refund copy", question: "Which line should the refund button use?", options: [
          { label: "Refund order", description: "Short, and it names the whole order." },
          { label: "Refund this order", description: "Plainer, one word longer." },
        ],
      }] } }] },
    ],
  },
  // The queue's running turn: a real command that keeps the session working while the clip reads the lanes.
  {
    when: "Audit the checkout telemetry",
    title: "Checkout telemetry audit",
    turns: [
      { wait: 500, calls: [{ name: "bash", input: { command: "sleep 600 && echo 'checked the week of events'", timeout: 900 } }] },
      { say: "The audit's command finished and printed `checked the week of events`: that is all this run checked." },
    ],
  },
  // Activity trail: one turn's real calls in the storefront, all four in one trail, the last of them failing. PI Durable
  // offers read, write, edit and bash only, so the search is the grep command bash runs rather than the grep tool.
  {
    when: "Tidy the orders export",
    title: "Tidy the orders export",
    turns: [
      { wait: 1_500, think: "The export lives in src/orders. Read the page, then find its callers before changing anything.", calls: [
        { name: "read", input: { path: "src/orders/orders-page.js" } },
        { name: "bash", input: { command: "grep -rn 'listOrders' src/", timeout: 30 } },
      ] },
      { wait: 5_000, calls: [{ name: "bash", input: { command: "git log --oneline -3 && echo 'https://github.com/acme/storefront/pull/482'", timeout: 30 } }] },
      { wait: 5_000, calls: [{ name: "bash", input: { command: "node --test test/export-csv.test.js", timeout: 60 } }] },
      { wait: 700, say: (results) => /cannot find|cannot import|MODULE_NOT_FOUND/iu.test(results[0] ?? "")
        ? "Three calls came back clean: `listOrders` is only used by the orders page, and the command printed PR #482's URL. The export's own test file fails to load: it imports `src/orders/export-csv.js`, which does not exist yet, so that failed run is the one the trail marks."
        : "The export's test suite ran in this checkout; the trail counts the read and the three commands." },
    ],
  },
  // On your phone: the agent opens the checkout, and the operator takes the page to pay.
  {
    when: "Pay for the storefront order",
    title: "Confirm the checkout payment",
    turns: [
      { wait: 600, think: "I'll open the checkout at phone size and read the order first.", calls: () => [{ name: "browser", input: { action: "open", url: page("/demo/checkout") } }] },
      { wait: 700, calls: () => [{ name: "browser", input: { action: "resize", width: 390, height: 844 } }] },
      { wait: 500, calls: () => [{ name: "browser", input: { action: "text", selector: ".total" } }] },
      { wait: 600, say: (results) => {
        const total = /\$[\d.,]+/u.exec(results[0] ?? "")?.[0];
        return total
          ? `The order total is **${total}**. I can't confirm a payment myself: take control of the page, tap **Confirm payment**, and tell me to continue.`
          : "The checkout page did not show a total, so I can't tell you what this order costs.";
      } },
    ],
  },
  {
    when: "Did the payment go through?",
    turns: [
      { wait: 500, calls: () => [{ name: "browser", input: { action: "text" } }] },
      { wait: 600, say: (results) => {
        // Only what the page really says: a missing line is never reported as a payment.
        const confirmed = /Payment confirmed[^\n]*/u.exec(results[0] ?? "")?.[0];
        return confirmed
          ? `Yes: the checkout page says **${confirmed}**`
          : "The page does not say the payment went through, so I can't confirm it.";
      } },
    ],
  },
  // The chiefs clip's delegation and the three sessions it starts, kept beside the scene (chiefs-scene.ts).
  ...chiefsScripts,
];

// Anthropic Messages streaming.
const sse = (response: ServerResponse, value: Record<string, unknown>) => response.write(`event: ${value["type"]}\ndata: ${JSON.stringify(value)}\n\n`);
async function stream(response: ServerResponse, index: number, kind: "text" | "thinking", value: string, pace: number) {
  sse(response, { type: "content_block_start", index, content_block: kind === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "", signature: "" } });
  for (const piece of pace ? value.match(/\S+\s*|\s+/gu) ?? [] : [value]) {
    sse(response, { type: "content_block_delta", index, delta: kind === "text" ? { type: "text_delta", text: piece } : { type: "thinking_delta", thinking: piece } });
    await sleep(pace);
  }
  if (kind === "thinking") sse(response, { type: "content_block_delta", index, delta: { type: "signature_delta", signature: "demo" } });
  sse(response, { type: "content_block_stop", index });
}
async function respond(response: ServerResponse, turn: Turn, id: string, results: string[], pace = 28, prompt = "") {
  const calls = typeof turn.calls === "function" ? turn.calls(results, prompt) : turn.calls ?? [];
  const say = typeof turn.say === "function" ? turn.say(results) : turn.say;
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
  sse(response, { type: "message_start", message: { id: `msg_${Date.now()}`, type: "message", role: "assistant", model: "demo", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 18_000 + Math.round(results.join("").length / 4), output_tokens: 0 } } });
  await sleep(turn.wait ?? 0);
  let index = 0;
  if (turn.think) await stream(response, index++, "thinking", turn.think, pace && 18);
  if (say) await stream(response, index++, "text", say, pace);
  for (const [number, call] of calls.entries()) {
    sse(response, { type: "content_block_start", index, content_block: { type: "tool_use", id: `${id}_${number}`, name: call.name, input: {} } });
    sse(response, { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) } });
    sse(response, { type: "content_block_stop", index: index++ });
  }
  // Plausible token counts, since HUI shows them under each reply.
  const tokens = Math.round(((turn.think ?? "").length + (say ?? "").length + JSON.stringify(calls).length) / 3.6) + 24;
  sse(response, { type: "message_delta", delta: { stop_reason: calls.length ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: tokens } });
  sse(response, { type: "message_stop" });
  response.end();
}
async function plain(response: ServerResponse, value: string) {
  await respond(response, { say: value }, "demo_utility", [], 0);
}

type Block = { type?: string; text?: string; tool_use_id?: string; content?: unknown };
type Message = { role?: string; content?: string | Block[] };
const blocks = (message: Message | undefined): Block[] => Array.isArray(message?.content) ? message.content : [{ type: "text", text: String(message?.content ?? "") }];
const textOf = (block: Block) => typeof block.content === "string" ? block.content : Array.isArray(block.content) ? block.content.map((item: Block) => item.text ?? "").join("") : block.text ?? "";

async function handle(request: IncomingMessage, response: ServerResponse) {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (request.method === "GET" && url.pathname === "/health") return response.end(JSON.stringify({ ok: true }));
  if (request.method === "GET" && url.pathname === "/demo/signup") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return response.end(SIGNUP_PAGE);
  }
  if (request.method === "GET" && url.pathname === "/demo/checkout") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return response.end(CHECKOUT_PAGE);
  }
  if (url.pathname === "/demo/datadog-graph.png" && request.method === "PUT") {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    datadogGraph = Buffer.concat(chunks);
    response.writeHead(204);
    return response.end();
  }
  if (url.pathname === "/demo/datadog-graph.png" && request.method === "GET" && datadogGraph) {
    response.writeHead(200, { "content-type": "image/png" });
    return response.end(datadogGraph);
  }
  // HUI's dictation uploads the recording to the provider's OpenAI-compatible transcription route; the demo's fake
  // microphone records silence, and this answers the one sentence every recording means.
  if (request.method === "POST" && url.pathname.endsWith("/audio/transcriptions")) {
    for await (const _chunk of request) { /* The upload is drained: nothing reads the audio. */ }
    response.writeHead(200, { "content-type": "application/json" });
    return response.end(JSON.stringify({ text: DICTATION_TEXT, language: "en", duration: 1.2 }));
  }
  if (request.method !== "POST" || url.pathname !== "/v1/messages") {
    response.writeHead(404);
    return response.end();
  }
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { system?: unknown; messages?: Message[] };
  const messages = body.messages ?? [];
  // A bot's turn opens with its memory's view, <chat>…</chat>; scripts answer what follows it.
  const all = blocks(messages.at(-1));
  const view = all[0]?.text?.startsWith("<chat>\n") ? all.findIndex((block) => block.text?.endsWith("\n</chat>")) : -1;
  const last = all.slice(view + 1);
  const source = last.map(textOf).join("\n");
  await appendFile(logFile, `${JSON.stringify({ at: new Date().toISOString(), last: source.slice(0, 400) })}\n`);

  // OptChat's compactor: one line per long message ("<kind>: <text>"), or two lines merged into one.
  if (JSON.stringify(body.system ?? "").includes("You write the memory of")) {
    const input = source.split("\n").slice(4).join(" ").trim();
    const short = (text: string) => text.length > 140 ? `${text.slice(0, 139)}…` : text;
    return plain(response, source.includes("\nCompress this message into one line") ? short(input) : short(input.replace(/\s+/gu, " ")));
  }
  // The composer's rewrite: the draft sits under the prompt's own heading, and the answer is that draft deepened.
  const draftAt = source.indexOf("\nDRAFT PROMPT\n");
  if (source.includes("Rewrite one prompt the operator is drafting for this session.") && draftAt !== -1) {
    const draft = source.slice(draftAt + "\nDRAFT PROMPT\n".length).trim();
    const rewrite = REWRITES.find(([match]) => draft.includes(match))?.[1] ?? draft;
    return plain(response, rewrite);
  }
  // Local live mode: the utility model writes the handoff note, then voices the live turns.
  const systemText = JSON.stringify(body.system ?? "");
  if (systemText.includes("You write the handoff note for the live voice")) {
    return plain(response, "Active: the Apple Pay checkout work. The payment sheet is wired and its tests pass; the change is waiting on your review.");
  }
  if (systemText.includes("You are the live voice of")) {
    if (source.includes("live call just connected")) return respond(response, { wait: 250, say: "Hi, I'm here for the Apple Pay release." }, "demo_live_greeting", [], 28);
    if (source.includes("blocking the Apple Pay release")) {
      return respond(response, { wait: 350, say: "The Apple Pay fix is ready. The payment sheet passed its tests, and the change is waiting for your review." }, "demo_live_answer", [], 28);
    }
    return respond(response, { wait: 250, say: "Let me check that with the conversation." }, "demo_live_other", [], 28);
  }
  // HUI's naming prompts quote the first message or task.
  const named = scripts.find((script) => source.includes(script.when));
  if (source.includes("Track the task progress of this coding-agent session")) return plain(response, progressAnswer(source));
  if (source.includes("Name this coding-agent session and its Git branch")) return plain(response, `Title: ${named?.title ?? "Demo session"}\nBranch: ${named?.branch ?? "demo-change"}`);
  if (source.includes("Generate a concise session title")) return plain(response, named?.title ?? "Demo session");
  if (source.includes("Name the Git branch")) return plain(response, named?.branch ?? "demo-change");

  // A tool result continues the script that called it: ids are demo_<script>_<turn>_<call>.
  const resumed = last.map((block) => /^demo_(\d+)_(\d+)_\d+$/u.exec(block.tool_use_id ?? "")).find(Boolean);
  if (resumed) {
    const [scriptIndex, turnIndex] = [Number(resumed[1]), Number(resumed[2]) + 1];
    const turn = scripts[scriptIndex]?.turns[turnIndex] ?? { say: "Done." };
    const results = messages.flatMap(blocks).filter((block) => block.type === "tool_result").map(textOf).reverse();
    return respond(response, turn, `demo_${scriptIndex}_${turnIndex}`, results);
  }
  const index = named ? scripts.indexOf(named) : -1;
  if (index === -1) return plain(response, "Done.");
  return respond(response, named!.turns[0]!, `demo_${index}_0`, [], undefined, source);
}

// A script that cannot go on (a page without the element it expects) fails the run loudly instead of faking success.
const server = createServer((request, response) => void handle(request, response).catch((error: Error) => {
  process.stderr.write(`${error.stack}\n`);
  if (!response.headersSent) response.writeHead(500, { "content-type": "application/json" });
  response.end(JSON.stringify({ type: "error", error: { type: "api_error", message: `demo script: ${error.message}` } }));
}));
server.listen(port, "127.0.0.1", () => {
  const address = server.address();
  port = typeof address === "object" && address ? address.port : port;
  process.stdout.write(`HUI demo provider: http://127.0.0.1:${port}\n`);
});
