/**
 * Dictation: which provider this gateway transcribes with, and one recording turned into text by it. The provider is
 * one PI already holds — the first with a base URL and configured auth, or the one the operator named in
 * `Settings.dictation` — and never a local model server or the AI gateway. Only `Settings.dictation.provider` set to
 * `whisper-cpp` runs the operator's local command instead (`whisper-cpp.ts`). The status route starts no process, calls
 * no provider and reads no network; the recording never reaches a log, an error or a file.
 */
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { TranscriptionResult, TranscriptionStatus } from "../api/transcriptions.ts";
import type { DictationSettings } from "../api/settings.ts";
import { VOICE_LANGUAGE_CODES } from "../bots/voice-languages.ts";
import { readLocalProviderConfigs } from "../pi/local-providers.ts";
import { requestTranscription } from "./openai-compatible.ts";
import { transcriptionRuntimeSource } from "./runtime.ts";
import { checkWhisperCppCommand, runWhisperCpp } from "./whisper-cpp.ts";

/** The decoded cap on one recording: the browser holds the microphone's bytes to the same number. */
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
/** The most of a request body this route reads: base64 of `MAX_AUDIO_BYTES` with room for the envelope. */
export const MAX_REQUEST_BYTES = 3 * 1024 * 1024;
/** One dictation is a sentence to insert, not a transcript to read: a longer answer is cut here. */
export const MAX_TRANSCRIPT_CHARS = 8_000;
/** A provider that has not answered in a minute will not; the browser's retry starts a fresh one. */
export const UPSTREAM_TIMEOUT_MS = 60_000;
/** An answer is a transcript, not a download: past this it is refused instead of held. */
export const MAX_UPSTREAM_BYTES = 256 * 1024;
/** The audio types a dictation request may carry, and the extension each one is uploaded with. */
export const AUDIO_MIME_TYPES: ReadonlySet<string> = new Set(["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav"]);
const AUDIO_EXTENSIONS: Readonly<Record<string, string>> = {
  "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/mpeg": "mp3", "audio/wav": "wav",
};
/** What a provider transcribes with when the operator named no model. */
export const DEFAULT_TRANSCRIPTION_MODEL = "whisper-1";
const DICTATION_PROVIDER = "openai-compatible";
/** The one `Settings.dictation.provider` value that runs the operator's local command instead of a PI provider. */
const WHISPER_CPP_PROVIDER = "whisper-cpp";
const GATEWAY_HOST = "ai-gateway";
const NO_PROVIDER = "No provider with an API key and a base URL can transcribe audio. Add one in Settings → Models.";

/** A recording HUI will not send on: the route states this message with 400. */
export class TranscriptionInputError extends Error {
  override name = "TranscriptionInputError";
}

/** No provider this gateway holds can answer: the route states this reason with 409. */
export class TranscriptionUnavailableError extends Error {
  override name = "TranscriptionUnavailableError";
}

/** What provider choice and auth read from PI's runtime; `ModelRuntime` satisfies it. */
export type TranscriptionRuntime = {
  getProviders(): readonly { id: string; baseUrl?: string }[];
  hasConfiguredAuth(providerId: string): boolean;
  getAuth(providerId: string, overrides?: { env?: Record<string, string> }): Promise<{ auth: { apiKey?: string; headers?: Record<string, string | null> } } | undefined>;
};

export type TranscriptionServiceDeps = {
  /** The operator's dictation settings (`hui-settings.ts`). */
  settings: () => Promise<DictationSettings | undefined>;
  /** PI's runtime. Absent reads PI's models.json and HUI's credentials, rebuilt when either file changes. */
  runtime?: () => Promise<TranscriptionRuntime>;
  /** The providers HUI's local model servers own; those never transcribe. */
  localProviderIds?: () => Promise<ReadonlySet<string>>;
};
type TranscriptionProvider = { id: string; baseUrl: string };

/** The AI gateway is not a transcription endpoint: a base URL naming it is never asked. */
function isAiGateway(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).host.includes(GATEWAY_HOST);
  } catch {
    return baseUrl.includes(GATEWAY_HOST);
  }
}

/** Only an explicit `whisper-cpp` runs the local command; `auto` never does, and nothing is detected. */
function isWhisperCpp(dictation: DictationSettings | undefined): boolean {
  return dictation?.provider.trim().toLowerCase() === WHISPER_CPP_PROVIDER;
}

function modelOf(dictation: DictationSettings | undefined): string {
  return dictation?.model.trim() || DEFAULT_TRANSCRIPTION_MODEL;
}

/** The headers an auth result resolved, without the nulls a provider uses to withdraw one PI would add. PI hands an API
 * key (models.json's, a stored one, a key command's) as `apiKey` and leaves the header to the provider that sends the
 * request, so an OpenAI-compatible endpoint gets it as the bearer unless the auth named its own authorization. */
function authHeaders(auth: { apiKey?: string; headers?: Record<string, string | null> }): Record<string, string> {
  const held = Object.fromEntries(Object.entries(auth.headers ?? {}).flatMap(([name, value]) => (typeof value === "string" ? [[name, value] as const] : [])));
  const named = Object.keys(held).some((name) => name.toLowerCase() === "authorization");
  return auth.apiKey && !named ? { ...held, authorization: `Bearer ${auth.apiKey}` } : held;
}

function unusable(provider: string): string {
  return `The provider "${provider}" cannot transcribe audio: dictation uses a provider with an API key and a base URL, never a local model server and never the AI gateway.`;
}

