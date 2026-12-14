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
