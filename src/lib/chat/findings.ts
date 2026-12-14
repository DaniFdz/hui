/**
 * The Run status popover's Findings section: the conversation tree's aggregated pending
 * findings read newest first with their severity counts and ages, the words the pill, the
 * feed rows and the agent toggles print, and the agent rows that filter the feed to one
 * helper, the open session or a child, capped so one tree cannot draw unbounded toggles.
 * Pure, so the view and its tests read like the pill.
 */
import type { ProgressStep, SessionFinding, SessionStatus, SessionView, SubagentTaskView } from "../../api/sessions.ts";
import type { FindingSeverity } from "../task-suggestions.ts";
import { sessionStatusLabel } from "../session/labels.ts";
import { isSubagentActive, latestSubagentBatch, subagentElapsed, subagentSummary, subagentVisualState } from "../subagent-activity.ts";

/** How many feed rows the section draws before folding the rest behind one note. */
export const FINDINGS_FEED_LIMIT = 4;

/** How many agent toggles the section draws before folding the rest behind one "+N more agents" note. */
export const FINDING_AGENTS_LIMIT = 8;

/** The order severities are printed in, most urgent first. */
export const FINDING_SEVERITIES: readonly FindingSeverity[] = ["critical", "warning", "note"];

/** Only the three severities exist; anything else reads as a note. */
export function findingSeverity(value: unknown): FindingSeverity {
  return value === "critical" || value === "warning" || value === "note" ? value : "note";
}

export const FINDING_SEVERITY_LABEL: Record<FindingSeverity, string> = {
  critical: "Critical",
  warning: "Warning",
  note: "Note",
};

export type FindingCounts = { total: number; critical: number; warning: number; note: number };

export type RunStatusFindings = { items: readonly SessionFinding[]; counts: FindingCounts };

export type FindingAgentState = "running" | "queued" | "completed" | "failed" | "waiting" | "idle" | "error";

export type FindingAgent = {
  id: string;
  name: string;
  step?: string;
  state: FindingAgentState;
  done: number;
  total: number;
  elapsed?: string;
  counts: FindingCounts;
};

function emptyCounts(): FindingCounts {
  return { total: 0, critical: 0, warning: 0, note: 0 };
}

/** A parsed timestamp, or nothing when the value names no date. */
function parsedTime(value: string | number): number | undefined {
  const at = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
}

