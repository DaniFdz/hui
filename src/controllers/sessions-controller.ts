/**
 * `SessionsController` owns the session registry and the sidebar's reading state outside `hui-app.ts`: the gateway's
 * session list with its revision, loading and error, the one status stream that keeps every session's status and
 * unread mark current, the collapsed groups (`COLLAPSED_KEY`), the subagent trees toggled open and the open group
 * menu, and the shell notices it reports: an action's outcome and a session's archive with its Restore, both shown
 * through the page's toast seam (`components/ui-sdk/toast.ts`). It also owns the Sessions page
 * (state, filters, selection, bulk delete and transcript search) and the Settings → Worktrees inventory with its
 * removal queue and the poll that runs while facts are pending. It also publishes the registry the chat's
 * `session:<id>` chips resolve against (`lib/session/session-reference-store.ts`), so every list and status change
 * reaches them. The shell decides when the stream starts and follows each list into its layout and selection.
 */
import type { ReactiveControllerHost } from "lit";
import { applySessionListUpdate } from "../api/session-list.ts";
import type { SessionListUpdate } from "../api/schema/sessions.ts";
import { deleteSession, loadSessions, renameSession, searchSessionTranscripts, subscribeSessionStatuses, type SessionGroup, type SessionStatus, type SessionStatusUpdate, type SessionView } from "../api/sessions.ts";
import { loadWorktrees, removeWorktrees } from "../api/worktrees.ts";
import { GatewayHttpError, isGatewayUnavailable } from "../api/request.ts";
import { reconnectDelay } from "../lib/event-stream.ts";
import { forgetConversation, reconcileSavedConversations, savedConversationGroups } from "../lib/session/offline-store.ts";
import { closeModal } from "../lib/modal-dialog.ts";
import { navigationPath } from "../lib/navigation.ts";
import { nativeShell, type NativeShell } from "../lib/native-shell.ts";
import { mergeSessionStatuses } from "../lib/session/ui-state.ts";
import { readSessionsPageOptions, writeSessionsPageOptions } from "../lib/session/sessions-page-options.ts";
import { publishSessionReferences } from "../lib/session/session-reference-store.ts";
import { sessionTreeIds } from "../lib/session/tree.ts";
import { worktreesOnlyUsedBy, type WorktreeInventory, type WorktreeRemovalResult, type WorktreeRisk } from "../lib/worktrees.ts";
import type { ToastLevel, ToastOptions, ToastPort } from "../components/ui-sdk/toast.ts";
import type { SessionsPageFilters, SessionsPageProps, SessionsPageState, TranscriptSearchState } from "../views/sessions.ts";
import type { WorktreeFilter, WorktreesPageProps } from "../views/worktrees.ts";

const COLLAPSED_KEY = "hui.collapsed-groups";
/** The archive notice's dismiss button says what it dismisses: the notice is the only undo the operator gets. */
const DISMISS_ARCHIVE = "Dismiss archive notification";
/** An archived session's undo waits this long untouched, and the whole time again once a pointer or focus leaves it. */
const ARCHIVE_TOAST_MS = 15_000;

/** Collapsed groups are a reading preference, so they stay in the browser. */
function readCollapsed(): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]") as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

type SessionsHost = ReactiveControllerHost & Pick<HTMLElement, "querySelector">;

type SessionsDeps = {
  presented: (id: string) => boolean;
  listReceived: (ids: ReadonlySet<string>) => void;
  listSettled: () => void;
  statusesApplied: () => void;
  statusApplied: (update: SessionStatusUpdate) => void;
  reportError: (error: unknown, message: string) => void;
  refreshSessions: () => Promise<void>;
  sessionsDeleted: (ids: ReadonlySet<string>) => void;
  worktreesShown: () => boolean;
  /** The page's one notice: this controller draws none of its own. */
  toast: ToastPort;
};

export class SessionsController {
  /** The registry as the shell reads it; every assignment publishes it, so no list or status path can miss the chat's
   * session chips. */
  #groups: readonly SessionGroup[] = [];

