/** Owns the one in-memory session list every screen shares. While anyone
 * listens it is recomputed on an interval and only changes are broadcast, as
 * revisioned update frames (`SessionListUpdate`) this module encodes. A screen
 * that joins after nobody listened waits for a fresh read, not the stale cache.
 * ponytail: timer-driven; hook registry/runtime events if 1 s lag matters. */
import type { AutonomousMode, GroupSupervisorMode } from "../api/sessions.ts";

type SessionListGroup<S> = {
  label: string; cwd?: string; workspaceMode?: "branch" | "worktree"; baseRef?: string; worker?: string;
  autonomousMode?: AutonomousMode; supervisorMode?: GroupSupervisorMode; sessions: S[];
};
type Layout = (Omit<SessionListGroup<never>, "sessions"> & { ids: string[] })[];
/** `groups` (order and membership) is present only when it changed; `upserts`
 * holds every session whose view changed. */
type SessionListUpdate<S> = { revision: number; groups?: Layout; upserts: S[] };
type Groups<S> = SessionListGroup<S>[];

function sessionListLayout<S extends { id: string }>(groups: readonly SessionListGroup<S>[]): Layout {
  return groups.map(({ sessions, ...meta }) => ({ ...meta, ids: sessions.map(({ id }) => id) }));
}

function diffSessionList<S extends { id: string }>(
  previous: readonly SessionListGroup<S>[],
  next: readonly SessionListGroup<S>[],
): Omit<SessionListUpdate<S>, "revision"> | undefined {
  const layout = sessionListLayout(next);
  const layoutChanged = JSON.stringify(layout) !== JSON.stringify(sessionListLayout(previous));
  const before = new Map(previous.flatMap((group) => group.sessions).map((session) => [session.id, JSON.stringify(session)]));
  const upserts = next.flatMap((group) => group.sessions).filter((session) => before.get(session.id) !== JSON.stringify(session));
  if (!layoutChanged && !upserts.length) return undefined;
  return { ...(layoutChanged ? { groups: layout } : {}), upserts };
}

export function createSessionListHub<S extends { id: string }>(
  load: () => Promise<Groups<S>>,
  intervalMs = 1_000,
  /** True when the list this hub holds no longer matches what `load` would
   * return, so a request may not be answered from memory. */
  stale: () => boolean = () => false,
) {
  // Clock-seeded so revisions keep rising across gateway restarts.
  let current = { revision: Date.now(), groups: [] as Groups<S> };
  let loaded = false;
  const listeners = new Set<(update: SessionListUpdate<S>) => void>();
  let queue: Promise<unknown> = Promise.resolve();
  let timer: ReturnType<typeof setInterval> | undefined;
  let ticking = false;
  let reading: Promise<unknown> = Promise.resolve();

  /** Serialized so revisions and diffs always advance in order. */
  function refresh(): Promise<{ revision: number; groups: Groups<S> }> {
    const run = queue.then(async () => {
      const next = await load();
      const update = diffSessionList(current.groups, next);
      if (update || !loaded) {
        loaded = true;
        current = { revision: current.revision + 1, groups: next };
        if (update) for (const listener of listeners) listener({ ...update, revision: current.revision });
      }
      return current;
    });
    queue = run.catch(() => {});
    return run;
  }

  function tick() {
    if (ticking) return;
    ticking = true;
    // A failed read keeps the last list; the next tick retries.
    void refresh().catch(() => {}).finally(() => { ticking = false; });
  }

  /** The list the running poller already holds, so a screen asking for it does
   * not wait for a second read of a large registry. Anything that changed the
   * list since it was built still forces a fresh one. */
  async function snapshot(): Promise<{ revision: number; groups: Groups<S> }> {
    if (!timer) return refresh();
    // A read already on its way answers this one too.
    await queue;
    return loaded && !stale() ? current : refresh();
  }

  return {
    refresh,
    snapshot,
    subscribe(listener: (update: SessionListUpdate<S>) => void, heldRevision?: number): () => void {
      let joined = false;
      const relay = (update: SessionListUpdate<S>) => { if (joined) listener(update); };
      listeners.add(relay);
      if (!timer) {
        reading = refresh().catch(() => {});
        timer = setInterval(tick, intervalMs);
        timer.unref();
      }
      void reading.then(() => {
        if (!listeners.has(relay)) return;
        joined = true;
        if (loaded && heldRevision !== current.revision) listener({
          revision: current.revision,
          groups: sessionListLayout(current.groups),
          upserts: current.groups.flatMap((group) => group.sessions),
        });
      });
      return () => {
        listeners.delete(relay);
        if (listeners.size || !timer) return;
        clearInterval(timer);
        timer = undefined;
      };
    },
  };
}
