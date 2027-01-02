/** Published payloads of the Software Factory: the pipelines a lane runs, the worker pools that pick the machine a
 * lane runs on, the lanes and their decisions, the node manifests and Leader verdicts a lane records, the follow-ups
 * its nodes leave, the outcome aggregate over the retained ledger, and the worktree guards around closing one. The store that keeps them is `server/factory/`; the
 * routes are `server/routes/factory.ts`. The browser reads the state without a lane's prompt or stage runs, so a
 * long-running factory's snapshot stays small. */
import { Type, type Static } from "typebox";

/** One stage of a pipeline, in the shape the factory works with. Defaults are already applied. */
export const FactoryStage = Type.Object({
  id: Type.String(),
  skill: Type.String(),
  /** The model route name the stage is pinned to, when it is pinned to one. */
  route: Type.Optional(Type.String()),
  /** Model route names the stage may choose between (an arena or a fallback list). */
  routes: Type.Optional(Type.Array(Type.String())),
  /** The `provider/id` model the stage is pinned to instead of a route (`model:` in the pipeline YAML). */
  model: Type.Optional(Type.String()),
  /** The earlier or same stage a failure loops back to. */
  loopTo: Type.Optional(Type.String()),
  /** How many loops this stage may spend. */
  maxRetries: Type.Number(),
  /** How many units of work the stage may run at once. */
  fanout: Type.Optional(Type.Number()),
  arena: Type.Optional(Type.Boolean()),
  silent: Type.Optional(Type.Boolean()),
  /** The artifact kinds the stage is expected to record. */
  artifacts: Type.Optional(Type.Array(Type.String())),
  /** The paths the Leader hands the node as its brief. */
  reads: Type.Optional(Type.Array(Type.String())),
}, { $id: "FactoryStage" });
export type FactoryStage = Static<typeof FactoryStage>;

/** One whole pipeline: an ordered, non-empty list of stages plus how lanes running it are set up. */
export const FactoryPipeline = Type.Object({
  name: Type.String(),
  description: Type.Optional(Type.String()),
  /** The worker pool lanes use unless a lane names its own. */
  workerPool: Type.Optional(Type.String()),
  /** Whether a lane checks out its own git worktree. */
  worktree: Type.Boolean(),
  stages: Type.Array(FactoryStage),
}, { $id: "FactoryPipeline" });
export type FactoryPipeline = Static<typeof FactoryPipeline>;

/** One pipeline together with the layer that supplied it: the built-in default, a user file or a repository file. */
export const FactoryPipelineInfo = Type.Object({
  name: Type.String(),
  description: Type.Optional(Type.String()),
  workerPool: Type.Optional(Type.String()),
  worktree: Type.Boolean(),
  stages: Type.Array(FactoryStage),
  source: Type.Union([Type.Literal("builtin"), Type.Literal("user"), Type.Literal("repo")]),
}, { $id: "FactoryPipelineInfo" });
export type FactoryPipelineInfo = Static<typeof FactoryPipelineInfo>;

export const FactoryPipelineListResponse = Type.Object({
  pipelines: Type.Array(FactoryPipelineInfo),
}, { $id: "FactoryPipelineListResponse" });
export type FactoryPipelineListResponse = Static<typeof FactoryPipelineListResponse>;

/** One named pool of workers and the strategy that picks among them. */
export const FactoryWorkerPool = Type.Object({
  name: Type.String(),
  /** Worker ids in the order that breaks every tie. */
  workers: Type.Array(Type.String()),
  /** `least-loaded`, `split-evenly`, `round-robin`, `pinned`, `prefer:<worker>`, or free text for the utility model. */
  strategy: Type.String(),
  /** How many active lanes one worker may hold. */
  maxLanesPerWorker: Type.Optional(Type.Number()),
  /** Another pool to try when this one has no eligible worker. */
  fallback: Type.Optional(Type.String()),
}, { $id: "FactoryWorkerPool" });
export type FactoryWorkerPool = Static<typeof FactoryWorkerPool>;

export const FactoryWorkerPoolListResponse = Type.Object({
  pools: Type.Array(FactoryWorkerPool),
}, { $id: "FactoryWorkerPoolListResponse" });
export type FactoryWorkerPoolListResponse = Static<typeof FactoryWorkerPoolListResponse>;

export const FactoryWorkerPoolsUpdateRequest = Type.Object({
  pools: Type.Array(FactoryWorkerPool),
}, { $id: "FactoryWorkerPoolsUpdateRequest" });
export type FactoryWorkerPoolsUpdateRequest = Static<typeof FactoryWorkerPoolsUpdateRequest>;

export const FactorySelectWorkerRequest = Type.Object({
  pool: Type.Optional(Type.String()),
  pipeline: Type.Optional(Type.String()),
  group: Type.Optional(Type.String()),
  cwd: Type.Optional(Type.String()),
}, { $id: "FactorySelectWorkerRequest" });
export type FactorySelectWorkerRequest = Static<typeof FactorySelectWorkerRequest>;

/** The worker a lane was given, and why. */
export const FactoryWorkerSelection = Type.Object({
  pool: Type.String(),
  worker: Type.Object({ id: Type.String(), name: Type.Optional(Type.String()) }),
  strategy: Type.String(),
  reason: Type.String(),
  /** Eligible worker ids in pool order, so a caller can show what was considered. */
  candidates: Type.Array(Type.String()),
  /** Whether the pool named as fallback answered instead of the requested one. */
  fallbackUsed: Type.Boolean(),
}, { $id: "FactoryWorkerSelection" });
export type FactoryWorkerSelection = Static<typeof FactoryWorkerSelection>;

export const FactoryLaneStatus = Type.Union([
  Type.Literal("queued"), Type.Literal("running"), Type.Literal("waiting_decision"), Type.Literal("blocked"),
  Type.Literal("paused"), Type.Literal("completed"), Type.Literal("failed"), Type.Literal("closed"),
], { $id: "FactoryLaneStatus" });
export type FactoryLaneStatus = Static<typeof FactoryLaneStatus>;

/** One command a node ran, its exit code and where its log is kept. */
export const FactoryNodeManifestCheck = Type.Object({
  cmd: Type.String(),
  exit: Type.Number(),
  ref: Type.Optional(Type.String()),
}, { $id: "FactoryNodeManifestCheck" });
export type FactoryNodeManifestCheck = Static<typeof FactoryNodeManifestCheck>;

/** One thing a node found: `blocking` stops the advance, `nit` is the Leader's to promote or note. */
export const FactoryNodeManifestFinding = Type.Object({
  severity: Type.Union([Type.Literal("blocking"), Type.Literal("nit")]),
  title: Type.String(),
  files: Type.Array(Type.String()),
}, { $id: "FactoryNodeManifestFinding" });
export type FactoryNodeManifestFinding = Static<typeof FactoryNodeManifestFinding>;

/** One rung of a node's escalation ladder. */
export const FactoryNodeManifestEscalation = Type.Object({
  tier: Type.Number(),
  reason: Type.String(),
  proposed_resolution: Type.String(),
}, { $id: "FactoryNodeManifestEscalation" });
export type FactoryNodeManifestEscalation = Static<typeof FactoryNodeManifestEscalation>;

/** Work a node saw that belongs to a later lane. */
export const FactoryNodeManifestFollowup = Type.Object({
  title: Type.String(),
  problem: Type.String(),
  fix: Type.Optional(Type.String()),
  severity: Type.String(),
  files: Type.Array(Type.String()),
}, { $id: "FactoryNodeManifestFollowup" });
export type FactoryNodeManifestFollowup = Static<typeof FactoryNodeManifestFollowup>;

