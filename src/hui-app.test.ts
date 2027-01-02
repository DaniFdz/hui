import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import * as sessionsApi from "./api/sessions.ts";
import type { RuntimeCompaction, RuntimeModel, RuntimeQuestion, SessionGroup, SessionView, SubagentTaskView } from "./api/sessions.ts";
import type { PowerStatus } from "./api/schema/power.ts";
import type { FactoryPipelineInfo } from "./api/schema/factory.ts";
import type { ConnectorView } from "./api/connectors.ts";
import type { BotView } from "./api/schema/bots.ts";
import type { ComposerController } from "./controllers/composer-controller.ts";
import type { ConversationController } from "./controllers/conversation-controller.ts";
import type { FactoryController } from "./controllers/factory-controller.ts";
import type { LaunchController } from "./controllers/launch-controller.ts";
import type { SessionsController } from "./controllers/sessions-controller.ts";
import type { SettingsController } from "./controllers/settings-controller.ts";
import type { WorkLayoutController } from "./controllers/work-layout-controller.ts";
import type { PanePresentation } from "./components/session-multiplexer.ts";
import { NEW_SESSION_DRAFT_KEY, sessionDraftKey } from "./lib/composer/drafts.ts";
import { HUI_PAGES } from "./lib/pages.ts";
import type { NavigationTarget } from "./lib/navigation.ts";
import { sessionPanes, singleSessionLayout, splitSessionPane, type SessionPane } from "./lib/session/multiplexer.ts";
import type { HomeBot, HomeProps, LaunchInput, LaunchIntent } from "./views/home.ts";
import { ToastSurface, type ToastNotice, type ToastOptions, type ToastPort } from "./components/ui-sdk/toast.ts";
import type { NoteLevel } from "./lib/session/ui-state.ts";
import type { RuntimeEvent } from "./api/sessions.ts";
import type { PowerNoticeProps } from "./views/power-notice.ts";
import { closeDrawerOnEscape } from "./views/shell.ts";
import { renderFactorySettingsPage, type FactorySettingsProps } from "./views/settings-factory.ts";
import { fakeMicrophone } from "./lib/dictation/fakes.ts";
import { HuiApp } from "./hui-app.ts";
import { GatewayHttpError } from "./api/gateway-error.ts";
import type { RunStatusProps } from "./views/chat/run-status.ts";
import { botWorkQueue, EMPTY_WORK_QUEUE, type WorkQueue } from "./lib/bots/work-queue.ts";

const api = vi.hoisted(() => ({ calls: [] as unknown[][], renameAnswers: [] as ((view: unknown) => void)[] }));
const composers = vi.hoisted(() => ({ destroyed: [] as string[], byHost: new Map<string, { destroy: () => void }>() }));
const dictationApi = vi.hoisted(() => ({
  microphone: undefined as import("./lib/dictation/fakes.ts").FakeMicrophone | undefined,
  /** What the gateway transcribes every recording as. */
  text: "turn the dictation on",
}));
const powerApi = vi.hoisted(() => ({ lidAwake: [] as boolean[] }));
const launchApi = vi.hoisted(() => ({
  created: [] as Record<string, unknown>[],
  checkouts: [] as ((checkout: unknown) => void)[],
  /** What the gateway answers a launch with, when a test needs it to refuse. */
  failure: undefined as unknown,
  /** Whether the created session is still being made (a worktree), which keeps it unlisted until the checkout exists. */
  creating: true,
}));
/** Every pipeline read the shell makes, with the query it carried: what each layer answers, and the repository whose
 * read the gateway refuses the way a repository's unparseable `.hui/factory.yaml` makes it. */
const factoryApi = vi.hoisted(() => ({
  pipelineQueries: [] as Record<string, unknown>[],
  refusedRepo: "",
  /** The pipelines a healthy read answers, by repository (the global layers under ""). */
  layers: {} as Record<string, readonly FactoryPipelineInfo[]>,
}));

vi.mock("./api/sessions.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("./api/sessions.ts")>(),
  renameSession: (...args: unknown[]) => {
    api.calls.push(["renameSession", ...args]);
    return new Promise((resolve) => api.renameAnswers.push(resolve));
  },
  resumeSession: async (...args: unknown[]) => {
    api.calls.push(["resumeSession", ...args]);
    return new Promise(() => {});
  },
  createSession: async (input: Record<string, unknown>) => {
    launchApi.created.push(input);
    if (launchApi.failure) throw launchApi.failure;
    return {
      id: "s-new", status: "idle",
      ...(launchApi.creating ? { creating: { label: "Creating the checkout" } } : {}),
    } as unknown as SessionView;
  },
  loadGitCheckout: () => new Promise((resolve) => launchApi.checkouts.push(resolve)),
}));

vi.mock("./lib/composer/editor.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("./lib/composer/editor.ts")>(),
  // A host finds the editor a render mounted there; the test registry decides which hosts have one.
  composerEditorFor: (host: { id: string }) => composers.byHost.get(host.id),
}));

vi.mock("./api/transcriptions.ts", () => ({
  getTranscriptionStatus: async () => ({ available: true, reason: null, maxBytes: 2 * 1024 * 1024, languages: [], provider: "openai-compatible", model: "whisper-1" }),
  postTranscription: async () => ({ text: dictationApi.text }),
}));

vi.mock("./lib/dictation/recorder.ts", async (importOriginal) => {
  const recorder = await importOriginal<typeof import("./lib/dictation/recorder.ts")>();
  return { ...recorder, browserRecorderPlatform: () => dictationApi.microphone?.platform ?? recorder.browserRecorderPlatform() };
});

vi.mock("./api/control-surfaces.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("./api/control-surfaces.ts")>(),
  setLidAwake: async (lidAwake: boolean) => {
    powerApi.lidAwake.push(lidAwake);
    return null;
  },
}));

vi.mock("./api/factory.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("./api/factory.ts")>(),
  fetchFactoryPipelines: async (query: Record<string, unknown> = {}) => {
    factoryApi.pipelineQueries.push(query);
    const repo = typeof query.cwd === "string" ? query.cwd : "";
    if (repo && repo === factoryApi.refusedRepo) {
      throw new GatewayHttpError(400, `${repo}/.hui/factory.yaml: unknown key "typo_key" in stages[1]`);
    }
    return { pipelines: factoryApi.layers[repo] ?? [] };
  },
}));

type Shell = {
  embeddedPane: boolean;
  paneVisible: boolean;
  paneGroups: readonly SessionGroup[] | undefined;
  paneSession: SessionView | undefined;
  paneSessionId: string;
  panePowerNotice: PowerNoticeProps | undefined;
  paneToast: ToastPort | undefined;
  paneMobileNav: boolean;
  paneActive: boolean;
  onPaneDraftChange: ((sessionId: string, hasDraft: boolean) => void) | undefined;
  onPaneNavigate: ((id: string) => void) | undefined;
  renderRoot: { querySelector: (selector: string) => unknown };
  updateComplete: Promise<boolean>;
  settingsOpen: boolean;
  pendingSessionId: string;
  renamingFor: string;
  autoFollow: boolean;
  groupAction: unknown;
  composer: ComposerController;
  conversation: ConversationController;
  control: SettingsController;
  factory: FactoryController;
  sessions: SessionsController;
  work: WorkLayoutController;
  launcher: LaunchController;
  launching: boolean;
  launch: (input: LaunchInput) => void;
  requestLaunch: (intent: LaunchIntent, form: HTMLFormElement) => void;
  connectedCallback: () => void;
  disconnectedCallback: () => void;
  scheduleUpdate: () => void;
  requestUpdate: () => void;
  updated: (changed: Map<string, unknown>) => void;
  willUpdate: (changed: Map<string, unknown>) => void;
  render: () => unknown;
  renderSessionPane: (pane: SessionPane, state: PanePresentation) => unknown;
  renderSessionMultiplex: () => unknown;
  renderGroupActionDialog: () => unknown;
  homeProps: () => HomeProps;
  factorySettingsProps: () => FactorySettingsProps;
  setSessionMetadata: (session: SessionView, patch: { unread?: boolean; archived?: boolean; icon?: string }, success: string) => void;
  navigate: (target: NavigationTarget, replace?: boolean) => void;
  syncFromLocation: () => void;
  applyNavigation: (target: NavigationTarget) => void;
  openPendingSession: () => void;
  activateSession: (session: SessionView) => void;
  activePaneApp: () => { handleGlobalEscape: (event: KeyboardEvent) => void } | undefined;
  focusActiveComposer: () => void;
  onGlobalKeyDown: (event: KeyboardEvent) => void;
  handleGlobalEscape: (event: KeyboardEvent) => void;
  handleSystemBack: () => boolean;
  closeSettings: () => void;
  scrollToBottom: () => void;
  showEarlierRows: (start: number) => Promise<void>;
  transcriptWindowStart: number | undefined;
  continueRun: () => void;
  rename: (title: string) => void;
  onPaneModel: (event: Event) => void;
  workViewModel: () => { provider: string; name: string } | undefined;
  paneId: string;
  paneBot: Omit<HomeBot, "onTogglePanel"> | undefined;
  onPaneRunStatus: ((state: RunStatusProps | undefined) => void) | undefined;
  botPaneRunStatus: RunStatusProps | undefined;
  ensureBots: () => void;
  syncBotPanelData: () => void;
  botPanelIndicator: (queue: WorkQueue, run: RunStatusProps | undefined) => HomeBot["indicator"];
};

const shell = () => new HuiApp() as unknown as Shell;
/** Lets every promise chain already queued run, without waiting on a wall-clock delay. */
const settle = () => new Promise((resolve) => setImmediate(resolve));
const session = (id: string, extra: Partial<SessionView> = {}) => ({ id, title: "Build", status: "idle", ...extra }) as SessionView;
/** `count` MiB of base64, so the attachment limits see exactly that many bytes. */
const megabytes = (count: number, name: string) => ({
  kind: "file", name, mimeType: "application/octet-stream", dataBase64: "A".repeat((count * 1024 * 1024 * 4) / 3),
}) as never;
/** A session group: its directory, and the Factory repository it names when it names one of its own. */
const group = (label: string, cwd: string, factoryCwd?: string): SessionGroup =>
  ({ label, cwd, sessions: [], ...(factoryCwd ? { factory: { cwd: factoryCwd } } : {}) });
const pane = { id: "pane-1", sessionId: "s1" };
const presented = { active: true, visible: true, narrow: false, split: true };
/** The run a bot's pane reports, as the shell reads it: only the fields its dot and its panel use. */
const paneRun = (overrides: Partial<RunStatusProps> = {}) => ({ session: session("chat-b1"), subagents: [], streaming: false, waiting: false, ...overrides } as unknown as RunStatusProps);

function bindings(template: unknown): Map<string, unknown> {
  const { strings, values } = template as { strings: readonly string[]; values: unknown[] };
  return new Map(values.map((value, i) => [strings[i]!.match(/(\S+)=$/u)?.[1] ?? `\${${i}}`, value]));
}

function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, i) => part + text(template.values[i])).join("");
  }
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function template(value: unknown, marker: string): unknown {
  if (Array.isArray(value)) return value.map((item) => template(item, marker)).find(Boolean);
  if (!value || typeof value !== "object" || !("strings" in value) || !("values" in value)) return undefined;
  const { strings, values } = value as { strings: readonly string[]; values: unknown[] };
  return strings.join("").includes(marker) ? value : values.map((item) => template(item, marker)).find(Boolean);
}

function escape() {
  const event = { key: "Escape", defaultPrevented: false, isComposing: false, composedPath: () => [], preventDefault: () => { event.defaultPrevented = true; } };
  return event as unknown as KeyboardEvent & { defaultPrevented: boolean };
}

