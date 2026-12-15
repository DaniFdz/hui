/**
 * What the Reasoning Summary card draws and how its helpers behave: the header mark or live spinner, label, clock and
 * failed badge; the kind status bar with equal segments per kind; the kinds and models with effort, role, details and
 * keyboard movement; the sources stack and capped list; the Steps toggle and list that opens the transcript's own
 * reasoning and tool bodies; hover/focus highlight; and Escape closing the innermost open details.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import { html, nothing } from "lit";
import {
  applyReasoningHighlight,
  clearReasoningHighlight,
  reasoningBarLabel,
  reasoningEscapeTarget,
  reasoningHighlightTarget,
  reasoningMarkPixels,
  reasoningModelKey,
  reasoningMoveIndex,
  reasoningSourcesKey,
  reasoningStepKey,
  reasoningStepsKey,
  renderReasoningSummary,
  type ReasoningSummaryCardOptions,
} from "./reasoning-summary.ts";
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

test("a settled card draws the label, its measured clock, one bar segment per kind and the two-column kinds list", () => {
  const items = [
    thinking({ id: "th", metrics: { durationMs: 2_000 } }),
    call("read", { id: "r1", args: { path: "a.ts" }, metrics: { durationMs: 3_800 } }),
    call("bash", { id: "b1", args: { command: "npm test" }, metrics: { durationMs: 1_200 } }),
    call("read", { id: "r2", args: { path: "b.ts" }, metrics: { durationMs: 400 } }),
  ];
  const html = card(items);
  assert.match(html, /<section class="chat-reasoning-summary" aria-label="Reasoning summary" data-testid="reasoning-summary"/u);
  assert.match(html, /class="chat-reasoning-summary__mark" aria-hidden="true">/u);
  assert.match(html, /class="chat-reasoning-summary__label">Reasoned for<\/span>/u);
  assert.match(html, /class="chat-reasoning-summary__total">7\.4s<\/span>/u);
  assert.equal(html.split('class="chat-reasoning-summary__segment"').length - 1, 3, "one segment per kind, never one per call");
  assert.equal(html.split("data-rs-kind-seg").length - 1, 3);
  assert.match(html, /role="img" aria-label="Reasoning 2\.0s, Reading 4\.2s, Running 1\.2s"/u);
  assert.match(html, /class="chat-reasoning-summary__bar" role="img" aria-label="Reasoning 2\.0s, Reading 4\.2s, Running 1\.2s"/u);
  assert.match(html, /<ul class="chat-reasoning-summary__kinds" aria-label="Time per kind">/u);
  const kinds = [...html.matchAll(/data-rs-highlight="kind" data-rs-id="([a-z]+)" data-kind="([a-z]+)" data-rs-models="([^"]*)"/gu)];
  assert.deepEqual(kinds.map((match) => match[1]), ["reasoning", "read", "run"], "kinds keep first-appearance order");
  assert.match(html, /chat-reasoning-summary__kind-label">Reasoning<\/span> <span class="chat-reasoning-summary__kind-time">2\.0s<\/span>/u);
  assert.match(html, /chat-reasoning-summary__kind-label">Read<\/span> <span class="chat-reasoning-summary__kind-time">4\.2s<\/span>/u);
  assert.match(html, /chat-reasoning-summary__kind-label">Run<\/span> <span class="chat-reasoning-summary__kind-time">1\.2s<\/span>/u);
  assert.doesNotMatch(html, /--rs-grow|segment--rest/u, "the kind bar draws equal status segments, never time-width percentages");
  assert.doesNotMatch(html, /chat-reasoning-summary__step-toggle/u, "the closed card draws no step rows");
  assert.doesNotMatch(html, /chat-reasoning-summary__steps"/u, "and no step scroll region");
  assert.doesNotMatch(html, /chat-reasoning-summary__model-details/u);
});

test("an unmeasured stretch keeps no clock, says Reasoned and draws no invented time", () => {
  const bare = card([thinking({ id: "th" })]);
  assert.match(bare, /class="chat-reasoning-summary__label">Reasoned<\/span>/u);
  assert.doesNotMatch(bare, /chat-reasoning-summary__total/u, "no clock is drawn when nothing measured one");
  assert.match(bare, /role="img" aria-label="Reasoning —"/u);
  assert.match(bare, /class="chat-reasoning-summary__no-sources">No sources<\/span>/u);
  const empty = card([]);
  assert.match(empty, /role="img" aria-label="No steps yet"/u);
  assert.doesNotMatch(empty, /chat-reasoning-summary__kinds/u, "no kinds list without a kind");
  assert.doesNotMatch(empty, /data-testid=activity-trail/u, "no Steps toggle without a step");
  assert.match(empty, /role="status" aria-live="polite">Reasoned, 0 steps<\/span>/u);
  assert.match(card([thinking({ id: "th" })], {}, {}), /role="status" aria-live="polite">Reasoned, 1 step<\/span>/u,
    "a single unmeasured step is announced singular");
  assert.match(card([thinking({ id: "th", metrics: { durationMs: 4_000 } })]), /role="status" aria-live="polite">Reasoned for 4\.0s, 1 step<\/span>/u,
    "a single measured step is announced singular");
  assert.match(card([thinking({ id: "th", metrics: { durationMs: 1_000 } }), call("read", { id: "r1", metrics: { durationMs: 1_000 } })]),
    /role="status" aria-live="polite">Reasoned for 2\.0s, 2 steps<\/span>/u);
});

test("a live card names the running call, shimmers, shows a loading spinner and marks running kinds with equal segments", () => {
  const items = [
    call("read", { id: "r1", args: { path: "a.ts" }, status: "succeeded", metrics: { durationMs: 2_000 } }),
    call("bash", { id: "b1", args: { command: "npm test" }, status: "running", metrics: { timestamp: 6_000 } }),
  ];
  const live = card(items, { currentCall: "Running npm test" }, { streaming: true, now: 10_000 });
  assert.match(live, /class="chat-reasoning-summary__label chat-reasoning-summary__label--live">Running npm test<\/span>/u);
  assert.match(live, /class="chat-reasoning-summary__spinner" aria-hidden="true"><\/span>/u, "the live header shows a loading spinner");
  assert.doesNotMatch(live, /chat-reasoning-summary__mark/u, "the deterministic mark waits for the settled card");
  assert.match(live, /class="chat-reasoning-summary__total">6\.0s<\/span>/u);
  assert.match(live, /data-rs-kind-seg data-kind="run" data-rs-models="" data-running=""><\/span>/u);
  assert.doesNotMatch(live, /data-rs-rest|segment--rest|style="--rs-grow/u, "the live bar has no remainder or swinging widths");
  assert.match(live, /role="status" aria-live="polite"><\/span>/u, "a live card announces nothing");
  const thinkingLive = card([thinking({ id: "th", text: "plan" })], { expandedIds: new Set([reasoningStepsKey("s:t1")]) }, { streaming: true, now: 10_000, turnStartedAt: 9_000 });
  assert.match(thinkingLive, /class="chat-reasoning-summary__step-time chat-reasoning-summary__step-time--live">1\.0s<\/span> <span class="chat-reasoning-summary__step-status chat-reasoning-summary__step-status--running" aria-hidden="true"><\/span>/u, "a running reasoning row carries its own spinner");
  const unnamed = card(items, {}, { streaming: true, now: 10_000 });
  assert.match(unnamed, /chat-reasoning-summary__label--live">Reasoning<\/span>/u, "a live card with no running call keeps the plain label");
  const newestSettled = card([
    call("read", { id: "r1", args: { path: "a.ts" }, status: "succeeded", metrics: { durationMs: 2_000 } }),
  ], {}, { streaming: true, now: 10_000 });
  assert.match(newestSettled, /chat-reasoning-summary__label--live">Reasoning<\/span>/u);
});

test("a failed call or error marks the header with failed or N failed, never only inside the steps", () => {
  const one = card([call("read", { id: "r1", failed: true })]);
  assert.match(one, /class="chat-reasoning-summary__failed"><span class="chat-reasoning-summary__failed-mark" aria-hidden="true">[\s\S]*?<\/span>failed<\/span>/u);
  const two = card([error({ id: "e1" }), call("read", { id: "r2", status: "failed" })]);
  assert.match(two, /<\/span>2 failed<\/span>/u);
});

test("models list each model with its provider mark, effort meter, role word, clock and details on open", () => {
  const items = [
    attributed(thinking({ id: "a", metrics: { durationMs: 1_000, inputTokens: 100, outputTokens: 20, costUsd: 0.01 } }), { model: "anthropic/claude-sonnet", thinkingLevel: "high" }),
    attributed(call("bash", { id: "b", args: { command: "make" }, metrics: { durationMs: 2_000 } }), { model: "anthropic/claude-sonnet", thinkingLevel: "high" }),
  ];
  const summaryOptions = {
    models: [{ provider: "anthropic", id: "claude-sonnet", name: "Claude Sonnet" }],
  };
  const closed = card(items, {}, summaryOptions);
  assert.match(closed, /<ul class="chat-reasoning-summary__models" aria-label="Models">/u);
  assert.match(closed, /class="chat-reasoning-summary__model-name" data-hui-tooltip="Claude Sonnet">Claude Sonnet<\/span>/u,
    "the model name carries HUI's tooltip, never a native title");
  const button = closed.match(/<button type="button" class="chat-reasoning-summary__model"[^>]*>/u)?.[0] ?? "";
  assert.match(button, /data-rs-highlight="model" data-rs-id="anthropic\/claude-sonnet" data-rs-models="anthropic\/claude-sonnet"/u);
  assert.match(button, /aria-label="Claude Sonnet, Running, 3\.0s, High effort"/u);
  assert.match(button, /aria-expanded="false" aria-controls="rs-[a-z0-9]+-model-0"/u);
  assert.match(closed, /provider-brand-icon chat-reasoning-summary__provider-icon/u);
  const effort = closed.slice(closed.indexOf('class="chat-reasoning-summary__effort"'));
  assert.equal(effort.slice(0, effort.indexOf("</span>")).split("<i data-on").length - 1, 3, "high effort lights three of the four bars");
  assert.match(closed, /class="chat-reasoning-summary__role">Running<\/span>/u);
  assert.doesNotMatch(closed, /chat-reasoning-summary__model-details/u, "details wait for the click");

  const open = card(items, { expandedIds: new Set([reasoningModelKey("s:t1", "anthropic/claude-sonnet")]) }, summaryOptions);
  assert.match(open, /<div class="chat-reasoning-summary__model-details" id="rs-[a-z0-9]+-model-0" data-rs-highlight="model" data-rs-id="anthropic\/claude-sonnet">/u,
    "the open details belong to their model so hovering them keeps it lit");
  assert.match(open, /class="chat-reasoning-summary__mini-bar" role="img" aria-label="Claude Sonnet steps"/u);
  assert.match(open, /class="chat-reasoning-summary__mini-segment" data-kind="reasoning" style="--rs-grow:1000"/u);
  assert.match(open, /class="chat-reasoning-summary__mini-segment" data-kind="run" style="--rs-grow:2000"/u);
  assert.match(open, /<p class="chat-reasoning-summary__model-facts"><span>anthropic<\/span><span>2 steps<\/span><span>120 tokens<\/span><span>\$0\.01<\/span><span>High<\/span><\/p>/u);
});

test("a model's cost reads $0.00 for free, three decimals under a cent, and cents after", () => {
  const facts = (costUsd: number) => card(
    [attributed(thinking({ id: "a", metrics: { costUsd } }), { model: "p/m" })],
    { expandedIds: new Set([reasoningModelKey("s:t1", "p/m")]) },
  );
  assert.match(facts(0), /<span>\$0\.00<\/span>/u);
  assert.match(facts(0.003), /<span>\$0\.003<\/span>/u);
  assert.match(facts(0.009), /<span>\$0\.009<\/span>/u);
  assert.match(facts(0.01), /<span>\$0\.01<\/span>/u);
  assert.match(facts(0.09), /<span>\$0\.09<\/span>/u);
});

test("a model without a provider falls back to the model name's first letter", () => {
  const rendered = card([attributed(thinking({ id: "a" }), { model: "bare-model" })]);
  assert.match(rendered, /class="chat-reasoning-summary__provider-fallback" aria-hidden="true">B<\/span>/u);
  assert.match(rendered, /aria-label="bare-model, Reasoning, —"/u);
});

test("sources stack their marks, open a deduplicated capped list and link each kind of reference", () => {
  const items = [
    call("read", { id: "r1", args: { path: "/repo/fixture.txt" }, output: "" }),
    call("bash", { id: "b1", args: { command: "gh pr view 580" }, output: "https://github.com/DaniFdz/HUI/pull/580 session:abc12345" }),
    call("bash", { id: "b2", output: "https://github.com/DaniFdz/HUI/issues/12" }),
  ];
  const closed = card(items, {}, { cwd: "/repo" });
  assert.match(closed, /class="chat-reasoning-summary__sources-toggle" aria-expanded="false" aria-label="4 sources" aria-controls="rs-[a-z0-9]+-sources" data-rs-sources/u);
  assert.match(closed, /class="chat-reasoning-summary__sources-label">4 sources<\/span>/u);
  assert.equal(closed.split('class="chat-reasoning-summary__source-mark"').length - 1, 4, "four stacked marks for four sources");
  assert.doesNotMatch(closed, /<ul class="chat-reasoning-summary__sources"/u);

  const open = card(items, { expandedIds: new Set([reasoningSourcesKey("s:t1")]) }, { cwd: "/repo" });
  assert.match(open, /<ul class="chat-reasoning-summary__sources" id="rs-[a-z0-9]+-sources" aria-label="Sources">/u);
  assert.match(open, /<hui-file-ref class="chat-reasoning-summary__source-link" data-path="\/repo\/fixture\.txt">\/repo\/fixture\.txt<\/hui-file-ref>/u);
  assert.match(open, /<a class="chat-reasoning-summary__source-link" href="https:\/\/github\.com\/DaniFdz\/HUI\/pull\/580" target="_blank" rel="noopener">PR #580<\/a>/u);
  assert.match(open, /<hui-session-ref class="chat-reasoning-summary__source-link" data-query="abc12345"><\/hui-session-ref>/u);
  assert.doesNotMatch(open, /hui-session-ref[^>]*>session:/u, "the session chip writes its own words, never a Lit child expression");
  assert.match(open, /class="chat-reasoning-summary__source-link" href="https:\/\/github\.com\/DaniFdz\/HUI\/issues\/12"[^>]*>Issue #12<\/a>/u);
  for (const detail of ["File", "Pull request", "Session", "Issue"]) {
    assert.match(open, new RegExp(`class="chat-reasoning-summary__source-detail">${detail}<\\/span>`, "u"), detail);
  }

  const many = Array.from({ length: 30 }, (_, index) =>
    call("read", { id: `r${index}`, args: { path: `/repo/file-${index}.ts` }, output: "" }));
  const capped = card(many, { expandedIds: new Set([reasoningSourcesKey("s:t1")]) }, { cwd: "/repo" });
  assert.equal(capped.split('class="chat-reasoning-summary__source"').length - 1, 24, "the opened list caps at 24 sources");
  assert.match(capped, /class="chat-reasoning-summary__source-more">\+6 more<\/li>/u);
});

test("the Steps toggle opens one capped scroll region of rows in transcript order with the labels e2e reads", () => {
  const items = [
    thinking({ id: "th", text: "\n  Inspecting the fixture.  \nsecond line" }),
    call("read", { id: "t1", args: { path: "/repo/fixture.txt" }, output: "a\n", status: "succeeded", metrics: { durationMs: 12_000 } }),
    call("bash", { id: "t2", args: { command: "cursor-fixture" }, output: "https://github.com/DaniFdz/HUI/pull/580 session:abc12345", status: "succeeded", metrics: { durationMs: 1_000 } }),
    call("x1", { id: "x1", name: "x1", status: "failed" }),
    call("bash", { id: "t3", args: { command: "echo later" }, status: "running", metrics: { durationMs: 0 } }),
    error({ id: "e1", text: "boom\nmore" }),
  ];
  const closed = card(items);
  assert.match(closed, /class="chat-reasoning-summary__steps-toggle" aria-label="Steps" aria-expanded="false" aria-controls="rs-[a-z0-9]+-steps" data-testid="activity-trail"/u);
  assert.doesNotMatch(closed, /chat-reasoning-summary__steps-toggle[^>]*data-hui-tooltip/u, "the Steps toggle's own accessible name and Escape contract stand without a tooltip");
  assert.doesNotMatch(closed, /chat-reasoning-summary__steps-toggle[^>]*title=/u, "and no native title either");
  assert.doesNotMatch(closed, /chat-reasoning-summary__step-toggle/u, "a closed card draws no step rows");
  assert.doesNotMatch(closed, /chat-reasoning-summary__steps"/u, "no scroll region is drawn while closed");

  const open = card(items, { expandedIds: new Set([reasoningStepsKey("s:t1")]) });
  assert.match(open, /<div class="chat-reasoning-summary__steps" id="rs-[a-z0-9]+-steps" role="group" aria-label="Steps" tabindex="0"/u);
  assert.match(open, /<ol aria-label="Steps">/u);
  const labels = [...open.matchAll(/class="chat-reasoning-summary__step-label">([^<]*)</gu)].map((match) => match[1]);
  assert.deepEqual(labels, [
    "Inspecting the fixture.", "Read fixture.txt", "Ran cursor-fixture", "Used x1", "Running echo later", "boom",
  ]);
  assert.match(open, /class="chat-reasoning-summary__step-time">12s<\/span>/u);
  const openLive = card(items, { expandedIds: new Set([reasoningStepsKey("s:t1")]) }, { streaming: true, now: 10_000 });
  assert.match(openLive, /class="chat-reasoning-summary__step-time chat-reasoning-summary__step-time--live">0\.0s<\/span>/u, "a running step carries its live clock class");
  assert.match(open, /aria-expanded="false" aria-controls="rs-[a-z0-9]+-step-0"/u, "every row waits for its own open");
  assert.doesNotMatch(open, /chat-reasoning-summary__step-body/u);
  assert.doesNotMatch(open, /class="chat-activity-message"/u, "reasoning body waits for its row");
  assert.doesNotMatch(open, /chat-run-error/u, "the error body waits for its row");
  assert.doesNotMatch(open, /chat-tool-msg-body/u, "a call's own card waits for its row");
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
  const open = card(items, { expandedIds: new Set([reasoningStepsKey("s:t1")]) });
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
    reasoningStepsKey("s:t1"),
    reasoningStepKey("s:t1", 0),
    reasoningStepKey("s:t1", 1),
    reasoningStepKey("s:t1", 2),
  ]);
  const open = markup(renderReasoningSummary(
    reasoningSummary(items, { streaming: false }),
    options({ expandedIds, renderMetrics: (item: TrailItem) => html`<span class="metrics-for-${item.id}"></span>` }),
  )).replace(/\s+/gu, " ");
  assert.match(open, /<div class="chat-reasoning-summary__step-body" id="rs-[a-z0-9]+-step-0"><div class="chat-activity-message"><p><strong>Inspecting<\/strong> the fixture\.<\/p>\s*<\/div><span class="metrics-for-th"><\/span><\/div>/u);
  assert.match(open, /<p class="chat-run-error" role="alert">it broke<\/p>/u);
  assert.match(open, /<div class="chat-tool-msg-body" data-testid="tool-call-body">/u);
  assert.doesNotMatch(open, /metrics-for-b1/u, "a tool row draws no measured metrics under its body");
  assert.match(open, /aria-expanded="true" aria-controls="rs-[a-z0-9]+-step-0"/u);

  const withModel = card([attributed(thinking({ id: "th", text: "plan" }), { model: "anthropic/claude-sonnet" })], {
    expandedIds: new Set([reasoningStepsKey("s:t1")]),
  }, { models: [{ provider: "anthropic", id: "claude-sonnet", name: "Claude Sonnet" }] });
  assert.match(withModel, /class="chat-reasoning-summary__step-model" data-hui-tooltip="Claude Sonnet" aria-hidden="true"><span class="provider-brand-icon chat-reasoning-summary__step-model-icon"/u);
});

test("a step's icon keeps the reader's custom mark or icon file, and falls back to the kind glyph", () => {
  const item = call("bash", { id: "b1", args: { command: "fixture_echo hi" }, status: "succeeded" });
  const withIcon = card([item], {
    expandedIds: new Set([reasoningStepsKey("s:t1")]),
    icons: { fixture_echo: "my-icon.png" },
  });
  assert.match(withIcon, /<img class="chat-reasoning-summary__step-icon-img" data-testid="tool-icon" src="\/__hui\/tool-icons\/my-icon\.png" alt="">/u);
  const withEmoji = card([item], {
    expandedIds: new Set([reasoningStepsKey("s:t1")]),
    marks: { fixture_echo: "🧪" },
  });
  assert.match(withEmoji, /<span class="chat-reasoning-summary__step-emoji">🧪<\/span>/u);
  const withBinaryMark = card([call("bash", { id: "b1", args: { command: "npm test" }, status: "succeeded" })], {
    expandedIds: new Set([reasoningStepsKey("s:t1")]),
    marks: { npm: "📦" },
  });
  assert.match(withBinaryMark, /<span class="chat-reasoning-summary__step-emoji">📦<\/span>/u, "a command's mark is keyed by its CLI binary");
  const readAlias = card([call("read_file", { id: "rf1", status: "succeeded" })], {
    expandedIds: new Set([reasoningStepsKey("s:t1")]),
  });
  assert.match(readAlias, /<span class="chat-reasoning-summary__step-emoji">📄<\/span>/u, "read_file falls back to the read kind's mark");
  const editAlias = card([call("edit_file", { id: "ef1", status: "succeeded" })], {
    expandedIds: new Set([reasoningStepsKey("s:t1")]),
  });
  assert.match(editAlias, /<span class="chat-reasoning-summary__step-emoji">✏️<\/span>/u, "edit_file falls back to the edit kind's mark");
});

test("the header mark is deterministic, never blank and never solid, and differs across rows", () => {
  const first = reasoningMarkPixels("s:t1");
  assert.equal(first.length, 9);
  assert.deepEqual(reasoningMarkPixels("s:t1"), first, "the same row draws the same mark every render");
  assert.ok(first.some((on) => on) && !first.every((on) => on), "the mark has both lit and unlit pixels");
  for (const seed of ["a", "b", "s:t2", "session:row", ""]) {
    const pixels = reasoningMarkPixels(seed);
    assert.ok(pixels.some((on) => on) && !pixels.every((on) => on), seed);
  }
  const patterns = new Set(["s:a", "s:b", "s:c", "s:d"].map((seed) => reasoningMarkPixels(seed).map(Number).join("")));
  assert.ok(patterns.size > 1, "different rows draw different marks");
});

test("the bar label names each kind's role and time, in first-appearance order and capped at nine", () => {
  assert.equal(reasoningBarLabel([]), "No steps yet");
  assert.equal(reasoningBarLabel([{ kind: "read", ms: 3_800 }, { kind: "run", ms: 1_200 }]), "Reading 3.8s, Running 1.2s");
  assert.equal(reasoningBarLabel([{ kind: "edit" }]), "Editing —");
  const ten = ["reasoning", "read", "edit", "write", "search", "run", "fetch", "browser", "other", "error"] as const;
  assert.equal(reasoningBarLabel(ten.map((kind) => ({ kind, ms: 1_000 }))).split(", ").length, 9);
});

test("arrow keys and Home/End move focus inside the kinds' two columns and the models' one", () => {
  assert.equal(reasoningMoveIndex(0, "ArrowDown", 5, 2), 2, "two columns: down moves two rows of buttons");
  assert.equal(reasoningMoveIndex(2, "ArrowUp", 5, 2), 0);
  assert.equal(reasoningMoveIndex(0, "ArrowRight", 5, 2), 1);
  assert.equal(reasoningMoveIndex(1, "ArrowLeft", 5, 2), 0);
  assert.equal(reasoningMoveIndex(0, "Home", 5, 2), 0);
  assert.equal(reasoningMoveIndex(2, "End", 5, 2), 4);
  assert.equal(reasoningMoveIndex(4, "ArrowDown", 5, 2), undefined, "past the last button focus stays");
  assert.equal(reasoningMoveIndex(0, "ArrowUp", 5, 2), undefined);
  assert.equal(reasoningMoveIndex(4, "ArrowRight", 5, 2), undefined);
  assert.equal(reasoningMoveIndex(0, "ArrowLeft", 5, 2), undefined);
  assert.equal(reasoningMoveIndex(1, "ArrowDown", 3, 1), 2, "models stack in one column");
  assert.equal(reasoningMoveIndex(0, "Enter", 3, 1), undefined, "other keys move nothing");
  assert.equal(reasoningMoveIndex(0, "End", 0, 1), undefined);
});

test("Escape targets one open model's details first, then a step body, then sources, then steps", () => {
  const summary = reasoningSummary([
    attributed(thinking({ id: "a" }), { model: "p/one" }),
    attributed(thinking({ id: "b" }), { model: "p/two" }),
  ], { streaming: false });
  const expansionId = "s:t1";
  const modelOne = reasoningModelKey(expansionId, "p/one");
  const modelTwo = reasoningModelKey(expansionId, "p/two");
  const stepOne = reasoningStepKey(expansionId, 1);
  const sources = reasoningSourcesKey(expansionId);
  const steps = reasoningStepsKey(expansionId);
  assert.equal(reasoningEscapeTarget(summary, expansionId, new Set()), undefined);
  assert.equal(reasoningEscapeTarget(summary, expansionId, new Set([modelOne, modelTwo])), modelOne);
  assert.equal(reasoningEscapeTarget(summary, expansionId, new Set([stepOne, sources, steps])), stepOne);
  assert.equal(reasoningEscapeTarget(summary, expansionId, new Set([sources, steps])), sources);
  assert.equal(reasoningEscapeTarget(summary, expansionId, new Set([steps])), steps);
});

/** The one shape the highlight helpers read: attributes only, so the browser's Element is not needed to test them. */
function fakeElement(attributes: Record<string, string>): Element {
  const map = new Map(Object.entries(attributes));
  const element = {
    getAttribute: (name: string) => map.get(name) ?? null,
    setAttribute: (name: string, value: string) => { map.set(name, value); },
    removeAttribute: (name: string) => { map.delete(name); },
    hasAttribute: (name: string) => map.has(name),
    closest: (selector: string) => selector === "[data-rs-highlight]" && map.has("data-rs-highlight") ? element : null,
  };
  return element as unknown as Element;
}

