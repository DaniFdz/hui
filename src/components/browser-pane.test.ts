import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { BrowserPane } from "./browser-pane.ts";

const openSocket = vi.hoisted(() => vi.fn());
vi.mock("../api/browser.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api/browser.ts")>(),
  connectBrowserView: openSocket,
}));

function harness() {
  const pane = new BrowserPane();
  const internal = pane as unknown as {
    browser: { view: unknown; frame: unknown; connection: string; streamPaused: boolean; send: (value: unknown) => void; connect: (session: string, mode: "stream") => void; disconnect: () => void };
    down: (event: PointerEvent) => void; move: (event: PointerEvent) => void; up: (event: PointerEvent) => void; contextMenu: (event: MouseEvent) => void; key: (event: KeyboardEvent) => void;
    willUpdate: (changed: Map<string, unknown>) => void;
    resetInput: (release?: boolean) => void;
  };
  const sent: Record<string, unknown>[] = [];
  internal.browser.view = { handoff: { tabId: "t1", since: "one", by: "agent", message: "wait" }, watching: "t1" };
  internal.browser.connection = "live";
  internal.browser.frame = { tabId: "t1", width: 200, height: 200 };
  internal.browser.send = (value) => sent.push(value as Record<string, unknown>);
  const element = { focus() {}, setPointerCapture() { throw new Error("synthetic"); }, releasePointerCapture() { throw new Error("synthetic"); },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) };
  const event = (type: string, id: number, x: number, y: number) => ({ type, pointerId: id, pointerType: "touch", clientX: x, clientY: y, currentTarget: element, preventDefault() {}, button: 0, detail: 1 }) as unknown as PointerEvent;
  return { pane, internal, sent, event };
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

test("a stalled socket pauses input, preserves releases and Continue, then drains in order", async () => {
  let next = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(++next, cb); return next; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("WebSocket", { OPEN: 1 });
  const frame = () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach((cb) => cb(0)); };
  const sent: Record<string, unknown>[] = [];
  const socket = { bufferedAmount: 0, readyState: 1, binaryType: "", onmessage: null as ((event: { data: string }) => void) | null,
    onclose: null, send: (data: string) => sent.push(JSON.parse(data)), close() {} };
  openSocket.mockResolvedValue(socket);
  const pane = new BrowserPane();
  const internal = pane as unknown as { browser: { connect: (id: string, mode: "stream") => void; disconnect: () => void }; sendInput: (control: unknown) => void; continueHandoff: (tab: string) => void; inputPaused: boolean };
  internal.browser.connect("session", "stream");
  await Promise.resolve();
  socket.onmessage?.({ data: JSON.stringify({ type: "state", running: true, watching: "t1", handoff: { tabId: "t1", since: "one", by: "agent", message: "wait" } }) });
  const wheel = { action: "wheel", tabId: "t1", x: 1, y: 1, deltaX: 0, deltaY: 1 };
  const pointer = (kind: string) => ({ action: "pointer", tabId: "t1", kind, x: 1, y: 1, button: "left" });
  internal.sendInput(pointer("down"));
  socket.bufferedAmount = 300_000;
  internal.sendInput(wheel);
  frame(); frame();
  assert.equal(internal.inputPaused, true);
  internal.sendInput({ action: "key", tabId: "t1", key: "refused" });
  internal.sendInput(pointer("up"));
  internal.sendInput(pointer("down"));
  internal.sendInput(pointer("up"));
  internal.continueHandoff("t1");
  assert.deepEqual(sent.map((s) => s.kind ?? s.action), ["down"]);
  socket.bufferedAmount = 0;
  frame();
  assert.deepEqual(sent.map((s) => s.kind ?? s.action), ["down", "wheel", "up", "continue"]);
  assert.equal(internal.inputPaused, false);
  internal.browser.disconnect();
  pane.disconnectedCallback();
});

