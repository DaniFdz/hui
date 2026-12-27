import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "vitest";
import { WebSocket as NodeWebSocket, WebSocketServer } from "ws";

import { attachVoiceTransport, clearVoiceListenTickets, voiceListenTicket } from "./transport.ts";
import type { SpeechService } from "./speech-service.ts";
import { resetVoiceModes, sessionVoiceSection } from "./voice-sessions.ts";

const until = async (check: () => boolean) => {
  for (const deadline = Date.now() + 3_000; !check(); await new Promise((resolve) => setTimeout(resolve, 10))) {
    assert.ok(Date.now() < deadline, "the expected voice socket state never arrived");
  }
};

test("the microphone socket bridges to pi-speech, marks voice mode on, and is a single-use same-origin ticket", { timeout: 15_000 }, async (t) => {
  resetVoiceModes();
  clearVoiceListenTickets();
  const auth: string[] = [];
  const frames: Buffer[] = [];
  const commands: string[] = [];
  const upstream = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  upstream.on("connection", (socket, request) => {
    auth.push(String(request.headers.authorization));
    assert.match(String(request.url), /^\/listen\?silence=0\.8$/u);
    socket.send(JSON.stringify({ type: "ready", sampleRate: 16000, silence: 0.8 }));
    socket.on("message", (data, binary) => {
      if (binary) {
        frames.push(Buffer.from(data as Buffer));
        socket.send(JSON.stringify({ type: "final", text: "hello there", ms: 2 }));
        return;
      }
      commands.push(data.toString());
      socket.send(JSON.stringify({ type: "speech_end" }));
    });
  });
  await once(upstream, "listening");
  const upstreamUrl = `ws://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  const speech = {
    listenTarget: async (silence: number) => ({ url: `${upstreamUrl}/listen?silence=${silence}`, token: "tok" }),
  } as unknown as SpeechService;

  const server = createServer((_request, response) => { response.writeHead(404).end(); });
  const detach = attachVoiceTransport(server, speech, new Set(["127.0.0.1"]));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const socketUrl = (path: string) => origin.replace("http:", "ws:") + path;
  t.onTestFinished(async () => {
    detach();
    for (const client of upstream.clients) client.terminate();
    upstream.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetVoiceModes();
    clearVoiceListenTickets();
  });

  const refused = async (path: string, pageOrigin = origin) => {
    const [error] = await once(new NodeWebSocket(socketUrl(path), { origin: pageOrigin }), "error");
    assert.match((error as Error).message, /403|503/u);
  };
  await refused("/__hui/voice/listen?ticket=invented");
  const ticket = voiceListenTicket("s1", 0.8, "de")!;
  await refused(ticket, "https://outside.example");

  const socket = new NodeWebSocket(socketUrl(ticket), { origin });
  const events: Record<string, unknown>[] = [];
  socket.on("message", (data, binary) => {
    if (!binary) events.push(JSON.parse(data.toString()) as Record<string, unknown>);
  });
  await once(socket, "open");
  await until(() => events.some((event) => event["type"] === "ready"));
  assert.equal(sessionVoiceSection("s1")?.includes("Speak German"), true, "the socket turns voice mode on for the session's prompt");
  assert.equal(auth.at(-1), "Bearer tok", "the gateway sends the speech service's token, never the browser");
  // The ticket is single-use.
  await refused(ticket);
  await until(() => upstream.clients.size === 1);
  socket.send(Buffer.from([1, 0, 2, 0]));
  const client = [...upstream.clients][0]!;
  // The upstream sends as soon as it sees the frame; the browser's socket receives the same event.
  await until(() => events.some((event) => event["type"] === "final"));
  assert.deepEqual(frames.at(-1), Buffer.from([1, 0, 2, 0]));
  socket.send(JSON.stringify({ type: "reset" }));
  socket.send(JSON.stringify({ type: "unknown", x: 1 }));
  socket.send(JSON.stringify({ type: "vad", silence: 1.2 }));
  await until(() => commands.length === 2);
  assert.deepEqual(commands.map((command) => JSON.parse(command) as unknown), [{ type: "reset" }, { type: "vad", silence: 1.2 }]);
  socket.close();
  await until(() => !sessionVoiceSection("s1"));
  assert.equal(client.readyState === 1 || client.readyState === 2 || client.readyState === 3, true);
  resetVoiceModes();
  clearVoiceListenTickets();
});

test("a microphone ticket is refused before upgrading when the speech service is not ready", { timeout: 10_000 }, async (t) => {
  const speech = {
    listenTarget: async () => { throw new Error("Voice mode isn't set up yet"); },
  } as unknown as SpeechService;
  const server = createServer((_request, response) => { response.writeHead(404).end(); });
  const detach = attachVoiceTransport(server, speech, new Set(["127.0.0.1"]));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.onTestFinished(async () => {
    detach();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    clearVoiceListenTickets();
  });
  const ticket = voiceListenTicket("s1", 0.8)!;
  const response = await new Promise<string>((resolve) => {
    const socket = new NodeWebSocket(origin.replace("http", "ws") + ticket, { origin });
    socket.on("error", (error) => resolve(error.message));
  });
  assert.match(response, /503|Unexpected server response: 503/u);
});
