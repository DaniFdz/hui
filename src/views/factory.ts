/**
 * The Software Factory page: the Control Room (project pills, the Decision Inbox, the Agent Lanes and the Follow-ups)
 * in a scrolling main column beside the docked General Chief / Quick Task sidebar, and the Lane Detail a lane address
 * opens in that same column. The page draws only what its props carry and sends every action out through a callback;
 * the controller in `src/controllers/factory-controller.ts` owns the reads, the poll and the writes.
 *
 * With Settings → Labs holding `labs.factory` off the page is dormant: it offers the Labs switch that turns the preview
 * on and draws no factory control at all, so a closed preview makes no request and shows no refusal.
 */
import { html, nothing, type TemplateResult } from "lit";
import { icons } from "../lib/icons.ts";
import type {
  FactoryArtifact,
  FactoryCreateLaneRequest,
  FactoryDecision,
  FactoryFollowup,
  FactoryLane,
  FactoryLaneSummary,
  FactoryPipelineInfo,
  FactoryProjectMemoryResponse,
  FactoryWorkerPool,
  FactoryWorkerSelection,
} from "../api/schema/factory.ts";
import type { FactoryChiefResponse, FactoryCrewResponse } from "../api/schema/factory.ts";
import { filterFactoryDecisions, filterFactoryFollowups, filterFactoryLanes, factoryGroupPills } from "../lib/factory/control-room.ts";
import { loadViewAssets } from "../lib/view-assets.ts";
import { renderFactoryInbox } from "./factory-inbox.ts";
import { renderFactoryFollowups, renderFactoryLanes } from "./factory-lanes.ts";
import { renderFactoryLaneDetail } from "./factory-detail.ts";
import { renderFactorySidebar, renderFactorySidebarRail, type FactorySidebarHandlers, type FactorySidebarView } from "./factory-sidebar.ts";

loadViewAssets(() => import("../styles/factory.css"));

/** What answering one card offers. */
export type FactoryAnswer = { optionId?: string; text?: string };

/** Everything the page draws, and every action it reports. */
export type FactoryProps = {
  /** Settings → Labs holds `labs.factory` on. Off draws the dormant page and nothing else. */
  enabled: boolean;
  revision: number;
  lanes: readonly FactoryLaneSummary[];
  decisions: readonly FactoryDecision[];
  followups: readonly FactoryFollowup[];
  stateLoaded: boolean;
  stateError: string;
  groupFilter: string;
  /** The lane the address names, and its detail while it is read. */
  selectedLaneId: string | null;
  lane: FactoryLane | undefined;
  laneDecisions: readonly FactoryDecision[];
  laneArtifacts: readonly FactoryArtifact[];
  laneLoading: boolean;
  laneError: string;
  sidebarCollapsed: boolean;
  sidebarView: FactorySidebarView;
  /** The Quick Task form's worktree choice, held by the controller so a poll cannot undo it. */
  quickTaskWorktree: boolean;
  onQuickTaskWorktree: (checked: boolean) => void;
  /** The Quick Task form's own launch refusal, said in the form and never in the page's action banner. */
  quickTaskError: string;
  /** A Quick Task launch is in flight. */
  quickTaskPending: boolean;
  chief: FactoryChiefResponse | undefined;
  chiefLoading: boolean;
  chiefError: string;
  crew: FactoryCrewResponse | undefined;
  crewError: string;
  memory: FactoryProjectMemoryResponse | undefined;
  memoryRepo: string;
  memoryLoading: boolean;
  memoryError: string;
  pipelines: readonly FactoryPipelineInfo[];
  pipelinesError: string;
  pools: readonly FactoryWorkerPool[];
  poolsError: string;
  selectionCheck: FactoryWorkerSelection | undefined;
  selectionError: string;
  busyLaneIds: ReadonlySet<string>;
  busyDecisionIds: ReadonlySet<string>;
  busyFollowupIds: ReadonlySet<string>;
  actionError: string;
  actionNotice: string;
  /** The session groups a quick task may name. */
  groups: readonly string[];
  onSelectGroup: (group: string) => void;
  onRefresh: () => void;
  onOpenLane: (id: string | null) => void;
  onAnswerDecision: (id: string, answer: FactoryAnswer) => void;
  onPauseLane: (id: string) => void;
  onResumeLane: (id: string) => void;
  onCloseLane: (id: string, force: boolean) => void;
  onSteerLane: (id: string, text: string) => void;
  onTakeoverLane: (id: string) => void;
  onPromoteFollowup: (id: string) => void;
  onDismissFollowup: (id: string) => void;
  onAssignFollowup: (id: string) => void;
  onToggleSidebar: () => void;
  onChooseSidebarView: (view: FactorySidebarView) => void;
  /** The collapsed rail's jump control: shows that view and expands the sidebar again. */
  onShowSidebarView: (view: FactorySidebarView) => void;
  onOpenChief: () => void;
  onOpenSession: (sessionId: string) => void;
  onLoadCrew: () => void;
  onLoadMemory: (repo: string) => void;
  onClearMemory: () => void;
  onCreateLane: (request: FactoryCreateLaneRequest) => Promise<boolean>;
  /** Drops the Quick Task form's refusal the moment the operator tries the launch again. */
  onClearQuickTaskError: () => void;
  onLoadPipelines: () => void;
  onLoadPools: () => void;
  onCheckSelection: () => void;
  onDismissActionError: () => void;
};

