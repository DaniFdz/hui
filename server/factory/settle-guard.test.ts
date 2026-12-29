/** Event-driven settle-guardrail, durable guard store, `factory_node_done` validation, leader-first node
 * escalations, `verify` reuse via `sessions_send`, tree-wide liveness, startup reconciliation and 2-hour safety net. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import { normalizeSettings } from "../hui-settings.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import type { SessionStatus } from "../api/sessions.ts";
import type { Watcher } from "../api/watchers.ts";
import type { runPiUtilityPrompt } from "../runtimes/pi.ts";
import type { StageRunContext } from "./context.ts";
import { composeResumeWaitPrompt, createFactoryEngine, type FactoryEngine } from "./engine.ts";
import { FactoryGuardStore, classifyFactoryGuard } from "./guard-store.ts";
import { attemptOutputDir } from "./leader.ts";
import {
  FACTORY_GUARD_BOOT_GRACE_MS,
  FACTORY_IDLE_BUDGET_MS,
  FACTORY_SAFETY_NET_MS,
  FACTORY_SAFETY_NET_SWEEP_MS,
  FactoryGuard,
  type FactoryGuardTimers,
  leaderShepherdNudgeText,
  nodeDoneWakeText,
} from "./settle-guard.ts";
import { sessionAtWork } from "./work-state.ts";
import { FactoryStore } from "./store.ts";

const root = await mkdtemp(join(tmpdir(), "hui-factory-guard-"));
afterAll(() => rm(root, { recursive: true, force: true }));

let counter = 0;

function validStateYaml(node: string, attempt: number): string {
  return [
    `node: ${node}`,
    `attempt: ${attempt}`,
    "status: ok",
    'summary: "All checks green."',
    "artifacts: []",
    'checks: [{ cmd: "npm test", exit: 0 }]',
    "findings: []",
    "escalations: []",
    "followups: []",
    "memory_notes: []",
    "",
  ].join("\n");
}

async function writeEvidence(factoryDir: string, laneId: string, stageId: string, attempt: number, opts?: { report?: string; state?: string }) {
  const dir = attemptOutputDir(factoryDir, laneId, stageId, attempt);
  await mkdir(dir, { recursive: true });
  if (opts?.report !== undefined) await writeFile(join(dir, "report.md"), opts.report, "utf8");
  else await writeFile(join(dir, "report.md"), "# Report\nAll checks ran and passed.\n", "utf8");
  if (opts?.state !== undefined) await writeFile(join(dir, "state.yaml"), opts.state, "utf8");
  else await writeFile(join(dir, "state.yaml"), validStateYaml(stageId, attempt), "utf8");
  return dir;
}

async function setup(options: { factoryPreview?: boolean; timers?: FactoryGuardTimers; idleBudgetMs?: number } = {}) {
  counter += 1;
  const dir = join(root, `case-${counter}`);
  const factoryDir = join(dir, "factory");
  const repoDir = join(dir, "repo");
  await mkdir(factoryDir, { recursive: true });
  await mkdir(repoDir, { recursive: true });

  let clock = Date.parse("2026-06-01T10:00:00.000Z");
  const now = () => new Date(clock);
  let ids = 0;
  const store = new FactoryStore({
    file: join(factoryDir, "factory.json"),
    now,
    uuid: () => `id-${ids += 1}`,
  });
  const guardStore = new FactoryGuardStore({
    file: join(factoryDir, "guard.json"),
    now,
  });

  let factoryEnabled = options.factoryPreview ?? true;
  const readSettings = async () => normalizeSettings({ labs: { factory: factoryEnabled } });

  const records = new Map<string, SessionRecord>();
  const bootResumed = new Set<string>();
  const statuses = new Map<string, SessionStatus>();
  const runTokens = new Map<string, string>();
  const lastActivities = new Map<string, number>();
  const snippets = new Map<string, string>();
  const lastTools = new Map<string, { name: string; detail?: string }>();
  const watchersBySession = new Map<string, Array<Pick<Watcher, "state"> & { purpose?: string }>>();
  /** One session's own context report, as the live runtime would answer it for the engine's `contextOf`. */
  const contexts = new Map<string, StageRunContext>();
  const deliveries: Array<{ sessionId: string; text: string }> = [];
  const deliverErrors = new Map<string, Error>();
  /** Session ids HUI's own guard stop was asked to stop (`stopRun`), in order. */
  const stopRuns: string[] = [];
  /** Every guard action reaching a session, in order: `stop:<id>` and `deliver:<id>`, so a test can prove ordering. */
  const guardCalls: string[] = [];

  const deliver = async (sessionId: string, text: string): Promise<"sent"> => {
    const err = deliverErrors.get(sessionId);
    if (err) throw err;
    deliveries.push({ sessionId, text });
    guardCalls.push(`deliver:${sessionId}`);
    return "sent";
  };

  const stopRun = async (sessionId: string): Promise<void> => {
    stopRuns.push(sessionId);
    guardCalls.push(`stop:${sessionId}`);
  };

  const guard = new FactoryGuard({
    store,
    guardStore,
    settings: readSettings,
    registry: async () => [...records.values()],
    deliver,
    statusOf: (id) => statuses.get(id) ?? "idle",
    lastActivityAt: (id) => lastActivities.get(id),
    lastAssistantSnippet: (id) => snippets.get(id),
    lastToolOf: (id) => lastTools.get(id),
    stopRun,
    watchersOf: (id) => watchersBySession.get(id) ?? [],
    factoryDir,
    now,
    ...(options.timers ? { timers: options.timers } : {}),
    ...(options.idleBudgetMs !== undefined ? { idleBudgetMs: options.idleBudgetMs } : {}),
  });

  let leaderSeq = 0;
  const engine: FactoryEngine = createFactoryEngine({
    store,
    settings: readSettings,
    sessions: {
      createLeader: async ({ laneId, title, cwd, group }) => {
        const id = `leader-${leaderSeq += 1}`;
        records.set(id, {
          id,
          title,
          group,
          cwd,
          tool: "durable",
          factoryLane: laneId,
          createdAt: now().toISOString(),
          updatedAt: now().toISOString(),
        });
        statuses.set(id, "idle");
        return { id };
      },
      deliver,
      live: async (id) => statuses.get(id) === "running" || statuses.get(id) === "starting",
      exists: async (id) => records.has(id),
      sessionOf: async (id) => {
        const r = records.get(id);
        return r ? { createdAt: r.createdAt, ...(r.parentId ? { parentId: r.parentId } : {}) } : undefined;
      },
      runToken: (id) => runTokens.get(id),
      resumesRun: async (id) => records.get(id)?.runStartedAt !== undefined || bootResumed.has(id),
      interruptedRun: async (id) => records.get(id)?.runStartedAt !== undefined,
      atWork: async (id) => sessionAtWork({
        sessionId: id,
        status: statuses.get(id) ?? "idle",
        ...(records.get(id) !== undefined ? { record: records.get(id) } : {}),
        doc: await guardStore.read(),
        now: now().getTime(),
      }),
    },
    git: { commitAll: async () => ({ commit: "abc1234" }) },
    worktrees: {
      create: async () => ({ cwd: repoDir, path: repoDir, branch: "factory/test", repository: repoDir, rollback: async () => undefined }),
      inspect: async () => ({ path: repoDir, branch: "factory/test", repository: repoDir, exists: true, dirty: false, changedFiles: [], unpushedCommits: 0, risks: [] }),
      remove: async () => ({ removed: true, branchRemoved: false, risks: [], inspection: { path: repoDir, branch: "factory/test", repository: repoDir, exists: false, dirty: false, changedFiles: [], unpushedCommits: 0, risks: [] } }),
    },
    workerStats: async () => ({ workers: [{ id: "local", name: "local", connected: true, cpuPercent: 5 }] }),
    run: (async () => "{}") as unknown as typeof runPiUtilityPrompt,
    readNodeSkill: async (skill) => ({ text: `SKILL ${skill}`, path: `/skills/${skill}/SKILL.md` }),
    contextOf: (sessionId) => contexts.get(sessionId),
    guard,
    factoryDir,
    workersFile: join(factoryDir, "workers.yaml"),
    now,
  });
  guard.attachEngine(engine);

  const started = await engine.startLane({
    title: "Test lane",
    prompt: "Do the work",
    cwd: repoDir,
    group: "HUI",
    worktree: false,
  });
  const lane = started.lane;
  const leaderId = lane.leaderSessionId!;
  deliveries.length = 0; // clear initial brief delivery
  guardCalls.length = 0;

  function registerWorker(id: string, parentId: string, opts?: { title?: string; subagentStatus?: "starting" | "running" | "completed" | "interrupted"; endedAt?: string }) {
    records.set(id, {
      id,
      title: opts?.title ?? `worker-${id}`,
      group: "HUI",
      cwd: repoDir,
      tool: "durable",
      parentId,
      subagent: {
        taskId: `task-${id}`,
        task: "node brief",
        status: opts?.subagentStatus ?? "running",
        startedAt: now().toISOString(),
        updatedAt: now().toISOString(),
        ...(opts?.endedAt !== undefined ? { endedAt: opts.endedAt } : {}),
        completionDelivery: "delivered",
      },
      createdAt: now().toISOString(),
      updatedAt: now().toISOString(),
    });
    statuses.set(id, "idle");
  }

  return {
    dir,
    factoryDir,
    repoDir,
    store,
    guardStore,
    guard,
    engine,
    lane,
    leaderId,
    records,
    bootResumed,
    statuses,
    runTokens,
    lastActivities,
    snippets,
    lastTools,
    watchersBySession,
    contexts,
    deliveries,
    deliverErrors,
    stopRuns,
    guardCalls,
    registerWorker,
    advanceClock: (ms: number) => { clock += ms; },
    setFactoryEnabled: (v: boolean) => { factoryEnabled = v; },
    now,
  };
}

async function advanceLaneToShepherd(h: Awaited<ReturnType<typeof setup>>) {
  for (const stageId of ["plan", "implement", "verify", "review", "pr"]) {
    await h.store.completeStage({ laneId: h.lane.id, stageId, outcome: "passed", summary: `${stageId} ok` });
  }
  const lane = (await h.store.read()).lanes.find((each) => each.id === h.lane.id);
  assert.equal(lane?.currentStageId, "shepherd");
}

test("guard-store persists atomically and quarantines corrupt files", async () => {
  const dir = join(root, "guard-store-test");
  await mkdir(dir, { recursive: true });
  const file = join(dir, "guard.json");
  await writeFile(file, "{not-valid-json", "utf8");
  assert.equal(classifyFactoryGuard("{not-valid-json").kind, "unreadable");
  assert.equal(classifyFactoryGuard(JSON.stringify({ version: 99 })).kind, "unknown-version");

  const store = new FactoryGuardStore({ file, now: () => new Date("2026-06-01T10:00:00.000Z") });
  const doc = await store.read();
  assert.equal(doc.version, 1);
  assert.deepEqual(doc.sessions, {});
  const backup = await readFile(`${file}.corrupt-2026-06-01T10-00-00-000Z`, "utf8");
  assert.equal(backup, "{not-valid-json");
});

