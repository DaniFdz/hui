/**
 * The Agent Monitor card's model in Node: the state a helper reads as, its well text per state, the ticking clock and
 * the step/elapsed/cost formatting, the finished steps newest first, the strip's weights and shares, each step's facts,
 * the distinct marks a folded bar shows, and that reading a task never writes to it.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { SubagentStep, SubagentTaskView } from "../api/schema/session-events.ts";
import {
  formatStepDuration,
  MAX_MONITOR_STEPS,
  monitorClock,
  monitorCost,
  monitorInitial,
  monitorProvider,
  monitorRole,
  monitorState,
  monitorStateLabel,
  subagentMonitor,
  type MonitorStep,
} from "./subagent-monitor.ts";
import { CLI_MARKS, KIND_GLYPHS } from "./tool-marks.ts";

const wellFormed = (value: string) => (value as unknown as { isWellFormed(): boolean }).isWellFormed();
const graphemes = (value: string) => [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(value)];
const EMOJI = "😀🚀";

const T0 = Date.parse("2026-10-02T10:00:00.000Z");
/** A task at the shared contract, built by hand: the generated schema carries these fields from the server worker. */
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
  return { id: "step-1", tool: "read_file", kind: "read", mark: "read_file", label: "Reading foo.ts", state: "done", startedAt: T0 + 1000, tookMs: 1700, ...overrides } as unknown as SubagentStep;
}

function find(model: { steps: readonly MonitorStep[] }, id: string): MonitorStep {
  const found = model.steps.find((entry) => entry.id === id);
  assert.ok(found, `step ${id} is in the model`);
  return found;
}

test("a helper's state is its status, and an active child with a pending question needs the operator", () => {
  assert.equal(monitorState(task({ status: "queued" })), "queued");
  assert.equal(monitorState(task({ status: "starting" })), "running");
  assert.equal(monitorState(task({ status: "running" })), "running");
  assert.equal(monitorState(task({ status: "running", waiting: "Which branch?" })), "waiting");
  assert.equal(monitorState(task({ status: "running", waiting: "   " })), "running", "a blank question is no question");
  assert.equal(monitorState(task({ status: "completed" })), "finished");
  assert.equal(monitorState(task({ status: "cancelled" })), "cancelled");
  assert.equal(monitorState(task({ status: "timed_out" })), "failed");
  assert.equal(monitorState(task({ status: "interrupted" })), "failed");
  assert.equal(monitorState(task({ status: "failed" })), "failed");
  assert.deepEqual(
    ["queued", "running", "waiting", "finished", "failed", "cancelled"].map((state) => monitorStateLabel(state as never)),
    ["Queued", "Running", "Needs you", "Finished", "Failed", "Cancelled"],
  );
});

test("a clock reads m:ss under an hour and h:mm:ss past it", () => {
  assert.equal(monitorClock(0), "0:00");
  assert.equal(monitorClock(65_000), "1:05");
  assert.equal(monitorClock(3_599_000), "59:59");
  assert.equal(monitorClock(3_661_000), "1:01:01");
  assert.equal(monitorClock(-5_000), "0:00");
});

test("a step's duration reads milliseconds, one decimal, whole seconds and then minutes", () => {
  assert.equal(formatStepDuration(340), "340ms");
  assert.equal(formatStepDuration(999.6), "1.0s", "a rounded millisecond never prints 1000ms");
  assert.equal(formatStepDuration(1_700), "1.7s");
  assert.equal(formatStepDuration(9_950), "10s");
  assert.equal(formatStepDuration(12_000), "12s");
  assert.equal(formatStepDuration(62_000), "1m 2s");
  assert.equal(formatStepDuration(120_000), "2m");
  assert.equal(formatStepDuration(3_660_000), "1h 1m");
  assert.equal(formatStepDuration(Number.NaN), "—");
});

test("a cost keeps its cents, its mills and its zero", () => {
  assert.equal(monitorCost(0), "$0.00");
  assert.equal(monitorCost(0.0004), "<$0.001");
  assert.equal(monitorCost(0.001), "$0.001");
  assert.equal(monitorCost(0.0123), "$0.012");
  assert.equal(monitorCost(0.5), "$0.500");
  assert.equal(monitorCost(1.2345), "$1.23");
  assert.equal(monitorCost(undefined), undefined);
  assert.equal(monitorCost(Number.NaN), undefined);
});

