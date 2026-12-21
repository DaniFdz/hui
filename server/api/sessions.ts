/** Public session payloads: the `SessionView` wire shape, groups, list updates, questionnaires and metrics. */
import { Type, type Static } from "typebox";
import { SessionPullRequest } from "./github.ts";

export const JiraStatusCategory = Type.Union([
  Type.Literal("new"), Type.Literal("indeterminate"), Type.Literal("done"),
], { $id: "JiraStatusCategory" });
export type JiraStatusCategory = Static<typeof JiraStatusCategory>;

export const SessionJiraIssue = Type.Object({
  key: Type.String(), url: Type.String(), summary: Type.Optional(Type.String()), status: Type.Optional(Type.String()),
  statusCategory: Type.Optional(JiraStatusCategory), issueType: Type.Optional(Type.String()), description: Type.Optional(Type.String()),
}, { $id: "SessionJiraIssue" });
export type SessionJiraIssue = Static<typeof SessionJiraIssue>;

export const AutonomousMode = Type.Union([
  Type.Literal("off"), Type.Literal("autonomous"),
], { $id: "AutonomousMode" });
export type AutonomousMode = Static<typeof AutonomousMode>;

const AUTONOMOUS_MODES: readonly string[] = ["off", "autonomous"];

/** A stored or requested value, when it names one of the modes. */
export function isAutonomousMode(value: unknown): value is AutonomousMode {
  return typeof value === "string" && AUTONOMOUS_MODES.includes(value);
}

/**
 * The mode a stored value means, across the modes HUI has carried: `full-auto` was this mode's earlier name, and
 * `plan-first` (the removed mode that stopped for a plan's approval) reads as `off`, as does anything unknown.
 */
export function storedAutonomousMode(value: unknown): AutonomousMode {
  return value === "autonomous" || value === "full-auto" ? "autonomous" : "off";
}

/**
 * How HUI's supervisor treats one group's sessions, where Settings → Tools states the gateway's own answer. `auto` lets
 * the stateless judge read a stop, `rules-only` drives them with tier-0 rules alone, and `off` leaves every session of
 * the group alone. A group that states none inherits Settings.
 */
export const GroupSupervisorMode = Type.Union([
  Type.Literal("auto"), Type.Literal("rules-only"), Type.Literal("off"),
], { $id: "GroupSupervisorMode" });
export type GroupSupervisorMode = Static<typeof GroupSupervisorMode>;

const GROUP_SUPERVISOR_MODES: readonly string[] = ["auto", "rules-only", "off"];

/** A stored or requested value, when it names one of a group's supervisor modes. */
export function isGroupSupervisorMode(value: unknown): value is GroupSupervisorMode {
  return typeof value === "string" && GROUP_SUPERVISOR_MODES.includes(value);
}

export const SessionGoalStatus = Type.Union([
  Type.Literal("active"), Type.Literal("paused"), Type.Literal("blocked"), Type.Literal("complete"),
], { $id: "SessionGoalStatus" });
export type SessionGoalStatus = Static<typeof SessionGoalStatus>;

/** What a goal's attempts measure, and which direction counts as better. */
export const SessionGoalMetric = Type.Object({
  label: Type.String(), unit: Type.Optional(Type.String()),
  direction: Type.Union([Type.Literal("lower"), Type.Literal("higher")]),
}, { $id: "SessionGoalMetric" });
export type SessionGoalMetric = Static<typeof SessionGoalMetric>;

/** One measured run at a goal, from the baseline on. Append only: nothing edits or deletes an attempt. */
export const SessionGoalAttempt = Type.Object({
  /** The 1-based run number: 1 is the baseline, and it stays the same when older attempts are dropped. */
  n: Type.Integer(),
  hypothesis: Type.String(),
  value: Type.Optional(Type.Number()),
  decision: Type.Union([
    Type.Literal("baseline"), Type.Literal("kept"), Type.Literal("reverted"), Type.Literal("discarded"),
    Type.Literal("running"),
  ]),
  at: Type.String(),
  note: Type.Optional(Type.String()),
  commit: Type.Optional(Type.String()),
}, { $id: "SessionGoalAttempt" });
export type SessionGoalAttempt = Static<typeof SessionGoalAttempt>;

