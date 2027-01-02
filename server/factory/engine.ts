/**
 * The Software Factory's hybrid execution engine: the gateway side of one lane's life. It resolves the pipeline,
 * every stage's node skill and any stage `model:` against the PI model catalog (refusing a missing skill or an
 * unknown model with `PipelineValidationError` before any worker, worktree or
 * lane exists), the worker pool and the worker a lane starts on, cuts its checkout (noting a base ref that could not
 * be fetched, and a local base branch that carries its own commits behind its upstream, as lane notes naming the
 * local commit and its age), creates its Lane Leader conversation and
 * delivers each stage brief into it, and owns every deterministic transition around the leader: entering a stage
 * with its brief, recording the four validated tool calls (`factory_advance`, `factory_loop_back`,
 * `factory_record_artifact`, `factory_escalate`), the operator's pause, resume, steer, takeover and guarded close,
 * stall detection under `FACTORY_IDLE_BUDGET_MS`, and crash recovery from the ledger. Recovery also sweeps the worktree
 * inventory once per engine lifecycle for leftover Arena candidate checkouts (`factory-arena/` branches tied to a lane
 * in the ledger) and removes each with its branch, leaving untied worktrees and everything else alone. Recording a `pr` artifact whose
 * href is a GitHub pull request URL also ensures the lane's detached shepherd watcher through the injected shepherd
 * port; a watcher that could not be ensured is recorded as a lane note and never fails the artifact. `start` re-arms
 * the shepherd watcher of every lane still in hand with a recorded pull request through that same idempotent ensure,
 * so an older watcher command is replaced, and asks for the `reportInitial` command variant there so the first
 * reading reports an already-red check, review, comment or conflict nobody handled once instead of passing as a
 * quiet baseline; artifact, advance and change-wake ensures keep the default baseline. A `factory-shepherd` stage brief names the lane's pull request and, through the shepherd port's read-only `watcherOf`, the gateway-owned watcher's id, state and target without arming one; it also tells the node never to list, start, re-arm or dismiss a watcher itself. An answered decision option that names a GitHub step (`mark-ready` or
 * `merge`) records the operator's approval once, after the answer is recorded, and hands it to the lane's agent as an
 * instruction the agent performs with the repository's own procedure: the gateway writes nothing to GitHub, reads the
 * lane's pull request back through the injected GitHub port, reports what GitHub says as the answer's `action` and a
 * lane note, and never throws over a read that failed. A pull request GitHub already reports `MERGED` settles the
 * lane at once through the same guarded merged cleanup the watcher hook runs, sending no stage brief and answering a
 * delivery that says whether the lane closed or stayed open on its cleanup card. A `screenshot` artifact recorded from a file inside the lane's checkout with no href is staged once into the presented-media store
 * through the injected media port, so the ledger record carries the staged `/__hui/media/…` URL beside its path and the
 * leader conversation's mirror reuses that one copy by its URL; staging that fails records the path alone, which the
 * mirror stages for itself, and never refuses the tool.
 *
 * Nothing here is a side effect of importing the module: every provider, session, git command, worktree, clock and
 * timer arrives through `FactoryEngineDeps`, so unit tests drive the engine with fakes and a temporary state root.
 * Composing a brief reads the disk for the lane's earlier settled attempts and the repository's project memory and
 * takes the lane's open assigned follow-ups from the ledger, each bounded and each section omitted when it has
 * nothing to say, and the attempt records the model it ran on: the stage's pinned `model:`, else its route's model,
 * else the model the leader
 * conversation runs on, else the primary model. When a node worker reports done, the attempt also keeps the context
 * its own session measured (`contextOf`): the tokens that session held of its model's window and the split its runtime
 * estimated, bounded and written once while the session is live, so a settled attempt keeps its measured report
 * without ever deriving one from its token spend.
 * Refusals are settled results (`{ ok: false, code, error }`) whose code is one of the published tool refusal codes
 * (`server/factory/leader.ts`), and a refusal changes no state except the one the spec calls for: a spent loop
 * budget raises its Decision Inbox card straight away. A lane with a stored record always gets a leader or a card
 * saying why it has none: the leader conversation's title is the lane's under a fixed prefix, clipped to the session
 * registry's name bound so a lane title at the Factory's own bound still opens a conversation, and when `createLeader`
 * fails the lane moves to `waiting_decision` with an escalation card naming the failure rather than sitting silently
 * dead. Answering that card with `retry` — or resuming a paused lane that returns to `running` with no leader
 * recorded — opens the leader then, from the stage brief it would have started with, and escalates again if it still
 * cannot be started. A stage brief is delivered, never prompted blind: the leader that just recorded a verdict is
 * usually the session whose own run is still streaming that tool call, so the session port runs the text now when the
 * conversation is idle and queues it behind the run in flight when it is busy, and a brief nothing could take is
 * recorded as a lane note while the transition the tool committed still settles (`nextBrief` says what happened).
 * Answering a `Lane stalled` card with `retry` stops the leader's live run through the session port's `stopRun` first
 * (HUI's own stop, whose cancelled run end wakes nobody), so that fresh brief runs on the idle leader instead of
 * queueing behind the stuck command. A
 * lane that never opened a pull request keeps its local branch when its checkout is removed (`keepBranch`), and the
 * dirty/unpushed guard refuses the close with its 409 result and raises a tier-3 card for the lane in hand it refused,
 * removing nothing. A finished lane's refusal is the 409 alone: the Close lane dialog holds it. A close also archives the
 * lane's leader conversation in the session registry once the close committed — never deleted, hidden from the session
 * sidebar and still readable at its session address — and a leader the registry would not archive is recorded as a
 * `Leader session left unarchived` lane note rather than failing the close. Answering an escalation card with `abort`
 * closes the lane through that same guard, archive and cleanup, so a card can never be the way around it; answering
 * `force` on a card that offers it records the answer and closes with `force: true`. Closing, aborting or completing
 * a lane stops and dismisses its shepherd watcher through the injected shepherd port, recording a lane note when a
 * watcher could not be dismissed rather than failing the ending.
 *
 * `Settings → Labs → labs.factory` gates every action the engine takes on its own, not only the HTTP routes
 * (`factoryPreviewEnabled`, `whenFactoryPreviewEnabled`): `start` recovers and arms the stall timer only while the
 * preview is on, `recover` and `checkStalls` do nothing while it is off, and the gateway's shepherd settle hook runs
 * through the same gate. Before recovery, `start` upgrades the stored pipeline of every lane still in hand whose
 * pipeline is exactly one of the previous built-in `default-sdlc` snapshots to the current built-in one, so an older lane
 * picks up the current retry loops without rewriting an operator's own pipeline. A `pr` stage's node brief names the
 * lane's newest recorded pull request URL, when it has one, so a second pass updates that pull request instead of
 * opening another. Follow-ups reach the ledger through the injected `followups` port after a stage settles, an
 * escalation is recorded and once per lane in recovery; a collection that throws is recorded as a lane note and never
 * fails the tool. Stall detection counts a live leader conversation as progress (`sessions.live`), so a long attempt
 * is never nudged or carded while its leader has a run in flight. Recovery leaves a lane whose current attempt still
 * has an engaged worker to that worker — delivering its recorded report or a wait message naming it — so it never
 * sends a leader off to delegate the same stage to a second worker, and it leaves a leader whose own interrupted run
 * the session layer resumed to that run.
 */
import type { Dirent } from "node:fs";
import { mkdir, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

import { FACTORY_WORKERS_FILE, FACTORY_DIR } from "../paths.ts";
import { existingDirectory } from "../git/working-directories.ts";
import { stagePresentedMedia } from "../agent-tools/presented-media.ts";
import type { PresentedMedia } from "../agent-tools/presented-media.ts";
import type { Settings } from "../hui-settings.ts";
import type { WatcherState } from "../api/watchers.ts";
import type { runPiUtilityPrompt } from "../runtimes/pi.ts";
import type { SessionGroupConfig } from "../sessions/sessions.ts";
import { GROUP_PROJECT_MISSING } from "../sessions/group-session-defaults.ts";
import { SESSION_TITLE_MAX, readSessionGroups } from "../sessions/sessions.ts";
import {
  DEFAULT_MAX_LANES_PER_WORKER,
  WorkerPoolUnavailableError,
  poolCanQueue,
  readWorkerPools,
  selectFactoryWorker,
} from "./worker-pools.ts";
import type { FactoryActiveLane, FactoryWorkerPool, FactoryWorkerView } from "./worker-pools.ts";
import {
  PipelineValidationError,
  resolvePipelineWithSource,
  upgradeLegacyBuiltinPipeline,
} from "./pipelines.ts";
import type { FactoryPipeline, FactoryStage } from "./pipelines.ts";
import {
  parseNodeManifest,
  ManifestValidationError,
} from "./manifest.ts";
import type { NodeManifest } from "./manifest.ts";
import {
  FACTORY_ARTIFACT_KINDS,
  FACTORY_DECISION_DETAIL_LIMIT,
  FACTORY_DECISION_OPTION_ACTIONS,
  FACTORY_DECISION_QUESTION_MAX,
  actionCardQuestionMatches,
  decisionOptionsNeedOneQuestion,
  decisionQuestionFromOptions,
  formatDecisionAnswer,
  isImagePreviewUrl,
  isVideoPreviewUrl,
  resolveDecisionOptionId,
  FACTORY_PROMPT_LIMIT,
  FactoryConflictError,
  FactoryNotFoundError,
  FactoryValidationError,
  checkAdvanceGate,
  groupBindingOf,
  isTerminalLaneStatus,
  roleLabelForStage,
  CLOSE_GUARD_HEADLINE,
  MERGED_CLEANUP_HEADLINE,
  FACTORY_ACTIVE_LANE_STATUSES,
  FACTORY_SLOT_LANE_STATUSES,
} from "./state-machine.ts";
import type {
  FactoryArtifact,
  FactoryArtifactKind,
  FactoryDecision,
  FactoryDecisionAnswerEntry,
  FactoryDecisionOption,
  FactoryDecisionOptionAction,
  FactoryDecisionPreviewFields,
  FactoryDecisionQuestion,
  FactoryLane,
  FactoryLaneLaunch,
  FactoryLaneWorktree,
  FactoryStageRun,
  FactoryState,
  FactoryVerdict,
} from "./state-machine.ts";
import type { FactoryGitHubPort, FactoryPullRequestObservation } from "./github-actions.ts";
import { lanePullRequestUrl } from "./github-actions.ts";
import { isPullRequestUrl, pullRequestLabel } from "./pull-request-url.ts";
import type { FactoryStore } from "./store.ts";
import { arenaBranchLaneId } from "./worktrees.ts";
import type { FactoryLaneBaseFetch, FactoryLaneWorktreeCreation, FactoryLaneWorktreeInspection, FactoryLaneWorktreeRemoval, FactoryWorktreeRisk } from "./worktrees.ts";
import {
  attemptOutputDir,
  composeLeaderBrief,
  composeNodeBrief,
  decisionActionLine,
  laneSpecPath,
  resolveNodeModel,
  resolveNodeRoute,
  resolveNodeSkill,
  FactoryToolRefusal,
} from "./leader.ts";
import type { FactoryBriefEarlierAttempt, FactoryLoopBackContext } from "./leader.ts";
import { parseMemoryEntries, readProjectMemory } from "./memory.ts";
import type { ProjectMemory } from "./memory.ts";
import type { GuardTerminalKind } from "./guard-store.ts";
import type { FactoryGuardPort } from "./settle-guard.ts";
import type { StageRunContext } from "./context.ts";

/** The https GitHub pull request URL a `pr` artifact's `href` must be for a shepherd watcher to watch it: the same
 * shape `shepherdCommand` in `shepherd.ts` accepts. */
const GITHUB_PULL_REQUEST_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[0-9]+$/u;
const GITHUB_PULL_REQUEST_URL_INLINE = /https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[0-9]+/u;

/** Committed events after which a worker may have a free slot for a queued lane. */
const FACTORY_SLOT_FREE_EVENTS = new Set(["lane.paused", "lane.closed", "lane.completed", "lane.failed", "decision.raised"]);

function extractGitHubPullRequestUrl(sources: readonly (string | undefined)[]): string | undefined {
  for (const text of sources) {
    if (!text) continue;
    const match = GITHUB_PULL_REQUEST_URL_INLINE.exec(text);
    if (match) return match[0];
  }
  return undefined;
}

/** The six artifact kinds the pipeline YAML and `factory_record_artifact` speak, mapped to the store's kinds. */
export const FACTORY_YAML_ARTIFACT_KINDS = ["spec", "diff", "log", "screenshot", "note", "pr"] as const;
export type FactoryYamlArtifactKind = (typeof FACTORY_YAML_ARTIFACT_KINDS)[number];

/** Map one YAML artifact kind to the ledger's `FactoryArtifactKind`: `spec → plan`, `log → test-report`. */
export function storeArtifactKind(kind: string): FactoryArtifactKind | undefined {
  switch (kind) {
    case "spec": return "plan";
    case "log": return "test-report";
    case "diff": return "diff";
    case "screenshot": return "screenshot";
    case "note": return "note";
    case "pr": return "pr";
    default: return undefined;
  }
}

/** How old a commit's committer date is at `now`, in days, hours and minutes; a future date clamps to 0. */
export function formatCommitAge(committedAt: string, now: Date): string | undefined {
  const committed = Date.parse(committedAt);
  if (!Number.isFinite(committed)) return undefined;
  const elapsedMs = Math.max(0, now.getTime() - committed);
  const totalMinutes = Math.floor(elapsedMs / 60_000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} ${days === 1 ? "day" : "days"}`);
  if (hours > 0) parts.push(`${hours} ${hours === 1 ? "hour" : "hours"}`);
  if (minutes > 0 || parts.length === 0) parts.push(`${minutes} ${minutes === 1 ? "minute" : "minutes"}`);
  return parts.join(" ");
}

/** The lane note a lane's base fetch earns, or undefined when there is nothing to report: a fetch that failed, or a
 * local base branch that carries its own commits and is also behind its upstream (the lane started from the local
 * branch and it was not moved). */
export function baseFetchNote(
  fetch: FactoryLaneBaseFetch,
  now: Date,
): { label: string; content: string } | undefined {
  const startedAt = `commit ${fetch.commit ?? "(unknown)"}${fetch.committedAt !== undefined ? (() => {
    const age = formatCommitAge(fetch.committedAt, now);
    return ` committed ${fetch.committedAt}${age !== undefined ? ` (${age} old)` : ""}`;
  })() : ""}`;
  if (!fetch.ok) {
    const source = fetch.localBranch !== undefined ? `local branch ${fetch.localBranch}` : "the local ref";
    return {
      label: "Base branch could not be fetched",
      content: `Could not fetch base ref ${fetch.baseRef} from remote ${fetch.remote} (branch ${fetch.branch}): ${fetch.error ?? "unknown error"}. The lane started from ${source} at ${startedAt}.`,
    };
  }
  if (fetch.behind !== undefined) {
    const { localBranch, upstream, commits } = fetch.behind;
    return {
      label: "Base branch is behind its upstream",
      content: `Local branch ${localBranch} has its own commits and is ${commits} ${commits === 1 ? "commit" : "commits"} behind its upstream ${upstream}. The lane started from the local branch at ${startedAt}, and the local branch was not moved.`,
    };
  }
  return undefined;
}

/** What the engine needs of a lane leader's Durable conversation: create it, deliver text into it, and ask whether it
 * is live. */
export type FactoryLeaderSessionInput = {
  laneId: string;
  title: string;
  cwd: string;
  group: string;
  /** The lane's opening brief. The engine delivers it into the conversation as soon as the conversation exists, so a
   * host that records it with the conversation too still sees that delivery be the first message, and a host that sends
   * nothing itself lets the engine's delivery be the first one. */
  prompt: string;
};

/** What the engine reads of one HUI session registry record: who spawned it, when it was created, and the model the
 * conversation runs on. */
export type FactorySessionRecord = {
  parentId?: string;
  createdAt?: string;
  /** The model the conversation runs on, when the registry records one: a route that names no model of its own runs
   * a node on its caller's model, which is this conversation's. */
  model?: string;
};

/** How a conversation took one piece of text: run it now (`sent`), or queued behind the run already in flight
 * (`queued`), which is what a lane leader calling a verdict tool from inside its own turn answers with. */
export type FactorySessionDelivery = "sent" | "queued";

export type FactorySessionPort = {
  /** Create the lane's leader conversation and return its session id. The engine delivers the brief itself, so the
   * host need not send it. */
  createLeader(input: FactoryLeaderSessionInput): Promise<{ id: string }>;
  /** Deliver text to a conversation: run it now, or queue it behind the run in flight. Resolves once the
   * text is accepted; rejects only when nothing could take it. */
  deliver(sessionId: string, text: string): Promise<FactorySessionDelivery>;
  /** Whether the conversation has a run in flight (its leader is alive and working). */
  live(sessionId: string): Promise<boolean>;
  /** Whether the conversation still exists in the session registry. */
  exists(sessionId: string): Promise<boolean>;
  /** Archive a conversation and its tree in the session registry: hidden from the session sidebar and still readable at
   * its session address, never deleted. A conversation the registry does not hold is a no-op. */
  archive?(sessionId: string): Promise<void>;
  /** The session that spawned this one, for recognising a node subagent by its ancestor chain. A host that also
   * knows when a session was created offers `sessionOf`, which scopes the subagent to the lane's current attempt. */
  parentOf?(sessionId: string): Promise<string | undefined>;
  /** One HUI session's registry record, for recognising a node subagent of the lane's current attempt: its `parentId`
   * is the session that spawned it and its `createdAt` is when its conversation was created. Preferred over
   * `parentOf` when a host offers both. */
  sessionOf?(sessionId: string): Promise<FactorySessionRecord | undefined>;
  /** Opaque token identifying the session's current admitted run, used by the settle guard to bind terminal tool calls
   * to the run that issued them. */
  runToken?(sessionId: string): string | undefined;
  /** Stop a live leader run HUI itself and resolve once it has ended, so the next brief lands on the idle leader
   * instead of queueing behind a stuck command. A session with no run in flight resolves at once. */
  stopRun?(sessionId: string): Promise<void>;
  /** Whether the session layer resumed or continued this conversation's interrupted run since the gateway booted: the
   * registry's persisted `runStartedAt` or the session layer's boot mark, which outlives a resumed run that has already
   * settled, so restart recovery leaves the conversation alone. */
  resumesRun?(sessionId: string): Promise<boolean>;
  /** Whether the conversation's registry record still marks an interrupted run that has not been resumed or settled
   * yet, so it is still to resume rather than evidence that its worker is at work. */
  interruptedRun?(sessionId: string): Promise<boolean>;
  /** Whether the conversation is still at work on an attempt by the shared session-work rule: a live run, an
   * interrupted run still marked to resume, a subagent record still starting/running at an idle runtime, or a node
   * assignment engaged before its prompt starts. Preferred over the narrower live/interrupted checks when the host
   * offers it. */
  atWork?(sessionId: string): Promise<boolean>;
};

/** The follow-up collector the engine calls as a lane settles: `collectFollowups` in `followups.ts` behind one call. */
export type FactoryFollowupPort = {
  /** Collect the follow-ups the lane's manifests and suggestion cards carry into the ledger. Idempotent. */
  collect(laneId: string): Promise<void>;
};

export type FactoryGitCommit = { commit?: string; error?: string; skipped?: boolean };

/** The gateway's commit at each settle: add and commit everything in the lane's checkout when there is anything. */
export type FactoryGitPort = {
  commitAll(cwd: string, message: string): Promise<{ commit?: string; error?: string }>;
};

export type FactoryWorktreePort = {
  create(options: {
    repository: string;
    title: string;
    branchName?: string;
    baseRef?: string;
    branchPrefix?: string;
  }): Promise<FactoryLaneWorktreeCreation>;
  inspect(options: { repository: string; path: string; branch: string }): Promise<FactoryLaneWorktreeInspection>;
  remove(options: { repository: string; path: string; branch: string; force?: boolean; keepBranch?: boolean }): Promise<FactoryLaneWorktreeRemoval>;
};

/** What the arena layer (PR 4) is asked and what it answers; an absent or failing port falls back to a tier-3 card. */
export type FactoryArenaRequest = {
  laneId: string;
  stageId: string;
  title: string;
  question: string;
  recommendation: string;
  options: readonly FactoryDecisionOption[];
};

export type FactoryArenaResult =
  | { kind: "winner"; optionId: string; reason?: string; summary?: string }
  | { kind: "split"; options?: ReadonlyArray<{ id: string } & Partial<FactoryDecisionOption>> }
  | { kind: "error"; message: string };

export type FactoryArenaPort = { run(request: FactoryArenaRequest): Promise<FactoryArenaResult> };

/** One worktree inventory row the Arena recovery sweep reads: where the checkout is and the branch it is on. */
export type FactoryArenaWorktreeRow = { repository: string; path: string; branch: string };

/** What ensuring a lane's shepherd watcher answered: the action taken, or why the pull request is not watched. */
export type FactoryShepherdWatchResult =
  | { ok: true; action: "started" | "rearmed" | "replaced" | "left_alone"; watcherId?: string; replacedId?: string; reason?: string }
  | { ok: false; error: string };

/** What stopping and dismissing a lane's shepherd watcher answered: done, or why it was left behind. */
export type FactoryShepherdDismissResult = { ok: boolean; error?: string };

/** What settling a lane whose pull request merged answered: closed with its cleanup result, refused with the card it
 *  raised, or skipped. */
export type FactoryMergedLaneOutcome =
  | { kind: "closed"; laneId: string; cleanup?: { removed: boolean; error?: string } }
  | { kind: "refused"; laneId: string; reason: string; decisionId?: string; card?: string }
  | { kind: "skipped"; laneId: string; reason: string };

/** The gateway-owned shepherd watcher a shepherd-stage brief names: its id, state and watched target. */
export type FactoryShepherdWatcherInfo = { id: string; state: WatcherState; target: string };

/** The shepherd glue the engine ensures a pull request artifact's detached watcher with. */
export type FactoryShepherdPort = {
  /** Ensure the lane's detached shepherd watcher on its pull request; `reportInitial` asks for the command variant
   *  whose first readable poll reports existing bad state instead of taking it as a silent baseline. */
  ensureWatcher(input: { lane: FactoryLane; sessionId: string; prUrl: string; reportInitial?: boolean }): Promise<FactoryShepherdWatchResult>;
  /** Read the lane's recorded shepherd watcher of a pull request without arming or changing one, for the brief. */
  watcherOf?(input: { lane: FactoryLane; sessionId: string; prUrl: string }): Promise<FactoryShepherdWatcherInfo | undefined>;
  /** Settle one lane whose pull request merged through the gateway's guarded close and merged cleanup. */
  merged?(input: { laneId: string }): Promise<FactoryMergedLaneOutcome>;
  /** Stop and dismiss the lane's shepherd watcher once the lane ended. */
  dismiss?(input: { lane: FactoryLane; sessionId: string; prUrl: string }): Promise<FactoryShepherdDismissResult | void>;
};

/** One sentence saying what settling a merged lane did, for the delivery that replaces a stage brief and the lane note. */
function mergedSettlementSentence(outcome: FactoryMergedLaneOutcome): string {
  if (outcome.kind === "closed") {
    const cleanup = outcome.cleanup;
    if (cleanup === undefined) return "The gateway closed the lane; it had no checkout to remove.";
    if (cleanup.removed) return "The gateway closed the lane and removed its checkout.";
    const why = cleanup.error !== undefined && cleanup.error.trim() !== "" ? `: ${cleanup.error}` : ".";
    return `The gateway closed the lane but left its checkout behind${why}`;
  }
  if (outcome.kind === "refused") {
    const cardName = outcome.card ?? MERGED_CLEANUP_HEADLINE;
    const card = outcome.decisionId !== undefined ? ` (card ${outcome.decisionId})` : "";
    return `The lane stayed open: the gateway raised the "${cardName}" card${card}: ${outcome.reason}`;
  }
  return `The lane was not closed: ${outcome.reason}`;
}

/** Whether a decision is one of the two guarded cards whose `force` option closes the lane with force. */
function isForceCloseCard(decision: FactoryDecision): boolean {
  return decision.kind === "escalation"
    && (decision.impact.headline === CLOSE_GUARD_HEADLINE || decision.impact.headline === MERGED_CLEANUP_HEADLINE);
}

/** Every distinct pull request URL the lane recorded in its `pr` artifacts, so an ending lane dismisses all its
 *  shepherd watchers. */
function lanePullRequestUrls(state: Pick<FactoryState, "artifacts">, laneId: string): string[] {
  const urls: string[] = [];
  for (const artifact of state.artifacts) {
    if (artifact.laneId !== laneId || artifact.kind !== "pr") continue;
    const href = artifact.href?.trim();
    if (href === undefined || !isPullRequestUrl(href) || urls.includes(href)) continue;
    urls.push(href);
  }
  return urls;
}

export type FactoryWorkerStats = { workers: readonly FactoryWorkerView[]; activeLanes?: readonly FactoryActiveLane[] };

export type FactoryTimers = {
  setInterval(handler: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
};

export type FactoryEngineDeps = {
  store: FactoryStore;
  /** The gateway's Settings: route names, `factory.nodeRoutes` overrides, the utility model and `labs.factory`, which
   * decides whether the engine acts at all. */
  settings: () => Promise<Settings>;
  sessions: FactorySessionPort;
  git: FactoryGitPort;
  worktrees: FactoryWorktreePort;
  workerStats: () => Promise<FactoryWorkerStats>;
  run: typeof runPiUtilityPrompt;
  /** Resolve a node's skill; defaults to the layered `resolveNodeSkill` under `FACTORY_DIR`. */
  readNodeSkill?: (skill: string, repoDir: string) => Promise<{ text: string; path: string } | undefined>;
  /** The `provider/id` models the gateway's PI catalog holds, for the launch check of a stage that pins a `model:`.
   *  Defaults to a reader over PI's cached catalog; an empty or unavailable catalog blocks nothing. Tests inject
   *  fake ids, and a pipeline with no stage `model:` never asks. */
  availableModels?: () => Promise<readonly string[]>;
  /** A group's stored defaults; defaults to the session registry's groups. */
  readSessionGroups?: () => Promise<readonly SessionGroupConfig[]>;
  arena?: FactoryArenaPort;
  /** The gateway's worktree inventory for recovery's leftover Arena candidate cleanup; optional so tests need not key
   *  one, and absent means no sweep. */
  worktreeInventory?: () => Promise<readonly FactoryArenaWorktreeRow[]>;
  /** The shepherd glue: a recorded `pr` artifact keeps a detached watcher on its pull request. */
  shepherd?: FactoryShepherdPort;
  /** The GitHub read of a lane's pull request: what GitHub reports for the pull request an answered card's option
   * names, so the answer, the note and the leader's brief say it. The gateway never writes to GitHub for a card. */
  github?: FactoryGitHubPort;
  /** The follow-up collector: collects a lane's follow-ups from its manifests and `suggest_task` cards. */
  followups?: FactoryFollowupPort;
  /** One session's own context report, as `stageRunContext(liveSessions.currentUsage(id))` maps it. When a node
   * worker reports done, the attempt keeps its session's measured context; absent or empty records nothing. */
  contextOf?: (sessionId: string) => StageRunContext | undefined;
  /** Stages the files a lane's tool recorded into HUI's presented-media store, so a screenshot artifact carries a
   * `/__hui/media/…` href beside its path; defaults to `stagePresentedMedia` under the presented-media store. */
  stageMedia?: (root: string, paths: readonly string[]) => Promise<PresentedMedia[]>;
  /** Event-driven settle-guardrail and long safety net (`settle-guard.ts`). */
  guard?: FactoryGuardPort;
  factoryDir?: string;
  workersFile?: string;
  now?: () => Date;
  timers?: FactoryTimers;
};

/** What the route's `POST /__hui/factory/lanes` body carries, once parsed and validated. */
export type FactoryStartLaneInput = {
  title: string;
  prompt: string;
  /** The directory the lane's checkout works in or is cut from. Optional: a request that names none takes the group's
   * `factory.cwd`, then the group's `cwd`, and refuses with `GROUP_PROJECT_MISSING` when none of the three exists. */
  cwd?: string;
  group: string;
  pipeline?: string;
  workerPool?: string;
  worker?: string;
  worktree?: boolean;
  branchName?: string;
  baseRef?: string;
};

export type FactoryStartLaneResult = {
  lane: FactoryLane;
  decisions: FactoryDecision[];
  artifacts: FactoryArtifact[];
};

/** The outcome of the guarded close: a risk the guard refused (nothing written or removed) or the closed lane. */
export type FactoryLaneCloseResult =
  | { kind: "risk"; risks: FactoryWorktreeRisk[]; worktree: FactoryLaneWorktreeInspection }
  | { kind: "closed"; lane: FactoryLane; cleanup?: FactoryLaneWorktreeRemoval };

/** What delivering an answered card's choice into the lane's leader conversation did: the message went out, or why
 * not. */
export type FactoryDecisionAnswerDelivery = {
  delivered: boolean;
  /** The leader conversation the message went to, when the lane has one. */
  sessionId?: string;
  /** Why the message did not go out; the answer itself is recorded either way. */
  error?: string;
};

/** What delivering one stage brief into the lane's leader conversation did, as a verdict tool reports it back: whether
 * the leader took it, how it was taken, and why not when nothing could. */
export type FactoryBriefDelivery = {
  delivered: boolean;
  /** `sent` when the leader ran the brief at once, `queued` when it went behind the run the leader is already in. */
  delivery?: FactorySessionDelivery;
  /** Why the brief could not be delivered; the transition that produced it still stands. */
  error?: string;
};

/** What entering a lane's current stage did: whether the brief reached the leader and how, plus the brief itself. */
export type FactoryLaneEntry = {
  /** Whether the leader's conversation took the brief; `delivery` says how it took it. */
  prompted: boolean;
  brief?: string;
  sessionId?: string;
  delivery?: FactorySessionDelivery;
  error?: string;
};

/**
 * What the gateway did with the GitHub step an answered option named: it recorded the operator's approval as an
 * instruction the lane's agent performs with the repository's own merge procedure, and read the lane's pull request
 * back so the answer says what GitHub reports now. `ok` is that read: false with the reason when the lane has no pull
 * request recorded, when the gateway has no GitHub port, or when `gh` failed; the recorded answer and the instruction
 * stand either way. `merged` is only ever what GitHub already reports, never what the gateway did.
 */
export type FactoryDecisionActionOutcome = {
  action: FactoryDecisionOptionAction;
  ok: boolean;
  /** The pull request whose state the gateway read, when the lane has one recorded. */
  prUrl?: string;
  /** The pull request as `owner/repo#number`. */
  pullRequest?: string;
  /** GitHub's state for the pull request when the gateway read it, such as `OPEN`, `MERGED` or `CLOSED`. */
  state?: string;
  /** Whether the pull request is still a draft. */
  draft?: boolean;
  /** Whether GitHub already reports the pull request merged, which settles the lane at once. */
  merged?: boolean;
  /** Why the pull request could not be read back. */
  error?: string;
};

/** What answering a card answers: the recorded answer and its lane, plus the delivery of a card the lane did not wait on. */
export type FactoryAnsweredDecision = {
  decision: FactoryDecision;
  lane: FactoryLane;
  delivery?: FactoryDecisionAnswerDelivery;
  /** The GitHub step the answered option named and what GitHub reports for the lane's pull request, when it named one. */
  action?: FactoryDecisionActionOutcome;
};

/**
 * A close the worktree guard refused: the risks it found and the inspection it read. Answering an escalation card with
 * `abort` refuses this way exactly as the explicit close route does, so the route maps it to the same 409.
 */
export class FactoryWorktreeRiskError extends FactoryConflictError {
  override name = "FactoryWorktreeRiskError";
  readonly risks: FactoryWorktreeRisk[];
  readonly worktree: FactoryLaneWorktreeInspection;

  constructor(risks: FactoryWorktreeRisk[], worktree: FactoryLaneWorktreeInspection) {
    super("The lane's worktree has uncommitted or unpushed work.");
    this.risks = risks;
    this.worktree = worktree;
  }
}

export type FactoryRecoveryOutcome = {
  laneId: string;
  action: "re-entered" | "leader_missing" | "reentry_failed";
  decisionId?: string;
  /** Why the lane could not be re-entered; it stays unrecovered, so a later `recover()` tries it again. */
  error?: string;
};

/** The settled result every validated tool handler answers: success or a refusal code and its reason. */
export type FactoryToolSuccess<T extends Record<string, unknown> = Record<string, unknown>> = { ok: true } & T;
export type FactoryToolFailure = { ok: false; code: string; error: string; [key: string]: unknown };
export type FactoryToolResult<T extends Record<string, unknown> = Record<string, unknown>> = FactoryToolSuccess<T> | FactoryToolFailure;

/** The name of a lane status that never waits for a stall: paused, waiting on a card, or terminal. */
const NEVER_NUDGED = new Set(["queued", "waiting_decision", "blocked", "paused", "completed", "failed", "closed"]);

/** The pipeline name a lane starts on: the request's own, then the group's factory default, then the group binding. */
export function chooseLanePipeline(input: { request?: string; groupFactory?: string; binding?: string }): string | undefined {
  return input.request ?? input.groupFactory ?? input.binding;
}

/**
 * The worker pool a lane starts in: the request's own, then the pipeline's `pool:`, then the group's `factory.pool`,
 * then the group's binding, then `default`. Every layer that names nothing is skipped.
 */
export function chooseLanePool(input: { request?: string; pipeline?: string; groupFactory?: string; binding?: string }): string {
  return input.request ?? input.pipeline ?? input.groupFactory ?? input.binding ?? "default";
}

/**
 * Whether a lane gets its own worktree: the run's own choice when it names one, else the group's `factory.worktree`,
 * else yes. A pipeline that says `worktree: false` never gets one, whatever the layer above asks: `worktree: false`
 * there is a floor, not a default.
 */
export function chooseLaneWorktree(input: { request?: boolean; groupFactory?: boolean; pipeline: boolean }): boolean {
  if (input.request !== undefined) return input.request && input.pipeline !== false;
  return (input.groupFactory ?? true) && input.pipeline !== false;
}

/**
 * The base ref a lane's worktree is cut from, or nothing when neither layer names one: the run's own when it names
 * one, else the group's stored `baseRef` when the lane is cut from the group's own directory (a group's Git choices
 * describe its own directory, the rule `groupSessionDefaults` applies), else undefined — which leaves the worktrees
 * layer to cut the lane from the repository's remote default branch. Both directories are the ones the engine
 * already resolved, so `~/Projects/HUI/` and its expansion compare equal; a blank value names nothing at any layer.
 */
export function chooseLaneBaseRef(input: {
  request?: string;
  group?: string;
  repoDir?: string;
  groupRepoDir?: string;
}): string | undefined {
  const requested = input.request?.trim();
  if (requested) return requested;
  const group = input.group?.trim();
  if (!group || input.repoDir === undefined || input.groupRepoDir === undefined) return undefined;
  return input.repoDir === input.groupRepoDir ? group : undefined;
}

/**
 * Whether the Software Factory preview is on: `Settings → Labs → labs.factory`. Every gateway-side Factory action
 * the engine and the shepherd settle hook take reads this, so turning the preview off stops recovery, stalls, the
 * settle hook and the agent tools, not only the HTTP routes. A Settings read that fails counts as off.
 */
export async function factoryPreviewEnabled(settings: () => Promise<Pick<Settings, "labs">>): Promise<boolean> {
  const resolved = await settings().catch(() => undefined);
  return resolved?.labs.factory === true;
}

/**
 * Run one gateway-side Factory action only while `labs.factory` is on. When the preview is off the action is skipped
 * and its result is undefined, which is how `server/services.ts` keeps the shepherd settle hook from closing or
 * resuming a lane while the preview is off.
 */
export async function whenFactoryPreviewEnabled<T>(
  settings: () => Promise<Pick<Settings, "labs">>,
  action: () => Promise<T>,
): Promise<T | undefined> {
  return (await factoryPreviewEnabled(settings)) ? action() : undefined;
}

/** One worker of the lane's current attempt as recovery describes it: still running, or done and waiting on the
 * leader's judgement. */
export type RecoveryWorker = { sessionId: string; state: "running" | "reported" };

/** The recovery prompt a lane's leader receives when its conversation has no live run after a restart. When the
 * current attempt's workers are known, the directive says what is true of them instead of telling the leader to spawn
 * a node subagent that already exists. */
export function composeRecoveryPrompt(lane: FactoryLane, workers?: readonly RecoveryWorker[], factoryDir: string = FACTORY_DIR): string {
  const stageId = lane.currentStageId ?? "(none)";
  const stageRun = [...lane.stageRuns].reverse().find((run) => run.stageId === stageId);
  const attempt = stageRun?.attempt ?? 1;
  const lastVerdict = lane.verdicts[lane.verdicts.length - 1];
  const outputDir = attemptOutputDir(factoryDir, lane.id, stageId, attempt);
  const directive = workers !== undefined && workers.length > 0
    ? [
      "The attempt that already committed is not repeated.",
      ...workers.map((worker) => worker.state === "reported"
        ? `Node worker ${worker.sessionId} already reported for this attempt: judge its report at ${outputDir}/report.md and ${outputDir}/state.yaml instead of spawning another worker.`
        : `Node worker ${worker.sessionId} is still running this attempt: wait for its completion instead of spawning another worker.`),
      "Record the next verdict with factory_advance, factory_loop_back or factory_escalate. Escalate when you cannot tell.",
    ].join(" ")
    : "The attempt that already committed is not repeated. Continue the current attempt (spawn its node subagent with the brief you composed, or compose it again from the node's skill) and record the next verdict with factory_advance, factory_loop_back or factory_escalate. Escalate when you cannot tell.";
  const lines = [
    `[factory] Lane ${lane.id} ("${lane.title}") resumes after its leader conversation had no live run.`,
    `Current stage: "${stageId}", attempt ${attempt}; lane status: ${lane.status}.`,
    lastVerdict
      ? `Last recorded verdict: ${lastVerdict.decision} on stage "${lastVerdict.stageId}" — ${lastVerdict.reason} (${lastVerdict.at}).`
      : "No verdict has been recorded yet.",
    `Last recorded progress: ${lane.updatedAt}.`,
    directive,
  ];
  return lines.join("\n");
}

/** The message a lane leader receives when resuming a lane whose engaged worker is still running: wait for its
 * completion instead of spawning another worker. Never looks like the delegate brief. */
export function composeResumeWaitPrompt(
  lane: Pick<FactoryLane, "id" | "title">,
  stageId: string,
  attempt: number,
  workerIds: readonly string[],
): string {
  const one = workerIds.length === 1;
  const subject = one ? `Node worker ${workerIds[0]}` : `Node workers ${workerIds.join(", ")}`;
  return [
    `[factory] Lane ${lane.id} ("${lane.title}") — stage "${stageId}", attempt ${attempt}.`,
    `${subject} ${one ? "is" : "are"} still running this attempt. Wait for ${one ? "its" : "their"} completion instead of spawning another worker; the gateway will wake you when ${one ? "it reports" : "they report"}.`,
  ].join("\n");
}

/** The operator's answer and the card's own context, carried in any message an answered card sends the leader. */
function decisionAnswerBlock(decision: FactoryDecision): string {
  const answer = decision.answer === undefined ? "" : formatDecisionAnswer(decision, decision.answer).trim();
  return [
    `Operator's answer to decision ${decision.id} ("${decision.impact.headline}"): ${answer !== "" ? answer : "(recorded)"}`,
    `What changed: ${decision.whatChanged.trim()}`,
    `Why blocked: ${decision.whyBlocked.trim()}`,
    `Recommended: ${decision.recommendation.trim()}`,
  ].join("\n");
}

/** The message a new or replacement lane leader receives in recovery when the current attempt's engaged worker has
 * ended without reporting: the guard reconciles it, so the leader is not told to spawn another worker. */
export function composeRecoveryEndedWorkerPrompt(
  lane: Pick<FactoryLane, "id" | "title">,
  stageId: string,
  attempt: number,
  workerIds: readonly string[],
): string {
  const subject = workerIds.length === 1 ? `Node worker ${workerIds[0]}` : `Node workers ${workerIds.join(", ")}`;
  return [
    `[factory] Lane ${lane.id} ("${lane.title}") — stage "${stageId}", attempt ${attempt}.`,
    `${subject} ended this attempt without reporting. The gateway's guard will nudge ${workerIds.length === 1 ? "it" : "them"} and wake you when ${workerIds.length === 1 ? "it" : "they"} settles again; do not spawn another worker for this attempt yet.`,
  ].join("\n");
}

/** The one-line description a stall card and nudge carry: the stage, attempt and what the gateway last saw. */
export function stallSight(lane: FactoryLane): string {
  const stageId = lane.currentStageId ?? "(none)";
  const stageRun = [...lane.stageRuns].reverse().find((run) => run.stageId === stageId);
  const attempt = stageRun?.attempt ?? 1;
  const lastVerdict = lane.verdicts[lane.verdicts.length - 1];
  const verdict = lastVerdict ? `last verdict ${lastVerdict.decision} on "${lastVerdict.stageId}" (${lastVerdict.reason})` : "no verdict yet";
  return `stage "${stageId}", attempt ${attempt}; ${verdict}; last progress ${lane.updatedAt}`;
}

const trimmed = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);
/** A directory a request or a group names: blank and absent both mean nothing was said, and a real path is kept as
 * written, never trimmed. */
