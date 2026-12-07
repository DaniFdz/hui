import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test, vi } from "vitest";
import { CdpConnection, type CdpLateSettlement } from "./cdp.ts";
import { resolveBrowserExecutable } from "./executable.ts";
import { BrowserQuarantine, ManagedBrowser } from "./manager.ts";
import type { BrowserViewState } from "../api/browser.ts";

const deferred = () => {
  let resolve!: (outcome: CdpLateSettlement) => void;
  const promise = new Promise<CdpLateSettlement>((done) => { resolve = done; });
  return { promise, resolve };
};

test("quarantine waits for actual CDP responses, including errors, independently per tab", async () => {
  const writer = new PassThrough(), reader = new PassThrough();
  const connection = new CdpConnection(writer, reader);
  const first = connection.send("Input.insertText", { text: "a" }, "session-a");
  const second = connection.send("Input.insertText", { text: "b" }, "session-a");
  const other = connection.send("Input.insertText", { text: "c" }, "session-b");
  const quarantine = new BrowserQuarantine();
  quarantine.hold("t1", connection.lateInputs("session-a"));
  quarantine.hold("t2", connection.lateInputs("session-b"));
  reader.write(`${JSON.stringify({ id: 1, result: {} })}\0`);
  await first;
  assert.equal(quarantine.has("t1"), true);
  reader.write(`${JSON.stringify({ id: 2, error: { message: "refused" } })}\0`);
  await assert.rejects(second, /refused/u);
  assert.equal(quarantine.has("t1"), false);
  assert.equal(quarantine.has("t2"), true);
  reader.write(`${JSON.stringify({ id: 3, result: {} })}\0`);
  await other;
  assert.equal(quarantine.has("t2"), false);
  connection.close();
});

test("only a failed release stays quarantined after late settlement", async () => {
  const quarantine = new BrowserQuarantine();
  const release = deferred(), move = deferred();
  quarantine.hold("t1", { completions: [release.promise, move.promise], releases: [release.promise], overflow: false });
  move.resolve("error");
  await move.promise;
  assert.equal(quarantine.has("t1"), true);
  release.resolve("error");
  await release.promise;
  assert.equal(quarantine.has("t1"), true);
  quarantine.dispose("t1");
  assert.equal(quarantine.has("t1"), false);
});

test("overlapping quarantines retain every outstanding response", async () => {
  const quarantine = new BrowserQuarantine();
  const first = deferred(), second = deferred();
  quarantine.hold("t1", { completions: [first.promise], overflow: false });
  quarantine.hold("t1", { completions: [first.promise, second.promise], overflow: false });
  first.resolve("ok");
  await first.promise;
  assert.equal(quarantine.has("t1"), true);
  second.resolve("error");
  await second.promise;
  assert.equal(quarantine.has("t1"), false);
});

test("overflow is sticky and stale completion cannot clear a later quarantine", async () => {
  const quarantine = new BrowserQuarantine();
  const old = deferred(), current = deferred();
  quarantine.hold("t1", { completions: [old.promise], overflow: true });
  old.resolve("ok");
  await old.promise;
  assert.equal(quarantine.has("t1"), true);
  quarantine.dispose("t1");
  const stale = deferred();
  quarantine.hold("t1", { completions: [stale.promise], overflow: false });
  quarantine.dispose("t1");
  quarantine.hold("t1", { completions: [current.promise], overflow: false });
  stale.resolve("disposed");
  await stale.promise;
  assert.equal(quarantine.has("t1"), true);
  current.resolve("error");
  await current.promise;
  assert.equal(quarantine.has("t1"), false);
});

