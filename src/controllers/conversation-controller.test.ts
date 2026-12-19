import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import { OutdatedBuildError } from "../api/offline.ts";
import { GatewayHttpError } from "../api/request.ts";
import type { SessionSnapshot, SessionStatus, SessionStreamHandlers, SessionStreamSnapshot, SessionView, SubagentTaskView } from "../api/sessions.ts";
import type { ModelMetric, ModelMetricSession } from "../api/schema/model-metrics.ts";
import type { SavedConversation } from "../lib/session/offline-store.ts";
import { ConversationController } from "./conversation-controller.ts";

const fake = vi.hoisted(() => ({
  modelRequests: [] as string[],
  modelsFail: false,
  modelChanges: [] as { id: string; provider: string; modelId: string; resolve: (model: { provider: string; id: string; name: string } | null) => void }[],
  metricReads: [] as { session: string; resolve: (value: ModelMetricSession) => void }[],
  thinking: [] as { id: string; level: string; resolve: (level: string) => void }[],
  fast: [] as { id: string; fast: boolean; resolve: (fast: boolean) => void }[],
  opens: [] as { id: string; signal?: AbortSignal; headerTimeoutMs?: number; resolve: (status: SessionStatus, snapshot?: Partial<SessionSnapshot>) => void; reject: (error: unknown) => void }[],
  prompts: [] as { id: string; text: string; mode: string }[],
  streams: [] as { id: string; handlers: SessionStreamHandlers; heldRevision?: number; stopped: boolean }[],
  saved: new Map<string, SavedConversation>(),
  savedHeld: undefined as Promise<void> | undefined,
}));
vi.mock("../api/sessions.ts", () => ({
  loadModels: async (id: string) => {
    fake.modelRequests.push(id);
    if (fake.modelsFail) throw new Error("not booted");
    return [{ provider: "gw", id: "opus", name: "Opus" }];
  },
  setSessionThinking: (id: string, level: string) => new Promise((resolve) => fake.thinking.push({ id, level, resolve })),
  setSessionFast: (id: string, fast: boolean) => new Promise((resolve) => fake.fast.push({ id, fast, resolve })),
  setSessionModel: (id: string, provider: string, modelId: string) => new Promise((resolve) => fake.modelChanges.push({ id, provider, modelId, resolve })),
  sendPrompt: async (id: string, text: string) => { fake.prompts.push({ id, text, mode: "prompt" }); return { duplicate: false }; },
  followUpSession: async (id: string, text: string) => { fake.prompts.push({ id, text, mode: "follow-up" }); return { duplicate: false }; },
  openSession: (id: string, signal?: AbortSignal, headerTimeoutMs?: number) => new Promise((resolve, reject) => fake.opens.push({
    id,
    signal,
    headerTimeoutMs,
    reject,
    resolve: (status, snapshot = {}) => resolve({
      session: { id, status },
      snapshot: { transcript: [], status, queue: { steering: [], followUp: [] }, questions: [], subagents: [], ...snapshot },
      revision: 7,
    }),
  })),
  subscribeSession: (id: string, handlers: SessionStreamHandlers, heldRevision?: number) => {
    const stream = { id, handlers, heldRevision, stopped: false };
    fake.streams.push(stream);
    return () => { stream.stopped = true; };
  },
}));
vi.mock("../api/model-metrics.ts", () => ({
  loadSessionModelMetric: (session: string) => new Promise<ModelMetricSession>((resolve) => fake.metricReads.push({ session, resolve })),
}));
vi.mock("../lib/session/offline-store.ts", () => ({
  readSavedConversation: async (id: string) => { await fake.savedHeld; return fake.saved.get(id); },
  saveConversation: async () => {},
  forgetConversation: async () => { fake.saved.clear(); },
}));

