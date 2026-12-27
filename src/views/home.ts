/**
 * The chat view and the New Session form, as render functions of `HomeProps`: launch form, transcript (with who sent
 * each message HUI delivered from a bot, a session, a routine or a trigger, and what the agent handed a bot), each
 * stretch's one activity trail (`views/chat/reasoning-summary.ts` over `lib/reasoning-summary.ts`),
 * composer and its pickers, queue, the pending question and then the suggested tasks at the transcript's end (the
 * question is the last interactive row,
 * the rows follow it), session header and bot identity. All state arrives in props and changes
 * leave through callbacks; the app element owns that state, and the chat projection decides the transcript's rows.
 */
import { formatCount, metricSummary, relativeTime, replyDraft } from "../lib/message-metadata.ts";
import { compactTokens, contextBreakdown, type ContextBreakdownRow } from "../lib/context-breakdown.ts";
import { CONTEXT_WINDOW_FULL, CONTEXT_WINDOW_WARN, contextWindowCells, contextWindowLevel, contextWindowPartShare, contextWindowRemaining } from "../lib/context-window.ts";
import { metricCache, metricCount, metricPrefillRate, metricRate, metricSeconds, metricSecondsCompact } from "../lib/model-metrics.ts";
import { messageShare, nativeShell, type NativeShell } from "../lib/native-shell.ts";
import { renderDirectoryPicker } from "./directory-picker.ts";
import { renderPicker } from "./settings-picker.ts";
import { recoveryBannerCopy, recoveryWorkingLabel } from "../lib/recovery.ts";
import { html, nothing, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { ref } from "lit/directives/ref.js";
import { repeat } from "lit/directives/repeat.js";
import type { ConnectorLogin, ConnectorView } from "../api/connectors.ts";
import { connectorStateTone, connectorsNeedingSignIn, effectiveSessionConnectorEnabled } from "../lib/connectors.ts";
import { renderConnectorIconGlyph, resolveConnectorIcon } from "../lib/connector-icons.ts";
import { renderPaneMoveHandle } from "./pane-move-handle.ts";
import { renderPowerNotice, type PowerNoticeProps } from "./power-notice.ts";
import { matchesModelSearch, modelSearchText, formatModelDisplayName, groupModelsByProvider } from "../lib/model-selection.ts";
import { sessionGroupLabel, unreachableHost } from "../lib/session/sessions.ts";
import type {
  Attachment,
  RuntimeModel,
  RuntimeUsage,
  RuntimeQuestion,
  QuestionResponse,
  PromptMode,
  QueueSnapshot,
  RewindTarget,
  RuntimeCompaction,
  RuntimeRecovery,
  SessionRecoveryRequest,
  TranscriptAttachment,
  SessionConnection,
  SessionGroup,
  SessionView,
  SubagentTaskView,
  TranscriptItem,
  GitCheckoutInfo,
  WorktreeProgress,
} from "../api/sessions.ts";
import type { WorkerView } from "../api/workers.ts";
import type { ModelMetric } from "../api/schema/model-metrics.ts";
import type { AutonomousMode } from "../api/schema/sessions.ts";
import { attachmentPreview } from "../lib/attachments.ts";
import { renderAttachmentFileIcon, resolveAttachmentFileIcon } from "../lib/attachment-file-icon.ts";
import { subagentElapsed, subagentVisualState } from "../lib/subagent-activity.ts";
import { composerPlaceholder, promptHasContent, queueRows } from "../lib/composer/state.ts";
import { observeAttachmentRail } from "../lib/composer/attachment-rail.ts";
import { composerFocusAfterSend, type ComposerFocusOwner } from "../lib/chat/composer-focus.ts";
import { APPLE_PLATFORM } from "../lib/shortcut-binding.ts";
import { compactionBlocks, noteAnnouncement, type NoteLevel } from "../lib/session/ui-state.ts";
import { sessionStatusLabel } from "../lib/session/labels.ts";
import { mountEditorAtEnd } from "../lib/composer/textarea.ts";
import { composerEditorFor, mountComposerEditor, type ComposerControl, type ComposerEditor, type ComposerEditorOptions } from "../lib/composer/editor.ts";
import { markdownToSlack, slackToMarkdown } from "../lib/composer/slack-markdown.ts";
import { micIcon } from "../lib/dictation/icon.ts";
import { renderRewriteDraftButton, renderRewriteNotice, type PromptRewriteProps } from "../components/rewrite-draft-button.ts";
import { huiIcons, icons } from "../lib/icons.ts";
import { AUTONOMY_CHOICES, autonomyDescription, effortLevelLabel, effortState, renderEffortGauge, renderEffortPanelBody, type EffortPanelOptions } from "./effort-selector.ts";
import { dismissRunStatusPanel, renderRunStatus, type GoalPanelState } from "./chat/run-status.ts";
import { forkPoint } from "../lib/fork-point.ts";
import { renderAgentMarkdown, renderMarkdown } from "../lib/markdown/markdown.ts";
import "../components/file-link.ts";
import "../components/working-label.ts";
import "../components/hui-count.ts";
import "../components/session-ref.ts";
import "../components/github-embeds.ts";
import "../components/datadog-embeds.ts";
import "../components/browser-preview.ts";
import "../components/widget-card.ts";
import "../components/artifact-inline.ts";
import "../components/artifact-link.ts";
import "../components/questionnaire-card.ts";
import { markdownBlocks } from "../lib/markdown/blocks.ts";
import { openMessageContextMenu } from "../lib/message-context-menu.ts";
import { mediaSizeLabel, presentedMediaFromDetails, type PresentedMediaItem } from "../lib/presented-media.ts";
import { widgetView, type WidgetView } from "../lib/widgets.ts";
import { inlineArtifactCall, type InlineArtifactCall } from "../lib/artifacts.ts";
import type { RunErrorNotice } from "../lib/run-error.ts";
import type { SendForm, SendNotice, SendPhase } from "../lib/factory/send-to-factory.ts";
import { renderProviderBrandIcon } from "../lib/provider-icons.ts";
import { parseSlackLink } from "../lib/markdown/slack-link.ts";
import { expandedSkillText, splitSkillBlock } from "../lib/skill-block.ts";
import { attributedMessage, questionnaireSummary, type QuestionnaireSummary, browserPreviewRow, projectChatTranscript, rowOfMessage, TRANSCRIPT_WINDOW_ROWS, transcriptWindowStart, workingIndicatorRedundant, workingStatus, type ChatActivity, type ChatMessage, type ChatProjectionRow, type MessageSender } from "../lib/chat-projection.ts";
import { reasoningSummary, type TrailItem } from "../lib/reasoning-summary.ts";
import { conversationMarkers } from "./chat/position-rail-model.ts";
import { positionRail } from "./chat/position-rail.ts";
import { stickyPrompt } from "./chat/sticky-prompt.ts";
import { currentCallLabel, type ToolItem as ToolCallItem } from "./chat/tool-call-group.ts";
import { renderReasoningSummary } from "./chat/reasoning-summary.ts";
import { renderTaskSuggestions, type TaskSuggestionCardProps } from "./chat/task-suggestion-card.ts";
import { renderWatcherEvent, type WatcherActivityProps } from "./chat/watcher-activity.ts";
import { toggleNavigationDrawer } from "./shell.ts";
import { renderBotAvatar } from "./bots.ts";
import { chatFaceState, hasRunningTool, type BotFaceState } from "../lib/bots/face.ts";
import { renderCallCard } from "./chat-call.ts";
import { botLook, previewLine, type BotView } from "../lib/bots/bots.ts";
import { botActivity } from "../lib/bots/roster.ts";
import { navigationPath } from "../lib/navigation.ts";
import { slashCommandQuery, type CommandQuery } from "../lib/composer/slash-commands.ts";
import { renderSlashMenu, SLASH_MENU_ID, type SlashMenuProps } from "./slash-menu.ts";
import { localPathQuery, type LocalPathQuery } from "../lib/local-paths.ts";
import { worktreeProgressLabel } from "../lib/worktree-progress.ts";
import {
  LOCAL_PATH_MENU_ID,
  renderLocalPathMenu,
  type LocalPathMenuProps,
} from "./local-path-menu.ts";
import { loadViewAssets } from "../lib/view-assets.ts";
import { listboxOptionId } from "../components/ui-sdk/listbox.ts";
import "../components/ui-sdk/menu.ts";
import "../components/ui-sdk/progress.ts";

loadViewAssets(() => import("../styles/openclaw-chat.css"), () => import("../styles/openclaw-launch.css"), () => import("../styles/live-voice.css"), () => import("../styles/voice-mode.css"));

if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", (event) => {
    document.querySelectorAll<HTMLDetailsElement>(".agent-chat__input details[open]").forEach((picker) => {
      if (event.target instanceof Node && !picker.contains(event.target)) picker.open = false;
    });
  });
}

const SEND_LONG_PRESS_MS = 450;
export const TRANSCRIPT_SCROLLER_SELECTOR = ".chat-thread";
export const QUESTION_FOCUS_SELECTOR = '.session-question-card :is([role="radio"], [role="checkbox"])[tabindex="0"], .session-question-card input:not([type="hidden"]), .session-question-card textarea';
const sendLongPressTimers = new WeakMap<HTMLElement, number>();
const consumedSendLongPresses = new WeakSet<HTMLElement>();
const composerDragDepth = new WeakMap<HTMLElement, number>();
/** The chat composer's send, recorded where it started and closed out by the render that enables the editor again. */
type ComposerSendFocus = { fromComposer: boolean; control: Element | null; sending: boolean };
const composerSendFocus = new WeakMap<ComposerEditor, ComposerSendFocus>();

