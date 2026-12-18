import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import type { ReactiveController } from "lit";
import type { WorkerView } from "../api/workers.ts";
import type { BotsStreamHandlers, BotView } from "../lib/bots/bots.ts";
import { DEFAULT_SETTINGS, type Settings } from "../lib/settings/settings.ts";
import type { ToastNotice, ToastOptions, ToastPort } from "../components/ui-sdk/toast.ts";
import { BotsController } from "./bots-controller.ts";

const fake = vi.hoisted(() => ({
  streams: [] as { handlers: BotsStreamHandlers; stopped: boolean }[],
  reads: 0,
  list: [] as BotView[],
  patches: [] as { id: string; patch: Record<string, unknown>; answer: (outcome: BotView | Error) => void }[],
  calls: [] as { call: string; body?: unknown; answer: (outcome: unknown) => void }[],
  modal: [] as string[],
  /** The next list read fails with this, so a test can see what a drop plus a failed read leaves on screen. */
  failNextRead: undefined as Error | undefined,
}));

const pending = (call: string, body?: unknown) => new Promise((resolve, reject) => {
  fake.calls.push({ call, body, answer: (outcome) => outcome instanceof Error ? reject(outcome) : resolve(outcome) });
});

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

vi.mock("../api/bots.ts", () => ({
  subscribeBots: (handlers: BotsStreamHandlers) => {
    const stream = { handlers, stopped: false };
    fake.streams.push(stream);
    return () => { stream.stopped = true; };
  },
  loadBots: async () => {
    fake.reads += 1;
    const failure = fake.failNextRead;
    fake.failNextRead = undefined;
    if (failure) throw failure;
    return fake.list;
  },
  updateBot: (id: string, patch: Record<string, unknown>) => new Promise<BotView>((resolve, reject) => {
    fake.patches.push({ id, patch, answer: (outcome) => outcome instanceof Error ? reject(outcome) : resolve(outcome) });
  }),
  createBot: (body: unknown) => pending("create", body),
  archiveBot: (id: string) => pending(`archive ${id}`),
  deleteBot: (id: string) => pending(`delete ${id}`),
  restoreBot: (id: string) => pending(`restore ${id}`),
}));
vi.mock("../api/calls.ts", () => ({
  loadCallsStatus: () => pending("calls status"),
}));
vi.mock("../lib/modal-dialog.ts", () => ({
  ensureModal: (dialog: { open: boolean; selector: string }) => { dialog.open = true; fake.modal.push(`open ${dialog.selector}`); },
  closeModal: (dialog: { selector: string }) => { fake.modal.push(`close ${dialog.selector}`); },
}));

beforeEach(() => {
  fake.streams = [];
  fake.reads = 0;
  fake.list = [];
  fake.patches = [];
  fake.calls = [];
  fake.modal = [];
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
});

const ADA: BotView = { id: "ada", name: "Ada", sessionId: "s-ada", cwd: "/work" } as BotView;
const settle = () => new Promise((resolve) => setImmediate(resolve));

class FakeDialog {
  open = false;
  focused = "";
  constructor(readonly selector: string) {}
  querySelector(selector: string) { return { focus: () => { this.focused = selector; } }; }
}