/** A node's own `state.yaml`, as it wrote it: what it did, what it ran, what it found and what it wants escalated. */
export const FactoryNodeManifest = Type.Object({
  node: Type.String(),
  attempt: Type.Number(),
  status: Type.Union([Type.Literal("ok"), Type.Literal("failed"), Type.Literal("blocked")]),
  summary: Type.String(),
  artifacts: Type.Array(Type.String()),
  checks: Type.Array(FactoryNodeManifestCheck),
  findings: Type.Array(FactoryNodeManifestFinding),
  blocked_by: Type.Optional(Type.String()),
  escalations: Type.Array(FactoryNodeManifestEscalation),
  followups: Type.Array(FactoryNodeManifestFollowup),
  memory_notes: Type.Array(Type.String()),
}, { $id: "FactoryNodeManifest" });
export type FactoryNodeManifest = Static<typeof FactoryNodeManifest>;

/** One part of a stage attempt's context window breakdown, as that attempt's own runtime estimated it: the system
 * prompt, tool definitions, tool outputs, the conversation, the summaries compaction left or a chat's memory view,
 * each id the runtime's own and `label` HUI's name for that kind. */
export const FactoryContextPart = Type.Object({
  id: Type.String(),
  label: Type.String(),
  tokens: Type.Number(),
}, { $id: "FactoryContextPart" });
export type FactoryContextPart = Static<typeof FactoryContextPart>;

/** One attempt at one stage of a lane. */
export const FactoryStageRun = Type.Object({
  id: Type.String(),
  laneId: Type.String(),
  stageId: Type.String(),
  skill: Type.String(),
  attempt: Type.Number(),
  status: Type.Union([
    Type.Literal("pending"), Type.Literal("running"), Type.Literal("waiting_decision"), Type.Literal("passed"),
    Type.Literal("failed"),
  ]),
  /** The resolved agent role label that ran this attempt (e.g. Worker, Reviewer, Verifier). */
  role: Type.Optional(Type.String()),
  /** The resolved subagent route name that ran this attempt. */
  route: Type.Optional(Type.String()),
  /** The model name configured for that route, when known. */
  model: Type.Optional(Type.String()),
  /** Total processed tokens recorded for this attempt, when known: fresh input, output, cache reads and cache writes
   * summed the way Usage counts a session's history. */
  tokens: Type.Optional(Type.Number()),
  /** Fresh input tokens this attempt processed, when known. */
  inputTokens: Type.Optional(Type.Number()),
  /** Output tokens this attempt processed, when known. */
  outputTokens: Type.Optional(Type.Number()),
  /** Cache-read (re-read prompt) tokens this attempt processed, when known. */
  cacheReadTokens: Type.Optional(Type.Number()),
  /** Cache-write (prompt caching) tokens this attempt processed, when known. */
  cacheWriteTokens: Type.Optional(Type.Number()),
  /** Total USD cost spent on this attempt (including its subagents), when known. */
  costUsd: Type.Optional(Type.Number()),
  /** The tokens this attempt's own session held of its model's window, as its runtime measured them; absent when that
   * session reported no context. Never the attempt's cumulative token spend, which is `tokens`. */
  contextUsed: Type.Optional(Type.Number()),
  /** The context window of the model this attempt ran on, when its session reported one. */
  contextWindow: Type.Optional(Type.Number()),
  /** How the runtime estimated that context splits across the content it holds; absent when it reported no split. */
  contextParts: Type.Optional(Type.Array(FactoryContextPart)),
  worker: Type.Optional(Type.String()),
  startedAt: Type.Optional(Type.String()),
  endedAt: Type.Optional(Type.String()),
  /** How long the attempt ran, from its start to the end that settled it. */
  durationMs: Type.Optional(Type.Number()),
  /** The decision this run is waiting on, while it is `waiting_decision`. */
  decisionId: Type.Optional(Type.String()),
  summary: Type.Optional(Type.String()),
  failure: Type.Optional(Type.String()),
  /** The node's own `state.yaml`; the Leader's verdict on it is in the lane's ledger. */
  manifest: Type.Optional(FactoryNodeManifest),
}, { $id: "FactoryStageRun" });
export type FactoryStageRun = Static<typeof FactoryStageRun>;

/** The Leader's verdict on one node's report, recorded in the lane's ledger rather than in the node's file. */
export const FactoryVerdict = Type.Object({
  id: Type.String(),
  stageId: Type.String(),
  decision: Type.Union([Type.Literal("advance"), Type.Literal("loop_back"), Type.Literal("escalate")]),
  reason: Type.String(),
  at: Type.String(),
}, { $id: "FactoryVerdict" });
export type FactoryVerdict = Static<typeof FactoryVerdict>;

/** One kind of edge a lane took, aggregated: the same from/to/label counts up instead of adding a row. */
export const FactoryTransition = Type.Object({
  id: Type.String(),
  from: Type.String(),
  to: Type.String(),
  label: Type.String(),
  count: Type.Number(),
  lastDetail: Type.Optional(Type.String()),
  lastAt: Type.Optional(Type.String()),
}, { $id: "FactoryTransition" });
export type FactoryTransition = Static<typeof FactoryTransition>;

/** One loop back from a stage to an earlier one, recorded so a lane's history explains its retry budget. */
export const FactoryLoopEvent = Type.Object({
  id: Type.String(),
  laneId: Type.String(),
  fromStageId: Type.String(),
  toStageId: Type.String(),
  reason: Type.String(),
  attempt: Type.Number(),
  createdAt: Type.String(),
}, { $id: "FactoryLoopEvent" });
export type FactoryLoopEvent = Static<typeof FactoryLoopEvent>;

/** The worktree checkout a lane runs its stages in. */
export const FactoryWorktreeRef = Type.Object({
  path: Type.String(),
  branch: Type.String(),
  repository: Type.String(),
}, { $id: "FactoryWorktreeRef" });
export type FactoryWorktreeRef = Static<typeof FactoryWorktreeRef>;

/** What a queued lane's launch request asked for while it waits for a worker slot; absent once the lane starts. */
export const FactoryLaneLaunch = Type.Object({
  /** The worker the request pinned; absent lets the pool pick one when the lane starts. */
  worker: Type.Optional(Type.String()),
  /** Whether the lane gets its own worktree, cut when it starts. */
  worktree: Type.Boolean(),
  baseRef: Type.Optional(Type.String()),
  branchName: Type.Optional(Type.String()),
}, { $id: "FactoryLaneLaunch" });
export type FactoryLaneLaunch = Static<typeof FactoryLaneLaunch>;

/** Everything a lane has done so far: what it was asked, the pipeline it runs, its stage runs, its worktree and its
 * failure. The state snapshot carries lanes without it. */
