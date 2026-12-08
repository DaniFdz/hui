/** Asks on the status board whose session is gone or archived: reported, and expired by --fix, without touching any
 * answered ask or any group's rows. */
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
process.env["HOME"] = root;
process.env["XDG_CONFIG_HOME"] = join(root, "config");
afterAll(() => rm(root, { recursive: true, force: true }));
const { coordinationCheck } = await import("./doctor-coordination.ts");
const { formatDoctorReport, runDoctor } = await import("./doctor.ts");

const doctor = () => runDoctor({ installation: { installationRoot: root, packageRoot: root }, checks: [coordinationCheck], gatewayStatus: async () => ({ status: "stopped" }), lock: (operation) => operation() });
const fix = () => runDoctor({ installation: { installationRoot: root, packageRoot: root }, checks: [coordinationCheck], fix: true, gatewayStatus: async () => ({ status: "stopped" }), lock: (operation) => operation() });

const TIME = "2026-06-01T10:00:00.000Z";
const session = (id: string, title: string, extra: Record<string, unknown> = {}) =>
  ({ id, title, group: "hui", cwd: root, tool: "durable", createdAt: TIME, updatedAt: TIME, ...extra });

const ask = (id: string, sessionId: string, extra: Record<string, unknown> = {}) => ({
  id, sessionId, sessionTitle: `Session ${sessionId}`, group: "hui", kind: "question", title: `Ask ${id}`,
  question: "Which one?", options: [], freeText: true, evidence: [], state: "open", createdAt: TIME, ...extra,
});

async function write(options: { sessions?: unknown[]; asks?: unknown[] } = {}): Promise<void> {
  await mkdir(config, { recursive: true });
  await writeFile(registryFile, JSON.stringify({ version: 2, sessions: options.sessions ?? [], groups: [] }));
  await writeFile(coordinationFile, JSON.stringify({ version: 1, revision: 4, groups: { hui: { revision: 2, rows: { kept: { sessionId: "kept" } }, revisions: [] } }, asks: options.asks ?? [] }));
}

const read = async () => JSON.parse(await readFile(coordinationFile, "utf8")) as { revision: number; groups: Record<string, unknown>; asks: Array<{ id: string; state: string }> };

test("a gateway with no coordination file needs nothing, and the check writes none", async () => {
  const report = await doctor();
  assert.deepEqual(report, { ok: true, checks: [{
    id: "coordination-asks", title: "Status board", status: "ok",
    summary: "every open ask still has a session to deliver it to", items: [], notes: [],
  }] });
  assert.equal(existsSync(coordinationFile), false);
});

test("an ask whose session is gone or archived is reported, and reporting changes nothing", async () => {
  await write({
    sessions: [session("kept", "Kept working"), session("archived", "Archived work", { archived: true })],
    asks: [
      ask("live", "kept"),
      ask("deleted", "gone"),
      ask("archived", "archived"),
      ask("delivered", "gone", { state: "delivered" }),
    ],
  });
  const before = await readFile(coordinationFile, "utf8");
  const report = await doctor();
  assert.equal(report.ok, false);
  assert.equal(report.checks[0]!.status, "issue");
  assert.equal(report.checks[0]!.summary, "2 asks can never be delivered: their sessions are gone or archived");
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [["deleted", "issue"], ["archived", "issue"]]);
  assert.deepEqual(report.checks[0]!.items.map((item) => item.detail), ["session gone no longer exists", "session archived is archived"]);
  assert.match(formatDoctorReport(report), /^✗ Status board: 2 asks can never be delivered: their sessions are gone or archived$/mu);
  assert.match(formatDoctorReport(report), /^ {4}• Session gone — Ask deleted: session gone no longer exists$/mu);
  assert.equal(await readFile(coordinationFile, "utf8"), before, "reporting writes nothing");
});

test("--fix expires only those asks and leaves every other record as it was", async () => {
  const report = await fix();
  assert.equal(report.ok, true);
  assert.equal(report.checks[0]!.status, "fixed");
  assert.equal(report.checks[0]!.summary, "expired 2 asks no session can deliver");
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [["deleted", "fixed"], ["archived", "fixed"]]);
  const after = await read();
  assert.deepEqual(after.asks.map((each) => [each.id, each.state]), [
    ["live", "open"], ["deleted", "expired"], ["archived", "expired"], ["delivered", "delivered"],
  ]);
  assert.equal(after.revision, 5, "the fix is one write, so a browser comparing revisions sees it");
  assert.deepEqual(after.groups, { hui: { revision: 2, rows: { kept: { sessionId: "kept" } }, revisions: [] } });
  assert.equal((await doctor()).checks[0]!.status, "ok");
});

test("a board where every ask still has a session is healthy", async () => {
  await write({ sessions: [session("kept", "Kept working")], asks: [ask("live", "kept")] });
  assert.deepEqual((await fix()).checks[0]!.items, []);
});
