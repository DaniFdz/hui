/** The live-session state machine: prompts and follow-ups, status, steering, questions, snapshots and stream replay,
 * recovery and deletion, queues and run ends. */
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";

import type {
  AgentRuntime,
  PromptAttachment,
  RuntimeEvent,
  RuntimeCommand,
  RuntimeModel,
  RuntimeQuestion,
  RuntimeQuestionResponse,
  RuntimeQueue,
  RuntimeRewindTarget,
  RuntimeSession,
  StartOptions,
  TranscriptEntry,
} from "./runtimes/types.ts";
import { DEFAULT_SETTINGS } from "./hui-settings.ts";
import { CONTINUE_AFTER_ERROR_PROMPT } from "./sessions/digest.ts";
import { RuntimeBusyError, RuntimeOutputError, RuntimeUnreachableError } from "./runtimes/types.ts";
import { waitFor } from "./test-support/wait-for.ts";

// The registry path is read once, at import time, so the throwaway home has to
// be in place before the module is loaded.
process.env["XDG_CONFIG_HOME"] = await mkdtemp(join(tmpdir(), "hui-live-"));

const { LiveSessions, SessionBusyError } = await import("./sessions/live-sessions.ts");
const { createSessionLifecycle } = await import("./sessions/lifecycle.ts");
const cleanedUp = { subagents: [] as string[], taskSuggestions: [] as string[], watchers: [] as string[], managedBrowser: [] as string[] };
const { deleteSession } = createSessionLifecycle({
  views: { pendingView: () => { throw new Error("No pending sessions here."); } },
  readAttachments: async () => ({ attachments: [], cleanupRejected: async () => undefined }),
  subagents: () => ({ forgetSessions: (ids) => { cleanedUp.subagents.push(...ids); } }),
  taskSuggestions: () => ({ forget: (ids) => { cleanedUp.taskSuggestions.push(...ids); } }),
  watchers: () => ({ forget: async (ids) => { cleanedUp.watchers.push(...ids); } }),
  managedBrowser: () => ({ closeOwner: (owner) => { cleanedUp.managedBrowser.push(owner); } }),
});
const { readRegistry, SessionRegistryError, updateRegistry } = await import("./sessions/sessions.ts");
const { readObservability } = await import("./observability.ts");
const { workers } = await import("./workers.ts");
const { terminals } = await import("./terminals/terminals.ts");
type SessionRecord = import("./sessions/sessions.ts").SessionRecord;
type SessionStreamMessage = import("./sessions/live-sessions.ts").SessionStreamMessage;
type SessionSnapshot = import("./sessions/live-sessions.ts").SessionSnapshot;
type SessionStatusUpdate = import("./sessions/live-sessions.ts").SessionStatusUpdate;
type SecretQuestion = import("./agent-tools/secret-requests.ts").SecretQuestion;

/** Stands in for a pi subprocess, so the state machine can be driven event by
 * event instead of waiting five seconds for a real boot. */
class FakeSession implements RuntimeSession {
  readonly processId = 4242;
  sessionId = "pi-1";
  sessionFile: string | undefined = "/tmp/hui-live.jsonl";
  prompts: string[] = [];
  attachments: (readonly PromptAttachment[] | undefined)[] = [];
  aborts = 0;
  switched: string[] = [];
  steered: string[] = [];
  steerAttachments: (readonly PromptAttachment[] | undefined)[] = [];
  followedUp: string[] = [];
  followedUpAttachments: (readonly PromptAttachment[] | undefined)[] = [];
  thinking = "medium";
  questionResponses: Array<{ id: string; response?: RuntimeQuestionResponse; cancelled?: true }> = [];
  queue: RuntimeQueue = { steering: [], followUp: [] };
  /** Whether Stop withdraws the queued messages with the run, as Durable does, or keeps them, as PI does. */
  queueOnAbort: "keep" | "clear" = "keep";
  /** Durable hands HUI its steers to send again; a runtime without this keeps them for its next run. */
  takeSteeringQueue?: () => Promise<readonly string[]>;
  questions: RuntimeQuestion[] = [];
  history: TranscriptEntry[] = [{ kind: "message", role: "user", text: "hello" }];
  disposed = false;
  rewoundTo: Array<{ target: RuntimeRewindTarget; excludeUserMessage?: boolean }> = [];
  continuations = 0;
  clears = 0;
  clearGate: Promise<void> | undefined;
  reloads = 0;
  reloadGate: Promise<void> | undefined;

  #streaming = false;
  #listeners = new Set<(event: RuntimeEvent) => void>();
  #exitListeners = new Set<() => void>();
  #model: RuntimeModel | undefined = { provider: "anthropic", id: "sonnet", name: "Sonnet" };

  get isStreaming(): boolean {
    return this.#streaming;
  }

  /** PiSession stays busy from a compaction's end until its own settle. */
  compactionEnded(event: Extract<RuntimeEvent, { type: "compaction_end" }>): void {
    this.#streaming = true;
    this.emit(event);
  }

  async prompt(text: string, attachments?: readonly PromptAttachment[]): Promise<void> {
    this.prompts.push(text);
    this.attachments.push(attachments);
    this.#streaming = true;
  }

  async steer(text: string, attachments?: readonly PromptAttachment[]): Promise<void> {
    this.steered.push(text);
    this.steerAttachments.push(attachments);
  }

  compactions: (string | undefined)[] = [];
  async compact(instructions?: string): Promise<void> {
    this.compactions.push(instructions);
  }

  compactionCancels = 0;
  async cancelCompaction(): Promise<void> {
    this.compactionCancels += 1;
  }

  async followUp(text: string, attachments?: readonly PromptAttachment[]): Promise<void> {
    this.followedUp.push(text);
    this.followedUpAttachments.push(attachments);
  }

  currentModel(): RuntimeModel | undefined {
    return this.#model;
  }

  async listModels(): Promise<readonly RuntimeModel[]> {
    return [
      { provider: "anthropic", id: "sonnet", name: "Sonnet" },
      { provider: "openai", id: "gpt", name: "GPT" },
    ];
  }

  async setModel(provider: string, id: string): Promise<void> {
    this.switched.push(`${provider}/${id}`);
    this.#model = { provider, id, name: id };
  }

  currentThinking(): string | undefined {
    return this.thinking;
  }

  async setThinking(level: string): Promise<void> {
    this.thinking = level;
  }

  pendingQueue(): RuntimeQueue {
    return this.queue;
  }

  pendingQuestions(): readonly RuntimeQuestion[] {
    return this.questions;
  }

  async respondQuestion(id: string, response: RuntimeQuestionResponse): Promise<void> {
    this.questionResponses.push({ id, response });
  }

  async cancelQuestion(id: string): Promise<void> {
    this.questionResponses.push({ id, cancelled: true });
  }

  async abort(): Promise<void> {
    this.aborts += 1;
    if (this.queueOnAbort === "clear") this.queue = { steering: [], followUp: [] };
    this.#streaming = false;
  }

  async reload(): Promise<void> {
    await this.reloadGate;
    this.reloads += 1;
  }

  async clear(): Promise<void> {
    await this.clearGate;
    this.clears += 1;
    this.sessionId = `pi-${this.clears + 1}`;
    this.sessionFile = `/tmp/hui-cleared-${this.clears}.jsonl`;
    this.history = [];
    this.queue = { steering: [], followUp: [] };
    this.questions = [];
  }

  async rewind(target: RuntimeRewindTarget, options?: { excludeUserMessage?: boolean }): Promise<void> {
    this.rewoundTo.push({ target, excludeUserMessage: options?.excludeUserMessage });
    this.history = [{ kind: "message", role: "user", text: `rewound:${JSON.stringify(target)}` }];
  }

  async continueRun(): Promise<void> {
    this.continuations += 1;
    this.#streaming = true;
  }

  subscribe(listener: (event: RuntimeEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  onExit(listener: () => void): () => void {
    this.#exitListeners.add(listener);
    return () => {
      this.#exitListeners.delete(listener);
    };
  }

  transcript(): TranscriptEntry[] {
    return this.history.map((entry) => ({ ...entry }));
  }

  dispose(): void {
    this.disposed = true;
  }

  get listenerCount(): number {
    return this.#listeners.size + this.#exitListeners.size;
  }

  emit(event: RuntimeEvent): void {
    // The real adapter clears its streaming flag when a turn ends; the fake has
    // to do the same, because the reported status is derived from that flag.
    if (event.type === "turn_end" || event.type === "settled") {
      this.#streaming = false;
    }
    for (const listener of this.#listeners) {
      listener(event);
    }
  }

  exit(): void {
    this.#streaming = false;
    for (const listener of this.#exitListeners) {
      listener();
    }
  }
}

function factory(started: FakeSession[], options: StartOptions[] = []): AgentRuntime {
  return {
    id: "pi",
    start: async (startOptions) => {
      const session = new FakeSession();
      started.push(session);
      options.push(startOptions);
      return session;
    },
  };
}

/**
 * Waits for a session to finish booting instead of sleeping a fixed 10ms. Under
 * load the fake boot can take longer than the delay, which made this file flaky
 * (roughly one full-suite run in three).
 */
async function waitForBoot(
  manager: {
    status(id: string): string;
    subscribe(id: string, subscriber: (message: SessionStreamMessage) => void): () => void;
  },
  id: string,
): Promise<void> {
  if (manager.status(id) === "idle") return;
  await new Promise<void>((resolve, reject) => {
    const unsubscribe = manager.subscribe(id, (message) => {
      const status = message.kind === "status" ? message.status : message.kind === "snapshot" ? message.snapshot.status : undefined;
      if (status === "idle") {
        unsubscribe();
        resolve();
      } else if (status === "error") {
        unsubscribe();
        reject(new Error(`session ${id} failed to boot`));
      }
    });
  });
}

async function waitForStatus(
  manager: InstanceType<typeof LiveSessions>,
  id: string,
  expected: string,
): Promise<void> {
  if (manager.status(id) === expected) return;
  await new Promise<void>((resolve) => {
    const unsubscribe = manager.subscribe(id, (message) => {
      const status = message.kind === "status" ? message.status : message.kind === "snapshot" ? message.snapshot.status : undefined;
      if (status === expected) {
        unsubscribe();
        resolve();
      }
    });
  });
}

function recordFor(id: string): SessionRecord {
  const now = new Date().toISOString();
  return { id, title: id, group: "", cwd: tmpdir(), tool: "pi", createdAt: now, updatedAt: now };
}

/** A session's row in the registry, as a restarted gateway would read it. */
async function stored(id: string): Promise<SessionRecord | undefined> {
  return (await readRegistry()).find((session) => session.id === id);
}

/** What the manager itself holds for a session: its status and unread mark. */
function managerView(manager: InstanceType<typeof LiveSessions>, id: string): SessionStatusUpdate | undefined {
  const { statuses, unsubscribe } = manager.watchStatuses(() => {});
  unsubscribe();
  return statuses.find((entry) => entry.id === id);
}

/** Waits until a session's registry row passes `done`; a timeout shows the row and the manager's view. */
function waitForStored(
  manager: InstanceType<typeof LiveSessions>,
  id: string,
  label: string,
  done: (record: SessionRecord | undefined) => boolean,
): Promise<boolean> {
  return waitFor(label, async () => done(await stored(id)), {
    state: async () => ({ registry: await stored(id), manager: managerView(manager, id) }),
  });
}

/**
 * The real registry, whose writes can be acknowledged late: each one is in the
 * file, but its caller hears back only when the test says so, as on a busy
 * machine. Later writes go on meanwhile, in order.
 */
function lateRegistry() {
  let holding = false;
  const waiting: Array<() => void> = [];
  const update: typeof updateRegistry = async (mutate) => {
    const sessions = await updateRegistry(mutate);
    if (holding) await new Promise<void>((resolve) => waiting.push(resolve));
    return sessions;
  };
  // What a caller does once it hears back is promise callbacks, all run before the next macrotask.
  const resumed = () => new Promise((resolve) => setImmediate(resolve));
  return {
    update,
    /** Holds back the acknowledgement of every write from now on. */
    hold: () => { holding = true; },
    /** Writes in the file whose callers have not heard back yet. */
    get waiting(): number { return waiting.length; },
    /** Acknowledges the oldest write held back; resolves once its caller has resumed. */
    async acknowledgeOldest(): Promise<void> {
      waiting.shift()?.();
      await resumed();
    },
    async acknowledgeAll(): Promise<void> {
      holding = false;
      for (const resolve of waiting.splice(0)) resolve();
      await resumed();
    },
  };
}

test("a settled turn hands its final transcript to the progress refresher, without holding the settle", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const seen: { id: string; transcript: readonly TranscriptEntry[] }[] = [];
  manager.setProgressRefresh((id, transcript) => { seen.push({ id, transcript }); });
  const id = `progress-${crypto.randomUUID()}`;
  manager.ensure(recordFor(id));
  await waitForBoot(manager, id);
  started[0]!.history = [{ kind: "message", role: "user", text: "Fix the build" }, { kind: "message", role: "assistant", text: "Found it" }];
  started[0]!.emit({ type: "settled" });
  await waitFor("the settled transcript", () => seen.length === 1);
  assert.deepEqual(seen[0], {
    id,
    transcript: [
      { kind: "message", role: "user", text: "Fix the build" },
      { kind: "message", role: "assistant", text: "Found it" },
    ],
  });
  manager.disposeAll();
});

test("a card written outside the run reaches every status subscriber", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const updates: SessionStatusUpdate[] = [];
  const watching = manager.watchStatuses((update) => updates.push(update));
  const id = `card-${crypto.randomUUID()}`;
  manager.ensure(recordFor(id));
  await waitForBoot(manager, id);
  updates.length = 0;
  const card = { markdown: "Halfway through", steps: [{ step: "Ship it", status: "in_progress" as const }] };
  manager.publishProgress(id, card);
  assert.deepEqual(updates.at(-1), { id, status: "idle", progress: card });
  manager.publishProgress("cold", card);
  assert.equal(updates.length, 1, "a session this gateway does not hold has no browser to tell");
  watching.unsubscribe();
  manager.disposeAll();
});

test("tool inspection never boots cold sessions and marks unsupported runtimes honestly", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  assert.deepEqual(await manager.inspect("cold"), { status: "cold" });
  assert.equal(started.length, 0);
  manager.ensure(recordFor("inspect"));
  await waitForBoot(manager, "inspect");
  assert.deepEqual(await manager.inspect("inspect"), { status: "unsupported" });
  const runtime = started[0]! as FakeSession & Pick<RuntimeSession, "inspect">;
  runtime.inspect = async () => ({ status: "live", backend: "sdk", version: "fixture", revision: "1", tools: [], prompt: "fixture", promptPhase: "initialized", promptSource: "fixture", diagnostics: [] });
  assert.equal((await manager.inspect("inspect")).status, "live");
  runtime.inspect = async () => { throw new Error("worker failed"); };
  await assert.rejects(manager.inspect("inspect"), /worker failed/u);
  manager.disposeAll();
});

test("a follow-up reports its queue item, which leaves the queue when HUI sends it", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("queued-id"));
  await waitForBoot(manager, "queued-id");
  await manager.prompt("queued-id", "first");
  const item = await manager.followUp("queued-id", "second");
  assert.equal(typeof item, "string");
  assert.deepEqual(manager.snapshot("queued-id").queue.items?.map((entry) => entry.id), [item]);
  const runtime = started[0]!;
  const original = runtime.prompt.bind(runtime);
  const sent = new Promise<string>((resolve) => {
    runtime.prompt = async (text, attachments) => { await original(text, attachments); resolve(text); };
  });
  runtime.emit({ type: "settled" });
  assert.equal(await sent, "second", "HUI sends it once the run settles");
  assert.equal(manager.snapshot("queued-id").queue.items, undefined, "and it left the queue");
  manager.disposeAll();
});

test("a queued follow-up tells the browser its attachments' names and kinds, never their bytes or paths", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const frames: SessionStreamMessage[] = [];
  manager.ensure(recordFor("queued-attachments"));
  await waitForBoot(manager, "queued-attachments");
  await manager.prompt("queued-attachments", "first");
  manager.subscribe("queued-attachments", (message) => frames.push(message));

  await manager.followUp("queued-attachments", "look at these", [
    { kind: "image", mimeType: "image/png", dataBase64: "iVBORw0KGgo=", name: "shot.png" },
    { kind: "file", path: "/tmp/hui/notes.pdf", name: "notes.pdf" },
  ]);

  assert.deepEqual(manager.snapshot("queued-attachments").queue.items?.[0]?.attachments, [
    { name: "shot.png", kind: "image", mimeType: "image/png" },
    { name: "notes.pdf", kind: "file" },
  ]);
  // A queue_update goes out on every queue change, so whatever it carries reaches every open browser.
  const updates = frames.filter((message) => message.kind === "event" && message.event.type === "queue_update");
  assert.ok(updates.length > 0, "the queue change is announced");
  assert.doesNotMatch(JSON.stringify(updates), /iVBORw0KGgo=|dataBase64|\/tmp\/hui/u, "no bytes and no path leave the gateway");
  manager.disposeAll();
});

test("the drain hands a queued follow-up's image bytes and file path to the runtime", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("queued-drain"));
  await waitForBoot(manager, "queued-drain");
  await manager.prompt("queued-drain", "first");
  const attachments: readonly PromptAttachment[] = [
    { kind: "image", mimeType: "image/png", dataBase64: "iVBORw0KGgo=", name: "shot.png" },
    { kind: "file", path: "/tmp/hui/notes.pdf", name: "notes.pdf" },
  ];
  await manager.followUp("queued-drain", "look at these", attachments);

  started[0]!.emit({ type: "settled" });
  await waitFor("the queued follow-up to reach the runtime", () => (started[0]?.prompts.length ?? 0) >= 2, {
    state: () => ({ prompts: started[0]?.prompts, queue: manager.snapshot("queued-drain").queue }),
  });
  assert.equal(started[0]?.prompts.at(-1), "look at these");
  assert.deepEqual(started[0]?.attachments.at(-1), attachments, "the image's bytes and the file's path arrive intact");
  manager.disposeAll();
});

test("every session announces a prompt with a snapshot before its run, so screens show it above the reply", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const framesOf = async (record: SessionRecord): Promise<string[]> => {
    manager.ensure(record);
    await waitForBoot(manager, record.id);
    const frames: string[] = [];
    const unsubscribe = manager.subscribe(record.id, (message) => {
      if (message.kind === "status") frames.push(message.status);
      else if (message.kind === "snapshot") frames.push(`snapshot: ${message.snapshot.transcript.map((entry) => entry.kind === "message" ? `${entry.role} ${entry.text}` : entry.kind).join(" | ")}`);
    });
    await manager.prompt(record.id, "[routine: Morning] check");
    unsubscribe();
    return frames;
  };
  // Fresh ids: the registry outlives this test, and a reused id would boot into the unsettled run left here.
  assert.deepEqual(await framesOf({ ...recordFor(`bot-chat-${crypto.randomUUID()}`), bot: "bot-1" }), ["snapshot: user hello | user [routine: Morning] check", "running"],
    "every screen and terminal sees a message another client sent, before its run");
  assert.deepEqual(await framesOf(recordFor(`plain-chat-${crypto.randomUUID()}`)), ["snapshot: user hello | user [routine: Morning] check", "running"],
    "a subagent's or automation's prompt in an ordinary session too");
  manager.disposeAll();
});

test("answering a question or settling without refreshed history sends a page the session's state without its transcript", async () => {
  const { watchSessionEvents } = await import("./http/events.ts");
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor(`question-${crypto.randomUUID()}`);
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  const snapshots: string[] = [];
  const stop = watchSessionEvents(record.id, (event, data) => {
    if (event === "snapshot") snapshots.push("transcript" in (data as object) ? "with transcript" : "without transcript");
  }, manager, { slim: true, heldRevision: manager.revision(record.id) });
  started[0]!.emit({ type: "question", question: { id: "q-1", method: "input", title: "Name" } });
  await manager.respondQuestion(record.id, "q-1", { value: "Ada" });
  started[0]!.emit({ type: "question", question: { id: "q-2", method: "confirm", title: "Continue?", message: "Proceed" } });
  await manager.cancelQuestion(record.id, "q-2");
  started[0]!.emit({ type: "settled", historyRefreshed: false });
  assert.deepEqual(snapshots, ["without transcript", "without transcript", "without transcript", "without transcript"]);
  started[0]!.emit({ type: "settled" });
  assert.equal(snapshots.at(-1), "with transcript", "PI's refreshed history replaces the streamed one");
  stop();
  manager.disposeAll();
});

