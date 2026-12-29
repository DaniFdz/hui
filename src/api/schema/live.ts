/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */

export type LiveError = { "error": string; "code"?: string; };

export type LiveEvent = { "type": string; "turnId"?: string; "kind"?: string; "text"?: string; "question"?: string; "name"?: string; "status"?: string; "message"?: string; "spoken"?: string; "interrupted"?: boolean; "fatal"?: boolean; };

export type LiveStartRequest = Record<string, unknown>;

export type LiveStarted = { "callId": string; "path": string; "name": string; "voice": string; "language": string; "speed": number; "pause": number; };
