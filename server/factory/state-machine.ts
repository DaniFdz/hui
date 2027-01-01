/**
 * The Software Factory's lane state machine: pure functions that mutate a draft state document and return the
 * events one transition produced.
 *
 * A lane walks its pipeline's stages. A stage passes, fails, or loops back to an earlier stage within its own retry
 * budget; when the budget is spent the lane stops and asks the operator instead of looping forever. Every decision
 * the operator must make is a card in the same state document, and answering the card a lane waits on puts the lane
 * back to work. An option of a card may name the GitHub step answering it approves (`mark-ready` or `merge` on the
 * lane's pull request): the option only records the operator's go-ahead, which the engine hands to the lane's agent
 * as an instruction — nothing here, and nothing in the gateway, writes to GitHub. Nothing
 * here touches disk or the clock: `now` and `uuid` arrive in the context, so a transition is
 * deterministic and `store.ts` owns persistence, ordering and subscribers. When a pull request closes or changes,
 * `supersedePullRequestCards` withdraws the open cards whose options carry those GitHub steps and puts a lane
 * that was waiting on one back to work. Strings are clipped to their caps rather
 * than refused, so a long summary never loses a transition. A name that would reach an object's prototype instead of
 * becoming one of its own entries (`__proto__`, `constructor`, `prototype`) is refused rather than dropped: a metric
 * or a group binding that silently vanished is the worse failure.
 *
 * Three things ride beside the stage runs and stay the lane's own record. A node's `state.yaml` manifest
 * (`manifest.ts`) is stored on the stage run it finished; the Leader's verdict on that manifest lives only here, in
 * the lane ledger, so who decided what is never ambiguous. And a lane keeps aggregate counters a detail view draws
 * without replaying history: how often each stage was visited, how long its finished attempts took, and each
 * transition with its count. What the counters never do is gate anything: an advance is legal on the graph and the
 * manifest's shape alone, never on whether an artifact happened to be there.
 *
 * Beside the stages a lane also records which Pi Durable conversation leads it (`leaderSessionId`) and whether the
 * operator paused it (`pausedAt`). A paused lane is neither finished nor driven: it keeps its stage run and its
 * waiting card exactly as they were, a stage completion cannot move it, and only an operator's resume puts it back to
 * work. The document also holds drafts of a lane's spec — what a session's model wrote with `factory_dispatch` — as
 * their own records, never lanes: drafting touches no lane, and claiming or dismissing a draft settles only itself.
 * And a follow-up may be handed to a lane (`assignedTo`), which says where the work should run without changing
 * whether it is still open. A lane stores its own copy of the pipeline it started on; `updateLanePipeline` replaces
 * that copy — the start-time upgrade of a lane still in hand whose pipeline is the previous built-in uses it — and,
 * like `updateLaneWorktree`, emits no event of its own because the lane row carries the pipeline.
 *
 * A stage run also keeps the context its own session measured — the tokens it held of its model's window and the
 * split its runtime estimated — alongside its role, route, model and token spend. That report is written only from a
 * measurement: nothing here derives one from token spend or from a default window, so an attempt whose session
 * reported no context carries none and is drawn without one.
 */
import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { validateNodeManifest } from "./manifest.ts";
import type { NodeManifest, NodeManifestInput } from "./manifest.ts";
import { validatePipeline } from "./pipelines.ts";
import type { FactoryPipeline, FactoryStage } from "./pipelines.ts";

/** The state document format this module writes; a file with another version reads as empty. */
export const FACTORY_STATE_VERSION = 1;
/** The longest stage summary or failure kept on a stage run and in its events. */
export const FACTORY_SUMMARY_LIMIT = 1000;
/** The longest loop reason kept on a loop event. */
export const FACTORY_LOOP_REASON_LIMIT = 300;
/** The longest artifact body kept inline; larger evidence belongs in a file and is referenced by path. */
export const FACTORY_ARTIFACT_CONTENT_LIMIT = 8000;
/** The longest artifact label, path or href. */
export const FACTORY_ARTIFACT_TEXT_LIMIT = 500;
/** How many parts one stage attempt's context report may carry. The runtime's own breakdown holds at most six. */
export const FACTORY_CONTEXT_PART_LIMIT = 8;
/** The longest label one part of a context report may carry. */
export const FACTORY_CONTEXT_LABEL_LIMIT = 80;
/** The longest lane title. */
export const FACTORY_TITLE_LIMIT = 200;
/** The longest lane prompt. */
export const FACTORY_PROMPT_LIMIT = 16000;
/** The longest leader session id a lane records. A session id that does not fit is refused rather than clipped,
 * because a clipped id names a different conversation than the one that called a validated tool. */
export const FACTORY_LEADER_SESSION_ID_LIMIT = 200;
/** A draft's caps: its title, its spec (the lane prompt's cap), its group, pipeline and pool, and the session it came
 * from. */
export const FACTORY_DRAFT_TITLE_LIMIT = FACTORY_TITLE_LIMIT;
export const FACTORY_DRAFT_SPEC_LIMIT = FACTORY_PROMPT_LIMIT;
/** The longest preview of a draft's spec carried by the Control Room's state snapshot. */
export const FACTORY_DRAFT_PREVIEW_LIMIT = 240;
export const FACTORY_DRAFT_FIELD_LIMIT = 100;
export const FACTORY_DRAFT_SOURCE_SESSION_LIMIT = 200;
/** How many pending drafts stay in the document, and how many settled (claimed or dismissed) ones stay beside them. */
export const FACTORY_DRAFT_LIMIT = 100;
export const FACTORY_SETTLED_DRAFT_LIMIT = 100;
/** A decision's headline and detail caps. */
export const FACTORY_DECISION_HEADLINE_LIMIT = 200;
export const FACTORY_DECISION_DETAIL_LIMIT = 2000;
export const FACTORY_DECISION_OPTION_MIN = 1;
export const FACTORY_DECISION_OPTION_MAX = 8;
/** A decision's questionnaire carries one to eight stepped questions. */
export const FACTORY_DECISION_QUESTION_MIN = 1;
export const FACTORY_DECISION_QUESTION_MAX = 8;
export const FACTORY_DECISION_QUESTION_HEADER_LIMIT = 200;
export const FACTORY_DECISION_QUESTION_TEXT_LIMIT = 2000;
export const FACTORY_DECISION_QUESTION_OPTION_LIMIT = 8;
export const FACTORY_DECISION_QUESTION_OPTION_LABEL_LIMIT = 200;
export const FACTORY_DECISION_QUESTION_OPTION_DESCRIPTION_LIMIT = 2000;
export const FACTORY_DECISION_ANSWER_TEXT_LIMIT = 4000;
export const FACTORY_DECISION_ANSWER_SELECTED_LIMIT = 300;
/** How many stage runs and loop events one lane keeps, newest last. */
export const FACTORY_LANE_STAGE_RUN_LIMIT = 100;
export const FACTORY_LANE_LOOP_EVENT_LIMIT = 100;
/** How many artifacts one lane keeps, and how many the whole state document keeps. */
export const FACTORY_LANE_ARTIFACT_LIMIT = 100;
export const FACTORY_ARTIFACT_LIMIT = 500;
/** How many answered or dismissed decisions stay beside the open ones. */
export const FACTORY_SETTLED_DECISION_LIMIT = 200;
/** How many finished lanes stay in the document beside the open ones, so work that can never run again cannot grow
 * the file forever. */
export const FACTORY_TERMINAL_LANE_LIMIT = 50;
/** How many verdicts one lane's ledger keeps, and how many aggregated transitions, newest last. */
export const FACTORY_LANE_VERDICT_LIMIT = 100;
export const FACTORY_LANE_TRANSITION_LIMIT = 100;
/** How many settled (promoted or dismissed) follow-ups stay beside the open ones. */
export const FACTORY_SETTLED_FOLLOWUP_LIMIT = 200;
/** One follow-up's caps: its title, its problem, its severity, and how many files it names. */
export const FACTORY_FOLLOWUP_TITLE_LIMIT = 200;
export const FACTORY_FOLLOWUP_PROBLEM_LIMIT = 4000;
export const FACTORY_FOLLOWUP_SEVERITY_LIMIT = 40;
export const FACTORY_FOLLOWUP_FILES_LIMIT = 20;
export const FACTORY_FOLLOWUP_FILE_LIMIT = 500;
/** A transition's or a verdict's one-line detail. */
export const FACTORY_TRANSITION_DETAIL_LIMIT = 200;
/** What a tier 2 decision option may carry as its own visual proof, and how much. */
export const FACTORY_DECISION_OPTION_PREVIEW_LIMIT = 4096;
export const FACTORY_DECISION_OPTION_METRICS_LIMIT = 12;
export const FACTORY_DECISION_OPTION_METRIC_TEXT_LIMIT = 200;
export const FACTORY_DECISION_OPTION_DIFF_SIZE_LIMIT = 100;
export const FACTORY_DECISION_OPTION_OPEN_RISK_LIMIT = 300;
export const FACTORY_DECISION_OPTION_ARTIFACT_LIMIT = 20;
export const FACTORY_DECISION_OPTION_ARTIFACT_ID_LIMIT = 100;

/** A lane, decision, artifact or stage that is not there. */
export class FactoryNotFoundError extends Error {
  override name = "FactoryNotFoundError";
}

/** A transition the lane's state does not allow: a wrong stage, a loop forward, a second different answer. */
export class FactoryConflictError extends Error {
  override name = "FactoryConflictError";
}

/** Input that cannot be a valid transition: a missing field, an unknown option, too many evidence items. */
export class FactoryValidationError extends Error {
  override name = "FactoryValidationError";
}

/** A loop that was asked for after its stage's retry budget was spent. The state machine escalates instead of
 * looping, so nothing throws this by itself; it is exported for a caller that wants to report the refusal. */
export class FactoryRetryExhaustedError extends Error {
  override name = "FactoryRetryExhaustedError";
}

export type FactoryStageRunStatus = "pending" | "running" | "waiting_decision" | "passed" | "failed";

export type FactoryContextPart = { id: string; label: string; tokens: number };

/** One attempt at one stage of a lane. */
export type FactoryStageRun = {
  id: string;
  laneId: string;
  stageId: string;
  skill: string;
  /** 1 for the first attempt at this stage, then the loop count for it plus one. */
  attempt: number;
  status: FactoryStageRunStatus;
  /** Resolved agent role label for this attempt (e.g. Worker, Reviewer, Verifier, Planner). */
  role?: string;
  /** Resolved subagent route name for this attempt. */
  route?: string;
  /** Model configured for that route, when known. */
  model?: string;
  /** Total processed tokens recorded for this attempt, when known. */
  tokens?: number;
  /** Fresh input, output, cache-read and cache-write tokens processed by this attempt, when known. `tokens` is their
   * total as the Usage report counts it. */
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  /** Total USD spent on this attempt, when known. */
  costUsd?: number;
  /** Tokens this attempt's own session held of its model's window, as its runtime measured them. Never its token
   * spend and never a default window: absent when the session reported no context. */
  contextUsed?: number;
  /** The context window of the model this attempt ran on, when its session reported one. */
  contextWindow?: number;
  /** How the runtime estimated that context splits across the content it holds, HUI's labels, in its own order. */
  contextParts?: FactoryContextPart[];
  worker?: string;
  startedAt?: string;
  endedAt?: string;
  /** How long the attempt ran, from its start to the end that settled it. A resumed attempt keeps its clock, so its
   * waiting time is counted once, in this attempt, and never twice. */
  durationMs?: number;
  /** The decision this run is waiting on, while it is `waiting_decision`. */
  decisionId?: string;
  summary?: string;
  failure?: string;
  /** The node's own `state.yaml`, as the node wrote it. The Leader's verdict on it is in the lane ledger. */
  manifest?: NodeManifest;
};

/** Derive a concise human agent role label from a resolved route, stage id, or skill name. */
export function roleLabelForStage(stageId: string, skill?: string, route?: string): string {
  const token = (route ?? "").trim().toLowerCase() || stageId.trim().toLowerCase() || (skill ?? "").trim().toLowerCase();
  if (token === "planner" || token === "plan" || token === "factory-plan") return "Planner";
  if (token === "worker" || token === "implement" || token === "factory-implement" || token === "build") return "Worker";
  if (token === "verifier" || token === "verify" || token === "factory-verify" || token === "qa") return "Verifier";
  if (token === "reviewer" || token === "review" || token === "factory-review") return "Reviewer";
  if (token === "explorer" || token === "research") return "Explorer";
  if (token === "pr" || token === "factory-pr") return "PR";
  if (token === "shepherd" || token === "factory-shepherd") return "Shepherd";
  const raw = (route?.trim() || stageId.trim() || skill?.trim() || "Agent");
  return raw.slice(0, 1).toUpperCase() + raw.slice(1);
}

/** What the Leader decided about one node's report, recorded in the lane's ledger rather than in the node's file. */
export type FactoryVerdictDecision = "advance" | "loop_back" | "escalate";
export const FACTORY_VERDICT_DECISIONS: readonly FactoryVerdictDecision[] = ["advance", "loop_back", "escalate"];

/** One Leader verdict: advance this node, loop it back, or escalate it to the operator. */
export type FactoryVerdict = {
  id: string;
  stageId: string;
  decision: FactoryVerdictDecision;
  reason: string;
  at: string;
};

/** One kind of edge a lane took, aggregated: the same from/to/label increments `count` instead of adding a row. */
export type FactoryTransition = {
  id: string;
  from: string;
  to: string;
  label: string;
  count: number;
  lastDetail?: string;
  lastAt?: string;
};

export type FactoryFollowupStatus = "open" | "promoted" | "dismissed";

/** Work a node saw that belongs to a later lane, kept until the operator promotes or dismisses it. */
export type FactoryFollowup = {
  id: string;
  laneId: string;
  /** Inherited from the lane, so a follow-up is filed where its work came from. */
  group: string;
  title: string;
  problem: string;
  fix?: string;
  severity: string;
  files: string[];
  promoted: boolean;
  status: FactoryFollowupStatus;
  createdAt: string;
  promotedAt?: string;
  /** What the follow-up became: a suggested task id or a pull-request note. */
  promotedTo?: string;
  /** The caller's request id for the promotion, so a resend of it is recognised even when it names another place. */
  promoteRequestId?: string;
  /** The lane the follow-up's work was handed to; absent while nobody has been assigned it. Assigning never changes
   * `status`: an assignment says where the work should run, and only promoting or dismissing settles the follow-up. */
  assignedTo?: string;
  assignedAt?: string;
};

/** Where a draft of a lane's spec stands: waiting for the operator, claimed by a launch, or dropped. */
export type FactoryDraftStatus = "pending" | "claimed" | "dismissed";
export const FACTORY_DRAFT_STATUSES: readonly FactoryDraftStatus[] = ["pending", "claimed", "dismissed"];

/** A spec waiting for the operator's confirmation: what `factory_dispatch` or a session's Send to Factory button
 * wrote. A draft is never a lane — it holds no worktree, no stage and no worker — and confirming it is what creates
 * one. */
export type FactoryDraft = {
  id: string;
  title: string;
  spec: string;
  group: string;
  pipeline?: string;
  pool?: string;
  status: FactoryDraftStatus;
  /** The session the draft was written from, so its UI can find the draft that belongs to it. */
  sourceSessionId?: string;
  createdAt: string;
  updatedAt: string;
  claimedAt?: string;
  dismissedAt?: string;
};

/** One loop back from a stage to an earlier one, recorded so a lane's history explains its retry budget. */
export type FactoryLoopEvent = {
  id: string;
  laneId: string;
  fromStageId: string;
  toStageId: string;
  reason: string;
  /** The attempt number of the stage run the loop started. */
  attempt: number;
  createdAt: string;
};

/** The kinds of evidence a lane records. */
export type FactoryArtifactKind = "plan" | "diff" | "screenshot" | "test-report" | "review" | "pr" | "preview" | "note";
export const FACTORY_ARTIFACT_KINDS: readonly FactoryArtifactKind[] = ["plan", "diff", "screenshot", "test-report", "review", "pr", "preview", "note"];

/** Something a stage produced: a plan, a diff, a screenshot, a test report, a pull request link or a note. */
export type FactoryArtifact = {
  id: string;
  laneId: string;
  stageId?: string;
  kind: FactoryArtifactKind;
  label: string;
  path?: string;
  href?: string;
  content?: string;
  createdAt: string;
};

export type FactoryDecisionKind = "approval" | "review" | "escalation" | "question";
export const FACTORY_DECISION_KINDS: readonly FactoryDecisionKind[] = ["approval", "review", "escalation", "question"];

/** The headline of the tier-3 card the guarded close raises when a lane's checkout holds work to lose: its
 *  `force` option closes the lane discarding that work. */
export const CLOSE_GUARD_HEADLINE = "Lane worktree has work to lose";
/** The headline of the tier-3 card the merged cleanup raises when a merged lane's checkout holds work to lose. */
export const MERGED_CLEANUP_HEADLINE = "Merged lane worktree has work to lose";

export type FactoryDecisionOptionAction = "mark-ready" | "merge";
export const FACTORY_DECISION_OPTION_ACTIONS: readonly FactoryDecisionOptionAction[] = ["mark-ready", "merge"];