test("node worker settling without a terminal tool gets 1 nudge, then wakes the leader (never an operator card)", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.snippets.set("worker-1", "I checked the files and stopped early.");

  // First unhandled settle → 1 nudge to the worker.
  await h.guard.onRunEnd({ id: "worker-1", failed: false, runToken: "r:1", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, "worker-1");
  assert.match(h.deliveries[0]!.text, /factory_node_done/u);
  assert.match(h.deliveries[0]!.text, /factory_escalate/u);

  // Duplicate run-end for same token is ignored.
  await h.guard.onRunEnd({ id: "worker-1", failed: false, runToken: "r:1", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 1);

  // Second unhandled settle (new run token) → wakes the Lane Leader, zero Decision Inbox cards.
  await h.guard.onRunEnd({ id: "worker-1", failed: false, runToken: "r:2", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 2);
  assert.equal(h.deliveries[1]!.sessionId, h.leaderId);
  assert.match(h.deliveries[1]!.text, /ended its run after one nudge/u);
  assert.match(h.deliveries[1]!.text, /sessions_history/u);
  assert.match(h.deliveries[1]!.text, /If you already judged this attempt/u);
  assert.equal((await h.store.read()).decisions.length, 0, "worker stall never raises an operator card");

  // Third settle does not spam the leader again.
  await h.guard.onRunEnd({ id: "worker-1", failed: false, runToken: "r:3", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 2);
});

test("factory_node_done validates report.md and state.yaml on disk, enforces engagement, and wakes leader on settle", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.registerWorker("unengaged-child", h.leaderId);
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.runTokens.set("worker-1", "r:1");

  // Unengaged child (e.g. Arena candidate) is refused wrong_caller.
  const wrong = await h.engine.nodeDone("unengaged-child", { lane: h.lane.id, stage: "plan", attempt: 1 });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.code, "wrong_caller");

  // Wrong attempt number is refused stale_stage.
  const wrongAttempt = await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 2 });
  assert.equal(wrongAttempt.ok, false);
  assert.equal(wrongAttempt.code, "wrong_caller"); // not engaged for attempt 2

  // Missing evidence directory → missing_evidence.
  const missing = await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1 });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "missing_evidence");

  // Symlink escaping attempt dir → evidence_outside_attempt.
  const outsideFile = join(h.dir, "outside.md");
  await writeFile(outsideFile, "escaped", "utf8");
  const attemptDir = attemptOutputDir(h.factoryDir, h.lane.id, "plan", 1);
  await mkdir(attemptDir, { recursive: true });
  await symlink(outsideFile, join(attemptDir, "report.md"));
  await writeFile(join(attemptDir, "state.yaml"), validStateYaml("plan", 1), "utf8");
  const escaped = await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1 });
  assert.equal(escaped.ok, false);
  assert.equal(escaped.code, "evidence_outside_attempt");

  // Replace with valid files → accepted, persists terminal signal, wakes leader on settle (even if reason=exited!).
  await rm(join(attemptDir, "report.md"));
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  const done = await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1, summary: "Plan ready." });
  assert.equal(done.ok, true);
  assert.equal(done.verdict, "accepted");
  assert.equal(h.deliveries.length, 0, "wake waits for settle, not mid-turn");

  // Idempotent repeat in same run token.
  const repeat = await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1, summary: "Plan ready." });
  assert.equal(repeat.ok, true);
  assert.equal(repeat.duplicate, true);

  // Conflicting factory_escalate in same run token → already_terminal.
  const conflict = await h.engine.escalate("worker-1", {
    lane: h.lane.id,
    stage: "plan",
    tier: 3,
    title: "Conflict",
    question: "Q?",
    recommendation: "R",
    options: [{ id: "a", label: "A", recommended: true }],
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, "already_terminal");

  // Even if worker exits after calling factory_node_done, terminal signal wins over exited!
  await h.guard.onRunEnd({ id: "worker-1", failed: true, runToken: "r:1", reason: "exited", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId);
  assert.match(h.deliveries[0]!.text, /finished stage "plan", attempt 1/u);
  assert.match(h.deliveries[0]!.text, /Plan ready\./u);

  // Leader advances plan → implement; a late factory_node_done for plan attempt 1 returns already-settled stand-down!
  await h.engine.advanceStage(h.leaderId, { lane: h.lane.id, stage: "plan", reason: "Plan approved." });
  const late = await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1 });
  assert.equal(late.ok, true);
  assert.equal(late.verdict, "already-settled");
});

test("factory_node_done keeps the context its session measured, and an attempt that reported none keeps none", async () => {
  const h = await setup();
  const planRun = async (workerId: string, laneId: string, leaderId: string) => {
    h.registerWorker(workerId, leaderId);
    await h.guard.onFactoryWork({ callerSessionId: leaderId, targetSessionId: workerId, via: "spawn" });
    h.runTokens.set(workerId, `r:${workerId}`);
    await writeEvidence(h.factoryDir, laneId, "plan", 1);
    const done = await h.engine.nodeDone(workerId, { lane: laneId, stage: "plan", attempt: 1, summary: "Plan ready." });
    assert.equal(done.ok, true, `nodeDone accepted for ${workerId}`);
    const lane = (await h.store.read()).lanes.find((each) => each.id === laneId)!;
    return lane.stageRuns.find((each) => each.stageId === "plan" && each.attempt === 1)!;
  };

  // The worker's own session measured its context: the attempt keeps that report, beside the evidence it handed in.
  h.contexts.set("worker-measured", {
    contextUsed: 43_000,
    contextWindow: 200_000,
    contextParts: [
      { id: "system", label: "System prompt", tokens: 4_000 },
      { id: "toolResults", label: "Tool outputs", tokens: 12_000 },
      { id: "conversation", label: "Conversation", tokens: 27_000 },
    ],
  });
  const measured = await planRun("worker-measured", h.lane.id, h.leaderId);
  assert.equal(measured.contextUsed, 43_000);
  assert.equal(measured.contextWindow, 200_000);
  assert.deepEqual(measured.contextParts, [
    { id: "system", label: "System prompt", tokens: 4_000 },
    { id: "toolResults", label: "Tool outputs", tokens: 12_000 },
    { id: "conversation", label: "Conversation", tokens: 27_000 },
  ]);
  assert.equal(measured.tokens, undefined, "nothing turned the context report into a token spend or the reverse");

  // A second lane whose worker reported no context records none: no default window, no split of our own.
  const second = await h.engine.startLane({ title: "Silent lane", prompt: "Do the work", cwd: h.repoDir, group: "HUI", worktree: false });
  const silent = await planRun("worker-silent", second.lane.id, second.lane.leaderSessionId!);
  assert.equal(silent.contextUsed, undefined);
  assert.equal(silent.contextWindow, undefined);
  assert.equal(silent.contextParts, undefined);
});

test("verify worker reused via sessions_send is tracked with a fresh run token and wakes leader identically to fresh spawns", async () => {
  const h = await setup();
  // Advance plan -> implement -> verify.
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  await h.engine.advanceStage(h.leaderId, { lane: h.lane.id, stage: "plan", reason: "Plan ok" });

  // Implement worker runs and finishes with runToken r:1.
  h.registerWorker("impl-worker", h.leaderId, { title: "implement attempt 1" });
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "impl-worker", via: "spawn" });
  h.runTokens.set("impl-worker", "r:1");
  await writeEvidence(h.factoryDir, h.lane.id, "implement", 1);
  const implDone = await h.engine.nodeDone("impl-worker", { lane: h.lane.id, stage: "implement", attempt: 1, summary: "Impl ok" });
  assert.equal(implDone.ok, true);
  await h.guard.onRunEnd({ id: "impl-worker", failed: false, runToken: "r:1", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  await h.engine.advanceStage(h.leaderId, { lane: h.lane.id, stage: "implement", reason: "Impl ok" });
  h.deliveries.length = 0;

  // Leader hands verify brief to the SAME worker via sessions_send (subagent status stays "completed"!).
  h.records.get("impl-worker")!.subagent!.status = "completed";
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "impl-worker", via: "send" });
  h.runTokens.set("impl-worker", "r:2");

  // If verify worker settles on prose without calling factory_node_done, it gets 1 nudge (old r:1 terminal does NOT suppress it!).
  await h.guard.onRunEnd({ id: "impl-worker", failed: false, runToken: "r:2", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, "impl-worker");
  assert.match(h.deliveries[0]!.text, /stage "verify", attempt 1/u);

  // Worker writes verify/1 evidence and calls factory_node_done under r:3 → wakes leader cleanly!
  h.runTokens.set("impl-worker", "r:3");
  await writeEvidence(h.factoryDir, h.lane.id, "verify", 1);
  const verifyDone = await h.engine.nodeDone("impl-worker", { lane: h.lane.id, stage: "verify", attempt: 1, summary: "Verify green." });
  assert.equal(verifyDone.ok, true);
  await h.guard.onRunEnd({ id: "impl-worker", failed: false, runToken: "r:3", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 2);
  assert.equal(h.deliveries[1]!.sessionId, h.leaderId);
  assert.match(h.deliveries[1]!.text, /finished stage "verify", attempt 1/u);
});

test("a failed implement attempt loops to itself as a new attempt with a fresh worker and the reason in its brief", async () => {
  const h = await setup();
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  await h.engine.advanceStage(h.leaderId, { lane: h.lane.id, stage: "plan", reason: "Plan ok" });
  h.registerWorker("impl-1", h.leaderId, { title: "implement attempt 1" });
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "impl-1", via: "spawn" });
  const firstWork = await h.guard.attemptWork(h.lane.id);
  assert.deepEqual(firstWork?.workers.map((worker) => worker.sessionId), ["impl-1"]);
  h.deliveries.length = 0;

  const looped = await h.engine.loopBack(h.leaderId, { lane: h.lane.id, stage: "implement", reason: "tests failed after the refactor" });
  assert.equal(looped.ok, true);
  assert.equal(looped.from, "implement");
  assert.equal(looped.to, "implement");
  assert.equal(looped.attempt, 2);
  assert.deepEqual(looped.loop, { count: 1, max: 3 });
  const brief = h.deliveries.at(-1)?.text ?? "";
  assert.match(brief, /Loop-back: stage "implement" attempt 1 failed/u);
  assert.match(brief, /tests failed after the refactor/u);
  assert.match(brief, /delegate stage implement \(factory-implement\), attempt 2/u);
  assert.match(brief, /spawn a fresh subagent with `sessions_spawn`/u);
  assert.equal(await h.guard.attemptWork(h.lane.id), undefined, "the failed attempt's worker is no longer engaged");

  h.registerWorker("impl-2", h.leaderId, { title: "implement attempt 2" });
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "impl-2", via: "spawn" });
  const secondWork = await h.guard.attemptWork(h.lane.id);
  assert.equal(secondWork?.stageId, "implement");
  assert.equal(secondWork?.attempt, 2);
  assert.deepEqual(secondWork?.workers.map((worker) => worker.sessionId), ["impl-2"], "the new attempt is engaged to a fresh worker only");
});