const arrowUpIcon = icons.arrowUp;
const chevronDownIcon = icons.chevronDown;
const checkIcon = icons.check;
const stopIcon = icons.stop;
const copyIcon = icons.copy;
/** Lucide "audio-lines": the live conversation's waveform, which the composer draws as its primary round button. */
const liveVoiceIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 10v3"></path><path d="M6 6v11"></path><path d="M10 3v18"></path><path d="M14 8v7"></path><path d="M18 5v13"></path><path d="M22 10v3"></path></svg>`;
/** Lucide "share": the phone's own sheet, which a browser never draws (see `renderShare`). */
const shareIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"></path><polyline points="16 6 12 2 8 6"></polyline><line x1="12" x2="12" y1="2" y2="15"></line></svg>`;
const rewindIcon = icons.rotateCcw;
const continueIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 5 11 7-11 7Z"></path></svg>`;
const queueIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 5H3"></path><path d="M16 12H3"></path><path d="M9 19H3"></path><path d="m16 16-3 3 3 3"></path><path d="M21 5v12a2 2 0 0 1-2 2h-6"></path></svg>`;
const gripIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="9" cy="5" r="1"></circle><circle cx="15" cy="5" r="1"></circle><circle cx="9" cy="12" r="1"></circle><circle cx="15" cy="12" r="1"></circle><circle cx="9" cy="19" r="1"></circle><circle cx="15" cy="19" r="1"></circle></svg>`;
// Orbiting-dot activity mark shared by the working indicator and subagent rows.
const orbitIcon = html`<span class="hui-orbit" aria-hidden="true"><i></i><i></i><i></i></span>`;
const PASTED_TEXT_ATTACHMENT_THRESHOLD = 4_000;
function renderProviderIcon(provider: string, trigger = false) {
  return renderProviderBrandIcon(
    provider,
    trigger ? "chat-controls__trigger-provider-icon" : "chat-controls__provider-icon",
    !trigger,
  );
}

/** Render reads it for the composer's placeholder, so it answers false where there is no window (Node render tests). */
function hasCoarsePointer(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(pointer: coarse)").matches === true || navigator.maxTouchPoints > 0;
}

function updateCompletionQueries(props: HomeProps, host: HTMLElement, control: ComposerControl) {
  const { start, end } = control.selection();
  const text = control.text();
  props.onCommandQuery(slashCommandQuery(text, start, end));
  const cwd = host.closest("form")?.elements.namedItem("cwd");
  props.onLocalPathQuery(localPathQuery(text, start, end), cwd instanceof HTMLInputElement ? cwd.value : undefined);
}

/** Runs the completion queries off the live editor after anything that moved the caret. */
function syncComposerQueries(props: HomeProps, host: HTMLElement): void {
  const control = composerEditorFor(host)?.control;
  if (control) updateCompletionQueries(props, host, control);
}

/**
 * A pasted image becomes an attachment, and a pasted wall of text is attached rather than dropping 40 KB into the
 * draft. True when the composer took the clipboard, which is the editor's cue to leave the paste alone.
 */
function onComposerPaste(props: HomeProps, event: ClipboardEvent): boolean {
  if (props.sending || !event.clipboardData) return false;
  const images = Array.from(event.clipboardData.items)
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
  if (images.length > 0) {
    props.onAddAttachments(images);
    return true;
  }
  const text = event.clipboardData.getData("text/plain");
  if (text.length < PASTED_TEXT_ATTACHMENT_THRESHOLD) return false;
  props.onAddAttachments([new File([text], "pasted-text.txt", { type: "text/plain" })]);
  return true;
}

/** Which surface a composer is: the chat's own prompt, or the New Session draft that starts a session. */
type ComposerSurface = "chat" | "launch";

/**
 * What one render tells the editor. The editor owns the document and the wire; this owns what the draft means — the
 * menus' open state, the placeholder, the Enter mode of the running turn, and the form the send belongs to.
 */
function composerEditorOptions(props: HomeProps, host: HTMLElement, surface: ComposerSurface, locked: boolean): ComposerEditorOptions {
  const chat = surface === "chat";
  const options: ComposerEditorOptions = {
    name: chat ? "text" : "prompt",
    label: chat ? "Message" : "What should this session work on?",
    placeholder: chat
      ? composerPlaceholder({
        streaming: props.streaming,
        coarsePointer: hasCoarsePointer(),
        sendShortcut: props.chatPreferences.sendShortcut,
        applePlatform: APPLE_PLATFORM,
      })
      : "What should this session work on?",
    markdown: props.draft,
    locked,
    streaming: chat ? props.streaming : false,
    sendShortcut: props.chatPreferences.sendShortcut,
    ariaExpanded: props.localPathMenu.open || props.commandMenu.open,
    ariaControls: props.localPathMenu.open
      ? sessionControlId(props, LOCAL_PATH_MENU_ID)
      : props.commandMenu.open ? sessionControlId(props, SLASH_MENU_ID) : undefined,
    ariaActiveDescendant: props.localPathMenu.open && props.localPathMenu.paths.length
      ? listboxOptionId(sessionControlId(props, LOCAL_PATH_MENU_ID), props.localPathMenu.activeIndex)
      : props.commandMenu.open && (props.commandMenu.commands.length || props.commandMenu.paths?.length)
        ? listboxOptionId(sessionControlId(props, SLASH_MENU_ID), props.commandMenu.activeIndex)
        : undefined,
    onChange: (markdown) => {
      props.onDraftInput(markdown);
      syncComposerQueries(props, host);
    },
    onSelection: () => syncComposerQueries(props, host),
    onBeforeKeyDown: (event) => {
      props.onLocalPathKeydown(event);
      if (event.defaultPrevented) return;
      props.onCommandKeydown(event);
    },
    onSubmit: (mode) => {
      const form = host.closest("form");
      if (!form) return;
      // New Session's Enter is the form's own start; the chat's is a prompt, a steer or a follow-up. Both read the
      // hidden wire, which is fresher than the draft this render closed over.
      if (!chat) {
        const field = form.elements.namedItem("prompt");
        if ((field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) && field.value.trim()) form.requestSubmit();
        return;
      }
      submitPromptFromForm(props, form, mode);
    },
    onPaste: (event) => onComposerPaste(props, event),
    onFocus: () => syncComposerQueries(props, host),
    onBlur: (event) => {
      if (!(event.relatedTarget instanceof Element) || !event.relatedTarget.closest(".slash-menu")) {
        props.onCommandQuery(null);
        props.onLocalPathQuery(null);
      }
    },
  };
  if (chat) options.keyShortcuts = "Enter Control+Enter Meta+Enter";
  else options.id = "launch-prompt";
  return options;
}

function hasDraggedFiles(transfer: DataTransfer | null): boolean {
  return transfer !== null && Array.from(transfer.types).includes("Files");
}

function onComposerDragEnter(event: DragEvent) {
  const surface = event.currentTarget;
  if (!(surface instanceof HTMLElement) || !hasDraggedFiles(event.dataTransfer)) return;
  const depth = (composerDragDepth.get(surface) ?? 0) + 1;
  composerDragDepth.set(surface, depth);
  surface.setAttribute("data-attachment-drop-active", "");
  surface.closest(".chat")?.setAttribute("data-attachment-drop-active", "");
}

function onComposerDragLeave(event: DragEvent) {
  const surface = event.currentTarget;
  if (!(surface instanceof HTMLElement)) return;
  const depth = Math.max(0, (composerDragDepth.get(surface) ?? 0) - 1);
  composerDragDepth.set(surface, depth);
  if (depth === 0) clearComposerDrag(surface);
}

function clearComposerDrag(surface: HTMLElement) {
  composerDragDepth.delete(surface);
  surface.removeAttribute("data-attachment-drop-active");
  surface.closest(".chat")?.removeAttribute("data-attachment-drop-active");
}

function focusComposerFromSurface(event: MouseEvent) {
  const target = event.target;
  // A click inside the editor is already where the caret belongs; re-focusing would move it to the last selection.
  if (!(target instanceof Element) || target.closest("button, summary, select, input, textarea, details, a, [contenteditable]")) return;
  const host = (event.currentTarget as HTMLElement).querySelector<HTMLElement>("[data-composer-editor]");
  if (host) composerEditorFor(host)?.focus();
}

/** The goal editor's transient state, owned by the composer controller and read by the Run status popover. */
export type { GoalPanelState };

/** What the New Session form itself holds: the values the user submitted, which outlive the folder's inspection. */
export type LaunchIntent = { cwd: string; group?: string; prompt?: string; commandDraft?: string };

/** Everything a launch sends: the form's intent plus the choices the pickers own, read when the launch starts. */
export type LaunchInput = LaunchIntent & {
  title?: string;
  model?: string;
  thinking?: string;
  fast?: boolean;
  /** The Autonomous mode the new session starts in; absent leaves it off. */
  autonomousMode?: Exclude<AutonomousMode, "off">;
  worker?: string;
  worktree?: boolean;
  branchName?: string;
  baseRef?: string;
};

/**
 * Send to Factory in an ordinary session: the button in the chat header and the notice card beside the composer. The
 * confirmation dialog and the gateway calls belong to the app (`src/hui-app.ts` over the Factory controller); this is
 * what the chat draws and the callbacks a press reports.
 */
export type FactorySendProps = {
  /** Settings → Labs holds `labs.factory` on. Off draws no button and no notice. */
  enabled: boolean;
  phase: SendPhase;
  draft: SendForm;
  error: string;
  notice: SendNotice | undefined;
  onSend: (sessionId: string) => void;
  onRetry: () => void;
  onUndo: () => void;
  onDismissNotice: () => void;
};

export type HomeProps = {
  session: SessionView | undefined;
  /** File references in the agent's replies and tool cards may open in this conversation's Files view. */
  fileLinks?: boolean;  mobileNavLayout?: boolean;
  /** The destination chooser, when the phone layout puts it in this conversation's header instead of its own row. */
  panelPicker?: TemplateResult;
  groups: readonly SessionGroup[];
  /** Any session by id, a bot's chat and subagents included (session lists leave those out): names and links the
   * session a message came from. */
  findSession: (id: string) => SessionView | undefined;
  transcript: readonly TranscriptItem[];
  subagents: readonly SubagentTaskView[];
  /** Waiting on the server to open or start the runtime. */
  opening: boolean;
  /** The open request failed, so there is no transcript to show; onRetry asks again. */
  openError?: string;
  /** A turn is in flight, so the composer is locked. */
  streaming: boolean;
  sending: boolean;
  stopping: boolean;
  continuing: boolean;
  rewindPending: boolean;
  forkPending: boolean;
  draft: string;
  chatPreferences: {
    sendShortcut: "enter" | "modifierEnter";
    githubEmbeds: boolean;
    datadogEmbeds: boolean;
    /** The user's own emoji per CLI or tool, over the built-in set (tool-call-group.ts). */
    toolMarks: Record<string, string>;
    /** The user's own icon file per CLI or tool, served by the gateway (tool-call-group.ts). */
    toolIcons: Record<string, string>;
  };
  queue: QueueSnapshot;
  thinking: string;
  /** Fast mode; absent while the runtime cannot change speed. */
  fast?: boolean;
  /** The Autonomous mode the session runs in; absent while it cannot carry one, or is off. */
  autonomousMode?: AutonomousMode;
  question: RuntimeQuestion | undefined;
  /** The questionnaire the operator just answered, kept on screen until its fold ends. `question` is already clear, so
   * the working indicator and the waiting badge are back while it plays. */
  resolvedQuestion?: RuntimeQuestion;
  connection: SessionConnection;
  copiedId: string;
  /** Activity disclosures explicitly opened by the user. Runs are collapsed by default. */
  expandedActivityIds: ReadonlySet<string>;
  /** When the open conversation's live turn began, so its activity trail can count from there while no step has
   * reported a timestamp yet; absent while no turn runs. */
  turnStartedAt?: number;
  transcriptWindowStart?: number;
  showScrollToBottom: boolean;
  /** Models the session can switch to; empty when the tool cannot list any. */
  models: readonly RuntimeModel[];
  /** The model in use, when the tool reports one. */
  currentModel: RuntimeModel | undefined;
  usage: RuntimeUsage | undefined;
  /** The latest model request HUI measured for this session; absent until one completes. */
  modelMetric: ModelMetric | undefined;
  /** What a bot has cost: its chat's, its subagents' and its memory summaries' spend, as its panel totals it. */
  botCost?: { usd?: number | null; memory?: number; subagents?: number; reading?: true; unavailable?: true; remote?: string };
  /** A running compaction, or one that ended without a summary. */
  compaction: RuntimeCompaction | undefined;
  /** Files picked but not yet sent. */
  attachments: readonly Attachment[];
  launching: boolean;
  /** The launch form's own feedback, drawn beside the form that started the session (`renderLaunchFeedback`): a chat
   * notice reaches the page through the shell's toast instead, never here. */
  note: string;
  noteLevel: NoteLevel;
  /** The chat draws the inline side chat rail: it has no Work pane to put the Side chat view in (a bot's chat). */
  sideChatRail?: boolean;
  /** The composer status line under the editor: why the stream stopped, when it is not simply reconnecting. */
  connectionNote: string;
  savedCopy?: { savedAt: number; truncated: boolean };
  onForgetSaved?: () => void;
  onLaunch: (intent: LaunchIntent, form: HTMLFormElement) => void;
  onSelectSession: (session: SessionView) => void;
  /** Pane identity keeps controls unique between the workspace's panes. */
  controlScope?: string;
  /** Live preview of the agent's browser under its latest browser activity;
   * absent while the browser tool is off. `visible` is false for hidden panes. */
  browserPreview?: { visible: boolean; onExpand?: () => void };
  /** The sleep-prevention notice this chat draws in flow under its header; absent when no chat is open. */
  powerNotice?: PowerNoticeProps;
  /** Present while the workspace has more than one pane. */
  onClosePane?: () => void;
  paneMovable?: boolean;
  onSelectSubagent: (sessionId: string) => void;
  /** Stable, preindexed ordinary children; streamed frames never scan the registry. */
  childSessions: readonly SessionView[];
  runStatusPanelOpen: boolean;
  onRunStatusPanelOpenChange: (open: boolean) => void;
  /** Pending `suggest_task` rows for the open session, at the transcript's live edge. */
  taskSuggestions?: TaskSuggestionCardProps;
  /** HUI-run background watchers for the open session. */
  watchers?: WatcherActivityProps;
  onDraftChange: (draft: string) => void;
  onDraftInput: (draft: string) => void;
  commandMenu: SlashMenuProps;
  onCommandQuery: (query: CommandQuery | null) => void;
  onCommandKeydown: (event: KeyboardEvent) => void;
  localPathMenu: LocalPathMenuProps;
  onLocalPathQuery: (query: LocalPathQuery | null, cwd?: string) => void;
  onLocalPathKeydown: (event: KeyboardEvent) => void;
  onSendPrompt: (text: string, attachments: readonly Attachment[], mode: PromptMode) => void;
  onContinueInterrupted: () => void;
  /** Pauses, resumes or clears the conversation's goal from the Run status popover. */
  onGoalChange: (action: "pause" | "resume" | "clear") => void;
  /** The goal editor inside the Run status popover: whether the objective is being retyped, and a refused save. */
  goalPanel: GoalPanelState;
  progressRefresh: { pending: boolean; error: string | undefined };
  onRecomputeProgress: () => void;
  onGoalEdit: () => void;
  onGoalSave: (objective: string) => void;
  onGoalCancelEdit: () => void;
  queueEditingId: string;
  queueEditingText: string;
  onQueueEdit: (id: string) => void;
  onQueueEditChange: (text: string) => void;
  onQueueEditSubmit: () => void;
  onQueueEditCancel: () => void;
  onQueueRemove: (id: string) => void;
  onQueueMove: (id: string, toIndex: number) => void;
  onQueueSteer: (id: string) => void;
  /** Stops the turn the steers wait on and sends all of them as one message. */
  onQueueSteerNow: () => void;
  /** The settled run's terminal error, unless the operator dismissed it. */
  runError?: RunErrorNotice;
  /** Send to Factory, offered in an ordinary session's header while Settings → Labs holds `labs.factory` on. */
  factorySend?: FactorySendProps;
  onContinueAfterError: () => void;
  onDismissRunError: () => void;
  /** Active retry countdown or paused recovery state for this session. */
  recovery?: RuntimeRecovery;
  onRecoveryAction?: (request: SessionRecoveryRequest) => void;
  onSelectModel: (provider: string, modelId: string) => void;
  onSelectThinking: (level: string) => void;
  onSelectFast: (fast: boolean) => void;
  /** Configured HUI MCP connectors, for the composer `+` menu (normal chats only) and in-chat OAuth sign-in card. */
  connectors?: readonly ConnectorView[];
  connectorLogin?: ConnectorLogin;
  connectorRedirectDraft?: string;
  onToggleSessionConnector?: (connectorId: string, enabled: boolean) => void;
  onResetSessionConnectors?: () => void;
  onOpenConnectorsPage?: () => void;
  onStartConnectorOAuth?: (connectorId: string) => void;
  onConnectorRedirectDraft?: (value: string) => void;
  onSubmitConnectorRedirect?: (loginId: string, url: string) => void;
  onCancelConnectorOAuth?: (loginId: string) => void;
  onSelectAutonomous: (mode: AutonomousMode) => void;
  onAbort: () => void;
  /** The composer's microphone, in the chat and on New Session. Absent where nothing can record. */
  dictation?: DictationProps;
  /** The composer's rewrite of its own draft, drawn in both action rows; the shell always hands one. */
  promptRewrite: PromptRewriteProps;
  /** Rewrites the composer's draft through the gateway's utility model. */
  onRewritePrompt: () => void;
  /** Puts back the exact text the rewrite it applied replaced. */
  onUndoPromptRewrite: () => void;
  /** Asks for the rewrite again from whatever the draft holds now. */
  onRetryPromptRewrite: () => void;
  /** The composer's live call, in a conversation. Absent where a call cannot start from here. */
  liveVoice?: LiveVoiceProps;
  /** Voice mode for this conversation (the microphone beside Send and its orb), while a live local session is open. */
  voice?: VoiceModeProps;
  onContinue: () => void;
  /** Rewind to before a user message, restoring its text and attachments to the composer. */
  onRewind: (target: RewindTarget, text: string, attachments?: readonly (string | TranscriptAttachment)[]) => void;
  /** Copies the history up to a reply into a new session and opens it; this session is left as it is. */
  onFork: (entryId: string) => void;
  /** Same as sending `/compact`. */
  onCompact: () => void;
  /** Cancels a manual compaction running beside the conversation (Durable's). */
  onCancelCompaction: () => void;
  onAddAttachments: (files: readonly File[]) => void;
  onRemoveAttachment: (index: number) => void;
  onCopy: (text: string, id: string) => Promise<boolean>;
  onActivityExpanded: (id: string, expanded: boolean) => void;
  onAnswerQuestion: (answer: QuestionResponse) => void;
  onTranscriptScroll: (element: HTMLElement) => void;
  onTranscriptNavigate: (thread: HTMLElement, top: number) => void;
  onShowEarlier: (start: number) => Promise<void>;
  onScrollToBottom: () => void;
  renaming: boolean;
  confirmingDelete: boolean;
  onCancelRename: () => void;
  onRename: (title: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
  onRetry: () => void;
  /** Connects the machine a disconnected session runs on again. */
  onReconnect: () => void;
  launchDefaults?: { group: string; cwd: string };
  /** Remote workers a new session can run on; none hides the picker. */
  launchWorkers?: readonly WorkerView[];
  /** Selected worker id; absent runs the session on this machine. */
  launchWorker?: string;
  onSelectLaunchWorker?: (id: string | undefined) => void;
  /** Connects a worker from the picker; its state then follows in `launchWorkers`. */
  onConnectLaunchWorker?: (id: string) => void;
  /** The picker opened: read the worker list again, since their state changes on its own. */
  onRefreshLaunchWorkers?: () => void;
  launchModels: readonly RuntimeModel[];
  launchModel: RuntimeModel | undefined;
  launchThinking: string;
  launchFast: boolean;
  launchAutonomous: AutonomousMode;
  onSelectLaunchModel: (provider: string, modelId: string) => void;
  onSelectLaunchThinking: (level: string) => void;
  onSelectLaunchFast: (fast: boolean) => void;
  onSelectLaunchAutonomous: (mode: AutonomousMode) => void;
  directorySuggestions: readonly string[];
  onDirectoryInput: (value: string) => void;
  branchPrefix: string;
  gitCheckout?: GitCheckoutInfo;
  gitCheckoutLoading: boolean;
  workspaceWorktree: boolean;
  workspaceBaseRef: string;
  workspaceBranchSuggestionsOpen: boolean;
  workspaceBranch: string;
  /** Set while the gateway still creates the shown session's Git worktree. */
  worktreeProgress?: WorktreeProgress;
  /** Why the gateway could not create this session's Git worktree. */
  worktreeError?: string;
  onWorkspaceMode: (worktree: boolean) => void;
  onWorkspaceBaseRef: (baseRef: string) => void;
  onWorkspaceBranchSuggestionsOpen: (open: boolean) => void;
  onWorkspaceBranch: (branch: string) => void;
  onOpenBranchPrefixSettings: () => void;
  /** Present when this pane is a bot's permanent chat in the bot view. */
  bot?: HomeBot;
  /** The bots whose faces show on the messages they sent and on what the agent sent them. */
  bots?: readonly Pick<BotView, "id" | "handle" | "name" | "avatar">[];
  /** Opens a bot's chat; without it a bot's name is not a link. */
  onOpenBot?: (botId: string) => void;
};

/** What the composer needs of voice mode: whether it can run here, its phase and notice, and the two controls. */
export type VoiceModeProps = {
  available: boolean;
  running: boolean;
  phase: "off" | "starting" | "listening" | "hearing" | "thinking" | "preparing" | "speaking" | "error";
  heard: string;
  error: string;
  muted: boolean;
  saying: string;
  reading: boolean;
  onToggle: () => void;
  onMute: () => void;
  onOpenSettings: () => void;
};

/** The bot view's header: who the bot is and the toggle for its panel (Routines, Triggers, Tools, Memory and Settings).
 * A closed panel's toggle carries the run's state as a dot, because the bot's chat draws no Run status pill of its own. */
export type HomeBot = {
  bot: Pick<BotView, "id" | "name" | "title" | "avatar" | "memory" | "worker">;
  panelOpen: boolean;
  panelId: string;
  /** What the closed panel would answer: a question, a failure, or work under way. */
  indicator?: "waiting" | "attention" | "running";
  onTogglePanel: () => void;
};

function sessionControlId(props: HomeProps, suffix: string): string {
  const owner = (props.session?.id ?? "new-session").replace(/[^a-zA-Z0-9_-]/g, "-");
  return `${suffix}-${props.controlScope ? `${props.controlScope}-` : ""}${owner}`;
}

/**
 * The New Session page's own launch feedback: why a session could not start, in the page that started it. Every chat
 * notice is the shell's toast (`components/ui-sdk/toast.ts`) and is drawn once for the page, never here.
 */
function renderLaunchFeedback(props: HomeProps) {
  if (!props.note) return nothing;
  const failed = props.noteLevel === "error";
  return html`
    <div id="launch-feedback" data-testid="launch-feedback"
      class="callout ${failed ? "danger" : ""} new-session-page__alert new-session-page__feedback"
      role=${noteAnnouncement(props.noteLevel)} aria-atomic="true">
      ${failed ? html`<span class="new-session-page__alert-icon" aria-hidden="true">${icons.alertTriangle}</span>` : nothing}
      <div class="callout__content new-session-page__alert-message">
        ${failed ? html`<strong>Could not start session</strong>` : nothing}
        <span class="new-session-page__feedback-detail">${props.note}</span>
      </div>
    </div>
  `;
}

/** The picks a submitted intent carries beyond what the form holds. They are read when the launch starts, not when the
 * user asked for it: a launch kept back until the folder's checkout answers still uses what the pickers say then. */
type LaunchPicks = Pick<HomeProps, "launchModel" | "launchThinking" | "launchFast" | "launchAutonomous" | "launchWorker"
  | "workspaceWorktree" | "workspaceBranch" | "workspaceBaseRef" | "gitCheckout">;

export function launchInput(intent: LaunchIntent, props: LaunchPicks): LaunchInput {
  return {
    ...intent,
    ...(intent.prompt ? { prompt: slackToMarkdown(intent.prompt) } : {}),
    ...(props.launchModel ? { model: modelValue(props.launchModel) } : {}),
    ...(props.launchThinking ? { thinking: props.launchThinking } : {}),
    ...(props.launchFast && props.launchModel?.fast ? { fast: true } : {}),
    ...(props.launchAutonomous === "off" ? {} : { autonomousMode: props.launchAutonomous }),
    ...(props.launchWorker ? { worker: props.launchWorker } : {}),
    ...(props.workspaceWorktree ? {
      worktree: true,
      ...(props.workspaceBranch ? { branchName: props.workspaceBranch } : {}),
      ...(props.workspaceBaseRef ? { baseRef: props.workspaceBaseRef } : {}),
    } : props.workspaceBaseRef && props.workspaceBaseRef !== props.gitCheckout?.headBranch ? {
      baseRef: props.workspaceBaseRef,
    } : {}),
  };
}

function onSubmit(props: HomeProps) {
  return (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!(form instanceof HTMLFormElement)) {
      return;
    }
    const value = (name: string) => {
      const field = form.elements.namedItem(name);
      return field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
        ? field.value.trim()
        : "";
    };
    const browseCommands = event.submitter instanceof HTMLButtonElement && event.submitter.value === "commands";
    const prompt = browseCommands ? "" : value("prompt");
    // The form is the submit's liveness: the app may start this launch only after the folder's checkout answers, and
    // by then the form it came from may be gone. Every other choice is read when the launch starts.
    props.onLaunch({
      cwd: value("cwd"),
      ...(browseCommands ? { commandDraft: value("prompt") } : {}),
      ...(prompt ? { prompt } : {}),
      ...(value("group") ? { group: value("group") } : {}),
    }, form);
  };
}

/** The one line under a worker's name: its state, and what it is doing or where it lives. */
function workerStateLine(worker: WorkerView): string {
  if (worker.state === "connected") return worker.host ? `Connected · ${worker.host.hostname}` : "Connected";
  if (worker.state === "connecting") return `${worker.phase ?? "Connecting"}…`;
  // `ssh exited with code 255.` says nothing the command does not; its output does.
  if (worker.state === "error") return `Offline · ${(worker.error ?? "connection failed").replace(/^.*?exited with code \d+\.\s*/u, "").split("\n")[0]?.slice(0, 100)}`;
  return `Not connected · ${worker.command}`;
}

/** One remote worker: where it lives, how it is doing, and a Connect action while it is not connected. */
function renderWorkerOption(props: HomeProps, worker: WorkerView) {
  const connecting = worker.state === "connecting";
  return html`<div class="new-session-page__worker-row" role="none">
    <button type="button" role="menuitemradio" aria-checked=${String(worker.id === props.launchWorker)} class="new-session-page__worker-choice"
      data-worker-state=${worker.state} title=${worker.command} @click=${(event: Event) => {
        (event.currentTarget as HTMLElement).closest("details")?.removeAttribute("open");
        props.onSelectLaunchWorker?.(worker.id);
      }}>
      <span class="new-session-page__target-icon">${icons.globe}</span>
      <span class="new-session-page__worker-copy">
        <span class="new-session-page__worker-name">${worker.name}</span>
        <span class="new-session-page__worker-state" title=${worker.error ?? worker.command}>${workerStateLine(worker)}</span>
      </span>
    </button>
    ${worker.state === "connected" ? nothing : html`<button type="button" role="menuitem" class="new-session-page__worker-connect"
      aria-label=${`Connect ${worker.name}`} ?disabled=${connecting} @click=${() => props.onConnectLaunchWorker?.(worker.id)}>${connecting ? "Connecting" : "Connect"}</button>`}
  </div>`;
}

/** Where the session runs: this machine or a remote worker. */
function renderWorkerPicker(props: HomeProps) {
  const workers = props.launchWorkers ?? [];
  const selected = workers.find((worker) => worker.id === props.launchWorker);
  const local = html`<span class="new-session-page__target-icon">${icons.terminal}</span>`;
  if (!workers.length) return html`<span class="new-session-page__trigger new-session-page__runtime">${local}Local</span>`;
  return html`<details class="new-session-page__group-picker new-session-page__worker-picker" @keydown=${closeComposerPicker}
    @toggle=${(event: Event) => { if ((event.currentTarget as HTMLDetailsElement).open) props.onRefreshLaunchWorkers?.(); }}>
    <summary class="new-session-page__trigger new-session-page__runtime" aria-label="Choose where the session runs">
      <span class="new-session-page__target-icon">${selected ? icons.globe : icons.terminal}</span><span class="new-session-page__trigger-label" data-launch-worker>${selected?.name ?? "Local"}</span>
      <span class="new-session-page__trigger-chevron" aria-hidden="true">${chevronDownIcon}</span>
    </summary>
    <div class="new-session-page__group-menu new-session-page__worker-menu" role="menu" aria-label="Run on">
      <button type="button" role="menuitemradio" aria-checked=${String(!selected)} @click=${(event: Event) => {
        (event.currentTarget as HTMLElement).closest("details")?.removeAttribute("open");
        props.onSelectLaunchWorker?.(undefined);
      }}>${local}Local</button>
      <div class="session-menu__separator" role="separator"></div>
      <div class="new-session-page__menu-note">Remote workers</div>
      ${workers.map((worker) => renderWorkerOption(props, worker))}
    </div>
  </details>`;
}

/** The mode this session will start on, drawn as one quiet switch on the form itself: the two modes sit side by side,
 * so the operator reads the choice without opening the model chip and changes it with one click rather than a menu. It is
 * a single pill in the chip row, the height every other pick in that row is: a sentence printed under it made the row
 * taller than its neighbours and pushed the checkout pick onto a line of its own, so each option carries its own sentence
 * as a tooltip instead, and the composer's Autonomy group keeps the printed line for the popover that has room for it. */
function renderAutonomySwitch(props: HomeProps) {
  const mode = props.launchAutonomous;
  return html`<div class="new-session-page__autonomy-switch" role="group" aria-label="Choose autonomy mode" data-testid="new-session-autonomy-switch">
    ${AUTONOMY_CHOICES.map(([value, text]) => html`<button type="button" class="new-session-page__autonomy-option" data-autonomy-option=${value}
      aria-pressed=${String(mode === value)} ?disabled=${props.launching}
      data-hui-tooltip=${autonomyDescription(value)}
      @click=${() => { if (mode !== value) props.onSelectLaunchAutonomous(value); }}>${text}</button>`)}
  </div>`;
}

function renderCheckoutPicker(props: HomeProps) {
  const checkout = props.gitCheckout;
  if (!checkout?.available) return nothing;
  const baseRef = props.workspaceBaseRef || checkout.headBranch || checkout.defaultBranch || "HEAD";
  // "Worktree" alone is the whole pill, so a branch name never stretches the chip row or pushes its picks onto another
  // line: the ref it branches from is in the popover's From field and in the accessible name.
  const label = props.workspaceWorktree ? "Worktree" : baseRef;
  const ariaLabel = `Checkout: ${props.workspaceWorktree ? `Worktree from ${baseRef}` : baseRef}`;
  const branchQuery = props.workspaceBaseRef.trim().toLocaleLowerCase();
  const defaultBranchSuggestion = checkout.defaultBranch.trim();
  const matchingBranches = checkout.branches
    .filter((branch) => !branchQuery || branch.toLocaleLowerCase().includes(branchQuery))
    .filter((branch) => branch !== defaultBranchSuggestion);
  const branchSuggestions = [
    ...(defaultBranchSuggestion ? [defaultBranchSuggestion] : []),
    ...matchingBranches,
  ]
    .slice(0, 6);
  return html`
    <span class="new-session-page__select">
      <button
        id="new-session-checkout-trigger"
        type="button"
        class="new-session-page__trigger"
        title="Checkout"
        aria-label=${ariaLabel}
        aria-haspopup="dialog"
        ?disabled=${props.launching || props.gitCheckoutLoading}
      >
        <span class="new-session-page__target-icon" aria-hidden="true">${icons.gitBranch}</span>
        <span class="new-session-page__trigger-label">${label}</span>
        <span class="new-session-page__trigger-chevron" aria-hidden="true">${chevronDownIcon}</span>
      </button>
    </span>
    <wa-popover
      class="new-session-page__select new-session-page__checkout-popover new-session-page__picker-popover"
      for="new-session-checkout-trigger"
      placement="bottom-start"
      without-arrow
    >
      <div class="new-session-page__picker-root">
        <div class="new-session-page__menu-title">Checkout</div>
        <button
          type="button"
          class="new-session-page__checkout-option"
          role="menuitemradio"
          aria-checked=${String(!props.workspaceWorktree)}
          @click=${() => props.onWorkspaceMode(false)}
        >
          <span class="new-session-page__checkout-option-icon" aria-hidden="true">${icons.folder}</span>
          <span class="new-session-page__checkout-option-copy">
            <strong>Current checkout</strong>
            <small>${checkout.headBranch || "HEAD"}</small>
          </span>
          <span class="new-session-page__checkout-option-check" aria-hidden="true">${!props.workspaceWorktree ? checkIcon : nothing}</span>
        </button>
        <button
          type="button"
          class="new-session-page__checkout-option"
          role="menuitemradio"
          aria-checked=${String(props.workspaceWorktree)}
          @click=${() => props.onWorkspaceMode(true)}
        >
          <span class="new-session-page__checkout-option-icon" aria-hidden="true">${icons.gitBranch}</span>
          <span class="new-session-page__checkout-option-copy">
            <strong>New worktree</strong>
            <small>Isolated copy of the repo</small>
          </span>
          <span class="new-session-page__checkout-option-check" aria-hidden="true">${props.workspaceWorktree ? checkIcon : nothing}</span>
        </button>
        <label class="new-session-page__menu-field">
          <span>From</span>
          <input
            type="text"
            aria-autocomplete="list"
            aria-controls="new-session-branch-options"
            aria-expanded=${String(props.workspaceBranchSuggestionsOpen)}
            ?disabled=${props.launching}
            placeholder=${checkout.defaultBranch || "Branch or commit"}
            .value=${props.workspaceBaseRef}
            @focus=${() => props.onWorkspaceBranchSuggestionsOpen(true)}
            @input=${(event: InputEvent) => {
              if (event.currentTarget instanceof HTMLInputElement) {
                props.onWorkspaceBranchSuggestionsOpen(true);
                props.onWorkspaceBaseRef(event.currentTarget.value.trim());
              }
            }}
            @keydown=${(event: KeyboardEvent) => {
              if (event.key === "Escape") {
                props.onWorkspaceBranchSuggestionsOpen(false);
                if (event.currentTarget instanceof HTMLInputElement) event.currentTarget.blur();
              }
            }}
          />
        </label>
        ${props.workspaceBranchSuggestionsOpen && branchSuggestions.length > 0 && !checkout.branchesUnavailable ? html`
          <div id="new-session-branch-options" class="new-session-page__branch-suggestions" role="listbox" aria-label="Branch suggestions">
            ${branchSuggestions.map((branch) => html`
              <button
                type="button"
                class="new-session-page__branch-option"
                role="option"
                aria-selected=${String(branch === props.workspaceBaseRef)}
                ?disabled=${props.launching}
                @click=${() => {
                  props.onWorkspaceBaseRef(branch);
                  props.onWorkspaceBranchSuggestionsOpen(false);
                }}
              >
                <span class="new-session-page__branch-option-icon" aria-hidden="true">${icons.gitBranch}</span>
                <span class="new-session-page__branch-option-label">${branch}</span>
              </button>
            `)}
          </div>
        ` : nothing}
        <div class="new-session-page__menu-note">
          ${checkout.branchesUnavailable
            ? "Branch suggestions are unavailable. Enter any branch or commit."
            : props.workspaceWorktree
              ? "Suggestions are limited. Enter any branch or commit."
              : "Starts by switching this checkout to the selected branch or commit."}
        </div>
        ${props.workspaceWorktree ? html`
          <label class="new-session-page__menu-field">
            <span>Name</span>
            <input
              type="text"
              ?disabled=${props.launching}
              placeholder="Generated from the prompt"
              .value=${props.workspaceBranch}
              @input=${(event: InputEvent) => {
                if (event.currentTarget instanceof HTMLInputElement) {
                  props.onWorkspaceBranch(event.currentTarget.value.trim());
                }
              }}
            />
          </label>
          <button type="button" class="new-session-page__checkout-option new-session-page__checkout-option--action" @click=${props.onOpenBranchPrefixSettings}>
            <span class="new-session-page__checkout-option-icon" aria-hidden="true">${icons.settings}</span>
            <span class="new-session-page__checkout-option-copy">
              <strong>Configure default prefix</strong>
              <small>Open workspace settings</small>
            </span>
            <span></span>
          </button>
          <div class="new-session-page__menu-note">Creates branch ${props.branchPrefix}&lt;name&gt; in a separate checkout.</div>
        ` : nothing}
      </div>
    </wa-popover>
  `;
}

function renderLaunchForm(props: HomeProps) {
  const commandQuery = slashCommandQuery(props.draft, props.draft.length);
  const groupOptions = [...new Set(props.groups.map((group) => group.label))];
  const initialGroup = props.launchDefaults?.group ?? "";
  const initialGroupLabel = initialGroup || "ungrouped";
  const recent = props.groups
    .flatMap((group) => group.sessions)
    .filter((session) => !session.archived && !session.parentId)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, 5);
  return html`
    <div class="agent-chat__welcome new-session-page__welcome">
      <div class="agent-chat__welcome-identity">
        <span class="agent-chat__welcome-avatar"><img src="/pi-logo-3d.png" alt="" aria-hidden="true" /></span>
        <div class="agent-chat__welcome-identity-copy"><h2>PI</h2>
        <p class="agent-chat__hint">Pick where this session works, then say what to do.</p></div>
      </div>
      <form class="launch new-session-page__draft" aria-describedby=${props.note ? "launch-feedback" : nothing} @submit=${onSubmit(props)}>
        <div class="new-session-page__triggers">
          ${renderWorkerPicker(props)}
          <label class="new-session-page__choice-caption" for="launch-cwd">Project directory</label>
          ${renderDirectoryPicker({ id: "launch-cwd", label: "Project directory", externalLabel: true, value: props.launchDefaults?.cwd ?? "~/", suggestions: props.directorySuggestions, onInput: props.onDirectoryInput, inputClass: "new-session-page__trigger", required: true })}
          <details class="new-session-page__group-picker" @keydown=${closeComposerPicker}>
            <summary class="new-session-page__trigger" aria-label="Choose session group">
              <span class="new-session-page__group-label">Group</span>
              <span class="new-session-page__group-value" .textContent=${sessionGroupLabel(initialGroupLabel)}></span>
              <span class="new-session-page__trigger-chevron" aria-hidden="true">${chevronDownIcon}</span>
            </summary>
            <div class="new-session-page__group-menu" role="menu" aria-label="Session group">
              ${["ungrouped", ...groupOptions.filter((label) => label !== "ungrouped")].map((label) => html`
                <button type="button" role="menuitemradio" aria-checked=${String(label === initialGroupLabel)}
                  @click=${(event: Event) => {
                    const option = event.currentTarget as HTMLButtonElement;
                    const picker = option.closest("details");
                    const form = option.closest("form");
                    const input = form?.elements.namedItem("group");
                    if (input instanceof HTMLInputElement) input.value = label === "ungrouped" ? "" : label;
                    const value = picker?.querySelector<HTMLElement>(".new-session-page__group-value");
                    if (value) value.textContent = sessionGroupLabel(label);
                    picker?.querySelectorAll<HTMLElement>("[role=menuitemradio]").forEach((item) => item.setAttribute("aria-checked", String(item === option)));
                    picker?.removeAttribute("open");
                  }}>${sessionGroupLabel(label)}</button>
              `)}
            </div>
          </details>
          <input id="launch-group" name="group" type="hidden" .value=${initialGroup} />
          ${renderAutonomySwitch(props)}
          ${renderCheckoutPicker(props)}
        </div>
        <div class="agent-chat__composer-shell new-session-page__composer" data-testid="new-session-composer-shell">
          <div class="agent-chat__input agent-chat__input--mobile-toolbar" data-testid="new-session-composer" @click=${focusComposerFromSurface} @keydown=${dictationEscape(props.dictation)}>
            ${renderDictationStatus(props.dictation)}
            ${renderLocalPathMenu({ ...props.localPathMenu, id: sessionControlId(props, LOCAL_PATH_MENU_ID) })}
            ${renderSlashMenu({ ...props.commandMenu, id: sessionControlId(props, SLASH_MENU_ID), loading: false, error: "", streaming: false,
              commands: props.commandMenu.commands, browseSession: !props.launching && commandQuery?.start === 0,
              open: props.commandMenu.open && commandQuery !== null })}
            <div class="agent-chat__composer-lede">${renderAttachments(props)}</div>
            <div class="agent-chat__composer-input-row">
              <div class="agent-chat__composer-combobox" data-composer-editor
                ${ref((element) => {
                  if (!(element instanceof HTMLElement)) return;
                  mountComposerEditor(element, composerEditorOptions(props, element, "launch", props.launching));
                })}></div>
            </div>
            <div class="agent-chat__composer-footer">
              <div class="agent-chat__composer-lead">
                ${renderAttachmentPicker(props, props.launching)}
              </div>
              <div class="agent-chat__composer-trail">
                <div class="agent-chat__composer-controls new-session-page__launch-controls chat-controls__model-settings">
                  ${renderModelPicker({
                    models: props.launchModels,
                    current: props.launchModel,
                    disabled: props.launching,
                    onSelect: props.onSelectLaunchModel,
                    reasoning: {
                      label: "Thinking",
                      level: props.launchThinking,
                      // New sessions run on Durable, which adds Ultra to the model's own levels.
                      levels: props.launchModel?.thinkingLevels && [...props.launchModel.thinkingLevels, "ultra"],
                      disabled: props.launching,
                      onSelect: props.onSelectLaunchThinking,
                      ...(props.launchModel?.fast ? { fast: { on: props.launchFast, onSelect: props.onSelectLaunchFast } } : {}),
                    },
                  })}
                </div>
                <div class="agent-chat__composer-actions">
                  ${renderDictateButton(props.dictation, props.launching)}
                  ${renderRewriteDraftButton(props.promptRewrite, { hasDraft: props.draft.trim() !== "", locked: props.launching, onRewrite: props.onRewritePrompt })}
                  <button type="submit" class="chat-send-btn chat-send-btn--send launch__submit" value="session" aria-label="Start session" ?disabled=${props.launching || props.gitCheckoutLoading || !props.draft.trim()}>
                    ${props.launching ? html`<span class="btn__spinner"></span>` : arrowUpIcon}
                  </button>
                </div>
              </div>
            </div>
          </div>
          ${renderLaunchFeedback(props)}
          ${renderRewriteNotice(props.promptRewrite, { onUndo: props.onUndoPromptRewrite, onRetry: props.onRetryPromptRewrite })}
        </div>
      </form>
      ${recent.length > 0 ? html`
        <div class="agent-chat__welcome-secondary"><div class="agent-chat__welcome-secondary-inner"><section class="agent-chat__recents new-session-page__recent" aria-label="Recent chats">
          <div class="agent-chat__recents-title">Recent chats</div>
          ${recent.map((session) => html`<button type="button" class="agent-chat__recent new-session-page__recent-row" aria-label=${`Open ${session.title}`} @click=${() => props.onSelectSession(session)}><span class="agent-chat__recent-name">${session.title}</span><time class="agent-chat__recent-time">${new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(Math.round((Date.parse(session.updatedAt) - Date.now()) / 3_600_000), "hour")}</time></button>`)}
        </section></div></div>` : nothing}
    </div>
  `;
}

/* ── transcript ──────────────────────────────────────────────────────────── */

function attachmentName(item: string | { name: string }): string {
  return typeof item === "string" ? item : item.name;
}

function attachmentCard(attachment: string | { name: string }, url?: string): TemplateResult {
  const name = attachmentName(attachment);
  const open = url ? html`<a class="chat-assistant-attachment-card__action" href=${url} target="_blank" rel="noopener" aria-label=${`Open ${name}`} title=${`Open ${name}`}>${icons.externalLink}</a>` : nothing;
  return html`<div class="chat-assistant-attachment-card chat-assistant-attachment-card--compact" role="listitem"><div class="chat-assistant-attachment-card__header"><div class="chat-assistant-attachment-card__identity">${renderAttachmentFileIcon({ filename: name, mode: "large-placeholder" })}<span class="chat-assistant-attachment-card__details"><span class="chat-assistant-attachment-card__title" title=${name}>${name}</span><span class="chat-assistant-attachment-card__meta">${resolveAttachmentFileIcon(name).extensionLabel}</span></span></div><span class="chat-assistant-attachment-card__actions">${open}</span></div></div>`;
}

/** Image attachments with a URL render as a thumbnail; a failed load swaps
 * back to the generic file card. */
function renderMessageAttachment(attachment: string | { name: string; kind?: string; url?: string }): TemplateResult {
  const name = attachmentName(attachment);
  if (typeof attachment === "string") return attachmentCard(attachment);
  if (attachment.kind !== "image" || !attachment.url) return attachmentCard(attachment, attachment.url);
  const fallback = (event: Event) => {
    const figure = (event.target as HTMLElement).closest(".hui-message-attachment-image");
    if (figure) figure.setAttribute("data-failed", "");
  };
  return html`<figure class="hui-message-attachment-image" role="listitem">
    <a class="chat-message-image-button" href=${attachment.url} target="_blank" rel="noopener" data-media-viewer data-media-name=${name} aria-label=${`Open ${name}`} title=${name}>
      <img class="chat-message-image" src=${attachment.url} alt=${name} loading="lazy" decoding="async" @error=${fallback}>
    </a>
    <div class="hui-message-attachment-image__fallback">${attachmentCard(attachment)}</div>
  </figure>`;
}

/** One hover/focus/dismiss contract for every transcript footer action. */
function renderActionTooltip(id: string, label: string, button: TemplateResult) {
  return html`<span class="chat-action-wrap"
    @pointerenter=${(event: Event) => (event.currentTarget as HTMLElement).removeAttribute("data-dismissed")}
    @focusin=${(event: Event) => (event.currentTarget as HTMLElement).removeAttribute("data-dismissed")}
    @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); (event.currentTarget as HTMLElement).setAttribute("data-dismissed", ""); } }}>
    ${button}
    <span class="chat-action-tooltip" id=${id} role="tooltip">${label}</span>
  </span>`;
}

function renderCopy(props: HomeProps, text: string, id: string, label = "Copy") {
  const copied = props.copiedId === id;
  const tooltipId = sessionControlId(props, `copy-tooltip-${id}`);
  return renderActionTooltip(tooltipId, copied ? "Copied" : "Copy", html`<button type="button" class="chat-copy-btn turn__copy" data-copy-state=${copied ? "copied" : "idle"} aria-label=${copied ? "Copied" : label} aria-describedby=${tooltipId} @click=${() => props.onCopy(text, id)}>
    <span class="chat-copy-btn__icon chat-tool-card__action-icon">${copied ? checkIcon : copyIcon}</span>
  </button>`);
}

/** Offers the phone's own sheet beside Copy, and is drawn only where `nativeShell()` answers a shell: a browser keeps
 * exactly the action row it had. The row's words are what Copy hands over, so both actions share what is on screen. */
function renderShare(sheet: NativeShell, props: HomeProps, text: string, id: string, label: string) {
  const tooltipId = sessionControlId(props, `share-tooltip-${id}`);
  return renderActionTooltip(tooltipId, "Share", html`<button type="button" class="chat-copy-btn chat-group-share" aria-label=${label} aria-describedby=${tooltipId} @click=${() => void sheet.share(messageShare({ text, session: props.session }, window.location.href))}>${shareIcon}</button>`);
}

/** Long prompts collapse by default, like ChatGPT; expansion is session-scoped UI state. */
export function isLongPrompt(text: string): boolean {
  return text.length > 700 || text.split("\n").length > 10;
}

/** A user-role message's text: the operator's own and a bot's or a session's (`markdown`) rendered as their Markdown, a
 * routine's or a trigger's plain. */
function renderUserText(props: HomeProps, item: ChatMessage, embeds: boolean, text = item.text, markdown = false) {
  // A turn that invoked a skill carries PI's wrapper for the model; the reader gets the skill's name and the words
  // the turn added around it instead.
  const invoked = splitSkillBlock(text);
  const skill = invoked
    ? html`<span class="chat-skill-invoked" data-testid="chat-skill-invoked" data-hui-tooltip=${invoked.location}><span class="chat-skill-invoked__label">Skill</span> <code>${invoked.name}</code></span>`
    : nothing;
  const content = invoked ? expandedSkillText(invoked) : text;
  const slack = embeds ? parseSlackLink(content.trim()) : undefined;
  if (slack) return html`<div class="chat-text chat-text--plain chat-text--rich-link" data-testid="message-text"><hui-slack-link
    data-url=${slack.url}
    data-workspace=${slack.workspace}
    data-channel-id=${slack.channelId}
    data-kind=${slack.kind}
  ></hui-slack-link></div>`;
  if (!isLongPrompt(content)) return html`${skill}${markdown ? html`<div class="chat-text" data-testid="message-text">${renderAgentMarkdown(content, embeds)}</div>` : html`<div class="chat-text chat-text--plain" data-testid="message-text">${content}</div>`}`;
  const id = `${props.session?.id ?? "session"}:prompt:${item.id}`;
  const expanded = props.expandedActivityIds.has(id);
  return html`${skill}<div class="chat-text ${markdown ? "" : "chat-text--plain"} chat-text--collapsible ${expanded ? "" : "chat-text--collapsed"}" data-testid="message-text">${markdown ? renderAgentMarkdown(content, embeds) : content}</div>
    <button type="button" class="chat-prompt-toggle" aria-expanded=${expanded ? "true" : "false"} @click=${() => props.onActivityExpanded(id, !expanded)}>
      ${expanded ? "Show less" : "Show more"}<span class="chat-prompt-toggle__icon ${expanded ? "is-open" : ""}" aria-hidden="true">${chevronDownIcon}</span>
    </button>`;
}

function renderMetrics(item: TranscriptItem) {
  const metrics = item.metrics;
  if (!metrics || !metricSummary(metrics)) return nothing;
  const { ttftMs, tokensPerSecond } = metrics;
  // The same two readings the header's context popover reports, so a finished turn says its own speed and time to first
  // token where the words it produced are, and a row written before HUI timed them keeps exactly the rows it had.
  const rows: readonly (readonly [string, string])[] = [
    ["Decode speed", tokensPerSecond === undefined ? "" : metricRate(tokensPerSecond)],
    ["Time to first token", ttftMs === undefined ? "" : metricSecondsCompact(ttftMs)],
    ["Input tokens", metrics.inputTokens === undefined ? "" : formatCount(metrics.inputTokens)],
    ["Output tokens", metrics.outputTokens === undefined ? "" : formatCount(metrics.outputTokens)],
    ["Cache read tokens", metrics.cacheReadTokens === undefined ? "" : formatCount(metrics.cacheReadTokens)],
    ["Cache write tokens", metrics.cacheWriteTokens === undefined ? "" : formatCount(metrics.cacheWriteTokens)],
    ["Cost (USD)", metrics.costUsd === undefined ? "" : `$${metrics.costUsd.toFixed(6)}`],
  ];
  return html`<details class="hui-message-metrics">
    <summary>${metricSummary(metrics)}</summary>
    <dl>${rows.filter(([, value]) => value !== "").map(([label, value]) => html`<div><dt>${label}</dt><dd>${value}</dd></div>`)}</dl>
    <small>Tokens and cost belong to the model call, including reasoning; not individual text fragments. Tool timing excludes model generation.</small>
  </details>`;
}

function replyToMessage(event: Event, props: HomeProps, text: string) {
  const source = event.currentTarget as HTMLElement;
  const root = source.closest("hui-app") ?? source.getRootNode() as Document | ShadowRoot;
  // Typing does not re-render, so props.draft can trail the editor: quote onto the live
  // wire instead of the one this click handler closed over.
  const host = root.querySelector<HTMLElement>("[data-composer-editor]");
  const editor = host ? composerEditorFor(host) : undefined;
  props.onDraftChange(replyDraft(editor?.control.markdown() ?? props.draft, markdownToSlack(text)));
  requestAnimationFrame(() => {
    editor?.focus();
    editor?.caretAtEnd();
  });
}

/** `embeds`: link previews and cards, which only the latest user message and the latest reply draw.
 * `attributed`: a message HUI delivered from someone else, shown without its header. */
function renderMessage(props: HomeProps, item: ChatMessage, embeds: boolean, attributed?: { sender: MessageSender; body: string }): TemplateResult {
  const shown = attributed?.body ?? item.text;
  return html`<div
    class="chat-bubble ${item.attachments?.length ? "chat-bubble--with-files" : ""} ${item.pending ? "streaming" : ""} ${item.failed ? "chat-bubble--failed" : ""}"
    data-message-id=${item.id}
    tabindex="0"
    @contextmenu=${(event: MouseEvent) => openMessageContextMenu(event, shown, (text) => props.onCopy(text, `message-${item.id}`))}
    @keydown=${(event: KeyboardEvent) => openMessageContextMenu(event, shown, (text) => props.onCopy(text, `message-${item.id}`))}
  >
    ${item.attachments?.length
      ? html`<div class="chat-assistant-attachments" role="list" aria-label="Attachments">
          ${item.attachments.map((attachment) => renderMessageAttachment(attachment))}
        </div>`
      : nothing}
    ${attributed ? renderUserText(props, item, embeds, attributed.body, attributed.sender.kind !== "routine" && attributed.sender.kind !== "trigger")
      : item.role === "user" ? renderUserText(props, item, embeds, item.text, true) : html`<div class="chat-text" data-testid="message-text">${renderAgentMarkdown(item.text, embeds)}</div>`}
    ${!embeds || item.pending || item.failed || !props.chatPreferences.githubEmbeds ? nothing : html`<hui-github-embeds .text=${item.text}></hui-github-embeds>`}
    ${!embeds || item.pending || item.failed || !props.chatPreferences.datadogEmbeds ? nothing : html`<hui-datadog-embeds .text=${item.text}></hui-datadog-embeds>`}
    ${renderMetrics(item)}
    ${item.pending ? html`<span class="chat-send-status" role="status">Sending…</span>` : nothing}
    ${item.failed ? html`<span class="chat-send-status chat-send-status--failed" role="alert">Not sent — draft recovered.</span>` : nothing}
  </div>`;
}

function renderPresentedMediaItem(item: PresentedMediaItem): TemplateResult {
  const meta = `${item.mimeType} · ${mediaSizeLabel(item.size)}`;
  const reveal = item.path
    ? html`<hui-file-ref class="chat-assistant-attachment-card__action chat-presented-media__reveal" data-path=${item.path}>${icons.eye}</hui-file-ref>`
    : nothing;
  if (item.kind === "image") {
    return html`<figure class="hui-presented-media hui-presented-media--image">
      <a class="chat-message-image-button" href=${item.url} target="_blank" rel="noopener" data-media-viewer data-media-name=${item.name} aria-label=${`Open ${item.name}`}>
        <img class="chat-message-image" src=${item.url} alt=${item.name} loading="lazy" decoding="async">
      </a>
      <figcaption>${item.name}<span>${meta}</span></figcaption>
    </figure>`;
  }
  const player = item.kind === "video"
    ? html`<video controls preload="metadata" src=${item.url}>Your browser cannot play this video.</video>`
    : item.kind === "audio"
      ? html`<audio controls preload="metadata" src=${item.url}>Your browser cannot play this audio.</audio>`
      : nothing;
  return html`<div class="chat-assistant-attachment-card chat-assistant-attachment-card--${item.kind} hui-presented-media">
    <div class="chat-assistant-attachment-card__header">
      <div class="chat-assistant-attachment-card__identity">
        ${renderAttachmentFileIcon({ filename: item.name, mode: "large-placeholder" })}
        <span class="chat-assistant-attachment-card__details">
          <span class="chat-assistant-attachment-card__title" title=${item.name}>${item.name}</span>
          <span class="chat-assistant-attachment-card__meta">${meta}</span>
        </span>
      </div>
      <span class="chat-assistant-attachment-card__actions">
        ${reveal}<a class="chat-assistant-attachment-card__action" href=${item.url} download=${item.name} aria-label=${`Download ${item.name}`} title="Download">${icons.download}</a>
      </span>
    </div>
    ${player}
  </div>`;
}

function presentedMedia(items: readonly ChatActivity[]): PresentedMediaItem[] {
  const item = items.length === 1 ? items[0] : undefined;
  return item?.kind === "tool" && item.name === "present_media" && item.status !== "failed"
    ? presentedMediaFromDetails(item.details)
    : [];
}

/** A show_widget call that is running or accepted. A rejected one stays an
 * ordinary failed tool row, where its error is readable. */
function widgetActivity(items: readonly ChatActivity[]): WidgetView | undefined {
  const item = items.length === 1 ? items[0] : undefined;
  const view = item?.kind === "tool" ? widgetView(item) : undefined;
  return view?.state === "failed" ? undefined : view;
}

function renderQuestionnaireSummary(id: string, result: QuestionnaireSummary): TemplateResult {
  return html`<div class="chat-group tool chat-group--with-footer" data-chat-row-key=${id}>
    <div class="chat-group-messages"><div class=${result.timedOut ? "chat-question-summary chat-question-summary--expired" : "chat-question-summary"} role="note" aria-label=${result.timedOut ? "Unanswered questions" : "Your answers"}>
      ${result.timedOut
        ? html`<div class="chat-question-summary__line"><strong>Expired</strong><span>No answer within ${result.timeoutMinutes} minutes. The agent continued without your answer; reply in the chat to decide.</span></div>
          ${result.asked.map((question) => html`<div class="chat-question-summary__line"><strong>${question.header}</strong><span>${question.question} <span class="chat-question-summary__options">${question.options.map(({ label }) => label).join(", ")}</span></span></div>`)}`
        : result.cancelled || !result.answers.length
        ? html`<div class="chat-question-summary__line"><span>You declined to answer.</span></div>`
        : result.answers.map((answer) => html`<div class="chat-question-summary__line" title=${answer.question}><strong>${answer.header}</strong><span>${answer.selected.join(", ")}</span></div>`)}
    </div></div>
  </div>`;
}

function renderWidgetRow(id: string, widget: WidgetView): TemplateResult {
  return html`<div class="chat-group assistant chat-group--with-footer chat-group--widget" data-chat-row-key=${id}>
    <div class="chat-group-messages"><hui-widget-card
      .widgetTitle=${widget.title}
      .code=${widget.state === "ready" ? widget.code : ""}
      .pending=${widget.state === "pending"}
      .unavailable=${widget.state === "unavailable"}
    ></hui-widget-card></div>
    <div class="chat-group-footer"><div class="chat-group-footer__meta"><span class="chat-sender-name">pi</span></div></div>
  </div>`;
}

function inlineArtifactActivity(items: readonly ChatActivity[]): InlineArtifactCall | undefined {
  const item = items.length === 1 ? items[0] : undefined;
  return item ? inlineArtifactCall(item) : undefined;
}

function renderInlineArtifactRow(id: string, sessionId: string, artifact: InlineArtifactCall): TemplateResult {
  return html`<div class="chat-group assistant chat-group--with-footer chat-group--artifact" data-chat-row-key=${id}>
    <div class="chat-group-messages"><hui-artifact-inline
      .sessionId=${sessionId}
      .artifactId=${artifact.artifactId}
      .fallbackTitle=${artifact.title ?? ""}
      .fallbackKind=${artifact.kind ?? ""}
      .pending=${artifact.pending}
    ></hui-artifact-inline></div>
    <div class="chat-group-footer"><div class="chat-group-footer__meta"><span class="chat-sender-name">pi</span></div></div>
  </div>`;
}

/** Who sent a message, as its row shows them: a face or an icon, a name, what the name opens and the bubble's color. */
type SenderView = { name: string; avatar: TemplateResult; color?: string; source?: string; link?: { href: string; open: () => void } };

function senderIcon(glyph: unknown): TemplateResult {
  return html`<span class="chat-sender-icon">${glyph}</span>`;
}

function senderView(props: HomeProps, sender: MessageSender): SenderView {
  if (sender.kind === "bot") {
    const bot = props.bots?.find((candidate) => candidate.handle === sender.handle);
    // It was deleted: its handle, without a face to guess.
    if (!bot) return { name: `@${sender.handle}`, avatar: senderIcon(sender.handle.charAt(0).toUpperCase()) };
    const open = props.onOpenBot;
    return {
      name: bot.name, avatar: renderBotAvatar(bot, "sm"), color: botLook(bot).color,
      ...(open ? { link: { href: navigationPath({ kind: "bot", id: bot.id }), open: () => open(bot.id) } } : {}),
    };
  }
  if (sender.kind === "routine") return { name: sender.name, avatar: senderIcon(icons.calendarClock), source: "Routine" };
  if (sender.kind === "trigger") return { name: sender.name, avatar: senderIcon(icons.radio), source: sender.summary || "Trigger" };
  const id = sender.kind === "parent" ? props.session?.parentId : sender.id;
  const session = id ? props.findSession(id) : undefined;
  return {
    name: session?.title ?? (sender.kind === "parent" ? "Parent session" : sender.title),
    avatar: senderIcon(icons.messageSquare),
    ...(session ? { link: { href: navigationPath(session.bot ? { kind: "bot", id: session.bot.id } : { kind: "session", id: session.id }), open: () => props.onSelectSubagent(session.id) } } : {}),
  };
}

function renderSenderName(view: SenderView): TemplateResult {
  const link = view.link;
  const name = link
    ? html`<a class="chat-sender-name chat-sender-link" href=${link.href} @click=${(event: MouseEvent) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      link.open();
    }}>${view.name}</a>`
    : html`<span class="chat-sender-name">${view.name}</span>`;
  return html`${name}${view.source ? html`<span class="chat-message-source" title=${view.source}>${view.source}</span>` : nothing}`;
}

/** A `message_bot` call, kept in sight once its turn folds: to whom, and the message, unfolded on request. Until its
 * arguments name a target it stays an ordinary tool row. */
function handoffActivity(items: readonly ChatActivity[]) {
  const item = items.length === 1 ? items[0] : undefined;
  if (item?.kind !== "tool" || item.name !== "message_bot") return undefined;
  const args = typeof item.args === "object" && item.args !== null ? item.args as Record<string, unknown> : {};
  const to = typeof args["to"] === "string" ? args["to"].trim() : "";
  return to ? { item, to, message: typeof args["message"] === "string" ? args["message"] : "" } : undefined;
}

function renderHandoff(props: HomeProps, rowId: string, { item, to, message }: NonNullable<ReturnType<typeof handoffActivity>>): TemplateResult {
  // `message_bot` names a bot by handle or exact name, or a calling agent by its return address.
  const handle = to.replace(/^@/u, "").toLowerCase();
  const bot = props.bots?.find((candidate) => candidate.handle === handle || candidate.name.toLowerCase() === to.toLowerCase());
  const target = senderView(props, to.startsWith("agent:")
    ? { kind: "session", title: "the calling agent", id: to.slice("agent:".length) }
    : { kind: "bot", handle: bot?.handle ?? handle });
  const status = item.status ?? "running";
  // The item's own position keys the disclosure, so its id changing from a live one to its settled history id leaves it
  // open across the rename.
  const expansionId = `${props.session?.id ?? "session"}:handoff:${props.transcript.indexOf(item)}`;
  return html`<div class="chat-group tool chat-group--with-footer" data-chat-row-key=${rowId}>
    <div class="chat-group-messages">
      <details class="chat-tool-msg-collapse chat-handoff" data-status=${status} style=${target.color ? `--chat-sender-color: ${target.color}` : nothing}
        .open=${props.expandedActivityIds.has(expansionId)}
        @toggle=${(event: Event) => props.onActivityExpanded(expansionId, (event.currentTarget as HTMLDetailsElement).open)}>
        <summary class="chat-inline-disclosure chat-tool-msg-summary">
          <span class="chat-handoff__avatar" aria-hidden="true">${target.avatar}</span>
          <span class="chat-tool-disclosure__content">
            <span class="chat-tool-msg-summary__label">${status === "running" ? "Sending to" : status === "failed" ? "Not sent to" : "Sent to"} <strong>${target.name}</strong></span>
            <span class="chat-tool-msg-summary__preview">${previewLine(message.split(/\n\s*\n/u, 1)[0] ?? "", 160)}</span>
          </span>
          <span class="chat-tool-row__chevron" aria-hidden="true">${chevronDownIcon}</span>
        </summary>
        <div class="chat-handoff__body">
          ${status === "failed" && item.output ? html`<p class="chat-run-error" role="alert">${item.output}</p>` : nothing}
          <div class="chat-text">${renderAgentMarkdown(message)}</div>
        </div>
      </details>
    </div>
  </div>`;
}

function renderSubagentEvent(props: HomeProps, row: Extract<ChatProjectionRow, { kind: "subagentEvent" }>): TemplateResult {
  const failed = row.items.filter((item) => item.status !== "completed").length;
  const label = row.items.length === 1 ? `Subagent finished: ${row.items[0]!.title}` : `${row.items.length} subagents finished`;
  return html`<div class="chat-group system chat-group--subagent-event" data-chat-row-key=${row.id} role="note" aria-label=${label}>
    <div class="chat-group-messages">
      <div class="chat-subagents chat-subagents--event">
        <div class="chat-subagents__event-title">
          <span class="chat-subagents__icon">${renderSubagentStatusIcon(failed ? "failed" : "completed")}</span>
          <span class="chat-subagents__label">${label}</span>
          <span class="chat-subagents__snippet">Automated result · delivered to pi</span>
        </div>
        <div class="chat-subagents__list">${row.items.map((item) => {
          const elapsed = item.startedAt ? subagentElapsed({ status: item.status, startedAt: item.startedAt, ...(item.endedAt ? { endedAt: item.endedAt } : {}) }) : undefined;
          return html`<button type="button" class="chat-subagents__row" data-subagent-session-id=${item.sessionId}
            aria-label=${`Open subagent ${item.title}${elapsed ? `, ${elapsed}` : ""}`}
            @click=${() => props.onSelectSubagent(item.sessionId)}>
            <span class="chat-subagents__icon">${renderSubagentStatusIcon(item.status)}</span>
            <span class="chat-subagents__label">${item.title}</span>
            <span class="chat-subagents__snippet">${item.result.replace(/\s+/g, " ").slice(0, 160)}</span>
            ${elapsed ? html`<span class="chat-subagents__time">${elapsed}</span>` : nothing}
          </button>`;
        })}</div>
      </div>
    </div>
  </div>`;
}

/** One named model per provider and name, kept so passing it does not redraw a card on every render. */
const NAMED_MODELS_BOUND = 8;
const namedModels = new Map<string, { provider: string; name: string }>();

/**
 * The model a card names, with a stable identity across renders. Keyed by provider and name rather than held in
 * one slot, so two conversations on different models keep their own objects instead of churning on every render;
 * the map is bounded and drops its least recently named model past that.
 */
export function namedModelOf(model: RuntimeModel | undefined): { provider: string; name: string } | undefined {
  if (!model) return undefined;
  const key = `${model.provider}\u0000${model.name}`;
  const known = namedModels.get(key);
  if (known) {
    // Re-inserted so the model in use stays the newest entry and an older one is evicted first.
    namedModels.delete(key);
    namedModels.set(key, known);
    return known;
  }
  const named = { provider: model.provider, name: model.name };
  namedModels.set(key, named);
  if (namedModels.size > NAMED_MODELS_BOUND) namedModels.delete(namedModels.keys().next().value!);
  return named;
}

function renderBrowserPreview(props: HomeProps, preview: { pending: boolean; currentTurn: boolean }) {
  const options = props.browserPreview;
  if (!options || !props.session) return nothing;
  return html`<hui-browser-preview
    .sessionId=${props.session.id}
    .live=${props.streaming && preview.currentTurn}
    .pending=${preview.pending}
    .visible=${options.visible}
    .model=${namedModelOf(props.currentModel)}
    .onExpand=${options.onExpand}
  ></hui-browser-preview>`;
}

/** OpenClaw's compaction divider rule: folding lines while PI works, a check once done. */
function compactionRule(label: string, options: { metric?: string; glyph?: boolean } = {}): TemplateResult {
  return html`<div class="chat-divider__rule" role="separator" aria-label=${options.metric ? `${label}, ${options.metric}` : label}>
    <span class="chat-divider__line"></span>
    <span class="chat-divider__label">
      ${options.glyph ? html`<span class="chat-compaction__glyph" aria-hidden="true">${Array.from({ length: 5 }, () => html`<span class="chat-compaction__line"></span>`)}${icons.check}</span>` : nothing}
      <span class="chat-divider__title">${label}</span>
      ${options.metric ? html`<span class="chat-divider__separator" aria-hidden="true">·</span><span class="chat-divider__metric">${options.metric}</span>` : nothing}
    </span>
    <span class="chat-divider__line"></span>
  </div>`;
}

/** Where HUI started a new bot's first turn: a small centered note, never a bubble of the operator's. */
function renderBotCreated(props: HomeProps, row: Extract<ChatProjectionRow, { kind: "botCreated" }>): TemplateResult {
  const name = row.name || props.bot?.bot.name || "This bot";
  return html`<div class="chat-notice chat-bot-created" data-chat-row-key=${row.id}>${compactionRule(`${name} was created`)}</div>`;
}

/** OpenClaw's completed compaction marker; the summary PI wrote stays readable. */
function renderCompaction(row: Extract<ChatProjectionRow, { kind: "compaction" }>): TemplateResult {
  const metric = row.item.tokensBefore ? `from ${compactTokens(row.item.tokensBefore)} tokens` : "";
  return html`<div class="chat-notice chat-compaction chat-compaction--complete" data-chat-row-key=${row.id}>
    ${compactionRule("Context compacted", { metric, glyph: true })}
    ${row.item.summary ? html`<details class="chat-notice__collapse">
      <summary class="chat-notice__toggle">Show summary</summary>
      <div class="chat-text chat-notice__body">${renderMarkdown(row.item.summary)}</div>
    </details>` : nothing}
  </div>`;
}

/** Whether an activity row is a stretch drawn as a live trail: the one row that can carry the working status on its
 * own line (`lib/chat-projection.ts#workingIndicatorRedundant`) and the one row that draws a live summary. Only the
 * transcript's newest row can be live while the page streams, the row must be drawn as a trail — not presented media,
 * a widget, a questionnaire summary or a handoff — and at least one of its items must still be unsettled. */
