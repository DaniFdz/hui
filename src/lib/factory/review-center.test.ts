/** Tests for the Decisions card view model: queue order (open only, priority then age), questionnaire mapping with
 * option-bound previews, preview resolution (shared default, option override), and structured answer payloads. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { FactoryDecision } from "../../api/schema/factory.ts";
import {
  buildDecisionAnswer,
  buildDecisionOptionAnswer,
  decisionQuestionnaire,
  optionIdForReplies,
  primaryApproveOption,
  primaryRejectOption,
  queueDecisionItems,
  resolveDecisionPreview,
  toReviewDecisionItem,
} from "./review-center.ts";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 17, 10, minute)).toISOString();

function makeDecision(overrides: Partial<FactoryDecision> = {}): FactoryDecision {
  return {
    id: "d-1",
    laneId: "lane-1",
    stageId: "implement",
    loop: 1,
    kind: "escalation",
    priority: 10,
    header: { project: "hui", lane: "Refactor auth", stage: "implement", loop: 1 },
    impact: { headline: "Drop legacy token column", detail: "Requires downtime on large tables." },
    whatChanged: "Migrated the token table.",
    whyBlocked: "Two migrations cannot run one after another.",
    recommendation: "Keep the old reader one release longer.",
    preview: "**Shared proof**",
    questions: [{
      header: "Decision",
      question: "Which way?",
      multiSelect: false,
      input: "options",
      options: [
        { label: "Approve", description: "Keep the old reader", previewHtml: "<p>Approve proof</p>" },
        { label: "Reject", description: "Do not merge yet" },
      ],
    }],
    options: [
      { id: "approve", label: "Approve", recommended: true },
      { id: "reject", label: "Reject" },
    ],
    status: "open",
    createdAt: at(10),
    ...overrides,
  };
}

test("queueDecisionItems keeps open decisions in priority then oldest order and drops settled ones", () => {
  const items = queueDecisionItems([
    makeDecision({ id: "open-low", priority: 5, createdAt: at(1) }),
    makeDecision({ id: "settled", status: "answered", priority: 90 }),
    makeDecision({ id: "open-high-new", priority: 10, createdAt: at(9) }),
    makeDecision({ id: "open-high-old", priority: 10, createdAt: at(2) }),
  ]);
  assert.deepEqual(items.map((item) => item.id), ["open-high-old", "open-high-new", "open-low"]);
});

test("a decision maps its brief, questions, options and shared preview onto the card model", () => {
  const item = toReviewDecisionItem(makeDecision({
    preview: "Sentence one.",
    previewImage: "data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E",
  }));
  assert.equal(item.title, "Drop legacy token column");
  assert.equal(item.whatChanged, "Migrated the token table.");
  assert.equal(item.whyBlocked, "Two migrations cannot run one after another.");
  assert.equal(item.recommendation, "Keep the old reader one release longer.");
  assert.equal(item.preview?.kind, "image", "an image outranks Markdown as the shared preview");
  assert.equal(item.headerLabel, "hui · Refactor auth · implement · loop 1");

  const prompt = decisionQuestionnaire(item);
  assert.equal(prompt.id, "factory-decision-d-1");
  assert.equal(prompt.method, "questionnaire");
  assert.equal(prompt.questions.length, 1);
  assert.equal(prompt.questions[0]!.options[0]!.previewHtml, "<p>Approve proof</p>");
  assert.equal(prompt.questions[0]!.options[1]!.description, "Do not merge yet");
});

test("an option's own proof overrides the shared default, and an option without one keeps the shared proof", () => {
  const item = toReviewDecisionItem(makeDecision({
    preview: "Shared **markdown** proof",
    previewVideo: "data:video/mp4;base64,AAAA",
  }));
  const own = resolveDecisionPreview(item, "Approve");
  assert.equal(own?.preview.kind, "html");
  assert.equal(own?.label, "Approve");
  assert.equal(own?.fromOption, true);

  const shared = resolveDecisionPreview(item, "Reject");
  assert.equal(shared?.preview.kind, "video");
  assert.equal(shared?.fromOption, false);

  const onlyShared = resolveDecisionPreview(item);
  assert.equal(onlyShared?.preview.kind, "video");
});

test("buildDecisionAnswer maps question replies into structured entries and picks the matching option id", () => {
  const decision = makeDecision();
  assert.equal(buildDecisionAnswer(decision, []), undefined);
  assert.equal(buildDecisionAnswer(decision, [{ selected: [], custom: "   " }]), undefined);

  const answer = buildDecisionAnswer(decision, [{ selected: ["Approve"], custom: "  keep it small  " }]);
  assert.deepEqual(answer, {
    optionId: "approve",
    answers: [{ header: "Decision", selected: ["Approve"], custom: "keep it small" }],
  });
  assert.equal(optionIdForReplies(decision, [{ selected: ["Unknown"] }]), undefined);
  assert.equal(optionIdForReplies(makeDecision({ questions: [] }), [{ selected: ["Approve"] }]), undefined);

  const optionAnswer = buildDecisionOptionAnswer(decision, "reject");
  assert.deepEqual(optionAnswer, { optionId: "reject", answers: [{ header: "Decision", selected: ["Reject"] }] });
  assert.equal(buildDecisionOptionAnswer(decision, "ghost"), undefined);
});

test("a multi-question decision sends every answered question and no option id", () => {
  const decision = makeDecision({
    questions: [
      { header: "Scope", question: "Which scope?", multiSelect: true, input: "options", options: [{ label: "Api" }, { label: "Ui" }] },
      { header: "Hours", question: "How many hours?", multiSelect: false, input: "slider", options: [], min: 0, max: 10, step: 1, unit: "h" },
      { header: "Steer", question: "Anything else?", multiSelect: false, input: "text", options: [] },
    ],
  });
  const answer = buildDecisionAnswer(decision, [
    { selected: ["Api", "Ui"] },
    { selected: [], custom: "4" },
    { selected: [], custom: "  Prefer the flag  " },
  ]);
  assert.equal(answer?.optionId, undefined);
  assert.deepEqual(answer, {
    answers: [
      { header: "Scope", selected: ["Api", "Ui"] },
      { header: "Hours", selected: [], custom: "4" },
      { header: "Steer", selected: [], custom: "Prefer the flag" },
    ],
  });
});

test("the Agent Lanes popover picks the recommended approve option and a distinct reject option", () => {
  const decision = makeDecision({
    options: [
      { id: "keep", label: "Keep waiting" },
      { id: "merge", label: "Approve and merge", recommended: true, action: "merge" },
    ],
  });
  assert.equal(primaryApproveOption(decision)?.id, "merge");
  assert.equal(primaryRejectOption(decision)?.id, "keep");
});
