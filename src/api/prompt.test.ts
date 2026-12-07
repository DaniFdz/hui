/** The rewrite client posts the draft the operator is writing and reads back the rewritten one, with its own deadline
 * and the caller's cancellation combined into the one signal the request carries. */
import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { improvePrompt } from "./prompt.ts";
import { GatewayHttpError } from "./request.ts";

afterEach(() => vi.unstubAllGlobals());

/** A tick, so the client's build check can hand the request to `fetch`. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("a rewrite posts the draft and its session, and returns the rewritten prompt", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Response.json({ prompt: "Make the tests faster, then ship.", model: "utility-fixture" });
  });
  const result = await improvePrompt({ prompt: "make tests faster", sessionId: "s1" });
  assert.deepEqual(result, { prompt: "Make the tests faster, then ship.", model: "utility-fixture" });
  assert.equal(calls[0]!.url, "/__hui/prompt/improve");
  assert.equal(calls[0]!.init.method, "POST");
  assert.equal((calls[0]!.init.headers as Record<string, string>)["x-hui"], "1");
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { prompt: "make tests faster", sessionId: "s1" }, "the draft goes as it is written");
});

test("the caller's signal withdraws the request, and a refusal keeps the gateway's own sentence", async () => {
  const signals: (AbortSignal | undefined)[] = [];
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
    signals.push(init.signal ?? undefined);
    init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  }));
  const withdraw = new AbortController();
  const pending = improvePrompt({ prompt: "ship it" }, { signal: withdraw.signal });
  await settle();
  assert.equal(signals[0]?.aborted, false);
  withdraw.abort();
  await assert.rejects(pending, "a withdrawn rewrite answers nothing");
  assert.equal(signals[0]?.aborted, true, "the request itself was cancelled, not just its answer ignored");

  vi.stubGlobal("fetch", async () =>
    Response.json({ error: "Choose a utility model in Settings → Models before rewriting a prompt." }, { status: 412 }));
  await assert.rejects(improvePrompt({ prompt: "ship it" }), (error: unknown) =>
    error instanceof GatewayHttpError && error.status === 412
    && error.message === "Choose a utility model in Settings → Models before rewriting a prompt.");
});