/** Refuses a recording HUI will not send on, so the cap and the types hold wherever a caller starts. */
function checkedAudio(input: { mimeType: string; bytes: Buffer }): void {
  if (!AUDIO_MIME_TYPES.has(input.mimeType)) {
    throw new TranscriptionInputError(`A recording must be ${[...AUDIO_MIME_TYPES].join(", ")}.`);
  }
  if (input.bytes.byteLength > MAX_AUDIO_BYTES) {
    throw new TranscriptionInputError(`A recording must be ${MAX_AUDIO_BYTES / (1024 * 1024)} MB or smaller.`);
  }
}

/** The providers HUI's local model servers own: the ones with a saved start command. Reading that file probes
 * nothing, which matters here because the status route may be asked before anything is recorded. */
async function localModelProviderIds(): Promise<ReadonlySet<string>> {
  try {
    return new Set(Object.keys(await readLocalProviderConfigs()));
  } catch {
    return new Set();
  }
}

export class TranscriptionService {
  readonly #settings: () => Promise<DictationSettings | undefined>;
  readonly #localProviderIds: () => Promise<ReadonlySet<string>>;
  readonly #runtime: () => Promise<TranscriptionRuntime>;

  constructor(deps: TranscriptionServiceDeps) {
    this.#settings = deps.settings;
    this.#localProviderIds = deps.localProviderIds ?? localModelProviderIds;
    this.#runtime = deps.runtime ?? transcriptionRuntimeSource();
  }

  /** Every provider that can answer, in PI's own order: a base URL, configured auth, and neither exclusion. */
  async #candidates(): Promise<TranscriptionProvider[]> {
    const runtime = await this.#runtime();
    const local = await this.#localProviderIds();
    return runtime.getProviders().flatMap((provider) => {
      const baseUrl = provider.baseUrl?.trim();
      if (!baseUrl || local.has(provider.id) || isAiGateway(baseUrl) || !runtime.hasConfiguredAuth(provider.id)) return [];
      return [{ id: provider.id, baseUrl }];
    });
  }

  /** The provider this request uses, or the sentence stating why none can. */
  async #provider(dictation: DictationSettings | undefined): Promise<{ provider: TranscriptionProvider } | { reason: string }> {
    const named = dictation?.provider.trim() ?? "";
    const wants = !named || named === "auto" ? undefined : named;
    let candidates: TranscriptionProvider[];
    try {
      candidates = await this.#candidates();
    } catch {
      return { reason: "This gateway could not read its model providers. Check Settings → Models." };
    }
    const chosen = wants ? candidates.find((candidate) => candidate.id === wants) : candidates[0];
    if (chosen) return { provider: chosen };
    return { reason: wants ? unusable(wants) : NO_PROVIDER };
  }

  async status(): Promise<TranscriptionStatus> {
    const dictation = await this.#settings();
    const held = { maxBytes: MAX_AUDIO_BYTES, languages: [...VOICE_LANGUAGE_CODES] };
    if (isWhisperCpp(dictation)) {
      const checked = await checkWhisperCppCommand(dictation?.command ?? "");
      if ("reason" in checked) return { ...held, available: false, provider: WHISPER_CPP_PROVIDER, reason: checked.reason };
      return { ...held, available: true, provider: WHISPER_CPP_PROVIDER, model: basename(checked.command.argv[0] ?? ""), reason: null };
    }
    const resolved = await this.#provider(dictation);
    if ("reason" in resolved) return { ...held, available: false, reason: resolved.reason };
    return { ...held, available: true, provider: DICTATION_PROVIDER, model: modelOf(dictation), reason: null };
  }

  async transcribe(input: { mimeType: string; bytes: Buffer; language?: string; signal: AbortSignal }): Promise<TranscriptionResult> {
    checkedAudio(input);
    const dictation = await this.#settings();
    if (isWhisperCpp(dictation)) {
      const checked = await checkWhisperCppCommand(dictation?.command ?? "");
      if ("reason" in checked) throw new TranscriptionUnavailableError(checked.reason);
      const answer = await runWhisperCpp({ command: checked.command, audio: { mimeType: input.mimeType, data: input.bytes }, signal: input.signal });
      return { text: answer.text.slice(0, MAX_TRANSCRIPT_CHARS) };
    }
    const resolved = await this.#provider(dictation);
    if ("reason" in resolved) throw new TranscriptionUnavailableError(resolved.reason);
    const runtime = await this.#runtime();
    // A models.json header may interpolate the client session id a session's environment carries; a dictation is no
    // session, so it names itself with a fresh one instead of failing the header.
    const auth = await runtime.getAuth(resolved.provider.id, { env: { PI_CLIENT_SESSION_ID: randomUUID() } }).catch(() => undefined);
    if (!auth) throw new TranscriptionUnavailableError(unusable(resolved.provider.id));
    const answer = await requestTranscription({
      baseUrl: resolved.provider.baseUrl,
      headers: authHeaders(auth.auth),
      model: modelOf(dictation),
      ...(input.language ? { language: input.language } : {}),
      audio: { mimeType: input.mimeType, extension: AUDIO_EXTENSIONS[input.mimeType] ?? "wav", data: input.bytes },
      maxAnswerBytes: MAX_UPSTREAM_BYTES,
      signal: AbortSignal.any([input.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
    });
    return {
      text: answer.text.trim().slice(0, MAX_TRANSCRIPT_CHARS),
      ...(answer.language ? { language: answer.language } : {}),
      ...(answer.durationMs === undefined ? {} : { durationMs: answer.durationMs }),
    };
  }
}
