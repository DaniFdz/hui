/**
 * The gateway's own screen: `GET /__hui/screen` (whether this host can capture, with which backend and why not),
 * `POST /__hui/screen` (start or stop the capture loop, over `screen/manager.ts`) and, dispatched earlier with the
 * routes no diagnostic records, `POST /__hui/screen/connect` (a screen view's single-use ticket, from
 * `screen/transport.ts`). `hui.ts` applies the `x-hui` guard before dispatching here, and the socket's upgrade
 * checks the origin and Host itself.
 */
import { reply, type JsonResult, type RouteRequest } from "../http/route.ts";
import { ScreenStatus, ScreenViewConnection, ScreenError } from "../api/screen.ts";
export { routeSchemas } from "../api/screen.ts";
import { ScreenCaptureError } from "../screen/backends.ts";
import type { ScreenManager } from "../screen/manager.ts";
import { screenViewTicket } from "../screen/transport.ts";

const SCREEN_ROUTE = "/__hui/screen";
const SCREEN_CONNECT_ROUTE = "/__hui/screen/connect";
const INVALID_ACTION = "The screen action must be start or stop.";

export function createScreenRoutes(deps: { screen: ScreenManager }) {
  /** A view's ticket, minted before the diagnostics hook: a connect is never recorded as a request. */
  async function connect(request: RouteRequest): Promise<JsonResult | undefined> {
    if (request.path !== SCREEN_CONNECT_ROUTE) return undefined;
    try {
      if (request.method !== "POST") return reply(ScreenError, { error: "method not allowed" }, 405);
      return reply(ScreenViewConnection, { url: screenViewTicket() });
    } catch (error) {
      return reply(ScreenError, { error: error instanceof Error ? error.message : "The screen view request failed." }, error instanceof ScreenCaptureError ? error.status : 500);
    }
  }

  async function handle(request: RouteRequest): Promise<JsonResult | undefined> {
    if (request.path !== SCREEN_ROUTE) return undefined;
    const { screen } = deps;
    if (request.method === "GET") return reply(ScreenStatus, screen.status());
    if (request.method !== "POST") return reply(ScreenError, { error: "method not allowed" }, 405);
    let action: unknown;
    try {
      const body = await request.json();
      action = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>)["action"] : undefined;
    } catch {
      return reply(ScreenError, { error: INVALID_ACTION }, 400);
    }
    if (action !== "start" && action !== "stop") return reply(ScreenError, { error: INVALID_ACTION }, 400);
    // A stop needs no backend, so it stays idempotent on a gateway that cannot capture; only a start is refused.
    if (action === "stop") return reply(ScreenStatus, screen.stop());
    const status = screen.start();
    if (!status.available) return reply(ScreenError, { error: status.reason ?? "This gateway cannot capture its screen." }, 409);
    return reply(ScreenStatus, status);
  }

  return { connect, handle };
}
