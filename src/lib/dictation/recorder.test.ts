/** A recording keeps audio in memory until `stop()`, stops the microphone on every way out and reports a refused microphone in a call's words. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { blobToBase64, recordingSupported, startRecording, RecordingCancelled } from "./recorder.ts";
import { fakeMicrophone } from "./fakes.ts";
import { AUTO_STOP_BYTES } from "./state.ts";
import { microphoneErrorMessage } from "../voice/voice.ts";

test("a recording asks for the preferred type, hands audio back only through stop() and then releases the microphone", async () => {
  const mic = fakeMicrophone({ types: ["audio/webm;codecs=opus", "audio/mp4"] });
  const recording = await startRecording(mic.platform);
  const engine = mic.engines()[0]!;
  assert.equal(engine.options?.mimeType, "audio/webm;codecs=opus");
  assert.equal(engine.timeslice, 1_000);
  engine.emit(100);
  engine.emit(50);
  assert.equal(recording.bytes, 150);
  assert.deepEqual(mic.tracks.map((track) => track.stopped), [0], "the microphone stays open while recording");
  mic.clock.now += 2_500;
  const audio = await recording.stop();
  assert.equal(audio.bytes, 154, "the recorder's final chunk is included");
  assert.equal(audio.blob.size, 154);
  assert.equal(audio.mimeType, "audio/webm;codecs=opus");
  assert.equal(audio.durationMs, 2_500);
  assert.deepEqual(mic.tracks.map((track) => track.stopped), [1]);
});

test("without a supported preferred type the browser picks, and its choice is reported", async () => {
  const mic = fakeMicrophone({ types: [] });
  const recording = await startRecording(mic.platform);
  const engine = mic.engines()[0]!;
  assert.equal(engine.options, undefined);
  engine.mimeType = "audio/mp4";
  assert.equal((await recording.stop()).mimeType, "audio/mp4");
});

test("cancel drops the chunks and stops the microphone, and a stop after it has no audio to give", async () => {
  const mic = fakeMicrophone();
  const recording = await startRecording(mic.platform);
  mic.engines()[0]!.emit(500);
  recording.cancel();
  recording.cancel();
  assert.equal(recording.bytes, 0);
  assert.deepEqual(mic.tracks.map((track) => track.stopped), [1]);
  assert.equal(mic.engines()[0]!.state, "inactive");
  await assert.rejects(recording.stop(), RecordingCancelled);
});

test("a refused microphone is a call's sentence, and nothing is left open", async () => {
  const denied = new DOMException("no", "NotAllowedError");
  const mic = fakeMicrophone({ denied });
  await assert.rejects(startRecording(mic.platform), (error: Error) => error.message === microphoneErrorMessage(denied, { secure: true, desktop: false }));
  assert.equal(mic.engines().length, 0);
  const missing = fakeMicrophone({ denied: new DOMException("none", "NotFoundError") });
  await assert.rejects(startRecording(missing.platform), /No microphone was found/u);
});

test("a platform without a recorder or a microphone cannot record, and says why", async () => {
  const mic = fakeMicrophone({ context: { secure: false, desktop: false } });
  const platform = { ...mic.platform, getUserMedia: undefined };
  assert.equal(recordingSupported(platform), false);
  assert.equal(recordingSupported({ ...mic.platform, MediaRecorder: undefined }), false);
  assert.equal(recordingSupported(mic.platform), true);
  await assert.rejects(startRecording(platform), (error: Error) => error.message === microphoneErrorMessage(undefined, { secure: false, desktop: false }));
});

test("a recorder that fails to start releases the stream it was given", async () => {
  const mic = fakeMicrophone();
  const platform = { ...mic.platform, MediaRecorder: class { constructor() { throw new Error("unsupported"); } } as never };
  await assert.rejects(startRecording(platform), /could not start recording/u);
  assert.deepEqual(mic.tracks.map((track) => track.stopped), [1]);
});

test("a recording that reaches the size guard reports it once, and one that fails reports itself and drops its audio", async () => {
  const mic = fakeMicrophone();
  let limits = 0;
  const errors: string[] = [];
  const recording = await startRecording(mic.platform, { onLimit: () => { limits += 1; }, onError: (message) => errors.push(message) });
  const engine = mic.engines()[0]!;
  engine.emit(AUTO_STOP_BYTES - 1);
  assert.equal(limits, 0);
  engine.emit(1);
  engine.emit(10);
  assert.equal(limits, 1);
  engine.fail();
  assert.deepEqual(errors, ["Recording stopped unexpectedly. Try again."]);
  assert.equal(recording.bytes, 0);
  assert.deepEqual(mic.tracks.map((track) => track.stopped), [1]);
});

test("base64 is canonical", async () => {
  assert.equal(await blobToBase64(new Blob([new Uint8Array([104, 105, 33])])), "aGkh");
  const large = new Uint8Array(70_000).fill(255);
  assert.equal(Buffer.from(await blobToBase64(new Blob([large])), "base64").length, 70_000);
});

test("a stop before the microphone delivered a frame keeps it open until that frame, then sends it", async () => {
  const mic = fakeMicrophone();
  const recording = await startRecording(mic.platform);
  const engine = mic.engines()[0]!;
  // The operator released within the device's own latency: nothing has arrived yet.
  const stopping = recording.stop();
  assert.deepEqual(mic.tracks.map((track) => track.stopped), [0], "the microphone is still open while the frame arrives");
  engine.emit(80);
  const audio = await stopping;
  assert.equal(audio.bytes, 84, "the first frame is in the recording, with the flush that ends it");
  assert.deepEqual(mic.tracks.map((track) => track.stopped), [1]);
});

test("a device that never delivers a frame ends at the bound and reports the empty recording", async () => {
  const mic = fakeMicrophone();
  const recording = await startRecording(mic.platform, { firstAudioGraceMs: 5 });
  const engine = mic.engines()[0]!;
  // A microphone that is open but silent: the stop still has to end, or the composer would wait forever.
  engine.stop = function stop(this: typeof engine) {
    this.state = "inactive";
    this.onstop?.();
  } as typeof engine.stop;
  const audio = await recording.stop();
  assert.equal(audio.bytes, 0);
  assert.deepEqual(mic.tracks.map((track) => track.stopped), [1]);
});
