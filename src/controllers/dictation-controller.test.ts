/** Dictation drives a fake microphone and a fake gateway: hold to talk, the tap that is discarded, cancellation, retry and the sentences a failure shows. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { TranscriptionRequest, TranscriptionResult, TranscriptionStatus } from "../api/transcriptions.ts";
import { GatewayHttpError } from "../api/gateway-error.ts";
import { fakeMicrophone, type FakeMicrophone } from "../lib/dictation/fakes.ts";
import { AUTO_STOP_BYTES, MAX_AUDIO_BYTES, MAX_DURATION_MS } from "../lib/dictation/state.ts";
import { microphoneErrorMessage } from "../lib/voice/voice.ts";
import {
  DICTATION_FAILED, DictationController, NOTHING_HEARD, RECORDING_TOO_LONG, UNSUPPORTED_AUDIO, type DictationDeps,
} from "./dictation-controller.ts";

const READY: TranscriptionStatus = { available: true, reason: null, maxBytes: MAX_AUDIO_BYTES, languages: [], provider: "openai-compatible", model: "whisper-1" };
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

type Pending = { request: TranscriptionRequest; signal: AbortSignal | undefined; resolve(result: TranscriptionResult): void; reject(error: unknown): void };

function harness(options: { status?: TranscriptionStatus | Error; mic?: FakeMicrophone; callRunning?: () => boolean; types?: string[] } = {}) {
  const mic = options.mic ?? fakeMicrophone(options.types ? { types: options.types } : {});
  const inserted: string[] = [];
  const requests: Pending[] = [];
  const timers: { ms: number; callback: () => void; live: boolean }[] = [];
  const updates = { count: 0 };
  const controllers: { hostDisconnected?(): void }[] = [];
  const deps: DictationDeps = {
    status: async () => {
      if (options.status instanceof Error) throw options.status;
      return options.status ?? READY;
    },
    transcribe: (request, signal) => new Promise((resolve, reject) => {
      requests.push({ request, signal, resolve, reject });
      signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }),
    platform: mic.platform,
    insert: (text) => { inserted.push(text); },
    isCallRunning: options.callRunning ?? (() => false),
    now: () => mic.clock.now,
    setTimeout: (callback, ms) => {
      const timer = { ms, callback, live: true };
      timers.push(timer);
      return () => { timer.live = false; };
    },
  };
  const controller = new DictationController({ requestUpdate: () => { updates.count += 1; }, addController: (c) => { controllers.push(c); } }, deps);
  return { controller, mic, inserted, requests, timers, updates, controllers };
}

/** Lets the open microphone and recorder start. */
async function recording(h: ReturnType<typeof harness>, start: () => void) {
  start();
  await settle();
  assert.equal(h.controller.state.phase, "recording");
  return h.mic.engines().at(-1)!;
}

test("it reads the gateway's status on construction and shows its reason when dictation is unavailable", async () => {
  const unavailable = harness({ status: { ...READY, available: false, reason: "Add a provider in Settings → Models." } });
  assert.equal(unavailable.controller.state.available, false, "unavailable while the status is unread");
  await settle();
  assert.deepEqual([unavailable.controller.state.enabled, unavailable.controller.state.reason], [false, "Add a provider in Settings → Models."]);
  assert.equal(unavailable.controller.state.status?.available, false);
  const ready = harness();
  await settle();
  assert.deepEqual([ready.controller.state.available, ready.controller.state.reason], [true, undefined]);
  const failed = harness({ status: new Error("offline") });
  await settle();
  assert.equal(failed.controller.state.available, false);
  assert.match(failed.controller.state.reason ?? "", /could not check/u);
});

test("holding the button records, and releasing it transcribes and inserts the trimmed text without sending anything", async () => {
  const h = harness();
  await settle();
  const engine = await recording(h, () => h.controller.press());
  assert.equal(h.controller.state.enabled, true, "the button stays usable to stop");
  engine.emit(1_000);
  h.mic.clock.now += 1_500;
  h.controller.release();
  await settle();
  assert.equal(h.controller.state.phase, "transcribing");
  assert.deepEqual(h.mic.tracks.map((track) => track.stopped), [1], "the microphone is released as it stops");
  assert.equal(h.controller.state.reason, "Dictation is turning your recording into text.");
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0]!.request.audio.mimeType, "audio/webm");
  assert.equal(Buffer.from(h.requests[0]!.request.audio.data, "base64").length, 1_004);
  h.requests[0]!.resolve({ text: "  open the file \n" });
  await settle();
  assert.deepEqual(h.inserted, ["open the file"]);
  assert.equal(h.controller.state.phase, "idle");
  assert.equal(h.requests.length, 1);
});

