import assert from "node:assert/strict";
import { test } from "vitest";
import type { SessionGroup, SessionStage, SessionStatus, SessionView } from "../api/schema/sessions.ts";
import { needsYou, summarizeSessions } from "./dashboard.ts";

function session(id: string, overrides: Partial<SessionView> = {}): SessionView {
  return {
    id, title: `Session ${id}`, group: "Work", cwd: "/work", displayCwd: "~/work", tool: "pi", status: "idle",
    stage: "investigation", stageOrigin: "default",
    createdAt: "2026-11-04T10:00:00Z", updatedAt: "2026-11-04T11:00:00Z",
    ...overrides,
  };
}

const groups = (...sessions: SessionView[]): SessionGroup[] => [{ label: "Work", sessions }];

const ids = (sessions: readonly SessionView[]) => sessions.map(({ id }) => id);

test("a session that stopped outside Done needs the operator, and one in flight never does", () => {
  const stopped: readonly [SessionStatus, SessionStage, boolean][] = [
    ["waiting", "implementation", false],
    ["error", "testing", false],
    ["disconnected", "investigation", false],
    ["idle", "implementation", false],
    ["idle", "testing", true],
    ["idle", "done", false],
  ];
  const inFlight: readonly SessionStatus[] = ["running", "starting", "reconnecting"];
  const all = groups(
    ...stopped.map(([status, stage, unread], index) => session(`stopped-${index}`, { status, stage, ...(unread ? { unread } : {}) })),
    ...inFlight.map((status) => session(status, { status })),
    session("archived", { archived: true }),
    session("subagent", { parentId: "parent" }),
  );
  assert.deepEqual(ids(needsYou(all)), ["stopped-0", "stopped-1", "stopped-2", "stopped-4", "stopped-3"],
    "a question leads, then a crash, a disconnect, the unread answer and the parked work");
  assert.equal(needsYou(all).length, summarizeSessions(all).needsYou.length,
    "the sidebar's count is the page's own list");
});

test("each tier of the list leads with the longest wait", () => {
  const waiting = (id: string, minutes: number) =>
    session(id, { status: "waiting", updatedAt: new Date(Date.parse("2026-11-04T12:00:00Z") - minutes * 60_000).toISOString() });
  const parked = (id: string, minutes: number) =>
    session(id, { status: "idle", stage: "implementation", updatedAt: new Date(Date.parse("2026-11-04T12:00:00Z") - minutes * 60_000).toISOString() });
  assert.deepEqual(ids(needsYou(groups(parked("parked-new", 1), waiting("asking-new", 2), parked("parked-old", 40), waiting("asking-old", 30)))), [
    "asking-old", "asking-new", "parked-old", "parked-new",
  ]);
  assert.deepEqual(ids(needsYou(groups(session("unreadable", { status: "waiting", updatedAt: "not a time" }), waiting("asking", 5)))), [
    "asking", "unreadable",
  ], "a time HUI cannot read sorts last within its tier");
});

test("nothing in flight needs the operator", () => {
  assert.deepEqual(needsYou([]), []);
  assert.deepEqual(ids(needsYou(groups(session("running", { status: "running" }), session("done", { status: "idle", stage: "done" })))), []);
});
