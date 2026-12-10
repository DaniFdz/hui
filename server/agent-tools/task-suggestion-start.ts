/**
 * Starting a `suggest_task` card as work: a session of its own, a new worktree, or the conversation it came from.
 * `createTaskSuggestionStart(deps)` takes the session lifecycle and live sessions it reaches; the card leaves its
 * conversation's list only once that first turn is accepted.
 */
import { taskSuggestionPrompt, type TaskSuggestionStartMode, type TaskSuggestionStore } from "./task-suggestions.ts";
import type { SessionView } from "../api/sessions.ts";
import type { createSessionLifecycle } from "../sessions/lifecycle.ts";
import type { liveSessions } from "../sessions/live-sessions.ts";
import { readRegistry, type SessionNotFoundError, type SessionRecord } from "../sessions/sessions.ts";
import type { createSessionViews } from "../sessions/views.ts";

export type TaskSuggestionStartDeps = {
  liveSessions: typeof liveSessions;
  lifecycle: Pick<ReturnType<typeof createSessionLifecycle>, "createSession" | "waitForSessionReady">;
  views: Pick<ReturnType<typeof createSessionViews>, "toView">;
  taskSuggestions: TaskSuggestionStore;
  defaultSessionTool: () => string;
  SESSION_TITLE_MAX: number;
  SessionNotFoundError: typeof SessionNotFoundError;
};

export function createTaskSuggestionStart(deps: TaskSuggestionStartDeps) {
  const { liveSessions, taskSuggestions } = deps;
  const { defaultSessionTool, SESSION_TITLE_MAX, SessionNotFoundError } = deps;
  const { createSession, waitForSessionReady } = deps.lifecycle;
  const { toView } = deps.views;

  /**
   * Starts a suggestion as its own session: same group and runtime as the
   * source, the suggestion's directory and title, and its problem plus proposed
   * fix (or a request to investigate) as the first turn. The card is removed only once that prompt has been accepted; a
   * failure releases it so the operator can retry, and keeps any created
   * session visible rather than deleting it behind their back.
   */
  async function startTaskSuggestion(
    source: SessionRecord,
    suggestionId: string,
    mode: TaskSuggestionStartMode = "session",
  ): Promise<SessionView> {
    const suggestion = taskSuggestions.claim(source.id, suggestionId);
    try {
      if (mode === "current") {
        // Same conversation: prompt when idle, otherwise steer the active run
        // like a composer message, falling back to a queued follow-up.
        if (!liveSessions.ensure(source)) throw new SessionNotFoundError(`unknown session: ${source.id}`);
        if (liveSessions.status(source.id) === "starting") await waitForSessionReady(source.id);
        const text = taskSuggestionPrompt(suggestion);
        if (liveSessions.status(source.id) === "idle") await liveSessions.prompt(source.id, text);
        else {
          try { await liveSessions.steer(source.id, text); }
          catch { await liveSessions.followUp(source.id, text); }
        }
        taskSuggestions.remove(source.id, suggestionId);
        const current = (await readRegistry()).find((session) => session.id === source.id) ?? source;
        return toView(current, liveSessions.status(source.id));
      }
      const record = await createSession({
        cwd: suggestion.cwd,
        title: suggestion.title.slice(0, SESSION_TITLE_MAX),
        group: source.group,
        tool: defaultSessionTool(),
        ...(suggestion.worker ? { worker: suggestion.worker } : {}),
        ...(mode === "worktree" ? { worktree: true } : {}),
      });
      await waitForSessionReady(record.id);
      await liveSessions.prompt(record.id, taskSuggestionPrompt(suggestion));
      taskSuggestions.remove(source.id, suggestionId);
      const current = (await readRegistry()).find((session) => session.id === record.id) ?? record;
      return toView(current, liveSessions.status(record.id));
    } catch (error) {
      taskSuggestions.release(suggestionId);
      throw error;
    }
  }

  return { startTaskSuggestion };
}
