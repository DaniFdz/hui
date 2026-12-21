// Shell markup adapted from OpenClaw Control UI v2026.9.5, MIT licensed.
// HUI retains ownership of routing, session state and every callback below.
import { html, nothing, svg, type TemplateResult } from "lit";
import { icons } from "../lib/icons.ts";
import { sessionMenuShortcuts } from "../lib/session/menu-shortcuts.ts";
import { labelDropdown, closeDropdownOnEscape } from "../lib/web-awesome.ts";
import { renderHoverMarquee } from "../lib/hover-marquee.ts";
import { type SessionGroup, type SessionView } from "../api/sessions.ts";
import { normalizeCustomSessionIcon, SESSION_ICONS, sessionGroupLabel, sessionMoveGroupOptions, storedSessionGroup } from "../lib/session/sessions.ts";
import { subagentElapsed, subagentVisualState } from "../lib/subagent-activity.ts";
import { customGroupOrder, sessionTreeRows, sidebarSessionGroups, type SidebarSessionGroup, type SidebarSessionOptions, type SidebarSessionTreeRow } from "../lib/session/sidebar-sessions.ts";
import { renderSidebarSessionOptions } from "./sidebar-session-options.ts";
import { treeExpandedChanges, treeExpandedIds, treeOpenedId, treeRowKey, treeRowPress } from "../components/ui-sdk/tree.ts";
export { filterSessionGroups } from "../lib/session/sidebar-sessions.ts";
import type { HuiPage } from "../lib/pages.ts";
import type { ExtensionPageLink } from "../lib/extensions/pages.ts";
import { extensionPanelIcon } from "../lib/extensions/panel-icons.ts";
import { navigationPath } from "../lib/navigation.ts";
import { writeSessionDrag } from "../lib/session/pane-layout.ts";
import { resizeSidebarWithKeys, sidebarWidth, SIDEBAR_WIDTH_MAX, SIDEBAR_WIDTH_MIN, startSidebarResize } from "../lib/sidebar-width.ts";
import { pullRequestAccessibleLabel } from "../lib/pull-requests.ts";
import { pullRequestStateIcon } from "../components/pull-request-hovercard.ts";
import { primaryJiraIssue } from "../lib/jira.ts";
import { brandIcons } from "../lib/brand-icons.ts";
import { sessionAccessibleName, sessionGlyph } from "../lib/session/labels.ts";
import type { JiraBadgeData } from "../components/jira-hovercard.ts";
import { renderBotAvatar, renderBotRoster, renderNewBotButton, type BotPlace, type BotRosterProps } from "./bots.ts";
import type { BotView } from "../lib/bots/bots.ts";
import type { SidebarTab } from "../lib/bots/roster.ts";
import { loadViewAssets } from "../lib/view-assets.ts";
import type { GatewayView } from "../lib/gateways/gateway-list.ts";
import "../components/ui-sdk/menu.ts";

// The real browser entry loads these before this view can render.
loadViewAssets(
  () => import("../styles/openclaw-shell.css"),
  () => import("../components/openclaw/session-progress-hovercard.runtime.ts"),
  () => import("../components/pull-request-hovercard.ts").then((module) => module.installPullRequestHovercard()),
  () => import("../components/pull-request-strip.ts"),
  () => import("../components/jira-hovercard.ts").then((module) => module.installJiraHovercard()),
  () => import("../components/tooltip.ts").then((module) => module.installTooltips()),
);

/**
 * The app shell is three regions: a compact icon rail of destinations, a contextual auxiliary sidebar (sessions,
 * bots, settings pages or nothing for a page destination) and the routed main area. The right-hand Work/bot panel
 * keeps its own component and chrome.
 */

/** Sidebar destinations. Sessions are opened from the list below and New
 * Session from the header, so there is no separate Home entry. Automations,
 * Plugins and Skills live in Settings. */