test("node factory_escalate routes to leader first and falls back to Tier-3 card only if leader is unreachable", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.runTokens.set("worker-1", "r:1");

  const esc = await h.engine.escalate("worker-1", {
    lane: h.lane.id,
    stage: "plan",
    tier: 3,
    title: "Need design clarification",
    question: "Should we use A or B?",
    recommendation: "Use A.",
    options: [{ id: "a", label: "A", recommended: true }, { id: "b", label: "B" }],
  });
  assert.equal(esc.ok, true);
  assert.equal(esc.routedTo, "leader");
  assert.equal((await h.store.read()).decisions.length, 0);

  await h.guard.onRunEnd({ id: "worker-1", failed: false, runToken: "r:1", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId);
  assert.match(h.deliveries[0]!.text, /escalated on lane/u);
  assert.equal((await h.store.read()).decisions.length, 0);

  // If leader delivery fails, fallback promotes to a single Tier-3 card so escalation is never lost.
  h.deliverErrors.set(h.leaderId, new Error("Leader session gone"));
  h.runTokens.set("worker-1", "r:2");
  const esc2 = await h.engine.escalate("worker-1", {
    lane: h.lane.id,
    stage: "plan",
    tier: 3,
    title: "Unreachable leader case",
    question: "Q?",
    recommendation: "R.",
    options: [{ id: "a", label: "A", recommended: true }],
  });
  assert.equal(esc2.ok, true);
  await h.guard.onRunEnd({ id: "worker-1", failed: false, runToken: "r:2", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  const decisions = (await h.store.read()).decisions;
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0]!.impact.headline, "Worker escalation could not reach the Lane Leader");
});

test("leader is legitimately idle while a queued child, running worker, or active watcher exists; dead-tree double-settle raises 1 Tier-3 card", async () => {
  const h = await setup();

  // 1. Queued collected child (subagent.status="starting", live status="idle") → leader NOT nudged.
  h.registerWorker("queued-child", h.leaderId, { subagentStatus: "starting" });
  await h.guard.onRunEnd({ id: h.leaderId, failed: false, runToken: "l:1", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 0, "queued collected child counts as active work");

  // 2. Remove queued child, add active shepherd watcher on leader → leader NOT nudged.
  h.records.delete("queued-child");
  h.watchersBySession.set(h.leaderId, [{ state: "running" }]);
  await h.guard.onRunEnd({ id: h.leaderId, failed: false, runToken: "l:2", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 0, "active watcher counts as active work");

  // 3. Transient auto-resuming failure → ignored!
  h.watchersBySession.set(h.leaderId, []);
  await h.guard.onRunEnd({ id: h.leaderId, failed: true, runToken: "l:3", reason: "settled", autoResumePending: true, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 0, "autoResumePending suppresses premature nudge/card");

  // 4. Watcher settles and tree is now dead → leader gets 1 nudge, then 1 deduped Tier-3 card.
  await h.guard.onWatcherSettled(h.leaderId);
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId);
  assert.match(h.deliveries[0]!.text, /nothing is running in the lane tree/u);

  await h.guard.onRunEnd({ id: h.leaderId, failed: false, runToken: "l:4", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  const state = await h.store.read();
  assert.equal(state.lanes[0]!.status, "waiting_decision");
  assert.equal(state.decisions.length, 1);
  assert.equal(state.decisions[0]!.impact.headline, "Lane stalled");
});

test("a leader ending its turn at the shepherd stage with only the shepherd watcher running is nudged once, then raises one deduped Lane stalled card", async () => {
  const h = await setup();
  await advanceLaneToShepherd(h);
  h.watchersBySession.set(h.leaderId, [{ state: "running", purpose: `Shepherd PR acme/hui#42 (lane ${h.lane.id})` }]);

  // No open decision, only the running shepherd watcher: the first settle still reaches the leader with truthful wording.
  await h.guard.onRunEnd({ id: h.leaderId, failed: false, runToken: "sh:1", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId);
  assert.equal(h.deliveries[0]!.text, leaderShepherdNudgeText(h.lane, "shepherd", 1));
  assert.match(h.deliveries[0]!.text, /stage "shepherd", attempt 1/u);
  assert.match(h.deliveries[0]!.text, /only its shepherd watcher is running/u);
  assert.match(h.deliveries[0]!.text, /no verdict was recorded/u);
  assert.match(h.deliveries[0]!.text, /factory_advance, factory_loop_back or factory_escalate/u);
  assert.doesNotMatch(h.deliveries[0]!.text, /nothing is running in the lane tree/u);

  // A second settle with a new run token raises exactly one Lane stalled card and no second nudge.
  await h.guard.onRunEnd({ id: h.leaderId, failed: false, runToken: "sh:2", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 1);
  const state = await h.store.read();
  assert.equal(state.lanes[0]!.status, "waiting_decision");
  assert.equal(state.decisions.length, 1);
  assert.equal(state.decisions[0]!.impact.headline, "Lane stalled");
  assert.match(state.decisions[0]!.impact.detail, /only its shepherd watcher running/u);
});

test("an ordinary active watcher at the shepherd stage still suppresses the leader nudge", async () => {
  const h = await setup();
  await advanceLaneToShepherd(h);
  h.watchersBySession.set(h.leaderId, [{ state: "running", purpose: "Wait for CI" }]);

  await h.guard.onRunEnd({ id: h.leaderId, failed: false, runToken: "sh:ci", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 0, "a non-shepherd watcher is active work and suppresses the nudge");
  const state = await h.store.read();
  assert.equal(state.decisions.length, 0);
  assert.equal(state.lanes[0]!.status, "running");

  await h.guard.onRunEnd({ id: h.leaderId, failed: false, runToken: "sh:ci2", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 0);
  assert.equal((await h.store.read()).decisions.length, 0);
});

test("an active running child worker at the shepherd stage still suppresses the leader nudge", async () => {
  const h = await setup();
  await advanceLaneToShepherd(h);
  h.watchersBySession.set(h.leaderId, [{ state: "running", purpose: `Shepherd PR acme/hui#42 (lane ${h.lane.id})` }]);
  h.registerWorker("worker-shepherd", h.leaderId);
  h.statuses.set("worker-shepherd", "running");

  await h.guard.onRunEnd({ id: h.leaderId, failed: false, runToken: "sh:w1", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 0, "a running worker still counts as active work in shepherd");
});

test("reconcile does not synthesize a settle for an idle leader waiting on its shepherd watcher", async () => {
  const h = await setup();
  await advanceLaneToShepherd(h);
  h.watchersBySession.set(h.leaderId, [{ state: "running", purpose: `Shepherd PR acme/hui#42 (lane ${h.lane.id})` }]);
  await h.guard.reconcile();
  assert.deepEqual(h.deliveries, [], "a healthy shepherd wait is not nudged by startup reconciliation");
  const state = await h.store.read();
  assert.equal(state.decisions.length, 0, "no Lane stalled card is raised for a healthy shepherd wait");
  assert.equal(state.lanes[0]!.status, "running");
});

test("safety net ignores live active workers and watchers, catches wedged runtimes, and respects labs.factory", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "running");
  h.lastActivities.set("worker-1", h.now().getTime());

  // Healthy long-running worker emitting recent events → safety net does nothing.
  h.advanceClock(FACTORY_SAFETY_NET_MS + 60_000);
  h.lastActivities.set("worker-1", h.now().getTime() - 10_000);
  assert.deepEqual(await h.guard.checkSafetyNet(), []);

  // Worker becomes wedged (still "running" but lastActivityAt older than FACTORY_SAFETY_NET_MS) → safety net nudges leader!
  h.lastActivities.set("worker-1", h.now().getTime() - FACTORY_SAFETY_NET_MS - 1_000);
  h.advanceClock(FACTORY_SAFETY_NET_MS + 1_000);
  const first = await h.guard.checkSafetyNet();
  assert.equal(first.length, 1);
  assert.equal(first[0]!.action, "nudged");

  // Second full window with still wedged tree → Tier-3 card.
  h.advanceClock(FACTORY_SAFETY_NET_MS + 1_000);
  const second = await h.guard.checkSafetyNet();
  assert.equal(second.length, 1);
  assert.equal(second[0]!.action, "escalated");

  // When labs.factory is off, checkSafetyNet is a complete no-op.
  h.setFactoryEnabled(false);
  assert.deepEqual(await h.guard.checkSafetyNet(), []);
});

test("turning the preview on arms the guard's recovery and sweep timers, and off disarms them", async () => {
  const handles = new Map<number, { kind: "timeout" | "interval"; ms: number }>();
  let next = 0;
  const timers: FactoryGuardTimers = {
    setTimeout: (_fn, ms) => { const handle = ++next; handles.set(handle, { kind: "timeout", ms }); return handle; },
    clearTimeout: (handle) => { handles.delete(handle as number); },
    setInterval: (_fn, ms) => { const handle = ++next; handles.set(handle, { kind: "interval", ms }); return handle; },
    clearInterval: (handle) => { handles.delete(handle as number); },
  };
  const h = await setup({ factoryPreview: false, timers });
  assert.equal(handles.size, 0, "no guard timer is armed while the preview is off");

  h.setFactoryEnabled(true);
  await h.engine.start();
  assert.deepEqual([...handles.values()], [
    { kind: "timeout", ms: FACTORY_GUARD_BOOT_GRACE_MS },
    { kind: "interval", ms: FACTORY_SAFETY_NET_SWEEP_MS },
  ], "turning the preview on arms startup reconciliation and the safety net");

  h.setFactoryEnabled(false);
  h.engine.stop();
  assert.equal(handles.size, 0, "turning the preview off disarms every guard timer");
  await h.engine.start();
  assert.equal(handles.size, 0, "starting while the preview is off arms nothing");
});

test("the safety-net sweep gives the lane queue a kick, unless labs.factory is off", async () => {
  const h = await setup();
  let kicks = 0;
  h.guard.attachEngine({ enterLane: async () => ({ prompted: false }), kickQueue: () => { kicks += 1; } });
  await h.guard.checkSafetyNet();
  assert.equal(kicks, 1, "each sweep gives the queue a pass");
  h.setFactoryEnabled(false);
  await h.guard.checkSafetyNet();
  assert.equal(kicks, 1, "the sweep is dormant while the preview is off");
});

test("startup reconciliation delivers persisted undelivered signals and wakes leader for interrupted workers", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId, { subagentStatus: "interrupted" });
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });

  await h.guard.reconcile();
  assert.ok(h.deliveries.some((d) => d.sessionId === h.leaderId && /interrupted by a gateway restart/u.test(d.text)));
});

test("a leader's verdict run and the following brief sharing one runToken still gets one leader nudge", async () => {
  const h = await setup();
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  h.runTokens.set(h.leaderId, "r:1");
  const advanced = await h.engine.advanceStage(h.leaderId, { lane: h.lane.id, stage: "plan", reason: "Plan approved." });
  assert.equal(advanced.ok, true);
  assert.equal((await h.store.read()).lanes[0]!.currentStageId, "implement");
  h.deliveries.length = 0;

  // The verdict and the implement brief shared runToken r:1; the new assignment starts a clean episode, so the
  // silence after the verdict is not hidden by it.
  await h.guard.onRunEnd({ id: h.leaderId, runToken: "r:1", failed: false, reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId);
  assert.match(h.deliveries[0]!.text, /no verdict was recorded/u);
});

test("a leader whose failed settle carries a provider error raises one Lane stalled card naming the message", async () => {
  const h = await setup();
  const providerError = "403 permission_error: Direct calls to this model are disabled";

  await h.guard.onRunEnd({ id: h.leaderId, runToken: "l:1", failed: false, reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId);

  await h.guard.onRunEnd({ id: h.leaderId, runToken: "l:2", failed: true, reason: "settled", error: providerError, autoResumePending: false, at: h.now().getTime() });
  const state = await h.store.read();
  assert.equal(state.decisions.length, 1);
  assert.equal(state.decisions[0]!.impact.headline, "Lane stalled");
  assert.match(state.decisions[0]!.impact.detail, /no verdict recorded\./u);
  assert.match(state.decisions[0]!.impact.detail, /The leader's last run ended with: 403 permission_error: Direct calls to this model are disabled/u);
  assert.ok(JSON.stringify(state.decisions[0]).includes(providerError));

  // Retries of the failed settle add no second card and no extra nudge.
  await h.guard.onRunEnd({ id: h.leaderId, runToken: "l:3", failed: true, reason: "settled", error: providerError, autoResumePending: false, at: h.now().getTime() });
  assert.equal((await h.store.read()).decisions.length, 1);
  assert.equal(h.deliveries.length, 1);
});

test("a stopped node run wakes the leader once as an unexpected exit and never nudges the worker", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });

  await h.guard.onRunEnd({ id: "worker-1", runToken: "r:1", failed: false, reason: "settled", stopped: true, autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId);
  assert.match(h.deliveries[0]!.text, /exited unexpectedly/u);
  assert.ok(h.deliveries.every((d) => d.sessionId !== "worker-1"), "a stopped worker is never nudged");
  assert.equal((await h.store.read()).decisions.length, 0);
});

test("a cancelled node run wakes nobody", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });

  await h.guard.onRunEnd({ id: "worker-1", runToken: "r:1", failed: false, reason: "settled", stopped: true, cancelled: true, autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 0);
  assert.equal((await h.store.read()).decisions.length, 0);
});

test("a stale assignment's finish for a stage the lane already left wakes nobody and is marked handled", async () => {
  const h = await setup();
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  await h.engine.advanceStage(h.leaderId, { lane: h.lane.id, stage: "plan", reason: "Plan ok" });
  await writeEvidence(h.factoryDir, h.lane.id, "implement", 1);
  await h.engine.advanceStage(h.leaderId, { lane: h.lane.id, stage: "implement", reason: "Impl ok" });
  assert.equal((await h.store.read()).lanes[0]!.currentStageId, "verify");

  h.registerWorker("worker-2", h.leaderId);
  h.deliveries.length = 0;
  await h.guard.recordTerminal({
    sessionId: "worker-2",
    laneId: h.lane.id,
    role: "node",
    stageId: "implement",
    attempt: 1,
    runToken: "w2@1",
    kind: "done",
    tool: "factory_node_done",
  });
  await h.guard.onRunEnd({ id: "worker-2", runToken: "w2@1", failed: false, reason: "settled", autoResumePending: false, at: h.now().getTime() });

  assert.equal(h.deliveries.length, 0, "a stale finish for an earlier stage never wakes the leader");
  assert.ok(h.deliveries.every((d) => !/finished stage "verify"/u.test(d.text)));
  const doc = await h.guardStore.read();
  assert.equal(doc.sessions["worker-2"]?.lastHandledRunToken, "w2@1", "the stale run token is marked handled");
});

test("reconcile leaves a worker that already reported alone and keeps its one done signal", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.runTokens.set("worker-1", "r:1");
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  const done = await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1, summary: "Plan ready." });
  assert.equal(done.ok, true);
  h.deliveries.length = 0;
  h.statuses.set(h.leaderId, "running"); // a busy leader is not re-evaluated by reconcile

  // 60s after boot (or when labs.factory is switched on) reconcile evaluates the engaged worker under a synthetic
  // `reconcile:` token: the terminal already recorded on its episode settles it, so nothing is nudged.
  await h.guard.reconcile();

  assert.ok(h.deliveries.every((d) => !/without reporting an outcome/u.test(d.text)), "a worker that reported is never nudged");
  assert.ok(h.deliveries.every((d) => d.sessionId !== "worker-1"));
  assert.equal(h.deliveries.length, 1, "the one wake is the report reaching the leader");
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId);
  assert.match(h.deliveries[0]!.text, /finished stage "plan", attempt 1/u);
  const signals = Object.values((await h.guardStore.read()).signals).filter((s) => s.laneId === h.lane.id && s.kind === "done");
  assert.equal(signals.length, 1, "exactly one done signal for the lane");
  assert.equal(signals[0]!.runToken, "r:1", "the signal keeps the reporting run's token");
});

