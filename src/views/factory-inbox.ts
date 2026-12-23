/**
 * The Control Room's Decisions section: hosts `<hui-factory-review-center>`, the questionnaire-backed Decisions card,
 * over the open decisions already narrowed by the active project pill. Only open cards are drawn; settled decisions
 * stay in the ledger (and its decisions API) and are not drawn here or in the Lane Detail.
 */
import { html, type TemplateResult } from "lit";
import type { FactoryAnswerOptions } from "../api/factory.ts";
import type { FactoryDecision } from "../api/schema/factory.ts";
import type { ReviewCommitAnswer } from "../lib/factory/review-center.ts";
import "../components/factory-review-center.ts";

export type FactoryInboxHandlers = {
  /** Commits an answered card to the gateway once the Decisions card's 5-second undo window finishes. */
  onAnswer: (decisionId: string, answer: ReviewCommitAnswer, options?: FactoryAnswerOptions) => void;
  /** Opens the lane a decision belongs to, from the card's header link. */
  onOpenLane?: (laneId: string) => void;
};

export type FactoryInboxProps = {
  /** Open decisions, already narrowed by the project filter. */
  decisions: readonly FactoryDecision[];
  busyDecisionIds: ReadonlySet<string>;
  /** The decision a Factory link named: its card is selected when the Review Center draws. */
  focusedDecisionId?: string | null;
  onAnswer: FactoryInboxHandlers["onAnswer"];
  onOpenLane?: FactoryInboxHandlers["onOpenLane"];
};

/** The Decisions section: one open card at a time, answered through the shared questionnaire. */
export function renderFactoryInbox(props: FactoryInboxProps): TemplateResult {
  return html`<section class="factory-inbox" data-testid="factory-inbox">
    <hui-factory-review-center
      .title=${"Decisions"}
      .decisions=${props.decisions}
      .busyIds=${props.busyDecisionIds}
      .focusId=${props.focusedDecisionId ?? ""}
      .onCommitAnswer=${props.onAnswer}
      .onOpenLane=${props.onOpenLane}
    ></hui-factory-review-center>
  </section>`;
}
