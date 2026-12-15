import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Model, ModelsStoreEntry } from "@earendil-works/pi-ai";
import { test, type TestContext, vi } from "vitest";
import { fileCredentialStore, setCredentialStoreFactory, type CredentialStore } from "../pi/provider-accounts.ts";
import { waitFor } from "../test-support/wait-for.ts";
import { fetchProviderModels, overlayCatalogEntry } from "./provider-model-overlay.ts";

const KEY = "sk-opencode-secret-fixture";
const MODEL_ID = "deepseek-v4.1-flash";
const PROVIDER_NAME = "DeepSeek V4.1 Flash 1214";
const PI_NAME = "DeepSeek V4.1 Flash 1017";
const PROVIDER_URL = "https://opencode.ai/inference/go/openai/v1/models";
const CATALOG_LAST_MODIFIED = new Date("2100-01-01T00:00:00Z").toUTCString();

const PI_MODEL: Model<"openai-completions"> = {
  id: MODEL_ID, name: PI_NAME, provider: "opencode-go", api: "openai-completions", baseUrl: "https://opencode.ai/zen/go/v1",
  reasoning: true, contextWindow: 128_000, maxTokens: 16_384, input: ["text"],
  cost: { input: 0.5, output: 2, cacheRead: 0.1, cacheWrite: 0.2, tiers: [{ inputTokensAbove: 200_000, input: 0.3, output: 1, cacheRead: 0.05, cacheWrite: 0.1 }] },
  compat: { supportsStore: false }, thinkingLevelMap: { minimal: null }, headers: { "x-fixture": "pi" },
};
const OTHER_MODEL: Model<"openai-completions"> = { ...PI_MODEL, id: "other-pi-model", name: "Other PI Model" };

function providerEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: MODEL_ID, object: "model", name: PROVIDER_NAME,
    limit: { context: 1_000_000, output: 384_000 },
    cost: { text: { input: { price: 0.15, cache: { read: 0.003 } }, output: { price: 0.6 } } },
    ...overrides,
  };
}

function providerPayload(entries: Record<string, unknown>[] = [providerEntry()]): unknown {
  return { object: "list", data: entries };
}

type FetchCall = { url: string; init?: RequestInit };
const urlOf = (input: string | URL | Request): string =>
  typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

function fakeFetch(respond: (url: string, call: FetchCall) => Response | Promise<Response>, calls: FetchCall[] = []) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const call = { url: urlOf(input), ...(init === undefined ? {} : { init }) };
    calls.push(call);
    return respond(call.url, call);
  }) as typeof globalThis.fetch;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

async function directory(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "hui-provider-overlay-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeDefaultKey(dir: string, key: string) {
  await writeFile(join(dir, "auth.json"), JSON.stringify({ "opencode-go": { type: "api_key", key } }), { mode: 0o600 });
}

async function writeAccounts(dir: string, accounts: { id: string; name: string; cooldownUntil?: number; key?: string; credential?: unknown }[]) {
  await writeFile(join(dir, "accounts.json"), JSON.stringify({
    "opencode-go": accounts.map(({ id, name, cooldownUntil }) => ({ id, name, ...(cooldownUntil === undefined ? {} : { cooldownUntil }) })),
  }), { mode: 0o600 });
  for (const account of accounts) {
    const path = account.id === "default" ? join(dir, "auth.json") : join(dir, "accounts", account.id, "auth.json");
    await mkdir(dirname(path), { recursive: true });
    if (account.credential !== undefined) await writeFile(path, JSON.stringify({ "opencode-go": account.credential }), { mode: 0o600 });
    else if (account.key !== undefined) await writeFile(path, JSON.stringify({ "opencode-go": { type: "api_key", key: account.key } }), { mode: 0o600 });
  }
}

function captureConsole(t: TestContext) {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  t.onTestFinished(() => { warn.mockRestore(); error.mockRestore(); log.mockRestore(); });
  return { warn, error, log };
}

