/** Public session streams, transcripts, runtime catalogs, model and thinking actions, and side question responses. */
import { Type, type Static } from "typebox";
import { QuestionnaireQuestion, SessionConnectResponse, SessionStatus, SessionView, SubagentStatus, TranscriptMetrics, ThinkingLevel } from "./sessions.ts";
import { CallRecord } from "./calls.ts";
import { TaskSuggestion } from "./task-suggestions.ts";
import { ArtifactSummary } from "./artifacts.ts";
import { Watcher } from "./watchers.ts";
import { ModelMetric } from "./model-metrics.ts";

export const TranscriptAttachment = Type.Object({
  name: Type.String(), kind: Type.Union([Type.Literal("image"), Type.Literal("file")]), mimeType: Type.Optional(Type.String()), url: Type.Optional(Type.String()),
}, { $id: "TranscriptAttachment" });
export type TranscriptAttachment = Static<typeof TranscriptAttachment>;

const metrics = { metrics: Type.Optional(TranscriptMetrics) };

/** Which model answered and with how much effort, on the entries an assistant message produced: its answer, the
 * reasoning and calls it carried and the error it stopped on. A user message carries neither, and so does an entry
 * from a runtime that could not attribute it. */
const attribution = { model: Type.Optional(Type.String()), thinkingLevel: Type.Optional(Type.String()) };

export const TranscriptEntry = Type.Union([
  Type.Object({
    ...metrics, ...attribution, kind: Type.Literal("message"), role: Type.Union([Type.Literal("user"), Type.Literal("assistant")]), text: Type.String(),
    entryId: Type.Optional(Type.String()), attachments: Type.Optional(Type.Immutable(Type.Array(TranscriptAttachment))),
  }),
  Type.Object({ ...metrics, kind: Type.Literal("call"), ...CallRecord.properties }),
  Type.Object({ ...metrics, kind: Type.Literal("compaction"), summary: Type.String(), tokensBefore: Type.Number() }),
  Type.Object({ ...metrics, ...attribution, kind: Type.Literal("thinking"), text: Type.String() }),
  Type.Object({
    ...metrics, ...attribution, kind: Type.Literal("tool"), id: Type.String(), name: Type.String(), args: Type.Optional(Type.Unknown()),
    output: Type.Optional(Type.String()), details: Type.Optional(Type.Unknown()), failed: Type.Optional(Type.Boolean()),
  }),
  Type.Object({ ...metrics, ...attribution, kind: Type.Literal("error"), message: Type.String() }),
], { $id: "TranscriptEntry" });
export type TranscriptEntry = Static<typeof TranscriptEntry>;

export const RuntimeModel = Type.Object({
  provider: Type.String(), id: Type.String(), name: Type.String(), contextWindow: Type.Optional(Type.Number()), maxTokens: Type.Optional(Type.Number()),
  thinkingLevels: Type.Optional(Type.Immutable(Type.Array(Type.String()))), fast: Type.Optional(Type.Literal(true)),
}, { $id: "RuntimeModel" });
export type RuntimeModel = Static<typeof RuntimeModel>;

export const RuntimeCommand = Type.Object({
  name: Type.String(), description: Type.String(), source: Type.Union([Type.Literal("extension"), Type.Literal("skill"), Type.Literal("prompt")]),
}, { $id: "RuntimeCommand" });
export type RuntimeCommand = Static<typeof RuntimeCommand>;

/** A cost an extension reported for the whole session, from a source the runtime cannot see itself. */
export const SessionCostReport = Type.Object({
  usd: Type.Number(), source: Type.String(), asOf: Type.Number(),
}, { $id: "SessionCostReport" });
export type SessionCostReport = Static<typeof SessionCostReport>;

/** One kind of content a context holds, as the runtime estimated it: the system prompt, the tool definitions, the
 * conversation, the summaries compaction left, or a chat whose memory replaces its history with one view. `count` is how
 * many tools or messages it covers. */