beforeEach(() => {
  fake.modelRequests = [];
  fake.modelsFail = false;
  fake.modelChanges = [];
  fake.metricReads = [];
  fake.thinking = [];
  fake.fast = [];
  fake.opens = [];
  fake.prompts = [];
  fake.streams = [];
  fake.saved = new Map();
  fake.savedHeld = undefined;
});

const settle = () => new Promise((resolve) => setImmediate(resolve));

function conversation(state: { selected?: SessionView; streaming?: boolean } = {}) {
  const errors: string[] = [];
  const adopts: SessionStreamSnapshot[] = [];
  let updates = 0;
  let refreshes = 0;
  const host = { addController: () => {}, removeController: () => {}, requestUpdate: () => { updates += 1; }, updateComplete: Promise.resolve(true), renderRoot: { querySelector: () => null } as unknown as HTMLElement };
  const controller = new ConversationController(host, {
    showError: (message) => errors.push(message),
    refreshSessions: async () => { refreshes += 1; },
    paneCreating: () => false,
    paneCreationFailed: () => false,
    resetSession: () => {},
    connectionLost: () => {},
    adoptSnapshot: (snapshot) => { adopts.push(snapshot); },
    adoptEvent: () => {},
    statusChanged: () => {},
    flushLaunchPrompt: () => {},
  });
  controller.selected = state.selected;
  controller.streaming = state.streaming ?? false;
  return { controller, errors, adopts, updates: () => updates, refreshes: () => refreshes };
}

const savedCopy = (text = "asked before"): SavedConversation => ({
  session: { id: "s1", title: "Saved", status: "disconnected" } as SessionView,
  savedAt: 1_700_000_000_000,
  truncated: true,
  transcript: [{ kind: "message", role: "user", text }],
});

const texts = (controller: ConversationController) =>
  controller.transcript.flatMap((item) => item.kind === "message" ? [item.text] : []);

test("models are requested once per selection once the runtime is ready, and again after a failure", async () => {
  const selected = { id: "s1" } as SessionView;
  const { controller, updates } = conversation({ selected });
  controller.requestModelsWhenReady("s1", "starting");
  assert.deepEqual(fake.modelRequests, []);
  controller.requestModelsWhenReady("s1", "idle");
  controller.requestModelsWhenReady("s1", "idle");
  await settle();
  assert.deepEqual(fake.modelRequests, ["s1"]);
  assert.equal(controller.props().models.length, 1);
  assert.ok(updates() > 0);

  controller.resetModels();
  fake.modelsFail = true;
  controller.requestModelsWhenReady("s1", "idle");
  await settle();
  controller.requestModelsWhenReady("s1", "idle");
  await settle();
  assert.deepEqual(fake.modelRequests, ["s1", "s1", "s1"]);
  assert.deepEqual(controller.props().models, []);
});

test("a level and a speed chosen while the session runs are sent, and only the session still selected takes them", async () => {
  const { controller } = conversation({ selected: { id: "s1" } as SessionView, streaming: true });
  controller.props().onSelectThinking("high");
  controller.props().onSelectFast(true);
  assert.deepEqual(fake.thinking.map(({ id, level }) => `${id}:${level}`), ["s1:high"], "the level is sent while the turn runs");
  assert.deepEqual(fake.fast.map(({ id, fast }) => `${id}:${fast}`), ["s1:true"], "and so is the speed");
  fake.thinking[0]?.resolve("high");
  fake.fast[0]?.resolve(true);
  await settle();
  assert.deepEqual([controller.props().thinking, controller.props().fast], ["high", true]);

  // A switch still in flight when the reader moves to another session is dropped, as every streamed answer is.
  controller.props().onSelectThinking("low");
  controller.props().onSelectFast(false);
  controller.select({ id: "s2" } as SessionView);
  fake.thinking[1]?.resolve("low");
  fake.fast[1]?.resolve(false);
  await settle();
  assert.deepEqual([controller.props().thinking, controller.props().fast], ["high", true]);
});

