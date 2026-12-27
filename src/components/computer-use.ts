/**
 * The shared "computer use" card markup both browser hosts draw: the head with the browser's globe, the agent
 * name, the model and the status badge, the browser window with its chrome bar, the page inside the viewport its
 * host frames, the agent's arrow cursor with its name flag, and the footer with the agent's latest step. Pure
 * templates and small icons only:
 * the chat card (`components/browser-preview.ts`) and the Work pane view (`components/browser-pane.ts`) own the
 * state, the wording their surface needs and their controls; the rules behind the badge and the step icon live
 * in `lib/browser-view.ts`. The hosts also slot their own rows in: notices above the window and an extra row
 * under the page, so their wording (a handoff, a paused stream, a refused input) stays with them. No decorators:
 * the chat view's tests also load this module in Node.
 */
import { html, nothing, svg, type TemplateResult } from "lit";
import { keyed } from "lit/directives/keyed.js";
import { icons } from "../lib/icons.ts";
import { isSecureAddress, relativeTime, type BrowserBadge, type BrowserBadgeIcon, type BrowserStepIcon } from "../lib/browser-view.ts";
import { renderProviderBrandIcon } from "../lib/provider-icons.ts";

/** The model the conversation runs on, when one is known: its provider brands the icon. */
export type ComputerUseModel = { provider: string; name: string };

/** Where the agent's pointer sits, as percentages of the page, and which click this is. */
export type ComputerUsePointer = { left: number; top: number; key: number };

const AGENT_NAME = "Browser agent";

/** 16-unit stroke shell for the card's own simple glyphs; CSS sizes each one. */
function glyph(body: ReturnType<typeof svg>): TemplateResult {
  return html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}

const lockGlyph = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.6" y="7" width="8.8" height="6.4" rx="1.4" /><path d="M5.6 7V5.2a2.4 2.4 0 0 1 4.8 0V7" /></svg>`;

/** The neutral glyph for a page the card cannot call secure: http, file, about:blank and the like. */
const pageGlyph = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.8" /><path d="M2.4 8h11.2" /><path d="M8 2.2c1.6 1.7 2.4 3.6 2.4 5.8S9.6 12.1 8 13.8C6.4 12.1 5.6 10.2 5.6 8S6.4 3.9 8 2.2z" /></svg>`;

/** The address bar's glyph: a padlock only for an https address, a neutral page everywhere else. */
function addressGlyph(address: string) {
  return isSecureAddress(address) ? lockGlyph : pageGlyph;
}

const pauseGlyph = html`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5.8 4v8M10.2 4v8" /></svg>`;

/** A raised hand: the operator holds the tab, so the badge stops claiming the agent is live. */
const handGlyph = glyph(svg`<path d="M5.4 9.4V4.8a1 1 0 0 1 2 0v3.6" /><path d="M7.4 8.4V3.8a1 1 0 0 1 2 0v4.6" /><path d="M9.4 8.4V4.6a1 1 0 0 1 2 0v3.8" /><path d="M11.4 8.6V6.8a1 1 0 0 1 2 0v2.6c0 1.9-1.5 3.4-3.4 3.4h-1c-1.3 0-2.5-.7-3.2-1.8L4.1 8.9a1.1 1.1 0 0 1 1.9-1.1l.9 1.5" />`);

/** The step glyphs the footer draws, one per kind of thing the agent did; `hand` is the operator driving. */
const STEP_GLYPHS: Readonly<Record<BrowserStepIcon, TemplateResult>> = {
  hand: handGlyph,
  pointer: glyph(svg`<path d="M4.6 2.4v9.7l2.6-2.2 1.8 3.5 1.7-.8-1.8-3.4 3.5-.3z" />`),
  // A click reads as the pointer pressing: the same arrow, with its point marked.
  click: glyph(svg`<path d="M4.6 2.4v9.7l2.6-2.2 1.8 3.5 1.7-.8-1.8-3.4 3.5-.3z" /><path d="M11.6 3.2 12.8 2M12.6 5.6h1.8" />`),
  type: glyph(svg`<rect x="1.6" y="4" width="12.8" height="8" rx="1.6" /><path d="M4.4 6.6h.01M6.9 6.6h.01M9.4 6.6h.01M11.6 6.6h.01M5.4 9.6h5.2" />`),
  select: glyph(svg`<path d="M2.2 4.6h6.6M2.2 8h4.6M2.2 11.4h3.2" /><path d="m11 6.4 2 2-2 2" />`),
  scroll: glyph(svg`<rect x="4.8" y="1.8" width="6.4" height="12.4" rx="3.2" /><path d="M8 4.4v2.4" />`),
  wait: glyph(svg`<circle cx="8" cy="8" r="5.8" /><path d="M8 5v3.2l2 1.4" />`),
  open: glyph(svg`<circle cx="8" cy="8" r="5.8" /><path d="M2.4 8h11.2" /><path d="M8 2.2c1.6 1.7 2.4 3.6 2.4 5.8S9.6 12.1 8 13.8C6.4 12.1 5.6 10.2 5.6 8S6.4 3.9 8 2.2z" />`),
  check: glyph(svg`<circle cx="8" cy="8" r="5.8" /><path d="m5.5 8.2 1.9 1.9 3.3-3.8" />`),
};

