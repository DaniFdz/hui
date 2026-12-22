/** The mapping from a recorded Factory artifact to the leader conversation's ArtifactStore params — each kind, the
 * `factory-` id prefix, http(s)-only links and the artifacts that stay unmirrored — and the subscription that
 * mirrors a lane's recorded artifacts into its leader conversation's ArtifactStore. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test, vi } from "vitest";
import { ArtifactStore } from "../agent-tools/artifacts.ts";
import type { PresentedMedia } from "../agent-tools/presented-media.ts";
import { presentedMediaFromUrl, stagePresentedMedia } from "../agent-tools/presented-media.ts";
import {
  LEADER_ARTIFACT_BOUNDS,
  LEADER_ARTIFACT_ID_PREFIX,
  leaderArtifactParams,
  subscribeFactoryArtifactMirror,
} from "./artifacts.ts";
import type { FactoryArtifact, FactoryArtifactKind } from "./state-machine.ts";
import { FactoryStore } from "./store.ts";

const root = await mkdtemp(join(tmpdir(), "hui-factory-artifacts-"));
afterAll(() => rm(root, { recursive: true, force: true }));

function artifact(kind: FactoryArtifactKind, overrides: Partial<FactoryArtifact> = {}): FactoryArtifact {
  return {
    id: "5e1f3a44-1b8f-4c0e-9a5d-2b7c9f0d1e22",
    laneId: "lane-1",
    kind,
    label: "A recorded artifact",
    createdAt: "2026-03-01T12:00:00.000Z",
    ...overrides,
  };
}

test("each artifact kind maps to the ArtifactStore kind it mirrors", () => {
  const pr = leaderArtifactParams(artifact("pr", { href: "https://github.com/acme/hui/pull/42", stageId: "pr" }));
  assert.deepEqual(pr, {
    id: `${LEADER_ARTIFACT_ID_PREFIX}5e1f3a44-1b8f-4c0e-9a5d-2b7c9f0d1e22`,
    title: "A recorded artifact",
    summary: "pr · pr",
    kind: "pr",
    url: "https://github.com/acme/hui/pull/42",
  });

  const preview = leaderArtifactParams(artifact("preview", { href: "http://localhost:5173/preview" }));
  assert.deepEqual(preview, {
    id: `${LEADER_ARTIFACT_ID_PREFIX}5e1f3a44-1b8f-4c0e-9a5d-2b7c9f0d1e22`,
    title: "A recorded artifact",
    summary: "preview",
    kind: "link",
    url: "http://localhost:5173/preview",
  });

  const screenshot = leaderArtifactParams(artifact("screenshot", { path: "/repo/shots/login.png", stageId: "verify" }));
  assert.deepEqual(screenshot, {
    id: `${LEADER_ARTIFACT_ID_PREFIX}5e1f3a44-1b8f-4c0e-9a5d-2b7c9f0d1e22`,
    title: "A recorded artifact",
    summary: "screenshot · verify",
    kind: "media",
    path: "/repo/shots/login.png",
  });

  // A screenshot the ledger already staged mirrors by that presented-media URL, so the conversation reuses the one
  // copy instead of staging a second; its path rides along as the fallback for a URL the store cannot resolve.
  const stagedHref = `/__hui/media/12345678-1234-4123-8123-123456789abc/${encodeURIComponent("login.png")}`;
  const stagedShot = leaderArtifactParams(artifact("screenshot", { path: "/repo/shots/login.png", href: stagedHref }));
  assert.deepEqual(stagedShot, {
    id: `${LEADER_ARTIFACT_ID_PREFIX}5e1f3a44-1b8f-4c0e-9a5d-2b7c9f0d1e22`,
    title: "A recorded artifact",
    summary: "screenshot",
    kind: "media",
    url: stagedHref,
    path: "/repo/shots/login.png",
  });
  // A screenshot whose href is not a presented-media URL keeps the path-only shape it always had.
  assert.deepEqual(
    leaderArtifactParams(artifact("screenshot", { path: "/repo/shots/login.png", href: "https://example.com/shot.png" })),
    {
      id: `${LEADER_ARTIFACT_ID_PREFIX}5e1f3a44-1b8f-4c0e-9a5d-2b7c9f0d1e22`,
      title: "A recorded artifact",
      summary: "screenshot",
      kind: "media",
      path: "/repo/shots/login.png",
    },
  );

  for (const kind of ["plan", "test-report", "review", "note"] as const) {
    const mapped = leaderArtifactParams(artifact(kind, { content: "Something measured." }));
    assert.deepEqual(mapped, {
      id: `${LEADER_ARTIFACT_ID_PREFIX}5e1f3a44-1b8f-4c0e-9a5d-2b7c9f0d1e22`,
      title: "A recorded artifact",
      summary: kind,
      kind: "markdown",
      content: "Something measured.",
    });
  }

  // A diff keeps its shape: it is fenced so the leader conversation draws it as a diff.
  const diff = leaderArtifactParams(artifact("diff", { content: "--- a/x.ts\n+++ b/x.ts\n+const a = 1;" }));
  assert.equal(diff?.["kind"], "markdown");
  assert.equal(diff?.["content"], "```diff\n--- a/x.ts\n+++ b/x.ts\n+const a = 1;\n```");
});

test("a diff whose body already holds a fence keeps that body inside a longer fence", () => {
  const body = "Explained:\n```ts\nconst a = 1;\n```";
  const mapped = leaderArtifactParams(artifact("diff", { content: body }));
  assert.equal(mapped?.["content"], `\`\`\`\`diff\n${body}\n\`\`\`\``);
});

test("the mirrored id carries the factory- prefix and the title and summary stay inside the store's bounds", () => {
  const long = "x".repeat(LEADER_ARTIFACT_BOUNDS.title + 40);
  const mapped = leaderArtifactParams(artifact("note", { label: `  ${long}  `, content: "Body." }));
  assert.equal(mapped?.["id"], `factory-5e1f3a44-1b8f-4c0e-9a5d-2b7c9f0d1e22`);
  assert.equal((mapped?.["title"] as string).length, LEADER_ARTIFACT_BOUNDS.title);
  assert.ok((mapped?.["summary"] as string).length <= LEADER_ARTIFACT_BOUNDS.summary);
});

test("only http(s) links are mirrored: anything else stays unmapped", () => {
  for (const href of ["javascript:alert(1)", "ftp://example.com/x", "file:///etc/passwd", "/local/path", "not a url"]) {
    assert.equal(leaderArtifactParams(artifact("pr", { href })), undefined, `pr href ${href} is not mirrored`);
    assert.equal(leaderArtifactParams(artifact("preview", { href })), undefined, `preview href ${href} is not mirrored`);
  }
  assert.equal(leaderArtifactParams(artifact("pr")), undefined, "a pr with no href has no url to show");
  assert.equal(leaderArtifactParams(artifact("preview")), undefined);
});

test("an artifact the store cannot hold answers undefined instead of throwing", () => {
  assert.equal(leaderArtifactParams(artifact("note", { content: "Body.", id: "  " })), undefined, "no id");
  assert.equal(leaderArtifactParams(artifact("note", { content: "Body.", id: "bad/id" })), undefined, "id outside the slug rule");
  assert.equal(leaderArtifactParams(artifact("note", { content: "Body.", id: "a".repeat(60) })), undefined, "prefixed id too long");
  assert.equal(leaderArtifactParams(artifact("note", { content: "Body.", label: "   " })), undefined, "no label to title it");
  assert.equal(leaderArtifactParams(artifact("screenshot")), undefined, "a screenshot with no local file");
  assert.equal(leaderArtifactParams(artifact("note")), undefined, "no content");
  assert.equal(leaderArtifactParams(artifact("diff")), undefined);
  assert.equal(
    leaderArtifactParams(artifact("note", { content: "x".repeat(LEADER_ARTIFACT_BOUNDS.markdownBytes + 1) })),
    undefined,
    "a body past the store's markdown limit",
  );
  assert.equal(leaderArtifactParams(artifact("note", { content: "Body.", id: "5e1f3a44 bad" })), undefined, "an id the slug rule refuses");
  assert.equal(leaderArtifactParams({ ...artifact("note"), kind: "unknown" as FactoryArtifactKind }), undefined);
});

test("every mapped kind is accepted by the real ArtifactStore under the leader's conversation", async () => {
  const mediaRoot = join(root, "media");
  const store = new ArtifactStore({
    file: join(root, "artifacts.json"),
    now: () => new Date("2026-03-01T12:00:00.000Z"),
    stageMedia: async (_cwd, paths) => paths.map((path, index): PresentedMedia => ({
      id: `00000000-0000-4000-8000-00000000000${index}`,
      name: path.split("/").pop() ?? "file",
      kind: "image",
      mimeType: "image/png",
      size: 4,
      url: `/__hui/media/00000000-0000-4000-8000-00000000000${index}/${encodeURIComponent(path.split("/").pop() ?? "file")}`,
      path,
    })),
  });
  const recorded: FactoryArtifact[] = [
    artifact("pr", { id: "pr-1", href: "https://github.com/acme/hui/pull/42" }),
    artifact("preview", { id: "preview-1", href: "https://example.com/preview" }),
    artifact("screenshot", { id: "shot-1", path: join(mediaRoot, "login.png") }),
    artifact("plan", { id: "plan-1", content: "## Plan\n\n1. Do it." }),
    artifact("diff", { id: "diff-1", content: "+const a = 1;" }),
    artifact("test-report", { id: "log-1", content: "exit 0" }),
    artifact("review", { id: "review-1", content: "No blocking findings." }),
    artifact("note", { id: "note-1", content: "Chose the helper file." }),
  ];
  for (const each of recorded) {
    const params = leaderArtifactParams(each);
    assert.ok(params, `${each.kind} maps`);
    const { artifact: stored } = await store.upsert("leader-1", params, join(root, "checkout"));
    assert.equal(stored.id, `factory-${each.id}`);
    assert.equal(stored.title, each.label);
  }
  const stored = store.list("leader-1");
  assert.equal(stored.length, recorded.length);
  assert.ok(stored.find((each) => each.kind === "pr")?.url?.startsWith("https://github.com/acme/hui/pull/42"));
  assert.ok(stored.find((each) => each.kind === "media")?.media?.url.startsWith("/__hui/media/"));
  assert.ok(stored.find((each) => each.kind === "markdown")?.content?.startsWith("```diff"));
});

test("a label of astral characters is clipped to the store's own unit and the store accepts it", async () => {
  // Each rocket is one code point but two UTF-16 code units, which is what ArtifactStore measures a title in: a label
  // that fits in code points can still be twice the store's limit.
  const wide = "🚀".repeat(LEADER_ARTIFACT_BOUNDS.title + 10);
  assert.equal(Array.from(wide).length, LEADER_ARTIFACT_BOUNDS.title + 10);
  assert.equal(wide.length, (LEADER_ARTIFACT_BOUNDS.title + 10) * 2);
  for (const label of [wide, `a${wide}`]) {
    const mapped = leaderArtifactParams(artifact("note", { label, content: "Body." }));
    assert.ok(mapped, "an astral label still maps");
    const title = mapped["title"] as string;
    assert.ok(title.length <= LEADER_ARTIFACT_BOUNDS.title, `the title fits the store's ${LEADER_ARTIFACT_BOUNDS.title}-unit limit`);
    assert.equal(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(title),
      false,
      "no astral character is split in half",
    );
    const store = new ArtifactStore({ file: join(root, `astral-${title.length}-${label.length}.json`), now: () => new Date("2026-03-01T12:00:00.000Z") });
    const { artifact: stored } = await store.upsert("leader-astral", mapped, root);
    assert.equal(stored.title, title, "the store keeps the title the mapper returned");
  }
});

/** One temp directory per mirror case: the ledger's file, the artifacts file, the media store, the leader session's
 * own directory and a lane worktree beside it. */