test("a helper child settling after its worker reported leaves the worker alone and its one done signal", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.runTokens.set("worker-1", "r:1");
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  const done = await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1, summary: "Plan ready." });
  assert.equal(done.ok, true);
  h.deliveries.length = 0;

  // A helper subagent of the reported worker ends after the report: the nearest guarded ancestor is re-evaluated
  // under a synthetic `descendant:` token.
  h.registerWorker("helper-1", "worker-1", { subagentStatus: "completed" });
  await h.guard.onRunEnd({ id: "helper-1", runToken: "helper:1", failed: false, reason: "settled", autoResumePending: false, at: h.now().getTime() });

  assert.ok(h.deliveries.every((d) => d.sessionId !== "worker-1"), "the reported worker is never nudged");
  assert.ok(h.deliveries.every((d) => !/without reporting an outcome/u.test(d.text)));
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId, "the one wake is the report reaching the leader");
  assert.match(h.deliveries[0]!.text, /finished stage "plan", attempt 1/u);
  const signals = Object.values((await h.guardStore.read()).signals).filter((s) => s.laneId === h.lane.id && s.kind === "done");
  assert.equal(signals.length, 1, "exactly one done signal for the lane");
  assert.equal(signals[0]!.runToken, "r:1", "the signal keeps the reporting run's token");
});

test("reconcile delivers an undelivered report exactly once", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.runTokens.set("worker-1", "r:1");
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  const done = await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1, summary: "Plan ready." });
  assert.equal(done.ok, true);
  h.deliveries.length = 0;
  h.statuses.set(h.leaderId, "running"); // a busy leader is not re-evaluated by reconcile
  const persisted = Object.values((await h.guardStore.read()).signals).filter((s) => s.laneId === h.lane.id && s.kind === "done");
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0]!.delivery, undefined, "the report is persisted undelivered (e.g. the gateway restarted before waking the leader)");

  await h.guard.reconcile();
  assert.equal(h.deliveries.length, 1, "reconcile delivers the one pending report");
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId);
  assert.match(h.deliveries[0]!.text, /finished stage "plan", attempt 1/u);
  assert.match(h.deliveries[0]!.text, /Plan ready\./u);

  // A second reconcile delivers nothing more and keeps the single signal.
  await h.guard.reconcile();
  assert.equal(h.deliveries.length, 1, "a delivered report is never woken twice");
  const signals = Object.values((await h.guardStore.read()).signals).filter((s) => s.laneId === h.lane.id && s.kind === "done");
  assert.equal(signals.length, 1);
  assert.ok(signals[0]!.delivery?.deliveredAt !== undefined, "the signal is marked delivered");
});

test("safety net wakes the leader once for a quiet engaged worker and ignores talking work", async () => {
  assert.equal(FACTORY_IDLE_BUDGET_MS, 15 * 60_000);
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId, { title: "quiet worker" });
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.statuses.set("worker-1", "running");
  h.lastActivities.set("worker-1", h.now().getTime());
  h.lastTools.set("worker-1", { name: "bash", detail: "grep -r foo src" });

  // Recent activity ("talking work") does not trigger.
  h.advanceClock(FACTORY_IDLE_BUDGET_MS - 60_000);
  assert.deepEqual(await h.guard.checkSafetyNet(), []);
  assert.equal(h.deliveries.length, 0);

  // Quiet past the idle budget → one wake to the leader naming worker, tool and quiet time; zero decisions.
  h.advanceClock(2 * 60_000);
  const outcomes = await h.guard.checkSafetyNet();
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0]!.action, "nudged");
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId);
  assert.match(h.deliveries[0]!.text, /quiet worker/u);
  assert.match(h.deliveries[0]!.text, /worker-1/u);
  assert.match(h.deliveries[0]!.text, /bash/u);
  assert.match(h.deliveries[0]!.text, /grep -r foo src/u);
  assert.match(h.deliveries[0]!.text, /16 minutes/u);
  assert.equal((await h.store.read()).decisions.length, 0);
  assert.ok(h.deliveries.every((d) => d.sessionId !== "worker-1"), "the quiet worker is never nudged");

  // The same quiet stretch never wakes the leader twice.
  assert.deepEqual(await h.guard.checkSafetyNet(), []);
  assert.equal(h.deliveries.length, 1);

  // New activity followed by another quiet stretch wakes again.
  h.advanceClock(60_000);
  h.lastActivities.set("worker-1", h.now().getTime());
  h.advanceClock(FACTORY_IDLE_BUDGET_MS + 60_000);
  const second = await h.guard.checkSafetyNet();
  assert.equal(second.length, 1);
  assert.equal(second[0]!.action, "nudged");
  assert.equal(h.deliveries.length, 2);
});

test("safety net stops and nudges a quiet running leader once, then raises one Lane stalled card for the second stretch", async () => {
  const h = await setup();
  h.statuses.set(h.leaderId, "running");
  h.lastActivities.set(h.leaderId, h.now().getTime());
  h.lastTools.set(h.leaderId, { name: "bash", detail: "npm run test:e2e -- --grep long" });

  // A leader that is talking (recent activity) gets nothing.
  h.advanceClock(FACTORY_IDLE_BUDGET_MS - 60_000);
  assert.deepEqual(await h.guard.checkSafetyNet(), []);
  assert.equal(h.deliveries.length, 0);
  assert.deepEqual(h.stopRuns, []);
  assert.equal((await h.store.read()).decisions.length, 0);

  // First quiet stretch in the stage attempt: HUI stops the leader's own run, hands it the stuck nudge naming the
  // stopped command, and raises no decision card.
  h.advanceClock(2 * 60_000);
  const first = await h.guard.checkSafetyNet();
  assert.deepEqual(first, [{ laneId: h.lane.id, action: "nudged", prompted: true }]);
  assert.deepEqual(h.stopRuns, [h.leaderId], "only the leader's own run is stopped, never a worker");
  assert.deepEqual(h.guardCalls, [`stop:${h.leaderId}`, `deliver:${h.leaderId}`], "the stop precedes the nudge");
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId);
  assert.match(h.deliveries[0]!.text, /HUI stopped your run/u);
  assert.match(h.deliveries[0]!.text, /no runtime activity for 16 minutes/u);
  assert.match(h.deliveries[0]!.text, /bash/u);
  assert.match(h.deliveries[0]!.text, /npm run test:e2e/u);
  assert.equal((await h.store.read()).decisions.length, 0, "a first hang raises no operator card");

  // Second quiet stretch in the same stage attempt: exactly one Lane stalled card naming leader, stage/attempt, tool
  // and quiet time, with no second stop and no second stuck nudge.
  h.advanceClock(FACTORY_IDLE_BUDGET_MS + 60_000);
  const second = await h.guard.checkSafetyNet();
  assert.equal(second.length, 1);
  assert.equal(second[0]!.action, "escalated");
  assert.deepEqual(h.stopRuns, [h.leaderId], "no second stop");
  assert.equal(h.deliveries.length, 1, "no second stuck nudge");
  const state = await h.store.read();
  assert.equal(state.decisions.length, 1);
  assert.equal(state.decisions[0]!.impact.headline, "Lane stalled");
  const detail = state.decisions[0]!.impact.detail;
  assert.match(detail, new RegExp(h.leaderId, "u"));
  assert.match(detail, /stage "plan", attempt 1/u);
  assert.match(detail, /bash/u);
  assert.match(detail, /npm run test:e2e/u);
  assert.match(detail, /16 minutes/u);

  // Repeated sweeps for the same stretch do not duplicate the card or wake anyone.
  assert.deepEqual(await h.guard.checkSafetyNet(), []);
  h.advanceClock(FACTORY_SAFETY_NET_SWEEP_MS);
  assert.deepEqual(await h.guard.checkSafetyNet(), []);
  assert.equal((await h.store.read()).decisions.length, 1);
  assert.equal(h.deliveries.length, 1);
  assert.deepEqual(h.stopRuns, [h.leaderId]);
});

