/**
 * The reworked Software Factory page: Control Room with three sections — Decisions (Review Center), Agent Lanes (live
 * 30m task timeline), and Follow-ups (always-expanded arrow-navigated card) — paired with a collapsible, resizable
 * Chief of Staff live session sidebar, a "New Agent Lane" new-chat-style modal, and the reworked Task View when a lane
 * row is clicked (`/factory?lane=<id>`).
 *
 * With Settings → Labs holding `labs.factory` off the page is dormant and draws no factory control at all.
 */
import { html, nothing, type TemplateResult } from "lit";
import type {
  FactoryArtifact,
  FactoryChiefResponse,
  FactoryCreateLaneRequest,
  FactoryDecision,
  FactoryFollowup,
  FactoryLane,
  FactoryLaneSummary,
} from "../api/schema/factory.ts";
import type { PickerOption } from "../lib/picker-options.ts";
import { filterFactoryDecisions, filterFactoryFollowups, filterFactoryLanes, factoryGroupPills } from "../lib/factory/control-room.ts";
import { loadViewAssets } from "../lib/view-assets.ts";
import type { ExpandedFollowupItem } from "./chat/task-suggestion-card.ts";
import { renderFactoryInbox } from "./factory-inbox.ts";
import { renderFactoryFollowups, renderFactoryLanes } from "./factory-lanes.ts";
import { renderFactoryLaneDetail } from "./factory-detail.ts";
import { renderFactorySidebar, renderFactorySidebarRail } from "./factory-sidebar.ts";
import type { NewLaneGroupInfo, NewLanePrefill } from "../components/factory-new-lane-dialog.ts";
import "../components/factory-new-lane-dialog.ts";

loadViewAssets(() => import("../styles/factory.css"));

/** What answering one decision card submits. */
export type FactoryAnswer = { optionId?: string; text?: string };

/** Everything the Factory page draws, and every callback it reports up to `src/hui-app.ts`. */
export type FactoryProps = {
  enabled: boolean;
  revision: number;
  lanes: readonly FactoryLaneSummary[];
  decisions: readonly FactoryDecision[];
  followups: readonly FactoryFollowup[];
  followupIndex: number;
  followupCopiedId: string;
  jiraConfigured: boolean;
  stateLoaded: boolean;
  stateError: string;
  groupFilter: string;
  selectedLaneId: string | null;
  lane: FactoryLane | undefined;
  laneDecisions: readonly FactoryDecision[];
  laneArtifacts: readonly FactoryArtifact[];
  laneLoading: boolean;
  laneError: string;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  chief: FactoryChiefResponse | undefined;
  chiefLoading: boolean;
  chiefError: string;
  /** Embedded live Chief of Staff session chat rendered by `src/hui-app.ts`. */
  chiefChat: TemplateResult | undefined;
  newLaneOpen: boolean;
  newLaneLaunching: boolean;
  newLaneError: string;
  newLanePrefill: NewLanePrefill | undefined;
  groupInfos: readonly NewLaneGroupInfo[];
  workerOptions: readonly PickerOption[];
  directorySuggestions: readonly string[];
  busyLaneIds: ReadonlySet<string>;
  busyDecisionIds: ReadonlySet<string>;
  busyFollowupIds: ReadonlySet<string>;
  actionError: string;
  actionNotice: string;
  onSelectGroup: (group: string) => void;
  onRefresh: () => void;
  onOpenLane: (id: string | null) => void;
  onAnswerDecision: (id: string, answer: FactoryAnswer) => void;
  onSteerLane: (id: string, text: string) => void;
  onFollowupIndex: (index: number) => void;
  onStartFactoryFromFollowup: (item: ExpandedFollowupItem) => void;
  onCreateJiraFromFollowup?: (item: ExpandedFollowupItem) => void;
  onCopyFollowup: (item: ExpandedFollowupItem) => void;
  onDismissFollowup: (id: string) => void;
  onToggleSidebar: () => void;
  onResizeSidebar: (widthPx: number) => void;
  onOpenChief: () => void;
  onOpenSession: (sessionId: string) => void;
  onOpenNewLane: () => void;
  onCloseNewLane: () => void;
  onDirectoryInput: (value: string) => void;
  onCreateLane: (request: FactoryCreateLaneRequest) => void;
  onDismissActionError: () => void;
};

const plusIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>`;

/** Top page header: title, Preview badge, New Agent Lane primary button, Refresh, and Chief sidebar toggle. */
function renderHeader(props: FactoryProps): TemplateResult {
  return html`<header class="factory-page__head" data-testid="factory-page-head">
    <div class="factory-page__heading">
      <h1 class="factory-page__title" tabindex="-1" data-testid="page-title">Software Factory</h1>
      <span class="factory-page__badge" data-testid="factory-preview-badge">Preview</span>
    </div>
    <div class="factory-page__head-actions">
      <button type="button" class="btn btn--sm primary factory-page__new-lane" data-testid="factory-new-lane"
        @click=${() => props.onOpenNewLane()}>${plusIcon}<span>New Agent Lane</span></button>
      <button type="button" class="btn btn--sm" data-testid="factory-refresh" @click=${() => props.onRefresh()}>Refresh</button>
      <button type="button" class="btn btn--sm" data-testid="factory-sidebar-toggle"
        aria-expanded=${String(!props.sidebarCollapsed)} aria-controls="factory-sidebar"
        @click=${() => props.onToggleSidebar()}>${props.sidebarCollapsed ? "Show Chief" : "Hide Chief"}</button>
    </div>
  </header>`;
}

/** Dormant screen when `labs.factory` is off. */
function renderDormant(): TemplateResult {
  return html`<div class="factory-page factory-page--dormant" data-testid="factory-page" data-state="dormant">
    <section class="factory-dormant" data-testid="factory-dormant">
      <h1 class="factory-page__title" tabindex="-1" data-testid="page-title">Software Factory is off</h1>
      <p class="factory-dormant__copy">The Software Factory is a preview behind one Labs key. Your lanes, decisions and
        artifacts stay stored while it is off, and turn back up as they were when it is on.</p>
      <a class="btn primary" href="/labs" data-testid="factory-open-labs">Open Labs</a>
    </section>
  </div>`;
}

/** Project filter pills: All projects, then one pill per group with a lane. */
function renderGroupPills(props: FactoryProps): TemplateResult {
  return html`<div class="factory-pills" role="group" aria-label="Project filters" data-testid="factory-group-pills">
    ${factoryGroupPills(props.lanes, props.groupFilter).map((pill) => html`<button type="button" class="factory-pill"
      data-testid="factory-group-pill" data-group=${pill.value} aria-pressed=${String(pill.value === props.groupFilter)}
      @click=${() => props.onSelectGroup(pill.value)}>${pill.label}<span class="factory-pill__count">${pill.count}</span></button>`)}
  </div>`;
}

function renderActionStatus(props: FactoryProps): TemplateResult | typeof nothing {
  if (!props.actionError && !props.actionNotice) return nothing;
  if (props.actionError) {
    return html`<p class="factory-error factory-action" role="alert" data-testid="factory-action-error">${props.actionError}
      <button type="button" class="btn btn--sm" @click=${() => props.onDismissActionError()}>Dismiss</button></p>`;
  }
  return html`<p class="factory-notice factory-action" role="status" data-testid="factory-action-notice">${props.actionNotice}</p>`;
}

function renderSidebarRegion(props: FactoryProps): TemplateResult {
  return props.sidebarCollapsed
    ? renderFactorySidebarRail({ onToggleSidebar: props.onToggleSidebar })
    : renderFactorySidebar({
        chief: props.chief,
        chiefLoading: props.chiefLoading,
        chiefError: props.chiefError,
        chiefChat: props.chiefChat,
        width: props.sidebarWidth,
        handlers: {
          onToggleSidebar: props.onToggleSidebar,
          onResizeSidebar: props.onResizeSidebar,
          onOpenChief: props.onOpenChief,
          onOpenSession: props.onOpenSession,
        },
      });
}

function renderControlRoom(props: FactoryProps): TemplateResult {
  const lanes = filterFactoryLanes(props.lanes, props.groupFilter);
  const decisions = filterFactoryDecisions(props.decisions, props.groupFilter, props.lanes);
  const followups = filterFactoryFollowups(props.followups, props.groupFilter);
  const openDecisions = decisions.filter((decision) => decision.status === "open");
  const settledDecisions = decisions.filter((decision) => decision.status !== "open");

  return html`<div class="factory-page__body ${props.sidebarCollapsed ? "factory-page__body--collapsed" : ""}">
    <main class="factory-main" data-testid="factory-control-room" data-group-filter=${props.groupFilter}>
      ${renderGroupPills(props)}
      ${renderActionStatus(props)}
      ${!props.stateLoaded && !props.stateError ? html`<p class="factory-empty" role="status" data-testid="factory-loading">Reading the factory…</p>` : nothing}
      ${props.stateError ? html`<p class="factory-error" role="alert" data-testid="factory-error">${props.stateError}</p>` : nothing}
      ${renderFactoryInbox({
        decisions: openDecisions,
        settled: settledDecisions,
        busyDecisionIds: props.busyDecisionIds,
        onAnswer: props.onAnswerDecision,
      })}
      ${renderFactoryLanes({
        lanes,
        decisions,
        busyDecisionIds: props.busyDecisionIds,
        onOpenLane: (id) => props.onOpenLane(id),
        onAnswerDecision: props.onAnswerDecision,
      })}
      ${renderFactoryFollowups({
        followups,
        lanes: props.lanes,
        index: props.followupIndex,
        copiedId: props.followupCopiedId,
        jiraConfigured: props.jiraConfigured,
        busyFollowupIds: props.busyFollowupIds,
        handlers: {
          onIndex: props.onFollowupIndex,
          onStartFactoryTask: props.onStartFactoryFromFollowup,
          ...(props.onCreateJiraFromFollowup ? { onCreateJira: props.onCreateJiraFromFollowup } : {}),
          onCopy: props.onCopyFollowup,
          onDismiss: props.onDismissFollowup,
          onOpenLane: (id) => props.onOpenLane(id),
        },
      })}
    </main>
    ${renderSidebarRegion(props)}
  </div>`;
}

/** The Factory page: dormant, Task View, or Control Room, plus the New Agent Lane modal. */
export function renderFactoryPage(props: FactoryProps): TemplateResult {
  if (!props.enabled) return renderDormant();
  const detail = props.selectedLaneId !== null;
  return html`<div class="factory-page" data-testid="factory-page" data-state=${detail ? "lane" : "control-room"}>
    ${renderHeader(props)}
    ${detail
      ? html`<div class="factory-page__body ${props.sidebarCollapsed ? "factory-page__body--collapsed" : ""}">
          <main class="factory-main" data-testid="factory-lane-page-main">
            ${renderActionStatus(props)}
            ${renderFactoryLaneDetail({
              lane: props.lane,
              laneId: props.selectedLaneId ?? "",
              decisions: props.laneDecisions,
              artifacts: props.laneArtifacts,
              busyDecisionIds: props.busyDecisionIds,
              busyLaneIds: props.busyLaneIds,
              loading: props.laneLoading,
              error: props.laneError,
              handlers: {
                onBack: () => props.onOpenLane(null),
                onSteerLane: props.onSteerLane,
                onAnswerDecision: props.onAnswerDecision,
              },
            })}
          </main>
          ${renderSidebarRegion(props)}
        </div>`
      : renderControlRoom(props)}
    <hui-factory-new-lane-dialog
      .open=${props.newLaneOpen}
      .launching=${props.newLaneLaunching}
      .error=${props.newLaneError}
      .groups=${props.groupInfos}
      .workers=${props.workerOptions}
      .directorySuggestions=${props.directorySuggestions}
      .prefill=${props.newLanePrefill}
      .onDirectoryInput=${props.onDirectoryInput}
      .onSubmitLane=${props.onCreateLane}
      .onClose=${props.onCloseNewLane}
    ></hui-factory-new-lane-dialog>
  </div>`;
}

export { factoryLaneFromSearch } from "../lib/navigation.ts";
