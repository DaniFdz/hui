/**
 * The Software Factory's lane state machine: pure functions that mutate a draft state document and return the
 * events one transition produced.
 *
 * A lane walks its pipeline's stages. A stage passes, fails, or loops back to an earlier stage within its own retry
 * budget; when the budget is spent the lane stops and asks the operator instead of looping forever. Every decision
 * the operator must make is a card in the same state document, and answering the card a lane waits on puts the lane
 * back to work. An option of a card may name the GitHub action answering it runs (`mark-ready` or `merge` on the
 * lane's pull request): the option only records the operator's go-ahead, and the engine performs the write. Nothing
 * here touches disk or the clock: `now` and `uuid` arrive in the context, so a transition is
 * deterministic and `store.ts` owns persistence, ordering and subscribers. Strings are clipped to their caps rather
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
 * whether it is still open.
 */
import { basename } from "node:path";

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
/** A decision's evidence summary and label caps. */
export const FACTORY_EVIDENCE_SUMMARY_LIMIT = 500;
/** How much evidence one decision may carry, and how many options. */
export const FACTORY_DECISION_EVIDENCE_LIMIT = 12;
export const FACTORY_DECISION_OPTION_MIN = 1;
export const FACTORY_DECISION_OPTION_MAX = 8;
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
  /** Total tokens recorded for this attempt, when known. */
  tokens?: number;
  /** Total USD spent on this attempt, when known. */
  costUsd?: number;
  contextUsed?: number;
  contextWindow?: number;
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

export type FactoryDecisionEvidenceKind = "diff" | "screenshot" | "arena-option" | "preview";

/** One piece of evidence behind a decision: a diff, a screenshot, an arena option or a preview link. */
export type FactoryDecisionEvidence = {
  kind: FactoryDecisionEvidenceKind;
  label: string;
  summary?: string;
  href?: string;
  path?: string;
  optionId?: string;
  recommended?: boolean;
};

/**
 * The GitHub action an option performs when the operator answers the card with it: the gateway marks the lane's draft
 * pull request ready for review (`mark-ready`) or marks it ready and then merges it (`merge`), so the operator's one
 * click in the Decision Inbox is the whole GitHub step. Both are writes to GitHub and run only from this answer — the
 * lane itself never marks a pull request ready or merges it. The pull request is the lane's own `pr` artifact.
 */
export type FactoryDecisionOptionAction = "mark-ready" | "merge";
export const FACTORY_DECISION_OPTION_ACTIONS: readonly FactoryDecisionOptionAction[] = ["mark-ready", "merge"];

