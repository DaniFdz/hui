/** What a stage attempt's own session reported about its context window, and the join that hands a lane's live
 * sessions to its running attempts: the mapping from `RuntimeUsage` to the report a stage run keeps, and the one
 * session-to-attempt join the Agent Crew and a lane's live projection share. */
import assert from "node:assert/strict";
import { test } from "vitest";

import type { RuntimeUsage } from "../api/session-events.ts";
import { joinAttemptSessions, stageRunContext } from "./context.ts";
import { FACTORY_CONTEXT_LABEL_LIMIT, FACTORY_CONTEXT_PART_LIMIT } from "./state-machine.ts";
import type { FactoryLane } from "./state-machine.ts";

function usage(overrides: Partial<RuntimeUsage> = {}): RuntimeUsage {
  return {
    contextTokens: 43_000,
    contextWindow: 200_000,
    percent: 21.5,
    inputTokens: 1_200,
    outputTokens: 300,
    costUsd: null,
    ...overrides,
  };
}

test("a session's own measurement maps to the report a stage run keeps, with HUI's labels", () => {
  const report = stageRunContext(usage({
    breakdown: [
      { id: "system", tokens: 4_000 },
      { id: "tools", tokens: 9_000, count: 14 },
      { id: "toolResults", tokens: 12_000, count: 6 },
      { id: "conversation", tokens: 18_000, count: 22 },
      { id: "summary", tokens: 0 },
      { id: "memory", tokens: 1_000 },
    ],
  }));
  assert.deepEqual(report, {
    contextUsed: 43_000,
    contextWindow: 200_000,
    contextParts: [
      { id: "system", label: "System prompt", tokens: 4_000 },
      { id: "tools", label: "Tool definitions", tokens: 9_000 },
      { id: "toolResults", label: "Tool outputs", tokens: 12_000 },
      { id: "conversation", label: "Conversation", tokens: 18_000 },
      { id: "memory", label: "Memory view", tokens: 1_000 },
    ],
  }, "the labels are the chat Context Window card's own, and a part with no tokens is left out");
});

test("a session that measured no context reports nothing, never a substitute", () => {
  assert.equal(stageRunContext(undefined), undefined);
  assert.equal(stageRunContext(usage({ contextTokens: null })), undefined, "no measurement is no report");
  assert.equal(stageRunContext(usage({ contextWindow: 0 })), undefined, "a model with no window is no report");
  assert.equal(stageRunContext(usage({ contextWindow: -1 })), undefined);
  assert.equal(stageRunContext(usage({ contextTokens: Number.NaN })), undefined);
  const noBreakdown = stageRunContext(usage());
  assert.deepEqual(noBreakdown, { contextUsed: 43_000, contextWindow: 200_000, contextParts: [] });
});

test("a report's parts and labels are bounded", () => {
  const parts: RuntimeUsage["breakdown"] = Array.from({ length: FACTORY_CONTEXT_PART_LIMIT + 4 }, () => ({ id: "tools" as const, tokens: 100 }));
  const report = stageRunContext(usage({ breakdown: parts }));
  assert.equal(report?.contextParts.length, FACTORY_CONTEXT_PART_LIMIT);
  assert.ok((report?.contextParts[0]?.label.length ?? 0) <= FACTORY_CONTEXT_LABEL_LIMIT);
});

test("a lane's live sessions join its running attempts through one rule, a session at most once", () => {
  const lane = {
    cwd: "/worktrees/a",
    worktree: { path: "/worktrees/a-checkout", branch: "factory/a", repository: "hui" },
  } as Pick<FactoryLane, "cwd" | "worktree">;
  const sessions = [
    { id: "sess-implement", cwd: "/worktrees/a-checkout/src", title: "factory-implement · lane-a" },
    { id: "sess-verify", cwd: "/worktrees/a", title: "Something else" },
    { id: "sess-elsewhere", cwd: "/worktrees/other", title: "factory-verify" },
  ];
  const open = [
    { skill: "factory-verify", row: "verify" },
    { skill: "factory-implement", row: "implement" },
  ];
  const joins = joinAttemptSessions(lane, open, sessions);
  assert.deepEqual(joins.map((each) => [each.row, each.session.id]), [
    ["implement", "sess-implement"],
    ["verify", "sess-verify"],
  ], "a session joins the attempt whose skill its title names, else the newest open one, and never leaves its directory");
  assert.ok(joins.every((each) => each.session.id !== "sess-elsewhere"));

  // A session another attempt already took, or the lane's own leader, is handed to nobody.
  const taken = new Set(["sess-implement"]);
  const second = joinAttemptSessions(lane, open, sessions, taken);
  assert.deepEqual(second.map((each) => [each.row, each.session.id]), [
    ["verify", "sess-verify"],
  ], "a taken session is skipped, and the attempt it would have taken gets nothing rather than a second session");
  assert.equal(joinAttemptSessions(lane, [{ skill: "factory-implement", row: "implement" }], sessions, new Set(["sess-implement", "sess-verify"]))
    .length, 0, "no session in the checkout is left to join");
});