function setup(settings: Settings = DEFAULT_SETTINGS, embeddedPane = false) {
  vi.stubGlobal("HTMLDialogElement", FakeDialog);
  vi.stubGlobal("document", { activeElement: null });
  const control = { settings };
  const frames: string[] = [];
  const shown = { botId: "", dialogs: new Map<string, FakeDialog>() };
  const toast = fakeToast();
  const notes: string[] = [];
  /** The action notice the page's last report left in the slot: an empty report dismisses it, as `sessions.notify("")` does. */
  let outcomeToast = 0;
  const navigations: string[] = [];
  let sessionRefreshes = 0;
  const host = {
    embeddedPane,
    renderRoot: { querySelector: (selector: string) => shown.dialogs.get(selector) ?? null } as unknown as ParentNode,
    updates: 0,
    addController: (_controller: ReactiveController) => {},
    removeController: () => {},
    requestUpdate() { this.updates += 1; },
    updateComplete: Promise.resolve(true),
  };
  const controller = new BotsController(host, {
    control,
    live: (bots) => bots.map((bot) => ({ ...bot, unread: true })),
    onFrame: () => frames.push(controller.list.map((bot) => bot.id).join()),
    // The page hands this to the sessions controller, which shows an outcome in the one slot: the harness posts it
    // through the same port, so a test that reads the slot is testing what the page does. An empty message clears the
    // notice the last report showed instead of drawing an empty one.
    notify: (message, failed) => {
      notes.push(failed ? `error: ${message}` : message);
      if (!message) {
        toast.port.dismiss(outcomeToast);
        outcomeToast = 0;
        return;
      }
      outcomeToast = toast.port.show({ kind: "action", level: failed ? "error" : message.endsWith("…") ? "info" : "success", message });
    },
    navigate: (target, replace) => navigations.push(`${target.kind === "bot" ? `bot ${target.id}` : target.kind}${replace ? " (replace)" : ""}`),
    shownBotId: () => shown.botId,
    refreshSessions: () => { sessionRefreshes += 1; },
    workers: () => [{ id: "w1", name: "Lab box" }] as WorkerView[],
    toast: toast.port,
  });
  return { controller, control, frames, host, shown, toast, notes, navigations, sessionRefreshes: () => sessionRefreshes };
}

/** Archives a bot through the dialog's own Archive, which is what puts the notice up and answers with the archived bot. */
async function archivedFromDialog(context: ReturnType<typeof setup>, bot: BotView = ADA): Promise<BotView> {
  const archived = { ...bot, archived: true } as BotView;
  context.controller.adopt([bot]);
  context.controller.requestArchive(bot);
  context.controller.confirmArchive();
  fake.list = [archived];
  fake.calls.find((call) => call.call === `archive ${bot.id}`)!.answer(archived);
  await settle();
  return archived;
}

test("no bot stream in an embedded pane, and one at a time", () => {
  setup(DEFAULT_SETTINGS, true).controller.sync();
  assert.equal(fake.streams.length, 0);
  const { controller } = setup();
  controller.sync();
  controller.sync();
  assert.equal(fake.streams.length, 1, "one stream at a time");
});

test("every new bots frame lands with each bot's live chat state, and tells the shell (the panel's Tools and Triggers follow)", () => {
  const { controller, frames } = setup();
  controller.sync();
  const stream = fake.streams[0]!.handlers;
  stream.onUpdate({ revision: 1, ids: ["ada"], upserts: [ADA] }, true);
  assert.deepEqual(controller.list, [{ ...ADA, unread: true }]);
  assert.equal(controller.loaded, true);
  stream.onUpdate({ revision: 1, upserts: [] }, false);
  assert.deepEqual(frames, ["ada"], "an old frame is dropped");
  stream.onUpdate({ revision: 2, ids: [], upserts: [] }, false);
  assert.deepEqual(frames, ["ada", ""], "on every bots frame");
});

test("a gateway without the stream falls back to one read at a time, and a live stream skips reads", async () => {
  const { controller } = setup();
  controller.sync();
  fake.list = [ADA];
  fake.streams[0]!.handlers.onConnection("unsupported");
  const again = controller.refresh();
  assert.equal(controller.loading, true);
  await again;
  assert.equal(fake.reads, 2, "a change that lands meanwhile reads once more after it");
  assert.deepEqual(controller.list, [{ ...ADA, unread: true }]);
  assert.equal(controller.loading, false);
  controller.ensure();
  await settle();
  assert.equal(fake.reads, 3, "without the stream, the list is read when asked for");
  assert.equal(fake.streams.length, 1);

  const live = setup();
  live.controller.sync();
  fake.streams[1]!.handlers.onConnection("live");
  await live.controller.refresh();
  assert.equal(fake.reads, 3);
});

test("before the first list, a reconnecting stream says so, and a stopped stream restarts on retry", () => {
  const { controller } = setup();
  controller.sync();
  fake.streams[0]!.handlers.onConnection("reconnecting");
  assert.equal(controller.error, "Could not reach the gateway for the bot list. Retrying…");
  controller.retry();
  assert.equal(controller.error, "");
  assert.equal(fake.streams[0]!.stopped, true);
  assert.equal(fake.streams.length, 2);
});

