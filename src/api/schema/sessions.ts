/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */
import type { SessionPullRequest } from "./github.ts";

export type AutonomousMode = ("off") | ("autonomous");

export type GroupSupervisorMode = ("auto") | ("rules-only") | ("off");

export type JiraStatusCategory = ("new") | ("indeterminate") | ("done");

export type ProgressCard = { "markdown": string; "steps": Array<ProgressStep>; };

export type ProgressStep = { "step": string; "status": ("pending") | ("in_progress") | ("completed"); };

export type QuestionnaireAnswer = { "header": string; "question": string; "selected": Array<string>; "preview"?: string; };

export type QuestionnaireInput = ("options") | ("slider") | ("text");

export type QuestionnaireOption = { "label": string; "description": string; "preview"?: string; "previewHtml"?: string; "previewImage"?: string; "previewVideo"?: string; "previewMermaid"?: string; };

export type QuestionnaireQuestion = { "header": string; "question": string; "multiSelect": boolean; "options": Array<QuestionnaireOption>; "input": QuestionnaireInput; "min"?: number; "max"?: number; "step"?: number; "unit"?: string; "placeholder"?: string; };

export type QuestionnaireResult = { "cancelled": boolean; "answers": Array<QuestionnaireAnswer>; "timedOut"?: true; "timeoutMinutes"?: number; };

export type SessionAutonomousRequest = { "mode"?: AutonomousMode; "autonomous"?: boolean; };

export type SessionAutonomousResponse = { "autonomous": boolean; "mode": AutonomousMode; };

export type SessionConnectResponse = { "url": string; };

export type SessionConnectorsRequest = { "connectors": Record<string, boolean>; };

export type SessionError = { "error": string; };

export type SessionFastResponse = { "fast": boolean; };

export type SessionGoal = { "objective": string; "status": SessionGoalStatus; "createdAt": string; "updatedAt": string; "note"?: string; "continuations": number; "metric"?: SessionGoalMetric; "attempts"?: Array<SessionGoalAttempt>; };

export type SessionGoalAttempt = { "n": number; "hypothesis": string; "value"?: number; "decision": ("baseline") | ("kept") | ("reverted") | ("discarded") | ("running"); "at": string; "note"?: string; "commit"?: string; };

export type SessionGoalMetric = { "label": string; "unit"?: string; "direction": ("lower") | ("higher"); };

export type SessionGoalRequest = ({ "action": "start"; "objective": string; }) | ({ "action": ("pause") | ("resume") | ("clear"); });

export type SessionGoalStatus = ("active") | ("paused") | ("blocked") | ("complete");

export type SessionGroup = { "label": string; "cwd"?: string; "workspaceMode"?: ("branch") | ("worktree"); "baseRef"?: string; "worker"?: string; "connectors"?: Record<string, boolean>; "autonomousMode"?: AutonomousMode; "supervisorMode"?: GroupSupervisorMode; "factory"?: SessionGroupFactoryDefaults; "sessions": Array<SessionView>; };

export type SessionGroupCreateRequest = { "name": string; "cwd"?: string; "worker"?: string; "workspaceMode"?: ("branch") | ("worktree") | (""); "baseRef"?: string; "autonomousMode"?: ("off") | ("autonomous") | (""); "supervisorMode"?: ("auto") | ("rules-only") | ("off") | (""); "factory"?: SessionGroupFactoryDefaults; };

export type SessionGroupFactoryDefaults = { "cwd"?: string; "pipeline"?: string; "pool"?: string; "worktree"?: boolean; };

export type SessionJiraIssue = { "key": string; "url": string; "summary"?: string; "status"?: string; "statusCategory"?: JiraStatusCategory; "issueType"?: string; "description"?: string; };

export type SessionList = { "revision": number; "groups": Array<SessionGroup>; };

export type SessionListLayoutGroup = { "label": string; "cwd"?: string; "workspaceMode"?: ("branch") | ("worktree"); "baseRef"?: string; "worker"?: string; "connectors"?: Record<string, boolean>; "autonomousMode"?: AutonomousMode; "supervisorMode"?: GroupSupervisorMode; "factory"?: SessionGroupFactoryDefaults; "ids": Array<string>; };