test("admission credit pauses at eight and resumes only at low water, preserving Continue", async () => {
  let next = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(++next, cb); return next; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("WebSocket", { OPEN: 1 });
  const frame = () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach((cb) => cb(0)); };
  const sent: Record<string, unknown>[] = [];
  const socket = { bufferedAmount: 0, readyState: 1, binaryType: "", onmessage: null as ((event: { data: string }) => void) | null,
    onclose: null, send: (data: string) => sent.push(JSON.parse(data)), close() {} };
  openSocket.mockResolvedValue(socket);
  const pane = new BrowserPane();
  const input = pane as unknown as { browser: { connect: (id: string, mode: "stream") => void; disconnect: () => void }; sendInput: (control: unknown) => void; continueHandoff: (tab: string) => void; inputPaused: boolean; inputRefused: boolean };
  input.browser.connect("credit", "stream");
  await Promise.resolve();
  socket.onmessage?.({ data: JSON.stringify({ type: "state", running: true, watching: "t1", handoff: { tabId: "t1", since: "one", by: "agent", message: "wait" } }) });
  for (let i = 0; i < 9; i++) input.sendInput({ action: "key", tabId: "t1", key: String(i) });
  frame();
  assert.equal(sent.length, 8);
  assert.equal(input.inputPaused, true);
  input.continueHandoff("t1");
  const ack = (seq: number, accepted = true) => socket.onmessage?.({ data: JSON.stringify({ type: "input", seq, accepted, ...(!accepted ? { reason: "congested" } : {}) }) });
  ack(1, false); frame();
  assert.equal(input.inputRefused, true);
  assert.equal(sent.length, 8);
  ack(2); ack(3); ack(4); frame();
  assert.deepEqual(sent.map((s) => s.action), [...Array(9).fill("key"), "continue"]);
  assert.deepEqual(sent.map((s) => s.seq), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.ok(sent.every((s) => s.since === "one" && s.by === "agent"));
  input.browser.disconnect();
  pane.disconnectedCallback();
});

test("pending event count is bounded while an accepted press can still be released", () => {
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(++next, cb); return next; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const { pane, internal } = harness();
  Object.defineProperty(internal.browser, "bufferedAmount", { value: 300_000, configurable: true });
  const input = internal as unknown as { sendInput: (control: unknown) => void; inputQueue: unknown[]; inputPaused: boolean; continueHandoff: (tab: string) => void };
  input.sendInput({ action: "pointer", tabId: "t1", kind: "down", x: 1, y: 1, button: "left" });
  for (let i = 0; i < 1000; i++) input.sendInput({ action: "key", tabId: "t1", key: "a" });
  assert.equal(input.inputPaused, true);
  assert.equal(input.inputQueue.length, 126);
  input.sendInput({ action: "pointer", tabId: "t1", kind: "up", x: 1, y: 1, button: "left" });
  input.continueHandoff("t1");
  assert.equal(input.inputQueue.length, 128);
  pane.disconnectedCallback();
});

test("touch tap, drag transition, and a second finger release before coalesced wheel", () => {
  let next = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(++next, cb); return next; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const { pane, internal, sent, event } = harness();
  internal.down(event("pointerdown", 1, 10, 10));
  internal.up(event("pointerup", 1, 10, 10));
  assert.deepEqual(sent.map((s) => s.kind), ["down", "up"]);
  sent.length = 0;
  internal.down(event("pointerdown", 1, 10, 10));
  internal.move(event("pointermove", 1, 15, 10));
  internal.down(event("pointerdown", 2, 20, 10));
  assert.deepEqual(sent.map((s) => s.kind), ["down", "up"]);
  assert.deepEqual([sent[1]?.x, sent[1]?.y], [20, 20]);
  internal.move(event("pointermove", 1, 15, 14));
  internal.move(event("pointermove", 2, 20, 14));
  assert.equal(frames.size, 1);
  for (const cb of frames.values()) cb(0);
  assert.deepEqual(sent[2], { action: "wheel", tabId: "t1", since: "one", by: "agent", x: 35, y: 28, deltaX: 0, deltaY: -8 });
  assert.ok(sent.every((control) => control.since === "one" && control.by === "agent"));
  internal.up(event("pointerup", 1, 15, 14));
  internal.up(event("pointerup", 2, 20, 14));
  assert.equal(sent.length, 3);
  pane.disconnectedCallback();
});

