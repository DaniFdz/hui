/**
 * The Software Factory's floating Chief of Staff assistant bubble (pinned to the bottom-right corner) and its elevated
 * chat popover hosting General Chief's live embedded HUI session (`<hui-app embedded-pane>`). Keeping Chief in a
 * floating bubble/popover gives the Control Room and Task View full width while keeping one-click access to Chief with
 * HUI's exact native session chat and composer alignment.
 */
import { html, nothing, type TemplateResult } from "lit";
import type { FactoryChiefResponse } from "../api/schema/factory.ts";

export type FactoryChiefPopoverHandlers = {
  onToggleOpen: () => void;
  onToggleFullscreen: () => void;
  onOpenChief: () => void;
  onOpenSession: (sessionId: string) => void;
};

export type FactoryChiefPopoverProps = {
  open: boolean;
  fullscreen: boolean;
  chief: FactoryChiefResponse | undefined;
  chiefLoading: boolean;
  chiefError: string;
  /** The embedded live Chief of Staff session chat rendered by `src/hui-app.ts`. */
  chiefChat: TemplateResult | undefined;
  handlers: FactoryChiefPopoverHandlers;
};

const chatIcon = html`<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
const closeIcon = html`<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;
const expandIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>`;
const maximizeIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>`;
const minimizeIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>`;

/** Floating bottom-right Chief of Staff bubble and chat popover (with fullscreen toggle). */
export function renderFactoryChiefWidget(props: FactoryChiefPopoverProps): TemplateResult {
  const chief = props.chief;
  return html`<div class="factory-chief-widget" data-testid="factory-chief-widget" data-open=${String(props.open)} data-fullscreen=${String(props.fullscreen)}
    @keydown=${(event: KeyboardEvent) => {
      if (event.key === "Escape" && props.open) {
        event.preventDefault();
        if (props.fullscreen) props.handlers.onToggleFullscreen();
        else props.handlers.onToggleOpen();
      }
    }}>
    ${props.open ? html`<section id="factory-chief-popover" class="factory-chief-popover ${props.fullscreen ? "factory-chief-popover--fullscreen" : ""}"
      role="dialog" aria-label="Chief of Staff" data-testid="factory-chief-popover">
      <header class="factory-chief-popover__head">
        <div class="factory-chief-popover__identity">
          <span class="factory-chief-popover__dot" aria-hidden="true"></span>
          <h2 class="factory-chief-popover__title">Chief of Staff</h2>
        </div>
        <div class="factory-chief-popover__actions">
          <button type="button" class="btn btn--ghost btn--icon" data-testid="factory-chief-fullscreen"
            aria-label=${props.fullscreen ? "Exit fullscreen" : "Fullscreen Chief of Staff"}
            data-hui-tooltip=${props.fullscreen ? "Exit fullscreen" : "Fullscreen"}
            aria-pressed=${String(props.fullscreen)}
            @click=${() => props.handlers.onToggleFullscreen()}>${props.fullscreen ? minimizeIcon : maximizeIcon}</button>
          ${chief ? html`<button type="button" class="btn btn--ghost btn--icon" data-testid="factory-open-chief-session"
            aria-label="Open full conversation" data-hui-tooltip="Open full conversation"
            @click=${() => props.handlers.onOpenSession(chief.sessionId)}>${expandIcon}</button>` : nothing}
          <button type="button" class="btn btn--ghost btn--icon" data-testid="factory-chief-close"
            aria-label="Close Chief of Staff" data-hui-tooltip="Close (Esc)"
            @click=${() => props.handlers.onToggleOpen()}>${closeIcon}</button>
        </div>
      </header>
      <div class="factory-chief-popover__body" data-testid="factory-sidebar-chief">
        ${props.chiefError
          ? html`<div class="factory-chief-popover__state">
              <p class="factory-error" role="alert">${props.chiefError}</p>
              <button type="button" class="btn btn--sm" data-testid="factory-open-chief"
                ?disabled=${props.chiefLoading} @click=${() => props.handlers.onOpenChief()}>Retry</button>
            </div>`
          : props.chiefChat
            ? props.chiefChat
            : html`<div class="factory-chief-popover__state">
                <p class="factory-empty" role="status">${props.chiefLoading ? "Connecting to Chief of Staff…" : "Chief of Staff is ready."}</p>
                ${!props.chiefLoading ? html`<button type="button" class="btn btn--sm primary" data-testid="factory-open-chief"
                  @click=${() => props.handlers.onOpenChief()}>Start conversation</button>` : nothing}
              </div>`}
      </div>
    </section>` : nothing}
    <button type="button" class="factory-chief-fab ${props.open ? "factory-chief-fab--open" : ""}"
      data-testid="factory-chief-fab"
      aria-label=${props.open ? "Close Chief of Staff" : "Chat with Chief of Staff"}
      aria-expanded=${String(props.open)}
      aria-controls="factory-chief-popover"
      data-hui-tooltip=${props.open ? "Close Chief of Staff" : "Chief of Staff"}
      @click=${() => props.handlers.onToggleOpen()}>
      ${props.open ? closeIcon : chatIcon}
    </button>
  </div>`;
}
