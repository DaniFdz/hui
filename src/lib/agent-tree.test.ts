import assert from "node:assert/strict";
import { test } from "vitest";
import type { CoordinationSnapshot } from "../api/schema/coordination.ts";
import type { SessionGroup, SessionView } from "../api/schema/sessions.ts";
import { buildAgentForest, forestTotals, formatCompactDuration, sessionAgentTree } from "./agent-tree.ts";

function session(id: string, overrides: Partial<SessionView> = {}): SessionView {
  return {
    id,
    title: id,
    group: "HUI",
    cwd: "/repo",
    displayCwd: "/repo",
    tool: "pi",
    status: "idle",
    createdAt: "2026-12-14T10:00:00.000Z",
    updatedAt: "2026-12-14T10:01:00.000Z",
    ...overrides,
  };
}

function groups(...sessions: SessionView[]): SessionGroup[] {
  return [{ label: "HUI", sessions }];
}

test("connects bots to their created sessions and sessions to nested subagents with rolled-up counts", () => {
  const chief = session("bot-chief", {
    title: "Chief of Staff",
    bot: { id: "chief", handle: "chief-of-staff", name: "Chief of Staff" },
    status: "idle",
  });
  const prLead = session("lead-1", {
    title: "Motion polish PR",
    createdBy: { id: "chief", handle: "chief-of-staff", name: "Chief of Staff" },
    status: "running",
    model: "claude-sonnet",
  });
  const explorer = session("sub-1", {
    title: "explore-styles",
    parentId: "lead-1",
    status: "idle",
    subagent: {
      taskId: "t1",
      label: "explore-styles",
      status: "completed",
      startedAt: "2026-12-14T10:00:00.000Z",
      updatedAt: "2026-12-14T10:00:12.000Z",
      endedAt: "2026-12-14T10:00:12.000Z",
    },
  });
  const worker = session("sub-2", {
    title: "apply-edits",
    parentId: "lead-1",
    status: "waiting",
    subagent: {
      taskId: "t2",
      label: "apply-edits",
      status: "running",
      startedAt: "2026-12-14T10:00:15.000Z",
      updatedAt: "2026-12-14T10:00:30.000Z",
    },
  });
  const nested = session("sub-3", {
    title: "verify-css",
    parentId: "sub-2",
    status: "error",
  });

  const board: CoordinationSnapshot = {
    revision: 1,
    asks: [],
    counts: { needsYou: 1, openPlans: 0, openQuestions: 1, inFlight: 1, ready: 0 },
    groups: [{
      group: "HUI",
      revision: 1,
      revisions: [],
      openAsks: 1,
      sessions: [{
        sessionId: "lead-1",
        title: "Motion polish PR",
        group: "HUI",
        state: "executing",
        prLabel: "#671",
        prUrl: "https://github.com/DaniFdz/hui/pull/671",
        dependsOn: ["dep-1"],
        files: [],
        contractRev: 1,
        appliedRev: 1,
        supervisorAttempts: 0,
        supervisorBudget: 3,
        autoAnsweredCount: 0,
        driver: "supervisor",
        updatedAt: "2026-12-14T10:01:00.000Z",
      }],
    }],
  };

  const forest = buildAgentForest(groups(chief, prLead, explorer, worker, nested), board);
  assert.equal(forest.length, 1, "all sessions connect under the Chief of Staff bot");
  const root = forest[0]!;
  assert.equal(root.kind, "bot");
  assert.deepEqual(root.rollup, { total: 5, active: 1, waiting: 1, failed: 1 });
  assert.equal(root.children.length, 1);
  assert.equal(root.children[0]!.edge, "created-by-bot");
  assert.deepEqual(root.children[0]!.coordination, {
    state: "executing",
    prLabel: "#671",
    prUrl: "https://github.com/DaniFdz/hui/pull/671",
    dependsOnCount: 1,
  });
  assert.equal(root.children[0]!.children[0]!.session.id, "sub-2", "waiting/failed branch sorts ahead of completed sibling");
  assert.equal(root.children[0]!.children[0]!.children[0]!.session.id, "sub-3");
  assert.deepEqual(forestTotals(forest), { total: 5, active: 1, waiting: 1, failed: 1 });

  const subtree = sessionAgentTree(groups(chief, prLead, explorer, worker, nested), "sub-3", board);
  assert.equal(subtree?.session.id, "bot-chief", "lookup from a deep subagent walks up to the bot root");
});

test("handles parent cycles safely without infinite recursion or silently dropping cyclic sessions", () => {
  const a = session("a", { parentId: "b", status: "running" });
  const b = session("b", { parentId: "a", status: "idle" });
  const subtree = sessionAgentTree(groups(a, b), "a");
  assert.equal(subtree?.rollup.total, 2);
  const forest = buildAgentForest(groups(a, b));
  assert.equal(forest.length, 1, "cyclic component is promoted rather than dropped");
  assert.equal(forestTotals(forest).total, 2);
});

test("onlyActiveOrConnected hides quiet standalone sessions while keeping bots and active work", () => {
  const quiet = session("quiet-1", { status: "idle" });
  const busy = session("busy-1", { status: "running" });
  const bot = session("bot-1", { status: "idle", bot: { id: "b1", handle: "bot", name: "Bot" } });
  const forest = buildAgentForest(groups(quiet, busy, bot), undefined, { onlyActiveOrConnected: true });
  assert.deepEqual(forest.map((n) => n.session.id), ["busy-1", "bot-1"]);
});

test("formatCompactDuration formats milliseconds, seconds, minutes and hours", () => {
  assert.equal(formatCompactDuration(420), "420ms");
  assert.equal(formatCompactDuration(12_400), "12s");
  assert.equal(formatCompactDuration(194_000), "3m 14s");
  assert.equal(formatCompactDuration(3_900_000), "1h 5m");
});