test("only the session still selected opens and streams; its status frames reach the shell", async () => {
  const statuses: string[] = [];
  const host = { addController: () => {}, removeController: () => {}, requestUpdate: () => {}, updateComplete: Promise.resolve(true), renderRoot: { querySelector: () => null } as unknown as HTMLElement };
  const controller = new ConversationController(host, {
    showError: () => {},
    refreshSessions: async () => {},
    paneCreating: () => false,
    paneCreationFailed: () => false,
    resetSession: () => {},
    connectionLost: () => {},
    adoptSnapshot: () => {},
    adoptEvent: () => {},
    statusChanged: (id, status) => statuses.push(`${id}:${status}`),
    flushLaunchPrompt: () => {},
  });
  controller.select({ id: "s1" } as SessionView);
  void controller.open("s1");
  controller.select({ id: "s2" } as SessionView);
  void controller.open("s2");
  assert.equal(controller.opening, true);
  assert.equal(fake.opens[0]?.signal?.aborted, true, "the discarded opening releases its transfer");
  fake.opens[0]?.resolve("idle");
  await settle();
  assert.deepEqual(fake.streams.map(({ id }) => id), [], "a late answer for s1 starts nothing");

  fake.opens[1]?.resolve("running");
  await settle();
  assert.equal(controller.opening, false);
  assert.equal(controller.streaming, true);
  assert.deepEqual(fake.streams.map(({ id }) => id), ["s2"]);
  assert.equal(fake.streams[0]?.heldRevision, 7, "the stream starts from the transcript the open already brought");
  fake.streams[0]?.handlers.onStatus("idle");
  assert.equal(controller.streaming, false);
  assert.equal(controller.selected?.status, "idle");
  assert.deepEqual(statuses, ["s2:running", "s2:idle"]);

  controller.suspend();
  assert.equal(fake.streams[0]?.stopped, true);
  assert.equal(controller.streamOpen, false);
});

test("a stalled open is retried instead of asking for a reload", async () => {
  vi.useFakeTimers();
  try {
    const { controller, errors } = conversation({ selected: { id: "s1" } as SessionView });
    const opening = controller.open("s1");
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(fake.opens.length, 1);
    assert.equal(fake.opens[0]?.headerTimeoutMs, 5_000, "the first attempt gets five seconds");
    fake.opens[0]?.reject(new GatewayHttpError(503, "The gateway is starting."));
    await vi.advanceTimersByTimeAsync(0);
    assert.match(controller.connectionNote, /Trying again in 10 seconds/u);
    await vi.advanceTimersByTimeAsync(9_999);
    assert.equal(fake.opens.length, 1, "the retry waits the full ten seconds");
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(fake.opens.length, 2, "a busy gateway gets the same request again");
    assert.equal(fake.opens[1]?.headerTimeoutMs, 10_000, "the retry is given twice as long to answer");
    assert.equal(controller.connectionNote, "", "the next attempt is in flight");

    fake.opens[1]?.reject(new GatewayHttpError(503, "The gateway is still starting."));
    await vi.advanceTimersByTimeAsync(0);
    assert.match(controller.connectionNote, /Trying again in 30 seconds/u);
    await vi.advanceTimersByTimeAsync(29_999);
    assert.equal(fake.opens.length, 2, "the second retry waits the full thirty seconds");
    await vi.advanceTimersByTimeAsync(1);
    assert.equal(fake.opens.length, 3);
    assert.equal(fake.opens[2]?.headerTimeoutMs, 20_000, "the last attempt gets twenty seconds");

    fake.opens[2]?.resolve("idle");
    await opening;
    assert.equal(controller.opening, false);
    assert.equal(controller.openError, "");
    assert.equal(errors.length, 0);
    assert.deepEqual(fake.streams.map(({ id }) => id), ["s1"]);
    assert.equal(controller.connectionNote, "");
  } finally {
    vi.useRealTimers();
  }
});