test("a leader waiting inside agents_wait for a worker that keeps printing activity is not stuck", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId, { title: "busy worker" });
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.statuses.set(h.leaderId, "running");
  h.statuses.set("worker-1", "running");
  h.lastActivities.set(h.leaderId, h.now().getTime());
  h.lastActivities.set("worker-1", h.now().getTime());
  h.lastTools.set(h.leaderId, { name: "agents_wait", detail: "worker-1" });
  h.lastTools.set("worker-1", { name: "bash", detail: "npm test" });

  // The leader is silent inside agents_wait while its worker prints events: no quiet-worker wake, no operator card and
  // no stop, however many sweeps go by.
  for (let round = 0; round < 4; round += 1) {
    h.advanceClock(FACTORY_IDLE_BUDGET_MS);
    h.lastActivities.set("worker-1", h.now().getTime());
    assert.deepEqual(await h.guard.checkSafetyNet(), [], `round ${round} stays quiet`);
  }
  assert.equal(h.deliveries.length, 0);
  assert.deepEqual(h.stopRuns, []);
  assert.equal((await h.store.read()).decisions.length, 0);
});

test("a leader waiting on a quiet worker hears about the worker and gets no Lane stalled card", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId, { title: "quiet worker" });
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.statuses.set(h.leaderId, "running");
  h.statuses.set("worker-1", "running");
  h.lastActivities.set(h.leaderId, h.now().getTime());
  h.lastActivities.set("worker-1", h.now().getTime());
  h.lastTools.set(h.leaderId, { name: "agents_wait", detail: "worker-1" });
  h.lastTools.set("worker-1", { name: "bash", detail: "npm run build" });

  // Both sessions are quiet past the idle budget: the quiet-worker wake reaches the leader naming the worker, its tool
  // and its quiet time, and no operator card is raised.
  h.advanceClock(FACTORY_IDLE_BUDGET_MS + 60_000);
  const first = await h.guard.checkSafetyNet();
  assert.deepEqual(first, [{ laneId: h.lane.id, action: "nudged", prompted: true }]);
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId);
  assert.match(h.deliveries[0]!.text, /quiet worker/u);
  assert.match(h.deliveries[0]!.text, /worker-1/u);
  assert.match(h.deliveries[0]!.text, /bash/u);
  assert.match(h.deliveries[0]!.text, /npm run build/u);
  assert.match(h.deliveries[0]!.text, /16 minutes/u);
  assert.equal((await h.store.read()).decisions.length, 0, "the delivery restarts the leader's quiet clock");
  assert.deepEqual(h.stopRuns, [], "the leader's own run is untouched while its worker is the quiet one");

  // Inside the idle budget after that delivery the leader is not quiet, and the same worker stretch is never woken
  // twice: no card and no second message.
  h.advanceClock(FACTORY_IDLE_BUDGET_MS - 60_000);
  assert.deepEqual(await h.guard.checkSafetyNet(), []);
  assert.equal(h.deliveries.length, 1);
  assert.equal((await h.store.read()).decisions.length, 0);
});

test("a leader's first quiet hang stops its own run and nudges it, and the cancelled run end consumes nothing", async () => {
  const h = await setup();
  h.statuses.set(h.leaderId, "running");
  h.lastActivities.set(h.leaderId, h.now().getTime());
  h.lastTools.set(h.leaderId, { name: "bash", detail: "npm run test:e2e" });

  h.advanceClock(FACTORY_IDLE_BUDGET_MS + 60_000);
  assert.deepEqual(await h.guard.checkSafetyNet(), [{ laneId: h.lane.id, action: "nudged", prompted: true }]);
  assert.deepEqual(h.stopRuns, [h.leaderId]);
  assert.deepEqual(h.guardCalls, [`stop:${h.leaderId}`, `deliver:${h.leaderId}`], "the stop happens before delivery");
  assert.equal(h.deliveries.length, 1);
  assert.match(h.deliveries[0]!.text, /HUI stopped your run/u);
  assert.match(h.deliveries[0]!.text, /no runtime activity for 16 minutes/u);
  assert.match(h.deliveries[0]!.text, /npm run test:e2e/u);
  assert.match(h.deliveries[0]!.text, /delegate stage "plan" to its node worker/u);
  assert.equal((await h.store.read()).decisions.length, 0, "no decision card for a first hang");
  const nudged = await h.guardStore.read();
  assert.equal(nudged.sessions[h.leaderId]?.settleCount, undefined, "the stuck nudge is not the leader's settle");
  assert.equal(nudged.sessions[h.leaderId]?.nudgeAttemptedAt, undefined);

  // HUI's own stop announces a cancelled run end: it wakes nobody and leaves the leader's ordinary settle count and
  // nudge markers exactly as they were.
  await h.guard.onRunEnd({
    id: h.leaderId,
    runToken: "l:stop",
    failed: false,
    reason: "settled",
    stopped: true,
    cancelled: true,
    autoResumePending: false,
    at: h.now().getTime(),
  });
  assert.equal(h.deliveries.length, 1, "a cancelled run end nudges nobody");
  assert.equal((await h.store.read()).decisions.length, 0);
  const afterCancel = await h.guardStore.read();
  assert.equal(afterCancel.sessions[h.leaderId]?.settleCount, undefined);
  assert.equal(afterCancel.sessions[h.leaderId]?.nudgeAttemptedAt, undefined);

  // The leader's ordinary settle nudge is still there to spend: the next real settle nudges it once.
  await h.guard.onRunEnd({ id: h.leaderId, runToken: "l:1", failed: false, reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 2);
  assert.equal(h.deliveries[1]!.sessionId, h.leaderId);
  assert.match(h.deliveries[1]!.text, /nothing is running in the lane tree/u);
  assert.equal((await h.guardStore.read()).sessions[h.leaderId]?.settleCount, 1);
});

test("the stuck nudge points at the report and state paths when the attempt's worker already reported", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId, { title: "node worker" });
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.runTokens.set("worker-1", "r:1");
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  const done = await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1, summary: "Plan ready." });
  assert.equal(done.ok, true);
  h.deliveries.length = 0;
  h.guardCalls.length = 0;

  // The leader never got to the report: it has been stuck in its own command since before the worker finished.
  h.statuses.set(h.leaderId, "running");
  h.lastActivities.set(h.leaderId, h.now().getTime());
  h.lastTools.set(h.leaderId, { name: "bash", detail: "sleep 100000" });
  h.advanceClock(FACTORY_IDLE_BUDGET_MS + 60_000);
  assert.deepEqual(await h.guard.checkSafetyNet(), [{ laneId: h.lane.id, action: "nudged", prompted: true }]);
  assert.deepEqual(h.guardCalls, [`stop:${h.leaderId}`, `deliver:${h.leaderId}`]);
  assert.equal(h.deliveries.length, 1);

  const signal = Object.values((await h.guardStore.read()).signals).find((s) => s.laneId === h.lane.id && s.kind === "done");
  assert.ok(signal, "the worker's done signal is persisted");
  const text = h.deliveries[0]!.text;
  assert.ok(text.includes(String(signal!.detail["reportPath"])), `the nudge names the report path: ${text}`);
  assert.ok(text.includes(String(signal!.detail["statePath"])), `the nudge names the state path: ${text}`);
  assert.match(text, /node worker/u);
  assert.match(text, /worker-1/u);
  assert.match(text, /judge the evidence/u);
  assert.ok(!/delegate/iu.test(text), "a leader whose worker already reported is not asked to delegate the stage again");
  assert.equal((await h.store.read()).decisions.length, 0);
});

test("a stopped node worker wakes its leader once as an exit and reconciliation never nudges it", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId, { title: "stopped worker" });
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.statuses.set("worker-1", "error");

  await h.guard.onRunEnd({
    id: "worker-1",
    runToken: "r:1",
    failed: false,
    reason: "settled",
    stopped: true,
    autoResumePending: false,
    at: h.now().getTime(),
  });
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId, "the leader hears about the stopped worker once");
  assert.match(h.deliveries[0]!.text, /exited unexpectedly/u);
  assert.ok(h.deliveries.every((d) => d.sessionId !== "worker-1"), "a stopped worker is never nudged");

  // Startup reconciliation evaluates every engaged worker that is not active: the stopped worker is spent, so it is
  // neither nudged nor restarted, and the leader is not told twice.
  await h.guard.reconcile();
  assert.ok(h.deliveries.every((d) => d.sessionId !== "worker-1"), `reconcile must not nudge a stopped worker: ${JSON.stringify(h.deliveries)}`);
  assert.ok(h.deliveries.every((d) => !/factory_node_done/u.test(d.text)), "the stopped worker is never asked to report");
  assert.equal(h.deliveries.filter((d) => d.sessionId === h.leaderId && /exited unexpectedly/u.test(d.text)).length, 1, "the exit reaches the leader once");
  assert.equal((await h.store.read()).decisions.length, 0);
});

test("a cancelled worker run wakes nobody, and reconciliation never nudges or reopens it", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId, { title: "cancelled worker" });
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.statuses.set("worker-1", "idle");

  await h.guard.onRunEnd({
    id: "worker-1",
    runToken: "r:1",
    failed: false,
    reason: "settled",
    stopped: true,
    cancelled: true,
    autoResumePending: false,
    at: h.now().getTime(),
  });
  assert.equal(h.deliveries.length, 0, "a cancelled run wakes nobody");
  assert.equal((await h.store.read()).decisions.length, 0);
  const cancelledEpisode = (await h.guardStore.read()).sessions["worker-1"];
  assert.equal(cancelledEpisode?.settleCount, 1, "the cancelled worker's assignment is marked spent");

  await h.guard.reconcile();
  assert.ok(h.deliveries.every((d) => d.sessionId !== "worker-1"), `reconcile must not reopen a cancelled worker: ${JSON.stringify(h.deliveries)}`);
  assert.equal(h.deliveries.length, 0, "reconcile wakes nobody for a cancelled run");
});

