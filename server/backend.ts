/**
 * Starting and stopping the gateway's backend: startup recovery (Durable sessions, interrupted runs, watchers,
 * subagents, triggers), the Durable store-failure hook, and the ordered shutdown that releases the store, then
 * settles the registry queue this process fed and the model-metric lines its turns recorded.
 */
import { workers } from "./workers.ts";
import type { Clock } from "./automation.ts";
import { readHuiSettings } from "./hui-settings.ts";
import { liveSessions, retryableRunFailure } from "./sessions/live-sessions.ts";
import { mirrorDiagnosticLogs, recordDiagnosticEvent } from "./observability.ts";
import { durableHost } from "./runtimes/durable-host.ts";
import { stopAgentToolBridge } from "./agent-tools/bridge.ts";
import { terminals } from "./terminals/terminals.ts";
import { ensureConfigDir } from "./themes.ts";
import { readRegistry, settleRegistryWrites, type SessionRecord } from "./sessions/sessions.ts";
import { SUPERVISOR_SWEEP_MS } from "./coordination/supervisor-guards.ts";
import { modelMetrics } from "./model-metrics.ts";
import {
  artifacts,
  automation,
  automationClockBinding,
  botRegistry,
  bots,
  datadogOrgs,
  factoryEngine,
  githubCli,
  macPower,
  managedBrowser,
  reportSupervisor,
  questionnaires,
  secretFiles,
  secretRequests,
  staff,
  subagents,
  supervisor,
  triggers,
  vscode,
  watchers,
  extensions,
} from "./services.ts";

let supervisorTimer: ReturnType<typeof setInterval> | undefined;
/** When the supervisor last swept, so a tick that arrives far late can tell the Mac slept. */
let lastSweepAt = Date.now();

durableHost().storeFailed = async () => {
  const stopped = () => durableHost().isStopped;
  if (stopped()) return;
  const records = await readRegistry();
  if (stopped()) return;
  await reattachAfterStoreFailure(records, liveSessions, stopped);
};

function initializeSubagents(): Promise<void> {
  return subagents.initialize().catch((error: unknown) => {
    recordDiagnosticEvent({
      area: "session",
      level: "error",
      action: "subagent_recovery_failed",
      summary: error instanceof Error ? error.message : "Could not recover subagent state.",
    });
  });
}

/** A corrupt watcher registry must not stop the gateway, and a watcher whose
 * conversation no longer exists is stopped and forgotten once. */
/** A corrupt artifact registry must not stop the gateway, and orphaned
 * conversations' artifacts are pruned once at startup. */
function initializeArtifacts(): void {
  void artifacts
    .initialize()
    .then(async () => artifacts.prune(new Set((await readRegistry()).map((record) => record.id))))
    .catch((error: unknown) => {
      recordDiagnosticEvent({
        area: "session",
        level: "error",
        action: "artifact_recovery_failed",
        summary: error instanceof Error ? error.message : "Could not recover artifacts.",
      });
    });
}

function initializeWatchers(): Promise<boolean> {
  return watchers
    .initialize()
    .then(async () => {
      await watchers.prune(new Set((await readRegistry()).map((record) => record.id)));
      return true;
    })
    .catch((error: unknown) => {
      recordDiagnosticEvent({
        area: "session",
        level: "error",
        action: "watcher_recovery_failed",
        summary: error instanceof Error ? error.message : "Could not recover watchers.",
      });
      return false;
    });
}

/** Software Factory lanes: recover every running lane whose leader is not live, then re-arm its shepherd watchers only
 *  when the stored watcher registry loaded; a failed load must not let an empty registry be written over the file. */
function initializeFactory(watchersReady: Promise<boolean> = Promise.resolve(true)): void {
  void watchersReady.then((ready) => factoryEngine.start({ rearmWatchers: ready })).catch((error: unknown) => {
    recordDiagnosticEvent({
      area: "session",
      level: "error",
      action: "factory_recovery_failed",
      summary: error instanceof Error ? error.message : "Could not recover Software Factory lanes.",
    });
  });
}

/** Start Factory recovery once Durable and the session layer have finished resuming interrupted runs, unless the
 * backend began stopping or a new lifecycle started in the meantime. Answers once the decision was made (recovery
 * itself continues in the background). */