/** The proof kinds an option, question option or decision may carry. */
export type FactoryDecisionPreviewFields = {
  /** Markdown proof shown beside the question or option. */
  preview?: string;
  /** A self-contained HTML fragment drawn in the widget sandbox. */
  previewHtml?: string;
  /** A screenshot or image, drawn zoomable. */
  previewImage?: string;
  /** A video, playable inline. */
  previewVideo?: string;
  /** Mermaid diagram source, drawn as a graph. */
  previewMermaid?: string;
};

/** One option of a decision's question. */
export type FactoryQuestionOption = FactoryDecisionPreviewFields & {
  label: string;
  description?: string;
};

export type FactoryDecisionQuestionInput = "options" | "slider" | "text";

/** One stepped question of a decision's questionnaire. */
export type FactoryDecisionQuestion = {
  header: string;
  question: string;
  multiSelect: boolean;
  options: FactoryQuestionOption[];
  input: FactoryDecisionQuestionInput;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  placeholder?: string;
};

/** One answer the operator may give a decision. */
export type FactoryDecisionOption = FactoryDecisionPreviewFields & {
  id: string;
  label: string;
  description?: string;
  consequence?: string;
  recommended?: boolean;
  /** The GitHub step this option approves, when the answer is the operator's go-ahead for one: the gateway hands it
   * to the lane's agent, which performs it with the repository's own procedure. */
  action?: FactoryDecisionOptionAction;
  /** The numbers that differ between this option and its siblings, such as load time or bundle size. */
  metrics?: Record<string, string | number>;
  /** How much diff the option costs, in the words the Leader chose (`+120 −40`). */
  diffSize?: string;
  /** The risk that stays open if this option is chosen. */
  openRisk?: string;
  /** The artifacts whose evidence belongs to this option. */
  artifactIds?: string[];
};

/** What a decision card shows in its header: where it came from and which loop of that stage it is. */
export type FactoryDecisionHeader = {
  project: string;
  lane: string;
  stage: string;
  loop: number;
};

/** One question's recorded answer: the selected labels and any typed text. */
export type FactoryDecisionAnswerEntry = {
  header: string;
  selected: string[];
  custom?: string;
};

/** What answering a decision says. A resend of the same `requestId` or the same choice is idempotent. */
export type FactoryDecisionAnswer = {
  answers?: FactoryDecisionAnswerEntry[];
  optionId?: string;
  text?: string;
  answeredAt: string;
  requestId?: string;
};

export type FactoryDecisionRisk = "high" | "medium" | "low";
/** One changed file with unified diff lines on a decision card. */
export type FactoryReviewFile = {
  path: string;
  added?: number;
  removed?: number;
  diff?: string;
  start?: number;
};

/** A card waiting for the operator: an approval, a review, an escalation or a question. */
export type FactoryDecision = FactoryDecisionPreviewFields & {
  id: string;
  laneId: string;
  stageId: string;
  loop: number;
  kind: FactoryDecisionKind;
  priority: number;
  risk?: FactoryDecisionRisk;
  type?: string;
  agent?: string;
  model?: string;
  reasoning?: string;
  bodyLabel?: string;
  body?: string;
  format?: "text" | "code";
  files?: FactoryReviewFile[];
  header: FactoryDecisionHeader;
  impact: { headline: string; detail: string };
  /** What changed: the first part of the agent's brief, shown above the questionnaire. */
  whatChanged: string;
  /** Why the lane is blocked: the second part of the brief. */
  whyBlocked: string;
  /** The agent's recommended choice: the third part of the brief. */
  recommendation: string;
  /** The 1-8 stepped questions the operator answers. */
  questions: FactoryDecisionQuestion[];
  /** The options an answer may pick, for a one-question card. */
  options: FactoryDecisionOption[];
  /** Whether the operator may type an answer as well as choose an option. */
  freeText?: boolean;
  status: "open" | "answered" | "dismissed";
  answer?: FactoryDecisionAnswer;
  createdAt: string;
  answeredAt?: string;
};

export type FactoryLaneStatus = "queued" | "running" | "waiting_decision" | "blocked" | "paused" | "completed" | "failed" | "closed";

/** The statuses a lane can never leave. Every other status is work still in hand, and the lane cap never prunes it. */
export const FACTORY_TERMINAL_LANE_STATUSES: readonly FactoryLaneStatus[] = ["completed", "failed", "closed"];

/** Whether a lane has finished for good: completed, failed or closed. */
export const isTerminalLaneStatus = (status: FactoryLaneStatus): boolean => FACTORY_TERMINAL_LANE_STATUSES.includes(status);

/** The statuses of a lane still in hand: every non-terminal status. The lane cap never prunes a lane in one of them,
 * and the gateway's own checks (shepherd re-arming, watcher and pull-request upkeep) read a lane in this list.
 * Holding a worker slot is a narrower question, `FACTORY_SLOT_LANE_STATUSES`. */
export const FACTORY_ACTIVE_LANE_STATUSES: readonly FactoryLaneStatus[] =
  ["queued", "running", "waiting_decision", "blocked", "paused"];

/** The statuses that hold a worker's lane slot: only a lane at work (`running`) counts against `max_lanes_per_worker`.
 * A lane waiting on a decision, blocked, paused or queued for a slot needs no machine and holds no slot. */
export const FACTORY_SLOT_LANE_STATUSES: readonly FactoryLaneStatus[] = ["running"];

/** What a launch request asked for while its lane waits in a worker pool's queue: the worker the request pinned, the
 * worktree choice it resolved, and the base ref and branch name it named. The lane resolves its worker and cuts its
 * checkout from the newest base when it leaves the queue, then clears this record. */
export type FactoryLaneLaunch = {
  worker?: string;
  worktree: boolean;
  baseRef?: string;
  branchName?: string;
};

/** The worktree checkout a lane runs its stages in. */
export type FactoryLaneWorktree = {
  path: string;
  branch: string;
  repository: string;
};

/** One unit of work: its request, its pipeline, where it is and everything it has done so far. */
export type FactoryLane = {
  id: string;
  title: string;
  prompt: string;
  group: string;
  repoDir: string;
  cwd: string;
  pipeline: FactoryPipeline;
  status: FactoryLaneStatus;
  currentStageId?: string;
  stageRuns: FactoryStageRun[];
  loopEvents: FactoryLoopEvent[];
  loopCounts: Record<string, number>;
  /** The Leader's verdicts, newest last, capped. The node's own report is on its stage run. */
  verdicts: FactoryVerdict[];
  /** How many times each stage was attempted, retries and loop-backs included. */
  stageVisits: Record<string, number>;
  /** The time each stage's settled attempts took, added up. */
  stageTimeMs: Record<string, number>;
  /** Every edge the lane took, aggregated by from/to/label, capped. */
  transitions: FactoryTransition[];
  /** When the attempt in hand started, so a detail view can time the current stage without guessing. */
  currentStageStartedAt?: string;
  waitingDecisionId?: string;
  /** The Pi Durable conversation that leads this lane: the caller the validated tools compare against. Absent until a
   * leader has been recorded for the lane. */
  leaderSessionId?: string;
  /** When the operator paused the lane, while its status is `paused`. A paused lane keeps its stage run and waiting
   * card; resuming clears this. */
  pausedAt?: string;
  /** What the launch request asked for while the lane is `queued`; cleared once the lane starts. */
  launch?: FactoryLaneLaunch;
  worker?: string;
  workerPool?: string;
  worktree?: FactoryLaneWorktree;
  costUsd?: number;
  leaderCostUsd?: number;
  subagentCostUsd?: number;
  totalTokens?: number;
  /** The processed tokens split the way Usage counts them: fresh input, output, cache reads and cache writes. */
  totalInputTokens?: number;
  totalOutputTokens?: number;
  totalCacheReadTokens?: number;
  totalCacheWriteTokens?: number;
  createdAt: string;
  updatedAt: string;
  closedAt?: string;
  failure?: string;
};

/** What a group lends a new lane unless the lane says otherwise. */
export type FactoryGroupBinding = {
  pipeline?: string;
  workerPool?: string;
};

/** The whole factory state document. */
export type FactoryState = {
  version: typeof FACTORY_STATE_VERSION;
  /** Bumped by every committed write, so a browser knows its snapshot is stale. */
  revision: number;
  lanes: FactoryLane[];
  decisions: FactoryDecision[];
  artifacts: FactoryArtifact[];
  /** Work that belongs to a later lane, recorded by the node that found it and settled by the operator or the Leader. */
  followups: FactoryFollowup[];
  /** Specs waiting for the operator's confirmation. Never lanes: a draft holds no stage, run or worker. */
  drafts: FactoryDraft[];
  groupBindings: Record<string, FactoryGroupBinding>;
};

/** One committed transition, as a subscriber or an event stream receives it. */
export type FactoryEvent =
  | { type: "lane.created"; at: string; laneId: string; lane: FactoryLane }
  | { type: "stage.started"; at: string; laneId: string; stageId: string; stageRunId: string; attempt: number; worker?: string }
  | {
    type: "stage.finished";
    at: string;
    laneId: string;
    stageId: string;
    stageRunId: string;
    outcome: "passed" | "failed";
    summary?: string;
    failure?: string;
  }
  | { type: "lane.looped"; at: string; laneId: string; fromStageId: string; toStageId: string; attempt: number; reason: string }
  | { type: "lane.escalated"; at: string; laneId: string; stageId: string; decisionId: string; reason: string }
  | { type: "decision.raised"; at: string; laneId: string; decisionId: string; stageId: string; kind: FactoryDecisionKind; decision: FactoryDecision }
  | { type: "decision.answered"; at: string; laneId: string; decisionId: string; optionId?: string; text?: string; answers?: FactoryDecisionAnswerEntry[]; decision: FactoryDecision }
  | { type: "decision.dismissed"; at: string; laneId: string; decisionId: string; reason?: string }
  | { type: "artifact.recorded"; at: string; laneId: string; artifactId: string; stageId?: string; kind: FactoryArtifactKind }
  | { type: "verdict.recorded"; at: string; laneId: string; stageId: string; verdictId: string; decision: FactoryVerdictDecision; reason: string }
  | { type: "followup.recorded"; at: string; laneId: string; followupId: string; title: string }
  | { type: "followup.promoted"; at: string; laneId: string; followupId: string; promotedTo?: string }
  | { type: "followup.assigned"; at: string; laneId: string; followupId: string; assignedTo: string }
  | { type: "lane.leader_assigned"; at: string; laneId: string; sessionId?: string }
  | { type: "lane.paused"; at: string; laneId: string }
  | { type: "lane.resumed"; at: string; laneId: string; status: "running" | "waiting_decision" }
  | { type: "draft.created"; at: string; draftId: string; title: string; group: string }
  | { type: "draft.claimed"; at: string; draftId: string }
  | { type: "draft.dismissed"; at: string; draftId: string }
  | { type: "lane.completed"; at: string; laneId: string }
  | { type: "lane.failed"; at: string; laneId: string; failure?: string }
  | { type: "lane.closed"; at: string; laneId: string };

/** The clock and id source a transition reads; `store.ts` supplies the real ones. */
export type FactoryContext = {
  now: () => Date;
  uuid: () => string;
};

/** What one transition produced: the value its caller asked for and the events it emitted in order. */
export type FactoryResult<T> = {
  value: T;
  events: FactoryEvent[];
};

export type CreateLaneInput = {
  title: string;
  prompt: string;
  group?: string;
  repoDir: string;
  cwd: string;
  pipeline: FactoryPipeline;
  /** `running` starts the first stage now; `queued` waits for a slot and holds no worker, worktree or stage run. */
  status?: "running" | "queued";
  worker?: string;
  workerPool?: string;
  worktree?: FactoryLaneWorktree;
  /** What the launch request asked for, kept while the lane is queued and cleared once it starts. */
  launch?: FactoryLaneLaunch;
  /** The most running lanes the named worker may hold, checked inside the transition so a race cannot pass it. */
  maxLanesPerWorker?: number;
};

export type StartQueuedLaneInput = {
  laneId: string;
  worker: string;
  workerPool?: string;
  cwd: string;
  worktree?: FactoryLaneWorktree;
  /** The most running lanes the named worker may hold, checked inside the transition so a race cannot pass it. */
  maxLanesPerWorker?: number;
};

export type FailQueuedLaneInput = { laneId: string; failure: string };

export type CompleteStageInput = {
  laneId: string;
  stageId?: string;
  outcome: "passed" | "failed";
  summary?: string;
  failure?: string;
  worker?: string;
  /** The node's `state.yaml`, when the stage finished with one. It is validated against the graph and the schema and
   * stored on the run; a manifest whose artifacts list is empty is still a legal advance. */
  manifest?: NodeManifestInput;
};

export type RecordVerdictInput = {
  laneId: string;
  /** The node the verdict is about; the lane's current stage when it does not say. */
  stageId?: string;
  decision: FactoryVerdictDecision;
  reason: string;
};

export type RecordFollowupInput = {
  laneId: string;
  title: string;
  problem: string;
  fix?: string;
  severity?: string;
  files?: string[];
};

export type UpdateStageRunAttributionInput = {
  laneId: string;
  stageId: string;
  attempt: number;
  role?: string;
  route?: string;
  model?: string;
  tokens?: number;
  /** This attempt's own context report: what its session held of its model's window, and the split it reported. */
  contextUsed?: number;
  contextWindow?: number;
  contextParts?: readonly FactoryContextPart[];
};

export type PromoteFollowupInput = {
  followupId: string;
  /** What the follow-up became: a suggested task id, a pull-request note or a new lane. */
  promotedTo?: string;
  /** The caller's request id: a resend of the same promotion changes nothing. */
  requestId?: string;
};

export type DismissFollowupInput = { followupId: string };

export type AssignFollowupInput = {
  followupId: string;
  /** The lane the work is handed to: it must exist and not be closed. */
  laneId: string;
};

export type SetLeaderSessionInput = {
  laneId: string;
  /** The conversation that leads the lane; absent clears the lane's leader. */
  sessionId?: string;
};

export type PauseLaneInput = { laneId: string };
export type ResumeLaneInput = { laneId: string };

export type CreateDraftInput = {
  title: string;
  spec: string;
  group?: string;
  pipeline?: string;
  pool?: string;
  /** The session the draft was written from, so that session's UI can find it. */
  sourceSessionId?: string;
};

export type ClaimDraftInput = { draftId: string };
export type DismissDraftInput = { draftId: string };

/** What the advance gate is asked: may this lane take this node's report, and is the report itself usable. */
export type AdvanceGateInput = {
  laneId: string;
  stageId?: string;
  manifest?: NodeManifestInput;
};

/** A gate that passed, or the one reason it did not. */
export type AdvanceGateResult = { ok: true } | { ok: false; reason: string };

export type LoopToInput = {
  laneId: string;
  targetStageId?: string;
  reason?: string;
};

export type EscalateInput = {
  laneId: string;
  reason: string;
  stageId?: string;
  worker?: string;
  priority?: number;
};

export type RaiseDecisionInput = {
  laneId: string;
  stageId?: string;
  kind?: FactoryDecisionKind;
  priority?: number;
  risk?: FactoryDecisionRisk;
  type?: string;
  agent?: string;
  model?: string;
  reasoning?: string;
  bodyLabel?: string;
  body?: string;
  format?: "text" | "code";
  files?: FactoryReviewFile[];
  header?: Partial<FactoryDecisionHeader>;
  impact: { headline: string; detail: string };
  /** What changed: the first part of the strict three-part agent brief. */
  whatChanged: string;
  /** Why the lane is blocked: the second part of the brief. */
  whyBlocked: string;
  /** The agent's recommended choice: the third part of the brief. */
  recommendation: string;
  /** Decision-level shared proof. */
  preview?: FactoryDecisionPreviewFields;
  /** 1-8 stepped questions; omitted derives one options question from `options`. */
  questions?: FactoryDecisionQuestion[];
  options: FactoryDecisionOption[];
  freeText?: boolean;
};

export type AnswerDecisionInput = {
  decisionId: string;
  answers?: FactoryDecisionAnswerEntry[];
  optionId?: string;
  text?: string;
  requestId?: string;
};

export type SupersedePullRequestCardsInput = {
  laneId: string;
  /** Why the cards were withdrawn, kept on each dismissed event. */
  reason?: string;
};

/** The lane after stale GitHub-action cards were withdrawn, and the cards it withdrew (empty when none matched). */
export type SupersededPullRequestCards = {
  lane: FactoryLane;
  dismissed: FactoryDecision[];
};

export type RecordArtifactInput = {
  laneId: string;
  stageId?: string;
  kind: FactoryArtifactKind;
  label: string;
  path?: string;
  href?: string;
  content?: string;
};

export type CloseLaneInput = { laneId: string };

export type UpdateLaneWorktreeInput = { laneId: string; worktree: FactoryLaneWorktree };

/** The pipeline a lane is to carry, validated like the one a new lane is created with. */
export type UpdateLanePipelineInput = { laneId: string; pipeline: FactoryPipeline };

/** A fresh, empty state document. */
export function emptyFactoryState(): FactoryState {
  return {
    version: FACTORY_STATE_VERSION,
    revision: 0,
    lanes: [],
    decisions: [],
    artifacts: [],
    followups: [],
    drafts: [],
    groupBindings: {},
  };
}

/** The binding a group lends its lanes, read as an own property only: a group named like an inherited key (`toString`,
 * `constructor`) names no binding at all instead of lending the object's own machinery. */
