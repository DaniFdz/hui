/** Browser client for dictation: whether this gateway can transcribe, and one recording turned into text. The
 * recording travels as base64 in a JSON body and is never kept by the client. The credential belongs to the gateway. */
import type { TranscriptionRequest, TranscriptionResult, TranscriptionStatus } from "./schema/transcriptions.ts";
import { fetchJson } from "./request.ts";

export type { TranscriptionRequest, TranscriptionResult, TranscriptionStatus } from "./schema/transcriptions.ts";

const API = "/__hui/transcriptions";
/** The gateway gives a provider a minute (`UPSTREAM_TIMEOUT_MS`); the browser waits a little longer for its answer. */
const TRANSCRIBE_TIMEOUT_MS = 75_000;

export function getTranscriptionStatus(signal?: AbortSignal): Promise<TranscriptionStatus> {
  return fetchJson<TranscriptionStatus>(API, undefined, signal);
}

/** Transcribes one recording. `signal` withdraws the request, which is how a cancelled dictation sends nothing. */
export function postTranscription(request: TranscriptionRequest, signal?: AbortSignal): Promise<TranscriptionResult> {
  return fetchJson<TranscriptionResult>(API, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  }, signal, TRANSCRIBE_TIMEOUT_MS);
}
