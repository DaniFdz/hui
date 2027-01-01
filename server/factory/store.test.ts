/** The factory's state store: `factory.json` written atomically at 0600, one writer at a time, the revision bumped by
 * every commit, subscribers told only after a write is on disk, a missing file treated as empty while any other read
 * error is the caller's to see, a file the store cannot parse or does not know the version of preserved beside the
 * fresh document the next write commits, only the newest terminal lanes kept, and the leader session, pause, draft
 * and follow-up assignment the runtime records persisted and read back. A stage that finished with accepted
 * `memory_notes` hands them to the store's optional sink once the transition is committed, and a sink that throws
 * cannot undo that commit. A verdict commits beside the transition it belongs to: `settleStage` records the verdict
 * and finishes the stage in one update, `loopWithVerdict` takes the arc and records its verdict in one update, and a
 * paused lane refuses both with neither recorded. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { appendMemoryNotes, readProjectMemory } from "./memory.ts";
import { defaultPipeline } from "./pipelines.ts";
import type { FactoryPipeline } from "./pipelines.ts";
import { FactoryStore, parseFactoryState } from "./store.ts";
import {
  FACTORY_ARTIFACT_LIMIT,
  FACTORY_DRAFT_LIMIT,
  FACTORY_TERMINAL_LANE_LIMIT,
  FACTORY_LANE_ARTIFACT_LIMIT,
  FACTORY_LEADER_SESSION_ID_LIMIT,
  FACTORY_STATE_VERSION,
  FactoryConflictError,
  FactoryNotFoundError,
  FactoryValidationError,
  answerDecision,
  raiseDecision,
  recordArtifact,
} from "./state-machine.ts";
import type { NodeManifestInput } from "./manifest.ts";
import type { RecordArtifactInput } from "./state-machine.ts";
import type { FactoryMemorySink, FactoryStoreUpdate } from "./store.ts";

type HandedNotes = Parameters<FactoryMemorySink>[0];

async function workspace(): Promise<{ dir: string; file: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "hui-factory-store-"));
  await mkdir(join(dir, "factory"), { recursive: true });
  return { dir, file: join(dir, "factory", "factory.json"), cleanup: () => rm(dir, { recursive: true, force: true }) };
}

function clock(): { now: () => Date; uuid: () => string } {
  let ticks = 0;
  let ids = 0;
  return {
    now: () => new Date(Date.UTC(2024, 0, 1, 0, 0, 0) + (ticks++) * 1_000),
    uuid: () => `id-${++ids}`,
  };
}

/** Every preserved ledger beside the store's file, in directory order. */
const backupNames = async (dir: string): Promise<string[]> =>
  (await readdir(join(dir, "factory"))).filter((name) => name.includes(".corrupt-")).sort();

const laneInput = (title: string) => ({
  title,
  prompt: "Make the change.",
  repoDir: "/repos/hui",
  cwd: "/worktrees/hui",
  pipeline: defaultPipeline(),
});

test("a fresh store reads empty and its first write creates the file at 0600 with no temporary left behind", async () => {
  const { dir, file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const empty = await store.read();
    assert.deepEqual(empty, { version: FACTORY_STATE_VERSION, revision: 0, lanes: [], decisions: [], artifacts: [], followups: [], drafts: [], groupBindings: {} });

    const lane = await store.createLane(laneInput("First lane"));
    assert.equal(lane.status, "running");
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.deepEqual(await readdir(join(dir, "factory")), ["factory.json"], "the temporary file was renamed into place");

    const read = await store.read();
    assert.equal(read.revision, 1);
    assert.equal(read.lanes.length, 1);
    assert.equal(read.lanes[0]!.id, lane.id);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")).lanes[0].title, "First lane");
  } finally {
    await cleanup();
  }
});

test("a second instance reads what the first committed, and read hands back a copy", async () => {
  const { file, cleanup } = await workspace();
  try {
    const first = new FactoryStore({ file, ...clock() });
    const lane = await first.createLane(laneInput("Persisted lane"));
    await first.completeStage({ laneId: lane.id, outcome: "passed", summary: "plan done" });
    await first.setGroupBinding("factory", { pipeline: "default-sdlc", workerPool: "builders" });

    const second = new FactoryStore({ file, ...clock() });
    const state = await second.read();
    assert.equal(state.revision, 3);
    assert.equal(state.lanes[0]!.title, "Persisted lane");
    assert.equal(state.lanes[0]!.currentStageId, "implement");
    assert.equal(state.lanes[0]!.stageRuns[0]!.summary, "plan done");
    assert.deepEqual(state.groupBindings, { factory: { pipeline: "default-sdlc", workerPool: "builders" } });

    state.lanes[0]!.title = "mutated by the caller";
    assert.equal((await second.read()).lanes[0]!.title, "Persisted lane", "a read never shares what the store holds");

    await second.setGroupBinding("factory", {});
    assert.deepEqual((await second.read()).groupBindings, {}, "a binding with no fields removes the group's entry");
  } finally {
    await cleanup();
  }
});

test("concurrent updates serialize without losing a lane or a revision", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const created = await Promise.all(Array.from({ length: 12 }, (_, index) => store.createLane(laneInput(`Lane ${index}`))));
    const state = await store.read();
    assert.equal(state.lanes.length, 12);
    assert.equal(state.revision, 12, "every committed write bumped the revision exactly once");
    assert.deepEqual(new Set(created.map((lane) => lane.id)).size, 12, "no id was handed out twice");
    assert.deepEqual(state.lanes.map((lane) => lane.title).sort(), created.map((lane) => lane.title).sort());
    const onDisk = JSON.parse(await readFile(file, "utf8"));
    assert.equal(onDisk.lanes.length, 12);
    assert.equal(onDisk.revision, 12);
  } finally {
    await cleanup();
  }
});

test("a refused mutation writes nothing, bumps nothing and notifies nobody", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const lane = await store.createLane(laneInput("Guarded lane"));
    const before = await readFile(file, "utf8");
    const updates: FactoryStoreUpdate[] = [];
    store.subscribe((update) => updates.push(update));

    await assert.rejects(() => store.completeStage({ laneId: lane.id, stageId: "verify", outcome: "passed" }));
    await assert.rejects(() => store.completeStage({ laneId: "ghost", outcome: "passed" }));
    assert.equal(await readFile(file, "utf8"), before, "the file is untouched");
    assert.equal((await store.read()).revision, 1);
    assert.equal(updates.length, 0);

    // The queue still works after a refusal.
    const next = await store.completeStage({ laneId: lane.id, outcome: "passed" });
    assert.equal(next.currentStageId, "implement");
    assert.equal(updates.length, 1);
  } finally {
    await cleanup();
  }
});

test("corrupt JSON reads empty, and the next write preserves the file before writing a fresh document", async () => {
  const { dir, file, cleanup } = await workspace();
  try {
    await writeFile(file, "{ not json at all");
    const corrupt = new FactoryStore({ file, ...clock() });
    assert.deepEqual((await corrupt.read()).lanes, []);
    assert.equal((await corrupt.read()).revision, 0);
    assert.deepEqual(await backupNames(dir), [], "reading writes nothing and moves nothing");

    await corrupt.createLane(laneInput("After corruption"));
    const replaced = JSON.parse(await readFile(file, "utf8"));
    assert.equal(replaced.version, FACTORY_STATE_VERSION);
    assert.equal(replaced.lanes.length, 1);
    const kept = await backupNames(dir);
    assert.equal(kept.length, 1, "the unreadable ledger is preserved beside the fresh one");
    assert.match(kept[0]!, /^factory\.json\.corrupt-/u);
    assert.equal(await readFile(join(dir, "factory", kept[0]!), "utf8"), "{ not json at all", "what was there is kept verbatim");

    await corrupt.createLane(laneInput("Second lane"));
    assert.deepEqual(await backupNames(dir), kept, "a later write preserves nothing a second time");

    await writeFile(file, "[]");
    assert.deepEqual(parseFactoryState("[]").lanes, []);
    assert.deepEqual(parseFactoryState("null").decisions, []);
  } finally {
    await cleanup();
  }
});

