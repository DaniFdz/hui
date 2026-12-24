/** HUI-owned background watchers.
 *
 * A watcher is a detached shell command that waits for an external condition
 * (pull request approval, a CI run, a deploy) and acts when it becomes true.
 * HUI starts it in its own process group, in the conversation's directory,
 * appends its output to a log and has the wrapper write the exit status beside
 * the log, so the watcher outlives the gateway while HUI can still report
 * running, done, failed, stopped or dead. State is derived on every refresh and
 * a death is only ever claimed on proof: the recorded PID counts while it is
 * still HUI's own shell for this watcher (its command line names the script HUI
 * wrote, so a PID the kernel gave to something else reads dead) or, once that
 * shell was killed (`pkill -f` matches the script's path), while a process that
 * started with it still runs in its process group. Linux answers both questions
 * from /proc, which every such machine has; macOS has no /proc and answers from
 * `ps`, which a Nix-style PATH may not carry. A check that cannot answer ends
 * nothing: the watcher keeps reading running, marked unconfirmed on its card,
 * because a wait cut short by a question HUI could not ask is worse than one
 * that keeps waiting. A watcher started with `keepRunning` starts again once its
 * death is proven; the first launch that ends at once is relaunched at once and
 * the watcher still reads running, while a relaunch that also ends at once is
 * retried with a growing delay, reads failing, and is not announced as a settle
 * while it is being retried. A watcher that ends by itself, or is found dead,
 * writes one automated event into its conversation so the agent that waits for
 * it learns the wait is over. A stop ends a keep-running watcher whose process is
 * gone with no exit status even inside the settle window that still reads
 * running, so nothing relaunches it when its retry falls due; a stop that races
 * a recorded exit keeps that outcome. An optional `beforeReport(watcher, sessionId)`
 * callback runs once per settle before the settle is announced to its conversation
 * (the same guards as the announcement; a failure is ignored so delivery still
 * happens), and a settle whose watcher is relaunched, removed or stopped with a
 * recorded stop while that hook or its delivery awaits is not marked reported
 * and fires no `onSettled`; disposing while the hook awaits does the same, while
 * a stop that keeps an already settled watcher's outcome does not suppress the
 * successful delivery. A successful delivery clears the record's `interrupted`
 * marker so a later gateway does not announce that settle again. An optional
 * `onSettled(watcher, sessionId)`
 * callback is told once per settle only after its announcement was delivered (never
 * for a running watcher, never twice for one settle): a delivery that fails is retried
 * on a later poll before that callback runs. An oversized log is trimmed in place on a
 * poll. */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { appendFile, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import type { Watcher, WatcherState, WatcherLog } from "../api/watchers.ts";
import { liveSessions, type LiveSessions } from "../sessions/live-sessions.ts";
import { readRegistry } from "../sessions/sessions.ts";
import { formatWatcherEvent } from "./watcher-events.ts";

export const WATCHER_LIMITS = {
  purpose: 200,
  target: 500,
  outcome: 200,
  command: 4_000,
  perSession: 10,
  logLines: 400,
  logLine: 500,
} as const;

const execFileAsync = promisify(execFile);
const STORE_VERSION = 1;
export const MAX_LOG_BYTES = 256 * 1024;
const LAST_LINE_BYTES = 8 * 1024;
const DEFAULT_POLL_MS = 10_000;
/** A launch that ends within this long of starting failed at once. It is above
 * the default poll interval so a poll sees the death before the launch ages out. */
export const INSTANT_EXIT_MS = 15_000;
/** First wait before retrying a watcher whose relaunches keep ending at once,
 * doubling with each further consecutive instant exit up to MAX_RETRY_DELAY_MS. */
export const RETRY_BASE_MS = DEFAULT_POLL_MS;
export const MAX_RETRY_DELAY_MS = 5 * 60_000;
/** A just-launched process that is already gone gets this long for its wrapper
 * to record the exit status before it is called dead. */
const DEFAULT_SETTLE_MS = 5_000;
const STOP_GRACE_MS = 2_000;
const STOP_POLL_MS = 250;
/** A recorded PID whose process started within this window of the recorded
 * start is treated as the watcher; anything else is a reused PID. */
const OWN_TOLERANCE_SECONDS = 20;

export class WatcherInputError extends Error {
  override name = "WatcherInputError";
}

export class WatcherNotFoundError extends Error {
  override name = "WatcherNotFoundError";
}

export class WatcherConflictError extends Error {
  override name = "WatcherConflictError";
}

export class WatcherStoreError extends Error {
  override name = "WatcherStoreError";
}

/** States the agent is told about once: the wait ended without the agent asking. */
const REPORTED_STATES = new Set<WatcherState>(["done", "failed", "dead"]);

/** The sessions a watcher event is delivered into: an idle conversation runs a turn,
 * a busy one is steered, so the agent learns the wait is over either way. */
type WatcherSessions = Pick<LiveSessions, "ensure" | "booted" | "followUp" | "prompt" | "status" | "steer">;

/** The persisted part of a watcher. Everything else is derived from the
 * process identity and the exit record. */
type WatcherRecord = {
  id: string;
  sessionId: string;
  /** The conversation's directory; the command runs there. */
  cwd: string;
  purpose: string;
  target: string;
  outcome: string;
  command: string;
  logPath: string;
  pid: number;
  startedAt: string;
  /** Set by an operator stop; survives so a killed watcher reads as stopped
   * even when the wrapper never recorded its exit. */
  stoppedAt?: string;
  /** Found dead, it runs its command again. */
  keepRunning?: true;
  /** When the conversation was told this watcher ended; one event per settle. */
  reportedAt?: string;
  /** Still running when the gateway stopped, or settled with its event not yet
   * delivered: a death found or a settle delivered at the next start is reported,
   * where a settle from before that start was already announced by its own
   * gateway and is not announced a second time. */
  interrupted?: true;
};

type WatcherFile = {
  version: number;
  watchers: WatcherRecord[];
};

/** In-memory retry state for a keep-running watcher whose launches end at once. */
type WatcherRetry = {
  /** Consecutive launches that ended within INSTANT_EXIT_MS of starting. */
  failures: number;
  /** Earliest time the watcher may be launched again, while it is waiting. */
  retryAt?: number;
};

export type WatcherServiceOptions = {
  file: string;
  logDir: string;
  onChange?: (sessionId: string) => void;
  now?: () => number;
  uuid?: () => string;
  pollMs?: number;
  /** How long a gone process may still be settling before it reads dead. */
  settleMs?: number;
  /** Test seam: run one detached script and return its process-group PID. */
  launch?: (scriptPath: string, cwd: string, logPath: string) => number;
  /** Test seam: signal a watcher's process group, tolerating a dead one. */
  signalGroup?: (pid: number, signal: NodeJS.Signals) => void;
  /** Test seam: is the recorded PID still the shell HUI started for `script`?
   * `undefined` means the check could not answer. */
  ownsProcess?: (pid: number, startedAtMs: number, script: string) => Promise<boolean | undefined>;
  /** Test seam: the sessions a settle is delivered into. */
  sessions?: WatcherSessions;
  /** Test seam: the conversation registry, to name the session to wake. */
  readRegistry?: typeof readRegistry;
  /** Awaited once per settle before the settle's event is delivered to the watcher's conversation, with the same
   * guards as that delivery. A failure is ignored so the conversation is still told. */
  beforeReport?: (watcher: Watcher, sessionId: string) => void | Promise<void>;
  /** Called once when a watcher settles (`done`, `failed` or `dead`), beside the conversation's own event: the
   * gateway's hook for what a settled wait means. Never called for a running watcher, and a failure is ignored. */
  onSettled?: (watcher: Watcher, sessionId: string) => void | Promise<void>;
  /** Test seam: called after a log trim has read its snapshot, before it re-checks the file and writes. */
  onTrimSnapshot?: () => void | Promise<void>;
};

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** One `sh -c` script: run the command with its output appended to the log,
 * then record the exit status. Written as one line so the recorded process is
 * the command's own shell, not a parent that could die first. */
export function watcherScript(command: string, logPath: string, exitPath: string): string {
  return `(${command}\n) >> ${quote(logPath)} 2>&1\nprintf '%s\\n' "$?" > ${quote(exitPath)}`;
}

function signalAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone, or not ours to signal: nothing to escalate.
  }
}