async function fixtureServer(
  t: TestContext,
  handler: (request: IncomingMessage, headers: IncomingHttpHeaders, response: ServerResponse) => void,
): Promise<{ url: string }> {
  const server: Server = createServer((request, response) => handler(request, request.headers, response));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.onTestFinished(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** Each test's pass keeps state in model-catalog/hui-models, so reset the modules and point the pi.dev catalog at
 * the local fixture. PI_OFFLINE is cleared unless asked, and provider keys from the developer's shell are removed. */
async function freshRuntimeModules(t: TestContext, catalogUrl: string, options: { offline?: boolean } = {}) {
  const keys = ["HUI_MODEL_CATALOG_URL", "PI_OFFLINE", "OPENAI_API_KEY", "OPENCODE_API_KEY", "OPENCODE_GO_API_KEY"] as const;
  const before = Object.fromEntries(keys.map((key) => [key, process.env[key]])) as Record<(typeof keys)[number], string | undefined>;
  process.env["HUI_MODEL_CATALOG_URL"] = catalogUrl;
  if (options.offline) process.env["PI_OFFLINE"] = "1"; else delete process.env["PI_OFFLINE"];
  delete process.env["OPENAI_API_KEY"];
  delete process.env["OPENCODE_API_KEY"];
  delete process.env["OPENCODE_GO_API_KEY"];
  t.onTestFinished(() => {
    for (const key of keys) {
      const value = before[key];
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    vi.unstubAllGlobals();
    vi.resetModules();
  });
  vi.resetModules();
  return { catalog: await import("./model-catalog.ts"), models: await import("./hui-models.ts") };
}

test("provider metadata overrides only display fields of matching pi.dev catalog models", async (t) => {
  const dir = await directory(t);
  await writeDefaultKey(dir, KEY);
  const { warn, error } = captureConsole(t);
  const calls: FetchCall[] = [];
  const result = await fetchProviderModels(dir, "opencode-go", fakeFetch(
    () => jsonResponse(providerPayload([providerEntry(), { id: "upstream-only", name: "Upstream Only", limit: { context: 10, output: 5 } }])),
    calls,
  ));
  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, PROVIDER_URL);
  assert.equal(calls[0]!.init?.method, "GET");
  assert.equal(calls[0]!.init?.redirect, "error");
  assert.deepEqual(calls[0]!.init?.headers, { Authorization: `Bearer ${KEY}`, Accept: "application/json", "User-Agent": "HUI" });
  assert.equal(warn.mock.calls.length, 0);
  assert.equal(error.mock.calls.length, 0);

  const stored: ModelsStoreEntry = {
    models: [PI_MODEL, OTHER_MODEL], lastModified: 111, checkedAt: 222, etag: "\"fixture-etag\"",
  };
  const merged = overlayCatalogEntry(stored, result.overlay);
  assert.deepEqual(merged.models.map((model) => model.id), [MODEL_ID, "other-pi-model"], "upstream-only ids are never added");
  const model = merged.models[0] as Model<"openai-completions">;
  assert.equal(model.id, MODEL_ID);
  assert.equal(model.name, PROVIDER_NAME);
  assert.equal(model.contextWindow, 1_000_000);
  assert.equal(model.maxTokens, 384_000);
  assert.deepEqual(model.cost, { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0.2 }, "provider cost drops PI's stale tiers and keeps cacheWrite");
  assert.equal(model.provider, PI_MODEL.provider);
  assert.equal(model.api, PI_MODEL.api);
  assert.equal(model.baseUrl, PI_MODEL.baseUrl);
  assert.equal(model.reasoning, PI_MODEL.reasoning);
  assert.deepEqual(model.input, PI_MODEL.input);
  assert.deepEqual(model.compat, PI_MODEL.compat);
  assert.deepEqual(model.thinkingLevelMap, PI_MODEL.thinkingLevelMap);
  assert.deepEqual(model.headers, PI_MODEL.headers);
  assert.deepEqual(merged.models[1], OTHER_MODEL, "a model with no provider match is untouched");
  assert.equal(merged.lastModified, 111);
  assert.equal(merged.checkedAt, 222);
  assert.equal(merged.etag, "\"fixture-etag\"");
  assert.equal((stored.models[0] as Model<"openai-completions">).name, PI_NAME, "the overlay returns a new entry");
  assert.equal(overlayCatalogEntry(merged, result.overlay), merged, "an already-merged entry returns the same object");
});

test("a partial provider entry keeps pi.dev values for every field it does not supply", async (t) => {
  const dir = await directory(t);
  await writeDefaultKey(dir, KEY);
  captureConsole(t);
  const result = await fetchProviderModels(dir, "opencode-go", fakeFetch(() => jsonResponse(providerPayload([
    providerEntry({ name: undefined, limit: { context: 500_000 }, cost: { input: 0.2, output: 0, cacheRead: -1, cache_read: 0.03, cache_write: 0.4 } }),
  ]))));
  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  const merged = overlayCatalogEntry({ models: [PI_MODEL] }, result.overlay);
  const model = merged.models[0] as Model<"openai-completions">;
  assert.equal(model.name, PI_NAME, "a missing provider name keeps the pi.dev name");
  assert.equal(model.contextWindow, 500_000);
  assert.equal(model.maxTokens, PI_MODEL.maxTokens, "a missing output limit keeps the pi.dev limit");
  assert.deepEqual(model.cost, { input: 0.2, output: 0, cacheRead: 0.03, cacheWrite: 0.4 }, "snake_case cost aliases are accepted, a negative cost is ignored and existing fields stay without tiers");
});

test("every failed provider read resolves with a bounded reason and leaves the pi.dev catalog intact", async (t) => {
  const dir = await directory(t);
  await writeDefaultKey(dir, KEY);
  const { warn, error } = captureConsole(t);
  const scenarios: { name: string; respond: () => Response | Promise<Response>; reason: string }[] = [
    { name: "missing data", respond: () => jsonResponse({ object: "list", data: "BODY_MARKER" }), reason: "invalid-payload" },
    { name: "empty data", respond: () => jsonResponse({ object: "list", data: [] }), reason: "invalid-payload" },
    { name: "no usable entries", respond: () => jsonResponse({ object: "list", data: [{ id: MODEL_ID }] }), reason: "invalid-payload" },
    { name: "non-JSON", respond: () => new Response("BODY_MARKER <html>not json", { status: 200 }), reason: "invalid-json" },
    { name: "429", respond: () => new Response("BODY_MARKER", { status: 429 }), reason: "http-429" },
    { name: "403", respond: () => new Response("BODY_MARKER", { status: 403 }), reason: "http-403" },
    { name: "401", respond: () => new Response("BODY_MARKER", { status: 401 }), reason: "http-401" },
    { name: "500", respond: () => new Response("BODY_MARKER", { status: 500 }), reason: "http-500" },
    { name: "oversized body", respond: () => new Response("BODY_MARKER" + "x".repeat(128_001), { status: 200 }), reason: "oversized" },
    { name: "timeout", respond: () => { throw Object.assign(new Error(`BODY_MARKER ${KEY}`), { name: "TimeoutError" }); }, reason: "timeout" },
    { name: "network", respond: () => { throw new TypeError(`BODY_MARKER ${KEY}`); }, reason: "network" },
  ];
  const stored: ModelsStoreEntry = { models: [PI_MODEL] };
  for (const scenario of scenarios) {
    warn.mockClear();
    error.mockClear();
    const result = await fetchProviderModels(dir, "opencode-go", fakeFetch(scenario.respond));
    assert.equal(result.status, "failed", scenario.name);
    if (result.status === "failed") assert.equal(result.reason, scenario.reason, scenario.name);
    const untouched = overlayCatalogEntry(stored, new Map());
    assert.deepEqual(untouched, stored, `${scenario.name} keeps the pi.dev catalog`);
    assert.equal(warn.mock.calls.length, 1, `${scenario.name} logs one line`);
    const line = String(warn.mock.calls[0]![0]);
    assert(line.includes("[hui] opencode-go model catalog overlay skipped:"), scenario.name);
    assert(line.includes(scenario.reason), scenario.name);
    assert(!line.includes(KEY), `${scenario.name} logs no key`);
    assert(!line.includes("BODY_MARKER"), `${scenario.name} logs no response body`);
    assert.equal(error.mock.calls.length, 0, scenario.name);
  }
});

test("a provider whose accounts hold no readable api key fails safely without a request", async (t) => {
  const dir = await directory(t);
  await writeAccounts(dir, [{ id: "default", name: "Account 1", credential: { type: "oauth", access: "fixture-access", refresh: "fixture-refresh", expires: 1 } }]);
  const { warn } = captureConsole(t);
  let requests = 0;
  const result = await fetchProviderModels(dir, "opencode-go", fakeFetch(() => { requests += 1; return jsonResponse(providerPayload()); }));
  assert.deepEqual(result, { status: "failed", reason: "unreadable credential" });
  assert.equal(requests, 0);
  assert.equal(warn.mock.calls.length, 1);
  const line = String(warn.mock.calls[0]![0]);
  assert(line.includes("opencode-go") && line.includes("unreadable credential"));
  assert(!line.includes("fixture-access"));
});

test("a provider with no connected account makes no request, creates no file and logs nothing", async (t) => {
  const dir = await directory(t);
  const { warn, error } = captureConsole(t);
  let requests = 0;
  const fetcher = fakeFetch(() => { requests += 1; return jsonResponse(providerPayload()); });
  assert.deepEqual(await fetchProviderModels(dir, "opencode-go", fetcher), { status: "skipped", reason: "not-connected" });
  assert.deepEqual(await fetchProviderModels(dir, "anthropic", fetcher), { status: "skipped", reason: "unsupported" });
  assert.equal(requests, 0);
  assert.equal(warn.mock.calls.length, 0);
  assert.equal(error.mock.calls.length, 0);
  assert.deepEqual(await readdir(dir), [], "a provider with no accounts creates no accounts.json or auth.json");
});

test("another provider's auth file leaves the managed provider not connected and creates nothing", async (t) => {
  const dir = await directory(t);
  await writeFile(join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "sk-anthropic-fixture" } }), { mode: 0o600 });
  const { warn, error } = captureConsole(t);
  let requests = 0;
  const result = await fetchProviderModels(dir, "opencode-go", fakeFetch(() => { requests += 1; return jsonResponse(providerPayload()); }));
  assert.deepEqual(result, { status: "skipped", reason: "not-connected" });
  assert.equal(requests, 0);
  assert.equal(warn.mock.calls.length, 0);
  assert.equal(error.mock.calls.length, 0);
  assert.deepEqual(await readdir(dir), ["auth.json"], "no accounts.json is created");
});

