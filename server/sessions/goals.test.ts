/** The goal's transitions, the agent's report, and the automatic turn HUI claims while a goal is active. */
import { describe, expect, it } from "vitest";

import type { SessionGoal } from "../api/sessions.ts";
import type { SessionRecord } from "./sessions.ts";
import {
  changeSessionGoal,
  claimGoalContinuation,
  goalPromptSection,
  GOAL_CONTINUE_PROMPT,
  MAX_GOAL_ATTEMPTS,
  MAX_GOAL_CONTINUATIONS,
  recordGoalAttempt,
  updateGoalFromAgent,
} from "./goals.ts";

const NOW = new Date("2026-10-28T10:00:00.000Z");
const AT = NOW.toISOString();

function goal(patch: Partial<SessionGoal> = {}): SessionGoal {
  return { objective: "ship it", status: "active", createdAt: AT, updatedAt: AT, continuations: 0, ...patch };
}

/** A registry of one record, mutated in place like `updateRegistry` mutates the file. */
function registry(initial?: SessionGoal) {
  const state = {
    record: {
      id: "s1", title: "Session", group: "", cwd: "/tmp", tool: "durable", createdAt: AT, updatedAt: AT,
      ...(initial ? { goal: initial } : {}),
    } as SessionRecord,
  };
  const updater = async (mutate: (records: readonly SessionRecord[]) => readonly SessionRecord[]) => {
    state.record = mutate([state.record])[0] ?? state.record;
    return [state.record];
  };
  return { state, updater };
}

describe("goals", () => {
  it("starts with the trimmed objective and no automatic turns", async () => {
    const { state, updater } = registry();
    await changeSessionGoal("s1", { action: "start", objective: "  get CI green  " }, NOW, updater);
    expect(state.record.goal).toEqual({ objective: "get CI green", status: "active", createdAt: AT, updatedAt: AT, continuations: 0 });
  });

  it("pauses an active goal, resumes a paused one, and clears it", async () => {
    const { state, updater } = registry(goal());
    await changeSessionGoal("s1", { action: "pause" }, NOW, updater);
    expect(state.record.goal?.status).toBe("paused");
    await expect(changeSessionGoal("s1", { action: "pause" }, NOW, updater)).rejects.toThrow("Only an active goal can be paused.");
    await changeSessionGoal("s1", { action: "resume" }, NOW, updater);
    expect(state.record.goal?.status).toBe("active");
    await changeSessionGoal("s1", { action: "clear" }, NOW, updater);
    expect(state.record.goal).toBeUndefined();
    await expect(changeSessionGoal("s1", { action: "resume" }, NOW, updater)).rejects.toThrow("This conversation has no goal.");
  });

  it("lets the agent report complete or blocked, keeps its note, and refuses a second report", async () => {
    const { state, updater } = registry(goal());
    const blocked = await updateGoalFromAgent("s1", { status: "blocked", note: " waiting on review " }, NOW, updater);
    expect(blocked.status).toBe("updated");
    expect(state.record.goal).toMatchObject({ status: "blocked", note: "waiting on review" });

    const done = await updateGoalFromAgent("s1", { status: "complete" }, NOW, updater);
    expect(done.status).toBe("error");
    expect(done.error).toContain("already blocked");

    const fresh = registry();
    const nothing = await updateGoalFromAgent("s1", { status: "complete" }, NOW, fresh.updater);
    expect(nothing).toMatchObject({ status: "error", error: "This conversation has no goal." });
  });

  it("claims one automatic turn at a time and pauses at the cap", async () => {
    const { state, updater } = registry(goal({ continuations: 5 }));
    expect(await claimGoalContinuation("s1", NOW, updater, async () => [state.record])).toBe(GOAL_CONTINUE_PROMPT);
    expect(state.record.goal?.continuations).toBe(6);

    state.record = { ...state.record, goal: goal({ continuations: MAX_GOAL_CONTINUATIONS }) };
    expect(await claimGoalContinuation("s1", NOW, updater, async () => [state.record])).toBeUndefined();
    expect(state.record.goal?.status).toBe("paused");
    expect(state.record.goal?.note).toContain("automatic turns");

    state.record = { ...state.record, goal: goal({ status: "complete" }) };
    expect(await claimGoalContinuation("s1", NOW, updater, async () => [state.record])).toBeUndefined();
    expect(state.record.goal).toMatchObject({ status: "complete", continuations: 0 });
  });

  it("carries the objective into the prompt only while the goal is active", () => {
    expect(goalPromptSection(goal({ objective: "get CI green on PR 12345" }))).toContain("get CI green on PR 12345");
    expect(goalPromptSection(goal({ status: "paused" }))).toBeUndefined();
    expect(goalPromptSection(undefined)).toBeUndefined();
  });
});

const METRIC = { label: "decode tokens per second", unit: "tok/s", direction: "higher" } as const;
const CORRECT = "Correct the call and try again.";
const FINAL = "Do not retry. Continue this turn and give the operator your reply.";

