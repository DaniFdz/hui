/**
 * The Screen Work view: the gateway host's own screen, read-only, in a Work pane tab. The capture belongs to the
 * gateway (`server/screen/`); this element opens the device-wide socket, draws the newest frame and nothing else, and
 * stops streaming while the view is hidden so a closed tab costs no capture. Frames arrive faster than a redraw is
 * worth, so a burst collapses into one draw per animation frame and every frame it replaces is dropped, never queued:
 * a long session cannot grow this view. There is no pointer, keyboard or click here; looking is all it does.
 */
import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { HuiElement } from "../lit/hui-element.ts";
import { controlScreen, decodeScreenFrame, loadScreenStatus, openScreenView, parseScreenViewState } from "../api/screen.ts";
import type { ScreenStatus, ScreenViewState } from "../api/schema/screen.ts";
import {
  screenEmptyMessage, screenFrameCaption, screenOffersStart, screenOffersStop, screenPermissionNote, screenStatusText, screenViewerNote,
  type ScreenConnection,
} from "../lib/screen.ts";

/** The one frame on screen. `src` is an object URL this element owns and revokes when it is replaced. */
type DrawnFrame = { src: string; width: number; height: number; seq: number };

@customElement("hui-screen-pane")
export class ScreenPane extends HuiElement {
  /** The view is the active tab of a shown Work pane; hidden views stop streaming. */
  @property({ type: Boolean }) visible = true;
  @state() private status: ScreenStatus | undefined;
  @state() private view: ScreenViewState | undefined;
  @state() private connection: ScreenConnection = "idle";
  @state() private frame: DrawnFrame | undefined;
  @state() private busy = false;
  @state() private error = "";
  #socket: WebSocket | undefined;
  /** A connect is in flight: a second render while it dials must not open a second socket. */
  #opening = false;
  /** The newest frame not yet drawn: one slot, replaced as frames arrive, so nothing accumulates. */
  #pending: { image: Uint8Array; width: number; height: number; seq: number } | undefined;
  #draw: number | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    if (this.visible) void this.#open();
  }

  override disconnectedCallback(): void {
    this.#close();
    super.disconnectedCallback();
  }

  protected override willUpdate(changed: PropertyValues) {
    if (!changed.has("visible")) return;
    if (this.visible) void this.#open();
    else this.#close();
  }

  async #open(): Promise<void> {
    if (this.#socket || this.#opening) return;
    this.#opening = true;
    this.connection = "connecting";
    this.error = "";
    try {
      this.status = await loadScreenStatus();
      if (!this.visible) return;
      // A gateway that cannot capture has nothing to stream: it says why, and no ticket is minted.
      if (!this.status.available) {
        this.connection = "idle";
        return;
      }
      const socket = await openScreenView((data) => this.#receive(data));
      this.#socket = socket;
      socket.onclose = () => {
        if (this.#socket !== socket) return;
        this.#socket = undefined;
        this.connection = "disconnected";
      };
      socket.onerror = () => { if (this.#socket === socket) this.connection = "disconnected"; };
      this.connection = "live";
      this.requestUpdate();
    } catch (error) {
      this.#socket = undefined;
      this.connection = "disconnected";
      this.error = error instanceof Error ? error.message : "The screen view could not connect.";
    } finally {
      this.#opening = false;
    }
  }

  #close(): void {
    const socket = this.#socket;
    this.#socket = undefined;
    if (socket) {
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      socket.close();
    }
    if (this.#draw !== undefined) cancelAnimationFrame(this.#draw);
    this.#draw = undefined;
    this.#pending = undefined;
    this.connection = "idle";
  }

  #receive(data: unknown): void {
    if (typeof data === "string") {
      this.#apply(parseScreenViewState(this.#parse(data)));
      return;
    }
    if (!(data instanceof ArrayBuffer)) return;
    const frame = decodeScreenFrame(data);
    if (!frame) return;
    // One slot, replaced: a burst of frames never becomes a queue.
    this.#pending = { image: frame.image, width: frame.width, height: frame.height, seq: frame.seq };
    this.#draw ??= requestAnimationFrame(() => {
      this.#draw = undefined;
      this.#flush();
    });
  }

  #parse(raw: string): unknown {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return undefined;
    }
  }

  #apply(next: ScreenViewState | undefined): void {
    if (!next) return;
    this.view = next;
    if (next.capturing) this.error = "";
    this.requestUpdate();
  }

  /** Draws at most one frame per animation frame; the newest replaces whatever was waiting. */
  #flush(): void {
    const pending = this.#pending;
    this.#pending = undefined;
    if (!pending) return;
    const src = URL.createObjectURL(new Blob([pending.image as BlobPart], { type: "image/jpeg" }));
    const previous = this.frame?.src;
    this.frame = { src, width: pending.width, height: pending.height, seq: pending.seq };
    if (previous) URL.revokeObjectURL(previous);
  }

  async #control(action: "start" | "stop"): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.error = "";
    try {
      this.status = await controlScreen(action);
      if (action === "stop") this.view = undefined;
    } catch (error) {
      this.error = error instanceof Error ? error.message : "The screen view could not change.";
    } finally {
      this.busy = false;
    }
  }

  override render() {
    const status = this.status;
    const view = this.view;
    const statusText = screenStatusText({ connection: this.connection, status, state: view });
    const empty = screenEmptyMessage(status);
    const permission = status ? screenPermissionNote(status.permission) : undefined;
    const starts = screenOffersStart(status, view);
    const stops = screenOffersStop(status, view);
    return html`<div class="hui-screen">
      <div class="hui-screen-toolbar">
        <span class="hui-screen-title">${screenFrameCaption(status)}</span>
        ${status
          ? html`<div class="hui-screen-actions">
            ${starts
              ? html`<button class="btn hui-screen-action" type="button" ?disabled=${this.busy} @click=${() => void this.#control("start")}>Start</button>`
              : nothing}
            ${stops
              ? html`<button class="btn hui-screen-action" type="button" ?disabled=${this.busy} @click=${() => void this.#control("stop")}>Stop</button>`
              : nothing}
            ${this.connection === "disconnected"
              ? html`<button class="btn hui-screen-action" type="button" @click=${() => { this.#close(); void this.#open(); }}>Reconnect</button>`
              : nothing}
          </div>`
          : nothing}
      </div>
      <div class="hui-screen-meta">
        <span role="status" class="hui-screen-status hui-screen-status--${statusText.tone}">
          ${statusText.tone === "live" ? html`<span class="hui-screen-status__dot" aria-hidden="true"></span>` : nothing}${statusText.text}
        </span>
        ${screenViewerNote(view) ? html`<span class="hui-screen-viewers">${screenViewerNote(view)}</span>` : nothing}
      </div>
      <div class="hui-screen-surface">
        ${empty
          ? html`<div class="hui-screen-empty" role="note"><p>${empty}</p></div>`
          : this.frame
            ? html`<img class="hui-screen-frame" alt="The gateway host's screen" src=${this.frame.src} width=${this.frame.width} height=${this.frame.height} draggable="false" />`
            : html`<div class="hui-screen-empty" role="note"><p>${status ? "No frame yet · the screen starts streaming when it is captured." : "Reading this gateway's screen…"}</p></div>`}
      </div>
      ${permission ? html`<p class="hui-screen-permission" role="note">${permission}</p>` : nothing}
      ${this.error ? html`<p class="hui-screen-error" role="alert">${this.error}</p>` : nothing}
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "hui-screen-pane": ScreenPane;
  }
}
