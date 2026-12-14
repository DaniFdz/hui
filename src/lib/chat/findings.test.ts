import assert from "node:assert/strict";
import { test } from "vitest";
import type { SessionFinding, SessionView, SubagentTaskView } from "../../api/sessions.ts";
import {
  FINDINGS_FEED_LIMIT,
  FINDING_SEVERITIES,
  FINDING_SEVERITY_LABEL,
  countsLabel,
  findingAge,
  findingAgentLabel,
  findingAgents,
  findingCountsPhrase,
  findingRowLabel,
  findingSeverity,
  findingSeverityCountPhrase,
  runStatusFindings,
} from "./findings.ts";

const now = Date.parse("2026-11-14T12:00:00.000Z");
const ago = (ms: number) => new Date(now - ms).toISOString();

const finding = (id: string, sessionId: string, extra: Partial<SessionFinding> = {}): SessionFinding => ({
  id,
  sessionId,
  agent: `agent-${sessionId}`,
  title: `Finding ${id}`,
  severity: "note",
  createdAt: ago(60_000),
  ...extra,
});

const session = (id: string, extra: Partial<SessionView> = {}): SessionView => ({
  id,
  title: `Session ${id}`,
  group: "",
  cwd: "/repo",
  displayCwd: "repo",
  tool: "durable",
  status: "idle",
  createdAt: ago(600_000),
  updatedAt: ago(60_000),
  ...extra,
});

const task = (taskId: string, sessionId: string, status: SubagentTaskView["status"], extra: Partial<SubagentTaskView> = {}): SubagentTaskView => ({
  taskId,
  sessionId,
  parentSessionId: "root",
  title: `Helper ${taskId}`,
  status,
  startedAt: ago(120_000),
  updatedAt: ago(30_000),
  ...extra,
});

test("the feed limit is four rows", () => {
  assert.equal(FINDINGS_FEED_LIMIT, 4);
});

test("severity reads only the three known values and falls back to a note", () => {
  assert.equal(findingSeverity("critical"), "critical");
  assert.equal(findingSeverity("warning"), "warning");
  assert.equal(findingSeverity("note"), "note");
  for (const value of ["loud", "", undefined, null, 3]) assert.equal(findingSeverity(value), "note");
  assert.deepEqual(FINDING_SEVERITY_LABEL, { critical: "Critical", warning: "Warning", note: "Note" });
  assert.deepEqual(FINDING_SEVERITIES, ["critical", "warning", "note"]);
});

test("a snapshot's findings sort newest first with the id breaking ties and the counts summed", () => {
  assert.equal(runStatusFindings(undefined), undefined);
  assert.equal(runStatusFindings([]), undefined);
  const sameTime = ago(10_000);
  const info = runStatusFindings([
    finding("b", "child", { createdAt: sameTime, severity: "warning" }),
    finding("a", "root", { createdAt: sameTime, severity: "critical" }),
    finding("newest", "root", { createdAt: ago(3_000), severity: "note" }),
    finding("oldest", "grandchild", { createdAt: ago(90_000), severity: "critical" }),
  ]);
  assert.ok(info);
  assert.deepEqual(info.items.map((row) => row.id), ["newest", "b", "a", "oldest"], "newest first, then the larger id");
  assert.deepEqual(info.counts, { total: 4, critical: 2, warning: 1, note: 1 });
  // A timestamp nobody can parse still orders after every dated finding instead of throwing.
  const undated = runStatusFindings([finding("x", "root", { createdAt: "not a date" }), finding("y", "root", { createdAt: ago(1_000) })]);
  assert.deepEqual(undated?.items.map((row) => row.id), ["y", "x"]);
});

