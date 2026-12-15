import assert from "node:assert/strict";
import { test } from "vitest";
import {
  FINISHED_MONITOR_TTL_MS,
  latestBatchSessionIds,
  MAX_MONITORED_CHILDREN,
  SubagentMonitor,
  WAITING_FALLBACK,
} from "./subagent-monitor.ts";
import type { SessionSnapshot, SessionStreamMessage } from "./live-sessions.ts";
import type { RuntimeModel, RuntimeUsage } from "../runtimes/types.ts";

function snapshot(patch: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    transcript: [],
    status: "running",
    queue: { steering: [], followUp: [] },
    questions: [],
    subagents: [],
    ...patch,
  };
}

/** One child's session stream: what `LiveSessions.watch` hands a subscriber, without a runtime. */
function stream(initial: SessionSnapshot) {
  let subscriber: ((message: SessionStreamMessage) => void) | undefined;
  const watched: string[] = [];
  let unsubscribes = 0;
  return {
    watch(sessionId: string, callback: (message: SessionStreamMessage) => void) {
      watched.push(sessionId);
      subscriber = callback;
      return {
        snapshot: initial,
        unsubscribe: () => {
          unsubscribes += 1;
          subscriber = undefined;
        },
      };
    },
    emit(message: SessionStreamMessage) {
      subscriber?.(message);
    },
    watched,
    unsubscribes: () => unsubscribes,
    subscribed: () => subscriber !== undefined,
  };
}

function harness(initial: SessionSnapshot = snapshot()) {
  const child = stream(initial);
  const notified: string[] = [];
  const usage = new Map<string, RuntimeUsage | undefined>();
  let clock = 5_000;
  const monitor = new SubagentMonitor({
    watch: (sessionId, callback) => child.watch(sessionId, callback),
    usage: (sessionId) => usage.get(sessionId),
    now: () => clock,
    notify: (parentId) => notified.push(parentId),
  });
  return {
    monitor,
    child,
    notified,
    usage,
    clock: {
      get: () => clock,
      set: (value: number) => { clock = value; },
      advance: (ms: number) => { clock += ms; },
    },
  };
}

const model: RuntimeModel = { provider: "gateway", id: "opus", name: "Opus" };
const wellFormed = (value: string) => (value as unknown as { isWellFormed(): boolean }).isWellFormed();

test("a child's tool call becomes a running step and its end closes it with the time it took", () => {
  const state = harness();
  state.monitor.watch({ id: "child-1", parentId: "parent-1", model: "gateway/fallback" });
  assert.deepEqual(state.monitor.facts("child-1"), { model: "gateway/fallback" });
  assert.deepEqual(state.notified, [], "seeding the first snapshot is not a change to report");

  state.child.emit({ kind: "event", event: { type: "tool_start", id: "t1", name: "bash", args: { command: "npm test" } } });
  const [running] = state.monitor.facts("child-1")?.steps ?? [];
  assert.deepEqual(
    { tool: running?.tool, kind: running?.kind, mark: running?.mark, label: running?.label, detail: running?.detail, state: running?.state, startedAt: running?.startedAt, tookMs: running?.tookMs },
    { tool: "bash", kind: "run", mark: "npm", label: "Running npm test", detail: "npm test", state: "running", startedAt: 5_000, tookMs: undefined },
  );
  assert.deepEqual(state.notified, ["parent-1"]);

  state.clock.advance(1_500);
  state.child.emit({ kind: "event", event: { type: "tool_end", id: "t1", name: "bash", output: "passed\n" } });
  const [done] = state.monitor.facts("child-1")?.steps ?? [];
  assert.deepEqual(
    { label: done?.label, state: done?.state, tookMs: done?.tookMs, output: done?.output, startedAt: done?.startedAt },
    { label: "Ran npm test", state: "done", tookMs: 1_500, output: "passed", startedAt: 5_000 },
  );
  assert.deepEqual(state.notified, ["parent-1", "parent-1"]);

  // A failed call keeps its failure and the same finished phrasing.
  state.child.emit({ kind: "event", event: { type: "tool_start", id: "t2", name: "read", args: { path: "/repo/a.ts" } } });
  state.clock.advance(200);
  state.child.emit({ kind: "event", event: { type: "tool_end", id: "t2", name: "read", failed: true, output: "no such file" } });
  const steps = state.monitor.facts("child-1")?.steps ?? [];
  assert.deepEqual(steps.map((step) => [step.id, step.state, step.label, step.tookMs]), [
    ["t1", "done", "Ran npm test", 1_500],
    ["t2", "failed", "Read a.ts", 200],
  ]);
});

