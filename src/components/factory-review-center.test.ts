/**
 * `<hui-factory-review-center>` in Node: a failed answer commit brings the still-open card back to the queue and it
 * stays answerable, while an answer request in flight and a settled decision stay hidden. No DOM: the element's
 * templates are read and its bound handlers called directly.
 */
import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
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

/** A window and document that only hold the listeners the element registers, with a visibility state to set. */
function browserTargets(): { page: EventTarget; doc: EventTarget & { visibilityState: "visible" | "hidden" } } {
  const page = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as "visible" | "hidden" });
  vi.stubGlobal("window", page);
  vi.stubGlobal("document", doc);
  return { page, doc };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function connectedElement(): FactoryReviewCenterElement {
  const element = new FactoryReviewCenterElement();
  // Node has no DOM for Lit to update into: these tests drive the element's own handlers and listeners directly.
  const internal = element as unknown as { requestUpdate: () => void; enableUpdating: () => void };
  internal.requestUpdate = () => undefined;
  internal.enableUpdating = () => undefined;
  element.connectedCallback();
  return element;
}

function queueAnswer(element: FactoryReviewCenterElement): void {
  element.decisions = [makeDecision()];
  element.busyIds = new Set();
  willUpdate(element, ["decisions"]);
  onAnswerOf(element)({ answers: [{ selected: ["Go"] }] });
  assert.match(markup(element.render()).replaceAll("\"", ""), /data-testid=factory-decision-undo/u, "the answer waits in the undo window");
}

const undoOf = (element: FactoryReviewCenterElement): (() => void) =>
  bound(element.render(), "@click=")[0] as () => void;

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

test("pagehide commits a pending answer once with keepalive, and a later disconnect does not commit it again", () => {
  vi.useFakeTimers();
  const { page } = browserTargets();
  const element = connectedElement();
  const commits: Array<{ id: string; answer: unknown; options: unknown }> = [];
  element.onCommitAnswer = (id, answer, options) => { commits.push({ id, answer, options }); };
  queueAnswer(element);

  page.dispatchEvent(new Event("pagehide"));
  assert.equal(commits.length, 1, "pagehide commits the pending answer");
  assert.deepEqual(commits[0], {
    id: "d-1",
    answer: { optionId: "go", answers: [{ header: "Decision", selected: ["Go"] }] },
    options: { keepalive: true },
  });
  assert.equal(vi.getTimerCount(), 0, "the undo timer is cleared once the answer commits");

  element.disconnectedCallback();
  assert.equal(commits.length, 1, "a disconnect after pagehide does not send the answer twice");
});

test("a hidden page commits a pending answer once with keepalive, and a visible page leaves it queued", () => {
  vi.useFakeTimers();
  const { doc } = browserTargets();
  const element = connectedElement();
  const commits: Array<{ id: string; answer: unknown; options: unknown }> = [];
  element.onCommitAnswer = (id, answer, options) => { commits.push({ id, answer, options }); };
  queueAnswer(element);

  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(commits.length, 0, "visibilitychange while visible commits nothing");
  assert.equal(vi.getTimerCount(), 1, "the undo timer is still waiting");

  doc.visibilityState = "hidden";
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(commits.length, 1, "a hidden page commits the pending answer");
  assert.deepEqual(commits[0]?.options, { keepalive: true });
  assert.equal(vi.getTimerCount(), 0, "the undo timer is cleared once the answer commits");

  element.disconnectedCallback();
  assert.equal(commits.length, 1, "a later disconnect does not send the answer again");
});

test("an undo before pagehide cancels the answer and nothing is committed on a disconnect", () => {
  vi.useFakeTimers();
  const { page } = browserTargets();
  const element = connectedElement();
  const commits: unknown[] = [];
  element.onCommitAnswer = (id, answer) => { commits.push({ id, answer }); };
  queueAnswer(element);

  undoOf(element)();
  assert.equal(vi.getTimerCount(), 0, "undo clears the undo timer");
  page.dispatchEvent(new Event("pagehide"));
  element.disconnectedCallback();
  assert.deepEqual(commits, [], "an undone answer is never committed");
});

test("an unmount commits a pending answer once with keepalive, so leaving the page loses nothing", () => {
  vi.useFakeTimers();
  browserTargets();
  const element = connectedElement();
  const commits: Array<{ id: string; answer: unknown; options: unknown }> = [];
  element.onCommitAnswer = (id, answer, options) => { commits.push({ id, answer, options }); };
  queueAnswer(element);

  element.disconnectedCallback();
  assert.equal(commits.length, 1, "an unmount commits the pending answer");
  assert.deepEqual(commits[0]?.options, { keepalive: true }, "with keepalive so the navigation does not drop it");
  assert.equal(vi.getTimerCount(), 0, "the undo timer is cleared once the answer commits");

  element.disconnectedCallback();
  assert.equal(commits.length, 1, "a second disconnect commits nothing again");
});
