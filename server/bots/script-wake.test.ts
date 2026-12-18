/**
 * A bot that wakes itself: its triggers tool writes a trigger's URL into `trigger-hooks.json` in its own folder, and a
 * script routine its routines tool added reads that file and reports to the URL with `tools.bash`. Running the routine
 * wakes the trigger, and the trigger delivers `[trigger: …]` into the bot's chat — never a prompt of the script's own.
 *
 * The script runs in the gateway's real codemode sandbox over the real `AutomationService`, and the URL it reports to
 * is a real HTTP route served in this process, which hands the body to `BotTriggerService.hook` as the gateway's
 * `POST /__hui/hooks/<token>` does.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import type { BotRecord } from "../bots-format.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import type { LiveSessions } from "../sessions/live-sessions.ts";
import { waitFor } from "../test-support/wait-for.ts";
import { AutomationService, executeAutomationTask } from "../automation.ts";
import { BotRoutines } from "./routines.ts";
import { localTriggerHookFiles, TRIGGER_HOOKS_FILE } from "./trigger-hooks.ts";
import { triggerStore } from "./triggers-store.ts";
import { BotTriggerService } from "./triggers.ts";

/** The session table `readRegistry` answers from: the bot's own chat, and never the operator's registry. */
const registry = vi.hoisted(() => ({ sessions: [] as SessionRecord[] }));
vi.mock("../sessions/sessions.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sessions/sessions.ts")>()),
  readRegistry: async () => registry.sessions,
}));

/** `curl` is what a script is expected to report with; a machine without it posts with the node that runs the gateway. */
const HAS_CURL = spawnSync("/bin/sh", ["-c", "command -v curl"], { stdio: "ignore" }).status === 0;

/** The report the script posts, as its trigger's URL receives it. */
const REPORT = JSON.stringify({ events: [{ id: "nightly-1", summary: "the nightly check ran" }] });

/** One literal for `/bin/sh`. */
const shellQuote = (value: string) => `'${value.replace(/'/gu, "'\\''")}'`;

/**
 * The command a routine runs to read its trigger's URL from `trigger-hooks.json` (the file in its folder) and POST
 * the report to it. A live listener reports with curl; a machine without one posts with the node that runs the
 * gateway. The URL is read from the file by the command itself, never built into the command string.
 */
function postCommand(hookFile: string): string {
  const reader = `JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).triggers[0].url`;
  return HAS_CURL
    ? `curl -sS -X POST -H 'content-type: application/json' --data ${shellQuote(REPORT)} "$(${shellQuote(process.execPath)} -p '${reader}' ${shellQuote(hookFile)})"`
    : `${shellQuote(process.execPath)} -e 'fetch(${reader}, { method: "POST", headers: { "content-type": "application/json" }, body: process.argv[2] }).then((r) => r.text()).then((t) => console.log(t))' ${shellQuote(hookFile)} ${shellQuote(REPORT)}`;
}

