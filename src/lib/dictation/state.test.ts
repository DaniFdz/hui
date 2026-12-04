/** Dictation's rules: the recording format, the limits, when the button works and how a transcript enters the draft. */
import assert from "node:assert/strict";
import { test } from "vitest";
import {
  ALLOWED_MIME_TYPES, AUTO_STOP_BYTES, CALL_RUNNING_REASON, MAX_AUDIO_BYTES, MAX_DURATION_MS, NO_RECORDER_REASON, SENDING_REASON,
  SHORT_PRESS_MS, STATUS_FAILED_REASON, STATUS_LOADING_REASON, UNAVAILABLE_REASON, audioMimeType, dictationAvailability,
  insertDictation, isAllowedAudioMime, preferredMimeType, spacedInsertion, type DictationAvailabilityInput,
} from "./state.ts";
import { microphoneErrorMessage } from "../voice/voice.ts";

test("the recorder asks for webm opus, then mp4, then ogg opus, through the browser's own check", () => {
  assert.equal(preferredMimeType(() => true), "audio/webm;codecs=opus");
  assert.equal(preferredMimeType((type) => type !== "audio/webm;codecs=opus"), "audio/mp4");
  assert.equal(preferredMimeType((type) => type === "audio/ogg;codecs=opus"), "audio/ogg;codecs=opus");
  assert.equal(preferredMimeType(() => false), undefined, "an unsupported list leaves the choice to the browser");
  assert.equal(preferredMimeType(), undefined);
  assert.equal(preferredMimeType(() => { throw new Error("no"); }), undefined);
});

test("only the types the gateway lists are allowed, whatever codecs the browser names", () => {
  assert.deepEqual([...ALLOWED_MIME_TYPES].sort(), ["audio/mp4", "audio/mpeg", "audio/ogg", "audio/wav", "audio/webm"]);
  assert.equal(audioMimeType("Audio/WebM; codecs=opus"), "audio/webm");
  assert.equal(isAllowedAudioMime("audio/webm;codecs=opus"), true);
  assert.equal(isAllowedAudioMime("audio/mp4"), true);
  assert.equal(isAllowedAudioMime("video/webm"), false);
  assert.equal(isAllowedAudioMime(""), false);
});

test("the limits are the gateway's: 300 ms, two minutes, 2 MB, with room before the cap", () => {
  assert.equal(SHORT_PRESS_MS, 300);
  assert.equal(MAX_DURATION_MS, 120_000);
  assert.equal(MAX_AUDIO_BYTES, 2 * 1024 * 1024);
  assert.ok(AUTO_STOP_BYTES < MAX_AUDIO_BYTES);
});

const ready: DictationAvailabilityInput = {
  supported: true, context: { secure: true, desktop: false },
  status: { available: true, reason: null }, callRunning: false, sending: false,
};

test("the button is available only when the browser, the gateway, the call and the request allow it", () => {
  assert.deepEqual(dictationAvailability(ready), { available: true });
  assert.deepEqual(dictationAvailability({ ...ready, supported: false }), { available: false, reason: NO_RECORDER_REASON });
  assert.deepEqual(dictationAvailability({ ...ready, status: { available: false, reason: "Add a provider in Settings → Models." } }),
    { available: false, reason: "Add a provider in Settings → Models." });
  assert.deepEqual(dictationAvailability({ ...ready, status: { available: false, reason: null } }), { available: false, reason: UNAVAILABLE_REASON });
  assert.deepEqual(dictationAvailability({ ...ready, status: "loading" }), { available: false, reason: STATUS_LOADING_REASON });
  assert.deepEqual(dictationAvailability({ ...ready, status: "failed" }), { available: false, reason: STATUS_FAILED_REASON });
  assert.deepEqual(dictationAvailability({ ...ready, callRunning: true }), { available: false, reason: "A call is using the microphone." });
  assert.equal(CALL_RUNNING_REASON, "A call is using the microphone.");
  assert.deepEqual(dictationAvailability({ ...ready, sending: true }), { available: false, reason: SENDING_REASON });
});

test("a page that may not have a microphone says why in the sentences a call uses", () => {
  const insecure = { secure: false, desktop: false };
  assert.deepEqual(dictationAvailability({ ...ready, supported: false, context: insecure }),
    { available: false, reason: microphoneErrorMessage(undefined, insecure) });
  const desktop = { secure: true, desktop: true };
  assert.deepEqual(dictationAvailability({ ...ready, supported: false, context: desktop }),
    { available: false, reason: microphoneErrorMessage(undefined, desktop) });
});

test("a transcript is trimmed and takes one leading space only when it would touch a word", () => {
  assert.equal(spacedInsertion("  fix the bug \n", "Please"), " fix the bug");
  assert.equal(spacedInsertion("fix the bug", "Please "), "fix the bug");
  assert.equal(spacedInsertion("fix the bug", "line\n"), "fix the bug");
  assert.equal(spacedInsertion("fix the bug", ""), "fix the bug");
  assert.equal(spacedInsertion("   \n ", "Please"), "");
  assert.equal(spacedInsertion("one\ntwo\n\nthree", "x"), " one\ntwo\n\nthree", "lines are kept");
});

test("insertion replaces the selection through the editor's one range edit and puts the caret after the text", () => {
  const edits: unknown[][] = [];
  const target = {
    text: () => "Please  now",
    selection: () => ({ start: 6, end: 8 }),
    replaceRange: (...args: unknown[]) => { edits.push(args); },
  };
  assert.equal(insertDictation(target, " do it\n"), true);
  assert.deepEqual(edits, [[6, 8, " do it", 12]]);
  assert.equal(insertDictation(target, "  "), false);
  assert.equal(edits.length, 1, "nothing is inserted for an empty transcript");
});
