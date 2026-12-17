import assert from "node:assert/strict";
import { test } from "vitest";
import type { CoordinationSnapshot } from "../api/schema/coordination.ts";
import type { SessionGroup, SessionView } from "../api/schema/sessions.ts";
import { buildAgentForest, forestTotals, formatCompactDuration, pruneFinishedForest, pruneFocusedTree, sessionAgentTree, sessionHasLiveWork } from "./agent-tree.ts";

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
  assert.deepEqual(subtree?.rollup, { total: 4, active: 1, waiting: 1, failed: 1 }, "the lineage counts only the nodes it draws");
  const lead = subtree?.children[0];
  assert.equal(lead?.session.id, "lead-1", "the bot keeps only the child on the way to the focus");
  assert.equal(lead?.edge, "created-by-bot");
  assert.equal(lead?.depth, 1);
  assert.deepEqual(lead?.children.map((child) => child.session.id), ["sub-2"], "the finished explorer sibling is left out");
  assert.equal(lead?.children[0]?.children[0]?.session.id, "sub-3");
  assert.equal(lead?.children[0]?.children[0]?.depth, 3);
  assert.equal(lead?.children[0]?.children[0]?.edge, "subagent");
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

test("the focused lineage leaves out a bot's other sessions while a bot's own chat keeps every session it started", () => {
  const chief = session("bot-chief", { title: "Chief of Staff", bot: { id: "chief", handle: "chief-of-staff", name: "Chief of Staff" } });
  const lead = session("lead-1", { createdBy: { id: "chief", handle: "chief-of-staff", name: "Chief of Staff" }, status: "running" });
  const sibling = session("lead-2", { createdBy: { id: "chief", handle: "chief-of-staff", name: "Chief of Staff" }, status: "running" });
  const helper = session("sub-1", { parentId: "lead-1", status: "waiting" });
  const all = groups(chief, lead, sibling, helper);

  const focused = sessionAgentTree(all, "lead-1");
  assert.equal(focused?.session.id, "bot-chief", "the bot stays as the root of the branch");
  assert.deepEqual(focused?.children.map((node) => node.session.id), ["lead-1"], "the sibling the bot started is left out");
  assert.deepEqual(focused?.children[0]?.children.map((node) => node.session.id), ["sub-1"], "the focus keeps its own subagents");
  assert.equal(focused?.children[0]?.kind, "agent");
  assert.equal(focused?.children[0]?.edge, "created-by-bot");
  assert.equal(focused?.children[0]?.children[0]?.edge, "subagent");
  assert.equal(focused?.children[0]?.children[0]?.depth, 2);
  assert.deepEqual(focused?.rollup, { total: 3, active: 1, waiting: 1, failed: 0 });

  const ownChat = sessionAgentTree(all, "bot-chief");
  assert.deepEqual(ownChat?.children.map((node) => node.session.id).sort(), ["lead-1", "lead-2"], "the bot's own chat lists every session it started");
  assert.equal(ownChat?.rollup.total, 4);
});