function signalGroupAlive(pid: number): boolean {
  return signalAlive(-pid);
}

async function readTail(path: string, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  const handle = await open(path, "r").catch(() => undefined);
  if (!handle) return { text: "", truncated: false };
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - maxBytes);
    const length = size - start;
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, start);
    return { text: buffer.toString("utf8"), truncated: start > 0 };
  } catch {
    return { text: "", truncated: false };
  } finally {
    await handle.close();
  }
}

/** `ps` reports how long a process has been alive (`etime`), which tells a
 * process that started with the watcher's shell apart from an unrelated one. */
function etimeSeconds(text: string): number | undefined {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/u.exec(text.trim());
  if (!match) return undefined;
  const [, days = "0", hours = "0", minutes = "0", seconds = "0"] = match;
  return Number(days) * 86_400 + Number(hours) * 3_600 + Number(minutes) * 60 + Number(seconds);
}

/** Whether the recorded PID is still the shell HUI started for `script`, or, once
 * that shell is gone, whether a process that started with it runs in its group.
 * `undefined` means neither could be established; it is never read as a death. */
async function ownsProcess(pid: number, startedAtMs: number, script: string): Promise<boolean | undefined> {
  try {
    // Linux keeps a process's identity in /proc, which needs no tool from PATH;
    // other machines, macOS included, answer from `ps`.
    return process.platform === "linux"
      ? await procOwnsProcess(pid, startedAtMs, script)
      : await psOwnsProcess(pid, startedAtMs, script);
  } catch {
    return undefined;
  }
}

/** Where the kernel keeps a process, on a machine that has /proc. */
const PROC = "/proc";
/** A /proc file: its text, that it is not there, or that it could not be read.
 * Only "not there" is evidence of anything; a refused read is no answer. */
type ProcFile = { text: string } | "missing" | "unknown";

async function readProcFile(path: string): Promise<ProcFile> {
  try {
    return { text: await readFile(path, "utf8") };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ESRCH" ? "missing" : "unknown";
  }
}

/** What /proc/<pid>/stat says about which process this is: its process group, its
 * start time in kernel ticks, and whether it is already a defunct shell whose
 * only remaining state is its exit status. */
type ProcStat = { pgid: number; startTicks: number; defunct: boolean };

/** The fields are counted from the last `)`, because `comm` may itself carry
 * spaces and parentheses: field 3 (state) follows it, field 5 is the process
 * group and field 22 the start time. */
function parseProcStat(text: string): ProcStat | undefined {
  const close = text.lastIndexOf(")");
  if (close < 0) return undefined;
  const fields = text.slice(close + 1).trim().split(/\s+/u);
  const pgid = Number(fields[2]);
  const startTicks = Number(fields[19]);
  if (!Number.isSafeInteger(pgid) || !Number.isFinite(startTicks)) return undefined;
  return { pgid, startTicks, defunct: fields[0] === "Z" };
}

async function readProcStat(pid: number): Promise<ProcStat | "missing" | "unknown"> {
  const file = await readProcFile(`${PROC}/${pid}/stat`);
  if (typeof file === "string") return file;
  const stat = parseProcStat(file.text);
  return stat ?? "unknown";
}

/** Kernel ticks turned into wall-clock time, once, from this gateway's own start:
 * /proc/uptime counts from boot and `process.uptime()` from this process, so the
 * difference is how long the machine had been up when HUI started. Undefined
 * while the machine cannot say, which is no answer rather than a death. */
type ProcClock = { bootMs: number; ticksPerSecond: number };
let procClockCache: ProcClock | undefined;
let procClockPending: Promise<ProcClock | undefined> | undefined;

function procClock(): Promise<ProcClock | undefined> {
  if (procClockCache) return Promise.resolve(procClockCache);
  procClockPending ??= calibrateProcClock().then((clock) => {
    procClockPending = undefined;
    if (clock) procClockCache = clock;
    return clock;
  }, () => {
    procClockPending = undefined;
    return undefined;
  });
  return procClockPending;
}

