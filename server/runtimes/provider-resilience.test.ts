import assert from "node:assert/strict";
import { findPackageJSON } from "node:module";
import { pathToFileURL } from "node:url";
import { test } from "vitest";
import type { Api, AssistantMessage, Context, Model } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { RuntimeRecovery } from "../api/session-events.ts";
import { classifyProviderFailure, parseRetryAt, ProviderResilience } from "./provider-resilience.ts";

const piAiPackage = findPackageJSON("@earendil-works/pi-ai", import.meta.resolve("@earendil-works/pi-coding-agent"))!;
const { AssistantMessageEventStream } = await import(new URL("./dist/utils/event-stream.js", pathToFileURL(piAiPackage)).href) as {
  AssistantMessageEventStream: new () => ReturnType<ModelRuntime["streamSimple"]>;
};

const emptyUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

function fakeModel(provider: string, id: string, baseUrl = "https://gateway.example.test", contextWindow = 200_000): Model<Api> {
  return {
    provider,
    id,
    name: `${provider}/${id}`,
    api: "openai-responses",
    baseUrl,
    reasoning: true,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
    maxTokens: 16_000,
  } as unknown as Model<Api>;
}

function assistantMsg(model: Model<Api>, overrides: Partial<AssistantMessage>): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: emptyUsage,
    stopReason: "stop",
    timestamp: Date.now(),
    ...overrides,
  };
}

function makeStream(run: (emit: ReturnType<ModelRuntime["streamSimple"]>, model: Model<Api>, options: Parameters<ModelRuntime["streamSimple"]>[2]) => Promise<void> | void): ModelRuntime["streamSimple"] {
  return (model, _context, options) => {
    const out = new AssistantMessageEventStream();
    void Promise.resolve(run(out, model, options)).finally(() => out.end());
    return out;
  };
}

async function drain(stream: ReturnType<ModelRuntime["streamSimple"]>) {
  const events = [];
  for await (const event of stream) events.push(event);
  return events;
}

const emptyContext: Context = { messages: [{ role: "user", content: "hello", timestamp: 1 }] };

test("classifyProviderFailure distinguishes quota, gateway disconnects, rate limits and non-retryable errors", () => {
  const now = 1_700_000_000_000;
  assert.equal(classifyProviderFailure({ status: 403, message: "The OpenCode Go subscription for this API key's workspace has ended.", now }).kind, "quota");
  assert.equal(classifyProviderFailure({ status: 429, message: "insufficient_quota: You exceeded your current quota", now }).kind, "quota");
  assert.equal(classifyProviderFailure({ status: 402, message: "Payment required", now }).kind, "quota");
  assert.equal(classifyProviderFailure({ status: 502, message: "Bad Gateway", now }).kind, "gateway_disconnected");
  assert.equal(classifyProviderFailure({ message: "fetch failed: ECONNREFUSED 127.0.0.1:4000", now }).kind, "gateway_disconnected");
  assert.equal(classifyProviderFailure({ message: "stream disconnected before completion", now }).kind, "gateway_disconnected");
  assert.equal(classifyProviderFailure({ status: 429, headers: { "retry-after": "45" }, message: "Too Many Requests", now }).kind, "rate_limit");
  assert.equal(classifyProviderFailure({ status: 429, headers: { "retry-after": "45" }, message: "Too Many Requests", now }).retryAt, now + 45_000);
  assert.equal(classifyProviderFailure({ message: "ERR_TLS_CERT_ALTNAME_INVALID self-signed certificate", now }).kind, "other");
  assert.equal(classifyProviderFailure({ status: 400, message: "context_length_exceeded", now }).kind, "other");
  assert.equal(parseRetryAt({ "x-ratelimit-reset-requests": "1m30s" }, now), now + 90_000);
  assert.equal(parseRetryAt({}, now, "Try again in ~12 min"), now + 12 * 60_000);
});

