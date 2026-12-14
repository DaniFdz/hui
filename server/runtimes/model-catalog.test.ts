import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Model } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { test, type TestContext, vi } from "vitest";
import { waitFor } from "../test-support/wait-for.ts";
import { catalogGeneration, catalogStore } from "./model-catalog.ts";

/** Newer than the model data HUI's pinned Pi ships, so the catalog overlay applies. */
const CATALOG_LAST_MODIFIED = new Date("2100-01-01T00:00:00Z").toUTCString();
const CATALOG_MODEL: Model<"anthropic-messages"> = { id: "claude-from-the-catalog", name: "Claude From The Catalog", provider: "anthropic", api: "anthropic-messages", baseUrl: "https://api.anthropic.com", reasoning: false,
    contextWindow: 200_000, maxTokens: 8_192, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
const CATALOG_ENTRY = { models: [CATALOG_MODEL], lastModified: Date.parse(CATALOG_LAST_MODIFIED) };

async function directory(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "hui-model-catalog-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Serves `<base>/api/models/providers/<id>` as pi.dev does, counting what asked. */
async function catalogServer(t: TestContext, options: { lastModified?: string; delayMs?: number } = {}): Promise<{ url: string; requests: string[] }> {
  const requests: string[] = [];
  const server: Server = createServer((request, response) => {
    const path = request.url ?? "";
    requests.push(path);
    if (!path.startsWith("/api/models/providers/")) { response.writeHead(404).end(); return; }
    const answer = () => {
      response.writeHead(200, { "content-type": "application/json", "last-modified": options.lastModified ?? CATALOG_LAST_MODIFIED });
      response.end(JSON.stringify([CATALOG_MODEL]));
    };
    if (options.delayMs) setTimeout(answer, options.delayMs);
    else answer();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.onTestFinished(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

/** Points the refresh at `url` for this test only, and undoes what a background pass keeps between tests. A key in the
 * developer's own shell would add its provider to every pass, so OpenAI's is removed too: the tests assert on the
 * provider each one configured, never on how many providers a machine happens to have. */
function useCatalog(t: TestContext, url: string) {
  const before = { catalog: process.env["HUI_MODEL_CATALOG_URL"], offline: process.env["PI_OFFLINE"], openai: process.env["OPENAI_API_KEY"] };
  process.env["HUI_MODEL_CATALOG_URL"] = url;
  delete process.env["PI_OFFLINE"];
  delete process.env["OPENAI_API_KEY"];
  t.onTestFinished(() => {
    for (const [key, value] of [["HUI_MODEL_CATALOG_URL", before.catalog], ["PI_OFFLINE", before.offline], ["OPENAI_API_KEY", before.openai]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    vi.resetModules();
  });
  vi.resetModules();
}

/** A fresh copy of the modules a catalog pass keeps its state in, so one test's pass never throttles the next. */
async function freshModules() {
  return { catalog: await import("./model-catalog.ts"), models: await import("./hui-models.ts") };
}

/** Nothing happening is the assertion here, so the window has to be real time. */
const quietWindow = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const ids = (models: readonly { id: string }[]) => models.map((model) => model.id);
const asked = (requests: readonly string[], provider: string) => requests.filter((path) => path.startsWith(`/api/models/providers/${provider}`));

async function connectedProvider(dir: string) {
  await writeFile(join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "sk-fixture" } }), { mode: 0o600 });
}

test("the catalog store round-trips through one file, survives a corrupt one and keeps both writers of this process", async (t) => {
  const dir = await directory(t);
  const entry = { models: [CATALOG_MODEL], lastModified: Date.parse(CATALOG_LAST_MODIFIED), checkedAt: 1 };
  const first = catalogStore(dir);
  const second = catalogStore(dir);
  assert.equal(await first.read("anthropic"), undefined);
  await Promise.all([first.write("anthropic", entry), second.write("openai", entry)]);
  assert.deepEqual(await first.read("anthropic"), entry);
  assert.deepEqual(await second.read("openai"), entry);
  const file = join(dir, "models-store.json");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { anthropic: entry, openai: entry });
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  await second.delete("openai");
  assert.equal(await first.read("openai"), undefined);

  await writeFile(file, "{ not a catalog");
  assert.equal(await first.read("anthropic"), undefined);
  await first.write("anthropic", entry);
  assert.deepEqual(await catalogStore(dir).read("anthropic"), entry);

  const blocked = join(dir, "blocked");
  await writeFile(blocked, "a file where the directory would be");
  const unwritable = catalogStore(blocked);
  await unwritable.write("anthropic", entry);
  assert.equal(await unwritable.read("anthropic"), undefined);
});

test("the store answers a repeated read from its parse of the same file generation, and picks up a new one", async (t) => {
  const dir = await directory(t);
  const store = catalogStore(dir);
  const file = join(dir, "models-store.json");
  const entry = (id: string) => ({ models: [{ ...CATALOG_MODEL, id }] });
  const written = new Date("2020-01-01T00:00:00Z");
  await writeFile(file, JSON.stringify({ anthropic: entry("one") }));
  await utimes(file, written, written);
  assert.deepEqual(await store.read("anthropic"), entry("one"));
  const size = (await stat(file)).size;
  const generation = await catalogGeneration(dir);

  // A write from outside this module, as a second process or the e2e makes, that leaves the file's generation alone:
  // what answers is the parse this store already holds.
  await writeFile(file, JSON.stringify({ anthropic: entry("two") }));
  await utimes(file, written, written);
  assert.equal((await stat(file)).size, size, "the replacement has the size the store last saw");
  assert.equal(await catalogGeneration(dir), generation, "and the generation the store last saw");
  assert.deepEqual(await store.read("anthropic"), entry("one"), "an unchanged generation reuses the parsed catalog");

  // A newer generation, with the same size, is read again.
  const later = new Date(written.getTime() + 1000);
  await utimes(file, later, later);
  assert.notEqual(await catalogGeneration(dir), generation);
  assert.deepEqual(await store.read("anthropic"), entry("two"), "a newer generation is read from the file");
});

test("models released after HUI's pinned data appear, and the next runtime restores them from the store", async (t) => {
  const dir = await directory(t);
  const agentDir = join(dir, "pi");
  const { url, requests } = await catalogServer(t);
  await connectedProvider(dir);
  useCatalog(t, url);
  const { models } = await freshModules();

  const runtime = await models.createHuiModelRuntime(dir);
  await waitFor("the catalog model in the HUI runtime", () => runtime.getModels("anthropic").some((model) => model.id === CATALOG_MODEL.id));
  assert.equal(asked(requests, "anthropic").length, 1, "the connected provider was asked once");
  assert.deepEqual(asked(requests, "openai"), [], "a provider with no credential is not asked");

  await mkdir(agentDir);
  await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: { anthropic: {} } }));
  await models.writeProviderSelections({ openai: { models: [] } }, dir);
  const session = await models.createSessionModelRuntime(agentDir, dir);
  assert(session.getModels("anthropic").some((model) => model.id === CATALOG_MODEL.id), "the combined session runtime restores it from the store");
});

test("a second pass inside the four-hour window sends no request", async (t) => {
  const dir = await directory(t);
  const { url, requests } = await catalogServer(t);
  await connectedProvider(dir);
  useCatalog(t, url);

  const runtime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, modelsStore: catalogStore(dir), catalogBaseUrl: url, allowModelNetwork: true });
  assert(ids(runtime.getModels("anthropic")).includes(CATALOG_MODEL.id));
  assert.equal(asked(requests, "anthropic").length, 1);
  await runtime.refresh({ allowNetwork: true, providers: ["anthropic"] });
  await runtime.refresh({ allowNetwork: true });
  assert.equal(asked(requests, "anthropic").length, 1, "a catalog checked minutes ago is not asked again");
});