beforeEach(() => {
  api.calls = [];
  api.renameAnswers = [];
  composers.destroyed = [];
  composers.byHost = new Map();
  powerApi.lidAwake = [];
  launchApi.created = [];
  launchApi.checkouts = [];
  launchApi.failure = undefined;
  launchApi.creating = true;
  factoryApi.pipelineQueries = [];
  factoryApi.refusedRepo = "";
  factoryApi.layers = {};
  vi.stubGlobal("document", { querySelector: () => null, querySelectorAll: () => [] });
  vi.stubGlobal("HTMLDialogElement", class {});
});

test("closing a trail closes the step bodies that hang from its own key", () => {
  const app = shell() as unknown as { expandedActivityIds: ReadonlySet<string>; setActivityExpanded: (id: string, open: boolean) => void };
  for (const key of ["s:1", "s:1:step:0", "s:1:step:2", "s:10", "s:10:step:0"]) app.setActivityExpanded(key, true);
  // A prefix never reaches another stretch: s:1 closes s:1:step:n and leaves s:10 alone.
  app.setActivityExpanded("s:1", false);
  assert.deepEqual([...app.expandedActivityIds].sort(), ["s:10", "s:10:step:0"],
    "closing a trail takes its own step bodies with it, and only its own");
  app.setActivityExpanded("s:10:step:0", false);
  assert.deepEqual([...app.expandedActivityIds], ["s:10"], "closing one step body leaves the trail open");
});

test("the shell hands a split pane its registry entry, so the pane opens without its own fetch", () => {
  const app = shell();
  const listed = session("s1");
  app.sessions.groups = [{ name: "Frontend", sessions: [listed] } as unknown as SessionGroup];
  assert.equal(bindings(app.renderSessionPane(pane, presented)).get(".paneSession"), listed);
});

test("a pane opens its session from the entry the shell handed it", () => {
  const app = shell();
  const opened: SessionView[] = [];
  app.activateSession = (target) => opened.push(target);
  app.embeddedPane = true;
  app.paneSession = session("s1");
  app.pendingSessionId = "s1";
  app.openPendingSession();
  assert.deepEqual(opened, [app.paneSession]);
});

test("the shell marks a split pane's reported draft on its own sidebar", () => {
  const app = shell();
  (bindings(app.renderSessionPane(pane, presented)).get(".onPaneDraftChange") as (sessionId: string, hasDraft: boolean) => void)("s1", true);
  assert.deepEqual([...app.composer.draftSessionIds], ["s1"]);
});

const power: PowerStatus = { keepAwake: { state: "active", detail: "" }, lidAwake: { state: "active", detail: "" }, lidOn: true };

test("only the active pane's current chat is handed the sleep notice", () => {
  // `session-multiplexer.ts` renders a pane once per session it retains, all with the same pane, so the notice follows
  // the pane's presentation: a session the active pane keeps cached would draw a second copy beside the shown one.
  const app = shell();
  app.work.layout = singleSessionLayout("s1");
  app.control.power = power;
  app.control.powerNoticeDismissed = true;
  const [active] = sessionPanes(app.work.layout);
  const handed = bindings(app.renderSessionPane(active!, presented)).get(".panePowerNotice") as PowerNoticeProps;
  assert.deepEqual({ power: handed.power, dismissed: handed.dismissed }, { power, dismissed: true }, "the current state, not a default one");
  assert.equal(bindings(app.renderSessionPane(active!, { ...presented, active: false })).get(".panePowerNotice"), undefined);
  assert.equal(bindings(app.renderSessionPane({ id: "p2", sessionId: "s2" }, { ...presented, active: false })).get(".panePowerNotice"), undefined);
});

test("a failed pane lookup never focuses another pane's composer", async () => {
  // The panes' chats are children of this element's light DOM, so a fallback query reaches every pane's copy of the
  // composer and focuses the first one, not the active pane's.
  const queried: string[] = [];
  const app = shell();
  app.activePaneApp = () => undefined;
  app.renderRoot = { querySelector: (selector: string) => { queried.push(selector); return null; } } as unknown as Shell["renderRoot"];
  Object.defineProperty(app, "updateComplete", { get: () => Promise.resolve(true) });
  app.work.layout = singleSessionLayout("s1");
  app.focusActiveComposer();
  await Promise.resolve();
  assert.deepEqual(queried, [], "the split layout's composers belong to its pane apps");
  app.work.layout = undefined;
  app.focusActiveComposer();
  await Promise.resolve();
  assert.deepEqual(queried, ["[data-composer-editor]"], "a chat this element renders itself is still focused");
});

test("a chat with no selected conversation is handed no sleep notice", () => {
  const app = shell();
  app.control.power = power;
  assert.equal("powerNotice" in app.homeProps(), false, "the launcher has no chat to draw it in");
  app.conversation.select(session("s1"));
  assert.equal(app.homeProps().powerNotice?.power, power);
});

test("Run status reuses the child index across streamed frames and panes until the session-list identity changes", () => {
  const app = shell();
  app.conversation.select(session("parent"));
  let parentReads = 0;
  const child = { ...session("child", { status: "running" }), get parentId() { parentReads += 1; return "parent"; } };
  const groups = [{ label: "", sessions: [child, session("other")] }];
  app.sessions.groups = groups;
  const first = app.homeProps().childSessions;
  const indexedReads = parentReads;
  assert.deepEqual(first.map(({ id }) => id), ["child"]);
  for (let frame = 0; frame < 100; frame += 1) assert.strictEqual(app.homeProps().childSessions, first);
  assert.equal(parentReads, indexedReads, "a streamed frame does not scan parent links");
  const pane = shell();
  pane.conversation.select(session("parent"));
  pane.embeddedPane = true;
  pane.paneGroups = groups;
  pane.sessions.groups = groups.map((group) => ({ ...group, sessions: [...group.sessions] }));
  assert.strictEqual(pane.homeProps().childSessions, first, "panes share the canonical registry's index despite local overlays");
  app.willUpdate(new Map());
  app.homeProps().onRunStatusPanelOpenChange(true);
  assert.equal(app.homeProps().runStatusPanelOpen, true);
  app.sessions.groups = [{ label: "", sessions: [{ ...child, status: "idle", archived: true }] }];
  app.willUpdate(new Map());
  assert.deepEqual(app.homeProps().childSessions, []);
  app.sessions.groups = groups;
  assert.equal(app.homeProps().runStatusPanelOpen, false, "restoring the last removed section starts closed");
  app.sessions.groups = [{ label: "", sessions: [] }];
  assert.deepEqual(app.homeProps().childSessions, [], "deleted children leave the next index");
  const closed = app.homeProps();
  assert.equal(closed.runStatusPanelOpen, false);
  closed.onRunStatusPanelOpenChange(true);
  assert.equal(app.homeProps().runStatusPanelOpen, true);
  closed.onRunStatusPanelOpenChange(false);
  assert.equal(app.homeProps().runStatusPanelOpen, false);
  app.willUpdate(new Map());
  closed.onRunStatusPanelOpenChange(true);
  app.conversation.opening = true;
  app.willUpdate(new Map());
  app.conversation.opening = false;
  assert.equal(app.homeProps().runStatusPanelOpen, false, "loading removes the surface without needing after-hide");
  closed.onRunStatusPanelOpenChange(true);
  app.conversation.select(session("other"));
  app.willUpdate(new Map());
  app.homeProps().onRunStatusPanelOpenChange(true);
  closed.onRunStatusPanelOpenChange(false);
  assert.equal(app.homeProps().runStatusPanelOpen, true, "an old surface's dismissal cannot change the new conversation");
  app.conversation.select(session("parent"));
  app.willUpdate(new Map());
  assert.equal(app.homeProps().runStatusPanelOpen, false, "returning draws a closed pill without child rows");
});

test("clearing a pane's last plan from another screen drops lazy rows before later children arrive", () => {
  const app = shell();
  app.embeddedPane = true;
  app.paneVisible = true;
  app.paneSessionId = "parent";
  const planned = session("parent", { progress: { markdown: "Plan", steps: [] } });
  app.conversation.select(planned);
  app.paneGroups = [{ label: "", sessions: [planned] }];
  app.willUpdate(new Map([["paneGroups", undefined]]));
  app.homeProps().onRunStatusPanelOpenChange(true);
  assert.equal(app.homeProps().runStatusPanelOpen, true);
  const previous = app.paneGroups;
  app.paneGroups = [{ label: "", sessions: [session("parent")] }];
  app.willUpdate(new Map([["paneGroups", previous]]));
  assert.equal(app.conversation.selected?.progress, undefined);
  app.paneGroups = [{ label: "", sessions: [session("parent"), session("child", { parentId: "parent" })] }];
  app.willUpdate(new Map([["paneGroups", previous]]));
  assert.equal(app.homeProps().childSessions.length, 1);
  assert.equal(app.homeProps().runStatusPanelOpen, false, "new children do not reuse the removed popover's open flag");
});

test("a bot pane sends the shell one report while its run stays as it was", async () => {
  const app = shell();
  app.embeddedPane = true;
  app.paneId = "bot-b1";
  app.paneBot = { bot: { id: "b1", name: "Ada" }, panelOpen: true, panelId: "bot-panel-b1" };
  const reported: (RunStatusProps | undefined)[] = [];
  app.onPaneRunStatus = (state) => reported.push(state);
  app.conversation.select(session("chat-b1", { status: "running" }));
  for (let frame = 0; frame < 5; frame += 1) app.homeProps();
  await settle();
  assert.equal(reported.length, 1, "five renders with the same inputs hand the shell one report");
});

test("a bot switch drops the run the previous bot's panel was holding", () => {
  const app = shell();
  app.renderRoot = { querySelector: () => null };
  app.ensureBots = () => {};
  app.syncBotPanelData = () => {};
  app.botPaneRunStatus = paneRun();
  app.applyNavigation({ kind: "bot", id: "b2" });
  assert.equal(app.botPaneRunStatus, undefined, "the next bot's dot never reads a run its own panel does not hold");
});

test("a closed panel's toggle dot reads the run its own sections print", () => {
  const app = shell();
  const goal = (status: NonNullable<SessionView["goal"]>["status"]) => ({ objective: "Ship the rail", status, createdAt: new Date().toISOString(), continuations: 0 }) as SessionView["goal"];
  assert.equal(app.botPanelIndicator(EMPTY_WORK_QUEUE, paneRun({ session: session("chat-b1", { goal: goal("blocked") }) })), "attention", "a blocked goal is what the Goal section shows");
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const stale = { taskId: "a", sessionId: "s-a", parentSessionId: "chat-b1", title: "Check the row", status: "failed", startedAt: hoursAgo(3), updatedAt: hoursAgo(2) } as SubagentTaskView;
  assert.equal(app.botPanelIndicator(EMPTY_WORK_QUEUE, paneRun({ subagents: [stale] })), undefined, "the card stopped showing that failure an hour ago");
  assert.equal(app.botPanelIndicator(botWorkQueue([session("s-wait", { status: "waiting" })]), undefined), "waiting", "a child holding a question needs the operator");
});

test("a pane's sleep notice dismisses and turns the lid switch off through the app that owns them", async () => {
  const host = shell();
  host.work.layout = singleSessionLayout("s1");
  host.control.power = power;
  const [active] = sessionPanes(host.work.layout);
  const handed = bindings(host.renderSessionPane(active!, presented)).get(".panePowerNotice") as PowerNoticeProps;
  const pane = shell();
  pane.embeddedPane = true;
  pane.panePowerNotice = handed;
  pane.conversation.select(session("s1"));
  const drawn = pane.homeProps().powerNotice!;
  drawn.onDismiss();
  assert.equal(host.control.powerNoticeDismissed, true, "the pane never keeps the dismissal itself");
  drawn.onTurnOff();
  assert.deepEqual(powerApi.lidAwake, [false], "the shell's control asks the gateway to stop holding the Mac awake");
  await vi.waitFor(() => assert.equal(host.control.power, null));
});