test("Stage-1 rate limit respects Retry-After, emits live retrying status, and retryNow wakes early", async () => {
  const updates: Array<RuntimeRecovery | null> = [];
  let calls = 0;
  const signalMap = new WeakMap<AbortSignal, string>();
  const resilience = new ProviderResilience({
    sessionOf: (signal) => (signal ? signalMap.get(signal) : undefined),
    onSessionRecovery: (_id, rec) => updates.push(rec),
  }, {
    rateLimitStage1MaxMs: 60_000,
    rateLimitBackoffMs: [5_000],
    jitter: (ms) => ms,
  });

  const wrapped = resilience.wrapStream(makeStream(async (out, model, options) => {
    calls += 1;
    if (calls === 1) {
      await options?.onResponse?.({ status: 429, headers: { "retry-after": "30" } }, model);
      out.push({ type: "error", reason: "error", error: assistantMsg(model, { stopReason: "error", errorMessage: "429 Too Many Requests" }) });
      return;
    }
    await options?.onResponse?.({ status: 200, headers: {} }, model);
    const done = assistantMsg(model, { content: [{ type: "text", text: "ok" }] });
    out.push({ type: "done", reason: "stop", message: done });
  }));

  const controller = new AbortController();
  signalMap.set(controller.signal, "s1");
  const pending = drain(wrapped(fakeModel("anthropic", "opus"), emptyContext, { signal: controller.signal }));

  // Wait until Stage-1 sleep is registered, then trigger Retry now to wake immediately.
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(updates[0]?.kind, "rate_limit");
  assert.equal(updates[0]?.phase, "retrying");
  await resilience.retryNow("s1");

  const events = await pending;
  assert.equal(calls, 2);
  assert.equal(events.at(-1)?.type, "done");
  assert.equal(updates.at(-1), null);
  resilience.close();
});

test("upstream gateway disconnect pauses all sessions, probes with capped backoff, and opportunistic user call wakes all waiters", async () => {
  const recoveries = new Map<string, RuntimeRecovery | null>();
  const resumed: string[] = [];
  let gatewayOnline = false;
  let probeCalls = 0;
  const signalMap = new WeakMap<AbortSignal, string>();

  const resilience = new ProviderResilience({
    sessionOf: (signal) => (signal ? signalMap.get(signal) : undefined),
    onSessionRecovery: (id, rec) => { recoveries.set(id, rec); },
    onResumeSession: async (id) => { resumed.push(id); },
  }, {
    gatewayBlipRetryMs: 5,
    gatewayProbeBackoffMs: [30, 60, 120],
    staggerResumeMs: 5,
    probeUrl: async () => {
      probeCalls += 1;
      return gatewayOnline;
    },
  });

  const wrapped = resilience.wrapStream(makeStream(async (out, model, options) => {
    if (!gatewayOnline) {
      out.push({ type: "error", reason: "error", error: assistantMsg(model, { stopReason: "error", errorMessage: "fetch failed: ECONNREFUSED" }) });
      return;
    }
    await options?.onResponse?.({ status: 200, headers: {} }, model);
    out.push({ type: "done", reason: "stop", message: assistantMsg(model, { content: [{ type: "text", text: "connected" }] }) });
  }));

  const m = fakeModel("corp-proxy", "claude-opus");
  const c1 = new AbortController(); signalMap.set(c1.signal, "s1");
  const ev1 = await drain(wrapped(m, emptyContext, { signal: c1.signal }));
  assert.equal(ev1.at(-1)?.type, "error");
  assert.equal((ev1.at(-1) as { reason: string }).reason, "aborted", "paused session stops cleanly without Durable error spam");
  assert.equal(recoveries.get("s1")?.kind, "gateway_disconnected");
  assert.equal(recoveries.get("s1")?.phase, "paused");
  assert.equal(resilience.isProviderDisconnected("corp-proxy"), true);

  // Second session targeting the same disconnected provider pauses immediately without hitting the dead gateway.
  const c2 = new AbortController(); signalMap.set(c2.signal, "s2");
  await drain(wrapped(m, emptyContext, { signal: c2.signal }));
  assert.equal(recoveries.get("s2")?.kind, "gateway_disconnected");

  // Wait for at least one failed reachability probe.
  await new Promise((r) => setTimeout(r, 45));
  assert.ok(probeCalls >= 1);
  assert.equal(resumed.length, 0);

  // Now the VPN/gateway comes back and the user sends a message in s2 while the probe timer is sleeping!
  gatewayOnline = true;
  resilience.markUserAttempt("s2");
  const c2User = new AbortController(); signalMap.set(c2User.signal, "s2");
  const ev2 = await drain(wrapped(m, emptyContext, { signal: c2User.signal }));
  assert.equal(ev2.at(-1)?.type, "done");
  assert.equal(resilience.isProviderDisconnected("corp-proxy"), false);

  await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(resumed, ["s1"], "succeeding in s2 immediately wakes s1");
  assert.equal(recoveries.get("s1"), null);
  resilience.close();
});

