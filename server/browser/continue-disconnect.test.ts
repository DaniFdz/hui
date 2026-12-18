/** Pins cancellation of a disconnected viewer's queued Continue. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import type { BrowserViewState } from "../api/browser.ts";
import { CdpConnection } from "./cdp.ts";
import { resolveBrowserExecutable } from "./executable.ts";
import { ManagedBrowser } from "./manager.ts";

const detected = await resolveBrowserExecutable("");

test("disconnect cancels queued Continue and its deadline without cancelling a replacement", { skip: !detected.executable, timeout: 30_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-continue-disconnect-"));
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  const browser = new ManagedBrowser({
    profileDir: join(dir, "profile"),
    readSettings: async () => ({ enabled: true, headless: true, executablePath: "", mirrorState: false, allowedOrigins: [] }),
    drainClock: {
      set: (callback) => { const id = ++nextTimer; timers.set(id, callback); return id as unknown as ReturnType<typeof setTimeout>; },
      clear: (timer) => { timers.delete(timer as unknown as number); },
    },
  });
  t.onTestFinished(async () => { vi.restoreAllMocks(); await browser.stop(); await rm(dir, { recursive: true, force: true }); });
  const call = (params: Record<string, unknown>) => browser.tool("owner", params, { cwd: dir });
  await call({ action: "open", url: "about:blank" });
  const states: BrowserViewState[] = [];
  let ready!: () => void;
  const readyPromise = new Promise<void>((resolve) => { ready = resolve; });
  const viewer = browser.watch("owner", { state: (state) => { states.push(state); if (state.handoff) ready(); }, action: () => {}, frame: () => {} });
  t.onTestFinished(() => viewer.close());
  let entered!: () => void, release!: (value: Record<string, unknown>) => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const send = CdpConnection.prototype.send;
  vi.spyOn(CdpConnection.prototype, "send").mockImplementation(function (this: CdpConnection, method, params, sessionId, timeout, options) {
    if (method === "Input.dispatchMouseEvent" && params?.["type"] === "mouseMoved") {
      entered();
      return new Promise((resolve) => { release = resolve; });
    }
    return send.call(this, method, params, sessionId, timeout, options);
  });
  const waiting = call({ action: "handoff", message: "Test", timeoutMs: 30_000 });
  await readyPromise;
  const lease = states.at(-1)?.handoff;
  assert.ok(lease);
  const identity = { tabId: "t1", since: lease.since, by: lease.by } as const;
  viewer.operator({ action: "pointer", ...identity, kind: "move", x: 10, y: 10, button: "left" });
  await started;
  viewer.operator({ action: "continue", ...identity });
  const oldTimer = nextTimer;
  const expiredCallback = timers.get(oldTimer);
  assert.ok(expiredCallback);
  viewer.close();
  assert.equal(timers.has(oldTimer), false);
  expiredCallback();
  assert.ok(states.at(-1)?.handoff, "a disconnected viewer cannot retire the lease");
  const replacement = browser.watch("owner", { state: (state) => states.push(state), action: () => {}, frame: () => {} });
  t.onTestFinished(() => replacement.close());
  let reason: string | undefined = "not answered";
  replacement.operator({ action: "continue", ...identity }, undefined, (value) => { reason = value; });
  assert.equal(reason, undefined, "another viewer can immediately continue");
  const replacementTimer = nextTimer;
  expiredCallback();
  assert.ok(states.at(-1)?.handoff, "the old deadline cannot settle the replacement request");
  assert.ok(timers.has(replacementTimer));
  release({});
  const result = await waiting;
  assert.equal(result.details["outcome"], "continued");
  assert.equal(timers.has(replacementTimer), false);
});