const detected = await resolveBrowserExecutable("");
test("a drain deadline retires queued input and blocks a late focus continuation", { skip: !detected.executable, timeout: 30_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-drain-"));
  let expire: (() => void) | undefined;
  const browser = new ManagedBrowser({ profileDir: join(dir, "profile"), readSettings: async () => ({ enabled: true, headless: true, executablePath: "", mirrorState: false, allowedOrigins: [] }), drainClock: { set: (callback) => { expire = callback; return 1 as unknown as ReturnType<typeof setTimeout>; }, clear: () => {} } });
  t.onTestFinished(async () => { vi.restoreAllMocks(); await browser.stop(); await rm(dir, { recursive: true, force: true }); });
  const call = (params: Record<string, unknown>) => browser.tool("owner", params, { cwd: dir });
  await call({ action: "open", url: "about:blank" });
  await call({ action: "open", url: "about:blank" });
  const states: BrowserViewState[] = [];
  const viewer = browser.watch("owner", { state: (state) => states.push(state), frame: () => {}, action: () => {} });
  browser.operator("owner", { action: "takeover", tabId: "t1" });
  await Promise.resolve();
  const lease = states.at(-1)?.handoff;
  assert.ok(lease);
  let finishFocus!: (value: Record<string, unknown>) => void;
  let started!: () => void;
  const focusStarted = new Promise<void>((resolve) => { started = resolve; });
  const late = deferred();
  const send = CdpConnection.prototype.send;
  const spy = vi.spyOn(CdpConnection.prototype, "send").mockImplementation(function (this: CdpConnection, method, params, sessionId, timeout, options) {
    if (method === "Runtime.evaluate" && String(params?.["expression"]).includes("const editable =")) {
      started();
      return new Promise((resolve) => { finishFocus = resolve; });
    }
    return send.call(this, method, params, sessionId, timeout, options);
  });
  vi.spyOn(CdpConnection.prototype, "lateInputs").mockReturnValue({ completions: [late.promise], overflow: false });
  const identity = { tabId: "t1", since: lease.since, by: lease.by } as const;
  viewer.operator({ action: "insert", ...identity, text: "first" });
  viewer.operator({ action: "insert", ...identity, text: "second" });
  await focusStarted;
  viewer.operator({ action: "continue", ...identity });
  assert.ok(expire);
  expire();
  await assert.rejects(call({ action: "snapshot", tabId: "t1" }), /quarantined/u);
  await Promise.resolve();
  assert.equal(states.at(-1)?.tabs.find((tab) => tab.id === "t1")?.quarantined, true);
  assert.equal(states.at(-1)?.tabs.find((tab) => tab.id === "t2")?.quarantined, false);
  assert.deepEqual(states.at(-1)?.tabs.find((tab) => tab.id === "t1")?.inputOutcome, { cancelled: 0, dropped: 1, uncertain: true, releaseUnconfirmed: false });
  assert.match((await call({ action: "snapshot", tabId: "t2" })).text, /Tab t2/u);
  finishFocus({ result: { value: true } });
  late.resolve("ok");
  await late.promise;
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(states.at(-1)?.tabs.find((tab) => tab.id === "t1")?.quarantined, false);
  assert.equal(states.at(-1)?.tabs.find((tab) => tab.id === "t1")?.inputOutcome, undefined);
  assert.equal(spy.mock.calls.filter(([method]) => method === "Input.insertText").length, 0);
  viewer.close();
});

test("quarantined tabs reject agent use and takeover, but can be closed", { skip: !detected.executable, timeout: 30_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-quarantine-"));
  const browser = new ManagedBrowser({ profileDir: join(dir, "profile"), readSettings: async () => ({ enabled: true, headless: true, executablePath: "", mirrorState: false, allowedOrigins: [] }) });
  t.onTestFinished(async () => { vi.restoreAllMocks(); await browser.stop(); await rm(dir, { recursive: true, force: true }); });
  const call = (params: Record<string, unknown>) => browser.tool("owner", params, { cwd: dir });
  await call({ action: "open", url: "about:blank" });
  const pending = deferred();
  vi.spyOn(CdpConnection.prototype, "lateInputs").mockReturnValue({ completions: [pending.promise], overflow: false });
  browser.quarantineOperatorInput("owner", "t1");
  const states: BrowserViewState[] = [];
  const viewer = browser.watch("owner", { state: (state) => states.push(state), frame: () => {}, action: () => {} });
  browser.operator("owner", { action: "takeover", tabId: "t1" });
  assert.equal(states.at(-1)?.handoff, null);
  await assert.rejects(call({ action: "snapshot" }), /quarantined/u);
  await assert.rejects(call({ action: "handoff", message: "Please sign in" }), /quarantined/u);
  assert.match((await call({ action: "tabs" })).text, /t1/u);
  pending.resolve("ok");
  await pending.promise;
  assert.match((await call({ action: "snapshot" })).text, /Tab t1/u);
  const again = deferred();
  vi.spyOn(CdpConnection.prototype, "lateInputs").mockReturnValue({ completions: [again.promise], overflow: false });
  browser.quarantineOperatorInput("owner", "t1");
  await call({ action: "close", tabId: "t1" });
  viewer.close();
});
