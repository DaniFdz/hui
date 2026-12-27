/**
 * The root application element, also reused as the embedded chat pane inside splits and bot views. As the shell it
 * owns the route and the layout, hands each feature's state to its controller in `controllers/` (the open
 * conversation, the composer, sessions, bots, task suggestions and their Jira dialogs, settings, automation,
 * updates, launch and the work layout)
 * and passes props to the view render functions. It also owns the page's one notice: its own `ToastSurface` is created
 * lazily and drawn here, every embedded pane is handed this app's port (`paneToast`) so a pane's note, archive and
 * action outcome wait in the same slot, a hidden pane keeps its chat note and shows it when its pane is visible again
 * while a pane that leaves withdraws it and does not bring it back on reconnect, and the launch form's failures stay
 * in its own callout. Durable state lives behind the gateway's `/__hui/` routes; the shell and its controllers mirror
 * it and send requests through `api/`, never reading files or running processes.
 */
import { renderPicker } from "./views/settings-picker.ts";
import { renderDirectoryPicker } from "./views/directory-picker.ts";
import { renderSessionPane } from "./views/session-pane.ts";
import { sessionTreeIds } from "./lib/session/tree.ts";
import { forgetConversation } from "./lib/session/offline-store.ts";
import { isSubagentActive, latestSubagentBatch } from "./lib/subagent-activity.ts";
import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import type { QuestionnaireCard } from "./components/questionnaire-card.ts";
import { ToastRelay, ToastSurface, type ToastPort } from "./components/ui-sdk/toast.ts";
import { keyed } from "lit/directives/keyed.js";
import { property, state } from "lit/decorators.js";
import { HuiElement } from "./lit/hui-element.ts";
import {
  abortSession,
  createSession,
  createSessionGroup,
  reorderSessionGroups,
  deleteSession,
  deleteSessionGroup,
  loadGitCheckout,
  renameSession,
  resumeSession,
  sendRecoveryAction,
  sendPrompt,
  subscribeSession,
  setSessionConnectors,
  updateSessionGroup,
  type Attachment,
  type AutonomousMode,
  type GroupSupervisorMode,
  type RuntimeEvent,
  type RuntimeCompaction,
  type RuntimeQuestion,
  type SessionGroup,
  type SessionRecoveryRequest,
  type SessionStatus,
  type SessionStatusUpdate,
  type SessionView,
  type TranscriptItem,
  type GitCheckoutInfo,
  type WorktreeProgress,
} from "./api/sessions.ts";
import { sessionCopiedNotice, sessionGroupLabel, transcriptAsMarkdown } from "./lib/session/sessions.ts";
import { resolveLaunchModel } from "./lib/model-selection.ts";
import { draftSendAction, parseUpdateCommand, skillCommands } from "./lib/composer/slash-commands.ts";
import { attachmentRefusal } from "./lib/attachments.ts";
import { isListFilterShortcut } from "./components/list-filter.ts";
import { withLiveChats, withoutBotSessions, type BotView } from "./lib/bots/bots.ts";
import { withSelectedFactorySession, withoutFactorySessions } from "./lib/factory/sessions.ts";
import { createStaffChief } from "./api/staff.ts";
import { isBotSettingsShortcut, type BotPanelView, type SidebarTab } from "./lib/bots/roster.ts";
import { JiraDialogsController } from "./controllers/jira-dialogs-controller.ts";
import { SuggestionController } from "./controllers/suggestion-controller.ts";
import { WatcherController } from "./controllers/watcher-controller.ts";
import { LaunchController } from "./controllers/launch-controller.ts";
import { SessionsController } from "./controllers/sessions-controller.ts";
import { ConversationController } from "./controllers/conversation-controller.ts";
import { ComposerController } from "./controllers/composer-controller.ts";
import { VoiceModeController } from "./controllers/voice-mode-controller.ts";
import { WorkLayoutController } from "./controllers/work-layout-controller.ts";
import { BotsController } from "./controllers/bots-controller.ts";
import { BotFactsController } from "./controllers/bot-facts-controller.ts";
import { BotUsageController } from "./controllers/bot-usage-controller.ts";
import { BotToolsController } from "./controllers/bot-tools-controller.ts";
import { BotTriggersController } from "./controllers/bot-triggers-controller.ts";
import { renderBotArchiveDialog, renderBotDeleteDialog, renderBotPanel, renderBotPlaceholder, renderBotsBoard } from "./views/bots.ts";
import type { RunStatusProps } from "./views/chat/run-status.ts";
import { runStatus, runStatusIndicator } from "./lib/chat/run-status.ts";
import { renderBotExportDialog, renderBotImportDialog } from "./views/bot-import.ts";
import { BotImportController } from "./controllers/bot-import-controller.ts";
import { renderUpdateDialog } from "./views/update-dialog.ts";
import { renderGatewayDialog } from "./views/gateway-dialog.ts";
import { renderUpdateNotice } from "./views/update-notice.ts";
import type { PowerNoticeProps } from "./views/power-notice.ts";
import { renderAppLinkNotice } from "./views/app-link-notice.ts";
import { childSessionsByParent, customGroupOrder, mergeChildAndStartedSessions, moveGroupLabel, readSidebarSessionOptions, startedSessionsByBot, writeSidebarSessionOptions, type SidebarSessionOptions } from "./lib/session/sidebar-sessions.ts";
import { botWorkQueues, EMPTY_WORK_QUEUE, type WorkQueue } from "./lib/bots/work-queue.ts";
import { buildBotsBoard, type BotsBoard } from "./lib/bots/board.ts";
import { composerEditorFor, type ComposerEditor } from "./lib/composer/editor.ts";
import { shareSeedFromSearch } from "./lib/composer/share-seed.ts";
import {
  deleteComposerDraft,
  mergeComposerDraft,
  NEW_SESSION_DRAFT_KEY,
  readComposerDraft,
  sessionDraftKey,
  writeComposerDraft,
} from "./lib/composer/drafts.ts";
import { latestRunError } from "./lib/run-error.ts";
import {
  emptySessionPresentation,
  isSelectedSession,
  noteAfterEvent,
  type NoteLevel,
} from "./lib/session/ui-state.ts";
import { closeModal, ensureModal } from "./lib/modal-dialog.ts";
import { documentTitle } from "./lib/document-title.ts";
import { DashboardController, GATEWAY_MACHINE } from "./controllers/dashboard-controller.ts";
import { AttentionController } from "./controllers/attention-controller.ts";
import { AttentionPopoverController } from "./controllers/attention-popover-controller.ts";
import { attentionEventInFront } from "./lib/attention.ts";
import { subscribeAttentionEvents, type AttentionEvent } from "./api/attention.ts";
import { FactoryController } from "./controllers/factory-controller.ts";
import { ConnectorsController } from "./controllers/connectors-controller.ts";
import type { ConnectorInput, ConnectorLogin, ConnectorToolExposure, ConnectorView } from "./api/connectors.ts";
import { connectorAuthFailureIds, connectorStateLabel, connectorStateTone, connectorsNeedRefresh, inheritedConnectorEnabled, nextGroupConnectorOverrides, nextSessionConnectorOverrides, toolRowAuthFailureIds } from "./lib/connectors.ts";
import { connectorDraftFromView, emptyConnectorDraft, renderConnectorTile, type ConnectorFilter, type ConnectorFormDraft, type ConnectorsPageProps } from "./views/connectors.ts";
import { renderSettingsToggle } from "./views/settings-toggle.ts";
import { AutomationController } from "./controllers/automation-controller.ts";
import { SettingsController } from "./controllers/settings-controller.ts";
import { UpdateController } from "./controllers/update-controller.ts";
import { GatewaysController } from "./controllers/gateways-controller.ts";
import { QUESTION_FOCUS_SELECTOR, launchInput, renderHome, TRANSCRIPT_SCROLLER_SELECTOR, type HomeBot, type HomeProps, type LaunchInput, type LaunchIntent } from "./views/home.ts";
import "./components/usage.ts";
import { renderPanelPicker, type PanelSelectorProps } from "./views/panel-selector.ts";
import { dedicatedPageRenderer, type DedicatedPageProps } from "./views/pages.ts";
import { VoiceController } from "./controllers/voice-controller.ts";
import { DictationController } from "./controllers/dictation-controller.ts";
import { getTranscriptionStatus, postTranscription } from "./api/transcriptions.ts";
import { browserRecorderPlatform } from "./lib/dictation/recorder.ts";
import { insertDictation } from "./lib/dictation/state.ts";
import { renderCallBar, renderCallButton, renderCallView, type CallViewProps } from "./views/bot-voice.ts";
import { liveCallPlatform, sessionLiveCallPlatform } from "./lib/voice/live-call-platform.ts";
import { deleteCall, postCallDelegation, postCallHeartbeat, postCallLines, postCallTask, startBotCall } from "./api/calls.ts";
import { deleteSessionLive, postSessionLiveDelegation, postSessionLiveHeartbeat, postSessionLiveLines, postSessionLiveTask, startSessionLive } from "./api/sessions-live.ts";
import { localTimezone, type AutomationProps } from "./views/settings-automation.ts";
import { workerAction } from "./api/workers.ts";
import { hasOpenWebAwesomePopup } from "./lib/web-awesome.ts";
import { APP_SHELL_DRAWER_MEDIA, closeDrawerOnEscape, closeNavigationDrawerOnBack, renderMain, renderSidebar, setNavigationDrawer, syncNavigationDrawerControls, toggleNavigationDrawer, type GroupDropTarget, type GroupMenuAction, type NavId, type SessionCopyAction, type SessionOpenAction, type ShellBotsProps } from "./views/shell.ts";
import { nativeShell } from "./lib/native-shell.ts";
import { endDrawerEdgeTouch, holdDrawerEdgeDrag, startDrawerSwipe, trackDrawerEdgeTouch } from "./views/shell-drawer-swipe.ts";
import { writeClipboardText } from "./lib/clipboard.ts";
import { renderSettingsMainContent, renderSettingsSidebar, SETTINGS_PAGES, type SettingsPage, type SettingsProps } from "./views/settings.ts";
import { suggestionCopyId, taskSuggestionPrompt } from "./lib/task-suggestions.ts";
import type { Watcher } from "./api/watchers.ts";
import {
  isCommandPaletteShortcut,
  renderCommandPalette,
  type CommandPaletteAction,
} from "./views/command-palette.ts";
import { isPiSurface, renderPiSurface } from "./views/pi-surfaces.ts";
import { renderPiResourceReader } from "./views/pi-resource-reader.ts";
import { isObservabilitySurface, renderObservabilitySurface } from "./views/observability.ts";
import { isOwnedSurface, renderOwnedSurface } from "./views/hui-owned-surfaces.ts";
import { HUI_PAGES, type HuiPage } from "./lib/pages.ts";
import type { FactoryProps } from "./views/factory.ts";
import type { FactorySettingsProps } from "./views/settings-factory.ts";
import type { FactorySendProps } from "./views/home.ts";
import { groupOptions, pipelineOptions, poolOptions } from "./lib/factory/sidebar.ts";
import { pipelineQueriesForGroups, repositoryOfGroup, type FactoryPipelineQuery } from "./lib/factory/pipeline-query.ts";
import "./components/factory-send-dialog.ts";
import "./components/factory-new-lane-dialog.ts";
import { activeSessionPane, closeSessionPane, isChatPane, parseSessionLayout, resizeSessionLayout, SESSION_LAYOUT_KEY, sessionPanes, showSessionLayout, visibleSessionPanes, singleSessionLayout, splitSessionPane, type DropZone, type SessionPane } from "./lib/session/multiplexer.ts";
import {
  activateWorkView, launchableWorkViewKinds, migrateLayoutWorkViews, pruneWorkPaneStore, reorderWorkView,
  retainWorkSessions, sessionWorkPane, setWorkPaneMaximized, setWorkPaneOpen, workPaneMaximized, workViewKey, workViewKind,
  WORK_PANE_CHAT_MIN_WIDTH, type WorkViewRef,
} from "./lib/work-pane.ts";
import { PANE_COLUMN_MIN_WIDTH } from "./lib/session/pane-geometry.ts";
import { OPEN_FILE_EVENT, type OpenFileDetail } from "./lib/files/file-link-store.ts";
import { OPEN_ARTIFACT_EVENT, type OpenArtifactDetail } from "./lib/artifacts-store.ts";
import { OPEN_SETTINGS_EVENT, requestOpenSettings, type OpenSettingsDetail } from "./lib/open-settings.ts";
import { OPEN_EXTENSION_PANEL_EVENT, type OpenExtensionPanelDetail } from "./lib/extensions/open-panel.ts";
import { EXTENSION_NAVIGATE_EVENT } from "./lib/extensions/bridge.ts";
import { extensionPageLinks, type ExtensionPageLink } from "./lib/extensions/pages.ts";
import { loadExtensions } from "./api/extensions.ts";
import "./components/extension-page.ts";
import { scrollSettingsSection } from "./lib/settings-section-scroll.ts";
import "./components/work-pane.ts";
import "./components/side-chat-view.ts";
import "./components/activity-view.ts";
import "./components/attention-popover.ts";
import "./components/agent-tree.ts";
import { sessionAgentTree } from "./lib/agent-tree.ts";
import { syncActivityGlobal, syncActivitySession } from "./lib/session/activity-store.ts";
import "./components/terminal-pane.ts";
import "./components/browser-pane.ts";
import { SessionMultiplexer, type PanePresentation } from "./components/session-multiplexer.ts";
import {
  dashboardAskFromSearch,
  factoryDecisionFromSearch,
  factoryDraftFromSearch,
  factoryLaneFromSearch,
  isRoutablePage,
  navigationPath,
  resolveNavigation,
  settingsCloseNavigation,
  settingsReturnTarget,
  type NavigationTarget,
} from "./lib/navigation.ts";
import { inAppLinkHandled, installInAppLinkNavigation } from "./lib/in-app-links.ts";
import { appHandoffPath, appHandoffUrl } from "./lib/app-link.ts";
import { openChatInApp } from "./api/app.ts";

const HUI_UPDATE_SESSION_TITLE = "HUI update";

/** Pane callbacks are behavior, not render data: only their presence changes
 * the output. The split parent recreates equivalent closures on every render;
 * comparing identity re-rendered every pane's whole transcript on each unrelated
 * update or resize step. Lit still stores the newest value, but a rendered
 * button may keep an older one: capture only the pane/session id and the parent. */
const paneCallback = { attribute: false, hasChanged: (value: unknown, old: unknown) => !value !== !old };

/** A bot pane's Call button: offered while calls can run (GPT-Live, with a ChatGPT login). */
type PaneCall = { botId: string; inCall: boolean };

/** The bot pane's header data, without its callback (passed separately as a
 * pane callback). Compared by value: the parent rebuilds it on every render. */
type PaneBot = Omit<HomeBot, "onTogglePanel">;
const paneBotProperty = { attribute: false, hasChanged: (value: unknown, old: unknown) => JSON.stringify(value) !== JSON.stringify(old) };

/** The inputs a pane's reported Run status reads: only a changed one sends a report, never a rebuilt props object. */
function paneRunStatusInputs(props: RunStatusProps): readonly unknown[] {
  return [
    props.session, props.subagents, props.watchers?.watchers, props.watchers?.pendingId, props.watchers?.log, props.watchers?.expanded,
    props.loading, props.streaming, props.waiting, props.sending, props.connectionLive, props.goalPanel, props.progressRefresh,
  ];
}

/** The shell's bots in a pane: Lit stores each new list, but only a change of what its chat shows of them (name, face)
 * renders it again, not a bot's status or latest message. */
const botFaces = (bots: unknown) => JSON.stringify((bots as readonly BotView[] | undefined)?.map(({ id, handle, name, avatar }) => [id, handle, name, avatar]));
const paneBotsProperty = { attribute: false, hasChanged: (value: unknown, old: unknown) => botFaces(value) !== botFaces(old) };
const paneBotCostProperty = { attribute: false, hasChanged: (value: unknown, old: unknown) => JSON.stringify(value) !== JSON.stringify(old) };

/** A conversation's model as a chat pane reports it: the provider brands the icon and the name is shown. */
type PaneModel = { provider: string; name: string };

/** A chat pane's report (`hui-pane-model`) of the model its conversation runs on. */
type PaneModelDetail = { sessionId: string; model: PaneModel | undefined };

/** Defined by `defineHuiApp`, not on import: main.ts loads this module while the
 * saved appearance is still being read, and the app must not paint before it. */
export class HuiApp extends HuiElement {
  @state() private view: NavId = "home";
  @state() private activePage: HuiPage | undefined;
  @state() private extensionPages: readonly ExtensionPageLink[] = [];
  @state() private activeExtensionPageId = "";
  @state() private search = "";
  /** The notices this app shows. A pane is handed the shell's port (`paneToast`), so its note, its archive and an
   * action's outcome all wait in the shell's one slot; the top-level app's own surface is created the first time it has
   * a notice to draw, and is the only box a page ever draws. */
  private ownToast: ToastSurface | undefined;
  private readonly toast = new ToastRelay(() => this.paneToast ?? this.ownToastSurface());
  private readonly sessions = new SessionsController(this, {
    presented: (id) => this.isSessionPresented(id),
    listReceived: (ids) => this.followSessionList(ids),
    listSettled: () => this.openPendingSession(),
    statusesApplied: () => {
      // Bot chats are sessions too: their roster rows follow the same stream.
      if (this.bots.list.length) this.bots.adopt(this.withLiveBotState(this.bots.list));
    },
    statusApplied: (update) => this.followSessionStatus(update),
    reportError: (error, message) => this.reportOperationError(error, message),
    refreshSessions: () => this.refreshSessions(),
    sessionsDeleted: (ids) => { if (this.conversation.selected && ids.has(this.conversation.selected.id)) this.clearSessionState(); },
    worktreesShown: () => this.settingsOpen && this.settingsPage === "worktrees",
    toast: this.toast,
  });
  private readonly conversation = new ConversationController(this, {
    showError: (message) => {
      this.showNote(message, "error");
    },
    refreshSessions: () => this.refreshSessions(),
    paneCreating: () => Boolean(this.paneCreating),
    paneCreationFailed: () => Boolean(this.paneCreationError),
    resetSession: () => {
      this.suggestions.clearSession();
      this.watchers.clearSession();
      this.showNote("");
      this.composer.resetCommands();
    },
    connectionLost: () => this.composer.resetCommands(),
    adoptSnapshot: (snapshot) => {
      this.composer.adoptSnapshot(snapshot);
      this.suggestions.adoptSnapshot(snapshot.suggestions);
      this.watchers.adoptSnapshot(snapshot.watchers);
      const connectors = this.embeddedPane ? this.paneConnectors ?? [] : this.connectors.connectors;
      this.refreshConnectorsAfterAuthFailure(connectorAuthFailureIds(connectors, this.conversation.transcript));
    },
    adoptEvent: (event) => this.adoptRunEvent(event),
    statusChanged: (id, status, interrupted) => this.followConversationStatus(id, status, interrupted),
  });
  private readonly composer = new ComposerController(this, {
    conversation: this.conversation,
    showNote: (message, level) => {
      this.showNote(message, level ?? this.noteLevel);
    },
    handleUpdateCommand: (text, attachments) => this.handleUpdateCommand(text, attachments),
    embeddedPane: () => this.embeddedPane,
    draftChanged: (sessionId, hasDraft) => { if (this.embeddedPane) this.onPaneDraftChange?.(sessionId, hasDraft); },
    composerSession: () => this.composerSession(),
    draftCommands: () => this.launcher.worker ? [] : [...skillCommands(this.control.pi?.skills ?? [], this.control.settings.disabledSkills), ...this.launcher.commands],
    defaultCwd: () => this.launcher.defaults?.cwd,
    mentionable: () => this.mentionable(),
    editor: () => this.composerEditor,
    launching: () => this.launching,
  });
  private readonly voiceMode = new VoiceModeController({
    host: this,
    session: () => this.conversation.selected,
    live: () => this.conversation.connection === "live",
    transcript: () => this.conversation.transcript,
    streaming: () => this.conversation.streaming,
    busy: () => this.conversation.streaming || (this.conversation.selected !== undefined && this.conversation.selected.status !== "idle"),
    settings: () => this.control.settings.voice,
    sendUtterance: (text) => this.sendVoiceUtterance(text),
    stopRun: () => this.stopVoiceRun(),
    onLevel: (level) => this.setVoiceLevel(level),
    // The event bubbles to the shell, so the request also works from a chat pane embedded in the split workspace.
    onOpenVoiceSettings: () => { requestOpenSettings(this, { page: "voice" }); },
  });
  @state() private sessionOptions: SidebarSessionOptions = readSidebarSessionOptions();
  /** The `hui://` address a `?open=app` link offers the desktop app, until the banner is dismissed. */
  @state() private appLink: string | undefined;
  @state() private appLinkDismissed = false;
  @state() private draggingSessionId = "";
  @state() private sessionDropTarget = "";
  @state() private sessionMovePendingId = "";
  private readonly jiraDialogs = new JiraDialogsController(this, {
    notify: (message, failed) => this.sessions.notify(message, failed),
    refreshSessions: () => this.refreshSessions(true),
    suggestionFiled: (suggestionId) => this.suggestions.resolved(suggestionId),
  });
  private readonly suggestions = new SuggestionController(this, {
    selected: () => this.conversation.selected,
    selectSession: (session) => this.selectSession(session),
    refreshSessions: () => this.refreshSessions(true),
    paneRegistryChanged: () => void this.onPaneRegistryChange?.(),
    showNote: (message, level) => this.showNote(message, level),
    openJiraCreate: (session, suggestion) => this.jiraDialogs.openCreate(session, suggestion),
  });
  private readonly watchers = new WatcherController(this, {
    selected: () => this.conversation.selected,
    showNote: (message, level) => this.showNote(message, level),
  });
  @state() private draggingGroup = "";
  @state() private groupDropTarget: GroupDropTarget | undefined;
  @state() private groupReorderPending = false;
  @state() private continuing = false;
  /** Only lazy panel content follows these events; Web Awesome still owns opening and dismissal. */
  @state() private runStatusOpenFor = "";
  @state() private expandedActivityIds: ReadonlySet<string> = new Set();
  /** The bot whose delegated crew tree is open on the Bots landing board; only one crew is open at a time. */
  @state() private expandedBoardBot = "";
  @state() private showScrollToBottom = false;
  @state() private launching = false;
  /** A submit the New Session form sent while its folder's checkout was still being inspected, waiting for that answer. */
  private pendingLaunch: { intent: LaunchIntent; form: HTMLFormElement } | undefined;
  /** A launch whose session the gateway lists only once its worktree exists. */
  private unlistedLaunch: { id: string; open: (app: HuiApp) => void } | undefined;
  @state() private note = "";
  @state() private noteLevel: NoteLevel = "info";
  /** The notice id the current note was shown under: clearing the note dismisses that one notice, never a newer one. */
  private noteToast = 0;
  /** What the launch form says beside itself about the last launch, drawn in the page that started the session. It never
   * takes the toast slot: a failed launch would otherwise say the same thing twice. */
  @state() private launchNote = "";
  @state() private launchNoteLevel: NoteLevel = "info";
  /** The runtime warning (a provider retry on the same model) the current run is narrating. */
  private recoveryNotice = "";
  @state() private importNote = "";
  @state() private importFailed = false;
  @state() private groupAction: { action: "new" } | { action: Exclude<GroupMenuAction, "new">; group: SessionGroup } | undefined;
  @state() private groupMutationPending = false;
  @state() private groupMutationError = "";
  @state() private groupDefaultCwd = "";
  @state() private groupDefaultMode: "branch" | "worktree" = "branch";
  @state() private groupDefaultRef = "";
  @state() private groupDefaultWorker = "";
  @state() private groupDefaultConnectors: Record<string, boolean> = {};
  /** The mode the group's own sessions start in, and `""` while it inherits Settings' Autonomous default. */
  @state() private groupDefaultAutonomousMode: AutonomousMode | "" = "";
  /** The group's own supervisor setting, and `""` while it inherits Settings → Tools. */
  @state() private groupDefaultSupervisorMode: GroupSupervisorMode | "" = "";
  /** The checkbox on a new group, and on the New session defaults of a group without one: also create its Chief of
   * Staff in the same step. */
  @state() private groupCreateChief = false;
  @state() private groupCheckout: GitCheckoutInfo | undefined;
  @state() private groupCheckoutLoading = false;
  @state() private groupCheckoutError = "";
  private groupCheckoutRequest = 0;
  private groupCheckoutDirectory = "";
  private readonly connectors = new ConnectorsController(this, () => !this.embeddedPane);
  @state() private connectorQuery = "";
  @state() private connectorFilter: ConnectorFilter = "all";
  @state() private selectedConnectorId = "";
  @state() private connectorRedirectDraft = "";
  @state() private connectorConfirmDeleteId = "";
  @state() private connectorDialog: ConnectorFormDraft | undefined;
  private readonly launcher = new LaunchController(this);
  private readonly automation = new AutomationController(this);
  private readonly dashboard = new DashboardController(this, () => this.view === "surface" && this.activePage?.id === "dashboard" && !this.settingsOpen, () => this.listedGroups);
  /** The in-app popover a new needs-input event opens, anchored to its destination rail icon. */
  private readonly attentionPopover = new AttentionPopoverController(this, {
    enabled: () => this.control.settings.notifications.popover !== false,
    inFront: (event) => attentionEventInFront(event, window.location),
  });
  /** The rail counts: what needs the operator on Agents, Bots and the Factory. */
  private readonly attention = new AttentionController(this);
  /** Stops the live attention-event subscription that feeds the popover. */
  private stopAttentionEvents?: () => void;
  /** The Software Factory's Control Room, its Lane Detail, its sidebar and the Send to Factory flow of an ordinary
   * session. It polls only while the Factory page is in front and Labs holds `labs.factory` on. */
  private readonly factory = new FactoryController(
    this,
    () => (this.view === "surface" && this.activePage?.id === "factory" && !this.settingsOpen)
      || (this.settingsOpen && this.settingsPage === "factory"),
    () => this.control.settings.labs.factory === true,
  );
  private readonly control = new SettingsController(this, {
    piLoaded: (snapshot) => this.launcher.seedPreferences(snapshot, this.control.settings.models.primary, this.control.settings.models.thinking),
    copyFailed: (message) => {
      this.showNote(message, "error");
    },
    notified: (message, failed) => this.sessions.notify(message, failed),
  });
  private updatingSelectedId: string | undefined;
  private renderedSelected: SessionView | undefined;
  private renderedBots: readonly BotView[] = [];
  /** The board last projected, kept with the bot list, session groups and work queues it was read from. */
  private botsBoardCache: { bots: readonly BotView[]; groups: readonly SessionGroup[]; work: ReadonlyMap<string, WorkQueue>; board: BotsBoard } | undefined;
  private renderedQuestion: RuntimeQuestion | undefined;
  private renderedTranscript: readonly TranscriptItem[] = [];
  private renderedCompaction: RuntimeCompaction | undefined;
  private renderedQueueEditingId: string | undefined;
  private renderedFilesConnection = "";
  /** The last model an embedded pane reported upwards: its provider and name, so a fresh snapshot stays quiet. */
  private announcedPaneModelKey = "";
  private groupActionReturnFocus: HTMLElement | undefined;
  /** One group chief creation at a time; the route is idempotent, but two clicks need one request. */
  private chiefPending = false;

