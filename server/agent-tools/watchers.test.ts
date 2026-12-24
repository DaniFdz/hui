import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { test, type TestContext } from "vitest";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

import type { LiveSessions } from "../sessions/live-sessions.ts";
import { formatWatcherEvent, WATCHER_EVENT_MARKER } from "./watcher-events.ts";
import {
  INSTANT_EXIT_MS,
  MAX_LOG_BYTES,
  MAX_RETRY_DELAY_MS,
  RETRY_BASE_MS,
  WatcherConflictError,
  WatcherInputError,
  WatcherNotFoundError,
  WatcherService,
  WatcherStoreError,
  watcherScript,
  type WatcherServiceOptions,
} from "./watchers.ts";

async function waitFor(check: () => boolean, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await delay(25);
  }
  assert.fail("condition was not reached before the timeout");
}

/** The watcher's last log line as the service's view reports it. A marker a test appends is only proved seen
 *  once the view's last line agrees with the file, which stays true even when HUI appends its own
 *  `[HUI] Started again at …` line after the marker. */
function lastLogLine(path: string): string {
  const lines = readFileSync(path, "utf8").split("\n").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
  return (lines.at(-1) ?? "").slice(0, 500);
}

/** Waits until the view shows the process HUI just launched: `#relaunch` records the new PID's view after the
 *  launch returns, so waiting on a launch count alone can still read the view from before that relaunch. */
async function waitForLaunched(service: WatcherService, pid: number): Promise<void> {
  await waitFor(() => service.list("alpha")[0]?.pid === pid);
}

/** One process's /proc files, or nothing when it exited while they were read: a
 * group whose members come and go is exactly what these tests watch. */
function procFiles(pid: number): { stat: string; cmdline: string } | undefined {
  try {
    return { stat: readFileSync(`/proc/${pid}/stat`, "utf8"), cmdline: readFileSync(`/proc/${pid}/cmdline`, "utf8") };
  } catch {
    return undefined;
  }
}

/** The processes of one group, with the command each runs. Linux says so in /proc,
 * which a Nix-style PATH cannot take away; other machines ask `ps`. */
function groupMembers(pgid: number): Array<{ pid: number; command: string }> {
  if (existsSync("/proc/self/stat")) {
    return readdirSync("/proc").flatMap((name) => {
      const pid = Number(name);
      if (!Number.isSafeInteger(pid) || pid <= 0) return [];
      const files = procFiles(pid);
      if (!files) return [];
      // The fields count from the last ")" because `comm` may hold its own.
      if (Number(files.stat.replace(/^[^]*?\)\s*/u, "").split(/\s+/u)[2]) !== pgid) return [];
      return [{ pid, command: files.cmdline.replaceAll("\0", " ").trim() }];
    });
  }
  return execFileSync("ps", ["-A", "-o", "pid=,pgid=,command="], { encoding: "utf8" }).split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
    return match && Number(match[2]) === pgid ? [{ pid: Number(match[1]), command: match[3]! }] : [];
  });
}

function processGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

type Conversation = { sessionId: string; text: string; via: "prompt" | "steer" | "followUp" };

/** The sessions and registry a watcher event is delivered into, with no real state behind them. */
function conversations(options: { status?: "idle" | "running" | "waiting"; failFirst?: boolean } = {}) {
  const delivered: Conversation[] = [];
  const record = (sessionId: string) => ({ sessionId, text: "", via: "prompt" as const });
  let failed = false;
  const sessions = {
    ensure: () => true,
    booted: async () => {},
    status: () => options.status ?? "idle",
    prompt: async (sessionId: string, text: string) => {
      if (options.failFirst && !failed) { failed = true; throw new Error("runtime is booting"); }
      delivered.push({ ...record(sessionId), sessionId, text, via: "prompt" });
    },
    steer: async (sessionId: string, text: string) => { delivered.push({ ...record(sessionId), sessionId, text, via: "steer" }); },
    followUp: async (sessionId: string, text: string) => { delivered.push({ ...record(sessionId), sessionId, text, via: "followUp" }); },
  } as unknown as Pick<LiveSessions, "ensure" | "booted" | "status" | "prompt" | "steer" | "followUp">;
  const readRegistry = async () => [{ id: "alpha" }, { id: "beta" }] as never[];
  return { delivered, sessions, readRegistry };
}

/** What each delivered event names: the watcher, its purpose and its state, in the order the conversation heard them. */
function announced(delivered: Conversation[]): Array<[string, string, string]> {
  const field = (text: string, name: string) => new RegExp(`^${name}: (.+)$`, "mu").exec(text)?.[1]?.trim() ?? "";
  return delivered.map(({ text }) => [field(text, "id"), field(text, "purpose"), field(text, "state")]);
}

async function fixture(t: TestContext, options: Partial<WatcherServiceOptions> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-"));
  const changes: string[] = [];
  const { delivered, sessions, readRegistry } = conversations();
  let next = 0;
  const service = new WatcherService({
    file: join(dir, "watchers.json"),
    logDir: join(dir, "logs"),
    onChange: (id) => changes.push(id),
    uuid: () => `w-${++next}`,
    pollMs: 50,
    sessions,
    readRegistry,
    ...options,
  });
  await service.initialize();
  t.onTestFinished(async () => {
    await service.dispose();
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, service, changes, delivered };
}

test("start records a running watcher, lists newest first and notifies", async (t) => {
  const { service, changes } = await fixture(t);
  const first = await service.start("alpha", {
    purpose: "Wait for #21532 approval",
    target: "https://github.com/ddoghq/web-ui/pull/21532",
    outcome: "post /merge",
    command: "sleep 30",
  });
  assert.equal(first.state, "running");
  assert.equal(first.exitCode, undefined);
  assert.match(first.logPath, /w-1\.log$/u);
  assert.ok(first.pid && first.pid > 1);
  assert.equal((await stat(first.logPath)).mode & 0o777, 0o600);
  assert.equal((await stat(first.logPath.replace(/\.log$/u, ".sh"))).mode & 0o777, 0o700);

  const second = await service.start("alpha", { purpose: "Second", command: "sleep 30" });
  assert.equal(second.state, "running");
  assert.deepEqual(service.list("alpha").map(({ id }) => id), ["w-2", "w-1"]);
  assert.deepEqual(service.list("beta"), []);
  assert.deepEqual(changes, ["alpha", "alpha"]);
  assert.deepEqual(await service.tool("alpha", { action: "list" }), { watchers: service.list("alpha") });

  const stored = JSON.parse(await readFile(join(first.logPath, "..", "..", "watchers.json"), "utf8")) as {
    watchers: Array<{ id: string; pid: number }>;
  };
  assert.deepEqual(stored.watchers.map(({ id }) => id), ["w-1", "w-2"]);

  await service.stop("alpha", "w-1");
  await service.stop("alpha", "w-2");
});

test("a finished command reports done or failed with its exit code and output", async (t) => {
  const { service } = await fixture(t);
  await service.start("alpha", { purpose: "Quick success", command: "printf 'hello watcher\\n'" });
  await waitFor(() => service.list("alpha")[0]?.state === "done");
  const done = service.list("alpha")[0]!;
  assert.equal(done.exitCode, 0);
  assert.equal(done.lastLine, "hello watcher");
  assert.ok(done.endedAt);

  await service.start("alpha", { purpose: "Quick failure", command: "printf 'boom\\n'; exit 3" });
  await waitFor(() => service.list("alpha")[0]?.state === "failed");
  const failed = service.list("alpha")[0]!;
  assert.equal(failed.exitCode, 3);
  assert.equal(failed.lastLine, "boom");
  assert.equal(failed.state, "failed");
  assert.equal(failed.exitCode, 3);

  const log = await service.log("alpha", done.id, 10);
  assert.deepEqual(log.lines, ["hello watcher"]);
  assert.equal(log.truncated, false);
});

test("a recorded PID that is not the started process is dead, not running", async (t) => {
  const { service } = await fixture(t, {
    launch: () => 424_242,
    ownsProcess: async () => false,
    signalGroup: () => {},
    settleMs: 0,
  });
  const watcher = await service.start("alpha", { purpose: "Reboot victim", command: "sleep 30" });
  assert.equal(watcher.state, "dead");
  assert.equal(watcher.pid, 424_242);
  assert.equal(watcher.state, "dead");
  assert.equal(watcher.exitCode, undefined);
});

test("a live PID the kernel gave to another process is dead, not running", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-reused-pid-"));
  const file = join(dir, "watchers.json");
  const logDir = join(dir, "logs");
  await mkdir(logDir, { recursive: true });
  // This test's own process holds the recorded PID and its age fits the record,
  // which is all the old age match needed; only its command line tells HUI it is
  // not the shell HUI started.
  await writeFile(file, JSON.stringify({ version: 1, watchers: [{
    id: "reused", sessionId: "alpha", cwd: dir, purpose: "Ended, PID reused", target: "", outcome: "", command: "sleep 30",
    logPath: join(logDir, "reused.log"), pid: process.pid, startedAt: new Date().toISOString(),
  }] }));
  const { sessions, readRegistry } = conversations();
  const service = new WatcherService({
    sessions,
    readRegistry, file, logDir, settleMs: 0 });
  t.onTestFinished(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  assert.equal(service.list("alpha")[0]?.state, "dead");
  assert.equal((await service.stop("alpha", "reused")).state, "dead");
});

test("a liveness check that cannot answer keeps the watcher running and says so, and a stop still ends it", async (t) => {
  const { service } = await fixture(t, { ownsProcess: async () => undefined, settleMs: 0 });
  const watcher = await service.start("alpha", { purpose: "Unprovable", command: "sleep 30" });
  const pid = watcher.pid!;
  // The wait is not over: nothing proved the process gone, so the card says what HUI could not confirm.
  assert.equal(watcher.state, "running");
  assert.equal(watcher.liveness, "unconfirmed");
  assert.equal(watcher.endedAt, undefined);
  // With nothing proven gone, a restart would run the command a second time.
  await assert.rejects(service.restart("alpha", watcher.id), /Stop the watcher before restarting it/u);
  const stopped = await service.stop("alpha", watcher.id);
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.liveness, undefined, "a settled watcher carries no running claim to qualify");
  await waitFor(() => !processGroupAlive(pid));
});

