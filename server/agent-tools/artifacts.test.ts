import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "vitest";
import { ArtifactInputError, ArtifactNotFoundError, ArtifactStore } from "./artifacts.ts";
import { huiToolDefinitions } from "../runtimes/hui-tools.ts";
import { stagePresentedMedia, type PresentedMedia } from "./presented-media.ts";

const tempDirs: string[] = [];
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

test("artifact tool definition is exposed by huiToolDefinitions with upsert, list and remove actions", () => {
  const tool = huiToolDefinitions().find(({ name }) => name === "artifact");
  assert.ok(tool);
  assert.match(tool.description, /artifact/iu);
});

test("ArtifactStore creates, partially updates, persists, reloads, lists and removes artifacts", async () => {
  const dir = await makeTempDir("hui-artifacts-");
  const file = join(dir, "artifacts.json");
  const mediaRoot = join(dir, "media");
  const workspace = join(dir, "workspace");
  const pngPath = join(workspace, "preview.png");
  const pngPath2 = join(workspace, "preview-v2.png");
  await (await import("node:fs/promises")).mkdir(workspace, { recursive: true });
  await writeFile(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  await writeFile(pngPath2, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));

  let tick = 0;
  const now = () => new Date(1_700_000_000_000 + ++tick * 1_000);
  const changed: string[] = [];
  const store = new ArtifactStore({
    file,
    now,
    onChange: (id) => changed.push(id),
    stageMedia: (cwd, paths) => stagePresentedMedia(cwd, paths, mediaRoot),
  });

  // 1. PR artifact create + partial edit (summary only)
  const prCreate = await store.upsert("s1", {
    id: "pr",
    kind: "pr",
    title: "PR #42 — Artifacts panel",
    url: "https://github.com/org/repo/pull/42",
    summary: "Draft",
  }, workspace);
  assert.equal(prCreate.created, true);
  assert.equal(prCreate.artifact.version, 1);

  const prEdit = await store.upsert("s1", {
    id: "pr",
    summary: "Ready for review",
  }, workspace);
  assert.equal(prEdit.created, false);
  assert.equal(prEdit.artifact.version, 2);
  assert.equal(prEdit.artifact.kind, "pr");
  assert.equal(prEdit.artifact.title, "PR #42 — Artifacts panel");
  assert.equal(prEdit.artifact.url, "https://github.com/org/repo/pull/42");
  assert.equal(prEdit.artifact.summary, "Ready for review");
  assert.equal(prEdit.artifact.createdAt, prCreate.artifact.createdAt);

  // 2. Mermaid artifact strips outer fence
  const arch = await store.upsert("s1", {
    id: "architecture",
    kind: "mermaid",
    title: "Architecture",
    content: "```mermaid\nflowchart LR\n  A --> B\n```",
  }, workspace);
  assert.equal(arch.artifact.content, "flowchart LR\n  A --> B");

  // 3. HTML POC validates inline script syntax
  await assert.rejects(
    store.upsert("s1", {
      id: "poc",
      kind: "html",
      title: "Broken POC",
      content: "<div>Hi</div><script>const x = (;</script>",
    }, workspace),
    ArtifactInputError,
  );
  const poc = await store.upsert("s1", {
    id: "poc",
    kind: "html",
    title: "Interactive POC",
    content: "<div>Hello POC</div><script>console.log(1);</script>",
  }, workspace);
  assert.equal(poc.artifact.kind, "html");
  assert.match(poc.artifact.content ?? "", /Hello POC/u);

  // 4. Media artifact stages file and re-stages on update
  const shot1 = await store.upsert("s1", {
    id: "status",
    kind: "media",
    title: "Current screenshot",
    path: "preview.png",
  }, workspace);
  assert.equal(shot1.artifact.media?.kind, "image");
  assert.equal(shot1.artifact.media?.path, "preview.png");

  const shot2 = await store.upsert("s1", {
    id: "status",
    path: "preview-v2.png",
    summary: "Updated layout",
  }, workspace);
  assert.equal(shot2.artifact.version, 2);
  assert.equal(shot2.artifact.media?.path, "preview-v2.png");
  assert.notEqual(shot2.artifact.media?.url, shot1.artifact.media?.url);

  // Summaries omit content bodies
  const summaries = store.summaries("s1");
  assert.equal(summaries.length, 4);
  assert.equal(summaries[0]!.id, "status"); // most recently updated first
  assert.equal("content" in summaries[1]!, false);

  // Persistence survives reload
  const reloaded = new ArtifactStore({ file });
  await reloaded.initialize();
  assert.deepEqual(reloaded.list("s1"), store.list("s1"));

  // Tool contract: list + show + inline upsert + remove + error on missing
  const listed = await store.tool("s1", { action: "list" }, workspace) as { artifacts: Array<{ id: string }> };
  assert.equal(listed.artifacts.length, 4);

  const shown = await store.tool("s1", { action: "show", id: "pr" }, workspace) as { status: string; inline: boolean; artifact: { id: string; version: number } };
  assert.equal(shown.status, "shown");
  assert.equal(shown.inline, true);
  assert.equal(shown.artifact.id, "pr");
  assert.equal(shown.artifact.version, 2);
  await assert.rejects(store.tool("s1", { action: "show", id: "missing" }, workspace), ArtifactNotFoundError);

  const inlineUpsert = await store.tool("s1", { action: "upsert", id: "poc", summary: "Inline check", inline: true }, workspace) as { status: string; inline?: boolean };
  assert.equal(inlineUpsert.status, "updated");
  assert.equal(inlineUpsert.inline, true);

  const removed = await store.tool("s1", { action: "remove", id: "poc" }, workspace) as { status: string; id: string };
  assert.deepEqual(removed, { status: "removed", id: "poc" });
  assert.equal(store.list("s1").length, 3);
  await assert.rejects(store.remove("s1", "poc"), ArtifactNotFoundError);

  // Forget deletes session artifacts
  await store.forget(["s1"]);
  assert.deepEqual(store.list("s1"), []);
  assert.ok(changed.length >= 6);
});

