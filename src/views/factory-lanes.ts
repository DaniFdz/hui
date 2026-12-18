/**
 * The Control Room's Agent Lanes section (`<hui-factory-task-lanes>`, one row per task on a live 30m rolling timeline
 * with role hand-offs and inline waiting popovers) and Follow-ups section (always-expanded, non-collapsible shared
 * followup card with `← 1 / N →` arrow navigation and "Start Factory task").
 */
import { html, type TemplateResult } from "lit";
import type { FactoryDecision, FactoryFollowup, FactoryLaneSummary } from "../api/schema/factory.ts";
import { decisionHeader } from "../lib/factory/control-room.ts";
import { renderExpandedFollowupNavigator, type ExpandedFollowupItem } from "./chat/task-suggestion-card.ts";
import "../components/factory-task-lanes.ts";

export type FactoryLanesProps = {
  lanes: readonly FactoryLaneSummary[];
  decisions: readonly FactoryDecision[];
  busyDecisionIds: ReadonlySet<string>;
  onOpenLane: (id: string) => void;
  onOpenNewLane: () => void;
  onAnswerDecision: (decisionId: string, answer: { optionId?: string; text?: string }) => void;
};

/** The Agent Lanes section on the Factory main page. */
export function renderFactoryLanes(props: FactoryLanesProps): TemplateResult {
  return html`<hui-factory-task-lanes
    .lanes=${props.lanes}
    .decisions=${props.decisions}
    .busyDecisionIds=${props.busyDecisionIds}
    .onOpenLane=${props.onOpenLane}
    .onOpenNewLane=${props.onOpenNewLane}
    .onAnswerDecision=${props.onAnswerDecision}
  ></hui-factory-task-lanes>`;
}

export type FactoryFollowupHandlers = {
  onIndex: (index: number) => void;
  onStartFactoryTask: (item: ExpandedFollowupItem) => void;
  onCreateJira?: (item: ExpandedFollowupItem) => void;
  onCopy: (item: ExpandedFollowupItem) => void;
  onDismiss: (id: string) => void;
  onOpenLane: (id: string) => void;
};

export type FactoryFollowupsProps = {
  followups: readonly FactoryFollowup[];
  lanes: readonly FactoryLaneSummary[];
  index: number;
  copiedId: string;
  jiraConfigured: boolean;
  busyFollowupIds: ReadonlySet<string>;
  handlers: FactoryFollowupHandlers;
};

/** The Follow-ups section: always expanded, non-collapsible, navigated with left/right arrows. */
export function renderFactoryFollowups(props: FactoryFollowupsProps): TemplateResult {
  const laneById = new Map(props.lanes.map((lane) => [lane.id, lane] as const));
  const openItems: ExpandedFollowupItem[] = props.followups
    .filter((followup) => followup.status === "open")
    .map((followup) => {
      const lane = laneById.get(followup.laneId);
      return {
        id: followup.id,
        title: followup.title,
        problem: followup.problem,
        ...(followup.fix ? { fix: followup.fix } : {}),
        ...(lane?.cwd ? { cwd: lane.cwd } : {}),
        group: followup.group,
        laneId: followup.laneId,
        ...(lane?.title ? { laneTitle: lane.title } : {}),
        severity: followup.severity,
        files: followup.files,
        status: followup.status,
      };
    });
  const pendingId = [...props.busyFollowupIds][0] ?? "";
  return html`<section class="factory-followups" data-testid="factory-followups">
    <header class="factory-section__head">
      <h2 class="factory-section__title">Follow-ups</h2>
      <span class="factory-section__count" data-testid="factory-followups-count">${openItems.length} open</span>
    </header>
    ${renderExpandedFollowupNavigator({
      items: openItems,
      index: props.index,
      pendingId,
      copiedId: props.copiedId,
      jiraConfigured: props.jiraConfigured,
      onIndex: props.handlers.onIndex,
      onStartFactoryTask: props.handlers.onStartFactoryTask,
      ...(props.handlers.onCreateJira ? { onCreateJira: props.handlers.onCreateJira } : {}),
      onCopy: props.handlers.onCopy,
      onDismiss: (item) => props.handlers.onDismiss(item.id),
      onOpenLane: props.handlers.onOpenLane,
    })}
  </section>`;
}

/** A card's own short header, used where a page names the card a decision belongs to. */
export function decisionCardLabel(decision: { header: Parameters<typeof decisionHeader>[0]["header"] }): string {
  return decisionHeader(decision);
}