/** One objective the operator gave this conversation, and how far it got. */
export const SessionGoal = Type.Object({
  objective: Type.String(), status: SessionGoalStatus, createdAt: Type.String(), updatedAt: Type.String(),
  /** Why it is paused or blocked, when that was reported. */
  note: Type.Optional(Type.String()),
  /** Automatic turns already spent pursuing it. */
  continuations: Type.Number(),
  /** What its attempts measure; absent until the baseline records it, and fixed from then on. */
  metric: Type.Optional(SessionGoalMetric),
  /** The baseline plus the newest attempts, in the order they were recorded. */
  attempts: Type.Optional(Type.Array(SessionGoalAttempt, { maxItems: 50 })),
}, { $id: "SessionGoal" });
export type SessionGoal = Static<typeof SessionGoal>;

export const SessionGoalRequest = Type.Union([
  Type.Object({ action: Type.Literal("start"), objective: Type.String() }),
  Type.Object({ action: Type.Union([Type.Literal("pause"), Type.Literal("resume"), Type.Literal("clear")]) }),
], { $id: "SessionGoalRequest" });
export type SessionGoalRequest = Static<typeof SessionGoalRequest>;

export const SessionStatus = Type.Union([
  Type.Literal("idle"), Type.Literal("running"), Type.Literal("waiting"), Type.Literal("starting"), Type.Literal("error"),
  Type.Literal("reconnecting"), Type.Literal("disconnected"),
], { $id: "SessionStatus" });
export type SessionStatus = Static<typeof SessionStatus>;

export const WorktreeProgress = Type.Object({
  phase: Type.Union([
    Type.Literal("naming"), Type.Literal("preparing"), Type.Literal("checkout"), Type.Literal("filtering"), Type.Literal("finalizing"),
  ]),
  percent: Type.Optional(Type.Number()), completed: Type.Optional(Type.Number()), total: Type.Optional(Type.Number()),
}, { $id: "WorktreeProgress" });
export type WorktreeProgress = Static<typeof WorktreeProgress>;

export const ThinkingLevel = Type.Union([
  Type.Literal("off"), Type.Literal("minimal"), Type.Literal("low"), Type.Literal("medium"), Type.Literal("high"),
  Type.Literal("xhigh"), Type.Literal("max"), Type.Literal("ultra"),
], { $id: "ThinkingLevel" });
export type ThinkingLevel = Static<typeof ThinkingLevel>;

export const ProgressStep = Type.Object({
  step: Type.String(), status: Type.Union([Type.Literal("pending"), Type.Literal("in_progress"), Type.Literal("completed")]),
}, { $id: "ProgressStep" });
export type ProgressStep = Static<typeof ProgressStep>;

export const ProgressCard = Type.Object({ markdown: Type.String(), steps: Type.Array(ProgressStep) }, { $id: "ProgressCard" });
export type ProgressCard = Static<typeof ProgressCard>;

export const SubagentStatus = Type.Union([
  Type.Literal("starting"), Type.Literal("running"), Type.Literal("completed"), Type.Literal("failed"), Type.Literal("cancelled"),
  Type.Literal("timed_out"), Type.Literal("interrupted"),
], { $id: "SubagentStatus" });
export type SubagentStatus = Static<typeof SubagentStatus>;

export const SessionSubagent = Type.Object({
  taskId: Type.String(), label: Type.Optional(Type.String()), status: SubagentStatus,
  startedAt: Type.String(), updatedAt: Type.String(), endedAt: Type.Optional(Type.String()),
  error: Type.Optional(Type.String()),
  completionDelivery: Type.Optional(Type.Union([Type.Literal("pending"), Type.Literal("delivered")])),
  collect: Type.Optional(Type.Literal(true)),
}, { $id: "SessionSubagent" });
export type SessionSubagent = Static<typeof SessionSubagent>;

