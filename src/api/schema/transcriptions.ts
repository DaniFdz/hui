/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */

export type DictationProvider = ("openai-compatible") | ("whisper-cpp");

export type TranscriptionError = { "error": string; };

export type TranscriptionRequest = { "audio": { "mimeType": string; "data": string; }; "language"?: string; "provider"?: string; };

export type TranscriptionResult = { "text": string; "language"?: string; "durationMs"?: number; };

export type TranscriptionStatus = { "available": boolean; "provider"?: DictationProvider; "model"?: string; "reason": (string) | (null); "maxBytes": number; "languages": Array<string>; };
