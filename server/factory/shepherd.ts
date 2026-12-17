/**
 * The Software Factory's `shepherd` glue: one detached HUI watcher per pull request, and what a lane does when the
 * pull request merges or closes.
 *
 * `ensureShepherdWatcher` keeps exactly one watcher of the lane's leader conversation on each pull request URL: a
 * live one is left alone, a dead or stopped one is re-armed through the watcher service's own `restart` (which
 * re-runs the recorded command and clears the stop), and none is started with `{ action: "start", …, keepRunning:
 * true }`, so the watcher survives the gateway and starts again when its process dies. A watcher whose command
 * settled — it reported the pull request merged or closed — is left alone: there is nothing left to watch, and
 * restarting it would only wait on a pull request that is already done. `shepherdCommand` builds the `/bin/sh`
 * one-liner that does the waiting: it reads `gh pr view <url> --json state`, exits 0 on `MERGED`, exits 1 on
 * `CLOSED`, and exits 2 when `gh` cannot read the pull request at all, so a broken `gh` shows up as a failed watcher
 * instead of spinning forever. Its `sleep` lives in the generated command, never in a test.
 *
 * On a merge, `onPullRequestMerged` closes the lane and cleans its checkout up — with the branch deleted, because the
 * pull request exists. The merged cleanup is the narrow one the Worktrees page already owns: `isMergedCleanupCandidate`
 * approves a managed, merged, unlocked checkout whose sessions are all archived, that is clean and carries no risk,
 * and `riskAcknowledged` decides what an operator's acknowledgement covers. The merged cleanup takes no
 * acknowledgement at all (`parseWorktreeRemoval` refuses one in merged mode), so Factory takes the same stance:
 * anything other than an approved checkout removes nothing and raises a tier-3 card through the injected raiser.
 * The lane close itself is the engine's guarded `closeLane`, injected, so this module never re-implements that guard.
 * A pull request that closes without merging is not the lane ending — merging is the only end — so
 * `onPullRequestClosed` only stops and dismisses the lane's shepherd watcher; the lane stays for the operator.
 *
 * `isShepherdWatcher`, `shepherdSettleOutcome` and `laneWithPullRequest` are the pure rules the gateway's watcher
 * settle hook reads: which settled watchers are Factory shepherds, whether a settle is a merge or a close, and the
 * lane whose recorded `pr` artifact names the watcher's target.
 */
import type { WorktreeRisk, WorktreeRow } from "../api/worktrees.ts";
import type { Watcher, WatcherState } from "../api/watchers.ts";
import { WATCHER_LIMITS } from "../agent-tools/watchers.ts";
import { isMergedCleanupCandidate, riskAcknowledged } from "../git/worktrees.ts";
import { FactoryNotFoundError } from "./state-machine.ts";
import type { FactoryDecision, FactoryLane, FactoryLaneWorktree, FactoryState, RaiseDecisionInput } from "./state-machine.ts";
import type { FactoryLaneCloseResult, FactoryWorktreePort } from "./engine.ts";
import type { FactoryLaneWorktreeInspection, FactoryLaneWorktreeRemoval, FactoryWorktreeRisk } from "./worktrees.ts";

/** How often the generated shepherd command asks `gh` whether the pull request settled. */
export const SHEPHERD_POLL_SECONDS = 60;
/** How many unreadable answers in a row end the watcher, so a broken `gh` fails instead of spinning. */
export const SHEPHERD_UNREADABLE_LIMIT = 5;
/** The watcher purpose every shepherd watcher's starts with, so the lane's own watcher is recognisable. */
export const SHEPHERD_PURPOSE_PREFIX = "Shepherd PR";

/** What the shepherd glue refuses as input: anything but an https GitHub pull request URL. */
export class ShepherdInputError extends Error {
  override name = "ShepherdInputError";
}

const GITHUB_PR_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[0-9]+$/u;

/** Whether a string is an https GitHub pull request URL: the only pull request a shepherd watcher waits on. */
export function isPullRequestUrl(url: string): boolean {
  return GITHUB_PR_URL.test(url.trim());
}

/** Whether a watcher is a Factory shepherd watcher, by the purpose prefix `ensureShepherdWatcher` writes. */
export function isShepherdWatcher(watcher: Pick<Watcher, "purpose">): boolean {
  return watcher.purpose.startsWith(SHEPHERD_PURPOSE_PREFIX);
}

/** What a settled shepherd watcher means for its lane: a zero exit is a merge, a non-zero exit is a close without
 * merging, and anything else (a stopped or dead watcher, or one that is not a shepherd) settles nothing. */