export const ContextUsagePart = Type.Object({
  id: Type.Union([Type.Literal("system"), Type.Literal("tools"), Type.Literal("toolResults"), Type.Literal("conversation"), Type.Literal("summary"), Type.Literal("memory")]),
  tokens: Type.Number(), count: Type.Optional(Type.Number()),
}, { $id: "ContextUsagePart" });
export type ContextUsagePart = Static<typeof ContextUsagePart>;

/** Everything one conversation's model calls cost, as Durable's ledger records it: the runs, each compaction summary and
 * every tool-side call. `usd` is null when no call carried a price, and `reported` is false while the ledger holds no
 * call at all. */
export const SessionSpend = Type.Object({
  tokens: Type.Number(), usd: Type.Union([Type.Number(), Type.Null()]), reported: Type.Boolean(), asOf: Type.Number(),
}, { $id: "SessionSpend" });
export type SessionSpend = Static<typeof SessionSpend>;

export const RuntimeUsage = Type.Object({
  contextTokens: Type.Union([Type.Number(), Type.Null()]), contextWindow: Type.Number(), percent: Type.Union([Type.Number(), Type.Null()]),
  inputTokens: Type.Number(), outputTokens: Type.Number(), costUsd: Type.Union([Type.Number(), Type.Null()]),
  sessionCost: Type.Optional(SessionCostReport),
  breakdown: Type.Optional(Type.Immutable(Type.Array(ContextUsagePart))),
  sessionTotal: Type.Optional(SessionSpend),
}, { $id: "RuntimeUsage" });
export type RuntimeUsage = Static<typeof RuntimeUsage>;

/** What a queued message carries besides its text: the name and kind of each attachment, so a row can draw it. The
 * bytes and a file's path stay in the gateway. */
export const QueuedAttachment = Type.Object({
  name: Type.String(), kind: Type.Union([Type.Literal("image"), Type.Literal("file")]), mimeType: Type.Optional(Type.String()),
}, { $id: "QueuedAttachment" });
export type QueuedAttachment = Static<typeof QueuedAttachment>;

export const QueuedMessage = Type.Object({
  id: Type.String(), text: Type.String(), mode: Type.Literal("followUp"),
  attachments: Type.Optional(Type.Immutable(Type.Array(QueuedAttachment))),
}, { $id: "QueuedMessage" });
export type QueuedMessage = Static<typeof QueuedMessage>;

export const RuntimeQueue = Type.Object({
  steering: Type.Immutable(Type.Array(Type.String())), followUp: Type.Immutable(Type.Array(Type.String())),
  items: Type.Optional(Type.Immutable(Type.Array(QueuedMessage))),
}, { $id: "RuntimeQueue" });
export type RuntimeQueue = Static<typeof RuntimeQueue>;

const timeout = { timeout: Type.Optional(Type.Number()) };

export const RuntimeQuestion = Type.Union([
  Type.Object({ id: Type.String(), method: Type.Literal("select"), title: Type.String(), message: Type.Optional(Type.String()), options: Type.Immutable(Type.Array(Type.String())), ...timeout }),
  Type.Object({ id: Type.String(), method: Type.Literal("confirm"), title: Type.String(), message: Type.String(), ...timeout }),
  Type.Object({ id: Type.String(), method: Type.Literal("input"), title: Type.String(), placeholder: Type.Optional(Type.String()), ...timeout }),
  Type.Object({ id: Type.String(), method: Type.Literal("editor"), title: Type.String(), prefill: Type.Optional(Type.String()), ...timeout }),
], { $id: "RuntimeQuestion" });
export type RuntimeQuestion = Static<typeof RuntimeQuestion>;

export const SessionQuestion = Type.Union([
  RuntimeQuestion,
  Type.Object({ id: Type.String(), method: Type.Literal("secret"), title: Type.String(), message: Type.String() }),
  Type.Object({ id: Type.String(), method: Type.Literal("questionnaire"), title: Type.String(), questions: Type.Array(QuestionnaireQuestion) }),
], { $id: "SessionQuestion" });
export type SessionQuestion = Static<typeof SessionQuestion>;

