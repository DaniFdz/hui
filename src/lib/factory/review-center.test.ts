/** Tests for the Decisions card view model: queue order (open only, priority then age), questionnaire mapping with
 * option-bound previews, preview resolution (shared default, option override), and structured answer payloads. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { FactoryDecision } from "../../api/schema/factory.ts";
import {
  buildDecisionAnswer,
  buildDecisionOptionAnswer,
  decisionQuestionnaire,
  focusedReviewSelection,
  optionIdForReplies,
  primaryApproveOption,
  primaryRejectOption,
  queueDecisionItems,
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
  assert.equal(item.previewFields.previewImage, "data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E", "the shared proof carries its image field");
  assert.equal(item.headerLabel, "hui · Refactor auth · implement · loop 1");

  const prompt = decisionQuestionnaire(item);
  assert.equal(prompt.id, "factory-decision-d-1");
  assert.equal(prompt.method, "questionnaire");
  assert.equal(prompt.questions.length, 1);
  assert.equal(prompt.questions[0]!.options[0]!.previewHtml, "<p>Approve proof</p>");
  assert.equal(prompt.questions[0]!.options[1]!.description, "Do not merge yet");
});

test("a question option carries its own proof or inherits its decision option's, while the shared proof stays on the item", () => {
  const item = toReviewDecisionItem(makeDecision({
    preview: "Shared **markdown** proof",
    previewVideo: "data:video/mp4;base64,AAAA",
    options: [
      { id: "approve", label: "Approve", recommended: true, previewVideo: "data:video/mp4;base64,BBBB" },
      { id: "reject", label: "Reject", previewImage: "data:image/png;base64,AAAA" },
    ],
    questions: [{
      header: "Decision",
      question: "Which way?",
      multiSelect: false,
      input: "options",
      options: [{ label: "Approve" }, { label: "Reject", preview: "**Reject proof**" }],
    }],
  }));
  const prompt = decisionQuestionnaire(item);
  const approve = prompt.questions[0]!.options.find((option) => option.label === "Approve")!;
  assert.equal(approve.previewVideo, "data:video/mp4;base64,BBBB", "an option without its own preview inherits the decision option's");
  const reject = prompt.questions[0]!.options.find((option) => option.label === "Reject")!;
  assert.equal(reject.preview, "**Reject proof**", "an option's own preview is kept");
  assert.equal(reject.previewImage, undefined, "the decision option's proof never overwrites an option's own fields");
  assert.equal(item.previewFields.previewVideo, "data:video/mp4;base64,AAAA", "the shared proof stays on the item for the card");
});

test("the recommended option leads its options question even when authored later", () => {
  const item = toReviewDecisionItem(makeDecision({
    options: [
      { id: "reject", label: "Reject" },
      { id: "approve", label: "Approve", recommended: true },
    ],
    questions: [{
      header: "Decision",
      question: "Which way?",
      multiSelect: false,
      input: "options",
      options: [{ label: "Reject" }, { label: "Approve" }],
    }],
  }));
  const prompt = decisionQuestionnaire(item);
  assert.deepEqual(prompt.questions[0]!.options.map((option) => option.label), ["Approve", "Reject"]);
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
  const multiSelect = makeDecision({
    questions: [{ header: "Decision", question: "Pick any?", multiSelect: true, input: "options", options: [{ label: "Approve" }, { label: "Reject" }] }],
  });
  assert.equal(optionIdForReplies(multiSelect, [{ selected: ["Approve"] }]), undefined, "a multi-select question names no single option id");

  assert.equal(
    optionIdForReplies(makeDecision({ options: [{ id: "one", label: "Approve" }, { id: "two", label: "Approve" }] }), [{ selected: ["Approve"] }]),
    undefined,
    "two options with the same label leave the pick ambiguous",
  );

  const optionAnswer = buildDecisionOptionAnswer(decision, "reject");
  assert.deepEqual(optionAnswer, { optionId: "reject", answers: [{ header: "Decision", selected: ["Reject"] }] });
  assert.equal(buildDecisionOptionAnswer(decision, "ghost"), undefined);

  const multiQuestion = makeDecision({
    questions: [
      { header: "Decision", question: "Which way?", multiSelect: false, input: "options", options: [{ label: "Approve" }, { label: "Reject" }] },
      { header: "Steer", question: "Anything else?", multiSelect: false, input: "text", options: [] },
    ],
  });
  assert.deepEqual(buildDecisionOptionAnswer(multiQuestion, "reject"), { optionId: "reject" }, "a multi-question card records only the option pick, never a synthesized first-question answer");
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

test("a deep link's focused item is selected once it is visible, and never displaces the operator's own choice", () => {
  const visible = [{ id: "dec-1" }, { id: "dec-2" }];
  assert.equal(focusedReviewSelection(visible, " dec-2 ", "dec-1"), "dec-2");
  assert.equal(focusedReviewSelection(visible, "dec-9", "dec-1"), "dec-1", "an item not visible leaves the selection alone");
  assert.equal(focusedReviewSelection(visible, "  ", "dec-1"), "dec-1");
});