  get groups(): readonly SessionGroup[] {
    return this.#groups;
  }

  set groups(groups: readonly SessionGroup[]) {
    this.#groups = groups;
    publishSessionReferences(groups);
  }

  loading = true;
  error = "";
  /** The gateway this page came from is not answering: the sidebar's footer says Offline and keeps a way to another
   * one. A successful list read, a live status stream or its first snapshot clears it. */
  unreachable = false;
  /** Revision of the gateway session list in `groups`; older lists lose. */
  revision = 0;
  statuses = new Map<string, SessionStatus>();
  unread = new Map<string, boolean>();
  collapsed: ReadonlySet<string> = readCollapsed();
  toggledSessionTrees: ReadonlySet<string> = new Set();
  groupMenuFor = "";
  /** The Sessions page's reading state is browser-local: it is read once here and written on every change. */
  #pageOptions = readSessionsPageOptions();
  pageState: SessionsPageState = this.#pageOptions.state;
  pageFilters: SessionsPageFilters = {
    status: this.#pageOptions.status,
    groupBy: this.#pageOptions.groupBy,
    groups: this.#pageOptions.groups,
    sort: this.#pageOptions.sort,
  };
  pageSelected: ReadonlySet<string> = new Set();
  deleteConfirm = false;
  deleting = false;
  transcriptSearch: TranscriptSearchState = { query: "", searching: false, searched: "" };
  #transcriptSearchRun: AbortController | undefined;
  worktreeInventory: WorktreeInventory | undefined;
  worktreesLoading = false;
  worktreesError = "";
  worktreeQuery = "";
  worktreeFilter: WorktreeFilter = "all";
  worktreeConfirm = "";
  /** Paths sent for removal whose request has not answered yet. */
  worktreeRemovals: ReadonlySet<string> = new Set();
  /** Sizes of everything sent for removal since the queue was last empty,
   * so the total progress still counts rows that are already gone. */
  worktreeRemovalSizes: ReadonlyMap<string, number> = new Map();
  worktreeResults: readonly WorktreeRemovalResult[] = [];
  readonly #host: SessionsHost;
  readonly #deps: SessionsDeps;
  #hasStatusSnapshot = false;
  #streamWanted = false;
  /** One lightweight connection keeps background session lifecycle visible. */
  #statusStreamStop: (() => void) | undefined;
  /** The phone shell's notification slot per session, handed out in the order sessions announce themselves: a session
   * that settles twice replaces its own notification, and two sessions can never land in one slot. */
  #notificationSlots = new Map<string, number>();
  /** The archived session whose notice is on screen, with the id that notice was shown under: a restore only acts on
   * this one and only updates or dismisses this id, so a newer notice is never mistaken for it. */
  #archived: { sessionId: string; title: string; toastId: number } | undefined;
  /** The action notice on screen, with the id it was shown under: clearing it closes that one only, never an archive or
   * a chat note that took the corner instead. */
  #actionToast = 0;
  #worktreePoll: ReturnType<typeof setTimeout> | undefined;
  #worktreeRemovalQueue: Promise<unknown> = Promise.resolve();
  #listRetryTimer: ReturnType<typeof setTimeout> | undefined;
  #listRetryAttempt = 0;

  constructor(host: SessionsHost, deps: SessionsDeps) {
    this.#host = host;
    this.#deps = deps;
  }

  start(): void {
    this.#streamWanted = true;
    if (this.revision) this.#openStatusStream();
  }