test("disconnecting stops the stream", () => {
  const { controller } = setup();
  controller.sync();
  fake.streams[0]!.handlers.onConnection("live");
  controller.hostDisconnected();
  assert.equal(fake.streams[0]!.stopped, true);
  assert.equal(controller.streamLive, false);
});

test("the Agents | Bots choice and the panel's open state and width are remembered by the browser; the rest is not", () => {
  const { controller, host } = setup();
  assert.equal(controller.tab, "sessions");
  assert.equal(controller.selectTab("bots"), true);
  assert.equal(controller.selectTab("bots"), false, "already showing");
  assert.equal(localStorage.getItem("hui.sidebar-tab"), "bots");
  controller.closePanel(false);
  controller.resizePanel(420);
  const width = controller.panel.width;
  controller.openPanel(false);
  assert.deepEqual(JSON.parse(localStorage.getItem("hui.bot-panel")!), { open: true, width }, "docked, it opens at the width it had");
  const next = setup().controller;
  assert.equal(next.tab, "bots");
  assert.deepEqual(next.panel, { open: true, width });
  controller.openPanel(true);
  controller.expandPanel(true);
  assert.equal(controller.sheetOpen, true, "the sheet on narrow screens");
  assert.equal(next.sheetOpen || next.panelExpanded, false, "never remembered");
  assert.ok(host.updates > 0);
});

test("toggling or closing the docked panel ends its expanded view; a sheet keeps the docked state", () => {
  const { controller } = setup();
  controller.expandPanel(true);
  controller.togglePanel(false);
  assert.equal(controller.panel.open, false);
  assert.equal(controller.panelExpanded, false);
  controller.togglePanel(true);
  assert.equal(controller.sheetOpen, true);
  assert.equal(controller.panel.open, false);
  controller.expandPanel(true);
  controller.closePanel(true);
  assert.equal(controller.sheetOpen, false);
  assert.equal(controller.panelExpanded, false);
  controller.togglePanel(true);
  controller.closeSheet();
  assert.equal(controller.sheetOpen, false);
});

test("a page opened from an overview row goes back to that row, and another bot opens on its overview, docked", () => {
  const { controller } = setup();
  assert.equal(controller.showPanelView("tools", "setup-tools"), "setup-tools");
  assert.equal(controller.panelView, "tools");
  assert.equal(controller.showPanelView("overview"), "setup-tools", "back to the row that opened it");
  assert.equal(controller.panelOpenedFrom, "");
  controller.showPanelView("settings", "settings-model");
  controller.openPanel(true);
  controller.expandPanel(true);
  controller.setPanelWorkMode("tree");
  controller.togglePanelWorkShowFinished();
  assert.equal(controller.panelWorkShowFinished, true);
  controller.resetPanel();
  assert.deepEqual([controller.panelView, controller.panelOpenedFrom, controller.sheetOpen, controller.panelExpanded, controller.panelWorkMode, controller.panelWorkShowFinished], ["overview", "", false, false, "lanes", false]);
});

test("each Settings change shows as saving at once and is one PATCH, sent in order; a newer value replaces one still waiting", async () => {
  const { controller } = setup();
  controller.adopt([ADA]);
  controller.changeSetting("ada", "name", "Grace");
  controller.changeSetting("ada", "title", "Pilot");
  controller.changeSetting("ada", "title", "Captain");
  assert.deepEqual(controller.savesOf("ada").pending, { name: "Grace", title: "Captain" });
  await settle();
  assert.deepEqual(fake.patches.map(({ id, patch }) => [id, patch]), [["ada", { name: "Grace" }]], "one at a time");
  fake.patches[0]!.answer({ ...ADA, name: "Grace" });
  await settle();
  assert.deepEqual(controller.list, [{ ...ADA, name: "Grace" }], "the gateway's answer replaces the bot");
  assert.deepEqual(fake.patches.map(({ patch }) => patch), [{ name: "Grace" }, { title: "Captain" }], "the newest value, sent once");
  fake.patches[1]!.answer(new Error("Too long."));
  await settle();
  assert.deepEqual(controller.savesOf("ada"), { pending: {}, errors: { title: "Too long." } }, "a refusal stays on its row");
  controller.dismissSetting("ada", "title");
  assert.deepEqual(controller.savesOf("ada"), { pending: {}, errors: {} });
  controller.changeSetting("gone", "name", "X");
  await settle();
  assert.deepEqual(controller.savesOf("gone").errors, { name: "This bot is gone." });
  assert.equal(fake.patches.length, 2);
});

