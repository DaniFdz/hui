/**
 * The effort controls shared by the chat's model chip, New Session and Settings → Models: the gauge that reads a level
 * at a glance, the panel body (Effort, Speed and Autonomy), and the standalone trigger Settings draws. The panel body is
 * rendered on its own inside the model picker's popover, so Effort and Speed stay one click from the chip, and behind a
 * trigger of its own for Settings' row; each caller owns that panel's placement and dismissal. Autonomy appears where
 * the caller offers it, which is an open session's header chip: New Session carries the mode on its own switch instead.
 * It also owns what each Autonomous mode does, so the switch, the composer's panel and each option's tooltip explain a
 * mode with one sentence.
 */
import { html, nothing } from "lit";
import { icons } from "../lib/icons.ts";
import { THINKING_LABELS, isThinkingLevel, PI_THINKING_LEVELS, THINKING_LEVELS, type ThinkingLevel } from "../lib/thinking.ts";
import type { SliderChange } from "../components/ui-sdk/slider.ts";
import type { AutonomousMode } from "../api/schema/sessions.ts";
// Registers `<hui-slider>`, HUI's slider: the SDK's where the browser supports it, HUI's own native range below it.
import "../components/ui-sdk/slider.ts";

/** The three Autonomous modes, in the order the control draws them and named as the operator reads them: nothing is
 * hidden behind a second click, and `Off` is a real choice rather than an absence. This one list names them for the
 * panel and for New Session's own switch, so the two controls can never call a mode two things. */
export const AUTONOMY_CHOICES = [
  ["off", "Off"], ["plan-first", "Plan-first"], ["full-auto", "Full-auto"],
] as const satisfies readonly (readonly [AutonomousMode, string])[];

/** What each mode does to a session, in one sentence the operator reads beside the switch and under the panel's three
 * choices: the words Settings → Sessions → New sessions describes the same mode with, so the two surfaces never
 * disagree about what pressing Plan-first or Full-auto means. */
export const AUTONOMY_DESCRIPTIONS: Record<AutonomousMode, string> = {
  off: "You drive: the session waits for you, and no supervisor continues it.",
  "plan-first": "Plans first: submits its plan and waits for you or its Chief to approve it.",
  "full-auto": "Full-auto: records its plan on the dashboard and carries on to completion.",
};

/** What a mode does: a mode HUI does not know reads as Off, as Settings' own default does. */
export function autonomyDescription(mode: AutonomousMode): string {
  return AUTONOMY_DESCRIPTIONS[mode] ?? AUTONOMY_DESCRIPTIONS.off;
}

/** What the control's accessible name adds for a mode: nothing at Off, the mode's own name otherwise. */
function autonomyWord(mode: AutonomousMode): string {
  const text = AUTONOMY_CHOICES.find(([value]) => value === mode)?.[1];
  return text && mode !== "off" ? `, ${text.toLowerCase()}` : "";
}

/** The trigger's gauge arc: a 240° dial from the lower left to the lower right. */
const GAUGE_ARC = "M3.34 17a10 10 0 1 1 17.32 0";

export type EffortState = {
  /** The level shown: the caller's level, fitted to the levels the model offers. */
  level: ThinkingLevel;
  /** The caller has no level of its own (Settings' Use PI default): the slider is unanchored. */
  unset: boolean;
  index: number;
  /** 0 at Off or unset, 1 at the highest offered level. */
  fraction: number;
  /** "ultra" at Ultra, "max" at the model's highest PI level, "" otherwise. */
  boost: "" | "max" | "ultra";
};

/** What the panel itself needs: the level it shows, the choices it offers and what a choice does. A caller that owns a
 * popover already (the model picker) renders this inside it; `renderEffortSelector` draws the same panel behind a
 * trigger of its own. */