test("an open that never answers stops after its third, twenty-second window", async () => {
  vi.useFakeTimers();
  try {
    const { controller } = conversation({ selected: { id: "s1" } as SessionView });
    const opening = controller.open("s1");
    const windows = [5_000, 10_000, 20_000];
    const waits = [10_000, 30_000];
    for (const [attempt, window] of windows.entries()) {
      await vi.advanceTimersByTimeAsync(0);
      assert.equal(fake.opens.length, attempt + 1);
      assert.equal(fake.opens[attempt]?.headerTimeoutMs, window);
      fake.opens[attempt]?.reject(new DOMException(`HUI did not answer within ${window / 1_000} s. Check the connection and try again.`, "TimeoutError"));
      if (waits[attempt] !== undefined) await vi.advanceTimersByTimeAsync(waits[attempt]);
    }
    await opening;
    assert.equal(fake.opens.length, 3, "a fourth attempt is not made");
    assert.equal(controller.opening, false);
    assert.equal(controller.connection, "stopped");
    assert.match(controller.openError, /HUI did not answer within 20 s/u);
    assert.deepEqual(fake.streams.map(({ id }) => id), []);
  } finally {
    vi.useRealTimers();
  }
});

test("a refused open is not retried", async () => {
  const { controller } = conversation({ selected: { id: "s1" } as SessionView });
  const opening = controller.open("s1");
  fake.opens[0]?.reject(new GatewayHttpError(404, "unknown session: s1"));
  await opening;
  assert.equal(fake.opens.length, 1);
  assert.equal(controller.opening, false);
  assert.match(controller.openError, /unknown session/u);
});

test("a conversation whose element is removed starts no stream for an open still pending, and leaves no copy timer or stale state", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("navigator", { clipboard: { writeText: async () => {} } });
  try {
    const { controller, updates } = conversation({ selected: { id: "s1" } as SessionView });
    void controller.open("s1");
    assert.equal(await controller.copy("text", "m1"), true);
    let finishWrite!: () => void;
    vi.stubGlobal("navigator", { clipboard: { writeText: () => new Promise<void>((resolve) => { finishWrite = resolve; }) } });
    const late = controller.copy("text", "m2");
    controller.hostDisconnected();
    assert.equal(fake.opens[0]?.signal?.aborted, true, "an evicted pane releases its unfinished transfer");
    assert.equal(controller.opening, false, "a reattached pane does not stay opening");
    assert.equal(controller.copiedId, "", "nor keeps a Copied mark");
    fake.opens[0]?.resolve("idle");
    finishWrite();
    assert.equal(await late, true);
    await vi.advanceTimersByTimeAsync(0);
    assert.deepEqual(fake.streams, []);
    const before = updates();
    await vi.advanceTimersByTimeAsync(1_500);
    assert.equal(updates(), before, "a copy that finished after removal arms no timer");
    assert.equal(controller.copiedId, "");
  } finally {
    vi.useRealTimers();
  }
});

test("a conversation keeps its transcript through a snapshot without one, and reads the session list only when its subagents change", async () => {
  vi.stubGlobal("window", globalThis);
  const { controller, refreshes } = conversation({ selected: { id: "s1" } as SessionView });
  const child = (status: SubagentTaskView["status"]): SubagentTaskView =>
    ({ taskId: "t1", sessionId: "c1", parentSessionId: "s1", title: "child", status, startedAt: "2026-10-20T10:00:00.000Z", updatedAt: status === "running" ? "2026-10-20T10:00:00.000Z" : "2026-10-20T10:05:00.000Z" });
  const sideUpdate = (status: SubagentTaskView["status"]) => ({ status: "idle" as const, queue: { steering: [], followUp: [] }, questions: [], subagents: [child(status)] });
  void controller.open("s1");
  fake.opens[0]?.resolve("idle", { transcript: [{ kind: "message", role: "user", text: "hello" }], subagents: [child("running")] });
  await settle();
  assert.equal(refreshes(), 0, "the shell's status stream already lists the children");
  fake.streams[0]?.handlers.onSnapshot(sideUpdate("running"));
  assert.deepEqual(controller.transcript.map((item) => item.kind === "message" ? item.text : item.kind), ["hello"]);
  assert.equal(refreshes(), 0);
  fake.streams[0]?.handlers.onSnapshot(sideUpdate("completed"));
  assert.equal(refreshes(), 1);
  assert.equal(controller.transcript.length, 1);
});

