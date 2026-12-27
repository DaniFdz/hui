/** Generated from docs/api.schema.json by scripts/api-schema.ts. Do not edit. */

export type VoiceDownloadRequest = { "acceptLicense": true; };

export type VoiceError = { "error": string; "code"?: string; };

export type VoiceInfo = { "id": string; "name": string; };

export type VoiceListenRequest = { "session": string; "silence"?: number; "language"?: string; };

export type VoiceListenTicket = { "path": string; };

export type VoiceSpeakRequest = { "text": string; "voice"?: string; "speed"?: number; "language"?: string; };

export type VoiceState = ("unset") | ("starting") | ("downloading") | ("ready") | ("failed");

export type VoiceStatus = { "where": ("local") | ("external"); "state": VoiceState; "done": number; "total": number; "error": (string) | (null); "licenseAccepted": boolean; "voices": Array<VoiceInfo>; "languages": Array<VoiceInfo>; "defaultVoice": string; "defaultLanguage": string; "version": (string) | (null); };
