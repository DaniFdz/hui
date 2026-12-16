/**
 * The "HUI in under a minute" tour clip: one storefront turn that writes the missing CSV export, runs its tests,
 * draws an interactive build-time chart and spawns two parallel reviewers, then a walk across the workspace's other
 * surfaces (the Diff and Terminal in the Work pane, Bots, the Dashboard and Usage) and a wide, caption-free hold on the
 * whole cockpit. The scene and the scripted model's turns it needs live together, so this clip's scripts stay out of
 * `provider.ts`'s shared list: its `scripts` array spreads `tourScripts` beside `chiefsScripts`.
 */
import type { Script } from "./provider.ts";
import type { Director, Target } from "./record.ts";
import type { Scene } from "./scenes.ts";

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The prompt beat 1 types: it starts this clip's script and no other's. */
const PROMPT = "Ship the orders export and show me the build times";
/** The reply's own words that prove the turn settled with the chart and the reviewers it names. */
const REPLY = "toggle the chart above";

/** The CSV export the storefront is missing: the test file the seed already holds imports `toCsv`. */
const EXPORT_CSV = [
  "/** Orders as CSV: the header row, then one row per order. */",
  "const COLUMNS = [\"id\", \"customer\", \"total\", \"status\"];",
  "",
  "const escape = (value) => {",
  "  const text = String(value ?? \"\");",
  "  return /[\",\\n]/u.test(text) ? '\"' + text.replaceAll('\"', '\"\"') + '\"' : text;",
  "};",
  "",
  "export function toCsv(orders) {",
  "  const rows = orders.map((order) => COLUMNS.map((column) => escape(order[column])).join(\",\"));",
  "  return [COLUMNS.join(\",\"), ...rows].join(\"\\n\");",
  "}",
  "",
].join("\n");

/**
 * The build-time chart the turn answers with: two series behind a pair of toggle buttons at the top left. The markup
 * and its button row are the integrations clip's, so the toggle points the tour clicks are the ones already proven.
 */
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

/** The task ids the two `sessions_spawn` calls answered with: the widget's own result and the files' results are not
 * tasks, so only results carrying a `taskId` count. Two spawns are the beat, so anything else fails loudly. */
function taskIds(results: string[]): string[] {
  const ids = results.flatMap((result) => {
    try {
      const value = JSON.parse(result) as { taskId?: unknown };
      return typeof value.taskId === "string" ? [value.taskId] : [];
    } catch {
      return [];
    }
  });
  if (ids.length !== 2) throw new Error(`The two reviewers answered with ${ids.length} task ids.`);
  return ids;
}

/** Whether a test run's output proves all four export tests passed: Node's reporter prints `pass N` and `fail N`
 * behind `ℹ` or `#`, and TAP prints a failure as `not ok`. A pass count beside a failure is not a pass. */
function exportTestsPassed(output: string): boolean {
  return /\bpass 4\b/u.test(output)
    && !/\bfail [1-9]\d*\b/u.test(output)
    && !/^not ok\b/mu.test(output);
}

/** The parent's test-run output: the non-JSON tool result carrying pass/fail lines, not the spawn receipts, widget
 * result or the helpers' wait (which are JSON payloads). */
function testRunOutput(results: readonly string[]): string {
  return results.find((result) => !result.trimStart().startsWith("{") && /\b(?:pass|fail) \d+\b/u.test(result)) ?? "";
}

/** Whether the helpers' wait proves both reviewers finished with an answer and neither reported a failure. */
function reviewsClean(results: readonly string[]): boolean {
  for (const result of results) {
    let value: unknown;
    try { value = JSON.parse(result); } catch { continue; }
    if (!value || typeof value !== "object" || !("completed" in value)) continue;
    const { completed, pending } = value as { completed?: unknown; pending?: unknown };
    if (!Array.isArray(completed)) continue;
    if (!Array.isArray(pending) || pending.length !== 0 || completed.length !== 2) return false;
    return completed.every((item) => {
      if (!item || typeof item !== "object") return false;
      const { status, result: summary, error } = item as { status?: unknown; result?: unknown; error?: unknown };
      return status === "completed" && error === undefined && typeof summary === "string"
        && !/did not report a pass|did not pass|\bnot ok\b|\bfail [1-9]\d*\b/iu.test(summary);
    });
  }
  return false;
}

