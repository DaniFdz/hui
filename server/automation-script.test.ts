/**
 * A task that is a codemode script instead of a prompt. These tests drive the real `executeAutomationTask` over an
 * isolated store file and a fake session table: the script runs in the gateway's codemode sandbox, a script that says
 * nothing sends nothing, and one that prompts delivers exactly one prompt after its checkpoint. A hand-written store
 * file gives a task a short deadline, so a timeout test does not wait for the ten-second minimum the routes accept.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { test, vi } from "vitest";

import {
  AutomationInputError,
  AutomationService,
  CODEMODE_OFF,
  SCRIPT_ALREADY_DELIVERED,
  SCRIPT_NEEDS_LOCAL_SESSION,
  ScriptGroups,
  processStartTime,
  executeAutomationTask,
  type AutomationRun,
  type AutomationTask,
  type AutomationTaskDeps,
} from "./automation.ts";
import type { LiveSessions } from "./sessions/live-sessions.ts";
import type { SessionRecord } from "./sessions/sessions.ts";
import { waitFor } from "./test-support/wait-for.ts";

/** The session table `readRegistry` answers from, so no test touches HUI's real registry or PI data. */
const registry = vi.hoisted(() => ({ sessions: [] as SessionRecord[] }));
vi.mock("./sessions/sessions.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sessions/sessions.ts")>()),
  readRegistry: async () => registry.sessions,
}));

const future = "2030-01-02T12:00:00.000Z";
const RESTARTED = SCRIPT_ALREADY_DELIVERED;

async function temporaryFile(): Promise<string> {
  return join(await mkdtemp(join(tmpdir(), "hui-automation-script-")), "automation.json");
}

/** A live session table with no runtime: `prompt` only records what it was given. */
function fakeLive(options: { status?: string } = {}) {
  const prompts: string[] = [];
  /** Runs while a prompt is being delivered, before the fake answers it. */
  let during: (() => Promise<void>) | undefined;
  /** While held, the session reports `starting` and never goes idle, so a prompt waiting on it stays waiting. */
  let held = false;
  let subscriber: ((message: { kind: string; id: string; status: string }) => void) | undefined;
  let releases = 0;
  const status = () => (held ? "starting" : options.status ?? "idle");
  const liveSessions = {
    status,
    ensure: () => true,
    transcript: () => [],
    prompt: async (_id: string, text: string) => {
      prompts.push(text);
      await during?.();
    },
    abort: async () => undefined,
    watch: (_id: string, next: typeof subscriber) => {
      subscriber = next;
      return {
        snapshot: { status: status(), transcript: [], queue: { items: [] }, questions: [] },
        unsubscribe: () => {
          if (subscriber === next) subscriber = undefined;
          releases += 1;
        },
      };
    },
  } as unknown as LiveSessions;
  return {
    prompts,
    liveSessions,
    whileDelivering: (fn: () => Promise<void>) => { during = fn; },
    hold: () => { held = true; },
    /** How many times a waiter let go of the session: proof that its wait is over, however it ended. */
    settled: () => releases,
  };
}

const bots: AutomationTaskDeps["bots"] = {
  botForSession: async () => undefined,
  runRoutine: async () => ({}),
  resumeRoutine: async () => ({}),
};

/** A store file, the real executor over it, and a session table that exists but runs nothing. */
async function harness(options: { codemode?: boolean; status?: string } = {}) {
  const file = await temporaryFile();
  registry.sessions = [
    { id: "session-1", title: "Session", group: "Work", cwd: process.cwd(), tool: "pi" } as SessionRecord,
    { id: "session-worker", title: "Worker session", group: "Work", cwd: "/home/me/work", tool: "pi", worker: "worker-1" } as SessionRecord,
  ];
  const live = fakeLive({ status: options.status });
  let codemode = options.codemode ?? true;
  const readSettings = async () => ({ codemode: { enabled: codemode } });
  const service = new AutomationService(
    file,
    (task, signal, context) => executeAutomationTask(task, signal, context, { liveSessions: live.liveSessions, bots, readSettings }),
    undefined,
    { codemodeEnabled: async () => codemode },
  );
  return {
    file,
    service,
    live,
    prompts: live.prompts,
    whileDelivering: live.whileDelivering,
    setCodemode: (enabled: boolean) => { codemode = enabled; },
  };
}

