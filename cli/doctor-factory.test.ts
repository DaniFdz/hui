/** The state the Software Factory leaves behind under `FACTORY_DIR` and the shepherd watchers it keeps in
 * `watchers.json`: a ledger this HUI cannot parse or does not know the version of is reported and moved aside by
 * `--fix` with what was there preserved, a lane still in hand whose worktree checkout is gone and a card whose lane is
 * closed or missing are reported as blocked and never changed, pending drafts are a note rather than a problem, and a
 * shepherd watcher with a broken command or an ended lane is repaired or removed by `--fix` while a watcher registry
 * that cannot be read is blocked and left byte-identical, and an orphaned watcher's record stays in `watchers.json`
 * when one of its generated files cannot be deleted so the next run retries the removal. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";

// HUI's directories resolve at import time: never the operator's own.
const root = await mkdtemp(join(tmpdir(), "hui-doctor-factory-"));
const ledgerDir = join(root, "factory");
const ledgerFile = join(ledgerDir, "factory.json");
const configDir = join(root, "config");
const watchersFile = join(configDir, "watchers.json");
const watcherLogDir = join(configDir, "watchers");
process.env["HOME"] = root;
process.env["HUI_FACTORY_DIR"] = ledgerDir;
afterAll(() => rm(root, { recursive: true, force: true }));

const { factoryCheck, createFactoryCheck } = await import("./doctor-factory.ts");
const { formatDoctorReport, runDoctor } = await import("./doctor.ts");
const { parseFactoryState } = await import("../server/factory/store.ts");
const { shepherdCommand } = await import("../server/factory/shepherd.ts");
const { defaultPipeline } = await import("../server/factory/pipelines.ts");

const watcherCheck = createFactoryCheck({ watchersFile, watcherLogDir });

const runCheck = (check: typeof factoryCheck, withFix = false) => runDoctor({
  installation: { installationRoot: root, packageRoot: root },
  checks: [check],
  ...(withFix ? { fix: true } : {}),
  gatewayStatus: async () => ({ status: "stopped" }),
  lock: (operation) => operation(),
});
const doctor = () => runCheck(factoryCheck);
const fix = () => runCheck(factoryCheck, true);
const watcherDoctor = () => runCheck(watcherCheck);
const watcherFix = () => runCheck(watcherCheck, true);

const TIME = "2026-06-01T10:00:00.000Z";

const lane = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Lane ${id}`,
  prompt: "Do the work.",
  group: "default",
  repoDir: root,
  cwd: root,
  pipeline: { name: "default-sdlc", worktree: true, stages: [{ id: "plan", skill: "factory-plan", maxRetries: 3 }] },
  status,
  createdAt: TIME,
  updatedAt: TIME,
  ...extra,
});

const decision = (id: string, laneId: string, extra: Record<string, unknown> = {}) => ({
  id,
  laneId,
  stageId: "implement",
  kind: "escalation",
  status: "open",
  priority: 10,
  header: { project: "hui", lane: `Lane ${laneId}`, stage: "implement", loop: 0 },
  impact: { headline: `Card ${id}`, detail: "Which way?" },
  whatChanged: "What changed.",
  whyBlocked: "Why blocked.",
  recommendation: "Recommended.",
  questions: [{
    header: "Decision",
    question: "Which way?",
    multiSelect: false,
    input: "options",
    options: [{ label: "Keep going" }],
  }],
  options: [{ id: "keep", label: "Keep going", recommended: true }],
  createdAt: TIME,
  ...extra,
});

/** A record as the previous format stored it: no three-part brief and no questions, plus retired basics. */
const legacyDecision = (id: string, laneId: string, extra: Record<string, unknown> = {}) => {
  const { whatChanged: _whatChanged, whyBlocked: _whyBlocked, recommendation: _recommendation, questions: _questions, ...rest } = decision(id, laneId);
  return {
    ...rest,
    confidence: 0.4,
    fields: [{ label: "Amount", value: "10" }],
    steps: [{ title: "Do the thing" }],
    sources: ["somewhere"],
    evidence: [{ kind: "diff", label: "store.diff", summary: "+10 -2" }],
    ...extra,
  };
};

const draft = (id: string, status: string) => ({ id, title: `Draft ${id}`, spec: "# Do it", group: "default", status, createdAt: TIME, updatedAt: TIME });

/** The built-in `default-sdlc` before the early-stage retries: only the shepherd stage names a `loop_to`. */
const previousBuiltinPipeline = () => {
  const pipeline = defaultPipeline();
  delete pipeline.stages[0]!.loopTo;
  delete pipeline.stages[1]!.loopTo;
  delete pipeline.stages[4]!.loopTo;
  return pipeline;
};

/** The earliest built-in `default-sdlc`: neither early-stage retries nor the shepherd's `loop_to`. */
const legacyBuiltinPipeline = () => {
  const pipeline = previousBuiltinPipeline();
  delete pipeline.stages[5]!.loopTo;
  return pipeline;
};

async function writeLedger(document: unknown): Promise<void> {
  await mkdir(ledgerDir, { recursive: true });
  await writeFile(ledgerFile, `${JSON.stringify(document, null, 2)}\n`, "utf8");
}

