import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, test } from "vitest";

// HUI's directory, the Durable store and PI's agent directory resolve at import time, and PI finds skills in
// ~/.agents/skills: never the operator's own.
const root = await mkdtemp(join(tmpdir(), "hui-doctor-"));
const config = join(root, "config", "hui");
const store = join(root, "durable");
const agentDir = join(root, "agent");
const workspace = join(root, "workspace");
// The desktop app check reads the installer from the running package; an empty application directory under the
// temporary HOME gives it nothing to report.
const installation = { installationRoot: workspace, packageRoot: dirname(dirname(fileURLToPath(import.meta.url))) };
process.env["HOME"] = root;
process.env["XDG_CONFIG_HOME"] = join(root, "config");
process.env["HUI_DURABLE_DIR"] = store;
process.env["PI_CODING_AGENT_DIR"] = agentDir;
afterAll(() => rm(root, { recursive: true, force: true }));
await mkdir(agentDir, { recursive: true });
await mkdir(workspace, { recursive: true });
await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: { "hui-e2e": {
  baseUrl: "http://127.0.0.1:9", api: "anthropic-messages", apiKey: "fixture-key", models: [{
    id: "fixture", name: "fixture", reasoning: true, input: ["text"], contextWindow: 32000, maxTokens: 4096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }],
} } }));
await writeFile(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "hui-e2e", defaultModel: "fixture" }));
const { normalizeSettings } = await import("../server/hui-settings.ts");
const { formatDoctorReport, runDoctor } = await import("./doctor.ts");
const { readRegistry, writeRegistry } = await import("../server/sessions/sessions.ts");
const { DurableHost } = await import("../server/runtimes/durable-host.ts");
const { startDurable } = await import("../server/runtimes/durable.ts");

const TIME = "2026-10-01T10:00:00.000Z";
const registryFile = join(config, "sessions.json");
const files = { moves: join(root, "moves.jsonl"), interrupted: join(root, "interrupted.jsonl") };

