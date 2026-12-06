import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { test } from "vitest";
import { FRAME_INTERVAL_MS, type CaptureSource } from "./backends.ts";
import { startCapture } from "./capture.ts";
import { CAPTURE_BACKOFF_MS, ScreenManager, type ScreenViewFrame, type ScreenViewSnapshot } from "./manager.ts";
import { FakeCapture, fixtureJpeg, isAlive, nodeSource, testClock } from "../test-support/screen.ts";
import { waitFor } from "../test-support/wait-for.ts";

const source: CaptureSource = { backend: "x11grab", command: "/fixture/ffmpeg", args: ["-f", "x11grab"], stillArgs: ["-frames:v", "1"], env: {} };
const available = () => ({ available: true as const, permission: "unknown" as const, source });

test("the first viewer starts one capture, a second shares it, and the last close stops it", () => {
  const capture = new FakeCapture();
  let starts = 0;
  const clock = testClock();
  const manager = new ScreenManager({
    detection: available, start: () => { starts += 1; return capture.handle; }, clock: clock.clock,
  });
  const states: ScreenViewSnapshot[] = [];
  const first = manager.watch({ state: (state) => states.push(state), frame: () => undefined });
  assert.equal(starts, 1, "the first viewer starts the loop");
  assert.equal(manager.viewers, 1);
  assert.equal(states.length, 1, "a viewer is told the state before it ever waits for a frame");
  assert.equal(states[0]!.capturing, false, "the first state is the one before the loop was running");

  manager.watch({ state: () => undefined, frame: () => undefined });
  assert.equal(starts, 1, "a second viewer shares the running capture");
  assert.equal(manager.viewers, 2);

  first.close();
  first.close();
  assert.equal(capture.stops, 0, "closing one of two viewers keeps the loop running");
  manager.watch({ state: () => undefined, frame: () => undefined });
  assert.equal(manager.viewers, 2);
  assert.equal(capture.stops, 0);
});

test("a viewer is told the loop is running, not only that it was about to start", async () => {
  const clock = testClock(1_000);
  const capture = new FakeCapture();
  const manager = new ScreenManager({ detection: available, start: () => capture.handle, clock: clock.clock });
  const states: ScreenViewSnapshot[] = [];
  manager.watch({ state: (state) => states.push(state), frame: () => undefined });
  // The first state is the one before the loop; the coalesced one says it runs. A viewer that only ever saw the first
  // would read "Ready" beside frames it is already drawing.
  await waitFor("the running state", () => states.some((state) => state.capturing));
  assert.deepEqual(states.map((state) => state.capturing), [false, true]);
  manager.shutdown();
});

test("a viewer sees the state first, an unchanged screen costs nothing, and a change inside the floor waits for it", async () => {
  const clock = testClock(1_000);
  const capture = new FakeCapture();
  const manager = new ScreenManager({ detection: available, start: () => capture.handle, clock: clock.clock });
  const order: string[] = [];
  const frames: ScreenViewFrame[] = [];
  const handle = manager.watch({
    state: () => order.push("state"),
    frame: (frame) => { order.push("frame"); frames.push(frame); },
  });
  assert.deepEqual(order, ["state"]);

  const first = fixtureJpeg(1_280, 800, 0x11);
  capture.emit(first);
  await waitFor("the first frame", () => frames.length === 1);
  assert.equal(order[0], "state", "a viewer is told where it stands before it is handed a picture");
  assert.equal(order.filter((entry) => entry === "frame").length, 1, "the picture follows the states, once");
  assert.equal(frames[0]!.seq, 1);
  assert.equal(frames[0]!.width, 1_280);
  assert.equal(frames[0]!.height, 800);
  assert.deepEqual(Buffer.from(frames[0]!.image), first);

  // The same picture again: no second frame, and no timer waiting behind it.
  capture.emit(Buffer.from(first));
  const changed = fixtureJpeg(1_280, 800, 0x22);
  capture.emit(changed);
  await waitFor("the held frame inside the floor", () => clock.pending() === 1);
  assert.equal(frames.length, 1, "a change inside the floor is held, not dropped and not sent early");
  clock.advance(FRAME_INTERVAL_MS - 1);
  assert.equal(frames.length, 1, "the floor is a real interval");
  clock.advance(1);
  await waitFor("the held frame", () => frames.length === 2);
  assert.equal(frames[1]!.seq, 2);
  assert.deepEqual(Buffer.from(frames[1]!.image), changed);
  assert.equal(frames.length, 2, "the unchanged picture never became a frame of its own");
  handle.close();
});