test("streaming output updates the preview without telling the parent, and the end keeps it", () => {
  const state = harness();
  state.monitor.watch({ id: "child-1", parentId: "parent-1" });
  state.child.emit({ kind: "event", event: { type: "tool_start", id: "t1", name: "bash", args: { command: "npm run logs" } } });
  assert.equal(state.notified.length, 1);

  state.child.emit({ kind: "event", event: { type: "tool_update", id: "t1", name: "bash", output: "line 1\n" } });
  state.child.emit({ kind: "event", event: { type: "tool_update", id: "t1", name: "bash", output: "line 1\nline 2" } });
  // The same preview again, and an update carrying no output at all, change nothing.
  state.child.emit({ kind: "event", event: { type: "tool_update", id: "t1", name: "bash", output: "line 1\nline 2" } });
  state.child.emit({ kind: "event", event: { type: "tool_update", id: "t1", name: "bash" } });
  assert.equal(state.notified.length, 1, "an output preview is not a new fact for the parent");
  assert.equal(state.monitor.facts("child-1")?.steps?.[0]?.output, "line 1 line 2");

  // An end with no output of its own keeps what the previews already showed.
  state.child.emit({ kind: "event", event: { type: "tool_end", id: "t1", name: "bash" } });
  assert.equal(state.monitor.facts("child-1")?.steps?.[0]?.output, "line 1 line 2");
  assert.equal(state.notified.length, 2);
});

test("model and cost come from the child's snapshot and its live usage, and zero is a fact", () => {
  const state = harness(snapshot({
    model,
    usage: { contextTokens: null, contextWindow: 0, percent: null, inputTokens: 0, outputTokens: 0, costUsd: 0.2, sessionCost: { usd: 0.12, source: "provider report", asOf: 10 } },
  }));
  state.monitor.watch({ id: "child-1", parentId: "parent-1", model: "gateway/fallback" });
  assert.deepEqual(state.monitor.facts("child-1"), { model: "Opus", provider: "gateway", costUsd: 0.12 });
  assert.deepEqual(state.notified, []);

  // Usage the runtime reports now wins over the frame it was seeded with.
  state.usage.set("child-1", { contextTokens: null, contextWindow: 0, percent: null, inputTokens: 0, outputTokens: 0, costUsd: 0.3 });
  assert.equal(state.monitor.facts("child-1")?.costUsd, 0.3);
  state.usage.set("child-1", { contextTokens: null, contextWindow: 0, percent: null, inputTokens: 0, outputTokens: 0, costUsd: null, sessionCost: { usd: 0.31, source: "provider report", asOf: 20 } });
  assert.equal(state.monitor.facts("child-1")?.costUsd, 0.31);
  // A runtime that has spent nothing yet reports zero, and zero is drawn, not dropped.
  state.usage.set("child-1", { contextTokens: null, contextWindow: 0, percent: null, inputTokens: 0, outputTokens: 0, costUsd: 0 });
  assert.equal(state.monitor.facts("child-1")?.costUsd, 0);
  state.usage.set("child-1", { contextTokens: null, contextWindow: 0, percent: null, inputTokens: 0, outputTokens: 0, costUsd: null });
  assert.equal(state.monitor.facts("child-1")?.costUsd, 0.12, "an unpriced usage keeps the cached cost");

  // A model switch reaches the card through the model frame and through a later snapshot.
  state.child.emit({ kind: "model", model: { provider: "gateway", id: "fast", name: "Fast" } });
  assert.equal(state.monitor.facts("child-1")?.model, "Fast");
  assert.deepEqual(state.notified, ["parent-1"]);
  state.child.emit({ kind: "model", model: { provider: "gateway", id: "fast", name: "Fast" } });
  assert.deepEqual(state.notified, ["parent-1"], "the same model again is not news");
  state.child.emit({ kind: "snapshot", snapshot: snapshot({ model: { provider: "gateway", id: "opus", name: "" } }) });
  assert.equal(state.monitor.facts("child-1")?.model, "gateway/opus", "a model with no name is its provider and id");
  assert.equal(state.monitor.facts("child-1")?.costUsd, 0.12);
});