export function groupBindingOf(state: FactoryState, group: string): FactoryGroupBinding | undefined {
  return Object.hasOwn(state.groupBindings, group) ? state.groupBindings[group] : undefined;
}

const clip = (value: string, max: number): string => (value.length > max ? value.slice(0, max) : value);

function requiredText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new FactoryValidationError(`${field} is required`);
  return value.trim();
}

function optionalClip(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new FactoryValidationError(`${field} must be a string`);
  return clip(value, max);
}

/** A name an object is assigned to — a leader session, a lane — trimmed and refused, never clipped, when it is blank
 * or longer than its cap: a clipped id names something else than the caller named. */
function assignedText(value: unknown, field: string, max: number): string {
  const trimmed = requiredText(value, field);
  if (trimmed.length > max) throw new FactoryValidationError(`${field} is at most ${max} characters`);
  return trimmed;
}

/** An optional name: trimmed, nothing at all when it is blank, and clipped to its cap. */
function optionalName(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new FactoryValidationError(`${field} must be a string`);
  const trimmed = value.trim();
  return trimmed === "" ? undefined : clip(trimmed, max);
}

function priorityValue(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new FactoryValidationError("priority must be a number");
  return Math.max(0, Math.min(100, Math.trunc(value)));
}

/** The keys no state record may be built from: they name an object's own prototype machinery, so a store that
 * assigned them would either lose the entry or mutate a prototype instead of recording data. */
const RESERVED_KEYS: readonly string[] = ["__proto__", "constructor", "prototype"];

/** Whether a name would reach an object's prototype instead of becoming one of its own entries. */
export const isReservedStateKey = (key: string): boolean => RESERVED_KEYS.includes(key);

/** One own data property: defined rather than assigned, so no name can ever reach an object's prototype. */
function defineOwn<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

/** One decision option's metrics map: bounded keys, each a finite number or a clipped string. */
function optionMetrics(value: unknown, field: string): Record<string, string | number> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new FactoryValidationError(`${field} must be a mapping of names to values`);
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > FACTORY_DECISION_OPTION_METRICS_LIMIT) {
    throw new FactoryValidationError(`${field} carries at most ${FACTORY_DECISION_OPTION_METRICS_LIMIT} metrics`);
  }
  const metrics: Record<string, string | number> = {};
  for (const [key, raw] of entries) {
    if (key.trim() === "" || key.length > FACTORY_DECISION_OPTION_METRIC_TEXT_LIMIT) {
      throw new FactoryValidationError(`${field} names need 1 to ${FACTORY_DECISION_OPTION_METRIC_TEXT_LIMIT} characters`);
    }
    // Refused rather than dropped: an entry assigned to `__proto__` would silently vanish from the metrics the card
    // draws, and one assigned to a prototype key would mutate the map's prototype instead.
    if (isReservedStateKey(key)) throw new FactoryValidationError(`${field} cannot name a metric "${key}"`);
    if (typeof raw === "number") {
      if (!Number.isFinite(raw)) throw new FactoryValidationError(`${field}.${key} must be a finite number`);
      defineOwn(metrics, key, raw);
    } else if (typeof raw === "string") {
      defineOwn(metrics, key, clip(raw, FACTORY_DECISION_OPTION_METRIC_TEXT_LIMIT));
    } else {
      throw new FactoryValidationError(`${field}.${key} must be a string or a number`);
    }
  }
  return metrics;
}

/** A screenshot or image URL a card may draw: the gateway's own media route or an inline data URL, never a remote
 * URL a card would make the browser fetch. */
export const isImagePreviewUrl = (value: string): boolean =>
  value.startsWith("/__hui/media/") || /^data:image\//iu.test(value);

/** A video URL a card may play inline: the gateway's own media route or an inline data URL. */
export const isVideoPreviewUrl = (value: string): boolean =>
  value.startsWith("/__hui/media/") || /^data:video\//iu.test(value);

/** The proof fields a decision, option or question option may carry, validated. */
function previewFieldsOf(value: Record<string, unknown>, where: string): FactoryDecisionPreviewFields {
  const fields: FactoryDecisionPreviewFields = {};
  for (const key of ["preview", "previewHtml", "previewImage", "previewVideo", "previewMermaid"] as const) {
    const raw = value[key];
    if (raw === undefined) continue;
    if (typeof raw !== "string") throw new FactoryValidationError(`${where}.${key} must be a string`);
    if (key === "previewImage" && !isImagePreviewUrl(raw)) {
      throw new FactoryValidationError(`${where}.previewImage must be a /__hui/media/... or data:image/... URL`);
    }
    if (key === "previewVideo" && !isVideoPreviewUrl(raw)) {
      throw new FactoryValidationError(`${where}.previewVideo must be a /__hui/media/... or data:video/... URL`);
    }
    fields[key] = clip(raw, FACTORY_DECISION_OPTION_PREVIEW_LIMIT);
  }
  return fields;
}

function parseQuestionOption(value: unknown, where: string): FactoryQuestionOption {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new FactoryValidationError(`${where} must be an object`);
  }
  const record = value as Record<string, unknown>;
  const option: FactoryQuestionOption = {
    label: clip(requiredText(record["label"], `${where}.label`), FACTORY_DECISION_QUESTION_OPTION_LABEL_LIMIT),
    ...previewFieldsOf(record, where),
  };
  const description = optionalClip(record["description"], `${where}.description`, FACTORY_DECISION_QUESTION_OPTION_DESCRIPTION_LIMIT);
  if (description !== undefined) option.description = description;
  return option;
}

function parseDecisionQuestion(value: unknown, where: string): FactoryDecisionQuestion {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new FactoryValidationError(`${where} must be an object`);
  }
  const record = value as Record<string, unknown>;
  const header = clip(requiredText(record["header"], `${where}.header`), FACTORY_DECISION_QUESTION_HEADER_LIMIT);
  const question = clip(requiredText(record["question"], `${where}.question`), FACTORY_DECISION_QUESTION_TEXT_LIMIT);
  const inputRaw = record["input"] ?? "options";
  if (inputRaw !== "options" && inputRaw !== "slider" && inputRaw !== "text") {
    throw new FactoryValidationError(`${where}.input must be options, slider or text`);
  }
  const input = inputRaw as FactoryDecisionQuestionInput;
  const multiRaw = record["multiSelect"];
  if (multiRaw !== undefined && typeof multiRaw !== "boolean") {
    throw new FactoryValidationError(`${where}.multiSelect must be a boolean`);
  }
  const multiSelect = multiRaw === true;
  if (input !== "options") {
    if (multiSelect) throw new FactoryValidationError(`${where}.multiSelect only applies to an options question`);
    const rawOptions = record["options"];
    if (Array.isArray(rawOptions) && rawOptions.length > 0) {
      throw new FactoryValidationError(`${where} is a ${input} question and takes no options`);
    }
    if (input === "slider") {
      const min = record["min"];
      const max = record["max"];
      if (typeof min !== "number" || !Number.isFinite(min) || typeof max !== "number" || !Number.isFinite(max)) {
        throw new FactoryValidationError(`${where} needs a numeric min and max`);
      }
      if (min >= max) throw new FactoryValidationError(`${where}.min must be below max`);
      const step = record["step"] === undefined ? 1 : record["step"];
      if (typeof step !== "number" || !Number.isFinite(step) || step <= 0) {
        throw new FactoryValidationError(`${where}.step must be above zero`);
      }
      const unit = optionalClip(record["unit"], `${where}.unit`, 16);
      return { header, question, multiSelect: false, options: [], input, min, max, step, ...(unit ? { unit } : {}) };
    }
    const placeholder = optionalClip(record["placeholder"], `${where}.placeholder`, 200);
    return { header, question, multiSelect: false, options: [], input, ...(placeholder ? { placeholder } : {}) };
  }
  const rawOptions = record["options"];
  if (!Array.isArray(rawOptions) || rawOptions.length < 1 || rawOptions.length > FACTORY_DECISION_QUESTION_OPTION_LIMIT) {
    throw new FactoryValidationError(`${where}.options must hold 1 to ${FACTORY_DECISION_QUESTION_OPTION_LIMIT} options`);
  }
  const options = rawOptions.map((option, index) => parseQuestionOption(option, `${where}.options[${index}]`));
  const labels = new Set<string>();
  for (const option of options) {
    if (labels.has(option.label)) throw new FactoryValidationError(`${where}.options names "${option.label}" twice`);
    labels.add(option.label);
  }
  return { header, question, multiSelect, options, input };
}

/** Whether a set of answer options carries an immediate action that requires a single-question card. */
export function decisionOptionsNeedOneQuestion(options: readonly FactoryDecisionOption[]): boolean {
  return options.some((option) => option.action !== undefined || option.id === "abort");
}

/** Whether an action/abort card's question mirrors its options exactly, so answering it resolves the matching option
 * id and performs the action or abort. */
export function actionCardQuestionMatches(options: readonly FactoryDecisionOption[], question: FactoryDecisionQuestion): boolean {
  if (question.input !== "options" || question.multiSelect) return false;
  if (question.options.length !== options.length) return false;
  return question.options.every((option, index) => option.label === options[index]!.label);
}

/** One question derived from a decision's options, used when a caller names none. */
export function decisionQuestionFromOptions(options: readonly FactoryDecisionOption[], question = "Choose an option"): FactoryDecisionQuestion {
  return {
    header: "Decision",
    question,
    multiSelect: false,
    options: options.map((option) => ({
      label: option.label,
      ...(option.description !== undefined || option.consequence !== undefined
        ? { description: option.description ?? option.consequence }
        : {}),
      ...(option.preview !== undefined ? { preview: option.preview } : {}),
      ...(option.previewHtml !== undefined ? { previewHtml: option.previewHtml } : {}),
      ...(option.previewImage !== undefined ? { previewImage: option.previewImage } : {}),
      ...(option.previewVideo !== undefined ? { previewVideo: option.previewVideo } : {}),
      ...(option.previewMermaid !== undefined ? { previewMermaid: option.previewMermaid } : {}),
    })),
    input: "options",
  };
}

/** The option id an answer names, directly or through the first question's selected label. */
export function resolveDecisionOptionId(
  decision: Pick<FactoryDecision, "options" | "questions">,
  input: { optionId?: string; answers?: readonly FactoryDecisionAnswerEntry[] },
): string | undefined {
  const direct = input.optionId;
  if (direct !== undefined) return direct;
  if (!input.answers || input.answers.length === 0) return undefined;
  if (decision.questions.length !== 1) return undefined;
  const firstQuestion = decision.questions[0];
  if (firstQuestion === undefined || firstQuestion.input !== "options" || firstQuestion.multiSelect) return undefined;
  const first = input.answers.find((entry) => entry.selected.length > 0) ?? input.answers[0];
  const label = first?.selected[0]?.trim();
  if (!label) return undefined;
  // Two options with the same label leave the pick ambiguous, so no option id is guessed.
  const matches = decision.options.filter((option) => option.label.trim() === label);
  return matches.length === 1 ? matches[0]!.id : undefined;
}

/** One recorded answer as the leader reads it: every answered question, or the legacy pick and words. */
export function formatDecisionAnswer(
  decision: Pick<FactoryDecision, "options" | "questions">,
  answer: { answers?: readonly FactoryDecisionAnswerEntry[]; optionId?: string; text?: string },
): string {
  const parts: string[] = [];
  for (const entry of answer.answers ?? []) {
    const picked = entry.selected.filter((label) => label.trim() !== "").join(", ");
    const custom = entry.custom?.trim() ?? "";
    const described = [picked ? `selected ${picked}` : "", custom ? `typed "${custom}"` : ""].filter(Boolean).join("; ");
    if (described) parts.push(`${entry.header}: ${described}`);
  }
  if (answer.optionId !== undefined && answer.optionId !== "") {
    const option = decision.options.find((each) => each.id === answer.optionId);
    const label = option !== undefined ? `${option.label} (${answer.optionId})` : answer.optionId;
    if (!(answer.answers ?? []).some((entry) => entry.selected.includes(option?.label ?? ""))) parts.push(`option ${label}`);
  }
  const text = answer.text?.trim() ?? "";
  if (text !== "" && !(answer.answers ?? []).some((entry) => entry.custom?.trim() === text)) parts.push(`typed "${text}"`);
  return parts.join("; ");
}

const legacyText = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
};

const legacyNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const legacyPreview = (record: Record<string, unknown>): FactoryDecisionPreviewFields => {
  const fields: FactoryDecisionPreviewFields = {};
  for (const key of ["preview", "previewHtml", "previewImage", "previewVideo", "previewMermaid"] as const) {
    const raw = record[key];
    if (typeof raw !== "string") continue;
    // A stored record written before the URL rule keeps no remote image or video that a card would fetch.
    if (key === "previewImage" && !isImagePreviewUrl(raw)) continue;
    if (key === "previewVideo" && !isVideoPreviewUrl(raw)) continue;
    fields[key] = raw;
  }
  return fields;
};

const hasPreview = (fields: FactoryDecisionPreviewFields): boolean =>
  Object.values(fields).some((value) => value !== undefined && value !== "");

const legacyQuestionOption = (value: unknown): FactoryQuestionOption | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const label = legacyText(record["label"]);
  if (!label) return undefined;
  const description = legacyText(record["description"]);
  const preview = legacyPreview(record);
  return { label, ...(description !== undefined ? { description } : {}), ...preview };
};

const legacyQuestion = (value: unknown): FactoryDecisionQuestion | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const header = legacyText(record["header"]);
  const question = legacyText(record["question"]);
  if (!header || !question) return undefined;
  const input = record["input"] === "slider" || record["input"] === "text" || record["input"] === "options"
    ? record["input"]
    : "options";
  const options = Array.isArray(record["options"])
    ? record["options"].flatMap((option) => {
      const parsed = legacyQuestionOption(option);
      return parsed ? [parsed] : [];
    })
    : [];
  const multiSelect = record["multiSelect"] === true;
  if (input === "slider") {
    const min = legacyNumber(record["min"]) ?? 0;
    const maxRaw = legacyNumber(record["max"]) ?? min + 1;
    const max = maxRaw > min ? maxRaw : min + 1;
    const step = legacyNumber(record["step"]);
    const unit = legacyText(record["unit"]);
    return { header, question, multiSelect: false, options: [], input, min, max, ...(step !== undefined && step > 0 ? { step } : {}), ...(unit ? { unit } : {}) };
  }
  if (input === "text") {
    const placeholder = legacyText(record["placeholder"]);
    return { header, question, multiSelect: false, options: [], input, ...(placeholder ? { placeholder } : {}) };
  }
  return { header, question, multiSelect, options, input };
};

const legacyOption = (value: unknown): FactoryDecisionOption | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const id = legacyText(record["id"]);
  const label = legacyText(record["label"]);
  if (!id || !label) return undefined;
  const option: FactoryDecisionOption = { id, label, ...legacyPreview(record) };
  const description = legacyText(record["description"]);
  if (description !== undefined) option.description = description;
  const consequence = legacyText(record["consequence"]);
  if (consequence !== undefined) option.consequence = consequence;
  if (record["recommended"] === true) option.recommended = true;
  const action = record["action"];
  if (action === "mark-ready" || action === "merge") option.action = action;
  const diffSize = legacyText(record["diffSize"]);
  if (diffSize !== undefined) option.diffSize = diffSize;
  const openRisk = legacyText(record["openRisk"]);
  if (openRisk !== undefined) option.openRisk = openRisk;
  if (typeof record["metrics"] === "object" && record["metrics"] !== null && !Array.isArray(record["metrics"])) {
    const metrics: Record<string, string | number> = {};
    for (const [key, raw] of Object.entries(record["metrics"] as Record<string, unknown>)) {
      if (typeof raw === "string" || (typeof raw === "number" && Number.isFinite(raw))) metrics[key] = raw;
    }
    if (Object.keys(metrics).length > 0) option.metrics = metrics;
  }
  if (Array.isArray(record["artifactIds"])) {
    const ids = record["artifactIds"].filter((each): each is string => typeof each === "string");
    if (ids.length > 0) option.artifactIds = ids;
  }
  return option;
};

const legacyAnswerEntry = (value: unknown): FactoryDecisionAnswerEntry | undefined => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const header = legacyText(record["header"]);
  if (header === undefined) return undefined;
  const selected = Array.isArray(record["selected"])
    ? record["selected"].filter((each): each is string => typeof each === "string")
    : [];
  const custom = legacyText(record["custom"]);
  return { header, selected, ...(custom !== undefined ? { custom } : {}) };
};

/**
 * Normalize a persisted decision into the current shape without rewriting the stored ledger: a decision written by an
 * older build gains the three-part brief, one derived question for its options, its proof fields mapped from legacy
 * evidence or option previews, and loses retired Review Center fields. Pure and lenient: nothing here throws.
 */
