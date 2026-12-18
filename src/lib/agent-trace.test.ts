import assert from "node:assert/strict";
import { test } from "vitest";
import type { SubagentTaskView, TranscriptEntry } from "../api/schema/session-events.ts";
import { buildSessionTrace } from "./agent-trace.ts";

test("groups transcript entries and overlapping subagents into per-turn waterfall spans and flags the slowest step", () => {
  const t0 = Date.parse("2026-12-14T10:00:00.000Z");
  const transcript: TranscriptEntry[] = [
    { kind: "message", role: "user", text: "Audit the styles", metrics: { timestamp: t0 } },
    { kind: "thinking", text: "Plan checks", metrics: { timestamp: t0, durationMs: 1_500 } },
    { kind: "tool", id: "c1", name: "read", args: { path: "src/styles/app.css" }, output: "ok", metrics: { timestamp: t0 + 1_500, durationMs: 400 } },
    {
      kind: "message",
      role: "assistant",
      text: "Done auditing.",
      metrics: {
        timestamp: t0 + 7_000,
        durationMs: 2_000,
        inputTokens: 1_000,
        cacheReadTokens: 4_000,
        outputTokens: 500,
        costUsd: 0.042,
      },
    },
  ];
  const subagents: SubagentTaskView[] = [{
    taskId: "sub-1",
    sessionId: "child-session",
    parentSessionId: "parent-session",
    title: "explore-css",
    status: "completed",
    startedAt: new Date(t0 + 1_600).toISOString(),
    updatedAt: new Date(t0 + 6_600).toISOString(),
    endedAt: new Date(t0 + 6_600).toISOString(),
    summary: "Found 40 keyframes",
  }];

  const trace = buildSessionTrace(transcript, subagents, t0 + 10_000);
  assert.equal(trace.turns.length, 1);
  const turn = trace.turns[0]!;
  assert.equal(turn.hasLiveTimings, true);
  assert.equal(turn.totalDurationMs, 9_000);
  assert.equal(turn.totalTokens, 5_500);
  assert.equal(turn.cacheHitPercent, 80);
  assert.equal(turn.totalCostUsd, 0.042);

  const subSpan = turn.spans.find((s) => s.kind === "subagent");
  assert(subSpan);
  assert.equal(subSpan.slowest, true, "the 5s subagent is marked as the slowest step");
  assert.equal(subSpan.sessionId, "child-session");
  assert(subSpan.offsetPercent > 15 && subSpan.offsetPercent < 20);
  assert(subSpan.widthPercent > 50 && subSpan.widthPercent < 60);
});

test("falls back cleanly when reopened history carries tokens/cost without live tool durations", () => {
  const transcript: TranscriptEntry[] = [
    { kind: "message", role: "user", text: "Old turn" },
    { kind: "tool", id: "c1", name: "bash", args: { command: "npm test" }, output: "pass" },
    { kind: "message", role: "assistant", text: "Passed", metrics: { inputTokens: 200, outputTokens: 100, costUsd: 0.01 } },
  ];
  const trace = buildSessionTrace(transcript, []);
  assert.equal(trace.turns.length, 1);
  assert.equal(trace.turns[0]!.hasLiveTimings, false);
  assert.equal(trace.turns[0]!.spans.length, 2);
  assert.equal(trace.turns[0]!.spans[0]!.widthPercent, 50);
  assert.equal(trace.turns[0]!.spans[1]!.offsetPercent, 50);
  assert.equal(trace.turns[0]!.totalCostUsd, 0.01);
});
