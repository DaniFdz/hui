/**
 * `hui doctor`: the state the Software Factory leaves behind under `FACTORY_DIR` (`~/.hui/factory`, `HUI_FACTORY_DIR`
 * replaces it) and the shepherd watchers it keeps in `watchers.json`. It reports: a `factory.json` ledger this build
 * cannot parse or does not know the version of; a `guard.json` settle-guard file this build cannot parse or does not
 * know the version of; a lane still in hand whose recorded worktree checkout is gone from disk; a Decision Inbox card
 * still open for a lane that is closed or no longer in the ledger; a decision still stored in the previous format
 * rather than the current three-part brief and question shape; a lane still in hand whose stored pipeline is exactly
 * the previous built-in `default-sdlc` snapshots, before the early-stage and shepherd retry loops; drafts nobody confirmed yet,
 * which are history waiting
 * on the operator rather than a problem and are a note only; and the Software Factory shepherd watchers registered in
 * `watchers.json` that run a command this HUI cannot run, have a target no command can be built for, or belong to a
 * lane that ended or is gone. A `watchers.json` that cannot be read, parsed or does not hold `{ version, watchers:
 * [...] }` is reported blocked and never rewritten.
 *
 * `inspect` only reads, so a report is safe while a gateway runs. `--fix` does these things while the gateway is
 * stopped: moves a ledger or settle-guard file this build cannot parse or does not know the version of aside as a
 * sibling `factory.json.corrupt-<timestamp>` — a rename, so nothing is deleted and the next gateway start writes a
 * fresh document; rewrites a decision stored in the previous format into the current shape through
 * `normalizeDecision`, copying the ledger to a `factory.json.backup-<timestamp>` sibling first (idempotent: a second
 * run leaves the ledger and writes no backup); upgrades a lane still in hand whose stored pipeline is exactly the
 * previous built-in `default-sdlc` snapshots to the current built-in pipeline in that same rewrite after the same
 * backup, leaving every pipeline that is not that snapshot — a custom one named `default-sdlc` included — untouched;
 * rewrites a shepherd watcher whose recorded command is not one of the command forms
 * `shepherdCommand` produces today (the baseline form or the initial-report form), writing the baseline form in
 * `watchers.json` atomically with mode 0600 (the rewrite takes effect when the watcher next starts:
 * doctor stops no process, so a `keepRunning` watcher that outlived the gateway keeps running the script it already
 * started); and removes a shepherd watcher whose pull request names no lane still in hand by deleting its own
 * generated log, script and exit files first and only then dropping its record from `watchers.json`, so a deletion
 * that fails leaves the record in place for a rerun to retry, deleting nothing else. When the ledger or settle-guard
 * file has to be moved aside, watcher repairs wait for the next run because the ledger could not be read for orphan
 * detection. Everything else is the operator's: a lane whose checkout is gone, a card whose lane is closed or missing, a
 * shepherd watcher whose target cannot be given a command and a watcher registry that cannot be read are reported as
 * `blocked` with what can be done about them, and this check never
 * removes a lane record, a worktree, a card or a watcher it cannot read.
 */
