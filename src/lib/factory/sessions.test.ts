/** The Factory's own sessions stay out of ordinary session lists: a lane leader, the workers below it and General
 * Chief's conversation, while the registry the browser holds keeps them for the Factory page and for takeover. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { SessionGroup, SessionView } from "../../api/sessions.ts";
import { factorySessionIds, isFactorySession, withSelectedFactorySession, withoutFactorySessions } from "./sessions.ts";

const at = "2026-12-15T10:00:00.000Z";

function session(id: string, patch: Partial<SessionView> = {}): SessionView {
  return {
    id, title: id, group: "Work", cwd: "/repo", displayCwd: "/repo", tool: "pi", status: "idle",
    createdAt: at, updatedAt: at, ...patch,
  };
}

const leader = session("leader", { factoryLane: "lane-1" });
const worker = session("worker", { parentId: "leader", subagent: { taskId: "t1", status: "running", startedAt: at, updatedAt: at } });
const chief = session("chief", { factoryChief: true, group: "ungrouped" });
const chat = session("chat");

function groups(sessions: readonly SessionView[]): SessionGroup[] {
  const byLabel = new Map<string, SessionView[]>();
  for (const entry of sessions) {
    const list = byLabel.get(entry.group);
    if (list) list.push(entry);
    else byLabel.set(entry.group, [entry]);
  }
  return [...byLabel].map(([label, list]) => ({ label, sessions: list }));
}

test("a lane leader, its worker subagents and General Chief are the Factory's sessions", () => {
  assert.equal(isFactorySession(leader), true);
  assert.equal(isFactorySession(chief), true);
  assert.equal(isFactorySession(chat), false, "an ordinary session is not the Factory's");
  assert.equal(isFactorySession(worker), false, "a worker is recognised by its lineage, not by a mark of its own");
  const all = [leader, worker, chat, chief];
  assert.deepEqual([...factorySessionIds(all)].sort(), ["chief", "leader", "worker"]);
});

test("session lists hide the Factory's sessions and keep every other row and group as it was", () => {
  const listed = withoutFactorySessions(groups([leader, worker, chat, chief]));
  assert.deepEqual(listed.map((group) => [group.label, group.sessions.map(({ id }) => id)]), [["Work", ["chat"]]],
    "the lane leader, its worker and General Chief are gone, and the ungrouped group they emptied goes with them");

  const untouched = groups([chat]);
  assert.deepEqual(withoutFactorySessions(untouched), untouched, "a list with no Factory session keeps its identity");

  const configured = withoutFactorySessions([
    { label: "Work", sessions: [leader] },
    { label: "ungrouped", sessions: [chief] },
  ]);
  assert.deepEqual(configured.map((group) => [group.label, group.sessions.length]), [["Work", 0]],
    "a configured group stays even when the Factory's sessions were all it held");
});

test("the sidebar keeps the taken-over Factory session's row while that conversation is in front", () => {
  const all = groups([leader, worker, chat, chief]);
  const listed = withoutFactorySessions(all);
  assert.deepEqual(
    withSelectedFactorySession(listed, all, "leader").map((group) => [group.label, group.sessions.map(({ id }) => id)]),
    [["Work", ["chat", "leader"]]],
    "the leader row comes back in its own group while it is selected",
  );
  assert.deepEqual(
    withSelectedFactorySession(listed, all, "chief").map((group) => [group.label, group.sessions.map(({ id }) => id)]),
    [["Work", ["chat"]], ["ungrouped", ["chief"]]],
    "an ungrouped conversation restored brings its group back at the registry's order",
  );
  assert.deepEqual(withSelectedFactorySession(listed, all, "chat"), listed, "an ordinary selection changes nothing");
  assert.deepEqual(withSelectedFactorySession(listed, all, ""), listed, "no selection changes nothing");
  assert.deepEqual(withSelectedFactorySession(listed, all, "gone"), listed, "an unknown id changes nothing");
});