test("a question holds the card in waiting until it is answered, settled or the child stops waiting", () => {
  const state = harness();
  state.monitor.watch({ id: "child-1", parentId: "parent-1" });
  assert.equal(state.monitor.facts("child-1")?.waiting, undefined);

  state.child.emit({ kind: "event", event: { type: "question", question: { id: "q1", method: "input", title: "Which branch?" } } });
  assert.equal(state.monitor.facts("child-1")?.waiting, "Which branch?");
  assert.equal(state.notified.length, 1);

  state.child.emit({ kind: "event", event: { type: "settled" } });
  assert.equal(state.monitor.facts("child-1")?.waiting, undefined);
  assert.equal(state.notified.length, 2);

  // A waiting status with nothing to name yet falls back to the plain sentence, and keeps a named question.
  state.child.emit({ kind: "status", status: "waiting" });
  assert.equal(state.monitor.facts("child-1")?.waiting, WAITING_FALLBACK);
  state.child.emit({ kind: "snapshot", snapshot: snapshot({ status: "waiting", questions: [{ id: "q2", method: "confirm", title: "Ship it?", message: "Publish?" }] }) });
  assert.equal(state.monitor.facts("child-1")?.waiting, "Ship it?");
  state.child.emit({ kind: "status", status: "running" });
  assert.equal(state.monitor.facts("child-1")?.waiting, undefined, "working again clears the wait");
  // Pending questions in a snapshot name the wait even when the status line lags behind them.
  state.child.emit({ kind: "snapshot", snapshot: snapshot({ status: "running", questions: [{ id: "q3", method: "input", title: "Old?" }] }) });
  assert.equal(state.monitor.facts("child-1")?.waiting, "Old?");
  state.child.emit({ kind: "snapshot", snapshot: snapshot({ status: "running", questions: [] }) });
  assert.equal(state.monitor.facts("child-1")?.waiting, undefined);
  state.child.emit({ kind: "status", status: "running" });
  state.child.emit({ kind: "status", status: "idle" });
  const before = state.notified.length;
  state.child.emit({ kind: "status", status: "running" });
  assert.equal(state.notified.length, before + 1, "a status change is reported once");

  // A questionnaire's first question can be long: the card never carries more than 120 characters of it.
  state.child.emit({ kind: "event", event: { type: "question", question: { id: "q9", method: "input", title: "Q".repeat(200) } } });
  const clipped = state.monitor.facts("child-1")?.waiting ?? "";
  assert.equal(clipped.length, 120);
  assert.ok(clipped.endsWith("…"));
});

test("cost counts a child's whole session before its latest run, and a finished card keeps it", () => {
  const state = harness(snapshot({
    usage: { contextTokens: null, contextWindow: 0, percent: null, inputTokens: 0, outputTokens: 0, costUsd: 0.3, sessionTotal: { tokens: 10, usd: 1.25, reported: true, asOf: 1 } },
  }));
  state.monitor.watch({ id: "child-1", parentId: "parent-1" });
  assert.equal(state.monitor.facts("child-1")?.costUsd, 1.25, "the whole ledger outranks the latest run");
  // A ledger with no priced call reported yet falls back to the runtime's own cost.
  state.usage.set("child-1", { contextTokens: null, contextWindow: 0, percent: null, inputTokens: 0, outputTokens: 0, costUsd: 0.4, sessionTotal: { tokens: 0, usd: null, reported: false, asOf: 1 } });
  assert.equal(state.monitor.facts("child-1")?.costUsd, 0.4);
  state.usage.set("child-1", { contextTokens: null, contextWindow: 0, percent: null, inputTokens: 0, outputTokens: 0, costUsd: 0.4, sessionTotal: { tokens: 10, usd: 1.25, reported: true, asOf: 2 } });
  state.monitor.finish("child-1", "completed");
  assert.equal(state.monitor.facts("child-1")?.costUsd, 1.25);
  // Reopening or re-running the child later cannot make the finished card's cost drop.
  state.usage.set("child-1", { contextTokens: null, contextWindow: 0, percent: null, inputTokens: 0, outputTokens: 0, costUsd: 0.05 });
  assert.equal(state.monitor.facts("child-1")?.costUsd, 1.25);
});