const PR_URL = "https://github.com/acme/hui/pull/42";
const OTHER_PR_URL = "https://github.com/acme/hui/pull/43";
const THIRD_PR_URL = "https://github.com/acme/hui/pull/44";

const prArtifact = (id: string, laneId: string, href: string) => ({
  id,
  laneId,
  kind: "pr",
  label: "Pull request",
  href,
  createdAt: TIME,
});

const watcherRecord = (id: string, target: string, command: string, extra: Record<string, unknown> = {}) => ({
  id,
  sessionId: `session-${id}`,
  cwd: root,
  purpose: `Shepherd PR ${target} (lane live)`,
  target,
  outcome: "Says whether the pull request merged or closed, so the lane's leader can settle the lane.",
  command,
  logPath: join(watcherLogDir, `${id}.log`),
  pid: 4321,
  startedAt: TIME,
  keepRunning: true,
  ...extra,
});

/** A recorded command no form of `shepherdCommand` produces, so a watcher recorded with it is always one doctor has
 * a command to rewrite — whichever shape today's command takes. */
const BROKEN_COMMAND = "while :; do sleep 60; done";

async function writeWatchers(document: unknown): Promise<void> {
  await mkdir(configDir, { recursive: true });
  await writeFile(watchersFile, `${JSON.stringify(document, null, 2)}\n`, "utf8");
}

const backups = async (): Promise<string[]> => (await readdir(ledgerDir)).filter((name) => name.startsWith("factory.json.corrupt-")).sort();

/** The ledger every test starts from, holding only what the test itself writes. */
async function reset(): Promise<void> {
  await rm(ledgerDir, { recursive: true, force: true });
  await rm(configDir, { recursive: true, force: true });
  await rm(join(root, "checkouts"), { recursive: true, force: true });
}

test("a gateway with no factory ledger needs nothing, and the check writes none", async () => {
  await reset();
  const report = await doctor();
  assert.deepEqual(report, { ok: true, checks: [{
    id: "factory",
    title: "Software Factory state",
    status: "ok",
    summary: "no unreadable ledger, no lane missing its checkout and no card for a closed or missing lane",
    items: [],
    notes: [],
  }] });
  assert.equal(existsSync(ledgerDir), false, "reporting a missing ledger creates no state root");
});

test("a ledger this HUI cannot parse is reported, and --fix moves it aside with what was there kept", async () => {
  await reset();
  await mkdir(ledgerDir, { recursive: true });
  const original = "{\"version\": 1, \"lanes\": [ {\"id\": \"broken\"";
  await writeFile(ledgerFile, original, "utf8");

  const report = await doctor();
  assert.equal(report.ok, false);
  assert.equal(report.checks[0]!.status, "issue");
  assert.equal(report.checks[0]!.summary, "the factory ledger cannot be read by this HUI");
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [["ledger", "issue"]]);
  assert.match(report.checks[0]!.items[0]!.detail ?? "", /is not valid JSON/u);
  assert.equal(await readFile(ledgerFile, "utf8"), original, "reporting moves nothing");
  assert.match(formatDoctorReport(report), /✗ Software Factory state: the factory ledger cannot be read by this HUI/u);

  const fixed = await fix();
  assert.equal(fixed.ok, true);
  assert.equal(fixed.checks[0]!.status, "fixed");
  assert.equal(fixed.checks[0]!.items[0]!.status, "fixed");
  assert.equal(existsSync(ledgerFile), false, "the unreadable ledger is no longer in the way of a fresh one");
  const kept = await backups();
  assert.equal(kept.length, 1);
  assert.equal(await readFile(join(ledgerDir, kept[0]!), "utf8"), original, "what was there is preserved, not deleted");
  assert.match(fixed.checks[0]!.items[0]!.detail ?? "", new RegExp(kept[0]!.replaceAll(".", "\\."), "u"), "the report names the file it was kept as");
  assert.equal((await doctor()).ok, true, "a gateway starting now writes a fresh ledger");
});

test("a ledger written by another format version is reported with its version and moved aside too", async () => {
  await reset();
  await writeLedger({ version: 2, revision: 7, lanes: [lane("from-the-future", "running")], decisions: [], artifacts: [], followups: [], drafts: [], groupBindings: {} });
  const before = await readFile(ledgerFile, "utf8");

  const report = await doctor();
  assert.equal(report.checks[0]!.status, "issue");
  assert.match(report.checks[0]!.items[0]!.detail ?? "", /carries format version 2, and this HUI reads format version 1/u);
  assert.equal(await readFile(ledgerFile, "utf8"), before, "reporting moves nothing");

  const fixed = await fix();
  assert.equal(fixed.checks[0]!.status, "fixed");
  const kept = await backups();
  assert.equal(kept.length, 1);
  assert.equal(await readFile(join(ledgerDir, kept[0]!), "utf8"), before);
  assert.equal(existsSync(ledgerFile), false);
});