function isLiveTrailRow(row: ChatProjectionRow, isLast: boolean, streaming: boolean): boolean {
  if (!streaming || !isLast || row.kind !== "activity") return false;
  if (presentedMedia(row.items).length) return false;
  if (widgetActivity(row.items)) return false;
  if (questionnaireSummary(row.items)) return false;
  if (handoffActivity(row.items)) return false;
  return !row.items.every((item) => item.metrics?.completedAt !== undefined);
}

/** Whether the newest row is a stretch drawn as a live trail, so the working indicator steps aside for it. */
function lastRowIsLiveTrail(rows: readonly ChatProjectionRow[], streaming: boolean): boolean {
  const row = rows.at(-1);
  return row !== undefined && isLiveTrailRow(row, true, streaming);
}

function renderTranscriptRows(props: HomeProps, rows: readonly ChatProjectionRow[], start: number, liveWorkingLabel?: string): TemplateResult {
  const latestAssistantRowId = rows.findLast((row) => row.kind === "messages" && row.role === "assistant")?.id;
  // Asked once per draw rather than once per row: a browser answers `null`, and its action rows are what they were.
  const sheet = nativeShell();
  const latestSent = (role: ChatMessage["role"]) => rows.flatMap((row) => row.kind === "messages" && row.role === role ? row.messages : []).findLast((item) => !item.pending && !item.failed);
  const withEmbeds = [latestSent("user"), latestSent("assistant")];
  const browserPreview = props.browserPreview ? browserPreviewRow(rows) : undefined;
  const earlier = start > 0 ? html`<div class="chat-history-boundary">
    <span class="chat-history-boundary__line"></span>
    <button type="button" class="chat-history-boundary__action" @click=${() => void props.onShowEarlier(Math.max(0, start - TRANSCRIPT_WINDOW_ROWS))}>Show earlier messages</button>
    <span class="chat-history-boundary__line"></span>
  </div>` : nothing;
  return html`${earlier}${repeat(rows.slice(start), (_row, index) => start + index, (row, index) => {
    const rowIndex = start + index;
    if (row.kind === "subagentEvent") return renderSubagentEvent(props, row);
    if (row.kind === "watcherEvent") return renderWatcherEvent(row.event);
    if (row.kind === "botCreated") return renderBotCreated(props, row);
    if (row.kind === "compaction") return renderCompaction(row);
    if (row.kind === "call") return renderCallCard(row.item);
    if (row.kind === "activity") {
      const media = presentedMedia(row.items);
      if (media.length) {
        return html`<div class="chat-group assistant chat-group--with-footer" data-chat-row-key=${row.id}>
          <div class="chat-group-messages"><div class="chat-assistant-attachments" role="list" aria-label="Presented media">
            ${media.map((item) => html`<div role="listitem">${renderPresentedMediaItem(item)}</div>`)}
          </div></div>
          <div class="chat-group-footer"><div class="chat-group-footer__meta"><span class="chat-sender-name">pi</span></div></div>
        </div>`;
      }
      const widget = widgetActivity(row.items);
      if (widget) return renderWidgetRow(row.id, widget);
      const inlineArtifact = inlineArtifactActivity(row.items);
      if (inlineArtifact) return renderInlineArtifactRow(row.id, props.session?.id ?? "", inlineArtifact);
      const answers = questionnaireSummary(row.items);
      if (answers) return renderQuestionnaireSummary(row.id, answers);
      const handoff = handoffActivity(row.items);
      if (handoff) return renderHandoff(props, row.id, handoff);
      // The stretch's own first item in the transcript tells two stretches sharing a row id apart, stays the same key
      // while the transcript window moves around them, and survives the row id changing from a live one (such as
      // `streaming-thinking`) to its settled `history-N` at the end of the turn. Only a stretch whose items are not in
      // the transcript yet falls back to the row id.
      const firstItem = row.items[0];
      const firstIndex = firstItem ? props.transcript.indexOf(firstItem) : -1;
      const expansionId = firstIndex >= 0
        ? `${props.session?.id ?? "session"}:${firstIndex}`
        : `${props.session?.id ?? "session"}:${row.id}`;
      // Live is the row's own: the turn's latest stretch drawn as a trail, while at least one of its items is still
      // unsettled. An earlier stretch, or one whose items all reported a completion, settled — it must not animate or
      // count later turns. The same rule decides whether the working indicator keeps its own row.
      const live = isLiveTrailRow(row, rowIndex === rows.length - 1, props.streaming);
      const tools = row.items.filter((item): item is ToolCallItem => item.kind === "tool");
      const trailItems = row.items.filter((item): item is TrailItem => item.kind === "thinking" || item.kind === "tool" || item.kind === "error");
      const summary = reasoningSummary(trailItems, {
        streaming: live,
        ...(props.turnStartedAt !== undefined ? { turnStartedAt: props.turnStartedAt } : {}),
        ...(props.session?.cwd ? { cwd: props.session.cwd } : {}),
        ...(props.currentModel ? { currentModel: props.currentModel } : {}),
        ...(props.models.length ? { models: props.models } : {}),
      });
      // The live trail names the newest call that is still running; a settled call after it keeps its own receipt and
      // never hides the call the turn is waiting on.
      const runningTool = tools.findLast((item) => (item.status ?? "running") === "running");
      const currentCall = live && runningTool ? currentCallLabel(runningTool) : undefined;
      return html`<div class="chat-group tool chat-group--activity chat-group--with-footer" data-chat-row-key=${row.id}>
        <div class="chat-group-messages">
          ${renderReasoningSummary(summary, {
            expansionId,
            ...(currentCall !== undefined ? { currentCall } : {}),
            ...(live && liveWorkingLabel !== undefined ? { liveWorkingLabel } : {}),
            expandedIds: props.expandedActivityIds,
            onToggle: (key, open) => props.onActivityExpanded(key, open),
            onCopy: (text, copyKey) => void props.onCopy(text, copyKey),
            renderMetrics,
            marks: props.chatPreferences.toolMarks,
            icons: props.chatPreferences.toolIcons,
          })}
          ${browserPreview?.index === rowIndex ? renderBrowserPreview(props, browserPreview) : nothing}
        </div>
      </div>`;
    }
    const last = row.messages.at(-1);
    // A message HUI delivered from a bot, a session, a routine or a trigger: theirs, on the left, under their name.
    const sender = row.sender ? senderView(props, row.sender) : undefined;
    const lastText = row.sender && last ? attributedMessage(last.text)?.body ?? last.text : last?.text;
    // History refreshed from PI carries entry ids; a prompt sent this run has
    // none yet. A prompt PI refused (failed) was never persisted: no rewind.
    // Someone else's message was never the operator's to edit and send again.
    const rewindTo: RewindTarget | undefined = props.connection !== "live" || row.role !== "user" || sender || !last || last.failed ? undefined
      : last.entryId ?? { userFromEnd: new Set(props.transcript.slice(props.transcript.indexOf(last) + 1)
          .flatMap((item) => item.kind === "message" && item.role === "user" && !item.failed ? [item.entryId ?? item.id] : [])).size };
    const rewindTooltipId = sessionControlId(props, `rewind-tooltip-${row.id}`);
    // Only Pi Durable copies a history into a new conversation; a bot's chat is never forked.
    const forkAt = props.connection === "live" && props.session?.tool === "durable" && !props.session.bot ? forkPoint(props.transcript, last) : undefined;
    const forkTooltipId = sessionControlId(props, `fork-tooltip-${row.id}`);
    return html`<div class="chat-group ${row.role} chat-group--with-footer ${row.id === latestAssistantRowId ? "chat-group--latest-assistant" : ""} ${sender ? "chat-group--peer" : ""}" data-testid="message-row" data-chat-row-key=${row.id}
      style=${sender?.color ? `--chat-sender-color: ${sender.color}` : nothing}>
      ${sender ? html`<span class="chat-sender-avatar" aria-hidden="true">${sender.avatar}</span>` : nothing}
      <div class="chat-group-messages">${row.messages.map((item) => renderMessage(props, item, props.connection === "live" && withEmbeds.includes(item), row.sender ? attributedMessage(item.text) : undefined))}</div>
      ${last?.pending ? nothing : html`<div class="chat-group-footer ${row.role === "user" ? "chat-group-footer--persistent-identity" : ""}">
        <div class="chat-group-footer__meta">${sender ? renderSenderName(sender) : html`<span class="chat-sender-name">${row.role === "user" ? "You" : props.session?.bot?.name ?? "pi"}</span>`}
          ${last?.metrics?.completedAt !== undefined || last?.metrics?.timestamp !== undefined ? html`<time class="chat-group-timestamp" datetime=${new Date(last.metrics.completedAt ?? last.metrics.timestamp!).toISOString()} title=${`${last.metrics.completedAt !== undefined ? "Completed" : "Message created"}: ${new Date(last.metrics.completedAt ?? last.metrics.timestamp!).toLocaleString()}`}>${relativeTime(last.metrics.completedAt ?? last.metrics.timestamp!)}</time>` : nothing}</div>
        ${last && lastText ? html`<div class="chat-group-footer-actions">${renderActionTooltip(sessionControlId(props, `reply-tooltip-${row.id}`), "Reply", html`
          <button type="button" class="chat-copy-btn" aria-label="Reply to message" aria-describedby=${sessionControlId(props, `reply-tooltip-${row.id}`)} @click=${(event: Event) => replyToMessage(event, props, lastText)}>${icons.messageSquare}</button>
        `)}${renderCopy(props, lastText, `message-${last.id}`, sender ? "Copy message" : row.role === "assistant" ? "Copy response" : "Copy prompt")}${sheet ? renderShare(sheet, props, lastText, `message-${last.id}`, sender ? "Share message" : row.role === "assistant" ? "Share response" : "Share prompt") : nothing}</div>` : nothing}
        ${rewindTo ? html`<div class="chat-group-footer-actions">
          ${renderActionTooltip(rewindTooltipId, props.rewindPending ? "Rewinding…" : "Rewind", html`
            <button type="button" class="chat-group-rewind" aria-label=${props.rewindPending ? "Rewinding…" : "Rewind to here"} aria-describedby=${rewindTooltipId} ?disabled=${props.rewindPending} @click=${() => props.onRewind(rewindTo, last?.text ?? "", last?.attachments)}>${rewindIcon}</button>
          `)}
        </div>` : nothing}
        ${forkAt ? html`<div class="chat-group-footer-actions">
          ${renderActionTooltip(forkTooltipId, props.forkPending ? "Forking…" : "Fork from here", html`
            <button type="button" class="chat-copy-btn chat-group-fork" aria-label=${props.forkPending ? "Forking…" : "Fork into a new session from here"} aria-describedby=${forkTooltipId} ?disabled=${props.forkPending} @click=${() => props.onFork(forkAt)}>${icons.gitBranch}</button>
          `)}
        </div>` : nothing}
      </div>`}
    </div>`;
  })}`;
}