  #openStatusStream(): void {
    if (this.#statusStreamStop) return;
    let stop: (() => void) | undefined;
    stop = subscribeSessionStatuses({
      onSnapshot: this.#applyStatusSnapshot,
      onStatus: this.#applyStatusUpdate,
      onSessions: this.#applyListChange,
      onStop: () => {
        if (this.#statusStreamStop === stop) this.#statusStreamStop = undefined;
      },
      onConnection: (state: "live" | "lost") => this.#setUnreachable(state === "lost"),
      heldRevision: () => this.revision,
    });
    this.#statusStreamStop = stop;
  }

  stop(): void {
    this.#streamWanted = false;
    this.#listRetryAttempt = 0;
    clearTimeout(this.#listRetryTimer);
    this.#listRetryTimer = undefined;
    clearTimeout(this.#worktreePoll);
    this.#statusStreamStop?.();
    this.#statusStreamStop = undefined;
  }

  listed(id: string): SessionView | undefined {
    return this.groups.flatMap((group) => group.sessions).find((session) => session.id === id);
  }

  async refresh(background = false): Promise<void> {
    clearTimeout(this.#listRetryTimer);
    this.#listRetryTimer = undefined;
    // A refresh that already has a list on screen keeps it: swapping the sidebar's rows for placeholders collapses
    // its scroll and loses the reader's place. Only a read with nothing behind it waits with placeholders.
    const firstRead = !background && !this.revision;
    if (firstRead) {
      this.loading = true;
      this.#host.requestUpdate();
    }
    const pending = loadSessions();
    let settled = false;
    const saved = savedConversationGroups();
    const showSaved = (groups: SessionGroup[]) => {
      if (this.revision || this.groups.length || !groups.length) return;
      this.groups = groups;
      this.loading = false;
      this.#host.requestUpdate();
    };
    void saved.then((groups) => { if (!settled) showSaved(groups); });
    try {
      const { revision, groups } = await pending;
      settled = true;
      this.#listRetryAttempt = 0;
      // The status stream may have delivered newer changes while this loaded.
      this.receive(revision, this.#hasStatusSnapshot ? mergeSessionStatuses(groups, this.statuses) : groups);
      this.error = "";
      this.#setUnreachable(false);
    } catch (error) {
      settled = true;
      if (isGatewayUnavailable(error)) {
        this.#setUnreachable(true);
        const groups = await saved;
        if (!this.revision) this.groups = [];
        showSaved(groups);
      } else {
        // Any HTTP answer — a refusal included — is the gateway being reachable, so the footer stops offering a switch.
        if (error instanceof GatewayHttpError) this.#setUnreachable(false);
        if (!this.revision) this.groups = [];
      }
      const message = error instanceof Error ? error.message : "Could not read sessions.";
      if (this.groups.length === 0) {
        this.error = message;
      } else if (this.revision) {
        this.#deps.reportError(error, message);
      }
      // A gateway that never answered may answer shortly; a refusal will not. Keep asking while the shell wants its
      // list, so a transient stall no longer needs a page reload.
      if (this.#streamWanted && isGatewayUnavailable(error)) {
        this.#listRetryAttempt += 1;
        this.#listRetryTimer = setTimeout(() => {
          this.#listRetryTimer = undefined;
          if (this.#streamWanted) void this.refresh(this.revision > 0);
        }, reconnectDelay(this.#listRetryAttempt + 1));
      } else {
        this.#listRetryAttempt = 0;
      }
    } finally {
      if (firstRead) this.loading = false;
      this.#host.requestUpdate();
      this.#deps.listSettled();
      if (this.#streamWanted) this.#openStatusStream();
    }
  }

  /** Full lists and stream changes both land here, in revision order. */
  receive(revision: number, groups: readonly SessionGroup[]): void {
    if (revision < this.revision) return;
    this.revision = revision;
    this.groups = groups;
    void reconcileSavedConversations(groups);
    this.#host.requestUpdate();
    this.#deps.listReceived(new Set(groups.flatMap((group) => group.sessions.map(({ id }) => id))));
  }

  showStatus(id: string, status: SessionStatus, interrupted: SessionView["interrupted"]): void {
    this.groups = this.groups.map((group) => ({
      ...group,
      sessions: group.sessions.map((session) =>
        session.id === id ? { ...session, status, interrupted } : session,
      ),
    }));
    this.#host.requestUpdate();
  }

  toggleSessionTree = (id: string) => {
    const next = new Set(this.toggledSessionTrees);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.toggledSessionTrees = next;
    this.#host.requestUpdate();
  };

  toggleGroup = (label: string) => {
    const next = new Set(this.collapsed);
    if (next.has(label)) {
      next.delete(label);
    } else {
      next.add(label);
    }
    this.collapsed = next;
    this.#host.requestUpdate();
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
  };

  expandGroup(label: string): void {
    const collapsed = new Set(this.collapsed);
    collapsed.delete(label);
    this.collapsed = collapsed;
    this.#host.requestUpdate();
    try { localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed])); } catch { /* Keep the group visible when storage is unavailable. */ }
  }

  toggleGroupMenu(group: string): void {
    this.groupMenuFor = this.groupMenuFor === group ? "" : group;
    this.#host.requestUpdate();
  }

  closeGroupMenu(): void {
    this.groupMenuFor = "";
    this.#host.requestUpdate();
  }

  /** Shows an action's outcome through the page's toast seam, and answers the id it showed; an empty message clears
   * the notice it showed, and only that one, and answers 0 because it drew nothing. A success clears itself after 6 s,
   * while a failure and a progress ("…") stay until replaced or dismissed. */
  notify(message: string, failed = false): number {
    if (!message) {
      // An id of 0 names no notice, so a caller with nothing to clear leaves whatever holds the corner alone.
      this.#deps.toast.dismiss(this.#actionToast);
      this.#actionToast = 0;
      return 0;
    }
    this.#actionToast = this.#deps.toast.show({ kind: "action", level: failed ? "error" : message.endsWith("…") ? "info" : "success", message });
    return this.#actionToast;
  }

  showArchived(session: SessionView): void {
    this.#showArchived(session.id, session.title, {
      level: "info",
      message: `Archived “${session.title}”.`,
      action: { label: "Restore", onSelect: this.restoreArchivedSession },
      timeoutMs: ARCHIVE_TOAST_MS,
    });
  }

  /** Closes this session's archive notice, if it still has one, before the caller reports the restore itself: whatever
   * waited behind the archive then follows the report instead of persisting it. */
  dismissArchivedSession(sessionId: string): void {
    if (this.#archived?.sessionId === sessionId) this.#dismissArchived({ keepPending: true });
  }

  restoreArchivedSession = async () => {
    const archived = this.#archived;
    if (!archived) return;
    const { sessionId, title, toastId } = archived;
    // The notice stays in place while the request runs: the same archive, its undo disabled and no countdown to lose it
    // to. The archived wording returns, so a retry after a refusal never leaves the failure's text in the notice.
    this.#deps.toast.update(toastId, {
      level: "info",
      message: `Archived “${title}”.`,
      action: { label: "Restoring…", disabled: true, onSelect: this.restoreArchivedSession },
      timeoutMs: undefined,
    });
    try {
      await renameSession(sessionId, { archived: false });
      // Only this session's own archive closes. Another archive that took the slot meanwhile keeps its undo, and the
      // report below waits behind it rather than pushing it out.
      if (this.#archived?.toastId === toastId) this.#dismissArchived({ keepPending: true });
      this.notify("Session restored.");
      await this.#deps.refreshSessions();
    } catch (error) {
      // The failure belongs to the notice that asked for the restore: a notice that is gone (dismissed, or replaced by
      // another archive) is not brought back by a late answer.
      this.#deps.toast.update(toastId, {
        level: "error",
        message: error instanceof Error ? error.message : "Could not restore that session.",
        timeoutMs: undefined,
        action: { label: "Restore", onSelect: this.restoreArchivedSession },
      });
    }
  };

