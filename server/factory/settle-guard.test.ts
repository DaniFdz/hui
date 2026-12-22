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
import { createFactoryEngine, type FactoryEngine } from "./engine.ts";
import { FactoryGuardStore, classifyFactoryGuard } from "./guard-store.ts";
import { attemptOutputDir } from "./leader.ts";
import {
  FACTORY_SAFETY_NET_MS,
  FactoryGuard,
} from "./settle-guard.ts";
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

async function setup(options: { factoryPreview?: boolean } = {}) {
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
  const statuses = new Map<string, SessionStatus>();
  const runTokens = new Map<string, string>();
  const lastActivities = new Map<string, number>();
  const snippets = new Map<string, string>();
  const watchersBySession = new Map<string, Array<Pick<Watcher, "state">>>();
  const deliveries: Array<{ sessionId: string; text: string }> = [];
  const deliverErrors = new Map<string, Error>();

  const deliver = async (sessionId: string, text: string): Promise<"sent"> => {
    const err = deliverErrors.get(sessionId);
    if (err) throw err;
    deliveries.push({ sessionId, text });
    return "sent";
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
    watchersOf: (id) => watchersBySession.get(id) ?? [],
    factoryDir,
    now,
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

  function registerWorker(id: string, parentId: string, opts?: { title?: string; subagentStatus?: "starting" | "running" | "completed" | "interrupted" }) {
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
    statuses,
    runTokens,
    lastActivities,
    snippets,
    watchersBySession,
    deliveries,
    deliverErrors,
    registerWorker,
    advanceClock: (ms: number) => { clock += ms; },
    setFactoryEnabled: (v: boolean) => { factoryEnabled = v; },
    now,
  };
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

test("startup reconciliation delivers persisted undelivered signals and wakes leader for interrupted workers", async () => {
  const h = await setup();
  h.registerWorker("worker-1", h.leaderId, { subagentStatus: "interrupted" });
  await h.guard.onFactoryWork({ callerSessionId: h.leaderId, targetSessionId: "worker-1", via: "spawn" });

  await h.guard.reconcile();
  assert.ok(h.deliveries.some((d) => d.sessionId === h.leaderId && /interrupted by a gateway restart/u.test(d.text)));
});