import { access, chmod, copyFile, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import { FACTORY_GUARD_FILE, FACTORY_STATE_FILE, WATCHERS_FILE, WATCHER_LOG_DIR } from "../server/paths.ts";
import { classifyFactoryLedger, parseFactoryState } from "../server/factory/store.ts";
import { classifyFactoryGuard, FACTORY_GUARD_VERSION } from "../server/factory/guard-store.ts";
import { FACTORY_STATE_VERSION, isTerminalLaneStatus, normalizeDecision } from "../server/factory/state-machine.ts";
import type { FactoryDecision, FactoryLane, FactoryLaneStatus, FactoryState } from "../server/factory/state-machine.ts";
import { DEFAULT_PIPELINE_NAME, isLegacyBuiltinPipeline, upgradeLegacyBuiltinPipeline } from "../server/factory/pipelines.ts";
import { isCurrentShepherdCommand, isShepherdWatcher, laneWithPullRequest, shepherdCommand, ShepherdInputError } from "../server/factory/shepherd.ts";
import type { DoctorCheck, DoctorItem, DoctorResult } from "./doctor-types.ts";

const ID = "factory";
const TITLE = "Software Factory state";

/** The statuses a lane still holds work in: a lane that finished or closed keeps its worktree record after cleanup,
 * so its checkout being gone is what closing it did, never a problem. */
const LANES_IN_HAND: readonly FactoryLaneStatus[] = ["queued", "running", "waiting_decision", "blocked", "paused"];

const NOTES = [
  "A ledger this HUI cannot parse or does not know the version of is moved aside as `factory.json.corrupt-<timestamp>`, never deleted: the gateway writes a fresh document on its next start and what was there stays beside it.",
  "A lane still in hand (queued, running, waiting_decision, blocked or paused) whose recorded worktree checkout is gone cannot run its nodes. The lane record is kept; closing the lane or restoring the checkout is the operator's call.",
  "A card still open for a lane that is closed or no longer stored can put nothing back to work. Answering it in the Decision Inbox records the answer; a card whose lane is gone has to be dropped from `factory.json` while the gateway is stopped.",
  "Drafts nobody confirmed are waiting on the operator, not a fault: confirm one with `POST /__hui/factory/lanes` naming its `draftId`.",
];

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What a ledger that exists but is not one this build reads looks like, and whether `--fix` may move it aside. */
type LedgerProblem = {
  /** `issue`: `--fix` moves the file aside. `blocked`: the file's own readability is the operator's to fix first. */
  status: "issue" | "blocked";
  detail: string;
};

/** What the ledger holds that the operator should know about, read once and reported as items and notes. */
type Leftovers = {
  missing: Array<{ lane: FactoryLane; path: string }>;
  cards: Array<{ decision: FactoryDecision; lane: FactoryLane | undefined }>;
  pendingDrafts: number;
  /** Lanes still in hand whose stored pipeline is exactly one of the previous built-in `default-sdlc` snapshots. */
  legacyPipelines: FactoryLane[];
};

/** One decision record stored in the previous format, the item reporting it, and whether `--fix` can rewrite it
 * into a record the store still keeps. */
type LegacyDecision = { id: string; item: DoctorItem; rewritable: boolean };

/** Whether a stored decision record already carries the current brief and question shape. */
function currentDecisionFormat(record: Record<string, unknown>): boolean {
  return typeof record["whatChanged"] === "string"
    && typeof record["whyBlocked"] === "string"
    && typeof record["recommendation"] === "string"
    && Array.isArray(record["questions"])
    && record["questions"].length > 0;
}

/** A decision stored in the previous format: one the store normalizes on read and `--fix` rewrites into the current
 * shape when its stored options survive normalization. Only a record the store itself keeps as a decision is reported;
 * one whose options all normalize away is reported blocked and left to the operator rather than rewritten empty. */
function legacyDecisionRecord(value: unknown): LegacyDecision | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record["id"] !== "string" || record["id"] === "") return undefined;
  if (typeof record["laneId"] !== "string" || typeof record["status"] !== "string") return undefined;
  if (!Array.isArray(record["options"]) || record["options"].length === 0) return undefined;
  if (currentDecisionFormat(record)) return undefined;
  const id = record["id"];
  const impact = typeof record["impact"] === "object" && record["impact"] !== null && !Array.isArray(record["impact"])
    ? record["impact"] as Record<string, unknown>
    : {};
  const headline = typeof impact["headline"] === "string" && impact["headline"].trim() !== "" ? impact["headline"] : id;
  // A record whose options all normalize away would be written with an empty option list, which the store drops on
  // the next read: --fix leaves it to the operator instead of losing the decision.
  const rewritable = normalizeDecision(record).options.length > 0;
  return {
    id,
    rewritable,
    item: {
      id: `legacy-decision:${id}`,
      label: `${headline} (${id})`,
      status: rewritable ? "issue" : "blocked",
      detail: rewritable
        ? "stored in the previous decision format: --fix rewrites it into the current brief, question and preview shape (the ledger is backed up first)"
        : "stored in the previous decision format with no usable option; --fix leaves it untouched for the operator to fix by hand",
    },
  };
}

type LedgerRead = {
  problem?: LedgerProblem;
  state?: FactoryState;
  legacy: LegacyDecision[];
};

async function readLedger(file: string): Promise<LedgerRead> {
  let source: string;
  try {
    source = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { legacy: [] };
    // An unreadable file is not one to rename aside: its permissions or ownership are the operator's to fix first.
    return { problem: { status: "blocked", detail: `the ledger could not be read: ${message(error)}` }, legacy: [] };
  }
  const reading = classifyFactoryLedger(source);
  if (reading.kind === "unreadable") return { problem: { status: "issue", detail: `the ledger ${reading.reason}` }, legacy: [] };
  if (reading.kind === "unknown-version") {
    const written = reading.version === undefined ? "no version field" : `format version ${JSON.stringify(reading.version)}`;
    return {
      problem: {
        status: "issue",
        detail: `the ledger carries ${written}, and this HUI reads format version ${FACTORY_STATE_VERSION}`,
      },
      legacy: [],
    };
  }
  const raw = JSON.parse(source) as Record<string, unknown>;
  const legacy = (Array.isArray(raw["decisions"]) ? raw["decisions"] : []).flatMap((value) => {
    const found = legacyDecisionRecord(value);
    return found ? [found] : [];
  });
  return { state: parseFactoryState(source), legacy };
}

/** What a `guard.json` settle-guard file this build cannot read looks like, and whether `--fix` may move it aside. */
async function readGuard(file: string): Promise<LedgerProblem | undefined> {
  let source: string;
  try {
    source = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    return { status: "blocked", detail: `the settle-guard file could not be read: ${message(error)}` };
  }
  const reading = classifyFactoryGuard(source);
  if (reading.kind === "unreadable") return { status: "issue", detail: `the settle-guard file ${reading.reason}` };
  if (reading.kind === "unknown-version") {
    const written = reading.version === undefined ? "no version field" : `format version ${JSON.stringify(reading.version)}`;
    return {
      status: "issue",
      detail: `the settle-guard file carries ${written}, and this HUI reads format version ${FACTORY_GUARD_VERSION}`,
    };
  }
  return undefined;
}

