import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

// The registry path is read once, at import time, so the throwaway home has to
// exist before the module loads.
const configHome = await mkdtemp(join(tmpdir(), "hui-sessions-"));
process.env["XDG_CONFIG_HOME"] = configHome;

const {
  createSessionGroup,
  deleteSessionGroup,
  groupSessions,
  isBackgroundSession,
  readRegistry,
  readSessionGroups,
  reorderSessionGroups,
  sessionRegistryWrites,
  SessionRegistryError,
  settleRegistryWrites,
  updateRegistry,
  updateSessionGroup,
  upsert,
  writeRegistry,
} =
  await import("./sessions.ts");
type SessionRecord = import("./sessions.ts").SessionRecord;
type SessionGoal = import("../api/sessions.ts").SessionGoal;

function record(id: string, patch: Partial<SessionRecord> = {}): SessionRecord {
  const now = new Date(2026, 0, 1).toISOString();
  return { id, title: id, group: "", cwd: "/tmp", tool: "pi", createdAt: now, updatedAt: now, ...patch };
}

const { recordGoalAttempt } = await import("./goals.ts");

test("background sessions are subagent children, bot chats and Factory lane leaders", () => {
  assert.equal(isBackgroundSession(undefined), false);
  assert.equal(isBackgroundSession(record("chat")), false, "an ordinary chat is interactive");
  assert.equal(isBackgroundSession(record("child", { parentId: "parent" })), true, "a subagent child");
  assert.equal(isBackgroundSession(record("bot", { bot: "bot-1" })), true, "a bot's chat");
  assert.equal(isBackgroundSession(record("leader", { factoryLane: "lane-1" })), true, "a Factory lane leader");
  assert.equal(isBackgroundSession(record("all", { parentId: "parent", bot: "bot-1", factoryLane: "lane-1" })), true);
});

test("pinned sessions sort above more recent ones in their group", () => {
  const groups = groupSessions([
    record("old-pinned", { pinned: true, updatedAt: "2026-01-01T00:00:00.000Z" }),
    record("new", { updatedAt: "2026-06-01T00:00:00.000Z" }),
    record("middle", { updatedAt: "2026-03-01T00:00:00.000Z" }),
  ]);
  assert.deepEqual(
    groups[0]?.sessions.map((session) => session.id),
    ["old-pinned", "new", "middle"],
  );
});

test("a record round-trips runtime and OpenClaw-style organizer metadata", async () => {
  await writeRegistry([
    record("kept", {
      model: "opencode/gpt-5",
      thinking: "high",
      runStartedAt: "2026-09-24T12:00:00.000Z",
      runPrompt: "Finish the recovery feature",
      pinned: true,
      archived: true,
      unread: true,
      icon: "🚀",
    }),
    record("plain"),
  ]);
  const stored = await readRegistry();
  const kept = stored.find((session) => session.id === "kept");
  assert.equal(kept?.model, "opencode/gpt-5");
  assert.equal(kept?.thinking, "high");
  assert.equal(kept?.runStartedAt, "2026-09-24T12:00:00.000Z");
  assert.equal(kept?.runPrompt, "Finish the recovery feature");
  assert.equal(kept?.pinned, true);
  assert.equal(kept?.archived, true);
  assert.equal(kept?.unread, true);
  assert.equal(kept?.icon, "🚀");
  // An absent flag must stay absent rather than becoming false on every write.
  const plain = stored.find((session) => session.id === "plain");
  assert.equal(plain?.pinned, undefined);
  assert.equal(plain?.archived, undefined);
  assert.equal(plain?.unread, undefined);
  assert.equal(plain?.icon, undefined);
});

test("a subagent record round-trips lineage and lifecycle without a registry migration", async () => {
  await writeRegistry([
    record("parent"),
    record("child", {
      parentId: "parent",
      subagent: {
        taskId: "task-1",
        task: "Inspect the tests",
        label: "Inspector",
        status: "completed",
        startedAt: "2026-09-24T10:00:00.000Z",
        updatedAt: "2026-09-24T10:00:00.000Z",
        endedAt: "2026-09-24T10:00:00.000Z",
        summary: "All clear",
      },
    }),
  ]);
  const child = (await readRegistry()).find((session) => session.id === "child");
  assert.equal(child?.parentId, "parent");
  assert.equal(child?.subagent?.status, "completed");
  assert.equal(child?.subagent?.summary, "All clear");
});