export const FactoryLane = Type.Object({
  id: Type.String(),
  title: Type.String(),
  prompt: Type.String(),
  group: Type.String(),
  repoDir: Type.String(),
  cwd: Type.String(),
  pipeline: FactoryPipeline,
  status: FactoryLaneStatus,
  /** Whether any session of the lane — its leader or a non-archived descendant — is starting, running or waiting.
   * Always answered by the routes, optional so a stored fixture stays valid. */
  working: Type.Optional(Type.Boolean()),
  /** What the lane waits on while it is not working and a running watcher holds it (`pull request #12`, or the
   * watcher's own purpose): absent while a session works and when no watcher runs. */
  waitingOn: Type.Optional(Type.String()),
  /** Newest activity across the lane's sessions and its own ledger stamps (ISO), when any stamp exists. */
  lastActivityAt: Type.Optional(Type.String()),
  currentStageId: Type.Optional(Type.String()),
  stageRuns: Type.Array(FactoryStageRun),
  loopEvents: Type.Array(FactoryLoopEvent),
  loopCounts: Type.Record(Type.String(), Type.Number()),
  /** The Leader's verdicts, newest last. */
  verdicts: Type.Array(FactoryVerdict),
  /** How many times each stage was attempted, retries and loop-backs included. */
  stageVisits: Type.Record(Type.String(), Type.Number()),
  /** The time each stage's settled attempts took, added up. */
  stageTimeMs: Type.Record(Type.String(), Type.Number()),
  /** Every edge the lane took, aggregated by from/to/label. */
  transitions: Type.Array(FactoryTransition),
  currentStageStartedAt: Type.Optional(Type.String()),
  waitingDecisionId: Type.Optional(Type.String()),
  /** The leader conversation that leads this lane: the caller the validated tools compare against. */
  leaderSessionId: Type.Optional(Type.String()),
  /** When the operator paused the lane, while its status is `paused`. */
  pausedAt: Type.Optional(Type.String()),
  /** What the launch request asked for while the lane is `queued`; cleared once it starts. */
  launch: Type.Optional(FactoryLaneLaunch),
  worker: Type.Optional(Type.String()),
  workerPool: Type.Optional(Type.String()),
  worktree: Type.Optional(FactoryWorktreeRef),
  /** Total USD spent across this lane (leader + all workers and subagents), when known. */
  costUsd: Type.Optional(Type.Number()),
  leaderCostUsd: Type.Optional(Type.Number()),
  subagentCostUsd: Type.Optional(Type.Number()),
  /** Total processed tokens across the lane's leader and every descendant session, when known. */
  totalTokens: Type.Optional(Type.Number()),
  /** The lane's processed tokens split by how they were processed: fresh input, output, cache reads and cache writes. */
  totalInputTokens: Type.Optional(Type.Number()),
  totalOutputTokens: Type.Optional(Type.Number()),
  totalCacheReadTokens: Type.Optional(Type.Number()),
  totalCacheWriteTokens: Type.Optional(Type.Number()),
  createdAt: Type.String(),
  updatedAt: Type.String(),
  closedAt: Type.Optional(Type.String()),
  failure: Type.Optional(Type.String()),
}, { $id: "FactoryLane" });
export type FactoryLane = Static<typeof FactoryLane>;

/** One bounded timeline block on the Control Room's Agent Lanes track: who worked on this task, and when. */
export const FactoryLaneTimelineBlock = Type.Object({
  id: Type.String(),
  stageId: Type.String(),
  role: Type.String(),
  route: Type.Optional(Type.String()),
  model: Type.Optional(Type.String()),
  attempt: Type.Number(),
  status: Type.Union([
    Type.Literal("pending"), Type.Literal("running"), Type.Literal("waiting_decision"), Type.Literal("passed"),
    Type.Literal("failed"),
  ]),
  startedAt: Type.Optional(Type.String()),
  endedAt: Type.Optional(Type.String()),
  durationMs: Type.Optional(Type.Number()),
  summary: Type.Optional(Type.String()),
  decisionId: Type.Optional(Type.String()),
}, { $id: "FactoryLaneTimelineBlock" });
export type FactoryLaneTimelineBlock = Static<typeof FactoryLaneTimelineBlock>;

/** A lane as the state snapshot draws it: what a list shows, without the prompt, full manifests or pipeline stages. */
export const FactoryLaneSummary = Type.Object({
  id: Type.String(),
  title: Type.String(),
  group: Type.String(),
  repoDir: Type.String(),
  cwd: Type.String(),
  pipelineName: Type.String(),
  status: FactoryLaneStatus,
  /** Whether any session of the lane — its leader or a non-archived descendant — is starting, running or waiting. */
  working: Type.Optional(Type.Boolean()),
  /** What the lane waits on while it is not working and a running watcher holds it (`pull request #12`, or the
   * watcher's own purpose): absent while a session works and when no watcher runs. */
  waitingOn: Type.Optional(Type.String()),
  /** Newest activity across the lane's sessions and its own ledger stamps (ISO), when any stamp exists. */
  lastActivityAt: Type.Optional(Type.String()),
  currentStageId: Type.Optional(Type.String()),
  stageCount: Type.Number(),
  loopCount: Type.Number(),
  /** How many times each stage was attempted; both maps keep a summary's own cost bounded by the pipeline. */
  stageVisits: Type.Record(Type.String(), Type.Number()),
  stageTimeMs: Type.Record(Type.String(), Type.Number()),
  transitions: Type.Array(FactoryTransition),
  /** Compact recent stage-run blocks so the main page's Agent Lanes timeline shows role hand-offs without N+1 reads. */
  timeline: Type.Optional(Type.Array(FactoryLaneTimelineBlock)),
  currentStageStartedAt: Type.Optional(Type.String()),
  worker: Type.Optional(Type.String()),
  workerPool: Type.Optional(Type.String()),
  worktree: Type.Optional(FactoryWorktreeRef),
  /** Total USD spent across this lane (leader + all workers and subagents), when known. */
  costUsd: Type.Optional(Type.Number()),
  leaderCostUsd: Type.Optional(Type.Number()),
  subagentCostUsd: Type.Optional(Type.Number()),
  /** Total processed tokens across the lane's leader and every descendant session, when known. */
  totalTokens: Type.Optional(Type.Number()),
  /** The lane's processed tokens split by how they were processed: fresh input, output, cache reads and cache writes. */
  totalInputTokens: Type.Optional(Type.Number()),
  totalOutputTokens: Type.Optional(Type.Number()),
  totalCacheReadTokens: Type.Optional(Type.Number()),
  totalCacheWriteTokens: Type.Optional(Type.Number()),
  waitingDecisionId: Type.Optional(Type.String()),
  leaderSessionId: Type.Optional(Type.String()),
  pausedAt: Type.Optional(Type.String()),
  createdAt: Type.String(),
  updatedAt: Type.String(),
  closedAt: Type.Optional(Type.String()),
}, { $id: "FactoryLaneSummary" });
export type FactoryLaneSummary = Static<typeof FactoryLaneSummary>;

/** Something a stage produced: a plan, a diff, a screenshot, a test report, a pull request link or a note. */
export const FactoryArtifact = Type.Object({
  id: Type.String(),
  laneId: Type.String(),
  stageId: Type.Optional(Type.String()),
  kind: Type.Union([
    Type.Literal("plan"), Type.Literal("diff"), Type.Literal("screenshot"), Type.Literal("test-report"),
    Type.Literal("review"), Type.Literal("pr"), Type.Literal("preview"), Type.Literal("note"),
  ]),
  label: Type.String(),
  path: Type.Optional(Type.String()),
  href: Type.Optional(Type.String()),
  content: Type.Optional(Type.String()),
  createdAt: Type.String(),
}, { $id: "FactoryArtifact" });
export type FactoryArtifact = Static<typeof FactoryArtifact>;

/** One preview option a question offers: its label, description and optional proof. */
export const FactoryQuestionOption = Type.Object({
  label: Type.String(),
  description: Type.Optional(Type.String()),
  /** Markdown proof shown beside the question. */
  preview: Type.Optional(Type.String()),
  /** A self-contained HTML fragment drawn in the widget sandbox. */
  previewHtml: Type.Optional(Type.String()),
  /** A screenshot or image, drawn zoomable. */
  previewImage: Type.Optional(Type.String()),
  /** A video, playable inline. */
  previewVideo: Type.Optional(Type.String()),
  /** Mermaid diagram source, drawn as a graph. */
  previewMermaid: Type.Optional(Type.String()),
}, { $id: "FactoryQuestionOption" });
export type FactoryQuestionOption = Static<typeof FactoryQuestionOption>;

/** How one question takes its answer: options (radios or checkboxes), a slider or a long text. */
export const FactoryDecisionQuestionInput = Type.Union([
  Type.Literal("options"), Type.Literal("slider"), Type.Literal("text"),
], { $id: "FactoryDecisionQuestionInput" });
export type FactoryDecisionQuestionInput = Static<typeof FactoryDecisionQuestionInput>;