export function normalizeDecision(value: Record<string, unknown>): FactoryDecision {
  const legacyImpact = typeof value["impact"] === "object" && value["impact"] !== null && !Array.isArray(value["impact"])
    ? value["impact"] as Record<string, unknown>
    : {};
  const options = Array.isArray(value["options"])
    ? value["options"].flatMap((option) => {
      const parsed = legacyOption(option);
      return parsed ? [parsed] : [];
    })
    : [];
  const whatChanged = legacyText(value["whatChanged"]) ?? legacyText(legacyImpact["headline"]) ?? legacyText(value["reasoning"]) ?? "Decision needed";
  const whyBlocked = legacyText(value["whyBlocked"]) ?? legacyText(legacyImpact["detail"]) ?? legacyText(value["reasoning"]) ?? "The lane is waiting on the operator.";
  const recommendedOption = options.find((option) => option.recommended === true);
  const recommendation = legacyText(value["recommendation"])
    ?? (recommendedOption ? `Recommended: ${recommendedOption.label}` : "Review the brief and answer the questionnaire.");
  const storedQuestions = Array.isArray(value["questions"])
    ? value["questions"].flatMap((question) => {
      const parsed = legacyQuestion(question);
      return parsed ? [parsed] : [];
    })
    : [];
  const questions = storedQuestions.length > 0
    ? storedQuestions
    : [decisionQuestionFromOptions(options, whatChanged)];
  const preview = legacyPreview(value);
  // Legacy evidence was a flat list; map its screenshot and summaries onto the decision-level shared preview.
  if (Array.isArray(value["evidence"]) && !hasPreview(preview)) {
    const evidence = value["evidence"].filter((item): item is Record<string, unknown> =>
      typeof item === "object" && item !== null && !Array.isArray(item));
    for (const item of evidence) {
      const href = legacyText(item["href"]);
      if (item["kind"] === "screenshot" && href && isImagePreviewUrl(href)) {
        preview.previewImage = href;
      }
    }
    const summaries = evidence
      .map((item) => {
        const label = legacyText(item["label"]);
        const summary = legacyText(item["summary"]);
        if (!label) return undefined;
        return summary ? `- **${label}**: ${summary}` : `- ${label}`;
      })
      .filter((line): line is string => line !== undefined);
    if (summaries.length > 0) preview.preview = summaries.join("\n");
  }
  const rawBody = value["body"];
  let body: string | undefined;
  if (typeof rawBody === "string") body = rawBody;
  else if (Array.isArray(rawBody)) {
    const parts = rawBody.map((segment) => {
      if (typeof segment === "string") return segment;
      if (typeof segment === "object" && segment !== null && typeof (segment as Record<string, unknown>)["text"] === "string") {
        return (segment as Record<string, unknown>)["text"] as string;
      }
      return "";
    });
    const joined = parts.join("");
    if (joined.trim() !== "") body = joined;
  }
  const files = Array.isArray(value["files"])
    ? value["files"].flatMap((file) => {
      if (typeof file !== "object" || file === null || Array.isArray(file)) return [];
      const record = file as Record<string, unknown>;
      const path = legacyText(record["path"]);
      if (!path) return [];
      const added = legacyNumber(record["added"]);
      const removed = legacyNumber(record["removed"]);
      const start = legacyNumber(record["start"]);
      const diff = typeof record["diff"] === "string" ? record["diff"] : undefined;
      return [{
        path,
        ...(added !== undefined ? { added } : {}),
        ...(removed !== undefined ? { removed } : {}),
        ...(diff !== undefined ? { diff } : {}),
        ...(start !== undefined ? { start } : {}),
      }];
    })
    : [];
  const rawHeader = typeof value["header"] === "object" && value["header"] !== null && !Array.isArray(value["header"])
    ? value["header"] as Record<string, unknown>
    : {};
  const stageId = legacyText(value["stageId"]) ?? "";
  const header: FactoryDecision["header"] = {
    project: legacyText(rawHeader["project"]) ?? "",
    lane: legacyText(rawHeader["lane"]) ?? "",
    stage: legacyText(rawHeader["stage"]) ?? stageId,
    loop: legacyNumber(rawHeader["loop"]) ?? 1,
  };
  const rawAnswer = typeof value["answer"] === "object" && value["answer"] !== null && !Array.isArray(value["answer"])
    ? value["answer"] as Record<string, unknown>
    : undefined;
  let answer: FactoryDecisionAnswer | undefined;
  if (rawAnswer) {
    const answeredAt = legacyText(rawAnswer["answeredAt"]) ?? legacyText(value["answeredAt"]) ?? legacyText(value["createdAt"]) ?? new Date(0).toISOString();
    const entries = Array.isArray(rawAnswer["answers"])
      ? rawAnswer["answers"].flatMap((entry) => {
        const parsed = legacyAnswerEntry(entry);
        return parsed ? [parsed] : [];
      })
      : [];
    const optionId = legacyText(rawAnswer["optionId"]);
    const text = legacyText(rawAnswer["text"]);
    const requestId = legacyText(rawAnswer["requestId"]);
    answer = {
      ...(entries.length > 0 ? { answers: entries } : {}),
      ...(optionId !== undefined ? { optionId } : {}),
      ...(text !== undefined ? { text } : {}),
      answeredAt,
      ...(requestId !== undefined ? { requestId } : {}),
    };
  }
  const kind = value["kind"] === "approval" || value["kind"] === "review" || value["kind"] === "escalation" || value["kind"] === "question"
    ? value["kind"]
    : "approval";
  const status = value["status"] === "open" || value["status"] === "answered" || value["status"] === "dismissed"
    ? value["status"]
    : "answered";
  const createdAt = legacyText(value["createdAt"]) ?? new Date(0).toISOString();
  const decision: FactoryDecision = {
    id: typeof value["id"] === "string" ? value["id"] : "",
    laneId: typeof value["laneId"] === "string" ? value["laneId"] : "",
    stageId,
    loop: legacyNumber(value["loop"]) ?? 1,
    kind,
    priority: legacyNumber(value["priority"]) ?? 5,
    header,
    impact: {
      headline: clip(legacyText(legacyImpact["headline"]) ?? whatChanged, FACTORY_DECISION_HEADLINE_LIMIT),
      detail: clip(legacyText(legacyImpact["detail"]) ?? whyBlocked, FACTORY_DECISION_DETAIL_LIMIT),
    },
    whatChanged,
    whyBlocked,
    recommendation,
    ...preview,
    questions,
    options,
    status,
    createdAt,
    freeText: typeof value["freeText"] === "boolean" ? value["freeText"] : true,
  };
  const risk = value["risk"];
  if (risk === "high" || risk === "medium" || risk === "low") decision.risk = risk;
  for (const key of ["type", "agent", "model", "reasoning", "bodyLabel"] as const) {
    const text = legacyText(value[key]);
    if (text !== undefined) decision[key] = text;
  }
  if (body !== undefined) decision.body = body;
  if (value["format"] === "text" || value["format"] === "code") decision.format = value["format"];
  if (files.length > 0) decision.files = files;
  if (answer !== undefined) {
    decision.answer = answer;
    const answeredAt = legacyText(value["answeredAt"]);
    if (answeredAt !== undefined) decision.answeredAt = answeredAt;
  }
  return decision;
}

function findLane(state: FactoryState, laneId: string): FactoryLane {
  const lane = state.lanes.find((each) => each.id === laneId);
  if (!lane) throw new FactoryNotFoundError(`Unknown lane: ${laneId}`);
  return lane;
}

function findDraft(state: FactoryState, draftId: string): FactoryDraft {
  const draft = state.drafts.find((each) => each.id === draftId);
  if (!draft) throw new FactoryNotFoundError(`Unknown draft: ${draftId}`);
  return draft;
}

function findStage(lane: FactoryLane, stageId: string): FactoryStage {
  const stage = lane.pipeline.stages.find((each) => each.id === stageId);
  if (!stage) throw new FactoryValidationError(`Pipeline "${lane.pipeline.name}" has no stage "${stageId}"`);
  return stage;
}

/** The key a stage's loop budget is counted under: the stage it loops to, or itself when it declares none. */
function loopKey(stage: FactoryStage): string {
  return `${stage.id}->${stage.loopTo ?? stage.id}`;
}

/** The loop number a decision's header shows: how many loops this stage has taken, plus the one in hand. */
function loopNumber(lane: FactoryLane, stage: FactoryStage): number {
  return (lane.loopCounts[loopKey(stage)] ?? 0) + 1;
}

/** Keep a lane's stage runs and loop events bounded, newest last. */
function trimLane(lane: FactoryLane): void {
  if (lane.stageRuns.length > FACTORY_LANE_STAGE_RUN_LIMIT) {
    lane.stageRuns = lane.stageRuns.slice(-FACTORY_LANE_STAGE_RUN_LIMIT);
  }
  if (lane.loopEvents.length > FACTORY_LANE_LOOP_EVENT_LIMIT) {
    lane.loopEvents = lane.loopEvents.slice(-FACTORY_LANE_LOOP_EVENT_LIMIT);
  }
}

/** How long a run lasted, from the start it was given to the end that settled it. */
function elapsedMs(startedAt: string | undefined, endedAt: string): number {
  if (startedAt === undefined) return 0;
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  return end - start;
}

/**
 * Start an attempt at one stage: push the run, count the visit and move the stage clock. Every place that begins an
 * attempt goes through here, so the visit count, the attempt number and `currentStageStartedAt` can never disagree.
 */
function beginStageRun(lane: FactoryLane, stage: FactoryStage, at: string, ctx: FactoryContext): FactoryStageRun {
  const defaultRoute = stage.route ?? stage.routes?.[0];
  const run: FactoryStageRun = {
    id: ctx.uuid(),
    laneId: lane.id,
    stageId: stage.id,
    skill: stage.skill,
    attempt: nextAttempt(lane, stage.id),
    status: "running",
    role: roleLabelForStage(stage.id, stage.skill, defaultRoute),
    ...(defaultRoute ? { route: defaultRoute } : {}),
    startedAt: at,
    ...(lane.worker !== undefined ? { worker: lane.worker } : {}),
  };
  lane.stageRuns.push(run);
  trimLane(lane);
  lane.stageVisits[stage.id] = (lane.stageVisits[stage.id] ?? 0) + 1;
  lane.currentStageStartedAt = at;
  return run;
}

/**
 * The parts of one attempt's context report, bounded: an unreadable part is dropped rather than written, a label is
 * clipped and a count is truncated to a whole non-negative number. An empty list is no report, not an empty split.
 */
function contextPartsOf(parts: readonly FactoryContextPart[] | undefined): FactoryContextPart[] {
  if (!Array.isArray(parts)) return [];
  const kept: FactoryContextPart[] = [];
  for (const part of parts) {
    if (kept.length >= FACTORY_CONTEXT_PART_LIMIT) break;
    if (part === null || typeof part !== "object") continue;
    const id = typeof part.id === "string" ? clip(part.id.trim(), FACTORY_CONTEXT_LABEL_LIMIT) : "";
    if (id === "") continue;
    if (typeof part.tokens !== "number" || !Number.isFinite(part.tokens) || part.tokens < 0) continue;
    const label = typeof part.label === "string" ? clip(part.label.trim(), FACTORY_CONTEXT_LABEL_LIMIT) : "";
    kept.push({ id, label: label === "" ? id : label, tokens: Math.trunc(part.tokens) });
  }
  return kept;
}

/**
 * Update the resolved agent role, route, model or token count recorded on one stage attempt, and the context report
 * its own session measured when the node reported done. A run keeps the report it recorded: nothing here invents one
 * from token spend, and an unusable context number writes nothing.
 */
export function updateStageRunAttribution(
  state: FactoryState,
  input: UpdateStageRunAttributionInput,
  ctx: FactoryContext,
): FactoryResult<FactoryLane> {
  const lane = findLane(state, input.laneId);
  const run = [...lane.stageRuns].reverse().find((each) => each.stageId === input.stageId && each.attempt === input.attempt);
  if (!run) return { value: lane, events: [] };
  let changed = false;
  const route = optionalName(input.route, "route", 120);
  const role = optionalName(input.role, "role", 120) ?? (route ? roleLabelForStage(run.stageId, run.skill, route) : undefined);
  const model = optionalName(input.model, "model", 200);
  if (role !== undefined && run.role !== role) {
    run.role = role;
    changed = true;
  }
  if (route !== undefined && run.route !== route) {
    run.route = route;
    changed = true;
  }
  if (model !== undefined && run.model !== model) {
    run.model = model;
    changed = true;
  }
  if (typeof input.tokens === "number" && Number.isFinite(input.tokens) && input.tokens >= 0) {
    const tokens = Math.trunc(input.tokens);
    if (run.tokens !== tokens) {
      run.tokens = tokens;
      changed = true;
    }
  }
  if (typeof input.contextUsed === "number" && Number.isFinite(input.contextUsed) && input.contextUsed >= 0) {
    const used = Math.trunc(input.contextUsed);
    if (run.contextUsed !== used) {
      run.contextUsed = used;
      changed = true;
    }
  }
  if (typeof input.contextWindow === "number" && Number.isFinite(input.contextWindow) && input.contextWindow >= 1) {
    const window = Math.trunc(input.contextWindow);
    if (run.contextWindow !== window) {
      run.contextWindow = window;
      changed = true;
    }
  }
  const parts = contextPartsOf(input.contextParts);
  if (parts.length > 0 && !isDeepStrictEqual(run.contextParts, parts)) {
    run.contextParts = parts;
    changed = true;
  }
  if (changed) lane.updatedAt = ctx.now().toISOString();
  return { value: lane, events: [] };
}

/**
 * Settle an attempt: give it its status and end, time it, and add that time to its stage's total. Timing accrues once
 * per attempt, at the end that settles it, so an attempt that waited on a card and resumed is counted once.
 */
function endStageRun(lane: FactoryLane, run: FactoryStageRun, status: "passed" | "failed", at: string): void {
  run.status = status;
  run.endedAt = at;
  run.durationMs = elapsedMs(run.startedAt, at);
  lane.stageTimeMs[run.stageId] = (lane.stageTimeMs[run.stageId] ?? 0) + run.durationMs;
  delete run.decisionId;
}

/**
 * Record one edge the lane took. The same from/to/label increments its count and refreshes its last detail and time
 * rather than adding a row, so a lane that loops twenty times still draws two transitions.
 */
function recordTransition(
  lane: FactoryLane,
  edge: { from: string; to: string; label: string; detail?: string },
  at: string,
  ctx: FactoryContext,
): void {
  const detail = edge.detail === undefined ? undefined : clip(edge.detail, FACTORY_TRANSITION_DETAIL_LIMIT);
  const existing = lane.transitions.find((each) => each.from === edge.from && each.to === edge.to && each.label === edge.label);
  if (existing) {
    existing.count += 1;
    existing.lastAt = at;
    if (detail !== undefined) existing.lastDetail = detail;
    return;
  }
  lane.transitions.push({
    id: ctx.uuid(),
    from: edge.from,
    to: edge.to,
    label: edge.label,
    count: 1,
    ...(detail !== undefined ? { lastDetail: detail } : {}),
    lastAt: at,
  });
  if (lane.transitions.length > FACTORY_LANE_TRANSITION_LIMIT) {
    lane.transitions = lane.transitions.slice(-FACTORY_LANE_TRANSITION_LIMIT);
  }
}

/** Keep every open decision and the newest settled ones, so the document cannot grow with a long-running gateway. */
export function capDecisions(state: FactoryState): void {
  const keep = new Set<FactoryDecision>();
  const settled: FactoryDecision[] = [];
  for (const decision of state.decisions) {
    if (decision.status === "open") keep.add(decision);
    else settled.push(decision);
  }
  for (const decision of settled.slice(-FACTORY_SETTLED_DECISION_LIMIT)) keep.add(decision);
  if (keep.size !== state.decisions.length) state.decisions = state.decisions.filter((decision) => keep.has(decision));
}

/**
 * Keep every lane still in hand — `queued`, `running`, `waiting_decision`, `blocked` and `paused` — and only the newest
 * finished ones — `completed`, `failed` and `closed` — newest by `closedAt ?? updatedAt` with the id breaking a tie.
 * A paused lane is in hand: it keeps its worker, its checkout and its stage run, so it is never pruned.
 * A pruned lane takes its artifacts, its decisions and its unpromoted follow-ups with it, so nothing in the document
 * references a lane that is no longer there; a follow-up already promoted is kept, because it now belongs to whatever
 * it became. `keepLaneId` is the lane the transition in hand just finished: it is never pruned, so the lane a caller
 * is handed is always the one the document holds.
 */
export function capLanes(state: FactoryState, keepLaneId?: string): void {
  const terminal = state.lanes.filter((lane) => isTerminalLaneStatus(lane.status));
  if (terminal.length <= FACTORY_TERMINAL_LANE_LIMIT) return;
  // The lane the transition in hand just finished sorts first, so the lane a caller is handed is always one the
  // document still holds; the rest are newest first by `closedAt ?? updatedAt` with the id breaking a tie.
  const newest = new Set([...terminal]
    .sort((left, right) => {
      if (left.id === keepLaneId) return -1;
      if (right.id === keepLaneId) return 1;
      const leftAt = left.closedAt ?? left.updatedAt;
      const rightAt = right.closedAt ?? right.updatedAt;
      return rightAt.localeCompare(leftAt) || right.id.localeCompare(left.id);
    })
    .slice(0, FACTORY_TERMINAL_LANE_LIMIT)
    .map((lane) => lane.id));
  const pruned = new Set<string>();
  for (const lane of terminal) if (!newest.has(lane.id)) pruned.add(lane.id);
  if (pruned.size === 0) return;
  state.lanes = state.lanes.filter((lane) => !pruned.has(lane.id));
  state.artifacts = state.artifacts.filter((artifact) => !pruned.has(artifact.laneId));
  state.decisions = state.decisions.filter((decision) => !pruned.has(decision.laneId));
  state.followups = state.followups.filter((followup) => !pruned.has(followup.laneId) || followup.promoted);
  capFollowups(state);
}