function renderTranscriptBody(props: HomeProps, rows: readonly ChatProjectionRow[], start: number) {
  if (props.worktreeProgress) {
    return html`<div class="agent-chat__empty agent-chat__creating" role="status" aria-live="polite">
      <div class="agent-chat__creating-copy">
        <span>${worktreeProgressLabel(props.worktreeProgress)}</span>
        ${props.worktreeProgress.percent !== undefined ? html`<strong>${props.worktreeProgress.percent}%</strong>` : nothing}
      </div>
      <hui-progress
        label="Git worktree creation progress"
        .value=${props.worktreeProgress.percent}
      ></hui-progress>
    </div>`;
  }
  if (props.worktreeError) {
    return html`<div class="agent-chat__empty" role="alert">
      <strong>Could not create the Git worktree</strong>
      <span>${props.worktreeError}</span>
      <span>Delete this session to return its prompt to New Session.</span>
    </div>`;
  }
  if (props.opening) {
    return renderConversationSkeleton("Loading the conversation…", props.connectionNote);
  }
  if (props.openError) {
    return html`<div class="agent-chat__empty" role="alert">
      <strong>Could not load this conversation</strong>
      <span>${props.openError}</span>
      <button type="button" class="btn btn--sm retry-session" @click=${props.onRetry}>Try again</button>
    </div>`;
  }
  if (props.transcript.length === 0 && props.session?.status === "starting") {
    return renderConversationSkeleton("Preparing the session…", props.connectionNote);
  }
  if (props.transcript.length === 0) {
    return props.bot
      ? html`<div class="agent-chat__empty bot-chat-empty" data-face-stage>${renderBotAvatar(props.bot.bot, "lg", { state: botFaceState(props) })}<strong>Say hi to ${props.bot.bot.name}</strong>${props.bot.bot.title ? html`<span>${props.bot.bot.title}</span>` : nothing}</div>`
      : html`<div class="agent-chat__empty"><strong>Start a conversation</strong><span>Send a message below.</span></div>`;
  }
  // A live trail carries the working status on its own line, so the separate indicator row would repeat it word for
  // word. A writing or memory phase still gets the indicator: no trail says what either is doing.
  const workStatus = props.streaming && !props.question && !compactionBlocks(props.compaction)
    ? workingStatus(props.transcript, props.bot?.bot.memory)
    : undefined;
  const absorbed = workStatus !== undefined && workingIndicatorRedundant(workStatus, lastRowIsLiveTrail(rows, props.streaming));
  return html`${renderTranscriptRows(props, rows, start, absorbed ? workStatus.label : undefined)}${renderCachedTail(props)}${renderLiveCompaction(props.compaction, props.onCancelCompaction)}${absorbed ? nothing : renderWorkingIndicator(props)}`;
}

/** The conversation's place before its first rows arrive, or while its runtime starts. Full-width rows
 * keep the watcher and activity cards below in the conversation's own column instead of after a centered
 * empty state. */
function renderConversationSkeleton(label: string, note: string) {
  return html`<div class="chat-skeleton" role="status" aria-live="polite" data-testid="conversation-skeleton">
    <div class="chat-skeleton__status">
      <span class="hui-orbit" aria-hidden="true"><i></i><i></i><i></i></span>
      <span>${label}</span>
    </div>
    ${note ? html`<p class="chat-skeleton__note">${note}</p>` : nothing}
    <div class="chat-skeleton__rows" aria-hidden="true">
      <div class="chat-skeleton__row chat-skeleton__row--user"><span class="skeleton skeleton-line"></span></div>
      <div class="chat-skeleton__row">
        <span class="skeleton skeleton-line skeleton-line--long"></span>
        <span class="skeleton skeleton-line skeleton-line--medium"></span>
      </div>
      <div class="chat-skeleton__row chat-skeleton__row--user"><span class="skeleton skeleton-line"></span></div>
      <div class="chat-skeleton__row">
        <span class="skeleton skeleton-line"></span>
        <span class="skeleton skeleton-line skeleton-line--long"></span>
      </div>
    </div>
  </div>`;
}

/** Under the last row of a cached copy: the live conversation may have more than was saved. */
function renderCachedTail(props: HomeProps) {
  if (!props.savedCopy || props.connection !== "saved") return nothing;
  return html`<div class="chat-cached-tail" role="status" aria-label="The live conversation may have newer messages">
    <div class="chat-cached-tail__rows" aria-hidden="true">
      <span class="skeleton chat-cached-tail__line"></span>
      <span class="skeleton chat-cached-tail__line chat-cached-tail__line--short"></span>
    </div>
  </div>`;
}

/** A resumed conversation keeps its history while its runtime starts; this is the only line that says so. */
function renderStartingSession() {
  return html`<div class="chat-starting" role="status">
    <span class="hui-orbit" aria-hidden="true"><i></i><i></i><i></i></span>
    <span>Preparing the session…</span>
  </div>`;
}

/** The same divider while PI summarizes, or why it wrote no summary. The
 * finished marker comes from PI's history once it is written. */
function renderLiveCompaction(compaction: RuntimeCompaction | undefined, onCancel: () => void) {
  if (!compaction) return nothing;
  const running = compaction.status === "running";
  const label = running ? (compaction.reason === "overflow" ? "Context is full · compacting…" : "Compacting context…")
    : compaction.status === "cancelled" ? "Compaction cancelled" : "Compaction failed";
  // Stop cancels a compaction that blocks the session. A manual one that runs
  // beside the conversation leaves it idle, so it gets its own action.
  const cancellable = running && compaction.blocking === false && !compaction.background;
  return html`<div class="chat-notice chat-compaction ${running ? "chat-compaction--active" : ""}" role="status" aria-live="polite">
    ${compactionRule(label, { glyph: running })}
    ${compaction.message ? html`<div class="chat-divider__details"><span class="chat-divider__description">${compaction.message}</span></div>` : nothing}
    ${cancellable ? html`<div class="chat-divider__details"><span class="chat-divider__description">
      <button type="button" class="chat-divider__action" @click=${onCancel}>Cancel compaction</button>
    </span></div>` : nothing}
  </div>`;
}

function renderWorkingIndicator(props: HomeProps) {
  if (!props.streaming || props.question || compactionBlocks(props.compaction)) return nothing;
  const retrying = props.recovery?.phase === "retrying" ? props.recovery : undefined;
  const status = workingStatus(props.transcript, props.bot?.bot.memory);
  const label = retrying ? recoveryWorkingLabel(retrying, Date.now()) : status.label;
  return html`<div class="chat-group assistant chat-group--working" aria-live="polite">
    <div class="chat-group-messages">
      <div class="chat-working-indicator" data-recovery=${retrying ? "true" : nothing} role="status" aria-label=${`Agent activity: ${label}`}>
        <span class="chat-working-indicator__mark" aria-hidden="true"><i></i><i></i><i></i></span>
        ${retrying
          ? html`<span class="chat-working-indicator__label">${label}</span>${props.onRecoveryAction ? html`<button type="button" class="btn btn--ghost btn--sm chat-working-indicator__action" @click=${() => props.onRecoveryAction?.({ action: "retry" })}>Retry now</button>` : nothing}`
          : html`<hui-working-label .label=${status.label}></hui-working-label>`}
      </div>
    </div>
  </div>`;
}

function renderSubagentStatusIcon(status: string) {
  const state = subagentVisualState(status);
  if (state === "running") return orbitIcon;
  if (state === "completed") return html`<span class="hui-subagent-status hui-subagent-status--completed">${icons.check}</span>`;
  if (state === "queued") return html`<span class="hui-subagent-status hui-subagent-status--queued">${icons.circle}</span>`;
  if (state === "cancelled") return html`<span class="hui-subagent-status hui-subagent-status--cancelled">${icons.circleX}</span>`;
  return html`<span class="hui-subagent-status hui-subagent-status--failed">${icons.alertTriangle}</span>`;
}

function submitPromptFromForm(props: HomeProps, form: HTMLFormElement, mode: PromptMode) {
  const input = form.elements.namedItem("text");
  const text = input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement ? input.value.trim() : "";
  // An attachment alone is a valid prompt: the runtime hands the agent every attached file's absolute path, so it
  // opens and inspects the file with its own read tool.
  if (!promptHasContent(text, props.attachments)) return;
  // Where the send started, for the caret's way back once the post is over (see `syncComposerFocus`): a keyboard send
  // leaves the caret in the composer, and the locked composer the post sets takes it away. `sending` is the render
  // edge's, so a send only records the owner here.
  const host = (input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement)
    ? input.closest<HTMLElement>("[data-composer-editor]") : null;
  const editor = host ? composerEditorFor(host) : undefined;
  if (editor) {
    const active = document.activeElement;
    const fromComposer = active instanceof Element && form.contains(active);
    const entry = composerSendFocus.get(editor) ?? { fromComposer, control: null, sending: false };
    entry.fromComposer = fromComposer;
    entry.control = fromComposer ? active : null;
    composerSendFocus.set(editor, entry);
  }
  props.onSendPrompt(text, props.attachments, mode);
}

/**
 * Gives the chat composer its caret back after a send that started in it: the post locks the editor, which leaves the
 * page with no focus, so the render that unlocks it again puts the operator back where they were typing. It never takes
 * the focus from a control the operator moved to while the send posted, and it never opens or closes the Run status
 * panel. The ref runs before this render has committed the editor's lock, so the check waits for the commit instead of
 * reading a stale state.
 */
