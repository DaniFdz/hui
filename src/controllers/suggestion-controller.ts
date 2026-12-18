/**
 * `SuggestionController` owns the open session's task-suggestion rows (`suggest_task`): the list the transcript
 * draws oldest first, which row has a request in flight, whether Jira is connected (the filing action a row
 * offers) and the start, dismiss and file-in-Jira actions themselves. The chat view renders the rows from these
 * fields; the Jira form belongs to `jira-dialogs-controller.ts`, and a started session's selection to
 * `hui-app.ts`.
 */
import type { ReactiveControllerHost } from "lit";
import { loadJiraConnection } from "../api/jira.ts";
import type { SessionView } from "../api/sessions.ts";
import { dismissTaskSuggestion, startTaskSuggestion } from "../api/task-suggestions.ts";
import type { NoteLevel } from "../lib/session/ui-state.ts";
import { parseTaskSuggestions, type TaskSuggestion, type TaskSuggestionStartMode } from "../lib/task-suggestions.ts";

type SuggestionDeps = {
  selected: () => SessionView | undefined;
  selectSession: (session: SessionView) => void;
  refreshSessions: () => Promise<void>;
  paneRegistryChanged: () => void;
  showNote: (message: string, level: NoteLevel) => void;
  /** Opens the create-Jira-work-item form for this session on behalf of the row. */
  openJiraCreate: (session: SessionView, suggestion: TaskSuggestion) => void;
};

export class SuggestionController {
  /** Pending `suggest_task` rows for the open session, from its snapshot. */
  items: readonly TaskSuggestion[] = [];
  /** Id of the row whose start, dismiss or filing request is in flight. */
  pendingId = "";
  /** Whether Jira is connected, for the row's filing action; unknown until loaded. */
  jiraConfigured: boolean | undefined;
  readonly #host: ReactiveControllerHost;
  readonly #deps: SuggestionDeps;

  constructor(host: ReactiveControllerHost, deps: SuggestionDeps) {
    this.#host = host;
    this.#deps = deps;
  }

  clearSession(): void {
    this.items = [];
    this.pendingId = "";
    this.#host.requestUpdate();
  }

  adoptSnapshot(suggestions: unknown): void {
    this.items = parseTaskSuggestions(suggestions);
    if (this.items.length) this.#ensureJiraConnectionKnown();
    this.#host.requestUpdate();
  }

  start = (suggestion: TaskSuggestion, mode: TaskSuggestionStartMode = "session") => {
    const source = this.#deps.selected();
    if (!source || this.pendingId) return;
    this.#setPending(suggestion.id);
    void startTaskSuggestion(source.id, suggestion.id, mode)
      .then(async (session) => {
        this.#setItems(this.items.filter(({ id }) => id !== suggestion.id));
        await this.#deps.refreshSessions();
        this.#deps.paneRegistryChanged();
        // "This session" stays put; the transcript shows the new turn.
        if (session.id !== source.id) this.#deps.selectSession(session);
      })
      .catch((error: unknown) => {
        this.#deps.showNote(error instanceof Error ? error.message : "Could not start that suggestion.", "error");
      })
      .finally(() => this.#setPending(""));
  };

  dismiss = (suggestion: TaskSuggestion) => {
    const source = this.#deps.selected();
    if (!source || this.pendingId) return;
    this.#setPending(suggestion.id);
    void dismissTaskSuggestion(source.id, suggestion.id)
      .then((suggestions) => {
        if (this.#deps.selected()?.id !== source.id) return;
        this.#setItems(parseTaskSuggestions(suggestions));
      })
      .catch((error: unknown) => {
        this.#deps.showNote(error instanceof Error ? error.message : "Could not dismiss that suggestion.", "error");
      })
      .finally(() => this.#setPending(""));
  };

  fileInJira = (suggestion: TaskSuggestion) => {
    const session = this.#deps.selected();
    if (!session) return;
    this.#deps.openJiraCreate(session, suggestion);
  };

  /** The Jira form filed this row: it leaves the list now, and the server's snapshot confirms it. */
  resolved(suggestionId: string): void {
    this.#setItems(this.items.filter(({ id }) => id !== suggestionId));
    this.#deps.paneRegistryChanged();
  }

  /** Ensures Jira connection status has been checked at least once (used by Factory Follow-ups). */
  ensureJiraKnown(): void {
    this.#ensureJiraConnectionKnown();
  }

  /** The rows need to know whether Jira is connected; checked once per page
   * load, and again after the Integrations page changes it. */
  #ensureJiraConnectionKnown(): void {
    if (this.jiraConfigured !== undefined) return;
    this.jiraConfigured = false;
    this.#host.requestUpdate();
    void loadJiraConnection().then(
      (connection) => { this.jiraConfigured = connection.configured; this.#host.requestUpdate(); },
      () => { this.jiraConfigured = false; this.#host.requestUpdate(); },
    );
  }

  #setItems(suggestions: readonly TaskSuggestion[]): void {
    this.items = suggestions;
    this.#host.requestUpdate();
  }

  #setPending(id: string): void {
    this.pendingId = id;
    this.#host.requestUpdate();
  }
}
