/**
 * `<hui-factory-agent-loop>`: Lit-native port of AffectUI's Agent Loop for the Factory Task View. Renders one
 * non-wrapping state machine across pipeline steps with counted loop-back arcs and reasons — scrolling horizontally on
 * landscape/desktop (arcs underneath) and stacking vertically with vertical scroll on portrait/phone (arcs along the
 * right side). Directly below the loop, renders step-linked Artifact tiles that open HUI's shared rich artifact viewer
 * (`components/artifact-content.ts`) on click.
 */
import { html, nothing, svg, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import type { FactoryArtifact, FactoryDecision, FactoryLane } from "../api/schema/factory.ts";
import { HuiElement } from "../lit/hui-element.ts";
import {
  buildAgentLoop,
  formatLoopDuration,
  formatShortTokens,
  type AgentLoopArtifactTile,
  type AgentLoopBack,
  type AgentLoopStep,
} from "../lib/factory/agent-loop.ts";
import { factoryArtifactBody, safeLinkHref } from "../lib/factory/artifacts.ts";
import { renderArtifactBody } from "./artifact-content.ts";

const STEP_WIDTH_PX = 196;
const STEP_GAP_PX = 24;
const STEP_HEIGHT_PX = 104;
const VERTICAL_GAP_PX = 22;

const checkCircleIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="10" opacity="0.16"/><path d="M9 12.5 11 14.5 15.5 9.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const failCircleIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="10" opacity="0.16"/><path d="m15 9-6 6m0-6 6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>`;
const waitCircleIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="12" r="10" opacity="0.18"/><path d="M12 8v4.5M12 16h.01" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>`;
const queuedDotIcon = html`<svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><circle cx="6" cy="6" r="4" stroke="currentColor" stroke-width="1.5" opacity="0.45"/></svg>`;
const runningDotIcon = html`<span class="factory-al__pulse" aria-hidden="true"></span>`;

function pixelMark(colorKey: AgentLoopStep["colorKey"]): TemplateResult {
  return html`<span class="factory-al__pixel factory-al__pixel--${colorKey}" aria-hidden="true"><i></i><i></i><i></i><i></i></span>`;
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
  @state() private selectedLoopId = "";
  @state() private selectedArtifactId = "";
  @state() private clock = Date.now();
  @state() private vertical = false;

  #mediaQuery: MediaQueryList | undefined;
  #tickTimer: ReturnType<typeof setInterval> | undefined;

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
    if (this.#tickTimer !== undefined) {
      clearInterval(this.#tickTimer);
      this.#tickTimer = undefined;
    }
  }

  #toggleStep(id: string): void {
    this.selectedLoopId = "";
    this.selectedStepId = this.selectedStepId === id ? "" : id;
  }

  #toggleLoop(id: string): void {
    this.selectedStepId = "";
    this.selectedLoopId = this.selectedLoopId === id ? "" : id;
  }

  #toggleArtifact(id: string): void {
    this.selectedArtifactId = this.selectedArtifactId === id ? "" : id;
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
      this.selectedStepId = "";
      this.selectedLoopId = "";
      this.selectedArtifactId = "";
      return;
    }
    if (targetIndex === undefined || targetIndex === index) return;
    event.preventDefault();
    const target = steps[targetIndex];
    if (target) {
      this.querySelector<HTMLButtonElement>(`[data-loop-step-id="${CSS.escape(target.id)}"]`)?.focus();
    }
  }

  #renderStepCard(step: AgentLoopStep, steps: readonly AgentLoopStep[]): TemplateResult {
    const expanded = this.selectedStepId === step.id;
    const tokensLabel = formatShortTokens(step.tokens);
    const timeLabel = formatLoopDuration(step.timeMs);
    const footerMetric = tokensLabel ? `${tokensLabel} tokens` : (timeLabel || (step.visits > 0 ? `${step.visits}×` : "—"));
    const ariaLabel = `${step.label}, step ${step.index + 1} of ${steps.length}, ${step.status}, ${step.role}${step.model ? `, ${step.model}` : ""}, ${step.summary}`;
    return html`<button type="button"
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
        ${step.model ? html`<span class="factory-al__card-model" data-hui-tooltip=${step.model}>${step.role}</span>` : html`<span class="factory-al__card-model">${step.role}</span>`}
        ${stepStatusIcon(step.status)}
      </div>
      <p class="factory-al__card-summary">${step.summary}</p>
      <div class="factory-al__card-line3">
        <span class="factory-al__card-metric">${footerMetric}</span>
        <span class="factory-al__tools" aria-hidden="true">
          ${step.tools.slice(0, 3).map((tool) => html`<span class="factory-al__tool">${tool}</span>`)}
        </span>
      </div>
      ${step.status === "running" ? html`<span class="factory-al__bar" aria-hidden="true"><span class="factory-al__bar-fill"></span></span>` : nothing}
    </button>`;
  }

  #renderHorizontalArcs(steps: readonly AgentLoopStep[], loops: readonly AgentLoopBack[]): TemplateResult | typeof nothing {
    if (loops.length === 0) return nothing;
    const totalWidth = steps.length * STEP_WIDTH_PX + Math.max(0, steps.length - 1) * STEP_GAP_PX;
    const laneHeight = 32;
    const svgHeight = loops.length * laneHeight + 20;
    const centerX = (idx: number) => idx * (STEP_WIDTH_PX + STEP_GAP_PX) + STEP_WIDTH_PX / 2;

    return html`<div class="factory-al__arcs-h" style=${`width:${totalWidth}px;height:${svgHeight}px`}>
      <svg class="factory-al__arcs-svg" viewBox=${`0 0 ${totalWidth} ${svgHeight}`} width=${totalWidth} height=${svgHeight} aria-hidden="true">
        <defs>
          <marker id="al-arrow-up" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 1 8 L 5 2 L 9 8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </marker>
        </defs>
        ${loops.map((loop, idx) => {
          const y = 24 + idx * laneHeight;
          const x1 = centerX(loop.fromIndex);
          const x2 = loop.fromIndex === loop.toIndex ? x1 - 28 : centerX(loop.toIndex) + (idx % 2 === 0 ? 10 : -10);
          const r = 10;
          const dir = x2 < x1 ? -1 : 1;
          const d = `M ${x1} 0 L ${x1} ${y - r} Q ${x1} ${y} ${x1 + dir * r} ${y} L ${x2 - dir * r} ${y} Q ${x2} ${y} ${x2} ${y - r} L ${x2} 4`;
          const active = this.selectedLoopId === loop.id;
          return svg`<path class="factory-al__arc-path ${active ? "factory-al__arc-path--active" : ""}" d=${d} marker-end="url(#al-arrow-up)" />`;
        })}
      </svg>
      ${loops.map((loop, idx) => {
        const y = 24 + idx * laneHeight;
        const x1 = centerX(loop.fromIndex);
        const x2 = loop.fromIndex === loop.toIndex ? x1 - 28 : centerX(loop.toIndex);
        const midX = (x1 + x2) / 2;
        const expanded = this.selectedLoopId === loop.id;
        return html`<button type="button" class="factory-al__arc-pill ${expanded ? "factory-al__arc-pill--active" : ""}"
          data-testid="factory-al-loop-pill"
          style=${`left:${midX}px;top:${y}px`}
          aria-expanded=${String(expanded)}
          aria-label=${`${loop.label}: ${loop.from} back to ${loop.to}, ${loop.count} times`}
          @click=${() => this.#toggleLoop(loop.id)}>
          <span>${loop.label}</span> <strong>${loop.count}×</strong>
        </button>`;
      })}
    </div>`;
  }

  #renderVerticalArcs(steps: readonly AgentLoopStep[], loops: readonly AgentLoopBack[]): TemplateResult | typeof nothing {
    if (loops.length === 0) return nothing;
    const totalHeight = steps.length * STEP_HEIGHT_PX + Math.max(0, steps.length - 1) * VERTICAL_GAP_PX;
    const laneWidth = 34;
    const svgWidth = loops.length * laneWidth + 56;
    const centerY = (idx: number) => idx * (STEP_HEIGHT_PX + VERTICAL_GAP_PX) + STEP_HEIGHT_PX / 2;

    return html`<div class="factory-al__arcs-v" style=${`width:${svgWidth}px;height:${totalHeight}px`}>
      <svg class="factory-al__arcs-svg" viewBox=${`0 0 ${svgWidth} ${totalHeight}`} width=${svgWidth} height=${totalHeight} aria-hidden="true">
        <defs>
          <marker id="al-arrow-left" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 8 1 L 2 5 L 8 9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </marker>
        </defs>
        ${loops.map((loop, idx) => {
          const x = 22 + idx * laneWidth;
          const y1 = centerY(loop.fromIndex);
          const y2 = loop.fromIndex === loop.toIndex ? y1 - 24 : centerY(loop.toIndex);
          const r = 10;
          const dir = y2 < y1 ? -1 : 1;
          const d = `M 0 ${y1} L ${x - r} ${y1} Q ${x} ${y1} ${x} ${y1 + dir * r} L ${x} ${y2 - dir * r} Q ${x} ${y2} ${x - r} ${y2} L 4 ${y2}`;
          const active = this.selectedLoopId === loop.id;
          return svg`<path class="factory-al__arc-path ${active ? "factory-al__arc-path--active" : ""}" d=${d} marker-end="url(#al-arrow-left)" />`;
        })}
      </svg>
      ${loops.map((loop, idx) => {
        const x = 22 + idx * laneWidth;
        const y1 = centerY(loop.fromIndex);
        const y2 = loop.fromIndex === loop.toIndex ? y1 - 24 : centerY(loop.toIndex);
        const midY = (y1 + y2) / 2;
        const expanded = this.selectedLoopId === loop.id;
        return html`<button type="button" class="factory-al__arc-pill factory-al__arc-pill--v ${expanded ? "factory-al__arc-pill--active" : ""}"
          data-testid="factory-al-loop-pill"
          style=${`left:${x}px;top:${midY}px`}
          aria-expanded=${String(expanded)}
          aria-label=${`${loop.label}: ${loop.from} back to ${loop.to}, ${loop.count} times`}
          @click=${() => this.#toggleLoop(loop.id)}>
          <strong>${loop.count}×</strong>
        </button>`;
      })}
    </div>`;
  }

  #renderStepDetail(step: AgentLoopStep): TemplateResult {
    return html`<div class="factory-al__detail" data-testid="factory-al-step-detail">
      <div class="factory-al__detail-head">
        <div>
          <h4>${step.label} · ${step.role}</h4>
          <p class="factory-al__detail-sub">
            ${step.model ? html`<span>${step.model}</span> · ` : nothing}
            <span>${step.visits} ${step.visits === 1 ? "attempt" : "attempts"}</span>
            ${step.timeMs > 0 ? html` · <span>${formatLoopDuration(step.timeMs)}</span>` : nothing}
          </p>
        </div>
        <button type="button" class="btn btn--sm btn--ghost" @click=${() => { this.selectedStepId = ""; }}>Close</button>
      </div>
      <p class="factory-al__detail-summary">${step.summary}</p>
      ${step.attempts.length > 0 ? html`<ol class="factory-al__attempts">
        ${[...step.attempts].reverse().slice(0, 10).map((run) => html`<li class="factory-al__attempt" data-status=${run.status}>
          <span class="factory-al__attempt-title">Attempt ${run.attempt} · ${run.role ?? step.role}</span>
          <span class="factory-al__attempt-meta">${run.status}${run.durationMs !== undefined ? ` · ${formatLoopDuration(run.durationMs)}` : ""}</span>
          ${run.summary ? html`<p class="factory-al__attempt-text">${run.summary}</p>` : nothing}
          ${run.failure ? html`<p class="factory-al__attempt-fail">${run.failure}</p>` : nothing}
        </li>`)}
      </ol>` : html`<p class="factory-empty">No attempt recorded for this step yet.</p>`}
    </div>`;
  }

  #renderLoopDetail(loop: AgentLoopBack): TemplateResult {
    return html`<div class="factory-al__detail" data-testid="factory-al-loop-detail">
      <div class="factory-al__detail-head">
        <div>
          <h4>${loop.label} · ${loop.count}× (${loop.from} → ${loop.to})</h4>
        </div>
        <button type="button" class="btn btn--sm btn--ghost" @click=${() => { this.selectedLoopId = ""; }}>Close</button>
      </div>
      ${loop.reasons.length > 0
        ? html`<ul class="factory-al__reasons">${loop.reasons.map((reason) => html`<li>${reason}</li>`)}</ul>`
        : html`<p class="factory-empty">No specific reason text recorded.</p>`}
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
          <button type="button" class="btn btn--sm btn--ghost" @click=${() => { this.selectedArtifactId = ""; }}>Close</button>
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
    const selectedLoop = model.loops.find((loop) => loop.id === this.selectedLoopId);
    const filteredArtifacts = selectedStep
      ? model.artifacts.filter((tile) => tile.stepId === selectedStep.id)
      : model.artifacts;
    const selectedArtifact = model.artifacts.find((tile) => tile.id === this.selectedArtifactId);
    const totalTime = formatLoopDuration(model.totalTimeMs);
    const totalTokens = formatShortTokens(model.totalTokens);

    return html`<section class="factory-al" data-testid="factory-agent-loop" data-orientation=${this.vertical ? "vertical" : "horizontal"}>
      <header class="factory-al__head">
        <div class="factory-al__head-left">
          <h3 class="factory-al__title">${model.title}</h3>
          <span class="factory-al__subtitle">${model.subtitle}</span>
        </div>
        <div class="factory-al__head-right">
          <span class="factory-al__stat">Iteration ${model.iteration}</span>
          ${totalTime ? html`<span class="factory-al__stat">${totalTime}</span>` : nothing}
          ${totalTokens ? html`<span class="factory-al__stat">${totalTokens} tokens</span>` : nothing}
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
                  ${this.#renderStepCard(step, model.steps)}
                  ${index < model.steps.length - 1 ? html`<span class="factory-al__chevron factory-al__chevron--v" aria-hidden="true">▾</span>` : nothing}
                `)}
              </div>
              ${this.#renderVerticalArcs(model.steps, model.loops)}
            </div>`
          : html`<div class="factory-al__horizontal-inner">
              <div class="factory-al__row">
                ${model.steps.map((step, index) => html`
                  ${this.#renderStepCard(step, model.steps)}
                  ${index < model.steps.length - 1 ? html`<span class="factory-al__chevron" aria-hidden="true">▸</span>` : nothing}
                `)}
              </div>
              ${this.#renderHorizontalArcs(model.steps, model.loops)}
            </div>`}
      </div>

      ${selectedStep ? this.#renderStepDetail(selectedStep) : nothing}
      ${selectedLoop ? this.#renderLoopDetail(selectedLoop) : nothing}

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
