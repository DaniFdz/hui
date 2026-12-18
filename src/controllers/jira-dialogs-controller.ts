/**
 * `JiraDialogsController` owns HUI's two Jira dialogs and what their outcomes report: which session
 * "Create Jira work item" is open for (and, when a suggestion card asked, which suggestion it files),
 * which session "Link Jira work item" is open for, and the created or linked key that follows. The shell's
 * session menu and the task-suggestion card are the entry points; the forms themselves live in
 * `components/jira-create-dialog.ts` and `components/jira-link-dialog.ts`, and both are loaded on demand.
 */
import type { ReactiveControllerHost } from "lit";
import type { SessionView } from "../api/sessions.ts";
import type { TaskSuggestion } from "../lib/task-suggestions.ts";
import type { JiraCreatedDetail } from "../components/jira-create-dialog.ts";

type JiraDialogDeps = {
  notify: (message: string, failed?: boolean) => void;
  refreshSessions: () => Promise<void>;
  /** A suggestion card was filed: it leaves its list and the panes hear of it. */
  suggestionFiled: (suggestionId: string) => void;
};

export type JiraCreateSubject = { session: SessionView; suggestion?: TaskSuggestion };

export class JiraDialogsController {
  /** The "Create Jira work item" dialog's subject, while it is open. */
  create: JiraCreateSubject | undefined;
  /** The session whose "Link Jira work item" dialog is open. */
  link: SessionView | undefined;
  readonly #host: ReactiveControllerHost;
  readonly #deps: JiraDialogDeps;

  constructor(host: ReactiveControllerHost, deps: JiraDialogDeps) {
    this.#host = host;
    this.#deps = deps;
  }

  openCreate(session: SessionView, suggestion?: TaskSuggestion): void {
    void import("../components/jira-create-dialog.ts").then(() => {
      this.create = { session, ...(suggestion ? { suggestion } : {}) };
      this.#host.requestUpdate();
    });
  }

  openLink(session: SessionView): void {
    void import("../components/jira-link-dialog.ts").then(() => {
      this.link = session;
      this.#host.requestUpdate();
    });
  }

  closeCreate = () => {
    this.create = undefined;
    this.#host.requestUpdate();
  };

  closeLink = () => {
    this.link = undefined;
    this.#host.requestUpdate();
  };

  created = (detail: JiraCreatedDetail) => {
    this.create = undefined;
    this.#host.requestUpdate();
    if (detail.suggestionId) this.#deps.suggestionFiled(detail.suggestionId);
    this.#deps.notify(detail.warning ?? `Created Jira work item ${detail.key}.`, Boolean(detail.warning));
    void this.#deps.refreshSessions();
  };

  linked = (detail: JiraCreatedDetail) => {
    this.link = undefined;
    this.#host.requestUpdate();
    this.#deps.notify(`Linked Jira work item ${detail.key}.`);
    void this.#deps.refreshSessions();
  };
}
