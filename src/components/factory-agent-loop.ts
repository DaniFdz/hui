/**
 * `<hui-factory-agent-loop>`: Lit-native port of AffectUI's Agent State Machine for the Factory Task View.
 * Renders a non-wrapping state machine across pipeline steps — scrolling horizontally on landscape/desktop (counted
 * labelled loop-back arcs underneath) and stacking vertically on portrait/phone (arcs along the right side with a
 * readable loop list). Every forward hand-off and loop-back is a labelled transition with its count and last detail,
 * and the current transition carries a moving light. The strip's card and gap widths are the ones the stylesheet
 * draws, so the stage a lane waits at is scrolled into view inside the horizontal scroller alone when the whole strip
 * does not fit, and a lane the gateway reports as not working (`model.quiet`) draws no motion at all — a running
 * watcher holding the lane makes its pill and stage say what it waits on, with the running tone, instead of calling
 * it dead. Selecting a node
 * opens a full inspector: stage config and loop budget, its open/settled decision, the Leader's verdicts, every
 * attempt's `state.yaml` manifest (checks, findings, escalations, follow-ups, memory notes, reported artifacts), its
 * hand-offs and step-linked artifacts. Directly below sits the step-linked Artifacts grid opening HUI's shared rich
 * artifact viewer (`components/artifact-content.ts`).
 */