export type EffortPanelOptions = {
  /** The control's name, before the colon: "Thinking" or "Default reasoning". */
  label: string;
  /** The current level; "" is the unset state when `unset` is given. */
  level: string;
  /** The levels to offer, cheapest first. An empty list offers all of PI's levels. */
  levels: readonly string[] | undefined;
  disabled: boolean;
  /** Present when the value may stay unset: the trigger's label for it and the panel's action. */
  unset?: { label: string; action: string };
  /** What the accessible name names after the colon; defaults to the raw level (Thinking: low). */
  ariaValue?: string;
  fast?: { on: boolean; onSelect: (fast: boolean) => void };
  /** Autonomous mode, in its three-way form: off, plan-first (submit a plan and stop) or full-auto (record it and go). */
  autonomy?: { mode: AutonomousMode; onSelect: (mode: AutonomousMode) => void; disabled?: boolean };
  /** Close the panel after a selection (Settings) or leave it open for another adjustment (composer, model picker). */
  closeOnSelect?: boolean;
  onSelect: (level: string) => void;
};

export type EffortSelectorOptions = EffortPanelOptions & {
  /** The panel is light-dismissed (Settings), or stays until its trigger closes it (composer). */
  dismissable?: boolean;
  /** Extra class on the picker, for a caller's own trigger treatment (Settings' bordered row control). */
  className?: string;
  /** The trigger's chevron points where the panel opens. */
  chevron?: "up" | "down";
  onToggle: (event: Event) => void;
  onKeydown?: (event: KeyboardEvent) => void;
  onOpen?: (event: MouseEvent) => void;
  onPanelToggle?: (event: Event) => void;
};

/** The level a selector shows for `level`, fitted to the offered levels. Ultra is a mode chosen on its own, never what
 * a higher saved level fits to. */
export function shownThinking(level: string, levels: readonly ThinkingLevel[]): ThinkingLevel {
  if (level === "ultra" && levels.includes("ultra")) return "ultra";
  const sent: readonly ThinkingLevel[] = levels.filter((candidate) => candidate !== "ultra");
  return sent.includes(level as ThinkingLevel)
    ? level as ThinkingLevel
    : sent.find((candidate) => thinkingRank(candidate) >= thinkingRank(level)) ?? sent.at(-1) ?? "medium";
}

function thinkingRank(level: string): number {
  return THINKING_LEVELS.indexOf(level as ThinkingLevel);
}

/** Where `level` sits on the selector's scale, and whether it is the model's top level or Ultra. */
export function effortState(value: string, levels: readonly string[] | undefined): EffortState {
  const known = (levels ?? []).filter(isThinkingLevel);
  const offered: readonly ThinkingLevel[] = known.length ? known : PI_THINKING_LEVELS;
  const unset = value === "";
  const level = unset ? offered[0] ?? "off" : shownThinking(value, offered);
  const index = Math.max(0, offered.indexOf(level));
  const last = Math.max(1, offered.length - 1);
  const top = offered.findLastIndex((candidate) => candidate !== "ultra");
  const boost = level === "ultra" ? "ultra" : index === top && top > 0 ? "max" : "";
  return { level, unset, index, fraction: unset ? 0 : index / last, boost };
}

/** Places the panel on its preferred side of the trigger, inside the viewport, and hides it when the trigger closes. */
export function placeEffortPanel(details: HTMLDetailsElement, preferred: "above" | "below"): void {
  const trigger = details.querySelector<HTMLElement>(":scope > summary");
  const menu = details.querySelector<HTMLElement>(".chat-controls__inline-select-menu");
  if (!trigger || !menu) return;
  if (!details.open) {
    menu.hidePopover?.();
    return;
  }
  menu.showPopover?.();
  const rect = trigger.getBoundingClientRect();
  const spaceAbove = rect.top - 20;
  const spaceBelow = window.innerHeight - rect.bottom - 20;
  const side = (preferred === "above" ? spaceAbove : spaceBelow) >= 160
    ? preferred
    : (preferred === "above" ? spaceBelow : spaceAbove) > (preferred === "above" ? spaceAbove : spaceBelow)
      ? preferred === "above" ? "below" : "above"
      : preferred;
  menu.style.position = "fixed";
  menu.style.right = "auto";
  menu.style.left = `${Math.max(12, Math.min(rect.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 12))}px`;
  if (side === "above") {
    menu.style.top = "auto";
    menu.style.bottom = `${window.innerHeight - rect.top + 8}px`;
    menu.style.setProperty("--auto-size-available-height", `${Math.max(80, spaceAbove)}px`);
  } else {
    menu.style.bottom = "auto";
    menu.style.top = `${rect.bottom + 8}px`;
    menu.style.setProperty("--auto-size-available-height", `${Math.max(80, spaceBelow)}px`);
  }
}

