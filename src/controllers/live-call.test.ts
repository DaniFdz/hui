import assert from "node:assert/strict";
import { test } from "vitest";
import { GatewayHttpError } from "../api/gateway-error.ts";
import { callStatusLabel, LiveCall, newestCaption, type LiveCallPlatform } from "../lib/voice/live-call.ts";

test("the call status line names the phase, mute and fallback", () => {
  assert.equal(callStatusLabel({ phase: "connecting", micMuted: false, delegating: 0 }), "Connecting…");
  assert.equal(callStatusLabel({ phase: "listening", micMuted: true, delegating: 0 }), "Microphone muted");
  assert.equal(callStatusLabel({ phase: "hearing", micMuted: false, delegating: 0 }), "Hearing you…");
  assert.equal(callStatusLabel({ phase: "thinking", micMuted: false, delegating: 1 }, false, "Ada"), "Asking Ada…");
  assert.equal(callStatusLabel({ phase: "thinking", micMuted: false, delegating: 0, tool: "read" }), "Using read…");
  assert.equal(callStatusLabel({ phase: "speaking", micMuted: false, delegating: 0 }), "Speaking");
});

test("the newest caption prefers the operator while hearing and the bot otherwise", () => {
  assert.equal(newestCaption({ phase: "listening", you: "hi", bot: "hello" })?.speaker, "bot");
  assert.equal(newestCaption({ phase: "hearing", you: "hi", bot: "hello" })?.speaker, "you");
  assert.equal(newestCaption({ phase: "listening", you: "", bot: "" }), undefined);
});

test("a call whose speech service is not set up asks the app for its notice and closes", async () => {
  const notices: string[] = [];
  let ringStopped = 0;
  const platform: LiveCallPlatform = {
    start: async () => { throw new GatewayHttpError(409, "Speech isn't set up yet: accept and download the speech models in Settings → Voice.", { error: "Speech isn't set up yet: accept and download the speech models in Settings → Voice.", code: "not_ready" }); },
    connect: () => { throw new Error("should not connect"); },
    listen: async () => { throw new Error("should not listen"); },
    speak: async () => new ArrayBuffer(0),
    ring: () => () => { ringStopped += 1; },
    now: () => 100,
  };
  const call = new LiveCall(platform, { botName: "Ada", onNeedsSetup: (message) => notices.push(message) });
  await call.start();
  assert.deepEqual(notices, ["Speech isn't set up yet: accept and download the speech models in Settings → Voice."]);
  assert.equal(call.state.phase, "ended");
  assert.equal(ringStopped, 1);
  assert.equal(call.say("hello"), false, "a closed call takes no typed words");
});
