/**
 * What the activity trail draws and how its helpers behave: the closed disclosure button (the breathing H mark and
 * rolling working label while a stretch is live, or the settled sentence and a failed pill), and nothing under it
 * while it stays closed; the opened body the fold reveals — the chips row its calls' proved references open it with,
 * above the attributed Models list with each model's effort meter, tensed role word, mini step bar and facts, above
 * the Steps list — the Steps list with one row per step in transcript order and each step's own reasoning, error or
 * tool card body behind its row, and the keys and Escape close that fold the trail.
 */
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { html, nothing } from "lit";
import {
  growFor,
  reasoningEscapeTarget,
  reasoningFoldKey,
  reasoningStepKey,
  renderReasoningSummary,
  type ReasoningSummaryCardOptions,
} from "./reasoning-summary.ts";
import type { TranscriptItem } from "../../api/sessions.ts";
import { reasoningSummary, type TrailItem } from "../../lib/reasoning-summary.ts";

/** A Lit template's markup, with bound values written out and dynamic attributes quoted the way the DOM reads them:
 * `nothing` drops the attribute it was bound to, so absence can be asserted. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    let out = template.strings[0] ?? "";
    for (let index = 0; index < template.values.length; index += 1) {
      const item = template.values[index];
      const next = template.strings[index + 1] ?? "";
      if (item === nothing) {
        out = out.replace(/\s+[\w@:-]+=$/u, "");
      } else if (/[\w@:-]+=$/u.test(out)) {
        const text = markup(item).replace(/"/gu, "&quot;");
        out += `"${text}"`;
      } else {
        out += markup(item);
      }
      out += next;
    }
    return out;
  }
  // A directive's own value, such as the HTML `unsafeHTML` renders for Markdown.
  if (value && typeof value === "object" && "_$litDirective$" in value && "values" in value) {
    return markup((value as { values: unknown[] }).values);
  }
  return ["string", "number", "boolean"].includes(typeof value) ? String(value) : "";
}

const thinking = (extra: Record<string, unknown> = {}): TrailItem =>
  ({ kind: "thinking", id: "th", text: "plan", ...extra }) as unknown as TrailItem;
const call = (name: string, extra: Record<string, unknown> = {}): TrailItem =>
  ({ kind: "tool", id: name, name, status: "succeeded", ...extra }) as unknown as TrailItem;
const error = (extra: Record<string, unknown> = {}): TrailItem =>
  ({ kind: "error", id: "err", text: "it broke", ...extra }) as unknown as TrailItem;
const attributed = (item: TrailItem, extra: { model?: string; thinkingLevel?: string }): TrailItem =>
  ({ ...item, ...extra }) as unknown as TrailItem;

function options(overrides: Partial<ReasoningSummaryCardOptions> = {}): ReasoningSummaryCardOptions {
  return {
    expansionId: "s:t1",
    expandedIds: new Set(),
    onToggle: () => {},
    onCopy: () => {},
    ...overrides,
  };
}

function card(items: readonly TrailItem[], overrides: Partial<ReasoningSummaryCardOptions> = {}, summaryOptions: Record<string, unknown> = {}): string {
  const summary = reasoningSummary(items, { streaming: false, now: 10_000, ...summaryOptions });
  return markup(renderReasoningSummary(summary, options(overrides))).replace(/\s+/gu, " ");
}

/** The trail's own fold key: the stretch's key, which every step body's key hangs from. */
const fold = (expansionId: string) => reasoningFoldKey(expansionId);