test("a browser's stream starts from the transcript it holds: nothing again, or only what happened since; scripts get whole snapshots", async () => {
  const { watchSessionEvents } = await import("./http/events.ts");
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor(`held-${crypto.randomUUID()}`);
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  const opened = manager.revision(record.id);
  const watch = (options: { slim?: boolean; heldRevision?: number }) => {
    const frames: string[] = [];
    const stop = watchSessionEvents(record.id, (event, data) => {
      frames.push(event === "snapshot" ? ("transcript" in (data as object) ? "snapshot" : "snapshot without transcript")
        : event === "event" ? (data as RuntimeEvent).type : event);
    }, manager, options);
    return { frames, stop };
  };
  const browser = watch({ slim: true, heldRevision: opened });
  const script = watch({});
  manager.notifySnapshot(record.id);
  assert.deepEqual(browser.frames, ["snapshot without transcript", "snapshot without transcript"]);
  assert.deepEqual(script.frames, ["snapshot", "snapshot"]);
  started[0]!.emit({ type: "text", delta: "Working on it" });
  started[0]!.emit({ type: "tool_start", id: "build", name: "bash" });
  started[0]!.emit({ type: "tool_update", id: "build", name: "bash", output: "compiling" });
  started[0]!.emit({ type: "tool_update", id: "build", name: "bash", output: "compiling\nlinking" });
  manager.notifySnapshot(record.id);
  const late = watch({ slim: true, heldRevision: opened });
  assert.deepEqual(late.frames, ["text", "tool_start", "tool_update", "snapshot without transcript"],
    "what changed since the open, in order, without what a later frame replaces");
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61_000);
  started[0]!.emit({ type: "text", delta: " still" });
  clock.mockRestore();
  const slow = watch({ slim: true, heldRevision: opened });
  assert.deepEqual(slow.frames, ["snapshot"], "frames from more than a minute ago are gone, so the whole snapshot comes");
  await manager.prompt(record.id, "Next step");
  const stale = watch({ slim: true, heldRevision: opened });
  assert.deepEqual(stale.frames, ["snapshot"], "a revision from before a new transcript gets the whole one");
  for (const watcher of [browser, script, late, slow, stale]) watcher.stop();
  manager.disposeAll();
});

test("a browser that attaches after the settle starts from the session's latest model request", async () => {
  const { watchSessionEvents } = await import("./http/events.ts");
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor(`metric-${crypto.randomUUID()}`);
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  const opened = manager.revision(record.id);
  const snapshotOf = (heldRevision?: number) => {
    const snapshots: SessionSnapshot[] = [];
    const stop = watchSessionEvents(record.id, (event, data) => {
      if (event === "snapshot") snapshots.push(data as SessionSnapshot);
    }, manager, { slim: true, heldRevision });
    stop();
    return snapshots;
  };
  assert.equal(snapshotOf(opened).length, 1, "the open paint is a whole snapshot");
  assert.equal("modelMetric" in snapshotOf(opened)[0]!, false, "a session with no completed request carries no sample, not an empty one");
  const metric = {
    at: Date.now(), provider: "anthropic", model: "sonnet", status: "ok" as const, inputTokens: 2, outputTokens: 1,
    ttftMs: 110, durationMs: 500, generationMs: 500, tokensPerSecond: 2,
  };
  await manager.prompt(record.id, "Count to two");
  // The request is measured while no browser is attached, then the settle broadcasts the whole transcript. That
  // snapshot is not kept as a recent message, so a page asking to replay from its older open gets a fresh one.
  started[0]!.emit({ type: "model_metric", metric });
  started[0]!.emit({ type: "settled", historyRefreshed: true });
  const [attached] = snapshotOf(opened);
  assert.ok(attached?.transcript, "the page starts from a fresh whole snapshot");
  assert.equal(attached?.modelMetric?.ttftMs, 110, "the frame it starts from carries the session's last request");
  assert.deepEqual(attached?.modelMetric, metric, "the sample is the one the run measured");
  manager.disposeAll();
});

test("restart boots an idle session again from a new record and keeps its listeners", async () => {
  const started: FakeSession[] = [];
  const options: StartOptions[] = [];
  const manager = new LiveSessions(factory(started, options));
  const record = recordFor("moved");
  manager.ensure(record);
  await waitForBoot(manager, "moved");
  const seen: string[] = [];
  manager.subscribe("moved", (message) => {
    if (message.kind === "status") seen.push(message.status);
    else if (message.kind === "snapshot") seen.push(`snapshot:${message.snapshot.status}`);
  });
  await manager.restart({ ...record, cwd: "/srv/elsewhere" });
  assert.equal(started.length, 2);
  assert.equal(started[0]!.disposed, true);
  assert.equal(options[1]!.cwd, "/srv/elsewhere");
  assert.equal(manager.status("moved"), "idle");
  assert.deepEqual(seen, ["starting", "snapshot:idle"], "listeners see the restart and the fresh snapshot");
  await manager.prompt("moved", "work");
  await assert.rejects(manager.restart(record), SessionBusyError);
  await manager.restart(recordFor("cold"));
  assert.equal(started.length, 2, "a cold session has nothing to restart");
  manager.disposeAll();
});

test("a session reports starting at once and becomes idle when pi is up", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("boot");
  const seen: SessionStreamMessage[] = [];

  assert.equal(manager.isLive("boot"), false);
  manager.ensure(record);
  assert.equal(manager.isLive("boot"), true);
  assert.equal(manager.status("boot"), "starting", "the reply must not wait for the boot");

  manager.subscribe("boot", (message) => seen.push(message));
  // A second open must reuse the runtime rather than spawn another pi.
  manager.ensure(record);
  await waitForBoot(manager, "boot");

  assert.equal(started.length, 1);
  assert.equal(manager.status("boot"), "idle");
  assert.equal(manager.hasRuntime("boot"), true);
  assert.equal(manager.runtimeTelemetry().get("boot")?.pid, 4242);
  assert.ok((manager.runtimeTelemetry().get("boot")?.bootDurationMs ?? -1) >= 0);
  assert.deepEqual(manager.transcript("boot"), [{ kind: "message", role: "user", text: "hello" }]);
  assert.deepEqual(
    seen.map((message) => message.kind),
    ["snapshot"],
  );
  assert.equal(seen[0]?.kind === "snapshot" ? seen[0].snapshot.status : undefined, "idle");

  const stored = (await readRegistry()).find((session) => session.id === "boot");
  assert.equal(stored?.piSessionFile, "/tmp/hui-live.jsonl");
});

test("runtime telemetry is ephemeral and disappears when the runtime closes", async () => {
  const manager = new LiveSessions(factory([]));
  manager.ensure(recordFor("metrics"));
  assert.deepEqual(manager.runtimeTelemetry().get("metrics"), { active: true });
  await waitForBoot(manager, "metrics");
  assert.equal(manager.runtimeTelemetry().get("metrics")?.pid, 4242);
  manager.close("metrics");
  assert.equal(manager.runtimeTelemetry().has("metrics"), false);
});

test("clearing replaces PI context in place, persists its new identity, and rejects active work", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const seen: SessionStreamMessage[] = [];
  manager.ensure(recordFor("clear"));
  manager.subscribe("clear", (message) => seen.push(message));
  await waitForBoot(manager, "clear");

  await manager.prompt("clear", "still working");
  await assert.rejects(() => manager.clear("clear"), SessionBusyError);
  started[0]!.emit({ type: "settled" });

  let releaseClear!: () => void;
  started[0]!.clearGate = new Promise<void>((resolve) => { releaseClear = resolve; });
  const clearing = manager.clear("clear");
  await assert.rejects(() => manager.prompt("clear", "racing prompt"), SessionBusyError);
  releaseClear();
  const snapshot = await clearing;
  assert.equal(started[0]!.clears, 1);
  assert.deepEqual(snapshot.transcript, []);
  assert.equal(snapshot.status, "idle");
  assert.deepEqual(manager.transcript("clear"), []);
  assert.equal(
    seen.filter((message) => message.kind === "snapshot").at(-1)?.kind,
    "snapshot",
  );
  const stored = (await readRegistry()).find((session) => session.id === "clear");
  assert.equal(stored?.piSessionFile, "/tmp/hui-cleared-1.jsonl");
  assert.equal(stored?.id, "clear", "HUI keeps the same registry row");
  manager.disposeAll();
});

test("reloading keeps the PI session, holds off prompts meanwhile, and rejects active work", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("reload"));
  await waitForBoot(manager, "reload");

  await manager.prompt("reload", "still working");
  await assert.rejects(() => manager.reload("reload"), SessionBusyError);
  started[0]!.emit({ type: "settled" });

  let release!: () => void;
  started[0]!.reloadGate = new Promise<void>((resolve) => { release = resolve; });
  const reloading = manager.reload("reload");
  await assert.rejects(() => manager.prompt("reload", "racing prompt"), SessionBusyError);
  release();
  await reloading;
  assert.equal(started[0]!.reloads, 1);
  assert.equal(started.length, 1, "no new runtime is spawned");
  assert.equal(manager.snapshot("reload").status, "idle");
  manager.disposeAll();
});

test("one lifecycle subscriber receives tagged status for concurrent sessions", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const updates: Array<{ id: string; status: string }> = [];
  const watched = manager.watchStatuses((update) => updates.push(update));

  assert.deepEqual(watched.statuses, []);
  manager.ensure(recordFor("parallel-a"));
  manager.ensure(recordFor("parallel-b"));
  await Promise.all([
    waitForBoot(manager, "parallel-a"),
    waitForBoot(manager, "parallel-b"),
  ]);

  assert.deepEqual(
    updates.slice(0, 4),
    [
      { id: "parallel-a", status: "starting" },
      { id: "parallel-b", status: "starting" },
      { id: "parallel-a", status: "idle" },
      { id: "parallel-b", status: "idle" },
    ],
  );

  await manager.prompt("parallel-a", "first task");
  await manager.prompt("parallel-b", "second task");
  assert.equal(manager.status("parallel-a"), "running");
  assert.equal(manager.status("parallel-b"), "running");
  assert.deepEqual(updates.slice(-2), [
    { id: "parallel-a", status: "running" },
    { id: "parallel-b", status: "running" },
  ]);

  started[0]?.emit({ type: "settled" });
  assert.deepEqual(updates.at(-1), { id: "parallel-a", status: "idle" });
  assert.equal(manager.status("parallel-b"), "running");
  const current = manager.watchStatuses(() => {});
  assert.deepEqual(
    current.statuses,
    [
      { id: "parallel-a", status: "idle" },
      { id: "parallel-b", status: "running" },
    ],
  );
  current.unsubscribe();
  watched.unsubscribe();
  manager.disposeAll();
});

test("a prompt flips running and idle, and a second one while streaming is refused", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("prompt");
  manager.ensure(record);
  await waitForBoot(manager, "prompt");

  await manager.prompt("prompt", "do the thing");
  assert.equal(started[0]?.prompts.at(-1), "do the thing");
  assert.ok((await readRegistry()).find((session) => session.id === "prompt")?.runStartedAt);
  assert.equal((await readRegistry()).find((session) => session.id === "prompt")?.runPrompt, "do the thing");

  started[0]?.emit({ type: "turn_start" });
  assert.equal(manager.status("prompt"), "running");
  await assert.rejects(() => manager.prompt("prompt", "again"), SessionBusyError);

  started[0]?.emit({ type: "settled" });
  assert.equal(manager.status("prompt"), "idle");
  await waitForStored(manager, "prompt", "the run marker to be cleared", (record) => !record?.runStartedAt);
});

test("a gateway restart automatically continues the journaled request", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("interrupted"));
  await waitForBoot(manager, "interrupted");

  await manager.prompt("interrupted", "long task");
  manager.disposeAll();

  const durable = (await readRegistry()).find((session) => session.id === "interrupted");
  assert.ok(durable?.runStartedAt, "the unfinished marker survives gateway shutdown");
  assert.equal(durable?.runPrompt, "long task");
  const resumed: FakeSession[] = [];
  const replacement = new LiveSessions(factory(resumed));
  replacement.ensure(durable!);
  await waitForStatus(replacement, "interrupted", "running");
  await waitFor("the recovery prompt", () => resumed[0]?.prompts.length, {
    state: () => ({ status: replacement.status("interrupted"), prompts: resumed[0]?.prompts }),
  });
  assert.match(resumed[0]?.prompts.at(-1) ?? "", /long task/u);
  assert.equal((await readRegistry()).find((session) => session.id === "interrupted")?.runRecoveryAttempts, 1);
});

test("a runtime that resumes its own runs is never replayed after a restart", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions({
    id: "durable",
    start: async () => {
      const session = Object.assign(new FakeSession(), { resumesInterruptedRuns: true });
      started.push(session);
      return session;
    },
  });
  manager.ensure({
    ...recordFor("self-resuming"),
    tool: "durable",
    runStartedAt: "2026-09-24T12:00:00.000Z",
    runPrompt: "the original task",
  });
  await waitForBoot(manager, "self-resuming");
  await waitForStored(manager, "self-resuming", "the run marker to be cleared", (record) => !record?.runStartedAt);
  assert.deepEqual(started[0]?.prompts, [], "no recovery prompt is sent");
  const record = (await readRegistry()).find((session) => session.id === "self-resuming");
  assert.equal(record?.runPrompt, undefined);
  assert.equal(record?.runRecoveryAttempts, undefined);
});

test("only work a restart would lose blocks an ordinary gateway stop", async () => {
  const counts = (manager: InstanceType<typeof LiveSessions>) =>
    [manager.activeWorkCount, manager.resumableWorkCount, manager.blockingWorkCount];
  const resuming: FakeSession[] = [];
  const durable = new LiveSessions({
    id: "durable",
    start: async () => {
      const session = Object.assign(new FakeSession(), { resumesInterruptedRuns: true });
      resuming.push(session);
      return session;
    },
  });
  durable.ensure({ ...recordFor("resumable-run"), tool: "durable" });
  assert.deepEqual(counts(durable), [1, 0, 1], "a booting runtime holds nothing it could resume yet");
  await waitForBoot(durable, "resumable-run");
  assert.deepEqual(counts(durable), [0, 0, 0]);
  const submitted = durable.prompt("resumable-run", "long task");
  assert.deepEqual(counts(durable), [1, 0, 1], "a prompt the runtime has not accepted yet exists only here");
  await submitted;
  resuming[0]?.emit({ type: "turn_start" });
  assert.equal(durable.status("resumable-run"), "running");
  assert.deepEqual(counts(durable), [1, 1, 0], "the runtime continues this run after a restart");
  await durable.followUp("resumable-run", "then summarize");
  assert.deepEqual(counts(durable), [1, 0, 1], "a follow-up held only in this process blocks");
  durable.disposeAll();

  const started: FakeSession[] = [];
  const pi = new LiveSessions(factory(started));
  pi.ensure(recordFor("interruptible-run"));
  await waitForBoot(pi, "interruptible-run");
  await pi.prompt("interruptible-run", "long task");
  started[0]?.emit({ type: "turn_start" });
  assert.deepEqual(counts(pi), [1, 0, 1], "a runtime that cannot resume its run blocks");
  pi.disposeAll();
});

test("manual continuation remains available after automatic recovery is exhausted", async () => {  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure({
    ...recordFor("continue-interrupted"),
    runStartedAt: "2026-09-24T12:00:00.000Z",
    runPrompt: "finish the original task",
    runRecoveryAttempts: 3,
  });
  await waitForBoot(manager, "continue-interrupted");
  assert.deepEqual(started[0]?.prompts, []);

  await manager.continueInterrupted("continue-interrupted");
  assert.match(started[0]?.prompts.at(-1) ?? "", /finish the original task/);
  const durable = (await readRegistry()).find((session) => session.id === "continue-interrupted");
  assert.equal(durable?.runPrompt, "finish the original task");
  assert.equal(durable?.runRecoveryAttempts, undefined);
});

test("a run end is announced once nothing else will run, and is failed when it ends in an error or its runtime exits mid-turn", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const ends: import("./sessions/live-sessions.ts").RunEnd[] = [];
  manager.watchRunEnds((end) => ends.push(end));
  const id = `run-ends-${crypto.randomUUID()}`;
  manager.ensure(recordFor(id));
  await waitForBoot(manager, id);
  const runtime = started[0]!;
  await manager.prompt(id, "first");
  await manager.followUp(id, "second");
  runtime.emit({ type: "settled" });
  await waitFor("the queued message to start", () => runtime.prompts.at(-1) === "second");
  assert.deepEqual(ends, [], "not between a run and its queued message");
  runtime.emit({ type: "settled" });
  await waitFor("the run to end", () => ends.length === 1, { state: () => ends });
  const endList = ends as import("./sessions/live-sessions.ts").RunEnd[];
  assert.deepEqual(
    endList.map(({ id: sid, failed, prompt, reason }) => ({ id: sid, failed, prompt, reason })),
    [{ id, failed: false, prompt: "second", reason: "settled" }],
  );
  assert.ok(endList[0]!.runToken && endList[0]!.runToken.startsWith("r:"));

  runtime.history = [...runtime.history, { kind: "error", message: "provider failed" }];
  await manager.prompt(id, "third");
  runtime.emit({ type: "settled" });
  await waitFor("the failed run to end", () => ends.length === 2);
  assert.deepEqual(
    { id: endList[1]!.id, failed: endList[1]!.failed, prompt: endList[1]!.prompt, reason: endList[1]!.reason },
    { id, failed: true, prompt: "third", reason: "settled" },
  );

  await manager.prompt(id, "fourth");
  runtime.exit();
  assert.deepEqual(
    { id: endList[2]!.id, failed: endList[2]!.failed, prompt: endList[2]!.prompt, reason: endList[2]!.reason },
    { id, failed: true, prompt: "fourth", reason: "exited" },
  );
  assert.equal(ends.length, 3);
  manager.disposeAll();
});

test("a run end names the message that started its run, through recoveries and subagent results, and Stop announces a stopped end", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const ends: import("./sessions/live-sessions.ts").RunEnd[] = [];
  manager.watchRunEnds((end) => ends.push(end));
  manager.ensure({ ...recordFor("origins"), runPrompt: "[trigger: PR merged · #7] check it" });
  await waitForBoot(manager, "origins");
  const runtime = started[0]!;
  runtime.emit({ type: "settled" });
  await waitFor("the resumed run to end", () => ends.length === 1);

  await manager.prompt("origins", "[routine: Digest] summarize");
  runtime.emit({ type: "settled" });
  await waitFor("the routine's run to end", () => ends.length === 2);
  await manager.prompt("origins", "[HUI subagent completion event]\nchild done");
  runtime.emit({ type: "settled" });
  await waitFor("the run its subagent continued to end", () => ends.length === 3);
  await manager.prompt("origins", "HUI restarted while this ran. Continue: [from @grace] deploy", undefined, "[from @grace] deploy");
  runtime.emit({ type: "settled" });
  await waitFor("the recovered run to end", () => ends.length === 4);
  assert.deepEqual(ends.map(({ prompt }) => prompt), [
    "[trigger: PR merged · #7] check it", "[routine: Digest] summarize", "[routine: Digest] summarize", "[from @grace] deploy",
  ]);

  await manager.prompt("origins", "stop me");
  await manager.abort("origins");
  runtime.emit({ type: "settled" });
  await waitFor("the stopped run to announce its end", () => ends.length === 5, { state: () => ends });
  assert.deepEqual(
    { id: ends[4]!.id, failed: ends[4]!.failed, prompt: ends[4]!.prompt, reason: ends[4]!.reason, stopped: ends[4]!.stopped, cancelled: ends[4]!.cancelled },
    { id: "origins", failed: false, prompt: "stop me", reason: "settled", stopped: true, cancelled: undefined },
    "the stopped run announces a stopped end, not a failure",
  );
  await manager.prompt("origins", "fails after the stop");
  runtime.emit({ type: "error", message: "provider failed" });
  runtime.emit({ type: "settled" });
  await waitFor("the failed run to end", () => ends.length === 6, { state: () => ends });
  assert.deepEqual(
    { id: ends[5]!.id, failed: ends[5]!.failed, prompt: ends[5]!.prompt, reason: ends[5]!.reason, stopped: ends[5]!.stopped, error: ends[5]!.error },
    { id: "origins", failed: true, prompt: "fails after the stop", reason: "settled", stopped: undefined, error: "provider failed" },
    "an error the history drops still fails the run and names its error",
  );
  manager.disposeAll();
});

