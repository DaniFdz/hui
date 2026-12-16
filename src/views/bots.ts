/**
 * The Bots tab: the sidebar roster, the Bots landing board (every bot, every
 * session it delegates to and what came out of them, as rows from the roster's
 * own data and no seed data), a bot's side panel (its overview, after OpenAI's
 * Dots, and the Routines, Triggers, Tools and Settings pages its rows open, the
 * last three in `bot-triggers.ts`, `bot-tools.ts` and `bot-settings.ts`; its
 * resizable edge and Expand) and the archive and delete confirmations.
 * Rendering only; every read and write is a prop callback owned by `hui-app.ts`,
 * and a drag only moves the panel's edge until it ends. The bot's chat is the
 * ordinary session pane (`renderHome`) with a bot header, not a fork.
 */
import { renderBotFacts } from "./bot-facts.ts";
import type { BotFactsActions, BotFactsState } from "../lib/bots/facts.ts";
import { html, nothing, type TemplateResult } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { repeat } from "lit/directives/repeat.js";
import { brandMarks, icons } from "../lib/icons.ts";
import { closeDropdownOnEscape, hasOpenWebAwesomePopup, labelDropdown } from "../lib/web-awesome.ts";
import { navigationPath } from "../lib/navigation.ts";
import { botLook, type BotView } from "../lib/bots/bots.ts";
import type { BotsBoard, BotsBoardBot, BotsBoardOutput, BotsBoardSession } from "../lib/bots/board.ts";
import type { BotTrigger } from "../api/schema/bot-triggers.ts";
import type { WorkerState } from "../api/schema/workers.ts";
import type { UsageTotals } from "../api/schema/diagnostics.ts";
import { rosterFaceState, type BotFaceSize, type BotFaceState } from "../lib/bots/face.ts";
import "../components/bot-face.ts";
// The routine form's two schedule fields: HUI's controls, the SDK's once they load (src/components/ui-sdk/).
import "../components/ui-sdk/date-field.ts";
import "../components/ui-sdk/time-field.ts";
import type { AutomationRun, AutomationSnapshot, AutomationTask, AutomationTaskInput } from "../api/schema/automation.ts";
import { automationRunLabel, automationRunRecoveryDetail } from "../lib/automation-recovery.ts";
import {
  archivedBotCount,
  archivedRosterBots,
  botAccessibleName,
  botActivity,
  botActivityAt,
  botActivityLabel,
  botPreview,
  clampBotPanelWidth,
  compactRelativeTime,
  hiddenBotCount,
  rosterBots,
  botSettingsShortcutLabel,
  BOT_PANEL_MIN_WIDTH,
  type BotActivity,
  type BotPanelView,
} from "../lib/bots/roster.ts";
import { botRecentRuns, botRoutineRuns, botRoutines, routineFacts, routineSchedule, RoutineFormError, ROUTINE_WEEKDAYS } from "../lib/bots/routines.ts";
import { workLanes, workQueueHeadline, workQueueRows, type WorkQueue, type WorkRow } from "../lib/bots/work-queue.ts";
import { sessionGlyph, sessionStatusLabel } from "../lib/session/labels.ts";
import { childSessionDetail, type RunStatusSessionKind } from "../lib/chat/run-status.ts";
import { renderRunStatusSections, type RunStatusProps } from "./chat/run-status.ts";
import { botToolsOffLabel } from "../lib/bots/tools.ts";
import { describeRoutineSchedule, formatTimestamp } from "./settings-automation.ts";
import { renderPicker } from "./settings-picker.ts";
import { renderSettingsToggle } from "./settings-toggle.ts";
import { botCallsLabel, botModelLabel, botTaggingLabel, renderBotSettings, type BotSettingsProps } from "./bot-settings.ts";
import { renderBotToolsTab, type BotToolsProps } from "./bot-tools.ts";
import { agoLabel, renderBotTriggers, TRIGGER_RUN_LABELS, type BotTriggersProps } from "./bot-triggers.ts";
import { loadViewAssets } from "../lib/view-assets.ts";
import { pruneFocusedTree, type AgentTreeNode } from "../lib/agent-tree.ts";
import "../components/activity-view.ts";
import "../components/agent-tree.ts";
import "../components/ui-sdk/menu.ts";

loadViewAssets(() => import("../styles/bots.css"));

/* ── avatar ───────────────────────────────────────────────────────────────── */

export type BotAvatarOptions = {
  /** What the face shows; an emoji has no expressions. */
  state?: BotFaceState;
  badge?: TemplateResult | typeof nothing;
  /** The call's audio level (0–1) for a large face that speaks or listens. */
  level?: () => number | undefined;
};

/** A bot's face (or its emoji, while it has one), decorative: the name and status stay in text beside it. */
export function renderBotAvatar(bot: Pick<BotView, "id" | "avatar">, size: BotFaceSize = "md", options: BotAvatarOptions = {}) {
  const look = botLook(bot);
  const badge = options.badge ?? nothing;
  if (look.kind === "emoji") {
    return html`<span class="bot-avatar bot-avatar--${size} bot-avatar--emoji" style=${`--bot-avatar-color: ${look.color}`} aria-hidden="true"><span class="bot-avatar__glyph">${look.emoji}</span>${badge}</span>`;
  }
  return html`<span class="bot-avatar bot-avatar--${size} bot-avatar--face" aria-hidden="true"><hui-bot-face size=${size} shape=${look.shape} ears=${look.ears ?? ""} .color=${look.color}
    .seed=${look.seed} state=${options.state ?? "idle"} .level=${options.level}></hui-bot-face>${badge}</span>`;
}

function activityBadge(activity: BotActivity) {
  if (activity === "done") return html`<span class="bot-avatar__badge bot-avatar__badge--done" title="Done"></span>`;
  if (activity === "sleeping") return html`<span class="bot-avatar__badge bot-avatar__badge--sleeping" title="Sleeping">z</span>`;
  if (activity === "waiting") return html`<span class="bot-avatar__badge bot-avatar__badge--waiting" title="Waiting for your answer">${icons.hand}</span>`;
  if (activity === "error") return html`<span class="bot-avatar__badge bot-avatar__badge--error" title="Failed">${icons.alertTriangle}</span>`;
  if (activity === "away") return html`<span class="bot-avatar__badge bot-avatar__badge--away" title="Unreachable">${icons.plug}</span>`;
  return nothing;
}

/* ── roster ───────────────────────────────────────────────────────────────── */

export type BotRosterProps = {
  bots: readonly BotView[];
  /** The first read is still pending; a refresh keeps the current rows. */
  loading: boolean;
  error: string;
  query: string;
  showHidden: boolean;
  /** Archived bots listed below the roster, each with Restore. */
  showArchived: boolean;
  activeBotId: string;
  menuFor: string;
  /** Pending Hide/Unhide, archive, restore or delete, so the row cannot be acted on twice. */
  pendingId: string;
  now: number;
  /** What each bot started, by bot id, as the panel's lanes and the badge count it; absent where no row draws work. */
  work?: ReadonlyMap<string, WorkQueue>;
  /** The bots whose started sessions the operator opened under their row. */
  expandedSessions?: ReadonlySet<string>;
  onToggleSessions: (botId: string) => void;
  onSelect: (bot: BotView) => void;
  /** Creates a bot at once on this machine (the gateway calls it "New Bot") and opens its chat. */
  onNew: () => void;
  /** A bot is being created: New bot waits for it. */
  creating: boolean;
  onEdit: (bot: BotView) => void;
  onSetHidden: (bot: BotView, hidden: boolean) => void;
  onArchive: (bot: BotView) => void;
  onToggleShowHidden: () => void;
  onToggleShowArchived: () => void;
  onRestore: (bot: BotView) => void;
  /** Asks before deleting a bot for good, active or archived. */
  onDelete: (bot: BotView) => void;
  /** Export…: the bot as a file HUI imports again. */
  onExport: (bot: BotView) => void;
  /** Import bot…, from the empty roster as from +. */
  onImport: () => void;
  onRetry: () => void;
  onToggleMenu: (id: string) => void;
  onCloseMenu: () => void;
};

/** Drawer handling stays with the shell, which owns the mobile navigation. */
export type RosterDrawer = { navigate: (event: Event) => void; dialog: (event: Event) => void };

