import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test, vi } from "vitest";
import { WebSocket } from "ws";
import { readFile } from "node:fs/promises";
import { BrowserViewMessage, BrowserViewControl } from "../api/browser.ts";
import Value from "typebox/value";
import { expectSchema } from "../test-support/api-schema.ts";
import type { BrowserViewListener } from "./manager.ts";
import { attachBrowserTransport, browserViewTicket, BrowserFrameCredit, encodeBrowserFrame, parseBrowserViewControl, type BrowserViewSource } from "./transport.ts";

const identity = { since: "2026-09-28T07:00:00.000Z", by: "agent" as const };

test("legacy and protocol 2 frames retain their exact binary layouts", () => {
  const metadata = { tabId: "t1", width: 1280, height: 800, seq: 7 };
  const json = Buffer.from(JSON.stringify(metadata));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(json.length);
  const image = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  assert.deepEqual(Buffer.from(encodeBrowserFrame(metadata, image)), Buffer.concat([length, json, image]));
  const counters = Buffer.alloc(8);
  counters.writeUInt32BE(0x12345678, 0);
  counters.writeUInt32BE(0xabcdef01, 4);
  assert.deepEqual(Buffer.from(encodeBrowserFrame({ ...metadata, id: 0x12345678, dropped: 0xabcdef01 }, image)), Buffer.concat([length, json, counters, image]));
});

