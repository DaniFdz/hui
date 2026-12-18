/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */
import type { GptLiveVoice } from "./bots.ts";

export type LiveSessionRequest = { "sdp": string; };

export type LiveSessionStarted = { "sessionId": string; "callId": string; "answer": string; "model": string; "voice": GptLiveVoice; "account": { "name": string; }; "instructionsBytes": number; "contextBytes": number; };