/** What `watchers.json` holds before analysis, or why it cannot be rewritten at all. */
type WatchersSnapshot = {
  exists: boolean;
  document?: Record<string, unknown>;
  records?: unknown[];
  problem?: string;
};

async function readWatchers(file: string): Promise<WatchersSnapshot> {
  let source: string;
  try {
    source = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { exists: false };
    return { exists: true, problem: `the watcher registry could not be read: ${message(error)}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    return { exists: true, problem: `the watcher registry is not valid JSON: ${message(error)}` };
  }
  if (!isRecord(parsed) || typeof parsed["version"] !== "number" || !Array.isArray(parsed["watchers"])) {
    return { exists: true, problem: "the watcher registry does not have the expected `{ version, watchers: [...] }` shape" };
  }
  return { exists: true, document: parsed, records: parsed["watchers"] as unknown[] };
}

/** One shepherd watcher whose recorded command is not what this HUI produces today, and the issue `--fix` rewrites. */
type BrokenWatcher = {
  index: number;
  id: string;
  target: string;
  expected: string;
  lane?: FactoryLane;
  item: DoctorItem;
};

/** One shepherd watcher whose pull request names no lane still in hand, and the issue `--fix` removes. */
type OrphanWatcher = {
  index: number;
  id: string;
  target: string;
  lane?: FactoryLane;
  record: Record<string, unknown>;
  item: DoctorItem;
};

/** What the watcher registry holds for the operator, and what `--fix` can repair or remove. */
type WatcherInspection = {
  items: DoctorItem[];
  broken: BrokenWatcher[];
  orphans: OrphanWatcher[];
  registryProblem?: DoctorItem;
  blocked: DoctorItem[];
  document?: Record<string, unknown>;
  records?: unknown[];
  notes: string[];
};

function laneName(lane: FactoryLane): string {
  return lane.title && lane.title !== lane.id ? `${lane.title} (${lane.id})` : lane.id;
}

function watcherLabel(id: string, target: string, lane?: FactoryLane): string {
  const url = target === "" ? "(no pull request target)" : target;
  return `${url} — shepherd watcher ${id}${lane !== undefined ? ` (lane ${laneName(lane)})` : ""}`;
}

function brokenWatcherItem(id: string, target: string, lane?: FactoryLane): DoctorItem {
  const owner = lane !== undefined ? ` on lane ${laneName(lane)}` : "";
  return {
    id: `watcher:${id}`,
    label: watcherLabel(id, target, lane),
    status: "issue",
    detail: `the shepherd watcher for ${target}${owner} runs a command this HUI cannot run (its recorded command is neither of the commands this HUI produces today); --fix rewrites its command to the baseline form in watchers.json while the gateway is stopped`,
  };
}

function orphanWatcherItem(id: string, target: string, lane?: FactoryLane): DoctorItem {
  const ended = lane === undefined
    ? `no lane in the factory ledger names pull request ${target}, so the lane is gone`
    : `lane ${laneName(lane)} is ${lane.status}, so the lane ended`;
  return {
    id: `watcher:${id}`,
    label: watcherLabel(id, target, lane),
    status: "issue",
    detail: `${ended} and the shepherd watcher is still registered; --fix removes the watcher record from watchers.json and deletes only its own log, script and exit files`,
  };
}

function watcherNotes(watchers: WatcherInspection): string[] {
  const notes: string[] = [];
  if (watchers.broken.length > 0) {
    notes.push("A shepherd watcher whose recorded command is neither of the commands this HUI produces today runs a command this HUI cannot run; --fix rewrites its command to the baseline form in watchers.json while the gateway is stopped and once any state file that has to be moved aside is out of the way, keeping every other field and watcher record as it was.");
  }
  if (watchers.orphans.length > 0) {
    notes.push("A shepherd watcher whose pull request belongs to a lane that ended or is gone is still registered; --fix removes that record from watchers.json and deletes only its own log, script and exit files, never anything else, once any state file that has to be moved aside is out of the way.");
  }
  if (watchers.registryProblem !== undefined) {
    notes.push("The watcher registry cannot be read, parsed or is not shaped `{ version, watchers: [...] }`; --fix leaves it untouched for the operator to repair.");
  }
  if (watchers.blocked.length > 0) {
    notes.push("A shepherd watcher whose target is not an https GitHub pull request URL, or whose record has no id, cannot be given a command; --fix leaves it for the operator to repair or remove.");
  }
  return notes;
}

function inspectWatchers(
  snapshot: WatchersSnapshot,
  orphanState: Pick<FactoryState, "lanes" | "artifacts"> | undefined,
  file: string,
): WatcherInspection {
  if (!snapshot.exists) return { items: [], broken: [], orphans: [], blocked: [], notes: [] };
  if (snapshot.problem !== undefined) {
    const item: DoctorItem = { id: "watchers", label: file, status: "blocked", detail: snapshot.problem };
    const inspection: WatcherInspection = {
      items: [item],
      broken: [],
      orphans: [],
      registryProblem: item,
      blocked: [],
      notes: [],
    };
    return { ...inspection, notes: watcherNotes(inspection) };
  }
  const document = snapshot.document!;
  const records = snapshot.records!;
  const items: DoctorItem[] = [];
  const broken: BrokenWatcher[] = [];
  const orphans: OrphanWatcher[] = [];
  const blocked: DoctorItem[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!isRecord(record)) continue;
    const purpose = typeof record["purpose"] === "string" ? record["purpose"] : undefined;
    if (purpose === undefined || !isShepherdWatcher({ purpose })) continue;
    const id = typeof record["id"] === "string" && record["id"] !== "" ? record["id"] : undefined;
    const target = typeof record["target"] === "string" ? record["target"].trim() : "";
    const lane = orphanState !== undefined && id !== undefined ? laneWithPullRequest(orphanState, target) : undefined;
    if (id === undefined) {
      const item: DoctorItem = {
        id: `watcher:${index}`,
        label: `${target === "" ? "(no pull request target)" : target} — shepherd watcher without an id`,
        status: "blocked",
        detail: "a shepherd watcher record has no id, so its command and files cannot be identified; repair would need a decision doctor cannot make",
      };
      blocked.push(item);
      items.push(item);
      continue;
    }
    let expected: string;
    try {
      expected = shepherdCommand(target);
    } catch (error) {
      if (!(error instanceof ShepherdInputError)) throw error;
      const item: DoctorItem = {
        id: `watcher:${id}`,
        label: watcherLabel(id, target, lane),
        status: "blocked",
        detail: `the shepherd watcher's target ${target === "" ? "is empty" : JSON.stringify(target)} is not an https GitHub pull request URL, so no command can be built for it; repair would need a decision doctor cannot make`,
      };
      blocked.push(item);
      items.push(item);
      continue;
    }
    if (orphanState !== undefined && (lane === undefined || isTerminalLaneStatus(lane.status))) {
      const item = orphanWatcherItem(id, target, lane);
      orphans.push({ index, id, target, lane, record, item });
      items.push(item);
      continue;
    }
    const command = typeof record["command"] === "string" ? record["command"] : "";
    if (!isCurrentShepherdCommand(target, command)) {
      const item = brokenWatcherItem(id, target, lane);
      broken.push({ index, id, target, expected, lane, item });
      items.push(item);
    }
  }
  const inspection: WatcherInspection = { items, broken, orphans, blocked, document, records, notes: [] };
  return { ...inspection, notes: watcherNotes(inspection) };
}