test("the role line names the child's model when one is known", () => {
  assert.equal(monitorRole(undefined), "Subagent");
  assert.equal(monitorRole("   "), "Subagent");
  assert.equal(monitorRole("Opus"), "Subagent · Opus");
  assert.equal(monitorRole("gw/anthropic/claude-opus"), "Subagent · claude-opus");
});

test("a queued helper waits for a slot: no clock, no elapsed, and the row's own name", () => {
  const model = subagentMonitor(task({ status: "queued", title: "Check c" }), T0 + 60_000);
  assert.equal(model.state, "queued");
  assert.equal(model.well.tile, "queued");
  assert.equal(model.well.label, "Waiting for a free slot…");
  assert.equal(model.well.clock, undefined);
  assert.equal(model.live, false);
  assert.equal(model.clock, undefined);
  assert.equal(model.openLabel, "Open subagent Check c");
  assert.equal(model.regionLabel, "Check c: Queued – Waiting for a free slot…");
  assert.equal(model.foldedLabel, "Check c: Queued – Waiting for a free slot… – expand");
  assert.equal(model.strip, undefined);
  assert.equal(model.stepCount, undefined);
});

test("a running helper with a running call says what that call is doing, with a ticking clock", () => {
  const steps = [step({ id: "a", label: "Read foo.ts", state: "done", tookMs: 900 }), step({ id: "b", label: "Running gh pr list", state: "running", tool: "bash", kind: "run", mark: "gh", startedAt: T0 + 30_000, tookMs: undefined })];
  const model = subagentMonitor(task({ model: "Opus", costUsd: 0.0123, steps }), T0 + 75_000);
  assert.equal(model.well.tile, "step");
  assert.equal(model.well.label, "Running gh pr list");
  assert.equal(model.well.step?.id, "b");
  assert.equal(model.well.clock, "1:15");
  assert.equal(model.well.live, true);
  assert.equal(model.live, true);
  assert.equal(model.clock, "1:15");
  assert.equal(model.current, "Running gh pr list");
  assert.equal(model.regionLabel, "Check the build: Running – Running gh pr list");
  assert.equal(model.role, "Subagent · Opus");
  assert.equal(model.cost, "$0.012");
  assert.equal(model.openLabel, "Open subagent Check the build, 1m 15s");
  assert.equal(model.stepCount, "1/2", "the running call is not counted as finished");
});

test("a running helper between calls thinks, and one still starting says so", () => {
  const thinking = subagentMonitor(task({ steps: [step({ state: "done" })] }), T0 + 5_000);
  assert.equal(thinking.well.tile, "think");
  assert.equal(thinking.well.label, "Thinking");
  assert.equal(thinking.well.clock, "0:05");
  assert.equal(thinking.current, "Thinking");
  const starting = subagentMonitor(task({ status: "starting" }), T0 + 2_000);
  assert.equal(starting.well.label, "Starting…");
  assert.equal(starting.well.tile, "think");
});

test("a helper waiting for the operator is an amber lane with the question and its clock", () => {
  const model = subagentMonitor(task({ status: "running", waiting: "Which branch should I merge?", steps: [step({ state: "done" })] }), T0 + 42_000);
  assert.equal(model.state, "waiting");
  assert.equal(model.well.tile, "waiting");
  assert.equal(model.well.label, "Which branch should I merge?");
  assert.equal(model.well.clock, "0:42");
  assert.equal(model.well.live, true);
  assert.equal(model.live, true);
  assert.equal(model.regionLabel, "Check the build: Needs you – Which branch should I merge?");
  const longWait = "Which branch, ".repeat(20);
  const clipped = subagentMonitor(task({ status: "running", waiting: longWait }), T0 + 42_000);
  assert.equal(clipped.well.label.length, 120, "a long question is one capped line");
  assert.ok(clipped.well.label.endsWith("…"));
  assert.equal(clipped.regionLabel, `Check the build: Needs you – ${clipped.well.label}`);
});

