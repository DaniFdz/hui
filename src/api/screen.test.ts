import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { test } from "vitest";
import { decodeScreenFrame, normalizeScreenStatus, parseScreenViewState } from "./screen.ts";

test("a status answer is normalized, and a shape this client does not know is a gateway that cannot capture", () => {
  assert.deepEqual(normalizeScreenStatus({ available: true, backend: "grim", permission: "granted", display: { width: 2_560, height: 1_440 }, maxWidth: 1_280, intervalMs: 250 }), {
    available: true, backend: "grim", permission: "granted", display: { width: 2_560, height: 1_440 }, maxWidth: 1_280, intervalMs: 250,
  });
  assert.equal(normalizeScreenStatus({ available: true, backend: "hologram" }).backend, undefined);
  assert.equal(normalizeScreenStatus({ available: true, permission: "maybe" }).permission, "unknown");
  assert.equal(normalizeScreenStatus(undefined).available, false);
  assert.equal(normalizeScreenStatus({ available: true, display: { width: 0, height: 10 } }).display, undefined);
  assert.equal(parseScreenViewState({ type: "frame" }), undefined);
});

test("a frame decodes with the browser's binary layout and the screen as its device", () => {
  const image = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const header = Buffer.from(JSON.stringify({ tabId: "screen", width: 1_280, height: 800, seq: 4 }));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  const frame = decodeScreenFrame(Buffer.concat([length, header, image]));
  assert.deepEqual(frame && { width: frame.width, height: frame.height, seq: frame.seq }, { width: 1_280, height: 800, seq: 4 });
  assert.deepEqual(Buffer.from(frame!.image), image);

  const other = Buffer.from(JSON.stringify({ tabId: "t1", width: 10, height: 10, seq: 1 }));
  assert.equal(decodeScreenFrame(Buffer.concat([length, other, image])), undefined, "a browser tab is not this screen");
  assert.equal(decodeScreenFrame(Buffer.from([0, 0])), undefined);
  const truncated = Buffer.concat([length, header]);
  assert.equal(decodeScreenFrame(truncated), undefined, "a frame with no picture is dropped");
});