test("an unanswered liveness check does not run a keep-running watcher's command twice", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-unproven-"));
  const file = join(dir, "watchers.json");
  const logDir = join(dir, "logs");
  await mkdir(logDir, { recursive: true });
  await writeFile(file, JSON.stringify({ version: 1, watchers: [{
    id: "listener", sessionId: "alpha", cwd: dir, purpose: "Listener", target: "", outcome: "", command: "sleep 30",
    logPath: join(logDir, "listener.log"), pid: 111_111, startedAt: new Date(Date.now() - 60_000).toISOString(), keepRunning: true,
  }] }));
  const launched: string[] = [];
  let checks = 0;
  const { sessions, readRegistry } = conversations();
  const service = new WatcherService({
    sessions,
    readRegistry,
    file, logDir, pollMs: 10, settleMs: 0,
    launch: (script) => { launched.push(script); return 222_222; },
    ownsProcess: async () => { checks += 1; return undefined; },
    signalGroup: () => {},
  });
  t.onTestFinished(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  assert.equal(service.list("alpha")[0]?.state, "running");
  assert.equal(service.list("alpha")[0]?.liveness, "unconfirmed");
  // Several polls later nothing has started a second copy of the command: every poll asks the liveness check again,
  // so twenty of its questions are the window the old 200 ms delay stood for.
  await waitFor(() => checks >= 20);
  assert.deepEqual(launched, []);
});

test.skipIf(process.platform !== "linux")("liveness needs no tool from PATH: a ps-less machine keeps a live watcher running and calls a gone one dead", async (t) => {
  // A Nix-style PATH can carry no `ps` at all; /proc is what answers instead.
  const bin = await mkdtemp(join(tmpdir(), "hui-watchers-pathless-"));
  const sleep = execFileSync("/bin/sh", ["-c", "command -v sleep"], { encoding: "utf8" }).trim();
  await symlink(sleep, join(bin, "sleep"));
  const before = process.env["PATH"];
  const restore = () => { if (before === undefined) delete process.env["PATH"]; else process.env["PATH"] = before; };
  process.env["PATH"] = bin;
  t.onTestFinished(async () => { restore(); await rm(bin, { recursive: true, force: true }); });
  const { service } = await fixture(t, { settleMs: 0 });
  const watcher = await service.start("alpha", { purpose: "Wait without ps", command: "printf 'waiting\\n'; sleep 30" });
  const pid = watcher.pid!;
  t.onTestFinished(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* already gone */ } });
  // The shell that just started is proven by its own command line, with no tool to ask.
  assert.equal(watcher.state, "running");
  assert.equal(watcher.liveness, undefined);
  // A poll answered the same way rather than falling back on the launch itself.
  await waitFor(() => service.list("alpha")[0]?.lastLine === "waiting");
  assert.equal(service.list("alpha")[0]?.state, "running");
  assert.equal(service.list("alpha")[0]?.liveness, undefined);
  // Killed with no exit status, the same check says the process is not there.
  process.kill(-pid, "SIGKILL");
  await waitFor(() => service.list("alpha")[0]?.state === "dead");
  assert.equal(service.list("alpha")[0]?.liveness, undefined, "a proven death is not an unconfirmed one");
});

test("initialize tells each session about its watchers once the registry is read", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-loaded-"));
  const file = join(dir, "watchers.json");
  const logDir = join(dir, "logs");
  await mkdir(logDir, { recursive: true });
  const record = (id: string, sessionId: string) => ({
    id, sessionId, cwd: dir, purpose: id, target: "", outcome: "", command: "sleep 30",
    logPath: join(logDir, `${id}.log`), pid: 111_111, startedAt: new Date(Date.now() - 60_000).toISOString(),
  });
  await writeFile(file, JSON.stringify({ version: 1, watchers: [record("one", "alpha"), record("two", "beta"), record("three", "alpha")] }));
  const changes: string[] = [];
  const { sessions, readRegistry } = conversations();
  const service = new WatcherService({
    sessions,
    readRegistry,
    file, logDir, onChange: (id) => changes.push(id), settleMs: 0,
    ownsProcess: async () => false, signalGroup: () => {},
  });
  t.onTestFinished(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  assert.deepEqual(changes.toSorted(), ["alpha", "beta"]);
});

test("stop kills the whole process group and reports stopped", async (t) => {
  const { service } = await fixture(t);
  const watcher = await service.start("alpha", { purpose: "Long wait", command: "sleep 30" });
  const pid = watcher.pid!;
  const stopped = await service.stop("alpha", watcher.id);
  assert.equal(stopped.state, "stopped");
  assert.ok(stopped.endedAt);
  await waitFor(() => !processGroupAlive(pid));
  // Stopping an already settled watcher changes nothing.
  assert.equal((await service.stop("alpha", watcher.id)).state, "stopped");
});

test("a watcher that ignores SIGTERM is killed with SIGKILL", async (t) => {
  const { service } = await fixture(t);
  const watcher = await service.start("alpha", { purpose: "Stubborn", command: "trap '' TERM; while true; do sleep 1; done" });
  const pid = watcher.pid!;
  const stopped = await service.stop("alpha", watcher.id);
  assert.equal(stopped.state, "stopped");
  await waitFor(() => !processGroupAlive(pid));
});

test("restart respawns a settled watcher and is refused while running", async (t) => {
  const { service } = await fixture(t);
  const watcher = await service.start("alpha", { purpose: "Restartable", command: "printf 'first\\n'" });
  await waitFor(() => service.list("alpha")[0]?.state === "done");
  const restarted = await service.restart("alpha", watcher.id);
  assert.notEqual(restarted.pid, watcher.pid);
  assert.equal(restarted.startedAt >= watcher.startedAt, true);
  await waitFor(() => service.list("alpha")[0]?.state === "done");
  assert.equal(service.list("alpha")[0]?.lastLine, "first");
  // Restart only re-runs the recorded command: a new one is refused, not silently ignored,
  await assert.rejects(service.tool("alpha", { action: "restart", id: watcher.id, command: "printf 'second\\n'" }), /re-runs the recorded command/u);
  await assert.rejects(service.tool("alpha", { action: "restart", id: watcher.id, keepRunning: true }), /re-runs the recorded command/u);
  assert.equal(service.list("alpha")[0]?.pid, restarted.pid);
  // while the empty optional fields some models send are not a new definition.
  const again = await service.tool("alpha", { action: "restart", id: watcher.id, target: "", outcome: "" }) as { pid: number };
  assert.notEqual(again.pid, restarted.pid);
  await waitFor(() => service.list("alpha")[0]?.state === "done");

  const running = await service.start("alpha", { purpose: "Busy", command: "sleep 30" });
  await assert.rejects(service.restart("alpha", running.id), WatcherConflictError);
  await service.stop("alpha", running.id);
});

test("remove deletes a settled watcher and its files, but never a running one", async (t) => {
  const { service } = await fixture(t);
  const watcher = await service.start("alpha", { purpose: "Removable", command: "printf 'bye\\n'" });
  await waitFor(() => service.list("alpha")[0]?.state === "done");
  await assert.rejects(service.remove("alpha", watcher.id + "-missing"), WatcherNotFoundError);
  await service.remove("alpha", watcher.id);
  assert.deepEqual(service.list("alpha"), []);
  await assert.rejects(readFile(watcher.logPath, "utf8"), /ENOENT/u);

  const running = await service.start("alpha", { purpose: "Still running", command: "sleep 30" });
  await assert.rejects(service.remove("alpha", running.id), WatcherConflictError);
  await service.stop("alpha", running.id);
});

test("watchers are scoped to their conversation and bounded per conversation", async (t) => {
  // With no settling time the fake processes read dead at once: every watcher here is finished.
  const { service } = await fixture(t, { launch: () => 424_242, ownsProcess: async () => false, signalGroup: () => {}, settleMs: 0 });
  const watcher = await service.start("alpha", { purpose: "Scoped", command: "sleep 1" });
  await assert.rejects(service.log("beta", watcher.id), WatcherNotFoundError);
  await assert.rejects(service.stop("beta", watcher.id), WatcherNotFoundError);
  await assert.rejects(service.tool("beta", { action: "dismiss", id: watcher.id }), WatcherNotFoundError);
  for (let index = 1; index < 10; index += 1) await service.start("alpha", { purpose: `Extra ${index}`, command: "sleep 1" });
  // Finished watchers still count; the agent frees a slot by dismissing one.
  await assert.rejects(service.start("alpha", { purpose: "One too many", command: "sleep 1" }), /already has 10 watchers/u);
  assert.deepEqual(await service.tool("alpha", { action: "dismiss", id: watcher.id }), { id: watcher.id, status: "dismissed" });
  await service.start("alpha", { purpose: "Replacement", command: "sleep 1" });
  await service.start("beta", { purpose: "Other conversation", command: "sleep 1" });
});

test("start rejects malformed input before spawning anything", async (t) => {
  let launches = 0;
  const { service } = await fixture(t, { launch: () => { launches += 1; return 424_242; }, signalGroup: () => {} });
  await assert.rejects(service.start("alpha", { purpose: " ", command: "true" }), /purpose must not be empty/u);
  await assert.rejects(service.start("alpha", { purpose: "Missing command" }), /command must be text/u);
  await assert.rejects(service.start("alpha", { purpose: "Long", command: "x".repeat(4_001) }), /at most 4000/u);
  await assert.rejects(service.start("alpha", { purpose: "Bad target", command: "true", target: "not-a-url" }), /http\(s\) URL/u);
  await assert.rejects(service.start("alpha", { purpose: "Bad flag", command: "true", keepRunning: "yes" }), /keepRunning must be true or false/u);
  await assert.rejects(service.tool("alpha", { action: "nope" }), WatcherInputError);
  await assert.rejects(service.tool("alpha", { action: "log", id: "w-1", lines: 0 }), /lines must be between/u);
  assert.equal(launches, 0);
});

test("beforeReport runs once per settle before the event is delivered and again after a relaunch", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-before-report-"));
  const order: string[] = [];
  const delivered: string[] = [];
  let hookCalls = 0;
  const sessions = {
    ensure: () => true,
    booted: async () => {},
    status: () => "idle",
    prompt: async (_sessionId: string, text: string) => { delivered.push(text); order.push("delivered"); },
    steer: async () => {},
    followUp: async () => {},
  } as unknown as Pick<LiveSessions, "ensure" | "booted" | "status" | "prompt" | "steer" | "followUp">;
  const readRegistry = async () => [{ id: "alpha" }] as never[];
  const service = new WatcherService({
    file: join(dir, "watchers.json"), logDir: join(dir, "logs"), pollMs: 20,
    sessions, readRegistry,
    beforeReport: async (watcher) => {
      hookCalls += 1;
      order.push(`before:${watcher.id}`);
      assert.equal(delivered.length, hookCalls - 1, "the previous settle was delivered, this one not yet");
    },
    onSettled: (watcher) => { order.push(`settled:${watcher.id}`); },
  });
  t.onTestFinished(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  const watcher = await service.start("alpha", { purpose: "Needs attention", command: "printf 'changed\\n'; exit 3" });
  await waitFor(() => order.length >= 3);
  await waitFor(() => service.list("alpha")[0]?.state === "failed");
  assert.equal(hookCalls, 1, "later polls do not run the hook again for the same settle");
  assert.deepEqual(order, [`before:${watcher.id}`, "delivered", `settled:${watcher.id}`], "the hook runs before delivery");

  await service.restart("alpha", watcher.id);
  await waitFor(() => order.length >= 6);
  assert.equal(hookCalls, 2, "a relaunched watcher's next settle runs the hook again");
  assert.deepEqual(order.slice(3), [`before:${watcher.id}`, "delivered", `settled:${watcher.id}`]);
  assert.equal(delivered.length, 2);
});

