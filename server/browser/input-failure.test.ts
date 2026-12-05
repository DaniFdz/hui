/** Pins uncertain operator input failures without replaying failed or queued commands. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { CdpConnection, CdpError } from "./cdp.ts";
import { resolveBrowserExecutable } from "./executable.ts";
import { ManagedBrowser } from "./manager.ts";
import type { BrowserViewState } from "../api/browser.ts";

const detected = await resolveBrowserExecutable("");
for (const kind of ["wheel", "keyDown", "keyUp", "text", "pointerDown", "pointerUp"] as const) {
  test(`operator ${kind} failure is reported once and is not retried`, { skip: !detected.executable, timeout: 30_000 }, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "hui-input-failure-"));
    const browser = new ManagedBrowser({ profileDir: join(dir, "profile"), readSettings: async () => ({ enabled: true, headless: true, executablePath: "", mirrorState: false, allowedOrigins: [] }) });
    t.onTestFinished(async () => { vi.restoreAllMocks(); await browser.stop(); await rm(dir, { recursive: true, force: true }); });
    const call = (params: Record<string, unknown>) => browser.tool("owner", params, { cwd: dir });
    await call({ action: "open", url: "about:blank" });
    let ready!: () => void, failed!: () => void;
    const readyPromise = new Promise<void>((resolve) => { ready = resolve; });
    const failedPromise = new Promise<void>((resolve) => { failed = resolve; });
    const states: BrowserViewState[] = [], actions: string[] = [];
    const viewer = browser.watch("owner", { state: (state) => { states.push(state); if (state.handoff) ready(); }, frame: () => {}, action: (action) => { actions.push(action.text); if (action.text.includes("outcome is uncertain")) failed(); } });
    t.onTestFinished(() => viewer.close());
    const original = CdpConnection.prototype.send;
    const matches = (method: string, params?: Record<string, unknown>) => kind === "wheel" ? method === "Input.dispatchMouseEvent" && params?.["type"] === "mouseWheel"
      : kind === "text" ? method === "Input.insertText"
      : kind === "keyDown" ? method === "Input.dispatchKeyEvent" && params?.["type"] === "keyDown"
      : kind === "keyUp" ? method === "Input.dispatchKeyEvent" && params?.["type"] === "keyUp"
      : method === "Input.dispatchMouseEvent" && params?.["type"] === (kind === "pointerDown" ? "mousePressed" : "mouseReleased");
    const spy = vi.spyOn(CdpConnection.prototype, "send").mockImplementation(function (this: CdpConnection, method, params, sessionId, timeout, options) {
      if (matches(method, params)) return Promise.reject(new CdpError("input failed"));
      return original.call(this, method, params, sessionId, timeout, options);
    });
    const waiting = call({ action: "handoff", message: "Input", timeoutMs: 5_000 });
    await readyPromise;
    const lease = states.at(-1)?.handoff;
    assert.ok(lease);
    const id = { tabId: "t1", since: lease.since, by: lease.by } as const;
    if (kind === "wheel") viewer.operator({ action: "wheel", ...id, x: 1, y: 1, deltaX: 0, deltaY: 10 });
    else if (kind === "keyDown" || kind === "keyUp" || kind === "text") viewer.operator({ action: "key", ...id, key: kind === "text" ? "é" : "a" });
    else {
      viewer.operator({ action: "pointer", ...id, kind: "down", x: 1, y: 1, button: "left" });
      if (kind === "pointerUp") viewer.operator({ action: "pointer", ...id, kind: "up", x: 1, y: 1, button: "left" });
    }
    await failedPromise;
    let rejected: string | undefined;
    viewer.operator({ action: "wheel", ...id, x: 1, y: 1, deltaX: 0, deltaY: 10 }, undefined, (reason) => { rejected = reason; });
    assert.equal(rejected, "stale");
    viewer.operator({ action: "continue", ...id });
    await waiting;
    assert.equal(spy.mock.calls.filter(([method, params]) => matches(method, params)).length, 1);
    assert.equal(actions.filter((text) => text.includes("outcome is uncertain")).length, 1);
  });
}
