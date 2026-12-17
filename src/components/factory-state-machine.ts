/**
 * `<hui-factory-state-machine>`: the Lane Detail's Agent State Machine, Lit-native and free of React. It draws one
 * keyboard-focusable button per state card over an SVG layer of counted transition edges (forward, loop-back arcs
 * and self-retries), count badges where a transition was taken, and one inline detail card for the state or edge
 * the operator opened — bounded attempts and artifacts, and the open decision's inline Approve and Reject. All
 * geometry, wording and choice derivation come from `lib/factory/state-machine-model.ts`; the element owns only what
 * the operator opened, the focus it gives back on close and Escape, and the `onAnswer` callback. Reduced motion is
 * read before anything animates. `renderFactoryStateMachine` is pure so the markup can be read without a DOM.
 */
import { html, nothing, svg, type PropertyValues, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import type { FactoryArtifact, FactoryDecision, FactoryLane } from "../api/schema/factory.ts";
import { HuiElement } from "../lit/hui-element.ts";
import {
  activeStateId,
  buildStateMachine,
  edgeBadgePercent,
  edgePath,
  formatFactoryDuration,
  selectedStateDetail,
  stateCardPercent,
  stateCardRect,
  type FactoryStateCard,
  type FactoryStateDetail,
  type FactoryStateEdge,
  type FactoryStateMachineModel,
} from "../lib/factory/state-machine-model.ts";
import { prefersReducedMotion } from "../lib/motion.ts";

/** What the element's own state adds to the lane it draws: the one detail open and a busy decision. */
export type FactoryStateMachineView = {
  selectedStateId?: string | undefined;
  selectedEdgeId?: string | undefined;
  busyDecisionId?: string | undefined;
};

/** The interactions a rendered diagram reports back to its owner. */
export type FactoryStateMachineHandlers = {
  /** A state card was pressed: open its detail, or close it when it was already open. */
  onStateClick: (stateId: string) => void;
  /** A transition's count badge was pressed: open its detail, or close it when it was already open. */
  onEdgeClick: (edgeId: string) => void;
  /** The detail's close control was pressed. */
  onDetailClose: () => void;
  /** The operator answered the open decision inline, with the option the diagram derived. */
  onAnswer: (decisionId: string, optionId: string) => void;
  /** A key was pressed inside the diagram; Escape closes an open detail. */
  onKeydown: (event: KeyboardEvent) => void;
};

const DETAIL_ID = "factory-state-machine-detail";

function stateLabel(model: FactoryStateMachineModel, stateId: string): string {
  return model.states.find((state) => state.id === stateId)?.label ?? stateId;
}

/** The open decision's inline block: headline, impact and the two derived choices, disabled while one is in flight. */
function renderDecision(
  detail: FactoryStateDetail,
  view: FactoryStateMachineView,
  handlers: FactoryStateMachineHandlers,
): TemplateResult | typeof nothing {
  const decision = detail.decision;
  if (!decision) return nothing;
  const busy = view.busyDecisionId === decision.id;
  const approve = detail.approveOptionId;
  const reject = detail.rejectOptionId;
  const approveDisabled = busy || approve === undefined;
  const rejectDisabled = busy || reject === undefined;
  return html`<div class="factory-state-machine__decision" data-decision-id=${decision.id} data-kind=${decision.kind} data-busy=${String(busy)}>
    <p class="factory-state-machine__decision-headline">${decision.impact.headline}</p>
    <p class="factory-state-machine__decision-impact">${decision.impact.detail}</p>
    ${decision.recommendation ? html`<p class="factory-state-machine__recommendation">${decision.recommendation}</p>` : nothing}
    <div class="factory-state-machine__decision-actions">
      <button
        type="button"
        class="factory-state-machine__decision-approve"
        data-option-id=${approve ?? nothing}
        ?disabled=${approveDisabled}
        @click=${() => {
          if (approveDisabled || approve === undefined) return;
          handlers.onAnswer(decision.id, approve);
        }}
      >Approve</button>
      <button
        type="button"
        class="factory-state-machine__decision-reject"
        data-option-id=${reject ?? nothing}
        ?disabled=${rejectDisabled}
        @click=${() => {
          if (rejectDisabled || reject === undefined) return;
          handlers.onAnswer(decision.id, reject);
        }}
      >Reject</button>
    </div>
  </div>`;
}

/** The opened state's inline card: its description, bounded attempts and artifacts, and any open decision. */
function renderStateDetail(
  detail: FactoryStateDetail,
  view: FactoryStateMachineView,
  handlers: FactoryStateMachineHandlers,
): TemplateResult {
  const state = detail.state;
  return html`<section id=${DETAIL_ID} class="factory-state-machine__detail" data-testid="factory-state-detail" role="region" aria-label=${`${state.label} details`}>
    <header class="factory-state-machine__detail-head">
      <h3 class="factory-state-machine__detail-title">${state.label}</h3>
      <button type="button" class="factory-state-machine__detail-close" aria-label="Close state details" @click=${() => handlers.onDetailClose()}>Close</button>
    </header>
    ${state.description ? html`<p class="factory-state-machine__description">${state.description}</p>` : nothing}
    <p class="factory-state-machine__detail-meta">${`${state.visits} visits · ${formatFactoryDuration(state.timeMs)} · ${state.tools.length} tools`}</p>
    ${state.tools.length > 0
      ? html`<ul class="factory-state-machine__tools" aria-label="Tools">${state.tools.map((tool) => html`<li class="factory-state-machine__tool">${tool}</li>`)}</ul>`
      : nothing}
    ${detail.attempts.length > 0
      ? html`<ol class="factory-state-machine__attempts" aria-label="Latest attempts">${detail.attempts.map((attempt) => html`<li class="factory-state-machine__attempt" data-attempt=${String(attempt.attempt)} data-status=${attempt.status}>${`Attempt ${attempt.attempt} · ${attempt.status}${attempt.durationMs === undefined ? "" : ` · ${formatFactoryDuration(attempt.durationMs)}`}`}</li>`)}</ol>`
      : nothing}
    ${detail.artifacts.length > 0
      ? html`<ul class="factory-state-machine__artifacts" aria-label="Artifacts">${detail.artifacts.map((artifact) => html`<li class="factory-state-machine__artifact" data-kind=${artifact.kind}>${artifact.label}</li>`)}</ul>`
      : nothing}
    ${renderDecision(detail, view, handlers)}
  </section>`;
}

/** The opened transition's inline card: its two states, label, count and the latest detail the ledger recorded. */
function renderEdgeDetail(
  model: FactoryStateMachineModel,
  edge: FactoryStateEdge,
  handlers: FactoryStateMachineHandlers,
): TemplateResult {
  const from = stateLabel(model, edge.from);
  const to = stateLabel(model, edge.to);
  return html`<section id=${DETAIL_ID} class="factory-state-machine__detail" data-testid="factory-state-detail" role="region" aria-label=${`${edge.label} transition details`}>
    <header class="factory-state-machine__detail-head">
      <h3 class="factory-state-machine__detail-title">${`${from} → ${to}`}</h3>
      <button type="button" class="factory-state-machine__detail-close" aria-label="Close state details" @click=${() => handlers.onDetailClose()}>Close</button>
    </header>
    <p class="factory-state-machine__detail-route">${`${from} → ${to}`}</p>
    <p class="factory-state-machine__detail-meta">${`${edge.label} · ${edge.count} ${edge.count === 1 ? "transition" : "transitions"}`}</p>
    ${edge.detail ? html`<p class="factory-state-machine__edge-detail">${edge.detail}</p>` : nothing}
  </section>`;
}

/** The header's status pill: the lane's own status, with the stage it is at while it works. */
function laneStatusPill(lane: FactoryLane): { label: string; tone: "accent" | "warn" | "ok" | "danger" | "muted" } {
  const stage = lane.currentStageId ? ` · ${lane.currentStageId}` : "";
  switch (lane.status) {
    case "running": return { label: `Running${stage}`, tone: "accent" };
    case "waiting_decision": return { label: `Waiting${stage}`, tone: "warn" };
    case "queued": return { label: "Queued", tone: "muted" };
    case "blocked": return { label: `Blocked${stage}`, tone: "danger" };
    case "paused": return { label: "Paused", tone: "warn" };
    case "completed": return { label: "Done", tone: "ok" };
    case "closed": return { label: "Closed", tone: "muted" };
    case "failed": return { label: "Failed", tone: "danger" };
  }
}

function renderStateCard(
  model: FactoryStateMachineModel,
  state: FactoryStateCard,
  view: FactoryStateMachineView,
  currentId: string | undefined,
  handlers: FactoryStateMachineHandlers,
): TemplateResult {
  const active = state.id === currentId;
  const selected = view.selectedStateId === state.id;
  const box = stateCardPercent(model, state);
  const classes = ["factory-state-machine__state"];
  if (active) classes.push("factory-state-machine__state--active");
  if (selected) classes.push("factory-state-machine__state--selected");
  classes.push(`factory-state-machine__state--${state.kind}`);
  const mark = state.kind === "waiting" ? "factory-state-machine__dot factory-state-machine__waiting" : state.kind === "error" ? "factory-state-machine__dot factory-state-machine__error-mark" : "factory-state-machine__dot";
  const tiles = state.tools.slice(0, 3);
  return html`<button
    type="button"
    class=${classes.join(" ")}
    data-state-id=${state.id}
    data-kind=${state.kind}
    data-active=${String(active)}
    aria-expanded=${String(selected)}
    aria-controls=${selected ? DETAIL_ID : nothing}
    style=${`left:${box.left}%;top:${box.top}%;width:${box.width}%;height:${box.height}%`}
    @click=${() => handlers.onStateClick(state.id)}
  >
    <span class="factory-state-machine__label-row">
      <span class=${mark} aria-hidden="true"></span>
      <span class="factory-state-machine__label">${state.label}</span>
      ${state.kind === "final" ? html`<span class="factory-state-machine__bullseye" aria-hidden="true"></span>` : nothing}
    </span>
    <span class="factory-state-machine__meta-row">
      <span class="factory-state-machine__meta">${`${formatFactoryDuration(state.timeMs)} · ${state.visits}×`}</span>
      <span class="factory-state-machine__tools" aria-hidden="true">${tiles.map((tool) => html`<span class="factory-state-machine__tool" data-hui-tooltip=${tool}>${tool.replace(/^factory-/u, "").slice(0, 2).toUpperCase()}</span>`)}</span>
      <span class="factory-state-machine__tool-count" aria-hidden="true">${state.tools.length === 0 ? "" : `${state.tools.length} tools`}</span>
    </span>
  </button>`;
}

/** The Agent State Machine markup: an empty message without a lane, else the edges, cards, count badges and the one
 * open detail. Pure, so a test draws it without a DOM. */
export function renderFactoryStateMachine(
  lane: FactoryLane | undefined,
  decisions: readonly FactoryDecision[],
  artifacts: readonly FactoryArtifact[],
  view: FactoryStateMachineView,
  handlers: FactoryStateMachineHandlers,
): TemplateResult {
  if (!lane) {
    return html`<div class="factory-state-machine factory-state-machine--empty" role="group" aria-label="Agent State Machine">
      <p class="factory-state-machine__empty">No lane yet.</p>
    </div>`;
  }
  const model = buildStateMachine(lane);
  const currentId = activeStateId(model, lane);
  const selectedState = model.states.find((state) => state.id === view.selectedStateId);
  const selectedEdge = selectedState ? undefined : model.edges.find((edge) => edge.id === view.selectedEdgeId);
  const detail = selectedState ? selectedStateDetail(model, selectedState.id, lane, decisions, artifacts) : undefined;
  const touched = (edge: FactoryStateEdge): boolean =>
    edge.from === currentId ||
    edge.to === currentId ||
    edge.from === selectedState?.id ||
    edge.to === selectedState?.id;
  const badges = model.edges.filter((edge) => edge.count > 0);
  const transitions = model.edges.reduce((total, edge) => total + edge.count, 0);
  const status = laneStatusPill(lane);
  const first = model.states[0];
  const firstRect = first ? stateCardRect(model, first) : undefined;
  const startY = firstRect ? firstRect.y + firstRect.height / 2 : model.height / 2;
  const startEnd = firstRect ? firstRect.x : 12;
  return html`<div
    class="factory-state-machine"
    role="group"
    aria-label="Agent State Machine"
    data-motion=${prefersReducedMotion() ? "reduced" : "full"}
    style=${`--hui-fsm-rows:${model.rows}`}
    @keydown=${handlers.onKeydown}
  >
    <header class="factory-state-machine__bar">
      <span class="factory-state-machine__bar-mark" aria-hidden="true">✦</span>
      <span class="factory-state-machine__bar-name">${lane.title}</span>
      <span class="factory-state-machine__bar-model">${lane.pipeline.name}</span>
      <span class="factory-state-machine__bar-spacer"></span>
      <span class="factory-state-machine__bar-count">${transitions} ${transitions === 1 ? "transition" : "transitions"}</span>
      <span class="factory-state-machine__bar-status" data-tone=${status.tone}>${status.label}</span>
    </header>
    <div class="factory-state-machine__board">
      <svg
        class="factory-state-machine__edges"
        viewBox=${`0 0 ${model.width} ${model.height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        ${model.edges.map((edge) => svg`<path
          class=${`factory-state-machine__edge factory-state-machine__edge--${edge.kind}${touched(edge) ? " factory-state-machine__edge--active" : ""}`}
          data-edge-id=${edge.id}
          data-kind=${edge.kind}
          d=${edgePath(model, edge)}
        ></path>`)}
        <g class="factory-state-machine__start">
          <circle cx="4" cy=${startY} r="4"></circle>
          <path d=${`M 8 ${startY} L ${startEnd} ${startY}`}></path>
        </g>
      </svg>
      ${model.states.map((state) => renderStateCard(model, state, view, currentId, handlers))}
      ${badges.map((edge) => {
        const badge = edgeBadgePercent(model, edge);
        const selected = view.selectedEdgeId === edge.id;
        return html`<button
          type="button"
          class="factory-state-machine__edge-count"
          data-edge-id=${edge.id}
          data-kind=${edge.kind}
          aria-label=${`${stateLabel(model, edge.from)} to ${stateLabel(model, edge.to)}: ${edge.label}, ${edge.count}`}
          aria-controls=${selected ? DETAIL_ID : nothing}
          aria-expanded=${String(selected)}
          style=${`left:${badge.left}%;top:${badge.top}%`}
          @click=${() => handlers.onEdgeClick(edge.id)}
        >${edge.count}×</button>`;
      })}
    </div>
    ${detail
      ? renderStateDetail(detail, view, handlers)
      : selectedEdge
        ? renderEdgeDetail(model, selectedEdge, handlers)
        : nothing}
  </div>`;
}

function escapeSelector(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(value) : value.replace(/["\\]/gu, "\\$&");
}

export class HuiFactoryStateMachine extends HuiElement {
  /** The lane whose state machine is drawn; undefined draws the empty message. */
  @property({ attribute: false }) lane: FactoryLane | undefined = undefined;
  /** The decisions the diagram may answer inline: the open decision for the lane is shown on its state. */
  @property({ attribute: false }) decisions: readonly FactoryDecision[] = [];
  /** The artifacts the opened state lists, capped when drawn. */
  @property({ attribute: false }) artifacts: readonly FactoryArtifact[] = [];
  /** The decision currently being answered: its inline Approve and Reject are disabled while it is in flight. */
  @property({ attribute: false }) busyDecisionId = "";
  /** The app's answer handler; an inline Approve/Reject calls it with the decision and derived option id. */
  @property({ attribute: false }) onAnswer?: (decisionId: string, optionId: string) => void;
  @state() private selectedStateId: string | undefined = undefined;
  @state() private selectedEdgeId: string | undefined = undefined;
  /** The selector of the control the next update moves the focus to. */
  #focusSelector: string | undefined;
  /** The opened detail is below the board: the next update brings it into view, so a tap never opens a card off-screen. */
  #revealDetail = false;
  /** The selector of the card or badge that opened the detail, which closing gives the focus back to. */
  #triggerSelector: string | undefined;

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (!changed.has("lane")) return;
    const model = this.lane ? buildStateMachine(this.lane) : undefined;
    if (this.selectedStateId !== undefined && !model?.states.some((state) => state.id === this.selectedStateId)) {
      this.selectedStateId = undefined;
      this.#triggerSelector = undefined;
    }
    if (this.selectedEdgeId !== undefined && !model?.edges.some((edge) => edge.id === this.selectedEdgeId)) {
      this.selectedEdgeId = undefined;
      this.#triggerSelector = undefined;
    }
  }

  protected override updated(): void {
    if (this.#revealDetail) {
      this.#revealDetail = false;
      this.querySelector<HTMLElement>("[data-testid=factory-state-detail]")?.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    }
    const selector = this.#focusSelector;
    this.#focusSelector = undefined;
    if (selector) this.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  }

  #toggleState(stateId: string): void {
    if (this.selectedStateId === stateId) {
      this.#closeDetail(true);
      return;
    }
    this.selectedStateId = stateId;
    this.selectedEdgeId = undefined;
    this.#revealDetail = true;
    this.#triggerSelector = `[data-state-id="${escapeSelector(stateId)}"]`;
    this.#focusSelector = ".factory-state-machine__detail-close";
  }

  #toggleEdge(edgeId: string): void {
    if (this.selectedEdgeId === edgeId) {
      this.#closeDetail(true);
      return;
    }
    this.selectedEdgeId = edgeId;
    this.selectedStateId = undefined;
    this.#revealDetail = true;
    this.#triggerSelector = `.factory-state-machine__edge-count[data-edge-id="${escapeSelector(edgeId)}"]`;
    this.#focusSelector = ".factory-state-machine__detail-close";
  }

  /** Close the open detail and, when asked, hand the focus back to the control that opened it. */
  #closeDetail(returnFocus: boolean): void {
    if (this.selectedStateId === undefined && this.selectedEdgeId === undefined) return;
    const trigger = this.#triggerSelector;
    this.selectedStateId = undefined;
    this.selectedEdgeId = undefined;
    this.#triggerSelector = undefined;
    if (!returnFocus || trigger === undefined) return;
    queueMicrotask(() => this.querySelector<HTMLElement>(trigger)?.focus({ preventScroll: true }));
  }

  #onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || (this.selectedStateId === undefined && this.selectedEdgeId === undefined)) return;
    event.preventDefault();
    event.stopPropagation();
    this.#closeDetail(true);
  };

  #answer(decisionId: string, optionId: string): void {
    if (!decisionId || !optionId) return;
    this.onAnswer?.(decisionId, optionId);
  }

  override render(): TemplateResult {
    return renderFactoryStateMachine(
      this.lane,
      this.decisions,
      this.artifacts,
      { selectedStateId: this.selectedStateId, selectedEdgeId: this.selectedEdgeId, busyDecisionId: this.busyDecisionId },
      {
        onStateClick: (stateId) => this.#toggleState(stateId),
        onEdgeClick: (edgeId) => this.#toggleEdge(edgeId),
        onDetailClose: () => this.#closeDetail(true),
        onAnswer: (decisionId, optionId) => this.#answer(decisionId, optionId),
        onKeydown: this.#onKeydown,
      },
    );
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-factory-state-machine")) {
  customElements.define("hui-factory-state-machine", HuiFactoryStateMachine);
}

declare global {
  interface HTMLElementTagNameMap {
    "hui-factory-state-machine": HuiFactoryStateMachine;
  }
}