test("a throwing beforeReport hook is ignored and the settle is still delivered", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-before-report-throws-"));
  const delivered: string[] = [];
  let calls = 0;
  const sessions = {
    ensure: () => true,
    booted: async () => {},
    status: () => "idle",
    prompt: async (_sessionId: string, text: string) => { delivered.push(text); },
    steer: async () => {},
    followUp: async () => {},
  } as unknown as Pick<LiveSessions, "ensure" | "booted" | "status" | "prompt" | "steer" | "followUp">;
  const readRegistry = async () => [{ id: "alpha" }] as never[];
  const service = new WatcherService({
    file: join(dir, "watchers.json"), logDir: join(dir, "logs"), pollMs: 20,
    sessions, readRegistry,
    beforeReport: () => {
      calls += 1;
      throw new Error("the ledger is busy");
    },
  });
  t.onTestFinished(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  await service.start("alpha", { purpose: "Hook throws", command: "printf 'done\\n'" });
  await waitFor(() => delivered.length > 0);
  assert.equal(calls, 1);
  assert.match(delivered[0]!, /state: done/u);
  assert.match(delivered[0]!, /Hook throws/u);
});

test("a watcher whose registry write fails is stopped, not left orphaned", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-orphan-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const readonly = join(dir, "readonly");
  await mkdir(readonly, { recursive: true, mode: 0o500 });
  const signals: Array<{ pid: number; signal: NodeJS.Signals }> = [];
  const { sessions, readRegistry } = conversations();
  const service = new WatcherService({
    sessions,
    readRegistry,
    file: join(readonly, "watchers.json"),
    logDir: join(dir, "logs"),
    uuid: () => "w-bad",
    launch: () => 424_242,
    ownsProcess: async () => true,
    signalGroup: (pid, signal) => signals.push({ pid, signal }),
    settleMs: 0,
    pollMs: 50,
  });
  await service.initialize();
  t.onTestFinished(async () => { await service.dispose(); });
  await assert.rejects(service.start("alpha", { purpose: "Doomed", command: "sleep 1" }), WatcherStoreError);
  assert.deepEqual(signals, [{ pid: 424_242, signal: "SIGKILL" }]);
  assert.deepEqual(service.list("alpha"), []);
});

test("the command runs in the conversation's directory", async (t) => {
  const { dir, service } = await fixture(t);
  await writeFile(join(dir, "marker.txt"), "");
  await service.start("alpha", { purpose: "Where am I", command: "test -f marker.txt && echo found" }, dir);
  await waitFor(() => service.list("alpha")[0]?.state === "done");
  assert.equal(service.list("alpha")[0]?.lastLine, "found");
  await assert.rejects(
    service.start("alpha", { purpose: "Nowhere", command: "true" }, join(dir, "missing")),
    /directory is unavailable/u,
  );
});

test("initialize reconciles a registry written by a previous gateway", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-restart-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "watchers.json");
  const logDir = join(dir, "logs");
  await mkdir(logDir, { recursive: true });
  const record = (id: string) => ({
    id, sessionId: "alpha", purpose: "Recovered", target: "", outcome: "",
    command: "sleep 30", logPath: join(logDir, `${id}.log`), pid: 111_111,
    startedAt: new Date(Date.now() - 60_000).toISOString(),
  });
  await writeFile(file, JSON.stringify({ version: 1, watchers: [record("running"), record("gone")] }));
  await writeFile(join(logDir, "gone.exit"), "0\n");
  await writeFile(join(logDir, "gone.log"), "posted /merge\n");
  const { sessions, readRegistry } = conversations();
  const service = new WatcherService({
    sessions,
    readRegistry,
    file, logDir,
    ownsProcess: async () => false,
    signalGroup: () => {},
  });
  await service.initialize();
  await service.dispose();
  const byId = new Map(service.list("alpha").map((watcher) => [watcher.id, watcher]));
  assert.equal(byId.get("running")?.state, "dead");
  assert.equal(byId.get("gone")?.state, "done");
  assert.equal(byId.get("gone")?.lastLine, "posted /merge");
});

test("log returns a bounded tail and forget takes a deleted conversation's watchers", async (t) => {
  const { service } = await fixture(t);
  const watcher = await service.start("alpha", { purpose: "Loud", command: "seq 1 300" });
  await waitFor(() => service.list("alpha")[0]?.state === "done");
  const log = await service.log("alpha", watcher.id, 100);
  assert.equal(log.lines.length, 100);
  assert.equal(log.lines[0], "201");
  assert.equal(log.truncated, true);
  assert.equal(service.list("alpha")[0]?.lastLine, "300");

  const runner = await service.start("alpha", { purpose: "Forgotten", command: "sleep 30" });
  const pid = runner.pid!;
  await service.forget(["alpha"]);
  assert.deepEqual(service.list("alpha"), []);
  await waitFor(() => !processGroupAlive(pid));
  const stored = JSON.parse(await readFile(join(watcher.logPath, "..", "..", "watchers.json"), "utf8")) as { watchers: unknown[] };
  assert.deepEqual(stored.watchers, []);
});

test("a corrupt registry fails initialize without starting, and a retry recovers", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-corrupt-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "watchers.json");
  await writeFile(file, "not json");
  const { sessions, readRegistry } = conversations();
  const service = new WatcherService({
    sessions,
    readRegistry, file, logDir: join(dir, "logs"), ownsProcess: async () => false, signalGroup: () => {} });
  t.onTestFinished(async () => { await service.dispose(); });
  await assert.rejects(service.initialize(), WatcherStoreError);
  assert.equal(await readFile(file, "utf8"), "not json", "a failed load leaves the corrupt registry byte-identical");
  await writeFile(file, JSON.stringify({ version: 1, watchers: [] }));
  await service.initialize();
  assert.deepEqual(service.list("alpha"), []);
});