test("finishing a child caches what it cost, closes its open step and keeps its facts for the card", () => {
  const state = harness();
  state.monitor.watch({ id: "child-1", parentId: "parent-1", model: "gateway/child" });
  state.child.emit({ kind: "event", event: { type: "tool_start", id: "t1", name: "bash", args: { command: "npm test" } } });
  state.clock.advance(750);
  state.usage.set("child-1", { contextTokens: null, contextWindow: 0, percent: null, inputTokens: 0, outputTokens: 0, costUsd: null, sessionCost: { usd: 0.42, source: "provider report", asOf: 5_000 } });
  state.monitor.finish("child-1", "completed");
  assert.equal(state.child.unsubscribes(), 1);
  // The runtime is gone now: the cost is still the one read before it was released.
  state.usage.set("child-1", undefined);
  assert.deepEqual(state.monitor.facts("child-1"), {
    model: "gateway/child",
    costUsd: 0.42,
    steps: [{
      id: "t1", tool: "bash", kind: "run", mark: "npm", label: "Ran npm test", detail: "npm test",
      state: "done", startedAt: 5_000, tookMs: 750,
    }],
  });

  // A child that did not complete closes its open step as failed, and never reports a wait again.
  const failed = harness();
  failed.monitor.watch({ id: "child-2", parentId: "parent-1" });
  failed.child.emit({ kind: "event", event: { type: "question", question: { id: "q1", method: "confirm", title: "Continue?", message: "Go on?" } } });
  failed.child.emit({ kind: "event", event: { type: "tool_start", id: "t1", name: "grep", args: { pattern: "needle" } } });
  failed.clock.advance(300);
  failed.monitor.finish("child-2", "timed_out");
  assert.deepEqual(failed.monitor.facts("child-2")?.steps?.map((step) => [step.label, step.state, step.tookMs]), [
    ["Searched for needle", "failed", 300],
  ]);
  assert.equal(failed.monitor.facts("child-2")?.waiting, undefined);
  assert.equal(failed.child.subscribed(), false);

  // Finishing a child the monitor never watched is a no-op, not an error.
  failed.monitor.finish("unknown-child", "completed");
});

test("a child runtime that exits closes its open step and stops being watched", () => {
  const state = harness();
  state.monitor.watch({ id: "child-1", parentId: "parent-1" });
  state.child.emit({ kind: "event", event: { type: "tool_start", id: "t1", name: "read", args: { path: "/repo/a.ts" } } });
  state.clock.advance(400);
  state.child.emit({ kind: "closed" });
  assert.equal(state.child.subscribed(), false);
  assert.deepEqual(state.monitor.facts("child-1")?.steps?.map((step) => [step.label, step.state, step.tookMs]), [
    ["Read a.ts", "failed", 400],
  ]);
  // Its facts stay readable for the finished card, even after a second close.
  const notified = state.notified.length;
  state.child.emit({ kind: "closed" });
  assert.equal(state.notified.length, notified);
  assert.equal(state.monitor.facts("child-1")?.steps?.length, 1);
});

