import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterAll, test } from "vitest";
import type { DictationSettings } from "../api/settings.ts";
import { TranscriptionUpstreamError } from "./openai-compatible.ts";
import {
  DEFAULT_TRANSCRIPTION_MODEL, MAX_AUDIO_BYTES, MAX_TRANSCRIPT_CHARS, TranscriptionInputError, TranscriptionService,
  TranscriptionUnavailableError, type TranscriptionRuntime,
} from "./service.ts";

type Recorded = { method: string; url: string; headers: IncomingMessage["headers"]; fields: string[]; filenames: string[]; body: Buffer };

const recorded: Recorded[] = [];
/** What the stub provider answers next. */
let answer: { status: number; body: unknown } = { status: 200, body: { text: "stub transcript" } };

const provider = createServer((request: IncomingMessage, response: ServerResponse) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const body = Buffer.concat(chunks);
    const text = body.toString("latin1");
    recorded.push({
      method: request.method ?? "",
      url: request.url ?? "",
      headers: request.headers,
      fields: [...text.matchAll(/ name="([^"]+)"/gu)].map((match) => match[1] ?? ""),
      filenames: [...text.matchAll(/filename="([^"]+)"/gu)].map((match) => match[1] ?? ""),
      body,
    });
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

/** A tiny but valid WAV: a 44-byte header and four silent 16-bit samples. */
function wav(): Buffer {
  const samples = Buffer.alloc(8);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + samples.length, 4);
  header.write("WAVE", 8, "latin1");
  header.write("fmt ", 12, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]);
}

const AUDIO = wav();

function dictation(overrides: Partial<DictationSettings> = {}): DictationSettings {
  return { provider: "auto", model: "", language: "", command: "", ...overrides };
}

type StubProvider = { id: string; baseUrl?: string; authenticated?: boolean };

/** PI's runtime as this service reads it: a provider list, which of them hold auth, and the headers it resolves. */
function runtime(providers: StubProvider[]): TranscriptionRuntime {
  return {
    getProviders: () => providers.map(({ id, baseUrl }) => ({ id, ...(baseUrl === undefined ? {} : { baseUrl }) })),
    hasConfiguredAuth: (id) => providers.find((entry) => entry.id === id)?.authenticated !== false,
    getAuth: async (id) => ({ auth: { headers: { authorization: `Bearer key-of-${id}`, "x-withdrawn": null } } }),
  };
}

/** A service over the stub provider, with a fresh request log and the stub's next answer. */
function fresh(providers: StubProvider[] = [{ id: "chosen", baseUrl: `${base}/chosen` }], settings = dictation(), local: string[] = []) {
  recorded.length = 0;
  answer = { status: 200, body: { text: "stub transcript" } };
  const stub = runtime(providers);
  return new TranscriptionService({
    settings: async () => settings,
    runtime: async () => stub,
    localProviderIds: async () => new Set(local),
  });
}

function audio(mimeType = "audio/wav", bytes = AUDIO) {
  return { mimeType, bytes, signal: new AbortController().signal };
}

test("auto picks the first provider with a base URL and auth, skipping local servers and the AI gateway", async () => {
  const transcriptions = fresh([
    { id: "no-key", baseUrl: `${base}/no-key`, authenticated: false },
    { id: "no-url" },
    { id: "llama-local", baseUrl: `${base}/llama-local` },
    { id: "gateway", baseUrl: "https://ai-gateway.example.com/v1" },
    { id: "chosen", baseUrl: `${base}/chosen/` },
    { id: "later", baseUrl: `${base}/later` },
  ], dictation(), ["llama-local"]);

  const status = await transcriptions.status();
  assert.deepEqual(
    { ...status, languages: status.languages.length },
    { available: true, provider: "openai-compatible", model: DEFAULT_TRANSCRIPTION_MODEL, reason: null, maxBytes: MAX_AUDIO_BYTES, languages: 100 },
  );
  assert.ok(status.languages.includes("en"), "the offered languages are Whisper's own codes");
  assert.equal(recorded.length, 0, "the status route asks no provider");

  const result = await transcriptions.transcribe(audio());
  assert.deepEqual(result, { text: "stub transcript" });
  assert.equal(recorded.length, 1, "one POST is exactly one upstream request");
  assert.equal(recorded[0]?.method, "POST");
  assert.equal(recorded[0]?.url, "/chosen/audio/transcriptions", "the base URL's trailing slash is trimmed");
  assert.equal(recorded[0]?.headers["authorization"], "Bearer key-of-chosen", "the provider's own auth headers travel");
  assert.equal("x-withdrawn" in (recorded[0]?.headers ?? {}), false, "a header the auth withdrew is not sent");
  assert.deepEqual(recorded[0]?.fields, ["file", "model"], "the model travels with the file, and no language was named");
  assert.equal(recorded[0]?.filenames[0], "audio.wav");
  assert.equal(recorded[0]?.body.includes(AUDIO), true, "the recording's own bytes are the upload");
});

