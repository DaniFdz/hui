import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { isPresentedMediaUrl, presentedMediaFromUrl, servePresentedMedia, stagePresentedMedia } from "./presented-media.ts";

const FIXTURE_ID = "12345678-1234-4123-8123-123456789abc";

test("stages typed media behind an opaque URL without exposing its local path", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-presented-media-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "clip.mp4"), Buffer.from("video-bytes"));
  const [media] = await stagePresentedMedia(dir, ["clip.mp4"], join(dir, "store"), () => FIXTURE_ID);
  assert.deepEqual(media, {
    id: FIXTURE_ID,
    name: "clip.mp4",
    kind: "video",
    mimeType: "video/mp4",
    size: 11,
    url: `/__hui/media/${FIXTURE_ID}/clip.mp4`,
    path: "clip.mp4",
  });
  assert.equal(await readFile(join(dir, "store", FIXTURE_ID, "content"), "utf8"), "video-bytes");
  assert.doesNotMatch(JSON.stringify(media), new RegExp(dir.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
});

test("serves byte ranges for native media playback and rejects a wrong display name", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-presented-media-route-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "sound.mp3"), Buffer.from("0123456789"));
  await stagePresentedMedia(dir, ["sound.mp3"], join(dir, "store"), () => FIXTURE_ID);
  const server = createServer(async (request, response) => {
    const match = request.url?.match(/^\/media\/([^/]+)\/([^/]+)$/u);
    if (!match || !await servePresentedMedia(request, response, match[1]!, match[2]!, join(dir, "store"))) {
      response.statusCode = 404;
      response.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.onTestFinished(() => { server.close(); });
  const address = server.address();
  assert(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/media/${FIXTURE_ID}`;
  const response = await fetch(`${base}/sound.mp3`, { headers: { range: "bytes=2-5" } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("content-range"), "bytes 2-5/10");
  assert.equal(response.headers.get("content-type"), "audio/mpeg");
  assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.equal(await response.text(), "2345");
  assert.equal((await fetch(`${base}/other.mp3`)).status, 404);
  await writeFile(join(dir, "store", FIXTURE_ID, "metadata.json"), JSON.stringify({
    id: FIXTURE_ID, name: "sound.mp3", kind: "audio", mimeType: "text/html", size: 10,
  }));
  assert.equal((await fetch(`${base}/sound.mp3`)).status, 404, "tampered MIME metadata must not become same-origin HTML");
});

test("names a presented file that lives inside the working directory, and only then", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "hui-presented-media-root-"));
  t.onTestFinished(() => rm(home, { recursive: true, force: true }));
  const workspace = join(home, "workspace");
  const elsewhere = join(home, "elsewhere");
  await mkdir(join(workspace, "docs"), { recursive: true });
  await mkdir(elsewhere, { recursive: true });
  await writeFile(join(workspace, "docs", "notes.md"), "# Notes");
  await writeFile(join(elsewhere, "outside.md"), "# Outside");

  const [inside] = await stagePresentedMedia(workspace, ["docs/notes.md"], join(home, "store"), () => FIXTURE_ID);
  assert.equal(inside?.path, "docs/notes.md");
  assert.equal(inside?.url, `/__hui/media/${FIXTURE_ID}/notes.md`);

  // The recorded working directory may itself be a link, as ~/dd is on a Mac.
  await symlink(workspace, join(home, "linked"));
  const [linked] = await stagePresentedMedia(join(home, "linked"), ["docs/notes.md"], join(home, "linked-store"), () => FIXTURE_ID);
  assert.equal(linked?.path, "docs/notes.md");

  const [outside] = await stagePresentedMedia(workspace, [join(elsewhere, "outside.md")], join(home, "other-store"), () => FIXTURE_ID);
  assert.equal(outside?.path, undefined, "a file from outside the working directory has nothing in Files to open");

  // A name that starts with dots is still inside; one the Files routes would trim is not a path they can open.
  await writeFile(join(workspace, "..report.md"), "# Report");
  const [dotted] = await stagePresentedMedia(workspace, ["..report.md"], join(home, "dotted-store"), () => FIXTURE_ID);
  assert.equal(dotted?.path, "..report.md");
  await writeFile(join(workspace, " report.md"), "# Spaced");
  const [spaced] = await stagePresentedMedia(workspace, [" report.md"], join(home, "spaced-store"), () => FIXTURE_ID);
  assert.equal(spaced?.path, undefined);
});

test("rejects missing files and more than eight media paths", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-presented-media-invalid-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(stagePresentedMedia(dir, ["missing.png"], join(dir, "store")), /does not exist/u);
  await assert.rejects(stagePresentedMedia(dir, Array(9).fill("x"), join(dir, "store")), /between 1 and 8/u);
});

test("isPresentedMediaUrl accepts only the address of an item this store staged", () => {
  assert.equal(isPresentedMediaUrl(`/__hui/media/${FIXTURE_ID}/clip.mp4`), true);
  assert.equal(isPresentedMediaUrl(`/__hui/media/${FIXTURE_ID}/my%20shot%20%231.png`), true, "an encoded display name is one segment");
  for (const bad of [
    `/__hui/media/${FIXTURE_ID}`,
    `/__hui/media/${FIXTURE_ID}/`,
    `/__hui/media/${FIXTURE_ID}/nest/shot.png`,
    `/__hui/media/${FIXTURE_ID}/shot.png?download=1`,
    `/__hui/media/${FIXTURE_ID}/shot.png#frag`,
    "/__hui/media/00000000-0000-0000-8000-000000000000/shot.png",
    "/__hui/media/not-a-uuid/shot.png",
    `https://example.com/__hui/media/${FIXTURE_ID}/shot.png`,
    `__hui/media/${FIXTURE_ID}/shot.png`,
    `//__hui/media/${FIXTURE_ID}/shot.png`,
    "",
    undefined,
    null,
    42,
    { url: `/__hui/media/${FIXTURE_ID}/shot.png` },
  ] as unknown[]) {
    assert.equal(isPresentedMediaUrl(bad), false, `${JSON.stringify(bad)} is not a presented-media URL`);
  }
});

