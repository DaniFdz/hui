/**
 * `GET /__hui/attention`: the counts the shell's rails draw, read fresh from the status board, the live sessions and
 * the Factory ledger. It owns no state: the board, the registry and the Factory store stay the owners, and this route
 * only answers what they say now.
 */
import { AttentionError, AttentionResponse } from "../api/attention.ts";
export { routeSchemas } from "../api/attention.ts";
import { reply, type JsonResult, type RouteRequest } from "../http/route.ts";

const ATTENTION = /^\/__hui\/attention$/u;

export type AttentionRouteDeps = {
  /** Reads the counts the gateway answers right now. */
  read: () => Promise<AttentionResponse>;
};

export function createAttentionRoutes(deps: AttentionRouteDeps) {
  async function handle(request: RouteRequest): Promise<JsonResult | undefined> {
    if (!ATTENTION.test(request.path)) return undefined;
    if (request.method !== "GET") return reply(AttentionError, { error: "method not allowed" }, 405);
    return reply(AttentionResponse, await deps.read());
  }

  return { handle };
}