test("finding age reads now, seconds, minutes, hours and days, and clamps bad or future stamps to now", () => {
  assert.equal(findingAge(ago(0), now), "now");
  assert.equal(findingAge(ago(4_999), now), "now");
  assert.equal(findingAge(ago(5_000), now), "5s");
  assert.equal(findingAge(ago(59_999), now), "59s");
  assert.equal(findingAge(ago(60_000), now), "1m");
  assert.equal(findingAge(ago(3_599_000), now), "59m");
  assert.equal(findingAge(ago(3_600_000), now), "1h");
  assert.equal(findingAge(ago(86_399_000), now), "23h");
  assert.equal(findingAge(ago(86_400_000), now), "1d");
  assert.equal(findingAge(ago(5 * 86_400_000), now), "5d");
  assert.equal(findingAge(now, now), "now");
  assert.equal(findingAge(now + 60_000, now), "now", "a future stamp is clamped");
  assert.equal(findingAge("not a date", now), "now");
  assert.equal(findingAge(now - 120_000, now), "2m", "a numeric stamp reads the same as an iso string");
});

test("count phrases name only the severities the tree holds", () => {
  assert.equal(findingCountsPhrase({ total: 0, critical: 0, warning: 0, note: 0 }), "");
  assert.equal(findingCountsPhrase({ total: 1, critical: 0, warning: 0, note: 1 }), "1 note");
  assert.equal(findingCountsPhrase({ total: 2, critical: 0, warning: 0, note: 2 }), "2 notes");
  assert.equal(findingCountsPhrase({ total: 2, critical: 1, warning: 1, note: 0 }), "1 critical · 1 warning");
  assert.equal(findingCountsPhrase({ total: 4, critical: 1, warning: 2, note: 1 }), "1 critical · 2 warnings · 1 note");
  assert.equal(findingSeverityCountPhrase("critical", 3), "3 critical");
  assert.equal(findingSeverityCountPhrase("warning", 1), "1 warning");
  assert.equal(findingSeverityCountPhrase("note", 2), "2 notes");
  assert.equal(countsLabel({ total: 0, critical: 0, warning: 0, note: 0 }), "no findings");
  assert.equal(countsLabel({ total: 4, critical: 1, warning: 2, note: 1 }), "1 critical finding, 2 warning findings, 1 note");
  assert.equal(countsLabel({ total: 2, critical: 2, warning: 0, note: 0 }), "2 critical findings");
});

test("an agent toggle's label reads its row whole", () => {
  assert.equal(
    findingAgentLabel({
      id: "helper",
      name: "Check the build",
      step: "Running…",
      state: "running",
      done: 1,
      total: 3,
      elapsed: "2m",
      counts: { total: 2, critical: 1, warning: 1, note: 0 },
    }),
    "Check the build, running, Running…, 1 of 3 steps, 2m, 1 critical finding, 1 warning finding",
  );
  assert.equal(
    findingAgentLabel({ id: "root", name: "This session", state: "idle", done: 0, total: 0, counts: { total: 0, critical: 0, warning: 0, note: 0 } }),
    "This session, idle, no findings",
  );
});

test("a feed row's label names its severity, title, source, location and age", () => {
  const own = finding("a", "root", { title: "Fix the picker", severity: "critical", location: "Picker.ts:42", createdAt: ago(120_000) });
  assert.equal(findingRowLabel(own, "root", now), "Critical finding: Fix the picker, from this session, at Picker.ts:42, 2m");
  const helper = finding("b", "child", { title: "Drop the select", severity: "note", agent: "Child agent", createdAt: ago(10_000) });
  assert.equal(findingRowLabel(helper, "root", now), "Note finding: Drop the select, from Child agent, 10s");
  const blank = finding("c", "root", { title: "Tidy up", severity: "warning", location: "   ", createdAt: ago(2 * 86_400_000) });
  assert.equal(findingRowLabel(blank, "root", now), "Warning finding: Tidy up, from this session, 2d", "a blank location is left out");
});