test("a slow viewer skips to the newest frame without sending an older queued frame later", async (t) => {
  let listener: BrowserViewListener | undefined;
  const server = createServer();
  const detach = attachBrowserTransport(server, {
    watch(_owner, next) {
      listener = next;
      return { select: () => {}, operator: () => {}, close: () => {} };
    },
  }, new Set(["127.0.0.1"]));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const ws = new WebSocket(origin.replace("http:", "ws:") + browserViewTicket("alpha") + "&proto=2", { origin });
  t.onTestFinished(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    detach();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await once(ws, "open");
  assert.ok(listener);
  let buffered = 3 * 1024 * 1024;
  vi.spyOn(WebSocket.prototype, "bufferedAmount", "get").mockImplementation(() => buffered);
  const frames: number[] = [];
  const messages: unknown[] = [];
  ws.on("message", (data, binary) => {
    if (!binary) { messages.push(JSON.parse(data.toString())); return; }
    const bytes = data as Buffer;
    const length = bytes.readUInt32BE(0);
    frames.push(JSON.parse(bytes.subarray(4, 4 + length).toString()).seq);
  });
  const frame = (seq: number, tabId = "t1") => listener!.frame({ tabId, width: 1, height: 1, seq, image: Buffer.from([seq]) });
  vi.useFakeTimers();
  frame(1); frame(2); frame(3);
  // While blocked, repeated catch-up attempts must not queue any frame.
  await vi.advanceTimersByTimeAsync(300);
  assert.deepEqual(frames, []);
  buffered = 0;
  const first = once(ws, "message");
  await vi.advanceTimersByTimeAsync(100);
  await first;
  assert.deepEqual(frames, [3]);

  // If a fresh frame arrives before the retry, it supersedes the pending one.
  buffered = 3 * 1024 * 1024;
  frame(4);
  buffered = 0;
  const fresh = once(ws, "message");
  frame(5);
  await fresh;
  await vi.advanceTimersByTimeAsync(100);
  // A text message is an ordered socket barrier after the retry has fired.
  const barrier = once(ws, "message");
  listener.action({ tabId: "t1", text: "barrier", at: "2026-09-28T07:00:00.000Z" });
  await barrier;
  assert.deepEqual(frames, [3, 5]);
  assert.equal((messages[0] as { text: string }).text, "barrier");

  // A tab switch without a cached frame must not replay the previous tab.
  buffered = 3 * 1024 * 1024;
  frame(6);
  const stateReceived = once(ws, "message");
  listener.state({ running: true, tabs: [], current: "t2", watching: "t2", following: true, handoff: null });
  await stateReceived;
  buffered = 0;
  await vi.advanceTimersByTimeAsync(100);
  const switchBarrier = once(ws, "message");
  listener.action({ tabId: "t2", text: "switch barrier", at: "2026-09-28T07:00:00.000Z" });
  await switchBarrier;
  assert.deepEqual(frames, [3, 5]);

  // The new tab still retains only its newest frame while blocked.
  buffered = 3 * 1024 * 1024;
  frame(7, "t2"); frame(8, "t2");
  buffered = 0;
  const latest = once(ws, "message");
  await vi.advanceTimersByTimeAsync(100);
  await latest;
  assert.deepEqual(frames, [3, 5, 8]);
});

test("frame credit is cumulative, bounded, and discarded on switch and close", async (t) => {
  let listener!: BrowserViewListener;
  let barrier!: () => void;
  const server = createServer();
  const detach = attachBrowserTransport(server, { watch(_owner, next) {
    listener = next;
    return { select: () => barrier(), operator: () => {}, close: () => {} };
  } }, new Set(["127.0.0.1"]));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const ws = new WebSocket(origin.replace("http:", "ws:") + browserViewTicket("alpha") + "&proto=2", { origin });
  t.onTestFinished(async () => { detach(); server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });
  await once(ws, "open");
  const headers: Array<{ id: number; seq: number; dropped: number }> = [];
  ws.on("message", (data, binary) => {
    if (!binary) return;
    const bytes = data as Buffer;
    const length = bytes.readUInt32BE(0);
    headers.push({ ...JSON.parse(bytes.subarray(4, 4 + length).toString()), id: bytes.readUInt32BE(4 + length), dropped: bytes.readUInt32BE(8 + length) });
  });
  const frame = (seq: number, tabId = "t1") => listener.frame({ tabId, width: 1, height: 1, seq, image: Buffer.from([1]) });
  const sync = () => new Promise<void>((resolve) => { barrier = resolve; ws.send(JSON.stringify({ action: "select", tabId: null })); });
  const receive = () => once(ws, "message");
  let received = receive(); frame(1); await received;
  received = receive(); frame(2); await received;
  frame(3); frame(4); frame(5);
  ws.send('{"f":99}'); ws.send('{"f":-1}'); await sync();
  assert.deepEqual(headers.map((h) => h.seq), [1, 2]);
  received = receive(); ws.send('{"f":1}'); await received;
  assert.deepEqual(headers.map(({ id, seq, dropped }) => ({ id, seq, dropped })), [
    { id: 0, seq: 1, dropped: 0 }, { id: 1, seq: 2, dropped: 0 }, { id: 2, seq: 5, dropped: 2 },
  ]);
  received = receive(); frame(6); await received; frame(7); frame(8);
  ws.send('{"f":1}'); await sync();
  assert.deepEqual(headers.map((h) => h.seq), [1, 2, 5, 6]);
  received = receive(); ws.send('{"f":2}'); await received;
  assert.equal(headers.at(-1)?.seq, 8);
  assert.equal(headers.at(-1)?.dropped, 1);
  frame(9);
  received = receive();
  listener.state({ running: true, tabs: [], current: "t2", watching: "t2", following: true, handoff: null });
  await received;
  ws.send('{"f":4}'); await sync();
  received = receive(); frame(10, "t2"); await received;
  assert.equal(headers.at(-1)?.seq, 10);
  assert.equal(headers.at(-1)?.id, 5);
  // Simulated millisecond clock: a slow consumer holds two frames while the
  // page paints every tick. Credit release delivers the current tick, not an
  // ever-older FIFO backlog, regardless of how long the consumer stalled.
  received = receive(); frame(11, "t2"); await received;
  for (let clock = 12; clock <= 1_000; clock++) frame(clock, "t2");
  received = receive(); ws.send('{"f":5}'); await received;
  assert.equal(headers.at(-1)?.seq, 1_000);
  assert.equal(headers.at(-1)?.dropped, 988);
  ws.close(); await once(ws, "close");
  frame(1_001, "t2");
});

test("frame credit validates outstanding IDs across u32 wrap and reset", () => {
  const credit = new BrowserFrameCredit(0xfffffffe);
  assert.equal(credit.issue(), 0xfffffffe);
  assert.equal(credit.issue(), 0xffffffff);
  assert.equal(credit.full, true);
  assert.equal(credit.ack(0), false);
  assert.equal(credit.ack(0xffffffff), true);
  assert.equal(credit.ack(0xfffffffe), false);
  assert.equal(credit.issue(), 0);
  assert.equal(credit.issue(), 1);
  assert.equal(credit.ack(0xffffffff), false);
  assert.equal(credit.full, true);
  assert.equal(credit.ack(0), true);
  assert.equal(credit.issue(), 2);
  credit.reset();
  assert.equal(credit.ack(1), false);
  assert.equal(credit.ack(2), false);
  assert.equal(credit.issue(), 3);
});

test("a takeover and a pasted value parse, and an empty or oversized paste is ignored", () => {
  assert.deepEqual(parseBrowserViewControl({ action: "takeover", tabId: "t1" }), { action: "takeover", tabId: "t1" });
  assert.equal(parseBrowserViewControl({ action: "takeover", tabId: "page" }), undefined);
  assert.deepEqual(parseBrowserViewControl({ action: "insert", ...identity, tabId: "t1", text: "a".repeat(1_024) }), { action: "insert", ...identity, tabId: "t1", text: "a".repeat(1_024) });
  for (const action of ["copy", "insert", "key", "wheel", "pointer", "continue"]) {
    assert.equal(parseBrowserViewControl({ action, tabId: "t1" }), undefined);
    assert.equal(parseBrowserViewControl({ action, tabId: "t1", since: identity.since, by: "other" }), undefined);
  }
  assert.deepEqual(parseBrowserViewControl({ action: "copy", tabId: "t1", ...identity }), { action: "copy", tabId: "t1", ...identity });
  assert.deepEqual(parseBrowserViewControl({ action: "copy", tabId: "t1", ...identity, seq: 42 }), { action: "copy", tabId: "t1", ...identity, seq: 42 });
  for (const seq of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1"]) assert.equal(parseBrowserViewControl({ action: "copy", tabId: "t1", ...identity, seq }), undefined);
  for (const insert of [
    { action: "insert", ...identity, tabId: "t1", text: "" },
    { action: "insert", ...identity, tabId: "t1", text: "a".repeat(1_025) },
    { action: "insert", ...identity, tabId: "t1" },
    { action: "insert", ...identity, tabId: "t1", text: 42 },
    { action: "insert", ...identity, tabId: "page", text: "x" },
  ]) assert.equal(parseBrowserViewControl(insert), undefined, JSON.stringify(insert));
});

test("the published sequence bounds agree with the control parser", () => {
  for (const seq of [0, 1, Number.MAX_SAFE_INTEGER, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1", null]) {
    const control = { action: "copy", tabId: "t1", ...identity, seq };
    const valid = typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0;
    assert.equal(Value.Check(BrowserViewControl, control), valid, String(seq));
    assert.equal(parseBrowserViewControl(control) !== undefined, valid, String(seq));
  }
  for (const action of ["select", "takeover"]) {
    const control = { action, tabId: "t1", seq: 1 };
    assert.equal(Value.Check(BrowserViewControl, control), false);
    assert.equal(parseBrowserViewControl(control), undefined);
  }
});

test("one-use, same-origin tickets bind a view-only stream to one conversation", { timeout: 20_000 }, async (t) => {
  const watched: string[] = [];
  const selected: Array<string | null> = [];
  const controls: BrowserViewControl[] = [];
  let closed = 0;
  let listener: BrowserViewListener | undefined;
  const source: BrowserViewSource = {
    watch(owner, next) {
      watched.push(owner);
      listener = next;
      next.state({ running: true, mode: "headless", tabs: [{ id: "t1", title: "Fixture", url: "http://127.0.0.1/" }], current: "t1", watching: "t1", following: true, handoff: { tabId: "t1", message: "Finish the login.", since: "2026-09-28T07:00:00.000Z", by: "agent" } });
      next.frame({ tabId: "t1", width: 1280, height: 800, seq: 7, image: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) });
      return { select: (tabId) => selected.push(tabId), operator: (control, _reply, admission) => { controls.push(control); if ("seq" in control) admission?.(control.seq === 11 ? "stale" : undefined); }, close: () => { closed += 1; } };
    },
  };
  const server = createServer((_request, response) => response.writeHead(404).end());
  const detach = attachBrowserTransport(server, source, new Set(["127.0.0.1"]));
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

  await rejected(browserViewTicket("alpha"), "https://outside.example");
  await rejected("/__hui/browser-stream?ticket=invalid");
  const ticket = browserViewTicket("alpha");
  assert.match(ticket, /^\/__hui\/browser-stream\?ticket=[\w-]{43}$/u);
  const old = connect(ticket);
  const [code] = await once(old, "close");
  assert.equal(code, 4406);
  assert.deepEqual(watched, []);
  for (const suffix of ["&proto=1", "&proto=2.0", "&proto=2&proto=2"]) {
    const [mismatch] = await once(connect(browserViewTicket("alpha") + suffix), "close");
    assert.equal(mismatch, 4406);
    assert.deepEqual(watched, []);
  }
  const ws = connect(browserViewTicket("alpha") + "&proto=2");
  const messages: Array<{ text?: unknown; binary?: Buffer }> = [];
  ws.on("message", (data, binary) => messages.push(binary ? { binary: data as Buffer } : { text: JSON.parse(data.toString()) }));
  await once(ws, "open");
  const until = async (check: () => boolean) => {
    const deadline = Date.now() + 5_000;
    while (!check()) {
      if (Date.now() > deadline) assert.fail("Expected browser view message did not arrive.");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  await until(() => messages.length >= 2);
  assert.deepEqual(watched, ["alpha"]);
  assert.deepEqual(messages[0]!.text, {
    type: "state", running: true, mode: "headless", tabs: [{ id: "t1", title: "Fixture", url: "http://127.0.0.1/" }],
    current: "t1", watching: "t1", following: true, handoff: { tabId: "t1", message: "Finish the login.", since: "2026-09-28T07:00:00.000Z", by: "agent" },
  });
  const fixture = JSON.parse(await readFile(new URL("./transport.fixture.json", import.meta.url), "utf8"));
  assert.equal(messages[1]!.binary!.toString("hex"), fixture.frame);
  expectSchema(BrowserViewMessage, messages[0]!.text);
  listener!.action({ tabId: "t1", kind: "click", text: "Clicked e2 (button \"Greet\")", point: { x: 10, y: 20 }, at: "2026-09-28T07:00:00.000Z" });
  await until(() => messages.length >= 3);
  expectSchema(BrowserViewMessage, messages[2]!.text);
  assert.deepEqual(messages[2]!.text, { type: "action", tabId: "t1", kind: "click", text: "Clicked e2 (button \"Greet\")", point: { x: 10, y: 20 }, at: "2026-09-28T07:00:00.000Z" });

  // Selecting a tab stays with the view; operator input goes to the source, and only well-formed frames do.
  ws.send(JSON.stringify({ action: "select", tabId: "t3" }));
  ws.send(JSON.stringify({ action: "select", tabId: 42 }));
  ws.send(JSON.stringify({ action: "select", tabId: null }));
  ws.send("not json");
  ws.send(JSON.stringify({ action: "click", x: 1, y: 2 }));
  ws.send(JSON.stringify({ action: "pointer", ...identity, tabId: "t1", kind: "move", x: 12.5, y: -3, button: "left" }));
  ws.send(JSON.stringify({ action: "key", ...identity, tabId: "t1", key: "Enter" }));
  ws.send(JSON.stringify({ action: "wheel", ...identity, tabId: "t1", x: 10, y: 10, deltaX: 0, deltaY: 240 }));
  ws.send(JSON.stringify({ action: "continue", tabId: "t1", ...identity }));
  ws.send(JSON.stringify({ action: "takeover", tabId: "t1" }));
  ws.send(JSON.stringify({ action: "insert", ...identity, tabId: "t1", text: "pasted sign-in code" }));
  ws.send(JSON.stringify({ action: "insert", ...identity, tabId: "t1", text: "" }));
  ws.send(JSON.stringify({ action: "insert", ...identity, tabId: "t1", text: "x".repeat(1_025) }));
  ws.send(JSON.stringify({ action: "pointer", ...identity, tabId: "t1", kind: "down", x: 1, y: 2 }));
  ws.send(JSON.stringify({ action: "key", ...identity, tabId: "t1", key: "" }));
  await until(() => selected.length >= 2 && controls.length >= 6);
  assert.deepEqual(selected, ["t3", null]);
  assert.deepEqual(controls, [
    { action: "pointer", ...identity, tabId: "t1", kind: "move", x: 12.5, y: -3, button: "left", clickCount: 1 },
    { action: "key", ...identity, tabId: "t1", key: "Enter" },
    { action: "wheel", ...identity, tabId: "t1", x: 10, y: 10, deltaX: 0, deltaY: 240 },
    { action: "continue", tabId: "t1", ...identity },
    { action: "takeover", tabId: "t1" },
    { action: "insert", ...identity, tabId: "t1", text: "pasted sign-in code" },
  ]);
  ws.send(JSON.stringify({ action: "copy", tabId: "t1", ...identity, seq: 10 }));
  ws.send(JSON.stringify({ action: "copy", tabId: "t1", ...identity, seq: 11 }));
  await until(() => messages.filter((message) => (message.text as { type?: string })?.type === "input").length === 2);
  const acknowledgements = messages.filter((message) => (message.text as { type?: string })?.type === "input").map((message) => message.text);
  assert.deepEqual(acknowledgements, [{ type: "input", seq: 10, accepted: true }, { type: "input", seq: 11, accepted: false, reason: "stale" }]);
  for (const acknowledgement of acknowledgements) expectSchema(BrowserViewMessage, acknowledgement);
  const invalid = [
    { action: "insert", tabId: "t1", ...identity, text: "", seq: 12 },
    { action: "copy", tabId: "t1", seq: 13 },
    { action: "select", tabId: "t1", seq: 14 },
    { action: "takeover", tabId: "t1", seq: 15 },
    { action: "unknown", seq: 16 },
  ];
  for (const control of invalid) ws.send(JSON.stringify(control));
  // The valid final control is an ordered barrier, including for unacknowledgeable sequences.
  for (const seq of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, "17"]) ws.send(JSON.stringify({ action: "copy", tabId: "t1", ...identity, seq }));
  ws.send(JSON.stringify({ action: "copy", tabId: "t1", ...identity, seq: 18 }));
  await until(() => messages.some((message) => (message.text as { seq?: number })?.seq === 18));
  const after = messages.filter((message) => (message.text as { type?: string })?.type === "input").slice(2).map((message) => message.text);
  assert.deepEqual(after, [...invalid.map(({ seq }) => ({ type: "input", seq, accepted: false, reason: "invalid" })), { type: "input", seq: 18, accepted: true }]);
  for (const acknowledgement of after) expectSchema(BrowserViewMessage, acknowledgement);
  assert.equal(controls.length, 9);
  await rejected(ticket, origin);

  ws.close();
  await until(() => closed === 1);
});