test("+ creates one bot at a time, without a name, on the machine chosen, and opens its chat; a refusal shows as an error toast", async () => {
  const { controller, notes, navigations, sessionRefreshes, toast } = setup();
  controller.create("w1");
  controller.create();
  assert.equal(controller.creating, true);
  assert.deepEqual(fake.calls.map(({ call, body }) => [call, body]), [["create", { worker: "w1" }]], "one at a time; the gateway names it New Bot");
  assert.deepEqual(notes, ["Creating a bot on Lab box…"], "a worker can take a moment: a toast says where");
  const progress = toast.lastShown();
  fake.list = [{ ...ADA, id: "new" }];
  fake.calls[0]!.answer({ ...ADA, id: "new" });
  await settle();
  assert.deepEqual(controller.list.map((bot) => bot.id), ["new"]);
  assert.deepEqual(navigations, ["bot new"], "its chat opens");
  assert.equal(sessionRefreshes(), 1, "its chat is a new session");
  assert.equal(controller.creating, false);
  controller.create();
  assert.deepEqual(fake.calls[1]?.body, {}, "on this machine, everything on the defaults");
  fake.calls[1]!.answer(new Error("That worker is offline."));
  await settle();
  assert.deepEqual(notes.slice(1), ["", "error: That worker is offline."]);
  assert.deepEqual(toast.dismissed(), [{ showed: false, id: progress.id }], "the empty report closes the progress notice it replaced, as the page's does");
});

test("an imported bot's chat opens, as a new bot's does, and its warnings show", () => {
  const { controller, notes, navigations, sessionRefreshes } = setup();
  controller.imported(ADA, ["Its routines are paused."]);
  assert.deepEqual(controller.list.map((bot) => bot.id), ["ada"]);
  assert.deepEqual(notes, ["error: Imported Ada. Its routines are paused."]);
  assert.deepEqual(navigations, ["bot ada"]);
  assert.equal(sessionRefreshes(), 1);
});

test("Archive and Delete ask first in the app's own dialog, focused on Cancel; a refusal stays in the dialog", async () => {
  const { controller, shown, navigations } = setup();
  controller.adopt([ADA]);
  controller.requestArchive(ADA);
  const archiveDialog = new FakeDialog(".bot-archive-dialog");
  shown.dialogs.set(".bot-archive-dialog", archiveDialog);
  controller.showDialogs();
  controller.showDialogs();
  assert.deepEqual(fake.modal, ["open .bot-archive-dialog"], "opened once");
  assert.equal(archiveDialog.focused, ".bot-archive-cancel");
  controller.confirmArchive();
  controller.confirmArchive();
  assert.deepEqual(fake.calls.map(({ call }) => call), ["archive ada"], "once");
  fake.calls[0]!.answer(new Error("Busy."));
  await settle();
  assert.equal(controller.archiveError, "Busy.");
  assert.equal(controller.archiving, ADA);
  controller.closeArchive();
  assert.equal(controller.archiving, undefined);
  controller.requestDelete(ADA);
  const deleteDialog = new FakeDialog(".bot-delete-dialog");
  shown.dialogs.set(".bot-delete-dialog", deleteDialog);
  controller.showDialogs();
  assert.equal(deleteDialog.focused, ".bot-delete-cancel");
  controller.confirmDelete();
  assert.equal(controller.pendingId, "ada", "the row waits for the gateway");
  fake.calls[1]!.answer(new Error("Could not delete that bot."));
  await settle();
  assert.equal(controller.deleteError, "Could not delete that bot.");
  assert.deepEqual(controller.list, [ADA], "the row stays");
  assert.equal(controller.pendingId, "");
  assert.deepEqual(navigations, []);
});