test("a lane still in hand whose checkout is gone is blocked, and --fix leaves the lane and its ledger alone", async () => {
  await reset();
  const present = join(root, "checkouts", "present");
  await mkdir(present, { recursive: true });
  const gone = join(root, "checkouts", "gone");
  const closedCheckout = join(root, "checkouts", "closed");
  await writeLedger({
    version: 1,
    revision: 3,
    lanes: [
      lane("missing", "running", { worktree: { path: gone, branch: "factory/missing", repository: root } }),
      lane("fine", "running", { worktree: { path: present, branch: "factory/fine", repository: root } }),
      // A closed lane keeps its worktree record after cleanup: its checkout being gone is what closing it did.
      lane("closed", "closed", { worktree: { path: closedCheckout, branch: "factory/closed", repository: root }, closedAt: TIME }),
    ],
    decisions: [],
    artifacts: [],
    followups: [],
    drafts: [],
    groupBindings: {},
  });
  const before = await readFile(ledgerFile, "utf8");

  const report = await doctor();
  assert.equal(report.checks[0]!.status, "issue");
  assert.equal(report.checks[0]!.summary, "1 lane whose worktree is gone");
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [["worktree:missing", "blocked"]]);
  assert.match(report.checks[0]!.items[0]!.detail ?? "", /the lane is running and its recorded worktree checkout is gone/u);

  const fixed = await fix();
  assert.equal(fixed.checks[0]!.status, "issue", "a blocked item is not something --fix changes");
  assert.deepEqual(fixed.checks[0]!.items.map((item) => [item.id, item.status]), [["worktree:missing", "blocked"]]);
  assert.equal(await readFile(ledgerFile, "utf8"), before, "the lane record, and every other record, is untouched");
  assert.deepEqual(await backups(), [], "nothing was moved aside");
});

test("an open card whose lane is closed or missing is blocked, while a card on a live lane is not reported", async () => {
  await reset();
  await writeLedger({
    version: 1,
    revision: 5,
    lanes: [lane("live", "waiting_decision"), lane("closed", "closed", { closedAt: TIME })],
    decisions: [
      decision("on-live", "live"),
      decision("on-closed", "closed"),
      decision("on-missing", "gone"),
      decision("answered-on-closed", "closed", { status: "answered", answeredAt: TIME, answer: { optionId: "keep", answeredAt: TIME } }),
    ],
    artifacts: [],
    followups: [],
    drafts: [],
    groupBindings: {},
  });
  const before = await readFile(ledgerFile, "utf8");

  const report = await doctor();
  assert.equal(report.checks[0]!.status, "issue");
  assert.equal(report.checks[0]!.summary, "2 open cards for a closed or missing lane");
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [["decision:on-closed", "blocked"], ["decision:on-missing", "blocked"]]);
  assert.match(report.checks[0]!.items[0]!.detail ?? "", /lane closed is closed/u);
  assert.match(report.checks[0]!.items[1]!.detail ?? "", /lane gone is no longer in the ledger/u);

  const fixed = await fix();
  assert.equal(fixed.checks[0]!.status, "issue", "a card nothing can settle is the operator's");
  assert.equal(await readFile(ledgerFile, "utf8"), before);
});

test("pending drafts are a note rather than a problem", async () => {
  await reset();
  await writeLedger({
    version: 1,
    revision: 2,
    lanes: [],
    decisions: [],
    artifacts: [],
    followups: [],
    drafts: [draft("d1", "pending"), draft("d2", "pending"), draft("d3", "claimed")],
    groupBindings: {},
  });
  const report = await doctor();
  assert.equal(report.ok, true);
  assert.equal(report.checks[0]!.status, "ok");
  assert.deepEqual(report.checks[0]!.items, [], "drafts wait on the operator, so nothing is an issue");
  assert.ok(report.checks[0]!.notes.some((note) => note.includes("2 pending drafts")), "the note counts the drafts still pending");
  assert.equal(existsSync(ledgerFile), true);
  assert.deepEqual(await backups(), []);
});

test("a decision stored in the previous format is reported and --fix rewrites it after backing the ledger up", async () => {
  await reset();
  await writeLedger({
    version: 1,
    revision: 6,
    lanes: [lane("live", "waiting_decision")],
    decisions: [legacyDecision("old-card", "live")],
    artifacts: [],
    followups: [],
    drafts: [],
    groupBindings: {},
  });
  const original = await readFile(ledgerFile, "utf8");

  const report = await doctor();
  assert.equal(report.ok, false);
  assert.equal(report.checks[0]!.status, "issue");
  assert.equal(report.checks[0]!.summary, "1 decision stored in the previous format");
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [["legacy-decision:old-card", "issue"]]);
  assert.match(report.checks[0]!.items[0]!.detail ?? "", /previous decision format/u);
  assert.ok(report.checks[0]!.notes.some((note) => note.includes("normalized on read")), "the note explains the read-path normalization");
  assert.equal(await readFile(ledgerFile, "utf8"), original, "reporting writes nothing");

  const fixed = await fix();
  assert.equal(fixed.ok, true);
  assert.equal(fixed.checks[0]!.status, "fixed");
  assert.deepEqual(fixed.checks[0]!.items.map((item) => [item.id, item.status]), [["legacy-decision:old-card", "fixed"]]);
  const rewritten = JSON.parse(await readFile(ledgerFile, "utf8")) as { decisions: Array<Record<string, unknown>> };
  const stored = rewritten.decisions[0]!;
  assert.equal(stored["whatChanged"], "Card old-card");
  assert.equal(stored["whyBlocked"], "Which way?");
  assert.equal(stored["recommendation"], "Recommended: Keep going");
  assert.equal((stored["questions"] as unknown[]).length, 1);
  for (const retired of ["confidence", "fields", "steps", "sources", "evidence"]) {
    assert.equal(retired in stored, false, `${retired} is retired by the rewrite`);
  }
  const backups = (await readdir(ledgerDir)).filter((name) => name.startsWith("factory.json.backup-"));
  assert.equal(backups.length, 1, "the previous ledger is copied aside before the rewrite");
  assert.equal(await readFile(join(ledgerDir, backups[0]!), "utf8"), original, "the backup keeps the ledger verbatim");

  // Idempotent: the rewritten record is in the current shape, so a second run reports nothing and writes no backup.
  assert.equal((await doctor()).checks[0]!.status, "ok");
  assert.equal((await fix()).checks[0]!.status, "ok");
  assert.equal((await readdir(ledgerDir)).filter((name) => name.startsWith("factory.json.backup-")).length, 1);
});

