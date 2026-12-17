import assert from "node:assert/strict";
import { test } from "vitest";
import { AssistantEntry, ToolResultEntry, UserEntry } from "@earendil-works/pi-durable";
import type { SessionRecord } from "./sessions.ts";
import { readSessionTimeSplit, SessionTimeSplitError, splitSessionEntries, type StoredEntry } from "./time-split.ts";

const T = 1_700_000_000_000;

const user = (id: number, at: number, text = "Do the work"): StoredEntry => ({
  id, kind: UserEntry.kind, model: [{ role: "user", content: [{ type: "text", text }], timestamp: at }],
});
const assistant = (id: number, at: number, durationMs: number | undefined, options: { calls?: string[]; stopReason?: string } = {}): StoredEntry => ({
  id, kind: AssistantEntry.kind,
  model: [{
    role: "assistant", stopReason: options.stopReason ?? (options.calls?.length ? "toolUse" : "stop"),
    content: (options.calls ?? []).map((call) => ({ type: "toolCall", id: call, name: "bash", arguments: {} })),
    timestamp: at, ...(durationMs === undefined ? {} : { durationMs }),
  }],
});
const toolResult = (id: number, at: number, durationMs: number | undefined, toolCallId: string): StoredEntry => ({
  id, kind: ToolResultEntry.kind,
  model: [{
    role: "toolResult", toolCallId, content: [],
    timestamp: at, ...(durationMs === undefined ? {} : { durationMs }),
  }],
});

const record = (overrides: Partial<SessionRecord> = {}): SessionRecord => ({
  id: "s", title: "Session", group: "", cwd: "/repo", tool: "durable", piSessionFile: "durable:1",
  createdAt: new Date(T).toISOString(), updatedAt: new Date(T).toISOString(), ...overrides,
});

test("splits the recorded span into working, tool calls, waiting on you and idle", () => {
  const split = splitSessionEntries([
    user(1, T),
    assistant(2, T + 1_000, 4_000, { calls: ["c1"] }),
    toolResult(3, T + 9_000, 3_000, "c1"),
    assistant(4, T + 11_000, 2_000),
    user(5, T + 60_000, "Carry on"),
    assistant(6, T + 61_000, 1_000),
  ]);
  assert.deepEqual(split, { workingMs: 7_000, toolMs: 3_000, waitingMs: 47_000, idleMs: 5_000 });
  assert.equal(split.workingMs + split.toolMs + split.waitingMs + split.idleMs, 62_000);
});

test("counts overlapping tools once and treats automated input as idle, not waiting on you", () => {
  const split = splitSessionEntries([
    user(1, T),
    assistant(2, T + 1_000, 1_000, { calls: ["a", "b"] }),
    toolResult(3, T + 5_000, 2_000, "a"),
    toolResult(4, T + 7_000, 4_000, "b"),
    assistant(5, T + 8_000, 500),
    user(6, T + 20_000, "[routine: Daily digest] summarize"),
    assistant(7, T + 21_000, 1_000),
    user(8, T + 30_000, "Thanks, continue"),
    assistant(9, T + 31_000, 2_000),
  ]);
  assert.deepEqual(split, { workingMs: 4_500, toolMs: 4_000, waitingMs: 8_000, idleMs: 16_500 });
});

test("automated and control prompts never count as waiting on you", () => {
  for (const text of [
    "Continue from where you left off. If the original task is already fully complete, briefly confirm that instead of repeating work.",
    "[HUI subagent completion event]\nchild finished",
    "[Supervisor] keep going",
    "[routine: Daily digest] summarize",
    "[trigger: PR merged · #7] check it",
    "[from @grace] done",
    "[from agent: Fix CI] here",
    "Continue the goal.",
  ]) {
    const split = splitSessionEntries([
      user(1, T),
      assistant(2, T + 1_000, 1_000),
      user(3, T + 11_000, text),
      assistant(4, T + 12_000, 1_000),
    ]);
    assert.equal(split.waitingMs, 0, text);
    assert.equal(split.idleMs, 11_000, text);
  }
});