test("a finished helper says how long it took and keeps its summary on one capped line", () => {
  const long = "Reviewed the diff.\n  All checks   passed. " + "x".repeat(400);
  const model = subagentMonitor(task({ status: "completed", endedAt: new Date(T0 + 6_000).toISOString(), summary: long }), T0 + 60_000);
  assert.equal(model.well.tile, "finished");
  assert.equal(model.well.label, "Finished in 6s");
  assert.equal(model.well.clock, undefined);
  assert.equal(model.live, false);
  assert.equal(model.current, undefined, "a settled child carries no live activity in its name");
  assert.equal(model.regionLabel, "Check the build: Finished");
  assert.match(model.well.note ?? "", /^Reviewed the diff\. All checks passed\. x+…$/u);
  assert.equal(model.well.note?.length, 280, "the DOM holds the full capped summary; CSS ellipsizes what it shows");
  assert.doesNotMatch(model.well.note ?? "", /\n|\s{2,}/u, "the note is one line");
});

test("a failed helper shows why, and a stopped one says how long it ran", () => {
  const failed = subagentMonitor(task({ status: "failed", endedAt: new Date(T0 + 4_000).toISOString(), error: "Provider refused" }), T0 + 10_000);
  assert.equal(failed.well.tile, "failed");
  assert.equal(failed.well.label, "Provider refused");
  assert.equal(failed.well.live, false);
  const unnamed = subagentMonitor(task({ status: "timed_out" }), T0 + 10_000);
  assert.equal(unnamed.well.label, "Something went wrong");
  const cancelled = subagentMonitor(task({ status: "cancelled", endedAt: new Date(T0 + 30_000).toISOString(), error: "Stopped by the parent" }), T0 + 60_000);
  assert.equal(cancelled.well.tile, "cancelled");
  assert.equal(cancelled.well.label, "Cancelled after 30s");
  assert.equal(cancelled.well.note, "Stopped by the parent");
  const plain = subagentMonitor(task({ status: "cancelled", endedAt: new Date(T0 + 30_000).toISOString() }), T0 + 60_000);
  assert.equal(plain.well.note, undefined);
});

test("the rows list the finished and failed calls newest first and leave the running one out", () => {
  const steps = [
    step({ id: "a", label: "Read foo.ts", state: "done", startedAt: T0 + 1000, tookMs: 1_700 }),
    step({ id: "b", label: "Ran gh pr list", tool: "bash", kind: "run", mark: "gh", state: "failed", startedAt: T0 + 4000, tookMs: 340 }),
    step({ id: "c", label: "Reading bar.ts", state: "running", startedAt: T0 + 10_000, tookMs: undefined }),
  ];
  const model = subagentMonitor(task({ steps }), T0 + 12_000);
  assert.deepEqual(model.steps.map((entry) => entry.id), ["a", "b", "c"], "the strip keeps the order the calls ran");
  assert.deepEqual(model.rows.map((entry) => entry.id), ["b", "a"], "the rows lead with the newest finished call");
  assert.equal(model.rows.length, 2);
  assert.equal(model.stepsScroll, false, "two rows fit the three the list shows");
  assert.equal(model.stepCount, "2/3");
  assert.equal(find(model, "b").timeText, "Failed");
  assert.equal(find(model, "a").timeText, "1.7s");
  assert.equal(model.rows[0]?.rowLabel, "Ran gh pr list – details");
  assert.equal(model.rows[0]?.closeLabel, "Ran gh pr list – close details");
});

test("the strip weights each call by its duration and shares the whole between them", () => {
  const steps = [
    step({ id: "a", state: "done", tookMs: 1_000 }),
    step({ id: "b", state: "failed", tookMs: 3_000 }),
    step({ id: "c", state: "done", tookMs: 0 }),
    step({ id: "d", state: "done", tookMs: undefined }),
  ];
  const model = subagentMonitor(task({ steps }), T0 + 10_000);
  assert.deepEqual(model.steps.map((entry) => entry.weight), [1000, 3000, 1, 1], "a zero or unknown duration weighs 1");
  assert.deepEqual(model.steps.map((entry) => entry.sharePercent), [25, 75, 0, 0]);
  assert.deepEqual(model.strip?.segments.map((segment) => [segment.id, segment.kind, segment.state, segment.weight]), [
    ["a", "read", "done", 1000], ["b", "read", "failed", 3000], ["c", "read", "done", 1], ["d", "read", "done", 1],
  ]);
  assert.equal(model.strip?.label, "Steps: Reading foo.ts 1.0s, Reading foo.ts Failed, Reading foo.ts 0ms, Reading foo.ts —");
});