const BADGE_GLYPHS: Readonly<Record<BrowserBadgeIcon, TemplateResult>> = {
  spinner: html`<span class="hui-cu__spin" aria-hidden="true"></span>`,
  dot: html`<span class="hui-cu__pulse" aria-hidden="true"></span>`,
  pause: pauseGlyph,
  check: icons.check,
  x: icons.circleX,
  hand: handGlyph,
};

/** The card's mark: the browser's globe, the same glyph the Work pane's Browser tab carries. */
export function renderBrowserMark(): TemplateResult {
  return html`<span class="hui-cu__mark" aria-hidden="true">${icons.globe}</span>`;
}

/** The badge: a glyph and a word, in its tone's colours; the longer status is its tooltip and its spoken name. */
export function renderBadge(badge: BrowserBadge, tooltip?: string): TemplateResult {
  return html`<span class="hui-cu__state hui-cu__state--${badge.tone}" role="status"
    data-hui-tooltip=${tooltip || nothing} aria-label=${tooltip || nothing}
    >${BADGE_GLYPHS[badge.icon]}<span class="hui-cu__state-word">${badge.word}</span></span
  >`;
}

export type ComputerUseHead = {
  model?: ComputerUseModel;
  badge: BrowserBadge;
  badgeTooltip?: string;
};

export function renderComputerUseHead(head: ComputerUseHead): TemplateResult {
  return html`<div class="hui-cu__head">
    ${renderBrowserMark()}
    <span class="hui-cu__agent">${AGENT_NAME}</span>
    ${head.model
      ? html`<span class="hui-cu__model"
          >${renderProviderBrandIcon(head.model.provider, "hui-cu__brand")}<span class="hui-cu__model-name">${head.model.name}</span></span
        >`
      : nothing}
    ${renderBadge(head.badge, head.badgeTooltip)}
  </div>`;
}

/**
 * The page the operator drives: the whole frame area, focusable, taking the pointer, wheel, keys and paste. The
 * host decides when the page is theirs (`drivingLabel`, once the tab waits for them) and owns every handler.
 */
export type ComputerUsePageInteraction = {
  label: string;
  down: (event: PointerEvent) => void;
  move: (event: PointerEvent) => void;
  up: (event: PointerEvent) => void;
  cancel: (event: PointerEvent) => void;
  wheel: (event: WheelEvent) => void;
  key: (event: KeyboardEvent) => void;
  paste: (event: ClipboardEvent) => void;
  contextMenu: (event: MouseEvent) => void;
};

export type ComputerUseWindow = {
  /** What the address bar shows; the browser's own URL or an honest fallback. */
  address: string;
  /** The page's title (or title and URL), shown as the address bar's tooltip. */
  addressTooltip?: string;
  /** Page width over height. */
  ratio: number;
  page: unknown;
  /** Opening the page in the Work pane: the page itself becomes the button. */
  onPageClick?: () => void;
  /** The button's accessible name, when the page is clickable. */
  pageLabel?: string;
  /** The page the operator drives: a div, never a button, carrying every control the tab takes. */
  interaction?: ComputerUsePageInteraction;
};

export function renderComputerUseWindow(win: ComputerUseWindow): TemplateResult {
  const pageStyle = `aspect-ratio:${win.ratio}`;
  const interaction = win.interaction;
  const page = interaction
    // A page the operator drives is never a button: the page is their input surface itself.
    ? html`<div class="hui-cu__page hui-cu__page--driving" style=${pageStyle} tabindex="0" aria-label=${interaction.label}
        @pointerdown=${interaction.down}
        @pointermove=${interaction.move}
        @pointerup=${interaction.up}
        @pointercancel=${interaction.cancel}
        @wheel=${interaction.wheel}
        @keydown=${interaction.key}
        @paste=${interaction.paste}
        @contextmenu=${interaction.contextMenu}>
        ${win.page}
      </div>`
    : win.onPageClick
      ? html`<button type="button" class="hui-cu__page hui-cu__page--open" style=${pageStyle} aria-label=${win.pageLabel ?? nothing} @click=${win.onPageClick}>
          ${win.page}
        </button>`
      : html`<div class="hui-cu__page" style=${pageStyle}>${win.page}</div>`;
  return html`<div class="hui-cu__window">
    <div class="hui-cu__bar">
      <span class="hui-cu__dots" aria-hidden="true"><span class="hui-cu__dot"></span><span class="hui-cu__dot"></span><span class="hui-cu__dot"></span></span>
      <span class="hui-cu__url" data-hui-tooltip=${win.addressTooltip || nothing}
        ><span class="hui-cu__glyph" aria-hidden="true">${addressGlyph(win.address)}</span><span class="hui-cu__address">${win.address}</span></span
      >
      <span class="hui-cu__bar-end" aria-hidden="true"></span>
    </div>
    <div class="hui-cu__viewport" style=${`--hui-cu-ratio:${win.ratio}`}>${page}</div>
  </div>`;
}

