/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */

export type AttentionCounts = { "dashboard": number; "agents": number; "bots": number; "factory": number; };

export type AttentionError = { "error": string; };

export type AttentionResponse = { "counts": AttentionCounts; };