export const CompactionReason = Type.Union([Type.Literal("manual"), Type.Literal("threshold"), Type.Literal("overflow")], { $id: "CompactionReason" });
export type CompactionReason = Static<typeof CompactionReason>;

const compactionMode = { blocking: Type.Optional(Type.Literal(false)), background: Type.Optional(Type.Literal(true)) };

export const RuntimeCompaction = Type.Object({
  status: Type.Union([Type.Literal("running"), Type.Literal("failed"), Type.Literal("cancelled")]), reason: CompactionReason,
  message: Type.Optional(Type.String()), ...compactionMode,
}, { $id: "RuntimeCompaction" });
export type RuntimeCompaction = Static<typeof RuntimeCompaction>;

export const RuntimeRecoveryKind = Type.Union([
  Type.Literal("rate_limit"), Type.Literal("quota"), Type.Literal("gateway_disconnected"), Type.Literal("retrying"),
], { $id: "RuntimeRecoveryKind" });
export type RuntimeRecoveryKind = Static<typeof RuntimeRecoveryKind>;

export const RuntimeRecovery = Type.Object({
  kind: RuntimeRecoveryKind,
  phase: Type.Union([Type.Literal("retrying"), Type.Literal("paused")]),
  provider: Type.String(),
  model: Type.Optional(Type.String()),
  message: Type.String(),
  detail: Type.Optional(Type.String()),
  attempt: Type.Optional(Type.Number()),
  retryAt: Type.Optional(Type.Number()),
  autoResumeAt: Type.Optional(Type.Number()),
  suggestedFallback: Type.Optional(Type.String()),
}, { $id: "RuntimeRecovery" });
export type RuntimeRecovery = Static<typeof RuntimeRecovery>;

/** One tool call of a helper, as its Agent Monitor card draws it: bounded words and an output preview for the step
 * info card. Everything is absent when it is unknown, never an empty string or a zero. */
export const SubagentStep = Type.Object({
  id: Type.String(),
  tool: Type.String(),
  kind: Type.Union([
    Type.Literal("read"), Type.Literal("search"), Type.Literal("edit"), Type.Literal("run"),
    Type.Literal("think"), Type.Literal("web"), Type.Literal("other"),
  ]),
  mark: Type.Optional(Type.String()),
  label: Type.String(),
  detail: Type.Optional(Type.String()),
  output: Type.Optional(Type.String()),
  state: Type.Union([Type.Literal("running"), Type.Literal("done"), Type.Literal("failed")]),
  startedAt: Type.Optional(Type.Number()),
  tookMs: Type.Optional(Type.Number()),
}, { $id: "SubagentStep" });
export type SubagentStep = Static<typeof SubagentStep>;

export const SubagentTaskView = Type.Object({
  taskId: Type.String(), sessionId: Type.String(), parentSessionId: Type.String(), title: Type.String(),
  status: Type.Union([SubagentStatus, Type.Literal("queued")]), startedAt: Type.String(), updatedAt: Type.String(),
  endedAt: Type.Optional(Type.String()), summary: Type.Optional(Type.String()), error: Type.Optional(Type.String()),
  /** Live gateway-memory facts from the child's own session stream; absent when unknown, never persisted. */
  model: Type.Optional(Type.String()), provider: Type.Optional(Type.String()), costUsd: Type.Optional(Type.Number()), waiting: Type.Optional(Type.String()),
  steps: Type.Optional(Type.Immutable(Type.Array(SubagentStep))),
}, { $id: "SubagentTaskView" });
export type SubagentTaskView = Static<typeof SubagentTaskView>;