test("only an embedded pane reports its drafts to the shell that owns the sidebar", async () => {
  for (const embeddedPane of [true, false]) {
    const app = shell();
    const reported: string[] = [];
    app.embeddedPane = embeddedPane;
    app.onPaneDraftChange = (sessionId, hasDraft) => reported.push(`${sessionId}:${hasDraft}`);
    await app.composer.persistDraft(sessionDraftKey("s1"), "draft", []);
    assert.deepEqual(reported, embeddedPane ? ["s1:true"] : []);
  }
});

test("returning to the still-selected session restores its composer draft key", () => {
  // New session keeps `selected` but switches the composer to the new-session
  // draft. Without this, typing after returning persisted under the wrong key
  // and the row never showed its pencil. The restored draft is composer-controller.test.ts's.
  const app = shell();
  app.conversation.select(session("s1"));
  app.composer.switchDraft(NEW_SESSION_DRAFT_KEY);
  app.applyNavigation({ kind: "session", id: "s1" });
  assert.equal(app.composer.draftKey, sessionDraftKey("s1"));
  assert.equal(app.pendingSessionId, "");
});

test("a shared link seeds New Session once and leaves the address canonical", () => {
  // A phone's Share sheet opens `<gateway>/new-session?share=…`; the address is canonicalised in the same sync, so the
  // seed has to be read before that rewrite and applied once, never on a later popstate or visit.
  const replaced: { state: Record<string, unknown>; url: string }[] = [];
  const history = {
    state: { navigationIndex: 7 },
    pushState: () => {},
    replaceState: (state: Record<string, unknown>, _title: string, url: string) => replaced.push({ state, url }),
  };
  const shared = "Look this post in X https://x.com/danifdz/status/1987654321098765432";
  vi.stubGlobal("window", { location: { pathname: "/new-session", search: `?share=${encodeURIComponent(shared)}`, hash: "" }, history });
  const app = shell();
  app.renderRoot = { querySelector: () => null };
  const internals = app as unknown as Record<string, unknown>;
  internals["loadLaunchPreferences"] = () => {};
  const launcher = internals["launcher"] as { requestCheckout: () => void; loadWorkers: () => void };
  launcher.requestCheckout = () => {};
  launcher.loadWorkers = () => {};
  const calls: { key: string; seed: string | undefined }[] = [];
  app.composer.switchDraft = (key, seed) => calls.push({ key, seed });
  const newSession = HUI_PAGES.find((page) => page.id === "new-session")!;

  app.syncFromLocation();
  assert.deepEqual(calls, [{ key: NEW_SESSION_DRAFT_KEY, seed: shared }]);
  assert.deepEqual(replaced.map(({ url }) => url), ["/new-session"], "the address that carried the share is canonical again");
  assert.equal(replaced[0]!.state["navigationIndex"], 7, "the rewrite keeps history.state");

  // A popstate, a notification or the first update syncing again never pastes the share a second time; neither does
  // coming back to New Session, which restores the stored (already merged) draft instead.
  app.syncFromLocation();
  app.applyNavigation({ kind: "home" });
  app.applyNavigation({ kind: "page", page: newSession });
  const reseeded = calls.filter(({ seed }) => seed !== undefined);
  assert.deepEqual(reseeded, [{ key: NEW_SESSION_DRAFT_KEY, seed: shared }], "the share reaches the composer once");
  assert.deepEqual(calls.map(({ key }) => key), [NEW_SESSION_DRAFT_KEY, NEW_SESSION_DRAFT_KEY, NEW_SESSION_DRAFT_KEY, NEW_SESSION_DRAFT_KEY]);
});

/** The app's notice plumbing as these tests drive it: the state the shell keeps and the methods it uses to show it. */
type Notices = {
  toast: ToastPort;
  ownToast: ToastSurface | undefined;
  note: string;
  launchNote: string;
  launchNoteLevel: NoteLevel;
  showNote(message: string, level?: NoteLevel): void;
  showLaunchNote(message: string, level?: NoteLevel): void;
  showLaunchOrChatNote(message: string, level: NoteLevel): void;
  adoptRunEvent(event: RuntimeEvent): void;
};

/** An app with no page to paint: the assertions read the state the surfaces hold, not their markup. */
function quiet(app: ReturnType<typeof shell>): Notices {
  const internals = app as unknown as Record<string, unknown>;
  internals["requestUpdate"] = () => {};
  app.renderRoot = { querySelector: () => null };
  return app as unknown as Notices;
}

/** The shell's slot as a pane's relay sees it: the notices it was shown and the ids it was asked to close. */
function recordingToast(): ToastPort & { shown: string[]; dismissed: number[]; notice: ToastNotice | undefined } {
  const port = {
    shown: [] as string[],
    dismissed: [] as number[],
    notice: undefined as ToastNotice | undefined,
    show(options: ToastOptions) {
      port.shown.push(options.message);
      port.notice = { ...options, id: port.shown.length };
      return port.notice.id;
    },
    update: () => false,
    dismiss(id?: number) {
      port.dismissed.push(id ?? 0);
      if (id === undefined || port.notice?.id === id) port.notice = undefined;
    },
    has: (id: number) => port.notice?.id === id,
  };
  return port;
}

test("a launch that fails with no session open says so in its form and takes no toast slot", async () => {
  // `/` with nothing open is the launch form: it says why beside itself, and the shell's slot stays untouched instead of
  // saying the same words a second time.
  const app = shell();
  const notices = quiet(app);
  app.conversation.clear();
  launchApi.failure = new Error("No such directory: /missing");
  app.launch({ cwd: "/missing", prompt: "" });
  await settle();
  assert.equal(notices.launchNote, "No such directory: /missing", "the form that started the launch says why");
  assert.equal(notices.launchNoteLevel, "error", "and with the level that marks it failed");
  assert.equal(notices.toast.notice, undefined, "the shell's slot is never given the same failure");
});

test("a launch note for the New Session page behind Settings goes to the toast, not beside the hidden form", () => {
  const app = shell();
  const notices = quiet(app);
  const internals = app as unknown as Record<string, unknown>;
  internals["loadLaunchPreferences"] = () => {};
  const launcher = internals["launcher"] as { requestCheckout: () => void; loadWorkers: () => void };
  launcher.requestCheckout = () => {};
  launcher.loadWorkers = () => {};
  app.applyNavigation({ kind: "page", page: HUI_PAGES.find((page) => page.id === "new-session")! });
  notices.showLaunchOrChatNote("No such directory: /missing", "error");
  assert.equal(notices.launchNote, "No such directory: /missing", "the form on screen says why");
  const shownBesideTheForm = notices.toast.notice;
  assert.equal(shownBesideTheForm, undefined, "and nothing is in the slot while the form is on screen");

  // Settings covers the form: a callout drawn under it says nothing to the operator, so the failure is a notice.
  app.settingsOpen = true;
  notices.showLaunchOrChatNote("Could not start that session.", "error");
  assert.equal(notices.launchNote, "No such directory: /missing", "a form the operator cannot see is not told");
  assert.equal(notices.toast.notice?.message, "Could not start that session.", "the shell's slot says it instead");
});

test("a chat notice still takes the toast slot, and the launch form never reads it", () => {
  const app = shell();
  const notices = quiet(app);
  // Home with no session open is a launch form too: a chat note there belongs in the toast, not beside the form.
  app.conversation.clear();
  notices.showNote("Session ID copied.", "info");
  assert.equal(notices.toast.notice?.message, "Session ID copied.", "every chat note is still the shell's toast");
  assert.equal(app.homeProps().note, "", "and the launch form's feedback is its own state, which it never filled");

  notices.showLaunchNote("No such directory: /missing", "error");
  assert.equal(notices.toast.notice?.message, "Session ID copied.", "launch feedback never touches the toast");
  assert.deepEqual({ note: app.homeProps().note, level: app.homeProps().noteLevel }, { note: "No such directory: /missing", level: "error" });
});

test("a chat note the operator dismisses stays gone when the run settles", () => {
  const app = shell();
  const notices = quiet(app);
  notices.adoptRunEvent({ type: "notice", message: "Retrying after a provider error.", level: "warning", recovery: true });
  assert.equal(notices.toast.notice?.message, "Retrying after a provider error.");
  notices.toast.dismiss(notices.toast.notice?.id);
  assert.equal(notices.note, "", "dismissing the notice forgets the note it said");

  notices.adoptRunEvent({ type: "settled" });
  assert.equal(notices.toast.notice, undefined, "a settle never brings a dismissed note back");
});

test("a settle that leaves the note as it was does not announce it again", () => {
  const app = shell();
  const notices = quiet(app);
  // A refusal is not a recovery notice, so the settle after it withdraws nothing: the same notice stays on screen.
  notices.adoptRunEvent({ type: "notice", message: "Skill “review” is disabled for HUI sessions.", level: "warning" });
  const shown = notices.toast.notice;
  notices.adoptRunEvent({ type: "settled" });
  assert.equal(notices.toast.notice?.id, shown?.id, "the same notice, not the same words shown as a new one");
  assert.equal(notices.toast.notice?.message, "Skill “review” is disabled for HUI sessions.");
});

test("a notice the operator dismissed is not shown again by a settle that leaves the note as it was", () => {
  const app = shell();
  const notices = quiet(app);
  notices.adoptRunEvent({ type: "notice", message: "Skill “review” is disabled for HUI sessions.", level: "warning" });
  notices.toast.dismiss(notices.toast.notice?.id);
  assert.equal(notices.note, "", "dismissing the notice forgets the note it said");
  notices.adoptRunEvent({ type: "settled" });
  assert.equal(notices.toast.notice, undefined, "and the settle leaves it dismissed");
});

test("a notice event shows its words again even when they did not change", () => {
  const app = shell();
  const notices = quiet(app);
  const event = { type: "notice", message: "Retrying after a provider error.", level: "warning", recovery: true } as const;
  notices.adoptRunEvent(event);
  const first = notices.toast.notice?.id;
  notices.toast.dismiss(first);
  notices.adoptRunEvent({ ...event });
  assert.notEqual(notices.toast.notice?.id, first, "a new notice event is a new notice, not a stale id");
  assert.equal(notices.toast.notice?.message, "Retrying after a provider error.");
});

test("a note an action notice displaced does not come back on the next settle", () => {
  const app = shell();
  const notices = quiet(app);
  notices.adoptRunEvent({ type: "notice", message: "Retrying after a provider error.", level: "warning", recovery: true });
  // The action's outcome takes the corner; a chat note is dropped rather than queued behind it.
  app.sessions.notify("Moved repo.");
  assert.equal(notices.toast.notice?.message, "Moved repo.");
  notices.adoptRunEvent({ type: "settled" });
  assert.equal(notices.toast.notice?.message, "Moved repo.", "the dropped note is not shown again over the action's outcome");
  assert.equal(notices.note, "");
});

test("an embedded pane posts its notes to the shell's one slot and draws no box of its own", () => {
  const app = shell();
  const notices = quiet(app);
  const shellToast: ToastPort & { shown: string[] } = {
    shown: [],
    show(options) { shellToast.shown.push(options.message); return 7; },
    update: () => false,
    dismiss: () => {},
    has: () => false,
    notice: undefined,
  };
  app.paneToast = shellToast;
  notices.showNote("Session ID copied.", "info");
  assert.deepEqual(shellToast.shown, ["Session ID copied."], "the pane's note reached the shell's port");
  assert.equal(notices.ownToast, undefined, "and the pane never made a surface of its own");
  assert.doesNotMatch(text(app.render()), /app-toast/u, "so it draws no second box");

  // The same app without a shell port is the shell: its own surface holds the note, and it is the only box on the page.
  const top = quiet(shell());
  const topApp = top as unknown as ReturnType<typeof shell>;
  top.showNote("Session ID copied.", "info");
  assert.equal(top.toast.notice?.message, "Session ID copied.");
  assert.ok(top.ownToast, "the shell makes its own surface the first time it has something to show");
  assert.match(text(topApp.render()), /app-toast chat-operation-toast/u, "and it is the one box on the page");
});