function piSession(prompt: string): string {
  return [
    { type: "session", version: 3, id: prompt, timestamp: TIME, cwd: workspace },
    { type: "message", id: "u1", parentId: null, timestamp: TIME, message: { role: "user", content: [{ type: "text", text: prompt }], timestamp: 1 } },
    { type: "message", id: "a1", parentId: "u1", timestamp: TIME, message: {
      role: "assistant", content: [{ type: "text", text: "PI answer" }], api: "anthropic-messages", provider: "hui-e2e", model: "fixture",
      usage: { input: 3, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 4, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop", timestamp: 2,
    } },
  ].map((line) => JSON.stringify(line)).join("\n") + "\n";
}

const record = (id: string, title: string, extra: Record<string, unknown> = {}) =>
  ({ id, title, group: "", cwd: workspace, tool: "pi", createdAt: TIME, updatedAt: TIME, ...extra }) as never;

/** Fresh state: a PI session to move, one never started, one interrupted, one whose file is gone, a Durable one
 * and one on a remote worker, whose transcript lives there. */
async function setup(): Promise<void> {
  await rm(store, { recursive: true, force: true });
  await rm(join(config, "backups"), { recursive: true, force: true });
  await writeFile(files.moves, piSession("PI_MOVES hello"));
  await writeFile(files.interrupted, piSession("PI_INTERRUPTED"));
  await writeRegistry([
    record("moves-session", "Moves to Durable", { piSessionFile: files.moves, model: "hui-e2e/fixture", thinking: "high" }),
    record("fresh-session", "Never started"),
    record("interrupted-session", "Interrupted run", { piSessionFile: files.interrupted, runStartedAt: TIME, runPrompt: "keep going" }),
    record("missing-session", "Lost transcript", { piSessionFile: join(root, "gone.jsonl") }),
    record("durable-session", "Already on Durable", { tool: "durable" }),
    record("worker-session", "On a worker", { worker: "devbox", piSessionFile: "/home/dev/.pi/sessions/remote.jsonl" }),
  ]);
}

const piCheck = (report: Awaited<ReturnType<typeof runDoctor>>) => report.checks.find((check) => check.id === "pi-sessions")!;
const statuses = (report: Awaited<ReturnType<typeof runDoctor>>) => piCheck(report).items.map((item) => [item.id, item.status]);

function inspector() {
  const host = new DurableHost({
    dir: store, agentDir, readSettings: async () => normalizeSettings(undefined),
    invokeTool: async () => ({}), lookupCaller: async () => undefined, resume: false,
  });
  host.configureDurableBots(null);
  return host;
}

test("the report lists sessions still on PI, changes nothing, and --fix waits for the gateway to stop", async () => {
  await setup();
  const registry = await readFile(registryFile, "utf8");
  const report = await runDoctor({ installation });
  assert.deepEqual(report.checks.map((check) => check.id), ["pi-sessions", "triggers", "bots", "chiefs", "optchat", "staff", "datadog", "kanban", "appearance", "speech", "fallback-model", "autonomy-mode", "coordination", "connectors", "factory", "extensions", "desktop-app"]);
  assert.equal(report.checks.find((check) => check.id === "desktop-app")?.summary, "no HUI desktop app is installed");
  assert.equal(report.ok, false);
  assert.equal(piCheck(report).status, "issue");
  assert.deepEqual(statuses(report), [
    ["moves-session", "issue"], ["fresh-session", "issue"], ["interrupted-session", "blocked"], ["missing-session", "blocked"],
  ]);
  const text = formatDoctorReport(report);
  assert.match(text, /^✗ PI sessions: 4 sessions still run on PI's worker$/mu);
  assert.match(text, /! "Interrupted run" \(interrup\): it has an interrupted run/u);
  assert.match(text, /! "Lost transcript" \(missing-\): its PI transcript is missing/u);
  assert.match(text, /hui doctor --fix moves the 2 sessions marked • to Pi Durable while the gateway is stopped/u);
  await assert.rejects(runDoctor({ installation, fix: true, gatewayStatus: async () => ({ status: "running" }) }), /Stop the gateway before hui doctor --fix/u);
  assert.equal(await readFile(registryFile, "utf8"), registry, "neither the report nor a refused fix writes the registry");
  assert.equal(existsSync(store), false, "nor opens the Durable store");
});

test("--fix moves sessions to Durable, keeps PI's transcripts and backs up the registry", async () => {
  await setup();
  const registry = await readFile(registryFile, "utf8");
  const transcript = await readFile(files.moves, "utf8");
  const report = await runDoctor({ installation, fix: true });
  assert.equal(report.ok, false, "the blocked sessions remain");
  assert.deepEqual(statuses(report), [
    ["moves-session", "fixed"], ["fresh-session", "fixed"], ["interrupted-session", "blocked"], ["missing-session", "blocked"],
  ]);
  const check = piCheck(report);
  assert.equal(check.summary, "moved 2 sessions to Pi Durable; 2 sessions still run on PI");
  assert.equal(check.items[0]!.detail, "2 messages, continues on hui-e2e/fixture");
  assert.equal(check.items[1]!.detail, "never started; it starts on Pi Durable");
  const sessions = new Map((await readRegistry()).map((session) => [session.id, session]));
  const moved = sessions.get("moves-session")!;
  assert.equal(moved.tool, "durable");
  assert.match(moved.piSessionFile ?? "", /^durable:\d+$/u);
  assert.deepEqual([moved.model, moved.thinking], ["hui-e2e/fixture", "high"]);
  assert.equal(sessions.get("fresh-session")!.tool, "durable");
  assert.equal(sessions.get("fresh-session")!.piSessionFile, undefined);
  assert.equal(sessions.get("interrupted-session")!.tool, "pi");
  assert.equal(sessions.get("interrupted-session")!.runStartedAt, TIME, "an interrupted run stays for the gateway to recover");
  assert.equal(sessions.get("worker-session")!.tool, "pi", "a worker's session stays on PI there");
  assert.equal(await readFile(files.moves, "utf8"), transcript, "PI's transcript is unchanged");
  const backup = check.notes.find((note) => note.startsWith("Registry backup: "))!.slice("Registry backup: ".length);
  assert.equal(await readFile(backup, "utf8"), registry);

  const host = inspector();
  const session = await startDurable({ cwd: workspace, sessionFile: moved.piSessionFile }, host);
  assert.deepEqual(session.transcript().flatMap((entry) => entry.kind === "message" ? [`${entry.role}:${entry.text}`] : []), ["user:PI_MOVES hello", "assistant:PI answer"]);
  session.dispose();
  await host.close();

  // Only blocked sessions are left: nothing to change, so a running gateway is no obstacle.
  const rerun = await runDoctor({ installation, fix: true, gatewayStatus: async () => ({ status: "running" }) });
  assert.deepEqual(statuses(rerun), [["interrupted-session", "blocked"], ["missing-session", "blocked"]]);
});

test("a rerun after a fix that never reached the registry reuses the earlier copy", async () => {
  await setup();
  await runDoctor({ installation, fix: true });
  const reference = (await readRegistry()).find((session) => session.id === "moves-session")!.piSessionFile;
  // As if the gateway had been killed between Durable's commit and the registry write.
  await writeRegistry((await readRegistry()).map((session) =>
    session.id === "moves-session" ? { ...session, tool: "pi", piSessionFile: files.moves } : session));
  const report = await runDoctor({ installation, fix: true });
  assert.match(piCheck(report).items[0]!.detail ?? "", /copied by an earlier run/u);
  assert.equal((await readRegistry()).find((session) => session.id === "moves-session")!.piSessionFile, reference);
});

test("--fix refuses a store another gateway owns and changes nothing", async (t) => {
  await setup();
  const owner = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });
  t.onTestFinished(() => { owner.kill(); });
  await mkdir(store, { recursive: true });
  await writeFile(join(store, "harness.lock"), String(owner.pid));
  const registry = await readFile(registryFile, "utf8");
  await assert.rejects(runDoctor({ installation, fix: true }), new RegExp(`already open in another HUI gateway \\(pid ${owner.pid}\\)`, "u"));
  assert.equal(await readFile(registryFile, "utf8"), registry);
  assert.equal(existsSync(join(config, "backups")) ? (await readdir(join(config, "backups"))).length : 0, 0, "no backup without a change");
});