/** The findings sorted newest first, with the totals the section head and the pill print. */
export function runStatusFindings(findings: readonly SessionFinding[] | undefined): RunStatusFindings | undefined {
  if (!findings?.length) return undefined;
  const items = [...findings].sort((a, b) => {
    const byTime = (parsedTime(b.createdAt) ?? 0) - (parsedTime(a.createdAt) ?? 0);
    if (byTime !== 0) return byTime;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
  const counts = emptyCounts();
  for (const finding of items) {
    counts.total += 1;
    counts[findingSeverity(finding.severity)] += 1;
  }
  return { items, counts };
}

/** How long ago a finding was recorded, in the feed's compact units; a bad or future time reads "now". */
export function findingAge(createdAt: string | number, now = Date.now()): string {
  const at = parsedTime(createdAt);
  if (at === undefined) return "now";
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 5) return "now";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

/** One severity's visible count, as the totals spans and the phrase join it. */
export function findingSeverityCountPhrase(severity: FindingSeverity, count: number): string {
  if (severity === "critical") return `${count} critical`;
  if (severity === "warning") return `${count} warning${count === 1 ? "" : "s"}`;
  return `${count} note${count === 1 ? "" : "s"}`;
}

/** The nonzero severities joined for the pill detail; empty when there are no findings. */
export function findingCountsPhrase(counts: FindingCounts): string {
  if (counts.total === 0) return "";
  return FINDING_SEVERITIES
    .filter((severity) => counts[severity] > 0)
    .map((severity) => findingSeverityCountPhrase(severity, counts[severity]))
    .join(" · ");
}

/** What an accessible label says the findings are: "1 critical finding, 2 warning findings, 1 note". */
export function countsLabel(counts: FindingCounts): string {
  if (counts.total === 0) return "no findings";
  const parts = FINDING_SEVERITIES.flatMap((severity) => {
    const count = counts[severity];
    if (count <= 0) return [];
    if (severity === "critical") return [`${count} critical finding${count === 1 ? "" : "s"}`];
    if (severity === "warning") return [`${count} warning finding${count === 1 ? "" : "s"}`];
    return [`${count} note${count === 1 ? "" : "s"}`];
  });
  return parts.join(", ");
}

/** The agent toggle's accessible name: its own row, read out with its state, progress, clock and findings. */
export function findingAgentLabel(agent: FindingAgent): string {
  return [
    agent.name,
    agent.state,
    ...(agent.step ? [agent.step] : []),
    ...(agent.total > 0 ? [`${agent.done} of ${agent.total} steps`] : []),
    ...(agent.elapsed ? [agent.elapsed] : []),
    countsLabel(agent.counts),
  ].join(", ");
}

/** A feed row's accessible name: severity, title, where it came from, where it is and how old it is. */
export function findingRowLabel(finding: SessionFinding, ownSessionId: string, now = Date.now()): string {
  const source = finding.sessionId === ownSessionId ? "this session" : finding.agent;
  const location = finding.location?.trim();
  return `${FINDING_SEVERITY_LABEL[findingSeverity(finding.severity)]} finding: ${finding.title}, from ${source}${location ? `, at ${location}` : ""}, ${findingAge(finding.createdAt, now)}`;
}

/** What a session's own state word says in a finding row. */
function agentState(status: SessionStatus): FindingAgentState {
  if (status === "running") return "running";
  if (status === "waiting") return "waiting";
  if (status === "error") return "error";
  return "idle";
}

/** The plan step a session is on: the one in progress, else the first pending, else the last it completed. */
function planStep(steps: readonly ProgressStep[]): string | undefined {
  const inProgress = steps.find((step) => step.status === "in_progress");
  if (inProgress) return inProgress.step;
  const pending = steps.find((step) => step.status === "pending");
  if (pending) return pending.step;
  return steps.filter((step) => step.status === "completed").at(-1)?.step;
}

function progressCounts(steps: readonly ProgressStep[]): { done: number; total: number } {
  return { done: steps.filter((step) => step.status === "completed").length, total: steps.length };
}

/** A session's row: its state, its plan step and its progress, named by the caller. */
function findingAgentFor(session: SessionView, id: string, name: string, counts: FindingCounts, options: { statusStep: boolean }): FindingAgent {
  const steps = session.progress?.steps ?? [];
  const step = planStep(steps) ?? (options.statusStep ? sessionStatusLabel(session) : undefined);
  const progress = progressCounts(steps);
  return {
    id,
    name,
    ...(step ? { step } : {}),
    state: agentState(session.status),
    ...progress,
    counts,
  };
}

/** Sums each session's findings once, so a row's counts and the tree's totals cannot drift. */
function countsBySession(findings: readonly SessionFinding[]): Map<string, FindingCounts> {
  const counts = new Map<string, FindingCounts>();
  for (const finding of findings) {
    let entry = counts.get(finding.sessionId);
    if (!entry) {
      entry = emptyCounts();
      counts.set(finding.sessionId, entry);
    }
    entry.total += 1;
    entry[findingSeverity(finding.severity)] += 1;
  }
  return counts;
}

const NO_FINDINGS = emptyCounts();

/**
 * The rows that filter the Findings feed, in the order the popover lists them: the latest helper batch (each active
 * helper, and each finished one still holding findings), the open session when its own id has findings, the ordinary
 * child sessions holding findings in the order they arrived, and finally any other session a finding names — a deeper
 * descendant than the registry listed — named for its newest finding's agent.
 */
export function findingAgents(input: {
  session: SessionView;
  subagents: readonly SubagentTaskView[];
  childSessions: readonly SessionView[];
  findings: readonly SessionFinding[];
  now?: number;
}): FindingAgent[] {
  const now = input.now ?? Date.now();
  const counts = countsBySession(input.findings);
  const agents: FindingAgent[] = [];
  const listed = new Set<string>();
  const append = (agent: FindingAgent) => {
    if (listed.has(agent.id)) return;
    listed.add(agent.id);
    agents.push(agent);
  };
  for (const task of latestSubagentBatch(input.subagents, now)) {
    const taskCounts = counts.get(task.sessionId) ?? NO_FINDINGS;
    if (!isSubagentActive(task.status) && taskCounts.total === 0) continue;
    const state = subagentVisualState(task.status);
    const elapsed = task.status === "queued" ? undefined : subagentElapsed(task, now);
    append({
      id: task.sessionId,
      name: task.title,
      step: subagentSummary(task).replace(/\s+/g, " "),
      state: state === "cancelled" ? "failed" : state,
      done: 0,
      total: 0,
      ...(elapsed ? { elapsed } : {}),
      counts: taskCounts,
    });
  }
  const own = counts.get(input.session.id);
  if (own) append(findingAgentFor(input.session, input.session.id, "This session", own, { statusStep: false }));
  for (const session of input.childSessions) {
    const sessionCounts = counts.get(session.id);
    if (!sessionCounts || listed.has(session.id)) continue;
    append(findingAgentFor(session, session.id, session.title, sessionCounts, { statusStep: true }));
  }
  for (const finding of runStatusFindings(input.findings)?.items ?? []) {
    if (listed.has(finding.sessionId)) continue;
    const name = finding.sessionId === input.session.id
      ? "This session"
      : finding.agent.trim() || finding.sessionId;
    append({
      id: finding.sessionId,
      name,
      state: "idle",
      done: 0,
      total: 0,
      counts: counts.get(finding.sessionId) ?? NO_FINDINGS,
    });
  }
  return agents;
}