test("a hidden pane keeps its note out of the shell's slot, and a visible one shows it again", () => {
  const app = shell();
  const notices = quiet(app);
  const port = recordingToast();
  app.embeddedPane = true;
  app.paneToast = port;
  app.paneVisible = false;
  notices.showNote("Retrying after a provider error.", "warning");
  assert.deepEqual(port.shown, [], "a hidden pane posts nothing into the one slot the visible pane owns");
  assert.equal(notices.note, "Retrying after a provider error.", "it keeps what it would say");

  app.paneVisible = true;
  app.willUpdate(new Map([["paneVisible", false]]));
  assert.deepEqual(port.shown, ["Retrying after a provider error."], "the pane that becomes visible shows the kept note");
  const posted = port.notice?.id;

  app.paneVisible = false;
  app.willUpdate(new Map([["paneVisible", true]]));
  assert.deepEqual(port.dismissed, [posted], "and the pane that hides takes its notice out of the slot");
  assert.equal(notices.note, "Retrying after a provider error.", "while keeping the words for when it is back");

  app.paneVisible = true;
  app.willUpdate(new Map([["paneVisible", false]]));
  assert.deepEqual(port.shown, ["Retrying after a provider error.", "Retrying after a provider error."], "back on screen, the kept note returns");
});

test("a pane hidden while the slot showed its note keeps the words that notice was displaced with", () => {
  // The real slot closes the notice a newer one takes the corner from, and tells its caller through `onClose` right
  // then: whichever pane the shell renders first, the one that is hidden must not lose what it kept.
  const surface = new ToastSurface({ addController: () => {}, removeController: () => {}, requestUpdate: () => {}, updateComplete: Promise.resolve(true) });
  /** The words in the slot right now: a fresh read, because `assert.equal` narrows the property it compares. */
  const showing = (): string | undefined => surface.notice?.message;
  const pane = (visible: boolean): Shell & Notices => {
    const app = shell();
    quiet(app);
    app.embeddedPane = true;
    app.paneToast = surface;
    app.paneVisible = visible;
    return app as Shell & Notices;
  };
  // A is drawn before B, which is the order Lit updates them in.
  const a = pane(false);
  const b = pane(true);
  a.showNote("Retrying after a provider error.", "warning");
  assert.equal(showing(), undefined, "the hidden pane posts nothing into the visible pane's slot");
  b.showNote("Moved repo.");
  assert.equal(showing(), "Moved repo.");

  // Switching to A: both panes take their new visibility in the same shell pass, then update in the order they are
  // drawn, so A posts its kept note while B is already hidden.
  a.paneVisible = true;
  b.paneVisible = false;
  a.willUpdate(new Map([["paneVisible", false]]));
  b.willUpdate(new Map([["paneVisible", true]]));
  assert.equal(showing(), "Retrying after a provider error.", "the pane that becomes visible shows the note it kept");
  assert.equal(b.note, "Moved repo.", "and the pane that just hid keeps the words its notice was displaced with");

  // Back to B: A withdraws the notice it showed, and B's kept words are shown again.
  a.paneVisible = false;
  b.paneVisible = true;
  a.willUpdate(new Map([["paneVisible", true]]));
  b.willUpdate(new Map([["paneVisible", false]]));
  assert.equal(showing(), "Moved repo.", "the note the hidden pane kept shows again");
});

