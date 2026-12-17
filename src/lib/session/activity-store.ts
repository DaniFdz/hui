/**
 * Live state bridge for `<hui-activity-view>` (Work pane Activity view and Bot panel Activity view): keeps the active
 * session list, coordination board and per-conversation transcript/subagent/usage snapshots in memory without crossing
 * `src/lib/` -> `src/controllers/` boundaries. Publishes only while at least one Activity view is mounted.
 */
import type { CoordinationSnapshot } from "../../api/schema/coordination.ts";
import type { RuntimeUsage, SubagentTaskView } from "../../api/schema/session-events.ts";
import type { SessionGroup } from "../../api/schema/sessions.ts";
import type { TraceInputEntry } from "../agent-trace.ts";

export type ActivitySessionState = {
  transcript: readonly TraceInputEntry[];
  subagents: readonly SubagentTaskView[];
  usage?: RuntimeUsage;
  compactable: boolean;
  onCompact?: () => void;
};

export type ActivityGlobalState = {
  groups: readonly SessionGroup[];
  board?: CoordinationSnapshot;
  onOpenSession?: (sessionId: string) => void;
};

const EMPTY_GLOBAL: ActivityGlobalState = { groups: [] };

const MAX_RETAINED_SESSIONS = 8;

let globalState: ActivityGlobalState = EMPTY_GLOBAL;
const sessions = new Map<string, ActivitySessionState>();
const listeners = new Set<{ sessionId?: string; fn: () => void }>();

function notify(sessionId?: string): void {
  if (!listeners.size) return;
  for (const entry of [...listeners]) {
    if (!sessionId || !entry.sessionId || entry.sessionId === sessionId) entry.fn();
  }
}

export function activityGlobalState(): ActivityGlobalState {
  return globalState;
}

export function activitySessionState(sessionId: string): ActivitySessionState | undefined {
  return sessions.get(sessionId);
}

/** Updates the shared session list, coordination board and callbacks; publishes only when something changed. */
export function syncActivityGlobal(next: ActivityGlobalState): void {
  if (
    globalState.groups === next.groups
    && globalState.board === next.board
    && globalState.onOpenSession === next.onOpenSession
  ) return;
  globalState = next;
  notify();
}

/** Updates one conversation's live transcript, subagents and context usage snapshot. */
export function syncActivitySession(sessionId: string, next: ActivitySessionState): void {
  if (!sessionId) return;
  const prev = sessions.get(sessionId);
  if (
    prev
    && prev.transcript === next.transcript
    && prev.subagents === next.subagents
    && prev.usage === next.usage
    && prev.compactable === next.compactable
    && prev.onCompact === next.onCompact
  ) return;
  if (sessions.has(sessionId)) sessions.delete(sessionId);
  sessions.set(sessionId, next);
  while (sessions.size > MAX_RETAINED_SESSIONS) {
    const oldest = sessions.keys().next().value;
    if (oldest !== undefined) sessions.delete(oldest);
    else break;
  }
  notify(sessionId);
}

export function clearActivityStore(): void {
  globalState = EMPTY_GLOBAL;
  sessions.clear();
  notify();
}

export function subscribeActivity(listener: () => void, sessionId?: string): () => void {
  const entry = { ...(sessionId ? { sessionId } : {}), fn: listener };
  listeners.add(entry);
  return () => { listeners.delete(entry); };
}
