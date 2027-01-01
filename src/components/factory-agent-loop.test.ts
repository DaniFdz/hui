/**
 * `<hui-factory-agent-loop>` in Node: the node inspector's Decision section reads an answered card through the same
 * structured `answers` the questionnaire-backed Decisions card records, and falls back to the option or text reply of
 * a plain card, and a lane the gateway reports as not working is drawn quiet — the stage at rest, saying nothing is
 * running, or what it waits on while a running watcher holds it. No DOM: the element's templates are read directly.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { FactoryDecision, FactoryLane } from "../api/schema/factory.ts";
import { FactoryAgentLoopElement } from "./factory-agent-loop.ts";

/** The markup a Lit template draws, without a DOM. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (typeof value === "symbol" || value === null || value === undefined || value === false) return "";
  if (typeof value !== "object") return String(value);
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
  return template.values ? markup(template.values) : "";
}

const AT = "2026-12-17T10:00:00.000Z";

function makeLane(): FactoryLane {
  return {
    id: "lane-1",
    title: "Ship the inbox",
    prompt: "Ship the inbox",
    group: "shop",
    repoDir: "/shop",
    cwd: "/shop",
    pipeline: {
      name: "default-sdlc",
      worktree: true,
      stages: [
        { id: "plan", skill: "factory-plan", maxRetries: 1 },
        { id: "verify", skill: "factory-verify", maxRetries: 3 },
      ],
    },
    status: "waiting_decision",
    currentStageId: "verify",
    waitingDecisionId: "d-1",
    stageRuns: [
      { id: "r-verify", laneId: "lane-1", stageId: "verify", skill: "factory-verify", role: "Verifier", attempt: 1, status: "waiting_decision", decisionId: "d-1", startedAt: AT },
    ],
    loopEvents: [],
    loopCounts: {},
    verdicts: [],
    stageVisits: { plan: 1, verify: 1 },
    stageTimeMs: {},
    transitions: [],
    createdAt: AT,
    updatedAt: AT,
  } as unknown as FactoryLane;
}

function makeDecision(overrides: Partial<FactoryDecision> = {}): FactoryDecision {
  return {
    id: "d-1",
    laneId: "lane-1",
    stageId: "verify",
    loop: 1,
    kind: "escalation",
    priority: 10,
    header: { project: "shop", lane: "Ship the inbox", stage: "verify", loop: 1 },
    impact: { headline: "Both candidates pass", detail: "Which one ships?" },
    whatChanged: "Added the reader switch.",
    whyBlocked: "Two candidates pass.",
    recommendation: "Take B.",
    questions: [{ header: "Candidate", question: "Which one?", multiSelect: false, input: "options", options: [{ label: "Candidate A" }, { label: "Candidate B" }] }],
    options: [{ id: "a", label: "Candidate A" }, { id: "b", label: "Candidate B", recommended: true }],
    status: "answered",
    createdAt: AT,
    ...overrides,
  };
}

/** The inspector markup for the verify step with the given decision. */
function inspectorFor(decision: FactoryDecision): string {
  const element = new FactoryAgentLoopElement();
  element.lane = makeLane();
  element.decisions = [decision];
  element.now = Date.parse(AT);
  (element as unknown as { selectedStepId: string }).selectedStepId = "verify";
  return markup(element.render());
}