test("archiving or deleting the open bot returns home; a deleted bot leaves the list and closes its notice", async () => {
  vi.useFakeTimers();
  try {
    const { controller, shown, toast, notes, navigations, sessionRefreshes } = setup();
    controller.adopt([ADA]);
    shown.botId = "ada";
    shown.dialogs.set(".bot-archive-dialog", new FakeDialog(".bot-archive-dialog"));
    controller.requestArchive(ADA);
    controller.confirmArchive();
    fake.list = [{ ...ADA, archived: true }];
    fake.calls[0]!.answer({ ...ADA, archived: true });
    await vi.advanceTimersByTimeAsync(0);
    assert.deepEqual(fake.modal, ["close .bot-archive-dialog"]);
    assert.equal(controller.archiving, undefined);
    const notice = toast.lastShown();
    assert.deepEqual(
      { kind: notice.options.kind, level: notice.options.level, message: notice.options.message, label: notice.options.action?.label, timeoutMs: notice.options.timeoutMs, dismissLabel: notice.options.dismissLabel },
      { kind: "archive", level: "info", message: "Archived “Ada”. Its chat and memory are kept.", label: "Restore", timeoutMs: 15_000, dismissLabel: "Dismiss archive notification" },
      "the archived bot's notice offers its Restore for 15 seconds, with its own dismiss name",
    );
    assert.deepEqual(navigations, ["home (replace)"]);
    assert.equal(sessionRefreshes(), 1);
    controller.toggleShowArchived();
    shown.dialogs.set(".bot-delete-dialog", new FakeDialog(".bot-delete-dialog"));
    controller.requestDelete(controller.list[0]!);
    controller.confirmDelete();
    fake.list = [];
    fake.calls[1]!.answer(undefined);
    await vi.advanceTimersByTimeAsync(0);
    assert.deepEqual(controller.list, []);
    assert.equal(controller.showArchived, false, "with nothing archived, the next archived bot starts out of sight");
    assert.deepEqual(toast.dismissed(), [{ showed: false, id: notice.id, keepPending: true }], "deleting the bot closes the notice that offered its Restore, and keeps whatever waited behind it");
    assert.equal(notes.at(-1), "Deleted Ada.");
    assert.deepEqual(navigations, ["home (replace)", "home (replace)"], "its chat is gone");
    assert.equal(sessionRefreshes(), 2);
    shown.botId = "";
    controller.adopt([ADA]);
    controller.requestArchive(ADA);
    controller.confirmArchive();
    fake.list = [{ ...ADA, archived: true }];
    fake.calls[2]!.answer({ ...ADA, archived: true });
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(navigations.length, 2, "another bot's page stays");
  } finally {
    vi.useRealTimers();
  }
});

test("the notice's Restore rewrites itself in place, then closes that archive and reports the bot back", async () => {
  const context = setup();
  const { controller, toast, notes, sessionRefreshes } = context;
  await archivedFromDialog(context);
  const archive = toast.lastShown();
  const refreshes = sessionRefreshes();
  const restore = controller.restoreFromToast();
  assert.deepEqual(toast.updated().map(({ id, options }) => [id, options.level, options.action?.label, options.action?.disabled, options.timeoutMs]), [
    [archive.id, "info", "Restoring…", true, undefined],
  ], "the same notice, its undo disabled and no countdown to lose it to");
  const restoring = toast.port.notice;
  assert.deepEqual(
    { message: restoring?.message, level: restoring?.level, label: restoring?.action?.label, disabled: restoring?.action?.disabled, timeoutMs: restoring?.timeoutMs },
    { message: "Archived “Ada”. Its chat and memory are kept.", level: "info", label: "Restoring…", disabled: true, timeoutMs: undefined },
  );
  assert.equal(controller.pendingId, "ada", "the roster row waits with the notice");

  fake.list = [ADA];
  fake.calls.find((call) => call.call === "restore ada")!.answer(ADA);
  await restore;
  assert.deepEqual(toast.dismissed(), [{ showed: false, id: archive.id, keepPending: true }], "only the archive it showed closes, so a waited notice comes after the report");
  assert.deepEqual(controller.list.map((bot) => bot.id), ["ada"]);
  assert.equal(controller.pendingId, "");
  assert.equal(notes.at(-1), "Restored Ada. Its routines stay paused until you turn them on.");
  assert.equal(sessionRefreshes(), refreshes + 1, "the restored bot's chat is read back into the roster");
  assert.equal(toast.shown().filter(({ kind }) => kind === "archive").length, 1, "the progress state was a rewrite, not a second archive notice");
});