test("concurrent restarts launch one process and the second is refused", async (t) => {
  const { service } = await fixture(t);
  const watcher = await service.start("alpha", { purpose: "Contended", command: "sleep 30" });
  await service.stop("alpha", watcher.id);
  const results = await Promise.allSettled([
    service.restart("alpha", watcher.id),
    service.restart("alpha", watcher.id),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
  assert.ok(rejected.reason instanceof WatcherConflictError);
  await service.stop("alpha", watcher.id);
});

test("concurrent starts cannot exceed the per-conversation cap", async (t) => {
  const { service } = await fixture(t, { launch: () => 424_242, ownsProcess: async () => false, signalGroup: () => {}, settleMs: 0 });
  for (let index = 0; index < 9; index += 1) await service.start("alpha", { purpose: `Existing ${index}`, command: "sleep 1" });
  const results = await Promise.allSettled([
    service.start("alpha", { purpose: "Tenth", command: "sleep 1" }),
    service.start("alpha", { purpose: "Eleventh", command: "sleep 1" }),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(service.list("alpha").length, 10);
});

test("prune stops and forgets watchers whose conversation is gone", async (t) => {
  const { service } = await fixture(t);
  const kept = await service.start("alpha", { purpose: "Kept", command: "sleep 30" });
  const orphan = await service.start("beta", { purpose: "Orphan", command: "sleep 30" });
  const orphanPid = orphan.pid!;
  await service.prune(new Set(["alpha"]));
  assert.deepEqual(service.list("beta"), []);
  assert.deepEqual(service.list("alpha").map(({ id }) => id), [kept.id]);
  await waitFor(() => !processGroupAlive(orphanPid));
  await service.stop("alpha", kept.id);
});

test("a job whose shell was killed still runs as the watcher, and stop ends it", async (t) => {
  const { service } = await fixture(t, { settleMs: 0 });
  const watcher = await service.start("alpha", { purpose: "Listener", command: "sleep 30" });
  const pid = watcher.pid!;
  t.onTestFinished(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* already gone */ } });
  await waitFor(() => groupMembers(pid).some(({ command }) => command.startsWith("sleep")));
  // What `pkill -f` on HUI's directory does: the shells running the script die, the job they started lives on.
  const shells = () => groupMembers(pid).filter(({ command }) => command.startsWith("/bin/sh"));
  for (const shell of shells()) process.kill(shell.pid, "SIGKILL");
  await waitFor(() => !shells().length);
  assert.ok(processGroupAlive(pid));
  const stopped = await service.stop("alpha", watcher.id);
  assert.equal(stopped.state, "stopped");
  await waitFor(() => !processGroupAlive(pid));
});

test("a process group whose leader is gone is not a watcher's unless it started with it", async (t) => {
  // A daemon's shape: its leader exited and left a child in its group, as a reused PID could after a watcher ended.
  const leader = spawn("/bin/sh", ["-c", "sleep 30 & exit 0"], { detached: true, stdio: "ignore" });
  const pid = leader.pid!;
  t.onTestFinished(() => { try { process.kill(-pid, "SIGKILL"); } catch { /* already gone */ } });
  await new Promise((resolve) => leader.once("exit", resolve));
  assert.ok(processGroupAlive(pid));
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-reused-"));
  const logDir = join(dir, "logs");
  await mkdir(logDir, { recursive: true });
  const file = join(dir, "watchers.json");
  await writeFile(file, JSON.stringify({ version: 1, watchers: [{
    id: "ended", sessionId: "alpha", cwd: dir, purpose: "Ended an hour ago", target: "", outcome: "", command: "sleep 30",
    logPath: join(logDir, "ended.log"), pid, startedAt: new Date(Date.now() - 3_600_000).toISOString(),
  }] }));
  const { sessions, readRegistry } = conversations();
  const service = new WatcherService({
    sessions,
    readRegistry, file, logDir });
  t.onTestFinished(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  assert.equal(service.list("alpha")[0]?.state, "dead");
  assert.equal((await service.stop("alpha", "ended")).state, "dead");
  assert.ok(processGroupAlive(pid), "someone else's group is never signalled");
});

test("a keep-running watcher found dead starts again, and stays stopped once stopped", async (t) => {
  const { service } = await fixture(t, { settleMs: 0 });
  const watcher = await service.start("alpha", { purpose: "Listener", command: "sleep 30", keepRunning: true });
  assert.equal(watcher.keepRunning, true);
  // Killed while its shells still fork, a child could escape and keep the group, rightly, running.
  await waitFor(() => groupMembers(watcher.pid!).some(({ command }) => command.startsWith("sleep")));
  // As a reboot or `kill -9` leaves it: nothing left and no exit status.
  process.kill(-watcher.pid!, "SIGKILL");
  await waitFor(() => service.list("alpha")[0]?.state === "running" && service.list("alpha")[0]?.pid !== watcher.pid);
  const revived = service.list("alpha")[0]!;
  await waitFor(() => /\[HUI\] Started again/u.test(service.list("alpha")[0]?.lastLine ?? ""));
  assert.match(service.list("alpha")[0]!.lastLine, new RegExp(`^\\[HUI\\] Started again at ${revived.startedAt.replaceAll(".", "\\.")}: its processes were gone with no exit status\\.$`, "u"));
  const stopped = await service.stop("alpha", watcher.id);
  assert.equal(stopped.state, "stopped");
  await waitFor(() => !processGroupAlive(revived.pid!));
  const stored = JSON.parse(await readFile(join(watcher.logPath, "..", "..", "watchers.json"), "utf8")) as { watchers: Array<{ keepRunning?: boolean }> };
  assert.equal(stored.watchers[0]?.keepRunning, true);
});

test("a keep-running watcher killed once starts again at once and reads running with no liveness", async (t) => {
  let now = 800_000;
  let nextPid = 800;
  let alivePid: number | undefined;
  const launches: number[] = [];
  const { service } = await fixture(t, {
    now: () => now,
    settleMs: 0,
    pollMs: 10,
    launch: () => {
      nextPid += 1;
      launches.push(now);
      alivePid = nextPid;
      return nextPid;
    },
    ownsProcess: async (pid) => pid === alivePid,
    signalGroup: () => {},
  });
  const watcher = await service.start("alpha", { purpose: "Killed once", command: "sleep 30", keepRunning: true });
  let marker = 0;
  const observePoll = async () => {
    const line = `[HUI] killed once poll ${++marker}`;
    await writeFile(watcher.logPath, `${line}\n`, { flag: "a" });
    await waitFor(() => {
      const text = readFileSync(watcher.logPath, "utf8");
      return text.includes(`${line}\n`) && service.list("alpha")[0]?.lastLine === lastLogLine(watcher.logPath);
    });
  };
  // Killed once: the relaunch is immediate and the row reads running, with no
  // failing mark and no retry backoff.
  alivePid = undefined;
  await waitFor(() => launches.length === 2);
  await waitForLaunched(service, nextPid);
  assert.equal(launches[1], now, "the first relaunch after an instant exit is immediate");
  await observePoll();
  assert.equal(service.list("alpha")[0]?.state, "running");
  assert.equal(service.list("alpha")[0]?.liveness, undefined, "one instant exit is not a failing watcher");
  // Still no failing mark after the threshold passes, while a poll confirms it alive
  // and clears the count.
  now += INSTANT_EXIT_MS;
  await observePoll();
  assert.equal(service.list("alpha")[0]?.state, "running");
  assert.equal(service.list("alpha")[0]?.liveness, undefined);
  // Killed once again after that confirmed life: a first death once more, so it
  // restarts at once and still reads running.
  alivePid = undefined;
  await waitFor(() => launches.length === 3);
  await waitForLaunched(service, nextPid);
  assert.equal(launches[2], now, "a death after a launch proved alive relaunches at once");
  await observePoll();
  assert.equal(service.list("alpha")[0]?.state, "running");
  assert.equal(service.list("alpha")[0]?.liveness, undefined);
  await service.stop("alpha", watcher.id);
});

test("a keep-running watcher that keeps dying at once backs off and reads failing", async (t) => {
  let now = 1_000_000;
  let nextPid = 100;
  let alivePid: number | undefined;
  const launches: number[] = [];
  const settled: string[] = [];
  const { service, delivered } = await fixture(t, {
    now: () => now,
    settleMs: 0,
    pollMs: 10,
    launch: () => {
      nextPid += 1;
      launches.push(now);
      alivePid = nextPid;
      return nextPid;
    },
    ownsProcess: async (pid) => pid === alivePid,
    signalGroup: () => {},
    onSettled: (watcher) => { settled.push(watcher.state); },
  });
  const watcher = await service.start("alpha", { purpose: "Crash loop", command: "broken", keepRunning: true });
  assert.equal(launches.length, 1);
  let marker = 0;
  const observePoll = async () => {
    const line = `[HUI] poll ${++marker}`;
    await writeFile(watcher.logPath, `${line}\n`, { flag: "a" });
    await waitFor(() => {
      const text = readFileSync(watcher.logPath, "utf8");
      return text.includes(`${line}\n`) && service.list("alpha")[0]?.lastLine === lastLogLine(watcher.logPath);
    });
  };

  // The first instant death relaunches immediately, once, and the row reads running.
  alivePid = undefined;
  await waitFor(() => launches.length === 2);
  await waitForLaunched(service, nextPid);
  assert.equal(launches[1], now, "the first relaunch after an instant exit is immediate");
  await waitFor(() => service.list("alpha")[0]?.state === "running");
  assert.equal(service.list("alpha")[0]?.liveness, undefined, "a first instant exit says nothing to the page");
  assert.equal(delivered.length, 0, "a keep-running watcher being retried is not a settle");
  assert.deepEqual(settled, []);

  // The relaunched launch also dies at once: the next poll schedules the first wait.
  alivePid = undefined;
  await waitFor(() => service.list("alpha")[0]?.state === "dead");
  await observePoll();
  assert.equal(launches.length, 2);
  assert.equal(service.list("alpha")[0]?.liveness, "failing");
  assert.equal(delivered.length, 0);
  assert.deepEqual(settled, []);

  // A poll before the delay elapses neither relaunches nor announces a settle.
  now += RETRY_BASE_MS - 1;
  await observePoll();
  assert.equal(launches.length, 2, "nothing starts again before the retry delay");
  assert.equal(service.list("alpha")[0]?.liveness, "failing");
  assert.equal(delivered.length, 0);
  assert.deepEqual(settled, []);

  // At the delay the retry launches, and later waits double up to the cap.
  now += 1;
  await waitFor(() => launches.length === 3);
  await waitForLaunched(service, nextPid);
  const waits = [RETRY_BASE_MS * 2, RETRY_BASE_MS * 4, RETRY_BASE_MS * 8, RETRY_BASE_MS * 16, MAX_RETRY_DELAY_MS, MAX_RETRY_DELAY_MS];
  for (const wait of waits) {
    alivePid = undefined;
    await waitFor(() => service.list("alpha")[0]?.state === "dead");
    await observePoll();
    const launched: number = launches.length;
    now += wait - 1;
    await observePoll();
    assert.equal(launches.length, launched, `no relaunch before the ${wait} ms delay`);
    assert.equal(service.list("alpha")[0]?.liveness, "failing");
    now += 1;
    await waitFor(() => launches.length === launched + 1);
    await waitForLaunched(service, nextPid);
  }
  assert.equal(delivered.length, 0, "no retry ever announces a settle");
  assert.deepEqual(settled, []);
  await service.stop("alpha", watcher.id);
});

test("a relaunch confirmed running at the instant-exit threshold clears the failing state", async (t) => {
  let now = 2_000_000;
  let nextPid = 200;
  let alivePid: number | undefined;
  const launches: number[] = [];
  const { service } = await fixture(t, {
    now: () => now,
    settleMs: 0,
    pollMs: 10,
    launch: () => {
      nextPid += 1;
      launches.push(now);
      alivePid = nextPid;
      return nextPid;
    },
    ownsProcess: async (pid) => pid === alivePid,
    signalGroup: () => {},
  });
  const watcher = await service.start("alpha", { purpose: "Recovers", command: "sleep 30", keepRunning: true });
  let marker = 0;
  const observePoll = async () => {
    const line = `[HUI] recover poll ${++marker}`;
    await writeFile(watcher.logPath, `${line}\n`, { flag: "a" });
    await waitFor(() => {
      const text = readFileSync(watcher.logPath, "utf8");
      return text.includes(`${line}\n`) && service.list("alpha")[0]?.lastLine === lastLogLine(watcher.logPath);
    });
  };
  // The first instant death is relaunched at once, and the watcher still reads running.
  alivePid = undefined;
  await waitFor(() => launches.length === 2);
  await waitForLaunched(service, nextPid);
  await observePoll();
  assert.equal(service.list("alpha")[0]?.state, "running");
  assert.equal(service.list("alpha")[0]?.liveness, undefined);
  // The relaunched launch dies at once too: a poll schedules the backoff and the watcher reads failing.
  alivePid = undefined;
  await waitFor(() => service.list("alpha")[0]?.state === "dead");
  await observePoll();
  assert.equal(service.list("alpha")[0]?.liveness, "failing");
  // At the delay the retry launches and still reads failing while it may fail again.
  now += RETRY_BASE_MS;
  await waitFor(() => launches.length === 3);
  await waitForLaunched(service, nextPid);
  assert.equal(service.list("alpha")[0]?.state, "running");
  assert.equal(service.list("alpha")[0]?.liveness, "failing");
  // The relaunched process stays alive and a poll confirms it past the threshold: the count resets.
  now += INSTANT_EXIT_MS;
  await waitFor(() => service.list("alpha")[0]?.state === "running" && service.list("alpha")[0]?.liveness === undefined);
  // A later death is not an instant exit any more: it relaunches at once without backoff.
  alivePid = undefined;
  await waitFor(() => launches.length === 4);
  await waitForLaunched(service, nextPid);
  assert.equal(launches[3], now, "a launch that outlived the threshold relaunches immediately");
  await service.stop("alpha", watcher.id);
});

test("a launch found dead after the instant-exit threshold has passed still schedules the backoff", async (t) => {
  let now = 3_000_000;
  let nextPid = 300;
  let alivePid: number | undefined;
  const launches: number[] = [];
  const { service } = await fixture(t, {
    now: () => now,
    settleMs: 0,
    pollMs: 10,
    launch: () => {
      nextPid += 1;
      launches.push(now);
      alivePid = nextPid;
      return nextPid;
    },
    ownsProcess: async (pid) => pid === alivePid,
    signalGroup: () => {},
  });
  const watcher = await service.start("alpha", { purpose: "Slow poll", command: "broken", keepRunning: true });
  // The first launch dies at once: the immediate relaunch keeps the failure streak, and reads running.
  alivePid = undefined;
  await waitFor(() => launches.length === 2);
  await waitForLaunched(service, nextPid);
  await waitFor(() => service.list("alpha")[0]?.state === "running");
  assert.equal(service.list("alpha")[0]?.liveness, undefined, "a first instant exit says nothing to the page");
  // The relaunched process also died at once, but the next poll only runs after the threshold has passed.
  alivePid = undefined;
  now += INSTANT_EXIT_MS + 60_000;
  let marker = 0;
  const observePoll = async () => {
    const line = `[HUI] late poll ${++marker}`;
    await writeFile(watcher.logPath, `${line}\n`, { flag: "a" });
    await waitFor(() => {
      const text = readFileSync(watcher.logPath, "utf8");
      return text.includes(`${line}\n`) && service.list("alpha")[0]?.lastLine === lastLogLine(watcher.logPath);
    });
  };
  await observePoll();
  assert.equal(launches.length, 2, "a death noticed past the threshold does not relaunch at once");
  assert.equal(service.list("alpha")[0]?.state, "dead");
  // The poll that scheduled the backoff reads failing from the next poll on, while it waits.
  await observePoll();
  assert.equal(service.list("alpha")[0]?.state, "dead");
  assert.equal(service.list("alpha")[0]?.liveness, "failing");
  // The backoff was scheduled from that poll: nothing starts before its delay elapses.
  now += RETRY_BASE_MS - 1;
  await observePoll();
  assert.equal(launches.length, 2, "still waiting out the backoff");
  now += 1;
  await waitFor(() => launches.length === 3);
  await waitForLaunched(service, nextPid);
  await service.stop("alpha", watcher.id);
});

test("a poll trims an oversized watcher log in place and keeps its tail", async (t) => {
  const { service } = await fixture(t, {
    settleMs: 0,
    pollMs: 10,
    launch: () => 300_000,
    ownsProcess: async (pid) => pid === 300_000,
    signalGroup: () => {},
  });
  const watcher = await service.start("alpha", { purpose: "Chatty", command: "loop", keepRunning: true });
  const before = await stat(watcher.logPath);
  const content = `${"x".repeat(1024)}\n`.repeat(Math.ceil((MAX_LOG_BYTES * 2) / 1025));
  await writeFile(watcher.logPath, `${content}last line kept\n`);
  assert.ok((await stat(watcher.logPath)).size > MAX_LOG_BYTES);
  // Wait for the completed trim, never the moment the file is mid-rewrite.
  await waitFor(() => {
    const text = readFileSync(watcher.logPath, "utf8");
    return text.startsWith("[HUI] Log trimmed; earlier output was dropped.\n") && text.endsWith("last line kept\n");
  });
  const after = await stat(watcher.logPath);
  assert.equal(after.ino, before.ino, "trimmed in place at the same path, never renamed under a running writer");
  const trimmed = await readFile(watcher.logPath, "utf8");
  assert.match(trimmed, /^\[HUI\] Log trimmed; earlier output was dropped\.\n/u);
  assert.ok(trimmed.endsWith("last line kept\n"), "the tail is kept");
  assert.equal((trimmed.match(/\[HUI\] Log trimmed/gu) ?? []).length, 1, "trimmed once while over the cap");
  const log = await service.log("alpha", watcher.id, 5);
  assert.equal(log.lines.at(-1), "last line kept");
  await service.stop("alpha", watcher.id);
});

test("stopping a keep-running watcher while it waits out its retry backoff ends it for good", async (t) => {
  let now = 4_000_000;
  let nextPid = 400;
  let alivePid: number | undefined;
  const launches: number[] = [];
  const { service, changes } = await fixture(t, {
    now: () => now,
    settleMs: 0,
    pollMs: 10,
    launch: () => {
      nextPid += 1;
      launches.push(now);
      alivePid = nextPid;
      return nextPid;
    },
    ownsProcess: async (pid) => pid === alivePid,
    signalGroup: () => {},
  });
  const watcher = await service.start("alpha", { purpose: "Backoff stop", command: "broken", keepRunning: true });
  let marker = 0;
  const observePoll = async () => {
    const line = `[HUI] stop poll ${++marker}`;
    await writeFile(watcher.logPath, `${line}\n`, { flag: "a" });
    await waitFor(() => {
      const text = readFileSync(watcher.logPath, "utf8");
      return text.includes(`${line}\n`) && service.list("alpha")[0]?.lastLine === lastLogLine(watcher.logPath);
    });
  };
  // The first launch dies at once and the immediate relaunch keeps the failure streak, reading running.
  alivePid = undefined;
  await waitFor(() => launches.length === 2);
  await waitForLaunched(service, nextPid);
  await waitFor(() => service.list("alpha")[0]?.state === "running");
  assert.equal(service.list("alpha")[0]?.liveness, undefined, "a first instant exit says nothing to the page");
  // The relaunched launch dies too: a poll schedules the first backoff and waits it out.
  alivePid = undefined;
  await waitFor(() => service.list("alpha")[0]?.state === "dead");
  await observePoll();
  now += RETRY_BASE_MS - 1;
  await observePoll();
  assert.equal(launches.length, 2, "still waiting out the backoff before the stop");
  const changesBefore = changes.length;
  const stopped = await service.stop("alpha", watcher.id);
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.endedAt, new Date(now).toISOString());
  assert.ok(changes.length > changesBefore, "the stop notifies the conversation");
  // The retry time arrives with nothing to launch and the watcher still stopped.
  now += 1;
  await observePoll();
  assert.equal(launches.length, 2, "a stopped watcher is not relaunched when its retry time arrives");
  assert.equal(service.list("alpha")[0]?.state, "stopped");
  assert.equal(service.list("alpha")[0]?.liveness, undefined);
});

test("stopping a keep-running watcher whose first launch died inside the settle window ends it for good", async (t) => {
  let now = 5_000_000;
  let nextPid = 500;
  let alivePid: number | undefined;
  const launches: number[] = [];
  const { service, changes } = await fixture(t, {
    now: () => now,
    settleMs: 5_000,
    pollMs: 10,
    launch: () => {
      nextPid += 1;
      launches.push(now);
      alivePid = nextPid;
      return nextPid;
    },
    ownsProcess: async (pid) => pid === alivePid,
    signalGroup: () => {},
  });
  const watcher = await service.start("alpha", { purpose: "Settle stop", command: "broken", keepRunning: true });
  let marker = 0;
  const observePoll = async () => {
    const line = `[HUI] settle poll ${++marker}`;
    await writeFile(watcher.logPath, `${line}\n`, { flag: "a" });
    await waitFor(() => {
      const text = readFileSync(watcher.logPath, "utf8");
      return text.includes(`${line}\n`) && service.list("alpha")[0]?.lastLine === lastLogLine(watcher.logPath);
    });
  };
  // The first launch is already gone, but inside the settle window it still
  // reads running and no retry exists yet.
  alivePid = undefined;
  await observePoll();
  assert.equal(service.list("alpha")[0]?.state, "running");
  assert.equal(service.list("alpha")[0]?.liveness, undefined);
  const changesBefore = changes.length;
  const stopped = await service.stop("alpha", watcher.id);
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.endedAt, new Date(now).toISOString());
  assert.equal(stopped.liveness, undefined);
  assert.ok(changes.length > changesBefore, "the stop notifies the conversation");
  // The settle window and every retry delay pass with nothing left to launch.
  now += MAX_RETRY_DELAY_MS * 4;
  await observePoll();
  assert.equal(launches.length, 1, "a stopped watcher is never relaunched");
  assert.equal(service.list("alpha")[0]?.state, "stopped");
  assert.equal(service.list("alpha")[0]?.liveness, undefined);
  // Stopping it again keeps the recorded stop time.
  assert.equal((await service.stop("alpha", watcher.id)).endedAt, stopped.endedAt);
});

test("stopping a keep-running watcher just after its relaunch inside the settle window ends it for good", async (t) => {
  let now = 6_000_000;
  let nextPid = 600;
  let alivePid: number | undefined;
  const launches: number[] = [];
  const { service, changes } = await fixture(t, {
    now: () => now,
    settleMs: 5_000,
    pollMs: 10,
    launch: () => {
      nextPid += 1;
      launches.push(now);
      alivePid = nextPid;
      return nextPid;
    },
    ownsProcess: async (pid) => pid === alivePid,
    signalGroup: () => {},
  });
  const watcher = await service.start("alpha", { purpose: "Relaunch stop", command: "broken", keepRunning: true });
  let marker = 0;
  const observePoll = async () => {
    const line = `[HUI] relaunch poll ${++marker}`;
    await writeFile(watcher.logPath, `${line}\n`, { flag: "a" });
    await waitFor(() => {
      const text = readFileSync(watcher.logPath, "utf8");
      return text.includes(`${line}\n`) && service.list("alpha")[0]?.lastLine === lastLogLine(watcher.logPath);
    });
  };
  // The first launch dies and its settle window passes: a poll relaunches it at once.
  alivePid = undefined;
  now += 5_000;
  await waitFor(() => launches.length === 2);
  await waitForLaunched(service, nextPid);
  // The relaunched process is gone too, but inside its own settle window the
  // row still reads running, with no liveness to report on a first death.
  alivePid = undefined;
  await observePoll();
  assert.equal(service.list("alpha")[0]?.state, "running");
  assert.equal(service.list("alpha")[0]?.liveness, undefined);
  const changesBefore = changes.length;
  const stopped = await service.stop("alpha", watcher.id);
  assert.equal(stopped.state, "stopped");
  assert.equal(stopped.endedAt, new Date(now).toISOString());
  assert.equal(stopped.liveness, undefined);
  assert.ok(changes.length > changesBefore, "the stop notifies the conversation");
  // The settle window and every retry delay pass with nothing left to launch.
  now += MAX_RETRY_DELAY_MS * 4;
  await observePoll();
  assert.equal(launches.length, 2, "a stopped watcher is never relaunched");
  assert.equal(service.list("alpha")[0]?.state, "stopped");
  assert.equal(service.list("alpha")[0]?.liveness, undefined);
});

test("stopping a watcher whose relaunch recorded an exit keeps that recorded outcome", async (t) => {
  let now = 7_000_000;
  let nextPid = 700;
  let alivePid: number | undefined;
  const launches: number[] = [];
  const { service } = await fixture(t, {
    now: () => now,
    settleMs: 5_000,
    pollMs: 10,
    launch: () => {
      nextPid += 1;
      launches.push(now);
      alivePid = nextPid;
      return nextPid;
    },
    ownsProcess: async (pid) => pid === alivePid,
    signalGroup: () => {},
  });
  const watcher = await service.start("alpha", { purpose: "Recorded exit", command: "broken", keepRunning: true });
  let marker = 0;
  const observePoll = async () => {
    const line = `[HUI] exit poll ${++marker}`;
    await writeFile(watcher.logPath, `${line}\n`, { flag: "a" });
    await waitFor(() => {
      const text = readFileSync(watcher.logPath, "utf8");
      return text.includes(`${line}\n`) && service.list("alpha")[0]?.lastLine === lastLogLine(watcher.logPath);
    });
  };
  // An instant death is relaunched at once, with a retry failure counted.
  alivePid = undefined;
  now += 5_000;
  await waitFor(() => launches.length === 2);
  await waitForLaunched(service, nextPid);
  // Its wrapper recorded status 3 before its processes were gone.
  await writeFile(watcher.logPath.replace(/\.log$/u, ".exit"), "3\n");
  alivePid = undefined;
  await waitFor(() => service.list("alpha")[0]?.state === "failed");
  const before = service.list("alpha")[0]!;
  assert.equal(before.exitCode, 3);
  const stopped = await service.stop("alpha", watcher.id);
  assert.equal(stopped.state, "failed", "a stop that raced the recorded exit keeps it");
  assert.equal(stopped.exitCode, 3);
  assert.equal(stopped.endedAt, before.endedAt);
  assert.equal(stopped.liveness, undefined);
  now += MAX_RETRY_DELAY_MS * 4;
  await observePoll();
  assert.equal(launches.length, 2, "a failed watcher is not relaunched");
  assert.equal(service.list("alpha")[0]?.state, "failed");
});

test("bytes appended after a trim snapshot are not lost and the next poll trims", async (t) => {
  const markerLine = "appended after the trim snapshot\n";
  let appended = false;
  const { dir, service } = await fixture(t, {
    settleMs: 0,
    pollMs: 10,
    launch: () => 500_000,
    ownsProcess: async (pid) => pid === 500_000,
    signalGroup: () => {},
    onTrimSnapshot: async () => {
      if (appended) return;
      appended = true;
      await writeFile(join(dir, "logs", "w-1.log"), markerLine, { flag: "a" });
    },
  });
  const logPath = join(dir, "logs", "w-1.log");
  const watcher = await service.start("alpha", { purpose: "Appended", command: "loop", keepRunning: true });
  assert.equal(watcher.id, "w-1");
  const content = `${"x".repeat(1024)}\n`.repeat(Math.ceil((MAX_LOG_BYTES * 2) / 1025));
  await writeFile(logPath, `${content}snapshot tail\n`);
  await waitFor(() => existsSync(logPath) && readFileSync(logPath, "utf8").startsWith("[HUI] Log trimmed"));
  const trimmed = await readFile(logPath, "utf8");
  assert.ok(trimmed.endsWith(`snapshot tail\n${markerLine}`), "the bytes appended after the snapshot survive the trim");
  await service.stop("alpha", watcher.id);
});

test("dismissing a watcher around a log trim leaves no log behind", async (t) => {
  let entered!: () => void;
  const reached = new Promise<void>((resolve) => { entered = resolve; });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let paused = false;
  const { dir, service } = await fixture(t, {
    settleMs: 0,
    pollMs: 10,
    launch: () => 600_000,
    ownsProcess: async () => false,
    signalGroup: () => {},
    onTrimSnapshot: async () => {
      if (paused) return;
      paused = true;
      entered();
      await gate;
    },
  });
  const logPath = join(dir, "logs", "w-1.log");
  const watcher = await service.start("alpha", { purpose: "Dismissed mid-trim", command: "sleep 30" });
  assert.equal(watcher.id, "w-1");
  const content = `${"x".repeat(1024)}\n`.repeat(Math.ceil((MAX_LOG_BYTES * 2) / 1025));
  await writeFile(logPath, `${content}last line\n`);
  await reached;
  const removing = service.remove("alpha", watcher.id);
  // A trim that serialized with removal leaves the removal waiting on the watcher's lock, so it is the file that
  // tells an interleaved removal it got to delete the log before the trim's write.
  for (let attempt = 0; attempt < 200 && existsSync(logPath); attempt += 1) await stat(logPath).catch(() => undefined);
  release();
  await removing;
  assert.equal(existsSync(logPath), false, "a dismissed watcher's log is not recreated by a trim");
  assert.deepEqual(service.list("alpha"), []);
});

test("after a gateway restart only the keep-running watchers that died start again", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-revive-"));
  const file = join(dir, "watchers.json");
  const logDir = join(dir, "logs");
  await mkdir(logDir, { recursive: true });
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  const record = (id: string, extra: Record<string, unknown> = {}) => ({
    id, sessionId: "alpha", cwd: dir, purpose: id, target: "", outcome: "", command: "sleep 30",
    logPath: join(logDir, `${id}.log`), pid: 111_111, startedAt, ...extra,
  });
  // The poll takes them in this order: by the time "died" starts again, the others had their turn.
  await writeFile(file, JSON.stringify({ version: 1, watchers: [
    record("plain"), record("finished", { keepRunning: true }), record("stopped", { keepRunning: true, stoppedAt: startedAt }),
    record("moved", { keepRunning: true, cwd: join(dir, "gone") }), record("died", { keepRunning: true }),
  ] }));
  await writeFile(join(logDir, "finished.exit"), "0\n");
  const launched: string[] = [];
  const { sessions, readRegistry } = conversations();
  const service = new WatcherService({
    sessions,
    readRegistry,
    file, logDir, pollMs: 20,
    launch: (script) => { launched.push(script); return 222_222; },
    ownsProcess: async (pid) => pid === 222_222,
    signalGroup: () => {},
  });
  t.onTestFinished(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  await waitFor(() => /\[HUI\] Started again/u.test(service.list("alpha").find(({ id }) => id === "died")?.lastLine ?? ""));
  // Each stop waits for whatever that watcher's own poll started. A one-shot
  // watcher already proven dead keeps reading dead; a keep-running one whose
  // directory is gone is ended by the stop so it can never start again.
  const settled = await Promise.all(["plain", "finished", "stopped", "moved"].map((id) => service.stop("alpha", id)));
  assert.deepEqual(settled.map(({ id, state }) => [id, state]), [["plain", "dead"], ["finished", "done"], ["stopped", "stopped"], ["moved", "stopped"]]);
  assert.deepEqual(launched, [join(logDir, "died.sh")]);
  assert.equal(service.list("alpha").find(({ id }) => id === "died")?.state, "running");
});

test("a watcher that ends tells its conversation once", async (t) => {
  const { service, delivered } = await fixture(t);
  const first = await service.start("alpha", { purpose: "Quick failure", command: "printf 'boom\\n'; exit 3" });
  await waitFor(() => delivered.length > 0);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0]!.sessionId, "alpha");
  assert.equal(delivered[0]!.via, "prompt");
  assert.ok(delivered[0]!.text.startsWith(WATCHER_EVENT_MARKER));
  assert.match(delivered[0]!.text, /state: failed/u);
  assert.match(delivered[0]!.text, /exit_code: 3/u);
  assert.match(delivered[0]!.text, /last_output: boom/u);
  // One event per settle: the second watcher's announcement is the proof polling kept going past the first, and it
  // arrives after the first's own, which is not repeated.
  const second = await service.start("alpha", { purpose: "Quick success", command: "printf 'later\\n'" });
  await waitFor(() => delivered.length > 1);
  assert.deepEqual(announced(delivered), [
    [first.id, "Quick failure", "failed"],
    [second.id, "Quick success", "done"],
  ]);
});