/** Waits until the newest run ended with `status` and the service holds it no longer. */
async function runEnds(service: AutomationService, status: string, timeoutMs = 30_000): Promise<void> {
  await waitFor(`the run to end ${status}`, async () => {
    const { scheduler, runs } = await service.snapshot();
    return runs[0]?.status === status && scheduler.activeRuns === 0;
  }, {
    timeoutMs,
    state: async () => (await service.snapshot()).runs[0],
  });
}

/**
 * Writes a task straight into the store. Only a fixture does this: it is how a task gets a deadline shorter than the
 * ten seconds the routes accept, so a timeout test does not wait ten seconds for a busy script.
 */
function storedTask(overrides: Partial<AutomationTask> = {}): AutomationTask {
  return {
    id: "task-script",
    name: "Script task",
    description: "",
    sessionId: "session-1",
    prompt: "",
    kind: "script",
    script: `text("ran");`,
    schedule: { kind: "at", at: future },
    enabled: false,
    timeoutSeconds: 900,
    createdAt: "2030-01-01T09:00:00.000Z",
    updatedAt: "2030-01-01T09:00:00.000Z",
    nextRunAt: null,
    ...overrides,
  };
}

async function storeWith(file: string, tasks: AutomationTask[], runs: AutomationRun[] = []): Promise<void> {
  await writeFile(file, JSON.stringify({ version: 1, tasks, runs }), "utf8");
}

test("a stored task from before scripts reads back as a prompt task and still runs", async () => {
  const file = await temporaryFile();
  const legacy = { ...storedTask(), kind: undefined, script: undefined, prompt: "Review open work." };
  await storeWith(file, [JSON.parse(JSON.stringify(legacy)) as AutomationTask]);
  const delivered: string[] = [];
  const service = new AutomationService(file, async (task) => {
    delivered.push(task.prompt);
    return { summary: "Done" };
  });
  try {
    const task = (await service.snapshot()).tasks[0]!;
    assert.equal(task.kind, "prompt", "a task written before scripts is a prompt task");
    assert.equal(task.script, undefined);
    await service.run(task.id);
    await runEnds(service, "completed");
    assert.deepEqual(delivered, ["Review open work."]);
    assert.equal((await service.snapshot()).runs[0]?.kind, "prompt");
  } finally {
    service.dispose();
  }
});

test("a script that sends nothing completes with its output and never prompts the session", async () => {
  const { service, prompts } = await harness();
  try {
    const task = await service.create({
      kind: "script", script: `text("nothing to report"); return {};`, prompt: "",
      name: "Quiet script", sessionId: "session-1", schedule: { kind: "at", at: future },
    });
    assert.equal(task.kind, "script");
    assert.equal(task.script, `text("nothing to report"); return {};`);
    assert.equal(task.prompt, "", "a script task holds no prompt of its own");
    await service.run(task.id);
    await runEnds(service, "completed");
    const run = (await service.snapshot()).runs[0]!;
    assert.equal(run.status, "completed");
    assert.equal(run.kind, "script");
    assert.equal(run.delivery, undefined, "nothing was dispatched");
    assert.equal(run.summary, undefined, "a script run reports output, never a model summary");
    assert.match(run.output ?? "", /nothing to report/u);
    assert.deepEqual(prompts, [], "the session was never prompted");
  } finally {
    service.dispose();
  }
});

test("a script's prompt is delivered once, after the run records its checkpoint", async () => {
  const h = await harness();
  try {
    let storedWhileDelivering: AutomationRun | undefined;
    h.whileDelivering(async () => {
      storedWhileDelivering = (JSON.parse(await readFile(h.file, "utf8")) as { runs: AutomationRun[] }).runs[0];
    });
    const task = await h.service.create({
      kind: "script",
      script: `text("asking");\nawait hui.prompt("Look at today's logs");`,
      prompt: "", name: "Prompting script", sessionId: "session-1", schedule: { kind: "at", at: future },
    });
    await h.service.run(task.id);
    await runEnds(h.service, "completed");
    const run = (await h.service.snapshot()).runs[0]!;
    assert.deepEqual(h.prompts, ["Look at today's logs"], "exactly one prompt reached the session");
    assert.equal(run.status, "completed");
    assert.equal(run.kind, "script");
    assert.equal(run.delivery?.text, "Look at today's logs");
    assert.equal(storedWhileDelivering?.status, "running", "the run was still going when the prompt went out");
    assert.equal(storedWhileDelivering?.delivery?.text, "Look at today's logs", "the checkpoint was flushed before the prompt");
  } finally {
    h.service.dispose();
  }
});