export const SessionView = Type.Object({
  progress: Type.Optional(ProgressCard),
  pullRequests: Type.Optional(Type.Array(SessionPullRequest)),
  jiraIssues: Type.Optional(Type.Array(SessionJiraIssue)),
  id: Type.String(),
  title: Type.String(),
  group: Type.String(),
  cwd: Type.String(),
  displayCwd: Type.String(),
  worker: Type.Optional(Type.Object({ id: Type.String(), name: Type.String() })),
  tool: Type.String(),
  status: SessionStatus,
  creating: Type.Optional(WorktreeProgress),
  creationError: Type.Optional(Type.String()),
  initialPrompt: Type.Optional(Type.String()),
  runtime: Type.Optional(Type.Object({
    active: Type.Literal(true), memoryBytes: Type.Optional(Type.Number()), bootDurationMs: Type.Optional(Type.Number()),
  })),
  interrupted: Type.Optional(Type.Literal(true)),
  runFailed: Type.Optional(Type.Literal(true)),
  /** The pending question a waiting session shows in lists; see SessionQuestion for the full card. */
  question: Type.Optional(Type.Object({
    id: Type.String(),
    method: Type.Union([
      Type.Literal("select"), Type.Literal("confirm"), Type.Literal("input"), Type.Literal("editor"),
      Type.Literal("secret"), Type.Literal("questionnaire"),
    ]),
    title: Type.String(),
    options: Type.Optional(Type.Array(Type.String())),
  })),
  /** Why the failed run ended, when the transcript (or the live run) still names it. */
  failure: Type.Optional(Type.String()),
  background: Type.Optional(Type.Literal(true)),
  model: Type.Optional(Type.String()),
  thinking: Type.Optional(Type.String()),
  pinned: Type.Optional(Type.Literal(true)),
  archived: Type.Optional(Type.Literal(true)),
  unread: Type.Optional(Type.Literal(true)),
  icon: Type.Optional(Type.String()),
  parentId: Type.Optional(Type.String()),
  subagent: Type.Optional(SessionSubagent),
  bot: Type.Optional(Type.Object({ id: Type.String(), handle: Type.String(), name: Type.String() })),
  createdBy: Type.Optional(Type.Object({ id: Type.String(), handle: Type.String(), name: Type.String() })),
  /** The Software Factory lane this session leads. Its worker subagents name it through `parentId`, so a list hides
   * the leader and its whole tree the way it hides a bot's chat with what the bot spawned. */
  factoryLane: Type.Optional(Type.String()),
  /** General Chief's one Factory conversation: kept out of ordinary session lists beside the lanes it answers for. */
  factoryChief: Type.Optional(Type.Literal(true)),
  /** The mode an Autonomous session runs in; absent on a session that is not one. */
  autonomousMode: Type.Optional(AutonomousMode),
  goal: Type.Optional(SessionGoal),
  connectors: Type.Optional(Type.Record(Type.String(), Type.Boolean())),
  createdAt: Type.String(),
  updatedAt: Type.String(),
}, { $id: "SessionView" });
export type SessionView = Static<typeof SessionView>;

/** A group's Software Factory defaults: the directory lanes work in or are cut from, the pipeline they start on, the
 * worker pool that picks a machine, and whether each lane gets its own worktree. Absent fields fall back to the
 * group's `cwd` and Factory's own defaults. */
export const SessionGroupFactoryDefaults = Type.Object({
  cwd: Type.Optional(Type.String()),
  pipeline: Type.Optional(Type.String()),
  pool: Type.Optional(Type.String()),
  worktree: Type.Optional(Type.Boolean()),
}, { $id: "SessionGroupFactoryDefaults" });
export type SessionGroupFactoryDefaults = Static<typeof SessionGroupFactoryDefaults>;

const groupDefaults = {
  label: Type.String(),
  cwd: Type.Optional(Type.String()),
  workspaceMode: Type.Optional(Type.Union([Type.Literal("branch"), Type.Literal("worktree")])),
  baseRef: Type.Optional(Type.String()),
  worker: Type.Optional(Type.String()),
  connectors: Type.Optional(Type.Record(Type.String(), Type.Boolean())),
  /** The mode New Session pre-selects for this group, and the mode a Chief of Staff's sessions start in; absent inherits
   * Settings' Autonomous default. */
  autonomousMode: Type.Optional(AutonomousMode),
  /** This group's own answer for how its sessions are supervised; absent inherits Settings → Tools. */
  supervisorMode: Type.Optional(GroupSupervisorMode),
  /** Software Factory defaults for the lanes this group launches; absent uses the group's `cwd` and Factory's own. */
  factory: Type.Optional(SessionGroupFactoryDefaults),
};