test("a script routine wakes its own trigger: it reads trigger-hooks.json from the bot's folder and reports to the URL in it", { timeout: 60_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-bot-self-wake-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
  const botsDir = join(dir, "bots");
  const hookFiles = localTriggerHookFiles(botsDir);
  const ada: BotRecord = {
    id: "bot-ada", handle: "ada", name: "Ada", cwd: dir, sessionId: "chat-ada",
    createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z",
  };
  registry.sessions = [{ id: ada.sessionId, title: "Ada", group: "Bots", cwd: dir, tool: "pi" } as SessionRecord];

  const delivered: { botId: string; text: string }[] = [];
  /** The prompts a script's own `hui.prompt` delivers: this one sends none, the trigger is what wakes the chat. */
  const prompts: string[] = [];
  const liveSessions = {
    status: () => "idle",
    ensure: () => true,
    transcript: () => [],
    prompt: async (_id: string, text: string) => { prompts.push(text); },
    abort: async () => undefined,
  } as unknown as LiveSessions;
  const readSettings = async () => ({ codemode: { enabled: true } });
  const automation = new AutomationService(
    join(dir, "automation.json"),
    (task, signal, context) => executeAutomationTask(task, signal, context, {
      liveSessions,
      readSettings,
      bots: { botForSession: async () => undefined, runRoutine: async () => ({}), resumeRoutine: async () => ({}) },
    }),
  );
  t.onTestFinished(() => automation.dispose());

  // The gateway's base URL, known once the route below is listening: the trigger's tool asks for it when it writes.
  let origin = "";
  const triggers = new BotTriggerService({
    store: triggerStore(join(dir, "bot-triggers.json")),
    bots: {
      list: async () => [ada],
      deliver: async (botId, text) => { delivered.push({ botId, text }); return { status: "sent" }; },
    },
    schedule: () => () => undefined,
    resyncMs: 3_600_000,
    hookFiles,
    hookBase: async () => origin || undefined,
  });
  /** `POST /__hui/hooks/<token>`: the route `triggers-gateway.ts` hands to `service.hook`, in this process. */
  const server = createServer((request, response) => {
    const token = /^\/__hui\/hooks\/([A-Za-z0-9_-]{20,128})$/u.exec(request.url ?? "")?.[1];
    if (!token || request.method !== "POST") {
      response.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "No trigger has this URL." }));
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => { chunks.push(chunk); });
    request.on("end", () => {
      void triggers.hook(token, async () => JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown)
        .then(({ status, body }) => { response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body)); })
        .catch((error: unknown) => { response.writeHead(500).end(JSON.stringify({ error: String(error) })); });
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", () => resolve()); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  origin = `http://127.0.0.1:${address.port}`;
  await triggers.start();
  t.onTestFinished(async () => {
    await triggers.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => { server.close(() => resolve()); });
  });

  // 1. The bot adds a trigger with its own tool: the URL goes into its folder's trigger-hooks.json, not into the text.
  const triggerAdded = await triggers.tool("chat-ada", { action: "add", name: "Self wake", prompt: "Look at what came in.", cooldownSeconds: 0 });
  const hookFile = join(botsDir, ada.id, TRIGGER_HOOKS_FILE);
  assert.ok(triggerAdded.text.includes(hookFile), `the tool's text names the file it wrote: ${triggerAdded.text}`);
  assert.doesNotMatch(triggerAdded.text, /__hui\/hooks\//u, "and carries no URL and no token");
  const entries = await hookFiles.read(ada.id);
  assert.equal(entries.length, 1);
  assert.ok(entries[0]!.url.startsWith(`${origin}/__hui/hooks/`), `the entry holds the gateway's own URL: ${entries[0]!.url}`);

  // 2. The bot adds a script routine with its own tool, whose script reads that file and reports to the URL in it.
  const routines = new BotRoutines({
    botForSession: async (sessionId) => (sessionId === ada.sessionId ? ada : undefined),
    readSessions: async () => [],
    automation,
    timezone: () => "UTC",
  });
  const script = [
    `const read = await tools.bash({ command: "cat ${shellQuote(hookFile)}" });`,
    `const parsed = JSON.parse(read.stdout);`,
    `if (!parsed.triggers[0]?.url) throw new Error("no hook URL in the file");`,
    `const sent = await tools.bash({ command: ${JSON.stringify(postCommand(hookFile))} });`,
    `text("reported: exit " + sent.exitCode + " " + sent.stdout.trim());`,
  ].join("\n");
  const routineAdded = await routines.handle(ada.sessionId, { action: "add", name: "Wake my trigger", kind: "script", script, every: "1h" });
  assert.match(routineAdded.text, /^Added the routine "Wake my trigger" \(id [\w-]+\): every 1h, first run \S+\./u);
  const task = (await automation.snapshot()).tasks.find((each) => each.name === "Wake my trigger")!;
  assert.deepEqual([task.kind, task.sessionId, task.script], ["script", ada.sessionId, script], "a script routine aimed at the bot's own chat");

  // 3. Running it reports to the URL the file holds, and that wakes the trigger in the bot's chat.
  await automation.run(task.id);
  await waitFor("the script routine's run to finish", async () => {
    const { runs, scheduler } = await automation.snapshot();
    return runs[0]?.status === "completed" && scheduler.activeRuns === 0;
  }, { timeoutMs: 30_000, state: async () => (await automation.snapshot()).runs[0] });
  const delivery = await waitFor("the trigger's delivery", () => delivered[0], { timeoutMs: 20_000 });
  assert.equal(delivery.botId, ada.id, "into the bot's own chat");
  assert.match(delivery.text, /^\[trigger: Self wake · the nightly check ran\] Look at what came in\.\n/u);
  const run = (await automation.snapshot()).runs[0]!;
  assert.match(run.output ?? "", /"status":"fired"/u, "the report was answered by the trigger's own route");
  assert.deepEqual(prompts, [], "the script sent no prompt of its own: the trigger is what woke the chat");
  assert.deepEqual(await hookFiles.read(ada.id), entries, "the run read the bot's hooks file and left it as it was");
});