function syncComposerFocus(editor: ComposerEditor, sending: boolean): void {
  const entry = composerSendFocus.get(editor) ?? { fromComposer: false, control: null, sending };
  composerSendFocus.set(editor, entry);
  if (sending) {
    entry.sending = true;
    return;
  }
  if (!entry.sending) return;
  const { fromComposer, control } = entry;
  entry.fromComposer = false;
  entry.control = null;
  entry.sending = false;
  if (!fromComposer) return;
  queueMicrotask(() => {
    if (!editor.control.editable()) return;
    const active = document.activeElement;
    const owner: ComposerFocusOwner = active === null || active === document.body
      ? "body"
      : active === control ? "send-control" : "elsewhere";
    if (!composerFocusAfterSend({ fromComposer, owner })) return;
    editor.focus();
    editor.caretAtEnd();
  });
}

function onPromptSubmit(props: HomeProps) {
  return (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!(form instanceof HTMLFormElement)) {
      return;
    }
    submitPromptFromForm(props, form, props.streaming ? "steer" : "prompt");
  };
}

function sendModeMenu(button: HTMLElement): HTMLElement | undefined {
  return button.closest(".chat-send-control")?.querySelector<HTMLElement>(".chat-send-mode-menu") ?? undefined;
}

function openSendModeMenu(button: HTMLElement) {
  const menu = sendModeMenu(button);
  if (!menu) return;
  const rect = button.getBoundingClientRect();
  menu.style.left = `${Math.max(8, rect.right - 148)}px`;
  menu.style.top = `${Math.max(8, rect.top - 52)}px`;
  menu.showPopover?.();
}

function beginSendLongPress(props: HomeProps) {
  return (event: PointerEvent) => {
    const button = event.currentTarget;
    if (!(button instanceof HTMLElement) || !props.streaming || event.pointerType === "mouse") return;
    button.setPointerCapture?.(event.pointerId);
    const timer = window.setTimeout(() => {
      sendLongPressTimers.delete(button);
      consumedSendLongPresses.add(button);
      openSendModeMenu(button);
    }, SEND_LONG_PRESS_MS);
    sendLongPressTimers.set(button, timer);
  };
}

function clearSendLongPress(button: HTMLElement) {
  const timer = sendLongPressTimers.get(button);
  if (timer !== undefined) window.clearTimeout(timer);
  sendLongPressTimers.delete(button);
}

function endSendLongPress(event: PointerEvent) {
  const button = event.currentTarget;
  if (!(button instanceof HTMLElement)) return;
  clearSendLongPress(button);
  // A touch release synthesizes a click, which light-dismisses an auto
  // popover. Open it on the next task so it remains available to tap.
  if (consumedSendLongPresses.has(button)) {
    event.preventDefault();
    event.stopPropagation();
    window.setTimeout(() => openSendModeMenu(button), 0);
  }
}

function cancelSendLongPress(event: PointerEvent) {
  const button = event.currentTarget;
  if (!(button instanceof HTMLElement)) return;
  const wasPending = sendLongPressTimers.has(button);
  clearSendLongPress(button);
  // Once the hold has fired, keep the marker through the pointerleave that
  // Chromium emits before its synthetic click. That click must stay cancelled.
  if (wasPending) consumedSendLongPresses.delete(button);
}

function consumeSendLongPress(event: MouseEvent) {
  const button = event.currentTarget;
  if (!(button instanceof HTMLElement) || !consumedSendLongPresses.has(button)) return;
  consumedSendLongPresses.delete(button);
  event.preventDefault();
}

function enqueueFromSendMenu(props: HomeProps) {
  return (event: Event) => {
    const action = event.currentTarget;
    if (!(action instanceof HTMLElement)) return;
    const form = action.closest("form");
    if (!(form instanceof HTMLFormElement)) return;
    action.closest<HTMLElement>(".chat-send-mode-menu")?.hidePopover?.();
    submitPromptFromForm(props, form, "followUp");
  };
}

/** The picker is a hidden input, so the visible control can be a plain button. */
function onPickFiles(props: HomeProps) {
  return (event: Event) => {
    const input = event.target;
    if (input instanceof HTMLInputElement && input.files?.length) {
      props.onAddAttachments(Array.from(input.files));
      // Reset so picking the same file twice still fires a change event.
      input.value = "";
      input.closest("details")?.removeAttribute("open");
    }
  };
}

function openAttachmentInput(event: Event, selector: string) {
  const trigger = event.currentTarget;
  if (!(trigger instanceof HTMLElement)) return;
  trigger.closest("details")?.querySelector<HTMLInputElement>(selector)?.click();
}

function sessionGroupOverrides(props: HomeProps): Record<string, boolean> | undefined {
  const groupLabel = props.session?.group;
  if (!groupLabel) return undefined;
  return props.groups.find((group) => group.label === groupLabel)?.connectors;
}

function setAttachSubmenu(element: Element | null, view: "root" | "connectors") {
  const details = element?.closest("details");
  if (!details) return;
  if (view === "connectors") details.setAttribute("data-attach-view", "connectors");
  else details.removeAttribute("data-attach-view");
}

function renderAttachmentPicker(props: HomeProps, disabled: boolean) {
  const isNormalChat = Boolean(props.session && !props.session.bot && !props.bot);
  const connectors = isNormalChat ? (props.connectors ?? []) : [];
  const groupOverrides = isNormalChat ? sessionGroupOverrides(props) : undefined;
  const sessionOverrides = isNormalChat ? props.session?.connectors : undefined;
  const overrideCount = sessionOverrides ? Object.keys(sessionOverrides).length : 0;
  const enabledCount = connectors.filter((c) => effectiveSessionConnectorEnabled(c, groupOverrides, sessionOverrides)).length;
  return html`<details
    class="agent-chat__attach-picker agent-chat__attach-menu"
    @keydown=${closeComposerPicker}
    @toggle=${(event: Event) => {
      const details = event.currentTarget;
      if (details instanceof HTMLDetailsElement && !details.open) details.removeAttribute("data-attach-view");
      positionComposerPicker(event);
    }}
  >
    <summary
      class="agent-chat__input-btn agent-chat__input-btn--attach"
      aria-label="Add attachment"
      aria-disabled=${String(disabled)}
      @click=${(event: Event) => {
        if (disabled) {
          event.preventDefault();
          return;
        }
        prepareComposerPicker(event);
      }}
    >${icons.plus}${overrideCount ? html`<span class="agent-chat__attach-badge" aria-hidden="true">${overrideCount}</span>` : nothing}</summary>
    <div class="agent-chat__attach-popup agent-chat__attach-popup--connectors" popover="manual" role="menu" aria-label="Add attachment">
      <div class="agent-chat__attach-root-view">
        <button type="button" class="agent-chat__attach-menu-option" role="menuitem" ?disabled=${disabled}
          @click=${(event: Event) => openAttachmentInput(event, ".agent-chat__camera-input")}><span slot="icon" aria-hidden="true">${icons.camera}</span><span data-part="label">Take photo</span></button>
        <button type="button" class="agent-chat__attach-menu-option" role="menuitem" ?disabled=${disabled}
          @click=${(event: Event) => openAttachmentInput(event, ".agent-chat__photo-input")}><span slot="icon" aria-hidden="true">${icons.image}</span><span data-part="label">Photo</span></button>
        <button type="button" class="agent-chat__attach-menu-option" role="menuitem" ?disabled=${disabled}
          @click=${(event: Event) => openAttachmentInput(event, ".agent-chat__generic-file-input")}><span slot="icon" aria-hidden="true">${icons.folder}</span><span data-part="label">File</span></button>
        ${isNormalChat && props.onToggleSessionConnector ? html`
          <div class="agent-chat__attach-separator" role="separator"></div>
          <button
            type="button"
            class="agent-chat__attach-menu-option"
            role="menuitem"
            aria-haspopup="menu"
            ?disabled=${disabled}
            @click=${(event: Event) => {
              event.stopPropagation();
              setAttachSubmenu(event.currentTarget as Element, "connectors");
            }}
          >
            <span class="agent-chat__connector-trigger">
              <span class="agent-chat__connector-trigger-left">
                <span slot="icon" aria-hidden="true">${icons.plug}</span>
                <span data-part="label">Connectors</span>
              </span>
              <span class="agent-chat__connector-trigger-meta">${connectors.length ? `${enabledCount} on` : "None"} ›</span>
            </span>
          </button>
        ` : nothing}
      </div>
      ${isNormalChat && props.onToggleSessionConnector ? html`
        <div class="agent-chat__attach-connectors-view">
          <div class="agent-chat__attach-submenu-head">
            <button
              type="button"
              class="agent-chat__attach-back"
              @click=${(event: Event) => {
                event.stopPropagation();
                setAttachSubmenu(event.currentTarget as Element, "root");
              }}
            >‹ Connectors</button>
            ${overrideCount && props.onResetSessionConnectors ? html`
              <button
                type="button"
                class="agent-chat__attach-reset"
                @click=${(event: Event) => {
                  event.stopPropagation();
                  props.onResetSessionConnectors?.();
                }}
              >Reset</button>
            ` : nothing}
          </div>
          ${!connectors.length
            ? html`<div class="agent-chat__attach-menu-option agent-chat__manage-row">No connectors configured</div>`
            : connectors.map((connector) => {
              const enabled = effectiveSessionConnectorEnabled(connector, groupOverrides, sessionOverrides);
              const tone = connectorStateTone(connector.state);
              return html`<button
                type="button"
                class="agent-chat__attach-menu-option"
                role="menuitemcheckbox"
                aria-checked=${String(enabled)}
                ?disabled=${disabled}
                @click=${(event: Event) => {
                  event.stopPropagation();
                  props.onToggleSessionConnector?.(connector.id, !enabled);
                }}
              >
                <span class="agent-chat__connector-option">
                  <span class="agent-chat__connector-name">
                    <span class="agent-chat__connector-icon" style=${(() => {
                      const ic = resolveConnectorIcon(connector);
                      return ic.kind === "svg" && ic.logo ? `--logo-key:${ic.logo}` : "";
                    })()}>${renderConnectorIconGlyph(resolveConnectorIcon(connector))}</span>
                    <span>${connector.name}</span>
                    ${tone === "ok" || tone === "warn" || tone === "danger"
                      ? html`<span class="agent-chat__connector-dot agent-chat__connector-dot--${tone}" aria-hidden="true"></span>`
                      : nothing}
                  </span>
                  <span class="agent-chat__mini-switch ${enabled ? "agent-chat__mini-switch--on" : ""}" aria-hidden="true"></span>
                </span>
              </button>`;
            })}
          ${props.onOpenConnectorsPage ? html`
            <div class="agent-chat__attach-separator" role="separator"></div>
            <button
              type="button"
              class="agent-chat__attach-menu-option agent-chat__manage-row"
              role="menuitem"
              @click=${(event: Event) => {
                (event.currentTarget as HTMLElement).closest("details")?.removeAttribute("open");
                props.onOpenConnectorsPage?.();
              }}
            ><span slot="icon" aria-hidden="true">${icons.plug}</span><span data-part="label">Manage connectors…</span></button>
          ` : nothing}
        </div>
      ` : nothing}
    </div>
    <input type="file" accept="image/*" capture="environment" class="agent-chat__file-input agent-chat__camera-input"
      aria-label="Take photo" ?disabled=${disabled} @change=${onPickFiles(props)} />
    <input type="file" accept="image/*" multiple class="agent-chat__file-input agent-chat__photo-input"
      aria-label="Choose photos" ?disabled=${disabled} @change=${onPickFiles(props)} />
    <input type="file" multiple class="agent-chat__file-input agent-chat__generic-file-input"
      aria-label="Choose files" ?disabled=${disabled} @change=${onPickFiles(props)} />
  </details>`;
}

/** Non-model in-chat Sign-in card for a connector whose own tool call in this chat failed for missing sign-in;
 * authorization URLs never enter model text. */
function renderConnectorAuthCards(props: HomeProps) {
  if (!props.session || !props.connectors?.length || !props.onStartConnectorOAuth) return nothing;
  const isBot = Boolean(props.session.bot || props.bot);
  const needs = connectorsNeedingSignIn(props.connectors, props.transcript, {
    isBot,
    groupOverrides: isBot ? undefined : sessionGroupOverrides(props),
    sessionOverrides: isBot ? undefined : props.session.connectors,
  });
  if (!needs.length) return nothing;
  return html`${needs.map((connector) => {
    const active = props.connectorLogin?.connectorId === connector.id && props.connectorLogin.phase === "pending"
      ? props.connectorLogin
      : undefined;
    return html`<div class="chat-connector-auth" role="region" aria-label=${`Sign in to ${connector.name}`}>
      <div class="chat-connector-auth__row">
        <span><strong>${connector.name}</strong> requires sign-in to use its tools.</span>
        <div class="connectors-page__actions">
          ${active?.url
            ? html`<a class="btn primary btn--sm" href=${active.url} target="_blank" rel="noopener noreferrer">Open sign-in page</a>
                   <button type="button" class="btn btn--sm" @click=${() => props.onCancelConnectorOAuth?.(active.id)}>Cancel</button>`
            : html`<button type="button" class="btn primary btn--sm" @click=${() => props.onStartConnectorOAuth?.(connector.id)}>Sign in</button>`}
        </div>
      </div>
      ${active?.userCode
        ? html`<div class="connectors-oauth-card__code">
            <span>One-time code</span>
            <code>${active.userCode}</code>
          </div>`
        : active && props.onSubmitConnectorRedirect ? html`
        <form class="connectors-oauth-card__paste" @submit=${(event: Event) => {
          event.preventDefault();
          const url = (props.connectorRedirectDraft ?? "").trim();
          if (url) props.onSubmitConnectorRedirect?.(active.id, url);
        }}>
          <input
            type="url"
            class="settings-input"
            aria-label=${`Paste redirect URL for ${connector.name}`}
            placeholder="Remote or phone: paste the redirect URL here"
            .value=${live(props.connectorRedirectDraft ?? "")}
            @input=${(event: Event) => props.onConnectorRedirectDraft?.((event.currentTarget as HTMLInputElement).value)}
          />
          <button type="submit" class="btn btn--sm" ?disabled=${!(props.connectorRedirectDraft ?? "").trim()}>Complete sign-in</button>
        </form>
      ` : nothing}
    </div>`;
  })}`;
}

/** What a composer's microphone draws and calls: plain state and callbacks, never the controller itself. */
export type DictationProps = {
  state: {
    phase: "idle" | "requesting" | "recording" | "transcribing" | "error";
    /** The sentence a failure shows; present in the `error` phase. */
    error: string | undefined;
    /** A keyboard toggle started the recording, so pressing again ends it. */
    latched: boolean;
    /** The button can be pressed: it can start a dictation, or end the one in progress. */
    enabled: boolean;
    /** Why the button is disabled, when it is. */
    reason: string | undefined;
  };
  /** The pointer went down on the button. */
  press: () => void;
  /** The pointer came up or was cancelled, wherever it is. */
  release: () => void;
  /** Space or Enter on the button. */
  toggle: () => void;
  /** Escape in the composer: drops the recording and inserts nothing. */
  cancel: () => void;
};

/** A pointer or key gesture that already acted, so the click that follows it does not act a second time. */
const dictateGestures = new WeakMap<object, "pointer" | "key">();

function dictateLabel(phase: DictationProps["state"]["phase"]): string {
  if (phase === "requesting" || phase === "recording") return "Stop dictation";
  return phase === "transcribing" ? "Transcribing" : "Dictate";
}

/** The sentence the composer shows while dictating, or after it failed; empty when there is nothing to say. */
function dictationStatus(state: DictationProps["state"]): string {
  switch (state.phase) {
    case "requesting": return "Opening the microphone…";
    case "recording": return state.latched ? "Recording… press again to transcribe" : "Recording… release to transcribe";
    case "transcribing": return "Transcribing…";
    case "error": return state.error ?? "";
    default: return "";
  }
}

/** The microphone in a composer's action row, drawn the same in the chat and on New Session. Hold it to talk; Space or
 * Enter starts a recording that the next press ends. A disabled microphone says why in HUI's tooltip on its wrapper,
 * because a disabled button receives no pointer events. `locked` is a send or a start in flight. */
export function renderDictateButton(dictation: DictationProps | undefined, locked = false) {
  if (!dictation) return nothing;
  const { state } = dictation;
  const recording = state.phase === "requesting" || state.phase === "recording";
  const disabled = !state.enabled || state.phase === "transcribing" || (locked && !recording);
  const reason = state.enabled ? undefined : state.reason;
  return html`<span class="agent-chat__dictate" data-hui-tooltip=${reason ?? nothing}>
    <button type="button" class="agent-chat__input-btn agent-chat__input-btn--dictate ${recording ? "agent-chat__input-btn--recording" : ""}"
      data-testid="dictate-button" data-state=${state.phase} aria-label=${dictateLabel(state.phase)} ?disabled=${disabled}
      @pointerdown=${(event: PointerEvent) => onDictatePointerDown(dictation, event)}
      @pointerup=${() => dictation.release()}
      @pointercancel=${() => dictation.release()}
      @keydown=${(event: KeyboardEvent) => onDictateKeyDown(dictation, event)}
      @keyup=${onDictateKeyUp}
      @click=${(event: Event) => onDictateClick(dictation, event)}
      @contextmenu=${(event: Event) => event.preventDefault()}>
      ${state.phase === "transcribing" ? html`<span class="btn__spinner"></span>` : micIcon}
    </button>
  </span>`;
}

function onDictatePointerDown(dictation: DictationProps, event: PointerEvent) {
  // A mouse's secondary buttons do nothing; a touch or a pen reports button 0.
  if (event.button !== 0) return;
  const button = event.currentTarget;
  if (button && typeof button === "object") dictateGestures.set(button, "pointer");
  // Capture keeps the hold when the pointer slides off the button, which a thumb on a phone does.
  (button as Partial<HTMLElement> | null)?.setPointerCapture?.(event.pointerId);
  dictation.press();
}

function onDictateKeyDown(dictation: DictationProps, event: KeyboardEvent) {
  if (event.key !== " " && event.key !== "Enter") return;
  event.preventDefault();
  if (event.repeat) return;
  if (event.currentTarget && typeof event.currentTarget === "object") dictateGestures.set(event.currentTarget, "key");
  dictation.toggle();
}

function onDictateKeyUp(event: KeyboardEvent) {
  // Space activates a button on keyup; the keydown already acted.
  if (event.key === " " || event.key === "Enter") event.preventDefault();
}

/** A click after a pointer or key gesture is that gesture's echo. One with neither is assistive technology activating
 * the button, which toggles. */
function onDictateClick(dictation: DictationProps, event: Event) {
  event.preventDefault();
  const button = event.currentTarget;
  if (!button || typeof button !== "object") return;
  const gesture = dictateGestures.get(button);
  dictateGestures.delete(button);
  if (!gesture) dictation.toggle();
}

/** Escape in the composer ends a dictation without inserting anything, before the editor reads the key. */
function dictationEscape(dictation: DictationProps | undefined) {
  return {
    capture: true,
    handleEvent(event: KeyboardEvent) {
      if (!dictation || event.key !== "Escape" || dictation.state.phase === "idle") return;
      event.preventDefault();
      event.stopPropagation();
      dictation.cancel();
    },
  };
}

/** What the composer's live-call button draws and calls: plain state and callbacks, never the controller itself. */
export type LiveVoiceProps = {
  /** No call for this conversation, one being placed, or one to return to. */
  state: "idle" | "starting" | "live";
  /** Why the button cannot start a call here, when it cannot. */
  reason?: string;
  /** Places the call, or returns to the one already up. */
  press: () => void;
};

/**
 * The conversation's live call, in the composer's action row beside the microphone: the primary round button an
 * operator presses to start talking to the conversation hands-free (docs/api.md#post-__huisessionsidlive). It is the
 * same call the bot header's ⋯ menu entry places, so a chat that already has one returns to it instead of forking.
 */
export function renderLiveVoiceButton(liveVoice: LiveVoiceProps | undefined, locked = false) {
  if (!liveVoice) return nothing;
  const live = liveVoice.state === "live";
  const starting = liveVoice.state === "starting";
  const disabled = starting || Boolean(liveVoice.reason) || (locked && !live);
  return html`<span class="agent-chat__live-voice" data-hui-tooltip=${liveVoice.reason ?? nothing}>
    <button type="button" class="agent-chat__input-btn agent-chat__input-btn--live ${live ? "agent-chat__input-btn--live-on" : ""}"
      data-testid="live-voice-button" data-state=${liveVoice.state} aria-label=${live ? "Return to the live call" : "Start a live call"}
      ?disabled=${disabled} @click=${() => liveVoice.press()}>
      ${starting ? html`<span class="btn__spinner"></span>` : liveVoiceIcon}
    </button>
  </span>`;
}

/** The line that says what dictation is doing. It floats above the composer, so neither its text nor its absence moves
 * anything, and it is always drawn so a screen reader hears the first change. */
function renderDictationStatus(dictation: DictationProps | undefined) {
  if (!dictation) return nothing;
  const text = dictationStatus(dictation.state);
  return html`<div class="agent-chat__dictation-status" role="status" data-testid="dictation-status"
    data-tone=${dictation.state.phase === "error" ? "error" : "info"} ?data-empty=${text === ""}>${text}</div>`;
}

function renderAttachments(props: HomeProps) {
  if (props.attachments.length === 0) {
    return nothing;
  }
  return html`<ul class="chat-attachments-preview" aria-label="Attached files" ${observeAttachmentRail()}>
    ${props.attachments.map((item, index) => {
      const preview = attachmentPreview(item);
      return html`<li class="chat-attachment-thumb ${preview ? "" : "chat-attachment-thumb--file"}">
        ${preview
          ? html`<img src=${preview} alt=${item.name} />`
          : html`<span class="chat-attachment-file"><span class="chat-attachment-file__icon" aria-hidden="true">${icons.fileText}</span><span class="chat-attachment-file__body"><span class="chat-attachment-file__name">${item.name}</span><span class="chat-attachment-file__type">File</span></span></span>`}
        <button
          type="button"
          class="chat-attachment-remove"
          aria-label=${`Remove ${item.name}`}
          @click=${() => props.onRemoveAttachment(index)}
        >
          ${icons.close}
        </button>
      </li>`;
    })}
  </ul>`;
}

function voicePhaseLabel(phase: NonNullable<HomeProps["voice"]>["phase"]): string {
  switch (phase) {
    case "starting": return "Connecting…";
    case "listening": return "Listening";
    case "hearing": return "Hearing you";
    case "thinking": return "Working";
    case "preparing": return "Preparing speech";
    case "speaking": return "Speaking";
    case "error": return "Voice error";
    default: return "Voice mode";
  }
}

/** The microphone beside Send when voice mode is off, and the orb, mute and phase when it runs. */
function renderVoiceControls(props: HomeProps) {
  const voice = props.voice;
  if (!voice?.available) return nothing;
  if (!voice.running) {
    return html`<button type="button" class="agent-chat__input-btn voice-mic" aria-label="Turn voice mode on"
      @click=${(event: Event) => { event.stopPropagation(); voice.onToggle(); }}>${icons.voiceMode}</button>`;
  }
  return html`<span class="voice-mode" data-phase=${voice.phase}>
    <button type="button" class="agent-chat__input-btn voice-mute" aria-label=${voice.muted ? "Unmute microphone" : "Mute microphone"}
      aria-pressed=${String(voice.muted)} @click=${(event: Event) => { event.stopPropagation(); voice.onMute(); }}>${voice.muted ? icons.micOff : icons.mic}</button>
    <button type="button" class="voice-orb" data-phase=${voice.phase} data-saying=${voice.saying}
      aria-label=${voice.reading ? "Stop speaking" : "Turn voice mode off"}
      @click=${(event: Event) => { event.stopPropagation(); voice.onToggle(); }}>
      <span class="voice-orb__halo" aria-hidden="true"></span><span class="voice-orb__core" aria-hidden="true"></span>
    </button>
    <span class="voice-phase" role="status" aria-live="polite">${voicePhaseLabel(voice.phase)}</span>
  </span>`;
}

/** What voice mode heard (for a moment) or why it failed, above the composer; errors stay until retried or closed. */
function renderVoiceNotice(props: HomeProps) {
  const voice = props.voice;
  if (!voice || (!voice.running && !voice.error)) return nothing;
  if (voice.error) {
    return html`<div class="chat-composer-neighbor-card voice-notice voice-notice--error" role="alert">
      <span class="chat-composer-neighbor-card__icon" aria-hidden="true">${icons.alertTriangle}</span>
      <span class="voice-notice__text">${voice.error}</span>
      <button type="button" class="btn btn--sm" @click=${voice.onOpenSettings}>Voice settings</button>
    </div>`;
  }
  if (!voice.heard) return nothing;
  return html`<div class="voice-notice voice-notice--heard" role="status" aria-live="polite">
    <span class="voice-notice__label">Heard</span><span class="voice-notice__text">${voice.heard}</span>
  </div>`;
}

