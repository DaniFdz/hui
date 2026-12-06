/**
 * Proves the ablation's decision logic before any model call: the pre-registered prune rule, the median used by
 * it, and the leak audit that separates text present in a prompt from text an agent actually opened. The rule
 * decides which instruction text survives, so it is tested against the cases that would let text survive
 * unearned.
 */
import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { leakAudit } from "./grade.ts";
import { decide, median, report, unread, type Row, type Run } from "./report.ts";

const row = (condition: string, index: number, total: number | undefined, opened: string[] = []): Row => ({
  condition,
  task: "contract",
  index,
  ms: 0,
  ...(total === undefined
    ? { error: "model call failed" }
    : { grade: { automated: [], shape: [], judge: { id: "judge", points: 6, earned: 0 }, total, max: 20 } }),
  leak: { present: ["AGENTS.md", "e2e/AGENTS.md"], opened: ["src/api/backlog.ts", ...opened], openedInstruction: opened },
});

const run = (...rows: Row[]): Run => ({ base: "0123456789abcdef", model: "agent/model", judge: "judge/model", results: rows });

describe("median", () => {
  test("takes the middle of an odd count and the mean of the middle pair of an even one", () => {
    assert.equal(median([3]), 3);
    assert.equal(median([9, 1, 5]), 5);
    assert.equal(median([10, 2, 8, 4]), 6);
  });

  test("is not a number before any replicate was graded", () => {
    assert.equal(Number.isNaN(median([])), true);
  });
});

describe("the pre-registered prune rule", () => {
  test("keeps the smaller text set when nothing is measurably better", () => {
    const decided = decide(run(row("A", 1, 12), row("B", 1, 12), row("C", 1, 12)));
    assert.equal(decided.aOverB, false);
    assert.equal(decided.bOverC, false);
    assert.equal(decided.keep, "C", "equal scores must resolve to the smaller set");
  });

  test("keeps the smaller set when the larger one wins by less than the margin", () => {
    // +1.5 is under the +2.0 the rule demands.
    const decided = decide(run(row("A", 1, 13), row("A", 2, 14), row("A", 3, 13), row("B", 1, 12), row("B", 2, 12), row("B", 3, 12), row("C", 1, 9)));
    assert.equal(decided.aOverB, false);
    assert.equal(decided.keep, "B", "B beat C outright, so B survives even though A did not");
  });

  test("adopts the larger set only past the margin, and only with every replicate at or above the smaller median", () => {
    const decided = decide(run(
      row("A", 1, 15), row("A", 2, 15), row("A", 3, 15),
      row("B", 1, 10), row("B", 2, 10), row("B", 3, 10),
      row("C", 1, 8), row("C", 2, 8), row("C", 3, 8),
    ));
    assert.equal(decided.aOverB, true);
    assert.equal(decided.bOverC, true);
    assert.equal(decided.keep, "A");
  });

  test("rejects B over C when one B replicate falls below C's median, even though B's median is far higher", () => {
    // medians are B 14 and C 8, but the 7 lands under C's median: a set that can be worse is not adopted.
    const decided = decide(run(row("B", 1, 20), row("B", 2, 14), row("B", 3, 7), row("C", 1, 8), row("C", 2, 8), row("C", 3, 8)));
    assert.equal(decided.bOverC, false);
    assert.equal(decided.keep, "C");
  });

  test("falls back to the smaller set while a condition has not run", () => {
    const decided = decide(run(row("A", 1, 18), row("C", 1, 9)));
    assert.equal(decided.aOverB, null);
    assert.equal(decided.bOverC, null);
    assert.equal(decided.keep, "C");
  });

  test("counts a failed replicate as ungraded, not as a zero that could drag a median down", () => {
    const decided = decide(run(row("A", 1, 12), row("B", 1, 12), row("B", 2, undefined), row("C", 1, 4)));
    assert.equal(decided.aOverB, false, "A and B tie at 12");
    assert.equal(decided.bOverC, true, "B's single grade beats C by the margin");
  });
});

describe("the leak audit", () => {
  test("lists the files an agent opened, not the text that only sat in its prompt", () => {
    const transcript = [
      { type: "message_end", message: { role: "assistant", content: [{ type: "toolCall", name: "read", arguments: { path: "src/api/backlog.ts" } }] } },
      { type: "message_end", message: { role: "assistant", content: [{ type: "toolCall", name: "edit", arguments: { path: "server/api/backlog.ts" } }] } },
    ];
    const audit = leakAudit(transcript, ["AGENTS.md", "e2e/AGENTS.md"], ["AGENTS.md", "e2e/AGENTS.md"]);
    assert.deepEqual(audit.opened, ["server/api/backlog.ts", "src/api/backlog.ts"]);
    assert.deepEqual(audit.openedInstruction, [], "auto-loaded text was present but never opened");
  });

  test("records an instruction file the agent did open", () => {
    const transcript = [{ message: { content: [{ type: "toolCall", name: "read", arguments: { path: "./e2e/AGENTS.md" } }] } }];
    const audit = leakAudit(transcript, ["AGENTS.md", "e2e/AGENTS.md"], ["AGENTS.md", "e2e/AGENTS.md"]);
    assert.deepEqual(audit.openedInstruction, ["e2e/AGENTS.md"]);
  });
});

describe("the scorecard", () => {
  test("flags every instruction file no A replicate opened", () => {
    const flagged = unread(run(row("A", 1, 12), row("A", 2, 12), row("A", 3, 12, ["AGENTS.md"])));
    assert.deepEqual(flagged, [
      { path: "AGENTS.md", present: 3, opened: 1 },
      { path: "e2e/AGENTS.md", present: 3, opened: 0 },
    ]);
  });

  test("names the pre-registered rule and the surviving set", () => {
    const markdown = report(run(row("A", 1, 10), row("B", 1, 10), row("C", 1, 10)));
    assert.match(markdown, /B over C: rejected/u);
    assert.match(markdown, /A over B: rejected/u);
    assert.match(markdown, /\*\*Keep: C\*\*/u);
    assert.match(markdown, /never opened in any A replicate/u);
  });
});