test("a bot's chat record keeps its bot without a registry migration; a blank one is an ordinary session", async () => {
  await writeRegistry([
    record("chat", { tool: "durable", bot: "bot-1", piSessionFile: "durable:4" }),
    record("plain", { bot: "  " } as Partial<SessionRecord>),
  ]);
  const [chat, plain] = await readRegistry();
  assert.equal(chat?.bot, "bot-1");
  assert.equal(chat?.piSessionFile, "durable:4");
  assert.equal(plain && "bot" in plain, false);
  assert.equal(JSON.parse(await readFile(join(configHome, "hui", "sessions.json"), "utf8")).version, 2, "same registry version");
});

test("a session's creator bot round-trips without a registry migration; a blank one is an ordinary session", async () => {
  await writeRegistry([
    record("made", { lead: true, createdByBot: "captain-1" }),
    record("plain"),
    record("blank", { createdByBot: "  " } as Partial<SessionRecord>),
  ]);
  const [made, plain, blank] = await readRegistry();
  assert.equal(made?.createdByBot, "captain-1");
  assert.equal(made?.lead, true, "the lead mark and its creator are separate fields");
  assert.equal(made?.bot, undefined, "a session a bot started is not that bot's own chat");
  assert.equal(plain && "createdByBot" in plain, false, "a record without the field still parses");
  assert.equal(blank && "createdByBot" in blank, false, "a whitespace value is dropped");
  assert.equal(JSON.parse(await readFile(join(configHome, "hui", "sessions.json"), "utf8")).version, 2, "same registry version");

  // A registry mutation reparses every record, so a field left out of toRecord would be erased here.
  await updateRegistry((sessions) => sessions.map((session) => session.id === "made" ? { ...session, pinned: true } : session));
  const kept = (await readRegistry()).find((session) => session.id === "made");
  assert.equal(kept?.createdByBot, "captain-1", "a write keeps the creator bot");
  assert.equal(kept?.pinned, true);
});

test("version one registries migrate their session groups without losing rows", async () => {
  const registryFile = join(configHome, "hui", "sessions.json");
  await writeFile(registryFile, JSON.stringify({
    version: 1,
    sessions: [record("legacy", { group: "Legacy group" })],
  }), "utf8");

  assert.equal((await readRegistry())[0]?.id, "legacy");
  assert.deepEqual(await readSessionGroups(), [{ label: "Legacy group" }]);
});

test("upsert keeps unrelated fields when patching one", () => {
  const existing = [record("s", { model: "opencode/gpt-5", pinned: true })];
  const merged = upsert(existing, [{ ...record("s"), title: "renamed" }]);
  assert.equal(merged[0]?.title, "renamed");
  assert.equal(merged[0]?.model, "opencode/gpt-5");
  assert.equal(merged[0]?.pinned, true);
});

test("concurrent registry mutations are ordered and preserve each other's fields", async () => {
  await writeRegistry([record("ordered")]);

  await Promise.all([
    updateRegistry((sessions) =>
      sessions.map((session) =>
        session.id === "ordered" ? { ...session, title: "renamed" } : session,
      ),
    ),
    updateRegistry((sessions) =>
      sessions.map((session) =>
        session.id === "ordered" ? { ...session, pinned: true } : session,
      ),
    ),
  ]);

  const stored = (await readRegistry()).find((session) => session.id === "ordered");
  assert.equal(stored?.title, "renamed");
  assert.equal(stored?.pinned, true);
});

