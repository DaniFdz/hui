import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";
import type { SessionGroup, SessionStatusUpdate, SessionView } from "../api/sessions.ts";
import { GatewayHttpError } from "../api/request.ts";
import { nativeShell } from "../lib/native-shell.ts";
import type { WorktreeInventory } from "../lib/worktrees.ts";
import { ToastSurface, type ToastNotice, type ToastOptions, type ToastPort } from "../components/ui-sdk/toast.ts";
import { SessionsController } from "./sessions-controller.ts";

type Handlers = {
  onSnapshot: (updates: readonly SessionStatusUpdate[]) => void;
  onStatus: (update: SessionStatusUpdate) => void;
  onSessions: (update: { revision: number; groups?: { label: string; ids: string[] }[]; upserts: SessionView[] }) => void;
  onStop?: () => void;
  onConnection?: (state: "live" | "lost") => void;
  heldRevision: () => number;
};
/** A call the page made on a plugin of the fake phone bridge. */
type Call = { plugin: string; method: string; options: unknown };
const fake = vi.hoisted(() => ({
  streams: [] as { handlers: Handlers; stopped: boolean }[],
  list: { revision: 0, groups: [] as SessionGroup[] },
  deleted: [] as string[],
  inventoryReads: 0,
  inventory: { worktrees: [] } as unknown as WorktreeInventory,
  removed: [] as string[][],
  /** Runs while a worktree removal is still in flight: what the notice slot holds until it answers. */
  duringRemoval: undefined as (() => void) | undefined,
  loadError: undefined as unknown,
  gate: undefined as Promise<void> | undefined,
  saved: async () => [] as SessionGroup[],
  loads: 0,
  renames: [] as { id: string; patch: unknown; answer: (outcome: SessionView | Error) => void }[],
}));
vi.mock("../api/sessions.ts", () => ({
  loadSessions: async () => {
    fake.loads += 1;
    await fake.gate;
    if (fake.loadError) throw fake.loadError;
    return fake.list;
  },
  deleteSession: async (id: string) => { fake.deleted.push(id); },
  renameSession: (id: string, patch: unknown) => new Promise<SessionView>((resolve, reject) => {
    fake.renames.push({ id, patch, answer: (outcome) => outcome instanceof Error ? reject(outcome) : resolve(outcome) });
  }),
  subscribeSessionStatuses: (handlers: Handlers) => {
    const stream = { handlers, stopped: false };
    fake.streams.push(stream);
    return () => { stream.stopped = true; };
  },
}));
vi.mock("../lib/session/offline-store.ts", () => ({
  savedConversationGroups: () => fake.saved(),
  reconcileSavedConversations: async () => {},
  forgetConversation: async () => {},
}));
vi.mock("../api/worktrees.ts", () => ({
  loadWorktrees: async () => { fake.inventoryReads += 1; return fake.inventory; },
  removeWorktrees: async (paths: string[]) => {
    fake.removed.push(paths);
    fake.duringRemoval?.();
    return { results: paths.map((path) => ({ path, label: path, removed: true, branchDeleted: true })), inventory: fake.inventory };
  },
}));

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
  fake.streams = [];
  fake.list = { revision: 0, groups: [] };
  fake.deleted = [];
  fake.inventoryReads = 0;
  fake.inventory = { worktrees: [] } as unknown as WorktreeInventory;
  fake.removed = [];
  fake.duringRemoval = undefined;
  fake.loadError = undefined;
  fake.gate = undefined;
  fake.saved = async () => [];
  fake.loads = 0;
  fake.renames = [];
});

const settle = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => { vi.useRealTimers(); });

/** One thing the page's toast seam was asked to do, in order: show a notice, rewrite one that is still there, or
 * dismiss one. */
type ToastCall =
  | { showed: true; id: number; options: ToastOptions }
  | { updated: true; id: number; options: Partial<ToastOptions> }
  | { showed: false; id?: number; keepPending?: boolean };

/**
 * The page's one toast, as a controller sees it: what it showed, rewrote and dismissed, with ids the seam would hand
 * out. It models the one visible slot and the notice waiting behind it — the archive with an undo keeps the corner and a
 * chat or action notice waits — so a controller that reads the waiting notice back is tested for what the seam does.
 */