/** This clip's scripted turns: the turn the beat 1 prompt starts, and the two reviewers it spawns in parallel. */
export const tourScripts: Script[] = [
  {
    when: "Edge-case review of the orders CSV export",
    title: "CSV export edge cases",
    turns: [
      { wait: 900, think: "Quoting and empty input are the usual traps.", calls: [{ name: "read", input: { path: "src/orders/export-csv.js" } }] },
      { wait: 1_400, say: "No blockers: commas and quotes are escaped, and an empty list still writes the header row." },
    ],
  },
  {
    when: "Test run for the orders CSV export",
    title: "CSV export test run",
    turns: [
      { wait: 700, calls: [{ name: "bash", input: { command: "node --test test/export-csv.test.js", timeout: 60 } }] },
      { wait: 1_400, say: (results) => exportTestsPassed(results.join("\n"))
        ? "All 4 tests pass: header row, one row per order, quoted commas and escaped quotes."
        : `The run did not report a pass: ${results.join("\n").slice(-160)}` },
    ],
  },
  {
    when: PROMPT,
    title: "Orders CSV export",
    turns: [
      {
        wait: 500,
        think: "The export module is missing: write it, wire it into the orders page, then run its test.",
        calls: [
          { name: "write", input: { path: "src/orders/export-csv.js", content: EXPORT_CSV } },
          { name: "edit", input: { path: "src/orders/orders-page.js", edits: [
            { oldText: "import { listOrders } from \"../api.js\";\n", newText: "import { listOrders } from \"../api.js\";\nimport { toCsv } from \"./export-csv.js\";\n" },
            { oldText: "  return { title: \"Orders\", columns: [\"id\", \"customer\", \"total\", \"status\"], rows: orders };\n}",
              newText: "  return { title: \"Orders\", columns: [\"id\", \"customer\", \"total\", \"status\"], rows: orders };\n}\n\n/** The orders table as CSV, for the export button. */\nexport async function ordersCsv() {\n  const orders = await listOrders({ days: 90 });\n  return toCsv(orders);\n}" },
          ] } },
        ],
      },
      {
        wait: 900,
        calls: [
          { name: "bash", input: { command: "node --test test/export-csv.test.js", timeout: 60 } },
          { name: "show_widget", input: { title: "Build time this week", widget_code: WIDGET } },
          { name: "sessions_spawn", input: { label: "Edge-case review", task: "Edge-case review of the orders CSV export in src/orders/export-csv.js: quoting, empty input and missing columns. Report what you checked.", collect: true } },
          { name: "sessions_spawn", input: { label: "Test run", task: "Test run for the orders CSV export: run node --test test/export-csv.test.js and report what passed.", collect: true } },
        ],
      },
      { wait: 700, calls: (results) => [{ name: "agents_wait", input: { ids: taskIds(results) } }] },
      { wait: 400, say: (results) => {
        const output = testRunOutput(results);
        if (exportTestsPassed(output) && reviewsClean(results)) {
          return "The export is in `src/orders/export-csv.js`, its 4 tests pass, and both reviews came back clean. Builds are down to 8 minutes too — toggle the chart above.";
        }
        if (!exportTestsPassed(output)) {
          const seen = output.trim().slice(-160);
          return `The export is in \`src/orders/export-csv.js\`, but its tests did not pass${seen ? `: ${seen}` : ", and the run reported no output"} — toggle the chart above.`;
        }
        return "The export is in `src/orders/export-csv.js` and its 4 tests pass, but the reviewers did not both come back clean — toggle the chart above.";
      } },
    ],
  },
];