test("lanes still in hand on both previous built-in default-sdlc snapshots are reported and --fix upgrades their stored pipelines", async () => {
  await reset();
  const previous = previousBuiltinPipeline();
  const legacy = legacyBuiltinPipeline();
  const custom = {
    name: "default-sdlc",
    description: "The operator's own default.",
    worktree: true,
    stages: [{ id: "implement", skill: "factory-implement", maxRetries: 3 }],
  };
  await writeLedger({
    version: 1,
    revision: 7,
    lanes: [
      lane("recent", "running", { pipeline: previous }),
      lane("old", "running", { pipeline: legacy }),
      lane("custom", "running", { pipeline: custom }),
      lane("closed", "closed", { pipeline: legacy, closedAt: TIME }),
    ],
    decisions: [],
    artifacts: [],
    followups: [],
    drafts: [],
    groupBindings: {},
  });
  const original = await readFile(ledgerFile, "utf8");

  const report = await doctor();
  assert.equal(report.ok, false);
  assert.equal(report.checks[0]!.status, "issue");
  assert.equal(report.checks[0]!.summary, "2 lanes on the previous built-in pipeline");
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [
    ["legacy-pipeline:recent", "issue"],
    ["legacy-pipeline:old", "issue"],
  ]);
  assert.match(report.checks[0]!.items[0]!.label, /Lane recent \(recent\) \u2014 pipeline default-sdlc/u);
  assert.match(report.checks[0]!.items[0]!.detail ?? "", /previous built-in `default-sdlc` snapshot/u);
  assert.ok(report.checks[0]!.notes.some((note) => note.includes("previous built-in `default-sdlc`")), "the note explains the upgrade");
  assert.equal(await readFile(ledgerFile, "utf8"), original, "reporting writes nothing");

  const fixed = await fix();
  assert.equal(fixed.ok, true);
  assert.equal(fixed.checks[0]!.status, "fixed");
  assert.deepEqual(fixed.checks[0]!.items.map((item) => [item.id, item.status]), [
    ["legacy-pipeline:recent", "fixed"],
    ["legacy-pipeline:old", "fixed"],
  ]);
  assert.match(fixed.checks[0]!.summary, /upgraded 2 lanes to the current built-in pipeline/u);
  const stored = JSON.parse(await readFile(ledgerFile, "utf8")) as { lanes: Array<{ id: string; pipeline: unknown }> };
  assert.deepEqual(stored.lanes.find((each) => each.id === "recent")!.pipeline, defaultPipeline(), "the previous snapshot lane is upgraded to the current built-in");
  assert.deepEqual(stored.lanes.find((each) => each.id === "old")!.pipeline, defaultPipeline(), "the earliest snapshot lane is upgraded to the current built-in");
  assert.deepEqual(stored.lanes.find((each) => each.id === "custom")!.pipeline, custom, "a custom pipeline named default-sdlc is untouched");
  assert.deepEqual(stored.lanes.find((each) => each.id === "closed")!.pipeline, legacy, "a lane that is no longer in hand keeps its record as it was");
  const backups = (await readdir(ledgerDir)).filter((name) => name.startsWith("factory.json.backup-"));
  assert.equal(backups.length, 1, "the previous ledger is copied aside before the rewrite");
  assert.equal(await readFile(join(ledgerDir, backups[0]!), "utf8"), original, "the backup keeps the ledger verbatim");
  assert.equal((await stat(ledgerFile)).mode & 0o777, 0o600, "the rewritten ledger is readable only by the operator");

  // Idempotent: the lane is on the current built-in, so a second run reports nothing and writes no backup.
  assert.equal((await doctor()).checks[0]!.status, "ok");
  assert.equal((await fix()).checks[0]!.status, "ok");
  assert.equal((await readdir(ledgerDir)).filter((name) => name.startsWith("factory.json.backup-")).length, 1);
});