/** The agent's arrow cursor and its name flag, at the pointer's place on the page. Spans only: the page is a
 * button whenever clicking it opens the Work pane, and a div would not be valid inside it. */
export function renderBrowserCursor(pointer: ComputerUsePointer) {
  return keyed(
    pointer.key,
    html`<span class="hui-cu__cursor" aria-hidden="true" style=${`left:${pointer.left}%;top:${pointer.top}%;--hui-cu-x:${pointer.left}`}>
      <svg class="hui-cu__arrow" width="15" height="18" viewBox="0 0 15 18" aria-hidden="true">
        <path
          d="M1.8 1.6 12.4 9.4 7.5 10.2 10.1 15.2 7.6 16.4 5 11.4 1.8 14Z"
          fill="var(--text-strong)"
          stroke="var(--card)"
          stroke-width="1.4"
          stroke-linejoin="round"
        />
      </svg>
      <span class="hui-cu__flag">${AGENT_NAME}</span>
    </span>`,
  );
}

/** A muted note where the footer would name a step: nothing to report yet. */
export function renderComputerUseNote(text: string): TemplateResult {
  return html`<span class="hui-cu__step hui-cu__step--note" data-hui-tooltip=${text}>${text}</span>`;
}

export type ComputerUseFoot = {
  /** The latest step: its glyph, its text, the longer wording its tooltip carries, and when it happened. */
  step?: { icon: BrowserStepIcon; label: string; tooltip?: string; busy?: boolean; time?: { at: string; now: number } };
  /** Muted wording on the left where there is no step to name (the Work pane's "View only" note). */
  note?: string;
  /** The host's own quiet buttons, on the right. */
  controls?: unknown;
};

export function renderComputerUseFoot(foot: ComputerUseFoot): TemplateResult {
  const { step } = foot;
  const left = step
    ? html`<span class="hui-cu__now"
        ><span class="hui-cu__kind" aria-hidden="true">${STEP_GLYPHS[step.icon]}</span
        ><span class="hui-cu__step${step.busy ? " hui-cu__step--busy" : ""}" data-hui-tooltip=${step.tooltip ?? step.label}>${step.label}</span></span
      >`
    : html`<span class="hui-cu__now">${foot.note ? renderComputerUseNote(foot.note) : nothing}</span>`;
  // No live region here: the footer's relative time ticks on a clock, and the badge's own `role="status"` is the
  // one announcement.
  return html`<div class="hui-cu__foot">
    ${left}${step?.time ? html`<span class="hui-cu__tail"><time datetime=${step.time.at}>${relativeTime(step.time.at, Math.max(step.time.now, Date.parse(step.time.at) || 0))}</time>${foot.controls ?? nothing}</span>` : html`<span class="hui-cu__tail">${foot.controls ?? nothing}</span>`}
  </div>`;
}

export type ComputerUseCard = {
  model?: ComputerUseModel;
  badge: BrowserBadge;
  badgeTooltip?: string;
  /** A test id for the host's own surface proof (the Work pane's card). */
  testId?: string;
  /** A row between the head and the window: the Work pane's tab picker. */
  toolbar?: unknown;
  /** Rows above the window: the host's notices (input paused, a handoff, an incompatible gateway). */
  notices?: unknown;
  address: string;
  addressTooltip?: string;
  ratio: number;
  page: unknown;
  onPageClick?: () => void;
  pageLabel?: string;
  /** The page the operator drives: the window's page becomes the control they act on. */
  interaction?: ComputerUsePageInteraction;
  /** A row below the window: the chat card's handoff strip. */
  extra?: unknown;
  foot?: unknown;
  /** Classes the host keeps for its own selectors (`hui-browser-preview`, closing state). */
  className?: string;
};

/** The whole card: head, optional toolbar, optional notices, the browser window and the footer. */
export function renderComputerUseCard(card: ComputerUseCard): TemplateResult {
  const className = ["hui-cu", card.className ?? ""].filter(Boolean).join(" ");
  return html`<div class=${className} data-testid=${card.testId ?? nothing}>
    ${renderComputerUseHead(card)} ${card.toolbar ?? nothing} ${card.notices ?? nothing}
    ${renderComputerUseWindow(card)} ${card.extra ?? nothing} ${card.foot ?? nothing}
  </div>`;
}
