/**
 * Owns the in-app attention popover's state: the event showing and the gates that keep it quiet — Settings →
 * Notifications holds the popover switch on, and the event's own surface is not already in front. Every live event
 * replaces the showing one; an outside click or Escape dismisses it. The gateway streams only events raised while the
 * page is connected and never replays old ones, so a reload or a dismissal keeps the popover away until a newer event
 * arrives; the rail counts carry whatever is still waiting.
 */
import type { ReactiveController, ReactiveControllerHost } from "lit";
import type { AttentionEvent } from "../api/attention.ts";

export type AttentionPopoverHost = Pick<ReactiveControllerHost, "requestUpdate" | "addController">;

export type AttentionPopoverDeps = {
  /** Settings → Notifications holds the popover switch on. */
  enabled: () => boolean;
  /** The event's own surface is already in front: no popover covers it. */
  inFront: (event: AttentionEvent) => boolean;
};

export class AttentionPopoverController implements ReactiveController {
  popover: AttentionEvent | undefined;
  #host: AttentionPopoverHost;
  #deps: AttentionPopoverDeps;

  constructor(host: AttentionPopoverHost, deps: AttentionPopoverDeps) {
    this.#host = host;
    this.#deps = deps;
    host.addController(this);
  }

  hostConnected(): void {}

  hostDisconnected(): void {}

  /** A live event from the gateway: shows it unless the switch is off or its own surface is already in front. */
  show = (event: AttentionEvent): void => {
    if (!this.#deps.enabled() || this.#deps.inFront(event)) return;
    this.popover = event;
    this.#host.requestUpdate();
  };

  /** Outside click or Escape: hides the popover until a newer event arrives. */
  dismiss = (): void => {
    if (!this.popover) return;
    this.popover = undefined;
    this.#host.requestUpdate();
  };
}
