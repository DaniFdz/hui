/**
 * `<hui-factory-task-lanes>`: Lit-native port of AffectUI's Agent Lanes for the Factory Control Room main page. Each
 * row represents one lane in hand over a fixed rolling 30-minute timeline ending at "now", showing active, waiting and
 * idle lanes (a lane that finished belongs to the Control Room's Finished list instead), total spend ($ USD across
 * leader + workers/subagents), spaced role blocks (Worker → Reviewer → Worker) with dashed hand-offs, hover tooltips,
 * inline Approve/Reject popovers on waiting blocks, a bounded vertical scroll container when many lanes exist, and the
 * "+ New Agent Lane" action in its header. A lane the gateway reports as not working while its ledger still reads
 * `running` is drawn at rest: `data-at-rest` stops its motion. A lane a running watcher holds keeps the running
 * avatar and badge tone and says what it waits on, counting as running; one with nothing behind it is `data-quiet`
 * too, reads muted, says nothing is running with the time since it last showed activity, and is counted apart — the
 * row clock keeps the relative time live.
 */
import { html, nothing, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import type { FactoryDecision, FactoryDecisionAnswerEntry, FactoryLaneSummary } from "../api/schema/factory.ts";
import { HuiElement } from "../lit/hui-element.ts";
import { buildTaskLanes, formatUsd, type TaskLaneBlock, type TaskLaneRow } from "../lib/factory/task-lanes.ts";
import { buildDecisionOptionAnswer, primaryApproveOption, primaryRejectOption } from "../lib/factory/review-center.ts";
import { formatLoopDuration } from "../lib/factory/agent-loop.ts";
import { prefersReducedMotion } from "../lib/motion.ts";

const sparklesIcon = html`<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/></svg>`;
const warnIcon = html`<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`;
const plusIcon = html`<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>`;

function roleAccentKey(role: string): string {
  const token = role.trim().toLowerCase();
  if (token.includes("plan")) return "plan";
  if (token.includes("review")) return "review";
  if (token.includes("verif") || token.includes("qa")) return "verify";
  if (token.includes("pr") || token.includes("shepherd")) return "ship";
  return "worker";
}

function taskInitials(title: string): string {
  const words = title.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return "TK";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return `${words[0]![0] ?? ""}${words[1]![0] ?? ""}`.toUpperCase();
}

function costTooltip(row: TaskLaneRow): string {
  const total = formatUsd(row.costUsd);
  if (!total) return "";
  const parts = [`Total spent: ${total}`];
  if (row.leaderCostUsd !== undefined && row.leaderCostUsd > 0) parts.push(`Leader: ${formatUsd(row.leaderCostUsd)}`);
  if (row.subagentCostUsd !== undefined && row.subagentCostUsd > 0) parts.push(`Workers & subagents: ${formatUsd(row.subagentCostUsd)}`);
  return parts.join(" · ");
}

export class FactoryTaskLanesElement extends HuiElement {
  @property({ attribute: false }) lanes: readonly FactoryLaneSummary[] = [];
  @property({ attribute: false }) decisions: readonly FactoryDecision[] = [];
  @property({ attribute: false }) busyDecisionIds: ReadonlySet<string> = new Set();
  @property({ attribute: false }) now: number | undefined = undefined;
  @property({ attribute: false }) onOpenLane?: (laneId: string) => void;
  @property({ attribute: false }) onOpenNewLane?: () => void;
  @property({ attribute: false }) onAnswerDecision?: (decisionId: string, answer: { optionId?: string; text?: string; answers?: FactoryDecisionAnswerEntry[] }) => void;

  @state() private clock = Date.now();
  @state() private openBlockId = "";
  @state() private hoveredBlockId = "";

  #timer: ReturnType<typeof setInterval> | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    if (this.now === undefined) {
      const interval = prefersReducedMotion() ? 5_000 : 1_000;
      this.#timer = setInterval(() => {
        this.clock = Date.now();
      }, interval);
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.#timer !== undefined) {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
  }

  #onKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && this.openBlockId) {
      event.preventDefault();
      this.openBlockId = "";
    }
  };

  #renderBlockPopover(block: TaskLaneBlock, row: TaskLaneRow): TemplateResult {
    const decision = block.decision;
    const busy = decision ? this.busyDecisionIds.has(decision.id) : false;
    const duration = formatLoopDuration(block.durationMs);

    if (block.status === "waiting" && decision) {
      const approve = primaryApproveOption(decision);
      const reject = primaryRejectOption(decision);
      return html`<div class="factory-tl__popover factory-tl__popover--decision" role="dialog"
        aria-label=${`Decision for ${row.title}`} data-testid="factory-tl-decision-popover"
        @click=${(e: Event) => e.stopPropagation()}>
        <div class="factory-tl__popover-head">
          <span class="factory-tl__popover-role">${block.role} · ${block.stageLabel}</span>
          ${duration ? html`<span class="factory-tl__popover-time">${duration}</span>` : nothing}
        </div>
        <p class="factory-tl__popover-title">${decision.impact.headline}</p>
        ${decision.impact.detail ? html`<p class="factory-tl__popover-summary">${decision.impact.detail}</p>` : nothing}
        <div class="factory-tl__popover-actions">
          <button type="button" class="btn btn--sm primary" data-testid="factory-tl-approve" ?disabled=${busy || !approve}
            @click=${() => {
              const answer = approve ? buildDecisionOptionAnswer(decision, approve.id) : undefined;
              if (answer) this.onAnswerDecision?.(decision.id, answer);
              this.openBlockId = "";
            }}>Approve</button>
          <button type="button" class="btn btn--sm" data-testid="factory-tl-reject" ?disabled=${busy || !reject}
            @click=${() => {
              const answer = reject ? buildDecisionOptionAnswer(decision, reject.id) : undefined;
              if (answer) this.onAnswerDecision?.(decision.id, answer);
              this.openBlockId = "";
            }}>Reject</button>
          <button type="button" class="btn btn--sm btn--ghost" @click=${() => {
            this.openBlockId = "";
            this.onOpenLane?.(row.laneId);
          }}>Open task</button>
        </div>
      </div>`;
    }

    return html`<div class="factory-tl__popover" role="tooltip" @click=${(e: Event) => e.stopPropagation()}>
      <div class="factory-tl__popover-head">
        <span class="factory-tl__popover-role">${block.role}${block.model ? ` · ${block.model}` : ""}</span>
        ${duration ? html`<span class="factory-tl__popover-time">${duration}</span>` : nothing}
      </div>
      <p class="factory-tl__popover-summary">${block.summary}</p>
      <button type="button" class="factory-tl__popover-open" @click=${() => {
        this.openBlockId = "";
        this.onOpenLane?.(row.laneId);
      }}>Open task →</button>
    </div>`;
  }

  #renderBlock(block: TaskLaneBlock, row: TaskLaneRow): TemplateResult {
    const popoverOpen = this.openBlockId === block.id || (this.openBlockId === "" && this.hoveredBlockId === block.id);
    const label = `${row.title} — ${block.role} (${block.status})${block.durationMs ? `, ${formatLoopDuration(block.durationMs)}` : ""}`;
    const hasConnector = block.handoffFromEndPct !== undefined && block.leftPct > block.handoffFromEndPct + 0.5;
    return html`
      ${hasConnector
        ? html`<span class="factory-tl__connector" aria-hidden="true"
            style=${`left:${block.handoffFromEndPct}%;width:${Math.max(0.5, block.leftPct - (block.handoffFromEndPct ?? 0))}%`}></span>`
        : nothing}
      <div class="factory-tl__block-anchor" style=${`left:${block.leftPct}%;width:${block.widthPct}%`}
        @mouseenter=${() => { this.hoveredBlockId = block.id; }}
        @mouseleave=${() => { if (this.hoveredBlockId === block.id) this.hoveredBlockId = ""; }}>
        <button type="button"
          class="factory-tl__block factory-tl__block--${block.status}"
          data-role-tone=${roleAccentKey(block.role)}
          data-testid="factory-tl-block"
          data-block-id=${block.id}
          data-role=${block.role}
          aria-label=${label}
          aria-expanded=${String(this.openBlockId === block.id)}
          @click=${(event: MouseEvent) => {
            event.stopPropagation();
            if (block.status === "waiting" && block.decision) {
              this.openBlockId = this.openBlockId === block.id ? "" : block.id;
              return;
            }
            this.onOpenLane?.(row.laneId);
          }}>
          <span class="factory-tl__role-dot" aria-hidden="true"></span>
          <span class="factory-tl__block-label">${block.role}</span>
          ${block.status === "waiting" ? html`<span class="factory-tl__block-needs">${warnIcon} Needs you</span>` : nothing}
        </button>
        ${popoverOpen ? this.#renderBlockPopover(block, row) : nothing}
      </div>
    `;
  }

  #renderRow(row: TaskLaneRow): TemplateResult {
    const spent = formatUsd(row.costUsd);
    return html`<div class="factory-tl__row ${row.quiet ? "factory-tl__row--quiet" : ""} ${row.waitingOn !== undefined ? "factory-tl__row--waiting" : ""}" data-testid="factory-lane-row"
      data-lane-id=${row.laneId} data-status=${row.status} data-badge=${row.badge} ?data-quiet=${row.quiet}
      ?data-at-rest=${row.atRest} ?data-waiting=${row.waitingOn !== undefined}
      @click=${() => this.onOpenLane?.(row.laneId)}>
      <button type="button" class="factory-tl__identity" @click=${(e: MouseEvent) => {
        e.stopPropagation();
        this.onOpenLane?.(row.laneId);
      }}>
        <span class="factory-tl__avatar factory-tl__avatar--${row.quiet ? "quiet" : row.badge}" aria-hidden="true">${taskInitials(row.title)}</span>
        <span class="factory-tl__identity-text">
          <span class="factory-tl__identity-top">
            <span class="factory-tl__task-name">${row.title}</span>
            ${row.badge === "idle" || row.badge === "queued" || row.badge === "needs_you" || row.badge === "failed"
              ? html`<span class="factory-tl__badge factory-tl__badge--${row.badge}">${row.badgeLabel}</span>`
              : nothing}
          </span>
          <span class="factory-tl__task-sub">
            <span>${row.groupLabel} · ${row.currentStageLabel ?? row.pipelineName}</span>
            ${spent ? html`<span class="factory-tl__cost" data-testid="factory-lane-cost" data-hui-tooltip=${costTooltip(row)}>${spent}</span>` : nothing}
          </span>
          ${row.quietLabel
            ? html`<span class="factory-tl__quiet" data-testid="factory-lane-quiet">${row.quietLabel}</span>`
            : nothing}
          ${row.waitingLabel
            ? html`<span class="factory-tl__waiting" data-testid="factory-lane-waiting">${row.waitingLabel}</span>`
            : nothing}
        </span>
      </button>
      <div class="factory-tl__track" role="list" aria-label=${`${row.title} timeline`}>
        ${row.blocks.length > 0
          ? row.blocks.map((block) => this.#renderBlock(block, row))
          : html`<span class="factory-tl__idle-line" aria-hidden="true"></span>`}
      </div>
    </div>`;
  }

  override render(): TemplateResult {
    const now = this.now ?? this.clock;
    const model = buildTaskLanes(this.lanes, this.decisions, now);

    return html`<section class="factory-tl" data-testid="factory-lanes" @keydown=${this.#onKeydown}>
      <header class="factory-tl__head">
        <div class="factory-tl__head-left">
          <span class="factory-tl__head-icon">${sparklesIcon}</span>
          <h2 class="factory-tl__head-title">Agent Lanes</h2>
          <span class="factory-tl__counts" aria-live="polite">
            ${model.runningCount > 0 ? html`<span class="factory-tl__count factory-tl__count--running"><i></i>${model.runningCount} running</span>` : nothing}
            ${model.quietCount > 0 ? html`<span class="factory-tl__count factory-tl__count--quiet" data-testid="factory-lanes-quiet"><i></i>${model.quietCount} not running</span>` : nothing}
            ${model.waitingCount > 0 ? html`<span class="factory-tl__count factory-tl__count--waiting"><i></i>${model.waitingCount} needs you</span>` : nothing}
            ${model.queuedCount > 0 ? html`<span class="factory-tl__count factory-tl__count--queued" data-testid="factory-tl-queued-count"><i></i>${model.queuedCount} queued</span>` : nothing}
            ${model.idleCount > 0 ? html`<span class="factory-tl__count factory-tl__count--idle"><i></i>${model.idleCount} idle</span>` : nothing}
            ${model.rows.length === 0 ? html`<span class="factory-tl__count factory-tl__count--idle">0 lanes</span>` : nothing}
          </span>
        </div>
        <div class="factory-tl__head-right">
          <span class="factory-tl__span-pill" data-testid="factory-tl-span">Last 30m</span>
          ${this.onOpenNewLane ? html`<button type="button" class="btn btn--sm primary factory-tl__new-btn" data-testid="factory-new-lane"
            @click=${() => this.onOpenNewLane?.()}>${plusIcon}<span>New Agent Lane</span></button>` : nothing}
        </div>
      </header>

      ${model.rows.length === 0
        ? html`<div class="factory-tl__empty" data-testid="factory-lanes-empty">
            <p>No lanes in hand. Start a new Agent Lane to see tasks and role hand-offs live here.</p>
          </div>`
        : html`<div class="factory-tl__body">
            <div class="factory-tl__axis" aria-hidden="true">
              <div class="factory-tl__axis-spacer"></div>
              <div class="factory-tl__axis-ticks">
                ${model.ticks.map((tick) => html`<span class="factory-tl__tick ${tick.isNow ? "factory-tl__tick--now" : ""}" style=${`left:${tick.leftPct}%`}>${tick.label}</span>`)}
              </div>
            </div>
            <div class="factory-tl__rows" data-testid="factory-tl-rows">
              ${model.rows.map((row) => this.#renderRow(row))}
            </div>
          </div>`}
    </section>`;
  }
}

if (!customElements.get("hui-factory-task-lanes")) {
  customElements.define("hui-factory-task-lanes", FactoryTaskLanesElement);
}

declare global {
  interface HTMLElementTagNameMap {
    "hui-factory-task-lanes": FactoryTaskLanesElement;
  }
}
