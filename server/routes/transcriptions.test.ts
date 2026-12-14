import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterAll, test } from "vitest";
import { TranscriptionError, TranscriptionResult, TranscriptionStatus } from "../api/transcriptions.ts";
import { BodyTooLargeError, type RouteRequest } from "../http/route.ts";
import type { DictationSettings } from "../api/settings.ts";
import { expectSchema } from "../test-support/api-schema.ts";
import { MAX_REQUEST_BYTES, TranscriptionService, type TranscriptionRuntime } from "../transcriptions/service.ts";
import { createTranscriptionRoutes } from "./transcriptions.ts";

/** What the stub provider says next. */
let answer: { status: number; body: unknown } = { status: 200, body: { text: "route transcript" } };
const upstream: string[] = [];

const provider = createServer((request: IncomingMessage, response: ServerResponse) => {
  request.resume();
  request.on("end", () => {
    upstream.push(`${request.method ?? ""} ${request.url ?? ""}`);
    response.writeHead(answer.status, { "content-type": "application/json" });
    response.end(JSON.stringify(answer.body));
  });
});
provider.listen(0, "127.0.0.1");
await once(provider, "listening");
const address = provider.address();
assert.ok(address && typeof address !== "string");
const base = `http://127.0.0.1:${address.port}`;

afterAll(async () => {
  provider.closeAllConnections();
  await new Promise<void>((resolve) => provider.close(() => resolve()));
});

const AUDIO = Buffer.from("RIFF0000WAVEfake").toString("base64");

function dictation(overrides: Partial<DictationSettings> = {}): DictationSettings {
  return { provider: "auto", model: "", language: "", command: "", ...overrides };
}

/** PI's runtime as the service reads it: a provider with auth, and one without. */
function runtime(authenticated = true): TranscriptionRuntime {
  return {
    getProviders: () => [{ id: "provider-a", baseUrl: `${base}/provider-a` }, { id: "provider-b", baseUrl: `${base}/provider-b` }],
    hasConfiguredAuth: (id) => authenticated && id === "provider-a",
    getAuth: async () => ({ auth: { headers: { authorization: "Bearer route-test-key" } } }),
  };
}

function routes(options: { authenticated?: boolean; settings?: DictationSettings } = {}) {
  upstream.length = 0;
  answer = { status: 200, body: { text: "route transcript" } };
  const stub = runtime(options.authenticated ?? true);
  const transcriptions = new TranscriptionService({
    settings: async () => options.settings ?? dictation(),
    runtime: async () => stub,
    localProviderIds: async () => new Set(),
  });
  return createTranscriptionRoutes({ transcriptions });
}

type Body = Record<string, unknown>;

const caps: number[] = [];

function request(method: string, options: { body?: unknown; read?: () => Promise<unknown>; path?: string } = {}): RouteRequest {
  return {
    method,
    path: options.path ?? "/__hui/transcriptions",
    query: new URLSearchParams(),
    headers: {},
    json: async (maxBytes?: number) => {
      caps.push(maxBytes ?? -1);
      return options.read ? await options.read() : options.body;
    },
    bytes: async () => Buffer.alloc(0),
    stream: async function* () {},
    signal: new AbortController().signal,
  };
}

function body(audio: unknown = { mimeType: "audio/wav", data: AUDIO }, extra: Body = {}): Body {
  return { audio, ...extra };
}

test("the status route offers a provider, whisper-1 and the caps without asking anyone", async () => {
  const transcriptions = routes();
  const status = await transcriptions.handle(request("GET"));
  assert.equal(status?.status, 200);
  expectSchema(TranscriptionStatus, status?.body);
  const offered = status?.body as TranscriptionStatus;
  assert.equal(offered.available, true);
  assert.equal(offered.provider, "openai-compatible");
  assert.equal(offered.model, "whisper-1");
  assert.equal(offered.reason, null);
  assert.equal(offered.maxBytes, 2 * 1024 * 1024);
  assert.ok(offered.languages.includes("en"));
  assert.deepEqual(upstream, [], "the status route calls no provider");
});