test("every driving control carries the handoff identity", () => {
  const { pane, internal, sent } = harness();
  const send = (internal as unknown as { sendInput: (control: unknown) => void }).sendInput.bind(pane);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  send({ action: "pointer", tabId: "t1", kind: "move", x: 1, y: 1, button: "left" });
  send({ action: "key", tabId: "t1", key: "a" });
  send({ action: "insert", tabId: "t1", text: "a" });
  send({ action: "copy", tabId: "t1" });
  assert.deepEqual(sent.map((control) => [control.action, control.since, control.by]), [
    ["pointer", "one", "agent"], ["key", "one", "agent"], ["insert", "one", "agent"], ["copy", "one", "agent"],
  ]);
  pane.disconnectedCallback();
});

test("teardown releases a held drag and cancels its pending move", () => {
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(1, cb); return 1; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const { pane, internal, sent, event } = harness();
  internal.down(event("pointerdown", 1, 10, 10));
  internal.move(event("pointermove", 1, 16, 10));
  pane.disconnectedCallback();
  assert.deepEqual(sent.map((s) => s.kind), ["down", "up"]);
  assert.equal(frames.size, 0);
});

test("handoff end drops stale input; changing watched tab releases a still-held handoff", () => {
  vi.useFakeTimers();
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(1, cb); return 1; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  for (const { view, kinds } of [
    { view: { watching: "t1" }, kinds: ["down"] },
    { view: { watching: "t2", handoff: { tabId: "t1", since: "one", by: "agent" } }, kinds: ["down", "up"] },
    { view: { watching: "t1", handoff: { tabId: "t1", since: "two", by: "agent" } }, kinds: ["down"] },
  ]) {
    const { pane, internal, sent, event } = harness();
    internal.down(event("pointerdown", 1, 10, 10));
    internal.move(event("pointermove", 1, 16, 10));
    internal.browser.view = view;
    internal.willUpdate(new Map());
    internal.up(event("pointerup", 1, 16, 10));
    vi.advanceTimersByTime(450);
    assert.deepEqual(sent.map((s) => s.kind), kinds);
    if (kinds.length === 2) assert.deepEqual([sent[1]?.tabId, sent[1]?.x, sent[1]?.y], ["t1", 20, 20]);
    assert.equal(frames.size, 0);
    pane.disconnectedCallback();
  }
});

test("switch waits for queued input and its release before selecting the new tab", () => {
  vi.useFakeTimers();
  let next = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(++next, cb); return next; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const { pane, internal, sent } = harness();
  let buffered = 300_000;
  Object.defineProperty(internal.browser, "bufferedAmount", { get: () => buffered });
  const selections: (string | null)[] = [];
  (internal.browser as unknown as { select: (id: string | null) => void }).select = (id) => selections.push(id);
  const input = internal as unknown as { sendInput: (control: unknown) => void; select: (id: string | null) => void };
  input.sendInput({ action: "pointer", tabId: "t1", kind: "down", x: 1, y: 1, button: "left" });
  input.sendInput({ action: "key", tabId: "t1", key: "a" });
  input.select("t2");
  assert.deepEqual(selections, []);
  buffered = 0;
  const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach((cb) => cb(0));
  assert.deepEqual(sent.map((s) => s.kind ?? s.action), ["down", "key", "up"]);
  assert.deepEqual(selections, ["t2"]);
  pane.disconnectedCallback();
});

test("a same-lease view reset drains queued input without crossing the lease", () => {
  vi.useFakeTimers();
  let next = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(++next, cb); return next; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const { pane, internal, sent } = harness();
  let buffered = 300_000;
  Object.defineProperty(internal.browser, "bufferedAmount", { get: () => buffered });
  const input = internal as unknown as { sendInput: (control: unknown) => void; validateInput: () => void };
  input.sendInput({ action: "key", tabId: "t1", key: "a" });
  internal.browser.view = { watching: "t2", handoff: { tabId: "t1", since: "one", by: "agent", message: "wait" } };
  input.validateInput();
  assert.deepEqual(sent, []);
  buffered = 0;
  const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach((cb) => cb(0));
  assert.deepEqual(sent, [{ action: "key", tabId: "t1", key: "a", since: "one", by: "agent" }]);
  pane.disconnectedCallback();
});

