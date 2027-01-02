/**
 * The reworked Software Factory page: full-width Control Room with Pending drafts above five sections — Decisions
 * (the questionnaire-backed Decisions card), Agent Lanes (the lanes in hand on a live 30m task timeline with "+ New Agent Lane" inside its header
 * and total spend per lane), Finished (the lanes that ended and await a close), Follow-ups (always-expanded
 * arrow-navigated card) and Outcomes (the ledger's outcome aggregate, per pipeline and stage), then the Archive of the
 * lanes already closed, searched by title, group and pipeline — plus a
 * bottom-right floating Chief of Staff chat bubble/popover, a New Session-style "New Agent Lane" prompt modal (with
 * dictation & file/screenshot attachments), the one Close lane confirmation, and the reworked Task View
 * (`/factory?lane=<id>`).
 */
import { html, nothing, type TemplateResult } from "lit";
import type { FactoryAnswerOptions } from "../api/factory.ts";
import type {
  FactoryArtifact,
  FactoryChiefResponse,
  FactoryDecisionAnswerEntry,
  FactoryCreateLaneRequest,
  FactoryDecision,
  FactoryDraftSummary,
  FactoryFollowup,
  FactoryLane,
  FactoryLaneSummary,
  FactoryLaneWorker,
  FactoryOutcomesResponse,
} from "../api/schema/factory.ts";
import type { PickerOption } from "../lib/picker-options.ts";
import { archivedLanes, filterFactoryDecisions, filterFactoryDrafts, filterFactoryFinishedLanes, filterFactoryFollowups, filterFactoryLanes, factoryGroupPills } from "../lib/factory/control-room.ts";
import { loadViewAssets } from "../lib/view-assets.ts";
import type { DictationProps } from "./home.ts";
import type { ExpandedFollowupItem } from "./chat/task-suggestion-card.ts";
import { renderPendingDrafts } from "./factory-drafts.ts";
import { renderFactoryInbox } from "./factory-inbox.ts";
import { renderFactoryArchive, renderFactoryFinished, renderFactoryFollowups, renderFactoryLanes } from "./factory-lanes.ts";
import { renderFactoryLaneDetail } from "./factory-detail.ts";
import { renderFactoryOutcomes } from "./factory-outcomes.ts";
import { renderFactoryChiefWidget } from "./factory-sidebar.ts";
import type { NewLaneGroupInfo, NewLanePrefill } from "../components/factory-new-lane-dialog.ts";
import type { FactoryCloseDialogState } from "../components/factory-close-dialog.ts";
import "../components/factory-new-lane-dialog.ts";
import "../components/factory-close-dialog.ts";

loadViewAssets(() => import("../styles/factory.css"));

/** What answering one decision card submits. */
export type FactoryAnswer = { optionId?: string; text?: string; answers?: FactoryDecisionAnswerEntry[] };

