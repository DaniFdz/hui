/** Client half of local live calls: start one on a conversation (`POST /__hui/sessions/:id/live`) and open the JSON
 * WebSocket that carries its events both ways. The call manager is the gateway's (`server/live/`). */
import type { LiveStarted } from "./schema/live.ts";
import { CLIENT_HEADERS, fetchJson } from "./request.ts";

export function startLive(sessionId: string): Promise<LiveStarted> {
  return fetchJson<LiveStarted>(`/__hui/sessions/${encodeURIComponent(sessionId)}/live`, {
    method: "POST",
    headers: { ...CLIENT_HEADERS, "content-type": "application/json" },
    body: "{}",
  });
}

/** Opens the single-use live socket the start route answered with. */
export function openLiveSocket(path: string): WebSocket {
  const url = new URL(path, location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return new WebSocket(url);
}

/** Events the gateway sends on a live call socket. */
export type LiveServerEvent =
  | { type: "ready" }
  | { type: "turn_start"; turnId: string; kind: "greeting" | "reply" | "fallback" }
  | { type: "delta"; turnId: string; text: string }
  | { type: "turn_end"; turnId: string; text: string; interrupted?: boolean }
  | { type: "tool"; name: string; status: "running" | "done" | "error"; question?: string; message?: string }
  | { type: "error"; message: string; fatal?: boolean }
  | { type: "closed"; message?: string };

/** Messages the browser sends on a live call socket. */
export type LiveClientMessage =
  | { type: "input"; text: string }
  | { type: "interrupt"; turnId?: string; spoken: string }
  | { type: "hangup" };

export function parseLiveServerEvent(raw: unknown): LiveServerEvent | undefined {
  if (typeof raw !== "string") return undefined;
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const event = value as { type?: unknown };
    return typeof event.type === "string" ? value as LiveServerEvent : undefined;
  } catch {
    return undefined;
  }
}