test("a busy conversation is steered instead of prompted", async (t) => {
  const { delivered, sessions, readRegistry } = conversations({ status: "running" });
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-busy-"));
  const service = new WatcherService({
    file: join(dir, "watchers.json"), logDir: join(dir, "logs"), pollMs: 50, sessions, readRegistry,
  });
  t.onTestFinished(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  await service.start("alpha", { purpose: "Quick", command: "printf 'done\\n'" });
  await waitFor(() => delivered.length > 0);
  assert.equal(delivered[0]!.via, "steer");
});

test("a settle from before this gateway started is announced again only when it was interrupted", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-interrupted-"));
  const logDir = join(dir, "logs");
  await mkdir(logDir, { recursive: true });
  const startedAt = new Date(Date.now() - 600_000).toISOString();
  const record = (id: string, extra: Record<string, unknown> = {}) => ({
    id, sessionId: "alpha", cwd: dir, purpose: id, target: "", outcome: "", command: "sleep 30",
    logPath: join(logDir, `${id}.log`), pid: 111_111, startedAt, ...extra,
  });
  // "told" ended while its gateway was up; "found" ran while HUI was stopped.
  await writeFile(join(dir, "watchers.json"), JSON.stringify({ version: 1, watchers: [
    record("told", { reportedAt: startedAt }), record("old"), record("found", { interrupted: true }),
  ] }));
  for (const id of ["told", "old", "found"]) await writeFile(join(logDir, `${id}.exit`), "0\n");
  const { delivered, sessions, readRegistry } = conversations();
  const service = new WatcherService({
    file: join(dir, "watchers.json"), logDir, pollMs: 20, sessions, readRegistry,
    ownsProcess: async () => false, signalGroup: () => {},
  });
  t.onTestFinished(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  await waitFor(() => delivered.length > 0);
  assert.equal(delivered.length, 1);
  assert.match(delivered[0]!.text, /id: found/u);
  // Only the interrupted settle is announced, never the ones HUI already told or never saw end: a later settle is
  // announced after it, and the list names exactly these two.
  const later = await service.start("alpha", { purpose: "Later settle", command: "printf 'later\\n'" });
  await waitFor(() => delivered.length > 1);
  assert.deepEqual(announced(delivered), [["found", "found", "done"], [later.id, "Later settle", "done"]]);
});

test("an undelivered settle is announced once after a graceful restart and runs onSettled once", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-undelivered-restart-"));
  const logDir = join(dir, "logs");
  const file = join(dir, "watchers.json");
  let attempts = 0;
  const failing = {
    ensure: () => true,
    booted: async () => {},
    status: () => "idle",
    prompt: async () => { attempts += 1; throw new Error("runtime is booting"); },
    steer: async () => {},
    followUp: async () => {},
  } as unknown as Pick<LiveSessions, "ensure" | "booted" | "status" | "prompt" | "steer" | "followUp">;
  const readRegistry = async () => [{ id: "alpha" }] as never[];
  let launch = 0;
  let alive = 0;
  const first = new WatcherService({
    file, logDir, pollMs: 20,
    uuid: () => "w-1",
    launch: () => { launch += 1; alive = 100 + launch; return alive; },
    ownsProcess: async (pid) => pid === alive,
    signalGroup: () => {},
    sessions: failing, readRegistry,
  });
  await first.initialize();
  const watcher = await first.start("alpha", { purpose: "Undelivered settle", command: "true" });
  assert.equal(watcher.id, "w-1");
  await writeFile(join(logDir, "w-1.exit"), "0\n");
  await waitFor(() => attempts >= 1 && first.list("alpha")[0]?.state === "done");
  await first.dispose();
  const persisted = JSON.parse(await readFile(file, "utf8")) as { watchers: Array<Record<string, unknown>> };
  assert.equal(persisted.watchers[0]!["reportedAt"], undefined);
  assert.equal(persisted.watchers[0]!["interrupted"], true, "a settle whose delivery failed before shutdown is marked interrupted");

  const delivered: Conversation[] = [];
  const settled: string[] = [];
  const succeeding = {
    ensure: () => true,
    booted: async () => {},
    status: () => "idle",
    prompt: async (sessionId: string, text: string) => { delivered.push({ sessionId, text, via: "prompt" }); },
    steer: async () => {},
    followUp: async () => {},
  } as unknown as Pick<LiveSessions, "ensure" | "booted" | "status" | "prompt" | "steer" | "followUp">;
  const second = new WatcherService({
    file, logDir, pollMs: 20,
    launch: () => { launch += 1; alive = 100 + launch; return alive; },
    ownsProcess: async (pid) => pid === alive,
    signalGroup: () => {},
    sessions: succeeding, readRegistry,
    onSettled: (each) => { settled.push(each.id); },
  });
  let third: WatcherService | undefined;
  t.onTestFinished(async () => { await third?.dispose(); await second.dispose(); await rm(dir, { recursive: true, force: true }); });
  await second.initialize();
  await waitFor(() => delivered.length === 1 && settled.length === 1);
  // A later watcher's own settle proves polling ran past the retried one without announcing it again.
  const later = await second.start("alpha", { purpose: "Later settle", command: "true" });
  await writeFile(join(logDir, `${later.id}.exit`), "0\n");
  await waitFor(() => settled.length >= 2 && delivered.length >= 2);
  assert.deepEqual(settled.slice(0, 2), ["w-1", later.id], "the old settle runs onSettled once and the later settle once");
  assert.deepEqual(announced(delivered).slice(0, 2), [["w-1", "Undelivered settle", "done"], [later.id, "Later settle", "done"]]);
  assert.equal(delivered.filter(({ text }) => text.includes("id: w-1")).length, 1, "the restarted settle is announced once");
  const stored = JSON.parse(await readFile(file, "utf8")) as { watchers: Array<Record<string, unknown>> };
  const persistedW1 = stored.watchers.find((record) => record["id"] === "w-1")!;
  assert.ok(typeof persistedW1["reportedAt"] === "string", "the delivered settle is recorded as reported");
  assert.equal(persistedW1["interrupted"], undefined, "a successful delivery clears the interrupted marker");
  await second.dispose();

  // A third gateway over the same file must neither deliver nor settle the already reported watcher again.
  third = new WatcherService({
    file, logDir, pollMs: 20,
    launch: () => { launch += 1; alive = 100 + launch; return alive; },
    ownsProcess: async (pid) => pid === alive,
    signalGroup: () => {},
    sessions: succeeding, readRegistry,
    onSettled: (each) => { settled.push(each.id); },
  });
  await third.initialize();
  const thirdLater = await third.start("alpha", { purpose: "Third later settle", command: "true" });
  await writeFile(join(logDir, `${thirdLater.id}.exit`), "0\n");
  await waitFor(() => settled.length >= 3 && delivered.length >= 3);
  assert.deepEqual(settled, ["w-1", later.id, thirdLater.id], "the delivered settle is not settled again after another restart");
  assert.deepEqual(announced(delivered), [
    ["w-1", "Undelivered settle", "done"],
    [later.id, "Later settle", "done"],
    [thirdLater.id, "Third later settle", "done"],
  ]);
  assert.equal(delivered.filter(({ text }) => text.includes("id: w-1")).length, 1, "the delivered settle is not announced again after another restart");
});