/**
 * Keep every open follow-up and only the newest settled ones, so a long-running gateway cannot grow the document with
 * follow-ups nobody will look at again.
 */
export function capFollowups(state: FactoryState): void {
  const open = state.followups.filter((followup) => followup.status === "open");
  const settled = state.followups.filter((followup) => followup.status !== "open");
  if (settled.length <= FACTORY_SETTLED_FOLLOWUP_LIMIT) return;
  const newest = new Set([...settled]
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id))
    .slice(0, FACTORY_SETTLED_FOLLOWUP_LIMIT));
  const keep = new Set([...open, ...newest]);
  state.followups = state.followups.filter((followup) => keep.has(followup));
}

/**
 * Keep the newest pending drafts, and the newest claimed or dismissed ones beside them, so a session that drafts over
 * and over cannot grow the document with specs nobody will confirm. A claimed or dismissed draft is the record of what
 * a launch came from, so it is capped like a settled follow-up rather than dropped at once. A draft on its way to
 * being settled is pending while it is recorded, so with the pending side already at its cap the oldest pending draft
 * goes with the newest settled one; the pending side never exceeds its cap.
 */
export function capDrafts(state: FactoryState): void {
  const newestFirst = (left: FactoryDraft, right: FactoryDraft): number =>
    right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id);
  const pending = state.drafts.filter((draft) => draft.status === "pending");
  const settled = state.drafts.filter((draft) => draft.status !== "pending");
  const keep = new Set([
    ...(pending.length > FACTORY_DRAFT_LIMIT ? [...pending].sort(newestFirst).slice(0, FACTORY_DRAFT_LIMIT) : pending),
    ...(settled.length > FACTORY_SETTLED_DRAFT_LIMIT ? [...settled].sort(newestFirst).slice(0, FACTORY_SETTLED_DRAFT_LIMIT) : settled),
  ]);
  if (keep.size !== state.drafts.length) state.drafts = state.drafts.filter((draft) => keep.has(draft));
}

/** Keep the newest artifacts, at most 100 per lane and 500 in the whole document. */
export function capArtifacts(state: FactoryState): void {
  const perLane = new Map<string, number>();
  const keep = new Set<FactoryArtifact>();
  let total = 0;
  for (let index = state.artifacts.length - 1; index >= 0; index -= 1) {
    const artifact = state.artifacts[index]!;
    if (total >= FACTORY_ARTIFACT_LIMIT) break;
    const count = perLane.get(artifact.laneId) ?? 0;
    if (count >= FACTORY_LANE_ARTIFACT_LIMIT) continue;
    perLane.set(artifact.laneId, count + 1);
    total += 1;
    keep.add(artifact);
  }
  if (keep.size !== state.artifacts.length) state.artifacts = state.artifacts.filter((artifact) => keep.has(artifact));
}

/**
 * Create a lane. A `running` lane starts its pipeline's first stage at once with attempt 1 already in hand, and emits
 * `lane.created` then `stage.started`. A `queued` lane holds no worker, checkout or stage run yet: a slot frees and
 * `startQueuedLane` puts it to work, and creation emits `lane.created` alone.
 */
export function createLane(state: FactoryState, input: CreateLaneInput, ctx: FactoryContext): FactoryResult<FactoryLane> {
  const title = clip(requiredText(input.title, "title"), FACTORY_TITLE_LIMIT);
  const prompt = clip(requiredText(input.prompt, "prompt"), FACTORY_PROMPT_LIMIT);
  const repoDir = requiredText(input.repoDir, "repoDir");
  const cwd = requiredText(input.cwd, "cwd");
  const pipeline = validatePipeline(input.pipeline);
  const first = pipeline.stages[0];
  if (!first) throw new FactoryValidationError("A pipeline needs at least one stage");
  const status = input.status === "queued" ? "queued" : "running";
  const worker = optionalClip(input.worker, "worker", 100);
  const workerPool = optionalClip(input.workerPool, "workerPool", 100);
  const worktree = input.worktree ? laneWorktree(input.worktree) : undefined;
  const launch = input.launch === undefined ? undefined : laneLaunch(input.launch);
  // The lane cap is checked here, inside the serialized transition: the route's own pre-check reads state that a
  // concurrent lane creation could already have changed. A refused lane consumes no id and no clock tick. A queued
  // lane holds no slot, so it is never refused for one.
  const maxLanes = input.maxLanesPerWorker;
  if (status === "running" && worker !== undefined && maxLanes !== undefined) {
    const active = state.lanes.filter((lane) => lane.worker === worker && FACTORY_SLOT_LANE_STATUSES.includes(lane.status)).length;
    if (active >= maxLanes) throw new FactoryConflictError(`Worker ${worker} is at its lane cap (${maxLanes}).`);
  }
  const at = ctx.now().toISOString();
  const id = ctx.uuid();
  const lane: FactoryLane = {
    id,
    title,
    prompt,
    group: optionalClip(input.group, "group", 100) ?? "default",
    repoDir,
    cwd,
    pipeline,
    status,
    ...(status === "running" ? { currentStageId: first.id } : {}),
    stageRuns: [],
    loopEvents: [],
    loopCounts: {},
    verdicts: [],
    stageVisits: {},
    stageTimeMs: {},
    transitions: [],
    ...(launch !== undefined ? { launch } : {}),
    ...(worker !== undefined ? { worker } : {}),
    ...(workerPool !== undefined ? { workerPool } : {}),
    ...(worktree !== undefined ? { worktree } : {}),
    createdAt: at,
    updatedAt: at,
  };
  state.lanes.push(lane);
  if (status === "queued") {
    return { value: lane, events: [{ type: "lane.created", at, laneId: id, lane: structuredClone(lane) }] };
  }
  const stageRun = beginStageRun(lane, first, at, ctx);
  return {
    value: lane,
    events: [
      { type: "lane.created", at, laneId: id, lane: structuredClone(lane) },
      { type: "stage.started", at, laneId: id, stageId: first.id, stageRunId: stageRun.id, attempt: 1, ...(worker !== undefined ? { worker } : {}) },
    ],
  };
}

/**
 * Start a queued lane on the worker a slot just freed: the worker cap is checked again inside the serialized
 * transition (a concurrent start could have taken the slot), the lane gets its worker, checkout and first stage run,
 * its queued launch record is cleared and it emits `stage.started`.
 */
export function startQueuedLane(state: FactoryState, input: StartQueuedLaneInput, ctx: FactoryContext): FactoryResult<FactoryLane> {
  const lane = findLane(state, input.laneId);
  if (lane.status !== "queued") throw new FactoryConflictError(`Lane is ${lane.status}; only a queued lane can start.`);
  const first = lane.pipeline.stages[0];
  if (!first) throw new FactoryValidationError("A pipeline needs at least one stage");
  const worker = clip(requiredText(input.worker, "worker"), 100);
  const workerPool = optionalClip(input.workerPool, "workerPool", 100);
  const cwd = requiredText(input.cwd, "cwd");
  const worktree = input.worktree ? laneWorktree(input.worktree) : undefined;
  const maxLanes = input.maxLanesPerWorker;
  if (maxLanes !== undefined) {
    const active = state.lanes.filter((lane) => lane.id !== input.laneId && lane.worker === worker && FACTORY_SLOT_LANE_STATUSES.includes(lane.status)).length;
    if (active >= maxLanes) throw new FactoryConflictError(`Worker ${worker} is at its lane cap (${maxLanes}).`);
  }
  const at = ctx.now().toISOString();
  lane.status = "running";
  lane.worker = worker;
  if (workerPool !== undefined) lane.workerPool = workerPool;
  lane.cwd = cwd;
  if (worktree !== undefined) lane.worktree = worktree;
  delete lane.launch;
  lane.currentStageId = first.id;
  lane.updatedAt = at;
  const stageRun = beginStageRun(lane, first, at, ctx);
  return {
    value: lane,
    events: [{
      type: "stage.started", at, laneId: lane.id, stageId: first.id, stageRunId: stageRun.id, attempt: stageRun.attempt, worker,
    }],
  };
}

/** Fail a lane still waiting in the queue, when the start it needed (its checkout or its worker) could not happen. The
 * lane leaves the queue with the reason recorded and emits `lane.failed`. */
export function failQueuedLane(state: FactoryState, input: FailQueuedLaneInput, ctx: FactoryContext): FactoryResult<FactoryLane> {
  const lane = findLane(state, input.laneId);
  if (lane.status !== "queued") throw new FactoryConflictError(`Lane is ${lane.status}; only a queued lane can fail before it starts.`);
  const at = ctx.now().toISOString();
  lane.status = "failed";
  lane.failure = clip(requiredText(input.failure, "failure"), FACTORY_SUMMARY_LIMIT);
  lane.updatedAt = at;
  delete lane.launch;
  capLanes(state, lane.id);
  return { value: lane, events: [{ type: "lane.failed", at, laneId: lane.id, failure: lane.failure }] };
}

function laneLaunch(value: FactoryLaneLaunch): FactoryLaneLaunch {
  const worker = typeof value.worker === "string" ? optionalClip(value.worker, "launch.worker", 100) : undefined;
  const baseRef = typeof value.baseRef === "string" ? optionalClip(value.baseRef, "launch.baseRef", FACTORY_ARTIFACT_TEXT_LIMIT) : undefined;
  const branchName = typeof value.branchName === "string" ? optionalClip(value.branchName, "launch.branchName", FACTORY_ARTIFACT_TEXT_LIMIT) : undefined;
  return {
    worktree: value.worktree === true,
    ...(worker !== undefined ? { worker } : {}),
    ...(baseRef !== undefined ? { baseRef } : {}),
    ...(branchName !== undefined ? { branchName } : {}),
  };
}

function laneWorktree(value: FactoryLaneWorktree): FactoryLaneWorktree {
  return {
    path: clip(requiredText(value.path, "worktree.path"), FACTORY_ARTIFACT_TEXT_LIMIT),
    branch: clip(requiredText(value.branch, "worktree.branch"), FACTORY_ARTIFACT_TEXT_LIMIT),
    repository: clip(requiredText(value.repository, "worktree.repository"), FACTORY_ARTIFACT_TEXT_LIMIT),
  };
}

/** The stage run a lane is currently executing, if any. */
function currentRun(lane: FactoryLane, stageId: string): FactoryStageRun | undefined {
  for (let index = lane.stageRuns.length - 1; index >= 0; index -= 1) {
    const run = lane.stageRuns[index]!;
    if (run.stageId === stageId && (run.status === "running" || run.status === "waiting_decision")) return run;
  }
  return undefined;
}

/** The attempt number the next run of a stage gets: one past the highest attempt it has already had. Counting from
 * the highest attempt rather than from the run count survives the per-lane run cap trimming old runs away. */
function nextAttempt(lane: FactoryLane, stageId: string): number {
  let previous = 0;
  for (const run of lane.stageRuns) if (run.stageId === stageId && run.attempt > previous) previous = run.attempt;
  return previous + 1;
}

/**
 * The loop back from `fromStage` to `target`: spends one of the stage's `maxRetries`, records a loop event, closes the
 * run being left and starts the target's next attempt. Returns `"exhausted"` without touching the lane when the
 * budget is spent, so the caller settles the pass it was refused for and escalates instead of looping.
 */
function applyLoop(
  lane: FactoryLane,
  fromStage: FactoryStage,
  target: FactoryStage,
  reason: string,
  failure: string | undefined,
  ctx: FactoryContext,
  events: FactoryEvent[],
): "looped" | "exhausted" {
  const key = `${fromStage.id}->${target.id}`;
  const max = fromStage.maxRetries ?? 0;
  const count = lane.loopCounts[key] ?? 0;
  if (count >= max) return "exhausted";
  const at = ctx.now().toISOString();
  lane.loopCounts[key] = count + 1;

  const leaving = currentRun(lane, fromStage.id);
  if (leaving) {
    endStageRun(lane, leaving, "failed", at);
    leaving.failure ??= clip(failure ?? reason, FACTORY_SUMMARY_LIMIT);
  }

  // The next attempt number comes from what this stage has already seen: `max + 1` survives the run cap trimming.
  recordTransition(lane, {
    from: fromStage.id,
    to: target.id,
    label: fromStage.id === target.id ? "retry" : "loop-back",
    detail: reason,
  }, at, ctx);
  const stageRun = beginStageRun(lane, target, at, ctx);
  const attempt = stageRun.attempt;

  const loopEvent: FactoryLoopEvent = {
    id: ctx.uuid(),
    laneId: lane.id,
    fromStageId: fromStage.id,
    toStageId: target.id,
    reason: clip(reason, FACTORY_LOOP_REASON_LIMIT),
    attempt,
    createdAt: at,
  };
  lane.loopEvents.push(loopEvent);
  trimLane(lane);

  lane.currentStageId = target.id;
  lane.status = "running";
  delete lane.waitingDecisionId;
  delete lane.failure;
  lane.updatedAt = at;

  events.push({
    type: "lane.looped",
    at,
    laneId: lane.id,
    fromStageId: fromStage.id,
    toStageId: target.id,
    attempt,
    reason: loopEvent.reason,
  });
  events.push({
    type: "stage.started",
    at,
    laneId: lane.id,
    stageId: target.id,
    stageRunId: stageRun.id,
    attempt,
    ...(stageRun.worker !== undefined ? { worker: stageRun.worker } : {}),
  });
  return "looped";
}

/** The outcome of finishing a failed stage: a loop back, an escalation when its budget is spent, or a failed lane. */
function finishFailed(
  state: FactoryState,
  lane: FactoryLane,
  stage: FactoryStage,
  failure: string,
  ctx: FactoryContext,
  events: FactoryEvent[],
): FactoryResult<FactoryLane> {
  if (stage.loopTo !== undefined) {
    const target = findStage(lane, stage.loopTo);
    if (applyLoop(lane, stage, target, failure, failure, ctx, events) === "looped") return { value: lane, events };
    runEscalate(state, {
      laneId: lane.id,
      reason: `Stage "${stage.id}" used all ${stage.maxRetries} loop(s) back to "${target.id}". ${failure}`,
      stageId: stage.id,
      ...(lane.worker !== undefined ? { worker: lane.worker } : {}),
    }, ctx, events);
    return { value: lane, events };
  }
  const at = ctx.now().toISOString();
  recordTransition(lane, { from: stage.id, to: "error", label: "fail", detail: failure }, at, ctx);
  lane.status = "failed";
  lane.failure = clip(failure, FACTORY_SUMMARY_LIMIT);
  lane.updatedAt = at;
  capLanes(state, lane.id);
  events.push({ type: "lane.failed", at, laneId: lane.id, failure: lane.failure });
  return { value: lane, events };
}

/**
 * Finish the current stage of a running lane. A passed stage advances to the next one, or completes the lane after
 * the last. A failed stage loops back when it declares `loopTo` and has budget left, escalates to the operator when
 * the budget is spent, and fails the lane when it declares no loop at all.
 *
 * Only a lane that is `running` can settle a stage, so a paused lane refuses a completion instead of being moved by
 * one: a pause holds the lane exactly where it was, and only `resumeLane` puts it back to work.
 */
export function completeStage(state: FactoryState, input: CompleteStageInput, ctx: FactoryContext): FactoryResult<FactoryLane> {
  const lane = findLane(state, input.laneId);
  if (lane.status !== "running") throw new FactoryConflictError(`Lane is ${lane.status}; only a running lane can finish a stage.`);
  const currentStageId = lane.currentStageId;
  if (currentStageId === undefined) throw new FactoryConflictError("Lane has no current stage.");
  if (input.stageId !== undefined && input.stageId !== currentStageId) {
    throw new FactoryConflictError(`Stage "${input.stageId}" is not the lane's current stage ("${currentStageId}").`);
  }
  if (input.outcome !== "passed" && input.outcome !== "failed") throw new FactoryValidationError("outcome must be passed or failed");
  // The advance gate reads the graph and the manifest's shape, never whether an artifact happens to be there.
  if (input.manifest !== undefined) {
    const gate = checkAdvanceGate(state, {
      laneId: input.laneId,
      ...(input.stageId !== undefined ? { stageId: input.stageId } : {}),
      manifest: input.manifest,
    });
    if (!gate.ok) throw new FactoryValidationError(gate.reason);
  }
  const stage = findStage(lane, currentStageId);
  const run = currentRun(lane, currentStageId);
  if (!run) throw new FactoryConflictError(`Stage "${currentStageId}" has no running attempt to finish.`);
  if (input.manifest !== undefined) run.manifest = validateNodeManifest(input.manifest);

  const summary = optionalClip(input.summary, "summary", FACTORY_SUMMARY_LIMIT);
  const failure = optionalClip(input.failure, "failure", FACTORY_SUMMARY_LIMIT);
  const worker = optionalClip(input.worker, "worker", 100);
  if (worker !== undefined) {
    run.worker ??= worker;
    lane.worker ??= worker;
  }
  const at = ctx.now().toISOString();
  const events: FactoryEvent[] = [];

  if (input.outcome === "failed") {
    endStageRun(lane, run, "failed", at);
    const clipped = clip(failure ?? `Stage "${currentStageId}" failed.`, FACTORY_SUMMARY_LIMIT);
    run.failure = clipped;
    if (summary !== undefined) run.summary = summary;
    lane.updatedAt = at;
    events.push({
      type: "stage.finished",
      at,
      laneId: lane.id,
      stageId: stage.id,
      stageRunId: run.id,
      outcome: "failed",
      ...(summary !== undefined ? { summary } : {}),
      failure: clipped,
    });
    return finishFailed(state, lane, stage, clipped, ctx, events);
  }

  endStageRun(lane, run, "passed", at);
  if (summary !== undefined) run.summary = summary;
  lane.updatedAt = at;
  events.push({
    type: "stage.finished",
    at,
    laneId: lane.id,
    stageId: stage.id,
    stageRunId: run.id,
    outcome: "passed",
    ...(summary !== undefined ? { summary } : {}),
  });

  const index = lane.pipeline.stages.findIndex((each) => each.id === stage.id);
  const next = lane.pipeline.stages[index + 1];
  if (next) {
    recordTransition(lane, { from: stage.id, to: next.id, label: "advance", ...(summary !== undefined ? { detail: summary } : {}) }, at, ctx);
    const nextRun = beginStageRun(lane, next, at, ctx);
    lane.currentStageId = next.id;
    lane.status = "running";
    lane.updatedAt = at;
    events.push({
      type: "stage.started",
      at,
      laneId: lane.id,
      stageId: next.id,
      stageRunId: nextRun.id,
      attempt: nextRun.attempt,
      ...(nextRun.worker !== undefined ? { worker: nextRun.worker } : {}),
    });
    return { value: lane, events };
  }

  recordTransition(lane, { from: stage.id, to: "done", label: "complete", ...(summary !== undefined ? { detail: summary } : {}) }, at, ctx);
  lane.status = "completed";
  lane.updatedAt = at;
  capLanes(state, lane.id);
  events.push({ type: "lane.completed", at, laneId: lane.id });
  return { value: lane, events };
}