function renderComposer(props: HomeProps) {
  // Locked for the whole boot too: a prompt sent while pi is starting is rejected.
  const booting = props.opening || props.session?.status === "starting";
  // Unreachable, the session runs elsewhere: drafting stays open, sending waits.
  const saved = props.connection === "saved" || props.connection === "outdated";
  const savedCopy = props.connection === "saved" && props.savedCopy !== undefined;
  const unreachable = props.session && !saved ? unreachableHost(props.session) : undefined;
  const disconnected = props.connection !== "live" || unreachable !== undefined;
  // One status lane under the composer: a cached copy says the live connection is still being sought, including the
  // scheduled retry, and spins while it does. An outdated page has nothing to retry.
  const connectionStatus = savedCopy
    ? props.connectionNote || "Saved conversation · waiting for the live connection."
    : saved
      ? "Saved conversation · draft preserved. Send waits for a live connection."
      : unreachable
        ?? (props.connection === "reconnecting" ? "Reconnecting…" : props.connection === "stopped" ? props.connectionNote || "Stream stopped." : undefined);
  // A saved copy offers no action it cannot honour; its own live request is retrying.
  const reconnecting = savedCopy || (!saved && (props.session?.status === "reconnecting" || (unreachable === undefined && props.connection === "reconnecting")));
  const reconnect = !saved && props.session?.status === "disconnected";
  // Sending or steering is actionable exactly when the composer holds something to send: text, or an attachment alone.
  const hasContent = promptHasContent(props.draft, props.attachments);
  const showStop = props.streaming && !hasContent;
  const canSend = !booting && !props.sending && !disconnected && hasContent;
  return html`
    <div class="agent-chat__composer-shell" data-testid="chat-composer-shell"
      @dragenter=${onComposerDragEnter}
      @dragleave=${onComposerDragLeave}
      @dragover=${(event: DragEvent) => {
        if (!hasDraggedFiles(event.dataTransfer)) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = props.sending ? "none" : "copy";
      }}
      @drop=${(event: DragEvent) => {
        if (!hasDraggedFiles(event.dataTransfer)) return;
        event.preventDefault();
        const surface = event.currentTarget;
        if (surface instanceof HTMLElement) clearComposerDrag(surface);
        if (!props.sending && event.dataTransfer?.files.length) props.onAddAttachments(Array.from(event.dataTransfer.files));
      }}>
      ${renderConnectorAuthCards(props)}
      ${renderRecoveryBanner(props, booting || disconnected)}
      ${renderRunError(props, booting || disconnected)}
      ${renderSavedNotice(props)}
      ${renderRewriteNotice(props.promptRewrite, { onUndo: props.onUndoPromptRewrite, onRetry: props.onRetryPromptRewrite })}
      ${renderFactorySendNotice(props)}
      ${renderVoiceNotice(props)}
      ${props.session?.interrupted && !booting ? html`
        <div class="agent-chat__interrupted-recovery" role="status">
          <span class="agent-chat__run-status agent-chat__run-status--interrupted">
            ${icons.alertTriangle}<span class="agent-chat__run-status-label">Previous run interrupted</span>
          </span>
          <span class="agent-chat__interrupted-recovery-copy">HUI recovered the transcript, but the runtime stopped before it finished.</span>
          <button type="button" class="btn btn--sm" ?disabled=${props.sending || disconnected} @click=${props.onContinueInterrupted}>Continue run</button>
        </div>
      ` : nothing}
      ${props.session?.status === "starting" && props.transcript.length ? renderStartingSession() : nothing}
      ${renderQueue(props)}
      <form class="agent-chat__input agent-chat__input--chat agent-chat__input--mobile-toolbar ${disconnected ? "agent-chat__input--offline" : ""}"
        data-testid="composer-card"
        @submit=${onPromptSubmit(props)}
        @click=${focusComposerFromSurface}
        @keydown=${dictationEscape(props.dictation)}>
        ${renderDictationStatus(props.dictation)}
        ${renderLocalPathMenu({ ...props.localPathMenu, id: sessionControlId(props, LOCAL_PATH_MENU_ID) })}
        ${renderSlashMenu({ ...props.commandMenu, id: sessionControlId(props, SLASH_MENU_ID) })}
        <div class="agent-chat__composer-lede">${renderAttachments(props)}</div>
        <div class="agent-chat__composer-input-row">
          <div class="agent-chat__composer-combobox" data-composer-editor
            ${ref((element) => {
              if (!(element instanceof HTMLElement)) return;
              const editor = mountComposerEditor(element, composerEditorOptions(props, element, "chat", booting || props.sending));
              syncComposerFocus(editor, props.sending);
            })}></div>
        </div>
        <div class="agent-chat__composer-footer">
          <div class="agent-chat__composer-lead agent-chat__composer-meta">
            ${renderAttachmentPicker(props, booting || props.sending)}
          </div>
          <div class="agent-chat__composer-trail">
            <div class="agent-chat__composer-actions">
              ${renderContextChip(props)}
              ${renderDictateButton(props.dictation, booting || props.sending || disconnected)}
              ${renderRewriteDraftButton(props.promptRewrite, { hasDraft: props.draft.trim() !== "", locked: booting || props.sending || disconnected, onRewrite: props.onRewritePrompt })}
              ${renderVoiceControls(props)}
              ${renderComposerPrimaryAction(props, { showStop, canSend, hasContent, locked: booting || disconnected, disconnected })}
            </div>
          </div>
        </div>
      </form>
      ${connectionStatus === undefined ? nothing : html`<div class="agent-chat__composer-underlaps" data-tone="warn"><div class="agent-chat__composer-status-band" role="status" data-testid="composer-status">
        ${reconnecting ? html`<span class="agent-chat__composer-status-icon" aria-hidden="true"><span class="session-run-spinner"></span></span>` : nothing}
        <span class="agent-chat__composer-status-text">${connectionStatus}</span>
        ${reconnect ? html`<button type="button" class="btn btn--sm reconnect-session" @click=${props.onReconnect}>Reconnect</button>` : nothing}
      </div></div>`}
    </div>
  `;
}

function renderRecoveryBanner(props: HomeProps, blocked: boolean) {
  const recovery = props.recovery;
  if (!recovery || recovery.phase !== "paused" || props.streaming) return nothing;
  const view = recoveryBannerCopy(recovery, props.models, Date.now());
  const act = (request: SessionRecoveryRequest) => props.onRecoveryAction?.(request);
  const splitRef = (ref: string) => {
    const slash = ref.indexOf("/");
    return slash > 0 ? { provider: ref.slice(0, slash), modelId: ref.slice(slash + 1) } : undefined;
  };
  const fallbackTarget = view.fallbackRef ? splitRef(view.fallbackRef) : undefined;
  const switchOptions = props.models
    .filter((entry) => `${entry.provider}/${entry.id}` !== recovery.model)
    .map((entry) => ({ value: `${entry.provider}/${entry.id}`, label: entry.name || `${entry.provider}/${entry.id}` }));
  const disabled = blocked || props.sending;
  return html`<div class="chat-composer-neighbor-card chat-composer-neighbor-card--warning chat-recovery-notice" role="status">
    <span class="chat-composer-neighbor-card__icon" aria-hidden="true">${icons.alertTriangle}</span>
    <div class="chat-recovery-notice__body">
      <div class="chat-recovery-notice__headline">
        <strong>${view.title}</strong>
        <span class="chat-recovery-notice__subtitle">${view.subtitle}</span>
      </div>
      ${recovery.detail ? html`<details class="chat-recovery-notice__details">
        <summary>Details</summary>
        <pre class="chat-error__diagnostic" tabindex="0" aria-label="Recovery details">${recovery.detail}</pre>
      </details>` : nothing}
      <div class="chat-recovery-notice__actions">
        ${recovery.kind === "quota" && fallbackTarget ? html`<button type="button" class="btn btn--primary btn--sm" ?disabled=${disabled}
          @click=${() => act({ action: "switch", ...fallbackTarget })}>Continue with ${view.fallbackLabel}</button>` : nothing}
        <button type="button" class=${`btn btn--sm ${recovery.kind !== "quota" || !fallbackTarget ? "btn--primary" : ""}`} ?disabled=${disabled}
          @click=${() => act({ action: "retry" })}>Retry now</button>
        ${recovery.kind === "quota" && view.canAutoResume ? html`<button type="button" class="btn btn--sm" ?disabled=${disabled}
          @click=${() => act(view.hasAutoResume ? { action: "cancel_auto_resume" } : { action: "auto_resume", ...(recovery.retryAt ? { at: recovery.retryAt } : {}) })}>
          ${view.hasAutoResume ? "Cancel auto-resume" : view.autoResumeLabel}
        </button>` : nothing}
        ${switchOptions.length > 0 ? html`<div class="chat-recovery-notice__picker">${renderPicker({
          label: "Switch model",
          value: null,
          options: switchOptions,
          disabled,
          placement: "top",
          searchable: switchOptions.length > 6,
          searchPlaceholder: "Switch model…",
          onChange: (value) => {
            const target = splitRef(value);
            if (target) act({ action: "switch", ...target });
          },
        })}</div>` : nothing}
        <button type="button" class="btn btn--ghost btn--sm" ?disabled=${disabled}
          @click=${() => act({ action: "dismiss" })}>${recovery.kind === "quota" ? "Dismiss" : "Stop waiting"}</button>
      </div>
    </div>
  </div>`;
}

/** What the composer's one primary slot shows: the run's Stop while there is nothing to send, Send (a turn in flight
 * makes it a Steer) once the composer holds text or a file, and, while the composer is empty and idle, the
 * conversation's live call where this session has one — a disabled Send everywhere else. The slot stays one control
 * wide, so a conversation that can be called never adds a fourth button to the row. */
function renderComposerPrimaryAction(
  props: HomeProps,
  action: { showStop: boolean; hasContent: boolean; canSend: boolean; locked: boolean; disconnected: boolean },
) {
  const send = html`<button type="submit" class="chat-send-btn chat-send-btn--send" ?disabled=${!action.canSend}
    aria-label=${props.streaming ? "Steer message; touch and hold to enqueue" : "Send message"}
    @pointerdown=${beginSendLongPress(props)} @pointerup=${endSendLongPress}
    @pointercancel=${cancelSendLongPress} @pointerleave=${cancelSendLongPress}
    @contextmenu=${(event: Event) => event.preventDefault()}
    @click=${consumeSendLongPress}>
    ${props.sending ? html`<span class="btn__spinner"></span>` : arrowUpIcon}
  </button>`;
  return html`<span class="chat-send-control chat-mobile-primary-action chat-desktop-primary-action" data-testid="composer-primary-action" data-state=${action.showStop ? "stop" : action.hasContent ? "send" : props.liveVoice ? "live" : "idle"}>
    ${action.showStop
      ? html`<button type="button" class="chat-send-btn chat-send-btn--stop" ?disabled=${props.stopping || action.disconnected} @click=${props.onAbort} aria-label="Stop">${props.stopping ? html`<span class="btn__spinner"></span>` : stopIcon}</button>`
      : action.hasContent
        ? send
        : props.liveVoice
          ? renderLiveVoiceButton(props.liveVoice, action.locked)
          : send}
    ${props.streaming && action.hasContent ? html`<div class="chat-send-mode-menu" popover="auto" role="menu" aria-label="Send mode">
      <button type="button" role="menuitem" @click=${enqueueFromSendMenu(props)}>Enqueue</button>
    </div>` : nothing}
  </span>`;
}

/**
 * The Send to Factory notice, drawn among the composer's neighbour cards: what the send is doing, the draft waiting to be
 * confirmed, the lane it started, or the sentence saying why it could not draft one — each with the actions that step
 * offers. Nothing is drawn while no send is under way.
 */
function renderFactorySendNotice(props: HomeProps) {
  const send = props.factorySend;
  if (!send?.enabled || !props.session || props.bot || send.phase === "idle") return nothing;
  const message = send.phase === "drafting"
    ? "Drafting the spec…"
    : send.phase === "ready"
      ? "Draft ready. Review and launch it."
      : send.notice?.message ?? (send.error || "Could not send to Factory.");
  const failed = send.phase === "failed";
  return html`<div class="factory-send-notice" data-testid="send-to-factory-notice" data-phase=${send.phase}
    role=${failed ? "alert" : "status"} aria-live=${failed ? "assertive" : "polite"}>
    <p class="factory-send-notice__text">${message}</p>
    <span class="factory-send-notice__actions">
      ${failed ? html`<button type="button" class="btn btn--sm" data-testid="send-to-factory-retry" @click=${() => send.onRetry()}>Retry</button>` : nothing}
      ${send.phase === "ready" || send.phase === "launched"
        ? html`<button type="button" class="btn btn--sm" data-testid="send-to-factory-undo" @click=${() => send.onUndo()}>${send.notice?.undoLabel ?? "Undo"}</button>`
        : nothing}
      ${send.phase === "launched" || failed
        ? html`<button type="button" class="btn btn--sm" data-testid="send-to-factory-dismiss" @click=${() => send.onDismissNotice()}>${send.notice?.dismissLabel ?? "Dismiss"}</button>`
        : nothing}
    </span>
  </div>`;
}

function renderRunError(props: HomeProps, blocked: boolean) {
  const error = props.runError;
  if (!error || props.streaming || props.recovery?.phase === "paused") return nothing;
  const copy = renderCopy(props, error.detail, "run-error", "Copy error");
  return html`<div class="chat-composer-neighbor-card chat-composer-neighbor-card--danger chat-error chat-run-error-notice" role="alert">
    <span class="chat-composer-neighbor-card__icon" aria-hidden="true">${icons.alertTriangle}</span>
    ${error.multiline
      ? html`<details class="chat-error__content">
          <summary class="chat-error__summary">
            <strong>${error.summary}</strong>
            <span>Details</span>
            <span class="chat-error__chevron" aria-hidden="true">${chevronDownIcon}</span>
          </summary>
          <pre class="chat-error__diagnostic" tabindex="0" aria-label="Error details">${error.detail}</pre>
        </details>`
      : html`<span class="chat-error__content"><strong>${error.summary}</strong></span>`}
    <span class="chat-run-error-notice__actions">
      ${copy}
      <button type="button" class="btn btn--sm chat-run-error-notice__continue" ?disabled=${blocked || props.sending} @click=${props.onContinueAfterError}>Continue</button>
      <button type="button" class="chat-error__dismiss" aria-label="Dismiss error" title="Dismiss error" @click=${props.onDismissRunError}>${icons.close}</button>
    </span>
  </div>`;
}