test("a malformed legacy decision whose options normalize away is reported blocked and --fix leaves it untouched", async () => {
  await reset();
  await writeLedger({
    version: 1,
    revision: 6,
    lanes: [lane("live", "waiting_decision")],
    // The raw options array is non-empty, but every option has no usable label and normalizes away.
    decisions: [legacyDecision("bad-card", "live", { options: [{ id: "keep" }] })],
    artifacts: [],
    followups: [],
    drafts: [],
    groupBindings: {},
  });
  const original = await readFile(ledgerFile, "utf8");

  const report = await doctor();
  assert.equal(report.checks[0]!.status, "issue");
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [["legacy-decision:bad-card", "blocked"]]);
  assert.match(report.checks[0]!.items[0]!.detail ?? "", /no usable option/u);

  const fixed = await fix();
  assert.equal(fixed.checks[0]!.status, "issue");
  assert.deepEqual(fixed.checks[0]!.items.map((item) => [item.id, item.status]), [["legacy-decision:bad-card", "blocked"]]);
  assert.equal(await readFile(ledgerFile, "utf8"), original, "--fix does not rewrite the malformed record");
  assert.deepEqual((await readdir(ledgerDir)).filter((name) => name.startsWith("factory.json.backup-")), [], "no backup is made for a ledger left alone");
  assert.equal(parseFactoryState(await readFile(ledgerFile, "utf8")).decisions.length, 1, "the decision stays in the ledger");
});

test("--fix writes the rewritten ledger 0600 even when a wider orphan temp file already exists", async () => {
  await reset();
  await writeLedger({
    version: 1,
    revision: 6,
    lanes: [lane("live", "waiting_decision")],
    decisions: [legacyDecision("old-card", "live")],
    artifacts: [],
    followups: [],
    drafts: [],
    groupBindings: {},
  });
  const orphan = `${ledgerFile}.${process.pid}-doctor.tmp`;
  await writeFile(orphan, "stale temp from a crashed run\n", { encoding: "utf8", mode: 0o644 });
  await chmod(orphan, 0o644);

  const fixed = await fix();
  assert.equal(fixed.checks[0]!.status, "fixed");
  assert.equal((await stat(ledgerFile)).mode & 0o777, 0o600, "the ledger the temp file became is readable only by the operator");
});

test("a ledger that cannot be opened is blocked and --fix leaves it exactly where it is", async () => {
  await reset();
  await mkdir(ledgerDir, { recursive: true });
  // A directory where the file belongs cannot be read as a ledger whatever the user's permissions are.
  await mkdir(ledgerFile, { recursive: true });

  const report = await doctor();
  assert.equal(report.ok, false);
  assert.equal(report.checks[0]!.summary, "the factory ledger could not be read");
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [["ledger", "blocked"]]);

  const fixed = await fix();
  assert.equal(fixed.checks[0]!.status, "issue");
  assert.deepEqual(fixed.checks[0]!.items.map((item) => [item.id, item.status]), [["ledger", "blocked"]]);
  assert.equal(existsSync(ledgerFile), true);
  await rename(ledgerFile, join(root, "moved-aside-directory"));
});

test("a corrupt guard.json is reported as an issue and moved aside under --fix", async () => {
  await reset();
  const guardFile = join(ledgerDir, "guard.json");
  await mkdir(ledgerDir, { recursive: true });
  await writeFile(guardFile, "{bad-json", "utf8");

  const report = await doctor();
  assert.equal(report.ok, false);
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [["guard", "issue"]]);

  const fixed = await fix();
  assert.equal(fixed.checks[0]!.status, "fixed");
  assert.deepEqual(fixed.checks[0]!.items.map((item) => [item.id, item.status]), [["guard", "fixed"]]);
  assert.equal(existsSync(guardFile), false);
  const files = (await readdir(ledgerDir)).filter((name) => name.startsWith("guard.json.corrupt-"));
  assert.equal(files.length, 1);
});

test("a shepherd watcher whose recorded command is not today's command is reported and --fix rewrites it", async () => {
  await reset();
  await writeLedger({
    version: 1,
    revision: 2,
    lanes: [lane("live", "running")],
    decisions: [],
    artifacts: [prArtifact("a1", "live", PR_URL)],
    followups: [],
    drafts: [],
    groupBindings: {},
  });
  const original = watcherRecord("w-broken", PR_URL, BROKEN_COMMAND, { customField: { keep: true } });
  await writeWatchers({ version: 1, watchers: [original] });
  const before = await readFile(watchersFile, "utf8");

  const report = await watcherDoctor();
  assert.equal(report.ok, false);
  assert.equal(report.checks[0]!.status, "issue");
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [["watcher:w-broken", "issue"]]);
  assert.match(report.checks[0]!.items[0]!.label, new RegExp(PR_URL, "u"));
  assert.match(report.checks[0]!.items[0]!.label, /Lane live \(live\)/u);
  assert.match(report.checks[0]!.items[0]!.detail ?? "", /command this HUI cannot run/u);
  assert.match(report.checks[0]!.summary, /1 shepherd watcher running a command this HUI cannot run/u);
  assert.equal(await readFile(watchersFile, "utf8"), before, "reporting writes nothing");

  const fixed = await watcherFix();
  assert.equal(fixed.ok, true);
  assert.equal(fixed.checks[0]!.status, "fixed");
  assert.deepEqual(fixed.checks[0]!.items.map((item) => [item.id, item.status]), [["watcher:w-broken", "fixed"]]);
  const stored = JSON.parse(await readFile(watchersFile, "utf8")) as { version: number; watchers: Array<Record<string, unknown>> };
  assert.equal(stored.version, 1);
  assert.equal(stored.watchers.length, 1);
  assert.equal(stored.watchers[0]!["command"], shepherdCommand(PR_URL));
  assert.match(fixed.checks[0]!.items[0]!.detail ?? "", /takes effect when the watcher next starts/u, "the report says when the rewrite takes effect, because doctor stops no watcher process");
  assert.doesNotMatch(fixed.checks[0]!.items[0]!.detail ?? "", /stopped the watcher/u);
  const { command: _changed, ...storedRest } = stored.watchers[0]!;
  const { command: _old, ...originalRest } = original;
  assert.deepEqual(storedRest, originalRest, "every other field of the record is unchanged");
  assert.equal((await stat(watchersFile)).mode & 0o777, 0o600, "the rewritten registry is readable only by the operator");

  const second = await watcherDoctor();
  assert.equal(second.ok, true);
  assert.equal(second.checks[0]!.status, "ok");
  assert.deepEqual(second.checks[0]!.items, []);
});