test("quota failure pauses interactive sessions with 1-click fallback suggestion and auto-resume, while background sessions fail over automatically", async () => {
  const recoveries = new Map<string, RuntimeRecovery | null>();
  const fallbacks: Array<{ sessionId: string; ref: string }> = [];
  const resumed: string[] = [];
  const signalMap = new WeakMap<AbortSignal, string>();

  const primary = fakeModel("openai", "gpt-5.4");
  const subModel = fakeModel("opencode-go", "glm-5");
  const fallback = fakeModel("anthropic", "claude-sonnet-4-6");

  const resilience = new ProviderResilience({
    sessionOf: (signal) => (signal ? signalMap.get(signal) : undefined),
    isBackgroundSession: (id) => id === "bg-1",
    readFallbackModels: async () => ({ primary: "openai/gpt-5.4", fallbacks: ["anthropic/claude-sonnet-4-6"] }),
    listCatalogModels: () => [
      { provider: "openai", id: "gpt-5.4", contextWindow: 200_000 },
      { provider: "anthropic", id: "claude-sonnet-4-6", contextWindow: 200_000 },
      { provider: "opencode-go", id: "glm-5", contextWindow: 128_000 },
    ],
    resolveModel: (provider, id) => (provider === "anthropic" && id === "claude-sonnet-4-6" ? fallback : provider === "openai" && id === "gpt-5.4" ? primary : undefined),
    onSessionRecovery: (id, rec) => { recoveries.set(id, rec); },
    onAutoFallback: async (sessionId, next) => { fallbacks.push({ sessionId, ref: next.ref }); },
    onResumeSession: async (id) => { resumed.push(id); },
  });

  const wrapped = resilience.wrapStream(makeStream(async (out, model, options) => {
    if (model.provider === "opencode-go" || model.provider === "openai") {
      await options?.onResponse?.({ status: 403, headers: { "retry-after": "1" } }, model);
      out.push({ type: "error", reason: "error", error: assistantMsg(model, { stopReason: "error", errorMessage: "The subscription has ended" }) });
      return;
    }
    await options?.onResponse?.({ status: 200, headers: {} }, model);
    out.push({ type: "done", reason: "stop", message: assistantMsg(model, { content: [{ type: "text", text: `answered by ${model.provider}/${model.id}` }] }) });
  }));

  // 1. Background session automatically fails over to anthropic/claude-sonnet-4-6 (sticky!)
  const bgCtrl = new AbortController(); signalMap.set(bgCtrl.signal, "bg-1");
  const bgEvents = await drain(wrapped(subModel, emptyContext, { signal: bgCtrl.signal }));
  assert.equal(bgEvents.at(-1)?.type, "done");
  assert.deepEqual(fallbacks, [{ sessionId: "bg-1", ref: "anthropic/claude-sonnet-4-6" }]);

  // 2. Interactive session does NOT silently switch; it pauses cleanly with suggestedFallback + auto-resume.
  const userCtrl = new AbortController(); signalMap.set(userCtrl.signal, "user-1");
  const userEvents = await drain(wrapped(primary, emptyContext, { signal: userCtrl.signal }));
  assert.equal(userEvents.at(-1)?.type, "error");
  assert.equal((userEvents.at(-1) as { reason: string }).reason, "aborted");
  const rec = recoveries.get("user-1");
  assert.equal(rec?.kind, "quota");
  assert.equal(rec?.phase, "paused");
  assert.equal(rec?.suggestedFallback, "anthropic/claude-sonnet-4-6");
  assert.ok(typeof rec?.retryAt === "number");

  // Schedule auto-resume shortly in the future.
  resilience.scheduleAutoResume("user-1", Date.now() + 25);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(resumed, ["user-1"]);
  resilience.close();
});
