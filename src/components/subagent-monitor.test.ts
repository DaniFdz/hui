/**
 * `<hui-subagent-monitor>` in Node: the markup an Agent Monitor card draws for each state, its strip, its finished
 * rows, the opened step's details and its Open control; that every detail is HUI's tooltip and never a native title;
 * and the stylesheet's fit, blur and motion rules. No DOM: the card's render function is pure, and the element's own
 * interaction rules are read from its source.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import type { SubagentStep, SubagentTaskView } from "../api/schema/session-events.ts";
import { subagentMonitor } from "../lib/subagent-monitor.ts";
import { renderSubagentMonitor, type SubagentMonitorHandlers, type SubagentMonitorState } from "./subagent-monitor.ts";

const NOW = Date.parse("2026-10-02T10:01:15.000Z");
const T0 = Date.parse("2026-10-02T10:00:00.000Z");
const source = readFileSync(new URL("./subagent-monitor.ts", import.meta.url), "utf8");
const styles = readFileSync(new URL("../styles/subagent-monitor.css", import.meta.url), "utf8");

/** The markup a Lit template draws, without a DOM: its parts and the values bound to them, on one line. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (typeof value === "symbol") return "";
  if (typeof value !== "object" || value === null) return value === null || value === undefined || value === false ? "" : String(value);
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
  return template.values ? markup(template.values) : "";
}

/** Every value bound to a static part ending with `part`, such as `@click=`, in drawing order. */
function bound(value: unknown, part: string, found: unknown[] = []): unknown[] {
  if (Array.isArray(value)) {
    for (const child of value) bound(child, part, found);
    return found;
  }
  if (typeof value !== "object" || value === null) return found;
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) {
    template.strings.forEach((text, index) => {
      if (text.endsWith(part)) found.push(template.values?.[index]);
    });
    for (const child of template.values) bound(child, part, found);
  }
  return found;
}

function task(overrides: Record<string, unknown> = {}): SubagentTaskView {
  return {
    taskId: "t1",
    sessionId: "s-child",
    parentSessionId: "s-parent",
    title: "Check the build",
    status: "running",
    startedAt: new Date(T0).toISOString(),
    updatedAt: new Date(T0).toISOString(),
    ...overrides,
  } as unknown as SubagentTaskView;
}

function step(overrides: Record<string, unknown> = {}): SubagentStep {
  return { id: "step-1", tool: "read_file", kind: "read", mark: "read_file", label: "Read foo.ts", state: "done", startedAt: T0 + 1_000, tookMs: 1_700, ...overrides } as unknown as SubagentStep;
}

function handlers(log: string[]): SubagentMonitorHandlers {
  return {
    onFold: (folded) => log.push(`fold:${String(folded)}`),
    onStepToggle: (id) => log.push(`step:${String(id)}`),
    onStepEscape: () => log.push("escape"),
    onStepHot: (id) => log.push(`hot:${String(id)}`),
    onStepKey: () => {},
    onOpenChild: () => log.push("open"),
  };
}

/** One card's markup, with the handlers it was given recorded, so a press can be replayed. */
function drawn(overrides: Record<string, unknown>, view: Partial<SubagentMonitorState> = {}) {
  const log: string[] = [];
  const model = subagentMonitor(task(overrides), NOW);
  const template = renderSubagentMonitor(
    model,
    { folded: false, openStepId: undefined, hotId: undefined, ...view },
    handlers(log),
  );
  return { model, template, html: markup(template).replace(/\s+/gu, " "), log };
}

