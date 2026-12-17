/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */
import type { ArtifactSummary } from "./artifacts.ts";
import type { CallRecordLine } from "./calls.ts";
import type { ModelMetric } from "./model-metrics.ts";
import type { QuestionnaireQuestion, SessionStatus, SessionView, SubagentStatus, ThinkingLevel, TranscriptMetrics } from "./sessions.ts";
import type { TaskSuggestion } from "./task-suggestions.ts";
import type { Watcher } from "./watchers.ts";

export type CompactionReason = ("manual") | ("threshold") | ("overflow");

export type ContextUsagePart = { "id": ("system") | ("tools") | ("toolResults") | ("conversation") | ("summary") | ("memory"); "tokens": number; "count"?: number; };

export type QueuedAttachment = { "name": string; "kind": ("image") | ("file"); "mimeType"?: string; };

export type QueuedMessage = { "id": string; "text": string; "mode": "followUp"; "attachments"?: Array<QueuedAttachment>; };

export type RuntimeCommand = { "name": string; "description": string; "source": ("extension") | ("skill") | ("prompt"); };

export type RuntimeCompaction = { "status": ("running") | ("failed") | ("cancelled"); "reason": CompactionReason; "message"?: string; "blocking"?: false; "background"?: true; };

export type RuntimeModel = { "provider": string; "id": string; "name": string; "contextWindow"?: number; "maxTokens"?: number; "thinkingLevels"?: Array<string>; "fast"?: true; };

export type RuntimeQuestion = ({ "id": string; "method": "select"; "title": string; "message"?: string; "options": Array<string>; "timeout"?: number; }) | ({ "id": string; "method": "confirm"; "title": string; "message": string; "timeout"?: number; }) | ({ "id": string; "method": "input"; "title": string; "placeholder"?: string; "timeout"?: number; }) | ({ "id": string; "method": "editor"; "title": string; "prefill"?: string; "timeout"?: number; });

export type RuntimeQueue = { "steering": Array<string>; "followUp": Array<string>; "items"?: Array<QueuedMessage>; };

export type RuntimeRecovery = { "kind": RuntimeRecoveryKind; "phase": ("retrying") | ("paused"); "provider": string; "model"?: string; "message": string; "detail"?: string; "attempt"?: number; "retryAt"?: number; "autoResumeAt"?: number; "suggestedFallback"?: string; };

export type RuntimeRecoveryKind = ("rate_limit") | ("quota") | ("gateway_disconnected") | ("retrying");

export type RuntimeUsage = { "contextTokens": (number) | (null); "contextWindow": number; "percent": (number) | (null); "inputTokens": number; "outputTokens": number; "costUsd": (number) | (null); "sessionCost"?: SessionCostReport; "breakdown"?: Array<ContextUsagePart>; "sessionTotal"?: SessionSpend; };

export type SessionBtwRequest = { "question": string; };

export type SessionClearResponse = { "snapshot": SessionSnapshot; };

export type SessionCommandsResponse = { "commands": Array<RuntimeCommand>; };

export type SessionCostReport = { "usd": number; "source": string; "asOf": number; };

export type SessionEvent = ({ "type": "text"; "delta": string; }) | ({ "type": "thinking"; "delta": string; }) | ({ "type": "tool_start"; "id": string; "name": string; "args"?: unknown; }) | ({ "type": "tool_update"; "id": string; "name": string; "output"?: string; "details"?: unknown; }) | ({ "type": "tool_end"; "id": string; "name": string; "output"?: string; "details"?: unknown; "failed"?: boolean; }) | ({ "type": "queue_update"; "queue": RuntimeQueue; }) | ({ "type": "question"; "question": SessionQuestion; }) | ({ "type": "notice"; "message": string; "level": ("info") | ("warning") | ("error"); "recovery"?: true; }) | ({ "type": "turn_start"; }) | ({ "type": "turn_end"; }) | ({ "type": "compaction_start"; "reason": CompactionReason; "blocking"?: false; "background"?: true; }) | ({ "type": "compaction_end"; "reason": CompactionReason; "outcome": ("done") | ("failed") | ("cancelled"); "willRetry": boolean; "message"?: string; }) | ({ "type": "recovery"; "recovery": (RuntimeRecovery) | (null); }) | ({ "type": "model_metric"; "metric": ModelMetric; }) | ({ "type": "settled"; "historyRefreshed"?: boolean; }) | ({ "type": "error"; "message": string; });

export type SessionModelRequest = { "provider"?: string; "modelId": string; };

export type SessionModelResponse = { "model": (RuntimeModel) | (null); };

export type SessionModelsResponse = { "models": Array<RuntimeModel>; };