/** Escape closes the panel and returns the keyboard to its trigger. */
export function closeEffortSelector(event: KeyboardEvent): void {
  const details = event.currentTarget;
  if (!(details instanceof HTMLDetailsElement) || !details.open) return;
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  details.open = false;
  details.querySelector<HTMLElement>("summary")?.focus();
}

function closePanel(element: Element): void {
  const details = element.closest("details");
  if (details) {
    details.open = false;
    details.querySelector<HTMLElement>("summary")?.focus();
  }
}

/**
 * What the slider announces at each step: the effort word, so a screen reader reads "Ultra" and never the index 5. It is
 * kept per list of levels, because the library would otherwise be handed a new format on every render of the panel.
 */
const effortTexts = new Map<string, (at: number) => string>();

/**
 * The format the panel hands its slider. A caller with no level of its own sits on the first stop while its header says
 * the unset state (Settings' "PI default"), so that stop must be announced with the same words: a screen reader that
 * heard "Off" there would read a level the operator never chose.
 */
function effortText(levels: readonly ThinkingLevel[], unset: string | undefined): (at: number) => string {
  const key = `${unset ?? ""}|${levels.join("/")}`;
  const known = effortTexts.get(key);
  if (known) return known;
  const text = (at: number) => {
    const index = Math.round(at);
    if (unset !== undefined && index === 0) return unset;
    return THINKING_LABELS[levels[index] ?? levels.at(-1) ?? "off"];
  };
  effortTexts.set(key, text);
  return text;
}

/**
 * How far Page Up and Page Down move: one level, as the native range moved on a scale this short. The library's own ten
 * would jump from Off to Ultra on the two to six levels a model offers.
 */
function effortLargeStep(levels: readonly ThinkingLevel[]): number {
  return Math.max(1, Math.round((levels.length - 1) / 10));
}

/** The dial that reads a level at a glance: the arc filled to the fraction, the needle at its angle, Ultra's orbit and
 * the bolt fast mode adds. The model chip, the standalone trigger and Settings' row all draw this one. */
export function renderEffortGauge(state: EffortState, fast: boolean) {
  const angle = -120 + state.fraction * 240;
  return html`<span class="chat-controls__effort-gauge ${state.unset ? "chat-controls__effort-gauge--unset" : ""} ${state.level === "off" ? "chat-controls__effort-gauge--off" : ""}" style=${`--effort-fill: ${state.fraction}`} data-effort-boost=${state.boost || nothing} aria-hidden="true">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path class="chat-controls__effort-gauge-dial" d=${GAUGE_ARC} pathLength="100"></path>
      <path class="chat-controls__effort-gauge-arc" d=${GAUGE_ARC} pathLength="100" stroke-dasharray="100" stroke-dashoffset=${100 - state.fraction * 100}></path>
      <path class="chat-controls__effort-gauge-needle" d="M12 12V6" style=${`transform: rotate(${angle}deg)`}></path>
      <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"></circle>
      ${state.boost === "ultra" ? html`<circle class="chat-controls__effort-gauge-orbit" cx="12" cy="12" r="10" pathLength="100" stroke-dasharray="7 93"></circle>` : nothing}
    </svg>
    ${fast ? html`<span class="chat-controls__effort-fast-badge">${icons.zap}</span>` : nothing}
  </span>`;
}