test("switch cancels and counts undispatched input at the handoff margin", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const { pane, internal, sent } = harness();
  internal.browser.view = { watching: "t1", handoff: { tabId: "t1", since: "one", by: "agent", message: "wait", inputDeadline: "2026-01-01T00:00:01Z" } };
  Object.defineProperty(internal.browser, "bufferedAmount", { value: 300_000 });
  const selections: (string | null)[] = [];
  (internal.browser as unknown as { select: (id: string | null) => void }).select = (id) => selections.push(id);
  const input = internal as unknown as { sendInput: (control: unknown) => void; select: (id: string | null) => void; cancelledLocalInput: number };
  input.sendInput({ action: "key", tabId: "t1", key: "a" });
  input.sendInput({ action: "key", tabId: "t1", key: "b" });
  input.select("t2");
  vi.advanceTimersByTime(1_000);
  assert.equal(input.cancelledLocalInput, 2);
  assert.deepEqual(sent, []);
  assert.deepEqual(selections, ["t2"]);
  pane.disconnectedCallback();
});

test("a queued two-finger scroll is sent before the next tap", () => {
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(++next, cb); return next; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const { pane, internal, sent, event } = harness();
  internal.down(event("pointerdown", 1, 10, 10));
  internal.down(event("pointerdown", 2, 20, 10));
  internal.move(event("pointermove", 1, 10, 15));
  internal.up(event("pointerup", 1, 10, 15));
  internal.up(event("pointerup", 2, 20, 10));
  assert.equal(sent.length, 0);
  internal.down(event("pointerdown", 3, 10, 10));
  internal.up(event("pointerup", 3, 10, 10));
  assert.equal(sent.length, 0);
  const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach((cb) => cb(0));
  assert.deepEqual(sent.map((s) => s.action === "wheel" ? "wheel" : s.kind), ["wheel", "down", "up"]);
  assert.equal(frames.size, 0);
  pane.disconnectedCallback();
});

test("successive scrolls separated by a tap preserve order across frames", () => {
  let next = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(++next, cb); return next; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const frame = () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach((cb) => cb(0)); };
  const { pane, internal, sent, event } = harness();
  const scroll = (id: number) => {
    internal.down(event("pointerdown", id, 10, 10)); internal.down(event("pointerdown", id + 1, 20, 10));
    internal.move(event("pointermove", id, 10, 15));
    internal.up(event("pointerup", id, 10, 15)); internal.up(event("pointerup", id + 1, 20, 10));
  };
  scroll(1);
  internal.down(event("pointerdown", 3, 10, 10)); internal.up(event("pointerup", 3, 10, 10));
  scroll(4);
  assert.equal(sent.length, 0);
  frame();
  assert.deepEqual(sent.map((s) => s.action === "wheel" ? "wheel" : s.kind), ["wheel", "down", "up"]);
  frame();
  assert.deepEqual(sent.map((s) => s.action === "wheel" ? "wheel" : s.kind), ["wheel", "down", "up", "wheel"]);
  pane.disconnectedCallback();
});

test("Continue follows queued wheels, press, key and insert without splitting their order", () => {
  let next = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(++next, cb); return next; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const frame = () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach((cb) => cb(0)); };
  const { pane, internal, sent } = harness();
  const input = internal as unknown as { sendInput: (control: unknown) => void; continueHandoff: (tab: string) => void };
  const wheel = { action: "wheel", tabId: "t1", x: 1, y: 1, deltaX: 0, deltaY: 1 };
  input.sendInput(wheel);
  input.sendInput({ action: "pointer", tabId: "t1", kind: "down", x: 1, y: 1, button: "left" });
  input.sendInput({ action: "key", tabId: "t1", key: "a" });
  input.sendInput(wheel);
  input.sendInput({ action: "insert", tabId: "t1", text: "b" });
  input.continueHandoff("t1");
  input.sendInput({ action: "key", tabId: "t1", key: "c" });
  frame();
  assert.deepEqual(sent.map((s) => s.kind ?? s.action), ["wheel", "down", "key"]);
  frame();
  assert.deepEqual(sent.map((s) => s.kind ?? s.action), ["wheel", "down", "key", "wheel", "insert", "up", "continue"]);
  assert.equal(frames.size, 0);
  pane.disconnectedCallback();
});