test("a tracked follow-up to a busy session goes to its runtime's own inbox, while an idle session is prompted", async () => {
  // The two paths the Factory session port chooses between when it delivers a stage brief: `prompt` refuses a session
  // whose run is in flight, and a tracked `followUp` queues behind that run in the runtime's own durable inbox.
  const tracked: Array<{ text: string; requestId: string | undefined }> = [];
  const started: FakeSession[] = [];
  const manager = new LiveSessions({
    id: "durable",
    start: async () => {
      const session = Object.assign(new FakeSession(), {
        followUp: async (text: string, _attachments?: readonly PromptAttachment[], options?: { requestId: string }) => {
          tracked.push({ text, requestId: options?.requestId });
        },
        waitForTrackedPrompt: async () => ({}),
        cancelTrackedPrompt: async () => undefined,
      });
      started.push(session);
      return session;
    },
  });
  const id = "factory-brief-target";
  manager.ensure({ ...recordFor(id), tool: "durable" });
  await waitForBoot(manager, id);
  assert.equal(manager.supportsTrackedPrompts(id), true, "the runtime takes tracked inputs, so the port takes this path");

  // Idle: the brief runs now, under its own tracked request id.
  await manager.prompt(id, "first brief", undefined, "first brief", { requestId: "factory-brief-1" });
  assert.equal(started[0]!.prompts[0], "first brief");
  assert.equal(manager.status(id), "running");

  // Busy: the prompt is refused, which is why the port falls back to a tracked follow-up.
  await assert.rejects(() => manager.prompt(id, "second brief"), SessionBusyError);
  assert.equal(started[0]!.prompts.includes("second brief"), false, "the refused brief never started a run");
  const item = await manager.followUp(id, "second brief", undefined, { requestId: "factory-brief-2" });
  assert.equal(item, undefined, "the runtime queued it itself, so HUI's editable queue holds nothing");
  assert.deepEqual(tracked, [{ text: "second brief", requestId: "factory-brief-2" }], "the brief reached the runtime's tracked inbox");
  assert.equal(manager.snapshot(id).queue.items, undefined, "no ephemeral queue item was created for it");
  manager.disposeAll();
});

test("deliver runs the text now on an idle conversation and queues it behind a run in flight", async () => {
  // What the Factory session port asks for when it delivers a stage brief: the leader that called a verdict tool from
  // inside its own turn must take the next brief queued behind that turn instead of refusing it.
  const tracked: Array<{ text: string; requestId: string | undefined }> = [];
  const started: FakeSession[] = [];
  const manager = new LiveSessions({
    id: "durable",
    start: async () => {
      const session = Object.assign(new FakeSession(), {
        followUp: async (text: string, _attachments?: readonly PromptAttachment[], options?: { requestId: string }) => {
          tracked.push({ text, requestId: options?.requestId });
        },
        waitForTrackedPrompt: async () => ({}),
        cancelTrackedPrompt: async () => undefined,
      });
      started.push(session);
      return session;
    },
  });
  const id = "factory-deliver-target";
  manager.ensure({ ...recordFor(id), tool: "durable" });
  await waitForBoot(manager, id);

  assert.equal(await manager.deliver(id, "first brief", { requestId: "factory-brief-1" }), "sent");
  assert.equal(started[0]!.prompts[0], "first brief", "an idle conversation runs the brief at once");
  assert.equal(manager.status(id), "running");

  assert.equal(await manager.deliver(id, "second brief", { requestId: "factory-brief-2" }), "queued");
  assert.deepEqual(tracked, [{ text: "second brief", requestId: "factory-brief-2" }], "the busy delivery went to the runtime's tracked inbox");
  assert.equal(started[0]!.prompts.includes("second brief"), false, "it never started a second run on top of the first");
  assert.equal(manager.snapshot(id).queue.items, undefined, "no ephemeral queue item was created for it");
  manager.disposeAll();
});

test("deliver queues behind an apparently idle session whose runtime rejected the prompt as busy", async () => {
  // The status read says idle while the runtime's own conversation is busy: the delivery must fall back to the
  // runtime's tracked inbox instead of escaping as a raw runtime error.
  const tracked: Array<{ text: string; requestId: string | undefined }> = [];
  const started: FakeSession[] = [];
  const manager = new LiveSessions({
    id: "durable",
    start: async () => {
      const session = Object.assign(new FakeSession(), {
        prompt: async () => { throw new RuntimeBusyError("Conversation 7 is busy."); },
        followUp: async (text: string, _attachments?: readonly PromptAttachment[], options?: { requestId: string }) => {
          tracked.push({ text, requestId: options?.requestId });
        },
        waitForTrackedPrompt: async () => ({}),
        cancelTrackedPrompt: async () => undefined,
      });
      started.push(session);
      return session;
    },
  });
  const id = "factory-deliver-busy-runtime";
  manager.ensure({ ...recordFor(id), tool: "durable" });
  await waitForBoot(manager, id);

  assert.equal(await manager.deliver(id, "the brief", { requestId: "r1" }), "queued");
  assert.deepEqual(tracked, [{ text: "the brief", requestId: "r1" }], "the busy runtime queued the brief in its own inbox");
  assert.deepEqual(started[0]!.prompts, [], "no prompt started a run on top of the busy conversation");
  assert.equal(manager.status(id), "idle");
  assert.equal(manager.snapshot(id).queue.items, undefined, "no ephemeral queue item was created for it");

  // A direct prompt on such a runtime reports the same refusal a busy session does, not the raw runtime error.
  await assert.rejects(() => manager.prompt(id, "the brief"), SessionBusyError);
  await assert.rejects(() => manager.prompt(id, "the brief"), (error: unknown) => error instanceof SessionBusyError && !(error instanceof RuntimeBusyError));
  manager.disposeAll();
});

test("deliver queues behind a conversation waiting on a question, and refuses one whose runtime is gone", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const waitingId = `deliver-waiting-${crypto.randomUUID()}`;
  manager.ensure(recordFor(waitingId));
  await waitForBoot(manager, waitingId);
  started[0]!.emit({ type: "question", question: { id: "q-1", method: "input", title: "Name" } });
  assert.equal(manager.status(waitingId), "waiting");
  assert.equal(await manager.deliver(waitingId, "the brief"), "queued", "a conversation waiting on the operator takes the text behind its turn");
  assert.deepEqual(manager.snapshot(waitingId).queue.items?.map((item) => item.text), ["the brief"], "the text waits in HUI's queue");
  manager.disposeAll();

  // A boot that failed leaves no runtime for anything to reach.
  const failed = new LiveSessions({
    id: "pi",
    start: async () => {
      throw new Error("400 validation failed for this model");
    },
  });
  const failedId = "deliver-boot-failed";
  failed.ensure(recordFor(failedId));
  await waitForStatus(failed, failedId, "error");
  await assert.rejects(() => failed.deliver(failedId, "the brief"), SessionBusyError);
  failed.disposeAll();

  // A worker this gateway lost the connection to has no runtime either.
  const worker = scriptedWorker();
  const lostId = "deliver-disconnected";
  const remote = new LiveSessions(factory([]));
  remote.ensure({ ...recordFor(lostId), worker: "w" });
  await waitForBoot(remote, lostId);
  worker.lose(false);
  await waitForStatus(remote, lostId, "disconnected");
  await assert.rejects(() => remote.deliver(lostId, "the brief"), SessionBusyError);
  remote.disposeAll();
});

test("continue after a failed answer uses prompt-free continueRun when supported and restates only on legacy runtimes", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("continue-failed"));
  await waitForBoot(manager, "continue-failed");
  started[0]!.history = [
    { kind: "message", role: "user", text: "Use pup" },
    { kind: "message", role: "assistant", text: "Searching the pipelines" },
    { kind: "error", message: "API key auth failed for provider ai-gw-logical" },
  ];
  started[0]!.emit({ type: "history" });

  await manager.continueInterrupted("continue-failed");
  assert.equal(started[0]!.continuations, 1, "resumes prompt-free via continueRun without polluting context");
  assert.deepEqual(started[0]!.prompts, [], "no synthetic user message is appended");
  started[0]!.emit({ type: "settled" });

  // Legacy runtime without continueRun still falls back to restating the original request.
  (started[0]! as Partial<RuntimeSession>).continueRun = undefined;
  await manager.continueInterrupted("continue-failed");
  assert.equal(
    started[0]!.prompts.at(-1),
    "The previous run was interrupted while handling this request:\n\nUse pup\n\nReview the latest transcript and workspace state, finish the unfinished task, and avoid repeating work that is already complete.",
  );
  const stored = (await readRegistry()).find((session) => session.id === "continue-failed");
  assert.equal(stored?.runPrompt, "Use pup");
  started[0]!.emit({ type: "settled" });
  await waitForStored(manager, "continue-failed", "the run marker to be cleared", (record) => !record?.runStartedAt);
  manager.disposeAll();
});

test("a session whose run failed before this gateway started retries when it opens", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started), undefined, undefined, [0]);
  manager.ensure({ ...recordFor("restart-retry"), runFailedAt: new Date().toISOString() });
  await waitForBoot(manager, "restart-retry");
  const runtime = started[0]!;
  runtime.history = [
    { kind: "message", role: "user", text: "Use pup" },
    { kind: "message", role: "assistant", text: "" },
  ];
  runtime.emit({ type: "history" });
  await waitFor("the failed run to retry itself", () => runtime.prompts.length === 1);
  assert.equal(
    runtime.prompts[0],
    "The previous run was interrupted while handling this request:\n\nUse pup\n\nReview the latest transcript and workspace state, finish the unfinished task, and avoid repeating work that is already complete.",
  );
  const retried = (await readRegistry()).find((session) => session.id === "restart-retry");
  assert.equal(retried?.runFailedAt, undefined, "the retry clears the recorded failure");
  runtime.history = [...runtime.history, { kind: "message", role: "assistant", text: "done" }];
  runtime.emit({ type: "settled" });
  manager.disposeAll();
});

test("a run that ends on a dropped connection retries itself, and one that ends on a refusal waits for the operator", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started), undefined, undefined, [0]);
  manager.ensure(recordFor("auto-resume"));
  await waitForBoot(manager, "auto-resume");
  const runtime = started[0]!;
  await manager.prompt("auto-resume", "Use pup");
  runtime.history = [
    { kind: "message", role: "user", text: "Use pup" },
    { kind: "error", message: "fetch failed" },
  ];
  runtime.emit({ type: "settled" });
  await waitFor("the dropped run to retry itself", () => runtime.prompts.length === 2);
  assert.equal(
    runtime.prompts[1],
    "The previous run was interrupted while handling this request:\n\nUse pup\n\nReview the latest transcript and workspace state, finish the unfinished task, and avoid repeating work that is already complete.",
  );
  runtime.history = [...runtime.history, { kind: "message", role: "assistant", text: "done" }];
  runtime.emit({ type: "settled" });
  manager.disposeAll();

  const refused: FakeSession[] = [];
  const other = new LiveSessions(factory(refused), undefined, undefined, [0]);
  other.ensure(recordFor("no-auto-resume"));
  await waitForBoot(other, "no-auto-resume");
  const stuck = refused[0]!;
  await other.prompt("no-auto-resume", "Use pup");
  stuck.history = [
    { kind: "message", role: "user", text: "Use pup" },
    { kind: "error", message: "API key auth failed for provider keyed: exit 1" },
  ];
  stuck.emit({ type: "settled" });
  // A dropped run in the same manager retries on the timer a refused request must never arm: its retry prompt is the
  // proof the refused session's timer was never scheduled.
  other.ensure(recordFor("retries"));
  await waitForBoot(other, "retries");
  const retries = refused[1]!;
  await other.prompt("retries", "Use pup");
  retries.history = [
    { kind: "message", role: "user", text: "Use pup" },
    { kind: "error", message: "fetch failed" },
  ];
  retries.emit({ type: "settled" });
  await waitFor("the dropped run to retry itself", () => retries.prompts.length === 2);
  assert.deepEqual(stuck.prompts, ["Use pup"], "a refused request is not retried");
  other.disposeAll();
});

test("continue refuses a session with neither a lost run nor a failed answer", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("continue-plain"));
  await waitForBoot(manager, "continue-plain");
  await assert.rejects(() => manager.continueInterrupted("continue-plain"), /no interrupted run to continue/u);
  assert.deepEqual(started[0]!.prompts, []);
  manager.disposeAll();
});

test("settled background activity becomes unread and a reader clears it", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const updates: import("./sessions/live-sessions.ts").SessionStatusUpdate[] = [];
  manager.watchStatuses((update) => updates.push(update));
  manager.ensure(recordFor("unread"));
  await waitForBoot(manager, "unread");

  await manager.prompt("unread", "finish in background");
  started[0]?.emit({ type: "settled" });
  await waitForStored(manager, "unread", "the unread mark to be saved", (record) => record?.unread === true);
  assert.equal(updates.at(-1)?.unread, true);

  const reader = manager.watch("unread", () => {}, { reader: true });
  await waitForStored(manager, "unread", "the reader to clear the unread mark", (record) => !record?.unread);
  assert.equal(updates.at(-1)?.unread, false);

  await manager.prompt("unread", "finish while visible");
  started[0]?.emit({ type: "settled" });
  assert.equal((await readRegistry()).find((session) => session.id === "unread")?.unread, undefined);
  reader.unsubscribe();
});

test("opening a session whose unread mark is still being saved clears the mark", async () => {
  const registry = lateRegistry();
  const started: FakeSession[] = [];
  const updates: SessionStatusUpdate[] = [];
  const manager = new LiveSessions(factory(started), registry.update);
  manager.watchStatuses((update) => updates.push(update));
  manager.ensure(recordFor("unread-late"));
  await waitForBoot(manager, "unread-late");
  await manager.prompt("unread-late", "finish in background");

  // Settling unwatched queues two writes: the cleared run marker, then the
  // unread mark. Both reach the file before the manager hears back from either.
  registry.hold();
  started[0]!.emit({ type: "settled" });
  await waitForStored(manager, "unread-late", "the unread mark in the file", (record) => record?.unread === true && registry.waiting === 2);
  // The run marker's write read the registry before the mark was in it.
  await registry.acknowledgeOldest();
  assert.equal(managerView(manager, "unread-late")?.unread, true, "an older write landing does not take the mark back");

  const reader = manager.watch("unread-late", () => {}, { reader: true });
  assert.equal(updates.at(-1)?.unread, false, "opening it clears the mark at once");
  await registry.acknowledgeAll();
  await waitForStored(manager, "unread-late", "the reader's read to be saved", (record) => !record?.unread);
  assert.equal(managerView(manager, "unread-late")?.unread, undefined);
  reader.unsubscribe();
  manager.disposeAll();
});

test("a turn that settles unwatched while a read is still being saved is marked unread", async () => {
  const registry = lateRegistry();
  const started: FakeSession[] = [];
  const updates: SessionStatusUpdate[] = [];
  const manager = new LiveSessions(factory(started), registry.update);
  manager.watchStatuses((update) => updates.push(update));
  manager.ensure(recordFor("unread-missed"));
  await waitForBoot(manager, "unread-missed");
  await manager.prompt("unread-missed", "first run");
  started[0]!.emit({ type: "settled" });
  await waitForStored(manager, "unread-missed", "the first run's unread mark", (record) => record?.unread === true);
  // Every write queued so far has landed and been acknowledged.
  await updateRegistry((sessions) => sessions);

  // A write that reads the registry while the mark is still in it, then a reader's read behind it.
  registry.hold();
  const thinking = manager.setThinking("unread-missed", "high");
  await waitForStored(manager, "unread-missed", "the thinking level in the file", (record) => record?.thinking === "high" && registry.waiting === 1);
  const reader = manager.watch("unread-missed", () => {}, { reader: true });
  await waitForStored(manager, "unread-missed", "the read in the file", (record) => !record?.unread && registry.waiting === 2);
  await registry.acknowledgeOldest();
  assert.equal(managerView(manager, "unread-missed")?.unread, undefined, "an older write landing does not bring the mark back");

  // The reader leaves and another turn finishes unwatched.
  reader.unsubscribe();
  started[0]!.emit({ type: "settled" });
  await waitFor("the new unread mark to be announced", () => updates.at(-1)?.unread === true, { state: () => updates.slice(-3) });
  await registry.acknowledgeAll();
  await thinking;
  await waitForStored(manager, "unread-missed", "the new unread mark to be saved", (record) => record?.unread === true);
  manager.disposeAll();
});

test("closing the gateway waits for a settle continuation that is still running", async () => {
  const registry = lateRegistry();
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started), registry.update);
  let release!: () => void;
  const claim = new Promise<void>((resolve) => { release = resolve; });
  manager.setGoalContinuation(async () => {
    await claim;
    return undefined;
  });
  const id = `settling-${crypto.randomUUID()}`;
  manager.ensure(recordFor(id));
  await waitForBoot(manager, id);
  await manager.prompt(id, "finish in background");
  started[0]!.emit({ type: "settled" });
  await waitForStored(manager, id, "the unread mark to reach the file", (record) => record?.unread === true);

  let disposed = false;
  const disposal = manager.disposeAll().then(() => { disposed = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(disposed, false, "the disposal waits for the continuation the test still holds");

  release();
  await disposal;
  assert.equal(disposed, true, "the disposal finishes once the continuation has");
});

test("background sessions fail over stickily through ordered fallbacks without duplicating prompts, while interactive sessions switch only when requested", async () => {
  const started: FakeSession[] = [];
  const runtime = factory(started);
  const manager = new LiveSessions(runtime, undefined, async () => ({
    ...DEFAULT_SETTINGS,
    models: { primary: "openai/gpt", fallback: "anthropic/sonnet", fallbacks: ["anthropic/sonnet"], utility: "openai/tiny", thinking: "", retryAttempts: 3, routes: [] },
  }));

  // 1. Background session (subagent) fails over automatically, stickily, and prompt-free.
  let bgContinued!: () => void;
  const bgRetryAccepted = new Promise<void>((resolve) => { bgContinued = resolve; });
  manager.ensure({ ...recordFor("bg-fallback"), parentId: "parent-1" });
  await waitForBoot(manager, "bg-fallback");
  const bgSession = started[0]!;
  await bgSession.setModel("openai", "gpt");
  bgSession.switched = [];
  const origBgContinue = bgSession.continueRun!.bind(bgSession);
  bgSession.continueRun = async () => {
    await origBgContinue();
    bgContinued();
  };
  const notices: unknown[] = [];
  manager.subscribe("bg-fallback", (message) => { if (message.kind === "event" && message.event.type === "notice") notices.push(message.event); });
  await manager.prompt("bg-fallback", "keep working");
  bgSession.history = [
    { kind: "message", role: "user", text: "keep working" },
    { kind: "error", message: "provider unavailable" },
  ];
  bgSession.emit({ type: "settled" });
  await bgRetryAccepted;

  assert.deepEqual(notices, [{ type: "notice", level: "warning", message: "Switched to anthropic/sonnet after openai/gpt failed.", recovery: true }]);
  assert.deepEqual(bgSession.switched, ["anthropic/sonnet"]);
  assert.deepEqual(bgSession.prompts, ["keep working"], "no duplicate prompt sent on fallback");
  assert.equal(bgSession.continuations, 1, "continued prompt-free on fallback");
  bgSession.emit({ type: "settled" });
  assert.deepEqual(bgSession.switched, ["anthropic/sonnet"], "stays on fallback instead of reverting to the dead primary");

  // 2. Interactive session never switches silently; explicit recovery switch changes model stickily and continues prompt-free.
  manager.ensure(recordFor("interactive-fallback"));
  await waitForBoot(manager, "interactive-fallback");
  const userSession = started[1]!;
  await userSession.setModel("openai", "gpt");
  userSession.switched = [];
  await manager.prompt("interactive-fallback", "analyze this");
  userSession.history = [
    { kind: "message", role: "user", text: "analyze this" },
    { kind: "error", message: "quota reached" },
  ];
  const userEnded = new Promise<void>((resolve) => {
    manager.watchRunEnds((end) => { if (end.id === "interactive-fallback") resolve(); });
  });
  userSession.emit({ type: "settled" });
  await userEnded;
  assert.deepEqual(userSession.switched, [], "interactive session does not silently switch models");
  assert.deepEqual(userSession.prompts, ["analyze this"]);

  manager.setRecovery("interactive-fallback", {
    kind: "quota",
    phase: "paused",
    provider: "openai",
    model: "openai/gpt",
    message: "Quota reached on openai/gpt",
    suggestedFallback: "anthropic/sonnet",
  });
  assert.equal(manager.snapshot("interactive-fallback").recovery?.kind, "quota");

  await manager.handleRecoveryAction("interactive-fallback", { action: "switch", provider: "anthropic", modelId: "sonnet" });
  assert.deepEqual(userSession.switched, ["anthropic/sonnet"]);
  assert.equal(userSession.continuations, 1, "switches and continues prompt-free");
  assert.equal(manager.snapshot("interactive-fallback").recovery, undefined);
  userSession.emit({ type: "settled" });
  manager.disposeAll();
});