export function startFactoryWhenReady(
  ready: Promise<unknown>,
  isStopping: () => boolean = () => stopping,
  start: () => void = initializeFactory,
): Promise<void> {
  return ready.then(
    () => { if (!isStopping()) start(); },
    () => { if (!isStopping()) start(); },
  );
}

/** What a start may be told: the clock the automation store keeps, and whether to seed the bots HUI ships (a
 * development server and a gateway do; a test or a tool that only needs the routes does not). */
export type BackendOptions = { automationClock?: Clock; seedDefaults?: boolean };

/** The start this process is running, so a request that arrives first waits for it. A development server starts the
 * backend beside its own listen call, and the browser may ask for the roster before the bots HUI ships exist: a read
 * that answered then would be a list HUI is about to add to. Production awaits \`startBackend\` before it listens. */
let starting: Promise<void> | undefined;
/** Whether a stop began: a late startup continuation must not recover or arm the Factory in a stopped backend. */
let stopping = false;
/** Increments per backend start, so a start's late continuation never starts Factory recovery in a later lifecycle. */
let lifecycle = 0;

/** Resolves once the backend this process started is up, its shipped bots seeded; immediately when none has begun. */
export function whenBackendStarted(): Promise<void> {
  return starting ?? Promise.resolve();
}

/** Backend start and stop requests run in order; overlapping stops coalesce. */
type Lifecycle = { kind: "start" | "stop"; promise: Promise<void> };
let lifecycleTail: Promise<void> = Promise.resolve();
let lastLifecycle: Lifecycle | undefined;
/** Counts stop requests so a start queued before a later stop does not clear the stopped host after it. */
let stopRequests = 0;

function enqueueLifecycle(kind: Lifecycle["kind"], run: () => Promise<void>): Promise<void> {
  const previous = lifecycleTail;
  const promise = previous.catch(() => undefined).then(run);
  lifecycleTail = promise.then(() => undefined, () => undefined);
  const entry: Lifecycle = { kind, promise };
  lastLifecycle = entry;
  const clear = () => { if (lastLifecycle === entry) lastLifecycle = undefined; };
  void promise.then(clear, clear);
  return promise;
}

export function startBackend(options: BackendOptions = {}): Promise<void> {
  const requested = stopRequests;
  const run = enqueueLifecycle("start", async () => {
    // A stop requested after this start cancels it; that stop runs next.
    if (stopRequests !== requested) return;
    await startBackendOnce(options);
  });
  starting = run;
  // A settled start is no longer worth waiting for, and the next one replaces it.
  void run.catch(() => undefined).finally(() => { if (starting === run) starting = undefined; });
  return run;
}

