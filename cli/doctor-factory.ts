/**
 * `hui doctor`: the state the Software Factory leaves behind under `FACTORY_DIR` (`~/.hui/factory`, `HUI_FACTORY_DIR`
 * replaces it). Four things are reported: a `factory.json` ledger this build cannot parse or does not know the version
 * of; a lane still in hand whose recorded worktree checkout is gone from disk; a Decision Inbox card still open for a
 * lane that is closed or no longer in the ledger; and drafts nobody confirmed yet, which are history waiting on the
 * operator rather than a problem and are a note only.
 *
 * `inspect` only reads, so a report is safe while a gateway runs. `--fix` does exactly one thing: it moves a ledger
 * this build cannot parse or does not know the version of aside as a sibling `factory.json.corrupt-<timestamp>` — a
 * rename, so nothing is deleted and the next gateway start writes a fresh document. Everything else is the operator's:
 * a lane whose checkout is gone and a card whose lane is closed or missing are reported as `blocked` with what can be
 * done about them, and this check never removes a lane record, a worktree or a card.
 */
import { access, readFile, rename } from "node:fs/promises";
import { basename } from "node:path";

import { FACTORY_STATE_FILE } from "../server/paths.ts";
import { classifyFactoryLedger, parseFactoryState } from "../server/factory/store.ts";
import { FACTORY_STATE_VERSION } from "../server/factory/state-machine.ts";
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

async function readLedger(file: string): Promise<{ problem?: LedgerProblem; state?: FactoryState }> {
  let source: string;
  try {
    source = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    // An unreadable file is not one to rename aside: its permissions or ownership are the operator's to fix first.
    return { problem: { status: "blocked", detail: `the ledger could not be read: ${message(error)}` } };
  }
  const reading = classifyFactoryLedger(source);
  if (reading.kind === "unreadable") return { problem: { status: "issue", detail: `the ledger ${reading.reason}` } };
  if (reading.kind === "unknown-version") {
    const written = reading.version === undefined ? "no version field" : `format version ${JSON.stringify(reading.version)}`;
    return {
      problem: {
        status: "issue",
        detail: `the ledger carries ${written}, and this HUI reads format version ${FACTORY_STATE_VERSION}`,
      },
    };
  }
  return { state: parseFactoryState(source) };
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
function summaryOf(ledger: boolean, found: Leftovers): string {
  const parts = [
    ledger ? "1 ledger this HUI cannot read" : "",
    found.missing.length ? `${plural(found.missing.length, "lane")} whose worktree is gone` : "",
    found.cards.length ? `${plural(found.cards.length, "open card")} for a closed or missing lane` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "no unreadable ledger, no lane missing its checkout and no card for a closed or missing lane";
}

function draftNote(count: number): string[] {
  if (count === 0) return [];
  return [`${plural(count, "pending draft")} waiting for the operator to confirm ${count === 1 ? "it" : "them"} into a lane.`];
}

/** A backup name free on disk: `<file>.corrupt-<timestamp>`, and the next numeric suffix when that name is taken. */
async function backupPath(file: string): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const target = attempt === 0 ? `${file}.corrupt-${stamp}` : `${file}.corrupt-${stamp}-${attempt}`;
    const taken = await access(target).then(() => true, () => false);
    if (!taken) return target;
  }
  throw new Error(`every backup name beside ${file} was taken`);
}

export type FactoryDoctorOptions = {
  /** The ledger file to report on (`FACTORY_STATE_FILE`). */
  file?: string;
};

export function createFactoryCheck(options: FactoryDoctorOptions = {}): DoctorCheck {
  const file = options.file ?? FACTORY_STATE_FILE;

  async function report(): Promise<DoctorResult> {
    const { problem, state } = await readLedger(file);
    if (problem !== undefined) {
      return {
        id: ID,
        title: TITLE,
        status: "issue",
        summary: problem.status === "blocked" ? "the factory ledger could not be read" : "the factory ledger cannot be read by this HUI",
        items: [{ id: "ledger", label: file, status: problem.status, detail: problem.detail }],
        notes: [...NOTES],
      };
    }
    const found: Leftovers = state === undefined
      ? { missing: [], cards: [], pendingDrafts: 0 }
      : await leftovers(state);
    const items = [...found.missing.map(missingItem), ...found.cards.map(cardItem)];
    return {
      id: ID,
      title: TITLE,
      status: items.length ? "issue" : "ok",
      summary: summaryOf(false, found),
      items,
      notes: [...(items.length ? NOTES : []), ...draftNote(found.pendingDrafts)],
    };
  }

  return {
    id: ID,
    title: TITLE,
    inspect: report,
    async fix() {
      const { problem } = await readLedger(file);
      // Only a ledger --fix may move aside is changed; a readable ledger's leftovers are the operator's decisions,
      // and a file that cannot be opened is the operator's to make readable.
      if (problem?.status !== "issue") return report();
      let target: string;
      try {
        target = await backupPath(file);
        await rename(file, target);
      } catch (error) {
        return {
          id: ID,
          title: TITLE,
          status: "issue",
          summary: "the factory ledger could not be moved aside",
          items: [{ id: "ledger", label: file, status: "failed", detail: `${problem.detail}; moving it aside failed: ${message(error)}` }],
          notes: [...NOTES],
        };
      }
      return {
        id: ID,
        title: TITLE,
        status: "fixed",
        summary: "moved the unreadable factory ledger aside",
        items: [{ id: "ledger", label: file, status: "fixed", detail: `${problem.detail}; kept as ${basename(target)}` }],
        notes: [...NOTES],
      };
    },
  };
}

export const factoryCheck: DoctorCheck = createFactoryCheck();
