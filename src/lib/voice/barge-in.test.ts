import assert from "node:assert/strict";
import { test } from "vitest";

import { BargeInDetector, type BargeInPhase, isEcho, MAX_LEVEL, meaningful, MIN_LEVEL, Pcm16kResampler, speechLevel } from "./barge-in.ts";

const rate = 16000;
const frame = 1024;
const tone = (start: number, length: number) => Float32Array.from({ length }, (_, index) => 0.5 * Math.sin((2 * Math.PI * 300 * (start + index)) / rate));
let seed = 1;
const noise = (length: number, amplitude: number) => Float32Array.from({ length }, () => {
  seed = (seed * 16807) % 2147483647;
  return (seed / 2147483647 - 0.5) * 2 * amplitude;
});
const pcmOf = (input: Float32Array) => Int16Array.from(input, (sample) => Math.round(sample * 0x7fff));
const playing = (detector: BargeInDetector, seconds: number) => {
  for (let at = 0; at < seconds * rate; at += frame) detector.handlePlaybackAudio(tone(at, frame), rate);
  return Math.ceil((seconds * rate) / frame) * frame;
};
const feed = (detector: BargeInDetector, frames: number, make: () => Float32Array, phase: BargeInPhase) => {
  for (let index = 0; index < frames; index++) {
    const input = make();
    const result = detector.observeMic(input, rate, pcmOf(input), phase, true);
    if (result.triggered) return result;
  }
  return undefined;
};
const hiss = (rms: number) => noise(frame, rms * Math.sqrt(3));
const voice = (rms: number) => {
  let at = 0;
  return () => {
    const sound = Float32Array.from({ length: frame }, (_, index) => rms * Math.SQRT2 * Math.sin((2 * Math.PI * 210 * (at + index)) / rate));
    at += frame;
    const under = hiss(rms / 10);
    return sound.map((sample, index) => sample + (under[index] ?? 0));
  };
};

test("streams normally only while listening or hearing, and buffers for barge-in otherwise", () => {
  const detector = new BargeInDetector(rate);
  assert.equal(detector.shouldStreamMicNormally("listening"), true);
  assert.equal(detector.shouldStreamMicNormally("hearing"), true);
  for (const phase of ["thinking", "tool", "speaking", "inactive", "error"] as const) assert.equal(detector.shouldStreamMicNormally(phase), false);
  assert.equal(feed(detector, 20, () => noise(frame, 0.5), "listening"), undefined, "a loud voice while listening is streamed anyway, never a barge-in");
});

test("takes the playback's own echo for echo while speaking", () => {
  const detector = new BargeInDetector(rate);
  const end = playing(detector, 1);
  let at = end - 10 * frame - 0.1 * rate;
  assert.equal(feed(detector, 10, () => {
    const echo = tone(at, frame);
    at += frame;
    return echo;
  }, "speaking"), undefined);
});

test("interrupts after five frames of sound the playback does not explain, then streams until reset", () => {
  const detector = new BargeInDetector(rate);
  playing(detector, 1);
  const result = feed(detector, 20, () => noise(frame, 0.5), "speaking");
  assert(result?.preroll && result.metrics);
  assert(result.metrics.residualRatio >= 0.62 && result.metrics.micRms >= 0.018);
  assert.equal(result.preroll.length, 5 * frame);
  assert.equal(detector.isStreaming(), true);
  detector.resetStreaming();
  assert.equal(detector.isStreaming(), false);
  const again = feed(detector, 20, () => noise(frame, 0.5), "speaking");
  assert.equal(again?.preroll?.length, 5 * frame, "what was streamed is not sent again as the next trigger's preroll");
});

test("hears a quiet microphone over its own noise floor: a voice at 0.006 over a floor of 0.001", () => {
  const detector = new BargeInDetector(rate);
  playing(detector, 1);
  assert.equal(feed(detector, 32, () => hiss(0.001), "speaking"), undefined);
  assert(Math.abs(detector.floor - 0.001) < 0.0003, `floor ${detector.floor}`);
  assert.equal(speechLevel(detector.floor), Math.max(MIN_LEVEL, detector.floor * 3.5));
  const result = feed(detector, 10, voice(0.006), "speaking");
  assert(result?.metrics, "a quiet voice triggers");
  assert(result.metrics.micRms < MAX_LEVEL);
});

test("never triggers on steady noise at the floor, however long, nor on near silence", () => {
  const detector = new BargeInDetector(rate);
  playing(detector, 1);
  assert.equal(feed(detector, 300, () => hiss(0.001), "speaking"), undefined);
  const silent = new BargeInDetector(rate);
  playing(silent, 1);
  assert.equal(feed(silent, 100, () => hiss(0.00005), "speaking"), undefined);
  assert.equal(speechLevel(silent.floor), MIN_LEVEL);
  assert.equal(feed(silent, 20, () => hiss(0.002), "speaking"), undefined);
});

test("does not take the playback's echo for a quiet voice: its residual ratio stays low", () => {
  const detector = new BargeInDetector(rate);
  const end = playing(detector, 2);
  assert.equal(feed(detector, 16, () => hiss(0.001), "speaking"), undefined);
  detector.takeLevels();
  let at = end - 10 * frame - 0.1 * rate;
  assert.equal(feed(detector, 10, () => {
    const under = hiss(0.0002);
    const echo = tone(at, frame).map((sample, index) => sample * 0.02 + (under[index] ?? 0));
    at += frame;
    return echo;
  }, "speaking"), undefined);
  const [levels] = detector.takeLevels();
  assert(levels?.playing && levels.meanRms > levels.level, JSON.stringify(levels));
  assert(levels.candidates < 5, JSON.stringify(levels));
});

test("tells real words from filler, and the agent's own echo from the speaker", () => {
  assert.equal(meaningful("um"), false);
  assert.equal(meaningful("uh hmm"), false);
  assert.equal(meaningful("stop"), true);
  assert.equal(meaningful("what's the status of the apple pay fix"), true);
  const said = ["The Apple Pay fix is ready. The payment sheet passed its tests, and the change is waiting for your review."];
  assert.equal(isEcho("the apple pay fix is ready", said), true);
  assert.equal(isEcho("the payment sheet passed its tests", said), true);
  assert.equal(isEcho("what is blocking the apple pay release", said), false);
  assert.equal(isEcho("stop", said), false, "short replies are the speaker's even when the agent said them");
});

test("resamples microphone audio to 16 kHz PCM16 without losing samples across frames", () => {
  const resampler = new Pcm16kResampler();
  const input = Float32Array.from({ length: 4800 }, (_, index) => 0.5 * Math.sin((2 * Math.PI * 440 * index) / 48000));
  const first = resampler.push(input.subarray(0, 1024), 48000);
  const second = resampler.push(input.subarray(1024), 48000);
  assert.equal(first.length + second.length, 1600);
  assert.ok(Math.max(...second.map((sample) => Math.abs(sample))) > 10_000);
  resampler.reset();
  const again = resampler.push(Float32Array.from({ length: 480 }, () => 0.5), 48000);
  assert.equal(again.length, 160);
  assert.ok(again.every((sample) => Math.abs(sample - Math.round(0.5 * 0x7fff)) <= 1));
});