/** Local: the shared icon set is pinned to upstream geometry, so a HUI-only destination carries its own. */
const usageIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svg`<path d="M3 3v18h18" /><path d="M8 17v-4M13 17V9M18 17V6" />`}</svg>`;
const dashboardIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svg`<path d="M22 12h-4l-3 9L9 3l-3 9H2" />`}</svg>`;
/** The Software Factory's mark: a pipeline of stages feeding one pull request, drawn with the same 24px geometry. */
const factoryIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svg`<rect x="3" y="3" width="7" height="6" rx="1" /><rect x="3" y="15" width="7" height="6" rx="1" /><rect x="14" y="9" width="7" height="6" rx="1" /><path d="M10 6h2a2 2 0 0 1 2 2v1" /><path d="M10 18h2a2 2 0 0 0 2-2v-1" />`}</svg>`;

export const PRIMARY_NAV = [
  { id: "factory", label: "Software Factory, Preview", icon: factoryIcon },
  { id: "dashboard", label: "Dashboard", icon: dashboardIcon },
  { id: "connectors", label: "Connectors", icon: icons.plug },
  { id: "usage", label: "Usage", icon: usageIcon },
] as const;

/** The page destinations drawn beside Agents and Bots, above the rail divider;
 * every other destination in PRIMARY_NAV draws below it. */
const RAIL_WORKSPACE_PAGES: ReadonlySet<string> = new Set(["factory"]);

/** Compact content geometry and the platform-aware browser drawer contract
 * are separate upstream rules (app/mobile-nav-layout.ts, v2026.9.5). */
export const SHELL_NARROW_MEDIA = "(max-width: 768px), (max-width: 932px) and (max-height: 500px) and (orientation: landscape)";
export const APP_SHELL_DRAWER_MEDIA = "(max-width: 900px), (max-width: 932px) and (max-height: 500px) and (orientation: landscape)";
export const SHELL_DRAWER_DEFAULT_OPEN = false;

export type DrawerMediaQuery = Pick<
  MediaQueryList,
  "matches" | "addEventListener" | "removeEventListener"
>;

const drawerMediaListeners = new WeakMap<HTMLElement, {
  media: DrawerMediaQuery;
  listener: (event: MediaQueryListEvent) => void;
}>();

/** A drawer is modal only while the narrow layout matches. Keep one listener
 * per mounted drawer and remove it on every close so detached views cannot be
 * retained by matchMedia. */
export function bindDrawerToNarrowMedia(
  drawer: HTMLElement,
  close: () => void,
  media: DrawerMediaQuery = matchMedia(APP_SHELL_DRAWER_MEDIA),
): boolean {
  unbindDrawerMedia(drawer);
  if (!media.matches) {
    return false;
  }
  const listener = (event: MediaQueryListEvent) => {
    if (event.matches) {
      return;
    }
    unbindDrawerMedia(drawer);
    close();
  };
  media.addEventListener("change", listener);
  drawerMediaListeners.set(drawer, { media, listener });
  return true;
}

export function unbindDrawerMedia(drawer: HTMLElement) {
  const binding = drawerMediaListeners.get(drawer);
  if (!binding) {
    return;
  }
  binding.media.removeEventListener("change", binding.listener);
  drawerMediaListeners.delete(drawer);
}

export type NavId = "home" | "surface" | "bot" | "bots";
export type GroupMenuAction = "defaults" | "rename" | "new" | "delete" | "chief";
export type SessionCopyAction = "link" | "markdown" | "id" | "jira";
export type SessionOpenAction = "tab" | "window" | "editor" | "jira";
export type GroupDropTarget = { group: string; position: "before" | "after" };

/** The Agents | Bots switch fills the sidebar's top row, right after the
 * collapse toggle. Both tabs keep the same navigation and swap only the list
 * below it: Agents lists sessions, Bots the roster. */
export type ShellBotsProps = {
  tab: SidebarTab;
  onTab: (tab: SidebarTab) => void;
  /** The roster has its own query, so switching tabs keeps each search. */
  search: string;
  onSearch: (value: string) => void;
  /** + creates a bot at once (Grok Bot's way: no form) and opens its chat. */
  onNew: () => void;
  /** Remote workers: while there is one, + is a menu that creates a bot on Local or on a worker (`onCreate`). */
  workers: readonly BotPlace[];
  onCreate: (worker: string | undefined) => void;
  /** +'s Import bot…: one from another platform's template, or a HUI export. */
  onImport: () => void;
  onWorkersMenu?: () => void;
  /** A bot is being created; + waits for it. */
  creating: boolean;
  roster: BotRosterProps;
};

export type ShellProps = {
  view: NavId;
  activePage?: HuiPage;
  pages: readonly HuiPage[];
  /** Sidebar entries from enabled extension pages, after the built-in destinations. */
  extensionPages: readonly ExtensionPageLink[];
  activeExtensionPageId: string;
  onOpenExtensionPage: (id: string) => void;
  selectedSessionId: string;
  splitSessionId: string;
  openSessionIds?: ReadonlySet<string>;
  groups: readonly SessionGroup[];
  /** What waits on the operator, drawn as a count on its destination's rail icon: the Dashboard total, the Agents
   * sessions, the Bots waiting on a question, and the Factory's open cards. Zero or absent draws nothing. */
  dashboardNeedsCount?: number;
  agentsNeedsCount?: number;
  botsNeedsCount?: number;
  factoryNeedsCount?: number;
  /** Settings → Labs holds `labs.factory` on: the Software Factory destination is offered, with its Preview badge in the page header only. */
  labsFactory?: boolean;
  draftSessionIds: ReadonlySet<string>;
  collapsed: ReadonlySet<string>;
  toggledSessionTrees: ReadonlySet<string>;
  onToggleSessionTree: (id: string) => void;
  loading: boolean;
  error: string;
  importNote: string;
  importFailed: boolean;
  search: string;
  sessionOptions: SidebarSessionOptions;
  onSessionOptions: (options: SidebarSessionOptions) => void;
  onNewGroup: () => void;
  /** Which session's row menu is open, by id. Empty means none. */
  menuFor: string;
  /** Which group menu is open. Empty means none. */
  groupMenuFor: string;
  onSelectView: (id: NavId) => void;
  onOpenPage: (page: HuiPage) => void;
  onSelectSession: (session: SessionView) => void;
  /** Opens a bot's chat: a row's face and a chat header's "Started by" chip lead to the bot that started the session. */
  onOpenBot?: (botId: string) => void;
  onSplitSession: (session: SessionView) => void;
  onToggleGroup: (label: string) => void;
  onOpenSettings: () => void;
  /** The Settings destination is open: its pages live in the auxiliary sidebar and its page in main. */
  settingsOpen?: boolean;
  settingsSidebar?: TemplateResult;
  settingsHref?: string;
  onOpenAgents: () => void;
  onOpenBots: () => void;
  /** This device's gateways, the one serving this page first (SPEC.md "A device keeps a list of gateways"). */
  gateways: readonly GatewayView[];
  onSwitchGateway: (url: string) => void;
  /** Opens the Add gateway dialog; Settings → Gateway also opens it and edits the saved ones. */
  onAddGateway: () => void;
  /** This page's gateway is not answering: the footer says Offline and keeps Retry connection reachable. */
  gatewayOffline: boolean;
  /** Asks this page's gateway for its session list again (the footer's Retry connection). */
  onRetryGateway: () => void;
  onSearch: (value: string) => void;
  onToggleMenu: (sessionId: string) => void;
  /** Idempotent close, kept separate from toggle for document-level dismissal. */
  onCloseMenu: () => void;
  onToggleGroupMenu: (group: string) => void;
  onCloseGroupMenu: () => void;
  onGroupAction: (action: GroupMenuAction, group: SessionGroup) => void;
  onNewSession: (group?: SessionGroup) => void;
  onRenameSession: (session: SessionView) => void;
  onTogglePin: (session: SessionView) => void;
  onUpdateSession: (
    session: SessionView,
    patch: { unread?: boolean; archived?: boolean; icon?: string },
    success: string,
  ) => void;
  onCopySession: (session: SessionView, action: SessionCopyAction) => void;
  onOpenSession: (session: SessionView, action: SessionOpenAction) => void;
  /** Opens the create-Jira-work-item dialog for this session. */
  onCreateJiraIssue: (session: SessionView) => void;
  /** Opens the link-existing-Jira-work-item dialog for this session. */
  onLinkJiraIssue: (session: SessionView) => void;
  draggingSessionId: string;
  sessionDropTarget: string;
  sessionMovePendingId: string;
  onSessionDragStart: (session: SessionView) => void;
  onSessionDragEnd: () => void;
  onSessionDragOver: (group: string) => void;
  onSessionDragLeave: (group: string) => void;
  onMoveSession: (session: SessionView, group: string) => void;
  /** Custom group being dragged by its header. Empty means none. */
  draggingGroup: string;
  groupDropTarget: GroupDropTarget | undefined;
  groupReorderPending: boolean;
  onGroupDragStart: (group: string) => void;
  onGroupDragEnd: () => void;
  onGroupDragOver: (target: GroupDropTarget) => void;
  onGroupDragLeave: (group: string) => void;
  /** Drops `group` before/after `target`; `ungrouped` as target means last. */
  onReorderGroup: (group: string, target: GroupDropTarget) => void;
  onDeleteSession: (session: SessionView) => void;
  bots: ShellBotsProps;
};

function shortcut(key: string) {
  return html`<kbd slot="details" class="session-menu__shortcut" aria-hidden="true">${key}</kbd>`;
}

function appearanceMenu(session: SessionView, props: ShellProps) {
  const choose = (event: Event, patch: { icon?: string }, success: string) => {
    event.preventDefault();
    event.stopPropagation();
    props.onCloseMenu();
    props.onUpdateSession(session, patch, success);
  };
  const showCustomIcon = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    const panel = (event.currentTarget as HTMLElement).closest<HTMLElement>(".session-menu__icon-panel");
    if (!panel) return;
    panel.dataset.mode = "custom";
    panel.querySelector<HTMLElement>(".session-menu__icon-options")?.setAttribute("inert", "");
    panel.querySelector<HTMLElement>(".session-menu__icon-options")?.setAttribute("aria-hidden", "true");
    const custom = panel.querySelector<HTMLElement>(".session-menu__icon-custom-entry");
    custom?.removeAttribute("inert");
    custom?.removeAttribute("aria-hidden");
    panel.querySelector<HTMLTextAreaElement>(".session-menu__icon-custom-input")?.focus();
  };
  const showIconGrid = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    const panel = (event.currentTarget as HTMLElement).closest<HTMLElement>(".session-menu__icon-panel");
    if (!panel) return;
    panel.dataset.mode = "grid";
    const options = panel.querySelector<HTMLElement>(".session-menu__icon-options");
    options?.removeAttribute("inert");
    options?.removeAttribute("aria-hidden");
    const custom = panel.querySelector<HTMLElement>(".session-menu__icon-custom-entry");
    custom?.setAttribute("inert", "");
    custom?.setAttribute("aria-hidden", "true");
    panel.querySelector<HTMLButtonElement>(".session-menu__icon-choice--custom")?.focus();
  };
  const updateCustomIcon = (event: Event) => {
    event.stopPropagation();
    const input = event.currentTarget as HTMLTextAreaElement;
    const apply = input.closest(".session-menu__icon-custom-controls")?.querySelector<HTMLButtonElement>(".session-menu__icon-set");
    if (apply) apply.disabled = !normalizeCustomSessionIcon(input.value);
  };
  const applyCustomIcon = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    const input = (event.currentTarget as HTMLElement).closest(".session-menu__icon-custom-controls")?.querySelector<HTMLTextAreaElement>(".session-menu__icon-custom-input");
    const icon = normalizeCustomSessionIcon(input?.value ?? "");
    if (icon) choose(event, { icon }, `Session icon set to ${icon}.`);
  };
  return html`
    <hui-menu-item class="session-menu__item">
      <span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.palette}</span>
      <span class="session-menu__text">Icon</span>
      <div slot="submenu" class="session-menu__appearance">
        <div class="session-menu__icon-panel" data-mode="grid">
          <div class="session-menu__icon-options" role="group" aria-label="Session icon">
            <div class="session-menu__icon-section-label">Emoji</div>
            <div class="session-menu__icon-grid">
              ${SESSION_ICONS.map((icon) => html`<button type="button" class="session-menu__icon-choice" aria-label=${`Set icon ${icon}`}
                aria-pressed=${String(session.icon === icon)} @click=${(event: Event) => choose(event, { icon }, `Session icon set to ${icon}.`)}>${icon}</button>`)}
              <button type="button" class="session-menu__icon-choice session-menu__icon-choice--custom" aria-label="Custom emoji…"
                aria-pressed="false" @click=${showCustomIcon}>${icons.moreHorizontal}</button>
            </div>
            <div class="session-menu__icon-section-label">Icons</div>
            <div class="session-menu__icon-grid">
              <button type="button" class="session-menu__icon-choice session-menu__icon-choice--glyph" aria-label="No icon"
                aria-pressed=${String(!session.icon)} @click=${(event: Event) => choose(event, { icon: "" }, "Session icon removed.")}>${icons.circleX}</button>
            </div>
          </div>
          <div class="session-menu__icon-custom-entry" aria-hidden="true" inert>
            <div class="session-menu__icon-custom-header">
              <button type="button" class="session-menu__icon-back" aria-label="Back" @click=${showIconGrid}>${icons.arrowLeft}</button>
              <span>Custom emoji</span>
            </div>
            <div class="session-menu__icon-custom-controls">
              <textarea class="session-menu__icon-custom-input" rows="1" maxlength="32" autocomplete="off"
                aria-label="Custom emoji" @input=${updateCustomIcon} @keydown=${(event: KeyboardEvent) => {
                  event.stopPropagation();
                  if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
                  event.preventDefault();
                  applyCustomIcon(event);
                }}></textarea>
              <button type="button" class="session-menu__icon-set" disabled @click=${applyCustomIcon}>Set</button>
            </div>
            <div class="session-menu__icon-custom-hint">Any emoji works.</div>
          </div>
        </div>
      </div>
    </hui-menu-item>
  `;
}

export function isSessionGroupCollapsed(
  collapsed: ReadonlySet<string>,
  groupLabel: string,
  search: string,
): boolean {
  return search.trim().length === 0 && collapsed.has(groupLabel);
}

function menuId(sessionId: string): string {
  return `session-actions-${sessionId.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

function renderChildStatus(status: string) {
  const state = subagentVisualState(status);
  if (state === "running") return html`<span class="hui-orbit" aria-hidden="true"><i></i><i></i><i></i></span>`;
  const icon = state === "completed" ? icons.check : state === "cancelled" ? icons.circle : icons.alertTriangle;
  return html`<span class="sidebar-child-status sidebar-child-status--${state}">${icon}</span>`;
}

/** State-colored PR marks beside the title; each opens GitHub in a new tab.
 * The newest mark comes first in the DOM: the `row-reverse` strip shows it at
 * the trailing edge, makes that edge the scroll origin, and fades older marks
 * so a half-visible neighbour signals that the strip scrolls. */
function renderPullRequestBadges(session: SessionView) {
  const pullRequests = session.pullRequests;
  if (!pullRequests?.length) return nothing;
  return html`<hui-pull-request-strip class="session-pr-badges" role="group"
    aria-label=${`${pullRequests.length} pull request${pullRequests.length === 1 ? "" : "s"}`}>
    ${[...pullRequests].reverse().map((pullRequest) => html`<a
      class="session-pr-badge"
      data-state=${pullRequest.state ?? "unknown"}
      href=${pullRequest.url}
      target="_blank"
      rel="noopener noreferrer"
      draggable="false"
      aria-label=${pullRequestAccessibleLabel(pullRequest)}
      .pullRequest=${pullRequest}
    >${pullRequestStateIcon(pullRequest.state)}</a>`)}
  </hui-pull-request-strip>`;
}

/** The newest linked Jira work item, left of the title. It lives inside the
 * session link, so it is a span: hover previews it, clicking opens Jira. The
 * test id names the mark itself, which is the only element carrying the status
 * colour a shared test reads and the pointer its preview opens from. */
function renderJiraBadge(session: SessionView) {
  const primary = primaryJiraIssue(session.jiraIssues);
  if (!primary) return nothing;
  const data: JiraBadgeData = primary;
  return html`<span
    class="session-jira-badge"
    data-testid="jira-mark"
    data-state=${primary.issue.statusCategory ?? "unknown"}
    data-jira-key=${primary.issue.key}
    .jira=${data}
    @click=${(event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      window.open(primary.issue.url, "_blank", "noopener,noreferrer");
    }}
  >${brandIcons.jira}</span>`;
}

const menusShown = new Set<string>();

/** Each group's Chief of Staff by its group label, built once per shell render: the group header asks for the one bot
 * that runs its sessions without searching the roster, and a group with none draws no chief at all. */
function chiefsByGroup(bots: readonly BotView[]): ReadonlyMap<string, BotView> {
  const index = new Map<string, BotView>();
  for (const bot of bots) if (bot.group && !bot.archived) index.set(bot.group, bot);
  return index;
}

function sessionRow(session: SessionView, selected: boolean, props: ShellProps, depth = 0, hasChildren = false, treeCollapsed = false) {
  const open = props.menuFor === session.id;
  if (open) menusShown.add(session.id);
  const splitOpen = props.openSessionIds?.has(session.id) ?? props.splitSessionId === session.id;
  const hasDraft = props.draftSessionIds.has(session.id);
  const linkedJira = session.jiraIssues?.at(-1);
  const canDrag = props.sessionMovePendingId !== session.id;
  const dragging = props.draggingSessionId === session.id;
  const glyph = sessionGlyph(session);
  const icon = { question: icons.hand, error: icons.alertTriangle, away: icons.plug };
  const attention = glyph.attention && { ...glyph.attention, icon: icon[glyph.attention.tone] };
  const { busy, unread } = glyph;
  // The Jira mark sits in the leading status column, aligned with child
  // status glyphs. Live status (attention, running, child result) takes the
  // column while it applies; the Jira mark outranks a custom icon.
  const showJiraLead = Boolean(session.jiraIssues?.length) && !attention && !busy
    && !(depth > 0 && session.subagent);
  return html`
    <div
      class="session-row-wrap session-row-host sidebar-recent-session sidebar-recent-session--single-line ${depth > 0 ? "sidebar-recent-session--child" : ""} ${selected ? "sidebar-recent-session--active" : ""} ${splitOpen ? "sidebar-recent-session--split" : ""} ${session.pinned ? "session-row-host--pinned" : ""} ${session.unread ? "sidebar-recent-session--unread" : ""} ${session.status === "running" ? "session-row-host--running" : ""} ${hasDraft ? "sidebar-recent-session--has-draft" : ""} ${session.status === "error" ? "sidebar-recent-session--attention-danger" : ""} ${dragging ? "sidebar-recent-session--dragging" : ""} ${props.sessionMovePendingId === session.id ? "sidebar-recent-session--moving" : ""}"
      data-testid="session-row"
      data-session-id=${session.id}
      data-session-key=${session.id}
      data-session-depth=${depth}
      style=${depth > 0 ? `--session-tree-depth:${Math.min(depth, 3)}` : nothing}
      .draggable=${canDrag}
      @click=${treeRowPress}
      @keydown=${treeRowKey}
      @dragstart=${(event: DragEvent) => {
        if (!canDrag || !event.dataTransfer) {
          event.preventDefault();
          return;
        }
        (event.currentTarget as HTMLElement).dispatchEvent(new Event("openclaw-session-menu-open", { bubbles: true }));
        writeSessionDrag(event.dataTransfer, session);
        props.onSessionDragStart(session);
      }}
      @dragend=${props.onSessionDragEnd}
    >
      <ui-tree-item-label as-child>
      <a
        href=${navigationPath({ kind: "session", id: session.id })}
        class="session-row sidebar-recent-session__link"
        draggable="false"
        data-status=${session.status}
        aria-current=${selected ? "true" : "false"}
        aria-label=${sessionAccessibleName(session, [...(hasDraft ? ["draft"] : []), ...(splitOpen ? ["open in split pane"] : [])])}
        @click=${(event: MouseEvent) => {
          if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          closeContainingDrawer(event, false, true);
          props.onSelectSession(session);
        }}
        @contextmenu=${(event: MouseEvent) => {
          // The row's actions button opens this menu; a right click asks for the
          // same one instead of the browser's link menu, which the menu's Copy
          // and Open in submenus already cover.
          event.preventDefault();
          props.onToggleMenu(session.id);
        }}
      >
        <span class="sidebar-session-indicator" title=${glyph.label || nothing} aria-hidden="true">
          ${attention ? html`<span class="session-glyph"><span class="session-glyph__content"><span class="sidebar-session-attention__icon sidebar-session-attention__icon--${attention.tone}">${attention.icon}</span></span></span>` : nothing}
          ${!attention && !busy && depth > 0 && session.subagent ? renderChildStatus(session.subagent.status) : nothing}
          ${busy || session.creating ? html`<span class="session-glyph session-glyph--running session-glyph--bare"><span class="session-glyph__content"></span><span class="session-glyph__ring"></span></span>` : nothing}
          ${showJiraLead ? renderJiraBadge(session) : nothing}
          ${!busy && !attention && !showJiraLead && session.icon ? html`<span class="sidebar-session-custom-icon">${session.icon}</span>` : nothing}
          ${unread
            ? showJiraLead
              ? html`<span class="sidebar-session-unread-dot sidebar-session-unread-dot--corner"></span>`
              : html`<span class="sidebar-session-unread-dot"></span>`
            : nothing}
        </span>
        <span class="sidebar-recent-session__text">
          <span class="sidebar-recent-session__title-row" data-testid="session-row-title">${renderHoverMarquee(session.title, "sidebar-recent-session__name")}</span>
          <span class="sidebar-recent-session__details"></span>
          ${depth > 0 && session.subagent ? html`<span class="sidebar-recent-session__duration">${subagentElapsed(session.subagent) ?? ""}</span>` : nothing}
          ${session.creating?.percent !== undefined ? html`<span class="sidebar-recent-session__duration">${session.creating.percent}%</span>` : nothing}
        </span>
      </a>
      </ui-tree-item-label>
      <span data-hui-tree-actions>
      ${renderPullRequestBadges(session)}
      <span class="sidebar-recent-session__aside session-row-aside">
      <span class="session-row-actions">
      <button
        class="session-action session-action--pin"
        data-sidebar-session-pin="true"
        type="button"
        title=${session.pinned ? "Unpin session" : "Pin session"}
        aria-label=${session.pinned ? "Unpin session" : "Pin session"}
        @click=${() => props.onTogglePin(session)}
      >${icons.pin}</button>
      <hui-menu class="session-menu" placement="bottom-end" distance="4" .open=${open}
        id=${menuId(session.id)} aria-label=${`Actions for ${session.title}`}
        @keydown=${sessionMenuShortcuts}
        @wa-after-show=${sessionMenuShortcuts}
        @wa-after-hide=${sessionMenuShortcuts}
        @wa-show=${(event: Event) => { (event.currentTarget as HTMLElement).dispatchEvent(new Event("openclaw-session-menu-open", { bubbles: true })); labelDropdown(event); if (!open) props.onToggleMenu(session.id); }}
        @wa-hide=${(event: Event) => { sessionMenuShortcuts.handleEvent(event); if (open) props.onCloseMenu(); }}
        @wa-select=${(event: CustomEvent<{ item: { value: string } }>) => {
          const trigger = (event.currentTarget as HTMLElement).querySelector<HTMLElement>('[slot="trigger"]');
          trigger?.focus();
          props.onCloseMenu();
          if (event.detail.item.value === "rename") { props.onRenameSession(session); closeContainingDrawer(event); }
          if (event.detail.item.value === "pin") props.onTogglePin(session);
          if (event.detail.item.value === "unread") props.onUpdateSession(session, { unread: !session.unread }, session.unread ? "Marked as read." : "Marked as unread.");
          if (event.detail.item.value === "archive") props.onUpdateSession(session, { archived: true }, "Session archived.");
          if (event.detail.item.value.startsWith("move:")) props.onMoveSession(session, event.detail.item.value.slice(5));
          if (event.detail.item.value.startsWith("copy:")) props.onCopySession(session, event.detail.item.value.slice(5) as SessionCopyAction);
          if (event.detail.item.value.startsWith("open:")) props.onOpenSession(session, event.detail.item.value.slice(5) as SessionOpenAction);
          if (event.detail.item.value === "split") { props.onSplitSession(session); closeContainingDrawer(event); }
          if (event.detail.item.value === "jira:create") { props.onCreateJiraIssue(session); closeContainingDrawer(event); }
          if (event.detail.item.value === "jira:link") { props.onLinkJiraIssue(session); closeContainingDrawer(event); }
          if (event.detail.item.value === "delete") { props.onDeleteSession(session); closeContainingDrawer(event); }
        }}>
        <button slot="trigger" type="button"
          class="session-action session-row__menu-btn ${hasDraft ? "session-row__menu-btn--draft" : ""}"
          aria-label=${`Actions for ${session.title}`} data-session-menu-trigger=${session.id}
          data-session-menu=${session.id}>
          <span class="session-row__draft-icon" aria-hidden="true">${icons.edit}</span>
          <span class="session-row__more-icon" aria-hidden="true">${icons.moreHorizontal}</span>
        </button>
        ${menusShown.has(session.id) ? html`<hui-menu-item value="pin" aria-keyshortcuts="P" class="session-menu__item"><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.pin}</span><span class="session-menu__text">${session.pinned ? "Unpin session" : "Pin session"}</span>${shortcut("P")}</hui-menu-item>
        <hui-menu-item value="rename" aria-keyshortcuts="R" class="session-menu__item"><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.edit}</span><span class="session-menu__text">Rename…</span>${shortcut("R")}</hui-menu-item>
        <hui-menu-item value="unread" aria-keyshortcuts="U" class="session-menu__item"><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.circle}</span><span class="session-menu__text">${session.unread ? "Mark as read" : "Mark as unread"}</span>${shortcut("U")}</hui-menu-item>
        <hui-menu-item value="archive" aria-keyshortcuts="A" class="session-menu__item"><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.box}</span><span class="session-menu__text">Archive session</span>${shortcut("A")}</hui-menu-item>
        <hui-menu-item value="split" class="session-menu__item" ?disabled=${!props.selectedSessionId || selected || splitOpen}><span class="session-menu__text">Open in split pane</span></hui-menu-item>
        ${linkedJira ? nothing : html`
        <hui-menu-item value="jira:create" class="session-menu__item"><span slot="icon" class="session-menu__icon session-menu__icon--jira" aria-hidden="true">${brandIcons.jira}</span><span class="session-menu__text">Create Jira work item…</span></hui-menu-item>
        <hui-menu-item value="jira:link" class="session-menu__item"><span slot="icon" class="session-menu__icon session-menu__icon--jira" aria-hidden="true">${brandIcons.jira}</span><span class="session-menu__text">Link Jira work item…</span></hui-menu-item>`}
        <div class="session-menu__separator" role="separator"></div>
        ${appearanceMenu(session, props)}
        <hui-menu-item class="session-menu__item session-menu__move-root">
          <span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.folder}</span><span class="session-menu__text">Move to group</span>
          ${sessionMoveGroupOptions(props.groups).map((group) => html`<hui-menu-item slot="submenu" value=${`move:${group.value}`}
            data-testid="session-move-group" class="session-menu__item session-menu__move-item" type="checkbox" .checked=${storedSessionGroup(session.group) === group.value}
            ?disabled=${storedSessionGroup(session.group) === group.value || props.sessionMovePendingId === session.id}>
            <span class="session-menu__text">${group.label}</span>
          </hui-menu-item>`)}
        </hui-menu-item>
        <div class="session-menu__separator" role="separator"></div>
        <hui-menu-item class="session-menu__item">
          <span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.copy}</span><span class="session-menu__text">Copy</span>
          <hui-menu-item slot="submenu" value="copy:link" class="session-menu__item"><span slot="icon" class="session-menu__icon">${icons.externalLink}</span><span class="session-menu__text">Session link</span></hui-menu-item>
          <hui-menu-item slot="submenu" value="copy:markdown" data-testid="session-copy-markdown" class="session-menu__item" ?disabled=${props.selectedSessionId !== session.id}><span slot="icon" class="session-menu__icon">${icons.fileText}</span><span class="session-menu__text">Conversation as Markdown</span></hui-menu-item>
          <hui-menu-item slot="submenu" value="copy:id" class="session-menu__item"><span slot="icon" class="session-menu__icon">${icons.copy}</span><span class="session-menu__text">Session ID</span></hui-menu-item>
          ${linkedJira ? html`<hui-menu-item slot="submenu" value="copy:jira" class="session-menu__item"><span slot="icon" class="session-menu__icon session-menu__icon--jira">${brandIcons.jira}</span><span class="session-menu__text">Jira link · ${linkedJira.key}</span></hui-menu-item>` : nothing}
        </hui-menu-item>
        <hui-menu-item class="session-menu__item">
          <span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.externalLink}</span><span class="session-menu__text">Open in</span>
          <hui-menu-item slot="submenu" value="open:tab" class="session-menu__item"><span slot="icon" class="session-menu__icon">${icons.externalLink}</span><span class="session-menu__text">New tab</span></hui-menu-item>
          <hui-menu-item slot="submenu" value="open:window" class="session-menu__item"><span slot="icon" class="session-menu__icon">${icons.grid}</span><span class="session-menu__text">New window</span></hui-menu-item>
          <hui-menu-item slot="submenu" value="open:editor" class="session-menu__item"><span slot="icon" class="session-menu__icon">${icons.squareTerminal}</span><span class="session-menu__text">Workspace · VS Code</span></hui-menu-item>
          ${linkedJira ? html`<hui-menu-item slot="submenu" value="open:jira" class="session-menu__item"><span slot="icon" class="session-menu__icon session-menu__icon--jira">${brandIcons.jira}</span><span class="session-menu__text">Jira · ${linkedJira.key}</span></hui-menu-item>` : nothing}
        </hui-menu-item>
        <div class="session-menu__separator" role="separator"></div>
        <hui-menu-item value="delete" aria-keyshortcuts="D" variant="danger" class="session-menu__item session-menu__item--destructive"><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.trash}</span><span class="session-menu__text">Delete…</span>${shortcut("D")}</hui-menu-item>` : nothing}
      </hui-menu>
      </span>
      </span>
      ${hasChildren ? html`<button
        type="button"
        class="session-tree-toggle"
        aria-label=${`${treeCollapsed ? "Expand" : "Collapse"} subagents of ${session.title}`}
        aria-expanded=${String(!treeCollapsed)}
        @click=${() => props.onToggleSessionTree(session.id)}
      ><span aria-hidden="true">${icons.chevronDown}</span></button>` : nothing}
      </span>
    </div>
  `;
}

