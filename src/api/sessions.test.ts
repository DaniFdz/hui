import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Duplex } from "node:stream";
import { test, vi } from "vitest";
import { WebSocketServer } from "ws";

import { reconnectDelay } from "../lib/event-stream.ts";
import { RESPONSE_TIMEOUT_MS } from "./request.ts";
import {
  STATUS_STREAM_STALL_MS,
  createSessionGroup,
  openSession,
  recomputeSessionProgress,
  subscribeSessionStatuses,
  subscribeSession,
  type RuntimeEvent,
  type SessionStatusUpdate,
} from "./sessions.ts";

test("an open the gateway never answers is abandoned after the window it is given", async (t) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  t.onTestFinished(() => { vi.useRealTimers(); });
  const nativeFetch = globalThis.fetch;
  t.onTestFinished(() => { vi.stubGlobal("fetch", nativeFetch); });
  vi.stubGlobal("fetch", (_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
  }));

  for (const window of [5_000, 10_000, 20_000]) {
    const opening = openSession("s1", undefined, window);
    let settled = false;
    const failed = assert.rejects(opening, new RegExp(`HUI did not answer within ${window / 1_000} s`, "u"));
    void opening.then(() => { settled = true; }, () => { settled = true; });
    await vi.advanceTimersByTimeAsync(window - 1);
    assert.equal(settled, false, `a ${window / 1_000} s window is still open just before it ends`);
    await vi.advanceTimersByTimeAsync(1);
    await failed;
  }
});

test("progress recompute posts to the encoded session route and surfaces a refusal", async (t) => {
  const nativeFetch = globalThis.fetch;
  t.onTestFinished(() => { vi.stubGlobal("fetch", nativeFetch); });
  let status = 200;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), "/__hui/sessions/a%2Fb/progress");
    assert.equal(init?.method, "POST");
    assert.equal(new Headers(init?.headers).get("x-hui"), "1");
    assert.equal(init?.body, "{}");
    return new Response(JSON.stringify(status === 200 ? { ok: true } : { error: "A refresh is already running." }), {
      status,
      headers: { "content-type": "application/json" },
    });
  });
  await recomputeSessionProgress("a/b");
  status = 409;
  await assert.rejects(recomputeSessionProgress("a/b"), /A refresh is already running\./u);
});

test("progress recompute allows queue time beyond the ordinary HTTP deadline", async (t) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const nativeFetch = globalThis.fetch;
  t.onTestFinished(() => { vi.useRealTimers(); vi.stubGlobal("fetch", nativeFetch); });
  let deliver!: (response: Response) => void;
  let requestSignal: AbortSignal | null | undefined;
  vi.stubGlobal("fetch", (_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    deliver = resolve;
    requestSignal = init?.signal;
    requestSignal?.addEventListener("abort", () => reject(requestSignal?.reason), { once: true });
  }));
  const refresh = recomputeSessionProgress("queued");
  await vi.advanceTimersByTimeAsync(RESPONSE_TIMEOUT_MS + 1);
  assert.ok(requestSignal);
  assert.equal(requestSignal.aborted, false, "queueing must not consume the model's response budget");
  deliver(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  await refresh;
});

test("the browser runtime contract includes settled", () => {
  const event: RuntimeEvent = { type: "settled" };
  assert.deepEqual(event, { type: "settled" });
});

// `random() = 0` is the low edge of the equal-jitter band, so these read as the
// un-jittered curve.
test("reconnect backoff doubles, then holds at the cap", () => {
  assert.equal(reconnectDelay(1, () => 0), 250);
  assert.equal(reconnectDelay(2, () => 0), 500);
  assert.equal(reconnectDelay(3, () => 0), 1000);
  assert.equal(reconnectDelay(4, () => 0), 2000);
  assert.equal(reconnectDelay(5, () => 0), 2000);
  assert.equal(reconnectDelay(50, () => 0), 2000);
});