test("an expanded card is a named region with its face, role, cost, state pill and fold control", () => {
  const { html } = drawn({
    model: "Opus",
    costUsd: 0.0123,
    steps: [step({ id: "a" }), step({ id: "b", label: "Running gh pr list", tool: "bash", kind: "run", mark: "gh", state: "running", startedAt: T0 + 30_000, tookMs: undefined })],
  });
  assert.match(html, /<section class="hui-subagent-monitor" role="region" aria-label=Check the build: Running – Running gh pr list data-status=running data-live=true\b/u);
  assert.match(html, /<span class="hui-subagent-monitor__face" aria-hidden="true">C<\/span>/u);
  assert.match(html, /class="hui-subagent-monitor__name">Check the build<\/span>/u);
  assert.match(html, /class="hui-subagent-monitor__role">Subagent · Opus<\/span>/u);
  assert.match(html, /class="hui-subagent-monitor__cost" data-live=true>\$0\.012<\/span>/u);
  assert.match(html, /class="hui-subagent-monitor__pill" data-status=running><span class="hui-subagent-monitor__pill-dot" aria-hidden="true"><\/span>Running<\/span>/u);
  assert.match(html, /class="hui-subagent-monitor__fold" aria-label=Fold helper Check the build aria-expanded="true"/u);
  assert.doesNotMatch(html, /\stitle=/u, "no native title: every detail is HUI's tooltip");
  assert.doesNotMatch(html, /\(object Object\)|\[object Object\]/u, "no bound object leaks into the markup");
});

test("each state has its own pill word, lane and live flag", () => {
  const cases: [Record<string, unknown>, string, string, RegExp][] = [
    [{ status: "queued" }, "queued", "Queued", /<div class="hui-subagent-monitor__well" data-tile=queued data-status=queued data-live=false>.*>Waiting for a free slot…</u],
    [{ status: "running" }, "running", "Running", /<div class="hui-subagent-monitor__well" data-tile=think data-status=running data-live=true>.*>Thinking</u],
    [{ status: "completed", endedAt: new Date(T0 + 6_000).toISOString() }, "finished", "Finished", /<div class="hui-subagent-monitor__well" data-tile=finished data-status=finished data-live=false>.*>Finished in 6s</u],
    [{ status: "failed", error: "Provider refused" }, "failed", "Failed", /<div class="hui-subagent-monitor__well" data-tile=failed data-status=failed data-live=false>.*>Provider refused</u],
    [{ status: "cancelled", endedAt: new Date(T0 + 30_000).toISOString() }, "cancelled", "Cancelled", /<div class="hui-subagent-monitor__well" data-tile=cancelled data-status=cancelled data-live=false>.*>Cancelled after 30s</u],
  ];
  for (const [overrides, status, label, lane] of cases) {
    const { html } = drawn(overrides);
    assert.match(html, new RegExp(`<span class="hui-subagent-monitor__pill" data-status=${status}><span class="hui-subagent-monitor__pill-dot" aria-hidden="true"></span>${label}</span>`, "u"), label);
    assert.match(html, lane, label);
  }
  const waiting = drawn({ status: "running", waiting: "Which branch?" }).html;
  assert.match(waiting, /<span class="hui-subagent-monitor__pill" data-status=waiting><span[^>]*><\/span>Needs you<\/span>/u);
  assert.match(waiting, /<div class="hui-subagent-monitor__well" data-tile=waiting data-status=waiting data-live=true>.*>Which branch\?</u);
  assert.match(waiting, /aria-label=Check the build: Needs you – Which branch\? data-status=waiting data-live=true\b/u);
});