test("a Factory lane leader fails over like a background session", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started), undefined, async () => ({
    ...DEFAULT_SETTINGS,
    models: { primary: "openai/gpt", fallback: "anthropic/sonnet", fallbacks: ["anthropic/sonnet"], utility: "openai/tiny", thinking: "", retryAttempts: 3, routes: [] },
  }));
  manager.ensure({ ...recordFor("lane-leader-fallback"), factoryLane: "lane-1" });
  await waitForBoot(manager, "lane-leader-fallback");
  const session = started[0]!;
  await session.setModel("openai", "gpt");
  session.switched = [];
  await manager.prompt("lane-leader-fallback", "keep working");
  session.history = [
    { kind: "message", role: "user", text: "keep working" },
    { kind: "error", message: "provider unavailable" },
  ];
  session.emit({ type: "settled" });
  await waitFor("the leader to switch and continue on its fallback", () => session.switched.length === 1 && session.continuations === 1, {
    state: () => ({ switched: session.switched, continuations: session.continuations }),
  });
  assert.deepEqual(session.switched, ["anthropic/sonnet"]);
  assert.deepEqual(session.prompts, ["keep working"], "no duplicate prompt sent on fallback");
  session.emit({ type: "settled" });
  manager.disposeAll();
});

test("a primary failure whose fallback is the same model retries nothing and says nothing", async () => {
  const started: FakeSession[] = [];
  const runtime = factory(started);
  const manager = new LiveSessions(runtime, undefined, async () => ({
    ...DEFAULT_SETTINGS,
    models: { primary: "openai/gpt", fallback: "openai/gpt", fallbacks: ["openai/gpt"], utility: "openai/tiny", thinking: "", retryAttempts: 3, routes: [] },
  }));
  manager.ensure(recordFor("same-model"));
  await waitForBoot(manager, "same-model");
  const session = started[0]!;
  await session.setModel("openai", "gpt");
  session.switched = [];

  const notices: unknown[] = [];
  manager.subscribe("same-model", (message) => { if (message.kind === "event" && message.event.type === "notice") notices.push(message.event); });
  const ended = new Promise<void>((resolve) => { manager.watchRunEnds((end) => { if (end.id === "same-model") resolve(); }); });
  await manager.prompt("same-model", "keep working");
  assert.equal(manager.status("same-model"), "running", "the run is under way before the failure arrives");
  session.history = [
    { kind: "message", role: "user", text: "keep working" },
    { kind: "error", message: "provider unavailable" },
  ];
  session.emit({ type: "settled" });
  await ended;

  assert.deepEqual(notices, [], "the fallback is the primary, so there is no second model to announce");
  assert.deepEqual(session.switched, [], "nothing to switch to");
  assert.deepEqual(session.prompts, ["keep working"], "the failed turn is not sent again");
  assert.equal(manager.status("same-model"), "idle", "and the run has stopped");
});

test("the manager closes the prompt race before a runtime reports streaming", async () => {
  let accept!: () => void;
  const accepted = new Promise<void>((resolve) => {
    accept = resolve;
  });
  const listeners = new Set<(event: RuntimeEvent) => void>();
  const session: RuntimeSession = {
    sessionId: "pi-concurrent",
    sessionFile: "/tmp/pi-concurrent.jsonl",
    get isStreaming() {
      // Models the real race: the RPC prompt response can arrive before PI's
      // later `agent_start` event changes the adapter's streaming state.
      return false;
    },
    async prompt() {
      await accepted;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    transcript: () => [],
    dispose: () => {},
  };
  const manager = new LiveSessions({ id: "pi", start: async () => session });
  manager.ensure(recordFor("concurrent"));
  await waitForBoot(manager, "concurrent");

  const first = manager.prompt("concurrent", "first");
  await assert.rejects(() => manager.prompt("concurrent", "second"), SessionBusyError);
  accept();
  await first;
  // Acceptance alone must not reopen the gate: agent_start may still be queued
  // behind the RPC response.
  await assert.rejects(() => manager.prompt("concurrent", "third"), SessionBusyError);

  for (const listener of listeners) {
    listener({ type: "settled" });
  }
  await manager.prompt("concurrent", "after settlement");
});

test("a cost an extension reports outside a run reaches open browsers with the transcript they hold", async () => {
  const listeners = new Set<(event: RuntimeEvent) => void>();
  let cost: NonNullable<import("./runtimes/types.ts").RuntimeUsage["sessionCost"]> | undefined;
  const session: RuntimeSession = {
    sessionId: "pi-reported-cost",
    sessionFile: "/tmp/pi-reported-cost.jsonl",
    isStreaming: false,
    async prompt() {},
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    transcript: () => [],
    dispose: () => {},
    currentUsage: () => ({ contextTokens: 2, contextWindow: 100, percent: 2, inputTokens: 1, outputTokens: 1, costUsd: 0, ...(cost ? { sessionCost: cost } : {}) }),
  };
  const manager = new LiveSessions({ id: "pi", start: async () => session });
  manager.ensure(recordFor("reported-cost"));
  await waitForBoot(manager, "reported-cost");
  const frames: SessionStreamMessage[] = [];
  manager.watch("reported-cost", (message) => frames.push(message), { reader: true });
  assert.equal(manager.snapshot("reported-cost").usage?.sessionCost, undefined, "no report yet");

  cost = { usd: 42.5, source: "Provider bill", asOf: 1792920000000 };
  for (const listener of listeners) listener({ type: "usage" });

  const snapshot = frames.at(-1);
  assert(snapshot?.kind === "snapshot");
  assert.deepEqual(snapshot.snapshot.usage?.sessionCost, cost, "the open browser gets the reported cost");
  assert.equal(snapshot.transcriptUnchanged, true, "and keeps the transcript it already holds");
  assert.equal(snapshot.snapshot.transcript.length, 0);
});

test("a prompt during boot is refused rather than queued", async () => {
  const manager = new LiveSessions(factory([]));
  manager.ensure(recordFor("early"));
  await assert.rejects(() => manager.prompt("early", "too soon"), SessionBusyError);
});

test("a refused runtime prompt releases the manager-owned busy guard", async () => {
  let attempts = 0;
  const session: RuntimeSession = {
    sessionId: "pi-refused",
    sessionFile: "/tmp/pi-refused.jsonl",
    isStreaming: false,
    async prompt() {
      attempts += 1;
      throw new Error("runtime refused");
    },
    subscribe: () => () => {},
    transcript: () => [],
    dispose: () => {},
  };
  const manager = new LiveSessions({ id: "pi", start: async () => session });
  manager.ensure(recordFor("refused"));
  await waitForBoot(manager, "refused");

  await assert.rejects(() => manager.prompt("refused", "first"), /runtime refused/);
  assert.equal(manager.status("refused"), "idle");
  assert.deepEqual(manager.snapshot("refused").transcript, [], "the refused prompt left the conversation it was shown in");
  await assert.rejects(() => manager.prompt("refused", "retry"), /runtime refused/);
  assert.equal(attempts, 2, "the retry reached the runtime instead of being rejected as busy");
});

test("a runtime that dies marks the session error, then gets replaced on reopen", async () => {
  const started: FakeSession[] = [];
  const options: StartOptions[] = [];
  const manager = new LiveSessions(factory(started, options));
  const record = recordFor("dead");
  const seen: SessionStreamMessage[] = [];
  manager.ensure(record);
  manager.subscribe("dead", (message) => seen.push(message));
  await waitForBoot(manager, "dead");

  started[0]?.exit();
  assert.equal(manager.status("dead"), "error");
  assert.equal(manager.hasRuntime("dead"), false);
  assert.equal(seen.at(-1)?.kind, "closed");

  const durable = (await readRegistry()).find((session) => session.id === "dead");
  assert.equal(durable?.piSessionFile, "/tmp/hui-live.jsonl");
  manager.ensure(durable ?? record);
  await waitForBoot(manager, "dead");
  assert.equal(started.length, 2, "a dead runtime must not block a fresh one");
  assert.equal(options[1]?.sessionFile, "/tmp/hui-live.jsonl", "reopen must resume pi's file");
  assert.deepEqual(manager.transcript("dead"), [{ kind: "message", role: "user", text: "hello" }]);
});

test("exit retry hides the dead runtime while replacement boot is pending", async () => {
  const dead = new FakeSession();
  const recovered = new FakeSession();
  let exitDead!: () => void;
  // Keep the callback callable after unsubscribe to model an exit notification
  // that was already queued before retry attached the replacement runtime.
  dead.onExit = (listener) => {
    exitDead = listener;
    return () => {};
  };
  let releaseReplacement!: () => void;
  const replacementBoot = new Promise<RuntimeSession>((resolve) => {
    releaseReplacement = () => resolve(recovered);
  });
  let starts = 0;
  const manager = new LiveSessions({
    id: "pi",
    start: async () => {
      starts += 1;
      return starts === 1 ? dead : replacementBoot;
    },
  });
  const record = recordFor("exit-retry-boundary");
  manager.ensure(record);
  await waitForBoot(manager, record.id);

  exitDead();
  assert.equal(manager.status(record.id), "error");
  manager.ensure(record);
  assert.equal(manager.status(record.id), "starting");
  await assert.rejects(() => manager.prompt(record.id, "must wait"), SessionBusyError);
  await assert.rejects(() => manager.models(record.id), SessionBusyError);
  await assert.rejects(() => manager.setModel(record.id, "openai", "gpt"), SessionBusyError);
  await assert.rejects(() => manager.abort(record.id), SessionBusyError);
  assert.deepEqual(dead.prompts, [], "the exited runtime was never called during retry");

  releaseReplacement();
  await waitForBoot(manager, record.id);
  exitDead();
  assert.equal(manager.status(record.id), "idle", "a stale exit cannot clear the replacement");
  await manager.prompt(record.id, "replacement is live");
  assert.deepEqual(recovered.prompts, ["replacement is live"]);
});

test("closing during a slow boot disposes the child and does not resurrect the record", async () => {
  let release!: (session: FakeSession) => void;
  const boot = new Promise<FakeSession>((resolve) => {
    release = resolve;
  });
  const manager = new LiveSessions({ id: "pi", start: () => boot });
  const record = recordFor("closed-during-boot");
  manager.ensure(record);
  manager.close(record.id);

  const session = new FakeSession();
  let markDisposed!: () => void;
  const disposed = new Promise<void>((resolve) => {
    markDisposed = resolve;
  });
  session.dispose = () => {
    session.disposed = true;
    markDisposed();
  };
  release(session);
  await disposed;

  assert.equal(session.disposed, true);
  assert.equal((await readRegistry()).some((item) => item.id === record.id), false);
});

test("release defers runtime cleanup until the last browser reader leaves", async () => {
  const session = new FakeSession();
  const manager = new LiveSessions({ id: "pi", start: async () => session });
  const record = recordFor("release-after-reader");
  manager.ensure(record);
  await waitForBoot(manager, record.id);

  const watched = manager.watch(record.id, () => {}, { reader: true });
  manager.release(record.id);
  assert.equal(manager.isLive(record.id), true);
  assert.equal(session.disposed, false);

  watched.unsubscribe();
  assert.equal(manager.isLive(record.id), false);
  assert.equal(session.disposed, true);
});

test("release during a running turn keeps the runtime and its listener, and closes it once the run ends", async () => {
  const session = new FakeSession();
  let markDisposed!: () => void;
  const disposed = new Promise<void>((resolve) => { markDisposed = resolve; });
  const originalDispose = session.dispose.bind(session);
  session.dispose = () => {
    originalDispose();
    markDisposed();
  };
  const manager = new LiveSessions({ id: "pi", start: async () => session });
  const record = recordFor("release-during-run");
  manager.ensure(record);
  await waitForBoot(manager, record.id);

  await manager.prompt(record.id, "keep going");
  manager.release(record.id);
  assert.equal(manager.isLive(record.id), true, "an active run is not disposed");
  assert.equal(session.disposed, false);
  assert.equal(session.listenerCount, 2, "its runtime listener and exit listener stay attached");

  session.emit({ type: "text", delta: "done" });
  session.emit({ type: "settled" });
  await disposed;
  assert.equal(manager.isLive(record.id), false);
  assert.equal(session.disposed, true);
  assert.equal(session.listenerCount, 0);
});

test("a run end carries only its own failure, never an older error row left in the transcript", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const ends: import("./sessions/live-sessions.ts").RunEnd[] = [];
  manager.watchRunEnds((end) => ends.push(end));
  const id = `own-error-${crypto.randomUUID()}`;
  manager.ensure(recordFor(id));
  await waitForBoot(manager, id);
  const runtime = started[0]!;

  await manager.prompt(id, "first run fails");
  runtime.history = [
    { kind: "message", role: "user", text: "first run fails" },
    { kind: "error", message: "provider failed" },
  ];
  runtime.emit({ type: "error", message: "provider failed" });
  runtime.emit({ type: "settled" });
  await waitFor("the failed run end", () => ends.length === 1, { state: () => ends });
  assert.deepEqual({ failed: ends[0]!.failed, error: ends[0]!.error }, { failed: true, error: "provider failed" });

  // The failed run's error row stays in the conversation history; the next run succeeds and must not inherit it.
  runtime.history = [
    { kind: "message", role: "user", text: "first run fails" },
    { kind: "error", message: "provider failed" },
    { kind: "message", role: "user", text: "second run succeeds" },
    { kind: "message", role: "assistant", text: "all green" },
  ];
  await manager.prompt(id, "second run succeeds");
  assert.equal(manager.transcript(id).some((entry) => entry.kind === "error"), true, "the old error row is still in history");
  runtime.emit({ type: "settled" });
  await waitFor("the successful run end", () => ends.length === 2, { state: () => ends });
  assert.equal(manager.transcript(id).some((entry) => entry.kind === "error"), true, "the old error row is still in history");
  assert.deepEqual({ failed: ends[1]!.failed, error: ends[1]!.error }, { failed: false, error: undefined });
  manager.disposeAll();
});

test("a failed or exited background session closes when released, while a running one still defers", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));

  // 1. Release asked mid-run: the run fails, and the released session closes instead of staying live for ever.
  const failedId = `release-after-failure-${crypto.randomUUID()}`;
  const failedRecord = { ...recordFor(failedId), parentId: "parent-1" };
  manager.ensure(failedRecord);
  await waitForBoot(manager, failedId);
  const failedRun = started[0]!;
  await manager.prompt(failedId, "work that fails");
  manager.release(failedId);
  assert.equal(manager.isLive(failedId), true, "a running background session keeps its runtime");
  failedRun.emit({ type: "error", message: "provider failed" });
  failedRun.emit({ type: "settled" });
  await waitFor("the failed background session to close", () => !manager.isLive(failedId), {
    state: () => ({ live: manager.isLive(failedId), status: manager.status(failedId), disposed: failedRun.disposed }),
  });
  assert.equal(failedRun.disposed, true, "its runtime is disposed once nothing is in flight");

  // 2. A background session whose runtime exited mid-run closes on release rather than waiting on a run no runtime
  // can end.
  const exitedId = `release-after-exit-${crypto.randomUUID()}`;
  const exitedRecord = { ...recordFor(exitedId), parentId: "parent-1" };
  manager.ensure(exitedRecord);
  await waitForBoot(manager, exitedId);
  const exitedRun = started[1]!;
  await manager.prompt(exitedId, "work whose runtime dies");
  exitedRun.exit();
  assert.equal(manager.status(exitedId), "error");
  manager.release(exitedId);
  assert.equal(manager.isLive(exitedId), false, "a session with no runtime has no work left in flight");

  // 3. A running background session released with nothing failing keeps its runtime until the run ends.
  const runningId = `release-while-running-${crypto.randomUUID()}`;
  manager.ensure({ ...recordFor(runningId), parentId: "parent-1" });
  await waitForBoot(manager, runningId);
  const runningRun = started[2]!;
  await manager.prompt(runningId, "work in flight");
  manager.release(runningId);
  assert.equal(manager.isLive(runningId), true, "a run in flight defers the release");
  assert.equal(runningRun.disposed, false);
  runningRun.emit({ type: "settled" });
  await waitFor("the released background session to close once its run ended", () => !manager.isLive(runningId), {
    state: () => ({ live: manager.isLive(runningId), status: manager.status(runningId), disposed: runningRun.disposed }),
  });
  assert.equal(runningRun.disposed, true);
  manager.disposeAll();
});

test("stopRun aborts a live run as a cancellation, resolves after its run end, and leaves the session usable", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const ends: import("./sessions/live-sessions.ts").RunEnd[] = [];
  manager.watchRunEnds((end) => ends.push(end));
  const id = `stop-run-${crypto.randomUUID()}`;
  manager.ensure(recordFor(id));
  await waitForBoot(manager, id);
  const runtime = started[0]!;
  // A real runtime answers an abort with its own settle; the fake needs the test to say so.
  const abort = runtime.abort.bind(runtime);
  runtime.abort = async () => {
    await abort();
    runtime.emit({ type: "settled" });
  };

  await manager.prompt(id, "stuck in a command that never ends");
  await manager.stopRun(id);
  assert.equal(runtime.aborts, 1, "the run was aborted");
  assert.equal(ends.length, 1, "the stopped run ended before stopRun resolved");
  assert.deepEqual(
    { id: ends[0]!.id, stopped: ends[0]!.stopped, cancelled: ends[0]!.cancelled, failed: ends[0]!.failed },
    { id, stopped: true, cancelled: true, failed: false },
  );

  // Nothing in flight: stopRun resolves at once and aborts nothing.
  await manager.stopRun(id);
  assert.equal(runtime.aborts, 1);
  // A session that is not live at all resolves at once too.
  await manager.stopRun("not-a-live-session");

  // The stopped conversation still takes the next prompt.
  await manager.prompt(id, "carry on");
  assert.deepEqual(runtime.prompts, ["stuck in a command that never ends", "carry on"]);
  manager.disposeAll();
});

/** Whether a promise has settled by the end of this event-loop turn, so a stop that would wait for ever fails fast. */
function settlesThisTurn(promise: Promise<unknown>): Promise<boolean> {
  return Promise.race([
    promise.then(() => true, () => true),
    new Promise<boolean>((resolve) => {
      setImmediate(() => resolve(false));
    }),
  ]);
}

test("stopRun on an idle session with a queued follow-up returns once the abort has answered", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const id = `stop-run-queued-${crypto.randomUUID()}`;
  manager.ensure(recordFor(id));
  await waitForBoot(manager, id);
  const runtime = started[0]!;

  // A message queued behind a run, and a runtime that has stopped streaming without settling: nothing is streaming and
  // no prompt is being accepted, so there is no run end to wait for. The fake's abort reports none, as one that
  // already stopped does not.
  await manager.prompt(id, "first run");
  await manager.followUp(id, "queued behind it");
  runtime.emit({ type: "turn_end" });
  assert.equal(manager.status(id), "idle");

  const stopping = manager.stopRun(id);
  await waitFor("the run to be aborted", () => runtime.aborts === 1, { state: () => ({ aborts: runtime.aborts }) });
  assert.equal(await settlesThisTurn(stopping), true, "the stop resolves as soon as the abort has answered");
  // The queued message is still there, and the stop does not become its turn.
  assert.equal(manager.snapshot(id).queue.followUp.length, 1, "the queue is not drained by a stop");
  assert.deepEqual(runtime.prompts, ["first run"], "the queued message did not run");
  manager.disposeAll();
});

