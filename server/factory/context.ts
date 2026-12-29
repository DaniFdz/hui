/**
 * What one Software Factory stage attempt's own session reported about its context window: the runtime usage a node
 * worker's conversation measures, mapped to the report a stage run keeps, and the join that says which live session
 * runs a running attempt of a lane.
 *
 * Nothing here derives a context report from anything else. A stage run's `% ctx` is its session's own measurement —
 * tokens it holds of its model's window, with the split its runtime estimated — never its cumulative token spend and
 * never a default window, so an attempt whose session reported nothing carries no report at all. The join is the one
 * the Agent Crew and the lane's live projection both use, so the two never name different sessions for the same
 * attempt: a session joins the attempt whose stage skill its title names, else the newest attempt still open, and a
 * session from another directory joins nothing. Pure: no disk, network, clock or uuid.
 */
import type { ContextUsagePart, RuntimeUsage } from "../api/session-events.ts";
import { FACTORY_CONTEXT_LABEL_LIMIT, FACTORY_CONTEXT_PART_LIMIT } from "./state-machine.ts";
import type { FactoryContextPart, FactoryLane } from "./state-machine.ts";

/** HUI's own name for each kind of content a context holds, the same names the chat Context Window card draws. */
const PART_LABELS: Record<ContextUsagePart["id"], string> = {
  system: "System prompt",
  tools: "Tool definitions",
  toolResults: "Tool outputs",
  conversation: "Conversation",
  summary: "Summarized conversation",
  memory: "Memory view",
};

/** What one attempt's session measured: the tokens it holds, its model's window, and the split it reported. */
export type StageRunContext = {
  contextUsed: number;
  contextWindow: number;
  contextParts: FactoryContextPart[];
};

/** Clip text to a cap without cutting a surrogate pair in half. */
function clip(value: string, limit: number): string {
  if (value.length <= limit) return value;
  let cut = limit;
  const code = value.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  return value.slice(0, cut);
}

/**
 * One attempt's context report from what its own session's runtime measured, or nothing when that session reported
 * none: an occupancy the runtime could not measure (`contextTokens: null`) or a model with no window reports nothing
 * rather than a substitute. The breakdown rides only as the runtime estimated it, each part with HUI's label and
 * bounded, and a part with no tokens is left out.
 */
export function stageRunContext(usage: RuntimeUsage | undefined): StageRunContext | undefined {
  if (usage === undefined || usage === null || typeof usage !== "object") return undefined;
  const used = usage.contextTokens;
  const window = usage.contextWindow;
  if (typeof used !== "number" || !Number.isFinite(used) || used < 0) return undefined;
  if (typeof window !== "number" || !Number.isFinite(window)) return undefined;
  const usedTokens = Math.trunc(used);
  const windowTokens = Math.trunc(window);
  if (windowTokens <= 0) return undefined;
  const parts: FactoryContextPart[] = [];
  for (const part of usage.breakdown ?? []) {
    if (parts.length >= FACTORY_CONTEXT_PART_LIMIT) break;
    if (typeof part.tokens !== "number" || !Number.isFinite(part.tokens) || part.tokens <= 0) continue;
    parts.push({
      id: part.id,
      label: clip(PART_LABELS[part.id], FACTORY_CONTEXT_LABEL_LIMIT),
      tokens: Math.trunc(part.tokens),
    });
  }
  return { contextUsed: usedTokens, contextWindow: windowTokens, contextParts: parts };
}

/** The live session facts the attempt join reads: what a registry-derived live session carries. */
export type AttemptSession = { id: string; cwd?: string; title?: string };

/** Whether a live session's directory is the lane's checkout: its `cwd`, its worktree, or a directory inside it. */
export function sessionBelongsToLane(
  session: Pick<AttemptSession, "cwd">,
  lane: Pick<FactoryLane, "cwd" | "worktree">,
): boolean {
  const cwd = session.cwd;
  if (typeof cwd !== "string" || cwd === "") return false;
  if (cwd === lane.cwd) return true;
  const worktree = lane.worktree?.path;
  if (worktree === undefined || worktree === "") return false;
  if (cwd === worktree) return true;
  const root = worktree.endsWith("/") ? worktree : `${worktree}/`;
  return cwd.startsWith(root);
}

/** Whether a live session's title names the skill a stage attempt runs. A session is titled by whatever opened it, so
 * the skill is looked for inside the title rather than compared to the whole of it. */
export function sessionTitleNamesSkill(title: string, skill: string): boolean {
  if (title === "" || skill === "") return false;
  return title.toLowerCase().includes(skill.toLowerCase());
}

/** One attempt still waiting for its live session, named by the stage skill it runs. */
export type AttemptJoin<T> = { skill: string; row: T };

/**
 * Hand a lane's live sessions to the attempts of it that are still waiting for one: a session joins the open attempt
 * whose stage skill its title names, else the newest open attempt; a session from another directory joins nothing,
 * and a session `taken` already names — a lane's leader, or one another attempt took — is skipped, so one session
 * never stands for two attempts.
 */
export function joinAttemptSessions<T, S extends AttemptSession>(
  lane: Pick<FactoryLane, "cwd" | "worktree">,
  open: readonly AttemptJoin<T>[],
  sessions: readonly S[],
  taken: ReadonlySet<string> = new Set(),
): Array<{ row: T; session: S }> {
  const remaining = [...open];
  const takenIds = new Set(taken);
  const joins: Array<{ row: T; session: S }> = [];
  for (const session of sessions) {
    if (remaining.length === 0) break;
    if (takenIds.has(session.id)) continue;
    if (!sessionBelongsToLane(session, lane)) continue;
    const title = session.title ?? "";
    const matched = title === "" ? undefined : remaining.find((each) => sessionTitleNamesSkill(title, each.skill));
    const pick = matched ?? remaining[0];
    if (pick === undefined) break;
    takenIds.add(session.id);
    remaining.splice(remaining.indexOf(pick), 1);
    joins.push({ row: pick.row, session });
  }
  return joins;
}