test("a tap under 300 ms is discarded: no request, no text, and the microphone is released", async () => {
  const h = harness();
  await settle();
  const engine = await recording(h, () => h.controller.press());
  engine.emit(500);
  h.mic.clock.now += 299;
  h.controller.release();
  await settle();
  assert.equal(h.controller.state.phase, "idle");
  assert.equal(h.controller.state.error, undefined);
  assert.equal(h.requests.length, 0);
  assert.deepEqual(h.inserted, []);
  assert.deepEqual(h.mic.tracks.map((track) => track.stopped), [1]);
  h.controller.release();
  assert.equal(h.controller.state.phase, "idle", "a stray release does nothing");
});

test("the keyboard toggles: one press starts a latched recording, the next ends it, and a pointer release does not", async () => {
  const h = harness();
  await settle();
  await recording(h, () => h.controller.toggle());
  h.mic.engines()[0]!.emit(100);
  h.mic.clock.now += 5_000;
  h.controller.release();
  assert.equal(h.controller.state.phase, "recording");
  h.controller.toggle();
  await settle();
  assert.equal(h.controller.state.phase, "transcribing");
  h.requests[0]!.resolve({ text: "done" });
  await settle();
  assert.deepEqual(h.inserted, ["done"]);
});

test("a second click ends a latched recording", async () => {
  const h = harness();
  await settle();
  await recording(h, () => h.controller.toggle());
  h.mic.engines()[0]!.emit(100);
  h.mic.clock.now += 1_000;
  h.controller.press();
  await settle();
  assert.equal(h.controller.state.phase, "transcribing");
  h.controller.release();
  assert.equal(h.controller.state.phase, "transcribing", "the click's own release changes nothing");
});

test("cancel while recording drops the audio: no request, no text, microphone released", async () => {
  const h = harness();
  await settle();
  const engine = await recording(h, () => h.controller.press());
  engine.emit(800);
  h.mic.clock.now += 1_000;
  h.controller.cancel();
  await settle();
  assert.equal(h.controller.state.phase, "idle");
  assert.equal(h.requests.length, 0);
  assert.deepEqual(h.mic.tracks.map((track) => track.stopped), [1]);
  assert.equal(h.timers.every((timer) => !timer.live), true, "the two-minute stop is cancelled");
});

test("cancel while transcribing withdraws the request and a late answer inserts nothing", async () => {
  const h = harness();
  await settle();
  const engine = await recording(h, () => h.controller.press());
  engine.emit(800);
  h.mic.clock.now += 1_000;
  h.controller.release();
  await settle();
  h.controller.cancel();
  assert.equal(h.requests[0]!.signal?.aborted, true);
  h.requests[0]!.resolve({ text: "too late" });
  await settle();
  assert.deepEqual(h.inserted, []);
  assert.equal(h.controller.state.phase, "idle");
});

test("cancel while the microphone is opening stops it as soon as it is granted", async () => {
  const mic = fakeMicrophone({ waits: true });
  const h = harness({ mic });
  await settle();
  h.controller.press();
  await settle();
  assert.equal(h.controller.state.phase, "requesting");
  h.controller.cancel();
  mic.grant();
  await settle();
  assert.equal(h.controller.state.phase, "idle");
  assert.deepEqual(mic.tracks.map((track) => track.stopped), [1]);
  assert.deepEqual(mic.engines().map((engine) => engine.state), ["inactive"], "the late recorder is stopped at once");
});

test("a release while the microphone is still opening ends the recording once it starts, unless it was a tap", async () => {
  const mic = fakeMicrophone({ waits: true });
  const h = harness({ mic });
  await settle();
  h.controller.press();
  await settle();
  mic.clock.now += 100;
  h.controller.release();
  assert.equal(h.controller.state.phase, "idle", "a tap before the microphone opened is discarded");
  mic.grant();
  await settle();
  assert.deepEqual(mic.tracks.map((track) => track.stopped), [1]);

  h.controller.press();
  await settle();
  mic.clock.now += 2_000;
  h.controller.release();
  mic.grant();
  await settle();
  assert.equal(h.controller.state.phase, "transcribing");
});

test("a recording stops itself after two minutes, or just before the size cap, and is sent", async () => {
  const timed = harness();
  await settle();
  const engine = await recording(timed, () => timed.controller.toggle());
  engine.emit(100);
  const timer = timed.timers.find((candidate) => candidate.live)!;
  assert.equal(timer.ms, MAX_DURATION_MS);
  timed.mic.clock.now += MAX_DURATION_MS;
  timer.callback();
  await settle();
  assert.equal(timed.controller.state.phase, "transcribing");
  assert.equal(timed.requests.length, 1);

  const large = harness();
  await settle();
  const big = await recording(large, () => large.controller.toggle());
  big.emit(AUTO_STOP_BYTES);
  await settle();
  assert.equal(large.controller.state.phase, "transcribing");
  assert.equal(large.requests.length, 1);
  assert.ok(Buffer.from(large.requests[0]!.request.audio.data, "base64").length <= MAX_AUDIO_BYTES);
});