test("large coalesced wheels drain within server limits before later input, even under backpressure", () => {
  let next = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(++next, cb); return next; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const frame = () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach((cb) => cb(0)); };
  const { pane, internal, sent } = harness();
  let buffered = 0;
  Object.defineProperty(internal.browser, "bufferedAmount", { get: () => buffered });
  const input = internal as unknown as { sendInput: (control: unknown) => void; inputQueue: unknown[]; continueHandoff: (tab: string) => void };
  const wheel = (deltaX: number, deltaY: number) => input.sendInput({ action: "wheel", tabId: "t1", x: 1, y: 1, deltaX, deltaY });
  wheel(80_000, -90_000);
  wheel(180_000, -160_000);
  input.sendInput({ action: "key", tabId: "t1", key: "a" });
  wheel(-220_000, 210_000);
  input.continueHandoff("t1");
  assert.equal(input.inputQueue.length, 4);
  frame();
  assert.deepEqual(sent.map((s) => [s.action, s.deltaX, s.deltaY]), [["wheel", 100_000, -100_000]]);
  buffered = 300_000;
  frame(); frame();
  assert.equal(sent.length, 1);
  buffered = 0;
  frame();
  assert.equal(sent.length, 2);
  frame();
  assert.deepEqual(sent.map((s) => s.action), ["wheel", "wheel", "wheel", "key"]);
  frame(); frame(); frame();
  assert.deepEqual(sent.map((s) => s.action), ["wheel", "wheel", "wheel", "key", "wheel", "wheel", "wheel", "continue"]);
  const wheels = sent.filter((s) => s.action === "wheel");
  assert.deepEqual(wheels.map((s) => [s.deltaX, s.deltaY]), [
    [100_000, -100_000], [100_000, -100_000], [60_000, -50_000],
    [-100_000, 100_000], [-100_000, 100_000], [-20_000, 10_000],
  ]);
  assert.equal(frames.size, 0);
  pane.disconnectedCallback();
});

test("a replacement handoff on the same tab discards a queued wheel", () => {
  let next = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(++next, cb); return next; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const { pane, internal, sent, event } = harness();
  internal.down(event("pointerdown", 1, 10, 10));
  internal.down(event("pointerdown", 2, 20, 10));
  internal.move(event("pointermove", 1, 10, 15));
  assert.equal(frames.size, 1);
  internal.browser.view = { watching: "t1", handoff: { tabId: "t1", since: "two", by: "agent" } };
  internal.willUpdate(new Map());
  assert.equal(frames.size, 0);
  assert.deepEqual(sent, []);
  pane.disconnectedCallback();
});

test("stream loss cancels a held drag and queued input without sending a release", () => {
  let next = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(++next, cb); return next; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const { pane, internal, sent, event } = harness();
  internal.down(event("pointerdown", 1, 10, 10));
  internal.move(event("pointermove", 1, 16, 10));
  internal.browser.connection = "reconnecting";
  internal.willUpdate(new Map());
  internal.browser.connection = "live";
  internal.up(event("pointerup", 1, 16, 10));
  for (const cb of frames.values()) cb(0);
  assert.deepEqual(sent.map((s) => s.kind), ["down"]);
  assert.equal(frames.size, 0);
  pane.disconnectedCallback();
});