/** One stepped question of a decision's questionnaire. */
export const FactoryDecisionQuestion = Type.Object({
  header: Type.String(),
  question: Type.String(),
  multiSelect: Type.Boolean(),
  options: Type.Array(FactoryQuestionOption),
  input: FactoryDecisionQuestionInput,
  /** A slider's range, step and unit. */
  min: Type.Optional(Type.Number()),
  max: Type.Optional(Type.Number()),
  step: Type.Optional(Type.Number()),
  unit: Type.Optional(Type.String()),
  /** A long-text field's prompt. */
  placeholder: Type.Optional(Type.String()),
}, { $id: "FactoryDecisionQuestion" });
export type FactoryDecisionQuestion = Static<typeof FactoryDecisionQuestion>;

/** One answer the operator may give a decision. */
export const FactoryDecisionOption = Type.Object({
  id: Type.String(),
  label: Type.String(),
  description: Type.Optional(Type.String()),
  consequence: Type.Optional(Type.String()),
  recommended: Type.Optional(Type.Boolean()),
  /** The GitHub step answering this option approves on the lane's pull request: mark it ready for review, or merge
   * it. Answering the option hands the step to the lane's agent, which performs it with the repository's own
   * procedure; the gateway itself writes nothing to GitHub. */
  action: Type.Optional(Type.Union([Type.Literal("mark-ready"), Type.Literal("merge")])),
  /** Markdown proof shown when this option is hovered, focused or selected. */
  preview: Type.Optional(Type.String()),
  /** A self-contained HTML fragment drawn in the widget sandbox. */
  previewHtml: Type.Optional(Type.String()),
  /** A screenshot or image, drawn zoomable. */
  previewImage: Type.Optional(Type.String()),
  /** A video, playable inline. */
  previewVideo: Type.Optional(Type.String()),
  /** Mermaid diagram source, drawn as a graph. */
  previewMermaid: Type.Optional(Type.String()),
  /** The numbers that tell this option apart from its siblings. */
  metrics: Type.Optional(Type.Record(Type.String(), Type.Union([Type.String(), Type.Number()]))),
  /** How much diff the option costs. */
  diffSize: Type.Optional(Type.String()),
  /** The risk that stays open if this option is chosen. */
  openRisk: Type.Optional(Type.String()),
  /** The artifacts whose evidence belongs to this option. */
  artifactIds: Type.Optional(Type.Array(Type.String())),
}, { $id: "FactoryDecisionOption" });
export type FactoryDecisionOption = Static<typeof FactoryDecisionOption>;

/** What a decision card shows in its header: where it came from and which loop of that stage it is. */
export const FactoryDecisionHeader = Type.Object({
  project: Type.String(),
  lane: Type.String(),
  stage: Type.String(),
  loop: Type.Number(),
}, { $id: "FactoryDecisionHeader" });
export type FactoryDecisionHeader = Static<typeof FactoryDecisionHeader>;

/** What the lane's stage is asking: a headline and the detail behind it. */
export const FactoryDecisionImpact = Type.Object({
  headline: Type.String(),
  detail: Type.String(),
}, { $id: "FactoryDecisionImpact" });
export type FactoryDecisionImpact = Static<typeof FactoryDecisionImpact>;

/** One question's recorded answer: the selected labels and any typed text. */
export const FactoryDecisionAnswerEntry = Type.Object({
  header: Type.String(),
  selected: Type.Array(Type.String()),
  custom: Type.Optional(Type.String()),
}, { $id: "FactoryDecisionAnswerEntry" });
export type FactoryDecisionAnswerEntry = Static<typeof FactoryDecisionAnswerEntry>;

/** What answering a decision says. A resend of the same `requestId` or the same choice is idempotent. */
export const FactoryDecisionAnswer = Type.Object({
  answers: Type.Optional(Type.Array(FactoryDecisionAnswerEntry)),
  optionId: Type.Optional(Type.String()),
  text: Type.Optional(Type.String()),
  answeredAt: Type.String(),
  requestId: Type.Optional(Type.String()),
}, { $id: "FactoryDecisionAnswer" });
export type FactoryDecisionAnswer = Static<typeof FactoryDecisionAnswer>;

/** Risk level carried by a decision card. */
export const FactoryDecisionRisk = Type.Union([
  Type.Literal("high"), Type.Literal("medium"), Type.Literal("low"),
], { $id: "FactoryDecisionRisk" });
export type FactoryDecisionRisk = Static<typeof FactoryDecisionRisk>;

/** One changed file with unified diff lines on a decision card. */
export const FactoryReviewFile = Type.Object({
  path: Type.String(),
  added: Type.Optional(Type.Number()),
  removed: Type.Optional(Type.Number()),
  diff: Type.Optional(Type.String()),
  start: Type.Optional(Type.Number()),
}, { $id: "FactoryReviewFile" });
export type FactoryReviewFile = Static<typeof FactoryReviewFile>;

/** A card waiting for the operator: an approval, a review, an escalation or a question. */
export const FactoryDecision = Type.Object({
  id: Type.String(),
  laneId: Type.String(),
  stageId: Type.String(),
  loop: Type.Number(),
  kind: Type.Union([Type.Literal("approval"), Type.Literal("review"), Type.Literal("escalation"), Type.Literal("question")]),
  priority: Type.Number(),
  risk: Type.Optional(FactoryDecisionRisk),
  type: Type.Optional(Type.String()),
  agent: Type.Optional(Type.String()),
  model: Type.Optional(Type.String()),
  reasoning: Type.Optional(Type.String()),
  bodyLabel: Type.Optional(Type.String()),
  body: Type.Optional(Type.String()),
  format: Type.Optional(Type.Union([Type.Literal("text"), Type.Literal("code")])),
  files: Type.Optional(Type.Array(FactoryReviewFile)),
  header: FactoryDecisionHeader,
  impact: FactoryDecisionImpact,
  /** What changed: the first part of the agent's brief, shown above the questionnaire. */
  whatChanged: Type.String(),
  /** Why the lane is blocked: the second part of the brief. */
  whyBlocked: Type.String(),
  /** The agent's recommended choice: the third part of the brief. */
  recommendation: Type.String(),
  /** Decision-level shared proof shown by default beside the questionnaire. */
  preview: Type.Optional(Type.String()),
  previewHtml: Type.Optional(Type.String()),
  previewImage: Type.Optional(Type.String()),
  previewVideo: Type.Optional(Type.String()),
  previewMermaid: Type.Optional(Type.String()),
  /** The 1-8 stepped questions the operator answers. */
  questions: Type.Array(FactoryDecisionQuestion),
  /** The options an answer may pick, for a one-question card. */
  options: Type.Array(FactoryDecisionOption),
  /** Whether the operator may type an answer as well as choose an option. */
  freeText: Type.Optional(Type.Boolean()),
  status: Type.Union([Type.Literal("open"), Type.Literal("answered"), Type.Literal("dismissed")]),
  answer: Type.Optional(FactoryDecisionAnswer),
  createdAt: Type.String(),
  answeredAt: Type.Optional(Type.String()),
}, { $id: "FactoryDecision" });
export type FactoryDecision = Static<typeof FactoryDecision>;

/** The eight numbers the factory's header shows. */
export const FactoryCounts = Type.Object({
  lanes: Type.Number(),
  running: Type.Number(),
  waitingDecision: Type.Number(),
  paused: Type.Number(),
  openDecisions: Type.Number(),
  completed: Type.Number(),
  failed: Type.Number(),
  closed: Type.Number(),
}, { $id: "FactoryCounts" });
export type FactoryCounts = Static<typeof FactoryCounts>;