async function calibrateProcClock(): Promise<ProcClock | undefined> {
  const uptime = await readProcFile(`${PROC}/uptime`);
  if (typeof uptime === "string") return undefined;
  const self = await readProcStat(process.pid);
  if (typeof self === "string") return undefined;
  const uptimeSeconds = Number(uptime.text.trim().split(/\s+/u)[0]);
  if (!Number.isFinite(uptimeSeconds) || uptimeSeconds <= 0) return undefined;
  // Seconds from boot to this gateway's own start. A machine whose boot is still
  // seconds old cannot divide by it and answers nothing for now; the next check
  // asks again, since an uncalibrated clock is not cached.
  const bootAge = uptimeSeconds - process.uptime();
  if (!(bootAge > 0) || !(self.startTicks > 0)) return undefined;
  const ticksPerSecond = self.startTicks / bootAge;
  if (!(ticksPerSecond >= 1) || !(ticksPerSecond <= 1_000_000)) return undefined;
  return { bootMs: Date.now() - uptimeSeconds * 1_000, ticksPerSecond };
}

async function procOwnsProcess(pid: number, startedAtMs: number, script: string): Promise<boolean | undefined> {
  const stat = await readProcStat(pid);
  if (stat === "unknown") return undefined;
  // A defunct shell has already exited; only what it left in its group can run.
  if (typeof stat !== "string" && !stat.defunct) {
    // HUI wrote the script this watcher runs, so its path in the command line is
    // proof of identity; an age match would also fit a process the kernel gave
    // the same PID after a restart.
    const cmdline = await readProcFile(`${PROC}/${pid}/cmdline`);
    if (cmdline === "unknown") return undefined;
    if (typeof cmdline !== "string") return cmdline.text.includes(script);
  }
  // The shell is gone; what started with it may still run in its group.
  if (!signalGroupAlive(pid)) return false;
  return procGroupStartedWith(pid, startedAtMs);
}

/** A live process in the watcher's own process group whose start time fits when
 * HUI launched that watcher. A reused group id belongs to processes that started
 * at another time, so it is never taken for the watcher. */
async function procGroupStartedWith(pgid: number, startedAtMs: number): Promise<boolean | undefined> {
  const clock = await procClock();
  if (!clock) return undefined;
  const names = await readdir(PROC).catch(() => undefined);
  if (!names) return undefined;
  let unanswered = false;
  for (const name of names) {
    const pid = Number(name);
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    const stat = await readProcStat(pid);
    // Gone since the directory was read, or already exited: neither is the work.
    if (stat === "missing" || stat === "unknown") {
      if (stat === "unknown") unanswered = true;
      continue;
    }
    if (stat.defunct || stat.pgid !== pgid) continue;
    const startedMs = clock.bootMs + (stat.startTicks / clock.ticksPerSecond) * 1_000;
    if (Math.abs(startedMs - startedAtMs) <= OWN_TOLERANCE_SECONDS * 1_000) return true;
  }
  return unanswered ? undefined : false;
}

/** macOS and other machines without /proc: `ps` names the recorded PID's command
 * line, and lists each process's group with its age. */
async function psOwnsProcess(pid: number, startedAtMs: number, script: string): Promise<boolean | undefined> {
  const startedWith = (age: number | undefined) => age !== undefined && Math.abs(age - (Date.now() - startedAtMs) / 1_000) <= OWN_TOLERANCE_SECONDS;
  if (signalAlive(pid)) {
    const { stdout } = await execFileAsync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { timeout: 5_000 });
    return stdout.includes(script);
  }
  // The shell is gone; what started with it may still run in its group.
  if (!signalGroupAlive(pid)) return false;
  const { stdout } = await execFileAsync("ps", ["-A", "-o", "pgid=,etime="], { timeout: 5_000, maxBuffer: 8 * 1024 * 1024 });
  return stdout.split("\n").some((line) => {
    const [group, etime = ""] = line.trim().split(/\s+/u);
    return Number(group) === pid && startedWith(etimeSeconds(etime));
  });
}

function launchDetached(scriptPath: string, cwd: string, logPath: string): number {
  // The child's stdio points at the log too, so a shell-level error that never
  // reaches the script's own redirection still lands there. The script is a
  // HUI-owned file; its path never carries the command text.
  let log: number | undefined;
  try {
    log = openSync(logPath, "a", 0o600);
  } catch {
    log = undefined;
  }
  const child: ChildProcess = spawn("/bin/sh", [scriptPath], {
    detached: true,
    stdio: ["ignore", log ?? "ignore", log ?? "ignore"],
    ...(cwd ? { cwd } : {}),
    // The gateway's own agent-tool credentials must not reach watcher commands.
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("HUI_AGENT_"))),
  });
  if (log !== undefined) closeSync(log);
  // A missing shell would otherwise emit an unhandled error event.
  child.on("error", () => undefined);
  const pid = child.pid;
  if (!pid) {
    child.kill();
    throw new WatcherStoreError("HUI could not start the watcher process.");
  }
  child.unref();
  return pid;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, label: string, maximum: number, optional = false): string {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed && !optional) throw new WatcherInputError(`${label} must not be empty.`);
    if (trimmed.length > maximum) throw new WatcherInputError(`${label} must be at most ${maximum} characters.`);
    return trimmed;
  }
  if (optional && value === undefined) return "";
  throw new WatcherInputError(`${label} must be text.`);
}

function parseRecord(value: unknown): WatcherRecord | undefined {
  if (!isRecord(value)) return undefined;
  const id = typeof value["id"] === "string" ? value["id"] : "";
  const sessionId = typeof value["sessionId"] === "string" ? value["sessionId"] : "";
  const cwd = typeof value["cwd"] === "string" ? value["cwd"] : "";
  const purpose = typeof value["purpose"] === "string" ? value["purpose"] : "";
  const command = typeof value["command"] === "string" ? value["command"] : "";
  const logPath = typeof value["logPath"] === "string" ? value["logPath"] : "";
  const pid = value["pid"];
  const startedAt = typeof value["startedAt"] === "string" ? value["startedAt"] : "";
  if (!id || !sessionId || !purpose || !command || !logPath || !startedAt) return undefined;
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return undefined;
  if (!Number.isFinite(Date.parse(startedAt))) return undefined;
  return {
    id,
    sessionId,
    cwd,
    purpose,
    target: typeof value["target"] === "string" ? value["target"] : "",
    outcome: typeof value["outcome"] === "string" ? value["outcome"] : "",
    command,
    logPath,
    pid,
    startedAt,
    ...(typeof value["stoppedAt"] === "string" ? { stoppedAt: value["stoppedAt"] } : {}),
    ...(value["keepRunning"] === true ? { keepRunning: true as const } : {}),
    ...(typeof value["reportedAt"] === "string" ? { reportedAt: value["reportedAt"] } : {}),
    ...(value["interrupted"] === true ? { interrupted: true as const } : {}),
  };
}

