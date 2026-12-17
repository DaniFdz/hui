import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { PassThrough } from "node:stream";
import { CDP_MAX_LATE_INPUTS_PER_SESSION, CdpConnection, CdpError, CdpInputTimeoutError, type CdpEvent } from "./cdp.ts";
import { waitFor } from "../test-support/wait-for.ts";

/** A fake browser end of the pipe: reads commands and writes raw frames. */
function fixture() {
  const toBrowser = new PassThrough();
  const fromBrowser = new PassThrough();
  const connection = new CdpConnection(toBrowser, fromBrowser);
  const commands: Array<{ id: number; method: string; params: unknown; sessionId?: string }> = [];
  let buffered = "";
  toBrowser.on("data", (chunk: Buffer) => {
    buffered += chunk.toString("utf8");
    let end = buffered.indexOf("\0");
    while (end !== -1) {
      commands.push(JSON.parse(buffered.slice(0, end)));
      buffered = buffered.slice(end + 1);
      end = buffered.indexOf("\0");
    }
  });
  const next = async (): Promise<(typeof commands)[number]> => {
    await waitFor("the next command to the browser", () => commands.length > 0, { state: () => ({ buffered }) });
    return commands.shift()!;
  };
  return { connection, fromBrowser, next, frame: (value: unknown) => `${JSON.stringify(value)}\0` };
}

test("dispatch snapshots track opted-in mutations before timeout and settle on response", async () => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    const evaluate = f.connection.send("Runtime.evaluate", { expression: "document.body.focus()" }, "a", 10, { trackSettlement: true });
    const focus = f.connection.send("DOM.focus", {}, "a", 10, { trackSettlement: true }).catch((error: unknown) => error);
    const input = f.connection.send("Input.insertText", {}, "a", 10).catch((error: unknown) => error);
    const read = f.connection.send("Runtime.evaluate", { expression: "location.href" }, "a", 10).catch((error: unknown) => error);
    const snapshot = f.connection.lateInputs("a");
    assert.equal(snapshot.completions.length, 3);
    f.fromBrowser.write(f.frame({ id: 1, result: { value: 1 } }));
    assert.deepEqual(await evaluate, { value: 1 });
    assert.equal(await snapshot.completions[0], "ok");
    assert.equal(f.connection.lateInputs("a").completions.length, 2);
    vi.advanceTimersByTime(10);
    const [focusError, inputError, readError] = await Promise.all([focus, input, read]);
    assert.ok(focusError instanceof CdpInputTimeoutError);
    assert.ok(inputError instanceof CdpInputTimeoutError);
    assert.ok(readError instanceof CdpError && !(readError instanceof CdpInputTimeoutError));
    assert.equal(focusError.completion, snapshot.completions[1]);
    f.fromBrowser.write(f.frame({ id: 2, error: { message: "failed" } }) + f.frame({ id: 3, result: {} }));
    assert.equal(await snapshot.completions[1], "error");
    assert.equal(await snapshot.completions[2], "ok");
    assert.deepEqual(f.connection.lateInputs("a"), { completions: [], overflow: false });
  } finally {
    f.connection.close();
    vi.useRealTimers();
  }
});

test("snapshots identify mouse and key releases, not other input", async () => {
  const f = fixture();
  try {
    const move = f.connection.send("Input.dispatchMouseEvent", { type: "mouseMoved" }, "a");
    const mouse = f.connection.send("Input.dispatchMouseEvent", { type: "mouseReleased" }, "a");
    const key = f.connection.send("Input.dispatchKeyEvent", { type: "keyUp" }, "a");
    const snapshot = f.connection.lateInputs("a");
    assert.deepEqual(snapshot.releases, [snapshot.completions[1], snapshot.completions[2]]);
    f.fromBrowser.write(f.frame({ id: 1, result: {} }) + f.frame({ id: 2, result: {} }) + f.frame({ id: 3, result: {} }));
    await Promise.all([move, mouse, key]);
  } finally { f.connection.close(); }
});

test("a synchronous write failure retains a possibly delivered mutation until response or disposal", async () => {
  const writer = new PassThrough();
  const reader = new PassThrough();
  writer.write = (() => { throw new Error("write failed"); }) as typeof writer.write;
  const connection = new CdpConnection(writer, reader);
  try {
    await assert.rejects(connection.send("Runtime.evaluate", {}, "a", 10, { trackSettlement: true }), /write failed/u);
    const snapshot = connection.lateInputs("a");
    assert.equal(snapshot.completions.length, 1);
    reader.write(`${JSON.stringify({ id: 1, result: {} })}\0`);
    assert.equal(await snapshot.completions[0], "ok");
    await assert.rejects(connection.send("DOM.focus", {}, "a", 10, { trackSettlement: true }), /write failed/u);
    const second = connection.lateInputs("a").completions[0];
    connection.disposeSession("a");
    assert.equal(await second, "disposed");
  } finally {
    connection.close();
  }
});