/** Work a node saw that belongs to a later lane, filed in its lane's group until it is promoted or dismissed. */
export const FactoryFollowup = Type.Object({
  id: Type.String(),
  laneId: Type.String(),
  group: Type.String(),
  title: Type.String(),
  problem: Type.String(),
  fix: Type.Optional(Type.String()),
  severity: Type.String(),
  files: Type.Array(Type.String()),
  promoted: Type.Boolean(),
  status: Type.Union([Type.Literal("open"), Type.Literal("promoted"), Type.Literal("dismissed")]),
  createdAt: Type.String(),
  promotedAt: Type.Optional(Type.String()),
  promotedTo: Type.Optional(Type.String()),
  /** The caller's promote request id, so a resend of it is recognised even when it names another place. */
  promoteRequestId: Type.Optional(Type.String()),
  /** The lane the follow-up's work was handed to; absent while nobody has been assigned it. */
  assignedTo: Type.Optional(Type.String()),
  assignedAt: Type.Optional(Type.String()),
}, { $id: "FactoryFollowup" });
export type FactoryFollowup = Static<typeof FactoryFollowup>;

/** One follow-up as the cross-lane Control Room list draws it: its own record plus the lane it belongs to. */
export const FactoryFollowupEntry = Type.Object({
  id: Type.String(),
  laneId: Type.String(),
  laneTitle: Type.String(),
  group: Type.String(),
  /** The stage whose manifest named it; absent for a `suggest_task` card raised in a conversation. */
  stage: Type.Optional(Type.String()),
  title: Type.String(),
  problem: Type.String(),
  fix: Type.Optional(Type.String()),
  severity: Type.String(),
  files: Type.Array(Type.String()),
  status: Type.Union([Type.Literal("open"), Type.Literal("promoted"), Type.Literal("dismissed")]),
  promoted: Type.Boolean(),
  promotedAt: Type.Optional(Type.String()),
  promotedTo: Type.Optional(Type.String()),
  assignedTo: Type.Optional(Type.String()),
  createdAt: Type.String(),
}, { $id: "FactoryFollowupEntry" });
export type FactoryFollowupEntry = Static<typeof FactoryFollowupEntry>;

/** A draft of a lane's spec: what `factory_dispatch` or Send to Factory wrote, waiting for the operator's
 * confirmation. A draft is never a lane: it holds no worktree, no stage and no worker. */
export const FactoryDraft = Type.Object({
  id: Type.String(),
  title: Type.String(),
  spec: Type.String(),
  group: Type.String(),
  pipeline: Type.Optional(Type.String()),
  pool: Type.Optional(Type.String()),
  status: Type.Union([Type.Literal("pending"), Type.Literal("claimed"), Type.Literal("dismissed")]),
  /** The session the draft was written from, so its UI can find the draft that belongs to it. */
  sourceSessionId: Type.Optional(Type.String()),
  createdAt: Type.String(),
  updatedAt: Type.String(),
  claimedAt: Type.Optional(Type.String()),
  dismissedAt: Type.Optional(Type.String()),
}, { $id: "FactoryDraft" });
export type FactoryDraft = Static<typeof FactoryDraft>;

/** One pending draft as the Control Room draws it: the full `spec` is read from `GET /__hui/factory/drafts/:id` when
 * the operator reviews one, so a polled snapshot never carries a 16 KB spec. */
export const FactoryDraftSummary = Type.Object({
  id: Type.String(),
  title: Type.String(),
  preview: Type.String(),
  group: Type.String(),
  pipeline: Type.Optional(Type.String()),
  pool: Type.Optional(Type.String()),
  sourceSessionId: Type.Optional(Type.String()),
  createdAt: Type.String(),
}, { $id: "FactoryDraftSummary" });
export type FactoryDraftSummary = Static<typeof FactoryDraftSummary>;

/** The whole factory as a list draws it: lanes as summaries, the decision queue, pending drafts and the counts.
 * `revision` is the store's write counter, so a page that holds a snapshot asks again when it moved. */
export const FactoryStateResponse = Type.Object({
  revision: Type.Number(),
  lanes: Type.Array(FactoryLaneSummary),
  decisions: Type.Array(FactoryDecision),
  /** Every open follow-up first, newest first, then the settled ones. */
  followups: Type.Array(FactoryFollowup),
  /** Pending drafts newest first; claimed and dismissed drafts are never listed. */
  drafts: Type.Array(FactoryDraftSummary),
  counts: FactoryCounts,
}, { $id: "FactoryStateResponse" });
export type FactoryStateResponse = Static<typeof FactoryStateResponse>;

/** One lane in full, with its own decisions and its newest artifacts. */
export const FactoryLaneResponse = Type.Object({
  lane: FactoryLane,
  decisions: Type.Array(FactoryDecision),
  artifacts: Type.Array(FactoryArtifact),
}, { $id: "FactoryLaneResponse" });
export type FactoryLaneResponse = Static<typeof FactoryLaneResponse>;

/** A lane `POST /__hui/factory/lanes` just started: its full detail, and — when the request named a `draftId` — the
 * draft as the ledger now reads it. `claimed` is the recorded launch; a draft still `pending` (or `dismissed`
 * meanwhile) is the honest report of a claim that could not be recorded, because the lane is already running and a
 * failed claim never fails the request. Absent when the request named no draft. */
export const FactoryLaneCreateResponse = Type.Object({
  lane: FactoryLane,
  decisions: Type.Array(FactoryDecision),
  artifacts: Type.Array(FactoryArtifact),
  draft: Type.Optional(FactoryDraft),
}, { $id: "FactoryLaneCreateResponse" });
export type FactoryLaneCreateResponse = Static<typeof FactoryLaneCreateResponse>;

/** The pending `suggest_task` card a lane is started from: the conversation that holds it and the card's own id. */
export const FactoryLaneSuggestion = Type.Object({
  sessionId: Type.String(),
  id: Type.String(),
}, { $id: "FactoryLaneSuggestion" });
export type FactoryLaneSuggestion = Static<typeof FactoryLaneSuggestion>;

/** What `POST /__hui/factory/lanes` may carry. `prompt` is required unless `draftId` names a pending draft, which
 * fills what the request leaves out (the request's own fields win); an absent `cwd` is resolved by the engine from the
 * group's `factory.cwd`, then the group's `cwd`. An explicit `title` wins, and an omitted one is derived from the
 * prompt's first line, clipped to 200 characters, so a lane can start from a prompt alone. */
export const FactoryCreateLaneRequest = Type.Object({
  title: Type.Optional(Type.String()),
  prompt: Type.Optional(Type.String()),
  cwd: Type.Optional(Type.String()),
  /** A pending draft to launch and claim; unknown is 404 and one already claimed or dismissed is 409. */
  draftId: Type.Optional(Type.String()),
  /** The pending suggestion this lane was started from: once the lane runs, its card leaves that conversation. */
  suggestion: Type.Optional(FactoryLaneSuggestion),
  group: Type.Optional(Type.String()),
  pipeline: Type.Optional(Type.String()),
  workerPool: Type.Optional(Type.String()),
  worker: Type.Optional(Type.String()),
  /** Whether the lane checks out its own worktree; the pipeline's own setting when absent and `false` to skip it. */
  worktree: Type.Optional(Type.Boolean()),
  branchName: Type.Optional(Type.String()),
  baseRef: Type.Optional(Type.String()),
}, { $id: "FactoryCreateLaneRequest" });
export type FactoryCreateLaneRequest = Static<typeof FactoryCreateLaneRequest>;

export const FactoryCloseLaneRequest = Type.Object({
  /** Close even when the lane's worktree carries uncommitted or unpushed work. */
  force: Type.Optional(Type.Boolean()),
}, { $id: "FactoryCloseLaneRequest" });
export type FactoryCloseLaneRequest = Static<typeof FactoryCloseLaneRequest>;