const namedDir = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined);
/** The lane's repository directory on this machine: the folder a request or a group names, put through the same
 * rule a new session's working directory goes through (`existingDirectory`), so the display path a Folder picker
 * suggests (`~/Projects/HUI/`) resolves to the directory it stands for and a folder that is not there is refused
 * before a worker, a worktree or a lane exists rather than by git's own realpath failure. */
async function existingRepoDir(named: string): Promise<string> {
  try {
    return await existingDirectory(named);
  } catch (error) {
    throw new FactoryValidationError(error instanceof Error ? error.message : String(error));
  }
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a pinned worker a request named is known and connected, so a lane pinned to it may queue for its cap. */
function pinnedWorkerCanQueue(worker: string, stats: readonly FactoryWorkerView[]): boolean {
  const view = stats.find((each) => each.id === worker || (each.name !== undefined && each.name === worker));
  if (!view) return false;
  return view.id === "local" || view.connected === true;
}

/** The lanes the store already holds that still occupy a worker, as worker selection reads them. */
function occupiedLanes(state: FactoryState, injected: readonly FactoryActiveLane[] | undefined): FactoryActiveLane[] {
  const active: FactoryActiveLane[] = [];
  for (const lane of state.lanes) {
    if (lane.worker !== undefined && FACTORY_SLOT_LANE_STATUSES.includes(lane.status)) {
      active.push({ worker: lane.worker, createdAt: lane.createdAt, lastAssignedAt: lane.updatedAt });
    }
  }
  return [...active, ...(injected ?? [])];
}

/** The connected worker ids the implicit `default` pool lists beside this machine. */
const connectedWorkerIds = (workers: readonly FactoryWorkerView[]): string[] =>
  workers.filter((worker) => worker.connected && worker.id !== "local").map((worker) => worker.id);

/** A worker the caller named: it must exist, be connected and be under its pool's lane cap. */
function pinnedWorker(options: {
  worker: string;
  pools: readonly FactoryWorkerPool[];
  pool: string;
  stats: readonly FactoryWorkerView[];
  activeLanes: readonly FactoryActiveLane[];
}): { id: string } {
  const view = options.stats.find((each) => each.id === options.worker || (each.name !== undefined && each.name === options.worker));
  if (!view) throw new WorkerPoolUnavailableError(`Unknown worker: ${options.worker}`);
  if (view.id !== "local" && !view.connected) throw new WorkerPoolUnavailableError(`Worker "${view.id}" is not connected.`);
  const cap = options.pools.find((each) => each.name === options.pool)?.maxLanesPerWorker ?? DEFAULT_MAX_LANES_PER_WORKER;
  const running = options.activeLanes.filter((lane) => lane.worker === view.id || (view.name !== undefined && lane.worker === view.name)).length;
  if (running >= cap) throw new WorkerPoolUnavailableError(`Worker "${view.id}" already runs ${running} lane(s); its pool allows ${cap}.`);
  return { id: view.id };
}

/** Whether `candidate` (resolved against the checkout when relative) sits inside `root` after symlink resolution. */
async function containedPath(root: string, candidate: string): Promise<string> {
  const realRoot = await realpath(root).catch(() => resolve(root));
  const absolute = isAbsolute(candidate) ? resolve(candidate) : resolve(realRoot, candidate);
  let real: string;
  try {
    real = await realpath(absolute);
  } catch {
    const parent = await realpath(dirname(absolute)).catch(() => undefined);
    real = parent === undefined ? absolute : join(parent, basename(absolute));
  }
  if (real === realRoot || real.startsWith(realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`)) return real;
  throw new FactoryToolRefusal("artifact_outside_checkout", `Artifact path is outside the lane's checkout (${realRoot}): ${candidate}`);
}

/** The preview fields a decision, option or question option may carry, refusing a remote image or video URL a card
 * would make the browser fetch. */
function previewOf(value: Record<string, unknown>): FactoryDecisionPreviewFields {
  const fields: FactoryDecisionPreviewFields = {};
  for (const key of ["preview", "previewHtml", "previewImage", "previewVideo", "previewMermaid"] as const) {
    const text = trimmed(value[key]);
    if (text === undefined) continue;
    if (key === "previewImage" && !isImagePreviewUrl(text)) {
      throw new FactoryToolRefusal("invalid_request", "previewImage must be a /__hui/media/... or data:image/... URL.");
    }
    if (key === "previewVideo" && !isVideoPreviewUrl(text)) {
      throw new FactoryToolRefusal("invalid_request", "previewVideo must be a /__hui/media/... or data:video/... URL.");
    }
    fields[key] = text;
  }
  if (fields.previewHtml === undefined) {
    const proof = trimmed(value["proof"]);
    if (proof !== undefined) fields.previewHtml = proof;
  }
  return fields;
}

/** The decision options accepted by `factory_escalate`, normalized into the ledger's option shape. */
function escalationOptions(raw: unknown): FactoryDecisionOption[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new FactoryToolRefusal("invalid_request", "options must be a non-empty list of { id, label, recommended? }.");
  }
  const seen = new Set<string>();
  const seenLabels = new Set<string>();
  let recommended = 0;
  const options: FactoryDecisionOption[] = raw.map((entry, index) => {
    if (!isRecord(entry)) throw new FactoryToolRefusal("invalid_request", `options[${index}] must be an object.`);
    const id = trimmed(entry["id"]);
    const label = trimmed(entry["label"]);
    if (!id || !label) throw new FactoryToolRefusal("invalid_request", `options[${index}] needs an id and a label.`);
    if (seen.has(id)) throw new FactoryToolRefusal("invalid_request", `options names "${id}" twice.`);
    seen.add(id);
    if (seenLabels.has(label)) throw new FactoryToolRefusal("invalid_request", `options names label "${label}" twice.`);
    seenLabels.add(label);
    const description = trimmed(entry["detail"]) ?? trimmed(entry["description"]) ?? trimmed(entry["consequence"]);
    const recommendedFlag = entry["recommended"] === true;
    if (recommendedFlag) recommended += 1;
    const option: FactoryDecisionOption = { id, label, ...previewOf(entry) };
    if (description !== undefined) option.description = description;
    if (trimmed(entry["consequence"]) !== undefined) option.consequence = trimmed(entry["consequence"]);
    if (recommendedFlag) option.recommended = true;
    if (isRecord(entry["metrics"])) {
      const metrics: Record<string, string | number> = {};
      for (const [key, value] of Object.entries(entry["metrics"])) {
        if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) metrics[key] = value;
      }
      option.metrics = metrics;
    }
    const diffSize = trimmed(entry["diffSize"]);
    if (diffSize !== undefined) option.diffSize = diffSize;
    const openRisk = trimmed(entry["openRisk"]);
    if (openRisk !== undefined) option.openRisk = openRisk;
    const action = trimmed(entry["action"]);
    if (action !== undefined) {
      if (!FACTORY_DECISION_OPTION_ACTIONS.includes(action as FactoryDecisionOptionAction)) {
        throw new FactoryToolRefusal("invalid_request", `options[${index}].action must be one of ${FACTORY_DECISION_OPTION_ACTIONS.join(", ")}.`);
      }
      option.action = action as FactoryDecisionOptionAction;
    }
    if (Array.isArray(entry["artifactIds"])) {
      const ids = entry["artifactIds"].filter((value): value is string => typeof value === "string" && value.trim() !== "");
      if (ids.length > 0) option.artifactIds = ids;
    }
    return option;
  });
  if (recommended !== 1) {
    throw new FactoryToolRefusal("invalid_request", "options must carry exactly one option with recommended: true.");
  }
  return options;
}

function escalationQuestionOption(raw: unknown, where: string): FactoryDecisionQuestion["options"][number] {
  if (!isRecord(raw)) throw new FactoryToolRefusal("invalid_request", `${where} must be an object.`);
  const label = trimmed(raw["label"]);
  if (!label) throw new FactoryToolRefusal("invalid_request", `${where} needs a label.`);
  const option: FactoryDecisionQuestion["options"][number] = { label, ...previewOf(raw) };
  const description = trimmed(raw["description"]);
  if (description !== undefined) option.description = description;
  return option;
}

/** The 1-8 questions accepted by `factory_escalate`, or undefined to derive one from the options. */
function escalationQuestions(raw: unknown): FactoryDecisionQuestion[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new FactoryToolRefusal("invalid_request", "questions must be a non-empty list.");
  }
  if (raw.length > FACTORY_DECISION_QUESTION_MAX) {
    throw new FactoryToolRefusal("invalid_request", `questions carries at most ${FACTORY_DECISION_QUESTION_MAX} questions.`);
  }
  return raw.map((entry, index) => {
    const where = `questions[${index}]`;
    if (!isRecord(entry)) throw new FactoryToolRefusal("invalid_request", `${where} must be an object.`);
    const header = trimmed(entry["header"]);
    const question = trimmed(entry["question"]);
    if (!header || !question) throw new FactoryToolRefusal("invalid_request", `${where} needs a header and a question.`);
    const input = entry["input"] === undefined ? "options" : entry["input"];
    if (input !== "options" && input !== "slider" && input !== "text") {
      throw new FactoryToolRefusal("invalid_request", `${where}.input must be options, slider or text.`);
    }
    if (entry["multiSelect"] !== undefined && typeof entry["multiSelect"] !== "boolean") {
      throw new FactoryToolRefusal("invalid_request", `${where}.multiSelect must be a boolean.`);
    }
    if (input === "options") {
      if (!Array.isArray(entry["options"]) || entry["options"].length === 0) {
        throw new FactoryToolRefusal("invalid_request", `${where}.options must be a non-empty list.`);
      }
      return {
        header, question, input,
        multiSelect: entry["multiSelect"] === true,
        options: entry["options"].map((option, at) => escalationQuestionOption(option, `${where}.options[${at}]`)),
      };
    }
    if (Array.isArray(entry["options"]) && entry["options"].length > 0) {
      throw new FactoryToolRefusal("invalid_request", `${where} is a ${input} question and takes no options.`);
    }
    if (input === "slider") {
      const min = entry["min"];
      const max = entry["max"];
      if (typeof min !== "number" || !Number.isFinite(min) || typeof max !== "number" || !Number.isFinite(max)) {
        throw new FactoryToolRefusal("invalid_request", `${where} needs a numeric min and max.`);
      }
      if (min >= max) throw new FactoryToolRefusal("invalid_request", `${where}.min must be below max.`);
      const step = entry["step"] === undefined ? 1 : entry["step"];
      if (typeof step !== "number" || !Number.isFinite(step) || step <= 0) {
        throw new FactoryToolRefusal("invalid_request", `${where}.step must be above zero.`);
      }
      const unit = trimmed(entry["unit"]);
      return { header, question, multiSelect: false, options: [], input, min, max, step, ...(unit ? { unit } : {}) };
    }
    const placeholder = trimmed(entry["placeholder"]);
    return { header, question, multiSelect: false, options: [], input, ...(placeholder ? { placeholder } : {}) };
  });
}