test("socket state transitions and stream loss synchronously discard gestures before a restored handoff", async () => {
  vi.useFakeTimers();
  let next = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(++next, cb); return next; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  for (const transition of ["identity", "end", "loss"] as const) {
    const socket = { binaryType: "", onmessage: null as ((event: { data: string }) => void) | null,
      onclose: null as (() => void) | null, close() {} };
    openSocket.mockResolvedValue(socket);
    const { pane, internal, sent, event } = harness();
    internal.browser.connect("session", "stream");
    await Promise.resolve();
    const handoff = { tabId: "t1", since: "one", by: "agent", message: "wait" };
    const state = (value: unknown) => socket.onmessage?.({ data: JSON.stringify({ type: "state", running: true, watching: "t1", handoff: value }) });
    state(handoff);
    internal.browser.frame = { tabId: "t1", width: 200, height: 200 };
    internal.down(event("pointerdown", 1, 10, 10));
    internal.move(event("pointermove", 1, 16, 10));
    if (transition === "loss") socket.onclose?.();
    else state(transition === "identity" ? { ...handoff, since: "two" } : null);
    // Restore before Lit can render, as can happen with consecutive socket messages.
    state(handoff);
    internal.up(event("pointerup", 1, 16, 10));
    vi.advanceTimersByTime(450);
    assert.deepEqual(sent.map((s) => s.kind), ["down"], transition);
    assert.equal(frames.size, 0, transition);
    internal.browser.disconnect();
    pane.disconnectedCallback();
  }
});

test("stationary mouse and pen long presses send only one context click", () => {
  vi.useFakeTimers();
  const { pane, internal, sent, event } = harness();
  for (const pointerType of ["mouse", "pen"]) {
    const pointer = (type: string) => ({ ...event(type, 1, 10, 10), pointerType }) as PointerEvent;
    internal.down(pointer("pointerdown"));
    vi.advanceTimersByTime(450);
    internal.contextMenu(pointer("contextmenu"));
    internal.up(pointer("pointerup"));
    internal.contextMenu(pointer("contextmenu"));
    assert.deepEqual(sent.splice(0).map((s) => [s.kind, s.button, s.since, s.by]), [
      ["down", "right", "one", "agent"], ["up", "right", "one", "agent"],
    ]);
  }
  const right = (type: string) => ({ ...event(type, 1, 10, 10), pointerType: "mouse", button: 2 }) as PointerEvent;
  internal.down(right("pointerdown"));
  internal.contextMenu(right("contextmenu"));
  vi.advanceTimersByTime(900);
  internal.up(right("pointerup"));
  internal.contextMenu(right("contextmenu"));
  assert.deepEqual(sent.map((s) => [s.kind, s.button]), [["down", "right"], ["up", "right"]]);
  pane.disconnectedCallback();
});

test("a key during a touch long press does not turn its lift or movement into a primary press", () => {
  vi.useFakeTimers();
  const { pane, internal, sent, event } = harness();
  internal.down(event("pointerdown", 1, 10, 10));
  vi.advanceTimersByTime(450);
  internal.key({ key: "a", preventDefault() {} } as KeyboardEvent);
  internal.move(event("pointermove", 1, 20, 10));
  internal.up(event("pointerup", 1, 20, 10));
  assert.deepEqual(sent.map((s) => [s.action, s.kind, s.button]), [
    ["pointer", "down", "right"], ["pointer", "up", "right"], ["key", undefined, undefined],
  ]);
  pane.disconnectedCallback();
});

test("hover resumes after a long press and an unpaired context menu is forwarded", () => {
  vi.useFakeTimers();
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { frames.set(1, cb); return 1; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const { pane, internal, sent, event } = harness();
  const pointer = (type: string) => ({ ...event(type, 1, 10, 10), pointerType: "mouse", buttons: type === "pointerdown" ? 1 : 0 }) as PointerEvent;
  internal.down(pointer("pointerdown"));
  vi.advanceTimersByTime(450);
  internal.up(pointer("pointerup"));
  internal.move(pointer("pointermove"));
  for (const cb of frames.values()) cb(0);
  assert.deepEqual(sent.map((s) => s.kind), ["down", "up", "move"]);
  // A fresh gesture clears long-press suppression; an unpaired menu is not a physical right click.
  internal.down(pointer("pointerdown"));
  internal.up(pointer("pointercancel"));
  internal.contextMenu({ ...pointer("contextmenu"), button: 2 } as MouseEvent);
  assert.deepEqual(sent.map((s) => [s.kind, s.button]), [["down", "right"], ["up", "right"], ["move", "left"], ["down", "right"], ["up", "right"]]);
  pane.disconnectedCallback();
});

test("a held primary releases under backpressure without admitting a partial context click", () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const { pane, internal, sent, event } = harness();
  const pointer = (type: string) => ({ ...event(type, 1, 10, 10), pointerType: "mouse" }) as PointerEvent;
  internal.down(pointer("pointerdown"));
  internal.move({ ...pointer("pointermove"), clientX: 16 } as PointerEvent);
  (internal as unknown as { inputPaused: boolean }).inputPaused = true;
  vi.advanceTimersByTime(450);
  internal.up(pointer("pointerup"));
  assert.deepEqual(sent.map((s) => [s.kind, s.button]), [["down", "left"]]);
  pane.disconnectedCallback();
  assert.deepEqual(sent.map((s) => [s.kind, s.button]), [["down", "left"], ["up", "left"]]);
});

