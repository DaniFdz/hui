import assert from "node:assert/strict";
import { test } from "vitest";
import {
  activityGlobalState,
  activitySessionState,
  clearActivityStore,
  subscribeActivity,
  syncActivityGlobal,
  syncActivitySession,
} from "./activity-store.ts";

test("publishes only on reference changes and clears cleanly", () => {
  clearActivityStore();
  let calls = 0;
  const stop = subscribeActivity(() => { calls += 1; });
  try {
    const groups: [] = [];
    syncActivityGlobal({ groups });
    assert.equal(calls, 1);
    syncActivityGlobal({ groups });
    assert.equal(calls, 1, "identical global references do not notify");
    assert.equal(activityGlobalState().groups, groups);

    const transcript: [] = [];
    const subagents: [] = [];
    syncActivitySession("s1", { transcript, subagents, compactable: true });
    assert.equal(calls, 2);
    syncActivitySession("s1", { transcript, subagents, compactable: true });
    assert.equal(calls, 2, "identical session references do not notify");
    assert.equal(activitySessionState("s1")?.compactable, true);
  } finally {
    stop();
    clearActivityStore();
  }
});

test("isolates per-session notifications and caps retained sessions", () => {
  clearActivityStore();
  let callsA = 0;
  let callsB = 0;
  const stopA = subscribeActivity(() => { callsA += 1; }, "sA");
  const stopB = subscribeActivity(() => { callsB += 1; }, "sB");
  try {
    syncActivitySession("sA", { transcript: [], subagents: [], compactable: true });
    assert.deepEqual([callsA, callsB], [1, 0], "streaming into sA does not redraw sB");
    for (let i = 0; i < 12; i += 1) {
      syncActivitySession(`s-${i}`, { transcript: [], subagents: [], compactable: true });
    }
    assert.equal(activitySessionState("sA"), undefined, "oldest transcripts are evicted past the cap");
    assert.notEqual(activitySessionState("s-11"), undefined);
  } finally {
    stopA();
    stopB();
    clearActivityStore();
  }
});