export type SessionListUpdate = { "revision": number; "groups"?: Array<SessionListLayoutGroup>; "upserts": Array<SessionView>; };

export type SessionOk = { "ok": true; };

export type SessionPromptResponse = { "ok": true; "duplicate"?: true; };

export type SessionQueueRequest = ({ "operation": "edit"; "itemId": string; "text": string; }) | ({ "operation": "remove"; "itemId": string; }) | ({ "operation": "move"; "itemId": string; "toIndex": number; }) | ({ "operation": "steer"; "itemId": string; });

export type SessionRecoveryRequest = ({ "action": "retry"; }) | ({ "action": "switch"; "provider": string; "modelId": string; }) | ({ "action": "auto_resume"; "at"?: number; }) | ({ "action": "cancel_auto_resume"; }) | ({ "action": "dismiss"; });

export type SessionResponse = { "session": SessionView; };

export type SessionSearchResult = { "hits": Array<{ "id": string; "snippet": string; "matches": number; }>; "unsearched": Array<{ "worker": string; "error": string; }>; };

export type SessionStatus = ("idle") | ("running") | ("waiting") | ("starting") | ("error") | ("reconnecting") | ("disconnected");

export type SessionStatusStreamFrame = ({ "event": "snapshot"; "data": { "statuses": Array<SessionStatusUpdate>; }; }) | ({ "event": "status"; "data": SessionStatusUpdate; }) | ({ "event": "sessions"; "data": SessionListUpdate; });

export type SessionStatusUpdate = { "id": string; "status": SessionStatus; "unread"?: boolean; "creating"?: WorktreeProgress; "creationError"?: string; "title"?: string; "progress"?: ProgressCard; };

export type SessionSubagent = { "taskId": string; "label"?: string; "status": SubagentStatus; "startedAt": string; "updatedAt": string; "endedAt"?: string; "error"?: string; "completionDelivery"?: ("pending") | ("delivered"); "collect"?: true; };

export type SessionTimeSplit = { "workingMs": number; "toolMs": number; "waitingMs": number; "idleMs": number; };

export type SessionView = { "progress"?: ProgressCard; "pullRequests"?: Array<SessionPullRequest>; "jiraIssues"?: Array<SessionJiraIssue>; "id": string; "title": string; "group": string; "cwd": string; "displayCwd": string; "worker"?: { "id": string; "name": string; }; "tool": string; "status": SessionStatus; "creating"?: WorktreeProgress; "creationError"?: string; "initialPrompt"?: string; "runtime"?: { "active": true; "memoryBytes"?: number; "bootDurationMs"?: number; }; "interrupted"?: true; "runFailed"?: true; "question"?: { "id": string; "method": ("select") | ("confirm") | ("input") | ("editor") | ("secret") | ("questionnaire"); "title": string; "options"?: Array<string>; }; "failure"?: string; "background"?: true; "model"?: string; "thinking"?: string; "pinned"?: true; "archived"?: true; "unread"?: true; "icon"?: string; "parentId"?: string; "subagent"?: SessionSubagent; "bot"?: { "id": string; "handle": string; "name": string; }; "createdBy"?: { "id": string; "handle": string; "name": string; }; "factoryLane"?: string; "factoryChief"?: true; "autonomousMode"?: AutonomousMode; "goal"?: SessionGoal; "connectors"?: Record<string, boolean>; "createdAt": string; "updatedAt": string; };

export type SubagentStatus = ("starting") | ("running") | ("completed") | ("failed") | ("cancelled") | ("timed_out") | ("interrupted");

export type ThinkingLevel = ("off") | ("minimal") | ("low") | ("medium") | ("high") | ("xhigh") | ("max") | ("ultra");

export type TranscriptMetrics = { "timestamp"?: number; "completedAt"?: number; "durationMs"?: number; "inputTokens"?: number; "outputTokens"?: number; "cacheReadTokens"?: number; "cacheWriteTokens"?: number; "costUsd"?: number; "ttftMs"?: number; "tokensPerSecond"?: number; };

export type WorktreeProgress = { "phase": ("naming") | ("preparing") | ("checkout") | ("filtering") | ("finalizing"); "percent"?: number; "completed"?: number; "total"?: number; };
