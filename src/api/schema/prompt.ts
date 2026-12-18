/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */

export type PromptImproveError = { "error": string; };

export type PromptImproveRequest = { "prompt": string; "sessionId"?: string; };

export type PromptImproveResponse = { "prompt": string; "model": string; };