test("a chief that still works in its project folder is reported and --fix moves it into its own folder", async (t) => {
  await setup();
  const botsFile = join(config, "bots.json");
  const botsDir = join(config, "bots");
  t.onTestFinished(async () => {
    await rm(botsFile, { force: true });
    await rm(botsDir, { recursive: true, force: true });
  });
  const project = join(root, "payments-project");
  const own = join(botsDir, "payments");
  await mkdir(project, { recursive: true });
  await mkdir(own, { recursive: true });
  // A chief's chat as the old route made it: its conversation in the group's project directory.
  const host = inspector();
  const chat = await startDurable({ cwd: project, huiSessionId: "payments-chat" }, host);
  const reference = chat.sessionFile!;
  chat.dispose();
  await host.close();
  await writeRegistry([record("payments-chat", "Chief of Staff · Payments", { tool: "durable", piSessionFile: reference, cwd: project })]);
  await writeFile(botsFile, JSON.stringify({ version: 1, bots: [{
    id: "payments", handle: "payments", name: "Chief of Staff · Payments", title: "Chief of Staff", group: "Payments",
    cwd: project, sessionId: "payments-chat", createdAt: TIME, updatedAt: TIME,
  }] }));

  const report = await runDoctor({ installation });
  const chiefs = report.checks.find((check) => check.id === "chiefs")!;
  assert.equal(chiefs.status, "issue");
  assert.deepEqual(chiefs.items.map(({ id, status }) => [id, status]), [["payments", "issue"]]);
  const detail = chiefs.items[0]!.detail ?? "";
  assert.ok(detail.includes(project) && detail.includes(own), detail);

  const fixed = await runDoctor({ installation, fix: true });
  const result = fixed.checks.find((check) => check.id === "chiefs")!;
  assert.deepEqual(result.items.map(({ id, status }) => [id, status]), [["payments", "fixed"]]);
  assert.equal(result.status, "fixed");
  assert.equal((await readRegistry()).find((session) => session.id === "payments-chat")!.cwd, own);
  assert.equal(JSON.parse(await readFile(botsFile, "utf8")).bots[0].cwd, own);
});

