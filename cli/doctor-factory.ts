/**
 * `hui doctor`: the state the Software Factory leaves behind under `FACTORY_DIR` (`~/.hui/factory`, `HUI_FACTORY_DIR`
 * replaces it). Six things are reported: a `factory.json` ledger this build cannot parse or does not know the version
 * of; a `guard.json` settle-guard file this build cannot parse or does not know the version of; a lane still in hand whose recorded worktree checkout is gone from disk; a Decision Inbox card still open for a
 * lane that is closed or no longer in the ledger; a decision still stored in the previous format rather than the
 * current three-part brief and question shape; and drafts nobody confirmed yet, which are history waiting on the
 * operator rather than a problem and are a note only.
 *
 * `inspect` only reads, so a report is safe while a gateway runs. `--fix` does two things on a readable ledger: it
 * moves a ledger or settle-guard file this build cannot parse or does not know the version of aside as a sibling
 * `factory.json.corrupt-<timestamp>` — a rename, so nothing is deleted and the next gateway start writes a fresh
 * document — and it rewrites a decision stored in the previous format into the current shape through
 * `normalizeDecision`, copying the ledger to a `factory.json.backup-<timestamp>` sibling first (idempotent: a second
 * run leaves the ledger and writes no backup). Everything else is the operator's: a lane whose checkout is gone and a
 * card whose lane is closed or missing are reported as `blocked` with what can be done about them, and this check
 * never removes a lane record, a worktree or a card.
 */
