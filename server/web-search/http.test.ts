import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { test, type TestContext } from "vitest";
import { createLimiter, createPacer, HttpFailure, httpRequest, type HttpOptions } from "./http.ts";
import { HUI_USER_AGENT } from "./types.ts";

/** One recorded request, so a test can read what HUI actually sent. */
type Seen = { url: string; headers: IncomingMessage["headers"] };

/** The file's one bounded window, for the single assertion that something never happens: the abort answers the pin
 * instead of the lookup that never settles. Every other test here awaits the state the code produces. */
const quietWindow = (ms: number) => new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), ms));

/**
 * A server on loopback with a port the system picks, closed with the test: no test in this file reaches the network.
 * Every request it receives is recorded before the handler answers.
 */
async function serve(t: TestContext, handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<{ origin: string; port: number; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer(((request, response) => {
    seen.push({ url: request.url ?? "", headers: request.headers });
    handler(request, response);
  }) satisfies RequestListener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object", "the server has a port");
  t.onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { origin: `http://127.0.0.1:${address.port}`, port: address.port, seen };
}

/** A resolution point a test releases when it wants an event to have happened, never a sleep. */
function latch(): { wait: Promise<void>; hit: () => void } {
  const releases: (() => void)[] = [];
  const wait = new Promise<void>((resolve) => releases.push(resolve));
  return { wait, hit: () => releases[0]?.() };
}

/** The next turn of the event loop: what a test awaits instead of guessing with a timer. */
async function turn(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

test("a 200 is read whole, with HUI's own headers and status and headers carried through", async (t) => {
  const body = "{\"ok\":true}";
  const { origin, seen } = await serve(t, (request, response) => {
    if (request.url === "/missing") {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("no such page");
      return;
    }
    response.writeHead(200, { "content-type": "application/json", "content-length": String(body.length), "x-trailer": "one" });
    response.end(body);
  });
  const response = await httpRequest({ url: `${origin}/page`, method: "GET", headers: { "accept-language": "es-ES", cookie: "sid=1" } }, { timeoutMs: 5_000, maxBytes: 1_024 });
  assert.equal(response.status, 200);
  assert.equal(response.url, `${origin}/page`, "the answer names the address that served it");
  assert.equal(response.body, body);
  assert.equal(response.bytes, Buffer.byteLength(body));
  assert.equal(response.announcedBytes, Buffer.byteLength(body));
  assert.equal(response.truncated, false);
  assert.equal(response.headers["content-type"], "application/json");
  assert.equal(response.headers["x-trailer"], "one");

  const sent = seen[0]!;
  assert.equal(sent.headers["user-agent"], HUI_USER_AGENT);
  assert.match(String(sent.headers["accept"]), /^text\/html,application\/xhtml\+xml/u);
  assert.match(String(sent.headers["accept-encoding"]), /gzip/u);
  assert.equal(sent.headers["accept-language"], "es-ES", "the caller's language is the one HUI asks in");
  assert.equal(sent.headers["cookie"], undefined, "no page ever answers as the person reading the conversation");

  // An adapter that needs a format says so; one that does not say anything is asked for a page.
  await httpRequest({ url: `${origin}/api`, method: "GET", headers: { accept: "application/json" } }, { timeoutMs: 5_000, maxBytes: 1_024 });
  assert.equal(seen[1]?.headers["accept"], "application/json");
  assert.equal(seen[1]?.headers["user-agent"], HUI_USER_AGENT, "the agent is HUI's on every request");

  // A status that is not a failure is still an answer: what it means is the caller's to decide.
  const missing = await httpRequest({ url: `${origin}/missing`, method: "GET" }, { timeoutMs: 5_000, maxBytes: 1_024 });
  assert.equal(missing.status, 404);
  assert.equal(missing.body, "no such page");
});

test("a body longer than the cap is cut there, and says it was", async (t) => {
  const { origin } = await serve(t, (_request, response) => {
    response.writeHead(200, { "content-type": "text/plain", "content-length": "4000" });
    response.end("x".repeat(4_000));
  });
  const response = await httpRequest({ url: `${origin}/long`, method: "GET" }, { timeoutMs: 5_000, maxBytes: 100 });
  assert.equal(response.truncated, true);
  assert.equal(response.bytes, 100);
  assert.equal(response.body.length, 100);
  assert.equal(response.announcedBytes, 4_000, "the server said how much it would send");
});

test("a body that fills the cap exactly and then goes on is still a cut one", async (t) => {
  const { origin } = await serve(t, (_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.write("x".repeat(100));
    // A second write in a later turn of the loop, so the reader sees two pieces and not one 200-byte body.
    setImmediate(() => response.end("y".repeat(100)));
  });
  const response = await httpRequest({ url: `${origin}/two-pieces`, method: "GET" }, { timeoutMs: 5_000, maxBytes: 100 });
  assert.equal(response.bytes, 100);
  assert.equal(response.body, "x".repeat(100));
  assert.equal(response.truncated, true, "the page is longer than what was kept, so the caller knows it is a cut one");
});

test("a compressed body that spends the whole cap on the wire is too large rather than read on", async (t) => {
  // Random bytes cannot be compressed, so the archive is a little larger than the page it carries: the wire cap runs
  // out before the page does. A body that spends its allowance before it says anything must not be read forever.
  const page = randomBytes(4_000);
  const zipped = gzipSync(page);
  const maxBytes = page.length + 5;
  assert.ok(zipped.length > maxBytes, "the archive is bigger than the cap and the page is not");
  const { origin } = await serve(t, (_request, response) => {
    response.writeHead(200, { "content-type": "application/octet-stream", "content-encoding": "gzip", "content-length": String(zipped.length) });
    response.end(zipped);
  });
  await assert.rejects(
    httpRequest({ url: `${origin}/bomb`, method: "GET" }, { timeoutMs: 5_000, maxBytes }),
    (error: unknown) => error instanceof HttpFailure && error.kind === "too-large" && error.message.includes("127.0.0.1"),
  );
});

test("a compressed body is decoded rather than failed, and its cap is the decoded one", async (t) => {
  const page = "a compressed page, ".repeat(500);
  const zipped = gzipSync(Buffer.from(page, "utf8"));
  const { origin } = await serve(t, (_request, response) => {
    response.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip", "content-length": String(zipped.length) });
    response.end(zipped);
  });
  const response = await httpRequest({ url: `${origin}/gz`, method: "GET" }, { timeoutMs: 5_000, maxBytes: 64 * 1_024 });
  assert.equal(response.body, page);
  assert.equal(response.bytes, Buffer.byteLength(page), "the bytes kept are the page's, not the archive's");
  assert.equal(response.announcedBytes, zipped.length);
  assert.equal(response.truncated, false);
});

test("a redirect is followed by hand, and one past the limit is refused naming the host", async (t) => {
  const { origin, seen } = await serve(t, (request, response) => {
    const path = request.url ?? "";
    if (path === "/a") {
      response.writeHead(302, { location: "/b" });
      response.end();
      return;
    }
    if (path.startsWith("/r")) {
      response.writeHead(302, { location: `/r${Number(path.slice(2)) + 1}` });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("second page");
  });
  const followed = await httpRequest({ url: `${origin}/a`, method: "GET" }, { timeoutMs: 5_000, maxBytes: 1_024, maxRedirects: 1 });
  assert.equal(followed.status, 200);
  assert.equal(followed.url, `${origin}/b`, "the last hop's address, not the one that was asked for");
  assert.equal(followed.body, "second page");
  assert.deepEqual(seen.map((entry) => entry.url), ["/a", "/b"]);

  seen.length = 0;
  await assert.rejects(
    httpRequest({ url: `${origin}/r0`, method: "GET" }, { timeoutMs: 5_000, maxBytes: 1_024, maxRedirects: 3 }),
    (error: unknown) => error instanceof HttpFailure && error.kind === "network" && /redirected more than 3 times/u.test(error.message),
  );
  // Three hops are followed and the fourth is refused before it is asked.
  assert.deepEqual(seen.map((entry) => entry.url), ["/r0", "/r1", "/r2", "/r3"]);
});

test("a page the agent named is pinned to the address that passed, and a redirect off it is refused", async (t) => {
  const redirected = latch();
  let location = "";
  const { port, seen } = await serve(t, (request, response) => {
    if (request.url === "/private") {
      redirected.hit();
      response.writeHead(200);
      response.end("this should never be read");
      return;
    }
    response.writeHead(302, { location });
    response.end();
  });
  location = `http://127.0.0.1:${port}/private`;
  const asked: string[] = [];
  const vetted: NonNullable<HttpOptions["vetted"]> = {
    lookup: async (host) => {
      asked.push(host);
      // The guard's refusal, in the guard's words: `ssrf.ts` decides, this only asks it.
      if (host !== "pinned.test") throw new Error(`HUI will not fetch ${host}: it is this machine's loopback address.`);
      return { address: "127.0.0.1", family: 4 };
    },
  };
  await assert.rejects(
    httpRequest({ url: `http://pinned.test:${port}/a`, method: "GET" }, { timeoutMs: 5_000, maxBytes: 1_024, maxRedirects: 1, vetted }),
    (error: unknown) => error instanceof HttpFailure && error.kind === "network" && error.message.includes("127.0.0.1"),
  );
  // `pinned.test` does not resolve anywhere: reaching the server at all proves the checked address is the one used.
  assert.deepEqual(asked, ["pinned.test", "127.0.0.1"]);
  assert.deepEqual(seen.map((entry) => `${entry.headers["host"]}${entry.url}`), [`pinned.test:${port}/a`]);
  assert.equal((await Promise.race([redirected.wait.then(() => "reached"), turn().then(() => "not reached")])), "not reached");

  // The same pin, answered by the server: the page comes back, so the socket really went to the checked address.
  const read = await httpRequest(
    { url: `http://pinned.test:${port}/private`, method: "GET" },
    { timeoutMs: 5_000, maxBytes: 1_024, vetted: { lookup: async () => ({ address: "127.0.0.1", family: 4 }) } },
  );
  assert.equal(read.body, "this should never be read");
});

test("a request that never answers is a timeout, and a signal abort carries the caller's own reason", async (t) => {
  const arrival = latch();
  const { origin } = await serve(t, () => {
    // The server holds the response open: nothing is ever written.
    arrival.hit();
  });
  await assert.rejects(
    httpRequest({ url: `${origin}/slow`, method: "GET" }, { timeoutMs: 40, maxBytes: 1_024 }),
    (error: unknown) => error instanceof HttpFailure && error.kind === "timeout" && /slow|127\.0\.0\.1/u.test(error.message),
  );

  const controller = new AbortController();
  const reason = new Error("the operator stopped this");
  const pending = httpRequest({ url: `${origin}/stopped`, method: "GET" }, { timeoutMs: 30_000, maxBytes: 1_024, signal: controller.signal })
    .catch((error: unknown) => error);
  await arrival.wait;
  controller.abort(reason);
  assert.equal(await pending, reason, "an abort rejects with its reason, never with an HttpFailure");
});

test("a host HUI cannot reach is a network failure naming the host", async (t) => {
  // A port nothing listens on: bound once, then closed, so the connection is refused rather than waited on.
  const server = createServer(() => undefined);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  const port = address.port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  t.onTestFinished(() => undefined);
  await assert.rejects(
    httpRequest({ url: `http://127.0.0.1:${port}/`, method: "GET" }, { timeoutMs: 5_000, maxBytes: 1_024 }),
    (error: unknown) => error instanceof HttpFailure && error.kind === "network" && error.message.includes(`127.0.0.1:${port}`),
  );
});

test("a lookup that outlasts the request's own deadline is the timeout, and no hop is sent", async (t) => {
  const { origin, seen } = await serve(t, (_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("never read");
  });
  // A resolver that never answers: the request's deadline is the only thing that can end it.
  const hung = async (): Promise<{ address: string; family: 4 | 6 }> => await new Promise<never>(() => {});

  await assert.rejects(
    httpRequest({ url: `${origin}/slow-lookup`, method: "GET" }, { timeoutMs: 40, maxBytes: 1_024, vetted: { lookup: hung } }),
    (error: unknown) => error instanceof HttpFailure && error.kind === "timeout" && /stopped waiting|slow-lookup|127\.0\.0\.1/u.test(error.message),
  );
  // The lookup was the only thing the request was waiting on, so no socket was ever opened for it.
  assert.deepEqual(seen, []);
});

test("a request already aborted, or aborted while its hop is resolved, is never sent", async (t) => {
  const { origin, seen } = await serve(t, (_request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("never read");
  });
  const reason = new Error("the operator stopped this");

  const stopped = new AbortController();
  stopped.abort(reason);
  assert.equal(
    await httpRequest({ url: `${origin}/already`, method: "GET" }, { timeoutMs: 30_000, maxBytes: 1_024, signal: stopped.signal }).catch((error: unknown) => error),
    reason,
    "an aborted request answers with its own reason",
  );

  // The guard's check aborts the caller while the hop is being resolved: the hop still has to be dropped.
  const later = new AbortController();
  const vetted: NonNullable<HttpOptions["vetted"]> = {
    lookup: async () => {
      later.abort(reason);
      return { address: "127.0.0.1", family: 4 };
    },
  };
  assert.equal(
    await httpRequest({ url: `${origin}/meanwhile`, method: "GET" }, { timeoutMs: 30_000, maxBytes: 1_024, vetted, signal: later.signal }).catch((error: unknown) => error),
    reason,
  );
  assert.deepEqual(seen, [], "no request reached the server for either of them");

  // A lookup that aborts the signal synchronously and then never settles: the abort is attached before the lookup is
  // invoked, so it is the answer rather than a hop waiting forever on a promise that will not settle.
  const stuck = new AbortController();
  const stuckVetted: NonNullable<HttpOptions["vetted"]> = {
    lookup: async () => {
      stuck.abort(reason);
      return await new Promise<never>(() => {});
    },
  };
  const settled = await Promise.race([
    httpRequest({ url: `${origin}/stuck`, method: "GET" }, { timeoutMs: 30_000, maxBytes: 1_024, vetted: stuckVetted, signal: stuck.signal }).catch((error: unknown) => error),
    quietWindow(1_000),
  ]);
  assert.equal(settled, reason, "the abort answers the pin instead of waiting for a lookup that never settles");
  assert.deepEqual(seen, [], "no request reached the server for it either");
});

test("the pacer keeps one engine's calls in order and never makes another engine wait", async () => {
  const pacer = createPacer();
  const order: string[] = [];
  const first = pacer.pace("a", 10, 0).then(() => order.push("first"));
  const second = pacer.pace("a", 10, 0).then(() => order.push("second"));
  await first;
  assert.deepEqual(order, ["first"], "the second call is still waiting out the gap");
  await second;
  assert.deepEqual(order, ["first", "second"], "two calls to one engine never swap");

  const other = pacer.pace("b", 5_000, 0).then(() => order.push("other engine"));
  await turn();
  assert.deepEqual(order, ["first", "second", "other engine"], "another engine does not wait behind this one");
  await other;
});

test("a gap that has already passed waits for nothing", async () => {
  const pacer = createPacer();
  await pacer.pace("a", 1_000, 0);
  let released = false;
  const passed = pacer.pace("a", 1_000, 5_000).then(() => {
    released = true;
  });
  await turn();
  assert.equal(released, true);
  await passed;
});

test("the limiter runs its width, queues the rest in order and frees a slot when a task fails", async () => {
  const limit = createLimiter(2);
  const started: number[] = [];
  const gates: (() => void)[] = [];
  let running = 0;
  let peak = 0;
  const tasks = [0, 1, 2, 3, 4].map((index) => limit(async () => {
    started.push(index);
    running++;
    peak = Math.max(peak, running);
    await new Promise<void>((resolve) => gates.push(resolve));
    running--;
    return index;
  }));
  assert.deepEqual(started, [0, 1], "only the first two run at once");
  const release = async (): Promise<void> => {
    gates.shift()?.();
    await turn();
  };
  await release();
  assert.deepEqual(started, [0, 1, 2]);
  await release();
  assert.deepEqual(started, [0, 1, 2, 3]);
  await release();
  await release();
  await release();
  assert.deepEqual(await Promise.all(tasks), [0, 1, 2, 3, 4]);
  assert.equal(peak, 2);

  const single = createLimiter(1);
  const failed = single(async () => {
    throw new Error("the engine exploded");
  });
  const after = single(async () => "answered");
  await assert.rejects(failed, /engine exploded/u);
  assert.equal(await after, "answered", "a failed task does not hold its slot");
});