test("helper rows follow the latest batch: active ones always, finished ones only while they hold findings", () => {
  const subagents = [
    task("a", "helper-a", "running", { startedAt: ago(180_000), title: "Running helper", summary: "Reading files" }),
    task("b", "helper-b", "queued", { startedAt: ago(150_000), title: "Queued helper" }),
    task("c", "helper-c", "completed", { startedAt: ago(120_000), title: "Finished empty helper" }),
    task("d", "helper-d", "completed", { startedAt: ago(90_000), title: "Finished helper with findings", endedAt: ago(30_000) }),
    task("e", "helper-e", "failed", { startedAt: ago(60_000), title: "Failed helper", error: "No route" }),
  ];
  const findingOnD = finding("f", "helper-d", { severity: "critical" });
  const findingOnE = finding("g", "helper-e", { severity: "warning" });
  const agents = findingAgents({ session: session("root"), subagents, childSessions: [], findings: [findingOnD, findingOnE], now });
  assert.deepEqual(agents.map((agent) => agent.id), ["helper-a", "helper-b", "helper-d", "helper-e"], "batch order kept; the finished helper without findings is left out");
  const [running, queued, finished, failed] = agents;
  assert.deepEqual(running, { id: "helper-a", name: "Running helper", step: "Reading files", state: "running", done: 0, total: 0, elapsed: "3m", counts: { total: 0, critical: 0, warning: 0, note: 0 } });
  assert.equal(queued?.state, "queued");
  assert.equal(queued?.step, "Waiting for a free slot…");
  assert.equal(queued?.elapsed, undefined, "a queued helper has no clock yet");
  assert.equal(finished?.state, "completed");
  assert.equal(finished?.step, "Completed");
  assert.deepEqual(finished?.counts, { total: 1, critical: 1, warning: 0, note: 0 });
  assert.equal(failed?.state, "failed", "a failed helper reads failed");
  assert.equal(failed?.step, "No route");
  const cancelled = findingAgents({
    session: session("root"),
    subagents: [task("x", "helper-x", "cancelled")],
    childSessions: [],
    findings: [finding("h", "helper-x")],
    now,
  });
  assert.equal(cancelled[0]?.state, "failed", "a cancelled helper reads with the failed ones");
  assert.equal(cancelled[0]?.step, "Cancelled");
  assert.deepEqual(
    findingAgents({ session: session("root"), subagents: [task("y", "helper-y", "failed")], childSessions: [], findings: [], now }),
    [],
    "a finished helper holding no findings draws no row",
  );
});

test("the open session draws a row only when its own id holds findings, with its plan step and progress", () => {
  const root = session("root", { title: "Root title", status: "running", progress: { markdown: "", steps: [
    { step: "Read the brief", status: "completed" },
    { step: "Verify the build", status: "in_progress" },
    { step: "Publish", status: "pending" },
  ] } });
  const without = findingAgents({ session: root, subagents: [], childSessions: [], findings: [finding("f", "child")], now });
  assert.deepEqual(without.map((agent) => agent.id), ["child"], "another session's finding does not give the open session a row");
  const withOwn = findingAgents({
    session: root,
    subagents: [],
    childSessions: [],
    findings: [finding("f", "root", { severity: "warning" })],
    now,
  });
  assert.deepEqual(withOwn, [{
    id: "root",
    name: "This session",
    step: "Verify the build",
    state: "running",
    done: 1,
    total: 3,
    counts: { total: 1, critical: 0, warning: 1, note: 0 },
  }]);
  const pendingOnly = findingAgents({
    session: session("root", { status: "waiting", progress: { markdown: "", steps: [
      { step: "Read the brief", status: "completed" },
      { step: "Verify the build", status: "pending" },
    ] } }),
    subagents: [],
    childSessions: [],
    findings: [finding("f", "root")],
    now,
  });
  assert.equal(pendingOnly[0]?.step, "Verify the build");
  assert.equal(pendingOnly[0]?.state, "waiting");
  const completedOnly = findingAgents({
    session: session("root", { status: "error", progress: { markdown: "", steps: [{ step: "Read the brief", status: "completed" }] } }),
    subagents: [],
    childSessions: [],
    findings: [finding("f", "root")],
    now,
  });
  assert.equal(completedOnly[0]?.step, "Read the brief", "a finished plan names its last completed step");
  assert.equal(completedOnly[0]?.state, "error");
  const noPlan = findingAgents({ session: session("root", { status: "idle" }), subagents: [], childSessions: [], findings: [finding("f", "root")], now });
  assert.equal(noPlan[0]?.step, undefined);
  assert.equal(noPlan[0]?.state, "idle");
  assert.deepEqual({ done: noPlan[0]?.done, total: noPlan[0]?.total }, { done: 0, total: 0 });
});

