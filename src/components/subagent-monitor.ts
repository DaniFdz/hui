/**
 * `<hui-subagent-monitor>`: one helper's Agent Monitor card in the Run status popover's Helpers section — a face
 * (the provider mark or the title initial), name, role line, cost and state pill over a lane that says what the child is doing now (or how it ended), a
 * proportional strip of its tool calls, its finished steps newest first, an inline details panel for the step the
 * operator opened, and Open as the one way into the child's own transcript. Folding leaves a bar of the name, its
 * distinct marks and its state. A finished step opens from its row and a running one from the lane itself, so the
 * card's every step is reachable from the keyboard as well as from the strip. Every value comes from
 * `lib/subagent-monitor.ts`; the card owns only what the operator opened, and `renderSubagentMonitor` is pure so the
 * markup can be read without a DOM.
 */
import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import type { SubagentTaskView } from "../api/schema/session-events.ts";
import { HuiElement } from "../lit/hui-element.ts";
import { huiIcons, icons } from "../lib/icons.ts";
import { renderProviderBrandIcon } from "../lib/provider-icons.ts";
import { monitorState, subagentMonitor, type MonitorStep, type MonitorWell, type SubagentMonitorModel } from "../lib/subagent-monitor.ts";
import { QUESTION_GLYPH, THINK_GLYPH } from "../lib/tool-marks.ts";

/** The lane tiles that are not a step's own mark. A step lane draws the mark of the call it is running. */
const LANE_GLYPHS: Record<Exclude<MonitorWell["tile"], "step">, TemplateResult> = {
  think: THINK_GLYPH,
  waiting: QUESTION_GLYPH,
  finished: icons.check,
  failed: huiIcons.flag,
  cancelled: icons.circleX,
  queued: icons.circle,
};

/** Connected cards whose child is still working share one one-second clock; a settled card holds no timer of its own. */
const liveCards = new Set<HuiSubagentMonitor>();
let liveClock: number | undefined;
function syncCardClock(card: HuiSubagentMonitor, live: boolean): void {
  if (live) liveCards.add(card);
  else liveCards.delete(card);
  if (typeof window === "undefined") return;
  if (liveCards.size > 0 && liveClock === undefined) {
    liveClock = window.setInterval(() => { for (const each of liveCards) each.tick(); }, 1000);
  } else if (liveCards.size === 0 && liveClock !== undefined) {
    window.clearInterval(liveClock);
    liveClock = undefined;
  }
}

/** What the operator has opened or is pointing at: the rest of the card is the model's. */
export type SubagentMonitorState = {
  folded: boolean;
  /** The step whose details are open, if any. */
  openStepId: string | undefined;
  /** The step a strip segment or row is pointing at: its sibling highlights too. */
  hotId: string | undefined;
};

export type SubagentMonitorHandlers = {
  /** Fold or unfold the card; a folded bar expands, an expanded header folds. */
  onFold: (folded: boolean) => void;
  /** Open one step's details, or close the open one with `undefined`. */
  onStepToggle: (stepId: string | undefined) => void;
  /** Close the details panel from Escape, giving the focus back to the step's own control. */
  onStepEscape: () => void;
  /** Highlight a step (or none) as the pointer moves across the strip or the rows. */
  onStepHot: (stepId: string | undefined) => void;
  /** Move the keyboard between the finished rows. */
  onStepKey: (event: KeyboardEvent) => void;
  /** Leave the popover and open the child's transcript. */
  onOpenChild: () => void;
};

function renderLaneTile(well: MonitorWell): TemplateResult {
  if (well.tile === "step" && well.step) return well.step.glyph.glyph;
  return LANE_GLYPHS[well.tile as Exclude<MonitorWell["tile"], "step">];
}

/** A CLI's brand tint, when the mark has one: the tile's ink is the mark's own colour. */
function markStyle(glyph: { color?: string }): string | typeof nothing {
  return glyph.color ? `--tool-mark:${glyph.color}` : nothing;
}

