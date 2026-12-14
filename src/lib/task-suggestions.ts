/** Normalizes task suggestions and previews session and Jira prompts. A suggestion is marked in the transcript the
 * way its rows are: its open state and its "Copied task" confirmation both read the `suggestion:<id>` marker. */
import type { FindingSeverity, TaskSuggestion } from "../api/schema/task-suggestions.ts";
export type { FindingSeverity, TaskSuggestion, TaskSuggestionStartMode } from "../api/schema/task-suggestions.ts";

const TASK_SUGGESTION_LIMITS = {
  title: 120,
  problem: 12_000,
  fix: 8_000,
  cwd: 4_096,
  location: 200,
  perSession: 20,
} as const;

function text(value: unknown, maximum: number): string {
  return typeof value === "string" ? value.trim().slice(0, maximum) : "";
}

/** Only `critical`, `warning` and `note`; anything else reads as a note, as a card's own severity does. */
function severity(value: unknown): FindingSeverity {
  return value === "critical" || value === "warning" || value === "note" ? value : "note";
}

/** Browser-side normalization of the snapshot field; drops malformed rows. */
export function parseTaskSuggestions(value: unknown): TaskSuggestion[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, TASK_SUGGESTION_LIMITS.perSession).flatMap((item): TaskSuggestion[] => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const row = item as Record<string, unknown>;
    const suggestion = {
      id: text(row["id"], 100),
      title: text(row["title"], TASK_SUGGESTION_LIMITS.title),
      problem: text(row["problem"], TASK_SUGGESTION_LIMITS.problem),
      fix: text(row["fix"], TASK_SUGGESTION_LIMITS.fix),
      cwd: text(row["cwd"], TASK_SUGGESTION_LIMITS.cwd),
      createdAt: text(row["createdAt"], 40),
      severity: severity(row["severity"]),
    };
    const location = text(row["location"], TASK_SUGGESTION_LIMITS.location);
    if (!suggestion.id || !suggestion.title || !suggestion.problem || !suggestion.cwd) return [];
    return [location ? { ...suggestion, location } : suggestion];
  });
}

/** The last path segment, which is how a suggested task's path chip names where its work would run. */
export function taskSuggestionLocation(cwd: string): string {
  const trimmed = cwd.replace(/[\\/]+$/u, "");
  return trimmed.split(/[\\/]/u).at(-1) || cwd;
}

/** Plain one-paragraph preview of the problem for the clamped card summary. */
export function taskSuggestionPreview(problem: string): string {
  return problem
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|>\s?|\d+[.)]\s+)/gmu, "")
    .replace(/[`*_]/gu, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Problem and, when known, the proposed fix as Markdown sections. This is
 * the Jira description; the local working directory is left out. */
export function taskSuggestionJiraDescription(suggestion: Pick<TaskSuggestion, "problem" | "fix">): string {
  return [
    "## Problem", suggestion.problem,
    ...(suggestion.fix ? ["## Proposed fix", suggestion.fix] : []),
  ].join("\n\n");
}

/** First turn of a session started from the card. Without a known fix the
 * session is asked to find the cause before changing code. */
export function taskSuggestionPrompt(suggestion: Pick<TaskSuggestion, "title" | "problem" | "fix">): string {
  return [
    `# ${suggestion.title}`,
    "## Problem", suggestion.problem,
    "## Proposed fix",
    suggestion.fix || "Not known yet. Investigate and confirm the root cause before changing code.",
  ].join("\n\n");
}

/** The suggestion id a `suggestion:<id>` copy marker names, empty otherwise. */
export function suggestionCopyId(copiedId: string): string {
  return copiedId.startsWith("suggestion:") ? copiedId.slice("suggestion:".length) : "";
}