/** One root tree's rows, nested: the root is the item, and the rows below it at the next depth are its group. */
function sessionTreeItems(rows: readonly SidebarSessionTreeRow[], props: ShellProps, root?: { className: string }): TemplateResult | typeof nothing {
  const [first, ...rest] = rows;
  if (!first) return nothing;
  const children: SidebarSessionTreeRow[][] = [];
  for (const row of rest) {
    if (row.depth === first.depth + 1 || !children.length) children.push([row]);
    else children.at(-1)!.push(row);
  }
  // The selected session's open tree draws the one panel around its whole subtree, on the item that spans it, so the
  // panel stays the shape it had on the wrapper.
  return html`<ui-tree-item value=${first.session.id} ?branch=${first.hasChildren}
    class=${root?.className || nothing}>
    ${sessionRow(first.session, first.session.id === props.selectedSessionId, props, first.depth, first.hasChildren, first.collapsed)}
    ${!first.collapsed && children.length ? html`<ui-tree-group>${children.map((child) => sessionTreeItems(child, props))}</ui-tree-group>` : nothing}
  </ui-tree-item>`;
}

function groupSection(group: SidebarSessionGroup, props: ShellProps, chiefs: ReadonlyMap<string, BotView>, filtering: boolean): TemplateResult {
  const fold = filtering ? undefined : { selectedId: props.selectedSessionId, toggled: props.toggledSessionTrees };
  // Each root and its visible descendants form one tree, nested the way the library reads it: a row's visible children
  // sit in its own group and a folded branch renders none, so `sessionTreeRows` alone decides what shows. Once
  // `components/ui-sdk/tree.ts` has loaded, the library owns the tree's roles, its roving tab stop and its keys; until
  // then the same rows keep today's markup and every row keeps its own tab stop.
  const rows = () => {
    const all = sessionTreeRows(group.sessions, fold);
    const trees: SidebarSessionTreeRow[][] = [];
    for (const row of all) {
      if (row.depth === 0 || !trees.length) trees.push([row]);
      else trees.at(-1)!.push(row);
    }
    // One tree per list, so the arrows walk every row on it; the selected session's own root carries the open panel.
    const expanded = all.filter((row) => row.hasChildren && !row.collapsed).map((row) => row.session.id);
    const open = (id: string) => {
      const session = group.sessions.find((candidate) => candidate.id === id);
      if (session) props.onSelectSession(session);
    };
    return html`<ui-tree aria-label=${group.kind === "none" ? "Sessions" : group.label || "Sessions"}
      current=${props.selectedSessionId} .expanded=${expanded} expand-on-press="false"
      @action=${(event: Event) => { const id = treeOpenedId(event); if (id) open(id); }}
      @expandedchange=${(event: Event) => {
        for (const id of treeExpandedChanges(treeExpandedIds(event), expanded)) props.onToggleSessionTree(id);
      }}>${trees.map((tree) => sessionTreeItems(tree, props,
        tree.length > 1 && tree.some(({ session }) => session.id === props.selectedSessionId)
          ? { className: "session-tree session-tree--active" }
          : undefined))}</ui-tree>`;
  };
  if (group.kind === "none") {
    return html`<hui-tree-view class="session-group__rows sidebar-recent-sessions__list">
      ${rows()}
    </hui-tree-view>`;
  }
  const isCollapsed = isSessionGroupCollapsed(
    props.collapsed,
    group.key,
    filtering ? "filtered" : "",
  );
  const draggedSession = props.groups.flatMap((entry) => entry.sessions)
    .find((session) => session.id === props.draggingSessionId);
  const targetGroup = storedSessionGroup(group.label);
  const acceptsDrop = group.kind === "custom" && Boolean(draggedSession)
    && storedSessionGroup(draggedSession?.group ?? "") !== targetGroup;
  const dropActive = acceptsDrop && props.sessionDropTarget === group.key;
  const order = customGroupOrder(props.groups);
  const orderIndex = order.indexOf(group.label);
  const canDragGroup = group.kind === "custom" && orderIndex >= 0 && !props.groupReorderPending;
  const acceptsGroup = group.kind === "custom" && Boolean(props.draggingGroup) && props.draggingGroup !== group.label;
  const groupDropPosition = (event: DragEvent): GroupDropTarget["position"] => {
    // OTHER is always last, so anything dropped on it lands just above it.
    if (group.label === "ungrouped") return "before";
    const head = (event.currentTarget as HTMLElement).querySelector(".sidebar-recent-sessions__head") ?? event.currentTarget as HTMLElement;
    const rect = head.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
  };
  const groupDrop = acceptsGroup && props.groupDropTarget?.group === group.label ? props.groupDropTarget.position : undefined;
  // The group's Chief of Staff, when the roster holds one and the shell can open its chat: one link per group rather than
  // a mark on every row a bot started.
  const chief = chiefs.get(group.label);
  return html`
    <section
      class="session-group sidebar-recent-sessions__group ${dropActive ? "sidebar-recent-sessions__group--session-drop" : ""} ${groupDrop ? `sidebar-recent-sessions__group--section-drop-${groupDrop}` : ""} ${props.draggingGroup === group.label ? "sidebar-recent-sessions__group--dragging" : ""}"
      data-session-group=${group.key}
      @dragover=${(event: DragEvent) => {
        if (props.draggingGroup) {
          if (!acceptsGroup) return;
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
          const position = groupDropPosition(event);
          if (props.groupDropTarget?.group !== group.label || props.groupDropTarget.position !== position) {
            props.onGroupDragOver({ group: group.label, position });
          }
          return;
        }
        if (!acceptsDrop) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
        props.onSessionDragOver(group.key);
      }}
      @dragleave=${(event: DragEvent) => {
        if (event.relatedTarget instanceof Node && (event.currentTarget as HTMLElement).contains(event.relatedTarget)) return;
        if (props.draggingGroup) {
          props.onGroupDragLeave(group.label);
          return;
        }
        props.onSessionDragLeave(group.key);
      }}
      @drop=${(event: DragEvent) => {
        if (props.draggingGroup) {
          if (!acceptsGroup) return;
          event.preventDefault();
          props.onReorderGroup(props.draggingGroup, { group: group.label, position: groupDropPosition(event) });
          props.onGroupDragEnd();
          return;
        }
        if (!acceptsDrop || !draggedSession) return;
        event.preventDefault();
        props.onMoveSession(draggedSession, targetGroup);
        props.onSessionDragEnd();
      }}
    >
      <div
        class="sidebar-recent-sessions__head ${canDragGroup ? "sidebar-recent-sessions__head--draggable" : ""}"
        draggable=${canDragGroup ? "true" : "false"}
        @mousedown=${(event: MouseEvent) => {
          // The label/toggle starts a group drag (a plain click still toggles);
          // the New session and menu actions never do.
          (event.currentTarget as HTMLElement).toggleAttribute("data-group-drag-blocked", Boolean((event.target as Element).closest(".sidebar-session-group-actions")));
        }}
        @mouseup=${(event: MouseEvent) => (event.currentTarget as HTMLElement).removeAttribute("data-group-drag-blocked")}
        @dragstart=${(event: DragEvent) => {
          const head = event.currentTarget as HTMLElement;
          const blocked = head.hasAttribute("data-group-drag-blocked");
          head.removeAttribute("data-group-drag-blocked");
          if (!canDragGroup || blocked || !event.dataTransfer || event.target !== head) {
            if (event.target === head) event.preventDefault();
            return;
          }
          event.stopPropagation();
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("application/x-hui-session-group", group.label);
          event.dataTransfer.setData("text/plain", sessionGroupLabel(group.label));
          props.onGroupDragStart(group.label);
        }}
        @dragend=${(event: DragEvent) => {
          if (event.target === event.currentTarget) props.onGroupDragEnd();
        }}
      >
        ${canDragGroup ? html`<span class="sidebar-session-group-drag-handle" aria-hidden="true"></span>` : nothing}
        <button
          type="button"
          class="session-group__toggle sidebar-session-group-toggle"
          aria-expanded=${String(!isCollapsed)}
          title=${group.kind === "project" ? group.cwd : nothing}
          @click=${() => props.onToggleGroup(group.key)}
        >
          <span class="session-group__chevron" aria-hidden="true">${icons.chevron}</span>
          <span class="session-group__label sidebar-recent-sessions__label-text">${sessionGroupLabel(group.label)}</span>
        </button>
        <span class="sidebar-session-group-actions">
          ${chief && props.onOpenBot ? html`<a
            href=${navigationPath({ kind: "bot", id: chief.id })}
            class="session-group__chief"
            draggable="false"
            data-testid="session-group-chief"
            aria-label=${`Open ${chief.name}'s chat`}
            @click=${(event: MouseEvent) => {
              if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              closeContainingDrawer(event, false, true);
              props.onOpenBot?.(chief.id);
            }}
          >${renderBotAvatar(chief, "sm")}</a>` : nothing}
          <button type="button" aria-label=${`New session in ${sessionGroupLabel(group.label)}`} @click=${(event: Event) => {
            closeContainingDrawer(event);
            openNewSession(props, group.kind === "project" ? { label: "ungrouped", cwd: group.cwd, sessions: [] } : group);
          }}>${icons.plus}</button>
          ${group.kind !== "custom" || group.label === "ungrouped" ? nothing : html`
            <hui-menu class="session-menu sidebar-session-group-menu" placement="bottom-end" distance="4"
              .open=${props.groupMenuFor === group.label} aria-label=${`Group options for ${group.label}`}
              @keydown=${closeDropdownOnEscape}
              @wa-show=${(event: Event) => { labelDropdown(event); if (props.groupMenuFor !== group.label) props.onToggleGroupMenu(group.label); }}
              @wa-hide=${() => { if (props.groupMenuFor === group.label) props.onCloseGroupMenu(); }}
              @wa-select=${(event: CustomEvent<{ item: { value: string } }>) => {
                const action = event.detail.item.value;
                if (action === "move-up" || action === "move-down") {
                  props.onCloseGroupMenu();
                  const target = order[orderIndex + (action === "move-up" ? -1 : 1)];
                  if (target) props.onReorderGroup(group.label, { group: target, position: action === "move-up" ? "before" : "after" });
                  (event.currentTarget as HTMLElement).querySelector<HTMLElement>('[slot="trigger"]')?.focus();
                  return;
                }
                if (action !== "defaults" && action !== "rename" && action !== "new" && action !== "delete" && action !== "chief") return;
                (event.currentTarget as HTMLElement).querySelector<HTMLElement>('[slot="trigger"]')?.focus();
                props.onCloseGroupMenu();
                props.onGroupAction(action, group);
                closeContainingDrawer(event);
              }}>
              <button slot="trigger" type="button" aria-label=${`Group options for ${group.label}`} data-group-menu-trigger=${group.label}>${icons.moreHorizontal}</button>
              ${([
                ["defaults", "New session defaults", icons.settings],
                ["rename", "Rename group", icons.edit],
                ["new", "New group", icons.folder],
                ["chief", "Create Chief of Staff", icons.zap],
              ] as const).map(([action, label, icon]) => html`
                <hui-menu-item value=${action} class="session-menu__item"><span slot="icon" class="session-menu__icon" aria-hidden="true">${icon}</span><span class="session-menu__text">${label}</span></hui-menu-item>
              `)}
              <div class="session-menu__separator" role="separator"></div>
              <hui-menu-item value="move-up" class="session-menu__item" ?disabled=${orderIndex <= 0 || props.groupReorderPending}><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.arrowUp}</span><span class="session-menu__text">Move group up</span></hui-menu-item>
              <hui-menu-item value="move-down" class="session-menu__item" ?disabled=${orderIndex < 0 || orderIndex >= order.length - 1 || props.groupReorderPending}><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.arrowDown}</span><span class="session-menu__text">Move group down</span></hui-menu-item>
              <div class="session-menu__separator" role="separator"></div>
              <hui-menu-item value="delete" variant="danger" class="session-menu__item session-menu__item--destructive"><span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.trash}</span><span class="session-menu__text">Delete group</span></hui-menu-item>
            </hui-menu>`}

        </span>
      </div>
      ${
        isCollapsed
          ? nothing
          : html`<hui-tree-view class="session-group__rows sidebar-recent-sessions__list">
              ${rows()}
            </hui-tree-view>`
      }
    </section>
  `;
}