test("a snapshot frame updates the model and the wait but never rescans the transcript", () => {
  const seeded = snapshot({
    transcript: [
      { kind: "tool", id: "t1", name: "read", args: { path: "/repo/a.ts" }, output: "1 line", metrics: { timestamp: 1_000, durationMs: 120 } },
    ],
  });
  const state = harness(seeded);
  state.monitor.watch({ id: "child-1", parentId: "parent-1", model: "gateway/child" });
  state.clock.advance(10_000);
  assert.deepEqual(state.monitor.facts("child-1")?.steps?.map((step) => [step.id, step.label, step.state, step.tookMs]), [
    ["t1", "Read a.ts", "done", 120],
  ]);

  const history: SessionSnapshot["transcript"] = [
    { kind: "tool", id: "t1", name: "read", args: { path: "/repo/a.ts" }, output: "1 line" },
    { kind: "tool", id: "t2", name: "bash", args: { command: "npm test" }, output: "ok", metrics: { timestamp: 3_000, completedAt: 3_500 } },
  ];
  state.child.emit({ kind: "snapshot", snapshot: snapshot({ transcript: history, model, status: "idle" }) });
  assert.deepEqual(state.monitor.facts("child-1")?.steps?.map((step) => step.id), ["t1"], "a later snapshot is not a rescan");
  assert.equal(state.monitor.facts("child-1")?.model, "Opus");
  assert.deepEqual(state.notified, ["parent-1"]);
});

test("a seeded transcript closes its running step in the finished tense when the child ends", () => {
  const state = harness(snapshot({
    transcript: [
      { kind: "tool", id: "t1", name: "bash", args: { command: "npm test" } },
    ],
  }));
  state.monitor.watch({ id: "child-1", parentId: "parent-1" });
  assert.deepEqual(state.monitor.facts("child-1")?.steps?.map((step) => [step.label, step.state, step.startedAt]), [
    ["Running npm test", "running", undefined],
  ]);
  state.clock.advance(2_000);
  state.monitor.finish("child-1", "completed");
  assert.deepEqual(state.monitor.facts("child-1")?.steps?.map((step) => [step.label, step.state, step.tookMs]), [
    ["Ran npm test", "done", undefined],
  ], "a call with no start time cannot claim a duration");

  // A seeded call that knows when it started measures the time it ran before it ended.
  const timed = harness(snapshot({
    status: "running",
    transcript: [
      { kind: "tool", id: "t9", name: "grep", args: { pattern: "needle" }, metrics: { timestamp: 4_000 } },
    ],
  }));
  timed.monitor.watch({ id: "child-2", parentId: "parent-1" });
  timed.clock.set(4_600);
  timed.monitor.finish("child-2", "completed");
  assert.deepEqual(timed.monitor.facts("child-2")?.steps?.map((step) => [step.label, step.state, step.startedAt, step.tookMs]), [
    ["Searched for needle", "done", 4_000, 600],
  ]);
});

test("facts are copies, and an unwatched child has none", () => {
  const state = harness();
  state.monitor.watch({ id: "child-1", parentId: "parent-1" });
  state.child.emit({ kind: "event", event: { type: "tool_start", id: "t1", name: "bash", args: { command: "ls" } } });
  const facts = state.monitor.facts("child-1");
  assert.ok(facts?.steps?.length);
  facts.steps[0]!.label = "tampered";
  (facts.steps as unknown as unknown[]).length = 0;
  assert.equal(state.monitor.facts("child-1")?.steps?.length, 1);
  assert.equal(state.monitor.facts("child-1")?.steps?.[0]?.label, "Running ls");
  assert.equal(state.monitor.facts("child-2"), undefined);
});

test("a child watched twice keeps one subscription, and an older callback is ignored", () => {
  const state = harness();
  const second = stream(snapshot({ model }));
  let callbacks: ((message: SessionStreamMessage) => void)[] = [];
  const monitor = new SubagentMonitor({
    watch: (sessionId, callback) => {
      callbacks.push(callback);
      return callbacks.length === 1 ? state.child.watch(sessionId, callback) : second.watch(sessionId, callback);
    },
    usage: () => undefined,
    now: () => 1_000,
    notify: (parentId) => state.notified.push(parentId),
  });
  monitor.watch({ id: "child-1", parentId: "parent-1" });
  monitor.watch({ id: "child-1", parentId: "parent-2", model: "gateway/second" });
  assert.equal(state.child.unsubscribes(), 1, "the first subscription was dropped");
  callbacks[0]!({ kind: "event", event: { type: "tool_start", id: "stale", name: "bash", args: { command: "echo old" } } });
  assert.equal(monitor.facts("child-1")?.steps, undefined, "a replaced subscription changes nothing");
  assert.deepEqual(monitor.facts("child-1"), { model: "Opus", provider: "gateway" });
  assert.deepEqual(state.notified, []);
});

