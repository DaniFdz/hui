import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "vitest";
import { ArtifactInputError, ArtifactNotFoundError, ArtifactStore } from "./artifacts.ts";
import { huiToolDefinitions } from "../runtimes/hui-tools.ts";
import { presentedMediaFromUrl, presentedMediaSha256, stagePresentedMedia, type PresentedMedia } from "./presented-media.ts";

const SHOT_ID = "12345678-1234-4123-8123-123456789abc";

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

test("the artifact tool's guidelines tell the agent to keep a status artifact current, upserted in the Artifacts panel", () => {
  const tool = huiToolDefinitions().find(({ name }) => name === "artifact");
  assert.ok(tool);
  const guidelines = (tool.promptGuidelines ?? []).join("\n");
  assert.match(guidelines, /the operator follows its status from the Artifacts panel without reading the transcript/u);
  assert.match(guidelines, /publish a `status` markdown artifact/u);
  assert.match(guidelines, /`upsert` the same `id` at each milestone/u);
  assert.match(guidelines, /so no artifact is left describing finished work as still running/u);
  assert.match(guidelines, /stable slug `id` \(such as "pr", "status", "architecture", "poc", "preview"\)/u);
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

test("a media artifact reuses an already staged presented-media url instead of staging its own copy", async () => {
  const dir = await makeTempDir("hui-artifacts-media-url-");
  const mediaRoot = join(dir, "media");
  const workspace = join(dir, "workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "shot.png"), Buffer.from("png-bytes"));
  // Another consumer (a Factory lane's ledger) already staged the screenshot: one copy, one URL.
  const [staged] = await stagePresentedMedia(workspace, ["shot.png"], mediaRoot, () => SHOT_ID);
  assert.equal(staged?.url, `/__hui/media/${SHOT_ID}/shot.png`);

  let stageCalls = 0;
  let resolveCalls = 0;
  const store = new ArtifactStore({
    stageMedia: async (cwd, paths) => {
      stageCalls += 1;
      return stagePresentedMedia(cwd, paths, mediaRoot);
    },
    resolveMedia: async (url) => {
      resolveCalls += 1;
      return presentedMediaFromUrl(url, mediaRoot);
    },
  });

  const created = await store.upsert("s1", { id: "shot", kind: "media", title: "Screenshot", url: staged!.url }, workspace);
  assert.equal(created.artifact.media?.url, staged!.url, "the artifact shows the item that was already staged");
  assert.equal(created.artifact.media?.id, SHOT_ID);
  assert.equal(created.artifact.media?.path, undefined, "the store knows no workspace for that copy");
  assert.equal(resolveCalls, 1, "the url is resolved once");
  assert.equal(stageCalls, 0, "nothing is staged again");

  // Updating the same artifact with the same url neither resolves nor stages: the conversation already shows it.
  const updated = await store.upsert("s1", { id: "shot", title: "Screenshot, renamed", url: staged!.url }, workspace);
  assert.equal(updated.created, false);
  assert.equal(updated.artifact.version, 2);
  assert.deepEqual(updated.artifact.media, created.artifact.media);
  assert.equal(resolveCalls, 1);
  assert.equal(stageCalls, 0);
  assert.deepEqual(await readdir(mediaRoot), [SHOT_ID], "the presented-media store holds the one copy");
});

test("a media artifact refuses a url that is not a presented-media URL", async () => {
  const store = new ArtifactStore();
  for (const url of [
    "https://example.com/shot.png",
    "/tmp/shot.png",
    `/__hui/media/${SHOT_ID}/shot.png?v=1`,
    `/__hui/media/${SHOT_ID}/`,
    "/__hui/media/not-a-uuid/shot.png",
  ]) {
    await assert.rejects(
      store.upsert("s1", { id: "shot", kind: "media", title: "Screenshot", url }, "/tmp"),
      (error: unknown) => error instanceof ArtifactInputError && /presented-media/u.test(error.message),
      `url ${url} is refused`,
    );
  }
  await assert.rejects(
    store.upsert("s1", { id: "shot", kind: "media", title: "Screenshot", url: 42 }, "/tmp"),
    ArtifactInputError,
    "a url that is not even text is refused",
  );
  assert.deepEqual(store.list("s1"), []);
});

test("an unresolvable media url falls back to its path and refuses when it has none", async () => {
  const dir = await makeTempDir("hui-artifacts-media-missing-");
  const mediaRoot = join(dir, "media");
  const workspace = join(dir, "workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "shot.png"), Buffer.from("png-bytes"));
  let resolveCalls = 0;
  const store = new ArtifactStore({
    stageMedia: (cwd, paths) => stagePresentedMedia(cwd, paths, mediaRoot),
    resolveMedia: async (url) => {
      resolveCalls += 1;
      return presentedMediaFromUrl(url, mediaRoot);
    },
  });
  const missing = "/__hui/media/00000000-0000-4000-8000-000000000000/gone.png";

  const fellBack = await store.upsert(
    "s1",
    { id: "shot", kind: "media", title: "Screenshot", url: missing, path: "shot.png" },
    workspace,
  );
  assert.equal(resolveCalls, 1, "the url is looked up once, not once per pass");
  assert.notEqual(fellBack.artifact.media?.url, missing, "the artifact shows the copy its path staged");
  assert.equal(fellBack.artifact.media?.path, "shot.png");
  assert.equal((await readdir(mediaRoot)).length, 1, "the path is staged exactly once");

  await assert.rejects(
    store.upsert("s2", { id: "shot", kind: "media", title: "Screenshot", url: missing }, workspace),
    (error: unknown) => error instanceof ArtifactInputError && /could not be staged/u.test(error.message),
    "a url with no staged item and no path to fall back on has nothing to show",
  );
  assert.equal(resolveCalls, 2);
  assert.deepEqual(store.list("s2"), []);
});

test("a pr artifact requires a GitHub pull request URL and stores it canonical", async () => {
  const store = new ArtifactStore();
  for (const url of [
    "https://example.com/org/repo/pull/42",
    "https://github.com/org/repo/issues/42",
    "https://github.com/org/repo",
    "https://github.com/org/repo/pulls/42",
    "https://gitlab.com/org/repo/-/merge_requests/42",
    "https://github.com/org/repo/pull/not-a-number",
  ]) {
    await assert.rejects(
      store.upsert("s1", { id: "pr", kind: "pr", title: "PR", url }, "/tmp"),
      (error: unknown) => error instanceof ArtifactInputError && /GitHub pull request URL/u.test(error.message),
      `${url} is refused as a pr`,
    );
  }
  const created = await store.upsert("s1", {
    id: "pr", kind: "pr", title: "PR", url: "http://www.github.com/Org/Repo/pull/42/files?w=1#diff",
  }, "/tmp");
  assert.equal(created.artifact.url, "https://github.com/Org/Repo/pull/42");
  // link keeps any http(s) URL
  const link = await store.upsert("s1", { id: "docs", kind: "link", title: "Docs", url: "https://example.com/design" }, "/tmp");
  assert.equal(link.artifact.url, "https://example.com/design");
});

test("a mermaid artifact must start with a known diagram type after comments, directives and front matter", async () => {
  const store = new ArtifactStore();
  for (const content of ["flowchrt LR\n  A --> B", "just some prose", "%% only a comment\n"]) {
    await assert.rejects(
      store.upsert("s1", { id: "bad", kind: "mermaid", title: "Bad", content }, "/tmp"),
      (error: unknown) => error instanceof ArtifactInputError && /known diagram type/u.test(error.message),
      `"${content.split("\n")[0]}" is refused`,
    );
  }
  const directive = await store.upsert("s1", {
    id: "flow", kind: "mermaid", title: "Flow", content: "%%{init: {'theme': 'dark'}}%%\n%% note\nsequenceDiagram\n  A->>B: hi",
  }, "/tmp");
  assert.match(directive.artifact.content ?? "", /^%%\{init/u);
  const front = await store.upsert("s1", {
    id: "state", kind: "mermaid", title: "State", content: "---\ntitle: Status\n---\nstateDiagram-v2\n  [*] --> Ready",
  }, "/tmp");
  assert.match(front.artifact.content ?? "", /stateDiagram-v2/u);
  const fenced = await store.upsert("s1", {
    id: "classes", kind: "mermaid", title: "Classes", content: "```mermaid\nclassDiagram\n  class Artifact\n```",
  }, "/tmp");
  assert.equal(fenced.artifact.content, "classDiagram\n  class Artifact");
});

test("an existing id keeps its kind: naming another kind on upsert is refused", async () => {
  const store = new ArtifactStore();
  await store.upsert("s1", { id: "pr", kind: "pr", title: "PR #1", url: "https://github.com/org/repo/pull/1" }, "/tmp");
  await assert.rejects(
    store.upsert("s1", { id: "pr", kind: "markdown", title: "Note", content: "Body" }, "/tmp"),
    (error: unknown) => error instanceof ArtifactInputError && /kind cannot change/u.test(error.message),
  );
  const edited = await store.upsert("s1", { id: "pr", kind: "pr", title: "PR #1 renamed" }, "/tmp");
  assert.equal(edited.artifact.kind, "pr");
  assert.equal(edited.artifact.url, "https://github.com/org/repo/pull/1");
  assert.equal(edited.artifact.version, 2);
});

test("a second id may not repeat a live artifact's URL identity, and removal frees it again", async () => {
  const store = new ArtifactStore();
  await store.upsert("s1", { id: "pr", kind: "pr", title: "PR #42", url: "https://github.com/org/repo/pull/42" }, "/tmp");
  await assert.rejects(
    store.upsert("s1", { id: "pr-copy", kind: "link", title: "Same PR", url: "http://www.github.com/ORG/REPO/pull/42/files" }, "/tmp"),
    (error: unknown) => error instanceof ArtifactInputError && /Artifact "pr" already shows this URL/u.test(error.message),
  );
  await assert.rejects(
    store.upsert("s1", { id: "issue-copy", kind: "link", title: "Same item", url: "https://github.com/org/repo/issues/42" }, "/tmp"),
    (error: unknown) => error instanceof ArtifactInputError && /Artifact "pr" already shows this URL/u.test(error.message),
  );
  // A different PR, a different link, and a matching link under the same id's edit are accepted
  await store.upsert("s1", { id: "pr-2", kind: "pr", title: "PR #43", url: "https://github.com/org/repo/pull/43" }, "/tmp");
  await store.upsert("s1", { id: "docs", kind: "link", title: "Docs", url: "https://example.com/guide" }, "/tmp");
  await assert.rejects(
    store.upsert("s1", { id: "docs-2", kind: "link", title: "Docs copy", url: "https://example.com/guide" }, "/tmp"),
    (error: unknown) => error instanceof ArtifactInputError && /Artifact "docs" already shows this URL/u.test(error.message),
  );
  const edited = await store.upsert("s1", { id: "pr", title: "PR #42 renamed", url: "https://github.com/ORG/REPO/pull/42" }, "/tmp");
  assert.equal(edited.artifact.url, "https://github.com/ORG/REPO/pull/42");
  // Removing the artifact frees the URL for another id
  await store.remove("s1", "pr");
  await store.upsert("s1", { id: "pr-again", kind: "pr", title: "PR #42", url: "https://github.com/org/repo/pull/42" }, "/tmp");
});

test("a media file another artifact holds by SHA-256 is refused, and the hash is kept and reloaded", async () => {
  const dir = await makeTempDir("hui-artifacts-sha-");
  const file = join(dir, "artifacts.json");
  const mediaRoot = join(dir, "media");
  const workspace = join(dir, "workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "one.png"), Buffer.from("same-bytes"));
  await writeFile(join(workspace, "two.png"), Buffer.from("same-bytes"));
  await writeFile(join(workspace, "other.png"), Buffer.from("other-bytes"));
  const store = new ArtifactStore({
    file,
    stageMedia: (cwd, paths) => stagePresentedMedia(cwd, paths, mediaRoot),
    resolveMedia: (url) => presentedMediaFromUrl(url, mediaRoot),
    hashMedia: (media) => presentedMediaSha256(media.url, mediaRoot),
  });

  const first = await store.upsert("s1", { id: "shot", kind: "media", title: "Shot", path: "one.png" }, workspace);
  assert.match(first.artifact.media?.sha256 ?? "", /^[0-9a-f]{64}$/u);

  await assert.rejects(
    store.upsert("s1", { id: "copy", kind: "media", title: "Copy", path: "two.png" }, workspace),
    (error: unknown) => error instanceof ArtifactInputError && /Artifact "shot" already holds this file/u.test(error.message),
  );
  const other = await store.upsert("s1", { id: "other", kind: "media", title: "Other", path: "other.png" }, workspace);
  assert.notEqual(other.artifact.media?.sha256, first.artifact.media?.sha256);

  // Re-upserting the same id with the same file is an update, not a duplicate
  const updated = await store.upsert("s1", { id: "shot", path: "one.png", summary: "Again" }, workspace);
  assert.equal(updated.artifact.version, 2);
  assert.equal(updated.artifact.media?.sha256, first.artifact.media?.sha256);

  const reloaded = new ArtifactStore({ file, hashMedia: (media) => presentedMediaSha256(media.url, mediaRoot) });
  await reloaded.initialize();
  assert.equal(reloaded.get("s1", "shot").media?.sha256, first.artifact.media?.sha256);

  // Passing the same staged copy under another id is refused too
  await assert.rejects(
    store.upsert("s1", { id: "same-copy", kind: "media", title: "Same copy", url: first.artifact.media!.url }, workspace),
    (error: unknown) => error instanceof ArtifactInputError && /Artifact "shot" already holds this file/u.test(error.message),
  );
});

test("a grandfathered media record without a hash is hashed from its staged copy on first compare", async () => {
  const dir = await makeTempDir("hui-artifacts-sha-old-");
  const file = join(dir, "artifacts.json");
  const mediaRoot = join(dir, "media");
  const workspace = join(dir, "workspace");
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, "old.png"), Buffer.from("same-bytes"));
  await writeFile(join(workspace, "new.png"), Buffer.from("same-bytes"));
  const [staged] = await stagePresentedMedia(workspace, ["old.png"], mediaRoot, () => SHOT_ID);
  assert.ok(staged);
  await writeFile(file, JSON.stringify({
    version: 1,
    sessions: {
      s1: [{
        id: "old", kind: "media", title: "Old shot", version: 1,
        createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
        media: { id: SHOT_ID, name: "old.png", kind: "image", mimeType: "image/png", size: staged.size, url: staged.url },
      }],
    },
  }));
  const store = new ArtifactStore({
    file,
    stageMedia: (cwd, paths) => stagePresentedMedia(cwd, paths, mediaRoot),
    resolveMedia: (url) => presentedMediaFromUrl(url, mediaRoot),
    hashMedia: (media) => presentedMediaSha256(media.url, mediaRoot),
  });
  await store.initialize();
  await assert.rejects(
    store.upsert("s1", { id: "new", kind: "media", title: "New shot", path: "new.png" }, workspace),
    (error: unknown) => error instanceof ArtifactInputError && /Artifact "old" already holds this file/u.test(error.message),
  );
  const edited = await store.upsert("s1", { id: "old", summary: "Still here" }, workspace);
  assert.equal(edited.artifact.version, 2);
  assert.equal(edited.artifact.media?.url, staged.url);
});

test("operator removal tombstones the id, agent removal does not, and tombstones persist and clear with the conversation", async () => {
  const dir = await makeTempDir("hui-artifacts-tombstone-");
  const file = join(dir, "artifacts.json");
  const store = new ArtifactStore({ file });
  await store.upsert("s1", { id: "note", kind: "markdown", title: "Note", content: "Body" }, "/tmp");
  await store.remove("s1", "note", { tombstone: true });
  await assert.rejects(
    store.upsert("s1", { id: "note", kind: "markdown", title: "Note", content: "Body" }, "/tmp"),
    (error: unknown) => error instanceof ArtifactInputError && /operator removed the artifact "note"/u.test(error.message),
  );
  const reloaded = new ArtifactStore({ file });
  await reloaded.initialize();
  await assert.rejects(
    reloaded.upsert("s1", { id: "note", kind: "markdown", title: "Note", content: "Body" }, "/tmp"),
    (error: unknown) => error instanceof ArtifactInputError && /operator removed the artifact/u.test(error.message),
    "the tombstone survives a reload",
  );
  // A new id works, and the agent's own tool removal leaves no tombstone
  await reloaded.upsert("s1", { id: "note-2", kind: "markdown", title: "Note", content: "Body" }, "/tmp");
  await reloaded.tool("s1", { action: "remove", id: "note-2" }, "/tmp");
  const recreated = await reloaded.upsert("s1", { id: "note-2", kind: "markdown", title: "Note again", content: "Body" }, "/tmp");
  assert.equal(recreated.created, true);
  // Deleting the conversation forgets its tombstones
  await reloaded.forget(["s1"]);
  const fresh = await reloaded.upsert("s1", { id: "note", kind: "markdown", title: "Note", content: "Body" }, "/tmp");
  assert.equal(fresh.created, true);
});

test("the agent tool reserves factory- ids for the Factory mirror", async () => {
  const store = new ArtifactStore();
  await assert.rejects(
    store.tool("s1", { action: "upsert", id: "factory-x", kind: "markdown", title: "Mirror copy", content: "Body" }, "/tmp"),
    (error: unknown) => error instanceof ArtifactInputError && /Factory mirror/u.test(error.message),
  );
  // The mirror writes through the store directly; the agent may show it, not remove it
  await store.upsert("s1", { id: "factory-x", kind: "markdown", title: "Mirror copy", content: "Body" }, "/tmp");
  const shown = await store.tool("s1", { action: "show", id: "factory-x" }, "/tmp") as { status: string };
  assert.equal(shown.status, "shown");
  await assert.rejects(
    store.tool("s1", { action: "remove", id: "factory-x" }, "/tmp"),
    (error: unknown) => error instanceof ArtifactInputError && /Factory mirror/u.test(error.message),
  );
  assert.equal(store.get("s1", "factory-x").title, "Mirror copy");
});

test("stored records the new rules would refuse load as they are and only new upserts are validated", async () => {
  const dir = await makeTempDir("hui-artifacts-grandfathered-");
  const file = join(dir, "artifacts.json");
  await writeFile(file, JSON.stringify({
    version: 1,
    sessions: {
      s1: [
        { id: "pr", kind: "pr", title: "Legacy PR", url: "https://example.com/not-a-pr", version: 1, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:01.000Z" },
        { id: "pr2", kind: "pr", title: "Legacy duplicate", url: "https://example.com/not-a-pr", version: 1, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
      ],
    },
  }));
  const store = new ArtifactStore({ file });
  await store.initialize();
  assert.deepEqual(store.list("s1").map((each) => each.id), ["pr", "pr2"]);
  // Editing a grandfathered record without changing its payload still works
  const edited = await store.upsert("s1", { id: "pr", summary: "Kept" }, "/tmp");
  assert.equal(edited.artifact.version, 2);
  assert.equal(edited.artifact.url, "https://example.com/not-a-pr");
  // A new artifact may not repeat the URL either
  await assert.rejects(
    store.upsert("s1", { id: "third", kind: "link", title: "Third", url: "https://example.com/not-a-pr" }, "/tmp"),
    (error: unknown) => error instanceof ArtifactInputError && /already shows this URL/u.test(error.message),
  );
});