test("finished branches fold away while live work, its ancestors and the counts of what is drawn stay", () => {
  const createdBy = { id: "chief", handle: "chief-of-staff", name: "Chief of Staff" };
  const chief = session("bot-chief", { bot: { id: "chief", handle: "chief-of-staff", name: "Chief of Staff" } });
  const live = session("lead-live", { createdBy, status: "running" });
  const done = session("lead-done", { createdBy });
  const waiting = session("sub-wait", { parentId: "lead-live", status: "waiting" });
  const failed = session("sub-failed", { parentId: "lead-live", status: "idle", runFailed: true });
  const finished = session("sub-done", { parentId: "lead-live" });
  const doneChild = session("sub-done-child", { parentId: "lead-done" });
  const root = sessionAgentTree(groups(chief, live, done, waiting, failed, finished, doneChild), "bot-chief")!;
  assert.equal(root.rollup.total, 7);

  const pruned = pruneFinishedForest([root]);
  const kept = pruned.forest[0];
  assert.equal(kept?.session.id, "bot-chief", "the idle bot stays as the ancestor of live work");
  assert.deepEqual(kept?.children.map((node) => node.session.id), ["lead-live"], "the finished top-level session drops");
  assert.deepEqual(kept?.children[0]?.children.map((node) => node.session.id).sort(), ["sub-failed", "sub-wait"], "waiting and run-failed children stay, the finished one folds");
  assert.deepEqual(kept?.rollup, { total: 4, active: 1, waiting: 1, failed: 1 }, "the rollup counts only what is drawn");
  assert.deepEqual(kept?.children[0]?.rollup, { total: 3, active: 1, waiting: 1, failed: 1 });
  assert.equal(pruned.hidden, 3, "the finished lead, its child and the finished helper are hidden");
  assert.notEqual(kept, root, "pruning returns fresh nodes");
  assert.equal(root.rollup.total, 7, "the input tree is untouched");

  const lone = pruneFinishedForest([sessionAgentTree(groups(session("quiet", { status: "idle" })), "quiet")!]);
  assert.equal(lone.forest.length, 0, "a finished tree with no live work drops entirely");
  assert.equal(lone.hidden, 1);
  assert.deepEqual(pruneFinishedForest([]), { forest: [], hidden: 0 });
});

test("sessionHasLiveWork matches the statuses and run failure the tree card paints as live", () => {
  for (const status of ["running", "starting", "reconnecting", "waiting", "error", "disconnected"] as const) {
    assert.equal(sessionHasLiveWork(session("live", { status })), true, `${status} is live work`);
  }
  assert.equal(sessionHasLiveWork(session("idle")), false, "an idle session is finished");
  assert.equal(sessionHasLiveWork(session("idle", { runFailed: true })), true, "a failed run stays even on an idle status");
});

test("pruneFocusedTree keeps the path to the focused session even when it finished, and folds finished branches below it", () => {
  const createdBy = { id: "chief", handle: "chief-of-staff", name: "Chief of Staff" };
  const chief = session("bot-chief", { bot: { id: "chief", handle: "chief-of-staff", name: "Chief of Staff" } });
  const lead = session("lead-1", { createdBy });
  const helper = session("sub-done", { parentId: "lead-1" });
  const liveHelp = session("sub-live", { parentId: "lead-1", status: "running" });
  const root = sessionAgentTree(groups(chief, lead, helper, liveHelp), "lead-1")!;
  assert.equal(root.rollup.total, 4);

  const live = pruneFocusedTree(root, "lead-1");
  assert.equal(live.root?.session.id, "bot-chief", "the finished bot ancestor stays on the focused path");
  assert.deepEqual(live.root?.children.map((node) => node.session.id), ["lead-1"], "the finished focus stays");
  assert.deepEqual(live.root?.children[0]?.children.map((node) => node.session.id), ["sub-live"], "a finished branch below the focus folds");
  assert.deepEqual(live.root?.rollup, { total: 3, active: 1, waiting: 0, failed: 0 });
  assert.equal(live.hidden, 1);

  // Focus a finished leaf: its whole lineage stays even though nothing on it is live, and its own finished helper folds.
  const finishedSibling = session("lead-done", { createdBy });
  const leaf = session("sub-leaf", { parentId: "lead-1" });
  const leafHelper = session("leaf-helper", { parentId: "sub-leaf" });
  const wholeRoot = sessionAgentTree(groups(chief, lead, liveHelp, finishedSibling, leaf, leafHelper), "sub-leaf")!;
  assert.equal(wholeRoot.rollup.total, 4, "the lineage is the path down plus the focus's own subagent");
  const whole = pruneFocusedTree(wholeRoot, "sub-leaf");
  assert.deepEqual([
    whole.root?.session.id,
    whole.root?.children[0]?.session.id,
    whole.root?.children[0]?.children[0]?.session.id,
  ], ["bot-chief", "lead-1", "sub-leaf"], "the root and every node down to the focus stay");
  assert.equal(whole.root?.children[0]?.children[0]?.children.length, 0, "the finished helper below the focus folds away");
  assert.equal(whole.root?.rollup.total, 3);
  assert.equal(whole.hidden, 1);
  assert.equal(pruneFocusedTree(undefined, "anything").root, undefined);
});

