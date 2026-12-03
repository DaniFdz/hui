/**
 * `GET/POST /__hui/transcriptions`: this gateway's dictation status, and one recording the provider it names turns into
 * text, over `transcriptions/service.ts`. The route owns reading and checking the browser's body — the size cap, the
 * canonical base64 every upload is, the types and languages the status offered — and the status code each refusal
 * earns. `hui.ts` applies the `x-hui` guard before dispatching here.
 */
import { TranscriptionError, TranscriptionResult, TranscriptionStatus, routeSchemas as transcriptionRouteSchemas } from "../api/transcriptions.ts";
import type { RouteSchema } from "../api/index.ts";
import { BodyTooLargeError, reply, type JsonResult, type RouteRequest } from "../http/route.ts";
import { VOICE_LANGUAGE_EXAMPLES, voiceLanguage } from "../bots/voice-languages.ts";
import { TranscriptionUpstreamError } from "../transcriptions/openai-compatible.ts";
import { TranscriptionLocalError } from "../transcriptions/whisper-cpp.ts";
import {
  AUDIO_MIME_TYPES, MAX_AUDIO_BYTES, MAX_REQUEST_BYTES, TranscriptionInputError, TranscriptionService,
  TranscriptionUnavailableError,
} from "../transcriptions/service.ts";

export const routeSchemas: RouteSchema[] = transcriptionRouteSchemas;

const TRANSCRIPTIONS_ROUTE = "/__hui/transcriptions";

type CheckedRequest = { bytes: Buffer; mimeType: string; language?: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function megabytes(bytes: number): number {
  return bytes / (1024 * 1024);
}

/** Decodes the browser's base64 exactly as `sessions/attachments.ts` does: canonical, or nothing. */
function decodeAudio(data: unknown): Buffer {
  if (typeof data !== "string" || data.length === 0 || data.length % 4 !== 0) {
    throw new TranscriptionInputError("audio.data must be canonical base64.");
  }
  const bytes = Buffer.from(data, "base64");
  // A decode/re-encode check rejects stray characters and non-canonical
  // padding without running one giant regular expression over a 2 MB file.
  if (bytes.toString("base64") !== data) {
    throw new TranscriptionInputError("audio.data must be canonical base64.");
  }
  if (bytes.byteLength > MAX_AUDIO_BYTES) {
    throw new TranscriptionInputError(`A recording must be ${megabytes(MAX_AUDIO_BYTES)} MB or smaller.`);
  }
  return bytes;
}

/** The body as the service needs it, holding it to what `TranscriptionStatus` offered. */
function checkedRequest(body: unknown, status: TranscriptionStatus): CheckedRequest {
  if (!isRecord(body)) throw new TranscriptionInputError("A dictation request must hold audio.");
  const audio = body["audio"];
  if (!isRecord(audio)) throw new TranscriptionInputError("A dictation request must hold audio { mimeType, data }.");
  const mimeType = audio["mimeType"];
  if (typeof mimeType !== "string" || !AUDIO_MIME_TYPES.has(mimeType)) {
    throw new TranscriptionInputError(`A recording must be one of ${[...AUDIO_MIME_TYPES].join(", ")}.`);
  }
  // The provider is advisory: it may only name the one the status offered, and it never overrides the choice made here.
  const provider = body["provider"];
  if (provider !== undefined && provider !== "auto" && provider !== status.provider) {
    throw new TranscriptionInputError("A request may name only the provider the status offered, or auto.");
  }
  const requested = body["language"];
  const language = requested === undefined || requested === "" ? undefined : voiceLanguage(requested);
  if (language === undefined && requested !== undefined && requested !== "") {
    throw new TranscriptionInputError(`A language must be one of ${VOICE_LANGUAGE_EXAMPLES}.`);
  }
  if (language !== undefined && !status.languages.includes(language)) {
    throw new TranscriptionInputError("That language is not one this gateway offered.");
  }
  return { bytes: decodeAudio(audio["data"]), mimeType, ...(language === undefined ? {} : { language }) };
}

export function createTranscriptionRoutes(deps: { transcriptions: TranscriptionService }) {
  async function handle(request: RouteRequest): Promise<JsonResult | undefined> {
    if (request.path !== TRANSCRIPTIONS_ROUTE) return undefined;
    if (request.method === "GET") return reply(TranscriptionStatus, await deps.transcriptions.status());
    if (request.method !== "POST") return reply(TranscriptionError, { error: "method not allowed" }, 405);

    let body: unknown;
    try {
      body = await request.json(MAX_REQUEST_BYTES);
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        return reply(TranscriptionError, { error: `A dictation request must be ${megabytes(MAX_REQUEST_BYTES)} MB or smaller.` }, 413);
      }
      return reply(TranscriptionError, { error: "A dictation request must be JSON." }, 400);
    }

    const status = await deps.transcriptions.status();
    let checked: CheckedRequest;
    try {
      checked = checkedRequest(body, status);
    } catch (error) {
      if (error instanceof TranscriptionInputError) return reply(TranscriptionError, { error: error.message }, 400);
      throw error;
    }
    if (!status.available) {
      return reply(TranscriptionError, { error: status.reason ?? "This gateway cannot transcribe audio." }, 409);
    }

    try {
      const result = await deps.transcriptions.transcribe({ ...checked, signal: request.signal });
      return reply(TranscriptionResult, result);
    } catch (error) {
      if (error instanceof TranscriptionInputError) return reply(TranscriptionError, { error: error.message }, 400);
      if (error instanceof TranscriptionUnavailableError) return reply(TranscriptionError, { error: error.message }, 409);
      if (error instanceof TranscriptionUpstreamError || error instanceof TranscriptionLocalError) return reply(TranscriptionError, { error: error.message }, 502);
      throw error;
    }
  }

  return { handle };
}
