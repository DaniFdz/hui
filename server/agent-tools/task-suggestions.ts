/**
 * Follow-up suggestions recorded by the `suggest_task` agent tool, and the
 * findings feed they aggregate into over the agent tree: the recording session
 * and every ancestor see a finding stamped with the recording agent's title.
 *
 * Deliberately gateway-memory only, like OpenClaw's suggestion cards: the
 * registry format is unchanged and a restart drops pending cards. Recording a
 * suggestion never starts work; the operator starts, files or dismisses it.
 * Also holds the suggestion limits, start modes and the prompt text sent to sessions and Jira.
 */
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { isAbsolute, normalize } from "node:path";

import type { FindingSeverity, TaskSuggestion, TaskSuggestionStartMode } from "../api/task-suggestions.ts";
import type { SessionFinding } from "../api/session-events.ts";
export type { TaskSuggestionStartMode } from "../api/task-suggestions.ts";

export const TASK_SUGGESTION_START_MODES: readonly TaskSuggestionStartMode[] = ["session", "worktree", "current"];

/** How many findings one tree's aggregated feed keeps, newest first: a long-running tree stays bounded however many
 * descendants record findings, and counts shown in the UI are of this capped set. */
export const FINDINGS_TREE_LIMIT = 50;

export const TASK_SUGGESTION_LIMITS = {
  title: 120,
  problem: 12_000,
  fix: 8_000,
  cwd: 4_096,
  location: 200,
  perSession: 20,
} as const;

/** Where a suggestion became a finding: the recording agent's title and the session ids above it, nearest first. */
export type TaskSuggestionContext = { agent?: string; ancestors?: readonly string[] };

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

export class TaskSuggestionInputError extends Error {
  override name = "TaskSuggestionInputError";
}

export class TaskSuggestionNotFoundError extends Error {
  override name = "TaskSuggestionNotFoundError";
}

function field(params: Record<string, unknown>, key: string, maximum: number, optional = false): string {
  const raw = params[key];
  if (raw === undefined && optional) return "";
  if (typeof raw !== "string") throw new TaskSuggestionInputError(`${key} must be text.`);
  const value = raw.trim();
  if (!value && !optional) throw new TaskSuggestionInputError(`${key} must not be empty.`);
  if (value.length > maximum) throw new TaskSuggestionInputError(`${key} must be at most ${maximum} characters.`);
  return value;
}

function severityOf(params: Record<string, unknown>): FindingSeverity {
  const raw = params["severity"];
  if (raw === undefined) return "note";
  if (raw === "critical" || raw === "warning" || raw === "note") return raw;
  throw new TaskSuggestionInputError("severity must be critical, warning or note.");
}

/** The recording session and every ancestor, deduped in order. */
function treeIds(sessionId: string, ancestors: readonly string[] = []): string[] {
  return [...new Set([sessionId, ...ancestors].filter((id) => id.length > 0))];
}

export class TaskSuggestionStore {
  #bySession = new Map<string, TaskSuggestion[]>();
  /** Each session's aggregated findings, newest first. */
  #findings = new Map<string, SessionFinding[]>();
  /** The sessions whose findings feed holds one suggestion, recorded when it is made. */
  #findingTree = new Map<string, readonly string[]>();
  #onChange: (sessionId: string) => void;
  #uuid: () => string;
  #now: () => Date;

  constructor(options: { onChange?: (sessionId: string) => void; uuid?: () => string; now?: () => Date } = {}) {
    this.#onChange = options.onChange ?? (() => {});
    this.#uuid = options.uuid ?? randomUUID;
    this.#now = options.now ?? (() => new Date());
  }

  setChangeListener(listener: (sessionId: string) => void): void {
    this.#onChange = listener;
  }