test("a legacy decision reads normalized into the three-part brief, a derived question and preview fields", async () => {
  const legacy = {
    id: "legacy-1",
    laneId: "lane-1",
    stageId: "verify",
    loop: 2,
    kind: "review",
    priority: 10,
    risk: "high",
    confidence: 0.42,
    fields: [{ label: "Amount", value: [{ text: "$10", note: "guess" }] }],
    steps: [{ title: "Do the thing" }],
    sources: ["somewhere"],
    header: { project: "hui", lane: "Old lane", stage: "verify", loop: 2 },
    impact: { headline: "Old headline", detail: "Old detail" },
    evidence: [
      { kind: "screenshot", label: "Inbox after merge", href: "data:image/png;base64,AAAA" },
      { kind: "diff", label: "store.diff", summary: "+10 -2" },
    ],
    body: ["Plain ", { text: "flagged", note: "why" }],
    files: [{ path: "src/a.ts", added: 2, flags: [{ line: 2, note: "why" }] }],
    options: [
      { id: "b", label: "Candidate B", description: "Keeps both readers", recommended: true, previewHtml: "<p>B</p>" },
      { id: "a", label: "Candidate A", description: "Cuts over" },
    ],
    status: "answered",
    answer: { optionId: "b", text: "Go with B", answeredAt: "2026-01-01T00:00:00.000Z", requestId: "r1" },
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const raw = JSON.stringify({ version: FACTORY_STATE_VERSION, revision: 3, lanes: [], decisions: [legacy], artifacts: [], followups: [], drafts: [], groupBindings: {} });
  const state = parseFactoryState(raw);
  const decision = state.decisions[0]!;
  assert.equal(decision.whatChanged, "Old headline");
  assert.equal(decision.whyBlocked, "Old detail");
  assert.equal(decision.recommendation, "Recommended: Candidate B", "a legacy recommendation falls back to the recommended option");
  assert.equal(decision.questions.length, 1);
  assert.equal(decision.questions[0]!.question, "Old headline");
  assert.deepEqual(decision.questions[0]!.options.map((option) => option.label), ["Candidate B", "Candidate A"]);
  assert.equal(decision.questions[0]!.options[0]!.previewHtml, "<p>B</p>");
  assert.equal(decision.previewImage, "data:image/png;base64,AAAA", "a legacy screenshot becomes the shared image preview");
  assert.match(decision.preview ?? "", /- \*\*store\.diff\*\*: \+10 -2/u, "legacy evidence summaries become shared Markdown proof");
  assert.equal(decision.body, "Plain flagged", "legacy flagged segments flatten to text");
  assert.deepEqual(decision.files, [{ path: "src/a.ts", added: 2 }], "retired file flags are dropped");
  assert.deepEqual(decision.answer, { optionId: "b", text: "Go with B", answeredAt: "2026-01-01T00:00:00.000Z", requestId: "r1" });
  for (const retired of ["confidence", "fields", "steps", "sources", "evidence"]) {
    assert.equal(retired in decision, false, `${retired} is retired from the published card`);
  }
  assert.equal(raw.includes("confidence"), true, "parsing the document rewrites no storage");
});

test("a store write keeps an untouched legacy decision's stored fields verbatim, and writes a changed one in the current shape", async () => {
  const { file, cleanup } = await workspace();
  try {
    const shared = clock();
    const seed = new FactoryStore({ file, ...shared });
    const lane = await seed.createLane(laneInput("Legacy lane"));
    const legacy = (id: string, overrides: Record<string, unknown>) => ({
      id,
      laneId: lane.id,
      stageId: "plan",
      loop: 1,
      kind: "approval",
      priority: 5,
      header: { project: "hui", lane: "Legacy lane", stage: "plan", loop: 1 },
      impact: { headline: "Old headline", detail: "Old detail" },
      confidence: 0.42,
      fields: [{ label: "Amount", value: ["$10"] }],
      steps: [{ title: "Do the thing" }],
      sources: ["somewhere"],
      evidence: [
        { kind: "screenshot", label: "Old shot", href: "data:image/png;base64,AAAA" },
        { kind: "diff", label: "store.diff", summary: "+10 -2" },
      ],
      options: [
        { id: "b", label: "Candidate B", recommended: true },
        { id: "a", label: "Candidate A" },
      ],
      status: "answered",
      answer: { optionId: "b", answeredAt: "2026-01-01T00:00:00.000Z" },
      createdAt: "2026-01-01T00:00:00.000Z",
      ...overrides,
    });
    const untouched = legacy("legacy-untouched", {});
    const changing = legacy("legacy-changing", { status: "open", answer: undefined, previewVideo: "https://tracker.example/open.mp4" });
    const document = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
    document["decisions"] = [untouched, changing];
    await writeFile(file, JSON.stringify(document, null, 2));

    const store = new FactoryStore({ file, ...shared });
    const read = await store.read();
    assert.equal(read.decisions[0]!.whatChanged, "Old headline");
    assert.equal(read.decisions[1]!.status, "open");
    assert.equal(read.decisions[1]!.previewVideo, undefined, "a stored remote video URL is dropped on read");

    // Any unrelated write must leave the untouched legacy records stored exactly as they were.
    await store.createLane(laneInput("Unrelated lane"));
    const afterWrite = JSON.parse(await readFile(file, "utf8")) as { decisions: Array<Record<string, unknown>> };
    const storedUntouched = afterWrite.decisions.find((each) => each["id"] === "legacy-untouched")!;
    assert.equal(storedUntouched["confidence"], 0.42);
    assert.deepEqual(storedUntouched["fields"], untouched.fields);
    assert.deepEqual(storedUntouched["steps"], untouched.steps);
    assert.deepEqual(storedUntouched["sources"], untouched.sources);
    assert.deepEqual(storedUntouched["evidence"], untouched.evidence);
    assert.equal("whatChanged" in storedUntouched, false, "no current brief is injected into the stored legacy record");
    assert.equal("questions" in storedUntouched, false, "no derived question is written into the stored legacy record");
    const storedChanging = afterWrite.decisions.find((each) => each["id"] === "legacy-changing")!;
    assert.equal(storedChanging["confidence"], 0.42, "an untouched open legacy card keeps its stored shape too");
    assert.equal("whatChanged" in storedChanging, false);
    assert.equal(await readFile(file, "utf8").then((text) => text.includes("https://tracker.example/open.mp4")), true, "the stored file keeps what it held");

    // A transition that changes a legacy card writes that card in the current shape.
    await store.answerDecision({ decisionId: "legacy-changing", optionId: "b" });
    const afterAnswer = JSON.parse(await readFile(file, "utf8")) as { decisions: Array<Record<string, unknown>> };
    const answered = afterAnswer.decisions.find((each) => each["id"] === "legacy-changing")!;
    assert.equal(answered["status"], "answered");
    assert.equal(answered["whatChanged"], "Old headline");
    assert.equal(answered["whyBlocked"], "Old detail");
    assert.equal(typeof answered["recommendation"], "string");
    assert.equal(Array.isArray(answered["questions"]), true);
    assert.equal(answered["confidence"], undefined, "the changed record is written in the current shape only");
    const stillUntouched = afterAnswer.decisions.find((each) => each["id"] === "legacy-untouched")!;
    assert.equal(stillUntouched["confidence"], 0.42, "the other legacy record is still written back verbatim");
    const reopened = await new FactoryStore({ file, ...shared }).read();
    assert.equal(reopened.decisions.find((each) => each.id === "legacy-changing")!.whatChanged, "Old headline");
  } finally {
    await cleanup();
  }
});

test("a ledger written by another version is preserved on the next write too, and a missing file has none", async () => {
  const { dir, file, cleanup } = await workspace();
  try {
    const future = JSON.stringify({ version: 99, revision: 12, lanes: [{ id: "x" }], decisions: [], artifacts: [] });
    await writeFile(file, future);
    const wrongVersion = new FactoryStore({ file, ...clock() });
    const state = await wrongVersion.read();
    assert.equal(state.version, FACTORY_STATE_VERSION);
    assert.equal(state.revision, 0);
    assert.deepEqual(state.lanes, []);
    assert.deepEqual(await backupNames(dir), [], "reading writes nothing and moves nothing");

    await wrongVersion.createLane(laneInput("After another version"));
    const kept = await backupNames(dir);
    assert.equal(kept.length, 1);
    assert.equal(await readFile(join(dir, "factory", kept[0]!), "utf8"), future, "the other version's document is kept verbatim");
    const written = JSON.parse(await readFile(file, "utf8"));
    assert.equal(written.version, FACTORY_STATE_VERSION);
    assert.equal(written.lanes.length, 1);

    // A store whose file is simply absent writes a fresh document with no backup sibling beside it.
    const fresh = join(dir, "factory", "absent.json");
    const empty = new FactoryStore({ file: fresh, ...clock() });
    await empty.createLane(laneInput("From nothing"));
    assert.deepEqual(await backupNames(dir), kept, "only the ledger that existed was preserved");
    assert.equal((await readdir(join(dir, "factory"))).filter((name) => name.startsWith("absent.json.corrupt-")).length, 0);
  } finally {
    await cleanup();
  }
});

test("a second unreadable ledger in the same second takes the next backup name instead of overwriting the first", async () => {
  const { dir, file, cleanup } = await workspace();
  try {
    await writeFile(file, "{ first");
    const first = new FactoryStore({ file, ...clock() });
    await first.createLane(laneInput("One"));
    await writeFile(file, "{ second");
    // The clock starts at the same instant, so both backups would carry the same timestamp without a unique suffix.
    const second = new FactoryStore({ file, ...clock() });
    await second.createLane(laneInput("Two"));
    const kept = await backupNames(dir);
    assert.equal(kept.length, 2);
    const contents = await Promise.all(kept.map((name) => readFile(join(dir, "factory", name), "utf8")));
    assert.deepEqual(contents.sort(), ["{ first", "{ second"].sort(), "both preserved documents are still there");
    assert.equal(JSON.parse(await readFile(file, "utf8")).lanes.length, 1);
  } finally {
    await cleanup();
  }
});

test("subscribers see the committed state and the transition's events, and unsubscribing stops them", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const seen: FactoryStoreUpdate[] = [];
    const unsubscribe = store.subscribe((update) => {
      // The event a subscriber sees must describe state that is already on disk.
      assert.ok(update.state.lanes.length >= 1);
      seen.push(update);
    });
    const lane = await store.createLane(laneInput("Watched lane"));
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.revision, 1);
    assert.deepEqual(seen[0]!.events.map((event) => event.type), ["lane.created", "stage.started"]);
    assert.equal(seen[0]!.state.lanes[0]!.id, lane.id);

    const decision = await store.raiseDecision({
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
      laneId: lane.id,
      impact: { headline: "Approve", detail: "Waiting for the operator." },
      options: [{ id: "go", label: "Go" }],
    });
    assert.equal(seen.length, 2);
    assert.equal(seen[1]!.revision, 2);
    assert.deepEqual(seen[1]!.events.map((event) => event.type), ["decision.raised"]);
    assert.equal(seen[1]!.state.decisions[0]!.id, decision.id);

    unsubscribe();
    unsubscribe();
    await store.answerDecision({ decisionId: decision.id, optionId: "go" });
    assert.equal(seen.length, 2, "nothing arrives after unsubscribing");

    // A listener that throws cannot undo or block a write.
    store.subscribe(() => {
      throw new Error("subscriber blew up");
    });
    const closed = await store.closeLane({ laneId: lane.id });
    assert.equal(closed.status, "closed");
    assert.equal((await store.read()).revision, 4);
  } finally {
    await cleanup();
  }
});