export class WatcherService {
  readonly #file: string;
  readonly #logDir: string;
  readonly #onChange: (sessionId: string) => void;
  readonly #now: () => number;
  readonly #uuid: () => string;
  readonly #pollMs: number;
  readonly #settleMs: number;
  readonly #launch: (scriptPath: string, cwd: string, logPath: string) => number;
  readonly #signalGroup: (pid: number, signal: NodeJS.Signals) => void;
  readonly #ownsProcess: (pid: number, startedAtMs: number, script: string) => Promise<boolean | undefined>;
  readonly #sessions: WatcherSessions;
  readonly #readRegistry: typeof readRegistry;
  readonly #beforeReport: ((watcher: Watcher, sessionId: string) => void | Promise<void>) | undefined;
  readonly #onSettled: ((watcher: Watcher, sessionId: string) => void | Promise<void>) | undefined;
  readonly #onTrimSnapshot: (() => void | Promise<void>) | undefined;
  /** Watchers whose settle was prepared by `beforeReport`, by watcher id and the settle key: one call per settle. */
  #prepared = new Map<string, string>();
  /** Watchers whose settle was handed to `onSettled`, by watcher id and the settle it fired for: one call per settle. */
  #settled = new Map<string, string>();
  #retries = new Map<string, WatcherRetry>();
  #records = new Map<string, WatcherRecord>();
  #views = new Map<string, Watcher>();
  /** One mutation chain per watcher, so a card and an agent cannot stop,
   * restart or dismiss the same watcher twice. */
  #locks = new Map<string, Promise<unknown>>();
  /** Bumped by every mutation; a poll whose generation changed meanwhile
   * discards its stale view instead of overwriting the mutation's. */
  #versions = new Map<string, number>();
  /** Bumped each time a watcher's process is launched again; a report whose
   * launch changed is stale, while a benign stop of a settled watcher is not. */
  #launches = new Map<string, number>();
  #mutation = Promise.resolve();
  #timer: ReturnType<typeof setInterval> | undefined;
  /** The poll in flight, so a stop waits for it before its last write. */
  #polling: Promise<void> | undefined;
  #started = false;
  #disposed = false;

  constructor(options: WatcherServiceOptions) {
    this.#file = options.file;
    this.#logDir = options.logDir;
    this.#onChange = options.onChange ?? (() => {});
    this.#now = options.now ?? Date.now;
    this.#uuid = options.uuid ?? randomUUID;
    this.#pollMs = options.pollMs ?? DEFAULT_POLL_MS;
    this.#settleMs = options.settleMs ?? DEFAULT_SETTLE_MS;
    this.#launch = options.launch ?? ((scriptPath, cwd, logPath) => launchDetached(scriptPath, cwd, logPath));
    this.#signalGroup = options.signalGroup ?? signalGroup;
    this.#ownsProcess = options.ownsProcess ?? ownsProcess;
    this.#sessions = options.sessions ?? liveSessions;
    this.#readRegistry = options.readRegistry ?? readRegistry;
    this.#beforeReport = options.beforeReport;
    this.#onSettled = options.onSettled;
    this.#onTrimSnapshot = options.onTrimSnapshot;
  }