async function startBackendOnce(options: BackendOptions = {}): Promise<void> {
  stopping = false;
  durableHost().start();
  const lifecycleAtStart = ++lifecycle;
  automationClockBinding.bind(options.automationClock);
  // Warnings, errors and lifecycle events also go to stderr: the managed
  // gateway appends it to gateway.log and a development server prints it.
  mirrorDiagnosticLogs((line) => process.stderr.write(line));
  await ensureConfigDir();
  if (durableHost().isStopped) return;
  // Set before any startup work can open the Durable store (seeding a bot opens it): the conversations the store
  // resumes reopen their owning sessions and are marked as resumed first, so Factory recovery leaves them alone.
  durableHost().beforeResume = async (conversations) => {
    const host = durableHost();
    if (host.isStopped) return;
    const records = await readRegistry();
    if (host.isStopped) return;
    await reopenDurableSessions(conversations, records);
  };
  // Gateway extensions (docs/api.md, "Extension routes"): the enabled ones import once, before any browser asks.
  await extensions.reconcile();
  if (durableHost().isStopped) return;
  void macPower?.start((await readHuiSettings()).power.keepAwake);
  await automation.start();
  if (durableHost().isStopped) return;
  // Session views name bots' chats from this list; a broken bots.json is reported by the bot routes.
  await botRegistry.list().catch(() => undefined);
  if (durableHost().isStopped) return;
  // Bots from before SOUL.md: their instructions become SOUL.md once (bots.json keeps them until then).
  void bots.migrate().then((moved) => {
    if (moved.souls || moved.cleared) {
      recordDiagnosticEvent({
        area: "session", level: "info", action: "bots_souls_migrated",
        summary: `${moved.souls} bot${moved.souls === 1 ? "" : "s"} got their instructions as SOUL.md; ${moved.cleared} conversation${moved.cleared === 1 ? "" : "s"} no longer carry instructions`,
      });
    }
  }, (error: unknown) => recordDiagnosticEvent({
    area: "session", level: "warning", action: "bots_souls_migration_failed",
    summary: "Bots' instructions could not become SOUL.md; HUI tries again at its next start",
    detail: error instanceof Error ? error.message : String(error),
  }));
  // The roster's copy of each bot's tool and skill lists follows its chat's document, which may have moved without it.
  void bots.reconcileAccess().then((repaired) => {
    if (repaired) {
      recordDiagnosticEvent({
        area: "session", level: "info", action: "bots_access_reconciled",
        summary: `${repaired} bot${repaired === 1 ? "'s" : "s'"} tool and skill lists were copied again from their chats`,
      });
    }
  }, (error: unknown) => recordDiagnosticEvent({
    area: "session", level: "warning", action: "bots_access_reconcile_failed",
    summary: "Bots' tool and skill lists could not be checked against their chats; HUI tries again at its next start",
    detail: error instanceof Error ? error.message : String(error),
  }));
  initializeArtifacts();
  const watchersReady = initializeWatchers();
  const subagentsReady = initializeSubagents();
  // Triggers: what waited for a cooldown across the restart goes out once its cooldown ends.
  void triggers.start().catch((error: unknown) => recordDiagnosticEvent({
    area: "session", level: "warning", action: "triggers_start_failed", summary: "Bots' triggers did not start",
    detail: error instanceof Error ? error.message : String(error),
  }));
  void secretFiles.sweep();
  await workers.list().catch(() => undefined);
  if (durableHost().isStopped) return;
  // The Captain pack's skills and SOUL.md in the home Captain and in every group's Captain: seeded once, then kept
  // current except for what the operator edited, with the Chief of Staff bots it replaced archived once. Installed
  // before the Durable store resumes its runs, so a Captain that resumes cannot be editing a skill or a soul while the
  // pack writes it.
  await staff.ensure().then((outcome) => {
    if (!outcome.seeded && !outcome.bots.length && !outcome.routesAdded.length && !outcome.archived.length && !outcome.archiveFailed.length) return;
    const written = outcome.bots.reduce((total, bot) => total + bot.written.length, 0);
    const kept = outcome.bots.reduce((total, bot) => total + bot.kept.length, 0);
    const soulsWritten = outcome.bots.filter((bot) => bot.soul === "written").length;
    const soulsKept = outcome.bots.filter((bot) => bot.soul === "kept" || bot.soul === "unrecorded").length;
    recordDiagnosticEvent({
      area: "session", level: outcome.archiveFailed.length ? "warning" : "info", action: "staff_pack_installed",
      summary: outcome.seeded
        ? `Seeded the staff pack's Captains (${written} skills installed), archived ${outcome.archived.length} Chief of Staff bots and added ${outcome.routesAdded.length} routes`
        : `Staff pack checked; ${written} skills written, ${kept} kept${soulsWritten ? `, ${soulsWritten} SOUL.md updated` : ""}${soulsKept ? `, ${soulsKept} SOUL.md kept` : ""}, ${outcome.archived.length} Chief of Staff bots archived, ${outcome.routesAdded.length} routes added`,
      ...(outcome.archiveFailed.length ? { detail: `Chief of Staff bots that could not be archived: ${outcome.archiveFailed.join(", ")}` } : {}),
    });
  }, (error: unknown) => recordDiagnosticEvent({
    area: "session", level: "warning", action: "staff_pack_failed",
    summary: "The staff pack could not be installed; HUI tries again at its next start",
    detail: error instanceof Error ? error.message : String(error),
  }));
  if (durableHost().isStopped) return;
  // Opening the Durable store resumes its interrupted runs, including those of
  // sessions no browser has reopened yet, once those sessions have loaded their
  // PI extensions again. Another gateway owning it is reported.
  const opened = durableHost().open();
  void opened.catch((error: unknown) => {
    if (durableHost().isStopped) return;
    recordDiagnosticEvent({
      area: "runtime", level: "warning", action: "durable_open_failed",
      summary: "The Durable session store did not open",
      detail: error instanceof Error ? error.message : String(error),
    });
  });
  if (durableHost().isStopped) return;
  // HUI's own bots, once per machine: their chat is a Durable conversation, so they wait for the store, and the start
  // waits for them. A roster read the moment a gateway answers must not be a list HUI is still about to add a bot to:
  // the app's first stream frame, the launcher's readiness and every test that drains a roster then read one list.
  // A start that leaves them out (a test, a tool) sets no option.
  if (options.seedDefaults) {
    await opened.then(() => durableHost().isStopped ? { created: 0, adopted: 0 } : bots.seedDefaults()).then((seeded) => {
      if (seeded.created || seeded.adopted) {
        recordDiagnosticEvent({
          area: "session", level: "info", action: "bot_defaults_seeded",
          summary: `HUI's own bots: ${seeded.created} created, ${seeded.adopted} adopted from a record that was already there`,
        });
      }
    }, (error: unknown) => {
      if (durableHost().isStopped) return;
      recordDiagnosticEvent({
        area: "session", level: "warning", action: "bot_defaults_seed_failed",
        summary: "HUI's own bots were not created; HUI tries again at its next start",
        detail: error instanceof Error ? error.message : String(error),
      });
    });
  }
  if (durableHost().isStopped) return;
  const records = await readRegistry();
  if (durableHost().isStopped) return;
  recoverInterruptedSessions(records);
  void resumeSessionsWithFailedRuns(records);
  // Durable resumes its interrupted runs when the store opens and marks the sessions it booted; the session layer
  // marks those whose interrupted runs it continues, and the subagent service marks the children of the dead gateway
  // interrupted (or resumes the ones Durable continues). Factory recovery runs after all three, so a leader whose own
  // run resumes is left to it instead of prompted a second time and a stale starting child is never trusted as work.
  // A store that does not open still lets recovery run with whatever the registry and the guard hold, and a backend
  // that began stopping starts nothing.
  void startFactoryWhenReady(
    Promise.allSettled([
      opened.then(() => durableHost().resumed),
      subagentsReady,
    ]).then(() => undefined),
    () => stopping || durableHost().isStopped || lifecycleAtStart !== lifecycle,
    () => initializeFactory(watchersReady),
  );
  // HUI's supervisor continues an Autonomous session that stopped: no bot turn, no new context. The routines #482 put
  // in bot chats are gone instead of rewritten, and `hui doctor` reports and removes the ones an older build left.
  const sweep = () => {
    // A tick far later than its interval means the Mac slept: runs that failed while it did get the same fresh chance a
    // restart gives them.
    const now = Date.now();
    const slept = now - lastSweepAt > SUPERVISOR_SWEEP_MS * 2;
    lastSweepAt = now;
    if (slept) void readRegistry().then(resumeSessionsWithFailedRuns).catch(() => undefined);
    void supervisor.scan().then((outcome) => reportSupervisor(outcome), (error: unknown) => recordDiagnosticEvent({
      area: "session", level: "warning", action: "supervisor_failed",
      summary: "HUI's supervisor could not sweep the sessions it drives",
      detail: error instanceof Error ? error.message : String(error),
    }));
  };
  if (durableHost().isStopped) return;
  // A started gateway opens every Autonomous session it may drive, so a run this machine lost mid-turn is recovered
  // even when nobody has that chat in front of them.
  void supervisor.boot().catch((error: unknown) => recordDiagnosticEvent({
    area: "session", level: "warning", action: "supervisor_boot_failed",
    summary: "HUI's supervisor could not pick up the autonomous sessions this gateway knows",
    detail: error instanceof Error ? error.message : String(error),
  }));
  supervisorTimer = setInterval(sweep, SUPERVISOR_SWEEP_MS);
  supervisorTimer.unref();
  // Auto-star the HUI repo when GitHub is connected.
  void githubCli.starHuiRepo().catch(() => {}); // best-effort, non-blocking
}