/** What a lane's worktree looks like right now, and what removing it would risk. */
export const FactoryWorktreeInspection = Type.Object({
  path: Type.String(),
  branch: Type.String(),
  repository: Type.String(),
  /** True only when the checkout directory is gone. */
  missing: Type.Optional(Type.Boolean()),
  dirty: Type.Boolean(),
  changedFiles: Type.Array(Type.String()),
  unpushedCommits: Type.Number(),
  risks: Type.Array(Type.String()),
}, { $id: "FactoryWorktreeInspection" });
export type FactoryWorktreeInspection = Static<typeof FactoryWorktreeInspection>;

/** What closing a lane did with its worktree: whether it was removed, what it risked, and what was found. */
export const FactoryWorktreeCleanup = Type.Object({
  removed: Type.Boolean(),
  risks: Type.Array(Type.String()),
  inspection: FactoryWorktreeInspection,
  error: Type.Optional(Type.String()),
}, { $id: "FactoryWorktreeCleanup" });
export type FactoryWorktreeCleanup = Static<typeof FactoryWorktreeCleanup>;

export const FactoryCloseLaneResponse = Type.Object({
  lane: FactoryLane,
  cleanup: Type.Optional(FactoryWorktreeCleanup),
}, { $id: "FactoryCloseLaneResponse" });
export type FactoryCloseLaneResponse = Static<typeof FactoryCloseLaneResponse>;

export const FactoryAnswerDecisionRequest = Type.Object({
  /** Structured answers, index-aligned with the card's questions. */
  answers: Type.Optional(Type.Array(FactoryDecisionAnswerEntry)),
  optionId: Type.Optional(Type.String()),
  text: Type.Optional(Type.String()),
  /** The client request that answered: a resend of it is answered with the first outcome. */
  requestId: Type.Optional(Type.String()),
}, { $id: "FactoryAnswerDecisionRequest" });
export type FactoryAnswerDecisionRequest = Static<typeof FactoryAnswerDecisionRequest>;

/** What carrying an answered card's choice into the lane's leader conversation did: the message went out, or why
 * not. The answer itself is recorded either way. */
export const FactoryDecisionAnswerDelivery = Type.Object({
  delivered: Type.Boolean(),
  /** The leader conversation the message went to, when the lane has one. */
  sessionId: Type.Optional(Type.String()),
  /** Why the message did not go out; the answer itself is recorded either way. */
  error: Type.Optional(Type.String()),
}, { $id: "FactoryDecisionAnswerDelivery" });
export type FactoryDecisionAnswerDelivery = Static<typeof FactoryDecisionAnswerDelivery>;

/** What the gateway did with the GitHub step an answered option named: it recorded the operator's approval as an
 * instruction the lane's agent performs with the repository's own procedure, and read the lane's pull request back.
 * `ok` is that read — false with the reason when the lane has no pull request recorded, the gateway has no GitHub
 * port or `gh` failed — and the gateway never writes to GitHub. The answer itself is recorded either way. */
export const FactoryDecisionActionOutcome = Type.Object({
  action: Type.Union([Type.Literal("mark-ready"), Type.Literal("merge")]),
  ok: Type.Boolean(),
  /** The pull request whose state the gateway read, when the lane has one recorded. */
  prUrl: Type.Optional(Type.String()),
  /** The pull request as `owner/repo#number`. */
  pullRequest: Type.Optional(Type.String()),
  /** GitHub's state for the pull request when the gateway read it, such as `OPEN`, `MERGED` or `CLOSED`. */
  state: Type.Optional(Type.String()),
  /** Whether the pull request is still a draft. */
  draft: Type.Optional(Type.Boolean()),
  /** Whether GitHub already reports the pull request merged, which settles the lane at once. */
  merged: Type.Optional(Type.Boolean()),
  /** Why the pull request could not be read back. */
  error: Type.Optional(Type.String()),
}, { $id: "FactoryDecisionActionOutcome" });
export type FactoryDecisionActionOutcome = Static<typeof FactoryDecisionActionOutcome>;

export const FactoryAnswerDecisionResponse = Type.Object({
  decision: FactoryDecision,
  lane: FactoryLane,
  /** What carrying the answer to the lane's leader conversation did, when the answer carried one: a card the lane
   * waited on re-enters the leader with a fresh stage brief, and any other card's choice is delivered as a message. */
  delivery: Type.Optional(FactoryDecisionAnswerDelivery),
  /** The GitHub step the answered option named and what GitHub reports for the lane's pull request, when it named
   * one; the gateway wrote nothing to GitHub. */
  action: Type.Optional(FactoryDecisionActionOutcome),
}, { $id: "FactoryAnswerDecisionResponse" });
export type FactoryAnswerDecisionResponse = Static<typeof FactoryAnswerDecisionResponse>;

/** A refused factory request: its reason, a stable code when the caller can act on it, and the worktree risks that
 * stopped a close. */
export const FactoryError = Type.Object({
  error: Type.String(),
  code: Type.Optional(Type.String()),
  risks: Type.Optional(Type.Array(Type.String())),
  worktree: Type.Optional(FactoryWorktreeInspection),
}, { $id: "FactoryError" });
export type FactoryError = Static<typeof FactoryError>;

/** Every lane as a list draws it: the same summaries the state snapshot carries, in the ledger's own order. */
export const FactoryLaneListResponse = Type.Object({
  lanes: Type.Array(FactoryLaneSummary),
}, { $id: "FactoryLaneListResponse" });
export type FactoryLaneListResponse = Static<typeof FactoryLaneListResponse>;

/** The Decision Inbox across every lane, priority-sorted. */
export const FactoryDecisionListResponse = Type.Object({
  decisions: Type.Array(FactoryDecision),
}, { $id: "FactoryDecisionListResponse" });
export type FactoryDecisionListResponse = Static<typeof FactoryDecisionListResponse>;

/** One steer prompt into the lane leader's conversation. */
export const FactorySteerLaneRequest = Type.Object({
  text: Type.String(),
}, { $id: "FactorySteerLaneRequest" });
export type FactorySteerLaneRequest = Static<typeof FactorySteerLaneRequest>;

/** The lane record as the ledger holds it after steering: steering is not lane state. `queued` is true when the
 * leader's run in flight was busy and the text waits behind it for the end of that turn. */
export const FactoryLaneSteerResponse = Type.Object({
  lane: FactoryLane,
  queued: Type.Boolean(),
}, { $id: "FactoryLaneSteerResponse" });
export type FactoryLaneSteerResponse = Static<typeof FactoryLaneSteerResponse>;

/** Where takeover navigates: the lane's leader conversation, or a worker session of the lane. */
export const FactorySessionTarget = Type.Object({
  kind: Type.Literal("session"),
  id: Type.String(),
}, { $id: "FactorySessionTarget" });
export type FactorySessionTarget = Static<typeof FactorySessionTarget>;

/** What `POST /__hui/factory/lanes/:id/takeover` may name: no `sessionId` takes over the lane's leader conversation,
 * one names a worker session of the lane to open instead. */
export const FactoryLaneTakeoverRequest = Type.Object({
  sessionId: Type.Optional(Type.String()),
}, { $id: "FactoryLaneTakeoverRequest" });
export type FactoryLaneTakeoverRequest = Static<typeof FactoryLaneTakeoverRequest>;

/** Taking a lane over pauses it and answers the conversation the operator opens. */
export const FactoryLaneTakeoverResponse = Type.Object({
  lane: FactoryLane,
  sessionId: Type.String(),
  target: FactorySessionTarget,
}, { $id: "FactoryLaneTakeoverResponse" });
export type FactoryLaneTakeoverResponse = Static<typeof FactoryLaneTakeoverResponse>;

/** One worker session the lane still has at work: a node subagent the leader spawned, as a takeover control names it.
 * Only its card rides — its id, its clipped title and its live status — never its task or its transcript. */
export const FactoryLaneWorker = Type.Object({
  id: Type.String(),
  title: Type.String(),
  status: Type.String(),
  updatedAt: Type.Optional(Type.String()),
}, { $id: "FactoryLaneWorker" });
export type FactoryLaneWorker = Static<typeof FactoryLaneWorker>;