test("a closed settled trail reads what the stretch did and how long it took, without a card or a step row", () => {
  const items = [
    thinking({ id: "th", metrics: { durationMs: 2_000 } }),
    call("read", { id: "r1", args: { path: "a.ts" }, metrics: { durationMs: 3_800 } }),
    call("bash", { id: "b1", args: { command: "npm test" }, metrics: { durationMs: 1_200 } }),
    call("read", { id: "r2", args: { path: "b.ts" }, metrics: { durationMs: 400 } }),
  ];
  const rendered = card(items);
  assert.match(rendered, /<div class="chat-activity-group chat-activity-trail" data-testid="activity-trail-group"/u);
  assert.match(rendered, /<button type="button" class="chat-inline-disclosure chat-activity-group__summary chat-activity-trail__head /u);
  assert.match(rendered, /data-testid="activity-trail" aria-expanded="false" aria-controls="rs-[a-z0-9]+-body"/u);
  assert.doesNotMatch(rendered, /data-open/u, "a closed trail carries no open mark");
  assert.doesNotMatch(rendered, /<details|<summary/u, "the disclosure is a button, never a nested interactive summary");
  assert.match(rendered, /class="chat-activity-group__label chat-activity-trail__label">Worked for 7\.4s · 2 reads, 1 run, 1 thought<\/span>/u);
  assert.doesNotMatch(rendered, /data-live/u, "a settled stretch is never live");
  assert.doesNotMatch(rendered, /chat-working-indicator__mark|hui-working-label/u, "the settled line carries no working mark");
  assert.doesNotMatch(rendered, /chat-reasoning-summary__step-toggle/u, "a closed trail draws no step rows");
  assert.doesNotMatch(rendered, /chat-reasoning-summary__steps/u, "and no step scroll region");
  assert.doesNotMatch(rendered, /chat-reasoning-summary__models|chat-reasoning-summary__model-item|chat-reasoning-summary__mini-bar/u,
    "a closed trail draws no model row and no mini step bar");
  assert.doesNotMatch(rendered, /chat-reasoning-summary__bar|data-rs-kind-seg|chat-reasoning-summary__kinds/u,
    "no bar or kind grid sits behind the trail");
  assert.doesNotMatch(rendered, /No sources/u, "a stretch that proved nothing draws no empty footer");
  assert.match(rendered, /role="status" aria-live="polite">Worked for 7\.4s, 2 reads, 1 run, 1 thought, 4 steps<\/span>/u);
});

test("a thought-only stretch reads Thought for, Reasoning or Run details, and an unmeasured one counts its tools", () => {
  assert.match(card([thinking({ id: "th", metrics: { durationMs: 1_900 } })]),
    /chat-activity-trail__label">Thought for 1\.9s<\/span>/u);
  assert.match(card([thinking({ id: "th" })]), /chat-activity-trail__label">Reasoning<\/span>/u);
  assert.match(card([]), /chat-activity-trail__label">Run details<\/span>/u, "a stretch that holds nothing says so");
  const tools = card([
    call("read", { id: "r1", args: { path: "a.ts" } }),
    call("edit", { id: "e1", args: { path: "b.ts" } }),
  ]);
  assert.match(tools, /chat-activity-trail__label">Used 2 tools · 1 edit, 1 read<\/span>/u);
  const one = card([call("bash", { id: "b1", args: { command: "npm test" } })]);
  assert.match(one, /chat-activity-trail__label">Used 1 tool · 1 run<\/span>/u, "a single tool is counted singular");
  assert.match(card([error({ id: "e1" })]), /chat-activity-trail__label">Run details · 1 error<\/span>/u,
    "an error with no call beside it still names the error it counted");
});

test("a live trail draws the breathing mark and the rolling working label on the summary line itself", () => {
  const items = [
    call("read", { id: "r1", args: { path: "a.ts" }, status: "succeeded", metrics: { durationMs: 2_000 } }),
    call("bash", { id: "b1", args: { command: "npm test" }, status: "running", metrics: { timestamp: 6_000 } }),
  ];
  const live = card(items, { liveWorkingLabel: "Running command…", currentCall: "Running npm test" }, { streaming: true, now: 10_000 });
  assert.match(live, /data-live=""/u);
  assert.match(live, /class="chat-working-indicator__mark" aria-hidden="true"><i><\/i><i><\/i><i><\/i><\/span>/u);
  assert.match(live, /class="chat-activity-trail__working" role="status" aria-live="polite" aria-label="Agent activity: Running command…"><hui-working-label \.label="Running command…"><\/hui-working-label><\/span>/u);
  assert.match(live, /class="chat-activity-trail__head chat-activity-trail__head--live"|chat-activity-trail__head chat-activity-trail__head--live/u);
  assert.match(live, /class="chat-activity-trail__detail"><span class="chat-activity-trail__sep" aria-hidden="true">·<\/span>Running npm test<\/span>/u);
  assert.match(live, /class="chat-activity-trail__total"><span class="chat-activity-trail__sep" aria-hidden="true">·<\/span>6\.0s<\/span>/u,
    "the live clock totals the settled call's receipt and the running call's own span");
  assert.match(live, /class="chat-activity-trail__counts"><span class="chat-activity-trail__sep" aria-hidden="true">·<\/span>1 read, 1 run<\/span>/u);
  assert.doesNotMatch(live, /chat-activity-trail__label/u, "the absorbed line names the working status, never a second label");
  assert.match(live, /role="status" aria-live="polite"><\/span>/u, "a live trail announces nothing");

  // The running call is dropped when it would only repeat the working status word for word.
  const same = card(items, { liveWorkingLabel: "Running npm test", currentCall: "Running npm test" }, { streaming: true, now: 10_000 });
  assert.doesNotMatch(same, /chat-activity-trail__detail/u);
  assert.match(same, /chat-activity-trail__working" role="status" aria-live="polite" aria-label="Agent activity: Running npm test"/u);
});

test("live updates sit in a polite status region wrapping only the working label, and a settled trail has one status region", () => {
  const items = [call("bash", { id: "b1", args: { command: "npm test" }, status: "running", metrics: { timestamp: 6_000 } })];
  const live = card(items, { liveWorkingLabel: "Running command…", currentCall: "Running npm test" }, { streaming: true, now: 10_000 });
  const working = live.match(/<span class="chat-activity-trail__working"[^>]*>([\s\S]*?)<\/span>/u);
  assert.ok(working, "the live working status element is drawn");
  assert.match(working[0]!, /role="status" aria-live="polite"/u, "the live working status is a polite status region");
  assert.match(working[0]!, /aria-label="Agent activity: Running command…"/u);
  assert.equal(working[1], "<hui-working-label .label=\"Running command…\"></hui-working-label>",
    "the status region wraps only the rolling working label, never the clock or counts");
  assert.equal(live.split('role="status"').length - 1, 2,
    "the live trail holds the working status region and the still-empty settled announcement region");

  const settled = card([call("bash", { id: "b1", args: { command: "npm test" }, status: "succeeded", metrics: { durationMs: 1_200 } })]);
  assert.doesNotMatch(settled, /chat-activity-trail__working/u, "a settled trail draws no live working status region");
  assert.equal(settled.split('role="status"').length - 1, 1, "the settled announcement is the trail's sole status region");
  assert.match(settled, /<span class="chat-reasoning-summary__status" role="status" aria-live="polite">Worked for 1\.2s, 1 run, 1 step<\/span>/u);
});

test("a live trail with no absorbed working status names the running call or what it is doing", () => {
  const items = [
    call("read", { id: "r1", args: { path: "a.ts" }, status: "succeeded", metrics: { durationMs: 2_000 } }),
    call("bash", { id: "b1", args: { command: "npm test" }, status: "running", metrics: { timestamp: 6_000 } }),
  ];
  const named = card(items, { currentCall: "Running npm test" }, { streaming: true, now: 10_000 });
  assert.match(named, /class="chat-activity-group__label chat-activity-trail__label chat-activity-trail__label--live">Running npm test<\/span>/u);
  assert.match(named, /class="chat-activity-trail__total"><span class="chat-activity-trail__sep" aria-hidden="true">·<\/span>6\.0s<\/span>/u);
  assert.doesNotMatch(named, /chat-working-indicator__mark|chat-activity-trail__working/u, "no working mark without an absorbed status");
  const unnamed = card(items, {}, { streaming: true, now: 10_000 });
  assert.match(unnamed, /chat-activity-trail__label--live">Working…<\/span>/u, "a live stretch with nothing running yet says what it is doing");
  const bare = card([], {}, { streaming: true, now: 10_000 });
  assert.match(bare, /chat-activity-trail__label--live">Thinking…<\/span>/u);
});

test("a failed call or error marks the summary line with failed or N failed, never only inside the steps", () => {
  const one = card([call("read", { id: "r1", failed: true })]);
  assert.match(one, /class="chat-activity-trail__failed"><span class="chat-activity-trail__failed-mark" aria-hidden="true">[\s\S]*?<\/span>failed<\/span>/u);
  const two = card([error({ id: "e1" }), call("read", { id: "r2", status: "failed" })]);
  assert.match(two, /<\/span>2 failed<\/span>/u);
  assert.ok(one.indexOf("chat-activity-trail__failed") > one.indexOf("<button"), "the pill sits on the disclosure line");
  assert.ok(one.indexOf("chat-activity-trail__failed") < one.indexOf("</button>"));
});

test("the opened fold starts with up to three proved references and never an empty No sources line", () => {
  const items = [
    call("read", { id: "r1", args: { path: "/repo/fixture.txt" }, output: "" }),
    call("bash", { id: "b1", args: { command: "gh pr view 580" }, output: "https://github.com/DaniFdz/HUI/pull/580 session:abc12345" }),
    call("bash", { id: "b2", output: "https://github.com/DaniFdz/HUI/issues/12" }),
  ];
  const open = { expandedIds: new Set([fold("s:t1")]) };
  const closed = card(items, {}, { cwd: "/repo" });
  assert.doesNotMatch(closed, /chat-activity-trail__chips|tool-call-chip/u,
    "a closed trail is its one summary line: no chip hangs under it");
  const rendered = card(items, open, { cwd: "/repo" });
  assert.match(rendered, /<div class="chat-activity-trail__chips" data-testid="activity-trail-chips">/u);
  assert.ok(rendered.indexOf("</button>") < rendered.indexOf("chat-activity-trail__chips"),
    "the chips row opens the body under the disclosure button, so no click inside it can toggle the fold");
  assert.ok(rendered.indexOf("chat-activity-trail__chips") < rendered.indexOf("chat-reasoning-summary__steps"),
    "the chips row sits above the Steps region inside the opened body");
  assert.match(rendered, /class="tool-call-chip tool-call-chip--file"><hui-file-ref data-path="\/repo\/fixture\.txt">\/repo\/fixture\.txt<\/hui-file-ref><\/span>/u);
  assert.match(rendered, /<a class="tool-call-chip tool-call-chip--pr" href="https:\/\/github\.com\/DaniFdz\/HUI\/pull\/580" target="_blank" rel="noopener">PR #580<\/a>/u);
  assert.match(rendered, /<hui-session-ref class="tool-call-chip tool-call-chip--session" data-query="abc12345"><\/hui-session-ref>/u);
  assert.equal(rendered.split("tool-call-chip--").length - 1, 3, "the opened fold carries at most three references");
  assert.doesNotMatch(rendered, /issues\/12/u, "the fourth reference waits for the single steps");
  assert.doesNotMatch(rendered, /No sources/u);
  assert.doesNotMatch(card([thinking({ id: "th" })], open), /chat-activity-trail__chips/u, "a stretch with no reference draws no chip line");

  // A temp path earns no chip unless the conversation itself works there.
  const scratch = [call("read", { id: "t1", args: { path: "/tmp/hui-fixture/scratch.log" }, output: "" })];
  assert.doesNotMatch(card(scratch, open, { cwd: "/repo" }), /hui-file-ref/u);
  assert.doesNotMatch(card(scratch, open), /hui-file-ref/u, "no cwd leaves a temp file out");
  assert.match(card(scratch, open, { cwd: "/tmp/hui-fixture" }), /data-path="\/tmp\/hui-fixture\/scratch\.log"/u);
});

test("the opened fold draws one Steps row per step, in transcript order, with its label and clock", () => {
  const items = [
    thinking({ id: "th", text: "\n  Inspecting the fixture.  \nsecond line" }),
    call("read", { id: "t1", args: { path: "/repo/fixture.txt" }, output: "a\n", status: "succeeded", metrics: { durationMs: 12_000 } }),
    call("bash", { id: "t2", args: { command: "cursor-fixture" }, output: "https://github.com/DaniFdz/HUI/pull/580 session:abc12345", status: "succeeded", metrics: { durationMs: 1_000 } }),
    call("x1", { id: "x1", name: "x1", status: "failed" }),
    call("bash", { id: "t3", args: { command: "echo later" }, status: "running", metrics: { durationMs: 0 } }),
    error({ id: "e1", text: "boom\nmore" }),
  ];
  const closed = card(items);
  assert.doesNotMatch(closed, /chat-reasoning-summary__step-toggle/u, "a closed trail draws no step rows");
  assert.doesNotMatch(closed, /chat-reasoning-summary__steps"/u, "no scroll region is drawn while closed");

  const open = card(items, { expandedIds: new Set([fold("s:t1")]) });
  assert.match(open, /data-open=""/u, "an open trail marks itself open for its chevron");
  assert.match(open, /data-testid="activity-trail" aria-expanded="true" aria-controls="rs-[a-z0-9]+-body"/u);
  assert.match(open, /<div class="chat-activity-group__body" id="rs-[a-z0-9]+-body">/u);
  assert.match(open, /<div class="chat-reasoning-summary__steps" role="group" aria-label="Steps" tabindex="0" >/u);
  assert.match(open, /<ol aria-label="Steps">/u);
  const labels = [...open.matchAll(/class="chat-reasoning-summary__step-label">([^<]*)</gu)].map((match) => match[1]);
  assert.deepEqual(labels, [
    "Inspecting the fixture.", "Read fixture.txt", "Ran cursor-fixture", "Used x1", "Running echo later", "boom",
  ]);
  assert.match(open, /class="chat-reasoning-summary__step-time">12s<\/span>/u);
  const openLive = card(items, { expandedIds: new Set([fold("s:t1")]) }, { streaming: true, now: 10_000 });
  assert.match(openLive, /class="chat-reasoning-summary__step-time chat-reasoning-summary__step-time--live">0\.0s<\/span>/u, "a running step carries its live clock class");
  assert.match(open, /aria-expanded="false" aria-controls="rs-[a-z0-9]+-step-0"/u, "every row waits for its own open");
  assert.doesNotMatch(open, /chat-reasoning-summary__step-body/u);
  assert.doesNotMatch(open, /class="chat-activity-message"/u, "reasoning body waits for its row");
  assert.doesNotMatch(open, /chat-run-error/u, "the error body waits for its row");
  assert.doesNotMatch(open, /chat-tool-msg-body/u, "a call's own card waits for its row");
});

test("the opened fold draws the attributed Models list above Steps, and a closed trail draws neither", () => {
  const items = [
    attributed(thinking({ id: "th", text: "plan", metrics: { durationMs: 1_000, inputTokens: 100, outputTokens: 20, costUsd: 0.23 } }), {
      model: "ai-gw-google/gemini-4-neon",
      thinkingLevel: "high",
    }),
    attributed(call("bash", { id: "b1", args: { command: "npm test" }, status: "succeeded", metrics: { durationMs: 2_000 } }), {
      model: "ai-gw-google/gemini-4-neon",
      thinkingLevel: "medium",
    }),
  ];
  const models = [{ provider: "ai-gw-google", id: "gemini-4-neon", name: "Gemini 4 Neon" }];
  const closed = card(items, {}, { models });
  assert.doesNotMatch(closed, /aria-label="Models"/u, "a closed trail draws no Models list");
  assert.doesNotMatch(closed, /chat-reasoning-summary__model-item|chat-reasoning-summary__mini-bar/u,
    "a closed trail draws no model row and no mini step bar");
  assert.doesNotMatch(closed, /chat-reasoning-summary__step-toggle|chat-reasoning-summary__steps"/u, "and no step rows");

  const open = card(items, { expandedIds: new Set([fold("s:t1")]) }, { models });
  assert.match(open, /<ul class="chat-reasoning-summary__models" aria-label="Models">\s*<li class="chat-reasoning-summary__model-item">/u);
  // The header row: provider mark, name with a HUI tooltip, four-bar effort meter, tensed role word and clock.
  assert.match(open, /<div class="chat-reasoning-summary__model">\s*<span class="chat-reasoning-summary__provider" aria-hidden="true"><span class="provider-brand-icon provider-brand-icon--fallback chat-reasoning-summary__provider-icon" aria-hidden="true">A<\/span><\/span>/u);
  assert.match(open, /class="chat-reasoning-summary__model-name" data-hui-tooltip="Gemini 4 Neon">Gemini 4 Neon<\/span>/u);
  assert.match(open, /<span class="chat-reasoning-summary__effort" aria-hidden="true"><i data-on=""><\/i><i data-on=""><\/i><i data-on=""><\/i><i><\/i><\/span>/u,
    "the effort meter fills the highest attributed level's bars");
  assert.match(open, /<span class="chat-reasoning-summary__role">Ran<\/span>\s*<span class="chat-reasoning-summary__time">3\.0s<\/span>/u,
    "a settled model reads its past-tense role word beside its summed clock");
  // Directly visible details: the proportional colored mini step bar and the facts line.
  assert.match(open, /<div class="chat-reasoning-summary__mini-bar" role="img" aria-label="Gemini 4 Neon steps">\s*<span class="chat-reasoning-summary__mini-segment" data-kind="reasoning" style="--rs-grow:1000"><\/span><span class="chat-reasoning-summary__mini-segment" data-kind="run" style="--rs-grow:2000"><\/span>/u,
    "each step's segment grows with its measured time and carries its kind's color");
  assert.match(open, /<p class="chat-reasoning-summary__model-facts"><span>ai-gw-google<\/span><span>2 steps<\/span><span>120 tokens<\/span><span>\$0\.23<\/span><span>High<\/span><\/p>/u,
    "the facts line prints provider, step count, tokens, cost and effort");
  assert.ok(open.indexOf('aria-label="Models"') < open.indexOf('aria-label="Steps"'),
    "the Models list sits above the Steps region");
  assert.equal(open.split("<button").length - 1, 3,
    "only the disclosure and the two step rows are buttons: the model row carries no nested toggle");

  // A live model reads its present-tense verb with the live shimmer class.
  const live = card([
    attributed(call("bash", { id: "b2", args: { command: "npm test" }, status: "running", metrics: { timestamp: 1_000 } }), {
      model: "ai-gw-google/gemini-4-neon",
      thinkingLevel: "high",
    }),
  ], { expandedIds: new Set([fold("s:t1")]) }, { models, streaming: true, now: 10_000 });
  assert.match(live, /<span class="chat-reasoning-summary__role chat-reasoning-summary__role--live">Running<\/span>/u);
  assert.match(live, /style="--rs-grow:9000"/u, "a live step's segment grows with its live span");

  // A model nothing measured prints no tokens, no cost and no effort word, and draws a minimum segment per step.
  const bare = card([
    attributed(call("read", { id: "r1", args: { path: "a.ts" }, status: "succeeded" }), { model: "bare-model" }),
  ], { expandedIds: new Set([fold("s:t1")]) });
  assert.match(bare, /<span class="chat-reasoning-summary__provider-fallback" aria-hidden="true">B<\/span>/u,
    "a model with no provider draws the name's first letter");
  assert.match(bare, /<p class="chat-reasoning-summary__model-facts"><span>1 step<\/span><\/p>/u,
    "one step is counted singular, and nothing measured prints no tokens, cost or effort");
  assert.match(bare, /style="--rs-grow:1"/u);

  // growFor gives a step nothing measured one unit and a measured step its span.
  assert.equal(growFor(undefined), 1);
  assert.equal(growFor(2_000), 2_000);
  assert.equal(growFor(-5), 0);
});

test("tool steps name their result size and carry a done, failed or running status mark after the time", () => {
  const items = [
    thinking({ id: "th", text: "plan" }),
    call("read", { id: "r1", args: { path: "/repo/fixture.txt" }, output: "a\nb\n", status: "succeeded", metrics: { durationMs: 1_000 } }),
    call("bash", { id: "b1", args: { command: "echo hi" }, output: "hi", status: "failed" }),
    call("bash", { id: "b2", args: { command: "sleep 5" }, status: "running", metrics: { durationMs: 0 } }),
    call("codemode", {
      id: "c1",
      args: { code: "return 1;" },
      details: { calls: [{ name: "bash", args: "{}", status: "ok" }, { name: "read", args: "{}", status: "ok" }] },
      status: "running",
    }),
    error({ id: "e1", text: "boom" }),
  ];
  const open = card(items, { expandedIds: new Set([fold("s:t1")]) });
  // Meta sits right after the label inside the toggle, so the button's accessible name keeps it after the label.
  assert.match(open, /class="chat-reasoning-summary__step-label">Read fixture\.txt<\/span> <span class="chat-reasoning-summary__step-meta">2 lines<\/span>/u);
  assert.match(open, /class="chat-reasoning-summary__step-label">Running a codemode script<\/span> <span class="chat-reasoning-summary__step-meta">2 calls<\/span>/u);
  assert.equal(open.split('class="chat-reasoning-summary__step-status').length - 1, 4, "only tool rows carry a status mark");
  assert.match(open, /class="chat-reasoning-summary__step-time">1\.0s<\/span> <span class="chat-reasoning-summary__step-status chat-reasoning-summary__step-status--done" role="img" aria-label="Done">/u);
  assert.match(open, /class="chat-reasoning-summary__step-time">—<\/span> <span class="chat-reasoning-summary__step-status chat-reasoning-summary__step-status--failed" role="img" aria-label="Failed">/u);
  assert.match(open, /class="chat-reasoning-summary__step-time">0\.0s<\/span> <span class="chat-reasoning-summary__step-status chat-reasoning-summary__step-status--running" aria-hidden="true"><\/span>/u);
  assert.doesNotMatch(open, /aria-label="Running"/u, "the running spinner stays out of the accessible name");
});

test("an opened step draws its own body: markdown and metrics for reasoning, an alert for an error, the tool card for a call", () => {
  const items = [
    thinking({ id: "th", text: "**Inspecting** the fixture.", metrics: { durationMs: 100, inputTokens: 10, outputTokens: 5 } }),
    call("bash", { id: "b1", args: { command: "echo hi" }, output: "hi", status: "succeeded" }),
    error({ id: "e1", text: "it broke" }),
  ];
  const expandedIds = new Set([
    fold("s:t1"),
    reasoningStepKey("s:t1", 0),
    reasoningStepKey("s:t1", 1),
    reasoningStepKey("s:t1", 2),
  ]);
  const open = markup(renderReasoningSummary(
    reasoningSummary(items, { streaming: false }),
    options({ expandedIds, renderMetrics: (item: TranscriptItem) => html`<span class="metrics-for-${item.id}"></span>` }),
  )).replace(/\s+/gu, " ");
  assert.match(open, /<div class="chat-reasoning-summary__step-body" id="rs-[a-z0-9]+-step-0"><div class="chat-activity-message"><p><strong>Inspecting<\/strong> the fixture\.<\/p>\s*<\/div><span class="metrics-for-th"><\/span><\/div>/u);
  assert.match(open, /<p class="chat-run-error" role="alert">it broke<\/p>/u);
  assert.match(open, /<div class="chat-tool-msg-body" data-testid="tool-call-body">/u);
  assert.doesNotMatch(open, /metrics-for-b1/u, "a tool row draws no measured metrics under its body");
  assert.match(open, /aria-expanded="true" aria-controls="rs-[a-z0-9]+-step-0"/u);

  const withModel = card([attributed(thinking({ id: "th", text: "plan" }), { model: "anthropic/claude-sonnet" })], {
    expandedIds: new Set([fold("s:t1")]),
  }, { models: [{ provider: "anthropic", id: "claude-sonnet", name: "Claude Sonnet" }] });
  assert.match(withModel, /class="chat-reasoning-summary__step-model" data-hui-tooltip="Claude Sonnet" aria-hidden="true"><span class="provider-brand-icon chat-reasoning-summary__step-model-icon"/u);
});

test("a step's icon keeps the reader's custom mark or icon file, and falls back to the kind glyph", () => {
  const item = call("bash", { id: "b1", args: { command: "fixture_echo hi" }, status: "succeeded" });
  const withIcon = card([item], {
    expandedIds: new Set([fold("s:t1")]),
    icons: { fixture_echo: "my-icon.png" },
  });
  assert.match(withIcon, /<img class="chat-reasoning-summary__step-icon-img" data-testid="tool-icon" src="\/__hui\/tool-icons\/my-icon\.png" alt="">/u);
  const withEmoji = card([item], {
    expandedIds: new Set([fold("s:t1")]),
    marks: { fixture_echo: "🧪" },
  });
  assert.match(withEmoji, /<span class="chat-reasoning-summary__step-emoji">🧪<\/span>/u);
  const withBinaryMark = card([call("bash", { id: "b1", args: { command: "npm test" }, status: "succeeded" })], {
    expandedIds: new Set([fold("s:t1")]),
    marks: { npm: "📦" },
  });
  assert.match(withBinaryMark, /<span class="chat-reasoning-summary__step-emoji">📦<\/span>/u, "a command's mark is keyed by its CLI binary");
  const readAlias = card([call("read_file", { id: "rf1", status: "succeeded" })], {
    expandedIds: new Set([fold("s:t1")]),
  });
  assert.match(readAlias, /<span class="chat-reasoning-summary__step-emoji">📄<\/span>/u, "read_file falls back to the read kind's mark");
  const editAlias = card([call("edit_file", { id: "ef1", status: "succeeded" })], {
    expandedIds: new Set([fold("s:t1")]),
  });
  assert.match(editAlias, /<span class="chat-reasoning-summary__step-emoji">✏️<\/span>/u, "edit_file falls back to the edit kind's mark");
});

test("the trail's own keys hang every step body from the stretch's key", () => {
  assert.equal(reasoningFoldKey("s:t1"), "s:t1");
  assert.equal(reasoningStepKey("s:t1", 0), "s:t1:step:0");
  assert.equal(reasoningStepKey("s:t1", 12), "s:t1:step:12");
});

test("Escape targets the focused open step body first, else the last open one, then the trail", () => {
  const summary = reasoningSummary([thinking({ id: "a" }), call("read", { id: "b", args: { path: "a.ts" } })], { streaming: false });
  const expansionId = "s:t1";
  const stepOne = reasoningStepKey(expansionId, 1);
  const stepZero = reasoningStepKey(expansionId, 0);
  const foldKey = reasoningFoldKey(expansionId);
  assert.equal(reasoningEscapeTarget(summary, expansionId, new Set([stepOne])), undefined,
    "a step body inside a closed trail leaves the key to the page");
  assert.equal(reasoningEscapeTarget(summary, expansionId, new Set([foldKey, stepOne])), stepOne);
  assert.equal(reasoningEscapeTarget(summary, expansionId, new Set([foldKey, stepZero, stepOne]), 0), stepZero,
    "the step the reader is focused in closes first");
  assert.equal(reasoningEscapeTarget(summary, expansionId, new Set([foldKey, stepZero, stepOne]), 1), stepOne);
  assert.equal(reasoningEscapeTarget(summary, expansionId, new Set([foldKey, stepZero, stepOne])), stepOne,
    "with no focused step the last open body closes first");
  assert.equal(reasoningEscapeTarget(summary, expansionId, new Set([foldKey, stepZero, stepOne]), 99), stepOne,
    "a stale focused index falls back to an open body");
  assert.equal(reasoningEscapeTarget(summary, expansionId, new Set([foldKey])), foldKey);
  assert.equal(reasoningEscapeTarget(summary, expansionId, new Set()), undefined);
  assert.equal(reasoningEscapeTarget(summary, expansionId, new Set([reasoningStepKey(expansionId, 99)])), undefined,
    "a stale step key is no target of its own");
});

/** The handler bound to `attribute` on the trail's own disclosure button, reached through the template's markup. */
function trailHandler(value: unknown, attribute: "@click=" | "@keydown="): ((event: unknown) => void) | undefined {
  if (Array.isArray(value)) return value.map((item) => trailHandler(item, attribute)).find(Boolean);
  if (!value || typeof value !== "object" || !("strings" in value) || !("values" in value)) return undefined;
  const { strings, values } = value as { strings: readonly string[]; values: unknown[] };
  const at = strings.findIndex((part) => part.endsWith(attribute));
  return at >= 0 ? values[at] as (event: unknown) => void : undefined;
}

test("the disclosure button reports its own open state, and only once per click", () => {
  const toggled: [string, boolean][] = [];
  const summary = reasoningSummary([call("read", { id: "r1", args: { path: "a.ts" } })], { streaming: false });
  const view = renderReasoningSummary(summary, options({ onToggle: (key, open) => toggled.push([key, open]) }));
  const toggle = trailHandler(view, "@click=");
  assert.equal(typeof toggle, "function", "the disclosure button binds its own click handler");
  toggle!({});
  assert.deepEqual(toggled, [["s:t1", true]], "clicking the closed disclosure opens the fold under the stretch's key");
  const opened = renderReasoningSummary(summary, options({ expandedIds: new Set(["s:t1"]), onToggle: (key, open) => toggled.push([key, open]) }));
  trailHandler(opened, "@click=")!({});
  assert.deepEqual(toggled, [["s:t1", true], ["s:t1", false]], "clicking the open disclosure closes it");
});

test("the chips row opens the opened body, so no click inside it can reach the toggle", () => {
  const items = [call("bash", { id: "b1", args: { command: "gh pr view 580" }, output: "https://github.com/DaniFdz/HUI/pull/580" })];
  const summary = reasoningSummary(items, { streaming: false });
  const closed = renderReasoningSummary(summary, options());
  assert.doesNotMatch(markup(closed).replace(/\s+/gu, " "), /chat-activity-trail__chips|tool-call-chip/u,
    "a closed trail draws no chip row under its summary line");
  // The click handler the trail binds is the disclosure button's own, and the chips row binds none at all.
  const source = renderReasoningSummary(summary, options({ expandedIds: new Set(["s:t1"]) }));
  assert.equal(trailHandler(source, "@click=") !== undefined, true);
  const rendered = markup(source).replace(/\s+/gu, " ");
  const button = rendered.slice(rendered.indexOf("<button"), rendered.indexOf("</button>"));
  assert.doesNotMatch(button, /chat-activity-trail__chips/u, "no chip sits inside the disclosure button");
  assert.match(rendered, /<div class="chat-activity-group__body" id="rs-[a-z0-9]+-body"> <div class="chat-activity-trail__chips" data-testid="activity-trail-chips">/u,
    "the chips row opens the opened body as a plain sibling of the button with no click handler of its own");
  assert.match(rendered, /<div class="chat-activity-trail__chips" data-testid="activity-trail-chips"><a class="tool-call-chip tool-call-chip--pr"/u,
    "a chip's own link keeps its own click");
});

test("Escape closes the focused step body first, else the last open one, and restores its focus", () => {
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  const summary = reasoningSummary([thinking({ id: "th" }), call("read", { id: "r1", args: { path: "a.ts" } })], { streaming: false });
  const toggled: [string, boolean][] = [];
  const focused: string[] = [];
  const focusTarget = (name: string) => ({ focus: () => { focused.push(name); } });
  const root = {
    querySelector: (selector: string) => {
      if (selector === '[data-testid="activity-trail"]') return focusTarget("disclosure");
      if (selector.includes('[data-rs-step-index="0"]')) return focusTarget("step-0");
      if (selector.includes('[data-rs-step-index="1"]')) return focusTarget("step-1");
      return null;
    },
  };
  const press = (expandedIds: string[], activeElement: unknown) => {
    vi.stubGlobal("document", { activeElement });
    let prevented = false;
    let stopped = false;
    const view = renderReasoningSummary(summary, options({
      expandedIds: new Set(expandedIds),
      onToggle: (key, open) => toggled.push([key, open]),
    }));
    trailHandler(view, "@keydown=")!({
      key: "Escape",
      currentTarget: root,
      preventDefault: () => { prevented = true; },
      stopPropagation: () => { stopped = true; },
    });
    return { prevented, stopped };
  };

  // The reader is inside step 1 while step 0 and step 1 are both open: step 1 closes, never step 0 or the fold.
  const insideStepOne = {
    closest: (selector: string) => selector === "[data-rs-step-index]"
      ? { getAttribute: (name: string) => name === "data-rs-step-index" ? "1" : null }
      : null,
  };
  const first = press(["s:t1", "s:t1:step:0", "s:t1:step:1"], insideStepOne);
  assert.equal(first.prevented, true);
  assert.equal(first.stopped, true);
  assert.deepEqual(toggled, [["s:t1:step:1", false]], "Escape closes the step the reader is in");
  assert.deepEqual(focused, ["step-1"], "the closed step's own toggle takes the focus back");

  // With no focused step, the last open step body closes first and its toggle takes the focus.
  toggled.length = 0;
  focused.length = 0;
  press(["s:t1", "s:t1:step:0", "s:t1:step:1"], { closest: () => null });
  assert.deepEqual(toggled, [["s:t1:step:1", false]], "the last open step body closes before the trail");
  assert.deepEqual(focused, ["step-1"]);

  // With only the fold open, Escape closes the fold and puts focus back on its disclosure button.
  toggled.length = 0;
  focused.length = 0;
  press(["s:t1"], { closest: () => null });
  assert.deepEqual(toggled, [["s:t1", false]], "with no step body open, Escape closes the trail");
  assert.deepEqual(focused, ["disclosure"], "the disclosure button takes the focus the closed fold left behind");

  // A closed trail leaves Escape to the page, and another key is never the trail's.
  toggled.length = 0;
  focused.length = 0;
  const closed = press([], { closest: () => null });
  assert.equal(closed.prevented, false, "a closed trail leaves Escape to the page");
  const view = renderReasoningSummary(summary, options({ onToggle: (key, open) => toggled.push([key, open]) }));
  let other = false;
  trailHandler(view, "@keydown=")!({ key: "Enter", currentTarget: root, preventDefault: () => { other = true; }, stopPropagation: () => {} });
  assert.equal(other, false, "only Escape is the trail's own key");
  assert.equal(toggled.length, 0, "neither the closed trail nor another key toggles anything");
});
