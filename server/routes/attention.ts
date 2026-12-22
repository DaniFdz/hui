/**
 * `GET /__hui/attention`: the counts the shell's rails draw, read fresh from the status board, the live sessions and
 * the Factory ledger. `GET /__hui/attention/events` streams each needs-input event as it is raised, for the shell's
 * popover; a browser that connects gets only the events from then on. It owns no state: the board, the registry and the
 * Factory store stay the owners, and this route only answers what they say now.
 */
import { AttentionError, AttentionResponse } from "../api/attention.ts";
export { routeSchemas } from "../api/attention.ts";
import type { AttentionEvents } from "../attention/events.ts";
import { reply, type RouteRequest, type RouteResult } from "../http/route.ts";

const ATTENTION = /^\/__hui\/attention$/u;
const ATTENTION_EVENTS = /^\/__hui\/attention\/events$/u;

export type AttentionRouteDeps = {
  /** Reads the counts the gateway answers right now. */
  read: () => Promise<AttentionResponse>;
  /** The events the popover stream forwards, live from the notification watchers. */
  events: Pick<AttentionEvents, "stream">;
};

export function createAttentionRoutes(deps: AttentionRouteDeps) {
  async function handle(request: RouteRequest): Promise<RouteResult | undefined> {
    if (ATTENTION_EVENTS.test(request.path)) {
      if (request.method !== "GET") return reply(AttentionError, { error: "method not allowed" }, 405);
      return { status: 200, sse: { events: deps.events.stream(request.signal) } };
    }
    if (!ATTENTION.test(request.path)) return undefined;
    if (request.method !== "GET") return reply(AttentionError, { error: "method not allowed" }, 405);
    return reply(AttentionResponse, await deps.read());
  }

  return { handle };
}