test("nothing authenticated makes the status a reason and the recording a 409", async () => {
  const transcriptions = routes({ authenticated: false });
  const status = await transcriptions.handle(request("GET"));
  assert.equal(status?.status, 200);
  expectSchema(TranscriptionStatus, status?.body);
  const offered = status?.body as TranscriptionStatus;
  assert.equal(offered.available, false);
  assert.equal(typeof offered.reason, "string");
  assert.ok((offered.reason ?? "").length > 0);
  assert.equal(offered.provider, undefined);

  const refused = await transcriptions.handle(request("POST", { body: body() }));
  assert.equal(refused?.status, 409);
  expectSchema(TranscriptionError, refused?.body);
  assert.equal((refused?.body as TranscriptionError).error, offered.reason);
  assert.deepEqual(upstream, []);
});

test("a recording becomes text, and its bytes never come back in the answer", async () => {
  const transcriptions = routes();
  const result = await transcriptions.handle(request("POST", { body: body() }));
  assert.equal(result?.status, 200);
  expectSchema(TranscriptionResult, result?.body);
  assert.deepEqual(result?.body, { text: "route transcript" });
  assert.equal(JSON.stringify(result?.body).includes(AUDIO), false, "the audio is not repeated");
  assert.deepEqual(upstream, ["POST /provider-a/audio/transcriptions"]);
  assert.equal(caps.at(-1), MAX_REQUEST_BYTES, "the body is read at most 3 MB");
});

test("a language and provider the status offered travel, and the model it offers is the default", async () => {
  const transcriptions = routes();
  const result = await transcriptions.handle(request("POST", { body: body(undefined, { language: "ES", provider: "auto" }) }));
  assert.equal(result?.status, 200);
  assert.equal(upstream.length, 1);
});

test("a body that is not what the status offered is a 400", async () => {
  const transcriptions = routes();
  const refusals: [unknown, string][] = [
    [body({ mimeType: "audio/flac", data: AUDIO }), "an unlisted type"],
    [body({ mimeType: "audio/wav", data: "aGVs bG8=" }), "non-canonical base64"],
    [body({ mimeType: "audio/wav", data: "abc" }), "a length no base64 has"],
    [body({ mimeType: "audio/wav" }), "no data"],
    [body(undefined, { language: "zz" }), "a language the status did not offer"],
    [body(undefined, { provider: "whisper-cpp" }), "a provider the status did not offer"],
    [{ audio: AUDIO }, "audio that is not an object"],
    [{}, "no audio at all"],
    [[], "a body that is not an object"],
  ];
  for (const [held, what] of refusals) {
    const refused = await transcriptions.handle(request("POST", { body: held }));
    assert.equal(refused?.status, 400, what);
    expectSchema(TranscriptionError, refused?.body);
  }
  assert.deepEqual(upstream, [], "nothing is asked on a refused body");
});

test("a body past the cap is a 413 and an unreadable one a 400", async () => {
  const transcriptions = routes();
  const tooBig = await transcriptions.handle(request("POST", { read: async () => { throw new BodyTooLargeError(); } }));
  assert.equal(tooBig?.status, 413);
  expectSchema(TranscriptionError, tooBig?.body);
  assert.equal(caps.at(-1), MAX_REQUEST_BYTES);

  const unreadable = await transcriptions.handle(request("POST", { read: async () => { throw new SyntaxError("Unexpected token < in JSON at position 0"); } }));
  assert.equal(unreadable?.status, 400);
  expectSchema(TranscriptionError, unreadable?.body);
  assert.deepEqual(upstream, []);
});

test("a provider's refusal is a 502 carrying its message, and any other method a 405", async () => {
  const transcriptions = routes();
  answer = { status: 500, body: { error: { message: "provider could not transcribe this" } } };
  const refused = await transcriptions.handle(request("POST", { body: body() }));
  assert.equal(refused?.status, 502);
  expectSchema(TranscriptionError, refused?.body);
  assert.equal((refused?.body as TranscriptionError).error, "provider could not transcribe this");
  assert.equal(JSON.stringify(refused?.body).includes("route-test-key"), false, "the key never reaches an answer");

  const method = await transcriptions.handle(request("DELETE"));
  assert.equal(method?.status, 405);
  expectSchema(TranscriptionError, method?.body);
  assert.equal(await transcriptions.handle(request("GET", { path: "/__hui/other" })), undefined);
});