test("a cleared assignment's late settle wakes nobody, worker or helper", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId, { title: "plan worker" });
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.registerWorker("helper-1", "worker-1", { title: "plan helper", subagentStatus: "completed" });

  // The lane leaves the attempt (advancing clears it), and only then does the old worker report its settle.
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  await h.engine.advanceStage(h.leaderId, { lane: h.lane.id, stage: "plan", reason: "Plan ok" });
  assert.equal((await h.store.read()).lanes[0]!.currentStageId, "implement");
  h.deliveries.length = 0;

  await h.guard.onRunEnd({ id: "worker-1", runToken: "r:1", failed: false, reason: "settled", autoResumePending: false, at: h.now().getTime() });
  await h.guard.onRunEnd({ id: "helper-1", runToken: "h:1", failed: false, reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 0, "a late settle from a cleared assignment wakes nobody");
  assert.equal((await h.store.read()).decisions.length, 0);
  assert.equal((await h.guardStore.read()).sessions["worker-1"], undefined, "no episode is created for the stale settle");
});

test("an undelivered report for a stage the lane has left never reaches the leader on reconcile", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId, { title: "plan worker" });
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.runTokens.set("worker-1", "r:1");
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  const done = await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1, summary: "Plan ready." });
  assert.equal(done.ok, true);
  assert.equal(Object.values((await h.guardStore.read()).signals).filter((s) => s.laneId === h.lane.id).length, 1);

  // Advancing clears the attempt: its undelivered signal is dropped with it.
  await h.engine.advanceStage(h.leaderId, { lane: h.lane.id, stage: "plan", reason: "Plan ok" });
  h.deliveries.length = 0;
  assert.equal(Object.values((await h.guardStore.read()).signals).filter((s) => s.laneId === h.lane.id).length, 0, "the cleared attempt's signals are dropped");
  h.statuses.set(h.leaderId, "idle");
  await h.guard.reconcile();
  assert.ok(h.deliveries.every((d) => !/finished stage "plan"/u.test(d.text)), `no report for the old stage reaches the leader: ${JSON.stringify(h.deliveries)}`);

  // A signal persisted for an old stage that was never cleared is not delivered either: reconcile only delivers the
  // current stage and attempt.
  await h.guardStore.update((doc) => {
    doc.signals["stale-signal"] = {
      id: "stale-signal",
      laneId: h.lane.id,
      sessionId: "worker-1",
      stageId: "plan",
      attempt: 1,
      kind: "done",
      detail: { summary: "Stale plan" },
      createdAt: h.now().toISOString(),
      target: { type: "leader", sessionId: h.leaderId },
    };
  });
  await h.guard.reconcile();
  assert.ok(h.deliveries.every((d) => !/Stale plan/u.test(d.text)), "a signal for a stage the lane has left wakes nobody");
});

test("a clean leader settle clears the previous run's provider error from its stalled card", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId, { title: "node worker" });
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.statuses.set("worker-1", "running");

  // The failed run is recorded while the worker is active, so it raises no card yet.
  await h.guard.onRunEnd({
    id: h.leaderId,
    runToken: "l:1",
    failed: true,
    reason: "settled",
    error: "403 permission_error: Direct calls to this model are disabled",
    autoResumePending: false,
    at: h.now().getTime(),
  });
  assert.match((await h.guardStore.read()).sessions[h.leaderId]?.lastRunError ?? "", /403 permission_error/u);
  assert.equal(h.deliveries.length, 0);
  assert.equal((await h.store.read()).decisions.length, 0);

  // A clean settle of the same assignment clears it.
  await h.guard.onRunEnd({ id: h.leaderId, runToken: "l:2", failed: false, reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal((await h.guardStore.read()).sessions[h.leaderId]?.lastRunError, undefined);

  // The tree goes quiet: one nudge, then the stalled card, which names no error from the earlier run.
  h.statuses.set("worker-1", "idle");
  h.records.get("worker-1")!.subagent!.status = "completed";
  await h.guard.onRunEnd({ id: h.leaderId, runToken: "l:3", failed: false, reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 1);
  await h.guard.onRunEnd({ id: h.leaderId, runToken: "l:4", failed: false, reason: "settled", autoResumePending: false, at: h.now().getTime() });
  const state = await h.store.read();
  assert.equal(state.decisions.length, 1);
  assert.equal(state.decisions[0]!.impact.headline, "Lane stalled");
  assert.ok(!/Direct calls to this model are disabled/u.test(state.decisions[0]!.impact.detail), "no stale error on the card");
  assert.ok(!/last run ended with/u.test(state.decisions[0]!.impact.detail));
});

test("stopping the guard clears its cached preview state so it no longer claims worker completions", async () => {
  const h = await setup();
  await h.guard.checkSafetyNet();
  assert.equal(h.guard.isPreviewEnabledSync(), true, "a sweep records that the preview is on");

  h.setFactoryEnabled(false);
  h.engine.stop();
  assert.equal(h.guard.isPreviewEnabledSync(), false, "a stopped guard claims nothing");
});

test("a gateway shutdown stops the guard's timers without handing its guard-owned completions back", async () => {
  const h = await setup();
  await h.guard.checkSafetyNet();
  assert.equal(h.guard.isPreviewEnabledSync(), true, "a sweep records that the preview is on");

  // Subagents disposed after this settle as interrupted: the guard must still recognise its own node workers.
  h.engine.stop({ forShutdown: true });
  assert.equal(h.guard.isPreviewEnabledSync(), true, "a gateway shutdown keeps claiming its worker completions");

  // A later default stop (the preview was turned off) does clear it.
  h.engine.stop();
  assert.equal(h.guard.isPreviewEnabledSync(), false, "a default stop clears the preview state");
});

test("pausing keeps a node worker's engagement, records a finish while paused, and resume delivers its report to the leader", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "running");
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });

  await h.engine.pauseLane(h.lane.id);
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  const done = await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1, summary: "Plan ready." });
  assert.equal(done.ok, true);
  assert.equal(done.verdict, "accepted");
  assert.equal(h.deliveries.length, 0, "nothing is delivered while the lane is paused");

  const work = await h.guard.attemptWork(h.lane.id);
  assert.equal(work?.stageId, "plan");
  assert.equal(work?.attempt, 1);
  assert.deepEqual(work?.workers, [{ sessionId: "worker-1", terminal: "done", terminalAt: h.now().toISOString() }], "the engagement and recorded finish survive the pause");

  const resumed = await h.engine.resumeLane(h.lane.id);
  assert.equal(resumed.status, "running");
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId);
  assert.match(h.deliveries[0]!.text, /finished stage "plan", attempt 1/u);
  assert.equal(h.deliveries[0]!.text.includes("# Lane Leader: delegate stage plan"), false, "no fresh delegate brief goes out");
});

test("a boot-resumed worker whose run ended does not hold a resumed lane waiting; the stage brief goes out", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "running");
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  await h.engine.pauseLane(h.lane.id);
  // The worker's interrupted run resumed at boot and then its model refused, so its run is over with no terminal
  // record. Its task settled after its engagement; the boot mark outlives the run and is not evidence that the
  // worker is at work.
  h.statuses.set("worker-1", "idle");
  h.bootResumed.add("worker-1");
  h.advanceClock(1_000);
  const resumedTask = h.records.get("worker-1")!;
  resumedTask.subagent = { ...resumedTask.subagent!, status: "completed", endedAt: h.now().toISOString(), updatedAt: h.now().toISOString() };

  const resumed = await h.engine.resumeLane(h.lane.id);
  assert.equal(resumed.status, "running");
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId);
  assert.match(h.deliveries[0]!.text, /# Lane Leader: delegate stage plan \(factory-plan\), attempt 1/u, "the stage brief goes out");
  assert.equal(/still running this attempt/u.test(h.deliveries[0]!.text), false, "the dead worker is not named as still running");
});

test("an engaged worker whose interrupted run is still marked to resume is waited for on resume", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "idle");
  h.records.get("worker-1")!.runStartedAt = h.now().toISOString();
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  await h.engine.pauseLane(h.lane.id);

  await h.engine.resumeLane(h.lane.id);
  assert.equal(h.deliveries.length, 1);
  assert.match(h.deliveries[0]!.text, /Node worker worker-1 is still running this attempt/u);
  assert.equal(h.deliveries[0]!.text.includes("# Lane Leader: delegate stage plan"), false);
});

test("recovery leaves an engaged worker whose run ended to the guard, which nudges it and wakes the leader", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "idle");
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  // The worker's task settled after its engagement: its record is terminal and its endedAt follows the assignment.
  h.advanceClock(1_000);
  const settled = h.records.get("worker-1")!;
  settled.subagent = { ...settled.subagent!, status: "completed", endedAt: h.now().toISOString(), updatedAt: h.now().toISOString() };

  const recovered = await h.engine.recover();
  assert.deepEqual(recovered, [], "recovery sends neither a wait message nor a generic prompt for a dead worker");
  assert.equal(h.deliveries.length, 0);

  // Startup reconciliation nudges the dead worker once; its next run ending without a report wakes the leader.
  // The leader's own run is live while the sweep runs, as it is when it handed the stage to that worker.
  h.statuses.set(h.leaderId, "running");
  await h.guard.reconcile();
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, "worker-1");
  assert.match(h.deliveries[0]!.text, /factory_node_done/u);
  await h.guard.onRunEnd({ id: "worker-1", failed: false, runToken: "r:2", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.ok(
    h.deliveries.some((delivery) => delivery.sessionId === h.leaderId && /ended its run after one nudge/u.test(delivery.text)),
    "the leader is woken for the worker whose run ended without reporting",
  );
});

test("resuming while the engaged worker is still running tells the leader to wait, never sending a delegate brief", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "running");
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  await h.engine.pauseLane(h.lane.id);

  const resumed = await h.engine.resumeLane(h.lane.id);
  assert.equal(resumed.status, "running");
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId);
  assert.match(h.deliveries[0]!.text, /worker-1/u);
  assert.match(h.deliveries[0]!.text, /still running/u);
  assert.match(h.deliveries[0]!.text, /Wait for its completion/u);
  assert.equal(h.deliveries[0]!.text.includes("# Lane Leader: delegate stage"), false);

  // The worker finishes after the resume: the done signal wakes the leader once.
  h.runTokens.set("worker-1", "r:1");
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  const done = await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1, summary: "Plan ready." });
  assert.equal(done.ok, true);
  await h.guard.onRunEnd({ id: "worker-1", failed: false, runToken: "r:1", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 2);
  assert.equal(h.deliveries[1]!.sessionId, h.leaderId);
  assert.match(h.deliveries[1]!.text, /finished stage "plan", attempt 1/u);
  await h.guard.onRunEnd({ id: "worker-1", failed: false, runToken: "r:1", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 2, "a duplicate settle does not wake the leader again");
});