test("resolves an already staged item back from its URL, without claiming a working directory", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-presented-media-resolve-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "login.png"), Buffer.from("png-bytes"));
  const store = join(dir, "store");
  const [staged] = await stagePresentedMedia(dir, ["login.png"], store, () => FIXTURE_ID);
  assert.equal(staged?.path, "login.png", "the staged answer names the workspace it came from");

  const resolved = await presentedMediaFromUrl(staged!.url, store);
  assert.deepEqual(resolved, {
    id: FIXTURE_ID,
    name: "login.png",
    kind: "image",
    mimeType: "image/png",
    size: 9,
    url: `/__hui/media/${FIXTURE_ID}/login.png`,
  });
  assert.equal("path" in resolved!, false, "a reader of the store knows no workspace to name a path in");
});

test("a URL the store cannot resolve answers undefined instead of throwing", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-presented-media-resolve-invalid-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "login.png"), Buffer.from("png-bytes"));
  const store = join(dir, "store");
  const [staged] = await stagePresentedMedia(dir, ["login.png"], store, () => FIXTURE_ID);
  assert.ok(staged);

  assert.equal(await presentedMediaFromUrl("/__hui/media/00000000-0000-4000-8000-000000000000/login.png", store), undefined, "no such id");
  assert.equal(await presentedMediaFromUrl("/__hui/media/not-a-uuid/login.png", store), undefined, "a malformed id");
  assert.equal(await presentedMediaFromUrl(`https://example.com${staged.url}`, store), undefined, "an absolute URL");
  assert.equal(await presentedMediaFromUrl(`${staged.url}?v=1`, store), undefined, "a URL with a query");
  assert.equal(await presentedMediaFromUrl("", store), undefined);

  // Metadata that names another file than the URL does is not that item.
  const metadata = join(store, FIXTURE_ID, "metadata.json");
  const stored = JSON.parse(await readFile(metadata, "utf8")) as Record<string, unknown>;
  await writeFile(metadata, JSON.stringify({ ...stored, name: "other.png" }));
  assert.equal(await presentedMediaFromUrl(staged.url, store), undefined, "the stored name must match the URL's");

  // A record whose copy is gone resolves to nothing.
  await writeFile(metadata, JSON.stringify(stored));
  await rm(join(store, FIXTURE_ID, "content"));
  assert.equal(await presentedMediaFromUrl(staged.url, store), undefined, "a missing copy");
});
