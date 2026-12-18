/**
 * `<hui-factory-agent-lanes>`: the Lane Detail's Agent Lanes timeline, a Lit port of affectUI's Agent Lanes. One lane
 * per agent (the Lane Leader and each stage that ran), one timed block per stage attempt laid out over a live window
 * (`startedAt` → `endedAt`, or reaching "now" while the attempt runs or waits), curved hand-offs from a settled block
 * to the agent it passed to, a "Needs you" count announced politely, and the decision's Approve and Reject right on the
 * waiting block. All placement, wording and window widening come from `lib/factory/agent-lanes.ts`; the element owns
 * only the clock, what the operator opened, the focus it gives back and the `onAnswer` callback.
 */
import { html, nothing, svg, type PropertyValues, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import type { FactoryDecision, FactoryLane } from "../api/schema/factory.ts";
import { HuiElement } from "../lit/hui-element.ts";
import {
  agentStatusLabel,
  buildAgentLanes,
  formatSpan,
  handoffGeometry,
  laneWindowTicks,
  taskBlockBox,
  taskStatusLabel,
  taskTimeLabel,
  type AgentLaneAgent,
  type AgentLaneTask,
  type FactoryAgentLanesModel,
} from "../lib/factory/agent-lanes.ts";
import { formatFactoryDuration } from "../lib/factory/state-machine-model.ts";
import { prefersReducedMotion } from "../lib/motion.ts";

/** What the element's own state adds to the lane it draws. */
export type FactoryAgentLanesView = {
  /** The reading clock the blocks and ticks sit against. */
  now: number;
  /** The block whose detail or decision is open. */
  openTaskId?: string | undefined;
  /** The decision being answered: its controls rest until the gateway answers. */
  busyDecisionId?: string | undefined;
};

/** The interactions the timeline reports back to its owner. */
export type FactoryAgentLanesHandlers = {
  onToggleTask: (taskId: string) => void;
  onCloseTask: () => void;
  onAnswer: (decisionId: string, optionId: string) => void;
  onKeydown: (event: KeyboardEvent) => void;
};

const DETAIL_ID = "factory-agent-lanes-detail";
const CLOCK_MS = 1_000;

/** The curve a settled block's hand-off draws, in the timeline's logical box (x 0..100, y rows). */
function renderHandoffs(model: FactoryAgentLanesModel, now: number): TemplateResult | typeof nothing {
  const paths = model.tasks
    .map((task) => ({ task, geometry: handoffGeometry(model, task, now) }))
    .flatMap(({ task, geometry }) => (geometry ? [{ task, geometry }] : []));
  if (paths.length === 0) return nothing;
  return html`<svg class="factory-agent-lanes__handoffs" data-testid="factory-agent-handoffs" viewBox=${`0 0 100 ${Math.max(1, model.agents.length)}`}
    preserveAspectRatio="none" aria-hidden="true">
    ${paths.map(({ task, geometry }) => svg`<path
      class="factory-agent-lanes__handoff"
      data-testid="factory-agent-handoff"
      data-handoff-from=${task.id}
      data-handoff-to=${task.handoffTo}
      d=${geometry.path}
    ></path>`)}
  </svg>`;
}

/** One block: a button naming its agent, task, state and time, positioned by its start and end. */
function renderBlock(
  model: FactoryAgentLanesModel,
  agent: AgentLaneAgent,
  task: AgentLaneTask,
  view: FactoryAgentLanesView,
  handlers: FactoryAgentLanesHandlers,
): TemplateResult {
  const box = taskBlockBox(model, task, view.now);
  const open = view.openTaskId === task.id;
  const range = taskTimeLabel(task, view.now);
  const waiting = task.status === "waiting";
  return html`<li class="factory-agent-lanes__slot">
    <button
      type="button"
      class="factory-agent-lanes__block"
      data-task-id=${task.id}
      data-agent-id=${agent.id}
      data-status=${task.status}
      data-open=${String(open)}
      aria-label=${`${agent.name}, ${task.title}, ${taskStatusLabel(task.status)}, ${range}`}
      aria-expanded=${waiting ? String(open) : nothing}
      aria-controls=${open ? DETAIL_ID : nothing}
      style=${`left:${box.left}%;width:${box.width}%`}
      @click=${() => handlers.onToggleTask(task.id)}
    ><span class="factory-agent-lanes__block-text">${task.title}</span>${waiting
      ? html`<span class="factory-agent-lanes__block-flag" aria-hidden="true">▲ <span>Needs you</span></span>`
      : nothing}</button>
  </li>`;
}

/** One agent's lane: its names column and its track of blocks. */
function renderLane(
  model: FactoryAgentLanesModel,
  agent: AgentLaneAgent,
  view: FactoryAgentLanesView,
  handlers: FactoryAgentLanesHandlers,
): TemplateResult {
  const tasks = model.tasks.filter((task) => task.agentId === agent.id);
  return html`<div class="factory-agent-lanes__lane" data-agent-id=${agent.id} data-status=${agent.status}>
    <div class="factory-agent-lanes__agent">
      <span class="factory-agent-lanes__avatar" aria-hidden="true">${agent.initials}</span>
      <span class="factory-agent-lanes__names">
        <span class="factory-agent-lanes__name">${agent.name}</span>
        ${agent.model ? html`<span class="factory-agent-lanes__model">${agent.model}</span>` : nothing}
      </span>
      <span class="factory-agent-lanes__tag" data-tone=${agent.status}>${agentStatusLabel(agent.status)}</span>
    </div>
    <ul class="factory-agent-lanes__track" role="list" aria-label=${agent.name}>
      ${tasks.map((task) => renderBlock(model, agent, task, view, handlers))}
    </ul>
  </div>`;
}

/** The opened block's detail: what the attempt did, where it handed off, and the decision it waits on. */
function renderTaskDetail(
  model: FactoryAgentLanesModel,
  task: AgentLaneTask,
  view: FactoryAgentLanesView,
  handlers: FactoryAgentLanesHandlers,
): TemplateResult {
  const agent = model.agents.find((candidate) => candidate.id === task.agentId);
  const target = task.handoffTo ? model.agents.find((candidate) => candidate.id === task.handoffTo) : undefined;
  const decision = task.decision;
  const busy = decision !== undefined && view.busyDecisionId === decision.id;
  const approve = task.approveOptionId;
  const reject = task.rejectOptionId;
  return html`<section id=${DETAIL_ID} class="factory-agent-lanes__detail" data-testid="factory-agent-lane-detail"
    role="dialog" aria-label=${`${task.title} details`}>
    <header class="factory-agent-lanes__detail-head">
      <h5 class="factory-agent-lanes__detail-title">${task.title}</h5>
      <span class="factory-agent-lanes__detail-status" data-status=${task.status}>${taskStatusLabel(task.status)}</span>
      <button type="button" class="factory-agent-lanes__detail-close" aria-label="Close task details" @click=${() => handlers.onCloseTask()}>Close</button>
    </header>
    <p class="factory-agent-lanes__detail-meta">${agent ? `${agent.name} · ` : ""}${taskTimeLabel(task, view.now)}${task.end === undefined ? "" : ` · ${formatFactoryDuration(Math.max(0, task.end - task.start))}`}</p>
    ${task.summary ? html`<p class="factory-agent-lanes__detail-summary">${task.summary}</p>` : nothing}
    ${task.tools.length ? html`<ul class="factory-agent-lanes__detail-tools" aria-label="Tools used">${task.tools.map((tool) => html`<li>${tool}</li>`)}</ul>` : nothing}
    ${target ? html`<p class="factory-agent-lanes__detail-handoff">Hands off to ${target.name}</p>` : nothing}
    ${decision
      ? html`<div class="factory-agent-lanes__decision" data-decision-id=${decision.id}>
          <p class="factory-agent-lanes__decision-headline">${decision.impact.headline}</p>
          <p class="factory-agent-lanes__decision-impact">${decision.impact.detail}</p>
          ${decision.recommendation ? html`<p class="factory-agent-lanes__decision-recommendation">${decision.recommendation}</p>` : nothing}
          <div class="factory-agent-lanes__decision-actions">
            <button type="button" class="factory-agent-lanes__decision-approve" data-option-id=${approve ?? nothing}
              ?disabled=${busy || approve === undefined}
              @click=${() => { if (!busy && approve !== undefined) handlers.onAnswer(decision.id, approve); }}>Approve</button>
            <button type="button" class="factory-agent-lanes__decision-reject" data-option-id=${reject ?? nothing}
              ?disabled=${busy || reject === undefined}
              @click=${() => { if (!busy && reject !== undefined) handlers.onAnswer(decision.id, reject); }}>Reject</button>
          </div>
        </div>`
      : nothing}
  </section>`;
}

/** The Agent Lanes markup: the bar, the lanes, their hand-offs, the window ticks and the one open detail. Pure. */
export function renderFactoryAgentLanes(
  lane: FactoryLane | undefined,
  decisions: readonly FactoryDecision[],
  view: FactoryAgentLanesView,
  handlers: FactoryAgentLanesHandlers,
): TemplateResult {
  if (!lane) {
    return html`<div class="factory-agent-lanes factory-agent-lanes--empty" role="group" aria-label="Agent Lanes timeline">
      <p class="factory-agent-lanes__empty">No lane yet.</p>
    </div>`;
  }
  const model = buildAgentLanes(lane, decisions, view.now);
  if (model.agents.length === 0 || model.tasks.length === 0) {
    return html`<div class="factory-agent-lanes factory-agent-lanes--empty" role="group" aria-label="Agent Lanes timeline">
      <p class="factory-agent-lanes__empty">No attempt has started yet.</p>
    </div>`;
  }
  const openTask = model.tasks.find((task) => task.id === view.openTaskId);
  const ticks = laneWindowTicks(model);
  const running = model.tasks.filter((task) => task.status === "running").length;
  return html`<div class="factory-agent-lanes" role="group" aria-label="Agent Lanes timeline"
    data-motion=${prefersReducedMotion() ? "reduced" : "full"}
    @keydown=${handlers.onKeydown}>
    <header class="factory-agent-lanes__bar">
      <span class="factory-agent-lanes__bar-mark" aria-hidden="true">✦</span>
      <h4 class="factory-agent-lanes__title">Agents</h4>
      <span class="factory-agent-lanes__run" data-count=${String(running)}><span class="factory-agent-lanes__run-dot" aria-hidden="true"></span>${`${running} running`}</span>
      <span class="factory-agent-lanes__needs" role="status" aria-live="polite" data-needs=${String(model.needsYou)}><span class="factory-agent-lanes__needs-dot" aria-hidden="true"></span>${`${model.needsYou} needs you`}</span>
      <span class="factory-agent-lanes__bar-spacer"></span>
      <span class="factory-agent-lanes__span">${`Last ${formatSpan(model.span)}`}</span>
    </header>
    <div class="factory-agent-lanes__board" style=${`--hui-lanes-rows:${model.agents.length}`}>
      <div class="factory-agent-lanes__axis" aria-hidden="true">
        <span class="factory-agent-lanes__axis-spacer"></span>
        <span class="factory-agent-lanes__ticks">
          ${ticks.map((tick) => html`<span class="factory-agent-lanes__tick" data-now=${String(tick.label === "now")} style=${`left:${tick.percent}%`}>${tick.label === "now" ? "now" : `-${tick.label}`}</span>`)}
        </span>
      </div>
      ${renderHandoffs(model, view.now)}
      ${model.agents.map((agent) => renderLane(model, agent, view, handlers))}
    </div>
    ${openTask ? renderTaskDetail(model, openTask, view, handlers) : nothing}
  </div>`;
}

function escapeSelector(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(value) : value.replace(/["\\]/gu, "\\$&");
}

export class HuiFactoryAgentLanes extends HuiElement {
  /** The lane whose attempts are drawn; undefined draws the empty message. */
  @property({ attribute: false }) lane: FactoryLane | undefined = undefined;
  /** The decisions a waiting block may answer: the lane's open card for that stage. */
  @property({ attribute: false }) decisions: readonly FactoryDecision[] = [];
  /** The decision being answered: its Approve and Reject rest while the request is in flight. */
  @property({ attribute: false }) busyDecisionId = "";
  /** The answer handler: a waiting block's Approve or Reject calls it with the card and derived option id. */
  @property({ attribute: false }) onAnswer?: (decisionId: string, optionId: string) => void;
  /** The reading clock; defaults to this page's own and ticks once a second while anything runs or waits. */
  @property({ attribute: false }) now: number = Date.now();
  @state() private openTaskId: string | undefined = undefined;
  /** What had focus before the detail opened, so closing gives it back to the block that opened it. */
  #triggerSelector: string | undefined;
  /** Moves the focus to the opened decision's Approve (or the detail's close control). */
  #focusSelector: string | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    this.now = Date.now();
    this.#syncClock();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#stopClock();
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("lane")) {
      const model = this.lane ? buildAgentLanes(this.lane, this.decisions, this.now) : undefined;
      if (this.openTaskId !== undefined && !model?.tasks.some((task) => task.id === this.openTaskId)) {
        this.openTaskId = undefined;
        this.#triggerSelector = undefined;
      }
      this.#syncClock();
    }
  }

  protected override updated(): void {
    const selector = this.#focusSelector;
    this.#focusSelector = undefined;
    if (selector) this.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  }

  /** The lane's live state: a clock runs only while some attempt runs or waits, so an idle lane redraws for nothing. */
  #syncClock(): void {
    const live = Boolean(this.lane?.stageRuns?.some((run) => run.status === "running" || run.status === "waiting_decision"));
    if (live && this.#timer === undefined) {
      this.#timer = setInterval(() => {
        if (!this.lane?.stageRuns?.some((run) => run.status === "running" || run.status === "waiting_decision")) {
          this.#stopClock();
          return;
        }
        this.now = Date.now();
      }, CLOCK_MS);
    } else if (!live) {
      this.#stopClock();
    }
  }

  #stopClock(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  #toggleTask(taskId: string): void {
    if (this.openTaskId === taskId) {
      this.#closeTask();
      return;
    }
    this.openTaskId = taskId;
    this.#triggerSelector = `.factory-agent-lanes__block[data-task-id="${escapeSelector(taskId)}"]`;
    const task = this.lane ? buildAgentLanes(this.lane, this.decisions, this.now).tasks.find((candidate) => candidate.id === taskId) : undefined;
    this.#focusSelector = task?.decision && (task.approveOptionId ?? task.rejectOptionId) !== undefined
      ? ".factory-agent-lanes__decision-approve"
      : ".factory-agent-lanes__detail-close";
  }

  /** Closes the open detail and hands the focus back to the block that opened it. */
  #closeTask(): void {
    if (this.openTaskId === undefined) return;
    const trigger = this.#triggerSelector;
    this.openTaskId = undefined;
    this.#triggerSelector = undefined;
    if (trigger !== undefined) queueMicrotask(() => this.querySelector<HTMLElement>(trigger)?.focus({ preventScroll: true }));
  }

  #onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || this.openTaskId === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    this.#closeTask();
  };

  override render(): TemplateResult {
    return renderFactoryAgentLanes(
      this.lane,
      this.decisions,
      { now: this.now, openTaskId: this.openTaskId, busyDecisionId: this.busyDecisionId },
      {
        onToggleTask: (taskId) => this.#toggleTask(taskId),
        onCloseTask: () => this.#closeTask(),
        onAnswer: (decisionId, optionId) => { if (decisionId && optionId) this.onAnswer?.(decisionId, optionId); },
        onKeydown: this.#onKeydown,
      },
    );
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-factory-agent-lanes")) {
  customElements.define("hui-factory-agent-lanes", HuiFactoryAgentLanes);
}

declare global {
  interface HTMLElementTagNameMap {
    "hui-factory-agent-lanes": HuiFactoryAgentLanes;
  }
}