async function leftovers(state: FactoryState): Promise<Leftovers> {
  const lanes = new Map(state.lanes.map((lane) => [lane.id, lane]));
  const missing: Leftovers["missing"] = [];
  const legacyPipelines: FactoryLane[] = [];
  for (const lane of state.lanes) {
    if (!LANES_IN_HAND.includes(lane.status)) continue;
    // Only the exact previous built-in snapshots are reported: a custom pipeline named `default-sdlc` is the operator's.
    if (isLegacyBuiltinPipeline(lane.pipeline)) legacyPipelines.push(lane);
    const worktree = lane.worktree;
    if (worktree === undefined) continue;
    const there = await access(worktree.path).then(() => true, () => false);
    if (!there) missing.push({ lane, path: worktree.path });
  }
  const cards: Leftovers["cards"] = [];
  for (const decision of state.decisions) {
    if (decision.status !== "open") continue;
    const lane = lanes.get(decision.laneId);
    // A missing lane, or one that has closed: nothing the card is answered with can put work back.
    if (lane !== undefined && lane.status !== "closed") continue;
    cards.push({ decision, lane });
  }
  return { missing, cards, pendingDrafts: state.drafts.filter((draft) => draft.status === "pending").length, legacyPipelines };
}

const missingItem = (entry: Leftovers["missing"][number]): DoctorItem => ({
  id: `worktree:${entry.lane.id}`,
  label: `${entry.lane.title || entry.lane.id} — worktree ${entry.path}`,
  status: "blocked",
  detail: `the lane is ${entry.lane.status} and its recorded worktree checkout is gone; close the lane or restore the checkout`,
});

const cardItem = (entry: Leftovers["cards"][number]): DoctorItem => ({
  id: `decision:${entry.decision.id}`,
  label: `${entry.decision.impact.headline || entry.decision.id} (${entry.decision.kind}, lane ${entry.decision.laneId})`,
  status: "blocked",
  detail: entry.lane
    ? `lane ${entry.lane.id} is closed, so the card can put nothing back to work; answering it records the answer and nothing else`
    : `lane ${entry.decision.laneId} is no longer in the ledger, so the card cannot be answered at all; drop it while the gateway is stopped`,
});

/** One lane still in hand whose stored pipeline is exactly a previous built-in `default-sdlc` snapshot. */
const legacyPipelineItem = (lane: FactoryLane): DoctorItem => ({
  id: `legacy-pipeline:${lane.id}`,
  label: `${laneName(lane)} — pipeline ${DEFAULT_PIPELINE_NAME}`,
  status: "issue",
  detail: "the lane still carries a previous built-in `default-sdlc` snapshot, from before the early-stage and shepherd retry loops, so a failed attempt cannot use its budget; --fix upgrades the lane's stored pipeline to the current built-in in factory.json, copying the ledger aside first",
});