test("finished children age out after an hour and the oldest finished child goes past the cap", () => {
  const state = harness();
  const ids = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `${prefix}-${index}`);

  // A finished child older than the retention window leaves on the next watch.
  state.monitor.watch({ id: "stale", parentId: "parent-1" });
  state.monitor.finish("stale", "completed");
  state.clock.advance(FINISHED_MONITOR_TTL_MS + 1);
  state.monitor.watch({ id: "fresh", parentId: "parent-1" });
  assert.equal(state.monitor.facts("stale"), undefined);
  assert.ok(state.monitor.facts("fresh"));

  // Past the cap, the oldest finished child is evicted and an active one is never touched.
  const capped = harness();
  capped.monitor.watch({ id: "active", parentId: "parent-1" });
  for (const id of ids("child", MAX_MONITORED_CHILDREN)) {
    capped.monitor.watch({ id, parentId: "parent-1" });
    capped.clock.advance(1);
    capped.monitor.finish(id, "completed");
  }
  assert.equal(capped.monitor.facts("child-0"), undefined, "the oldest finished child went when the cap was reached");
  assert.ok(capped.monitor.facts("active"), "an active child is never evicted");
  assert.ok(capped.monitor.facts("child-1"));
  // One more finished child evicts the next oldest, still keeping the active one.
  capped.monitor.watch({ id: "child-999", parentId: "parent-1" });
  capped.clock.advance(1);
  capped.monitor.finish("child-999", "completed");
  assert.equal(capped.monitor.facts("child-1"), undefined);
  assert.ok(capped.monitor.facts("active"));
  assert.ok(capped.monitor.facts("child-999"));
});

test("a waiting title clipped at its cap never splits a surrogate pair", () => {
  const state = harness();
  state.monitor.watch({ id: "child-1", parentId: "parent-1" });
  const question = (id: string, title: string) =>
    state.child.emit({ kind: "event", event: { type: "question", question: { id, method: "input", title } } });
  const waiting = () => state.monitor.facts("child-1")?.waiting ?? "";

  // A pair whose high surrogate sits on the cut moves the cut one unit earlier and stays whole.
  question("q1", `${"a".repeat(118)}😀tail`);
  assert.equal(waiting(), `${"a".repeat(118)}…`);
  assert.ok(waiting().length <= 120);
  assert.equal(wellFormed(waiting()), true, "the clipped question is a well-formed string");

  // A pair that ends exactly at the cut is kept, filling the cap to its 120 characters.
  question("q2", `${"a".repeat(117)}😀${"x".repeat(10)}`);
  assert.equal(waiting(), `${"a".repeat(117)}😀…`);
  assert.equal(waiting().length, 120);
  assert.equal(wellFormed(waiting()), true);

  // The same guard holds for a question a snapshot seeds.
  state.child.emit({
    kind: "snapshot",
    snapshot: snapshot({ status: "waiting", questions: [{ id: "q3", method: "input", title: `${"b".repeat(118)}🚀${"y".repeat(10)}` }] }),
  });
  assert.equal(waiting(), `${"b".repeat(118)}…`);
  assert.equal(wellFormed(waiting()), true);
});

test("a child that finishes while the monitor is full keeps its card's facts until the next watch", () => {
  const state = harness();
  const active = Array.from({ length: MAX_MONITORED_CHILDREN }, (_, index) => `active-${index}`);
  for (const id of active) state.monitor.watch({ id, parentId: "parent-1" });
  state.monitor.watch({ id: "extra", parentId: "parent-1" });
  state.child.emit({ kind: "event", event: { type: "tool_start", id: "t1", name: "bash", args: { command: "npm test" } } });
  state.clock.advance(10);
  state.monitor.finish("extra", "completed");
  const facts = state.monitor.facts("extra");
  assert.ok(facts, "finishing one child while the cap is full still keeps its own facts");
  assert.equal(facts.steps?.length, 1, "its closed step is still on its card");
  assert.equal(facts.steps?.[0]?.state, "done");
  assert.ok(state.monitor.facts("active-0"), "an active child is never evicted for a finished one");

  // The next watch evicts the finished child the finish kept: the protection lasts for that finish alone.
  state.monitor.watch({ id: "late", parentId: "parent-1" });
  assert.equal(state.monitor.facts("extra"), undefined);
  assert.ok(state.monitor.facts("late"));
  assert.ok(state.monitor.facts("active-0"));
});