test("a state with every session on Durable is healthy", async () => {
  await rm(store, { recursive: true, force: true });
  await writeRegistry([record("durable-session", "Already on Durable", { tool: "durable" })]);
  const report = await runDoctor({ installation, fix: true, gatewayStatus: async () => ({ status: "running" }) });
  assert.deepEqual(report, { ok: true, checks: [
    { id: "pi-sessions", title: "PI sessions", status: "ok", summary: "every session runs on Pi Durable", items: [], notes: [] },
    { id: "triggers", title: "Triggers", status: "ok", summary: "nothing left of GitHub, Sessions, Webhook or Slack triggers", items: [], notes: [] },
    { id: "bots", title: "Bot files", status: "ok", summary: "No bot keeps a memory section in SOUL.md, is a chief by title alone, or needs hui bot split", items: [], notes: ["A bot's split needs judgement: hui bot split <bot> sends it the three files, what belongs in each, and asks it to sort its own."] },
    { id: "chiefs", title: "Chief of Staff folders", status: "ok", summary: "No Chief of Staff bot exists", items: [], notes: [] },
    { id: "optchat", title: "OptChat documents", status: "ok", summary: "every OptChat document is the current one", items: [], notes: [] },
    { id: "staff", title: "Staff pack", status: "ok", summary: "No staff pack installed yet", items: [], notes: ["Start the gateway once: it seeds the Chief of Staff and installs the pack's skills."] },
    { id: "datadog", title: "Datadog", status: "ok", summary: "no Datadog org is configured", items: [], notes: [] },
    { id: "kanban", title: "Kanban", status: "ok", summary: "nothing left of the backlog or session stages", items: [], notes: [] },
    { id: "appearance", title: "Appearance", status: "ok", summary: "no appearance is stored on the gateway", items: [], notes: [] },
    { id: "speech", title: "Local speech", status: "ok", summary: "local speech configuration is current", items: [], notes: [] },
    { id: "fallback-model", title: "Fallback model", status: "ok", summary: "the fallback model is the primary", items: [], notes: [] },
    { id: "autonomy-mode", title: "Autonomy modes and removed plans", status: "ok", summary: "every stored Autonomy mode is current and no plan is left on the board", items: [], notes: [] },
    { id: "coordination", title: "Status board and supervisor", status: "ok", summary: "no dead ask, no legacy Heartbeat routine and no watch on a session that is gone", items: [], notes: [] },
    { id: "connectors", title: "MCP connectors", status: "ok", summary: "no connector needs the Atlassian update", items: [], notes: [] },
    { id: "factory", title: "Software Factory state", status: "ok", summary: "no unreadable ledger, no lane missing its checkout and no card for a closed or missing lane", items: [], notes: [] },
    { id: "extensions", title: "Gateway extensions", status: "ok", summary: "Every enabled extension can load", items: [], notes: [] },
    { id: "desktop-app", title: "HUI desktop app", status: "ok", summary: "no HUI desktop app is installed", items: [], notes: [] },
  ] });
  assert.equal(formatDoctorReport(report), "✓ PI sessions: every session runs on Pi Durable\n✓ Triggers: nothing left of GitHub, Sessions, Webhook or Slack triggers\n✓ Bot files: No bot keeps a memory section in SOUL.md, is a chief by title alone, or needs hui bot split\n  A bot's split needs judgement: hui bot split <bot> sends it the three files, what belongs in each, and asks it to sort its own.\n✓ Chief of Staff folders: No Chief of Staff bot exists\n✓ OptChat documents: every OptChat document is the current one\n✓ Staff pack: No staff pack installed yet\n  Start the gateway once: it seeds the Chief of Staff and installs the pack's skills.\n✓ Datadog: no Datadog org is configured\n✓ Kanban: nothing left of the backlog or session stages\n✓ Appearance: no appearance is stored on the gateway\n✓ Local speech: local speech configuration is current\n✓ Fallback model: the fallback model is the primary\n✓ Autonomy modes and removed plans: every stored Autonomy mode is current and no plan is left on the board\n✓ Status board and supervisor: no dead ask, no legacy Heartbeat routine and no watch on a session that is gone\n✓ MCP connectors: no connector needs the Atlassian update\n✓ Software Factory state: no unreadable ledger, no lane missing its checkout and no card for a closed or missing lane\n✓ Gateway extensions: Every enabled extension can load\n✓ HUI desktop app: no HUI desktop app is installed");
});