test("a listed account without its auth file fails unreadable without creating a file or a request", async (t) => {
  const dir = await directory(t);
  const accountId = "55555555-5555-4555-8555-555555555555";
  await writeFile(join(dir, "accounts.json"), JSON.stringify({
    "opencode-go": [{ id: accountId, name: "Account 2" }],
  }), { mode: 0o600 });
  const { warn } = captureConsole(t);
  let requests = 0;
  const result = await fetchProviderModels(dir, "opencode-go", fakeFetch(() => { requests += 1; return jsonResponse(providerPayload()); }));
  assert.deepEqual(result, { status: "failed", reason: "unreadable credential" });
  assert.equal(requests, 0);
  assert.equal(warn.mock.calls.length, 1);
  await assert.rejects(readFile(join(dir, "accounts", accountId, "auth.json"), "utf8"), { code: "ENOENT" }, "no account auth file is created");
  assert.deepEqual(await readdir(dir), ["accounts.json"], "no accounts directory is created");
});

test("a worker's brokered credential store lets the overlay fetch with the gateway-held key", async (t) => {
  const dir = await directory(t);
  await writeFile(join(dir, "accounts.json"), JSON.stringify({
    "opencode-go": [{ id: "default", name: "Account 1" }],
  }), { mode: 0o600 });
  const seen: string[] = [];
  const brokered = "sk-brokered-remote-fixture";
  setCredentialStoreFactory((path) => {
    seen.push(path);
    return {
      read: async (providerId: string) => providerId === "opencode-go" ? { type: "api_key", key: brokered } : undefined,
      list: async () => [],
      modify: async () => undefined,
      delete: async () => undefined,
    } as unknown as CredentialStore;
  });
  t.onTestFinished(() => setCredentialStoreFactory(fileCredentialStore));
  captureConsole(t);
  const calls: FetchCall[] = [];
  const result = await fetchProviderModels(dir, "opencode-go", fakeFetch(() => jsonResponse(providerPayload()), calls));
  assert.equal(result.status, "ok");
  assert.deepEqual(seen, [join(dir, "auth.json")], "the default account's credential is read through the credential store");
  assert.equal(calls.length, 1);
  assert.equal((calls[0]!.init?.headers as Record<string, string>)["Authorization"], `Bearer ${brokered}`);
  await assert.rejects(readFile(join(dir, "auth.json"), "utf8"), { code: "ENOENT" }, "the brokered read creates no local auth file");
});

