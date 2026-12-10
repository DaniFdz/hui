/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */

export type AskAnswer = { "selected"?: Array<string>; "custom"?: string; } & Record<string, unknown>;

export type AskAnswerRequest = { "optionId"?: string; "text"?: string; "answers"?: Array<AskAnswer>; "confirmed"?: boolean; "expectedPlanDigest"?: string; "requestId": string; };

export type AskAnswerResponse = { "ask": DurableAsk; };

export type AskEvidence = { "label": string; "detail"?: string; "href"?: string; };

export type AskKind = ("question") | ("plan") | ("secret") | ("decision") | ("stalled") | ("failed") | ("conflict") | ("report");

export type AskListResponse = { "revision": number; "asks": Array<DurableAsk>; "counts": CoordinationCounts; };

export type AskOption = { "id": string; "label": string; "description"?: string; "consequence"?: string; "recommended"?: boolean; };

export type AskQuestion = { "header": string; "question": string; "input": ("options") | ("slider") | ("text"); "multiSelect"?: boolean; "options": Array<AskOption>; "min"?: number; "max"?: number; "step"?: number; "unit"?: string; "placeholder"?: string; };

export type AskState = ("open") | ("answered") | ("delivered") | ("dismissed") | ("expired");

export type CoordinationCounts = { "needsYou": number; "openPlans": number; "openQuestions": number; "inFlight": number; "ready": number; };

export type CoordinationError = { "error": string; };

export type CoordinationSessionRow = { "sessionId": string; "title": string; "group": string; "state": CoordinationSessionState; "planSummary"?: string; "planDigest"?: string; "branch"?: string; "prLabel"?: string; "prUrl"?: string; "dependsOn": Array<string>; "files": Array<string>; "contractRev": number; "appliedRev": number; "supervisorAttempts": number; "supervisorBudget": number; "autoAnsweredCount": number; "lastSupervisorNote"?: string; "totalContinuations"?: number; "noProgressStreak"?: number; "lastFingerprint"?: string; "lastArtifactHash"?: string; "paused"?: boolean; "driver": ("supervisor") | ("operator"); "updatedAt": string; };

export type CoordinationSessionState = ("planning") | ("executing") | ("blocked") | ("ready") | ("merged");

export type CoordinationSnapshot = { "revision": number; "groups": Array<GroupCoordinationSummary>; "asks": Array<DurableAsk>; "counts": CoordinationCounts; };

export type DurableAsk = { "id": string; "sessionId": string; "sessionTitle": string; "group": string; "kind": AskKind; "title": string; "question": string; "why"?: string; "blocks"?: string; "originRequest"?: string; "planMarkdown"?: string; "planDigest"?: string; "questionId"?: string; "prLabel"?: string; "prUrl"?: string; "options": Array<AskOption>; "questions"?: Array<AskQuestion>; "freeText": boolean; "evidence": Array<AskEvidence>; "state": AskState; "createdAt": string; "answeredAt"?: string; "deliveredAt"?: string; "answeredBy"?: string; "requestId"?: string; "answerText"?: string; "answerOptionId"?: string; "answerAnswers"?: Array<AskAnswer>; "deliveryError"?: string; "fingerprint"?: string; };

export type GroupCoordinationSummary = { "group": string; "revision": number; "sessions": Array<CoordinationSessionRow>; "revisions": Array<RequirementRevision>; "openAsks": number; };

export type RequirementRevision = { "seq": number; "statement": string; "note"?: string; "by": ("operator") | ("chief"); "at": string; "affectedSessionIds": Array<string>; };

export type SupervisorAction = ("pause") | ("resume") | ("continue-now");

export type SupervisorControl = { "action": SupervisorAction; };

export type SupervisorControlResponse = { "row": CoordinationSessionRow; };
