import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test, type TestContext } from "vitest";
import { waitFor } from "../test-support/wait-for.ts";
import { TranscriptionService } from "./service.ts";
import { transcriptionRuntimeSource } from "./runtime.ts";

const seen: { url: string; authorization: string | undefined }[] = [];
const upstream = createServer((request: IncomingMessage, response) => {
  request.resume();
  request.on("end", () => {
    seen.push({ url: request.url ?? "", authorization: request.headers.authorization });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ text: "from models.json" }));
  });
});
upstream.listen(0, "127.0.0.1");
await once(upstream, "listening");
const address = upstream.address();
assert.ok(address && typeof address !== "string");
const base = `http://127.0.0.1:${address.port}`;
afterAll(async () => {
  upstream.closeAllConnections();
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
});

const KEY = "sk-from-models-json-9f3a";
type Entry = { baseUrl: string; apiKey?: string; headers?: Record<string, string> };

/** A PI agent directory holding the given models.json providers, and a HUI providers directory with no credentials. */
async function directories(t: TestContext, providers: Record<string, Entry> | undefined) {
  const root = await mkdtemp(join(tmpdir(), "hui-dictation-runtime-"));
  t.onTestFinished(() => rm(root, { recursive: true, force: true }));
  const agentDir = join(root, "pi");
  const providersDir = join(root, "providers");
  await mkdir(agentDir);
  await mkdir(providersDir);
  const modelsPath = join(agentDir, "models.json");
  const write = async (next: Record<string, Entry> | undefined, mtime = new Date()) => {
    if (next === undefined) return rm(modelsPath, { force: true });
    await writeFile(modelsPath, JSON.stringify({ providers: Object.fromEntries(Object.entries(next).map(([id, entry]) => [id, {
      ...entry, api: "openai-completions", models: [{ id: "m" }],
    }])) }));
    await utimes(modelsPath, mtime, mtime);
  };
  await write(providers);
  const service = new TranscriptionService({
    settings: async () => ({ provider: "auto", model: "", language: "", command: "" }),
    runtime: transcriptionRuntimeSource(() => agentDir, providersDir),
    localProviderIds: async () => new Set(),
  });
  return { root, agentDir, write, service };
}

const recording = () => ({ mimeType: "audio/wav", bytes: Buffer.alloc(52), signal: new AbortController().signal });

test("a provider declared in PI's models.json transcribes with the key it carries", async (t) => {
  seen.length = 0;
  const { service } = await directories(t, { custom: { baseUrl: `${base}/v1`, apiKey: KEY } });
  const status = await service.status();
  assert.equal(status.available, true, status.reason ?? "");
  assert.deepEqual(await service.transcribe(recording()), { text: "from models.json" });
  assert.deepEqual(seen, [{ url: "/v1/audio/transcriptions", authorization: `Bearer ${KEY}` }]);
  assert.equal(JSON.stringify(status).includes(KEY), false, "the status never repeats the key");
});

test("an edit or removal of models.json is noticed without a restart", async (t) => {
  seen.length = 0;
  const { service, write } = await directories(t, undefined);
  assert.equal((await service.status()).available, false, "no models.json offers nothing");

  await write({ custom: { baseUrl: `${base}/one`, apiKey: KEY } }, new Date(Date.now() + 1_000));
  assert.equal((await service.status()).available, true, "a provider added later is offered");
  await service.transcribe(recording());
  assert.equal(seen.at(-1)?.url, "/one/audio/transcriptions");

  await write({ custom: { baseUrl: `${base}/two`, apiKey: KEY } }, new Date(Date.now() + 2_000));
  await service.transcribe(recording());
  assert.equal(seen.at(-1)?.url, "/two/audio/transcriptions", "an edited base URL is the one asked");

  await write({ custom: { baseUrl: `${base}/two` } }, new Date(Date.now() + 3_000));
  const withoutKey = await service.status();
  assert.equal(withoutKey.available, false, "a provider that lost its key is no longer offered");

  await write(undefined);
  const removed = await service.status();
  assert.equal(removed.available, false, "a removed models.json offers nothing");
  for (const surfaced of [withoutKey.reason, removed.reason]) assert.equal(String(surfaced).includes(KEY), false);
});

test("a provider whose header names the client session still transcribes, as no session carries one", async (t) => {
  const { service } = await directories(t, { custom: { baseUrl: `${base}/v1`, apiKey: KEY, headers: { "x-client-session-id": "${PI_CLIENT_SESSION_ID}" } } });
  assert.deepEqual(await service.transcribe(recording()), { text: "from models.json" });
});

test("an unchanged models.json keeps one runtime", async (t) => {
  const { agentDir } = await directories(t, { custom: { baseUrl: `${base}/v1`, apiKey: KEY } });
  const source = transcriptionRuntimeSource(() => agentDir, join(agentDir, "none"));
  assert.equal(await source(), await source(), "the second request reuses the first runtime");
});

test("a models.json key command runs without blocking the event loop", async (t) => {
  seen.length = 0;
  const { root, service } = await directories(t, undefined);
  const command = `touch '${root}/started'; while [ ! -e '${root}/ready' ]; do sleep 0.01; done; echo sk-command`;
  await writeFile(join(root, "pi", "models.json"), JSON.stringify({ providers: { custom: {
    baseUrl: `${base}/v1`, api: "openai-completions", apiKey: `!${command}`, models: [{ id: "m" }],
  } } }));
  const sent = service.transcribe(recording());
  await waitFor("the key command to start", () => existsSync(join(root, "started")));
  await writeFile(join(root, "ready"), "");
  assert.deepEqual(await sent, { text: "from models.json" });
  assert.equal(seen[0]?.authorization, "Bearer sk-command");
});