/**
 * Loop the lane's current stage back to an earlier one without finishing it first. The target defaults to the
 * stage's declared `loopTo`, must not be a later stage, and must be the declared target when the stage declares one.
 * A target whose budget is spent escalates to the operator instead: the pass being left is settled as a failed
 * attempt, exactly as a looped one is, so its time counts toward its stage, and the lane moves to `waiting_decision`
 * with an open escalation decision and stops looping; the result is that decision's lane, and answering the card's
 * `retry` enters the stage again as its next attempt. Only a `running` lane can loop, so a paused one is refused
 * rather than moved.
 */
export function loopTo(state: FactoryState, input: LoopToInput, ctx: FactoryContext): FactoryResult<FactoryLane> {
  const lane = findLane(state, input.laneId);
  if (lane.status !== "running") throw new FactoryConflictError(`Lane is ${lane.status}; only a running lane can loop.`);
  const currentStageId = lane.currentStageId;
  if (currentStageId === undefined) throw new FactoryConflictError("Lane has no current stage.");
  const stage = findStage(lane, currentStageId);
  const targetId = input.targetStageId ?? stage.loopTo;
  if (targetId === undefined) throw new FactoryConflictError(`Stage "${stage.id}" declares no loop_to target.`);
  const target = findStage(lane, targetId);
  if (stage.loopTo !== undefined && targetId !== stage.loopTo) {
    throw new FactoryConflictError(`Stage "${stage.id}" loops only to "${stage.loopTo}", not "${targetId}".`);
  }
  const currentIndex = lane.pipeline.stages.findIndex((each) => each.id === stage.id);
  const targetIndex = lane.pipeline.stages.findIndex((each) => each.id === target.id);
  if (targetIndex > currentIndex) {
    throw new FactoryConflictError(`Stage "${stage.id}" cannot loop forward to "${target.id}".`);
  }
  const reason = optionalClip(input.reason, "reason", FACTORY_LOOP_REASON_LIMIT) ?? `Looped back to "${target.id}".`;
  const events: FactoryEvent[] = [];
  if (applyLoop(lane, stage, target, reason, reason, ctx, events) === "looped") return { value: lane, events };
  // A refused arc settles the pass it was refused for, so the time it took counts toward its stage and the card's
  // `retry` starts the stage's next attempt instead of re-arming a pass that is already over.
  const at = ctx.now().toISOString();
  const leaving = currentRun(lane, stage.id);
  if (leaving) {
    endStageRun(lane, leaving, "failed", at);
    leaving.failure ??= clip(reason, FACTORY_SUMMARY_LIMIT);
  }
  runEscalate(state, {
    laneId: lane.id,
    reason: `Stage "${stage.id}" used all ${stage.maxRetries} loop(s) back to "${target.id}". ${reason}`,
    stageId: stage.id,
    ...(lane.worker !== undefined ? { worker: lane.worker } : {}),
  }, ctx, events);
  return { value: lane, events };
}

/** The escalation options offered for every escalation: try the stage again, or close the lane. */
const ESCALATION_OPTIONS: readonly FactoryDecisionOption[] = [
  { id: "retry", label: "Retry the stage", recommended: true },
  { id: "abort", label: "Close the lane" },
];

/** Add a decision card to the state and make the lane wait on it. Internal: events are appended to `events`. */
function runRaiseDecision(
  state: FactoryState,
  input: RaiseDecisionInput,
  ctx: FactoryContext,
  events: FactoryEvent[],
): { decision: FactoryDecision; lane: FactoryLane } {
  const lane = findLane(state, input.laneId);
  if (lane.status === "closed") throw new FactoryConflictError("That lane is closed.");
  const stageId = input.stageId ?? lane.currentStageId;
  if (stageId === undefined) throw new FactoryValidationError("A decision needs a stage.");
  const stage = findStage(lane, stageId);
  const kind = input.kind ?? "approval";
  if (!FACTORY_DECISION_KINDS.includes(kind)) throw new FactoryValidationError(`Unknown decision kind: ${String(kind)}`);
  if (typeof input.impact !== "object" || input.impact === null) throw new FactoryValidationError("impact is required");
  const headline = clip(requiredText(input.impact.headline, "impact.headline"), FACTORY_DECISION_HEADLINE_LIMIT);
  const detail = clip(requiredText(input.impact.detail, "impact.detail"), FACTORY_DECISION_DETAIL_LIMIT);

  const whatChanged = requiredText(input.whatChanged, "whatChanged");
  const whyBlocked = requiredText(input.whyBlocked, "whyBlocked");
  const recommendation = requiredText(input.recommendation, "recommendation");
  if (input.preview !== undefined && (typeof input.preview !== "object" || input.preview === null || Array.isArray(input.preview))) {
    throw new FactoryValidationError("preview must be an object of preview fields");
  }
  const preview = input.preview === undefined ? {} : previewFieldsOf(input.preview as Record<string, unknown>, "preview");

  if (!Array.isArray(input.options) || input.options.length < FACTORY_DECISION_OPTION_MIN) {
    throw new FactoryValidationError("A decision needs at least one option.");
  }
  if (input.options.length > FACTORY_DECISION_OPTION_MAX) {
    throw new FactoryValidationError(`A decision carries at most ${FACTORY_DECISION_OPTION_MAX} options.`);
  }
  const optionIds = new Set<string>();
  const optionLabels = new Set<string>();
  const options: FactoryDecisionOption[] = input.options.map((option, index) => {
    const where = `options[${index}]`;
    if (typeof option !== "object" || option === null) throw new FactoryValidationError(`${where} must be an object`);
    const id = clip(requiredText(option.id, `${where}.id`), 100);
    if (optionIds.has(id)) throw new FactoryValidationError(`${where}.id "${id}" is used twice`);
    optionIds.add(id);
    const label = clip(requiredText(option.label, `${where}.label`), FACTORY_DECISION_HEADLINE_LIMIT);
    if (optionLabels.has(label)) throw new FactoryValidationError(`${where}.label "${label}" is used twice`);
    optionLabels.add(label);
    const entry: FactoryDecisionOption = {
      id,
      label,
      ...previewFieldsOf(option as unknown as Record<string, unknown>, where),
    };
    const description = optionalClip(option.description, `${where}.description`, FACTORY_DECISION_DETAIL_LIMIT);
    if (description !== undefined) entry.description = description;
    const consequence = optionalClip(option.consequence, `${where}.consequence`, FACTORY_DECISION_DETAIL_LIMIT);
    if (consequence !== undefined) entry.consequence = consequence;
    if (option.metrics !== undefined) entry.metrics = optionMetrics(option.metrics, `${where}.metrics`);
    const diffSize = optionalClip(option.diffSize, `${where}.diffSize`, FACTORY_DECISION_OPTION_DIFF_SIZE_LIMIT);
    if (diffSize !== undefined) entry.diffSize = diffSize;
    const openRisk = optionalClip(option.openRisk, `${where}.openRisk`, FACTORY_DECISION_OPTION_OPEN_RISK_LIMIT);
    if (openRisk !== undefined) entry.openRisk = openRisk;
    if (option.artifactIds !== undefined) {
      if (!Array.isArray(option.artifactIds)) throw new FactoryValidationError(`${where}.artifactIds must be a list`);
      if (option.artifactIds.length > FACTORY_DECISION_OPTION_ARTIFACT_LIMIT) {
        throw new FactoryValidationError(`${where}.artifactIds carries at most ${FACTORY_DECISION_OPTION_ARTIFACT_LIMIT} ids`);
      }
      entry.artifactIds = option.artifactIds.map((artifactId, at) =>
        clip(requiredText(artifactId, `${where}.artifactIds[${at}]`), FACTORY_DECISION_OPTION_ARTIFACT_ID_LIMIT));
    }
    if (option.action !== undefined) {
      if (!FACTORY_DECISION_OPTION_ACTIONS.includes(option.action)) {
        throw new FactoryValidationError(`${where}.action must be one of ${FACTORY_DECISION_OPTION_ACTIONS.join(", ")}`);
      }
      entry.action = option.action;
    }
    if (option.recommended !== undefined) {
      if (typeof option.recommended !== "boolean") throw new FactoryValidationError(`${where}.recommended must be a boolean`);
      entry.recommended = option.recommended;
    }
    return entry;
  });

  let questions: FactoryDecisionQuestion[];
  if (input.questions === undefined) {
    questions = [decisionQuestionFromOptions(options, headline)];
  } else {
    if (!Array.isArray(input.questions) || input.questions.length < FACTORY_DECISION_QUESTION_MIN) {
      throw new FactoryValidationError("A decision needs at least one question.");
    }
    if (input.questions.length > FACTORY_DECISION_QUESTION_MAX) {
      throw new FactoryValidationError(`A decision carries at most ${FACTORY_DECISION_QUESTION_MAX} questions.`);
    }
    questions = input.questions.map((question, index) => parseDecisionQuestion(question, `questions[${index}]`));
  }
  if (questions.length < FACTORY_DECISION_QUESTION_MIN || questions.length > FACTORY_DECISION_QUESTION_MAX) {
    throw new FactoryValidationError(`A decision carries ${FACTORY_DECISION_QUESTION_MIN} to ${FACTORY_DECISION_QUESTION_MAX} questions.`);
  }
  if (decisionOptionsNeedOneQuestion(options)) {
    if (questions.length !== 1) {
      throw new FactoryValidationError("A decision whose options carry an action or abort takes exactly one question.");
    }
    if (!actionCardQuestionMatches(options, questions[0]!)) {
      throw new FactoryValidationError("A decision whose options carry an action or abort takes one options question whose option labels match its options in order.");
    }
  }

  const at = ctx.now().toISOString();
  const loop = input.header?.loop !== undefined
    ? Math.max(1, Math.trunc(input.header.loop))
    : loopNumber(lane, stage);
  const decision: FactoryDecision = {
    id: ctx.uuid(),
    laneId: lane.id,
    stageId: stage.id,
    loop,
    kind,
    priority: priorityValue(input.priority, input.kind === "escalation" ? 10 : 5),
    header: {
      project: optionalClip(input.header?.project, "header.project", FACTORY_TITLE_LIMIT) ?? clip(basename(lane.repoDir), FACTORY_TITLE_LIMIT),
      lane: optionalClip(input.header?.lane, "header.lane", FACTORY_TITLE_LIMIT) ?? lane.title,
      stage: optionalClip(input.header?.stage, "header.stage", 100) ?? stage.id,
      loop,
    },
    impact: { headline, detail },
    whatChanged,
    whyBlocked,
    recommendation,
    ...preview,
    questions,
    options,
    status: "open",
    createdAt: at,
  };
  if (input.risk === "high" || input.risk === "medium" || input.risk === "low") decision.risk = input.risk;
  const typeLabel = optionalClip(input.type, "type", 100);
  if (typeLabel !== undefined) decision.type = typeLabel;
  const agent = optionalClip(input.agent, "agent", 120);
  if (agent !== undefined) decision.agent = agent;
  const model = optionalClip(input.model, "model", 160);
  if (model !== undefined) decision.model = model;
  const reasoning = optionalClip(input.reasoning, "reasoning", FACTORY_DECISION_DETAIL_LIMIT);
  if (reasoning !== undefined) decision.reasoning = reasoning;
  const bodyLabel = optionalClip(input.bodyLabel, "bodyLabel", 120);
  if (bodyLabel !== undefined) decision.bodyLabel = bodyLabel;
  if (typeof input.body === "string") decision.body = clip(input.body, FACTORY_DECISION_OPTION_PREVIEW_LIMIT);
  if (input.format === "text" || input.format === "code") decision.format = input.format;
  if (input.files !== undefined) {
    if (!Array.isArray(input.files)) throw new FactoryValidationError("files must be a list");
    decision.files = input.files.slice(0, 30).map((file, index) => {
      const where = `files[${index}]`;
      if (typeof file !== "object" || file === null || Array.isArray(file)) throw new FactoryValidationError(`${where} must be an object`);
      const record = file as Record<string, unknown>;
      const path = clip(requiredText(record["path"], `${where}.path`), FACTORY_ARTIFACT_TEXT_LIMIT);
      const added = record["added"];
      const removed = record["removed"];
      const start = record["start"];
      const diff = optionalClip(record["diff"], `${where}.diff`, FACTORY_ARTIFACT_CONTENT_LIMIT);
      return {
        path,
        ...(typeof added === "number" && Number.isFinite(added) ? { added: Math.trunc(added) } : {}),
        ...(typeof removed === "number" && Number.isFinite(removed) ? { removed: Math.trunc(removed) } : {}),
        ...(typeof start === "number" && Number.isFinite(start) ? { start: Math.max(1, Math.trunc(start)) } : {}),
        ...(diff !== undefined ? { diff } : {}),
      };
    });
  }
  if (input.freeText !== undefined) {
    if (typeof input.freeText !== "boolean") throw new FactoryValidationError("freeText must be a boolean");
    decision.freeText = input.freeText;
  } else {
    decision.freeText = true;
  }

  state.decisions.push(decision);
  capDecisions(state);

  if (lane.status === "running" || lane.status === "waiting_decision" || lane.status === "paused") {
    // A paused lane stays paused: it remembers the card it waits on, so an answer or a resume puts it back to work
    // exactly where it stopped, and a card raised while it is paused never silently resumes it.
    if (lane.status !== "paused") lane.status = "waiting_decision";
    lane.waitingDecisionId = decision.id;
    lane.updatedAt = at;
    const waiting = currentRun(lane, stage.id);
    if (waiting) {
      waiting.status = "waiting_decision";
      waiting.decisionId = decision.id;
    }
  }

  events.push({
    type: "decision.raised",
    at,
    laneId: lane.id,
    decisionId: decision.id,
    stageId: stage.id,
    kind: decision.kind,
    decision: structuredClone(decision),
  });
  return { decision, lane };
}

/**
 * Raise a decision card for a lane: an approval, a review, an escalation or a question. The lane moves to
 * `waiting_decision` and its current stage run waits on the card; answering it puts both back to work.
 */
export function raiseDecision(state: FactoryState, input: RaiseDecisionInput, ctx: FactoryContext): FactoryResult<FactoryDecision> {
  const events: FactoryEvent[] = [];
  const { decision } = runRaiseDecision(state, input, ctx, events);
  return { value: decision, events };
}

/** Escalate a lane to the operator: a `waiting_decision` lane with an open, high-priority escalation card. */
export function escalate(state: FactoryState, input: EscalateInput, ctx: FactoryContext): FactoryResult<FactoryDecision> {
  const events: FactoryEvent[] = [];
  const { decision } = runEscalate(state, input, ctx, events);
  return { value: decision, events };
}

/**
 * Close a lane's record: it stops, its waiting stage run ends and every open decision it was waiting on is dismissed,
 * the transition is recorded and the lane and follow-up caps are applied. Emits nothing; the caller decides whether
 * `lane.closed` is emitted. Returns false when the lane was already closed, leaving it untouched.
 */
function closeLaneRecord(state: FactoryState, lane: FactoryLane, at: string, ctx: FactoryContext): boolean {
  if (lane.status === "closed") return false;
  recordTransition(lane, { from: lane.currentStageId ?? "lane", to: "closed", label: "close" }, at, ctx);
  lane.status = "closed";
  lane.closedAt = at;
  lane.updatedAt = at;
  delete lane.waitingDecisionId;
  delete lane.currentStageStartedAt;
  // A closed lane is not paused: the pause it sat in ends with it.
  delete lane.pausedAt;
  for (const run of lane.stageRuns) {
    if (run.status === "waiting_decision") {
      endStageRun(lane, run, "failed", at);
      run.failure ??= "The lane was closed.";
    }
  }
  for (const decision of state.decisions) {
    if (decision.laneId === lane.id && decision.status === "open") decision.status = "dismissed";
  }
  capDecisions(state);
  capFollowups(state);
  // The lane just closed is never the one pruning drops, so the lane `closeLane` hands back is always in the document.
  capLanes(state, lane.id);
  return true;
}