test("pruneFinishedForest drops fully finished roots and keeps a live root with its finished children folded", () => {
  const doneRoot = session("done-root");
  const doneChild = session("done-child", { parentId: "done-root" });
  const liveRoot = session("live-root", { status: "running" });
  const liveChild = session("live-child", { parentId: "live-root" });
  const pruned = pruneFinishedForest(buildAgentForest(groups(doneRoot, doneChild, liveRoot, liveChild)));
  assert.deepEqual(pruned.forest.map((node) => node.session.id), ["live-root"], "the finished root drops out of the forest");
  assert.equal(pruned.forest[0]?.children.length, 0, "a finished child of a live root folds too");
  assert.deepEqual(pruned.forest[0]?.rollup, { total: 1, active: 1, waiting: 0, failed: 0 });
  assert.equal(pruned.hidden, 3);
});

test("children of an archived parent leave the index instead of becoming roots, and includeArchived puts the parent back", () => {
  const parent = session("parent", { archived: true });
  const child = session("child", { parentId: "parent", status: "running" });
  const grandchild = session("grandchild", { parentId: "child", status: "running" });
  const orphan = session("orphan", { parentId: "missing", status: "running" });
  const all = groups(parent, child, grandchild, orphan);

  const withoutArchived = buildAgentForest(all);
  assert.deepEqual(withoutArchived.map((node) => node.session.id), ["orphan"], "an archived parent takes its chain with it; a missing parent still leaves an orphan root");

  const withArchived = buildAgentForest(all, undefined, { includeArchived: true });
  const archivedRoot = withArchived.find((node) => node.session.id === "parent");
  assert.equal(archivedRoot?.rollup.total, 3, "the archived parent roots its own chain again");
  assert.ok(withArchived.some((node) => node.session.id === "orphan"));

  assert.equal(sessionAgentTree(all, "grandchild")?.session.id, "parent", "the focused lineage includes archived sessions by default");
  assert.equal(sessionAgentTree(all, "grandchild", undefined, { includeArchived: false }), undefined, "the bot panel leaves an archived branch out");
});

test("a session created by an archived bot leaves the index with its bot instead of becoming a root", () => {
  const createdBy = { id: "sleeper", handle: "sleeper", name: "Sleeper" };
  const archivedBot = session("bot-sleeper", {
    archived: true,
    bot: { id: "sleeper", handle: "sleeper", name: "Sleeper" },
  });
  const created = session("lead-made", { createdBy, status: "running" });
  const helper = session("sub-made", { parentId: "lead-made", status: "running" });
  const all = groups(archivedBot, created, helper);

  assert.deepEqual(buildAgentForest(all), [], "the archived bot takes the chain it started with it, leaving no promoted root");
  const withArchived = buildAgentForest(all, undefined, { includeArchived: true });
  assert.deepEqual(withArchived.map((node) => node.session.id), ["bot-sleeper"], "includeArchived puts the bot back above the chain it started");
  assert.equal(withArchived[0]?.rollup.total, 3);

  assert.equal(sessionAgentTree(all, "lead-made")?.session.id, "bot-sleeper", "the focused lineage keeps the archived bot by default");
  assert.equal(sessionAgentTree(all, "lead-made", undefined, { includeArchived: false }), undefined, "a focus created by an archived bot is left out of the bot panel's tree");
});

test("formatCompactDuration formats milliseconds, seconds, minutes and hours", () => {
  assert.equal(formatCompactDuration(420), "420ms");
  assert.equal(formatCompactDuration(12_400), "12s");
  assert.equal(formatCompactDuration(194_000), "3m 14s");
  assert.equal(formatCompactDuration(3_900_000), "1h 5m");
});