/** The face tile: the child's provider mark when the runtime names one, else its title initial. */
function renderFace(model: SubagentMonitorModel): TemplateResult {
  const mark = model.provider ? renderProviderBrandIcon(model.provider, "hui-subagent-monitor__provider-icon", false) : nothing;
  return html`<span class="hui-subagent-monitor__face${mark === nothing ? "" : " hui-subagent-monitor__face--provider"}" aria-hidden="true">${mark === nothing ? model.initial : mark}</span>`;
}

/** The lane under the header: what the child is doing, what it just finished, or why it stopped. A running step's
 * tile and label are one button, so the step the strip opens on a press also opens on Enter or Space. */
function renderWell(model: SubagentMonitorModel, view: SubagentMonitorState, handlers: SubagentMonitorHandlers): TemplateResult {
  const well = model.well;
  const step = well.tile === "step" ? well.step : undefined;
  const open = step !== undefined && view.openStepId === step.id;
  const tile = html`<span class="hui-subagent-monitor__tile hui-subagent-monitor__tile--well" aria-hidden="true" style=${step ? markStyle(step.glyph) : nothing}>${renderLaneTile(well)}</span>`;
  const copy = html`<span class="hui-subagent-monitor__well-copy">
      <span class="hui-subagent-monitor__well-label" data-live=${String(well.live)}>${well.label}</span>
      ${well.note ? html`<span class="hui-subagent-monitor__well-note">${well.note}</span>` : nothing}
    </span>`;
  return html`<div class="hui-subagent-monitor__well" data-tile=${well.tile} data-status=${model.state} data-live=${String(well.live)}>
    ${step
      ? html`<button
          type="button"
          class="hui-subagent-monitor__well-btn"
          data-step-id=${step.id}
          aria-label=${step.rowLabel}
          aria-expanded=${String(open)}
          @click=${() => handlers.onStepToggle(open ? undefined : step.id)}
        >${tile}${copy}</button>`
      : html`${tile}${copy}`}
    ${well.clock ? html`<span class="hui-subagent-monitor__clock">${well.clock}</span>` : nothing}
  </div>`;
}

/** The time strip: one segment per call, proportional to how long it took and coloured by the kind of call it was,
 * like the chat activity trail's mini step bar. Its own name reads the steps out. */
function renderStrip(model: SubagentMonitorModel, view: SubagentMonitorState, handlers: SubagentMonitorHandlers): TemplateResult | typeof nothing {
  const strip = model.strip;
  if (!strip) return nothing;
  return html`<div class="hui-subagent-monitor__strip" role="img" aria-label=${strip.label}>
    ${strip.segments.map((segment) => html`<span
      class="hui-subagent-monitor__seg"
      aria-hidden="true"
      data-step-id=${segment.id}
      data-kind=${segment.kind}
      data-state=${segment.state}
      data-hot=${String(view.hotId === segment.id)}
      style=${`flex-grow:${segment.weight}`}
      @pointerenter=${() => handlers.onStepHot(segment.id)}
      @pointerleave=${() => handlers.onStepHot(undefined)}
      @click=${() => handlers.onStepToggle(view.openStepId === segment.id ? undefined : segment.id)}
    ></span>`)}
  </div>`;
}