test("jitter stays inside the band and under the cap", () => {
  assert.equal(reconnectDelay(1, () => 1), 500);
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    const delay = reconnectDelay(attempt, () => 0.5);
    assert.ok(delay > 0 && delay <= 4000, `attempt ${attempt} produced ${delay}`);
  }
});

test("the browser demultiplexes lifecycle snapshot and status frames, however the body is split into reads", async () => {
  const body = new TextEncoder().encode([
    "event: snapshot",
    'data: {"statuses":[{"id":"a","status":"running"}]}',
    "",
    "event: status",
    'data: {"id":"a","status":"idle"}',
    "",
    "event: sessions",
    'data: {"revision":2,"upserts":[]}',
    "",
    "",
  ].join("\r\n"));
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(input), "/__hui/sessions/events");
    assert.deepEqual(init?.headers, { "x-hui": "1", accept: "text/event-stream" });
    const reads = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of body) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    });
    return new Response(reads, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }) as typeof fetch;
  const snapshots: Array<readonly SessionStatusUpdate[]> = [];
  const updates: SessionStatusUpdate[] = [];
  const lists: unknown[] = [];
  let finish!: () => void;
  const received = new Promise<void>((resolve) => { finish = resolve; });

  const stop = subscribeSessionStatuses({
    onSnapshot: (statuses) => snapshots.push(statuses),
    onStatus: (update) => updates.push(update),
    onSessions: (list) => {
      lists.push(list);
      finish();
    },
  }, fetcher);
  await received;
  stop();

  assert.deepEqual(snapshots, [[{ id: "a", status: "running" }]]);
  assert.deepEqual(updates, [{ id: "a", status: "idle" }]);
  assert.deepEqual(lists, [{ revision: 2, upserts: [] }]);
});

test("a status stream whose response headers never arrive retries instead of holding the list loading", async (t) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  t.onTestFinished(() => { vi.useRealTimers(); });
  let connections = 0;
  const fetcher = ((_input: RequestInfo | URL, init?: RequestInit) => {
    connections += 1;
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });
  }) as typeof fetch;
  const stop = subscribeSessionStatuses({ onSnapshot: () => {}, onStatus: () => {} }, fetcher);
  t.onTestFinished(stop);

  await vi.advanceTimersByTimeAsync(RESPONSE_TIMEOUT_MS);
  assert.equal(connections, 1, "the first answer is still pending");
  await vi.advanceTimersByTimeAsync(2_000);
  assert.equal(connections, 2, "the unanswered connection is replaced by a retry");
});

test("a status stream that ends on a refusal says so", async () => {
  let stopped = 0;
  const stop = subscribeSessionStatuses({
    onSnapshot: () => {}, onStatus: () => {}, onStop: () => { stopped += 1; },
  }, async () => new Response("{}", { status: 403 }));
  for (let index = 0; index < 10 && !stopped; index += 1) await new Promise(setImmediate);
  assert.equal(stopped, 1, "the shell can subscribe again after a refusal");
  stop();
});

test("the status stream reports live once it delivers, and lost when a connection ends without it", async (t) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  t.onTestFinished(() => { vi.useRealTimers(); });
  const states: ("live" | "lost")[] = [];
  let connections = 0;
  const fetcher = (async () => {
    connections += 1;
    if (connections > 1) throw new TypeError("Failed to fetch");
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: snapshot\ndata: {"statuses":[]}\n\n'));
        controller.close();
      },
    }), { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  const stop = subscribeSessionStatuses({
    onSnapshot: () => {},
    onStatus: () => {},
    onConnection: (state) => states.push(state),
  }, fetcher);
  t.onTestFinished(stop);
  const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise(setImmediate); };

  await settle();
  assert.deepEqual(states, ["live", "lost"], "a stream that delivered its handshake and ended was lost after being live");
  await vi.advanceTimersByTimeAsync(reconnectDelay(1, () => 1));
  await settle();
  assert.deepEqual(states, ["live", "lost", "lost"], "a connection that never becomes live is an outage, not silence");
});

