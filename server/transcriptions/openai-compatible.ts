/**
 * One OpenAI-compatible `POST {baseUrl}/audio/transcriptions`: the multipart body a provider accepts, the tolerant parse
 * of its `{ text, language, duration }` answer, and the typed failure that carries the provider's own message and
 * nothing else — never a header, the audio, a request body or a key. Nothing here logs, and nothing retries: the one
 * retry belongs to the browser.
 */
import type { TranscriptionResult } from "../api/transcriptions.ts";

/** A provider that refused, answered garbage or did not answer at all. */
export class TranscriptionUpstreamError extends Error {
  override name = "TranscriptionUpstreamError";
}

export type UpstreamTranscription = {
  /** The provider's base URL; `/audio/transcriptions` is appended to it. */
  baseUrl: string;
  /** The provider's own headers, as the runtime's auth resolved them. */
  headers: Record<string, string>;
  model: string;
  language?: string;
  /** The recording's bytes, the type it was sent as, and the extension the upload names itself with. */
  audio: { mimeType: string; extension: string; data: Buffer };
  /** The most of the provider's answer that is read. */
  maxAnswerBytes: number;
  signal: AbortSignal;
};

function endpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/u, "")}/audio/transcriptions`;
}

/** The answer as text, read only up to its cap: a provider that streams is stopped instead of held. */
async function readBounded(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = Buffer.from(value);
    const room = maxBytes - size;
    if (chunk.byteLength >= room) {
      chunks.push(chunk.subarray(0, room));
      size = maxBytes;
      await reader.cancel();
      break;
    }
    chunks.push(chunk);
    size += chunk.byteLength;
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The provider's own words for a refusal, from the shapes these endpoints answer; anything else stays unsaid. */
function refusal(body: unknown, status: number): string {
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    const held = record["error"];
    const nested = typeof held === "object" && held !== null ? (held as Record<string, unknown>)["message"] : undefined;
    for (const message of [nested, held, record["message"]]) {
      if (typeof message === "string" && message.trim()) return message.trim().slice(0, 500);
    }
  }
  return `The provider refused the recording (HTTP ${status}).`;
}

function audioDuration(value: unknown): number | undefined {
  // Whisper reports the audio's length in seconds; the payload states milliseconds.
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value * 1000) : undefined;
}

export async function requestTranscription(request: UpstreamTranscription): Promise<TranscriptionResult> {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(request.audio.data)], { type: request.audio.mimeType }), `audio.${request.audio.extension}`);
  form.append("model", request.model);
  if (request.language) form.append("language", request.language);

  let response: Response;
  try {
    response = await fetch(endpoint(request.baseUrl), {
      method: "POST",
      headers: request.headers,
      body: form,
      signal: request.signal,
      // A provider's redirect would carry its key to another host: the answer itself is reported instead.
      redirect: "manual",
    });
  } catch {
    throw new TranscriptionUpstreamError(
      request.signal.aborted && request.signal.reason instanceof Error && request.signal.reason.name === "TimeoutError"
        ? "The provider did not answer in time."
        : "The provider did not answer.",
    );
  }

  const text = await readBounded(response, request.maxAnswerBytes);
  if (!response.ok) throw new TranscriptionUpstreamError(refusal(parsed(text), response.status));

  const answer = parsed(text);
  const dictated = typeof answer === "object" && answer !== null ? (answer as Record<string, unknown>)["text"] : undefined;
  if (typeof dictated !== "string") throw new TranscriptionUpstreamError("The provider answered without any text.");
  const language = (answer as Record<string, unknown>)["language"];
  const durationMs = audioDuration((answer as Record<string, unknown>)["duration"]);
  return {
    text: dictated,
    ...(typeof language === "string" && language.trim() ? { language: language.trim() } : {}),
    ...(durationMs === undefined ? {} : { durationMs }),
  };
}
