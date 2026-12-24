/** The shared Factory session-work rule: a session missing from the registry is never at work, while a registered
 * worker inside the start grace still is. */
import assert from "node:assert/strict";
import { test } from "vitest";

import type { FactoryGuardDocument } from "./guard-store.ts";
import {
  FACTORY_WORKER_START_GRACE_MS,
  nodeAssignmentAwaitingStart,
  sessionAtWork,
  sessionRecordAtWork,
} from "./work-state.ts";

test("a missing registry record is never at work, while an existing record inside the start grace is", () => {
  const now = Date.parse("2026-06-01T10:00:00.000Z");
  const at = (ms: number): string => new Date(ms).toISOString();
  const doc: FactoryGuardDocument = {
    version: 1,
    sessions: {
      "worker-1": {
        sessionId: "worker-1",
        laneId: "lane-1",
        role: "node",
        stageId: "plan",
        attempt: 1,
        settleCount: 0,
        updatedAt: at(now),
      },
    },
    signals: {},
    engagements: {
      "lane-1": {
        stageId: "plan",
        attempt: 1,
        workers: { "worker-1": { at: at(now - 1_000), via: "spawn" } },
      },
    },
    lanes: {},
  };
  const record = {
    subagent: {
      taskId: "task-1",
      task: "node brief",
      status: "completed" as const,
      startedAt: at(now - 10_000),
      updatedAt: at(now - 5_000),
      endedAt: at(now - 5_000),
    },
  };

  assert.equal(sessionRecordAtWork(undefined, "running"), false, "no record is never at work, even with an active status");
  assert.equal(sessionAtWork({ sessionId: "worker-1", status: "running", doc, now }), false, "a missing record is never at work");
  assert.equal(nodeAssignmentAwaitingStart(undefined, doc, "worker-1", now), false, "a deleted worker is not awaiting its start");
  assert.equal(
    sessionAtWork({ sessionId: "worker-1", status: "idle", record, doc, now }),
    true,
    "an existing record engaged inside the grace is awaiting its start",
  );
  assert.equal(
    sessionAtWork({ sessionId: "worker-1", status: "idle", record, doc, now: now + FACTORY_WORKER_START_GRACE_MS }),
    false,
    "the start grace ends",
  );
});