test("the store supersedes a lane's GitHub-action cards once and commits its dismissed events", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const lane = await store.createLane(laneInput("Ship it"));
    const decision = await store.raiseDecision({
      laneId: lane.id,
      whatChanged: "What changed.",
      whyBlocked: "Why blocked.",
      recommendation: "Merge it.",
      impact: { headline: "Merge the pull request", detail: "Ready." },
      options: [{ id: "merge", label: "Merge", action: "merge" }],
    });
    const events: string[] = [];
    store.subscribe((update) => events.push(...update.events.map((event) => event.type)));
    const withdrawn = await store.supersedePullRequestCards({ laneId: lane.id, reason: "Pull request closed." });
    assert.deepEqual(withdrawn.dismissed.map((each) => each.id), [decision.id]);
    assert.equal(withdrawn.lane.status, "running");
    assert.equal(withdrawn.dismissed[0]!.status, "dismissed");
    assert.deepEqual(events, ["decision.dismissed"]);
    const persisted = JSON.parse(await readFile(file, "utf8")) as { revision: number; decisions: Array<{ id: string; status: string }> };
    assert.equal(persisted.decisions[0]!.status, "dismissed");
    const revision = persisted.revision;

    const again = await store.supersedePullRequestCards({ laneId: lane.id });
    assert.deepEqual(again.dismissed, []);
    assert.equal((await store.read()).revision, revision, "a second withdraw with no matching card writes nothing");
    assert.deepEqual(events, ["decision.dismissed"]);
  } finally {
    await cleanup();
  }
});

test("a state path that cannot be read rejects instead of reading as empty, and a later read recovers", async () => {
  const { dir, file, cleanup } = await workspace();
  try {
    // A directory where the state file belongs fails the read with EISDIR, not ENOENT.
    await mkdir(file, { recursive: true });
    const store = new FactoryStore({ file, ...clock() });
    await assert.rejects(() => store.read(), (error: unknown) => (error as NodeJS.ErrnoException).code === "EISDIR");
    await assert.rejects(
      () => store.createLane(laneInput("Never written")),
      (error: unknown) => (error as NodeJS.ErrnoException).code === "EISDIR",
    );
    assert.deepEqual(await readdir(join(dir, "factory")), ["factory.json"], "the failed load wrote nothing");

    // Once the path is a readable file again, the same store reads what is there: nothing was cached as empty and the
    // failed load did not poison the read every later transition waits on.
    await rm(file, { recursive: true, force: true });
    const writer = new FactoryStore({ file, ...clock() });
    await writer.createLane(laneInput("Written after the failure"));
    const state = await store.read();
    assert.equal(state.lanes.length, 1);
    assert.equal(state.lanes[0]!.title, "Written after the failure");

    await store.completeStage({ laneId: state.lanes[0]!.id, outcome: "passed" });
    assert.equal((await store.read()).lanes[0]!.currentStageId, "implement", "the store writes again once it can read");
  } finally {
    await cleanup();
  }
});

test("a committed transition hands out copies: to its caller, to the store and to each subscriber", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const seen: FactoryStoreUpdate[] = [];
    let second: FactoryStoreUpdate | undefined;
    store.subscribe((update) => {
      seen.push(update);
      update.state.lanes[0]!.title = "mutated by the first subscriber";
    });
    store.subscribe((update) => {
      second = update;
    });

    const lane = await store.createLane(laneInput("Own copy"));
    assert.equal(lane.title, "Own copy");
    lane.title = "mutated by the caller";
    lane.stageRuns.push({ ...lane.stageRuns[0]!, id: "invented" });
    assert.equal((await store.read()).lanes[0]!.title, "Own copy", "a returned lane is no alias into the store");
    assert.equal((await store.read()).lanes[0]!.stageRuns.length, 1);

    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.state.lanes[0]!.title, "mutated by the first subscriber");
    assert.equal(second?.state.lanes[0]!.title, "Own copy", "each subscriber gets its own copy");
    second!.events.length = 0;
    second!.state.decisions.push({ id: "invented" } as never);
    assert.equal((await store.read()).decisions.length, 0, "a subscriber's events and state are copies too");
  } finally {
    await cleanup();
  }
});

test("the store keeps every lane in hand and only the newest terminal ones, pruning what referenced the rest", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const open = await store.createLane(laneInput("Open lane"));
    const closedIds: string[] = [];
    for (let index = 0; index < FACTORY_TERMINAL_LANE_LIMIT + 3; index += 1) {
      const lane = await store.createLane(laneInput(`Closed ${index}`));
      await store.recordArtifact({ laneId: lane.id, kind: "note", label: `note ${index}` });
      await store.closeLane({ laneId: lane.id });
      closedIds.push(lane.id);
    }

    const state = await store.read();
    const closed = state.lanes.filter((lane) => lane.status === "closed");
    assert.equal(closed.length, FACTORY_TERMINAL_LANE_LIMIT);
    assert.deepEqual(closed.map((lane) => lane.id), closedIds.slice(-FACTORY_TERMINAL_LANE_LIMIT));
    assert.ok(state.lanes.some((lane) => lane.id === open.id), "an open lane is never pruned");
    const keptIds = new Set(state.lanes.map((lane) => lane.id));
    assert.equal(state.artifacts.length, FACTORY_TERMINAL_LANE_LIMIT);
    assert.ok(state.artifacts.every((artifact) => keptIds.has(artifact.laneId)));

    const onDisk = JSON.parse(await readFile(file, "utf8"));
    assert.equal(onDisk.lanes.length, FACTORY_TERMINAL_LANE_LIMIT + 1, "the file stays bounded too");
    assert.equal(onDisk.artifacts.length, FACTORY_TERMINAL_LANE_LIMIT);
  } finally {
    await cleanup();
  }
});