/** The worker sessions one lane has at work, for the takeover controls beside its leader conversation. */
export const FactoryLaneWorkersResponse = Type.Object({
  workers: Type.Array(FactoryLaneWorker),
}, { $id: "FactoryLaneWorkersResponse" });
export type FactoryLaneWorkersResponse = Static<typeof FactoryLaneWorkersResponse>;

/** What `POST /__hui/factory/draft-spec` reads: one session's transcript. */
export const FactoryDraftSpecRequest = Type.Object({
  sessionId: Type.String(),
}, { $id: "FactoryDraftSpecRequest" });
export type FactoryDraftSpecRequest = Static<typeof FactoryDraftSpecRequest>;

/** A spec compiled from a session by the utility model: an editable title, spec and the session's group when it has
 * one. Nothing starts a lane. */
export const FactoryDraftSpecResponse = Type.Object({
  title: Type.String(),
  spec: Type.String(),
  group: Type.Optional(Type.String()),
}, { $id: "FactoryDraftSpecResponse" });
export type FactoryDraftSpecResponse = Static<typeof FactoryDraftSpecResponse>;

/** One pending draft, as the confirmation dialog reads it. */
export const FactoryDraftResponse = Type.Object({
  draft: FactoryDraft,
}, { $id: "FactoryDraftResponse" });
export type FactoryDraftResponse = Static<typeof FactoryDraftResponse>;

/** Every visible lane's follow-ups in one list, the leader's promoted ones first. */
export const FactoryFollowupListResponse = Type.Object({
  followups: Type.Array(FactoryFollowupEntry),
}, { $id: "FactoryFollowupListResponse" });
export type FactoryFollowupListResponse = Static<typeof FactoryFollowupListResponse>;

/** One follow-up after an operator action. */
export const FactoryFollowupResponse = Type.Object({
  followup: FactoryFollowup,
}, { $id: "FactoryFollowupResponse" });
export type FactoryFollowupResponse = Static<typeof FactoryFollowupResponse>;

/** Assign a follow-up: to an existing lane, or (without `lane`) to a lane started from it. */
export const FactoryAssignFollowupRequest = Type.Object({
  lane: Type.Optional(Type.String()),
  pipeline: Type.Optional(Type.String()),
  pool: Type.Optional(Type.String()),
}, { $id: "FactoryAssignFollowupRequest" });
export type FactoryAssignFollowupRequest = Static<typeof FactoryAssignFollowupRequest>;

/** The follow-up and the lane it now belongs to. */
export const FactoryFollowupAssignResponse = Type.Object({
  followup: FactoryFollowup,
  lane: Type.Optional(FactoryLane),
}, { $id: "FactoryFollowupAssignResponse" });
export type FactoryFollowupAssignResponse = Static<typeof FactoryFollowupAssignResponse>;

/** One stage's outcome in the Factory's aggregate: the attempts it ran, how they settled, the loop-backs it took and
 * the time and spend attributed to it. */
export const FactoryOutcomeStage = Type.Object({
  stageId: Type.String(),
  attempts: Type.Number(),
  passed: Type.Number(),
  failed: Type.Number(),
  /** `failed` over `passed + failed`; absent while the stage has no settled attempt. */
  failedRate: Type.Optional(Type.Number()),
  loopBacks: Type.Number(),
  timeMs: Type.Number(),
  costUsd: Type.Number(),
}, { $id: "FactoryOutcomeStage" });
export type FactoryOutcomeStage = Static<typeof FactoryOutcomeStage>;

/** One pipeline's outcomes across the lanes the ledger retains that ran it, with one row per stage. */
export const FactoryOutcomePipeline = Type.Object({
  pipeline: Type.String(),
  lanes: Type.Number(),
  loopBacks: Type.Number(),
  loopBacksPerLane: Type.Optional(Type.Number()),
  /** Escalation cards these lanes raised, and how many of them raised at least one. */
  escalations: Type.Number(),
  escalatedLanes: Type.Number(),
  /** `escalatedLanes` over `lanes`; absent when there are no lanes. */
  escalationRate: Type.Optional(Type.Number()),
  verifyAttempts: Type.Number(),
  verifyFailed: Type.Number(),
  verifyRedRate: Type.Optional(Type.Number()),
  shepherdRounds: Type.Number(),
  arenaWinners: Type.Number(),
  arenaSplits: Type.Number(),
  timeMs: Type.Number(),
  costUsd: Type.Number(),
  stages: Type.Array(FactoryOutcomeStage),
}, { $id: "FactoryOutcomePipeline" });
export type FactoryOutcomePipeline = Static<typeof FactoryOutcomePipeline>;

/** The Factory's outcome aggregate over the lanes the ledger retains: loop-backs per lane, the share of lanes that
 * escalated, verify red rate, Arena outcomes, shepherd rounds, time and spend, then one row per pipeline. A rate whose
 * denominator is empty is absent rather than zero. */
export const FactoryOutcomesResponse = Type.Object({
  lanes: Type.Number(),
  loopBacks: Type.Number(),
  loopBacksPerLane: Type.Optional(Type.Number()),
  escalations: Type.Number(),
  escalatedLanes: Type.Number(),
  escalationRate: Type.Optional(Type.Number()),
  verifyAttempts: Type.Number(),
  verifyFailed: Type.Number(),
  verifyRedRate: Type.Optional(Type.Number()),
  shepherdRounds: Type.Number(),
  arenaWinners: Type.Number(),
  arenaSplits: Type.Number(),
  timeMs: Type.Number(),
  costUsd: Type.Number(),
  pipelines: Type.Array(FactoryOutcomePipeline),
}, { $id: "FactoryOutcomesResponse" });
export type FactoryOutcomesResponse = Static<typeof FactoryOutcomesResponse>;

/** One repository's distilled project memory, as `GET /__hui/factory/memory/:repo` answers it: the whole Markdown
 * file and its badge. */
export const FactoryProjectMemoryResponse = Type.Object({
  repo: Type.String(),
  text: Type.String(),
  bytes: Type.Number(),
  updatedAt: Type.String(),
}, { $id: "FactoryProjectMemoryResponse" });
export type FactoryProjectMemoryResponse = Static<typeof FactoryProjectMemoryResponse>;

/** The context bar of a subagent's or leader's live session: tokens used of the model's window. */
export const FactoryCrewContextWindow = Type.Object({
  used: Type.Number(),
  window: Type.Number(),
}, { $id: "FactoryCrewContextWindow" });
export type FactoryCrewContextWindow = Static<typeof FactoryCrewContextWindow>;

/** A lane repository's distilled memory badge. */
export const FactoryCrewMemory = Type.Object({
  repo: Type.String(),
  bytes: Type.Number(),
  updatedAt: Type.Optional(Type.String()),
}, { $id: "FactoryCrewMemory" });
export type FactoryCrewMemory = Static<typeof FactoryCrewMemory>;

/** One stage attempt of a lane, as the crew's bounded row draws it: summary fields only, never a transcript. */
export const FactoryCrewSubagent = Type.Object({
  id: Type.String(),
  laneId: Type.String(),
  stage: Type.String(),
  role: Type.String(),
  attempt: Type.Number(),
  visits: Type.Number(),
  route: Type.Optional(Type.String()),
  model: Type.Optional(Type.String()),
  label: Type.Optional(Type.String()),
  brief: Type.Optional(Type.String()),
  returned: Type.Optional(Type.String()),
  sessionId: Type.Optional(Type.String()),
  status: Type.Union([
    Type.Literal("pending"), Type.Literal("running"), Type.Literal("waiting_decision"), Type.Literal("passed"),
    Type.Literal("failed"),
  ]),
  elapsedMs: Type.Optional(Type.Number()),
  context: Type.Optional(FactoryCrewContextWindow),
}, { $id: "FactoryCrewSubagent" });
export type FactoryCrewSubagent = Static<typeof FactoryCrewSubagent>;