test("a transport failure is retried once, and a second one drops the audio with a plain sentence", async () => {
  const h = harness();
  await settle();
  const engine = await recording(h, () => h.controller.press());
  engine.emit(300);
  h.mic.clock.now += 1_000;
  h.controller.release();
  await settle();
  h.requests[0]!.reject(new TypeError("fetch failed"));
  await settle();
  assert.equal(h.requests.length, 2, "one retry");
  assert.equal(h.requests[1]!.request.audio.data, h.requests[0]!.request.audio.data);
  h.requests[1]!.reject(new Error("Could not reach HUI."));
  await settle();
  assert.equal(h.requests.length, 2);
  assert.deepEqual([h.controller.state.phase, h.controller.state.error], ["error", DICTATION_FAILED]);
  assert.deepEqual(h.inserted, []);

  const again = harness();
  await settle();
  const second = await recording(again, () => again.controller.press());
  second.emit(300);
  again.mic.clock.now += 1_000;
  again.controller.release();
  await settle();
  again.requests[0]!.reject(new GatewayHttpError(503, "/__hui/transcriptions returned HTTP 503"));
  await settle();
  again.requests[1]!.resolve({ text: "second time" });
  await settle();
  assert.deepEqual(again.inserted, ["second time"]);
});

test("the gateway's own explanation is shown as it is and never retried", async () => {
  for (const [status, message] of [[409, "Add a provider in Settings → Models."], [400, "Unsupported audio."], [413, "The recording is too large."], [502, "The provider said no."]] as const) {
    const h = harness();
    await settle();
    const engine = await recording(h, () => h.controller.press());
    engine.emit(300);
    h.mic.clock.now += 1_000;
    h.controller.release();
    await settle();
    h.requests[0]!.reject(new GatewayHttpError(status, message));
    await settle();
    assert.equal(h.requests.length, 1, `${status} is not retried`);
    assert.deepEqual([h.controller.state.phase, h.controller.state.error], ["error", message]);
  }
});

test("a refused microphone shows a call's sentence, and the next press clears it", async () => {
  const denied = new DOMException("no", "NotAllowedError");
  const h = harness({ mic: fakeMicrophone({ denied }) });
  await settle();
  h.controller.press();
  await settle();
  assert.deepEqual([h.controller.state.phase, h.controller.state.error], ["error", microphoneErrorMessage(denied, { secure: true, desktop: false })]);
  assert.equal(h.controller.state.enabled, true);
  h.controller.cancel();
  assert.deepEqual([h.controller.state.phase, h.controller.state.error], ["idle", undefined]);
});

test("a call that holds the microphone refuses dictation with its reason, and no microphone is opened", async () => {
  let call = true;
  const h = harness({ callRunning: () => call });
  await settle();
  assert.deepEqual([h.controller.state.enabled, h.controller.state.reason], [false, "A call is using the microphone."]);
  h.controller.press();
  h.controller.toggle();
  await settle();
  assert.equal(h.controller.state.phase, "idle");
  assert.equal(h.mic.engines().length, 0);
  call = false;
  assert.equal(h.controller.state.enabled, true);
});

test("a transcript with no words, a recording past the cap and a type the gateway refuses never reach the composer", async () => {
  const quiet = harness();
  await settle();
  const engine = await recording(quiet, () => quiet.controller.press());
  engine.emit(300);
  quiet.mic.clock.now += 1_000;
  quiet.controller.release();
  await settle();
  quiet.requests[0]!.resolve({ text: "  \n" });
  await settle();
  assert.deepEqual([quiet.controller.state.error, quiet.inserted], [NOTHING_HEARD, []]);

  const long = harness();
  await settle();
  const huge = await recording(long, () => long.controller.toggle());
  long.mic.clock.now += 1_000;
  huge.emit(MAX_AUDIO_BYTES);
  await settle();
  assert.equal(long.controller.state.error, RECORDING_TOO_LONG);
  assert.equal(long.requests.length, 0);

  const odd = harness({ mic: fakeMicrophone({ types: [] }) });
  await settle();
  const raw = await recording(odd, () => odd.controller.press());
  raw.mimeType = "video/x-matroska";
  raw.emit(300);
  odd.mic.clock.now += 1_000;
  odd.controller.release();
  await settle();
  assert.equal(odd.controller.state.error, UNSUPPORTED_AUDIO);
  assert.equal(odd.requests.length, 0);
});

test("leaving the page cancels, and a recorder that fails on its own reports it", async () => {
  const h = harness();
  await settle();
  assert.equal(h.controllers.length, 1, "it registers with its host");
  const engine = await recording(h, () => h.controller.press());
  h.controllers[0]!.hostDisconnected?.();
  assert.equal(h.controller.state.phase, "idle");
  assert.deepEqual(h.mic.tracks.map((track) => track.stopped), [1]);
  assert.equal(engine.state, "inactive");

  const failing = harness();
  await settle();
  const broken = await recording(failing, () => failing.controller.toggle());
  broken.fail();
  assert.deepEqual([failing.controller.state.phase, failing.controller.state.error], ["error", "Recording stopped unexpectedly. Try again."]);
  assert.equal(failing.requests.length, 0);
});