export type SessionOpenResponse = { "session": SessionView; "snapshot": SessionSnapshot; "revision"?: number; };

export type SessionQuestion = (RuntimeQuestion) | ({ "id": string; "method": "secret"; "title": string; "message": string; }) | ({ "id": string; "method": "questionnaire"; "title": string; "questions": Array<QuestionnaireQuestion>; });

export type SessionSnapshot = { "transcript": Array<TranscriptEntry>; "status": SessionStatus; "model"?: RuntimeModel; "usage"?: RuntimeUsage; "thinking"?: string; "fast"?: boolean; "autonomous"?: boolean; "queue": RuntimeQueue; "questions": Array<SessionQuestion>; "subagents": Array<SubagentTaskView>; "suggestions"?: Array<TaskSuggestion>; "artifacts"?: Array<ArtifactSummary>; "watchers"?: Array<Watcher>; "compaction"?: RuntimeCompaction; "recovery"?: RuntimeRecovery; "modelMetric"?: ModelMetric; };

export type SessionSpend = { "tokens": number; "usd": (number) | (null); "reported": boolean; "asOf": number; };

export type SessionStreamFrame = ({ "event": "snapshot"; "data": SessionStreamSnapshot; }) | ({ "event": "transcript"; "data": Array<TranscriptEntry>; }) | ({ "event": "status"; "data": { "status": SessionStatus; }; }) | ({ "event": "event"; "data": SessionEvent; }) | ({ "event": "model"; "data": RuntimeModel; }) | ({ "event": "thinking_level"; "data": { "level": string; }; }) | ({ "event": "fast"; "data": { "fast": boolean; }; }) | ({ "event": "autonomous"; "data": { "autonomous": boolean; }; }) | ({ "event": "heartbeat"; "data": Record<string, unknown>; }) | ({ "event": "closed"; "data": Record<string, unknown>; });

export type SessionStreamSnapshot = { "transcript"?: Array<TranscriptEntry>; "status": SessionStatus; "model"?: RuntimeModel; "usage"?: RuntimeUsage; "thinking"?: string; "fast"?: boolean; "autonomous"?: boolean; "queue": RuntimeQueue; "questions": Array<SessionQuestion>; "subagents": Array<SubagentTaskView>; "suggestions"?: Array<TaskSuggestion>; "artifacts"?: Array<ArtifactSummary>; "watchers"?: Array<Watcher>; "compaction"?: RuntimeCompaction; "recovery"?: RuntimeRecovery; "modelMetric"?: ModelMetric; };

export type SessionThinkingRequest = { "level": ThinkingLevel; };

export type SessionThinkingResponse = { "level": (string) | (null); };

export type SideQuestionResult = { "question": string; "answer": string; "model": string; };

export type SubagentStep = { "id": string; "tool": string; "kind": ("read") | ("search") | ("edit") | ("run") | ("think") | ("web") | ("other"); "mark"?: string; "label": string; "detail"?: string; "output"?: string; "state": ("running") | ("done") | ("failed"); "startedAt"?: number; "tookMs"?: number; };

export type SubagentTaskView = { "taskId": string; "sessionId": string; "parentSessionId": string; "title": string; "status": (SubagentStatus) | ("queued"); "startedAt": string; "updatedAt": string; "endedAt"?: string; "summary"?: string; "error"?: string; "model"?: string; "provider"?: string; "costUsd"?: number; "waiting"?: string; "steps"?: Array<SubagentStep>; };

export type TranscriptAttachment = { "name": string; "kind": ("image") | ("file"); "mimeType"?: string; "url"?: string; };

export type TranscriptEntry = ({ "metrics"?: TranscriptMetrics; "model"?: string; "thinkingLevel"?: string; "kind": "message"; "role": ("user") | ("assistant"); "text": string; "entryId"?: string; "attachments"?: Array<TranscriptAttachment>; }) | ({ "metrics"?: TranscriptMetrics; "kind": "call"; "call": string; "bot"?: string; "startedAt": number; "endedAt": number; "summary"?: string; "summaryUnavailable"?: true; "lines": Array<CallRecordLine>; }) | ({ "metrics"?: TranscriptMetrics; "kind": "compaction"; "summary": string; "tokensBefore": number; }) | ({ "metrics"?: TranscriptMetrics; "model"?: string; "thinkingLevel"?: string; "kind": "thinking"; "text": string; }) | ({ "metrics"?: TranscriptMetrics; "model"?: string; "thinkingLevel"?: string; "kind": "tool"; "id": string; "name": string; "args"?: unknown; "output"?: string; "details"?: unknown; "failed"?: boolean; }) | ({ "metrics"?: TranscriptMetrics; "model"?: string; "thinkingLevel"?: string; "kind": "error"; "message": string; });
