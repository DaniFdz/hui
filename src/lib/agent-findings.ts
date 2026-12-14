/**
 * Pure helpers for the Agent findings section of Run status: the checks and severity summaries its header prints,
 * the latest batch's findings and agent filters, the readout of a helper's current step, and where a finding's
 * `path:line` points. No state: the component owns the filter and the gateway owns the reports.
 */
import type { AgentFinding, SubagentTaskView } from "../api/sessions.ts";

/** The feed keeps the latest findings of the batch, like affectUI's Agent Findings card. */
export const FINDINGS_FEED_LIMIT = 4;

export type FindingCounts = { critical: number; warning: number; note: number };

export function findingCounts(findings: readonly AgentFinding[]): FindingCounts {
  const counts = { critical: 0, warning: 0, note: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
}

/** What the section header prints after its title: checks done of total, then the non-zero severities. */
export function findingSummary(tasks: readonly SubagentTaskView[], findings: readonly AgentFinding[]): string {
  const parts: string[] = [];
  const checks = tasks.reduce((sum, task) => {
    const done = task.progress?.done;
    const total = task.progress?.total;
    return done === undefined || total === undefined ? sum : { done: sum.done + done, total: sum.total + total, count: sum.count + 1 };
  }, { done: 0, total: 0, count: 0 });
  if (checks.count > 0) parts.push(`${checks.done} of ${checks.total} checks`);
  const counts = findingCounts(findings);
  if (counts.critical > 0) parts.push(`${counts.critical} critical`);
  if (counts.warning > 0) parts.push(`${counts.warning} ${counts.warning === 1 ? "warning" : "warnings"}`);
  if (counts.note > 0) parts.push(`${counts.note} ${counts.note === 1 ? "note" : "notes"}`);
  return parts.join(" · ");
}

/** Findings reported by the given tasks, newest first, in the order the gateway stored them. */
export function batchFindings(findings: readonly AgentFinding[], tasks: readonly SubagentTaskView[]): AgentFinding[] {
  const ids = new Set(tasks.map((task) => task.taskId));
  return findings.filter((finding) => ids.has(finding.taskId));
}

/** Whether the section has anything to show: any helper's progress or any finding from the batch. */
export function hasAgentFindings(tasks: readonly SubagentTaskView[], findings: readonly AgentFinding[]): boolean {
  return batchFindings(findings, tasks).length > 0 || tasks.some((task) => task.progress !== undefined);
}

/** The findings the feed shows: the batch's, minus filtered-out agents, newest first, at most `limit`. */
export function visibleFindings(
  findings: readonly AgentFinding[],
  tasks: readonly SubagentTaskView[],
  excluded: ReadonlySet<string>,
  limit = FINDINGS_FEED_LIMIT,
): AgentFinding[] {
  const allowed = new Set(tasks.filter((task) => !excluded.has(task.taskId)).map((task) => task.taskId));
  return findings.filter((finding) => allowed.has(finding.taskId)).slice(0, limit);
}

/** The tasks shown as agent rows: the batch without the operators' filtered-out agents. */
export function visibleAgents(tasks: readonly SubagentTaskView[], excluded: ReadonlySet<string>): SubagentTaskView[] {
  return tasks.filter((task) => !excluded.has(task.taskId));
}

export function toggleFindingAgent(excluded: ReadonlySet<string>, taskId: string): Set<string> {
  const next = new Set(excluded);
  if (next.has(taskId)) next.delete(taskId);
  else next.add(taskId);
  return next;
}

/** A helper's current step: its reported step, or what its status says while it has not reported one. */
export function findingAgentStep(task: SubagentTaskView): string {
  if (task.progress?.step?.trim()) return task.progress.step.trim();
  if (task.status === "queued") return "Waiting for a free slot…";
  if (task.status === "starting") return "Starting…";
  if (task.status === "running") return task.summary?.trim() || "Running…";
  if (task.status === "completed") return task.summary?.trim() || "Completed";
  if (task.status === "cancelled") return task.error?.trim() || "Cancelled";
  if (task.status === "timed_out") return task.error?.trim() || "Timed out";
  if (task.status === "interrupted") return task.error?.trim() || "Interrupted";
  return task.error?.trim() || "Failed";
}

/** `done/total` when the helper reported both counts. */
export function findingAgentCount(task: SubagentTaskView): string {
  const done = task.progress?.done;
  const total = task.progress?.total;
  return done === undefined || total === undefined ? "" : `${done}/${total}`;
}

/** The bar's fill, a whole percentage clamped to 0-100; undefined when the helper reported no counts. */
export function findingAgentPercent(task: SubagentTaskView): number | undefined {
  const done = task.progress?.done;
  const total = task.progress?.total;
  if (done === undefined || total === undefined || total <= 0) return undefined;
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)));
}

/** Splits a finding's `location` into a path and an optional line for the Files link. */
export function splitFindingLocation(location: string | undefined): { path: string; line?: number } | undefined {
  const value = location?.trim();
  if (!value) return undefined;
  const match = /^(.*?)(?::(\d+))?$/u.exec(value);
  const path = match?.[1]?.trim() ?? "";
  if (!path) return undefined;
  if (match?.[2] === undefined) return { path };
  const line = Number(match[2]);
  return Number.isSafeInteger(line) && line > 0 ? { path, line } : { path: value };
}