test("a credential store read failure is treated as unreadable without a request", async (t) => {
  const dir = await directory(t);
  await writeFile(join(dir, "accounts.json"), JSON.stringify({
    "opencode-go": [{ id: "default", name: "Account 1" }],
  }), { mode: 0o600 });
  setCredentialStoreFactory(() => ({
    read: async () => { throw new Error("broker unavailable BODY_MARKER"); },
    list: async () => [],
    modify: async () => undefined,
    delete: async () => undefined,
  }) as unknown as CredentialStore);
  t.onTestFinished(() => setCredentialStoreFactory(fileCredentialStore));
  const { warn } = captureConsole(t);
  let requests = 0;
  const result = await fetchProviderModels(dir, "opencode-go", fakeFetch(() => { requests += 1; return jsonResponse(providerPayload()); }));
  assert.deepEqual(result, { status: "failed", reason: "unreadable credential" });
  assert.equal(requests, 0);
  assert.equal(warn.mock.calls.length, 1);
  assert(!String(warn.mock.calls[0]![0]).includes("BODY_MARKER"));
});

test("when every readable account is cooling down the pass skips quietly without a request", async (t) => {
  const dir = await directory(t);
  const second = "66666666-6666-4666-8666-666666666666";
  await writeAccounts(dir, [
    { id: "default", name: "Account 1", key: "sk-first-account", cooldownUntil: Date.now() + 60_000 },
    { id: second, name: "Account 2", key: "sk-second-account", cooldownUntil: Date.now() + 60_000 },
  ]);
  const { warn, error } = captureConsole(t);
  let requests = 0;
  const result = await fetchProviderModels(dir, "opencode-go", fakeFetch(() => { requests += 1; return jsonResponse(providerPayload()); }));
  assert.deepEqual(result, { status: "skipped", reason: "cooling-down" });
  assert.equal(requests, 0);
  assert.equal(warn.mock.calls.length, 0);
  assert.equal(error.mock.calls.length, 0);
});

