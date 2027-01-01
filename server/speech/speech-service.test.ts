import assert from "node:assert/strict";
import { once } from "node:events";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { SpeechError, SpeechService } from "./speech-service.ts";

const VOICES = {
  engines: [{
    id: "supertonic", name: "Supertonic 3", streaming: false, sampleRate: 44100,
    voices: [{ id: "supertonic-F1", name: "Female 1" }, { id: "supertonic-M1", name: "Male 1" }],
    languages: [{ id: "en", name: "English" }, { id: "de", name: "German" }],
    defaultLanguage: "en",
  }],
  default: { engine: "supertonic", voice: "supertonic-F1", language: "en" },
};

const json = (response: ServerResponse, status: number, body: unknown) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

test("an external pi-speech answers status, voices, synthesis and token failures", { timeout: 15_000 }, async (t) => {
  const spoken: Record<string, unknown>[] = [];
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    if (request.url === "/health") return json(response, 200, { ok: true, server: "pi-speech", version: "0.2.0", api: 1 });
    if (request.headers.authorization !== "Bearer secret") return json(response, 401, { error: "unauthorized" });
    if (request.url === "/voices") return json(response, 200, VOICES);
    if (request.url === "/models") return json(response, 200, { state: "ready", done: 1140785320, total: 1140785320, error: null });
    if (request.url === "/speak" && request.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      spoken.push(body);
      if (body["text"] === "unready") return json(response, 503, { code: "not_ready", message: "models are loading" });
      response.writeHead(200, { "content-type": "audio/wav" });
      return response.end(Buffer.from(`RIFF${String(body["text"])}`));
    }
    return json(response, 404, { error: "not found" });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.onTestFinished(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));

  const service = new SpeechService({ env: { HUI_SPEECH_URL: url, HUI_SPEECH_TOKEN: "secret" } });
  const status = await service.status();
  assert.deepEqual(status, {
    where: "external", state: "ready", done: 0, total: 0, error: null, licenseAccepted: true,
    voices: VOICES.engines[0]!.voices, languages: VOICES.engines[0]!.languages,
    defaultVoice: "supertonic-F1", defaultLanguage: "en", version: "0.2.0",
  });
  assert.equal(await service.readiness(), undefined);

  const audio = await service.speak({ text: "Hello there.", voice: "supertonic-M1", speed: 1.25, language: "de" });
  assert.equal(audio.toString("utf8"), "RIFFHello there.");
  assert.deepEqual(spoken.at(-1), { text: "Hello there.", voice: "supertonic-M1", speed: 1.25, language: "de" });

  for (const input of [
    { text: "   " },
    { text: "x".repeat(2_001) },
    { text: "hi", voice: "bad voice!" },
    { text: "hi", language: "not a language" },
    { text: "hi", speed: 3 },
  ]) {
    await assert.rejects(() => service.speak(input), (error: unknown) => error instanceof SpeechError && error.status === 400);
  }
  await assert.rejects(() => service.speak({ text: "unready" }), (error: unknown) => error instanceof SpeechError && error.status === 503 && error.code === "not_ready");
  await assert.rejects(() => service.download(), (error: unknown) => error instanceof SpeechError && error.status === 409);
  await assert.rejects(() => service.removeModels(), (error: unknown) => error instanceof SpeechError && error.status === 409);
  const target = await service.listenTarget(0.8);
  assert.equal(target.url, `${url.replace("http", "ws")}/listen?silence=0.8`);
  assert.equal(target.token, "secret");
  const interim = await service.listenTarget(0.8, true);
  assert.equal(interim.url, `${url.replace("http", "ws")}/room?silence=0.8`);
  assert.equal(interim.token, "secret");
  assert.match(interim.headers?.["X-Room"] ?? "", /^p2-hui-[a-f0-9]{24}$/u);
  assert.match(interim.headers?.["X-Participant-Id"] ?? "", /^hui-[a-f0-9]{24}$/u);
  assert.equal(interim.headers?.["X-Participant-Role"], "guest");
  await assert.rejects(() => service.listenTarget(0.1), /between 0.3 and 2 seconds/u);

  const wrong = new SpeechService({ env: { HUI_SPEECH_URL: url, HUI_SPEECH_TOKEN: "wrong" } });
  const failed = await wrong.status();
  assert.equal(failed.state, "failed");
  assert.match(failed.error ?? "", /refuses the token/u);
  assert.notEqual(await wrong.readiness(), undefined);
});

