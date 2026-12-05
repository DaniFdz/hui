/** Pins terminal handoff outcomes against a pending Continue drain deadline. */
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
for (const terminal of ["closed", "stopped"] as const) {
  test(`${terminal} takes precedence over a pending Continue deadline`, { skip: !detected.executable, timeout: 30_000 }, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "hui-terminal-continue-"));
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
    let ready!: () => void, started!: () => void, finish!: (value: Record<string, unknown>) => void;
    const readyPromise = new Promise<void>((resolve) => { ready = resolve; });
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const viewer = browser.watch("owner", { state: (state) => { states.push(state); if (state.handoff) ready(); }, frame: () => {}, action: () => {} });
    t.onTestFinished(() => viewer.close());
    const send = CdpConnection.prototype.send;
    vi.spyOn(CdpConnection.prototype, "send").mockImplementation(function (this: CdpConnection, method, params, sessionId, timeout, options) {
      if (method === "Input.dispatchMouseEvent" && params?.["type"] === "mouseWheel") { started(); return new Promise((resolve) => { finish = resolve; }); }
      return send.call(this, method, params, sessionId, timeout, options);
    });
    const waiting = call({ action: "handoff", message: "Type", timeoutMs: 10_000 });
    await readyPromise;
    const lease = states.at(-1)?.handoff;
    assert.ok(lease);
    const identity = { tabId: "t1", since: lease.since, by: lease.by } as const;
    viewer.operator({ action: "wheel", ...identity, x: 10, y: 10, deltaX: 0, deltaY: 10 });
    await startedPromise;
    viewer.operator({ action: "wheel", ...identity, x: 10, y: 10, deltaX: 0, deltaY: 10 });
    viewer.operator({ action: "continue", ...identity });
    const stopping = terminal === "stopped" ? browser.stop() : (browser.closeOwner("owner"), undefined);
    assert.ok(timers.has(6_000));
    timers.get(6_000)!();
    const result = await waiting;
    assert.equal(result.details["outcome"], terminal);
    assert.equal(result.details["cancelled"], 1);
    assert.equal(result.details["dropped"], 0);
    finish({});
    await stopping;
  });
}
