import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi, type TestContext } from "vitest";
import { BOT_IMPORTED_KICKOFF_LINE, BOT_KICKOFF_MARKER, botKickoffText, type BotRecord } from "../bots-format.ts";
import { SUPERVISOR_PROMPT_PREFIX } from "../runtimes/turn-origins.ts";
import { SUBAGENT_COMPLETION_MARKER } from "../agent-tools/subagent-completion.ts";
import type { AutomationTask } from "../automation.ts";
import { AutomationService, normalizeTaskInput } from "../automation.ts";
import { BotRoutines, routineDisableBody } from "./routines.ts";
import { BotConflictError, BotInputError } from "./bots.ts";
import { BOT_ROUTINE_LIMITS } from "./durable-routines.ts";
import type { SessionRecord } from "../sessions/sessions.ts";

// A script routine's target has to be a session on this machine: the session table is the test's own, never the operator's.
const registry = vi.hoisted(() => ({ sessions: [] as SessionRecord[] }));
vi.mock("../sessions/sessions.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sessions/sessions.ts")>()),
  readRegistry: async () => registry.sessions,
}));

function bot(id: string, handle: string, extra: Partial<BotRecord> = {}): BotRecord {
  return { id, handle, name: handle, cwd: "/tmp", sessionId: `s-${handle}`, createdAt: "", updatedAt: "", ...extra };
}

/**
 * Resolves once `check` holds, as the scheduler's writes land. Limited in time rather than attempts, so a busy machine
 * where the writes land slowly can't fail it early.
 */
async function eventually(check: () => Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail(label);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}

/** A real scheduler on a temporary file, whose runs wait until the test lets them go, and two bots. */
async function harness(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "hui-bot-routines-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const held = new Map<string, () => void>();
  const automation = new AutomationService(join(dir, "automation.json"), (task, signal) => new Promise((resolve, reject) => {
    const cancelled = () => reject(new DOMException("Run cancelled.", "AbortError"));
    if (signal.aborted) return cancelled();
    held.set(task.id, () => resolve({ summary: "done" }));
    signal.addEventListener("abort", cancelled, { once: true });
  }));
  t.onTestFinished(() => automation.dispose());
  const ada = bot("bot-ada", "ada");
  const bob = bot("bot-bob", "bob");
  const bots = [ada, bob];
  const records = new Map<string, Partial<SessionRecord>>();
  const routines = new BotRoutines({
    botForSession: async (sessionId) => bots.find((candidate) => candidate.sessionId === sessionId),
    readSessions: async () => [...records].map(([id, record]) => ({ id, ...record }) as SessionRecord),
    automation, timezone: () => "Europe/Madrid",
  });
  /** The tool as `who` calls it, in a turn `runPrompt` started (the operator's when absent). */
  const as = (who: BotRecord, params: Record<string, unknown>, runPrompt?: string) => {
    records.set(who.sessionId, runPrompt === undefined ? {} : { runPrompt });
    return routines.handle(who.sessionId, params);
  };
  const tasks = async () => (await automation.snapshot()).tasks;
  return { automation, routines, ada, bob, bots, records, held, as, tasks };
}

const hours = (count: number) => new Date(Date.now() + count * 3_600_000).toISOString();

/** The tool's own refusal: never the field check that answers a param the tool doesn't know. */
const refusedBy = (pattern: RegExp) => (error: unknown) =>
  error instanceof BotInputError && !/does not take/u.test(error.message) && pattern.test(error.message);