test("a prompt the stop refused releases whatever waits for that run to end", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const id = `stop-run-refused-${crypto.randomUUID()}`;
  manager.ensure(recordFor(id));
  await waitForBoot(manager, id);
  const runtime = started[0]!;
  // A runtime still admitting the prompt: the abort makes it refuse.
  let refusePrompt!: (error: unknown) => void;
  let promptCalled!: () => void;
  const reachedPrompt = new Promise<void>((resolve) => { promptCalled = resolve; });
  runtime.prompt = () => {
    promptCalled();
    return new Promise<void>((_resolve, reject) => { refusePrompt = reject; });
  };
  runtime.abort = async () => {
    runtime.aborts += 1;
    refusePrompt(new Error("The run was stopped while its prompt was being admitted."));
  };

  const prompted = manager.prompt(id, "slow to be admitted").catch((error: unknown) => error);
  await reachedPrompt;
  const stopping = manager.stopRun(id);
  await waitFor("the refused prompt to leave the session idle", () => manager.status(id) === "idle", {
    state: () => ({ status: manager.status(id), aborts: runtime.aborts }),
  });
  assert.equal(await settlesThisTurn(stopping), true, "a refused prompt ends the wait");
  assert.equal(runtime.aborts, 1);
  const refused = await prompted;
  assert.ok(refused instanceof Error, "the refused prompt is reported to its caller");
  manager.disposeAll();
});

test("stopRun carries on after 30 s when a runtime never reports its run's end", async (t) => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  t.onTestFinished(() => { vi.useRealTimers(); manager.disposeAll(); });
  const id = `stop-run-silent-${crypto.randomUUID()}`;
  manager.ensure(recordFor(id));
  await waitForBoot(manager, id);
  const runtime = started[0]!;
  // Streaming, and an abort that answers without ever settling the run.
  runtime.abort = async () => { runtime.aborts += 1; };

  await manager.prompt(id, "stuck in a runtime that never settles");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let stopped = false;
  const stopping = manager.stopRun(id).then(() => { stopped = true; });
  await waitFor("the runtime to be aborted", () => runtime.aborts === 1, { state: () => ({ aborts: runtime.aborts }) });
  await vi.advanceTimersByTimeAsync(29_000);
  assert.equal(stopped, false, "the stop waits for the run end inside its limit");
  await vi.advanceTimersByTimeAsync(1_000);
  assert.equal(stopped, true, "a runtime that never reports its end does not hold the stop");
  await stopping;
});

test("a stopped background run is neither continued on a fallback nor drained into its queued message", async () => {
  const started: FakeSession[] = [];
  const ends: import("./sessions/live-sessions.ts").RunEnd[] = [];
  const manager = new LiveSessions(factory(started), undefined, async () => ({
    ...DEFAULT_SETTINGS,
    models: { primary: "openai/gpt", fallback: "anthropic/sonnet", fallbacks: ["anthropic/sonnet"], utility: "openai/tiny", thinking: "", retryAttempts: 3, routes: [] },
  }));
  manager.watchRunEnds((end) => ends.push(end));
  const id = `stopped-background-${crypto.randomUUID()}`;
  manager.ensure({ ...recordFor(id), parentId: "parent-1" });
  await waitForBoot(manager, id);
  const runtime = started[0]!;
  await runtime.setModel("openai", "gpt");
  runtime.switched = [];

  await manager.prompt(id, "work");
  await manager.followUp(id, "queued behind it");
  // The run would fail over to the fallback model on a provider error if the stop had not taken it.
  runtime.history = [
    { kind: "message", role: "user", text: "work" },
    { kind: "error", message: "provider unavailable" },
  ];
  await manager.abort(id, { cancelled: true });
  runtime.emit({ type: "settled" });
  await waitFor("the stopped run's end", () => ends.length === 1, { state: () => ends });
  assert.deepEqual(
    { stopped: ends[0]!.stopped, cancelled: ends[0]!.cancelled, failed: ends[0]!.failed, error: ends[0]!.error },
    { stopped: true, cancelled: true, failed: true, error: "provider unavailable" },
    "the stopped run announces its own end and the error it left",
  );
  assert.deepEqual(runtime.switched, [], "a stopped background run never fails over to another model");
  assert.deepEqual(runtime.prompts, ["work"], "the queued message does not become the stopped run's next turn");
  manager.disposeAll();
});

test("stopping an ordinary chat with a queued message lets the queued message run next", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const id = `chat-stop-queued-${crypto.randomUUID()}`;
  manager.ensure(recordFor(id));
  await waitForBoot(manager, id);
  const runtime = started[0]!;

  await manager.prompt(id, "first run");
  await manager.followUp(id, "queued behind it");
  await manager.abort(id);
  runtime.emit({ type: "settled" });

  await waitFor("the queued message to run after Stop", () => runtime.prompts.includes("queued behind it"), {
    state: () => runtime.prompts,
  });
  assert.deepEqual(runtime.prompts, ["first run", "queued behind it"]);
  manager.disposeAll();
});

test("a message sent to an idle ordinary chat after Stop runs", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const id = `chat-stopped-then-message-${crypto.randomUUID()}`;
  manager.ensure(recordFor(id));
  await waitForBoot(manager, id);
  const runtime = started[0]!;

  await manager.prompt(id, "first run");
  await manager.abort(id);
  assert.equal(manager.status(id), "idle", "the stopped chat is idle");
  await manager.followUp(id, "after the stop");

  await waitFor("the message sent after Stop to run", () => runtime.prompts.includes("after the stop"), {
    state: () => runtime.prompts,
  });
  assert.deepEqual(runtime.prompts, ["first run", "after the stop"]);
  manager.disposeAll();
});

test("a cancelled worker with a message left queued still closes when it is released", async () => {
  const started: FakeSession[] = [];
  const ends: import("./sessions/live-sessions.ts").RunEnd[] = [];
  const manager = new LiveSessions(factory(started));
  manager.watchRunEnds((end) => ends.push(end));
  const id = `cancelled-worker-queued-${crypto.randomUUID()}`;
  manager.ensure({ ...recordFor(id), parentId: "parent-1" });
  await waitForBoot(manager, id);
  const runtime = started[0]!;

  await manager.prompt(id, "work");
  await manager.followUp(id, "queued behind it");
  await manager.abort(id, { cancelled: true });
  runtime.emit({ type: "settled" });
  await waitFor("the cancelled run's end", () => ends.length === 1, { state: () => ends });
  assert.deepEqual(ends[0]?.cancelled, true);
  assert.equal(manager.snapshot(id).queue.followUp.length, 1, "the stop holds the queued message for this settle");
  assert.deepEqual(runtime.prompts, ["work"], "the held message did not become the stopped run's next turn");

  manager.release(id);
  assert.equal(manager.isLive(id), false, "the stopped worker's runtime closes despite the leftover queue");
  assert.equal(runtime.disposed, true);
  manager.disposeAll();
});

test("a session released while it is still booting closes when the boot ends, and at once when the boot fails", async () => {
  // 1. A boot still in flight when the release comes.
  let releaseBoot!: (session: FakeSession) => void;
  const boot = new Promise<FakeSession>((resolve) => { releaseBoot = resolve; });
  const manager = new LiveSessions({ id: "pi", start: () => boot });
  const starting = recordFor("release-while-starting");
  manager.ensure(starting);
  assert.equal(manager.status(starting.id), "starting");
  manager.release(starting.id);
  assert.equal(manager.isLive(starting.id), true, "a booting runtime is not disposed under itself");
  const session = new FakeSession();
  releaseBoot(session);
  await waitFor("the released session to close once its boot ended", () => !manager.isLive(starting.id), {
    state: () => ({ live: manager.isLive(starting.id), status: manager.status(starting.id) }),
  });
  assert.equal(session.disposed, true);

  // 2. A boot that fails leaves the released session with nothing to keep open.
  let failBoot!: (error: Error) => void;
  const failing = new Promise<FakeSession>((_resolve, reject) => { failBoot = reject; });
  const failingManager = new LiveSessions({ id: "pi", start: () => failing });
  const errored = recordFor("release-while-boot-fails");
  failingManager.ensure(errored);
  failingManager.release(errored.id);
  failBoot(new Error("the runtime did not start"));
  await waitFor("the failed boot to close its released session", () => !failingManager.isLive(errored.id), {
    state: () => ({ live: failingManager.isLive(errored.id), status: failingManager.status(errored.id) }),
  });
  manager.disposeAll();
  failingManager.disposeAll();
});

test("aborting a running session announces a stopped run, marked cancelled when another agent stops it", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const ends: import("./sessions/live-sessions.ts").RunEnd[] = [];
  manager.watchRunEnds((end) => ends.push(end));
  const id = `aborted-${crypto.randomUUID()}`;
  manager.ensure(recordFor(id));
  await waitForBoot(manager, id);
  const runtime = started[0]!;

  await manager.prompt(id, "operator stop");
  await manager.abort(id);
  runtime.emit({ type: "settled" });
  await waitFor("the operator's stopped run end", () => ends.length === 1, { state: () => ends });
  assert.deepEqual(
    { id: ends[0]!.id, stopped: ends[0]!.stopped, cancelled: ends[0]!.cancelled, failed: ends[0]!.failed },
    { id, stopped: true, cancelled: undefined, failed: false },
  );

  await manager.prompt(id, "agent stop");
  await manager.abort(id, { cancelled: true });
  runtime.emit({ type: "settled" });
  await waitFor("the cancelled run end", () => ends.length === 2, { state: () => ends });
  assert.deepEqual(
    { id: ends[1]!.id, stopped: ends[1]!.stopped, cancelled: ends[1]!.cancelled, failed: ends[1]!.failed },
    { id, stopped: true, cancelled: true, failed: false },
  );
  manager.disposeAll();
});

test("a reopened terminal subagent stays cold after reading or another turn", async () => {
  const terminal = recordFor("cold-subagent");
  terminal.parentId = "parent";
  terminal.subagent = {
    taskId: "task-cold",
    task: "Finished work",
    status: "completed",
    startedAt: terminal.createdAt,
    updatedAt: terminal.updatedAt,
    endedAt: terminal.updatedAt,
  };
  const session = new FakeSession();
  const manager = new LiveSessions({ id: "pi", start: async () => session });
  manager.ensure(terminal);
  await waitForBoot(manager, terminal.id);

  const reader = manager.watch(terminal.id, () => {}, { reader: true });
  reader.unsubscribe();
  assert.equal(manager.isLive(terminal.id), false);
  assert.equal(session.disposed, true);

  const resumed = new FakeSession();
  let markDisposed!: () => void;
  const disposed = new Promise<void>((resolve) => { markDisposed = resolve; });
  resumed.dispose = () => {
    resumed.disposed = true;
    markDisposed();
  };
  const resumedManager = new LiveSessions({ id: "pi", start: async () => resumed });
  resumedManager.ensure(terminal);
  await waitForBoot(resumedManager, terminal.id);
  const resumedReader = resumedManager.watch(terminal.id, () => {}, { reader: true });
  await resumedManager.prompt(terminal.id, "One more question");
  resumedReader.unsubscribe();
  assert.equal(resumedManager.isLive(terminal.id), true, "leaving mid-turn does not abort the child");
  resumed.emit({ type: "settled" });
  await disposed;
  assert.equal(resumedManager.isLive(terminal.id), false);
});

test("a persistence failure cleans up the runtime and leaves boot in error", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started), async () => {
    throw new Error("registry unavailable");
  });
  const seen: SessionStreamMessage[] = [];
  manager.ensure(recordFor("save-failed"));
  manager.subscribe("save-failed", (message) => seen.push(message));

  await waitForStatus(manager, "save-failed", "error");

  assert.equal(manager.status("save-failed"), "error");
  assert.equal(started[0]?.disposed, true);
  assert.equal(started[0]?.listenerCount, 0);
  assert.equal(seen.some((message) => message.kind === "status" && message.status === "idle"), false);
});

test("retry after a boot error preserves subscribers through starting to idle", async () => {
  const recovered = new FakeSession();
  let attempts = 0;
  const manager = new LiveSessions({
    id: "pi",
    start: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("first boot failed");
      return recovered;
    },
  });
  const seen: SessionStreamMessage[] = [];
  const record = recordFor("retry-subscribers");
  manager.ensure(record);
  manager.subscribe(record.id, (message) => seen.push(message));
  await waitForStatus(manager, record.id, "error");

  assert.equal(manager.ensure(record), true);
  await waitForBoot(manager, record.id);

  assert.equal(attempts, 2);
  assert.deepEqual(
    seen.flatMap((message) =>
      message.kind === "status"
        ? [message.status]
        : message.kind === "snapshot"
          ? [message.snapshot.status]
          : [],
    ),
    ["error", "starting", "idle"],
  );
});

test("a boot failure keeps its redacted cause in diagnostics", async () => {
  const manager = new LiveSessions({
    id: "pi",
    start: async () => {
      throw new Error("400 validation failed for this model (api_key=sk-live-0123456789abcdef)");
    },
  });
  const record = recordFor("boot-cause");
  manager.ensure(record);
  await waitForStatus(manager, record.id, "error");

  const failure = (await readObservability([])).logs.find((entry) => entry.sessionId === record.id && entry.action === "boot_failed");
  assert.equal(failure?.summary, "Runtime did not start");
  assert.equal(failure?.detail, "400 validation failed for this model (api_key=[redacted])");
});

test("a start failure keeps runtime stderr in diagnostics, not in the browser event", async () => {
  const manager = new LiveSessions({
    id: "pi",
    start: async () => {
      throw new RuntimeOutputError("pi exited with code 1", "Error: boom | at start (/tmp/worker.js:1:1)");
    },
  });
  const record = recordFor("boot-output");
  const seen: SessionStreamMessage[] = [];
  manager.ensure(record);
  manager.subscribe(record.id, (message) => seen.push(message));
  await waitForStatus(manager, record.id, "error");

  const failure = (await readObservability([])).logs.find((entry) => entry.sessionId === record.id && entry.action === "boot_failed");
  assert.equal(failure?.detail, "pi exited with code 1 · stderr: Error: boom | at start (/tmp/worker.js:1:1)");
  assert.deepEqual(seen.flatMap((message) => message.kind === "event" ? [message.event] : []), [
    { type: "error", message: "pi exited with code 1" },
  ]);
});

test("a runtime error's process output reaches diagnostics but never the browser", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("error-output");
  const seen: SessionStreamMessage[] = [];
  manager.ensure(record);
  manager.subscribe(record.id, (message) => seen.push(message));
  await waitForBoot(manager, record.id);

  started[0]!.emit({ type: "error", message: "pi exited with code 1", output: "Error: boom" });
  const diagnostic = (await readObservability([])).logs.find((entry) => entry.sessionId === record.id && entry.action === "error");
  assert.equal(diagnostic?.detail, "pi exited with code 1 · stderr: Error: boom");
  assert.deepEqual(seen.flatMap((message) => message.kind === "event" ? [message.event] : []), [
    { type: "error", message: "pi exited with code 1" },
  ]);
  assert.deepEqual(manager.transcript(record.id).at(-1), {
    model: "anthropic/sonnet", thinkingLevel: "medium", kind: "error", message: "pi exited with code 1",
  });
});

test("a turn that settles on a provider error is logged once with its cause", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("run-failure");
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  const session = started[0]!;
  const logged = async (action: string) =>
    (await readObservability([])).logs.filter((entry) => entry.sessionId === record.id && entry.action === action);
  const providerError = '400 {"type":"error","error":{"message":"validation failed"}}';

  await manager.prompt(record.id, "hi");
  session.emit({ type: "turn_start" });
  session.history = [
    { kind: "message", role: "user", text: "hi" },
    { kind: "error", message: providerError },
  ];
  session.emit({ type: "settled" });
  assert.deepEqual((await logged("run_failed")).map((entry) => [entry.level, entry.detail]), [["error", providerError]]);

  // A command settles without a model turn; the older failure is not new.
  session.emit({ type: "settled" });
  assert.equal((await logged("run_failed")).length, 1);

  // A failure the runtime already reported as an error event is not repeated.
  await waitForStatus(manager, record.id, "idle");
  await manager.prompt(record.id, "again");
  session.emit({ type: "turn_start" });
  session.emit({ type: "error", message: "Claude Code could not reach the API." });
  session.history.push({ kind: "error", message: "Claude Code could not reach the API." });
  session.emit({ type: "settled" });
  assert.equal((await logged("run_failed")).length, 1);
  assert.deepEqual((await logged("error")).map((entry) => entry.detail), ["Claude Code could not reach the API."]);
});

test("an exit while runtime identity is saving is never overwritten with idle", async () => {
  let saveStarted!: () => void;
  const saving = new Promise<void>((resolve) => {
    saveStarted = resolve;
  });
  let releaseSave!: () => void;
  const release = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started), async (mutate) => {
    saveStarted();
    await release;
    return [...mutate([])];
  });
  const seen: SessionStreamMessage[] = [];
  manager.ensure(recordFor("exit-during-save"));
  manager.subscribe("exit-during-save", (message) => seen.push(message));
  await saving;

  started[0]?.exit();
  releaseSave();
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(manager.status("exit-during-save"), "error");
  const statuses = seen.filter((message) => message.kind === "status").map((message) => message.status);
  assert.deepEqual(statuses, ["error"]);
});

test("a stale open cannot revive an id after DELETE tombstones it", () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const staleRecord = recordFor("deleted-before-open");

  manager.tombstone(staleRecord.id);
  assert.equal(manager.ensure(staleRecord), false);
  assert.equal(started.length, 0);
});

test("DELETE keeps runtime and subscribers alive until persistence commits", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("delete-commit-order");
  const seen: SessionStreamMessage[] = [];
  manager.ensure(record);
  manager.subscribe(record.id, (message) => seen.push(message));
  await waitForBoot(manager, record.id);

  let persistenceStarted!: () => void;
  const startedPersisting = new Promise<void>((resolve) => {
    persistenceStarted = resolve;
  });
  let commit!: () => void;
  const mayCommit = new Promise<void>((resolve) => {
    commit = resolve;
  });
  const deleting = deleteSession(record.id, manager, async (mutate) => {
    persistenceStarted();
    await mayCommit;
    return [...mutate([record])];
  });
  await startedPersisting;

  assert.equal(manager.ensure(record), false, "the tombstone blocks new opens during commit");
  assert.equal(started[0]?.disposed, false);
  started[0]?.emit({ type: "text", delta: "still live" });
  assert.deepEqual(seen.at(-1), { kind: "event", event: { type: "text", delta: "still live" } });

  commit();
  await deleting;
  assert.equal(started[0]?.disposed, true);
  assert.equal(started[0]?.listenerCount, 0);
  assert.equal(seen.at(-1)?.kind, "closed");
});

test("failed DELETE rolls back the tombstone without closing runtime or subscribers", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("delete-rollback-live");
  const seen: SessionStreamMessage[] = [];
  manager.ensure(record);
  manager.subscribe(record.id, (message) => seen.push(message));
  await waitForBoot(manager, record.id);

  await assert.rejects(
    () =>
      deleteSession(record.id, manager, async () => {
        throw new SessionRegistryError("disk full");
      }),
    SessionRegistryError,
  );

  assert.equal(manager.ensure(record), true, "the existing runtime is openable again");
  assert.equal(started.length, 1, "rollback reuses rather than respawns the runtime");
  assert.equal(started[0]?.disposed, false);
  assert.equal(seen.some((message) => message.kind === "closed"), false);
  started[0]?.emit({ type: "text", delta: "survived" });
  assert.deepEqual(seen.at(-1), { kind: "event", event: { type: "text", delta: "survived" } });
});