test("mouse and pen taps preserve click counts, drags start at the original point, and cancels do not invent clicks", () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const { pane, internal, sent, event } = harness();
  for (const pointerType of ["mouse", "pen"]) {
    const pointer = (type: string, x = 10, detail = 1) => ({ ...event(type, 1, x, 10), pointerType, detail }) as PointerEvent;
    for (const detail of [1, 2, 3]) {
      internal.down(pointer("pointerdown", 10, detail));
      assert.equal(sent.length, 0);
      internal.up(pointer("pointerup", 10, detail));
      assert.deepEqual(sent.splice(0).map((s) => [s.kind, s.clickCount]), [["down", detail], ["up", detail]]);
    }
    internal.down(pointer("pointerdown"));
    internal.move(pointer("pointermove", 11));
    assert.equal(sent.length, 0);
    internal.move(pointer("pointermove", 16));
    internal.up(pointer("pointerup", 16));
    assert.deepEqual(sent.splice(0).map((s) => [s.kind, s.x]), [["down", 20], ["move", 32], ["up", 32]]);
    internal.down(pointer("pointerdown"));
    internal.up(pointer("pointercancel"));
    vi.advanceTimersByTime(450);
    assert.deepEqual(sent, []);
  }
  pane.disconnectedCallback();
});

test("cancelled touch does not click, and a long press sends only a context click", () => {
  vi.useFakeTimers();
  const { pane, internal, sent, event } = harness();
  internal.down(event("pointerdown", 1, 10, 10));
  internal.up(event("pointercancel", 1, 10, 10));
  assert.equal(sent.length, 0);
  internal.down(event("pointerdown", 2, 10, 10));
  vi.advanceTimersByTime(450);
  internal.up(event("pointerup", 2, 10, 10));
  assert.deepEqual(sent.map((s) => [s.kind, s.button]), [["down", "right"], ["up", "right"]]);
  pane.disconnectedCallback();
});

