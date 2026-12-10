import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";

// HUI's directory resolves at import time: never the operator's own.
const root = await mkdtemp(join(tmpdir(), "hui-doctor-kanban-"));
const config = join(root, "config", "hui");
process.env["HOME"] = root;
process.env["XDG_CONFIG_HOME"] = join(root, "config");
afterAll(() => rm(root, { recursive: true, force: true }));
const { formatDoctorReport, runDoctor } = await import("./doctor.ts");
const { kanbanCheck } = await import("./doctor-kanban.ts");

const TIME = "2026-10-01T10:00:00.000Z";
const registryFile = join(config, "sessions.json");
const backlogFile = join(config, "backlog.json");
const doctor = (fix = false) => runDoctor({ installation: { installationRoot: root, packageRoot: root }, fix, checks: [kanbanCheck], gatewayStatus: async () => ({ status: "stopped" }), lock: (operation) => operation() });
const labels = (report: Awaited<ReturnType<typeof doctor>>) => report.checks[0]!.items.map(({ label, status }) => [label, status]);
const record = (id: string, title: string, extra: Record<string, unknown> = {}) =>
  ({ id, title, group: "", cwd: root, tool: "durable", createdAt: TIME, updatedAt: TIME, ...extra });

test("nothing to report reads only, and creates no file", async () => {
  assert.deepEqual(await doctor(true), { ok: true, checks: [
    { id: "kanban", title: "Kanban", status: "ok", summary: "nothing left of the backlog or session stages", items: [], notes: [] },
  ] });
  assert.equal(existsSync(config), false);
});

test("a backlog file and staged sessions are reported, then deleted and rewritten with every other field kept", async () => {
  await mkdir(config, { recursive: true });
  await writeFile(backlogFile, JSON.stringify({
    version: 1,
    tasks: [
      { id: "t1", title: "Picker parity", problem: "It differs.", fix: "", group: "", createdAt: TIME },
      { id: "t2", title: "Retry-safe checkout", problem: "It retries twice.", fix: "One retry.", cwd: root, group: "web", createdAt: TIME },
    ],
    jira: { "CI-1": { group: "web" } },
  }));
  const document = {
    version: 2,
    sessions: [
      record("one", "Retry-safe checkout", { group: "backend", stage: "testing", stageSource: "operator", pinned: true }),
      record("two", "Picker parity", { group: "web", tool: "pi", stagePullRequests: ["https://github.com/o/r/pull/1"] }),
      record("three", "Ordinary session"),
    ],
    groups: [{ label: "web" }],
    kept: "a field HUI does not read",
  };
  await writeFile(registryFile, JSON.stringify(document, null, 2));
  const before = await readFile(registryFile, "utf8");

  const report = await doctor();
  assert.equal(report.ok, false);
  assert.deepEqual(labels(report), [
    ["backlog.json", "issue"],
    ["2 sessions still carry a development stage", "issue"],
  ]);
  assert.deepEqual(report.checks[0]!.items.map(({ detail }) => detail), ["2 local tasks", "\"Retry-safe checkout\", \"Picker parity\""]);
  const text = formatDoctorReport(report);
  assert.match(text, /^✗ Kanban: the backlog file and stage fields in 2 session records left by the Kanban board HUI no longer has$/mu);
  assert.match(text, /• backlog\.json: 2 local tasks/u);
  assert.match(text, /• 2 sessions still carry a development stage: "Retry-safe checkout", "Picker parity"/u);
  assert.match(report.checks[0]!.notes.join("\n"), /local tasks and the Jira grouping its board kept go with its file, with no copy kept/u);
  assert.match(report.checks[0]!.notes.join("\n"), /Jira is untouched[\s\S]*only the grouping the board kept for them does not/u);
  assert.equal(await readFile(registryFile, "utf8"), before, "a report changes nothing");
  assert.equal(existsSync(backlogFile), true);

  const fixed = await doctor(true);
  assert.deepEqual([fixed.ok, fixed.checks[0]!.status, fixed.checks[0]!.summary], [true, "fixed", "deleted the backlog file and stage fields in 2 session records"]);
  assert.deepEqual(labels(fixed), [["backlog.json", "fixed"], ["2 sessions still carry a development stage", "fixed"]]);
  assert.equal(existsSync(backlogFile), false, "the backlog file is deleted, with no copy kept");
  const rewritten = JSON.parse(await readFile(registryFile, "utf8"));
  assert.deepEqual(rewritten, {
    version: 2,
    sessions: [
      record("one", "Retry-safe checkout", { group: "backend", pinned: true }),
      record("two", "Picker parity", { group: "web", tool: "pi" }),
      record("three", "Ordinary session"),
    ],
    groups: [{ label: "web" }],
    kept: "a field HUI does not read",
  });
  assert.equal((await doctor()).checks[0]!.status, "ok", "nothing is left to change");
});