test("a loaded state caps its terminal lanes and drops the artifacts and decisions of the ones it prunes", () => {
  const at = (index: number) => new Date(Date.UTC(2024, 0, 1, 0, index)).toISOString();
  const lane = (id: string, status: string, timestamp: string) => ({
    id,
    title: id,
    prompt: "Work.",
    group: "default",
    repoDir: "/repos/hui",
    cwd: "/worktrees/hui",
    pipeline: defaultPipeline(),
    status,
    stageRuns: [],
    loopEvents: [],
    loopCounts: {},
    createdAt: timestamp,
    updatedAt: timestamp,
    ...(status === "closed" ? { closedAt: timestamp } : {}),
  });
  const closedLanes = Array.from({ length: FACTORY_TERMINAL_LANE_LIMIT + 10 }, (_, index) => lane(`closed-${index}`, "closed", at(index)));
  const pruned = new Set(closedLanes.slice(0, 10).map((each) => each.id));
  const document = {
    version: FACTORY_STATE_VERSION,
    revision: 80,
    lanes: [lane("open-0", "running", "2020-01-01T00:00:00.000Z"), ...closedLanes],
    decisions: closedLanes.map((each) => ({
      id: `card-${each.id}`,
      laneId: each.id,
      stageId: "plan",
      loop: 1,
      kind: "question",
      priority: 5,
      header: { project: "hui", lane: each.title, stage: "plan", loop: 1 },
      impact: { headline: "Card", detail: "Settled long ago." },
      evidence: [],
      options: [{ id: "go", label: "Go" }],
      status: "answered",
      createdAt: each.createdAt,
    })),
    artifacts: closedLanes.map((each) => ({
      id: `artifact-${each.id}`,
      laneId: each.id,
      kind: "note",
      label: "note",
      createdAt: each.createdAt,
    })),
    groupBindings: {},
  };

  const state = parseFactoryState(JSON.stringify(document));
  assert.equal(state.lanes.length, FACTORY_TERMINAL_LANE_LIMIT + 1);
  assert.ok(state.lanes.some((each) => each.id === "open-0"), "an open lane is kept however old it is");
  assert.deepEqual(
    state.lanes.filter((each) => each.status === "closed").map((each) => each.id),
    closedLanes.slice(-FACTORY_TERMINAL_LANE_LIMIT).map((each) => each.id),
    "the newest terminal lanes are the ones kept",
  );
  assert.equal(state.artifacts.length, FACTORY_TERMINAL_LANE_LIMIT);
  assert.ok(state.artifacts.every((artifact) => !pruned.has(artifact.laneId)));
  assert.equal(state.decisions.length, FACTORY_TERMINAL_LANE_LIMIT);
  assert.ok(state.decisions.every((decision) => !pruned.has(decision.laneId)));
});

test("a loaded state prunes completed and failed lanes beside the closed ones and keeps every lane in hand", () => {
  const at = (index: number) => new Date(Date.UTC(2024, 0, 1, 0, index)).toISOString();
  const lane = (id: string, status: string, timestamp: string) => ({
    id,
    title: id,
    prompt: "Work.",
    group: "default",
    repoDir: "/repos/hui",
    cwd: "/worktrees/hui",
    pipeline: defaultPipeline(),
    status,
    stageRuns: [],
    loopEvents: [],
    loopCounts: {},
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  // Terminals of all three kinds, oldest first; every lane still in hand is older still.
  const terminals = Array.from({ length: FACTORY_TERMINAL_LANE_LIMIT + 9 }, (_, index) =>
    lane(`terminal-${index}`, ["completed", "failed", "closed"][index % 3]!, at(index + 10)));
  const inHand = ["running", "queued", "waiting_decision", "blocked"].map((status) => lane(`in-hand-${status}`, status, "2020-01-01T00:00:00.000Z"));
  const state = parseFactoryState(JSON.stringify({
    version: FACTORY_STATE_VERSION,
    revision: 90,
    lanes: [...inHand, ...terminals],
    decisions: [],
    artifacts: [],
    followups: [],
    groupBindings: {},
  }));
  const kept = state.lanes.map((each) => each.id);
  for (const each of inHand) assert.ok(kept.includes(each.id), `a ${each.status} lane is never pruned`);
  assert.deepEqual(
    kept.filter((id) => id.startsWith("terminal-")),
    terminals.slice(-FACTORY_TERMINAL_LANE_LIMIT).map((each) => each.id),
    "only the newest terminal lanes are kept, whatever kind they are",
  );
});

test("the store prunes completed lanes as they finish, keeping the lane a transition just settled", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    // One stage, so every lane settles on its first pass instead of walking the default pipeline.
    const oneStage = { ...defaultPipeline(), name: "one-stage", stages: [{ id: "plan", skill: "factory-plan", maxRetries: 0 }] };
    const created: string[] = [];
    let settled;
    for (let index = 0; index < FACTORY_TERMINAL_LANE_LIMIT + 3; index += 1) {
      const lane = await store.createLane({ ...laneInput(`Finished ${index}`), pipeline: oneStage });
      settled = await store.completeStage({ laneId: lane.id, outcome: "passed" });
      created.push(lane.id);
    }
    assert.equal(settled!.status, "completed");
    const state = await store.read();
    assert.equal(state.lanes.length, FACTORY_TERMINAL_LANE_LIMIT, "finished lanes are capped as they settle");
    assert.ok(state.lanes.some((lane) => lane.id === settled!.id), "the lane the transition returned is still there");
    assert.deepEqual(state.lanes.map((lane) => lane.id), created.slice(-FACTORY_TERMINAL_LANE_LIMIT));
  } finally {
    await cleanup();
  }
});

test("a group binding refuses a name that belongs to an object's prototype and reads one back as nothing", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    await store.setGroupBinding("pipeline", { pipeline: "default-sdlc", workerPool: "builders" });
    const before = await readFile(file, "utf8");
    for (const name of ["__proto__", "constructor", "prototype"]) {
      await assert.rejects(() => store.setGroupBinding(name, { pipeline: "default-sdlc" }), FactoryValidationError, name);
    }
    assert.equal(await readFile(file, "utf8"), before, "a refused group writes nothing");
    assert.deepEqual(Object.keys((await store.read()).groupBindings), ["pipeline"], "the state is unchanged");
    assert.deepEqual((await store.read()).groupBindings, { pipeline: { pipeline: "default-sdlc", workerPool: "builders" } });

    // A stored document that carries one anyway is read as if the entry were not there, and never mutates a prototype.
    const stored = parseFactoryState(JSON.stringify({
      version: FACTORY_STATE_VERSION,
      revision: 4,
      lanes: [],
      decisions: [],
      artifacts: [],
      followups: [],
      groupBindings: JSON.parse('{"__proto__":{"pipeline":"hijacked"},"constructor":{"pipeline":"hijacked"},"prototype":{"pipeline":"hijacked"},"ops":{"pipeline":"quick-fix"}}'),
    }));
    assert.deepEqual(Object.keys(stored.groupBindings), ["ops"], "a reserved key is skipped when the document is read");
    assert.equal(stored.groupBindings["ops"]?.pipeline, "quick-fix");
    assert.equal(Object.getPrototypeOf(stored.groupBindings), Object.prototype, "reading never rewrites a prototype");
    assert.equal(({} as { pipeline?: string }).pipeline, undefined);
  } finally {
    await cleanup();
  }
});

test("a transition that emitted nothing and changed nothing writes nothing and keeps the revision", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const lane = await store.createLane(laneInput("Idempotent lane"));
    const decision = await store.raiseDecision({
    whatChanged: "What changed.",
    whyBlocked: "Why blocked.",
    recommendation: "Recommended.",
      laneId: lane.id,
      impact: { headline: "Pick", detail: "Pick one." },
      options: [{ id: "go", label: "Go" }],
    });
    await store.answerDecision({ decisionId: decision.id, optionId: "go", requestId: "r1" });

    const updates: FactoryStoreUpdate[] = [];
    store.subscribe((update) => updates.push(update));
    const before = await readFile(file, "utf8");
    const revision = (await store.read()).revision;

    const again = await store.answerDecision({ decisionId: decision.id, optionId: "go", requestId: "r1" });
    assert.equal(again.decision.answer?.optionId, "go");
    assert.equal((await store.read()).revision, revision, "an idempotent answer bumps nothing");
    assert.equal(await readFile(file, "utf8"), before, "and writes nothing");
    assert.equal(updates.length, 0, "and notifies nobody");

    await store.closeLane({ laneId: lane.id });
    assert.equal(updates.length, 1);
    const closedRevision = (await store.read()).revision;
    const closedFile = await readFile(file, "utf8");
    await store.closeLane({ laneId: lane.id });
    assert.equal((await store.read()).revision, closedRevision, "closing a closed lane bumps nothing");
    assert.equal(await readFile(file, "utf8"), closedFile);
    assert.equal(updates.length, 1, "closing a closed lane notifies nobody");
  } finally {
    await cleanup();
  }
});

test("a lane's stored pipeline is replaced through updateLanePipeline and survives a reload", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const lane = await store.createLane(laneInput("Migrated lane"));
    const updates: FactoryStoreUpdate[] = [];
    store.subscribe((update) => updates.push(update));

    const custom: FactoryPipeline = {
      name: "one",
      worktree: false,
      stages: [{ id: "plan", skill: "factory-plan", maxRetries: 1 }],
    };
    const upgraded = await store.updateLanePipeline({ laneId: lane.id, pipeline: custom });
    assert.deepEqual(upgraded.pipeline, custom);
    assert.equal(updates.length, 1, "the write is committed and subscribers are told");
    assert.deepEqual(updates[0]!.events, [], "the lane row carries the pipeline, so no event is emitted");

    const revision = (await store.read()).revision;
    const before = await readFile(file, "utf8");
    await store.updateLanePipeline({ laneId: lane.id, pipeline: custom });
    assert.equal((await store.read()).revision, revision, "setting the pipeline the lane already carries writes nothing");
    assert.equal(await readFile(file, "utf8"), before);
    assert.equal(updates.length, 1, "and notifies nobody");

    const reloaded = new FactoryStore({ file, ...clock() });
    assert.deepEqual((await reloaded.read()).lanes[0]!.pipeline, custom, "the replaced pipeline survives a reload");

    await store.closeLane({ laneId: lane.id });
    await assert.rejects(() => store.updateLanePipeline({ laneId: lane.id, pipeline: custom }), FactoryConflictError);
  } finally {
    await cleanup();
  }
});