async function mirrorHarness(options: { enabled?: () => Promise<boolean> } = {}) {
  const dir = await mkdtemp(join(root, "mirror-"));
  const leaderCwd = join(dir, "leader-cwd");
  const worktree = join(dir, "lane-worktree");
  await mkdir(leaderCwd, { recursive: true });
  await mkdir(worktree, { recursive: true });
  const artifactsFile = join(dir, "artifacts.json");
  const mediaRoot = join(dir, "media");
  let seq = 0;
  const store = new FactoryStore({
    file: join(dir, "factory.json"),
    now: () => new Date("2026-03-01T12:00:00.000Z"),
    uuid: () => `art-${(seq += 1)}`,
  });
  const changed: string[] = [];
  const mediaStaged: string[] = [];
  const artifacts = new ArtifactStore({
    file: artifactsFile,
    onChange: (sessionId) => changed.push(sessionId),
    stageMedia: async (cwd, paths) => {
      mediaStaged.push(...paths);
      return stagePresentedMedia(cwd, paths, mediaRoot);
    },
    resolveMedia: (url) => presentedMediaFromUrl(url, mediaRoot),
  });
  const mirrored: Array<{ sessionId: string; id: string; cwd: string }> = [];
  let asked = 0;
  const unsubscribe = subscribeFactoryArtifactMirror({
    store,
    upsert: async (sessionId, params, cwd) => {
      const stored = await artifacts.upsert(sessionId, params, cwd);
      mirrored.push({ sessionId, id: String(params["id"]), cwd });
      return stored;
    },
    enabled: async () => {
      asked += 1;
      return options.enabled ? options.enabled() : true;
    },
  });
  const lane = await store.createLane({
    title: "Mirror lane",
    prompt: "x",
    repoDir: leaderCwd,
    cwd: leaderCwd,
    pipeline: { name: "one", worktree: false, stages: [{ id: "plan", skill: "factory-plan", maxRetries: 1 }] },
  });
  return { dir, leaderCwd, worktree, artifactsFile, mediaRoot, artifacts, store, lane, changed, mirrored, unsubscribe, asked: () => asked, mediaStaged };
}

