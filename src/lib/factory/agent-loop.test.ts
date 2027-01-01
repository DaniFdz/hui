/** Tests for the Task View's Agent Loop pure model: step ordering, loop-back arcs and iteration counting,
 * short token/duration formatting, step-linked artifact tiles, the horizontal strip's geometry and reveal scroll,
 * and the stage a lane the gateway reports as not working is drawn at rest — either waiting on a running watcher it
 * names, or with nothing running behind it. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { FactoryArtifact, FactoryDecision, FactoryLane } from "../../api/schema/factory.ts";
import {
  AGENT_LOOP_STEP_GAP_PX,
  AGENT_LOOP_STEP_WIDTH_PX,
  activityAgeLabel,
  agentLoopRevealScrollLeft,
  agentLoopStepLeft,
  agentLoopStripWidth,
  buildAgentLoop,
  formatLoopDuration,
  formatProcessedTokens,
  formatShortTokens,
  laneInactivityLabel,
  tokenBreakdownRows,
} from "./agent-loop.ts";

const NOW = Date.UTC(2026, 11, 17, 10, 30, 0);
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function makeLane(): FactoryLane {
  return {
    id: "lane-1",
    title: "Add coupon checkout",
    prompt: "Add coupon checkout",
    group: "shop",
    repoDir: "/shop",
    cwd: "/shop",
    pipeline: {
      name: "dev-loop",
      worktree: true,
      stages: [
        { id: "plan", skill: "factory-plan", route: "planner", maxRetries: 1 },
        { id: "implement", skill: "factory-implement", route: "worker", maxRetries: 3 },
        { id: "verify", skill: "factory-verify", route: "verifier", loopTo: "implement", maxRetries: 3 },
        { id: "review", skill: "factory-review", route: "reviewer", loopTo: "implement", maxRetries: 2 },
      ],
    },
    status: "running",
    currentStageId: "review",
    stageRuns: [
      { id: "r1", laneId: "lane-1", stageId: "plan", skill: "factory-plan", role: "Planner", attempt: 1, status: "passed", startedAt: ago(20), endedAt: ago(19), durationMs: 60_000, tokens: 15_400, summary: "Split into 4 changes" },
      { id: "r2", laneId: "lane-1", stageId: "implement", skill: "factory-implement", role: "Worker", attempt: 1, status: "passed", startedAt: ago(19), endedAt: ago(12), durationMs: 420_000, tokens: 130_000, summary: "Implemented coupon logic" },
      { id: "r3", laneId: "lane-1", stageId: "verify", skill: "factory-verify", role: "Verifier", attempt: 1, status: "passed", startedAt: ago(12), endedAt: ago(6), durationMs: 360_000, tokens: 68_000, summary: "6 of 6 checks passed" },
      { id: "r4", laneId: "lane-1", stageId: "review", skill: "factory-review", role: "Reviewer", attempt: 1, status: "running", startedAt: ago(3), tokens: 24_000 },
    ],
    loopEvents: [
      { id: "e1", laneId: "lane-1", fromStageId: "verify", toStageId: "implement", reason: "Pay button overlaps footer at 375px", attempt: 2, createdAt: ago(11) },
      { id: "e2", laneId: "lane-1", fromStageId: "verify", toStageId: "implement", reason: "Total off by one cent", attempt: 3, createdAt: ago(9) },
    ],
    loopCounts: { "verify->implement": 2 },
    verdicts: [],
    stageVisits: { plan: 1, implement: 3, verify: 3, review: 1 },
    stageTimeMs: { plan: 60_000, implement: 420_000, verify: 360_000 },
    transitions: [
      { id: "t1", from: "plan", to: "implement", label: "advance", count: 1 },
      { id: "t2", from: "verify", to: "implement", label: "loop-back", count: 2, lastDetail: "Total off by one cent" },
    ],
    worktree: { path: "/wt", branch: "feat/coupons", repository: "/shop" },
    createdAt: ago(20),
    updatedAt: ago(1),
  };
}

test("buildAgentLoop computes steps, counted loop-back arcs with reasons, iteration, tokens and step-linked artifacts", () => {
  const artifacts: FactoryArtifact[] = [
    { id: "a1", laneId: "lane-1", stageId: "verify", kind: "screenshot", label: "Checkout · 375px", href: "/__hui/media/m1/shot.png", createdAt: ago(8) },
    { id: "a2", laneId: "lane-1", stageId: "implement", kind: "test-report", label: "Build passed", content: "✓ built in 3.8s", createdAt: ago(12) },
  ];
  const model = buildAgentLoop(makeLane(), [], artifacts, NOW);

  assert.equal(model.iteration, 3, "1 base + 2 loop-backs = iteration 3");
  assert.equal(model.statusLabel, "Running · Review");
  assert.equal(model.totalTokens, 237_400);
  assert.deepEqual(model.steps.map((s) => s.status), ["done", "done", "done", "running"]);
  assert.equal(model.loops.length, 1);
  assert.equal(model.loops[0]?.count, 2);
  assert.equal(model.loops[0]?.reasons.length, 2);
  assert.equal(model.artifacts.length, 2);
  assert.equal(model.artifacts[1]?.status, "pass");
});

test("a step whose attempt reported no context draws no % ctx and invents no split", () => {
  // The fixture runs carry their token spend only: no context was ever reported for them.
  const model = buildAgentLoop(makeLane(), [], [], NOW);
  for (const step of model.steps) {
    assert.equal(step.contextUsed, undefined, `${step.id} reported no used tokens`);
    assert.equal(step.contextWindow, undefined, `${step.id} gets no default window`);
    assert.equal(step.contextPercent, undefined, `${step.id} draws no % ctx`);
    assert.deepEqual(step.contextParts, [], `${step.id} invents no split`);
  }
  // The card's token figure is still what the attempt spent, never read as a context occupancy.
  assert.equal(model.steps.find((step) => step.id === "implement")?.tokens, 130_000);
  assert.equal(model.steps.find((step) => step.id === "review")?.status, "running");
});

test("a step whose attempt reported its context keeps its own window, percent and parts", () => {
  const lane = makeLane();
  lane.stageRuns = lane.stageRuns.map((run) => run.stageId !== "verify" ? run : {
    ...run,
    contextUsed: 43_000,
    contextWindow: 200_000,
    contextParts: [
      { id: "system", label: "System prompt", tokens: 4_000 },
      { id: "tools", label: "Tool definitions", tokens: 9_000 },
      { id: "toolResults", label: "Tool outputs", tokens: 12_000 },
      { id: "conversation", label: "Conversation", tokens: 18_000 },
    ],
  });
  const model = buildAgentLoop(lane, [], [], NOW);
  const verify = model.steps.find((step) => step.id === "verify")!;
  assert.equal(verify.contextUsed, 43_000);
  assert.equal(verify.contextWindow, 200_000);
  assert.equal(verify.contextPercent, 22, "the rounded share of its own window, not of the 68,000 tokens it spent");
  assert.equal(verify.tokens, 68_000, "the card's token figure stays the attempt's spend");
  assert.deepEqual(verify.contextParts, [
    { id: "system", label: "System prompt", tokens: 4_000, tone: "system" },
    { id: "tools", label: "Tool definitions", tokens: 9_000, tone: "tools" },
    { id: "toolResults", label: "Tool outputs", tokens: 12_000, tone: "toolResults" },
    { id: "conversation", label: "Conversation", tokens: 18_000, tone: "conversation" },
  ], "every reported row keeps its label, its count and the tone of the kind its runtime named");
  // A step that reported no context stays without one in the same lane.
  const implement = model.steps.find((step) => step.id === "implement")!;
  assert.equal(implement.contextPercent, undefined);
  assert.equal(implement.contextWindow, undefined);
});

test("a reported context without a usable window draws no percent, and its parts are never drawn without one", () => {
  const lane = makeLane();
  lane.stageRuns = lane.stageRuns.map((run) => run.stageId !== "review" ? run : {
    ...run,
    contextUsed: 12_000,
    contextWindow: 0,
    contextParts: [{ id: "system", label: "System prompt", tokens: 3_000 }],
  });
  const review = buildAgentLoop(lane, [], [], NOW).steps.find((step) => step.id === "review")!;
  assert.equal(review.contextUsed, undefined, "no percent is derived from a window that is not positive");
  assert.equal(review.contextWindow, undefined);
  assert.equal(review.contextPercent, undefined);
  assert.deepEqual(review.contextParts, [], "no rows for a popover the card cannot open");
});

test("a stage and the lane carry their processed-token split, labelled and rowed the way Usage counts it", () => {
  const lane = makeLane();
  lane.stageRuns = lane.stageRuns.map((run) => run.stageId !== "implement" ? run : {
    ...run,
    inputTokens: 5_000,
    outputTokens: 2_500,
    cacheReadTokens: 92_000,
    cacheWriteTokens: 1_500,
  });
  lane.totalTokens = 225_000;
  lane.totalInputTokens = 13_500;
  lane.totalOutputTokens = 7_500;
  lane.totalCacheReadTokens = 200_500;
  lane.totalCacheWriteTokens = 3_500;
  const model = buildAgentLoop(lane, [], [], NOW);
  const implement = model.steps.find((step) => step.id === "implement")!;
  assert.deepEqual(implement.tokenBreakdown, {
    total: 101_000,
    inputTokens: 5_000,
    outputTokens: 2_500,
    cacheReadTokens: 92_000,
    cacheWriteTokens: 1_500,
    cachedPercent: 91,
  });
  assert.equal(formatProcessedTokens(implement.tokenBreakdown), "101K processed · 91% cached");
  assert.deepEqual(tokenBreakdownRows(implement.tokenBreakdown!), [
    { label: "Fresh input", value: "5K" },
    { label: "Cache read", value: "92K" },
    { label: "Output", value: "2.5K" },
    { label: "Cache write", value: "1.5K" },
  ]);
  assert.deepEqual(model.totalTokenBreakdown, {
    total: 225_000,
    inputTokens: 13_500,
    outputTokens: 7_500,
    cacheReadTokens: 200_500,
    cacheWriteTokens: 3_500,
    cachedPercent: 89,
  });
  assert.equal(formatProcessedTokens(model.totalTokenBreakdown), "225K processed · 89% cached");
  assert.deepEqual(tokenBreakdownRows({
    total: 100, inputTokens: 20, outputTokens: 10, cacheReadTokens: 70, cacheWriteTokens: 0, cachedPercent: 70,
  }), [
    { label: "Fresh input", value: "20" },
    { label: "Cache read", value: "70" },
    { label: "Output", value: "10" },
  ], "cache writes draw a row only when there were any");
  assert.equal(formatProcessedTokens({
    total: 100, inputTokens: 100, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cachedPercent: undefined,
  }), "100 processed", "a history that never read from cache claims no cached share");

  // A lane or stage that recorded no split stays without one instead of drawing zeros.
  const plain = buildAgentLoop(makeLane(), [], [], NOW);
  assert.equal(plain.steps.find((step) => step.id === "implement")?.tokenBreakdown, undefined);
  assert.equal(plain.totalTokenBreakdown, undefined);
  assert.equal(formatProcessedTokens(undefined), "");
});

test("a stage's self-retry is drawn as a retried arc back to itself with its loop budget", () => {
  const lane = makeLane();
  lane.pipeline = {
    ...lane.pipeline,
    stages: lane.pipeline.stages.map((stage) => stage.id === "implement" ? { ...stage, loopTo: "implement" } : stage),
  };
  lane.status = "running";
  lane.currentStageId = "implement";
  lane.stageRuns = [
    ...lane.stageRuns.filter((run) => run.stageId !== "implement"),
    { id: "r2a", laneId: "lane-1", stageId: "implement", skill: "factory-implement", role: "Worker", attempt: 1, status: "failed", startedAt: ago(19), endedAt: ago(14), durationMs: 300_000, summary: "Tests red" },
    { id: "r2b", laneId: "lane-1", stageId: "implement", skill: "factory-implement", role: "Worker", attempt: 2, status: "running", startedAt: ago(3) },
  ];
  lane.loopEvents = [
    { id: "e-self", laneId: "lane-1", fromStageId: "implement", toStageId: "implement", reason: "Tests failed after the refactor", attempt: 2, createdAt: ago(14) },
  ];
  lane.loopCounts = { "implement->implement": 1 };
  lane.transitions = [
    { id: "t-plan-impl", from: "plan", to: "implement", label: "advance", count: 1 },
    { id: "t-self", from: "implement", to: "implement", label: "retry", count: 1, lastDetail: "Tests failed after the refactor", lastAt: ago(14) },
  ];

  const model = buildAgentLoop(lane, [], [], NOW);
  const self = model.loops.find((loop) => loop.from === "implement" && loop.to === "implement");
  assert.ok(self);
  assert.equal(self.kind, "retry");
  assert.equal(self.label, "retried");
  assert.equal(self.fromIndex, self.toIndex);
  assert.equal(self.planned, true);
  assert.equal(self.count, 1);
  assert.equal(self.maxRetries, 3);
  assert.equal(self.lastDetail, "Tests failed after the refactor");
  assert.deepEqual(self.reasons, ["Tests failed after the refactor"]);
  const step = model.steps.find((each) => each.id === "implement")!;
  assert.deepEqual(step.loopTo, { to: "implement", toLabel: "Impl", used: 1, max: 3 });
  assert.equal(self.fromLabel, "Impl");
  assert.equal(self.toLabel, "Impl");
  assert.equal(model.edges.some((each) => each.id === "t-self"), false, "self-retries live in the loop arcs, not the forward hand-offs");
});

test("artifact tile badges read a verdict from the label or the log, never a keyword in prose", () => {
  const observedLog = [
    "## Verify report",
    "",
    "- npm test: Tests 9 passed (9), exit 0",
    "- typecheck: 0 errors reported by tsc --noEmit",
    "- Type probe: tsc --noEmit --strict on a consumer.ts consumed all three @ts-expect-error directives, exit 0",
  ].join("\n");
  const artifacts: FactoryArtifact[] = [
    {
      id: "pass-log",
      laneId: "lane-1",
      stageId: "verify",
      kind: "test-report",
      label: "verify/1 log: npm test 26 passed, typecheck 0, independent compiled-consumer probe 7 groups PASS",
      content: observedLog,
      createdAt: ago(6),
    },
    {
      id: "pass-prose",
      laneId: "lane-1",
      stageId: "verify",
      kind: "note",
      label: "Verifier note",
      content: "The error message quoted in a note is TypeError from errors.ts; error_message stays as it is, no failed tests and 0 failed. The reviewer wrote \"the stage failed last attempt\" in a note.",
      createdAt: ago(6),
    },
    {
      id: "pass-prose-quiet",
      laneId: "lane-1",
      stageId: "review",
      kind: "note",
      label: "Reviewer note",
      content: "No blocking findings in the diff. The run did not fail, and the reviewer wrote \"the stage failed last attempt\" once.",
      createdAt: ago(6),
    },
    {
      id: "pass-tap-ok",
      laneId: "lane-1",
      stageId: "verify",
      kind: "test-report",
      label: "verify/5 log",
      content: "ok 1 - verify step",
      createdAt: ago(6),
    },
    {
      id: "fail-log",
      laneId: "lane-1",
      stageId: "verify",
      kind: "test-report",
      label: "verify/2 log",
      content: ["## Verify report", "", "FAIL  src/x.test.ts", " Test Files  1 failed (1)", "      Tests  1 failed (1)", "  1 failing"].join("\n"),
      createdAt: ago(6),
    },
    {
      id: "fail-summary",
      laneId: "lane-1",
      stageId: "verify",
      kind: "test-report",
      label: "Verify summary",
      content: "Summary: 3 errors, 1 failed | 2 passed",
      createdAt: ago(6),
    },
    { id: "fail-stage", laneId: "lane-1", stageId: "verify", kind: "note", label: "Stage failed", createdAt: ago(6) },
    { id: "fail-blocked-subject", laneId: "lane-1", stageId: "verify", kind: "note", label: 'stage "verify" blocked', createdAt: ago(6) },
    { id: "fail-blocked-line", laneId: "lane-1", stageId: "verify", kind: "note", label: "Review note", content: "Blocked: the worktree holds uncommitted work", createdAt: ago(6) },
    { id: "fail-exit", laneId: "lane-1", stageId: "verify", kind: "test-report", label: "verify/3 log", content: "npm test ran to the end, exit code 1", createdAt: ago(6) },
    { id: "fail-verify-verb", laneId: "lane-1", stageId: "verify", kind: "note", label: "verify failed", createdAt: ago(6) },
    { id: "fail-status-marker", laneId: "lane-1", stageId: "verify", kind: "note", label: "Verify summary", content: '{"status": "failed", "tests": 26}', createdAt: ago(6) },
    { id: "fail-stage-period", laneId: "lane-1", stageId: "verify", kind: "note", label: "Stage failed.", createdAt: ago(6) },
    { id: "fail-verify-period", laneId: "lane-1", stageId: "verify", kind: "note", label: "verify failed.", createdAt: ago(6) },
    { id: "fail-verify-step-period", laneId: "lane-1", stageId: "verify", kind: "note", label: "The verify step failed.", createdAt: ago(6) },
    { id: "fail-errors-period", laneId: "lane-1", stageId: "verify", kind: "test-report", label: "Verify summary", content: "3 errors.", createdAt: ago(6) },
    { id: "fail-blocked-period", laneId: "lane-1", stageId: "verify", kind: "note", label: "Review note", content: "Blocked.", createdAt: ago(6) },
    { id: "fail-lane-blocked-period", laneId: "lane-1", stageId: "verify", kind: "note", label: "Review note", content: "The lane is blocked.", createdAt: ago(6) },
    { id: "fail-npm-err", laneId: "lane-1", stageId: "verify", kind: "test-report", label: "verify/4 log", content: "npm ERR! Test failed. See above.", createdAt: ago(6) },
    { id: "fail-tap-not-ok", laneId: "lane-1", stageId: "verify", kind: "test-report", label: "verify/6 log", content: "not ok 1 - verify step", createdAt: ago(6) },
    { id: "fail-apostrophe", laneId: "lane-1", stageId: "verify", kind: "note", label: "Verifier note", content: "It's broken: 3 errors remain, per the author's report", createdAt: ago(6) },
    { id: "fail-tsc-diagnostic", laneId: "lane-1", stageId: "verify", kind: "test-report", label: "verify/7 log", content: "src/x.ts(3,7): error TS2322: Type 'number' is not assignable to type 'string'.", createdAt: ago(6) },
    { id: "fail-exit-status", laneId: "lane-1", stageId: "verify", kind: "test-report", label: "verify/8 log", content: "npm test ran to the end, exit status 1", createdAt: ago(6) },
    { id: "fail-subject-colon", laneId: "lane-1", stageId: "verify", kind: "note", label: "Verify: failed", createdAt: ago(6) },
    { id: "fail-subject-colon-shout", laneId: "lane-1", stageId: "verify", kind: "note", label: "Verify: FAIL", createdAt: ago(6) },
    { id: "fail-subject-dash", laneId: "lane-1", stageId: "verify", kind: "note", label: "Verify - failed", createdAt: ago(6) },
    { id: "fail-emphasis-bold", laneId: "lane-1", stageId: "verify", kind: "note", label: "Review note", content: "**Failed**", createdAt: ago(6) },
    { id: "fail-emphasis-bullet", laneId: "lane-1", stageId: "verify", kind: "note", label: "Review note", content: "- **Blocked**: no browser", createdAt: ago(6) },
    { id: "fail-emphasis-italic", laneId: "lane-1", stageId: "verify", kind: "note", label: "Review note", content: "*error*: timeout", createdAt: ago(6) },
    { id: "pass-label", laneId: "lane-1", stageId: "implement", kind: "test-report", label: "Build passed", content: "built in 3.8s", createdAt: ago(6) },
    { id: "pass-pr", laneId: "lane-1", stageId: "pr", kind: "pr", label: "Pull request", href: "https://github.com/owner/repo/pull/42", createdAt: ago(6) },
    { id: "info-shot", laneId: "lane-1", stageId: "verify", kind: "screenshot", label: "Inbox after merge", href: "/__hui/media/m1/shot.png", createdAt: ago(6) },
  ];
  const model = buildAgentLoop(makeLane(), [], artifacts, NOW);
  const statusOf = (id: string) => model.artifacts.find((tile) => tile.id === id)?.status;

  assert.equal(statusOf("pass-log"), "pass", "a green verify log that only mentions @ts-expect-error in prose reads pass");
  assert.equal(statusOf("pass-prose"), "info", "prose that names an error message carries no verdict");
  assert.equal(statusOf("pass-prose-quiet"), "info", "ordinary prose about a finding or a failure that did not happen carries no verdict");
  assert.equal(statusOf("pass-tap-ok"), "pass", "a passing TAP line stays green");
  for (const id of [
    "fail-log", "fail-summary", "fail-stage", "fail-blocked-subject", "fail-blocked-line", "fail-exit",
    "fail-verify-verb", "fail-status-marker", "fail-stage-period", "fail-verify-period", "fail-verify-step-period",
    "fail-errors-period", "fail-blocked-period", "fail-lane-blocked-period", "fail-npm-err", "fail-tap-not-ok",
    "fail-apostrophe", "fail-tsc-diagnostic", "fail-exit-status", "fail-subject-colon", "fail-subject-colon-shout",
    "fail-subject-dash", "fail-emphasis-bold", "fail-emphasis-bullet", "fail-emphasis-italic",
  ]) {
    assert.equal(statusOf(id), "fail", `${id} states a failure verdict`);
  }
  assert.equal(statusOf("pass-label"), "pass");
  assert.equal(statusOf("pass-pr"), "pass");
  assert.equal(statusOf("info-shot"), "info");
});

test("artifact tile badges keep fenced logs, pull request titles, exit phrasings and zero counts on the right side", () => {
  const tile = (id: string, label: string, content?: string, kind: FactoryArtifact["kind"] = "test-report"): FactoryArtifact => ({
    id,
    laneId: "lane-1",
    stageId: "verify",
    kind,
    label,
    ...(content === undefined ? {} : { content }),
    createdAt: ago(6),
  });
  const artifacts: FactoryArtifact[] = [
    // A Markdown fence is not inline code: its log keeps the verdict it reports.
    tile(
      "fail-fenced",
      "verify/9 log",
      "## Verify report\n\n```\nTests 5 passed (5)\nTests 1 failed (1)\nexit code 1\n```",
    ),
    tile(
      "pass-fenced-green",
      "verify/10 log",
      "## Verify report\n\n```\nTests 5 passed (5)\nType probe: tsc --noEmit consumed all three @ts-expect-error directives, exit 0\n```",
    ),
    // A pull request title is a change, never a verdict.
    tile("pass-pr-fix", "Fix 2 failing tests", undefined, "pr"),
    // Every nonzero exit phrasing a runner prints, and npm's own failure line.
    tile("fail-exited-with-code", "verify/11 log", "Tests 5 passed (5)\nProcess exited with code 1"),
    tile("fail-exited-with-status", "verify/12 log", "Process exited with status 1"),
    tile("fail-exit-code-colon", "verify/13 log", "verify: exit code: 1"),
    tile("fail-exit-bare", "verify/14 log", "exit 1"),
    tile("fail-npm-err-code", "verify/15 log", "npm ERR! code 1"),
    // Plain failure statements on a line of their own.
    tile("fail-phrase-to", "verify/16 log", "Failed to apply patch"),
    tile("fail-phrase-by", "verify/17 log", "Blocked by missing token"),
    tile("fail-phrase-while", "verify/18 log", "Error while parsing config"),
    tile("fail-summary-label", "Follow-up collection failed"),
    tile("fail-summary-period-label", "Install failed."),
    tile("quiet-summary-negated-label", "No tests failed"),
    tile("quiet-summary-did-not", "Reviewer note", "The run did not fail"),
    // A subject with a failure noun, but not a prose noun after it.
    tile("fail-subject-noun-colon", "Stage failure: tests red"),
    tile("fail-subject-noun", "Verify failure"),
    tile("quiet-failure-modes", "Reviewer note", "Found 2 failure modes in the retry logic; tests passed."),
    // A verdict marker reads as one only where the text states it, not where it quotes it.
    tile("fail-marker-status", "Verify summary", "status: failed"),
    tile("fail-marker-equals", "Verify summary", "result=failure"),
    tile("fail-marker-failing", "Verify summary", "status: failing"),
    tile("fail-marker-json", "Verify summary", "{\"status\": \"failing\"}"),
    tile("fail-marker-result-noun", "Verify summary", "Result: failure"),
    tile(
      "quiet-marker-quoted-prose",
      "Reviewer note",
      'The schema uses "status: failed" only for rejected runs; all tests passed.',
    ),
    tile("quiet-marker-inline-code", "Reviewer note", "Verifier note: the table documents `status: failed` for rejected runs"),
    tile("quiet-marker-error-count", "Verify summary", "Result: error count 0"),
    // A separator that introduces nothing to report states no failure.
    tile("quiet-errors-zero", "Verify summary", "errors: 0"),
    tile("quiet-error-none", "Verify summary", "error: none"),
    tile("quiet-bullet-error-none", "Reviewer note", "- Error: none observed"),
    tile("quiet-zero-exit-zero-failed", "verify/21 log", "Tests 0 passed, 0 failed, exit 0"),
    tile("pass-status-ok", "Verify summary", "status: ok"),
    tile("fail-blocked-no-browser", "Reviewer note", "Blocked: no browser"),
    // A tsc diagnostic line, not a sentence that names a code.
    tile(
      "fail-ts-diagnostic-colon",
      "verify/19 log",
      "src/x.ts:3:7 - error TS2322: Type 'number' is not assignable to type 'string'.",
    ),
    tile("quiet-ts-code-prose", "Reviewer note", "Fixed error TS2322 by widening the type; tests passed."),
    // A subject broken into parts is not a broken build.
    tile("quiet-broken-into", "Reviewer note", "The build is broken into modules; tests passed."),
    // Markdown furniture ahead of a verdict still reads as one.
    tile("fail-heading", "Reviewer note", "## FAILED"),
    tile("fail-long-lead", "verify/20 log", `${' '.repeat(8000)}**Failed**`),
  ];
  const model = buildAgentLoop(makeLane(), [], artifacts, NOW);
  const statusOf = (id: string) => model.artifacts.find((tile) => tile.id === id)?.status;

  assert.equal(statusOf("pass-fenced-green"), "pass", "a fenced green log that names a directive still reads pass");
  assert.equal(statusOf("pass-status-ok"), "pass", "an `ok` status keeps the pass token it had");
  assert.equal(statusOf("pass-pr-fix"), "pass", "a pull request tile reads pass whatever its title says");
  assert.equal(statusOf("quiet-failure-modes"), "pass", "a count of failure modes is prose, not a failing count");
  assert.equal(statusOf("quiet-ts-code-prose"), "pass", "a sentence naming a TypeScript code is prose");
  assert.equal(statusOf("quiet-broken-into"), "pass", "a build broken into modules did not fail");
  assert.equal(statusOf("quiet-marker-quoted-prose"), "pass", "a quoted marker in prose is someone's words");
  for (const id of [
    "quiet-summary-negated-label", "quiet-summary-did-not", "quiet-marker-inline-code", "quiet-marker-error-count",
    "quiet-errors-zero", "quiet-error-none", "quiet-bullet-error-none", "quiet-zero-exit-zero-failed",
  ]) {
    assert.notEqual(statusOf(id), "fail", `${id} states no failure verdict`);
  }
  for (const id of [
    "fail-fenced", "fail-exited-with-code", "fail-exited-with-status", "fail-exit-code-colon", "fail-exit-bare",
    "fail-npm-err-code", "fail-phrase-to", "fail-phrase-by", "fail-phrase-while", "fail-summary-label",
    "fail-summary-period-label", "fail-subject-noun-colon", "fail-subject-noun", "fail-marker-status",
    "fail-marker-equals", "fail-marker-failing", "fail-marker-json", "fail-marker-result-noun",
    "fail-blocked-no-browser", "fail-ts-diagnostic-colon", "fail-heading", "fail-long-lead",
  ]) {
    assert.equal(statusOf(id), "fail", `${id} states a failure verdict`);
  }
});

test("formatShortTokens and formatLoopDuration produce compact AffectUI labels", () => {
  assert.equal(formatShortTokens(4_800), "4.8K");
  assert.equal(formatShortTokens(130_000), "130K");
  assert.equal(formatShortTokens(1_250_000), "1.3M");
  assert.equal(formatLoopDuration(12_000), "12s");
  assert.equal(formatLoopDuration(125_000), "2m 05s");
});

test("buildAgentLoop draws every forward hand-off as a labelled transition with its count, detail, verdict and budget", () => {
  const card: FactoryDecision = {
    id: "d-verify",
    laneId: "lane-1",
    stageId: "verify",
    loop: 2,
    kind: "escalation",
    priority: 10,
    header: { project: "shop", lane: "Add coupon checkout", stage: "verify", loop: 2 },
    impact: { headline: "Two checks are still red", detail: "Fix the total before review." },
    whatChanged: "Rewrote the checkout totals.",
    whyBlocked: "Two checks are still red.",
    recommendation: "Retry with the latest totals.",
    questions: [{ header: "Decision", question: "Two checks are still red", multiSelect: false, input: "options", options: [{ label: "Retry the stage" }, { label: "Close the lane" }] }],
    options: [{ id: "retry", label: "Retry the stage", recommended: true }, { id: "abort", label: "Close the lane" }],
    status: "open",
    createdAt: ago(4),
  };
  const lane: FactoryLane = {
    ...makeLane(),
    status: "waiting_decision",
    currentStageId: "verify",
    waitingDecisionId: "d-verify",
    pipeline: {
      ...makeLane().pipeline,
      stages: [
        { id: "plan", skill: "factory-plan", route: "planner", maxRetries: 1, artifacts: ["spec"] },
        { id: "implement", skill: "factory-implement", route: "worker", maxRetries: 3, reads: ["spec"], artifacts: ["diff"] },
        { id: "verify", skill: "factory-verify", route: "verifier", loopTo: "implement", maxRetries: 3, reads: ["diff"], artifacts: ["log", "screenshot"] },
        { id: "review", skill: "factory-review", route: "reviewer", loopTo: "implement", maxRetries: 2 },
      ],
    },
    stageRuns: [
      { id: "r-plan", laneId: "lane-1", stageId: "plan", skill: "factory-plan", role: "Planner", route: "planner", attempt: 1, status: "passed", summary: "Wrote the spec" },
      { id: "r-impl", laneId: "lane-1", stageId: "implement", skill: "factory-implement", role: "Worker", route: "worker", attempt: 1, status: "passed", summary: "Rewrote the store" },
      { id: "r-verify", laneId: "lane-1", stageId: "verify", skill: "factory-verify", role: "Verifier", route: "verifier", attempt: 1, status: "waiting_decision", decisionId: "d-verify" },
    ],
    verdicts: [
      { id: "v-plan", stageId: "plan", decision: "advance", reason: "Plan names the change.", at: ago(19) },
      { id: "v-impl", stageId: "implement", decision: "advance", reason: "Change matches the plan.", at: ago(6) },
      { id: "v-verify", stageId: "verify", decision: "loop_back", reason: "The total is off by one cent.", at: ago(9) },
    ],
    stageVisits: { plan: 1, implement: 2, verify: 3, review: 1 },
    transitions: [
      { id: "t-plan", from: "plan", to: "implement", label: "advance", count: 1, lastDetail: "Plan ready", lastAt: ago(19) },
      { id: "t-impl", from: "implement", to: "verify", label: "advance", count: 2, lastAt: ago(6) },
      { id: "t-loop", from: "verify", to: "implement", label: "loop-back", count: 2, lastDetail: "Total off by one cent", lastAt: ago(9) },
      { id: "t-retry", from: "verify", to: "verify", label: "retry", count: 1, lastDetail: "Tried again", lastAt: ago(8) },
    ],
  };

  const model = buildAgentLoop(lane, [card], [], NOW);
  assert.equal(model.edges.length, 3, "one forward hand-off per adjacent pair of stages");
  const [planEdge, implementEdge, reviewEdge] = model.edges;
  assert.equal(planEdge?.label, "plan ready");
  assert.equal(planEdge?.kind, "advance");
  assert.equal(planEdge?.count, 1);
  assert.equal(planEdge?.lastDetail, "Plan ready");
  assert.equal(planEdge?.active, true);
  assert.equal(planEdge?.live, false, "the live light is on the hand-off into the stage in hand");
  assert.equal(implementEdge?.label, "change ready");
  assert.equal(implementEdge?.count, 2);
  assert.equal(implementEdge?.lastDetail, "Change matches the plan.", "the verdict reason fills the hand-off detail when the transition has none");
  assert.equal(implementEdge?.live, true, "the newest hand-off into Verify carries the moving light");
  assert.equal(implementEdge?.verdicts[0]?.reason, "Change matches the plan.");
  assert.equal(reviewEdge?.count, 0, "an untaken forward hand-off is still drawn, with no count");
  assert.equal(reviewEdge?.active, false);
  assert.equal(model.loops[0]?.count, 2);
  assert.equal(model.loops[0]?.live, false);
  assert.equal(model.loops[0]?.maxRetries, 3);
  assert.equal(model.loops[0]?.verdicts[0]?.reason, "The total is off by one cent.");
  assert.equal(model.loops[0]?.fromLabel, "Verify");
  assert.equal(model.loops[0]?.toLabel, "Impl");

  const verifyStep = model.steps.find((step) => step.id === "verify")!;
  assert.equal(verifyStep.skill, "factory-verify");
  assert.equal(verifyStep.route, "verifier");
  assert.deepEqual(verifyStep.reads, ["diff"]);
  assert.deepEqual(verifyStep.expectedArtifacts, ["log", "screenshot"]);
  assert.deepEqual(verifyStep.loopTo, { to: "implement", toLabel: "Impl", used: 2, max: 3 });
  assert.deepEqual(verifyStep.verdicts.map((verdict) => verdict.decision), ["loop_back"]);
  assert.equal(verifyStep.decision?.id, "d-verify");

  const loopedThen = buildAgentLoop({
    ...lane,
    status: "running",
    currentStageId: "implement",
    waitingDecisionId: undefined,
    transitions: lane.transitions.map((transition) =>
      transition.id === "t-loop" ? { ...transition, lastAt: ago(1) } : transition),
  }, [card], [], NOW);
  assert.equal(loopedThen.edges[0]?.live, false, "the old advance into Implement is no longer the live hand-off");
  assert.equal(loopedThen.loops[0]?.live, true, "the newly taken loop-back into Implement carries the moving light");
});

test("a custom stage id keeps the plain advance hand-off label instead of inheriting a built-in one", () => {
  const base = makeLane();
  const custom: FactoryLane = {
    ...base,
    status: "running",
    currentStageId: "security-review",
    pipeline: {
      ...base.pipeline,
      stages: [
        { id: "planning-sync", skill: "custom-plan", maxRetries: 1 },
        { id: "security-review", skill: "custom-review", maxRetries: 1 },
      ],
    },
    stageRuns: [],
    loopEvents: [],
    loopCounts: {},
    verdicts: [],
    stageVisits: {},
    stageTimeMs: {},
    transitions: [{ id: "t-custom", from: "planning-sync", to: "security-review", label: "advance", count: 1 }],
  };
  const model = buildAgentLoop(custom, [], [], NOW);
  assert.equal(model.edges[0]?.label, "advance");
  assert.equal(model.edges[0]?.count, 1);
});

test("a spent loop budget keeps the settled pass's time and draws the retry as the next attempt, with no loop arc", () => {
  const card: FactoryDecision = {
    id: "d-budget",
    laneId: "lane-1",
    stageId: "verify",
    loop: 1,
    kind: "escalation",
    priority: 10,
    header: { project: "shop", lane: "Add coupon checkout", stage: "verify", loop: 1 },
    impact: { headline: 'Stage "verify" needs a decision', detail: 'Stage "verify" used all 0 loop(s) back to "implement".' },
    whatChanged: 'Stage "verify" spent its loop budget.', whyBlocked: 'Stage "verify" used all 0 loop(s) back to "implement".', recommendation: 'Retry the stage.',
    questions: [{ header: "Decision", question: "Retry the stage?", multiSelect: false, input: "options", options: [{ label: "Retry the stage" }, { label: "Close the lane" }] }],
    options: [{ id: "retry", label: "Retry the stage", recommended: true }, { id: "abort", label: "Close the lane" }],
    status: "open",
    createdAt: ago(4),
  };
  const waitingLane: FactoryLane = {
    ...makeLane(),
    status: "waiting_decision",
    currentStageId: "verify",
    waitingDecisionId: "d-budget",
    stageRuns: [
      { id: "r1", laneId: "lane-1", stageId: "plan", skill: "factory-plan", role: "Planner", attempt: 1, status: "passed", startedAt: ago(20), endedAt: ago(19), durationMs: 60_000 },
      { id: "r2", laneId: "lane-1", stageId: "implement", skill: "factory-implement", role: "Worker", attempt: 1, status: "passed", startedAt: ago(19), endedAt: ago(9), durationMs: 605_000 },
      { id: "r3", laneId: "lane-1", stageId: "verify", skill: "factory-verify", role: "Verifier", attempt: 1, status: "failed", startedAt: ago(9), endedAt: ago(4.28), durationMs: 283_000, failure: "verify failed at contract.test.ts" },
    ],
    loopEvents: [],
    loopCounts: {},
    stageVisits: { plan: 1, implement: 1, verify: 1 },
    stageTimeMs: { plan: 60_000, implement: 605_000, verify: 283_000 },
    transitions: [
      { id: "t1", from: "plan", to: "implement", label: "advance", count: 1 },
      { id: "t2", from: "implement", to: "verify", label: "advance", count: 1 },
      { id: "t3", from: "waiting", to: "verify", label: "resume", count: 1, lastDetail: "retry" },
    ],
  };

  const waiting = buildAgentLoop(waitingLane, [card], [], NOW);
  const waitingStep = waiting.steps.find((step) => step.id === "verify")!;
  assert.equal(waitingStep.status, "waiting", "the lane waits on the card at verify");
  assert.equal(waitingStep.visits, 1);
  assert.equal(waitingStep.timeMs, 283_000, "the settled pass's time counts and is never 0ms");
  assert.equal(waitingStep.attempts.length, 1);
  assert.equal(waitingStep.summary, card.impact.headline);
  assert.deepEqual(waiting.loops, [], "a refused loop draws no loop-back arc");

  const retried: FactoryLane = {
    ...waitingLane,
    status: "running",
    waitingDecisionId: undefined,
    stageRuns: [
      ...waitingLane.stageRuns,
      { id: "r4", laneId: "lane-1", stageId: "verify", skill: "factory-verify", role: "Verifier", attempt: 2, status: "running", startedAt: ago(2) },
    ],
    stageVisits: { plan: 1, implement: 1, verify: 2 },
  };
  const running = buildAgentLoop(retried, [card], [], NOW);
  const retryStep = running.steps.find((step) => step.id === "verify")!;
  assert.equal(retryStep.status, "running");
  assert.equal(retryStep.visits, 2, "the retry is the stage's second attempt");
  assert.equal(retryStep.timeMs, 283_000 + 120_000, "the settled pass's time is kept and the new attempt adds its own");
  assert.deepEqual(retryStep.attempts.map((run) => [run.attempt, run.status]), [[1, "failed"], [2, "running"]]);
  assert.deepEqual(running.loops, [], "answering the card starts the stage again, not a loop arc");
});

test("a lane the gateway reports as not working draws its stage at rest and says nothing is running", () => {
  const base = makeLane();
  const lane: FactoryLane = {
    ...base,
    // A forward hand-off into the stage the lane waits at, so the live hand-off has something to light while it works.
    transitions: [...base.transitions, { id: "t3", from: "verify", to: "review", label: "advance", count: 1 }],
    working: false,
    lastActivityAt: new Date(NOW - 48_000).toISOString(),
  };

  const quiet = buildAgentLoop(lane, [], [], NOW);
  assert.equal(quiet.quiet, true);
  const review = quiet.steps.find((step) => step.id === "review")!;
  assert.equal(review.status, "running", "the stage the lane is at stays identifiable");
  assert.equal(review.summary, "Nothing is running · last activity 48s ago", "\"Working on this stage…\" would be untrue");
  assert.equal(quiet.statusLabel, "Nothing is running · last activity 48s ago");
  assert.deepEqual(quiet.edges.filter((edge) => edge.live), [], "no hand-off carries a moving light");

  // Twelve seconds later the clock the loop already ticks has moved the relative time on.
  const later = buildAgentLoop(lane, [], [], NOW + 12_000);
  assert.equal(later.steps.find((step) => step.id === "review")!.summary, "Nothing is running · last activity 1m 00s ago");

  // The same lane while its session tree is working keeps the moving loop.
  const alive = buildAgentLoop({ ...lane, working: true }, [], [], NOW);
  assert.equal(alive.quiet, false);
  assert.equal(alive.steps.find((step) => step.id === "review")!.summary, "Working on this stage…");
  assert.equal(alive.statusLabel, "Running · Review");
  assert.deepEqual(alive.edges.filter((edge) => edge.live).map((edge) => edge.id), ["t3"], "the live hand-off is lit");

  // A lane whose `working` the gateway did not report keeps the moving loop, and so does a finished one.
  assert.equal(buildAgentLoop(base, [], [], NOW).quiet, false);
  assert.equal(buildAgentLoop({ ...lane, status: "completed" }, [], [], NOW).quiet, false);
});

test("a lane a running watcher holds stays at rest but says what it waits on, with the running tone", () => {
  const base = makeLane();
  const lane: FactoryLane = {
    ...base,
    transitions: [...base.transitions, { id: "t3", from: "verify", to: "review", label: "advance", count: 1 }],
    working: false,
    waitingOn: "pull request #12",
    lastActivityAt: new Date(NOW - 48_000).toISOString(),
  };

  const waiting = buildAgentLoop(lane, [], [], NOW);
  assert.equal(waiting.quiet, true, "the lane is at rest: nothing in its session tree is moving");
  assert.equal(waiting.waitingOn, "pull request #12");
  const review = waiting.steps.find((step) => step.id === "review")!;
  assert.equal(review.status, "running", "the stage the lane waits at stays identifiable");
  assert.equal(review.summary, "Waiting on pull request #12 · last activity 48s ago", "the stage names what the lane waits on");
  assert.equal(waiting.statusLabel, "Waiting on pull request #12 · last activity 48s ago", "the pill names the wait and when the lane last showed activity, not a dead lane");
  assert.equal(waiting.statusTone, "accent", "a lane waiting on a watcher keeps the running tone");
  assert.deepEqual(waiting.edges.filter((edge) => edge.live), [], "no hand-off carries a moving light while nothing moves");

  // Without a stamp the line still names the wait; a working session drops it altogether.
  assert.equal(laneInactivityLabel(undefined, NOW, "pull request #12"), "Waiting on pull request #12");
  const alive = buildAgentLoop({ ...lane, working: true }, [], [], NOW);
  assert.equal(alive.quiet, false);
  assert.equal(alive.waitingOn, undefined, "a lane at work names nothing it waits on");
  assert.equal(alive.statusLabel, "Running · Review");
  assert.equal(alive.statusTone, "accent");
  // A lane whose ledger no longer reads `running` is not waiting on its old watcher either.
  assert.equal(buildAgentLoop({ ...lane, status: "completed" }, [], [], NOW).waitingOn, undefined);
});

test("the inactivity wording says nothing is running with the time since the lane last showed activity", () => {
  assert.equal(laneInactivityLabel(NOW - 48_000, NOW), "Nothing is running · last activity 48s ago");
  assert.equal(laneInactivityLabel(NOW - 125_000, NOW), "Nothing is running · last activity 2m 05s ago");
  assert.equal(laneInactivityLabel(NOW - 400, NOW), "Nothing is running · last activity just now");
  assert.equal(laneInactivityLabel(undefined, NOW), "Nothing is running", "a lane with no stamp still says nothing is running");
  assert.equal(laneInactivityLabel(0, NOW), "Nothing is running");
  assert.equal(laneInactivityLabel(NOW - 48_000, NOW, "pull request #12"), "Waiting on pull request #12 · last activity 48s ago");
  assert.equal(laneInactivityLabel(undefined, NOW, "Checks of the pull request"), "Waiting on Checks of the pull request");
  assert.equal(laneInactivityLabel(NOW - 48_000, NOW, "   "), "Nothing is running · last activity 48s ago", "a blank wait names nothing");
  assert.equal(activityAgeLabel(undefined, NOW), undefined);
});

test("the six-stage strip fits the lane page's scroller at 1280px, and the reveal scroll only moves the strip", () => {
  assert.equal(agentLoopStripWidth(6), 1072, "six cards and the five hand-off gaps between them");
  assert.equal(agentLoopStripWidth(6), 6 * AGENT_LOOP_STEP_WIDTH_PX + 5 * AGENT_LOOP_STEP_GAP_PX);
  // The horizontal scroller reports 1126px at a 1280px window and carries 18px of padding on each side.
  assert.ok(agentLoopStripWidth(6) + 36 <= 1126, "six stages fit the scroller's content box at 1280px and up");
  assert.equal(agentLoopStripWidth(0), 0);
  assert.equal(agentLoopStepLeft(5), 5 * (AGENT_LOOP_STEP_WIDTH_PX + AGENT_LOOP_STEP_GAP_PX));

  // A 1024px window: the lane page's ~930px column leaves a scroller 966px wide, so the strip scrolls by 142px at
  // most, and the stage a lane waits at (Shepherd, last) is brought fully inside the scroller's content box.
  const scroller = { stepCount: 6, viewportWidth: 966, viewportPadding: 18, margin: 18 };
  const atShepherd = agentLoopRevealScrollLeft({ index: 5, scrollLeft: 0, ...scroller });
  assert.equal(atShepherd, 142, "the strip scrolls as far as it has to and no further");
  assert.equal(atShepherd, agentLoopStripWidth(6) + 36 - 966, "which is its last offset");
  const visibleRight = 18 + agentLoopStepLeft(5) + AGENT_LOOP_STEP_WIDTH_PX - atShepherd;
  assert.ok(visibleRight <= 966 - 18, `the current stage sits inside the scroller's content box (right edge ${visibleRight})`);

  // A card already in view leaves the strip where the operator scrolled it; one behind it comes back into view.
  assert.equal(agentLoopRevealScrollLeft({ index: 2, scrollLeft: atShepherd, ...scroller }), atShepherd);
  assert.equal(agentLoopRevealScrollLeft({ index: 0, scrollLeft: atShepherd, ...scroller }), 0);

  // A 1280px window's scroller measures 1126px: all six stages and the scroller's padding fit, so the strip stays
  // where it is and the last card's right edge sits inside the padding.
  const wide = agentLoopRevealScrollLeft({ index: 5, scrollLeft: 0, stepCount: 6, viewportWidth: 1126, viewportPadding: 18, margin: 18 });
  assert.equal(wide, 0, "all six stages fit, so the strip stays where it is");
  assert.ok(18 + agentLoopStepLeft(5) + AGENT_LOOP_STEP_WIDTH_PX <= 1126 - 18, "the last card sits inside the scroller at 1280px");

  // A 1024px window's 870px scroller: a card near the end that is partly off the right edge is centred, clamped to
  // the strip's last offset, so the stage at PR (and the Shepherd card after it) are both in view.
  const narrow = { stepCount: 6, viewportWidth: 870, viewportPadding: 18, margin: 18 };
  assert.equal(agentLoopRevealScrollLeft({ index: 4, scrollLeft: 0, ...narrow }), 238, "PR is brought in and the strip ends where it can");
  assert.equal(agentLoopRevealScrollLeft({ index: 5, scrollLeft: 0, ...narrow }), 238);
  assert.equal(agentLoopRevealScrollLeft({ index: 2, scrollLeft: 0, ...narrow }), 0, "a card already in view leaves the strip alone");
});
