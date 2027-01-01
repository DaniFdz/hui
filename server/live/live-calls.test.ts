import assert from "node:assert/strict";
import { test } from "vitest";
import type { AssistantMessage, AssistantMessageEvent, Message, Tool, ToolCall } from "@earendil-works/pi-ai";
import { DEFAULT_SETTINGS, type Settings } from "../hui-settings.ts";
import type { LiveEvent } from "../api/live.ts";
import type { VoiceStatus } from "../speech/speech-service.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import type { TranscriptEntry } from "../runtimes/types.ts";
import { LiveCallError, LiveCallManager, type LiveCallManagerDeps, type LiveWatchMessage } from "./live-calls.ts";

const READY: VoiceStatus = {
  where: "local", state: "ready", done: 0, total: 0, error: null, licenseAccepted: true,
  voices: [{ id: "supertonic-F1", name: "Female 1" }, { id: "supertonic-M1", name: "Male 1" }],
  languages: [{ id: "en", name: "English" }, { id: "es", name: "Spanish" }],
  defaultVoice: "supertonic-F1", defaultLanguage: "en", version: "0.2.0",
};

const RECORD = {
  id: "s1", title: "Fix Apple Pay", group: "OTHER", cwd: "/tmp/project", tool: "durable",
  createdAt: "2026-12-03T10:00:00.000Z", updatedAt: "2026-12-03T10:00:00.000Z",
} as unknown as SessionRecord;

function usage() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}

function assistant(text: string, toolCalls: ToolCall[] = []): AssistantMessage {
  return {
    role: "assistant", content: [...toolCalls, ...(text ? [{ type: "text" as const, text }] : [])],
    api: "openai-completions", provider: "test", model: "utility", usage: usage(),
    stopReason: toolCalls.length ? "toolUse" : "stop", timestamp: Date.now(),
  };
}

async function* scripted(text: string, toolCalls: ToolCall[] = []): AsyncGenerator<AssistantMessageEvent> {
  const message = assistant(text, toolCalls);
  for (const part of message.content) {
    if (part.type === "text" && part.text) yield { type: "text_delta", contentIndex: 0, delta: part.text, partial: message } as AssistantMessageEvent;
  }
  yield { type: "done", reason: toolCalls.length ? "toolUse" : "stop", message } as AssistantMessageEvent;
}

function fixture(options: {
  replies?: Array<(request: { system: string; messages: Message[]; tools: Tool[] }) => AsyncIterable<AssistantMessageEvent>>;
  complete?: LiveCallManagerDeps["complete"];
  settings?: Partial<Settings>;
  speech?: VoiceStatus;
  record?: Partial<SessionRecord>;
  status?: "idle" | "running";
  transcript?: TranscriptEntry[];
} = {}) {
  const prompts: string[] = [];
  const followUps: string[] = [];
  const subscribers = new Set<(message: LiveWatchMessage) => void>();
  let transcript = options.transcript ?? [
    { kind: "message", role: "user", text: "Fix the Apple Pay release" },
    { kind: "message", role: "assistant", text: "The payment sheet is wired; tests are pending." },
  ];
  const requests: Array<{ system: string; messages: Message[]; tools: Tool[]; modelRef: string }> = [];
  const replies = [...(options.replies ?? [])];
  const settings = { ...DEFAULT_SETTINGS, ...options.settings, models: { ...DEFAULT_SETTINGS.models, utility: "test/utility", ...options.settings?.models } } as Settings;
  const deps: LiveCallManagerDeps = {
    sessions: {
      status: () => options.status ?? "idle",
      prompt: async (_id, text) => { prompts.push(text); },
      followUp: async (_id, text) => { followUps.push(text); return "queued-1"; },
      watch: (_id, subscriber) => { subscribers.add(subscriber); return { unsubscribe: () => subscribers.delete(subscriber) }; },
      transcript: () => transcript,
    },
    readSession: async (id) => id === "s1" ? { ...RECORD, ...options.record } as SessionRecord : undefined,
    settings: async () => settings,
    speechStatus: async () => options.speech ?? READY,
    complete: options.complete ?? (async () => "Active: Apple Pay fix; payment sheet wired, tests pending."),
    stream: async function* (modelRef, request) {
      requests.push({ modelRef, system: request.system, messages: request.messages, tools: request.tools });
      const next = replies.shift();
      if (!next) yield* scripted("Ready.");
      else yield* next(request);
    },
    handoffTimeoutMs: 500,
    now: () => 1_000,
  };
  const manager = new LiveCallManager(deps);
  const sendTranscript = (entries: TranscriptEntry[]) => { transcript = entries; for (const subscriber of subscribers) subscriber({ kind: "transcript", entries }); };
  const settle = (entries: TranscriptEntry[]) => {
    transcript = entries;
    for (const subscriber of subscribers) subscriber({ kind: "transcript", entries });
    for (const subscriber of subscribers) subscriber({ kind: "event", event: { type: "settled" } });
  };
  const latestTranscript = () => transcript;
  const setTranscript = (entries: TranscriptEntry[]) => { transcript = entries; };
  return { manager, requests, prompts, followUps, subscribers, sendTranscript, settle, latestTranscript, setTranscript };
}

