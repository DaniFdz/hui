/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */

export type FactoryAnswerDecisionRequest = { "answers"?: Array<FactoryDecisionAnswerEntry>; "optionId"?: string; "text"?: string; "requestId"?: string; };

export type FactoryAnswerDecisionResponse = { "decision": FactoryDecision; "lane": FactoryLane; "delivery"?: FactoryDecisionAnswerDelivery; "action"?: FactoryDecisionActionOutcome; };

export type FactoryArtifact = { "id": string; "laneId": string; "stageId"?: string; "kind": ("plan") | ("diff") | ("screenshot") | ("test-report") | ("review") | ("pr") | ("preview") | ("note"); "label": string; "path"?: string; "href"?: string; "content"?: string; "createdAt": string; };

export type FactoryAssignFollowupRequest = { "lane"?: string; "pipeline"?: string; "pool"?: string; };

export type FactoryChiefContext = { "revision": number; "lanes": Array<FactoryChiefLaneDigest>; "decisions": { "open": number; "cards": Array<FactoryChiefDecisionDigest>; }; "memory": Array<FactoryChiefMemoryDigest>; "text": string; };

export type FactoryChiefDecisionDigest = { "id": string; "laneId": string; "stage": string; "kind": ("approval") | ("review") | ("escalation") | ("question"); "priority": number; "loop": number; "headline": string; };

export type FactoryChiefLaneDigest = { "id": string; "title": string; "group": string; "repo": string; "status": FactoryLaneStatus; "stage"?: string; "waitingDecisionId"?: string; "loop": number; };

export type FactoryChiefMemoryDigest = { "repo": string; "bytes": number; "updatedAt"?: string; "head": string; };

export type FactoryChiefResponse = { "sessionId": string; "created": boolean; "context": FactoryChiefContext; };

export type FactoryCloseLaneRequest = { "force"?: boolean; };

export type FactoryCloseLaneResponse = { "lane": FactoryLane; "cleanup"?: FactoryWorktreeCleanup; };

export type FactoryContextPart = { "id": string; "label": string; "tokens": number; };

export type FactoryCounts = { "lanes": number; "running": number; "waitingDecision": number; "paused": number; "openDecisions": number; "completed": number; "failed": number; "closed": number; };

export type FactoryCreateLaneRequest = { "title"?: string; "prompt"?: string; "cwd"?: string; "draftId"?: string; "suggestion"?: FactoryLaneSuggestion; "group"?: string; "pipeline"?: string; "workerPool"?: string; "worker"?: string; "worktree"?: boolean; "branchName"?: string; "baseRef"?: string; };

export type FactoryCrewContextWindow = { "used": number; "window": number; };

export type FactoryCrewLane = { "id": string; "title": string; "group": string; "status": FactoryLaneStatus; "leader": FactoryCrewLeader; "subagents": Array<FactoryCrewSubagent>; "memory"?: FactoryCrewMemory; };

export type FactoryCrewLeader = { "id": string; "laneId": string; "title": string; "group": string; "status": FactoryLaneStatus; "stage"?: string; "label"?: string; "worker"?: string; "sessionId"?: string; "visits": number; "timeMs": number; "elapsedMs"?: number; "memory"?: FactoryCrewMemory; "context"?: FactoryCrewContextWindow; };

export type FactoryCrewMemory = { "repo": string; "bytes": number; "updatedAt"?: string; };

export type FactoryCrewResponse = { "lanes": Array<FactoryCrewLane>; "counts": { "lanes": number; "subagents": number; "running": number; }; };

export type FactoryCrewSubagent = { "id": string; "laneId": string; "stage": string; "role": string; "attempt": number; "visits": number; "route"?: string; "model"?: string; "label"?: string; "brief"?: string; "returned"?: string; "sessionId"?: string; "status": ("pending") | ("running") | ("waiting_decision") | ("passed") | ("failed"); "elapsedMs"?: number; "context"?: FactoryCrewContextWindow; };

export type FactoryDecision = { "id": string; "laneId": string; "stageId": string; "loop": number; "kind": ("approval") | ("review") | ("escalation") | ("question"); "priority": number; "risk"?: FactoryDecisionRisk; "type"?: string; "agent"?: string; "model"?: string; "reasoning"?: string; "bodyLabel"?: string; "body"?: string; "format"?: ("text") | ("code"); "files"?: Array<FactoryReviewFile>; "header": FactoryDecisionHeader; "impact": FactoryDecisionImpact; "whatChanged": string; "whyBlocked": string; "recommendation": string; "preview"?: string; "previewHtml"?: string; "previewImage"?: string; "previewVideo"?: string; "previewMermaid"?: string; "questions": Array<FactoryDecisionQuestion>; "options": Array<FactoryDecisionOption>; "freeText"?: boolean; "status": ("open") | ("answered") | ("dismissed"); "answer"?: FactoryDecisionAnswer; "createdAt": string; "answeredAt"?: string; };