test("a script that throws fails the run with its error and sends nothing", async () => {
  const { service, prompts } = await harness();
  try {
    const task = await service.create({
      kind: "script", script: `throw new Error("the script broke");`, prompt: "",
      name: "Broken script", sessionId: "session-1", schedule: { kind: "at", at: future },
    });
    await service.run(task.id);
    await runEnds(service, "failed");
    const run = (await service.snapshot()).runs[0]!;
    assert.equal(run.status, "failed");
    assert.match(run.error ?? "", /the script broke/u);
    assert.deepEqual(prompts, []);
  } finally {
    service.dispose();
  }
});

test("a script past its deadline fails as a timeout while the gateway's loop keeps answering", async () => {
  const h = await harness();
  try {
    // Three seconds: a script that never ends, without waiting for the ten-second minimum the routes accept.
    await storeWith(h.file, [storedTask({ script: "while (true) {}", timeoutSeconds: 3 })]);
    const run = await h.service.run("task-script");
    assert.equal(run.status, "queued");
    await waitFor("the script to be running", async () => (await h.service.snapshot()).runs[0]?.status === "running");
    // A promise the gateway's own loop settles while the script spins in its worker: if the script held the loop,
    // this would only resolve once the run was over.
    const tick = await new Promise<string>((resolve) => { setImmediate(() => resolve("tick")); });
    assert.equal(tick, "tick");
    assert.equal((await h.service.snapshot()).runs[0]?.status, "running", "the script was still spinning when the loop answered");
    await runEnds(h.service, "failed");
    const failed = (await h.service.snapshot()).runs[0]!;
    assert.deepEqual(failed.failure, { kind: "timeout", needsAttention: true });
    assert.match(failed.error ?? "", /timed out/u);
    assert.deepEqual(h.prompts, []);
  } finally {
    h.service.dispose();
  }
});

test("a shell a script starts cannot outlive its run", async () => {
  const h = await harness();
  const pidFile = join(tmpdir(), `hui-automation-pgid-${randomUUID()}.txt`);
  // A single command whose own shell reports its process group, then waits far past the run's deadline.
  const script = `await tools.bash({ command: ${JSON.stringify(`echo $$ > '${pidFile}' && sleep 300`)} });`;
  try {
    await storeWith(h.file, [storedTask({ script, timeoutSeconds: 3 })]);
    // Counts how often the gateway's loop turns while the script waits, so a blocked loop cannot pass as clean.
    let ticks = 0;
    const ticker = setInterval(() => { ticks += 1; }, 20);
    try {
      await h.service.run("task-script");
      await waitFor("the run to be running", async () => (await h.service.snapshot()).runs[0]?.status === "running");
      await runEnds(h.service, "failed");
    } finally {
      clearInterval(ticker);
    }
    const failed = (await h.service.snapshot()).runs[0]!;
    assert.deepEqual(failed.failure, { kind: "timeout", needsAttention: true });
    assert.ok(ticks > 5, `the gateway's loop kept scheduling while the shell ran (saw ${ticks} turns)`);
    const pgid = await waitFor("the shell to report its process group", async () => {
      const text = (await readFile(pidFile, "utf8").catch(() => "")).trim();
      return text ? Number(text) : undefined;
    });
    await waitFor("the shell's process group to be gone", () => {
      try {
        process.kill(-pgid, 0);
        return false;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ESRCH";
      }
    });
    assert.throws(() => process.kill(-pgid, 0), /ESRCH/u, "the shell's whole process group is gone");
  } finally {
    await unlink(pidFile).catch(() => undefined);
    h.service.dispose();
  }
});

test("a script's prompt over the limit is refused loudly and never sent", async () => {
  const { service, prompts } = await harness();
  try {
    const task = await service.create({
      kind: "script", script: `await hui.prompt("x".repeat(20_001));`, prompt: "",
      name: "Long prompt", sessionId: "session-1", schedule: { kind: "at", at: future },
    });
    await service.run(task.id);
    await runEnds(service, "failed");
    const run = (await service.snapshot()).runs[0]!;
    assert.equal(run.status, "failed");
    assert.match(run.error ?? "", /20000/u, "the refusal names the limit");
    assert.deepEqual(prompts, [], "nothing was delivered, truncated or otherwise");
  } finally {
    service.dispose();
  }
});

