/**
 * The Software Factory's collapsible, resizable right sidebar for talking directly with General Chief in HUI's native
 * session chat style. Borrows HUI's Work pane / session sidebar chrome (`hui-side-panel`) with a drag-resize edge and
 * collapses to a slim vertical rail that reopens on click. The live embedded `<hui-app embedded-pane>` session is
 * passed in as `chiefChat` by `src/hui-app.ts` so this view stays pure and free of controller/app imports.
 */
import { html, nothing, type TemplateResult } from "lit";
import type { FactoryChiefResponse } from "../api/schema/factory.ts";

export const FACTORY_SIDEBAR_MIN_WIDTH = 300;
export const FACTORY_SIDEBAR_MAX_WIDTH = 680;
export const FACTORY_SIDEBAR_DEFAULT_WIDTH = 400;

export type FactorySidebarHandlers = {
  onToggleSidebar: () => void;
  onResizeSidebar: (widthPx: number) => void;
  onOpenChief: () => void;
  onOpenSession: (sessionId: string) => void;
};

export type FactorySidebarProps = {
  chief: FactoryChiefResponse | undefined;
  chiefLoading: boolean;
  chiefError: string;
  /** The embedded live Chief of Staff session chat rendered by `src/hui-app.ts`. */
  chiefChat: TemplateResult | undefined;
  width: number;
  handlers: FactorySidebarHandlers;
};

const chatIcon = html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`;
const expandIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>`;

function startResize(event: PointerEvent, currentWidth: number, onResize: (widthPx: number) => void): void {
  event.preventDefault();
  const handle = event.currentTarget as HTMLElement;
  const startX = event.clientX;
  const startWidth = currentWidth;
  handle.setPointerCapture?.(event.pointerId);

  const onMove = (moveEvent: PointerEvent) => {
    const delta = startX - moveEvent.clientX;
    const clamped = Math.max(FACTORY_SIDEBAR_MIN_WIDTH, Math.min(FACTORY_SIDEBAR_MAX_WIDTH, Math.round(startWidth + delta)));
    onResize(clamped);
  };
  const onEnd = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onEnd);
    window.removeEventListener("pointercancel", onEnd);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onEnd);
  window.addEventListener("pointercancel", onEnd);
}

/** The live Chief of Staff right sidebar with drag-resize handle and session-style embedded chat. */
export function renderFactorySidebar(props: FactorySidebarProps): TemplateResult {
  const chief = props.chief;
  return html`<aside id="factory-sidebar" class="hui-side-panel factory-sidebar factory-sidebar--session"
    data-testid="factory-sidebar" aria-label="Chief of Staff"
    style=${`--factory-sidebar-width:${props.width}px`}>
    <div class="factory-sidebar__resizer" role="separator" aria-orientation="vertical" aria-label="Resize Chief of Staff sidebar"
      tabindex="0"
      @pointerdown=${(event: PointerEvent) => startResize(event, props.width, props.handlers.onResizeSidebar)}
      @keydown=${(event: KeyboardEvent) => {
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          props.handlers.onResizeSidebar(Math.min(FACTORY_SIDEBAR_MAX_WIDTH, props.width + 24));
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          props.handlers.onResizeSidebar(Math.max(FACTORY_SIDEBAR_MIN_WIDTH, props.width - 24));
        }
      }}></div>
    <header class="hui-side-panel__header factory-sidebar__head">
      <div class="factory-sidebar__identity">
        <span class="factory-sidebar__icon">${chatIcon}</span>
        <h2 class="hui-side-panel__title">Chief of Staff</h2>
      </div>
      <div class="factory-sidebar__head-actions">
        ${chief ? html`<button type="button" class="btn btn--ghost btn--icon hui-side-panel__icon-btn"
          data-testid="factory-open-chief-session" aria-label="Open full conversation" data-hui-tooltip="Open full conversation"
          @click=${() => props.handlers.onOpenSession(chief.sessionId)}>${expandIcon}</button>` : nothing}
        <button type="button" class="btn btn--ghost btn--icon hui-side-panel__icon-btn"
          data-testid="factory-sidebar-collapse" aria-label="Hide Chief of Staff sidebar" data-hui-tooltip="Hide sidebar"
          aria-expanded="true" @click=${() => props.handlers.onToggleSidebar()}>×</button>
      </div>
    </header>
    <div class="factory-sidebar__chat" data-testid="factory-sidebar-chief">
      ${props.chiefError
        ? html`<div class="factory-sidebar__state">
            <p class="factory-error" role="alert">${props.chiefError}</p>
            <button type="button" class="btn btn--sm" data-testid="factory-open-chief"
              ?disabled=${props.chiefLoading} @click=${() => props.handlers.onOpenChief()}>Retry</button>
          </div>`
        : props.chiefChat
          ? props.chiefChat
          : html`<div class="factory-sidebar__state">
              <p class="factory-empty" role="status">${props.chiefLoading ? "Connecting to Chief of Staff…" : "Chief of Staff is ready."}</p>
              ${!props.chiefLoading ? html`<button type="button" class="btn btn--sm primary" data-testid="factory-open-chief"
                @click=${() => props.handlers.onOpenChief()}>Start conversation</button>` : nothing}
            </div>`}
    </div>
  </aside>`;
}

/** The collapsed rail left behind when the Chief of Staff sidebar is hidden. */
export function renderFactorySidebarRail(handlers: Pick<FactorySidebarHandlers, "onToggleSidebar">): TemplateResult {
  return html`<aside class="factory-sidebar-rail" data-testid="factory-sidebar-collapsed">
    <button type="button" class="btn btn--ghost btn--icon" data-testid="factory-sidebar-expand"
      aria-label="Show Chief of Staff sidebar" data-hui-tooltip="Show Chief of Staff" aria-expanded="false"
      @click=${() => handlers.onToggleSidebar()}>${chatIcon}</button>
    <span class="factory-sidebar-rail__label">Chief</span>
  </aside>`;
}