/** A Lit template's markup, with bound values written out. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, i) => part + markup(template.values[i])).join("");
  }
  return ["string", "number", "boolean"].includes(typeof value) ? String(value) : "";
}

const viewing = {
  running: true, mode: "headless",
  tabs: [{ id: "t1", title: "Fixture", url: "http://127.0.0.1:5173/" }, { id: "t4", title: "", url: "https://example.com/docs" }],
  current: "t1", watching: "t1", following: true,
  handoff: null,
};

test("the pane draws its card across the pane with the page fitted to the room left", () => {
  const { pane, internal } = harness();
  internal.browser.view = viewing;
  const card = markup(pane.render());
  assert.match(card, /^<div class="hui-browser-stage">/u, "the stage fills the pane with no scroll class until its card needs one");
  assert.match(card, /data-testid=browser-view-card/u, "the card names itself for the surface proof");
  assert.doesNotMatch(card, /hui-browser-stage--scroll/u);
  assert.doesNotMatch(card, /hui-browser-pane__card[^>]*style=width:/u, "the card takes the pane's width instead of a measured cap");
  assert.match(card, /class="hui-cu__viewport" style=--hui-cu-ratio:1>/u, "the page carries its ratio into the fitted viewport");
  pane.disconnectedCallback();
});

test("the card carries the tab's wait: the badge, the strip and Continue, with the page as the operator's", () => {
  const { pane, internal } = harness();
  internal.browser.view = { ...viewing, handoff: { tabId: "t1", message: "Sign in, then continue.", since: "2026-09-28T09:05:00.000Z", by: "agent" } };
  const card = markup(pane.render());
  assert.match(card, /hui-cu__state-word">Your turn</u, "the head's badge says whose turn it is");
  assert.match(card, /<strong>Your turn\.<\/strong> Sign in, then continue\./u, "the agent's own sentence leads the strip");
  assert.match(card, /class="hui-cu__btn" @click=>I'm done — continue<\/button>/u, "the wait ends on the operator's own button");
  assert.match(card, /hui-cu__page hui-cu__page--driving/u, "the page itself is the input surface");
  assert.match(card, /aria-label=Your turn: the agent is waiting/u, "and says whose turn it is when it takes the focus");
  assert.doesNotMatch(card, /Take control/u, "a wait already holds the tab");
  assert.match(card, /data-hui-tooltip=You have control of this tab; the agent waits\.>You have control; the agent waits\.</u, "the footer names who drives and at length in its tooltip");
  assert.match(card, /class="hui-cu__pick"/u, "the card keeps the tab picker's own row");
  assert.match(card, /hui-cu__picker/u, "with the picker that chooses which tab to watch");
  assert.doesNotMatch(card, /aria-live/u, "the badge's role=status is the card's one live region");
  pane.disconnectedCallback();
});

test("a tab the operator took says so, and a plain live tab offers to take or to stop watching", () => {
  const { pane, internal } = harness();
  internal.browser.view = { ...viewing, handoff: { tabId: "t1", message: "You took control. The agent is stopped.", since: "2026-09-28T09:05:00.000Z", by: "operator" } };
  const taken = markup(pane.render());
  assert.match(taken, /hui-cu__state-word">You have control</u);
  assert.match(taken, /<strong>You have control\.<\/strong> The agent is stopped\./u);
  assert.match(taken, /aria-label=You have control of the page/u);
  assert.match(taken, /You have control; the agent is stopped\.</u);

  internal.browser.view = { ...viewing, following: false, watching: "t4" };
  const watching = markup(pane.render());
  assert.match(watching, /hui-cu__state-word">Live</u, "the head's badge says the stream is live");
  assert.match(watching, /class="hui-cu__btn" @click=>Take control<\/button>/u);
  assert.match(watching, /class="hui-cu__btn" @click=>Follow agent<\/button>/u);
  assert.match(watching, /hui-cu__address">https:\/\/example\.com\/docs</u, "the address bar names the watched tab");
  assert.doesNotMatch(watching, /hui-cu__page--driving/u, "a tab nobody handed over stays view only");
  assert.match(watching, /View only · the agent controls this browser/u, "with no step yet, the card says it only watches");
  pane.disconnectedCallback();
});

test("the pane keeps main's notice strips, reload notice and wording inside the card", () => {
  const { pane, internal } = harness();
  internal.browser.view = viewing;
  internal.browser.connection = "incompatible";
  const card = markup(pane.render());
  assert.match(card, /role="alert"/u);
  assert.match(card, /The browser view and gateway use incompatible protocols\. Reload HUI to try again; input is disabled\./u);
  assert.match(card, /class="hui-cu__btn" @click=>Reload HUI<\/button>/u);
  assert.match(card, /hui-cu__state-word">Incompatible</u);
  // The last frame stays on screen; with no frame at all the page carries the shared incompatible message.
  internal.browser.frame = undefined;
  assert.match(markup(pane.render()), /The browser view is incompatible with the gateway\./u, "the page keeps the shared empty message");
  internal.browser.frame = { tabId: "t1", width: 200, height: 200 };

  internal.browser.connection = "live";
  internal.browser.streamPaused = true;
  const paused = markup(pane.render());
  assert.match(paused, /<div class="hui-cu__notice" role="status">No new browser frame<\/div>/u);
  pane.disconnectedCallback();
});
