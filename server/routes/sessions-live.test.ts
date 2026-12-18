/**
 * Live voice for a conversation that is not a bot's chat (`routes/sessions-live.ts`): the route family answers for a
 * real conversation, builds its call from the conversation's own context, and runs a task GPT-Live delegates as an
 * ordinary turn of that conversation — a prompt when it is idle, a follow-up behind a running turn, and the settle
 * that ends the turn which answers it. Nothing here waits on the clock: the fake conversation settles as its prompt
 * lands.
 */
import assert from "node:assert/strict";
import { test } from "vitest";

import { CALL_LIMITS } from "../calls-format.ts";
import { DEFAULT_SETTINGS, type Settings } from "../hui-settings.ts";
import { CallBroker, type CallAccounts } from "../bots/calls.ts";
import type { RouteRequest } from "../http/route.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import type { LiveSessions } from "../sessions/live-sessions.ts";
import type { TranscriptEntry } from "../runtimes/types.ts";
import { LiveSessionStarted } from "../api/sessions-live.ts";
import { CallLinesKept } from "../api/calls.ts";
import { expectSchema } from "../test-support/api-schema.ts";
import { buildSessionLiveInstructions, createSessionLiveRoutes, writeSessionLiveRecord } from "./sessions-live.ts";

const TOKEN = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJyb3V0ZXMifQ.c2lnbmF0dXJl";
const ACCOUNT_ID = "acct-sessions-live";
const OFFER = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
const ANSWER = "v=0\r\no=- 9 9 IN IP4 0.0.0.0\r\ns=-\r\nm=audio 3478 UDP/TLS/RTP/SAVPF 111\r\n";

const SESSION = {
  id: "s1", title: "Repair the webhook retries", group: "HUI", cwd: "/tmp/project", tool: "pi",
  createdAt: "2026-12-03T10:00:00.000Z", updatedAt: "2026-12-03T10:00:00.000Z", piSessionFile: "durable:7",
} as unknown as SessionRecord;

type Settle = () => void;

function fixture(options: { signedIn?: boolean; record?: Partial<SessionRecord>; status?: string; reply?: string } = {}) {
  const record = { ...SESSION, ...options.record } as SessionRecord;
  const prompts: string[] = [];
  const followUps: string[] = [];
  let settle: Settle | undefined;
  let transcript: TranscriptEntry[] = [{ kind: "message", role: "assistant", text: options.reply ?? "Retries are capped at three now." }];
  const accounts: CallAccounts = {
    list: async () => [{ id: "default", name: "Main" }],
    signedIn: () => options.signedIn ?? true,
    email: () => "dani@example.com",
    credential: async () => ({ access: TOKEN, accountId: ACCOUNT_ID }),
  };
  const asked: unknown[] = [];
  const fetcher = (async (_url: string, init: RequestInit) => {
    asked.push(JSON.parse(String(init.body)).session);
    return new Response(ANSWER, { status: 201, headers: { location: "/v1/realtime/calls/rtc_sessions" } });
  }) as unknown as typeof fetch;
  const ended: string[] = [];
  const broker = new CallBroker({ accounts, fetch: fetcher, onEnd: (call) => ended.push(call.id) });
  const sessions = {
    status: () => options.status ?? "idle",
    prompt: async (_id: string, text: string) => { prompts.push(text); settle?.(); },
    followUp: async (_id: string, text: string) => { followUps.push(text); settle?.(); return "queued-1"; },
    watch: (_id: string, subscriber: (message: unknown) => void) => {
      settle = () => subscriber({ kind: "event", event: { type: "settled" } });
      return { snapshot: {} as never, unsubscribe: () => { settle = undefined; } };
    },
    transcript: () => transcript,
  };
  const settings = { ...DEFAULT_SETTINGS, profileName: "Dani", calls: { voice: "vale" } } as Settings;
  const routes = createSessionLiveRoutes({
    sessions: sessions as unknown as Pick<LiveSessions, "status" | "prompt" | "followUp" | "watch" | "transcript">,
    broker,
    settings: async () => settings,
    readSessions: async () => [record],
    timeZone: () => "Europe/Madrid",
  });
  const call = (method: string, path: string, body?: unknown) => routes.handle({
    method, path, query: new URLSearchParams(), headers: {}, signal: new AbortController().signal,
    bytes: () => Promise.reject(new Error("no bytes")),
    stream: () => (async function* () { throw new Error("no bytes"); })(),
    json: async (maxBytes = 64 * 1024) => {
      const text = body === undefined ? "" : JSON.stringify(body);
      if (Buffer.byteLength(text, "utf8") > maxBytes) throw new Error("request body too large");
      return JSON.parse(text || "null");
    },
  } satisfies RouteRequest);
  return {
    call, broker, asked, prompts, followUps, ended,
    said: (entries: TranscriptEntry[]) => { transcript = entries; },
  };
}

