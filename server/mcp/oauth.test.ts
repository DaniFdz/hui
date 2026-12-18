import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import type { McpOAuthState } from "@earendil-works/pi-mcp/oauth";
import { ConnectorAuthStore, ConnectorOAuthService } from "./oauth.ts";

test("closing the OAuth service settles a queued auth write and refuses later ones", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-mcp-oauth-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "connectors-auth.json");
  const store = new ConnectorAuthStore(file);
  const entry = store.forConnector("atlassian", "https://mcp.atlassian.com/v1/mcp");
  const queued: McpOAuthState = { serverUrl: "https://mcp.atlassian.com/v1/mcp", discovery: { authorizationServerUrl: "https://mcp.atlassian.com/" } };
  const late: McpOAuthState = { serverUrl: "https://mcp.atlassian.com/v1/mcp", discovery: { authorizationServerUrl: "https://late.example/" } };
  const first = entry.save(queued);
  const service = new ConnectorOAuthService(store);
  await service.close();
  // The close awaited the save queued before it; the file holds that state now, without awaiting `first`.
  const written = JSON.parse(await readFile(file, "utf8")) as { states: Record<string, unknown> };
  assert.deepEqual(written.states, { "atlassian\0https://mcp.atlassian.com/v1/mcp": queued });
  await first;
  assert.equal(await entry.save(late), undefined);
  await service.close();
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")) as { states: Record<string, unknown> }, written);
  assert.equal(await store.remove("atlassian"), false);
});