test("overlapping DELETE rollback cannot clear another pending or committed tombstone", async () => {
  const manager = new LiveSessions(factory([]));
  const record = recordFor("overlapping-delete");
  const first = manager.tombstone(record.id);
  const second = manager.tombstone(record.id);

  manager.rollbackDelete(record.id, first);
  assert.equal(manager.ensure(record), false, "the second pending delete still protects the id");

  manager.finishDelete(record.id, second);
  assert.equal(manager.ensure(record), false, "the successful delete remains committed");
  manager.rollbackDelete(record.id, first);
  assert.equal(manager.ensure(record), false, "a stale rollback token is inert");

  manager.accept(record.id);
  assert.equal(manager.ensure(record), true, "only explicit durable reimport clears protection");
});

test("a new manager resumes the PI file persisted by the previous gateway", async () => {
  const firstStarted: FakeSession[] = [];
  const id = "gateway-restart";
  const managerA = new LiveSessions(factory(firstStarted));
  managerA.ensure(recordFor(id));
  await waitForBoot(managerA, id);
  managerA.disposeAll();

  const durable = (await readRegistry()).find((session) => session.id === id);
  assert.equal(durable?.piSessionFile, "/tmp/hui-live.jsonl");

  const secondStarted: FakeSession[] = [];
  const options: StartOptions[] = [];
  const managerB = new LiveSessions(factory(secondStarted, options));
  assert.ok(durable);
  managerB.ensure(durable);
  await waitForBoot(managerB, id);

  assert.equal(secondStarted.length, 1);
  assert.equal(options[0]?.sessionFile, "/tmp/hui-live.jsonl");
  assert.deepEqual(managerB.transcript(id), [{ kind: "message", role: "user", text: "hello" }]);
});

test("unsupported tools fail closed", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure({ ...recordFor("bad-tool"), tool: "gemini", source: "hui" });
  await waitForStatus(manager, "bad-tool", "error");
  assert.equal(manager.status("bad-tool"), "error");
  assert.equal(started.length, 0);
});

test("a record naming a removed runtime fails closed instead of booting PI", async () => {
  const pi: FakeSession[] = [];
  const manager = new LiveSessions(factory(pi));
  manager.ensure({ ...recordFor("removed-tool"), tool: "claude" });
  await waitForStatus(manager, "removed-tool", "error");

  assert.equal(pi.length, 0, "a Claude Code record must not be resumed as PI");
  assert.equal(manager.status("removed-tool"), "error");
});

test("a record's model and thinking are handed to the runtime on boot", async () => {
  const started: FakeSession[] = [];
  const options: StartOptions[] = [];
  const manager = new LiveSessions(factory(started, options));
  manager.ensure({ ...recordFor("modelled"), model: "anthropic/sonnet", thinking: "high" });
  await waitForBoot(manager, "modelled");

  assert.equal(options[0]?.model, "anthropic/sonnet");
  assert.equal(options[0]?.thinking, "high");
});

test("switching model persists it and tells every open stream", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const seen: SessionStreamMessage[] = [];
  manager.ensure(recordFor("switch"));
  manager.subscribe("switch", (message) => seen.push(message));
  await waitForBoot(manager, "switch");

  const model = await manager.setModel("switch", "openai", "gpt");
  assert.equal(started[0]?.switched.at(-1), "openai/gpt");
  assert.equal(model?.id, "gpt");
  assert.deepEqual(
    seen.filter((message) => message.kind === "model").at(-1),
    { kind: "model", model: { provider: "openai", id: "gpt", name: "gpt" } },
  );

  // The choice has to survive a gateway restart, so it belongs in the record.
  const stored = (await readRegistry()).find((session) => session.id === "switch");
  assert.equal(stored?.model, "openai/gpt");
});

test("switching to a model without the session's thinking level reports the level the runtime fitted", async () => {
  class Fitting extends FakeSession {
    override async setModel(provider: string, id: string): Promise<void> {
      await super.setModel(provider, id);
      this.thinking = "high";
    }
  }
  const runtime = new Fitting();
  runtime.thinking = "max";
  const manager = new LiveSessions({ id: "pi", start: async () => runtime });
  const seen: SessionStreamMessage[] = [];
  manager.ensure(recordFor("switch-fit"));
  manager.subscribe("switch-fit", (message) => seen.push(message));
  await waitForBoot(manager, "switch-fit");

  await manager.setModel("switch-fit", "openai", "gpt");
  assert.equal(manager.snapshot("switch-fit").thinking, "high");
  assert.deepEqual(seen.filter((message) => message.kind === "thinking").at(-1), { kind: "thinking", level: "high" });
});

test("a thinking change rolls PI back when persistence fails", async () => {
  const runtime = new FakeSession();
  runtime.sessionFile = undefined;
  const manager = new LiveSessions({ id: "pi", start: async () => runtime }, async () => {
    throw new SessionRegistryError("registry write failed");
  });
  const seen: SessionStreamMessage[] = [];
  manager.ensure(recordFor("thinking-storage-failure"));
  manager.subscribe("thinking-storage-failure", (message) => seen.push(message));
  await waitForBoot(manager, "thinking-storage-failure");

  await assert.rejects(
    () => manager.setThinking("thinking-storage-failure", "high"),
    SessionRegistryError,
  );
  assert.equal(runtime.currentThinking(), "medium");
  assert.deepEqual(seen.filter((message) => message.kind === "thinking").at(-1), {
    kind: "thinking",
    level: "medium",
  });
});

test("a live model switch is not reported successful when persistence fails", async () => {
  // No session file means boot itself does not need the deliberately failing
  // registry writer; this isolates the persistence after PI changes model.
  const runtime = new FakeSession();
  runtime.sessionFile = undefined;
  const isolated = new LiveSessions({ id: "pi", start: async () => runtime }, async () => {
    throw new SessionRegistryError("registry write failed");
  });
  const seen: SessionStreamMessage[] = [];
  isolated.ensure(recordFor("switch-storage-failure-isolated"));
  isolated.subscribe("switch-storage-failure-isolated", (message) => seen.push(message));
  await waitForBoot(isolated, "switch-storage-failure-isolated");

  await assert.rejects(
    () => isolated.setModel("switch-storage-failure-isolated", "openai", "gpt"),
    SessionRegistryError,
  );
  assert.deepEqual(runtime.switched, ["openai/gpt", "anthropic/sonnet"]);
  assert.equal(runtime.currentModel()?.id, "sonnet", "PI was compensated back to the durable model");
  assert.deepEqual(seen.filter((message) => message.kind === "model").at(-1), {
    kind: "model",
    model: { provider: "anthropic", id: "sonnet", name: "sonnet" },
  });
  assert.equal(seen.some((message) => message.kind === "event" && message.event.type === "error"), false);
});

test("failed model compensation broadcasts the live model and an explicit error", async () => {
  let model: RuntimeModel = { provider: "anthropic", id: "sonnet", name: "Sonnet" };
  let switches = 0;
  const runtime: RuntimeSession = {
    sessionId: "pi-model-diverged",
    sessionFile: undefined,
    isStreaming: false,
    prompt: async () => {},
    subscribe: () => () => {},
    currentModel: () => model,
    async setModel(provider, id) {
      switches += 1;
      if (switches === 2) throw new Error("rollback refused");
      model = { provider, id, name: id };
    },
    transcript: () => [],
    dispose: () => {},
  };
  const manager = new LiveSessions({ id: "pi", start: async () => runtime }, async () => {
    throw new SessionRegistryError("registry write failed");
  });
  const seen: SessionStreamMessage[] = [];
  manager.ensure(recordFor("model-diverged"));
  manager.subscribe("model-diverged", (message) => seen.push(message));
  await waitForBoot(manager, "model-diverged");

  await assert.rejects(
    () => manager.setModel("model-diverged", "openai", "gpt"),
    /PI is using openai\/gpt/,
  );
  assert.deepEqual(seen.filter((message) => message.kind === "model").at(-1), {
    kind: "model",
    model: { provider: "openai", id: "gpt", name: "gpt" },
  });
  assert.match(
    seen
      .filter((message) => message.kind === "event" && message.event.type === "error")
      .map((message) => (message.kind === "event" && message.event.type === "error" ? message.event.message : ""))
      .at(-1) ?? "",
    /could not persist.*restore/i,
  );
});

test("a session with no runtime refuses model calls instead of pretending", async () => {
  // A runtime that never finishes booting keeps the session in `starting`, so
  // the refusal is deterministic rather than a race with the boot microtask.
  const stuck: AgentRuntime = { id: "pi", start: () => new Promise(() => {}) };
  const manager = new LiveSessions(stuck);
  manager.ensure(recordFor("booting-model"));
  await assert.rejects(() => manager.setModel("booting-model", "openai", "gpt"), SessionBusyError);
  await assert.rejects(() => manager.models("booting-model"), SessionBusyError);
  await assert.rejects(() => manager.abort("booting-model"), SessionBusyError);
});

test("abort stops the turn but keeps the session usable", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const aborted: string[] = [];
  manager.setAbortListener((id) => aborted.push(id));
  manager.ensure(recordFor("stop"));
  await waitForBoot(manager, "stop");

  await manager.prompt("stop", "long job");
  started[0]?.emit({ type: "turn_start" });
  assert.equal(manager.status("stop"), "running");

  await manager.abort("stop");
  assert.equal(started[0]?.aborts, 1);
  assert.deepEqual(aborted, ["stop"], "a stopped turn releases what it held, such as browser tabs");
  // The runtime is still there, so the next prompt does not have to reboot it.
  await manager.prompt("stop", "something else");
  assert.equal(started[0]?.prompts.at(-1), "something else");
  assert.equal(started.length, 1);
});

test("the stop behind a browser takeover keeps the tabs the operator took", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const aborted: string[] = [];
  manager.setAbortListener((id) => aborted.push(id));
  manager.ensure(recordFor("taken"));
  await waitForBoot(manager, "taken");

  await manager.prompt("taken", "sign in for me");
  started[0]?.emit({ type: "turn_start" });
  await manager.abort("taken", { keepBrowserTabs: true });
  assert.equal(started[0]?.aborts, 1);
  assert.deepEqual(aborted, [], "the tab the operator is working in is not closed under them");

  // An ordinary Stop still releases the tabs it held.
  await manager.prompt("taken", "long job");
  started[0]?.emit({ type: "turn_start" });
  await manager.abort("taken");
  assert.equal(started[0]?.aborts, 2);
  assert.deepEqual(aborted, ["taken"]);
});

test("rewind refreshes the authoritative transcript and broadcasts a snapshot", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("rewind");
  const seen: SessionStreamMessage[] = [];
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  manager.subscribe(record.id, (message) => seen.push(message));

  await manager.rewind(record.id, "user-1", { excludeUserMessage: true });

  assert.deepEqual(started[0]?.rewoundTo, [{ target: "user-1", excludeUserMessage: true }]);
  assert.deepEqual(manager.transcript(record.id), [{ kind: "message", role: "user", text: 'rewound:"user-1"' }]);
  const snapshot = seen.findLast((message) => message.kind === "snapshot");
  assert.equal(snapshot?.kind, "snapshot");
  if (snapshot?.kind === "snapshot") assert.deepEqual(snapshot.snapshot.transcript, manager.transcript(record.id));
});

test("a fork leaves the session running and its history as it was, and only runtimes that copy history fork", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("fork-source");
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  await manager.prompt(record.id, "long job");
  const runtime = started[0]!;
  const asked: (string | undefined)[] = [];
  Object.assign(runtime, { fork: async (entryId?: string) => { asked.push(entryId); return "durable:copy"; } });

  assert.equal(await manager.fork(record.id, "assistant-3"), "durable:copy");
  assert.equal(await manager.fork(record.id), "durable:copy");
  assert.deepEqual(asked, ["assistant-3", undefined]);
  assert.equal(runtime.aborts, 0, "the source's run goes on");
  assert.equal(manager.status(record.id), "running");

  Object.assign(runtime, { fork: undefined });
  await assert.rejects(manager.fork(record.id, "assistant-3"), /only Pi Durable sessions can/u);
});

test("rewind aborts active work before changing the session tree", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("running-rewind");
  manager.ensure(record);
  await waitForBoot(manager, record.id);

  await manager.prompt(record.id, "long job");
  await manager.rewind(record.id, "user-1", { excludeUserMessage: true });

  assert.equal(started[0]?.aborts, 1);
  assert.deepEqual(started[0]?.rewoundTo, [{ target: "user-1", excludeUserMessage: true }]);
  assert.equal(manager.status(record.id), "idle");
});

test("rewind of a prompt shown without an entry id stops the run, then lets PI count from the end", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("running-tail-rewind");
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  await manager.prompt(record.id, "long job");

  await manager.rewind(record.id, { userFromEnd: 0 }, { excludeUserMessage: true });

  assert.equal(started[0]?.aborts, 1);
  assert.deepEqual(started[0]?.rewoundTo, [{ target: { userFromEnd: 0 }, excludeUserMessage: true }]);
});

/** A Durable-like runtime that reports `resumed` to each new subscriber, as Durable does for a compaction it resumed
 * after a restart, and the status updates the session list received until it booted. */
async function bootWithCompaction(id: string, resumed: Extract<RuntimeEvent, { type: "compaction_start" }>) {
  const started: FakeSession[] = [];
  const manager = new LiveSessions({
    id: "durable",
    start: async () => {
      const session = new FakeSession();
      const subscribe = session.subscribe.bind(session);
      session.subscribe = (listener) => {
        const unsubscribe = subscribe(listener);
        listener(resumed);
        return unsubscribe;
      };
      started.push(session);
      return session;
    },
  });
  const updates: import("./sessions/live-sessions.ts").SessionStatusUpdate[] = [];
  manager.watchStatuses((update) => updates.push(update));
  const record = { ...recordFor(id), tool: "durable" };
  manager.ensure(record);
  await new Promise<void>((resolve) => {
    const booted = () => manager.runtimeTelemetry().get(record.id)?.bootDurationMs !== undefined;
    if (booted()) return resolve();
    const unsubscribe = manager.subscribe(record.id, () => { if (booted()) { unsubscribe(); resolve(); } });
  });
  return { manager, record, session: started[0]!, last: updates.filter((update) => update.id === record.id).at(-1)?.status };
}

test("a blocking compaction the runtime reports while subscribing keeps a booting session busy", async () => {
  const { manager, record, session, last } = await bootWithCompaction("resumed-compaction", { type: "compaction_start", reason: "manual" });
  assert.equal(manager.status(record.id), "running");
  assert.equal(last, "running", "the session list is told it is busy");
  assert.deepEqual(manager.snapshot(record.id).compaction, { status: "running", reason: "manual" });
  session.compactionEnded({ type: "compaction_end", reason: "manual", outcome: "done", willRetry: false });
  session.emit({ type: "settled" });
  await waitForStatus(manager, record.id, "idle");
  assert.equal(manager.snapshot(record.id).compaction, undefined);
});

test("a compaction the runtime resumed beside the conversation leaves a booting session idle", async () => {
  for (const resumed of [
    { type: "compaction_start", reason: "manual", blocking: false },
    { type: "compaction_start", reason: "threshold", blocking: false, background: true },
  ] as const) {
    const { manager, record, last } = await bootWithCompaction(`resumed-${resumed.reason}`, resumed);
    assert.equal(manager.status(record.id), "idle", resumed.reason);
    assert.equal(last, "idle");
    const { type: _type, ...shown } = resumed;
    assert.deepEqual(manager.snapshot(record.id).compaction, { status: "running", ...shown });
  }
});

test("a compaction the runtime runs beside the conversation never holds input", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("compacting-alongside");
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  const session = started[0]!;

  // Durable's manual compaction runs beside the conversation, which stays idle and admits input.
  session.emit({ type: "compaction_start", reason: "manual", blocking: false });
  assert.equal(manager.status(record.id), "idle");
  assert.deepEqual(manager.snapshot(record.id).compaction, { status: "running", reason: "manual", blocking: false });
  // A steer with no run to steer starts one, through the prompt path.
  await manager.steer(record.id, "typed while compacting");
  assert.deepEqual(session.prompts, ["typed while compacting"]);
  assert.deepEqual(session.steered, []);
  assert.deepEqual(manager.snapshot(record.id).queue.items ?? [], [], "nothing waits in HUI's queue");
  assert(manager.snapshot(record.id).transcript.some((entry) => entry.kind === "message" && entry.role === "user" && entry.text === "typed while compacting"));
  // Inside that run a steer reaches the runtime as usual.
  await manager.steer(record.id, "steered in the run");
  assert.deepEqual(session.steered, ["steered in the run"]);
});

test("a background compaction leaves the session idle, takes prompts and lets a released session close", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("compacting-background");
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  const session = started[0]!;

  session.emit({ type: "compaction_start", reason: "threshold", blocking: false, background: true });
  assert.equal(manager.status(record.id), "idle");
  assert.deepEqual(manager.snapshot(record.id).compaction, { status: "running", reason: "threshold", blocking: false, background: true });
  await manager.prompt(record.id, "sent meanwhile");
  assert.deepEqual(session.prompts, ["sent meanwhile"]);
  session.emit({ type: "settled" });
  await waitForStatus(manager, record.id, "idle");
  // The runtime keeps compacting on its own; this view need not stay open for it.
  manager.release(record.id);
  assert.equal(session.disposed, true);
});

test("only a manual compaction beside the conversation can be cancelled on its own, and only one compacts at a time", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("cancel-compaction");
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  const session = started[0]!;

  await assert.rejects(() => manager.cancelCompaction(record.id), SessionBusyError, "nothing is compacting");
  session.emit({ type: "compaction_start", reason: "threshold", blocking: false, background: true });
  await assert.rejects(() => manager.cancelCompaction(record.id), SessionBusyError, "background work is the runtime's own");
  await assert.rejects(() => manager.compact(record.id), /already running/u);
  session.emit({ type: "compaction_start", reason: "manual", blocking: false });
  await manager.cancelCompaction(record.id);
  assert.equal(session.compactionCancels, 1);
  session.emit({ type: "compaction_start", reason: "threshold" });
  await assert.rejects(() => manager.cancelCompaction(record.id), SessionBusyError, "Stop cancels a blocking one");
  assert.equal(session.compactionCancels, 1);
});

test("a runtime that reports its compaction while it starts never shows the session busy", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("compact-alongside-start");
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  const session = started[0]!;
  // As Durable's compact() does, before its first await.
  session.compact = async (instructions) => {
    session.emit({ type: "compaction_start", reason: "manual", blocking: false });
    session.compactions.push(instructions);
  };
  const statuses: string[] = [];
  manager.watchStatuses((update) => { if (update.id === record.id) statuses.push(update.status); });
  await manager.compact(record.id, "keep the API decisions");
  assert.deepEqual(session.compactions, ["keep the API decisions"]);
  assert.deepEqual(statuses.filter((status) => status !== "idle"), [], "no running flash for the gateway's claim");
  assert.deepEqual(manager.snapshot(record.id).compaction, { status: "running", reason: "manual", blocking: false });
});

test("a compaction that ran beside the conversation shows its summary when it ends, without a settle", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("compacted-alongside");
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  const session = started[0]!;
  const snapshots: SessionSnapshot[] = [];
  manager.subscribe(record.id, (message) => { if (message.kind === "snapshot") snapshots.push(message.snapshot); });

  session.emit({ type: "compaction_start", reason: "manual", blocking: false });
  session.history = [...session.history, { kind: "compaction", summary: "Summary", tokensBefore: 1200 }];
  session.emit({ type: "compaction_end", reason: "manual", outcome: "done", willRetry: false });
  assert.equal(manager.status(record.id), "idle");
  assert.equal(manager.snapshot(record.id).compaction, undefined);
  assert.equal(manager.snapshot(record.id).transcript.at(-1)?.kind, "compaction");
  assert.equal(snapshots.at(-1)?.transcript.at(-1)?.kind, "compaction", "browsers get the refreshed history");
});