test("a settle waits for a registry write that joins the queue while it waits", async () => {
  await writeRegistry([record("settle-first")]);
  const first = updateRegistry((sessions) => [...sessions, record("settle-second")]);
  // The settle reads the queue's depth and suspends on it here. The write below
  // joins while it is waiting, which is the case the settle's loop covers.
  const settled = settleRegistryWrites();
  const second = updateRegistry((sessions) => [...sessions, record("settle-third")]);
  await settled;
  assert.deepEqual(
    (await readRegistry()).map((session) => session.id),
    ["settle-first", "settle-second", "settle-third"],
    "the settle resolves only once the write it never saw enqueue is on disk",
  );
  await Promise.all([first, second]);
});

test("group lifecycle preserves empty groups, defaults and member sessions atomically", async () => {
  await writeRegistry([
    record("one", { group: "Research" }),
    record("two", { group: "Research" }),
  ]);

  await createSessionGroup("Empty");
  await updateSessionGroup("Research", { label: "Projects", cwd: "/tmp" });

  assert.deepEqual(await readSessionGroups(), [
    { label: "Projects", cwd: "/tmp" },
    { label: "Empty" },
  ]);
  assert.deepEqual((await readRegistry()).map((session) => session.group), ["Projects", "Projects"]);

  await deleteSessionGroup("Projects");
  assert.deepEqual((await readRegistry()).map((session) => session.group), ["", ""]);
  assert.deepEqual(await readSessionGroups(), [{ label: "Empty" }]);
});

test("group order persists, keeps ungrouped last and rejects stale lists", async () => {
  await writeRegistry([record("loose"), record("b", { group: "Beta" })]);
  await createSessionGroup("Alpha");
  await createSessionGroup("Gamma");
  assert.deepEqual((await readSessionGroups()).map((group) => group.label), ["Beta", "Alpha", "Gamma"]);

  await reorderSessionGroups(["Gamma", "Beta", "Alpha"]);
  assert.deepEqual((await readSessionGroups()).map((group) => group.label), ["Gamma", "Beta", "Alpha"]);
  const grouped = groupSessions(await readRegistry(), await readSessionGroups());
  assert.deepEqual(grouped.map((group) => group.label), ["Gamma", "Beta", "Alpha", "ungrouped"]);

  // Rename keeps the position rather than re-sorting by label.
  await updateSessionGroup("Beta", { label: "Aardvark" });
  assert.deepEqual((await readSessionGroups()).map((group) => group.label), ["Gamma", "Aardvark", "Alpha"]);

  for (const stale of [["Gamma", "Alpha"], ["Gamma", "Aardvark", "Alpha", "Ghost"], ["Gamma", "Gamma", "Alpha"]]) {
    await assert.rejects(() => reorderSessionGroups(stale), /group list changed/);
  }
  assert.deepEqual((await readSessionGroups()).map((group) => group.label), ["Gamma", "Aardvark", "Alpha"]);
});

test("group names are unique and unknown groups cannot be mutated", async () => {
  await writeRegistry([]);
  await createSessionGroup("One");
  await assert.rejects(() => createSessionGroup("One"), /already exists/);
  await assert.rejects(() => updateSessionGroup("Missing", { label: "Other" }), /Unknown group/);
  await assert.rejects(() => deleteSessionGroup("Missing"), /Unknown group/);
});

test("a corrupt registry is reported and never replaced with an empty snapshot", async () => {
  const registryFile = join(configHome, "hui", "sessions.json");
  const corrupt = "{ this is not json\n";
  await writeFile(registryFile, corrupt, "utf8");

  await assert.rejects(() => readRegistry(), SessionRegistryError);
  await assert.rejects(
    () => updateRegistry((sessions) => upsert(sessions, [record("must-not-appear")])),
    SessionRegistryError,
  );
  assert.equal(await readFile(registryFile, "utf8"), corrupt);

  // Leave the shared test registry healthy for any later test in this process.
  await writeRegistry([]);
});

for (const completionDelivery of ["pending", "delivered"] as const) {
  test(`subagent completion ${completionDelivery} survives registry round trip`, async () => {
    await writeRegistry([record("durable", { parentId: "parent", subagent: {
      taskId: "stable-id", task: "Review", status: "completed", startedAt: "2026-09-25T10:00:00Z",
      updatedAt: "2026-09-25T10:00:00Z", summary: "Done", completionDelivery,
    } })]);
    assert.equal((await readRegistry())[0]?.subagent?.completionDelivery, completionDelivery);
  });
}


