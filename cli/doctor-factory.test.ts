/** The state the Software Factory leaves behind under `FACTORY_DIR`: a ledger this HUI cannot parse or does not know
 * the version of is reported and moved aside by `--fix` with what was there preserved, a lane still in hand whose
 * worktree checkout is gone and a card whose lane is closed or missing are reported as blocked and never changed, and
 * pending drafts are a note rather than a problem. */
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
process.env["HOME"] = root;
process.env["HUI_FACTORY_DIR"] = ledgerDir;
afterAll(() => rm(root, { recursive: true, force: true }));

const { factoryCheck } = await import("./doctor-factory.ts");
const { formatDoctorReport, runDoctor } = await import("./doctor.ts");
const { parseFactoryState } = await import("../server/factory/store.ts");

const doctor = () => runDoctor({
  installation: { installationRoot: root, packageRoot: root },
  checks: [factoryCheck],
  gatewayStatus: async () => ({ status: "stopped" }),
  lock: (operation) => operation(),
});
const fix = () => runDoctor({
  installation: { installationRoot: root, packageRoot: root },
  checks: [factoryCheck],
  fix: true,
  gatewayStatus: async () => ({ status: "stopped" }),
  lock: (operation) => operation(),
});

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

async function writeLedger(document: unknown): Promise<void> {
  await mkdir(ledgerDir, { recursive: true });
  await writeFile(ledgerFile, `${JSON.stringify(document, null, 2)}\n`, "utf8");
}

const backups = async (): Promise<string[]> => (await readdir(ledgerDir)).filter((name) => name.startsWith("factory.json.corrupt-")).sort();

/** The ledger every test starts from, holding only what the test itself writes. */
async function reset(): Promise<void> {
  await rm(ledgerDir, { recursive: true, force: true });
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