  /** Newest first, so the latest flagged follow-up is the one shown. */
  list(sessionId: string): TaskSuggestion[] {
    return [...(this.#bySession.get(sessionId) ?? [])];
  }

  /** The recording session's own findings plus every descendant's, newest first, capped at the newest 50. */
  findings(sessionId: string): SessionFinding[] {
    return (this.#findings.get(sessionId) ?? []).map((finding) => ({ ...finding }));
  }

  get(sessionId: string, id: string): TaskSuggestion {
    const found = this.#bySession.get(sessionId)?.find((suggestion) => suggestion.id === id);
    if (!found) throw new TaskSuggestionNotFoundError(`No pending suggestion ${id}; it may already have been started or dismissed.`);
    return found;
  }

  /** Validates agent input. `defaultCwd` is the calling session's directory;
   * on a remote `worker` it is a path there, checked when a session starts. */
  async suggest(
    sessionId: string, params: Record<string, unknown>, defaultCwd: string, worker?: string, context: TaskSuggestionContext = {},
  ): Promise<TaskSuggestion> {
    const title = field(params, "title", TASK_SUGGESTION_LIMITS.title);
    const problem = field(params, "problem", TASK_SUGGESTION_LIMITS.problem);
    const fix = field(params, "fix", TASK_SUGGESTION_LIMITS.fix, true);
    const severity = severityOf(params);
    const location = field(params, "location", TASK_SUGGESTION_LIMITS.location, true);
    const requestedCwd = field(params, "cwd", TASK_SUGGESTION_LIMITS.cwd, true);
    if (requestedCwd && !isAbsolute(requestedCwd)) throw new TaskSuggestionInputError("cwd must be an absolute path.");
    const cwd = normalize(requestedCwd || defaultCwd);
    const info = worker ? undefined : await stat(cwd).catch(() => undefined);
    if (!worker && !info?.isDirectory()) throw new TaskSuggestionInputError(`cwd is not a directory: ${cwd}`);
    const current = this.#bySession.get(sessionId) ?? [];
    if (current.length >= TASK_SUGGESTION_LIMITS.perSession) {
      throw new TaskSuggestionInputError(`This session already has ${TASK_SUGGESTION_LIMITS.perSession} pending suggestions. Dismiss stale ones first.`);
    }
    const suggestion: TaskSuggestion = {
      id: this.#uuid(), title, problem, fix, cwd, ...(worker ? { worker } : {}), createdAt: this.#now().toISOString(),
      severity, ...(location ? { location } : {}),
    };
    this.#bySession.set(sessionId, [suggestion, ...current]);
    const tree = treeIds(sessionId, context.ancestors);
    this.#findingTree.set(suggestion.id, tree);
    const finding: SessionFinding = {
      id: suggestion.id, sessionId, agent: context.agent ?? sessionId, title, severity,
      ...(location ? { location } : {}), createdAt: suggestion.createdAt,
    };
    for (const id of tree) this.#findings.set(id, [finding, ...(this.#findings.get(id) ?? [])].slice(0, FINDINGS_TREE_LIMIT));
    for (const id of tree) this.#onChange(id);
    return suggestion;
  }

  #claims = new Set<string>();

  /** Reserves a card while its session starts, so a double click cannot start
   * the same follow-up twice. Pair with `release` on failure or `remove`. */
  claim(sessionId: string, id: string): TaskSuggestion {
    const found = this.get(sessionId, id);
    if (this.#claims.has(id)) throw new TaskSuggestionInputError("That suggestion is already starting.");
    this.#claims.add(id);
    return found;
  }

  release(id: string): void {
    this.#claims.delete(id);
  }

  /** Removes one pending card. Used for agent/operator dismissal and once a
   * start or Jira filing has succeeded. */
  remove(sessionId: string, id: string): TaskSuggestion {
    const current = this.#bySession.get(sessionId) ?? [];
    const found = current.find((suggestion) => suggestion.id === id);
    if (!found) throw new TaskSuggestionNotFoundError(`No pending suggestion ${id}; it may already have been started or dismissed.`);
    this.#claims.delete(id);
    const next = current.filter((suggestion) => suggestion.id !== id);
    if (next.length) this.#bySession.set(sessionId, next);
    else this.#bySession.delete(sessionId);
    const tree = this.#findingTree.get(id) ?? [sessionId];
    this.#findingTree.delete(id);
    for (const treeId of tree) this.#removeFinding(treeId, id);
    for (const treeId of tree) this.#onChange(treeId);
    return found;
  }

  #removeFinding(sessionId: string, id: string): void {
    const current = this.#findings.get(sessionId);
    if (!current) return;
    const next = current.filter((finding) => finding.id !== id);
    if (next.length) this.#findings.set(sessionId, next);
    else this.#findings.delete(sessionId);
  }

  /** Deleted sessions take their cards and findings with them; their findings leave surviving ancestors too. */
  forget(sessionIds: Iterable<string>): void {
    const forgotten = new Set(sessionIds);
    if (!forgotten.size) return;
    const affected = new Set<string>();
    for (const sessionId of forgotten) {
      for (const suggestion of this.#bySession.get(sessionId) ?? []) {
        const tree = this.#findingTree.get(suggestion.id) ?? [sessionId];
        this.#findingTree.delete(suggestion.id);
        this.#claims.delete(suggestion.id);
        for (const treeId of tree) {
          this.#removeFinding(treeId, suggestion.id);
          if (!forgotten.has(treeId)) affected.add(treeId);
        }
      }
      this.#bySession.delete(sessionId);
      this.#findings.delete(sessionId);
    }
    for (const id of affected) this.#onChange(id);
  }

  /** The bridge-facing tool contract: `suggest_task` and `dismiss_task`. */
  async tool(
    sessionId: string, action: string, params: Record<string, unknown>, defaultCwd: string, worker?: string, context?: TaskSuggestionContext,
  ): Promise<unknown> {
    if (action === "suggest_task") {
      const suggestion = await this.suggest(sessionId, params, defaultCwd, worker, context);
      return { taskId: suggestion.id, title: suggestion.title, cwd: suggestion.cwd, status: "pending" };
    }
    if (action === "dismiss_task") {
      const id = field(params, "task_id", 100);
      // Existence in the caller's session first, so another session's claim never leaks.
      this.get(sessionId, id);
      if (this.#claims.has(id)) throw new TaskSuggestionInputError("The operator is already starting that suggestion.");
      this.remove(sessionId, id);
      return { taskId: id, status: "dismissed" };
    }
    throw new TaskSuggestionInputError(`Unknown task suggestion action: ${action}`);
  }
}
