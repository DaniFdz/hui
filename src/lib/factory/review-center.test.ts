/** Tests for the pure Review Center view model: fallback risk/type derivation, risk-then-age sorting, filtering,
 * SLA aging tones, flagged-span collection, diff line parsing, and Approve/Reject answer payloads. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { FactoryDecision } from "../../api/schema/factory.ts";
import {
  REVIEW_SLA_MS,
  buildApproveAnswer,
  buildRejectAnswer,
  filterReviewItems,
  focusedReviewSelection,
  formatWaitAge,
  parseUnifiedDiffLines,
  reviewSlaTone,
  sortReviewItems,
  toReviewCenterItem,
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
    evidence: [],
    options: [
      { id: "approve", label: "Approve", recommended: true },
      { id: "reject", label: "Reject" },
    ],
    status: "open",
    createdAt: at(10),
    ...overrides,
  };
}

test("toReviewCenterItem derives risk, type, and flags with fallback when rich metadata is absent", () => {
  const legacy = toReviewCenterItem(makeDecision({ priority: 5, kind: "review" }));
  assert.equal(legacy.risk, "medium");
  assert.equal(legacy.type, "Review");
  assert.equal(legacy.unsure, false);

  const rich = toReviewCenterItem(makeDecision({
    risk: "high",
    confidence: 0.55,
    type: "Migration",
    fields: [{ label: "Amount", value: [{ text: "$184.00", note: "Includes shipping.", source: "Policy §4" }] }],
    steps: [{ title: "Revoke old key", tool: "Stripe", flag: { text: "Revoke old key", note: "Wait 15m for deploys." } }],
  }));
  assert.equal(rich.risk, "high");
  assert.equal(rich.unsure, true);
  assert.equal(rich.flags.length, 2);
});

test("sortReviewItems orders high risk first then oldest, and filterReviewItems narrows by high/unsure", () => {
  const lowOld = toReviewCenterItem(makeDecision({ id: "low-old", risk: "low", createdAt: at(1) }));
  const highNew = toReviewCenterItem(makeDecision({ id: "high-new", risk: "high", createdAt: at(20), confidence: 0.9 }));
  const highOld = toReviewCenterItem(makeDecision({ id: "high-old", risk: "high", createdAt: at(5), confidence: 0.5 }));
  const sorted = sortReviewItems([lowOld, highNew, highOld]);
  assert.deepEqual(sorted.map((item) => item.id), ["high-old", "high-new", "low-old"]);
  assert.deepEqual(filterReviewItems(sorted, "high").map((item) => item.id), ["high-old", "high-new"]);
  assert.deepEqual(filterReviewItems(sorted, "unsure").map((item) => item.id), ["high-old"]);
});

test("SLA tone turns amber at 75% and red past 100%, and formatWaitAge formats compact ages", () => {
  assert.equal(reviewSlaTone(10 * 60_000, REVIEW_SLA_MS), "ok");
  assert.equal(reviewSlaTone(23 * 60_000, REVIEW_SLA_MS), "warn");
  assert.equal(reviewSlaTone(31 * 60_000, REVIEW_SLA_MS), "danger");
  assert.equal(formatWaitAge(30_000), "<1m");
  assert.equal(formatWaitAge(14 * 60_000), "14m");
  assert.equal(formatWaitAge(125 * 60_000), "2h 5m");
});

test("Approve and Reject payload builders map onto primary options and preserve edits/reasons", () => {
  const d = makeDecision();
  assert.deepEqual(buildApproveAnswer(d), { optionId: "approve" });
  assert.deepEqual(buildApproveAnswer(d, "Use online migration"), { optionId: "approve", text: "Use online migration" });
  assert.deepEqual(buildRejectAnswer(d, "Risky change", "No backfill"), { optionId: "reject", text: "Rejected (Risky change: No backfill)" });
});

test("parseUnifiedDiffLines tracks line numbers across hunks, additions and deletions", () => {
  const lines = parseUnifiedDiffLines("@@ -38,3 +38,4 @@\n const a = 1;\n-if (!a) return;\n+if (!a) throw new Error();\n+log(a);", 38);
  assert.equal(lines[0]?.kind, "hunk");
  assert.equal(lines[1]?.lineNo, 38);
  assert.equal(lines[2]?.kind, "del");
  assert.equal(lines[3]?.kind, "add");
  assert.equal(lines[3]?.lineNo, 39);
});

test("a deep link's focused item is selected once it is visible, and never displaces the operator's own choice", () => {
  const visible = [{ id: "dec-1" }, { id: "dec-2" }];
  assert.equal(focusedReviewSelection(visible, " dec-2 ", "dec-1"), "dec-2");
  assert.equal(focusedReviewSelection(visible, "dec-9", "dec-1"), "dec-1", "an item not visible leaves the selection alone");
  assert.equal(focusedReviewSelection(visible, "  ", "dec-1"), "dec-1");
});