test("a failing or unreachable catalog keeps the pinned list and never throws", async (t) => {
  const dir = await directory(t);
  await connectedProvider(dir);
  useCatalog(t, "http://127.0.0.1:1");
  const asked: string[] = [];
  const failing = createServer((request, response) => { asked.push(request.url ?? ""); response.writeHead(500).end("{}"); });
  await new Promise<void>((resolve) => failing.listen(0, "127.0.0.1", resolve));
  t.onTestFinished(() => new Promise<void>((resolve) => { failing.closeAllConnections(); failing.close(() => resolve()); }));
  const broken = `http://127.0.0.1:${(failing.address() as AddressInfo).port}`;

  for (const catalogBaseUrl of [broken, "http://127.0.0.1:1"]) {
    const runtime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, modelsStore: catalogStore(dir), catalogBaseUrl, allowModelNetwork: true });
    const listed = ids(runtime.getModels("anthropic"));
    assert(listed.length > 0, `the pinned models stay listed with ${catalogBaseUrl}`);
    assert(!listed.includes(CATALOG_MODEL.id));
  }
  assert(asked.some((path) => path.startsWith("/api/models/providers/anthropic")), "the failing catalog was asked");
});

test("a catalog pass leaves every models.json provider alone, so neither its key nor its header command runs", async (t) => {
  const dir = await directory(t);
  const agentDir = join(dir, "pi");
  await mkdir(agentDir);
  const keyMarker = join(dir, "the-key-command-ran");
  const headerMarker = join(dir, "the-header-command-ran");
  // Two refreshable built-ins, the ones a pass would otherwise ask: one whose API key is a command, one whose header is.
  await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: {
    anthropic: { apiKey: `!touch '${keyMarker}'; echo sk-fixture` },
    openai: { headers: { "x-token": `!touch '${headerMarker}'; echo token` } },
  } }));
  // OpenAI's own key too: pi resolves a provider's command header while it looks that credential up, so the header
  // command only runs for a provider whose request would be made.
  await writeFile(join(agentDir, "auth.json"), JSON.stringify({
    google: { type: "api_key", key: "sk-fixture" }, openai: { type: "api_key", key: "sk-fixture" },
  }), { mode: 0o600 });
  const { url, requests } = await catalogServer(t);
  useCatalog(t, url);
  const { models } = await freshModules();

  const runtime = await models.createSessionModelRuntime(agentDir, dir);
  const store = join(dir, "models-store.json");
  await waitFor("the background pass to reach the catalog", async () => (await readFile(store, "utf8").catch(() => "")).includes("google"));
  assert.equal(asked(requests, "google").length, 1, "the pass ran, and asked the provider models.json does not configure");
  assert.deepEqual(asked(requests, "anthropic"), [], "the provider whose key is a command is never asked");
  assert.deepEqual(asked(requests, "openai"), [], "neither is the one whose header is a command");
  assert.equal(await stat(keyMarker).catch(() => undefined), undefined, "the key command never ran");
  assert.equal(await stat(headerMarker).catch(() => undefined), undefined, "the header command never ran");
  assert(runtime.getModel("anthropic", "claude-sonnet-4-5") !== undefined, "both providers are still composed for requests");
});