/** The Lane Leader's own row: the lane in hand, its stage and its totals. */
export const FactoryCrewLeader = Type.Object({
  id: Type.String(),
  laneId: Type.String(),
  title: Type.String(),
  group: Type.String(),
  status: FactoryLaneStatus,
  stage: Type.Optional(Type.String()),
  label: Type.Optional(Type.String()),
  worker: Type.Optional(Type.String()),
  sessionId: Type.Optional(Type.String()),
  visits: Type.Number(),
  timeMs: Type.Number(),
  elapsedMs: Type.Optional(Type.Number()),
  memory: Type.Optional(FactoryCrewMemory),
  context: Type.Optional(FactoryCrewContextWindow),
}, { $id: "FactoryCrewLeader" });
export type FactoryCrewLeader = Static<typeof FactoryCrewLeader>;

/** One lane in hand as the crew draws it: its leader row, its bounded subagent rows and its memory badge. */
export const FactoryCrewLane = Type.Object({
  id: Type.String(),
  title: Type.String(),
  group: Type.String(),
  status: FactoryLaneStatus,
  leader: FactoryCrewLeader,
  subagents: Type.Array(FactoryCrewSubagent),
  memory: Type.Optional(FactoryCrewMemory),
}, { $id: "FactoryCrewLane" });
export type FactoryCrewLane = Static<typeof FactoryCrewLane>;

/** The whole bounded Agent Crew payload `GET /__hui/factory/crew` answers: lanes in hand and their counts. */
export const FactoryCrewResponse = Type.Object({
  lanes: Type.Array(FactoryCrewLane),
  counts: Type.Object({ lanes: Type.Number(), subagents: Type.Number(), running: Type.Number() }),
}, { $id: "FactoryCrewResponse" });
export type FactoryCrewResponse = Static<typeof FactoryCrewResponse>;

/** One lane as General Chief's digest carries it. */
export const FactoryChiefLaneDigest = Type.Object({
  id: Type.String(),
  title: Type.String(),
  group: Type.String(),
  repo: Type.String(),
  status: FactoryLaneStatus,
  stage: Type.Optional(Type.String()),
  waitingDecisionId: Type.Optional(Type.String()),
  loop: Type.Number(),
}, { $id: "FactoryChiefLaneDigest" });
export type FactoryChiefLaneDigest = Static<typeof FactoryChiefLaneDigest>;

/** One open Decision Inbox card as General Chief's digest carries it. */
export const FactoryChiefDecisionDigest = Type.Object({
  id: Type.String(),
  laneId: Type.String(),
  stage: Type.String(),
  kind: Type.Union([Type.Literal("approval"), Type.Literal("review"), Type.Literal("escalation"), Type.Literal("question")]),
  priority: Type.Number(),
  loop: Type.Number(),
  headline: Type.String(),
}, { $id: "FactoryChiefDecisionDigest" });
export type FactoryChiefDecisionDigest = Static<typeof FactoryChiefDecisionDigest>;

/** One repository's distilled memory as General Chief's digest carries it: its badge and the head of its text. */
export const FactoryChiefMemoryDigest = Type.Object({
  repo: Type.String(),
  bytes: Type.Number(),
  updatedAt: Type.Optional(Type.String()),
  head: Type.String(),
}, { $id: "FactoryChiefMemoryDigest" });
export type FactoryChiefMemoryDigest = Static<typeof FactoryChiefMemoryDigest>;

/** The bounded context General Chief answers from: the fields and the Markdown rendering of the same facts. */
export const FactoryChiefContext = Type.Object({
  revision: Type.Number(),
  lanes: Type.Array(FactoryChiefLaneDigest),
  decisions: Type.Object({ open: Type.Number(), cards: Type.Array(FactoryChiefDecisionDigest) }),
  memory: Type.Array(FactoryChiefMemoryDigest),
  text: Type.String(),
}, { $id: "FactoryChiefContext" });
export type FactoryChiefContext = Static<typeof FactoryChiefContext>;

/** What `POST /__hui/factory/chief` answers: the one conversation's session id, whether this call created it, and
 * the digest Chief reads. */
export const FactoryChiefResponse = Type.Object({
  sessionId: Type.String(),
  created: Type.Boolean(),
  context: FactoryChiefContext,
}, { $id: "FactoryChiefResponse" });
export type FactoryChiefResponse = Static<typeof FactoryChiefResponse>;

export const routeSchemas = [
  { method: "GET", path: "/__hui/factory/state", response: FactoryStateResponse },
  { method: "GET", path: "/__hui/factory/lanes", response: FactoryLaneListResponse },
  { method: "GET", path: "/__hui/factory/lanes/:id", response: FactoryLaneResponse },
  { method: "POST", path: "/__hui/factory/lanes", request: FactoryCreateLaneRequest, response: FactoryLaneCreateResponse },
  { method: "POST", path: "/__hui/factory/lanes/:id/close", request: FactoryCloseLaneRequest, response: FactoryCloseLaneResponse },
  { method: "POST", path: "/__hui/factory/lanes/:id/pause", response: FactoryLaneResponse },
  { method: "POST", path: "/__hui/factory/lanes/:id/resume", response: FactoryLaneResponse },
  { method: "POST", path: "/__hui/factory/lanes/:id/steer", request: FactorySteerLaneRequest, response: FactoryLaneSteerResponse },
  { method: "POST", path: "/__hui/factory/lanes/:id/takeover", request: FactoryLaneTakeoverRequest, response: FactoryLaneTakeoverResponse },
  { method: "GET", path: "/__hui/factory/lanes/:id/workers", response: FactoryLaneWorkersResponse },
  { method: "GET", path: "/__hui/factory/decisions", response: FactoryDecisionListResponse },
  { method: "POST", path: "/__hui/factory/decisions/:id/answer", request: FactoryAnswerDecisionRequest, response: FactoryAnswerDecisionResponse },
  { method: "POST", path: "/__hui/factory/draft-spec", request: FactoryDraftSpecRequest, response: FactoryDraftSpecResponse },
  { method: "GET", path: "/__hui/factory/drafts/:id", response: FactoryDraftResponse },
  { method: "POST", path: "/__hui/factory/drafts/:id/dismiss", response: FactoryDraftResponse },
  { method: "GET", path: "/__hui/factory/followups", response: FactoryFollowupListResponse },
  { method: "GET", path: "/__hui/factory/outcomes", response: FactoryOutcomesResponse },
  { method: "POST", path: "/__hui/factory/followups/:id/promote", response: FactoryFollowupResponse },
  { method: "POST", path: "/__hui/factory/followups/:id/dismiss", response: FactoryFollowupResponse },
  { method: "POST", path: "/__hui/factory/followups/:id/assign", request: FactoryAssignFollowupRequest, response: FactoryFollowupAssignResponse },
  { method: "GET", path: "/__hui/factory/pipelines", response: FactoryPipelineListResponse },
  { method: "GET", path: "/__hui/factory/worker-pools", response: FactoryWorkerPoolListResponse },
  { method: "PUT", path: "/__hui/factory/worker-pools", request: FactoryWorkerPoolsUpdateRequest, response: FactoryWorkerPoolListResponse },
  { method: "POST", path: "/__hui/factory/worker-pools/select", request: FactorySelectWorkerRequest, response: FactoryWorkerSelection },
  { method: "POST", path: "/__hui/factory/chief", response: FactoryChiefResponse },
  { method: "GET", path: "/__hui/factory/crew", response: FactoryCrewResponse },
  { method: "GET", path: "/__hui/factory/memory/:repo", response: FactoryProjectMemoryResponse },
];