function fakeRoot(elements: readonly Element[]): Element {
  const matches = (element: Element, token: string): boolean => {
    if (token === "[data-dim]") return element.hasAttribute("data-dim");
    if (token === "[data-rs-kind-seg]") return element.hasAttribute("data-rs-kind-seg");
    if (token === "[data-rs-highlight]") return element.hasAttribute("data-rs-highlight");
    const group = /^(?:button)?\[data-rs-highlight="(kind|model)"\]$/u.exec(token);
    return group ? element.getAttribute("data-rs-highlight") === group[1] : false;
  };
  return {
    querySelectorAll: (selector: string) => {
      const tokens = selector.split(",").map((part) => part.trim());
      return elements.filter((element) => tokens.some((token) => matches(element, token)));
    },
    contains: (element: Element) => elements.includes(element),
  } as unknown as Element;
}

test("highlighting a kind lights its bar segment, its button and the models it touched, and dims the rest", () => {
  const segmentRead = fakeElement({ "data-rs-kind-seg": "", "data-kind": "read", "data-rs-models": "p/one" });
  const segmentRun = fakeElement({ "data-rs-kind-seg": "", "data-kind": "run", "data-rs-models": "p/two" });
  const kindRead = fakeElement({ "data-rs-highlight": "kind", "data-rs-id": "read", "data-kind": "read", "data-rs-models": "p/one" });
  const kindRun = fakeElement({ "data-rs-highlight": "kind", "data-rs-id": "run", "data-kind": "run", "data-rs-models": "p/two" });
  const modelOne = fakeElement({ "data-rs-highlight": "model", "data-rs-id": "p/one", "data-rs-models": "p/one" });
  const modelTwo = fakeElement({ "data-rs-highlight": "model", "data-rs-id": "p/two", "data-rs-models": "p/two" });
  const detailsTwo = fakeElement({ "data-rs-highlight": "model", "data-rs-id": "p/two" });
  const root = fakeRoot([segmentRead, segmentRun, kindRead, kindRun, modelOne, modelTwo, detailsTwo]);

  applyReasoningHighlight(root, "kind", "read");
  assert.equal(segmentRead.hasAttribute("data-dim"), false);
  assert.equal(kindRead.hasAttribute("data-dim"), false);
  assert.equal(modelOne.hasAttribute("data-dim"), false, "a model the kind touched stays lit");
  assert.equal(segmentRun.hasAttribute("data-dim"), true);
  assert.equal(kindRun.hasAttribute("data-dim"), true);
  assert.equal(modelTwo.hasAttribute("data-dim"), true);

  applyReasoningHighlight(root, "model", "p/two");
  assert.equal(segmentRun.hasAttribute("data-dim"), false);
  assert.equal(kindRun.hasAttribute("data-dim"), false, "a kind whose models include the highlighted model stays lit");
  assert.equal(modelTwo.hasAttribute("data-dim"), false);
  assert.equal(detailsTwo.hasAttribute("data-dim"), false, "a highlighted model's open details stay lit too");
  assert.equal(segmentRead.hasAttribute("data-dim"), true);
  assert.equal(kindRead.hasAttribute("data-dim"), true);
  assert.equal(modelOne.hasAttribute("data-dim"), true);

  applyReasoningHighlight(root, "kind", "read");
  assert.equal(detailsTwo.hasAttribute("data-dim"), true, "a model the highlighted kind did not touch dims its details");

  clearReasoningHighlight(root);
  for (const element of [segmentRead, segmentRun, kindRead, kindRun, modelOne, modelTwo, detailsTwo]) {
    assert.equal(element.hasAttribute("data-dim"), false, "leaving clears every dim");
  }
});

test("a pointer over non-token chrome falls back to the card's focused kind or model and ignores tokens outside it", () => {
  const kindRead = fakeElement({ "data-rs-highlight": "kind", "data-rs-id": "read", "data-kind": "read", "data-rs-models": "p/one" });
  const kindRun = fakeElement({ "data-rs-highlight": "kind", "data-rs-id": "run", "data-kind": "run", "data-rs-models": "p/two" });
  const root = fakeRoot([kindRead, kindRun]);
  const nonToken = { closest: () => null };
  assert.deepEqual(reasoningHighlightTarget(root, nonToken, kindRead), { group: "kind", id: "read" });
  assert.equal(reasoningHighlightTarget(root, nonToken, undefined), undefined);
  assert.deepEqual(reasoningHighlightTarget(root, { closest: () => kindRun }, kindRead), { group: "kind", id: "run" },
    "the event's own token wins over focus");
  const outside = fakeElement({ "data-rs-highlight": "kind", "data-rs-id": "run" });
  assert.deepEqual(reasoningHighlightTarget(root, { closest: () => outside }, kindRead), { group: "kind", id: "read" },
    "a token outside the card is ignored and focus keeps the highlight");
});