test("a cooling-down account is skipped and the next connected account answers", async (t) => {
  const dir = await directory(t);
  const second = "11111111-1111-4111-8111-111111111111";
  await writeAccounts(dir, [
    { id: "default", name: "Account 1", key: "sk-first-account", cooldownUntil: Date.now() + 60_000 },
    { id: second, name: "Account 2", key: "sk-second-account" },
  ]);
  captureConsole(t);
  const calls: FetchCall[] = [];
  const result = await fetchProviderModels(dir, "opencode-go", fakeFetch(() => jsonResponse(providerPayload()), calls));
  assert.equal(result.status, "ok");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, PROVIDER_URL);
  assert.equal((calls[0]!.init?.headers as Record<string, string>)["Authorization"], "Bearer sk-second-account");
});

test("a rejected account falls through to the next account in priority order", async (t) => {
  const dir = await directory(t);
  const second = "22222222-2222-4222-8222-222222222222";
  await writeAccounts(dir, [
    { id: "default", name: "Account 1", key: "sk-first-account" },
    { id: second, name: "Account 2", key: "sk-second-account" },
  ]);
  const { warn } = captureConsole(t);
  const seen: string[] = [];
  const result = await fetchProviderModels(dir, "opencode-go", fakeFetch((url, call) => {
    assert.equal(url, PROVIDER_URL);
    seen.push((call.init?.headers as Record<string, string>)["Authorization"]!);
    return seen.length === 1 ? new Response("denied", { status: 401 }) : jsonResponse(providerPayload());
  }));
  assert.equal(result.status, "ok");
  assert.deepEqual(seen, ["Bearer sk-first-account", "Bearer sk-second-account"]);
  assert.equal(warn.mock.calls.length, 0);
});