/**
 * The message a leader receives for one attempt: a one-line header naming the lane, stage and attempt, then the node
 * brief wrapped in the leader-directed directive (`composeLeaderBrief`), so the leader delegates the attempt — a fresh
 * subagent through `sessions_spawn`, or the lane's worker for `verify` — and ends its turn until the completion event
 * wakes it, instead of acting as the node itself. The node brief travels verbatim inside it.
 */
function briefPrompt(
  lane: FactoryLane,
  stage: { id: string; skill: string },
  attempt: number,
  composed: { brief: string; route?: string; model?: string },
): string {
  const header = `[factory] Lane ${lane.id} ("${lane.title}") — stage "${stage.id}", attempt ${attempt}.`;
  const directive = composeLeaderBrief({
    lane: { id: lane.id, title: lane.title },
    stage: { id: stage.id, skill: stage.skill },
    attempt,
    brief: composed.brief,
    ...(composed.route !== undefined ? { route: composed.route } : {}),
    ...(composed.model !== undefined ? { model: composed.model } : {}),
  });
  return [header, directive].join("\n\n");
}

/** A short opening prompt for a leader conversation opened while resuming or recovering a lane whose truth message (a
 * worker report or a wait) follows separately: the host ignores it, and the engine delivers its own message. */
function leaderOpeningPrompt(lane: Pick<FactoryLane, "id" | "title">, stageId: string, attempt: number): string {
  return `[factory] Lane ${lane.id} ("${lane.title}") — you lead stage "${stageId}", attempt ${attempt}.`;
}

/** The leader conversation's own title: the lane's title under a fixed prefix, clipped as a whole to the session
 * registry's name bound (`SESSION_TITLE_MAX`) so a lane title at the Factory's own bound still opens a conversation. */
export function leaderSessionTitle(laneTitle: string): string {
  const title = `Factory lane: ${laneTitle}`;
  return title.length <= SESSION_TITLE_MAX ? title : `${title.slice(0, SESSION_TITLE_MAX - 1).trimEnd()}…`;
}

/** How many files one earlier settled attempt names in a brief, and how many settled attempts a brief lists. An
 * attempt's `report.md` and `state.yaml` are named first, then the remaining files alphabetically, up to the bound. */
const BRIEF_EARLIER_ATTEMPT_FILES = 8;
const BRIEF_EARLIER_ATTEMPTS = 6;
/** Bounds on the project-memory notes a brief carries: the newest 12, each clipped to 300 characters (a stored note
 * is at most `FACTORY_MEMORY_NOTE_LIMIT`) and 1200 characters of notes together. */
const BRIEF_MEMORY_NOTES = 12;
const BRIEF_MEMORY_NOTE_CHARS = 300;
const BRIEF_MEMORY_CHARS = 1_200;
/** The files an earlier attempt is always listed by, in this order, because they are what the leader and the next
 * node read. */
const BRIEF_EARLIER_ATTEMPT_FIRST = ["report.md", "state.yaml"];
/** Bounds on the open follow-ups assigned to the lane that a brief carries: the newest 8. */
const BRIEF_FOLLOWUPS = 8;
const BRIEF_FOLLOWUP_TITLE_CHARS = 120;
const BRIEF_FOLLOWUP_PROBLEM_CHARS = 300;

/** Collapse a value to one line and clip it, so a brief section stays bounded however long the value is. */
function briefLine(text: string, limit: number): string {
  const collapsed = text.replace(/\s+/gu, " ").trim();
  return collapsed.length <= limit ? collapsed : `${collapsed.slice(0, limit - 1).trimEnd()}…`;
}

/**
 * The repository's project memory as a brief carries it: the newest notes of `FACTORY_DIR/memory/<repo>.md`,
 * at most `BRIEF_MEMORY_NOTES`, each clipped to `BRIEF_MEMORY_NOTE_CHARS` and together within `BRIEF_MEMORY_CHARS`,
 * newest first. Undefined when the file holds no note or cannot be read: a memory read never fails a brief.
 */
async function briefMemoryNotes(factoryDir: string, repoDir: string): Promise<{ path: string; notes: string[] } | undefined> {
  let memory: ProjectMemory;
  try {
    memory = await readProjectMemory({ dir: join(factoryDir, "memory"), repo: repoDir });
  } catch {
    return undefined;
  }
  const notes: string[] = [];
  let chars = 0;
  for (const entry of [...parseMemoryEntries(memory.text)].reverse()) {
    if (notes.length >= BRIEF_MEMORY_NOTES) break;
    const note = briefLine(entry.text, BRIEF_MEMORY_NOTE_CHARS);
    if (note === "") continue;
    if (chars + note.length > BRIEF_MEMORY_CHARS) break;
    notes.push(note);
    chars += note.length;
  }
  return notes.length === 0 ? undefined : { path: memory.path, notes };
}

/** The file names that exist in one attempt directory: files only, at most `BRIEF_EARLIER_ATTEMPT_FILES`. `report.md`
 * and `state.yaml` come first, in that order, because they are what the leader and the next node read; the rest
 * follow alphabetically. A directory that is absent or unreadable answers none, so an attempt that left nothing
 * behind is never listed. */
async function attemptFileNames(dir: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const names = entries.filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
  const first = BRIEF_EARLIER_ATTEMPT_FIRST.filter((name) => names.includes(name));
  const rest = names.filter((name) => !first.includes(name));
  return [...first, ...rest].slice(0, BRIEF_EARLIER_ATTEMPT_FILES);
}

/**
 * The lane's settled attempts a brief may list: runs that settled `passed` or `failed` (never the attempt being
 * composed), in ledger order, the newest `BRIEF_EARLIER_ATTEMPTS`.
 */
function settledAttemptsOf(lane: FactoryLane, stageId: string, attempt: number): FactoryStageRun[] {
  return lane.stageRuns
    .filter((run) => (run.status === "passed" || run.status === "failed") && !(run.stageId === stageId && run.attempt === attempt))
    .slice(-BRIEF_EARLIER_ATTEMPTS);
}

/**
 * The settled attempts as a brief names them: only those that still hold files in their own attempt directory, each
 * with the directory and the file names on disk. On a loop-back the failed attempt that sent the lane back comes
 * first, so the node reads the report that failed before anything older. Undefined when none left files behind.
 */
async function briefEarlierAttempts(
  factoryDir: string,
  laneId: string,
  settled: readonly FactoryStageRun[],
  loopBack?: FactoryLoopBackContext,
): Promise<FactoryBriefEarlierAttempt[] | undefined> {
  const listed = (await Promise.all(settled.map(async (run): Promise<FactoryBriefEarlierAttempt | undefined> => {
    const dir = attemptOutputDir(factoryDir, laneId, run.stageId, run.attempt);
    const files = await attemptFileNames(dir);
    if (files.length === 0) return undefined;
    const loopBackFrom = loopBack !== undefined && run.stageId === loopBack.fromStageId && run.attempt === loopBack.fromAttempt;
    const status: "passed" | "failed" = run.status === "passed" ? "passed" : "failed";
    return { stageId: run.stageId, attempt: run.attempt, status, dir, files, ...(loopBackFrom ? { loopBackFrom: true } : {}) };
  }))).filter((each): each is FactoryBriefEarlierAttempt => each !== undefined);
  if (listed.length === 0) return undefined;
  return [...listed.filter((each) => each.loopBackFrom === true), ...listed.filter((each) => each.loopBackFrom !== true)];
}

/** What one lane entry says about its brief, in the shape the verdict tools report as `nextBrief`. */
function briefDeliveryOf(entry: FactoryLaneEntry): FactoryBriefDelivery {
  return {
    delivered: entry.prompted,
    ...(entry.delivery !== undefined ? { delivery: entry.delivery } : {}),
    ...(entry.error !== undefined ? { error: entry.error } : {}),
  };
}

export class FactoryEngine {
  readonly #store: FactoryStore;
  readonly #deps: FactoryEngineDeps;
  readonly #factoryDir: string;
  readonly #workersFile: string;
  readonly #now: () => Date;
  readonly #readNodeSkill: (skill: string, repoDir: string) => Promise<{ text: string; path: string } | undefined>;
  readonly #stageMedia: (root: string, paths: readonly string[]) => Promise<PresentedMedia[]>;
  /** Lanes recovery already re-entered (or already reported leaderless), so a second recovery does nothing. */
  readonly #recovered = new Set<string>();
  /** Whether the leftover Arena checkout sweep has succeeded this engine lifecycle. */
  #arenaSwept = false;
  /** Per-lane in-flight leader creation so concurrent entries share one session instead of opening two. */
  readonly #startingLeaders = new Map<string, Promise<{ sessionId: string } | { stopped: true } | { error: string }>>();
  /** Per-lane tail for leader-unavailable card writes so concurrent failures deduplicate against each other. */
  readonly #leaderCardChain = new Map<string, Promise<void>>();
  /** The queued-lane drain in flight, and whether a slot freed while it ran so another pass is due. */
  #drainPromise: Promise<void> | undefined;
  #drainAgain = false;
  /** Leader launches a queued-lane start has set going, so `drainQueue` can wait for them too. */
  readonly #pendingLeaderLaunches = new Set<Promise<void>>();

  constructor(deps: FactoryEngineDeps) {
    this.#deps = deps;
    this.#store = deps.store;
    this.#factoryDir = deps.factoryDir ?? FACTORY_DIR;
    this.#workersFile = deps.workersFile ?? FACTORY_WORKERS_FILE;
    this.#now = deps.now ?? (() => new Date());
    this.#readNodeSkill = deps.readNodeSkill
      ?? ((skill, repoDir) => resolveNodeSkill(skill, { factoryDir: this.#factoryDir, repoDir }));
    this.#stageMedia = deps.stageMedia ?? ((root, paths) => stagePresentedMedia(root, paths));
    // Every committed transition that can leave a worker slot free gives the queue a pass: the drain is
    // background work, so the tool call or route that freed the slot never waits for another lane's checkout or
    // leader conversation to start.
    this.#store.subscribe((update) => {
      if (!update.state.lanes.some((lane) => lane.status === "queued")) return;
      if (update.events.some((event) => FACTORY_SLOT_FREE_EVENTS.has(event.type))) this.#scheduleDrain();
    });
  }

  /** Whether `Settings → Labs → labs.factory` is on: while it is off the engine acts on nothing. */
  #previewOn(): Promise<boolean> {
    return factoryPreviewEnabled(this.#deps.settings);
  }

  /**
   * Recovery then the settle guard's startup reconciliation and long safety-net sweep: what gateway start calls once
   * beside the other startup recovery. While `labs.factory` is off it does nothing at all and arms no timer, so
   * turning the preview off leaves every lane record untouched. `rearmWatchers: false` (the gateway's watcher
   * registry could not be loaded) still recovers lanes and arms the guard but skips re-arming shepherd watchers.
   */
  async start(options: { rearmWatchers?: boolean } = {}): Promise<FactoryRecoveryOutcome[]> {
    if (!(await this.#previewOn())) {
      // The preview is off now: a cache left true by a previous shutdown must not keep claiming completions.
      this.#deps.guard?.stop();
      return [];
    }
    await this.#upgradeLegacyBuiltinPipelines();
    const recovered = await this.recover();
    if (options.rearmWatchers !== false) await this.#rearmShepherdWatchers();
    await this.#deps.guard?.start();
    return recovered;
  }

  /**
   * Upgrade the pipeline of every lane still in hand whose stored pipeline is exactly one of the previous built-in
   * `default-sdlc` snapshots to the current built-in one. A lane keeps its own copy of the pipeline it started on, so
   * a lane created before the early-stage or shepherd loops would otherwise keep missing its retry arcs. Only those
   * exact snapshots are rewritten: a lane on the current built-in, a user's own pipeline called `default-sdlc`, a
   * lane no longer in hand and a changed copy are all left as they are, and a lane already upgraded writes nothing,
   * so calling `start` again changes nothing.
   */
  async #upgradeLegacyBuiltinPipelines(): Promise<void> {
    const state = await this.#store.read();
    for (const lane of state.lanes) {
      if (!FACTORY_ACTIVE_LANE_STATUSES.includes(lane.status)) continue;
      const upgraded = upgradeLegacyBuiltinPipeline(lane.pipeline);
      if (upgraded === undefined) continue;
      await this.#store.updateLanePipeline({ laneId: lane.id, pipeline: upgraded });
    }
  }

  /** Stop the settle guard's timers. `forShutdown` keeps its preview cache for teardown settling in the same process. */
  stop(options: { forShutdown?: boolean } = {}): void {
    this.#arenaSwept = false;
    this.#deps.guard?.stop(options);
  }

  #runTokenOf(sessionId: string): string {
    return this.#deps.sessions.runToken?.(sessionId) ?? `r:0@${this.#now().toISOString()}`;
  }