test("a second prompt in one script run is refused", async () => {
  const { service, prompts } = await harness();
  try {
    const task = await service.create({
      kind: "script", script: `await hui.prompt("first");\nawait hui.prompt("second");`, prompt: "",
      name: "Two prompts", sessionId: "session-1", schedule: { kind: "at", at: future },
    });
    await service.run(task.id);
    await runEnds(service, "failed");
    const run = (await service.snapshot()).runs[0]!;
    assert.match(run.error ?? "", /A script run delivers one prompt\./u);
    assert.deepEqual(prompts, ["first"], "the first prompt stands; a script never delivers a second");
  } finally {
    service.dispose();
  }
});

test("codemode off refuses a script task and fails a run of one", async () => {
  const h = await harness({ codemode: false });
  try {
    await assert.rejects(
      h.service.create({ kind: "script", script: "return {};", prompt: "", name: "Off", sessionId: "session-1", schedule: { kind: "at", at: future } }),
      (error: unknown) => error instanceof AutomationInputError && error.message === CODEMODE_OFF,
    );
    const promptTask = await h.service.create({ name: "Still allowed", sessionId: "session-1", prompt: "Review.", schedule: { kind: "at", at: future } });
    await assert.rejects(
      h.service.update(promptTask.id, { kind: "script", script: "return {};", prompt: "", name: "Still allowed", sessionId: "session-1", schedule: { kind: "at", at: future } }),
      (error: unknown) => error instanceof AutomationInputError && error.message === CODEMODE_OFF,
    );
    assert.equal((await h.service.snapshot()).tasks.length, 1, "the prompt task stays a prompt task");

    // A script task that already exists still refuses to run, and says so on the run itself.
    h.setCodemode(true);
    const scripted = await h.service.create({ kind: "script", script: "return {};", prompt: "", name: "Made while on", sessionId: "session-1", schedule: { kind: "at", at: future } });
    h.setCodemode(false);
    await h.service.run(scripted.id);
    await runEnds(h.service, "failed");
    const run = (await h.service.snapshot()).runs[0]!;
    assert.equal(run.status, "failed");
    assert.equal(run.error, CODEMODE_OFF);
  } finally {
    h.service.dispose();
  }
});

test("a resumed script run that already delivered is never run or delivered again", async () => {
  const h = await harness();
  try {
    const task = storedTask({ script: `text("ran");` });
    await storeWith(h.file, [task], [{
      id: "run-delivered", taskId: task.id, taskName: task.name, sessionId: task.sessionId, source: "manual",
      status: "running", kind: "script", attempt: 1,
      createdAt: new Date().toISOString(), deadlineAt: new Date(Date.now() + 900_000).toISOString(),
      delivery: { text: "Already sent", before: 0 },
    }]);
    await h.service.start();
    await runEnds(h.service, "failed");
    const run = (await h.service.snapshot()).runs[0]!;
    assert.equal(run.error, RESTARTED);
    assert.deepEqual(run.failure, { kind: "interrupted", needsAttention: true });
    assert.equal(run.output, undefined, "the script never ran again");
    assert.deepEqual(h.prompts, [], "and nothing was delivered a second time");
  } finally {
    h.service.dispose();
  }
});

test("tools.bash takes its timeout in seconds, so a one-second command is stopped after one", async () => {
  const h = await harness();
  const pidFile = join(tmpdir(), `hui-automation-bash-timeout-${randomUUID()}.txt`);
  const command = `echo $$ > '${pidFile}'; sleep 30`;
  try {
    await storeWith(h.file, [storedTask({ script: `await tools.bash({ command: ${JSON.stringify(command)}, timeoutSeconds: 1 });` })]);
    await h.service.run("task-script");
    // The run's own budget is 900 seconds: only the one-second timeout can end this within a few seconds.
    await runEnds(h.service, "failed", 15_000);
    const failed = (await h.service.snapshot()).runs[0]!;
    assert.match(failed.error ?? "", /1-second timeout/u, "the failure names the one-second timeout the script asked for");
    const pgid = await waitFor("the shell to report its process group", async () => {
      const text = (await readFile(pidFile, "utf8").catch(() => "")).trim();
      return text ? Number(text) : undefined;
    });
    await waitFor("the stopped command's process group to be gone", () => {
      try {
        process.kill(-pgid, 0);
        return false;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ESRCH";
      }
    });
    assert.throws(() => process.kill(-pgid, 0), /ESRCH/u, "no process of the stopped command is left");
  } finally {
    await unlink(pidFile).catch(() => undefined);
    h.service.dispose();
  }
});