test("a pane that leaves the page withdraws its note and does not bring it back on reconnect", () => {
  vi.stubGlobal("window", { clearTimeout: () => {}, clearInterval: () => {}, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal("document", { querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, removeEventListener: () => {} });
  const app = shell();
  const notices = quiet(app);
  const port = recordingToast();
  app.embeddedPane = true;
  app.paneToast = port;
  notices.showNote("Session ID copied.", "info");
  const posted = port.notice?.id;
  assert.deepEqual(port.shown, ["Session ID copied."]);

  app.disconnectedCallback();
  assert.deepEqual(port.dismissed, [posted], "the pane's note leaves the shell's slot with it");
  assert.equal(notices.note, "Session ID copied.", "the withdrawal leaves no notice in another page's corner, and nothing posts it again");
});

test("archiving a session leaves an outcome on screen: it waits behind the archive instead of being cleared", async () => {
  const app = shell();
  const notices = quiet(app);
  app.sessions.groups = [{ label: "", sessions: [session("s1", { title: "Plan" })] } as unknown as SessionGroup];
  // An outcome is on screen when the archive is confirmed.
  app.sessions.notify("Marked as read.");
  assert.equal(notices.toast.notice?.message, "Marked as read.");
  app.setSessionMetadata(session("s1", { title: "Plan" }), { archived: true }, "Session archived.");
  api.renameAnswers.shift()?.(session("s1", { title: "Plan", archived: true }));
  await settle();
  assert.equal(notices.toast.notice?.kind, "archive", "the archive with its undo holds the corner");
  const archive = notices.toast.notice?.id;
  assert.equal(notices.toast.notice?.message, "Archived “Plan”.");
  notices.toast.dismiss(archive);
  assert.equal(notices.toast.notice?.message, "Marked as read.", "and the outcome waited behind it instead of being cleared");
});

test("archiving with nothing else on screen leaves only the archive: no stale outcome comes back", async () => {
  const app = shell();
  const notices = quiet(app);
  app.sessions.groups = [{ label: "", sessions: [session("s1", { title: "Plan" })] } as unknown as SessionGroup];
  app.setSessionMetadata(session("s1", { title: "Plan" }), { archived: true }, "Session archived.");
  api.renameAnswers.shift()?.(session("s1", { title: "Plan", archived: true }));
  await settle();
  const archive = notices.toast.notice?.id;
  notices.toast.dismiss(archive);
  assert.equal(notices.toast.notice, undefined, "nothing waited behind the archive, so nothing follows it");
});

test("a launch submitted while the folder is inspected starts once the inspection answers", async () => {
  // Start session stays enabled while the folder's checkout is still being inspected, and the submit used to be
  // dropped in that window: the session never started. It waits for the inspection and starts with its answer.
  const app = shell();
  const internals = app as unknown as Record<string, unknown>;
  app.renderRoot = { querySelector: () => null };
  internals["refreshSessions"] = async () => {};
  internals["navigate"] = () => {};
  internals["withSessionPane"] = async () => {};
  app.launcher.open({ label: "repo", cwd: "/repo", workspaceMode: "worktree", baseRef: "release", sessions: [] } as unknown as SessionGroup);
  app.launcher.requestCheckout("/repo");
  assert.equal(app.launcher.checkoutLoading, true, "the folder's checkout is being inspected");
  const form = { isConnected: true } as unknown as HTMLFormElement;
  app.requestLaunch({ cwd: "/repo", prompt: "go" }, form);
  app.updated(new Map());
  assert.deepEqual(launchApi.created, [], "the inspection is still running, so nothing starts yet");

  launchApi.checkouts[0]!({ available: true, headBranch: "main", defaultBranch: "main", branches: ["main", "release"] });
  await settle();
  assert.equal(app.launcher.checkoutLoading, false);
  app.updated(new Map());
  assert.deepEqual(
    launchApi.created,
    [{ cwd: "/repo", thinking: "medium", worktree: true, baseRef: "release", initialPrompt: "go" }],
    "the submit starts with the checkout the inspection answered",
  );
  await settle();
  assert.equal(app.launching, false, "the started launch settled before the next submit");

  // The folder changed under a pending submit: it named /repo, and the inspection that answered was /elsewhere's.
  app.launcher.requestCheckout("/elsewhere");
  app.requestLaunch({ cwd: "/repo", prompt: "go" }, form);
  app.updated(new Map());
  assert.equal(launchApi.created.length, 1, "the second inspection is still running");
  launchApi.checkouts[1]!({ available: true, headBranch: "main", defaultBranch: "main", branches: ["main"] });
  await settle();
  app.updated(new Map());
  assert.equal(launchApi.created.length, 1, "a submit for a folder that is no longer inspected is dropped");
});

test("a launch hands the first prompt to the gateway and sends no copy of its own, while a goal still starts here", async () => {
  const app = shell();
  const internals = app as unknown as Record<string, unknown>;
  app.renderRoot = { querySelector: () => null };
  internals["refreshSessions"] = async () => {};
  internals["navigate"] = () => {};
  // The launched session's own pane runs the launch's follow-up, as the non-embedded app does.
  internals["withSessionPane"] = async (_session: unknown, action: (target: never) => void) => { action(app as never); };
  const sent: unknown[] = [];
  app.composer.send = ((text: string, attachments: unknown[]) => { sent.push([text, attachments]); }) as never;
  const goals: unknown[] = [];
  app.composer.changeGoal = ((...args: unknown[]) => { goals.push(args); }) as never;
  const shot = { name: "shot.png", kind: "image", mimeType: "image/png", size: 1, dataBase64: "aGk=", dataUrl: "data:," } as never;

  // A plain session's first prompt is the gateway's to send, so the launch carries it and its files.
  launchApi.creating = false;
  app.composer.attachments = [shot];
  app.launch({ cwd: "/repo", prompt: " go " });
  await settle();
  assert.deepEqual(launchApi.created, [{ cwd: "/repo", initialPrompt: "go", initialAttachments: [shot] }]);
  assert.deepEqual(sent, [], "the browser sends no second copy of the first prompt");
  assert.deepEqual(goals, []);
  assert.deepEqual(app.composer.launchRestore, { prompt: "go", attachments: [shot] }, "the launch keeps its prompt only to give it back");

  // A session that cannot start gives that prompt and its files back to the draft.
  app.composer.followStatus("error");
  await settle();
  assert.equal(app.composer.draft, "go", "the prompt is back in the composer");
  assert.deepEqual(app.composer.attachments, [shot], "with its files");
  assert.deepEqual(app.composer.launchRestore, undefined, "and nothing is left to give back");

  // A session whose runtime reaches idle is the gateway's to prompt: the browser's copy leaves and nothing is sent.
  launchApi.created = [];
  app.composer.setDraft("");
  app.composer.attachments = [];
  app.launch({ cwd: "/repo", prompt: " go again " });
  await settle();
  assert.deepEqual(app.composer.launchRestore, { prompt: "go again", attachments: [] }, "the second launch keeps its own prompt to give back");
  app.composer.followStatus("idle");
  assert.deepEqual(app.composer.launchRestore, undefined, "an idle runtime leaves nothing to give back");
  assert.equal(app.composer.draft, "", "and puts nothing back in the composer");
  assert.deepEqual(sent, [], "and sends no prompt either");

  // A goal is not a first prompt: the gateway is given none and the browser starts it once idle.
  launchApi.created = [];
  app.composer.attachments = [];
  app.launch({ cwd: "/repo", prompt: "/goal ship the release" });
  await settle();
  assert.deepEqual(launchApi.created, [{ cwd: "/repo" }], "the goal is not sent as a first prompt");
  assert.deepEqual(goals, [["start", "ship the release"]], "the browser starts the goal");
  assert.deepEqual(sent, [], "and sends no prompt either");
  assert.deepEqual(app.composer.launchRestore, undefined, "a goal keeps no prompt to restore");

  // The gateway checks the attachment list only when it sends the prompt, after the session exists, so a set the
  // prompt route would refuse is refused here: nothing is created and the form says why, with its files kept.
  launchApi.created = [];
  const notices = quiet(app);
  const oversize = [megabytes(9, "a.bin"), megabytes(9, "b.bin")];
  app.composer.attachments = oversize;
  app.launch({ cwd: "/repo", prompt: "go with too much" });
  await settle();
  assert.deepEqual(launchApi.created, [], "a launch the prompt route would refuse creates no session");
  assert.equal(notices.launchNote, "Attachments must be 16 MB or less in total. Larger files can go in the Files pane, which takes up to 2 GB each.", "the form says why");
  assert.equal(notices.launchNoteLevel, "error");
  assert.deepEqual(app.composer.attachments, oversize, "and the files stay in the form");
});

test("a session's address focuses the pane that already shows it instead of giving the focused pane a second view", () => {
  // Two panes showing different sessions; the address names the first while the second has focus, as a deep link,
  // Back or a reload can.
  const layout = splitSessionPane(singleSessionLayout("first"), "p1", "second", "right");
  const history = { state: { huiSessionLayout: layout }, pushState: () => {}, replaceState: () => {} };
  vi.stubGlobal("window", { location: { pathname: "/sessions/first", search: "", hash: "" }, history });
  const app = shell();
  app.syncFromLocation();
  assert.deepEqual(sessionPanes(app.work.layout!).map(({ sessionId }) => sessionId), ["first", "second"]);
  assert.equal(app.work.layout!.activePaneId, "p1");

  // The same route through navigation: the other pane's session takes focus there, keeping both views.
  app.navigate({ kind: "session", id: "second" });
  assert.deepEqual(sessionPanes(app.work.layout!).map(({ sessionId }) => sessionId), ["first", "second"]);
  assert.equal(app.work.layout!.activePaneId, "p2");
  // A session no pane shows still takes the focused pane's place.
  app.navigate({ kind: "session", id: "third" });
  assert.deepEqual(sessionPanes(app.work.layout!).map(({ sessionId }) => sessionId), ["first", "third"]);
  assert.equal(app.work.layout!.activePaneId, "p2");
});

test("Settings → Factory and the Factory page read the pipelines for the repository each group names", async () => {
  vi.stubGlobal("window", {
    location: { pathname: "/settings/factory", search: "", hash: "" },
    history: { state: {}, pushState: () => {}, replaceState: () => {} },
    addEventListener: () => {}, removeEventListener: () => {},
  });
  const app = shell();
  app.renderRoot = { querySelector: () => null };
  const internals = app as unknown as Record<string, unknown>;
  internals["loadSettingsData"] = () => {};
  app.control.settings = { ...app.control.settings, labs: { ...app.control.settings.labs, factory: true } };
  app.sessions.groups = [group("Factory", "/work/factory", "/repo"), group("Sandbox", "/sandbox-repo")];

  app.applyNavigation({ kind: "settings", page: "factory" });
  await settle();
  await settle();
  assert.deepEqual(factoryApi.pipelineQueries, [{}, { cwd: "/repo" }, { cwd: "/sandbox-repo" }],
    "Settings names every repository its groups use, after the global layers");

  // The Factory page reads the same layers, for the pipeline pickers reachable from it: the New Agent Lane modal and the
  // Send to Factory dialog list what these reads resolved, so a repository's own pipeline is offered there too.
  factoryApi.pipelineQueries = [];
  app.applyNavigation({ kind: "page", page: HUI_PAGES.find((page) => page.id === "factory")! });
  await settle();
  await settle();
  assert.deepEqual(factoryApi.pipelineQueries, [{}, { cwd: "/repo" }, { cwd: "/sandbox-repo" }],
    "the Factory page reads the global layers and every group repository");
  app.factory.stop();
});

test("a Factory screen entered before the session registry arrives reads its repositories once the groups land", async () => {
  // A fresh load of /settings/factory runs `syncFromLocation` before the session list, so the page's first read names the
  // global layers alone; the groups arriving read every repository they name, and a steady page reads none of it again.
  vi.stubGlobal("window", {
    location: { pathname: "/settings/factory", search: "", hash: "" },
    history: { state: {}, pushState: () => {}, replaceState: () => {} },
    addEventListener: () => {}, removeEventListener: () => {},
  });
  const app = shell();
  app.renderRoot = { querySelector: () => null };
  const internals = app as unknown as Record<string, unknown>;
  internals["loadSettingsData"] = () => {};
  app.control.settings = { ...app.control.settings, labs: { ...app.control.settings.labs, factory: true } };

  app.applyNavigation({ kind: "settings", page: "factory" });
  await settle();
  await settle();
  assert.deepEqual(factoryApi.pipelineQueries, [{}], "the page opens before any group is known");

  factoryApi.pipelineQueries = [];
  app.sessions.groups = [group("Factory", "/work/factory", "/repo")];
  app.willUpdate(new Map());
  await settle();
  await settle();
  assert.deepEqual(factoryApi.pipelineQueries, [{}, { cwd: "/repo" }], "the repository the group names is read as soon as it lands");

  factoryApi.pipelineQueries = [];
  app.willUpdate(new Map());
  await settle();
  assert.deepEqual(factoryApi.pipelineQueries, [], "a steady page reads nothing again");
  app.factory.stop();
});

test("Settings → Factory still lists the pipelines that resolved when one group's repository file is refused", async () => {
  vi.stubGlobal("window", {
    location: { pathname: "/settings/factory", search: "", hash: "" },
    history: { state: {}, pushState: () => {}, replaceState: () => {} },
    addEventListener: () => {}, removeEventListener: () => {},
  });
  const app = shell();
  app.renderRoot = { querySelector: () => null };
  const internals = app as unknown as Record<string, unknown>;
  internals["loadSettingsData"] = () => {};
  app.control.settings = { ...app.control.settings, labs: { ...app.control.settings.labs, factory: true } };
  app.sessions.groups = [group("Bad Repo", "/work/bad", "/bad-repo"), group("Other Repo", "/work/other", "/other-repo")];
  factoryApi.refusedRepo = "/bad-repo";
  factoryApi.layers = {
    "": [{ name: "default-sdlc", worktree: true, stages: [], source: "builtin" }],
    "/other-repo": [{ name: "other-flow", worktree: true, stages: [], source: "repo" }],
  };

  app.applyNavigation({ kind: "settings", page: "factory" });
  await settle();
  await settle();
  const sentence = '/bad-repo/.hui/factory.yaml: unknown key "typo_key" in stages[1]';
  assert.equal(app.factory.pipelinesError, "", "a repository's refusal is not the global layers' refusal");
  assert.deepEqual(app.factory.pipelineErrors, { "/bad-repo": sentence });
  assert.deepEqual(app.factory.pipelines.map((each) => each.name), ["default-sdlc", "other-flow"],
    "the reads that answered still fill the list beside the refusal");

  const props = app.factorySettingsProps();
  const page = text(renderFactorySettingsPage(props));
  assert.ok(page.includes("default-sdlc"), "the built-in pipeline is still drawn");
  assert.ok(page.includes("other-flow"), "and so is another repository's pipeline");
  assert.ok(page.includes(`Bad Repo · ${sentence}`), "the refusal names the repository's group and the gateway's sentence");
  assert.ok(!page.includes("No pipeline resolves yet"), "a refusal never passes for an empty list");
  app.factory.stop();
});

test("a Factory page in front while the Labs key is still off reads nothing, and reads once the key arrives", async () => {
  vi.stubGlobal("window", {
    location: { pathname: "/settings/factory", search: "", hash: "" },
    history: { state: {}, pushState: () => {}, replaceState: () => {} },
    addEventListener: () => {}, removeEventListener: () => {},
  });
  const app = shell();
  app.renderRoot = { querySelector: () => null };
  const internals = app as unknown as Record<string, unknown>;
  internals["loadSettingsData"] = () => {};
  app.control.settings = { ...app.control.settings, labs: { ...app.control.settings.labs, factory: false } };
  app.sessions.groups = [group("Factory", "/work/factory", "/repo")];

  app.applyNavigation({ kind: "settings", page: "factory" });
  await settle();
  app.willUpdate(new Map());
  await settle();
  assert.deepEqual(factoryApi.pipelineQueries, [], "a closed preview makes no Factory request");

  // Boot reads Settings after the page is already in front: the read the closed key skipped is not remembered as done.
  app.control.settings = { ...app.control.settings, labs: { ...app.control.settings.labs, factory: true } };
  app.willUpdate(new Map());
  await settle();
  await settle();
  assert.deepEqual(factoryApi.pipelineQueries, [{}, { cwd: "/repo" }], "the repositories are read as soon as the key is on");
  app.factory.stop();
});

test("Escape on the shell's frame closes the mobile drawer", () => {
  const app = shell();
  app.renderRoot = { querySelector: () => null };
  assert.equal(bindings(template(app.render(), 'class="shell app-shell')).get("@keydown"), closeDrawerOnEscape);
});

test("document-level Escape closes Settings or stops the running turn", () => {
  const app = shell();
  app.renderRoot = { querySelector: () => null };
  let closed = 0;
  app.closeSettings = () => { closed += 1; };
  app.settingsOpen = true;
  const event = escape();
  app.onGlobalKeyDown(event);
  assert.equal(closed, 1);
  assert.equal(event.defaultPrevented, true);

  const embedded = shell();
  embedded.renderRoot = { querySelector: () => null };
  let aborted = 0;
  embedded.composer.abort = () => { aborted += 1; };
  embedded.embeddedPane = true;
  embedded.conversation.select(session("s1"));
  embedded.conversation.streaming = true;
  const stop = escape();
  embedded.handleGlobalEscape(stop);
  assert.equal(aborted, 1);
  assert.equal(stop.defaultPrevented, true);
  embedded.conversation.stopping = true;
  embedded.handleGlobalEscape(escape());
  assert.equal(aborted, 1);
});

test("Escape and a back press close the same overlays, and only Escape stops the turn", () => {
  // A turn is not an overlay: the app that shows it keeps it running on a back press and stops it on Escape.
  const app = shell();
  app.renderRoot = { querySelector: () => null };
  app.embeddedPane = true;
  app.conversation.select(session("s1"));
  let aborted = 0;
  app.composer.abort = () => { aborted += 1; };
  app.conversation.streaming = true;
  assert.equal(app.handleSystemBack(), false, "a bare conversation has nothing for a press to close");
  assert.equal(aborted, 0, "a back press never stops a running turn");
  assert.equal(app.handleSystemBack(), false, "and again: nothing changed, so the press is still the shell's");
  assert.equal(aborted, 0);

  const stop = escape();
  app.handleGlobalEscape(stop);
  assert.equal(aborted, 1, "Escape still stops it");
  assert.equal(stop.defaultPrevented, true);

  let closed = 0;
  app.closeSettings = () => { closed += 1; };
  app.settingsOpen = true;
  app.conversation.streaming = false;
  assert.equal(app.handleSystemBack(), true, "back closes Settings, the way Escape does");
  assert.equal(closed, 1);

  // The side chat used to sit between Settings and the turn; it is a Work view now, and the test after this one proves a
  // shown Work pane is what a back press closes under Settings.
});

test("a dialog is the topmost thing either press closes, and only the one on top", () => {
  const app = shell();
  app.settingsOpen = true;
  app.closeSettings = () => { throw new Error("a dialog closed first"); };
  const closed: string[] = [];
  const dialog = (id: string, takesItself: boolean) => ({
    dispatchEvent: () => takesItself,
    close: () => closed.push(id),
  });
  // The last open dialog is the one on top: the press goes to it and nothing underneath it moves.
  vi.stubGlobal("document", { querySelector: () => null, querySelectorAll: () => [dialog("under", true), dialog("top", true)] });
  assert.equal(app.handleSystemBack(), true);
  assert.deepEqual(closed, ["top"]);

  // A dialog that answers its own `cancel` keeps its closing in flight.
  vi.stubGlobal("document", { querySelector: () => null, querySelectorAll: () => [dialog("self-closing", false)] });
  assert.equal(app.handleSystemBack(), true, "the press is still consumed");
  assert.deepEqual(closed, ["top"], "nothing else closes it on the page's behalf");
});

test("a back press on a phone closes the narrow drawer before it closes the pane", () => {
  const app = shell();
  app.conversation.select(session("s1"));
  app.work.narrow = true;
  app.work.narrowShown = true;
  const left: string[] = [];
  app.work.leave = () => { left.push("pane"); };
  const drawer = { dataset: { open: "true" } as DOMStringMap, querySelector: () => null } as unknown as HTMLElement;
  vi.stubGlobal("matchMedia", () => ({ matches: true }) as MediaQueryList);
  app.renderRoot = { querySelector: (selector: string) => (selector === '.sidebar[data-open="true"]' ? drawer : null) } as unknown as Shell["renderRoot"];
  assert.equal(app.handleSystemBack(), true);
  assert.equal(drawer.dataset.open, "false", "the drawer is what a back press closes first");
  assert.deepEqual(left, [], "the pane waits for the next press");
  app.renderRoot = { querySelector: () => null } as unknown as Shell["renderRoot"];
  assert.equal(app.handleSystemBack(), true);
  assert.deepEqual(left, ["pane"]);
});

test("embedded panes omit global monitors and delegate routing and Escape", () => {
  const app = shell();
  const started: string[] = [];
  app.sessions.start = () => started.push("sessions");
  app.scheduleUpdate = () => {};
  app.embeddedPane = true;
  vi.stubGlobal("window", { addEventListener: () => {} });
  app.connectedCallback();
  assert.deepEqual(started, []);

  const routed: string[] = [];
  app.onPaneNavigate = (id) => routed.push(id);
  app.navigate({ kind: "session", id: "s2" });
  assert.deepEqual(routed, ["s2"]);

  const host = shell();
  host.renderRoot = { querySelector: () => null };
  const delegated: KeyboardEvent[] = [];
  host.activePaneApp = () => ({ handleGlobalEscape: (event) => delegated.push(event) });
  host.conversation.select(session("s1"));
  const event = escape();
  host.onGlobalKeyDown(event);
  assert.deepEqual(delegated, [event]);

  app.paneMobileNav = true;
  app.paneActive = false;
  assert.equal(app.homeProps().mobileNavLayout, false);
  app.paneActive = true;
  assert.equal(app.homeProps().mobileNavLayout, true);
});

test("the narrow panel selector is the shared HUI picker, not a native select of the shell's", () => {
  const app = shell();
  app.conversation.select(session("s1"));
  app.work.layout = singleSessionLayout("s1");
  const multiplex = text(app.renderSessionMultiplex());
  assert.match(multiplex, /hui-panel-selector/u);
  assert.doesNotMatch(multiplex, /<select/u);
});

test("a group's default directory uses the themed combobox instead of a native datalist", () => {
  const app = shell();
  app.groupAction = { action: "defaults", group: { name: "Frontend", label: "Frontend", sessions: [] } };
  const dialog = text(app.renderGroupActionDialog());
  assert.match(dialog, /id=group-default-cwd [^>]*role="combobox"/u);
  assert.doesNotMatch(dialog, /<datalist/u);
});

test("the new group dialog asks for no Captain: HUI seeds one for every group that names a working directory", () => {
  const app = shell();
  app.groupAction = { action: "new" };
  const dialog = text(app.renderGroupActionDialog());
  assert.doesNotMatch(dialog, /Create a Chief of Staff|Create a Captain/u, "no control creates a Captain by hand");
  assert.doesNotMatch(dialog, /<input type="checkbox"/u, "and nothing to tick beside the group's own fields");
  assert.match(dialog, /New group/u);
});

test("a group's Captain field shows the Captain it has, with the button to open its chat", () => {
  const app = shell();
  const roster = app as unknown as { bots: { list: BotView[] } };
  roster.bots.list = [{ id: "bot-cap", handle: "captain", name: "Captain · Frontend", group: "Frontend", captain: true, status: "idle" } as unknown as BotView];
  app.groupAction = { action: "defaults", group: { name: "Frontend", label: "Frontend", sessions: [] } };
  const dialog = text(app.renderGroupActionDialog());
  assert.match(dialog, /group-action-dialog__captain-active[^>]*>Captain active: Captain · Frontend · idle/u);
  assert.match(dialog, />Open Captain</u, "the field opens the Captain's chat");
  assert.doesNotMatch(dialog, /Create a Captain|type="checkbox"/u);

  // A group without one is told so, and never offered a checkbox to make one: the gateway seeds it.
  roster.bots.list = [];
  const empty = text(app.renderGroupActionDialog());
  assert.match(empty, /This group has no Captain yet\. HUI creates one for every group that names a working directory/u);
  assert.doesNotMatch(empty, /Open Captain|Create a Captain/u);
});

test("a group's default connectors are switch rows that follow each global default", () => {
  const app = shell();
  const internal = app as unknown as {
    connectors: { connectors: ConnectorView[] };
    groupDefaultConnectors: Record<string, boolean>;
  };
  internal.connectors.connectors = [
    { id: "github", name: "GitHub", transport: "http", url: "https://api.githubcopilot.com/mcp/", defaultEnabled: false, state: "needs-auth" } as ConnectorView,
    { id: "datadog", name: "Datadog", transport: "http", url: "https://mcp.datadoghq.com/api/unstable/mcp-server/mcp", defaultEnabled: true, state: "connected" } as ConnectorView,
  ];
  app.groupAction = { action: "defaults", group: { name: "Frontend", label: "Frontend", sessions: [] } };

  const plain = text(app.renderGroupActionDialog());
  assert.match(plain, /hui-switch class="settings-toggle" label=Default connector GitHub for group/u);
  assert.match(plain, /hui-switch class="settings-toggle" label=Default connector Datadog for group/u);
  assert.match(plain, /Sign-in required · Global default: off/u);
  assert.match(plain, /Connected · Global default: on/u);
  assert.doesNotMatch(plain, /Reset default connectors/u, "no override, so there is nothing to reset");

  internal.groupDefaultConnectors = { github: true };
  const overridden = text(app.renderGroupActionDialog());
  assert.match(overridden, /Sign-in required · Group override · global default: off/u);
  assert.match(overridden, /aria-label="Reset default connectors"/u);
});

test("Configure default prefix opens Settings → Worktrees at the branch prefix", () => {
  const app = shell();
  const opened: unknown[] = [];
  (app as unknown as EventTarget).dispatchEvent = (event: Event) => {
    opened.push((event as CustomEvent).detail);
    return true;
  };
  app.homeProps().onOpenBranchPrefixSettings();
  assert.deepEqual(opened, [{ page: "worktrees", section: "branch-prefix" }]);
});

test("Continue without a prompt resumes the selected session; no rewind checkpoints are loaded", () => {
  const app = shell();
  app.conversation.select(session("s1"));
  app.continueRun();
  assert.deepEqual(api.calls, [["resumeSession", "s1"]]);
  assert.equal("loadSessionCheckpoints" in sessionsApi, false);
});

test("renaming the selected session sends only its new title", () => {
  const app = shell();
  app.conversation.select(session("s1", { title: "Old" }));
  app.renamingFor = "s1";
  app.rename("New");
  assert.deepEqual(api.calls, [["renameSession", "s1", { title: "New" }]]);
});

test("the composer editor follows its host: kept while it is the same, destroyed when a render replaces it", () => {
  const app = shell();
  let current: HTMLElement | null = null;
  /** A host as the render draws it: connected, and owned by this app. The one it replaces is gone from the document. */
  const host = (id: string) => {
    composers.byHost.set(id, {
      destroy: () => composers.destroyed.push(`destroy ${id}`),
      focus: () => {},
      caretAtEnd: () => {},
      control: { editable: () => true },
    } as unknown as import("./lib/composer/editor.ts").ComposerEditor);
    return { id, isConnected: true, closest: (selector: string) => selector === "hui-app" ? app : null } as unknown as HTMLElement;
  };
  app.renderRoot = { querySelector: (selector) => selector === "[data-composer-editor]" ? current : null };
  current = host("first");
  app.updated(new Map());
  assert.deepEqual(composers.destroyed, [], "the composer this render drew keeps its editor");
  app.updated(new Map());
  assert.deepEqual(composers.destroyed, [], "a render that reuses its host keeps the same editor");
  // A rewind, a route change or a closed pane hands back a new host: the one it replaced must not stay reachable from
  // its ProseMirror view, its listeners and its observers.
  const first = current;
  current = host("second");
  (first as unknown as { isConnected: boolean }).isConnected = false;
  app.updated(new Map());
  assert.deepEqual(composers.destroyed, ["destroy first"]);
  const second = current;
  current = null;
  (second as unknown as { isConnected: boolean }).isConnected = false;
  app.updated(new Map());
  assert.deepEqual(composers.destroyed, ["destroy first", "destroy second"]);

  // Leaving the page releases the one it still holds.
  current = host("last");
  app.updated(new Map());
  vi.stubGlobal("window", { clearTimeout: () => {}, clearInterval: () => {}, addEventListener: () => {}, removeEventListener: () => {} });
  vi.stubGlobal("document", { querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, removeEventListener: () => {} });
  app.disconnectedCallback();
  assert.deepEqual(composers.destroyed.slice(2), ["destroy last"]);
});

test("showing earlier rows preserves the retained row's fractional position, including native scroll anchoring", async () => {
  for (const nativeAdjustment of [0, 239.375]) {
    let insertedHeight = 0;
    class Scroller {
      scrollTop = 14.25;
      get scrollHeight() { return Math.round(1000.125 + insertedHeight); }
      querySelector() { return row; }
    }
    const scroller = new Scroller();
    const row = { querySelector: () => null, getBoundingClientRect: () => ({ top: 152.375 + insertedHeight - scroller.scrollTop }) };
    vi.stubGlobal("HTMLElement", Scroller);
    const app = shell();
    app.renderRoot = { querySelector: () => scroller };
    let finishUpdate!: (value: boolean) => void;
    Object.defineProperty(app, "updateComplete", { value: new Promise<boolean>((resolve) => { finishUpdate = resolve; }) });
    const before = row.getBoundingClientRect().top;
    const expanding = app.showEarlierRows(0);
    assert.equal(app.autoFollow, false);
    assert.equal(app.transcriptWindowStart, 0);
    assert.equal(scroller.scrollTop, 14.25);
    insertedHeight = 239.375;
    scroller.scrollTop += nativeAdjustment;
    finishUpdate(true);
    await expanding;
    assert.equal(row.getBoundingClientRect().top, before);
    assert.equal(scroller.scrollTop, 253.625);
  }
});

test("showing earlier rows chooses the closest position within the retained pixel when an engine quantizes scroll offsets", async () => {
  const cases = [
    { quantize: Math.trunc, height: 169.6875, offset: 170 },
    // Offset 169 is closer but moves 121.3125 to 121.5, crossing the rendered pixel.
    { quantize: Math.round, height: 169.1875, offset: 170 },
    { quantize: (value: number) => Math.round(value * 4) / 4, height: 169.1875, offset: 169.25 },
    { quantize: (value: number) => Math.trunc(value * 2) / 2, height: 169.875, offset: 170 },
    // A scaled integer engine can return a non-integral floating-point readback.
    { quantize: (value: number) => Math.trunc(value) * (1 - Number.EPSILON), height: 169.6875, offset: 170 * (1 - Number.EPSILON) },
    { quantize: (value: number) => Math.trunc(value * 64) / 64, height: 169.7, offset: 169.703125 },
  ];
  for (const { quantize, height, offset } of cases) {
    let insertedHeight = 0;
    let geometryReads = 0;
    class Scroller {
      #scrollTop = 0;
      scrollHeight = 2000;
      clientHeight = 600;
      get scrollTop() { return this.#scrollTop; }
      set scrollTop(value: number) { this.#scrollTop = quantize(value); }
      querySelector() { return row; }
    }
    const scroller = new Scroller();
    const row = {
      querySelector: () => null,
      getBoundingClientRect: () => { geometryReads++; return { top: 121.3125 + insertedHeight - scroller.scrollTop }; },
    };
    vi.stubGlobal("HTMLElement", Scroller);
    const app = shell();
    app.renderRoot = { querySelector: () => scroller };
    Object.defineProperty(app, "updateComplete", { get: () => { insertedHeight = height; return Promise.resolve(true); } });
    await app.showEarlierRows(0);
    const after = row.getBoundingClientRect().top;
    assert.equal(Math.round(after), Math.round(121.3125));
    assert.equal(scroller.scrollTop, offset);
    assert.equal(after, 121.3125 + height - offset);
    assert.ok(geometryReads <= 8, `quantized correction read geometry ${geometryReads} times`);
  }
});

test("showing earlier rows preserves the rendered pixel when the nearest attainable offset crosses its boundary", async () => {
  for (const { quantize, top, height, offset, after } of [
    { quantize: Math.trunc, top: 138.484375, height: 170.078125, offset: 171, after: 137.5625 },
    { quantize: (value: number) => Math.trunc(value * 4) / 4, top: 138.484375, height: 170.078125, offset: 170.25, after: 138.3125 },
    { quantize: Math.round, top: 138.515625, height: 169.875, offset: 169, after: 139.390625 },
    { quantize: Math.round, top: 138.5, height: 169.5, offset: 169, after: 139 },
  ]) {
    let insertedHeight = 0;
    let geometryReads = 0;
    class Scroller {
      #scrollTop = 0;
      scrollHeight = 2000;
      get scrollTop() { return this.#scrollTop; }
      set scrollTop(value: number) { this.#scrollTop = quantize(value); }
      querySelector() { return row; }
    }
    const scroller = new Scroller();
    const content = {
      getClientRects: () => [{}],
      getBoundingClientRect: () => { geometryReads++; return { top: top + insertedHeight - scroller.scrollTop }; },
    };
    const row = { querySelector: () => content };
    vi.stubGlobal("HTMLElement", Scroller);
    const app = shell();
    app.renderRoot = { querySelector: () => scroller };
    Object.defineProperty(app, "updateComplete", { get: () => { insertedHeight = height; return Promise.resolve(true); } });
    await app.showEarlierRows(0);
    const actual = content.getBoundingClientRect().top;
    assert.equal(Math.round(actual), Math.round(top));
    assert.equal(actual, after);
    assert.equal(scroller.scrollTop, offset);
    assert.ok(geometryReads <= 8, `pixel-preserving correction read geometry ${geometryReads} times`);
  }
});

test("showing earlier rows falls back to the closest measured position when the original pixel is unattainable", async () => {
  let insertedHeight = 0;
  let geometryReads = 0;
  class Scroller {
    #scrollTop = 0;
    scrollHeight = 2000;
    get scrollTop() { return this.#scrollTop; }
    set scrollTop(value: number) { this.#scrollTop = Math.trunc(value / 2) * 2; }
    querySelector() { return row; }
  }
  const scroller = new Scroller();
  const content = {
    getClientRects: () => [{}],
    getBoundingClientRect: () => { geometryReads++; return { top: 138.484375 + insertedHeight - scroller.scrollTop }; },
  };
  const row = { querySelector: () => content };
  vi.stubGlobal("HTMLElement", Scroller);
  const app = shell();
  app.renderRoot = { querySelector: () => scroller };
  Object.defineProperty(app, "updateComplete", { get: () => { insertedHeight = 170.078125; return Promise.resolve(true); } });
  await app.showEarlierRows(0);
  assert.equal(scroller.scrollTop, 170);
  assert.equal(content.getBoundingClientRect().top, 138.5625);
  assert.equal(Math.round(content.getBoundingClientRect().top), 139);
  assert.ok(geometryReads <= 8, `fallback correction read geometry ${geometryReads} times`);
});

test("showing earlier rows preserves retained text when the group's internal offset changes", async () => {
  let inserted = false;
  class Scroller {
    scrollTop = 0;
    querySelector() { return row; }
  }
  const scroller = new Scroller();
  const content = { getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 138.3125 + (inserted ? 170.25 : 0) - scroller.scrollTop }) };
  const row = {
    querySelector: () => content,
    getBoundingClientRect: () => ({ top: 121.3125 + (inserted ? 169.6875 : 0) - scroller.scrollTop }),
  };
  vi.stubGlobal("HTMLElement", Scroller);
  const app = shell();
  app.renderRoot = { querySelector: () => scroller };
  Object.defineProperty(app, "updateComplete", { get: () => { inserted = true; return Promise.resolve(true); } });
  await app.showEarlierRows(0);
  assert.equal(content.getBoundingClientRect().top, 138.3125);
  assert.equal(scroller.scrollTop, 170.25);
});

test("showing earlier rows reads the native-anchored offset after the layout that applies it", async () => {
  let inserted = false;
  let pendingAnchor = false;
  class Scroller {
    scrollTop = 0;
    querySelector() { return row; }
  }
  const scroller = new Scroller();
  const row = {
    querySelector: () => null,
    getBoundingClientRect: () => {
      if (pendingAnchor) { scroller.scrollTop += 239.375; pendingAnchor = false; }
      return { top: 138.3125 + (inserted ? 239.375 : 0) - scroller.scrollTop };
    },
  };
  vi.stubGlobal("HTMLElement", Scroller);
  const app = shell();
  app.renderRoot = { querySelector: () => scroller };
  Object.defineProperty(app, "updateComplete", { get: () => { inserted = pendingAnchor = true; return Promise.resolve(true); } });
  await app.showEarlierRows(0);
  assert.equal(row.getBoundingClientRect().top, 138.3125);
  assert.equal(scroller.scrollTop, 239.375);
});

test("showing earlier rows falls back to the visible row when its text is folded", async () => {
  let inserted = false;
  class Scroller {
    scrollTop = 0;
    querySelector() { return row; }
  }
  const scroller = new Scroller();
  const row = {
    querySelector: () => ({ getClientRects: () => [], getBoundingClientRect: () => ({ top: 0 }) }),
    getBoundingClientRect: () => ({ top: 138.3125 + (inserted ? 239.375 : 0) - scroller.scrollTop }),
  };
  vi.stubGlobal("HTMLElement", Scroller);
  const app = shell();
  app.renderRoot = { querySelector: () => scroller };
  Object.defineProperty(app, "updateComplete", { get: () => { inserted = true; return Promise.resolve(true); } });
  await app.showEarlierRows(0);
  assert.equal(row.getBoundingClientRect().top, 138.3125);
});

test("showing earlier rows measures the attainable fractional edge instead of rounding the maximum down", async () => {
  let inserted = false;
  class Scroller {
    #scrollTop = 0;
    scrollHeight = 2000;
    clientHeight = 600;
    get scrollTop() { return this.#scrollTop; }
    set scrollTop(value: number) { this.#scrollTop = Math.min(1400.375, Math.trunc(value * 4) / 4); }
    querySelector() { return row; }
  }
  const scroller = new Scroller();
  const row = {
    querySelector: () => null,
    getBoundingClientRect: () => ({ top: 138.3125 + (inserted ? 1400.2 : 0) - scroller.scrollTop }),
  };
  vi.stubGlobal("HTMLElement", Scroller);
  const app = shell();
  app.renderRoot = { querySelector: () => scroller };
  Object.defineProperty(app, "updateComplete", { get: () => { inserted = true; return Promise.resolve(true); } });
  await app.showEarlierRows(0);
  assert.equal(scroller.scrollTop, 1400.25);
});

test("the thread follows the live compaction divider like new transcript rows", () => {
  const app = shell();
  let follows = 0;
  app.scrollToBottom = () => { follows += 1; };
  app.renderRoot = { querySelector: () => null };
  app.updated(new Map());
  const settled = follows;
  app.updated(new Map());
  assert.equal(follows, settled);
  app.conversation.compaction = { status: "running" } as unknown as RuntimeCompaction;
  app.updated(new Map());
  assert.equal(follows, settled + 1);
  app.autoFollow = false;
  app.conversation.compaction = undefined;
  app.updated(new Map());
  assert.equal(follows, settled + 1);
});

test("the thread follows a question that arrives as its last row, unless the operator scrolled away", () => {
  const app = shell();
  let follows = 0;
  app.paneVisible = false;
  app.embeddedPane = true;
  app.scrollToBottom = () => { follows += 1; };
  app.renderRoot = { querySelector: () => null };
  app.updated(new Map());
  const settled = follows;
  app.conversation.question = { id: "q", method: "input", title: "Name?" } as unknown as RuntimeQuestion;
  app.updated(new Map());
  assert.equal(follows, settled + 1);
  // Reading earlier context keeps the reader where they are.
  app.autoFollow = false;
  app.conversation.question = { id: "q2", method: "input", title: "Email?" } as unknown as RuntimeQuestion;
  app.updated(new Map());
  assert.equal(follows, settled + 1);
});

test("an idle conversation redraws for its clocks every 30 seconds, and every 3 while a subagent runs", () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", { querySelector: () => null, hidden: false });
  const app = shell() as Shell & { firstUpdated: () => void; requestUpdate: () => void };
  app.embeddedPane = true;
  app.composer.switchDraft = () => {};
  app.composer.refreshDraftIndicators = () => {};
  app.conversation.transcript = [{ kind: "message", id: "m1", role: "user", text: "hello" }];
  let redraws = 0;
  app.requestUpdate = () => { redraws += 1; };
  try {
    app.firstUpdated();
    vi.advanceTimersByTime(60_000);
    assert.equal(redraws, 2);
    app.conversation.subagents = [{ taskId: "t1", status: "running" } as ConversationController["subagents"][number]];
    redraws = 0;
    vi.advanceTimersByTime(30_000);
    assert.equal(redraws, 10);
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

test("the main app's bot roster redraws for its clock every 30 seconds", () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", { querySelector: () => null, hidden: false });
  const app = shell() as unknown as Record<string, unknown> & Shell & { firstUpdated: () => void; requestUpdate: () => void };
  const stub = (target: unknown, ...names: string[]) => { for (const name of names) (target as Record<string, unknown>)[name] = async () => {}; };
  stub(app, "refreshSessions", "loadLaunchPreferences");
  stub(app["control"], "refreshPower", "loadPreviews");
  stub(app["launcher"], "loadWorkers");
  stub(app.composer, "switchDraft", "refreshDraftIndicators");
  (app["bots"] as { tab: string }).tab = "bots";
  let redraws = 0;
  app.requestUpdate = () => { redraws += 1; };
  try {
    app.firstUpdated();
    vi.advanceTimersByTime(60_000);
    assert.equal(redraws, 2);
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

test("a live turn's activity clock redraws once a second and stops the moment the turn settles", () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", { querySelector: () => null, hidden: false, title: "", addEventListener: () => {}, removeEventListener: () => {} });
  const app = shell() as Shell & { firstUpdated: () => void; requestUpdate: () => void; disconnectedCallback: () => void };
  app.embeddedPane = true;
  app.renderRoot = { querySelector: () => null };
  const stub = (target: unknown, ...names: string[]) => { for (const name of names) (target as Record<string, unknown>)[name] = async () => {}; };
  stub(app, "refreshSessions", "loadLaunchPreferences", "flushPendingLaunch");
  stub(app["control"], "refreshPower", "loadPreviews");
  stub(app["launcher"], "loadWorkers");
  stub(app.composer, "switchDraft", "refreshDraftIndicators");
  // Every interval the page creates, in the order it asks for them, behind the fake clock the test advances.
  const delays: number[] = [];
  const realSetInterval = globalThis.setInterval;
  globalThis.setInterval = ((handler: () => void, ms?: number) => {
    delays.push(ms ?? 0);
    return realSetInterval(handler, ms);
  }) as typeof setInterval;
  let redraws = 0;
  app.requestUpdate = () => { redraws += 1; };
  try {
    app.firstUpdated();
    // No turn is live: the 3 s poll is the only interval, so three seconds draw nothing and no clock exists.
    assert.deepEqual(delays, [3_000]);
    vi.advanceTimersByTime(3_000);
    assert.equal(redraws, 0);

    app.conversation.streaming = true;
    app.updated(new Map());
    assert.deepEqual(delays, [3_000, 1_000], "one 1 s clock joins the live turn");
    redraws = 0;
    vi.advanceTimersByTime(3_000);
    assert.equal(redraws, 3, "the clock redraws once per second, no more");

    app.conversation.streaming = false;
    app.updated(new Map());
    redraws = 0;
    vi.advanceTimersByTime(10_000);
    assert.equal(redraws, 0, "a settled turn keeps no clock");
    assert.equal(delays.length, 2, "settling created no further interval");
  } finally {
    globalThis.setInterval = realSetInterval;
    app.conversation.streaming = false;
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

test("a live turn's clock exists only while its chat is on screen, and returns once", () => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("document", { querySelector: () => null, hidden: false, title: "", addEventListener: () => {}, removeEventListener: () => {} });
  const app = shell() as Shell & { firstUpdated: () => void; requestUpdate: () => void };
  app.embeddedPane = true;
  app.renderRoot = { querySelector: () => null };
  const stub = (target: unknown, ...names: string[]) => { for (const name of names) (target as Record<string, unknown>)[name] = async () => {}; };
  stub(app, "refreshSessions", "loadLaunchPreferences", "flushPendingLaunch");
  stub(app["control"], "refreshPower", "loadPreviews");
  stub(app["launcher"], "loadWorkers");
  stub(app.composer, "switchDraft", "refreshDraftIndicators");
  const realSetInterval = globalThis.setInterval;
  let clocks = 0;
  globalThis.setInterval = ((handler: () => void, ms?: number) => {
    if (ms === 1_000) clocks += 1;
    return realSetInterval(handler, ms);
  }) as typeof setInterval;
  let redraws = 0;
  app.requestUpdate = () => { redraws += 1; };
  // The route the shell is drawing: Bots, Sessions and Settings own no chat, so they own no clock.
  const nav = app as unknown as { view: string };
  try {
    app.firstUpdated();
    app.conversation.streaming = true;
    nav.view = "home";
    app.updated(new Map());
    assert.equal(clocks, 1, "the chat on screen starts one clock");
    redraws = 0;
    vi.advanceTimersByTime(2_000);
    assert.equal(redraws, 2);

    // Leaving the chat stops it: ten seconds away draw nothing at all.
    nav.view = "bot";
    app.updated(new Map());
    redraws = 0;
    vi.advanceTimersByTime(10_000);
    assert.equal(redraws, 0, "no clock runs for a chat that is not on screen");

    // Coming back to the chat while the same turn still runs brings back exactly one clock, never a second.
    nav.view = "home";
    app.updated(new Map());
    app.updated(new Map());
    assert.equal(clocks, 2, "the returning chat reuses its one clock");
    redraws = 0;
    vi.advanceTimersByTime(3_000);
    assert.equal(redraws, 3, "and draws once per second, not twice");
  } finally {
    globalThis.setInterval = realSetInterval;
    app.conversation.streaming = false;
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

/** A hui-app whose microphone and composer editor are fakes: what its composers draw, and what the editor was asked. */
async function dictatingApp() {
  const microphone = fakeMicrophone();
  dictationApi.microphone = microphone;
  const app = shell();
  const edits: string[] = [];
  const host = { id: "composer", isConnected: true, closest: () => app };
  app.renderRoot = { querySelector: (selector: string) => selector === "[data-composer-editor]" ? host : null };
  composers.byHost.set("composer", {
    destroy: () => {},
    focus: () => { edits.push("focus"); },
    setMarkdown: () => {},
    control: {
      text: () => "Please", selection: () => ({ start: 6, end: 6 }),
      replaceRange: (from: number, to: number, insert: string, caret: number) => { edits.push(`replace ${from}-${to} ${JSON.stringify(insert)} caret ${caret}`); },
    },
  } as unknown as { destroy: () => void });
  await settle();
  const dictation = () => app.homeProps().dictation!;
  return { app, host, microphone, edits, dictation };
}

test("holding the microphone inserts what the gateway heard at the caret, focuses the composer and sends nothing", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const { app, edits, microphone, dictation } = await dictatingApp();
    assert.equal(dictation().state.enabled, true, "the gateway can transcribe");
    dictation().press();
    await settle();
    assert.equal(dictation().state.phase, "recording");
    // A real microphone has delivered its first audio frame by the time the operator lets go.
    microphone.engines()[0]!.emit(4);
    vi.setSystemTime(Date.now() + 1_000);
    dictation().release();
    await settle();
    assert.equal(dictation().state.phase, "idle");
    assert.deepEqual(edits, ['replace 6-6 " turn the dictation on" caret 28', "focus"], "one leading space, the caret after it, then the composer takes focus");
    assert.deepEqual([launchApi.created, api.calls], [[], []], "nothing started a session or sent a prompt");
    assert.equal(app.composer.attachments.length, 0);
  } finally {
    vi.useRealTimers();
  }
});

test("sending a prompt, starting a session or leaving the composer drops a dictation in flight", async () => {
  const { app, host, microphone, edits, dictation } = await dictatingApp();
  app.updated(new Map());
  dictation().press();
  await settle();
  assert.equal(dictation().state.phase, "recording");
  app.homeProps().onSendPrompt("hello", [], "prompt");
  assert.equal(dictation().state.phase, "idle", "a send ends the recording");
  assert.deepEqual(microphone.tracks.map((track) => track.stopped), [1], "and lets go of the microphone");

  dictation().press();
  await settle();
  assert.equal(dictation().state.phase, "recording");
  app.launch({ cwd: "/repo", prompt: "go" });
  assert.equal(dictation().state.phase, "idle", "so does starting a session");
  assert.deepEqual(microphone.tracks.map((track) => track.stopped), [1, 1]);

  dictation().press();
  await settle();
  assert.equal(dictation().state.phase, "recording");
  host.isConnected = false;
  app.renderRoot = { querySelector: () => null };
  app.updated(new Map());
  assert.equal(dictation().state.phase, "idle", "a route with no composer drops it too");
  assert.deepEqual(edits, [], "none of them inserted anything");
  await settle();
});

test("a conversation's composer offers the live call, and what the operator types while it runs reaches the call, not the chat", async () => {
  const app = shell() as unknown as Shell & {
    voice: { call: { bot: { kind: string; id: string; sessionId: string; name: string }; state: Record<string, unknown>; minimized: boolean } | undefined; say: (text: string) => boolean; startCall: (target: unknown) => boolean; expand: () => void };
    liveVoiceProps: () => HomeProps["liveVoice"];
    composerProps: () => HomeProps;
    composer: { draft: string; setDraft: (text: string) => void; attachments: unknown[] };
  };
  app.conversation.selected = session("s1", { title: "Fix the parser" });
  await settle();

  // No call yet: the button is there and starts one for this conversation, by its own title.
  const started: unknown[] = [];
  app.voice.startCall = (target: unknown) => { started.push(target); return true; };
  assert.equal(app.liveVoiceProps()?.state, "idle");
  assert.equal(app.liveVoiceProps()?.reason, undefined);
  (app.liveVoiceProps() as { press: () => void }).press();
  assert.deepEqual(started, [{ kind: "session", id: "s1", sessionId: "s1", name: "Fix the parser" }]);
  assert.deepEqual(api.calls, [], "the composer places the call through the controller, never a second transport of its own");

  // A call for this conversation is up: the button returns to it, and a send reaches the model instead of a prompt.
  const said: string[] = [];
  app.voice.call = { bot: { kind: "session", id: "s1", sessionId: "s1", name: "Fix the parser" }, state: { phase: "listening" }, minimized: true };
  app.voice.say = (text: string) => { said.push(text); return true; };
  const expanded: number[] = [];
  app.voice.expand = () => { expanded.push(1); };
  const live = app.liveVoiceProps() as { state: string; press: () => void };
  assert.equal(live.state, "live");
  live.press();
  assert.equal(expanded.length, 1, "Return opens the call that is up");

  app.composer.setDraft("look at the third one");
  app.composer.attachments = [{ name: "shot.png", kind: "image", mimeType: "image/png", size: 1, dataUrl: "data:," } as never];
  app.composerProps().onSendPrompt("look at the third one", app.composer.attachments, "prompt");
  await settle();
  assert.deepEqual(said, ["look at the third one"], "the typed words went to the live model");
  assert.equal(app.composer.draft, "", "and the composer cleared");
  assert.deepEqual(app.composer.attachments, [], "with the draft's attachments");
  assert.deepEqual(api.calls, [], "nothing was sent as a prompt on top");

  // Another conversation's call, or none, leaves the send exactly as it was.
  app.voice.call = { bot: { kind: "session", id: "other", sessionId: "s2", name: "Elsewhere" }, state: { phase: "listening" }, minimized: true };
  app["composer"].draft = "a normal prompt";
  app.composerProps().onSendPrompt("a normal prompt", [], "prompt");
  await settle();
  assert.deepEqual(said, ["look at the third one"], "not this conversation's call");
});

test("an embedded chat pane reports its model to the shell, which hands the Work pane one object per session", () => {
  const host = shell();
  host.conversation.select(session("s1"));
  host.work.layout = singleSessionLayout("s1");

  // The chat pane runs its own conversation controller: it tells the shell when the provider or the name changed.
  const opus = { provider: "anthropic", name: "Opus 4.5", thinkingLevels: ["low", "high"] } as RuntimeModel;
  const chat = shell();
  chat.embeddedPane = true;
  chat.paneSessionId = "s1";
  chat.renderRoot = { querySelector: () => null };
  const sent: CustomEvent[] = [];
  (chat as unknown as EventTarget).dispatchEvent = (event: Event) => {
    if (event.type === "hui-pane-model") sent.push(event as CustomEvent);
    return true;
  };
  chat.conversation.currentModel = opus;
  chat.updated(new Map());
  assert.equal(sent.length, 1, "the pane reports its model once it has one");
  assert.deepEqual(sent[0]!.detail, { sessionId: "s1", model: { provider: "anthropic", name: "Opus 4.5" } });
  // Every snapshot hands over a fresh object: the same provider and name is not a change.
  chat.conversation.currentModel = { ...opus };
  chat.updated(new Map());
  assert.equal(sent.length, 1, "a new snapshot of the same model stays quiet");

  let redraws = 0;
  host.requestUpdate = () => { redraws += 1; };
  host.onPaneModel(sent[0]!);
  const first = host.workViewModel();
  assert.deepEqual(first, { provider: "anthropic", name: "Opus 4.5" }, "the shell holds the provider and the name alone");
  assert.equal(redraws, 1);
  host.onPaneModel(Object.assign(new Event("hui-pane-model"), { detail: sent[0]!.detail }));
  assert.equal(redraws, 1, "a repeated model does not redraw the Work pane");
  assert.equal(host.workViewModel(), first, "and the Work pane is handed the very same object");

  chat.conversation.currentModel = { provider: "openai", name: "GPT-5", thinkingLevels: ["low"] } as RuntimeModel;
  chat.updated(new Map());
  assert.equal(sent.length, 2, "a different model is reported");
  host.onPaneModel(sent[1]!);
  assert.equal(redraws, 2);
  assert.deepEqual(host.workViewModel(), { provider: "openai", name: "GPT-5" });
  assert.notEqual(host.workViewModel(), first, "the Work pane redraws with the new model");
});