/** One row per finished or failed call, newest first; the list scrolls and takes focus once it holds more than three. */
function renderRows(model: SubagentMonitorModel, view: SubagentMonitorState, handlers: SubagentMonitorHandlers): TemplateResult | typeof nothing {
  if (model.rows.length === 0) return nothing;
  const scroll = model.stepsScroll;
  return html`<ol
    class=${scroll ? "hui-subagent-monitor__steps hui-subagent-monitor__steps--scroll" : "hui-subagent-monitor__steps"}
    aria-label=${scroll ? "Finished steps" : nothing}
    tabindex=${scroll ? "0" : nothing}
    @keydown=${handlers.onStepKey}
  >${model.rows.map((step) => {
    const open = view.openStepId === step.id;
    return html`<li class="hui-subagent-monitor__step">
      <button
        type="button"
        class="hui-subagent-monitor__step-btn"
        data-step-id=${step.id}
        data-step-row=${step.id}
        data-state=${step.state}
        data-hot=${String(view.hotId === step.id)}
        data-open=${String(open)}
        aria-label=${step.rowLabel}
        aria-expanded=${String(open)}
        @pointerenter=${() => handlers.onStepHot(step.id)}
        @pointerleave=${() => handlers.onStepHot(undefined)}
        @click=${() => handlers.onStepToggle(open ? undefined : step.id)}
      >
        <span class="hui-subagent-monitor__tile hui-subagent-monitor__tile--row" aria-hidden="true" style=${markStyle(step.glyph)}>${step.glyph.glyph}</span>
        <span class="hui-subagent-monitor__step-label">${step.label}</span>
        <span class="hui-subagent-monitor__step-time" data-state=${step.state}>${step.timeText}</span>
      </button>
    </li>`;
  })}</ol>`;
}

/** The open step's own panel: its tool, its facts, what it touched and what it printed. */
function renderDetails(step: MonitorStep, handlers: SubagentMonitorHandlers): TemplateResult {
  return html`<div
    class="hui-subagent-monitor__details"
    role="dialog"
    aria-label=${step.label}
  >
    <div class="hui-subagent-monitor__details-head">
      <span class="hui-subagent-monitor__tile hui-subagent-monitor__tile--row" aria-hidden="true" style=${markStyle(step.glyph)}>${step.glyph.glyph}</span>
      <span class="hui-subagent-monitor__details-label">${step.label}</span>
      <span class="hui-subagent-monitor__details-tool">${step.tool}</span>
      <button type="button" class="hui-subagent-monitor__details-close" aria-label=${step.closeLabel} @click=${() => handlers.onStepToggle(undefined)}>${icons.close}</button>
    </div>
    <dl class="hui-subagent-monitor__facts">${step.facts.map((fact) => html`<div class="hui-subagent-monitor__fact"><dt>${fact.label}</dt><dd>${fact.value}</dd></div>`)}</dl>
    ${step.detail ? html`<p class="hui-subagent-monitor__detail">${step.detail}</p>` : nothing}
    ${step.output ? html`<code class="hui-subagent-monitor__output">${step.output}</code>` : nothing}
  </div>`;
}

/** The expanded card: header, lane, strip, finished rows, the open step's panel and the footer. */
function renderExpanded(model: SubagentMonitorModel, view: SubagentMonitorState, handlers: SubagentMonitorHandlers): TemplateResult {
  const openStep = view.openStepId === undefined ? undefined : model.steps.find((step) => step.id === view.openStepId);
  return html`<section class="hui-subagent-monitor" role="region" aria-label=${model.regionLabel} data-status=${model.state} data-live=${String(model.live)}
    @keydown=${(event: KeyboardEvent) => {
      if (event.key !== "Escape" || view.openStepId === undefined) return;
      event.preventDefault();
      // The popover closes on Escape too: closing one step's details must not close the whole panel.
      event.stopPropagation();
      handlers.onStepEscape();
    }}>
    <header class="hui-subagent-monitor__head">
      ${renderFace(model)}
      <span class="hui-subagent-monitor__ident">
        <span class="hui-subagent-monitor__name">${model.title}</span>
        <span class="hui-subagent-monitor__role">${model.role}</span>
      </span>
      ${model.cost ? html`<span class="hui-subagent-monitor__cost" data-live=${String(model.live)}>${model.cost}</span>` : nothing}
      <span class="hui-subagent-monitor__pill" data-status=${model.state}><span class="hui-subagent-monitor__pill-dot" aria-hidden="true"></span>${model.stateLabel}</span>
      <button type="button" class="hui-subagent-monitor__fold" aria-label=${`Fold helper ${model.title}`} aria-expanded="true" @click=${() => handlers.onFold(true)}>${icons.chevronUp}</button>
    </header>
    ${renderWell(model, view, handlers)}
    ${renderStrip(model, view, handlers)}
    ${renderRows(model, view, handlers)}
    ${openStep ? renderDetails(openStep, handlers) : nothing}
    <footer class="hui-subagent-monitor__foot">
      ${model.stepCount ? html`<span class="hui-subagent-monitor__count">${model.stepCount}</span>` : nothing}
      <button type="button" class="hui-subagent-monitor__open" aria-label=${model.openLabel} @click=${() => handlers.onOpenChild()}>
        Open<span class="hui-subagent-monitor__open-arrow" aria-hidden="true">${icons.chevron}</span>
      </button>
    </footer>
  </section>`;
}