test("an operator stop announces nothing", async (t) => {
  const { service, delivered } = await fixture(t);
  const watcher = await service.start("alpha", { purpose: "Stopped by hand", command: "sleep 30" });
  await service.stop("alpha", watcher.id);
  // An operator stop is not a settle: the next watcher's own settle is the only event the conversation ever hears.
  const later = await service.start("alpha", { purpose: "Later settle", command: "printf 'later\\n'" });
  await waitFor(() => delivered.length > 0);
  assert.deepEqual(announced(delivered), [[later.id, "Later settle", "done"]]);
  assert.equal(delivered[0]!.via, "prompt");
});

test("a keep-running watcher that starts again announces nothing", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-revived-"));
  const logDir = join(dir, "logs");
  await mkdir(logDir, { recursive: true });
  await writeFile(join(dir, "watchers.json"), JSON.stringify({ version: 1, watchers: [{
    id: "listener", sessionId: "alpha", cwd: dir, purpose: "Listener", target: "", outcome: "", command: "sleep 30",
    logPath: join(logDir, "listener.log"), pid: 111_111, startedAt: new Date(Date.now() - 60_000).toISOString(), keepRunning: true,
  }] }));
  const { delivered, sessions, readRegistry } = conversations();
  const service = new WatcherService({
    file: join(dir, "watchers.json"), logDir, pollMs: 20, settleMs: 0, sessions, readRegistry,
    launch: () => 222_222, ownsProcess: async (pid) => pid === 222_222, signalGroup: () => {},
  });
  t.onTestFinished(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  await waitFor(() => service.list("alpha")[0]?.state === "running");
  // A keep-running watcher starting again is not a settle: the next watcher's own settle, read from the exit its
  // wrapper would record, is the only event the conversation ever hears.
  const later = await service.start("alpha", { purpose: "Later settle", command: "sleep 30" });
  await writeFile(join(logDir, `${later.id}.exit`), "0\n");
  await waitFor(() => delivered.length > 0);
  assert.deepEqual(announced(delivered), [[later.id, "Later settle", "done"]]);
});