test("a saved copy opens while the gateway is away, and only the live snapshot takes its place", async () => {
  const saved = savedCopy();
  fake.saved.set("s1", saved);
  const { controller, adopts } = conversation({ selected: { id: "s1" } as SessionView });
  const opening = controller.open("s1");
  await settle();
  assert.equal(controller.connection, "saved");
  assert.equal(controller.savedCopy?.truncated, true);
  assert.deepEqual(texts(controller), ["asked before"]);
  assert.deepEqual(adopts, [], "a saved copy never adopts a snapshot of its own");
  assert.deepEqual(fake.modelRequests, [], "nor asks for the models a live session needs");

  fake.opens.at(-1)?.reject(new TypeError("Failed to fetch"));
  await opening;
  assert.equal(controller.connection, "saved");
  assert.deepEqual(fake.streams.map(({ id }) => id), ["s1"], "it reconnects for the live transcript");
  assert.deepEqual(texts(controller), ["asked before"]);

  fake.streams[0]?.handlers.onSnapshot({ status: "idle", transcript: [{ kind: "message", role: "user", text: "asked now" }], queue: { steering: [], followUp: [] }, questions: [], subagents: [] });
  fake.streams[0]?.handlers.onConnection("live", "");
  assert.equal(controller.connection, "live");
  assert.equal(controller.savedCopy, undefined);
  assert.equal(adopts.length, 1, "only the gateway's snapshot reaches the shell");
  assert.deepEqual(texts(controller), ["asked now"]);
});

test("a refused open keeps its own error instead of the saved copy", async () => {
  for (const status of [403, 404, 500]) {
    fake.saved.set("s1", savedCopy());
    const { controller } = conversation({ selected: { id: "s1" } as SessionView });
    const opening = controller.open("s1");
    await settle();
    fake.opens.at(-1)?.reject(new GatewayHttpError(status, `refused ${status}`));
    await opening;
    assert.equal(controller.connection, "stopped", `${status} is a refusal, not an outage`);
    assert.equal(controller.openError, `refused ${status}`);
    assert.deepEqual(texts(controller), [], "a refused open shows no saved copy");
    assert.equal(controller.savedCopy, undefined);
    assert.equal(fake.streams.length, 0);
  }
});

test("an unreachable gateway or another build keeps the saved copy, and only the outage reconnects", async () => {
  const cases = [
    { error: new GatewayHttpError(502, "bad gateway"), connection: "saved", streams: 1 },
    { error: new OutdatedBuildError(), connection: "outdated", streams: 0 },
  ];
  for (const expected of cases) {
    fake.saved.set("s1", savedCopy());
    const streamsBefore = fake.streams.length;
    const { controller } = conversation({ selected: { id: "s1" } as SessionView });
    const opening = controller.open("s1");
    await settle();
    fake.opens.at(-1)?.reject(expected.error);
    await opening;
    assert.equal(controller.connection, expected.connection);
    assert.deepEqual(texts(controller), ["asked before"]);
    assert.ok(controller.connectionNote.length > 0);
    assert.equal(fake.streams.length - streamsBefore, expected.streams, "an outdated page waits for a reload instead of streaming");
  }
});

