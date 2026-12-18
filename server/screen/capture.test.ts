import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { test } from "vitest";
import { ScreenCaptureError } from "./backends.ts";
import { JpegSplitter, MAX_FRAME_BYTES, captureStill, frameDigest, jpegSize, startCapture } from "./capture.ts";
import { fixtureJpeg, isAlive, nodeSource } from "../test-support/screen.ts";
import { waitFor } from "../test-support/wait-for.ts";

test("a stream split anywhere still yields whole frames, including a header split mid-marker", () => {
  const first = fixtureJpeg(640, 480, 0x11);
  const second = fixtureJpeg(800, 600, 0x22);
  const stream = Buffer.concat([first, second]);
  for (let split = 1; split < stream.length; split += 1) {
    const splitter = new JpegSplitter();
    const frames = [...splitter.push(stream.subarray(0, split)), ...splitter.push(stream.subarray(split))];
    assert.equal(frames.length, 2, `split at ${split}`);
    assert.deepEqual(Buffer.from(frames[0]!), first, `first frame at ${split}`);
    assert.deepEqual(Buffer.from(frames[1]!), second, `second frame at ${split}`);
  }
});

test("bytes before a start marker are dropped and a frame waits for its end marker", () => {
  const splitter = new JpegSplitter();
  const frame = fixtureJpeg(320, 200);
  assert.deepEqual(splitter.push(Buffer.from("ffmpeg warns about nothing\n")), []);
  assert.deepEqual(splitter.push(frame.subarray(0, frame.length - 2)), [], "a frame without its end marker is not a frame");
  assert.deepEqual(splitter.push(frame.subarray(frame.length - 2)).map((bytes) => Buffer.from(bytes)), [frame]);
});

test("a stream past the frame cap is dropped instead of held forever", () => {
  const splitter = new JpegSplitter();
  const runaway = Buffer.alloc(MAX_FRAME_BYTES + 1, 0x20);
  runaway.set([0xff, 0xd8], 0);
  assert.deepEqual(splitter.push(runaway), []);
  const frame = fixtureJpeg(160, 120);
  assert.deepEqual(splitter.push(frame).map((bytes) => Buffer.from(bytes)), [frame]);
});

test("a frame's own size is read back from its start-of-frame segment", () => {
  assert.deepEqual(jpegSize(fixtureJpeg(1_280, 800)), { width: 1_280, height: 800 });
  assert.deepEqual(jpegSize(fixtureJpeg(320, 200)), { width: 320, height: 200 });
  assert.equal(jpegSize(Buffer.from([0xff, 0xd8, 0xff, 0xd9])), undefined);
  assert.equal(jpegSize(Buffer.from("not a picture")), undefined);
});

test("two frames are the same picture only when their bytes are", () => {
  assert.equal(frameDigest(fixtureJpeg(640, 480, 0x11)), frameDigest(fixtureJpeg(640, 480, 0x11)));
  assert.notEqual(frameDigest(fixtureJpeg(640, 480, 0x11)), frameDigest(fixtureJpeg(640, 480, 0x12)));
});

test("a still's width and height are read back, and an unavailable backend refuses with its reason", async () => {
  const bytes = fixtureJpeg(1_024, 768);
  const still = await captureStill({
    detection: { available: true, permission: "unknown", source: nodeSource(`process.stdout.write(Buffer.from("${bytes.toString("base64")}", "base64"))`) },
  });
  assert.equal(still.width, 1_024);
  assert.equal(still.height, 768);
  assert.deepEqual(Buffer.from(still.bytes), bytes);
  assert.match(still.at, /^\d{4}-\d{2}-\d{2}T/u);

  await assert.rejects(
    captureStill({ detection: { available: false, permission: "unknown", reason: "This gateway has no display to capture." } }),
    (error: unknown) => {
      assert.ok(error instanceof ScreenCaptureError);
      assert.equal(error.status, 409);
      assert.equal(error.message, "This gateway has no display to capture.");
      return true;
    },
  );
  await assert.rejects(captureStill({ detection: { available: true, permission: "unknown", source: nodeSource('process.stdout.write("no picture")') } }), /did not answer a picture/u);
});

test("one capture child feeds complete frames, and stopping it leaves no process behind", async () => {
  const first = fixtureJpeg(640, 480, 0x11);
  const second = fixtureJpeg(640, 480, 0x22);
  // Deliberately two writes: the reader must not depend on a frame arriving in one chunk.
  const script = `const frame = Buffer.from("${first.toString("base64")}", "base64");
    process.stdout.write(frame.subarray(0, 40));
    process.stdout.write(frame.subarray(40));
    process.stdout.write(Buffer.from("${second.toString("base64")}", "base64"));
    setInterval(() => {}, 1_000);`;
  const handle = startCapture(nodeSource(script));
  const frames: Uint8Array[] = [];
  const consumed = (async () => {
    for await (const bytes of handle.frames) {
      frames.push(bytes);
      if (frames.length === 2) handle.stop();
    }
  })();
  await waitFor("two complete frames", () => frames.length === 2);
  await consumed;
  assert.deepEqual(frames.map((bytes) => Buffer.from(bytes)), [first, second]);
  assert.ok(handle.pid, "a capture handle names the child it owns");
  handle.stop();
  await waitFor("the capture child to exit", () => !isAlive(handle.pid!));
});

test("a capture child that cannot start reports why instead of hanging", async () => {
  const handle = startCapture({ ...nodeSource(""), command: "/nonexistent/capture-tool" });
  await assert.rejects(async () => {
    for await (const _bytes of handle.frames) assert.fail("a missing capture tool produced a frame");
  }, /could not start/u);
  handle.stop();
});