/** A registry holding one active goal, plus the baseline every later attempt needs. */
async function withBaseline(patch: Partial<SessionGoal> = {}) {
  const harness = registry(goal(patch));
  const baseline = await recordGoalAttempt("s1",
    { decision: "baseline", hypothesis: "the state as found", value: 1_000, metric: METRIC }, NOW, harness.updater);
  expect(baseline.status).toBe("recorded");
  return harness;
}

describe("recordGoalAttempt", () => {
  it("takes the baseline first, defining the metric as run 1, and appends each later hypothesis", async () => {
    const { state, updater } = registry(goal());
    const baseline = await recordGoalAttempt("s1",
      { decision: "baseline", hypothesis: "the state as found", value: 1_000, metric: METRIC, commit: "624b77f" }, NOW, updater);
    expect(baseline.status).toBe("recorded");
    expect(baseline.attempt).toEqual({
      n: 1, hypothesis: "the state as found", decision: "baseline", value: 1_000, at: AT, commit: "624b77f",
    });
    expect(baseline.goal?.metric).toEqual(METRIC);
    expect(baseline.goal?.updatedAt).toBe(AT);

    const later = new Date("2026-10-28T11:00:00.000Z");
    const kept = await recordGoalAttempt("s1",
      { decision: "kept", hypothesis: "wider batch", value: 1_100, metric: undefined, note: "held across three runs" }, later, updater);
    expect(kept.status).toBe("recorded");
    expect(kept.attempt).toEqual({
      n: 2, hypothesis: "wider batch", decision: "kept", value: 1_100, at: later.toISOString(), note: "held across three runs",
    });
    expect(state.record.goal?.attempts?.map((attempt) => attempt.n)).toEqual([1, 2]);
    expect(state.record.goal?.metric).toEqual(METRIC);
    expect(state.record.goal?.updatedAt).toBe(later.toISOString());
  });

  it("refuses a call the log cannot take, without touching the goal", async () => {
    const empty = registry(goal());
    const call = (params: Record<string, unknown>) => recordGoalAttempt("s1", params, NOW, empty.updater);

    expect(await call({ decision: "improved", hypothesis: "x", value: 1 })).toEqual({
      status: "error", error: "decision must be one of baseline, kept, reverted, discarded, running.", nextAction: CORRECT,
    });
    expect(await call({ decision: "baseline", hypothesis: "   ", value: 1, metric: METRIC })).toMatchObject({
      status: "error", error: "An attempt needs a hypothesis.", nextAction: CORRECT,
    });
    expect(await call({ decision: "baseline", hypothesis: "x", value: Number.NaN, metric: METRIC })).toMatchObject({
      error: "An attempt's value must be a finite number.",
    });
    expect(await call({ decision: "baseline", hypothesis: "x", value: Number.POSITIVE_INFINITY, metric: METRIC })).toMatchObject({
      error: "An attempt's value must be a finite number.",
    });
    expect(await call({ decision: "baseline", hypothesis: "x", metric: METRIC })).toMatchObject({
      error: "A settled attempt needs the value it measured; only a running attempt may leave it out.",
    });
    expect(await call({ decision: "baseline", hypothesis: "x", value: 1 })).toMatchObject({
      error: "The baseline defines the metric: pass metric with a label and a direction of lower or higher.", nextAction: CORRECT,
    });
    expect(await call({ decision: "baseline", hypothesis: "x", value: 1, metric: { label: "", direction: "higher" } })).toMatchObject({
      error: "A metric needs a label and a direction of lower or higher.",
    });
    expect(await call({ decision: "baseline", hypothesis: "x", value: 1, metric: { label: "tok/s", direction: "up" } })).toMatchObject({
      error: "A metric needs a label and a direction of lower or higher.",
    });
    expect(await call({ decision: "kept", hypothesis: "x", value: 1 })).toMatchObject({
      error: "This goal has no baseline yet. Record the baseline first: it sets the metric and the starting value.",
    });
    // Nothing above reached the registry, so the baseline still lands as run 1.
    expect(empty.state.record.goal?.attempts).toBeUndefined();
    expect((await call({ decision: "baseline", hypothesis: "x", value: 1, metric: METRIC })).attempt?.n).toBe(1);
  });

  it("refuses a second baseline, a metric on a later call, and a baseline without a goal", async () => {
    const { updater } = await withBaseline();
    expect(await recordGoalAttempt("s1", { decision: "baseline", hypothesis: "again", value: 900, metric: METRIC }, NOW, updater)).toMatchObject({
      status: "error",
      error: "The baseline is already recorded with this goal's metric. Record one hypothesis with the value it measured instead.",
      nextAction: CORRECT,
    });
    expect(await recordGoalAttempt("s1", { decision: "kept", hypothesis: "x", value: 1, metric: METRIC }, NOW, updater)).toMatchObject({
      status: "error", error: "Only the baseline call sets the metric; this goal's metric is already fixed.",
    });

    const none = registry();
    expect(await recordGoalAttempt("s1", { decision: "baseline", hypothesis: "x", value: 1, metric: METRIC }, NOW, none.updater)).toEqual({
      status: "error",
      error: "This conversation has no goal. Start one with /goal before recording attempts.",
      nextAction: FINAL,
    });
  });

  it("refuses a complete goal and still accepts a paused or blocked one", async () => {
    const done = registry(goal({ status: "complete" }));
    expect(await recordGoalAttempt("s1", { decision: "baseline", hypothesis: "x", value: 1, metric: METRIC }, NOW, done.updater)).toEqual({
      status: "error", error: "The goal is complete, so its attempt log is closed.", nextAction: FINAL,
    });

    for (const status of ["paused", "blocked"] as const) {
      const { state, updater } = registry(goal({ status }));
      const baseline = await recordGoalAttempt("s1", { decision: "baseline", hypothesis: "x", value: 1, metric: METRIC }, NOW, updater);
      expect(baseline.status).toBe("recorded");
      expect(state.record.goal?.status).toBe(status);
    }
  });

  it("records a running attempt without a value", async () => {
    const { updater } = await withBaseline();
    const running = await recordGoalAttempt("s1", { decision: "running", hypothesis: "bigger batch, still measuring" }, NOW, updater);
    expect(running.status).toBe("recorded");
    expect(running.attempt).toEqual({ n: 2, hypothesis: "bigger batch, still measuring", decision: "running", at: AT });
  });

  it("bounds every text field and the metric on the call itself", async () => {
    const { updater } = await withBaseline();
    const call = (params: Record<string, unknown>) => recordGoalAttempt("s1", params, NOW, updater);

    expect(await call({ decision: "kept", hypothesis: "h".repeat(201), value: 1 })).toMatchObject({
      error: "A hypothesis is at most 200 characters.", nextAction: CORRECT,
    });
    expect(await call({ decision: "kept", hypothesis: "ok", value: 1, note: "n".repeat(201) })).toMatchObject({
      error: "An attempt note is at most 200 characters.",
    });
    expect(await call({ decision: "kept", hypothesis: "ok", value: 1, commit: "c".repeat(41) })).toMatchObject({
      error: "An attempt commit is at most 40 characters.",
    });
    // The metric's own bounds are refused on the baseline that carries it.
    const fresh = registry(goal());
    expect(await recordGoalAttempt("s1",
      { decision: "baseline", hypothesis: "ok", value: 1, metric: { label: "l".repeat(81), direction: "lower" } }, NOW, fresh.updater)).toMatchObject({
      error: "A metric label is at most 80 characters.",
    });
    expect(await recordGoalAttempt("s1",
      { decision: "baseline", hypothesis: "ok", value: 1, metric: { label: "tok/s", unit: "u".repeat(9), direction: "lower" } }, NOW, fresh.updater)).toMatchObject({
      error: "A metric unit is at most 8 characters.",
    });
    // The unit is a short symbol that has to fit the phone table: five characters like `tok/s` fit whole.
    expect(await recordGoalAttempt("s1",
      { decision: "baseline", hypothesis: "ok", value: 1, metric: { label: "throughput", unit: "tok/s", direction: "lower" } }, NOW, fresh.updater)).toMatchObject({
      status: "recorded",
    });
    expect(await call({ decision: "kept", hypothesis: "ok", value: 1, commit: "c".repeat(40), note: "n".repeat(200) })).toMatchObject({
      status: "recorded",
    });
  });

  it("numbers a new run above every row the log holds, never the newest row's number", async () => {
    // A hand-edited log whose rows are not in run order: the newest row is run 2 while run 3 is already taken, so the
    // next run has to be 4 — the newest row's number plus one would repeat run 3.
    const log = [
      { n: 1, hypothesis: "the state as found", value: 1_000, decision: "baseline" as const, at: AT },
      { n: 3, hypothesis: "four streams", value: 1_050, decision: "kept" as const, at: AT },
      { n: 2, hypothesis: "wider batch", value: 1_100, decision: "kept" as const, at: AT },
    ];
    const { state, updater } = registry(goal({ metric: METRIC, attempts: log }));
    const recorded = await recordGoalAttempt("s1", { decision: "kept", hypothesis: "batch of eight", value: 1_200 }, NOW, updater);
    expect(recorded.status).toBe("recorded");
    expect(recorded.attempt?.n).toBe(4);
    const numbers = (state.record.goal?.attempts ?? []).map((attempt) => attempt.n);
    expect(numbers).toEqual([1, 3, 2, 4]);
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  it("keeps the baseline and the newest 49 attempts, without renumbering them", async () => {
    const { state, updater } = await withBaseline();
    for (let index = 2; index <= 60; index += 1) {
      const recorded = await recordGoalAttempt("s1", { decision: "kept", hypothesis: `attempt ${index}`, value: index }, NOW, updater);
      expect(recorded.attempt?.n).toBe(index);
    }
    const attempts = state.record.goal?.attempts ?? [];
    expect(attempts).toHaveLength(MAX_GOAL_ATTEMPTS);
    expect(attempts[0]).toMatchObject({ n: 1, decision: "baseline" });
    expect(attempts.map((attempt) => attempt.n)).toEqual([1, ...Array.from({ length: MAX_GOAL_ATTEMPTS - 1 }, (_, index) => index + 12)]);
    expect(attempts.at(-1)).toMatchObject({ n: 60, hypothesis: "attempt 60" });
  });
});