/**
 * Loopback OAuth 2.1 + Streamable HTTP MCP server for connector journeys: challenges with 401 and protected-resource
 * metadata, runs authorization-code/PKCE and dynamic client registration in-process, then serves one `echo` tool.
 * `initializeDelayMs` holds the first authenticated MCP handshake so a connector stays in its loading state long
 * enough for the UI's poll to prove it settles on its own. `requireSignIn` swaps the challenge for an
 * `insufficient_scope` 401 whose grant no refresh can satisfy, so the next tool call needs a fresh sign-in.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";

export type McpOAuthServer = {
  url: string;
  /** Answers the authorization URL with the loopback callback the connector's OAuth grant expects. */
  redirectUrl: (authorizeUrl: string) => Promise<string>;
  /** When on, every later MCP request answers 401 with an `insufficient_scope` challenge, as a revoked grant does;
   * turning it off lets a fresh sign-in connect again. */
  requireSignIn: (on: boolean) => void;
  close: () => Promise<void>;
};

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

function reply(response: import("node:http").ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

export async function startMcpOAuthServer(options: { initializeDelayMs?: number } = {}): Promise<McpOAuthServer> {
  const delayMs = options.initializeDelayMs ?? 0;
  const tokens = new Set<string>();
  let insufficientScope = false;
  let origin = "";

  async function handleMcp(request: IncomingMessage, response: import("node:http").ServerResponse): Promise<void> {
    const authorization = request.headers.authorization;
    const token = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : undefined;
    if (!token || !tokens.has(token) || insufficientScope) {
      response.writeHead(401, {
        "content-type": "application/json",
        "www-authenticate": insufficientScope
          ? `Bearer error="insufficient_scope", resource_metadata="${origin}/.well-known/oauth-protected-resource"`
          : `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
      });
      response.end(JSON.stringify({ error: insufficientScope ? "insufficient_scope" : "unauthorized" }));
      return;
    }
    if (request.method === "GET") {
      reply(response, 405, { error: "no server-to-client stream" });
      return;
    }
    if (request.method === "DELETE") {
      response.writeHead(200);
      response.end();
      return;
    }
    const message = JSON.parse(await readBody(request)) as { id?: number | string; method?: string };
    if (message.method === "notifications/initialized") {
      response.writeHead(202);
      response.end();
      return;
    }
    if (message.method === "initialize" && delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    let result: unknown = {};
    if (message.method === "initialize") {
      result = { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "e2e-oauth-mcp", version: "1.0.0" } };
    } else if (message.method === "tools/list") {
      result = { tools: [{ name: "echo", description: "Echo text", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] };
    } else if (message.method === "tools/call") {
      result = { content: [{ type: "text", text: "echo" }] };
    }
    reply(response, 200, { jsonrpc: "2.0", id: message.id, result });
  }

  const server: Server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", origin || "http://127.0.0.1");
      const path = url.pathname;
      if (path === "/mcp") return await handleMcp(request, response);
      if (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp") {
        return reply(response, 200, { resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: [] });
      }
      if (path === "/.well-known/oauth-authorization-server") {
        return reply(response, 200, {
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          token_endpoint_auth_methods_supported: ["none"],
          code_challenge_methods_supported: ["S256"],
        });
      }
      if (path === "/register" && request.method === "POST") {
        const body = JSON.parse(await readBody(request)) as { redirect_uris?: string[] };
        return reply(response, 200, { client_id: "e2e-client", redirect_uris: body.redirect_uris ?? [] });
      }
      if (path === "/token" && request.method === "POST") {
        const body = new URLSearchParams(await readBody(request));
        tokens.add("e2e-token");
        return reply(response, 200, {
          access_token: "e2e-token",
          token_type: "Bearer",
          expires_in: 3600,
          ...(body.get("grant_type") === "authorization_code" ? { refresh_token: "e2e-refresh" } : {}),
        });
      }
      reply(response, 404, { error: "not found" });
    } catch {
      reply(response, 500, { error: "The MCP OAuth stub failed." });
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The MCP OAuth server has no address.");
  origin = `http://127.0.0.1:${address.port}`;

  return {
    url: `${origin}/mcp`,
    requireSignIn(on: boolean): void {
      insufficientScope = on;
    },
    async redirectUrl(authorizeUrl: string): Promise<string> {
      const authorize = new URL(authorizeUrl);
      if (authorize.origin !== origin || authorize.pathname !== "/authorize") {
        throw new Error("That URL does not belong to this MCP OAuth stub.");
      }
      const callback = authorize.searchParams.get("redirect_uri");
      if (!callback) throw new Error("The authorization URL has no redirect_uri.");
      const target = new URL(callback);
      if (target.protocol !== "http:" || target.hostname !== "127.0.0.1" || target.pathname !== "/callback") {
        throw new Error("The authorization URL asks for an unexpected callback.");
      }
      target.searchParams.set("code", "e2e-code");
      target.searchParams.set("state", authorize.searchParams.get("state") ?? "");
      return target.toString();
    },
    async close(): Promise<void> {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