function fakeToast(): {
  port: ToastPort;
  calls: ToastCall[];
  shown: () => ToastOptions[];
  dismissed: () => Extract<ToastCall, { showed: false }>[];
  updated: () => Extract<ToastCall, { updated: true }>[];
  lastShown: () => Extract<ToastCall, { showed: true }>;
} {
  const calls: ToastCall[] = [];
  let visible: ToastNotice | undefined;
  let waiting: ToastNotice | undefined;
  let next = 0;
  const shown = () => calls.flatMap((call) => "showed" in call && call.showed ? [call.options] : []);
  const dismissed = () => calls.flatMap((call) => "showed" in call && !call.showed ? [call] : []);
  const updated = () => calls.flatMap((call) => "updated" in call ? [call] : []);
  // A notice leaving the surface leaves once: its caller hears about it exactly once, as the seam does.
  const close = (notice: ToastNotice) => notice.onClose?.(notice.id);
  const present = (notice: ToastNotice, displacedIsQueued = false) => {
    const displaced = visible;
    visible = notice;
    if (displaced && displaced.id !== notice.id && !displacedIsQueued) close(displaced);
  };
  const queue = (notice: ToastNotice) => {
    const displaced = waiting;
    waiting = notice;
    if (displaced && displaced.id !== notice.id) close(displaced);
  };
  return {
    port: {
      show(options) {
        const id = ++next;
        calls.push({ showed: true, id, options });
        const notice = { ...options, id };
        if (!visible) present(notice);
        else if (notice.kind === "archive") {
          // The action notice an archive displaces waits for it instead of closing.
          const queuesItsPredecessor = visible.kind === "action";
          if (queuesItsPredecessor) queue(visible);
          present(notice, queuesItsPredecessor);
        } else if (visible.kind === "archive" && visible.action) queue(notice);
        else present(notice);
        return id;
      },
      update(id, options) {
        calls.push({ updated: true, id, options });
        if (visible?.id === id) { visible = { ...visible, ...options, id }; return true; }
        if (waiting?.id === id) { waiting = { ...waiting, ...options, id }; return true; }
        return false;
      },
      dismiss(id, options) {
        calls.push({ showed: false, ...(id === undefined ? {} : { id }), ...(options?.keepPending ? { keepPending: true } : {}) });
        if (id !== undefined && waiting?.id === id) {
          const closed = waiting;
          waiting = undefined;
          close(closed);
          return;
        }
        if (!visible) return;
        if (id !== undefined && visible.id !== id) return;
        const closed = visible;
        visible = undefined;
        close(closed);
        if (!options?.keepPending && waiting) {
          const promoted = waiting;
          waiting = undefined;
          present(promoted);
        }
      },
      has: (id) => visible?.id === id || waiting?.id === id,
      get notice() { return visible; },
    },
    calls,
    shown,
    dismissed,
    updated,
    lastShown: () => calls.filter((call): call is Extract<ToastCall, { showed: true }> => "showed" in call && call.showed).at(-1)!,
  };
}

const host = { addController: () => {}, removeController: () => {}, requestUpdate: () => {}, updateComplete: Promise.resolve(true), querySelector: () => null };
const session = (id: string, extra: Partial<SessionView> = {}) => ({ id, title: id, status: "idle", ...extra }) as SessionView;
const group = (...sessions: SessionView[]) => ({ label: "ungrouped", sessions }) as unknown as SessionGroup;

function controller(presented = "", worktreesShown = true) {
  const calls = { received: [] as string[][], settled: 0, statuses: [] as string[], deleted: [] as string[][], reported: [] as string[], refreshes: 0 };
  const toast = fakeToast();
  const sessions = new SessionsController(host, {
    presented: (id) => id === presented,
    listReceived: (ids) => calls.received.push([...ids]),
    listSettled: () => { calls.settled += 1; },
    statusesApplied: () => calls.statuses.push("snapshot"),
    statusApplied: ({ id }) => calls.statuses.push(id),
    reportError: (_error, message) => calls.reported.push(message),
    refreshSessions: async () => { calls.refreshes += 1; },
    sessionsDeleted: (ids) => calls.deleted.push([...ids]),
    worktreesShown: () => worktreesShown,
    toast: toast.port,
  });
  return { sessions, calls, toast };
}

test("one status stream keeps the registry current until it stops", async () => {
  const { sessions, calls } = controller("b");
  sessions.start();
  sessions.start();
  assert.equal(fake.streams.length, 0, "the stream waits for the first list, so it need not send the list again");
  fake.list = { revision: 1, groups: [group(session("a"), session("b"))] };
  await sessions.refresh();
  assert.equal(fake.streams.length, 1, "the shell holds one status stream however often it starts");
  assert.equal(fake.streams[0]!.handlers.heldRevision(), 1, "it tells the gateway which list it holds");
  assert.equal(sessions.loading, false);
  assert.deepEqual(calls.received, [["a", "b"]]);

  const { handlers } = fake.streams[0]!;
  handlers.onSnapshot([{ id: "a", status: "running", unread: true }]);
  assert.equal(sessions.listed("a")?.status, "running");
  assert.equal(sessions.listed("a")?.unread, true);
  handlers.onStatus({ id: "b", status: "running", unread: true });
  assert.equal(sessions.listed("b")?.status, "running");
  assert.equal(sessions.listed("b")?.unread, undefined, "a presented session is never unread");
  assert.deepEqual(calls.statuses, ["snapshot", "b"]);

  handlers.onSessions({ revision: 1, groups: [{ label: "ungrouped", ids: ["b"] }], upserts: [] });
  assert.ok(sessions.listed("a"), "an older or equal revision loses");
  handlers.onSessions({ revision: 2, groups: [{ label: "ungrouped", ids: ["b"] }], upserts: [] });
  assert.equal(sessions.listed("a"), undefined);
  assert.equal(sessions.revision, 2);

  sessions.stop();
  assert.equal(fake.streams[0]!.stopped, true);
  sessions.start();
  assert.equal(fake.streams.length, 2, "a stopped stream starts again");
  assert.equal(fake.streams[1]!.handlers.heldRevision(), 2);
});