export type FactoryDecisionActionOutcome = { "action": ("mark-ready") | ("merge"); "ok": boolean; "prUrl"?: string; "pullRequest"?: string; "state"?: string; "draft"?: boolean; "merged"?: boolean; "error"?: string; };

export type FactoryDecisionAnswer = { "answers"?: Array<FactoryDecisionAnswerEntry>; "optionId"?: string; "text"?: string; "answeredAt": string; "requestId"?: string; };

export type FactoryDecisionAnswerDelivery = { "delivered": boolean; "sessionId"?: string; "error"?: string; };

export type FactoryDecisionAnswerEntry = { "header": string; "selected": Array<string>; "custom"?: string; };

export type FactoryDecisionHeader = { "project": string; "lane": string; "stage": string; "loop": number; };

export type FactoryDecisionImpact = { "headline": string; "detail": string; };

export type FactoryDecisionListResponse = { "decisions": Array<FactoryDecision>; };

export type FactoryDecisionOption = { "id": string; "label": string; "description"?: string; "consequence"?: string; "recommended"?: boolean; "action"?: ("mark-ready") | ("merge"); "preview"?: string; "previewHtml"?: string; "previewImage"?: string; "previewVideo"?: string; "previewMermaid"?: string; "metrics"?: Record<string, (string) | (number)>; "diffSize"?: string; "openRisk"?: string; "artifactIds"?: Array<string>; };

export type FactoryDecisionQuestion = { "header": string; "question": string; "multiSelect": boolean; "options": Array<FactoryQuestionOption>; "input": FactoryDecisionQuestionInput; "min"?: number; "max"?: number; "step"?: number; "unit"?: string; "placeholder"?: string; };

export type FactoryDecisionQuestionInput = ("options") | ("slider") | ("text");

export type FactoryDecisionRisk = ("high") | ("medium") | ("low");

export type FactoryDraft = { "id": string; "title": string; "spec": string; "group": string; "pipeline"?: string; "pool"?: string; "status": ("pending") | ("claimed") | ("dismissed"); "sourceSessionId"?: string; "createdAt": string; "updatedAt": string; "claimedAt"?: string; "dismissedAt"?: string; };

export type FactoryDraftResponse = { "draft": FactoryDraft; };

export type FactoryDraftSpecRequest = { "sessionId": string; };

export type FactoryDraftSpecResponse = { "title": string; "spec": string; "group"?: string; };

export type FactoryDraftSummary = { "id": string; "title": string; "preview": string; "group": string; "pipeline"?: string; "pool"?: string; "sourceSessionId"?: string; "createdAt": string; };

export type FactoryError = { "error": string; "code"?: string; "risks"?: Array<string>; "worktree"?: FactoryWorktreeInspection; };

export type FactoryFollowup = { "id": string; "laneId": string; "group": string; "title": string; "problem": string; "fix"?: string; "severity": string; "files": Array<string>; "promoted": boolean; "status": ("open") | ("promoted") | ("dismissed"); "createdAt": string; "promotedAt"?: string; "promotedTo"?: string; "promoteRequestId"?: string; "assignedTo"?: string; "assignedAt"?: string; };

export type FactoryFollowupAssignResponse = { "followup": FactoryFollowup; "lane"?: FactoryLane; };

export type FactoryFollowupEntry = { "id": string; "laneId": string; "laneTitle": string; "group": string; "stage"?: string; "title": string; "problem": string; "fix"?: string; "severity": string; "files": Array<string>; "status": ("open") | ("promoted") | ("dismissed"); "promoted": boolean; "promotedAt"?: string; "promotedTo"?: string; "assignedTo"?: string; "createdAt": string; };

export type FactoryFollowupListResponse = { "followups": Array<FactoryFollowupEntry>; };

export type FactoryFollowupResponse = { "followup": FactoryFollowup; };

export type FactoryLane = { "id": string; "title": string; "prompt": string; "group": string; "repoDir": string; "cwd": string; "pipeline": FactoryPipeline; "status": FactoryLaneStatus; "working"?: boolean; "waitingOn"?: string; "lastActivityAt"?: string; "currentStageId"?: string; "stageRuns": Array<FactoryStageRun>; "loopEvents": Array<FactoryLoopEvent>; "loopCounts": Record<string, number>; "verdicts": Array<FactoryVerdict>; "stageVisits": Record<string, number>; "stageTimeMs": Record<string, number>; "transitions": Array<FactoryTransition>; "currentStageStartedAt"?: string; "waitingDecisionId"?: string; "leaderSessionId"?: string; "pausedAt"?: string; "launch"?: FactoryLaneLaunch; "worker"?: string; "workerPool"?: string; "worktree"?: FactoryWorktreeRef; "costUsd"?: number; "leaderCostUsd"?: number; "subagentCostUsd"?: number; "totalTokens"?: number; "totalInputTokens"?: number; "totalOutputTokens"?: number; "totalCacheReadTokens"?: number; "totalCacheWriteTokens"?: number; "createdAt": string; "updatedAt": string; "closedAt"?: string; "failure"?: string; };

