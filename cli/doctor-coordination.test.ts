/** What HUI's previous builds left behind — an ask whose session is gone or archived, a watch on a session that no
 * longer exists, the `Heartbeat` routine a chief's chat still holds — is reported, and cleared by --fix without
 * touching any answered ask, any group's rows, any other automation task or a watch on a live session. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";

// HUI's directories resolve at import time: never the operator's own.
const root = await mkdtemp(join(tmpdir(), "hui-doctor-coordination-"));
const config = join(root, "config", "hui");
const coordinationFile = join(config, "coordination.json");
const registryFile = join(config, "sessions.json");
const automationFile = join(config, "automation.json");
process.env["HOME"] = root;
process.env["XDG_CONFIG_HOME"] = join(root, "config");
afterAll(() => rm(root, { recursive: true, force: true }));
const { coordinationCheck } = await import("./doctor-coordination.ts");
const { formatDoctorReport, runDoctor } = await import("./doctor.ts");
const { LEGACY_HEARTBEAT_DESCRIPTION } = await import("../server/coordination/legacy.ts");

const doctor = () => runDoctor({ installation: { installationRoot: root, packageRoot: root }, checks: [coordinationCheck], gatewayStatus: async () => ({ status: "stopped" }), lock: (operation) => operation() });
const fix = () => runDoctor({ installation: { installationRoot: root, packageRoot: root }, checks: [coordinationCheck], fix: true, gatewayStatus: async () => ({ status: "stopped" }), lock: (operation) => operation() });

const TIME = "2026-06-01T10:00:00.000Z";
const session = (id: string, title: string, extra: Record<string, unknown> = {}) =>
  ({ id, title, group: "hui", cwd: root, tool: "durable", createdAt: TIME, updatedAt: TIME, ...extra });

const ask = (id: string, sessionId: string, extra: Record<string, unknown> = {}) => ({
  id, sessionId, sessionTitle: `Session ${sessionId}`, group: "hui", kind: "question", title: `Ask ${id}`,
  question: "Which one?", options: [], freeText: true, evidence: [], state: "open", createdAt: TIME, ...extra,
});

const task = (id: string, name: string, description: string) => ({ id, name, description, sessionId: "chief" });

async function write(options: { sessions?: unknown[]; asks?: unknown[]; tasks?: unknown[] } = {}): Promise<void> {
  await mkdir(config, { recursive: true });
  await writeFile(registryFile, JSON.stringify({ version: 2, sessions: options.sessions ?? [], groups: [] }));
  await writeFile(coordinationFile, JSON.stringify({ version: 1, revision: 4, groups: { hui: { revision: 2, rows: { kept: { sessionId: "kept" } }, revisions: [] } }, asks: options.asks ?? [] }));
  await writeFile(automationFile, JSON.stringify({ version: 1, tasks: options.tasks ?? [], runs: [] }));
}

const read = async () => JSON.parse(await readFile(coordinationFile, "utf8")) as { revision: number; groups: Record<string, unknown>; asks: Array<{ id: string; state: string }> };
const readTasks = async () => (JSON.parse(await readFile(automationFile, "utf8")) as { tasks: Array<{ id: string }>; runs: unknown[] });
const readWatches = async () => (JSON.parse(await readFile(registryFile, "utf8")) as { sessions: Array<{ id: string; watches?: string[] }> });

test("a gateway with no coordination file needs nothing, and the check writes none", async () => {
  const report = await doctor();
  assert.deepEqual(report, { ok: true, checks: [{
    id: "coordination", title: "Status board and supervisor", status: "ok",
    summary: "no dead ask, no legacy Heartbeat routine and no watch on a session that is gone", items: [], notes: [],
  }] });
  assert.equal(existsSync(coordinationFile), false);
});

test("a dead ask, a legacy routine and a watch on a gone session are reported, and reporting changes nothing", async () => {
  await write({
    sessions: [
      session("kept", "Kept working", { watches: ["kept", "gone"] }),
      session("archived", "Archived work", { archived: true }),
      session("chief", "Chief of Staff"),
    ],
    asks: [
      ask("live", "kept"),
      ask("deleted", "gone"),
      ask("archived", "archived"),
      ask("delivered", "gone", { state: "delivered" }),
    ],
    tasks: [task("routine-1", "Heartbeat", LEGACY_HEARTBEAT_DESCRIPTION), task("mine", "Nightly digest", "What the operator wrote.")],
  });
  const before = await readFile(coordinationFile, "utf8");
  const tasksBefore = await readFile(automationFile, "utf8");
  const report = await doctor();
  assert.equal(report.ok, false);
  assert.equal(report.checks[0]!.status, "issue");
  assert.equal(report.checks[0]!.summary, "2 asks no session can deliver, 1 legacy Heartbeat routine, 1 watch on a session that is gone");
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [
    ["ask:deleted", "issue"], ["ask:archived", "issue"], ["routine:routine-1", "issue"], ["watch:kept:gone", "issue"],
  ]);
  assert.equal(report.checks[0]!.items[0]!.detail, "session gone no longer exists");
  assert.equal(report.checks[0]!.items[1]!.detail, "session archived is archived");
  assert.match(formatDoctorReport(report), /^✗ Status board and supervisor: 2 asks no session can deliver, 1 legacy Heartbeat routine, 1 watch on a session that is gone$/mu);
  assert.match(formatDoctorReport(report), /^ {4}• Session gone — Ask deleted: session gone no longer exists$/mu);
  assert.equal(await readFile(coordinationFile, "utf8"), before, "reporting writes nothing");
  assert.equal(await readFile(automationFile, "utf8"), tasksBefore, "reporting writes no automation file");
});

test("--fix clears only what a previous build left, and leaves every other record as it was", async () => {
  const report = await fix();
  assert.equal(report.ok, true);
  assert.equal(report.checks[0]!.status, "fixed");
  assert.equal(report.checks[0]!.summary, "cleared what HUI's previous builds left behind: 2 asks no session can deliver, 1 legacy Heartbeat routine, 1 watch on a session that is gone");
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [
    ["ask:deleted", "fixed"], ["ask:archived", "fixed"], ["routine:routine-1", "fixed"], ["watch:kept:gone", "fixed"],
  ]);
  const after = await read();
  assert.deepEqual(after.asks.map((each) => [each.id, each.state]), [
    ["live", "open"], ["deleted", "expired"], ["archived", "expired"], ["delivered", "delivered"],
  ]);
  assert.equal(after.revision, 5, "the fix is one write, so a browser comparing revisions sees it");
  assert.deepEqual(after.groups, { hui: { revision: 2, rows: { kept: { sessionId: "kept" } }, revisions: [] } });
  assert.deepEqual((await readTasks()).tasks.map((each) => each.id), ["mine"], "the operator's own routine stays");
  assert.deepEqual((await readTasks()).runs, []);
  const watches = await readWatches();
  assert.deepEqual(watches.sessions.find((each) => each.id === "kept")?.watches, ["kept"], "a watch on a live session stays");
  assert.equal((await doctor()).checks[0]!.status, "ok");
});

test("a board and a routine list with nothing dead are healthy, and a routine the operator wrote is never HUI's", async () => {
  await write({
    sessions: [session("kept", "Kept working", { watches: ["kept"] }), session("chief", "Chief of Staff")],
    asks: [ask("live", "kept")],
    tasks: [task("mine", "Heartbeat", "The operator's own reminder."), task("other", "Digest", LEGACY_HEARTBEAT_DESCRIPTION)],
  });
  const report = await fix();
  assert.deepEqual(report.checks[0]!.items, []);
  assert.deepEqual((await readTasks()).tasks.map((each) => each.id), ["mine", "other"]);
});