/** Creating a group together with the New session defaults it starts with; an
 * empty string leaves a default unset, as PATCH does. */
export const SessionGroupCreateRequest = Type.Object({
  name: Type.String(),
  cwd: Type.Optional(Type.String()),
  worker: Type.Optional(Type.String()),
  workspaceMode: Type.Optional(Type.Union([Type.Literal("branch"), Type.Literal("worktree"), Type.Literal("")])),
  baseRef: Type.Optional(Type.String()),
  autonomousMode: Type.Optional(Type.Union([
    Type.Literal("off"), Type.Literal("autonomous"), Type.Literal(""),
  ])),
  supervisorMode: Type.Optional(Type.Union([
    Type.Literal("auto"), Type.Literal("rules-only"), Type.Literal("off"), Type.Literal(""),
  ])),
  factory: Type.Optional(SessionGroupFactoryDefaults),
}, { $id: "SessionGroupCreateRequest" });
export type SessionGroupCreateRequest = Static<typeof SessionGroupCreateRequest>;

export const SessionGroup = Type.Object({ ...groupDefaults, sessions: Type.Array(SessionView) }, { $id: "SessionGroup" });
export type SessionGroup = Static<typeof SessionGroup>;

export const SessionListLayoutGroup = Type.Object({ ...groupDefaults, ids: Type.Array(Type.String()) }, { $id: "SessionListLayoutGroup" });
export type SessionListLayoutGroup = Static<typeof SessionListLayoutGroup>;

export const SessionListUpdate = Type.Object({
  revision: Type.Number(), groups: Type.Optional(Type.Array(SessionListLayoutGroup)), upserts: Type.Array(SessionView),
}, { $id: "SessionListUpdate" });
export type SessionListUpdate = Static<typeof SessionListUpdate>;

export const SessionList = Type.Object({ revision: Type.Number(), groups: Type.Array(SessionGroup) }, { $id: "SessionList" });
export type SessionList = Static<typeof SessionList>;

export const QuestionnaireOption = Type.Object({
  label: Type.String(), description: Type.String(),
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
}, { $id: "QuestionnaireOption" });
export type QuestionnaireOption = Static<typeof QuestionnaireOption>;

/** How a question takes its answer: options (radios, or checkboxes for a
 * multi-select question), a slider over a numeric range, or a long text. */
export const QuestionnaireInput = Type.Union([
  Type.Literal("options"), Type.Literal("slider"), Type.Literal("text"),
], { $id: "QuestionnaireInput" });
export type QuestionnaireInput = Static<typeof QuestionnaireInput>;

export const QuestionnaireQuestion = Type.Object({
  header: Type.String(), question: Type.String(), multiSelect: Type.Boolean(), options: Type.Array(QuestionnaireOption),
  input: QuestionnaireInput,
  /** The slider's range and step, and what its value counts in. */
  min: Type.Optional(Type.Number()), max: Type.Optional(Type.Number()), step: Type.Optional(Type.Number()),
  unit: Type.Optional(Type.String()),
  /** The long-text field's prompt. */
  placeholder: Type.Optional(Type.String()),
}, { $id: "QuestionnaireQuestion" });
export type QuestionnaireQuestion = Static<typeof QuestionnaireQuestion>;

export const QuestionnaireAnswer = Type.Object({
  header: Type.String(), question: Type.String(), selected: Type.Array(Type.String()), preview: Type.Optional(Type.String()),
}, { $id: "QuestionnaireAnswer" });
export type QuestionnaireAnswer = Static<typeof QuestionnaireAnswer>;

export const QuestionnaireResult = Type.Object({
  cancelled: Type.Boolean(), answers: Type.Array(QuestionnaireAnswer),
  timedOut: Type.Optional(Type.Literal(true)), timeoutMinutes: Type.Optional(Type.Number()),
}, { $id: "QuestionnaireResult" });
export type QuestionnaireResult = Static<typeof QuestionnaireResult>;