test("a refused Restore keeps the error and an enabled Restore in its notice", async () => {
  const context = setup();
  const { controller, toast } = context;
  await archivedFromDialog(context);
  const archive = toast.lastShown();
  const restore = controller.restoreFromToast();
  fake.calls.find((call) => call.call === "restore ada")!.answer(new Error("Not now."));
  await restore;
  assert.equal(toast.updated().at(-1)?.id, archive.id, "the failure is written into the archive's own notice");
  const failed = toast.port.notice;
  assert.deepEqual(
    { level: failed?.level, message: failed?.message, timeoutMs: failed?.timeoutMs, label: failed?.action?.label, disabled: failed?.action?.disabled, dismissLabel: failed?.dismissLabel },
    { level: "error", message: "Not now.", timeoutMs: undefined, label: "Restore", disabled: undefined, dismissLabel: "Dismiss archive notification" },
  );
  assert.deepEqual(toast.dismissed(), [], "a failure keeps its own notice up for the retry");
  assert.equal(controller.pendingId, "", "the row is free to retry from the notice");
  assert.equal(toast.port.notice?.action?.onSelect, controller.restoreFromToast, "the retry is the same undo");
  assert.equal(toast.shown().length, 1, "a failure never shows a second notice");
});

test("a Retry after a refused Restore says what the notice is about, not the failure it is retrying", async () => {
  const context = setup();
  const { controller, toast } = context;
  await archivedFromDialog(context);
  const failed = controller.restoreFromToast();
  fake.calls.find((call) => call.call === "restore ada")!.answer(new Error("Not now."));
  await failed;
  assert.equal(toast.port.notice?.message, "Not now.", "the failure is on screen, with its Restore");

  // The notice's own undo again: the in-progress state returns the archive's wording instead of leaving the error text
  // under a disabled button, which said the request had failed while it was running.
  const retry = controller.restoreFromToast();
  const restoring = toast.port.notice;
  assert.deepEqual(
    { kind: restoring?.kind, level: restoring?.level, message: restoring?.message, timeoutMs: restoring?.timeoutMs, label: restoring?.action?.label, disabled: restoring?.action?.disabled, dismissLabel: restoring?.dismissLabel },
    { kind: "archive", level: "info", message: "Archived “Ada”. Its chat and memory are kept.", timeoutMs: undefined, label: "Restoring…", disabled: true, dismissLabel: "Dismiss archive notification" },
    "the retry says what the notice is about, not the failure it is retrying",
  );
  assert.equal(restoring?.action?.onSelect, controller.restoreFromToast, "and its undo is still the same one");
  fake.list = [ADA];
  fake.calls.filter((call) => call.call === "restore ada").at(-1)!.answer(ADA);
  await retry;
  assert.equal(toast.port.notice?.message, "Restored Ada. Its routines stay paused until you turn them on.", "the retry's own answer replaces it");
});