  /** Loads the registry, reconciles it with reality and starts polling. A
   * failed read keeps the service unstarted so a later attempt can retry. */
  async initialize(): Promise<void> {
    if (this.#started) return;
    this.#disposed = false;
    const records = await this.#read();
    for (const record of records) {
      this.#records.set(record.id, record);
      const view = await this.#refresh(record);
      this.#views.set(record.id, view);
      // A settle from before this start was announced by the gateway that watched
      // it end; one that happened while HUI was stopped carries `interrupted` and
      // is announced by the first poll.
      if (REPORTED_STATES.has(view.state) && !record.interrupted) {
        record.reportedAt = new Date(this.#now()).toISOString();
        this.#settled.set(record.id, this.#settleKey(view));
      }
    }
    this.#started = true;
    this.#timer = setInterval(() => void this.#poll(), this.#pollMs);
    this.#timer.unref?.();
    // A session opened while the registry was still loading saw a snapshot
    // without its watchers; it gets one now that they are read.
    for (const sessionId of new Set(records.map((record) => record.sessionId))) this.#onChange(sessionId);
  }

  /** Watchers of one conversation, newest first. */
  list(sessionId: string): Watcher[] {
    return [...this.#views.values()]
      .filter((watcher) => this.#records.get(watcher.id)?.sessionId === sessionId)
      .toSorted((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  /** The bridge-facing tool contract: `watcher` with its six actions. */
  async tool(sessionId: string, params: Record<string, unknown>, cwd = process.cwd()): Promise<unknown> {
    const action = typeof params["action"] === "string" ? params["action"] : "";
    if (action === "start") return this.start(sessionId, params, cwd);
    if (action === "list") return { watchers: this.list(sessionId) };
    if (action === "stop") return this.stop(sessionId, this.#watcherId(params));
    if (action === "restart") {
      // Ignoring a new definition would quietly re-run the old command instead.
      // Empty values are what some models send for fields they leave unset.
      if (["command", "purpose", "target", "outcome", "keepRunning"].some((field) => params[field])) {
        throw new WatcherInputError("restart re-runs the recorded command and takes only an id. To run something else, start a new watcher.");
      }
      return this.restart(sessionId, this.#watcherId(params));
    }
    if (action === "dismiss") {
      const id = this.#watcherId(params);
      await this.remove(sessionId, id);
      return { id, status: "dismissed" };
    }
    if (action === "log") {
      const lines = params["lines"];
      if (lines !== undefined && (!Number.isInteger(lines) || (lines as number) < 1 || (lines as number) > WATCHER_LIMITS.logLines)) {
        throw new WatcherInputError(`lines must be between 1 and ${WATCHER_LIMITS.logLines}.`);
      }
      return this.log(sessionId, this.#watcherId(params), lines as number | undefined);
    }
    throw new WatcherInputError(`Unknown watcher action: ${action || "(missing)"}`);
  }

  async start(sessionId: string, params: Record<string, unknown>, cwd = process.cwd()): Promise<Watcher> {
    // One start at a time per conversation, so two calls cannot both pass the
    // per-conversation cap.
    return this.#lock(`session:${sessionId}`, async () => {
      const purpose = text(params["purpose"], "purpose", WATCHER_LIMITS.purpose);
      const command = text(params["command"], "command", WATCHER_LIMITS.command);
      const target = text(params["target"], "target", WATCHER_LIMITS.target, true);
      const outcome = text(params["outcome"], "outcome", WATCHER_LIMITS.outcome, true);
      const keepRunning = params["keepRunning"];
      if (keepRunning !== undefined && typeof keepRunning !== "boolean") throw new WatcherInputError("keepRunning must be true or false.");
      if (target && !/^https?:\/\/\S+$/u.test(target)) {
        throw new WatcherInputError("target must be an http(s) URL.");
      }
      const directory = await stat(cwd).catch(() => undefined);
      if (!directory?.isDirectory()) throw new WatcherInputError(`The conversation's directory is unavailable: ${cwd}`);
      if (this.list(sessionId).length >= WATCHER_LIMITS.perSession) {
        throw new WatcherInputError(`This conversation already has ${WATCHER_LIMITS.perSession} watchers. Dismiss finished ones first.`);
      }
      const id = this.#uuid();
      await mkdir(this.#logDir, { recursive: true });
      const record: WatcherRecord = {
        id,
        sessionId,
        cwd,
        purpose,
        target,
        outcome,
        command,
        logPath: join(this.#logDir, `${id}.log`),
        pid: 0,
        startedAt: new Date(this.#now()).toISOString(),
        ...(keepRunning ? { keepRunning: true as const } : {}),
      };
      // The command may print secrets; the log and the script stay private.
      await writeFile(record.logPath, "", { flag: "a", mode: 0o600 });
      await this.#writeScript(record);
      record.pid = this.#launch(this.#scriptPath(id), record.cwd, record.logPath);
      // The view lands before the record so a poll cannot observe a record with
      // no view and report a spurious state change.
      this.#views.set(id, await this.#refresh(record));
      this.#records.set(id, record);
      this.#bump(id);
      try {
        await this.#write();
      } catch (error) {
        // An unpersisted watcher would become invisible after a restart.
        this.#records.delete(id);
        this.#views.delete(id);
        this.#signalGroup(record.pid, "SIGKILL");
        throw error;
      }
      this.#onChange(sessionId);
      return this.#view(id);
    });
  }

  async stop(sessionId: string, id: string): Promise<Watcher> {
    return this.#lock(id, async () => {
      const record = this.#require(sessionId, id);
      this.#bump(id);
      const current = await this.#refresh(record);
      this.#views.set(id, current);
      // A stop ends whatever is left unless HUI can prove nothing of the watcher
      // survives, and a check it could not answer does not prove that.
      if ((await this.#owns(record)) === false) {
        // Already stopped by an operator: the recorded stop time stands.
        if (record.stoppedAt) {
          this.#retries.delete(id);
          return current;
        }
        // A stop that raced a recorded exit (`done` or `failed` is a refresh
        // that read one) keeps that exit's outcome; clearing the retry keeps
        // its next death from scheduling a relaunch.
        if (current.state === "done" || current.state === "failed") {
          this.#retries.delete(id);
          return current;
        }
        // A one-shot watcher already proven dead, with no exit status to record,
        // has nothing to signal and no retry to clear: it keeps reading dead.
        if (!record.keepRunning && current.state === "dead") return current;
        // A keep-running watcher's process is gone with no exit status: waiting
        // out its retry backoff, or just relaunched and already gone inside the
        // settle window, where it still reads running. Nothing is left to
        // signal, so clearing its retry and marking it stopped ends it for good.
        this.#retries.delete(id);
        record.stoppedAt = new Date(this.#now()).toISOString();
        const view = await this.#refresh(record);
        this.#views.set(id, view);
        await this.#write();
        this.#onChange(sessionId);
        return view;
      }
      await this.#terminate(record);
      this.#retries.delete(id);
      // A stop that raced the command's own exit keeps that outcome; a shell
      // that lived long enough to record the signal's status (143, 137) did not.
      const exit = await this.#readExit(id);
      if (!exit || exit.code === 143 || exit.code === 137) record.stoppedAt = new Date(this.#now()).toISOString();
      const view = await this.#refresh(record);
      this.#views.set(id, view);
      await this.#write();
      this.#onChange(sessionId);
      return view;
    });
  }

  async restart(sessionId: string, id: string): Promise<Watcher> {
    return this.#lock(id, async () => {
      const record = this.#require(sessionId, id);
      this.#bump(id);
      const current = await this.#refresh(record);
      this.#views.set(id, current);
      if (current.state === "running") {
        throw new WatcherConflictError("Stop the watcher before restarting it.");
      }
      // A process HUI cannot rule out may still be running the recorded command.
      if ((await this.#owns(record)) !== false) {
        throw new WatcherConflictError("HUI cannot prove this watcher's process is gone. Stop it before restarting it.");
      }
      this.#retries.delete(id);
      await this.#relaunch(record);
      this.#onChange(sessionId);
      return this.#view(id);
    });
  }

  /** A keep-running watcher found dead runs its command again, once per death.
   * True when HUI is handling it (relaunching or waiting out a retry backoff),
   * so the poll neither reports a settle nor tells `onSettled` the wait ended. */
  async #revive(record: WatcherRecord): Promise<boolean> {
    return this.#lock(record.id, async () => {
      if (this.#records.get(record.id) !== record) return false;
      this.#bump(record.id);
      if ((await this.#refresh(record)).state !== "dead") return false;
      const retry = this.#retries.get(record.id);
      const now = this.#now();
      // A retry still waiting out its backoff is not a fresh death: leave the
      // process alone and tell nobody the wait ended.
      if (retry?.retryAt !== undefined && now < retry.retryAt) return true;
      // An unanswered check is not proof that the old processes are gone; a
      // second copy would run the command twice.
      if ((await this.#owns(record)) !== false) return false;
      if (!(await stat(record.cwd).catch(() => undefined))?.isDirectory()) return false;
      const scheduled = retry?.retryAt !== undefined;
      if (!scheduled) {
        const failures = (retry?.failures ?? 0) + 1;
        if (failures > 1) {
          // The first instant exit relaunched at once; later ones wait, doubling.
          const wait = Math.min(MAX_RETRY_DELAY_MS, RETRY_BASE_MS * 2 ** (failures - 2));
          this.#retries.set(record.id, { failures, retryAt: now + wait });
          return true;
        }
        this.#retries.set(record.id, { failures });
      } else if (retry) {
        // A due retry keeps the count against its next launch, which resets it
        // only once a refresh proves it still alive at the threshold.
        this.#retries.set(record.id, { failures: retry.failures });
      }
      await this.#relaunch(record);
      await appendFile(record.logPath, `[HUI] Started again at ${record.startedAt}: its processes were gone with no exit status.\n`, { mode: 0o600 });
      this.#onChange(record.sessionId);
      return true;
    }).catch(() => false);
  }

  async #relaunch(record: WatcherRecord): Promise<void> {
    this.#launches.set(record.id, (this.#launches.get(record.id) ?? 0) + 1);
    await rm(this.#exitPath(record.id), { force: true });
    this.#prepared.delete(record.id);
    this.#settled.delete(record.id);
    delete record.stoppedAt;
    delete record.reportedAt;
    delete record.interrupted;
    await this.#writeScript(record);
    record.pid = this.#launch(this.#scriptPath(record.id), record.cwd, record.logPath);
    record.startedAt = new Date(this.#now()).toISOString();
    this.#views.set(record.id, await this.#refresh(record));
    await this.#write();
  }

  async remove(sessionId: string, id: string): Promise<void> {
    return this.#lock(id, async () => {
      const record = this.#require(sessionId, id);
      this.#bump(id);
      const current = await this.#refresh(record);
      if (current.state === "running") {
        throw new WatcherConflictError("Stop the watcher before dismissing it.");
      }
      this.#records.delete(id);
      this.#views.delete(id);
      this.#versions.delete(id);
      this.#launches.delete(id);
      this.#prepared.delete(id);
      this.#settled.delete(id);
      this.#retries.delete(id);
      await Promise.all([
        rm(this.#exitPath(record.id), { force: true }),
        rm(this.#scriptPath(record.id), { force: true }),
        rm(record.logPath, { force: true }),
      ]);
      await this.#write();
      this.#onChange(sessionId);
    });
  }

  async log(sessionId: string, id: string, lines = 100): Promise<WatcherLog> {
    const record = this.#require(sessionId, id);
    const tail = await readTail(record.logPath, MAX_LOG_BYTES);
    let text = tail.text;
    let truncated = tail.truncated;
    if (truncated) {
      const firstBreak = text.indexOf("\n");
      text = firstBreak === -1 ? "" : text.slice(firstBreak + 1);
    }
    const all = text.split("\n").filter((line, index, array) => line.length > 0 || index < array.length - 1);
    if (all.length > lines) truncated = true;
    return { id, lines: all.slice(-lines), truncated };
  }

  /** Deleted conversations take their watchers with them. */
  async forget(sessionIds: Iterable<string>): Promise<void> {
    const gone = new Set(sessionIds);
    const records = [...this.#records.values()].filter((record) => gone.has(record.sessionId));
    if (!records.length) return;
    for (const record of records) {
      await this.#lock(record.id, async () => {
        this.#bump(record.id);
        const current = await this.#refresh(record);
        if (current.state === "running") await this.#terminate(record);
        this.#records.delete(record.id);
        this.#views.delete(record.id);
        this.#versions.delete(record.id);
        this.#launches.delete(record.id);
        this.#prepared.delete(record.id);
        this.#settled.delete(record.id);
        this.#retries.delete(record.id);
        await Promise.all([
          rm(this.#exitPath(record.id), { force: true }),
          rm(this.#scriptPath(record.id), { force: true }),
          rm(record.logPath, { force: true }),
        ]);
      });
    }
    await this.#write();
  }

  /** Watchers whose conversation is gone (a crash between delete and cleanup)
   * are stopped and forgotten at gateway start. */
  async prune(knownSessionIds: ReadonlySet<string>): Promise<void> {
    const gone = new Set<string>();
    for (const record of this.#records.values()) {
      if (!knownSessionIds.has(record.sessionId)) gone.add(record.sessionId);
    }
    await this.forget(gone);
  }

  /** Stops polling. Running watchers keep running, and a settle whose event was not
   * delivered yet is marked too, so a gateway started later announces what it finds
   * instead of leaving the agent to wait. A settle already delivered is not repeated. */
  async dispose(): Promise<void> {
    this.#disposed = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#started = false;
    await this.#polling?.catch(() => undefined);
    this.#polling = undefined;
    let marked = false;
    for (const record of this.#records.values()) {
      if (record.interrupted) continue;
      const state = this.#views.get(record.id)?.state;
      const undeliveredSettle = state !== undefined && REPORTED_STATES.has(state) && !record.reportedAt;
      if (state !== "running" && !undeliveredSettle) continue;
      record.interrupted = true;
      marked = true;
    }
    if (marked) await this.#write().catch(() => undefined);
  }

  #lock<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = this.#locks.get(key) ?? Promise.resolve();
    const operation = previous.then(run, run);
    this.#locks.set(key, operation.then(() => undefined, () => undefined));
    return operation;
  }

  #bump(id: string): void {
    this.#versions.set(id, (this.#versions.get(id) ?? 0) + 1);
  }

  #poll(): Promise<void> {
    if (this.#polling) return this.#polling;
    if (this.#disposed) return Promise.resolve();
    const poll = this.#pollOnce().finally(() => {
      if (this.#polling === poll) this.#polling = undefined;
    });
    this.#polling = poll;
    return poll;
  }

  async #pollOnce(): Promise<void> {
    const changed = new Set<string>();
    for (const record of [...this.#records.values()]) {
      const version = this.#versions.get(record.id) ?? 0;
      const launch = this.#launches.get(record.id) ?? 0;
      const before = this.#views.get(record.id);
      await this.#trimLog(record);
      const view = await this.#refresh(record);
      // A mutation that started while this refresh ran owns the newer view,
      // and a removed record must not be resurrected.
      if (this.#records.get(record.id) !== record || (this.#versions.get(record.id) ?? 0) !== version) continue;
      this.#views.set(record.id, view);
      // The card shows the latest line too, so new output is a change, and a
      // check that lost its answer changes what the card says about the process.
      if (view.state !== before?.state || view.lastLine !== before?.lastLine || view.liveness !== before?.liveness) changed.add(record.sessionId);
      // A keep-running watcher found dead starts again instead of ending, so
      // only one that stays dead tells its conversation.
      const revived = view.state === "dead" && record.keepRunning ? await this.#revive(record) : false;
      if (!revived) {
        const reported = await this.#report(record, view);
        if (reported && this.#records.get(record.id) === record && (this.#launches.get(record.id) ?? 0) === launch) {
          this.#notifySettled(record, view);
        }
      }
    }
    for (const sessionId of changed) this.#onChange(sessionId);
  }

  /** One settle's identity: its state and the moment it ended (or started, for a death found with no exit record). */
  #settleKey(view: Watcher): string {
    return `${view.state}:${view.endedAt ?? view.startedAt}`;
  }

  /** Tell `onSettled` about one settle, once: a running watcher never fires it, and a relaunched watcher's next
   * settle is a settle of its own. */
  #notifySettled(record: WatcherRecord, view: Watcher): void {
    if (this.#records.get(record.id) !== record) return;
    if (!REPORTED_STATES.has(view.state)) return;
    const key = this.#settleKey(view);
    if (this.#settled.get(record.id) === key) return;
    this.#settled.set(record.id, key);
    if (!this.#onSettled) return;
    try {
      void Promise.resolve(this.#onSettled(view, record.sessionId)).catch(() => undefined);
    } catch {
      // A callback's own failure never breaks the poll.
    }
  }

  /** Tells the conversation once that this watcher ended. HUI reports a settle it
   * sees or finds, never one the operator caused, and retries a delivery that failed.
   * True means this settle may be announced to `onSettled`; a settle already reported
   * (so only `onSettled` may be owed) also answers true. */
  async #report(record: WatcherRecord, view: Watcher): Promise<boolean> {
    // A stop in progress must not wake a conversation on its way out.
    if (this.#disposed || !REPORTED_STATES.has(view.state) || this.#records.get(record.id) !== record) return false;
    if (record.reportedAt) return true;
    const launch = this.#launches.get(record.id) ?? 0;
    const key = this.#settleKey(view);
    if (this.#prepared.get(record.id) !== key) {
      this.#prepared.set(record.id, key);
      if (this.#beforeReport !== undefined) {
        try {
          await this.#beforeReport(view, record.sessionId);
        } catch {
          // A preparation failure never suppresses the settle's delivery.
        }
      }
    }
    // The hook may have taken long enough for the watcher to be relaunched, removed, stopped or disposed:
    // its settle is stale and neither delivered nor allowed to run `onSettled`.
    if (this.#disposed || this.#records.get(record.id) !== record || record.reportedAt || record.stoppedAt !== undefined || (this.#launches.get(record.id) ?? 0) !== launch) return false;
    if (!(await this.#deliver(record.sessionId, formatWatcherEvent(view)))) return false;
    // Delivery can also await: a relaunch, removal or recorded stop while it was in flight must not stamp
    // its settle onto the new or stopped watcher or run `onSettled` for it. A benign stop of an already
    // settled watcher changes neither, so the successful delivery still stands.
    if (this.#records.get(record.id) !== record || record.reportedAt || record.stoppedAt !== undefined || (this.#launches.get(record.id) ?? 0) !== launch) return false;
    record.reportedAt = new Date(this.#now()).toISOString();
    delete record.interrupted;
    await this.#write().catch(() => undefined);
    return true;
  }

  /** Hands one event to the session that owns the watcher, waking it when it is
   * closed. False means nobody could take it yet, so the next poll tries again. */
  async #deliver(sessionId: string, text: string): Promise<boolean> {
    try {
      const record = (await this.#readRegistry()).find((entry) => entry.id === sessionId);
      // A deleted conversation has nobody left to tell.
      if (!record) return true;
      if (!this.#sessions.ensure(record)) return false;
      await this.#sessions.booted(sessionId);
      const status = this.#sessions.status(sessionId);
      if (status === "running" || status === "waiting") {
        try {
          await this.#sessions.steer(sessionId, text);
        } catch {
          await this.#sessions.followUp(sessionId, text);
        }
      } else {
        await this.#sessions.prompt(sessionId, text);
      }
      return true;
    } catch {
      return false;
    }
  }

  /** SIGTERM the whole process group, then SIGKILL it if anything survives. */
  async #terminate(record: WatcherRecord): Promise<void> {
    // Never signal a PID that is not the process HUI started.
    if (await this.#owns(record) === false) return;
    this.#signalGroup(record.pid, "SIGTERM");
    const deadline = this.#now() + STOP_GRACE_MS;
    while (this.#now() < deadline && signalGroupAlive(record.pid)) await delay(STOP_POLL_MS);
    if (signalGroupAlive(record.pid)) this.#signalGroup(record.pid, "SIGKILL");
  }

  async #refresh(record: WatcherRecord): Promise<Watcher> {
    const exit = await this.#readExit(record.id);
    const lastLine = await this.#lastLine(record.logPath);
    const now = this.#now();
    let state: WatcherState;
    let endedAt: string | undefined;
    let liveness: Watcher["liveness"];
    let owns: boolean | undefined;
    if (record.stoppedAt) {
      state = "stopped";
      endedAt = record.stoppedAt;
    } else if (exit) {
      state = exit.code === 0 ? "done" : "failed";
      endedAt = exit.at;
    } else {
      // Only a definite "the process is not there" ends the wait, or one HUI
      // itself just launched. A check that could not answer is not evidence of
      // anything: the wait keeps running and says it could not be confirmed.
      owns = await this.#owns(record);
      const settling = now - Date.parse(record.startedAt) < this.#settleMs;
      state = owns === false && !settling ? "dead" : "running";
      if (state === "running" && owns === undefined && !settling) liveness = "unconfirmed";
    }
    // Only a refresh that proves the launch is still running with a confirmed
    // owner at or after the threshold clears its instant-exit count: the age of
    // a dead process says nothing about how long it lived.
    const retry = this.#retries.get(record.id);
    if (retry && retry.retryAt === undefined && state === "running" && owns === true && now - Date.parse(record.startedAt) >= INSTANT_EXIT_MS) {
      this.#retries.delete(record.id);
    }
    // A keep-running watcher reads failing once a relaunch also ended at once,
    // whether its process is just gone awaiting the backoff or has already been
    // relaunched and may fail again. The first instant exit is relaunched at
    // once and its entry (one failure) says nothing to the page: it reads running.
    if (!record.stoppedAt && !exit && (this.#retries.get(record.id)?.failures ?? 0) > 1) liveness = "failing";
    return {
      id: record.id,
      purpose: record.purpose,
      target: record.target,
      outcome: record.outcome,
      command: record.command,
      logPath: record.logPath,
      state,
      pid: record.pid,
      ...(exit ? { exitCode: exit.code } : {}),
      startedAt: record.startedAt,
      ...(endedAt ? { endedAt } : {}),
      lastLine,
      ...(liveness ? { liveness } : {}),
      ...(record.keepRunning ? { keepRunning: true as const } : {}),
    };
  }

  /** Keeps a watcher's log bounded on disk: an oversized file is rewritten in
   * place at the same path (never renamed, because the running process appends
   * to this inode) with its last half and one line saying it was trimmed. It
   * runs under the watcher's own lock like every other mutation, and writes only
   * when the record still exists and the file has not changed since the read, so
   * a dismissal is never undone and an append is never dropped. */
  async #trimLog(record: WatcherRecord): Promise<void> {
    await this.#lock(record.id, async () => {
      if (this.#records.get(record.id) !== record) return;
      const before = await stat(record.logPath).then((info) => info, () => undefined);
      if (before === undefined || before.size <= MAX_LOG_BYTES) return;
      const tail = await readTail(record.logPath, Math.floor(MAX_LOG_BYTES / 2));
      let text = tail.text;
      if (tail.truncated) {
        const firstBreak = text.indexOf("\n");
        text = firstBreak === -1 ? "" : text.slice(firstBreak + 1);
      }
      await this.#onTrimSnapshot?.();
      if (this.#records.get(record.id) !== record) return;
      // Re-stat immediately before writing: a concurrent append (a larger or
      // replaced file) skips this poll's trim so no appended byte is lost.
      const current = await stat(record.logPath).then((info) => info, () => undefined);
      if (current === undefined || current.ino !== before.ino || current.size !== before.size) return;
      const body = Buffer.from(`[HUI] Log trimmed; earlier output was dropped.\n${text}`, "utf8");
      // Rewritten in place through the same inode without ever exposing an empty file: the new body is written at
      // offset 0 first and the file is cut to its length afterwards, so a reader never sees it truncated before
      // the body lands, and the running writer's appends still go to this inode.
      const handle = await open(record.logPath, "r+").catch(() => undefined);
      if (handle === undefined) return;
      try {
        await handle.write(body, 0, body.length, 0);
        await handle.truncate(body.length);
      } catch {
        // A log that cannot be rewritten stays as it is; the next poll tries again.
      } finally {
        await handle.close().catch(() => undefined);
      }
    });
  }

  /** Whether the recorded PID is still the shell HUI started for this watcher. */
  #owns(record: WatcherRecord): Promise<boolean | undefined> {
    return this.#ownsProcess(record.pid, Date.parse(record.startedAt), this.#scriptPath(record.id));
  }

  async #readExit(id: string): Promise<{ code: number; at: string } | undefined> {
    const path = this.#exitPath(id);
    try {
      const raw = (await readFile(path, "utf8")).trim();
      if (!/^\d{1,3}$/u.test(raw)) return undefined;
      const info = await stat(path).catch(() => undefined);
      return { code: Number(raw), at: new Date(info?.mtimeMs ?? this.#now()).toISOString() };
    } catch {
      return undefined;
    }
  }

  async #lastLine(path: string): Promise<string> {
    const tail = await readTail(path, LAST_LINE_BYTES);
    const lines = tail.text.split("\n");
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = (lines[index] ?? "").trim();
      if (line) return line.slice(0, WATCHER_LIMITS.logLine);
    }
    return "";
  }

  #exitPath(id: string): string {
    return join(this.#logDir, `${id}.exit`);
  }

  #scriptPath(id: string): string {
    return join(this.#logDir, `${id}.sh`);
  }

  /** The command lives in a private HUI-owned script file; the child's command
   * line is just the shell and that path. */
  async #writeScript(record: WatcherRecord): Promise<void> {
    await writeFile(this.#scriptPath(record.id), `${watcherScript(record.command, record.logPath, this.#exitPath(record.id))}\n`, { mode: 0o700 });
  }

  #require(sessionId: string, id: string): WatcherRecord {
    const record = this.#records.get(id);
    if (!record || record.sessionId !== sessionId) {
      throw new WatcherNotFoundError(`No watcher ${id} in this conversation.`);
    }
    return record;
  }

  #view(id: string): Watcher {
    const view = this.#views.get(id);
    if (!view) throw new WatcherNotFoundError(`No watcher ${id} in this conversation.`);
    return view;
  }

  #watcherId(params: Record<string, unknown>): string {
    return text(params["id"], "id", 100);
  }

  async #read(): Promise<WatcherRecord[]> {
    let raw: string;
    try {
      raw = await readFile(this.#file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new WatcherStoreError("HUI's watcher registry could not be read.", { cause: error });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new WatcherStoreError("HUI's watcher registry is not valid JSON.", { cause: error });
    }
    if (!isRecord(parsed) || !Array.isArray(parsed["watchers"])) {
      throw new WatcherStoreError("HUI's watcher registry has an invalid shape.");
    }
    return parsed["watchers"].map(parseRecord).filter((record): record is WatcherRecord => record !== undefined);
  }

  #write(): Promise<void> {
    const operation = this.#mutation.then(async () => {
      const file: WatcherFile = {
        version: STORE_VERSION,
        watchers: [...this.#records.values()].map((record) => ({
          id: record.id,
          sessionId: record.sessionId,
          cwd: record.cwd,
          purpose: record.purpose,
          target: record.target,
          outcome: record.outcome,
          command: record.command,
          logPath: record.logPath,
          pid: record.pid,
          startedAt: record.startedAt,
          ...(record.stoppedAt ? { stoppedAt: record.stoppedAt } : {}),
          ...(record.keepRunning ? { keepRunning: true } : {}),
          ...(record.reportedAt ? { reportedAt: record.reportedAt } : {}),
          ...(record.interrupted ? { interrupted: true } : {}),
        })),
      };
      try {
        await mkdir(dirname(this.#file), { recursive: true });
        const temporary = `${this.#file}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
        await writeFile(temporary, `${JSON.stringify(file, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
        await rename(temporary, this.#file);
      } catch (error) {
        throw new WatcherStoreError("HUI's watcher registry could not be written.", { cause: error });
      }
    });
    this.#mutation = operation.then(() => undefined, () => undefined);
    return operation;
  }
}