test("a compaction keeps the session busy, holds what the user sends and delivers it afterwards", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("compacting");
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  const session = started[0]!;

  // PI compacts after its agent_end, when the run has already settled.
  session.emit({ type: "compaction_start", reason: "threshold" });
  assert.equal(manager.status(record.id), "running");
  assert.deepEqual(manager.snapshot(record.id).compaction, { status: "running", reason: "threshold" });
  await manager.steer(record.id, "typed while compacting");
  await manager.prompt(record.id, "sent by an automation");
  assert.deepEqual(session.steered, []);
  assert.deepEqual(session.prompts, []);
  assert.deepEqual(manager.snapshot(record.id).queue.items?.map((item) => item.text), ["typed while compacting", "sent by an automation"]);
  await assert.rejects(() => manager.compact(record.id), SessionBusyError);

  const delivered = new Promise<string>((resolve) => {
    const prompt = session.prompt.bind(session);
    session.prompt = async (text, attachments) => { await prompt(text, attachments); resolve(text); };
  });
  session.compactionEnded({ type: "compaction_end", reason: "threshold", outcome: "done", willRetry: false });
  assert.deepEqual(session.prompts, [], "nothing is sent before the refreshed history settles");
  session.emit({ type: "settled" });
  assert.equal(await delivered, "typed while compacting");
  assert.equal(manager.snapshot(record.id).compaction, undefined);
  assert.deepEqual(manager.snapshot(record.id).queue.items?.map((item) => item.text), ["sent by an automation"]);
});

test("a failed compaction stays visible until the next turn and never triggers a model fallback", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("compaction-failed");
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  const session = started[0]!;

  await manager.compact(record.id, "keep the API decisions");
  assert.deepEqual(session.compactions, ["keep the API decisions"]);
  session.emit({ type: "compaction_start", reason: "manual" });
  session.compactionEnded({ type: "compaction_end", reason: "manual", outcome: "failed", willRetry: false, message: "Nothing to compact (session too small)" });
  session.emit({ type: "settled" });
  assert.equal(manager.status(record.id), "idle");
  assert.deepEqual(manager.snapshot(record.id).compaction, { status: "failed", reason: "manual", message: "Nothing to compact (session too small)" });

  session.emit({ type: "turn_start" });
  assert.equal(manager.snapshot(record.id).compaction, undefined);
});

test("a /compact PI refuses before starting releases the session and sends what was held", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("compaction-refused");
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  const session = started[0]!;

  await manager.compact(record.id);
  assert.equal(manager.status(record.id), "running");
  await manager.steer(record.id, "held behind the compaction");
  const delivered = new Promise<string>((resolve) => {
    const prompt = session.prompt.bind(session);
    session.prompt = async (text, attachments) => { await prompt(text, attachments); resolve(text); };
  });
  // No compaction_start and no settle: PI answered the RPC with an error.
  session.emit({ type: "compaction_end", reason: "manual", outcome: "failed", willRetry: false, message: "pi is not running" });
  assert.equal(await delivered, "held behind the compaction");
  assert.deepEqual(manager.snapshot(record.id).compaction, { status: "failed", reason: "manual", message: "pi is not running" });
});

test("a session released while compacting closes once the compaction ends, even one PI refused", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("released-compaction");
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  await manager.compact(record.id);
  manager.release(record.id);
  assert.equal(started[0]?.disposed, false, "the compaction keeps it open");
  const session = started[0]!;
  const disposed = new Promise<void>((resolve) => { session.dispose = () => { session.disposed = true; resolve(); }; });
  session.emit({ type: "compaction_end", reason: "manual", outcome: "failed", willRetry: false, message: "pi is not running" });
  await disposed;
  assert.equal(manager.isLive(record.id), false);
});

test("prompt-free continuation enters running state and rewind stops it", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("continue");
  manager.ensure(record);
  await waitForBoot(manager, record.id);

  await manager.continueRun(record.id);
  assert.equal(started[0]?.continuations, 1);
  assert.deepEqual(started[0]?.prompts, [], "a runtime that continues prompt-free gets no prompt");
  assert.equal(manager.status(record.id), "running");
  await assert.rejects(() => manager.continueRun(record.id), SessionBusyError);
  await manager.rewind(record.id, "user-1");
  assert.equal(started[0]?.aborts, 1);
  assert.deepEqual(started[0]?.rewoundTo, [{ target: "user-1", excludeUserMessage: undefined }]);
});

test("attachments reach the runtime alongside the prompt", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("attach"));
  await waitForBoot(manager, "attach");

  await manager.prompt("attach", "look at this", [
    { kind: "image", mimeType: "image/png", dataBase64: "AAAA", name: "shot.png" },
    { kind: "file", path: "/tmp/report.pdf", name: "report.pdf" },
  ]);

  assert.deepEqual(started[0]?.attachments.at(-1), [
    { kind: "image", mimeType: "image/png", dataBase64: "AAAA", name: "shot.png" },
    { kind: "file", path: "/tmp/report.pdf", name: "report.pdf" },
  ]);
});

test("models are listed from the runtime that owns the session", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("list"));
  await waitForBoot(manager, "list");

  assert.deepEqual(
    (await manager.models("list")).map((model) => model.id),
    ["sonnet", "gpt"],
  );
});

test("command catalogs come from the owning runtime and wait for boot", async () => {
  const commands: RuntimeCommand[] = [{ name: "skill:testing", description: "Test changes", source: "skill" }];
  class CommandSession extends FakeSession {
    async listCommands() { return commands; }
  }
  const manager = new LiveSessions({ id: "pi", start: async () => new CommandSession() });
  manager.ensure(recordFor("command-list"));
  await assert.rejects(() => manager.commands("command-list"), SessionBusyError);
  await waitForBoot(manager, "command-list");
  assert.deepEqual(await manager.commands("command-list"), commands);
  manager.disposeAll();
  const unsupported = new LiveSessions(factory([]));
  unsupported.ensure(recordFor("no-commands"));
  await waitForBoot(unsupported, "no-commands");
  assert.deepEqual(await unsupported.commands("no-commands"), []);
  unsupported.disposeAll();
});

test("a command settled before acknowledgement does not reappear as an invented transcript turn", async () => {
  class ImmediateCommand extends FakeSession {
    override async prompt() { this.emit({ type: "settled" }); }
  }
  const session = new ImmediateCommand();
  const manager = new LiveSessions({ id: "pi", start: async () => session });
  manager.ensure(recordFor("immediate-command"));
  await waitForBoot(manager, "immediate-command");
  await manager.prompt("immediate-command", "/check");
  assert.equal(manager.status("immediate-command"), "idle");
  assert.deepEqual(manager.transcript("immediate-command"), session.history);
  await manager.prompt("immediate-command", "/check again");
  assert.deepEqual(manager.transcript("immediate-command"), session.history);
  manager.disposeAll();
});

test("the status never claims idle while a prompt would still be refused", async () => {
  // Models pi's real sequence: `turn_end` arrives while the agent is still
  // streaming, and only the settle ends it. Reporting idle at `turn_end` made
  // the UI offer a prompt the server answered with 409.
  class HalfDone implements RuntimeSession {
    sessionId = "pi-2";
    sessionFile: string | undefined = undefined;
    streaming = false;
    #listeners = new Set<(event: RuntimeEvent) => void>();
    get isStreaming(): boolean {
      return this.streaming;
    }
    async prompt(): Promise<void> {
      this.streaming = true;
    }
    subscribe(listener: (event: RuntimeEvent) => void): () => void {
      this.#listeners.add(listener);
      return () => this.#listeners.delete(listener);
    }
    transcript(): TranscriptEntry[] {
      return [];
    }
    dispose(): void {}
    emit(event: RuntimeEvent): void {
      for (const listener of this.#listeners) {
        listener(event);
      }
    }
  }

  const session = new HalfDone();
  const manager = new LiveSessions({ id: "pi", start: async () => session });
  manager.ensure(recordFor("half"));
  await waitForBoot(manager, "half");

  await manager.prompt("half", "go");
  session.emit({ type: "turn_start" });
  session.emit({ type: "turn_end" });

  assert.equal(manager.status("half"), "running", "still streaming, so still running");
  await assert.rejects(() => manager.prompt("half", "again"), SessionBusyError);

  session.streaming = false;
  session.emit({ type: "settled" });
  assert.equal(manager.status("half"), "idle");
  await manager.prompt("half", "now it works");
});

test("a reconnect snapshot replays the projected in-flight turn and settle replaces it with PI history", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("replay"));
  await waitForBoot(manager, "replay");

  await manager.prompt("replay", "stream this");
  started[0]?.emit({ type: "thinking", delta: "checking" });
  started[0]?.emit({ type: "tool_start", id: "call-1", name: "read", args: { path: "a.txt" } });
  started[0]?.emit({ type: "tool_update", id: "call-1", name: "read", output: "par" });
  started[0]?.emit({ type: "tool_end", id: "call-1", name: "read", output: "partial", failed: false });
  // A codemode script still running: its calls so far are in its details.
  const calls = [{ name: "read", args: "{}", status: "running" }];
  started[0]?.emit({ type: "tool_start", id: "call-2", name: "codemode", args: { code: "x" } });
  started[0]?.emit({ type: "tool_update", id: "call-2", name: "codemode", details: { calls } });
  started[0]?.emit({ type: "text", delta: "Hello " });

  const watched = manager.watch("replay", () => {});
  assert.deepEqual(watched.snapshot.transcript.slice(-5), [
    { kind: "message", role: "user", text: "stream this" },
    { model: "anthropic/sonnet", thinkingLevel: "medium", kind: "thinking", text: "checking" },
    {
      model: "anthropic/sonnet", thinkingLevel: "medium",
      kind: "tool", id: "call-1", name: "read", args: { path: "a.txt" }, output: "partial", failed: false,
    },
    {
      model: "anthropic/sonnet", thinkingLevel: "medium",
      kind: "tool", id: "call-2", name: "codemode", args: { code: "x" }, details: { calls },
    },
    { model: "anthropic/sonnet", thinkingLevel: "medium", kind: "message", role: "assistant", text: "Hello " },
  ]);
  assert.equal(watched.snapshot.status, "running");
  watched.unsubscribe();

  started[0]!.history = [
    { kind: "message", role: "user", text: "stream this" },
    { kind: "message", role: "assistant", text: "Hello complete" },
  ];
  started[0]?.emit({ type: "settled" });
  assert.deepEqual(manager.snapshot("replay").transcript, started[0]!.history);
  assert.equal(manager.snapshot("replay").status, "idle");
});

test("streamed transcript rows carry the model and effort they started under, even across a mid-call switch", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("attributed-projection"));
  await waitForBoot(manager, "attributed-projection");
  const session = started[0]!;
  await manager.prompt("attributed-projection", "go");

  session.thinking = "high";
  session.emit({ type: "thinking", delta: "plan" });
  session.emit({ type: "tool_start", id: "call-1", name: "read", args: { path: "a.txt" } });
  // The runtime switches model and effort while the call runs: the row it completes keeps the origin it started under.
  await session.setModel("openai", "gpt");
  session.thinking = "low";
  session.emit({ type: "tool_update", id: "call-1", name: "read", output: "par" });
  session.emit({ type: "tool_end", id: "call-1", name: "read", output: "done", failed: false });
  session.emit({ type: "text", delta: "answer" });

  const watched = manager.watch("attributed-projection", () => {});
  assert.deepEqual(watched.snapshot.transcript.slice(-3), [
    { model: "anthropic/sonnet", thinkingLevel: "high", kind: "thinking", text: "plan" },
    {
      model: "anthropic/sonnet", thinkingLevel: "high",
      kind: "tool", id: "call-1", name: "read", args: { path: "a.txt" }, output: "done", failed: false,
    },
    { model: "openai/gpt", thinkingLevel: "low", kind: "message", role: "assistant", text: "answer" },
  ], "a mid-turn snapshot carries each row's start attribution, and a later row takes the new origin");
  watched.unsubscribe();
});

test("a failed history refresh settles idle without replacing the streamed projection", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("stale-history"));
  await waitForBoot(manager, "stale-history");

  await manager.prompt("stale-history", "new question");
  started[0]?.emit({ type: "text", delta: "fresh streamed answer" });
  const projected = manager.snapshot("stale-history").transcript;
  assert.notDeepEqual(projected, started[0]!.history);

  started[0]?.emit({ type: "settled", historyRefreshed: false });

  assert.deepEqual(manager.snapshot("stale-history").transcript, projected);
  assert.equal(manager.snapshot("stale-history").status, "idle");
});

test("fast mode is saved with the session and turned back on when it boots again", async () => {
  class FastSession extends FakeSession {
    fast = false;
    currentFast(): boolean { return this.fast; }
    async setFast(on: boolean): Promise<void> { this.fast = on; }
  }
  const started: FastSession[] = [];
  const runtime: AgentRuntime = { id: "pi", start: async () => { const session = new FastSession(); started.push(session); return session; } };
  const manager = new LiveSessions(runtime);
  manager.ensure(recordFor("fast"));
  await waitForBoot(manager, "fast");
  const messages: SessionStreamMessage[] = [];
  manager.subscribe("fast", (message) => messages.push(message));
  assert.equal(manager.snapshot("fast").fast, false);

  assert.equal(await manager.setFast("fast", true), true);
  assert.equal((await stored("fast"))?.fast, true);
  assert.ok(messages.some((message) => message.kind === "fast" && message.fast));
  manager.disposeAll();

  const restarted = new LiveSessions(runtime);
  restarted.ensure((await stored("fast"))!);
  await waitForBoot(restarted, "fast");
  assert.equal(started[1]?.fast, true);
  assert.equal(restarted.snapshot("fast").fast, true);
  await restarted.setFast("fast", false);
  assert.equal((await stored("fast"))?.fast, undefined);
  restarted.disposeAll();
});

test("Autonomous mode is saved with the session, turned back on when it boots again, and never offered in a bot's chat", async () => {
  class AutonomousSession extends FakeSession {
    autonomous = false;
    currentAutonomous(): boolean { return this.autonomous; }
    async setAutonomous(on: boolean): Promise<void> { this.autonomous = on; }
  }
  const started: AutonomousSession[] = [];
  const runtime: AgentRuntime = { id: "pi", start: async () => { const session = new AutonomousSession(); started.push(session); return session; } };
  const manager = new LiveSessions(runtime);
  const changes: Array<[string, boolean]> = [];
  manager.watchAutonomy((id, on) => changes.push([id, on]));
  manager.ensure(recordFor("autonomous"));
  await waitForBoot(manager, "autonomous");
  const messages: SessionStreamMessage[] = [];
  manager.subscribe("autonomous", (message) => messages.push(message));
  assert.equal(manager.snapshot("autonomous").autonomous, false);

  assert.equal(await manager.setAutonomous("autonomous", true), true);
  assert.equal(manager.isAutonomous("autonomous"), true);
  assert.equal(await manager.setAutonomous("autonomous", true), true);
  assert.deepEqual(changes, [["autonomous", true]], "only a change is told");
  assert.equal((await stored("autonomous"))?.autonomous, true);
  assert.ok(messages.some((message) => message.kind === "autonomous" && message.autonomous));
  manager.disposeAll();

  const restarted = new LiveSessions(runtime);
  restarted.ensure((await stored("autonomous"))!);
  await waitForBoot(restarted, "autonomous");
  assert.equal(started[1]?.autonomous, true);
  assert.equal(restarted.snapshot("autonomous").autonomous, true);
  await restarted.setAutonomous("autonomous", false);
  assert.equal((await stored("autonomous"))?.autonomous, undefined);

  restarted.ensure({ ...recordFor("chief-chat"), bot: "chief" });
  await waitForBoot(restarted, "chief-chat");
  assert.equal(restarted.snapshot("chief-chat").autonomous, undefined);
  await assert.rejects(restarted.setAutonomous("chief-chat", true), /A bot's chat or a subagent has no Autonomous mode/u);
  const now = new Date().toISOString();
  restarted.ensure({ ...recordFor("worker-child"), parentId: "autonomous", subagent: { taskId: "task", task: "Check it", status: "running", startedAt: now, updatedAt: now } });
  await waitForBoot(restarted, "worker-child");
  assert.equal(restarted.snapshot("worker-child").autonomous, undefined);
  await assert.rejects(restarted.setAutonomous("worker-child", true), /A bot's chat or a subagent has no Autonomous mode/u);
  restarted.disposeAll();
});

test("an Autonomous session's goal waits for its chief instead of continuing by itself", async () => {
  class AutonomousSession extends FakeSession {
    autonomous = false;
    currentAutonomous(): boolean { return this.autonomous; }
    async setAutonomous(on: boolean): Promise<void> { this.autonomous = on; }
  }
  const started: AutonomousSession[] = [];
  const runtime: AgentRuntime = { id: "pi", start: async () => { const session = new AutonomousSession(); started.push(session); return session; } };
  const manager = new LiveSessions(runtime);
  let claims = 0;
  manager.setGoalContinuation(async () => (claims += 1) === 1 ? "Continue the goal." : undefined);
  const ends: import("./sessions/live-sessions.ts").RunEnd[] = [];
  manager.watchRunEnds((end) => ends.push(end));
  const id = `autonomous-goal-${crypto.randomUUID()}`;
  manager.ensure(recordFor(id));
  await waitForBoot(manager, id);
  const session = started[0]!;

  await manager.prompt(id, "first");
  session.emit({ type: "settled" });
  await waitFor("the goal to continue by itself", () => session.prompts.at(-1) === "Continue the goal.");
  session.emit({ type: "settled" });
  await waitFor("that run to end", () => ends.length === 1);

  await manager.setAutonomous(id, true);
  await manager.prompt(id, "second");
  session.emit({ type: "settled" });
  await waitFor("the autonomous run to end", () => ends.length === 2, { state: () => ends });
  assert.deepEqual(session.prompts, ["first", "Continue the goal.", "second"]);
  assert.equal(claims, 2, "the autonomous run never asked for a continuation");
  manager.disposeAll();
});

test("queue, thinking and questions share the reconnect snapshot and delegate commands", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("controls"));
  await waitForBoot(manager, "controls");

  await manager.steer("controls", "change direction");
  await manager.followUp("controls", "then summarize");
  await manager.setThinking("controls", "high");
  assert.deepEqual(started[0]?.steered, ["change direction"]);
  assert.deepEqual(started[0]?.followedUp, []);
  assert.deepEqual(started[0]?.prompts, ["then summarize"]);

  const question: RuntimeQuestion = { id: "q-1", method: "input", title: "Name", placeholder: "value" };
  started[0]?.emit({
    type: "queue_update",
    queue: { steering: ["change direction"], followUp: ["then summarize"] },
  });
  started[0]?.emit({ type: "question", question });
  assert.equal(manager.status("controls"), "waiting");
  assert.deepEqual(manager.snapshot("controls"), {
    transcript: [
      { kind: "message", role: "user", text: "hello" },
      { kind: "message", role: "user", text: "then summarize" },
    ],
    status: "waiting",
    model: { provider: "anthropic", id: "sonnet", name: "Sonnet" },
    thinking: "high",
    queue: { steering: ["change direction"], followUp: ["then summarize"] },
    questions: [question],
    subagents: [],
  });

  await manager.respondQuestion("controls", "q-1", { value: "Ada" });
  assert.deepEqual(started[0]?.questionResponses, [{ id: "q-1", response: { value: "Ada" } }]);
  assert.deepEqual(manager.snapshot("controls").questions, []);
  assert.equal(manager.status("controls"), "running");

  const confirm: RuntimeQuestion = { id: "q-2", method: "confirm", title: "Continue?", message: "Proceed" };
  started[0]?.emit({ type: "question", question: confirm });
  await manager.cancelQuestion("controls", "q-2");
  assert.deepEqual(started[0]?.questionResponses.at(-1), { id: "q-2", cancelled: true });
});

test("Stop on a waiting question leaves an idle session, not a stale question", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("stopped-card"));
  await waitForBoot(manager, "stopped-card");
  await manager.prompt("stopped-card", "ship it when done");
  const decision: RuntimeQuestion = { id: "d-1", method: "input", title: "Ship it?" };
  started[0]!.questions = [decision];
  started[0]!.emit({ type: "question", question: decision });
  assert.equal(manager.status("stopped-card"), "waiting");

  // Stop aborts the run; PI ends the turn and drops its UI request.
  await manager.abort("stopped-card");
  started[0]!.questions = [];
  started[0]!.emit({ type: "settled" });

  assert.equal(manager.status("stopped-card"), "idle");
  assert.deepEqual(manager.snapshot("stopped-card").questions, []);
  await manager.rewind("stopped-card", "user-1");
  assert.equal(started[0]!.rewoundTo.at(-1)?.target, "user-1");
});