/** Escalate with the standard options, appending `lane.escalated` before the decision's own event. */
function runEscalate(
  state: FactoryState,
  input: EscalateInput,
  ctx: FactoryContext,
  events: FactoryEvent[],
): { decision: FactoryDecision; lane: FactoryLane } {
  const lane = findLane(state, input.laneId);
  if (lane.status === "closed") throw new FactoryConflictError("That lane is closed.");
  const stageId = input.stageId ?? lane.currentStageId;
  if (stageId === undefined) throw new FactoryConflictError("Lane has no current stage to escalate.");
  const stage = findStage(lane, stageId);
  const reason = clip(requiredText(input.reason, "reason"), FACTORY_DECISION_DETAIL_LIMIT);
  const worker = optionalClip(input.worker, "worker", 100);
  if (worker !== undefined) lane.worker ??= worker;
  const raiseEvents: FactoryEvent[] = [];
  const { decision } = runRaiseDecision(state, {
    laneId: lane.id,
    stageId: stage.id,
    kind: "escalation",
    priority: input.priority ?? 10,
    impact: { headline: `Stage "${stage.id}" needs a decision`, detail: reason },
    whatChanged: `Stage "${stage.id}" stopped at its loop budget.`,
    whyBlocked: reason,
    recommendation: "Retry the stage or close the lane.",
    options: ESCALATION_OPTIONS.map((option) => ({ ...option })),
  }, ctx, raiseEvents);
  const at = ctx.now().toISOString();
  events.push({ type: "lane.escalated", at, laneId: lane.id, stageId: stage.id, decisionId: decision.id, reason });
  events.push(...raiseEvents);
  recordTransition(lane, { from: stage.id, to: "waiting", label: "escalate", detail: reason }, at, ctx);
  return { decision, lane };
}

/** What one answer says, so a resend of the same choice is recognised and a different one is refused. */
function decisionChoice(
  optionId: string | undefined,
  text: string | undefined,
  answers: readonly FactoryDecisionAnswerEntry[] | undefined,
): string {
  return JSON.stringify([optionId ?? "", text ?? "", answers ?? []]);
}

/**
 * Answer a decision. A resend of the same `requestId`, or the same choice again, returns the recorded answer with no
 * events and no write; a different answer to a card that already has one is a conflict. When the answered card is the
 * one its lane waits on, the lane goes back to `running` and its waiting stage run resumes. A paused lane stays
 * paused: its answer is folded in and its stage run re-armed, so the operator's resume is the only thing that puts it
 * back to work. The `abort` option of an escalation closes the lane instead, dismissing the cards it left open.
 */
export function answerDecision(
  state: FactoryState,
  input: AnswerDecisionInput,
  ctx: FactoryContext,
): FactoryResult<{ decision: FactoryDecision; lane: FactoryLane }> {
  const decision = state.decisions.find((each) => each.id === input.decisionId);
  if (!decision) throw new FactoryNotFoundError(`Unknown decision: ${input.decisionId}`);
  const lane = findLane(state, decision.laneId);
  if (decision.status === "dismissed") throw new FactoryConflictError("That decision was dismissed; raise it again to answer it.");

  let answers: FactoryDecisionAnswerEntry[] | undefined;
  if (input.answers !== undefined) {
    if (!Array.isArray(input.answers)) throw new FactoryValidationError("answers must be a list.");
    if (input.answers.length > FACTORY_DECISION_QUESTION_MAX) {
      throw new FactoryValidationError(`An answer carries at most ${FACTORY_DECISION_QUESTION_MAX} entries.`);
    }
    const entries: FactoryDecisionAnswerEntry[] = [];
    input.answers.forEach((raw, index) => {
      const where = `answers[${index}]`;
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new FactoryValidationError(`${where} must be an object`);
      const record = raw as Record<string, unknown>;
      const headerRaw = record["header"];
      const header = typeof headerRaw === "string" && headerRaw.trim() !== ""
        ? clip(headerRaw.trim(), FACTORY_DECISION_QUESTION_HEADER_LIMIT)
        : decision.questions[index]?.header;
      if (header === undefined) throw new FactoryValidationError(`${where}.header is required`);
      const selectedRaw = record["selected"];
      if (selectedRaw !== undefined && !Array.isArray(selectedRaw)) throw new FactoryValidationError(`${where}.selected must be a list`);
      const selected = (selectedRaw ?? []).map((label, at) =>
        clip(requiredText(label, `${where}.selected[${at}]`), FACTORY_DECISION_ANSWER_SELECTED_LIMIT));
      const custom = optionalClip(record["custom"], `${where}.custom`, FACTORY_DECISION_ANSWER_TEXT_LIMIT);
      if (selected.length > 0 || (custom !== undefined && custom.trim() !== "")) {
        entries.push({ header, selected, ...(custom !== undefined && custom.trim() !== "" ? { custom: custom.trim() } : {}) });
      }
    });
    if (entries.length > 0) answers = entries;
  }
  const resolvedOption = resolveDecisionOptionId(decision, {
    ...(input.optionId !== undefined ? { optionId: input.optionId } : {}),
    ...(answers !== undefined ? { answers } : {}),
  });
  const optionId = optionalClip(resolvedOption, "optionId", 100);
  const text = optionalClip(input.text, "text", FACTORY_DECISION_ANSWER_TEXT_LIMIT);
  const requestId = optionalClip(input.requestId, "requestId", 200);
  if (optionId !== undefined && !decision.options.some((option) => option.id === optionId)) {
    throw new FactoryValidationError(`Unknown option "${optionId}" for decision ${decision.id}.`);
  }
  if (optionId === undefined && (text === undefined || text.trim() === "") && answers === undefined) {
    throw new FactoryValidationError("An answer needs an option, structured answers or some text.");
  }

  const choice = decisionChoice(optionId, text, answers);
  if (decision.status === "answered") {
    const sameRequest = requestId !== undefined && decision.answer?.requestId === requestId;
    const sameChoice = decisionChoice(decision.answer?.optionId, decision.answer?.text, decision.answer?.answers) === choice;
    if (sameRequest || sameChoice) return { value: { decision, lane }, events: [] };
    throw new FactoryConflictError("That decision already has a different answer.");
  }

  const at = ctx.now().toISOString();
  decision.status = "answered";
  decision.answeredAt = at;
  decision.answer = {
    ...(answers !== undefined ? { answers } : {}),
    ...(optionId !== undefined ? { optionId } : {}),
    ...(text !== undefined ? { text } : {}),
    answeredAt: at,
    ...(requestId !== undefined ? { requestId } : {}),
  };
  lane.updatedAt = at;

  const events: FactoryEvent[] = [{
    type: "decision.answered",
    at,
    laneId: lane.id,
    decisionId: decision.id,
    ...(optionId !== undefined ? { optionId } : {}),
    ...(text !== undefined ? { text } : {}),
    ...(answers !== undefined ? { answers: structuredClone(answers) } : {}),
    decision: structuredClone(decision),
  }];

  if (decision.kind === "escalation" && optionId === "abort") {
    // The escalation's `abort` option means "stop this lane": the answer is folded in and the lane closes.
    recordTransition(lane, { from: "waiting", to: "error", label: "abort", detail: optionId }, at, ctx);
    if (closeLaneRecord(state, lane, at, ctx)) events.push({ type: "lane.closed", at, laneId: lane.id });
  } else {
    const waiting = currentRun(lane, decision.stageId);
    const detail = optionId ?? text ?? answers?.[0]?.selected[0] ?? answers?.[0]?.custom;
    if (lane.status === "waiting_decision" && lane.waitingDecisionId === decision.id) {
      recordTransition(lane, {
        from: "waiting",
        to: decision.stageId,
        label: "resume",
        ...(detail !== undefined ? { detail } : {}),
      }, at, ctx);
      delete lane.waitingDecisionId;
      lane.status = "running";
      if (waiting) {
        waiting.status = "running";
        delete waiting.decisionId;
      } else {
        // The lane's stage run was trimmed or already settled: start a fresh attempt at the same stage.
        beginStageRun(lane, findStage(lane, decision.stageId), at, ctx);
      }
      lane.currentStageId = decision.stageId;
    } else if (lane.status === "paused" && lane.waitingDecisionId === decision.id) {
      // The lane is paused: the answer is folded in and its stage run re-armed, but nothing is started and the lane
      // stays paused, so only the operator's resume puts it back to work.
      recordTransition(lane, {
        from: "waiting",
        to: decision.stageId,
        label: "resume",
        ...(detail !== undefined ? { detail } : {}),
      }, at, ctx);
      delete lane.waitingDecisionId;
      if (waiting) {
        waiting.status = "running";
        delete waiting.decisionId;
      }
      lane.currentStageId = decision.stageId;
    }
    capDecisions(state);
  }

  return { value: { decision, lane }, events };
}

/** Whether an option carries a GitHub step (`mark-ready` or `merge`) a superseded card must not let the
 * operator approve on a pull request that closed or changed. */
function isPullRequestActionOption(option: FactoryDecisionOption): boolean {
  return option.action !== undefined && FACTORY_DECISION_OPTION_ACTIONS.includes(option.action);
}

/**
 * Withdraw the open cards on a lane whose option names a GitHub step (`mark-ready` or `merge`): a pull request
 * that closed or changed (a red check, new review/comment or conflict) makes those approvals stale, while stall,
 * budget, close-guard and every other card stays open. Matched cards become `dismissed` and each emits
 * `decision.dismissed` (a lane that stays open has no other event saying the card went away). When the lane was
 * waiting on one of them its `waitingDecisionId` is cleared; a `waiting_decision` lane and its stage run return to
 * `running` (a missing run starts the stage's next attempt), and a paused lane stays paused with its waiting run
 * restored exactly as `answerDecision` does. No matching card changes nothing and emits nothing.
 */
export function supersedePullRequestCards(
  state: FactoryState,
  input: SupersedePullRequestCardsInput,
  ctx: FactoryContext,
): FactoryResult<SupersededPullRequestCards> {
  const lane = findLane(state, input.laneId);
  const matched = state.decisions.filter((decision) =>
    decision.laneId === lane.id
    && decision.status === "open"
    && decision.options.some(isPullRequestActionOption));
  if (matched.length === 0) return { value: { lane, dismissed: [] }, events: [] };
  const at = ctx.now().toISOString();
  const reason = optionalClip(input.reason, "reason", FACTORY_TRANSITION_DETAIL_LIMIT);
  const events: FactoryEvent[] = [];
  for (const decision of matched) {
    decision.status = "dismissed";
    events.push({
      type: "decision.dismissed",
      at,
      laneId: lane.id,
      decisionId: decision.id,
      ...(reason !== undefined ? { reason } : {}),
    });
  }
  const waitingId = lane.waitingDecisionId;
  const waited = waitingId === undefined ? undefined : matched.find((decision) => decision.id === waitingId);
  if (waited !== undefined) {
    delete lane.waitingDecisionId;
    const waiting = currentRun(lane, waited.stageId);
    if (waiting !== undefined) {
      waiting.status = "running";
      delete waiting.decisionId;
    }
    lane.currentStageId = waited.stageId;
    if (lane.status === "waiting_decision") {
      recordTransition(lane, {
        from: "waiting",
        to: waited.stageId,
        label: "resume",
        ...(reason !== undefined ? { detail: reason } : {}),
      }, at, ctx);
      lane.status = "running";
      if (waiting === undefined) beginStageRun(lane, findStage(lane, waited.stageId), at, ctx);
    } else if (lane.status === "paused") {
      recordTransition(lane, {
        from: "waiting",
        to: waited.stageId,
        label: "resume",
        ...(reason !== undefined ? { detail: reason } : {}),
      }, at, ctx);
      // A paused lane keeps its pause; resume puts it back to work and starts an attempt if one was not restored.
    } else if (lane.status === "running" && waiting === undefined) {
      beginStageRun(lane, findStage(lane, waited.stageId), at, ctx);
    }
  }
  lane.updatedAt = at;
  capDecisions(state);
  return { value: { lane, dismissed: matched }, events };
}

/** Record an artifact a stage produced. Content and text are clipped; newest artifacts are kept, 100 per lane, 500
 * in the whole document. */
export function recordArtifact(state: FactoryState, input: RecordArtifactInput, ctx: FactoryContext): FactoryResult<FactoryArtifact> {
  const lane = findLane(state, input.laneId);
  if (!FACTORY_ARTIFACT_KINDS.includes(input.kind)) {
    throw new FactoryValidationError(`Unknown artifact kind: ${String(input.kind)}`);
  }
  const stageId = input.stageId ?? lane.currentStageId;
  if (stageId !== undefined) findStage(lane, stageId);
  const label = clip(requiredText(input.label, "label"), FACTORY_ARTIFACT_TEXT_LIMIT);
  const path = optionalClip(input.path, "path", FACTORY_ARTIFACT_TEXT_LIMIT);
  const href = optionalClip(input.href, "href", FACTORY_ARTIFACT_TEXT_LIMIT);
  const content = optionalClip(input.content, "content", FACTORY_ARTIFACT_CONTENT_LIMIT);
  const at = ctx.now().toISOString();
  const artifact: FactoryArtifact = {
    id: ctx.uuid(),
    laneId: lane.id,
    ...(stageId !== undefined ? { stageId } : {}),
    kind: input.kind,
    label,
    ...(path !== undefined ? { path } : {}),
    ...(href !== undefined ? { href } : {}),
    ...(content !== undefined ? { content } : {}),
    createdAt: at,
  };
  state.artifacts.push(artifact);
  capArtifacts(state);
  return {
    value: artifact,
    events: [{
      type: "artifact.recorded",
      at,
      laneId: lane.id,
      artifactId: artifact.id,
      ...(stageId !== undefined ? { stageId } : {}),
      kind: artifact.kind,
    }],
  };
}

/** Close a lane: it stops, and every open decision it was waiting on is dismissed. Closing a closed lane is a no-op
 * that returns the lane as it is and emits nothing. Only the newest terminal lanes stay in the document. */
export function closeLane(state: FactoryState, input: CloseLaneInput, ctx: FactoryContext): FactoryResult<FactoryLane> {
  const lane = findLane(state, input.laneId);
  if (lane.status === "closed") return { value: lane, events: [] };
  const at = ctx.now().toISOString();
  closeLaneRecord(state, lane, at, ctx);
  return { value: lane, events: [{ type: "lane.closed", at, laneId: lane.id }] };
}

/** Attach or replace the worktree checkout a lane runs in. Emits no event of its own: the lane row carries it. */
export function updateLaneWorktree(state: FactoryState, input: UpdateLaneWorktreeInput, ctx: FactoryContext): FactoryResult<FactoryLane> {
  const lane = findLane(state, input.laneId);
  if (lane.status === "closed") throw new FactoryConflictError("That lane is closed.");
  lane.worktree = laneWorktree(input.worktree);
  lane.updatedAt = ctx.now().toISOString();
  return { value: lane, events: [] };
}

/**
 * Replace the pipeline a lane carries, validated exactly as a new lane's pipeline is. A lane keeps its own copy of
 * the pipeline it started on, so the start-time migration can upgrade a lane still in hand without touching another
 * lane or the operator's own pipeline files. Setting the pipeline the lane already carries moves nothing and bumps no
 * timestamp, so a repeated migration writes nothing. Emits no event of its own: the lane row carries the pipeline.
 */
export function updateLanePipeline(state: FactoryState, input: UpdateLanePipelineInput, ctx: FactoryContext): FactoryResult<FactoryLane> {
  const lane = findLane(state, input.laneId);
  if (lane.status === "closed") throw new FactoryConflictError("That lane is closed.");
  const pipeline = validatePipeline(input.pipeline);
  if (isDeepStrictEqual(lane.pipeline, pipeline)) return { value: lane, events: [] };
  lane.pipeline = pipeline;
  lane.updatedAt = ctx.now().toISOString();
  return { value: lane, events: [] };
}

/**
 * Record which Pi Durable conversation leads a lane, or clear it when no session is named. `leaderSessionId` is what
 * the validated tools compare a caller against, so a blank or oversized id is refused rather than clipped: a clipped
 * id would name another conversation. Setting the session a lane already has, or clearing one that has none, emits
 * nothing and writes nothing.
 */
export function setLeaderSession(state: FactoryState, input: SetLeaderSessionInput, ctx: FactoryContext): FactoryResult<FactoryLane> {
  const lane = findLane(state, input.laneId);
  if (lane.status === "closed") throw new FactoryConflictError("That lane is closed.");
  const sessionId = input.sessionId === undefined
    ? undefined
    : assignedText(input.sessionId, "sessionId", FACTORY_LEADER_SESSION_ID_LIMIT);
  if (sessionId === lane.leaderSessionId) return { value: lane, events: [] };
  const at = ctx.now().toISOString();
  if (sessionId === undefined) delete lane.leaderSessionId;
  else lane.leaderSessionId = sessionId;
  lane.updatedAt = at;
  return {
    value: lane,
    events: [{ type: "lane.leader_assigned", at, laneId: lane.id, ...(sessionId !== undefined ? { sessionId } : {}) }],
  };
}