/** The folded card: one bar of the name, its distinct marks and its state, opening the card again. */
function renderFolded(model: SubagentMonitorModel, handlers: SubagentMonitorHandlers): TemplateResult {
  return html`<button
    type="button"
    class="hui-subagent-monitor__bar"
    aria-expanded="false"
    aria-label=${model.foldedLabel}
    data-status=${model.state}
    data-live=${String(model.live)}
    @click=${() => handlers.onFold(false)}
  >
    ${renderFace(model)}
    <span class="hui-subagent-monitor__name">${model.title}</span>
    ${model.marks.length > 0
      ? html`<span class="hui-subagent-monitor__marks" aria-hidden="true">${model.marks.map((mark) => html`<span class="hui-subagent-monitor__mark" data-mark=${mark.key} data-hui-tooltip=${mark.tip} style=${markStyle(mark.glyph)}>${mark.glyph.glyph}</span>`)}${model.extraMarks > 0 ? html`<span class="hui-subagent-monitor__mark hui-subagent-monitor__mark--more">+${model.extraMarks}</span>` : nothing}</span>`
      : nothing}
    <span class="hui-subagent-monitor__bar-state">
      ${model.clock ? html`<span class="hui-subagent-monitor__clock">${model.clock}</span>` : nothing}
      <span class="hui-subagent-monitor__pill" data-status=${model.state}><span class="hui-subagent-monitor__pill-dot" aria-hidden="true"></span>${model.stateLabel}</span>
    </span>
    <span class="hui-subagent-monitor__bar-chevron" aria-hidden="true">${icons.chevronDown}</span>
  </button>`;
}

/** One helper's card, folded or expanded, drawn from its model and the operator's own open state. */
export function renderSubagentMonitor(model: SubagentMonitorModel, view: SubagentMonitorState, handlers: SubagentMonitorHandlers): TemplateResult {
  return view.folded ? renderFolded(model, handlers) : renderExpanded(model, view, handlers);
}

@customElement("hui-subagent-monitor")
export class HuiSubagentMonitor extends HuiElement {
  @property({ attribute: false }) task!: SubagentTaskView;
  /** The moment the card reads its clocks at: the app redraws a live helper's card, so the lane's clock ticks. */
  @property({ type: Number }) now = Date.now();
  /** Whether the card starts folded, read only when the task's session changes: a redraw never folds a card back. */
  @property({ attribute: false }) startFolded = false;
  @property({ attribute: false }) onOpen?: (sessionId: string) => void;
  @state() private folded = false;
  @state() private openStepId: string | undefined;
  @state() private hotId: string | undefined;
  /** The selector of the control the next update puts the focus on. */
  #focusSelector: string | undefined;
  /** The step whose own control the next update gives the focus back to: its row first, its lane button else. */
  #focusStepId: string | undefined;
  /** The timer and pointer-up listener that hand an outside press's focus back once the browser's own press default has run. */
  #focusTimer: number | undefined;
  #focusOnPressUp: ((event: Event) => void) | undefined;
  #outsideListening = false;