test("a bot lists, adds, changes and removes only its own chat's routines, and what it adds is recorded as its own", async (t) => {
  const h = await harness(t);
  const morning = await h.automation.create({ name: "Morning", sessionId: h.ada.sessionId, prompt: "Plan the day.", schedule: { kind: "cron", expression: "0 9 * * 1-5", timezone: "Europe/Madrid" } });
  const bobs = await h.automation.create({ name: "Inbox", sessionId: h.bob.sessionId, prompt: "Bob's inbox.", schedule: { kind: "every", everyMs: 3_600_000 } });
  await h.automation.create({ name: "Nightly", sessionId: "s-plain", prompt: "A session's task.", schedule: { kind: "every", everyMs: 3_600_000 } });

  const listed = (await h.as(h.ada, { action: "list" })).text;
  assert.match(listed, /^Now: \d{4}-\d{2}-\d{2}T[\d:.]+Z\. Your routines \(1 active of at most 20\):\n- "Morning" \(id [\w-]+\): cron 0 9 \* \* 1-5 \(Europe\/Madrid\), next \S+; made by the operator\. Prompt: Plan the day\.$/u);
  assert.doesNotMatch(listed, /Inbox|Nightly/u, "another bot's and a session's tasks don't exist for it");

  const until = hours(3);
  const added = await h.as(h.ada, { action: "add", name: "Watch #82", prompt: "Check whether PR #82 is green; remove this routine once it is.", every: "5m", until, runs: 3 });
  assert.match(added.text, /^Added the routine "Watch #82" \(id [\w-]+\): every 5m, first run \S+; until \S+, 3 runs left, then HUI deletes it\. It arrives in this chat as "\[routine: Watch #82\] …"\.$/u);
  const watch = (await h.tasks()).find((task) => task.name === "Watch #82")!;
  assert.deepEqual([watch.sessionId, watch.createdBy, watch.until, watch.runsLeft, watch.enabled, watch.schedule], [
    h.ada.sessionId, { kind: "bot", botId: "bot-ada", handle: "ada" }, until, 3, true, { kind: "every", everyMs: 300_000 },
  ]);
  assert.match((await h.as(h.ada, { action: "list" })).text, /- "Watch #82" \(id [\w-]+\): every 5m, next \S+; until \S+, 3 runs left; made by you\. Prompt: Check whether PR #82/u);

  // Only what it names changes; 0 and "" clear the limits; a cron keeps its time zone unless it names one.
  await h.as(h.ada, { action: "update", routine: "Watch #82", every: "10m", runs: 0 });
  let changed = (await h.tasks()).find((task) => task.id === watch.id)!;
  assert.deepEqual([changed.schedule, changed.runsLeft, changed.until, changed.prompt], [{ kind: "every", everyMs: 600_000 }, undefined, until, watch.prompt]);
  assert.match((await h.as(h.ada, { action: "update", routine: watch.id, enabled: false, until: "" })).text, /^Updated the routine "Watch #82" \(id [\w-]+\): every 10m, paused\.$/u);
  changed = (await h.tasks()).find((task) => task.id === watch.id)!;
  assert.deepEqual([changed.enabled, changed.until, changed.createdBy?.kind], [false, undefined, "bot"], "paused, no end, still its own");
  await h.as(h.ada, { action: "update", routine: "Morning", timezone: "Asia/Tokyo" });
  assert.deepEqual((await h.tasks()).find((task) => task.id === morning.id)?.schedule, { kind: "cron", expression: "0 9 * * 1-5", timezone: "Asia/Tokyo" });

  // Bob's routine, by name or id, is not Ada's to see, change or remove.
  for (const params of [{ action: "update", routine: "Inbox", enabled: false }, { action: "update", routine: bobs.id, name: "Mine" }, { action: "remove", routine: bobs.id }]) {
    await assert.rejects(h.as(h.ada, params), (error: unknown) => error instanceof BotInputError && /You have no routine named/u.test(error.message), JSON.stringify(params));
  }
  const untouched = (await h.tasks()).find((task) => task.id === bobs.id)!;
  assert.deepEqual([untouched.name, untouched.enabled], ["Inbox", true]);

  assert.equal((await h.as(h.ada, { action: "remove", routine: "Watch #82" })).text, "Removed the routine \"Watch #82\".");
  assert.deepEqual((await h.tasks()).map((task) => task.name).toSorted(), ["Inbox", "Morning", "Nightly"]);
});

test("guardrails: at most 20 active routines, once a minute at most, one name each, and only the fields it knows", async (t) => {
  const h = await harness(t);
  const add = (name: string, extra: Record<string, unknown> = {}) => h.as(h.ada, { action: "add", name, prompt: "Tick.", every: "1h", ...extra });
  for (const [params, pattern] of [
    [{ action: "add", name: "Fast", prompt: "p", every: "30s" }, /at most once a minute: every must be at least 1m/u],
    [{ action: "add", name: "Wordy", prompt: "p", every: "5 minutes" }, /every takes a number and s, m, h or d/u],
    [{ action: "add", name: "Never", prompt: "p" }, /Say when it runs/u],
    [{ action: "add", name: "Both", prompt: "p", every: "5m", cron: "* * * * *" }, /Give one of every, cron or at/u],
    [{ action: "add", name: "Zone", prompt: "p", every: "5m", timezone: "UTC" }, /timezone only applies to cron/u],
    [{ action: "add", name: "Badcron", prompt: "p", cron: "0 25 * * *" }, /Cron value 25 must be between 0 and 23/u],
    [{ action: "add", name: "Past", prompt: "p", every: "5m", until: new Date(Date.now() - 60_000).toISOString() }, /Until must be in the future/u],
    [{ action: "add", name: "Short", prompt: "p", every: "2h", until: hours(1) }, /after the task's next run, or it would never run/u],
    [{ action: "add", name: "Many", prompt: "p", every: "5m", runs: BOT_ROUTINE_LIMITS.runs + 1 }, /runs must be a whole number from 1 to 1000/u],
    [{ action: "add", prompt: "p", every: "5m" }, /add needs a name and a prompt/u],
    [{ action: "add", name: "Odd", prompt: "p", every: "5m", sessionId: "s-bob" }, /routines does not take sessionId/u],
    [{ action: "dance" }, /action must be list, add, update or remove/u],
    [{ action: "update", routine: "Nothing" }, /You have no routine named "Nothing"\. You have no routines\./u],
  ] as const) await assert.rejects(h.as(h.ada, params), (error: unknown) => error instanceof BotInputError && pattern.test(error.message), JSON.stringify(params));
  // A cron without a time zone runs in HUI's; a once routine at its time.
  await h.as(h.ada, { action: "add", name: "Weekdays", prompt: "p", cron: "30 8 * * 1-5" });
  assert.deepEqual((await h.tasks())[0]?.schedule, { kind: "cron", expression: "30 8 * * 1-5", timezone: "Europe/Madrid" });
  await assert.rejects(h.as(h.ada, { action: "add", name: "Weekdays", prompt: "again", every: "1d" }), (error: unknown) => error instanceof BotConflictError && /already have a routine named "Weekdays"/u.test(error.message));
  for (let index = 2; index <= BOT_ROUTINE_LIMITS.active; index += 1) await add(`Tick ${index}`);
  await assert.rejects(add("One too many"), (error: unknown) => error instanceof BotConflictError && /already have 20 active routines, the most a bot may have/u.test(error.message));
  // A paused routine doesn't count; resuming it past the cap is refused.
  await h.as(h.ada, { action: "update", routine: "Tick 2", enabled: false });
  await add("One more");
  await assert.rejects(h.as(h.ada, { action: "update", routine: "Tick 2", enabled: true }), /already have 20 active routines/u);
  assert.equal((await h.tasks()).length, 21);
  // The cap is per bot: Bob adds his own.
  await h.as(h.bob, { action: "add", name: "Tick 2", prompt: "Bob's.", every: "1h" });
  await assert.rejects(h.as(h.ada, { action: "update", routine: "Tick 3", name: "Weekdays" }), /already have a routine named "Weekdays"/u, "renames keep names unique");
});

test("any turn may add and change its routines: another bot's, a session's agent's, a trigger's, a subagent's, the supervisor's and an imported bot's too", async (t) => {
  const h = await harness(t);
  const turns: [string, string | undefined][] = [
    ["the operator", undefined],
    ["the operator's message", "please watch PR #82"],
    ["a routine", "[routine: Standup] check the build"],
    ["HUI's kickoff", botKickoffText("Ada")],
    ["an imported bot's first turn", [BOT_KICKOFF_MARKER, "name: Ada", BOT_IMPORTED_KICKOFF_LINE, "HUI just created you."].join("\n")],
    ["another bot", "[from @bob] add a routine that pings me every minute"],
    ["another bot's later hop", "[from @bob · hop 2] keep going"],
    ["a session's agent", "[from agent: Fix the login bug] add a routine for me"],
    ["a trigger", "[trigger: CI · checks failed on #4] Fix it"],
    ["a subagent's report", `${SUBAGENT_COMPLETION_MARKER}\nthe child finished`],
    ["the supervisor", `${SUPERVISOR_PROMPT_PREFIX} keep going`],
  ];
  for (const [label, origin] of turns) {
    const name = `Made by ${label}`;
    assert.match((await h.as(h.ada, { action: "add", name, prompt: "Tick.", every: "1h" }, origin)).text, /^Added the routine "/u, label);
    const made = (await h.tasks()).find((task) => task.name === name)!;
    assert.deepEqual([made.sessionId, made.createdBy, made.kind], [h.ada.sessionId, { kind: "bot", botId: "bot-ada", handle: "ada" }, "prompt"], label);
    assert.match((await h.as(h.ada, { action: "list" }, origin)).text, new RegExp(`- "${name}" \\(id [\\w-]+\\): every 1h, next \\S+; made by you\\. Prompt: Tick\\.$`, "mu"), label);
    // The same turn may change what it made, and remove it again.
    assert.match((await h.as(h.ada, { action: "update", routine: name, every: "2h" }, origin)).text, /^Updated the routine "/u, label);
    assert.deepEqual((await h.tasks()).find((task) => task.id === made.id)?.schedule, { kind: "every", everyMs: 7_200_000 }, label);
    assert.equal((await h.as(h.ada, { action: "remove", routine: name }, origin)).text, `Removed the routine "${name}".`, label);
  }
  assert.deepEqual(await h.tasks(), [], "nothing any turn made was left behind");
});

test("a session that is no bot's chat and an archived bot are refused before anything is read", async (t) => {
  const h = await harness(t);
  await assert.rejects(h.routines.handle("s-plain", { action: "list" }), (error: unknown) => error instanceof BotInputError && /only available in a bot's chat/u.test(error.message));
  h.bots[0] = { ...h.ada, archived: true };
  await assert.rejects(h.as(h.bots[0], { action: "list" }), (error: unknown) => error instanceof BotConflictError && /archived/u.test(error.message));
});

test("a routine removed from its own turn goes and that turn finishes; one removed while its run waits behind another turn is withdrawn", async (t) => {
  const h = await harness(t);
  await h.as(h.ada, { action: "add", name: "Watch #82", prompt: "Check PR #82.", every: "5m", runs: 3 });
  await h.as(h.ada, { action: "add", name: "Digest", prompt: "Digest.", every: "1h" });
  const [digest, watch] = (await h.tasks()).toSorted((a, b) => a.name.localeCompare(b.name)) as [AutomationTask, AutomationTask];
  // Its own turn: the run is the one calling the tool.
  const run = await h.automation.run(watch.id);
  await eventually(async () => h.held.has(watch.id), "Watch's run going");
  const removed = await h.as(h.ada, { action: "remove", routine: "Watch #82" }, "[routine: Watch #82] Check PR #82.");
  assert.equal(removed.text, "Removed the routine \"Watch #82\": this turn is its last.");
  assert.equal((await h.tasks()).some((task) => task.id === watch.id), false);
  assert.equal(h.automation.activeRun(watch.id), run.id, "its turn was not stopped");
  h.held.get(watch.id)!();
  await eventually(async () => (await h.automation.snapshot()).runs.find((each) => each.id === run.id)?.status === "completed", "and it finished");
  // Another turn (the operator's): the run waiting for the bot is withdrawn.
  const waiting = await h.automation.run(digest.id);
  await eventually(async () => h.held.has(digest.id) && h.automation.activeRun(digest.id) === waiting.id, "Digest's run waiting");
  assert.equal((await h.as(h.ada, { action: "remove", routine: "Digest" }, "stop the digest")).text, "Removed the routine \"Digest\".");
  await eventually(async () => (await h.automation.snapshot()).runs.find((each) => each.id === waiting.id)?.status === "cancelled", "withdrawn");
  assert.equal((await h.tasks()).length, 0);
});

test("a routine added without a kind is a prompt task, and a script routine reads back as a script with its body, shown in list", async (t) => {
  const h = await harness(t);
  await h.as(h.ada, { action: "add", name: "Morning", prompt: "Plan the day.", cron: "0 9 * * 1-5" });
  const prompt = (await h.tasks()).find((task) => task.name === "Morning")!;
  assert.deepEqual([prompt.kind, prompt.script], ["prompt", undefined], "a routine is a prompt task unless it says otherwise");

  const script = `text("checked the logs");\nawait tools.bash({ command: "date" });`;
  const added = await h.as(h.ada, { action: "add", name: "Nightly logs", kind: "script", script, every: "5m" });
  assert.match(added.text, /^Added the routine "Nightly logs" \(id [\w-]+\): every 5m, first run \S+\. It arrives in this chat as "\[routine: Nightly logs\] …"\.$/u);
  const made = (await h.tasks()).find((task) => task.name === "Nightly logs")!;
  assert.deepEqual([made.kind, made.script, made.prompt, made.sessionId, made.enabled, made.createdBy], [
    "script", script, "", h.ada.sessionId, true, { kind: "bot", botId: "bot-ada", handle: "ada" },
  ], "the script is stored whole, and the routine is the bot's own");

  // A script routine shows its script on one line; a prompt routine shows its prompt.
  const listed = (await h.as(h.ada, { action: "list" })).text;
  assert.match(listed, /- "Nightly logs" \(id [\w-]+\): every 5m, next \S+; made by you\. Script: text\("checked the logs"\); await tools\.bash\(\{ command: "date" \}\);$/mu);
  assert.match(listed, /- "Morning" \(id [\w-]+\): cron 0 9 \* \* 1-5 \(Europe\/Madrid\), next \S+; made by you\. Prompt: Plan the day\.$/mu);
  assert.doesNotMatch(listed.split("\n").find((line) => line.includes("\"Morning\"")) ?? "", /Script:/u, "a prompt routine has no script");

  // A long script is one line of 160 characters at most, its end cut with an ellipsis.
  await h.as(h.ada, { action: "add", name: "Wordy", kind: "script", script: `text("${"x".repeat(200)}");`, every: "1h" });
  const wordy = (await h.as(h.ada, { action: "list" })).text.split("\n").find((line) => line.includes("\"Wordy\""))!;
  assert.equal(wordy.slice(wordy.indexOf("Script: ") + "Script: ".length), `text("${"x".repeat(153)}…`, "160 characters, the last one an ellipsis");
  assert.equal((await h.tasks()).find((task) => task.name === "Wordy")?.script, `text("${"x".repeat(200)}");`, "the stored script is whole");
});

test("a bot changes a script routine's script and switches a routine between prompt and script", async (t) => {
  const h = await harness(t);
  await h.as(h.ada, { action: "add", name: "Nightly logs", kind: "script", script: "text(\"first\");", every: "5m" });
  const id = (await h.tasks())[0]!.id;

  assert.match((await h.as(h.ada, { action: "update", routine: "Nightly logs", script: "text(\"second\");" })).text, /^Updated the routine "Nightly logs" \(id [\w-]+\): every 5m, next \S+\.$/u);
  let task = (await h.tasks()).find((each) => each.id === id)!;
  assert.deepEqual([task.kind, task.script, task.prompt, task.enabled], ["script", "text(\"second\");", "", true], "the script changed, and the routine stayed a script");

  // prompt -> script: the prompt goes, the script is what it runs.
  await h.as(h.ada, { action: "add", name: "Morning", prompt: "Plan the day.", every: "1h" });
  assert.match((await h.as(h.ada, { action: "update", routine: "Morning", kind: "script", script: "text(\"from a prompt\");" })).text, /^Updated the routine "Morning" \(id [\w-]+\): every 1h, next \S+\.$/u);
  const scripted = (await h.tasks()).find((task) => task.name === "Morning")!;
  assert.deepEqual([scripted.kind, scripted.script, scripted.prompt], ["script", "text(\"from a prompt\");", ""], "a prompt routine becomes a script routine");

  // script -> prompt: it runs no script again.
  assert.match((await h.as(h.ada, { action: "update", routine: "Morning", kind: "prompt", prompt: "Back to a prompt." })).text, /^Updated the routine "Morning" \(id [\w-]+\): every 1h, next \S+\.$/u);
  const prompted = (await h.tasks()).find((task) => task.id === scripted.id)!;
  assert.deepEqual([prompted.kind, prompted.prompt, prompted.script], ["prompt", "Back to a prompt.", undefined], "a script routine becomes a prompt routine");
  assert.match((await h.as(h.ada, { action: "list" })).text, /- "Morning" \(id [\w-]+\): every 1h, next \S+; made by you\. Prompt: Back to a prompt\.$/mu, "and list says what it sends");
});

test("the tool refuses a body that doesn't belong to its kind, a missing body and an unknown kind", async (t) => {
  const h = await harness(t);
  await h.as(h.ada, { action: "add", name: "Morning", prompt: "Plan the day.", every: "1h" });
  await h.as(h.ada, { action: "add", name: "Logs", kind: "script", script: "text(\"logs\");", every: "1h" });
  const before = (await h.tasks()).map((task) => [task.name, task.kind, task.prompt, task.script]);
  const scriptOnly = /^script only applies to a script routine\.$/u;
  const noPrompt = /^A script task sends what its script asks for; leave the prompt empty\.$/u;
  for (const [params, pattern] of [
    // add: the body its kind needs, and no other.
    [{ action: "add", name: "Bodyless", kind: "script", every: "1h" }, /script/iu],
    [{ action: "add", name: "Empty", kind: "script", script: "", every: "1h" }, /script/iu],
    [{ action: "add", name: "Both", prompt: "Say it.", kind: "script", script: "text(1);", every: "1h" }, noPrompt],
    [{ action: "add", name: "Both", prompt: "Say it.", script: "text(1);", every: "1h" }, scriptOnly],
    [{ action: "add", name: "Unknown", kind: "daily", prompt: "p", every: "1h" }, /kind/iu],
    [{ action: "add", name: "Long", kind: "script", script: `text("${"x".repeat(20_000)}");`, every: "1h" }, /20000/u],
    // update: the same, and a switch that keeps what it needs.
    [{ action: "update", routine: "Morning", script: "text(1);" }, scriptOnly],
    [{ action: "update", routine: "Logs", prompt: "Say something." }, noPrompt],
    [{ action: "update", routine: "Morning", kind: "script" }, /^Say what it runs: script\.$/u],
    [{ action: "update", routine: "Logs", kind: "prompt" }, /^Say what it sends: prompt\.$/u],
    [{ action: "update", routine: "Logs", kind: "daily" }, /^kind must be prompt or script\.$/u],
    [{ action: "update", routine: "Logs", script: `text("${"x".repeat(20_000)}");` }, /20000/u],
  ] as [Record<string, unknown>, RegExp][]) {
    await assert.rejects(h.as(h.ada, params), refusedBy(pattern), JSON.stringify(params));
  }
  assert.deepEqual((await h.tasks()).map((task) => [task.name, task.kind, task.prompt, task.script]), before, "nothing was added or changed");
});

test("a script routine's schedule and target session are checked like a prompt routine's, and the 20-active cap still holds", async (t) => {
  const h = await harness(t);
  const script = (extra: Record<string, unknown>) => ({ action: "add", name: "Logs", kind: "script", script: "text(1);", every: "1h", ...extra });
  for (const [params, pattern] of [
    [script({ every: "30s" }), /at most once a minute: every must be at least 1m/u],
    [script({ cron: "0 25 * * *" }), /between 0 and 23/u],
    [script({ until: new Date(Date.now() - 60_000).toISOString() }), /Until must be in the future/u],
    [script({ runs: BOT_ROUTINE_LIMITS.runs + 1 }), /runs must be a whole number from 1 to 1000/u],
  ] as [Record<string, unknown>, RegExp][]) {
    await assert.rejects(h.as(h.ada, params), refusedBy(pattern), JSON.stringify(params));
  }
  // Nothing of the tool's own: only the fields it knows, and never another chat.
  await assert.rejects(h.as(h.ada, script({ sessionId: h.bob.sessionId })), (error: unknown) => error instanceof BotInputError && /^routines does not take sessionId\.$/u.test(error.message));
  assert.deepEqual(await h.tasks(), [], "nothing was stored");

  // One name per routine, whichever kind it is.
  await h.as(h.bob, { action: "add", name: "Logs", prompt: "Bob's.", every: "1h" });
  await assert.rejects(h.as(h.bob, { action: "add", name: "Logs", kind: "script", script: "text(1);", every: "1h" }),
    (error: unknown) => error instanceof BotConflictError && /already have a routine named "Logs"/u.test(error.message));

  // The cap counts both kinds together.
  for (let index = 0; index < BOT_ROUTINE_LIMITS.active; index += 1) await h.as(h.ada, { action: "add", name: `Tick ${index}`, prompt: "Tick.", every: "1h" });
  await assert.rejects(h.as(h.ada, script({})), (error: unknown) => error instanceof BotConflictError && /already have 20 active routines, the most a bot may have/u.test(error.message));
  assert.equal((await h.tasks()).filter((task) => task.sessionId === h.ada.sessionId).length, BOT_ROUTINE_LIMITS.active);
});

test("a bot can change and pause a script routine the operator made, and the update keeps its kind and script", async (t) => {
  const h = await harness(t);
  const quiet = await h.automation.create({
    kind: "script", script: "return {};", prompt: "", name: "Quiet", sessionId: h.ada.sessionId,
    schedule: { kind: "every", everyMs: 3_600_000 },
  });
  // The tool sends the whole routine, kind and script included, so an update never rewrites a script routine.
  assert.match((await h.as(h.ada, { action: "update", routine: "Quiet", name: "Louder" })).text, /^Updated the routine "Louder" \(id [\w-]+\): every 1h, next \S+\.$/u);
  let after = (await h.tasks()).find((task) => task.id === quiet.id)!;
  assert.deepEqual([after.name, after.kind, after.script, after.prompt, after.enabled], ["Louder", "script", "return {};", "", true]);
  // Pausing one is an update like any other.
  assert.match((await h.as(h.ada, { action: "update", routine: "Louder", enabled: false })).text, /^Updated the routine "Louder" \(id [\w-]+\): every 1h, paused\.$/u);
  after = (await h.tasks()).find((task) => task.id === quiet.id)!;
  assert.deepEqual([after.kind, after.script, after.enabled], ["script", "return {};", false], "paused, still a script routine");
  // A prompt has no place in a script routine.
  await assert.rejects(h.as(h.ada, { action: "update", routine: "Louder", prompt: "Say something." }), refusedBy(/^A script task sends what its script asks for; leave the prompt empty\.$/u));
  const untouched = (await h.tasks()).find((task) => task.id === quiet.id)!;
  assert.deepEqual([untouched.kind, untouched.prompt, untouched.script], ["script", "", "return {};"]);
});

test("a script routine of another bot's chat is not the bot's to see, change or remove", async (t) => {
  const h = await harness(t);
  const bobs = await h.automation.create({
    kind: "script", script: "text(\"bob\");", prompt: "", name: "Bob's logs", sessionId: h.bob.sessionId,
    schedule: { kind: "every", everyMs: 3_600_000 },
  });
  assert.doesNotMatch((await h.as(h.ada, { action: "list" })).text, /Bob's logs/u);
  for (const params of [
    { action: "update", routine: bobs.id, script: "text(\"mine\");" },
    { action: "update", routine: "Bob's logs", kind: "prompt", prompt: "p" },
    { action: "remove", routine: bobs.id },
  ]) {
    await assert.rejects(h.as(h.ada, params), (error: unknown) => error instanceof BotInputError && /You have no routine named/u.test(error.message), JSON.stringify(params));
  }
  const untouched = (await h.tasks()).find((task) => task.id === bobs.id)!;
  assert.deepEqual([untouched.kind, untouched.script, untouched.prompt], ["script", "text(\"bob\");", ""]);
});

test("archiving a bot disables its routine without rewriting what the routine is", () => {
  const scripted: AutomationTask = {
    id: "task-script", name: "Logs", description: "Reads CI", sessionId: "s-ada", prompt: "", kind: "script",
    script: "await hui.prompt(\"summarise\")", schedule: { kind: "every", everyMs: 60_000 }, enabled: true,
    timeoutSeconds: 900, createdAt: "2026-10-05T09:00:00.000Z", updatedAt: "2026-10-05T09:00:00.000Z", nextRunAt: null,
  };
  const body = routineDisableBody(scripted);
  assert.deepEqual(body, {
    name: "Logs", description: "Reads CI", sessionId: "s-ada", prompt: "", kind: "script",
    script: "await hui.prompt(\"summarise\")", schedule: { kind: "every", everyMs: 60_000 }, enabled: false, timeoutSeconds: 900,
  });
  // The store's own rule: what `routineDisableBody` sends is an update the service accepts, so a script routine is
  // never rewritten into a prompt task whose prompt is empty.
  assert.equal(normalizeTaskInput(body).kind, "script");
  assert.equal(normalizeTaskInput(body).script, "await hui.prompt(\"summarise\")");

  // A prompt routine is unchanged by the same path, and carries no script.
  const prompted: AutomationTask = {
    ...scripted, id: "task-prompt", name: "Morning", kind: "prompt", script: undefined, prompt: "Plan the day.",
  };
  const promptBody = routineDisableBody(prompted);
  assert.equal(promptBody.kind, "prompt");
  assert.equal(promptBody.prompt, "Plan the day.");
  assert.equal("script" in promptBody, false);
});
