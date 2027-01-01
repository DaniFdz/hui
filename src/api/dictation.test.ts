import assert from "node:assert/strict";
import { test, vi } from "vitest";

const speech = vi.hoisted(() => ({
  start: vi.fn(),
  sendSilence: vi.fn(),
  close: vi.fn(),
}));

vi.mock("./speech-mic.ts", () => ({
  SpeechMic: class {
    start = speech.start;
    sendSilence = speech.sendSilence;
    close = speech.close;
  },
}));

import { openBrowserDictation } from "./dictation.ts";

test("dictation previews finals plus the newest interim and inserts only the finals", async () => {
  speech.start.mockReset();
  speech.sendSilence.mockReset();
  speech.close.mockReset();
  let options: { interim?: boolean; silence: number; onEvent: (event: { type?: string; text?: string }) => void } | undefined;
  speech.start.mockImplementation(async (given: typeof options) => { options = given; });
  const previews: string[] = [];
  const recorder = await openBrowserDictation({ silence: 0.8, onPreview: (text) => previews.push(text) });
  assert.equal(options?.interim, true, "dictation asks for the room-backed interim stream");
  assert.equal(options?.silence, 0.8);
  options?.onEvent({ type: "speech_start" });
  options?.onEvent({ type: "interim", text: "hello wor" });
  options?.onEvent({ type: "interim", text: "hello world" });
  assert.deepEqual(previews, ["hello wor", "hello world"]);
  options?.onEvent({ type: "final", text: "hello world" });
  options?.onEvent({ type: "speech_start" });
  options?.onEvent({ type: "interim", text: "how are" });
  assert.equal(previews.at(-1), "hello world how are");
  options?.onEvent({ type: "final", text: "how are you" });
  assert.equal(previews.at(-1), "hello world how are you");
  assert.equal(await recorder.stop(), "hello world how are you");
  assert.equal(speech.sendSilence.mock.calls.length, 1);
  assert.equal(speech.close.mock.calls.length, 1);
  recorder.cancel();
  assert.equal(speech.close.mock.calls.length, 2);
});