/** Everything the Factory page draws, and every callback it reports up to `src/hui-app.ts`. */
export type FactoryProps = {
  enabled: boolean;
  revision: number;
  lanes: readonly FactoryLaneSummary[];
  decisions: readonly FactoryDecision[];
  followups: readonly FactoryFollowup[];
  followupIndex: number;
  /** The follow-up the operator just dismissed: the Follow-ups card keeps it in its slot, dimmed, instead of collapsing. */
  followupDismissedId: string;
  followupCopiedId: string;
  jiraConfigured: boolean;
  /** The outcome aggregate over the lanes the ledger retains, and why the last read failed when one did. */
  outcomes: FactoryOutcomesResponse | undefined;
  outcomesError: string;
  drafts: readonly FactoryDraftSummary[];
  stateLoaded: boolean;
  stateError: string;
  groupFilter: string;
  /** What the operator typed into the Archive's search box, narrowing the closed lanes. */
  archiveQuery: string;
  selectedLaneId: string | null;
  /** The decision card a Factory link named, focused once its lane is in front. */
  focusedDecisionId: string | null;
  /** The pending draft row a Factory link named, focused on the Control Room. */
  focusedDraftId: string | null;
  lane: FactoryLane | undefined;
  laneDecisions: readonly FactoryDecision[];
  laneArtifacts: readonly FactoryArtifact[];
  /** The worker sessions the lane in front still has at work, for its takeover controls. */
  laneWorkers: readonly FactoryLaneWorker[];
  laneLoading: boolean;
  laneError: string;
  chiefOpen: boolean;
  chiefFullscreen: boolean;
  chief: FactoryChiefResponse | undefined;
  chiefLoading: boolean;
  chiefError: string;
  /** Embedded live Chief of Staff session chat rendered by `src/hui-app.ts`. */
  chiefChat: TemplateResult | undefined;
  newLaneOpen: boolean;
  newLaneLaunching: boolean;
  newLaneError: string;
  newLanePrefill: NewLanePrefill | undefined;
  dictation: DictationProps | undefined;
  dictatedChunk: { seq: number; text: string } | undefined;
  groupInfos: readonly NewLaneGroupInfo[];
  workerOptions: readonly PickerOption[];
  directorySuggestions: readonly string[];
  busyLaneIds: ReadonlySet<string>;
  busyDecisionIds: ReadonlySet<string>;
  busyFollowupIds: ReadonlySet<string>;
  busyDraftIds: ReadonlySet<string>;
  /** The page's one action message: what an answered card's GitHub step is now — the lane performs it and this is
   * what GitHub reports for the pull request — or why an action or a GitHub read failed. */
  actionError: string;
  actionNotice: string;
  /** The lane the Close lane confirmation names, and what the worktree guard refused it for, or nothing when closed. */
  closeDialog: FactoryCloseDialogState | undefined;
  /** A close is in flight: the confirmation's actions rest and a dismiss is ignored. */
  closePending: boolean;
  onSelectGroup: (group: string) => void;
  /** The Archive search changed: the query the Control Room holds. */
  onArchiveQuery: (query: string) => void;
  onRefresh: () => void;
  onOpenLane: (id: string | null) => void;
  onAnswerDecision: (id: string, answer: FactoryAnswer, options?: FactoryAnswerOptions) => void;
  onSteerLane: (id: string, text: string) => Promise<boolean>;
  /** Takes one of a lane's conversations over: its leader's, or the worker session the id names. */
  onTakeOver: (id: string, sessionId?: string) => void;
  /** Pauses a running or waiting lane. */
  onPauseLane?: (id: string) => void;
  /** Resumes a paused lane and re-enters its leader conversation. */
  onResumeLane?: (id: string) => void;
  onFollowupIndex: (index: number) => void;
  onStartFactoryFromFollowup: (item: ExpandedFollowupItem) => void;
  onCreateJiraFromFollowup?: (item: ExpandedFollowupItem) => void;
  onCopyFollowup: (item: ExpandedFollowupItem) => void;
  onDismissFollowup: (id: string) => void;
  onToggleChief: () => void;
  onToggleChiefFullscreen: () => void;
  onReviewDraft: (id: string) => void;
  onDismissDraft: (id: string) => void;
  onOpenChief: () => void;
  onOpenSession: (sessionId: string) => void;
  onOpenNewLane: () => void;
  onCloseNewLane: () => void;
  /** Folder completion for the picked worker, or this machine while Auto leaves the machine to the pool. */
  onDirectoryInput: (value: string, worker?: string) => void;
  onCreateLane: (request: FactoryCreateLaneRequest) => void;
  onDismissActionError: () => void;
  /** Opens the one Close lane confirmation for a lane the Control Room's Finished list or the Task View named. */
  onRequestCloseLane: (id: string) => void;
  /** Answers that confirmation: `false` closes the lane, `true` closes it discarding the worktree. */
  onConfirmCloseLane: (force: boolean) => void;
  onDismissCloseDialog: () => void;
};

