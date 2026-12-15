/**
 * `ComposerController` owns the open conversation's composer outside `hui-app.ts`: its draft and attachments, kept
 * per session through `lib/composer/drafts.ts`, with the sessions that hold a draft (the sidebar's pencil); the slash
 * command menu and the commands it lists; local path and bot mention completion; sending a prompt, a steer, a
 * follow-up or a composer command (`/clear`, `/reload`, `/compact`, `/btw` with its side chat view), with the first prompt
 * of a launched session held until it is idle; stopping a turn, compacting, rewinding to a message, the Fork dialog's
 * target, answering a question and holding the answered questionnaire on screen for its fold, and requesting a fresh
 * progress card; the rewrite of the draft through the gateway's
 * utility model, with the Undo that puts its exact bytes back; and the session's message queue, with the edit of one queued message and the
 * requests that edit, remove, move and steer queued messages, or send the steered ones now. The shell reads its
 * props, hands it the queue from the conversation's snapshots and events, and points it at the mounted rich editor
 * (`lib/composer/editor.ts`), whose control is where a completion reads and writes the draft.
 */
import type { LitElement, ReactiveControllerHost } from "lit";
import { abortSession, answerQuestion as answerQuestionRequest, askSideQuestion, cancelCompaction, clearSession, compactSession, continueSession, followUpSession, loadCommands, mutateQueuedMessage, reloadSession, recomputeSessionProgress, rewindSession, sendPrompt, sendQueuedSteersNow, setSessionGoal, steerSession, type Attachment, type PromptMode, type QuestionResponse, type QueueSnapshot, type RewindTarget, type RuntimeCommand, type RuntimeQuestion, type SessionSnapshot, type SessionStatus, type SessionView, type TranscriptAttachment } from "../api/sessions.ts";
import { readTranscriptAttachments } from "../api/attachments.ts";
import { loadLocalPathSuggestions } from "../api/local-paths.ts";
import { improvePrompt } from "../api/prompt.ts";
import type { ForkTarget } from "../components/fork-dialog.ts";
import type { PromptRewriteProps } from "../components/rewrite-draft-button.ts";
import { attachmentPreview, attachmentRefusal, readAttachment, validateAttachmentTotal, type AttachmentRefusalOptions } from "../lib/attachments.ts";
import type { BotView } from "../lib/bots/bots.ts";
import { listComposerDraftSessionIds, mayUseComposerDraftKey, mergeComposerDraft, NEW_SESSION_DRAFT_KEY, readComposerDraft, sessionDraftKey, sessionIdFromDraftKey, writeComposerDraft, type ComposerDraft } from "../lib/composer/drafts.ts";
import { SendRequests } from "../lib/composer/send-requests.ts";
import { markdownToSlack, slackToMarkdown } from "../lib/composer/slack-markdown.ts";
import { EMPTY_QUEUE, promptHasContent, streamingAfterSubmission } from "../lib/composer/state.ts";
import { botMentionSuggestions, completeLocalPath, type LocalPathQuery, type LocalPathSuggestion } from "../lib/local-paths.ts";
import { isSelectedSession, shouldFlushLaunchPrompt, type NoteLevel } from "../lib/session/ui-state.ts";
import { prefersReducedMotion } from "../lib/motion.ts";
import { clearSideChat, settleSideChat, startSideChat } from "../lib/session/side-chat-store.ts";
import { completeCommandReference, composerCommands, composerSendAction, filterSlashCommands, GOAL_USAGE, parseGoalCommand, slashCommandQuery, type CommandQuery, type ComposerCommand } from "../lib/composer/slash-commands.ts";
import type { ComposerEditor } from "../lib/composer/editor.ts";
import { appendPendingUser, dropDuplicateSend, failPendingUser, localTranscriptId, settlePendingUser } from "../lib/transcript-state.ts";
import type { GoalPanelState, HomeProps } from "../views/home.ts";
import type { ConversationController } from "./conversation-controller.ts";

/** The goal editor starts closed; the Run status popover reads it. */
const CLOSED_GOAL_PANEL: GoalPanelState = { editing: false, error: "" };

/** How long an answered questionnaire stays for its fold. It outlasts the card's own 300ms fold, so the card is never
 * cut off mid-animation, and the answer is already sent while it plays. */
export const RESOLVED_QUESTION_HOLD_MS = 340;

type ComposerDeps = {
  conversation: ConversationController;
  showNote: (message: string, level?: NoteLevel) => void;
  handleUpdateCommand: (text: string, attachments: readonly Attachment[]) => boolean;
  embeddedPane: () => boolean;
  draftChanged: (sessionId: string, hasDraft: boolean) => void;
  composerSession: () => SessionView | undefined;
  draftCommands: () => readonly RuntimeCommand[];
  defaultCwd: () => string | undefined;
  mentionable: () => readonly BotView[];
  /** The mounted rich editor of the composer this draft belongs to, when it is on screen. */
  editor: () => ComposerEditor | null;
  launching: () => boolean;
};

type ComposerHost = ReactiveControllerHost & Pick<LitElement, "renderRoot">;

export class ComposerController {
  /** The composer's live text, deliberately not rendered from: a keystroke only
   * changes what its own editor already shows, so typing must not re-render the
   * transcript behind it. Code-owned changes go through `setDraft`, which does. */
  draft = "";
  /** Picked but not yet sent; cleared on send and on switching session. */
  attachments: readonly Attachment[] = [];
  draftSessionIds: ReadonlySet<string> = new Set();
  draftKey = NEW_SESSION_DRAFT_KEY;
  draftLoad = 0;
  draftEdit = 0;
  draftHydrated = false;
  pendingCommandBrowse = false;
  commands: readonly RuntimeCommand[] = [];
  commandsLoading = false;
  commandsError = "";
  slashQuery: CommandQuery | null = null;
  slashActiveIndex = 0;
  localPathQuery: LocalPathQuery | null = null;
  localPaths: readonly LocalPathSuggestion[] = [];
  localPathsLoading = false;
  localPathsError = "";
  localPathActiveIndex = 0;
  queue: QueueSnapshot = EMPTY_QUEUE;
  queueEditingId = "";
  queueEditingText = "";
  sending = false;
  rewindPending = false;
  /** The Fork from here dialog: the session and reply it forks from. While it is open, the chat's fork buttons rest. */
  forkTarget: ForkTarget | undefined;
  /** First prompt composed on New Session, released only after PI reports idle. */
  pendingLaunchPrompt = "";
  pendingLaunchAttachments: readonly Attachment[] = [];
  /** A `/goal` objective composed on New Session: the goal starts once the session it started is idle. */
  pendingLaunchGoal = "";
  readonly #host: ComposerHost;
  readonly #deps: ComposerDeps;
  readonly #conversation: ConversationController;
  /** Request ids for composer sends, so resending one the gateway already took never runs it twice. */
  readonly #sendRequests = new SendRequests();
  #draftIndicatorRevision = 0;
  #commandsLoaded = false;
  #progressRefreshRequest = 0;
  progressRefresh: HomeProps["progressRefresh"] = { pending: false, error: undefined };
  #commandsRequest = 0;
  #localPathsRequest = 0;
  #localPathCwd = "";
  /** What the composer's rewrite is doing, drawn by `components/rewrite-draft-button.ts`. */
  promptRewrite: PromptRewriteProps = { phase: "idle" };
  /** The rewrite request in flight, as its id and the abort that withdraws it: a reply that arrives after the draft
   * moved is dropped, and a session switch or an unmount cancels the call itself. */
  #rewriteRequest = 0;
  #rewriteAbort: AbortController | undefined;
  /** The draft's text before the rewrite that landed, kept byte-exact for Undo with the key it belonged to. */
  #rewriteUndo: { text: string; key: string } | undefined;
  /** Set while HUI writes a rewrite into the editor itself: that write fires the editor's own onChange, which would
   * otherwise read as the operator typing and take away the card the write just set. */
  #rewriteApplying = false;
  /** The questionnaire the operator answered, on screen until its fold ends: the dock draws it while `question` is
   * already clear, so the working indicator and the waiting badge come back at once. It belongs to the session it was
   * asked in, which is why that session's id is kept beside it. */
  #resolvingQuestion: RuntimeQuestion | undefined;
  #resolvedSessionId: string | undefined;
  #resolvedHold: ReturnType<typeof setTimeout> | undefined;