import { access, chmod, copyFile, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { FACTORY_GUARD_FILE, FACTORY_STATE_FILE } from "../server/paths.ts";
import { classifyFactoryLedger, parseFactoryState } from "../server/factory/store.ts";
import { classifyFactoryGuard, FACTORY_GUARD_VERSION } from "../server/factory/guard-store.ts";
import { FACTORY_STATE_VERSION, normalizeDecision } from "../server/factory/state-machine.ts";
import type { FactoryDecision, FactoryLane, FactoryLaneStatus, FactoryState } from "../server/factory/state-machine.ts";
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

async function leftovers(state: FactoryState): Promise<Leftovers> {
  const lanes = new Map(state.lanes.map((lane) => [lane.id, lane]));
  const missing: Leftovers["missing"] = [];
  for (const lane of state.lanes) {
    const worktree = lane.worktree;
    if (worktree === undefined || !LANES_IN_HAND.includes(lane.status)) continue;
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
  return { missing, cards, pendingDrafts: state.drafts.filter((draft) => draft.status === "pending").length };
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

/** The files a ledger problem leaves behind, in the order the one sentence a clean run states. */
function summaryOf(legacy: number, found: Leftovers): string {
  const parts = [
    legacy ? `${plural(legacy, "decision")} stored in the previous format` : "",
    found.missing.length ? `${plural(found.missing.length, "lane")} whose worktree is gone` : "",
    found.cards.length ? `${plural(found.cards.length, "open card")} for a closed or missing lane` : "",
  ].filter(Boolean);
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

type Inspection = { result: DoctorResult; problem?: LedgerProblem; legacy: LegacyDecision[]; guard?: LedgerProblem };

export type FactoryDoctorOptions = {
  /** The ledger file to report on (`FACTORY_STATE_FILE`). */
  file?: string;
  /** The settle-guard file to report on (`FACTORY_GUARD_FILE`, or sibling `guard.json` when `file` is overridden). */
  guardFile?: string;
};

export function createFactoryCheck(options: FactoryDoctorOptions = {}): DoctorCheck {
  const file = options.file ?? FACTORY_STATE_FILE;
  const guardFile = options.guardFile ?? (options.file ? join(dirname(options.file), "guard.json") : FACTORY_GUARD_FILE);
  const guardItem = (problem: LedgerProblem): DoctorItem => ({ id: "guard", label: guardFile, status: problem.status, detail: problem.detail });

  async function inspectOnce(): Promise<Inspection> {
    const [{ problem, state, legacy }, guard] = await Promise.all([readLedger(file), readGuard(guardFile)]);
    if (problem !== undefined) {
      const items: DoctorItem[] = [{ id: "ledger", label: file, status: problem.status, detail: problem.detail }];
      if (guard !== undefined) items.push(guardItem(guard));
      return {
        problem,
        guard,
        legacy: [],
        result: {
          id: ID,
          title: TITLE,
          status: "issue",
          summary: problem.status === "blocked" ? "the factory ledger could not be read" : "the factory ledger cannot be read by this HUI",
          items,
          notes: [...NOTES],
        },
      };
    }
    const found: Leftovers = state === undefined
      ? { missing: [], cards: [], pendingDrafts: 0 }
      : await leftovers(state);
    const items: DoctorItem[] = [
      ...(guard !== undefined ? [guardItem(guard)] : []),
      ...legacy.map((each) => each.item),
      ...found.missing.map(missingItem),
      ...found.cards.map(cardItem),
    ];
    const guardOnly = guard !== undefined && legacy.length === 0 && found.missing.length === 0 && found.cards.length === 0;
    return {
      guard,
      legacy,
      result: {
        id: ID,
        title: TITLE,
        status: items.length ? "issue" : "ok",
        summary: guardOnly ? "the factory settle-guard file cannot be read by this HUI" : summaryOf(legacy.length, found),
        items,
        notes: [
          ...(legacy.some((each) => each.rewritable)
            ? ["A decision written by the previous format is normalized on read; --fix rewrites each stored record into the current brief, question and preview shape after copying the ledger aside, while the gateway is stopped."]
            : []),
          ...(legacy.some((each) => !each.rewritable)
            ? ["A decision stored in the previous format with no usable option cannot be rewritten without losing it; --fix leaves it untouched for the operator."]
            : []),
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

  async function rewriteLegacy(targets: readonly LegacyDecision[]): Promise<DoctorResult> {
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
      await writeFile(temporary, `${JSON.stringify({ ...raw, decisions }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      // An orphaned temp file from a crashed run may already exist with wider permissions: writeFile's mode only
      // applies on creation, so the mode is set explicitly before the rename puts it in place as the ledger.
      await chmod(temporary, 0o600);
      await rename(temporary, file);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      const detail = message(error);
      return {
        id: ID,
        title: TITLE,
        status: "issue",
        summary: "the legacy decisions could not be rewritten",
        items: targets.map((each) => ({
          ...each.item,
          status: "failed",
          detail: `${each.item.detail}; rewriting failed: ${detail}`,
        })),
        notes: [...NOTES],
      };
    }
    const after = await inspectOnce();
    const done: DoctorItem[] = targets.map((each) => ({
      ...each.item,
      status: "fixed",
      detail: `rewrote the decision into the current brief, question and preview shape; the previous ledger is kept as ${basename(backup)}`,
    }));
    return {
      id: ID,
      title: TITLE,
      status: after.result.items.length > 0 ? "issue" : "fixed",
      summary: after.result.items.length > 0
        ? after.result.summary
        : `rewrote ${plural(targets.length, "legacy decision")} into the current shape`,
      items: [...done, ...after.result.items],
      notes: [...after.result.notes, `Ledger backup: ${backup}`],
    };
  }

  return {
    id: ID,
    title: TITLE,
    inspect: report,
    async fix() {
      const before = await inspectOnce();
      // Only a ledger or settle-guard file --fix may move aside is renamed; a readable ledger's leftovers are the
      // operator's decisions, and a file that cannot be opened is the operator's to make readable.
      const fixedItems: DoctorItem[] = [];
      let failed = false;
      if (before.problem?.status === "issue") {
        const moved = await moveFileAside("ledger", file, before.problem);
        failed ||= moved.failed;
        fixedItems.push(moved.item);
      }
      if (before.guard?.status === "issue") {
        const moved = await moveFileAside("guard", guardFile, before.guard);
        failed ||= moved.failed;
        fixedItems.push(moved.item);
      }
      if (fixedItems.length > 0) {
        return {
          id: ID,
          title: TITLE,
          status: failed ? "issue" : "fixed",
          summary: failed ? "the factory state file could not be moved aside" : "moved the unreadable factory state file aside",
          items: fixedItems,
          notes: [...NOTES],
        };
      }
      if (before.problem !== undefined) return before.result;
      const targets = before.legacy.filter((each) => each.rewritable);
      if (targets.length === 0) return before.result;
      return rewriteLegacy(targets);
    },
  };
}

export const factoryCheck: DoctorCheck = createFactoryCheck();