test("the store keeps the artifact and decision caps however many a caller records", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const lane = await store.createLane(laneInput("Busy lane"));
    const others = await Promise.all(Array.from({ length: 6 }, (_, index) => store.createLane(laneInput(`Other ${index}`))));

    const artifacts = await store.update((state, ctx) => {
      const recorded: string[] = [];
      const inputs: RecordArtifactInput[] = [];
      for (let index = 0; index < FACTORY_LANE_ARTIFACT_LIMIT + 5; index += 1) {
        inputs.push({ laneId: lane.id, kind: "note", label: `mine ${index}` });
      }
      for (const other of others) {
        for (let index = 0; index < FACTORY_LANE_ARTIFACT_LIMIT; index += 1) {
          inputs.push({ laneId: other.id, kind: "note", label: `${other.id} ${index}` });
        }
      }
      const events = [];
      for (const input of inputs) {
        const result = recordArtifact(state, input, ctx);
        recorded.push(result.value.id);
        events.push(...result.events);
      }
      return { value: recorded, events };
    });

    const state = await store.read();
    assert.equal(artifacts.length, FACTORY_LANE_ARTIFACT_LIMIT + 5 + others.length * FACTORY_LANE_ARTIFACT_LIMIT);
    assert.equal(state.artifacts.length, FACTORY_ARTIFACT_LIMIT, "the document keeps at most 500 artifacts");
    assert.equal(state.artifacts.filter((artifact) => artifact.laneId === lane.id).length, 0, "the oldest lane's artifacts went first");
    assert.equal(state.artifacts.at(-1)!.label, `${others.at(-1)!.id} ${FACTORY_LANE_ARTIFACT_LIMIT - 1}`);

    const decisions = await store.update((state, ctx) => {
      const events = [];
      for (let index = 0; index < 210; index += 1) {
        const raised = raiseDecision(state, {
          whatChanged: "What changed.",
          whyBlocked: "Why blocked.",
          recommendation: "Recommended.",
          laneId: lane.id,
          impact: { headline: `Card ${index}`, detail: "Answer me." },
          options: [{ id: "go", label: "Go" }],
        }, ctx);
        events.push(...raised.events);
        const answered = answerDecision(state, { decisionId: raised.value.id, optionId: "go" }, ctx);
        events.push(...answered.events);
      }
      return { value: events.length, events };
    });
    assert.equal(decisions, 420);
    const capped = await store.read();
    assert.equal(capped.decisions.length, 200, "the settled decision cap keeps the file small");
    assert.ok(capped.decisions.every((decision) => decision.status === "answered"));
    assert.equal(capped.decisions.at(-1)!.impact.headline, "Card 209", "the newest settled cards are the ones kept");
  } finally {
    await cleanup();
  }
});

test("a verdict, a node manifest and a follow-up survive a reload, and their events reach subscribers", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const seen: string[] = [];
    store.subscribe((update) => seen.push(...update.events.map((event) => event.type)));
    const lane = await store.createLane(laneInput("Ledger lane"));
    await store.recordVerdict({ laneId: lane.id, decision: "advance", reason: "The plan names the files." });
    const followup = await store.recordFollowup({ laneId: lane.id, title: "Extract the field", problem: "The view is long." });
    await store.promoteFollowup({ followupId: followup.id, promotedTo: "task-7", requestId: "r1" });
    await store.completeStage({
      laneId: lane.id,
      outcome: "passed",
      summary: "plan done",
      manifest: { node: "plan", attempt: 1, status: "ok", summary: "planned the change", artifacts: [] },
    });
    assert.deepEqual(seen, ["lane.created", "stage.started", "verdict.recorded", "followup.recorded", "followup.promoted", "stage.finished", "stage.started"]);

    // A transition that changed nothing (a resent promotion) writes nothing.
    const before = await readFile(file, "utf8");
    await store.promoteFollowup({ followupId: followup.id, promotedTo: "task-7", requestId: "r1" });
    assert.equal(await readFile(file, "utf8"), before);

    const reopened = new FactoryStore({ file, ...clock() });
    const state = await reopened.read();
    assert.deepEqual(state.lanes[0]!.verdicts.map((verdict) => verdict.decision), ["advance"]);
    assert.equal(state.followups.length, 1);
    assert.equal(state.followups[0]!.status, "promoted");
    assert.equal(state.followups[0]!.promotedTo, "task-7");
    assert.equal(state.followups[0]!.group, "default");
    assert.equal(state.lanes[0]!.stageRuns[0]!.manifest?.summary, "planned the change", "the node's own report is on its run");
    assert.deepEqual(state.lanes[0]!.stageVisits, { plan: 1, implement: 1 });
    assert.ok((state.lanes[0]!.stageTimeMs.plan ?? 0) >= 0);
    assert.ok(state.lanes[0]!.transitions.some((transition) => transition.label === "advance" && transition.count === 1));

    // Dismissing persists too, without an event of a published kind.
    const dismissed = await store.recordFollowup({ laneId: lane.id, title: "Later", problem: "Later." });
    await store.dismissFollowup({ followupId: dismissed.id });
    assert.equal((await store.read()).followups.find((each) => each.id === dismissed.id)!.status, "dismissed");
  } finally {
    await cleanup();
  }
});

test("a queued lane and its launch request survive a reload, and starting it clears the request", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const queued = await store.createLane({
      ...laneInput("Queued lane"),
      status: "queued",
      workerPool: "default",
      launch: { worker: "local", worktree: true, baseRef: "origin/main", branchName: "factory/queued" },
    });
    assert.equal(queued.status, "queued");
    assert.equal(queued.worker, undefined);
    assert.deepEqual(queued.stageRuns, []);

    const reopened = new FactoryStore({ file, ...clock() });
    const read = (await reopened.read()).lanes[0]!;
    assert.equal(read.status, "queued");
    assert.equal(read.worker, undefined);
    assert.equal(read.workerPool, "default");
    assert.deepEqual(read.launch, { worker: "local", worktree: true, baseRef: "origin/main", branchName: "factory/queued" });
    assert.deepEqual(read.stageRuns, []);

    const started = await reopened.startQueuedLane({
      laneId: read.id,
      worker: "local",
      workerPool: "default",
      cwd: "/worktrees/hui",
      worktree: { path: "/worktrees/hui", branch: "factory/queued", repository: "/repos/hui" },
    });
    assert.equal(started.status, "running");
    assert.equal(started.launch, undefined, "the launch request is cleared once the lane starts");
    assert.equal(started.worker, "local");
    assert.equal(started.worktree?.branch, "factory/queued");
    assert.equal(started.currentStageId, "plan");
  } finally {
    await cleanup();
  }
});

test("a document written before verdicts, visits, transitions and follow-ups existed reads with them empty", () => {
  const lane = {
    id: "old-lane",
    title: "Old lane",
    prompt: "Work.",
    group: "default",
    repoDir: "/repos/hui",
    cwd: "/worktrees/hui",
    pipeline: defaultPipeline(),
    status: "running",
    currentStageId: "plan",
    stageRuns: [{ id: "run-1", laneId: "old-lane", stageId: "plan", skill: "factory-plan", attempt: 1, status: "running" }],
    loopEvents: [],
    loopCounts: {},
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
  };
  const state = parseFactoryState(JSON.stringify({ version: FACTORY_STATE_VERSION, revision: 3, lanes: [lane], decisions: [], artifacts: [] }));
  assert.equal(state.lanes.length, 1);
  assert.deepEqual(state.lanes[0]!.verdicts, []);
  assert.deepEqual(state.lanes[0]!.stageVisits, {});
  assert.deepEqual(state.lanes[0]!.stageTimeMs, {});
  assert.deepEqual(state.lanes[0]!.transitions, []);
  assert.equal(state.lanes[0]!.currentStageStartedAt, undefined);
  assert.deepEqual(state.followups, [], "a document with no follow-up list reads as none");
});

