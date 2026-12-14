/** Pure helpers for presenting spawned-subagent progress. */

export type SubagentTiming = {
  status: string;
  startedAt: string;
  endedAt?: string;
  updatedAt?: string;
};

/** What a helper's one-line status reads: the fields its own summary line names. */
export type SubagentSummarySource = {
  status: string;
  summary?: string;
  error?: string;
};

const ACTIVE = new Set(["queued", "starting", "running"]);

/** How long a finished batch stays on screen: OpenClaw's retention for finished subagents. */
export const FINISHED_BATCH_VISIBLE_MS = 60 * 60_000;

export function isSubagentActive(status: string): boolean {
  return ACTIVE.has(status);
}

/** Formats a duration like OpenClaw's session list: `6s`, `34m 25s`, `1h 2m`. */
export function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0s";
  const total = Math.floor(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes > 0) return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
  return `${seconds}s`;
}

/** Elapsed time from start to end (or `now` while active); undefined when unknown. */
export function subagentElapsed(task: SubagentTiming, now = Date.now()): string | undefined {
  const start = Date.parse(task.startedAt);
  if (!Number.isFinite(start)) return undefined;
  const endSource = isSubagentActive(task.status) ? undefined : task.endedAt ?? task.updatedAt;
  const end = endSource ? Date.parse(endSource) : now;
  if (!Number.isFinite(end)) return undefined;
  return formatElapsed(end - start);
}

/** The one line a helper's row prints under its name: the parent's latest summary, or why it stopped. */
export function subagentSummary(task: SubagentSummarySource): string {
  if (task.status === "queued") return "Waiting for a free slot…";
  if (task.status === "starting") return "Starting…";
  if (task.status === "running") return task.summary?.trim() || "Running…";
  if (task.status === "completed") return task.summary?.trim() || "Completed";
  if (task.status === "cancelled") return task.error?.trim() || "Cancelled";
  if (task.status === "timed_out") return task.error?.trim() || "Timed out";
  if (task.status === "interrupted") return task.error?.trim() || "Interrupted";
  return task.error?.trim() || "Failed";
}

export type SubagentVisualState = "queued" | "running" | "completed" | "failed" | "cancelled";

export function subagentVisualState(status: string): SubagentVisualState {
  if (status === "queued") return "queued";
  if (isSubagentActive(status)) return "running";
  if (status === "completed") return "completed";
  if (status === "cancelled") return "cancelled";
  return "failed";
}

/**
 * The latest batch of a session's subagents, in spawn order: a child spawned while an earlier one is still active
 * joins that one's batch. Empty once the batch has been finished for `FINISHED_BATCH_VISIBLE_MS`.
 */
export function latestSubagentBatch<T extends SubagentTiming>(tasks: readonly T[], now = Date.now()): T[] {
  let batch: T[] = [];
  let end = -Infinity;
  for (const task of tasks.toSorted((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    if (Date.parse(task.startedAt) > end) batch = [];
    batch.push(task);
    end = Math.max(end, isSubagentActive(task.status) ? Infinity : Date.parse(task.endedAt ?? task.updatedAt ?? task.startedAt));
  }
  return end + FINISHED_BATCH_VISIBLE_MS > now ? batch : [];
}