test("a running call's duration counts to now, and its facts say so without claiming a took time", () => {
  const model = subagentMonitor(task({ steps: [step({ id: "r", state: "running", startedAt: T0 + 60_000, tookMs: undefined })] }), T0 + 62_000);
  const running = find(model, "r");
  assert.equal(running.weight, 2_000);
  assert.equal(running.timeText, "2.0s", "the strip reads a running call by the time it has taken so far");
  assert.equal(running.took, "—");
  assert.equal(running.stateText, "Running");
  assert.deepEqual(running.facts, [
    { label: "Started", value: "+1:00" },
    { label: "Took", value: "—" },
    { label: "Share", value: "100%" },
    { label: "State", value: "Running" },
  ]);
});

test("a finished step's facts carry its start, its duration, its share and its state", () => {
  const steps = [
    step({ id: "a", startedAt: T0 + 5_000, tookMs: 340, state: "done" }),
    step({ id: "b", startedAt: T0 + 9_000, tookMs: 1_000, state: "failed", detail: "gh pr list --json title", output: "pull request list" }),
  ];
  const model = subagentMonitor(task({ steps }), T0 + 20_000);
  const first = find(model, "a");
  assert.deepEqual(first.facts, [
    { label: "Started", value: "+0:05" },
    { label: "Took", value: "340ms" },
    { label: "Share", value: "25%" },
    { label: "State", value: "Done" },
  ]);
  const failed = find(model, "b");
  assert.deepEqual(failed.facts, [
    { label: "Started", value: "+0:09" },
    { label: "Took", value: "Failed" },
    { label: "Share", value: "75%" },
    { label: "State", value: "Failed" },
  ]);
  assert.equal(failed.detail, "gh pr list --json title");
  assert.equal(failed.output, "pull request list");
  assert.equal(first.detail, undefined);
  assert.equal(first.output, undefined);
});

test("a step whose start cannot be read says so rather than inventing a time", () => {
  const model = subagentMonitor(task({ startedAt: "not a date", steps: [step({ id: "a", startedAt: undefined, tookMs: 500 })] }), T0 + 5_000);
  const entry = find(model, "a");
  assert.equal(entry.started, "—");
  assert.equal(entry.facts[0]?.value, "—");
});

test("a folded bar carries up to four distinct marks, then the count of the rest, newest step naming each", () => {
  const steps = [
    step({ id: "a", kind: "read", mark: "read_file", label: "Read foo.ts", state: "done", tookMs: 1_700 }),
    step({ id: "b", kind: "run", tool: "bash", mark: "gh", label: "Ran gh pr list", state: "done", tookMs: 340 }),
    step({ id: "c", kind: "run", tool: "bash", mark: "git", label: "Ran git status", state: "done", tookMs: 200 }),
    step({ id: "d", kind: "edit", tool: "apply_patch", mark: "apply_patch", label: "Edited bar.ts", state: "done", tookMs: 120 }),
    step({ id: "e", kind: "search", tool: "web_search", mark: "web_search", label: "Searched the web", state: "done", tookMs: 900 }),
    step({ id: "f", kind: "web", tool: "web_fetch", mark: "web_fetch", label: "Fetched example.com", state: "done", tookMs: 800 }),
  ];
  const model = subagentMonitor(task({ steps }), T0 + 20_000);
  assert.deepEqual(model.marks.map((mark) => mark.key), ["web", "search", "edit", "cli:git"], "the newest marks lead, and gh and git are one mark");
  assert.equal(model.extraMarks, 1);
  assert.equal(model.marks[0]?.tip, "Fetched example.com · 800ms");
  assert.equal(model.marks[3]?.tip, "Ran git status · 200ms", "one mark is named by the newest call that used it");
});

test("a five-row trail scrolls its finished steps and takes the keyboard", () => {
  const steps = Array.from({ length: 5 }, (_, index) => step({ id: `s${index}`, label: `Read file ${index}`, state: "done", tookMs: 100 }));
  const model = subagentMonitor(task({ steps }), T0 + 20_000);
  assert.equal(model.rows.length, 5);
  assert.equal(model.stepsScroll, true);
  assert.deepEqual(model.rows.map((entry) => entry.id), ["s4", "s3", "s2", "s1", "s0"]);
  const three = subagentMonitor(task({ steps: steps.slice(0, 3) }), T0 + 20_000);
  assert.equal(three.stepsScroll, false, "three rows fit the 90px window");
});