test("a stalled attempt hits the one overall budget, logs exactly one line and stops before the next account", async (t) => {
  const dir = await directory(t);
  const second = "44444444-4444-4444-8444-444444444444";
  await writeAccounts(dir, [
    { id: "default", name: "Account 1", key: "sk-first-account" },
    { id: second, name: "Account 2", key: "sk-second-account" },
  ]);
  const { warn } = captureConsole(t);
  let requests = 0;
  const signals: AbortSignal[] = [];
  const started = Date.now();
  const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
    requests += 1;
    const signal = init?.signal;
    assert(signal instanceof AbortSignal, "the fetch receives the pass's abort signal");
    signals.push(signal);
    return await new Promise<Response>((_resolve, reject) => {
      const abort = () => reject(Object.assign(new Error("BODY_MARKER"), { name: "AbortError" }));
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    });
  }) as typeof globalThis.fetch;
  const result = await fetchProviderModels(dir, "opencode-go", fetcher, 50);
  const elapsed = Date.now() - started;
  assert.deepEqual(result, { status: "failed", reason: "timeout" });
  assert.equal(requests, 1, "the overall budget stops the pass instead of trying the next account");
  assert(signals[0]!.aborted, "the shared signal aborted the request");
  assert(elapsed < 1_000, "one overall budget bounds the pass, not one timeout per account");
  assert.equal(warn.mock.calls.length, 1);
  const line = String(warn.mock.calls[0]![0]);
  assert(line.includes("opencode-go") && line.includes("timeout"));
  assert(!line.includes("BODY_MARKER") && !line.includes("sk-first-account"));
});

test("a stalled brokered credential read hits the pass budget and logs one bounded line", async (t) => {
  const dir = await directory(t);
  await writeFile(join(dir, "accounts.json"), JSON.stringify({
    "opencode-go": [{ id: "default", name: "Account 1" }],
  }), { mode: 0o600 });
  setCredentialStoreFactory(() => ({
    read: () => new Promise(() => {}),
    list: async () => [],
    modify: async () => undefined,
    delete: async () => undefined,
  }) as unknown as CredentialStore);
  t.onTestFinished(() => setCredentialStoreFactory(fileCredentialStore));
  const { warn } = captureConsole(t);
  let requests = 0;
  const started = Date.now();
  const result = await fetchProviderModels(dir, "opencode-go", fakeFetch(() => { requests += 1; return jsonResponse(providerPayload()); }), 50);
  const elapsed = Date.now() - started;
  assert.deepEqual(result, { status: "failed", reason: "timeout" });
  assert.equal(requests, 0);
  assert(elapsed < 1_000, "the abort budget bounds a broker read that ignores its signal");
  assert.equal(warn.mock.calls.length, 1);
  const line = String(warn.mock.calls[0]![0]);
  assert(line.includes("opencode-go") && line.includes("timeout"));
});