/** Where a session's recorded Durable history went between its first and last recorded entry. */
export const SessionTimeSplit = Type.Object({
  workingMs: Type.Number(), toolMs: Type.Number(), waitingMs: Type.Number(), idleMs: Type.Number(),
}, { $id: "SessionTimeSplit" });
export type SessionTimeSplit = Static<typeof SessionTimeSplit>;

export const TranscriptMetrics = Type.Object({
  timestamp: Type.Optional(Type.Number()), completedAt: Type.Optional(Type.Number()), durationMs: Type.Optional(Type.Number()),
  inputTokens: Type.Optional(Type.Number()), outputTokens: Type.Optional(Type.Number()),
  cacheReadTokens: Type.Optional(Type.Number()), cacheWriteTokens: Type.Optional(Type.Number()), costUsd: Type.Optional(Type.Number()),
  /** The request measurements of this message's own model call: the wait to its first token and its output throughput,
   * as `ModelMetric` reports them. Absent on messages whose request HUI measured no first token of. */
  ttftMs: Type.Optional(Type.Number()), tokensPerSecond: Type.Optional(Type.Number()),
}, { $id: "TranscriptMetrics" });
export type TranscriptMetrics = Static<typeof TranscriptMetrics>;

export const SessionError = Type.Object({ error: Type.String() }, { $id: "SessionError" });
export type SessionError = Static<typeof SessionError>;

export const SessionOk = Type.Object({ ok: Type.Literal(true) }, { $id: "SessionOk" });
export type SessionOk = Static<typeof SessionOk>;

export const SessionSearchResult = Type.Object({
  hits: Type.Array(Type.Object({ id: Type.String(), snippet: Type.String(), matches: Type.Number() })),
  unsearched: Type.Array(Type.Object({ worker: Type.String(), error: Type.String() })),
}, { $id: "SessionSearchResult" });
export type SessionSearchResult = Static<typeof SessionSearchResult>;

export const SessionResponse = Type.Object({ session: SessionView }, { $id: "SessionResponse" });
export type SessionResponse = Static<typeof SessionResponse>;

export const SessionPromptResponse = Type.Object({
  ok: Type.Literal(true), duplicate: Type.Optional(Type.Literal(true)),
}, { $id: "SessionPromptResponse" });
export type SessionPromptResponse = Static<typeof SessionPromptResponse>;

export const SessionFastResponse = Type.Object({ fast: Type.Boolean() }, { $id: "SessionFastResponse" });
export type SessionFastResponse = Static<typeof SessionFastResponse>;

export const SessionConnectorsRequest = Type.Object({
  connectors: Type.Record(Type.String(), Type.Boolean()),
}, { $id: "SessionConnectorsRequest" });
export type SessionConnectorsRequest = Static<typeof SessionConnectorsRequest>;

/** Either spelling of the choice: `mode` is the mode control's, `autonomous` the older toggle's, whose `true` means
 * `autonomous`. */
export const SessionAutonomousRequest = Type.Object({
  mode: Type.Optional(AutonomousMode),
  autonomous: Type.Optional(Type.Boolean()),
}, { $id: "SessionAutonomousRequest" });
export type SessionAutonomousRequest = Static<typeof SessionAutonomousRequest>;

export const SessionAutonomousResponse = Type.Object({
  autonomous: Type.Boolean(),
  mode: AutonomousMode,
}, { $id: "SessionAutonomousResponse" });
export type SessionAutonomousResponse = Static<typeof SessionAutonomousResponse>;

export const SessionConnectResponse = Type.Object({ url: Type.String() }, { $id: "SessionConnectResponse" });
export type SessionConnectResponse = Static<typeof SessionConnectResponse>;

export const SessionQueueRequest = Type.Union([
  Type.Object({ operation: Type.Literal("edit"), itemId: Type.String(), text: Type.String() }),
  Type.Object({ operation: Type.Literal("remove"), itemId: Type.String() }),
  Type.Object({ operation: Type.Literal("move"), itemId: Type.String(), toIndex: Type.Number() }),
  Type.Object({ operation: Type.Literal("steer"), itemId: Type.String() }),
], { $id: "SessionQueueRequest" });
export type SessionQueueRequest = Static<typeof SessionQueueRequest>;

