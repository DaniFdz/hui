/** Pins the handoff's pre-release margin and hard deadline with a controllable clock. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { CdpConnection, CdpInputTimeoutError, type CdpLateSettlement } from "./cdp.ts";
import { resolveBrowserExecutable } from "./executable.ts";
import { ManagedBrowser } from "./manager.ts";
import type { BrowserViewState } from "../api/browser.ts";

const detected = await resolveBrowserExecutable("");

for (const settlement of ["ok", "error"] as const) {
  test(`tracked release timeout quarantines according to its late response (${settlement})`, { skip: !detected.executable, timeout: 30_000 }, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "hui-release-tracked-"));
    const browser = new ManagedBrowser({ profileDir: join(dir, "profile"), readSettings: async () => ({ enabled: true, headless: true, executablePath: "", mirrorState: false, allowedOrigins: [] }) });
    t.onTestFinished(async () => { vi.restoreAllMocks(); await browser.stop(); await rm(dir, { recursive: true, force: true }); });
    const call = (params: Record<string, unknown>) => browser.tool("owner", params, { cwd: dir });
    await call({ action: "open", url: "about:blank" });
    const states: BrowserViewState[] = [];
    let ready!: () => void, pressed!: () => void;
    const readyPromise = new Promise<void>((resolve) => { ready = resolve; });
    const pressedPromise = new Promise<void>((resolve) => { pressed = resolve; });
    const actions: string[] = [];
    const viewer = browser.watch("owner", { state: (state) => { states.push(state); if (state.handoff) ready(); }, frame: () => {}, action: (action) => { actions.push(action.text); } });
    t.onTestFinished(() => viewer.close());
    let settle!: (value: CdpLateSettlement) => void, settleOther!: (value: CdpLateSettlement) => void;
    const completion = new Promise<CdpLateSettlement>((resolve) => { settle = resolve; });
    const other = new Promise<CdpLateSettlement>((resolve) => { settleOther = resolve; });
    const send = CdpConnection.prototype.send;
    const spy = vi.spyOn(CdpConnection.prototype, "send").mockImplementation(function (this: CdpConnection, method, params, sessionId, timeout, options) {
      if (method === "Input.dispatchMouseEvent" && params?.["type"] === "mousePressed") return send.call(this, method, params, sessionId, timeout, options).then((value) => { pressed(); return value; });
      if (method === "Input.dispatchMouseEvent" && params?.["type"] === "mouseReleased") return Promise.reject(new CdpInputTimeoutError("late release", completion, false));
      return send.call(this, method, params, sessionId, timeout, options);
    });
    const waiting = call({ action: "handoff", message: "Click", timeoutMs: 5_000 });
    await readyPromise;
    const lease = states.at(-1)?.handoff;
    assert.ok(lease);
    const identity = { tabId: "t1", since: lease.since, by: lease.by } as const;
    viewer.operator({ action: "pointer", ...identity, kind: "down", x: 10, y: 10, button: "left" });
    await pressedPromise;
    vi.spyOn(CdpConnection.prototype, "lateInputs").mockReturnValue({ completions: [completion, other], overflow: false });
    viewer.operator({ action: "continue", ...identity });
    const result = await waiting;
    assert.equal(result.details["releaseUnconfirmed"], true);
    assert.ok(actions.some((line) => /quarantined/u.test(line)));
    assert.ok(actions.every((line) => !/agent is back in control/u.test(line)));
    await assert.rejects(call({ action: "snapshot" }), /quarantined/u);
    settle(settlement);
    await completion;
    await assert.rejects(call({ action: "snapshot" }), /quarantined/u);
    settleOther("ok");
    await other;
    if (settlement === "ok") assert.match((await call({ action: "snapshot" })).text, /Tab t1/u);
    else {
      await assert.rejects(call({ action: "snapshot" }), /quarantined/u);
      await call({ action: "close", tabId: "t1" });
    }
    assert.equal(spy.mock.calls.filter(([method, params]) => method === "Input.dispatchMouseEvent" && params?.["type"] === "mouseReleased").length, 1);
  });
}

test("an idle handoff can continue during its pre-release margin", { skip: !detected.executable, timeout: 30_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-handoff-idle-"));
  const timers = new Map<number, () => void>();
  const browser = new ManagedBrowser({
    profileDir: join(dir, "profile"),
    readSettings: async () => ({ enabled: true, headless: true, executablePath: "", mirrorState: false, allowedOrigins: [] }),
    drainClock: {
      set: (callback, ms) => { timers.set(ms, callback); return ms as unknown as ReturnType<typeof setTimeout>; },
      clear: (timer) => { timers.delete(timer as unknown as number); },
    },
  });
  t.onTestFinished(async () => { await browser.stop(); await rm(dir, { recursive: true, force: true }); });
  const call = (params: Record<string, unknown>) => browser.tool("owner", params, { cwd: dir });
  await call({ action: "open", url: "about:blank" });
  let ready!: () => void;
  const readyPromise = new Promise<void>((resolve) => { ready = resolve; });
  const states: BrowserViewState[] = [];
  const viewer = browser.watch("owner", { state: (state) => { states.push(state); if (state.handoff) ready(); }, frame: () => {}, action: () => {} });
  t.onTestFinished(() => viewer.close());
  const waiting = call({ action: "handoff", message: "Click", timeoutMs: 5_000 });
  await readyPromise;
  const lease = states.at(-1)?.handoff;
  assert.ok(lease);
  timers.get(4_500)!();
  assert.ok(states.at(-1)?.handoff);
  let rejection: string | undefined;
  viewer.operator({ action: "continue", tabId: "t1", since: lease.since, by: lease.by }, undefined, (reason) => { rejection = reason; });
  assert.equal(rejection, undefined);
  assert.equal((await waiting).details["outcome"], "continued");
});

for (const held of [false, true]) {
  test(`pre-release margin rejects later pointer input (held=${held})`, { skip: !detected.executable, timeout: 30_000 }, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "hui-margin-admission-"));
    const timers = new Map<number, () => void>();
    const browser = new ManagedBrowser({
      profileDir: join(dir, "profile"),
      readSettings: async () => ({ enabled: true, headless: true, executablePath: "", mirrorState: false, allowedOrigins: [] }),
      drainClock: {
        set: (callback, ms) => { timers.set(ms, callback); return ms as unknown as ReturnType<typeof setTimeout>; },
        clear: (timer) => { timers.delete(timer as unknown as number); },
      },
    });
    t.onTestFinished(async () => { vi.restoreAllMocks(); await browser.stop(); await rm(dir, { recursive: true, force: true }); });
    const call = (params: Record<string, unknown>) => browser.tool("owner", params, { cwd: dir });
    await call({ action: "open", url: "about:blank" });
    const states: BrowserViewState[] = [];
    let ready!: () => void, pressed!: () => void, released!: () => void;
    const readyPromise = new Promise<void>((resolve) => { ready = resolve; });
    const pressedPromise = new Promise<void>((resolve) => { pressed = resolve; });
    const releasedPromise = new Promise<void>((resolve) => { released = resolve; });
    const viewer = browser.watch("owner", { state: (state) => { states.push(state); if (state.handoff) ready(); }, frame: () => {}, action: () => {} });
    t.onTestFinished(() => viewer.close());
    const send = CdpConnection.prototype.send;
    const spy = vi.spyOn(CdpConnection.prototype, "send").mockImplementation(function (this: CdpConnection, method, params, sessionId, timeout, options) {
      const result = send.call(this, method, params, sessionId, timeout, options);
      if (method === "Input.dispatchMouseEvent" && params?.["type"] === "mousePressed") return result.then((value) => { pressed(); return value; });
      if (method === "Input.dispatchMouseEvent" && params?.["type"] === "mouseReleased") return result.then((value) => { released(); return value; });
      return result;
    });
    const waiting = call({ action: "handoff", message: "Click", timeoutMs: 5_000 });
    await readyPromise;
    const lease = states.at(-1)?.handoff;
    assert.ok(lease);
    const identity = { tabId: "t1", since: lease.since, by: lease.by } as const;
    const pointer = { action: "pointer", ...identity, x: 10, y: 10, button: "left" } as const;
    if (held) { viewer.operator({ ...pointer, kind: "down" }); await pressedPromise; }
    timers.get(4_500)!();
    let rejection: string | undefined;
    viewer.operator({ ...pointer, kind: held ? "up" : "down" }, undefined, (reason) => { rejection = reason; });
    assert.equal(rejection, "stale");
    if (held) await releasedPromise;
    timers.get(5_000)!();
    assert.equal((await waiting).details["outcome"], "timeout");
    assert.equal(spy.mock.calls.filter(([method, params]) => method === "Input.dispatchMouseEvent" && params?.["type"] === "mousePressed").length, held ? 1 : 0);
    assert.equal(spy.mock.calls.filter(([method, params]) => method === "Input.dispatchMouseEvent" && params?.["type"] === "mouseReleased").length, held ? 1 : 0);
  });
}

for (const mode of ["normal", "stalled", "continue"] as const) {
  const stalled = mode !== "normal";
  test(`timeout drains a held pointer before its hard deadline (${mode})`, { skip: !detected.executable, timeout: 30_000 }, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "hui-handoff-deadline-"));
    const timers = new Map<number, () => void>();
    const browser = new ManagedBrowser({
      profileDir: join(dir, "profile"),
      readSettings: async () => ({ enabled: true, headless: true, executablePath: "", mirrorState: false, allowedOrigins: [] }),
      drainTimeoutMs: 6_000,
      drainClock: {
        set: (callback, ms) => { timers.set(ms, callback); return ms as unknown as ReturnType<typeof setTimeout>; },
        clear: (timer) => { timers.delete(timer as unknown as number); },
      },
    });
    t.onTestFinished(async () => { vi.restoreAllMocks(); await browser.stop(); await rm(dir, { recursive: true, force: true }); });
    const call = (params: Record<string, unknown>) => browser.tool("owner", params, { cwd: dir });
    await call({ action: "open", url: "about:blank" });
    const states: BrowserViewState[] = [];
    let handoffReady!: () => void;
    const ready = new Promise<void>((resolve) => { handoffReady = resolve; });
    const actions: string[] = [];
    const viewer = browser.watch("owner", { state: (state) => { states.push(state); if (state.handoff) handoffReady(); }, frame: () => {}, action: (action) => { actions.push(action.text); } });
    t.onTestFinished(() => viewer.close());
    let pressDone!: () => void, releaseStarted!: () => void, releaseDone!: () => void, finishRelease!: (value: Record<string, unknown>) => void;
    const pressed = new Promise<void>((resolve) => { pressDone = resolve; });
    const releasing = new Promise<void>((resolve) => { releaseStarted = resolve; });
    const released = new Promise<void>((resolve) => { releaseDone = resolve; });
    const send = CdpConnection.prototype.send;
    const spy = vi.spyOn(CdpConnection.prototype, "send").mockImplementation(function (this: CdpConnection, method, params, sessionId, timeout, options) {
      if (method === "Input.dispatchMouseEvent" && params?.["type"] === "mousePressed") {
        return send.call(this, method, params, sessionId, timeout, options).then((value) => { pressDone(); return value; });
      }
      if (method === "Input.dispatchMouseEvent" && params?.["type"] === "mouseReleased") {
        releaseStarted();
        if (stalled) return new Promise((resolve) => { finishRelease = resolve; });
        return send.call(this, method, params, sessionId, timeout, options).then((value) => { releaseDone(); return value; });
      }
      return send.call(this, method, params, sessionId, timeout, options);
    });
    const waiting = call({ action: "handoff", message: "Click", timeoutMs: 5_000 });
    await ready;
    const lease = states.at(-1)?.handoff;
    assert.ok(lease);
    const identity = { tabId: "t1", since: lease.since, by: lease.by } as const;
    viewer.operator({ action: "pointer", ...identity, kind: "down", x: 10, y: 10, button: "left" });
    await pressed;
    assert.ok(timers.has(4_500));
    assert.ok(timers.has(5_000));
    if (mode === "continue") {
      viewer.operator({ action: "pointer", ...identity, kind: "up", x: 10, y: 10, button: "left" });
      await releasing;
      viewer.operator({ action: "continue", ...identity });
    }
    timers.get(4_500)!();
    await releasing;
    if (stalled) {
      timers.get(5_000)!();
      const result = await waiting;
      assert.equal(result.details["outcome"], mode === "continue" ? "continued" : "timeout");
      assert.equal(result.details["releaseUnconfirmed"], true);
      assert.ok(actions.every((line) => !/agent has the tab back/u.test(line)));
      await assert.rejects(call({ action: "snapshot" }), /quarantined/u);
      finishRelease({});
      await assert.rejects(call({ action: "snapshot" }), /quarantined/u);
      await call({ action: "close", tabId: "t1" });
    } else {
      await released;
      assert.ok(states.at(-1)?.handoff, "pre-release must not end the handoff");
      timers.get(5_000)!();
      const result = await waiting;
      assert.equal(result.details["outcome"], "timeout");
      assert.equal(timers.has(5_000), false);
    }
    assert.equal(spy.mock.calls.filter(([method, params]) => method === "Input.dispatchMouseEvent" && params?.["type"] === "mouseReleased").length, 1);
  });
}