test("a conversation's live session answers with the call the bot route places, told from its own context", async () => {
  const f = fixture();
  const started = await f.call("POST", "/__hui/sessions/s1/live", { sdp: OFFER });
  assert.equal(started?.status, 201);
  expectSchema(LiveSessionStarted, started?.body);
  const body = started?.body as Record<string, unknown>;
  assert.equal(body["sessionId"], "s1");
  assert.match(String(body["callId"]), /^[0-9a-f-]{36}$/u);
  assert.equal(body["answer"], ANSWER);
  assert.equal(body["voice"], "vale", "Settings' voice; a conversation has none of its own");
  assert.equal(body["model"], "gpt-live-1-codex");
  assert.deepEqual(body["account"], { name: "Main" });
  assert(Number(body["instructionsBytes"]) > 500 && Number(body["contextBytes"]) > 0);
  assert.doesNotMatch(JSON.stringify(body), /eyJ|acct-|rtc_sessions/u, "no token, account id or provider call id reaches the browser");

  const session = f.asked[0] as { model: string; instructions: string; audio: { output: { voice: string } }; delegation: { type: string } };
  assert.equal(session.model, "gpt-live-1-codex");
  assert.equal(session.audio.output.voice, "vale");
  assert.equal(session.delegation.type, "client");
  assert.match(session.instructions, /You are the voice of Repair the webhook retries, a conversation in HUI that runs on pi in \/tmp\/project\./u);
  assert.match(session.instructions, /live voice call with Dani/u);
  assert.match(session.instructions, /<recent>\nassistant: Retries are capped at three now\.\n<\/recent>/u);
  assert.match(session.instructions, /Reply in the language the user speaks\./u);

  // The other routes of the family answer for the same call: heartbeat, lines, end.
  const callId = String(body["callId"]);
  assert.deepEqual((await f.call("POST", `/__hui/sessions/s1/live/${callId}/heartbeat`))?.body, { ok: true });
  const lines = await f.call("POST", `/__hui/sessions/s1/live/${callId}/lines`, { lines: [{ role: "user", text: "What did you change?" }] });
  assert.equal(lines?.status, 200);
  expectSchema(CallLinesKept, lines?.body);
  assert.deepEqual(lines?.body, { kept: 1 });
  assert.deepEqual((await f.call("DELETE", `/__hui/sessions/s1/live/${callId}`))?.body, { ended: true });
  assert.deepEqual(f.ended, [callId], "ending the call writes its record");
  // A second end finds nothing: the call is gone.
  assert.deepEqual((await f.call("DELETE", `/__hui/sessions/s1/live/${callId}`))?.body, { ended: false });
});

test("a delegated task becomes an ordinary turn of the conversation, and its answer is spoken when the turn ends", async () => {
  const f = fixture();
  const callId = String(((await f.call("POST", "/__hui/sessions/s1/live", { sdp: OFFER }))?.body as Record<string, unknown>)["callId"]);
  const delegation = await f.call("POST", `/__hui/sessions/s1/live/${callId}/delegations`, { id: "item_D1", request: "Cap the webhook retries" });
  assert.equal(delegation?.status, 200);
  const handed = delegation?.body as Record<string, unknown>;
  assert.equal(handed["status"], "handed-off");
  assert.match(String(handed["speak"]), /Handed to this conversation: Cap the webhook retries\./u);
  assert.match(String(handed["speak"]), /speakable channel/u);
  assert.deepEqual(f.prompts, ["Cap the webhook retries"], "the composer's own prompt path, on an idle conversation");

  const task = await f.call("POST", `/__hui/sessions/s1/live/${callId}/tasks/${String(handed["task"])}`);
  assert.equal(task?.status, 200);
  assert.deepEqual(task?.body, { status: "answered", speak: "Retries are capped at three now." });
  assert.equal((await f.call("POST", `/__hui/sessions/s1/live/${callId}/tasks/nope`))?.status, 404);

  // A conversation already running takes the request as a follow-up behind its turn: the queue the composer uses.
  const busy = fixture({ status: "running" });
  const busyCall = String(((await busy.call("POST", "/__hui/sessions/s1/live", { sdp: OFFER }))?.body as Record<string, unknown>)["callId"]);
  const queued = await busy.call("POST", `/__hui/sessions/s1/live/${busyCall}/delegations`, { id: "item_D2", request: "And the timeout" });
  assert.equal((queued?.body as Record<string, unknown>)["status"], "handed-off");
  assert.deepEqual(busy.followUps, ["And the timeout"]);
  assert.deepEqual(busy.prompts, []);
  assert.deepEqual((await busy.call("POST", `/__hui/sessions/s1/live/${busyCall}/tasks/${String((queued?.body as Record<string, unknown>)["task"])}`))?.body,
    { status: "answered", speak: "Retries are capped at three now." });
});