test("a recorded artifact reaches the leader conversation under factory-<id>, with the leader's own directory", async () => {
  const h = await mirrorHarness();
  const leader = "leader-session-1";
  await h.store.setLeaderSession({ laneId: h.lane.id, sessionId: leader });
  // A screenshot filed in the lane's worktree, which is not the directory the leader conversation runs in.
  const shot = join(h.worktree, "login.png");
  await writeFile(shot, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  const report = await h.store.recordArtifact({ laneId: h.lane.id, kind: "note", label: "Plan", content: "## Plan\n\n1. Do it." });
  const pull = await h.store.recordArtifact({ laneId: h.lane.id, kind: "pr", label: "PR #42", href: "https://github.com/acme/hui/pull/42" });
  const screenshot = await h.store.recordArtifact({ laneId: h.lane.id, kind: "screenshot", label: "Login page", path: shot });

  await vi.waitFor(() => assert.equal(h.mirrored.length, 3, "every recorded artifact is mirrored"));

  assert.deepEqual(h.mirrored.map((each) => each.sessionId), [leader, leader, leader]);
  assert.deepEqual(h.mirrored.map((each) => each.cwd), [h.leaderCwd, h.leaderCwd, h.leaderCwd], "the leader conversation's own directory");
  assert.deepEqual(h.mirrored.map((each) => each.id).sort(), [`factory-${report.id}`, `factory-${pull.id}`, `factory-${screenshot.id}`].sort());

  const stored = h.artifacts.list(leader);
  assert.equal(stored.length, 3);
  const mirroredReport = h.artifacts.get(leader, `factory-${report.id}`);
  assert.equal(mirroredReport.kind, "markdown");
  assert.equal(mirroredReport.title, "Plan");
  assert.equal(mirroredReport.content, "## Plan\n\n1. Do it.");
  assert.equal(h.artifacts.get(leader, `factory-${pull.id}`).url, "https://github.com/acme/hui/pull/42");

  const mirroredShot = h.artifacts.get(leader, `factory-${screenshot.id}`);
  assert.equal(mirroredShot.kind, "media");
  assert.equal(mirroredShot.media?.url.startsWith("/__hui/media/"), true, "the screenshot is staged for the conversation");
  assert.equal(
    mirroredShot.media?.path,
    undefined,
    "the file sits in the lane's worktree, outside the leader conversation's directory, so no path is claimed for it",
  );
  assert.deepEqual(h.mediaStaged, [shot], "a screenshot with no staged href is staged once, for the conversation");
  assert.deepEqual(await readdir(h.mediaRoot), [mirroredShot.media?.id], "the presented-media store holds that one copy");
  assert.deepEqual(h.changed, [leader, leader, leader], "the conversation's artifact listener hears each mirror");

  // The mirror reaches the conversation's own file, not just the running store.
  const reloaded = new ArtifactStore({ file: h.artifactsFile });
  await reloaded.initialize();
  assert.deepEqual(reloaded.list(leader).map((each) => each.id).sort(), stored.map((each) => each.id).sort());
  assert.equal(reloaded.get(leader, `factory-${report.id}`).content, "## Plan\n\n1. Do it.");
});

test("the mirror reuses the screenshot the ledger already staged, and stages nothing of its own", async () => {
  const h = await mirrorHarness();
  const leader = "leader-session-1";
  await h.store.setLeaderSession({ laneId: h.lane.id, sessionId: leader });
  const shot = join(h.worktree, "login.png");
  await writeFile(shot, Buffer.from("png-bytes"));

  // What `FactoryEngine.recordArtifact` does for such a screenshot: one copy in the presented-media store, and its
  // URL recorded as the ledger artifact's href beside the path.
  const [engineStaged] = await stagePresentedMedia(h.worktree, [shot], h.mediaRoot, () => "12345678-1234-4123-8123-123456789abc");
  assert.ok(engineStaged);
  const recorded = await h.store.recordArtifact({
    laneId: h.lane.id,
    kind: "screenshot",
    label: "Login page",
    path: shot,
    href: engineStaged.url,
  });
  assert.equal(recorded.href, engineStaged.url);

  await vi.waitFor(() => assert.equal(h.mirrored.length, 1, "the screenshot mirrors into the leader conversation"));
  const mirrored = h.artifacts.get(leader, `factory-${recorded.id}`);
  assert.equal(mirrored.kind, "media");
  assert.equal(mirrored.media?.url, engineStaged.url, "the conversation shows the item the ledger staged");
  assert.equal(mirrored.media?.id, engineStaged.id, "the same staged item, so the same copy");
  assert.deepEqual(h.mediaStaged, [], "the mirror staged nothing of its own");
  assert.deepEqual(await readdir(h.mediaRoot), [engineStaged.id], "the presented-media store holds exactly one copy");
});

test("nothing mirrors while labs.factory is off", async () => {
  const h = await mirrorHarness({ enabled: async () => false });
  await h.store.setLeaderSession({ laneId: h.lane.id, sessionId: "leader-session-1" });
  await h.store.recordArtifact({ laneId: h.lane.id, kind: "note", label: "Plan", content: "Body." });
  await h.store.recordArtifact({ laneId: h.lane.id, kind: "pr", label: "PR #42", href: "https://github.com/acme/hui/pull/42" });

  await vi.waitFor(() => assert.equal(h.asked(), 2, "both records ask whether mirroring is on"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.mirrored, []);
  assert.deepEqual(h.artifacts.list("leader-session-1"), []);
  assert.deepEqual(h.changed, []);
});

test("a lane with no leader conversation mirrors nothing, and only records made after it has one do", async () => {
  const h = await mirrorHarness();
  const before = await h.store.recordArtifact({ laneId: h.lane.id, kind: "note", label: "Before", content: "Body." });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.asked(), 0, "a lane without a leader conversation has nowhere to mirror to");
  assert.deepEqual(h.mirrored, []);

  await h.store.setLeaderSession({ laneId: h.lane.id, sessionId: "leader-session-1" });
  const after = await h.store.recordArtifact({ laneId: h.lane.id, kind: "note", label: "After", content: "Body." });
  await vi.waitFor(() => assert.equal(h.mirrored.length, 1));
  assert.deepEqual(h.artifacts.list("leader-session-1").map((each) => each.id), [`factory-${after.id}`]);
  assert.equal(
    h.artifacts.list("leader-session-1").some((each) => each.id === `factory-${before.id}`),
    false,
    "the artifact recorded before the lane had a leader session stays in the ledger alone",
  );
});

test("the returned unsubscribe stops mirroring", async () => {
  const h = await mirrorHarness();
  await h.store.setLeaderSession({ laneId: h.lane.id, sessionId: "leader-session-1" });
  const mirroredBefore = await h.store.recordArtifact({ laneId: h.lane.id, kind: "note", label: "Mirrored", content: "Body." });
  await vi.waitFor(() => assert.equal(h.mirrored.length, 1));

  h.unsubscribe();
  const skipped = await h.store.recordArtifact({ laneId: h.lane.id, kind: "note", label: "Not mirrored", content: "Body." });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(h.mirrored.length, 1, "no record reaches the conversation after the subscription is stopped");
  assert.deepEqual(h.artifacts.list("leader-session-1").map((each) => each.id), [`factory-${mirroredBefore.id}`]);
  assert.equal(h.artifacts.list("leader-session-1").some((each) => each.id === `factory-${skipped.id}`), false);
  // The ledger still holds both: the mirror is a copy, never the record.
  assert.equal((await h.store.read()).artifacts.length, 2);
});

test("a mirrored record whose URL the conversation already shows is refused, and the ledger keeps the record", async () => {
  const h = await mirrorHarness();
  const leader = "leader-session-1";
  await h.store.setLeaderSession({ laneId: h.lane.id, sessionId: leader });
  // The conversation already publishes the pull request itself as `pr`.
  await h.artifacts.upsert(leader, { id: "pr", kind: "pr", title: "PR #42", url: "https://github.com/acme/hui/pull/42" }, h.leaderCwd);
  const pull = await h.store.recordArtifact({ laneId: h.lane.id, kind: "pr", label: "PR #42", href: "https://github.com/acme/hui/pull/42" });
  await vi.waitFor(() => assert.equal(h.asked(), 1, "the mirror tried to copy the record"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.mirrored, [], "the duplicate copy never lands in the conversation");
  assert.deepEqual(h.artifacts.list(leader).map((each) => each.id), ["pr"]);
  assert.equal(
    (await h.store.read()).artifacts.some((each) => each.id === pull.id),
    true,
    "the Factory ledger still holds the record",
  );
});