test("an unsafe provider name or impossible limit keeps pi.dev values, and maxTokens is clamped to a lowered context", async (t) => {
  const dir = await directory(t);
  await writeDefaultKey(dir, KEY);
  captureConsole(t);
  for (const bad of ["x".repeat(121), "Evil\u202Ename", "Line\u2028Break", "Bell\u0007Name", " Leading Space", "Trailing Space ", "Lone\uD800Surrogate"]) {
    const result = await fetchProviderModels(dir, "opencode-go", fakeFetch(() => jsonResponse(providerPayload([providerEntry({ name: bad })]))));
    assert.equal(result.status, "ok", bad);
    if (result.status !== "ok") return;
    const model = overlayCatalogEntry({ models: [PI_MODEL] }, result.overlay).models[0] as Model<"openai-completions">;
    assert.equal(model.name, PI_NAME, "an unsafe provider name keeps the pi.dev name");
  }
  const huge = await fetchProviderModels(dir, "opencode-go", fakeFetch(() => jsonResponse(providerPayload([
    providerEntry({ name: PROVIDER_NAME, limit: { context: 100_000_001, output: 100_000_001 } }),
  ]))));
  assert.equal(huge.status, "ok");
  if (huge.status !== "ok") return;
  const unchanged = overlayCatalogEntry({ models: [PI_MODEL] }, huge.overlay).models[0] as Model<"openai-completions">;
  assert.equal(unchanged.contextWindow, PI_MODEL.contextWindow, "an over-limit context window is ignored");
  assert.equal(unchanged.maxTokens, PI_MODEL.maxTokens, "an over-limit output limit is ignored");
  const lowered = await fetchProviderModels(dir, "opencode-go", fakeFetch(() => jsonResponse(providerPayload([
    providerEntry({ name: PROVIDER_NAME, limit: { context: 8_000 } }),
  ]))));
  assert.equal(lowered.status, "ok");
  if (lowered.status !== "ok") return;
  const clamped = overlayCatalogEntry({ models: [PI_MODEL] }, lowered.overlay).models[0] as Model<"openai-completions">;
  assert.equal(clamped.contextWindow, 8_000);
  assert.equal(clamped.maxTokens, 8_000, "merged maxTokens is clamped to the provider's lower context window");
});