test("reading a task never writes to it or reorders its steps", () => {
  const steps = Object.freeze([
    Object.freeze(step({ id: "a", state: "done", tookMs: 100 })),
    Object.freeze(step({ id: "b", state: "failed", tookMs: 200 })),
    Object.freeze(step({ id: "c", state: "running", tookMs: undefined })),
  ]);
  const frozen = Object.freeze(task({ steps, costUsd: 0, model: "Opus" })) as SubagentTaskView;
  const model = subagentMonitor(frozen, T0 + 1_000);
  assert.deepEqual(steps.map((entry) => entry.id), ["a", "b", "c"], "the task's own order is untouched");
  assert.deepEqual(model.rows.map((entry) => entry.id), ["b", "a"]);
  assert.equal(model.cost, "$0.00", "a known zero is printed, never dropped");
});

test("the face tile is the title's first letter, uppercased, and the labels carry it", () => {
  const model = subagentMonitor(task({ title: "check the build" }), T0);
  assert.equal(model.initial, "C");
  assert.equal(subagentMonitor(task({ title: "  " }), T0).initial, "?");
});

test("a capped line never cuts a surrogate pair in half", () => {
  const longWait = subagentMonitor(task({ status: "running", waiting: EMOJI.repeat(120) }), T0 + 1_000);
  assert.ok(longWait.well.label.length <= 120, `waiting label is ${longWait.well.label.length} units`);
  assert.equal(wellFormed(longWait.well.label), true, "a waiting question keeps its emoji whole");
  assert.ok(wellFormed(longWait.regionLabel));
  const summary = subagentMonitor(task({ status: "completed", endedAt: new Date(T0 + 1_000).toISOString(), summary: EMOJI.repeat(300) }), T0 + 5_000);
  assert.ok((summary.well.note?.length ?? 0) <= 280);
  assert.equal(wellFormed(summary.well.note ?? ""), true, "a summary keeps its emoji whole");
  const failed = subagentMonitor(task({ status: "failed", error: EMOJI.repeat(200) }), T0 + 5_000);
  assert.ok(failed.well.label.length <= 280);
  assert.equal(wellFormed(failed.well.label), true, "an error keeps its emoji whole");
  const cancelled = subagentMonitor(task({ status: "cancelled", endedAt: new Date(T0 + 1_000).toISOString(), error: EMOJI.repeat(200) }), T0 + 5_000);
  assert.ok((cancelled.well.note?.length ?? 0) <= 280);
  assert.equal(wellFormed(cancelled.well.note ?? ""), true);
  // An ordinary text cut still prints its full cap.
  assert.equal(subagentMonitor(task({ waiting: "w".repeat(500) }), T0 + 1_000).well.label.length, 120);
});

test("a mark or kind named after an Object.prototype member falls back instead of drawing nothing", () => {
  for (const mark of ["__proto__", "constructor", "toString", "valueOf", "hasOwnProperty"]) {
    const model = subagentMonitor(task({ steps: [step({ id: "a", kind: "run", tool: "bash", mark, label: `Ran ${mark}`, tookMs: 5 })] }), T0 + 5_000);
    const entry = find(model, "a");
    assert.equal(entry.glyph.glyph, KIND_GLYPHS.run, `mark ${mark} falls back to the run glyph`);
    assert.equal(entry.markLabel, mark.toLowerCase(), "the mark names the binary it ran");
    assert.equal(entry.markKey, "run");
  }
  const known = subagentMonitor(task({ steps: [step({ id: "a", kind: "run", tool: "bash", mark: "git", tookMs: 5 })] }), T0 + 5_000);
  assert.equal(find(known, "a").glyph.glyph, CLI_MARKS.git!.glyph, "a known CLI keeps its own mark");
  for (const kind of ["__proto__", "constructor", "toString", "hasOwnProperty", "weird"]) {
    const model = subagentMonitor(task({ steps: [step({ id: "a", kind, mark: "x", label: "Did something", tookMs: 5 })] }), T0 + 5_000);
    const entry = find(model, "a");
    assert.equal(entry.glyph.glyph, KIND_GLYPHS.other, `kind ${kind} falls back to the wrench`);
  }
});

test("a duration just under a minute reads whole seconds below sixty, never 60s", () => {
  assert.equal(formatStepDuration(59_500), "59s");
  assert.equal(formatStepDuration(59_999), "59s");
  assert.equal(formatStepDuration(59_499), "59s");
  assert.equal(formatStepDuration(60_000), "1m");
});