export type FactoryLaneCreateResponse = { "lane": FactoryLane; "decisions": Array<FactoryDecision>; "artifacts": Array<FactoryArtifact>; "draft"?: FactoryDraft; };

export type FactoryLaneLaunch = { "worker"?: string; "worktree": boolean; "baseRef"?: string; "branchName"?: string; };

export type FactoryLaneListResponse = { "lanes": Array<FactoryLaneSummary>; };

export type FactoryLaneResponse = { "lane": FactoryLane; "decisions": Array<FactoryDecision>; "artifacts": Array<FactoryArtifact>; };

export type FactoryLaneStatus = ("queued") | ("running") | ("waiting_decision") | ("blocked") | ("paused") | ("completed") | ("failed") | ("closed");

export type FactoryLaneSteerResponse = { "lane": FactoryLane; "queued": boolean; };

export type FactoryLaneSuggestion = { "sessionId": string; "id": string; };

export type FactoryLaneSummary = { "id": string; "title": string; "group": string; "repoDir": string; "cwd": string; "pipelineName": string; "status": FactoryLaneStatus; "working"?: boolean; "waitingOn"?: string; "lastActivityAt"?: string; "currentStageId"?: string; "stageCount": number; "loopCount": number; "stageVisits": Record<string, number>; "stageTimeMs": Record<string, number>; "transitions": Array<FactoryTransition>; "timeline"?: Array<FactoryLaneTimelineBlock>; "currentStageStartedAt"?: string; "worker"?: string; "workerPool"?: string; "worktree"?: FactoryWorktreeRef; "costUsd"?: number; "leaderCostUsd"?: number; "subagentCostUsd"?: number; "totalTokens"?: number; "totalInputTokens"?: number; "totalOutputTokens"?: number; "totalCacheReadTokens"?: number; "totalCacheWriteTokens"?: number; "waitingDecisionId"?: string; "leaderSessionId"?: string; "pausedAt"?: string; "createdAt": string; "updatedAt": string; "closedAt"?: string; };

export type FactoryLaneTakeoverRequest = { "sessionId"?: string; };

export type FactoryLaneTakeoverResponse = { "lane": FactoryLane; "sessionId": string; "target": FactorySessionTarget; };

export type FactoryLaneTimelineBlock = { "id": string; "stageId": string; "role": string; "route"?: string; "model"?: string; "attempt": number; "status": ("pending") | ("running") | ("waiting_decision") | ("passed") | ("failed"); "startedAt"?: string; "endedAt"?: string; "durationMs"?: number; "summary"?: string; "decisionId"?: string; };

export type FactoryLaneWorker = { "id": string; "title": string; "status": string; "updatedAt"?: string; };

export type FactoryLaneWorkersResponse = { "workers": Array<FactoryLaneWorker>; };

export type FactoryLoopEvent = { "id": string; "laneId": string; "fromStageId": string; "toStageId": string; "reason": string; "attempt": number; "createdAt": string; };

export type FactoryNodeManifest = { "node": string; "attempt": number; "status": ("ok") | ("failed") | ("blocked"); "summary": string; "artifacts": Array<string>; "checks": Array<FactoryNodeManifestCheck>; "findings": Array<FactoryNodeManifestFinding>; "blocked_by"?: string; "escalations": Array<FactoryNodeManifestEscalation>; "followups": Array<FactoryNodeManifestFollowup>; "memory_notes": Array<string>; };

export type FactoryNodeManifestCheck = { "cmd": string; "exit": number; "ref"?: string; };

export type FactoryNodeManifestEscalation = { "tier": number; "reason": string; "proposed_resolution": string; };

export type FactoryNodeManifestFinding = { "severity": ("blocking") | ("nit"); "title": string; "files": Array<string>; };

export type FactoryNodeManifestFollowup = { "title": string; "problem": string; "fix"?: string; "severity": string; "files": Array<string>; };

export type FactoryOutcomePipeline = { "pipeline": string; "lanes": number; "loopBacks": number; "loopBacksPerLane"?: number; "escalations": number; "escalatedLanes": number; "escalationRate"?: number; "verifyAttempts": number; "verifyFailed": number; "verifyRedRate"?: number; "shepherdRounds": number; "arenaWinners": number; "arenaSplits": number; "timeMs": number; "costUsd": number; "stages": Array<FactoryOutcomeStage>; };