test("finishing many active children keeps the newest 128 finished cards", () => {
  const state = harness();
  const ids = Array.from({ length: MAX_MONITORED_CHILDREN + 72 }, (_, index) => `active-${index}`);
  for (const id of ids) state.monitor.watch({ id, parentId: "parent-1" });
  for (let index = 0; index < ids.length; index += 1) {
    state.clock.advance(1);
    state.monitor.finish(ids[index]!, index % 2 ? "failed" : "completed");
  }
  const kept = ids.filter((id) => state.monitor.facts(id) !== undefined);
  assert.equal(kept.length, MAX_MONITORED_CHILDREN, "the cap holds once the children settle");
  assert.equal(kept[0], "active-72", "the newest 128 finished children are the ones kept");
  assert.equal(kept.at(-1), "active-199");
});

test("forget and dispose drop the facts and their subscriptions", () => {
  const state = harness();
  state.monitor.watch({ id: "child-1", parentId: "parent-1" });
  state.monitor.watch({ id: "child-2", parentId: "parent-1" });
  state.monitor.watch({ id: "niece-1", parentId: "child-1" });
  state.monitor.forget(new Set(["child-1"]));
  assert.equal(state.monitor.facts("child-1"), undefined);
  assert.equal(state.monitor.facts("niece-1"), undefined, "the deleted session's own children go with it");
  assert.ok(state.monitor.facts("child-2"));
  state.monitor.forget(new Set(["parent-1"]));
  assert.equal(state.monitor.facts("child-2"), undefined, "a deleted parent's children go with it");

  const disposed = harness();
  disposed.monitor.watch({ id: "child-1", parentId: "parent-1" });
  disposed.monitor.watch({ id: "child-2", parentId: "parent-1" });
  disposed.monitor.dispose();
  assert.equal(disposed.child.subscribed(), false);
  assert.equal(disposed.monitor.facts("child-1"), undefined);
  assert.deepEqual(disposed.notified, []);
  // Watching after dispose does nothing, and no subscription is made.
  disposed.monitor.watch({ id: "child-3", parentId: "parent-1" });
  assert.equal(disposed.child.watched.length, 2);
  assert.equal(disposed.monitor.facts("child-3"), undefined);
});

test("only the latest batch's children are the ones a snapshot carries facts for", () => {
  const t = (sessionId: string, status: string, startedAt: number, endedAt?: number, updatedAt = endedAt ?? startedAt) => ({
    sessionId, status, startedAt: new Date(startedAt).toISOString(), updatedAt: new Date(updatedAt).toISOString(), ...(endedAt !== undefined ? { endedAt: new Date(endedAt).toISOString() } : {}),
  });
  const now = 1_000_000_000;
  const old = t("old", "completed", now - 3_600_000, now - 3_590_000);
  const batch = [t("a", "completed", now - 60_000, now - 30_000), t("b", "failed", now - 59_000, now - 40_000)];
  assert.deepEqual([...latestBatchSessionIds([old, ...batch], now)].sort(), ["a", "b"], "an older batch is left out");
  // One child still active pins the batch, even past the retention window.
  assert.deepEqual([...latestBatchSessionIds([old, t("a", "completed", now - 60_000, now - 30_000), t("live", "running", now - 59_000)], now + 86_400_000)].sort(), ["a", "live"]);
  // A batch whose last child ended over an hour ago is gone, matching the browser's retention.
  assert.deepEqual([...latestBatchSessionIds(batch, now + 3_600_000)], []);
  assert.deepEqual([...latestBatchSessionIds(batch, now + 3_569_000)].sort(), ["a", "b"]);
  assert.deepEqual([...latestBatchSessionIds([], now)], []);
});