test("recovery leaves a lane with an engaged worker to that worker: its report is delivered and a running worker is waited for, never a generic prompt", async () => {
  // A worker that already reported: recovery delivers its recorded done wake to be judged, naming the worker.
  const reported = await setup();
  reported.registerWorker("worker-1", reported.leaderId);
  reported.statuses.set("worker-1", "running");
  await reported.guard.onFactoryWork({ callerSessionId: reported.leaderId, targetSessionId: "worker-1", via: "spawn" });
  await writeEvidence(reported.factoryDir, reported.lane.id, "plan", 1);
  const done = await reported.engine.nodeDone("worker-1", { lane: reported.lane.id, stage: "plan", attempt: 1, summary: "Plan ready." });
  assert.equal(done.ok, true);

  const reportedOutcomes = await reported.engine.recover();
  assert.deepEqual(reportedOutcomes, [{ laneId: reported.lane.id, action: "re-entered" }]);
  assert.equal(reported.deliveries.length, 1);
  assert.equal(reported.deliveries[0]!.sessionId, reported.leaderId);
  const reportText = reported.deliveries[0]!.text;
  assert.equal(
    reportText,
    nodeDoneWakeText(
      reported.lane,
      "plan",
      1,
      "worker-worker-1",
      "worker-1",
      attemptOutputDir(reported.factoryDir, reported.lane.id, "plan", 1),
      "Plan ready.",
    ),
    "the worker's done wake is delivered, naming it, not the generic recovery prompt",
  );
  assert.equal(reportText.includes("resumes after its leader conversation had no live run"), false);
  assert.equal(reportText.includes("spawn its node subagent"), false);
  assert.equal(reportText.includes("# Lane Leader: delegate stage"), false);
  assert.deepEqual(await reported.engine.recover(), [], "a second recovery re-enters and re-delivers nothing");
  assert.equal(reported.deliveries.length, 1);

  // A worker that did not report: recovery tells the leader to wait for it, naming it, and never delegates again.
  const running = await setup();
  running.registerWorker("worker-1", running.leaderId);
  running.statuses.set("worker-1", "running");
  await running.guard.onFactoryWork({ callerSessionId: running.leaderId, targetSessionId: "worker-1", via: "spawn" });

  const runningOutcomes = await running.engine.recover();
  assert.deepEqual(runningOutcomes, [{ laneId: running.lane.id, action: "re-entered" }]);
  assert.equal(running.deliveries.length, 1);
  assert.equal(running.deliveries[0]!.sessionId, running.leaderId);
  const waitText = running.deliveries[0]!.text;
  assert.equal(waitText, composeResumeWaitPrompt(running.lane, "plan", 1, ["worker-1"]));
  assert.match(waitText, /worker-1/u);
  assert.match(waitText, /Wait for its completion/u);
  assert.equal(waitText.includes("resumes after its leader conversation had no live run"), false);
  assert.equal(waitText.includes("spawn its node subagent"), false);
  assert.equal(waitText.includes("# Lane Leader: delegate stage"), false);
  assert.equal((await running.guard.attemptWork(running.lane.id))?.workers.length, 1, "the lane keeps its one engaged worker");
  assert.deepEqual(await running.engine.recover(), [], "a second recovery is idempotent");
  assert.equal(running.deliveries.length, 1, "and delivers no second message");
});

test("recovery reports a worker report that cannot reach its leader and never falls back to the generic prompt", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "running");
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  h.runTokens.set("worker-1", "r:1");
  assert.equal((await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1 })).ok, true);
  h.deliverErrors.set(h.leaderId, new Error("the leader conversation is busy"));

  const outcomes = await h.engine.recover();
  assert.deepEqual(outcomes, [{
    laneId: h.lane.id,
    action: "reentry_failed",
    error: "The node worker's report did not reach the lane's leader conversation.",
  }]);
  assert.equal(h.deliveries.some((each) => each.text.includes("resumes after its leader conversation had no live run")), false);
  // The report is never dropped on an unreachable leader: the guard's own Tier-3 card holds the lane for the operator,
  // and it is the card rather than a second recovery prompt that keeps recovery idempotent.
  const state = await h.store.read();
  assert.equal(state.lanes.find((lane) => lane.id === h.lane.id)!.status, "waiting_decision");
  assert.equal(state.decisions.filter((decision) => decision.laneId === h.lane.id && decision.impact.headline === "Lane stalled").length, 1);
  assert.deepEqual(await h.engine.recover(), [], "a lane waiting on the card is not recovered again");
});

test("a node worker can record factory_escalate while the lane is paused and resume delivers its escalation wake", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "running");
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  await h.engine.pauseLane(h.lane.id);

  const escalated = await h.engine.escalate("worker-1", {
    lane: h.lane.id,
    stage: "plan",
    tier: 2,
    title: "Which shape?",
    question: "A or B?",
    whatChanged: "A plan.",
    whyBlocked: "Two shapes.",
    recommendation: "A is smaller.",
    options: [{ id: "a", label: "Shape A", recommended: true }, { id: "b", label: "Shape B" }],
  });
  assert.equal(escalated.ok, true, "a paused lane accepts an engaged worker's escalation");
  assert.equal(escalated.routedTo, "leader");
  assert.equal(h.deliveries.length, 0);

  await h.engine.resumeLane(h.lane.id);
  assert.ok(h.deliveries.some((delivery) => delivery.sessionId === h.leaderId && /escalated on lane/u.test(delivery.text)));
  assert.equal(h.deliveries.some((delivery) => delivery.text.includes("# Lane Leader: delegate stage")), false);
});

test("retrying a recovery card while an engaged worker has reported delivers its report instead of a delegate brief", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "running");
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  h.runTokens.set("worker-1", "r:1");
  assert.equal((await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1, summary: "Plan ready." })).ok, true);
  const escalated = await h.engine.escalate(h.leaderId, {
    lane: h.lane.id,
    stage: "plan",
    tier: 3,
    title: "Lane stalled",
    question: "Retry the stage?",
    whatChanged: "A worker reported.",
    whyBlocked: "The report did not reach the leader.",
    recommendation: "Retry the stage.",
    options: [{ id: "retry", label: "Retry the stage", recommended: true }, { id: "hold", label: "Hold" }],
  });
  assert.equal(escalated.ok, true);
  const card = (await h.store.read()).decisions.find((decision) => decision.status === "open")!;
  h.deliveries.length = 0;

  const answered = await h.engine.answerDecision(card.id, { optionId: "retry" });
  assert.equal(answered.lane.status, "running");
  const report = h.deliveries.find((delivery) => delivery.sessionId === h.leaderId);
  assert.ok(report, "the recorded report reaches the leader");
  assert.match(report.text, /finished stage "plan", attempt 1/u);
  assert.equal(report.text.includes("# Lane Leader: delegate stage"), false, "no second worker is delegated");
});

test("recovery replacing a gone leader with a dead engaged worker tells the new leader to wait for the guard", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "idle");
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.advanceClock(1_000);
  const deadTask = h.records.get("worker-1")!;
  deadTask.subagent = { ...deadTask.subagent!, status: "completed", endedAt: h.now().toISOString(), updatedAt: h.now().toISOString() };
  const goneLeader = h.leaderId;
  h.records.delete(goneLeader);

  const outcomes = await h.engine.recover();
  assert.deepEqual(outcomes, [{ laneId: h.lane.id, action: "re-entered" }]);
  const newLeader = (await h.store.read()).lanes.find((lane) => lane.id === h.lane.id)!.leaderSessionId!;
  assert.notEqual(newLeader, goneLeader);
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, newLeader);
  assert.match(h.deliveries[0]!.text, /ended this attempt without reporting/u);
  assert.equal(h.deliveries[0]!.text.includes("# Lane Leader: delegate stage"), false, "the new leader is not sent to delegate a second worker");
});

test("recovery with the leader and its engaged worker both deleted sends the normal brief and starts one new worker", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "running");
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  const goneLeader = h.leaderId;
  h.records.delete(goneLeader);
  h.records.delete("worker-1");

  const outcomes = await h.engine.recover();
  assert.deepEqual(outcomes, [{ laneId: h.lane.id, action: "re-entered" }]);
  const state = await h.store.read();
  const newLeader = state.lanes.find((lane) => lane.id === h.lane.id)!.leaderSessionId!;
  assert.notEqual(newLeader, goneLeader);
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, newLeader);
  assert.match(h.deliveries[0]!.text, /# Lane Leader: delegate stage plan \(factory-plan\), attempt 1/u);
  assert.equal(h.deliveries[0]!.text.includes("still running this attempt"), false, "a deleted worker is not at work");

  // The new leader delegates once: only the fresh worker exists under it.
  h.registerWorker("worker-2", newLeader, { title: "plan attempt 1" });
  await h.guard.onFactoryWork({ callerSessionId: newLeader, targetSessionId: "worker-2", via: "spawn" });
  h.statuses.set("worker-2", "running");
  const children = [...h.records.values()].filter((record) => record.parentId === newLeader && record.subagent !== undefined);
  assert.deepEqual(children.map((record) => record.id), ["worker-2"]);
});

test("recovery does not raise a false Lane has no leader card when a replaced leader was created but refused the message", async () => {
  const h = await setup();
  const goneLeader = h.leaderId;
  h.records.delete(goneLeader);
  h.deliverErrors.set("leader-2", new Error("the new conversation is busy"));

  const outcomes = await h.engine.recover();
  assert.deepEqual(outcomes, [{ laneId: h.lane.id, action: "reentry_failed", error: "the new conversation is busy" }]);
  const state = await h.store.read();
  assert.equal(state.lanes.find((lane) => lane.id === h.lane.id)!.leaderSessionId, "leader-2");
  assert.equal(state.decisions.some((decision) => decision.impact.headline === "Lane has no leader"), false);
});

test("an answered card while its worker still runs carries the operator's words in the wait message", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "running");
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  const escalated = await h.engine.escalate(h.leaderId, {
    lane: h.lane.id,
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
  const card = (await h.store.read()).decisions.find((decision) => decision.status === "open")!;
  h.deliveries.length = 0;

  const answered = await h.engine.answerDecision(card.id, { text: "Make it ZEBRA blue" });
  assert.equal(answered.lane.status, "running");
  assert.equal(h.deliveries.length, 1);
  const message = h.deliveries[0]!.text;
  assert.match(message, /Make it ZEBRA blue/u, "the operator's words reach the leader");
  assert.match(message, /still running this attempt/u, "the leader is told to wait for the worker");
  assert.equal(message.includes("# Lane Leader: delegate stage"), false, "no second worker is delegated");
});

