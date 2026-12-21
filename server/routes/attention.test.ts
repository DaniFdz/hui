/** The attention route: what `GET /__hui/attention` publishes, and that anything else is refused. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { AttentionResponse } from "../api/attention.ts";
import type { RouteRequest } from "../http/route.ts";
import { expectSchema } from "../test-support/api-schema.ts";
import { createAttentionRoutes } from "./attention.ts";

function request(method: string, path: string): RouteRequest {
  return {
    method, path, query: new URLSearchParams(), headers: {},
    json: async () => undefined, bytes: async () => Buffer.alloc(0), stream: async function* () {}, signal: new AbortController().signal,
  };
}

test("GET /__hui/attention publishes the counts the rails draw", async () => {
  const counts = { dashboard: 5, agents: 1, bots: 1, factory: 3 };
  const routes = createAttentionRoutes({ read: async () => ({ counts }) });
  const response = await routes.handle(request("GET", "/__hui/attention"));
  assert.equal(response?.status, 200);
  assert.deepEqual(response?.body, { counts });
  expectSchema(AttentionResponse, response?.body);
});

test("another method is refused, and another path is left to the next route", async () => {
  const routes = createAttentionRoutes({ read: async () => ({ counts: { dashboard: 0, agents: 0, bots: 0, factory: 0 } }) });
  assert.equal((await routes.handle(request("POST", "/__hui/attention")))?.status, 405);
  assert.equal(await routes.handle(request("GET", "/__hui/attention/more")), undefined);
  assert.equal(await routes.handle(request("GET", "/__hui/sessions")), undefined);
});