/** One answer the operator may give a decision. */
export type FactoryDecisionOption = {
  id: string;
  label: string;
  description?: string;
  consequence?: string;
  recommended?: boolean;
  /** The GitHub action answering this option runs, when the answer is the operator's go-ahead for one. */
  action?: FactoryDecisionOptionAction;
  /** A tier 2 option's own rendered proof: a self-contained HTML fragment the card may draw beside it. */
  previewHtml?: string;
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

/** What answering a decision says. A resend of the same `requestId` or the same choice is idempotent. */
export type FactoryDecisionAnswer = {
  optionId?: string;
  text?: string;
  answeredAt: string;
  requestId?: string;
};

export type FactoryDecisionRisk = "high" | "medium" | "low";
export type FactoryReviewFlag = { text: string; note: string; source?: string };
export type FactoryReviewSegment = string | FactoryReviewFlag;
export type FactoryReviewField = { label: string; value: string | FactoryReviewSegment[] };
export type FactoryReviewFileFlag = { line: number; text?: string; note: string; source?: string };
export type FactoryReviewFile = {
  path: string;
  added?: number;
  removed?: number;
  diff?: string;
  start?: number;
  flags?: FactoryReviewFileFlag[];
};
export type FactoryReviewStep = {
  title: string;
  tool?: string;
  detail?: string;
  flag?: FactoryReviewFlag;
};

/** A card waiting for the operator: an approval, a review, an escalation or a question. */
export type FactoryDecision = {
  id: string;
  laneId: string;
  stageId: string;
  loop: number;
  kind: FactoryDecisionKind;
  priority: number;
  risk?: FactoryDecisionRisk;
  confidence?: number;
  type?: string;
  agent?: string;
  model?: string;
  reasoning?: string;
  fields?: FactoryReviewField[];
  bodyLabel?: string;
  body?: string | FactoryReviewSegment[];
  format?: "text" | "code";
  files?: FactoryReviewFile[];
  steps?: FactoryReviewStep[];
  sources?: string[];
  header: FactoryDecisionHeader;
  impact: { headline: string; detail: string };
  evidence: FactoryDecisionEvidence[];
  recommendation?: string;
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

/** The statuses that still hold work in hand: a lane in one of them occupies its worker and the lane cap never prunes
 * it. `paused` is one of them — a paused lane keeps its worker, its checkout and its stage run. */
export const FACTORY_ACTIVE_LANE_STATUSES: readonly FactoryLaneStatus[] =
  ["queued", "running", "waiting_decision", "blocked", "paused"];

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
  worker?: string;
  workerPool?: string;
  worktree?: FactoryLaneWorktree;
  costUsd?: number;
  leaderCostUsd?: number;
  subagentCostUsd?: number;
  totalTokens?: number;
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
  | { type: "decision.answered"; at: string; laneId: string; decisionId: string; optionId?: string; text?: string; decision: FactoryDecision }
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
  worker?: string;
  workerPool?: string;
  worktree?: FactoryLaneWorktree;
  /** The most active lanes the named worker may hold, checked inside the transition so a race cannot pass it. */
  maxLanesPerWorker?: number;
};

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
  confidence?: number;
  type?: string;
  agent?: string;
  model?: string;
  reasoning?: string;
  fields?: FactoryReviewField[];
  bodyLabel?: string;
  body?: string | FactoryReviewSegment[];
  format?: "text" | "code";
  files?: FactoryReviewFile[];
  steps?: FactoryReviewStep[];
  sources?: string[];
  header?: Partial<FactoryDecisionHeader>;
  impact: { headline: string; detail: string };
  evidence?: FactoryDecisionEvidence[];
  recommendation?: string;
  options: FactoryDecisionOption[];
  freeText?: boolean;
};