test("a stage's self-retry draws as a retried arc back to its own node with its loop pill", () => {
  const lane = makeLane();
  lane.pipeline = {
    ...lane.pipeline,
    stages: [
      { id: "plan", skill: "factory-plan", maxRetries: 1 },
      { id: "implement", skill: "factory-implement", loopTo: "implement", maxRetries: 3 },
    ],
  };
  lane.status = "running";
  lane.currentStageId = "implement";
  lane.waitingDecisionId = undefined;
  lane.stageRuns = [
    { id: "r1", laneId: "lane-1", stageId: "plan", skill: "factory-plan", role: "Planner", attempt: 1, status: "passed", startedAt: AT, endedAt: AT },
    { id: "r2a", laneId: "lane-1", stageId: "implement", skill: "factory-implement", role: "Worker", attempt: 1, status: "failed", startedAt: AT, endedAt: AT },
    { id: "r2b", laneId: "lane-1", stageId: "implement", skill: "factory-implement", role: "Worker", attempt: 2, status: "running", startedAt: AT },
  ];
  lane.loopEvents = [
    { id: "e-self", laneId: "lane-1", fromStageId: "implement", toStageId: "implement", reason: "Tests failed", attempt: 2, createdAt: AT },
  ];
  lane.loopCounts = { "implement->implement": 1 };
  lane.transitions = [
    { id: "t-plan-impl", from: "plan", to: "implement", label: "advance", count: 1 },
    { id: "t-self", from: "implement", to: "implement", label: "retry", count: 1, lastDetail: "Tests failed", lastAt: AT },
  ];
  const element = new FactoryAgentLoopElement();
  element.lane = lane;
  element.decisions = [];
  element.now = Date.parse(AT);
  const html = markup(element.render());
  assert.match(html, /data-testid="factory-al-loop-pill"[\s\S]*?aria-label=retried: Impl back to Impl, 1 time/u);
  assert.match(html, /data-hui-tooltip=retried · 1× · Tests failed/u);
  const path = /<path class="factory-al__arc-path[^"]*" d=(M [^>]+?) marker-end=/u.exec(html)?.[1];
  assert.ok(path, "the self-retry draws an arc path");
  const start = /^M ([0-9.]+) 0/u.exec(path)?.[1];
  const end = /L ([0-9.]+) 4$/u.exec(path)?.[1];
  assert.ok(start !== undefined && end !== undefined);
  assert.equal(Number(end), Number(start) - 24, "the self-retry arc leaves and returns to the same node column");
});

test("an answered card's structured answers are drawn in the node inspector, one line per question", () => {
  const html = inspectorFor(makeDecision({
    questions: [
      { header: "Candidate", question: "Which one?", multiSelect: false, input: "options", options: [{ label: "Candidate A" }, { label: "Candidate B" }] },
      { header: "Steer", question: "Anything to steer?", multiSelect: false, input: "text", options: [] },
    ],
    answer: {
      answeredAt: AT,
      answers: [
        { header: "Candidate", selected: ["Candidate A"] },
        { header: "Steer", selected: [], custom: "Keep the old reader behind a flag." },
      ],
    },
  }));
  assert.match(html, /data-testid="factory-al-step-decision-answer"/u);
  assert.match(html, /<dt>Candidate<\/dt>/u);
  assert.match(html, /<dd>Candidate A<\/dd>/u);
  assert.match(html, /<dt>Steer<\/dt>/u);
  assert.match(html, /<dd>Keep the old reader behind a flag\.<\/dd>/u);
});

test("a one-question option pick without structured answers still names its option or typed reply", () => {
  const picked = inspectorFor(makeDecision({
    answer: { answeredAt: AT, optionId: "b" },
  }));
  assert.match(picked, /<strong>Answer<\/strong>\s*<span>Candidate B<\/span>/u);
  const typed = inspectorFor(makeDecision({
    answer: { answeredAt: AT, text: "Ship B." },
  }));
  assert.match(typed, /<strong>Answer<\/strong>\s*<span>Ship B\.<\/span>/u);
});

test("a lane the gateway reports as not working draws its stage at rest, with the quiet line instead of a spinner", () => {
  const render = (lane: FactoryLane): string => {
    const element = new FactoryAgentLoopElement();
    element.lane = lane;
    element.decisions = [makeDecision({ status: "open" })];
    element.now = Date.parse(AT);
    return markup(element.render());
  };
  const lane = makeLane();
  const quiet = render({
    ...lane,
    status: "running",
    waitingDecisionId: undefined,
    working: false,
    lastActivityAt: new Date(Date.parse(AT) - 48_000).toISOString(),
  });
  assert.match(quiet, /class="factory-al factory-al--quiet"/u, "the loop is marked quiet");
  assert.match(quiet, /\?data-quiet=true/u, "so the stylesheet draws no motion");
  assert.match(quiet, /Nothing is running · last activity 48s ago/u, "the stage says what is true instead of \"Working on this stage…\"");
  assert.doesNotMatch(quiet, /Working on this stage…/u);
  assert.doesNotMatch(quiet, /factory-al__bar-fill/u, "a stage nothing is working on draws no moving progress fill");
  assert.match(quiet, /data-loop-step-id=verify\s+data-status=running/u, "the stage the lane is at stays identifiable");

  const working = render({ ...lane, status: "running", waitingDecisionId: undefined, working: true });
  assert.doesNotMatch(working, /data-quiet=true/u, "a working lane carries no quiet marker");
  assert.doesNotMatch(working, /factory-al--quiet/u);
  assert.match(working, /Working on this stage…/u);
  assert.match(working, /factory-al__bar-fill/u, "a working stage keeps its moving progress fill");
});