test("the lane says what the child is doing now with its ticking clock, and its outcome once it settles", () => {
  const thinking = drawn({ status: "running", startedAt: new Date(NOW - 42_000).toISOString(), steps: [] }).html;
  assert.match(thinking, /class="hui-subagent-monitor__well-label" data-live=true>Thinking<\/span>/u);
  assert.match(thinking, /class="hui-subagent-monitor__clock">0:42<\/span>/u);

  const starting = drawn({ status: "starting", steps: [] }).html;
  assert.match(starting, /class="hui-subagent-monitor__well-label" data-live=true>Starting…<\/span>/u);

  const running = drawn({
    startedAt: new Date(NOW - 42_000).toISOString(),
    steps: [step({ id: "a" }), step({ id: "b", label: "Running gh pr list", tool: "bash", kind: "run", mark: "gh", state: "running", startedAt: T0 + 30_000, tookMs: undefined })],
  }).html;
  assert.match(running, /<div class="hui-subagent-monitor__well" data-tile=step data-status=running data-live=true>/u);
  assert.match(running, /class="hui-subagent-monitor__well-label" data-live=true>Running gh pr list<\/span>/u);
  assert.match(running, /class="hui-subagent-monitor__clock">0:42<\/span>/u);
  assert.match(running, /class="hui-subagent-monitor__tile hui-subagent-monitor__tile--well" aria-hidden="true" style=--tool-mark:#e6edf3>/u, "a CLI mark keeps its brand ink");
  assert.match(running, /class="hui-subagent-monitor__count">1\/2<\/span>/u, "the footer counts what finished of what ran");

  const finished = drawn({ status: "completed", endedAt: new Date(T0 + 6_000).toISOString(), summary: "All checks passed." }).html;
  assert.match(finished, /class="hui-subagent-monitor__well-label" data-live=false>Finished in 6s<\/span> <span class="hui-subagent-monitor__well-note">All checks passed\.<\/span>/u);
  assert.doesNotMatch(finished, /hui-subagent-monitor__clock/u, "a settled child carries no clock");

  const cancelled = drawn({ status: "cancelled", endedAt: new Date(T0 + 30_000).toISOString(), error: "Stopped by the parent" }).html;
  assert.match(cancelled, /class="hui-subagent-monitor__well-label" data-live=false>Cancelled after 30s<\/span> <span class="hui-subagent-monitor__well-note">Stopped by the parent<\/span>/u);
  assert.match(drawn({ status: "timed_out" }).html, /class="hui-subagent-monitor__well-label" data-live=false>Something went wrong<\/span>/u);
});

test("the strip names every call and its time, and its segments carry their shares", () => {
  const steps = [
    step({ id: "a", label: "Read foo.ts", tookMs: 1_000 }),
    step({ id: "b", label: "Ran gh pr list", tool: "bash", kind: "run", mark: "gh", state: "failed", tookMs: 3_000 }),
  ];
  const { html } = drawn({ status: "completed", endedAt: new Date(T0 + 5_000).toISOString(), steps }, { hotId: "b" });
  assert.match(html, /<div class="hui-subagent-monitor__strip" role="img" aria-label=Steps: Read foo\.ts 1\.0s, Ran gh pr list Failed data-child=finished>/u);
  assert.match(html, /class="hui-subagent-monitor__seg" aria-hidden="true" data-step-id=a data-state=done data-hot=false style=flex-grow:1000/u);
  assert.match(html, /data-step-id=b data-state=failed data-hot=true style=flex-grow:3000/u, "the pointed-at segment is highlighted");
  assert.match(styles, /\.hui-subagent-monitor__strip\[data-child="finished"\] \.hui-subagent-monitor__seg:not\(\[data-state="failed"\]\)/u, "a finished child tints its calls green, its failures excepted");
  assert.doesNotMatch(drawn({ steps: [] }).html, /hui-subagent-monitor__strip/u, "no calls, no strip");
});

test("finished rows lead with the newest call, and only a scrolling list names itself and takes the keyboard", () => {
  const steps = [
    step({ id: "a", label: "Read foo.ts", tookMs: 1_700 }),
    step({ id: "b", label: "Ran gh pr list", tool: "bash", kind: "run", mark: "gh", state: "failed", tookMs: 340 }),
  ];
  const two = drawn({ steps }).html;
  const newest = two.indexOf("Ran gh pr list – details");
  const oldest = two.indexOf("Read foo.ts – details");
  assert.ok(newest > 0 && oldest > newest, "the newest finished call is listed first");
  assert.match(two, /<ol class=hui-subagent-monitor__steps aria-label= tabindex= /u, "two rows fit the window: no name and no tab stop of its own");
  assert.doesNotMatch(two, /Finished steps/u);
  assert.match(two, /class="hui-subagent-monitor__step-btn" data-step-id=a data-step-row=a data-state=done data-hot=false data-open=false aria-label=Read foo\.ts – details aria-expanded=false/u);
  assert.match(two, /class="hui-subagent-monitor__step-time" data-state=done>1\.7s<\/span>/u);
  assert.match(two, /class="hui-subagent-monitor__step-time" data-state=failed>Failed<\/span>/u);

  const many = drawn({ steps: [...steps, step({ id: "c", label: "Read bar.ts" }), step({ id: "d", label: "Read baz.ts" })] }).html;
  assert.match(many, /<ol class=hui-subagent-monitor__steps hui-subagent-monitor__steps--scroll aria-label=Finished steps tabindex=0 /u);
  assert.equal(many.match(/class="hui-subagent-monitor__step-btn"/gu)?.length, 4);
  assert.match(styles, /\.hui-subagent-monitor__steps \{[^}]*max-height: 90px;/su, "three rows of 30px are the visible window");
  assert.match(styles, /\.hui-subagent-monitor__steps--scroll \{[^}]*mask-image:/su, "and what scrolls fades at both ends");
  assert.match(styles, /\.hui-subagent-monitor__step-btn \{[^}]*height: 30px;/su);
});

test("an opened step draws its own panel: tool, facts, what it touched and what it printed", () => {
  const steps = [
    step({ id: "a", label: "Read foo.ts", tool: "read_file", detail: "/repo/src/foo.ts", output: "120 lines" }),
    step({ id: "b", label: "Ran gh pr list", tool: "bash", kind: "run", mark: "gh", state: "failed", tookMs: 340, detail: "gh pr list --json title", output: "no pull requests found" }),
  ];
  const { html, template } = drawn({ steps }, { openStepId: "b", hotId: "b" });
  assert.match(html, /<div class="hui-subagent-monitor__details" role="dialog" aria-label=Ran gh pr list /u);
  assert.match(html, /class="hui-subagent-monitor__details-label">Ran gh pr list<\/span> <span class="hui-subagent-monitor__details-tool">bash<\/span>/u);
  assert.match(html, /class="hui-subagent-monitor__details-close" aria-label=Ran gh pr list – close details /u);
  assert.match(html, /<div class="hui-subagent-monitor__fact"><dt>Started<\/dt><dd>\+0:01<\/dd><\/div>/u);
  assert.match(html, /<div class="hui-subagent-monitor__fact"><dt>Took<\/dt><dd>Failed<\/dd><\/div>/u);
  assert.match(html, /<div class="hui-subagent-monitor__fact"><dt>Share<\/dt><dd>17%<\/dd><\/div>/u);
  assert.match(html, /<div class="hui-subagent-monitor__fact"><dt>State<\/dt><dd>Failed<\/dd><\/div>/u);
  assert.match(html, /class="hui-subagent-monitor__detail">gh pr list --json title<\/p>/u);
  assert.match(html, /class="hui-subagent-monitor__output">no pull requests found<\/code>/u);
  assert.match(html, /data-step-id=b data-step-row=b data-state=failed data-hot=true data-open=true .*aria-expanded=true/u, "the row it came from reads as open and stays highlighted with it");
  assert.equal(html.match(/hui-subagent-monitor__details"/gu)?.length, 1, "one panel at a time");
  assert.ok(bound(template, "@keydown=").some((handler) => typeof handler === "function"), "the panel listens for Escape");

  const plain = drawn({ steps }, { openStepId: "a" }).html;
  assert.match(plain, /class="hui-subagent-monitor__detail">\/repo\/src\/foo\.ts<\/p>/u);
  assert.doesNotMatch(drawn({ steps }).html, /hui-subagent-monitor__details/u, "a closed step draws no panel");
});

test("the Open control keeps the row's accessible name and is the card's only way out", () => {
  const { html, template, log } = drawn({ title: "Slow verifier", status: "completed", endedAt: new Date(T0 + 6_000).toISOString() });
  assert.match(html, /<button type="button" class="hui-subagent-monitor__open" aria-label=Open subagent Slow verifier, 6s /u);
  assert.match(html, /aria-label=Open subagent Slow verifier, 6s @click=\(\) => handlers\.onOpenChild\(\)> Open<span class="hui-subagent-monitor__open-arrow" aria-hidden="true">/u);
  const clicks = bound(template, "@click=").filter((handler): handler is () => void => typeof handler === "function");
  clicks.at(-1)!();
  assert.deepEqual(log, ["open"], "the Open control is bound to opening the child");
  assert.doesNotMatch(html, /Pause|Cancel|Retry|Allow|Decline/u, "the card carries no control beyond fold, steps, details and Open");
});

test("a folded card is one bar of the name, its distinct marks and its state, and activating it opens the card", () => {
  const steps = [
    step({ id: "a", kind: "read", label: "Read foo.ts", state: "done", tookMs: 1_700 }),
    step({ id: "b", kind: "run", tool: "bash", mark: "gh", label: "Ran gh pr list", state: "done", tookMs: 340 }),
    step({ id: "c", kind: "edit", tool: "apply_patch", label: "Edited bar.ts", state: "done", tookMs: 120 }),
    step({ id: "d", kind: "search", tool: "grep", label: "Searched for TODOs", state: "done", tookMs: 900 }),
    step({ id: "e", kind: "web", tool: "web_fetch", label: "Fetched example.com", state: "done", tookMs: 800 }),
  ];
  const { html, template, log } = drawn({ status: "running", startedAt: new Date(NOW - 42_000).toISOString(), steps, title: "Slow verifier" }, { folded: true });
  assert.match(html, /^<button type="button" class="hui-subagent-monitor__bar" aria-expanded="false" aria-label=Slow verifier: Running – Thinking – expand data-status=running data-live=true/u);
  assert.match(html, /<span class="hui-subagent-monitor__face" aria-hidden="true">S<\/span> <span class="hui-subagent-monitor__name">Slow verifier<\/span>/u);
  assert.equal(html.match(/class="hui-subagent-monitor__mark"/gu)?.length, 4, "four distinct marks at most");
  assert.match(html, /class="hui-subagent-monitor__mark hui-subagent-monitor__mark--more">\+1<\/span>/u);
  assert.match(html, /data-mark=cli:git data-hui-tooltip=Ran gh pr list · 340ms style=--tool-mark:#e6edf3/u, "each mark explains itself through HUI's tooltip");
  assert.match(html, /<span class="hui-subagent-monitor__clock">0:42<\/span> <span class="hui-subagent-monitor__pill" data-status=running>/u);
  assert.doesNotMatch(html, /hui-subagent-monitor__well|hui-subagent-monitor__strip|hui-subagent-monitor__steps/u, "a folded card draws no lane and no rows");
  const [press] = bound(template, "@click=").filter((handler): handler is () => void => typeof handler === "function");
  press!();
  assert.deepEqual(log, ["fold:false"], "activating the bar expands the card");
});

test("a card's presses are bound: fold, strip segments, rows, the step's close control and Open", () => {
  const steps = [step({ id: "a", label: "Read foo.ts", tookMs: 1_700 }), step({ id: "b", state: "failed", label: "Ran gh pr list", tool: "bash", kind: "run", mark: "gh", tookMs: 340 })];
  const { template, log } = drawn({ steps }, { openStepId: "a" });
  const clicks = bound(template, "@click=").filter((handler): handler is () => void => typeof handler === "function");
  assert.equal(clicks.length, 7, "fold, Open, two strip segments, two rows and the open step's close control");
  for (const click of clicks) click();
  // The open step toggles shut from its own row, its segment and its close control; the other step opens from either.
  assert.deepEqual(log.toSorted(), ["fold:true", "open", "step:b", "step:b", "step:undefined", "step:undefined", "step:undefined"].toSorted());
});

test("the element owns only what the operator opened, and its interactions keep the popover open", () => {
  // Another helper in the same slot starts over; a redraw of the same child never folds the card back.
  const update = source.slice(source.indexOf("protected override willUpdate"), source.indexOf("protected override updated"));
  assert.match(update, /if \(previous && previous\.sessionId === this\.task\?\.sessionId\) \{/u);
  assert.match(update, /if \(this\.openStepId !== undefined && !\(this\.task\.steps \?\? \[\]\)\.some\(\(step\) => step\.id === this\.openStepId\)\)/u, "a step past its cap cannot keep its details open");
  assert.match(update, /this\.folded = this\.startFolded;/u);
  assert.match(update, /this\.openStepId = undefined;/u);
  // Opening a step moves the focus to its close control, and closing gives it back to the row that opened it.
  assert.match(source, /this\.#focusSelector = "\.hui-subagent-monitor__details-close";/u);
  assert.match(source, /if \(returnFocus\) this\.#focusStepId = id;/u);
  assert.match(source, /\[data-step-row="\$\{escaped\}"\]/u);
  // Escape closes the details panel and not the popover around it, wherever the focus sits inside the card.
  assert.match(source, /@keydown=\$\{\(event: KeyboardEvent\) => \{\s*if \(event\.key !== "Escape" \|\| view\.openStepId === undefined\) return;\s*event\.preventDefault\(\);\s*\/\/ The popover closes on Escape too[^\n]*\n\s*event\.stopPropagation\(\);/u);
  // A press outside the panel, and outside any step's own control, closes it.
  assert.match(source, /document\.addEventListener\("pointerdown", this\.#onOutsidePointer, true\)/u);
  assert.match(source, /document\.removeEventListener\("pointerdown", this\.#onOutsidePointer, true\)/u);
  assert.match(source, /if \(node\.classList\.contains\("hui-subagent-monitor__details"\)\) return;/u);
  assert.match(source, /if \(node\.hasAttribute\("data-step-id"\)\) return;/u);
  // Expanding puts the keyboard on the control that folds the card again.
  assert.match(source, /this\.#focusSelector = "\.hui-subagent-monitor__fold";/u);
  // Live cards share one clock; a settled card holds no timer and a disconnected one leaves the set.
  assert.match(source, /liveClock = window\.setInterval\(\(\) => \{ for \(const each of liveCards\) each\.tick\(\); \}, 1000\);/u);
  assert.match(source, /window\.clearInterval\(liveClock\);/u);
  assert.match(source, /syncCardClock\(this, false\);/u);
  assert.match(source, /if \(this\.isConnected && this\.offsetParent !== null\) this\.now = Date\.now\(\);/u, "a hidden card draws no ticking clock");
  assert.match(source, /const hadFocus = this\.querySelector\("\.hui-subagent-monitor__details"\)\?\.contains\(document\.activeElement\) === true;/u, "an outside press keeps the focus off the body");
  // Open hides the popover it sits in and hands the child to the app.
  assert.match(source, /\.closest\("wa-popover"\) as \(Element & \{ hide\?: \(\) => void \}\) \| null\)\?\.hide\?\.\(\);/u);
  assert.match(source, /this\.onOpen\?\.\(task\.sessionId\);/u);
  // Arrow keys walk the finished rows.
  assert.match(source, /event\.key === "ArrowDown" \? 1 : event\.key === "ArrowUp" \? -1 : 0/u);
  assert.match(source, /this\.querySelectorAll<HTMLElement>\("\[data-step-row\]"\)/u);
});

test("the card's stylesheet blurs nothing, stops its motion, and fits the popover's 294px phone box", () => {
  assert.doesNotMatch(styles, /backdrop-filter\s*:/u, "no blurred layer behind a card");
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\) \{/u);
  const reduced = styles.slice(styles.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(reduced, /animation: none;/u);
  assert.match(reduced, /transition: none;/u);
  assert.match(styles, /\.hui-subagent-monitor \{[^}]*min-width: 0;/su, "the card never pushes the popover wider");
  assert.match(styles, /\.hui-subagent-monitor \{[^}]*box-sizing: border-box;/su);
  assert.match(styles, /hui-subagent-monitor \{[^}]*display: block;[^}]*min-width: 0;/su, "the host grid item shrinks to the popover's column");
  assert.match(styles, /\.chat-run-status__monitors \{[^}]*grid-template-columns: minmax\(0, 1fr\);/su, "the card column never grows past the popover");
  assert.match(styles, /\.hui-subagent-monitor__ident \{[^}]*min-width: 0;/su, "the name truncates instead of widening the header");
  assert.match(styles, /\.hui-subagent-monitor__name \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/su);
  assert.match(styles, /\.hui-subagent-monitor__step-label \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/su);
  assert.match(styles, /@media \(max-width: 480px\) \{/u, "the phone's 294px content box tightens the card's own padding");
  assert.match(styles, /@media \(pointer: coarse\) \{/u);
  assert.match(styles, /@media \(pointer: coarse\) \{[^]*?min-height: 36px;/u, "coarse pointers get 36px targets where the card has room");
  assert.match(styles, /\.hui-subagent-monitor__fold:focus-visible[^}]*outline: 2px solid var\(--ring\);/su, "keyboard focus stays visible");
  assert.match(styles, /\.chat-run-status__monitors \{[^}]*display: grid;[^}]*gap: 8px;/su, "the Helpers section spaces its cards");
  assert.match(styles, /\.hui-subagent-monitor__well \{[^}]*min-height: 44px;/su, "the lane is 44px tall");
  assert.match(styles, /\.hui-subagent-monitor__face \{[^}]*width: 30px;[^}]*height: 30px;/su, "the face tile is 30px");
});