export type AnswerDecisionInput = {
  decisionId: string;
  optionId?: string;
  text?: string;
  requestId?: string;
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

/** Update the resolved agent role, route, model or token count recorded on one stage attempt. */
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
 * Create a lane and start its pipeline's first stage. The lane is `running` with attempt 1 of stage one already in
 * hand, and emits `lane.created` then `stage.started`.
 */
export function createLane(state: FactoryState, input: CreateLaneInput, ctx: FactoryContext): FactoryResult<FactoryLane> {
  const title = clip(requiredText(input.title, "title"), FACTORY_TITLE_LIMIT);
  const prompt = clip(requiredText(input.prompt, "prompt"), FACTORY_PROMPT_LIMIT);
  const repoDir = requiredText(input.repoDir, "repoDir");
  const cwd = requiredText(input.cwd, "cwd");
  const pipeline = validatePipeline(input.pipeline);
  const first = pipeline.stages[0];
  if (!first) throw new FactoryValidationError("A pipeline needs at least one stage");
  const worker = optionalClip(input.worker, "worker", 100);
  const workerPool = optionalClip(input.workerPool, "workerPool", 100);
  const worktree = input.worktree ? laneWorktree(input.worktree) : undefined;
  // The lane cap is checked here, inside the serialized transition: the route's own pre-check reads state that a
  // concurrent lane creation could already have changed. A refused lane consumes no id and no clock tick.
  const maxLanes = input.maxLanesPerWorker;
  if (worker !== undefined && maxLanes !== undefined) {
    const active = state.lanes.filter((lane) => lane.worker === worker && FACTORY_ACTIVE_LANE_STATUSES.includes(lane.status)).length;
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
    status: "running",
    currentStageId: first.id,
    stageRuns: [],
    loopEvents: [],
    loopCounts: {},
    verdicts: [],
    stageVisits: {},
    stageTimeMs: {},
    transitions: [],
    ...(worker !== undefined ? { worker } : {}),
    ...(workerPool !== undefined ? { workerPool } : {}),
    ...(worktree !== undefined ? { worktree } : {}),
    createdAt: at,
    updatedAt: at,
  };
  state.lanes.push(lane);
  const stageRun = beginStageRun(lane, first, at, ctx);
  return {
    value: lane,
    events: [
      { type: "lane.created", at, laneId: id, lane: structuredClone(lane) },
      { type: "stage.started", at, laneId: id, stageId: first.id, stageRunId: stageRun.id, attempt: 1, ...(worker !== undefined ? { worker } : {}) },
    ],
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

  const evidence: FactoryDecisionEvidence[] = [];
  if (input.evidence !== undefined) {
    if (!Array.isArray(input.evidence)) throw new FactoryValidationError("evidence must be a list");
    if (input.evidence.length > FACTORY_DECISION_EVIDENCE_LIMIT) {
      throw new FactoryValidationError(`A decision carries at most ${FACTORY_DECISION_EVIDENCE_LIMIT} evidence items.`);
    }
    input.evidence.forEach((item, index) => {
      const where = `evidence[${index}]`;
      if (typeof item !== "object" || item === null) throw new FactoryValidationError(`${where} must be an object`);
      if (!["diff", "screenshot", "arena-option", "preview"].includes(item.kind)) {
        throw new FactoryValidationError(`${where}.kind is not an evidence kind`);
      }
      const entry: FactoryDecisionEvidence = {
        kind: item.kind,
        label: clip(requiredText(item.label, `${where}.label`), FACTORY_ARTIFACT_TEXT_LIMIT),
      };
      const summary = optionalClip(item.summary, `${where}.summary`, FACTORY_EVIDENCE_SUMMARY_LIMIT);
      if (summary !== undefined) entry.summary = summary;
      const href = optionalClip(item.href, `${where}.href`, FACTORY_ARTIFACT_TEXT_LIMIT);
      if (href !== undefined) entry.href = href;
      const path = optionalClip(item.path, `${where}.path`, FACTORY_ARTIFACT_TEXT_LIMIT);
      if (path !== undefined) entry.path = path;
      const optionId = optionalClip(item.optionId, `${where}.optionId`, 100);
      if (optionId !== undefined) entry.optionId = optionId;
      if (item.recommended !== undefined) {
        if (typeof item.recommended !== "boolean") throw new FactoryValidationError(`${where}.recommended must be a boolean`);
        entry.recommended = item.recommended;
      }
      evidence.push(entry);
    });
  }

  if (!Array.isArray(input.options) || input.options.length < FACTORY_DECISION_OPTION_MIN) {
    throw new FactoryValidationError("A decision needs at least one option.");
  }
  if (input.options.length > FACTORY_DECISION_OPTION_MAX) {
    throw new FactoryValidationError(`A decision carries at most ${FACTORY_DECISION_OPTION_MAX} options.`);
  }
  const optionIds = new Set<string>();
  const options: FactoryDecisionOption[] = input.options.map((option, index) => {
    const where = `options[${index}]`;
    if (typeof option !== "object" || option === null) throw new FactoryValidationError(`${where} must be an object`);
    const id = clip(requiredText(option.id, `${where}.id`), 100);
    if (optionIds.has(id)) throw new FactoryValidationError(`${where}.id "${id}" is used twice`);
    optionIds.add(id);
    const entry: FactoryDecisionOption = { id, label: clip(requiredText(option.label, `${where}.label`), FACTORY_DECISION_HEADLINE_LIMIT) };
    const description = optionalClip(option.description, `${where}.description`, FACTORY_DECISION_DETAIL_LIMIT);
    if (description !== undefined) entry.description = description;
    const consequence = optionalClip(option.consequence, `${where}.consequence`, FACTORY_DECISION_DETAIL_LIMIT);
    if (consequence !== undefined) entry.consequence = consequence;
    // A tier 2 option may carry its own visual proof: a rendered preview, the numbers that tell the options apart, the
    // size of the diff, the risk that stays open and the artifacts behind it.
    const previewHtml = optionalClip(option.previewHtml, `${where}.previewHtml`, FACTORY_DECISION_OPTION_PREVIEW_LIMIT);
    if (previewHtml !== undefined) entry.previewHtml = previewHtml;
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
    evidence,
    options,
    status: "open",
    createdAt: at,
  };
  const recommendation = optionalClip(input.recommendation, "recommendation", FACTORY_DECISION_DETAIL_LIMIT);
  if (recommendation !== undefined) decision.recommendation = recommendation;
  if (input.risk === "high" || input.risk === "medium" || input.risk === "low") decision.risk = input.risk;
  if (typeof input.confidence === "number" && Number.isFinite(input.confidence)) {
    decision.confidence = Math.max(0, Math.min(1, input.confidence));
  }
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
  if (typeof input.body === "string") {
    decision.body = clip(input.body, FACTORY_DECISION_OPTION_PREVIEW_LIMIT);
  } else if (Array.isArray(input.body)) {
    decision.body = input.body.slice(0, 64);
  }
  if (input.format === "text" || input.format === "code") decision.format = input.format;
  if (Array.isArray(input.fields)) decision.fields = input.fields.slice(0, 24);
  if (Array.isArray(input.files)) decision.files = input.files.slice(0, 30);
  if (Array.isArray(input.steps)) decision.steps = input.steps.slice(0, 30);
  if (Array.isArray(input.sources)) decision.sources = input.sources.filter((s): s is string => typeof s === "string").slice(0, 16);
  if (input.freeText !== undefined) {
    if (typeof input.freeText !== "boolean") throw new FactoryValidationError("freeText must be a boolean");
    decision.freeText = input.freeText;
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
    options: ESCALATION_OPTIONS.map((option) => ({ ...option })),
  }, ctx, raiseEvents);
  const at = ctx.now().toISOString();
  events.push({ type: "lane.escalated", at, laneId: lane.id, stageId: stage.id, decisionId: decision.id, reason });
  events.push(...raiseEvents);
  recordTransition(lane, { from: stage.id, to: "waiting", label: "escalate", detail: reason }, at, ctx);
  return { decision, lane };
}

/** What one answer says, so a resend of the same choice is recognised and a different one is refused. */
function decisionChoice(optionId: string | undefined, text: string | undefined): string {
  return JSON.stringify([optionId ?? "", text ?? ""]);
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

  const optionId = optionalClip(input.optionId, "optionId", 100);
  const text = optionalClip(input.text, "text", FACTORY_ARTIFACT_CONTENT_LIMIT);
  const requestId = optionalClip(input.requestId, "requestId", 200);
  if (optionId !== undefined && !decision.options.some((option) => option.id === optionId)) {
    throw new FactoryValidationError(`Unknown option "${optionId}" for decision ${decision.id}.`);
  }
  if (optionId === undefined && (text === undefined || text.trim() === "")) {
    throw new FactoryValidationError("An answer needs an option or some text.");
  }

  const choice = decisionChoice(optionId, text);
  if (decision.status === "answered") {
    const sameRequest = requestId !== undefined && decision.answer?.requestId === requestId;
    const sameChoice = decisionChoice(decision.answer?.optionId, decision.answer?.text) === choice;
    if (sameRequest || sameChoice) return { value: { decision, lane }, events: [] };
    throw new FactoryConflictError("That decision already has a different answer.");
  }

  const at = ctx.now().toISOString();
  decision.status = "answered";
  decision.answeredAt = at;
  decision.answer = {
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
    decision: structuredClone(decision),
  }];

  if (decision.kind === "escalation" && optionId === "abort") {
    // The escalation's `abort` option means "stop this lane": the answer is folded in and the lane closes.
    recordTransition(lane, { from: "waiting", to: "error", label: "abort", detail: optionId }, at, ctx);
    if (closeLaneRecord(state, lane, at, ctx)) events.push({ type: "lane.closed", at, laneId: lane.id });
  } else {
    const waiting = currentRun(lane, decision.stageId);
    const detail = optionId ?? text;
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
 * May this lane take this node's report? The gate reads graph legality only — the lane is there and running, the stage
 * is the one in hand and belongs to the lane's pipeline — plus the manifest's own shape when one is given. It never
 * looks for an artifact: a node that proves its work with a command log alone advances, and the Leader judges the
 * evidence itself.
 */
export function checkAdvanceGate(state: FactoryState, input: AdvanceGateInput): AdvanceGateResult {
  const lane = state.lanes.find((each) => each.id === input.laneId);
  if (!lane) return { ok: false, reason: `Unknown lane: ${input.laneId}` };
  if (lane.status !== "running") return { ok: false, reason: `Lane is ${lane.status}; only a running lane can advance.` };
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
