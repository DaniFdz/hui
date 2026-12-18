/** The dictation client sends the recording as JSON with the local-client header and reads the gateway's answer. */
import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { GatewayHttpError } from "./request.ts";
import { getTranscriptionStatus, postTranscription } from "./transcriptions.ts";

afterEach(() => vi.unstubAllGlobals());

test("a transcription posts the audio as JSON and returns the text", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Response.json({ text: "hello" });
  });
  const result = await postTranscription({ audio: { mimeType: "audio/webm", data: "AAAA" }, provider: "auto" });
  assert.equal(result.text, "hello");
  assert.equal(calls[0]!.url, "/__hui/transcriptions");
  assert.equal(calls[0]!.init.method, "POST");
  assert.equal((calls[0]!.init.headers as Record<string, string>)["x-hui"], "1");
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { audio: { mimeType: "audio/webm", data: "AAAA" }, provider: "auto" });
});

test("the status is a plain read, and a refusal keeps the gateway's own sentence and status", async () => {
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) =>
    init.method === "POST"
      ? Response.json({ error: "No provider can transcribe." }, { status: 409 })
      : Response.json({ available: false, reason: "Nothing configured.", maxBytes: 2_097_152, languages: [] }));
  assert.equal((await getTranscriptionStatus()).reason, "Nothing configured.");
  await assert.rejects(postTranscription({ audio: { mimeType: "audio/webm", data: "AAAA" } }), (error: unknown) =>
    error instanceof GatewayHttpError && error.status === 409 && error.message === "No provider can transcribe.");
});