  protected override willUpdate(changed: PropertyValues<this>) {
    if (!changed.has("task")) return;
    const previous = changed.get("task") as SubagentTaskView | undefined;
    if (previous && previous.sessionId === this.task?.sessionId) {
      // A step the server dropped past its cap cannot keep its details open. Read the model's own ids: duplicates
      // get stable suffixes there, and the panel keys off those.
      if (this.openStepId !== undefined && !(this.task ? subagentMonitor(this.task, this.now).steps : []).some((step) => step.id === this.openStepId)) {
        this.openStepId = undefined;
        this.#focusStepId = undefined;
        this.#cancelFocusRestore();
      }
      return;
    }
    // Another helper took this card's slot: its own fold state, its open step and its highlight start over.
    this.folded = this.startFolded;
    this.openStepId = undefined;
    this.hotId = undefined;
    this.#focusSelector = undefined;
    this.#focusStepId = undefined;
    this.#cancelFocusRestore();
  }

  protected override updated(): void {
    const selector = this.#focusSelector;
    const stepId = this.#focusStepId;
    this.#focusSelector = undefined;
    this.#focusStepId = undefined;
    if (selector) this.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
    else if (stepId) this.#focusStepControl(stepId);
    this.#syncOutsideListener();
    this.#syncClock();
  }

