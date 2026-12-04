/**
 * Browser client for a conversation's own live session (`docs/api.md#post-__huisessionsidlive`): the start, and a
 * running session call's delegations, tasks, transcript lines, heartbeat and hang-up. The call itself is
 * lib/voice/live-call-platform.ts; a bot's call takes the same calls from api/calls.ts.
 */
import type { CallDelegationResult, CallLine, CallTaskResult } from "./schema/calls.ts";
import type { LiveSessionStarted } from "./schema/sessions-live.ts";
import { CLIENT_HEADERS, fetchJson, trackedFetch } from "./request.ts";

const JSON_HEADERS = { "content-type": "application/json" } as const;
const liveUrl = (sessionId: string, callId?: string, action?: string) =>
  `/__hui/sessions/${encodeURIComponent(sessionId)}/live${callId ? `/${encodeURIComponent(callId)}${action ? `/${action}` : ""}` : ""}`;

/** The gateway exchanges the offer with ChatGPT; the answer is all that comes back. */
export function startSessionLive(sessionId: string, sdp: string, signal?: AbortSignal): Promise<LiveSessionStarted> {
  return fetchJson<LiveSessionStarted>(liveUrl(sessionId), { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ sdp }), signal: signal ?? AbortSignal.timeout(45_000) });
}

export function postSessionLiveDelegation(sessionId: string, callId: string, id: string, request: string, signal: AbortSignal): Promise<CallDelegationResult> {
  return fetchJson<CallDelegationResult>(liveUrl(sessionId, callId, "delegations"), { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ id, request }), signal });
}

/** Once the conversation's turn that answers the task ends: what to speak, or why it could not be had. */
export function postSessionLiveTask(sessionId: string, callId: string, task: string, signal: AbortSignal): Promise<CallTaskResult> {
  return fetchJson<CallTaskResult>(liveUrl(sessionId, callId, `tasks/${encodeURIComponent(task)}`), { method: "POST", signal });
}

export async function postSessionLiveLines(sessionId: string, callId: string, lines: readonly (CallLine & { at: number })[]): Promise<void> {
  await fetchJson(liveUrl(sessionId, callId, "lines"), { method: "POST", headers: JSON_HEADERS, body: JSON.stringify({ lines }), signal: AbortSignal.timeout(20_000) });
}

export async function postSessionLiveHeartbeat(sessionId: string, callId: string): Promise<void> {
  await fetchJson(liveUrl(sessionId, callId, "heartbeat"), { method: "POST", signal: AbortSignal.timeout(10_000) });
}

/** A page going away keeps the request alive past it. */
export async function deleteSessionLive(sessionId: string, callId: string, leaving?: boolean): Promise<void> {
  await trackedFetch(liveUrl(sessionId, callId), { method: "DELETE", headers: CLIENT_HEADERS, cache: "no-store", ...(leaving ? { keepalive: true } : { signal: AbortSignal.timeout(10_000) }) });
}