test("child sessions holding findings follow in the order they arrived, with their plan step or status word", () => {
  const childA = session("child-a", { title: "Child A", status: "running", progress: { markdown: "", steps: [
    { step: "Check the tests", status: "in_progress" },
    { step: "Report", status: "pending" },
  ] } });
  const childB = session("child-b", { title: "Child B", status: "waiting" });
  const childWithout = session("child-c", { title: "Child C", status: "running" });
  const agents = findingAgents({
    session: session("root"),
    subagents: [],
    childSessions: [childB, childWithout, childA],
    findings: [
      finding("fa", "child-a", { severity: "critical" }),
      finding("fb", "child-b", { severity: "note" }),
      finding("fb2", "child-b", { severity: "note" }),
    ],
    now,
  });
  assert.deepEqual(agents.map((agent) => agent.id), ["child-b", "child-a"], "the registry's order wins; a child without findings is left out");
  assert.deepEqual(agents[0], {
    id: "child-b",
    name: "Child B",
    step: "Waiting for your answer",
    state: "waiting",
    done: 0,
    total: 0,
    counts: { total: 2, critical: 0, warning: 0, note: 2 },
  });
  assert.deepEqual(agents[1], {
    id: "child-a",
    name: "Child A",
    step: "Check the tests",
    state: "running",
    done: 0,
    total: 2,
    counts: { total: 1, critical: 1, warning: 0, note: 0 },
  });
});

test("a finding deeper than the listed children names its newest finding's agent", () => {
  const agents = findingAgents({
    session: session("root"),
    subagents: [],
    childSessions: [],
    findings: [
      finding("older", "grand", { agent: "Older agent", createdAt: ago(40_000), severity: "warning" }),
      finding("newer", "grand", { agent: "Newest agent", createdAt: ago(5_000), severity: "critical" }),
      finding("other", "grand-2", { agent: "   ", createdAt: ago(30_000) }),
      finding("blank-again", "grand-2", { agent: "", createdAt: ago(10_000) }),
    ],
    now,
  });
  assert.deepEqual(agents.map((agent) => agent.id), ["grand", "grand-2"], "deeper sessions follow the newest finding first");
  assert.deepEqual(agents[0], {
    id: "grand",
    name: "Newest agent",
    state: "idle",
    done: 0,
    total: 0,
    counts: { total: 2, critical: 1, warning: 1, note: 0 },
  });
  assert.equal(agents[1]?.name, "grand-2", "no agent name leaves the session id to name the row");
  // An unnamed own session still reads as this session.
  const ownDeep = findingAgents({
    session: session("root"),
    subagents: [],
    childSessions: [],
    findings: [finding("x", "root")],
    now,
  });
  assert.equal(ownDeep[0]?.name, "This session");
});

test("rows come in one deterministic order and a session is never listed twice", () => {
  const subagents = [
    task("a", "helper-a", "running", { startedAt: ago(180_000) }),
    task("b", "child-a", "completed", { startedAt: ago(120_000), endedAt: ago(40_000) }),
  ];
  const childA = session("child-a", { title: "Child A", status: "running" });
  const childB = session("child-b", { title: "Child B", status: "idle" });
  const findings = [
    finding("f1", "root", { severity: "critical", createdAt: ago(10_000) }),
    finding("f2", "child-a", { severity: "warning", createdAt: ago(20_000) }),
    finding("f3", "grand", { agent: "Deep agent", severity: "note", createdAt: ago(30_000) }),
    finding("f4", "child-b", { severity: "note", createdAt: ago(5_000) }),
  ];
  const agents = findingAgents({ session: session("root", { status: "running" }), subagents, childSessions: [childB, childA], findings, now });
  assert.deepEqual(agents.map((agent) => agent.id), ["helper-a", "child-a", "root", "child-b", "grand"],
    "helpers, then the open session, then listed children in registry order, then any deeper session");
  assert.equal(agents.filter((agent) => agent.id === "child-a").length, 1, "a child that is also a helper row is listed once");
});
