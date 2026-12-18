/**
 * A live session's route seam in the browser (src/lib/voice/live-call-platform.ts): a conversation's
 * call binds every route to its own session id, so the same microphone, peer connection and data
 * channel a bot's call uses carry a conversation's call too — not a second transport. The peer
 * connection and the microphone need a browser and a device, so this proves the half that is HUI's
 * own contract: which route each capability calls, and with which owner.
 */
import assert from "node:assert/strict";
import { test } from "vitest";

import { sessionLiveCallPlatform, type SessionLiveApi } from "./live-call-platform.ts";

const noSignal = new AbortController().signal;

function fixture() {
  const asked: unknown[][] = [];
  const api: SessionLiveApi = {
    startSessionLive: async (sessionId, sdp) => { asked.push(["start", sessionId, sdp]); return { callId: "call-1", answer: "v=0", voice: "cove" }; },
    postSessionLiveDelegation: async (sessionId, callId, id, request) => { asked.push(["delegate", sessionId, callId, id, request]); return { status: "handed-off", speak: "On it.", task: "task-1" }; },
    postSessionLiveTask: async (sessionId, callId, task) => { asked.push(["task", sessionId, callId, task]); return { status: "answered", speak: "Done." }; },
    postSessionLiveLines: async (sessionId, callId, lines) => { asked.push(["lines", sessionId, callId, lines]); },
    postSessionLiveHeartbeat: async (sessionId, callId) => { asked.push(["heartbeat", sessionId, callId]); },
    deleteSessionLive: async (sessionId, callId, leaving) => { asked.push(["end", sessionId, callId, leaving]); },
    subscribeSession: (sessionId) => { asked.push(["subscribe", sessionId]); return () => undefined; },
  };
  return { api, asked };
}

test("a conversation's live session routes every capability through its own id, and no bot route", async () => {
  const { api, asked } = fixture();
  const platform = sessionLiveCallPlatform("s1", api);
  assert.deepEqual(await platform.delegate("call-1", "item_D1", "Cap the retries", noSignal), { status: "handed-off", speak: "On it.", task: "task-1" });
  assert.deepEqual(await platform.waitTask("call-1", "task-1", noSignal), { status: "answered", speak: "Done." });
  await platform.writeLines("call-1", [{ role: "user", text: "Go ahead.", at: 1_000 }]);
  await platform.heartbeat("call-1");
  await platform.end("call-1");
  await platform.end("call-1", true);
  const stop = platform.watchTools!(() => undefined);
  stop();
  assert.deepEqual(asked, [
    ["delegate", "s1", "call-1", "item_D1", "Cap the retries"],
    ["task", "s1", "call-1", "task-1"],
    ["lines", "s1", "call-1", [{ role: "user", text: "Go ahead.", at: 1_000 }]],
    ["heartbeat", "s1", "call-1"],
    ["end", "s1", "call-1", undefined],
    ["end", "s1", "call-1", true],
    ["subscribe", "s1"],
  ], "the session's own routes, never a bot's");
});
