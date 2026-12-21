/**
 * The Control Room's Decisions section: wraps `<hui-factory-review-center>` (AffectUI Review Center port) with the
 * open and settled decision lists already filtered by the active project pill.
 */
import { html, type TemplateResult } from "lit";
import type { FactoryDecision } from "../api/schema/factory.ts";
import "../components/factory-review-center.ts";

export type FactoryInboxHandlers = {
  /** Commits an answered card to the gateway once the Review Center's undo window finishes. */
  onAnswer: (decisionId: string, answer: { optionId?: string; text?: string }) => void;
};

export type FactoryInboxProps = {
  /** Open decisions, already narrowed by the project filter. */
  decisions: readonly FactoryDecision[];
  /** Settled decisions, used to seed the Review Center's reviewed progress counter. */
  settled: readonly FactoryDecision[];
  busyDecisionIds: ReadonlySet<string>;
  /** The decision a Factory link named: its card is selected when the Review Center draws. */
  focusedDecisionId?: string | null;
  onAnswer: FactoryInboxHandlers["onAnswer"];
};

/** The Decisions section rendered as AffectUI's Review Center. */
export function renderFactoryInbox(props: FactoryInboxProps): TemplateResult {
  return html`<section class="factory-inbox" data-testid="factory-inbox">
    <hui-factory-review-center
      .title=${"Decisions"}
      .decisions=${props.decisions}
      .reviewed=${props.settled.length}
      .busyIds=${props.busyDecisionIds}
      .focusId=${props.focusedDecisionId ?? ""}
      .onCommitAnswer=${props.onAnswer}
    ></hui-factory-review-center>
  </section>`;
}