/** Parks the cursor over the window's chrome, off the page: a hover there leaves the content, so no tooltip is left over
 * the beat being filmed. */
async function park(d: Director) {
  await d.move({ x: -40, y: -20 });
  await d.pause(400);
}

/** Waits for the screen to catch up with the DOM: a capture makes the renderer draw the settled state. */
async function caughtUp(d: Director) {
  await d.send("Page.captureScreenshot", { format: "jpeg", quality: 20 });
}

/** Waits until the camera has finished moving, so a cut can end on the frame it framed. */
async function cameraRested(d: Director) {
  await d.stage(`(() => {
    const camera = document.getElementById("camera");
    void getComputedStyle(camera).transform;
    return Promise.all(camera.getAnimations().map((animation) => animation.finished.catch(() => undefined)));
  })()`);
  await d.stage(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 80))))`);
}

/** Waits until a target has left the screen: the view removes the working row when a run settles. */
async function gone(d: Director, target: Target, timeout = 60_000) {
  const deadline = Date.now() + timeout;
  while (await d.find(target)) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${JSON.stringify(target)} to go`);
    await sleep(100);
  }
}

/** Brings an element in the transcript to the middle of the view: the chat follows its last row, so a run of small
 * scrolls is what a reader does. */
async function centreInThread(d: Director, target: Target) {
  await d.waitFor(target);
  const deadline = Date.now() + 20_000;
  let previous = Number.NaN;
  for (;;) {
    const box = await d.find(target);
    if (!box) throw new Error("The element to centre is no longer in the transcript.");
    const offset = box.y + box.height / 2 - 300;
    if (Math.abs(offset) < 40) return;
    const top = await d.stage<number>(`document.getElementById("app").contentDocument?.querySelector(".chat-thread")?.scrollTop ?? -1`);
    if (top === previous) return;
    previous = top;
    await d.stage(`document.getElementById("app").contentDocument?.querySelector(".chat-thread")?.scrollBy(0, ${Math.round(offset / 2)})`);
    await d.pause(150);
    if (Date.now() > deadline) throw new Error("The transcript did not reach the element to centre.");
  }
}

/** Scrolls a page to an element it has not brought into view yet: a long page, such as Usage, keeps its cards below the
 * fold, where the recorder cannot point at them. The stage shares HUI's origin, so it scrolls HUI's own page. */
async function reveal(d: Director, selector: string) {
  const found = await d.stage<boolean>(`(() => {
    const page = document.getElementById("app").contentDocument.querySelector(${JSON.stringify(selector)});
    page?.scrollIntoView({ block: "center" });
    return Boolean(page);
  })()`);
  if (!found) throw new Error(`The page has no ${selector}`);
  await d.pause(700);
}

/** Opens the chat's Run status panel when the run left it shut. */
async function openRunStatus(d: Director) {
  await d.waitFor({ css: ".chat-run-status__trigger" }, 30_000);
  if (!(await d.find({ css: ".chat-run-status__panel" }))) {
    await d.click({ css: ".chat-run-status__trigger" });
    // Web Awesome closes a popover whose open it did not see a press inside, and this stage's synthesized press is not
    // that; its own open state is the shipped panel's, so the demo sets it when the pointer path left it shut.
    if (!(await d.find({ css: ".chat-run-status__panel" }))) {
      const opened = await d.stage<boolean>(`(() => {
        const trigger = document.getElementById("app").contentDocument.querySelector(".chat-run-status__trigger");
        const popover = trigger?.ownerDocument.getElementById(trigger.id.replace(/-trigger$/, "-panel-surface"));
        if (popover) popover.open = true;
        return Boolean(popover);
      })()`);
      if (!opened) throw new Error("The Run status trigger owns no popover to open.");
    }
  }
  await d.waitFor({ css: ".chat-run-status__panel" }, 10_000);
}

