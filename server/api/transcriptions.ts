/** Public dictation payloads and the routes that exchange them: what this gateway can transcribe with, the recording
 * the browser sends, and the text it gets back. */
import { Type, type Static } from "typebox";

/** How a provider is spoken to: `openai-compatible` through a PI provider, or `whisper-cpp` through the operator's local command. */
export const DictationProvider = Type.Union([Type.Literal("openai-compatible"), Type.Literal("whisper-cpp")], { $id: "DictationProvider" });
export type DictationProvider = Static<typeof DictationProvider>;

/**
 * Whether dictation can run, and what the browser may send it: `maxBytes` is the decoded recording cap and `languages`
 * the codes a request may name. `reason` is a sentence for the operator exactly when `available` is false, and it never
 * names a credential.
 */
export const TranscriptionStatus = Type.Object({
  available: Type.Boolean(),
  provider: Type.Optional(DictationProvider),
  model: Type.Optional(Type.String()),
  reason: Type.Union([Type.String(), Type.Null()]),
  maxBytes: Type.Number(),
  languages: Type.Array(Type.String()),
}, { $id: "TranscriptionStatus" });
export type TranscriptionStatus = Static<typeof TranscriptionStatus>;

/** `audio.data` is canonical base64 of the recording; `provider` is advisory and may only name one the status offered. */
export const TranscriptionRequest = Type.Object({
  audio: Type.Object({ mimeType: Type.String(), data: Type.String() }),
  language: Type.Optional(Type.String()),
  provider: Type.Optional(Type.String()),
}, { $id: "TranscriptionRequest" });
export type TranscriptionRequest = Static<typeof TranscriptionRequest>;

/** The recording as text. `durationMs` is the audio's length when the provider reports one. */
export const TranscriptionResult = Type.Object({
  text: Type.String(),
  language: Type.Optional(Type.String()),
  durationMs: Type.Optional(Type.Number()),
}, { $id: "TranscriptionResult" });
export type TranscriptionResult = Static<typeof TranscriptionResult>;

export const TranscriptionError = Type.Object({ error: Type.String() }, { $id: "TranscriptionError" });
export type TranscriptionError = Static<typeof TranscriptionError>;

export const routeSchemas = [
  { method: "GET", path: "/__hui/transcriptions", response: TranscriptionStatus },
  { method: "POST", path: "/__hui/transcriptions", request: TranscriptionRequest, response: TranscriptionResult },
];