test("a pending secret request is shown as a question and leaves the session waiting", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  let pending: SecretQuestion[] = [];
  manager.setHuiQuestionProvider((id) => id === "secret" ? pending : []);
  manager.ensure(recordFor("secret"));
  await waitForBoot(manager, "secret");
  await manager.prompt("secret", "log the workspace in");
  const updates: string[] = [];
  manager.watchStatuses((update) => { if (update.id === "secret") updates.push(update.status); });

  pending = [{ id: "secret-1", method: "secret", title: "Approval code", message: "Finish the login." }];
  manager.notifySnapshot("secret");
  assert.equal(manager.status("secret"), "waiting");
  assert.deepEqual(manager.snapshot("secret").questions, pending);

  pending = [];
  manager.notifySnapshot("secret");
  assert.equal(manager.status("secret"), "running");
  assert.deepEqual(manager.snapshot("secret").questions, []);
  assert.deepEqual(updates, ["waiting", "running"], "the session list follows the wait");
});

test("HUI-owned follow-ups can be edited, reordered, removed and steered before delivery", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("editable-queue"));
  await waitForBoot(manager, "editable-queue");

  await manager.prompt("editable-queue", "active turn");
  await manager.followUp("editable-queue", "first");
  await manager.followUp("editable-queue", "second");
  await manager.followUp("editable-queue", "third");

  const [first, second, third] = manager.snapshot("editable-queue").queue.items ?? [];
  assert.ok(first && second && third);
  manager.editFollowUp("editable-queue", second.id, "second edited");
  manager.moveFollowUp("editable-queue", second.id, 0);
  manager.removeFollowUp("editable-queue", first.id);
  await manager.steerFollowUp("editable-queue", third.id);

  assert.deepEqual(started[0]?.steered, ["third"]);
  assert.deepEqual(manager.snapshot("editable-queue").queue.items, [
    { id: second.id, text: "second edited", mode: "followUp" },
  ]);

  started[0]?.emit({ type: "settled" });
  await waitFor("the edited follow-up to be sent", () => (started[0]?.prompts.length ?? 0) >= 2, {
    state: () => ({ prompts: started[0]?.prompts, queue: manager.snapshot("editable-queue").queue }),
  });
  assert.deepEqual(started[0]?.prompts, ["active turn", "second edited"]);
  assert.equal(manager.snapshot("editable-queue").queue.items, undefined);
});

test("a queued follow-up keeps its attachments through an edit and hands them to the runtime when steered", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("queued-steer"));
  await waitForBoot(manager, "queued-steer");
  const attachments: readonly PromptAttachment[] = [
    { kind: "image", mimeType: "image/png", dataBase64: "iVBORw0KGgo=", name: "shot.png" },
    { kind: "file", path: "/tmp/hui/notes.pdf", name: "notes.pdf" },
  ];

  await manager.prompt("queued-steer", "active turn");
  await manager.followUp("queued-steer", "look at these", attachments);
  const queued = manager.snapshot("queued-steer").queue.items?.[0];
  assert.ok(queued, "the follow-up waits in HUI's own editable queue");

  // Editing changes the text alone: the row keeps the files it will send.
  manager.editFollowUp("queued-steer", queued.id, "look at these and these");
  assert.deepEqual(manager.snapshot("queued-steer").queue.items, [{
    id: queued.id, text: "look at these and these", mode: "followUp",
    attachments: [{ name: "shot.png", kind: "image", mimeType: "image/png" }, { name: "notes.pdf", kind: "file" }],
  }]);

  // Steering delivers the edited text together with both attachments, and drains the row.
  await manager.steerFollowUp("queued-steer", queued.id);
  assert.deepEqual(started[0]?.steered, ["look at these and these"]);
  assert.deepEqual(started[0]?.steerAttachments, [attachments], "the steer carries the image's bytes and the file's path");
  assert.equal(manager.snapshot("queued-steer").queue.items, undefined);
  manager.disposeAll();
});

/** A worker connection scripted in memory: a prompt streams on the worker
 * until `settle`, and `hold` keeps the next prompt on its way there. A start
 * fails with `unreachable` while it is set, as a worker HUI cannot reach. */
function scriptedWorker() {
  const calls: string[] = [];
  let streaming = false;
  let seq = 1;
  let sink!: Parameters<typeof workers.startSession>[4];
  let held: Promise<void> | undefined;
  const state = () => ({ sessionId: "remote", isStreaming: streaming, resumesInterruptedRuns: true });
  const control = {
    starts: 0,
    /** The conversation as the worker holds it. */
    history: [] as TranscriptEntry[],
    unreachable: undefined as RuntimeUnreachableError | undefined,
  };
  vi.spyOn(workers, "startSession").mockImplementation(async (...args: Parameters<typeof workers.startSession>) => {
    control.starts += 1;
    if (control.unreachable) throw control.unreachable;
    sink = args[4];
    return {
      started: { state: state(), seq: ++seq, transcript: [...control.history], methods: ["followUp"] },
      call: async (method: string, callArgs: unknown[]) => {
        calls.push(`${method}:${String(callArgs[0])}`);
        if (method === "prompt") {
          await held;
          streaming = true;
        }
        return { state: state(), seq: ++seq };
      },
      transcript: async () => [],
      dispose: () => undefined,
    };
  });
  return Object.assign(control, {
    calls,
    /** The worker goes on with a run of its own. */
    stream(): void {
      streaming = true;
    },
    hold(): () => void {
      let release!: () => void;
      held = new Promise((resolve) => { release = resolve; });
      return () => { held = undefined; release(); };
    },
    settle(): void {
      streaming = false;
      sink.receive({ event: { type: "settled" }, state: state(), seq: ++seq });
    },
    /** The gateway loses the worker, where the run settles meanwhile. */
    lose(reconnecting?: boolean): void {
      streaming = false;
      sink.lost(reconnecting === undefined ? undefined : new RuntimeUnreachableError("Connection lost.", reconnecting));
    },
    /** Only the connection drops; the run goes on there. */
    drop(reconnecting: boolean): void {
      sink.lost(new RuntimeUnreachableError("Connection lost.", reconnecting));
    },
  });
}

test("a worker session hands a follow-up to its runtime only while a run streams there and none waits in HUI's queue", async () => {
  const worker = scriptedWorker();
  const id = "remote-follow-up";
  const manager = new LiveSessions(factory([]));
  manager.ensure({ ...recordFor(id), worker: "w" });
  await waitForBoot(manager, id);
  // Running on the worker, it queues there and runs even if the gateway leaves.
  await manager.prompt(id, "first turn");
  await manager.followUp(id, "while running");
  assert.deepEqual(worker.calls, ["prompt:first turn", "followUp:while running"]);
  worker.settle();
  await waitForStatus(manager, id, "idle");

  const release = worker.hold();
  const prompted = manager.prompt(id, "second turn");
  // The prompt is still on its way: HUI keeps the follow-up, editable, behind it,
  await manager.followUp(id, "A");
  release();
  await prompted;
  // and keeps one sent once the run streams behind that one.
  await manager.followUp(id, "B");
  assert.deepEqual(manager.snapshot(id).queue.items?.map((item) => item.text), ["A", "B"]);
  worker.settle();
  await waitFor("the first held follow-up", () => worker.calls.length === 4, { state: () => worker.calls });
  worker.settle();
  await waitFor("the second held follow-up", () => worker.calls.length === 5, { state: () => worker.calls });
  assert.deepEqual(worker.calls.slice(2), ["prompt:second turn", "prompt:A", "prompt:B"]);
  manager.disposeAll();
});

test("follow-ups HUI holds for an unreachable worker session hold up a gateway restart and run once it reattaches", async () => {
  const worker = scriptedWorker();
  const id = "remote-reattach-follow-up";
  const record = { ...recordFor(id), worker: "w" };
  const manager = new LiveSessions(factory([]));
  manager.ensure(record);
  await waitForBoot(manager, id);
  const release = worker.hold();
  const prompted = manager.prompt(id, "turn");
  await manager.followUp(id, "held here");
  release();
  await prompted;
  worker.lose(true);
  await waitForStatus(manager, id, "reconnecting");
  assert.equal(manager.blockingWorkCount, 1, "the follow-up HUI holds would be lost by a gateway restart");
  manager.stopReconnecting(id);
  assert.equal(manager.status(id), "disconnected");
  assert.equal(manager.blockingWorkCount, 1);
  manager.ensure(record, true);
  await waitFor("the held follow-up", () => worker.calls.length === 2, { state: () => worker.calls });
  assert.deepEqual(worker.calls, ["prompt:turn", "prompt:held here"]);
  manager.disposeAll();
});

/** Every message a session's streams receive. */
function messagesOf(manager: InstanceType<typeof LiveSessions>, id: string): SessionStreamMessage[] {
  const seen: SessionStreamMessage[] = [];
  manager.subscribe(id, (message) => seen.push(message));
  return seen;
}

const failures = (seen: readonly SessionStreamMessage[]) =>
  seen.filter((message) => message.kind === "closed" || (message.kind === "event" && message.event.type === "error")
    || (message.kind === "status" && message.status === "error"));

test("a worker session whose connection drops is reconnecting, not failed, and comes back caught up", async () => {
  const worker = scriptedWorker();
  const id = "remote-drop";
  const record = { ...recordFor(id), worker: "w" };
  const manager = new LiveSessions(factory([]));
  manager.ensure(record);
  await waitForBoot(manager, id);
  await manager.prompt(id, "long task");
  const seen = messagesOf(manager, id);
  worker.drop(true);
  await waitForStatus(manager, id, "reconnecting");
  assert.deepEqual(failures(seen), [], "a dropped connection is neither an error nor a dead stream");
  assert.deepEqual(manager.transcript(id).map((entry) => entry.kind === "message" ? entry.text : entry.kind), ["long task"]);
  assert.equal(manager.blockingWorkCount, 0, "the run goes on there, so a gateway restart loses nothing");
  // Opening it again waits for HUI's own reconnect rather than starting one.
  manager.ensure(record);
  assert.equal(worker.starts, 1);
  await assert.rejects(manager.prompt(id, "more"), (error: unknown) =>
    error instanceof SessionBusyError && /reconnecting/u.test(error.message));
  await assert.rejects(manager.followUp(id, "more"), SessionBusyError);

  worker.history = [{ kind: "message", role: "user", text: "long task" }, { kind: "message", role: "assistant", text: "done there" }];
  worker.stream();
  manager.ensure(record, true);
  assert.equal(manager.status(id), "reconnecting", "reattaching is still reconnecting, not a fresh start");
  await waitForStatus(manager, id, "running");
  assert.equal(worker.starts, 2);
  assert.deepEqual(manager.transcript(id).map((entry) => entry.kind === "message" ? entry.text : entry.kind), ["long task", "done there"]);
  assert.deepEqual(failures(seen), []);
  manager.disposeAll();
});

test("a worker session HUI stopped reconnecting is disconnected until it is reattached explicitly", async () => {
  const worker = scriptedWorker();
  const id = "remote-disconnected";
  const record = { ...recordFor(id), worker: "w" };
  const manager = new LiveSessions(factory([]));
  manager.ensure(record);
  await waitForBoot(manager, id);
  const seen = messagesOf(manager, id);
  worker.drop(true);
  await waitForStatus(manager, id, "reconnecting");
  manager.stopReconnecting(id);
  assert.equal(manager.status(id), "disconnected");
  // Opening it must not reconnect a worker the user disconnected.
  manager.ensure(record);
  assert.equal(worker.starts, 1);
  await assert.rejects(manager.prompt(id, "hello"), (error: unknown) =>
    error instanceof SessionBusyError && /Reconnect/u.test(error.message));
  assert.equal(manager.blockingWorkCount, 0);
  manager.ensure(record, true);
  await waitForBoot(manager, id);
  assert.equal(worker.starts, 2);
  assert.deepEqual(failures(seen), []);

  // A user disconnect (or removal) reports it directly.
  worker.drop(false);
  await waitForStatus(manager, id, "disconnected");
  assert.deepEqual(failures(seen), []);
  manager.disposeAll();
});

test("a run that finished on the worker while HUI was away settles for what waits on it when HUI reattaches", async () => {
  const worker = scriptedWorker();
  const id = "remote-settled-away";
  let records: SessionRecord[] = [{ ...recordFor(id), worker: "w" }];
  // As the gateway reattaches: with the record the registry holds.
  const reattach = () => manager.ensure(records[0]!, true);
  const manager = new LiveSessions(factory([]), async (mutate) => (records = [...mutate(records)]));
  manager.ensure(records[0]!);
  await waitForBoot(manager, id);
  await manager.prompt(id, "long task");
  const seen = messagesOf(manager, id);
  worker.lose(true);
  await waitForStatus(manager, id, "reconnecting");
  worker.history = [{ kind: "message", role: "user", text: "long task" }, { kind: "message", role: "assistant", text: "done there" }];
  reattach();
  await waitForBoot(manager, id);
  const settled = () => seen.filter((message) => message.kind === "event" && message.event.type === "settled").length;
  await waitFor("the settled event", () => settled() === 1, { state: () => seen.map((message) => message.kind) });
  assert.equal(records[0]!.runStartedAt, undefined, "the run is no longer unfinished work");
  // Reattaching to a session with no run in flight settles nothing.
  worker.lose(true);
  await waitForStatus(manager, id, "reconnecting");
  reattach();
  await waitForBoot(manager, id);
  assert.equal(settled(), 1);
  manager.disposeAll();
});

test("a worker HUI cannot reach leaves a session reconnecting while HUI retries, else disconnected", async () => {
  const worker = scriptedWorker();
  const manager = new LiveSessions(factory([]));
  worker.unreachable = new RuntimeUnreachableError("Connection refused", true);
  const record = { ...recordFor("remote-unreachable"), worker: "w" };
  const seen = messagesOf(manager, record.id);
  manager.ensure(record);
  await waitForStatus(manager, record.id, "reconnecting");

  worker.unreachable = new RuntimeUnreachableError("ssh: connect to host devbox: Connection refused", false);
  manager.ensure(record, true);
  await waitForStatus(manager, record.id, "disconnected");
  assert.deepEqual(failures(seen), [], "no failure banner: the session may well be running there");
  manager.ensure(record);
  assert.equal(worker.starts, 2, "an open does not retry a disconnected worker");

  worker.unreachable = undefined;
  manager.ensure(record, true);
  await waitForBoot(manager, record.id);
  assert.deepEqual(failures(seen), []);
  manager.disposeAll();
});

test("a consumed queued instruction becomes a visible user turn before settlement", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const seen: SessionStreamMessage[] = [];
  manager.ensure(recordFor("queue-delivery"));
  manager.subscribe("queue-delivery", (message) => seen.push(message));
  await waitForBoot(manager, "queue-delivery");

  started[0]?.emit({
    type: "queue_update",
    queue: { steering: ["redirect", "redirect"], followUp: ["then summarize"] },
  });
  started[0]?.emit({
    type: "queue_update",
    queue: { steering: ["redirect"], followUp: ["then summarize"] },
  });

  assert.deepEqual(manager.snapshot("queue-delivery").transcript.at(-1), {
    kind: "message",
    role: "user",
    text: "redirect",
  });
  assert.equal(
    seen.some(
      (message) => {
        if (message.kind !== "snapshot") return false;
        const last = message.snapshot.transcript.at(-1);
        return last?.kind === "message" && last.text === "redirect";
      },
    ),
    true,
    "open browsers receive the promoted user turn without waiting for settled",
  );
});

test("sending steers now refuses an empty queue and a runtime that keeps its queue, without stopping anything", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("steer-refusals"));
  await waitForBoot(manager, "steer-refusals");
  const session = started[0]!;
  session.queue = { steering: ["How is it going?"], followUp: [] };

  await assert.rejects(manager.steerNow("steer-refusals"), /keeps its steered messages through Stop/u);
  assert.equal(session.aborts, 0, "a runtime that keeps its queue is not stopped for nothing");

  session.queue = { steering: [], followUp: [] };
  session.takeSteeringQueue = async () => [...session.queue.steering];
  await assert.rejects(manager.steerNow("steer-refusals"), /no steered messages/u);
  assert.equal(session.aborts, 0, "an empty queue has nothing to send");
});

test("a pending question is claimed before awaiting PI so double-submit cannot answer twice", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  manager.ensure(recordFor("question-race"));
  await waitForBoot(manager, "question-race");
  started[0]?.emit({
    type: "question",
    question: { id: "q-race", method: "confirm", title: "Continue?", message: "Only once" },
  });

  const first = manager.respondQuestion("question-race", "q-race", { confirmed: true });
  await assert.rejects(
    () => manager.respondQuestion("question-race", "q-race", { confirmed: false }),
    /Unknown question/,
  );
  await first;
  assert.equal(started[0]?.questionResponses.length, 1);
});

test("a runtime without prompt-free continuation resumes with the continuation prompt", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const record = recordFor("continue-durable");
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  // Durable keeps conversation state but has no prompt-free resume primitive.
  Object.assign(started[0]!, { continueRun: undefined });

  await manager.continueRun(record.id);

  assert.deepEqual(started[0]?.prompts, [CONTINUE_AFTER_ERROR_PROMPT], "the run goes on through HUI's continuation prompt");
  assert.equal(started[0]?.continuations, 0);
  assert.equal(manager.status(record.id), "running", "the prompt path starts the turn instead of throwing");
  const transcript = manager.transcript(record.id);
  assert.deepEqual(transcript.at(-1), { kind: "message", role: "user", text: CONTINUE_AFTER_ERROR_PROMPT }, "the prompt is a visible user turn");
  await assert.rejects(() => manager.continueRun(record.id), SessionBusyError, "the resumed run is the session's only one");
  started[0]!.emit({ type: "settled" });
  assert.equal(manager.status(record.id), "idle", "the resumed turn settles back to idle");
  manager.disposeAll();
});

test("continue after a normally completed turn sends a continuation prompt", async () => {
  class Done extends FakeSession {
    override async continueRun(): Promise<void> { throw new Error("The active branch already ends with a completed assistant response."); }
  }
  const started: FakeSession[] = [];
  const manager = new LiveSessions({ id: "pi", start: async () => { const s = new Done(); started.push(s); return s; } } as never);
  const record = recordFor("continue-done");
  manager.ensure(record);
  await waitForBoot(manager, record.id);
  await manager.continueRun(record.id);
  assert.match(started[0]!.prompts.at(-1) ?? "", /^Continue from where you left off/);
});

test("deleting a parent closes descendant runtimes and blocks stale child opens", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const parent = recordFor("tree-parent");
  const child = { ...recordFor("tree-child"), parentId: parent.id };
  const grandchild = { ...recordFor("tree-grandchild"), parentId: child.id };
  const outside = recordFor("tree-outside");
  const records = [parent, child, grandchild, outside];
  for (const row of records) { manager.ensure(row); await waitForBoot(manager, row.id); }
  let stored = records;
  for (const calls of Object.values(cleanedUp)) calls.length = 0;
  const closedTerminals = vi.spyOn(terminals, "closeOwner");
  await deleteSession(parent.id, manager, async (mutate) => { stored = [...mutate(stored)]; return stored; });
  assert.deepEqual(stored.map((r) => r.id), [outside.id]);
  assert.deepEqual(started.map((runtime) => runtime.disposed), [true, true, true, false]);
  for (const row of [parent, child, grandchild]) assert.equal(manager.ensure(row), false);
  const tree = [parent.id, child.id, grandchild.id].sort();
  for (const calls of [...Object.values(cleanedUp), closedTerminals.mock.calls.map(([owner]) => owner)]) assert.deepEqual([...calls].sort(), tree);
  closedTerminals.mockRestore();
  manager.disposeAll();
});

test("a session whose interrupted run was resumed at boot stays marked until the manager is disposed", async () => {
  const started: FakeSession[] = [];
  const manager = new LiveSessions(factory(started));
  const id = `boot-resumed-${crypto.randomUUID()}`;
  assert.equal(manager.wasBootResumed(id), false);
  manager.markBootResumed(id);
  assert.equal(manager.wasBootResumed(id), true);
  assert.equal(manager.wasBootResumed(`${id}-other`), false, "another session is not marked by it");
  await manager.disposeAll();
  assert.equal(manager.wasBootResumed(id), false, "disposal forgets the marks of the boot it described");
});