  /** Gives the keyboard back to the control that owns the step that was open: its finished row when it has one, the
   * lane button while it is still running, and the fold button for a step the card no longer draws. */
  #focusStepControl(stepId: string): void {
    const escaped = this.#escape(stepId);
    const target = this.querySelector<HTMLElement>(`[data-step-row="${escaped}"]`)
      ?? this.querySelector<HTMLElement>(`.hui-subagent-monitor__well-btn[data-step-id="${escaped}"]`)
      ?? this.querySelector<HTMLElement>(".hui-subagent-monitor__fold");
    target?.focus({ preventScroll: true });
  }

  override connectedCallback() {
    super.connectedCallback();
    this.#syncClock();
  }

  override disconnectedCallback() {
    if (this.#outsideListening) {
      document.removeEventListener("pointerdown", this.#onOutsidePointer, true);
      this.#outsideListening = false;
    }
    this.#cancelFocusRestore();
    syncCardClock(this, false);
    super.disconnectedCallback();
  }

  /** One tick of the shared clock: a live card re-reads the moment it draws its clocks at. A card behind a closed
   * disclosure, under `display: none` or overlaid by a closed popover draws nothing, so it skips the redraw until it
   * is on screen again. */
  tick(): void {
    if (this.isConnected && this.#drawn()) this.now = Date.now();
  }

  /** Whether the card is on screen at all. Chromium answers BODY as the offsetParent of a card inside a closed
   * `<details>`, so the disclosure is checked first; `checkVisibility` then covers a hidden ancestor and an offscreen
   * `content-visibility: auto` box, where the browser has it. */
  #drawn(): boolean {
    if (this.closest("details:not([open])") !== null) return false;
    if (typeof this.checkVisibility === "function" && !this.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true })) return false;
    return this.offsetParent !== null;
  }

  /** Only a running or waiting child has a clock to tick; a queued or settled card holds no timer. */
  #syncClock(): void {
    const state = this.task ? monitorState(this.task) : undefined;
    syncCardClock(this, this.isConnected && (state === "running" || state === "waiting"));
  }

  /** Listens for a press outside the open details panel only while one is open. */
  #syncOutsideListener(): void {
    const wanted = this.openStepId !== undefined;
    if (wanted === this.#outsideListening) return;
    this.#outsideListening = wanted;
    if (wanted) document.addEventListener("pointerdown", this.#onOutsidePointer, true);
    else document.removeEventListener("pointerdown", this.#onOutsidePointer, true);
  }

  /** A press outside the panel and outside any step's own control closes the details. The browser's own press default
   * moves the focus (to the control pressed, or to the page body), so a focus inside the panel comes back to its
   * step's control only after that default ran, and only when it fell to the body itself. */
  #onOutsidePointer = (event: Event): void => {
    const path = event.composedPath();
    for (const node of path.length > 0 ? path : [event.target]) {
      if (!(node instanceof Element)) continue;
      if (node.classList.contains("hui-subagent-monitor__details")) return;
      if (node.hasAttribute("data-step-id")) return;
    }
    // A focus inside the panel returns to its step's own control rather than falling to the page body.
    const id = this.openStepId;
    const hadFocus = this.querySelector(".hui-subagent-monitor__details")?.contains(document.activeElement) === true;
    this.#closeDetails(false);
    if (id !== undefined && hadFocus) this.#returnFocusAfterPress(id);
  };

  /** Hands the focus back once the press's own default has run, and never pulls it off a control the press reached.
   * Pointer-up runs before the press's click finishes, so the focus is already back when a click is read; a zero
   * timer covers a press whose pointer never comes up, and either way the listener is removed once it has run. */
  #returnFocusAfterPress(stepId: string): void {
    this.#cancelFocusRestore();
    const restore = () => {
      this.#cancelFocusRestore();
      if (!this.isConnected || this.openStepId !== undefined) return;
      const active = document.activeElement;
      if (active !== null && active !== document.body && active !== document.documentElement) return;
      this.#focusStepControl(stepId);
    };
    this.#focusOnPressUp = restore;
    window.addEventListener("pointerup", restore, true);
    window.addEventListener("pointercancel", restore, true);
    this.#focusTimer = window.setTimeout(restore, 0);
  }

  #cancelFocusRestore(): void {
    if (this.#focusTimer !== undefined) {
      window.clearTimeout(this.#focusTimer);
      this.#focusTimer = undefined;
    }
    if (this.#focusOnPressUp !== undefined) {
      window.removeEventListener("pointerup", this.#focusOnPressUp, true);
      window.removeEventListener("pointercancel", this.#focusOnPressUp, true);
      this.#focusOnPressUp = undefined;
    }
  }

  #escape(id: string): string {
    return typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(id) : id;
  }

  #fold(folded: boolean): void {
    this.#cancelFocusRestore();
    this.folded = folded;
    if (folded) {
      this.openStepId = undefined;
      this.#focusSelector = ".hui-subagent-monitor__bar";
      return;
    }
    this.#focusSelector = ".hui-subagent-monitor__fold";
  }

  #closeDetails(returnFocus: boolean): void {
    const id = this.openStepId;
    if (id === undefined) return;
    this.#cancelFocusRestore();
    this.openStepId = undefined;
    if (returnFocus) this.#focusStepId = id;
  }

  #toggleStep(stepId: string | undefined): void {
    if (stepId === undefined || stepId === this.openStepId) {
      this.#closeDetails(true);
      return;
    }
    this.#cancelFocusRestore();
    this.openStepId = stepId;
    // The open panel takes the focus at its close control, so Escape and Tab start inside what was opened.
    this.#focusSelector = ".hui-subagent-monitor__details-close";
  }

  #onStepKey = (event: KeyboardEvent): void => {
    const delta = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (delta === 0) return;
    const rows = [...this.querySelectorAll<HTMLElement>("[data-step-row]")];
    const index = rows.indexOf(document.activeElement as HTMLElement);
    const next = index < 0 ? undefined : rows[index + delta];
    if (!next) return;
    event.preventDefault();
    next.focus();
  };

  #openChild(): void {
    const task = this.task;
    if (!task) return;
    (this.closest("wa-popover") as (Element & { hide?: () => void }) | null)?.hide?.();
    this.onOpen?.(task.sessionId);
  }

  override render(): TemplateResult | typeof nothing {
    const task = this.task;
    if (!task) return nothing;
    const model = subagentMonitor(task, this.now);
    const openStepId = model.steps.some((step) => step.id === this.openStepId) ? this.openStepId : undefined;
    return renderSubagentMonitor(model, { folded: this.folded, openStepId, hotId: this.hotId }, {
      onFold: (folded) => this.#fold(folded),
      onStepToggle: (stepId) => this.#toggleStep(stepId),
      onStepEscape: () => this.#closeDetails(true),
      onStepHot: (stepId) => { this.hotId = stepId; },
      onStepKey: this.#onStepKey,
      onOpenChild: () => this.#openChild(),
    });
  }
}

declare global {
  interface HTMLElementTagNameMap { "hui-subagent-monitor": HuiSubagentMonitor }
}