  @state() private settingsOpen = false;
  @state() private settingsPage: SettingsPage = "appearance";
  /** Session-scoped editor state: a late selection can never retarget an action. */
  @state() private renamingFor = "";
  @state() private deletingFor = "";
  @state() private updateSessionCreating = false;
  private readonly updates = new UpdateController(this, () => this.composerEditor?.focus());
  /** This device's gateway list, shared by Settings → Gateway and the sidebar's footer (SPEC.md "A device keeps a list
   * of gateways"). */
  private readonly gateways = new GatewaysController(this, undefined, {
    saveCurrentName: (name) => this.control.saveGatewayName(name),
    closeRenderedDialog: () => closeModal(this.renderRoot.querySelector<HTMLDialogElement>(".gateway-dialog") ?? undefined),
  });
  /** Which sidebar row menu is open. Only one at a time. */
  @state() private menuFor = "";
  @state() private commandPaletteOpen = false;
  @state() private commandPaletteQuery = "";
  @state() private commandPaletteActiveIndex = 0;
  @state() private mobileNavLayout = false;
  /* ── bots (top-level app only; panes never read bots) ── */
  private readonly bots = new BotsController(this, {
    control: this.control,
    live: (bots) => this.withLiveBotState(bots),
    onFrame: () => {
      this.followBotTools();
      this.followBotTriggers();
      this.followBotUsage();
    },
    notify: (message, failed) => this.sessions.notify(message, failed),
    navigate: (target, replace) => this.navigate(target, replace),
    shownBotId: () => this.view === "bot" ? this.activeBotId : "",
    refreshSessions: () => void this.refreshSessions(true),
    workers: () => this.launcher.workers,
    toast: this.toast,
  });
  @state() private botSearch = "";
  @state() private botMenuFor = "";
  /** The bot whose chat the bot route shows. */
  @state() private activeBotId = "";
  /** Import bot… (+) and Export… (a bot's ⋯): their dialogs' state. An imported bot opens like a new one. */
  private botImports = new BotImportController(this, {
    workers: () => this.launcher.workers,
    imported: (bot, warnings) => this.bots.imported(bot, warnings),
  });
  /** The panel's Tools page: what the operator can turn off in the bot's chat, kept in its own controller. */
  private botTools = new BotToolsController(this);
  private botFacts = new BotFactsController(this);
  private botUsage = new BotUsageController(this);
  /** The bot's triggers, read while its overview or Triggers page shows. */
  private botTriggers = new BotTriggersController(this, { visible: () => this.botTriggersVisible() });
  /** The open bot chat's Run status, reported by its pane: the bot panel draws it under Work. */
  @state() private botPaneRunStatus: RunStatusProps | undefined;
  private botRosterTick = 0;
  private transcriptClockTick = 0;
  /** Set on the bot route's embedded pane: header identity and panel state. */
  @property(paneBotProperty) paneBot: PaneBot | undefined;
  /** What that pane's bot has cost, so its chat's meter can say it: the shell app reads it. */
  @property(paneBotCostProperty) paneBotCost: HomeProps["botCost"];
  @property(paneCallback) onPaneBotPanel: (() => void) | undefined;
  /** A bot pane's Run status sections: the pane builds them for its own conversation and the shell's bot panel draws
   * them under Work. The pane reports only a changed state, so an idle conversation never re-renders the shell. */
  @property(paneCallback) onPaneRunStatus: ((state: RunStatusProps | undefined) => void) | undefined;
  /** The last state this pane reported, compared field by field before the next report goes out. */
  #reportedPaneRunStatus: RunStatusProps | undefined;
  private readonly work = new WorkLayoutController(this, {
    followedSession: () => this.workSessionId(),
    showSession: (id) => this.showSession(id),
    activePane: () => this.activePaneApp(),
    focusComposer: () => this.focusActiveComposer(),
    paletteOpen: () => this.commandPaletteOpen,
    chatShown: () => this.view === "home",
    terminalFont: () => this.control.appearance.fontTerminal,
    browserEnabled: () => this.control.settings.browser.enabled,
  });
  @property({ type: Boolean, attribute: "embedded-pane" }) embeddedPane = false;
  @property({ attribute: "pane-session-id" }) paneSessionId = "";
  /** The shell's registry entry, so a pane opens without waiting for (or
   * depending on) its own registry request, which can time out or be stale. */
  @property({ attribute: false }) paneSession?: SessionView;
  @property() paneId = "";
  @property({ type: Boolean }) paneActive = true;
  @property({ type: Boolean }) paneVisible = true;
  @property({ type: Boolean }) paneNarrow = false;
  @property({ type: Boolean }) paneMobileNav = false;
  /** The destination chooser a phone shows in this pane's header instead of a row of its own. */
  @property({ attribute: false }) panePanelPicker?: TemplateResult;
  /** The sleep-prevention notice the shell hands the one pane that may draw it, so no pane reads the power state. */
  @property({ attribute: false }) panePowerNotice?: PowerNoticeProps;
  /** The shell's notice port: the shell owns the one visible slot, so this pane's note, archive and action outcome are
   * drawn there instead of in a box of their own. */
  @property({ attribute: false }) paneToast: ToastPort | undefined;
  @property(paneCallback) onPaneClose: (() => void) | undefined;
  /** Opens this session's browser view in the Work pane: the larger live view beside the chat. */
  @property(paneCallback) onPaneBrowser: (() => void) | undefined;
  @property(paneCallback) onPaneNavigate: ((id: string) => void) | undefined;
  @property(paneCallback) onPaneRegistryChange: (() => Promise<void>) | undefined;
  /** Worktree progress while the gateway still creates this pane's session;
   * the pane opens it once this clears. */
  @property({ attribute: false }) paneCreating: WorktreeProgress | undefined;
  @property({ attribute: false }) paneCreationError: string | undefined;
  /** The failed launch's prompt, returned to New Session when this pane deletes it. */
  @property({ attribute: false }) paneUnsentPrompt: string | undefined;
  /** The shell's session list; panes never fetch their own copy. */
  @property({ attribute: false }) paneGroups: readonly SessionGroup[] | undefined;
  @property(paneCallback) onPaneUpdate: ((text: string, attachments: readonly Attachment[]) => boolean) | undefined;
  /** Embedded panes own the composer but not the sidebar; report draft
   * presence so the shell can project the pencil onto the session row. */
  @property(paneCallback) onPaneDraftChange: ((sessionId: string, hasDraft: boolean) => void) | undefined;
  /** The shell's bots: an `@` in this pane's composer suggests them, and its chat shows their faces. */
  @property(paneBotsProperty) paneBots: readonly BotView[] | undefined;
  /** Opens a bot's chat in the shell, from its name on a message. */
  @property(paneCallback) onPaneOpenBot: ((botId: string) => void) | undefined;
  @property({ attribute: false }) paneConnectors: readonly ConnectorView[] | undefined;
  @property({ attribute: false }) paneConnectorLogin: ConnectorLogin | undefined;
  @property({ attribute: false }) paneConnectorRedirectDraft: string | undefined;
  @property(paneCallback) onPaneToggleSessionConnector: ((session: SessionView, connectorId: string, enabled: boolean) => void) | undefined;
  @property(paneCallback) onPaneResetSessionConnectors: ((session: SessionView) => void) | undefined;
  @property(paneCallback) onPaneOpenConnectorsPage: (() => void) | undefined;
  @property(paneCallback) onPaneStartConnectorOAuth: ((connectorId: string) => void) | undefined;
  @property(paneCallback) onPaneConnectorRedirectDraft: ((value: string) => void) | undefined;
  @property(paneCallback) onPaneSubmitConnectorRedirect: ((loginId: string, url: string) => void) | undefined;
  @property(paneCallback) onPaneCancelConnectorOAuth: ((loginId: string) => void) | undefined;
  /** A pane's chat saw a connector tool call fail for missing sign-in: the shell re-reads the connector list so the
   * pane's Sign in card turns up with the gateway's `needs-auth` state. */
  @property(paneCallback) onPaneConnectorRefresh: (() => void) | undefined;
  /** The app's calls (top-level only): the one live session, with a bot's chat or with a plain conversation, on
   * GPT-Live. A bot's call delegates to the bot; a conversation's call delegates to the conversation itself. */
  private readonly voice = new VoiceController(this, {
    platform: (target) => target.kind === "session"
      ? sessionLiveCallPlatform(target.sessionId, {
        startSessionLive, postSessionLiveDelegation, postSessionLiveTask, postSessionLiveLines, postSessionLiveHeartbeat, deleteSessionLive, subscribeSession,
      })
      : liveCallPlatform(target, { startBotCall, postCallDelegation, postCallTask, postCallLines, postCallHeartbeat, deleteCall, subscribeSession }),
    now: () => Date.now(),
    setInterval: (callback, ms) => { const timer = window.setInterval(callback, ms); return () => window.clearInterval(timer); },
  });
  /** The composer's microphone: this app's own, inserting into the composer this app renders. */
  private readonly dictation = new DictationController(this, {
    status: getTranscriptionStatus,
    transcribe: postTranscription,
    platform: browserRecorderPlatform(),
    insert: (text) => this.insertDictation(text),
    isCallRunning: () => this.callRunning(),
    now: () => Date.now(),
    setTimeout: (callback, ms) => { const timer = setTimeout(callback, ms); return () => clearTimeout(timer); },
  });
  /** What the dictation was started in: the draft it belongs to, or nothing while no composer is drawn. */
  private dictationScope = "";
  private mobileNavMedia: MediaQueryList | undefined;
  /** The phone shell's back button, while this app is the one answering it. */
  private stopNativeBack: (() => void) | undefined;
  /** Markdown links to HUI's own routes navigate in place, in the shell and in a pane alike. */
  private stopInAppLinks: (() => void) | undefined;
  /** The destination chooser a phone renders in the active pane's header instead of a row of its own. */
  private narrowPicker: TemplateResult | undefined;
  private composerEditorHost: HTMLElement | null = null;
  /** The mounted composer editor, which the controller completes and focuses through. A render that replaces its host
   * destroys it: a discarded editor stays reachable from its ProseMirror view, observers and listeners otherwise. */
  private composerEditor: ComposerEditor | null = null;
  private readonly onMobileNavChange = (event: MediaQueryListEvent) => {
    this.mobileNavLayout = event.matches;
    // The bot panel moves between the side and a sheet; what it reads follows.
    this.syncBotPanelData();
  };

  /** Direct session route waiting for the registry to finish loading. */
  private pendingSessionId = "";
  /** Route that opened Settings. Direct Settings URLs deliberately fall home. */
  private settingsReturnTarget: NavigationTarget = { kind: "home" };
  private deleteReturnFocus: HTMLElement | undefined;
  private deleteNeedsFocus = false;
  private autoFollow = true;
  @state() private transcriptWindowStart: number | undefined;
  /** Rows grow after they render (link previews, images, diagrams): a followed thread stays at its end. */
  private readonly followResize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(([entry]) => {
    const thread = entry?.target.parentElement;
    if (this.autoFollow && this.paneVisible && thread) thread.scrollTop = thread.scrollHeight;
  });
  private followed: Element | undefined;
  private commandPaletteReturnFocus: HTMLElement | undefined;

  get hasQueuedMessageEdit(): boolean { return Boolean(this.composer.queueEditingId); }

  private readonly onPopState = () => {
    this.syncFromLocation();
  };

  /** A press anywhere outside the attention popover dismisses it before the pressed control acts; the press itself still
   * reaches that control. */
  private readonly onAttentionPointerDown = (event: PointerEvent) => {
    if (!this.attentionPopover.popover) return;
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    if (path.some((node) => node instanceof HTMLElement && (node.tagName === "HUI-ATTENTION-POPOVER" || node.classList.contains("attention-popover")))) return;
    this.attentionPopover.dismiss();
  };

  private renderAttentionPopover() {
    const event = this.attentionPopover.popover;
    if (!event || this.control.settings.notifications.popover === false) return nothing;
    return html`<hui-attention-popover .event=${event} .onOpen=${this.openAttentionEvent} .onDismiss=${this.attentionPopover.dismiss}></hui-attention-popover>`;
  }

  /** A click on the attention popover opens the exact item it names, through the same address a notification opens. */
  private openAttentionEvent = (event: AttentionEvent): void => {
    this.attentionPopover.dismiss();
    const url = new URL(event.path, window.location.origin);
    const target = `${url.pathname}${url.search}`;
    if (`${window.location.pathname}${window.location.search}` !== target) {
      window.history.pushState({ ...window.history.state, huiSessionLayout: this.work.layout }, "", target);
    }
    this.syncFromLocation();
  };