export const SessionSnapshot = Type.Object({
  transcript: Type.Immutable(Type.Array(TranscriptEntry)),
  status: SessionStatus,
  model: Type.Optional(RuntimeModel),
  usage: Type.Optional(RuntimeUsage),
  thinking: Type.Optional(Type.String()),
  fast: Type.Optional(Type.Boolean()),
  autonomous: Type.Optional(Type.Boolean()),
  queue: RuntimeQueue,
  questions: Type.Immutable(Type.Array(SessionQuestion)),
  subagents: Type.Immutable(Type.Array(SubagentTaskView)),
  suggestions: Type.Optional(Type.Immutable(Type.Array(TaskSuggestion))),
  artifacts: Type.Optional(Type.Immutable(Type.Array(ArtifactSummary))),
  watchers: Type.Optional(Type.Immutable(Type.Array(Watcher))),
  compaction: Type.Optional(RuntimeCompaction),
  recovery: Type.Optional(RuntimeRecovery),
  /** The session's latest measured model request; absent when it has measured none, never an empty object. */
  modelMetric: Type.Optional(ModelMetric),
}, { $id: "SessionSnapshot" });
export type SessionSnapshot = Static<typeof SessionSnapshot>;

const toolCall = { id: Type.String(), name: Type.String() };

export const SessionEvent = Type.Union([
  Type.Object({ type: Type.Literal("text"), delta: Type.String() }),
  Type.Object({ type: Type.Literal("thinking"), delta: Type.String() }),
  Type.Object({ type: Type.Literal("tool_start"), ...toolCall, args: Type.Optional(Type.Unknown()) }),
  Type.Object({ type: Type.Literal("tool_update"), ...toolCall, output: Type.Optional(Type.String()), details: Type.Optional(Type.Unknown()) }),
  Type.Object({
    type: Type.Literal("tool_end"), ...toolCall, output: Type.Optional(Type.String()), details: Type.Optional(Type.Unknown()), failed: Type.Optional(Type.Boolean()),
  }),
  Type.Object({ type: Type.Literal("queue_update"), queue: RuntimeQueue }),
  Type.Object({ type: Type.Literal("question"), question: SessionQuestion }),
  Type.Object({ type: Type.Literal("notice"), message: Type.String(), level: Type.Union([Type.Literal("info"), Type.Literal("warning"), Type.Literal("error")]), recovery: Type.Optional(Type.Literal(true)) }),
  Type.Object({ type: Type.Literal("turn_start") }),
  Type.Object({ type: Type.Literal("turn_end") }),
  Type.Object({ type: Type.Literal("compaction_start"), reason: CompactionReason, ...compactionMode }),
  Type.Object({
    type: Type.Literal("compaction_end"), reason: CompactionReason,
    outcome: Type.Union([Type.Literal("done"), Type.Literal("failed"), Type.Literal("cancelled")]), willRetry: Type.Boolean(), message: Type.Optional(Type.String()),
  }),
  Type.Object({ type: Type.Literal("recovery"), recovery: Type.Union([RuntimeRecovery, Type.Null()]) }),
  Type.Object({ type: Type.Literal("model_metric"), metric: ModelMetric }),
  Type.Object({ type: Type.Literal("settled"), historyRefreshed: Type.Optional(Type.Boolean()) }),
  Type.Object({ type: Type.Literal("error"), message: Type.String() }),
], { $id: "SessionEvent" });
export type SessionEvent = Static<typeof SessionEvent>;

export const SessionStreamSnapshot = Type.Object({
  ...SessionSnapshot.properties, transcript: Type.Optional(SessionSnapshot.properties.transcript),
}, { $id: "SessionStreamSnapshot" });
export type SessionStreamSnapshot = Static<typeof SessionStreamSnapshot>;

export const SessionStreamFrame = Type.Union([
  Type.Object({ event: Type.Literal("snapshot"), data: SessionStreamSnapshot }),
  Type.Object({ event: Type.Literal("transcript"), data: Type.Array(TranscriptEntry) }),
  Type.Object({ event: Type.Literal("status"), data: Type.Object({ status: SessionStatus }) }),
  Type.Object({ event: Type.Literal("event"), data: SessionEvent }),
  Type.Object({ event: Type.Literal("model"), data: RuntimeModel }),
  Type.Object({ event: Type.Literal("thinking_level"), data: Type.Object({ level: Type.String() }) }),
  Type.Object({ event: Type.Literal("fast"), data: Type.Object({ fast: Type.Boolean() }) }),
  Type.Object({ event: Type.Literal("autonomous"), data: Type.Object({ autonomous: Type.Boolean() }) }),
  Type.Object({ event: Type.Literal("heartbeat"), data: Type.Object({}) }),
  Type.Object({ event: Type.Literal("closed"), data: Type.Object({}) }),
], { $id: "SessionStreamFrame" });
export type SessionStreamFrame = Static<typeof SessionStreamFrame>;