test("a step that started before its child reads an em dash, not a clamped +0:00", () => {
  const model = subagentMonitor(task({ steps: [step({ id: "early", startedAt: T0 - 30_000, tookMs: 500 }), step({ id: "on", startedAt: T0, tookMs: 500 })] }), T0 + 5_000);
  const early = find(model, "early");
  assert.equal(early.started, "—");
  assert.deepEqual(early.facts[0], { label: "Started", value: "—" });
  assert.equal(early.timeText, "500ms", "its duration is still its own");
  assert.equal(find(model, "on").started, "+0:00", "a call starting with its child still reads zero");
});

test("a cost stays a plain, honest dollar amount at every edge", () => {
  assert.equal(monitorCost(0.9996), "$1.00", "a mill that rounds up reads as dollars, not $1.000");
  assert.equal(monitorCost(0.9994), "$0.999");
  assert.equal(monitorCost(1e21), "$1000000000000000000000.00", "a huge cost prints no exponent");
  assert.equal(monitorCost(999_999.999), "$1000000.00");
  assert.equal(monitorCost(-1), undefined, "a negative cost is not a price");
  assert.equal(monitorCost(-0.0001), undefined);
  assert.equal(monitorCost(0), "$0.00");
  assert.equal(monitorCost(0.0004), "<$0.001");
  assert.equal(monitorCost(0.0123), "$0.012");
  assert.equal(monitorCost(1.2345), "$1.23");
});

test("the face tile is one grapheme, uppercased, and never a lone surrogate", () => {
  assert.equal(monitorInitial("ß"), "S", "one grapheme, never the two letters of SS");
  assert.equal(graphemes(monitorInitial("ß")).length, 1);
  assert.equal(monitorInitial("ﬁle"), "F", "one grapheme, never the two letters of FI");
  assert.equal(monitorInitial("check the build"), "C");
  assert.equal(monitorInitial("  "), "?");
  assert.equal(monitorInitial(""), "?");
  const lone = monitorInitial("\uD800abc");
  assert.equal(wellFormed(lone), true, "a lone surrogate never reaches the tile");
  assert.equal(graphemes(lone).length, 1);
  const emoji = monitorInitial(`${EMOJI}job`);
  assert.equal(emoji, "😀", "a surrogate pair is one letter");
  assert.equal(graphemes(emoji).length, 1);
  const combining = monitorInitial("e\u0301clair");
  assert.equal(graphemes(combining).length, 1, "a base letter keeps its combining accent");
  assert.equal(combining, "E\u0301");
  const family = monitorInitial("👨‍👩‍👧‍👦crew");
  assert.equal(graphemes(family).length, 1, "a joined emoji stays one grapheme");
});

test("a blank or whitespace title names the helper with the fallback word, with no stray punctuation", () => {
  for (const title of ["", "   ", "\t\n"]) {
    for (const status of ["running", "completed", "failed", "queued"]) {
      const model = subagentMonitor(task({ title, status }), T0 + 5_000);
      assert.equal(model.title, "Helper", `title ${JSON.stringify(title)} gets the fallback name`);
      assert.doesNotMatch(model.regionLabel, /^:|:\s*:/u);
      assert.ok(model.regionLabel.startsWith("Helper: "), model.regionLabel);
      assert.doesNotMatch(model.openLabel, /subagent\s*,/u);
      assert.ok(model.openLabel.startsWith("Open subagent Helper"), model.openLabel);
      assert.ok(model.foldedLabel.startsWith("Helper: ") && model.foldedLabel.endsWith(" – expand") && !model.foldedLabel.includes("  "), model.foldedLabel);
    }
  }
  assert.equal(subagentMonitor(task({ title: "  Padded title  " }), T0).title, "Padded title", "a title is trimmed");
});

