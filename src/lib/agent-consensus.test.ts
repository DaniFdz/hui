import assert from "node:assert/strict";
import { test } from "vitest";
import type { AgentConsensus, SubagentTaskView } from "../api/sessions.ts";
import { consensusGeometry, consensusLinePath, consensusTally, dissentReasons, CONSENSUS_ROW_HEIGHT } from "./agent-consensus.ts";

const at = "2026-12-14T12:00:00.000Z";
const task = (taskId: string, title = taskId): SubagentTaskView => ({
  taskId,
  sessionId: `s-${taskId}`,
  parentSessionId: "parent",
  title,
  status: "running",
  startedAt: at,
  updatedAt: at,
});
const consensus = (overrides: Partial<AgentConsensus> = {}): AgentConsensus => ({
  id: "c1",
  question: "Which fix should we ship?",
  options: [
    { id: "option-1", label: "Add the index", detail: "one migration" },
    { id: "option-2", label: "Paginate the list" },
  ],
  votes: [],
  quorum: 0.5,
  round: 1,
  openedAt: at,
  ...overrides,
});

test("a unique most-picked option above the quorum is the consensus", () => {
  const tasks = [task("a", "Architect"), task("b", "Verifier"), task("c", "Cost agent")];
  const tally = consensusTally(tasks, consensus({
    votes: [
      { agent: "a", option: "option-1" },
      { agent: "b", option: "option-1" },
      { agent: "c", option: "option-2", reason: "Avoids a migration on the hot table" },
    ],
  }));
  assert.equal(tally.total, 3);
  assert.equal(tally.answered, 3);
  assert.deepEqual(Object.fromEntries(tally.counts), { "option-1": 2, "option-2": 1 });
  assert.equal(tally.winner?.id, "option-1");
  assert.equal(tally.hasConsensus, true);
  assert.equal(tally.badge, "2 of 3 agree");
  assert.equal(tally.status, "Round 1 · 3 of 3 answered");
  assert.deepEqual(dissentReasons(tasks, consensus({
    votes: [
      { agent: "a", option: "option-1", reason: "Keeps reads simple" },
      { agent: "b", option: "option-1" },
      { agent: "c", option: "option-2", reason: "Avoids a migration on the hot table" },
    ],
  }), tally), [{ taskId: "c", agent: "Cost agent", optionLabel: "Paginate the list", reason: "Avoids a migration on the hot table" }], "only dissent carries a reason");
});

test("a tie, an unanswered batch or a quorum above the winner's share has no consensus", () => {
  const tasks = [task("a"), task("b")];
  const tied = consensus({ votes: [{ agent: "a", option: "option-1", reason: "Cheaper" }, { agent: "b", option: "option-2", reason: "Safer" }] });
  const tie = consensusTally(tasks, tied);
  assert.equal(tie.hasConsensus, false);
  assert.equal(tie.badge, "No consensus");
  assert.deepEqual(dissentReasons(tasks, tied, tie).map((reason) => reason.agent), ["a", "b"], "with no consensus every given reason shows");

  const unanswered = consensusTally(tasks, consensus());
  assert.equal(unanswered.answered, 0);
  assert.equal(unanswered.badge, "No consensus");
  assert.equal(unanswered.status, "Round 1 · 0 of 2 answered");

  const three = [task("a"), task("b"), task("c")];
  const votes = [{ agent: "a", option: "option-1" }, { agent: "b", option: "option-1" }, { agent: "c", option: "option-2" }];
  assert.equal(consensusTally(three, consensus({ votes, quorum: 0.7 })).hasConsensus, false, "2 of 3 is 0.67, not more than 0.7");
  assert.equal(consensusTally(three, consensus({ votes, quorum: 0.65 })).hasConsensus, true, "more than 0.65 makes it the consensus");
  assert.equal(consensusTally(three, consensus({ votes, round: 2 })).status, "Round 2 · 3 of 3 answered");
});

test("votes from helpers outside the current batch do not change the board, and a changed vote replaces the old one", () => {
  const tasks = [task("a"), task("b")];
  const detached = consensusTally(tasks, consensus({ votes: [{ agent: "old", option: "option-2" }, { agent: "a", option: "option-1" }] }));
  assert.equal(detached.total, 2);
  assert.equal(detached.answered, 1);
  assert.equal(detached.hasConsensus, false, "one of two equals the quorum, which must be exceeded");
  assert.deepEqual(Object.fromEntries(detached.counts), { "option-1": 1, "option-2": 0 });
  const changed = consensusTally(tasks, consensus({ votes: [{ agent: "a", option: "option-1" }, { agent: "a", option: "option-2" }, { agent: "b", option: "option-2" }] }));
  assert.equal(changed.answered, 2, "one latest vote per helper");
  assert.deepEqual(Object.fromEntries(changed.counts), { "option-1": 0, "option-2": 2 });
  assert.equal(changed.winner?.id, "option-2");
});

test("the board centers both lists on fixed rows so the connectors line up", () => {
  const geometry = consensusGeometry(3, 2);
  assert.equal(geometry.rows, 3);
  assert.equal(geometry.height, 3 * CONSENSUS_ROW_HEIGHT);
  assert.deepEqual([0, 1, 2].map(geometry.agentY), [17, 51, 85]);
  assert.deepEqual([0, 1].map(geometry.optionY), [34, 68]);
  assert.equal(consensusLinePath(0, 1, geometry), "M 0 17 C 35 17 65 68 100 68");
  assert.equal(consensusLinePath(2, 0, geometry), "M 0 85 C 35 85 65 34 100 34");
  assert.equal(consensusGeometry(2, 4).height, 4 * CONSENSUS_ROW_HEIGHT);
});
