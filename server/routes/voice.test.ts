import assert from "node:assert/strict";
import { test } from "vitest";

import type { RouteRequest } from "../http/route.ts";
import { SpeechError, type SpeechService, type VoiceStatus } from "../speech/speech-service.ts";
import { clearVoiceListenTickets } from "../speech/transport.ts";
import { createVoiceRoutes } from "./voice.ts";

const status: VoiceStatus = {
  where: "local", state: "ready", done: 0, total: 0, error: null, licenseAccepted: true,
  voices: [{ id: "supertonic-F1", name: "Female 1" }], languages: [{ id: "en", name: "English" }],
  defaultVoice: "supertonic-F1", defaultLanguage: "en", version: "0.2.0",
};

function request(path: string, method = "GET", body?: unknown): RouteRequest {
  return {
    method, path, query: new URLSearchParams(), headers: {},
    json: async () => body,
    bytes: async () => Buffer.alloc(0),
    stream: () => (async function* () { /* empty */ })(),
    signal: new AbortController().signal,
  };
}

test("voice routes answer status, license, removal, synthesis and listen tickets", async () => {
  clearVoiceListenTickets();
  let downloads = 0;
  let removals = 0;
  let spoke: Record<string, unknown> | undefined;
  let notReady: string | undefined;
  const speech = {
    status: async () => status,
    download: async () => { downloads += 1; return { ...status, state: "starting" as const, licenseAccepted: true }; },
    removeModels: async () => { removals += 1; return { ...status, state: "unset" as const, licenseAccepted: false }; },
    readiness: async () => notReady,
    speak: async (input: Record<string, unknown>) => { spoke = input; return Buffer.from("RIFFaudio"); },
  } as unknown as SpeechService;
  const routes = createVoiceRoutes({ speech });

  const voice = await routes.handle(request("/__hui/voice"));
  assert.equal(voice?.status, 200);
  assert.deepEqual((voice as { body: VoiceStatus }).body, status);
  assert.equal((await routes.handle(request("/__hui/voice", "POST")))?.status, 405);

  const refused = await routes.handle(request("/__hui/voice/download", "POST", { acceptLicense: false }));
  assert.equal(refused?.status, 400);
  assert.equal((refused as { body: { code: string } }).body.code, "license");
  assert.equal(downloads, 0);
  const downloaded = await routes.handle(request("/__hui/voice/download", "POST", { acceptLicense: true }));
  assert.equal(downloaded?.status, 200);
  assert.equal(downloads, 1);

  assert.equal((await routes.handle(request("/__hui/voice/remove", "POST")))?.status, 200);
  assert.equal(removals, 1);

  const spoken = await routes.handle(request("/__hui/voice/speak", "POST", { text: "Hello", voice: "supertonic-F1", speed: 1.1, language: "en" }));
  assert.equal(spoken?.status, 200);
  assert.deepEqual(spoke, { text: "Hello", voice: "supertonic-F1", speed: 1.1, language: "en" });
  assert.deepEqual((spoken as { file: { mimeType: string; data: Buffer } }).file.mimeType, "audio/wav");
  assert.equal((spoken as { file: { data: Buffer } }).file.data.toString(), "RIFFaudio");
  assert.equal((await routes.handle(request("/__hui/voice/speak", "POST", { text: 7 })))?.status, 400);
  assert.equal((await routes.handle(request("/__hui/voice/speak", "POST", null)))?.status, 400);
  const failing = { ...speech, speak: async () => { throw new SpeechError("models are loading", 503, "not_ready"); } } as unknown as SpeechService;
  const failed = await createVoiceRoutes({ speech: failing }).handle(request("/__hui/voice/speak", "POST", { text: "hi" }));
  assert.equal(failed?.status, 503);
  assert.deepEqual((failed as { body: unknown }).body, { error: "models are loading", code: "not_ready" });

  notReady = "Speech isn't set up yet: accept and download the speech models in Settings → Voice.";
  const unset = await routes.handle(request("/__hui/voice/listen", "POST", {}));
  assert.equal(unset?.status, 409);
  assert.match((unset as { body: { error: string; code: string } }).body.error, /Settings → Voice/u);
  assert.equal((unset as { body: { code: string } }).body.code, "not_ready");
  notReady = undefined;
  const listen = await routes.handle(request("/__hui/voice/listen", "POST", { silence: 0.8 }));
  assert.equal(listen?.status, 200);
  const path = (listen as { body: { path: string } }).body.path;
  assert.match(path, /^\/__hui\/voice\/listen\?ticket=[\w-]{20,}$/u);
  const interim = await routes.handle(request("/__hui/voice/listen", "POST", { silence: 0.8, interim: true }));
  assert.equal(interim?.status, 200);
  assert.match((interim as { body: { path: string } }).body.path, /^\/__hui\/voice\/listen\?ticket=/u);
  assert.equal((await routes.handle(request("/__hui/voice/listen", "POST", { silence: 0.8, interim: "yes" })))?.status, 400);
  assert.equal((await routes.handle(request("/__hui/voice/listen", "POST", { silence: 5 })))?.status, 400);
  assert.equal((await routes.handle(request("/__hui/voice/listen", "POST", { silence: "slow" })))?.status, 400);
  assert.equal(await routes.handle(request("/__hui/elsewhere")), undefined);
  clearVoiceListenTickets();
});