  constructor(host: ComposerHost, deps: ComposerDeps) {
    this.#host = host;
    this.#deps = deps;
    this.#conversation = deps.conversation;
  }

  persistDraft(
    key = this.draftKey,
    text = this.draft,
    attachments: readonly Attachment[] = this.attachments,
  ) {
    if (!mayUseComposerDraftKey(this.#deps.embeddedPane(), key)) return;
    const sessionId = sessionIdFromDraftKey(key);
    if (sessionId) {
      const hasDraft = Boolean(text || attachments.length);
      this.markSessionDraft(sessionId, hasDraft);
      this.#deps.draftChanged(sessionId, hasDraft);
    }
    return writeComposerDraft(key, { text, attachments });
  }

  markSessionDraft(sessionId: string, hasDraft: boolean): void {
    if (this.draftSessionIds.has(sessionId) === hasDraft) return;
    const next = new Set(this.draftSessionIds);
    hasDraft ? next.add(sessionId) : next.delete(sessionId);
    this.#draftIndicatorRevision += 1;
    this.draftSessionIds = next;
    this.#host.requestUpdate();
  }

  refreshDraftIndicators(): void {
    const revision = this.#draftIndicatorRevision;
    void listComposerDraftSessionIds().then((sessionIds) => {
      if (revision !== this.#draftIndicatorRevision) return;
      this.draftSessionIds = new Set(sessionIds);
      this.#host.requestUpdate();
    });
  }

  /** Loads `key`'s draft into the composer. `seed` is text that came with the address (a share from another app):
   * it goes ahead of what the key already holds, never over it, so a draft the operator was writing survives below it
   * and both are stored once. */
  switchDraft(key: string, seed?: string): void {
    if (!mayUseComposerDraftKey(this.#deps.embeddedPane(), key)) return;
    if (key === this.draftKey && this.draftHydrated) return;
    if (key !== this.draftKey) {
      void this.persistDraft();
      this.goalPanel = CLOSED_GOAL_PANEL;
      this.#resetProgressRefresh();
    }
    this.draftKey = key;
    this.draftHydrated = true;
    this.#cancelPromptRewrite();
    const load = ++this.draftLoad;
    const edit = ++this.draftEdit;
    this.setDraft("");
    this.attachments = [];
    void readComposerDraft(key).then((draft) => {
      if (load !== this.draftLoad || edit !== this.draftEdit || key !== this.draftKey) return;
      // The seed is merged, not typed: bumping `draftEdit` for it would discard the stored draft instead.
      const merged = seed ? mergeComposerDraft(draft, { text: seed, attachments: [] }) : draft;
      this.setDraft(merged.text);
      this.attachments = merged.attachments;
      if (merged !== draft) void this.persistDraft(key, merged.text, merged.attachments);
    });
  }

  /** A keystroke. The textarea already shows this text, so the value itself
   * needs no update; only what the draft makes the composer show (Send/Stop
   * instead of nothing to send) does, and that flips at most twice per message. */
  #typeDraft = (draft: string) => {
    const hadText = this.draft.trim() !== "";
    this.draftEdit += 1;
    this.draft = draft;
    // A rewrite and its Undo write the draft through the editor's `replaceRange`, and that fires this same onChange:
    // HUI's own edit is not the operator typing, so it neither takes away the card that edit just set nor the exact
    // bytes its Undo has to give back. Every other keystroke does both, and a keystroke while the model still works
    // withdraws that call: its answer is about text that is no longer on screen, so it is not worth waiting for.
    if (!this.#rewriteApplying) {
      if (this.promptRewrite.phase === "running") this.#cancelPromptRewrite();
      else this.#clearPromptRewriteNotice();
    }
    if ((draft.trim() !== "") !== hadText) this.#host.requestUpdate();
    void this.persistDraft();
  };

  /** A draft HUI set, not one typed into the editor: it reaches the editor's own document at once, so a rewind or a
   * recovered send shows without waiting for the render, and the controls derived from it follow on the next one. */
  setDraft(draft: string): void {
    // A quote reply, a rewind, a restored launch prompt or a session switch puts other text in the box just as a
    // keystroke does, so whatever the rewrite has to say about the draft it saw — an Undo of bytes that are gone, a
    // failure to retry from text that has moved on, a call still running — goes with it. The rewrite's own write never
    // comes this way (it goes through the editor's `replaceRange`), so its card and undo target survive it.
    if (!this.#rewriteApplying) {
      if (this.promptRewrite.phase === "running") this.#cancelPromptRewrite();
      else this.#clearPromptRewriteNotice();
    }
    this.draft = draft;
    this.#deps.editor()?.setMarkdown(draft);
    this.#host.requestUpdate();
  }

  updateDraft = (draft: string) => {
    this.draftEdit += 1;
    this.setDraft(draft);
    void this.persistDraft();
  };

  resetCommands(): void {
    this.#commandsRequest += 1;
    this.commands = [];
    this.#commandsLoaded = false;
    this.commandsLoading = false;
    this.commandsError = "";
    this.slashQuery = null;
    this.slashActiveIndex = 0;
    this.#host.requestUpdate();
  }

  closeCommands(): void {
    this.slashQuery = null;
    this.#host.requestUpdate();
  }

  resetLocalPaths(): void {
    this.#localPathsRequest += 1;
    // Typing text that opens no `@` mention repeats this reset on every
    // keystroke, and reassigning the values it already holds would schedule a
    // second full app render alongside the draft's own update.
    if (this.localPathQuery === null && this.localPaths.length === 0 && !this.localPathsLoading
      && this.localPathsError === "" && this.localPathActiveIndex === 0 && this.#localPathCwd === "") {
      return;
    }
    this.localPathQuery = null;
    this.localPaths = [];
    this.localPathsLoading = false;
    this.localPathsError = "";
    this.localPathActiveIndex = 0;
    this.#localPathCwd = "";
    this.#host.requestUpdate();
  }

  /** Opens the command menu on the draft's own end: a launched `/` draft or the Browse commands button. */
  browseCommands(): void {
    this.pendingCommandBrowse = false;
    const control = this.#deps.editor()?.control;
    if (!control) return;
    control.focus();
    control.caretAtEnd();
    const { end } = control.selection();
    this.#setCommandQuery(slashCommandQuery(control.text(), end, end));
  }

  #requestCommands = () => {
    const session = this.#deps.composerSession();
    if (!session || session.status === "starting" || session.status === "error" || this.commandsLoading) return;
    const request = ++this.#commandsRequest;
    const current = () => this.#conversation.selected?.id === session.id && request === this.#commandsRequest;
    this.commandsLoading = true;
    this.commandsError = "";
    this.#host.requestUpdate();
    void loadCommands(session.id).then((commands) => {
      if (!current()) return;
      this.commands = commands;
      this.#commandsLoaded = true;
      this.slashActiveIndex = 0;
    }).catch((error: unknown) => {
      if (current()) this.commandsError = error instanceof Error ? error.message : "Could not load commands.";
    }).finally(() => {
      if (!current()) return;
      this.commandsLoading = false;
      this.#host.requestUpdate();
    });
  };

  #retryCommands = () => {
    const control = this.#deps.editor()?.control;
    if (control) {
      // Touch can blur the editor without focusing Retry. Restore its query and
      // focus before loading replaces that button, not after the reply arrives.
      control.focus();
      const { start, end } = control.selection();
      this.#setCommandQuery(slashCommandQuery(control.text(), start, end));
    }
    this.#requestCommands();
  };

  #runtimeCommands(): readonly RuntimeCommand[] {
    if (this.#deps.composerSession()) return this.commands;
    return this.#deps.draftCommands();
  }

  #menuCommands(): ComposerCommand[] {
    // No command until the catalog answers: HUI's own commands need no request, but a list drawn from a catalog that
    // is still loading offers completions the runtime has not named yet, and Enter took `/btw` from it on a bare `/`
    // the operator was still waiting on (CHAT-047). The menu draws this list, so the keys cannot disagree with it.
    if (this.commandsLoading) return [];
    const query = this.slashQuery ?? { text: "", start: 0 };
    const runtime = this.#runtimeCommands();
    if (query.start > 0) return filterSlashCommands(runtime.filter((command) => command.source === "skill"), query.text.slice(1));
    const session = this.#deps.composerSession();
    return filterSlashCommands(query.text.startsWith("$") ? runtime : composerCommands(runtime, session ? "session" : "draft", Boolean(session?.bot)), query.text);
  }

  #setCommandQuery = (query: CommandQuery | null) => {
    // Scheduling an update on every keystroke re-renders the whole app: only a
    // changed query may schedule one.
    if (query?.text !== this.slashQuery?.text || query?.start !== this.slashQuery?.start) {
      this.slashActiveIndex = 0;
      this.slashQuery = query;
      this.#host.requestUpdate();
    }
    if (query !== null && !this.#commandsLoaded && !this.commandsError) this.#requestCommands();
  };

  #selectSlashCommand = (command: ComposerCommand) => {
    const control = this.#deps.editor()?.control;
    const start = this.slashQuery?.start ?? 0;
    const text = control?.text() ?? this.draft;
    const completed = completeCommandReference(text, command, this.#runtimeCommands(), start);
    if (control) {
      // One replacement of the token the menu was opened on: the draft follows through the editor's own onChange.
      control.replaceRange(start, Math.max(start, control.selection().end), completed.text.slice(start, completed.caret), completed.caret);
    }
    this.resetLocalPaths();
    this.slashQuery = null;
    this.#host.requestUpdate();
  };

  #commandKeydown = (event: KeyboardEvent) => {
    const control = this.#deps.editor()?.control;
    if (this.slashQuery === null || event.isComposing || !control?.isTarget(event.target instanceof Node ? event.target : null)) return;
    const commands = this.#menuCommands();
    const paths = this.localPathQuery ? this.localPaths : [];
    const count = commands.length + paths.length;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.closeCommands();
      this.resetLocalPaths();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (this.commandsLoading && (event.key === "Enter" || event.key === "Tab")) {
      // Enter takes nothing from a menu that is still loading: no command it cannot list yet, no send of the bare
      // `/`, and no line break. The local path menu answers a loading request the same way (`#localPathKeydown`).
      event.preventDefault();
      return;
    }
    if (this.localPathsLoading && !count && (event.key === "Enter" || event.key === "Tab")) {
      event.preventDefault();
      return;
    }
    if (!count) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      this.slashActiveIndex = (this.slashActiveIndex + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
      this.#host.requestUpdate();
      void this.#host.updateComplete.then(() => this.#host.renderRoot.querySelector('.slash-menu [aria-selected="true"]')?.scrollIntoView({ block: "nearest" }));
    } else if (event.key === "Enter" || event.key === "Tab") {
      const command = commands[this.slashActiveIndex];
      if (command) {
        event.preventDefault();
        this.#selectSlashCommand(command);
      } else {
        const path = paths[this.slashActiveIndex - commands.length];
        if (path) { event.preventDefault(); this.#selectLocalPath(path); }
      }
    }
  };

  #setLocalPathQuery = (query: LocalPathQuery | null, cwd?: string) => {
    if (!query) {
      this.resetLocalPaths();
      return;
    }
    const workspace = this.#deps.composerSession()?.cwd || cwd?.trim() || this.#deps.defaultCwd() || "~/";
    const sameQuery = this.localPathQuery?.input === query.input
      && this.localPathQuery.start === query.start
      && this.localPathQuery.end === query.end
      && this.localPathQuery.mention === query.mention
      && this.#localPathCwd === workspace;
    this.localPathQuery = query;
    this.#localPathCwd = workspace;
    if (sameQuery && (this.localPathsLoading || this.localPaths.length > 0 || this.localPathsError)) return;
    this.#host.requestUpdate();
    this.localPathActiveIndex = 0;
    this.slashActiveIndex = 0;
    // A mention tags a bot as well as naming a file: the bots it matches come first, at once. A session still on PI's SDK
    // worker has no message_bot.
    const selected = this.#conversation.selected;
    const bots = query.mention && selected?.tool !== "pi" ? botMentionSuggestions(this.#deps.mentionable(), query.input, selected?.bot?.id) : [];
    this.localPaths = bots;
    const request = ++this.#localPathsRequest;
    this.localPathsLoading = true;
    this.localPathsError = "";
    void loadLocalPathSuggestions(workspace, query.input).then((paths) => {
      if (request !== this.#localPathsRequest) return;
      this.localPaths = [...bots, ...paths];
    }).catch((error: unknown) => {
      if (request !== this.#localPathsRequest) return;
      this.localPaths = bots;
      this.localPathsError = error instanceof Error ? error.message : "Could not load local paths.";
    }).finally(() => {
      if (request !== this.#localPathsRequest) return;
      this.localPathsLoading = false;
      this.#host.requestUpdate();
    });
  };

  #retryLocalPaths = () => {
    const query = this.localPathQuery;
    const cwd = this.#localPathCwd;
    this.resetLocalPaths();
    if (query) this.#setLocalPathQuery(query, cwd);
  };

  #selectLocalPath = (suggestion: LocalPathSuggestion) => {
    const query = this.localPathQuery;
    const control = this.#deps.editor()?.control;
    if (!query || !control) return;
    this.slashQuery = null;
    const completed = completeLocalPath(control.text(), query, suggestion);
    control.replaceRange(query.start, Math.max(query.start, control.selection().end), completed.text.slice(query.start, completed.caret), completed.caret);
    if (suggestion.kind === "directory") {
      this.#setLocalPathQuery({
        input: suggestion.path,
        start: query.start,
        end: completed.caret,
        mention: query.mention,
      }, this.#localPathCwd);
    } else {
      this.resetLocalPaths();
    }
    this.#host.requestUpdate();
  };

  #localPathKeydown = (event: KeyboardEvent) => {
    const control = this.#deps.editor()?.control;
    if (this.slashQuery !== null || !this.localPathQuery || event.isComposing
      || !control?.isTarget(event.target instanceof Node ? event.target : null)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.resetLocalPaths();
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (this.localPathsLoading && (event.key === "Enter" || event.key === "Tab")) {
      event.preventDefault();
      return;
    }
    if (!this.localPaths.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      this.localPathActiveIndex = (this.localPathActiveIndex + (event.key === "ArrowDown" ? 1 : -1) + this.localPaths.length) % this.localPaths.length;
      this.#host.requestUpdate();
      void this.#host.updateComplete.then(() => this.#host.renderRoot.querySelector('.mention-menu [aria-selected="true"]')?.scrollIntoView({ block: "nearest" }));
    } else if (event.key === "Enter" || event.key === "Tab") {
      const suggestion = this.localPaths[this.localPathActiveIndex];
      if (suggestion) {
        event.preventDefault();
        this.#selectLocalPath(suggestion);
      }
    }
  };

  /** What a refusal may offer: the Files pane takes a file the chat will not carry, but a conversation on a remote
   * worker has none, because its files live on that machine and the pane answers 409. Naming it there would point at a
   * way out that does not exist, so that conversation is told the limit alone. */
  #refusalOptions(): AttachmentRefusalOptions {
    return { filesPane: !this.#conversation.selected?.worker };
  }

  #addAttachments = (files: readonly File[]) => {
    const key = this.draftKey;
    if (this.sending || this.#deps.launching()) {
      // The pick is dropped on purpose, but dropping it silently reads as a broken picker.
      this.#deps.showNote(
        this.sending
          ? "Wait for this message to be sent before adding attachments."
          : "Wait for the session to start before adding attachments.",
        "error",
      );
      return;
    }
    // The refusal is about the pick, so its way out is settled with the conversation the operator picked in: a switch
    // that lands while the file is read must not change what this pick is told.
    const refusalOptions = this.#refusalOptions();
    void Promise.all(files.map((file) => readAttachment(file, refusalOptions)))
      .then(async (added) => {
        if (key !== this.draftKey) {
          const stored = await readComposerDraft(key);
          const attachments = [...stored.attachments, ...added];
          validateAttachmentTotal(attachments, refusalOptions);
          await this.persistDraft(key, stored.text, attachments);
          return;
        }
        const next = [...this.attachments, ...added];
        validateAttachmentTotal(next, refusalOptions);
        this.draftEdit += 1;
        this.attachments = next;
        this.#host.requestUpdate();
        await this.persistDraft();
      })
      .catch((error: unknown) => {
        // The operator picked the file, so a failure is reported even once the composer moved to another draft: it
        // stays a fact about that pick either way.
        this.#deps.showNote(error instanceof Error ? error.message : "Could not read that file.", "error");
      });
  };

  #removeAttachment = (index: number) => {
    if (this.sending) return;
    this.draftEdit += 1;
    this.attachments = this.attachments.filter((_, at) => at !== index);
    this.#host.requestUpdate();
    void this.persistDraft();
  };

  adoptQueue(queue: QueueSnapshot): void {
    this.queue = queue;
    this.#host.requestUpdate();
  }

  adoptSnapshot({ queue }: Pick<SessionSnapshot, "queue">): void {
    this.adoptQueue(queue);
    if (this.queueEditingId && !queue.items?.some((item) => item.id === this.queueEditingId)) this.#setQueueEdit("", "");
  }

  #setQueueEdit(id: string, text: string): void {
    this.queueEditingId = id;
    this.queueEditingText = text;
    this.#host.requestUpdate();
  }

  #queueMutation(mutation: Parameters<typeof mutateQueuedMessage>[1], onSuccess?: () => void): void {
    const session = this.#conversation.selected;
    if (!session || this.#conversation.connection !== "live") return;
    void mutateQueuedMessage(session.id, mutation)
      .then(() => {
        if (isSelectedSession(session.id, this.#conversation.selected?.id)) onSuccess?.();
      })
      .catch((error: unknown) => {
        if (!isSelectedSession(session.id, this.#conversation.selected?.id)) return;
        this.#deps.showNote(error instanceof Error ? error.message : "Could not update the queue.", "error");
      });
  }

  /** The queued steers go in now: the gateway stops the turn they wait on and starts the next one with all of them. */
  #sendQueuedSteersNow(): void {
    const session = this.#conversation.selected;
    if (!session || this.sending || this.#conversation.opening || this.#conversation.connection !== "live") return;
    this.#deps.showNote("", "info");
    this.sending = true;
    this.#host.requestUpdate();
    void sendQueuedSteersNow(session.id)
      .catch((error: unknown) => {
        if (!isSelectedSession(session.id, this.#conversation.selected?.id)) return;
        this.#deps.showNote(error instanceof Error ? error.message : "Could not send those steered messages.", "error");
      })
      .finally(() => {
        if (isSelectedSession(session.id, this.#conversation.selected?.id)) {
          this.sending = false;
          this.#host.requestUpdate();
        }
      });
  }

  followStatus(status: SessionStatus): void {
    if (status === "idle") {
      this.flushLaunchPrompt();
      this.flushLaunchGoal();
    } else if ((status === "error" || status === "reconnecting" || status === "disconnected") && this.pendingLaunchPrompt) {
      this.draftEdit += 1;
      this.setDraft(this.pendingLaunchPrompt);
      this.attachments = this.pendingLaunchAttachments;
      this.pendingLaunchPrompt = "";
      this.pendingLaunchAttachments = [];
      void this.persistDraft();
    }
  }

  resetSession(): void {
    this.#resetProgressRefresh();
    this.resetCommands();
    this.resetLocalPaths();
    this.pendingCommandBrowse = false;
    this.sending = false;
    this.#cancelPromptRewrite();
    this.adoptQueue(EMPTY_QUEUE);
  }

  clearSession(): void {
    this.switchDraft(NEW_SESSION_DRAFT_KEY);
    this.pendingLaunchPrompt = "";
    this.pendingLaunchAttachments = [];
    this.pendingLaunchGoal = "";
    this.rewindPending = false;
    this.#host.requestUpdate();
  }

  closeFork(): void {
    this.forkTarget = undefined;
    this.#host.requestUpdate();
  }

  flushLaunchPrompt(): void {
    const prompt = this.pendingLaunchPrompt;
    if (!shouldFlushLaunchPrompt(prompt, this.#conversation.selected?.status, this.#conversation.connection, this.#conversation.opening)) {
      return;
    }
    const attachments = this.pendingLaunchAttachments;
    this.pendingLaunchPrompt = "";
    this.pendingLaunchAttachments = [];
    this.send(prompt, attachments);
  }

  /** A goal given on New Session starts once its session is idle, where `/goal` needs one. */
  flushLaunchGoal(): void {
    const objective = this.pendingLaunchGoal;
    if (!shouldFlushLaunchPrompt(objective, this.#conversation.selected?.status, this.#conversation.connection, this.#conversation.opening)) return;
    this.pendingLaunchGoal = "";
    this.changeGoal("start", objective);
  }

  send = (text: string, attachments: readonly Attachment[] = [], mode: PromptMode = "prompt") => {
    if (this.#deps.handleUpdateCommand(text, attachments)) return;
    const session = this.#conversation.selected;
    const trimmed = text.trim();
    if (!session || !promptHasContent(text, attachments) || this.#conversation.opening || this.sending || this.#conversation.connection !== "live") {
      return;
    }
    // The picker refuses before a file enters the composer, so only state restored elsewhere is refused here (a draft
    // stored before the limits, or a launch prompt): one action never shows the same refusal twice.
    const refusal = attachmentRefusal(attachments, { filesPane: !session.worker });
    if (refusal) {
      this.#deps.showNote(refusal, "error");
      if (!this.#holdsAttachments(attachments)) void this.#restoreSentDraft(session.id, text, attachments);
      return;
    }
    const action = composerSendAction(trimmed, {
      bot: Boolean(session.bot),
      attachments: attachments.length,
      steering: mode !== "prompt",
      busy: this.#conversation.streaming || session.status !== "idle",
    });
    if (action.kind === "refuse") {
      this.#deps.showNote(action.note, "error");
      return;
    }
    // From here the send takes the draft, so the rewrite's card and its undo target leave with it.
    this.#cancelPromptRewrite();
    if (action.kind === "clear" || action.kind === "reload") {
      const command = action.kind;
      this.#deps.showNote("", "info");
      this.sending = true;
      this.#host.requestUpdate();
      this.draftEdit += 1;
      this.setDraft("");
      this.attachments = [];
      void this.persistDraft(sessionDraftKey(session.id), "", []);
      const run = command === "clear"
        ? clearSession(session.id).then((snapshot) => {
          if (!isSelectedSession(session.id, this.#conversation.selected?.id)) return;
          this.#conversation.applySnapshot(snapshot);
          clearSideChat(session.id);
          this.#deps.showNote("Session context cleared.");
        })
        : reloadSession(session.id).then(() => {
          if (!isSelectedSession(session.id, this.#conversation.selected?.id)) return;
          // Skills, prompts and extension commands may have changed.
          this.resetCommands();
          this.#deps.showNote("Reloaded extensions, skills, prompts and context files.");
        });
      void run.catch(async (error: unknown) => {
        if (await this.#restoreSentDraft(session.id, text, attachments)) {
          this.#deps.showNote(error instanceof Error ? error.message : `Could not ${command} that session.`, "error");
        }
      }).finally(() => {
        if (isSelectedSession(session.id, this.#conversation.selected?.id)) {
          this.sending = false;
          this.#host.requestUpdate();
        }
      });
      return;
    }
    if (action.kind === "compact") {
      this.#compactNow(action.instructions, text);
      return;
    }
    const goal = parseGoalCommand(trimmed);
    if (goal) {
      if (attachments.length || mode !== "prompt") {
        this.#deps.showNote(attachments.length ? "Use /goal without attachments." : "Finish or stop active work before changing the goal.", "error");
        return;
      }
      if (goal === "usage") {
        this.#deps.showNote(GOAL_USAGE, "error");
        return;
      }
      // Starting a goal also sends its objective, so the session has to be free; pausing and clearing never wait.
      if (goal.action === "start" && (this.#conversation.streaming || session.status !== "idle")) {
        this.#deps.showNote("Finish or stop the active turn before starting a goal.", "error");
        return;
      }
      this.changeGoal(goal.action, goal.action === "start" ? goal.objective : undefined, text);
      return;
    }
    if (action.kind === "side") {
      const sideQuestion = action.question;
      this.draftEdit += 1;
      this.setDraft("");
      void this.persistDraft(sessionDraftKey(session.id), "", []);
      // The exchange belongs to the conversation, so it stays when the answer arrives after focus moves away.
      startSideChat(session.id, sideQuestion);
      void askSideQuestion(session.id, sideQuestion)
        .then((result) => settleSideChat(session.id, result))
        .catch((error: unknown) => settleSideChat(session.id, {
          error: error instanceof Error ? error.message : "The side question failed.",
        }));
      return;
    }
    const pendingId = localTranscriptId("user");
    this.#deps.showNote("", "info");
    this.sending = true;
    this.#host.requestUpdate();
    // Claim this exact payload before awaiting HTTP. The composer stays locked
    // for the short acknowledgement window, so a rejection can restore this
    // transaction without mixing it with a second draft.
    this.draftEdit += 1;
    this.setDraft("");
    this.attachments = [];
    void this.persistDraft(sessionDraftKey(session.id), "", []);
    // Through the controller, never the field: a prompt that starts a turn stamps the Reasoning Summary card's live
    // clock there, so the card counts the turn from its start instead of only its calls.
    this.#conversation.setStreaming(streamingAfterSubmission(
      this.#conversation.streaming,
      mode,
      "started",
      session.status,
    ), { started: true });
    const sentAttachments = attachments.map((item) => ({ name: item.name, kind: item.kind, mimeType: item.mimeType, ...(attachmentPreview(item) ? { url: attachmentPreview(item) } : {}) }));
    // The composer writes Slack's markers; the agent, the transcript and every Markdown reader take Markdown.
    const wire = slackToMarkdown(trimmed);
    if (mode === "prompt") {
      this.#conversation.transcript = appendPendingUser(this.#conversation.transcript, pendingId, wire, sentAttachments);
    }
    this.#host.requestUpdate();
    const request = mode === "steer" ? steerSession : mode === "followUp" ? followUpSession : sendPrompt;
    // A resend of a send that failed on the way keeps its id, whatever the mode is now: a prompt the gateway took
    // started a run, so its resend comes back as a steer or follow-up.
    const { requestId, earlierRow } = this.#sendRequests.take(session.id, wire, attachments);
    void request(session.id, wire, attachments, requestId)
      .then(({ duplicate }) => {
        if (!isSelectedSession(session.id, this.#conversation.selected?.id)) return;
        if (duplicate) this.#conversation.transcript = dropDuplicateSend(this.#conversation.transcript, pendingId, earlierRow);
        else if (mode === "prompt") this.#conversation.transcript = settlePendingUser(this.#conversation.transcript, pendingId, true);
        this.#conversation.setStreaming(streamingAfterSubmission(
          this.#conversation.streaming,
          mode,
          duplicate ? "duplicate" : "accepted",
          this.#conversation.selected?.status ?? session.status,
        ));
        this.#host.requestUpdate();
      })
      .catch(async (error: unknown) => {
        this.#sendRequests.failed(session.id, requestId, trimmed, attachments, mode === "prompt" ? pendingId : undefined);
        if (isSelectedSession(session.id, this.#conversation.selected?.id) && mode === "prompt") {
          this.#conversation.transcript = failPendingUser(this.#conversation.transcript, pendingId, trimmed, sentAttachments);
        }
        this.#host.requestUpdate();
        // A failed send is a refused one, so it goes back the same way: into this session's composer while it is shown,
        // and into that session's own draft key once the operator moved on.
        if (!await this.#restoreSentDraft(session.id, text, attachments)) return;
        this.#conversation.setStreaming(streamingAfterSubmission(
          this.#conversation.streaming,
          mode,
          "rejected",
          this.#conversation.selected?.status ?? session.status,
        ));
        this.#host.requestUpdate();
        this.#deps.showNote(error instanceof Error ? error.message : "Could not send that prompt.", "error");
      })
      .finally(() => {
        if (isSelectedSession(session.id, this.#conversation.selected?.id)) {
          this.sending = false;
          this.#host.requestUpdate();
        }
      });
  };

  /** Resumes a session whose run HUI recorded but never saw end, or whose last answer failed. Both callers gate it on
   * the state that offers it: the interrupted banner and the run-error notice. */
  continueStoppedRun = () => {
    const session = this.#conversation.selected;
    if (!session || this.sending || this.#conversation.opening || this.#conversation.connection !== "live") return;
    this.#deps.showNote("", "info");
    this.sending = true;
    this.#host.requestUpdate();
    void continueSession(session.id)
      .catch((error: unknown) => {
        if (!isSelectedSession(session.id, this.#conversation.selected?.id)) return;
        this.#deps.showNote(error instanceof Error ? error.message : "Could not continue that run.", "error");
      })
      .finally(() => {
        if (isSelectedSession(session.id, this.#conversation.selected?.id)) {
          this.sending = false;
          this.#host.requestUpdate();
        }
      });
  };

  #resetProgressRefresh(): void {
    this.#progressRefreshRequest += 1;
    this.progressRefresh = { pending: false, error: undefined };
  }

  /** Requests a confirmed progress update without sending a turn; snapshots own the resulting card. */
  recomputeProgress = () => {
    const session = this.#conversation.selected;
    if (!session || this.progressRefresh.pending || this.#conversation.opening || this.#conversation.connection !== "live"
      || (session.status !== "idle" && session.status !== "running")) return;
    const request = ++this.#progressRefreshRequest;
    this.progressRefresh = { pending: true, error: undefined };
    this.#host.requestUpdate();
    void recomputeSessionProgress(session.id)
      .catch((error: unknown) => {
        if (request !== this.#progressRefreshRequest || !isSelectedSession(session.id, this.#conversation.selected?.id)) return;
        this.progressRefresh = { pending: true, error: error instanceof Error ? error.message : "Could not recompute progress." };
      })
      .finally(() => {
        if (request !== this.#progressRefreshRequest || !isSelectedSession(session.id, this.#conversation.selected?.id)) return;
        this.progressRefresh = { ...this.progressRefresh, pending: false };
        this.#host.requestUpdate();
      });
  };

  /**
   * Rewrites the draft the operator is still writing through the gateway's utility model (docs/api.md#post-__huipromptimprove).
   * The draft stays a draft: nothing is sent, the attachments and the editor are left as they are, and only the answer
   * that still belongs to this draft lands — the key and the edit it was asked about are captured here, so typing, a
   * session switch or an unmounted composer drops a reply about text that is no longer on screen. A second press while
   * it works does nothing, and a draft that trims to nothing is refused before anything is spent.
   */
  rewritePrompt = () => {
    if (this.promptRewrite.phase === "running") return;
    const text = this.draft;
    if (!text.trim()) return;
    const key = this.draftKey;
    const edit = this.draftEdit;
    const request = ++this.#rewriteRequest;
    this.#rewriteAbort?.abort();
    const abort = new AbortController();
    this.#rewriteAbort = abort;
    this.promptRewrite = { phase: "running" };
    this.#host.requestUpdate();
    const sessionId = this.#conversation.selected?.id;
    void improvePrompt({ prompt: text, ...(sessionId ? { sessionId } : {}) }, { signal: abort.signal })
      .then((reply) => {
        if (request !== this.#rewriteRequest) return;
        this.#rewriteAbort = undefined;
        // The reply is about text this composer no longer holds: it lands nowhere — no text, no card, no error — and the
        // button goes back to resting rather than spinning for an answer that already came.
        if (key !== this.draftKey || edit !== this.draftEdit) {
          this.promptRewrite = { phase: "idle" };
          this.#host.requestUpdate();
          return;
        }
        // The text this rewrite replaces is captured byte-exact before the editor takes the new one, so Undo gives back
        // exactly what was there, and a second rewrite replaces that target.
        const previous = this.#rewriteUndo;
        this.#rewriteUndo = { text, key };
        if (!this.#writeDraftThroughEditor(reply.prompt)) {
          this.#rewriteUndo = previous;
          this.promptRewrite = { phase: "idle" };
          this.#host.requestUpdate();
          return;
        }
        this.promptRewrite = { phase: "applied" };
        this.#host.requestUpdate();
      })
      .catch((error: unknown) => {
        if (request !== this.#rewriteRequest) return;
        this.#rewriteAbort = undefined;
        // A request this controller withdrew says nothing at all: the state it belonged to is already gone.
        if (abort.signal.aborted) return;
        // The gateway's own sentence, verbatim: the one that says to choose a utility model is the operator's to act on.
        this.promptRewrite = { phase: "failed", error: error instanceof Error ? error.message : "Could not rewrite that prompt." };
        this.#host.requestUpdate();
      });
  };

  /** Undo puts the exact bytes the last rewrite replaced back into the draft, caret at the end, and takes the card away. */
  #undoPromptRewrite = () => {
    const undo = this.#rewriteUndo;
    if (!undo || undo.key !== this.draftKey) return;
    if (!this.#writeDraftThroughEditor(undo.text)) return;
    this.#rewriteUndo = undefined;
    this.promptRewrite = { phase: "idle" };
    this.#host.requestUpdate();
  };

  /**
   * Writes a rewrite, or its Undo, into the live editor — never through `setDraft`/`setMarkdown`, which would replace the
   * document the operator is typing in. The caret follows the text to its end and focus stays in the editor. This is a
   * programmatic edit, so the onChange it fires is guarded: the draft is stored as typed text would be, and the card the
   * edit belongs to survives it. False when no editor is mounted, where there is nothing to write into.
   */
  #writeDraftThroughEditor(text: string): boolean {
    const control = this.#deps.editor()?.control;
    if (!control) return false;
    this.#rewriteApplying = true;
    try {
      control.replaceRange(0, control.text().length, text, text.length);
    } finally {
      this.#rewriteApplying = false;
    }
    control.focus();
    control.caretAtEnd();
    // A surface that reported no change would leave this controller's copy of the draft behind its editor's text.
    if (control.text() !== this.draft) {
      this.draft = control.text();
      void this.persistDraft();
      this.#host.requestUpdate();
    }
    return true;
  }

  /** The draft moved on — typed, or written by HUI itself, as a quote reply or a rewind does — so whatever the rewrite
   * has to say about the draft it saw — an Undo of exact bytes that are gone, a failure to retry from text that has
   * moved on — goes with it; the button itself stays, ready to ask again about what is there now. */
  #clearPromptRewriteNotice(): void {
    this.#rewriteUndo = undefined;
    if (this.promptRewrite.phase === "idle") return;
    this.promptRewrite = { phase: "idle" };
    this.#host.requestUpdate();
  }

  /** Withdraws an unfinished rewrite and drops its card and undo target: the draft it was about is leaving. */
  #cancelPromptRewrite(): void {
    this.#rewriteRequest += 1;
    this.#rewriteAbort?.abort();
    this.#rewriteAbort = undefined;
    this.#rewriteUndo = undefined;
    if (this.promptRewrite.phase === "idle") return;
    this.promptRewrite = { phase: "idle" };
    this.#host.requestUpdate();
  }

  /** The composer is leaving the page: an unfinished rewrite applies nothing and its state goes with the element. */
  dispose(): void {
    this.#cancelPromptRewrite();
    this.#endHold(false);
  }

  /** The goal editor; a completed change and a session switch close it. */
  goalPanel: GoalPanelState = CLOSED_GOAL_PANEL;
  /** `/goal`, the Run status popover and the Goal dialog all land here. `typed` is the command line to put back if the gateway
   * refuses, and a refusal answers where the operator made the change: in the dialog's own field while it edits. */
  changeGoal = (action: "start" | "pause" | "resume" | "clear", objective?: string, typed?: string) => {
    const session = this.#conversation.selected;
    if (!session || this.sending || this.#conversation.connection !== "live") return;
    this.#deps.showNote("", "info");
    this.sending = true;
    this.#host.requestUpdate();
    if (typed !== undefined) {
      this.draftEdit += 1;
      this.setDraft("");
      this.attachments = [];
      void this.persistDraft(sessionDraftKey(session.id), "", []);
    }
    void setSessionGoal(session.id, action, objective)
      .then(() => {
        if (!isSelectedSession(session.id, this.#conversation.selected?.id)) return;
        if (this.goalPanel.editing) this.goalPanel = CLOSED_GOAL_PANEL;
        this.#deps.showNote({
          start: "Goal set. The agent keeps working until it is achieved or you pause it.",
          pause: "Goal paused.",
          resume: "Goal resumed.",
          clear: "Goal cleared.",
        }[action], "info");
      })
      .catch(async (error: unknown) => {
        if (typed !== undefined && !await this.#restoreSentDraft(session.id, typed, [])) return;
        const message = error instanceof Error ? error.message : "Could not change the goal.";
        if (this.goalPanel.editing) this.goalPanel = { ...this.goalPanel, error: message };
        else this.#deps.showNote(message, "error");
        this.#host.requestUpdate();
      })
      .finally(() => {
        if (isSelectedSession(session.id, this.#conversation.selected?.id)) {
          this.sending = false;
          this.#host.requestUpdate();
        }
      });
  };

  #setGoalPanel(goalPanel: GoalPanelState): void {
    this.goalPanel = goalPanel;
    this.#host.requestUpdate();
  }

  #editGoal = () => {
    if (!this.#conversation.selected?.goal) return;
    this.#setGoalPanel({ editing: true, error: "" });
  };

  #cancelGoalEdit = () => this.#setGoalPanel({ editing: false, error: "" });

  /** Replacing the objective is the `/goal <objective>` path: the new objective starts the goal and is sent as its
   * next turn. A refusal stays in the popover's editor, where the operator is still typing. */
  #saveGoal = (objective: string) => {
    const text = objective.trim();
    if (!text) {
      this.#setGoalPanel({ ...this.goalPanel, error: "A goal needs an objective." });
      return;
    }
    this.#setGoalPanel({ ...this.goalPanel, error: "" });
    this.changeGoal("start", text);
  };

  abort = () => {
    const session = this.#conversation.selected;
    if (!session || this.#conversation.connection !== "live" || this.#conversation.stopping) {
      return;
    }
    this.#conversation.stopping = true;
    this.#host.requestUpdate();
    void abortSession(session.id)
      .catch((error: unknown) => {
        if (!isSelectedSession(session.id, this.#conversation.selected?.id)) return;
        this.#deps.showNote(error instanceof Error ? error.message : "Could not stop that turn.", "error");
      })
      .finally(() => {
        if (!isSelectedSession(session.id, this.#conversation.selected?.id)) return;
        this.#conversation.stopping = false;
        this.#host.requestUpdate();
      });
  };

  /** The outcome arrives as `compaction_end`: the divider then reads cancelled. */
  #cancelCompactionNow(): void {
    const session = this.#conversation.selected;
    if (!session || this.#conversation.connection !== "live") return;
    void cancelCompaction(session.id).catch((error: unknown) => {
      if (!isSelectedSession(session.id, this.#conversation.selected?.id)) return;
      this.#deps.showNote(error instanceof Error ? error.message : "Could not cancel that compaction.", "error");
    });
  }

  /** `typed` is the `/compact` draft, cleared now and given back if HUI refuses. */
  #compactNow(instructions?: string, typed?: string) {
    const session = this.#conversation.selected;
    if (!session || this.sending || this.#conversation.connection !== "live") return;
    if (this.#conversation.streaming || session.status !== "idle") {
      this.#deps.showNote("Finish or stop active work before compacting the session.", "error");
      return;
    }
    if (this.#conversation.compaction?.status === "running") {
      this.#deps.showNote("A compaction is already running.", "error");
      return;
    }
    this.#deps.showNote("", "info");
    this.sending = true;
    this.#host.requestUpdate();
    if (typed !== undefined) {
      this.draftEdit += 1;
      this.setDraft("");
      void this.persistDraft(sessionDraftKey(session.id), "", []);
    }
    // Progress and the outcome arrive as compaction events.
    void compactSession(session.id, instructions).catch(async (error: unknown) => {
      if (typed !== undefined ? await this.#restoreSentDraft(session.id, typed, []) : isSelectedSession(session.id, this.#conversation.selected?.id)) {
        this.#deps.showNote(error instanceof Error ? error.message : "Could not compact that session.", "error");
      }
    }).finally(() => {
      if (isSelectedSession(session.id, this.#conversation.selected?.id)) {
        this.sending = false;
        this.#host.requestUpdate();
      }
    });
  }

  /** Whether the composer still shows exactly these attachments: putting that draft back would duplicate them. */
  #holdsAttachments(attachments: readonly Attachment[]): boolean {
    return attachments.length === this.attachments.length && attachments.every((item, at) => item === this.attachments[at]);
  }

  /** Puts a refused command back into the composer, merged with anything typed since. True while that session is
   * still selected.
   *
   * The composer is shown before the draft is written, and never after a wait, so a keystroke or a switch to another
   * session landing meanwhile can never be overwritten by a merge read from older state. Moving on does not drop the
   * refusal either: it is written to the refused session's own key, where reopening that session shows it again. */
  async #restoreSentDraft(sessionId: string, text: string, attachments: readonly Attachment[]): Promise<boolean> {
    const refused = { text, attachments };
    /** What the composer holds now, refused text ahead of anything typed after it. */
    const live = () => mergeComposerDraft({ text: this.draft, attachments: this.attachments }, refused);
    if (isSelectedSession(sessionId, this.#conversation.selected?.id)) {
      await this.#restoreIntoComposer(sessionId, live());
      return true;
    }
    const stored = mergeComposerDraft(await readComposerDraft(sessionDraftKey(sessionId)), refused);
    // Reading the stored draft waits, and the operator may have come back while it did: the composer is then newer
    // than what was read, so that is what the refusal merges into rather than the stale read.
    if (isSelectedSession(sessionId, this.#conversation.selected?.id)) {
      await this.#restoreIntoComposer(sessionId, live());
      return true;
    }
    await this.persistDraft(sessionDraftKey(sessionId), stored.text, stored.attachments);
    return false;
  }

  /** Shows a recovered draft at once and stores it after: a keystroke that lands meanwhile queues its own write behind
   * this one, so the composer never waits on storage for what it displays and never loses what was typed over it. */
  async #restoreIntoComposer(sessionId: string, restored: ComposerDraft): Promise<void> {
    this.draftEdit += 1;
    this.setDraft(restored.text);
    this.attachments = restored.attachments;
    await this.persistDraft(sessionDraftKey(sessionId), restored.text, restored.attachments);
  }

  #rewindToMessage = (target: RewindTarget, text: string, sent: readonly (string | TranscriptAttachment)[] = []) => {
    const session = this.#conversation.selected;
    if (!session || this.#conversation.connection !== "live" || this.#conversation.opening || this.rewindPending) return;
    this.rewindPending = true;
    this.#host.requestUpdate();
    this.#deps.showNote("", "info");
    // Read the attachments first: their URLs point into the branch the rewind leaves.
    void readTranscriptAttachments(sent)
      .then(async (attachments) => {
        await rewindSession(session.id, target, true);
        if (!isSelectedSession(session.id, this.#conversation.selected?.id)) return;
        this.draftEdit += 1;
        this.setDraft(markdownToSlack(text));
        this.attachments = attachments;
        await this.persistDraft();
        await this.#host.updateComplete;
        if (!isSelectedSession(session.id, this.#conversation.selected?.id)) return;
        const control = this.#deps.editor()?.control;
        control?.focus();
        control?.caretAtEnd();
        this.#deps.showNote("Message restored to the composer. The previous branch is kept.", "info");
      })
      .catch((error: unknown) => {
        if (!isSelectedSession(session.id, this.#conversation.selected?.id)) return;
        this.#deps.showNote(error instanceof Error ? error.message : "Could not rewind that message.", "error");
      })
      .finally(() => {
        if (isSelectedSession(session.id, this.#conversation.selected?.id)) {
          this.rewindPending = false;
          this.#host.requestUpdate();
        }
      });
  };

  /** Asks where the fork works (same checkout or a new worktree); the dialog copies the history and `forked` opens
   * the copy. The source session is left running or idle as it was. */
  #forkFromMessage = (entryId: string) => {
    const session = this.#conversation.selected;
    if (!session || this.#conversation.connection !== "live" || this.#conversation.opening || this.forkTarget) return;
    void import("../components/fork-dialog.ts").then(() => {
      this.forkTarget = { session, entryId };
      this.#host.requestUpdate();
    });
  };

  #answerQuestion = (answer: QuestionResponse) => {
    const session = this.#conversation.selected;
    const question = this.#conversation.question;
    if (!session || !question || this.#conversation.connection !== "live") return;
    this.#conversation.question = undefined;
    this.#host.requestUpdate();
    const answered = answerQuestionRequest(session.id, question.id, answer);
    // The hold is set up only once the answer is on its way, and nothing in it waits on that request.
    this.#holdAnswered(question, session.id);
    void answered
      .then(() => {
        // The next question may already be showing (parallel calls): leave focus in it.
        if (isSelectedSession(session.id, this.#conversation.selected?.id) && !this.#conversation.question) this.#conversation.restoreQuestionFocus();
      })
      .catch((error: unknown) => {
        if (!isSelectedSession(session.id, this.#conversation.selected?.id)) return;
        // The card comes back exactly as it was, so its confirmation and its fold go at once.
        this.#endHold();
        this.#conversation.question = question;
        this.#host.requestUpdate();
        this.#deps.showNote(error instanceof Error ? error.message : "Could not answer pi.", "error");
      });
  };

  /** Keeps an answered questionnaire on screen for its fold. Only a questionnaire has one to play: every other question
   * goes as it always did, and a window that asked for less motion never waits at all. */
  #holdAnswered(question: RuntimeQuestion, sessionId: string): void {
    this.#endHold();
    if (question.method !== "questionnaire" || prefersReducedMotion()) return;
    this.#resolvingQuestion = question;
    this.#resolvedSessionId = sessionId;
    this.#resolvedHold = setTimeout(() => {
      this.#resolvedHold = undefined;
      this.#resolvingQuestion = undefined;
      this.#resolvedSessionId = undefined;
      this.#host.requestUpdate();
    }, RESOLVED_QUESTION_HOLD_MS);
  }

  /** Drops the fold and its timer: a newer question took the dock back, the answer failed, or the composer is leaving.
   * `redraw` is off where the caller is already drawing. */
  #endHold(redraw = true): void {
    clearTimeout(this.#resolvedHold);
    this.#resolvedHold = undefined;
    this.#resolvedSessionId = undefined;
    if (this.#resolvingQuestion === undefined) return;
    this.#resolvingQuestion = undefined;
    if (redraw) this.#host.requestUpdate();
  }

  props(): Pick<HomeProps, "sending" | "rewindPending" | "forkPending" | "resolvedQuestion" | "onSendPrompt" | "onContinueInterrupted" | "onAbort" | "onRewind" | "onFork" | "onCompact" | "onCancelCompaction" | "onAnswerQuestion" | "onGoalChange" | "goalPanel" | "progressRefresh" | "onRecomputeProgress" | "onGoalEdit" | "onGoalSave" | "onGoalCancelEdit" | "draft" | "attachments" | "onDraftChange" | "onDraftInput" | "promptRewrite" | "onRewritePrompt" | "onUndoPromptRewrite" | "onRetryPromptRewrite" | "commandMenu" | "onCommandQuery" | "onCommandKeydown" | "localPathMenu" | "onLocalPathQuery" | "onLocalPathKeydown" | "onAddAttachments" | "onRemoveAttachment" | "queue" | "queueEditingId" | "queueEditingText" | "onQueueEdit" | "onQueueEditChange" | "onQueueEditSubmit" | "onQueueEditCancel" | "onQueueRemove" | "onQueueMove" | "onQueueSteer" | "onQueueSteerNow"> {
    const conversation = this.#conversation;
    // A newer question takes the dock back, so the answered card's fold is over: clearing it draws nothing here.
    if (conversation.question) this.#endHold(false);
    const sending = this.sending;
    return {
      sending,
      rewindPending: this.rewindPending,
      forkPending: Boolean(this.forkTarget),
      resolvedQuestion: conversation.selected?.id === this.#resolvedSessionId ? this.#resolvingQuestion : undefined,
      onSendPrompt: this.send,
      onContinueInterrupted: this.continueStoppedRun,
      onAbort: this.abort,
      onRewind: this.#rewindToMessage,
      onFork: this.#forkFromMessage,
      onCompact: () => this.#compactNow(),
      onCancelCompaction: () => this.#cancelCompactionNow(),
      onAnswerQuestion: this.#answerQuestion,
      onGoalChange: (action) => this.changeGoal(action),
      goalPanel: this.goalPanel,
      progressRefresh: this.progressRefresh,
      onRecomputeProgress: this.recomputeProgress,
      onGoalEdit: this.#editGoal,
      onGoalSave: this.#saveGoal,
      onGoalCancelEdit: this.#cancelGoalEdit,
      draft: this.draft,
      attachments: this.attachments,
      onDraftChange: this.updateDraft,
      onDraftInput: this.#typeDraft,
      promptRewrite: this.promptRewrite,
      onRewritePrompt: this.rewritePrompt,
      onUndoPromptRewrite: this.#undoPromptRewrite,
      // A retry is the same request again, from whatever the draft holds when it is pressed.
      onRetryPromptRewrite: this.rewritePrompt,
      commandMenu: {
        open: this.slashQuery !== null && !sending && !conversation.opening && !this.#deps.launching() && (!this.#deps.composerSession() || conversation.connection === "live"),
        commands: this.#menuCommands(),
        catalog: this.#runtimeCommands(),
        paths: this.localPathQuery ? this.localPaths : undefined,
        pathsLoading: this.localPathsLoading,
        pathsError: this.localPathsError,
        onSelectPath: this.#selectLocalPath,
        onRetryPaths: this.#retryLocalPaths,
        activeIndex: this.slashActiveIndex,
        loading: this.commandsLoading,
        error: this.commandsError,
        streaming: conversation.streaming,
        onSelect: this.#selectSlashCommand,
        onRetry: this.#retryCommands,
      },
      onCommandQuery: this.#setCommandQuery,
      onCommandKeydown: this.#commandKeydown,
      localPathMenu: {
        open: this.localPathQuery !== null && this.slashQuery === null && !sending && !conversation.opening && conversation.connection === "live",
        paths: this.localPaths,
        activeIndex: this.localPathActiveIndex,
        loading: this.localPathsLoading,
        error: this.localPathsError,
        onSelect: this.#selectLocalPath,
        onRetry: this.#retryLocalPaths,
      },
      onLocalPathQuery: this.#setLocalPathQuery,
      onLocalPathKeydown: this.#localPathKeydown,
      onAddAttachments: this.#addAttachments,
      onRemoveAttachment: this.#removeAttachment,
      queue: this.queue,
      queueEditingId: this.queueEditingId,
      queueEditingText: this.queueEditingText,
      onQueueEdit: (id) => {
        const item = this.queue.items?.find((candidate) => candidate.id === id);
        if (!item) return;
        this.#setQueueEdit(id, item.text);
      },
      onQueueEditChange: (text) => this.#setQueueEdit(this.queueEditingId, text),
      onQueueEditSubmit: () => {
        const itemId = this.queueEditingId;
        const text = this.queueEditingText.trim();
        if (!itemId || !text) return;
        this.#queueMutation({ operation: "edit", itemId, text }, () => this.#setQueueEdit("", ""));
      },
      onQueueEditCancel: () => this.#setQueueEdit("", ""),
      onQueueRemove: (itemId) => this.#queueMutation({ operation: "remove", itemId }),
      onQueueMove: (itemId, toIndex) => this.#queueMutation({ operation: "move", itemId, toIndex }),
      onQueueSteer: (itemId) => this.#queueMutation({ operation: "steer", itemId }),
      onQueueSteerNow: () => this.#sendQueuedSteersNow(),
    };
  }
}
