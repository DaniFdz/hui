import assert from "node:assert/strict";
import { test } from "vitest";

import { mediaSizeLabel, presentedMediaFromDetails, presentedMediaUrl } from "./presented-media.ts";

const item = {
  id: "12345678-1234-4123-8123-123456789abc",
  name: "demo.mp4",
  kind: "video",
  mimeType: "video/mp4",
  size: 1_500_000,
  url: "/__hui/media/12345678-1234-4123-8123-123456789abc/demo.mp4",
};

test("accepts only bounded same-origin media capabilities", () => {
  assert.deepEqual(presentedMediaFromDetails({ media: [item] }), [item]);
  assert.deepEqual(presentedMediaFromDetails({ media: [{ ...item, url: "https://example.com/demo.mp4" }] }), []);
  assert.deepEqual(presentedMediaFromDetails({ media: Array(9).fill(item) }), []);
});

test("keeps a presented file's path only when it is a clean root-relative one", () => {
  const shown = { ...item, name: "notes.md", kind: "file", path: "docs/notes.md" };
  assert.deepEqual(presentedMediaFromDetails({ media: [shown] }), [shown]);
  for (const path of ["/etc/passwd", "../outside.md", "docs/../outside.md", "", "docs//notes.md"]) {
    assert.deepEqual(presentedMediaFromDetails({ media: [{ ...shown, path }] }), [], path);
  }
});

test("formats media sizes for transcript metadata", () => {
  assert.equal(mediaSizeLabel(12), "12 B");
  assert.equal(mediaSizeLabel(2048), "2 KB");
  assert.equal(mediaSizeLabel(1_500_000), "1.4 MB");
});

test("classifies only HUI media artifact URLs and decodes their display names", () => {
  const base = `/__hui/media/${item.id}`;
  assert.deepEqual(presentedMediaUrl(`${base}/desktop.png`), { kind: "image", name: "desktop.png" });
  assert.deepEqual(presentedMediaUrl(`${base}/screen%20shot.JPG`), { kind: "image", name: "screen shot.JPG" });
  assert.deepEqual(presentedMediaUrl(`${base}/clip.webm`), { kind: "video", name: "clip.webm" });
  assert.deepEqual(presentedMediaUrl(`${base}/voice.flac`), { kind: "audio", name: "voice.flac" });
  assert.deepEqual(presentedMediaUrl(`${base}/trace.zip`), { kind: "file", name: "trace.zip" });
  assert.equal(presentedMediaUrl("https://example.com/desktop.png"), undefined);
  assert.equal(presentedMediaUrl("/__hui/media/0/desktop.png"), undefined);
  assert.equal(presentedMediaUrl(`${base}/bad%2Fname.png`), undefined);
  assert.equal(presentedMediaUrl(`${base}/..`), undefined);
  assert.equal(presentedMediaUrl(`${base}/bad%E0%A4%A.png`), undefined);
});
