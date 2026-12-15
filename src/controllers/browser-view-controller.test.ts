import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { BrowserViewController, forgetRecentBrowserFrames } from "./browser-view-controller.ts";
import { BrowserProtocolIncompatible } from "../api/browser.ts";

test("an incompatible gateway stops retries and never accepts input", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    let attempts = 0;
    const host = { addController() {}, removeController() {}, requestUpdate() {}, updateComplete: Promise.resolve(true) };
    const controller = new BrowserViewController(host, async () => { attempts++; throw new BrowserProtocolIncompatible(); });
    controller.connect("legacy", "stream");
    await settle();
    assert.equal(controller.connection, "incompatible");
    controller.send({ action: "takeover", tabId: "t1" });
    vi.advanceTimersByTime(60_000);
    await settle();
    assert.equal(attempts, 1);
    controller.connect("legacy", "stream");
    await settle();
    assert.equal(attempts, 1);
    controller.disconnect();
  } finally { vi.useRealTimers(); }
});

class FakeSocket {
  readyState = 1;
  binaryType = "blob";
  closed = false;
  readonly sent: string[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  send(data: string) { this.sent.push(data); }
  close() { this.closed = true; this.readyState = 3; }
  text(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
  frame(tabId: string, bytes = [0xff, 0xd8, 0xff, 0xd9], id = 0, dropped = 0) {
    assert.equal(tabId, "t1");
    const header = Buffer.from('000000307b227461624964223a227431222c227769647468223a313238302c22686569676874223a3830302c22736571223a317d', "hex");
    const frame = new Uint8Array([...header, 0, 0, 0, 0, 0, 0, 0, 0, ...bytes]);
    const view = new DataView(frame.buffer);
    view.setUint32(header.length, id);
    view.setUint32(header.length + 4, dropped);
    this.onmessage?.({ data: frame.buffer });
  }
}

function harness(onStreamLoss?: () => void) {
  const sockets: FakeSocket[] = [];
  const opened: string[] = [];
  const host = { addController() {}, removeController() {}, requestUpdate() {}, updateComplete: Promise.resolve(true) };
  const controller = new BrowserViewController(host, async (sessionId) => {
    opened.push(sessionId);
    const socket = new FakeSocket();
    sockets.push(socket);
    return socket as unknown as WebSocket;
  }, onStreamLoss);
  return { controller, sockets, opened };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const state = (overrides: Record<string, unknown> = {}) => ({
  type: "state", running: true, mode: "headless", tabs: [{ id: "t1", title: "Fixture", url: "http://127.0.0.1/" }],
  current: "t1", watching: "t1", following: true, ...overrides,
});

test("sequenced input returns credit only for its own admission acknowledgement", async (t) => {
  vi.stubGlobal("WebSocket", { OPEN: 1 });
  t.onTestFinished(() => { vi.unstubAllGlobals(); });
  const { controller, sockets } = harness();
  const replies: unknown[] = [];
  controller.onInput((accepted, reason) => replies.push([accepted, reason]));
  controller.connect("credit", "stream");
  await settle();
  const socket = sockets[0]!;
  socket.text(state());
  const control = { action: "key", tabId: "t1", since: "one", by: "agent", key: "a" } as const;
  for (let i = 0; i < 9; i++) controller.send(control);
  assert.deepEqual(socket.sent.map((s) => JSON.parse(s).seq), [1, 2, 3, 4, 5, 6, 7, 8]);
  socket.text({ type: "input", seq: 99, accepted: true });
  socket.text({ type: "input", seq: 1, accepted: false, reason: "congested" });
  socket.text({ type: "input", seq: 1, accepted: true });
  assert.equal(controller.unacknowledgedInput, 7);
  assert.deepEqual(replies, [[false, "congested"]]);
  controller.send(control);
  assert.equal(JSON.parse(socket.sent.at(-1)!).seq, 9);
  controller.disconnect();
  assert.equal(controller.unacknowledgedInput, 0);
});

test("a snapshot keeps one frame, disconnects and seeds later views of the conversation", async (t) => {
  vi.stubGlobal("WebSocket", { OPEN: 1 });
  t.onTestFinished(() => { forgetRecentBrowserFrames(); vi.unstubAllGlobals(); });
  const { controller, sockets, opened } = harness();
  controller.connect("alpha", "snapshot");
  assert.equal(controller.connection, "connecting");
  await settle();
  assert.deepEqual(opened, ["alpha"]);
  const socket = sockets[0]!;
  assert.equal(socket.binaryType, "arraybuffer");
  socket.text(state());
  assert.equal(controller.connection, "live");
  assert.equal(socket.closed, false, "a snapshot waits for its frame");
  socket.frame("t1");
  assert.deepEqual(socket.sent, ['{"f":0}'], "a snapshot returns frame credit before closing");
  assert.equal(socket.closed, true);
  assert.equal(controller.connection, "idle");
  assert.equal(controller.mode, undefined);
  assert.match(controller.frame!.src, /^blob:/u);
  assert.deepEqual({ ...controller.frame, src: "" }, { src: "", tabId: "t1", title: "Fixture", pageUrl: "http://127.0.0.1/", width: 1280, height: 800 });

  const other = harness();
  other.controller.connect("alpha", "stream");
  assert.equal(other.controller.frame?.tabId, "t1", "a new view shows the conversation's last frame at once");
  assert.notEqual(other.controller.frame?.src, controller.frame?.src, "each view owns its object URL");
  other.controller.disconnect();
  await settle();
  assert.equal(other.sockets[0]?.closed, true, "a socket that opens after disconnecting is closed");
});

test("a snapshot of a conversation without a tab stops at once", async () => {
  const { controller, sockets } = harness();
  controller.connect("beta", "snapshot");
  await settle();
  sockets[0]!.text(state({ running: false, tabs: [], current: null, watching: null }));
  assert.equal(sockets[0]!.closed, true);
  assert.equal(controller.connection, "idle");
  assert.equal(controller.frame, undefined);
});

test("a stream follows state, actions and frames, marks clicks and releases replaced frames", async () => {
  const revoked = vi.spyOn(URL, "revokeObjectURL");
  const { controller, sockets } = harness();
  controller.connect("gamma", "stream");
  await settle();
  const socket = sockets[0]!;
  socket.text(state());
  socket.frame("t1");
  const first = controller.frame!.src;
  socket.text({ type: "action", tabId: "t1", text: "Clicked e2 (button \"Greet\")", point: { x: 640, y: 200 }, at: "2026-09-28T08:00:00.000Z" });
  assert.equal(controller.action?.text, "Clicked e2 (button \"Greet\")");
  assert.deepEqual([controller.pointer?.left, controller.pointer?.top], [50, 25]);
  const key = controller.pointer?.key;
  socket.text({ type: "action", tabId: "t7", text: "Opened a blank tab", point: { x: 1, y: 1 }, at: "2026-09-28T08:00:01.000Z" });
  assert.equal(controller.pointer?.key, key, "a click in another tab does not move the marker");
  socket.frame("t1", [0xff, 0xd8, 1, 0xff, 0xd9]);
  assert.notEqual(controller.frame!.src, first);
  assert.ok(revoked.mock.calls.some((call) => call[0] === first), "the replaced frame's URL is revoked");
  controller.select("t2");
  controller.select(null);
  assert.deepEqual(socket.sent.map((message) => JSON.parse(message) as unknown), [{ action: "select", tabId: "t2" }, { action: "select", tabId: null }]);
  assert.equal(socket.closed, false, "a stream stays open");
  controller.disconnect();
  assert.equal(socket.closed, true);
  assert.equal(controller.pointer, undefined);
  assert.ok(controller.frame, "disconnecting keeps the last frame");
  controller.hostDisconnected();
  assert.equal(controller.frame, undefined);
});

test("frame receipts coalesce across wrap, and pending acknowledgements die with the socket", async (t) => {
  vi.stubGlobal("WebSocket", { OPEN: 1 });
  t.onTestFinished(() => { vi.unstubAllGlobals(); forgetRecentBrowserFrames(); });
  const { controller, sockets } = harness();
  controller.connect("frames", "stream");
  await settle();
  const socket = sockets[0]!;
  socket.text(state());
  socket.frame("t1", undefined, 0xfffffffe);
  socket.frame("t1", undefined, 0xffffffff);
  assert.deepEqual(socket.sent, []);
  await Promise.resolve();
  assert.deepEqual(socket.sent, ['{"f":4294967295}']);
  assert.ok(JSON.stringify({ f: 0xffffffff }).length <= 24);
  socket.frame("t1", undefined, 0, 3);
  await Promise.resolve();
  assert.deepEqual(socket.sent, ['{"f":4294967295}', '{"f":0}']);
  socket.frame("t1", undefined, 1);
  controller.disconnect();
  await Promise.resolve();
  assert.deepEqual(socket.sent, ['{"f":4294967295}', '{"f":0}']);
});

test("a live capture reports a stall, clears on a frame and stops its timer on disconnect", async (t) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("WebSocket", { OPEN: 1 });
  t.onTestFinished(() => { vi.useRealTimers(); vi.unstubAllGlobals(); forgetRecentBrowserFrames(); });
  const { controller, sockets } = harness();
  controller.connect("stall", "stream");
  await settle();
  const socket = sockets[0]!;
  socket.text(state());
  vi.advanceTimersByTime(1_999);
  assert.equal(controller.streamPaused, false);
  socket.text(state());
  vi.advanceTimersByTime(1);
  assert.equal(controller.streamPaused, true);
  socket.frame("t1");
  assert.equal(controller.streamPaused, false);
  vi.advanceTimersByTime(2_000);
  assert.equal(controller.streamPaused, true);
  socket.text(state({ running: false, watching: null }));
  assert.equal(controller.streamPaused, false);
  vi.advanceTimersByTime(2_000);
  assert.equal(controller.streamPaused, false);
  socket.text(state());
  controller.disconnect();
  vi.advanceTimersByTime(2_000);
  assert.equal(controller.streamPaused, false);
});

test("a stream reconnects with backoff, gives up after repeated failures and restarts on connect", async (t) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  t.onTestFinished(() => { vi.useRealTimers(); });
  let losses = 0;
  const { controller, sockets, opened } = harness(() => { losses += 1; });
  controller.connect("delta", "stream");
  await settle();
  sockets[0]!.onclose?.();
  assert.equal(losses, 1, "stream loss is reported synchronously before reconnect");
  assert.equal(controller.connection, "reconnecting");
  vi.advanceTimersByTime(1_000);
  await settle();
  assert.equal(opened.length, 2);
  sockets[1]!.text(state());
  assert.equal(controller.connection, "live", "a state resets the retry budget");
  for (let attempt = 0; attempt < 6; attempt += 1) {
    sockets.at(-1)!.onclose?.();
    vi.advanceTimersByTime(10_000);
    await settle();
  }
  assert.equal(controller.connection, "disconnected");
  assert.equal(controller.mode, undefined);
  const count = opened.length;
  controller.connect("delta", "stream");
  await settle();
  assert.equal(opened.length, count + 1);
  controller.disconnect();
});