test("a prompt the script never awaited is not dispatched after its run ended", async () => {
  const h = await harness();
  h.live.hold();
  try {
    await storeWith(h.file, [storedTask({ script: `hui.prompt("late"); return {};` })]);
    await h.service.run("task-script");
    // The script returns at once, so its run is over while the un-awaited prompt still waits for the session.
    await runEnds(h.service, "completed");
    assert.equal((await h.service.snapshot()).runs[0]?.delivery, undefined, "nothing was dispatched yet");
    // The run's end ends the call it left behind: its wait is over without the session ever going idle.
    await waitFor("the run's end to end the call it left behind", () => h.live.settled() > 0, { timeoutMs: 5_000 });
    // The call is over, so nothing can still write the run back to running, or dispatch it.
    const run = (await h.service.snapshot()).runs[0]!;
    assert.equal(run.status, "completed", "the finished run was not written back as running");
    assert.equal(run.delivery, undefined, "no delivery was recorded over the finish");
    assert.deepEqual(h.prompts, [], "and no prompt reached the session");
    assert.equal((await h.service.snapshot()).scheduler.activeRuns, 0, "the service holds no run it never finished");
  } finally {
    h.service.dispose();
  }
});

test("a script on a worker session is refused when it is made and when it runs", async () => {
  const h = await harness();
  try {
    await assert.rejects(
      h.service.create({ kind: "script", script: "return {};", prompt: "", name: "Remote", sessionId: "session-worker", schedule: { kind: "at", at: future } }),
      (error: unknown) => error instanceof AutomationInputError && error.message === SCRIPT_NEEDS_LOCAL_SESSION,
    );
    assert.deepEqual((await h.service.snapshot()).tasks, [], "nothing was stored");
    // A task stored before the check still cannot run on this machine's shell.
    await storeWith(h.file, [storedTask({ sessionId: "session-worker" })]);
    await h.service.run("task-script");
    await runEnds(h.service, "failed");
    const run = (await h.service.snapshot()).runs[0]!;
    assert.equal(run.status, "failed");
    assert.equal(run.error, SCRIPT_NEEDS_LOCAL_SESSION);
    assert.deepEqual(h.prompts, []);
  } finally {
    h.service.dispose();
  }
});

test("with codemode off a script task can still be paused, but not rewritten or made", async () => {
  const h = await harness();
  try {
    const task = await h.service.create({ kind: "script", script: "return {};", prompt: "", name: "Pausable", sessionId: "session-1", schedule: { kind: "at", at: future } });
    h.setCodemode(false);
    // The enable switch re-sends the whole task, kind and script included: that is not introducing a script.
    const paused = await h.service.update(task.id, {
      kind: "script", script: "return {};", prompt: "", name: task.name, sessionId: task.sessionId,
      schedule: task.schedule, enabled: false, timeoutSeconds: task.timeoutSeconds,
    });
    assert.equal(paused.enabled, false, "a script task pauses with codemode off");
    await assert.rejects(
      h.service.update(task.id, {
        kind: "script", script: "text(\"changed\");", prompt: "", name: task.name, sessionId: task.sessionId,
        schedule: task.schedule, enabled: false,
      }),
      (error: unknown) => error instanceof AutomationInputError && error.message === CODEMODE_OFF,
      "changing the script still needs codemode on",
    );
    const promptTask = await h.service.create({ name: "Prompt task", sessionId: "session-1", prompt: "Review.", schedule: { kind: "at", at: future } });
    await assert.rejects(
      h.service.update(promptTask.id, { kind: "script", script: "return {};", prompt: "", name: "Prompt task", sessionId: "session-1", schedule: { kind: "at", at: future } }),
      (error: unknown) => error instanceof AutomationInputError && error.message === CODEMODE_OFF,
      "turning a prompt task into a script task needs codemode on",
    );
  } finally {
    h.service.dispose();
  }
});

test("a script whose target session is busy leaves its run skipped and delivers nothing", async () => {
  const h = await harness({ status: "running" });
  try {
    await storeWith(h.file, [storedTask({ script: `await hui.prompt("Are you free?");` })]);
    await h.service.run("task-script");
    await runEnds(h.service, "skipped");
    const run = (await h.service.snapshot()).runs[0]!;
    assert.equal(run.status, "skipped", "a busy session skips the run, as a prompt task's busy run is skipped");
    assert.match(run.error ?? "", /already running/u);
    assert.equal(run.delivery, undefined, "nothing was dispatched");
    assert.deepEqual(h.prompts, []);
  } finally {
    h.service.dispose();
  }
});

