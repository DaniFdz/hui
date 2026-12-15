/**
 * HUI MCP connector routes: `GET/POST /__hui/connectors`, `PATCH/DELETE /__hui/connectors/:id`,
 * `POST /__hui/connectors/:id/probe`, `POST /__hui/connectors/:id/oauth/start`,
 * `POST /__hui/connectors/oauth/:loginId/redirect`, `POST /__hui/connectors/oauth/:loginId/cancel`,
 * and `DELETE /__hui/connectors/:id/oauth`.
 */
import { reply, type JsonResult, type RouteRequest } from "../http/route.ts";
import {
  ConnectorError,
  ConnectorLogin,
  ConnectorOk,
  ConnectorResponse,
  ConnectorsSnapshot,
  routeSchemas as connectorRouteSchemas,
} from "../api/connectors.ts";
import type { RouteSchema } from "../api/index.ts";
import type { McpManager } from "../mcp/manager.ts";
import { ConnectorInputError } from "../mcp/store.ts";

export const routeSchemas: RouteSchema[] = connectorRouteSchemas;
export const CONNECTORS_ROUTE = "/__hui/connectors";

const CONNECTOR_ONE = /^\/__hui\/connectors\/([^/]+)$/u;
const CONNECTOR_PROBE = /^\/__hui\/connectors\/([^/]+)\/probe$/u;
const CONNECTOR_OAUTH_START = /^\/__hui\/connectors\/([^/]+)\/oauth\/start$/u;
const CONNECTOR_OAUTH_CLEAR = /^\/__hui\/connectors\/([^/]+)\/oauth$/u;
const CONNECTOR_OAUTH_REDIRECT = /^\/__hui\/connectors\/oauth\/([^/]+)\/redirect$/u;
const CONNECTOR_OAUTH_CANCEL = /^\/__hui\/connectors\/oauth\/([^/]+)\/cancel$/u;

const decode = (raw: string | undefined) => {
  try { return decodeURIComponent(raw ?? ""); } catch { return ""; }
};

function errorStatus(error: unknown): 400 | 404 | 500 {
  if (error instanceof ConnectorInputError) {
    return error.message.startsWith("Unknown connector:") ? 404 : 400;
  }
  return 500;
}

function errorBody(error: unknown, fallback: string) {
  return { error: error instanceof Error ? error.message : fallback };
}

export function createConnectorRoutes(deps: { manager: McpManager }) {
  const { manager } = deps;

  async function handle(request: RouteRequest): Promise<JsonResult | undefined> {
    const { method, path } = request;
    if (path !== CONNECTORS_ROUTE && !path.startsWith(`${CONNECTORS_ROUTE}/`)) return undefined;

    if (path === CONNECTORS_ROUTE && method === "GET") {
      try {
        return reply(ConnectorsSnapshot, await manager.snapshot());
      } catch (error) {
        return reply(ConnectorError, errorBody(error, "Connectors could not be loaded."), 500);
      }
    }

    if (path === CONNECTORS_ROUTE && method === "POST") {
      try {
        const body = (await request.json()) as Record<string, unknown>;
        return reply(ConnectorResponse, { connector: await manager.create(body) }, 201);
      } catch (error) {
        return reply(ConnectorError, errorBody(error, "Connector could not be created."), errorStatus(error));
      }
    }

    const redirectMatch = path.match(CONNECTOR_OAUTH_REDIRECT);
    if (redirectMatch && method === "POST") {
      try {
        const body = (await request.json()) as Record<string, unknown>;
        const redirectUrl = typeof body["redirectUrl"] === "string" ? body["redirectUrl"] : "";
        return reply(ConnectorLogin, await manager.submitOAuthRedirect(decode(redirectMatch[1]), redirectUrl));
      } catch (error) {
        return reply(ConnectorError, errorBody(error, "Sign-in redirect could not be processed."), errorStatus(error));
      }
    }

    const cancelMatch = path.match(CONNECTOR_OAUTH_CANCEL);
    if (cancelMatch && method === "POST") {
      try {
        await manager.cancelOAuth(decode(cancelMatch[1]));
        return reply(ConnectorOk, { ok: true });
      } catch (error) {
        return reply(ConnectorError, errorBody(error, "Sign-in could not be cancelled."), errorStatus(error));
      }
    }

    const oauthStartMatch = path.match(CONNECTOR_OAUTH_START);
    if (oauthStartMatch && method === "POST") {
      try {
        return reply(ConnectorLogin, await manager.startOAuth(decode(oauthStartMatch[1])));
      } catch (error) {
        return reply(ConnectorError, errorBody(error, "OAuth sign-in could not start."), errorStatus(error));
      }
    }

    const oauthClearMatch = path.match(CONNECTOR_OAUTH_CLEAR);
    if (oauthClearMatch && method === "DELETE") {
      try {
        return reply(ConnectorResponse, { connector: await manager.signOutOAuth(decode(oauthClearMatch[1])) });
      } catch (error) {
        return reply(ConnectorError, errorBody(error, "Could not sign out."), errorStatus(error));
      }
    }

    const probeMatch = path.match(CONNECTOR_PROBE);
    if (probeMatch && method === "POST") {
      try {
        return reply(ConnectorResponse, { connector: await manager.probe(decode(probeMatch[1])) });
      } catch (error) {
        return reply(ConnectorError, errorBody(error, "Connector probe failed."), errorStatus(error));
      }
    }

    const oneMatch = path.match(CONNECTOR_ONE);
    if (oneMatch && method === "PATCH") {
      try {
        const body = (await request.json()) as Record<string, unknown>;
        return reply(ConnectorResponse, { connector: await manager.update(decode(oneMatch[1]), body) });
      } catch (error) {
        return reply(ConnectorError, errorBody(error, "Connector could not be updated."), errorStatus(error));
      }
    }

    if (oneMatch && method === "DELETE") {
      try {
        const removed = await manager.remove(decode(oneMatch[1]));
        if (!removed) return reply(ConnectorError, { error: `Unknown connector: ${decode(oneMatch[1])}` }, 404);
        return reply(ConnectorOk, { ok: true });
      } catch (error) {
        return reply(ConnectorError, errorBody(error, "Connector could not be removed."), errorStatus(error));
      }
    }

    return undefined;
  }

  return { handle };
}