test("a provider HUI connects is fetched even when models.json names it too", async (t) => {
  const dir = await directory(t);
  const agentDir = join(dir, "pi");
  await mkdir(agentDir);
  // HUI composes this provider from its own registry, so models.json's key, headers and base URL never apply to it.
  await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: { anthropic: { headers: { "x-note": "hello" } } } }));
  await connectedProvider(dir);
  await writeFile(join(dir, "models.json"), JSON.stringify({ anthropic: { models: [] } }));
  const { url, requests } = await catalogServer(t);
  useCatalog(t, url);
  const { models } = await freshModules();

  const runtime = await models.createSessionModelRuntime(agentDir, dir);
  await waitFor("the catalog model in the session runtime", () => runtime.getModels("anthropic").some((model) => model.id === CATALOG_MODEL.id));
  assert.equal(asked(requests, "anthropic").length, 1, "the connected provider was asked for the catalog");
});

test("a models.json HUI cannot parse this way runs no catalog pass at all", async (t) => {
  const dir = await directory(t);
  const agentDir = join(dir, "pi");
  await mkdir(agentDir);
  const marker = join(dir, "the-key-command-ran");
  // PI reads JSON with comments here; a parse that disagrees with PI may hide a provider whose command it would run.
  await writeFile(join(agentDir, "models.json"), `{\n  // the operator's own note\n  "providers": { "anthropic": { "apiKey": "!touch '${marker}'; echo sk-fixture" } }\n}`);
  await writeFile(join(agentDir, "auth.json"), JSON.stringify({ google: { type: "api_key", key: "sk-fixture" } }), { mode: 0o600 });
  const { url, requests } = await catalogServer(t);
  useCatalog(t, url);
  const { models } = await freshModules();

  await models.createSessionModelRuntime(agentDir, dir);
  await quietWindow(250);
  assert.deepEqual(requests, [], "no provider was asked");
  assert.equal(await stat(marker).catch(() => undefined), undefined, "the key command never ran");
});