test("a failing script records both its error and what it printed first", async () => {
  const { service, prompts } = await harness();
  try {
    const task = await service.create({
      kind: "script", script: `text("checked the logs: nothing yet"); throw new Error("then the script broke");`, prompt: "",
      name: "Prints then breaks", sessionId: "session-1", schedule: { kind: "at", at: future },
    });
    await service.run(task.id);
    await runEnds(service, "failed");
    const run = (await service.snapshot()).runs[0]!;
    assert.equal(run.status, "failed");
    assert.match(run.error ?? "", /then the script broke/u);
    assert.match(run.output ?? "", /checked the logs: nothing yet/u, "what the failing script printed is kept");
    assert.deepEqual(prompts, []);
  } finally {
    service.dispose();
  }
});

test("a resumed script run that delivered reads as interrupted even after its deadline", async () => {
  const h = await harness();
  try {
    const task = storedTask({ script: `text("ran");` });
    await storeWith(h.file, [task], [{
      id: "run-delivered-late", taskId: task.id, taskName: task.name, sessionId: task.sessionId, source: "manual",
      status: "running", kind: "script", attempt: 1,
      createdAt: new Date(Date.now() - 1_800_000).toISOString(), deadlineAt: new Date(Date.now() - 1_700_000).toISOString(),
      delivery: { text: "Already sent", before: 0 },
    }]);
    await h.service.start();
    await runEnds(h.service, "failed");
    const run = (await h.service.snapshot()).runs[0]!;
    assert.equal(run.error, RESTARTED, "the error names the prompt it may have sent");
    assert.deepEqual(run.failure, { kind: "interrupted", needsAttention: true });
    assert.doesNotMatch(run.error ?? "", /timed out/u, "a run whose deadline passed is still about the prompt, not a timeout");
    assert.deepEqual(h.prompts, []);
  } finally {
    h.service.dispose();
  }
});

test("a successful command that backgrounded something leaves nothing behind when the run ends", async () => {
  const h = await harness();
  const pidFile = join(tmpdir(), `hui-automation-background-${randomUUID()}.txt`);
  const command = `echo $$ > '${pidFile}'; sleep 300 &`;
  try {
    await storeWith(h.file, [storedTask({ script: `await tools.bash({ command: ${JSON.stringify(command)} });` })]);
    await h.service.run("task-script");
    await runEnds(h.service, "completed");
    const pgid = await waitFor("the shell to report its process group", async () => {
      const text = (await readFile(pidFile, "utf8").catch(() => "")).trim();
      return text ? Number(text) : undefined;
    });
    await waitFor("the background process of the finished command to be gone", () => {
      try {
        process.kill(-pgid, 0);
        return false;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ESRCH";
      }
    });
    assert.throws(() => process.kill(-pgid, 0), /ESRCH/u, "the command's whole group is gone, though the command succeeded");
  } finally {
    await unlink(pidFile).catch(() => undefined);
    h.service.dispose();
  }
});

test.skipIf(process.platform !== "linux")("a group whose leader started at another time is not signalled", async () => {
  // The kernel handing a freed number to a new process group is not something a test can arrange, so the identity the
  // safety check reads is exercised directly: the same pid, recorded twice with two start times.
  const child = spawn("/bin/sh", ["-c", "sleep 30"], { detached: true, stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
  const pgid = child.pid;
  assert.ok(pgid !== undefined, "the shell was spawned");
  try {
    const started = await waitFor("the shell's start time to be readable", () => processStartTime(pgid));
    // A recorded start time that is not this leader's: the number was reused, and nothing may be signalled.
    const reused = new ScriptGroups();
    reused.add(pgid, started + 1);
    await reused.endAll();
    assert.doesNotThrow(() => process.kill(pgid, 0), "the group is left alone");
    // The start time this leader really has: the group is ours, and the run's end ends it.
    const ours = new ScriptGroups();
    ours.add(pgid, started);
    await ours.endAll();
    await waitFor("our own group to be gone", () => {
      try {
        process.kill(-pgid, 0);
        return false;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ESRCH";
      }
    });
    assert.throws(() => process.kill(-pgid, 0), /ESRCH/u, "the group's own start time ends it");
  } finally {
    signalGroupForTest(pgid);
  }
});

/** Ends a group a test started, so a failed assertion cannot leave it running. */
function signalGroupForTest(pgid: number): void {
  try {
    process.kill(-pgid, "SIGKILL");
  } catch {
    // Already gone.
  }
}