function rosterMenuId(id: string): string {
  return `bot-actions-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function botRow(bot: BotView, props: BotRosterProps, drawer: RosterDrawer) {
  const active = props.activeBotId === bot.id;
  const open = props.menuFor === bot.id;
  const at = botActivityAt(bot);
  const activity = botActivity(bot, active);
  const preview = activity === "summarizing" ? "Summarizing memory…" : activity === "waiting" ? "Waiting for your answer" : botPreview(bot);
  const unread = bot.unread && !active;
  const queue = props.work?.get(bot.id);
  // A hidden bot is out of sight and an archived one has no row to open: neither offers the work it started.
  const offersWork = !bot.hidden && !bot.archived;
  const inFlight = offersWork ? queue?.inFlight ?? 0 : 0;
  const expandable = offersWork && Boolean(queue?.rows.length);
  const expanded = expandable && (props.expandedSessions?.has(bot.id) ?? false);
  return html`<div
    class="session-row-wrap session-row-host sidebar-recent-session bot-row ${active ? "sidebar-recent-session--active" : ""} ${unread ? "sidebar-recent-session--unread" : ""} ${bot.hidden ? "bot-row--hidden" : ""} ${props.pendingId === bot.id ? "sidebar-recent-session--moving" : ""}"
    data-bot-id=${bot.id} data-testid="bot-row" data-session-row-action-count="1">
    <a href=${navigationPath({ kind: "bot", id: bot.id })} class="session-row sidebar-recent-session__link bot-row__link" draggable="false"
      aria-current=${active ? "true" : "false"} aria-label=${botAccessibleName(bot, active, inFlight)}
      @click=${(event: MouseEvent) => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        drawer.navigate(event);
        props.onSelect(bot);
      }}>
      ${renderBotAvatar(bot, "sm", { state: rosterFaceState(bot, active), badge: activityBadge(activity) })}
      <span class="bot-row__text">
        <span class="bot-row__top">
          <span class="bot-row__name sidebar-recent-session__name">${bot.name}</span>
          ${inFlight ? html`<span class="bot-row__inflight" data-testid="bot-row-inflight" aria-hidden="true">${inFlight}</span>` : nothing}
          ${bot.memory?.failing ? html`<span class="bot-row__warning" title=${`Memory summaries are failing: ${bot.memory.failing.error}`}>${icons.alertTriangle}</span>` : nothing}
          <time class="bot-row__time" data-testid="bot-row-time" datetime=${at ? new Date(at).toISOString() : nothing} title=${at ? new Date(at).toLocaleString() : nothing}>${compactRelativeTime(at, props.now)}</time>
        </span>
        <span class="bot-row__bottom">
          ${bot.worker ? html`<span class="bot-row__tag bot-row__machine" title=${`Runs on ${bot.worker.name}`}>${icons.globe}<span>${bot.worker.name}</span></span>` : nothing}
          ${bot.hidden ? html`<span class="bot-row__tag">Hidden</span>` : nothing}
          <span class="bot-row__preview">${preview}</span>
        </span>
      </span>
    </a>
    <span class="sidebar-recent-session__aside session-row-aside">
      <span class="session-row-actions">
        <hui-menu class="session-menu" placement="bottom-end" distance="4" .open=${open} id=${rosterMenuId(bot.id)}
          @keydown=${closeDropdownOnEscape}
          @wa-show=${(event: Event) => { labelDropdown(event); if (!open) props.onToggleMenu(bot.id); }}
          @wa-hide=${() => { if (open) props.onCloseMenu(); }}
          @wa-select=${(event: CustomEvent<{ item: { value: string } }>) => {
            (event.currentTarget as HTMLElement).querySelector<HTMLElement>('[slot="trigger"]')?.focus();
            props.onCloseMenu();
            const action = event.detail.item.value;
            if (action === "edit") { drawer.dialog(event); props.onEdit(bot); }
            if (action === "hide") props.onSetHidden(bot, !bot.hidden);
            if (action === "export") { drawer.dialog(event); props.onExport(bot); }
            if (action === "archive") { drawer.dialog(event); props.onArchive(bot); }
            if (action === "delete") { drawer.dialog(event); props.onDelete(bot); }
          }}>
          <button slot="trigger" type="button" class="session-action session-row__menu-btn" aria-label=${`Actions for ${bot.name}`} ?disabled=${props.pendingId === bot.id}>
            <span class="session-row__more-icon" aria-hidden="true">${icons.moreHorizontal}</span>
          </button>
          <hui-menu-item value="edit" class="session-menu__item"><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.edit}</span><span class="session-menu__text">Edit bot…</span></hui-menu-item>
          <hui-menu-item value="hide" class="session-menu__item"><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.eye}</span><span class="session-menu__text">${bot.hidden ? "Unhide" : "Hide"}</span></hui-menu-item>
          <hui-menu-item value="export" class="session-menu__item"><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.download}</span><span class="session-menu__text">Export…</span></hui-menu-item>
          <div class="session-menu__separator" role="separator"></div>
          <hui-menu-item value="archive" variant="danger" class="session-menu__item session-menu__item--destructive"><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.box}</span><span class="session-menu__text">Archive…</span></hui-menu-item>
          <hui-menu-item value="delete" variant="danger" class="session-menu__item session-menu__item--destructive"><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.trash}</span><span class="session-menu__text">Delete…</span></hui-menu-item>
        </hui-menu>
      </span>
    </span>
    ${expandable ? html`<button type="button" class="bot-row-expander" aria-expanded=${String(expanded)}
      aria-label=${`${expanded ? "Collapse" : "Expand"} sessions of ${bot.name}`} @click=${() => props.onToggleSessions(bot.id)}>
      <span class="bot-row-expander__chevron" aria-hidden="true">${icons.chevronDown}</span></button>` : nothing}
  </div>
  ${expanded && queue ? botStartedSessions(bot, queue, props.now, drawer) : nothing}`;
}

/** What a bot started, outside its row so the row's hover and focus styles cannot reach it: its own chat first, then
 * the sessions it started, each with its status in words and the time it last moved. One session is listed once. A
 * plain click closes the navigation drawer first, then the shell's delegated listener opens the link, as every
 * in-app row does on a phone. */
function botStartedSessions(bot: BotView, queue: WorkQueue, now: number, drawer: RosterDrawer) {
  const at = botActivityAt(bot);
  const seen = new Set<string>([bot.sessionId]);
  return html`<ul class="bot-row-children" aria-label=${`Sessions ${bot.name} started`}>
    <li><a class="bot-row-child bot-row-child--chat" href=${navigationPath({ kind: "bot", id: bot.id })} @click=${(event: MouseEvent) => drawer.navigate(event)}>
      <span class="bot-row-child__icon" aria-hidden="true">${icons.messageSquare}</span>
      <span class="bot-row-child__title">Chat with ${bot.name}</span>
      <time class="bot-row-child__time" datetime=${at ? new Date(at).toISOString() : nothing}>${compactRelativeTime(at, now)}</time>
    </a></li>
    ${queue.rows.flatMap((row) => {
      const { session } = row;
      if (seen.has(session.id)) return [];
      seen.add(session.id);
      return [html`<li><a class="bot-row-child" href=${navigationPath({ kind: "session", id: session.id })} @click=${(event: MouseEvent) => drawer.navigate(event)}>
        <span class="bot-row-child__title">${session.title}</span>
        ${statusWord(workDotTone(row), sessionStatusLabel(session))}
        <time class="bot-row-child__time" datetime=${session.updatedAt}>${compactRelativeTime(Date.parse(session.updatedAt), now)}</time>
      </a></li>`];
    })}
  </ul>`;
}

/** An archived bot keeps its chat and memory but has no chat to open until
 * it is restored, so its row is not a link. Restore brings it back; Delete,
 * after a confirmation, removes it for good. */
function archivedRow(bot: BotView, props: BotRosterProps, drawer: RosterDrawer) {
  const pending = props.pendingId === bot.id;
  return html`<li class="bot-archived-row" data-bot-id=${bot.id}>
    ${renderBotAvatar(bot, "sm", { state: "offline" })}
    <span class="bot-archived-row__text">
      <span class="bot-archived-row__name">${bot.name}</span>
      <span class="bot-archived-row__meta">${bot.title || botPreview(bot)}</span>
    </span>
    <button type="button" class="btn btn--sm bot-archived-row__restore" ?disabled=${pending} aria-label=${`Restore ${bot.name}`}
      @click=${() => props.onRestore(bot)}>${pending ? "Restoring…" : "Restore"}</button>
    <button type="button" class="btn btn--sm bot-archived-row__delete" ?disabled=${pending} aria-label=${`Delete ${bot.name}`} title="Delete"
      @click=${(event: Event) => { drawer.dialog(event); props.onDelete(bot); }}>${icons.trash}</button>
  </li>`;
}

/** Show hidden (N) and Show archived (N), each only while some are; then,
 * while Show archived is on, the archived bots with Restore and Delete. */
function renderRosterToggles(props: BotRosterProps, drawer: RosterDrawer) {
  const hidden = hiddenBotCount(props.bots);
  const archived = archivedBotCount(props.bots);
  if (!hidden && !archived) return nothing;
  const rows = props.showArchived && archived ? archivedRosterBots(props.bots, props.query) : [];
  return html`<div class="bot-roster__toggles">
      ${hidden ? html`<button type="button" class="bot-roster__hidden-toggle" aria-pressed=${String(props.showHidden)} @click=${props.onToggleShowHidden}>
        ${icons.eye}<span>Show hidden (${hidden})</span></button>` : nothing}
      ${archived ? html`<button type="button" class="bot-roster__hidden-toggle" aria-pressed=${String(props.showArchived)} @click=${props.onToggleShowArchived}>
        ${icons.box}<span>Show archived (${archived})</span></button>` : nothing}
    </div>
    ${props.showArchived && archived ? html`<section class="bot-roster__archived" aria-label="Archived bots">
      ${rows.length
        ? html`<ul class="bot-roster__archived-list">${rows.map((bot) => archivedRow(bot, props, drawer))}</ul>`
        : html`<p class="sidebar-list__note" role="status">No matching archived bots.</p>`}
    </section>` : nothing}`;
}

export function renderBotRoster(props: BotRosterProps, drawer: RosterDrawer) {
  const known = props.bots.filter((bot) => !bot.archived);
  if (!known.length) {
    if (props.error) {
      return html`<div class="sidebar-empty bot-roster__state"><p class="sidebar-list__note is-error" role="alert">${props.error}</p>
        <button type="button" class="btn btn--sm" @click=${props.onRetry}>Retry</button></div>`;
    }
    if (props.loading) return html`<p class="sidebar-list__note" role="status">Loading bots…</p>`;
    const archived = archivedBotCount(props.bots);
    return html`<div class="sidebar-empty bot-roster__empty">
      <p class="bot-roster__empty-title">${archived ? "No active bots" : "No bots yet"}</p>
      <p class="sidebar-list__note">${archived
        ? `${archived === 1 ? "One archived bot keeps its chat and memory" : `${archived} archived bots keep their chats and memory`}; Show archived lists ${archived === 1 ? "it" : "them"} to restore or delete.`
        : "A bot is a named agent with one permanent chat, its own model and a memory that summarizes older messages by itself. Routines can message it on a schedule."}</p>
      <div class="bot-roster__empty-actions">
        <button type="button" class="btn btn--sm bot-roster__new" ?disabled=${props.creating} aria-busy=${props.creating ? "true" : "false"}
          @click=${(event: Event) => { drawer.navigate(event); props.onNew(); }}>${icons.plus}<span>${props.creating ? "Creating…" : "New bot"}</span></button>
        <button type="button" class="btn btn--sm bot-roster__import" @click=${(event: Event) => { drawer.dialog(event); props.onImport(); }}>${icons.fileText}<span>Import bot…</span></button>
      </div>
    </div>
    ${renderRosterToggles(props, drawer)}`;
  }
  const rows = rosterBots(props.bots, { query: props.query, showHidden: props.showHidden });
  return html`${props.error ? html`<p class="sidebar-list__note is-error" role="alert">${props.error} <button type="button" class="btn btn--sm" @click=${props.onRetry}>Retry</button></p>` : nothing}
    <div class="session-group__rows sidebar-recent-sessions__list bot-roster__rows">
      ${rows.length
        ? repeat(rows, (bot) => bot.id, (bot) => botRow(bot, props, drawer))
        : html`<p class="sidebar-list__note" role="status">${props.query.trim() ? "No matching bots." : "Every bot is hidden."}</p>`}
    </div>
    ${renderRosterToggles(props, drawer)}`;
}

/* ── new bot ──────────────────────────────────────────────────────────────── */

/** A remote worker a new bot can be created on (Settings → Workers). */
export type BotPlace = { id: string; name: string; state: WorkerState };

export type NewBotButtonProps = {
  /** None: the menu's New bot creates it on this machine. */
  workers: readonly BotPlace[];
  /** New bot, without workers. */
  onNew: () => void;
  /** A menu choice: creates the bot at once on the worker with this id, or on this machine (undefined). */
  onCreate: (worker: string | undefined) => void;
  /** Import bot…: one from another platform's template, or a HUI export. */
  onImport: () => void;
  /** The menu opens: a chance to read the workers' state again. */
  onOpen?: () => void;
  /** After a choice, as the roster's other actions close the mobile drawer. */
  closeDrawer: (event: Event) => void;
  /** A bot is being created: + waits for it. */
  creating?: boolean;
};

/**
 * The roster's +, a small menu: New bot, then Import bot…. While a remote worker exists New bot is New bot on Local or on
 * each worker, and a choice creates the bot there at once: a bot stays on the machine it is created on.
 */
export function renderNewBotButton(props: NewBotButtonProps) {
  const busy = Boolean(props.creating);
  return html`<hui-menu class="session-menu new-bot-menu" placement="bottom-end" distance="4" @keydown=${closeDropdownOnEscape}
    @wa-show=${(event: Event) => { labelDropdown(event); props.onOpen?.(); }}
    @wa-select=${(event: CustomEvent<{ item: { value: string } }>) => {
      const value = event.detail.item.value;
      if (value === IMPORT_BOT) props.onImport();
      else if (!props.workers.length) props.onNew();
      else props.onCreate(value === NEW_BOT_LOCAL ? undefined : value);
      props.closeDrawer(event);
    }}>
    <button slot="trigger" type="button" aria-label="New bot" title="New bot" data-new-bot-trigger ?disabled=${busy} aria-busy=${busy ? "true" : "false"}>${icons.plus}</button>
    ${props.workers.length ? html`<hui-menu-item value=${NEW_BOT_LOCAL} class="session-menu__item"><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.terminal}</span><span class="session-menu__text">New bot on Local</span></hui-menu-item>
    ${props.workers.map((worker) => html`<hui-menu-item value=${worker.id} class="session-menu__item"><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.globe}</span><span class="session-menu__text">New bot on ${worker.name}${worker.state === "connected"
      ? nothing
      : html` <span class="settings-row__muted">· ${worker.state === "error" ? "offline" : worker.state}</span>`}</span></hui-menu-item>`)}`
      : html`<hui-menu-item value=${NEW_BOT_LOCAL} class="session-menu__item"><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.plus}</span><span class="session-menu__text">New bot</span></hui-menu-item>`}
    <div class="session-menu__separator" role="separator"></div>
    <hui-menu-item value=${IMPORT_BOT} class="session-menu__item"><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.fileText}</span><span class="session-menu__text">Import bot…</span></hui-menu-item>
  </hui-menu>`;
}

/** The menu item for this machine, and Import bot…; worker ids are UUIDs, so they never collide with either. */
const NEW_BOT_LOCAL = "local";
const IMPORT_BOT = "import";

/* ── chat placeholder (no bot or no chat yet) ─────────────────────────────── */

export type BotPlaceholderProps = {
  title: string;
  message: string;
  tone: "status" | "alert";
  mobileNav: boolean;
  onRetry?: () => void;
  /** The action's label; "Retry" unless the placeholder offers something else. */
  actionLabel?: string;
  onToggleNavigation: (event: Event) => void;
};

export function renderBotPlaceholder(props: BotPlaceholderProps) {
  return html`<div class="bot-workspace bot-workspace--placeholder">
    <header class="transcript__head chat-pane__header bot-workspace__header">
      <div class="chat-pane__header-leading">
        ${props.mobileNav ? html`<button class="btn btn--ghost btn--icon chat-icon-btn chat-pane__nav-toggle" type="button" aria-label="Open navigation"
          aria-controls="primary-navigation-drawer" aria-expanded="false" @click=${props.onToggleNavigation}>${icons.menu}</button>` : nothing}
        <div class="transcript__identity chat-pane__crumbs"><h2 class="transcript__title chat-pane__session-title">${props.title}</h2></div>
      </div>
    </header>
    <div class="agent-chat__empty bot-workspace__message" role=${props.tone}>
      <span>${props.message}</span>
      ${props.onRetry ? html`<button type="button" class="btn btn--sm" @click=${props.onRetry}>${props.actionLabel ?? "Retry"}</button>` : nothing}
    </div>
  </div>`;
}

/* ── Bots landing board ──────────────────────────────────────────────────── */

export type BotsBoardProps = {
  board: BotsBoard;
  mobileNav: boolean;
  onToggleNavigation: (event: Event) => void;
  onOpenBot: (botId: string) => void;
  onOpenSession: (sessionId: string) => void;
  onCreate: () => void;
};

/** A plain left click opens the board's link in the app; a key, Ctrl, ⌘, Shift or middle click keeps the browser's. */
function followsBoardLink(event: MouseEvent): boolean {
  return event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
}

function outputIcon(kind: BotsBoardOutput["kind"]) {
  if (kind === "pull-requests") return brandMarks.pullRequest;
  if (kind === "routines") return icons.calendarClock;
  return icons.messageSquare;
}

function renderBoardBot(card: BotsBoardBot, props: BotsBoardProps) {
  const { bot } = card;
  const activity = card.activityLabel;
  const title = bot.title ? `, ${bot.title}` : "";
  const sessionLabel = card.sessions === 0 ? "No sessions" : `${card.sessions} ${card.sessions === 1 ? "session" : "sessions"}`;
  const inFlightLabel = card.inFlight > 0 ? `, ${card.inFlight} in flight` : "";
  return html`<li class="bot-board__cell bot-board__cell--bot" style=${`--bot-color: ${card.color}`}>
    <a class="bot-card" href=${navigationPath({ kind: "bot", id: bot.id })} data-bot-id=${bot.id}
      aria-label=${`Open ${card.name}'s chat${title}: ${activity}, ${sessionLabel}${inFlightLabel}`}
      @click=${(event: MouseEvent) => {
        if (!followsBoardLink(event)) return;
        event.preventDefault();
        props.onOpenBot(bot.id);
      }}>
      ${renderBotAvatar(bot, "sm", { state: rosterFaceState(bot, false), badge: activityBadge(card.activity) })}
      <span class="bot-card__body">
        <span class="bot-card__name">${card.name}</span>
        <span class="bot-card__meta">${bot.title ? `${bot.title} · ${activity}` : activity}</span>
        <span class="bot-card__stats">
          <span class="bot-card__stat">${sessionLabel}</span>
          ${card.inFlight > 0 ? html`<span class="bot-card__stat bot-card__stat--inflight">${card.inFlight} in flight</span>` : nothing}
        </span>
      </span>
    </a>
  </li>`;
}

/** One delegated session: a project-style card naming where it runs, the bot that started it and what it is doing. */
function renderBoardSession(session: BotsBoardSession, props: BotsBoardProps) {
  const worker = session.worker ? ` on ${session.worker}` : "";
  const pullRequest = session.pullRequest ? `, ${session.pullRequest}` : "";
  return html`<li class="bot-board__cell bot-board__cell--session" style=${`--bot-color: ${session.color}`}>
    <a class="session-card" href=${navigationPath({ kind: "session", id: session.sessionId })}
      data-bot-id=${session.botId}
      aria-label=${`Open ${session.title} by ${session.botName} in ${session.workspaceName} (${session.workspacePath})${worker}: ${session.statusText}, ${session.laneLabel}${pullRequest}`}
      @click=${(event: MouseEvent) => {
        if (!followsBoardLink(event)) return;
        event.preventDefault();
        props.onOpenSession(session.sessionId);
      }}>
      <span class="session-card__head">
        <span class="session-card__icon" aria-hidden="true">${icons.folder}</span>
        <span class="session-card__workspace">
          <span class="session-card__name">${session.workspaceName}</span>
          <span class="session-card__path">${session.workspacePath}</span>
        </span>
        ${session.worker ? html`<span class="session-card__worker">${session.worker}</span>` : nothing}
      </span>
      <span class="session-card__inset">
        <span class="session-card__bot">
          <span class="session-card__dot" aria-hidden="true"></span>
          <span class="session-card__bot-name">${session.botName}</span>
        </span>
        <span class="session-card__title">${session.title}</span>
      </span>
      <span class="session-card__footer">
        <span class="session-card__status">${session.statusText}</span>
        <span class="session-card__lane" data-lane=${session.lane}>${session.laneLabel}</span>
        ${session.pullRequest ? html`<span class="session-card__pr">${session.pullRequest}</span>` : nothing}
      </span>
    </a>
  </li>`;
}

function renderBoardOutput(output: BotsBoardOutput) {
  return html`<li class="bot-board__cell">
    <div class="output-card" data-output=${output.kind}>
      <span class="output-card__icon" aria-hidden="true">${outputIcon(output.kind)}</span>
      <span class="output-card__body">
        <span class="output-card__label">${output.label}</span>
        <span class="output-card__count">${output.count}</span>
        <span class="output-card__detail">${output.detail}</span>
      </span>
    </div>
  </li>`;
}

/** The empty board's illustration: ghost cards in the three rows, decorative only, with no invented data. */
function renderBoardGhost() {
  const three = [0, 1, 2];
  return html`<div class="bot-board__tray bot-board__tray--ghost" aria-hidden="true">
    <div class="bot-board__lane">
      <h3 class="bot-board__lane-title">Your bots</h3>
      <div class="bot-board__ghost-cards bot-board__ghost-cards--bots">
        ${three.map(() => html`<div class="bot-board__ghost-card">
          <span class="bot-board__ghost-face"></span>
          <span class="bot-board__ghost-line"></span>
          <span class="bot-board__ghost-line bot-board__ghost-line--short"></span>
        </div>`)}
      </div>
      <p class="bot-board__ghost-note">A bot with a name and a memory</p>
    </div>
    <span class="bot-board__connector"></span>
    <div class="bot-board__lane">
      <h3 class="bot-board__lane-title">Delegated sessions</h3>
      <div class="bot-board__ghost-cards bot-board__ghost-cards--sessions">
        ${three.map(() => html`<div class="bot-board__ghost-card">
          <span class="bot-board__ghost-line bot-board__ghost-line--short"></span>
          <span class="bot-board__ghost-block"></span>
          <span class="bot-board__ghost-line"></span>
        </div>`)}
      </div>
      <p class="bot-board__ghost-note">Sessions it starts for you</p>
    </div>
    <span class="bot-board__connector"></span>
    <div class="bot-board__lane">
      <h3 class="bot-board__lane-title">Outputs</h3>
      <div class="bot-board__ghost-cards bot-board__ghost-cards--outputs">
        ${three.map(() => html`<div class="bot-board__ghost-card">
          <span class="bot-board__ghost-line bot-board__ghost-line--short"></span>
          <span class="bot-board__ghost-line"></span>
        </div>`)}
      </div>
      <p class="bot-board__ghost-note">Pull requests · Routines · Sessions</p>
    </div>
  </div>`;
}

export function renderBotsBoard(props: BotsBoardProps) {
  const { board } = props;
  const intro = board.empty
    ? html`<div class="bot-board__intro">
        <div class="bot-board__intro-copy">
          <h2 class="bot-board__title">Your first bot starts here</h2>
          <p class="bot-board__lead">A bot is a named agent with one permanent chat, its own model, a memory and a workspace. Create one and it asks what to call it.</p>
        </div>
        <button type="button" class="btn primary bot-board__create" @click=${props.onCreate}>Create a bot</button>
      </div>`
    : html`<div class="bot-board__intro">
        <div class="bot-board__intro-copy">
          <h2 class="bot-board__title">Bots at a glance</h2>
          <p class="bot-board__lead">Every bot you run, every session it delegates to, and what comes out of it.</p>
        </div>
        <button type="button" class="btn primary bot-board__create" @click=${props.onCreate}>Create a bot</button>
      </div>`;
  return html`<div class="bot-workspace bot-workspace--board" data-testid="bots-board">
    <header class="transcript__head chat-pane__header bot-workspace__header">
      <div class="chat-pane__header-leading">
        ${props.mobileNav ? html`<button class="btn btn--ghost btn--icon chat-icon-btn chat-pane__nav-toggle" type="button" aria-label="Open navigation"
          aria-controls="primary-navigation-drawer" aria-expanded="false" @click=${props.onToggleNavigation}>${icons.menu}</button>` : nothing}
        <div class="transcript__identity chat-pane__crumbs"><h2 class="transcript__title chat-pane__session-title">Bots</h2></div>
      </div>
    </header>
    <div class="bot-board">
      <div class="bot-board__inner">
        ${intro}
        ${board.empty ? renderBoardGhost() : html`<div class="bot-board__tray">
          <section class="bot-board__lane bot-board__lane--bots" aria-labelledby="bots-board-lane-bots">
            <h3 class="bot-board__lane-title" id="bots-board-lane-bots">Your bots</h3>
            <ul class="bot-board__cards bot-board__cards--bots" aria-labelledby="bots-board-lane-bots">${board.bots.map((card) => renderBoardBot(card, props))}</ul>
            ${board.bots.length ? nothing : html`<p class="bot-board__empty-note">No bots to show</p>`}
          </section>
          <span class="bot-board__connector" aria-hidden="true"></span>
          <section class="bot-board__lane bot-board__lane--sessions" aria-labelledby="bots-board-lane-sessions">
            <h3 class="bot-board__lane-title" id="bots-board-lane-sessions">Delegated sessions</h3>
            <ul class="bot-board__cards bot-board__cards--sessions" aria-labelledby="bots-board-lane-sessions">${board.sessions.map((session) => renderBoardSession(session, props))}</ul>
            ${board.sessions.length ? nothing : html`<p class="bot-board__empty-note">No delegated sessions yet. Sessions your bots start appear here.</p>`}
          </section>
          <span class="bot-board__connector" aria-hidden="true"></span>
          <section class="bot-board__lane bot-board__lane--outputs" aria-labelledby="bots-board-lane-outputs">
            <h3 class="bot-board__lane-title" id="bots-board-lane-outputs">Outputs</h3>
            <ul class="bot-board__cards bot-board__cards--outputs" aria-labelledby="bots-board-lane-outputs">${board.outputs.map(renderBoardOutput)}</ul>
          </section>
        </div>`}
      </div>
    </div>
  </div>`;
}

/* ── side panel ───────────────────────────────────────────────────────────── */

export type BotPanelProps = {
  bot: BotView;
  id: string;
  /** The bot's overview, or a page one of its rows opened. */
  view: BotPanelView;
  /** The row that opened the page showing (its `data-panel-link`): a section's + opens its page on the add form. */
  openedFrom?: string;
  /** Narrow layouts show the panel as a sheet over the chat; a sheet neither resizes nor expands. */
  sheet: boolean;
  /** Expand is offered: docked, and no call is under way (a call shows over the chat, which an expanded panel hides). */
  expandable: boolean;
  /** The panel fills the bot's view, its chat hidden underneath. */
  expanded: boolean;
  /** Its width beside the chat, as the operator left it. */
  width: number;
  timezone: string;
  /** What the bot started, in the overview's Work lanes or foldable tree, and whether its rows past the cap are open. */
  work: {
    queue: WorkQueue;
    expanded: boolean;
    onToggle: () => void;
    tree?: AgentTreeNode;
    mode?: "lanes" | "tree";
    onMode?: (mode: "lanes" | "tree") => void;
    /** The Work Tree shows finished branches too, rather than folding them behind `Show N finished`. */
    treeShowFinished?: boolean;
    onTreeShowFinished?: () => void;
  };
  /** The bot chat's Run status, reported by its own pane: its Goal, Plan, Helpers and Watchers, drawn under Work. */
  runStatus?: RunStatusProps;
  /** A Work row's session: opens its chat in the app. */
  onOpenSession: (sessionId: string) => void;
  /** The profile's Call, while the bot can be called: the same call the chat header's ⋯ menu holds (`Call <bot>` /
   * `Return to the call`), which an expanded panel hides with the chat's header. */
  call?: TemplateResult;
  onView: (view: BotPanelView, from?: string) => void;
  onClose: () => void;
  onExpand: (expanded: boolean) => void;
  /** The width a drag or the keys settled on, already within the room the chat leaves. */
  onResize: (width: number) => void;
  routines: {
    automation: AutomationSnapshot | undefined;
    error: string;
    pending: boolean;
    formError: string;
    actionError: string;
    onCreate: (input: AutomationTaskInput) => Promise<boolean>;
    onFormError: (message: string) => void;
    onSetEnabled: (task: AutomationTask, enabled: boolean) => void;
    onRun: (task: AutomationTask) => void;
    onDelete: (task: AutomationTask) => void;
    onRetry: () => void;
  };
  /** The Tools page's state and actions (`BotToolsController.props`). */
  tools: Omit<BotToolsProps, "bot">;
  facts?: { state: BotFactsState } & BotFactsActions;
  /** The overview's cost: its chat's and subagents' spend, until it is first read. */
  usage: { botId: string; usage?: UsageTotals; error: string };
  /** The triggers, on the overview and their page (`BotTriggersController.props`). */
  triggers: Omit<BotTriggersProps, "bot" | "now">;
  /** The Settings page: everything but the bot, the ids and its face, which the panel supplies. */
  settings: Omit<BotSettingsProps, "bot" | "id" | "face">;
};

const VIEW_TITLES: Record<Exclude<BotPanelView, "overview">, string> = { activity: "Activity", routines: "Routines", triggers: "Triggers", tools: "Tools & skills", settings: "Settings", facts: "Memory" };

const playIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 3 20 12 6 21 6 3"></polygon></svg>`;
/** Lucide maximize-2 and minimize-2, as the Work pane's. */
const expandIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6" /><path d="m21 3-7 7" /><path d="m3 21 7-7" /><path d="M9 21H3v-6" /></svg>`;
const restoreIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14 10 7-7" /><path d="M20 10h-6V4" /><path d="m3 21 7-7" /><path d="M4 14h6v6" /></svg>`;

