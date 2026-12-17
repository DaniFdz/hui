/**
 * `WatcherController` owns the open session's HUI watchers (`watcher` tool): the cards their snapshot
 * describes, which one has a stop, restart or dismiss in flight, and the log tail of the one row the
 * operator opened. An opened log follows new output while it stays open and closes when its watcher is
 * gone; a response that belongs to a session the operator left is dropped. The chat view renders the cards
 * and their log from these fields.
 */
import type { ReactiveControllerHost } from "lit";
import { dismissWatcher as dismissWatcherRequest, parseWatchers, readWatcherLog, restartWatcher as restartWatcherRequest, stopWatcher as stopWatcherRequest, type Watcher } from "../api/watchers.ts";
import type { SessionView } from "../api/sessions.ts";
import type { NoteLevel } from "../lib/session/ui-state.ts";

/** One watcher's tail as the chat row shows it: its lines, its truncation and whether it is still loading. */
type WatcherLogView = { id: string; lines: readonly string[]; truncated: boolean; loading: boolean };

type WatcherDeps = {
  selected: () => SessionView | undefined;
  showNote: (message: string, level: NoteLevel) => void;
};

export class WatcherController {
  /** HUI-run background watchers for the open session, from its snapshot. */
  items: readonly Watcher[] = [];
  /** Id of the watcher whose stop, restart or dismiss request is in flight. */
  pendingId = "";
  /** The watcher log the operator opened; one at a time. */
  log: WatcherLogView | null = null;
  readonly #host: ReactiveControllerHost;
  readonly #deps: WatcherDeps;

  constructor(host: ReactiveControllerHost, deps: WatcherDeps) {
    this.#host = host;
    this.#deps = deps;
  }

  clearSession(): void {
    this.items = [];
    this.pendingId = "";
    this.log = null;
    this.#host.requestUpdate();
  }

  adoptSnapshot(watchers: unknown): void {
    this.items = parseWatchers(watchers);
    const logged = this.items.find(({ id }) => id === this.log?.id);
    if (this.log && !logged) this.log = null;
    // An opened row follows new output without a refresh button.
    else if (logged && !this.log?.loading && logged.lastLine !== (this.log?.lines.findLast((line) => line.trim()) ?? "").trim()) {
      this.viewLog(logged);
    }
    this.#host.requestUpdate();
  }

  stop = (watcher: Watcher) => {
    this.#act(watcher, stopWatcherRequest, "Could not stop that watcher.");
  };

  restart = (watcher: Watcher) => {
    this.#act(watcher, restartWatcherRequest, "Could not restart that watcher.");
  };

  dismiss = (watcher: Watcher) => {
    this.#act(watcher, dismissWatcherRequest, "Could not dismiss that watcher.");
  };

  viewLog(watcher: Watcher): void {
    const session = this.#deps.selected();
    if (!session) return;
    const previous = this.log?.id === watcher.id ? this.log : undefined;
    this.#setLog({ id: watcher.id, lines: previous?.lines ?? [], truncated: previous?.truncated ?? false, loading: true });
    void readWatcherLog(session.id, watcher.id)
      .then((log) => {
        if (this.#deps.selected()?.id !== session.id || this.log?.id !== watcher.id) return;
        this.#setLog({ id: log.id, lines: log.lines, truncated: log.truncated, loading: false });
      })
      .catch((error: unknown) => {
        if (this.log?.id !== watcher.id) return;
        this.#setLog(null);
        this.#deps.showNote(error instanceof Error ? error.message : "Could not read that watcher log.", "error");
      });
  }

  /** Opening a watcher's row fetches its log tail; closing it drops the tail. */
  toggleLog(watcher: Watcher, open: boolean): void {
    if (open) this.viewLog(watcher);
    else if (this.log?.id === watcher.id) this.#setLog(null);
  }

  /** One watcher mutation at a time; the card disables its buttons while a
   * request is in flight, and a response for another session is dropped. */
  #act(watcher: Watcher, request: (sessionId: string, watcherId: string) => Promise<Watcher[]>, failure: string): void {
    const session = this.#deps.selected();
    if (!session || this.pendingId) return;
    this.pendingId = watcher.id;
    this.#host.requestUpdate();
    void request(session.id, watcher.id)
      .then((watchers) => {
        if (this.#deps.selected()?.id !== session.id) return;
        this.items = watchers;
        if (this.log && !watchers.some(({ id }) => id === this.log!.id)) this.log = null;
      })
      .catch((error: unknown) => {
        this.#deps.showNote(error instanceof Error ? error.message : failure, "error");
      })
      .finally(() => {
        this.pendingId = "";
        this.#host.requestUpdate();
      });
  }

  #setLog(log: WatcherLogView | null): void {
    this.log = log;
    this.#host.requestUpdate();
  }
}