test("a stored follow-up that no longer makes sense is dropped, and the rest are read back", () => {
  const followup = (over: Record<string, unknown>) => ({
    id: "f1",
    laneId: "lane-1",
    group: "default",
    title: "Extract the field",
    problem: "The view is long.",
    severity: "nit",
    files: ["src/views/login.ts"],
    promoted: false,
    status: "open",
    createdAt: "2024-01-01T00:00:00.000Z",
    ...over,
  });
  const state = parseFactoryState(JSON.stringify({
    version: FACTORY_STATE_VERSION,
    revision: 1,
    lanes: [],
    decisions: [],
    artifacts: [],
    followups: [
      followup({}),
      { title: "no id" },
      followup({ id: "f2", promoted: true, status: "promoted", promotedTo: "task-2", promotedAt: "2024-01-02T00:00:00.000Z" }),
    ],
  }));
  assert.deepEqual(state.followups.map((each) => [each.id, each.status, each.promoted]), [["f1", "open", false], ["f2", "promoted", true]]);
});

test("a leader session, a pause and a resume survive a reload, and their events reach subscribers", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const seen: string[] = [];
    store.subscribe((update) => seen.push(...update.events.map((event) => event.type)));
    const lane = await store.createLane(laneInput("Led lane"));

    const led = await store.setLeaderSession({ laneId: lane.id, sessionId: "session-7" });
    assert.equal(led.leaderSessionId, "session-7");
    await assert.rejects(() => store.setLeaderSession({ laneId: lane.id, sessionId: "  " }), FactoryValidationError);
    await assert.rejects(
      () => store.setLeaderSession({ laneId: lane.id, sessionId: "s".repeat(FACTORY_LEADER_SESSION_ID_LIMIT + 1) }),
      FactoryValidationError,
    );
    await assert.rejects(() => store.setLeaderSession({ laneId: "ghost", sessionId: "session-8" }), FactoryNotFoundError);

    const paused = await store.pauseLane({ laneId: lane.id });
    assert.equal(paused.status, "paused");
    assert.ok(paused.pausedAt);
    // A paused lane refuses a completion, so the pause survives an attempt that settles late.
    await assert.rejects(() => store.completeStage({ laneId: lane.id, outcome: "passed" }), FactoryConflictError);
    const resumed = await store.resumeLane({ laneId: lane.id });
    assert.equal(resumed.status, "running");
    assert.equal(resumed.pausedAt, undefined);
    await assert.rejects(() => store.resumeLane({ laneId: lane.id }), FactoryConflictError);

    // An idempotent leader write writes nothing and notifies nobody.
    const before = await readFile(file, "utf8");
    const revision = (await store.read()).revision;
    const notifications = seen.length;
    await store.setLeaderSession({ laneId: lane.id, sessionId: "session-7" });
    assert.equal(await readFile(file, "utf8"), before, "the session the lane already has writes nothing");
    assert.equal((await store.read()).revision, revision);
    assert.equal(seen.length, notifications, "the no-op writes notified nobody");

    const reopened = new FactoryStore({ file, ...clock() });
    const state = await reopened.read();
    assert.equal(state.lanes[0]!.leaderSessionId, "session-7", "the leader session survives a reload");
    assert.equal(state.lanes[0]!.status, "running");
    assert.equal(state.lanes[0]!.pausedAt, undefined);
    assert.deepEqual(seen, ["lane.created", "stage.started", "lane.leader_assigned", "lane.paused", "lane.resumed"]);

    // A paused lane persists as paused, with the time it was paused.
    const again = await store.pauseLane({ laneId: lane.id });
    const reloaded = new FactoryStore({ file, ...clock() });
    const pausedState = await reloaded.read();
    assert.equal(pausedState.lanes[0]!.status, "paused");
    assert.equal(pausedState.lanes[0]!.pausedAt, again.pausedAt);
    assert.deepEqual(seen.slice(notifications), ["lane.paused"], "only the real pause committed after the no-op");
  } finally {
    await cleanup();
  }
});

test("a draft is created, claimed and dismissed in the store, never touches a lane, and survives a reload", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const seen: string[] = [];
    store.subscribe((update) => seen.push(...update.events.map((event) => event.type)));

    const draft = await store.createDraft({
      title: "Fix the login form",
      spec: "Make the login form accept a recovery code.",
      group: "checkout",
      pipeline: "default-sdlc",
      pool: "builders",
      sourceSessionId: "session-3",
    });
    assert.equal(draft.status, "pending");
    assert.equal((await store.read()).lanes.length, 0, "a draft creates no lane");
    await assert.rejects(() => store.createDraft({ title: "  ", spec: "x" }), FactoryValidationError);

    const other = await store.createDraft({ title: "Drop me", spec: "Never mind." });
    const claimed = await store.claimDraft({ draftId: draft.id });
    assert.equal(claimed.status, "claimed");
    assert.ok(claimed.claimedAt);
    const dismissed = await store.dismissDraft({ draftId: other.id });
    assert.equal(dismissed.status, "dismissed");
    assert.ok(dismissed.dismissedAt);
    await assert.rejects(() => store.dismissDraft({ draftId: draft.id }), FactoryConflictError);
    await assert.rejects(() => store.claimDraft({ draftId: other.id }), FactoryConflictError);
    await assert.rejects(() => store.claimDraft({ draftId: "ghost" }), FactoryNotFoundError);

    // Claiming an already claimed draft writes nothing.
    const before = await readFile(file, "utf8");
    const revision = (await store.read()).revision;
    await store.claimDraft({ draftId: draft.id });
    assert.equal(await readFile(file, "utf8"), before);
    assert.equal((await store.read()).revision, revision);

    const reopened = new FactoryStore({ file, ...clock() });
    const state = await reopened.read();
    assert.deepEqual(state.drafts.map((each) => [each.title, each.status]), [["Fix the login form", "claimed"], ["Drop me", "dismissed"]]);
    assert.equal(state.drafts[0]!.group, "checkout");
    assert.equal(state.drafts[0]!.pipeline, "default-sdlc");
    assert.equal(state.drafts[0]!.pool, "builders");
    assert.equal(state.drafts[0]!.sourceSessionId, "session-3");
    assert.equal(state.drafts[0]!.claimedAt, claimed.claimedAt);
    assert.equal(state.drafts[1]!.dismissedAt, dismissed.dismissedAt);
    assert.equal(state.lanes.length, 0);
    assert.deepEqual(seen, ["draft.created", "draft.created", "draft.claimed", "draft.dismissed"]);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")).drafts.length, 2, "drafts are in the document on disk");
  } finally {
    await cleanup();
  }
});

test("a follow-up's assignment survives a reload and refuses an unknown or closed lane", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const seen: string[] = [];
    store.subscribe((update) => seen.push(...update.events.map((event) => event.type)));
    const finding = await store.createLane(laneInput("Found the work"));
    const doing = await store.createLane(laneInput("Does the work"));
    const followup = await store.recordFollowup({ laneId: finding.id, title: "Extract the field", problem: "Long view." });

    const assigned = await store.assignFollowup({ followupId: followup.id, laneId: doing.id });
    assert.equal(assigned.assignedTo, doing.id);
    assert.ok(assigned.assignedAt);
    assert.equal(assigned.status, "open", "an assignment never settles the follow-up");
    await assert.rejects(() => store.assignFollowup({ followupId: "ghost", laneId: doing.id }), FactoryNotFoundError);
    await assert.rejects(() => store.assignFollowup({ followupId: followup.id, laneId: "ghost" }), FactoryNotFoundError);
    await store.closeLane({ laneId: doing.id });
    await assert.rejects(() => store.assignFollowup({ followupId: followup.id, laneId: doing.id }), FactoryConflictError);

    const reopened = new FactoryStore({ file, ...clock() });
    const state = await reopened.read();
    const read = state.followups.find((each) => each.id === followup.id)!;
    assert.equal(read.assignedTo, doing.id);
    assert.equal(read.assignedAt, assigned.assignedAt);
    assert.equal(read.status, "open");
    assert.ok(seen.includes("followup.assigned"));
  } finally {
    await cleanup();
  }
});