test("group checkout defaults survive read, rename and reorder and can be cleared", async () => {
  await writeRegistry([]);
  await createSessionGroup("Legacy");
  await createSessionGroup("Project");
  assert.deepEqual((await readSessionGroups())[0], { label: "Legacy" });
  await updateSessionGroup("Project", { cwd: "/tmp", workspaceMode: "worktree", baseRef: "release/1.0" });
  await updateSessionGroup("Project", { label: "Renamed" });
  await reorderSessionGroups(["Renamed", "Legacy"]);
  assert.deepEqual((await readSessionGroups())[0], { label: "Renamed", cwd: "/tmp", workspaceMode: "worktree", baseRef: "release/1.0" });
  assert.equal(groupSessions([], await readSessionGroups())[0]?.baseRef, "release/1.0");
  await updateSessionGroup("Renamed", { workspaceMode: "branch" });
  assert.equal((await readSessionGroups())[0]?.baseRef, "release/1.0");
  await updateSessionGroup("Renamed", { workspaceMode: "", baseRef: "" });
  assert.deepEqual((await readSessionGroups())[0], { label: "Renamed", cwd: "/tmp" });
  await updateSessionGroup("Renamed", { worker: "w1", cwd: "/srv/checkout" });
  assert.deepEqual((await readSessionGroups())[0], { label: "Renamed", cwd: "/srv/checkout", worker: "w1" });
  await updateSessionGroup("Renamed", { worker: "" });
  assert.deepEqual((await readSessionGroups())[0], { label: "Renamed", cwd: "/srv/checkout" });
});

test("a group is created with its New session defaults in one registry write", async () => {
  await writeRegistry([]);
  const writes = sessionRegistryWrites();
  const created = await createSessionGroup("Remote", {
    cwd: "/srv/checkout", worker: "w1", workspaceMode: "worktree", baseRef: "release/1.0",
  });
  assert.equal(sessionRegistryWrites() - writes, 1, "the group and its defaults land in one write");
  assert.deepEqual(created, {
    label: "Remote", cwd: "/srv/checkout", workspaceMode: "worktree", baseRef: "release/1.0", worker: "w1",
  });
  assert.deepEqual(await readSessionGroups(), [created]);
  const stored = JSON.parse(await readFile(join(configHome, "hui", "sessions.json"), "utf8"));
  assert.deepEqual(stored.groups, [created], "the registry file holds every default");
  assert.equal(stored.version, 2);
});

test("empty New session defaults are created unset", async () => {
  await writeRegistry([]);
  await createSessionGroup("Plain", { cwd: "", worker: "", workspaceMode: "", baseRef: "" });
  assert.deepEqual(await readSessionGroups(), [{ label: "Plain" }]);
});

test("group Factory defaults round-trip through the registry and a malformed one invalidates the group", async () => {
  const registryFile = join(configHome, "hui", "sessions.json");
  await writeFile(registryFile, JSON.stringify({
    version: 2,
    sessions: [],
    groups: [
      { label: "Valid", factory: { cwd: "  /tmp  ", pipeline: " default-sdlc ", pool: "heavy-builds", worktree: false } },
      { label: "Empty map", factory: {} },
    ],
  }), "utf8");
  assert.deepEqual(await readSessionGroups(), [
    { label: "Valid", factory: { cwd: "/tmp", pipeline: "default-sdlc", pool: "heavy-builds", worktree: false } },
    { label: "Empty map" },
  ]);

  for (const factory of ["nope", [], { cwd: 7 }, { pipeline: false }, { pool: [] }, { worktree: "yes" }]) {
    await writeFile(registryFile, JSON.stringify({
      version: 2, sessions: [], groups: [{ label: "Bad", factory }],
    }), "utf8");
    await assert.rejects(() => readSessionGroups(), SessionRegistryError, JSON.stringify(factory));
  }
  await writeRegistry([]);
});

