import assert from "node:assert/strict";
import { test } from "vitest";
import type { AgentFinding, SubagentTaskView } from "../api/sessions.ts";
import {
  batchFindings,
  findingAgentCount,
  findingAgentPercent,
  findingAgentStep,
  findingCounts,
  findingSummary,
  hasAgentFindings,
  splitFindingLocation,
  toggleFindingAgent,
  visibleAgents,
  visibleFindings,
} from "./agent-findings.ts";

const at = "2026-12-14T12:00:00.000Z";
const task = (taskId: string, extra: Partial<SubagentTaskView> = {}): SubagentTaskView => ({
  taskId,
  sessionId: `s-${taskId}`,
  parentSessionId: "parent",
  title: `Helper ${taskId}`,
  status: "running",
  startedAt: at,
  updatedAt: at,
  ...extra,
});
const finding = (id: string, taskId: string, severity: AgentFinding["severity"], extra: Partial<AgentFinding> = {}): AgentFinding => ({
  id,
  taskId,
  sessionId: `s-${taskId}`,
  title: `Finding ${id}`,
  severity,
  at,
  ...extra,
});

test("the header sums checks and names the non-zero severities", () => {
  const tasks = [
    task("a", { progress: { step: "Checking", done: 1, total: 3, updatedAt: at } }),
    task("b", { progress: { step: "Testing", done: 2, total: 3, updatedAt: at } }),
    task("c"),
  ];
  const findings = [finding("f1", "a", "critical"), finding("f2", "a", "warning"), finding("f3", "b", "warning"), finding("f4", "b", "note")];
  assert.equal(findingSummary(tasks, findings), "3 of 6 checks · 1 critical · 2 warnings · 1 note");
  assert.deepEqual(findingCounts(findings), { critical: 1, warning: 2, note: 1 });
  assert.equal(findingSummary([task("a", { progress: { step: "Checking", updatedAt: at } })], []), "", "no counts and no findings print nothing");
  assert.equal(findingSummary(tasks, [finding("f", "a", "note")]), "3 of 6 checks · 1 note");
});

test("only the latest batch's findings and the active agents reach the feed", () => {
  const tasks = [task("a"), task("b")];
  const findings = [
    finding("f5", "b", "warning"),
    finding("f4", "a", "note"),
    finding("f3", "b", "critical"),
    finding("f2", "b", "note"),
    finding("f1", "b", "note"),
    finding("old", "gone", "critical"),
  ];
  assert.deepEqual(batchFindings(findings, tasks).map((item) => item.id), ["f5", "f4", "f3", "f2", "f1"]);
  assert.deepEqual(visibleFindings(findings, tasks, new Set()).map((item) => item.id), ["f5", "f4", "f3", "f2"], "newest four of the batch");
  assert.deepEqual(visibleFindings(findings, tasks, new Set(["b"])).map((item) => item.id), ["f4"], "a filtered agent takes its findings with it");
  assert.deepEqual(visibleFindings(findings, tasks, new Set(["a", "b"])), []);
  assert.deepEqual(visibleAgents(tasks, new Set(["a"])).map((item) => item.taskId), ["b"]);
  assert.equal(hasAgentFindings(tasks, findings), true);
  assert.equal(hasAgentFindings([task("c")], findings), false, "findings from another batch do not make a section");
  assert.equal(hasAgentFindings([task("c", { progress: { step: "Checking", updatedAt: at } })], []), true, "progress alone makes a section");
});

test("toggling an agent filter keeps the set immutable", () => {
  const before = new Set(["a"]);
  const off = toggleFindingAgent(before, "b");
  assert.deepEqual([...before], ["a"]);
  assert.deepEqual([...off], ["a", "b"]);
  assert.deepEqual([...toggleFindingAgent(off, "a")], ["b"]);
});

test("a row reads its reported step first and falls back to the helper's status", () => {
  assert.equal(findingAgentStep(task("a", { progress: { step: "  Tracing calls  ", done: 1, total: 2, updatedAt: at } })), "Tracing calls");
  assert.equal(findingAgentStep(task("a", { status: "queued" })), "Waiting for a free slot…");
  assert.equal(findingAgentStep(task("a", { status: "running", summary: "Reading the guide" })), "Reading the guide");
  assert.equal(findingAgentStep(task("a", { status: "running" })), "Running…");
  assert.equal(findingAgentStep(task("a", { status: "completed", summary: "Checked 3 files" })), "Checked 3 files");
  assert.equal(findingAgentStep(task("a", { status: "timed_out", error: "The subagent exceeded 2 seconds." })), "The subagent exceeded 2 seconds.");
  assert.equal(findingAgentStep(task("a", { status: "failed" })), "Failed");
  assert.equal(findingAgentCount(task("a", { progress: { done: 2, total: 3, updatedAt: at } })), "2/3");
  assert.equal(findingAgentCount(task("a", { progress: { step: "Reading", updatedAt: at } })), "");
  assert.equal(findingAgentPercent(task("a", { progress: { done: 1, total: 3, updatedAt: at } })), 33);
  assert.equal(findingAgentPercent(task("a", { progress: { done: 9, total: 3, updatedAt: at } })), 100);
  assert.equal(findingAgentPercent(task("a")), undefined);
});

test("a finding's location splits its path from its line for the Files link", () => {
  assert.deepEqual(splitFindingLocation("server/usage.ts:214"), { path: "server/usage.ts", line: 214 });
  assert.deepEqual(splitFindingLocation(" docs/guide.md "), { path: "docs/guide.md" });
  assert.deepEqual(splitFindingLocation("src/a:b.ts:12"), { path: "src/a:b.ts", line: 12 });
  assert.deepEqual(splitFindingLocation("server/usage.ts:0"), { path: "server/usage.ts:0" });
  assert.equal(splitFindingLocation(""), undefined);
  assert.equal(splitFindingLocation(undefined), undefined);
});