test("a list read never aborts the catalog fetch it is meant to expose", async (t) => {
  const dir = await directory(t);
  const { url, requests } = await catalogServer(t, { delayMs: 250 });
  await connectedProvider(dir);
  useCatalog(t, url);
  const { catalog, models } = await freshModules();

  const runtime = await models.createHuiModelRuntime(dir);
  let refreshes = 0;
  const refresh = runtime.refresh.bind(runtime);
  runtime.refresh = (options) => { refreshes += 1; return refresh(options); };
  await catalog.restoreModelCatalog(runtime);
  assert.equal(refreshes, 0, "a read during a pass does not refresh the runtime");

  await waitFor("the catalog model the pass fetched", () => runtime.getModels("anthropic").some((model) => model.id === CATALOG_MODEL.id));
  assert.equal(asked(requests, "anthropic").length, 1, "the fetch landed, and the provider was asked once");
});

test("a runtime with models.json never restores, and one without restores once per store change", async (t) => {
  const dir = await directory(t);
  const agentDir = join(dir, "pi");
  await mkdir(agentDir);
  await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: { anthropic: {} } }));
  await writeFile(join(agentDir, "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "sk-fixture" } }), { mode: 0o600 });
  useCatalog(t, "http://127.0.0.1:1");
  const { catalog, models } = await freshModules();
  const writeStore = () => writeFile(join(dir, "models-store.json"), JSON.stringify({ anthropic: CATALOG_ENTRY }));
  const hasCatalogModel = (runtime: ModelRuntime) => runtime.getModels("anthropic").some((model) => model.id === CATALOG_MODEL.id);

  const session = await models.createSessionModelRuntime(agentDir, dir);
  const managed = await models.createHuiModelRuntime(dir);
  assert(!hasCatalogModel(managed), "the store holds no overlay yet");
  await writeStore();

  let refreshes = 0;
  const refresh = managed.refresh.bind(managed);
  managed.refresh = (options) => { refreshes += 1; return refresh(options); };
  await waitFor("the catalog model a runtime built earlier restores", async () => {
    await catalog.restoreModelCatalog(managed);
    return hasCatalogModel(managed);
  });
  // Only now that no pass is running does this ask about the rule itself: a runtime that loads models.json is never
  // registered for a restore, since refreshing it would reload that file under the session.
  await catalog.restoreModelCatalog(session);
  assert(!hasCatalogModel(session), "a runtime that loads models.json never reloads it for a catalog");
  const restored = refreshes;
  assert(restored > 0);
  await catalog.restoreModelCatalog(managed);
  assert.equal(refreshes, restored, "a store that did not change is not restored again");
});