test("a refused status stream reports the gateway as live, and this client's own stop is not a loss", async () => {
  const refusedStates: string[] = [];
  const refused = subscribeSessionStatuses({
    onSnapshot: () => {},
    onStatus: () => {},
    onConnection: (state: "live" | "lost") => refusedStates.push(state),
  }, async () => new Response("{}", { status: 403 }));
  for (let index = 0; index < 10 && !refusedStates.length; index += 1) await new Promise(setImmediate);
  refused();
  assert.deepEqual(refusedStates, ["live"], "a gateway that answers with a refusal is reachable, not offline");

  const stoppedStates: string[] = [];
  const stop = subscribeSessionStatuses({
    onSnapshot: () => {},
    onStatus: () => {},
    onConnection: (state: "live" | "lost") => stoppedStates.push(state),
  }, (async (_input: RequestInfo | URL, init?: RequestInit) => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      init?.signal?.addEventListener("abort", () => controller.close(), { once: true });
    },
  }), { status: 200, headers: { "content-type": "text/event-stream" } })) as typeof fetch);
  for (let index = 0; index < 10; index += 1) await new Promise(setImmediate);
  stop();
  for (let index = 0; index < 10; index += 1) await new Promise(setImmediate);
  assert.deepEqual(stoppedStates, [], "the caller stopping the stream is not the gateway going away");
});

test("a status stream that goes silent reconnects to resync", async (t) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  t.onTestFinished(() => { vi.useRealTimers(); });
  let connections = 0;
  const fetcher = (async () => {
    connections += 1;
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('event: snapshot\ndata: {"statuses":[]}\n\n'));
      },
    }), { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  const stop = subscribeSessionStatuses({ onSnapshot: () => {}, onStatus: () => {} }, fetcher);
  t.onTestFinished(stop);
  const settle = async () => { for (let i = 0; i < 10; i += 1) await new Promise(setImmediate); };

  await settle();
  vi.advanceTimersByTime(STATUS_STREAM_STALL_MS - 1);
  await settle();
  assert.equal(connections, 1);
  vi.advanceTimersByTime(1);
  await settle();
  vi.advanceTimersByTime(reconnectDelay(1, () => 1));
  await settle();
  assert.equal(connections, 2);
});