test("a refresh keeps the list the sidebar already shows instead of collapsing it to placeholders", async () => {
  const { sessions } = controller();
  fake.list = { revision: 1, groups: [group(session("a"))] };
  const first = sessions.refresh();
  assert.equal(sessions.loading, true, "the first read has nothing to show yet");
  await first;
  assert.equal(sessions.loading, false);

  let release = () => {};
  fake.gate = new Promise<void>((resolve) => { release = resolve; });
  fake.list = { revision: 2, groups: [group(session("b"))] };
  const refreshing = sessions.refresh();
  assert.equal(sessions.loading, false, "rows stay while a refresh reads, so the sidebar keeps its scroll");
  assert.deepEqual(sessions.groups.flatMap((group) => group.sessions.map(({ id }) => id)), ["a"]);
  release();
  await refreshing;
  assert.deepEqual(sessions.groups.flatMap((group) => group.sessions.map(({ id }) => id)), ["b"]);
  assert.equal(sessions.loading, false);
});

test("collapsed groups are remembered in the browser", () => {
  const { sessions } = controller();
  sessions.toggleGroup("repo");
  assert.deepEqual(JSON.parse(localStorage.getItem("hui.collapsed-groups") ?? ""), ["repo"]);
  assert.deepEqual([...controller().sessions.collapsed], ["repo"]);
  sessions.expandGroup("repo");
  assert.deepEqual(JSON.parse(localStorage.getItem("hui.collapsed-groups") ?? ""), []);
});

test("an action's outcome becomes one notice whose kind, level and message say what happened", () => {
  const { sessions, toast } = controller();
  sessions.notify("Moved repo.");
  sessions.notify("Moving repo…");
  sessions.notify("Could not move it.", true);
  assert.deepEqual(toast.shown(), [
    { kind: "action", level: "success", message: "Moved repo." },
    { kind: "action", level: "info", message: "Moving repo…" },
    { kind: "action", level: "error", message: "Could not move it." },
  ], "a success, a progress and a failure are one kind of notice at their own levels");
  const shown = toast.lastShown();
  sessions.notify("");
  assert.deepEqual(toast.calls.at(-1), { showed: false, id: shown.id }, "an empty message dismisses exactly the notice it replaced");
});

test("an empty notify clears only its own action notice, never an archive or a chat note", () => {
  const { sessions, toast } = controller();
  sessions.notify("Moved repo.");
  const action = toast.lastShown().id;
  sessions.notify("");
  assert.deepEqual(toast.dismissed(), [{ showed: false, id: action }], "the id the seam answered for the notice it showed");
  sessions.notify("");
  assert.deepEqual(toast.dismissed().at(-1), { showed: false, id: 0 }, "with no notice of its own, it names no notice at all");
});

test("an empty notify while an archive holds the corner dismisses nothing", () => {
  const { sessions, toast } = controller();
  sessions.showArchived(session("a", { title: "Plan" }));
  const archive = toast.lastShown();
  sessions.notify("");
  assert.deepEqual(toast.dismissed(), [{ showed: false, id: 0 }], "an id no notice can have is all it passes");
  assert.equal(toast.port.notice?.id, archive.id, "the archive and its Restore stay on screen");
});

/** A page inside the phone shell: the bridge's plugins record what the web asks them, the shell's own activity signal
 * flips between the foreground and the background, and so does the page's visibility. */