/** The page's own header: what it is, its Preview badge, Refresh and the sidebar's opener on a narrow layout. */
function renderHeader(props: FactoryProps): TemplateResult {
  return html`<header class="factory-page__head" data-testid="factory-page-head">
    <div class="factory-page__heading">
      <h1 class="factory-page__title" tabindex="-1" data-testid="page-title">Software Factory</h1>
      <span class="factory-page__badge" data-testid="factory-preview-badge">Preview</span>
    </div>
    <div class="factory-page__head-actions">
      <button type="button" class="btn btn--sm" data-testid="factory-refresh" @click=${() => props.onRefresh()}>Refresh</button>
      ${props.sidebarCollapsed
        // A wide layout leaves the rail as the opener; below 1100px the rail is hidden and the header opens it.
        ? html`<button type="button" class="btn btn--ghost btn--icon chat-icon-btn factory-sidebar-toggle" data-testid="factory-sidebar-toggle"
            aria-label="Show the Factory sidebar" aria-expanded="false" aria-controls="factory-sidebar" data-hui-tooltip="Show the Factory sidebar"
            @click=${() => props.onToggleSidebar()}>${icons.panelRightOpen}</button>`
        : nothing}
    </div>
  </header>`;
}

/** The Labs switch the dormant page points at: one link, no factory control. */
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

/** The project filter pills: All projects, then one per group with a lane. */
function renderGroupPills(props: FactoryProps): TemplateResult {
  return html`<div class="factory-pills" role="group" aria-label="Project filters" data-testid="factory-group-pills">
    ${factoryGroupPills(props.lanes, props.groupFilter).map((pill) => html`<button type="button" class="factory-pill"
      data-testid="factory-group-pill" data-group=${pill.value} aria-pressed=${String(pill.value === props.groupFilter)}
      @click=${() => props.onSelectGroup(pill.value)}>${pill.label}<span class="factory-pill__count">${pill.count}</span></button>`)}
  </div>`;
}

/** What the page says about its last action, and the control that dismisses a failure. */
function renderActionStatus(props: FactoryProps): TemplateResult | typeof nothing {
  if (!props.actionError && !props.actionNotice) return nothing;
  if (props.actionError) {
    return html`<p class="factory-error factory-action" role="alert" data-testid="factory-action-error">${props.actionError}
      <button type="button" class="btn btn--sm" @click=${() => props.onDismissActionError()}>Dismiss</button></p>`;
  }
  return html`<p class="factory-notice factory-action" role="status" data-testid="factory-action-notice">${props.actionNotice}</p>`;
}

const sidebarHandlers = (props: FactoryProps): FactorySidebarHandlers => ({
  onChooseView: props.onChooseSidebarView,
  onToggleSidebar: props.onToggleSidebar,
  onShowView: props.onShowSidebarView,
  onOpenChief: props.onOpenChief,
  onReloadCrew: props.onLoadCrew,
  onOpenSession: props.onOpenSession,
  onLoadMemory: props.onLoadMemory,
  onClearMemory: props.onClearMemory,
  onCreateLane: props.onCreateLane,
  onClearQuickTaskError: props.onClearQuickTaskError,
});