async function startCall(f: ReturnType<typeof fixture>, sessionId = "s1") {
  const started = await f.manager.start(sessionId);
  const events: LiveEvent[] = [];
  const connection = f.manager.attach(started.callId, sessionId, (event) => events.push(event));
  assert.ok(connection);
  return { started, events, connection };
}

const wait = async (check: () => boolean, label: string) => {
  for (const deadline = Date.now() + 1_000; !check(); await new Promise((resolve) => setTimeout(resolve, 5))) {
    assert.ok(Date.now() < deadline, label);
  }
};

test("live mode needs a conversation, an idle worker rule, a utility model and a ready speech service", async () => {
  const f = fixture();
  await assert.rejects(f.manager.start("missing"), (error: unknown) => error instanceof LiveCallError && error.status === 404);
  const worker = fixture({ record: { worker: "devbox" } });
  await assert.rejects(worker.manager.start("s1"), (error: unknown) => error instanceof LiveCallError && error.code === "worker");
  const noUtility = fixture({ settings: { models: { ...DEFAULT_SETTINGS.models, utility: "" } } });
  await assert.rejects(noUtility.manager.start("s1"), (error: unknown) => error instanceof LiveCallError && error.code === "utility");
  const unset = fixture({ speech: { ...READY, state: "unset" } });
  await assert.rejects(unset.manager.start("s1"), (error: unknown) => error instanceof LiveCallError && error.code === "not_ready");
});

test("a live call starts from a utility-written handoff note and greets the operator over its socket", async () => {
  const f = fixture({ replies: [(request) => {
    assert.equal(request.tools.length, 1);
    assert.equal(request.tools[0]!.name, "ask_main_session");
    assert.match(request.system, /Active: Apple Pay fix/);
    assert.match(request.system, /exactly one tool/);
    return scripted("Hi, I am here for the Apple Pay fix.");
  }] });
  const { events, connection } = await startCall(f);
  await wait(() => connection && events.some((event) => event.type === "turn_end"), "greeting ends");
  assert.equal(events[0]!.type, "ready");
  assert.ok(events.some((event) => event.type === "turn_start" && event.kind === "greeting"));
  assert.ok(events.some((event) => event.type === "delta" && event.text?.includes("Apple Pay")));
  assert.equal(f.requests[0]!.modelRef, "test/utility");
  assert.match(f.requests[0]!.system, /handoff note/i);
  assert.equal(f.manager.active, 1);
  connection!.receive(JSON.stringify({ type: "hangup" }));
  assert.equal(f.manager.active, 0);
  assert.equal(events.at(-1)?.type, "closed");
});

test("when the handoff note fails the live call starts from the conversation's deterministic digest", async () => {
  const f = fixture({ complete: async () => { throw new Error("utility model is down"); }, replies: [(request) => {
    assert.match(request.system, /Fix the Apple Pay release/);
    assert.match(request.system, /payment sheet is wired/);
    return scripted("Hello.");
  }] });
  await startCall(f);
  await wait(() => f.requests.length > 0, "greeting requested");
  assert.match(f.requests[0]!.system, /handoff note/i);
});