/** Top page header: title, Preview badge, and Refresh. */
function renderHeader(props: FactoryProps): TemplateResult {
  return html`<header class="factory-page__head" data-testid="factory-page-head">
    <div class="factory-page__heading">
      <h1 class="factory-page__title" tabindex="-1" data-testid="page-title">Software Factory</h1>
      <span class="factory-page__badge" data-testid="factory-preview-badge">Preview</span>
    </div>
    <div class="factory-page__head-actions">
      <button type="button" class="btn btn--sm" data-testid="factory-refresh" @click=${() => props.onRefresh()}>Refresh</button>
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

function renderControlRoom(props: FactoryProps): TemplateResult {
  const lanes = filterFactoryLanes(props.lanes, props.groupFilter);
  const finished = filterFactoryFinishedLanes(props.lanes, props.groupFilter);
  // The Archive is the way back to a lane that is gone from every other section, so it lists every closed lane the
  // ledger holds whatever project pill is pressed; its own search narrows them by title, group and pipeline.
  const archived = archivedLanes(props.lanes);
  const decisions = filterFactoryDecisions(props.decisions, props.groupFilter, props.lanes);
  const followups = filterFactoryFollowups(props.followups, props.groupFilter);
  const openDecisions = decisions.filter((decision) => decision.status === "open");

  const drafts = filterFactoryDrafts(props.drafts, props.groupFilter);
  return html`<main class="factory-main" data-testid="factory-control-room" data-group-filter=${props.groupFilter}>
    ${renderGroupPills(props)}
    ${renderActionStatus(props)}
    ${!props.stateLoaded && !props.stateError ? html`<p class="factory-empty" role="status" data-testid="factory-loading">Reading the factory…</p>` : nothing}
    ${props.stateError ? html`<p class="factory-error" role="alert" data-testid="factory-error">${props.stateError}</p>` : nothing}
    ${renderPendingDrafts({
      drafts,
      busyDraftIds: props.busyDraftIds,
      focusedDraftId: props.focusedDraftId,
      handlers: {
        onReviewDraft: props.onReviewDraft,
        onDismissDraft: props.onDismissDraft,
      },
    })}
    ${renderFactoryInbox({
      decisions: openDecisions,
      busyDecisionIds: props.busyDecisionIds,
      focusedDecisionId: props.focusedDecisionId,
      onAnswer: props.onAnswerDecision,
      onOpenLane: (id) => props.onOpenLane(id),
    })}
    ${renderFactoryLanes({
      lanes,
      decisions,
      busyDecisionIds: props.busyDecisionIds,
      onOpenLane: (id) => props.onOpenLane(id),
      onOpenNewLane: props.onOpenNewLane,
      onAnswerDecision: props.onAnswerDecision,
    })}
    ${renderFactoryFinished({
      lanes: finished,
      busyLaneIds: props.busyLaneIds,
      onOpenLane: (id) => props.onOpenLane(id),
      onRequestCloseLane: (id) => props.onRequestCloseLane(id),
    })}
    ${renderFactoryFollowups({
      followups,
      lanes: props.lanes,
      index: props.followupIndex,
      dismissedId: props.followupDismissedId,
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
    ${renderFactoryOutcomes({ outcomes: props.outcomes, error: props.outcomesError })}
    ${renderFactoryArchive({
      lanes: archived,
      query: props.archiveQuery,
      onQuery: (query) => props.onArchiveQuery(query),
      onOpenLane: (id) => props.onOpenLane(id),
      onOpenSession: (sessionId) => props.onOpenSession(sessionId),
    })}
  </main>`;
}

/** The Factory page: dormant, Task View, or Control Room, plus the floating Chief widget & New Lane modal. */
export function renderFactoryPage(props: FactoryProps): TemplateResult {
  if (!props.enabled) return renderDormant();
  const detail = props.selectedLaneId !== null;
  return html`<div class="factory-page" data-testid="factory-page" data-state=${detail ? "lane" : "control-room"}>
    ${renderHeader(props)}
    ${detail
      ? html`<main class="factory-main" data-testid="factory-lane-page-main">
          ${renderActionStatus(props)}
          ${renderFactoryLaneDetail({
            lane: props.lane,
            laneId: props.selectedLaneId ?? "",
            decisions: props.laneDecisions,
            artifacts: props.laneArtifacts,
            workers: props.laneWorkers,
            busyDecisionIds: props.busyDecisionIds,
            focusedDecisionId: props.focusedDecisionId,
            busyLaneIds: props.busyLaneIds,
            loading: props.laneLoading,
            error: props.laneError,
            handlers: {
              onBack: () => props.onOpenLane(null),
              onSteerLane: props.onSteerLane,
              onTakeOver: props.onTakeOver,
              ...(props.onPauseLane ? { onPauseLane: props.onPauseLane } : {}),
              ...(props.onResumeLane ? { onResumeLane: props.onResumeLane } : {}),
              onAnswerDecision: props.onAnswerDecision,
              onRequestCloseLane: (id) => props.onRequestCloseLane(id),
            },
          })}
        </main>`
      : renderControlRoom(props)}
    ${renderFactoryChiefWidget({
      open: props.chiefOpen,
      fullscreen: props.chiefFullscreen,
      chief: props.chief,
      chiefLoading: props.chiefLoading,
      chiefError: props.chiefError,
      chiefChat: props.chiefChat,
      handlers: {
        onToggleOpen: props.onToggleChief,
        onToggleFullscreen: props.onToggleChiefFullscreen,
        onOpenChief: props.onOpenChief,
        onOpenSession: props.onOpenSession,
      },
    })}
    <hui-factory-new-lane-dialog
      .open=${props.newLaneOpen}
      .launching=${props.newLaneLaunching}
      .error=${props.newLaneError}
      .groups=${props.groupInfos}
      .workers=${props.workerOptions}
      .directorySuggestions=${props.directorySuggestions}
      .prefill=${props.newLanePrefill}
      .dictation=${props.dictation}
      .dictatedChunk=${props.dictatedChunk}
      .onDirectoryInput=${props.onDirectoryInput}
      .onSubmitLane=${props.onCreateLane}
      .onClose=${props.onCloseNewLane}
    ></hui-factory-new-lane-dialog>
    ${props.closeDialog
      ? html`<hui-factory-close-dialog
          .title=${props.closeDialog.title}
          .riskLines=${props.closeDialog.riskLines}
          .error=${props.closeDialog.error ?? ""}
          .pending=${props.closePending}
          .onConfirm=${(force: boolean) => props.onConfirmCloseLane(force)}
          .onDismiss=${props.onDismissCloseDialog}
        ></hui-factory-close-dialog>`
      : nothing}
  </div>`;
}

export { factoryLaneFromSearch } from "../lib/navigation.ts";