/** Rows in the list's shape while the registry read is pending, so the list
 * does not jump from one line of text to rows. */
function renderSessionPlaceholder() {
  return html`<div class="sidebar-placeholder session-group__rows sidebar-recent-sessions__list" role="status" aria-label="Loading sessions…">
    ${Array.from({ length: 6 }, () => html`<span class="sidebar-placeholder__row">
      <span class="sidebar-placeholder__lead skeleton"></span>
      <span class="sidebar-placeholder__title skeleton"></span>
    </span>`)}
  </div>`;
}

function renderImportNote(props: ShellProps) {
  if (!props.importNote) {
    return nothing;
  }
  return html`<p class="sidebar-list__note ${props.importFailed ? "is-error" : ""}" role="status">
    ${props.importNote}
  </p>`;
}

/** The auxiliary sidebar's content for the current destination. Page destinations keep only the rail. */
type SidebarContext = "agents" | "bots" | "settings" | "none";

function sidebarContext(props: ShellProps): SidebarContext {
  if (props.settingsOpen) return "settings";
  if (props.view === "bot" || props.view === "bots") return "bots";
  if (props.view === "home" || (props.view === "surface" && props.activePage?.id === "new-session")) return "agents";
  return "none";
}

/** The compact icon-only destination rail: Agents, Bots, page destinations, the gateway picker and Settings. */
const botRailIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svg`<rect x="3" y="11" width="18" height="10" rx="2" /><circle cx="12" cy="5" r="2" /><path d="M12 7v4" /><path d="M8 16h.01M16 16h.01" />`}</svg>`;

/** Which list a rail destination opens in the auxiliary sidebar. Agents and Bots (and the PI brand, which opens
 * Agents) swap only that list, so a phone keeps the drawer open for the operator's next tap; every other destination
 * draws a page in main and closes the drawer. */
export type RailDestination = "agents" | "bots" | "settings" | "page" | "extension";

export function railKeepsDrawer(destination: RailDestination): boolean {
  return destination === "agents" || destination === "bots";
}

/** Left-click navigation shared by the rail: modifiers keep the browser's own link behaviour, and a narrow drawer
 * closes unless the destination swaps the sidebar's list beneath it. */
export function railLink(event: MouseEvent, navigate: () => void, keepDrawer = false) {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (!keepDrawer) closeContainingDrawer(event, false, true);
  navigate();
}

/** The sidebar footer: this page's gateway, with the others this device knows behind it. Choosing one navigates to
 * it; Add a gateway… opens the Add gateway dialog in place. A gateway that stopped answering says Offline and keeps
 * Retry connection first, so the way to another one never disappears behind the failure. Escape closes the menu and
 * returns focus to the button, exactly as the session menus do. `rail` draws only its icon and status dot for the
 * icon-only rail, with the current name in its accessible label and tooltip. */
function renderGatewayPicker(props: ShellProps, rail = false) {
  const current = props.gateways.find((gateway) => gateway.state === "current");
  const name = current?.name ?? "HUI";
  const offline = props.gatewayOffline;
  const label = offline ? `Gateway offline: ${name}. Choose another gateway.` : `Gateway: ${name}`;
  return html`<hui-menu class="session-menu sidebar-gateway-menu ${rail ? "rail-gateway-menu" : ""}" placement="top-start" distance="8"
    aria-label="Gateways" @wa-show=${labelDropdown} @keydown=${closeDropdownOnEscape}
    @wa-select=${(event: CustomEvent<{ item: { value: string } }>) => {
      (event.currentTarget as HTMLElement).querySelector<HTMLElement>('[slot="trigger"]')?.focus();
      const value = event.detail.item.value;
      if (value === "add") {
        closeContainingDrawer(event);
        props.onAddGateway();
        return;
      }
      if (value === "retry") {
        closeContainingDrawer(event);
        props.onRetryGateway();
        return;
      }
      if (value.startsWith("switch:")) props.onSwitchGateway(value.slice("switch:".length));
    }}>
    ${rail
      ? html`<button slot="trigger" type="button" class="rail-item rail-gateway" data-testid="rail-gateway"
          aria-label=${label} data-hui-tooltip=${label} aria-haspopup="menu">
          ${icons.globe}
          <span class="sidebar-gateway__dot sidebar-gateway__dot--${offline ? "offline" : "current"}" aria-hidden="true"></span>
        </button>`
      : html`<button slot="trigger" type="button" class="sidebar-gateway" data-testid="sidebar-gateway"
          aria-label=${label} aria-haspopup="menu">
          <span class="sidebar-gateway__dot sidebar-gateway__dot--${offline ? "offline" : "current"}" aria-hidden="true"></span>
          <span class="sidebar-gateway__name">${name}</span>
          <span class="sidebar-gateway__chevron" aria-hidden="true">${icons.chevronDown}</span>
        </button>`}
    <div class="sidebar-session-sort-menu__label">Gateways</div>
    ${props.gateways.map((gateway) => html`<hui-menu-item class="session-menu__item sidebar-gateway-menu__item"
      value=${`switch:${gateway.url}`} data-url=${gateway.url} data-state=${gateway.state}
      ?disabled=${gateway.state === "current"}>
      <span slot="icon" class="sidebar-gateway__dot sidebar-gateway__dot--${gateway.state}" aria-hidden="true"></span>
      <span class="session-menu__text sidebar-gateway-menu__name">${gateway.name}</span>
      <span slot="details" class="sidebar-gateway-menu__state">${gateway.state === "current" ? (offline ? "Offline" : "Current") : gateway.state === "offline" ? "Offline" : nothing}</span>
    </hui-menu-item>`)}
    ${offline ? html`<hui-menu-item class="session-menu__item sidebar-gateway-menu__retry" value="retry">
      <span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.refresh}</span>
      <span class="session-menu__text">Retry connection</span>
    </hui-menu-item>` : nothing}
    <div class="session-menu__separator" role="separator"></div>
    <hui-menu-item class="session-menu__item sidebar-gateway-menu__add" value="add">
      <span slot="icon" class="session-menu__icon" aria-hidden="true">${icons.plus}</span>
      <span class="session-menu__text">Add a gateway…</span>
    </hui-menu-item>
  </hui-menu>`;
}

function renderRail(props: ShellProps) {
  const settingsActive = props.settingsOpen === true;
  const agentsActive = !settingsActive && (props.view === "home" || (props.view === "surface" && props.activePage?.id === "new-session"));
  const botsActive = !settingsActive && (props.view === "bot" || props.view === "bots");
  const agentsCount = props.agentsNeedsCount ?? 0;
  const botsCount = props.botsNeedsCount ?? 0;
  return html`<nav class="shell-rail" aria-label="Primary navigation" data-testid="primary-navigation">
    <a
      class="rail-brand"
      href="/"
      aria-label="PI"
      draggable="false"
      @click=${(event: MouseEvent) => railLink(event, props.onOpenAgents, railKeepsDrawer("agents"))}
    >
      <img src="/pi-logo-3d.png" alt="" aria-hidden="true" />
    </a>
    <a
      href="/"
      class="rail-item ${agentsActive ? "rail-item--active" : ""}"
      data-testid="rail-item"
      aria-label="Agents"
      aria-describedby=${agentsCount > 0 ? "nav-agents-count-desc" : nothing}
      data-hui-tooltip="Agents"
      aria-current=${agentsActive ? "page" : "false"}
      draggable="false"
      @click=${(event: MouseEvent) => railLink(event, props.onOpenAgents, railKeepsDrawer("agents"))}
    >${icons.messageSquare}<span class="sr-only">Agents</span>${agentsCount > 0
      ? html`<span class="rail-item__count" data-testid="nav-agents-count">${agentsCount}</span><span class="sr-only" id="nav-agents-count-desc">${agentsCount} waiting on you</span>`
      : nothing}</a>
    <a
      href=${navigationPath({ kind: "bots" })}
      class="rail-item ${botsActive ? "rail-item--active" : ""}"
      data-testid="rail-item"
      aria-label="Bots"
      aria-describedby=${botsCount > 0 ? "nav-bots-count-desc" : nothing}
      data-hui-tooltip="Bots"
      aria-current=${botsActive ? "page" : "false"}
      draggable="false"
      @click=${(event: MouseEvent) => railLink(event, props.onOpenBots, railKeepsDrawer("bots"))}
    >${botRailIcon}<span class="sr-only">Bots</span>${botsCount > 0
      ? html`<span class="rail-item__count" data-testid="nav-bots-count">${botsCount}</span><span class="sr-only" id="nav-bots-count-desc">${botsCount} waiting on you</span>`
      : nothing}</a>
    ${renderNavDestinations(props, settingsActive, PRIMARY_NAV.filter((item) => RAIL_WORKSPACE_PAGES.has(item.id)))}
    <div class="rail-divider" role="presentation"></div>
    ${renderNavDestinations(props, settingsActive, PRIMARY_NAV.filter((item) => !RAIL_WORKSPACE_PAGES.has(item.id)))}
    ${props.extensionPages.map((page) => {
      const active = !settingsActive && props.activeExtensionPageId === page.id;
      return html`<a
        href=${navigationPath({ kind: "extension-page", id: page.id })}
        class="rail-item ${active ? "rail-item--active" : ""}"
        data-testid="nav-extension-page"
        aria-label=${page.title}
        data-hui-tooltip=${page.title}
        aria-current=${active ? "page" : "false"}
        draggable="false"
        @click=${(event: MouseEvent) => railLink(event, () => props.onOpenExtensionPage(page.id), railKeepsDrawer("extension"))}
      >${extensionPanelIcon(page.icon)}<span class="sr-only">${page.title}</span></a>`;
    })}
    <div class="rail-spacer"></div>
    ${renderGatewayPicker(props, true)}
    <a
      href=${props.settingsHref ?? "/settings/appearance"}
      data-testid="nav-settings"
      class="rail-item rail-item--settings ${settingsActive ? "rail-item--active" : ""}"
      aria-label="Settings"
      data-hui-tooltip="Settings"
      aria-current=${settingsActive ? "page" : "false"}
      draggable="false"
      @click=${(event: MouseEvent) => railLink(event, props.onOpenSettings, railKeepsDrawer("settings"))}
    >${icons.settings}<span class="sr-only">Settings</span></a>
  </nav>`;
}

/** Draw the rail entries of the given PRIMARY_NAV items: an entry whose page is
 * absent, or the Software Factory while `labs.factory` is off, draws nothing. */
function renderNavDestinations(
  props: ShellProps,
  settingsActive: boolean,
  items: readonly (typeof PRIMARY_NAV)[number][],
) {
  return items.map((item) => {
    const page = props.pages.find((candidate) => candidate.id === item.id);
    if (!page) return nothing;
    // The Software Factory is a preview: its destination exists only while Settings → Labs holds `labs.factory` on.
    if (item.id === "factory" && props.labsFactory !== true) return nothing;
    const active = !settingsActive && props.view === "surface" && props.activePage?.id === page.id;
    const count = item.id === "dashboard" ? props.dashboardNeedsCount : item.id === "factory" ? props.factoryNeedsCount : undefined;
    const describedBy = (count ?? 0) > 0 ? (item.id === "dashboard" ? "nav-dashboard-count-desc" : "nav-factory-count-desc") : nothing;
    return html`<a
      href=${navigationPath({ kind: "page", page })}
      class="rail-item ${active ? "rail-item--active" : ""}"
      data-testid="nav-item"
      aria-label=${item.label}
      aria-describedby=${describedBy}
      data-hui-tooltip=${item.label}
      aria-current=${active ? "page" : "false"}
      draggable="false"
      @click=${(event: MouseEvent) => railLink(event, () => props.onOpenPage(page), railKeepsDrawer("page"))}
    >${item.icon}<span class="sr-only">${item.label}</span>${(count ?? 0) > 0
      ? item.id === "dashboard"
        ? html`<span class="rail-item__count" data-testid="nav-dashboard-count">${count}</span><span class="sr-only" id="nav-dashboard-count-desc">${count} waiting on you</span>`
        : html`<span class="rail-item__count" data-testid="nav-factory-count">${count}</span><span class="sr-only" id="nav-factory-count-desc">${count} waiting on you</span>`
      : nothing}</a>`;
  });
}

function renderSidebarHeader(title: string) {
  return html`<div class="sidebar-brand" data-testid="sidebar-header">
    <button
      type="button"
      class="sidebar-brand__icon sidebar-brand__header-control sidebar-brand__collapse"
      aria-label="Collapse sidebar"
      title="Collapse sidebar"
      aria-expanded="true"
      @click=${toggleDesktopSidebar}
    >${icons.panelLeftClose}</button>
    <span class="sidebar-brand__title">${title}</span>
  </div>`;
}

function renderSidebarSearch(label: string, value: string, onInput: (value: string) => void) {
  return html`<label class="sidebar-search ${value.trim() ? "sidebar-search--active" : ""}">
    <span class="sidebar-search__icon" aria-hidden="true">${icons.search}</span>
    <input
      type="search"
      placeholder=${label}
      aria-label=${label}
      .value=${value}
      @input=${(event: Event) => onInput((event.target as HTMLInputElement).value)}
    />
  </label>`;
}

function renderAgentsSidebar(props: ShellProps, visibleGroups: readonly SidebarSessionGroup[], filtering: boolean) {
  const chiefs = chiefsByGroup(props.bots.roster.bots);
  return html`<div class="sidebar-shell__content">
    <div class="sidebar-shell__body" id="sidebar-panel">
      <div class="sidebar-sessions">
        <div class="sidebar-recent-sessions__toolbar sidebar-session-toolbar">
          <span>Sessions</span>
          <span>
            ${renderSidebarSessionOptions(props.sessionOptions, props.onSessionOptions)}
            <button type="button" aria-label="New group" title="New group" data-new-group-trigger @click=${(event: Event) => {
              props.onNewGroup();
              closeContainingDrawer(event);
            }}>${icons.plus}</button>
          </span>
        </div>
        <div class="sidebar-list sidebar-recent-sessions" aria-label="Sessions">
          ${props.error
            ? html`<p class="sidebar-list__note is-error">${props.error}</p>`
            : props.loading
              ? renderSessionPlaceholder()
            : visibleGroups.length === 0
              ? html`<div class="sidebar-empty">
                  <p class="sidebar-list__note" role="status">${filtering ? "No matching sessions." : "No sessions yet."}</p>
                  ${filtering ? nothing : renderImportNote(props)}
                </div>`
              : html`${visibleGroups.map((group) => groupSection(group, props, chiefs, filtering))}`}
        </div>
      </div>
    </div>
  </div>`;
}

function renderBotsSidebar(props: ShellProps) {
  return html`<div class="sidebar-shell__content">
    <div class="sidebar-shell__body" id="sidebar-panel">
      <div class="sidebar-sessions sidebar-sessions--bots">
        <div class="sidebar-recent-sessions__toolbar sidebar-session-toolbar">
          <span>Bots</span>
          <span>
            ${renderNewBotButton({
              workers: props.bots.workers, onNew: props.bots.onNew, onCreate: props.bots.onCreate, onImport: props.bots.onImport, creating: props.bots.creating,
              ...(props.bots.onWorkersMenu ? { onOpen: props.bots.onWorkersMenu } : {}),
              closeDrawer: (event) => closeContainingDrawer(event),
            })}
          </span>
        </div>
        <div class="sidebar-list sidebar-recent-sessions bot-roster" aria-label="Bots">
          ${renderBotRoster(props.bots.roster, {
            navigate: (event) => closeContainingDrawer(event, false, true),
            dialog: (event) => closeContainingDrawer(event),
          })}
        </div>
      </div>
    </div>
  </div>`;
}

export function renderSidebar(props: ShellProps) {
  const query = props.search.trim().toLocaleLowerCase();
  const filtering = Boolean(query) || props.sessionOptions.status !== "all";
  const visibleGroups = sidebarSessionGroups(props.groups, props.search, props.sessionOptions);
  const context = sidebarContext(props);
  const settings = context === "settings";
  const searchLabel = settings ? "Search settings" : context === "bots" ? "Search bots" : "Search sessions";
  const content = settings
    ? props.settingsSidebar ?? nothing
    : context === "none"
      ? nothing
      : html`${renderSidebarHeader(context === "bots" ? "Bots" : "Agents")}
        ${renderSidebarSearch(searchLabel, context === "bots" ? props.bots.search : props.search, (value) => (context === "bots" ? props.bots.onSearch : props.onSearch)(value))}
        ${context === "bots" ? renderBotsSidebar(props) : renderAgentsSidebar(props, visibleGroups, filtering)}`;
  return html`<hui-session-hovercard-provider .sessions=${props.groups.flatMap((group) => group.sessions)}>
    <header class="topbar">
      <div class="topnav-shell">
        <button
          type="button"
          class="topbar-icon-btn topbar-nav-toggle"
          aria-label="Open navigation"
          aria-controls="primary-navigation-drawer"
          aria-expanded="false"
          @click=${toggleNavigationDrawer}
        >${icons.menu}</button>
        <div class="topnav-shell__content">
          <div class="topbar-brand" aria-label="PI">
            <img class="topbar-brand__logo" src="/pi-logo-3d.png" alt="" aria-hidden="true" />
            <span class="topbar-brand__title">PI</span>
          </div>
        </div>
        <div class="topnav-shell__actions">
          ${context === "none" || settings ? nothing : html`<button type="button" class="topbar-search" aria-label=${searchLabel} @click=${focusSessionSearch}>
            ${icons.search}
          </button>`}
        </div>
      </div>
    </header>
    <button
      type="button"
      class="shell-nav-backdrop sidebar-backdrop"
      tabindex="-1"
      aria-label="Close navigation"
      @click=${(event: Event) => closeContainingDrawer(event, true)}
    ></button>
    ${renderRail(props)}
    <div class="shell-nav" id="primary-navigation-drawer" data-testid="shell-sidebar">
      <!-- Static on purpose: a fresh node starts closed, matching SHELL_DRAWER_DEFAULT_OPEN (pinned false by tests),
           and setNavigationDrawer owns data-open on the live node. A Lit binding would rewrite it to "false" on
           every render, closing an open drawer whenever the view changes beneath it. -->
      <aside
        class="sidebar ${settings ? "settings-sidebar settings-nav" : ""} ${context === "none" ? "sidebar--none" : ""}"
        data-open="false"
        tabindex="-1"
        @keydown=${(event: KeyboardEvent) => {
          if (event.key === "Escape" && props.groupMenuFor) {
            event.preventDefault();
            event.stopPropagation();
            const trigger = (event.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-group-menu-trigger="${CSS.escape(props.groupMenuFor)}"]`);
            props.onCloseGroupMenu();
            queueMicrotask(() => trigger?.focus());
            return;
          }
          if (event.key === "Escape" && props.menuFor) {
            event.preventDefault();
            event.stopPropagation();
            const sidebar = event.currentTarget as HTMLElement;
            const trigger = [...sidebar.querySelectorAll<HTMLElement>("[data-session-menu-trigger]")]
              .find((candidate) => candidate.dataset.sessionMenuTrigger === props.menuFor);
            props.onCloseMenu();
            queueMicrotask(() => trigger?.focus());
            return;
          }
          closeDrawerOnEscape(event);
        }}
      >
        <div class="sidebar-shell sidebar-drawer__body">${content}</div>
      </aside>
      <div
        class="sidebar-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        aria-valuemin=${SIDEBAR_WIDTH_MIN}
        aria-valuemax=${SIDEBAR_WIDTH_MAX}
        aria-valuenow=${sidebarWidth()}
        tabindex="0"
        @pointerdown=${startSidebarResize}
        @keydown=${resizeSidebarWithKeys}
      ></div>
    </div>
    <button type="button" class="shell-chrome-controls" aria-label="Expand sidebar" @click=${toggleDesktopSidebar}>${icons.panelLeftOpen}</button>
  </hui-session-hovercard-provider>`;
}

function openNewSession(props: ShellProps, group?: SessionGroup) {
  props.onNewSession(group);
}

function shellFromEvent(event: Event): HTMLElement | null {
  return event.currentTarget instanceof HTMLElement
    ? event.currentTarget.closest<HTMLElement>(".app-shell")
    : null;
}

function focusSessionSearch(event: Event) {
  const shell = shellFromEvent(event);
  const sidebar = shell?.querySelector<HTMLElement>(".sidebar");
  if (sidebar && matchMedia(APP_SHELL_DRAWER_MEDIA).matches && sidebar.dataset.open !== "true") {
    setNavigationDrawer(sidebar, true, false);
  }
  queueMicrotask(() => shell?.querySelector<HTMLInputElement>('.sidebar input[type="search"]')?.focus());
}

export function toggleDesktopSidebar(event: Event) {
  const shell = shellFromEvent(event);
  if (!shell || matchMedia(APP_SHELL_DRAWER_MEDIA).matches) {
    return;
  }
  const collapsed = shell.dataset["navCollapsed"] !== "true";
  shell.dataset["navCollapsed"] = String(collapsed);
  shell.querySelector<HTMLElement>(".sidebar-brand__collapse")
    ?.setAttribute("aria-expanded", String(!collapsed));
  // The collapse toggle and the restore control share one spot, so focus moves to
  // whichever is now shown: a second click or Enter in place undoes the first.
  const next = collapsed ? ".shell-chrome-controls" : ".sidebar-brand__collapse";
  requestAnimationFrame(() => shell.querySelector<HTMLElement>(next)?.focus());
}

export function closeDrawerOnEscape(event: KeyboardEvent) {
  if (event.key !== "Escape") {
    return;
  }
  const current = event.currentTarget;
  if (!(current instanceof HTMLElement)) {
    return;
  }
  const sidebar = current.matches(".sidebar")
    ? current
    : current.querySelector<HTMLElement>(".sidebar");
  if (!sidebar || sidebar.dataset.open !== "true") {
    return;
  }
  event.preventDefault();
  setNavigationDrawer(sidebar, false, true);
}

export function toggleNavigationDrawer(event: Event) {
  const sidebar = shellFromEvent(event)?.querySelector<HTMLElement>(".sidebar");
  if (sidebar) {
    setNavigationDrawer(sidebar, sidebar.dataset.open !== "true", false);
  }
}

export function closeContainingDrawer(event: Event, returnFocus = false, focusMain = false) {
  const target = event.currentTarget;
  if (!(target instanceof HTMLElement) || !matchMedia(APP_SHELL_DRAWER_MEDIA).matches) {
    return;
  }
  const sidebar = target.closest<HTMLElement>(".app-shell")?.querySelector<HTMLElement>(".sidebar");
  if (!sidebar) {
    return;
  }
  setNavigationDrawer(sidebar, false, returnFocus);
  if (focusMain) {
    queueMicrotask(() =>
      sidebar.closest<HTMLElement>(".app-shell")
        ?.querySelector<HTMLElement>(".main-header__title, .page-title")
        ?.focus(),
    );
  }
}

/** The attributes an open or closed drawer puts on the shell: every trigger's name and expansion, main and the
 * global update notice unreachable while the drawer covers them, and the shell's own mark so a render can tell an
 * open drawer in one attribute read. Shared by setNavigationDrawer and the quiet re-sync a render does, so there is
 * one source of truth for the state. Returns the trigger a close gives focus back to. */
function applyNavigationDrawerState(sidebar: HTMLElement, open: boolean): HTMLButtonElement | null | undefined {
  const shell = typeof sidebar.closest === "function"
    ? sidebar.closest<HTMLElement>(".app-shell")
    : null;
  // On the shell rather than the sidebar: a render can replace the sidebar's list beneath it while the shell stays.
  shell?.toggleAttribute("data-hui-drawer-open", open);
  // A shell holds more than one trigger: the chat pane or bot board draws its own while the topbar's stays in the DOM
  // (hidden or shown by the route), and Lit reuses those nodes across views. Every one of them has to tell the same
  // state, or a route back to the topbar shows a stale "Close navigation" over a closed drawer.
  const chatToggles = shell ? [...shell.querySelectorAll<HTMLButtonElement>(".chat-pane__nav-toggle")] : [];
  const topbarToggles = shell ? [...shell.querySelectorAll<HTMLButtonElement>(".topbar-nav-toggle")] : [];
  const fallback = chatToggles.length + topbarToggles.length === 0
    ? sidebar.querySelector<HTMLButtonElement>(".topbar")
    : null;
  for (const trigger of [...chatToggles, ...topbarToggles, ...(fallback ? [fallback] : [])]) {
    trigger.setAttribute("aria-expanded", String(open));
    trigger.setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
  }
  const main = shell?.querySelector<HTMLElement>(".main")
    ?? sidebar.parentElement?.querySelector<HTMLElement>(".main");
  main?.toggleAttribute("inert", open);
  // Direct children only: the chat draws its own sleep notice with this class, and the drawer must not inert that one.
  sidebar.closest?.(".hui-application")?.querySelector(":scope > .hui-update-notice")?.toggleAttribute("inert", open);
  return chatToggles[0] ?? topbarToggles[0] ?? fallback;
}

/** Re-applies an open drawer's attributes to the shell a render just drew, without moving focus: the sidebar's
 * static data-open keeps the drawer open while a view or Settings change swaps its list, so the new header toggle
 * and main have to be told the drawer is open. A closed drawer normalizes to closed. */
export function syncNavigationDrawerControls(sidebar: HTMLElement) {
  applyNavigationDrawerState(sidebar, sidebar.dataset.open === "true");
}

/** Keep the drawer's visual and accessibility states in one transaction. The
 * main region must not remain keyboard- or screen-reader-reachable behind the
 * modal drawer on narrow screens. */
export function setNavigationDrawer(
  sidebar: HTMLElement,
  open: boolean,
  returnFocus: boolean,
  media?: DrawerMediaQuery,
) {
  const reconciledOpen = open && bindDrawerToNarrowMedia(
    sidebar,
    () => setNavigationDrawer(sidebar, false, false),
    media,
  );
  if (!reconciledOpen) {
    unbindDrawerMedia(sidebar);
  }
  sidebar.dataset.open = String(reconciledOpen);
  const trigger = applyNavigationDrawerState(sidebar, reconciledOpen);
  if (reconciledOpen && typeof sidebar.focus === "function") {
    queueMicrotask(() => sidebar.focus());
  }
  if (!reconciledOpen && returnFocus) {
    trigger?.focus();
  }
}

/** A back press closes the phone's navigation drawer the way Escape does. False when no drawer is open (a wide
 * layout keeps its sidebar), so the press falls through to the next thing that can take it. */
export function closeNavigationDrawerOnBack(root: ParentNode): boolean {
  const sidebar = root.querySelector<HTMLElement>('.sidebar[data-open="true"]');
  if (!sidebar || !matchMedia(APP_SHELL_DRAWER_MEDIA).matches) return false;
  setNavigationDrawer(sidebar, false, true);
  return true;
}

/** Every routed view renders its own header, so main only hosts the body. */
export function renderMain(props: ShellProps, body: TemplateResult) {
  const chatLike = !props.settingsOpen && (
    props.view === "home" ||
    props.view === "bot" ||
    props.view === "bots" ||
    (props.view === "surface" && props.activePage?.id === "new-session"));
  return html`
    <main id="control-ui-main" class="main content ${props.settingsOpen ? "settings-main" : ""} ${chatLike ? "content--chat" : ""}">
      ${body}
    </main>
  `;
}