test("a shepherd watcher recorded with either current command form is valid while an older command is rewritten to the baseline form", async () => {
  await reset();
  await writeLedger({
    version: 1,
    revision: 2,
    lanes: [lane("live", "running"), lane("other", "running")],
    decisions: [],
    artifacts: [prArtifact("a1", "live", PR_URL), prArtifact("a2", "other", OTHER_PR_URL)],
    followups: [],
    drafts: [],
    groupBindings: {},
  });
  const reportInitial = watcherRecord("w-report", PR_URL, shepherdCommand(PR_URL, { reportInitial: true }));
  const baseline = watcherRecord("w-baseline", OTHER_PR_URL, shepherdCommand(OTHER_PR_URL));
  const broken = watcherRecord("w-broken", PR_URL, BROKEN_COMMAND);
  await writeWatchers({ version: 1, watchers: [reportInitial, baseline, broken] });

  const report = await watcherDoctor();
  assert.equal(report.ok, false);
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [["watcher:w-broken", "issue"]], "both current command forms are valid and only the older command is reported");
  assert.match(report.checks[0]!.items[0]!.detail ?? "", /baseline form/u);

  const fixed = await watcherFix();
  assert.equal(fixed.ok, true);
  const stored = JSON.parse(await readFile(watchersFile, "utf8")) as { version: number; watchers: Array<Record<string, unknown>> };
  assert.equal(stored.watchers.find((record) => record["id"] === "w-report")!["command"], shepherdCommand(PR_URL, { reportInitial: true }), "the initial-report form is left untouched");
  assert.equal(stored.watchers.find((record) => record["id"] === "w-baseline")!["command"], shepherdCommand(OTHER_PR_URL), "the baseline form is left untouched");
  assert.equal(stored.watchers.find((record) => record["id"] === "w-broken")!["command"], shepherdCommand(PR_URL), "an older command is rewritten to the baseline form");
});

test("shepherd watchers of a closed and a completed lane are reported and --fix removes only them and their files", async () => {
  await reset();
  await writeLedger({
    version: 1,
    revision: 3,
    lanes: [lane("live", "running"), lane("closed", "closed", { closedAt: TIME }), lane("completed", "completed", { closedAt: TIME })],
    decisions: [],
    artifacts: [
      prArtifact("a-live", "live", PR_URL),
      prArtifact("a-closed", "closed", OTHER_PR_URL),
      prArtifact("a-completed", "completed", THIRD_PR_URL),
    ],
    followups: [],
    drafts: [],
    groupBindings: {},
  });
  await mkdir(watcherLogDir, { recursive: true });
  for (const id of ["w-closed", "w-completed", "w-live", "w-other"]) {
    for (const ext of ["log", "sh", "exit"]) await writeFile(join(watcherLogDir, `${id}.${ext}`), "x", "utf8");
  }
  await writeFile(join(watcherLogDir, "leave-me.txt"), "keep", "utf8");
  const closed = watcherRecord("w-closed", OTHER_PR_URL, shepherdCommand(OTHER_PR_URL), { purpose: "Shepherd PR #43 (lane closed)" });
  const completed = watcherRecord("w-completed", THIRD_PR_URL, shepherdCommand(THIRD_PR_URL), { purpose: "Shepherd PR #44 (lane completed)" });
  const live = watcherRecord("w-live", PR_URL, shepherdCommand(PR_URL));
  const other = {
    id: "w-other",
    sessionId: "session-other",
    cwd: root,
    purpose: "Wait for deploy",
    target: OTHER_PR_URL,
    outcome: "Waits for a deploy.",
    command: "while :; do sleep 1; done",
    logPath: join(watcherLogDir, "w-other.log"),
    pid: 99,
    startedAt: TIME,
  };
  await writeWatchers({ version: 1, watchers: [closed, completed, live, other] });

  const report = await watcherDoctor();
  assert.equal(report.ok, false);
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [
    ["watcher:w-closed", "issue"],
    ["watcher:w-completed", "issue"],
  ]);
  assert.match(report.checks[0]!.items[0]!.detail ?? "", /lane Lane closed \(closed\) is closed, so the lane ended/u);
  assert.match(report.checks[0]!.items[1]!.detail ?? "", /is completed, so the lane ended/u);
  assert.match(report.checks[0]!.summary, /2 shepherd watchers for a lane that ended or is gone/u);

  const fixed = await watcherFix();
  assert.equal(fixed.ok, true);
  assert.equal(fixed.checks[0]!.status, "fixed");
  assert.deepEqual(fixed.checks[0]!.items.map((item) => [item.id, item.status]), [
    ["watcher:w-closed", "fixed"],
    ["watcher:w-completed", "fixed"],
  ]);
  const stored = JSON.parse(await readFile(watchersFile, "utf8")) as { watchers: unknown[] };
  assert.deepEqual(stored.watchers, [live, other], "only the orphaned records are removed");
  for (const id of ["w-closed", "w-completed"]) {
    for (const ext of ["log", "sh", "exit"]) {
      assert.equal(existsSync(join(watcherLogDir, `${id}.${ext}`)), false, `${id}.${ext} is deleted`);
    }
  }
  for (const id of ["w-live", "w-other"]) {
    for (const ext of ["log", "sh", "exit"]) {
      assert.equal(existsSync(join(watcherLogDir, `${id}.${ext}`)), true, `${id}.${ext} is untouched`);
    }
  }
  assert.equal(existsSync(join(watcherLogDir, "leave-me.txt")), true, "nothing else in the watcher directory is deleted");
  assert.equal((await watcherDoctor()).ok, true);
});