/** The files a ledger problem leaves behind, in the order the one sentence a clean run states. */
function ledgerSummaryParts(legacy: number, found: Leftovers): string[] {
  return [
    legacy ? `${plural(legacy, "decision")} stored in the previous format` : "",
    found.legacyPipelines.length ? `${plural(found.legacyPipelines.length, "lane")} on the previous built-in pipeline` : "",
    found.missing.length ? `${plural(found.missing.length, "lane")} whose worktree is gone` : "",
    found.cards.length ? `${plural(found.cards.length, "open card")} for a closed or missing lane` : "",
  ].filter(Boolean);
}

function watcherSummaryParts(watchers: WatcherInspection): string[] {
  const parts: string[] = [];
  if (watchers.registryProblem !== undefined) parts.push("the watcher registry cannot be read by this HUI");
  if (watchers.blocked.length > 0) parts.push(`${plural(watchers.blocked.length, "shepherd watcher")} whose target doctor cannot repair`);
  if (watchers.orphans.length > 0) parts.push(`${plural(watchers.orphans.length, "shepherd watcher")} for a lane that ended or is gone`);
  if (watchers.broken.length > 0) parts.push(`${plural(watchers.broken.length, "shepherd watcher")} running a command this HUI cannot run`);
  return parts;
}

function summaryOf(legacy: number, found: Leftovers, watchers: WatcherInspection): string {
  const parts = [...ledgerSummaryParts(legacy, found), ...watcherSummaryParts(watchers)];
  return parts.length ? parts.join(", ") : "no unreadable ledger, no lane missing its checkout and no card for a closed or missing lane";
}

function draftNote(count: number): string[] {
  if (count === 0) return [];
  return [`${plural(count, "pending draft")} waiting for the operator to confirm ${count === 1 ? "it" : "them"} into a lane.`];
}

/** A backup name free on disk: `<file>.<kind>-<timestamp>`, and the next numeric suffix when that name is taken. */
async function backupPath(file: string, kind: "corrupt" | "backup"): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const target = attempt === 0 ? `${file}.${kind}-${stamp}` : `${file}.${kind}-${stamp}-${attempt}`;
    const taken = await access(target).then(() => true, () => false);
    if (!taken) return target;
  }
  throw new Error(`every backup name beside ${file} was taken`);
}

type Inspection = {
  result: DoctorResult;
  problem?: LedgerProblem;
  legacy: LegacyDecision[];
  guard?: LedgerProblem;
  watchers: WatcherInspection;
  /** Lanes still in hand whose stored pipeline is a previous built-in, which `--fix` may upgrade. */
  legacyPipelines: FactoryLane[];
};

export type FactoryDoctorOptions = {
  /** The ledger file to report on (`FACTORY_STATE_FILE`). */
  file?: string;
  /** The settle-guard file to report on (`FACTORY_GUARD_FILE`, or sibling `guard.json` when `file` is overridden). */
  guardFile?: string;
  /** The watcher registry to report on (`WATCHERS_FILE`). */
  watchersFile?: string;
  /** The directory holding each watcher's generated log, script and exit files (`WATCHER_LOG_DIR`). */
  watcherLogDir?: string;
};

