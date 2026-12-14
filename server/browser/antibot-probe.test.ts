/** The antibot probe's one CDP round trip: what it asks for, and the best-effort answers it accepts as "no challenge". */
import assert from "node:assert/strict";
import { test } from "vitest";
import { ANTIBOT_PROBE_SCRIPT, readAntibotChallenge } from "./antibot-probe.ts";
import type { CdpConnection } from "./cdp.ts";

const CLOUDFLARE_HTML = `<!doctype html><html><head><title>Just a moment...</title></head><body><h1>Just a moment...</h1><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>`;

type Call = { method: string; params: Record<string, unknown>; sessionId?: string; timeoutMs?: number };

/** A connection that records what the probe asked and answers with whatever the test hands it. */
function fakeConnection(reply: () => Promise<Record<string, unknown>>): { connection: Pick<CdpConnection, "send">; calls: Call[] } {
  const calls: Call[] = [];
  const connection = {
    async send<T extends Record<string, unknown>>(
      method: string,
      params: Record<string, unknown> = {},
      sessionId?: string,
      timeoutMs?: number,
    ): Promise<T> {
      calls.push({ method, params, ...(sessionId === undefined ? {} : { sessionId }), ...(timeoutMs === undefined ? {} : { timeoutMs }) });
      return await reply() as T;
    },
  };
  return { connection, calls };
}

const answered = (value: Record<string, unknown>): Record<string, unknown> => ({ result: { type: "object", value } });

test("a Cloudflare challenge page is reported with its status and markup", async () => {
  const { connection, calls } = fakeConnection(async () => answered({ url: "https://example.com/protected", status: 403, html: CLOUDFLARE_HTML }));
  const challenge = await readAntibotChallenge(connection, "session-a", "https://example.com/protected");
  assert.ok(challenge, "a challenge page is a challenge");
  assert.equal(challenge.kind, "cloudflare");
  assert.equal(typeof challenge.signal, "string");
  assert.ok(challenge.signal.length > 0);
  assert.equal(calls.length, 1);
});

test("a page the probe cannot read answers no challenge", async () => {
  const thrown = fakeConnection(async () => ({ result: { type: "object" }, exceptionDetails: { text: "Uncaught TypeError: x is not a function" } }));
  assert.equal(await readAntibotChallenge(thrown.connection, "session-a", "https://example.com/"), null);
  const rejected = fakeConnection(async () => { throw new Error("The browser connection closed."); });
  assert.equal(await readAntibotChallenge(rejected.connection, "session-a", "https://example.com/"), null);
});

test("a page that is not http or https is not probed at all", async () => {
  for (const url of ["about:blank", "file:///tmp/x", ""]) {
    const { connection, calls } = fakeConnection(async () => answered({ url, status: 0, html: "" }));
    assert.equal(await readAntibotChallenge(connection, "session-a", url), null, url);
    assert.deepEqual(calls, [], `${url} costs no CDP call`);
  }
});

test("the probe asks one question: the script, by value, on this tab's session, with a five second deadline", async () => {
  const { connection, calls } = fakeConnection(async () => answered({ url: "https://example.com/", status: 200, html: "<html><head></head><body><h1>Real content</h1></body></html>" }));
  assert.equal(await readAntibotChallenge(connection, "session-b", "https://example.com/"), null, "an ordinary page is no challenge");
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call?.method, "Runtime.evaluate");
  assert.equal(call?.params["returnByValue"], true);
  assert.equal(typeof call?.params["expression"], "string");
  assert.equal(call?.sessionId, "session-b");
  assert.equal(call?.timeoutMs, 5_000);
  assert.equal(call?.params["expression"], ANTIBOT_PROBE_SCRIPT, "the probe asks its own script and nothing else");
});