test("a finished answer to the operator counts from its response end to the next prompt", () => {
  const split = splitSessionEntries([
    user(1, T),
    assistant(2, T + 1_000, 2_000),
    user(3, T + 13_000, "Next question"),
    assistant(4, T + 14_000, 1_000),
  ]);
  assert.deepEqual(split, { workingMs: 3_000, toolMs: 0, waitingMs: 10_000, idleMs: 2_000 });
});

test("a tool result without a duration runs from its declaring answer's end", () => {
  const split = splitSessionEntries([
    user(1, T),
    assistant(2, T + 1_000, 1_000, { calls: ["c1"] }),
    toolResult(3, T + 6_000, undefined, "c1"),
    assistant(4, T + 7_000, 1_000),
  ]);
  assert.deepEqual(split, { workingMs: 2_000, toolMs: 4_000, waitingMs: 0, idleMs: 2_000 });
});

test("a recorded zero tool duration stays zero and never borrows the gap from its answer", () => {
  const split = splitSessionEntries([
    user(1, T),
    assistant(2, T + 1_000, 1_000, { calls: ["c1"] }),
    toolResult(3, T + 6_000, 0, "c1"),
    assistant(4, T + 7_000, 1_000),
  ]);
  assert.deepEqual(split, { workingMs: 2_000, toolMs: 0, waitingMs: 0, idleMs: 6_000 });
});

test("an answer using tools without a duration ends at its earliest declared tool start", () => {
  const split = splitSessionEntries([
    user(1, T),
    assistant(2, T + 1_000, undefined, { calls: ["c1", "c2"] }),
    toolResult(3, T + 4_000, 1_000, "c1"),
    toolResult(4, T + 5_000, 2_000, "c2"),
    assistant(5, T + 6_000, 1_000),
  ]);
  assert.deepEqual(split, { workingMs: 3_000, toolMs: 2_000, waitingMs: 0, idleMs: 2_000 });
});

test("ignores other entry kinds, invalid timestamps and empty histories", () => {
  assert.deepEqual(splitSessionEntries([]), { workingMs: 0, toolMs: 0, waitingMs: 0, idleMs: 0 });
  assert.deepEqual(splitSessionEntries([
    { id: 1, kind: "pi.system", model: [{ role: "system", content: "x", timestamp: T }] },
    { id: 2, kind: "pi.compaction", model: [{ role: "user", content: "summary", timestamp: T + 100 }] },
    { id: 3, kind: "pi.reset", model: [{ role: "user", content: "reset", timestamp: T + 200 }] },
    { id: 4, kind: UserEntry.kind, model: [{ role: "user", content: "no time" }] },
    { id: 5, kind: AssistantEntry.kind, model: [{ role: "assistant", content: [], timestamp: "bad", durationMs: 100 }] },
  ]), { workingMs: 0, toolMs: 0, waitingMs: 0, idleMs: 0 });
});

test("reads a session's Durable conversation newest first and reports unavailable histories clearly", async () => {
  const pages: StoredEntry[] = [
    assistant(6, T + 61_000, 1_000),
    user(5, T + 60_000, "Carry on"),
    assistant(4, T + 11_000, 2_000),
    toolResult(3, T + 9_000, 3_000, "c1"),
    assistant(2, T + 1_000, 4_000, { calls: ["c1"] }),
    user(1, T),
  ];
  const seen: number[] = [];
  const scan = async function* (conversationId: number) {
    seen.push(conversationId);
    yield* pages;
  } as never;
  const split = await readSessionTimeSplit(record(), { scan });
  assert.deepEqual(seen, [1]);
  assert.deepEqual(split, { workingMs: 7_000, toolMs: 3_000, waitingMs: 47_000, idleMs: 5_000 });
  await assert.rejects(() => readSessionTimeSplit(record({ piSessionFile: "/pi/session.jsonl" })), (error: unknown) => error instanceof SessionTimeSplitError && /Durable conversations/u.test(error.message));
  await assert.rejects(() => readSessionTimeSplit(record({ worker: "w1" })), (error: unknown) => error instanceof SessionTimeSplitError && /remote worker/u.test(error.message));
});