/* ── the routines page ── */

function renderRoutine(task: AutomationTask, props: BotPanelProps) {
  const { routines } = props;
  return html`<li class="bot-routine ${task.enabled ? "" : "bot-routine--paused"}" data-routine=${task.id}>
    <div class="bot-routine__head">
      <span class="bot-routine__name">${task.name}</span>
      ${renderSettingsToggle(`Enable ${task.name}`, task.enabled, (checked) => routines.onSetEnabled(task, checked), routines.pending)}
    </div>
    <p class="bot-routine__meta">${routineWhen(task)}</p>
    ${renderRoutineFacts(task, props)}
    <p class="bot-routine__prompt" title=${task.prompt}>${task.prompt}</p>
    <div class="bot-routine__actions">
      <button type="button" class="btn btn--sm bot-routine__run" ?disabled=${routines.pending} aria-label=${`Run now: ${task.name}`} @click=${() => routines.onRun(task)}>${playIcon}<span>Run now</span></button>
      <button type="button" class="btn btn--sm btn--ghost bot-routine__delete" ?disabled=${routines.pending} aria-label=${`Delete ${task.name}`} @click=${() => routines.onDelete(task)}>${icons.trash}<span>Delete</span></button>
    </div>
  </li>`;
}

/** "Daily at 08:00 · next Tomorrow 08:00", or "… · paused". */
function routineWhen(task: AutomationTask): string {
  return `${describeRoutineSchedule(task.schedule)} · ${task.enabled ? `next ${formatTimestamp(task.nextRunAt)}` : "paused"}`;
}

