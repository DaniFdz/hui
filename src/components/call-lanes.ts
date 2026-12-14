/**
 * `<hui-call-lanes>`: the two voices of a call as audio waves, the caller's
 * microphone above and the bot's voice below, with the pause the call measured
 * between them. The levels come from the call itself (`LiveCall.micLevel` and
 * `voiceLevel`), sampled here so the waves scroll. Decorative: the call view
 * says in text who was speaking and how long the bot took.
 */
import { html, nothing } from "lit";
import { HuiElement } from "../lit/hui-element.ts";

/** Bars per lane and how often one is added: 28 bars at 90 ms is the last two and a half seconds. */
export const LANE_BARS = 28;
export const LANE_TICK_MS = 90;
/** A silent bar still draws, so a quiet lane reads as a lane. */
const FLOOR_PX = 2;
const CEILING_PX = 22;

/** One bar's height: silence at the floor, a full level at the ceiling, anything else clamped between them. */
export function barHeight(level: number): number {
  const bounded = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
  return Math.round(FLOOR_PX + bounded * (CEILING_PX - FLOOR_PX));
}

/** One lane's bars, in pixels, the newest last, never more than the lane draws. */
export class LaneHistory {
  readonly #heights = Array<number>(LANE_BARS).fill(barHeight(0));

  push(level: number): void {
    this.#heights.push(barHeight(level));
    this.#heights.shift();
  }

  /** Each bar's height, oldest first. */
  heights(): readonly number[] {
    return this.#heights;
  }
}

export class HuiCallLanes extends HuiElement {
  static override properties = {
    micLabel: { type: String },
    voiceLabel: { type: String },
    pause: { type: String },
  };
  declare micLabel: string;
  declare voiceLabel: string;
  /** The measured pause, already written for the reader ("410 ms"); empty before one was measured. */
  declare pause: string;
  /** The caller's and the bot's levels now, 0–1, read on each tick; not reactive, so a new source costs no render. */
  mic: () => number = () => 0;
  voice: () => number = () => 0;

  readonly #lanes = [new LaneHistory(), new LaneHistory()];
  #bars: [HTMLSpanElement[], HTMLSpanElement[]] = [[], []];
  #drawn: [number[], number[]] = [[], []];
  #frame = 0;
  #lastTick = 0;

  constructor() {
    super();
    this.micLabel = "You";
    this.voiceLabel = "";
    this.pause = "";
  }

  override connectedCallback() {
    super.connectedCallback();
    this.setAttribute("aria-hidden", "true");
    this.#lastTick = 0;
    this.#schedule();
  }

  override disconnectedCallback() {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    super.disconnectedCallback();
  }

  readonly #tick = (time: number): void => {
    if (time - this.#lastTick < LANE_TICK_MS) {
      this.#schedule();
      return;
    }
    this.#lastTick = time;
    if (!document.hidden) {
      this.#lanes[0]!.push(this.mic());
      this.#lanes[1]!.push(this.voice());
      this.#draw(0);
      this.#draw(1);
    }
    this.#schedule();
  };

  #schedule(): void {
    if (typeof requestAnimationFrame === "function") this.#frame = requestAnimationFrame(this.#tick);
  }

  protected override updated() {
    const waves = this.querySelectorAll<HTMLElement>(".call-lanes__wave");
    for (const lane of [0, 1] as const) {
      this.#bars[lane] = [...waves[lane]?.querySelectorAll("span") ?? []];
      this.#drawn[lane] = [];
      this.#draw(lane);
    }
  }

  #draw(lane: 0 | 1): void {
    const heights = this.#lanes[lane]!.heights();
    const bars = this.#bars[lane]!;
    const drawn = this.#drawn[lane]!;
    for (let index = 0; index < bars.length; index += 1) {
      if (drawn[index] === heights[index]) continue;
      drawn[index] = heights[index]!;
      bars[index]!.style.height = `${heights[index]}px`;
    }
  }

  protected override render() {
    const wave = () => html`<div class="call-lanes__wave">${Array.from({ length: LANE_BARS }, () => html`<span></span>`)}</div>`;
    return html`<div class="call-lanes">
      <div class="call-lanes__lane" data-lane="mic"><span class="call-lanes__name">${this.micLabel}</span>${wave()}</div>
      ${this.pause ? html`<div class="call-lanes__pause"><span>${this.pause}</span></div>` : nothing}
      <div class="call-lanes__lane" data-lane="voice"><span class="call-lanes__name">${this.voiceLabel}</span>${wave()}</div>
    </div>`;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-call-lanes")) customElements.define("hui-call-lanes", HuiCallLanes);
