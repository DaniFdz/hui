/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */

export type AttentionCounts = { "agents": number; "bots": number; "factory": number; };

export type AttentionError = { "error": string; };

export type AttentionEvent = { "seq": number; "at": string; "section": ("agents") | ("bots") | ("factory"); "title": string; "subtitle": string; "message"?: string; "path": string; };

export type AttentionResponse = { "counts": AttentionCounts; };
