/**
 * `<hui-factory-review-center>` in Node: a failed answer commit brings the still-open card back to the queue and it
 * stays answerable, while an answer request in flight and a settled decision stay hidden. No DOM: the element's
 * templates are read and its bound handlers called directly.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { FactoryDecision } from "../api/schema/factory.ts";
import type { QuestionResponse } from "../api/sessions.ts";
import { FactoryReviewCenterElement } from "./factory-review-center.ts";

/** The markup a Lit template draws, without a DOM. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (typeof value === "symbol" || value === null || value === undefined || value === false) return "";
  if (typeof value !== "object") return String(value);
  const template = value as { strings?: readonly string[]; values?: readonly unknown[] };
  if (template.strings && template.values) return template.strings.map((part, index) => part + markup(template.values?.[index])).join("");
  return template.values ? markup(template.values) : "";
}

/** Every value bound to a static part ending with `part`, such as `.onAnswer=`, in drawing order. */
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

function makeDecision(overrides: Partial<FactoryDecision> = {}): FactoryDecision {
  return {
    id: "d-1",
    laneId: "lane-1",
    stageId: "implement",
    loop: 1,
    kind: "escalation",
    priority: 10,
    header: { project: "hui", lane: "Lane", stage: "implement", loop: 1 },
    impact: { headline: "Decision?", detail: "Pick one." },
    whatChanged: "Changed.",
    whyBlocked: "Blocked.",
    recommendation: "Go.",
    questions: [{
      header: "Decision",
      question: "Which way?",
      multiSelect: false,
      input: "options",
      options: [{ label: "Go" }],
    }],
    options: [{ id: "go", label: "Go", recommended: true }],
    status: "open",
    createdAt: "2026-12-17T10:00:00Z",
    ...overrides,
  };
}

/** Run the element's update hook for the properties Lit would report as changed. */
function willUpdate(element: FactoryReviewCenterElement, keys: readonly string[]): void {
  (element as unknown as { willUpdate(changed: Map<string, unknown>): void })
    .willUpdate(new Map(keys.map((key) => [key, undefined])));
}

const onAnswerOf = (element: FactoryReviewCenterElement): ((response: QuestionResponse) => void) =>
  bound(element.render(), ".onAnswer=")[0] as (response: QuestionResponse) => void;

test("a failed answer commit leaves the still-open card visible and answerable", () => {
  const element = new FactoryReviewCenterElement();
  const commits: Array<{ id: string; answer: unknown }> = [];
  element.decisions = [makeDecision()];
  element.busyIds = new Set();
  element.onCommitAnswer = (id, answer) => { commits.push({ id, answer }); };
  willUpdate(element, ["decisions"]);
  assert.match(markup(element.render()), /data-testid="factory-decision-card"/u);

  onAnswerOf(element)({ answers: [{ selected: ["Go"] }] });
  assert.doesNotMatch(markup(element.render()), /data-testid="factory-decision-card"/u, "the undo window hides the queued card");
  element.flushPending();
  assert.equal(commits.length, 1);
  assert.deepEqual(commits[0], { id: "d-1", answer: { optionId: "go", answers: [{ header: "Decision", selected: ["Go"] }] } });

  // The controller sets the card busy for the answer request, then clears it when the POST fails.
  element.busyIds = new Set(["d-1"]);
  willUpdate(element, ["busyIds"]);
  assert.doesNotMatch(markup(element.render()), /factory-decision-card/u, "the committing card stays hidden while the answer is in flight");
  element.busyIds = new Set();
  willUpdate(element, ["busyIds"]);
  const restored = markup(element.render());
  assert.match(restored, /data-testid="factory-decision-card"/u, "a failed commit shows the still-open card again");
  assert.match(restored, /data-decision-id=d-1/u);

  onAnswerOf(element)({ answers: [{ selected: ["Go"] }] });
  element.flushPending();
  assert.equal(commits.length, 2, "the restored card accepts another answer");
});

test("a settled answer stays hidden once its request finishes", () => {
  const element = new FactoryReviewCenterElement();
  element.decisions = [makeDecision()];
  element.busyIds = new Set();
  element.onCommitAnswer = () => undefined;
  willUpdate(element, ["decisions"]);
  onAnswerOf(element)({ answers: [{ selected: ["Go"] }] });
  element.flushPending();
  element.busyIds = new Set(["d-1"]);
  willUpdate(element, ["busyIds"]);
  assert.doesNotMatch(markup(element.render()), /factory-decision-card/u);

  // On success the controller merges the answered decision and the open-only queue drops it.
  element.busyIds = new Set();
  element.decisions = [makeDecision({ status: "answered" })];
  willUpdate(element, ["busyIds", "decisions"]);
  assert.doesNotMatch(markup(element.render()), /factory-decision-card/u, "an answered decision is not drawn");
});
