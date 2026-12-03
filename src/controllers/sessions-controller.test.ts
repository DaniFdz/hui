import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";
import type { SessionGroup, SessionStatusUpdate, SessionView } from "../api/sessions.ts";
import { GatewayHttpError } from "../api/request.ts";
import { nativeShell } from "../lib/native-shell.ts";
import type { WorktreeInventory } from "../lib/worktrees.ts";
import type { ToastNotice, ToastOptions, ToastPort } from "../components/ui-sdk/toast.ts";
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
  fake.loadError = undefined;
  fake.gate = undefined;
  fake.saved = async () => [];
  fake.loads = 0;
  fake.renames = [];
});

const settle = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => { vi.useRealTimers(); });

/** One notice the page's toast seam was asked for, or the dismissal it was asked for. */
type ToastCall = { showed: true; id: number; options: ToastOptions } | { showed: false; id?: number; keepPending?: boolean };

/** The page's one toast, as a controller sees it: what it showed and what it dismissed, with ids the seam would hand out. */
function fakeToast(): {
  port: ToastPort;
  calls: ToastCall[];
  shown: () => ToastOptions[];
  dismissed: () => Extract<ToastCall, { showed: false }>[];
  lastShown: () => Extract<ToastCall, { showed: true }>;
} {
  const calls: ToastCall[] = [];
  let notice: ToastNotice | undefined;
  let next = 0;
  const shown = () => calls.flatMap((call) => call.showed ? [call.options] : []);
  const dismissed = () => calls.flatMap((call) => call.showed ? [] : [call]);
  return {
    port: {
      show(options) {
        const id = ++next;
        calls.push({ showed: true, id, options });
        notice = { ...options, id };
        return id;
      },
      dismiss(id, options) {
        calls.push({ showed: false, ...(id === undefined ? {} : { id }), ...(options?.keepPending ? { keepPending: true } : {}) });
        if (id === undefined || notice?.id === id) notice = undefined;
      },
      get notice() { return notice; },
    },
    calls,
    shown,
    dismissed,
    lastShown: () => calls.filter((call) => call.showed).at(-1) as Extract<ToastCall, { showed: true }>,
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

test("the archive notice's Restore shows itself disabled in place, then dismisses the archive and reports the session back", async () => {
  const { sessions, calls, toast } = controller();
  sessions.showArchived(session("a", { title: "Plan" }));
  const restore = sessions.restoreArchivedSession();
  assert.deepEqual(fake.renames.map(({ id, patch }) => [id, patch]), [["a", { archived: false }]]);
  const restoring = toast.lastShown();
  assert.deepEqual(
    { message: restoring.options.message, level: restoring.options.level, label: restoring.options.action?.label, disabled: restoring.options.action?.disabled, timeoutMs: restoring.options.timeoutMs },
    { message: "Archived “Plan”.", level: "info", label: "Restoring…", disabled: true, timeoutMs: undefined },
    "the same notice, its undo disabled and no countdown to lose it to",
  );

  fake.renames[0]!.answer(session("a"));
  await restore;
  assert.deepEqual(toast.dismissed(), [{ showed: false, id: restoring.id, keepPending: true }], "only the archive it showed closes, so a waited notice comes after the report");
  assert.deepEqual(toast.lastShown().options, { kind: "action", level: "success", message: "Session restored." });
  assert.equal(calls.refreshes, 1, "the restored session is read back into the list");
});

test("a refused Restore keeps the error and an enabled Restore in its notice", async () => {
  const { sessions, toast } = controller();
  sessions.showArchived(session("a", { title: "Plan" }));
  const restore = sessions.restoreArchivedSession();
  fake.renames[0]!.answer(new Error("The registry is read-only right now."));
  await restore;
  const failed = toast.lastShown().options;
  assert.deepEqual(
    { level: failed.level, message: failed.message, timeoutMs: failed.timeoutMs, label: failed.action?.label, disabled: failed.action?.disabled, dismissLabel: failed.dismissLabel },
    { level: "error", message: "The registry is read-only right now.", timeoutMs: undefined, label: "Restore", disabled: undefined, dismissLabel: "Dismiss archive notification" },
  );
  assert.deepEqual(toast.dismissed(), [], "a failure keeps its own notice up for the retry");
  assert.equal(toast.lastShown().options.action?.onSelect, sessions.restoreArchivedSession, "the retry is the same undo");
});

test("a Restore that answers for a notice already replaced changes nothing", async () => {
  const { sessions, toast } = controller();
  sessions.showArchived(session("a", { title: "First" }));
  const first = sessions.restoreArchivedSession();
  // Another archive takes the notice while the first request is still in flight.
  sessions.showArchived(session("b", { title: "Second" }));
  const beforeSuccess = toast.calls.length;
  fake.renames[0]!.answer(session("a"));
  await first;
  assert.equal(toast.calls.length, beforeSuccess, "a success for a session whose notice is gone reports nothing");

  const second = sessions.restoreArchivedSession();
  sessions.showArchived(session("c", { title: "Third" }));
  const beforeFailure = toast.calls.length;
  fake.renames[1]!.answer(new Error("Too late."));
  await second;
  assert.equal(toast.calls.length, beforeFailure, "and neither does its failure");
  assert.equal(toast.lastShown().options.message, "Archived “Third”.");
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