export const SessionRecoveryRequest = Type.Union([
  Type.Object({ action: Type.Literal("retry") }),
  Type.Object({ action: Type.Literal("switch"), provider: Type.String(), modelId: Type.String() }),
  Type.Object({ action: Type.Literal("auto_resume"), at: Type.Optional(Type.Number()) }),
  Type.Object({ action: Type.Literal("cancel_auto_resume") }),
  Type.Object({ action: Type.Literal("dismiss") }),
], { $id: "SessionRecoveryRequest" });
export type SessionRecoveryRequest = Static<typeof SessionRecoveryRequest>;

export const SessionStatusUpdate = Type.Object({
  id: Type.String(), status: SessionStatus, unread: Type.Optional(Type.Boolean()), creating: Type.Optional(WorktreeProgress),
  creationError: Type.Optional(Type.String()), title: Type.Optional(Type.String()), progress: Type.Optional(ProgressCard),
}, { $id: "SessionStatusUpdate" });
export type SessionStatusUpdate = Static<typeof SessionStatusUpdate>;

export const SessionStatusStreamFrame = Type.Union([
  Type.Object({ event: Type.Literal("snapshot"), data: Type.Object({ statuses: Type.Array(SessionStatusUpdate) }) }),
  Type.Object({ event: Type.Literal("status"), data: SessionStatusUpdate }),
  Type.Object({ event: Type.Literal("sessions"), data: SessionListUpdate }),
], { $id: "SessionStatusStreamFrame" });
export type SessionStatusStreamFrame = Static<typeof SessionStatusStreamFrame>;

export const sessionRouteSchemas = [
  { method: "GET", path: "/__hui/sessions/events", response: SessionStatusStreamFrame, events: SessionStatusStreamFrame },
  { method: "GET", path: "/__hui/sessions", response: SessionList },
  { method: "GET", path: "/__hui/sessions/search", response: SessionSearchResult },
  { method: "POST", path: "/__hui/sessions", response: SessionResponse },
  { method: "PATCH", path: "/__hui/sessions/:id", response: SessionResponse },
  { method: "DELETE", path: "/__hui/sessions/:id", response: SessionOk },
  { method: "POST", path: "/__hui/session-groups", request: SessionGroupCreateRequest, response: SessionList },
  { method: "PUT", path: "/__hui/session-groups", response: SessionList },
  { method: "PATCH", path: "/__hui/session-groups/:name", response: SessionList },
  { method: "DELETE", path: "/__hui/session-groups/:name", response: SessionList },
];

export const sessionActionRouteSchemas = [
  ...["prompt", "steer", "steer-now", "follow-up"].map((action) => ({ method: "POST", path: `/__hui/sessions/:id/${action}`, response: SessionPromptResponse })),
  ...["continue", "compact", "reload", "abort", "rewind", "resume", "question", "progress"].map((action) => ({ method: "POST", path: `/__hui/sessions/:id/${action}`, response: SessionOk })),
  { method: "DELETE", path: "/__hui/sessions/:id/compact", response: SessionOk },
  { method: "POST", path: "/__hui/sessions/:id/fork", response: SessionResponse },
  { method: "POST", path: "/__hui/sessions/:id/fast", response: SessionFastResponse },
  { method: "POST", path: "/__hui/sessions/:id/connectors", request: SessionConnectorsRequest, response: SessionResponse },
  { method: "POST", path: "/__hui/sessions/:id/autonomous", request: SessionAutonomousRequest, response: SessionAutonomousResponse },
  { method: "POST", path: "/__hui/sessions/:id/queue", request: SessionQueueRequest, response: SessionOk },
  { method: "POST", path: "/__hui/sessions/:id/recovery", request: SessionRecoveryRequest, response: SessionOk },
  { method: "POST", path: "/__hui/sessions/:id/goal", request: SessionGoalRequest, response: SessionResponse },
  { method: "GET", path: "/__hui/sessions/:id/time-split", response: SessionTimeSplit },
];

export const routeSchemas = [...sessionRouteSchemas, ...sessionActionRouteSchemas];