/** The word a trigger, the panel's head and the accessible name say for a level: its own label, or the caller's name for
 * a level that is unset (Settings' "PI default"). */
export function effortLevelLabel(level: string, levels: readonly string[] | undefined, unset?: { label: string }): string {
  const state = effortState(level, levels);
  return state.unset && unset ? unset.label : THINKING_LABELS[state.level];
}

/** The panel's own body: Effort, then Speed and Autonomy where the runtime carries them. It is placement-free markup, so
 * the model picker's popover and `renderEffortSelector`'s own panel draw the same controls. */
export function renderEffortPanelBody(options: EffortPanelOptions) {
  const state = effortState(options.level, options.levels);
  const unset = state.unset && Boolean(options.unset);
  const shown = effortLevelLabel(options.level, options.levels, options.unset);
  const known = (options.levels ?? []).filter(isThinkingLevel);
  const levels: readonly ThinkingLevel[] = known.length ? known : PI_THINKING_LEVELS;
  const { fast, autonomy } = options;
  const setValue = (at: number, element: Element) => {
    const next = levels[at] ?? state.level;
    options.onSelect(next);
    if (options.closeOnSelect) closePanel(element);
  };
  return html`
      ${levels.length > 1 ? html`<div class="chat-controls__reasoning-panel">
        <div class="chat-controls__reasoning-head">
          <span class="chat-controls__effort-heading">Effort</span>
          <span class="chat-controls__effort-value" aria-hidden="true" .textContent=${shown}></span>
        </div>
        <div class="chat-controls__reasoning-slider" data-effort-boost=${state.boost || nothing} style=${`--effort-fill: ${state.fraction}`}>
          <div class="chat-controls__reasoning-spectrum" aria-hidden="true"></div>
          <div class="chat-controls__reasoning-dots" aria-hidden="true">
            ${levels.map((_, at) => html`<span class="chat-controls__reasoning-dot" data-state=${at < state.index ? "passed" : at === state.index ? "current" : "ahead"}></span>`)}
          </div>
          <hui-slider
            class=${`chat-controls__reasoning-range ${unset ? "chat-controls__reasoning-range--unset" : ""}`}
            min="0"
            max=${levels.length - 1}
            step="1"
            largeStep=${effortLargeStep(levels)}
            .value=${state.index}
            .fill=${state.fraction}
            data-effort-boost=${state.boost || nothing}
            label="Thinking effort"
            .valueText=${effortText(levels, unset ? options.unset!.label : undefined)}
            ?disabled=${options.disabled}
            @hui-input=${(event: CustomEvent<SliderChange>) => {
              // A drag paints itself: the fill, the header's word, the dots and the glow follow the thumb without waiting
              // for the re-render the commit's selection causes.
              const slider = event.currentTarget as HTMLElement;
              const at = Math.round(event.detail.value);
              const next = levels[at] ?? state.level;
              const fraction = levels.length > 1 ? at / (levels.length - 1) : 0;
              slider.style.setProperty("--effort-fill", String(fraction));
              slider.dataset["effortBoost"] = next === "ultra" ? "ultra" : at === levels.length - 1 && next !== "off" ? "max" : "";
              const panel = slider.closest(".chat-controls__reasoning-panel");
              const rail = slider.closest<HTMLElement>(".chat-controls__reasoning-slider");
              if (rail) rail.style.setProperty("--effort-fill", String(fraction));
              const value = panel?.querySelector(".chat-controls__effort-value");
              if (value) value.textContent = THINKING_LABELS[next];
              const dots = panel?.querySelectorAll(".chat-controls__reasoning-dot");
              dots?.forEach((dot, index) => dot.setAttribute("data-state", index < at ? "passed" : index === at ? "current" : "ahead"));
            }}
            @hui-change=${(event: CustomEvent<SliderChange>) => setValue(Math.round(event.detail.value), event.currentTarget as Element)}
          ></hui-slider>
        </div>
        <div class="chat-controls__effort-scale" aria-hidden="true"><span>Faster</span><span>Smarter</span></div>
        ${options.unset ? html`<div class="chat-controls__effort-default">
          <button type="button" class="chat-controls__effort-default-action" aria-pressed=${String(unset)} @click=${(event: Event) => {
            closePanel(event.currentTarget as HTMLElement);
            options.onSelect("");
          }}>${options.unset.action}</button>
        </div>` : nothing}
      </div>` : nothing}
      ${fast ? html`<div class="chat-controls__speed-panel">
        <span class="chat-controls__effort-heading">Speed</span>
        <div class="chat-controls__speed-options" role="radiogroup" aria-label="Speed">
          ${([[false, "Standard"], [true, "Fast"]] as const).map(([value, text]) => html`<button type="button" role="radio"
            class="chat-controls__speed-option" aria-checked=${String(fast.on === value)} ?disabled=${options.disabled}
            @click=${() => { if (fast.on !== value) fast.onSelect(value); }}>${text}</button>`)}
        </div>
      </div>` : nothing}
      ${autonomy ? html`<div class="chat-controls__speed-panel">
        <span class="chat-controls__effort-heading">Autonomy</span>
        <div class="chat-controls__speed-options" role="radiogroup" aria-label="Autonomy">
          ${AUTONOMY_CHOICES.map(([value, text]) => html`<button type="button" role="radio"
            class="chat-controls__speed-option" data-autonomy-option=${value} aria-checked=${String(autonomy.mode === value)} ?disabled=${options.disabled || autonomy.disabled}
            data-hui-tooltip=${autonomyDescription(value)}
            @click=${() => { if (autonomy.mode !== value) autonomy.onSelect(value); }}>${text}</button>`)}
        </div>
        <p class="chat-controls__autonomy-hint">${autonomyDescription(autonomy.mode)}</p>
      </div>` : nothing}
  `;
}