test("the stored key reaches only the fixed provider origin and never the pi.dev catalog or a payload", async (t) => {
  const dir = await directory(t);
  await writeDefaultKey(dir, KEY);
  const providerRequests: { method: string; url: string; headers: IncomingHttpHeaders }[] = [];
  const provider = await fixtureServer(t, (request, headers, response) => {
    providerRequests.push({ method: request.method ?? "", url: request.url ?? "", headers });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(providerPayload()));
  });
  const piDevRequests: { url: string; headers: IncomingHttpHeaders }[] = [];
  const piDev = await fixtureServer(t, (request, headers, response) => {
    const path = request.url ?? "";
    piDevRequests.push({ url: path, headers });
    if (!path.startsWith("/api/models/providers/")) { response.writeHead(404).end(); return; }
    response.writeHead(200, { "content-type": "application/json", "last-modified": CATALOG_LAST_MODIFIED });
    response.end(JSON.stringify([{ ...PI_MODEL, provider: "opencode-go" }]));
  });
  const realFetch = globalThis.fetch;
  const calls: FetchCall[] = [];
  const providerOrigin = (url: string) => {
    try { return new URL(url).origin === new URL(PROVIDER_URL).origin; } catch { return false; }
  };
  vi.stubGlobal("fetch", fakeFetch(async (url, call) => {
    if (providerOrigin(url)) {
      const target = new URL(url);
      return realFetch(`${provider.url}${target.pathname}${target.search}`, call.init);
    }
    return realFetch(url, call.init);
  }, calls));
  const { warn, error, log } = captureConsole(t);
  const { models } = await freshRuntimeModules(t, piDev.url);
  const { ProviderService } = await import("../pi/providers.ts");

  const runtime = await models.createHuiModelRuntime(dir);
  const service = new ProviderService(dir);
  await waitFor("the runtime that ran the pass to show the merged name", () => runtime.getModel("opencode-go", MODEL_ID)?.name === PROVIDER_NAME);
  assert.equal(runtime.getModel("opencode-go", MODEL_ID)?.name, PROVIDER_NAME);
  const snapshot = await waitFor("the provider snapshot to show the merged name", async () => {
    const current = await service.snapshot();
    const model = current.providers.find((entry) => entry.id === "opencode-go")?.models.find((entry) => entry.id === MODEL_ID);
    return model?.name === PROVIDER_NAME ? current : undefined;
  });
  assert.equal(snapshot.providers.find((entry) => entry.id === "opencode-go")?.models.find((entry) => entry.id === MODEL_ID)?.name, PROVIDER_NAME);

  const providerOriginCalls = calls.filter((call) => providerOrigin(call.url));
  assert.equal(providerOriginCalls.length, 1, "the fixed provider endpoint is asked once");
  assert.equal(providerOriginCalls[0]!.url, PROVIDER_URL);
  assert.equal(providerOriginCalls[0]!.init?.method, "GET");
  assert.equal(providerOriginCalls[0]!.init?.redirect, "error");
  assert.deepEqual(providerOriginCalls[0]!.init?.headers, { Authorization: `Bearer ${KEY}`, Accept: "application/json", "User-Agent": "HUI" });
  assert.equal(providerRequests.length, 1);
  assert.equal(providerRequests[0]!.method, "GET");
  assert.equal(providerRequests[0]!.url, "/inference/go/openai/v1/models");
  assert.equal(providerRequests[0]!.headers.authorization, `Bearer ${KEY}`);

  assert(piDevRequests.length > 0, "the pi.dev catalog was fetched");
  for (const request of piDevRequests) {
    assert.equal(request.headers.authorization, undefined, "the pi.dev catalog receives no Authorization header");
    assert(!JSON.stringify(request.headers).includes(KEY), "the pi.dev catalog receives no key");
  }
  for (const call of calls.filter((entry) => !providerOrigin(entry.url))) {
    assert(!JSON.stringify(call.init?.headers ?? {}).includes(KEY), "no other origin receives the key");
    assert(!JSON.stringify(call.init?.headers ?? {}).includes("Bearer"), "no other origin receives a bearer token");
  }
  const store = await readFile(join(dir, "models-store.json"), "utf8");
  assert(store.includes(PROVIDER_NAME));
  assert(!store.includes(KEY), "the models store never holds the key");
  assert(!JSON.stringify(snapshot).includes(KEY), "the provider snapshot never holds the key");
  assert.equal(warn.mock.calls.length, 0, "a successful overlay logs nothing");
  for (const spy of [warn, error, log]) {
    for (const call of spy.mock.calls) assert(!call.map(String).join(" ").includes(KEY), "console output never holds the key");
  }
  assert.equal(providerRequests.length, 1, "later snapshot and read calls trigger no additional provider request");
  assert(runtime.getModels("opencode-go").length > 0, "the runtime still lists the provider");
});

test("a malformed stored entry or model is left untouched by the overlay", () => {
  const overlay = new Map([[MODEL_ID, { name: PROVIDER_NAME, contextWindow: 1_000_000 }]]);
  const noModels = { models: null } as unknown as ModelsStoreEntry;
  assert.equal(overlayCatalogEntry(noModels, overlay), noModels);
  const badModel = { models: [null, { id: MODEL_ID, name: PI_NAME }] } as unknown as ModelsStoreEntry;
  const merged = overlayCatalogEntry(badModel, overlay);
  assert.equal(merged.models[0], null);
  assert.equal(merged.models[1]?.name, PROVIDER_NAME);
  const nullEntry = null as unknown as ModelsStoreEntry;
  assert.equal(overlayCatalogEntry(nullEntry, overlay), nullEntry);
});
