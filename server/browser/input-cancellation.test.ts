/** Pins cancellation of queued operator input while a CDP command is already in flight. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { CdpConnection } from "./cdp.ts";
import { resolveBrowserExecutable } from "./executable.ts";
import { ManagedBrowser } from "./manager.ts";
import type { BrowserViewState } from "../api/browser.ts";

const detected = await resolveBrowserExecutable("");
test("disconnect cancels only its undispatched input, not a written command", { skip: !detected.executable, timeout: 30_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-input-cancel-"));
  const browser = new ManagedBrowser({ profileDir: join(dir, "profile"), readSettings: async () => ({ enabled: true, headless: true, executablePath: "", mirrorState: false, allowedOrigins: [] }) });
  t.onTestFinished(async () => { vi.restoreAllMocks(); await browser.stop(); await rm(dir, { recursive: true, force: true }); });
  const call = (params: Record<string, unknown>) => browser.tool("owner", params, { cwd: dir });
  await call({ action: "open", url: "about:blank" });
  const states: BrowserViewState[] = [];
  let ready!: () => void, started!: () => void, finish!: (value: Record<string, unknown>) => void;
  const readyPromise = new Promise<void>((resolve) => { ready = resolve; });
  const startedPromise = new Promise<void>((resolve) => { started = resolve; });
  const viewer = browser.watch("owner", { state: (state) => { states.push(state); if (state.handoff) ready(); }, frame: () => {}, action: () => {} });
  const other = browser.watch("owner", { state: (state) => { states.push(state); }, frame: () => {}, action: () => {} });
  t.onTestFinished(() => { viewer.close(); other.close(); });
  const send = CdpConnection.prototype.send;
  let wheels = 0;
  vi.spyOn(CdpConnection.prototype, "send").mockImplementation(function (this: CdpConnection, method, params, sessionId, timeout, options) {
    if (method === "Input.dispatchMouseEvent" && params?.["type"] === "mouseWheel") {
      wheels++;
      if (wheels === 1) { started(); return new Promise((resolve) => { finish = resolve; }); }
    }
    return send.call(this, method, params, sessionId, timeout, options);
  });
  const waiting = call({ action: "handoff", message: "Test", timeoutMs: 30_000 });
  await readyPromise;
  const lease = states.find((state) => state.handoff)?.handoff;
  assert.ok(lease);
  const wheel = { action: "wheel", tabId: "t1", since: lease.since, by: lease.by, x: 10, y: 10, deltaX: 0, deltaY: 10 } as const;
  viewer.operator(wheel);
  await startedPromise;
  viewer.operator(wheel);
  other.operator(wheel);
  viewer.close();
  other.operator({ action: "continue", tabId: "t1", since: lease.since, by: lease.by });
  finish({});
  const result = await waiting;
  assert.equal(wheels, 2);
  assert.equal(result.details["cancelled"], 1);
  assert.equal(result.details["dropped"], 0);
  assert.equal(result.details["uncertain"], false);
});