function phoneShell(): {
  calls: Call[];
  schedules: () => number;
  appState: (data: unknown) => void;
  visibility: (state: "visible" | "hidden") => void;
} {
  const calls: Call[] = [];
  const appListeners: Array<(data: unknown) => void> = [];
  const plugin = (name: string) => ({
    addListener: (event: string, listener: (data: unknown) => void) => {
      if (name === "App" && event === "appStateChange") appListeners.push(listener);
      return Promise.resolve({ remove: async () => undefined });
    },
    schedule: (options: unknown) => {
      calls.push({ plugin: name, method: "schedule", options });
      return Promise.resolve();
    },
  });
  const page = Object.assign(new EventTarget(), {
    Capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => "android",
      Plugins: { App: plugin("App"), LocalNotifications: plugin("LocalNotifications") },
    },
    location: { pathname: "/", search: "" },
    history: { pushState: () => undefined },
  });
  const pageDocument = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", page);
  vi.stubGlobal("document", pageDocument);
  return {
    calls,
    schedules: () => calls.filter((call) => call.method === "schedule").length,
    appState: (data) => {
      for (const listener of [...appListeners]) listener(data);
    },
    visibility: (state) => {
      pageDocument.visibilityState = state;
      pageDocument.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

test("a backgrounded phone hears about a session that starts waiting or settles", async () => {
  const phone = phoneShell();
  const { sessions } = controller();
  sessions.start();
  fake.list = { revision: 1, groups: [group(session("a", { title: "Fix the drawer" }))] };
  await sessions.refresh();
  const { handlers } = fake.streams[0]!;
  handlers.onSnapshot([{ id: "a", status: "running" }]);

  handlers.onStatus({ id: "a", status: "waiting" });
  assert.equal(phone.schedules(), 0, "a visible page already shows the question");

  // The shell only follows the page's visibility once it exists, so prove it does before the page goes away.
  assert.equal(nativeShell()?.platform, "android");
  phone.visibility("hidden");
  handlers.onStatus({ id: "a", status: "waiting" });
  assert.equal(phone.schedules(), 0, "the status it already had is not news");
  handlers.onStatus({ id: "a", status: "running" });
  handlers.onStatus({ id: "a", status: "waiting" });
  assert.equal(phone.schedules(), 1, "a question waiting while the page is away posts exactly one notification");
  const posted = phone.calls[0]!.options as { notifications: Array<{ id: number; title: string; body: string; extra: { path: string } }> };
  const slot = posted.notifications[0]!.id;
  assert.deepEqual(posted.notifications, [{ id: slot, title: "Fix the drawer", body: "Waiting for your answer", extra: { path: "/sessions/a" }, isExactNotification: false }]);
  assert.ok(Number.isInteger(slot) && slot > 0, "the shell wants a 32-bit id");

  handlers.onStatus({ id: "a", status: "idle" });
  assert.equal(phone.schedules(), 2);
  assert.deepEqual((phone.calls[1]!.options as { notifications: unknown[] }).notifications, [{
    id: slot,
    title: "Fix the drawer",
    body: "Its turn finished",
    extra: { path: "/sessions/a" },
    isExactNotification: false,
  }], "a settled turn replaces the session's own notification");

  // Two sessions never share a slot, however alike their ids look to a hash.
  fake.list = { revision: 2, groups: [group(session("a", { title: "Fix the drawer" }), session("b", { title: "Run the suite" }))] };
  await sessions.refresh();
  const next = fake.streams[0]!.handlers;
  next.onSnapshot([{ id: "a", status: "running" }, { id: "b", status: "running" }]);
  next.onStatus({ id: "b", status: "waiting" });
  assert.equal(phone.schedules(), 3);
  const other = (phone.calls[2]!.options as { notifications: Array<{ id: number }> }).notifications[0]!.id;
  assert.notEqual(other, slot, "each session announces itself in a slot of its own");
});

test("a subagent's own turn is its parent's news, not a notification", async () => {
  const phone = phoneShell();
  const { sessions } = controller();
  sessions.start();
  fake.list = { revision: 1, groups: [group(session("child", { parentId: "parent", status: "running" }))] };
  await sessions.refresh();
  assert.equal(nativeShell()?.platform, "android");
  phone.visibility("hidden");
  fake.streams[0]!.handlers.onStatus({ id: "child", status: "waiting" });
  assert.deepEqual(phone.calls, []);
});

test("in a browser no status posts a notification", async () => {
  const { sessions } = controller();
  sessions.start();
  fake.list = { revision: 1, groups: [group(session("a", { status: "running" }))] };
  await sessions.refresh();
  fake.streams[0]!.handlers.onStatus({ id: "a", status: "waiting" });
  assert.equal(nativeShell(), null, "a browser has no shell to tell");
  assert.equal(sessions.listed("a")?.status, "waiting", "the status still lands; only the notification is the shell's");
});

test("an archived session's notice offers its Restore, for 15 seconds, under the archive's own dismiss name", () => {
  const { sessions, toast } = controller();
  sessions.showArchived(session("a", { title: "Plan" }));
  const [notice] = toast.shown();
  assert.deepEqual(
    { kind: notice?.kind, level: notice?.level, message: notice?.message, timeoutMs: notice?.timeoutMs, dismissLabel: notice?.dismissLabel },
    { kind: "archive", level: "info", message: "Archived “Plan”.", timeoutMs: 15_000, dismissLabel: "Dismiss archive notification" },
  );
  assert.equal(notice?.action?.label, "Restore");
  assert.equal(notice?.action?.onSelect, sessions.restoreArchivedSession, "the notice's own undo is the controller's");
});

test("the archive notice's Restore rewrites itself in place, then closes that archive and reports the session back", async () => {
  const { sessions, calls, toast } = controller();
  sessions.showArchived(session("a", { title: "Plan" }));
  const archive = toast.lastShown();
  const restore = sessions.restoreArchivedSession();
  assert.deepEqual(fake.renames.map(({ id, patch }) => [id, patch]), [["a", { archived: false }]]);
  assert.deepEqual(toast.updated().map(({ id, options }) => [id, options.level, options.action?.label, options.action?.disabled, options.timeoutMs]), [
    [archive.id, "info", "Restoring…", true, undefined],
  ], "the same notice, its undo disabled and no countdown to lose it to");
  const restoring = toast.port.notice;
  assert.deepEqual(
    { message: restoring?.message, level: restoring?.level, label: restoring?.action?.label, disabled: restoring?.action?.disabled, timeoutMs: restoring?.timeoutMs },
    { message: "Archived “Plan”.", level: "info", label: "Restoring…", disabled: true, timeoutMs: undefined },
  );

  fake.renames[0]!.answer(session("a"));
  await restore;
  assert.deepEqual(toast.dismissed(), [{ showed: false, id: archive.id, keepPending: true }], "only the archive it showed closes, so a waited notice comes after the report");
  assert.deepEqual(toast.lastShown().options, { kind: "action", level: "success", message: "Session restored." });
  assert.equal(toast.shown().length, 2, "the progress state was a rewrite, not a second notice");
  assert.equal(calls.refreshes, 1, "the restored session is read back into the list");
});

test("a refused Restore keeps the error and an enabled Restore in its notice", async () => {
  const { sessions, toast } = controller();
  sessions.showArchived(session("a", { title: "Plan" }));
  const archive = toast.lastShown();
  const restore = sessions.restoreArchivedSession();
  fake.renames[0]!.answer(new Error("The registry is read-only right now."));
  await restore;
  assert.deepEqual(toast.updated().at(-1)?.id, archive.id, "the failure is written into the archive's own notice");
  const failed = toast.port.notice;
  assert.deepEqual(
    { level: failed?.level, message: failed?.message, timeoutMs: failed?.timeoutMs, label: failed?.action?.label, disabled: failed?.action?.disabled, dismissLabel: failed?.dismissLabel },
    { level: "error", message: "The registry is read-only right now.", timeoutMs: undefined, label: "Restore", disabled: undefined, dismissLabel: "Dismiss archive notification" },
  );
  assert.deepEqual(toast.dismissed(), [], "a failure keeps its own notice up for the retry");
  assert.equal(toast.port.notice?.action?.onSelect, sessions.restoreArchivedSession, "the retry is the same undo");
  assert.equal(toast.shown().length, 1, "a failure never shows a second notice");
});

test("a Retry after a refused Restore says what the notice is about, not the failure it is retrying", async () => {
  const { sessions, toast } = controller();
  sessions.showArchived(session("a", { title: "Plan" }));
  const restore = sessions.restoreArchivedSession();
  fake.renames[0]!.answer(new Error("The registry is read-only right now."));
  await restore;
  assert.equal(toast.port.notice?.message, "The registry is read-only right now.", "the failure is on screen, with its Restore");

  // The notice's own undo again: the in-progress state returns to the archived wording instead of leaving the error text
  // under a disabled button, which said the request had failed while it was running.
  const retry = sessions.restoreArchivedSession();
  const restoring = toast.port.notice;
  assert.deepEqual(
    { level: restoring?.level, message: restoring?.message, timeoutMs: restoring?.timeoutMs, label: restoring?.action?.label, disabled: restoring?.action?.disabled },
    { level: "info", message: "Archived “Plan”.", timeoutMs: undefined, label: "Restoring…", disabled: true },
    "the retry says what the notice is about, not the failure it is retrying",
  );
  assert.equal(restoring?.action?.onSelect, sessions.restoreArchivedSession, "and its undo is still the same one");
  fake.renames[1]!.answer(session("a"));
  await retry;
  assert.equal(toast.port.notice?.message, "Session restored.", "the retry's own answer replaces it");
});

test("a Restore that answers for an archive another one replaced reports the restore and closes only its own notice", async () => {
  const { sessions, calls, toast } = controller();
  sessions.showArchived(session("a", { title: "First" }));
  const first = sessions.restoreArchivedSession();
  // Another archive takes the notice while the first request is still in flight.
  sessions.showArchived(session("b", { title: "Second" }));
  const other = toast.lastShown();
  const beforeSuccess = toast.dismissed().length;
  fake.renames[0]!.answer(session("a"));
  await first;
  assert.deepEqual(toast.dismissed(), toast.dismissed().slice(0, beforeSuccess), "the other archive's undo is never closed by a late answer");
  assert.equal(toast.port.notice?.id, other.id, "and it stays on screen");
  assert.deepEqual(toast.lastShown().options, { kind: "action", level: "success", message: "Session restored." }, "the restore is still reported");
  assert.equal(calls.refreshes, 1, "and the registry is read back");

  const second = sessions.restoreArchivedSession();
  sessions.showArchived(session("c", { title: "Third" }));
  const third = toast.lastShown();
  const shownBefore = toast.shown().length;
  fake.renames[1]!.answer(new Error("Too late."));
  await second;
  assert.equal(toast.shown().length, shownBefore, "a failure for an archive that is gone shows nothing");
  assert.equal(toast.port.notice?.id, third.id, "another archive's failure never replaces the archive on screen");
});

test("a dismissed archive's late Restore answer neither re-shows the failure nor closes another notice", async () => {
  const { sessions, toast } = controller();
  sessions.showArchived(session("a", { title: "Plan" }));
  const archive = toast.lastShown();
  const restore = sessions.restoreArchivedSession();
  // The operator closes the notice while the request runs: nothing about it comes back.
  toast.port.dismiss(archive.id);
  const shownBefore = toast.shown().length;
  fake.renames[0]!.answer(new Error("The registry is read-only right now."));
  await restore;
  assert.equal(toast.shown().length, shownBefore, "a failure never re-shows a notice the operator dismissed");
  assert.equal(toast.port.notice, undefined);
});

test("restoring from the Sessions page closes the archive notice first, so the report is what the operator reads", () => {
  const { sessions, toast } = controller();
  sessions.showArchived(session("a", { title: "Plan" }));
  const archive = toast.lastShown();
  sessions.notify("Moved repo.");
  sessions.dismissArchivedSession("a");
  assert.deepEqual(toast.dismissed(), [{ showed: false, id: archive.id, keepPending: true }], "the archive closes and the notice that waited stays behind it");

  sessions.showArchived(session("b", { title: "Other" }));
  const other = toast.lastShown();
  sessions.dismissArchivedSession("a");
  assert.equal(toast.port.notice?.id, other.id, "another session's archive is left alone");
});

test("a worktree removal reports even while its progress notice waits behind an archive", async () => {
  fake.inventory = { worktrees: [{ path: "/wt/only", branch: "only", sessions: [{ id: "parent" }] }] } as unknown as WorktreeInventory;
  const { sessions, toast } = controller();
  sessions.receive(1, [group(session("parent"), session("other"))]);
  sessions.selectSessions(["parent"], true);
  // The archive's undo holds the corner while the delete runs: its progress notice waits behind it.
  sessions.showArchived(session("archived", { title: "Plan" }));
  const archive = toast.lastShown();
  // What the slot holds while the removal is still running, read from inside the request itself.
  let progress: number | undefined;
  let waiting = false;
  fake.duringRemoval = () => {
    progress = toast.lastShown().id;
    waiting = toast.port.has(progress);
  };

  await sessions.deleteSelected(["parent"], true);
  assert.equal(toast.shown().at(-2)?.message, "Deleted 1 session. Removing 1 worktree…");
  assert.ok(progress, "the progress notice was shown before the removal answered");
  assert.equal(waiting, true, "and it waits behind the archive instead of being dropped");
  assert.equal(toast.port.notice?.id, archive.id, "the archive kept the corner meanwhile");

  assert.deepEqual(toast.shown().at(-1)?.message, "Deleted 1 session. Removed 1 worktree.", "the report is posted after the removal");
  toast.port.dismiss(archive.id);
  assert.equal(toast.port.notice?.message, "Deleted 1 session. Removed 1 worktree.", "the report replaces the progress notice and shows once the archive closes");
});

test("the worktree inventory polls every 1.5 s while its facts are pending and the page shows, until stopped", async () => {
  vi.useFakeTimers();
  fake.inventory = { pending: true, worktrees: [] } as unknown as WorktreeInventory;
  const { sessions } = controller();
  sessions.openWorktrees();
  await vi.advanceTimersByTimeAsync(1_500);
  assert.equal(fake.inventoryReads, 2);
  sessions.stop();
  await vi.advanceTimersByTimeAsync(3_000);
  assert.equal(fake.inventoryReads, 2, "stopping the controller ends the poll");

  const hidden = controller("", false).sessions;
  hidden.loadWorktreeInventory();
  await vi.advanceTimersByTimeAsync(3_000);
  assert.equal(fake.inventoryReads, 3, "a closed Worktrees page does not poll");
});

test("deleting selected sessions removes their trees and the worktrees only they used", async () => {
  const child = session("child", { parentId: "parent" } as Partial<SessionView>);
  fake.inventory = { worktrees: [
    { path: "/wt/only", branch: "only", sessions: [{ id: "parent" }, { id: "child" }] },
    { path: "/wt/shared", branch: "shared", sessions: [{ id: "parent" }, { id: "other" }] },
  ] } as unknown as WorktreeInventory;
  const { sessions, calls, toast } = controller();
  sessions.receive(1, [group(session("parent"), child, session("other"))]);
  sessions.selectSessions(["parent", "other"], true);
  sessions.selectSessions(["other"], false);
  assert.deepEqual([...sessions.pageSelected], ["parent"]);

  await sessions.deleteSelected(["parent"], true);
  assert.deepEqual(fake.deleted, ["parent"]);
  assert.deepEqual(calls.deleted, [["parent", "child"]]);
  assert.deepEqual(fake.removed, [["/wt/only"]]);
  assert.equal(sessions.pageSelected.size, 0);
  assert.equal(sessions.deleting, false);
  assert.deepEqual(toast.lastShown().options, { kind: "action", level: "success", message: "Deleted 1 session. Removed 1 worktree." });
});

test("an unreachable gateway lists the saved conversations instead of an error", async () => {
  fake.loadError = new TypeError("Failed to fetch");
  fake.saved = async () => [group(session("saved"))];
  const { sessions, calls } = controller();
  await sessions.refresh();
  assert.deepEqual(sessions.groups.flatMap(({ sessions: rows }) => rows.map(({ id }) => id)), ["saved"]);
  assert.equal(sessions.error, "");
  assert.equal(sessions.loading, false);
  assert.ok(calls.settled > 0, "a saved list still settles the sidebar");
});

test("a list read the gateway never answered is asked again instead of needing a reload", async () => {
  vi.useFakeTimers();
  const { sessions } = controller();
  sessions.start();
  fake.loadError = new TypeError("Failed to fetch");
  await sessions.refresh();
  assert.equal(sessions.error, "Failed to fetch");
  assert.equal(fake.loads, 1);

  fake.loadError = undefined;
  fake.list = { revision: 1, groups: [group(session("live"))] };
  await vi.advanceTimersByTimeAsync(2_000);
  assert.equal(fake.loads, 2, "the stalled read is repeated by itself");
  assert.ok(sessions.listed("live"));
  assert.equal(sessions.error, "");
  assert.equal(sessions.loading, false);
  sessions.stop();
});

test("a refused or stopped list read is not retried", async () => {
  vi.useFakeTimers();
  for (const failure of [new GatewayHttpError(403, "refused 403"), new GatewayHttpError(404, "refused 404"), new GatewayHttpError(500, "refused 500")]) {
    fake.loads = 0;
    fake.loadError = failure;
    const { sessions } = controller();
    sessions.start();
    await sessions.refresh();
    await vi.advanceTimersByTimeAsync(2_000);
    assert.equal(fake.loads, 1, `${failure.message} is a refusal, not an outage`);
    sessions.stop();
  }

  fake.loads = 0;
  fake.loadError = new TypeError("Failed to fetch");
  const { sessions } = controller();
  sessions.start();
  await sessions.refresh();
  sessions.stop();
  await vi.advanceTimersByTimeAsync(2_000);
  assert.equal(fake.loads, 1, "a disposed shell keeps no retry");
});

test("a stopped status stream is opened again by a later refresh", async () => {
  fake.list = { revision: 1, groups: [group(session("live"))] };
  const { sessions } = controller();
  await sessions.refresh();
  sessions.start();
  assert.equal(fake.streams.length, 1);
  fake.streams[0]?.handlers.onStop?.();
  assert.equal(sessions.revision, 1, "the list it loaded stays");

  fake.loadError = new TypeError("Failed to fetch");
  await sessions.refresh();
  assert.equal(fake.streams.length, 2, "a refusal that ended the old stream does not disable the next one");
  sessions.stop();
});

test("a lost status stream marks the gateway offline until a snapshot or a live stream clears it", async () => {
  fake.list = { revision: 1, groups: [group(session("a"))] };
  const { sessions } = controller();
  await sessions.refresh();
  sessions.start();
  const { handlers } = fake.streams[0]!;
  assert.equal(sessions.unreachable, false, "a shell that has just read its list is online");

  handlers.onConnection?.("lost");
  assert.equal(sessions.unreachable, true, "a connect attempt that never became live is an outage");

  handlers.onSnapshot([{ id: "a", status: "running" }]);
  assert.equal(sessions.unreachable, false, "a snapshot proves the gateway answered");

  handlers.onConnection?.("lost");
  handlers.onConnection?.("live");
  assert.equal(sessions.unreachable, false, "a live stream is the gateway answering again");
  sessions.stop();
});

test("a list read the gateway never answered marks it offline, and a refusal answers it", async () => {
  const { sessions } = controller();
  fake.loadError = new TypeError("Failed to fetch");
  await sessions.refresh();
  assert.equal(sessions.unreachable, true, "nothing answered, so the footer can offer another gateway");

  fake.loadError = new GatewayHttpError(403, "refused 403");
  await sessions.refresh();
  assert.equal(sessions.unreachable, false, "a 403 is the gateway answering, so the footer stops offering a switch");

  fake.loadError = new TypeError("Failed to fetch");
  await sessions.refresh();
  assert.equal(sessions.unreachable, true, "silence marks it offline again");

  fake.loadError = new GatewayHttpError(404, "refused 404");
  await sessions.refresh();
  assert.equal(sessions.unreachable, false, "a 404 answers too");

  fake.loadError = undefined;
  fake.list = { revision: 1, groups: [group(session("live"))] };
  await sessions.refresh();
  assert.equal(sessions.unreachable, false, "the gateway answered, so the footer names it again");
});

test("a gateway that refuses the list shows its error, not the saved conversations", async () => {
  for (const status of [403, 404, 500]) {
    fake.loadError = new GatewayHttpError(status, `refused ${status}`);
    fake.saved = async () => [group(session("saved"))];
    const { sessions } = controller();
    await sessions.refresh();
    assert.deepEqual(sessions.groups, [], `${status} is a refusal, not an outage`);
    assert.equal(sessions.error, `refused ${status}`);
  }
});

test("a failed refresh keeps the live list and reports inline instead of clearing it", async () => {
  fake.list = { revision: 3, groups: [group(session("live"))] };
  const { sessions, calls } = controller();
  await sessions.refresh();
  for (const failure of [new TypeError("Failed to fetch"), new GatewayHttpError(500, "refused 500")]) {
    fake.loadError = failure;
    await sessions.refresh();
    assert.ok(sessions.listed("live"), `${failure.message} leaves the confirmed list alone`);
    assert.equal(sessions.revision, 3);
    assert.equal(sessions.error, "", "a usable sidebar reports inline instead of replacing itself");
    assert.equal(calls.reported.at(-1), failure.message);
  }
});

test("a saved list does not settle the sidebar while the live one is still loading", async () => {
  let showSaved!: (groups: SessionGroup[]) => void;
  fake.saved = () => new Promise((resolve) => { showSaved = resolve; });
  fake.list = { revision: 1, groups: [group(session("live"), session("new"))] };
  let releaseLoad!: () => void;
  fake.gate = new Promise((resolve) => { releaseLoad = resolve; });
  const { sessions, calls } = controller();
  const loading = sessions.refresh();
  showSaved([group(session("saved"))]);
  await settle();
  assert.equal(calls.settled, 0, "a provisional saved list must not settle a session route");
  assert.equal(sessions.listed("saved")?.id, "saved");
  releaseLoad();
  await loading;
  assert.ok(calls.settled > 0);
  assert.ok(sessions.listed("new"), "the live list replaces the saved one");
  assert.equal(sessions.listed("saved"), undefined);
});

test("a saved list that arrives after the live one never replaces it", async () => {
  let showSaved!: (groups: SessionGroup[]) => void;
  fake.saved = () => new Promise((resolve) => { showSaved = resolve; });
  fake.list = { revision: 3, groups: [group(session("live"))] };
  const { sessions } = controller();
  await sessions.refresh();
  assert.equal(sessions.revision, 3);
  showSaved([group(session("saved"))]);
  await settle();
  assert.ok(sessions.listed("live"));
  assert.equal(sessions.listed("saved"), undefined);
});

test("the real surface keeps this controller's archive, its progress and its report in the one slot", async () => {
  // The fake port models the slot for every test above; this one runs the controller on the surface the product ships,
  // where the notice that waits behind an archive is what the report has to replace.
  fake.inventory = { worktrees: [{ path: "/wt/only", branch: "only", sessions: [{ id: "parent" }] }] } as unknown as WorktreeInventory;
  const surface = new ToastSurface(host);
  const sessions = new SessionsController(host, {
    presented: () => false,
    listReceived: () => {},
    listSettled: () => {},
    statusesApplied: () => {},
    statusApplied: () => {},
    reportError: () => {},
    refreshSessions: async () => {},
    sessionsDeleted: () => {},
    worktreesShown: () => true,
    toast: surface,
  });
  sessions.receive(1, [group(session("parent", { title: "Parent" }))]);
  sessions.showArchived(session("archived", { title: "Plan" }));
  const archive = surface.notice!.id;
  // The id the controller showed the progress under: read from the real call, not assumed.
  let progress = 0;
  const notify = sessions.notify.bind(sessions);
  sessions.notify = (message, failed) => {
    const id = notify(message, failed);
    if (message.endsWith("…")) progress = id;
    return id;
  };

  // Read while the removal is still running: the progress notice is in the surface then, and the report replaces it.
  let waiting = false;
  fake.duringRemoval = () => { waiting = surface.has(progress); };
  await sessions.deleteSelected(["parent"], true);
  assert.equal(waiting, true, "the progress notice waits behind the archive");
  assert.equal(surface.notice?.id, archive, "the archive with its Restore keeps the corner");
  assert.equal(surface.has(progress), false, "the report replaced the progress notice it replaced");

  surface.dismiss(archive);
  assert.equal(surface.notice?.message, "Deleted 1 session. Removed 1 worktree.", "the report is what the operator reads once the archive closes");
  assert.equal(surface.has(progress), false, "the progress notice is gone rather than left to stick");

  // A restore rewrites its own archive notice in place and closes only that one, so nothing is shown twice.
  sessions.showArchived(session("b", { title: "Second" }));
  const second = surface.notice!.id;
  const restore = sessions.restoreArchivedSession();
  assert.equal(surface.notice?.id, second, "the in-progress state is the same notice");
  assert.equal(surface.notice?.action?.label, "Restoring…");
  fake.renames[0]!.answer(session("b"));
  await restore;
  assert.equal(surface.notice?.message, "Session restored.", "the report follows the archive it replaced");
});

test("the Sessions page's reading state is read from storage on the way in and written on every change", () => {
  const stored = new Map<string, string>([["hui.sessions-page-options", JSON.stringify({
    state: "archived", status: "waiting", groupBy: "group", groups: ["Work"], sort: { by: "registry", dir: "desc" },
  })]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
  });
  const { sessions } = controller();
  assert.equal(sessions.pageState, "archived");
  assert.deepEqual(sessions.pageFilters, { status: "waiting", groupBy: "group", groups: ["Work"], sort: { by: "registry", dir: "desc" } });
  const options = () => JSON.parse(stored.get("hui.sessions-page-options")!) as Record<string, unknown>;

  // A sort or group filter change is kept for the next visit, beside the rest of the reading state.
  const props = sessions.sessionsPageProps();
  props.onFilters({ ...props.filters, groups: ["Work", "infra"], sort: { by: "title", dir: "asc" } });
  assert.deepEqual(options(), {
    state: "archived", status: "waiting", groupBy: "group", groups: ["Work", "infra"], sort: { by: "title", dir: "asc" },
  });
  props.onState("all");
  assert.equal(options()["state"], "all");

  // Reset filters' two calls put the defaults away, and a fresh controller opens on them.
  const reset = sessions.sessionsPageProps();
  reset.onState("all");
  reset.onFilters({ status: "all", groupBy: "none", groups: [], sort: { by: "updated", dir: "desc" } });
  const reopened = controller().sessions;
  assert.equal(reopened.pageState, "all");
  assert.deepEqual(reopened.pageFilters, { status: "all", groupBy: "none", groups: [], sort: { by: "updated", dir: "desc" } });
});

test("a corrupt or unavailable page-options entry opens the Sessions page on its defaults", () => {
  vi.stubGlobal("localStorage", { getItem: () => "{nope", setItem: () => { throw new Error("blocked"); } });
  const { sessions } = controller();
  assert.equal(sessions.pageState, "all");
  assert.deepEqual(sessions.pageFilters, { status: "all", groupBy: "none", groups: [], sort: { by: "updated", dir: "desc" } });
  assert.doesNotThrow(() => sessions.sessionsPageProps().onFilters({ ...sessions.pageFilters, sort: { by: "registry", dir: "desc" } }));
  assert.deepEqual(sessions.pageFilters.sort, { by: "registry", dir: "desc" }, "the in-memory choice survives storage that refuses it");
});