/** The time a saved copy was taken; today's copies leave out the date. */
function savedCopyTime(savedAt: number): string {
  const at = new Date(savedAt);
  return at.toLocaleString([], at.toDateString() === new Date().toDateString()
    ? { hour: "numeric", minute: "2-digit" }
    : { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

/** The offline reading copy's own note: when it was saved, how much of it, and what to do about an old build. */
function renderSavedNotice(props: HomeProps) {
  if (!(props.savedCopy || props.connection === "saved" || props.connection === "outdated")) return nothing;
  const detail = props.savedCopy
    ? props.savedCopy.truncated ? "Only recent messages are saved." : "Message text is saved on this device."
    : props.connectionNote;
  const outdatedNote = props.savedCopy && props.connection === "outdated" ? props.connectionNote : "";
  return html`<div class="chat-composer-neighbor-card chat-composer-neighbor-card--info chat-saved-copy-notice" role="status">
    <span class="chat-composer-neighbor-card__icon" aria-hidden="true">${icons.eye}</span>
    <span class="chat-composer-neighbor-card__copy">
      ${props.savedCopy ? html`<strong>Saved conversation · ${savedCopyTime(props.savedCopy.savedAt)}</strong>` : nothing}
      ${detail ? html`<span>${detail}</span>` : nothing}
      ${outdatedNote ? html`<span>${outdatedNote}</span>` : nothing}
    </span>
    ${props.connection === "outdated" || (props.savedCopy && props.onForgetSaved) ? html`<span class="chat-composer-neighbor-card__actions">
      ${props.connection === "outdated" ? html`<button type="button" class="btn btn--sm" @click=${() => window.location.reload()}>Reload HUI</button>` : nothing}
      ${props.savedCopy && props.onForgetSaved ? html`<button type="button" class="btn btn--sm" @click=${props.onForgetSaved}>Forget saved conversations</button>` : nothing}
    </span>` : nothing}
  </div>`;
}

/** `provider/id`, which is how a model is addressed everywhere else. */
function modelValue(model: RuntimeModel): string {
  return model.provider ? `${model.provider}/${model.id}` : model.id;
}

/** Composer pickers share one popover lane, so a trigger closes its sibling first. The chat header's model chip shares
 * its lane with the Run status popover, which is dismissed the same way. */
function prepareComposerPicker(event: Event) {
  const trigger = event.currentTarget;
  if (!(trigger instanceof HTMLElement)) return;
  const details = trigger.closest("details");
  if (!(details instanceof HTMLDetailsElement)) return;
  const lane = details.closest(".agent-chat__input, .chat-pane__header-actions");
  lane?.querySelectorAll<HTMLDetailsElement>("details[open]")
    .forEach((candidate) => {
      if (candidate !== details) candidate.open = false;
    });
  // Run status is a Web Awesome popover in the header's one lane: a picker opening there closes it, and its own trigger
  // closes these (views/chat/run-status.ts).
  lane?.querySelector<HTMLElement & { hide?: () => void }>(".chat-run-status__popover")?.hide?.();
}

/** WA uses a fixed floating host; native details needs the same viewport anchoring. A picker in the chat header opens
 * below its trigger, where the transcript is; one in a composer opens above it, clear of the keyboard. */
function positionComposerPicker(event: Event) {
  const picker = event.currentTarget;
  if (!(picker instanceof HTMLDetailsElement)) return;
  positionNativePicker(picker, picker.closest(".chat-pane__header-actions") ? "below" : "above");
}

/** The side a picker opens on: its preferred side while that has room for a menu, else whichever side has more. */
export function pickerSide(preferred: "above" | "below", spaceAbove: number, spaceBelow: number): "above" | "below" {
  const preferredSpace = preferred === "above" ? spaceAbove : spaceBelow;
  const otherSpace = preferred === "above" ? spaceBelow : spaceAbove;
  if (preferredSpace >= 80 || preferredSpace >= otherSpace) return preferred;
  return preferred === "above" ? "below" : "above";
}

const composerPickerLifecycles = new WeakMap<HTMLDetailsElement, () => void>();

/** Track only an open picker: native resize can precede the composer's relayout by a frame. */
export function positionNativePicker(picker: HTMLDetailsElement, preferred: "above" | "below" = "above") {
  const trigger = picker.querySelector<HTMLElement>("summary");
  const menu = picker.querySelector<HTMLElement>(".chat-controls__inline-select-menu, .agent-chat__attach-popup, .context-usage__popover");
  if (!trigger || !menu) return;
  if (!picker.open || !picker.isConnected) {
    composerPickerLifecycles.get(picker)?.();
    menu.hidePopover?.();
    return;
  }
  if (composerPickerLifecycles.has(picker)) return;
  const viewport = window.visualViewport;
  // The element's own handler closes the picker while focus sits inside it; when focus has left the `<details>` and the
  // popover is still open, the document is the only place left to hear the Escape that closes it.
  const doc = typeof document === "undefined" ? null : document;
  let frame = 0;
  const setStyle = (name: string, value: string) => {
    if (menu.style.getPropertyValue(name) !== value) menu.style.setProperty(name, value);
  };
  // Capture on the document, so this press is taken before `hui-app`'s bubble-phase Escape fallback: otherwise the
  // press that closes an outside-focus picker also reaches the global handler and aborts a streaming turn.
  const onKeydown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !picker.open) return;
    const active = doc?.activeElement ?? null;
    if (active && picker.contains(active)) return;
    event.preventDefault();
    event.stopPropagation();
    picker.open = false;
    trigger.focus();
  };
  const stop = () => {
    window.cancelAnimationFrame(frame);
    window.removeEventListener("resize", schedule);
    window.removeEventListener("scroll", schedule, true);
    viewport?.removeEventListener("resize", schedule);
    viewport?.removeEventListener("scroll", schedule);
    doc?.removeEventListener("keydown", onKeydown, true);
    composerPickerLifecycles.delete(picker);
    menu.hidePopover?.();
  };
  const schedule = () => {
    if (!frame) frame = window.requestAnimationFrame(update);
  };
  const update = () => {
    frame = 0;
    if (!picker.open || !picker.isConnected) { stop(); return; }
    const rect = trigger.getBoundingClientRect();
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const right = left + (viewport?.width ?? window.innerWidth);
    const bottom = top + (viewport?.height ?? window.innerHeight);
    const above = Math.max(top + 12, Math.min(rect.top - 8, bottom - 12));
    const below = Math.min(bottom - 12, Math.max(top + 12, rect.bottom + 8));
    const aboveHeight = Math.max(0, above - top - 12);
    const belowHeight = Math.max(0, bottom - 12 - below);
    const opensAbove = pickerSide(preferred, aboveHeight, belowHeight) === "above";
    setStyle("--auto-size-available-height", `${opensAbove ? aboveHeight : belowHeight}px`);
    setStyle("max-width", `${Math.max(0, right - left - 24)}px`);
    const size = menu.getBoundingClientRect();
    setStyle("left", `${Math.max(left + 12, Math.min(rect.right - size.width, right - size.width - 12))}px`);
    setStyle("top", `${opensAbove ? Math.max(top + 12, above - size.height) : below}px`);
    // A keyboard can move the anchor without another viewport event. Read once per open frame;
    // unchanged frames write nothing, and closing/removing the picker cancels the lane entirely.
    schedule();
  };
  composerPickerLifecycles.set(picker, stop);
  setStyle("position", "fixed");
  setStyle("right", "auto");
  setStyle("bottom", "auto");
  menu.showPopover?.();
  window.addEventListener("resize", schedule);
  window.addEventListener("scroll", schedule, true);
  viewport?.addEventListener("resize", schedule);
  viewport?.addEventListener("scroll", schedule);
  doc?.addEventListener("keydown", onKeydown, true);
  update();
}

function closeComposerPicker(event: KeyboardEvent) {
  const details = event.currentTarget;
  if (!(details instanceof HTMLDetailsElement) || !details.open) return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    const options = Array.from(details.querySelectorAll<HTMLButtonElement>("button:not(:disabled):not([hidden])"));
    if (!options.length) return;
    event.preventDefault();
    const index = options.indexOf(document.activeElement as HTMLButtonElement);
    options[(index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length]?.focus();
    return;
  }
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  details.open = false;
  details.querySelector<HTMLElement>("summary")?.focus();
}

/** The latest request's own speed and timings, inside the context popover: the decode rate and time to first token the
 * composer's old chip read, then the prefill, cache and token detail HUI measured behind them. */
function renderModelMetricSection(metric: ModelMetric | undefined) {
  if (!metric) return nothing;
  return html`<div class="context-usage__section-label">Last model request</div>
    <dl class="chat-metrics__stats">
      <div><dt>Speed</dt><dd>${metricRate(metric.tokensPerSecond)}</dd></div>
      <div><dt>TTFT</dt><dd>${metricSeconds(metric.ttftMs)}</dd></div>
      <div><dt>Prefill</dt><dd>${metricPrefillRate(metric)}</dd></div>
      <div><dt>Cache</dt><dd>${metricCache(metric)}</dd></div>
      <div><dt>Tokens</dt><dd>${metricCount(metric.inputTokens)} in / ${metricCount(metric.outputTokens)} out</dd></div>
      <div><dt>Duration</dt><dd>${metricSeconds(metric.durationMs)}</dd></div>
      <div><dt>Status</dt><dd>${metric.status === "error" ? "Error" : "OK"}</dd></div>
    </dl>
    <p class="chat-metrics__note">Measured by HUI from request start to first token and completion. The prompt rate includes queue and prefill, so it is an estimate; decode divides output tokens by the generation span; cache is the cache-read share of the prompt tokens the provider reported.</p>`;
}

/** What a session's ledger total reads: no recorded call is said, not counted as a zero. A worker older than the
 * `reported` field sends a total without it; that total still carries what its calls spent. */
function sessionTotalText(total: NonNullable<RuntimeUsage["sessionTotal"]>): string {
  if (total.reported === false) return "No calls recorded yet";
  return `${compactTokens(total.tokens)} tokens · ${total.usd === null ? "unpriced" : `$${total.usd.toFixed(2)}`}`;
}

/** A cost in dollars, to the two decimals the readouts show. */
const dollars = (usd: number) => usd.toFixed(2);

/** The markup of the context window's cell field, built once per usage object: a render that only redraws streamed
 * text reuses the string instead of reconciling 216 cell nodes, and a cache hit never even allocates the cells. Every
 * interpolated value is a schema part id or a numeric index from `lib/context-window.ts`, never user text. */
const contextFieldCache = new WeakMap<RuntimeUsage, string>();
function contextWindowField(usage: RuntimeUsage | undefined, rows: readonly ContextBreakdownRow[], total: number | null, windowTokens: number): string {
  if (!usage) return "";
  const cached = contextFieldCache.get(usage);
  if (cached !== undefined) return cached;
  const cells = contextWindowCells(rows, total ?? 0, windowTokens);
  const field = cells.length === 0
    ? ""
    : `<div class="context-window__field" data-testid="context-window-field" aria-hidden="true">${cells.map((cell) => `<span class="context-window__cell context-window__cell--${cell.part}"${cell.part === "used" || cell.part === "empty" ? "" : ` data-part="${cell.part}"`} data-testid="context-window-cell" style="--cell-index: ${cell.index}"></span>`).join("")}</div>`;
  contextFieldCache.set(usage, field);
  return field;
}

/** What the context popover draws. `onCompact` is absent while the session is busy; `compactable` is false for a
 * bot's permanent chat, whose memory summarizes older messages itself. */
type ContextPickerProps = {
  usage: RuntimeUsage | undefined;
  currentModel: RuntimeModel | undefined;
  compaction: RuntimeCompaction | undefined;
  onCompact?: () => void;
  compactable?: boolean;
  botCost?: HomeProps["botCost"];
  modelMetric?: ModelMetric;
};

/** The context picker: the ring, then HUI's Context Window card (`lib/context-window.ts`) with the window's field,
 * occupancy figure, estimated split, remaining-space caption and Compact now, then the latest request's measurement and
 * the spend sections. */
function renderContextPicker({ usage, currentModel, compaction, onCompact, compactable = true, botCost, modelMetric }: ContextPickerProps) {
  const percent = usage?.percent;
  const knownPercent = typeof percent === "number" && Number.isFinite(percent) ? percent : null;
  const windowTokens = usage?.contextWindow ?? 0;
  const reported = usage?.contextTokens ?? null;
  const total = typeof reported === "number" && Number.isFinite(reported) ? reported : null;
  // One occupancy percent agrees everywhere it is read: the runtime's own when it reported one, else derived from the
  // measured total, and rounded once so the pill, the sentence, the ring, the level and the caption say one figure.
  const occupancyPercent = total === null ? null : knownPercent ?? (windowTokens > 0 ? Math.min(100, (total / windowTokens) * 100) : null);
  const roundedPercent = occupancyPercent === null ? null : Math.round(occupancyPercent);
  const level = contextWindowLevel(roundedPercent);
  const label = roundedPercent === null
    ? (usage?.contextWindow ? `Context window: ${compactTokens(usage.contextWindow)} · usage unavailable` : "Context usage unavailable")
    : `Context window: ${roundedPercent}% used`;
  const circumference = 2 * Math.PI * 6.5;
  // The dial warns from 80% and turns to the danger ink at 95%, mixing between them as the ring fills.
  const warningMix = Math.min(1, Math.max(0, ((roundedPercent ?? 0) - CONTEXT_WINDOW_WARN * 100) / ((CONTEXT_WINDOW_FULL - CONTEXT_WINDOW_WARN) * 100)));
  const color = level === "full" ? "var(--danger)" : level === "warn" ? `color-mix(in srgb, var(--warn) ${(1 - warningMix) * 100}%, var(--danger))` : "var(--muted)";
  // A split fits the occupancy the runtime reported: with no total there is nothing to fit it to, so no rows.
  const breakdown = total === null ? [] : contextBreakdown(usage?.breakdown ?? [], total, windowTokens);
  const fieldHtml = contextWindowField(usage, breakdown, total, windowTokens);
  const compacting = compaction?.status === "running";
  const totalValue = total === null ? "—" : compactTokens(total);
  const totalUnit = windowTokens > 0 ? `of ${compactTokens(windowTokens)} tokens` : "usage unavailable";
  const percentText = roundedPercent === null ? "—" : `${roundedPercent}%`;
  // One sentence for assistive tech carries what the decorative figure and rolling rows draw: a percent is only said
  // when it is known or derived, so an unknown one never reads as zero.
  const sentence = total !== null
    ? `${compactTokens(total)} of ${compactTokens(windowTokens)} tokens used${roundedPercent === null ? "" : `, ${roundedPercent} percent`}`
    : usage ? "Context occupancy unavailable" : "Context usage unavailable";
  const caption = compacting ? "Compacting…" : !usage ? "" : total === null ? "Occupancy unavailable" : contextWindowRemaining(roundedPercent, total, windowTokens);
  return html`<div class="context-usage" data-level=${level} style=${`--ctx-color: ${color}`}><details class="chat-controls__context-picker" @keydown=${closeComposerPicker} @toggle=${positionComposerPicker}>
    <summary class="context-ring" aria-label=${label} data-hui-tooltip=${label} @click=${prepareComposerPicker}>
      <svg class="context-ring__dial" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><circle class="context-ring__track" cx="8" cy="8" r="6.5" /><circle class="context-ring__fill" cx="8" cy="8" r="6.5" stroke-dasharray=${circumference.toFixed(2)} stroke-dashoffset=${(circumference * (1 - Math.min(100, Math.max(0, roundedPercent ?? 0)) / 100)).toFixed(2)} /></svg>
    </summary>
    <section class="context-usage__popover chat-composer__context-popover" popover="manual" aria-label="Context usage">
      <div class="context-window${compacting ? " context-window--compacting" : ""}" role="group" aria-label="Context window" data-level=${level}>
        <div class="context-window__head">
          <span class="context-window__title">Context window</span>
          ${currentModel ? html`<span class="context-window__model">${renderProviderIcon(currentModel.provider, true)}<span class="context-window__model-name">${currentModel.name}</span></span>` : nothing}
        </div>
        <div class="context-window__figure" data-testid="context-window-figure" aria-hidden="true">
          <div class="context-window__roll">
            <span class="context-window__roll-row context-window__roll-row--total"><span class="context-window__roll-value">${totalValue}</span><span class="context-window__roll-unit">${totalUnit}</span></span>
            ${breakdown.map((row) => html`<span class="context-window__roll-row" data-part=${row.id}><span class="context-window__roll-value">${compactTokens(row.tokens)}</span><span class="context-window__roll-unit">${row.label}</span></span>`)}
          </div>
          <span class="context-window__percent" data-testid="context-window-percent">${percentText}</span>
        </div>
        <span class="sr-only">${sentence}</span>
        ${fieldHtml ? unsafeHTML(fieldHtml) : nothing}
        ${breakdown.length ? html`<ul class="context-usage__breakdown">${breakdown.map((row) => html`<li class="context-usage__part context-usage__part--${row.id}" data-part=${row.id} data-testid="context-window-row"><span class="context-usage__dot"></span><span class="context-usage__part-label">${row.label}</span>${row.detail ? html`<span class="context-usage__part-detail">${row.detail}</span>` : nothing}<span class="context-usage__part-tokens">${compactTokens(row.tokens)}</span><span class="context-usage__part-percent">${contextWindowPartShare(row.tokens, windowTokens)}%</span></li>`)}</ul>
          <p class="context-usage__note">Category breakdown is estimated</p>` : nothing}
        <div class="context-window__tray">
          <div class="context-window__caption" aria-live="polite">
            <span class="context-window__caption-line context-window__caption-line--summary" data-testid="context-window-remaining">${caption}</span>
            ${breakdown.map((row) => html`<span class="context-window__caption-line" data-part=${row.id} aria-hidden="true">${`${row.label} · ${contextWindowPartShare(row.tokens, windowTokens)}% of the window`}</span>`)}
          </div>
          ${compactable ? html`<button type="button" class="btn btn--ghost btn--sm context-usage__compact" ?disabled=${!onCompact}
            @click=${(event: Event) => {
              // The button disables itself once the compaction starts, which would drop focus to the body and take the
              // `<details>` Escape handler with it; the summary keeps focus inside the picker.
              (event.currentTarget as HTMLElement | null)?.closest("details")?.querySelector<HTMLElement>("summary")?.focus();
              onCompact?.();
            }}>Compact now</button>` : nothing}
        </div>
      </div>
      ${renderModelMetricSection(modelMetric)}
      ${!usage ? html`<p>The runtime has not reported usage for this session yet.</p>` : usage.sessionTotal || botCost ? nothing : html`
        <div class="context-usage__section-label">Latest run tokens</div>
        <dl class="context-usage__stats"><div><dt>Input</dt><dd>${compactTokens(usage.inputTokens)}</dd></div><div><dt>Output</dt><dd>${compactTokens(usage.outputTokens)}</dd></div><div><dt>Est. cost</dt><dd>${usage.costUsd === null ? "Unavailable" : html`$<hui-count .value=${usage.costUsd} .format=${dollars}>${dollars(usage.costUsd)}</hui-count>`}</dd></div></dl>`}
      ${botCost ? html`<div class="context-usage__section-label">Bot cost</div>
        <dl class="context-usage__stats"><div><dt>${botCost.remote ? "Kept on" : botCost.reading ? "Reading" : botCost.unavailable ? "Could not read" : botCost.subagents ? (botCost.subagents === 1 ? "Includes one subagent" : `Includes ${botCost.subagents} subagents`) : "Chat, subagents and memory"}</dt><dd>${botCost.remote ?? (botCost.reading ? "cost…" : botCost.unavailable ? "Unavailable" : botCost.usd === null || (botCost.usd === undefined && !botCost.memory) ? "Not reported" : `$${((botCost.usd ?? 0) + (botCost.memory ?? 0)).toFixed(2)}`)}</dd></div></dl>` : nothing}
      ${usage?.sessionTotal && !botCost ? html`<div class="context-usage__section-label">Session total</div>
        <dl class="context-usage__stats"><div><dt>All model calls</dt><dd>${sessionTotalText(usage.sessionTotal)}</dd></div><div><dt>Checked</dt><dd>${relativeTime(usage.sessionTotal.asOf)}</dd></div></dl>` : nothing}
      ${usage?.sessionCost ? html`<div class="context-usage__section-label">Session cost</div>
        <dl class="context-usage__stats"><div><dt>${usage.sessionCost.source}</dt><dd>$<hui-count .value=${usage.sessionCost.usd} .format=${dollars}>${dollars(usage.sessionCost.usd)}</hui-count></dd></div><div><dt>Checked</dt><dd>${relativeTime(usage.sessionCost.asOf)}</dd></div></dl>` : nothing}
    </section>
  </details></div>`;
}

/** A model picker's pane: the providers, one provider's models, or a search's matches across every provider. */
export type ModelPickerView = { step: "providers" | "models" | "search"; provider: string };

/** The pane a picker shows: a query searches every provider's models, an empty one keeps the provider the operator
 * drilled into, and no provider at all is the list of providers. */
export function modelPickerView(query: string, provider: string): ModelPickerView {
  return query.trim() ? { step: "search", provider } : provider ? { step: "models", provider } : { step: "providers", provider: "" };
}

/** The pane a picker opens on: the one provider's models when there is nothing to choose between, else the providers. */
export function modelPickerOpeningView(providers: readonly string[]): ModelPickerView {
  return providers.length === 1 ? { step: "models", provider: providers[0]! } : { step: "providers", provider: "" };
}

/** One row's place in a pane, as the picker's DOM holds it: the provider it belongs to and the words it searches on. */
export type ModelRowView = { provider: string; search: string };

/** Whether a row is drawn in a pane: the models pane shows the provider the operator drilled into, and a search shows
 * every provider's matches. */
export function modelPickerShows(row: ModelRowView, query: string, view: ModelPickerView): boolean {
  return view.step === "search"
    ? matchesModelSearch(row.search, query)
    : view.step === "models" && row.provider === view.provider;
}

/** The provider row a pane was drilled into: where the models pane reads its header and its count from. */
function providerRow(menu: HTMLElement, provider: string): HTMLElement | undefined {
  return [...menu.querySelectorAll<HTMLElement>("[data-model-picker-provider]")]
    .find((row) => row.dataset["modelPickerProvider"] === provider);
}

/**
 * Paints a picker's panes, header and rows from its search box and the provider it browses. Every path that changes what
 * the open popover shows — an open, a provider, the back control, a keystroke, a streamed re-render — ends here, so the
 * step has one owner. That state lives on the menu element, which Lit keeps across renders: browsing or typing then
 * survives the re-render a selection or a streamed frame causes.
 */
function syncModelPicker(menu: HTMLElement, query: string): void {
  // A streamed frame re-renders the chip and its menu too, and a picker nobody has opened reads nothing: no pane, row or
  // header is queried until the toggle that opens it repaints them, which is the one path that can show them (Lit's
  // render keeps the rows they held, and `openModelPicker` reads the search back out of the box it cleared).
  if (menu.closest("details")?.open !== true) return;
  const view = modelPickerView(query, menu.dataset["stepProvider"] ?? "");
  menu.dataset["modelStep"] = view.step;
  menu.dataset["stepProvider"] = view.provider;
  const providers = menu.querySelector<HTMLElement>("[data-model-step-panel=providers]");
  if (providers) providers.hidden = view.step !== "providers";
  const models = menu.querySelector<HTMLElement>("[data-model-step-panel=models]");
  if (models) models.hidden = view.step === "providers";
  const head = menu.querySelector<HTMLElement>("[data-model-picker-head]");
  if (head) head.hidden = view.step !== "models";
  const headLabel = menu.querySelector<HTMLElement>("[data-model-picker-head-label]");
  if (headLabel) headLabel.textContent = providerRow(menu, view.provider)?.dataset["modelPickerLabel"] ?? view.provider;
  let shown = 0;
  for (const row of menu.querySelectorAll<HTMLElement>("[data-model-provider]")) {
    const visible = modelPickerShows({ provider: row.dataset["modelProvider"] ?? "", search: row.dataset["modelSearch"] ?? "" }, query, view);
    row.hidden = !visible;
    if (visible) shown += 1;
  }
  const empty = menu.querySelector<HTMLElement>("[data-model-picker-empty]");
  if (empty) empty.hidden = view.step !== "search" || shown > 0;
}

/** Typing searches every provider's models; clearing the box returns to the provider list or the models it was showing. */
function searchModelPicker(event: Event) {
  const input = event.currentTarget;
  if (!(input instanceof HTMLInputElement)) return;
  const menu = input.closest<HTMLElement>(".chat-pane__model-menu");
  if (menu) syncModelPicker(menu, input.value);
}

/** A provider row opens that provider's models in place: the popover stays open, one click from any of its models. */
function browseProviderModels(event: Event) {
  const row = event.currentTarget;
  if (!(row instanceof HTMLElement)) return;
  const menu = row.closest<HTMLElement>(".chat-pane__model-menu");
  if (!menu) return;
  menu.dataset["stepProvider"] = row.dataset["modelPickerProvider"] ?? "";
  syncModelPicker(menu, "");
}

/** The models pane's back control returns to the provider list. */
function backToProviders(event: Event) {
  const button = event.currentTarget;
  if (!(button instanceof HTMLElement)) return;
  const menu = button.closest<HTMLElement>(".chat-pane__model-menu");
  if (!menu) return;
  menu.dataset["stepProvider"] = "";
  syncModelPicker(menu, "");
}

/** A picker opens clean — its search cleared and its first pane showing — and is placed under its trigger in the chat
 * header or above it in a composer, where the keyboard sits. */
function openModelPicker(event: Event) {
  const picker = event.currentTarget;
  if (!(picker instanceof HTMLDetailsElement)) return;
  const menu = picker.querySelector<HTMLElement>(".chat-pane__model-menu");
  if (menu && picker.open) {
    const search = menu.querySelector<HTMLInputElement>(".chat-controls__model-search");
    if (search) search.value = "";
    const providers = [...menu.querySelectorAll<HTMLElement>("[data-model-provider]")].map((row) => row.dataset["modelProvider"] ?? "");
    menu.dataset["stepProvider"] = modelPickerOpeningView([...new Set(providers)]).provider;
    syncModelPicker(menu, "");
  }
  positionComposerPicker(event);
}

type ModelPickerOptions = {
  models: readonly RuntimeModel[];
  current: RuntimeModel | undefined;
  /** Not connected: the models are drawn but cannot be taken. */
  disabled: boolean;
  onSelect: (provider: string, modelId: string) => void;
  /** The reasoning controls, drawn below the list in the same popover so Effort and Speed stay one click from the chip
   * that names the model. */
  reasoning: EffortPanelOptions;
};

function renderModelPicker(options: ModelPickerOptions) {
  const current = options.current;
  const catalog = options.models.length > 0;
  const groups = groupModelsByProvider(options.models);
  const selected = current ? modelValue(current) : "";
  const currentGroup = groups.find((group) => group.provider === current?.provider);
  const triggerName = current ? formatModelDisplayName(current, currentGroup ? { providerLabel: currentGroup.label } : {}) : "Select model";
  const reasoning = options.reasoning;
  const effort = effortState(reasoning.level, reasoning.levels);
  const effortWord = effortLevelLabel(reasoning.level, reasoning.levels, reasoning.unset);
  const fast = Boolean(reasoning.fast?.on);
  // The chip names the model and the level it runs at, so a screen reader hears both without opening anything; a
  // catalog PI never reported is said here too, since the model then cannot be switched.
  const modelText = `Model: ${triggerName}${catalog ? "" : ". No model catalog available"}`;
  const mode = reasoning.autonomy?.mode;
  const label = `${modelText} · Thinking: ${effortWord}${fast ? ", fast" : ""}${mode && mode !== "off" ? `, ${AUTONOMY_WORDS[mode]}` : ""}`;
  return html`<details class="chat-controls__inline-select chat-controls__model-picker" data-testid="model-picker" @keydown=${closeComposerPicker} @toggle=${openModelPicker}>
    <summary class="chat-controls__inline-select-trigger chat-controls__model-trigger" aria-label=${label} data-testid="model-picker-trigger" @click=${prepareComposerPicker}>
      ${current ? renderProviderIcon(current.provider, true) : nothing}
      <span class="chat-controls__inline-select-label">${triggerName}</span>
      ${effort ? html`<span class="chat-pane__model-effort" aria-hidden="true">${renderEffortGauge(effort, fast)}<span class="chat-pane__model-effort-word">${effortWord}</span></span>` : nothing}
      <span class="chat-controls__inline-select-chevron" aria-hidden="true">${chevronDownIcon}</span>
    </summary>
    <div class="chat-controls__inline-select-menu chat-controls__model-menu chat-pane__model-menu" popover="manual" data-testid="model-picker-popover"
      ${ref((element) => {
        if (!(element instanceof HTMLElement) || element.closest("details")?.open !== true) return;
        // A re-render may have drawn rows the last pane never saw: the state on the element paints them. A closed picker
        // returns before it reads a single element, and the toggle that opens it paints the panes it shows.
        syncModelPicker(element, element.querySelector<HTMLInputElement>(".chat-controls__model-search")?.value ?? "");
      })}>
      ${catalog ? html`<div class="chat-controls__model-search-wrap">${icons.search}<input class="chat-controls__model-search" type="search" placeholder="Search models" aria-label="Search models"
        @input=${searchModelPicker}
        @keydown=${(event: KeyboardEvent) => { if (event.key === "Enter") event.preventDefault(); }} /></div>
      <div class="chat-pane__model-browse">
        <div class="chat-pane__model-step" data-model-step-panel=providers>
          <div class="chat-controls__inline-select-section-label chat-pane__model-section">Providers</div>
          <div class="chat-controls__model-options" role="listbox" aria-label="Providers">
            ${groups.map((group) => html`<button type="button"
              class="chat-controls__inline-select-option chat-controls__model-option chat-pane__model-provider-option"
              role="option" aria-selected=${String(group.provider === current?.provider)}
              data-model-picker-provider=${group.provider} data-model-picker-label=${group.label}
              ?disabled=${options.disabled}
              @click=${browseProviderModels}><span class="chat-controls__model-option-provider">${renderProviderIcon(group.provider)}</span><span class="chat-controls__model-option-copy"><span class="chat-controls__model-option-title"><span class="chat-controls__model-option-name">${group.label}</span><span class="chat-pane__model-provider-count">${group.models.length} ${group.models.length === 1 ? "model" : "models"}</span></span></span><span class="chat-controls__model-option-action">${group.provider === current?.provider ? html`<span class="chat-controls__inline-select-check">${checkIcon}</span>` : html`<span class="chat-pane__model-chevron" aria-hidden="true">${icons.chevron}</span>`}</span></button>`)}
          </div>
        </div>
        <div class="chat-pane__model-step" data-model-step-panel=models>
          <div class="chat-pane__model-head" data-model-picker-head>
            ${groups.length > 1 ? html`<button type="button" class="chat-pane__model-back" data-model-picker-back aria-label="Back to providers" @click=${backToProviders}>${icons.arrowLeft}<span>Providers</span></button>` : nothing}
            <span class="chat-pane__model-head-label" data-model-picker-head-label></span>
          </div>
          <div class="chat-controls__model-options" role="listbox" aria-label="Model">
            ${groups.flatMap((group) => group.models.map((model) => html`<button type="button"
              class="chat-controls__inline-select-option chat-controls__model-option ${selected && selected === modelValue(model) ? "chat-controls__inline-select-option--selected" : ""}"
              role="option" aria-selected=${String(Boolean(selected && selected === modelValue(model)))}
              data-model-search=${modelSearchText(model)} data-model-provider=${model.provider}
              ?disabled=${options.disabled}
              @click=${(event: Event) => {
                options.onSelect(model.provider, model.id);
                (event.currentTarget as HTMLElement).closest("details")?.removeAttribute("open");
              }}><span class="chat-controls__model-option-provider">${renderProviderIcon(model.provider)}</span><span class="chat-controls__model-option-copy"><span class="chat-controls__model-option-title"><span class="chat-controls__model-option-name">${formatModelDisplayName(model, { providerLabel: group.label })}</span><span class="chat-controls__model-option-meta">${group.label}</span></span></span><span class="chat-controls__model-option-action"><span class="chat-controls__inline-select-check">${selected && selected === modelValue(model) ? checkIcon : nothing}</span></span></button>`))}
          </div>
          <p class="chat-pane__model-empty" data-model-picker-empty hidden>No model matches that search.</p>
        </div>
      </div>` : html`<p class="chat-pane__model-empty">PI has not reported a model catalog</p>`}
      <section class="chat-pane__model-reasoning" aria-label="Reasoning">${renderEffortPanelBody(reasoning)}</section>
    </div>
  </details>`;
}

const QUEUE_DRAG_MIME = "application/x-hui-queued-message";
function renderQueue(props: HomeProps) {
  const editable = props.queue.items ?? [];
  const rows = queueRows(props.queue);
  // Durable withdraws a steered message with the turn it waits on, so they are sent again as one prompt. A runtime
  // that keeps its queue through Stop already delivers them with its next run.
  const steersNow = props.session?.tool === "durable" && props.queue.steering.length > 0;
  if (!rows.length) return nothing;
  return html`<section
    class="chat-queue"
    role="status"
    aria-live="polite"
    aria-atomic="false"
    aria-label="Queued messages"
  >
    ${steersNow ? html`<div class="chat-queue__send-now">
      <button class="chat-queue__action chat-queue__steer" type="button"
        title="Stops this turn and sends every steered message now"
        ?disabled=${props.sending} @click=${props.onQueueSteerNow}>${icons.zap}<span>Send now</span></button>
    </div>` : nothing}
    <div class="chat-queue__scroll" data-scrollable=${rows.length > 3 ? "true" : "false"}
      data-at-start="true" data-at-end=${rows.length > 3 ? "false" : "true"}
      @scroll=${(event: Event) => {
        const scroll = event.currentTarget;
        if (!(scroll instanceof HTMLElement)) return;
        scroll.dataset.atStart = String(scroll.scrollTop <= 1);
        scroll.dataset.atEnd = String(scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 1);
      }}>
      ${rows.map((row, index) => {
        const editing = row.editable && row.id === props.queueEditingId;
        const movable = row.editable && editable.length > 1 && !props.queueEditingId;
        const editableIndex = row.editable ? editable.findIndex((item) => item.id === row.id) : -1;
        return html`<div
          class="chat-queue__item chat-queue__item--no-avatar ${editing ? "chat-queue__item--editing" : ""}"
          data-chat-queue-item=${row.id || `runtime-${index}`}
          @dblclick=${row.editable && !props.queueEditingId ? () => props.onQueueEdit(row.id) : nothing}
          @dragover=${movable ? (event: DragEvent) => {
            if (!event.dataTransfer?.types.includes(QUEUE_DRAG_MIME)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            (event.currentTarget as HTMLElement).classList.add("chat-queue__item--drop-target");
          } : nothing}
          @dragleave=${movable ? (event: DragEvent) => (event.currentTarget as HTMLElement).classList.remove("chat-queue__item--drop-target") : nothing}
          @drop=${movable ? (event: DragEvent) => {
            const target = event.currentTarget as HTMLElement;
            target.classList.remove("chat-queue__item--drop-target");
            const itemId = event.dataTransfer?.getData(QUEUE_DRAG_MIME);
            if (!itemId || itemId === row.id) return;
            event.preventDefault();
            props.onQueueMove(itemId, editableIndex);
          } : nothing}
        >
          ${movable ? html`<button class="chat-queue__leading chat-queue__grip" type="button" draggable="true"
            aria-label="Reorder queued message" aria-keyshortcuts="ArrowUp ArrowDown"
            @dragstart=${(event: DragEvent) => {
              event.dataTransfer?.setData(QUEUE_DRAG_MIME, row.id);
              if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
            }}
            @keydown=${(event: KeyboardEvent) => {
              const delta = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
              if (!delta) return;
              event.preventDefault();
              props.onQueueMove(row.id, editableIndex + delta);
            }}>
            <span class="chat-queue__grip-state chat-queue__grip-state--idle" aria-hidden="true">${queueIcon}</span>
            <span class="chat-queue__grip-state chat-queue__grip-state--active" aria-hidden="true">${gripIcon}</span>
          </button>` : html`<span class="chat-queue__leading chat-queue__icon" aria-hidden="true">${queueIcon}</span>`}
          <div class="chat-queue__copy">${row.attachments.length ? html`<div class="chat-queue__attachments" role="list" aria-label="Attachments" ${observeAttachmentRail()}>${row.attachments.map((attachment) => html`<span class="chat-queue__attachment" role="listitem" aria-label=${`${attachment.name}, ${attachment.kind}`} title=${attachment.name}><span class="chat-queue__attachment-icon" aria-hidden="true">${attachment.kind === "image" ? icons.image : icons.fileText}</span><span class="chat-queue__attachment-name">${attachment.name}</span></span>`)}</div>` : nothing}${editing ? html`<textarea class="chat-queue__edit-input" rows="1"
            ${ref((element) => mountEditorAtEnd(element, props.queueEditingText))}
            aria-label="Edit queued message"
            @input=${(event: Event) => props.onQueueEditChange((event.currentTarget as HTMLTextAreaElement).value)}
            @keydown=${(event: KeyboardEvent) => {
              if (event.isComposing) return;
              if (event.key === "Escape") {
                event.preventDefault();
                props.onQueueEditCancel();
              } else if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                props.onQueueEditSubmit();
              }
            }}></textarea>` : html`<span class="chat-queue__text" title=${row.text}>${row.text}</span><span class="chat-queue__badge">${row.label}</span>`}</div>
          <span class="chat-queue__actions">
            ${row.editable && props.streaming && !compactionBlocks(props.compaction) && !editing ? html`<button class="chat-queue__action chat-queue__steer" type="button" aria-label="Steer queued message" @click=${() => props.onQueueSteer(row.id)}>${icons.arrowUp}<span>Steer</span></button>` : nothing}
            ${editing ? html`<button class="chat-queue__edit-submit" type="button" aria-label="Save queued message" @click=${props.onQueueEditSubmit}>${icons.check}</button><button class="chat-queue__edit-cancel" type="button" aria-label="Cancel edit" @click=${props.onQueueEditCancel}>${icons.close}</button>` : nothing}
            ${row.editable && !editing ? html`<button class="chat-queue__remove" type="button" aria-label="Remove queued message" @click=${() => props.onQueueRemove(row.id)}>${icons.trash}</button><button class="chat-queue__more" type="button" aria-label="Edit queued message" @click=${() => props.onQueueEdit(row.id)}>${icons.moreHorizontal}</button>` : nothing}
          </span>
        </div>`;
      })}
    </div>
  </section>`;
}

function selectQuestionOption(form: HTMLFormElement, value: string) {
  const answer = form.elements.namedItem("answer");
  if (!(answer instanceof HTMLInputElement)) return;
  answer.value = value;
  for (const option of form.querySelectorAll<HTMLElement>("[data-question-choice]")) {
    const selected = option.dataset.questionChoice === value;
    option.classList.toggle("chat-question-panel__option--selected", selected);
    if (option.getAttribute("role") === "radio") {
      option.setAttribute("aria-checked", String(selected));
      option.tabIndex = selected ? 0 : -1;
    }
    const marker = option.querySelector<HTMLElement>(".chat-question-panel__option-marker");
    if (marker) marker.textContent = selected && value !== "__custom__" ? "✓" : "";
  }
}

function renderQuestion(props: HomeProps) {
  const question = props.question;
  // An answered questionnaire stays for its fold, which is why it is looked up apart from the question in front.
  const questionnaire = question?.method === "questionnaire" ? question
    : question === undefined && props.resolvedQuestion?.method === "questionnaire" ? props.resolvedQuestion
      : undefined;
  if (questionnaire) {
    // Its previews' code blocks copy and wrap as the transcript's do.
    return html`<div class="chat-question-dock" aria-live="polite">
      <hui-questionnaire-card .prompt=${questionnaire} .onAnswer=${props.onAnswerQuestion}
        .resolved=${question === undefined} .idPrefix=${sessionControlId(props, "questionnaire")}></hui-questionnaire-card>
    </div>`;
  }
  if (!question) return nothing;
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const field = form.elements.namedItem("answer");
    let value = field instanceof RadioNodeList
      ? field.value
      : field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
        ? field.value
        : "";
    if (question.method === "select" && value === "__custom__") {
      const custom = form.elements.namedItem("custom-answer");
      value = custom instanceof HTMLInputElement ? custom.value.trim() : "";
      if (!value) {
        if (custom instanceof HTMLInputElement) custom.focus();
        return;
      }
    }
    if (!value) return;
    props.onAnswerQuestion(question.method === "confirm" ? { confirmed: value === "true" } : { value });
  };
  const choices = question.method === "confirm"
    ? ["Confirm", "Decline"]
    : question.options ?? [];
  const secret = question.method === "secret";
  const titleId = sessionControlId(props, "question-title");
  const reasonId = sessionControlId(props, "question-reason");
  return html`<div class="chat-question-dock" aria-live="polite">
    <form class="session-question-card chat-question-panel" data-testid="question-card" aria-labelledby=${titleId} @submit=${submit}
      @keydown=${(event: KeyboardEvent) => {
        if (event.key === "Escape") {
          // Consumed either way, or the page's Escape would stop the run. Password
          // managers close their menus over a secret's field with it, so only
          // Cancel ends a secret request.
          event.preventDefault();
          if (!secret) props.onAnswerQuestion({ cancelled: true });
          return;
        }
        const target = event.target;
        if (!(target instanceof HTMLElement) || target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.type !== "hidden")) {
          return;
        }
        const form = event.currentTarget as HTMLFormElement;
        const options = [...form.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
        if (["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"].includes(event.key) && options.length) {
          event.preventDefault();
          const current = options.findIndex((option) => option === target);
          const direction = ["ArrowDown", "ArrowRight"].includes(event.key) ? 1 : -1;
          const option = options[(current + direction + options.length) % options.length];
          option?.click();
          option?.focus();
          return;
        }
        const number = Number(event.key);
        if (number >= 1 && number <= choices.length + (question.method === "select" ? 1 : 0)) {
          const option = form.querySelector<HTMLElement>(`[data-number="${number}"]`);
          if (option) {
            event.preventDefault();
            if (option instanceof HTMLButtonElement) { option.click(); option.focus(); }
            else option.querySelector<HTMLInputElement>("input")?.focus();
          }
        }
      }}>
      <header class="chat-question-panel__topline"><strong class="chat-question-panel__title">${secret ? "Secret" : "Question"}</strong><span class="chat-question-panel__progress">1/1</span></header>
      <div class="chat-question-panel__heading"><span id=${titleId} class="chat-question-panel__prompt">${question.title || "pi needs your input"}${question.message && !secret ? ` — ${question.message}` : ""}</span></div>
      ${secret ? html`<div class="chat-question-panel__store"><div id=${reasonId}>${question.message}</div><div class="chat-question-panel__store-entry">Kept out of the conversation: the agent gets a temporary file, never the value.</div></div>` : nothing}
      ${question.method === "select" || question.method === "confirm"
        ? html`<input type="hidden" name="answer" value="" /><div class="chat-question-panel__options" role="radiogroup" aria-label=${question.title}>
            ${choices.map((option, index) => html`<button type="button" class="chat-question-panel__option" role="radio" aria-checked="false" tabindex=${index === 0 ? "0" : "-1"} data-number=${String(index + 1)} data-question-choice=${question.method === "confirm" ? String(index === 0) : option}
              @click=${(event: Event) => { const button = event.currentTarget as HTMLButtonElement; if (button.form) selectQuestionOption(button.form, button.dataset.questionChoice ?? ""); }}>
              <span class="chat-question-panel__option-marker" aria-hidden="true"></span>
              <span class="chat-question-panel__option-copy"><strong>${option}</strong></span><kbd>${index + 1}</kbd>
            </button>`)}
            ${question.method === "select" ? html`<label class="chat-question-panel__option chat-question-panel__option--other" data-question-choice="__custom__" data-number=${String(choices.length + 1)}>
              <span class="chat-question-panel__option-marker" aria-hidden="true"></span>
              <input type="text" name="custom-answer" class="chat-question-panel__other" placeholder="Type your own answer here" aria-label="Custom answer"
                @focus=${(event: Event) => { const field = event.currentTarget as HTMLInputElement; if (field.form) selectQuestionOption(field.form, "__custom__"); }} />
              <kbd>${choices.length + 1}</kbd>
            </label>` : nothing}
          </div>`
        : question.method === "editor"
          ? html`<label class="field"><span>Answer</span><textarea class="input" name="answer" aria-label="Answer" rows="6" placeholder=${question.placeholder ?? ""} .value=${question.prefill ?? question.value ?? ""}></textarea></label>`
          : secret
            // A one-time code to browsers, so they do not offer to save it as this site's password.
            ? html`<label class="field"><span>Value</span><input class="input" type="password" name="answer" autocomplete="one-time-code" aria-describedby=${reasonId} /></label>`
            : html`<label class="field"><span>Answer</span><input class="input" name="answer" autocomplete="off" aria-label="Answer" placeholder=${question.placeholder ?? ""} .value=${question.value ?? ""} /></label>`}
      <footer class="chat-question-panel__footer"><button type="button" class="btn btn--sm chat-question-panel__skip" @click=${() => props.onAnswerQuestion({ cancelled: true })}>${secret ? "Cancel" : "Skip"}</button><button type="submit" class="btn btn--sm primary">Submit</button></footer>
    </form>
  </div>`;
}

/** Mirrors the Control UI header rename: a single inline title field that
 * commits on Enter or blur and cancels on Escape. Group membership is not part
 * of a rename; it moves through the sidebar menu or drag and drop. */
function renderSessionEditor(props: HomeProps, session: SessionView) {
  const commit = (input: HTMLInputElement) => {
    const nextTitle = input.value.trim();
    if (nextTitle) props.onRename(nextTitle);
    else props.onCancelRename();
  };
  return html`<div class="transcript__identity chat-pane__crumbs">
    <input
      class="chat-pane__session-title-input"
      name="title"
      type="text"
      aria-label="Session name"
      placeholder="Session name"
      .value=${session.title}
      @keydown=${(event: KeyboardEvent) => {
        if (event.key === "Enter") {
          event.preventDefault();
          if (event.currentTarget instanceof HTMLInputElement) commit(event.currentTarget);
        } else if (event.key === "Escape") {
          event.preventDefault();
          props.onCancelRename();
        }
      }}
      @blur=${(event: FocusEvent) => {
        if (event.currentTarget instanceof HTMLInputElement) commit(event.currentTarget);
      }}
    />
  </div>`;
}

function renderDeleteConfirmation(props: HomeProps, session: SessionView) {
  if (!props.confirmingDelete) return nothing;
  const titleId = sessionControlId(props, "delete-session-title");
  return html`<dialog
    class="hui-modal-dialog delete-session-dialog"
    aria-labelledby=${titleId}
    @cancel=${(event: Event) => {
      event.preventDefault();
      props.onCancelDelete();
    }}
    @keydown=${(event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        props.onCancelDelete();
      }
    }}
  >
    <div class="exec-approval-card">
      <div class="exec-approval-header"><div>
        <div class="exec-approval-title" id=${titleId}>Remove ${session.title} from HUI?</div>
        <div class="exec-approval-sub">HUI will remove this session and all its subagents, including nested subagents, and stop their runtimes. Their PI transcripts remain on disk and are not deleted.</div>
      </div></div>
      <div class="exec-approval-actions">
        <button type="button" class="btn danger" @click=${props.onConfirmDelete}>Remove from HUI</button>
        <button type="button" class="btn delete-session-cancel" autofocus @click=${props.onCancelDelete}>Cancel</button>
      </div>
    </div>
  </dialog>`;
}

/** What a bot's face shows in its open chat: its session's status refined by the live turn (a running tool, a question, a
 * failed run) and its memory. */
function botFaceState(props: HomeProps): BotFaceState {
  return chatFaceState({
    status: props.session?.status ?? "idle",
    streaming: props.streaming,
    question: Boolean(props.question),
    memoryWaiting: Boolean(props.bot?.bot.memory?.waiting),
    toolRunning: props.streaming && hasRunningTool(props.transcript),
    failed: Boolean(props.runError),
  });
}

/** A bot's chat names the bot, its role, the worker it runs on and, last, whether it is summarizing memory. */
function renderBotIdentity(bot: HomeBot, session: SessionView, face: BotFaceState) {
  // The roster's precedence: a question or a failure outranks the memory, which outranks the ordinary status.
  const activity = botActivity({ status: session.status, memory: bot.bot.memory, unread: false });
  const status = activity === "summarizing" ? "Summarizing memory…" : sessionStatusLabel(session);
  const worker = bot.bot.worker;
  return html`<div class="transcript__identity chat-pane__crumbs bot-chat-identity">
    ${renderBotAvatar(bot.bot, "md", { state: face })}
    <h2 class="transcript__title chat-pane__session-title" title=${bot.bot.name}>${bot.bot.name}</h2>
    <span class="transcript__meta" title=${worker ? `${worker.name}:${session.cwd}` : session.cwd}>${bot.bot.title ? `${bot.bot.title} · ` : ""}${worker
      ? html`<span class="bot-chat-identity__machine" title=${`Runs on ${worker.name}`}><span class="sr-only">on </span>${icons.globe}<span>${worker.name}</span></span> · `
      : nothing}${renderSessionStatus(status)}</span>
  </div>`;
}

function renderSessionStatus(status: string) {
  return html`<span role="status" aria-label=${`Session status: ${status}`}>${status}</span>`;
}

/** The bot that started this session, when the roster still holds it: a small face and "Started by <name>", leading to
 * that bot's chat. A session with no creator, or one whose bot is gone, draws no chip at all. */
function renderCreatorChip(props: HomeProps, session: SessionView) {
  const createdBy = session.createdBy;
  const open = props.onOpenBot;
  const bot = createdBy && open ? props.bots?.find((candidate) => candidate.id === createdBy.id) : undefined;
  if (!bot || !open) return nothing;
  return html`<a
    class="chat-pane__creator"
    data-testid="chat-pane-creator"
    href=${navigationPath({ kind: "bot", id: bot.id })}
    aria-label=${`Started by ${bot.name}`}
    @click=${(event: MouseEvent) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      open(bot.id);
    }}
  ><span class="chat-pane__creator-face" aria-hidden="true">${renderBotAvatar(bot, "sm")}</span><span class="chat-pane__creator-label"><span class="chat-pane__creator-prefix">Started by </span><span class="chat-pane__creator-name">${bot.name}</span></span></a>`;
}

/** The open chat's title, or a phone's panel chooser where that stands, with the creator chip on the same line: the
 * title keeps its ellipsis and the chip keeps a fixed slot. */
function renderTitleLine(props: HomeProps, session: SessionView) {
  const title = props.panelPicker ?? html`<h2 class="transcript__title chat-pane__session-title" data-testid="session-title" title=${session.title}>${session.title}</h2>`;
  const creator = renderCreatorChip(props, session);
  return creator === nothing ? title : html`<div class="chat-pane__title-line">${title}${creator}</div>`;
}

/** How the chip names the mode it runs in: the operator reads the same words the control offers. */
const AUTONOMY_WORDS: Record<AutonomousMode, string> = { off: "", autonomous: "autonomous" };

/** The chat header's Model·Reasoning chip: the way into the model list and, in the same popover, the Effort, Speed and
 * Autonomy controls. It left the composer's bottom bar, which now holds attach, the context ring, dictate and one
 * primary action, while the model and its reasoning stay one click away and the header says what the conversation runs
 * on. */
function renderModelChip(props: HomeProps) {
  const live = props.connection === "live";
  return html`<div class="chat-pane__model-chip" data-testid="chat-model-chip">
    ${renderModelPicker({
      models: props.models,
      current: props.currentModel,
      disabled: !live,
      onSelect: props.onSelectModel,
      reasoning: {
        label: "Thinking",
        level: props.thinking,
        levels: props.currentModel?.thinkingLevels,
        disabled: !live || props.opening,
        onSelect: props.onSelectThinking,
        ...(props.fast !== undefined && props.currentModel?.fast ? { fast: { on: props.fast, onSelect: props.onSelectFast } } : {}),
        ...(props.autonomousMode === undefined ? {} : { autonomy: { mode: props.autonomousMode, onSelect: props.onSelectAutonomous, disabled: props.streaming } }),
      },
    })}
  </div>`;
}

/** The composer's context ring, just before the microphone: HUI's Context Window card (its field, occupancy figure,
 * estimated split, room left and Compact now), the latest request's own speed and timings, and the spend. It is a
 * composer picker, so its popover opens above the bar rather than below its trigger. */
function renderContextChip(props: HomeProps) {
  return html`<div class="agent-chat__composer-context" data-testid="chat-context-chip">
    ${renderContextPicker({
      usage: props.usage,
      currentModel: props.currentModel,
      compaction: props.compaction,
      onCompact: props.connection !== "live" || props.streaming || props.compaction?.status === "running" ? undefined : props.onCompact,
      compactable: !props.session?.bot,
      botCost: props.botCost,
      modelMetric: props.modelMetric,
    })}
  </div>`;
}

/** Suggested tasks sit at the transcript's live edge, so the header's flag is
 * the way back to them once they scroll out of sight. */
function renderSuggestedTasksToggle(props: HomeProps) {
  const count = props.taskSuggestions?.suggestions.length ?? 0;
  if (!count) return nothing;
  const label = `${count} suggested ${count === 1 ? "task" : "tasks"}`;
  return html`<button type="button" class="btn btn--ghost btn--icon chat-icon-btn chat-suggestions-toggle" aria-label=${label} data-hui-tooltip=${label} @click=${props.onScrollToBottom}>${huiIcons.flag}<span class="chat-suggestions-toggle__badge" aria-hidden="true">${count}</span></button>`;
}

function renderHeader(props: HomeProps, session: SessionView) {
  return html`    <header class="transcript__head chat-pane__header" tabindex="-1" data-testid="chat-header" draggable=${props.paneMovable ? "true" : "false"}>
      <div class="chat-pane__header-leading">
        ${props.mobileNavLayout ? html`<button
          class="btn btn--ghost btn--icon chat-icon-btn chat-pane__nav-toggle"
          type="button"
          aria-label="Open navigation"
          aria-controls="primary-navigation-drawer"
          aria-expanded="false"
          @click=${(event: Event) => {
            // Navigation leads the row and dismisses Run status in the same tap.
            dismissRunStatusPanel(sessionControlId(props, "run-status"));
            toggleNavigationDrawer(event);
          }}
        >${icons.menu}</button>` : nothing}
        ${renderPaneMoveHandle(props.paneMovable)}
        ${props.renaming ? renderSessionEditor(props, session) : props.bot ? renderBotIdentity(props.bot, session, botFaceState(props)) : html`<div class="transcript__identity chat-pane__crumbs ${props.panelPicker ? "chat-pane__crumbs--picker" : ""}">
          <span class="session-row__dot" data-status=${session.status} aria-hidden="true"></span>
          ${renderTitleLine(props, session)}
          <span class="transcript__meta" title=${session.cwd}>
            ${session.parentId ? "Subagent" : session.tool}${session.worker ? ` on ${session.worker.name}` : ""} · ${sessionGroupLabel(session.group)} · ${renderSessionStatus(props.savedCopy ? "Saved copy" : sessionStatusLabel(session))}
          </span>
        </div>`}
        ${session.parentId ? html`<button
          type="button"
          class="btn btn--ghost btn--sm session-history-action"
          aria-label="Open parent"
          title="Open parent"
          @click=${() => props.onSelectSubagent(session.parentId!)}
        ><span class="session-history-action__icon">${icons.arrowLeft}</span><span class="session-history-action__label">Open parent</span></button>` : nothing}
      </div>
      <div class="chat-pane__header-trailing">
        <div class="chat-pane__actions chat-pane__header-actions">
          ${renderSuggestedTasksToggle(props)}
          ${renderModelChip(props)}
          ${props.bot ? nothing : renderRunStatus({
            id: sessionControlId(props, "run-status"),
            session,
            loading: props.opening || session.status === "starting",
            subagents: props.subagents,
            ...(props.watchers ? { watchers: props.watchers } : {}),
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
            childSessions: props.childSessions,
            panelOpen: props.runStatusPanelOpen,
            onPanelOpenChange: props.onRunStatusPanelOpenChange,
          })}
          ${props.bot ? html`<button type="button" class="btn btn--ghost btn--icon chat-icon-btn bot-panel-toggle"
            aria-label=${props.bot.panelOpen ? "Hide the bot panel" : "Show the bot panel"} title="Bot panel"
            aria-expanded=${String(props.bot.panelOpen)} aria-controls=${props.bot.panelOpen ? props.bot.panelId : nothing}
            @click=${props.bot.onTogglePanel}>${icons.panelRightOpen}${!props.bot.panelOpen && props.bot.indicator
              ? html`<span class="bot-panel-toggle__dot" data-tone=${props.bot.indicator} aria-hidden="true"></span>` : nothing}</button>` : nothing}
          ${session.tool === "pi" ? html`<button type="button" class="btn btn--ghost btn--sm session-history-action" ?disabled=${props.connection !== "live" || props.opening || props.streaming || props.continuing || props.transcript.length === 0} @click=${props.onContinue} aria-label="Continue without a prompt">
            <span class="session-history-action__icon">${continueIcon}</span><span class="session-history-action__label">${props.continuing ? "Continuing…" : "Continue"}</span>
          </button>` : nothing}
          ${props.onClosePane ? html`
            <button
              type="button"
              class="btn btn--ghost btn--icon chat-icon-btn chat-pane__close-pane"
              aria-label="Close session pane"
              title="Close session pane"
              @click=${props.onClosePane}
            >${icons.close}</button>
          ` : nothing}
        </div>
      </div>
    </header>
    ${renderDeleteConfirmation(props, session)}
  `;
}

const projections = new WeakMap<readonly TranscriptItem[], readonly ChatProjectionRow[]>();

function projectedRows(transcript: readonly TranscriptItem[]): readonly ChatProjectionRow[] {
  let rows = projections.get(transcript);
  if (!rows) projections.set(transcript, rows = projectChatTranscript(transcript.filter((item) => item.kind !== "tool" || item.name !== "progress_card")));
  return rows;
}

function renderTranscript(props: HomeProps, session: SessionView) {
  const rows = projectedRows(props.transcript);
  const start = transcriptWindowStart(rows.length, props.transcriptWindowStart);
  const loadingConversation = props.opening || session.status === "starting";
  const markers = loadingConversation ? [] : conversationMarkers(rows);
  const reveal = (messageId: string) => {
    const row = rowOfMessage(rows, messageId);
    return row >= 0 && row < start ? props.onShowEarlier(row) : undefined;
  };
  return html`
    ${renderHeader(props, session)}
    <section class="card chat">
      <div class="chat-workbench">
        <div class="chat-workbench__main">
          <div class="chat-split-container">
            <div class="chat-main">
              <div class="chat-main__conversation-column">
                ${props.powerNotice ? renderPowerNotice({ ...props.powerNotice, inert: false }) : nothing}
                ${session.status === "error" && !props.worktreeError
                  ? html`<div class="chat-error" role="alert"><div class="chat-error__content">The runtime could not start.</div><button type="button" class="btn btn--sm retry-session" @click=${props.onRetry}>Retry session</button></div>`
                  : nothing}
                <div class="chat-main__conversation">
                  ${stickyPrompt({ prompts: markers.filter((marker) => marker.role === "user"), onNavigate: props.onTranscriptNavigate })}
                  <div class="chat-thread chat-thread--direct" role="log" aria-live="off" aria-relevant="additions" tabindex="0" data-testid="transcript" data-window-start=${start}
                    @scroll=${(event: Event) => props.onTranscriptScroll(event.currentTarget as HTMLElement)}>
                    ${positionRail({ sessionId: session.id, markers, onNavigate: props.onTranscriptNavigate, onReveal: reveal })}
                    <div class="chat-thread-inner" data-hui-session=${session.id} data-hui-files-session=${props.fileLinks ? session.id : nothing} ${markdownBlocks()}>${renderTranscriptBody(props, rows, start)}${renderQuestion(props)}${props.taskSuggestions ? renderTaskSuggestions(props.taskSuggestions) : nothing}</div>
                  </div>
                </div>
                <div class="chat-scroll-to-bottom-wrap"><button type="button" class="chat-scroll-to-bottom" data-visible=${String(props.showScrollToBottom)} ?inert=${!props.showScrollToBottom} aria-hidden=${String(!props.showScrollToBottom)} @click=${props.onScrollToBottom} aria-label="Scroll to latest">${icons.arrowDown}</button></div>
                ${renderComposer(props)}
              </div>
            </div>
            ${props.sideChatRail ? html`<hui-side-chat-view class="chat-session-rail" rail role="complementary" aria-label="Side chat" .sessionId=${session.id}></hui-side-chat-view>` : nothing}
          </div>
        </div>
      </div>
    </section>
  `;
}

export function renderHome(props: HomeProps) {
  return props.session
    ? renderTranscript(props, props.session)
    : renderNewSession(props);
}

/** The routed New Session capability uses the same registry-backed form as Home. */
export function renderNewSession(props: HomeProps) {
  return html`<section class="new-session-page">
    <div class="new-session-page__scroll">${renderLaunchForm({ ...props, session: undefined })}</div>
  </section>`;
}