test("a stored draft that no longer makes sense is dropped, the rest are read back, and the caps hold on load", async () => {
  const draft = (over: Record<string, unknown>) => ({
    id: "d1",
    title: "Fix the login form",
    spec: "Make the login form accept a recovery code.",
    group: "checkout",
    status: "pending",
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    ...over,
  });
  const state = parseFactoryState(JSON.stringify({
    version: FACTORY_STATE_VERSION,
    revision: 2,
    lanes: [{
      id: "lane-1",
      title: "Led lane",
      prompt: "Work.",
      group: "default",
      repoDir: "/repos/hui",
      cwd: "/worktrees/hui",
      pipeline: defaultPipeline(),
      status: "paused",
      pausedAt: "2024-01-01T00:00:00.000Z",
      leaderSessionId: "session-7",
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
    }],
    decisions: [],
    artifacts: [],
    drafts: [
      draft({}),
      draft({ id: "d2", status: "claimed", claimedAt: "2024-01-02T00:00:00.000Z", pipeline: "default-sdlc", pool: "builders", sourceSessionId: "session-3" }),
      { id: "d3", title: "no status", spec: "x" },
      draft({ id: "d4", status: "weird" }),
      draft({ id: "d5", spec: "" }),
      { title: "no id", spec: "x", status: "pending" },
    ],
  }));
  assert.equal(state.lanes[0]!.leaderSessionId, "session-7", "the leader session is read back");
  assert.equal(state.lanes[0]!.pausedAt, "2024-01-01T00:00:00.000Z");
  assert.deepEqual(state.drafts.map((each) => [each.id, each.status]), [["d1", "pending"], ["d2", "claimed"]]);
  assert.equal(state.drafts[0]!.group, "checkout");
  assert.equal(state.drafts[1]!.pipeline, "default-sdlc");
  assert.equal(state.drafts[1]!.pool, "builders");
  assert.equal(state.drafts[1]!.sourceSessionId, "session-3");
  assert.equal(state.drafts[1]!.claimedAt, "2024-01-02T00:00:00.000Z");

  // A damaged leader session and a pause that cannot be named are dropped rather than kept as blanks.
  const blank = parseFactoryState(JSON.stringify({
    version: FACTORY_STATE_VERSION,
    revision: 1,
    lanes: [{
      id: "lane-2",
      title: "Damaged lane",
      prompt: "Work.",
      group: "default",
      repoDir: "/repos/hui",
      cwd: "/worktrees/hui",
      pipeline: defaultPipeline(),
      status: "running",
      leaderSessionId: "   ",
      pausedAt: "",
      createdAt: "2024-01-01T00:00:00.000Z",
      updatedAt: "2024-01-01T00:00:00.000Z",
    }],
  }));
  assert.equal(blank.lanes[0]!.leaderSessionId, undefined);
  assert.equal(blank.lanes[0]!.pausedAt, undefined);
  assert.deepEqual(blank.drafts, [], "a document with no draft list reads as none");

  // More pending drafts than the cap on disk: only the newest are kept.
  const many = parseFactoryState(JSON.stringify({
    version: FACTORY_STATE_VERSION,
    revision: 1,
    drafts: Array.from({ length: FACTORY_DRAFT_LIMIT + 4 }, (_, index) =>
      draft({ id: `d${index}`, title: `Draft ${index}`, updatedAt: `2024-01-01T00:${String(index).padStart(2, "0")}:00.000Z` })),
  }));
  assert.equal(many.drafts.length, FACTORY_DRAFT_LIMIT, "a loaded document honours the draft cap");
  assert.equal(many.drafts.at(-1)!.title, `Draft ${FACTORY_DRAFT_LIMIT + 3}`, "the newest drafts are the ones kept");
});

test("a stage's accepted memory_notes reach the memory sink once, and a manifest without notes calls nothing", async () => {
  const { file, cleanup } = await workspace();
  try {
    const handed: HandedNotes[] = [];
    const store = new FactoryStore({
      file,
      ...clock(),
      memory: (accepted) => {
        handed.push({ ...accepted, notes: [...accepted.notes] });
      },
    });
    const lane = await store.createLane(laneInput("Memory lane"));
    await store.completeStage({
      laneId: lane.id,
      stageId: "plan",
      outcome: "passed",
      summary: "plan done",
      manifest: {
        node: "plan",
        attempt: 1,
        status: "ok",
        summary: "planned the change",
        artifacts: [],
        memory_notes: ["The login test needs a fixture user.", "verify runs the browser suite first."],
      },
    });
    assert.deepEqual(handed, [{
      laneId: lane.id,
      stageId: "plan",
      repoDir: lane.repoDir,
      notes: ["The login test needs a fixture user.", "verify runs the browser suite first."],
    }]);

    // A manifest that carries no notes at all hands nothing, and leaves the one call it already had.
    await store.completeStage({
      laneId: lane.id,
      outcome: "passed",
      summary: "implemented",
      manifest: { node: "implement", attempt: 1, status: "ok", summary: "implemented the change", artifacts: [] },
    });
    assert.equal(handed.length, 1, "a stage with no memory_notes calls nothing");

    // A store built without a sink is still a working store: the notes simply go nowhere.
    const plain = new FactoryStore({ file, ...clock() });
    const other = await plain.createLane(laneInput("Sinkless lane"));
    await plain.completeStage({
      laneId: other.id,
      outcome: "passed",
      manifest: { node: "plan", attempt: 1, status: "ok", summary: "planned", artifacts: [], memory_notes: ["Nobody hears this."] },
    });
    assert.equal((await plain.read()).lanes[0]!.stageRuns[0]!.manifest?.memory_notes.length, 2, "the notes are still kept on the run");
    assert.equal(handed.length, 1, "a store with no sink hands nothing anywhere");
  } finally {
    await cleanup();
  }
});

test("a sink that throws cannot undo the committed stage or change the lane the store answers", async () => {
  const withSink = await workspace();
  const withoutSink = await workspace();
  try {
    let calls = 0;
    const store = new FactoryStore({
      file: withSink.file,
      ...clock(),
      memory: async () => {
        calls++;
        throw new Error("the memory file is unreadable");
      },
    });
    const control = new FactoryStore({ file: withoutSink.file, ...clock() });
    const manifest: NodeManifestInput = {
      node: "plan",
      attempt: 1,
      status: "ok",
      summary: "planned the change",
      artifacts: [],
      memory_notes: ["The login test needs a fixture user."],
    };

    const lane = await store.createLane(laneInput("Failing sink lane"));
    const other = await control.createLane(laneInput("Failing sink lane"));
    const settled = await store.completeStage({ laneId: lane.id, stageId: "plan", outcome: "passed", summary: "plan done", manifest });
    const expected = await control.completeStage({ laneId: other.id, stageId: "plan", outcome: "passed", summary: "plan done", manifest });
    assert.equal(calls, 1, "the sink was asked once");
    assert.deepEqual(settled, expected, "the answer is the lane the store commits, sink or no sink");

    const onDisk = (await store.read()).lanes[0]!;
    assert.equal(onDisk.status, "running");
    assert.equal(onDisk.currentStageId, "implement");
    assert.equal(onDisk.stageRuns[0]!.status, "passed", "the stage stayed finished on disk");
    assert.equal(onDisk.stageRuns[0]!.endedAt, settled.stageRuns[0]!.endedAt);
    assert.equal(onDisk.stageRuns[0]!.manifest?.summary, "planned the change", "the manifest is still on the committed run");
    assert.deepEqual(JSON.parse(await readFile(withSink.file, "utf8")).lanes[0].currentStageId, "implement");
  } finally {
    await withSink.cleanup();
    await withoutSink.cleanup();
  }
});

test("a completeStage that names no stage hands the sink the stage that finished, not the one that follows it", async () => {
  const { file, cleanup } = await workspace();
  try {
    const handed: HandedNotes[] = [];
    const store = new FactoryStore({
      file,
      ...clock(),
      memory: (accepted) => {
        handed.push({ ...accepted, notes: [...accepted.notes] });
      },
    });
    const lane = await store.createLane(laneInput("Multi-stage lane"));
    const advanced = await store.completeStage({
      laneId: lane.id,
      outcome: "passed",
      summary: "plan done",
      manifest: { node: "plan", attempt: 1, status: "ok", summary: "planned the change", artifacts: [], memory_notes: ["Plan notes."] },
    });
    assert.equal(advanced.currentStageId, "implement", "the transition advanced to the next stage");
    assert.deepEqual(handed.map((each) => each.stageId), ["plan"], "the sink heard the stage that finished");
  } finally {
    await cleanup();
  }
});

test("settleStage records the verdict and finishes the stage in one update, and hands the sink the stage that finished", async () => {
  const { file, cleanup } = await workspace();
  try {
    const handed: HandedNotes[] = [];
    const store = new FactoryStore({
      file,
      ...clock(),
      memory: (accepted) => {
        handed.push({ ...accepted, notes: [...accepted.notes] });
      },
    });
    const lane = await store.createLane(laneInput("Settled lane"));
    const updates: FactoryStoreUpdate[] = [];
    store.subscribe((update) => updates.push(update));
    const before = (await store.read()).revision;

    const settled = await store.settleStage({
      verdict: { laneId: lane.id, stageId: "plan", decision: "advance", reason: "The plan names the files." },
      completion: {
        laneId: lane.id,
        stageId: "plan",
        outcome: "passed",
        summary: "plan done",
        manifest: { node: "plan", attempt: 1, status: "ok", summary: "planned the change", artifacts: [], memory_notes: ["Plan notes."] },
      },
    });

    assert.equal(updates.length, 1, "the verdict and the completion are one store update, not two");
    assert.equal((await store.read()).revision, before + 1, "and one revision");
    assert.deepEqual(updates[0]!.events.map((event) => event.type), ["verdict.recorded", "stage.finished", "stage.started"]);
    assert.equal(settled.verdict.decision, "advance");
    assert.equal(settled.verdict.stageId, "plan");
    assert.equal(settled.lane.currentStageId, "implement", "the stage finished and the lane moved on");
    assert.deepEqual(settled.lane.verdicts.map((verdict) => [verdict.stageId, verdict.decision]), [["plan", "advance"]]);
    assert.deepEqual(handed, [{ laneId: lane.id, stageId: "plan", repoDir: lane.repoDir, notes: ["Plan notes."] }]);

    const reloaded = await new FactoryStore({ file, ...clock() }).read();
    assert.deepEqual(reloaded.lanes[0]!.verdicts.map((verdict) => verdict.decision), ["advance"], "the verdict is on disk");
    assert.equal(reloaded.lanes[0]!.stageRuns[0]!.status, "passed");
    assert.equal(reloaded.lanes[0]!.currentStageId, "implement");
  } finally {
    await cleanup();
  }
});