for (const blocked of ["ticket", "handshake", "first snapshot"]) {
  test(blocked === "first snapshot" ? "an established session stream allows a slow first snapshot"
    : `a stalled session-stream ${blocked} is retried without dropping a healthy idle stream`, async (t) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let entered!: () => void;
    const firstAttempt = new Promise<void>((resolve) => { entered = resolve; });
    let delivered!: () => void;
    const ready = new Promise<void>((resolve) => { delivered = resolve; });
    let established!: () => void;
    const opened = new Promise<void>((resolve) => { established = resolve; });
    let receivedHeartbeat!: () => void;
    const heartbeat = new Promise<void>((resolve) => { receivedHeartbeat = resolve; });
    const nativeWebSocket = globalThis.WebSocket;
    vi.stubGlobal("WebSocket", class extends nativeWebSocket {
      constructor(...args: ConstructorParameters<typeof nativeWebSocket>) {
        super(...args);
        this.addEventListener("open", () => established(), { once: true });
        this.addEventListener("message", (event) => { if (String(event.data).includes('"heartbeat"')) receivedHeartbeat(); });
      }
    });
    let tickets = 0, streams = 0;
    let stalledUpgrade: Duplex | undefined;
    let releaseSnapshot = () => {};
    const frame = JSON.stringify({ event: "snapshot", data: { transcript: [], status: "idle", queue: { steering: [], followUp: [] }, questions: [], subagents: [] } });
    const server = createServer((_request, response) => {
      tickets += 1;
      if (blocked === "ticket" && tickets === 1) { entered(); return; }
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ url: "/session-stream" }));
    });
    const sockets = new WebSocketServer({ noServer: true });
    server.on("upgrade", (request, socket, head) => {
      streams += 1;
      if (blocked === "handshake" && streams === 1) { stalledUpgrade = socket; entered(); return; }
      sockets.handleUpgrade(request, socket, head, (stream) => {
        if (blocked === "first snapshot" && streams === 1) {
          releaseSnapshot = () => stream.send(frame);
          entered();
          return;
        }
        stream.send(frame);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    let stop = () => {};
    t.onTestFinished(async () => {
      stop();
      stalledUpgrade?.destroy();
      for (const socket of sockets.clients) socket.terminate();
      server.closeAllConnections();
      await Promise.all([
        new Promise<void>((resolve) => server.close(() => resolve())),
        new Promise<void>((resolve) => sockets.close(() => resolve())),
      ]);
      vi.useRealTimers();
    });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`;
    const nativeFetch = globalThis.fetch;
    vi.stubGlobal("location", new URL(origin));
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => nativeFetch(input instanceof Request ? input : new URL(input, origin), init));
    const states: string[] = [];
    stop = subscribeSession("a", {
      onSnapshot: () => delivered(), onTranscript: () => {}, onEvent: () => {}, onStatus: () => {},
      onModel: () => {}, onThinking: () => {}, onConnection: (state) => states.push(state),
    });
    await firstAttempt;
    if (blocked === "first snapshot") {
      await opened;
      await vi.advanceTimersByTimeAsync(40_000);
      assert.deepEqual(states, [], "the handshake deadline must not become a snapshot-download deadline");
      releaseSnapshot();
    } else {
      await vi.advanceTimersByTimeAsync(20_000);
      assert.ok(states.includes("reconnecting"), "a stalled attempt must enter the existing retry loop");
      await vi.advanceTimersByTimeAsync(reconnectDelay(1, () => 1));
    }
    await ready;
    const expected = blocked === "first snapshot" ? 1 : 2;
    assert.equal(tickets, expected);
    assert.equal(states.at(-1), "live");
    await vi.advanceTimersByTimeAsync(20_000);
    for (const socket of sockets.clients) socket.send(JSON.stringify({ event: "heartbeat", data: {} }));
    await heartbeat;
    await vi.advanceTimersByTimeAsync(20_000);
    assert.equal(tickets, expected, "a healthy idle stream keeps no establishment deadline");
  });
}

test("creating a group sends its name and every New session default in one request", async () => {
  const original = globalThis.fetch;
  const calls: { url: string; method: string; body: unknown; headers: Record<string, string> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), method: init.method ?? "GET", body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
    return new Response(JSON.stringify({
      revision: 4,
      groups: [{ label: "Remote", cwd: "/srv/checkout", workspaceMode: "worktree", baseRef: "release/1.0", worker: "w1", sessions: [] }],
    }), { status: 201, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const list = await createSessionGroup({ name: "Remote", cwd: "/srv/checkout", worker: "w1", workspaceMode: "worktree", baseRef: "release/1.0" });
    assert.equal(list.revision, 4);
    assert.deepEqual(list.groups.map((group) => [group.label, group.cwd, group.workspaceMode, group.baseRef, group.worker]),
      [["Remote", "/srv/checkout", "worktree", "release/1.0", "w1"]]);
    assert.deepEqual(calls.map(({ url, method, body }) => [url, method, body]), [["/__hui/session-groups", "POST", {
      name: "Remote", cwd: "/srv/checkout", worker: "w1", workspaceMode: "worktree", baseRef: "release/1.0",
    }]]);
    assert.equal(calls[0]?.headers["content-type"], "application/json");
    assert.equal(calls[0]?.headers["x-hui"], "1");
  } finally {
    globalThis.fetch = original;
  }
});

test("the browser reads every event stream through readEventStream", () => {
  const src = new URL("../", import.meta.url);
  const readers = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && file !== "api/sessions.ts")
    .filter((file) => /\.getReader\(|\.pipeTo\(|for await \(.+\.body\b/u.test(readFileSync(new URL(file, src), "utf8")));
  assert.deepEqual(readers, [], "Read an event stream with readEventStream from src/api/sessions.ts instead of its own reader");
});