test("timed-out input tracks late responses, unknown IDs and session disposal", async () => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    const timeout = async (session = "a") => {
      const promise = f.connection.send("Input.insertText", { text: "x" }, session, 10);
      const result = promise.catch((error: unknown) => error);
      vi.advanceTimersByTime(10);
      const error: unknown = await result;
      assert.ok(error instanceof CdpInputTimeoutError);
      return error;
    };
    const ok = await timeout();
    const error = await timeout();
    const disposed = await timeout("b");
    assert.ok(ok.completion && error.completion && disposed.completion);
    let resolutions = 0;
    void disposed.completion.then(() => { resolutions++; });
    f.fromBrowser.write(f.frame({ id: 999, result: {} }));
    assert.equal(f.connection.lateInputs("a").completions.length, 2);
    f.fromBrowser.write(f.frame({ id: 1, result: {} }) + f.frame({ id: 2, error: { message: "failed" } }));
    assert.equal(await ok.completion, "ok");
    assert.equal(await error.completion, "error");
    assert.equal(f.connection.lateInputs("a").completions.length, 0);
    f.fromBrowser.write(f.frame({ method: "Target.detachedFromTarget", params: { sessionId: "b" } }));
    assert.equal(await disposed.completion, "disposed");
    f.connection.disposeSession("b");
    f.fromBrowser.write(f.frame({ id: 3, result: {} }));
    await Promise.resolve();
    assert.equal(resolutions, 1);
    const pending = f.connection.send("Input.insertText", {}, "d", 10).catch((error: unknown) => error);
    f.connection.disposeSession("d");
    vi.advanceTimersByTime(10);
    const afterDisposal: unknown = await pending;
    assert.ok(afterDisposal instanceof CdpInputTimeoutError);
    assert.equal(await afterDisposal.completion, "disposed");
    assert.equal(f.connection.lateInputs("d").completions.length, 0);
    const closed = await timeout("c");
    f.connection.close();
    assert.equal(await closed.completion, "disposed");
  } finally {
    f.connection.close();
    vi.useRealTimers();
  }
});

test("late input cap signals sticky overflow without evicting tracked completions", async () => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    const results = Array.from({ length: CDP_MAX_LATE_INPUTS_PER_SESSION + 1 }, () =>
      f.connection.send("Input.dispatchKeyEvent", {}, "a", 10).catch((error: unknown) => error));
    assert.equal(f.connection.lateInputs("a").completions.length, CDP_MAX_LATE_INPUTS_PER_SESSION);
    assert.equal(f.connection.lateInputs("a").overflow, true);
    vi.advanceTimersByTime(10);
    const errors = await Promise.all(results);
    assert.ok(errors.every((error) => error instanceof CdpInputTimeoutError));
    const overflow = errors.at(-1) as CdpInputTimeoutError;
    assert.equal(overflow.overflow, true);
    assert.equal(overflow.completion, undefined);
    assert.equal(f.connection.lateInputs("a").completions.length, CDP_MAX_LATE_INPUTS_PER_SESSION);
    f.fromBrowser.write(f.frame({ id: 1, result: {} }));
    assert.equal(f.connection.lateInputs("a").overflow, true);
    f.connection.disposeSession("a");
    assert.deepEqual(f.connection.lateInputs("a"), { completions: [], overflow: false });
    assert.equal(await (errors[1] as CdpInputTimeoutError).completion, "disposed");
  } finally {
    f.connection.close();
    vi.useRealTimers();
  }
});

test("commands correlate responses, errors and session-scoped events", async () => {
  const f = fixture();
  const events: CdpEvent[] = [];
  f.connection.on((event) => events.push(event));
  const version = f.connection.send("Browser.getVersion");
  const command = await f.next();
  assert.deepEqual(command, { id: 1, method: "Browser.getVersion", params: {} });
  const scoped = f.connection.send("Runtime.evaluate", { expression: "1" }, "session-a");
  const second = await f.next();
  assert.equal(second.sessionId, "session-a");
  // One chunk carrying an event, an error and a result, out of order.
  f.fromBrowser.write(f.frame({ method: "Page.loadEventFired", params: { timestamp: 1 }, sessionId: "session-a" })
    + f.frame({ id: 2, error: { code: -32000, message: "Cannot find context" } })
    + f.frame({ id: 1, result: { product: "Chrome/1" } }));
  assert.deepEqual(await version, { product: "Chrome/1" });
  await assert.rejects(scoped, (error: unknown) => error instanceof CdpError && error.code === -32000 && /Cannot find context/u.test(error.message));
  assert.deepEqual(events, [{ method: "Page.loadEventFired", params: { timestamp: 1 }, sessionId: "session-a" }]);
  f.connection.close();
});

test("frames split across chunks and multibyte text reassemble exactly", async () => {
  const f = fixture();
  const pending = f.connection.send("Runtime.evaluate");
  await f.next();
  const bytes = Buffer.from(f.frame({ id: 1, result: { value: "héllo 😀" } }));
  for (let index = 0; index < bytes.length; index += 3) f.fromBrowser.write(bytes.subarray(index, index + 3));
  assert.deepEqual(await pending, { value: "héllo 😀" });
  f.connection.close();
});

test("malformed data, closing and timeouts reject every pending command", async () => {
  const f = fixture();
  const first = f.connection.send("A");
  const second = f.connection.send("B");
  let closedWith = "";
  f.connection.onClose((reason) => { closedWith = reason.message; });
  f.fromBrowser.write("{not json\0");
  await assert.rejects(first, /malformed/u);
  await assert.rejects(second, /malformed/u);
  assert.equal(f.connection.closed, true);
  assert.match(closedWith, /malformed/u);
  await assert.rejects(f.connection.send("C"), /malformed/u);
  let late = "";
  f.connection.onClose((reason) => { late = reason.message; });
  assert.match(late, /malformed/u, "a late observer learns the close reason immediately");

  const g = fixture();
  await assert.rejects(g.connection.send("Slow.method", {}, undefined, 20), /did not answer Slow\.method/u);
  const pending = g.connection.send("Never");
  g.fromBrowser.end();
  await assert.rejects(pending, /closed/u);
});