  /** The lane and state a tool call names, refusing an unknown lane before anything else is read. */
  async #laneNamed(laneParam: unknown): Promise<{ lane: FactoryLane; state: FactoryState }> {
    const laneId = trimmed(laneParam);
    if (!laneId) throw new FactoryToolRefusal("unknown_lane", "A lane id is required.");
    const state = await this.#store.read();
    const lane = state.lanes.find((each) => each.id === laneId);
    if (!lane) throw new FactoryToolRefusal("unknown_lane", `Unknown lane: ${laneId}`);
    return { lane, state };
  }

  #requireLeader(lane: FactoryLane, callerSessionId: string): void {
    if (lane.leaderSessionId === undefined || lane.leaderSessionId !== callerSessionId) {
      throw new FactoryToolRefusal("wrong_caller", `Only the lane's leader conversation may call this tool (caller ${callerSessionId || "(none)"}).`);
    }
  }

  #requireCurrentStage(lane: FactoryLane, stageParam: unknown, options: { allowPaused?: boolean; allowWaiting?: boolean } = {}): string {
    const stageId = trimmed(stageParam);
    if (!stageId) throw new FactoryToolRefusal("stale_stage", "A stage is required.");
    const statusAllows = lane.status === "running"
      || (options.allowPaused === true && lane.status === "paused")
      || (options.allowWaiting === true && lane.status === "waiting_decision");
    if (!statusAllows || lane.currentStageId !== stageId) {
      throw new FactoryToolRefusal("stale_stage", `Stage "${stageId}" is not the lane's current running stage ("${lane.currentStageId ?? "none"}", lane ${lane.status}).`);
    }
    return stageId;
  }

  /** Run one tool body, turning a typed refusal into the settled failure result. */
  async #settle(body: () => Promise<FactoryToolResult>): Promise<FactoryToolResult> {
    try {
      return await body();
    } catch (error) {
      if (error instanceof FactoryToolRefusal) return { ok: false, code: error.code, error: error.message };
      if (error instanceof FactoryValidationError) return { ok: false, code: "invalid_request", error: error.message };
      if (error instanceof PipelineValidationError) return { ok: false, code: "verdict_not_allowed", error: error.message };
      if (error instanceof ManifestValidationError) return { ok: false, code: "invalid_manifest", error: error.message };
      if (error instanceof FactoryNotFoundError) return { ok: false, code: "unknown_lane", error: error.message };
      if (error instanceof FactoryConflictError) return { ok: false, code: "verdict_not_allowed", error: error.message };
      throw error;
    }
  }

  /**
   * Collect a lane's follow-ups into the ledger through the injected collector. Collection is a convenience of the
   * ledger, never the tool call's outcome: a collector that throws is recorded as a lane note and the tool still
   * settles as it would have.
   */
  async #collectFollowups(laneId: string): Promise<void> {
    const port = this.#deps.followups;
    if (port === undefined) return;
    try {
      await port.collect(laneId);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.#store.recordArtifact({
        laneId,
        kind: "note",
        label: "Follow-up collection failed",
        content: `The lane's follow-ups were not collected: ${message}`,
      }).catch(() => undefined);
    }
  }

  /** Refuse a pipeline at launch when any stage's node skill does not resolve through the skill layers, naming the
   * pipeline source, stage and skill before any worker, worktree or lane exists. */
  async #validateStageSkills(pipeline: FactoryPipeline, source: string, repoDir: string): Promise<void> {
    const missing: string[] = [];
    for (const [index, stage] of pipeline.stages.entries()) {
      const skill = await this.#readNodeSkill(stage.skill, repoDir);
      if (skill === undefined) {
        missing.push(`stages[${index}].skill names unknown node skill "${stage.skill}" for stage "${stage.id}"`);
      }
    }
    if (missing.length > 0) {
      throw new PipelineValidationError(`${source}: ${missing.join("; ")}`);
    }
  }

  /** Refuse a pipeline at launch when a stage pins a `model:` the gateway's PI model catalog does not hold, naming the
   * pipeline source, the stage's index and id, before any worker, worktree, spec or lane exists. Format and mutual
   * exclusion with `route`/`routes` were already checked when the pipeline was validated; this is the catalog check.
   * Only a stage that names a model reads the catalog, and an empty or unavailable catalog never blocks, matching
   * `sessions_spawn`'s own model check. */
  async #validateStageModels(pipeline: FactoryPipeline, source: string): Promise<void> {
    const pinned = pipeline.stages
      .map((stage, index) => ({ stage, index, model: stage.model?.trim() ?? "" }))
      .filter((each) => each.model !== "");
    if (pinned.length === 0) return;
    const available: readonly string[] = await Promise.resolve()
      .then(() => this.#deps.availableModels?.() ?? [])
      .catch(() => []);
    if (available.length === 0) return;
    const unknown = pinned
      .filter((each) => !available.includes(each.model))
      .map((each) => `stages[${each.index}].model names unknown model "${each.model}" for stage "${each.stage.id}"`);
    if (unknown.length > 0) throw new PipelineValidationError(`${source}: ${unknown.join("; ")}`);
  }

  /**
   * Re-arm the shepherd watcher of every lane still in hand that has a recorded pull request URL. The watcher
   * command can change between releases, and the ensure call is idempotent: a live or settled watcher with a current
   * command is left alone and an older one is replaced. This re-arm passes `reportInitial: true`, so a watcher started
   * or switched here reads existing red checks, unmarked reviews/comments and conflicts on its first poll as a
   * change wake rather than a quiet baseline, letting a gateway restart surface state nobody handled; a live current
   * watcher stays left alone and keeps its in-memory baseline. A lane that ended (completed, failed or closed) or is
   * queued starts nothing.
   */
  async #rearmShepherdWatchers(): Promise<void> {
    if (this.#deps.shepherd === undefined) return;
    const state = await this.#store.read();
    for (const lane of state.lanes) {
      if (!FACTORY_ACTIVE_LANE_STATUSES.includes(lane.status) || lane.status === "queued") continue;
      const href = lanePullRequestUrl(state, lane.id);
      if (href === undefined) continue;
      const artifact = [...state.artifacts].reverse().find(
        (each) => each.laneId === lane.id && each.kind === "pr" && each.href?.trim() === href,
      );
      await this.#watchPullRequest(lane, href, artifact?.stageId, { reportInitial: true });
    }
  }

  /** Resolve the current stage's brief for one running lane, with the route or raw model it resolved the node runs
   * on and, for an answered decision, the operator's answer and the GitHub step its option approved, which the
   * lane's agent performs, with what GitHub reports for the pull request. */
  async #composeBriefFor(
    lane: FactoryLane,
    state: FactoryState,
    stage: FactoryStage,
    attempt: number,
    loopBack?: FactoryLoopBackContext,
    decisionAnswer?: {
      decisionId: string;
      whatChanged: string;
      whyBlocked: string;
      recommendation: string;
      answer: string;
      action?: FactoryDecisionActionOutcome;
    },
  ): Promise<{ brief: string; route?: string; model?: string }> {
    const settings = await this.#deps.settings();
    const route = resolveNodeRoute(stage, settings.factory.nodeRoutes);
    // A stage pinned to a raw `model:` runs its node on that model: the operator's per-node override still wins,
    // because `resolveNodeModel` answers nothing while an override applies, and the route then names the override.
    const pinnedModel = resolveNodeModel(stage, settings.factory.nodeRoutes);
    const routeModel = route === undefined
      ? undefined
      : settings.models.routes.find((entry) => entry.name === route)?.model?.trim();
    const role = roleLabelForStage(stage.id, stage.skill, route);
    // A route may name no model of its own (`model: ""`), so the node runs on its caller's model: the model the
    // lane's leader conversation runs on, else the primary model the gateway opens a conversation on.
    const model = pinnedModel
      ?? (routeModel !== undefined && routeModel !== "" ? routeModel : await this.#modelForBrief(lane, settings));
    await this.#store.updateStageRunAttribution({
      laneId: lane.id,
      stageId: stage.id,
      attempt,
      role,
      ...(route !== undefined ? { route } : {}),
      ...(model !== undefined ? { model } : {}),
    }).catch(() => undefined);
    const currentIndex = lane.pipeline.stages.findIndex((each) => each.id === stage.id);
    const reads = (stage.reads ?? []).map((name) => {
      const kind = storeArtifactKind(name);
      const found = kind === undefined
        ? undefined
        : [...state.artifacts].reverse().find((artifact) => {
          if (artifact.laneId !== lane.id || artifact.kind !== kind) return false;
          const at = artifact.stageId === undefined ? -1 : lane.pipeline.stages.findIndex((each) => each.id === artifact.stageId);
          return at < currentIndex;
        });
      const path = found?.path ?? found?.href;
      return { name, ...(path !== undefined ? { path } : {}) };
    });
    const outputDir = attemptOutputDir(this.#factoryDir, lane.id, stage.id, attempt);
    // A pull request stage that runs again on a lane that already recorded one is told which pull request to update,
    // so it edits that one on the same branch instead of opening a second.
    const existingPullRequest = stage.skill === "factory-pr" || stage.id === "pr"
      ? lanePullRequestUrl(state, lane.id)
      : undefined;
    const settledAttempts = settledAttemptsOf(lane, stage.id, attempt);
    const earlierAttempts = settledAttempts.length === 0
      ? undefined
      : await briefEarlierAttempts(this.#factoryDir, lane.id, settledAttempts, loopBack);
    const memory = await briefMemoryNotes(this.#factoryDir, lane.repoDir);
    // The newest assigned follow-ups, in ledger order, so a long-lived lane's brief keeps the latest work.
    const followups = state.followups
      .filter((followup) => followup.status === "open" && followup.assignedTo === lane.id)
      .slice(-BRIEF_FOLLOWUPS)
      .map((followup) => ({
        id: followup.id,
        title: briefLine(followup.title, BRIEF_FOLLOWUP_TITLE_CHARS),
        problem: briefLine(followup.problem, BRIEF_FOLLOWUP_PROBLEM_CHARS),
      }));
    // The node skill is resolved after every other read, so its promise is the last thing a brief waits on.
    const skill = await this.#readNodeSkill(stage.skill, lane.repoDir)
      ?? { text: `(the node skill "${stage.skill}" was not found under FACTORY_DIR/pipelines/skills, .hui/factory/skills or the bundled skills)`, path: "(missing)" };
    let shepherd: { prUrl?: string; watcher?: FactoryShepherdWatcherInfo } | undefined;
    if (stage.skill === "factory-shepherd") {
      const prUrl = lanePullRequestUrl(state, lane.id);
      const shepherdPort = this.#deps.shepherd;
      const watcherOf = shepherdPort?.watcherOf;
      let watcher: FactoryShepherdWatcherInfo | undefined;
      const leaderId = lane.leaderSessionId;
      if (
        prUrl !== undefined &&
        leaderId !== undefined &&
        shepherdPort !== undefined &&
        watcherOf !== undefined &&
        await this.#sessionExists(leaderId)
      ) {
        watcher = await watcherOf.call(shepherdPort, { lane, sessionId: leaderId, prUrl }).catch(() => undefined);
      }
      shepherd = { ...(prUrl !== undefined ? { prUrl } : {}), ...(watcher !== undefined ? { watcher } : {}) };
    }
    const brief = composeNodeBrief({
      lane: { id: lane.id, title: lane.title, repoDir: lane.repoDir, cwd: lane.cwd, specPath: laneSpecPath(this.#factoryDir, lane.id) },
      stage,
      attempt: { number: attempt, outputDir },
      skill,
      reads,
      ...(route !== undefined ? { route } : {}),
      ...(pinnedModel !== undefined ? { model: pinnedModel } : {}),
      ...(loopBack ? { loopBack } : {}),
      ...(decisionAnswer !== undefined ? { decisionAnswer } : {}),
      ...(existingPullRequest !== undefined ? { existingPullRequest } : {}),
      ...(earlierAttempts !== undefined ? { earlierAttempts } : {}),
      ...(memory !== undefined ? { memory } : {}),
      ...(followups.length > 0 ? { followups } : {}),
      ...(shepherd !== undefined ? { shepherd } : {}),
    });
    return {
      brief,
      ...(route !== undefined ? { route } : {}),
      ...(pinnedModel !== undefined ? { model: pinnedModel } : {}),
    };
  }

  /**
   * The model a node runs on when its route names none: the model the lane's leader conversation runs on, else the
   * gateway's primary model. Undefined when neither names one, so nothing is recorded. A session record the registry
   * cannot answer leaves the primary model in its place rather than failing the brief.
   */
  async #modelForBrief(lane: FactoryLane, settings: Settings): Promise<string | undefined> {
    const leaderId = lane.leaderSessionId;
    const record = leaderId === undefined
      ? undefined
      : await Promise.resolve().then(() => this.#deps.sessions.sessionOf?.(leaderId)).catch(() => undefined);
    const leaderModel = record?.model?.trim();
    if (leaderModel !== undefined && leaderModel !== "") return leaderModel;
    const primary = settings.models.primary.trim();
    return primary === "" ? undefined : primary;
  }

  /** Record that a stage brief never reached the leader: the transition that produced it has already committed, so the
   * ledger says why the leader was not told rather than losing the reason with the failed call. The stage and attempt
   * are omitted when the failure was reading the ledger itself, which is before either is known: the note then names
   * the lane alone. */
  async #noteBriefFailure(laneId: string, stageId: string | undefined, attempt: number | undefined, message: string): Promise<void> {
    const what = stageId !== undefined && attempt !== undefined
      ? `The brief for stage "${stageId}", attempt ${attempt} did not reach`
      : "The lane's stage brief did not reach";
    await this.#store.recordArtifact({
      laneId,
      ...(stageId !== undefined ? { stageId } : {}),
      kind: "note",
      label: "Stage brief not delivered",
      content: `${what} the lane's leader conversation: ${message}`,
    }).catch(() => undefined);
  }

  /**
   * Deliver one stage brief into a leader conversation through the session port. A port that refuses the text (the
   * conversation is gone, or its runtime could not be started) never fails the caller: the failure is recorded as a
   * lane note and answered as `{ delivered: false, error }`, so a committed transition still settles.
   */
  async #deliverBrief(
    lane: FactoryLane,
    sessionId: string,
    stageId: string,
    attempt: number,
    text: string,
  ): Promise<FactoryBriefDelivery> {
    try {
      return { delivered: true, delivery: await this.#deps.sessions.deliver(sessionId, text) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.#noteBriefFailure(lane.id, stageId, attempt, message);
      return { delivered: false, error: message };
    }
  }

  /** The loop-back context a just-taken arc leaves in the ledger. */
  #loopBackContext(lane: FactoryLane, fromStageId: string, toStageId: string): FactoryLoopBackContext | undefined {
    const event = [...lane.loopEvents].reverse().find((each) => each.fromStageId === fromStageId && each.toStageId === toStageId);
    if (!event) return undefined;
    // A self-loop has already started the new attempt on the same stage: the brief names the failed attempt, not it.
    const leaving = [...lane.stageRuns].reverse().find((run) => run.stageId === fromStageId && run.status === "failed")
      ?? [...lane.stageRuns].reverse().find((run) => run.stageId === fromStageId);
    const fromStage = lane.pipeline.stages.find((each) => each.id === fromStageId);
    return {
      fromStageId,
      fromAttempt: leaving?.attempt ?? 1,
      reason: event.reason,
      count: lane.loopCounts[`${fromStageId}->${toStageId}`] ?? 1,
      max: fromStage?.maxRetries ?? 0,
    };
  }

  /** The attempt number of the current stage's running attempt, else the next attempt it would get. */
  #currentAttempt(lane: FactoryLane, stageId: string): number {
    const runs = lane.stageRuns.filter((run) => run.stageId === stageId);
    const running = [...runs].reverse().find((run) => run.status === "running" || run.status === "waiting_decision");
    if (running) return running.attempt;
    return runs.reduce((max, run) => Math.max(max, run.attempt), 0) + 1;
  }

  /** Whether a conversation still exists in the session registry; a reading failure counts as gone. */
  async #sessionExists(sessionId: string): Promise<boolean> {
    try {
      return await this.#deps.sessions.exists(sessionId);
    } catch {
      return false;
    }
  }

  /** Whether a node worker is still on its attempt: the host's shared work rule when offered (live run, interrupted
   * run marked to resume, a registered/starting subagent, or a fresh node assignment before its prompt starts), else
   * the narrower live/interrupted checks. The boot mark that outlives a run is not evidence that a worker is at work. */
  async #workerAtWork(sessionId: string): Promise<boolean> {
    // A session deleted from the registry is never at work, whatever live state its old runtime left behind.
    if (!(await this.#sessionExists(sessionId))) return false;
    if (this.#deps.sessions.atWork !== undefined) {
      return await this.#deps.sessions.atWork(sessionId).catch(() => false);
    }
    if (await this.#deps.sessions.live(sessionId).catch(() => false)) return true;
    return await this.#deps.sessions.interruptedRun?.(sessionId).catch(() => false) === true;
  }

  /**
   * Enter the lane's current stage: compose its brief and deliver it into the leader's conversation. A terminal,
   * paused or waiting lane is never entered. A running lane with no leader conversation gets one here, from its own
   * clipped leader title and this brief as its opening prompt: that is the way back for a lane whose leader could not
   * be started and whose escalation card the operator answered with `retry`, and for a paused lane resumed back to
   * `running` whose leader was never recorded. A leader that still cannot be started — or a brief that cannot be
   * composed for a leaderless lane — raises the same escalation card the start does and answers
   * `{ prompted: false, error }`. The leader is often the session that just called a verdict tool from inside its own
   * run, so a busy leader takes the brief queued behind that turn (`delivery: "queued"`); a brief no conversation
   * would take is recorded as a lane note and returned as `{ prompted: false, error }` rather than thrown, so the
   * transition that asked for it still settles — including a brief whose own composition failed, which is noted the
   * same way rather than thrown after a committed advance. An entered decision passes the operator's answer and the
   * GitHub step its option approved into the brief, so the leader reads the instruction the lane's agent performs:
   * merge, or mark the pull request ready, with the repository's own procedure, with what GitHub reports for it now.
   * Returns the brief it composed either way.
   */
  async enterLane(
    laneId: string,
    options: {
      reason?: "start" | "advance" | "resume" | "decision" | "loop_back" | "recovery" | "guard";
      loopBack?: FactoryLoopBackContext;
      decisionId?: string;
      /** Whether a leader that cannot be started raises its escalation card; recovery raises its own card instead. */
      raiseUnavailableCard?: boolean;
      /** The GitHub step the answered decision's option approved, carried into that decision's brief. */
      action?: FactoryDecisionActionOutcome;
    } = {},
  ): Promise<FactoryLaneEntry> {
    let state: FactoryState;
    try {
      state = await this.#store.read();
    } catch (error) {
      // Calling a lane that does not exist is a precondition, not a committed transition: that refusal is the only
      // thing this method still throws. A ledger that cannot be read leaves nothing to enter, so it is a brief that
      // was not delivered and is noted as one.
      const message = error instanceof Error ? error.message : String(error);
      await this.#noteBriefFailure(laneId, undefined, undefined, message);
      return { prompted: false, error: message };
    }
    const lane = state.lanes.find((each) => each.id === laneId);
    if (!lane) throw new FactoryNotFoundError(`Unknown lane: ${laneId}`);
    if (NEVER_NUDGED.has(lane.status) || isTerminalLaneStatus(lane.status)) return { prompted: false };
    if (lane.status !== "running") return { prompted: false };
    const stageId = lane.currentStageId;
    if (stageId === undefined) return { prompted: false };
    const stage = lane.pipeline.stages.find((each) => each.id === stageId);
    if (!stage) return { prompted: false };
    const attempt = this.#currentAttempt(lane, stageId);
    const loopBack = options.loopBack
      ?? (options.reason === "loop_back" ? this.#loopBackContext(lane, stage.id, stage.id) : undefined);
    const via = options.reason === "recovery" ? "recovery" : options.reason === "decision" ? "decision" : "brief";
    const raiseCard = options.raiseUnavailableCard !== false;
    const recordedLeaderId = lane.leaderSessionId;
    const hasLeader = recordedLeaderId !== undefined && await this.#sessionExists(recordedLeaderId);
    const replaceLeaderId = recordedLeaderId !== undefined && !hasLeader ? recordedLeaderId : undefined;
    const guard = this.#deps.guard;

    /** Open a leader conversation when the lane has none (or its recorded one no longer exists), pointing the lane's
     * undelivered leader signals at it. */
    const ensureLeader = async (opening: string): Promise<{ sessionId: string; created: boolean } | { stopped: true } | { error: string }> => {
      if (hasLeader && recordedLeaderId !== undefined) return { sessionId: recordedLeaderId, created: false };
      const started = await this.#startLeader(lane, opening, replaceLeaderId !== undefined ? { replace: replaceLeaderId } : {});
      if ("stopped" in started || "error" in started) return started;
      if (replaceLeaderId !== undefined) await guard?.reassignLeader(lane.id, started.sessionId).catch(() => undefined);
      return { sessionId: started.sessionId, created: true };
    };

    /** Deliver one text message (wait or stage brief) into the leader, replacing a conversation that vanished during
     * the attempt once and re-delivering, and noting a failure once. */
    const deliverText = async (text: string, opening: string): Promise<FactoryLaneEntry> => {
      const ensured = await ensureLeader(opening);
      if ("stopped" in ensured) return { prompted: false };
      if ("error" in ensured) {
        if (raiseCard) await this.#raiseLeaderUnavailableCard(lane, ensured.error);
        return { prompted: false, error: ensured.error };
      }
      let sessionId = ensured.sessionId;
      const send = async (target: string) => {
        try {
          return { delivered: true as const, delivery: await this.#deps.sessions.deliver(target, text) };
        } catch (error) {
          return { delivered: false as const, error: error instanceof Error ? error.message : String(error) };
        }
      };
      let sent = await send(sessionId);
      if (!sent.delivered && !ensured.created && !(await this.#sessionExists(sessionId))) {
        const replaced = await this.#startLeader(lane, opening, { replace: sessionId });
        if ("stopped" in replaced) return { prompted: false };
        if ("error" in replaced) {
          if (raiseCard) await this.#raiseLeaderUnavailableCard(lane, replaced.error);
          return { prompted: false, error: replaced.error, sessionId };
        }
        sessionId = replaced.sessionId;
        await guard?.reassignLeader(lane.id, sessionId).catch(() => undefined);
        sent = await send(sessionId);
      }
      if (sent.delivered) {
        await guard?.beginAssignment({ sessionId, laneId: lane.id, role: "leader", stageId, attempt, via }).catch(() => undefined);
        return { prompted: true, delivery: sent.delivery, sessionId };
      }
      await this.#noteBriefFailure(lane.id, stageId, attempt, sent.error);
      return { prompted: false, error: sent.error, sessionId };
    };

    // On resume, recovery or an answered card the leader is told what is true of an engaged worker of this attempt:
    // a finished report is delivered to be judged, a still-running worker is waited for, and only with nothing in hand
    // does the stage brief go out. An answered card's operator answer always rides in whatever message the leader gets:
    // appended to the report wake or the wait message, and inside the stage brief when that is what goes out.
    const answeredDecision = options.reason === "decision" && options.decisionId !== undefined
      ? state.decisions.find((decision) => decision.id === options.decisionId && decision.answer !== undefined)
      : undefined;
    const answerBlock = answeredDecision === undefined ? undefined : decisionAnswerBlock(answeredDecision);
    const decisionHeadline = answeredDecision?.impact.headline ?? "";
    const guardRecoveryCard = decisionHeadline === "Lane stalled"
      || decisionHeadline === "Lane has no leader"
      || decisionHeadline === "Worker escalation could not reach the Lane Leader";
    const consultWork = options.reason === "resume" || options.reason === "recovery" || options.reason === "decision";
    const work = consultWork && guard !== undefined ? await guard.attemptWork(lane.id).catch(() => undefined) : undefined;
    const attemptWork = work !== undefined && work.stageId === stageId && work.attempt === attempt ? work : undefined;
    const reportedWorkers = attemptWork?.workers.filter((worker) => worker.terminal === "done" || worker.terminal === "escalate") ?? [];
    const cardOpenedAt = answeredDecision?.createdAt;
    const reportedDuringCard = answeredDecision !== undefined
      && reportedWorkers.some((worker) => cardOpenedAt !== undefined
        && worker.terminalAt !== undefined
        && Date.parse(worker.terminalAt) >= Date.parse(cardOpenedAt));
    const reported = options.reason === "decision"
      ? guardRecoveryCard && reportedWorkers.length > 0 || reportedDuringCard
      : reportedWorkers.length > 0;
    if (reported && guard !== undefined) {
      const opening = leaderOpeningPrompt(lane, stageId, attempt);
      const ensured = await ensureLeader(opening);
      if ("stopped" in ensured) return { prompted: false };
      if ("error" in ensured) {
        if (raiseCard) await this.#raiseLeaderUnavailableCard(lane, ensured.error);
        return { prompted: false, error: ensured.error };
      }
      let sessionId = ensured.sessionId;
      const reportOptions = answerBlock !== undefined ? { extra: answerBlock } : {};
      let delivered = await guard.deliverReport(lane.id, stageId, attempt, reportOptions).catch(() => false);
      if (!delivered && !ensured.created && !(await this.#sessionExists(sessionId))) {
        const replaced = await this.#startLeader(lane, opening, { replace: sessionId });
        if ("stopped" in replaced) return { prompted: false, sessionId };
        if ("error" in replaced) {
          if (raiseCard) await this.#raiseLeaderUnavailableCard(lane, replaced.error);
          return { prompted: false, sessionId, error: replaced.error };
        }
        sessionId = replaced.sessionId;
        await guard.reassignLeader(lane.id, sessionId).catch(() => undefined);
        delivered = await guard.deliverReport(lane.id, stageId, attempt, reportOptions).catch(() => false);
      }
      if (!delivered) return { prompted: false, sessionId, error: "The node worker's report did not reach the lane's leader conversation." };
      await guard.beginAssignment({ sessionId, laneId: lane.id, role: "leader", stageId, attempt, via }).catch(() => undefined);
      return { prompted: true, sessionId };
    }
    const runningWorkerIds: string[] = [];
    if (attemptWork !== undefined) {
      for (const worker of attemptWork.workers) {
        if (worker.terminal !== undefined) continue;
        if (await this.#workerAtWork(worker.sessionId)) runningWorkerIds.push(worker.sessionId);
      }
    }
    if (runningWorkerIds.length > 0) {
      const wait = composeResumeWaitPrompt(lane, stageId, attempt, runningWorkerIds);
      return await deliverText(answerBlock !== undefined ? `${wait}\n\n${answerBlock}` : wait, leaderOpeningPrompt(lane, stageId, attempt));
    }
    if (options.reason === "recovery" && attemptWork !== undefined) {
      const endedWorkerIds: string[] = [];
      for (const worker of attemptWork.workers) {
        if (worker.terminal !== undefined) continue;
        if (await this.#sessionExists(worker.sessionId)) endedWorkerIds.push(worker.sessionId);
      }
      if (endedWorkerIds.length > 0) {
        return await deliverText(
          composeRecoveryEndedWorkerPrompt(lane, stageId, attempt, endedWorkerIds),
          leaderOpeningPrompt(lane, stageId, attempt),
        );
      }
    }
    let brief: string;
    let text: string;
    try {
      const decisionAnswer = answeredDecision?.answer === undefined ? undefined : {
        decisionId: answeredDecision.id,
        whatChanged: answeredDecision.whatChanged,
        whyBlocked: answeredDecision.whyBlocked,
        recommendation: answeredDecision.recommendation,
        answer: formatDecisionAnswer(answeredDecision, answeredDecision.answer),
        ...(options.reason === "decision" && options.action !== undefined ? { action: options.action } : {}),
      };
      const composed = await this.#composeBriefFor(lane, state, stage, attempt, loopBack, decisionAnswer);
      brief = composed.brief;
      text = briefPrompt(lane, stage, attempt, composed);
    } catch (error) {
      // The transition that asked for this brief has already committed, so a brief that cannot be composed is noted in
      // the lane rather than thrown over it: the verdict the leader recorded still stands. When the lane has no leader
      // conversation, also raise its escalation card so it never stays `running` with nothing to drive it.
      const message = error instanceof Error ? error.message : String(error);
      await this.#noteBriefFailure(lane.id, stageId, attempt, message);
      if (raiseCard && (recordedLeaderId === undefined || !hasLeader)) await this.#raiseLeaderUnavailableCard(lane, message);
      return { prompted: false, error: message, ...(recordedLeaderId !== undefined ? { sessionId: recordedLeaderId } : {}) };
    }
    return { ...(await deliverText(text, text)), brief };
  }

  /**
   * Start one lane: resolve its repository, pipeline, pool and worker, cut its worktree, create the lane record,
   * launch its Lane Leader conversation, record that leader and deliver the first stage's brief to it. The repository
   * directory is the request's own `cwd`, else the group's `factory.cwd`, else the group's `cwd`; a group that names
   * none of them refuses with `GROUP_PROJECT_MISSING`. Whichever names it, the folder is resolved as a session's
   * working directory is (`~` and a relative path against the home folder) and refused 400 `No such directory:
   * <path>` when it is not an existing directory on this machine, before a worker is picked or a worktree is cut. The
   * worktree is cut from the request's `baseRef`, else the group's stored one while the lane is cut from the group's
   * own directory, else the repository's remote default branch (`chooseLaneBaseRef`, then `createLaneWorktree`).
   *
   * A pool whose workers are all at their lane cap does not refuse the lane: when some worker in the pool or its
   * fallback chain is known and connected, the lane is created `queued` with no worker, checkout or stage run and the
   * queue starts it when a slot frees (`#drainQueuePass`), cutting its checkout then from the newest base. A pool with
   * no worker that could ever take the lane — an unknown pool, or only unknown or disconnected workers — still throws
   * `WorkerPoolUnavailableError` (503). A leader that cannot be started leaves a started lane at `waiting_decision`
   * with an escalation card naming the failure; a first brief the leader's conversation refuses is recorded as a lane
   * note and still answers the started lane, which the stall clock then drives.
   */
  async startLane(input: FactoryStartLaneInput): Promise<FactoryStartLaneResult> {
    const settings = await this.#deps.settings();
    const state = await this.#store.read();
    const group = input.group;
    const binding = groupBindingOf(state, group);
    const groups = await (this.#deps.readSessionGroups ?? readSessionGroups)().catch(() => []);
    const groupConfig = groups.find((each) => each.label === group);
    const groupFactory = groupConfig?.factory;
    // The lane's repository directory: the request's own, then the group's Factory default, then the group's own
    // directory. A group that names none of them refuses with the same sentence `createSession` refuses with.
    const namedRepo = namedDir(input.cwd) ?? namedDir(groupFactory?.cwd) ?? namedDir(groupConfig?.cwd);
    if (namedRepo === undefined) throw new FactoryValidationError(GROUP_PROJECT_MISSING);
    const repoDir = await existingRepoDir(namedRepo);
    // A group's stored `baseRef` describes the group's own directory, so it lends its base only to a lane cut from
    // that directory; a request's own `baseRef` wins over it, and neither leaves the worktrees layer to default.
    const baseRef = await this.#chooseBaseRef({ repoDir, groupConfig, request: input.baseRef });
    const pipelineName = chooseLanePipeline({ ...(input.pipeline ? { request: input.pipeline } : {}), ...(groupFactory?.pipeline ? { groupFactory: groupFactory.pipeline } : {}), ...(binding?.pipeline ? { binding: binding.pipeline } : {}) });
    const resolvedPipeline = await resolvePipelineWithSource({
      ...(pipelineName !== undefined ? { name: pipelineName } : {}),
      repoDir,
      configDir: this.#factoryDir,
      routeNames: settings.models.routes.map((route) => route.name),
    });
    const pipeline: FactoryPipeline = resolvedPipeline.pipeline;
    await this.#validateStageSkills(pipeline, resolvedPipeline.source, repoDir);
    await this.#validateStageModels(pipeline, resolvedPipeline.source);
    const stats = await this.#deps.workerStats();
    const activeLanes = occupiedLanes(state, stats.activeLanes);
    const poolName = chooseLanePool({
      ...(input.workerPool ? { request: input.workerPool } : {}),
      ...(pipeline.workerPool ? { pipeline: pipeline.workerPool } : {}),
      ...(groupFactory?.pool ? { groupFactory: groupFactory.pool } : {}),
      ...(binding?.workerPool ? { binding: binding.workerPool } : {}),
    });
    const pools = await readWorkerPools({ file: this.#workersFile, connectedWorkers: connectedWorkerIds(stats.workers) });
    const named = pools.find((each) => each.name === poolName);
    if (!named) throw new WorkerPoolUnavailableError(`Unknown worker pool: ${poolName}`);
    const wantsWorktree = chooseLaneWorktree({
      ...(input.worktree !== undefined ? { request: input.worktree } : {}),
      ...(groupFactory?.worktree !== undefined ? { groupFactory: groupFactory.worktree } : {}),
      pipeline: pipeline.worktree,
    });
    const launch: FactoryLaneLaunch = {
      worktree: wantsWorktree,
      ...(input.worker !== undefined ? { worker: input.worker } : {}),
      ...(input.branchName !== undefined ? { branchName: input.branchName } : {}),
      ...(input.baseRef !== undefined ? { baseRef: input.baseRef } : {}),
    };
    let worker: string | undefined;
    let workerPool: string | undefined;
    let maxLanesPerWorker: number | undefined;
    let full = false;
    if (input.worker !== undefined) {
      try {
        worker = pinnedWorker({ worker: input.worker, pools, pool: poolName, stats: stats.workers, activeLanes }).id;
        workerPool = poolName;
        maxLanesPerWorker = named.maxLanesPerWorker ?? DEFAULT_MAX_LANES_PER_WORKER;
      } catch (error) {
        if (!(error instanceof WorkerPoolUnavailableError)) throw error;
        // A pinned worker that is known and connected but at its cap queues; an unknown or disconnected one refuses.
        if (!pinnedWorkerCanQueue(input.worker, stats.workers)) throw error;
        full = true;
      }
    } else {
      try {
        const selected = await selectFactoryWorker({
          pools,
          pool: poolName,
          stats: stats.workers,
          activeLanes,
          settings,
          cwd: repoDir,
          now: this.#now,
          run: this.#deps.run,
        });
        worker = selected.worker.id;
        workerPool = selected.pool;
        maxLanesPerWorker = pools.find((each) => each.name === selected.pool)?.maxLanesPerWorker ?? DEFAULT_MAX_LANES_PER_WORKER;
      } catch (error) {
        if (!(error instanceof WorkerPoolUnavailableError)) throw error;
        // Every worker in the pool's chain is at its cap when a known connected one exists, so the lane waits in
        // the pool's queue; when none could ever take it, the refusal stands.
        if (!poolCanQueue({ pools, pool: poolName, stats: stats.workers })) throw error;
        full = true;
      }
    }
    const queueLane = async (): Promise<FactoryStartLaneResult> => {
      const queued = await this.#store.createLane({
        title: input.title,
        prompt: input.prompt,
        group,
        repoDir,
        cwd: repoDir,
        pipeline,
        workerPool: poolName,
        status: "queued",
        launch,
      });
      // A slot could have freed between the selection above and this write: give the queue a pass so the lane is
      // not left waiting behind a free slot.
      this.#scheduleDrain();
      return { lane: await this.#laneAsStored(queued), decisions: [], artifacts: [] };
    };
    if (full || worker === undefined || workerPool === undefined || maxLanesPerWorker === undefined) return queueLane();
    let created: FactoryLaneWorktreeCreation | undefined;
    if (wantsWorktree) {
      created = await this.#deps.worktrees.create({
        repository: repoDir,
        title: input.title,
        ...(input.branchName !== undefined ? { branchName: input.branchName } : {}),
        ...(baseRef !== undefined ? { baseRef } : {}),
      });
    }
    const worktree: FactoryLaneWorktree | undefined = created ? { path: created.path, branch: created.branch, repository: repoDir } : undefined;
    let lane: FactoryLane;
    try {
      lane = await this.#store.createLane({
        title: input.title,
        prompt: input.prompt,
        group,
        repoDir,
        cwd: created?.cwd ?? repoDir,
        pipeline,
        worker,
        workerPool,
        maxLanesPerWorker,
        ...(worktree !== undefined ? { worktree } : {}),
      });
    } catch (error) {
      if (created) await created.rollback().catch(() => undefined);
      // A slot that a concurrent start took between selection and the store write queues the lane instead of losing it.
      if (error instanceof FactoryConflictError && /at its lane cap/u.test(error.message)) return queueLane();
      throw error;
    }
    if (created?.baseFetch !== undefined) {
      const note = baseFetchNote(created.baseFetch, this.#now());
      if (note !== undefined) {
        try {
          await this.#store.recordArtifact({ laneId: lane.id, kind: "note", ...note });
        } catch {
          // A lane note that cannot be recorded never fails the started lane.
        }
      }
    }
    return this.#launchLeader(lane);
  }

  /** The base ref a lane starts from: the request's own, else the group's stored `baseRef` when the lane is cut from
   * the group's own directory, else nothing so the worktrees layer cuts from the repository's remote default. */
  async #chooseBaseRef(input: {
    repoDir: string;
    groupConfig: SessionGroupConfig | undefined;
    request: string | undefined;
  }): Promise<string | undefined> {
    const groupCwd = namedDir(input.groupConfig?.cwd);
    const groupBaseRef = namedDir(input.groupConfig?.baseRef);
    const groupRepoDir = groupCwd === undefined || groupBaseRef === undefined
      ? undefined
      : await existingDirectory(groupCwd).catch(() => undefined);
    return chooseLaneBaseRef({
      ...(input.request !== undefined ? { request: input.request } : {}),
      ...(groupBaseRef !== undefined ? { group: groupBaseRef } : {}),
      ...(groupRepoDir !== undefined ? { groupRepoDir } : {}),
      repoDir: input.repoDir,
    });
  }

  /** Put a running lane's leader to work: write its spec file, compose the first stage's brief, open the leader
   * conversation and deliver the brief. A leader that cannot be started leaves the lane on an escalation card naming
   * the failure; the returned lane is the ledger's record afterwards. */
  async #launchLeader(lane: FactoryLane): Promise<FactoryStartLaneResult> {
    // The lane's spec file lives beside its artifacts so every brief and conversation names a real path.
    try {
      const specFile = laneSpecPath(this.#factoryDir, lane.id);
      await mkdir(dirname(specFile), { recursive: true });
      await writeFile(specFile, lane.prompt, { mode: 0o600 });
    } catch {
      // A spec file that cannot be written never blocks the lane: the ledger still holds the prompt verbatim.
    }
    const firstState = await this.#store.read();
    const firstStage = lane.pipeline.stages[0]!;
    let leaderPrompt: string;
    try {
      const firstBrief = await this.#composeBriefFor(lane, firstState, firstStage, 1);
      leaderPrompt = briefPrompt(lane, firstStage, 1, firstBrief);
    } catch (error) {
      // The lane is already on record, so a brief that cannot be composed is noted in it and the lane goes to the
      // operator with the card a leader that could not be started gets, rather than failing the start half-way.
      const message = error instanceof Error ? error.message : String(error);
      await this.#noteBriefFailure(lane.id, firstStage.id, 1, message);
      return this.#leaderUnavailable(lane, message);
    }
    const leader = await this.#startLeader(lane, leaderPrompt);
    // A lane cannot proceed without its leader: record why in the ledger as an escalation card the operator sees
    // instead of leaving the lane silently dead.
    if ("stopped" in leader) return { lane: await this.#laneAsStored(lane), decisions: [], artifacts: [] };
    if ("error" in leader) return this.#leaderUnavailable(lane, leader.error);
    await this.#deliverBrief(lane, leader.sessionId, firstStage.id, 1, leaderPrompt);
    return { lane: await this.#laneAsStored(lane), decisions: [], artifacts: [] };
  }

  /** Schedule one queued-lane drain pass; a pass in flight gets another turn after it if a slot freed meanwhile. */
  #scheduleDrain(): void {
    if (this.#drainPromise !== undefined) {
      this.#drainAgain = true;
      return;
    }
    this.#drainPromise = (async () => {
      try {
        do {
          this.#drainAgain = false;
          await this.#drainQueuePass();
        } while (this.#drainAgain);
      } catch {
        // A drain that could not read the ledger leaves the queue for the next slot that frees.
      } finally {
        this.#drainPromise = undefined;
      }
    })();
  }

  /** Ask the queue for a pass now, without waiting for it: a saved higher worker cap, a worker that came back or the
   * settle guard's five-minute sweep calls this so a lane whose slot opened without a ledger event still starts. */
  kickQueue(): void {
    this.#scheduleDrain();
  }

  /** Wait for the pass in flight (and any pass it asked for) and the leaders it launched, starting no new pass. */
  async settleQueue(): Promise<void> {
    while (this.#drainPromise !== undefined || this.#pendingLeaderLaunches.size > 0) {
      if (this.#drainPromise !== undefined) await this.#drainPromise;
      const launches = [...this.#pendingLeaderLaunches];
      if (launches.length > 0) await Promise.allSettled(launches);
    }
  }

  /** Drain queued lanes now and wait until no queued lane can start. */
  async drainQueue(): Promise<void> {
    this.#scheduleDrain();
    await this.settleQueue();
  }

  /**
   * One pass over the queued lanes, oldest first: each lane whose pool (or pinned worker) has a free slot is cut a
   * checkout from the newest base and started by `startQueuedLane`; a lane whose pool is still at its cap is left
   * queued while a later lane for another pool may start. Starting reserves the slot in the ledger, then the lane's
   * leader is launched in the background so the pass never waits on another lane's leader boot.
   */
  async #drainQueuePass(): Promise<void> {
    if (!(await this.#previewOn())) return;
    const state = await this.#store.read();
    const queued = state.lanes
      .map((lane, index) => ({ lane, index }))
      .filter(({ lane }) => lane.status === "queued")
      .sort((left, right) => left.lane.createdAt.localeCompare(right.lane.createdAt) || left.index - right.index)
      .map(({ lane }) => lane);
    if (queued.length === 0) return;
    const settings = await this.#deps.settings();
    const stats = await this.#deps.workerStats();
    const pools = await readWorkerPools({ file: this.#workersFile, connectedWorkers: connectedWorkerIds(stats.workers) });
    for (const candidate of queued) {
      const fresh = await this.#store.read();
      const lane = fresh.lanes.find((each) => each.id === candidate.id);
      if (!lane || lane.status !== "queued") continue;
      const activeLanes = occupiedLanes(fresh, stats.activeLanes);
      const poolName = lane.workerPool ?? "default";
      const pool = pools.find((each) => each.name === poolName);
      if (!pool) continue;
      let worker: string;
      let workerPool: string;
      let maxLanesPerWorker: number;
      try {
        if (lane.launch?.worker !== undefined) {
          worker = pinnedWorker({ worker: lane.launch.worker, pools, pool: poolName, stats: stats.workers, activeLanes }).id;
          workerPool = poolName;
          maxLanesPerWorker = pool.maxLanesPerWorker ?? DEFAULT_MAX_LANES_PER_WORKER;
        } else {
          const selection = await selectFactoryWorker({
            pools,
            pool: poolName,
            stats: stats.workers,
            activeLanes,
            settings,
            cwd: lane.repoDir,
            now: this.#now,
            run: this.#deps.run,
          });
          worker = selection.worker.id;
          workerPool = selection.pool;
          maxLanesPerWorker = pools.find((each) => each.name === selection.pool)?.maxLanesPerWorker ?? DEFAULT_MAX_LANES_PER_WORKER;
        }
      } catch (error) {
        if (error instanceof WorkerPoolUnavailableError) continue;
        throw error;
      }
      await this.#startQueuedLane(lane, { worker, workerPool, maxLanesPerWorker });
    }
  }

  /**
   * Start one queued lane now that a slot is free: resolve a fresh base ref, cut its checkout from that base (when its
   * launch asked for one), then commit the start under the worker's cap. A cap conflict or a lane closed meanwhile
   * rolls the checkout back and leaves the lane as it is; any other failure fails the queued lane with the reason so
   * it never blocks the queue. Once the start commits the leader is launched in the background, raising the same
   * escalation card a direct start raises if it cannot be started.
   */
  async #startQueuedLane(
    lane: FactoryLane,
    selection: { worker: string; workerPool: string; maxLanesPerWorker: number },
  ): Promise<void> {
    const groups = await (this.#deps.readSessionGroups ?? readSessionGroups)().catch(() => []);
    const groupConfig = groups.find((each) => each.label === lane.group);
    let created: FactoryLaneWorktreeCreation | undefined;
    try {
      if (lane.launch?.worktree === true) {
        const baseRef = await this.#chooseBaseRef({ repoDir: lane.repoDir, groupConfig, request: lane.launch.baseRef });
        created = await this.#deps.worktrees.create({
          repository: lane.repoDir,
          title: lane.title,
          ...(lane.launch.branchName !== undefined ? { branchName: lane.launch.branchName } : {}),
          ...(baseRef !== undefined ? { baseRef } : {}),
        });
      }
    } catch (error) {
      await this.#failQueuedLane(lane, error instanceof Error ? error.message : String(error));
      return;
    }
    const worktree: FactoryLaneWorktree | undefined = created ? { path: created.path, branch: created.branch, repository: lane.repoDir } : undefined;
    let started: FactoryLane;
    try {
      started = await this.#store.startQueuedLane({
        laneId: lane.id,
        worker: selection.worker,
        workerPool: selection.workerPool,
        maxLanesPerWorker: selection.maxLanesPerWorker,
        cwd: created?.cwd ?? lane.repoDir,
        ...(worktree !== undefined ? { worktree } : {}),
      });
    } catch (error) {
      if (created) await created.rollback().catch(() => undefined);
      if (error instanceof FactoryConflictError) return;
      await this.#failQueuedLane(lane, error instanceof Error ? error.message : String(error));
      return;
    }
    if (created?.baseFetch !== undefined) {
      const note = baseFetchNote(created.baseFetch, this.#now());
      if (note !== undefined) {
        try {
          await this.#store.recordArtifact({ laneId: started.id, kind: "note", ...note });
        } catch {
          // A lane note that cannot be recorded never fails the started lane.
        }
      }
    }
    const launched = this.#launchLeader(started).then(() => undefined).catch(async (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      await this.#raiseLeaderUnavailableCard(started, message).catch(() => undefined);
    });
    this.#pendingLeaderLaunches.add(launched);
    void launched.finally(() => this.#pendingLeaderLaunches.delete(launched));
  }

  /** Fail a lane that was still queued when its start could not be carried out, recording the reason in the lane. */
  async #failQueuedLane(lane: FactoryLane, message: string): Promise<void> {
    await this.#store.failQueuedLane({ laneId: lane.id, failure: message }).catch(() => undefined);
  }

  /**
   * Open the lane's leader conversation and record it, under the lane's clipped leader title (`leaderSessionTitle`),
   * and mark the lane as just steered so the stall clock counts from now. Concurrent callers for the same lane share
   * one in-flight creation so a leaderless lane never spawns two conversations. Re-reads the ledger before creating:
   * a missing or closed lane returns `{ error }`, any other non-running lane returns `{ stopped: true }` without
   * spawning a conversation, and only a `running` lane may call `createLeader`. Any failure creating or recording the
   * leader answers `{ error }` instead of throwing, so its caller can escalate it the way its own path needs without
   * marking the lane as steered.
   */
  async #startLeader(
    lane: FactoryLane,
    prompt: string,
    options: { replace?: string } = {},
  ): Promise<{ sessionId: string } | { stopped: true } | { error: string }> {
    const inFlight = this.#startingLeaders.get(lane.id);
    if (inFlight) return inFlight;
    const creation = (async (): Promise<{ sessionId: string } | { stopped: true } | { error: string }> => {
      try {
        const current = (await this.#store.read()).lanes.find((each) => each.id === lane.id);
        if (!current) return { error: `Unknown lane: ${lane.id}` };
        if (current.status === "closed") return { error: "That lane is closed." };
        if (current.status !== "running") return { stopped: true };
        if (current.leaderSessionId !== undefined) {
          const replace = options.replace;
          if (replace === undefined || replace !== current.leaderSessionId || await this.#sessionExists(current.leaderSessionId)) {
            return { sessionId: current.leaderSessionId };
          }
        }
        const created = await this.#deps.sessions.createLeader({
          laneId: lane.id,
          title: leaderSessionTitle(lane.title),
          cwd: lane.cwd,
          group: lane.group,
          prompt,
        });
        await this.#store.setLeaderSession({ laneId: lane.id, sessionId: created.id });
        await this.#deps.guard?.noteActivity(lane.id).catch(() => undefined);
        return { sessionId: created.id };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    })();
    this.#startingLeaders.set(lane.id, creation);
    try {
      return await creation;
    } finally {
      if (this.#startingLeaders.get(lane.id) === creation) this.#startingLeaders.delete(lane.id);
    }
  }

  /** The escalation card of a lane whose leader conversation could not be started, naming why: the operator's way back
   * into a lane that would otherwise sit with nothing to drive it. Re-reads the ledger inside the per-lane chain and
   * skips escalation unless the lane is still `running` with no `leaderSessionId`, so a stale concurrent failure never
   * knocks a healthy, paused, waiting or closed lane off its state. An open escalation card on the same lane that
   * already carries the exact same clipped detail is kept as-is so concurrent retries do not stack duplicate cards,
   * while an earlier card the operator already answered never suppresses a fresh one. */
  async #raiseLeaderUnavailableCard(lane: FactoryLane, message: string): Promise<void> {
    const detail = `The lane's leader conversation could not be started: ${message}`
      .trim()
      .slice(0, FACTORY_DECISION_DETAIL_LIMIT)
      .trim();
    const prev = this.#leaderCardChain.get(lane.id) ?? Promise.resolve();
    const next = prev.then(async () => {
      let state: FactoryState;
      try {
        state = await this.#store.read();
      } catch {
        return;
      }
      const current = state.lanes.find((each) => each.id === lane.id);
      if (!current || current.status !== "running") return;
      if (current.leaderSessionId !== undefined && await this.#sessionExists(current.leaderSessionId)) return;
      const duplicate = state.decisions.some(
        (decision) =>
          decision.laneId === lane.id
          && decision.status === "open"
          && decision.kind === "escalation"
          && decision.impact.detail === detail,
      );
      if (duplicate) return;
      await this.#store.escalate({
        laneId: lane.id,
        reason: detail,
        ...(current.currentStageId !== undefined ? { stageId: current.currentStageId } : {}),
      }).catch(() => undefined);
    });
    this.#leaderCardChain.set(lane.id, next);
    try {
      await next;
    } finally {
      if (this.#leaderCardChain.get(lane.id) === next) this.#leaderCardChain.delete(lane.id);
    }
  }

  /** One lane as the ledger holds it now: what a caller answers with after work that may have moved the lane on. */
  async #laneAsStored(lane: FactoryLane): Promise<FactoryLane> {
    return (await this.#store.read()).lanes.find((each) => each.id === lane.id) ?? lane;
  }

  /** The lane of a start whose leader could not be started: an escalation card the operator sees, naming why, and the
   * lane as the ledger now holds it. */
  async #leaderUnavailable(lane: FactoryLane, message: string): Promise<FactoryStartLaneResult> {
    await this.#raiseLeaderUnavailableCard(lane, message);
    return { lane: await this.#laneAsStored(lane), decisions: [], artifacts: [] };
  }

  /**
   * `factory_advance { lane, stage, reason }`: the leader judged the node's attempt and it advances. Verifies the
   * caller, the stage and the attempt's `state.yaml` (a missing manifest is allowed; a malformed one is refused
   * `invalid_manifest`), commits the node's work when the lane has its own worktree, records the `advance` verdict and
   * completes the stage in one store write (so a pause can never land between them), and delivers the next node's brief
   * to the leader. A commit that fails refuses the advance
   * (`commit_failed`): no verdict is recorded on work that is not committed, because a later loop-back would resume
   * from a `HEAD` that never moved. The leader recording the verdict is normally the session whose own run is still
   * streaming this tool call, so the brief is queued behind that turn and the settled result says so in `nextBrief`;
   * a brief that could not be delivered at all is recorded as a lane note and never turns the committed advance into
   * a refusal. The lane's follow-ups are collected once the stage has settled.
   */
  async advanceStage(callerSessionId: string, params: Record<string, unknown>): Promise<FactoryToolResult> {
    return this.#settle(async () => {
      const { lane, state } = await this.#laneNamed(params["lane"]);
      this.#requireLeader(lane, callerSessionId);
      const stageId = this.#requireCurrentStage(lane, params["stage"]);
      const reason = trimmed(params["reason"]);
      if (!reason) throw new FactoryToolRefusal("invalid_request", "reason is required.");
      const stage = lane.pipeline.stages.find((each) => each.id === stageId);
      if (!stage) throw new FactoryToolRefusal("verdict_not_allowed", `Pipeline "${lane.pipeline.name}" has no stage "${stageId}".`);
      const attempt = this.#currentAttempt(lane, stageId);
      const manifestFile = join(attemptOutputDir(this.#factoryDir, lane.id, stageId, attempt), "state.yaml");
      let manifest: NodeManifest | undefined;
      let source: string | undefined;
      try {
        source = await readFile(manifestFile, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw new FactoryToolRefusal("invalid_manifest", `Could not read ${manifestFile}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (source !== undefined) {
        try {
          manifest = parseNodeManifest(source);
        } catch (error) {
          throw new FactoryToolRefusal("invalid_manifest", `${manifestFile}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const gate = checkAdvanceGate(state, { laneId: lane.id, stageId, ...(manifest !== undefined ? { manifest } : {}) });
      if (!gate.ok) {
        const code = gate.reason.toLowerCase().includes("manifest") ? "invalid_manifest" : "verdict_not_allowed";
        throw new FactoryToolRefusal(code, gate.reason);
      }
      // Advancing out of the PR stage requires a recorded GitHub pull request artifact so the UI, shepherd watcher and
      // merge action all have the PR URL. Auto-record one if the manifest or reason names a valid GitHub PR URL.
      const currentStage = lane.pipeline.stages.find((each) => each.id === stageId);
      if (currentStage?.skill === "factory-pr" && lanePullRequestUrl(state, lane.id) === undefined) {
        const extracted = extractGitHubPullRequestUrl([
          ...(manifest?.artifacts ?? []),
          manifest?.summary,
          reason,
        ]);
        if (extracted === undefined) {
          throw new FactoryToolRefusal(
            "missing_evidence",
            'Advancing out of the PR stage requires a recorded GitHub pull request artifact: call factory_record_artifact with kind "pr" and the PR URL first.',
          );
        }
        await this.#store.recordArtifact({
          laneId: lane.id,
          stageId,
          kind: "pr",
          label: pullRequestLabel(extracted) ?? "Pull request",
          href: extracted,
        });
        await this.#watchPullRequest(lane, extracted, stageId);
      }
      let commit: FactoryGitCommit;
      if (lane.worktree === undefined) {
        // No worktree of its own: the lane shares the repository's checkout with other lanes, so the gateway commits
        // nothing there.
        commit = { skipped: true };
      } else {
        const message = `factory: lane ${lane.id} stage ${stageId} attempt ${attempt} — ${reason}`.slice(0, 200);
        const result = await this.#deps.git.commitAll(lane.worktree.path, message);
        if (result.error !== undefined) {
          // Nothing is committed, so nothing may settle: no verdict, no completed stage, no next brief. The leader
          // sees git's own message and can fix the checkout before it records the verdict again.
          return {
            ok: false,
            code: "commit_failed",
            error: `The lane's work could not be committed, so stage "${stageId}" was not settled: ${result.error}`,
          };
        }
        commit = { ...(result.commit !== undefined ? { commit: result.commit } : {}) };
      }
      const settled = await this.#store.settleStage({
        verdict: { laneId: lane.id, stageId, decision: "advance", reason },
        completion: {
          laneId: lane.id,
          stageId,
          outcome: "passed",
          summary: reason,
          ...(manifest !== undefined ? { manifest } : {}),
        },
      });
      const verdict = settled.verdict;
      const updated = settled.lane;
      if (updated.status === "completed" || updated.status === "failed") await this.#dismissLaneShepherd(updated);
      await this.#deps.guard?.recordTerminal({
        sessionId: callerSessionId,
        laneId: lane.id,
        role: "leader",
        stageId,
        attempt,
        runToken: this.#runTokenOf(callerSessionId),
        kind: "verdict",
        tool: "factory_advance",
        detail: { verdictId: verdict.id },
      }).catch(() => undefined);
      await this.#deps.guard?.clearAttempt(lane.id, stageId, attempt).catch(() => undefined);
      const nextStageId = updated.currentStageId;
      const nextAttempt = updated.status === "completed" || nextStageId === undefined ? undefined : this.#currentAttempt(updated, nextStageId);
      const entered = updated.status === "running" && nextStageId !== undefined
        ? await this.enterLane(lane.id, { reason: "advance" })
        : undefined;
      await this.#collectFollowups(lane.id);
      return {
        ok: true,
        laneId: lane.id,
        stageId,
        verdict: { id: verdict.id, stageId: verdict.stageId, decision: verdict.decision, reason: verdict.reason, at: verdict.at },
        commit,
        ...(nextStageId !== undefined ? { nextStage: nextStageId } : {}),
        ...(nextAttempt !== undefined ? { nextAttempt } : {}),
        ...(entered !== undefined ? { nextBrief: briefDeliveryOf(entered) } : {}),
        laneStatus: updated.status,
      };
    });
  }

  /**
   * `factory_loop_back { lane, stage, reason }`: the node failed and its stage loops back along its `loop_to` arc.
   * The budget is enforced inside the store's serialized transition: when it is spent the store raises its
   * Decision Inbox card straight away and the call answers `budget_spent` with no extra attempt, no Arena and no
   * verdict, because the arc was never taken. An arc that is taken commits beside its `loop_back` verdict in the same
   * store write, and the failed attempt's `memory_notes` are remembered once it has committed: the attempt that just
   * hit a pitfall is the one whose note is worth keeping. A missing, unreadable or malformed `state.yaml` from the
   * failed attempt passes no notes rather than refusing the arc, because a loop-back is how a failing attempt is
   * handled. The target's brief is delivered to the leader (queued behind the turn that called this tool) and
   * reported in `nextBrief`, and a re-attempt that could not be delivered is noted in the lane rather than refusing
   * the arc. The lane's follow-ups are collected once the arc has settled.
   */
  async loopBack(callerSessionId: string, params: Record<string, unknown>): Promise<FactoryToolResult> {
    return this.#settle(async () => {
      const { lane } = await this.#laneNamed(params["lane"]);
      this.#requireLeader(lane, callerSessionId);
      const stageId = this.#requireCurrentStage(lane, params["stage"]);
      const stage = lane.pipeline.stages.find((each) => each.id === stageId);
      if (!stage) throw new FactoryToolRefusal("verdict_not_allowed", `Pipeline "${lane.pipeline.name}" has no stage "${stageId}".`);
      const targetId = stage.loopTo;
      if (targetId === undefined) throw new FactoryToolRefusal("verdict_not_allowed", `Stage "${stageId}" declares no loop_to arc.`);
      const currentIndex = lane.pipeline.stages.findIndex((each) => each.id === stageId);
      const targetIndex = lane.pipeline.stages.findIndex((each) => each.id === targetId);
      if (targetIndex === -1 || targetIndex > currentIndex) {
        throw new FactoryToolRefusal("verdict_not_allowed", `Stage "${stageId}" has no legal loop_to arc to "${targetId}".`);
      }
      const reason = trimmed(params["reason"]) ?? `Looped back to "${targetId}".`;
      const key = `${stageId}->${targetId}`;
      const before = lane.loopCounts[key] ?? 0;
      // The attempt that failed is read before the transition loops the lane, as `advanceStage` reads it before
      // settling: after a self-loop the stage has already begun its next attempt.
      const fromAttempt = this.#currentAttempt(lane, stageId);
      const memoryNotes = await this.#attemptMemoryNotes(lane.id, stageId, fromAttempt);
      let settled: { verdict?: FactoryVerdict; lane: FactoryLane };
      try {
        // The arc and its verdict commit together: a pause between two writes used to leave the arc taken and the
        // verdict refused.
        settled = await this.#store.loopWithVerdict({
          loop: { laneId: lane.id, targetStageId: targetId, reason },
          verdict: { laneId: lane.id, stageId, decision: "loop_back", reason },
          ...(memoryNotes !== undefined ? { memoryNotes } : {}),
        });
      } catch (error) {
        if (error instanceof FactoryConflictError) throw new FactoryToolRefusal("verdict_not_allowed", error.message);
        throw error;
      }
      const updated = settled.lane;
      const after = updated.loopCounts[key] ?? 0;
      if (after <= before || settled.verdict === undefined) {
        // The store refused the arc because the budget was spent: it raised the escalation card instead.
        const decisionId = updated.waitingDecisionId;
        return {
          ok: false,
          code: "budget_spent",
          error: `Stage "${stageId}" used all ${stage.maxRetries} loop(s) back to "${targetId}"; a Decision Inbox card was raised instead.`,
          ...(decisionId !== undefined ? { decisionId } : {}),
        };
      }
      const verdict = settled.verdict;
      await this.#deps.guard?.recordTerminal({
        sessionId: callerSessionId,
        laneId: lane.id,
        role: "leader",
        stageId,
        attempt: fromAttempt,
        runToken: this.#runTokenOf(callerSessionId),
        kind: "verdict",
        tool: "factory_loop_back",
        detail: { verdictId: verdict.id },
      }).catch(() => undefined);
      await this.#deps.guard?.clearAttempt(lane.id, stageId, fromAttempt).catch(() => undefined);
      const loopBack = this.#loopBackContext(updated, stageId, targetId);
      const entered = await this.enterLane(lane.id, { reason: "loop_back", ...(loopBack !== undefined ? { loopBack } : {}) });
      await this.#collectFollowups(lane.id);
      const event = [...updated.loopEvents].reverse().find((each) => each.fromStageId === stageId && each.toStageId === targetId);
      return {
        ok: true,
        laneId: lane.id,
        from: stageId,
        to: targetId,
        attempt: event?.attempt ?? this.#currentAttempt(updated, targetId),
        verdict: { id: verdict.id, stageId: verdict.stageId, decision: verdict.decision, reason: verdict.reason, at: verdict.at },
        loop: { count: after, max: stage.maxRetries },
        nextBrief: briefDeliveryOf(entered),
      };
    });
  }

  /**
   * The `memory_notes` one attempt's `state.yaml` carries, or `undefined` when it carries none or cannot be read. The
   * loop-back path is how a failing attempt is handled, so a missing, unreadable or malformed manifest passes no notes
   * instead of stranding the lane: the arc still has to be taken.
   */
  async #attemptMemoryNotes(laneId: string, stageId: string, attempt: number): Promise<readonly string[] | undefined> {
    const manifestFile = join(attemptOutputDir(this.#factoryDir, laneId, stageId, attempt), "state.yaml");
    let source: string;
    try {
      source = await readFile(manifestFile, "utf8");
    } catch {
      return undefined;
    }
    try {
      const notes = parseNodeManifest(source).memory_notes;
      return notes.length === 0 ? undefined : notes;
    } catch {
      return undefined;
    }
  }

  /**
   * Ensure a lane that recorded a pull request artifact has its detached shepherd watcher, which reports the merge or
   * close back through the gateway's settle hook. `options.reportInitial` asks for the command variant whose first
   * readable poll reports existing bad state instead of a silent baseline, and is passed on only when true so every
   * other ensure keeps the default baseline command. Never fails the artifact record: a watcher that could not be
   * ensured, or a lane with no leader conversation to watch from, is recorded in the lane as a note instead.
   */
  async #watchPullRequest(lane: FactoryLane, href: string, stageId: string | undefined, options: { reportInitial?: boolean } = {}): Promise<FactoryShepherdWatchResult | undefined> {
    const shepherd = this.#deps.shepherd;
    if (shepherd === undefined) return undefined;
    let result: FactoryShepherdWatchResult;
    if (lane.leaderSessionId === undefined) {
      result = { ok: false, error: "The lane has no leader conversation to watch the pull request from." };
    } else {
      try {
        result = await shepherd.ensureWatcher({
          lane,
          sessionId: lane.leaderSessionId,
          prUrl: href,
          ...(options.reportInitial === true ? { reportInitial: true } : {}),
        });
      } catch (error) {
        result = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    if (!result.ok) {
      await this.#store.recordArtifact({
        laneId: lane.id,
        ...(stageId !== undefined ? { stageId } : {}),
        kind: "note",
        label: "Shepherd watcher not started",
        content: `No shepherd watcher is watching ${href}: ${result.error}`,
      }).catch(() => undefined);
    }
    return result;
  }

  /**
   * `factory_record_artifact { lane, stage, kind, label, path?, href?, text? }`: the leader records an artifact it
   * produced or measured. `kind` is one of the six YAML kinds (`spec → plan`, `log → test-report`); a `path` must
   * sit inside the lane's checkout after resolving symlinks. A `pr` artifact whose `href` is a GitHub pull request
   * URL ensures the lane's shepherd watcher. A `screenshot` artifact recorded from a file inside the checkout with no
   * `href` is staged once into the presented-media store and its `/__hui/media/…` URL recorded as the `href`, which
   * the leader conversation's mirror reuses by URL; a staging that fails records the artifact without an `href`
   * rather than refusing the call. A call refused for a bad `text` stages nothing.
   */
  async recordArtifact(callerSessionId: string, params: Record<string, unknown>): Promise<FactoryToolResult> {
    return this.#settle(async () => {
      const { lane } = await this.#laneNamed(params["lane"]);
      this.#requireLeader(lane, callerSessionId);
      if (lane.status === "closed") throw new FactoryToolRefusal("stale_stage", "The lane is closed.");
      const stageParam = trimmed(params["stage"]);
      if (stageParam !== undefined && stageParam !== lane.currentStageId) {
        throw new FactoryToolRefusal("stale_stage", `Stage "${stageParam}" is not the lane's current stage ("${lane.currentStageId ?? "none"}").`);
      }
      const kindRaw = trimmed(params["kind"]);
      const kind = kindRaw === undefined ? undefined : storeArtifactKind(kindRaw);
      if (kind === undefined) {
        throw new FactoryToolRefusal("invalid_artifact", `Artifact kind must be one of ${FACTORY_YAML_ARTIFACT_KINDS.join(", ")}.`);
      }
      const label = trimmed(params["label"]);
      if (!label) throw new FactoryToolRefusal("invalid_request", "label is required.");
      const rawPath = trimmed(params["path"]);
      let href = trimmed(params["href"]);
      const root = lane.worktree?.path ?? lane.cwd;
      let path: string | undefined;
      if (rawPath !== undefined) {
        path = await containedPath(root, rawPath);
      }
      // Refused before anything is staged: a call that will not be recorded leaves no unreferenced copy behind.
      const text = params["text"];
      if (text !== undefined && typeof text !== "string") throw new FactoryToolRefusal("invalid_request", "text must be a string.");
      // A screenshot recorded from a local file and no href is staged once, so the artifact carries a
      // `/__hui/media/…` URL the leader conversation reuses rather than staging its own copy. Staging is a
      // convenience: a failure leaves the artifact recorded with its path alone and never refuses the tool.
      if (kind === "screenshot" && path !== undefined && href === undefined) {
        try {
          const [staged] = await this.#stageMedia(root, [path]);
          if (staged !== undefined) href = staged.url;
        } catch {
          // The artifact is recorded without an href; the path still names the file.
        }
      }
      const artifact = await this.#store.recordArtifact({
        laneId: lane.id,
        ...(stageParam !== undefined ? { stageId: stageParam } : {}),
        kind,
        label,
        ...(path !== undefined ? { path } : {}),
        ...(href !== undefined ? { href } : {}),
        ...(text !== undefined ? { content: text } : {}),
      });
      const shepherd = kind === "pr" && href !== undefined && GITHUB_PULL_REQUEST_URL.test(href)
        ? await this.#watchPullRequest(lane, href, stageParam)
        : undefined;
      return {
        ok: true,
        laneId: lane.id,
        artifactId: artifact.id,
        kind: artifact.kind,
        ...(path !== undefined ? { path } : {}),
        ...(shepherd !== undefined ? { shepherd } : {}),
      };
    });
  }

  /** The ledger time at which the lane's current attempt started: the running stage run's `startedAt`, else the lane's
   * `currentStageStartedAt`. Undefined when the ledger names neither. */
  #attemptStartedMs(lane: FactoryLane): number | undefined {
    const stageId = lane.currentStageId;
    const run = stageId === undefined
      ? undefined
      : [...lane.stageRuns].reverse().find((each) => each.stageId === stageId && each.startedAt !== undefined);
    const raw = run?.startedAt ?? lane.currentStageStartedAt;
    const parsed = raw === undefined ? Number.NaN : Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  /**
   * Whether `callerSessionId` may escalate for this lane: the lane's leader, or a node subagent of the attempt in hand
   * — a descendant of the leader whose own registry record was created at or after that attempt started. A subagent
   * left over from a settled attempt, or an Arena candidate, predates the attempt and is somebody else's node: it is
   * refused. The ancestor walk is bounded and stops on a cycle or a missing session. A host that gives no creation
   * time (`parentOf` alone) or a ledger that names no attempt start cannot tell the two apart and accepts any
   * descendant.
   */
  async #isLeaderOrCurrentNodeSubagent(lane: FactoryLane, callerSessionId: string): Promise<boolean> {
    const leader = lane.leaderSessionId;
    if (leader !== undefined && callerSessionId === leader) return true;
    const sessionOf = this.#deps.sessions.sessionOf;
    const parentOf = this.#deps.sessions.parentOf;
    if (leader === undefined || (sessionOf === undefined && parentOf === undefined)) return false;
    const recordOf = async (sessionId: string): Promise<FactorySessionRecord | undefined> => {
      if (sessionOf !== undefined) return sessionOf(sessionId).catch(() => undefined);
      if (parentOf === undefined) return undefined;
      const parentId = await parentOf(sessionId).catch(() => undefined);
      return parentId === undefined ? undefined : { parentId };
    };
    const seen = new Set<string>([callerSessionId]);
    let current = callerSessionId;
    let own: FactorySessionRecord | undefined;
    let reachesLeader = false;
    for (let hop = 0; hop < 16 && !reachesLeader; hop += 1) {
      const record = await recordOf(current);
      if (hop === 0) own = record;
      const parent = record?.parentId;
      if (parent === undefined || parent === "" || seen.has(parent)) return false;
      seen.add(parent);
      reachesLeader = parent === leader;
      current = parent;
    }
    if (!reachesLeader) return false;
    const startedAt = this.#attemptStartedMs(lane);
    if (startedAt === undefined || own?.createdAt === undefined) return true;
    const created = Date.parse(own.createdAt);
    return Number.isFinite(created) && created >= startedAt;
  }

  /**
   * Whether `sessionId` is a worker session of this lane: a session whose `parentId` chain reaches the lane's leader.
   * Any attempt's worker counts, so an operator can open a conversation the lane already settled as well as one at
   * work. The walk is bounded and stops on a cycle or a missing record, so a malformed registry can never loop here.
   */
  async #isWorkerSession(lane: FactoryLane, sessionId: string): Promise<boolean> {
    const leader = lane.leaderSessionId;
    if (leader === undefined || sessionId === "" || sessionId === leader) return false;
    const sessionOf = this.#deps.sessions.sessionOf;
    const parentOf = this.#deps.sessions.parentOf;
    if (sessionOf === undefined && parentOf === undefined) return false;
    const parentIdOf = async (id: string): Promise<string | undefined> => {
      if (sessionOf !== undefined) return (await sessionOf(id).catch(() => undefined))?.parentId;
      return parentOf === undefined ? undefined : await parentOf(id).catch(() => undefined);
    };
    const seen = new Set<string>([sessionId]);
    let parent = await parentIdOf(sessionId);
    for (let hop = 0; hop < 16 && parent !== undefined && parent !== ""; hop += 1) {
      if (parent === leader) return true;
      if (seen.has(parent)) return false;
      seen.add(parent);
      parent = await parentIdOf(parent);
    }
    return false;
  }

  async #raiseEscalationCard(
    lane: FactoryLane,
    stageId: string,
    input: {
      title: string;
      question: string;
      whatChanged: string;
      whyBlocked: string;
      recommendation: string;
      options: FactoryDecisionOption[];
      questions?: FactoryDecisionQuestion[];
      preview?: FactoryDecisionPreviewFields;
      risk?: "high" | "medium" | "low";
      type?: string;
      agent?: string;
      model?: string;
      reasoning?: string;
      bodyLabel?: string;
      body?: string;
      format?: "text" | "code";
      files?: import("./state-machine.ts").FactoryReviewFile[];
    },
  ): Promise<FactoryDecision> {
    const activeRun = [...lane.stageRuns].reverse().find((run) => run.stageId === stageId);
    const decision = await this.#store.raiseDecision({
      laneId: lane.id,
      stageId,
      kind: "escalation",
      priority: input.risk === "high" ? 10 : input.risk === "low" ? 3 : 10,
      ...(input.risk !== undefined ? { risk: input.risk } : {}),
      ...(input.type !== undefined ? { type: input.type } : {}),
      ...(input.agent !== undefined ? { agent: input.agent } : activeRun?.role ? { agent: activeRun.role } : {}),
      ...(input.model !== undefined ? { model: input.model } : activeRun?.model ? { model: activeRun.model } : {}),
      ...(input.reasoning !== undefined ? { reasoning: input.reasoning } : {}),
      ...(input.bodyLabel !== undefined ? { bodyLabel: input.bodyLabel } : {}),
      ...(input.body !== undefined ? { body: input.body } : {}),
      ...(input.format !== undefined ? { format: input.format } : {}),
      ...(input.files !== undefined ? { files: input.files } : {}),
      header: { project: basename(lane.repoDir), lane: lane.title, stage: stageId },
      impact: { headline: input.title, detail: input.question },
      whatChanged: input.whatChanged,
      whyBlocked: input.whyBlocked,
      recommendation: input.recommendation,
      ...(input.preview !== undefined ? { preview: input.preview } : {}),
      questions: input.questions ?? [decisionQuestionFromOptions(input.options, input.question)],
      options: input.options,
      freeText: true,
    });
    await this.#collectFollowups(lane.id);
    return decision;
  }

  /**
   * `factory_node_done { lane, stage, attempt, summary? }`: callable only by an engaged node worker of the lane's
   * current attempt. Validates non-empty `report.md` and parseable `state.yaml` on disk inside the exact attempt
   * output directory, persists a terminal signal in the settle guard, and wakes the Lane Leader when the run settles.
   * An attempt that the leader already settled returns `{ ok: true, verdict: "already-settled" }` so a nudged worker
   * stands down cleanly instead of looping on refusals.
   */
  async nodeDone(callerSessionId: string, params: Record<string, unknown>): Promise<FactoryToolResult> {
    return this.#settle(async () => {
      const { lane, state } = await this.#laneNamed(params["lane"]);
      const stageId = trimmed(params["stage"]);
      if (!stageId) throw new FactoryToolRefusal("invalid_request", "stage is required.");
      const rawAttempt = params["attempt"];
      if (typeof rawAttempt !== "number" || !Number.isInteger(rawAttempt) || rawAttempt < 1) {
        throw new FactoryToolRefusal("invalid_request", "attempt must be a positive integer.");
      }
      const attempt = rawAttempt;
      const summary = trimmed(params["summary"])?.slice(0, 1_000);

      // Stand-down if the Lane Leader already judged this exact attempt.
      const matchingRun = lane.stageRuns.find((run) => run.stageId === stageId && run.attempt === attempt);
      if (matchingRun && (matchingRun.status === "passed" || matchingRun.status === "failed")) {
        return {
          ok: true,
          verdict: "already-settled",
          laneId: lane.id,
          stageId,
          attempt,
          message: "This attempt was already judged by the Lane Leader. End your turn; do not call any tool.",
        };
      }

      // Authorize caller strictly via per-(lane, stage, attempt) engagement when guard is wired (independent of guard phase).
      const authorized = this.#deps.guard !== undefined
        ? await this.#deps.guard.isEngaged(lane.id, stageId, attempt, callerSessionId)
        : await this.#isWorkerSession(lane, callerSessionId);
      if (!authorized) {
        throw new FactoryToolRefusal("wrong_caller", "Only an engaged node worker of this lane's current attempt may call factory_node_done.");
      }

      const openForFinish = lane.status === "running" || lane.status === "paused" || lane.status === "waiting_decision";
      if (!openForFinish || lane.currentStageId !== stageId) {
        throw new FactoryToolRefusal("stale_stage", `Stage "${stageId}" is not the lane's current stage ("${lane.currentStageId ?? "none"}", lane ${lane.status}).`);
      }
      const currentAttempt = this.#currentAttempt(lane, stageId);
      if (attempt !== currentAttempt) {
        throw new FactoryToolRefusal("stale_stage", `Attempt ${attempt} is not the current attempt (${currentAttempt}) for stage "${stageId}".`);
      }

      // Validate report.md and state.yaml on disk inside attemptOutputDir.
      const dir = attemptOutputDir(this.#factoryDir, lane.id, stageId, attempt);
      let dirReal: string;
      try {
        dirReal = await realpath(dir);
      } catch {
        throw new FactoryToolRefusal("missing_evidence", `Attempt output directory does not exist: ${dir}`);
      }
      const readEvidenceFile = async (filename: "report.md" | "state.yaml"): Promise<{ real: string; text: string }> => {
        const candidate = join(dir, filename);
        let fileReal: string;
        try {
          fileReal = await realpath(candidate);
        } catch {
          throw new FactoryToolRefusal("missing_evidence", `Required file is missing: ${candidate}`);
        }
        if (fileReal !== dirReal && !fileReal.startsWith(`${dirReal}${sep}`)) {
          throw new FactoryToolRefusal("evidence_outside_attempt", `${candidate} resolves outside the attempt output directory ${dirReal}.`);
        }
        const info = await stat(fileReal).catch(() => undefined);
        if (!info || !info.isFile()) {
          throw new FactoryToolRefusal("missing_evidence", `Required evidence must be a regular file: ${candidate}`);
        }
        const text = await readFile(fileReal, "utf8");
        if (text.trim() === "") {
          throw new FactoryToolRefusal("missing_evidence", `Required file is empty: ${candidate}`);
        }
        return { real: fileReal, text };
      };

      const report = await readEvidenceFile("report.md");
      const manifestFile = await readEvidenceFile("state.yaml");
      let manifest: NodeManifest;
      try {
        manifest = parseNodeManifest(manifestFile.text);
      } catch (error) {
        throw new FactoryToolRefusal("invalid_manifest", `${manifestFile.real}: ${error instanceof Error ? error.message : String(error)}`);
      }
      const gate = checkAdvanceGate(state, { laneId: lane.id, stageId, manifest });
      if (!gate.ok) {
        throw new FactoryToolRefusal("invalid_manifest", gate.reason);
      }

      const runToken = this.#runTokenOf(callerSessionId);
      const recorded = await this.#deps.guard?.recordTerminal({
        sessionId: callerSessionId,
        laneId: lane.id,
        role: "node",
        stageId,
        attempt,
        runToken,
        kind: "done",
        tool: "factory_node_done",
        detail: {
          reportPath: report.real,
          statePath: manifestFile.real,
          ...(summary !== undefined ? { summary } : {}),
        },
        ...(lane.leaderSessionId !== undefined ? { leaderSessionId: lane.leaderSessionId } : {}),
      });
      if (recorded?.conflict) {
        throw new FactoryToolRefusal("already_terminal", "Another terminal tool was already recorded for this run.");
      }
      // The attempt keeps the context its own session measured, recorded while that session is still live: an attempt
      // whose session reported none stays without a report rather than showing a value derived from its token spend,
      // and an attempt the leader already judged was answered `already-settled` above and keeps the report it has.
      const context = this.#deps.contextOf?.(callerSessionId);
      if (context !== undefined) {
        await this.#store.updateStageRunAttribution({
          laneId: lane.id,
          stageId,
          attempt,
          contextUsed: context.contextUsed,
          contextWindow: context.contextWindow,
          ...(context.contextParts.length > 0 ? { contextParts: context.contextParts } : {}),
        }).catch(() => undefined);
      }
      return {
        ok: true,
        verdict: "accepted",
        ...(recorded?.duplicate ? { duplicate: true } : {}),
        laneId: lane.id,
        stageId,
        attempt,
        evidence: { report: report.real, state: manifestFile.real },
        message: lane.status === "paused"
          ? "Done recorded while the lane is paused. End your turn now; the Lane Leader will judge the evidence when the lane resumes."
          : lane.status === "waiting_decision"
            ? "Done recorded while the lane waits on a card. End your turn now; the Lane Leader will judge the evidence when the card is answered."
            : "Done recorded. End your turn now; the Lane Leader will be woken when this run settles and will judge the evidence.",
      };
    });
  }

  /**
   * `factory_escalate { lane, stage, tier, title, question, whatChanged, whyBlocked, recommendation, questions?, options }`:
   * callable by the lane's leader or by an engaged node worker of the lane's current attempt. A node worker's escalation
   * always records a lane note and routes to the Lane Leader (never directly to the operator's Decision Inbox); the
   * gateway refuses any other caller with `wrong_caller`. For the Lane Leader, Tier 3 raises a Decision Inbox card and
   * moves the lane to `waiting_decision`. Tier 2 runs the injected Arena port: a clear winner records a lane note and
   * re-enters the lane, a split raises a tier-3 card, and an absent or failing Arena falls back to a tier-3 card
   * carrying the escalation content. After the Arena returns, a lane that is missing, no longer `running` or on another
   * stage is refused with `stale_stage`, recording no winner, card or note. Every settled success carries `ok: true` and
   * no `error`: what the Arena said lands in `reason`, and the tier-2 winner's re-entry reports its brief in `nextBrief`.
   */
  async escalate(callerSessionId: string, params: Record<string, unknown>): Promise<FactoryToolResult> {
    return this.#settle(async () => {
      const { lane } = await this.#laneNamed(params["lane"]);
      const isLeader = lane.leaderSessionId !== undefined && callerSessionId === lane.leaderSessionId;
      const stageId = this.#requireCurrentStage(lane, params["stage"], { allowPaused: !isLeader, allowWaiting: !isLeader });
      const attempt = this.#currentAttempt(lane, stageId);
      if (!isLeader) {
        const nodeAuthorized = this.#deps.guard !== undefined
          ? await this.#deps.guard.isEngaged(lane.id, stageId, attempt, callerSessionId)
          : await this.#isLeaderOrCurrentNodeSubagent(lane, callerSessionId);
        if (!nodeAuthorized) {
          throw new FactoryToolRefusal("wrong_caller", "Only the lane's leader or a node subagent of its current attempt may escalate.");
        }
      }
      const tier = params["tier"];
      if (tier !== 2 && tier !== 3) throw new FactoryToolRefusal("tier_not_allowed", "tier must be 2 or 3.");
      const title = trimmed(params["title"]);
      const question = trimmed(params["question"]);
      const whatChanged = trimmed(params["whatChanged"]);
      const whyBlocked = trimmed(params["whyBlocked"]);
      const recommendation = trimmed(params["recommendation"]);
      if (!title || !question || !recommendation) {
        throw new FactoryToolRefusal("invalid_request", "title, question and recommendation are required.");
      }
      const options = escalationOptions(params["options"]);

      // Node worker escalations route to the Lane Leader first (never directly to the operator's Decision Inbox).
      if (!isLeader) {
        const optionSummary = options.map((opt) => `- ${opt.id}: ${opt.label}${opt.recommended ? " (recommended)" : ""}`).join("\n");
        const note = await this.#store.recordArtifact({
          laneId: lane.id,
          stageId,
          kind: "note",
          label: `Node escalation: ${title}`.slice(0, 500),
          content: [
            `Worker session: ${callerSessionId}`,
            `Requested tier: ${tier}`,
            `Question: ${question}`,
            `Recommendation: ${recommendation}`,
            `Options:\n${optionSummary}`,
          ].join("\n\n").slice(0, 8_000),
        });
        const recorded = await this.#deps.guard?.recordTerminal({
          sessionId: callerSessionId,
          laneId: lane.id,
          role: "node",
          stageId,
          attempt,
          runToken: this.#runTokenOf(callerSessionId),
          kind: "escalate",
          tool: "factory_escalate",
          detail: { escalationId: note.id, requestedTier: tier, title, question, recommendation },
          ...(lane.leaderSessionId !== undefined ? { leaderSessionId: lane.leaderSessionId } : {}),
        });
        if (recorded?.conflict) {
          throw new FactoryToolRefusal("already_terminal", "Another terminal tool was already recorded for this run.");
        }
        return {
          ok: true,
          routedTo: "leader",
          laneId: lane.id,
          stageId,
          escalationId: note.id,
          requestedTier: tier,
          message: "Escalation recorded and routed to the Lane Leader (never directly to the operator). End your turn; the leader will inspect your transcript and decide.",
        };
      }

      // A Lane Leader's escalation raises the operator's card, which carries the strict three-part brief.
      if (!whatChanged || !whyBlocked) {
        throw new FactoryToolRefusal("invalid_request", "title, question, whatChanged, whyBlocked and recommendation are required.");
      }
      const briefWhatChanged = whatChanged;
      const briefWhyBlocked = whyBlocked;
      const parsedQuestions = escalationQuestions(params["questions"]);
      const questionsFor = (offered: readonly FactoryDecisionOption[]) =>
        parsedQuestions ?? [decisionQuestionFromOptions(offered, question)];
      const requireActionQuestion = (offered: readonly FactoryDecisionOption[], asked: readonly FactoryDecisionQuestion[]) => {
        if (!decisionOptionsNeedOneQuestion(offered)) return;
        if (asked.length !== 1) {
          throw new FactoryToolRefusal("invalid_request", "A decision whose options carry an action or abort takes exactly one question.");
        }
        if (!actionCardQuestionMatches(offered, asked[0]!)) {
          throw new FactoryToolRefusal("invalid_request", "A decision whose options carry an action or abort takes one options question whose option labels match its options in order.");
        }
      };
      const questions = questionsFor(options);
      requireActionQuestion(options, questions);
      const preview = previewOf(params);
      const risk: "high" | "medium" | "low" | undefined = params["risk"] === "high" || params["risk"] === "medium" || params["risk"] === "low" ? params["risk"] : undefined;
      const format: "text" | "code" | undefined = params["format"] === "text" || params["format"] === "code" ? params["format"] : undefined;
      const reviewExtras = {
        ...(risk !== undefined ? { risk } : {}),
        ...(trimmed(params["type"]) ? { type: trimmed(params["type"]) } : {}),
        ...(trimmed(params["agent"]) ? { agent: trimmed(params["agent"]) } : {}),
        ...(trimmed(params["model"]) ? { model: trimmed(params["model"]) } : {}),
        ...(trimmed(params["reasoning"]) ? { reasoning: trimmed(params["reasoning"]) } : {}),
        ...(trimmed(params["bodyLabel"]) ? { bodyLabel: trimmed(params["bodyLabel"]) } : {}),
        ...(typeof params["body"] === "string" ? { body: params["body"] } : {}),
        ...(format !== undefined ? { format } : {}),
        ...(Array.isArray(params["files"]) ? { files: params["files"] as import("./state-machine.ts").FactoryReviewFile[] } : {}),
        ...(Object.keys(preview).length > 0 ? { preview } : {}),
      };
      const recordLeaderTerminal = async (detail?: Record<string, unknown>) => {
        await this.#deps.guard?.recordTerminal({
          sessionId: callerSessionId,
          laneId: lane.id,
          role: "leader",
          stageId,
          attempt,
          runToken: this.#runTokenOf(callerSessionId),
          kind: "verdict",
          tool: "factory_escalate",
          ...(detail ? { detail } : {}),
        }).catch(() => undefined);
      };
      const raiseTier3 = async (extra: { whyBlocked?: string; options?: FactoryDecisionOption[] } = {}) => {
        const decision = await this.#raiseEscalationCard(lane, stageId, {
          title, question, whatChanged: briefWhatChanged, whyBlocked: extra.whyBlocked ?? briefWhyBlocked, recommendation,
          options: extra.options ?? options, questions, ...reviewExtras,
        });
        await recordLeaderTerminal({ decisionId: decision.id });
        return { ok: true as const, tier: 3 as const, decisionId: decision.id, laneStatus: "waiting_decision" };
      };
      if (tier === 3) return raiseTier3();
      const arena = this.#deps.arena;
      if (!arena) return { ...(await raiseTier3()), fallback: "no_arena" };
      let outcome: FactoryArenaResult;
      try {
        outcome = await arena.run({ laneId: lane.id, stageId, title, question, recommendation, options });
      } catch (error) {
        outcome = { kind: "error", message: error instanceof Error ? error.message : String(error) };
      }
      // The Arena can run for minutes and the lane can move underneath it: before recording a winner, split or
      // fallback card, re-read the stored lane so a paused, closed, moved or missing lane gets no card or landing.
      const laneNow = (await this.#store.read()).lanes.find((each) => each.id === lane.id);
      if (laneNow === undefined || laneNow.status !== "running" || laneNow.currentStageId !== stageId) {
        const detail = laneNow === undefined
          ? "the lane no longer exists"
          : laneNow.status !== "running"
            ? `the lane is ${laneNow.status}`
            : `the lane is on stage "${laneNow.currentStageId ?? "none"}"`;
        throw new FactoryToolRefusal("stale_stage", `Lane ${lane.id} is no longer running stage "${stageId}" (${detail}).`);
      }
      if (outcome.kind === "winner") {
        const winner = options.find((option) => option.id === outcome.optionId);
        if (winner) {
          const note = await this.#store.recordArtifact({
            laneId: lane.id,
            stageId,
            kind: "note",
            label: `Tier 2 Arena winner: ${winner.label}`,
            content: `The Arena chose "${winner.id}" (${winner.label}). ${outcome.reason ?? outcome.summary ?? recommendation}`,
          });
          await recordLeaderTerminal({ artifactId: note.id, winner: winner.id });
          const entered = await this.enterLane(lane.id, { reason: "decision" });
          return { ok: true, tier: 2, winner: winner.id, artifactId: note.id, nextBrief: briefDeliveryOf(entered) };
        }
        return {
          ...(await raiseTier3({ whyBlocked: `${briefWhyBlocked}\n\nThe Arena named an option that was not offered: ${outcome.optionId}` })),
          fallback: "arena_failed",
          reason: `The Arena named an option that was not offered: ${outcome.optionId}`,
        };
      }
      if (outcome.kind === "split") {
        const overrides = new Map((outcome.options ?? []).map((entry) => [entry.id, entry]));
        const splitOptions = options.map((option) => ({ ...option, ...(overrides.get(option.id) ?? {}) }));
        const splitQuestions = questionsFor(splitOptions);
        requireActionQuestion(splitOptions, splitQuestions);
        const decision = await this.#raiseEscalationCard(lane, stageId, {
          title, question, whatChanged: briefWhatChanged, whyBlocked: briefWhyBlocked, recommendation, options: splitOptions, questions: splitQuestions, ...reviewExtras,
        });
        await recordLeaderTerminal({ decisionId: decision.id });
        return { ok: true, tier: 3, arena: "split", decisionId: decision.id, laneStatus: "waiting_decision" };
      }
      return {
        ...(await raiseTier3({ whyBlocked: `${briefWhyBlocked}\n\nThe tier-2 Arena could not run: ${outcome.message}` })),
        fallback: "arena_failed",
        reason: outcome.message,
      };
    });
  }

  /** Pause a running or waiting lane: it keeps its stage run, its card and the guard's engagement of its workers, so a
   * worker finishing while paused is recorded and resumed truthfully. It starts nothing else. */
  async pauseLane(id: string): Promise<FactoryLane> {
    return await this.#store.pauseLane({ laneId: id });
  }

  /** Resume a paused lane and re-enter its leader from the ledger when it is back to running. When it returns to
   * `running`, the leader is told what is true of the attempt's engaged worker (its report to judge, a wait for a
   * still-running worker), or gets the stage brief when nothing is in hand; a leaderless or gone-leader lane gets the
   * leader conversation it never had or lost; a paused lane that still holds a waiting card returns to
   * `waiting_decision` without starting a leader. A brief the leader's conversation would not take is recorded as a
   * lane note and a leader that still cannot be started puts the lane back on an escalation card. The lane answers as
   * the ledger now holds it, resumed either way. */
  async resumeLane(id: string): Promise<FactoryLane> {
    const lane = await this.#store.resumeLane({ laneId: id });
    if (lane.status === "running") await this.enterLane(id, { reason: "resume" });
    return this.#laneAsStored(lane);
  }

  /** Steer the leader: one message into its Durable conversation, run now when it is idle and queued behind the turn in
   * flight when it is busy. Steering is not lane state and writes nothing; `queued` says the text waited for the end of
   * the leader's turn. */
  async steerLane(id: string, text: string): Promise<{ laneId: string; sessionId: string; queued: boolean }> {
    const trimmedText = text.trim();
    if (!trimmedText) throw new FactoryValidationError("A steer needs text.");
    if (trimmedText.length > FACTORY_PROMPT_LIMIT) throw new FactoryValidationError(`A steer is at most ${FACTORY_PROMPT_LIMIT} characters.`);
    const state = await this.#store.read();
    const lane = state.lanes.find((each) => each.id === id);
    if (!lane) throw new FactoryNotFoundError(`Unknown lane: ${id}`);
    if (isTerminalLaneStatus(lane.status)) throw new FactoryConflictError(`Lane is ${lane.status}; a finished lane cannot be steered.`);
    if (lane.leaderSessionId === undefined) throw new FactoryConflictError("Lane has no leader session to steer.");
    const delivery = await this.#deps.sessions.deliver(lane.leaderSessionId, trimmedText);
    if (lane.currentStageId) {
      await this.#deps.guard?.beginAssignment({
        sessionId: lane.leaderSessionId,
        laneId: lane.id,
        role: "leader",
        stageId: lane.currentStageId,
        attempt: this.#currentAttempt(lane, lane.currentStageId),
        via: "steer",
      }).catch(() => undefined);
    }
    return { laneId: id, sessionId: lane.leaderSessionId, queued: delivery === "queued" };
  }

  /** Take over one of the lane's conversations: pause the lane when it is at work and answer the navigation target an
   * operator opens. With no `sessionId` that is the leader's own conversation; with one, a worker session below it — a
   * node subagent the leader spawned — which a session the lane never held is refused for. */
  async takeoverLane(id: string, options: { sessionId?: string } = {}): Promise<{ lane: FactoryLane; sessionId: string; target: { kind: "session"; id: string } }> {
    const state = await this.#store.read();
    const existing = state.lanes.find((each) => each.id === id);
    if (!existing) throw new FactoryNotFoundError(`Unknown lane: ${id}`);
    if (existing.leaderSessionId === undefined) throw new FactoryConflictError("Lane has no leader session yet.");
    const requested = options.sessionId?.trim();
    const sessionId = requested === undefined || requested === "" ? existing.leaderSessionId : requested;
    if (sessionId !== existing.leaderSessionId && !await this.#isWorkerSession(existing, sessionId)) {
      throw new FactoryConflictError("That session is not a worker on this lane.");
    }
    let lane = existing;
    if (lane.status === "running" || lane.status === "waiting_decision") lane = await this.pauseLane(id);
    return { lane, sessionId, target: { kind: "session", id: sessionId } };
  }

  /** Whether the lane ever reached a pull-request stage or recorded a `pr` artifact. */
  #hadPullRequest(state: FactoryState, lane: FactoryLane): boolean {
    if (state.artifacts.some((artifact) => artifact.laneId === lane.id && artifact.kind === "pr")) return true;
    return lane.stageRuns.some((run) => run.stageId === "pr"
      || lane.pipeline.stages.find((stage) => stage.id === run.stageId)?.skill === "factory-pr");
  }

  /**
   * The worktree guard every lane close runs before anything is written: a dirty or unpushed checkout with no
   * `force` answers `{ kind: "risk" }` (the route's 409) and raises one tier-3 card, removing nothing — except a lane
   * already closed whose checkout is gone, which keeps its local branch on purpose so a retried close is idempotent.
   * Only a lane in hand raises that card: a finished lane (`completed` or `failed`) has no stage waiting on the
   * operator and no option the card could offer that closes it, so its refusal is the 409 alone, which the Close
   * lane dialog holds. Otherwise it answers `{ kind: "ok" }` with the inspection it read and whether the cleanup keeps
   * the lane's branch: a lane that never opened a pull request keeps it. A lane with no worktree answers
   * `{ kind: "ok", keepBranch: false }`.
   */
  async #guardLaneClose(
    state: FactoryState,
    lane: FactoryLane,
    force: boolean,
  ): Promise<
    | { kind: "risk"; risks: FactoryWorktreeRisk[]; worktree: FactoryLaneWorktreeInspection }
    | { kind: "ok"; checked?: FactoryLaneWorktreeInspection; keepBranch: boolean }
  > {
    const worktree = lane.worktree;
    if (!worktree) return { kind: "ok", keepBranch: false };
    const checked = await this.#deps.worktrees.inspect({ repository: worktree.repository, path: worktree.path, branch: worktree.branch });
    const keptBranchAfterClose = lane.status === "closed" && checked.missing === true;
    if (checked.risks.length > 0 && !force && !keptBranchAfterClose) {
      const headline = CLOSE_GUARD_HEADLINE;
      const already = state.decisions.some((decision) => decision.laneId === lane.id && decision.status === "open" && decision.impact.headline === headline);
      if (!already && !isTerminalLaneStatus(lane.status) && lane.currentStageId !== undefined) {
        await this.#store.raiseDecision({
          laneId: lane.id,
          stageId: lane.currentStageId,
          kind: "escalation",
          priority: 10,
          impact: {
            headline,
            detail: `Closing lane "${lane.title}" was refused: its worktree has ${checked.risks.join(" and ")} work. Nothing was removed. Close with force: true to discard it.`,
          },
          options: [
            { id: "keep", label: "Keep the lane open", recommended: true, description: "Inspect or commit the worktree's work first." },
            { id: "force", label: "Close and discard the worktree", description: "Close the lane with force and remove the checkout." },
          ],
          whatChanged: `Closing lane "${lane.title}" was refused because its worktree still holds work.`,
          whyBlocked: `Closing lane "${lane.title}" was refused: its worktree has ${checked.risks.join(" and ")} work. Nothing was removed. Close with force: true to discard it.`,
          recommendation: "Keep the lane open and inspect its worktree first.",
        }).catch(() => undefined);
      }
      return { kind: "risk", risks: checked.risks, worktree: checked };
    }
    return { kind: "ok", checked, keepBranch: !this.#hadPullRequest(state, lane) };
  }

  /**
   * Remove a lane's checkout after its close committed. A removal that fails answers `{ removed: false }` with the
   * risks, the inspection (re-read when the guard had none in hand) and the error, so a failed cleanup is never lost.
   * A lane with no worktree answers undefined.
   */
  async #removeLaneCheckout(
    lane: FactoryLane,
    checked: FactoryLaneWorktreeInspection | undefined,
    options: { force: boolean; keepBranch: boolean },
  ): Promise<FactoryLaneWorktreeRemoval | undefined> {
    const worktree = lane.worktree;
    if (!worktree) return undefined;
    try {
      return await this.#deps.worktrees.remove({
        repository: worktree.repository,
        path: worktree.path,
        branch: worktree.branch,
        force: options.force,
        ...(options.keepBranch ? { keepBranch: true } : {}),
      });
    } catch (error) {
      const inspection = checked
        ?? await this.#deps.worktrees.inspect({ repository: worktree.repository, path: worktree.path, branch: worktree.branch });
      return {
        removed: false,
        risks: inspection.risks,
        inspection,
        error: error instanceof Error ? error.message : "Worktree cleanup failed.",
      };
    }
  }

  /** Record the note that says how many open cards a closing lane dismissed as superseded, when it dismissed any. */
  async #noteLaneClosed(laneId: string, dismissed: number): Promise<void> {
    if (dismissed <= 0) return;
    await this.#store.recordArtifact({
      laneId,
      kind: "note",
      label: "Lane closed",
      content: `Dismissed ${dismissed} open decision card${dismissed === 1 ? "" : "s"} as superseded when the lane closed.`,
    }).catch(() => undefined);
  }

  /**
   * Archive a closing lane's leader conversation in the session registry, once the close committed: the conversation is
   * hidden from the session sidebar and stays readable at its session address, never deleted. A lane with no leader
   * conversation archives nothing, and a session port that offers no archive (a test's fake) is left alone. An archive
   * that throws never fails a close that already committed, and is recorded as a `Leader session left unarchived` lane
   * note naming the conversation and the error, so it is never silent.
   */
  async #archiveLaneLeader(laneId: string, sessionId: string | undefined): Promise<void> {
    if (sessionId === undefined) return;
    const archive = this.#deps.sessions.archive;
    if (archive === undefined) return;
    try {
      await archive.call(this.#deps.sessions, sessionId);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await this.#store.recordArtifact({
        laneId,
        kind: "note",
        label: "Leader session left unarchived",
        content: `The lane closed but its leader conversation ${sessionId} was left unarchived: ${reason}`,
      }).catch(() => undefined);
    }
  }

  /**
   * Stop and dismiss the lane's shepherd watcher when its pull request is recorded, its leader conversation is named
   * and the shepherd port offers `dismiss`. A watcher that cannot be dismissed never fails the ending: it is
   * recorded as a lane note saying the shepherd watcher was left running and why.
   */
  async #dismissLaneShepherd(lane: FactoryLane, leaderSessionId: string | undefined = lane.leaderSessionId): Promise<void> {
    const shepherd = this.#deps.shepherd;
    const dismiss = shepherd?.dismiss;
    if (shepherd === undefined || dismiss === undefined || leaderSessionId === undefined) return;
    const state = await this.#store.read().catch(() => undefined);
    if (state === undefined) return;
    const prUrls = lanePullRequestUrls(state, lane.id);
    for (const prUrl of prUrls) {
      try {
        const result = await dismiss.call(shepherd, { lane, sessionId: leaderSessionId, prUrl });
        if (result !== undefined && result.ok === false) {
          await this.#noteShepherdWatcherLeftRunning(lane.id, prUrl, result.error ?? "The watcher service did not say why.");
        }
      } catch (error) {
        await this.#noteShepherdWatcherLeftRunning(lane.id, prUrl, error instanceof Error ? error.message : String(error));
      }
    }
  }

  /** Record the note that says a closing lane left its checkout behind and why. */
  async #noteWorktreeLeftBehind(laneId: string, cleanup: FactoryLaneWorktreeRemoval): Promise<void> {
    const path = cleanup.inspection.path;
    await this.#store.recordArtifact({
      laneId,
      kind: "note",
      label: "Lane worktree left behind",
      content: cleanup.error !== undefined
        ? `The lane closed but its worktree at ${path} was left behind: ${cleanup.error}`
        : `The lane closed but its worktree at ${path} was left behind.`,
    }).catch(() => undefined);
  }

  async #noteShepherdWatcherLeftRunning(laneId: string, prUrl: string, reason: string): Promise<void> {
    await this.#store.recordArtifact({
      laneId,
      kind: "note",
      label: "Shepherd watcher left running",
      content: `The lane ended but its shepherd watcher on ${prUrl} was left running: ${reason}`,
    }).catch(() => undefined);
  }

  /**
   * Close a lane with its worktree guard: the checkout is inspected first and a dirty or unpushed risk without
   * `force` answers `{ kind: "risk" }` (the route's 409) and raises a tier-3 card for a lane in hand, removing
   * nothing; a finished lane's refusal stays that 409 alone, with no card. Otherwise the lane closes first
   * (`closeLane`, which dismisses its open cards), then its leader conversation is archived in the session registry
   * (hidden from the session sidebar, still readable at its session address, never deleted), then the cleanup runs
   * keeping the branch of a lane that never opened a pull request. A cleanup that fails after the close committed
   * answers the closed lane with its `cleanup` error; closing again with `force` retries it.
   */
  async closeLane(id: string, options: { force?: boolean } = {}): Promise<FactoryLaneCloseResult> {
    const force = options.force === true;
    const state = await this.#store.read();
    const existing = state.lanes.find((lane) => lane.id === id);
    if (!existing) throw new FactoryNotFoundError(`Unknown factory lane: ${id}`);
    const guard = await this.#guardLaneClose(state, existing, force);
    if (guard.kind === "risk") return { kind: "risk", risks: guard.risks, worktree: guard.worktree };
    const openCards = state.decisions.filter((decision) => decision.laneId === id && decision.status === "open").length;
    const lane = await this.#store.closeLane({ laneId: id });
    await this.#deps.guard?.clearLane(id).catch(() => undefined);
    await this.#noteLaneClosed(id, openCards);
    await this.#dismissLaneShepherd(lane, lane.leaderSessionId ?? existing.leaderSessionId);
    await this.#archiveLaneLeader(id, lane.leaderSessionId ?? existing.leaderSessionId);
    const cleanup = await this.#removeLaneCheckout(existing, guard.checked, { force, keepBranch: guard.keepBranch });
    if (cleanup !== undefined && !cleanup.removed) await this.#noteWorktreeLeftBehind(id, cleanup);
    return cleanup === undefined ? { kind: "closed", lane } : { kind: "closed", lane, cleanup };
  }

  /**
   * Close a lane from its escalation card's `abort` answer, under the same guarded close the explicit route runs: a
   * checkout with work to lose throws `FactoryWorktreeRiskError` (the route's 409) with the lane left open on the
   * tier-3 card the guard raised; the guard writes only that card, nothing is removed and no answer is recorded.
   * Otherwise the answer is recorded — the state machine folds it in, closes the lane, dismisses the cards it left
   * open and emits `lane.closed` — the dismissal is noted, the lane's leader conversation is archived in the session
   * registry (never deleted) and the cleanup runs keeping the branch of a lane that opened no pull request. A cleanup
   * that fails is recorded as a lane note so it is never silent. A closing lane is told nothing: no prompt, no
   * delivery.
   */
  async #abortLaneFromCard(
    state: FactoryState,
    lane: FactoryLane,
    decisionId: string,
    input: { answers?: FactoryDecisionAnswerEntry[]; optionId?: string; text?: string; requestId?: string },
  ): Promise<FactoryAnsweredDecision> {
    const guard = await this.#guardLaneClose(state, lane, false);
    if (guard.kind === "risk") throw new FactoryWorktreeRiskError(guard.risks, guard.worktree);
    const otherOpenCards = state.decisions.filter(
      (decision) => decision.status === "open" && decision.laneId === lane.id && decision.id !== decisionId,
    ).length;
    const answered = await this.#store.answerDecision({ decisionId, ...input });
    await this.#deps.guard?.clearLane(lane.id).catch(() => undefined);
    await this.#noteLaneClosed(lane.id, otherOpenCards);
    await this.#dismissLaneShepherd(answered.lane, answered.lane.leaderSessionId ?? lane.leaderSessionId);
    await this.#archiveLaneLeader(lane.id, lane.leaderSessionId);
    const cleanup = await this.#removeLaneCheckout(lane, guard.checked, { force: false, keepBranch: guard.keepBranch });
    if (cleanup !== undefined && !cleanup.removed) await this.#noteWorktreeLeftBehind(lane.id, cleanup);
    return answered;
  }

  /**
   * Deliver an answered card's choice into the lane's leader conversation as one bounded message the leader sees on
   * its next turn (queued behind the run in flight when the leader is busy). An option that named a GitHub step
   * appends the instruction the lane's agent performs, with what GitHub reports now, so the step travels with the
   * answer instead of the gateway writing to GitHub itself. A lane with no leader conversation, or a message that
   * fails, never loses the answer: the failure is recorded as a lane note and reported back to the caller.
   */
  async #deliverDecisionAnswer(
    lane: FactoryLane,
    decision: FactoryDecision,
    input: { answers?: readonly FactoryDecisionAnswerEntry[]; optionId?: string; text?: string },
    approved?: FactoryDecisionActionOutcome,
  ): Promise<FactoryDecisionAnswerDelivery> {
    const decisionId = decision.id;
    const choice = input.answers !== undefined && input.answers.length > 0
      ? formatDecisionAnswer(decision, input)
      : trimmed(input.optionId) ?? (typeof input.text === "string" ? input.text.trim() : "");
    const answered = `[hui: factory decision ${decisionId}] ${choice}`;
    const raw = approved === undefined ? answered : `${answered}\n${decisionActionLine(approved)}`;
    const text = raw.length <= FACTORY_PROMPT_LIMIT ? raw : `${raw.slice(0, FACTORY_PROMPT_LIMIT - 1)}…`;
    const sessionId = lane.leaderSessionId;
    const failure = sessionId === undefined
      ? "The lane has no leader conversation to carry the answer to."
      : await this.#deps.sessions.deliver(sessionId, text).then(
        () => undefined,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
    if (failure === undefined) {
      if (sessionId !== undefined && lane.currentStageId) {
        await this.#deps.guard?.beginAssignment({
          sessionId,
          laneId: lane.id,
          role: "leader",
          stageId: lane.currentStageId,
          attempt: this.#currentAttempt(lane, lane.currentStageId),
          via: "decision",
        }).catch(() => undefined);
      }
      return { delivered: true, ...(sessionId !== undefined ? { sessionId } : {}) };
    }
    await this.#store.recordArtifact({
      laneId: lane.id,
      kind: "note",
      label: "Decision answer not delivered",
      content: `The operator answered card ${decisionId}, but the lane's leader conversation could not be told: ${failure}`,
    }).catch(() => undefined);
    return { delivered: false, ...(sessionId !== undefined ? { sessionId } : {}), error: failure };
  }

  /**
   * Answer a decision card and carry the answer where it belongs. When the answered card was the one the lane waited
   * on and the lane goes back to `running`, the leader is re-entered from the ledger with a fresh stage brief — a lane
   * with no leader conversation gets one there, and a lane whose leader still cannot be started is reported on its new
   * card — and the answer reports that brief's delivery (`delivery.delivered`, its `sessionId` and why the brief could
   * not be delivered, with the failure noted in the lane); a brief the leader takes queued behind its own turn still
   * counts as delivered. An option may name a GitHub step (`mark-ready` or `merge`): that records what the operator
   * approved, once, after the answer is recorded, and the gateway hands the step to the lane's agent as an instruction
   * — the merge procedure is repository policy the gateway does not guess, so the gateway writes nothing to GitHub. It
   * reads the lane's pull request back (`action`) and keeps the approval as a lane note, and the stage brief that
   * re-enters the lane carries the instruction under the operator's answer, with what GitHub reports now. A pull
   * request GitHub already reports `MERGED` sends no stage brief: the gateway settles the lane through the same
   * guarded merged cleanup the shepherd watcher hook runs, and the answer reports that settlement instead of a brief.
   * An answer that closes the lane (escalation `abort`, which runs the same worktree guard and cleanup the explicit
   * close does) or a paused lane starts nothing. Any other card the operator answers leaves the lane as it was, so the
   * answer is delivered into the lane's leader conversation as one `[hui: factory decision <id>] <choice>` message —
   * with the GitHub step appended when the option named one — and reported in `delivery`; a delivery that fails is
   * recorded as a lane note and never loses the answer. An identical resend of an already-recorded answer hands over
   * and delivers nothing twice.
   */
  async answerDecision(
    decisionId: string,
    input: { answers?: FactoryDecisionAnswerEntry[]; optionId?: string; text?: string; requestId?: string },
  ): Promise<FactoryAnsweredDecision> {
    const state = await this.#store.read();
    const before = state.decisions.find((decision) => decision.id === decisionId);
    const laneBefore = before ? state.lanes.find((lane) => lane.id === before.laneId) : undefined;
    const wasWaiting = laneBefore?.waitingDecisionId === decisionId;
    const resolvedOptionId = before !== undefined && before.status === "open"
      ? resolveDecisionOptionId(before, input)
      : input.optionId?.trim();
    const normalized = {
      ...(input.answers !== undefined ? { answers: input.answers } : {}),
      ...(resolvedOptionId !== undefined ? { optionId: resolvedOptionId } : {}),
      ...(input.text !== undefined ? { text: input.text } : {}),
      ...(input.requestId !== undefined ? { requestId: input.requestId } : {}),
    };
    if (before?.status === "open" && before.kind === "escalation" && laneBefore !== undefined && resolvedOptionId === "abort" && before.options.some((option) => option.id === "abort")) {
      return await this.#abortLaneFromCard(state, laneBefore, decisionId, normalized);
    }
    if (before?.status === "open" && isForceCloseCard(before) && laneBefore !== undefined && resolvedOptionId === "force" && before.options.some((option) => option.id === "force")) {
      const answered = await this.#store.answerDecision({ decisionId, ...normalized });
      await this.closeLane(laneBefore.id, { force: true });
      return { decision: answered.decision, lane: await this.#laneAsStored(answered.lane) };
    }
    // The option's GitHub step, read from the card as it stood open: a resend of an answer already recorded names no
    // action, so answering the same card twice never hands the step over twice.
    const action = before?.status === "open" && resolvedOptionId !== undefined
      ? before.options.find((option) => option.id === resolvedOptionId)?.action
      : undefined;
    const answered = await this.#store.answerDecision({ decisionId, ...normalized });
    const approved = action !== undefined && before !== undefined ? await this.#observeDecisionAction(answered.lane, before, decisionId, resolvedOptionId, action) : undefined;
    const mergedOutcome = approved?.ok === true && approved.merged === true
      ? await this.#settleMergedLane(answered.lane)
      : undefined;
    if (mergedOutcome !== undefined) {
      // The pull request is merged, so the lane's watcher has nothing left to watch even when the lane stayed open.
      const settledLane = await this.#laneAsStored(answered.lane);
      if (settledLane.status !== "closed") {
        await this.#dismissLaneShepherd(settledLane, settledLane.leaderSessionId ?? answered.lane.leaderSessionId);
      }
    }
    if (approved !== undefined && mergedOutcome !== undefined && before !== undefined) {
      const note = this.#decisionActionNote(decisionId, resolvedOptionId, approved.action, approved, mergedOutcome);
      await this.#store.recordArtifact({
        laneId: answered.lane.id,
        stageId: before.stageId,
        kind: "note",
        label: note.label,
        content: note.content,
      }).catch(() => undefined);
    }
    const withAction = approved !== undefined ? { action: approved } : {};
    if (wasWaiting) {
      if (mergedOutcome !== undefined) {
        const lane = await this.#laneAsStored(answered.lane);
        const sessionId = lane.leaderSessionId ?? answered.lane.leaderSessionId;
        return {
          ...answered,
          ...withAction,
          lane,
          delivery: {
            delivered: false,
            ...(sessionId !== undefined ? { sessionId } : {}),
            error: mergedSettlementSentence(mergedOutcome),
          },
        };
      }
      if (answered.lane.status !== "running") return { ...answered, ...withAction };
      // Answering Retry on a Lane stalled card: the leader is usually stuck inside a long command, so HUI stops its
      // run itself before the fresh brief is delivered, which then runs on the now-idle leader instead of queueing
      // behind the stuck call. The cancelled run end wakes nobody, so the stop is not a settle.
      if (before?.impact.headline === "Lane stalled" && resolvedOptionId === "retry") {
        const leaderId = answered.lane.leaderSessionId;
        if (leaderId !== undefined) await this.#deps.sessions.stopRun?.(leaderId).catch(() => undefined);
      }
      const entered = await this.enterLane(answered.lane.id, {
        reason: "decision",
        decisionId,
        ...(approved !== undefined ? { action: approved } : {}),
      });
      // Entering the lane may have opened its leader conversation or, when that still fails, put it back on an
      // escalation card: report the lane as the ledger now holds it rather than the state the answer left behind.
      const lane = await this.#laneAsStored(answered.lane);
      const sessionId = entered.sessionId ?? lane.leaderSessionId;
      // Defensive fallback: if `enterLane` bailed before starting a leader (for example, the lane left `running` or
      // had no current stage by the time `enterLane` read the ledger), still explain why nothing was delivered rather
      // than leaving the operator with a bare `delivered: false`.
      const error = entered.error ?? (sessionId === undefined ? "The lane has no leader conversation to carry the brief to." : undefined);
      return {
        ...answered,
        ...withAction,
        lane,
        delivery: {
          delivered: entered.prompted,
          ...(sessionId !== undefined ? { sessionId } : {}),
          ...(error !== undefined ? { error } : {}),
        },
      };
    }
    // The card was already answered: the store replayed its answer and the leader was told once already.
    if (before?.status !== "open") return answered;
    if (mergedOutcome !== undefined) {
      const lane = await this.#laneAsStored(answered.lane);
      const sessionId = lane.leaderSessionId ?? answered.lane.leaderSessionId;
      return {
        ...answered,
        ...withAction,
        lane,
        delivery: {
          delivered: false,
          ...(sessionId !== undefined ? { sessionId } : {}),
          error: mergedSettlementSentence(mergedOutcome),
        },
      };
    }
    const delivery = await this.#deliverDecisionAnswer(answered.lane, before ?? answered.decision, normalized, approved);
    return { ...answered, ...withAction, delivery };
  }

  /**
   * Settle a lane whose pull request GitHub already reports merged: through the injected shepherd port's same guarded
   * merged cleanup the watcher hook runs, or without a port through the engine's own guarded `closeLane`. A port
   * that throws or a close the guard refuses is reported rather than thrown over the recorded answer.
   */
  async #settleMergedLane(lane: FactoryLane): Promise<FactoryMergedLaneOutcome> {
    const merged = this.#deps.shepherd?.merged;
    if (merged !== undefined) {
      try {
        return await merged.call(this.#deps.shepherd, { laneId: lane.id });
      } catch (error) {
        return { kind: "refused", laneId: lane.id, reason: error instanceof Error ? error.message : String(error) };
      }
    }
    try {
      const closed = await this.closeLane(lane.id);
      if (closed.kind === "risk") {
        const state = await this.#store.read().catch(() => undefined);
        const card = state?.decisions.find(
          (decision) => decision.laneId === lane.id && decision.status === "open" && decision.impact.headline === CLOSE_GUARD_HEADLINE,
        );
        return {
          kind: "refused",
          laneId: lane.id,
          reason: `the lane's checkout has work to lose (${closed.risks.join(" and ")})`,
          card: CLOSE_GUARD_HEADLINE,
          ...(card !== undefined ? { decisionId: card.id } : {}),
        };
      }
      return {
        kind: "closed",
        laneId: lane.id,
        ...(closed.cleanup !== undefined
          ? { cleanup: { removed: closed.cleanup.removed, ...(closed.cleanup.error !== undefined ? { error: closed.cleanup.error } : {}) } }
          : {}),
      };
    } catch (error) {
      return { kind: "refused", laneId: lane.id, reason: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Record an answered option's GitHub step and read the lane's pull request back, so the answer, the lane note and
   * the leader's brief say what GitHub reports now. The gateway writes nothing to GitHub: the approval is the lane
   * agent's instruction, and this is the read that follows it. Never throws: a lane with no pull request, a gateway
   * with no GitHub port and a failed `gh` read all answer `ok: false` with the reason, which the route reports to the
   * operator and the note keeps in the lane. A pull request GitHub already reports `MERGED` is noted by the answer
   * once the guarded merged settle is known, so one note per answer says what happened to the lane.
   */
  async #observeDecisionAction(
    lane: FactoryLane,
    decision: FactoryDecision,
    decisionId: string,
    optionId: string | undefined,
    action: FactoryDecisionOptionAction,
  ): Promise<FactoryDecisionActionOutcome> {
    const state = await this.#store.read();
    const prUrl = lanePullRequestUrl(state, lane.id);
    const pullRequest = prUrl !== undefined ? pullRequestLabel(prUrl) : undefined;
    let outcome: FactoryDecisionActionOutcome;
    if (prUrl === undefined) {
      outcome = { action, ok: false, error: "The lane has no pull request recorded, so GitHub reported nothing about it." };
    } else if (this.#deps.github === undefined) {
      outcome = { action, ok: false, prUrl, ...(pullRequest !== undefined ? { pullRequest } : {}), error: "This gateway has no GitHub port wired, so GitHub reported nothing about it." };
    } else {
      const result: FactoryPullRequestObservation = await this.#deps.github.observe({ prUrl }).catch((error: unknown) => ({
        ok: false as const,
        error: error instanceof Error ? error.message : String(error),
      }));
      outcome = {
        action,
        ok: result.ok,
        prUrl,
        ...(pullRequest !== undefined ? { pullRequest } : {}),
        ...(result.ok ? { state: result.state, draft: result.draft, merged: result.merged } : { error: result.error }),
      };
    }
    // An observed merge is noted by the answer once the guarded merged settle is known, so one note per answer says
    // whether the lane closed or stayed open on its cleanup card.
    if (!(outcome.ok && outcome.merged === true)) {
      const note = this.#decisionActionNote(decisionId, optionId, action, outcome);
      await this.#store.recordArtifact({
        laneId: lane.id,
        stageId: decision.stageId,
        kind: "note",
        label: note.label,
        content: note.content,
      }).catch(() => undefined);
    }
    return outcome;
  }

  /** The lane note for one answered card's GitHub step: the approval the lane's agent performs, what GitHub reports
   * for the pull request, and the guarded merged settle when that read was `MERGED`. A read that reports the pull
   * request `CLOSED` hands nothing over: a closed pull request cannot be merged or marked ready. */
  #decisionActionNote(
    decisionId: string,
    optionId: string | undefined,
    action: FactoryDecisionOptionAction,
    outcome: FactoryDecisionActionOutcome,
    merged?: FactoryMergedLaneOutcome,
  ): { label: string; content: string } {
    const step = action === "merge" ? "merge" : "mark-ready";
    const phrase = action === "merge" ? "merging" : "marking ready for review";
    const what = outcome.pullRequest !== undefined ? `${outcome.pullRequest}` : "the lane's pull request";
    const closed = outcome.ok && outcome.merged !== true && outcome.state === "CLOSED";
    const label = !outcome.ok
      ? `GitHub step handed to the lane: ${step} (GitHub could not be read)`
      : outcome.merged === true
        ? `Approved ${phrase} ${what} — GitHub reports it merged`
        : closed
          ? `Approved ${phrase} ${what} — GitHub reports it closed`
          : `Approved ${phrase} ${what}`;
    const content = !outcome.ok
      ? `The operator answered card ${decisionId} with "${optionId ?? ""}", approving the ${step === "merge" ? "merge" : "mark-ready"} of ${outcome.prUrl ?? what}; the lane's agent performs it with the repository's own procedure. GitHub could not be read back: ${outcome.error ?? "unknown error"}.`
      : outcome.merged === true
        ? `The operator answered card ${decisionId} with "${optionId ?? ""}", approving the ${phrase} of ${what}; GitHub reports it ${outcome.state ?? "MERGED"} already, so the lane's agent has nothing to merge. ${merged !== undefined ? mergedSettlementSentence(merged) : "The gateway settled the lane."}`
        : closed
          ? `The operator answered card ${decisionId} with "${optionId ?? ""}", approving the ${phrase} of ${what}; GitHub reports the pull request CLOSED, so there is nothing to ${step === "merge" ? "merge" : "mark ready"} — reopen it or ask the operator through the Leader.`
          : `The operator answered card ${decisionId} with "${optionId ?? ""}", approving the ${phrase} of ${what}; the lane's agent performs it with the repository's own procedure. GitHub reports it ${outcome.state ?? "OPEN"}${outcome.draft === true ? " (still a draft)" : ""}.`;
    return { label, content };
  }

  /** Remove leftover Arena candidate checkouts from a previous gateway process: once per engine lifecycle, a row whose
   * `factory-arena/` branch ties to a lane in the ledger is removed with its branch, while an untied branch and every
   * other worktree are left alone. An inventory or removal failure never fails recovery and leaves the sweep retryable
   * on the next call. */
  async #sweepArenaCheckouts(state: FactoryState): Promise<void> {
    if (this.#arenaSwept) return;
    const inventory = this.#deps.worktreeInventory;
    if (inventory === undefined) {
      this.#arenaSwept = true;
      return;
    }
    let rows: readonly FactoryArenaWorktreeRow[];
    try {
      rows = await inventory();
    } catch {
      return;
    }
    const laneIds = state.lanes.map((lane) => lane.id);
    let failed = false;
    for (const row of rows) {
      if (arenaBranchLaneId(row.branch, laneIds) === undefined) continue;
      try {
        const removal = await this.#deps.worktrees.remove({
          repository: row.repository,
          path: row.path,
          branch: row.branch,
          force: true,
        });
        if (!removal.removed) failed = true;
      } catch {
        failed = true;
      }
    }
    if (!failed) this.#arenaSwept = true;
  }

  /** The current attempt's engaged workers as recovery describes them: reported when a terminal `done`/`escalate` is
   * recorded, running when their session is live or its own run resumes after the restart. */
  async #recoveryWorkers(lane: FactoryLane, stageId: string, attempt: number): Promise<RecoveryWorker[]> {
    const work = await this.#deps.guard?.attemptWork(lane.id).catch(() => undefined);
    if (!work || work.stageId !== stageId || work.attempt !== attempt) return [];
    const workers: RecoveryWorker[] = [];
    for (const worker of work.workers) {
      if (worker.terminal === "done" || worker.terminal === "escalate") {
        workers.push({ sessionId: worker.sessionId, state: "reported" });
        continue;
      }
      if (worker.terminal !== undefined) continue;
      if (await this.#workerAtWork(worker.sessionId)) workers.push({ sessionId: worker.sessionId, state: "running" });
    }
    return workers;
  }

  /**
   * Gateway-start recovery: for every running lane whose leader conversation exists and has no live run, deliver what
   * the ledger last recorded so the leader continues or escalates. A lane whose leader's own interrupted run resumes
   * is left to it (no prompt, no outcome), and a lane whose current attempt already has an engaged worker is left to
   * that worker: its recorded `done` or `escalate` report is delivered to be judged, and a worker still on the attempt
   * gets a wait message naming it, never the generic recovery prompt that would have the leader delegate again. A lane
   * with no leader session, or whose session is gone, gets a new leader automatically; only when one still cannot be
   * created does it raise one `Lane has no leader` card for the operator. A lane whose re-entry fails is reported as
   * `reentry_failed` with the reason and stays unrecovered, so a later call tries it again without one failing lane
   * aborting the rest of recovery; a worker report that does not reach the leader is such a failure and never falls
   * back to the generic prompt. Every lane's follow-ups are collected once as recovery runs; collection is idempotent
   * and never fails recovery. Idempotent: a second call re-enters nothing and raises no second card, and it acts on
   * nothing while `labs.factory` is off.
   */
  async recover(): Promise<FactoryRecoveryOutcome[]> {
    if (!(await this.#previewOn())) return [];
    const state = await this.#store.read();
    await this.#sweepArenaCheckouts(state);
    for (const lane of state.lanes) await this.#collectFollowups(lane.id);
    const outcomes: FactoryRecoveryOutcome[] = [];
    const liveIds = new Set(state.lanes.filter((lane) => !isTerminalLaneStatus(lane.status)).map((lane) => lane.id));
    for (const id of [...this.#recovered]) if (!liveIds.has(id)) this.#recovered.delete(id);
    for (const lane of state.lanes) {
      if (lane.status !== "running") continue;
      if (this.#recovered.has(lane.id)) continue;
      const leaderId = lane.leaderSessionId;
      if (leaderId === undefined || !(await this.#sessionExists(leaderId))) {
        // Replace the missing leader automatically; only a new leader that still cannot be created needs a card.
        const entered = await this.enterLane(lane.id, { reason: "recovery", raiseUnavailableCard: false });
        if (entered.prompted) {
          this.#recovered.add(lane.id);
          outcomes.push({ laneId: lane.id, action: "re-entered" });
          continue;
        }
        if (entered.error === undefined) continue;
        // A replacement leader that was created but could not take the message is not a missing leader: report the
        // failed re-entry and leave the lane for the next recovery instead of raising a false card.
        const afterEntry = (await this.#store.read()).lanes.find((each) => each.id === lane.id);
        const leaderNow = afterEntry?.leaderSessionId;
        if (leaderNow !== undefined && await this.#sessionExists(leaderNow)) {
          outcomes.push({ laneId: lane.id, action: "reentry_failed", error: entered.error });
          continue;
        }
        const headline = "Lane has no leader";
        const already = (await this.#store.read()).decisions.find(
          (decision) => decision.laneId === lane.id && decision.status === "open" && decision.impact.headline === headline,
        );
        let decisionId = already?.id;
        if (already === undefined && lane.currentStageId !== undefined) {
          const reason = leaderId === undefined
            ? `Lane "${lane.title}" has no leader conversation recorded, and a new one could not be started: ${entered.error}`
            : `Lane "${lane.title}" names leader session ${leaderId}, which no longer exists, and a new one could not be started: ${entered.error}`;
          const decision = await this.#store.raiseDecision({
            laneId: lane.id,
            stageId: lane.currentStageId,
            kind: "escalation",
            priority: 10,
            impact: { headline, detail: reason },
            options: [
              { id: "retry", label: "Start a new leader conversation", recommended: true, description: "Open a new leader conversation for the lane and continue its current stage." },
              { id: "abort", label: "Close the lane", description: "Stop the lane and dismiss its open cards." },
            ],
            whatChanged: `Lane "${lane.title}" has no leader conversation that can drive it.`,
            whyBlocked: reason,
            recommendation: "Start a new leader conversation to continue the lane, or close it.",
            freeText: true,
          }).catch(() => undefined);
          decisionId = decision?.id;
        }
        this.#recovered.add(lane.id);
        outcomes.push({ laneId: lane.id, action: "leader_missing", ...(decisionId !== undefined ? { decisionId } : {}) });
        continue;
      }
      if (await this.#deps.sessions.live(leaderId).catch(() => false)) continue;
      if (await this.#deps.sessions.resumesRun?.(leaderId).catch(() => false) === true) {
        // The session layer resumes this conversation's interrupted run itself; prompting it would double-drive it.
        this.#recovered.add(lane.id);
        continue;
      }
      const stageId = lane.currentStageId;
      const attempt = stageId !== undefined ? this.#currentAttempt(lane, stageId) : 1;
      // A lane whose current attempt already has an engaged worker is left to that worker: a finished report is
      // delivered to be judged and a worker still on its attempt is waited for, named to the leader, instead of a
      // generic recovery prompt that would send the leader off to delegate the stage to a second worker. An engaged
      // worker whose conversation is gone cannot be waited for, so it is ignored as the recovery work list does.
      if (stageId !== undefined) {
        const work = await this.#deps.guard?.attemptWork(lane.id).catch(() => undefined);
        const engaged = work !== undefined && work.stageId === stageId && work.attempt === attempt ? work : undefined;
        const present: { sessionId: string; terminal?: GuardTerminalKind }[] = [];
        for (const worker of engaged?.workers ?? []) {
          if (await this.#sessionExists(worker.sessionId)) present.push(worker);
        }
        const reported = present.some((worker) => worker.terminal === "done" || worker.terminal === "escalate");
        const waiting: string[] = [];
        for (const worker of present) {
          if (worker.terminal !== undefined) continue;
          if (await this.#workerAtWork(worker.sessionId)) waiting.push(worker.sessionId);
        }
        if (reported) {
          const delivered = await this.#deps.guard?.deliverReport(lane.id, stageId, attempt).catch(() => false) === true;
          if (!delivered) {
            // Never falls through to the generic prompt: it would tell the leader to delegate the stage again.
            outcomes.push({
              laneId: lane.id,
              action: "reentry_failed",
              error: "The node worker's report did not reach the lane's leader conversation.",
            });
            continue;
          }
          this.#recovered.add(lane.id);
          outcomes.push({ laneId: lane.id, action: "re-entered" });
          continue;
        }
        if (waiting.length > 0) {
          try {
            await this.#deps.sessions.deliver(leaderId, composeResumeWaitPrompt(lane, stageId, attempt, waiting));
          } catch (error) {
            outcomes.push({
              laneId: lane.id,
              action: "reentry_failed",
              error: error instanceof Error ? error.message : String(error),
            });
            continue;
          }
          await this.#deps.guard?.beginAssignment({
            sessionId: leaderId,
            laneId: lane.id,
            role: "leader",
            stageId,
            attempt,
            via: "recovery",
          }).catch(() => undefined);
          this.#recovered.add(lane.id);
          outcomes.push({ laneId: lane.id, action: "re-entered" });
          continue;
        }
        if (present.length > 0) {
          // Engaged workers exist but none is live or still marked to resume, and none reported: their runs have ended
          // without a terminal record. Recovery sends no prompt (there is nothing to wait for and no report to judge);
          // the guard's startup reconciliation, after its boot grace, nudges each such worker and wakes the leader if
          // its next run also ends without reporting.
          this.#recovered.add(lane.id);
          continue;
        }
      }
      const workers = stageId !== undefined ? await this.#recoveryWorkers(lane, stageId, attempt) : [];
      try {
        await this.#deps.sessions.deliver(leaderId, composeRecoveryPrompt(lane, workers.length > 0 ? workers : undefined, this.#factoryDir));
      } catch (error) {
        // One lane whose leader conversation refuses the recovery prompt is reported and left for the next call; the
        // other lanes are re-entered as usual.
        outcomes.push({
          laneId: lane.id,
          action: "reentry_failed",
          error: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      this.#recovered.add(lane.id);
      if (lane.currentStageId) {
        await this.#deps.guard?.beginAssignment({
          sessionId: leaderId,
          laneId: lane.id,
          role: "leader",
          stageId: lane.currentStageId,
          attempt: this.#currentAttempt(lane, lane.currentStageId),
          via: "recovery",
        }).catch(() => undefined);
      }
      outcomes.push({ laneId: lane.id, action: "re-entered" });
    }
    // A queued lane starts as soon as a slot is free: a missing-leader card may just have freed one, and a slot may
    // already have been free when the gateway stopped. The drain is background work, so recovery never waits on a
    // leader conversation booting.
    if (state.lanes.some((lane) => lane.status === "queued")) this.#scheduleDrain();
    return outcomes;
  }
}

/** Build one engine over injected ports; the gateway builds its singleton in `server/services.ts`. */
export function createFactoryEngine(deps: FactoryEngineDeps): FactoryEngine {
  return new FactoryEngine(deps);
}

/** Whether a lane's `stageRuns` include a run of `stageId`, handy for callers reading a lane's detail. */
export function stageRunsFor(lane: FactoryLane, stageId: string): FactoryStageRun[] {
  return lane.stageRuns.filter((run) => run.stageId === stageId);
}

/** The artifact kinds the gateway accepts from a YAML `reads` name, exported for tests. */
export const FACTORY_READABLE_ARTIFACT_KINDS: readonly FactoryArtifactKind[] = FACTORY_ARTIFACT_KINDS;