test("a local speech server stays off until the licence is accepted, downloads, speaks and can be removed", { timeout: 20_000 }, async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "hui-speech-service-"));
  const fakeBinary = join(folder, "fake-pi-speech.mjs");
  await writeFile(fakeBinary, `#!${process.execPath}
import { createServer } from "node:http";
const voices = ${JSON.stringify(VOICES)};
let state = "missing", done = 0;
const total = 100;
const server = createServer((req, res) => {
  if (req.url === "/health") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ ok: true, server: "pi-speech", version: "0.2.0", api: 1 })); return; }
  if (req.headers.authorization !== "Bearer " + process.env.VOICE_TOKEN) { res.statusCode = 401; res.end("{}"); return; }
  if (req.url === "/voices") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(voices)); return; }
  if (req.url === "/models") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ state, done, total, error: null })); return; }
  if (req.url === "/models/download") { state = "downloading"; done = 50; res.statusCode = 202; res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ state, done, total, error: null })); setTimeout(() => { state = "ready"; done = total; }, 30); return; }
  if (req.url === "/speak") { let body = ""; req.on("data", (c) => body += c); req.on("end", () => { const b = JSON.parse(body); res.setHeader("content-type", "audio/wav"); res.end(Buffer.from("RIFF" + b.text)); }); return; }
  res.statusCode = 404; res.end();
});
server.listen(0, "127.0.0.1", () => console.log(JSON.stringify({ listening: server.address().port })));
process.stdin.resume();
process.stdin.on("end", () => { server.close(); process.exit(0); });
`);
  await chmod(fakeBinary, 0o755);
  await mkdir(join(folder, "models"), { recursive: true });
  await writeFile(join(folder, "models", "weights.bin"), "pretend weights");
  const logs: string[] = [];
  const service = new SpeechService({ folder, env: { ...process.env, HUI_SPEECH_BIN: fakeBinary, HUI_SPEECH_RETRY_MS: "50" }, log: (line) => logs.push(line) });
  t.onTestFinished(async () => {
    await service.close();
    await rm(folder, { recursive: true, force: true });
  });

  const before = await service.status();
  assert.equal(before.where, "local");
  assert.equal(before.state, "unset");
  assert.equal(before.licenseAccepted, false);
  assert.match((await service.readiness()) ?? "", /Settings → Voice/u);
  await assert.rejects(() => service.speak({ text: "hi" }), (error: unknown) => error instanceof SpeechError && error.code === "unset");

  const started = await service.download();
  assert.equal(started.licenseAccepted, true);
  assert.ok(["starting", "downloading"].includes(started.state));
  const accepted = JSON.parse(await readFile(join(folder, "accepted.json"), "utf8")) as { acceptedAt?: string; license?: string };
  assert.ok(accepted.acceptedAt && accepted.license?.includes("supertonic-3-openrail-m"));

  let status = await service.status();
  for (const deadline = Date.now() + 8_000; status.state !== "ready" && Date.now() < deadline; status = await service.status()) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(status.state, "ready", `speech service did not become ready: ${JSON.stringify(status)} logs=${logs.join(" | ")}`);
  assert.equal(status.defaultVoice, "supertonic-F1");
  assert.deepEqual(status.voices.map((voice) => voice.id), ["supertonic-F1", "supertonic-M1"]);
  assert.equal(await service.readiness(), undefined);
  const audio = await service.speak({ text: "local hello", voice: "supertonic-F1" });
  assert.equal(audio.toString("utf8"), "RIFFlocal hello");

  const removed = await service.removeModels();
  assert.equal(removed.state, "unset");
  assert.equal(removed.licenseAccepted, false);
  await assert.rejects(() => readFile(join(folder, "accepted.json"), "utf8"));
  await assert.rejects(() => readFile(join(folder, "models", "weights.bin"), "utf8"));
});