/** Closes the Run status panel: a card in the transcript behind it would lose its right side. */
async function closeRunStatus(d: Director) {
  if (!(await d.find({ css: "[data-testid='run-status-head-close']" }))) return;
  await d.click({ css: "[data-testid='run-status-head-close']" });
  await d.waitFor({ css: ".chat-run-status__trigger[aria-expanded='false']" }, 10_000);
  await d.pause(400);
}

export const tourScene: Scene = {
  name: "tour",
  chapter: "HUI in under a minute",
  viewport: [1440, 810],
  path: "/sessions/demo-1",
  ready: "Apple Pay at checkout",
  /** The fleet the clip walks later is alive before recording starts: a roster of bots with a storefront chief.
   * The seeded ungrouped chief is archived (never deleted), the way the bots clip leaves the roster its own. */
  async setup({ api }) {
    try {
      const { bots } = await api("GET", "/__hui/bots");
      const seeded = (bots as { id: string; title?: string; group?: string }[]).find((entry) => entry.title === "Chief of Staff" && !entry.group);
      if (seeded) await api("DELETE", `/__hui/bots/${seeded.id}`);
    } catch (error) {
      process.stderr.write(`The seeded Chief of Staff stayed on the roster: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    const soul = (who: string) => `# Who I am\n${who} Short answers, always with the next step.\n`;
    const { bot: scout } = await api("POST", "/__hui/bots", { name: "Scout", title: "Release captain", avatar: { shape: "blob", color: "#5b8cff" }, soul: soul("Scout, the team's release captain.") });
    await api("POST", "/__hui/bots", { name: "Pixel", title: "Design reviewer", avatar: { shape: "heart", color: "#ff7a6b", ears: "cat" }, soul: soul("Pixel, who reviews UI changes.") });
    await api("POST", "/__hui/bots", { name: "Owl", title: "On-call SRE", avatar: { emoji: "🦉" }, soul: soul("Owl, the on-call SRE who watches the pager overnight.") });
    await api("POST", "/__hui/staff/chiefs", { group: "Storefront" });
    // Scout's own chat holds a note and its answer, so the roster opens on a bot that has something to show.
    await api("POST", `/__hui/bots/${scout.id}/messages`, { text: "Heads-up: refunds roll out to 10% of stores on Monday, and Priya owns the rollback.", wait: true });
  },
  async run({ director: d }) {
    const trail: Target = { css: "[data-testid='activity-trail-group']", nth: 0 };
    const widget: Target = { css: ".hui-widget-card", last: true };

    // Beat 1 — the workspace, wide, with the rail, the groups and the seeded conversation on screen; the clip opens a
    // session in STOREFRONT and types its prompt into the fresh composer, as the viewer would.
    await d.caption("One workspace for all your agents");
    await d.pause(4_200);
    await d.click({ label: "New session in STOREFRONT" });
    await d.waitFor({ placeholder: "What should this session work on?" }, 20_000);
    await d.waitFor({ css: ".cm-content[aria-label='What should this session work on?']" }, 20_000);
    await d.caption("Start in any project");
    await d.click({ css: ".cm-content[aria-label='What should this session work on?']" });
    await d.type(PROMPT);
    await d.pause(300);
    await d.press("Enter");

    // The turn's real work — the write, the edit, the tests, the chart and the two reviewers — is one cut: the clip
    // lands on the settled turn.
    await d.cut(async () => {
      await d.waitFor({ css: ".hui-widget-card[data-state='ready']" }, 120_000);
      await d.waitFor({ contains: REPLY, last: true }, 120_000);
      await gone(d, { css: ".chat-group--working" }, 60_000);
      await park(d);
      await caughtUp(d);
    });

    // Beat 2 — the turn's activity trail, opened onto the real calls it made, then the chart it drew and its live toggle.
    await d.cut(async () => {
      await d.zoom();
      await centreInThread(d, trail);
      await d.click({ css: "[data-testid='activity-trail'] .chat-activity-group__icon", nth: 0 });
      await d.waitFor({ css: ".chat-reasoning-summary__steps", nth: 0 }, 20_000);
      const steps = await d.stage<number>(`document.getElementById("app").contentDocument?.querySelectorAll(".chat-reasoning-summary__step-toggle").length ?? 0`);
      if (steps < 3) throw new Error(`The opened trail draws ${steps} step rows, too few to show what the turn did.`);
      await centreInThread(d, trail);
      await d.zoom(trail, 1.35);
      await cameraRested(d);
      await caughtUp(d);
    });
    await d.caption("Every call on one trail");
    await d.pause(4_600);

    await d.cut(async () => {
      await d.zoom();
      await centreInThread(d, widget);
      await d.zoom(widget, 1.35);
      await cameraRested(d);
      await caughtUp(d);
    });
    await d.caption("Charts you can click");
    await d.pause(3_800);
    // The widget runs in its own sandboxed frame: its first toggle sits at the frame's top left, and the chart redraws
    // with the second series and its own note.
    const frame = await d.waitFor({ css: ".hui-widget-card__frame", last: true });
    await d.click({ x: frame.x + 130, y: frame.y + 24 });
    await d.pause(4_200);

    // Beat 3 — the two parallel reviewers: Run status's Helpers, one Agent Monitor card for each, the first opened.
    await d.cut(async () => {
      await d.zoom();
      await openRunStatus(d);
      if (await d.find({ css: ".chat-run-status__success:not([open]) > summary" })) {
        await d.click({ css: ".chat-run-status__success:not([open]) > summary" });
      }
      await d.waitFor({ css: ".chat-run-status__monitors" }, 30_000);
      await d.waitFor({ css: "hui-subagent-monitor" }, 20_000);
      // Each card starts folded: the two bars are the two reviewers. Opening the first card shows its lane and steps
      // beside the second reviewer's bar, so the whole panel fits the frame.
      const bars = await d.stage<number>(`document.getElementById("app").contentDocument?.querySelectorAll("hui-subagent-monitor .hui-subagent-monitor__bar").length ?? 0`);
      if (bars !== 2) throw new Error(`Run status drew ${bars} folded helper cards, not the two reviewers.`);
      await d.click({ css: "hui-subagent-monitor .hui-subagent-monitor__bar" });
      await d.waitFor({ css: "hui-subagent-monitor .hui-subagent-monitor" }, 20_000);
      const cards = await d.stage<number>(`document.getElementById("app").contentDocument?.querySelectorAll("hui-subagent-monitor .hui-subagent-monitor").length ?? 0`);
      if (cards !== 1) throw new Error(`Run status opened ${cards} Agent Monitor cards, not the one reviewer it clicked.`);
      await park(d);
      await d.zoom({ css: ".chat-run-status__panel" }, 1.35);
      await cameraRested(d);
      await caughtUp(d);
    });
    await d.caption("Two subagents, in parallel");
    await d.pause(4_800);

    // Beat 4 — the shared Work pane beside the chat: the real git Diff of the turn's edit, then the Terminal the agent
    // shares, with a command typed into it on camera.
    await d.cut(async () => {
      await d.zoom();
      if (await d.find({ css: ".chat-run-status__panel" })) await closeRunStatus(d);
      if (await d.find({ label: "Show Work pane" })) await d.click({ label: "Show Work pane" });
      await d.click({ label: "Open Work view" });
      await d.click({ css: ".work-pane__menu-item[value='launch:diff']" });
      await d.waitFor({ css: ".hui-diff-file[data-path='src/orders/orders-page.js']" }, 60_000);
      await d.click({ css: ".hui-diff-file[data-path='src/orders/orders-page.js']" });
      if (await d.find({ css: ".hui-diff-segmented__option", text: "Side by side" })) {
        await d.click({ css: ".hui-diff-segmented__option", text: "Side by side" });
      }
      await d.waitFor({ contains: "ordersCsv", last: true }, 30_000);
      await park(d);
      await d.zoom({ css: ".hui-diff-main" }, 1.25);
      await cameraRested(d);
      await caughtUp(d);
    });
    await d.caption("Every change, in the Diff view");
    await d.pause(4_800);

    await d.cut(async () => {
      await d.zoom();
      await d.click({ label: "Open Work view" });
      await d.click({ css: ".work-pane__menu-item[value='launch:terminal']" });
      await d.waitFor({ contains: "Shared · Connected" }, 60_000);
      const surface = await d.waitFor({ css: ".hui-terminal-surface" }, 30_000);
      // A real command in the shared shell, so the pane is live: the modified page and the new export it reads.
      await d.click({ x: surface.x + 120, y: surface.y + 60 });
      await d.type("git status --short", { terminal: true });
      await d.press("Enter");
      await d.pause(1_200);
      await park(d);
      await d.zoom({ x: surface.x + 170, y: surface.y + 120 }, 1.6);
      await cameraRested(d);
      await caughtUp(d);
    });
    await d.caption("And a terminal beside the chat");
    await d.pause(4_800);

    // Beat 5 — the fleet: the bots and their chief, the Dashboard's lanes, and Usage across models.
    await d.cut(async () => {
      await d.zoom();
      await d.click({ css: "a[aria-label^='Bots']" });
      await d.waitFor({ css: ".bot-roster" }, 30_000);
      await d.waitFor({ css: ".bot-row__name", text: "Owl" }, 30_000);
      // Scout's own chat holds the note it was given and its answer, so the roster opens beside a bot that has work.
      await d.click({ css: ".bot-row__name", text: "Scout" });
      await d.waitFor({ contains: "Priya owns the rollback", last: true }, 60_000);
      await park(d);
      await caughtUp(d);
    });
    await d.caption("Bots and chiefs, on call");
    await d.pause(5_200);

    await d.cut(async () => {
      await d.zoom();
      await d.click({ css: "a", text: "Dashboard" });
      await d.waitFor({ css: "[data-testid='dashboard-work']" }, 30_000);
      await d.waitFor({ css: "[data-testid='dashboard-stats']" }, 30_000);
      await park(d);
      await d.zoom({ css: "[data-testid='dashboard-work']" }, 1.15);
      await cameraRested(d);
      await caughtUp(d);
    });
    await d.caption("Every session, at a glance");
    await d.pause(5_000);

    await d.cut(async () => {
      await d.zoom();
      await d.click({ css: "a", text: "Usage" });
      await d.waitFor({ css: "[data-testid='usage-report'][aria-busy='false']" }, 30_000);
      await d.waitFor({ css: "[data-testid='usage-meter']" }, 30_000);
      await reveal(d, "[data-testid='usage-models']");
      await park(d);
      await d.zoom({ css: "[data-testid='usage-models']" }, 1.25);
      await cameraRested(d);
      await caughtUp(d);
    });
    await d.caption("Cost and cache, per model");
    await d.pause(4_800);

    // Beat 6 — back on the conversation, wide, with the Work pane beside it: the last frame is the whole cockpit, sharp
    // and caption-free.
    await d.cut(async () => {
      await d.zoom();
      await d.click({ label: "Agents" });
      // The rail lands on the new-session screen: the session the clip worked in is the named row in STOREFRONT.
      await d.waitFor({ css: ".sidebar-recent-session__link", contains: "Orders CSV export" }, 60_000);
      await d.click({ css: ".sidebar-recent-session__link", contains: "Orders CSV export" });
      await d.waitFor({ contains: REPLY, last: true }, 30_000);
      if (await d.find({ label: "Show Work pane" })) await d.click({ label: "Show Work pane" });
      await d.waitFor({ css: ".hui-terminal-surface, .hui-diff-main" }, 20_000);
      await park(d);
      await d.zoom();
      await caughtUp(d);
    });
    await d.caption();
    await d.pause(5_400);
  },
};