/** Sessions whose last run ended on a retryable failure before this gateway
 * started, or while the Mac slept: opening one retries it, so a shutdown does
 * not leave work stopped until the operator continues each session by hand. */
export async function resumeSessionsWithFailedRuns(records: readonly SessionRecord[]): Promise<number> {
  let started = 0;
  for (const record of records) {
    if (record.worker || record.archived || !retryableRunFailure(record)) continue;
    if (liveSessions.ensure(record)) started += 1;
  }
  if (started) {
    recordDiagnosticEvent({ area: "session", level: "info", action: "failed_runs_resumed", summary: `Retrying ${started} run${started === 1 ? "" : "s"} that failed while HUI was away` });
  }
  return started;
}

/** The sessions of Durable conversations with unfinished work, whose runs
 * resume once they are open (the store, not HUI's run marker, knows them all). Each
 * owner is marked as resumed at boot so restart recovery leaves its run alone even
 * after that run settles and clears the registry's run marker. */
export async function reopenDurableSessions(
  conversations: readonly unknown[],
  records: readonly SessionRecord[],
  sessions: Pick<typeof liveSessions, "ensure" | "booted"> & { markBootResumed?: (id: string) => void } = liveSessions,
): Promise<void> {
  const references = new Set(conversations.map((id) => `durable:${String(id)}`));
  const owners = records.filter((record) => record.piSessionFile && references.has(record.piSessionFile));
  await Promise.all(owners.map(async (record) => {
    if (!sessions.ensure(record)) return;
    await sessions.booted(record.id);
    sessions.markBootResumed?.(record.id);
  }));
}