test("a shepherd watcher of a lane still in hand with today's command is clean and --fix changes nothing", async () => {
  await reset();
  await writeLedger({
    version: 1,
    revision: 2,
    lanes: [lane("live", "running")],
    decisions: [],
    artifacts: [prArtifact("a1", "live", PR_URL)],
    followups: [],
    drafts: [],
    groupBindings: {},
  });
  await writeWatchers({ version: 1, watchers: [watcherRecord("w-live", PR_URL, shepherdCommand(PR_URL))] });
  const before = await readFile(watchersFile, "utf8");

  const report = await watcherDoctor();
  assert.equal(report.ok, true);
  assert.equal(report.checks[0]!.status, "ok");
  assert.deepEqual(report.checks[0]!.items, []);
  assert.equal(report.checks[0]!.summary, "no unreadable ledger, no lane missing its checkout and no card for a closed or missing lane");

  const fixed = await watcherFix();
  assert.equal(fixed.ok, true);
  assert.equal(fixed.checks[0]!.status, "ok");
  assert.equal(await readFile(watchersFile, "utf8"), before, "--fix changes nothing for a clean live watcher");
});

test("a watchers.json that cannot be read or has the wrong shape is blocked and --fix leaves it byte-identical", async () => {
  for (const original of ["{\"version\": 1, \"watchers\": [", "{\"version\": 1, \"watchers\": \"nope\"}", "{\"watchers\": []}"]) {
    await reset();
    await writeLedger({ version: 1, revision: 1, lanes: [], decisions: [], artifacts: [], followups: [], drafts: [], groupBindings: {} });
    await mkdir(configDir, { recursive: true });
    await writeFile(watchersFile, original, "utf8");

    const report = await watcherDoctor();
    assert.equal(report.ok, false);
    assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [["watchers", "blocked"]]);
    assert.equal(report.checks[0]!.items[0]!.label, watchersFile);
    assert.match(report.checks[0]!.summary, /watcher registry/u);

    const fixed = await watcherFix();
    assert.equal(fixed.checks[0]!.status, "issue");
    assert.deepEqual(fixed.checks[0]!.items.map((item) => [item.id, item.status]), [["watchers", "blocked"]]);
    assert.equal(await readFile(watchersFile, "utf8"), original, "a registry doctor cannot read is never rewritten");
  }
});

test("a shepherd watcher whose target is not a pull request URL is blocked and --fix leaves it untouched", async () => {
  await reset();
  await writeLedger({
    version: 1,
    revision: 2,
    lanes: [lane("live", "running")],
    decisions: [],
    artifacts: [],
    followups: [],
    drafts: [],
    groupBindings: {},
  });
  const bad = watcherRecord("w-bad", "https://example.com/pull/1", BROKEN_COMMAND);
  await writeWatchers({ version: 1, watchers: [bad] });
  const before = await readFile(watchersFile, "utf8");

  const report = await watcherDoctor();
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [["watcher:w-bad", "blocked"]]);
  assert.match(report.checks[0]!.items[0]!.detail ?? "", /not an https GitHub pull request URL/u);

  const fixed = await watcherFix();
  assert.equal(fixed.checks[0]!.status, "issue");
  assert.deepEqual(fixed.checks[0]!.items.map((item) => [item.id, item.status]), [["watcher:w-bad", "blocked"]]);
  assert.equal(await readFile(watchersFile, "utf8"), before);
});

