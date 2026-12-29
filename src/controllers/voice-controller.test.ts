import assert from "node:assert/strict";
import { test } from "vitest";
import { VoiceController, type CallSession } from "./voice-controller.ts";
import type { CallView } from "../lib/voice/live-call.ts";

function fakeSession() {
  let state: CallView = { phase: "connecting", startedAt: 0, micMuted: false, speakerMuted: false, you: "", bot: "", delegating: 0, turn: 0, pauses: [] };
  const listeners = new Set<(state: CallView) => void>();
  const calls: string[] = [];
  let startImpl: () => void = () => undefined;
  const emit = (next: CallView) => { state = next; for (const listener of listeners) listener(next); };
  const session: CallSession = {
    get state() { return state; },
    micLevel: 0.2,
    voiceLevel: 0.3,
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    start: async () => { calls.push("start"); emit({ ...state, phase: "connecting", endedAt: undefined }); startImpl(); },
    hangUp: () => { calls.push("hangUp"); emit({ ...state, phase: "ended", endedAt: 10 }); },
    setMicMuted: (muted) => emit({ ...state, micMuted: muted }),
    setSpeakerMuted: (muted) => emit({ ...state, speakerMuted: muted }),
    say: (text) => { calls.push(`say:${text}`); return true; },
  };
  return { session, calls, emit, setStart: (fn: () => void) => { startImpl = fn; } };
}

function setup() {
  const fake = fakeSession();
  const notices: string[] = [];
  const host = { requestUpdate: () => undefined };
  const controller = new VoiceController(host, {
    createCall: (_bot, options) => {
      if (options.onNeedsSetup) (fake as unknown as { onNeedsSetup?: (m: string) => void }).onNeedsSetup = options.onNeedsSetup;
      return fake.session;
    },
    onNeedsSetup: (message) => notices.push(message),
    now: () => 100,
    setInterval: () => () => undefined,
  });
  return { controller, fake, notices };
}

test("one call at a time: starting another target replaces the first, while another bot's call is refused", async () => {
  const f = setup();
  assert.equal(f.controller.startCall({ id: "a", sessionId: "s1", name: "Ada", kind: "bot" }), true);
  assert.equal(f.controller.call?.bot.id, "a");
  assert.equal(f.controller.startCall({ id: "b", sessionId: "s2", name: "Bob", kind: "bot" }), false);
  assert.equal(f.controller.call?.bot.id, "a");
  assert.equal(f.controller.startCall({ id: "b", sessionId: "s2", name: "Bob", kind: "bot" }, { replace: true }), true);
  assert.equal(f.controller.call?.bot.id, "b");
  assert.equal(f.controller.call?.state.phase, "connecting");
  await Promise.resolve();
  assert.deepEqual(f.fake.calls, ["start", "hangUp", "start"]);
  assert.equal(f.controller.micLevel(), 0.2);
  assert.equal(f.controller.voiceLevel(), 0.3);
});

test("a call ends in the chat on hang-up, stays open when it fails, and typed words reach it", async () => {
  const f = setup();
  f.controller.startCall({ id: "a", sessionId: "s1", name: "Ada", kind: "bot" });
  assert.equal(f.controller.say("status?"), true);
  f.fake.emit({ phase: "failed", startedAt: 0, endedAt: 10, micMuted: false, speakerMuted: false, you: "", bot: "", delegating: 0, turn: 0, pauses: [], error: "failed" });
  assert.equal(f.controller.call?.state.phase, "failed");
  f.controller.toggleMic();
  assert.equal(f.controller.call?.state.micMuted, true);
  f.controller.toggleSpeaker();
  assert.equal(f.controller.call?.state.speakerMuted, true);
  f.controller.hangUp();
  assert.equal(f.controller.call, undefined);
  assert.equal(f.controller.startCall({ id: "a", sessionId: "s1", name: "Ada", kind: "bot" }), true);
  f.controller.hangUp();
  assert.equal(f.controller.call, undefined);
  assert.ok(f.fake.calls.includes("say:status?"));
});

test("minimizing and expanding keep the call and its state", () => {
  const f = setup();
  f.controller.startCall({ id: "a", sessionId: "s1", name: "Ada", kind: "bot" });
  f.controller.minimize();
  assert.equal(f.controller.call?.minimized, true);
  f.controller.expand();
  assert.equal(f.controller.call?.minimized, false);
  assert.equal(f.controller.startCall({ id: "a", sessionId: "s1", name: "Ada", kind: "bot" }), true, "pressing the same call returns to it");
  assert.equal(f.controller.call?.minimized, false);
});
