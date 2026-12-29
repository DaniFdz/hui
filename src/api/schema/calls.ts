/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */

export type CallRecord = { "call": string; "bot"?: string; "startedAt": number; "endedAt": number; "summary"?: string; "summaryUnavailable"?: true; "lines": Array<CallRecordLine>; };

export type CallRecordLine = { "role": ("user") | ("assistant") | ("helper") | ("handoff"); "text": string; "at": number; "request"?: string; };
