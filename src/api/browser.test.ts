/** Checks managed-browser wire decoders against golden binary frames and malformed JSON. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test, vi } from "vitest";
import { BrowserProtocolIncompatible, browserProtocolSupported, connectBrowserView, decodeBrowserFrame, parseBrowserViewMessage } from "./browser.ts";

test("a new pane refuses an old gateway before opening a socket", async () => {
  const socket = vi.fn();
  vi.stubGlobal("WebSocket", socket);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ url: "/__hui/browser-stream?ticket=old" }), { headers: { "content-type": "application/json" } })));
  try {
    await assert.rejects(connectBrowserView("legacy"), BrowserProtocolIncompatible);
    assert.equal(socket.mock.calls.length, 0);
  } finally { vi.unstubAllGlobals(); }
});

test("a legacy or incompatible gateway cannot negotiate a browser stream", () => {
  for (const range of [{}, { protoMin: 1, protoMax: 1 }, { protoMin: 1.5, protoMax: 2 }, { protoMin: 2, protoMax: 1 }, { protoMin: "1", protoMax: 1 }]) assert.equal(browserProtocolSupported(range), false);
  assert.equal(browserProtocolSupported({ protoMin: 2, protoMax: 3 }), true);
  assert.deepEqual(parseBrowserViewMessage({ type: "input", seq: 1, accepted: false, reason: "future-code" }), { type: "input", seq: 1, accepted: false, reason: "future-code" });
});

test("golden frames decode and malformed frames are rejected", async () => {
  const fixture = JSON.parse(await readFile(new URL("./browser.fixture.json", import.meta.url), "utf8"));
  const image = Buffer.from(fixture.image, "hex");
  const encoded = new Uint8Array(Buffer.from(fixture.frame, "hex"));
  const decoded = decodeBrowserFrame(encoded.buffer as ArrayBuffer);
  assert.deepEqual(decoded?.header, fixture.header);
  assert.deepEqual([...decoded!.image], [...image]);
  // A view into a larger buffer decodes from its own offset.
  const padded = new Uint8Array(encoded.length + 8);
  padded.set(encoded, 8);
  assert.deepEqual(decodeBrowserFrame(padded.subarray(8))?.header.tabId, fixture.header.tabId);
  const header = (value: unknown) => {
    const json = new TextEncoder().encode(JSON.stringify(value));
    const out = new Uint8Array(12 + json.length + 1);
    new DataView(out.buffer).setUint32(0, json.length);
    out.set(json, 4);
    return out;
  };
  for (const bad of [
    new Uint8Array([0, 0]),
    new Uint8Array([0, 0, 0xff, 0xff, 1]),
    header({ tabId: "x1", width: 10, height: 10, seq: 1 }),
    header({ tabId: "t1", width: 0, height: 10, seq: 1 }),
    header({ tabId: "t1", width: 10, height: 99_999, seq: 1 }),
    header({ tabId: "t1", width: 10, height: 10 }),
    header({ tabId: "t1", width: 10, height: 10, seq: 1 }).subarray(0, -1),
    encoded.subarray(0, encoded.length - image.length - 1),
  ]) assert.equal(decodeBrowserFrame(bad), undefined);
});

test("a handoff carries who holds the tab, and an older state is the agent's wait", () => {
  const handoffOf = (value: unknown) => {
    const message = parseBrowserViewMessage({
      type: "state", running: true, tabs: [{ id: "t1", title: "Fixture", url: "http://127.0.0.1/" }],
      current: "t1", watching: "t1", following: true, handoff: value,
    });
    return message?.type === "state" ? message.handoff : undefined;
  };
  assert.deepEqual(handoffOf({ tabId: "t1", message: "You took control. The agent is stopped.", since: "now", by: "operator" }), {
    tabId: "t1", message: "You took control. The agent is stopped.", since: "now", by: "operator",
  });
  assert.deepEqual(handoffOf({ tabId: "t1", message: "Sign in.", since: "now" }), { tabId: "t1", message: "Sign in.", since: "now", by: "agent" }, "a state from before the field is the agent's wait");
  assert.equal(handoffOf({ tabId: "t1", message: "Sign in.", by: "someone" })?.by, "agent", "an unknown holder is the agent");
  assert.equal(handoffOf({ message: "Sign in.", by: "operator" }), null, "a handoff naming no tab is none");
});

test("invalid input acknowledgements survive wire decoding", () => {
  const acknowledgement = { type: "input", seq: 12, accepted: false, reason: "invalid" };
  assert.deepEqual(parseBrowserViewMessage(acknowledgement), acknowledgement);
});

test("tab quarantine and input outcome survive wire decoding", () => {
  const message = parseBrowserViewMessage({ type: "state", running: true, tabs: [{ id: "t1", title: "", url: "", quarantined: true, inputOutcome: { dropped: 2, uncertain: true, releaseUnconfirmed: false } }], watching: "t1" });
  assert.equal(message?.type, "state");
  if (message?.type === "state") assert.deepEqual(message.tabs[0], { id: "t1", title: "", url: "", quarantined: true, inputOutcome: { cancelled: 0, dropped: 2, uncertain: true, releaseUnconfirmed: false } });
});

test("view messages are validated before the pane uses them", () => {
  assert.deepEqual(parseBrowserViewMessage({ type: "state", running: true, mode: "windowed", tabs: [{ id: "t1", title: 7, url: "u" }, { id: "../x" }, null], current: "t1", watching: "bogus", following: false }), {
    type: "state", running: true, mode: "windowed", tabs: [{ id: "t1", title: "", url: "u" }], current: "t1", watching: null, following: false, handoff: null,
  });
  assert.deepEqual(parseBrowserViewMessage({ type: "action", tabId: "t2", text: "Clicked e2", point: { x: 5, y: "7" }, at: "now" }), {
    type: "action", tabId: "t2", text: "Clicked e2", at: "now",
  });
  assert.deepEqual(parseBrowserViewMessage({ type: "action", tabId: "t2", kind: "click", text: "Clicked e2", at: "now" }), {
    type: "action", tabId: "t2", kind: "click", text: "Clicked e2", at: "now",
  }, "a step kind travels to the pane");
  // An absent or non-string kind is left off rather than guessed.
  assert.deepEqual(parseBrowserViewMessage({ type: "action", tabId: "t2", kind: "", text: "Clicked e2", at: "now" }), {
    type: "action", tabId: "t2", text: "Clicked e2", at: "now",
  });
  const untypedKind = parseBrowserViewMessage({ type: "action", tabId: "t2", kind: 7, text: "Clicked e2", at: "now" });
  assert.deepEqual(untypedKind, { type: "action", tabId: "t2", text: "Clicked e2", at: "now" });
  assert.equal(Object.hasOwn(untypedKind!, "kind"), false, "a non-string kind leaves the field off");
  assert.deepEqual(parseBrowserViewMessage({ type: "action", tabId: "t2", text: "Clicked e2", point: { x: 5, y: 7 }, at: "now" })?.type, "action");
  for (const bad of [null, [], { type: "frame" }, { type: "action", tabId: "t1" }, { type: "action", tabId: "tab", text: "x" }]) {
    assert.equal(parseBrowserViewMessage(bad), undefined);
  }
});
