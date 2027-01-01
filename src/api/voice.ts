/**
 * Client half of voice mode: the speech service's status and license/download actions, sentence synthesis, and the
 * microphone's WebSocket. The only module that opens a `WebSocket` or fetches WAV bytes for voice;
 * `src/lib/voice/` and `src/api/` hold the browser pipeline and `views/home.ts` draws its controls.
 */
import type { VoiceListenTicket, VoiceStatus } from "./schema/voice.ts";
import { CLIENT_HEADERS, fetchJson, fetchWithResponseDeadline, trackedFetch } from "./request.ts";

const VOICE_URL = "/__hui/voice";
const SPEAK_TIMEOUT_MS = 60_000;

export function loadVoiceStatus(): Promise<VoiceStatus> {
  return fetchJson<VoiceStatus>(VOICE_URL);
}

/** Accepts the voices' licence and starts the download on this machine. */
export function downloadVoiceModels(): Promise<VoiceStatus> {
  return fetchJson<VoiceStatus>(`${VOICE_URL}/download`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ acceptLicense: true }),
  });
}

/** Stops this machine's speech server and deletes its downloaded models. */
export function removeVoiceModels(): Promise<VoiceStatus> {
  return fetchJson<VoiceStatus>(`${VOICE_URL}/remove`, { method: "POST" });
}

export type SpeakOptions = { voice?: string; speed?: number; language?: string; signal?: AbortSignal };

/** Synthesizes one sentence to a WAV file. */
export async function speakVoice(text: string, options: SpeakOptions = {}): Promise<ArrayBuffer> {
  // One sentence's synthesis is quick; a stuck request is given up so the speech queue never hangs on it. A caller's
  // abort (stopping the reading) cancels it at once.
  const deadline = AbortSignal.timeout(SPEAK_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const response = await fetchWithResponseDeadline(trackedFetch, `${VOICE_URL}/speak`, {
    method: "POST",
    headers: { ...CLIENT_HEADERS, "content-type": "application/json" },
    body: JSON.stringify({
      text,
      ...(options.voice ? { voice: options.voice } : {}),
      ...(options.speed !== undefined ? { speed: options.speed } : {}),
      ...(options.language ? { language: options.language } : {}),
    }),
    signal,
  }, SPEAK_TIMEOUT_MS);
  if (!response.ok) {
    let message = `Speech failed (HTTP ${response.status}).`;
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body.error === "string" && body.error) message = body.error;
    } catch { /* not JSON */ }
    throw new Error(message);
  }
  return response.arrayBuffer();
}

/** Mints the single-use listen socket path for a microphone; `interim` asks for provisional text while speaking. */
export async function voiceListenTicket(silence: number, interim = false): Promise<string> {
  const ticket = await fetchJson<VoiceListenTicket>(`${VOICE_URL}/listen`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(interim ? { silence, interim: true } : { silence }),
  });
  return ticket.path;
}

/** Opens the microphone's socket to the gateway (which bridges it to the speech service). */
export function openVoiceSocket(path: string): WebSocket {
  const url = new URL(path, location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return new WebSocket(url);
}
