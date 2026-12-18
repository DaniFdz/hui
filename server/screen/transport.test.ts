import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "vitest";
import { WebSocket } from "ws";
import { ScreenViewState } from "../api/screen.ts";
import { expectSchema } from "../test-support/api-schema.ts";
import { fixtureJpeg } from "../test-support/screen.ts";
import { waitFor } from "../test-support/wait-for.ts";
import type { ScreenViewListener } from "./manager.ts";
import { attachScreenTransport, encodeScreenFrame, SCREEN_DEVICE_ID, SCREEN_STREAM_PATH, screenViewTicket, type ScreenViewSource } from "./transport.ts";

test("a screen frame keeps the browser's binary layout, with the screen as its device", () => {
  const image = fixtureJpeg(1_280, 800);
  const bytes = encodeScreenFrame({ width: 1_280, height: 800, seq: 3 }, image);
  const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + length))), { tabId: SCREEN_DEVICE_ID, width: 1_280, height: 800, seq: 3 });
  assert.deepEqual(Buffer.from(bytes.subarray(4 + length)), image);
});

const state: Parameters<ScreenViewListener["state"]>[0] = {
  capturing: true, backend: "x11grab", permission: "unknown", display: { width: 1_280, height: 800 }, maxWidth: 1_280, intervalMs: 250, viewers: 1,
};

test("one-use, same-origin tickets open a read-only stream that sends the state and then frames", { timeout: 20_000 }, async (t) => {
  let closed = 0;
  const image = fixtureJpeg(1_280, 800, 0x33);
  const source: ScreenViewSource = {
    watch(listener) {
      listener.state(state);
      listener.frame({ width: 1_280, height: 800, seq: 1, image });
      return { close: () => { closed += 1; } };
    },
  };
  const server = createServer((_request, response) => response.writeHead(404).end());
  const detach = attachScreenTransport(server, source, new Set(["127.0.0.1"]));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  t.onTestFinished(async () => { detach(); server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });
  const connect = (url: string, pageOrigin = origin) => new WebSocket(origin.replace("http:", "ws:") + url, { origin: pageOrigin });
  const rejected = async (url: string, pageOrigin = origin) => {
    const [error] = await once(connect(url, pageOrigin), "error");
    assert.match((error as Error).message, /403/u);
  };

  await rejected(screenViewTicket(), "https://outside.example");
  await rejected(`${SCREEN_STREAM_PATH}?ticket=invalid`);
  await rejected(screenViewTicket(0));
  await rejected(`${SCREEN_STREAM_PATH}?ticket=${"a".repeat(43)}`);

  const ticket = screenViewTicket();
  assert.match(ticket, /^\/__hui\/screen-stream\?ticket=[\w-]{43}$/u);
  const messages: Array<{ text?: unknown; binary?: Buffer }> = [];
  const ws = connect(ticket);
  ws.on("message", (data, binary) => messages.push(binary ? { binary: data as Buffer } : { text: JSON.parse(data.toString()) }));
  await once(ws, "open");
  await waitFor("the state and the first frame", () => messages.length >= 2);

  expectSchema(ScreenViewState, messages[0]!.text);
  assert.deepEqual(messages[0]!.text, { type: "state", ...state });
  const frame = messages[1]!.binary!;
  const length = frame.readUInt32BE(0);
  assert.deepEqual(JSON.parse(frame.subarray(4, 4 + length).toString("utf8")), { tabId: SCREEN_DEVICE_ID, width: 1_280, height: 800, seq: 1 });
  assert.deepEqual(frame.subarray(4 + length), image);
  assert.equal(messages.length, 2, "a read-only stream sends nothing the client did not ask for");

  // The ticket was spent on that connection, and closing the socket releases the viewer.
  await rejected(ticket);
  ws.close();
  await waitFor("the viewer to close", () => closed === 1);
});

test("a client that falls behind skips to the newest frame instead of queueing every one", { timeout: 20_000 }, async (t) => {
  let listener: ScreenViewListener | undefined;
  const source: ScreenViewSource = {
    watch(next) { listener = next; return { close: () => undefined }; },
  };
  const server = createServer((_request, response) => response.writeHead(404).end());
  // Anything still queued on the socket counts as behind, so a burst of frames collapses into its newest.
  const detach = attachScreenTransport(server, source, new Set(["127.0.0.1"]), { slowBytes: 0, catchUpMs: 20 });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  t.onTestFinished(async () => { detach(); server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });
  const messages: Array<{ text?: unknown; binary?: Buffer }> = [];
  const ws = new WebSocket(origin.replace("http:", "ws:") + screenViewTicket(), { origin });
  ws.on("message", (data, binary) => messages.push(binary ? { binary: data as Buffer } : { text: JSON.parse(data.toString()) }));
  await once(ws, "open");
  await waitFor("the viewer to attach", () => listener !== undefined);
  // Every frame written in one turn: the socket cannot flush between them, so the burst is behind at once.
  const image = Buffer.alloc(256 * 1024, 0x41);
  const produced = 24;
  for (let seq = 1; seq <= produced; seq += 1) listener!.frame({ width: 1_280, height: 800, seq, image });
  const seqOf = (message: { binary?: Buffer }) => {
    const frame = message.binary!;
    return (JSON.parse(frame.subarray(4, 4 + frame.readUInt32BE(0)).toString("utf8")) as { seq: number }).seq;
  };
  await waitFor("the newest frame", () => messages.some((message) => message.binary && seqOf(message) === produced));
  const binaries = messages.filter((message) => message.binary);
  assert.ok(binaries.length < produced, `a behind client loses frames, never time (received ${binaries.length} of ${produced})`);
  assert.equal(seqOf(binaries.at(-1)!), produced, "the frame it ends on is the newest one");
});