test("a saved copy that arrives after another session is chosen shows nothing", async () => {
  fake.saved.set("s1", savedCopy());
  let release!: () => void;
  fake.savedHeld = new Promise<void>((resolve) => { release = resolve; });
  const { controller, updates } = conversation({ selected: { id: "s1" } as SessionView });
  void controller.open("s1");
  await settle();
  controller.select({ id: "s2" } as SessionView);
  const before = updates();
  release();
  await settle();
  assert.equal(controller.connection, "reconnecting", "a late saved read never takes the screen");
  assert.deepEqual(texts(controller), []);
  assert.equal(controller.savedCopy, undefined);
  assert.equal(updates(), before, "nothing redraws for it");
});

test("forgetting the saved conversations while an open is pending never restores them", async () => {
  fake.saved.set("s1", savedCopy());
  const { controller } = conversation({ selected: { id: "s1" } as SessionView });
  const opening = controller.open("s1");
  await controller.forgetSaved();
  assert.equal(controller.savedCopy, undefined);
  fake.opens.at(-1)?.reject(new TypeError("Failed to fetch"));
  await opening;
  assert.deepEqual(texts(controller), [], "the copy removed from this device stays removed");
  assert.equal(controller.savedCopy, undefined);
  assert.equal(controller.connection, "stopped");
  assert.equal(controller.openError, "Failed to fetch");
});

test("streamed text, thinking and tool output redraw the conversation once per animation frame; other events at once", async () => {
  vi.stubGlobal("window", globalThis);
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  const { controller, updates } = conversation({ selected: { id: "s1" } as SessionView });
  void controller.open("s1");
  fake.opens[0]?.resolve("running", { transcript: [{ kind: "message", role: "user", text: "go" }] });
  await settle();
  const stream = fake.streams[0]!.handlers;
  stream.onEvent({ type: "tool_start", id: "t1", name: "bash" });
  const before = updates();
  for (let index = 0; index < 10; index += 1) {
    stream.onEvent({ type: "thinking", delta: "hmm " });
    stream.onEvent({ type: "tool_update", id: "t1", name: "bash", output: `line ${index}` });
    stream.onEvent({ type: "text", delta: "word " });
  }
  assert.equal(updates(), before, "nothing redraws before the frame");
  assert.equal(frames.length, 1, "the burst shares one frame");
  frames.shift()!(0);
  assert.equal(updates(), before + 1);
  stream.onEvent({ type: "tool_start", id: "t2", name: "bash" });
  assert.equal(updates(), before + 2, "a new tool row redraws at once");
});

test("streamed rows carry the model and effort the session was running on when they arrived", async () => {
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const { controller } = conversation({ selected: { id: "s1" } as SessionView });
  void controller.open("s1");
  fake.opens[0]?.resolve("running", {
    transcript: [{ kind: "message", role: "user", text: "go" }],
    model: { provider: "gw", id: "opus", name: "Opus" },
    thinking: "high",
  });
  await settle();
  const stream = fake.streams[0]!.handlers;
  stream.onEvent({ type: "thinking", delta: "plan" });
  stream.onEvent({ type: "tool_start", id: "t1", name: "bash" });
  stream.onEvent({ type: "text", delta: "answer" });
  assert.deepEqual(
    controller.transcript.map((item) => [item.kind, item.model, item.thinkingLevel]),
    [
      ["message", undefined, undefined],
      ["thinking", "gw/opus", "high"],
      ["tool", "gw/opus", "high"],
      ["message", "gw/opus", "high"],
    ],
  );
});