test("a Restore that answers after another bot's archive replaced it reports the restore and closes no other notice", async () => {
  const context = setup();
  const { controller, toast, notes } = context;
  await archivedFromDialog(context);
  const restore = controller.restoreFromToast();
  // Archiving another bot while the first request is in flight replaces the notice.
  await archivedFromDialog(context, { ...ADA, id: "grace", name: "Grace", sessionId: "s-grace" } as BotView);
  const other = toast.lastShown();
  const before = toast.dismissed().length;
  fake.list = [ADA, { ...ADA, id: "grace", name: "Grace", sessionId: "s-grace", archived: true } as BotView];
  fake.calls.find((call) => call.call === "restore ada")!.answer(ADA);
  await restore;
  assert.equal(toast.dismissed().length, before, "a success for a bot whose notice is gone closes nothing");
  assert.equal(toast.port.notice?.id, other.id, "the other bot's archive and its Restore stay on screen");
  assert.equal(notes.at(-1), "Restored Ada. Its routines stay paused until you turn them on.", "the restore is still reported");
  const report = toast.shown().at(-1)!;
  assert.deepEqual({ kind: report.kind, level: report.level, message: report.message }, { kind: "action", level: "success", message: "Restored Ada. Its routines stay paused until you turn them on." }, "the report reaches the slot, behind the other bot's archive");
  toast.port.dismiss(other.id);
  assert.equal(toast.port.notice?.message, "Restored Ada. Its routines stay paused until you turn them on.", "and it is what the operator reads once the archive closes");
});

test("a dismissed archive's late restore failure neither comes back nor replaces another notice", async () => {
  const context = setup();
  const { controller, toast } = context;
  await archivedFromDialog(context);
  const archive = toast.lastShown();
  const restore = controller.restoreFromToast();
  // The operator closes the notice while the request runs.
  toast.port.dismiss(archive.id);
  const shownBefore = toast.shown().length;
  fake.calls.find((call) => call.call === "restore ada")!.answer(new Error("Too late."));
  await restore;
  assert.equal(toast.shown().length, shownBefore, "a failure never re-shows a notice the operator dismissed");
  assert.equal(toast.port.notice, undefined, "and nothing takes its place");
  assert.equal(controller.pendingId, "");
});

test("hiding and restoring from the roster wait on one row at a time; with none left, Show hidden and Show archived reset", async () => {
  const context = setup();
  const { controller, toast, notes } = context;
  const archived = await archivedFromDialog(context);
  controller.toggleShowArchived();
  controller.restore(archived);
  controller.restore(archived);
  controller.requestDelete(archived);
  assert.equal(controller.deleting, undefined, "Delete waits for the row");
  assert.deepEqual(fake.calls.map(({ call }) => call), ["archive ada", "restore ada"]);
  fake.calls[1]!.answer(ADA);
  await settle();
  assert.equal(controller.pendingId, "");
  assert.equal(controller.showArchived, false);
  assert.equal(toast.dismissed().length, 1, "the roster's own Restore closes the notice that offered it");
  assert.equal(notes.at(-1), "Restored Ada. Its routines stay paused until you turn them on.");

  controller.toggleShowHidden();
  controller.setHidden(ADA, true);
  fake.patches[0]!.answer({ ...ADA, hidden: true });
  await settle();
  assert.equal(controller.showHidden, true, "a hidden bot is listed while Show hidden is on");
  assert.equal(notes.at(-1), "Ada is hidden. Show hidden lists it again.");
  controller.setHidden(ADA, false);
  assert.deepEqual(fake.patches[1]?.patch, { hidden: false });
  fake.patches[1]!.answer(ADA);
  await settle();
  assert.equal(controller.showHidden, false);
  assert.equal(notes.at(-1), "Ada is back in the roster.");
});

test("a roster Delete of the bot whose notice is up runs before a Restore from that notice", async () => {
  const context = setup();
  const { controller } = context;
  const archived = await archivedFromDialog(context);
  controller.requestDelete(archived);
  controller.confirmDelete();
  void controller.restoreFromToast();
  assert.equal(controller.pendingId, "ada", "the delete holds the row");
  assert.equal(fake.calls.map(({ call }) => call).at(-1), "delete ada");
  assert.equal(fake.calls.some(({ call }) => call === "restore ada"), false, "the notice's Restore waits for the delete");
  fake.calls.find((call) => call.call === "delete ada")!.answer(undefined);
  await settle();
  assert.equal(controller.pendingId, "");
});