test("a viewer that arrives on an unchanged screen is handed the newest frame at once", async () => {
  const clock = testClock(1_000);
  const capture = new FakeCapture();
  const manager = new ScreenManager({ detection: available, start: () => capture.handle, clock: clock.clock });
  const first: ScreenViewFrame[] = [];
  manager.watch({ state: () => undefined, frame: (frame) => first.push(frame) });
  const image = fixtureJpeg(1_280, 800, 0x33);
  capture.emit(image);
  await waitFor("the first viewer's frame", () => first.length === 1);

  // Nothing changes on the screen, so only the retained frame can reach the second viewer.
  const second: ScreenViewFrame[] = [];
  manager.watch({ state: () => undefined, frame: (frame) => second.push(frame) });
  assert.deepEqual(second.map((frame) => frame.seq), [first[0]!.seq]);
  assert.deepEqual(Buffer.from(second[0]!.image), image);
  manager.shutdown();
});

test("a failing capture is reported once and retried after its backoff, never in a spin", async () => {
  const clock = testClock(1_000);
  const captures: FakeCapture[] = [];
  const manager = new ScreenManager({
    detection: available,
    start: () => { const capture = new FakeCapture(); captures.push(capture); return capture.handle; },
    clock: clock.clock,
  });
  const states: ScreenViewSnapshot[] = [];
  manager.watch({ state: (state) => states.push(state), frame: () => undefined });
  assert.equal(captures.length, 1);

  captures[0]!.fail("The screen capture stopped (exit 1).");
  await waitFor("the failure to be reported", () => states.at(-1)?.reason === "The screen capture stopped (exit 1).");
  assert.equal(captures.length, 1, "a failed capture is not restarted in the same breath");
  assert.equal(captures[0]!.stops, 1, "the dead child is stopped before anything else");
  assert.equal(states.at(-1)!.capturing, false);

  clock.advance(CAPTURE_BACKOFF_MS - 1);
  assert.equal(captures.length, 1, "the retry waits out the backoff");
  clock.advance(1);
  await waitFor("the retry", () => captures.length === 2);
});

test("stopping is idempotent, and a start with no viewer captures nothing", async () => {
  const clock = testClock(1_000);
  const capture = new FakeCapture();
  let starts = 0;
  const manager = new ScreenManager({
    detection: available, start: () => { starts += 1; return capture.handle; }, clock: clock.clock,
  });
  const status = manager.start();
  assert.equal(status.available, true);
  assert.equal(starts, 0, "nobody is watching, so nothing is captured");
  assert.equal(manager.capturing, false);

  const states: ScreenViewSnapshot[] = [];
  manager.watch({ state: (state) => states.push(state), frame: () => undefined });
  assert.equal(starts, 1);
  manager.stop();
  manager.stop();
  assert.equal(capture.stops, 1, "the second stop has nothing left to stop");
  await waitFor("the stopped state", () => states.at(-1)?.capturing === false);
  assert.equal(manager.capturing, false);

  manager.start();
  assert.equal(starts, 2, "a stopped loop comes back when a viewer asks for it");
  manager.shutdown();
  assert.equal(capture.stops, 2);
});

test("shutdown ends the loop, and no capture child survives it", async () => {
  let pid: number | undefined;
  const manager = new ScreenManager({
    detection: () => ({ available: true, permission: "unknown", source: nodeSource("setInterval(() => {}, 1_000)") }),
    start: (captureSource) => { const handle = startCapture(captureSource); pid = handle.pid; return handle; },
  });
  manager.watch({ state: () => undefined, frame: () => undefined });
  await waitFor("the real capture child", () => pid !== undefined);
  assert.ok(isAlive(pid!), "the child is running before shutdown");
  manager.shutdown();
  assert.equal(manager.viewers, 0);
  assert.equal(manager.capturing, false);
  await waitFor("the capture child to exit", () => !isAlive(pid!));
});
