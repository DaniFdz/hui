import assert from "node:assert/strict";
import { test } from "vitest";
import { GatewayHttpError } from "../api/gateway-error.ts";
import { DictationController, NOTHING_HEARD, type DictationRecorder } from "./dictation-controller.ts";
import { CALL_RUNNING_REASON } from "../lib/voice/dictation.ts";

const flush = async () => { for (let index = 0; index < 8; index++) await Promise.resolve(); };

function setup(options: { stop?: () => Promise<string>; open?: (options: { onPreview?: (text: string) => void }) => Promise<DictationRecorder>; callRunning?: boolean; available?: boolean } = {}) {
  const inserted: string[] = [];
  const notices: string[] = [];
  const host = { addController: () => undefined, requestUpdate: () => undefined };
  let now = 0;
  let stopped = 0; let cancelled = 0;
  const controller = new DictationController(host, {
    open: options.open ?? (async () => ({
      stop: async () => { stopped += 1; return options.stop ? await options.stop() : "turn the dictation on"; },
      cancel: () => { cancelled += 1; },
    })),
    microphoneAvailable: () => options.available ?? true,
    insert: (text) => { inserted.push(text); },
    isCallRunning: () => options.callRunning ?? false,
    onNeedsSetup: (message) => { notices.push(message); },
    now: () => now,
  });
  return { controller, inserted, notices, advance: (ms: number) => { now += ms; }, counts: () => ({ stopped, cancelled }) };
}

test("holding Dictate inserts what local speech heard at the caret and never sends", async () => {
  const f = setup();
  f.controller.press();
  assert.equal(f.controller.state.phase, "requesting");
  await flush();
  assert.equal(f.controller.state.phase, "recording");
  f.advance(1000);
  f.controller.release();
  await flush();
  assert.equal(f.controller.state.phase, "idle");
  assert.deepEqual(f.inserted, ["turn the dictation on"]);
  assert.equal(f.counts().stopped, 1);
  assert.equal(f.counts().cancelled + f.counts().stopped, 1, "release ends the same recording once");
});

test("a short tap, Escape or an empty transcript inserts nothing", async () => {
  const short = setup();
  short.controller.press();
  await flush();
  short.advance(100);
  short.controller.release();
  assert.equal(short.controller.state.phase, "idle");
  assert.deepEqual(short.inserted, []);
  assert.equal(short.counts().cancelled, 1);

  const escape = setup();
  escape.controller.toggle();
  await flush();
  escape.advance(1000);
  escape.controller.cancel();
  assert.equal(escape.controller.state.phase, "idle");
  assert.equal(escape.counts().cancelled, 1);
  assert.deepEqual(escape.inserted, []);

  const empty = setup({ stop: async () => "   " });
  empty.controller.toggle();
  await flush();
  empty.advance(1000);
  empty.controller.toggle();
  await flush();
  assert.equal(empty.controller.state.phase, "error");
  assert.equal(empty.controller.state.error, NOTHING_HEARD);
  assert.deepEqual(empty.inserted, []);
});

test("holding still toggles on Space/Enter, with no duration limit", async () => {
  const f = setup();
  f.controller.toggle();
  await flush();
  assert.equal(f.controller.state.phase, "recording");
  assert.equal(f.controller.state.latched, true);
  f.advance(10 * 60_000);
  f.controller.toggle();
  await flush();
  assert.equal(f.controller.state.phase, "idle");
  assert.deepEqual(f.inserted, ["turn the dictation on"]);
});

test("a call owning the microphone disables Dictate with its reason", () => {
  const f = setup({ callRunning: true });
  assert.equal(f.controller.state.enabled, false);
  assert.equal(f.controller.state.reason, CALL_RUNNING_REASON);
  assert.equal(f.controller.state.phase, "idle");
});

test("the provisional preview updates while recording, stays until the insertion, and clears on cancel", async () => {
  let preview: ((text: string) => void) | undefined;
  let finish: ((text: string) => void) | undefined;
  const f = setup({
    open: async (options) => {
      preview = options.onPreview;
      return {
        stop: () => new Promise<string>((resolve) => { finish = resolve; }),
        cancel: () => undefined,
      };
    },
  });
  f.controller.toggle();
  await flush();
  f.advance(1000);
  preview?.("hello wor");
  await flush();
  assert.equal(f.controller.state.preview, "hello wor");
  preview?.("hello world");
  await flush();
  assert.equal(f.controller.state.preview, "hello world");
  assert.deepEqual(f.inserted, [], "preview never touches the draft");
  f.controller.toggle();
  await flush();
  assert.equal(f.controller.state.phase, "transcribing");
  assert.equal(f.controller.state.preview, "hello world", "the preview stays visible while transcribing");
  finish?.("hello world");
  await flush();
  assert.equal(f.controller.state.phase, "idle");
  assert.equal(f.controller.state.preview, "");
  assert.deepEqual(f.inserted, ["hello world"]);

  const cancelled = setup({ open: async (options) => { preview = options.onPreview; return { stop: async () => "", cancel: () => undefined }; } });
  cancelled.controller.toggle();
  await flush();
  preview?.("never inserted");
  await flush();
  assert.equal(cancelled.controller.state.preview, "never inserted");
  cancelled.controller.cancel();
  assert.equal(cancelled.controller.state.preview, "");
});

test("speech not set up asks the app for its notice and no microphone is opened", async () => {
  let opened = 0;
  const f = setup({ open: async () => { opened += 1; throw new GatewayHttpError(409, "Speech isn't set up yet: accept and download the speech models in Settings → Voice.", { error: "Speech isn't set up yet: accept and download the speech models in Settings → Voice.", code: "not_ready" }); } });
  f.controller.toggle();
  await flush();
  assert.equal(opened, 1);
  assert.equal(f.controller.state.phase, "idle");
  assert.deepEqual(f.notices, ["Speech isn't set up yet: accept and download the speech models in Settings → Voice."]);
});