test("ArtifactStore rejects invalid ids, urls, missing required fields and enforces per-session cap", async () => {
  const store = new ArtifactStore();
  await assert.rejects(store.upsert("s1", { id: "bad slug!", kind: "link", title: "Bad", url: "https://example.com" }, "/tmp"), ArtifactInputError);
  await assert.rejects(store.upsert("s1", { id: "x", kind: "link", title: "Bad URL", url: "javascript:alert(1)" }, "/tmp"), ArtifactInputError);
  await assert.rejects(store.upsert("s1", { id: "x", title: "No kind" }, "/tmp"), ArtifactInputError);
  for (let i = 0; i < 30; i++) {
    await store.upsert("s1", { id: `a-${i}`, kind: "markdown", title: `Note ${i}`, content: `Body ${i}` }, "/tmp");
  }
  await assert.rejects(
    store.upsert("s1", { id: "overflow", kind: "markdown", title: "Too many", content: "Body" }, "/tmp"),
    ArtifactInputError,
  );
  // Updating an existing id still works at the cap
  const updated = await store.upsert("s1", { id: "a-0", content: "Updated body" }, "/tmp");
  assert.equal(updated.artifact.version, 2);
});

test("two upserts that overlap a staged file both keep their artifact, in memory and on disk", async () => {
  const dir = await makeTempDir("hui-artifacts-race-");
  const file = join(dir, "artifacts.json");
  const workspace = join(dir, "workspace");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(workspace, { recursive: true });
  // The screenshot's staging does not answer until the markdown artifact has committed, so the markdown upsert
  // lands in the conversation's list while the screenshot is still awaiting its staged file.
  let release: () => void = () => {};
  const staging = new Promise<void>((resolve) => { release = resolve; });
  let staged = 0;
  const store = new ArtifactStore({
    file,
    stageMedia: async (_cwd, paths) => {
      staged += 1;
      await staging;
      return paths.map((path, index): PresentedMedia => ({
        id: `00000000-0000-4000-8000-00000000000${index}`,
        name: path.split("/").pop() ?? "shot.png",
        kind: "image",
        mimeType: "image/png",
        size: 4,
        url: `/__hui/media/00000000-0000-4000-8000-00000000000${index}/${encodeURIComponent(path.split("/").pop() ?? "shot.png")}`,
        path,
      }));
    },
  });

  const screenshot = store.upsert("s1", { id: "shot", kind: "media", title: "Screenshot", path: "shot.png" }, workspace);
  const report = await store.upsert("s1", { id: "report", kind: "markdown", title: "Report", content: "Body." }, workspace);
  assert.equal(report.created, true);
  assert.deepEqual(store.list("s1").map((each) => each.id), ["report"], "the markdown artifact commits while the file stages");

  release();
  const shot = await screenshot;
  assert.equal(shot.created, true);
  assert.equal(shot.artifact.media?.url.startsWith("/__hui/media/"), true);
  assert.equal(staged, 1, "the file is staged once, not once per pass");
  assert.deepEqual(store.list("s1").map((each) => each.id).sort(), ["report", "shot"]);

  const reloaded = new ArtifactStore({ file });
  await reloaded.initialize();
  assert.deepEqual(
    reloaded.list("s1").map((each) => each.id).sort(),
    ["report", "shot"],
    "both artifacts survive a reload of the store's file",
  );
  assert.equal(reloaded.get("s1", "report").content, "Body.");
});

test("the per-conversation cap counts the artifacts a merge actually reads", async () => {
  const dir = await makeTempDir("hui-artifacts-cap-race-");
  const file = join(dir, "artifacts.json");
  const workspace = join(dir, "workspace");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(workspace, { recursive: true });
  let release: () => void = () => {};
  const staging = new Promise<void>((resolve) => { release = resolve; });
  const store = new ArtifactStore({
    file,
    stageMedia: async (_cwd, paths) => {
      await staging;
      return paths.map((path, index): PresentedMedia => ({
        id: `00000000-0000-4000-8000-00000000000${index}`,
        name: path.split("/").pop() ?? "shot.png",
        kind: "image",
        mimeType: "image/png",
        size: 4,
        url: `/__hui/media/00000000-0000-4000-8000-00000000000${index}/${encodeURIComponent(path.split("/").pop() ?? "shot.png")}`,
        path,
      }));
    },
  });
  for (let i = 0; i < 29; i++) {
    await store.upsert("s1", { id: `a-${i}`, kind: "markdown", title: `Note ${i}`, content: `Body ${i}` }, workspace);
  }

  // Two upserts race for the last slot: the markdown one commits first, so the screenshot meets the cap when it
  // merges into the list the markdown one already filled.
  const screenshot = store.upsert("s1", { id: "shot", kind: "media", title: "Screenshot", path: "shot.png" }, workspace);
  await store.upsert("s1", { id: "report", kind: "markdown", title: "Report", content: "Body." }, workspace);
  release();
  await assert.rejects(screenshot, (error: unknown) => error instanceof ArtifactInputError && /already has 30 artifacts/u.test(error.message));

  assert.equal(store.list("s1").length, 30);
  assert.deepEqual(store.get("s1", "report").content, "Body.");
  const reloaded = new ArtifactStore({ file });
  await reloaded.initialize();
  assert.equal(reloaded.list("s1").length, 30);
  assert.equal(reloaded.list("s1").some((each) => each.id === "shot"), false);
});