test("an explicit provider that cannot answer states the reason and refuses the request", async () => {
  const transcriptions = fresh([
    { id: "chosen", baseUrl: `${base}/chosen` },
    { id: "no-key", baseUrl: `${base}/no-key`, authenticated: false },
  ], dictation({ provider: "no-key" }));

  const status = await transcriptions.status();
  assert.equal(status.available, false);
  assert.equal(status.reason?.includes("no-key"), true, status.reason ?? "");
  assert.equal(status.provider, undefined, "nothing is offered when nothing can answer");
  assert.equal(status.model, undefined);
  assert.equal(recorded.length, 0);

  await assert.rejects(transcriptions.transcribe(audio()), (error: unknown) => {
    assert.ok(error instanceof TranscriptionUnavailableError);
    assert.equal(error.message.includes("key-of-"), false, "a reason never repeats a credential");
    return true;
  });
  assert.equal(recorded.length, 0, "no provider is asked what it cannot answer");
});

test("nothing authenticated is a status-level reason instead of an empty offer", async () => {
  const transcriptions = fresh([{ id: "no-key", baseUrl: `${base}/no-key`, authenticated: false }]);
  const status = await transcriptions.status();
  assert.equal(status.available, false);
  assert.equal(typeof status.reason, "string");
  assert.match(status.reason ?? "", /provider/iu);
  await assert.rejects(transcriptions.transcribe(audio()), TranscriptionUnavailableError);
});

test("the operator's model and language travel upstream instead of whisper-1", async () => {
  const transcriptions = fresh(undefined, dictation({ model: "whisper-large-v3" }));
  await transcriptions.transcribe(audio("audio/webm", Buffer.from("webm bytes")));
  assert.deepEqual(recorded[0]?.fields, ["file", "model"], "a model the operator named is sent");
  assert.equal(recorded[0]?.filenames[0], "audio.webm", "the upload names the format in its extension");

  const spanish = fresh();
  await spanish.transcribe({ ...audio(), language: "es" });
  assert.deepEqual(recorded[0]?.fields, ["file", "model", "language"]);
});

test("the type allowlist and the 2 MB cap refuse a recording before any provider is asked", async () => {
  const transcriptions = fresh();
  await assert.rejects(transcriptions.transcribe(audio("audio/flac", AUDIO)), (error: unknown) => {
    assert.ok(error instanceof TranscriptionInputError);
    assert.equal(error.message.includes("audio/wav"), true, error.message);
    return true;
  });
  await assert.rejects(transcriptions.transcribe(audio("audio/wav", Buffer.alloc(MAX_AUDIO_BYTES + 1))), (error: unknown) => {
    assert.ok(error instanceof TranscriptionInputError);
    assert.equal(error.message.includes("2 MB"), true, error.message);
    return true;
  });
  assert.equal(recorded.length, 0);
});

test("a transcript is trimmed and cut to 8000 characters, and its language and length come back", async () => {
  const transcriptions = fresh();
  answer = { status: 200, body: { text: `  ${"x".repeat(9_000)}\n`, language: " en ", duration: 1.25, extra: true } };
  const result = await transcriptions.transcribe(audio());
  assert.equal(result.text.length, MAX_TRANSCRIPT_CHARS);
  assert.equal(result.language, "en");
  assert.equal(result.durationMs, 1_250, "Whisper's seconds are the payload's milliseconds");
});

test("a provider's refusal is a typed failure carrying its own message and nothing else", async () => {
  const transcriptions = fresh(undefined, dictation(), []);
  for (const status of [401, 500]) {
    recorded.length = 0;
    answer = { status, body: { error: { message: `upstream says no (${status})` } } };
    await assert.rejects(transcriptions.transcribe({ ...audio(), language: "en" }), (error: unknown) => {
      assert.ok(error instanceof TranscriptionUpstreamError);
      assert.equal(error.message, `upstream says no (${status})`);
      for (const secret of ["Bearer key-of-chosen", AUDIO.toString("base64").slice(0, 16), "x-withdrawn", "audio/wav"]) {
        assert.equal(error.message.includes(secret), false, `the failure repeated ${secret}`);
      }
      return true;
    });
    assert.equal(recorded.length, 1, "a refusal is not retried here");
  }

  answer = { status: 200, body: { not: "a transcript" } };
  await assert.rejects(
    transcriptions.transcribe(audio()),
    (error: unknown) => error instanceof TranscriptionUpstreamError && error.message === "The provider answered without any text.",
  );
});

test("a provider that does not answer becomes a typed failure instead of a hang", async () => {
  const transcriptions = fresh([{ id: "unreachable", baseUrl: "http://127.0.0.1:1" }]);
  await assert.rejects(
    transcriptions.transcribe(audio()),
    (error: unknown) => error instanceof TranscriptionUpstreamError && error.message === "The provider did not answer.",
  );
});