/** The selector with a trigger of its own, for a caller that has no popover to put the panel in (Settings → Models). */
export function renderEffortSelector(options: EffortSelectorOptions) {
  const state = effortState(options.level, options.levels);
  const unset = state.unset && Boolean(options.unset);
  const shown = effortLevelLabel(options.level, options.levels, options.unset);
  const ariaValue = options.ariaValue ?? (unset ? options.unset!.label : options.level || state.level);
  const known = (options.levels ?? []).filter(isThinkingLevel);
  const levels: readonly ThinkingLevel[] = known.length ? known : PI_THINKING_LEVELS;
  const { fast, autonomy } = options;
  const disabled = options.disabled || (levels.length < 2 && !fast && !autonomy);
  const label = `${options.label}: ${ariaValue}${fast?.on ? ", fast" : ""}${autonomy ? autonomyWord(autonomy.mode) : ""}`;
  return html`<details class=${`chat-controls__inline-select chat-controls__effort-picker ${options.className ?? ""}`} @keydown=${options.onKeydown} @toggle=${options.onToggle}>
    <summary class="chat-controls__inline-select-trigger chat-controls__effort-trigger ${disabled ? "chat-controls__inline-select-trigger--disabled" : ""}" aria-label=${label} aria-disabled=${String(disabled)} @click=${(event: MouseEvent) => {
      if (disabled) event.preventDefault();
      else options.onOpen?.(event);
    }}>
      ${renderEffortGauge(state, Boolean(fast?.on))}
      ${fast?.on ? html`<span class="chat-controls__effort-zap" aria-hidden="true">${icons.zap}</span>` : nothing}
      <span class="chat-controls__inline-select-label">${shown}</span>
      <span class="chat-controls__inline-select-chevron" aria-hidden="true">${options.chevron === "down" ? icons.chevronDown : icons.chevronUp}</span>
    </summary>
    <div class="chat-controls__inline-select-menu chat-controls__effort-menu" popover=${options.dismissable ? "auto" : "manual"} @toggle=${options.onPanelToggle ?? nothing}>
      ${renderEffortPanelBody(options)}
    </div>
  </details>`;
}