test("the notice's Restore holds the roster's Delete until it answers", async () => {
  const context = setup();
  const { controller } = context;
  const archived = await archivedFromDialog(context);
  void controller.restoreFromToast();
  assert.equal(controller.pendingId, "ada");
  controller.requestDelete(archived);
  assert.equal(controller.deleting, undefined, "Delete waits for the notice's Restore");
  fake.list = [ADA];
  fake.calls.find((call) => call.call === "restore ada")!.answer(ADA);
  await settle();
  assert.equal(controller.pendingId, "");
  assert.deepEqual(controller.list.map((bot) => bot.id), ["ada"]);
});

test("Call and the Settings page's Calls section follow one read of the ChatGPT login; a failed read leaves Call hidden", async () => {
  const { controller, host } = setup({ ...DEFAULT_SETTINGS, calls: { voice: "maple" } });
  assert.equal(controller.callsAvailable(), false);
  assert.deepEqual(controller.settingsCall(), { defaultVoice: "maple" }, "nothing about a login until the gateway has said");
  const first = controller.loadCallsStatus();
  assert.equal(controller.loadCallsStatus(), first, "a read under way is shared");
  const updates = host.updates;
  fake.calls[0]!.answer(new Error("offline"));
  await first;
  assert.equal(controller.callsAvailable(), false);
  assert.equal(host.updates, updates, "nothing to render, so a bot page does not read again at once");
  void controller.loadCallsStatus();
  assert.equal(fake.calls.length, 2, "read again once the first ended");
  fake.calls[1]!.answer({ chatgpt: { signedIn: false } });
  await settle();
  assert.equal(controller.callsAvailable(), false);
  assert.deepEqual(controller.settingsCall(), { defaultVoice: "maple", ready: false });
  assert.ok(host.updates > updates);
  controller.callsStatus = undefined;
  void controller.loadCallsStatus();
  fake.calls[2]!.answer({ chatgpt: { signedIn: true } });
  await settle();
  assert.equal(controller.callsAvailable(), true);
  assert.deepEqual(controller.settingsCall(), { defaultVoice: "maple", ready: true });
});

test("archiving a bot leaves an action's outcome on screen: it waits behind the archive instead of being cleared", async () => {
  const context = setup();
  const { controller, toast, notes } = context;
  // An action's outcome is on screen when the archive is confirmed.
  const action = toast.port.show({ kind: "action", level: "success", message: "Imported Ada." });
  controller.adopt([ADA]);
  controller.requestArchive(ADA);
  controller.confirmArchive();
  fake.list = [{ ...ADA, archived: true }];
  fake.calls.find((call) => call.call === "archive ada")!.answer({ ...ADA, archived: true });
  await settle();

  assert.deepEqual(notes, [], "the archive flow clears no action notice");
  const archive = toast.lastShown();
  assert.equal(archive.options.kind, "archive");
  assert.equal(toast.port.notice?.id, archive.id, "the archive takes the corner");
  assert.equal(toast.port.has(action), true, "and the outcome waits behind it rather than being cleared");
  toast.port.dismiss(archive.id);
  assert.equal(toast.port.notice?.id, action, "the outcome comes back once the archive closes");
});

test("a stream that drops before the first list reads the list instead of leaving the roster waiting", async () => {
  const { controller } = setup();
  controller.sync();
  assert.equal(controller.loaded, false);
  fake.streams[0]!.handlers.onConnection("reconnecting");
  // The read the drop starts: the roster reaches its empty state from HTTP, with no Retry to press.
  await vi.waitFor(() => assert.equal(controller.loaded, true));
  assert.equal(fake.reads, 1);
  assert.equal(controller.error, "");
  assert.equal(controller.loading, false);
});

test("a stream that drops before the first list shows the read's own failure, and Retry reads again", async () => {
  const { controller } = setup();
  controller.sync();
  fake.failNextRead = new Error("The roster could not be read.");
  fake.streams[0]!.handlers.onConnection("reconnecting");
  await vi.waitFor(() => assert.equal(controller.error, "The roster could not be read."));
  assert.equal(controller.loaded, false);
  fake.failNextRead = undefined;
  controller.retry();
  await vi.waitFor(() => assert.equal(controller.loaded, true));
  assert.equal(controller.error, "");
});
