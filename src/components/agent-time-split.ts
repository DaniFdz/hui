/**
 * `<hui-agent-time-split>`: the affectUI-style Agent Time Split card, showing
 * where an agent's time went as a strip of thin ticks under the total with
 * every part's time and share below. Parts are stops that dim the rest on
 * hover or focus, the last tick of the first positive part shimmers while
 * `live` is on, and under 420px the top legend steps aside while each part
 * carries its own name. Rendering only; the slice maths lives in
 * `lib/agent-time-split.ts` and the caller owns the data.
 */
import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { HuiElement } from "../lit/hui-element.ts";
import {
  allocateTicks, formatTimeSplitDuration, normalizeTimeSlices, sliceShares, totalTimeMs,
  AGENT_TIME_SPLIT_DEFAULT_TICKS, type AgentTimeSlice,
} from "../lib/agent-time-split.ts";
import { loadViewAssets } from "../lib/view-assets.ts";

loadViewAssets(() => import("../styles/agent-time-split.css"));

const stopwatchIcon = html`<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2.5M9 2h6M12 2v3" /></svg>`;

type TimeSlice = AgentTimeSlice;

@customElement("hui-agent-time-split")
export class HuiAgentTimeSplit extends HuiElement {
  @property({ attribute: false }) slices: readonly TimeSlice[] = [];
  @property({ type: Boolean }) live = false;
  @property({ type: Number }) ticks = AGENT_TIME_SPLIT_DEFAULT_TICKS;
  @property() heading = "Agent Time Split";
  @property() actionLabel = "Open";
  @property({ type: Boolean }) busy = false;
  @property({ attribute: false }) onAction?: () => void;
  @property({ attribute: false }) formatDuration: (ms: number) => string = formatTimeSplitDuration;
  @state() private activeId = "";

  #setActive(id: string): void {
    if (this.activeId !== id) this.activeId = id;
  }

  #clearActive(id: string): void {
    if (this.activeId === id) this.activeId = "";
  }

  override render() {
    const slices = normalizeTimeSlices(this.slices);
    const total = totalTimeMs(slices);
    const counts = allocateTicks(slices, this.ticks);
    const shares = sliceShares(slices);
    const format = this.formatDuration ?? formatTimeSplitDuration;
    const active = slices.some((slice) => slice.id === this.activeId) ? this.activeId : "";
    const firstPositive = slices.findIndex((slice) => slice.ms > 0);
    let tickOrder = 0;

    return html`<section class="ats-card" aria-label=${this.heading} data-testid="agent-time-split">
      <header class="ats-head">
        <span class="ats-title"><span class="ats-icon" aria-hidden="true">${stopwatchIcon}</span><strong>${this.heading}</strong></span>
        ${this.onAction
          ? html`<button type="button" class="ats-action" ?disabled=${this.busy} @click=${() => { if (!this.busy) this.onAction?.(); }}>${this.actionLabel}</button>`
          : nothing}
      </header>
      <div class="ats-body">
        <div class="ats-summary">
          <strong class="ats-total">${format(total)}</strong>
          <ul class="ats-legend" aria-hidden="true">
            ${slices.map((slice) => html`<li class="ats-legend__item ${active && active !== slice.id ? "ats-legend__item--dim" : ""}" data-slice=${slice.id}>
              <span class="ats-dot" style=${`--slice-color:${slice.color}`}></span>${slice.label}
            </li>`)}
          </ul>
        </div>
        <div class="ats-strip" aria-hidden="true">
          ${slices.map((slice, sliceIndex) => Array.from({ length: counts[sliceIndex] ?? 0 }, (_, tickIndex) => {
            const live = this.live && sliceIndex === firstPositive && tickIndex === (counts[sliceIndex] ?? 0) - 1;
            const order = tickOrder++;
            return html`<span class="ats-tick ${active && active !== slice.id ? "ats-tick--dim" : ""} ${live ? "ats-tick--live" : ""}"
              data-slice=${slice.id} style=${`--slice-color:${slice.color};--ats-tick-order:${order}`}></span>`;
          }))}
        </div>
        <ul class="ats-parts" style=${`--ats-parts:${Math.max(1, slices.length)}`} aria-label="Time split parts">
          ${slices.map((slice, index) => {
            const share = shares[index]!;
            const time = format(slice.ms);
            const dim = Boolean(active && active !== slice.id);
            const label = `${slice.label}: ${time} (${share.label})`;
            return html`<li>
              <button type="button" class="ats-part ${active === slice.id ? "ats-part--active" : ""} ${dim ? "ats-part--dim" : ""}"
                style=${`--slice-color:${slice.color}`} aria-label=${label} data-slice=${slice.id}
                @pointerenter=${(event: PointerEvent) => { if (event.pointerType !== "touch") this.#setActive(slice.id); }}
                @pointerleave=${(event: PointerEvent) => { if (event.pointerType !== "touch") this.#clearActive(slice.id); }}
                @focus=${() => this.#setActive(slice.id)}
                @blur=${() => this.#clearActive(slice.id)}
                @click=${() => this.#setActive(slice.id)}>
                <span class="ats-part__value">${time}</span>
                <span class="ats-part__share">${share.label}</span>
                <span class="ats-part__label">${slice.label}</span>
              </button>
            </li>`;
          })}
        </ul>
      </div>
    </section>`;
  }
}

declare global {
  interface HTMLElementTagNameMap { "hui-agent-time-split": HuiAgentTimeSplit }
}