export const SessionOpenResponse = Type.Object({
  session: SessionView, snapshot: SessionSnapshot, revision: Type.Optional(Type.Number()),
}, { $id: "SessionOpenResponse" });
export type SessionOpenResponse = Static<typeof SessionOpenResponse>;

export const SessionClearResponse = Type.Object({ snapshot: SessionSnapshot }, { $id: "SessionClearResponse" });
export type SessionClearResponse = Static<typeof SessionClearResponse>;

export const SessionModelsResponse = Type.Object({ models: Type.Immutable(Type.Array(RuntimeModel)) }, { $id: "SessionModelsResponse" });
export type SessionModelsResponse = Static<typeof SessionModelsResponse>;

export const SessionCommandsResponse = Type.Object({ commands: Type.Immutable(Type.Array(RuntimeCommand)) }, { $id: "SessionCommandsResponse" });
export type SessionCommandsResponse = Static<typeof SessionCommandsResponse>;

export const SessionModelRequest = Type.Object({ provider: Type.Optional(Type.String()), modelId: Type.String() }, { $id: "SessionModelRequest" });
export type SessionModelRequest = Static<typeof SessionModelRequest>;

export const SessionModelResponse = Type.Object({ model: Type.Union([RuntimeModel, Type.Null()]) }, { $id: "SessionModelResponse" });
export type SessionModelResponse = Static<typeof SessionModelResponse>;

export const SessionThinkingRequest = Type.Object({ level: ThinkingLevel }, { $id: "SessionThinkingRequest" });
export type SessionThinkingRequest = Static<typeof SessionThinkingRequest>;

export const SessionThinkingResponse = Type.Object({ level: Type.Union([Type.String(), Type.Null()]) }, { $id: "SessionThinkingResponse" });
export type SessionThinkingResponse = Static<typeof SessionThinkingResponse>;

export const SessionBtwRequest = Type.Object({ question: Type.String() }, { $id: "SessionBtwRequest" });
export type SessionBtwRequest = Static<typeof SessionBtwRequest>;

export const SideQuestionResult = Type.Object({ question: Type.String(), answer: Type.String(), model: Type.String() }, { $id: "SideQuestionResult" });
export type SideQuestionResult = Static<typeof SideQuestionResult>;

export const routeSchemas = [
  { method: "GET", path: "/__hui/sessions/:id/models", response: SessionModelsResponse },
  { method: "GET", path: "/__hui/sessions/:id/commands", response: SessionCommandsResponse },
  { method: "POST", path: "/__hui/sessions/:id/model", request: SessionModelRequest, response: SessionModelResponse },
  { method: "GET", path: "/__hui/sessions/:id/thinking", response: SessionThinkingResponse },
  { method: "POST", path: "/__hui/sessions/:id/thinking", request: SessionThinkingRequest, response: SessionThinkingResponse },
  { method: "POST", path: "/__hui/sessions/:id/btw", request: SessionBtwRequest, response: SideQuestionResult },
  { method: "GET", path: "/__hui/sessions/:id/events", response: SessionStreamFrame, events: SessionStreamFrame },
  { method: "POST", path: "/__hui/sessions/:id/open", response: SessionOpenResponse },
  { method: "POST", path: "/__hui/sessions/:id/clear", response: SessionClearResponse },
  { method: "POST", path: "/__hui/sessions/:id/connect", response: SessionConnectResponse, events: SessionStreamFrame },
];