test("an answered card during a worker's ready-before-prompt gap starts no second worker and carries the words", async () => {
  const h = await setup();
  // The child's runtime is ready while its registry save from starting to running is still in flight: live status is
  // idle and the record still says starting.
  h.registerWorker("worker-1", h.leaderId, { subagentStatus: "starting" });
  h.statuses.set("worker-1", "idle");
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  const escalated = await h.engine.escalate(h.leaderId, {
    lane: h.lane.id,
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
  const card = (await h.store.read()).decisions.find((decision) => decision.status === "open")!;
  h.deliveries.length = 0;

  const answered = await h.engine.answerDecision(card.id, { text: "Make it ZEBRA blue" });
  assert.equal(answered.lane.status, "running");
  assert.equal(h.deliveries.length, 1);
  const message = h.deliveries[0]!.text;
  assert.match(message, /Make it ZEBRA blue/u);
  assert.match(message, /still running this attempt/u);
  assert.equal(message.includes("# Lane Leader: delegate stage"), false, "no second worker is delegated");
});

test("a reused worker engaged by sessions_send before its prompt starts holds the lane like a fresh spawn", async () => {
  const h = await setup();
  h.registerWorker("impl-worker", h.leaderId, { subagentStatus: "completed", endedAt: h.now().toISOString() });
  h.advanceClock(1_000);
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "impl-worker", via: "send" });
  const escalated = await h.engine.escalate(h.leaderId, {
    lane: h.lane.id,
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
  const card = (await h.store.read()).decisions.find((decision) => decision.status === "open")!;
  h.deliveries.length = 0;

  const answered = await h.engine.answerDecision(card.id, { text: "Make it ZEBRA blue" });
  assert.equal(answered.lane.status, "running");
  assert.equal(h.deliveries.length, 1);
  const message = h.deliveries[0]!.text;
  assert.match(message, /Make it ZEBRA blue/u);
  assert.match(message, /still running this attempt/u);
  assert.equal(message.includes("# Lane Leader: delegate stage"), false);
});

test("an assignment whose send failed stops counting as at work after the grace window, so the answer delegates again", async () => {
  const h = await setup();
  h.registerWorker("impl-worker", h.leaderId, { subagentStatus: "completed", endedAt: h.now().toISOString() });
  h.advanceClock(1_000);
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "impl-worker", via: "send" });
  // The send fails before any run starts; a minute later the assignment is no longer evidence of work.
  h.advanceClock(60_000);
  const escalated = await h.engine.escalate(h.leaderId, {
    lane: h.lane.id,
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
  const card = (await h.store.read()).decisions.find((decision) => decision.status === "open")!;
  h.deliveries.length = 0;

  const answered = await h.engine.answerDecision(card.id, { text: "Make it ZEBRA blue" });
  assert.equal(answered.lane.status, "running");
  assert.equal(h.deliveries.length, 1);
  const message = h.deliveries[0]!.text;
  assert.match(message, /# Lane Leader: delegate stage plan/u, "the stage brief goes out again");
  assert.match(message, /Make it ZEBRA blue/u, "the operator's words still reach the leader");
});

test("a completed terminal newer than the assignment means the worker reported for it and is not waiting to start", async () => {
  const h = await setup();
  h.registerWorker("impl-worker", h.leaderId, { subagentStatus: "completed", endedAt: h.now().toISOString() });
  h.advanceClock(1_000);
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "impl-worker", via: "send" });
  h.advanceClock(1_000);
  await h.guard.recordTerminal({
    sessionId: "impl-worker",
    laneId: h.lane.id,
    role: "node",
    stageId: "plan",
    attempt: 1,
    runToken: "r:2",
    kind: "done",
    tool: "factory_node_done",
    detail: { summary: "done" },
  });
  const escalated = await h.engine.escalate(h.leaderId, {
    lane: h.lane.id,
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
  const card = (await h.store.read()).decisions.find((decision) => decision.status === "open")!;
  h.deliveries.length = 0;

  const answered = await h.engine.answerDecision(card.id, { text: "Make it ZEBRA blue" });
  assert.equal(answered.lane.status, "running");
  assert.equal(h.deliveries.length, 1);
  assert.match(h.deliveries[0]!.text, /finished stage "plan", attempt 1/u, "the recorded report is delivered to be judged");
  assert.equal(h.deliveries[0]!.text.includes("# Lane Leader: delegate stage"), false);
});

test("a settled worker whose task ended after its assignment does not count as at work", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  h.advanceClock(1_000);
  const settled = h.records.get("worker-1")!;
  settled.subagent = { ...settled.subagent!, status: "completed", endedAt: h.now().toISOString(), updatedAt: h.now().toISOString() };
  await h.engine.pauseLane(h.lane.id);
  const resumed = await h.engine.resumeLane(h.lane.id);
  assert.equal(resumed.status, "running");
  assert.equal(h.deliveries.length, 1);
  assert.match(h.deliveries[0]!.text, /# Lane Leader: delegate stage plan/u, "the settled worker is not waited for");
});

test("finishing while the leader's card is open stays quiet, and the answer carries the words and the report", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "running");
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  const escalated = await h.engine.escalate(h.leaderId, {
    lane: h.lane.id,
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
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  h.runTokens.set("worker-1", "r:1");
  const done = await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1, summary: "Plan ready." });
  assert.equal(done.ok, true, "a finish is recorded while the leader's card is open");
  assert.equal(done.verdict, "accepted");
  await h.guard.onRunEnd({ id: "worker-1", failed: false, runToken: "r:1", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 0, "nothing is delivered while the card is open");
  const refused = await h.engine.advanceStage(h.leaderId, { lane: h.lane.id, stage: "plan", reason: "too early" });
  assert.equal(refused.ok, false, "the leader's advance stays refused while the card is open");
  assert.equal(refused.code, "stale_stage");

  const card = (await h.store.read()).decisions.find((decision) => decision.status === "open")!;
  const answered = await h.engine.answerDecision(card.id, { text: "Make it ZEBRA blue" });
  assert.equal(answered.lane.status, "running");
  assert.equal(h.deliveries.length, 1);
  const message = h.deliveries[0]!.text;
  assert.match(message, /Make it ZEBRA blue/u, "the operator's words reach the leader");
  assert.match(message, /finished stage "plan", attempt 1/u, "the leader is pointed at the finished report");
  assert.equal(message.includes("# Lane Leader: delegate stage"), false, "no second worker is delegated");
});

test("a guard recovery card answered in the operator's own words carries them with the wait for a running worker", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "running");
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  const escalated = await h.engine.escalate(h.leaderId, {
    lane: h.lane.id,
    stage: "plan",
    tier: 3,
    title: "Lane stalled",
    question: "What should the lane do?",
    whatChanged: "A worker is still running.",
    whyBlocked: "The leader could not be reached.",
    recommendation: "Keep waiting.",
    options: [{ id: "retry", label: "Retry the stage", recommended: true }, { id: "hold", label: "Hold" }],
  });
  assert.equal(escalated.ok, true);
  const card = (await h.store.read()).decisions.find((decision) => decision.status === "open")!;
  h.deliveries.length = 0;

  await h.engine.answerDecision(card.id, { text: "Use the ZEBRA path" });
  assert.equal(h.deliveries.length, 1);
  const message = h.deliveries[0]!.text;
  assert.match(message, /Use the ZEBRA path/u);
  assert.match(message, /still running this attempt/u);
  assert.equal(message.includes("# Lane Leader: delegate stage"), false);
});

test("a guard recovery card answered in the operator's own words carries them with the reported wake", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "running");
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  h.runTokens.set("worker-1", "r:1");
  assert.equal((await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1, summary: "Plan ready." })).ok, true);
  const escalated = await h.engine.escalate(h.leaderId, {
    lane: h.lane.id,
    stage: "plan",
    tier: 3,
    title: "Lane stalled",
    question: "What should the lane do?",
    whatChanged: "A worker reported.",
    whyBlocked: "The report did not reach the leader.",
    recommendation: "Judge the report.",
    options: [{ id: "retry", label: "Retry the stage", recommended: true }, { id: "hold", label: "Hold" }],
  });
  assert.equal(escalated.ok, true);
  const card = (await h.store.read()).decisions.find((decision) => decision.status === "open")!;
  h.deliveries.length = 0;

  await h.engine.answerDecision(card.id, { text: "Use the ZEBRA path" });
  assert.equal(h.deliveries.length, 1);
  const message = h.deliveries[0]!.text;
  assert.match(message, /Use the ZEBRA path/u);
  assert.match(message, /finished stage "plan", attempt 1/u);
  assert.equal(message.includes("# Lane Leader: delegate stage"), false);
});

test("a node worker's escalation is recorded while the leader's card is open and carried with the answer", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "running");
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  const escalated = await h.engine.escalate(h.leaderId, {
    lane: h.lane.id,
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
  const nodeEscalation = await h.engine.escalate("worker-1", {
    lane: h.lane.id,
    stage: "plan",
    tier: 2,
    title: "Which file?",
    question: "Which file should change?",
    whatChanged: "Nothing.",
    whyBlocked: "Two candidates.",
    recommendation: "src/feature.txt",
    options: [{ id: "a", label: "src/feature.txt", recommended: true }],
  });
  assert.equal(nodeEscalation.ok, true, "a node escalation is recorded while the leader's card is open");
  assert.equal(h.deliveries.length, 0);
  const card = (await h.store.read()).decisions.find((decision) => decision.status === "open")!;
  const answered = await h.engine.answerDecision(card.id, { text: "Make it ZEBRA blue" });
  assert.equal(answered.lane.status, "running");
  assert.equal(h.deliveries.length, 1);
  const message = h.deliveries[0]!.text;
  assert.match(message, /Make it ZEBRA blue/u);
  assert.match(message, /escalated on lane/u, "the leader is pointed at the worker escalation");
  assert.equal(message.includes("# Lane Leader: delegate stage"), false);
});

test("deliverReport re-delivers a recorded report to the leader and reassignLeader repoints undelivered signals", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId);
  h.statuses.set("worker-1", "running");
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });
  await writeEvidence(h.factoryDir, h.lane.id, "plan", 1);
  h.runTokens.set("worker-1", "r:1");
  assert.equal((await h.engine.nodeDone("worker-1", { lane: h.lane.id, stage: "plan", attempt: 1 })).ok, true);
  await h.guard.onRunEnd({ id: "worker-1", failed: false, runToken: "r:1", reason: "settled", autoResumePending: false, at: h.now().getTime() });
  assert.equal(h.deliveries.length, 1);
  assert.equal(h.deliveries[0]!.sessionId, h.leaderId);

  const work = await h.guard.attemptWork(h.lane.id);
  assert.deepEqual(work?.workers, [{ sessionId: "worker-1", terminal: "done", terminalAt: h.now().toISOString() }]);
  assert.equal(await h.guard.deliverReport(h.lane.id, "plan", 1), true, "the report is re-delivered to be judged on resume");
  assert.equal(h.deliveries.length, 2);
  assert.equal(h.deliveries[1]!.sessionId, h.leaderId);
  assert.match(h.deliveries[1]!.text, /finished stage "plan", attempt 1/u);
  assert.equal(await h.guard.deliverReport(h.lane.id, "implement", 1), false);
  assert.equal(await h.guard.deliverReport(h.lane.id, "plan", 2), false);
  assert.equal(h.deliveries.length, 2);

  // A new undelivered signal follows a replacement leader conversation.
  const fresh = await setup();
  fresh.registerWorker("worker-2", fresh.leaderId);
  fresh.statuses.set("worker-2", "running");
  await fresh.guard.onFactoryWork({ callerSessionId: fresh.leaderId, targetSessionId: "worker-2", via: "spawn" });
  await writeEvidence(fresh.factoryDir, fresh.lane.id, "plan", 1);
  fresh.runTokens.set("worker-2", "r:1");
  assert.equal((await fresh.engine.nodeDone("worker-2", { lane: fresh.lane.id, stage: "plan", attempt: 1 })).ok, true);
  const before = Object.values((await fresh.guardStore.read()).signals).find((signal) => signal.laneId === fresh.lane.id)!;
  assert.deepEqual(before.target, { type: "leader", sessionId: fresh.leaderId });
  await fresh.guard.reassignLeader(fresh.lane.id, "leader-replacement");
  const after = (await fresh.guardStore.read()).signals[before.id]!;
  assert.deepEqual(after.target, { type: "leader", sessionId: "leader-replacement" });
});
