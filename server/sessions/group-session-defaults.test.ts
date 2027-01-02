/**
 * What a group lends a Captain's new session: its stored directory, machine, Git mode, base ref and Autonomous mode beat
 * the Captain's arguments and the caller's context, and an argument fills in what the group leaves unset. A Captain's own
 * folder is never one of those places, so a grouped call with no directory refuses.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import { GROUP_PROJECT_MISSING, groupNamed, groupSessionDefaults } from "./group-session-defaults.ts";

const caller = { cwd: "/caller/checkout", worker: "caller-worker" };
/** A group Captain's own folder, which no session may land in: `/home/op/.config/hui/bots/<id>`. */
const captain = { cwd: "/home/op/.config/hui/bots/payments" };

test("a group's stored defaults beat the Captain's choices and the caller's context", () => {
  assert.deepEqual(groupSessionDefaults({
    group: { cwd: "/project/checkout", workspaceMode: "worktree", baseRef: "release/1.0", worker: "devbox" },
    caller,
    requested: {
      cwd: "/somewhere/else",
      worker: { kind: "worker", worker: "other-worker" },
      worktree: false,
      baseRef: "main",
    },
  }), { cwd: "/project/checkout", worker: "devbox", worktree: true, baseRef: "release/1.0" });
});

test("a group's Branch environment wins over a Captain asking for a worktree", () => {
  assert.deepEqual(groupSessionDefaults({
    group: { cwd: "/project/checkout", workspaceMode: "branch" },
    caller,
    requested: { worktree: true },
  }), { cwd: "/project/checkout", worker: "caller-worker", worktree: false });
});

test("a Captain fills in every field the group leaves unset", () => {
  assert.deepEqual(groupSessionDefaults({
    group: {},
    caller,
    requested: {
      cwd: "/another/checkout",
      worker: { kind: "worker", worker: "fast-worker" },
      worktree: true,
      baseRef: "main",
    },
  }), { cwd: "/another/checkout", worker: "fast-worker", worktree: true, baseRef: "main" });
});

test("naming local keeps the session on this machine, not the caller's worker", () => {
  assert.deepEqual(groupSessionDefaults({
    group: { cwd: "/project/checkout" },
    caller,
    requested: { worker: { kind: "local" } },
  }), { cwd: "/project/checkout", worktree: false });
});

test("without a group the caller's context stays the fallback", () => {
  assert.deepEqual(groupSessionDefaults({ caller }), {
    cwd: "/caller/checkout",
    worker: "caller-worker",
    worktree: false,
  });
});

test("a group without a directory never places its session in the Captain's own folder", () => {
  assert.throws(() => groupSessionDefaults({ group: {}, caller: captain }), { message: GROUP_PROJECT_MISSING });
  assert.throws(() => groupSessionDefaults({ group: { worker: "devbox" }, caller: captain }), { message: GROUP_PROJECT_MISSING });
  assert.equal(GROUP_PROJECT_MISSING, "This group has no project directory. Set it in the group's New session defaults.");
});

test("a directory the Captain names still wins over its own folder", () => {
  assert.deepEqual(groupSessionDefaults({
    group: {},
    caller: captain,
    requested: { cwd: "/another/checkout" },
  }), { cwd: "/another/checkout", worktree: false });
});

test("a group's Git defaults need its own directory to describe", () => {
  assert.deepEqual(groupSessionDefaults({
    group: { workspaceMode: "worktree", baseRef: "release/1.0" },
    caller,
    requested: { cwd: "/another/checkout" },
  }), { cwd: "/another/checkout", worker: "caller-worker", worktree: false });
});

test("a group's Autonomous default is lent to its sessions, and a group that states none lends none", () => {
  assert.deepEqual(groupSessionDefaults({ group: { cwd: "/project/checkout", autonomousMode: "autonomous" }, caller }), {
    cwd: "/project/checkout", worker: "caller-worker", worktree: false, autonomousMode: "autonomous",
  });
  assert.deepEqual(groupSessionDefaults({ group: { cwd: "/project/checkout" }, caller }), {
    cwd: "/project/checkout", worker: "caller-worker", worktree: false,
  }, "a group that states no mode leaves the session on its own");
});

test("a Captain's call names a stored group, and a label no group carries is left to the call", () => {
  const groups = [{ label: "Payments", cwd: "/project/payments" }, { label: "Research  Lab" }];
  assert.deepEqual(groupNamed("Payments", groups), { label: "Payments", cwd: "/project/payments" });
  assert.deepEqual(groupNamed("Research  Lab", groups), { label: "Research  Lab" }, "a label is matched as the registry keeps it");
  assert.equal(groupNamed("Ghost group", groups), undefined, "an unknown label is not a stored group");
  assert.equal(groupNamed("payments", groups), undefined, "a label is matched exactly");
});