test("a lane a running watcher holds draws no motion but names the wait with the running tone", () => {
  const element = new FactoryAgentLoopElement();
  element.lane = {
    ...makeLane(),
    status: "running",
    waitingDecisionId: undefined,
    working: false,
    waitingOn: "pull request #12",
    lastActivityAt: new Date(Date.parse(AT) - 48_000).toISOString(),
  };
  element.decisions = [];
  element.now = Date.parse(AT);
  const waiting = markup(element.render());
  assert.match(waiting, /class="factory-al factory-al--quiet"/u, "the loop is at rest");
  assert.match(waiting, /\?data-quiet=true/u, "so the stylesheet draws no motion");
  assert.match(waiting, /\?data-waiting=true/u, "and the lane is marked as waiting on its watcher");
  assert.match(waiting, /factory-al__status-pill--accent/u, "its pill keeps the running tone, not the muted one");
  assert.match(waiting, /Waiting on pull request #12 · last activity 48s ago/u, "the pill names what it waits on and since when");
  assert.match(waiting, /Waiting on pull request #12 · last activity 48s ago/u, "the stage says what holds it");
  assert.doesNotMatch(waiting, /Nothing is running/u, "a lane waiting on a watcher is never called dead");
  assert.doesNotMatch(waiting, /factory-al__bar-fill/u, "a stage nothing is moving in draws no moving progress fill");
});

test("a quiet or watcher-waiting stage draws its summary in the card even when the stage run recorded a model", () => {
  const render = (extras: Partial<FactoryLane> = {}): string => {
    const lane = makeLane();
    const element = new FactoryAgentLoopElement();
    element.lane = {
      ...lane,
      status: "running",
      waitingDecisionId: undefined,
      working: false,
      lastActivityAt: new Date(Date.parse(AT) - 48_000).toISOString(),
      stageRuns: [{
        id: "r-verify", laneId: "lane-1", stageId: "verify", skill: "factory-verify", role: "Verifier",
        model: "claude-sonnet-4-5", attempt: 1, status: "running", startedAt: AT,
      }] as unknown as FactoryLane["stageRuns"],
      ...extras,
    };
    element.decisions = [];
    element.now = Date.parse(AT);
    return markup(element.render());
  };

  const quiet = render();
  assert.match(quiet, /Nothing is running · last activity 48s ago/u, "the inactivity line is drawn even with a model");
  assert.doesNotMatch(quiet, /factory-al__model-pill/u, "the summary replaces the model pill in the quiet card");

  const waiting = render({ waitingOn: "pull request #12" });
  assert.match(waiting, /Waiting on pull request #12 · last activity 48s ago/u, "the waiting line is drawn even with a model");
  assert.doesNotMatch(waiting, /factory-al__model-pill/u);
});

test("a step whose attempt reported its context draws its % ctx pill and the popover the runtime filled", () => {
  const lane = makeLane();
  lane.stageRuns = [{
    id: "r-verify", laneId: "lane-1", stageId: "verify", skill: "factory-verify", role: "Verifier",
    attempt: 1, status: "passed", startedAt: AT, endedAt: AT, durationMs: 60_000, tokens: 68_000, costUsd: 0.12,
    inputTokens: 4_000, outputTokens: 2_000, cacheReadTokens: 60_000, cacheWriteTokens: 2_000,
    contextUsed: 43_000, contextWindow: 200_000,
    contextParts: [
      { id: "system", label: "System prompt", tokens: 4_000 },
      { id: "toolResults", label: "Tool outputs", tokens: 12_000 },
      { id: "conversation", label: "Conversation", tokens: 27_000 },
    ],
  }] as unknown as FactoryLane["stageRuns"];
  const element = new FactoryAgentLoopElement();
  element.lane = lane;
  element.decisions = [];
  element.now = Date.parse(AT);

  const card = markup(element.render());
  assert.match(card, /data-testid="factory-al-ctx-badge"[\s\S]{0,400}?>22% ctx</u, "the pill reads the attempt's own share of its window");
  assert.match(card, />68K</u, "and the card's token figure stays what the attempt spent");
  assert.doesNotMatch(card, /data-testid="factory-al-context-popover"/u, "the popover opens on hover");

  (element as unknown as { hoveredContextStepId: string }).hoveredContextStepId = "verify";
  const popover = markup(element.render());
  assert.match(popover, /data-testid="factory-al-context-popover"/u);
  assert.match(popover, /22% · 43K \/ 200K/u, "it names the used tokens and the window the attempt reported");
  assert.match(popover, /factory-cw__dot--system[\s\S]{0,120}?System prompt[\s\S]{0,80}?4K/u);
  assert.match(popover, /factory-cw__dot--toolResults[\s\S]{0,120}?Tool outputs[\s\S]{0,80}?12K/u);
  assert.match(popover, /factory-cw__dot--conversation[\s\S]{0,120}?Conversation[\s\S]{0,80}?27K/u);
  assert.doesNotMatch(popover, /Files &amp; outputs|Files & outputs/u, "no invented category is drawn");
  // The footer labels the attempt's spend as processed tokens and draws the split it carries.
  assert.match(popover, /68K processed · 88% cached/u);
  assert.match(popover, /data-testid="factory-al-token-breakdown"/u);
  assert.match(popover, /Fresh input<\/dt>[\s\S]{0,40}?4K/u);
  assert.match(popover, /Cache read<\/dt>[\s\S]{0,40}?60K/u);
  assert.match(popover, /Output<\/dt>[\s\S]{0,40}?2K/u);
  assert.match(popover, /Cache write<\/dt>[\s\S]{0,40}?2K/u);
});

test("the total-cost popover draws the lane's processed-token split and the header labels it processed", () => {
  const lane = makeLane();
  lane.totalTokens = 225_000;
  lane.totalInputTokens = 13_500;
  lane.totalOutputTokens = 7_500;
  lane.totalCacheReadTokens = 200_500;
  lane.totalCacheWriteTokens = 3_500;
  lane.costUsd = 0.42;
  const element = new FactoryAgentLoopElement();
  element.lane = lane;
  element.decisions = [];
  element.now = Date.parse(AT);

  const closed = markup(element.render());
  assert.match(closed, /225K processed/u, "the header labels the lane total as processed tokens");
  assert.doesNotMatch(closed, /data-testid="factory-al-total-token-breakdown"/u, "the popover opens on hover");

  (element as unknown as { hoveredCostHeader: boolean }).hoveredCostHeader = true;
  const open = markup(element.render());
  assert.match(open, /data-testid="factory-al-total-token-breakdown"/u);
  assert.match(open, /225K processed · 89% cached/u);
  assert.match(open, /Fresh input<\/dt>[\s\S]{0,40}?13\.5K/u);
  assert.match(open, /Cache read<\/dt>[\s\S]{0,40}?201K/u);
  assert.match(open, /Output<\/dt>[\s\S]{0,40}?7\.5K/u);
  assert.match(open, /Cache write<\/dt>[\s\S]{0,40}?3\.5K/u);
});

test("a step whose attempt reported no context draws no % ctx pill and no popover", () => {
  const element = new FactoryAgentLoopElement();
  element.lane = makeLane();
  element.decisions = [];
  element.now = Date.parse(AT);
  const card = markup(element.render());
  assert.doesNotMatch(card, /data-testid="factory-al-ctx-badge"/u, "no pill for an attempt that reported no context");
  assert.doesNotMatch(card, /% ctx/u);
  assert.doesNotMatch(card, /% context/u);

  // The pill is the popover's only opener: a hover left over from another step draws nothing without a report.
  (element as unknown as { hoveredContextStepId: string }).hoveredContextStepId = "verify";
  assert.doesNotMatch(markup(element.render()), /data-testid="factory-al-context-popover"/u);
});