/** Who made a routine when the bot did, and a temporary routine's limits: "made by @ada", "until 18:00", "3 runs left". */
function renderRoutineFacts(task: AutomationTask, props: BotPanelProps) {
  const facts = routineFacts(task, { handle: (botId) => (botId === props.bot.id ? props.bot.handle : undefined), timeZone: props.timezone });
  return facts.length
    ? html`<ul class="bot-routine__facts" aria-label=${`About ${task.name}`}>${facts.map((fact) => html`<li class="bot-routine__fact">${fact}</li>`)}</ul>`
    : nothing;
}

function renderRun(run: AutomationRun) {
  const recovery = automationRunRecoveryDetail(run, formatTimestamp);
  return html`<li class="bot-run" data-run=${run.id} data-status=${run.status}>
    <div class="bot-run__head"><span class="bot-run__name">${run.taskName}</span><span class="bot-run__status">${automationRunLabel(run)}</span></div>
    <p class="bot-run__facts">${run.source === "manual" ? "Run now" : "Scheduled"} · ${formatTimestamp(run.startedAt ?? run.createdAt)}</p>
    ${recovery ? html`<p class="bot-run__body">${recovery}</p>` : nothing}
    ${run.summary ? html`<p class="bot-run__body">${run.summary}</p>` : nothing}
    ${run.error ? html`<p class="bot-run__body bot-run__body--error" role="alert">${run.error}</p>` : nothing}
  </li>`;
}

