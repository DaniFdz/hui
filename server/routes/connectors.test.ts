import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, it } from "vitest";
import { createInMemoryTransportPair } from "@earendil-works/pi-mcp/testing";
import { routeRequest } from "../http/route.ts";
import { McpManager } from "../mcp/manager.ts";
import { createConnectorRoutes } from "./connectors.ts";

const root = await mkdtemp(join(tmpdir(), "hui-connectors-route-"));

function makeFakeTransport() {
  const { client, server } = createInMemoryTransportPair();
  void server.start();
  server.onMessage((message) => {
    if (!("method" in message) || !("id" in message) || message.id === undefined) return;
    const reply = (result: unknown) => { void server.send({ jsonrpc: "2.0", id: message.id, result }); };
    if (message.method === "initialize") {
      reply({ protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "test", version: "1.0.0" } });
    } else if (message.method === "tools/list") {
      reply({ tools: [{ name: "ping", description: "Ping test", inputSchema: { type: "object", properties: {} } }] });
    }
  });
  return client;
}

const manager = new McpManager({
  file: join(root, "connectors.json"),
  secretsFile: join(root, "connectors-secrets.json"),
  authFile: join(root, "connectors-auth.json"),
  createTransport: () => makeFakeTransport(),
});
const routes = createConnectorRoutes({ manager });

const server = createServer(async (req, res) => {
  const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  const result = await routes.handle(routeRequest(req, res, path));
  if (!result) {
    res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not found" }));
    return;
  }
  res.writeHead(result.status, { "content-type": "application/json" }).end(JSON.stringify(result.body));
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
assert.ok(address && typeof address !== "string");
const base = `http://127.0.0.1:${address.port}`;

afterAll(async () => {
  await manager.close();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
});

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

describe("connector routes", () => {
  it("supports full CRUD, masks secrets, probes tools, rejects bad OAuth redirects, and deletes cleanly", async () => {
    const empty = await api("GET", "/__hui/connectors");
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.body["connectors"], []);

    const created = await api("POST", "/__hui/connectors", {
      name: "Linear",
      transport: "http",
      url: "https://mcp.linear.app/mcp",
      secretHeaders: { Authorization: { value: "Bearer super-secret" } },
      defaultEnabled: true,
    });
    assert.equal(created.status, 201);
    const view = created.body["connector"] as Record<string, unknown>;
    assert.equal(view["id"], "linear");
    assert.deepEqual(view["secretHeaders"], ["Authorization"]);
    assert.equal(JSON.stringify(created.body).includes("super-secret"), false);

    const probed = await api("POST", "/__hui/connectors/linear/probe");
    assert.equal(probed.status, 200);
    const probedView = probed.body["connector"] as { state: string; tools: { name: string }[] };
    assert.equal(probedView.state, "connected");
    assert.deepEqual(probedView.tools.map((t) => t.name), ["ping"]);

    const patched = await api("PATCH", "/__hui/connectors/linear", {
      defaultEnabled: false,
      exposure: "deferred",
      toolExposure: { ping: "direct" },
    });
    assert.equal(patched.status, 200);
    assert.equal((patched.body["connector"] as { defaultEnabled: boolean }).defaultEnabled, false);

    const badRedirect = await api("POST", "/__hui/connectors/oauth/missing/redirect", { redirectUrl: "http://127.0.0.1/callback?code=1" });
    assert.equal(badRedirect.status, 400);

    const removed = await api("DELETE", "/__hui/connectors/linear");
    assert.equal(removed.status, 200);
    assert.equal((await api("DELETE", "/__hui/connectors/linear")).status, 404);
  });
});