test("--fix moves an unreadable ledger aside first and leaves watcher repairs for the next run", async () => {
  await reset();
  await mkdir(ledgerDir, { recursive: true });
  await writeFile(ledgerFile, "{\"version\": 1, \"lanes\": [", "utf8");
  const broken = watcherRecord("w-broken", PR_URL, BROKEN_COMMAND);
  await writeWatchers({ version: 1, watchers: [broken] });
  const beforeWatchers = await readFile(watchersFile, "utf8");

  const report = await watcherDoctor();
  assert.deepEqual(report.checks[0]!.items.map((item) => [item.id, item.status]), [
    ["ledger", "issue"],
    ["watcher:w-broken", "issue"],
  ]);

  const fixed = await watcherFix();
  assert.equal(fixed.ok, false, "the watcher issue remains for the next run");
  assert.equal(existsSync(ledgerFile), false, "the unreadable ledger is moved aside");
  assert.ok(fixed.checks[0]!.items.some((item) => item.id === "ledger" && item.status === "fixed"));
  assert.ok(fixed.checks[0]!.items.some((item) => item.id === "watcher:w-broken" && item.status === "issue"));
  assert.ok(fixed.checks[0]!.notes.some((note) => /Watcher repairs were not attempted/u.test(note)));
  assert.equal(await readFile(watchersFile, "utf8"), beforeWatchers, "watcher repairs wait for the next run");
});

test("an orphaned watcher whose generated file cannot be deleted keeps its record for a rerun, and the next run finishes the removal", async () => {
  await reset();
  await writeLedger({
    version: 1,
    revision: 3,
    lanes: [lane("live", "running"), lane("closed", "closed", { closedAt: TIME })],
    decisions: [],
    artifacts: [prArtifact("a-live", "live", PR_URL), prArtifact("a-closed", "closed", OTHER_PR_URL)],
    followups: [],
    drafts: [],
    groupBindings: {},
  });
  await mkdir(watcherLogDir, { recursive: true });
  await writeFile(join(watcherLogDir, "w-closed.log"), "x", "utf8");
  // A non-empty directory where the watcher's script belongs cannot be removed by the file deletion doctor does.
  await mkdir(join(watcherLogDir, "w-closed.sh"), { recursive: true });
  await writeFile(join(watcherLogDir, "w-closed.sh", "in-the-way"), "x", "utf8");
  await writeFile(join(watcherLogDir, "w-closed.exit"), "x", "utf8");
  const closed = watcherRecord("w-closed", OTHER_PR_URL, shepherdCommand(OTHER_PR_URL), { purpose: "Shepherd PR #43 (lane closed)" });
  const broken = watcherRecord("w-broken", PR_URL, BROKEN_COMMAND);
  await writeWatchers({ version: 1, watchers: [closed, broken] });

  const fixed = await watcherFix();
  assert.equal(fixed.ok, false, "the orphan is still there for the next run");
  assert.equal(fixed.checks[0]!.status, "issue");
  const orphanItem = fixed.checks[0]!.items.find((item) => item.id === "watcher:w-closed")!;
  assert.equal(orphanItem.status, "failed");
  assert.match(orphanItem.detail ?? "", /deleting .*w-closed\.sh failed/u, "the failure names the file it could not delete");
  assert.match(orphanItem.detail ?? "", /left in watchers\.json/u, "the report says the record was kept");
  assert.equal(existsSync(join(watcherLogDir, "w-closed.log")), false, "the file that could be deleted is gone");
  assert.equal(existsSync(join(watcherLogDir, "w-closed.exit")), true, "the file left behind is not reported as deleted");
  assert.equal((await stat(join(watcherLogDir, "w-closed.sh"))).isDirectory(), true, "the obstacle is still there");

  const storedAfterFailure = JSON.parse(await readFile(watchersFile, "utf8")) as { watchers: Array<Record<string, unknown>> };
  assert.equal(storedAfterFailure.watchers.some((record) => record["id"] === "w-closed"), true, "the record stays in watchers.json so a rerun retries the orphan");
  assert.equal(storedAfterFailure.watchers.find((record) => record["id"] === "w-broken")!["command"], shepherdCommand(PR_URL), "the broken command is still rewritten");
  assert.equal(fixed.checks[0]!.items.find((item) => item.id === "watcher:w-broken")!.status, "fixed", "the other repair's result stays honest");

  // With the obstacle gone, a rerun finds the orphan still registered and finishes the removal.
  await rm(join(watcherLogDir, "w-closed.sh"), { recursive: true, force: true });
  const second = await watcherFix();
  assert.equal(second.ok, true);
  assert.equal(second.checks[0]!.status, "fixed");
  assert.deepEqual(second.checks[0]!.items.map((item) => [item.id, item.status]), [["watcher:w-closed", "fixed"]]);
  const stored = JSON.parse(await readFile(watchersFile, "utf8")) as { watchers: Array<Record<string, unknown>> };
  assert.deepEqual(stored.watchers.map((record) => record["id"]), ["w-broken"], "only the orphaned record is removed");
  for (const ext of ["log", "sh", "exit"]) {
    assert.equal(existsSync(join(watcherLogDir, `w-closed.${ext}`)), false, `w-closed.${ext} is gone after the rerun`);
  }
  assert.equal((await watcherDoctor()).ok, true, "nothing is left for a third run");
});