test("a loop-back's failed attempt memory_notes reach the repository memory file", async () => {
  const { dir, file, cleanup } = await workspace();
  try {
    const memoryDir = join(dir, "memory");
    const store = new FactoryStore({
      file,
      ...clock(),
      // The real memory writer, so the note is proved in the repository's memory file rather than in a fake sink.
      memory: async (accepted) => {
        await appendMemoryNotes({ dir: memoryDir, repo: accepted.repoDir, notes: accepted.notes });
      },
    });
    const lane = await store.createLane(laneInput("Looped memory lane"));
    await store.completeStage({ laneId: lane.id, stageId: "plan", outcome: "passed", summary: "plan done" });
    await store.completeStage({ laneId: lane.id, stageId: "implement", outcome: "passed", summary: "implemented" });

    const looped = await store.loopWithVerdict({
      loop: { laneId: lane.id, targetStageId: "implement", reason: "verify failed" },
      verdict: { laneId: lane.id, stageId: "verify", decision: "loop_back", reason: "verify failed" },
      memoryNotes: ["The login test needs a fixture user."],
    });
    assert.equal(looped.verdict?.decision, "loop_back");
    assert.equal(looped.lane.currentStageId, "implement", "the arc moved the lane back to the target stage");
    const remembered = await readProjectMemory({ dir: memoryDir, repo: lane.repoDir });
    assert.match(remembered.text, /- \[[0-9a-f]{8}\] The login test needs a fixture user\./u, "the failed attempt's note is in the repository memory file");

    // Consume the rest of the arc's budget with no notes: a loop-back that carries none writes nothing.
    for (let spent = 1; spent < 3; spent += 1) {
      await store.completeStage({ laneId: lane.id, stageId: "implement", outcome: "passed" });
      await store.loopWithVerdict({
        loop: { laneId: lane.id, targetStageId: "implement", reason: "verify failed again" },
        verdict: { laneId: lane.id, stageId: "verify", decision: "loop_back", reason: "verify failed again" },
      });
    }
    assert.equal((await readProjectMemory({ dir: memoryDir, repo: lane.repoDir })).text, remembered.text, "a loop-back with no notes writes nothing");

    // An arc the budget refuses is never taken, so its notes are not remembered either.
    await store.completeStage({ laneId: lane.id, stageId: "implement", outcome: "passed" });
    const exhausted = await store.loopWithVerdict({
      loop: { laneId: lane.id, targetStageId: "implement", reason: "verify failed a third time" },
      verdict: { laneId: lane.id, stageId: "verify", decision: "loop_back", reason: "verify failed a third time" },
      memoryNotes: ["An arc nobody took keeps no note."],
    });
    assert.equal(exhausted.verdict, undefined, "no verdict is recorded for an arc the budget refused");
    assert.equal(exhausted.lane.status, "waiting_decision", "the escalation card moved the lane instead");
    assert.equal((await readProjectMemory({ dir: memoryDir, repo: lane.repoDir })).text, remembered.text, "a refused arc remembers nothing");
  } finally {
    await cleanup();
  }
});

test("a paused lane refuses settleStage and loopWithVerdict with neither the verdict nor the transition recorded", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const lane = await store.createLane(laneInput("Paused lane"));
    await store.completeStage({ laneId: lane.id, stageId: "plan", outcome: "passed", summary: "plan done" });
    await store.completeStage({ laneId: lane.id, stageId: "implement", outcome: "passed", summary: "implemented" });
    await store.pauseLane({ laneId: lane.id });
    const updates: FactoryStoreUpdate[] = [];
    store.subscribe((update) => updates.push(update));
    const before = await store.read();
    assert.equal(before.lanes[0]!.currentStageId, "verify");

    await assert.rejects(
      () => store.settleStage({
        verdict: { laneId: lane.id, stageId: "verify", decision: "advance", reason: "The verify run passed." },
        completion: { laneId: lane.id, stageId: "verify", outcome: "passed", summary: "verify done" },
      }),
      FactoryConflictError,
    );
    await assert.rejects(
      () => store.loopWithVerdict({
        loop: { laneId: lane.id, targetStageId: "implement", reason: "verify failed" },
        verdict: { laneId: lane.id, stageId: "verify", decision: "loop_back", reason: "verify failed" },
      }),
      FactoryConflictError,
    );

    const after = await store.read();
    assert.equal(updates.length, 0, "no subscriber heard of a transition that was refused");
    assert.equal(after.revision, before.revision);
    assert.deepEqual(after.lanes[0]!.verdicts, [], "neither refusal left a verdict behind");
    assert.equal(after.lanes[0]!.currentStageId, "verify", "and the stage in hand is still the one it was");
    assert.equal(after.lanes[0]!.stageRuns.find((run) => run.stageId === "verify")!.status, "running");
    assert.deepEqual(after.lanes[0]!.loopCounts, {}, "no loop arc was counted");
  } finally {
    await cleanup();
  }
});

test("loopWithVerdict counts one arc beside its verdict in one update, and a spent budget records no verdict", async () => {
  const { file, cleanup } = await workspace();
  try {
    const store = new FactoryStore({ file, ...clock() });
    const lane = await store.createLane(laneInput("Looped lane"));
    await store.completeStage({ laneId: lane.id, stageId: "plan", outcome: "passed", summary: "plan done" });
    await store.completeStage({ laneId: lane.id, stageId: "implement", outcome: "passed", summary: "implemented" });
    const updates: FactoryStoreUpdate[] = [];
    store.subscribe((update) => updates.push(update));

    const looped = await store.loopWithVerdict({
      loop: { laneId: lane.id, targetStageId: "implement", reason: "verify failed" },
      verdict: { laneId: lane.id, stageId: "verify", decision: "loop_back", reason: "verify failed" },
    });
    assert.equal(updates.length, 1, "the arc and its verdict are one store update");
    assert.deepEqual(updates[0]!.events.map((event) => event.type), ["lane.looped", "stage.started", "verdict.recorded"]);
    assert.equal(looped.verdict?.decision, "loop_back");
    assert.equal(looped.lane.currentStageId, "implement");
    assert.deepEqual(looped.lane.loopCounts, { "verify->implement": 1 });
    assert.deepEqual(looped.lane.verdicts.map((verdict) => [verdict.stageId, verdict.decision]), [["verify", "loop_back"]]);

    // Spend the rest of the verify arc's budget, then ask once more: `loopTo` raises its card instead of counting the
    // arc, so no verdict is recorded for an arc that was never taken.
    for (let spent = 1; spent < 3; spent += 1) {
      await store.completeStage({ laneId: lane.id, stageId: "implement", outcome: "passed" });
      await store.loopWithVerdict({
        loop: { laneId: lane.id, targetStageId: "implement", reason: "verify failed again" },
        verdict: { laneId: lane.id, stageId: "verify", decision: "loop_back", reason: "verify failed again" },
      });
    }
    await store.completeStage({ laneId: lane.id, stageId: "implement", outcome: "passed" });
    const exhausted = await store.loopWithVerdict({
      loop: { laneId: lane.id, targetStageId: "implement", reason: "verify failed a third time" },
      verdict: { laneId: lane.id, stageId: "verify", decision: "loop_back", reason: "verify failed a third time" },
    });
    assert.equal(exhausted.verdict, undefined, "no verdict is recorded for an arc the budget refused");
    assert.equal(exhausted.lane.status, "waiting_decision", "the escalation card moved the lane instead");
    assert.deepEqual(exhausted.lane.loopCounts, { "verify->implement": 3 }, "the refused arc counted nothing");
    assert.deepEqual(exhausted.lane.verdicts.map((verdict) => verdict.decision), ["loop_back", "loop_back", "loop_back"]);
    assert.equal((await store.read()).decisions.length, 1, "the budget spent raised one escalation card");
  } finally {
    await cleanup();
  }
});