test("an unreadable backlog file is reported blocked and left for the operator; an unreadable sessions.json is reported and left as it was", async () => {
  await mkdir(config, { recursive: true });
  await writeFile(registryFile, "{not json");
  await writeFile(backlogFile, "{not json");
  const broken = await readFile(registryFile, "utf8");
  const unreadable = await readFile(backlogFile, "utf8");
  const report = await doctor();
  assert.deepEqual(labels(report), [["backlog.json", "blocked"], ["sessions.json", "blocked"]]);
  assert.match(report.checks[0]!.items[0]!.detail ?? "", /^it cannot be read: /u);
  assert.match(report.checks[0]!.items[1]!.detail ?? "", /is not valid JSON/u);
  assert.equal(report.checks[0]!.summary, "backlog.json can't be read, so it is left in place; sessions.json can't be read");
  assert.match(report.checks[0]!.notes.join("\n"), /An unreadable backlog\.json is left for you to inspect and remove by hand\./u);

  const fixed = await doctor(true);
  assert.deepEqual([fixed.ok, fixed.checks[0]!.status], [false, "issue"], "a file this check cannot read stays an issue");
  assert.deepEqual(labels(fixed), [["backlog.json", "blocked"], ["sessions.json", "blocked"]]);
  assert.equal(fixed.checks[0]!.summary, "backlog.json can't be read, so it is left in place; sessions.json can't be read");
  assert.equal(await readFile(backlogFile, "utf8"), unreadable, "a file it cannot read may hold the operator's own notes: untouched");
  assert.equal(await readFile(registryFile, "utf8"), broken, "left as it was, never overwritten");

  // A registry with no sessions list is unreadable the same way.
  await writeFile(registryFile, JSON.stringify({ version: 2 }));
  assert.deepEqual(labels(await doctor()), [["backlog.json", "blocked"], ["sessions.json", "blocked"]]);
  assert.equal((await doctor()).checks[0]!.items[1]!.detail, "it holds no sessions list");
});

test("a --fix that rewrites sessions.json still leaves an unreadable backlog file byte-identical", async () => {
  await rm(registryFile, { force: true });
  await mkdir(config, { recursive: true });
  const unreadable = "{not json";
  await writeFile(backlogFile, unreadable);
  await writeFile(registryFile, JSON.stringify({ version: 2, sessions: [record("one", "Retry-safe checkout", { stage: "testing" })] }));

  const fixed = await doctor(true);
  assert.deepEqual(labels(fixed), [["backlog.json", "blocked"], ["1 session still carries a development stage", "fixed"]]);
  assert.equal(fixed.checks[0]!.summary, "deleted stage fields in 1 session record; backlog.json can't be read, so it is left in place");
  assert.equal(await readFile(backlogFile, "utf8"), unreadable, "a file it cannot read may hold the operator's own tasks and notes");
  assert.match(fixed.checks[0]!.notes.join("\n"), /left for you to inspect and remove by hand/u);
  assert.deepEqual(JSON.parse(await readFile(registryFile, "utf8")), { version: 2, sessions: [record("one", "Retry-safe checkout")] });
});

test("a backlog file that parses is deleted, with the Jira grouping it kept", async () => {
  await rm(registryFile, { force: true });
  await mkdir(config, { recursive: true });
  await writeFile(backlogFile, JSON.stringify({ version: 1, tasks: [{ id: "t1", title: "Picker parity", problem: "It differs.", fix: "", group: "", createdAt: TIME }], jira: { "CI-1": { group: "web" } } }));
  const report = await doctor();
  assert.deepEqual(labels(report), [["backlog.json", "issue"]]);
  assert.equal(report.checks[0]!.summary, "the backlog file left by the Kanban board HUI no longer has");
  assert.equal(report.checks[0]!.items[0]!.detail, "1 local task");

  const fixed = await doctor(true);
  assert.deepEqual([fixed.ok, fixed.checks[0]!.status, fixed.checks[0]!.summary], [true, "fixed", "deleted the backlog file"]);
  assert.deepEqual(labels(fixed), [["backlog.json", "fixed"]]);
  assert.equal(existsSync(backlogFile), false, "a file that parses is deleted");
});

test("one staged session is described in the singular", async () => {
  await rm(backlogFile, { force: true });
  await mkdir(config, { recursive: true });
  await writeFile(registryFile, JSON.stringify({ version: 2, sessions: [record("one", "Retry-safe checkout", { stage: "testing" })] }));
  assert.deepEqual(labels(await doctor()), [["1 session still carries a development stage", "issue"]]);
  const fixed = await doctor(true);
  assert.deepEqual(labels(fixed), [["1 session still carries a development stage", "fixed"]]);
  assert.equal(fixed.checks[0]!.summary, "deleted stage fields in 1 session record");
  assert.equal((await doctor()).checks[0]!.status, "ok", "nothing is left to change");
});