test("a fallback asks the main session as an ordinary message and speaks its answer when the turn settles", async () => {
  const ask: ToolCall = { type: "toolCall", id: "call-1", name: "ask_main_session", arguments: { question: "Are the payment sheet tests passing?" } };
  const f = fixture({ replies: [
    () => scripted("Hi."),
    (_request) => scripted("Let me check.", [ask]),
    (request) => {
      assert.equal(request.messages.at(-1)?.role, "toolResult");
      return scripted("I am checking with the conversation.");
    },
    (request) => {
      const last = request.messages.at(-1) as { role: string; content?: Array<{ text?: string }> };
      assert.equal(last.role, "user");
      assert.match(last.content?.[0]?.text ?? "", /\[main session answer\]/);
      assert.match(last.content?.[0]?.text ?? "", /All three payment sheet tests pass\./);
      return scripted("The conversation says all three payment sheet tests pass.");
    },
  ] });
  const { events, connection } = await startCall(f);
  await wait(() => events.some((event) => event.type === "turn_end"), "greeting ends");
  connection!.receive(JSON.stringify({ type: "input", text: "Are the payment sheet tests passing?" }));
  await wait(() => f.prompts.length === 1, "fallback queues in the main session");
  assert.deepEqual(f.prompts, ["Are the payment sheet tests passing?"], "an ordinary user message, not a call task");
  assert.ok(events.some((event) => event.type === "tool" && event.status === "running"));
  const current = f.latestTranscript();
  f.settle([...current, { kind: "message", role: "user", text: "Are the payment sheet tests passing?" }, { kind: "message", role: "assistant", text: "All three payment sheet tests pass." }]);
  await wait(() => f.requests.length >= 4, "fallback answer turn requests a reply");
  await wait(() => events.some((event) => event.type === "delta" && event.text?.includes("all three payment sheet tests pass")), "spoken reply streams");
  assert.equal(f.prompts.length, 1, "only fallback turns reach the main conversation");
});

test("a busy main session takes the fallback as a follow-up behind its turn", async () => {
  const ask: ToolCall = { type: "toolCall", id: "call-2", name: "ask_main_session", arguments: { question: "What is the status?" } };
  const f = fixture({ status: "running", replies: [
    () => scripted("Hi."),
    () => scripted("Checking.", [ask]),
    () => scripted("Checking."),
  ] });
  const { connection, events } = await startCall(f);
  await wait(() => events.some((event) => event.type === "turn_end"), "greeting ends");
  connection!.receive(JSON.stringify({ type: "input", text: "Status?" }));
  await wait(() => f.followUps.length === 1, "follow-up queued");
  assert.deepEqual(f.followUps, ["What is the status?"]);
  assert.deepEqual(f.prompts, []);
  connection!.receive(JSON.stringify({ type: "hangup" }));
});

test("talking over a reply records only what was spoken and starts the next turn after it", async () => {
  let release: (() => void) | undefined;
  const slow = async function* (): AsyncGenerator<AssistantMessageEvent> {
    yield* scripted("This answer is long and");
    await new Promise<void>((resolve) => { release = resolve; });
    yield { type: "done", reason: "stop", message: assistant("This answer is long and continues.") } as AssistantMessageEvent;
  };
  const f = fixture({ replies: [
    () => scripted("Hello."),
    () => slow(),
    (request) => {
      assert.deepEqual(request.messages.slice(-3).map((message) => message.role), ["user", "assistant", "user"]);
      const assistant = request.messages.findLast((message) => message.role === "assistant") as AssistantMessage;
      assert.deepEqual(assistant.content, [{ type: "text", text: "This answer is" }], "the interrupted text is what was heard");
      return scripted("Sure.");
    },
  ] });
  const { connection, events } = await startCall(f);
  await wait(() => events.some((event) => event.type === "turn_end"), "greeting ends");
  connection!.receive(JSON.stringify({ type: "input", text: "Explain the release" }));
  await wait(() => events.some((event) => event.type === "delta" && event.text === "This answer is long and"), "reply streams");
  connection!.receive(JSON.stringify({ type: "interrupt", spoken: "This answer is" }));
  release?.();
  connection!.receive(JSON.stringify({ type: "input", text: "Just the status" }));
  await wait(() => events.some((event) => event.type === "delta" && event.text === "Sure."), "next reply");
});

test("ending a call stops the socket, keeps active calls bounded and leaves no call card", async () => {
  const f = fixture();
  const { connection } = await startCall(f);
  connection!.disconnect();
  assert.equal(f.manager.active, 0);
  assert.equal(f.manager.end("nope"), false);
});
