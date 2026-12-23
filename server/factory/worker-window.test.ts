/**
 * The Factory worker window end to end: a child runtime is ready while its registry save from starting to running is
 * still in flight. Answering the leader's card in that window must wait for the one worker and carry the operator's
 * words, never send a fresh delegate brief that starts a second worker in the same attempt.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";

import { SubagentService } from "../agent-tools/subagents.ts";
import { normalizeSettings } from "../hui-settings.ts";
import { LiveSessions } from "../sessions/live-sessions.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import type { AgentRuntime, RuntimeEvent, RuntimeModel, RuntimeSession, TranscriptEntry } from "../runtimes/types.ts";
import type { runPiUtilityPrompt } from "../runtimes/pi.ts";
import { createFactoryEngine, type FactorySessionPort } from "./engine.ts";
import { FactoryGuardStore } from "./guard-store.ts";
import { FactoryGuard } from "./settle-guard.ts";
import { FactoryStore } from "./store.ts";
import { sessionAtWork } from "./work-state.ts";

const root = await mkdtemp(join(tmpdir(), "hui-factory-worker-window-"));
afterAll(() => rm(root, { recursive: true, force: true }));

const timestamp = "2026-09-24T10:00:00.000Z";

class IdleRuntimeSession implements RuntimeSession {
  readonly sessionId: string;
  readonly sessionFile = undefined;
  readonly prompts: string[] = [];
  #streaming = false;
  #listeners = new Set<(event: RuntimeEvent) => void>();
  #history: TranscriptEntry[] = [];

  constructor(readonly huiId: string) {
    this.sessionId = `pi-${huiId}`;
  }

  get isStreaming(): boolean { return this.#streaming; }

  async prompt(value: string): Promise<void> {
    this.prompts.push(value);
    this.#history.push({ kind: "message", role: "user", text: value });
    this.#streaming = true;
    queueMicrotask(() => this.finish("Done"));
  }

  async followUp(value: string): Promise<void> { await this.prompt(value); }
  async steer(): Promise<void> {}
  async abort(): Promise<void> {
    this.#streaming = false;
    this.emit({ type: "settled" });
  }
  async listModels(): Promise<readonly RuntimeModel[]> { return []; }
  currentModel(): RuntimeModel | undefined { return undefined; }
  currentUsage() { return undefined; }
  onExit(): () => void { return () => {}; }
  subscribe(listener: (event: RuntimeEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  transcript(): TranscriptEntry[] { return this.#history.map((entry) => ({ ...entry })); }
  dispose(): void { this.#streaming = false; }
  private finish(reply: string): void {
    this.#history.push({ kind: "message", role: "assistant", text: reply });
    this.emit({ type: "text", delta: reply });
    this.#streaming = false;
    this.emit({ type: "settled" });
  }
  private emit(event: RuntimeEvent): void {
    for (const listener of this.#listeners) listener(event);
  }
}

test("a registry save held between ready and prompted lets the answer reach the leader without a second worker", async (t) => {
  const dir = join(root, "case");
  const repoDir = join(dir, "repo");
  const factoryDir = join(dir, "factory");
  await mkdir(repoDir, { recursive: true });
  await mkdir(factoryDir, { recursive: true });

  let records: SessionRecord[] = [];
  const runtime: AgentRuntime = {
    id: "pi",
    start: async (options) => new IdleRuntimeSession(options.huiSessionId ?? "unknown"),
  };
  let releaseUpdater: (() => void) | undefined;
  let markRunningSeen!: () => void;
  const seenMarkRunning = new Promise<void>((resolve) => { markRunningSeen = resolve; });
  let holdMarkRunning = true;
  const update = async (mutate: (current: readonly SessionRecord[]) => readonly SessionRecord[]): Promise<SessionRecord[]> => {
    const next = [...mutate(records)];
    const before = records;
    if (holdMarkRunning) {
      const started = next.find((record) => record.parentId === "leader-1" && record.subagent?.status === "running"
        && before.find((old) => old.id === record.id)?.subagent?.status === "starting");
      if (started) {
        holdMarkRunning = false;
        const gate = new Promise<void>((resolve) => { releaseUpdater = resolve; });
        markRunningSeen();
        await gate;
      }
    }
    records = next;
    return records;
  };
  const manager = new LiveSessions(runtime, update, async () => normalizeSettings({ labs: { factory: true } }));
  const service = new SubagentService(manager, async () => records, update, () => new Date(timestamp), () => `${Math.random().toString(36).slice(2)}`);
  const store = new FactoryStore({ file: join(factoryDir, "factory.json"), now: () => new Date(timestamp) });
  const guardStore = new FactoryGuardStore({ file: join(factoryDir, "guard.json"), now: () => new Date(timestamp) });
  const settings = normalizeSettings({ labs: { factory: true } });
  const leaderPrompts: string[] = [];
  let delegateAgain = false;
  let leaderId = "leader-1";
  const deliver = async (sessionId: string, text: string): Promise<"sent" | "queued"> => {
    if (sessionId === leaderId) {
      leaderPrompts.push(text);
      if (delegateAgain && text.includes("# Lane Leader: delegate stage")) {
        await service.handle(leaderId, "sessions_spawn", { task: "second worker in the same attempt", label: "implement attempt 1" });
      }
      return "sent";
    }
    return await manager.deliver(sessionId, text);
  };
  const guard = new FactoryGuard({
    store,
    guardStore,
    settings: async () => settings,
    registry: async () => records,
    deliver,
    statusOf: (id) => manager.status(id),
    factoryDir,
    now: () => new Date(timestamp),
  });
  service.factoryWork = (input) => guard.onFactoryWork(input);
  service.completionOwnedByGuard = (current, parentId, childId) => {
    const parent = current.find((record) => record.id === parentId);
    const child = current.find((record) => record.id === childId);
    return Boolean(parent?.factoryLane && child?.subagent && child.parentId === parent.id);
  };
  const sessions: FactorySessionPort = {
    createLeader: async ({ laneId, title, cwd, group }) => {
      leaderId = "leader-1";
      records.push({
        id: leaderId,
        title,
        group,
        cwd,
        tool: "pi",
        factoryLane: laneId,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      return { id: leaderId };
    },
    deliver,
    live: async (id) => manager.status(id) === "running" || manager.status(id) === "starting",
    exists: async (id) => records.some((record) => record.id === id),
    sessionOf: async (id) => {
      const record = records.find((each) => each.id === id);
      return record ? { createdAt: record.createdAt, ...(record.parentId ? { parentId: record.parentId } : {}) } : undefined;
    },
    runToken: () => undefined,
    atWork: async (id) => {
      const record = records.find((each) => each.id === id);
      return sessionAtWork({
        sessionId: id,
        status: manager.status(id),
        ...(record !== undefined ? { record } : {}),
        doc: await guardStore.read(),
      });
    },
  };
  const engine = createFactoryEngine({
    store,
    settings: async () => settings,
    sessions,
    git: { commitAll: async () => ({ commit: "abc1234" }) },
    worktrees: {
      create: async () => ({ cwd: repoDir, path: repoDir, branch: "factory/test", repository: repoDir, rollback: async () => undefined }),
      inspect: async () => ({ path: repoDir, branch: "factory/test", repository: repoDir, exists: true, dirty: false, changedFiles: [], unpushedCommits: 0, risks: [] }),
      remove: async () => ({ removed: true, branchRemoved: false, risks: [], inspection: { path: repoDir, branch: "factory/test", repository: repoDir, exists: false, dirty: false, changedFiles: [], unpushedCommits: 0, risks: [] } }),
    },
    workerStats: async () => ({ workers: [{ id: "local", name: "local", connected: true, cpuPercent: 5 }] }),
    run: (async () => "{}") as unknown as typeof runPiUtilityPrompt,
    readNodeSkill: async (skill) => ({ text: `SKILL ${skill}`, path: `/skills/${skill}/SKILL.md` }),
    guard,
    factoryDir,
    workersFile: join(factoryDir, "workers.yaml"),
    now: () => new Date(timestamp),
  });
  guard.attachEngine(engine);
  t.onTestFinished(async () => {
    releaseUpdater?.();
    service.dispose();
    manager.disposeAll();
    await guardStore.update(() => undefined).catch(() => undefined);
  });
  await service.initialize();
  const started = await engine.startLane({
    title: "Answer while the worker starts",
    prompt: "Do the work.",
    cwd: repoDir,
    group: "HUI",
    worktree: false,
  });
  const laneId = started.lane.id;
  const receipt = await service.handle(leaderId, "sessions_spawn", {
    task: "Implement the change.",
    label: "implement attempt 1",
  }) as { childSessionKey: string };
  const childId = receipt.childSessionKey;
  await seenMarkRunning;
  assert.equal((records.find((record) => record.id === childId)?.subagent?.status), "starting", "the mark-running registry save is held");
  assert.equal(manager.status(childId), "idle", "the runtime is ready and idle before its prompt");

  // The leader asks a card while its only worker is in that gap, and the operator answers it.
  {
    const escalated = await engine.escalate(leaderId, {
      lane: laneId,
      stage: "plan",
      tier: 3,
      title: "Which colour?",
      question: "Which colour?",
      whatChanged: "Nothing yet.",
      whyBlocked: "The spec does not say.",
      recommendation: "Blue.",
      options: [{ id: "blue", label: "Blue", recommended: true }, { id: "zebra", label: "Zebra" }],
    });
    assert.equal(escalated.ok, true);
    const card = (await store.read()).decisions.find((decision) => decision.status === "open")!;
    leaderPrompts.length = 0;
    delegateAgain = true;
    const answered = await engine.answerDecision(card.id, { text: "Make it ZEBRA blue" });
    assert.equal(answered.lane.status, "running");
    assert.ok(records.filter((record) => record.parentId === leaderId && record.subagent).length === 1, "still exactly one worker");
    const message = leaderPrompts.join("\n");
    assert.match(message, /Make it ZEBRA blue/u, "the operator's words reach the leader");
    assert.match(message, /still running this attempt/u, "the leader is told to wait for its worker");
    assert.equal(leaderPrompts.some((text) => text.includes("# Lane Leader: delegate stage")), false, "no second worker is delegated");
  }
});
