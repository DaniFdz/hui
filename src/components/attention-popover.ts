/**
 * The in-app attention popover: a card that grows out of the rail icon of the destination that needs the operator
 * (Agents, Bots or Factory), with a small pointer at that icon. Clicking it opens the exact item; the host dismisses it
 * on an outside click or Escape. On a narrow screen, where the rail lives in the closed drawer, it sits under the top
 * bar instead. The host owns the shown event and placement inputs; this element only draws and positions itself.
 */
import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { property } from "lit/decorators.js";
import { HuiElement } from "../lit/hui-element.ts";
import type { AttentionEvent } from "../api/attention.ts";
import { icons } from "../lib/icons.ts";
import { SHELL_NARROW_MEDIA } from "../views/shell.ts";

const clamp = (value: number, low: number, high: number): number => Math.min(Math.max(value, low), Math.max(low, high));

export class AttentionPopoverElement extends HuiElement {
  @property({ attribute: false }) event: AttentionEvent | undefined;
  @property({ attribute: false }) onOpen?: (event: AttentionEvent) => void;
  @property({ attribute: false }) onDismiss?: () => void;

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("resize", this.#place);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    window.removeEventListener("resize", this.#place);
  }

  override updated(changed: PropertyValues): void {
    super.updated(changed);
    if (changed.has("event")) this.#place();
  }

  /** Places the card beside the rail icon of the event's destination, clamped inside the viewport; on a narrow screen
   * a data attribute lets the stylesheet pin it under the top bar. */
  #place = (): void => {
    const event = this.event;
    if (!event) return;
    const anchor = this.ownerDocument.querySelector<HTMLElement>(`[data-rail="${event.section}"]`);
    const narrow = window.matchMedia(SHELL_NARROW_MEDIA).matches;
    this.toggleAttribute("data-narrow", narrow);
    if (narrow || !anchor) return;
    const box = anchor.getBoundingClientRect();
    const own = this.getBoundingClientRect();
    const top = clamp(box.top + box.height / 2 - 28, 8, window.innerHeight - own.height - 8);
    const left = clamp(box.right + 14, 8, window.innerWidth - own.width - 8);
    this.style.setProperty("--popover-top", `${Math.round(top)}px`);
    this.style.setProperty("--popover-left", `${Math.round(left)}px`);
    this.style.setProperty("--popover-arrow-top", `${Math.round(clamp(box.top + box.height / 2 - top - 6, 10, own.height - 22))}px`);
  };

  override render(): TemplateResult | typeof nothing {
    const event = this.event;
    if (!event) return nothing;
    return html`<div
      class="attention-popover"
      data-testid="attention-popover"
      data-section=${event.section}
      data-seq=${event.seq}
      @click=${() => this.onOpen?.(event)}
    >
      <div class="attention-popover__head">
        <span class="attention-popover__subtitle">${event.subtitle}</span>
        <button
          type="button"
          class="attention-popover__dismiss"
          aria-label="Dismiss"
          data-testid="attention-popover-dismiss"
          @click=${(click: Event) => { click.stopPropagation(); this.onDismiss?.(); }}
        >${icons.close}</button>
      </div>
      <span class="attention-popover__title">${event.title}</span>
      ${event.message ? html`<span class="attention-popover__message">${event.message}</span>` : nothing}
      <div class="attention-popover__actions">
        <button
          type="button"
          class="btn primary btn--sm attention-popover__open"
          data-testid="attention-popover-open"
          @click=${(click: Event) => { click.stopPropagation(); this.onOpen?.(event); }}
        >Open</button>
      </div>
    </div>`;
  }
}

if (!customElements.get("hui-attention-popover")) customElements.define("hui-attention-popover", AttentionPopoverElement);