export type FactoryOutcomeStage = { "stageId": string; "attempts": number; "passed": number; "failed": number; "failedRate"?: number; "loopBacks": number; "timeMs": number; "costUsd": number; };

export type FactoryOutcomesResponse = { "lanes": number; "loopBacks": number; "loopBacksPerLane"?: number; "escalations": number; "escalatedLanes": number; "escalationRate"?: number; "verifyAttempts": number; "verifyFailed": number; "verifyRedRate"?: number; "shepherdRounds": number; "arenaWinners": number; "arenaSplits": number; "timeMs": number; "costUsd": number; "pipelines": Array<FactoryOutcomePipeline>; };

export type FactoryPipeline = { "name": string; "description"?: string; "workerPool"?: string; "worktree": boolean; "stages": Array<FactoryStage>; };

export type FactoryPipelineInfo = { "name": string; "description"?: string; "workerPool"?: string; "worktree": boolean; "stages": Array<FactoryStage>; "source": ("builtin") | ("user") | ("repo"); };

export type FactoryPipelineListResponse = { "pipelines": Array<FactoryPipelineInfo>; };

export type FactoryProjectMemoryResponse = { "repo": string; "text": string; "bytes": number; "updatedAt": string; };

export type FactoryQuestionOption = { "label": string; "description"?: string; "preview"?: string; "previewHtml"?: string; "previewImage"?: string; "previewVideo"?: string; "previewMermaid"?: string; };

export type FactoryReviewFile = { "path": string; "added"?: number; "removed"?: number; "diff"?: string; "start"?: number; };

export type FactorySelectWorkerRequest = { "pool"?: string; "pipeline"?: string; "group"?: string; "cwd"?: string; };

export type FactorySessionTarget = { "kind": "session"; "id": string; };

export type FactoryStage = { "id": string; "skill": string; "route"?: string; "routes"?: Array<string>; "model"?: string; "loopTo"?: string; "maxRetries": number; "fanout"?: number; "arena"?: boolean; "silent"?: boolean; "artifacts"?: Array<string>; "reads"?: Array<string>; };

export type FactoryStageRun = { "id": string; "laneId": string; "stageId": string; "skill": string; "attempt": number; "status": ("pending") | ("running") | ("waiting_decision") | ("passed") | ("failed"); "role"?: string; "route"?: string; "model"?: string; "tokens"?: number; "inputTokens"?: number; "outputTokens"?: number; "cacheReadTokens"?: number; "cacheWriteTokens"?: number; "costUsd"?: number; "contextUsed"?: number; "contextWindow"?: number; "contextParts"?: Array<FactoryContextPart>; "worker"?: string; "startedAt"?: string; "endedAt"?: string; "durationMs"?: number; "decisionId"?: string; "summary"?: string; "failure"?: string; "manifest"?: FactoryNodeManifest; };

export type FactoryStateResponse = { "revision": number; "lanes": Array<FactoryLaneSummary>; "decisions": Array<FactoryDecision>; "followups": Array<FactoryFollowup>; "drafts": Array<FactoryDraftSummary>; "counts": FactoryCounts; };

export type FactorySteerLaneRequest = { "text": string; };

export type FactoryTransition = { "id": string; "from": string; "to": string; "label": string; "count": number; "lastDetail"?: string; "lastAt"?: string; };

export type FactoryVerdict = { "id": string; "stageId": string; "decision": ("advance") | ("loop_back") | ("escalate"); "reason": string; "at": string; };

export type FactoryWorkerPool = { "name": string; "workers": Array<string>; "strategy": string; "maxLanesPerWorker"?: number; "fallback"?: string; };

export type FactoryWorkerPoolListResponse = { "pools": Array<FactoryWorkerPool>; };

export type FactoryWorkerPoolsUpdateRequest = { "pools": Array<FactoryWorkerPool>; };

export type FactoryWorkerSelection = { "pool": string; "worker": { "id": string; "name"?: string; }; "strategy": string; "reason": string; "candidates": Array<string>; "fallbackUsed": boolean; };

export type FactoryWorktreeCleanup = { "removed": boolean; "risks": Array<string>; "inspection": FactoryWorktreeInspection; "error"?: string; };

export type FactoryWorktreeInspection = { "path": string; "branch": string; "repository": string; "missing"?: boolean; "dirty": boolean; "changedFiles": Array<string>; "unpushedCommits": number; "risks": Array<string>; };

export type FactoryWorktreeRef = { "path": string; "branch": string; "repository": string; };
