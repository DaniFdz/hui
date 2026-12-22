/**
 * `<hui-factory-agent-loop>` in Node: the node inspector's Decision section reads an answered card through the same
 * structured `answers` the questionnaire-backed Decisions card records, and falls back to the option or text reply of
 * a plain card. No DOM: the element's templates are read directly.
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