test("an investigation marker round-trips, and one that cannot be meant is dropped", async () => {
  await writeRegistry([
    record("explained", {
      investigation: {
        target: { kind: "session", id: "source" },
        range: { from: "2026-05-01", to: "2026-05-31", timeZone: "Europe/Madrid" },
      },
    }),
    record("explained-pr", {
      investigation: {
        target: { kind: "pullRequest", repository: "acme/web", number: 12 },
        range: { from: "2026-05-01", to: "2026-05-31", timeZone: "UTC" },
      },
    }),
  ]);
  const stored = await readRegistry();
  assert.deepEqual(stored.find((session) => session.id === "explained")?.investigation, {
    target: { kind: "session", id: "source" },
    range: { from: "2026-05-01", to: "2026-05-31", timeZone: "Europe/Madrid" },
  }, "the marker survives the write every runtime update performs");
  assert.deepEqual(stored.find((session) => session.id === "explained-pr")?.investigation?.target, { kind: "pullRequest", repository: "acme/web", number: 12 });

  // A hand-edited registry cannot make the page claim a target it cannot name.
  const path = join(configHome, "hui", "sessions.json");
  const document = JSON.parse(await readFile(path, "utf8"));
  const broken = document.sessions.find((session: { id: string }) => session.id === "explained");
  broken.investigation = { target: { kind: "session", id: "" }, range: { from: "x", to: "y", timeZone: "" } };
  await writeFile(path, JSON.stringify(document));
  const reread = await readRegistry();
  assert.equal(reread.find((session) => session.id === "explained")?.investigation, undefined);
});

const goalAt = "2026-10-28T10:00:00.000Z";
const metric = { label: "decode tokens per second", unit: "tok/s", direction: "higher" } as const;

test("a goal's metric and append-only attempts round-trip without a registry migration", async () => {
  const goal: SessionGoal = {
    objective: "raise decode throughput",
    status: "active",
    createdAt: goalAt,
    updatedAt: "2026-10-28T11:00:00.000Z",
    continuations: 2,
    metric,
    attempts: [
      { n: 1, hypothesis: "the state as found", value: 1_000, decision: "baseline", at: goalAt, commit: "a1b2c3d" },
      { n: 2, hypothesis: "wider batch", value: 1_100, decision: "kept", at: "2026-10-28T11:00:00.000Z", note: "held for three runs" },
      { n: 3, hypothesis: "four streams, still measuring", decision: "running", at: "2026-10-28T11:05:00.000Z" },
    ],
  };
  await writeRegistry([record("attempts", { goal })]);
  const stored = (await readRegistry()).find((session) => session.id === "attempts");
  assert.deepEqual(stored?.goal, goal, "the write every runtime update performs keeps the metric and every attempt");
  assert.equal(JSON.parse(await readFile(join(configHome, "hui", "sessions.json"), "utf8")).version, 2, "same registry version");
});

test("a goal whose stored baseline did not survive reads back unmeasured, and takes a fresh baseline", async () => {
  await writeRegistry([record("broken-baseline")]);
  const path = join(configHome, "hui", "sessions.json");
  const document = JSON.parse(await readFile(path, "utf8"));
  document.sessions[0].goal = {
    objective: "raise decode throughput", status: "active", createdAt: goalAt, updatedAt: goalAt, continuations: 0, metric,
    attempts: [
      // A baseline whose value did not survive: a run that measured nothing cannot define what the goal measures.
      { n: 1, hypothesis: "the state as found", value: "fast", decision: "baseline", at: goalAt },
      { n: 2, hypothesis: "wider batch", value: 1_100, decision: "kept", at: goalAt },
    ],
  };
  await writeFile(path, JSON.stringify(document), "utf8");

  const stored = (await readRegistry()).find((session) => session.id === "broken-baseline");
  assert.equal(stored?.goal?.objective, "raise decode throughput", "the goal itself survives a baseline that did not");
  assert.equal(stored?.goal?.metric, undefined, "a metric no run ever settled is dropped with its attempts");
  assert.equal(stored?.goal?.attempts, undefined);

  // Keeping that pair would refuse every later call: a second baseline and every settled attempt before one are refused,
  // so the goal could never be measured again. Without it the log takes a fresh baseline as run 1.
  const state = { record: stored as SessionRecord };
  const updater = async (mutate: (records: readonly SessionRecord[]) => readonly SessionRecord[]) => {
    state.record = mutate([state.record])[0] ?? state.record;
    return [state.record];
  };
  const recorded = await recordGoalAttempt("broken-baseline",
    { decision: "baseline", hypothesis: "measure it again", value: 1_000, metric }, new Date(goalAt), updater);
  assert.equal(recorded.status, "recorded");
  assert.deepEqual(recorded.attempt, { n: 1, hypothesis: "measure it again", decision: "baseline", value: 1_000, at: goalAt });
  assert.deepEqual(state.record.goal?.metric, metric);
});