  /** Shows one state of an archived session's notice and remembers it; the notice and the session it is about are one. */
  #showArchived(sessionId: string, title: string, notice: { level: ToastLevel; message: string; action: NonNullable<ToastOptions["action"]>; timeoutMs?: number }): void {
    const toastId = this.#deps.toast.show({
      ...notice,
      kind: "archive",
      dismissLabel: DISMISS_ARCHIVE,
      // Dismissed, timed out or replaced by another archive: this controller keeps no record of a notice that is gone.
      onClose: (closed) => {
        if (this.#archived?.toastId === closed) this.#archived = undefined;
      },
    });
    this.#archived = { sessionId, title, toastId };
  }

  /** Closes the archive notice this controller showed, and lets anything that waited behind it show. */
  #dismissArchived(options: { keepPending?: boolean } = {}): void {
    const archived = this.#archived;
    if (!archived) return;
    this.#archived = undefined;
    this.#deps.toast.dismiss(archived.toastId, options);
  }

  #set(next: Partial<Pick<SessionsController, "pageState" | "pageFilters" | "pageSelected" | "deleteConfirm" | "deleting"
    | "worktreeInventory" | "worktreesLoading" | "worktreesError" | "worktreeQuery" | "worktreeFilter" | "worktreeConfirm"
    | "worktreeRemovals" | "worktreeRemovalSizes" | "worktreeResults">>): void {
    Object.assign(this, next);
    this.#host.requestUpdate();
  }

  /** The Sessions page's reading state changes: keep it for the next visit. */
  #setPage(next: Partial<Pick<SessionsController, "pageState" | "pageFilters">>): void {
    this.#set(next);
    writeSessionsPageOptions({
      state: this.pageState,
      status: this.pageFilters.status,
      groupBy: this.pageFilters.groupBy,
      groups: this.pageFilters.groups,
      sort: this.pageFilters.sort,
    });
  }

  #searchTranscripts = () => {
    this.#transcriptSearchRun?.abort();
    const run = new AbortController();
    this.#transcriptSearchRun = run;
    const query = this.transcriptSearch.query.trim();
    const settle = (outcome: Pick<TranscriptSearchState, "result" | "error">) => {
      if (this.#transcriptSearchRun !== run) return;
      this.transcriptSearch = { query: this.transcriptSearch.query, searching: false, searched: query, ...outcome };
      this.#host.requestUpdate();
    };
    this.transcriptSearch = { ...this.transcriptSearch, searching: true };
    this.#host.requestUpdate();
    void searchSessionTranscripts(query, run.signal).then(
      (result) => settle({ result }),
      (error: unknown) => settle({ error: error instanceof Error ? error.message : "Could not search the transcripts." }),
    );
  };

  sessionsPageProps(): Pick<SessionsPageProps, "state" | "filters" | "onState" | "onFilters" | "selected" | "onSelect"
    | "confirmingDelete" | "deleting" | "onDeleteSelected" | "onCancelDelete" | "onConfirmDelete"
    | "transcriptSearch" | "onTranscriptQuery" | "onTranscriptSearch"> {
    return {
      transcriptSearch: this.transcriptSearch,
      onTranscriptQuery: (query) => {
        this.transcriptSearch = { ...this.transcriptSearch, query };
        this.#host.requestUpdate();
      },
      onTranscriptSearch: this.#searchTranscripts,
      state: this.pageState,
      filters: this.pageFilters,
      onState: (pageState) => this.#setPage({ pageState }),
      onFilters: (pageFilters) => this.#setPage({ pageFilters }),
      selected: this.pageSelected,
      onSelect: this.selectSessions,
      confirmingDelete: this.deleteConfirm,
      deleting: this.deleting,
      onDeleteSelected: () => this.#set({ deleteConfirm: true }),
      onCancelDelete: this.closeDeleteDialog,
      onConfirmDelete: (ids, withWorktrees) => void this.deleteSelected(ids, withWorktrees),
    };
  }

  worktreesProps(): Omit<WorktreesPageProps, "onOpenSession" | "onCopyPath"> {
    return {
      inventory: this.worktreeInventory,
      loading: this.worktreesLoading,
      error: this.worktreesError,
      query: this.worktreeQuery,
      filter: this.worktreeFilter,
      confirm: this.worktreeConfirm,
      removing: this.worktreeRemovals,
      removalSizes: this.worktreeRemovalSizes,
      results: this.worktreeResults,
      onQuery: (worktreeQuery) => this.#set({ worktreeQuery }),
      onFilter: (worktreeFilter) => this.#set({ worktreeFilter }),
      onRefresh: this.loadWorktreeInventory,
      onRequestRemove: (path) => this.#set({ worktreeConfirm: path, worktreeResults: [] }),
      onRequestCleanup: () => this.#set({ worktreeConfirm: "merged", worktreeResults: [] }),
      onCancel: () => { this.#closeWorktreeDialog(); this.#set({ worktreeConfirm: "" }); },
      onDismissResults: () => this.#set({ worktreeResults: [] }),
      onConfirmRemove: (path, acknowledged) => this.#removeWorktreePaths([path], "single", acknowledged),
      onConfirmCleanup: (paths) => this.#removeWorktreePaths(paths, "merged"),
    };
  }

  openWorktrees(): void {
    this.#set({ worktreeConfirm: "", worktreeResults: [] });
    this.loadWorktreeInventory();
  }

  /** Slow facts (size, local changes, GitHub) arrive in the background; poll
   * briefly while the server reports them pending and the page is open. */
  loadWorktreeInventory = () => {
    clearTimeout(this.#worktreePoll);
    this.#worktreePoll = undefined;
    if (this.worktreesLoading) return;
    this.#set({ worktreesLoading: true, worktreesError: "" });
    void loadWorktrees()
      .then((worktreeInventory) => this.#set({ worktreeInventory }))
      .catch((error: unknown) => this.#set({ worktreesError: error instanceof Error ? error.message : "Could not read worktrees." }))
      .finally(() => {
        this.#set({ worktreesLoading: false });
        if ((this.worktreeInventory?.pending || this.worktreeRemovals.size > 0) && this.#deps.worktreesShown()) {
          this.#worktreePoll = setTimeout(this.loadWorktreeInventory, 1500);
        }
      });
  };

  /** Git deletes a large worktree file by file, which can take minutes, so the
   * confirmation closes at once and the rows show progress while polling. */
  #removeWorktreePaths(paths: readonly string[], mode: "single" | "merged", acknowledged: readonly WorktreeRisk[] = []): void {
    if (paths.length === 0) return;
    this.#closeWorktreeDialog();
    this.#set({ worktreeConfirm: "" });
    void this.#requestWorktreeRemoval(paths, mode, acknowledged).then((results) => {
      this.#set({ worktreeResults: [...this.worktreeResults, ...results] });
    });
    this.loadWorktreeInventory();
  }

  /** Sends one removal request at a time: each can stay open for minutes and
   * browsers allow only a few connections per host. Never rejects. */
  #requestWorktreeRemoval(paths: readonly string[], mode: "single" | "merged", acknowledged: readonly WorktreeRisk[] = []) {
    const sizes = new Map(this.worktreeRemovals.size ? this.worktreeRemovalSizes : []);
    for (const path of paths) sizes.set(path, this.worktreeInventory?.worktrees.find((row) => row.path === path)?.bytes ?? 0);
    this.#set({ worktreeRemovalSizes: sizes, worktreeRemovals: new Set([...this.worktreeRemovals, ...paths]) });
    const next = this.#worktreeRemovalQueue
      .then(() => removeWorktrees(paths, mode, acknowledged))
      .then(({ results, inventory }) => {
        this.#set({ worktreeInventory: inventory });
        return results;
      }, (error: unknown) => paths.map((path): WorktreeRemovalResult => ({
        path,
        label: this.worktreeInventory?.worktrees.find((row) => row.path === path)?.branch || path.split("/").pop() || path,
        removed: false,
        branchDeleted: false,
        error: error instanceof Error ? error.message : "Could not remove it.",
      })))
      .finally(() => {
        this.#set({ worktreeRemovals: new Set([...this.worktreeRemovals].filter((path) => !paths.includes(path))) });
      });
    this.#worktreeRemovalQueue = next;
    return next;
  }

  #closeWorktreeDialog(): void {
    const dialog = this.#host.querySelector(".worktree-remove-dialog");
    if (dialog instanceof HTMLDialogElement) closeModal(dialog);
  }

  selectSessions = (ids: readonly string[], checked: boolean) => {
    const next = new Set(this.pageSelected);
    for (const id of ids) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    this.#set({ pageSelected: next });
  };

  closeDeleteDialog = () => {
    if (this.deleting) return;
    closeModal(this.#host.querySelector(".sessions-delete-dialog") as HTMLDialogElement | undefined);
    this.#set({ deleteConfirm: false });
  };

  /** Deletes each selected tree, then removes worktrees only those sessions used.
   * Worktree removal never forces: local changes or a non-HUI worktree keep it.
   * It can take minutes, so it runs after the dialog closes. */
  deleteSelected = async (ids: readonly string[], withWorktrees: boolean) => {
    if (this.deleting || ids.length === 0) return;
    this.#set({ deleting: true });
    const all = this.groups.flatMap((group) => group.sessions);
    const deleted = new Set<string>();
    const failures: string[] = [];
    let worktrees: string[] | undefined;
    try {
      // Read links before deleting: the inventory forgets a deleted session.
      if (withWorktrees) this.#set({ worktreeInventory: await loadWorktrees() });
      const rows = withWorktrees ? this.worktreeInventory?.worktrees : undefined;
      for (const id of ids) {
        if (deleted.has(id)) continue; // Already gone with its parent.
        try {
          await deleteSession(id);
          for (const member of sessionTreeIds(all, id)) { deleted.add(member); void forgetConversation(member); }
        } catch (error) {
          failures.push(error instanceof Error ? error.message : `Could not delete ${id}.`);
        }
      }
      this.#deps.sessionsDeleted(deleted);
      if (rows) worktrees = worktreesOnlyUsedBy(rows, deleted);
    } catch (error) {
      failures.push(error instanceof Error ? error.message : "Could not read worktrees.");
    }
    const count = ids.filter((id) => deleted.has(id)).length;
    const notice = `Deleted ${count} session${count === 1 ? "" : "s"}.${failures.length ? ` Failed: ${failures.join("; ")}` : ""}`;
    // A message ending in "…" stays until replaced.
    const shown = worktrees?.length ? `${notice} Removing ${worktrees.length} worktree${worktrees.length === 1 ? "" : "s"}…` : notice;
    const progress = this.notify(shown, failures.length > 0);
    this.#set({ pageSelected: new Set([...this.pageSelected].filter((id) => !deleted.has(id))), deleting: false });
    this.closeDeleteDialog();
    void this.#deps.refreshSessions();
    if (!worktrees) return;

    const results = await Promise.all(worktrees.map((path) => this.#requestWorktreeRemoval([path], "single").then(([result]) => result)));
    // The report replaces the progress notice where it was shown or where it still waits behind an archive; once that
    // notice is gone (dismissed, or replaced by an action's own outcome) the report has nowhere to go.
    if (!this.#deps.toast.has(progress)) return;
    const removed = results.filter((result) => result?.removed).length;
    const kept = results.filter((result) => !result?.removed).map((result) => result?.label ?? "");
    this.notify(`${notice} Removed ${removed} worktree${removed === 1 ? "" : "s"}.${kept.length
      ? ` Kept ${kept.join(", ")} (local changes or not created by HUI); review ${kept.length === 1 ? "it" : "them"} in Settings → Worktrees.`
      : ""}`, failures.length > 0);
  };

  #applyStatusSnapshot = (updates: readonly SessionStatusUpdate[]) => {
    // The status stream has just (re)connected, so the gateway is reachable
    // again: a list that failed to load earlier is worth asking for once more.
    this.#setUnreachable(false);
    if (this.error && !this.loading) void this.refresh();
    this.statuses = new Map(updates.map(({ id, status }) => [id, status]));
    const unread = new Map(updates.flatMap((update) =>
      update.unread === undefined ? [] : [[update.id, update.unread] as const]));
    this.unread = new Map(updates.map((update) => [update.id, update.unread === true]));
    this.#hasStatusSnapshot = true;
    const merged = mergeSessionStatuses(this.groups, this.statuses);
    this.groups = merged.map((group) => ({
      ...group,
      sessions: group.sessions.map((session) => {
        const isUnread = unread.has(session.id) ? unread.get(session.id) === true : session.unread === true;
        return { ...session, unread: isUnread || undefined };
      }),
    }));
    this.#host.requestUpdate();
    this.#deps.statusesApplied();
  };

  #applyStatusUpdate = (update: SessionStatusUpdate) => {
    const { id, status, unread, creating, creationError, title } = update;
    const presented = this.#deps.presented(id);
    // Only a phone shell has anything to say about a settled turn, so a browser pays for neither lookup an announcement
    // needs. The row is read once here and handed to the announcement rather than looked up a second time.
    const shell = nativeShell();
    const session = shell ? this.listed(id) : undefined;
    const previous = shell ? this.statuses.get(id) ?? session?.status : undefined;
    this.statuses.set(id, status);
    if (unread !== undefined) this.unread.set(id, unread);
    // A settled worktree session now has its real title and directory, or its error.
    const created = Boolean(this.listed(id)?.creating) && !creating;
    this.groups = this.groups.map((group) => ({
      ...group,
      sessions: group.sessions.map((session) => session.id === id
        ? {
            ...session,
            status,
            unread: presented
              ? undefined
              : unread === undefined ? session.unread : unread || undefined,
            creating,
            creationError,
            ...(title ? { title } : {}),
          }
        : session),
    }));
    this.#host.requestUpdate();
    if (created) void this.refresh(true);
    if (shell) this.#announceActivity(shell, update, previous, session);
    this.#deps.statusApplied(update);
  };

  /** A phone in the background cannot show a turn that settled or a question that waits: the shell says it. The seam
   * is silent while the shell is in the foreground, and a browser never gets here, so nothing changes the web. */
  #announceActivity(shell: NativeShell, update: SessionStatusUpdate, previous: SessionStatus | undefined, session: SessionView | undefined): void {
    if (previous === undefined || previous === update.status) return;
    const waiting = update.status === "waiting";
    const finished = update.status === "idle" && (previous === "running" || previous === "waiting");
    if (!waiting && !finished) return;
    // A subagent's own turn is its parent's news, not a notification of its own.
    if (session?.parentId) return;
    const path = session?.bot
      ? navigationPath({ kind: "bot", id: session.bot.id })
      : navigationPath({ kind: "session", id: update.id });
    void shell.notify({
      id: this.#notificationSlot(update.id),
      title: update.title ?? session?.title ?? "HUI",
      body: waiting ? "Waiting for your answer" : "Its turn finished",
      path,
    });
  }

  /** This session's notification slot, allocated the first time it announces itself so no two sessions can collide. */
  #notificationSlot(id: string): number {
    const existing = this.#notificationSlots.get(id);
    if (existing !== undefined) return existing;
    const slot = this.#notificationSlots.size + 1;
    this.#notificationSlots.set(id, slot);
    return slot;
  }

  #applyListChange = (update: SessionListUpdate) => {
    if (update.revision <= this.revision) return;
    // Status events can overtake a list built a moment earlier.
    this.receive(update.revision, mergeSessionStatuses(applySessionListUpdate(this.revision ? this.groups : [], update), this.statuses));
    this.loading = false;
    this.error = "";
    this.#deps.listSettled();
  };

  /** Assigns only when the answer changed: a stream that keeps failing must not redraw the shell for each attempt. */
  #setUnreachable(unreachable: boolean): void {
    if (this.unreachable === unreachable) return;
    this.unreachable = unreachable;
    this.#host.requestUpdate();
  }
}