import { html, nothing, svg, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import type {
  FactoryArtifact,
  FactoryDecision,
  FactoryLane,
  FactoryNodeManifest,
  FactoryStageRun,
  FactoryVerdict,
} from "../api/schema/factory.ts";
import { HuiElement } from "../lit/hui-element.ts";
import {
  AGENT_LOOP_STEP_GAP_PX,
  AGENT_LOOP_STEP_WIDTH_PX,
  agentLoopRevealScrollLeft,
  agentLoopStepLeft,
  agentLoopStripWidth,
  buildAgentLoop,
  buildContextCells,
  formatLoopDuration,
  formatProcessedTokens,
  formatShortTokens,
  tokenBreakdownRows,
  type AgentLoopArtifactTile,
  type AgentLoopBack,
  type AgentLoopEdge,
  type AgentLoopModel,
  type AgentLoopStep,
} from "../lib/factory/agent-loop.ts";
import { formatUsd } from "../lib/factory/task-lanes.ts";
import { factoryArtifactBody, safeLinkHref } from "../lib/factory/artifacts.ts";
import { renderArtifactBody } from "./artifact-content.ts";

/** Card size and the room each labelled transition gets between two cards; the arc geometry below matches the CSS. */
const STEP_WIDTH_PX = AGENT_LOOP_STEP_WIDTH_PX;
const STEP_GAP_PX = AGENT_LOOP_STEP_GAP_PX;
const STEP_HEIGHT_PX = 88;
const VERTICAL_GAP_PX = 46;
/** The horizontal scroller's own horizontal padding, and the room kept between a revealed card and its edge. */
const VIEWPORT_PADDING_PX = 18;

/** A short local timestamp for a verdict, transition or attempt (`Dec 17, 10:30`). */
function formatStamp(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function attemptStatusLabel(status: FactoryStageRun["status"]): string {
  switch (status) {
    case "pending": return "pending";
    case "running": return "running";
    case "waiting_decision": return "waiting for decision";
    case "passed": return "passed";
    case "failed": return "failed";
  }
}

function verdictDecisionLabel(decision: FactoryVerdict["decision"]): string {
  switch (decision) {
    case "advance": return "advance";
    case "loop_back": return "loop back";
    case "escalate": return "escalate";
  }
}

/** A heading count that matches the capped list it labels: `12`, or `latest 10 of 12` when the list is trimmed. */
function listCountLabel(total: number, shown: number): string {
  return total <= shown ? String(total) : `latest ${shown} of ${total}`;
}

const checkCircleIcon = html`<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="10" opacity="0.16"/><path d="M9 12.5 11 14.5 15.5 9.5" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const failCircleIcon = html`<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="10" opacity="0.16"/><path d="m15 9-6 6m0-6 6 6" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/></svg>`;
const waitCircleIcon = html`<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="10" opacity="0.18"/><path d="M12 8v4.5M12 16h.01" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/></svg>`;
const queuedDotIcon = html`<svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true"><circle cx="6" cy="6" r="4" stroke="currentColor" stroke-width="1.5" opacity="0.45"/></svg>`;
const runningDotIcon = html`<span class="factory-al__pulse" aria-hidden="true"></span>`;

function pixelMark(colorKey: AgentLoopStep["colorKey"]): TemplateResult {
  return html`<span class="factory-al__pixel factory-al__pixel--${colorKey}" aria-hidden="true"><i></i><i></i><i></i><i></i></span>`;
}

function modelBrandTone(model: string): string {
  const token = model.toLowerCase();
  if (token.includes("claude") || token.includes("opus") || token.includes("sonnet") || token.includes("haiku")) return "anthropic";
  if (token.includes("gpt") || token.includes("codex") || token.includes("o1") || token.includes("o3")) return "openai";
  if (token.includes("gemini")) return "google";
  return "generic";
}

function stepStatusIcon(status: AgentLoopStep["status"]): TemplateResult {
  switch (status) {
    case "done": return html`<span class="factory-al__status-icon factory-al__status-icon--done">${checkCircleIcon}</span>`;
    case "failed": return html`<span class="factory-al__status-icon factory-al__status-icon--failed">${failCircleIcon}</span>`;
    case "waiting": return html`<span class="factory-al__status-icon factory-al__status-icon--waiting">${waitCircleIcon}</span>`;
    case "running": return runningDotIcon;
    case "queued": return html`<span class="factory-al__status-icon factory-al__status-icon--queued">${queuedDotIcon}</span>`;
  }
}

export class FactoryAgentLoopElement extends HuiElement {
  @property({ attribute: false }) lane: FactoryLane | undefined;
  @property({ attribute: false }) decisions: readonly FactoryDecision[] = [];
  @property({ attribute: false }) artifacts: readonly FactoryArtifact[] = [];
  @property({ attribute: false }) now: number | undefined = undefined;

  @state() private selectedStepId = "";
  @state() private selectedEdgeId = "";
  @state() private selectedArtifactId = "";
  @state() private hoveredContextStepId = "";
  @state() private contextAnchor: { left: number; top: number; above: boolean } | undefined = undefined;
  @state() private hoveredCostHeader = false;
  @state() private clock = Date.now();
  @state() private vertical = false;

  #mediaQuery: MediaQueryList | undefined;
  #tickTimer: ReturnType<typeof setInterval> | undefined;
  #contextHideTimer: ReturnType<typeof setTimeout> | undefined;
  #focusReturn: string | undefined;
  /** Watches the strip for a width or orientation change, so the stage a lane is at is brought back into view. */
  #resize: ResizeObserver | undefined;
  /** What the strip was last scrolled for: the lane, the stage, and the scroller's own width. */
  #revealed = "";

  #onMediaChange = (): void => {
    this.vertical = this.#mediaQuery?.matches ?? false;
  };

  override connectedCallback(): void {
    super.connectedCallback();
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      this.#mediaQuery = window.matchMedia("(max-width: 640px), (orientation: portrait) and (max-width: 760px)");
      this.vertical = this.#mediaQuery.matches;
      this.#mediaQuery.addEventListener("change", this.#onMediaChange);
    }
    if (typeof ResizeObserver === "function") {
      this.#resize = new ResizeObserver(() => this.#revealActiveStep());
      this.#resize.observe(this);
    }
    if (this.now === undefined) {
      this.#tickTimer = setInterval(() => {
        this.clock = Date.now();
      }, 5_000);
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#mediaQuery?.removeEventListener("change", this.#onMediaChange);
    this.#mediaQuery = undefined;
    this.#resize?.disconnect();
    this.#resize = undefined;
    if (this.#tickTimer !== undefined) {
      clearInterval(this.#tickTimer);
      this.#tickTimer = undefined;
    }
    if (this.#contextHideTimer !== undefined) {
      clearTimeout(this.#contextHideTimer);
      this.#contextHideTimer = undefined;
    }
  }

  override updated(): void {
    this.#revealActiveStep();
  }

  /**
   * Scrolls the horizontal strip so the stage the lane is at is fully visible, and nothing else: the page around it
   * never moves. The offset is only written when the lane, the stage or the scroller's width changed since the last
   * reveal, so a strip the operator scrolled by hand stays where they left it through the clock's redraws.
   */
  #revealActiveStep(): void {
    if (this.vertical) {
      this.#revealed = "";
      return;
    }
    const lane = this.lane;
    if (!lane?.currentStageId) return;
    const index = lane.pipeline.stages.findIndex((stage) => stage.id === lane.currentStageId);
    if (index < 0) return;
    const viewport = this.querySelector<HTMLElement>('[data-testid="factory-al-viewport"]');
    const width = viewport?.clientWidth ?? 0;
    if (!viewport || width <= 0) return;
    const key = `${lane.id}:${index}:${width}`;
    if (this.#revealed === key) return;
    this.#revealed = key;
    const next = agentLoopRevealScrollLeft({
      index,
      stepCount: lane.pipeline.stages.length,
      scrollLeft: viewport.scrollLeft,
      viewportWidth: width,
      viewportPadding: VIEWPORT_PADDING_PX,
      margin: VIEWPORT_PADDING_PX,
    });
    if (next !== viewport.scrollLeft) viewport.scrollLeft = next;
  }

  #openContextPopover(stepId: string, anchorEl: HTMLElement): void {
    if (this.#contextHideTimer !== undefined) {
      clearTimeout(this.#contextHideTimer);
      this.#contextHideTimer = undefined;
    }
    const rect = anchorEl.getBoundingClientRect();
    const popWidth = 340;
    const popHeight = 250;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    const left = Math.max(12, Math.min(vw - popWidth - 12, rect.left + rect.width / 2 - popWidth / 2));
    const spaceBelow = vh - rect.bottom;
    const above = spaceBelow < popHeight && rect.top > popHeight;
    const top = above ? Math.max(12, rect.top - 8) : Math.min(vh - 12, rect.bottom + 8);
    this.hoveredContextStepId = stepId;
    this.contextAnchor = { left, top, above };
  }

  #scheduleHideContextPopover(stepId: string): void {
    if (this.#contextHideTimer !== undefined) clearTimeout(this.#contextHideTimer);
    this.#contextHideTimer = setTimeout(() => {
      if (this.hoveredContextStepId === stepId) {
        this.hoveredContextStepId = "";
        this.contextAnchor = undefined;
      }
      this.#contextHideTimer = undefined;
    }, 120);
  }

  #keepContextPopoverOpen(): void {
    if (this.#contextHideTimer !== undefined) {
      clearTimeout(this.#contextHideTimer);
      this.#contextHideTimer = undefined;
    }
  }

  #rememberFocus(selector: string): void {
    this.#focusReturn = selector;
  }

  #restoreFocus(): void {
    const selector = this.#focusReturn;
    this.#focusReturn = undefined;
    if (selector) this.#focusAfterUpdate(selector);
  }

  #focusAfterUpdate(selector: string): void {
    void this.updateComplete.then(() => {
      this.querySelector<HTMLElement>(selector)?.focus();
    });
  }

  #clearDetails(): void {
    this.selectedStepId = "";
    this.selectedEdgeId = "";
    this.selectedArtifactId = "";
    this.hoveredContextStepId = "";
    this.contextAnchor = undefined;
    this.#restoreFocus();
  }

  #toggleStep(id: string): void {
    if (this.selectedStepId === id) {
      this.selectedStepId = "";
      this.#restoreFocus();
      return;
    }
    this.#rememberFocus(`[data-loop-step-id="${CSS.escape(id)}"]`);
    this.selectedEdgeId = "";
    this.selectedStepId = id;
  }

  #toggleEdge(id: string): void {
    if (this.selectedEdgeId === id) {
      this.selectedEdgeId = "";
      this.#restoreFocus();
      return;
    }
    this.#rememberFocus(`[data-edge-id="${CSS.escape(id)}"]`);
    this.selectedStepId = "";
    this.selectedEdgeId = id;
  }

  #toggleArtifact(id: string): void {
    if (this.selectedArtifactId === id) {
      this.selectedArtifactId = "";
      this.#focusAfterUpdate(`[data-artifact-id="${CSS.escape(id)}"]`);
      return;
    }
    this.selectedArtifactId = id;
  }

  /** Opens a step's artifact in the viewer below the state machine, scrolling the viewer into view once it rendered. */
  #openArtifact(id: string): void {
    this.selectedArtifactId = id;
    void this.updateComplete.then(() => {
      this.querySelector<HTMLElement>('[data-testid="factory-al-artifact-viewer"]')?.scrollIntoView({ block: "nearest" });
    });
  }

  #onStepKeydown(event: KeyboardEvent, steps: readonly AgentLoopStep[], index: number): void {
    const prevKey = this.vertical ? "ArrowUp" : "ArrowLeft";
    const nextKey = this.vertical ? "ArrowDown" : "ArrowRight";
    let targetIndex: number | undefined;
    if (event.key === prevKey) targetIndex = Math.max(0, index - 1);
    else if (event.key === nextKey) targetIndex = Math.min(steps.length - 1, index + 1);
    else if (event.key === "Home") targetIndex = 0;
    else if (event.key === "End") targetIndex = steps.length - 1;
    else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.#clearDetails();
      return;
    }
    if (targetIndex === undefined || targetIndex === index) return;
    event.preventDefault();
    const target = steps[targetIndex];
    if (target) {
      this.querySelector<HTMLButtonElement>(`[data-loop-step-id="${CSS.escape(target.id)}"]`)?.focus();
    }
  }

  /** Floating AffectUI Context Window cell-field + cost breakdown popover anchored to the hovered `% ctx` pill. It
   * draws only what that attempt reported: the used tokens, its model's window and the rows the runtime estimated,
   * never a default window or a split of our own. Its footer labels the attempt's spend as processed tokens and, when
   * the attempt carries their split, draws the fresh input, cache read, cache write and output rows. */
  #renderContextPopover(step: AgentLoopStep): TemplateResult {
    const used = step.contextUsed ?? 0;
    const limit = step.contextWindow ?? 0;
    const pct = step.contextPercent ?? 0;
    const warnTone = pct >= 95 ? "danger" : pct >= 80 ? "warn" : "ok";
    const cells = buildContextCells(step.contextParts, limit, 120);
    const nodeCost = formatUsd(step.costUsd);
    const tokensLabel = formatShortTokens(step.tokens);
    const timeLabel = formatLoopDuration(step.timeMs);
    const breakdown = step.tokenBreakdown;
    const processedLabel = formatProcessedTokens(breakdown) || (tokensLabel ? `${tokensLabel} processed` : "");
    const anchor = this.contextAnchor;
    const posStyle = anchor
      ? `left:${Math.round(anchor.left)}px;top:${Math.round(anchor.top)}px;${anchor.above ? "transform:translateY(-100%);" : ""}`
      : "";

    return html`<div class="factory-cw factory-cw--floating" role="tooltip" data-testid="factory-al-context-popover"
      style=${posStyle}
      @mouseenter=${() => this.#keepContextPopoverOpen()}
      @mouseleave=${() => this.#scheduleHideContextPopover(step.id)}>
      <header class="factory-cw__head">
        <div class="factory-cw__title-row">
          <span class="factory-cw__title">Context window</span>
          ${step.model ? html`<span class="factory-cw__model" data-brand=${modelBrandTone(step.model)}><i></i>${step.model}</span>` : nothing}
        </div>
        <span class="factory-cw__pct factory-cw__pct--${warnTone}">${pct}% · ${formatShortTokens(used) || "0"} / ${formatShortTokens(limit)}</span>
      </header>
      ${step.contextParts.length > 0 ? html`<div class="factory-cw__field" aria-hidden="true">
        ${cells.map((tone) => html`<span class="factory-cw__cell factory-cw__cell--${tone}"></span>`)}
      </div>` : nothing}
      ${step.contextParts.length > 0 ? html`<ul class="factory-cw__parts">
        ${step.contextParts.map((part) => html`<li class="factory-cw__part">
          <span class="factory-cw__dot factory-cw__dot--${part.tone}"></span>
          <span class="factory-cw__part-label">${part.label}</span>
          <span class="factory-cw__part-val">${formatShortTokens(part.tokens)}</span>
        </li>`)}
      </ul>` : nothing}
      ${breakdown ? html`<div class="factory-cw__tokens" data-testid="factory-al-token-breakdown">
        <div class="factory-cw__tokens-head">
          <span>Processed tokens</span>
          <strong>${formatProcessedTokens(breakdown)}</strong>
        </div>
        <dl class="factory-cw__tokens-dl">
          ${tokenBreakdownRows(breakdown).map((row) => html`<div><dt>${row.label}</dt><dd>${row.value}</dd></div>`)}
        </dl>
      </div>` : nothing}
      <footer class="factory-cw__foot">
        <span><strong>${step.label}</strong>${timeLabel ? ` · ${timeLabel}` : ""}</span>
        <span class="factory-cw__cost-pill">
          ${nodeCost ? html`<strong>${nodeCost}</strong>` : nothing}
          ${processedLabel ? html`<span>${processedLabel}</span>` : nothing}
        </span>
      </footer>
    </div>`;
  }

  #renderStepCard(step: AgentLoopStep, steps: readonly AgentLoopStep[], quiet = false): TemplateResult {
    const expanded = this.selectedStepId === step.id;
    const costLabel = formatUsd(step.costUsd);
    const tokensLabel = formatShortTokens(step.tokens);
    const ctxPct = step.contextPercent;
    const hasMetrics = Boolean(costLabel || tokensLabel || ctxPct !== undefined);
    const ariaLabel = `${step.label}, step ${step.index + 1} of ${steps.length}, ${step.status}${step.model ? `, ${step.model}` : ""}${costLabel ? `, ${costLabel}` : ""}, ${step.summary}`;

    return html`<div class="factory-al__card-wrap">
      <button type="button"
        class="factory-al__card factory-al__card--${step.status} ${expanded ? "factory-al__card--selected" : ""}"
        data-testid="factory-al-step"
        data-loop-step-id=${step.id}
        data-status=${step.status}
        aria-expanded=${String(expanded)}
        aria-label=${ariaLabel}
        @click=${() => this.#toggleStep(step.id)}
        @keydown=${(e: KeyboardEvent) => this.#onStepKeydown(e, steps, step.index)}>
        <div class="factory-al__card-line1">
          ${pixelMark(step.colorKey)}
          <span class="factory-al__card-label">${step.label}</span>
          ${stepStatusIcon(step.status)}
        </div>
        <div class="factory-al__card-line2">
          ${step.model && !(quiet && step.status === "running")
            ? html`<span class="factory-al__model-pill" data-brand=${modelBrandTone(step.model)}><i></i><span>${step.model}</span></span>`
            : step.status !== "queued"
              ? html`<span class="factory-al__card-summary">${step.summary}</span>`
              : html`<span class="factory-al__card-summary">Pending</span>`}
        </div>
        <div class="factory-al__card-line3">
          ${costLabel ? html`<span class="factory-al__metric-cost">${costLabel}</span>` : nothing}
          ${tokensLabel ? html`<span class="factory-al__metric-tok">${tokensLabel}</span>` : nothing}
          ${ctxPct !== undefined ? html`<span class="factory-al__metric-ctx factory-al__metric-ctx--${ctxPct >= 95 ? "danger" : ctxPct >= 80 ? "warn" : "ok"}"
            data-testid="factory-al-ctx-badge"
            @mouseenter=${(event: MouseEvent) => this.#openContextPopover(step.id, event.currentTarget as HTMLElement)}
            @mouseleave=${() => this.#scheduleHideContextPopover(step.id)}>${ctxPct}% ctx</span>` : nothing}
          ${!hasMetrics ? html`<span class="factory-al__metric-empty">${step.status === "queued" ? "Queued" : "—"}</span>` : nothing}
        </div>
        ${step.status === "running" && !quiet ? html`<span class="factory-al__bar" aria-hidden="true"><span class="factory-al__bar-fill"></span></span>` : nothing}
      </button>
    </div>`;
  }

  /** One labelled transition between two cards: line, arrow, label + count pill, and a moving light while live. */
  #renderEdgeButton(edge: AgentLoopEdge, vertical: boolean): TemplateResult {
    const taken = edge.count > 0;
    const expanded = this.selectedEdgeId === edge.id;
    const classes = [
      "factory-al__edge",
      vertical ? "factory-al__edge--v" : "factory-al__edge--h",
      taken ? "factory-al__edge--taken" : "factory-al__edge--planned",
      edge.active ? "factory-al__edge--active" : "",
      edge.live ? "factory-al__edge--live" : "",
      expanded ? "factory-al__edge--selected" : "",
    ].filter(Boolean).join(" ");
    const countText = taken ? `${edge.count} ${edge.count === 1 ? "time" : "times"}` : "not taken yet";
    const ariaLabel = `${edge.label}: ${edge.fromLabel} to ${edge.toLabel}, ${countText}${edge.lastDetail ? `, ${edge.lastDetail}` : ""}`;
    const tooltip = taken
      ? `${edge.label} · ${edge.count}×${edge.lastDetail ? ` · ${edge.lastDetail}` : ""}`
      : `${edge.label} · not taken yet`;
    const line = vertical
      ? html`<svg class="factory-al__edge-svg" viewBox="0 0 12 46" width="12" height="46" aria-hidden="true">
          <line class="factory-al__edge-line" x1="6" y1="0" x2="6" y2="38" />
          <path class="factory-al__edge-arrow" d="M2 34 L6 40 L10 34" />
          <line class="factory-al__edge-flow" x1="6" y1="0" x2="6" y2="38" />
        </svg>`
      : html`<svg class="factory-al__edge-svg" viewBox=${`0 0 ${STEP_GAP_PX} ${STEP_HEIGHT_PX}`} width=${STEP_GAP_PX}
          height=${STEP_HEIGHT_PX} aria-hidden="true">
          <line class="factory-al__edge-line" x1="0" y1="44" x2=${STEP_GAP_PX - 8} y2="44" />
          <path class="factory-al__edge-arrow" d=${`M${STEP_GAP_PX - 13} 39 L${STEP_GAP_PX - 6} 44 L${STEP_GAP_PX - 13} 49`} />
          <line class="factory-al__edge-flow" x1="0" y1="44" x2=${STEP_GAP_PX - 8} y2="44" />
        </svg>`;
    return html`<button type="button" class=${classes}
      data-testid="factory-al-edge"
      data-edge-id=${edge.id}
      data-edge-kind=${edge.kind}
      data-count=${edge.count}
      data-hui-tooltip=${tooltip}
      aria-expanded=${String(expanded)}
      aria-label=${ariaLabel}
      @click=${() => this.#toggleEdge(edge.id)}>
      ${line}
      <span class="factory-al__edge-pill">
        <span class="factory-al__edge-label">${edge.label}</span>
        ${taken ? html`<strong>${edge.count}×</strong>` : nothing}
      </span>
    </button>`;
  }

  #renderHorizontalArcs(steps: readonly AgentLoopStep[], loops: readonly AgentLoopBack[]): TemplateResult | typeof nothing {
    if (loops.length === 0) return nothing;
    const totalWidth = agentLoopStripWidth(steps.length);
    const laneHeight = 30;
    const svgHeight = loops.length * laneHeight + 18;
    const centerX = (idx: number) => agentLoopStepLeft(idx) + STEP_WIDTH_PX / 2;

    return html`<div class="factory-al__arcs-h" style=${`width:${totalWidth}px;height:${svgHeight}px`}>
      <svg class="factory-al__arcs-svg" viewBox=${`0 0 ${totalWidth} ${svgHeight}`} width=${totalWidth} height=${svgHeight} aria-hidden="true">
        <defs>
          <marker id="al-arrow-up" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 1 8 L 5 2 L 9 8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </marker>
        </defs>
        ${loops.map((loop, idx) => {
          const y = 22 + idx * laneHeight;
          const x1 = centerX(loop.fromIndex);
          const x2 = loop.fromIndex === loop.toIndex ? x1 - 24 : centerX(loop.toIndex) + (idx % 2 === 0 ? 10 : -10);
          const r = 10;
          const dir = x2 < x1 ? -1 : 1;
          const d = `M ${x1} 0 L ${x1} ${y - r} Q ${x1} ${y} ${x1 + dir * r} ${y} L ${x2 - dir * r} ${y} Q ${x2} ${y} ${x2} ${y - r} L ${x2} 4`;
          const selected = this.selectedEdgeId === loop.id;
          return svg`
            <path class="factory-al__arc-path ${selected ? "factory-al__arc-path--active" : ""}" d=${d} marker-end="url(#al-arrow-up)" />
            <path class="factory-al__arc-flow ${loop.live ? "factory-al__arc-flow--live" : ""}" d=${d} />
          `;
        })}
      </svg>
      ${loops.map((loop, idx) => {
        const y = 22 + idx * laneHeight;
        const x1 = centerX(loop.fromIndex);
        const x2 = loop.fromIndex === loop.toIndex ? x1 - 24 : centerX(loop.toIndex);
        const midX = (x1 + x2) / 2;
        const expanded = this.selectedEdgeId === loop.id;
        return html`<button type="button" class="factory-al__arc-pill ${expanded ? "factory-al__arc-pill--active" : ""}"
          data-testid="factory-al-loop-pill"
          data-edge-id=${loop.id}
          data-hui-tooltip=${loop.lastDetail ? `${loop.label} · ${loop.count}× · ${loop.lastDetail}` : `${loop.label} · ${loop.count}×`}
          style=${`left:${midX}px;top:${y}px`}
          aria-expanded=${String(expanded)}
          aria-label=${`${loop.label}: ${loop.fromLabel} back to ${loop.toLabel}, ${loop.count} ${loop.count === 1 ? "time" : "times"}`}
          @click=${() => this.#toggleEdge(loop.id)}>
          <span>${loop.label}</span> <strong>${loop.count}×</strong>
        </button>`;
      })}
    </div>`;
  }

  #renderVerticalArcs(steps: readonly AgentLoopStep[], loops: readonly AgentLoopBack[]): TemplateResult | typeof nothing {
    if (loops.length === 0) return nothing;
    const totalHeight = steps.length * STEP_HEIGHT_PX + Math.max(0, steps.length - 1) * VERTICAL_GAP_PX;
    const laneWidth = 28;
    const svgWidth = loops.length * laneWidth + 36;
    const centerY = (idx: number) => idx * (STEP_HEIGHT_PX + VERTICAL_GAP_PX) + STEP_HEIGHT_PX / 2;

    return html`<div class="factory-al__arcs-v" style=${`width:${svgWidth}px;height:${totalHeight}px`}>
      <svg class="factory-al__arcs-svg" viewBox=${`0 0 ${svgWidth} ${totalHeight}`} width=${svgWidth} height=${totalHeight} aria-hidden="true">
        <defs>
          <marker id="al-arrow-left" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 8 1 L 2 5 L 8 9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </marker>
        </defs>
        ${loops.map((loop, idx) => {
          const x = 20 + idx * laneWidth;
          const y1 = centerY(loop.fromIndex);
          const y2 = loop.fromIndex === loop.toIndex ? y1 - 24 : centerY(loop.toIndex);
          const r = 10;
          const dir = y2 < y1 ? -1 : 1;
          const d = `M 0 ${y1} L ${x - r} ${y1} Q ${x} ${y1} ${x} ${y1 + dir * r} L ${x} ${y2 - dir * r} Q ${x} ${y2} ${x - r} ${y2} L 4 ${y2}`;
          const selected = this.selectedEdgeId === loop.id;
          return svg`
            <path class="factory-al__arc-path ${selected ? "factory-al__arc-path--active" : ""}" d=${d} marker-end="url(#al-arrow-left)" />
            <path class="factory-al__arc-flow ${loop.live ? "factory-al__arc-flow--live" : ""}" d=${d} />
          `;
        })}
      </svg>
    </div>`;
  }

  /** On a phone the arcs stay on the right; their labels live in this wrapped row so they stay readable. */
  #renderLoopChips(loops: readonly AgentLoopBack[]): TemplateResult | typeof nothing {
    if (loops.length === 0) return nothing;
    return html`<div class="factory-al__loop-chips" role="group" aria-label=${`Loop-backs for ${loops.length} edge${loops.length === 1 ? "" : "s"}`}>
      ${loops.map((loop) => {
        const expanded = this.selectedEdgeId === loop.id;
        return html`<button type="button" class="factory-al__arc-pill factory-al__arc-pill--v ${expanded ? "factory-al__arc-pill--active" : ""}"
          data-testid="factory-al-loop-pill"
          data-edge-id=${loop.id}
          data-hui-tooltip=${loop.lastDetail ? `${loop.label} · ${loop.count}× · ${loop.lastDetail}` : `${loop.label} · ${loop.count}×`}
          aria-expanded=${String(expanded)}
          aria-label=${`${loop.label}: ${loop.fromLabel} back to ${loop.toLabel}, ${loop.count} ${loop.count === 1 ? "time" : "times"}`}
          @click=${() => this.#toggleEdge(loop.id)}>
          <span>${loop.label}</span> <strong>${loop.count}×</strong>
        </button>`;
      })}
    </div>`;
  }

  #renderVerdictList(verdicts: readonly FactoryVerdict[]): TemplateResult {
    return html`<ul class="factory-al__verdicts">
      ${[...verdicts].reverse().slice(0, 8).map((verdict) => html`<li class="factory-al__verdict" data-decision=${verdict.decision}>
        <span class="factory-al__verdict-decision" data-decision=${verdict.decision}>${verdictDecisionLabel(verdict.decision)}</span>
        <p class="factory-al__verdict-reason">${verdict.reason}</p>
        ${verdict.at ? html`<time class="factory-al__verdict-time" datetime=${verdict.at}>${formatStamp(verdict.at)}</time>` : nothing}
      </li>`)}
    </ul>`;
  }

  #renderManifest(manifest: FactoryNodeManifest): TemplateResult {
    const checks = manifest.checks ?? [];
    const findings = manifest.findings ?? [];
    const escalations = manifest.escalations ?? [];
    const followups = manifest.followups ?? [];
    const memoryNotes = manifest.memory_notes ?? [];
    const reportedArtifacts = manifest.artifacts ?? [];
    const hasDetails = checks.length + findings.length + escalations.length + followups.length + memoryNotes.length + reportedArtifacts.length > 0;
    return html`<div class="factory-al__manifest" data-testid="factory-al-attempt-manifest" data-manifest-attempt=${manifest.attempt} data-status=${manifest.status}>
      <div class="factory-al__manifest-head">
        <span class="factory-al__manifest-badge" data-status=${manifest.status}>state.yaml · ${manifest.status}</span>
        ${manifest.blocked_by ? html`<span class="factory-al__manifest-blocked"><strong>Blocked by</strong> ${manifest.blocked_by}</span>` : nothing}
      </div>
      ${manifest.summary?.trim() ? html`<p class="factory-al__manifest-summary">${manifest.summary}</p>` : nothing}
      ${checks.length > 0 ? html`<div class="factory-al__manifest-group">
        <h6>Checks <span>${checks.length}</span></h6>
        <ul class="factory-al__checks">
          ${checks.map((check) => html`<li class="factory-al__check" data-result=${check.exit === 0 ? "pass" : "fail"}>
            <span class="factory-al__check-exit">${check.exit === 0 ? "✓ exit 0" : `✗ exit ${check.exit}`}</span>
            <code class="factory-al__check-cmd">${check.cmd}</code>
            ${check.ref ? html`<span class="factory-al__check-ref">${check.ref}</span>` : nothing}
          </li>`)}
        </ul>
      </div>` : nothing}
      ${findings.length > 0 ? html`<div class="factory-al__manifest-group">
        <h6>Findings <span>${findings.length}</span></h6>
        <ul class="factory-al__findings">
          ${findings.map((finding) => html`<li class="factory-al__finding" data-severity=${finding.severity}>
            <span class="factory-al__finding-severity" data-severity=${finding.severity}>${finding.severity}</span>
            <span class="factory-al__finding-title">${finding.title}</span>
            ${finding.files.length > 0 ? html`<span class="factory-al__finding-files">${finding.files.join(", ")}</span>` : nothing}
          </li>`)}
        </ul>
      </div>` : nothing}
      ${escalations.length > 0 ? html`<div class="factory-al__manifest-group">
        <h6>Escalations <span>${escalations.length}</span></h6>
        <ul class="factory-al__escalations">
          ${escalations.map((escalation) => html`<li class="factory-al__escalation">
            <span class="factory-al__escalation-tier">Tier ${escalation.tier}</span>
            <span class="factory-al__escalation-reason">${escalation.reason}</span>
            ${escalation.proposed_resolution ? html`<span class="factory-al__escalation-resolution">Proposed: ${escalation.proposed_resolution}</span>` : nothing}
          </li>`)}
        </ul>
      </div>` : nothing}
      ${followups.length > 0 ? html`<div class="factory-al__manifest-group">
        <h6>Follow-ups <span>${followups.length}</span></h6>
        <ul class="factory-al__manifest-followups">
          ${followups.map((followup) => html`<li class="factory-al__manifest-followup">
            <span class="factory-al__finding-severity" data-severity=${followup.severity}>${followup.severity}</span>
            <span class="factory-al__finding-title">${followup.title}</span>
            <span class="factory-al__finding-files">${followup.problem}${followup.files.length > 0 ? ` · ${followup.files.join(", ")}` : ""}</span>
          </li>`)}
        </ul>
      </div>` : nothing}
      ${memoryNotes.length > 0 ? html`<div class="factory-al__manifest-group">
        <h6>Memory notes <span>${memoryNotes.length}</span></h6>
        <ul class="factory-al__memory-notes">${memoryNotes.map((note) => html`<li>${note}</li>`)}</ul>
      </div>` : nothing}
      ${reportedArtifacts.length > 0 ? html`<div class="factory-al__manifest-group">
        <h6>Reported artifacts <span>${reportedArtifacts.length}</span></h6>
        <ul class="factory-al__manifest-artifacts">${reportedArtifacts.map((artifact) => html`<li><code>${artifact}</code></li>`)}</ul>
      </div>` : nothing}
      ${!hasDetails && !manifest.summary?.trim() && !manifest.blocked_by ? html`<p class="factory-al__attempt-empty">No checks, findings or follow-ups recorded in state.yaml.</p>` : nothing}
    </div>`;
  }

  #renderAttempt(run: FactoryStageRun, now: number, decisions: readonly FactoryDecision[]): TemplateResult {
    const running = run.status === "running" || run.status === "waiting_decision";
    const liveDuration = run.durationMs ?? (running && run.startedAt ? Math.max(0, now - Date.parse(run.startedAt)) : undefined);
    const duration = formatLoopDuration(liveDuration);
    const cost = formatUsd(run.costUsd);
    const tokens = formatShortTokens(run.tokens);
    const meta = [duration, cost, tokens ? `${tokens} processed` : ""].filter(Boolean).join(" · ");
    const modelBits = [run.role, run.model ?? run.route].filter(Boolean).join(" · ");
    const manifest = run.manifest;
    const manifestSummary = manifest?.summary?.trim();
    const summary = run.summary?.trim();
    const decision = run.decisionId ? decisions.find((each) => each.id === run.decisionId) : undefined;
    return html`<li class="factory-al__attempt" data-status=${run.status} data-testid="factory-al-attempt" data-attempt=${run.attempt}>
      <div class="factory-al__attempt-head">
        <span class="factory-al__attempt-title">Attempt ${run.attempt}</span>
        <span class="factory-al__attempt-status" data-status=${run.status}>${attemptStatusLabel(run.status)}</span>
        ${meta ? html`<span class="factory-al__attempt-meta">${meta}</span>` : nothing}
      </div>
      ${modelBits ? html`<p class="factory-al__attempt-model">${modelBits}</p>` : nothing}
      ${decision ? html`<p class="factory-al__attempt-decision"><strong>Decision</strong> ${decision.status === "open" ? "open" : decision.status}: ${decision.impact.headline}</p>` : nothing}
      ${summary && summary !== manifestSummary ? html`<p class="factory-al__attempt-text">${summary}</p>` : nothing}
      ${run.failure ? html`<p class="factory-al__attempt-fail">${run.failure}</p>` : nothing}
      ${manifest ? this.#renderManifest(manifest) : (run.status === "passed" || run.status === "failed") ? html`<p class="factory-al__attempt-empty">No state.yaml recorded for this attempt.</p>` : nothing}
      ${run.startedAt ? html`<p class="factory-al__attempt-times">Started ${formatStamp(run.startedAt)}${run.endedAt ? ` · ended ${formatStamp(run.endedAt)}` : ""}</p>` : nothing}
    </li>`;
  }

  #renderStepDetail(step: AgentLoopStep, model: AgentLoopModel): TemplateResult {
    const costLabel = formatUsd(step.costUsd);
    const tokensLabel = formatShortTokens(step.tokens);
    const now = this.now ?? this.clock;
    const facts = [
      step.skill ? { label: "Skill", value: step.skill } : undefined,
      step.route ? { label: step.routes.length > 1 ? "Routes" : "Route", value: step.routes.length > 1 ? step.routes.join(", ") : step.route } : undefined,
      step.expectedArtifacts.length > 0 ? { label: "Expects", value: step.expectedArtifacts.join(", ") } : undefined,
      step.reads.length > 0 ? { label: "Reads", value: step.reads.join(", ") } : undefined,
      step.loopTo ? { label: "Loops back", value: `${step.loopTo.toLabel} · ${step.loopTo.used} / ${step.loopTo.max} used` } : undefined,
    ].filter((fact): fact is { label: string; value: string } => fact !== undefined);
    const relatedEdges = [...model.edges, ...model.loops].filter((edge) => edge.from === step.id || edge.to === step.id);
    const relatedArtifacts = model.artifacts.filter((tile) => tile.stepId === step.id);
    return html`<div class="factory-al__detail" data-testid="factory-al-step-detail" data-step-id=${step.id}>
      <div class="factory-al__detail-head">
        <div>
          <div class="factory-al__detail-title-row">
            <h4>${step.label}</h4>
            <span class="factory-al__detail-status" data-status=${step.status}>${step.status === "done" ? "passed" : step.status}</span>
            <span class="factory-al__detail-role">${step.role}</span>
            ${step.model ? html`<span class="factory-al__model-pill" data-brand=${modelBrandTone(step.model)}><i></i><span>${step.model}</span></span>` : nothing}
          </div>
          <p class="factory-al__detail-sub">
            <span>${step.visits} ${step.visits === 1 ? "attempt" : "attempts"}</span>
            ${step.timeMs > 0 ? html` · <span>${formatLoopDuration(step.timeMs)}</span>` : nothing}
            ${costLabel ? html` · <strong>${costLabel}</strong>` : nothing}
            ${tokensLabel ? html` · <span>${tokensLabel} processed</span>` : nothing}
            ${step.contextPercent !== undefined ? html` · <span>${step.contextPercent}% context</span>` : nothing}
          </p>
        </div>
        <button type="button" class="btn btn--sm btn--ghost" @click=${() => { this.selectedStepId = ""; this.#restoreFocus(); }}>Close</button>
      </div>
      ${facts.length > 0 ? html`<dl class="factory-al__facts">
        ${facts.map((fact) => html`<div><dt>${fact.label}</dt><dd>${fact.value}</dd></div>`)}
      </dl>` : nothing}
      <p class="factory-al__detail-summary">${step.summary}</p>
      ${step.decision ? this.#renderStepDecision(step.decision) : nothing}
      ${step.verdicts.length > 0 ? html`<section class="factory-al__detail-section" data-testid="factory-al-step-verdicts">
        <h5 class="factory-al__detail-heading">Leader verdicts <span>${listCountLabel(step.verdicts.length, 8)}</span></h5>
        ${this.#renderVerdictList(step.verdicts)}
      </section>` : nothing}
      <section class="factory-al__detail-section" data-testid="factory-al-step-attempts">
        <h5 class="factory-al__detail-heading">Attempts <span>${listCountLabel(step.attempts.length, 10)}</span></h5>
        ${step.attempts.length > 0
          ? html`<ol class="factory-al__attempts">
              ${[...step.attempts].reverse().slice(0, 10).map((run) => this.#renderAttempt(run, now, this.decisions))}
            </ol>`
          : html`<p class="factory-al__attempt-empty">No attempt recorded for this step yet.</p>`}
      </section>
      ${relatedEdges.length > 0 ? html`<section class="factory-al__detail-section" data-testid="factory-al-step-handoffs">
        <h5 class="factory-al__detail-heading">Hand-offs <span>${relatedEdges.length}</span></h5>
        <ul class="factory-al__handoffs">
          ${relatedEdges.map((edge) => html`<li>
            <button type="button" class="factory-al__handoff" data-edge-id=${edge.id}
              @click=${() => {
                const selector = `[data-edge-id="${CSS.escape(edge.id)}"]`;
                this.#rememberFocus(selector);
                this.selectedStepId = "";
                this.selectedEdgeId = edge.id;
                this.#focusAfterUpdate(selector);
              }}>
              <span class="factory-al__handoff-route">${edge.fromLabel} → ${edge.toLabel}</span>
              <span class="factory-al__handoff-label">${edge.label}</span>
              <strong>${edge.count > 0 ? `${edge.count}×` : "not taken"}</strong>
              ${edge.lastDetail ? html`<span class="factory-al__handoff-detail">${edge.lastDetail}</span>` : nothing}
            </button>
          </li>`)}
        </ul>
      </section>` : nothing}
      ${relatedArtifacts.length > 0 ? html`<section class="factory-al__detail-section" data-testid="factory-al-step-artifacts">
        <h5 class="factory-al__detail-heading">Artifacts <span>${relatedArtifacts.length}</span></h5>
        <div class="factory-al__detail-artifacts">
          ${relatedArtifacts.map((tile) => html`<button type="button" class="btn btn--sm" data-artifact-id=${tile.id}
            @click=${() => this.#openArtifact(tile.id)}>${tile.title}</button>`)}
        </div>
      </section>` : nothing}
    </div>`;
  }

  #renderStepDecision(decision: FactoryDecision): TemplateResult {
    const open = decision.status === "open";
    const answer = decision.answer;
    const answerOption = answer?.optionId ? decision.options.find((option) => option.id === answer.optionId) : undefined;
    const answerText = answerOption?.label ?? answer?.optionId ?? answer?.text;
    // A card answered through the questionnaire records one entry per question; only a one-question option pick (or a
    // plain text reply) has no entries and is named by its option id or text instead.
    const entries = answer?.answers ?? [];
    return html`<section class="factory-al__detail-section factory-al__step-decision" data-testid="factory-al-step-decision" data-status=${decision.status}>
      <h5 class="factory-al__detail-heading">${open ? "Decision needed" : decision.status === "answered" ? "Decision answered" : "Decision dismissed"} <span>${decision.kind}</span></h5>
      <p class="factory-al__decision-headline">${decision.impact.headline}</p>
      ${decision.impact.detail ? html`<p class="factory-al__decision-detail">${decision.impact.detail}</p>` : nothing}
      ${decision.recommendation ? html`<p class="factory-al__decision-reco"><strong>Recommended</strong> ${decision.recommendation}</p>` : nothing}
      ${answer ? html`<div class="factory-al__decision-answer" data-testid="factory-al-step-decision-answer">
        <strong>Answer</strong>
        ${entries.length > 0
          ? html`<dl class="factory-al__decision-answers">${entries.map((entry) => html`<div>
              <dt>${entry.header}</dt>
              <dd>${[...entry.selected, ...(entry.custom ? [entry.custom] : [])].join(" · ") || "—"}</dd>
            </div>`)}</dl>`
          : html`<span>${answerText ?? "—"}${answer.text && answerOption ? ` — ${answer.text}` : ""}</span>`}
      </div>` : nothing}
    </section>`;
  }

  #renderEdgeDetail(edge: AgentLoopEdge): TemplateResult {
    const taken = edge.count > 0;
    const detailTitle = edge.kind === "advance" ? "What passed" : edge.kind === "retry" ? "Why it retried" : "Why it looped back";
    const emptyText = edge.kind === "advance"
      ? `Not taken yet. The Leader advances from ${edge.fromLabel} to ${edge.toLabel} when ${edge.fromLabel}'s evidence passes.`
      : `No loop-back recorded on this edge yet.${edge.maxRetries !== undefined ? ` Budget: ${edge.maxRetries}.` : ""}`;
    return html`<div class="factory-al__detail factory-al__transition-detail" data-testid="factory-al-transition-detail"
      data-edge-kind=${edge.kind} data-edge-id=${edge.id} data-edge-count=${edge.count}>
      <div class="factory-al__detail-head">
        <div>
          <h4>${edge.fromLabel} → ${edge.toLabel} <span class="factory-al__edge-kind">${edge.label}</span></h4>
          <p class="factory-al__detail-sub">
            <span>${edge.kind === "advance" ? "Forward hand-off · advance" : edge.kind === "retry" ? "Self retry" : "Loop back"}</span>
            · <strong>${taken ? `taken ${edge.count}×` : "not taken yet"}</strong>
            ${edge.maxRetries !== undefined ? html` · <span>budget ${Math.min(edge.count, edge.maxRetries)} / ${edge.maxRetries}</span>` : nothing}
            ${edge.lastAt ? html` · <span>last ${formatStamp(edge.lastAt)}</span>` : nothing}
          </p>
        </div>
        <button type="button" class="btn btn--sm btn--ghost" @click=${() => { this.selectedEdgeId = ""; this.#restoreFocus(); }}>Close</button>
      </div>
      ${edge.lastDetail ? html`<div class="factory-al__handoff-detail">
        <h5 class="factory-al__detail-heading">${detailTitle}</h5>
        <p>${edge.lastDetail}</p>
      </div>` : taken ? nothing : html`<p class="factory-al__attempt-empty">${emptyText}</p>`}
      ${edge.reasons.length > 0 ? html`<section class="factory-al__detail-section">
        <h5 class="factory-al__detail-heading">Recorded reasons <span>${edge.reasons.length}</span></h5>
        <ul class="factory-al__reasons">${edge.reasons.map((reason) => html`<li>${reason}</li>`)}</ul>
      </section>` : nothing}
      ${edge.verdicts.length > 0 ? html`<section class="factory-al__detail-section">
        <h5 class="factory-al__detail-heading">Leader verdicts <span>${listCountLabel(edge.verdicts.length, 8)}</span></h5>
        ${this.#renderVerdictList(edge.verdicts)}
      </section>` : nothing}
    </div>`;
  }

  #renderArtifactViewer(tile: AgentLoopArtifactTile): TemplateResult {
    const artifact = tile.artifact;
    const body = factoryArtifactBody(artifact);
    const href = safeLinkHref(artifact.href);
    return html`<div class="factory-al__artifact-viewer" data-testid="factory-al-artifact-viewer">
      <div class="factory-al__detail-head">
        <div>
          <h4>${tile.title}</h4>
          <p class="factory-al__detail-sub">
            <span>${tile.kind}</span> · <span>${tile.stepLabel}</span>
            ${artifact.path ? html` · <code>${artifact.path}</code>` : nothing}
          </p>
        </div>
        <div class="factory-al__viewer-actions">
          ${href ? html`<a class="btn btn--sm" href=${href} target="_blank" rel="noopener noreferrer">Open link</a>` : nothing}
          <button type="button" class="btn btn--sm btn--ghost" @click=${() => {
            const id = this.selectedArtifactId;
            this.selectedArtifactId = "";
            if (id) this.#focusAfterUpdate(`[data-artifact-id="${CSS.escape(id)}"]`);
          }}>Close</button>
        </div>
      </div>
      <div class="factory-al__viewer-body">
        ${body
          ? renderArtifactBody(body, { compactMedia: false })
          : artifact.content
            ? html`<pre class="factory-al__viewer-pre">${artifact.content}</pre>`
            : html`<p class="factory-empty">No previewable content recorded for this artifact.</p>`}
      </div>
    </div>`;
  }

  override render(): TemplateResult {
    if (!this.lane) return html``;
    const model = buildAgentLoop(this.lane, this.decisions, this.artifacts, this.now ?? this.clock);
    const selectedStep = model.steps.find((step) => step.id === this.selectedStepId);
    const selectedEdge = [...model.edges, ...model.loops].find((edge) => edge.id === this.selectedEdgeId);
    // Only an attempt that reported a context has a `% ctx` pill to open the popover from.
    const hoveredContextStep = model.steps.find((step) => step.id === this.hoveredContextStepId && step.contextPercent !== undefined);
    const filteredArtifacts = selectedStep
      ? model.artifacts.filter((tile) => tile.stepId === selectedStep.id)
      : model.artifacts;
    const selectedArtifact = model.artifacts.find((tile) => tile.id === this.selectedArtifactId);
    const totalTime = formatLoopDuration(model.totalTimeMs);
    const totalTokens = formatShortTokens(model.totalTokens);
    const totalCost = formatUsd(model.totalCostUsd);
    const totalBreakdown = model.totalTokenBreakdown;

    return html`<section class="factory-al ${model.quiet ? "factory-al--quiet" : ""}" data-testid="factory-agent-loop"
      data-orientation=${this.vertical ? "vertical" : "horizontal"} ?data-quiet=${model.quiet}
      ?data-waiting=${model.waitingOn !== undefined}
      @keydown=${(event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        if (!this.selectedStepId && !this.selectedEdgeId && !this.selectedArtifactId && !this.hoveredContextStepId) return;
        event.preventDefault();
        event.stopPropagation();
        this.#clearDetails();
      }}>
      <header class="factory-al__head">
        <div class="factory-al__head-left">
          <h3 class="factory-al__title">${model.title}</h3>
          <span class="factory-al__subtitle">${model.subtitle}</span>
        </div>
        <div class="factory-al__head-right">
          <span class="factory-al__stat">Iteration ${model.iteration}</span>
          ${totalTime ? html`<span class="factory-al__stat">${totalTime}</span>` : nothing}
          ${totalTokens ? html`<span class="factory-al__stat">${totalTokens} processed</span>` : nothing}
          ${totalCost ? html`<span class="factory-al__cost-wrap"
            @mouseenter=${() => { this.hoveredCostHeader = true; }}
            @mouseleave=${() => { this.hoveredCostHeader = false; }}>
            <button type="button" class="factory-al__cost-badge" data-testid="factory-al-total-cost"
              @focus=${() => { this.hoveredCostHeader = true; }}
              @blur=${() => { this.hoveredCostHeader = false; }}>
              ${totalCost} total
            </button>
            ${this.hoveredCostHeader ? html`<div class="factory-al__cost-popover" role="tooltip">
              <div class="factory-al__cost-popover-title">Task spend (all agents)</div>
              <dl class="factory-al__cost-dl">
                ${model.leaderCostUsd !== undefined ? html`<div><dt>Leader session</dt><dd>${formatUsd(model.leaderCostUsd)}</dd></div>` : nothing}
                ${model.subagentCostUsd !== undefined ? html`<div><dt>Workers & subagents</dt><dd>${formatUsd(model.subagentCostUsd)}</dd></div>` : nothing}
                <div class="factory-al__cost-dl-total"><dt>Total spent</dt><dd>${totalCost}</dd></div>
              </dl>
              ${totalBreakdown ? html`<div class="factory-al__cost-tokens" data-testid="factory-al-total-token-breakdown">
                <div class="factory-al__cost-tokens-head">
                  <span>Processed tokens</span>
                  <strong>${formatProcessedTokens(totalBreakdown)}</strong>
                </div>
                <dl class="factory-al__cost-dl">
                  ${tokenBreakdownRows(totalBreakdown).map((row) => html`<div><dt>${row.label}</dt><dd>${row.value}</dd></div>`)}
                </dl>
              </div>` : nothing}
            </div>` : nothing}
          </span>` : nothing}
          <span class="factory-al__status-pill factory-al__status-pill--${model.statusTone}" role="status">
            <i></i>${model.statusLabel}
          </span>
        </div>
      </header>

      <div class="factory-al__viewport ${this.vertical ? "factory-al__viewport--vertical" : "factory-al__viewport--horizontal"}"
        data-testid="factory-al-viewport">
        ${this.vertical
          ? html`<div class="factory-al__vertical-grid">
              <div class="factory-al__column">
                ${model.steps.map((step, index) => html`
                  ${this.#renderStepCard(step, model.steps, model.quiet)}
                  ${index < model.steps.length - 1 && model.edges[index]
                    ? this.#renderEdgeButton(model.edges[index]!, true)
                    : nothing}
                `)}
              </div>
              ${this.#renderVerticalArcs(model.steps, model.loops)}
            </div>
            ${this.#renderLoopChips(model.loops)}`
          : html`<div class="factory-al__horizontal-inner">
              <div class="factory-al__row">
                ${model.steps.map((step, index) => html`
                  ${this.#renderStepCard(step, model.steps, model.quiet)}
                  ${index < model.steps.length - 1 && model.edges[index]
                    ? this.#renderEdgeButton(model.edges[index]!, false)
                    : nothing}
                `)}
              </div>
              ${this.#renderHorizontalArcs(model.steps, model.loops)}
            </div>`}
      </div>

      ${hoveredContextStep ? this.#renderContextPopover(hoveredContextStep) : nothing}
      ${selectedStep ? this.#renderStepDetail(selectedStep, model) : nothing}
      ${selectedEdge ? this.#renderEdgeDetail(selectedEdge) : nothing}

      <section class="factory-al__artifacts" data-testid="factory-lane-artifacts">
        <header class="factory-al__artifacts-head">
          <h4>Artifacts <span>${filteredArtifacts.length}</span></h4>
          ${selectedStep ? html`<button type="button" class="btn btn--sm btn--ghost" @click=${() => { this.selectedStepId = ""; }}>Filtered by ${selectedStep.label} · Show all</button>` : nothing}
        </header>
        ${filteredArtifacts.length === 0
          ? html`<p class="factory-empty">No artifacts recorded${selectedStep ? ` for ${selectedStep.label}` : ""} yet.</p>`
          : html`<div class="factory-al__tiles">
              ${filteredArtifacts.map((tile) => {
                const open = this.selectedArtifactId === tile.id;
                return html`<button type="button" class="factory-al__tile ${open ? "factory-al__tile--active" : ""}"
                  data-testid="factory-al-artifact-tile"
                  data-artifact-id=${tile.id}
                  aria-expanded=${String(open)}
                  @click=${() => this.#toggleArtifact(tile.id)}>
                  <div class="factory-al__tile-preview">
                    <span class="factory-al__tile-badge factory-al__tile-badge--${tile.status}">
                      ${tile.status === "pass" ? "Pass" : tile.status === "fail" ? "Fail" : tile.kind}
                    </span>
                    ${tile.previewLines.length
                      ? html`<pre class="factory-al__tile-lines">${tile.previewLines.join("\n")}</pre>`
                      : html`<span class="factory-al__tile-kind">${tile.kind}</span>`}
                  </div>
                  <div class="factory-al__tile-foot">
                    <span class="factory-al__tile-title">${tile.title}</span>
                    <span class="factory-al__tile-step">${tile.stepLabel}</span>
                  </div>
                </button>`;
              })}
            </div>`}
        ${selectedArtifact ? this.#renderArtifactViewer(selectedArtifact) : nothing}
      </section>
    </section>`;
  }
}

if (!customElements.get("hui-factory-agent-loop")) {
  customElements.define("hui-factory-agent-loop", FactoryAgentLoopElement);
}

declare global {
  interface HTMLElementTagNameMap {
    "hui-factory-agent-loop": FactoryAgentLoopElement;
  }
}
