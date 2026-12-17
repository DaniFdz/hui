/** The two removed Autonomy modes (`plan-first`, `full-auto`) and the plan cards the removed `submit_plan` tool raised:
 * reported, and written to what each mode means now by --fix, without touching anything else in HUI's files. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";

// HUI's directory resolves at import time: never the operator's own.
const root = await mkdtemp(join(tmpdir(), "hui-doctor-autonomy-"));
const config = join(root, "config", "hui");
process.env["HOME"] = root;
process.env["XDG_CONFIG_HOME"] = join(root, "config");
afterAll(() => rm(root, { recursive: true, force: true }));
const { autonomyCheck } = await import("./doctor-autonomy.ts");
const { runDoctor } = await import("./doctor.ts");

const settingsFile = join(config, "settings.json");
const registryFile = join(config, "sessions.json");
const boardFile = join(config, "coordination.json");

const doctor = () => runDoctor({ installation: { installationRoot: root, packageRoot: root }, checks: [autonomyCheck], gatewayStatus: async () => ({ status: "stopped" }), lock: (operation) => operation() });
const fix = () => runDoctor({ installation: { installationRoot: root, packageRoot: root }, checks: [autonomyCheck], fix: true, gatewayStatus: async () => ({ status: "stopped" }), lock: (operation) => operation() });

const write = async (file: string, value: unknown) => {
  await mkdir(config, { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`);
};
const read = async (file: string) => JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;

const STORED_SETTINGS = {
  profileName: "Dani",
  sessions: { supervisorMode: "auto", autonomousDefault: "full-auto" },
  models: { primary: "openai/gpt", utility: "openai/tiny" },
};
const STORED_REGISTRY = {
  version: 2,
  sessions: [
    { id: "s1", title: "Old plan-first", cwd: "/repo", tool: "durable", autonomous: true, autonomousMode: "plan-first" },
    { id: "s2", title: "Old full-auto", cwd: "/repo", tool: "durable", autonomous: true, autonomousMode: "full-auto" },
    { id: "s3", title: "Kept off", cwd: "/repo", tool: "durable" },
  ],
  groups: [
    { label: "Alpha", autonomousMode: "plan-first" },
    { label: "Beta", autonomousMode: "autonomous" },
  ],
};
const STORED_BOARD = {
  version: 1,
  revision: 7,
  groups: {
    Alpha: {
      revision: 1,
      revisions: [],
      rows: {
        s1: { sessionId: "s1", title: "Old plan-first", group: "Alpha", state: "planning", planSummary: "Rewrite the parser", planDigest: "digest-1", dependsOn: [], files: [], contractRev: 1, appliedRev: 0, supervisorAttempts: 0, supervisorBudget: 0, autoAnsweredCount: 0, driver: "operator", updatedAt: "2026-12-01T00:00:00.000Z" },
        s2: { sessionId: "s2", title: "Old full-auto", group: "Alpha", state: "executing", branch: "feat/retry", dependsOn: [], files: [], contractRev: 1, appliedRev: 0, supervisorAttempts: 0, supervisorBudget: 0, autoAnsweredCount: 0, driver: "supervisor", updatedAt: "2026-12-01T00:00:00.000Z" },
      },
    },
  },
  asks: [
    { id: "plan-1", sessionId: "s1", sessionTitle: "Old plan-first", group: "Alpha", kind: "plan", title: "Ship the parser", question: "Approve?", planMarkdown: "# Plan", planDigest: "digest-1", options: [], freeText: true, evidence: [], state: "open", createdAt: "2026-12-01T00:00:00.000Z" },
    { id: "question-1", sessionId: "s2", sessionTitle: "Old full-auto", group: "Alpha", kind: "question", title: "Which branch?", question: "Which branch?", options: [], freeText: true, evidence: [], state: "open", createdAt: "2026-12-01T00:00:00.000Z" },
  ],
};

test("a gateway that never stored a removed mode or a plan needs nothing, and the check creates no file", async () => {
  const report = await doctor();
  assert.equal(report.ok, true);
  assert.deepEqual(report.checks[0]!.items, []);
  assert.equal(report.checks[0]!.summary, "every stored Autonomy mode is current and no plan is left on the board");
  assert.equal(existsSync(config), false);
});

test("the removed modes and the plan cards are reported, and the report writes nothing", async () => {
  await write(settingsFile, STORED_SETTINGS);
  await write(registryFile, STORED_REGISTRY);
  await write(boardFile, STORED_BOARD);
  const report = await doctor();
  assert.equal(report.ok, false);
  assert.equal(report.checks[0]!.status, "issue");
  assert.equal(report.checks[0]!.summary, "stores a removed Autonomy mode or plan: a stored autonomy default, 2 sessions, 1 group, 1 plan card, 1 board row");
  assert.deepEqual(report.checks[0]!.items.map((item) => item.id), [
    "settings.sessions.autonomousDefault", "session:s1", "session:s2", "group:Alpha", "ask:plan-1", "row:s1",
  ]);
  const details = report.checks[0]!.items.map((item) => item.detail);
  assert.match(details[0]!, /"full-auto" is no longer a mode: it means "autonomous"/u);
  assert.match(details[1]!, /"plan-first" is no longer a mode: it means "off"/u);
  assert.match(details[4]!, /a plan card the removed submit_plan tool raised \(open\)/u);
  assert.deepEqual(await read(settingsFile), STORED_SETTINGS, "reporting changes nothing");
  assert.deepEqual(await read(registryFile), STORED_REGISTRY, "reporting changes nothing");
  assert.deepEqual(await read(boardFile), STORED_BOARD, "reporting changes nothing");
});

test("--fix writes the mode each stored value means now, drops the plan asks and the plan fields, and leaves the rest alone", async () => {
  const report = await fix();
  assert.equal(report.ok, true);
  assert.equal(report.checks[0]!.status, "fixed");
  assert.equal(report.checks[0]!.summary, "wrote the mode each stored value means now and dropped the removed plans");
  assert.deepEqual(report.checks[0]!.items.map((item) => item.status), ["fixed", "fixed", "fixed", "fixed", "fixed", "fixed"]);

  assert.deepEqual(await read(settingsFile), { ...STORED_SETTINGS, sessions: { supervisorMode: "auto", autonomousDefault: "autonomous" } });

  const registry = await read(registryFile);
  const sessions = registry["sessions"] as Array<Record<string, unknown>>;
  const byId = new Map(sessions.map((session) => [session["id"], session]));
  assert.deepEqual([byId.get("s1")!["autonomous"], byId.get("s1")!["autonomousMode"]], [undefined, undefined], "plan-first reads as off");
  assert.deepEqual([byId.get("s2")!["autonomous"], byId.get("s2")!["autonomousMode"]], [true, "autonomous"], "full-auto is autonomous");
  assert.equal(byId.get("s3")!["autonomousMode"], undefined, "a session that was off stays off");
  const groups = registry["groups"] as Array<Record<string, unknown>>;
  assert.deepEqual(groups.map((group) => [group["label"], group["autonomousMode"]]), [["Alpha", "off"], ["Beta", "autonomous"]]);

  const board = await read(boardFile);
  assert.deepEqual((board["asks"] as Array<{ id: string }>).map((ask) => ask.id), ["question-1"], "the plan card is gone, the question stays");
  const rows = ((board["groups"] as Record<string, { rows: Record<string, Record<string, unknown>> }>)["Alpha"]!).rows;
  assert.equal(rows["s1"]!["planSummary"], undefined);
  assert.equal(rows["s1"]!["planDigest"], undefined);
  assert.equal(rows["s2"]!["branch"], "feat/retry", "what the board knows about the other session stays");
  assert.equal((await doctor()).ok, true, "a second run finds nothing left to change");
});

test("a file that does not parse is reported and left alone rather than rewritten from a guess", async () => {
  await write(settingsFile, STORED_SETTINGS);
  await writeFile(boardFile, "{ not json");
  const report = await fix();
  assert.equal(report.ok, false);
  assert.match(report.checks[0]!.summary, /can't be read/u);
  assert.deepEqual(await read(settingsFile), STORED_SETTINGS, "nothing is written while a file cannot be read");
  assert.equal(await readFile(boardFile, "utf8"), "{ not json");
});
