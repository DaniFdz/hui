import assert from "node:assert/strict";
import { test } from "vitest";
import { ScreenManager } from "../screen/manager.ts";
import { FakeCapture, fixtureJpeg, testClock } from "../test-support/screen.ts";
import { waitFor } from "../test-support/wait-for.ts";
import { parseScreenWait, SCREEN_WAIT_MAX_MS, screenTool, ScreenToolError } from "./screen.ts";

const source = { backend: "x11grab" as const, command: "/fixture/ffmpeg", args: [], stillArgs: [], env: {} };
const available = () => ({ available: true as const, permission: "unknown" as const, source });

function harness() {
  const clock = testClock(1_000);
  const captures: FakeCapture[] = [];
  const manager = new ScreenManager({
    detection: available,
    start: () => { const capture = new FakeCapture(); captures.push(capture); return capture.handle; },
    clock: clock.clock,
  });
  return { clock, captures, manager };
}

test("the tool is refused while the operator has it off, and on a gateway that cannot capture", async () => {
  const { manager } = harness();
  await assert.rejects(screenTool({ manager }, {}, { enabled: false }), (error: unknown) => {
    assert.ok(error instanceof ScreenToolError);
    assert.equal(error.status, 409);
    assert.match(error.message, /Settings → Tools → Screen/u);
    return true;
  });
  const headless = new ScreenManager({ detection: () => ({ available: false, permission: "unknown", reason: "This gateway has no display to capture." }) });
  await assert.rejects(screenTool({ manager: headless }, {}, { enabled: true }), /no display to capture/u);
  assert.equal(headless.viewers, 0, "a refusal leaves no viewer behind");
});

test("a still is one JPEG of the newest frame, and the call leaves no viewer or capture running", async () => {
  const { manager, captures } = harness();
  const pending = screenTool({ manager }, {}, { enabled: true });
  const image = fixtureJpeg(1_280, 800, 0x21);
  assert.equal(captures.length, 1, "the call is a viewer: it starts the capture");
  captures[0]!.emit(image);
  const result = await pending;
  assert.deepEqual(result.image, { data: image.toString("base64"), mimeType: "image/jpeg" });
  assert.deepEqual({ width: result.details["width"], height: result.details["height"] }, { width: 1_280, height: 800 });
  assert.equal(result.details["backend"], "x11grab");
  assert.match(result.text, /^Captured this gateway's screen\. 1280×800, read-only; nothing was stored\.$/u);
  assert.equal(manager.viewers, 0, "the only viewer left, so the capture stopped with it");
  assert.equal(captures[0]!.stops, 1);
});

test("waitMs answers the frame that changed, and says so when nothing did", async () => {
  const { manager, captures, clock } = harness();
  const first = fixtureJpeg(1_280, 800, 0x21);
  const second = fixtureJpeg(1_280, 800, 0x22);
  // A second viewer only watches the loop, so the test can synchronise on the frames the manager actually sent.
  const seen: number[] = [];
  const spy = manager.watch({ state: () => undefined, frame: (frame) => seen.push(frame.seq) });

  const waiting = screenTool({ manager }, { waitMs: 5_000 }, { enabled: true });
  captures[0]!.emit(first);
  await waitFor("the first frame to leave the loop", () => seen.length === 1);
  // The first frame is the call's baseline; the change arrives inside the 250 ms floor, which the fake clock passes.
  captures[0]!.emit(second);
  await waitFor("the held frame", () => clock.pending() === 1);
  clock.advance(250);
  await waitFor("the changed frame to leave the loop", () => seen.length === 2);
  const changed = await waiting;
  assert.equal(changed.image!.data, second.toString("base64"));
  assert.match(changed.text, /^The screen changed after \d+ ms; this is the new frame\./u);

  // The retained frame answers at once; the call then waits out its own waitMs, which is the behaviour under test.
  const still = await screenTool({ manager }, { waitMs: 150 }, { enabled: true });
  assert.equal(still.image!.data, second.toString("base64"), "an unchanged screen answers with the newest frame");
  assert.match(still.text, /^The screen did not change in 150 ms; this is the newest frame\./u);
  spy.close();
});

test("a call that gets no frame refuses instead of hanging, and still leaves no viewer", async () => {
  const { manager } = harness();
  await assert.rejects(screenTool({ manager, firstFrameMs: 100 }, {}, { enabled: true }), (error: unknown) => {
    assert.ok(error instanceof ScreenToolError);
    assert.equal(error.status, 504);
    return true;
  });
  assert.equal(manager.viewers, 0);
  assert.equal(manager.capturing, false);
});

test("waitMs is bounded, and a value outside it names the bound", () => {
  assert.equal(parseScreenWait(undefined), undefined);
  assert.equal(parseScreenWait(500), 500);
  assert.throws(() => parseScreenWait(0), /between 100 and 30000/u);
  assert.throws(() => parseScreenWait(SCREEN_WAIT_MAX_MS + 1), /between 100 and 30000/u);
  assert.throws(() => parseScreenWait("soon"), /waitMs must be a number/u);
});

test("a failing capture is reported by the tool with the backend's own sentence", async () => {
  const { manager, captures } = harness();
  const waiting = screenTool({ manager, firstFrameMs: 5_000 }, {}, { enabled: true });
  captures[0]!.fail("Unknown input format: 'x11grab'.");
  await assert.rejects(waiting, (error: unknown) => {
    assert.ok(error instanceof ScreenToolError);
    assert.equal(error.status, 502);
    assert.match(error.message, /x11grab/u);
    return true;
  });
  assert.equal(manager.viewers, 0);
  // The loop retries on its own schedule, not because a call asked it to.
  assert.equal(captures.length, 1);
});