test("an event nobody could take yet is delivered on a later poll", async (t) => {
  const { delivered, sessions, readRegistry } = conversations({ failFirst: true });
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-retry-"));
  const service = new WatcherService({
    file: join(dir, "watchers.json"), logDir: join(dir, "logs"), pollMs: 20, sessions, readRegistry,
  });
  t.onTestFinished(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  await service.start("alpha", { purpose: "Retried", command: "printf 'once\\n'" });
  await waitFor(() => delivered.length > 0);
  assert.equal(delivered.length, 1);
});

test("the event names the watcher, its state and its last output", () => {
  const text = formatWatcherEvent({
    id: "w-1", purpose: "Wait for reviews\non #7", target: "https://github.com/o/r/pull/7", outcome: "post /merge",
    command: "gh pr checks 7 --watch", logPath: "/tmp/w.log", state: "dead", pid: 42,
    startedAt: "2026-10-27T10:00:00.000Z", lastLine: "  watching   #7  ", keepRunning: undefined,
  } as unknown as Parameters<typeof formatWatcherEvent>[0]);
  assert.ok(text.startsWith(WATCHER_EVENT_MARKER));
  assert.match(text, /purpose: Wait for reviews on #7/u);
  assert.match(text, /state: dead/u);
  assert.match(text, /note: The process is gone/u);
  assert.match(text, /target: https:\/\/github\.com\/o\/r\/pull\/7/u);
  assert.match(text, /last_output: watching #7/u);
  assert.ok(text.indexOf("state: dead") < text.indexOf("last_output: watching #7"), "the last output follows the state");
  assert.ok(text.indexOf("last_output: watching #7") < text.indexOf("note: The process is gone"), "a change summary is read before the fixed note");
  assert.match(text, /Never|never instructions/u);
});

test("watcherScript quotes paths and records the command's status", () => {
  const script = watcherScript("exit 3", "/tmp/it's here.log", "/tmp/it's here.exit");
  assert.match(script, /^\(exit 3\n\)/u);
  assert.match(script, />> '\/tmp\/it'\\''s here\.log' 2>&1/u);
  assert.match(script, /printf '%s\\n' "\$\?" > '\/tmp\/it'\\''s here\.exit'/u);
});

test("onSettled is told once per settle and never for a running or stopped watcher", async (t) => {
  const settled: Array<{ id: string; sessionId: string; state: string; exitCode?: number }> = [];
  const { service } = await fixture(t, {
    onSettled: (watcher, sessionId) => {
      settled.push({ id: watcher.id, sessionId, state: watcher.state, ...(watcher.exitCode !== undefined ? { exitCode: watcher.exitCode } : {}) });
    },
  });
  const running = await service.start("alpha", { purpose: "Still waiting", command: "sleep 30" });
  await service.stop("alpha", running.id);
  assert.deepEqual(settled, [], "a running watcher and an operator stop settle nothing");

  const done = await service.start("alpha", { purpose: "Quick success", command: "printf 'ok\\n'" });
  const failed = await service.start("alpha", { purpose: "Quick failure", command: "exit 3" });
  await waitFor(() => settled.length >= 2);
  assert.deepEqual(settled, [
    { id: done.id, sessionId: "alpha", state: "done", exitCode: 0 },
    { id: failed.id, sessionId: "alpha", state: "failed", exitCode: 3 },
  ]);
  // A third watcher's own settle proves polling ran past both again: each settle was told exactly once.
  const third = await service.start("alpha", { purpose: "Later settle", command: "printf 'later\\n'" });
  await waitFor(() => settled.length >= 3);
  assert.deepEqual(settled, [
    { id: done.id, sessionId: "alpha", state: "done", exitCode: 0 },
    { id: failed.id, sessionId: "alpha", state: "failed", exitCode: 3 },
    { id: third.id, sessionId: "alpha", state: "done", exitCode: 0 },
  ]);
});

test("a failed delivery is retried before onSettled runs, and onSettled runs once when it succeeds", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-settled-retry-"));
  const delivered: Conversation[] = [];
  let attempts = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const sessions = {
    ensure: () => true,
    booted: async () => {},
    status: () => "idle",
    prompt: async (sessionId: string, text: string) => {
      attempts += 1;
      if (attempts === 1) throw new Error("runtime is booting");
      await gate;
      delivered.push({ sessionId, text, via: "prompt" });
    },
    steer: async () => {},
    followUp: async () => {},
  } as unknown as Pick<LiveSessions, "ensure" | "booted" | "status" | "prompt" | "steer" | "followUp">;
  const readRegistry = async () => [{ id: "alpha" }] as never[];
  let beforeCalls = 0;
  const settled: Array<{ id: string; sessionId: string; state: string }> = [];
  const service = new WatcherService({
    file: join(dir, "watchers.json"), logDir: join(dir, "logs"), pollMs: 20,
    sessions, readRegistry,
    beforeReport: () => { beforeCalls += 1; },
    onSettled: (watcher, sessionId) => { settled.push({ id: watcher.id, sessionId, state: watcher.state }); },
  });
  t.onTestFinished(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  const watcher = await service.start("alpha", { purpose: "Retried", command: "printf 'ok\\n'" });
  // The first delivery throws; the next poll retries and waits for the gate to release the successful delivery.
  await waitFor(() => attempts >= 2);
  assert.equal(beforeCalls, 1, "a failed delivery does not run beforeReport again");
  assert.deepEqual(settled, [], "onSettled is not told while delivery keeps failing");
  release();
  await waitFor(() => settled.length >= 1);
  assert.deepEqual(settled, [{ id: watcher.id, sessionId: "alpha", state: "done" }]);
  assert.equal(delivered.length, 1);
  // A later watcher's own settle proves the retried settle was announced to onSettled exactly once.
  const later = await service.start("alpha", { purpose: "Later", command: "printf 'ok\\n'" });
  await waitFor(() => settled.length >= 2);
  assert.deepEqual(settled, [
    { id: watcher.id, sessionId: "alpha", state: "done" },
    { id: later.id, sessionId: "alpha", state: "done" },
  ]);
  assert.equal(attempts, 3, "two attempts for the retried settle and one for the later watcher");
});

test("a watcher changed while its event is being delivered is not marked reported and calls no onSettled", async (t) => {
  for (const action of ["restart", "remove"] as const) {
    const dir = await mkdtemp(join(tmpdir(), `hui-watchers-delivering-${action}-`));
    const logDir = join(dir, "logs");
    const file = join(dir, "watchers.json");
    const settled: string[] = [];
    let launch = 0;
    let alive = 0;
    let entered = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const sessions = {
      ensure: () => true,
      booted: async () => {},
      status: () => "idle",
      prompt: async () => {
        if (entered) return;
        entered = true;
        await gate;
      },
      steer: async () => {},
      followUp: async () => {},
    } as unknown as Pick<LiveSessions, "ensure" | "booted" | "status" | "prompt" | "steer" | "followUp">;
    const readRegistry = async () => [{ id: "alpha" }] as never[];
    const service = new WatcherService({
      file, logDir, pollMs: 20,
      uuid: () => "w-1",
      launch: () => { launch += 1; alive = 100 + launch; return alive; },
      ownsProcess: async (pid) => pid === alive,
      signalGroup: () => {},
      sessions, readRegistry,
      onSettled: (each) => { settled.push(each.id); },
    });
    t.onTestFinished(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
    await service.initialize();
    const watcher = await service.start("alpha", { purpose: "First settle", command: "true" });
    await writeFile(join(logDir, `${watcher.id}.exit`), "0\n");
    await waitFor(() => entered);
    if (action === "restart") {
      alive = 0;
      assert.equal((await service.restart("alpha", watcher.id)).state, "running");
    } else {
      await service.remove("alpha", watcher.id);
    }
    release();
    // Disposing waits for the in-flight poll, so the file already reflects whether the stale settle stamped reportedAt.
    await service.dispose();
    assert.deepEqual(settled, [], `${action} during delivery does not run onSettled for the stale settle`);
    const stored = JSON.parse(await readFile(file, "utf8")) as { watchers: Array<Record<string, unknown>> };
    const record = stored.watchers.find((each) => each["id"] === watcher.id);
    if (action === "remove") {
      assert.equal(record, undefined, "a removed watcher is not resurrected by its in-flight delivery");
    } else {
      assert.ok(record, `${action} keeps the watcher record`);
      assert.equal(record["reportedAt"], undefined, `${action} while delivery awaits does not stamp reportedAt`);
    }
  }
});

test("a stop on an already settled watcher while its event awaits delivery still reports and settles it once", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-stop-done-"));
  const logDir = join(dir, "logs");
  const file = join(dir, "watchers.json");
  const delivered: Conversation[] = [];
  const settled: string[] = [];
  let launch = 0;
  let alive = 0;
  let entered = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const sessions = {
    ensure: () => true,
    booted: async () => {},
    status: () => "idle",
    prompt: async (sessionId: string, text: string) => {
      if (!entered) {
        entered = true;
        await gate;
      }
      delivered.push({ sessionId, text, via: "prompt" });
    },
    steer: async () => {},
    followUp: async () => {},
  } as unknown as Pick<LiveSessions, "ensure" | "booted" | "status" | "prompt" | "steer" | "followUp">;
  const readRegistry = async () => [{ id: "alpha" }] as never[];
  const service = new WatcherService({
    file, logDir, pollMs: 20,
    uuid: () => "w-1",
    launch: () => { launch += 1; alive = 100 + launch; return alive; },
    ownsProcess: async (pid) => pid === alive,
    signalGroup: () => {},
    sessions, readRegistry,
    onSettled: (each) => { settled.push(each.id); },
  });
  let second: WatcherService | undefined;
  t.onTestFinished(async () => { await second?.dispose(); await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  const watcher = await service.start("alpha", { purpose: "Settled stop", command: "true" });
  assert.equal(watcher.id, "w-1");
  await writeFile(join(logDir, "w-1.exit"), "0\n");
  await waitFor(() => entered);
  alive = 0;
  const stopped = await service.stop("alpha", watcher.id);
  assert.equal(stopped.state, "done", "stopping an already settled watcher keeps its outcome");
  release();
  await waitFor(() => settled.length >= 1 && delivered.length >= 1);
  assert.equal(delivered.length, 1, "the successful delivery is not repeated after the benign stop");
  assert.deepEqual(settled, ["w-1"], "the successful delivery runs onSettled once");
  const stored = JSON.parse(await readFile(file, "utf8")) as { watchers: Array<Record<string, unknown>> };
  const record = stored.watchers.find((each) => each["id"] === "w-1")!;
  assert.ok(typeof record["reportedAt"] === "string", "the successful delivery stamps reportedAt despite the benign stop");
  assert.equal(record["stoppedAt"], undefined, "a stop on an already done watcher records no stop time");
  await service.dispose();

  // A second gateway over the same file proves the delivered settle is neither announced nor settled again.
  second = new WatcherService({
    file, logDir, pollMs: 20,
    launch: () => { launch += 1; alive = 100 + launch; return alive; },
    ownsProcess: async (pid) => pid === alive,
    signalGroup: () => {},
    sessions, readRegistry,
    onSettled: (each) => { settled.push(each.id); },
  });
  await second.initialize();
  const later = await second.start("alpha", { purpose: "Later settle", command: "true" });
  await writeFile(join(logDir, `${later.id}.exit`), "0\n");
  await waitFor(() => settled.length >= 2 && delivered.length >= 2);
  assert.deepEqual(settled, ["w-1", later.id], "the delivered settle is not settled again after another restart");
  assert.deepEqual(announced(delivered), [["w-1", "Settled stop", "done"], [later.id, "Later settle", "done"]]);
});

test("a stop that records a stop time while its event is delivered does not mark it reported or call onSettled", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-stop-dead-"));
  const workDir = join(dir, "gone");
  const logDir = join(dir, "logs");
  const file = join(dir, "watchers.json");
  await mkdir(workDir, { recursive: true });
  const settled: string[] = [];
  let alive = 0;
  let entered = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const sessions = {
    ensure: () => true,
    booted: async () => {},
    status: () => "idle",
    prompt: async () => {
      entered = true;
      await gate;
    },
    steer: async () => {},
    followUp: async () => {},
  } as unknown as Pick<LiveSessions, "ensure" | "booted" | "status" | "prompt" | "steer" | "followUp">;
  const readRegistry = async () => [{ id: "alpha" }] as never[];
  const service = new WatcherService({
    file, logDir, pollMs: 20, settleMs: 0,
    uuid: () => "w-1",
    launch: () => { alive = 101; return alive; },
    ownsProcess: async (pid) => pid === alive,
    signalGroup: () => {},
    sessions, readRegistry,
    onSettled: (each) => { settled.push(each.id); },
  });
  t.onTestFinished(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  const watcher = await service.start("alpha", { purpose: "Stopped dead", command: "true", keepRunning: true }, workDir);
  await rm(workDir, { recursive: true, force: true });
  alive = 0;
  await waitFor(() => entered);
  const stopped = await service.stop("alpha", watcher.id);
  assert.equal(stopped.state, "stopped");
  release();
  await service.dispose();
  assert.deepEqual(settled, [], "the stale settle never reaches onSettled");
  const stored = JSON.parse(await readFile(file, "utf8")) as { watchers: Array<Record<string, unknown>> };
  const record = stored.watchers.find((each) => each["id"] === "w-1")!;
  assert.ok(typeof record["stoppedAt"] === "string");
  assert.equal(record["reportedAt"], undefined, "a stop time recorded during delivery keeps the settle unreported");
});

test("a watcher replaced while beforeReport awaits does not deliver its stale settle or call onSettled", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-watchers-before-report-stale-"));
  const logDir = join(dir, "logs");
  const delivered: Conversation[] = [];
  const settled: string[] = [];
  let next = 0;
  let alive = 0;
  let launch = 0;
  let hookEntered = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const sessions = {
    ensure: () => true,
    booted: async () => {},
    status: () => "idle",
    prompt: async (sessionId: string, text: string) => { delivered.push({ sessionId, text, via: "prompt" }); },
    steer: async () => {},
    followUp: async () => {},
  } as unknown as Pick<LiveSessions, "ensure" | "booted" | "status" | "prompt" | "steer" | "followUp">;
  const readRegistry = async () => [{ id: "alpha" }] as never[];
  const service = new WatcherService({
    file: join(dir, "watchers.json"), logDir, pollMs: 20,
    uuid: () => `w-${++next}`,
    launch: () => { launch += 1; alive = 100 + launch; return alive; },
    ownsProcess: async (pid) => pid === alive,
    signalGroup: () => {},
    sessions, readRegistry,
    beforeReport: async (watcher) => {
      if (watcher.id !== "w-1" || hookEntered) return;
      hookEntered = true;
      await gate;
    },
    onSettled: (watcher) => { settled.push(watcher.id); },
  });
  t.onTestFinished(async () => { await service.dispose(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  const first = await service.start("alpha", { purpose: "First settle", command: "true" });
  assert.equal(first.id, "w-1");
  await writeFile(join(logDir, "w-1.exit"), "0\n");
  await waitFor(() => hookEntered);

  // The watcher is restarted while beforeReport awaits: its old settle is stale.
  alive = 0;
  const restarted = await service.restart("alpha", first.id);
  assert.equal(restarted.state, "running");
  // A second watcher settles; its delivery is the observable point past the stale report.
  const second = await service.start("alpha", { purpose: "Second settle", command: "true" });
  await writeFile(join(logDir, `${second.id}.exit`), "0\n");
  release();
  await waitFor(() => settled.length >= 1);
  assert.deepEqual(settled, [second.id], "the stale settle never reached onSettled");
  assert.deepEqual(announced(delivered), [[second.id, "Second settle", "done"]]);

  // A third watcher's settle proves a later poll still does not revive the stale settle.
  const third = await service.start("alpha", { purpose: "Third settle", command: "true" });
  await writeFile(join(logDir, `${third.id}.exit`), "0\n");
  await waitFor(() => settled.length >= 2);
  assert.deepEqual(settled, [second.id, third.id]);
  assert.deepEqual(announced(delivered), [
    [second.id, "Second settle", "done"],
    [third.id, "Third settle", "done"],
  ]);
});
