/**
 * Local live calls over HTTP: `POST /__hui/sessions/:id/live` prepares one ephemeral live call on the configured
 * utility model and answers with the single-use WebSocket path that carries its events and input
 * (`docs/api.md#live-voice`). The socket itself is attached by `live/transport.ts`.
 */
import { reply, type RouteRequest, type RouteResult } from "../http/route.ts";
import * as schemas from "../api/live.ts";
export { routeSchemas } from "../api/live.ts";
import { LiveCallError, type LiveCallManager } from "../live/live-calls.ts";
import { liveSocketTicket } from "../live/transport.ts";

const LIVE_ROUTE = /^\/__hui\/sessions\/([^/]+)\/live$/u;

const failure = (error: unknown): RouteResult => {
  if (error instanceof LiveCallError) return reply(schemas.LiveError, { error: error.message, code: error.code }, error.status);
  if (error instanceof SyntaxError) return reply(schemas.LiveError, { error: "The request body must be JSON.", code: "input" }, 400);
  return reply(schemas.LiveError, { error: error instanceof Error ? error.message : "The live call request failed.", code: "failed" }, 500);
};

export function createLiveRoutes(deps: { liveCalls: LiveCallManager }) {
  async function handle(request: RouteRequest): Promise<RouteResult | undefined> {
    const match = LIVE_ROUTE.exec(request.path);
    if (!match) return undefined;
    if (request.method !== "POST") return reply(schemas.LiveError, { error: "method not allowed", code: "input" }, 405);
    try {
      const body = await request.json().catch(() => ({}));
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new LiveCallError("The live call request must be an object.", 400, "input");
      const sessionId = decodeURIComponent(match[1] ?? "");
      const started = await deps.liveCalls.start(sessionId);
      const path = liveSocketTicket(started.callId, sessionId);
      if (!path) throw new LiveCallError("Too many live calls are starting; try again.", 503, "busy");
      return reply(schemas.LiveStarted, { ...started, path }, 201);
    } catch (error) {
      return failure(error);
    }
  }
  return { handle };
}