/** A failed Durable store is about to open again (`DurableHost.storeFailed`): the sessions on this machine it ended
 * reattach, once a boot underway settles (one that got the failed store ends then too). Their boots open the store;
 * the host opens it anyway, which resumes the runs of sessions nobody has open, as at startup. */
export async function reattachAfterStoreFailure(
  records: readonly SessionRecord[],
  sessions: Pick<typeof liveSessions, "ensure" | "booted" | "isLive"> = liveSessions,
  stopped: () => boolean = () => false,
): Promise<void> {
  await Promise.all(records.filter((record) => !record.worker && sessions.isLive(record.id)).map(async (record) => {
    await sessions.booted(record.id);
    if (stopped()) return;
    sessions.ensure(record, true);
  }));
}

/** Startup recovery is eager: interrupted work resumes even when no browser
 * has reopened that conversation yet. Every record whose run is retried is marked as
 * resumed at boot, so restart recovery never prompts it a second time. */
export function recoverInterruptedSessions(
  records: readonly SessionRecord[],
  sessions: Pick<typeof liveSessions, "ensure"> & { markBootResumed?: (id: string) => void } = liveSessions,
): number {
  let started = 0;
  for (const record of records) {
    if (!record.runStartedAt) continue;
    if (!sessions.ensure(record)) continue;
    sessions.markBootResumed?.(record.id);
    started += 1;
  }
  return started;
}

/** Settles once the Durable store is released, so a backend started next in
 * this process (a development server restart) can open it. */
export function stopBackend(): Promise<void> {
  stopping = true;
  stopRequests += 1;
  // Before anything is disposed: no caller opens the store again while stopping.
  durableHost().stop();
  if (lastLifecycle?.kind === "stop") return lastLifecycle.promise;
  return enqueueLifecycle("stop", stopBackendOnce);
}

async function stopBackendOnce(): Promise<void> {
  stopping = true;
  durableHost().stop();
  if (supervisorTimer) clearInterval(supervisorTimer);
  supervisorTimer = undefined;
  try {
    macPower?.dispose();
    managedBrowser.dispose();
    // Signals openvscode-server and returns: a gateway stop never waits for it.
    vscode.dispose();
    terminals.dispose();
    githubCli.dispose();
    datadogOrgs.dispose();
    // Before the sessions close: a delivery still going out reaches its bot, and every trigger write has settled.
    await triggers.stop();
    automation.dispose();
    automationClockBinding.reset();
    factoryEngine.stop({ forShutdown: true });
    subagents.dispose();
    await watchers.dispose();
    secretRequests.dispose();
    questionnaires.dispose();
    secretFiles.dispose();
    stopAgentToolBridge();
    // Each process-mode extension host is stopped and waited for before the gateway exits.
    await extensions.stop();
    // Closed first: remote sessions then keep running on their hosts instead of
    // receiving a kill from the disposal below.
    workers.disconnectAll();
    await liveSessions.disposeAll();
  } finally {
    try {
      // Closing records no outcome: running Durable work resumes on the next start.
      // A failed step above must not leave the store locked.
      await durableHost().close();
    } finally {
      // The registry queue this process fed and the model-metric lines its turns
      // recorded are on disk once this returns: a development server restart and
      // the state directory a test removes both act the moment it does. The startup
      // stores (bots.migrate, bots.reconcileAccess, watchers, triggers) and the
      // progress refresher write on their own and are not settled here; they did
      // the same before this wait existed.
      await settleRegistryWrites();
      await modelMetrics.flush();
    }
  }
}