/** The statuses a pause may come from: a lane that is at work or waiting on the operator, never a finished one. */
const PAUSABLE_LANE_STATUSES: readonly FactoryLaneStatus[] = ["running", "waiting_decision"];

/**
 * Pause a lane: a running or waiting lane stops being driven and remembers when it was paused. Its stage run, its
 * waiting card and its checkout stay exactly as they were, so a resume puts the lane back where it stopped, and
 * nothing else moves it while it is paused. Pausing a lane that is queued, blocked, already paused or finished
 * conflicts, and nothing is recorded in the lane's stage transitions: the pause is not an edge of the pipeline.
 */
export function pauseLane(state: FactoryState, input: PauseLaneInput, ctx: FactoryContext): FactoryResult<FactoryLane> {
  const lane = findLane(state, input.laneId);
  if (!PAUSABLE_LANE_STATUSES.includes(lane.status)) {
    throw new FactoryConflictError(`Lane is ${lane.status}; only a running or waiting lane can be paused.`);
  }
  const at = ctx.now().toISOString();
  lane.status = "paused";
  lane.pausedAt = at;
  lane.updatedAt = at;
  return { value: lane, events: [{ type: "lane.paused", at, laneId: lane.id }] };
}

/**
 * Resume a paused lane: back to `waiting_decision` while it still holds a card it waits on, and back to `running`
 * otherwise. A lane that goes back to work with no live attempt at its current stage — its pass was settled and the
 * card answered while it was paused — starts that stage's next attempt, so a running lane always has an attempt in
 * hand. A lane that is not paused conflicts, so a resume can never restart a lane that is already at work or
 * finished; the caller that resumes re-enters the leader from the ledger.
 */
export function resumeLane(state: FactoryState, input: ResumeLaneInput, ctx: FactoryContext): FactoryResult<FactoryLane> {
  const lane = findLane(state, input.laneId);
  if (lane.status !== "paused") throw new FactoryConflictError(`Lane is ${lane.status}; only a paused lane can be resumed.`);
  const at = ctx.now().toISOString();
  delete lane.pausedAt;
  const status: "running" | "waiting_decision" = lane.waitingDecisionId !== undefined ? "waiting_decision" : "running";
  lane.status = status;
  if (status === "running") {
    const stageId = lane.currentStageId;
    const stage = stageId === undefined ? undefined : lane.pipeline.stages.find((each) => each.id === stageId);
    if (stageId !== undefined && stage !== undefined && !currentRun(lane, stageId)) beginStageRun(lane, stage, at, ctx);
  }
  lane.updatedAt = at;
  return { value: lane, events: [{ type: "lane.resumed", at, laneId: lane.id, status }] };
}

/**
 * The order the operator's queue shows decisions in: every open card first by priority (highest first) and then
 * oldest first, followed by the answered and dismissed ones, newest first.
 */
export function sortDecisionQueue(decisions: readonly FactoryDecision[]): FactoryDecision[] {
  const open = decisions.filter((decision) => decision.status === "open");
  const settled = decisions.filter((decision) => decision.status !== "open");
  open.sort((left, right) =>
    right.priority - left.priority
    || left.createdAt.localeCompare(right.createdAt)
    || left.id.localeCompare(right.id));
  settled.sort((left, right) => {
    const leftAt = left.answeredAt ?? left.createdAt;
    const rightAt = right.answeredAt ?? right.createdAt;
    return rightAt.localeCompare(leftAt) || left.id.localeCompare(right.id);
  });
  return [...open, ...settled];
}

/**
 * Record the Leader's verdict on one node's report: advance it, loop it back, or escalate it. The verdict lives only
 * in the lane ledger — the node's own `state.yaml` never carries it — so a later reader can always tell what the node
 * said from what the Leader decided about it.
 */
export function recordVerdict(state: FactoryState, input: RecordVerdictInput, ctx: FactoryContext): FactoryResult<FactoryVerdict> {
  const lane = findLane(state, input.laneId);
  if (lane.status === "closed") throw new FactoryConflictError("That lane is closed.");
  const stageId = input.stageId ?? lane.currentStageId;
  if (stageId === undefined) throw new FactoryValidationError("A verdict needs a stage.");
  findStage(lane, stageId);
  if (!FACTORY_VERDICT_DECISIONS.includes(input.decision)) {
    throw new FactoryValidationError(`Unknown verdict: ${String(input.decision)}`);
  }
  const reason = clip(requiredText(input.reason, "reason"), FACTORY_LOOP_REASON_LIMIT);
  const at = ctx.now().toISOString();
  const verdict: FactoryVerdict = { id: ctx.uuid(), stageId, decision: input.decision, reason, at };
  lane.verdicts.push(verdict);
  if (lane.verdicts.length > FACTORY_LANE_VERDICT_LIMIT) {
    lane.verdicts = lane.verdicts.slice(-FACTORY_LANE_VERDICT_LIMIT);
  }
  lane.updatedAt = at;
  return {
    value: verdict,
    events: [{ type: "verdict.recorded", at, laneId: lane.id, stageId, verdictId: verdict.id, decision: verdict.decision, reason }],
  };
}

/**
 * May this lane take this node's report? The gate reads graph legality only — the lane is there and at work (running,
 * paused or waiting on a card, so a worker finishing while either holds is still recorded), the stage is the one in
 * hand and belongs to the lane's pipeline — plus the manifest's own shape when one is given. It never looks for an artifact: a node that
 * proves its work with a command log alone advances, and the Leader judges the evidence itself.
 */
export function checkAdvanceGate(state: FactoryState, input: AdvanceGateInput): AdvanceGateResult {
  const lane = state.lanes.find((each) => each.id === input.laneId);
  if (!lane) return { ok: false, reason: `Unknown lane: ${input.laneId}` };
  if (lane.status !== "running" && lane.status !== "paused" && lane.status !== "waiting_decision") {
    return { ok: false, reason: `Lane is ${lane.status}; only a running, paused or waiting lane can advance.` };
  }
  const current = lane.currentStageId;
  if (current === undefined) return { ok: false, reason: "Lane has no current stage." };
  if (input.stageId !== undefined && input.stageId !== current) {
    return { ok: false, reason: `Stage "${input.stageId}" is not the lane's current stage ("${current}").` };
  }
  if (!lane.pipeline.stages.some((each) => each.id === current)) {
    return { ok: false, reason: `Pipeline "${lane.pipeline.name}" has no stage "${current}".` };
  }
  if (input.manifest !== undefined) {
    try {
      validateNodeManifest(input.manifest);
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : "The node manifest is not valid." };
    }
  }
  return { ok: true };
}

/** One follow-up's file list: bounded in count and length, each path non-empty. */
function followupFiles(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new FactoryValidationError("files must be a list of paths");
  if (value.length > FACTORY_FOLLOWUP_FILES_LIMIT) {
    throw new FactoryValidationError(`A follow-up names at most ${FACTORY_FOLLOWUP_FILES_LIMIT} files.`);
  }
  return value.map((file, index) =>
    clip(requiredText(file, `files[${index}]`), FACTORY_FOLLOWUP_FILE_LIMIT));
}

/**
 * Record work a node saw that belongs to a later lane, filed in its lane's group. A resend of the same title on the
 * same lane returns the open follow-up it already made, with no event, so a retried report cannot duplicate it.
 */
export function recordFollowup(state: FactoryState, input: RecordFollowupInput, ctx: FactoryContext): FactoryResult<FactoryFollowup> {
  const lane = findLane(state, input.laneId);
  if (lane.status === "closed") throw new FactoryConflictError("That lane is closed.");
  const title = clip(requiredText(input.title, "title"), FACTORY_FOLLOWUP_TITLE_LIMIT);
  const problem = clip(requiredText(input.problem, "problem"), FACTORY_FOLLOWUP_PROBLEM_LIMIT);
  const fix = optionalClip(input.fix, "fix", FACTORY_FOLLOWUP_PROBLEM_LIMIT);
  const severity = clip(optionalClip(input.severity, "severity", FACTORY_FOLLOWUP_SEVERITY_LIMIT) ?? "nit", FACTORY_FOLLOWUP_SEVERITY_LIMIT);
  const files = followupFiles(input.files);
  const existing = state.followups.find((each) => each.laneId === lane.id && each.title === title && each.status === "open");
  if (existing) return { value: existing, events: [] };
  const at = ctx.now().toISOString();
  const followup: FactoryFollowup = {
    id: ctx.uuid(),
    laneId: lane.id,
    group: lane.group,
    title,
    problem,
    ...(fix !== undefined && fix.trim() !== "" ? { fix: fix.trim() } : {}),
    severity,
    files,
    promoted: false,
    status: "open",
    createdAt: at,
  };
  state.followups.push(followup);
  capFollowups(state);
  return {
    value: followup,
    events: [{ type: "followup.recorded", at, laneId: lane.id, followupId: followup.id, title: followup.title }],
  };
}

/**
 * Settle a follow-up by promoting it into whatever it became: a suggested task, a pull-request note or a new lane. A
 * resend of the same promotion — the same `requestId`, or no `promotedTo` naming a different place — returns the
 * follow-up unchanged with no event; a dismissed follow-up conflicts, and one already promoted elsewhere conflicts.
 * The resend is recognised by its `requestId` even when it names a different place, because a caller that lost the
 * answer may have re-derived `promotedTo` before retrying.
 */
export function promoteFollowup(state: FactoryState, input: PromoteFollowupInput, ctx: FactoryContext): FactoryResult<FactoryFollowup> {
  const followup = state.followups.find((each) => each.id === input.followupId);
  if (!followup) throw new FactoryNotFoundError(`Unknown follow-up: ${input.followupId}`);
  if (followup.status === "dismissed") throw new FactoryConflictError("That follow-up was dismissed; record it again to promote it.");
  const promotedTo = optionalClip(input.promotedTo, "promotedTo", FACTORY_FOLLOWUP_TITLE_LIMIT);
  const requestId = optionalClip(input.requestId, "requestId", 100);
  if (followup.status === "promoted") {
    const sameRequest = requestId !== undefined && followup.promoteRequestId === requestId;
    if (sameRequest) return { value: followup, events: [] };
    if (promotedTo === undefined || followup.promotedTo === undefined || promotedTo === followup.promotedTo) {
      return { value: followup, events: [] };
    }
    throw new FactoryConflictError("That follow-up was already promoted somewhere else.");
  }
  const at = ctx.now().toISOString();
  followup.promoted = true;
  followup.status = "promoted";
  followup.promotedAt = at;
  if (promotedTo !== undefined) followup.promotedTo = promotedTo;
  if (requestId !== undefined) followup.promoteRequestId = requestId;
  capFollowups(state);
  return {
    value: followup,
    events: [{
      type: "followup.promoted",
      at,
      laneId: followup.laneId,
      followupId: followup.id,
      ...(promotedTo !== undefined ? { promotedTo } : {}),
    }],
  };
}

/**
 * Drop a follow-up the operator does not want. Dismissing a dismissed follow-up changes nothing; one already promoted
 * conflicts, because it now belongs to whatever it became. The dismissal carries no event of the published kinds: it
 * persists, and the follow-up's own status says why it is gone.
 */
export function dismissFollowup(state: FactoryState, input: DismissFollowupInput): FactoryResult<FactoryFollowup> {
  const followup = state.followups.find((each) => each.id === input.followupId);
  if (!followup) throw new FactoryNotFoundError(`Unknown follow-up: ${input.followupId}`);
  if (followup.promoted || followup.status === "promoted") throw new FactoryConflictError("That follow-up was already promoted.");
  if (followup.status === "dismissed") return { value: followup, events: [] };
  followup.status = "dismissed";
  followup.promoted = false;
  capFollowups(state);
  return { value: followup, events: [] };
}

/** The order follow-ups are drawn in: every open one first, newest first, then the settled ones the same way. */
export function sortFollowups(followups: readonly FactoryFollowup[]): FactoryFollowup[] {
  const newestFirst = (left: FactoryFollowup, right: FactoryFollowup): number =>
    right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id);
  return [
    ...followups.filter((followup) => followup.status === "open").sort(newestFirst),
    ...followups.filter((followup) => followup.status !== "open").sort(newestFirst),
  ];
}

/**
 * Hand a follow-up to a lane: records which lane should do the work, and nothing else about the lane it is handed to.
 * Assigning never changes the follow-up's `status` — an assignment says where the work should run, while only
 * promoting or dismissing settles the follow-up — so a follow-up assigned while open is still open and still drawn as
 * open. An unknown follow-up or an unknown or closed lane is refused; assigning the lane the follow-up already has
 * changes nothing and emits nothing.
 */
export function assignFollowup(state: FactoryState, input: AssignFollowupInput, ctx: FactoryContext): FactoryResult<FactoryFollowup> {
  const followup = state.followups.find((each) => each.id === input.followupId);
  if (!followup) throw new FactoryNotFoundError(`Unknown follow-up: ${input.followupId}`);
  const lane = findLane(state, input.laneId);
  if (lane.status === "closed") throw new FactoryConflictError("That lane is closed.");
  if (followup.assignedTo === lane.id) return { value: followup, events: [] };
  const at = ctx.now().toISOString();
  followup.assignedTo = lane.id;
  followup.assignedAt = at;
  return {
    value: followup,
    events: [{ type: "followup.assigned", at, laneId: followup.laneId, followupId: followup.id, assignedTo: lane.id }],
  };
}

/**
 * One-line preview of a draft's spec for the Control Room's state snapshot: collapses every whitespace run to a single
 * space, trims, and clips past `FACTORY_DRAFT_PREVIEW_LIMIT` with a trailing ellipsis so a polled snapshot never
 * carries a full 16 KB spec.
 */
export function draftPreview(spec: string): string {
  const collapsed = spec.replace(/\s+/gu, " ").trim();
  if (collapsed.length <= FACTORY_DRAFT_PREVIEW_LIMIT) return collapsed;
  return `${collapsed.slice(0, FACTORY_DRAFT_PREVIEW_LIMIT).trimEnd()}…`;
}

/**
 * Record a pending draft of a lane's spec: what `factory_dispatch` or a session's Send to Factory button wrote,
 * waiting for the operator's confirmation. A draft is never a lane: nothing here creates, moves or counts one.
 */
export function createDraft(state: FactoryState, input: CreateDraftInput, ctx: FactoryContext): FactoryResult<FactoryDraft> {
  const title = clip(requiredText(input.title, "title"), FACTORY_DRAFT_TITLE_LIMIT);
  const spec = clip(requiredText(input.spec, "spec"), FACTORY_DRAFT_SPEC_LIMIT);
  const group = optionalName(input.group, "group", FACTORY_DRAFT_FIELD_LIMIT) ?? "default";
  const pipeline = optionalName(input.pipeline, "pipeline", FACTORY_DRAFT_FIELD_LIMIT);
  const pool = optionalName(input.pool, "pool", FACTORY_DRAFT_FIELD_LIMIT);
  const sourceSessionId = optionalName(input.sourceSessionId, "sourceSessionId", FACTORY_DRAFT_SOURCE_SESSION_LIMIT);
  const at = ctx.now().toISOString();
  const draft: FactoryDraft = {
    id: ctx.uuid(),
    title,
    spec,
    group,
    ...(pipeline !== undefined ? { pipeline } : {}),
    ...(pool !== undefined ? { pool } : {}),
    status: "pending",
    ...(sourceSessionId !== undefined ? { sourceSessionId } : {}),
    createdAt: at,
    updatedAt: at,
  };
  state.drafts.push(draft);
  capDrafts(state);
  return { value: draft, events: [{ type: "draft.created", at, draftId: draft.id, title: draft.title, group: draft.group }] };
}

/**
 * Claim a draft the operator confirmed: it becomes `claimed` and stays in the document as the record of what launched.
 * A draft already claimed is returned unchanged with no event; a dismissed one conflicts, because the operator
 * dropped it and it has to be recorded again.
 */
export function claimDraft(state: FactoryState, input: ClaimDraftInput, ctx: FactoryContext): FactoryResult<FactoryDraft> {
  const draft = findDraft(state, input.draftId);
  if (draft.status === "dismissed") throw new FactoryConflictError("That draft was dismissed; record it again to claim it.");
  if (draft.status === "claimed") return { value: draft, events: [] };
  const at = ctx.now().toISOString();
  draft.status = "claimed";
  draft.claimedAt = at;
  draft.updatedAt = at;
  capDrafts(state);
  return { value: draft, events: [{ type: "draft.claimed", at, draftId: draft.id }] };
}

/**
 * Drop a draft the operator does not want. Dismissing a dismissed draft changes nothing and emits nothing; one already
 * claimed conflicts, because it became a lane.
 */
export function dismissDraft(state: FactoryState, input: DismissDraftInput, ctx: FactoryContext): FactoryResult<FactoryDraft> {
  const draft = findDraft(state, input.draftId);
  if (draft.status === "claimed") throw new FactoryConflictError("That draft was already claimed.");
  if (draft.status === "dismissed") return { value: draft, events: [] };
  const at = ctx.now().toISOString();
  draft.status = "dismissed";
  draft.dismissedAt = at;
  draft.updatedAt = at;
  capDrafts(state);
  return { value: draft, events: [{ type: "draft.dismissed", at, draftId: draft.id }] };
}