  /**
   * The phone's navigation drawer answers Escape before anything inside it does. The UI SDK's menu panel keeps Escape
   * while its trigger holds focus — the item's own key handler calls preventDefault and stops the press — so once a group
   * menu had closed, the drawer behind it never heard the second Escape. This runs in capture on the document, before
   * that trigger, and takes the press only when no menu inside the drawer is open: the first Escape is still the menu's,
   * the second is the drawer's.
   */
  private readonly onDrawerEscapeCapture = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    if (!this.mobileNavLayout) return;
    const drawer = this.renderRoot.querySelector<HTMLElement>('.sidebar[data-open="true"]');
    if (!drawer) return;
    const menuOpen = [...drawer.querySelectorAll<HTMLElement & { open?: boolean }>("hui-menu, wa-dropdown")]
      .some((menu) => menu.open === true);
    if (menuOpen) return;
    event.preventDefault();
    event.stopPropagation();
    setNavigationDrawer(drawer, false, true);
  };

  private readonly onGlobalKeyDown = (event: KeyboardEvent) => {
    if (this.embeddedPane) return;
    if (event.key === "Escape") {
      this.handleGlobalEscape(event);
      return;
    }
    // The desktop app has no find bar: on a filterable settings list, Cmd/Ctrl+F searches it. An open dialog or
    // palette keeps the browser's own find.
    const listFilter = isListFilterShortcut(event) && !this.commandPaletteOpen && !document.querySelector("dialog[open]")
      ? this.renderRoot.querySelector<HTMLInputElement>(".settings-list-filter__input") : null;
    if (listFilter) {
      event.preventDefault();
      listFilter.focus();
      listFilter.select();
      return;
    }
    if (isBotSettingsShortcut(event)) {
      if (this.view !== "bot" || this.settingsOpen || this.commandPaletteOpen || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      this.toggleBotSettings();
      return;
    }
    if (!isCommandPaletteShortcut(event)) return;
    event.preventDefault();
    this.commandPaletteOpen ? this.closeCommandPalette() : this.openCommandPalette();
  };

  /**
   * Document-level fallback so Escape works regardless of focus (e.g. body
   * after navigation). Scoped handlers that consume Escape call preventDefault.
   */
  private handleGlobalEscape(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || this.commandPaletteOpen) return;
    if (this.attentionPopover.popover) {
      this.attentionPopover.dismiss();
      event.preventDefault();
      return;
    }
    // A Web Awesome popup closes on Escape from its own document listener; leave that press to it.
    if (hasOpenWebAwesomePopup(event)) return;
    if (this.closeTopOverlay()) {
      event.preventDefault();
      return;
    }
    // Escape's own job, and the one thing the phone's back button leaves alone: stopping the turn of the pane that
    // shows it. Only an app with no pane of its own has a turn of its own to stop.
    const pane = this.paneApp();
    if (pane) {
      pane.handleGlobalEscape(event);
      return;
    }
    if (this.embeddedPane && this.view === "home" && this.conversation.selected && this.conversation.streaming && !this.conversation.stopping) {
      event.preventDefault();
      this.composer.abort();
    }
  }

  /**
   * Closes the topmost thing the page has open and answers whether it took the press. Escape and the phone's back
   * button share this one order, so the phone can never close something other than what the key would: the topmost
   * dialog (the command palette and every modal are one), the side chat, Settings, the bot sheet and an expanded bot
   * panel, the navigation drawer, the Work pane, and a pane's own app one level down.
   */
  private closeTopOverlay(): boolean {
    // The last open dialog is the topmost one: a dialog opened from a dialog stacks above it.
    const dialog = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1);
    if (dialog) {
      // A dialog closes on Escape through `cancel`; a back press is the same intent, and one that prevents it keeps
      // its own closing in flight.
      if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
      return true;
    }
     if (this.settingsOpen) {
      this.closeSettings();
      return true;
    }
    if (!this.embeddedPane && this.view === "bot") {
      if (this.mobileNavLayout && this.bots.sheetOpen) {
        this.closeBotPanel();
        return true;
      }
      // An expanded panel hides the chat: closing it brings the chat back.
      if (this.botPanelShownExpanded()) {
        this.expandBotPanel(false);
        return true;
      }
    }
    if (closeNavigationDrawerOnBack(this.renderRoot)) return true;
    if (this.workPaneShown()) {
      // A shown Work pane hides the chat: back to the conversation, never stopping its turn.
      this.work.leave();
      return true;
    }
    // A pane's own app holds the same overlays one level down; its streaming turn is not one of them.
    return this.paneApp()?.closeTopOverlay?.() ?? false;
  }

  /** Whether a Work pane hides the chat, so showing the conversation again is what a press means first. */
  private workPaneShown(): boolean {
    if (this.embeddedPane || this.view !== "home" || !this.conversation.selected) return false;
    return this.work.narrow ? this.work.narrowShown : this.work.maximized();
  }

  /** The app embedded in the visible pane, whose overlays and turn belong to the same press: the bot workspace's pane,
   * or the active chat pane's. An embedded app has no pane of its own. */
  private paneApp(): HuiApp | undefined {
    if (this.embeddedPane) return undefined;
    if (this.view === "bot") return this.botPaneApp();
    if (this.view === "home" && this.conversation.selected) return this.activePaneApp();
    return undefined;
  }

  /**
   * The phone's back button: the same overlays Escape closes, in the same order, and nothing more. Answering `false`
   * leaves the press to the shell, which goes back in the page's history and, at the root, leaves the app.
   */
  private handleSystemBack(): boolean {
    return this.closeTopOverlay();
  }

  private readonly onPageHide = () => {
    void this.composer.persistDraft();
  };

  override connectedCallback() {
    super.connectedCallback();
    if (this.embeddedPane) {
      if (this.paneSessionId) this.applyNavigation({ kind: "session", id: this.paneSessionId });
    } else {
      this.offerApp(appHandoffUrl({ pathname: window.location.pathname, search: window.location.search, userAgent: navigator.userAgent }));
      this.work.start();
      this.syncFromLocation();
      this.mobileNavMedia = window.matchMedia(APP_SHELL_DRAWER_MEDIA);
      this.mobileNavLayout = this.mobileNavMedia.matches;
      this.mobileNavMedia.addEventListener("change", this.onMobileNavChange);
      window.addEventListener("popstate", this.onPopState);
      window.addEventListener("pointerdown", this.onAttentionPointerDown, true);
      document.addEventListener("keydown", this.onGlobalKeyDown);
      document.addEventListener("keydown", this.onDrawerEscapeCapture, true);
      // A phone has no Escape key: the shell's back press closes the same overlays in the same order, and never stops a
      // running turn.
      this.stopNativeBack = nativeShell()?.onBack(() => this.handleSystemBack());
      this.addEventListener(OPEN_SETTINGS_EVENT, this.onOpenSettingsRequest);
      this.addEventListener(OPEN_FILE_EVENT, this.onOpenFileRequest);
      this.addEventListener(OPEN_ARTIFACT_EVENT, this.onOpenArtifactRequest);
      this.addEventListener("hui-files-connection", this.onFilesConnection);
      this.addEventListener("hui-pane-model", this.onPaneModel);
      this.addEventListener(OPEN_EXTENSION_PANEL_EVENT, this.onOpenExtensionPanelRequest);
      this.addEventListener(EXTENSION_NAVIGATE_EVENT, this.onExtensionNavigate);
      this.addEventListener("hui-extensions-changed", this.onExtensionsChanged);
      void this.loadExtensionPages();
    }
    // This delegation covers every in-app anchor in the shell: an anchor that relies on the browser's own navigation to a
    // HUI route must call `event.preventDefault` itself, or be left out of what its view renders here.
    this.stopInAppLinks = installInAppLinkNavigation(this.renderRoot, (target) => {
      if (!inAppLinkHandled(target, { embedded: this.embeddedPane, paneNavigates: Boolean(this.onPaneNavigate) })) return false;
      this.navigate(target);
      return true;
    });
    window.addEventListener("pagehide", this.onPageHide);
    if (!this.embeddedPane) {
      this.sessions.start();
      this.bots.sync();
      this.updates.watch();
      this.attention.start();
      this.stopAttentionEvents = subscribeAttentionEvents((event) => this.attentionPopover.show(event));
    }
  }

  override disconnectedCallback() {
    void this.composer.persistDraft();
    // An unfinished rewrite belongs to the composer that is leaving: its answer applies nothing.
    this.composer.dispose();
    super.disconnectedCallback();
    // A pane leaving the page withdraws its chat note from the shell's one slot, so no note lingers over a page its pane
    // has left; a pane that comes back opens its session fresh, so this withdrawal is final. Archive and action notices
    // stay the shell's to keep, so this is only the chat note.
    if (this.embeddedPane) this.withdrawNote();
    window.clearInterval(this.sessionProgressPoll);
    window.clearInterval(this.liveClockPoll);
    this.liveClockPoll = undefined;
    this.mobileNavMedia?.removeEventListener("change", this.onMobileNavChange);
    this.mobileNavMedia = undefined;
    if (this.composerEditor) this.composerEditor.destroy();
    this.composerEditor = null;
    this.composerEditorHost = null;
    window.removeEventListener("popstate", this.onPopState);
    window.removeEventListener("pointerdown", this.onAttentionPointerDown, true);
    this.removeEventListener(OPEN_SETTINGS_EVENT, this.onOpenSettingsRequest);
    this.removeEventListener(OPEN_FILE_EVENT, this.onOpenFileRequest);
    this.removeEventListener(OPEN_ARTIFACT_EVENT, this.onOpenArtifactRequest);
    this.removeEventListener("hui-files-connection", this.onFilesConnection);
    this.removeEventListener("hui-pane-model", this.onPaneModel);
    this.removeEventListener(OPEN_EXTENSION_PANEL_EVENT, this.onOpenExtensionPanelRequest);
    this.removeEventListener(EXTENSION_NAVIGATE_EVENT, this.onExtensionNavigate);
    this.removeEventListener("hui-extensions-changed", this.onExtensionsChanged);
    window.removeEventListener("pagehide", this.onPageHide);
    document.removeEventListener("keydown", this.onGlobalKeyDown);
    document.removeEventListener("keydown", this.onDrawerEscapeCapture, true);
    this.stopNativeBack?.();
    this.stopNativeBack = undefined;
    this.stopInAppLinks?.();
    this.stopInAppLinks = undefined;
    this.work.stop();
    if (!this.embeddedPane) this.voice.dispose();
    this.followResize?.disconnect();
    this.followed = undefined;
    this.sessions.stop();
    this.attention.stop();
    this.stopAttentionEvents?.();
    this.stopAttentionEvents = undefined;
  }

  private sessionProgressPoll?: number;
  /** Redraws a live turn's activity clock once a second; it exists only while the open conversation streams, so an idle
   * conversation keeps the one slow poll it always had. */
  private liveClockPoll?: number;

  /** Starts the activity clock's once-a-second redraw with a turn on screen and stops it the moment the turn settles or
   * the operator leaves the chat: Bots, Sessions and Settings draw no clock, so they start none. */
  private syncLiveClock(): void {
    if (this.view === "home" && this.conversation.streaming) {
      if (this.liveClockPoll !== undefined) return;
      this.liveClockPoll = window.setInterval(() => {
        if (!document.hidden) this.requestUpdate();
      }, 1000);
      return;
    }
    if (this.liveClockPoll === undefined) return;
    window.clearInterval(this.liveClockPoll);
    this.liveClockPoll = undefined;
  }

  override firstUpdated() {
    if (!this.embeddedPane) this.control.pollPower();
    this.sessionProgressPoll = window.setInterval(() => {
      // Not on macOS stays not on macOS; otherwise the banner follows the gateway.
      if (!this.embeddedPane && !document.hidden && this.control.power !== null) this.control.pollPower();
      const subagentClockRunning = this.conversation.subagents.some((task) => isSubagentActive(task.status));
      const recoveryClockRunning = Boolean(this.conversation.recovery?.retryAt || this.conversation.recovery?.autoResumeAt);
      if (!document.hidden && (recoveryClockRunning || (this.conversation.transcript.length && (subagentClockRunning || ++this.transcriptClockTick % 10 === 0)))) this.requestUpdate();
      if (!this.embeddedPane && !document.hidden && this.settingsOpen && this.settingsPage === "connection") {
        void this.control.refreshGatewayHealth();
      }
      // Roster times ("2m") age while nothing else re-renders the sidebar, and an open bot panel's Work rows age
      // with them: one clock for both, so a closed panel and another tab add no redraw.
      if (!this.embeddedPane && !document.hidden && (this.bots.tab === "bots" || this.botPanelVisible()) && ++this.botRosterTick % 10 === 0) {
        this.requestUpdate();
      }
    }, 3000);
    this.composer.switchDraft(NEW_SESSION_DRAFT_KEY);
    this.composer.refreshDraftIndicators();
    if (!this.embeddedPane) {
      void this.refreshSessions();
      this.launcher.selectDefaultAutonomousMode(this.control.settings.sessions.autonomousDefault);
      this.loadLaunchPreferences();
      // The home page shows the launch form too, without a page navigation.
      this.launcher.loadWorkers();
    }
  }

  private followSessionStatus({ id, status, title, creationError, progress }: SessionStatusUpdate) {
    if (creationError && this.unlistedLaunch?.id === id) this.unlistedLaunch = undefined;
    const bot = this.bots.list.find((candidate) => candidate.sessionId === id);
    if (bot) {
      this.bots.adopt(this.withLiveBotState(this.bots.list));
      // A turn started or settled: its latest message moved. The bot stream
      // pushes that itself; without it (an older gateway) read the list again.
      if (bot.status !== status && !this.bots.streamLive) void this.bots.refresh();
    }
    if (!this.embeddedPane && this.conversation.selected?.id === id) {
      this.reopenIfRestarted(id, status);
      this.conversation.select({ ...this.conversation.selected, status, ...(title ? { title } : {}), ...(progress ? { progress } : {}) });
    }
  };

  /** The gateway restarted a runtime whose stream had ended: a remote session
   * reattached after a lost connection, or a retry from another screen. */
  private reopenIfRestarted(id: string, status: SessionStatus) {
    if (this.conversation.selected?.id !== id || this.conversation.opening || this.conversation.connection !== "stopped") return;
    if (this.conversation.selected.status === "error" && status !== "error") void this.conversation.open(id);
  }

  private async refreshSessions(background = false) {
    if (this.embeddedPane) {
      // The shell owns the list; resolve once its refresh has reached this pane.
      await this.onPaneRegistryChange?.();
      await this.updateComplete;
      return;
    }
    await this.sessions.refresh(background);
  }

  /** Opens a session the gateway has just created: navigation can only activate a row the client list holds. */
  private openStartedSession = (id: string) => {
    void this.refreshSessions(true).then(() => this.navigate({ kind: "session", id }));
  };

  /** Opens a launch once the registry lists its session: a worktree session is unlisted until the gateway has made its checkout. */
  private openLaunchedSession(): void {
    const launch = this.unlistedLaunch;
    const listed = launch && this.sessions.groups.flatMap((group) => group.sessions).find(({ id }) => id === launch.id);
    if (!listed) return;
    this.unlistedLaunch = undefined;
    void this.withSessionPane(listed, launch.open);
  }

  private followSessionList(ids: ReadonlySet<string>) {
    // Removed conversations take their Work pane record with them (their terminals end with them).
    if (!this.embeddedPane) this.work.commit(pruneWorkPaneStore(this.work.panes, ids));
    this.openLaunchedSession();
    if (!this.work.layout) return;
    for (const pane of sessionPanes(this.work.layout)) {
      if (!ids.has(pane.sessionId)) this.work.layout = closeSessionPane(this.work.layout, pane.id);
    }
    const active = activeSessionPane(this.work.layout);
    if (!ids.has(active.sessionId)) {
      this.work.layout = undefined;
      this.work.persistLayout();
      if (this.view === "home" && this.conversation.selected) this.navigate({ kind: "home" }, true);
    } else if (this.view === "home" && this.conversation.selected && !this.settingsOpen) this.work.commitLayout(this.work.layout);
  }

  override willUpdate(changed: PropertyValues) {
    // The pipeline layers a Factory screen names come from the groups the shell holds, and a fresh load of one reaches
    // this element before the session registry does: when the repositories its queries name change, they are read again.
    this.readFactoryPipelines();
    // A pane's note follows the pane the operator sees: hidden, the notice leaves the shell's slot and the words wait;
    // visible again, the kept note returns as a new note and replaces whatever the slot shows, except an archive with an
    // undo, which it waits behind.
    if (this.embeddedPane && changed.has("paneVisible")) {
      if (this.paneVisible) this.reshowNote();
      else this.withdrawNote();
    }
    // Loading/navigation can remove the popover without an after-hide event: later closed pills retain no rows.
    if (this.conversation.opening || this.conversation.openError || this.conversation.selected?.status === "starting" || this.view !== "home") this.runStatusOpenFor = "";
    // Subagent trees follow the selection: moving elsewhere folds the old tree.
    if (this.updatingSelectedId !== this.conversation.selected?.id) {
      this.updatingSelectedId = this.conversation.selected?.id;
      this.runStatusOpenFor = "";
      this.sessions.toggledSessionTrees = new Set();
      this.transcriptWindowStart = undefined;
    }
    if (changed.has("paneCreating") && !this.paneCreating && changed.get("paneCreating") && this.conversation.selected?.id === this.paneSessionId) {
      void this.conversation.open(this.conversation.selected.id);
    }
    if (this.embeddedPane && changed.has("paneGroups") && this.paneGroups) {
      // The shell's list can trail this pane's own detailed stream; keep the
      // presented session's live status rather than regressing it.
      const selected = this.conversation.selected && this.isSessionPresented(this.conversation.selected.id) ? this.conversation.selected : undefined;
      this.sessions.groups = selected
        ? this.paneGroups.map((group) => ({
            ...group,
            sessions: group.sessions.map((session) => session.id === selected.id ? { ...session, status: selected.status } : session),
          }))
        : this.paneGroups;
      // Renames (by another screen or the gateway's generated name) reach the header.
      const listed = selected && this.listedSession(selected.id);
      // The stream clears an interruption when a run starts; the gateway clears
      // it when a reattached remote run turns out to have finished.
      // The list is the registry's word on everything HUI writes outside a run (title, goal), so a field it
      // no longer has is gone here too; only this pane's live status and interruption stay its own.
      if (listed) this.conversation.select({ ...listed, status: selected.status, interrupted: selected.interrupted && listed.interrupted });
      const shellStatus = selected && this.paneGroups.flatMap((group) => group.sessions).find((session) => session.id === selected.id)?.status;
      if (selected && shellStatus) this.reopenIfRestarted(selected.id, shellStatus);
      this.sessions.loading = false;
      this.openPendingSession();
    }
    const queueEditChanged = this.renderedQueueEditingId !== this.composer.queueEditingId;
    this.renderedQueueEditingId = this.composer.queueEditingId;
    if (queueEditChanged && this.embeddedPane) {
      this.dispatchEvent(new CustomEvent("hui-queue-edit-retention", { bubbles: true }));
    }
    if (
      this.embeddedPane &&
      changed.has("paneSessionId") &&
      this.paneSessionId &&
      this.paneSessionId !== this.conversation.selected?.id &&
      this.paneSessionId !== this.pendingSessionId
    ) {
      this.applyNavigation({ kind: "session", id: this.paneSessionId });
    }
    // Check after pane synchronization: removing its last goal/plan also removes the surface without a hide event.
    // Restoring a child later must start closed, not inherit the removed surface's lazy rows.
    if (this.runStatusOpenFor && !this.conversation.selected?.goal && !this.conversation.selected?.progress
      && !this.childSessions.length && !this.watchers.items.length
      && !latestSubagentBatch(this.conversation.subagents, Date.now()).length) this.runStatusOpenFor = "";
  }

  /** Lit cannot autofocus a field that appears on a later render, and typing
   * straight into a rename is the whole point of an inline field. */
  override updated(changed: PropertyValues) {
    this.voiceMode.sync();
    this.setVoiceLevel(this.voiceMode.level());
    this.flushPendingLaunch();
    this.syncLiveClock();
    // A render can redraw the sidebar or main beneath an open phone drawer without the drawer's own state changing
    // (a chat → Agents navigation stays view home, a roster that finishes loading swaps the placeholder), and the
    // fresh trigger and main carry the static closed attributes. The shell's marker answers a closed drawer in one
    // read, so only an open one is looked up and re-synced, without moving focus.
    if (this.mobileNavLayout && !this.embeddedPane) {
      const shell = this.renderRoot.querySelector<HTMLElement>(".hui-workspace > .app-shell");
      if (shell?.hasAttribute("data-hui-drawer-open")) {
        const drawer = shell.querySelector<HTMLElement>('.sidebar[data-open="true"]');
        if (drawer) syncNavigationDrawerControls(drawer);
      }
    }
    if (this.embeddedPane) {
      const connection = `${this.paneSessionId}\0${this.paneCanAccessFiles()}`;
      if (connection !== this.renderedFilesConnection) {
        this.renderedFilesConnection = connection;
        this.dispatchEvent(new Event("hui-files-connection", { bubbles: true, composed: true }));
      }
      // The Work pane beside this chat names the conversation's model: report it when the provider or the name
      // changed. Snapshots hand over a fresh object every time, so identity would report on every update.
      if (changed.has("paneSessionId")) this.announcedPaneModelKey = "";
      const model = this.conversation.currentModel;
      const modelKey = model ? `${model.provider}\u0000${model.name}` : "";
      if (this.paneSessionId && modelKey !== this.announcedPaneModelKey) {
        this.announcedPaneModelKey = modelKey;
        this.dispatchEvent(new CustomEvent<PaneModelDetail>("hui-pane-model", {
          detail: { sessionId: this.paneSessionId, model: model ? { provider: model.provider, name: model.name } : undefined },
          bubbles: true,
          composed: true,
        }));
      }
    }
    if (!this.embeddedPane) this.prunePaneModels();
    // Session and bot panes mount their own composers; this element keeps the one it renders itself and lets go of it
    // when a render or a route replaces it, or the view it belonged to is gone.
    const host = this.ownComposerHost();
    if (host !== this.composerEditorHost) {
      this.composerEditor?.destroy();
      this.composerEditorHost = host;
      this.composerEditor = host ? composerEditorFor(host) ?? null : null;
    }
    this.syncDictation(host);
    if (this.composer.pendingCommandBrowse && this.conversation.selected?.status === "idle" && !this.conversation.opening && host) {
      this.composer.browseCommands();
    }
    // A bot's chat offers GPT-Live calls once the gateway says a ChatGPT login is there.
    if (!this.embeddedPane && this.view === "bot" && !this.bots.callsStatus) void this.bots.loadCallsStatus();
    const selectedChanged = this.renderedSelected !== this.conversation.selected;
    this.renderedSelected = this.conversation.selected;
    const botsChanged = this.renderedBots !== this.bots.list;
    this.renderedBots = this.bots.list;
    if (selectedChanged || changed.has("view") || changed.has("settingsOpen") || changed.has("activeBotId") || botsChanged) {
      const activeSessionTitle = this.settingsOpen ? undefined
        : this.view === "home" ? this.conversation.selected?.title
          : this.view === "bot" ? this.activeBot()?.name
            : this.view === "bots" ? "Bots"
              : undefined;
      if (!this.embeddedPane) document.title = documentTitle(activeSessionTitle);
    }
    this.bots.showDialogs();
    this.botImports.showDialogs(this.renderRoot);
    // A selector that matches nothing walks the whole open transcript, and
    // this runs on every keystroke: query a dialog only while its state shows it.
    const worktreeDialog = this.sessions.worktreeConfirm && this.sessions.worktreeConfirm !== "merged" ? this.renderRoot.querySelector?.(".worktree-remove-dialog") : null;
    if (worktreeDialog instanceof HTMLDialogElement && !worktreeDialog.open) {
      ensureModal(worktreeDialog);
      worktreeDialog.querySelector<HTMLButtonElement>(".worktree-remove-cancel")?.focus();
    }
    const sessionsDeleteDialog = this.sessions.deleteConfirm ? this.renderRoot.querySelector?.(".sessions-delete-dialog") : null;
    if (sessionsDeleteDialog instanceof HTMLDialogElement) ensureModal(sessionsDeleteDialog);
    const deleteDialog = this.deletingFor ? this.renderRoot.querySelector?.(".delete-session-dialog") : null;
    if (deleteDialog instanceof HTMLDialogElement) {
      ensureModal(deleteDialog);
    }
    if (this.deleteNeedsFocus && this.deletingFor) {
      this.deleteNeedsFocus = false;
      const cancel = this.renderRoot.querySelector?.(".delete-session-cancel");
      if (cancel instanceof HTMLButtonElement) cancel.focus();
    }
    const questionChanged = this.renderedQuestion !== this.conversation.question;
    this.renderedQuestion = this.conversation.question;
    if (questionChanged && this.conversation.question && (!this.embeddedPane || this.paneVisible)) {
      const focus = () => {
        const questionControl = this.renderRoot.querySelector?.(QUESTION_FOCUS_SELECTOR);
        if (questionControl instanceof HTMLElement) questionControl.focus();
      };
      // The questionnaire card renders its controls in its own update, after this one.
      const card = this.renderRoot.querySelector?.<QuestionnaireCard>("hui-questionnaire-card");
      if (card) void card.updateComplete.then(focus);
      else focus();
    }
    const groupDialog = this.groupAction ? this.renderRoot.querySelector?.(".group-action-dialog") : null;
    const connectorDialog = this.connectorDialog ? this.renderRoot.querySelector?.(".connector-dialog") : null;
    const updateDialog = this.updates.open ? this.renderRoot.querySelector?.(".hui-update-dialog") : null;
    if (updateDialog instanceof HTMLDialogElement) ensureModal(updateDialog);
    const gatewayDialog = this.gateways.dialog ? this.renderRoot.querySelector?.(".gateway-dialog") : null;
    if (gatewayDialog instanceof HTMLDialogElement) ensureModal(gatewayDialog);
    if (groupDialog instanceof HTMLDialogElement) ensureModal(groupDialog);
    if (connectorDialog instanceof HTMLDialogElement) ensureModal(connectorDialog);
    const resourceReader = this.control.piResourceReader ? this.renderRoot.querySelector?.(".pi-resource-reader-modal") : null;
    if (resourceReader instanceof HTMLDialogElement) ensureModal(resourceReader);
    const commandPalette = this.commandPaletteOpen ? this.renderRoot.querySelector?.(".command-palette-dialog") : null;
    if (commandPalette instanceof HTMLDialogElement) {
      ensureModal(commandPalette);
      if (changed.has("commandPaletteOpen")) {
        const input = this.renderRoot.querySelector?.("#command-palette-input");
        if (input instanceof HTMLInputElement) input.focus();
      }
    }
    // The live compaction divider sits below the transcript rows, so its changes follow too.
    const compactionChanged = this.renderedCompaction !== this.conversation.compaction;
    this.renderedCompaction = this.conversation.compaction;
    const transcriptChanged = this.renderedTranscript !== this.conversation.transcript;
    this.renderedTranscript = this.conversation.transcript;
    // A pending question is the last interactive row before the suggested tasks, so it follows the live edge with them.
    if ((transcriptChanged || compactionChanged || questionChanged || changed.has("paneVisible")) && this.autoFollow) this.scrollToBottom();
    if (!this.renamingFor) {
      return;
    }
    const field = this.renderRoot.querySelector?.(".chat-pane__session-title-input");
    if (field instanceof HTMLInputElement && document.activeElement !== field) {
      field.focus();
      field.select();
    }
  }

  /** The text a phone's Share sheet opened this page with, `<gateway>/new-session?share=…`, and whether the address has
   * been read for it. Read once, before the route's canonicalising `replaceState` drops the query, and consumed by the
   * New Session route, so a second sync cannot seed the composer again. */
  private shareSeed: string | undefined;
  private shareSeedRead = false;
  /** The ask `/dashboard?ask=<id>` names, read from the address the same way and handed to the Dashboard when it opens. */
  private dashboardAsk: string | undefined;
  /** The lane a Factory address names, read before the route's canonicalising `replaceState` and applied with it. */
  private factoryLane: string | undefined;
  /** The decision and the draft a Factory address names beside its lane: read the same way and consumed on opening. */
  private factoryDecision: string | undefined;
  private factoryDraft: string | undefined;
  /** Settings → Factory's group-defaults write: what is in flight, and what it said. */
  @state() private factoryGroupPending = false;
  @state() private factoryGroupError = "";
  @state() private factoryGroupNotice = "";
  @state() private factoryDictatedChunk: { seq: number; text: string } | undefined;
  private factoryDictatedSeq = 0;

  private syncFromLocation() {
    const resolved = resolveNavigation(window.location.pathname);
    if (!this.embeddedPane && !this.shareSeedRead && resolved.target.kind === "page" && resolved.target.page.id === "new-session") {
      this.shareSeedRead = true;
      this.shareSeed = shareSeedFromSearch(window.location.search);
    }
    if (!this.embeddedPane && resolved.target.kind === "page" && resolved.target.page.id === "dashboard") {
      this.dashboardAsk = dashboardAskFromSearch(window.location.search);
    }
    if (!this.embeddedPane && resolved.target.kind === "page" && resolved.target.page.id === "factory") {
      this.factoryLane = factoryLaneFromSearch(window.location.search);
      this.factoryDecision = factoryDecisionFromSearch(window.location.search);
      this.factoryDraft = factoryDraftFromSearch(window.location.search);
    }
    if (resolved.target.kind === "session") {
      let saved = parseSessionLayout(window.history.state?.huiSessionLayout);
      if (!saved) try { saved = parseSessionLayout(JSON.parse(localStorage.getItem(SESSION_LAYOUT_KEY) ?? "null")); } catch { /* Use a single view. */ }
      if (saved) {
        // Terminal and browser panes saved before the Work pane move into it, without losing any.
        const migrated = migrateLayoutWorkViews(saved, this.work.panes);
        if (migrated.moved) {
          saved = migrated.layout;
          this.work.commit(migrated.store);
          this.work.layout = saved;
          this.work.persistLayout();
          window.history.replaceState({ ...window.history.state, huiSessionLayout: saved }, "");
        }
      }
      this.work.layout = showSessionLayout(saved ?? singleSessionLayout(resolved.target.id), resolved.target.id);
    }
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    // The Factory keeps the lane its address names: `/factory?lane=<id>` is the canonical Control Room address for one
    // lane, so a reload, Back and Forward all land on it again.
    const canonical = resolved.target.kind === "page" && resolved.target.page.id === "factory" && this.factoryLane
      ? `${resolved.path}?lane=${encodeURIComponent(this.factoryLane)}`
      : resolved.path;
    if (current !== canonical) {
      window.history.replaceState({ ...window.history.state, huiSessionLayout: this.work.layout }, "", canonical);
    }
    this.applyNavigation(resolved.target);
  }

  /** A marked chat link opens the desktop app through the gateway, since a browser cannot start it without a click.
   * The banner is the fallback for a host without the app. */
  private offerApp(handoff: string | undefined) {
    if (!handoff) return;
    void openChatInApp(appHandoffPath(handoff)).catch(() => { this.appLink = handoff; });
  }

  private navigate(target: NavigationTarget, replace = false) {
    // The app suggestion names one chat; moving anywhere else retires it.
    this.appLink = undefined;
    if (this.embeddedPane) {
      if (target.kind === "session") this.onPaneNavigate?.(target.id);
      else if (target.kind === "home") void this.onPaneRegistryChange?.();
      return;
    }
    if (target.kind === "session") {
      const layout = this.work.layout ?? singleSessionLayout(target.id);
      this.work.layout = showSessionLayout(layout, target.id);
      this.work.persistLayout();
    }
    const path = navigationPath(target);
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (current !== path) {
      window.history[replace ? "replaceState" : "pushState"]({ huiSessionLayout: this.work.layout }, "", path);
    }
    this.applyNavigation(target);
  }

  /** Selection is retained while another surface is open, but only the active
   * session route may replace global lifecycle and unread state with its
   * detailed stream. */
  private isSessionPresented(id: string): boolean {
    if (this.embeddedPane) return this.paneVisible && this.paneSessionId === id;
    if (this.view === "bot") return !this.settingsOpen && this.activeBot()?.sessionId === id;
    if (this.view === "bots") return false;
    if (this.view === "home" && !this.settingsOpen && this.work.layout) {
      const narrow = this.renderRoot.querySelector<SessionMultiplexer>("hui-session-multiplexer")?.narrow;
      return visibleSessionPanes(this.work.layout).some((pane) => isChatPane(pane) && pane.sessionId === id && (!narrow || pane.id === this.work.layout?.activePaneId));
    }
    const target = resolveNavigation(window.location.pathname).target;
    return target.kind === "session" && target.id === id;
  }

  private applyNavigation(target: NavigationTarget) {
    // The Software Factory's poll runs only while its page is in front: leaving it (or opening Settings, a session or
    // another destination) stops the timer and aborts the read still in flight.
    const factoryPage = target.kind === "page" && target.page.id === "factory";
    if (!factoryPage) this.factory.stop();
    if (target.kind !== "extension-page") this.activeExtensionPageId = "";
    if (target.kind === "settings") {
      this.settingsPage = target.page;
      this.settingsOpen = true;
      this.loadSettingsData();
      if (target.page === "connection") void this.gateways.checkKnown();
      if (target.page === "appearance") this.control.loadPreviews();
      if (target.page === "notifications") this.control.loadPushStatus();
      if (target.page === "diagnostics") this.loadOperationalData();
      if (target.page === "worktrees") this.sessions.openWorktrees();
      if (target.page === "automation") this.automation.startPolling();
      else this.automation.stopPolling();
      if (target.page === "factory") {
        this.factory.start();
        this.readFactoryPipelines(true);
        void this.factory.loadPools();
      } else {
        this.factory.stop();
      }
      return;
    }

    this.settingsOpen = false;
    this.automation.stopPolling();
    if (target.kind === "bots") {
      if (this.embeddedPane) {
        this.navigate({ kind: "home" }, true);
        return;
      }
      this.conversation.suspend();
      this.resetSessionEphemeral();
      this.pendingSessionId = "";
      this.activePage = undefined;
      this.activeBotId = "";
      this.view = "bots";
      this.setSidebarTab("bots");
      this.ensureBots();
      this.syncBotPanelData();
      return;
    }
    if (target.kind === "bot") {
      // An embedded pane has no bots: a bot's address lands on the normal home there.
      if (this.embeddedPane) {
        this.navigate({ kind: "home" }, true);
        return;
      }
      this.conversation.suspend();
      this.resetSessionEphemeral();
      this.pendingSessionId = "";
      this.activePage = undefined;
      if (this.view !== "bot" || this.activeBotId !== target.id) {
        this.bots.resetPanel();
        // A previous bot's run state never leaks into another bot's panel or its toggle's dot.
        this.botPaneRunStatus = undefined;
        this.botTools.reset(target.id);
        this.botTriggers.reset(target.id);
        this.botFacts.reset(target.id);
      }
      this.activeBotId = target.id;
      this.view = "bot";
      this.setSidebarTab("bots");
      this.ensureBots();
      this.syncBotPanelData();
      return;
    }
    if (target.kind === "extension-page") {
      this.conversation.suspend();
      this.resetSessionEphemeral();
      this.pendingSessionId = "";
      this.activePage = undefined;
      this.activeExtensionPageId = target.id;
      this.view = "surface";
      return;
    }
    if (target.kind === "page") {
      this.conversation.suspend();
      this.resetSessionEphemeral();
      if (target.page.id === "new-session") {
        // A share's text seeds the composer ahead of any draft the form already holds, and only once: the address that
        // carried it is canonical again by now, so a popstate or a later visit must not paste it a second time.
        const seed = this.shareSeed;
        this.shareSeed = undefined;
        this.composer.switchDraft(NEW_SESSION_DRAFT_KEY, seed);
        // Every way into the form open it where Settings says a new session starts; the control on the form then moves it.
        this.launcher.selectDefaultAutonomousMode(this.control.settings.sessions.autonomousDefault);
        this.loadLaunchPreferences();
        this.launcher.requestCheckout(this.launcher.defaults?.cwd ?? "~/");
        this.launcher.loadWorkers();
      }
      this.pendingSessionId = "";
      this.activePage = target.page;
      this.view = "surface";
      if (isPiSurface(target.page)) this.control.loadControlSurfaceData();
      if (isObservabilitySurface(target.page) || isOwnedSurface(target.page)) this.loadOperationalData();
      if (target.page.id === "factory") {
        this.factory.start();
        this.factoryLane = factoryLaneFromSearch(window.location.search);
        this.factory.selectLane(this.factoryLane ?? null);
        const decision = this.factoryDecision;
        const draft = this.factoryDraft;
        this.factoryDecision = undefined;
        this.factoryDraft = undefined;
        this.factory.setDecisionFocus(decision ?? null);
        this.factory.setDraftFocus(draft ?? null);
        this.readFactoryPipelines(true);
        void this.factory.loadPools();
        void this.ensureFactoryChiefChat();
        this.launcher.loadWorkers();
        this.suggestions.ensureJiraKnown();
      }
      if (target.page.id === "dashboard") {
        this.dashboard.start();
        // A link names one decision: the page shows its work, opens that card's context and marks it. Any other visit
        // opens the page with nothing marked.
        const focus = this.dashboardAsk;
        this.dashboardAsk = undefined;
        this.dashboard.focusAsk(focus ?? null);
      }
      if (target.page.id === "cron" || target.page.id === "tasks") {
        this.automation.load();
        this.automation.startPolling();
      }
      return;
    }
    if (target.kind === "session") {
      this.activePage = undefined;
      this.view = "home";
      this.pendingSessionId = target.id;
      if (this.conversation.selected?.id === target.id) {
        this.pendingSessionId = "";
        // New session keeps the selection but owns the composer; returning to
        // the same session must restore that session's draft key.
        this.composer.switchDraft(sessionDraftKey(target.id));
        if (this.embeddedPane && !this.conversation.streamOpen) void this.conversation.open(target.id);
        return;
      }
      this.openPendingSession();
      return;
    }

    this.pendingSessionId = "";
    this.activePage = undefined;
    this.view = "home";
    this.clearSessionState();
  }

  private openPendingSession() {
    const id = this.pendingSessionId;
    if (!id) {
      return;
    }
    const session = this.sessions.groups.flatMap((group) => group.sessions).find((item) => item.id === id)
      ?? (this.paneSession?.id === id ? this.paneSession : undefined);
    if (session) {
      this.pendingSessionId = "";
      // A bot's chat opens as the bot (with its panel) wherever it is linked from.
      if (!this.embeddedPane && session.bot) {
        this.navigate({ kind: "bot", id: session.bot.id }, true);
        return;
      }
      this.activateSession(session);
      return;
    }
    if (!this.sessions.loading && !this.sessions.error) {
      this.navigate({ kind: "home" }, true);
    }
  }

  private selectView = (_view: NavId) => {
    this.navigate({ kind: "home" });
  };

  private openCommandPalette() {
    if (this.renderRoot.querySelector("dialog[open]")) return;
    this.commandPaletteReturnFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : undefined;
    this.commandPaletteQuery = "";
    this.commandPaletteActiveIndex = 0;
    this.commandPaletteOpen = true;
  }

  private closeCommandPalette = () => {
    const dialog = this.renderRoot.querySelector?.(".command-palette-dialog");
    if (dialog instanceof HTMLDialogElement) closeModal(dialog);
    this.commandPaletteOpen = false;
    this.commandPaletteQuery = "";
    const trigger = this.commandPaletteReturnFocus;
    this.commandPaletteReturnFocus = undefined;
    queueMicrotask(() => {
      if (trigger?.isConnected) trigger.focus();
    });
  };

  private selectCommandPaletteAction = (action: CommandPaletteAction) => {
    const dialog = this.renderRoot.querySelector?.(".command-palette-dialog");
    if (dialog instanceof HTMLDialogElement) closeModal(dialog);
    this.commandPaletteOpen = false;
    this.commandPaletteQuery = "";
    this.commandPaletteReturnFocus = undefined;
    switch (action.kind) {
      case "page":
        this.openPage(action.page);
        break;
      case "settings":
        this.openSurfaceSettings(action.page);
        break;
      case "bot":
        this.navigate({ kind: "bot", id: action.bot.id });
        break;
      case "session":
        this.selectSession(action.session);
        break;
    }
  };

  private commandPalette() {
    return renderCommandPalette({
      open: this.commandPaletteOpen,
      query: this.commandPaletteQuery,
      activeIndex: this.commandPaletteActiveIndex,
      pages: HUI_PAGES,
      groups: this.listedGroups,
      bots: this.bots.list,
      onQuery: (query) => {
        this.commandPaletteQuery = query;
        this.commandPaletteActiveIndex = 0;
      },
      onActiveIndex: (index) => {
        this.commandPaletteActiveIndex = index;
      },
      onSelect: this.selectCommandPaletteAction,
      onClose: this.closeCommandPalette,
    });
  }

  private openPage = (page: HuiPage) => {
    if (isRoutablePage(page)) {
      this.navigate({ kind: "page", page });
    }
  };

  private updateSearch = (search: string) => {
    this.search = search;
  };

  private toggleMenu = (sessionId: string) => {
    this.menuFor = this.menuFor === sessionId ? "" : sessionId;
  };

  /** Session mutations are initiated from the sidebar menu; the chat header
   * only renders the temporary editor while a rename is in progress. */
  private renameFromMenu = (session: SessionView) => {
    this.menuFor = "";
    if (!this.embeddedPane) {
      void this.withSessionPane(session, (app) => app.renameFromMenu(session));
      return;
    }
    this.activateSession(session);
    this.renamingFor = session.id;
  };

  private togglePin = (session: SessionView) => {
    this.menuFor = "";
    void renameSession(session.id, { pinned: !session.pinned })
      .then(() => this.refreshSessions())
      .catch((error: unknown) => {
        this.reportOperationError(error, "Could not pin that session.");
      });
  };

  /** A session's menu patch: an unread mark, an icon or its archive. The success message is the outcome the first two
   * report; an archive speaks for itself through its Restore notice, and a restore made from the Sessions page closes
   * that notice before it reports. */
  private setSessionMetadata = (
    session: SessionView,
    patch: { unread?: boolean; archived?: boolean; icon?: string },
    success: string,
  ) => {
    this.menuFor = "";
    void renameSession(session.id, patch)
      .then((updated) => {
        if (this.conversation.selected?.id === updated.id) this.conversation.select(updated);
        if (patch.archived === true) {
          // The archive notice says what happened, and an outcome the operator just triggered stays where it is and waits
          // behind the archive: archiving is not a reason to clear it.
          this.sessions.showArchived(updated);
        } else {
          // A restore made from the Sessions page closes the archive notice it started from first, so the report is the
          // notice that follows it rather than one that waits behind it.
          if (patch.archived === false) this.sessions.dismissArchivedSession(updated.id);
          this.sessions.notify(success);
        }
        const tree = sessionTreeIds(this.sessions.groups.flatMap((group) => group.sessions), updated.id);
        if (patch.archived === true && this.work.layout) {
          for (const pane of sessionPanes(this.work.layout)) {
            if (tree.has(pane.sessionId)) this.work.layout = closeSessionPane(this.work.layout, pane.id);
          }
          this.work.persistLayout();
        }
        if (patch.archived === true && this.conversation.selected && tree.has(this.conversation.selected.id)) {
          this.clearSessionState();
          this.navigate({ kind: "home" }, true);
        }
        return this.refreshSessions();
      })
      .catch((error: unknown) => {
        this.sessions.notify(error instanceof Error ? error.message : "Could not update that session.", true);
      });
  };

  private copySession = (session: SessionView, action: SessionCopyAction) => {
    if (!this.embeddedPane && action === "markdown") {
      void this.withSessionPane(session, (app) => app.copySession(session, action));
      return;
    }
    this.menuFor = "";
    const text = action === "id"
      ? session.id
      : action === "jira"
        ? session.jiraIssues?.at(-1)?.url ?? ""
      : action === "link"
        ? new URL(navigationPath({ kind: "session", id: session.id }), window.location.href).href
        : this.conversation.selected?.id === session.id
          ? transcriptAsMarkdown(this.conversation.transcript)
          : "";
    if (!text) {
      this.sessions.notify("Open the conversation before copying it as Markdown.", true);
      return;
    }
    void writeClipboardText(text).then((copied) => {
      if (!copied) throw new Error("Clipboard write failed");
      this.sessions.notify(sessionCopiedNotice(action));
    }).catch(() => {
      this.sessions.notify("Could not copy to the clipboard.", true);
    });
  };

  private openSessionElsewhere = (session: SessionView, action: SessionOpenAction) => {
    this.menuFor = "";
    if (action === "jira") {
      const issue = session.jiraIssues?.at(-1);
      if (issue) window.open(issue.url, "_blank", "noopener,noreferrer");
      return;
    }
    if (action === "editor") {
      window.location.href = `vscode://file${encodeURI(session.cwd)}`;
      return;
    }
    const path = navigationPath({ kind: "session", id: session.id });
    window.open(path, "_blank", action === "window" ? "popup,noopener,noreferrer" : "noopener,noreferrer");
  };

  private openJiraCreate = (session: SessionView) => {
    this.menuFor = "";
    this.jiraDialogs.openCreate(session);
  };

  private openJiraLink = (session: SessionView) => {
    this.menuFor = "";
    this.jiraDialogs.openLink(session);
  };

  private renderJiraLinkDialog() {
    if (!this.jiraDialogs.link) return null;
    return html`<hui-jira-link-dialog
      .session=${this.jiraDialogs.link}
      .onClose=${this.jiraDialogs.closeLink}
      .onLinked=${this.jiraDialogs.linked}
      .onOpenSettings=${() => this.openSurfaceSettings("integrations")}
    ></hui-jira-link-dialog>`;
  }

  private renderJiraCreateDialog() {
    const create = this.jiraDialogs.create;
    if (!create) return null;
    return html`<hui-jira-create-dialog
      .session=${create.session}
      .suggestion=${create.suggestion}
      .onClose=${this.jiraDialogs.closeCreate}
      .onCreated=${this.jiraDialogs.created}
      .onOpenSettings=${() => this.openSurfaceSettings("integrations")}
    ></hui-jira-create-dialog>`;
  }

  /** Add and Edit share one dialog, opened by the sidebar's gateway menu and by Settings → Gateway. */
  private renderGatewayDialog() {
    const dialog = this.gateways.dialog;
    if (!dialog) return null;
    return renderGatewayDialog({
      dialog,
      onName: (name) => this.gateways.setDialogName(name),
      onAddress: (address) => this.gateways.setDialogAddress(address),
      onClose: this.gateways.closeGatewayDialog,
      onSubmit: () => void this.gateways.submitGatewayDialog(),
    });
  }

  private moveSession = (session: SessionView, group: string) => {
    if (this.sessionMovePendingId || session.group === group) return;
    this.menuFor = "";
    this.draggingSessionId = "";
    this.sessionDropTarget = "";
    this.sessionMovePendingId = session.id;
    this.sessions.notify(`Moving ${session.title}…`);
    void renameSession(session.id, { group })
      .then((updated) => {
        if (this.conversation.selected?.id === updated.id) this.conversation.select({ ...this.conversation.selected, group: updated.group });
        this.sessions.notify(`Moved ${updated.title} to ${sessionGroupLabel(updated.group)}.`);
        return this.refreshSessions();
      })
      .catch((error: unknown) => {
        this.sessions.notify(error instanceof Error ? error.message : "Could not move that session.", true);
      })
      .finally(() => {
        this.sessionMovePendingId = "";
      });
  };

  /** Reorders custom groups. OTHER as the target means "move to the end",
   * because it always renders last. The confirmed server order replaces the
   * local one; nothing is shown optimistically. */
  private reorderGroup = (group: string, target: GroupDropTarget) => {
    if (this.groupReorderPending) return;
    const order = customGroupOrder(this.sessions.groups);
    const next = target.group === "ungrouped"
      ? order.at(-1) === group || !order.includes(group) ? undefined : [...order.filter((label) => label !== group), group]
      : moveGroupLabel(order, group, target.group, target.position);
    this.draggingGroup = "";
    this.groupDropTarget = undefined;
    if (!next) return;
    this.sessions.closeGroupMenu();
    this.groupReorderPending = true;
    this.sessions.notify(`Moving ${sessionGroupLabel(group)}…`);
    void reorderSessionGroups(next)
      .then(({ revision, groups }) => {
        this.sessions.receive(revision, groups);
        this.sessions.notify(`Moved ${sessionGroupLabel(group)}.`);
      })
      .catch((error: unknown) => {
        this.sessions.notify(error instanceof Error ? error.message : "Could not reorder the groups.", true);
        return this.refreshSessions(true);
      })
      .finally(() => {
        this.groupReorderPending = false;
      });
  };

  /** Deleting is destructive, so the sidebar action opens a confirmation
   * dialog in the active chat rather than deleting straight from a row. */
  private deleteFromMenu = (session: SessionView) => {
    this.menuFor = "";
    if (!this.embeddedPane) {
      void this.withSessionPane(session, (app) => app.deleteFromMenu(session));
      return;
    }
    this.deleteReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    this.activateSession(session);
    this.deletingFor = session.id;
    this.deleteNeedsFocus = true;
  };

  /* ── sessions ─────────────────────────────────────────────────────────── */

  private selectSession = (session: SessionView) => {
    if (this.embeddedPane && this.onPaneNavigate) {
      this.onPaneNavigate(session.id);
      return;
    }
    // Choosing a conversation shows its chat; its Work pane stays one selector choice away on narrow screens.
    this.work.hideNarrow();
    this.navigate({ kind: "session", id: session.id });
  };

  /** Opens a session a page's own link named: the collaborative way when the registry holds it, and the route itself
   * when it does not, so a link never depends on a registry frame that has not arrived. */
  private openSessionById = (id: string) => {
    const session = this.sessions.groups.flatMap((group) => group.sessions).find((entry) => entry.id === id);
    if (session) this.selectSession(session);
    else this.navigate({ kind: "session", id });
  };

  private openSplitSession = (session: SessionView) => {
    if (this.embeddedPane || !this.conversation.selected) return;
    const layout = this.work.layout ?? singleSessionLayout(this.conversation.selected.id);
    this.work.commitLayout(splitSessionPane(layout, layout.activePaneId, session.id, "right"));
  };

  private showSession(id: string) {
    this.conversation.select(this.sessions.groups.flatMap((group) => group.sessions).find((session) => session.id === id));
    this.pendingSessionId = this.conversation.selected ? "" : id;
    this.view = "home";
    this.activePage = undefined;
    this.settingsOpen = false;
  }

  /* ── Work pane ────────────────────────────────────────────────────────── */

  /** The conversation the Work pane follows: the focused chat pane's. */
  private workSessionId(): string | undefined {
    if (this.embeddedPane || this.view !== "home" || this.settingsOpen || !this.conversation.selected || !this.work.layout) return undefined;
    return activeSessionPane(this.work.layout).sessionId;
  }

  /**
   * A file reference clicked in a conversation's chat (`components/file-link.ts`): show it in that conversation's
   * Files view — the active one, else its first, else a new one — opening the Work pane (or, on narrow screens, the
   * Work destination) the way any Work view does.
   */
  private paneCanAccessFiles(): boolean {
    return !this.paneBot && this.conversation.selected?.id === this.paneSessionId
      && !this.conversation.opening && this.conversation.connection === "live";
  }

  private canAccessFiles(sessionId: string): boolean {
    if (!this.work.layout) return false;
    const active = activeSessionPane(this.work.layout);
    const root = active.sessionId === sessionId
      ? this.renderRoot.querySelector(`[data-session-pane="${CSS.escape(active.id)}"]`)
      : this.renderRoot;
    return [...(root?.querySelectorAll<HuiApp>(".chat-pane-cache__pane > hui-app") ?? [])]
      .some((app) => app.paneSessionId === sessionId && app.paneCanAccessFiles());
  }

  private readonly onFilesConnection = () => this.requestUpdate();

  /** A chat pane reported its conversation's model: keep the last one per session and redraw the Work pane only
   * when the provider or the name really changed. */
  private readonly onPaneModel = (event: Event) => {
    const detail = (event as CustomEvent<PaneModelDetail>).detail;
    if (!detail?.sessionId) return;
    const current = this.paneModels.get(detail.sessionId);
    const next = detail.model ? { provider: detail.model.provider, name: detail.model.name } : undefined;
    if (current?.provider === next?.provider && current?.name === next?.name) return;
    if (next) this.paneModels.set(detail.sessionId, next);
    else this.paneModels.delete(detail.sessionId);
    this.requestUpdate();
  };

  private readonly onOpenFileRequest = (event: Event) => {
    const detail = (event as CustomEvent<OpenFileDetail>).detail;
    if (this.embeddedPane || !detail?.sessionId || !this.work.layout) return;
    if (!this.canAccessFiles(detail.sessionId)) return;
    event.stopPropagation();
    void this.work.openFile(detail);
  };

  private readonly onOpenArtifactRequest = (event: Event) => {
    const detail = (event as CustomEvent<OpenArtifactDetail>).detail;
    if (this.embeddedPane || !detail?.sessionId || !this.work.layout) return;
    event.stopPropagation();
    this.work.openArtifact(detail);
  };

  private focusActiveComposer() {
    void this.updateComplete.then(() => {
      const app = this.activePaneApp();
      // A bot's chat, or the only chat, is rendered by this element itself. A split layout is not: its composers belong
      // to pane apps, and this element's light DOM holds every pane's copy, so the fallback would focus the first one.
      const host = app?.querySelector<HTMLElement>("[data-composer-editor]")
        ?? (this.work.layout ? undefined : this.renderRoot.querySelector<HTMLElement>("[data-composer-editor]"));
      const editor = host ? composerEditorFor(host) : undefined;
      if (editor) editor.focus();
      else app?.querySelector<HTMLElement>(".chat-pane__header")?.focus({ preventScroll: true });
    });
  }

  /** The app that owns the one call: the top-level one, which a pane reaches through its ancestors. */
  private callShell(): HuiApp | undefined {
    if (!this.embeddedPane) return this;
    const shell = this.parentElement?.closest("hui-app");
    return shell instanceof HuiApp ? shell : undefined;
  }

  /** A call is using the microphone. The call lives in the top-level app, so a pane asks the shell around it. */
  private callRunning(): boolean {
    const phase = this.callShell()?.voice.call?.state.phase;
    return phase !== undefined && phase !== "failed" && phase !== "ended";
  }

  /** A transcript goes where the caret is in the composer this app draws, and never sends. */
  private insertDictation(text: string) {
    if (this.factory.newLaneOpen) {
      this.factoryDictatedSeq += 1;
      this.factoryDictatedChunk = { seq: this.factoryDictatedSeq, text };
      return;
    }
    const host = this.ownComposerHost();
    const editor = host ? composerEditorFor(host) : undefined;
    if (editor && insertDictation(editor.control, text)) editor.focus();
  }

  /** A dictation belongs to the draft it started in: leaving that composer, or a call taking the microphone, drops it. */
  private syncDictation(host: HTMLElement | null) {
    const scope = host ? this.composer.draftKey : "";
    const moved = scope !== this.dictationScope;
    this.dictationScope = scope;
    const { phase } = this.dictation.state;
    if (moved || (this.callRunning() && (phase === "requesting" || phase === "recording"))) this.dictation.cancel();
  }

  /** The conversation's call from its composer: a bot's chat too (whose header holds the same call in its ⋯ menu),
   * and one live session at a time, so pressing it while another call runs ends that call with a sentence. */
  private liveVoiceProps(): HomeProps["liveVoice"] {
    const session = this.conversation.selected;
    const shell = this.callShell();
    if (!session || !shell) return undefined;
    const call = shell.voice.call;
    if (call?.bot.sessionId === session.id) return { state: "live", press: () => shell.voice.expand() };
    if (session.status === "disconnected") {
      return { state: "idle", reason: "HUI is disconnected from the machine this conversation runs on.", press: () => shell.startSessionCall(session) };
    }
    return { state: "idle", press: () => shell.startSessionCall(session) };
  }

  /**
   * The one call this app places: a bot's chat starts its bot's call (so the composer's button and its ⋯ menu entry
   * are never two calls), and any other conversation starts its own live session through the gateway's session route.
   * A call already up elsewhere is replaced, and the new one opens with the sentence that says so: the operator
   * pressed this to talk now.
   */
  private startSessionCall(session: Pick<SessionView, "id" | "title">) {
    const bot = this.bots.list.find((candidate) => candidate.sessionId === session.id);
    const started = bot
      ? this.voice.startCall({ kind: "bot", id: bot.id, sessionId: bot.sessionId, name: bot.name }, { replace: true })
      : this.voice.startCall({ kind: "session", id: session.id, sessionId: session.id, name: session.title?.trim() || "This conversation" }, { replace: true });
    if (!started) {
      this.sessions.notify(`Hang up the call with ${this.voice.call?.bot.name ?? "the other one"} first.`, true);
      return;
    }
    // A call started from this button takes the focus the overlay needs: it covers the editor that was focused, and
    // leaving focus behind it would keep the chat typing into an editor nobody can see. A call is only placed from a
    // composer on screen, so no panel is hiding this view.
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(".bot-call__control--hangup, .bot-call__close")?.focus());
  }

  /** What the composers draw for the microphone. */
  private dictationProps(): NonNullable<HomeProps["dictation"]> {
    const { phase, error, latched, enabled, reason } = this.dictation.state;
    return {
      state: { phase, error, latched, enabled, reason },
      press: () => this.dictation.press(),
      release: () => this.dictation.release(),
      toggle: () => this.dictation.toggle(),
      cancel: () => this.dictation.cancel(),
    };
  }

  /** The composer's props, where a send first drops a dictation still in flight: it never sends, and a send never waits for it. */
  private composerProps() {
    const props = this.composer.props();
    return { ...props, liveVoice: this.liveVoiceProps(), onSendPrompt: ((...args: Parameters<typeof props.onSendPrompt>) => {
      this.dictation.cancel();
      // A call that hears this conversation takes the typed words itself: the live model gets them on its data
      // channel and the call's record keeps them, and nothing is sent as a prompt on top.
      if (this.sayToCall(args[0])) return;
      props.onSendPrompt(...args);
    }) as typeof props.onSendPrompt };
  }

  /** What the operator typed, into the call that hears this conversation. False when no call here hears it: another
   * conversation's call, or no call at all, leaves the send as it was. */
  private sayToCall(text: string): boolean {
    const sessionId = this.conversation.selected?.id;
    if (!sessionId || !text.trim()) return false;
    const shell = this.embeddedPane ? this.parentElement?.closest("hui-app") : this;
    const call = shell instanceof HuiApp ? shell.voice.call : undefined;
    if (!call || call.bot.sessionId !== sessionId) return false;
    if (!(shell as HuiApp).voice.say(text)) return false;
    this.composer.setDraft("");
    this.composer.attachments = [];
    this.requestUpdate();
    return true;
  }

  /** The composer host this element renders itself: a pane app's copy lives inside another `hui-app`, and the shell's
   * light DOM reaches every pane's, so the nearest app ancestor decides whose host it is. */
  private ownComposerHost(): HTMLElement | null {
    const current = this.composerEditorHost;
    if (current?.isConnected && current.closest("hui-app") === this) return current;
    const host = this.renderRoot.querySelector<HTMLElement>("[data-composer-editor]");
    return host && host.closest("hui-app") === this ? host : null;
  }

  /** The element the update dialog hands focus back to: the composer textarea, not the host around it. */
  private composerFocusTarget(): HTMLElement | null {
    const host = this.composerEditorHost;
    if (!host) return null;
    return host.querySelector<HTMLElement>(":scope > textarea");
  }

  private dropSession = (id: string, paneId: string, zone: DropZone) => {
    if (!this.work.layout || !this.sessions.groups.some((group) => group.sessions.some((session) => session.id === id))) return;
    this.draggingSessionId = "";
    this.work.dropSession(id, paneId, zone);
  };

  private activePaneApp(): HuiApp | undefined {
    const id = this.work.layout?.activePaneId;
    return id ? this.renderRoot.querySelector<HuiApp>(
      `[data-session-pane="${CSS.escape(id)}"] .chat-pane-cache__pane--visible > hui-app`,
    ) ?? undefined : undefined;
  }

  private async withSessionPane(session: SessionView, action: (app: HuiApp) => void) {
    this.selectSession(session);
    await this.updateComplete;
    await this.renderRoot.querySelector<SessionMultiplexer>("hui-session-multiplexer")?.updateComplete;
    const app = this.activePaneApp();
    if (app) {
      await app.updateComplete;
      action(app);
    }
  }

  private activateSession(session: SessionView) {
    if (!this.embeddedPane) {
      this.conversation.select(session);
      this.view = "home";
      this.work.layout ??= singleSessionLayout(session.id);
      return;
    }
    if (session.id === this.conversation.selected?.id) {
      // Already selected, including while its open request is pending. Starting
      // a duplicate would race two responses and two event subscriptions.
      this.view = "home";
      return;
    }
    this.resetSessionEphemeral();
    this.composer.switchDraft(sessionDraftKey(session.id));
    this.view = "home";
    this.conversation.select(session);
    void this.conversation.open(session.id);
  }

  private adoptRunEvent(event: RuntimeEvent) {
    if (event.type === "queue_update") this.composer.adoptQueue(event.queue);
    if (event.type === "tool_end") {
      const connectors = this.embeddedPane ? this.paneConnectors ?? [] : this.connectors.connectors;
      this.refreshConnectorsAfterAuthFailure(toolRowAuthFailureIds(connectors, {
        name: event.name,
        ...(event.output !== undefined ? { output: event.output } : {}),
        ...(event.details !== undefined ? { details: event.details } : {}),
        ...(event.failed !== undefined ? { failed: event.failed } : {}),
      }));
    }
    if (event.type !== "notice" && event.type !== "settled" && event.type !== "error") return;
    const next = noteAfterEvent({ note: this.note, noteLevel: this.noteLevel, recoveryNotice: this.recoveryNotice }, event);
    const changed = next.note !== this.note || next.noteLevel !== this.noteLevel || next.recoveryNotice !== this.recoveryNotice;
    this.recoveryNotice = next.recoveryNotice;
    // A settle with nothing to withdraw leaves the note (and the notice it is drawn in) exactly as the operator left it:
    // re-showing it would undo a dismissal, and a new notice event re-shows the same words even when they did not change.
    if (event.type === "notice" || changed) this.showNote(next.note, next.noteLevel);
  }

  /** A connector tool call that failed for missing sign-in turns the gateway's connector to `needs-auth`; the page
   * may have read its connector list before that, so re-read it once a failure names a connector whose snapshot does
   * not show it signed out (a split pane asks the shell, which owns the list). */
  private refreshConnectorsAfterAuthFailure(ids: readonly string[]): void {
    if (!ids.length) return;
    const connectors = this.embeddedPane ? this.paneConnectors ?? [] : this.connectors.connectors;
    if (!connectorsNeedRefresh(connectors, ids)) return;
    if (this.embeddedPane) this.onPaneConnectorRefresh?.();
    else void this.connectors.load(true);
  }

  private followConversationStatus(id: string, status: SessionStatus, interrupted: SessionView["interrupted"]) {
    this.composer.followStatus(status);
    // Keep the sidebar dot honest without a full re-fetch.
    this.sessions.showStatus(id, status, interrupted);
  }

  private isUpdateSession(session: SessionView | undefined): boolean {
    return session?.title === HUI_UPDATE_SESSION_TITLE && session.group === "";
  }

  /** Update is an HUI operation, but it still gets a durable, retryable home
   * in the session list. The session is opened without an initial prompt: the
   * visible `/update` stays in its composer and is never sent to PI. */
  private async openUpdateSession(command: "update" | "check"): Promise<boolean> {
    const draft = command === "check" ? "/update --check" : "/update";
    const activeSessionView = this.view === "home" && this.activePage === undefined && !this.settingsOpen;
    const sourceOwner = !this.embeddedPane && activeSessionView ? this.activePaneApp() ?? this : this;
    if (activeSessionView && this.isUpdateSession(this.conversation.selected)) {
      sourceOwner.composer.updateDraft(draft);
      return true;
    }
    if (this.updateSessionCreating) return false;
    const sourceDraftKey = sourceOwner.composer.draftKey;
    const sourceDraft = sourceOwner.composer.draft;
    const activeSession = activeSessionView ? this.conversation.selected : undefined;
    this.updateSessionCreating = true;
    try {
      const session = await createSession({
        cwd: activeSession?.cwd || this.launcher.defaults?.cwd || "~/",
        title: HUI_UPDATE_SESSION_TITLE,
        group: "",
      });
      await this.refreshSessions();
      const refreshed = this.sessions.groups.flatMap((group) => group.sessions).find((candidate) => candidate.id === session.id) ?? session;
      // The command was consumed by HUI, not by the source session. Remove
      // only that exact command draft; an unrelated draft from Review update
      // must survive the session switch.
      if (sourceOwner.composer.draftKey === sourceDraftKey && sourceOwner.composer.draft === sourceDraft && sourceDraft.trim() === draft) {
        sourceOwner.composer.draftEdit += 1;
        sourceOwner.composer.setDraft("");
        void sourceOwner.composer.persistDraft(sourceDraftKey, "", []);
      }
      this.resetSessionEphemeral();
      if (this.embeddedPane) this.composer.switchDraft(sessionDraftKey(refreshed.id));
      this.view = "home";
      this.conversation.select(refreshed);
      this.navigate({ kind: "session", id: refreshed.id });
      if (this.embeddedPane) {
        await this.composer.persistDraft(sessionDraftKey(refreshed.id), draft, []);
      } else await this.withSessionPane(refreshed, (app) => app.composer.updateDraft(draft));
      return true;
    } catch (error) {
      this.showLaunchOrChatNote(error instanceof Error ? error.message : "Could not create the HUI update session.", "error");
      return false;
    } finally {
      this.updateSessionCreating = false;
    }
  }

  private handleUpdateCommand(text: string, attachments: readonly Attachment[] = []): boolean {
    const command = parseUpdateCommand(text);
    if (!command) return false;
    if (command === "invalid" || attachments.length) {
      this.showLaunchOrChatNote("Use /update or /update --check, without attachments. This command is handled by HUI, not the model.", "error");
      return true;
    }
    if (this.embeddedPane && this.onPaneUpdate) return this.onPaneUpdate(text, attachments);
    this.showNote("");
    this.composer.closeCommands();
    this.updates.review(this.composerFocusTarget(), command === "check", () => this.openUpdateSession(command));
    return true;
  }

  private reviewUpdate = () => {
    this.updates.review(document.activeElement instanceof HTMLElement ? document.activeElement : null, false, () => this.openUpdateSession("update"));
  };

  /**
   * The pipeline reads the Factory screens make: the global layers, then the repository each session group names, so a
   * repository's own `.hui/factory.yaml` is listed and a broken one refuses instead of drawing an empty list.
   * Settings → Factory lists and binds them; the Factory page carries the same list for the New Agent Lane and Send to
   * Factory pickers it serves, neither of which names a group's repository of its own.
   */
  private factoryPipelineQueries(): readonly FactoryPipelineQuery[] {
    return pipelineQueriesForGroups(this.listedGroups);
  }

  /**
   * Reads the pipelines the Factory screen in front names. The queries it last read are remembered, so a render of a
   * steady page reads nothing twice while the session registry arriving after a fresh load — a screen entered before the
   * groups it names were known — reads the repositories again. `force` is the operator's own reason to read: entering
   * the page, Refresh and a saved group's Factory defaults.
   */
  private readFactoryPipelines(force = false): void {
    // Only a live screen reads: `labs.factory` on, and the same screen test the controller's own `active` makes, so a
    // key is never recorded for a read that was not issued.
    if (this.control.settings.labs.factory !== true) return;
    const settings = this.settingsOpen && this.settingsPage === "factory";
    const page = !this.settingsOpen && this.view === "surface" && this.activePage?.id === "factory";
    if (!settings && !page) return;
    const queries = this.factoryPipelineQueries();
    const key = JSON.stringify(queries);
    if (!force && key === this.factoryPipelinesRead) return;
    this.factoryPipelinesRead = key;
    void this.factory.loadPipelinesFor(queries);
  }

  /** The pipeline names each group resolves: the global layers, or its own repository's read when one answered. */
  private factoryGroupPipelines(): Readonly<Record<string, readonly string[]>> {
    const layers = this.factory.pipelineLayers;
    return Object.fromEntries(this.listedGroups.map((group) => [
      group.label,
      layers[repositoryOfGroup(group)] ?? layers[""] ?? [],
    ]));
  }

  /** Settings → Factory: the pools, pipelines, node routes and group defaults the page draws, and its writes. */
  private factorySettingsProps(): FactorySettingsProps {
    const factory = this.factory;
    return {
      enabled: this.control.settings.labs.factory === true,
      pools: factory.pools,
      poolsError: factory.poolsError,
      poolsSaving: factory.poolsSaving,
      poolsNotice: factory.poolsNotice,
      pipelines: factory.pipelines,
      pipelinesError: factory.pipelinesError,
      pipelineErrors: factory.pipelineErrors,
      selection: factory.selectionCheck,
      selectionError: factory.selectionError,
      settings: this.control.settings,
      groups: this.listedGroups,
      groupPending: this.factoryGroupPending,
      groupError: this.factoryGroupError,
      groupNotice: this.factoryGroupNotice,
      groupPipelines: this.factoryGroupPipelines(),
      onSavePools: (pools) => void factory.savePools(pools),
      onRefreshPools: () => void factory.loadPools(),
      onRefreshPipelines: () => this.readFactoryPipelines(true),
      onCheckSelection: (request) => void factory.checkSelection(request),
      onChangeNodeRoute: (node, route) => {
        const nodeRoutes = { ...this.control.settings.factory.nodeRoutes };
        if (route.trim()) nodeRoutes[node] = route.trim();
        else delete nodeRoutes[node];
        void this.control.save({ factory: { nodeRoutes } });
      },
      onSaveGroupFactory: (group, defaults) => {
        if (this.factoryGroupPending) return;
        this.factoryGroupPending = true;
        this.factoryGroupError = "";
        this.factoryGroupNotice = "";
        void updateSessionGroup(group, { factory: defaults })
          .then(({ revision, groups }) => {
            this.sessions.receive(revision, groups);
            this.factoryGroupNotice = `Saved ${group}'s Factory defaults.`;
            // A repository typed here may bring its own .hui/factory.yaml, so the pipelines are read again at once.
            this.readFactoryPipelines(true);
          })
          .catch((error: unknown) => {
            this.factoryGroupError = error instanceof Error ? error.message : "Could not save that group.";
          })
          .finally(() => {
            this.factoryGroupPending = false;
          });
      },
    };
  }

  /** The chat header's Send to Factory action and its notice card, while Settings → Labs holds the preview on. */
  private factorySendProps(): FactorySendProps | undefined {
    if (this.control.settings.labs.factory !== true) return undefined;
    return {
      enabled: true,
      phase: this.factory.sendPhase,
      draft: this.factory.sendDraft,
      error: this.factory.sendError,
      notice: this.factory.sendNotice,
      onSend: (sessionId) => void this.factory.sendToFactory(sessionId),
      onRetry: () => void this.factory.retrySend(),
      onUndo: () => this.factory.undoSendNotice(),
      onDismissNotice: () => this.factory.dismissSendNotice(),
    };
  }

  /** Ensures General Chief's conversation exists and appears in the local session list for the embedded sidebar chat. */
  private async ensureFactoryChiefChat(): Promise<void> {
    await this.factory.openChief();
    const sessionId = this.factory.chief?.sessionId;
    if (sessionId && !this.listedSession(sessionId)) {
      await this.refreshSessions(true);
    }
  }

  /** Builds the group and worker options shared by the Factory page's modal and session Followup launch modal. */
  private factoryGroupInfos() {
    const byName = new Map<string, { name: string; cwd?: string; factoryCwd?: string }>();
    for (const group of this.listedGroups) {
      const name = group.label || "default";
      if (!byName.has(name)) {
        byName.set(name, {
          name,
          ...(group.cwd ? { cwd: group.cwd } : {}),
          ...(group.factory?.cwd ? { factoryCwd: group.factory.cwd } : {}),
        });
      }
    }
    if (!byName.has("default")) byName.set("default", { name: "default" });
    return [...byName.values()];
  }

  private factoryWorkerOptions() {
    return this.launcher.workers.map((worker) => ({
      value: worker.id,
      label: worker.name ? `${worker.name} (${worker.state})` : worker.id,
    }));
  }

  /** Opens the "New Agent Lane" modal pre-filled from a session suggestion or Factory followup. */
  private openFactoryNewLaneFromFollowup = (item: {
    title: string;
    problem: string;
    fix?: string;
    cwd?: string;
    group?: string;
    /** The `suggest_task` card this modal was opened from, so the lane resolves it once it runs. */
    suggestion?: { sessionId: string; id: string };
  }): void => {
    this.launcher.loadWorkers();
    const sections = [
      `# ${item.title}`,
      "",
      "## Problem",
      item.problem.trim(),
      ...(item.fix?.trim() ? ["", "## Proposed fix", item.fix.trim()] : []),
    ];
    const activeGroup = item.group?.trim()
      || this.conversation.selected?.group?.trim()
      || this.factory.groupFilter.trim()
      || "default";
    this.factory.openNewLane({
      title: item.title,
      spec: sections.join("\n"),
      group: activeGroup,
      ...(item.cwd?.trim() ? { cwd: item.cwd.trim() } : {}),
      ...(item.suggestion ? { suggestion: item.suggestion } : {}),
    });
  };

  /** Embedded live Chief of Staff conversation rendered inside the Factory right sidebar. */
  private renderFactoryChiefChat() {
    const chief = this.factory.chief;
    if (!chief) return undefined;
    const session = this.listedSession(chief.sessionId);
    if (!session) return undefined;
    return html`${keyed(chief.sessionId, html`<hui-app
      class="hui-session-pane-app factory-chief-pane"
      embedded-pane
      pane-session-id=${chief.sessionId}
      .paneSession=${session}
      .paneId=${"factory-chief"}
      .paneActive=${true}
      .paneVisible=${!this.factory.sidebarCollapsed}
      .paneNarrow=${true}
      .paneMobileNav=${this.mobileNavLayout}
      .panePowerNotice=${this.powerNoticeState()}
      .paneToast=${this.toast}
      .onPaneNavigate=${(id: string) => {
        const target = this.listedSession(id);
        if (target && id !== chief.sessionId) this.selectSession(target);
      }}
      .onPaneRegistryChange=${() => this.refreshSessions(true).then(() => this.updateComplete).then(() => {})}
      .paneGroups=${this.sessions.revision ? this.sessions.groups : undefined}
      .onPaneUpdate=${(text: string, attachments: readonly Attachment[]) => this.handleUpdateCommand(text, attachments)}
      .onPaneDraftChange=${(sessionId: string, hasDraft: boolean) => this.composer.markSessionDraft(sessionId, hasDraft)}
      .paneBots=${this.mentionable()}
      .onPaneOpenBot=${this.openBot}
    ></hui-app>`)}`;
  }

  /** Renders the New Agent Lane modal when opened from a session's Followup card outside the Factory page. */
  private renderFactoryNewLaneOverlay() {
    if (this.control.settings.labs.factory !== true || !this.factory.newLaneOpen) return null;
    if (this.view === "surface" && this.activePage?.id === "factory" && !this.settingsOpen) return null;
    return html`<hui-factory-new-lane-dialog
      .open=${this.factory.newLaneOpen}
      .launching=${this.factory.newLaneLaunching}
      .error=${this.factory.newLaneError}
      .groups=${this.factoryGroupInfos()}
      .workers=${this.factoryWorkerOptions()}
      .directorySuggestions=${this.launcher.directorySuggestions}
      .prefill=${this.factory.newLanePrefill}
      .dictation=${this.dictationProps()}
      .dictatedChunk=${this.factoryDictatedChunk}
      .onDirectoryInput=${(value: string, worker?: string) => this.launcher.loadDirectorySuggestions(value, worker)}
      .onSubmitLane=${(request: import("./api/schema/factory.ts").FactoryCreateLaneRequest) => {
        void this.factory.createLane(request).then((created) => {
          if (created) {
            const message = created.lane.status === "queued"
              ? `Lane queued: ${created.lane.title}`
              : `Lane started: ${created.lane.title}`;
            this.toast.show({ kind: "chat", level: "info", message });
          }
        });
      }}
      .onClose=${this.factory.closeNewLane}
    ></hui-factory-new-lane-dialog>`;
  }

  /** The Send to Factory confirmation, open while a drafted spec waits to be launched. */
  private renderFactorySendDialog() {
    if (this.control.settings.labs.factory !== true) return null;
    const phase = this.factory.sendPhase;
    if (phase !== "ready") return null;
    return html`<hui-factory-send-dialog
      .form=${this.factory.sendDraft}
      .error=${this.factory.sendError}
      .launching=${this.factory.sendPending}
      .groups=${[...groupOptions([...new Set(this.listedGroups.map((group) => group.label))])]}
      .pipelines=${[...pipelineOptions(this.factory.pipelines)]}
      .pools=${[...poolOptions(this.factory.pools)]}
      .onUpdateDraft=${(patch: Partial<typeof this.factory.sendDraft>) => this.factory.updateSendDraft(patch)}
      .onLaunch=${() => { void this.factory.launchSendDraft(); }}
      .onDismiss=${() => this.factory.dismissSendNotice()}
    ></hui-factory-send-dialog>`;
  }

  /** The New Session page keeps the last chat selected, but its composer drafts a session that does not exist yet. */
  private composerSession(): SessionView | undefined {
    return this.view === "surface" && this.activePage?.id === "new-session" ? undefined : this.conversation.selected;
  }

  /** The shell's roster: what an `@` in this composer suggests and whose faces its chat shows. */
  private readonly mentionable = (): readonly BotView[] => this.embeddedPane ? this.paneBots ?? [] : this.bots.list;

  private currentRunError() {
    const session = this.conversation.selected;
    if (this.conversation.recovery?.phase === "paused") return undefined;
    const error = session ? latestRunError(this.conversation.transcript, this.conversation.streaming) : undefined;
    if (!session || !error || this.conversation.dismissedRunErrors.has(`${session.id}\0${error.key}`)) return undefined;
    return error;
  }

  private handleRecoveryAction = (request: SessionRecoveryRequest) => {
    const session = this.conversation.selected;
    if (!session || this.conversation.connection !== "live") return;
    this.note = "";
    this.noteLevel = "info";
    void sendRecoveryAction(session.id, request).catch((error: unknown) => {
      if (!isSelectedSession(session.id, this.conversation.selected?.id)) return;
      this.note = error instanceof Error ? error.message : "Could not complete that recovery action.";
      this.noteLevel = "error";
    });
  };

  private dismissRunError = () => {
    const session = this.conversation.selected;
    const error = this.currentRunError();
    if (!session || !error) return;
    this.conversation.dismissedRunErrors = new Set([...this.conversation.dismissedRunErrors, `${session.id}\0${error.key}`]);
    this.requestUpdate();
  };

  private continueAfterError = () => {
    if (!this.currentRunError()) return;
    this.composer.continueStoppedRun();
  };

  private forked = async (forked: SessionView) => {
    this.composer.closeFork();
    await this.refreshSessions();
    this.selectSession(this.sessions.groups.flatMap((group) => group.sessions).find((candidate) => candidate.id === forked.id) ?? forked);
  };

  private renderForkDialog() {
    if (!this.composer.forkTarget) return null;
    return html`<hui-fork-dialog
      .target=${this.composer.forkTarget}
      .branchPrefix=${this.control.settings.branchPrefix}
      .onClose=${() => this.composer.closeFork()}
      .onForked=${this.forked}
    ></hui-fork-dialog>`;
  }

  private continueRun = () => {
    const session = this.conversation.selected;
    if (!session || this.conversation.connection !== "live" || this.conversation.streaming || this.conversation.opening || this.continuing) return;
    this.continuing = true;
    this.showNote("");
    void resumeSession(session.id)
      .catch((error: unknown) => {
        if (!isSelectedSession(session.id, this.conversation.selected?.id)) return;
        this.showNote(error instanceof Error ? error.message : "Could not continue that session.", "error");
      })
      .finally(() => {
        if (isSelectedSession(session.id, this.conversation.selected?.id)) this.continuing = false;
      });
  };

  private toggleWatcher = (watcher: Watcher, open: boolean) => {
    this.setActivityExpanded(`watcher:${watcher.id}`, open);
    this.watchers.toggleLog(watcher, open);
  };

  private setActivityExpanded = (id: string, expanded: boolean) => {
    const next = new Set(this.expandedActivityIds);
    if (expanded) next.add(id);
    else {
      next.delete(id);
      // A trail's step rows and their bodies hang from the trail's own key, so closing the trail closes every one of
      // them: reopening it starts folded to its rows, never with a step body left open from before.
      const prefix = `${id}:`;
      for (const key of next) if (key.startsWith(prefix)) next.delete(key);
    }
    this.expandedActivityIds = next;
  };

  private transcriptScrolled = (element: HTMLElement) => {
    this.autoFollow = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    this.showScrollToBottom = !this.autoFollow;
    if (!this.autoFollow) this.transcriptWindowStart ??= Number(element.dataset["windowStart"] ?? 0);
    else if (this.transcriptWindowStart !== undefined) this.scrollToBottom();
  };

  private showEarlierRows = async (start: number) => {
    const scroller = this.renderRoot.querySelector?.(TRANSCRIPT_SCROLLER_SELECTOR);
    if (!(scroller instanceof HTMLElement)) return;
    const row = scroller.querySelector<HTMLElement>(".chat-thread-inner > .chat-history-boundary + *");
    if (!row) return;
    // Preserve the content, not its outer grid: a retained first row can acquire
    // a different internal offset when earlier groups are inserted.
    const content = row.querySelector<HTMLElement>(".chat-text");
    const anchor = content?.getClientRects().length ? content : row;
    const top = anchor.getBoundingClientRect().top;
    this.autoFollow = false;
    this.transcriptWindowStart = start;
    await this.updateComplete;
    // Flush layout BEFORE reading scrollTop: layout can apply native anchoring.
    const movement = anchor.getBoundingClientRect().top - top;
    const target = scroller.scrollTop + movement;
    let best = target;
    let bestError = Infinity;
    let bestPreservesPixel = false;
    const pixel = Math.round(top);
    const measured = new Map<number, number>();
    const measure = (candidate: number) => {
      scroller.scrollTop = candidate;
      // This is one synchronous correction with no intervening DOM update.
      // Repeated attainable offsets reuse their measured content geometry.
      let error = measured.get(scroller.scrollTop);
      if (error === undefined) {
        error = anchor.getBoundingClientRect().top - top;
        measured.set(scroller.scrollTop, error);
      }
      // Prefer the original rendered pixel: the smallest fractional movement
      // can cross its boundary while an adjacent attainable position does not.
      // Within that pixel (or if none is attainable), minimize real movement.
      const preservesPixel = Math.round(top + error) === pixel;
      if ((preservesPixel && !bestPreservesPixel) || (preservesPixel === bestPreservesPixel && Math.abs(error) < bestError)) {
        best = candidate;
        bestError = Math.abs(error);
        bestPreservesPixel = preservesPixel;
      }
      return error;
    };
    const error = measure(target);
    if (error === 0) return;

    // Quantized offsets need not read back as integers. Bracket the original
    // content position locally, expanding only if the engine has a wider step.
    // Ask beyond rounded scrollHeight at the edge, letting the engine clamp.
    const limit = error > 0 ? scroller.scrollHeight + 1 : 0;
    const bounded = (value: number) => error > 0 ? Math.min(value, limit) : Math.max(value, limit);
    let edge = bounded(target + 2 * error);
    let edgeError = measure(edge);
    while (edgeError * error > 0 && edge !== limit) {
      const next = bounded(target + 2 * (edge - target));
      edge = next === edge ? limit : next;
      edgeError = measure(edge);
    }
    if (edgeError * error <= 0 && edgeError !== 0) {
      let lower = Math.min(target, edge);
      let upper = Math.max(target, edge);
      // End at adjacent floating-point requests, not a guessed pixel quantum:
      // the neighboring measured positions decide pixel preservation and proximity.
      while (lower < upper) {
        const candidate = lower + (upper - lower) / 2;
        if (candidate === lower || candidate === upper) break;
        const residual = measure(candidate);
        if (residual === 0) break;
        if (residual > 0) lower = candidate;
        else upper = candidate;
      }
    }
    scroller.scrollTop = best;
  };

  private navigateTranscript = (element: HTMLElement, top: number) => {
    // Pause before the programmatic scroll: a streaming update must not win
    // the race and pull the reader back to the live edge.
    this.autoFollow = false;
    element.scrollTo({ top, behavior: "instant" });
    // A jump clamped to the current position may not emit a native scroll.
    this.transcriptScrolled(element);
  };

  private scrollToBottom = () => {
    this.autoFollow = true;
    this.transcriptWindowStart = undefined;
    void this.updateComplete.then(() => {
      // Measuring a pane out of sight would lay out its whole transcript on
      // every streamed token; it follows once it is shown again.
      if (!this.autoFollow || !this.paneVisible) return;
      const scroller = this.renderRoot.querySelector?.(TRANSCRIPT_SCROLLER_SELECTOR);
      if (scroller instanceof HTMLElement) {
        const inner = scroller.querySelector(":scope > .chat-thread-inner");
        // Only the app that renders this thread follows it (the shell's selector also finds its panes').
        if (inner && inner !== this.followed && scroller.closest("hui-app") === this) {
          this.followResize?.disconnect();
          this.followResize?.observe(inner);
          this.followed = inner;
        }
        scroller.scrollTop = scroller.scrollHeight;
        this.autoFollow = true;
        this.showScrollToBottom = false;
      }
    });
  };

  private cancelRename = () => {
    this.renamingFor = "";
  };

  /** Enter and blur can both commit the same edit; clearing renamingFor first
   * makes the second call (and a blur after Escape) a no-op. */
  private rename = (title: string) => {
    const session = this.conversation.selected;
    const targetId = this.renamingFor;
    this.renamingFor = "";
    if (!session || targetId !== session.id || title === session.title) {
      return;
    }
    void renameSession(targetId, { title })
      .then((renamed: SessionView) => {
        if (!isSelectedSession(targetId, this.conversation.selected?.id)) {
          return;
        }
        this.conversation.select(renamed);
        void this.onPaneRegistryChange?.();
        return this.refreshSessions();
      })
      .catch((error: unknown) => {
        if (!isSelectedSession(targetId, this.conversation.selected?.id)) {
          return;
        }
        this.reportOperationError(error, "Could not update that session.");
      });
  };

  private cancelDelete = () => {
    this.closeDeleteDialog();
    this.deletingFor = "";
    this.deleteNeedsFocus = false;
    const target = this.deleteReturnFocus;
    this.deleteReturnFocus = undefined;
    void this.updateComplete.then(() => {
      if (target?.isConnected) {
        target.focus();
        return;
      }
      const fallback = this.renderRoot.querySelector?.(".delete-session-trigger");
      if (fallback instanceof HTMLButtonElement) fallback.focus();
    });
  };

  private confirmDelete = () => {
    const session = this.conversation.selected;
    const targetId = this.deletingFor;
    this.closeDeleteDialog();
    this.deletingFor = "";
    this.deleteReturnFocus = undefined;
    this.deleteNeedsFocus = false;
    if (!session || targetId !== session.id) {
      return;
    }
    // A failed worktree launch hands its prompt back to New Session.
    const unsent = this.paneUnsentPrompt;
    const tree = sessionTreeIds(this.sessions.groups.flatMap((group) => group.sessions), targetId);
    void deleteSession(targetId)
      .then(async () => {
        await Promise.all([...tree].map((id) => forgetConversation(id)));
        if (unsent) {
          const stored = await readComposerDraft(NEW_SESSION_DRAFT_KEY);
          await writeComposerDraft(NEW_SESSION_DRAFT_KEY, mergeComposerDraft(stored, { text: unsent, attachments: [] }));
        }
        if (isSelectedSession(targetId, this.conversation.selected?.id)) {
          this.clearSessionState();
          this.navigate({ kind: "home" }, true);
        }
        return this.refreshSessions();
      })
      .catch((error: unknown) => {
        this.reportOperationError(error, "Could not delete that session.");
      });
  };

  private retrySelected = () => {
    const id = this.conversation.selected?.id;
    if (id && !this.conversation.opening) void this.conversation.open(id);
  };

  /** The worker's own connect: once it is up, the gateway reattaches its sessions. */
  private reconnectSelected = () => {
    const worker = this.conversation.selected?.worker;
    if (!worker) return;
    void workerAction(worker.id, "connect").catch((error: unknown) => {
      this.showNote(error instanceof Error ? error.message : `Could not reconnect to ${worker.name}.`, "error");
    });
  };

  private launch = (input: LaunchInput) => {
    if (input.prompt && this.handleUpdateCommand(input.prompt)) return;
    if (this.launching) return;
    const { prompt: text, commandDraft, ...sessionInput } = input;
    const prompt = text?.trim() ?? "";
    const draft = prompt ? draftSendAction(prompt, { attachments: this.composer.attachments.length, worker: Boolean(input.worker) }) : undefined;
    if (draft?.kind === "refuse") {
      this.showLaunchOrChatNote(draft.note, "error");
      return;
    }
    if (draft?.kind === "reload") {
      this.reloadLaunchResources(input.cwd);
      return;
    }
    // The gateway sends the first prompt itself once the session's runtime is idle, so the prompt and its files
    // travel on the create request. A `/goal` is not a first prompt: the browser starts it once the session is idle.
    const gatewayPrompt = Boolean(prompt && draft?.kind !== "goal");
    const launchAttachments = this.composer.attachments;
    // The gateway checks the attachment list only when it sends the prompt, once the session exists, so a set the
    // prompt route would refuse is refused here: nothing is created and the form keeps its draft and its files.
    if (gatewayPrompt && launchAttachments.length) {
      const refusal = attachmentRefusal(launchAttachments, { filesPane: !input.worker });
      if (refusal) {
        this.showLaunchNote(refusal, "error");
        return;
      }
    }
    this.dictation.cancel();
    this.launching = true;
    this.showNote("");
    this.showLaunchNote("");
    this.composer.pendingLaunchGoal = draft?.kind === "goal" ? draft.objective : "";
    void createSession({
      ...sessionInput,
      ...(gatewayPrompt ? { initialPrompt: prompt } : {}),
      // The gateway sends the session's first prompt itself, so it needs the attachments too.
      ...(gatewayPrompt && launchAttachments.length ? { initialAttachments: launchAttachments } : {}),
    })
      .then(async (session) => {
        await deleteComposerDraft(NEW_SESSION_DRAFT_KEY);
        this.composer.draftKey = sessionDraftKey(session.id);
        this.composer.draftHydrated = true;
        this.composer.draftLoad += 1;
        this.composer.draftEdit += 1;
        this.composer.setDraft(commandDraft ?? "");
        this.composer.pendingCommandBrowse = commandDraft !== undefined;
        this.composer.attachments = [];
        if (commandDraft !== undefined) void this.composer.persistDraft();
        this.launcher.resetWorkspace();
        // A worktree session is listed once the gateway has made its checkout,
        // and opening it before that closes its pane again: it opens with the
        // list instead.
        if (!session.creating) this.conversation.select(session);
        await this.refreshSessions();
        if (!session.creating) this.navigate({ kind: "session", id: session.id });
        // The gateway sends the first prompt itself once the runtime is idle, worktree or not, so only a goal is
        // left for the browser to start. A plain launch keeps a copy of its prompt only to put it back in the draft
        // when its session cannot start; a worktree launch reports its own failure through the failed checkout.
        const pendingGoal = session.creating ? "" : this.composer.pendingLaunchGoal;
        const restorePrompt = gatewayPrompt && !session.creating ? prompt : "";
        this.composer.pendingLaunchGoal = "";
        const openPane = (app: HuiApp) => {
          app.composer.launchRestore = restorePrompt ? { prompt: restorePrompt, attachments: launchAttachments } : undefined;
          app.composer.pendingLaunchGoal = pendingGoal;
          app.composer.pendingCommandBrowse = commandDraft !== undefined;
          if (commandDraft !== undefined) app.composer.updateDraft(commandDraft);
          app.composer.flushLaunchGoal();
        };
        if (session.creating) {
          this.unlistedLaunch = { id: session.id, open: openPane };
          this.openLaunchedSession();
        } else await this.withSessionPane(session, openPane);
        this.composer.draftKey = NEW_SESSION_DRAFT_KEY;
        this.composer.setDraft("");
      })
      .catch((error: unknown) => {
        const restore = gatewayPrompt ? prompt : this.composer.pendingLaunchGoal ? `/goal ${this.composer.pendingLaunchGoal}` : "";
        if (restore) {
          this.composer.draftEdit += 1;
          this.composer.setDraft(restore);
          this.composer.pendingLaunchGoal = "";
          void this.composer.persistDraft();
        }
        // The form that started this launch is still on screen and says why beside itself; the toast would say it again.
        this.showLaunchNote(error instanceof Error ? error.message : "Could not start that session.", "error");
      })
      .finally(() => {
        this.launching = false;
      });
  };

  /** The launch form's submit. Start session stays enabled while the folder is inspected, so a submit can arrive during
   * that window: it is kept and started with the checkout the answer brings, and a newer submit replaces it. */
  private requestLaunch = (intent: LaunchIntent, form: HTMLFormElement) => {
    if (this.launcher.checkoutLoading || this.launching) {
      this.pendingLaunch = { intent, form };
      return;
    }
    this.launch(launchInput(intent, this.homeProps()));
  };

  /** Starts a submit kept back by an inspection. Called on every render: the inspection's answer and a settled launch
   * both request one, so no timer is needed. */
  private flushPendingLaunch() {
    const pending = this.pendingLaunch;
    if (!pending || this.embeddedPane) return;
    if (!pending.form.isConnected) {
      // The form left the page: nobody is waiting for this launch anymore.
      this.pendingLaunch = undefined;
      return;
    }
    if (this.launcher.checkoutLoading || this.launching) return;
    this.pendingLaunch = undefined;
    // The folder was edited after the submit, so the checkout that answered is another folder's.
    if (this.launcher.inspectedDirectory !== pending.intent.cwd) return;
    this.launch(launchInput(pending.intent, this.homeProps()));
  }

  private requestDirectorySuggestions = (input: string) => {
    const action = this.groupAction?.action;
    if (action === "defaults" || action === "new") {
      this.launcher.loadDirectorySuggestions(input, this.groupDefaultWorker || undefined);
      this.requestGroupCheckout(input);
    } else {
      this.launcher.loadDirectorySuggestions(input, this.launcher.worker || undefined);
      this.launcher.requestCheckout(input);
    }
  };

  private clearSessionState() {
    this.conversation.clear();
    this.composer.clearSession();
    this.suggestions.clearSession();
    this.watchers.clearSession();
    const empty = emptySessionPresentation();
    this.showNote(empty.note, empty.noteLevel);
    this.continuing = false;
    this.showScrollToBottom = false;
    this.autoFollow = true;
    this.transcriptWindowStart = undefined;
    this.resetSessionEphemeral();
  }

  private resetSessionEphemeral() {
    this.composer.resetSession();
    this.closeDeleteDialog();
    this.renamingFor = "";
    this.deletingFor = "";
    this.deleteReturnFocus = undefined;
    this.deleteNeedsFocus = false;
    this.conversation.stopping = false;
    this.conversation.dropQuestion();
    this.showNote("");
    this.showLaunchNote("");
    this.conversation.connectionNote = "";
  }

  /** This app's own notice box, created when it first has something to show: a pane leaves it unmade, because it posts
   * to the shell's surface instead, and that surface is the only one on the page. */
  private ownToastSurface(): ToastSurface {
    return this.ownToast ??= new ToastSurface(this);
  }

  /** Whether this app's chat note may take the page's one notice slot: the shell always, an embedded pane only while its
   * own pane is the visible one. A hidden pane keeps the note and posts nothing, so a background session's notice can
   * never replace the visible pane's or linger over a page the pane has left. */
  private noteSlotShown(): boolean {
    return !this.embeddedPane || this.paneVisible;
  }

  /**
   * The shell's one chat notice, announced through the page's toast seam. An empty message clears the notice this method
   * showed, never a newer one an action has already replaced it with. A launch's own feedback never comes through here:
   * `showLaunchNote` fills the callout beside the launch form, so a failed launch is said once.
   */
  private showNote(message: string, level: NoteLevel = "info"): void {
    this.note = message;
    this.noteLevel = level;
    if (!message) {
      this.withdrawNote();
      return;
    }
    // A hidden pane keeps what it would say: the slot belongs to the visible pane, so this note waits for its own.
    if (!this.noteSlotShown()) return;
    this.postNote();
  }

  /** Puts this app's note in the page's one slot, replacing the notice it showed before. */
  private postNote(): void {
    // The notice this replaces closes inside `show()`: forget the old id first, so that close cannot clear the new note.
    this.noteToast = 0;
    this.noteToast = this.toast.show({
      kind: "chat",
      level: this.noteLevel,
      message: this.note,
      // Dismissed, timed out, or dropped by a notice that needed the corner more: this note is gone with its notice.
      onClose: (closed) => {
        if (this.noteToast !== closed) return;
        this.noteToast = 0;
        // Another pane's notice took the slot while this pane was hidden: the words stay for the pane that shows them
        // again. A visible pane's dropped note is forgotten.
        if (!this.noteSlotShown()) return;
        this.note = "";
        this.noteLevel = "info";
        this.recoveryNotice = "";
      },
    });
  }

  /** Takes this app's note out of the shared slot without forgetting it: the id is given up first, so the close it answers
   * cannot clear the words a returning pane shows again. */
  private withdrawNote(): void {
    const cleared = this.noteToast;
    this.noteToast = 0;
    this.toast.dismiss(cleared);
  }

  /** Shows a kept note when this app is allowed the slot again: the pane is visible and holds words no notice draws. */
  private reshowNote(): void {
    if (!this.noteSlotShown() || !this.note || this.noteToast) return;
    // An embedded pane has no box of its own: before the shell's port is a property there is no slot to show it in.
    if (this.embeddedPane && !this.paneToast) return;
    this.postNote();
  }

  /**
   * What the launch form says beside itself. It is the page's own callout, never a toast: the form that started the
   * launch is on screen and says it once, in the one place the operator is looking.
   */
  private showLaunchNote(message: string, level: NoteLevel = "info"): void {
    this.launchNote = message;
    this.launchNoteLevel = level;
  }

  /** Whether the launch form is the page on screen: the New Session page, or the home route with no session open — and
   * never while Settings covers it, where a failure written beside the form would be said where nobody can read it. */
  private launchFormShown(): boolean {
    return (this.view === "surface" && this.activePage?.id === "new-session" && !this.settingsOpen)
      || (this.view === "home" && this.activePage === undefined && !this.settingsOpen && !this.conversation.selected);
  }

  /** `/reload` on New Session: PI's skills and the folder's commands are read again, so what the operator just
   * installed is listed. Nothing starts. */
  private reloadLaunchResources = (cwd: string) => {
    this.control.loadPi();
    this.launcher.reloadCommands(cwd);
    this.composer.updateDraft("");
    this.composer.attachments = [];
    this.showLaunchOrChatNote("Reloaded extensions, skills, prompts and context files.", "info");
  };

  /** A launch's failure goes in the form that started it when that form is on screen, and in the toast otherwise. */
  private showLaunchOrChatNote(message: string, level: NoteLevel): void {
    if (this.launchFormShown()) this.showLaunchNote(message, level);
    else this.showNote(message, level);
  }

  private closeDeleteDialog() {
    const dialog = this.renderRoot.querySelector?.(".delete-session-dialog");
    if (dialog instanceof HTMLDialogElement) closeModal(dialog);
  }

  private reportOperationError(error: unknown, fallback: string) {
    this.importNote = error instanceof Error ? error.message : fallback;
    this.importFailed = true;
  }

  /* ── bots ─────────────────────────────────────────────────────────────── */

  /** Every pane reading the same registry shares one child projection, including the empty-array identity. */
  private static readonly childSessionIndexes = new WeakMap<readonly SessionGroup[], ReadonlyMap<string, readonly SessionView[]>>();
  /** Same sharing, for what a bot's chat started through `create_session`; built lazily, only while a bot's own chat
   * or the Bots tab reads it, so an ordinary conversation never pays for it. */
  private static readonly startedSessionIndexes = new WeakMap<readonly SessionGroup[], ReadonlyMap<string, readonly SessionView[]>>();
  private static readonly noChildSessions: readonly SessionView[] = [];
  /** The sessions each bot started, from one walk per registry projection: a bot's merged Sessions list and the Bots
   * tab's Work queues read the same index instead of each building one. */
  private static startedSessionIndex(groups: readonly SessionGroup[]): ReadonlyMap<string, readonly SessionView[]> {
    let index = HuiApp.startedSessionIndexes.get(groups);
    if (!index) {
      index = startedSessionsByBot(groups);
      HuiApp.startedSessionIndexes.set(groups, index);
    }
    return index;
  }

  private get childSessions(): readonly SessionView[] {
    // Embedded panes overlay only their own status. Their children come from the canonical shared list.
    const groups = this.embeddedPane && this.paneGroups ? this.paneGroups : this.sessions.groups;
    let index = HuiApp.childSessionIndexes.get(groups);
    if (!index) {
      index = childSessionsByParent(groups);
      HuiApp.childSessionIndexes.set(groups, index);
    }
    const children = index.get(this.conversation.selected?.id ?? "") ?? HuiApp.noChildSessions;
    const bot = this.conversation.selected?.bot;
    if (!bot) return children;
    return mergeChildAndStartedSessions(children, HuiApp.startedSessionIndex(groups).get(bot.id) ?? HuiApp.noChildSessions);
  }

  /** Every bot's work, in the panel's lanes and the roster's counts: one projection per registry, built lazily and
   * only while the Bots tab or a bot's chat reads it, over the started index the bot's own chat shares. */
  private static readonly botWorkIndexes = new WeakMap<readonly SessionGroup[], ReadonlyMap<string, WorkQueue>>();
  private botWork(): ReadonlyMap<string, WorkQueue> {
    const groups = this.sessions.groups;
    let queues = HuiApp.botWorkIndexes.get(groups);
    if (!queues) {
      queues = botWorkQueues(HuiApp.startedSessionIndex(groups));
      HuiApp.botWorkIndexes.set(groups, queues);
    }
    return queues;
  }

  private botWorkQueue(botId: string): WorkQueue {
    return this.botWork().get(botId) ?? EMPTY_WORK_QUEUE;
  }

  /**
   * The Bots landing board, rebuilt only once the bot list, the session groups or the started-session queues it reads
   * are new: a clock tick or a live status change redraws /bots without walking the same roster, forest and work queues
   * again.
   */
  private botsBoard(): BotsBoard {
    const work = this.botWork();
    const groups = this.sessions.groups;
    const cache = this.botsBoardCache;
    if (cache && cache.bots === this.bots.list && cache.groups === groups && cache.work === work) return cache.board;
    const board = buildBotsBoard({ bots: this.bots.list, work, groups });
    this.botsBoardCache = { bots: this.bots.list, groups, work, board };
    return board;
  }

  /** Opens one bot card's delegated crew tree on the Bots landing board, closing any other open crew. */
  private toggleBoardBot = (botId: string): void => {
    this.expandedBoardBot = this.expandedBoardBot === botId ? "" : botId;
  };

  /**
   * The dot a bot's closed panel toggle carries: a question first, then a failure, then work under way, read from the
   * same run its Run status sections print and the same queue its Work section draws, so the dot cannot name a state the
   * panel has stopped showing.
   */
  private botPanelIndicator(queue: WorkQueue, run: RunStatusProps | undefined): HomeBot["indicator"] {
    const model = runStatus({
      goal: run?.session.goal,
      progress: run?.session.progress,
      subagents: run?.subagents ?? [],
      childSessions: queue.rows.map((row) => row.session),
      watchers: run?.watchers?.watchers,
      streaming: run?.streaming ?? false,
      waiting: run?.waiting ?? false,
    });
    // A child the sections leave out of their live count — one starting, reconnecting or in the background — is still
    // work under way for the bot's own queue.
    return runStatusIndicator(model) ?? (queue.counts.working ? "running" : undefined);
  }

  /** Session lists never show bot chats or the Factory's own conversations (a lane leader, its worker subagents and
   * General Chief); the Bots tab lists the bots and the Factory page lists the lanes. The unfiltered registry stays in
   * `groups` so a bot pane can open its chat and a lane takeover can open its session. */
  private listedGroupsSource: readonly SessionGroup[] | undefined;
  private listedGroupsCache: readonly SessionGroup[] = [];
  /** The sidebar's groups: the lists above with the Factory session in front kept as a row, so a taken-over
   * conversation still shows where the operator is. Cached by the list and the selection it was built for. */
  private sidebarGroupsSource: readonly SessionGroup[] | undefined;
  private sidebarSelectedId = "";
  private sidebarGroupsCache: readonly SessionGroup[] = [];
  /** The queries the Factory screen in front last read its pipelines with, so a steady page asks for nothing twice. */
  private factoryPipelinesRead = "";
  private get listedGroups(): readonly SessionGroup[] {
    if (this.listedGroupsSource !== this.sessions.groups) {
      this.listedGroupsSource = this.sessions.groups;
      this.listedGroupsCache = withoutFactorySessions(withoutBotSessions(this.sessions.groups));
    }
    return this.listedGroupsCache;
  }

  private sidebarGroups(selectedId: string): readonly SessionGroup[] {
    const listed = this.listedGroups;
    if (this.sidebarGroupsSource !== listed || this.sidebarSelectedId !== selectedId) {
      this.sidebarGroupsSource = listed;
      this.sidebarSelectedId = selectedId;
      this.sidebarGroupsCache = withSelectedFactorySession(listed, this.sessions.groups, selectedId);
    }
    return this.sidebarGroupsCache;
  }

  private activeBot(): BotView | undefined {
    return this.bots.list.find((bot) => bot.id === this.activeBotId);
  }

  private botPaneApp(): HuiApp | undefined {
    return this.renderRoot.querySelector<HuiApp>(".bot-workspace__pane") ?? undefined;
  }

  private withLiveBotState(bots: readonly BotView[]): BotView[] {
    return withLiveChats(bots, { statuses: this.sessions.statuses, unread: this.sessions.unread, presented: (id) => this.isSessionPresented(id) });
  }

  private ensureBots() {
    this.bots.ensure();
    // The roster's + offers the workers a new bot can run on.
    this.launcher.loadWorkers();
  }

  private openAgents = () => {
    this.botMenuFor = "";
    const target = resolveNavigation(window.location.pathname).target;
    if (target.kind === "home" && !this.settingsOpen) return;
    this.navigate({ kind: "home" });
  };

  private openBots = () => {
    this.botMenuFor = "";
    if (this.view === "bots" && !this.settingsOpen) return;
    this.navigate({ kind: "bots" });
  };

  private setSidebarTab = (tab: SidebarTab) => {
    this.botMenuFor = "";
    if (this.bots.selectTab(tab) && tab === "bots") this.ensureBots();
  };

  private selectBot = (bot: BotView) => {
    this.botMenuFor = "";
    this.navigate({ kind: "bot", id: bot.id });
  };

  private openBot = (botId: string) => this.navigate({ kind: "bot", id: botId });

  /** A session in a bot's Work queue: opens its chat in the app, as its own row does. */
  private openWorkSession = (sessionId: string) => this.navigate({ kind: "session", id: sessionId });
  private compactActiveSession = () => this.composer.props().onCompact();
  private syncActivity(): void {
    syncActivityGlobal({
      groups: this.sessions.groups,
      board: this.dashboard.board,
      onOpenSession: this.openWorkSession,
    });
  }

  private shellBotsProps(): ShellBotsProps {
    return {
      tab: this.bots.tab,
      onTab: this.setSidebarTab,
      search: this.botSearch,
      onSearch: (value) => { this.botSearch = value; },
      onNew: () => this.createNewBot(),
      workers: this.launcher.workers,
      onCreate: (worker) => this.createNewBot(worker),
      onImport: this.botImports.openImport,
      onWorkersMenu: () => this.launcher.loadWorkers(),
      creating: this.bots.creating,
      roster: {
        bots: this.bots.list,
        loading: this.bots.loading || !this.bots.loaded,
        error: this.bots.error,
        query: this.botSearch,
        showHidden: this.bots.showHidden,
        showArchived: this.bots.showArchived,
        activeBotId: this.view === "bot" ? this.activeBotId : "",
        menuFor: this.botMenuFor,
        pendingId: this.bots.pendingId,
        now: Date.now(),
        // Only the Bots tab draws a row's work, so no other render walks the registry for it.
        ...(this.bots.tab === "bots" ? { work: this.botWork() } : {}),
        expandedSessions: this.bots.expandedSessions,
        onToggleSessions: this.bots.toggleSessions,
        onSelect: this.selectBot,
        onNew: () => this.createNewBot(),
        creating: this.bots.creating,
        onEdit: this.openEditBot,
        onSetHidden: this.setBotHidden,
        onArchive: this.requestArchiveBot,
        onToggleShowHidden: this.bots.toggleShowHidden,
        onToggleShowArchived: this.bots.toggleShowArchived,
        onRestore: this.bots.restore,
        onDelete: this.bots.requestDelete,
        onExport: (bot) => { this.botMenuFor = ""; this.botImports.openExport(bot); },
        onImport: this.botImports.openImport,
        onRetry: this.bots.retry,
        onToggleMenu: (id) => { this.botMenuFor = this.botMenuFor === id ? "" : id; },
        onCloseMenu: () => { this.botMenuFor = ""; },
      },
    };
  }

  private createNewBot = (worker?: string) => {
    this.botMenuFor = "";
    this.bots.create(worker);
  };

  /** The roster's Edit: the bot's chat with its panel on the Settings page, docked beside it on wide screens, as the
   * sheet on narrow ones. */
  private openEditBot = (bot: BotView) => {
    this.botMenuFor = "";
    this.showBotSettings(bot.id);
  };

  /** Opens a bot's Settings page, on its chat (navigating there first). */
  private showBotSettings(botId: string) {
    if (this.view !== "bot" || this.activeBotId !== botId || this.settingsOpen) this.navigate({ kind: "bot", id: botId });
    // Without the Bots tab the bot route goes home instead.
    if (this.view !== "bot" || this.activeBotId !== botId) return;
    this.bots.openPanel(this.mobileNavLayout);
    this.automation.clearErrors();
    this.selectBotPanelView("settings");
  }

  /** Ctrl+Shift+, (⇧⌘,) on a bot's chat, as in Grok Bot: its Settings page when that is not showing, closed when it is. */
  private toggleBotSettings() {
    const bot = this.activeBot();
    if (!bot || bot.archived || !this.listedSession(bot.sessionId)) return;
    if (this.botPanelVisible() && this.bots.panelView === "settings") this.closeBotPanel();
    else this.showBotSettings(bot.id);
  }

  /** Settings' utility model by its catalog name, the default of a bot's utility model. */
  private utilityModelName(): string | undefined {
    const ref = this.control.settings.models.utility;
    if (!ref) return undefined;
    return this.control.pi?.model.catalog.find((entry) => `${entry.provider}/${entry.id}` === ref)?.name ?? ref;
  }

  private setBotHidden = (bot: BotView, hidden: boolean) => {
    this.botMenuFor = "";
    this.bots.setHidden(bot, hidden);
  };

  private requestArchiveBot = (bot: BotView) => {
    this.botMenuFor = "";
    this.bots.requestArchive(bot);
  };

  private botPanelVisible(): boolean {
    // An archived bot's page is a placeholder without the panel.
    return this.view === "bot" && !this.settingsOpen && !this.activeBot()?.archived && (this.mobileNavLayout ? this.bots.sheetOpen : this.bots.panel.open);
  }

  /** The panel fills the bot's view: open, expanded and docked (a sheet never expands). */
  private botPanelShownExpanded(): boolean {
    return this.bots.panelExpanded && !this.mobileNavLayout && this.botPanelVisible();
  }

  private botPanelShows(...views: BotPanelView[]): boolean {
    return this.botPanelVisible() && views.includes(this.bots.panelView);
  }

  /** The overview lists the bot's triggers and its Triggers page manages them. */
  private botTriggersVisible(): boolean {
    return this.botPanelShows("overview", "triggers");
  }

  /** The open Tools page follows the bots stream: a request that waits, or lists a grant changed, reads it again. */
  private followBotTools() {
    const bot = this.botPanelShows("tools") ? this.activeBot() : undefined;
    if (bot) this.botTools.follow(bot);
  }

  /** The bot's triggers start reading once the bot is known (a `/bots/<id>` load), and read again when the bot's chat
   * changes state: a trigger may just have woken it. */
  private followBotTriggers() {
    const bot = this.botTriggersVisible() ? this.activeBot() : undefined;
    if (bot) this.botTriggers.follow(bot);
  }

  /** The overview and the open bot's chat meter show the bot's cost, read again whenever its chat changes state. A
   * worker keeps its own. */
  private followBotUsage() {
    const bot = this.botPanelShows("overview") || this.view === "bot" ? this.activeBot() : undefined;
    if (bot && !bot.worker) void this.botUsage.show(bot);
  }

  /** A bot's recorded spend, its chat's, its subagents' and its memory summaries', as the bot panel totals it. */
  private botCost(): HomeProps["botCost"] {
    const bot = this.activeBot();
    if (!bot) return undefined;
    if (bot.worker) return { remote: bot.worker.name };
    const state = this.botUsage.state.botId === bot.id ? this.botUsage.state : { usage: undefined, error: "" };
    if (!state.usage) return state.error ? { unavailable: true } : { reading: true };
    return { usd: state.usage.costUsd, memory: bot.memory?.usage.cost ?? 0, subagents: Math.max(0, state.usage.sessions - 1) };
  }

  /** The panel's page decides what is read: the overview and Routines poll Automation like its page, the overview and
   * Triggers read the triggers, Tools its catalog, and the overview and Settings PI's model catalog. */
  private syncBotPanelData() {
    if (this.embeddedPane) return;
    if (this.botPanelShows("overview", "routines")) {
      this.automation.load();
      this.automation.startPolling();
    } else if (this.view === "bot") {
      this.automation.stopPolling();
    }
    this.botTriggers.sync(this.botTriggersVisible() ? this.activeBot() : undefined);
    this.followBotUsage();
    const factsBot = this.botPanelShows("facts") ? this.activeBot() : undefined;
    if (factsBot) void this.botFacts.load(factsBot.id);
    const toolsBot = this.botPanelShows("tools") ? this.activeBot() : undefined;
    if (toolsBot) void this.botTools.refresh(toolsBot);
    // The overview names the bot's model and Settings picks it from PI's catalog, as New Session does.
    if (this.botPanelShows("overview", "settings")) this.loadLaunchPreferences();
  }

  /** Puts the focus in the panel. A page opened from a row starts where the row pointed: a section's + on its add
   * form, a routine, trigger or run (`routine-<id>`, `[data-routine]`) or a Settings section (`settings-model`, its
   * heading's id) on that, else on the way back. The overview, gone back to, puts it on the row that opened the page
   * (`returnTo`); otherwise it lands on the panel's body. */
  private focusBotPanel(returnTo = "") {
    void this.updateComplete.then(() => {
      const panel = this.renderRoot.querySelector<HTMLElement>(".bot-panel");
      if (!panel) return;
      const back = panel.querySelector<HTMLElement>(".bot-panel__back");
      const row = returnTo ? panel.querySelector<HTMLElement>(`[data-panel-link="${CSS.escape(returnTo)}"]`) : null;
      if (back && returnTo) {
        const form = returnTo.endsWith("-add") ? panel.querySelector<HTMLElement>('details[open] [name="name"]') : null;
        const dash = returnTo.indexOf("-");
        const item = dash > 0 ? panel.querySelector<HTMLElement>(`[data-${returnTo.slice(0, dash)}="${CSS.escape(returnTo.slice(dash + 1))}"]`) : null;
        const target = form ?? item ?? panel.querySelector<HTMLElement>(`#${CSS.escape(`${panel.id}-${returnTo}`)}`);
        if (target) {
          if (target !== form) target.tabIndex = -1;
          target.focus({ preventScroll: true });
          target.scrollIntoView({ block: "start" });
          return;
        }
      }
      (back ?? row ?? panel.querySelector<HTMLElement>(".bot-panel__body"))?.focus();
    });
  }

  private toggleBotPanel = () => {
    this.bots.togglePanel(this.mobileNavLayout);
    this.automation.clearErrors();
    this.syncBotPanelData();
    if (this.botPanelVisible()) this.focusBotPanel();
  };

  private closeBotPanel = () => {
    this.bots.closePanel(this.mobileNavLayout);
    this.syncBotPanelData();
    void this.updateComplete.then(() => this.botPaneApp()?.updateComplete).then(() => {
      this.renderRoot.querySelector<HTMLElement>(".bot-panel-toggle")?.focus();
    });
  };

  /** Opens one of the panel's pages from a row of its overview (`from`, the row's `data-panel-link`), or goes back. */
  private selectBotPanelView = (view: BotPanelView, from = "") => {
    const returnTo = this.bots.showPanelView(view, from);
    this.syncBotPanelData();
    this.focusBotPanel(returnTo);
  };

  private resizeBotPanel = (width: number) => this.bots.resizePanel(width);

  /** Expanded, the panel fills the bot's view and its chat stays mounted underneath, hidden, so a reply streaming in,
   * a draft and the scroll position are all there when it comes back. */
  private expandBotPanel = (expanded: boolean) => {
    this.bots.expandPanel(expanded);
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(".bot-panel__expand")?.focus());
  };

  private renderBotWorkspace() {
    const bot = this.activeBot();
    const placeholder = (title: string, message: string, tone: "status" | "alert", onRetry?: () => void, actionLabel?: string) => renderBotPlaceholder({
      title, message, tone, mobileNav: this.mobileNavLayout, onToggleNavigation: toggleNavigationDrawer, ...(onRetry ? { onRetry } : {}), ...(actionLabel ? { actionLabel } : {}),
    });
    if (this.view === "bots") {
      if (this.bots.error) return placeholder("Bots", `Could not read the bot roster: ${this.bots.error}`, "alert", this.bots.retry);
      if (!this.bots.loaded) return placeholder("Bots", "Reading the bot roster…", "status");
      return renderBotsBoard({
        board: this.botsBoard(),
        mobileNav: this.mobileNavLayout,
        onToggleNavigation: toggleNavigationDrawer,
        onOpenBot: this.openBot,
        onOpenSession: this.openWorkSession,
        onCreate: () => this.createNewBot(),
        expandedBotId: this.expandedBoardBot,
        onToggleBot: this.toggleBoardBot,
        now: Date.now(),
      });
    }
    if (!bot) {
      if (!this.bots.loaded) {
        return this.bots.error
          ? placeholder("Bot", this.bots.error, "alert", this.bots.retry)
          : placeholder("Bot", "Loading bot…", "status");
      }
      return placeholder("Bot not found", "This bot does not exist or has been archived.", "alert");
    }
    // Its chat opens again once it is restored; until then it takes no messages from here.
    if (bot.archived) {
      return placeholder(bot.name, `${bot.name} is archived. Its chat and memory are kept; restore it to open the chat again.`, "status",
        () => this.bots.restore(bot), this.bots.pendingId === bot.id ? "Restoring…" : "Restore");
    }
    const session = this.listedSession(bot.sessionId);
    if (!session) {
      return this.sessions.error
        ? placeholder(bot.name, this.sessions.error, "alert", () => void this.refreshSessions())
        : placeholder(bot.name, `Opening ${bot.name}'s chat…`, "status");
    }
    const sheet = this.mobileNavLayout;
    const panelOpen = sheet ? this.bots.sheetOpen : this.bots.panel.open;
    const panelId = `bot-panel-${bot.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
    if (panelOpen) this.syncActivity();
    const queue = this.botWorkQueue(bot.id);
    // The panel's Run status belongs to the conversation it was reported for: another bot never inherits it.
    const botRunStatus = this.botPaneRunStatus?.session.id === bot.sessionId ? this.botPaneRunStatus : undefined;
    const indicator = this.botPanelIndicator(queue, botRunStatus);
    const paneBot: PaneBot = {
      bot: {
        id: bot.id, name: bot.name, ...(bot.title ? { title: bot.title } : {}), ...(bot.avatar ? { avatar: bot.avatar } : {}),
        ...(bot.memory ? { memory: bot.memory } : {}), ...(bot.worker ? { worker: bot.worker } : {}),
      },
      panelOpen,
      panelId,
      ...(indicator ? { indicator } : {}),
    };
    const call = this.voice.call?.bot.id === bot.id ? this.voice.call : undefined;
    const settingsCall = this.bots.settingsCall();
    const utilityDefault = this.utilityModelName();
    // A call under way stays reachable even if the ChatGPT login went meanwhile.
    const paneCall: PaneCall | undefined = call || this.bots.callsAvailable() ? { botId: bot.id, inCall: Boolean(call) } : undefined;
    const expanded = !call && this.botPanelShownExpanded();
    return html`<div class="bot-workspace ${panelOpen && !sheet ? "bot-workspace--panel" : ""} ${expanded ? "bot-workspace--expanded" : ""}" data-bot-id=${bot.id}>
      <div class="bot-workspace__chat">
        ${call?.minimized ? renderCallBar({ ...this.callViewProps(bot, call), floating: false }) : nothing}
        ${keyed(bot.id, html`<hui-app
          class="hui-session-pane-app bot-workspace__pane"
          embedded-pane
          pane-session-id=${bot.sessionId}
          .paneSession=${session}
          .paneId=${`bot-${bot.id}`}
          .paneActive=${true}
          .paneVisible=${true}
          .paneNarrow=${sheet}
          .paneMobileNav=${this.mobileNavLayout}
          .panePowerNotice=${this.powerNoticeState()}
          .paneToast=${this.toast}
          .paneBot=${paneBot}
          .paneBotCost=${this.botCost()}
          .onPaneBotPanel=${this.toggleBotPanel}
          .onPaneRunStatus=${(state: RunStatusProps | undefined) => { this.botPaneRunStatus = state; }}
          .onPaneNavigate=${(id: string) => {
            const target = this.listedSession(id);
            if (target && id !== bot.sessionId) this.selectSession(target);
          }}
          .onPaneRegistryChange=${() => this.refreshSessions(true).then(() => this.updateComplete).then(() => {})}
          .paneGroups=${this.sessions.revision ? this.sessions.groups : undefined}
          .onPaneUpdate=${(text: string, attachments: readonly Attachment[]) => this.handleUpdateCommand(text, attachments)}
          .onPaneDraftChange=${(sessionId: string, hasDraft: boolean) => this.composer.markSessionDraft(sessionId, hasDraft)}
          .paneBots=${this.mentionable()}
          .onPaneOpenBot=${this.openBot}
        ></hui-app>`)}
        ${call && !call.minimized ? renderCallView(this.callViewProps(bot, call)) : nothing}
      </div>
      ${panelOpen ? renderBotPanel({
        bot,
        id: panelId,
        view: this.bots.panelView,
        ...(this.bots.panelOpenedFrom ? { openedFrom: this.bots.panelOpenedFrom } : {}),
        sheet,
        expandable: !sheet && !call,
        expanded,
        width: this.bots.panel.width,
        timezone: localTimezone(),
        work: {
          queue,
          expanded: this.bots.panelWorkExpanded,
          onToggle: this.bots.togglePanelWork,
          tree: sessionAgentTree(this.sessions.groups, bot.sessionId, this.dashboard.board, { includeArchived: false }),
          mode: this.bots.panelWorkMode,
          onMode: this.bots.setPanelWorkMode,
          treeShowFinished: this.bots.panelWorkShowFinished,
          onTreeShowFinished: this.bots.togglePanelWorkShowFinished,
        },
        ...(botRunStatus ? { runStatus: botRunStatus } : {}),
        onOpenSession: this.openWorkSession,
        ...(paneCall ? { call: renderCallButton({ botName: bot.name, inCall: paneCall.inCall, onCall: this.paneCallAction(bot) }) } : {}),
        onView: this.selectBotPanelView,
        onClose: this.closeBotPanel,
        onExpand: this.expandBotPanel,
        onResize: this.resizeBotPanel,
        routines: {
          automation: this.automation.snapshot,
          error: this.automation.error,
          pending: this.automation.pending,
          formError: this.automation.formError,
          actionError: this.automation.actionError,
          onCreate: this.automation.create,
          onFormError: this.automation.reportFormError,
          onSetEnabled: this.automation.setEnabled,
          onRun: this.automation.run,
          onDelete: this.automation.delete,
          onRetry: this.automation.load,
        },
        tools: this.botTools.props(bot),
        facts: this.botFacts,
        usage: this.botUsage.state,
        triggers: this.botTriggers.props(bot),
        settings: {
          models: this.control.pi?.model.catalog ?? [],
          ...(utilityDefault ? { utilityDefault } : {}),
          saves: this.bots.savesOf(bot.id),
          onChange: (key, value) => this.bots.changeSetting(bot.id, key, value),
          onDismiss: (key) => this.bots.dismissSetting(bot.id, key),
          call: settingsCall,
          manage: { onArchive: () => this.bots.requestArchive(bot), onDelete: () => this.bots.requestDelete(bot) },
          workersExist: this.launcher.workers.length > 0,
          // A bot on a worker works in a folder there: its folders come from that worker, never from this machine.
          directory: {
            suggestions: this.launcher.directorySuggestionsFrom === (bot.worker?.id ?? "") ? this.launcher.directorySuggestions : [],
            onInput: (value) => this.launcher.loadDirectorySuggestions(value, bot.worker?.id),
          },
        },
      }) : nothing}
    </div>`;
  }

  private renderBotDialogs() {
    if (this.embeddedPane) return nothing;
    const { archiving, deleting } = this.bots;
    return html`${archiving ? renderBotArchiveDialog(archiving, this.bots.archivePending, this.bots.archiveError, this.bots.confirmArchive, this.bots.closeArchive) : nothing}
    ${deleting ? renderBotDeleteDialog(deleting, this.bots.deletePending, this.bots.deleteError, this.bots.confirmDelete, this.bots.closeDelete) : nothing}
    ${this.renderBotTemplateDialogs()}`;
  }

  private renderBotTemplateDialogs() {
    const importing = this.botImports.importProps();
    const exporting = this.botImports.exportProps();
    return html`${importing ? renderBotImportDialog(importing) : nothing}${exporting ? renderBotExportDialog(exporting) : nothing}`;
  }

  /* ── calls with bots ─────────────────────────────────────────── */

  /** Captures only the bot's id: a rendered button may keep an older closure, and the bot is read again when used. */
  private paneCallAction(bot: BotView): () => void {
    const botId = bot.id;
    return () => {
      const current = this.bots.list.find((candidate) => candidate.id === botId);
      if (current) this.openCall(current);
    };
  }

  /** Calls a bot (or returns to its call) and shows its view. One call at a time, on GPT-Live. */
  private openCall = (bot: BotView) => {
    if (!this.voice.startCall({ id: bot.id, sessionId: bot.sessionId, name: bot.name })) {
      this.sessions.notify(`Hang up the call with ${this.voice.call?.bot.name ?? "the other bot"} first.`, true);
      return;
    }
    // The call shows over the chat, which an expanded panel hides.
    this.bots.expandPanel(false);
    // A phone's panel is a sheet over the chat: a call placed from its profile takes the screen back, so the call view
    // is not left behind the sheet it was started from.
    if (this.mobileNavLayout) this.bots.closePanel(true);
    if (this.view !== "bot" || this.activeBotId !== bot.id || this.settingsOpen) this.navigate({ kind: "bot", id: bot.id });
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(".bot-call__control--hangup, .bot-call__close")?.focus());
  };

  /** After the call view closes, focus returns to the chat it covered: the composer editor. */
  private focusBotChat() {
    void this.updateComplete.then(() => this.botPaneApp()?.updateComplete).then(() => {
      const pane = this.botPaneApp();
      const host = pane?.renderRoot.querySelector<HTMLElement>("[data-composer-editor]");
      if (host) composerEditorFor(host)?.focus();
    });
  }

  private callViewProps(bot: Pick<BotView, "id" | "name" | "title" | "avatar" | "sessionId" | "memory">, call: NonNullable<VoiceController["call"]>): CallViewProps {
    const own = call.bot.kind === "session";
    return {
      bot: { id: bot.id, name: bot.name, ...(bot.title ? { title: bot.title } : {}), ...(bot.avatar ? { avatar: bot.avatar } : {}) },
      state: call.state,
      now: this.voice.now,
      summarizing: !own && Boolean(bot.memory?.waiting),
      // Read by the call's two lanes on every tick, never rendered.
      micLevel: () => this.voice.micLevel(),
      voiceLevel: () => this.voice.voiceLevel(),
      onToggleMic: () => this.voice.toggleMic(),
      onToggleSpeaker: () => this.voice.toggleSpeaker(),
      onMinimize: () => {
        this.voice.minimize();
        void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(".bot-call-bar__open")?.focus());
      },
      onExpand: () => {
        // A bot's call returns to the bot's chat; a conversation's call is already over its own chat.
        if (!own && (this.view !== "bot" || this.activeBotId !== bot.id || this.settingsOpen)) this.navigate({ kind: "bot", id: bot.id });
        this.voice.expand();
        void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(".bot-call__control--hangup")?.focus());
      },
      onHangUp: () => {
        this.voice.hangUp();
        if (own) this.focusActiveComposer();
        else this.focusBotChat();
      },
      onClose: () => {
        this.voice.closeCall();
        if (own) this.focusActiveComposer();
        else this.focusBotChat();
      },
    };
  }

  /** A conversation's own call, open over the conversation it belongs to: the same view a bot's call draws in its chat. */
  private renderSessionCallView() {
    const call = this.voice.call;
    if (!call || call.bot.kind !== "session" || call.minimized || this.embeddedPane) return nothing;
    if (this.conversation.selected?.id !== call.bot.sessionId) return nothing;
    return html`<div class="shell-call-view">${renderCallView(this.callViewProps(this.sessionCallBot(call), call))}</div>`;
  }

  /** What a conversation's call draws as its owner: the conversation's own title, and the default face. */
  private sessionCallBot(call: NonNullable<VoiceController["call"]>) {
    return { id: call.bot.id, name: call.bot.name, sessionId: call.bot.sessionId } as Pick<BotView, "id" | "name" | "title" | "avatar" | "sessionId" | "memory">;
  }

  /** The call, while the operator is elsewhere in HUI (another page, another bot, Settings). */
  private floatingCall() {
    const call = this.voice.call;
    if (this.embeddedPane || !call) return undefined;
    if (this.view === "bot" && this.activeBotId === call.bot.id && !this.settingsOpen) return undefined;
    return call;
  }

  /** The call that draws the minimized strip here: a conversation's own call keeps its full view instead once it is
   * open over the conversation it belongs to. */
  private floatingCallBar() {
    const call = this.floatingCall();
    if (!call) return undefined;
    const own = call.bot.kind === "session" && !call.minimized && this.conversation.selected?.id === call.bot.sessionId;
    return own ? undefined : call;
  }

  /** That call stays in sight in a band above the page's content (`shell--call-bar` makes room), never over it. */
  private renderFloatingCallBar() {
    const call = this.floatingCallBar();
    if (!call) return nothing;
    const bot = this.bots.list.find((candidate) => candidate.id === call.bot.id) ?? { id: call.bot.id, name: call.bot.name, sessionId: call.bot.sessionId };
    return renderCallBar({ ...this.callViewProps(bot, call), floating: true });
  }

  /* ── settings ─────────────────────────────────────────────────────────── */

  private closeSettings = () => {
    const exit = settingsCloseNavigation(this.settingsReturnTarget);
    this.navigate(exit.target, exit.replace);
  };

  /**
   * pi's configuration is read on demand rather than at boot: it costs a
   * filesystem walk, and most sessions never open Settings.
   */
  private openSettings = () => {
    const current = resolveNavigation(window.location.pathname).target;
    this.settingsReturnTarget = settingsReturnTarget(current);
    this.navigate({ kind: "settings", page: this.settingsPage });
  };

  private loadSettingsData = () => {
    this.control.loadStale();
    this.automation.load();
  };

  private loadLaunchPreferences() {
    if (this.control.pi) {
      this.launcher.seedPreferences(this.control.pi, this.control.settings.models.primary, this.control.settings.models.thinking);
      return;
    }
    this.control.loadPi();
  }

  private loadOperationalData = (force = false) => {
    if (this.control.observabilityLoading) return;
    this.control.loadControlSurfaceData(force);
    this.automation.load();
    this.control.loadObservability(force);
  };

  /** A component inside the app (a Work pane launcher's or the VS Code view's Settings link) asks for a Settings page,
   * and optionally the section to scroll to. Cancelling the event tells it the app navigated, so its link does not
   * load the page. The section is scrolled to once it renders and kept there while sections above it load. */
  private stopSettingsScroll: (() => void) | undefined;
  private onExtensionsChanged = () => { void this.loadExtensionPages(); };

  private async loadExtensionPages() {
    try {
      const { extensions } = await loadExtensions();
      // A page that was open when its extension was disabled stays on screen; its component reports the state.
      this.extensionPages = extensionPageLinks(extensions);
    } catch {
      this.extensionPages = [];
    }
    this.requestUpdate();
  }

  private onExtensionNavigate = (event: Event) => {
    const path = (event as CustomEvent<{ path?: unknown }>).detail?.path;
    if (typeof path !== "string") return;
    const resolved = resolveNavigation(path);
    if (resolved.target.kind !== "session") return;
    event.preventDefault();
    this.navigate(resolved.target);
  };

  private onOpenExtensionPanelRequest = (event: Event) => {
    const layout = this.work.layout;
    const sessionId = layout ? activeSessionPane(layout).sessionId : undefined;
    if (!sessionId) return;
    event.preventDefault();
    const detail = (event as CustomEvent<OpenExtensionPanelDetail>).detail;
    const id = detail?.id;
    const icon = detail?.icon;
    this.closeSettings();
    this.work.showView(sessionId, { kind: "extension", ...(id ? { id } : {}), ...(icon ? { icon } : {}) }, true);
  };

  private onOpenSettingsRequest = (event: Event) => {
    const detail = (event as CustomEvent<Partial<Record<keyof OpenSettingsDetail, unknown>> | undefined>).detail;
    const page = SETTINGS_PAGES.find((entry) => entry.id === detail?.page)?.id;
    if (!page) return;
    event.preventDefault();
    this.stopSettingsScroll?.();
    this.stopSettingsScroll = undefined;
    if (this.work.narrow) this.work.hideNarrow();
    this.openSurfaceSettings(page);
    const section = typeof detail?.section === "string" ? detail.section : "";
    if (section) this.stopSettingsScroll = scrollSettingsSection(this, section);
  };

  private openSurfaceSettings = (page: SettingsPage) => {
    const current = resolveNavigation(window.location.pathname).target;
    this.settingsReturnTarget = settingsReturnTarget(current);
    this.navigate({ kind: "settings", page });
  };

  /** The orb's loudness is a CSS variable on the element, never a render input: a frame's level must not redraw the chat. */
  private setVoiceLevel(level: number): void {
    const orb = this.renderRoot.querySelector?.<HTMLElement>(".voice-orb");
    if (orb) orb.style.setProperty("--voice-level", Math.min(1, Math.max(0, level)).toFixed(2));
  }

  /** Stops the open conversation's run for voice mode (talking over the agent, or before a new utterance). */
  private stopVoiceRun = async (): Promise<void> => {
    const session = this.conversation.selected;
    if (!session || this.conversation.connection !== "live") return;
    if (!this.conversation.streaming && session.status === "idle") return;
    try {
      await abortSession(session.id);
    } catch {
      // The run may have finished on its own while the abort was on its way.
    }
    const deadline = Date.now() + 4_000;
    while (Date.now() < deadline) {
      const current = this.conversation.selected;
      if (!current || current.id !== session.id) return;
      if (!this.conversation.streaming && current.status === "idle") return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  /** Sends one spoken utterance as the operator's message: talking over the agent stops its run first. */
  private sendVoiceUtterance = async (text: string): Promise<boolean> => {
    const session = this.conversation.selected;
    if (!session || this.conversation.connection !== "live") return false;
    if (this.conversation.streaming || session.status !== "idle") await this.stopVoiceRun();
    const current = this.conversation.selected;
    if (!current || current.id !== session.id || this.conversation.connection !== "live") return false;
    await sendPrompt(session.id, text);
    return true;
  };

  private selectSettingsPage = (page: SettingsPage) => {
    // Removed settings regions still exist in the measured inventory, but are
    // intentionally unreachable in HUI's direct route state.
    const resolved = resolveNavigation(`/settings/${page}`);
    if (resolved.target.kind === "settings") {
      this.navigate(resolved.target);
    }
  };

  /** Copy a full path from a table row and confirm on the trigger itself. */
  private copyPath = (path: string, trigger: HTMLElement) => {
    void writeClipboardText(path).then((copied) => {
      if (!copied) return;
      trigger.dataset["copied"] = "true";
      trigger.dataset["huiTooltip"] = "Copied";
      window.setTimeout(() => { delete trigger.dataset["copied"]; trigger.dataset["huiTooltip"] = "Copy full path"; }, 1500);
    });
  };

  private openPageById(id: "new-session" | "sessions" | "connectors") {
    const page = HUI_PAGES.find((candidate) => candidate.id === id);
    if (page) this.openPage(page);
  }

  private openNewSession = (group?: SessionGroup) => {
    // The group's own mode when it states one, else Settings' default for a session nobody chose a mode for.
    this.launcher.open(group);
    this.launcher.selectDefaultAutonomousMode(this.control.settings.sessions.autonomousDefault);
    this.openPageById("new-session");
  };

  private updateSessionOptions = (options: SidebarSessionOptions) => {
    this.menuFor = "";
    this.sessions.closeGroupMenu();
    this.sessionOptions = options;
    writeSidebarSessionOptions(options);
  };

  private openGroupAction = (action: GroupMenuAction, group?: SessionGroup) => {
    if (action === "chief" && group) {
      void this.createChiefForGroup(group);
      return;
    }
    const next: typeof this.groupAction = action === "new" ? { action } : group ? { action, group } : undefined;
    if (!next) return;
    this.groupMutationError = "";
    this.groupActionReturnFocus = this.renderRoot.querySelector<HTMLElement>(
      group ? `[data-group-menu-trigger="${CSS.escape(group.label)}"]` : "[data-new-group-trigger]",
    ) ?? undefined;
    this.groupAction = next;
    if (next.action === "new") {
      this.groupDefaultCwd = "";
      this.groupDefaultMode = "branch";
      this.groupDefaultRef = "";
      this.groupDefaultWorker = "";
      this.groupDefaultAutonomousMode = "";
      this.groupDefaultSupervisorMode = "";
      this.groupCheckout = undefined;
      this.groupCheckoutDirectory = "";
      this.groupCheckoutLoading = false;
      this.groupCheckoutError = "";
      // A checkout read from a dialog opened earlier must not land in this one.
      this.groupCheckoutRequest += 1;
      this.groupCreateChief = false;
      this.groupDefaultConnectors = {};
      this.launcher.loadWorkers();
    }
    if (next.action === "defaults") {
      this.groupDefaultCwd = next.group.cwd ?? next.group.sessions[0]?.cwd ?? "~/";
      this.groupDefaultMode = next.group.workspaceMode ?? "branch";
      this.groupDefaultRef = next.group.baseRef ?? "";
      this.groupDefaultWorker = next.group.worker ?? "";
      this.groupDefaultConnectors = { ...(next.group.connectors ?? {}) };
      this.groupDefaultAutonomousMode = next.group.autonomousMode ?? "";
      this.groupDefaultSupervisorMode = next.group.supervisorMode ?? "";
      // Only a group without a chief offers to create one, so the checkbox starts cleared.
      this.groupCreateChief = false;
      this.groupCheckoutDirectory = "";
      this.launcher.loadWorkers();
      // Its roster says whether this group already has a chief to open.
      this.ensureBots();
      this.requestGroupCheckout(this.groupDefaultCwd, true);
    }
  };

  /** The group's own chief: one bot in its own folder, on the group's machine, whose chat carries the project's
   * context. The group's directory is where the sessions it starts run. Asking twice opens the one it already has. */
  private createChiefForGroup = async (group: SessionGroup): Promise<void> => {
    if (this.chiefPending) return;
    this.chiefPending = true;
    try {
      const bot = await createStaffChief({ group: group.label });
      this.bots.selectTab("bots");
      this.ensureBots();
      void this.bots.refresh();
      this.openBot(bot.id);
    } catch (error) {
      this.sessions.notify(error instanceof Error ? error.message : "The chief could not be created.", true);
    } finally {
      this.chiefPending = false;
    }
  };

  /** A group created with the checkbox already exists, so its chief's failure only reports; the group's menu can
   * create it again. */
  private createChiefForCreatedGroup = async (group: string): Promise<void> => {
    if (this.chiefPending) return;
    this.chiefPending = true;
    try {
      await createStaffChief({ group });
      this.ensureBots();
      void this.bots.refresh();
    } catch (error) {
      const reason = error instanceof Error ? error.message : "The chief could not be created.";
      this.sessions.notify(`Group “${group}” was created, but its Chief of Staff was not: ${reason} Create it from the group's ⋯ menu.`, true);
    } finally {
      this.chiefPending = false;
    }
  };

  /** A directory whose Git read has not settled cannot be saved as a group's target. */
  private groupCheckoutBlocked(): boolean {
    return Boolean(this.groupDefaultCwd.trim()) && (this.groupCheckoutLoading || Boolean(this.groupCheckoutError));
  }

  private requestGroupCheckout(input: string, initial = false) {
    this.groupDefaultCwd = input;
    const directory = input.trim();
    if (directory === this.groupCheckoutDirectory && !initial) return;
    this.groupCheckoutDirectory = directory;
    const marker = ++this.groupCheckoutRequest;
    this.groupCheckout = undefined;
    this.groupCheckoutError = "";
    if (!initial) {
      this.groupDefaultMode = "branch";
      this.groupDefaultRef = "";
    }
    this.groupCheckoutLoading = Boolean(directory);
    if (!directory) return;
    // The directory is on the group's machine, so that machine answers for its Git.
    void loadGitCheckout(directory, this.groupDefaultWorker || undefined).then((checkout) => {
      if (marker !== this.groupCheckoutRequest) return;
      this.groupCheckout = checkout;
      if (!checkout.available) {
        this.groupDefaultMode = "branch";
        this.groupDefaultRef = "";
      } else if (!this.groupDefaultRef) {
        this.groupDefaultRef = checkout.defaultBranch || checkout.headBranch || "HEAD";
      }
    }).catch((error: unknown) => {
      if (marker === this.groupCheckoutRequest) this.groupCheckoutError = error instanceof Error ? error.message : "Could not inspect this directory.";
    }).finally(() => {
      if (marker === this.groupCheckoutRequest) this.groupCheckoutLoading = false;
    });
  }

  private closeGroupAction = () => {
    this.groupCheckoutRequest += 1;
    const returnFocus = this.groupActionReturnFocus;
    this.groupActionReturnFocus = undefined;
    const dialog = this.renderRoot.querySelector?.(".group-action-dialog");
    if (dialog instanceof HTMLDialogElement) closeModal(dialog);
    this.groupAction = undefined;
    this.groupMutationError = "";
    void this.updateComplete.then(() => {
      const narrow = window.matchMedia(APP_SHELL_DRAWER_MEDIA).matches;
      const target = narrow
        ? this.renderRoot.querySelector<HTMLElement>(".chat-pane__nav-toggle, .topbar-nav-toggle")
        : returnFocus;
      if (target?.isConnected) target.focus();
    });
  };

  private submitGroupAction = (event: SubmitEvent) => {
    event.preventDefault();
    if (!this.groupAction || this.groupMutationPending) return;
    if ((this.groupAction.action === "defaults" || this.groupAction.action === "new") && this.groupCheckoutBlocked()) return;
    const form = event.currentTarget;
    if (!(form instanceof HTMLFormElement)) return;
    const data = new FormData(form);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    const state = this.groupAction;
    const name = value("name");
    const directory = value("cwd");
    // A group may get its Chief of Staff while its New session defaults are saved, not only as it is created.
    const wantsChief = (state.action === "new" || state.action === "defaults") && this.groupCreateChief;
    if (wantsChief && !directory) {
      this.groupMutationError = "Choose a working directory first: a Chief of Staff starts this group's sessions there.";
      return;
    }
    this.groupMutationPending = true;
    this.groupMutationError = "";
    const git = this.groupCheckout?.available;
    // A mode the dialog leaves on "Use global default" clears the group's own answer, so it inherits Settings again.
    const autonomy = this.groupDefaultAutonomousMode;
    const supervisor = this.groupDefaultSupervisorMode;
    const operation = state.action === "new"
      ? createSessionGroup({ name, cwd: directory, worker: this.groupDefaultWorker,
          workspaceMode: git ? this.groupDefaultMode : "", baseRef: git ? this.groupDefaultRef : "",
          autonomousMode: autonomy, supervisorMode: supervisor })
      : state.action === "rename"
        ? updateSessionGroup(state.group.label, { name })
        : state.action === "defaults"
          ? updateSessionGroup(state.group.label, { cwd: directory, worker: this.groupDefaultWorker,
              workspaceMode: git ? this.groupDefaultMode : "", baseRef: git ? this.groupDefaultRef : "",
              connectors: this.groupDefaultConnectors,
              autonomousMode: autonomy, supervisorMode: supervisor })
          : deleteSessionGroup(state.group.label);
    void operation
      .then(({ revision, groups }) => {
        this.sessions.receive(revision, groups);
        if (state.action === "new") {
          // A successful creation must be visible even when filters hid every row.
          this.search = "";
          this.updateSessionOptions({ ...this.sessionOptions, groupBy: "custom", status: "all", hideEmpty: "filtering" });
          this.sessions.expandGroup(name);
        }
        if (this.conversation.selected) {
          const refreshed = groups.flatMap((entry) => entry.sessions).find((session) => session.id === this.conversation.selected?.id);
          if (refreshed) this.conversation.select(refreshed);
        }
        this.closeGroupAction();
        if (wantsChief) void this.createChiefForCreatedGroup(state.action === "defaults" ? state.group.label : name);
      })
      .catch((error: unknown) => {
        this.groupMutationError = error instanceof Error ? error.message : "Could not update that group.";
      })
      .finally(() => {
        this.groupMutationPending = false;
      });
  };

  /** The machine, directory and Git targets a group's sessions start in, shared by creating a group and editing its
   * New session defaults; the same dialog also states how those sessions start and how they are supervised. */
  private renderGroupTargetFields() {
    const globalAuto = this.control.settings.sessions.autonomousDefault;
    const globalSupervisor = this.control.settings.sessions.supervisorMode;
    return html`
      ${this.launcher.workers.length ? html`<div class="field input-dialog__field"><span>Run on</span>
        ${renderPicker({ label: "Run on", value: this.groupDefaultWorker, disabled: this.groupMutationPending,
          options: [{ value: "", label: "Local", description: "This machine." },
            ...this.launcher.workers.map((worker) => ({ value: worker.id, label: worker.name,
              description: worker.state === "connected" ? "Remote worker, connected." : `Remote worker, ${worker.state}.` }))],
          showSelectedDescription: true,
          onChange: (value) => {
            this.groupDefaultWorker = value;
            this.groupCheckoutDirectory = "";
            this.requestGroupCheckout(this.groupDefaultCwd, true);
          } })}
      </div>` : null}
      <div class="field input-dialog__field"><label for="group-default-cwd">Working directory</label>
        ${renderDirectoryPicker({ id: "group-default-cwd", label: "Working directory", value: this.groupDefaultCwd, suggestions: this.launcher.directorySuggestionsFrom === this.groupDefaultWorker ? this.launcher.directorySuggestions : [], onInput: this.requestDirectorySuggestions, inputClass: "settings-input", externalLabel: true, openOnFocus: false })}
      </div>
      ${this.groupCheckoutLoading ? html`<p role="status">Checking repository…</p>` : null}
      ${this.groupCheckoutError ? html`<p role="alert">${this.groupCheckoutError}</p>` : null}
      ${this.groupCheckout?.available ? html`
        <div class="field input-dialog__field"><span>Environment</span>
          ${renderPicker({ label: "Environment", value: this.groupDefaultMode, disabled: this.groupMutationPending,
            options: [{ value: "branch", label: "Branch", description: "Work in the current checkout." },
              { value: "worktree", label: "New worktree", description: "Start each session in an isolated Git worktree." }],
            showSelectedDescription: true,
            onChange: (value) => { this.groupDefaultMode = value === "worktree" ? "worktree" : "branch"; } })}
        </div>
        <div class="field input-dialog__field"><span>Base branch</span>
          ${renderPicker({ label: "Base branch", value: this.groupDefaultRef, disabled: this.groupMutationPending,
            options: [...new Set([this.groupDefaultRef, this.groupCheckout.defaultBranch, ...this.groupCheckout.branches].filter(Boolean))].map((value) => ({ value, label: value })),
            searchable: true, searchPlaceholder: "Search branches or enter a commit",
            customOption: (query) => query.trim() ? { value: query.trim(), label: query.trim() } : null,
            onChange: (value) => { this.groupDefaultRef = value; } })}
        </div>
        ${this.groupDefaultMode === "worktree" ? html`<p class="exec-approval-sub">Choose a branch suffix when starting each session.</p>` : null}
      ` : null}
      <div class="field input-dialog__field"><span>Default autonomy</span>
        ${renderPicker({ label: "Default autonomy", value: this.groupDefaultAutonomousMode, disabled: this.groupMutationPending,
          options: [
            { value: "", label: "Use global default", description: `New sessions open on Settings' Autonomous default (${globalAuto}).` },
            { value: "off", label: "Off", description: "You drive those sessions; HUI's supervisor leaves them alone." },
            { value: "autonomous", label: "Autonomous", description: "Drive the task straight to a verified outcome and report." },
          ],
          showSelectedDescription: true,
          onChange: (value) => {
            this.groupDefaultAutonomousMode = value === "off" || value === "autonomous" ? value : "";
          } })}
      </div>
      <div class="field input-dialog__field"><span>Supervisor</span>
        ${renderPicker({ label: "Supervisor", value: this.groupDefaultSupervisorMode, disabled: this.groupMutationPending,
          options: [
            { value: "", label: "Use global default", description: `Inherits Settings → Tools (${globalSupervisor}).` },
            { value: "auto", label: "Auto", description: "Tier-0 guards plus a stateless judge that unblocks stopped sessions." },
            { value: "rules-only", label: "Rules only", description: "Resume crashed runs mechanically; escalate idle stops." },
            { value: "off", label: "Off", description: "Disable automatic supervision for this group." },
          ],
          showSelectedDescription: true,
          onChange: (value) => {
            this.groupDefaultSupervisorMode = value === "auto" || value === "rules-only" || value === "off" ? value : "";
          } })}
      </div>
    `;
  }

  /** The Chief of Staff a group already has: the bot whose own group it is. */
  private groupChief = (label: string): BotView | undefined =>
    this.bots.list.find((bot) => bot.group === label && !bot.archived);

  /** The group's chief chat, opened from the dialog that reports the group already has one. */
  private openGroupChief = (botId: string) => {
    this.closeGroupAction();
    this.openBot(botId);
  };

  /**
   * The Default connectors field of New session defaults: the Connectors page's logo, name and state dot with one
   * switch per connector. A switch that matches the global default stores no override, so the group follows Settings
   * again; Reset clears every override at once.
   */
  private renderGroupConnectorFields() {
    const connectors = this.connectors.connectors;
    if (!connectors.length) return null;
    const overrides = this.groupDefaultConnectors;
    const overrideCount = Object.keys(overrides).length;
    return html`<div class="input-dialog__field group-connectors">
      <div class="group-connectors__head">
        <span class="group-connectors__title">Default connectors</span>
        ${overrideCount ? html`<button type="button" class="group-connectors__reset" aria-label="Reset default connectors"
          ?disabled=${this.groupMutationPending} @click=${this.resetGroupConnectors}>Reset</button>` : null}
      </div>
      <p class="group-connectors__hint">New sessions in this group use these connector defaults. Each follows its global default until you change it here.</p>
      <div class="group-connectors-list">
        ${connectors.map((connector) => {
          const enabled = inheritedConnectorEnabled(connector, overrides);
          const overridden = Object.hasOwn(overrides, connector.id);
          const tone = connectorStateTone(connector.state);
          const showsState = tone !== "muted";
          const state = showsState ? `${connectorStateLabel(connector.state)} · ` : "";
          return html`<div class="group-connectors-row" data-connector-id=${connector.id}>
            ${renderConnectorTile(connector)}
            <div class="group-connectors-row__copy">
              <div class="group-connectors-row__name"><span class="group-connectors-row__label">${connector.name}</span>${showsState
                ? html`<span class="connector-dot connector-dot--${tone}" aria-hidden="true"></span>` : null}</div>
              <div class="group-connectors-row__meta">${state}${overridden
                ? `Group override · global default: ${connector.defaultEnabled ? "on" : "off"}`
                : `Global default: ${connector.defaultEnabled ? "on" : "off"}`}</div>
            </div>
            ${renderSettingsToggle(`Default connector ${connector.name} for group`, enabled, (checked) => {
              this.groupDefaultConnectors = nextGroupConnectorOverrides(connector, checked, this.groupDefaultConnectors);
            }, this.groupMutationPending)}
          </div>`;
        })}
      </div>
    </div>`;
  }

  private resetGroupConnectors = () => {
    this.groupDefaultConnectors = {};
  };

  /**
   * The Chief of Staff field of New session defaults: the chief a group already has, with the button that opens its
   * chat, or the same checkbox New group offers, whose submit creates it beside the saved defaults.
   */
  private renderGroupChiefFields(label: string) {
    const chief = this.groupChief(label);
    return html`<div class="input-dialog__field group-action-dialog__chief">
      <span class="group-action-dialog__chief-title">Chief of Staff</span>
      ${chief ? html`
        <p class="group-action-dialog__chief-active">Chief of Staff active: ${chief.name} · ${chief.status}</p>
        <button type="button" class="btn" ?disabled=${this.groupMutationPending} @click=${() => this.openGroupChief(chief.id)}>Open Chief</button>
      ` : html`
        <label class="group-action-dialog__chief-choice"><input type="checkbox" aria-describedby="group-action-chief-description" .checked=${this.groupCreateChief} ?disabled=${this.groupMutationPending}
          @change=${(event: Event) => { this.groupCreateChief = (event.currentTarget as HTMLInputElement).checked; }} /><span>Create a Chief of Staff</span></label>
        <span class="exec-approval-sub" id="group-action-chief-description">A chief plans and starts this group's work from its own chat, using this directory for the sessions it creates.</span>
      `}
    </div>`;
  }

  private renderGroupActionDialog() {
    const state = this.groupAction;
    if (!state) return null;
    const { action } = state;
    const title = state.action === "defaults"
      ? `New session defaults for “${sessionGroupLabel(state.group.label)}”`
      : state.action === "rename"
        ? `Rename group “${sessionGroupLabel(state.group.label)}”`
        : state.action === "new"
          ? "New group"
          : `Delete group “${sessionGroupLabel(state.group.label)}”`;
    return html`<dialog
      class="hui-modal-dialog group-action-dialog"
      aria-labelledby="group-action-title"
      @cancel=${(event: Event) => { event.preventDefault(); this.closeGroupAction(); }}
    >
      <form class="exec-approval-card" method="dialog" @submit=${this.submitGroupAction}>
        <div class="exec-approval-title" id="group-action-title">${title}</div>
        ${state.action === "defaults" ? html`
          <div class="exec-approval-sub">Choose where sessions created from this group start.</div>
          ${this.renderGroupTargetFields()}
          ${this.renderGroupChiefFields(state.group.label)}
          ${this.renderGroupConnectorFields()}
        ` : state.action === "new" ? html`
          <label class="field input-dialog__field"><span>Group name</span><input class="settings-input" name="name" type="text" required maxlength="200" /></label>
          ${this.renderGroupTargetFields()}
          <div class="input-dialog__field group-action-dialog__chief">
            <label class="group-action-dialog__chief-choice"><input type="checkbox" aria-describedby="group-action-chief-description" .checked=${this.groupCreateChief} ?disabled=${this.groupMutationPending}
              @change=${(event: Event) => { this.groupCreateChief = (event.currentTarget as HTMLInputElement).checked; }} /><span>Create a Chief of Staff</span></label>
            <span class="exec-approval-sub" id="group-action-chief-description">A chief plans and starts this group's work from its own chat, using this directory for the sessions it creates.</span>
          </div>
        ` : action === "delete" ? html`
          <div class="exec-approval-sub">The group is removed. Its sessions move back to OTHER.</div>
        ` : html`
          <label class="field input-dialog__field"><span>Group name</span><input class="settings-input" name="name" type="text" required maxlength="200" .value=${state.group.label} /></label>
        `}
        ${this.groupMutationError ? html`<p class="group-action-dialog__error" role="alert">${this.groupMutationError}</p>` : null}
        <div class="exec-approval-actions">
          <button type="submit" class="btn ${action === "delete" ? "danger" : "primary"}" ?disabled=${this.groupMutationPending || ((action === "defaults" || action === "new") && this.groupCheckoutBlocked())}>${this.groupMutationPending ? "Saving…" : action === "delete" ? "Delete" : action === "new" ? "Create group" : "Save"}</button>
          <button type="button" class="btn" @click=${this.closeGroupAction}>Cancel</button>
        </div>
      </form>
    </dialog>`;
  }

  /** The sleep-prevention notice's state; its buttons change that state and leave focus to the chat that draws it. */
  private powerNoticeState(): PowerNoticeProps {
    return {
      power: this.control.power,
      dismissed: this.control.powerNoticeDismissed,
      onTurnOff: () => this.control.setLidAwake(false),
      onDismiss: () => this.control.dismissPowerNotice(),
    };
  }

  /** The notice a chat this element renders draws in flow, its buttons returning focus to that chat's composer. */
  private chatPowerNotice(notice: PowerNoticeProps | undefined): PowerNoticeProps | undefined {
    if (!notice) return undefined;
    const focusComposer = () => this.embeddedPane ? this.composerEditor?.focus() : this.focusActiveComposer();
    return {
      ...notice,
      onTurnOff: () => { notice.onTurnOff(); focusComposer(); },
      onDismiss: () => { notice.onDismiss(); focusComposer(); },
    };
  }

  /**
   * A bot pane's Run status, built from its own conversation: the pane owns its goal editor, its plan refresh and its
   * watchers, so the shell cannot build it. Only a changed input goes out, and never inside the render that found it.
   */
  private reportPaneRunStatus(props: HomeProps): void {
    const session = props.session;
    if (!this.embeddedPane || !this.paneBot || !this.onPaneRunStatus || !session) return;
    const next: RunStatusProps = {
      id: `${this.paneId}-bot-run-status`,
      session,
      subagents: props.subagents,
      // The bot panel's Work section already lists what the bot started; these four sections are what it adds.
      childSessions: [],
      // The sidebar is the panel: its rows and its goal's attempts are drawn, with nothing folded behind a popover.
      panelOpen: true,
      onPanelOpenChange: () => {},
      ...(props.watchers ? { watchers: props.watchers } : {}),
      loading: props.opening || session.status === "starting",
      streaming: props.streaming,
      waiting: Boolean(props.question),
      sending: props.sending,
      connectionLive: props.connection === "live",
      goalPanel: props.goalPanel,
      progressRefresh: props.progressRefresh,
      onRecomputeProgress: props.onRecomputeProgress,
      onGoalChange: props.onGoalChange,
      onGoalEdit: props.onGoalEdit,
      onGoalSave: props.onGoalSave,
      onGoalCancelEdit: props.onGoalCancelEdit,
      onSelectSubagent: props.onSelectSubagent,
    };
    const previous = this.#reportedPaneRunStatus && paneRunStatusInputs(this.#reportedPaneRunStatus);
    const inputs = paneRunStatusInputs(next);
    if (previous && previous.every((input, index) => input === inputs[index])) return;
    this.#reportedPaneRunStatus = next;
    queueMicrotask(() => this.onPaneRunStatus?.(next));
  }

  private homeProps(): HomeProps {
    const sessionId = this.conversation.selected?.id;
    const send = this.factorySendProps();
    if (!this.embeddedPane) this.syncActivity();
    if (sessionId) {
      const canCompact = !this.paneBot
        && this.conversation.connection === "live"
        && !this.conversation.streaming
        && this.conversation.compaction?.status !== "running";
      syncActivitySession(sessionId, {
        transcript: this.conversation.transcript,
        subagents: this.conversation.subagents,
        usage: this.conversation.usage,
        compactable: !this.paneBot,
        ...(canCompact ? { onCompact: this.compactActiveSession } : {}),
      });
    }
    const launchModels = this.control.pi?.model.catalog ?? [];
    const launchModel = resolveLaunchModel(
      launchModels,
      this.launcher.model,
      `${this.control.pi?.model.defaultProvider}/${this.control.pi?.model.defaultModel}`,
    );
    const props: HomeProps = {
      session: this.conversation.selected,
      // File references open in the Work pane, which only multiplexed chat panes have (not a bot's chat).
      fileLinks: this.embeddedPane && this.paneCanAccessFiles(),
      // A chat without a Work pane (`/btw` in a bot's chat, or a chat rendered without the multiplexer) draws its side
      // chat in the inline rail; everywhere else it is a Work view (`views/work/side-chat.ts`).
      sideChatRail: !this.embeddedPane || Boolean(this.paneBot),
      mobileNavLayout: this.embeddedPane ? this.paneMobileNav && this.paneActive : this.mobileNavLayout,
      ...(this.embeddedPane && this.panePanelPicker ? { panelPicker: this.panePanelPicker } : {}),
      controlScope: this.embeddedPane ? this.paneId : undefined,
      // The open chat draws the sleep notice in flow under its header; a pane draws the one the shell hands it, so
      // no pane reads the power state, and the launcher draws none.
      ...(this.conversation.selected
        ? { powerNotice: this.chatPowerNotice(this.embeddedPane ? this.panePowerNotice : this.powerNoticeState()) }
        : {}),
      groups: this.listedGroups,
      findSession: (id) => this.listedSession(id),
      // The composer's round call button (liveVoice) is composerProps()'s, below: the app that owns the one call
      // places it for a bot's chat and a plain conversation alike.
      ...(this.paneBot && this.onPaneBotPanel ? { bot: {
        ...this.paneBot,
        onTogglePanel: () => this.onPaneBotPanel?.(),
      } } : {}),
      transcript: this.conversation.transcript,
      bots: this.mentionable(),
      onOpenBot: this.embeddedPane ? this.onPaneOpenBot : this.openBot,
      subagents: this.conversation.subagents,
      childSessions: this.childSessions,
      runStatusPanelOpen: this.runStatusOpenFor === this.conversation.selected?.id,
      onRunStatusPanelOpenChange: (open) => {
        if (sessionId !== this.conversation.selected?.id) return;
        this.runStatusOpenFor = open ? sessionId ?? "" : "";
      },
      opening: this.conversation.opening,
      openError: this.conversation.openError,
      streaming: this.conversation.streaming,
      ...(this.conversation.turnStartedAt !== undefined ? { turnStartedAt: this.conversation.turnStartedAt } : {}),
      stopping: this.conversation.stopping,
      continuing: this.continuing,
      chatPreferences: {
        ...this.control.appearance.chat,
        toolMarks: this.control.settings.chat.toolMarks,
        toolIcons: this.control.settings.chat.toolIcons,
      },
      question: this.conversation.question,
      connection: this.conversation.connection,
      copiedId: this.conversation.copiedId,
      expandedActivityIds: this.expandedActivityIds,
      transcriptWindowStart: this.transcriptWindowStart,
      showScrollToBottom: this.showScrollToBottom,
      ...this.conversation.props(),
      ...(this.embeddedPane && this.paneBotCost ? { botCost: this.paneBotCost } : {}),
      compaction: this.conversation.compaction,
      launching: this.launching,
      // The launch form's own feedback, never a chat notice: the page that started the session says it once, in flow.
      note: this.launchNote,
      noteLevel: this.launchNoteLevel,
      connectionNote: this.conversation.connectionNote,
      voice: this.voiceMode.props(),
      savedCopy: this.conversation.savedCopy,
      onForgetSaved: () => void this.conversation.forgetSaved(),
      onLaunch: this.requestLaunch,
      onSelectSession: this.selectSession,
      onClosePane: this.onPaneClose,
      paneMovable: Boolean(this.onPaneClose) && !this.paneNarrow,
      browserPreview: this.conversation.connection === "live" && this.control.settings.browser.enabled
        ? { visible: this.paneVisible, ...(this.onPaneBrowser ? { onExpand: () => this.onPaneBrowser?.() } : {}) }
        : undefined,
      onSelectSubagent: (sessionId) => {
        const openBot = this.embeddedPane ? this.onPaneOpenBot : this.openBot;
        const open = (session: SessionView) => session.bot && openBot ? openBot(session.bot.id) : this.selectSession(session);
        const session = this.sessions.groups.flatMap((group) => group.sessions)
          .find((candidate) => candidate.id === sessionId);
        if (session) open(session);
        else void this.refreshSessions().then(() => {
          const refreshed = this.sessions.groups.flatMap((group) => group.sessions)
            .find((candidate) => candidate.id === sessionId);
          if (refreshed) open(refreshed);
        });
      },
      taskSuggestions: {
        suggestions: this.suggestions.items,
        pendingId: this.suggestions.pendingId,
        copiedId: suggestionCopyId(this.conversation.copiedId),
        expanded: this.expandedActivityIds,
        jiraConfigured: this.suggestions.jiraConfigured === true,
        factoryEnabled: this.control.settings.labs.factory === true,
        onToggle: (suggestion, open) => this.setActivityExpanded(`suggestion:${suggestion.id}`, open),
        onStart: this.suggestions.start,
        onStartFactoryTask: (suggestion) => this.openFactoryNewLaneFromFollowup({
          title: suggestion.title,
          problem: suggestion.problem,
          ...(suggestion.fix ? { fix: suggestion.fix } : {}),
          cwd: suggestion.cwd,
          ...(this.conversation.selected?.group ? { group: this.conversation.selected.group } : {}),
          ...(this.conversation.selected ? { suggestion: { sessionId: this.conversation.selected.id, id: suggestion.id } } : {}),
        }),
        onCreateJira: this.suggestions.fileInJira,
        onCopy: (suggestion) => { void this.conversation.copy(taskSuggestionPrompt(suggestion), `suggestion:${suggestion.id}`); },
        onDismiss: this.suggestions.dismiss,
      },
      watchers: this.watchers.items.length ? {
        watchers: this.watchers.items,
        pendingId: this.watchers.pendingId,
        log: this.watchers.log,
        expanded: this.expandedActivityIds,
        onToggle: this.toggleWatcher,
        onStop: this.watchers.stop,
        onRestart: this.watchers.restart,
        onDismiss: this.watchers.dismiss,
      } : undefined,
      runError: this.currentRunError(),
      onContinueAfterError: this.continueAfterError,
      onDismissRunError: this.dismissRunError,
      ...(send ? { factorySend: send } : {}),
      recovery: this.conversation.recovery,
      onRecoveryAction: this.handleRecoveryAction,
      ...this.composerProps(),
      dictation: this.dictationProps(),
      connectors: this.embeddedPane ? this.paneConnectors : this.connectors.connectors,
      connectorLogin: this.embeddedPane ? this.paneConnectorLogin : this.connectors.login,
      connectorRedirectDraft: this.embeddedPane ? this.paneConnectorRedirectDraft : this.connectorRedirectDraft,
      onToggleSessionConnector: (connectorId, enabled) => {
        const current = this.conversation.selected;
        if (!current) return;
        if (this.embeddedPane) this.onPaneToggleSessionConnector?.(current, connectorId, enabled);
        else void this.toggleSessionConnector(current, connectorId, enabled);
      },
      onResetSessionConnectors: () => {
        const current = this.conversation.selected;
        if (!current) return;
        if (this.embeddedPane) this.onPaneResetSessionConnectors?.(current);
        else void this.resetSessionConnectors(current);
      },
      onOpenConnectorsPage: () => {
        if (this.embeddedPane) this.onPaneOpenConnectorsPage?.();
        else this.openPageById("connectors");
      },
      onStartConnectorOAuth: (connectorId) => {
        if (this.embeddedPane) this.onPaneStartConnectorOAuth?.(connectorId);
        else void this.connectors.startOAuth(connectorId);
      },
      onConnectorRedirectDraft: (value) => {
        if (this.embeddedPane) this.onPaneConnectorRedirectDraft?.(value);
        else this.connectorRedirectDraft = value;
      },
      onSubmitConnectorRedirect: (loginId, url) => {
        if (this.embeddedPane) this.onPaneSubmitConnectorRedirect?.(loginId, url);
        else void this.submitConnectorRedirect(loginId, url);
      },
      onCancelConnectorOAuth: (loginId) => {
        if (this.embeddedPane) this.onPaneCancelConnectorOAuth?.(loginId);
        else void this.connectors.cancelOAuth(loginId);
      },
      onContinue: this.continueRun,
      onCopy: this.conversation.copy,
      onActivityExpanded: this.setActivityExpanded,
      onTranscriptScroll: this.transcriptScrolled,
      onTranscriptNavigate: this.navigateTranscript,
      onShowEarlier: this.showEarlierRows,
      onScrollToBottom: this.scrollToBottom,
      renaming: this.renamingFor === this.conversation.selected?.id,
      confirmingDelete: this.deletingFor === this.conversation.selected?.id,
      onCancelRename: this.cancelRename,
      onRename: this.rename,
      onCancelDelete: this.cancelDelete,
      onConfirmDelete: this.confirmDelete,
      onRetry: this.retrySelected,
      onReconnect: this.reconnectSelected,
      ...this.launcher.props(),
      launchModels,
      launchModel,
      // Git inspection reads this machine's disk; folder suggestions come from the worker.
      onDirectoryInput: this.requestDirectorySuggestions,
      branchPrefix: this.control.settings.branchPrefix,
      worktreeProgress: this.paneCreating,
      worktreeError: this.paneCreationError,
      onOpenBranchPrefixSettings: () => requestOpenSettings(this, { page: "worktrees", section: "branch-prefix" }),
    };
    this.reportPaneRunStatus(props);
    return props;
  }

  private toggleSessionConnector = async (session: SessionView, connectorId: string, enabled: boolean) => {
    const connector = this.connectors.connectors.find((item) => item.id === connectorId);
    if (!connector) return;
    const groupOverrides = this.listedGroups.find((group) => group.label === session.group)?.connectors;
    const overrides = nextSessionConnectorOverrides(connector, enabled, groupOverrides, session.connectors);
    try {
      const updated = await setSessionConnectors(session.id, overrides);
      if (this.conversation.selected?.id === updated.id) this.conversation.select(updated);
      await this.refreshSessions(true);
    } catch (error) {
      this.note = error instanceof Error ? error.message : "Could not update session connectors.";
      this.noteLevel = "error";
    }
  };

  private resetSessionConnectors = async (session: SessionView) => {
    try {
      const updated = await setSessionConnectors(session.id, {});
      if (this.conversation.selected?.id === updated.id) this.conversation.select(updated);
      await this.refreshSessions(true);
    } catch (error) {
      this.note = error instanceof Error ? error.message : "Could not reset session connectors.";
      this.noteLevel = "error";
    }
  };

  private submitConnectorRedirect = async (loginId: string, url: string) => {
    const result = await this.connectors.submitOAuthRedirect(loginId, url);
    if (result?.phase === "complete") this.connectorRedirectDraft = "";
  };

  private connectorsPageProps(): ConnectorsPageProps {
    return {
      connectors: this.connectors.connectors,
      login: this.connectors.login,
      loading: this.connectors.loading,
      busyIds: this.connectors.busyIds,
      error: this.connectors.error,
      notice: this.connectors.notice,
      query: this.connectorQuery,
      filter: this.connectorFilter,
      selectedId: this.selectedConnectorId,
      redirectDraft: this.connectorRedirectDraft,
      confirmDeleteId: this.connectorConfirmDeleteId,
      dialog: this.connectorDialog,
      onRefresh: () => void this.connectors.load(),
      onQuery: (query) => { this.connectorQuery = query; },
      onFilter: (filter) => { this.connectorFilter = filter; },
      onSelect: (id) => {
        this.selectedConnectorId = id;
        this.connectorConfirmDeleteId = "";
      },
      onOpenAdd: () => { this.connectorDialog = emptyConnectorDraft(); },
      onOpenEdit: (connector) => { this.connectorDialog = connectorDraftFromView(connector); },
      onCloseDialog: () => {
        const dialog = this.renderRoot.querySelector?.(".connector-dialog");
        if (dialog instanceof HTMLDialogElement) closeModal(dialog);
        this.connectorDialog = undefined;
      },
      onChangeDialog: (patch) => {
        if (this.connectorDialog) this.connectorDialog = { ...this.connectorDialog, ...patch, error: "" };
      },
      onSubmitDialog: (input: ConnectorInput, editingId?: string) => {
        if (!this.connectorDialog) return;
        this.connectorDialog = { ...this.connectorDialog, saving: true, error: "" };
        const op = editingId ? this.connectors.update(editingId, input) : this.connectors.create(input);
        void op.then((saved) => {
          if (saved) {
            const dialog = this.renderRoot.querySelector?.(".connector-dialog");
            if (dialog instanceof HTMLDialogElement) closeModal(dialog);
            this.connectorDialog = undefined;
          } else if (this.connectorDialog) {
            this.connectorDialog = { ...this.connectorDialog, saving: false, error: this.connectors.error || "Could not save connector." };
          }
        });
      },
      onToggleDefault: (connector, enabled) => void this.connectors.update(connector.id, { defaultEnabled: enabled }),
      onChangeExposure: (connector, exposure) => void this.connectors.update(connector.id, { exposure }),
      onChangeToolExposure: (connector, toolName, mode: ConnectorToolExposure | "default") => {
        const next = { ...connector.toolExposure };
        if (mode === "default") delete next[toolName];
        else next[toolName] = mode;
        void this.connectors.update(connector.id, { toolExposure: next });
      },
      onProbe: (id) => void this.connectors.probe(id),
      onStartOAuth: (id) => void this.connectors.startOAuth(id),
      onRedirectDraft: (value) => { this.connectorRedirectDraft = value; },
      onSubmitRedirect: (loginId, url) => void this.submitConnectorRedirect(loginId, url),
      onCancelOAuth: (loginId) => void this.connectors.cancelOAuth(loginId),
      onSignOutOAuth: (id) => void this.connectors.signOutOAuth(id),
      onRequestDelete: (id) => { this.connectorConfirmDeleteId = id; },
      onCancelDelete: () => { this.connectorConfirmDeleteId = ""; },
      onConfirmDelete: (id) => {
        this.connectorConfirmDeleteId = "";
        if (this.selectedConnectorId === id) this.selectedConnectorId = "";
        void this.connectors.remove(id);
      },
    };
  }

  private automationProps(): AutomationProps {
    return {
      ...this.automation.props(),
      sessions: this.sessions.groups.flatMap((group) => group.sessions),
    };
  }

  override render() {
    const noticesInert = this.mobileNavLayout && Boolean(this.renderRoot.querySelector('.sidebar[data-open="true"], .settings-sidebar[data-open="true"]'));
    return html`<div class="hui-application">
      ${this.embeddedPane ? null : renderUpdateNotice({
        release: this.updates.release(),
        inert: noticesInert,
        onReview: this.reviewUpdate,
        onDismiss: () => {
          this.updates.dismiss();
          this.composerEditor?.focus();
        },
      })}
      ${this.embeddedPane ? null : renderAppLinkNotice({
        href: this.appLink,
        dismissed: this.appLinkDismissed,
        inert: noticesInert,
        onDismiss: () => { this.appLinkDismissed = true; this.composerEditor?.focus(); },
      })}
      <div class="hui-workspace">${this.renderWorkspace()}</div>
      ${this.paneToast ? nothing : this.ownToast?.render() ?? nothing}
    </div>`;
  }

  private renderSessionPane = (pane: SessionPane, state: PanePresentation) => {
    const controls = this.work.paneControls(pane, state);
    return renderSessionPane({
      pane,
      state,
      session: this.sessions.groups.flatMap((group) => group.sessions).find(({ id }) => id === pane.sessionId),
      listed: this.listedSession(pane.sessionId),
      groups: this.sessions.revision ? this.sessions.groups : undefined,
      mobileNav: this.mobileNavLayout,
      panelPicker: pane.id === this.work.layout?.activePaneId ? this.narrowPicker : undefined,
      // At most one split pane draws the sleep notice, and the shell hands it so panes never read the power state.
      powerNotice: pane.id === this.work.layout?.activePaneId ? this.powerNoticeState() : undefined,
      bots: this.mentionable(),
      connectors: this.connectors.connectors,
      connectorLogin: this.connectors.login,
      connectorRedirectDraft: this.connectorRedirectDraft,
      onToggleSessionConnector: (session, connectorId, enabled) => void this.toggleSessionConnector(session, connectorId, enabled),
      onResetSessionConnectors: (session) => void this.resetSessionConnectors(session),
      onOpenConnectorsPage: () => this.openPageById("connectors"),
      onStartConnectorOAuth: (connectorId) => void this.connectors.startOAuth(connectorId),
      onConnectorRedirectDraft: (value) => { this.connectorRedirectDraft = value; },
      onSubmitConnectorRedirect: (loginId, url) => void this.submitConnectorRedirect(loginId, url),
      onCancelConnectorOAuth: (loginId) => void this.connectors.cancelOAuth(loginId),
      onConnectorRefresh: () => void this.connectors.load(true),
      toast: this.toast,
      onClose: controls.close,
      onBrowser: () => this.work.openBrowser(pane),
      onNavigate: (id) => this.work.changePaneSession(pane.id, id),
      onRegistryChange: () => this.refreshSessions(true).then(() => this.updateComplete).then(() => {}),
      onUpdate: (text, attachments) => this.handleUpdateCommand(text, attachments),
      onDraftChange: (sessionId, hasDraft) => this.composer.markSessionDraft(sessionId, hasDraft),
      onOpenBot: this.openBot,
    });
  };

  private paneLabel = (pane: SessionPane) => this.listedSession(pane.sessionId)?.title ?? "Session";

  /** Each chat pane's conversation model, as its pane reported it (`hui-pane-model`): the shell's Work pane names
   * the focused conversation's, and the object per session keeps its identity so passing it down does not redraw
   * the Work pane on every app render. */
  private readonly paneModels = new Map<string, PaneModel>();

  /** The focused conversation's model, named by the Work pane's views. Chat panes run their own conversation
   * controllers, so they report theirs; nothing is read off the DOM here. */
  private workViewModel(): PaneModel | undefined {
    const sessionId = this.workSessionId();
    return sessionId ? this.paneModels.get(sessionId) : undefined;
  }

  /** Forgets the models of conversations that left the layout, so a closed pane's entry cannot linger. */
  private prunePaneModels() {
    const layout = this.work.layout;
    const live = new Set<string>([
      ...(layout ? sessionPanes(layout).map((pane) => pane.sessionId) : []),
      ...this.work.retained,
    ]);
    const focused = this.workSessionId();
    if (focused) live.add(focused);
    for (const sessionId of [...this.paneModels.keys()]) if (!live.has(sessionId)) this.paneModels.delete(sessionId);
  }

  private listedSession(id: string): SessionView | undefined {
    return this.sessions.listed(id);
  }

  private renderSessionMultiplex() {
    if (!this.conversation.selected || !this.work.layout) return renderHome(this.homeProps());
    const panes = sessionPanes(this.work.layout);
    const workSessionId = activeSessionPane(this.work.layout).sessionId;
    this.syncActivity();
    const work = sessionWorkPane(this.work.panes, workSessionId);
    this.work.retained = retainWorkSessions(this.work.retained, workSessionId, this.work.panes);
    const workShown = this.work.narrow && this.work.narrowShown;
    // Maximized on desktop: the Work pane fills the row and the panel selector (the narrow chooser) leads back to
    // the chat; the chat columns stay mounted, hidden and inert, underneath.
    const maximized = workPaneMaximized(work, this.work.narrow);
    // A phone gives the conversation its header row back: the chooser lives in that header while the chat is the
    // destination shown, and keeps a row of its own once the chat gives way to the Work pane.
    const selectorProps: PanelSelectorProps = {
      panes,
      activePaneId: this.work.layout.activePaneId,
      sessionTitle: (sessionId) => this.sessions.groups.flatMap((group) => group.sessions).find(({ id }) => id === sessionId)?.title,
      workViews: work.views.flatMap((ref) => {
        const kind = workViewKind(ref.kind);
        return kind ? [{ key: workViewKey(ref), title: kind.title(ref), icon: kind.icon }] : [];
      }),
      launchers: launchableWorkViewKinds(work).map((kind) => ({ kind: kind.kind, label: kind.label, icon: kind.icon, unavailable: kind.unavailable?.(workSessionId) })),
      activeWorkKey: workShown || maximized ? work.active ?? "" : undefined,
      workShown: workShown || maximized,
      onSelectPane: (id) => {
        this.work.hideNarrow();
        // Choosing a chat while maximized restores it beside the pane.
        if (maximized) this.work.commit(setWorkPaneMaximized(this.work.panes, workSessionId, false));
        this.work.focusPane(id);
        if (maximized) this.focusActiveComposer();
      },
      onSelectWork: (key) => { this.work.commit(activateWorkView(this.work.panes, workSessionId, key, false)); this.work.showNarrow(); },
      onShowWork: () => this.work.showNarrow(),
      onLaunch: (kind) => void this.work.launch(kind),
    };
    const picker = panes.length ? renderPanelPicker(selectorProps) : undefined;
    this.narrowPicker = this.mobileNavLayout && !workShown && !maximized ? picker : undefined;
    return html`<div class="hui-workspace-panels ${workShown ? "hui-workspace-panels--work" : ""} ${maximized ? "hui-workspace-panels--maximized" : ""}">
    ${this.narrowPicker ? nothing : html`<div class="hui-panel-selector">${picker}</div>`}
    <div class="hui-workspace-row">
    <hui-session-multiplexer
      ?inert=${maximized}
      .layout=${this.work.layout}
      .sessionIds=${new Set(this.sessions.groups.flatMap((group) => group.sessions.map(({ id }) => id)))}
      .draggingSessionId=${this.draggingSessionId}
      .renderPane=${this.renderSessionPane}
      .onFocusPane=${this.work.focusPane}
      .onDropSession=${this.dropSession}
      .onMovePane=${this.work.movePane}
      .onClosePane=${this.work.closePane}
      .paneLabel=${this.paneLabel}
      .columnMinimum=${!this.work.narrow && work.open ? WORK_PANE_CHAT_MIN_WIDTH : PANE_COLUMN_MIN_WIDTH}
      .onResize=${(columnId: string | undefined, index: number, ratio: number) => {
        if (this.work.layout) this.work.layout = resizeSessionLayout(this.work.layout, columnId, index, ratio);
      }}
      .onResizeEnd=${() => {
        this.work.persistLayout();
        window.history.replaceState({ ...window.history.state, huiSessionLayout: this.work.layout }, "");
      }}
    ></hui-session-multiplexer>
    <hui-work-pane
      .store=${this.work.panes}
      .sessionId=${workSessionId}
      .canAccessFiles=${(id: string) => this.canAccessFiles(id)}
      .retained=${this.work.retained}
      .narrow=${this.work.narrow}
      .chatColumns=${this.work.layout.columns.length}
      .narrowShown=${this.work.narrowShown}
      .launchedKey=${this.work.launchedKey}
      .launching=${this.work.launching}
      .error=${this.work.error}
      .model=${this.workViewModel()}
      .onLaunch=${(kind: string) => void this.work.launch(kind)}
      .onReopen=${(ref: WorkViewRef) => this.work.showView(workSessionId, ref)}
      .onActivate=${(key: string) => this.work.activate(workSessionId, key)}
      .onClose=${(sessionId: string, key: string) => this.work.close(sessionId, key, workSessionId)}
      .onReorder=${(key: string, index: number) => this.work.commit(reorderWorkView(this.work.panes, workSessionId, key, index))}
      .onToggle=${(open: boolean) => this.work.commit(setWorkPaneOpen(this.work.panes, workSessionId, open))}
      .onMaximize=${(next: boolean) => this.work.toggleMaximized(next)}
      .onResize=${(width: number, available: number, done: boolean) => this.work.resize(workSessionId, width, available, done)}
      .onBack=${this.work.leave}
      .onEscape=${this.work.leave}
      .onDismissError=${this.work.dismissError}
    ></hui-work-pane>
    </div></div>`;
  }

  /** The Software Factory page's props: what the Control Room, the Lane Detail and the sidebar draw, and every action
   * they report back to the controller. */
  private factoryProps(): FactoryProps {
    const factory = this.factory;
    if (this.control.settings.labs.factory === true) this.suggestions.ensureJiraKnown();
    return {
      enabled: this.control.settings.labs.factory === true,
      revision: factory.revision,
      lanes: factory.lanes,
      decisions: factory.decisions,
      followups: factory.followups,
      followupIndex: factory.followupIndex,
      followupDismissedId: factory.followupDismissedId,
      followupCopiedId: factory.followupCopiedId,
      jiraConfigured: this.suggestions.jiraConfigured === true,
      drafts: factory.drafts,
      stateLoaded: factory.stateLoaded,
      stateError: factory.stateError,
      groupFilter: factory.groupFilter,
      archiveQuery: factory.archiveQuery,
      selectedLaneId: factory.selectedLaneId,
      focusedDecisionId: factory.focusedDecisionId,
      focusedDraftId: factory.focusedDraftId,
      lane: factory.lane,
      laneDecisions: factory.laneDecisions,
      laneArtifacts: factory.laneArtifacts,
      laneWorkers: factory.laneWorkers,
      laneLoading: factory.laneLoading,
      laneError: factory.laneError,
      chiefOpen: !factory.sidebarCollapsed,
      chiefFullscreen: factory.chiefFullscreen,
      chief: factory.chief,
      chiefLoading: factory.chiefLoading,
      chiefError: factory.chiefError,
      chiefChat: this.renderFactoryChiefChat(),
      newLaneOpen: factory.newLaneOpen,
      newLaneLaunching: factory.newLaneLaunching,
      newLaneError: factory.newLaneError,
      newLanePrefill: factory.newLanePrefill,
      dictation: this.dictationProps(),
      dictatedChunk: this.factoryDictatedChunk,
      groupInfos: this.factoryGroupInfos(),
      workerOptions: this.factoryWorkerOptions(),
      directorySuggestions: this.launcher.directorySuggestions,
      busyLaneIds: factory.busyLaneIds,
      busyDecisionIds: factory.busyDecisionIds,
      busyFollowupIds: factory.busyFollowupIds,
      busyDraftIds: factory.busyDraftIds,
      actionError: factory.actionError,
      actionNotice: factory.actionNotice,
      closeDialog: factory.closeDialog,
      closePending: factory.closePending,
      onSelectGroup: factory.setGroupFilter,
      onArchiveQuery: factory.setArchiveQuery,
      onRefresh: factory.refresh,
      onOpenLane: this.openFactoryLane,
      onAnswerDecision: (id, answer, options) => void factory.answerDecision(id, answer, options),
      onSteerLane: (id, text) => factory.steerLane(id, text),
      onTakeOver: (id, sessionId) => void this.takeOverFactoryConversation(id, sessionId),
      onPauseLane: (id) => void factory.pauseLane(id),
      onResumeLane: (id) => void factory.resumeLane(id),
      onFollowupIndex: factory.setFollowupIndex,
      onStartFactoryFromFollowup: this.openFactoryNewLaneFromFollowup,
      onCreateJiraFromFollowup: (item) => {
        const lane = item.laneId ? factory.lanes.find((each) => each.id === item.laneId) : undefined;
        const targetSession = (lane?.leaderSessionId ? this.listedSession(lane.leaderSessionId) : undefined)
          ?? (factory.chief ? this.listedSession(factory.chief.sessionId) : undefined)
          ?? this.conversation.selected
          ?? this.sessions.groups.flatMap((group) => group.sessions)[0];
        if (!targetSession) return;
        this.jiraDialogs.openCreate(targetSession, {
          id: item.id,
          title: item.title,
          problem: item.problem,
          fix: item.fix ?? "",
          cwd: item.cwd || targetSession.cwd,
          createdAt: new Date().toISOString(),
        });
      },
      onCopyFollowup: (item) => {
        const text = [item.title, "", item.problem, ...(item.fix ? ["", `Proposed fix: ${item.fix}`] : [])].join("\n");
        void navigator.clipboard?.writeText(text).catch(() => {});
        factory.markFollowupCopied(item.id);
      },
      onDismissFollowup: (id) => void factory.dismissFollowup(id),
      onReviewDraft: (id) => void factory.reviewDraft(id),
      onDismissDraft: (id) => void factory.dismissDraft(id),
      onToggleChief: () => {
        factory.toggleSidebar();
        if (!factory.sidebarCollapsed) void this.ensureFactoryChiefChat();
      },
      onToggleChiefFullscreen: factory.toggleChiefFullscreen,
      onOpenChief: () => void this.ensureFactoryChiefChat(),
      onOpenSession: (id) => this.navigate({ kind: "session", id }),
      onOpenNewLane: () => {
        this.launcher.loadWorkers();
        factory.openNewLane(factory.groupFilter ? { group: factory.groupFilter } : undefined);
      },
      onCloseNewLane: factory.closeNewLane,
      onDirectoryInput: (value, worker) => this.launcher.loadDirectorySuggestions(value, worker),
      onCreateLane: (request) => void factory.createLane(request),
      onDismissActionError: factory.dismissActionError,
      onRequestCloseLane: factory.requestCloseLane,
      onConfirmCloseLane: (force: boolean) => void factory.confirmCloseLane(force),
      onDismissCloseDialog: factory.dismissCloseDialog,
    };
  }

  /** Opens one lane's detail at its own address, or the Control Room with none. */
  private openFactoryLane = (id: string | null): void => {
    const page = HUI_PAGES.find((candidate) => candidate.id === "factory");
    if (!page) return;
    const lane = id?.trim() ? id.trim() : undefined;
    this.factoryLane = lane;
    this.factoryDecision = undefined;
    this.factoryDraft = undefined;
    this.factory.setDecisionFocus(null);
    this.factory.setDraftFocus(null);
    this.factory.selectLane(lane ?? null);
    const path = lane ? `/factory?lane=${encodeURIComponent(lane)}` : "/factory";
    const current = `${window.location.pathname}${window.location.search}`;
    if (current !== path) {
      window.history.pushState({ ...window.history.state, huiSessionLayout: this.work.layout }, "", path);
    }
    this.applyNavigation({ kind: "page", page });
  };

  /** Takes one of a lane's conversations over: the gateway pauses the lane and answers the session to open, which the
   * app selects as an ordinary conversation. A refused takeover keeps the operator on the Factory page, where its
   * action banner says why. */
  private takeOverFactoryConversation = (laneId: string, sessionId?: string): void => {
    void this.factory.takeoverLane(laneId, sessionId).then((response) => {
      if (response) this.openSessionById(response.target.id);
    });
  };

  private dedicatedPageProps(): DedicatedPageProps {
    return {
      home: () => this.homeProps(),
      factory: () => this.factoryProps(),
      automation: () => this.automationProps(),
      sessions: () => ({
        groups: this.listedGroups,
        loading: this.sessions.loading,
        error: this.sessions.error,
        query: this.search,
        onQuery: this.updateSearch,
        onOpen: this.selectSession,
        onRestore: (session) => this.setSessionMetadata(session, { archived: false }, "Session restored."),
        onCopyPath: this.copyPath,
        onNew: () => this.openPageById("new-session"),
        onRefresh: () => void this.refreshSessions(),
        ...this.sessions.sessionsPageProps(),
      }),
      dashboard: () => ({
        groups: this.listedGroups,
        allGroups: this.sessions.groups,
        sessionsLoading: this.sessions.loading,
        sessionsError: this.sessions.error,
        board: this.dashboard.board,
        boardError: this.dashboard.boardError,
        tab: this.dashboard.tab,
        treeShowFinished: this.dashboard.treeShowFinished,
        focusedAskId: this.dashboard.focusedAskId,
        metrics: this.dashboard.metrics,
        metricsError: this.dashboard.error,
        workers: this.dashboard.workers,
        workersError: this.dashboard.workersError,
        chart: {
          gateway: GATEWAY_MACHINE,
          metric: this.dashboard.chartMetric,
          window: this.dashboard.chartWindow,
          hidden: this.dashboard.hiddenMachines,
          samples: this.dashboard.samples,
          hover: this.dashboard.chartHover,
          onHover: this.dashboard.setChartHover,
          onMetric: this.dashboard.setChartMetric,
          onWindow: this.dashboard.setChartWindow,
          onToggleMachine: this.dashboard.toggleMachine,
        },
        expandedLists: this.dashboard.expandedLists,
        expandedRows: this.dashboard.expandedRows,
        expandedAskIds: this.dashboard.expandedAskIds,
        askDraftsByAsk: this.dashboard.askDraftsByAsk,
        askStepByAsk: this.dashboard.askStepByAsk,
        askErrorByAsk: this.dashboard.askErrorByAsk,
        filters: this.dashboard.filters,
        busy: this.dashboard.busy,
        busyAskIds: this.dashboard.busyAskIds,
        resolvingAskIds: this.dashboard.resolvingAskIds,
        actionError: this.dashboard.actionError,
        now: Date.now(),
        onTab: this.dashboard.setTab,
        onRetry: this.dashboard.refresh,
        onToggleList: this.dashboard.toggleList,
        onTreeShowFinished: this.dashboard.toggleTreeShowFinished,
        onToggleRow: this.dashboard.toggleRow,
        onToggleAskContext: this.dashboard.toggleAskContext,
        onSelectAskOption: this.dashboard.selectAskOption,
        onAskText: this.dashboard.setAskText,
        onAskStep: this.dashboard.setAskStep,
        onAnswerAsk: this.dashboard.answerDurableAsk,
        onDismissAsk: this.dashboard.dismissDurableAsk,
        onFilters: this.dashboard.setFilters,
        onClearFilters: this.dashboard.clearFilters,
        onDismissActionError: this.dashboard.dismissActionError,
        onAnswer: this.dashboard.answer,
        onResume: this.dashboard.resume,
        onOpenSession: this.openSessionById,
        onArchiveSession: (session) => this.setSessionMetadata(session, { archived: true }, "Session archived."),
        onOpenArchived: () => {
          this.sessions.sessionsPageProps().onState("archived");
          this.openPageById("sessions");
        },
      }),
      connectors: () => this.connectorsPageProps(),
      onOpenSession: (id) => this.navigate({ kind: "session", id }),
      onOpenStartedSession: this.openStartedSession,
    };
  }

  private switchGateway = (url: string): void => {
    void this.gateways.switchTo(url).catch((error: unknown) => {
      this.sessions.notify(error instanceof Error ? error.message : "Could not switch gateways.", true);
    });
  };

  /** The name this page's gateway reports: its Settings health poll once it ran, else the name read at boot. */
  private get gatewayName(): string {
    return this.control.health?.name || this.gateways.currentName;
  }

  private renderWorkspace() {
    if (this.embeddedPane) {
      return html`<div class="hui-embedded-session">${this.conversation.selected ? renderHome(this.homeProps()) : html`<p role="status">Opening session…</p>`}${this.renderJiraCreateDialog()}${this.renderForkDialog()}${this.renderFactorySendDialog()}${this.renderFactoryNewLaneOverlay()}</div>`;
    }

    const settingsProps: SettingsProps | undefined = this.settingsOpen
      ? {
          page: this.settingsPage,
          factorySettings: this.factorySettingsProps(),
          sessionsPage: {
            groups: this.listedGroups,
            loading: this.sessions.loading,
            error: this.sessions.error,
            query: this.search,
            onQuery: this.updateSearch,
            onOpen: this.selectSession,
            onRestore: (session) => this.setSessionMetadata(session, { archived: false }, "Session restored."),
            onCopyPath: this.copyPath,
            onNew: () => this.openPageById("new-session"),
            onRefresh: () => void this.refreshSessions(),
            ...this.sessions.sessionsPageProps(),
          },
          worktrees: {
            ...this.sessions.worktreesProps(),
            onOpenSession: (id) => this.navigate({ kind: "session", id }),
            onCopyPath: this.copyPath,
          },
          ...this.control.props(),
          gateways: this.gateways.views(this.gatewayName),
          onAddGateway: () => this.gateways.openAddGateway(),
          onEditGateway: (gateway) => this.gateways.openEditGateway(gateway, gateway.state === "current" ? this.control.settings.name : undefined),
          onSwitchGateway: this.switchGateway,
          onRemoveGateway: (url: string) => this.gateways.remove(url),
          onRetryGateway: (url: string) => void this.gateways.retry(url),
          onRefreshObservability: () => this.loadOperationalData(true),
          onSelectPage: this.selectSettingsPage,
          canOpenExtensionPanel: Boolean(this.work.layout),
          onChangeModels: (models) => {
            this.launcher.selectModel(models.primary);
            this.launcher.selectDefaultThinking(models.thinking);
            void this.control.save({ models });
          },
          onChangeSessions: (sessions) => {
            this.launcher.selectDefaultAutonomousMode(sessions.autonomousDefault);
            void this.control.save({ sessions });
          },
          onStartChat: () => this.openNewSession(),
          onClose: this.closeSettings,
          ...this.automationProps(),
        }
      : undefined;

    // A bot's chat is the Bots tab's and the Factory's conversations are the Factory page's: neither is selected here,
    // and the one taken-over Factory conversation that is in front keeps its sidebar row.
    const selectedSessionId = this.view === "bot" || this.view === "bots" ? "" : this.conversation.selected?.id ?? "";
    const props = {
      view: this.view,
      activePage: this.activePage,
      pages: HUI_PAGES,
      extensionPages: this.extensionPages,
      activeExtensionPageId: this.activeExtensionPageId,
      onOpenExtensionPage: (id: string) => this.navigate({ kind: "extension-page", id }),
      settingsOpen: this.settingsOpen,
      settingsSidebar: settingsProps ? renderSettingsSidebar(settingsProps) : undefined,
      settingsHref: navigationPath({ kind: "settings", page: this.settingsPage }),
      selectedSessionId,
      splitSessionId: "",
      openSessionIds: new Set(this.work.layout && sessionPanes(this.work.layout).length > 1 ? sessionPanes(this.work.layout).map(({ sessionId }) => sessionId) : []),
      groups: this.sidebarGroups(selectedSessionId),
      agentsNeedsCount: this.attention.counts.agents,
      botsNeedsCount: this.attention.counts.bots,
      factoryNeedsCount: this.attention.counts.factory,
      labsFactory: this.control.settings.labs.factory === true,
      bots: this.shellBotsProps(),
      draftSessionIds: this.composer.draftSessionIds,
      collapsed: this.sessions.collapsed,
      loading: this.sessions.loading,
      error: this.sessions.error,
      importNote: this.importNote,
      importFailed: this.importFailed,
      search: this.search,
      menuFor: this.menuFor,
      groupMenuFor: this.sessions.groupMenuFor,
      sessionOptions: this.sessionOptions,
      draggingSessionId: this.draggingSessionId,
      sessionDropTarget: this.sessionDropTarget,
      sessionMovePendingId: this.sessionMovePendingId,
      draggingGroup: this.draggingGroup,
      groupDropTarget: this.groupDropTarget,
      groupReorderPending: this.groupReorderPending,
      onGroupDragStart: (group: string) => {
        this.sessions.closeGroupMenu();
        this.draggingGroup = group;
        this.groupDropTarget = undefined;
      },
      onGroupDragEnd: () => {
        this.draggingGroup = "";
        this.groupDropTarget = undefined;
      },
      onGroupDragOver: (target: GroupDropTarget) => { this.groupDropTarget = target; },
      onGroupDragLeave: (group: string) => {
        if (this.groupDropTarget?.group === group) this.groupDropTarget = undefined;
      },
      onReorderGroup: this.reorderGroup,
      onSessionOptions: this.updateSessionOptions,
      onNewGroup: () => this.openGroupAction("new"),
      onOpenAgents: this.openAgents,
      onOpenBots: this.openBots,
      onSelectView: this.selectView,
      onOpenPage: this.openPage,
      onSelectSession: this.selectSession,
      onOpenBot: this.openBot,
      onSplitSession: this.openSplitSession,
      onToggleGroup: this.sessions.toggleGroup,
      toggledSessionTrees: this.sessions.toggledSessionTrees,
      onToggleSessionTree: this.sessions.toggleSessionTree,
      onToggleMenu: this.toggleMenu,
      onCloseMenu: () => {
        this.menuFor = "";
      },
      onToggleGroupMenu: (group: string) => {
        this.menuFor = "";
        this.sessions.toggleGroupMenu(group);
      },
      onCloseGroupMenu: () => this.sessions.closeGroupMenu(),
      onGroupAction: this.openGroupAction,
      onNewSession: this.openNewSession,
      onRenameSession: this.renameFromMenu,
      onTogglePin: this.togglePin,
      onUpdateSession: this.setSessionMetadata,
      onCopySession: this.copySession,
      onOpenSession: this.openSessionElsewhere,
      onCreateJiraIssue: this.openJiraCreate,
      onLinkJiraIssue: this.openJiraLink,
      onSessionDragStart: (session: SessionView) => {
        this.draggingSessionId = session.id;
        this.sessionDropTarget = "";
      },
      onSessionDragEnd: () => {
        this.draggingSessionId = "";
        this.sessionDropTarget = "";
      },
      onSessionDragOver: (group: string) => { this.sessionDropTarget = group; },
      onSessionDragLeave: (group: string) => {
        if (this.sessionDropTarget === group) this.sessionDropTarget = "";
      },
      onMoveSession: this.moveSession,
      onDeleteSession: this.deleteFromMenu,
      onOpenSettings: () => {
        this.openSettings();
      },
      gateways: this.gateways.views(this.gatewayName),
      onSwitchGateway: this.switchGateway,
      onAddGateway: () => this.gateways.openAddGateway(),
      gatewayOffline: this.sessions.unreachable,
      onRetryGateway: () => { void this.refreshSessions(); },
      onSearch: this.updateSearch,
    };

    const showSidebar =
      this.settingsOpen ||
      this.view === "home" ||
      this.view === "bot" ||
      this.view === "bots" ||
      (this.view === "surface" && this.activePage?.id === "new-session");

    // New Session draws the launch form, not a chat pane, so it keeps the
    // shell's topbar on a phone: merging the chrome would leave the page with
    // no Open navigation control and no way back to the drawer.
    const chatLikeRoute = !this.settingsOpen && (
      (this.view === "home" && Boolean(this.conversation.selected)) ||
      this.view === "bot" ||
      this.view === "bots");

    const mainBody = settingsProps
      ? renderSettingsMainContent(settingsProps)
      : this.view === "home"
        ? this.renderSessionMultiplex()
        : this.view === "bot" || this.view === "bots"
          ? this.renderBotWorkspace()
        : this.view === "surface" && this.activeExtensionPageId
          ? html`<hui-extension-page .extensionId=${this.activeExtensionPageId}></hui-extension-page>`
          : this.view === "surface" && this.activePage
            ? dedicatedPageRenderer(this.activePage.id)?.(this.dedicatedPageProps()) ?? (
                isPiSurface(this.activePage)
                  ? renderPiSurface({
                      page: this.activePage,
                      pi: this.control.pi,
                      health: this.control.health,
                      workspaces: this.control.workspaceInspection,
                      loading: this.control.controlLoading,
                      error: this.control.controlSurfaceError(this.activePage),
                      onRefresh: () => this.control.loadControlSurfaceData(true),
                      onOpenSettings: this.openSurfaceSettings,
                      onSessions: () => this.openPageById("sessions"),
                      operation: this.control.piOperation,
                      removeCandidate: this.control.piRemoveCandidate,
                      onInstallPackage: this.control.installPiPackage,
                      onRequestRemovePackage: this.control.requestPiPackageRemoval,
                      onCancelRemovePackage: this.control.cancelPiPackageRemoval,
                      onConfirmRemovePackage: this.control.removePiPackage,
                      onInstallSkill: this.control.installPiSkill,
                      disabledSkills: this.control.settings.disabledSkills,
                      onSetSkillEnabled: this.control.setPiSkillEnabled,
                      disabledPlugins: this.control.settings.disabledPlugins,
                      onSetPluginEnabled: this.control.setPiPluginEnabled,
                      onReadSkill: (skill) => this.control.readPiResource("skill", skill),
                      onReadPlugin: (resource) => this.control.readPiResource("plugin", resource),
                    })
                  : isObservabilitySurface(this.activePage)
                    ? renderObservabilitySurface({
                        page: this.activePage,
                        snapshot: this.control.observability,
                        health: this.control.health,
                        loading: this.control.observabilityLoading,
                        error: this.control.observabilityError,
                        dense: this.control.settings.labs.denseObservability,
                        detailedDebug: this.control.settings.labs.detailedDebug,
                        onRefresh: () => this.loadOperationalData(true),
                        onExport: this.control.exportDiagnostics,
                      })
                    : isOwnedSurface(this.activePage)
                      ? renderOwnedSurface({
                          page: this.activePage,
                          settings: this.control.settings,
                          health: this.control.health,
                          onSettings: this.control.patchOwnedSettings,
                        })
                  : html``)
            : html``;

    return html`<div
      class="shell app-shell ${this.settingsOpen ? "shell--settings" : ""} ${this.mobileNavLayout ? "shell--mobile-nav" : ""} ${chatLikeRoute ? "shell--chat" : ""} ${chatLikeRoute && this.mobileNavLayout ? "shell--merged-chat-chrome" : ""} ${showSidebar ? "" : "shell--no-nav"} ${this.floatingCallBar() ? "shell--call-bar" : ""}"
      @keydown=${closeDrawerOnEscape}
      @pointerdown=${startDrawerSwipe}
      @touchstart=${trackDrawerEdgeTouch}
      @touchmove=${holdDrawerEdgeDrag}
      @touchend=${endDrawerEdgeTouch}
      @touchcancel=${endDrawerEdgeTouch}
    >
      ${renderSidebar(props)}
      ${this.renderGroupActionDialog()}
      ${this.renderJiraCreateDialog()}
      ${this.renderJiraLinkDialog()}
      ${this.renderForkDialog()}
      ${this.renderFactorySendDialog()}
      ${this.renderFactoryNewLaneOverlay()}
      ${this.renderBotDialogs()}
      ${this.renderFloatingCallBar()}
      ${this.renderSessionCallView()}
      ${this.commandPalette()}
      ${renderUpdateDialog(this.updates.dialogProps())}
      ${this.renderGatewayDialog()}
      ${renderPiResourceReader(this.control.piResourceReader, this.control.closePiResourceReader, this.control.copyPiResource)}
      ${renderMain(props, mainBody)}
      ${this.renderAttentionPopover()}
    </div>`;

  }
}

/** Upgrades the page's `<hui-app>`, which renders at once. */
export function defineHuiApp(): void {
  if (!customElements.get("hui-app")) customElements.define("hui-app", HuiApp);
}