/** The Right sidebar, or its collapsed rail. */
function renderSidebarRegion(props: FactoryProps): TemplateResult {
  return props.sidebarCollapsed
    ? renderFactorySidebarRail(sidebarHandlers(props))
    : renderFactorySidebar({
        view: props.sidebarView,
        chief: props.chief,
        chiefLoading: props.chiefLoading,
        chiefError: props.chiefError,
        crew: props.crew,
        crewError: props.crewError,
        memory: props.memory,
        memoryRepo: props.memoryRepo,
        memoryLoading: props.memoryLoading,
        memoryError: props.memoryError,
        pipelines: props.pipelines,
        pipelinesError: props.pipelinesError,
        pools: props.pools,
        poolsError: props.poolsError,
        groups: props.groups,
        quickTaskWorktree: props.quickTaskWorktree,
        onQuickTaskWorktree: props.onQuickTaskWorktree,
        busy: props.busyLaneIds.size > 0 || props.quickTaskPending,
        notice: props.actionNotice,
        error: props.quickTaskError,
        handlers: sidebarHandlers(props),
      });
}

/** The Control Room's main column. */
function renderControlRoom(props: FactoryProps): TemplateResult {
  const lanes = filterFactoryLanes(props.lanes, props.groupFilter);
  const decisions = filterFactoryDecisions(props.decisions, props.groupFilter, props.lanes);
  const followups = filterFactoryFollowups(props.followups, props.groupFilter);
  const open = decisions.filter((decision) => decision.status === "open");
  const settled = decisions.filter((decision) => decision.status !== "open");
  return html`<main class="factory-main" data-testid="factory-control-room" data-group-filter=${props.groupFilter}>
    ${renderGroupPills(props)}
    ${renderActionStatus(props)}
    ${!props.stateLoaded && !props.stateError ? html`<p class="factory-empty" role="status" data-testid="factory-loading">Reading the factory…</p>` : nothing}
    ${props.stateError ? html`<p class="factory-error" role="alert" data-testid="factory-error">${props.stateError}</p>` : nothing}
    ${renderFactoryInbox({
      decisions: open,
      settled,
      busyDecisionIds: props.busyDecisionIds,
      onAnswer: props.onAnswerDecision,
    })}
    ${renderFactoryLanes({
      lanes,
      busyLaneIds: props.busyLaneIds,
      handlers: {
        onOpenLane: (id) => props.onOpenLane(id),
        onPauseLane: props.onPauseLane,
        onResumeLane: props.onResumeLane,
        onCloseLane: props.onCloseLane,
      },
    })}
    ${renderFactoryFollowups({
      followups,
      lanes: props.lanes,
      busyFollowupIds: props.busyFollowupIds,
      handlers: {
        onPromoteFollowup: props.onPromoteFollowup,
        onDismissFollowup: props.onDismissFollowup,
        onAssignFollowup: props.onAssignFollowup,
        onOpenLane: (id) => props.onOpenLane(id),
      },
    })}
  </main>`;
}

/** The page: dormant, one lane's detail, or the Control Room. */
export function renderFactoryPage(props: FactoryProps): TemplateResult {
  if (!props.enabled) return renderDormant();
  const detail = props.selectedLaneId !== null;
  return html`<div class="factory-page" data-testid="factory-page" data-state=${detail ? "lane" : "control-room"}>
    <div class="factory-workspace">
      <div class="factory-workspace__main">
        ${renderHeader(props)}
        ${detail
          ? html`<main class="factory-main" data-testid="factory-lane-page-main">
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
                  onPauseLane: props.onPauseLane,
                  onResumeLane: props.onResumeLane,
                  onSteerLane: props.onSteerLane,
                  onCloseLane: props.onCloseLane,
                  onTakeoverLane: props.onTakeoverLane,
                  onAnswerDecision: props.onAnswerDecision,
                },
              })}
            </main>`
          : renderControlRoom(props)}
      </div>
      ${renderSidebarRegion(props)}
    </div>
  </div>`;
}

/** The lane a Factory address names, read by `src/hui-app.ts` on a reload, Back and Forward. */
export { factoryLaneFromSearch } from "../lib/navigation.ts";