function formText(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function submitRoutine(event: SubmitEvent, props: BotPanelProps) {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  const data = new FormData(form);
  const { routines } = props;
  try {
    const name = formText(data, "name");
    if (!name) throw new RoutineFormError("Name the routine.");
    const prompt = formText(data, "prompt");
    if (!prompt) throw new RoutineFormError("Write what the routine sends to the bot.");
    const cadence = formText(data, "cadence");
    const schedule = routineSchedule({
      cadence,
      every: formText(data, "every"),
      unit: formText(data, "unit"),
      time: formText(data, cadence === "weekly" ? "weeklyTime" : "dailyTime"),
      weekday: formText(data, "weekday"),
      at: formText(data, "at"),
    }, props.timezone);
    // Only an accepted routine clears the form; a refusal keeps the input.
    void routines.onCreate({ name, description: "", sessionId: props.bot.sessionId, prompt, schedule, enabled: true }).then((created) => {
      if (created) form.reset();
    });
  } catch (error) {
    routines.onFormError(error instanceof RoutineFormError ? error.message : "Could not read the routine form.");
  }
}

function renderRoutineForm(props: BotPanelProps, open: boolean) {
  const { routines } = props;
  const cadences = [["every", "Every"], ["daily", "Daily"], ["weekly", "Weekly"], ["once", "Once"]] as const;
  return html`<details class="bot-routine-form" ?open=${open}>
    <summary class="bot-routine-form__summary">${icons.plus}<span>Add routine</span></summary>
    <form class="bot-routine-form__body" novalidate @submit=${(event: SubmitEvent) => submitRoutine(event, props)}>
      <label class="bot-field"><span class="bot-field__label">Name</span>
        <input class="settings-input" name="name" type="text" maxlength="200" placeholder="Inbox digest" autocomplete="off" /></label>
      <label class="bot-field"><span class="bot-field__label">Prompt</span>
        <textarea class="settings-input" name="prompt" rows="3" maxlength="20000" placeholder="What should the bot do each time?"></textarea></label>
      <fieldset class="bot-field bot-routine-form__schedule">
        <legend class="bot-field__label">Schedule</legend>
        <div class="settings-segmented bot-routine-form__cadence">
          ${cadences.map(([value, label]) => html`<label class="settings-segmented__btn"><input type="radio" name="cadence" value=${value} ?checked=${value === "daily"} /><span>${label}</span></label>`)}
        </div>
        <div class="bot-routine-form__when bot-routine-form__when--every">
          <label class="bot-routine-form__inline"><span>Every</span><input class="settings-input" name="every" type="number" min="1" step="1" value="1" aria-label="Repeat every" /></label>
          <span class="bot-routine-form__choice">${renderPicker({
            label: "Interval unit",
            name: "unit",
            value: "hours",
            options: [
              { value: "minutes", label: "minutes" },
              { value: "hours", label: "hours" },
              { value: "days", label: "days" },
            ],
            showOptionTooltips: false,
          })}</span>
        </div>
        <div class="bot-routine-form__when bot-routine-form__when--daily">
          <label class="bot-routine-form__inline"><span>At</span><hui-time-field class="settings-input" name="dailyTime" value="08:00" default-value="08:00" label="Daily time"></hui-time-field></label>
        </div>
        <div class="bot-routine-form__when bot-routine-form__when--weekly">
          <span class="bot-routine-form__choice">${renderPicker({
            label: "Day of the week",
            name: "weekday",
            value: "1",
            options: ROUTINE_WEEKDAYS.map((day, index) => ({ value: String(index), label: day })),
            showOptionTooltips: false,
          })}</span>
          <label class="bot-routine-form__inline"><span>at</span><hui-time-field class="settings-input" name="weeklyTime" value="09:00" default-value="09:00" label="Weekly time"></hui-time-field></label>
        </div>
        <div class="bot-routine-form__when bot-routine-form__when--once">
          <label class="bot-routine-form__inline"><span>On</span><hui-date-field class="settings-input" name="at" granularity="minute" label="Run once at"></hui-date-field></label>
        </div>
        <p class="bot-field__hint">Times are in ${props.timezone}.</p>
      </fieldset>
      ${routines.formError ? html`<p class="bot-field__error" role="alert">${routines.formError}</p>` : nothing}
      <div class="bot-routine-form__actions"><button type="submit" class="btn primary btn--sm" ?disabled=${routines.pending}>Add routine</button></div>
    </form>
  </details>`;
}

/** Reading the routines, or why they could not be read. */
function renderRoutinesState(props: BotPanelProps) {
  const { routines } = props;
  return routines.error
    ? html`<div class="bot-panel__state" role="alert">${routines.error} <button type="button" class="btn btn--sm" @click=${routines.onRetry}>Retry</button></div>`
    : html`<p class="bot-panel__state" role="status">Reading routines…</p>`;
}

function renderRoutinesView(props: BotPanelProps) {
  const { routines } = props;
  if (!routines.automation) return renderRoutinesState(props);
  const tasks = botRoutines(routines.automation, props.bot.sessionId);
  const runs = botRoutineRuns(routines.automation, props.bot.sessionId);
  return html`
    ${routines.actionError ? html`<p class="bot-field__error" role="alert">${routines.actionError}</p>` : nothing}
    ${tasks.length
      ? html`<ul class="bot-routines" aria-label="Routines">${tasks.map((task) => renderRoutine(task, props))}</ul>`
      : html`<p class="bot-panel__hint">No routines yet. A routine sends its prompt to ${props.bot.name}'s chat on a schedule, marked with its name.</p>`}
    ${renderRoutineForm(props, tasks.length === 0 || props.openedFrom === "routines-add")}
    <section class="bot-panel__section" aria-labelledby=${`${props.id}-runs`}>
      <h3 class="bot-panel__heading" id=${`${props.id}-runs`}>Latest runs</h3>
      ${runs.length
        ? html`<ul class="bot-runs">${runs.map(renderRun)}</ul>`
        : html`<p class="bot-panel__hint">Runs appear here with their outcome.</p>`}
      ${runs.some((run) => run.status === "running") ? html`<p class="bot-panel__hint" role="status">A run is in progress.</p>` : nothing}
    </section>
    ${routines.automation && routines.error ? html`<p class="bot-field__error" role="alert">Refresh failed: ${routines.error}</p>` : nothing}`;
}

/* ── the overview ── */

/** A section of the overview: its heading, what it counts, and a + that opens its page on the add form. */
function overviewHead(props: BotPanelProps, section: string, title: string, add?: { label: string; view: BotPanelView }, note?: string) {
  return html`<div class="bot-overview__head">
    <h3 class="bot-panel__heading" id=${`${props.id}-overview-${section}`}>${title}</h3>
    ${note ? html`<span class="bot-overview__counts">${note}</span>` : nothing}
    ${add ? html`<button type="button" class="btn btn--ghost btn--icon chat-icon-btn bot-overview__add" data-panel-link=${`${section}-add`}
      aria-label=${add.label} title=${add.label} @click=${() => props.onView(add.view, `${section}-add`)}>${icons.plus}</button>` : nothing}
  </div>`;
}

/** A row that opens a page: what it is, and a line about it. Its switch, when it has one, sits beside it. */
function overviewLink(props: BotPanelProps, view: BotPanelView, link: string, name: string, meta: unknown, tone = "") {
  return html`<button type="button" class="bot-overview__link" data-panel-link=${link} @click=${() => props.onView(view, link)}>
    <span class="bot-overview__name">${name}</span>
    <span class="bot-overview__meta ${tone}">${meta}</span>
  </button>`;
}

/** Face, name, role and what it is doing, then Call and Edit, as a Dots profile opens. */
function renderProfile(props: BotPanelProps) {
  const { bot } = props;
  const activity = botActivityLabel(bot, true);
  const meta = [bot.title, `${activity.charAt(0).toUpperCase()}${activity.slice(1)}`, bot.worker ? `on ${bot.worker.name}` : ""].filter(Boolean).join(" · ");
  return html`<section class="bot-profile" aria-labelledby=${`${props.id}-name`}>
    ${renderBotAvatar(bot, "lg", { state: rosterFaceState(bot, true) })}
    <h2 class="bot-profile__name" id=${`${props.id}-name`}>${bot.name}</h2>
    <p class="bot-profile__meta">${meta}</p>
    <div class="bot-profile__actions">
      ${props.call ?? nothing}
      <button type="button" class="btn btn--ghost btn--icon chat-icon-btn bot-profile__edit" data-panel-link="settings-profile"
        aria-label=${`Edit ${bot.name}`} title=${`Edit (${botSettingsShortcutLabel()})`} @click=${() => props.onView("settings", "settings-profile")}>${icons.edit}</button>
    </div>
  </section>`;
}

/** A lane's dot takes the row's attention tone from the sidebar's own status owner (`sessionGlyph`), a live turn's
 * busy mark while it works, and the quiet tone at rest. */
function workDotTone(row: WorkRow): string {
  return sessionGlyph(row.session).attention?.tone ?? (row.lane === "working" ? "busy" : "rest");
}

/** A session row's status in words, in both bot lists: what it is doing, for a reader who is not reading the lane or
 * the dot's colour. Its tone is the row's own `workDotTone`, the mapping the panel's dot paints, so the word and the
 * dot never disagree. */
function statusWord(tone: string, label: string) {
  return html`<span class="bot-status-word" data-tone=${tone}>${label}</span>`;
}

/** The glyph a Work row leads with, read from the lane the queue already put it in: a question, a failure or a machine
 * out of reach, a turn at work, an unread result, or a quiet rest. */
function workKind(row: WorkRow): RunStatusSessionKind {
  if (row.lane === "working") return "running";
  if (row.lane === "needs-you") {
    if (row.session.status === "waiting") return "waiting";
    return row.session.status === "disconnected" ? "away" : "failed";
  }
  return row.session.unread ? "unread" : "idle";
}

function workKindIcon(kind: RunStatusSessionKind) {
  if (kind === "waiting") return icons.messageSquare;
  if (kind === "failed" || kind === "away") return icons.alertTriangle;
  if (kind === "running") return html`<span class="session-run-spinner" aria-hidden="true"></span>`;
  if (kind === "unread") return html`<span class="bot-work__unread-dot" aria-hidden="true"></span>`;
  return icons.circle;
}

/** A session the bot started, two lines the operator can scan: what it is and how far it got, then its state word and
 * the one line the Run status section's rows print for the same session. A plain click opens it in the app, as a
 * session row's does; a key, Ctrl, ⌘, Shift or middle click keeps the link's own behaviour. */
function renderWorkRow(props: BotPanelProps, row: WorkRow, now: number) {
  const { session } = row;
  const tone = workDotTone(row);
  const kind = workKind(row);
  const detail = childSessionDetail(session, row.lane === "recent" ? "idle" : row.lane);
  return html`<li class="bot-overview__row bot-work__row" data-lane=${row.lane}>
    <a class="bot-work__link" href=${navigationPath({ kind: "session", id: session.id })} data-work-tone=${tone}
      @click=${(event: MouseEvent) => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        props.onOpenSession(session.id);
      }}>
      <span class="bot-work__icon" data-kind=${kind} aria-hidden="true">${workKindIcon(kind)}</span>
      <span class="bot-work__copy">
        <span class="bot-work__title ${kind === "unread" ? "bot-work__title--unread" : ""}">${session.title}</span>
        <span class="bot-work__sub">${statusWord(tone, sessionStatusLabel(session))}${detail ? html`<span class="bot-work__detail"> · ${detail}</span>` : nothing}</span>
      </span>
      <time class="bot-work__time" datetime=${session.updatedAt}>${compactRelativeTime(Date.parse(session.updatedAt), now)}</time>
    </a>
  </li>`;
}

/** What the bot started, first on the overview: what needs the operator, what is being worked on, then what finished,
 * newest first, with the rest behind Show more. Its Tree mode draws the bot's own branch, live work first, with the
 * finished branches behind `Show N finished`. Nothing started says so in one line. */
function renderWorkSummary(props: BotPanelProps, now: number) {
  const { queue, expanded, onToggle, tree, mode = "lanes", onMode, treeShowFinished = false, onTreeShowFinished } = props.work;
  const { rows, more } = workQueueRows(queue, expanded);
  const lanes = workLanes(rows);
  const hasTree = Boolean(tree && tree.children.length > 0 && onMode);
  const showTree = hasTree && mode === "tree";
  const live = tree ? pruneFocusedTree(tree, props.bot.sessionId) : undefined;
  const shownTree = tree && (treeShowFinished ? tree : live?.root);
  const hidden = live?.hidden ?? 0;
  return html`<section class="bot-overview__section" aria-labelledby=${`${props.id}-overview-work`}>
    <div class="bot-overview__head bot-work__head">
      <h3 class="bot-panel__heading" id=${`${props.id}-overview-work`}>Work</h3>
      ${showTree && hidden > 0 ? html`<button type="button" class="btn btn--sm btn--ghost bot-work__finished"
        aria-expanded=${String(treeShowFinished)} data-testid="bot-work-finished"
        @click=${() => onTreeShowFinished?.()}>${treeShowFinished ? "Hide finished" : `Show ${hidden} finished`}</button>` : nothing}
      ${workQueueHeadline(queue.counts) ? html`<span class="bot-overview__counts">${workQueueHeadline(queue.counts)}</span>` : nothing}
      ${hasTree ? html`<span class="bot-work__mode">
        <button type="button" class="bot-work__mode-btn" aria-pressed=${String(!showTree)} @click=${() => onMode!("lanes")}>Lanes</button>
        <button type="button" class="bot-work__mode-btn" aria-pressed=${String(showTree)} @click=${() => onMode!("tree")}>Tree</button>
      </span>` : nothing}
    </div>
    ${showTree && tree && shownTree
      ? html`<hui-agent-tree .roots=${[shownTree]} .activeSessionId=${props.bot.sessionId} .now=${now} .onOpenSession=${props.onOpenSession}></hui-agent-tree>`
      : lanes.length
        ? html`${lanes.map((group) => {
            const labelId = `${props.id}-work-${group.lane}`;
            return html`<div class="bot-work__lane">
              <h4 class="bot-work__lane-label" id=${labelId}>${group.label}</h4>
              <ul class="bot-overview__list" aria-labelledby=${labelId}>${group.rows.map((row) => renderWorkRow(props, row, now))}</ul>
            </div>`;
          })}
          ${more ? html`<button type="button" class="btn btn--sm btn--ghost bot-work__more" aria-expanded=${String(expanded)}
            @click=${onToggle}>${expanded ? "Show less" : `Show ${more} more`}<span class="bot-work__chevron" aria-hidden="true">${icons.chevronDown}</span></button>` : nothing}`
        : html`<p class="bot-panel__hint">Nothing yet. Sessions ${props.bot.name} starts show here.</p>`}
  </section>`;
}

function renderRoutinesSummary(props: BotPanelProps) {
  const { routines, bot } = props;
  const tasks = routines.automation ? botRoutines(routines.automation, bot.sessionId) : [];
  return html`<section class="bot-overview__section" aria-labelledby=${`${props.id}-overview-routines`}>
    ${overviewHead(props, "routines", "Routines", { label: "Add routine", view: "routines" })}
    ${!routines.automation ? renderRoutinesState(props) : tasks.length
      ? html`<ul class="bot-overview__list">${tasks.map((task) => html`<li class="bot-overview__row ${task.enabled ? "" : "bot-overview__row--off"}">
          ${overviewLink(props, "routines", `routine-${task.id}`, task.name, routineWhen(task))}
          ${renderSettingsToggle(`Enable ${task.name}`, task.enabled, (checked) => routines.onSetEnabled(task, checked), routines.pending)}
        </li>`)}</ul>`
      : html`<p class="bot-panel__hint">No routines yet. Ask ${bot.name} to do something on a schedule, or add one.</p>`}
    ${routines.automation && routines.actionError ? html`<p class="bot-field__error" role="alert">${routines.actionError}</p>` : nothing}
  </section>`;
}

/** When a trigger last fired, or the problem its listener reported. */
function triggerLine(trigger: BotTrigger, now: number) {
  if (trigger.watch?.error) return trigger.watch.error;
  return trigger.lastFiredAt ? `Last fired ${agoLabel(trigger.lastFiredAt, now)}` : "Never fired";
}

function renderTriggersSummary(props: BotPanelProps, now: number) {
  const { state } = props.triggers;
  const list = state.list;
  return html`<section class="bot-overview__section" aria-labelledby=${`${props.id}-overview-triggers`}>
    ${overviewHead(props, "triggers", "Triggers", { label: "Add trigger", view: "triggers" })}
    ${!list
      ? state.error
        ? html`<div class="bot-panel__state" role="alert">${state.error} <button type="button" class="btn btn--sm" @click=${props.triggers.onRetry}>Retry</button></div>`
        : html`<p class="bot-panel__state" role="status">Reading triggers…</p>`
      : list.triggers.length
        ? html`<ul class="bot-overview__list">${list.triggers.map((trigger) => html`<li class="bot-overview__row ${trigger.enabled ? "" : "bot-overview__row--off"}">
            ${overviewLink(props, "triggers", `trigger-${trigger.id}`, trigger.name, triggerLine(trigger, now), trigger.watch?.error ? "bot-overview__meta--error" : "")}
            ${renderSettingsToggle(`Enable ${trigger.name}`, trigger.enabled, (checked) => props.triggers.onToggle(trigger, checked), state.pending)}
          </li>`)}</ul>`
        : html`<p class="bot-panel__hint">No triggers yet. A trigger wakes ${props.bot.name} when a listener you run reports an event.</p>`}
    ${list && state.actionError ? html`<p class="bot-field__error" role="alert">${state.actionError}</p>` : nothing}
  </section>`;
}

/** What the bot did on its own lately: its routines' and triggers' runs, newest first. */
function renderActivity(props: BotPanelProps, now: number) {
  const routineRuns = botRoutineRuns(props.routines.automation, props.bot.sessionId);
  const runs = botRecentRuns(routineRuns, props.triggers.state.list?.runs ?? []);
  return html`<section class="bot-overview__section" aria-labelledby=${`${props.id}-overview-activity`}>
    ${overviewHead(props, "activity", "Activity")}
    ${runs.length
      ? html`<ul class="bot-overview__list">${runs.map((entry) => {
          const routine = entry.kind === "routine";
          const label = routine ? automationRunLabel(entry.run) : TRIGGER_RUN_LABELS[entry.run.status];
          const recovery = routine ? automationRunRecoveryDetail(entry.run, formatTimestamp) : "";
          const detail = routine ? entry.run.error ?? entry.run.summary : entry.run.reason ?? entry.run.summary;
          const when = agoLabel(entry.at, now);
          return html`<li class="bot-overview__row" data-status=${entry.run.status}>
            ${overviewLink(props, routine ? "routines" : "triggers", `run-${entry.run.id}`, routine ? entry.run.taskName : entry.run.triggerName,
              html`<span class="bot-overview__status">${label}</span>${recovery ? html` · ${recovery}` : nothing} · ${when}${detail ? html` · ${detail}` : nothing}`)}
          </li>`;
        })}</ul>`
      : html`<p class="bot-panel__hint">Runs of ${props.bot.name}'s routines and triggers show here.</p>`}
  </section>`;
}

function dollars(amount: number): string {
  return amount > 0 && amount < 0.01 ? "<$0.01" : `$${amount.toFixed(2)}`;
}

/** What the bot has cost, its chat's, its subagents' and its memory summaries' spend, with the cost per model under it. */
function renderCost(props: BotPanelProps) {
  const { bot } = props;
  const { usage, error } = props.usage.botId === bot.id ? props.usage : { usage: undefined, error: "" };
  const memory = bot.memory?.usage.cost ?? 0;
  const reported = usage && (usage.costUsd !== null || memory > 0);
  const rows = [
    ...(usage?.models ?? []).map(({ model, costUsd }) => ({ name: model, cost: costUsd })).toSorted((a, b) => b.cost - a.cost),
    ...(memory > 0 ? [{ name: "Memory summaries", cost: memory }] : []),
  ];
  const subagents = Math.max(0, (usage?.sessions ?? 1) - 1);
  return html`<section class="bot-overview__section" aria-labelledby=${`${props.id}-overview-cost`}>
    ${overviewHead(props, "cost", "Cost")}
    ${bot.worker
      ? html`<p class="bot-panel__hint">${bot.name}'s cost is kept on ${bot.worker.name}.</p>`
      : !usage
        ? html`<p class="bot-panel__state" role=${error ? "alert" : "status"}>${error || "Reading cost…"}</p>`
        : html`<details class="bot-overview__list bot-cost">
            <summary class="bot-overview__setup"><span class="bot-overview__name">Total</span>
              <span class="bot-overview__value">${reported ? dollars((usage.costUsd ?? 0) + memory) : "Not reported"}</span>${icons.chevron}</summary>
            ${rows.length
              ? html`<ul class="bot-cost__models" aria-label="Cost per model">${rows.map((row) => html`<li class="bot-overview__setup">
                  <span class="bot-overview__value bot-cost__model" title=${row.name}>${row.name}</span><span class="bot-cost__amount">${dollars(row.cost)}</span></li>`)}</ul>`
              : html`<p class="bot-panel__hint bot-cost__empty">No model has reported a cost yet.</p>`}
          </details>
          ${subagents ? html`<p class="bot-panel__hint">Includes ${subagents === 1 ? "one subagent" : `${subagents} subagents`}.</p>` : nothing}
          ${usage.unavailable.length ? html`<p class="bot-panel__hint">${usage.unavailable.length === 1 ? "One session's" : `${usage.unavailable.length} sessions'`} cost could not be read.</p>` : nothing}`}
  </section>`;
}

/** Where the bot works, short: its own folder (the one HUI made, named by its id), or a chosen folder's last two
 * names; the whole path is the row's title. */
function workspaceLabel(bot: Pick<BotView, "id" | "cwd">): string {
  const parts = bot.cwd.split("/").filter(Boolean);
  if (parts.at(-1) === bot.id) return "Its own folder";
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : bot.cwd;
}

/** How the bot is set up, one row each, every row opening the page that changes it. */
function renderSetup(props: BotPanelProps) {
  const { bot } = props;
  const row = (link: string, view: BotPanelView, title: string, value: string, full = value) => html`<button type="button"
    class="bot-overview__setup" data-panel-link=${link} @click=${() => props.onView(view, link)}>
    <span class="bot-overview__name">${title}</span><span class="bot-overview__value" title=${full}>${value}</span>${icons.chevron}
  </button>`;
  const where = bot.worker ? ` on ${bot.worker.name}` : "";
  return html`<section class="bot-overview__section" aria-labelledby=${`${props.id}-overview-setup`}>
    ${overviewHead(props, "setup", "Setup")}
    <div class="bot-overview__list">
      ${row("activity", "activity", "Inspector", "Tree, trace & context")}
      ${row("settings-tagging", "settings", "Tagging", botTaggingLabel(bot), bot.description ?? botTaggingLabel(bot))}
      ${row("settings-model", "settings", "Model", botModelLabel(bot, props.settings.models))}
      ${row("tools", "tools", "Tools & skills", botToolsOffLabel(bot))}
      ${row("facts", "facts", "Memory", "Facts, preferences & decisions")}
      ${row("settings-calls", "settings", "Calls", botCallsLabel(bot, props.settings.call))}
      ${row("settings-workspace", "settings", "Workspace", `${workspaceLabel(bot)}${where}`, `${bot.cwd}${where}`)}
    </div>
  </section>`;
}

/** The panel's first page, after OpenAI's Dots: who the bot is, what it does on its own and how it is set up. Wide,
 * it splits in two columns: the profile and setup on the left, what it does on the right. */
function renderOverview(props: BotPanelProps) {
  const now = Date.now();
  return html`<div class="bot-overview">
    ${renderProfile(props)}
    <div class="bot-overview__does">
      ${renderWorkSummary(props, now)}
      ${props.runStatus ? renderRunStatusSections(props.runStatus) : nothing}
      ${renderRoutinesSummary(props)}
      ${renderTriggersSummary(props, now)}
      ${renderActivity(props, now)}
      ${renderCost(props)}
    </div>
    ${renderSetup(props)}
  </div>`;
}

function renderPanelView(props: BotPanelProps) {
  switch (props.view) {
    case "overview": return renderOverview(props);
    case "activity": return html`<hui-activity-view .sessionId=${props.bot.sessionId} compact></hui-activity-view>`;
    case "facts": return props.facts ? renderBotFacts(props.facts) : nothing;
    case "routines": return renderRoutinesView(props);
    case "triggers": return renderBotTriggers({ bot: props.bot, now: Date.now(), ...props.triggers, adding: props.openedFrom === "triggers-add" });
    // Keyed, as Settings: another bot's switches and skill search start afresh.
    case "tools": return keyed(props.bot.id, renderBotToolsTab({ bot: props.bot, ...props.tools }));
    // Keyed: another bot's page starts afresh (its look closed, nothing typed carried over).
    case "settings": return keyed(props.bot.id, renderBotSettings({ ...props.settings, bot: props.bot, id: props.id, face: (avatar) => renderBotAvatar({ id: props.bot.id, avatar }, "md") }));
  }
}

/* ── size: drag, keys, expand ── */

/** The drag in progress (one pointer at a time): where the pointer and the width started, the room beside the chat,
 * and whether it moved, since a click on the edge must not save the width the window squeezed it to. */
let drag: { x: number; width: number; available: number; panel: HTMLElement; moved: boolean } | undefined;

/** The panel a handle resizes, its width now and the width of the bot's view it shares with the chat. */
function measure(handle: HTMLElement) {
  const panel = handle.closest<HTMLElement>(".bot-panel")!;
  return { panel, width: panel.getBoundingClientRect().width, available: panel.parentElement?.clientWidth ?? Number.POSITIVE_INFINITY };
}

/** The panel's left edge, as the Work pane's: drag it, or use ← → (Shift for bigger steps), Home and End on it. The
 * width follows the pointer without a render; the app keeps it once the drag ends. */
function renderResizer(props: BotPanelProps) {
  if (props.sheet || props.expanded) return nothing;
  const end = () => {
    if (!drag) return;
    const { panel, available, moved } = drag;
    drag = undefined;
    panel.classList.remove("bot-panel--resizing");
    if (moved) props.onResize(clampBotPanelWidth(panel.getBoundingClientRect().width, available));
  };
  return html`<div class="bot-panel__resizer hui-side-panel__resizer" role="separator" aria-orientation="vertical" aria-label="Resize the bot panel" tabindex="0"
    aria-valuenow=${props.width} aria-valuemin=${BOT_PANEL_MIN_WIDTH}
    @focus=${(event: FocusEvent) => {
      // The room the chat leaves changes with the window: what a screen reader announces is measured when it lands here.
      const handle = event.currentTarget as HTMLElement;
      const { width, available } = measure(handle);
      handle.setAttribute("aria-valuenow", String(Math.round(width)));
      handle.setAttribute("aria-valuemax", String(clampBotPanelWidth(Number.POSITIVE_INFINITY, available)));
    }}
    @pointerdown=${(event: PointerEvent) => {
      if (event.button !== 0) return;
      const handle = event.currentTarget as HTMLElement;
      drag = { x: event.clientX, ...measure(handle), moved: false };
      handle.setPointerCapture(event.pointerId);
      drag.panel.classList.add("bot-panel--resizing");
      // No text selection while dragging; the keys stay on the handle, as clicking it would leave them.
      event.preventDefault();
      handle.focus({ preventScroll: true });
    }}
    @pointermove=${(event: PointerEvent) => {
      if (!drag) return;
      drag.moved = true;
      drag.panel.style.setProperty("--bot-panel-width", `${clampBotPanelWidth(drag.width + drag.x - event.clientX, drag.available)}px`);
    }}
    @pointerup=${end} @pointercancel=${end} @lostpointercapture=${end}
    @keydown=${(event: KeyboardEvent) => {
      const { width, available } = measure(event.currentTarget as HTMLElement);
      const step = event.shiftKey ? 80 : 24;
      const next = event.key === "ArrowLeft" ? width + step : event.key === "ArrowRight" ? width - step
        : event.key === "Home" ? BOT_PANEL_MIN_WIDTH : event.key === "End" ? Number.POSITIVE_INFINITY : undefined;
      if (next === undefined) return;
      event.preventDefault();
      props.onResize(clampBotPanelWidth(next, available));
    }}></div>`;
}

/** The shared side-panel header: Overview names the overview, a page adds the way back and its title, and the same
 * Expand and Close controls sit at the trailing edge. */
function renderPanelHeader(props: BotPanelProps) {
  const view = props.view;
  const expanded = props.expanded;
  return html`<header class="hui-side-panel__header bot-panel__header" data-testid="side-panel-header">
    ${view === "overview" ? html`<h2 class="hui-side-panel__title bot-panel__title" data-testid="side-panel-title">Overview</h2>` : html`
      <button type="button" class="btn btn--ghost btn--icon chat-icon-btn hui-side-panel__icon-btn bot-panel__back" aria-label=${`Back to ${props.bot.name}`} title="Back"
        @click=${() => props.onView("overview")}>${icons.arrowLeft}</button>
      <h2 class="hui-side-panel__title bot-panel__title" data-testid="side-panel-title">${VIEW_TITLES[view]}</h2>`}
    ${props.expandable ? html`<button type="button" class="btn btn--ghost btn--icon chat-icon-btn hui-side-panel__icon-btn bot-panel__expand"
      aria-label=${expanded ? "Show the chat beside the panel" : "Expand the panel"} title=${expanded ? "Show the chat (Esc)" : "Expand"}
      @click=${() => props.onExpand(!expanded)}>${expanded ? restoreIcon : expandIcon}</button>` : nothing}
    <button type="button" class="btn btn--ghost btn--icon chat-icon-btn hui-side-panel__icon-btn bot-panel__close" aria-label="Close the bot panel" title="Close" @click=${props.onClose}>${icons.close}</button>
  </header>`;
}

/** The panel beside the bot's chat: its overview, or a page one of the overview's rows opened. Docked, its left edge
 * resizes it and Expand makes it fill the bot's view; on narrow screens it is a sheet over the chat. */
export function renderBotPanel(props: BotPanelProps) {
  return html`${props.sheet ? html`<button type="button" class="bot-panel__backdrop" tabindex="-1" aria-label="Close the bot panel" @click=${props.onClose}></button>` : nothing}
    <aside class="hui-side-panel bot-panel ${props.sheet ? "bot-panel--sheet" : ""}" id=${props.id}
      aria-label=${`${props.bot.name}: bot panel`} data-view=${props.view} style=${`--bot-panel-width: ${props.width}px`}
      @keydown=${(event: KeyboardEvent) => {
        // A popup inside (a menu, a picker) or a field taking back its text has its own Escape first.
        if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || hasOpenWebAwesomePopup(event)) return;
        // Escape never reaches the chat from here, where it would stop the bot's turn: it closes the sheet, brings the
        // chat back beside an expanded panel, and docked does nothing.
        event.preventDefault();
        event.stopPropagation();
        if (props.sheet) props.onClose();
        else if (props.expanded) props.onExpand(false);
      }}>
      ${renderResizer(props)}
      ${renderPanelHeader(props)}
      <div class="bot-panel__body" role="region" tabindex="0" aria-label=${props.view === "overview" ? `About ${props.bot.name}` : VIEW_TITLES[props.view]}>
        <div class="bot-panel__content">${renderPanelView(props)}</div>
      </div>
    </aside>`;
}

/* ── archive confirmation ─────────────────────────────────────────────────── */

export function renderBotArchiveDialog(bot: BotView, pending: boolean, error: string, onConfirm: () => void, onCancel: () => void) {
  return html`<dialog class="hui-modal-dialog group-action-dialog bot-archive-dialog" aria-labelledby="bot-archive-title"
    @cancel=${(event: Event) => { event.preventDefault(); if (!pending) onCancel(); }}>
    <form class="exec-approval-card" method="dialog" @submit=${(event: SubmitEvent) => { event.preventDefault(); onConfirm(); }}>
      <div class="exec-approval-title" id="bot-archive-title">Archive ${bot.name}?</div>
      <div class="exec-approval-sub">${bot.name} leaves the roster and its routines are disabled. Its chat, memory and workspace stay on ${bot.worker?.name ?? "this machine"}, and it can be restored.</div>
      ${error ? html`<p class="group-action-dialog__error" role="alert">${error}</p>` : nothing}
      <div class="exec-approval-actions">
        <button type="submit" class="btn danger" ?disabled=${pending}>${pending ? "Archiving…" : "Archive"}</button>
        <button type="button" class="btn bot-archive-cancel" ?disabled=${pending} @click=${onCancel}>Cancel</button>
      </div>
    </form>
  </dialog>`;
}

/* ── delete confirmation ──────────────────────────────────────────────────── */

/** Deleting cannot be undone, so the dialog says what goes and what stays, and Cancel has the focus. */
export function renderBotDeleteDialog(bot: BotView, pending: boolean, error: string, onConfirm: () => void, onCancel: () => void) {
  return html`<dialog class="hui-modal-dialog group-action-dialog bot-delete-dialog" aria-labelledby="bot-delete-title"
    @cancel=${(event: Event) => { event.preventDefault(); if (!pending) onCancel(); }}>
    <form class="exec-approval-card" method="dialog" @submit=${(event: SubmitEvent) => { event.preventDefault(); onConfirm(); }}>
      <div class="exec-approval-title" id="bot-delete-title">Delete ${bot.name}?</div>
      <div class="exec-approval-sub">${bot.name} is deleted for good: its chat leaves HUI, and its routines, its memory and its folder${bot.worker ? ` on ${bot.worker.name}` : ""} (SOUL.md and every file in it) go${bot.worker && bot.status === "disconnected" ? `; HUI is not connected to ${bot.worker.name} now, so those go there when it reconnects` : ""}. A workspace you chose for it stays. This cannot be undone.</div>
      ${error ? html`<p class="group-action-dialog__error" role="alert">${error}</p>` : nothing}
      <div class="exec-approval-actions">
        <button type="submit" class="btn danger" ?disabled=${pending}>${pending ? "Deleting…" : "Delete"}</button>
        <button type="button" class="btn bot-delete-cancel" ?disabled=${pending} @click=${onCancel}>Cancel</button>
      </div>
    </form>
  </dialog>`;
}