export function createFactoryCheck(options: FactoryDoctorOptions = {}): DoctorCheck {
  const file = options.file ?? FACTORY_STATE_FILE;
  const guardFile = options.guardFile ?? (options.file ? join(dirname(options.file), "guard.json") : FACTORY_GUARD_FILE);
  const watchersFile = options.watchersFile ?? WATCHERS_FILE;
  const watcherLogDir = options.watcherLogDir ?? WATCHER_LOG_DIR;
  const guardItem = (problem: LedgerProblem): DoctorItem => ({ id: "guard", label: guardFile, status: problem.status, detail: problem.detail });

  /** The files inside `watcherLogDir` that belong to one orphaned watcher: its recorded log when that sits directly
   *  inside the watcher log directory with the expected `<id>.log` name, plus its own `<id>.sh` and `<id>.exit`. */
  function watcherOwnedFiles(id: string, record: Record<string, unknown>): string[] {
    const files: string[] = [];
    const logPath = typeof record["logPath"] === "string" ? record["logPath"] : "";
    if (logPath !== "") {
      const resolved = resolve(logPath);
      if (dirname(resolved) === resolve(watcherLogDir) && basename(resolved) === `${id}.log`) files.push(logPath);
    }
    const safeId = id !== "" && id === basename(id) && !id.includes("\\") && id !== "." && id !== "..";
    if (safeId) files.push(join(watcherLogDir, `${id}.sh`), join(watcherLogDir, `${id}.exit`));
    return files;
  }

  async function inspectOnce(): Promise<Inspection> {
    const [{ problem, state, legacy }, guard, watcherSnapshot] = await Promise.all([
      readLedger(file),
      readGuard(guardFile),
      readWatchers(watchersFile),
    ]);
    const orphanState: Pick<FactoryState, "lanes" | "artifacts"> | undefined = problem === undefined
      ? (state ?? { lanes: [], artifacts: [] })
      : undefined;
    const watchers = inspectWatchers(watcherSnapshot, orphanState, watchersFile);
    if (problem !== undefined) {
      const items: DoctorItem[] = [{ id: "ledger", label: file, status: problem.status, detail: problem.detail }];
      if (guard !== undefined) items.push(guardItem(guard));
      items.push(...watchers.items);
      const base = problem.status === "blocked" ? "the factory ledger could not be read" : "the factory ledger cannot be read by this HUI";
      const watcherParts = watcherSummaryParts(watchers);
      return {
        problem,
        guard,
        legacy: [],
        watchers,
        legacyPipelines: [],
        result: {
          id: ID,
          title: TITLE,
          status: "issue",
          summary: watcherParts.length > 0 ? `${base}, ${watcherParts.join(", ")}` : base,
          items,
          notes: [...NOTES, ...watchers.notes],
        },
      };
    }
    const found: Leftovers = state === undefined
      ? { missing: [], cards: [], pendingDrafts: 0, legacyPipelines: [] }
      : await leftovers(state);
    const items: DoctorItem[] = [
      ...(guard !== undefined ? [guardItem(guard)] : []),
      ...legacy.map((each) => each.item),
      ...found.legacyPipelines.map(legacyPipelineItem),
      ...found.missing.map(missingItem),
      ...found.cards.map(cardItem),
      ...watchers.items,
    ];
    const guardOnly = guard !== undefined
      && legacy.length === 0
      && found.legacyPipelines.length === 0
      && found.missing.length === 0
      && found.cards.length === 0
      && watchers.items.length === 0;
    return {
      guard,
      legacy,
      watchers,
      legacyPipelines: found.legacyPipelines,
      result: {
        id: ID,
        title: TITLE,
        status: items.length ? "issue" : "ok",
        summary: guardOnly ? "the factory settle-guard file cannot be read by this HUI" : summaryOf(legacy.length, found, watchers),
        items,
        notes: [
          ...(legacy.some((each) => each.rewritable)
            ? ["A decision written by the previous format is normalized on read; --fix rewrites each stored record into the current brief, question and preview shape after copying the ledger aside, while the gateway is stopped."]
            : []),
          ...(legacy.some((each) => !each.rewritable)
            ? ["A decision stored in the previous format with no usable option cannot be rewritten without losing it; --fix leaves it untouched for the operator."]
            : []),
          ...(found.legacyPipelines.length > 0
            ? ["A lane still in hand whose stored pipeline is exactly a previous built-in `default-sdlc` snapshot cannot use the current early-stage or shepherd retry loops; --fix upgrades that stored pipeline to the current built-in after copying the ledger aside, while the gateway is stopped, and leaves every other pipeline — a custom one named `default-sdlc` included — untouched."]
            : []),
          ...watchers.notes,
          ...(items.length ? NOTES : []),
          ...draftNote(found.pendingDrafts),
        ],
      },
    };
  }

  async function report(): Promise<DoctorResult> {
    return (await inspectOnce()).result;
  }

  /** Move one unreadable state file (the ledger or the settle-guard file) aside, returning the item `--fix` reports
   * for it and whether the rename failed. */
  async function moveFileAside(id: string, target: string, problem: LedgerProblem): Promise<{ item: DoctorItem; failed: boolean }> {
    try {
      const kept = await backupPath(target, "corrupt");
      await rename(target, kept);
      return {
        failed: false,
        item: { id, label: target, status: "fixed", detail: `${problem.detail}; kept as ${basename(kept)}` },
      };
    } catch (error) {
      return {
        failed: true,
        item: { id, label: target, status: "failed", detail: `${problem.detail}; moving it aside failed: ${message(error)}` },
      };
    }
  }

  /**
   * Rewrite a ledger that holds decisions in the previous format or lanes still in hand on a previous built-in
   * pipeline: one backup copy of the ledger is made first, then both rewrites land in one atomic write with mode 0600.
   * Only the ledger's own decision records and the named lanes' pipelines change; every other record is written back
   * as it was. A rewrite that fails touches nothing and reports every target as failed.
   */
  async function writeLedgerRewrite(
    targets: readonly LegacyDecision[],
    legacyPipelines: readonly FactoryLane[],
  ): Promise<{ items: DoctorItem[]; backup?: string; failed: boolean; decisionsRewritten: number; lanesUpgraded: number }> {
    let backup = "";
    const temporary = `${file}.${process.pid}-doctor.tmp`;
    try {
      backup = await backupPath(file, "backup");
      await copyFile(file, backup);
      const raw = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
      const decisions = (Array.isArray(raw["decisions"]) ? raw["decisions"] : []).map((value) => {
        const legacy = legacyDecisionRecord(value);
        return legacy === undefined || !legacy.rewritable ? value : normalizeDecision(value as Record<string, unknown>);
      });
      const upgradeIds = new Set(legacyPipelines.map((lane) => lane.id));
      const lanes = Array.isArray(raw["lanes"])
        ? raw["lanes"].map((value) => {
          if (!isRecord(value) || typeof value["id"] !== "string" || !upgradeIds.has(value["id"])) return value;
          const upgraded = upgradeLegacyBuiltinPipeline(value["pipeline"]);
          return upgraded === undefined ? value : { ...value, pipeline: upgraded };
        })
        : raw["lanes"];
      await writeFile(temporary, `${JSON.stringify({ ...raw, decisions, lanes }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      // An orphaned temp file from a crashed run may already exist with wider permissions: writeFile's mode only
      // applies on creation, so the mode is set explicitly before the rename puts it in place as the ledger.
      await chmod(temporary, 0o600);
      await rename(temporary, file);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      const detail = message(error);
      return {
        failed: true,
        decisionsRewritten: 0,
        lanesUpgraded: 0,
        items: [
          ...targets.map((each) => ({
            ...each.item,
            status: "failed" as const,
            detail: `${each.item.detail}; rewriting failed: ${detail}`,
          })),
          ...legacyPipelines.map((lane) => {
            const item = legacyPipelineItem(lane);
            return {
              ...item,
              status: "failed" as const,
              detail: `${item.detail}; rewriting failed: ${detail}`,
            };
          }),
        ],
      };
    }
    return {
      failed: false,
      backup,
      decisionsRewritten: targets.length,
      lanesUpgraded: legacyPipelines.length,
      items: [
        ...targets.map((each) => ({
          ...each.item,
          status: "fixed" as const,
          detail: `rewrote the decision into the current brief, question and preview shape; the previous ledger is kept as ${basename(backup)}`,
        })),
        ...legacyPipelines.map((lane) => ({
          ...legacyPipelineItem(lane),
          status: "fixed" as const,
          detail: `upgraded the lane's stored pipeline to the current built-in \`${DEFAULT_PIPELINE_NAME}\`, whose shepherd stage loops back to implement; the previous ledger is kept as ${basename(backup)}`,
        })),
      ],
    };
  }

  /** Rewrite broken shepherd commands and remove orphaned watcher records in `watchers.json`, deleting each removed
   * watcher's own generated files first: a record is only dropped once its files are gone, so a deletion that fails
   * leaves the record in the registry for a rerun to retry. */
  async function writeWatcherRepairs(
    broken: readonly BrokenWatcher[],
    orphans: readonly OrphanWatcher[],
    document: Record<string, unknown>,
    records: readonly unknown[],
  ): Promise<{ items: DoctorItem[]; failed: boolean; brokenFixed: number; orphansRemoved: number }> {
    // Delete the orphaned watchers' generated files before touching watchers.json: a record whose files could not be
    // deleted stays in the registry, so a rerun sees the orphan again instead of reporting it fixed over leftovers.
    const deletions = new Map<number, { deleted: string[]; failure?: string }>();
    for (const each of orphans) {
      const deleted: string[] = [];
      let failure: string | undefined;
      for (const owned of watcherOwnedFiles(each.id, each.record)) {
        const there = await access(owned).then(() => true, () => false);
        if (!there) continue;
        try {
          await rm(owned);
          deleted.push(owned);
        } catch (error) {
          failure = `deleting ${owned} failed: ${message(error)}`;
          break;
        }
      }
      deletions.set(each.index, { deleted, ...(failure !== undefined ? { failure } : {}) });
    }
    const removed = new Set(orphans.filter((each) => deletions.get(each.index)?.failure === undefined).map((each) => each.index));
    const commands = new Map(broken.map((each) => [each.index, each.expected]));
    const nextRecords = records.flatMap((record, index) => {
      if (removed.has(index)) return [];
      const command = commands.get(index);
      return command !== undefined && isRecord(record) ? [{ ...record, command }] : [record];
    });
    let writeFailure: string | undefined;
    if (removed.size > 0 || broken.length > 0) {
      const temporary = `${watchersFile}.${process.pid}-doctor.tmp`;
      try {
        const next = { ...document, watchers: nextRecords };
        await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
        await chmod(temporary, 0o600);
        await rename(temporary, watchersFile);
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => undefined);
        writeFailure = message(error);
      }
    }
    const items: DoctorItem[] = [];
    let failed = false;
    let orphansRemoved = 0;
    for (const each of broken) {
      if (writeFailure !== undefined) {
        failed = true;
        items.push({
          ...each.item,
          status: "failed",
          detail: `${each.item.detail}; rewriting watchers.json failed: ${writeFailure}`,
        });
        continue;
      }
      items.push({
        ...each.item,
        status: "fixed",
        detail: `rewrote the shepherd watcher's command in watchers.json to the baseline command this HUI produces today for ${each.target}; doctor stops no process, so a watcher that outlived the gateway keeps running the script it started and the rewritten command takes effect when the watcher next starts`,
      });
    }
    for (const each of orphans) {
      const deletion = deletions.get(each.index)!;
      const deletedText = deletion.deleted.length > 0 ? deletion.deleted.join(", ") : "no generated files (none were present)";
      if (deletion.failure !== undefined) {
        failed = true;
        items.push({
          ...each.item,
          status: "failed",
          detail: `deleted ${deletedText}, but ${deletion.failure}; the shepherd watcher record is left in watchers.json so the next run retries`,
        });
        continue;
      }
      if (writeFailure !== undefined) {
        failed = true;
        items.push({
          ...each.item,
          status: "failed",
          detail: `deleted ${deletedText}, but rewriting watchers.json failed: ${writeFailure}; the shepherd watcher record is still in watchers.json`,
        });
        continue;
      }
      orphansRemoved += 1;
      items.push({
        ...each.item,
        status: "fixed",
        detail: `removed the shepherd watcher record from watchers.json and deleted ${deletedText}`,
      });
    }
    return { failed, items, brokenFixed: writeFailure !== undefined ? 0 : broken.length, orphansRemoved };
  }

  return {
    id: ID,
    title: TITLE,
    inspect: report,
    async fix() {
      const before = await inspectOnce();
      // Only a ledger or settle-guard file --fix may move aside is renamed; a readable ledger's leftovers are the
      // operator's decisions, and a file that cannot be opened is the operator's to make readable.
      const movedItems: DoctorItem[] = [];
      let failed = false;
      if (before.problem?.status === "issue") {
        const moved = await moveFileAside("ledger", file, before.problem);
        failed ||= moved.failed;
        movedItems.push(moved.item);
      }
      if (before.guard?.status === "issue") {
        const moved = await moveFileAside("guard", guardFile, before.guard);
        failed ||= moved.failed;
        movedItems.push(moved.item);
      }
      if (movedItems.length > 0) {
        // The ledger could not be read, so orphan detection is impossible; watcher repairs wait for the next run.
        const remaining = before.watchers.items;
        return {
          id: ID,
          title: TITLE,
          status: failed || remaining.length > 0 ? "issue" : "fixed",
          summary: failed
            ? "the factory state file could not be moved aside"
            : remaining.length > 0
              ? "moved the unreadable factory state file aside; watcher registry repairs wait for the next run"
              : "moved the unreadable factory state file aside",
          items: [...movedItems, ...remaining],
          notes: [
            ...NOTES,
            "Watcher repairs were not attempted in this run because the factory ledger or settle-guard file had to be moved aside first; run hui doctor --fix again for the watcher registry.",
          ],
        };
      }
      const legacyTargets = before.problem === undefined ? before.legacy.filter((each) => each.rewritable) : [];
      const legacyPipelines = before.problem === undefined ? before.legacyPipelines : [];
      const broken = before.watchers.broken;
      const orphans = before.watchers.orphans;
      if (legacyTargets.length === 0 && legacyPipelines.length === 0 && broken.length === 0 && orphans.length === 0) return before.result;

      const legacy = legacyTargets.length > 0 || legacyPipelines.length > 0
        ? await writeLedgerRewrite(legacyTargets, legacyPipelines)
        : undefined;
      const watchers = broken.length > 0 || orphans.length > 0
        ? await writeWatcherRepairs(broken, orphans, before.watchers.document ?? {}, before.watchers.records ?? [])
        : undefined;
      const produced = [...(legacy?.items ?? []), ...(watchers?.items ?? [])];
      const failedIds = new Set(produced.filter((item) => item.status === "failed").map((item) => item.id));
      const after = await inspectOnce();
      const remaining = after.result.items.filter((item) => !failedIds.has(item.id));
      const anyFailed = Boolean(legacy?.failed) || Boolean(watchers?.failed) || produced.some((item) => item.status === "failed");
      const done: string[] = [];
      if (legacy !== undefined && !legacy.failed && legacy.decisionsRewritten > 0) done.push(`rewrote ${plural(legacy.decisionsRewritten, "legacy decision")} into the current shape`);
      if (legacy !== undefined && !legacy.failed && legacy.lanesUpgraded > 0) done.push(`upgraded ${plural(legacy.lanesUpgraded, "lane")} to the current built-in pipeline`);
      if (watchers !== undefined && watchers.brokenFixed > 0) done.push(`rewrote the command of ${plural(watchers.brokenFixed, "shepherd watcher")}`);
      if (watchers !== undefined && watchers.orphansRemoved > 0) done.push(`removed ${plural(watchers.orphansRemoved, "orphaned shepherd watcher")} from watchers.json`);
      const fixNotes: string[] = [];
      if (legacy?.backup !== undefined) fixNotes.push(`Ledger backup: ${legacy.backup}`);
      if (legacy !== undefined && legacy.lanesUpgraded > 0) {
        fixNotes.push(`Upgraded the stored pipeline of ${plural(legacy.lanesUpgraded, "lane")} from the previous built-in \`${DEFAULT_PIPELINE_NAME}\` to the current built-in in factory.json; every other pipeline — a custom one named \`${DEFAULT_PIPELINE_NAME}\` included — and every other record is as it was.`);
      }
      if (watchers !== undefined && watchers.brokenFixed > 0) {
        fixNotes.push(`Rewrote ${plural(watchers.brokenFixed, "shepherd watcher command")} in watchers.json to the baseline command this HUI produces today; every other field and watcher record is as it was.`);
      }
      if (watchers !== undefined && watchers.orphansRemoved > 0) {
        fixNotes.push(`Removed ${plural(watchers.orphansRemoved, "orphaned shepherd watcher record")} from watchers.json and deleted only each watcher's own log, script and exit files.`);
      }
      return {
        id: ID,
        title: TITLE,
        status: anyFailed || remaining.length > 0 ? "issue" : "fixed",
        summary: anyFailed
          ? (remaining.length > 0 ? after.result.summary : "some factory state repairs failed")
          : remaining.length > 0
            ? after.result.summary
            : done.join(", "),
        items: [...produced, ...remaining],
        notes: [...after.result.notes, ...fixNotes],
      };
    },
  };
}

export const factoryCheck: DoctorCheck = createFactoryCheck();
