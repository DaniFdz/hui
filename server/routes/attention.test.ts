/** The attention routes: the counts, the live event stream, and what other methods get. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { AttentionResponse } from "../api/attention.ts";
import { AttentionEvents } from "../attention/events.ts";
import type { RouteRequest, RouteResult } from "../http/route.ts";
import { expectSchema } from "../test-support/api-schema.ts";
import { createAttentionRoutes } from "./attention.ts";

function request(method: string, path: string, signal: AbortSignal = new AbortController().signal): RouteRequest {
  return {
    method, path, query: new URLSearchParams(), headers: {},
    json: async () => undefined, bytes: async () => Buffer.alloc(0), stream: async function* () {}, signal,
  };
}

const routes = (events = new AttentionEvents()) => createAttentionRoutes({
  read: async () => ({ counts: { agents: 1, bots: 1, factory: 3 } }),
  events,
});

test("GET /__hui/attention publishes the counts the rails draw", async () => {
  const response = await routes().handle(request("GET", "/__hui/attention")) as Extract<RouteResult, { body: unknown }>;
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { counts: { agents: 1, bots: 1, factory: 3 } });
  expectSchema(AttentionResponse, response.body);
});

test("GET /__hui/attention/events streams each event raised after the browser connects", async () => {
  const events = new AttentionEvents();
  const abort = new AbortController();
  const response = await routes(events).handle(request("GET", "/__hui/attention/events", abort.signal));
  assert.ok(response && "sse" in response, "answers with an event stream");
  const reading = response.sse.events[Symbol.asyncIterator]();
  const next = reading.next();
  const published = events.publish({ section: "bots", title: "Pager", subtitle: "Needs your input", path: "/bots/bot-7" });
  assert.deepEqual((await next).value, published);
  abort.abort();
  assert.equal((await reading.next()).done, true);
});

test("another method is refused, and another path is left to the next route", async () => {
  assert.equal((await routes().handle(request("POST", "/__hui/attention")))?.status, 405);
  assert.equal((await routes().handle(request("POST", "/__hui/attention/events")))?.status, 405);
  assert.equal(await routes().handle(request("GET", "/__hui/attention/more")), undefined);
  assert.equal(await routes().handle(request("GET", "/__hui/sessions")), undefined);
});