export type ShepherdSettleOutcome = "merged" | "closed";

export function shepherdSettleOutcome(watcher: Pick<Watcher, "purpose" | "state" | "exitCode">): ShepherdSettleOutcome | undefined {
  if (!isShepherdWatcher(watcher)) return undefined;
  if (watcher.state !== "done" && watcher.state !== "failed") return undefined;
  if (watcher.exitCode === undefined) return undefined;
  return watcher.exitCode === 0 ? "merged" : "closed";
}

/** The lane whose recorded pull request artifact names this URL, so a settled shepherd knows whose lane it tends. */
export function laneWithPullRequest(state: Pick<FactoryState, "lanes" | "artifacts">, prUrl: string): FactoryLane | undefined {
  const url = prUrl.trim();
  if (url === "") return undefined;
  for (let index = state.artifacts.length - 1; index >= 0; index -= 1) {
    const artifact = state.artifacts[index]!;
    if (artifact.kind !== "pr" || artifact.href?.trim() !== url) continue;
    const lane = state.lanes.find((each) => each.id === artifact.laneId);
    if (lane !== undefined) return lane;
  }
  return undefined;
}

function clip(value: string, max: number): string {
  const clean = value.trim();
  if (clean.length <= max) return clean;
  return max <= 1 ? clean.slice(0, max) : `${clean.slice(0, max - 1).trimEnd()}…`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The `owner/repo#number` a GitHub pull request URL names, or the URL itself when it cannot be read. */
export function pullRequestLabel(prUrl: string): string {
  const match = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/([0-9]+)$/u.exec(prUrl.trim());
  return match ? `${match[1]}#${match[2]}` : clip(prUrl, 200);
}

/**
 * The watcher command for one pull request: a `/bin/sh` one-liner that polls `gh pr view <url> --json state`, exits
 * 0 on `MERGED`, exits 1 on `CLOSED`, and exits 2 when `gh` could not read the pull request
 * `SHEPHERD_UNREADABLE_LIMIT` times in a row. The URL must be an https GitHub pull request URL: it is the only
 * caller-supplied value, and it is quoted for the shell as well as validated.
 */
export function shepherdCommand(prUrl: string): string {
  const url = prUrl.trim();
  if (!isPullRequestUrl(url)) {
    throw new ShepherdInputError(`A shepherd watcher needs an https://github.com/<owner>/<repo>/pull/<number> URL; got "${clip(url, 120)}".`);
  }
  const quoted = `'${url.replaceAll("'", "'\\''")}'`;
  const lines = [
    "n=0",
    "while :; do",
    `s=$(gh pr view ${quoted} --json state -q .state 2>/dev/null | tr -d '\\r\\n')`,
    "if [ \"$s\" = MERGED ]; then echo \"merged: $s\"; exit 0; fi",
    "if [ \"$s\" = CLOSED ]; then echo \"closed without merging: $s\"; exit 1; fi",
    `if [ -z "$s" ]; then n=$((n+1)); if [ "$n" -ge ${String(SHEPHERD_UNREADABLE_LIMIT)} ]; then echo "gh could not read the pull request"; exit 2; fi; else n=0; fi`,
    `sleep ${String(SHEPHERD_POLL_SECONDS)}`,
    "done",
  ];
  // One line: the watcher runs the command inside its own shell wrapper, and a one-liner keeps the log readable.
  const command = lines.join("; ");
  if (command.length > WATCHER_LIMITS.command) {
    throw new ShepherdInputError(`The shepherd command is ${String(command.length)} characters; a watcher accepts ${String(WATCHER_LIMITS.command)}.`);
  }
  return command;
}

/** What the shepherd glue needs of the gateway's watcher service: only these five calls. */
export type ShepherdWatcherPort = {
  list(sessionId: string): readonly Watcher[] | Promise<readonly Watcher[]>;
  start(sessionId: string, params: Record<string, unknown>, cwd?: string): Promise<Watcher>;
  restart(sessionId: string, id: string): Promise<Watcher>;
  stop?(sessionId: string, id: string): Promise<Watcher>;
  remove?(sessionId: string, id: string): Promise<void>;
};

/** What `ensureShepherdWatcher` is asked for one pull request of one lane. */
export type EnsureShepherdWatcherInput = {
  /** The conversation the watcher belongs to: the lane's leader. */
  sessionId: string;
  prUrl: string;
  laneId: string;
  watchers: ShepherdWatcherPort;
  /** Injected clock, so a test observes the same `checkedAt` it fed in. */
  now: () => Date;
  /** The conversation's directory the command runs in; the watcher service's own default when absent. */
  cwd?: string;
};

/** What `ensureShepherdWatcher` did: started one, re-armed one, left a live or settled one alone, or failed. */
export type EnsureShepherdWatcherResult =
  | { action: "started"; watcher: Watcher; checkedAt: string }
  | { action: "rearmed"; watcher: Watcher; checkedAt: string }
  | { action: "left_alone"; watcher: Watcher; checkedAt: string; reason: "live" | "settled"; state: WatcherState }
  | { action: "failed"; checkedAt: string; error: string; watcherId?: string };

/**
 * Make sure exactly one shepherd watcher of this conversation waits on this pull request. Idempotent: a live
 * watcher (`running`) is left alone, one whose command settled (`done`, `failed`) is left alone too because the pull
 * request is no longer something to wait on, and a `dead` or `stopped` watcher is re-armed through the watcher
 * service's `restart` — which re-runs the recorded command and clears the stop. When the service refuses the restart
 * (a process HUI cannot prove is gone), nothing is started a second time: the call answers `failed` with the reason,
 * because two watchers on one pull request would both report it.
 */
export async function ensureShepherdWatcher(input: EnsureShepherdWatcherInput): Promise<EnsureShepherdWatcherResult> {
  const checkedAt = input.now().toISOString();
  const command = shepherdCommand(input.prUrl);
  const prUrl = input.prUrl.trim();
  const listed = await input.watchers.list(input.sessionId);
  const existing = listed.find((watcher) => watcher.target === prUrl);
  if (existing !== undefined) {
    if (existing.state === "running") {
      return { action: "left_alone", watcher: existing, checkedAt, reason: "live", state: existing.state };
    }
    if (existing.state === "done" || existing.state === "failed") {
      return { action: "left_alone", watcher: existing, checkedAt, reason: "settled", state: existing.state };
    }
    try {
      const watcher = await input.watchers.restart(input.sessionId, existing.id);
      return { action: "rearmed", watcher, checkedAt };
    } catch (error) {
      return { action: "failed", checkedAt, error: messageOf(error), watcherId: existing.id };
    }
  }
  const purpose = clip(`${SHEPHERD_PURPOSE_PREFIX} ${pullRequestLabel(prUrl)} (lane ${input.laneId})`, WATCHER_LIMITS.purpose);
  const outcome = clip("Says whether the pull request merged or closed, so the lane's leader can settle the lane.", WATCHER_LIMITS.outcome);
  try {
    const watcher = await input.watchers.start(
      input.sessionId,
      { action: "start", purpose, target: prUrl, outcome, command, keepRunning: true },
      input.cwd,
    );
    return { action: "started", watcher, checkedAt };
  } catch (error) {
    return { action: "failed", checkedAt, error: messageOf(error) };
  }
}

/**
 * How a lane-worktree risk reads in the Worktrees page's own vocabulary, so `isMergedCleanupCandidate` and
 * `riskAcknowledged` speak about the same checkout. The Worktrees page has no separate `unpushed`: it counts
 * unpushed commits as an `unknown` loss risk, which `riskAcknowledged` already reads as covering `dirty`.
 */
export function worktreeRiskOf(risk: FactoryWorktreeRisk): WorktreeRisk {
  return risk === "dirty" ? "dirty" : "unknown";
}

/** What the merged cleanup decides for one lane's checkout: clean it, skip it, or refuse it and raise a card. */
export type MergedCleanupDecision =
  | { kind: "approve"; worktree: FactoryLaneWorktree; inspection: FactoryLaneWorktreeInspection }
  | { kind: "skip"; reason: string }
  | {
    kind: "refuse";
    worktree: FactoryLaneWorktree;
    inspection: FactoryLaneWorktreeInspection;
    risks: WorktreeRisk[];
    unacknowledged: WorktreeRisk[];
    reason: string;
  };

/**
 * The merged cleanup's guard in one pure function. Approve only when `isMergedCleanupCandidate` approves the lane's
 * checkout — managed, merged, every session under it archived, clean and with no risk — because the merged cleanup
 * refuses a risk outright rather than acknowledging it. `acknowledged` only names what an operator's acknowledgement
 * would have covered, so a refusal can say what stays open; an acknowledged risk never approves a merge cleanup.
 */
export function mergedCleanupDecision(input: {
  worktree?: FactoryLaneWorktree;
  inspection?: FactoryLaneWorktreeInspection;
  /** Whether every session the lane's checkout hosts is archived; the lane's leader is the operator's own session
   *  and is not counted against it, so this defaults to true. */
  sessionsArchived?: boolean;
  acknowledged?: readonly WorktreeRisk[];
}): MergedCleanupDecision {
  const { worktree, inspection } = input;
  if (!worktree) return { kind: "skip", reason: "The lane ran without a worktree of its own, so there is no checkout to clean." };
  if (!inspection) {
    return { kind: "skip", reason: `The lane's checkout at ${worktree.path} could not be inspected, so nothing was removed.` };
  }
  const acknowledged = input.acknowledged ?? [];
  const riskValues = inspection.risks.map(worktreeRiskOf);
  const unacknowledged = riskValues.filter((risk) => !riskAcknowledged(risk, acknowledged));
  const sessionsArchived = input.sessionsArchived !== false;
  const row: WorktreeRow = {
    repository: worktree.repository,
    path: worktree.path,
    displayPath: worktree.path,
    branch: worktree.branch,
    head: "",
    detached: false,
    managed: true,
    sessions: [{ id: worktree.branch, title: "", archived: sessionsArchived }],
    dirty: inspection.dirty,
    merged: true,
    risks: riskValues,
  };
  if (isMergedCleanupCandidate(row)) return { kind: "approve", worktree, inspection };
  const held: string[] = [];
  if (inspection.dirty) held.push(`its checkout has ${String(inspection.changedFiles.length)} uncommitted change(s)`);
  if (inspection.unpushedCommits > 0) held.push(`its branch has ${String(inspection.unpushedCommits)} unpushed commit(s)`);
  if (!sessionsArchived) held.push("a session in its checkout is still active");
  if (held.length === 0) held.push("the merged cleanup did not approve it");
  const reason = `Pull request merged, but lane checkout ${worktree.path} was left alone: ${held.join(" and ")}${riskValues.length > 0 ? ` (risks: ${riskValues.join(", ")})` : ""}.`;
  return { kind: "refuse", worktree, inspection, risks: riskValues, unacknowledged, reason };
}

/** The tier-3 card the merged cleanup raises when it refuses to remove anything. */
export function mergedCleanupCard(input: {
  lane: { id: string; currentStageId?: string };
  decision: Extract<MergedCleanupDecision, { kind: "refuse" }>;
}): RaiseDecisionInput {
  const { lane, decision } = input;
  const stageId = lane.currentStageId;
  return {
    laneId: lane.id,
    ...(stageId !== undefined ? { stageId } : {}),
    kind: "escalation",
    priority: 10,
    impact: {
      headline: "Merged lane worktree has work to lose",
      detail: clip(`${decision.reason} Nothing was removed and the lane stays as it is.`, 2_000),
    },
    options: [
      {
        id: "keep",
        label: "Keep the checkout for now",
        recommended: true,
        description: "Inspect or commit the checkout's work first; nothing is removed.",
      },
      {
        id: "force",
        label: "Remove the checkout and its branch anyway",
        description: "Close the lane with force: the checkout is removed and its branch deleted, discarding the work.",
      },
    ],
    recommendation: "Inspect the checkout before removing it: the merged cleanup removes nothing while work is at risk.",
    freeText: true,
  };
}

/** What `onPullRequestMerged` is handed: the lane on record, the engine's guarded close, the checkout port. */
export type ShepherdMergedInput = {
  laneId: string;
  store: { read(): Promise<FactoryState> };
  /** The engine's guarded `closeLane`: it closes the lane and removes its checkout, deleting the branch because the
   *  lane opened a pull request, and refuses with its own card when the checkout holds work. */
  close: (laneId: string, options?: { force?: boolean }) => Promise<FactoryLaneCloseResult>;
  /** Inspect the lane's checkout before anything is closed: the merged guard's precheck. The removal itself is the
   *  close port's, so the checkout and its branch are removed once, by the code that owns that guard. */
  cleanup: Pick<FactoryWorktreePort, "inspect">;
  /** Raise the tier-3 card the guard's refusal produces (the store's `raiseDecision`). */
  raise: (input: RaiseDecisionInput) => Promise<FactoryDecision>;
  /** Whether every session the lane's checkout hosts is archived; defaults to true. */
  sessionsArchived?: (lane: FactoryLane) => Promise<boolean>;
  now?: () => Date;
};

/** What `onPullRequestMerged` answered: the lane closed, the cleanup refused, or nothing to do. */
export type ShepherdMergedResult =
  | { kind: "closed"; lane: FactoryLane; cleanup?: FactoryLaneWorktreeRemoval; at: string }
  | { kind: "refused"; laneId: string; risks: WorktreeRisk[]; reason: string; decisionId?: string; at: string }
  | { kind: "skipped"; laneId: string; reason: string; at: string };

/**
 * Settle one lane whose pull request merged: inspect its checkout, approve only what the merged cleanup approves,
 * otherwise close the lane (which removes the checkout and deletes its branch) — and where any risk holds, close
 * nothing, remove nothing, and raise one tier-3 card through the injected raiser. The close is the engine's guarded
 * one, so a race that turns the checkout dirty after the precheck still removes nothing: that close answers
 * `{ kind: "risk" }` and raises its own card, which this call reports as a refusal without raising a second one.
 */
export async function onPullRequestMerged(input: ShepherdMergedInput): Promise<ShepherdMergedResult> {
  const at = (input.now?.() ?? new Date()).toISOString();
  const state = await input.store.read();
  const lane = state.lanes.find((each) => each.id === input.laneId);
  if (!lane) throw new FactoryNotFoundError(`Unknown lane: ${input.laneId}`);
  if (!lane.worktree) {
    const closed = await input.close(lane.id);
    if (closed.kind === "risk") {
      return { kind: "refused", laneId: lane.id, risks: closed.risks.map(worktreeRiskOf), reason: "The lane's close refused: it reported a worktree risk.", at };
    }
    return {
      kind: "closed",
      lane: closed.lane,
      ...(closed.cleanup !== undefined ? { cleanup: closed.cleanup } : {}),
      at,
    };
  }
  const worktree = lane.worktree;
  const inspection = await input.cleanup.inspect({ repository: worktree.repository, path: worktree.path, branch: worktree.branch });
  const sessionsArchived = await (input.sessionsArchived?.(lane) ?? Promise.resolve(true));
  const decision = mergedCleanupDecision({ worktree, inspection, sessionsArchived });
  if (decision.kind === "refuse") {
    const card = mergedCleanupCard({ lane, decision });
    const raised = await input.raise(card).catch(() => undefined);
    return {
      kind: "refused",
      laneId: lane.id,
      risks: decision.risks,
      reason: decision.reason,
      ...(raised !== undefined ? { decisionId: raised.id } : {}),
      at,
    };
  }
  if (decision.kind === "skip") return { kind: "skipped", laneId: lane.id, reason: decision.reason, at };
  const closed = await input.close(lane.id);
  if (closed.kind === "risk") {
    // The close re-inspected and found work the precheck did not (or raised its own card): report it, raise nothing new.
    return { kind: "refused", laneId: lane.id, risks: closed.risks.map(worktreeRiskOf), reason: "The lane's close refused: its checkout holds work again.", at };
  }
  return {
    kind: "closed",
    lane: closed.lane,
    ...(closed.cleanup !== undefined ? { cleanup: closed.cleanup } : {}),
    at,
  };
}

/** What `onPullRequestClosed` did to the lane's watcher of that pull request. */
export type ShepherdClosedResult = { laneId: string; watcherId?: string; stopped: boolean; dismissed: boolean; reason?: string };

/**
 * Stop and dismiss the lane's shepherd watcher when its pull request closed without merging. Merging is the only
 * end a lane has, so the lane itself is left exactly as it was: its leader, its checkout and its ledger stay for the
 * operator, and only the watcher that was waiting on a pull request that no longer exists is settled. A watcher that
 * is already settled is dismissed when the service can remove it, and a conversation with no watcher of that pull
 * request answers `stopped: false` with the reason.
 */
export async function onPullRequestClosed(input: {
  sessionId: string;
  prUrl: string;
  laneId: string;
  watchers: ShepherdWatcherPort;
}): Promise<ShepherdClosedResult> {
  const prUrl = input.prUrl.trim();
  const listed = await input.watchers.list(input.sessionId);
  const existing = listed.find((watcher) => watcher.target === prUrl);
  if (existing === undefined) {
    return { laneId: input.laneId, stopped: false, dismissed: false, reason: `No shepherd watcher of ${clip(prUrl, 200)} is running for this conversation.` };
  }
  let stopped = false;
  if (existing.state === "running") {
    if (input.watchers.stop === undefined) {
      return { laneId: input.laneId, watcherId: existing.id, stopped: false, dismissed: false, reason: "The watcher service cannot stop a watcher." };
    }
    await input.watchers.stop(input.sessionId, existing.id);
    stopped = true;
  }
  let dismissed = false;
  if (input.watchers.remove !== undefined) {
    // A watcher that was just stopped, or one whose command already settled, is removable; one HUI cannot prove is
    // gone keeps its card instead of losing its record.
    dismissed = await input.watchers.remove(input.sessionId, existing.id).then(() => true, () => false);
  }
  return { laneId: input.laneId, watcherId: existing.id, stopped, dismissed };
}