test("a malformed attempt is dropped on its own, and a malformed metric takes only the attempts", async () => {
  await writeRegistry([record("edited"), record("no-metric")]);
  const path = join(configHome, "hui", "sessions.json");
  const document = JSON.parse(await readFile(path, "utf8"));
  const base = { objective: "raise decode throughput", status: "active", createdAt: goalAt, updatedAt: goalAt, continuations: 0 };
  const edited = document.sessions.find((session: { id: string }) => session.id === "edited");
  edited.goal = {
    ...base,
    metric,
    attempts: [
      { n: 1, hypothesis: "the state as found", value: 1_000, decision: "baseline", at: goalAt },
      { n: 2, decision: "kept", at: goalAt },
      { n: 0, hypothesis: "run numbers start at one", value: 2, decision: "kept", at: goalAt },
      { n: 3, hypothesis: "unknown decision", value: 3, decision: "improved", at: goalAt },
      { n: 3, hypothesis: "wider batch", value: 1_100, decision: "kept", at: goalAt },
    ],
  };
  document.sessions.find((session: { id: string }) => session.id === "no-metric").goal = {
    ...base, metric: { label: "", direction: "higher" }, attempts: [{ n: 1, hypothesis: "x", value: 1, decision: "baseline", at: goalAt }],
  };
  await writeFile(path, JSON.stringify(document), "utf8");

  const stored = await readRegistry();
  assert.deepEqual(stored.find((session) => session.id === "edited")?.goal?.attempts?.map((attempt) => attempt.n), [1, 3],
    "the malformed attempts are gone and the goal keeps the rest");
  assert.deepEqual(stored.find((session) => session.id === "edited")?.goal?.metric, metric);
  const noMetric = stored.find((session) => session.id === "no-metric")?.goal;
  assert.equal(noMetric?.objective, "raise decode throughput", "the goal itself survives a broken metric");
  assert.equal(noMetric?.metric, undefined);
  assert.equal(noMetric?.attempts, undefined, "an attempt without a metric measures nothing, so both are dropped");
});

test("a hand-edited file with 200 attempts reads back capped at 50 with the baseline kept", async () => {
  await writeRegistry([record("many")]);
  const path = join(configHome, "hui", "sessions.json");
  const document = JSON.parse(await readFile(path, "utf8"));
  document.sessions[0].goal = {
    objective: "raise decode throughput", status: "active", createdAt: goalAt, updatedAt: goalAt, continuations: 0, metric,
    attempts: Array.from({ length: 200 }, (_, index) => ({
      n: index + 1, hypothesis: `attempt ${index + 1}`, value: index + 1,
      decision: index === 0 ? "baseline" : "kept", at: goalAt,
    })),
  };
  await writeFile(path, JSON.stringify(document), "utf8");

  const attempts = (await readRegistry()).find((session) => session.id === "many")?.goal?.attempts ?? [];
  assert.equal(attempts.length, 50);
  assert.deepEqual(attempts[0], { n: 1, hypothesis: "attempt 1", value: 1, decision: "baseline", at: goalAt });
  assert.deepEqual(attempts.map((attempt) => attempt.n), [1, ...Array.from({ length: 49 }, (_, index) => index + 152)]);
  assert.equal(attempts.at(-1)?.n, 200, "the newest attempt is kept under its own run number");
});
