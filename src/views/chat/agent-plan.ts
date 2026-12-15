/**
 * The affectUI Agent Plan-style card that draws a conversation's Task progress:
 * the "Plan · N steps" eyebrow, the plan title and summary over a numbered
 * marker rail (a ray spinner on the step in hand, a drawn check once done), and
 * the status tray with the done-of-total count and the Recompute action.
 * Presentation only: HUI's utility model owns the plan, so the card has no
 * rename, reorder, add, remove, run or retry controls.
 */
import { html, nothing, type TemplateResult } from "lit";
import type { ProgressStep } from "../../api/sessions.ts";
import { progressPhaseLabel, type ProgressPhase } from "../../lib/chat/run-status.ts";
import { markdownBlocks } from "../../lib/markdown/blocks.ts";
import { renderMarkdown } from "../../lib/markdown/markdown.ts";

export type AgentPlanProps = {
  /** The goal of the plan, shown as the heading and used as the list's label. */
  title: string;
  /** The utility model's summary of where the work stands; Markdown, possibly empty. */
  summary: string;
  steps: readonly ProgressStep[];
  phase: ProgressPhase;
  done: number;
  total: number;
  recompute: {
    pending: boolean;
    disabled: boolean;
    error: string | undefined;
    onRecompute: () => void;
  };
};

const STEP_STATUS_TEXT: Readonly<Record<ProgressStep["status"], string>> = {
  pending: "Pending",
  in_progress: "In progress",
  completed: "Done",
};

const listIcon = html`<svg viewBox="0 0 16 16" aria-hidden="true">
  <path d="M6.5 4.5h7M6.5 8h7M6.5 11.5h7"></path>
  <circle cx="3.25" cy="4.5" r=".6"></circle>
  <circle cx="3.25" cy="8" r=".6"></circle>
  <circle cx="3.25" cy="11.5" r=".6"></circle>
</svg>`;

// The 12px box gives the check an even 2px inset in the 16px disc, so Chromium does not snap the tick half a pixel off
// centre; the path is the old 11px box's tick scaled 11/12 around the viewBox centre and shifted onto it, so the drawn
// check keeps its original size with its box centre exactly at (8, 8).
const checkMark = html`<svg class="agent-plan__mark" viewBox="0 0 16 16" aria-hidden="true">
  <path d="M4.52 8.18 6.9 10.57l4.58-5.14" pathLength="1" class="agent-plan__draw"></path>
</svg>`;

const doneStatusIcon = html`<svg viewBox="0 0 16 16" aria-hidden="true">
  <circle cx="8" cy="8" r="6.5"></circle>
  <path d="M5.4 8.2 7.2 10l3.4-3.8" pathLength="1" class="agent-plan__draw"></path>
</svg>`;

const pausedStatusIcon = html`<svg viewBox="0 0 16 16" aria-hidden="true">
  <circle cx="8" cy="8" r="6.5"></circle>
  <path d="M6.5 5.5v5M9.5 5.5v5"></path>
</svg>`;

/** The eight-ray spinner the running plan draws in its active marker and status tray; the lines stagger in CSS. */
function raySpinner(status = false): TemplateResult {
  // The lines stay one static SVG template: a child template interpolated inside an <svg> parses its own markup as HTML,
  // where <line> draws nothing.
  return html`<svg class=${status ? "agent-plan__spinner agent-plan__status-spinner" : "agent-plan__spinner"} viewBox="0 0 16 16" aria-hidden="true">
    <line x1="8" y1="1.75" x2="8" y2="4.75" transform="rotate(0 8 8)"></line>
    <line x1="8" y1="1.75" x2="8" y2="4.75" transform="rotate(45 8 8)"></line>
    <line x1="8" y1="1.75" x2="8" y2="4.75" transform="rotate(90 8 8)"></line>
    <line x1="8" y1="1.75" x2="8" y2="4.75" transform="rotate(135 8 8)"></line>
    <line x1="8" y1="1.75" x2="8" y2="4.75" transform="rotate(180 8 8)"></line>
    <line x1="8" y1="1.75" x2="8" y2="4.75" transform="rotate(225 8 8)"></line>
    <line x1="8" y1="1.75" x2="8" y2="4.75" transform="rotate(270 8 8)"></line>
    <line x1="8" y1="1.75" x2="8" y2="4.75" transform="rotate(315 8 8)"></line>
  </svg>`;
}

/** The Agent Plan card for one conversation's stored Task progress. */
export function renderAgentPlan(props: AgentPlanProps): TemplateResult {
  const title = props.title.trim() || "Task progress";
  const steps = props.steps;
  const heading = steps.length ? `Plan · ${steps.length} ${steps.length === 1 ? "step" : "steps"}` : "Plan";
  return html`<div class="agent-plan" data-phase=${props.phase}>
    <div class="agent-plan__card">
      <header class="agent-plan__head">
        <div class="agent-plan__meta">
          <span class="agent-plan__state">
            <span class="agent-plan__state-icon" aria-hidden="true">${listIcon}</span>
            <span class="agent-plan__state-label">${heading}</span>
          </span>
        </div>
        <h3 class="agent-plan__title" dir="auto">${title}</h3>
        ${props.summary.trim() ? html`<div class="agent-plan__summary" ${markdownBlocks()}>${renderMarkdown(props.summary)}</div>` : nothing}
      </header>
      ${steps.length > 0 ? html`<div class="chat-run-status__steps-region" role="region" aria-label="Task progress steps" data-testid="task-progress-steps">
        <ol class="agent-plan__list" aria-label=${`Plan: ${title}`}>
          ${steps.map((step, index) => html`<li class="agent-plan__step" data-status=${step.status} data-testid="task-progress-step" aria-current=${step.status === "in_progress" ? "step" : nothing}>
            <span class="agent-plan__marker" aria-hidden="true">${step.status === "completed"
              ? checkMark
              : step.status === "in_progress" ? raySpinner() : html`<span class="agent-plan__num">${index + 1}</span>`}</span>
            <span class="agent-plan__main">
              <span class="agent-plan__name" dir="auto">${step.step}</span>
              <span class="agent-plan__sr">, ${STEP_STATUS_TEXT[step.status]}</span>
            </span>
            ${index < steps.length - 1 ? html`<span class="agent-plan__rail" aria-hidden="true"></span>` : nothing}
          </li>`)}
        </ol>
      </div>` : nothing}
      <div class="agent-plan__foot" data-phase=${props.phase}>
        ${steps.length > 0 ? html`<span class="agent-plan__status" role="status" aria-live="polite" aria-atomic="true">
          <span class="agent-plan__status-icon" aria-hidden="true">${props.phase === "running"
            ? raySpinner(true)
            : props.phase === "done" ? doneStatusIcon : pausedStatusIcon}</span>
          <span class="agent-plan__status-label">${progressPhaseLabel(props.phase)} · <span class="agent-plan__count">${props.done} of ${props.total}</span></span>
        </span>` : nothing}
        <button type="button" class="agent-plan__action"
          data-hui-tooltip="Ask HUI to recompute the plan from what is actually done and running"
          ?disabled=${props.recompute.disabled} @click=${props.recompute.onRecompute}>${props.recompute.pending ? "Recomputing…" : "Recompute"}</button>
      </div>
      ${props.recompute.error ? html`<p class="chat-run-status__note agent-plan__error" role="alert">Could not recompute the plan: ${props.recompute.error}</p>` : nothing}
    </div>
  </div>`;
}