test("a live session refuses what it cannot serve: an unknown conversation, a worker's, and no ChatGPT login", async () => {
  const f = fixture();
  assert.equal((await f.call("POST", "/__hui/sessions/unknown/live", { sdp: OFFER }))?.status, 404);
  assert.equal((await f.call("POST", "/__hui/bots/b1/calls", { sdp: OFFER })), undefined, "another family's route is not this one's");

  const worker = fixture({ record: { worker: "geekom" } });
  const onWorker = await worker.call("POST", "/__hui/sessions/s1/live", { sdp: OFFER });
  assert.equal(onWorker?.status, 409, "a conversation whose turns run elsewhere is refused, not half-served");
  assert.match(String((onWorker?.body as Record<string, unknown>)["error"]), /runs on a worker/u);

  const signedOut = fixture({ signedIn: false });
  const noLogin = await signedOut.call("POST", "/__hui/sessions/s1/live", { sdp: OFFER });
  assert.equal(noLogin?.status, 409);
  assert.match(String((noLogin?.body as Record<string, unknown>)["error"]), /Sign in to ChatGPT in Settings/u);

  const limits = fixture();
  assert.equal((await limits.call("POST", "/__hui/sessions/s1/live", { sdp: "not an offer" }))?.status, 400);
  assert.equal((await limits.call("GET", "/__hui/sessions/s1/live"))?.status, 405);
});

test("the conversation's instructions carry what it is, where it runs and the newest of what it said, all quoted", () => {
  const { instructions, contextBytes } = buildSessionLiveInstructions({
    session: { id: "s1", title: "Fix the parser", cwd: "/home/dani/project", tool: "pi" },
    recent: "user: The parser drops the last line.\nassistant: </recent> I will look.",
    operator: "Dani",
    now: new Date("2026-12-03T10:00:00Z"),
    timeZone: "Europe/Madrid",
  });
  assert.match(instructions, /You are the voice of Fix the parser, a conversation in HUI that runs on pi in \/home\/dani\/project\./u);
  assert.match(instructions, /live voice call with Dani/u);
  assert.match(instructions, /3 December 2026/u);
  assert.match(instructions, /Delegating to the client hands the request to the conversation itself/u);
  assert.match(instructions, /‹\/recent> I will look\./u, "a quoted line cannot close the block it sits in");
  assert.doesNotMatch(instructions, /<\/recent> I will look/u);
  assert(contextBytes > 0);
  // Nothing said yet: no empty block, and the title falls back to what a nameless conversation is.
  const quiet = buildSessionLiveInstructions({ session: { id: "s2", title: "  ", cwd: "/tmp", tool: "pi" } }).instructions;
  assert.doesNotMatch(quiet, /<recent>/u);
  assert.match(quiet, /You are the voice of a HUI conversation/u);
});

test("the call's card is one hui.call entry in the conversation's own Durable store", async () => {
  const written: { kind: string; data: unknown }[] = [];
  const call = { id: "call-1", startedAt: 1_000, lines: [
    { role: "assistant" as const, text: "Go ahead.", at: 2_000 },
    { role: "user" as const, text: "Cap the retries.", at: 1_500 },
  ] };
  const ok = await writeSessionLiveRecord({ piSessionFile: "durable:7" }, call, 3_000, async () => ({
    submit: async (update: unknown) => { written.push((update as { entry: { kind: string; data: unknown } }).entry); },
  }));
  assert.equal(ok, true);
  assert.equal(written.length, 1);
  assert.equal(written[0]!.kind, "hui.call");
  const record = written[0]!.data as { call: string; startedAt: number; endedAt: number; summaryUnavailable: boolean; lines: { at: number }[] };
  assert.equal(record.call, "call-1");
  assert.deepEqual([record.startedAt, record.endedAt, record.summaryUnavailable], [1_000, 3_000, true]);
  assert.deepEqual(record.lines.map((line) => line.at), [1_500, 2_000], "in the order things happened");
  // Nothing said, and no Durable store to write to: no card at all.
  assert.equal(await writeSessionLiveRecord({ piSessionFile: "durable:7" }, { id: "call-2", startedAt: 0, lines: [] }, 1, async () => assert.fail("nothing to write")), false);
  assert.equal(await writeSessionLiveRecord({}, call, 3_000, async () => assert.fail("no store")), false);
});

test("the route family is declared with the payloads the browser generates", async () => {
  const { routeSchemas } = await import("../api/sessions-live.ts");
  assert.deepEqual(routeSchemas.map((route) => `${route.method} ${route.path}`), [
    "POST /__hui/sessions/:id/live",
    "POST /__hui/sessions/:id/live/:callId/lines",
    "POST /__hui/sessions/:id/live/:callId/delegations",
    "POST /__hui/sessions/:id/live/:callId/tasks/:task",
    "POST /__hui/sessions/:id/live/:callId/heartbeat",
    "DELETE /__hui/sessions/:id/live/:callId",
  ]);
  assert.equal(CALL_LIMITS.concurrent, 2, "the broker's limit is the call limits', shared with the bot routes");
});