test("duplicate step ids are made unique so one row, one segment and one panel address one call", () => {
  const steps = [step({ id: "dup", label: "First", tookMs: 100 }), step({ id: "dup", label: "Second", tookMs: 200 })];
  const model = subagentMonitor(task({ steps }), T0 + 5_000);
  assert.deepEqual(model.steps.map((entry) => entry.id), ["dup#2", "dup"], "the newest call keeps the plain id and the older one is suffixed");
  assert.equal(new Set(model.steps.map((entry) => entry.id)).size, 2);
  assert.deepEqual(model.rows.map((entry) => entry.id), ["dup", "dup#2"], "the newest row leads and is the one `dup` addresses");
  assert.equal(find(model, "dup").label, "Second");
  assert.deepEqual(model.strip?.segments.map((segment) => segment.id), ["dup#2", "dup"]);
  assert.equal(new Set(model.strip?.segments.map((segment) => segment.id)).size, 2, "the strip tells the two calls apart");
  assert.equal(model.rows.filter((entry) => entry.id === "dup").length, 1);
  // Unique ids stay untouched, and an id that already looks suffixed still becomes unique.
  const mixed = subagentMonitor(task({ steps: [step({ id: "a", tookMs: 1 }), step({ id: "b", tookMs: 2 }), step({ id: "a", tookMs: 3 }), step({ id: "a#2", tookMs: 4 })] }), T0 + 5_000);
  assert.deepEqual(mixed.steps.map((entry) => entry.id), ["a#3", "b", "a", "a#2"]);
  assert.equal(new Set(mixed.steps.map((entry) => entry.id)).size, 4);
  const three = subagentMonitor(task({ steps: [step({ id: "dup", tookMs: 1 }), step({ id: "dup", tookMs: 2 }), step({ id: "dup", tookMs: 3 })] }), T0 + 5_000);
  assert.deepEqual(three.steps.map((entry) => entry.id), ["dup#3", "dup#2", "dup"]);
});

test("an unknown step state still names a state word in its facts", () => {
  for (const state of ["weird", "__proto__", "toString"]) {
    const model = subagentMonitor(task({ steps: [step({ id: "a", state, tookMs: 5 })] }), T0 + 5_000);
    const entry = find(model, "a");
    assert.equal(entry.stateText, "Unknown");
    assert.deepEqual(entry.facts[3], { label: "State", value: "Unknown" });
  }
  assert.equal(find(subagentMonitor(task({ steps: [step({ id: "a", state: "done", tookMs: 5 })] }), T0 + 5_000), "a").stateText, "Done");
});

test("a card reads at most the newest eight steps, however many a payload carries", () => {
  assert.equal(MAX_MONITOR_STEPS, 8);
  const many = Array.from({ length: 15 }, (_, index) => step({ id: `s${index}`, label: `Read file ${index}`, tookMs: 100 * (index + 1) }));
  const model = subagentMonitor(task({ steps: many }), T0 + 50_000);
  assert.deepEqual(model.steps.map((entry) => entry.id), ["s7", "s8", "s9", "s10", "s11", "s12", "s13", "s14"], "the newest eight, in the order they ran");
  assert.equal(model.rows.length, 8);
  assert.equal(model.strip?.segments.length, 8);
  assert.equal(model.stepCount, "8/8");
  assert.equal(model.stepsScroll, true);
  assert.equal(many.length, 15, "the task's own list is untouched");
  // The weights and shares count the eight the card reads, not the ones it dropped.
  const shares = model.steps.reduce((sum, entry) => sum + entry.sharePercent, 0);
  assert.ok(shares >= 99 && shares <= 101, `shares sum to ${shares}`);
  assert.equal(model.steps[0]?.weight, 800, "the oldest kept call is weighted by its own duration");
  // A normal payload within the cap reads exactly as before.
  const within = Array.from({ length: 3 }, (_, index) => step({ id: `w${index}`, tookMs: 100 }));
  assert.deepEqual(subagentMonitor(task({ steps: within }), T0 + 5_000).steps.map((entry) => entry.id), ["w0", "w1", "w2"]);
  assert.equal(subagentMonitor(task({ steps: within }), T0 + 5_000).stepCount, "3/3");
});


test("a card draws the provider a runtime names, or the provider prefix of a model id", () => {
  assert.equal(monitorProvider({ provider: "anthropic", model: "Opus" }), "anthropic");
  assert.equal(monitorProvider({ model: "openai/gpt-5" }), "openai");
  assert.equal(monitorProvider({ model: "  google/gemini-2.5  " }), "google");
  assert.equal(monitorProvider({ model: "Opus" }), undefined, "a bare model name names no provider");
  assert.equal(monitorProvider({ provider: "  ", model: "" }), undefined);
  const model = subagentMonitor(task({ provider: "anthropic", model: "claude-opus-4-5" }), T0 + 5_000);
  assert.equal(model.provider, "anthropic");
  assert.equal(subagentMonitor(task({ model: "anthropic/claude-opus-4-5" }), T0 + 5_000).provider, "anthropic");
  assert.equal(subagentMonitor(task({ model: "Opus" }), T0 + 5_000).provider, undefined);
});