test("the activity trail's clock starts with the live turn and is dropped the moment it settles", async () => {
  // A settled turn announces itself to the page; the controller keeps no clock of its own past that.
  vi.stubGlobal("window", { ...globalThis, dispatchEvent: () => true, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
  const { controller } = conversation({ selected: { id: "s1" } as SessionView });
  void controller.open("s1");
  fake.opens[0]?.resolve("idle");
  await settle();
  assert.equal(controller.streaming, false);
  assert.equal(controller.turnStartedAt, undefined, "an idle conversation holds no start");
  const stream = fake.streams[0]!.handlers;
  stream.onEvent({ type: "turn_start" });
  assert.equal(controller.streaming, true);
  assert.equal(typeof controller.turnStartedAt, "number", "a live turn stamps its start");
  // A settled event explains the next status but unlocks nothing on its own: the clock stops with the status frame.
  stream.onEvent({ type: "settled" });
  assert.equal(typeof controller.turnStartedAt, "number");
  stream.onStatus("idle");
  assert.equal(controller.streaming, false);
  assert.equal(controller.turnStartedAt, undefined, "a settled turn keeps no clock");
});

test("opening a session that is already running stamps no clock, and a turn seen to begin stamps one", async () => {
  vi.stubGlobal("window", { ...globalThis, dispatchEvent: () => true, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
  const { controller } = conversation({ selected: { id: "s1" } as SessionView });
  void controller.open("s1");
  fake.opens[0]?.resolve("running");
  await settle();
  assert.equal(controller.streaming, true, "the composer is locked by the running session");
  assert.equal(controller.turnStartedAt, undefined,
    "a turn that began minutes before this page loaded has no start this page could count from");
  // A status frame that keeps it running says nothing new either.
  fake.streams[0]?.handlers.onStatus("running");
  assert.equal(controller.turnStartedAt, undefined);
  // The next turn is one this page watches begin: its own frame stamps the clock.
  fake.streams[0]?.handlers.onStatus("idle");
  fake.streams[0]?.handlers.onEvent({ type: "turn_start" });
  assert.equal(typeof controller.turnStartedAt, "number");
  const stamped = controller.turnStartedAt;
  // A second `turn_start` never restarts a running clock.
  fake.streams[0]?.handlers.onEvent({ type: "turn_start" });
  assert.equal(controller.turnStartedAt, stamped);
  // `settled` explains the status that follows, and that status drops the clock.
  fake.streams[0]?.handlers.onEvent({ type: "settled" });
  fake.streams[0]?.handlers.onStatus("idle");
  assert.equal(controller.streaming, false);
  assert.equal(controller.turnStartedAt, undefined);
});

test("a component that leaves the screen drops the lock and the clock it was counting", async () => {
  vi.stubGlobal("window", { ...globalThis, dispatchEvent: () => true, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
  const { controller } = conversation({ selected: { id: "s1" } as SessionView });
  void controller.open("s1");
  fake.opens[0]?.resolve("idle");
  await settle();
  fake.streams[0]?.handlers.onEvent({ type: "turn_start" });
  assert.equal(controller.streaming, true);
  assert.equal(typeof controller.turnStartedAt, "number");
  controller.suspend();
  assert.equal(controller.streaming, false, "nothing off screen keeps a live turn's redraw alive");
  assert.equal(controller.turnStartedAt, undefined);
});

test("the composer's port stamps a turn it starts and drops the clock when a send is refused", () => {
  const { controller } = conversation({ selected: { id: "s1" } as SessionView });
  assert.equal(controller.turnStartedAt, undefined);
  controller.setStreaming(true, { started: true });
  assert.equal(controller.streaming, true);
  assert.equal(typeof controller.turnStartedAt, "number", "a send that starts a turn stamps it");
  const stamped = controller.turnStartedAt;
  // A status frame or a duplicate acknowledgement never restamps it.
  controller.setStreaming(true);
  assert.equal(controller.turnStartedAt, stamped);
  controller.setStreaming(false);
  assert.equal(controller.streaming, false);
  assert.equal(controller.turnStartedAt, undefined, "a refused send leaves no clock behind");
  // A frame that only keeps the lock says nothing about a start.
  controller.setStreaming(true);
  assert.equal(controller.streaming, true);
  assert.equal(controller.turnStartedAt, undefined);
});

const metric = (at: number): ModelMetric => ({
  at, provider: "gw", model: "opus", status: "ok", outputTokens: 1, ttftMs: 100, durationMs: 500, generationMs: 500,
  tokensPerSecond: 2,
});

const snapshotWith = (modelMetric?: ModelMetric): SessionStreamSnapshot => ({
  transcript: [], status: "idle", queue: { steering: [], followUp: [] }, questions: [], subagents: [],
  ...(modelMetric ? { modelMetric } : {}),
});

test("a snapshot carries the session's last request, and never replaces a newer one", async () => {
  const { controller } = conversation({ selected: { id: "s1" } as SessionView });
  void controller.open("s1");
  fake.opens[0]?.resolve("idle");
  await settle();
  const stream = fake.streams[0]!.handlers;
  assert.equal(controller.props().modelMetric, undefined, "nothing is measured yet");
  controller.adoptSnapshot(snapshotWith(metric(1_000)));
  assert.equal(controller.props().modelMetric?.at, 1_000, "the snapshot's sample is the composer's last request");
  controller.adoptSnapshot(snapshotWith(metric(900)));
  assert.equal(controller.props().modelMetric?.at, 1_000, "an older sample never replaces the one held");
  stream.onEvent({ type: "model_metric", metric: metric(2_000) });
  assert.equal(controller.props().modelMetric?.at, 2_000, "the live event of a newer request wins");
  controller.adoptSnapshot(snapshotWith(metric(1_000)));
  assert.equal(controller.props().modelMetric?.at, 2_000, "a snapshot never clobbers a newer live sample");
  controller.adoptSnapshot(snapshotWith());
  assert.equal(controller.props().modelMetric?.at, 2_000, "a snapshot without a sample leaves the one held alone");
});

test("a model switch hides the last request until a new one is measured, for as long as this view stays open", async () => {
  const { controller } = conversation({ selected: { id: "s1" } as SessionView });
  void controller.open("s1");
  fake.opens[0]?.resolve("idle");
  await settle();
  const before = metric(1_000);
  controller.adoptSnapshot(snapshotWith(before));
  assert.equal(controller.props().modelMetric?.at, 1_000);
  controller.props().onSelectModel("openai", "gpt");
  assert.equal(fake.modelChanges[0]?.modelId, "gpt");
  fake.modelChanges[0]!.resolve({ provider: "openai", id: "gpt", name: "GPT" });
  await settle();
  assert.equal(controller.props().currentModel?.id, "gpt");
  assert.equal(controller.props().modelMetric, undefined, "the previous model's request leaves with the switch");
  controller.adoptSnapshot(snapshotWith(before));
  assert.equal(controller.props().modelMetric, undefined, "a snapshot carrying it does not bring it back");
  fake.streams[0]!.handlers.onEvent({ type: "model_metric", metric: metric(2_000) });
  assert.equal(controller.props().modelMetric?.at, 2_000, "the first request on the new model shows again");
});

test("the one-shot sample read never replaces a newer sample", async () => {
  const live = conversation({ selected: { id: "s1" } as SessionView });
  void live.controller.open("s1");
  fake.opens[0]?.resolve("idle");
  await settle();
  fake.streams[0]!.handlers.onEvent({ type: "model_metric", metric: metric(2_000) });
  assert.equal(live.controller.props().modelMetric?.at, 2_000);
  fake.metricReads[0]!.resolve({ metric: metric(1_000) });
  await settle();
  assert.equal(live.controller.props().modelMetric?.at, 2_000, "a read older than the stream's sample never replaces it");

  const saved = conversation({ selected: { id: "s2" } as SessionView });
  void saved.controller.open("s2");
  fake.opens.at(-1)?.resolve("idle");
  await settle();
  fake.metricReads.at(-1)!.resolve({ metric: metric(3_000) });
  await settle();
  assert.equal(saved.controller.props().modelMetric?.at, 3_000, "the read is kept for a page the stream cannot fill");
});
