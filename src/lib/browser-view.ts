/**
 * Pure presentation rules for the browser live view and the chat's browser preview: fitting the Computer Use card
 * to its surface, placing the agent's pointer, tab options, the status badge and the step's icon kind, the status
 * and placeholder text, and the words a handoff, a takeover or a pasted insert uses. No sockets or DOM; the
 * controller and views supply the state.
 */
import type { BrowserHandoff, BrowserViewState } from "../api/schema/browser.ts";
import type { PickerOption } from "./picker-options.ts";

export type Size = { width: number; height: number };

/** A viewport point as a percentage of the frame, clamped to its edges. */
export function pointPosition(point: { x: number; y: number }, frame: Size): { left: number; top: number } {
  const clamp = (value: number) => Math.min(100, Math.max(0, value));
  return { left: clamp((point.x / frame.width) * 100), top: clamp((point.y / frame.height) * 100) };
}

export function browserTabOptions(state: BrowserViewState): PickerOption[] {
  return state.tabs.map((tab) => ({
    value: tab.id,
    label: `${tab.id} · ${tab.title || "Untitled"}`,
    description: tab.id === state.current ? `Agent's tab · ${tab.url}` : tab.url,
  }));
}

/** `idle`: not connected on purpose (hidden, off screen or a finished snapshot). */
export type BrowserViewConnection = "idle" | "connecting" | "live" | "reconnecting" | "disconnected" | "incompatible";

/** Whether the address bar may claim a secure page: a padlock belongs to `https:` and to nothing else. */
export function isSecureAddress(address: string): boolean {
  return /^https:\/\//iu.test(address.trim());
}

export function browserViewStatus(state: BrowserViewState | undefined, connection: BrowserViewConnection): string {
  if (connection === "idle") return "Paused";
  if (connection === "connecting") return "Connecting…";
  if (connection === "reconnecting") return "Reconnecting…";
  if (connection === "disconnected") return "Disconnected";
  if (connection === "incompatible") return "Incompatible";
  if (!state?.running) return "Browser stopped";
  if (operatorDriving(state)) return state.handoff?.by === "operator" ? "You have control" : "Your turn";
  const mode = state.mode === "windowed" ? "visible window" : "headless";
  return state.watching ? `Live · ${mode}` : `Idle · ${mode}`;
}

export function browserViewEmptyMessage(state: BrowserViewState | undefined, connection: BrowserViewConnection, enabled: boolean): string {
  if (!enabled) return "The browser tool is off. Turn it on in Settings → Tools → Browser.";
  if (connection !== "live" || !state) {
    if (connection === "disconnected") return "The live view is disconnected.";
    if (connection === "incompatible") return "The browser view is incompatible with the gateway.";
    return connection === "idle" ? "The live view is paused." : "Connecting to the browser…";
  }
  if (!state.running || state.tabs.length === 0) {
    return "No page is open in this conversation yet. When the agent opens one, it appears here live.";
  }
  return "Waiting for the page to paint…";
}

/** The frame a preview holds, with the tab it showed when it arrived. */
export type PreviewFrame = { tabId: string; title: string; pageUrl: string };

export type BrowserPreviewDisplay = {
  /** `none` hides the whole card: nothing to show and nothing coming. */
  body: "frame" | "loading" | "none";
  chip?: "live" | "connecting" | "closed";
  title: string;
  url: string;
};

/**
 * What the chat preview shows. A frame stays visible after the turn ends (and
 * dims once its tab is gone); before the first frame, a placeholder appears
 * only while the agent is working with the browser in this turn.
 */
export function browserPreviewDisplay(input: {
  view: BrowserViewState | undefined;
  frame: PreviewFrame | undefined;
  connection: BrowserViewConnection;
  live: boolean;
  pending: boolean;
}): BrowserPreviewDisplay {
  const { view, frame, connection, live, pending } = input;
  const tab = frame ? view?.tabs.find(({ id }) => id === frame.tabId) : view?.tabs.find(({ id }) => id === view.current);
  const title = tab?.title || frame?.title || (tab || frame ? "Untitled page" : "Browser");
  const url = tab?.url ?? frame?.pageUrl ?? "";
  const streaming = connection === "live" ? "live" as const : "connecting" as const;
  if (frame) {
    // Known only while connected: the tab closed or the browser stopped.
    const closed = view !== undefined && (!view.running || !tab);
    const chip = closed ? "closed" as const : live ? streaming : undefined;
    return { body: "frame", ...(chip ? { chip } : {}), title, url };
  }
  const opening = live && (pending || Boolean(view?.running && view.tabs.length > 0));
  return opening ? { body: "loading", chip: streaming, title, url } : { body: "none", title, url };
}

/** The page's ratio when no frame has said otherwise. */
export const DEFAULT_PAGE_RATIO = 16 / 10;

/** Width over height of a frame, or `DEFAULT_PAGE_RATIO` when there is none to measure. */
export function frameRatio(frame: Size | undefined): number {
  return frame && frame.width > 0 && frame.height > 0 ? frame.width / frame.height : DEFAULT_PAGE_RATIO;
}

/**
 * What a browser card spends besides its page: the card's padding, the head, its gaps, the window's chrome bar
 * and the footer. Subtracting it from the surface a card sits in is what keeps the page from cropping.
 */
export const COMPUTER_USE_CHROME_HEIGHT = 126;
/** The Work pane's tab-picker row and the gap above it. */
export const COMPUTER_USE_PICKER_HEIGHT = 38;
/** The card's own horizontal padding (14px each side). */
export const COMPUTER_USE_CARD_PADDING = 28;
/** The widest a card grows inside the Work pane; the chat card is bounded by its column instead. */
export const COMPUTER_USE_MAX_WIDTH = 720;
/** The narrowest card still readable: its head and footer need the room whatever the page's own ratio is. */
export const COMPUTER_USE_MIN_WIDTH = 220;

export type ComputerUseFit = {
  width: number;
  ratio: number;
  /** The card is taller than the box: the host lets its stage scroll rather than clip the page. */
  overflows: boolean;
};

/**
 * The card's width and its page ratio inside `box` (the surface it is centred in), so the whole card fits
 * without cropping the page, without an inner scrollbar and without upscaling a frame past its own pixels. A
 * frame too tall for `box` at the card's narrowest instead overflows it, which the host scrolls.
 */
export function fitComputerUseCard(
  box: Size,
  frame: Size | undefined,
  options: { chrome?: number; padding?: number; maxWidth?: number; minWidth?: number } = {},
): ComputerUseFit | undefined {
  const chrome = options.chrome ?? COMPUTER_USE_CHROME_HEIGHT;
  const padding = options.padding ?? COMPUTER_USE_CARD_PADDING;
  const maxWidth = options.maxWidth ?? COMPUTER_USE_MAX_WIDTH;
  const pageMinWidth = Math.max(0, (options.minWidth ?? COMPUTER_USE_MIN_WIDTH) - padding);
  const ratio = frameRatio(frame);
  const roomHeight = box.height - chrome;
  const roomWidth = Math.min(box.width, maxWidth) - padding;
  if (!(roomHeight > 0 && roomWidth > 0)) return undefined;
  // A frame smaller than the room keeps its own pixels rather than being stretched.
  const fitted = Math.min(roomWidth, roomHeight * ratio, frame && frame.width > 0 ? frame.width : Number.POSITIVE_INFINITY);
  // A tall page in a short box stops at the card's narrowest instead of shrinking its chrome off the page.
  const pageWidth = Math.max(Math.min(pageMinWidth, roomWidth), fitted);
  if (!(pageWidth >= 1 && pageWidth / ratio >= 1)) return undefined;
  return { width: Math.floor(pageWidth) + padding, ratio, overflows: pageWidth / ratio + chrome > box.height };
}

/** The badge's colour family. */
export type BrowserBadgeTone = "info" | "ok" | "danger" | "neutral";

/** The glyph beside the badge's word: `hand` while the operator holds the tab, whoever opened the wait. */
export type BrowserBadgeIcon = "spinner" | "dot" | "pause" | "check" | "x" | "hand";

export type BrowserBadge = { word: string; tone: BrowserBadgeTone; icon: BrowserBadgeIcon };

/** The Work pane's badge: the live view's own standing, with `browserViewStatus` kept for its detailed text. */
export function browserViewBadge(state: BrowserViewState | undefined, connection: BrowserViewConnection): BrowserBadge {
  if (connection === "idle") return { word: "Paused", tone: "neutral", icon: "pause" };
  if (connection === "connecting") return { word: "Connecting…", tone: "info", icon: "spinner" };
  if (connection === "reconnecting") return { word: "Reconnecting…", tone: "info", icon: "spinner" };
  if (connection === "disconnected") return { word: "Disconnected", tone: "danger", icon: "x" };
  if (connection === "incompatible") return { word: "Incompatible", tone: "danger", icon: "x" };
  if (!state?.running) return { word: "Stopped", tone: "danger", icon: "x" };
  // The tab is the operator's: the badge says whose turn it is instead of claiming the agent is live.
  if (operatorDriving(state)) {
    return state.handoff?.by === "operator"
      ? { word: "You have control", tone: "neutral", icon: "hand" }
      : { word: "Your turn", tone: "info", icon: "hand" };
  }
  if (state.watching) return { word: "Live", tone: "info", icon: "dot" };
  return { word: "Idle", tone: "neutral", icon: "pause" };
}

/** The chat card's badge, worded for the turn the preview belongs to, or for the wait it carries. */
export function browserPreviewBadge(display: BrowserPreviewDisplay, handoff?: BrowserHandoff | null): BrowserBadge {
  if (handoff) {
    return handoff.by === "operator"
      ? { word: "You have control", tone: "neutral", icon: "hand" }
      : { word: "Your turn", tone: "info", icon: "hand" };
  }
  if (display.chip === "live") return { word: "Working", tone: "info", icon: "spinner" };
  if (display.chip === "connecting") return { word: "Connecting…", tone: "info", icon: "spinner" };
  if (display.chip === "closed") return { word: "Closed", tone: "neutral", icon: "x" };
  return { word: "Done", tone: "ok", icon: "check" };
}

/** The glyph the footer's step draws; `hand` is the operator holding the tab rather than an agent step. */
export type BrowserStepIcon = "open" | "click" | "type" | "select" | "scroll" | "wait" | "check" | "pointer" | "hand";

const STEP_ICONS: Readonly<Record<string, BrowserStepIcon>> = {
  open: "open", navigate: "open", back: "open", forward: "open", reload: "open", focus: "open", close: "open",
  click: "click", hover: "click",
  type: "type", press: "type",
  select: "select",
  scroll: "scroll",
  wait: "wait",
  snapshot: "check", text: "check", screenshot: "check", console: "check",
  // The operator holding the tab: taking it, waiting for the operator, or handing it back.
  takeover: "hand", handoff: "hand", continue: "hand",
};

/** Which icon a browser action's `kind` draws; absent, resizing or an unknown kind fall back to the pointer. */
export function browserStepIcon(kind: string | undefined): BrowserStepIcon {
  // Own keys only: `STEP_ICONS[kind]` would hand back `toString` or `constructor` for an inherited name.
  return kind && Object.hasOwn(STEP_ICONS, kind) ? STEP_ICONS[kind]! : "pointer";
}

export function relativeTime(iso: string, now = Date.now()): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return "";
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes}m ago` : `${Math.round(minutes / 60)}h ago`;
}

/** True when the view is showing the tab waiting for its operator, whoever opened the wait. */
export function operatorDriving(state: BrowserViewState | undefined): boolean {
  return Boolean(state?.handoff && state.watching === state.handoff.tabId);
}

/**
 * True when the operator may take the watched tab: a live view of a running browser with a tab and no wait
 * already holding it. The agent need not be running — an idle tab is theirs to take too.
 */
export function takeoverAvailable(state: BrowserViewState | undefined, connection: BrowserViewConnection): boolean {
  return connection === "live" && Boolean(state?.running && state.watching && !state.handoff && !state.tabs.find((tab) => tab.id === state.watching)?.quarantined);
}

/**
 * A handoff's own words: what leads the strip or the card, and the sentence after it. A lease the operator took
 * has a fixed sentence of its own — the agent is stopped, so its message is not the one to show.
 */
export function handoffNotice(handoff: BrowserHandoff): { lead: string; detail: string } {
  return handoff.by === "operator"
    ? { lead: "You have control.", detail: "The agent is stopped." }
    : { lead: "Your turn.", detail: handoff.message };
}

/** The activity line while the operator drives the tab, and the tooltip that says the same at length. */
export function drivingActivity(handoff: BrowserHandoff): { line: string; tooltip: string } {
  return handoff.by === "operator"
    ? { line: "You have control; the agent is stopped.", tooltip: "You have control of this tab; the agent is stopped." }
    : { line: "You have control; the agent waits.", tooltip: "You have control of this tab; the agent waits." };
}

/** What the frame announces while the operator drives it. */
export function drivingLabel(handoff: BrowserHandoff): string {
  return handoff.by === "operator" ? "You have control of the page" : "Your turn: the agent is waiting";
}

/**
 * The text one insert to the page carries: at most 1024 code units, and nothing at all when there is nothing to
 * send. The value itself never leaves the input it was read from.
 */
export function insertableText(value: string): string | undefined {
  const text = value.slice(0, 1024);
  return text === "" ? undefined : text;
}


/** A pointer position in the operator's view as a page coordinate in the frame. */
export function operatorPoint(
  event: { clientX: number; clientY: number },
  rect: { left: number; top: number; width: number; height: number },
  frame: Size,
): { x: number; y: number } | undefined {
  if (!(rect.width > 0 && rect.height > 0 && frame.width > 0 && frame.height > 0)) return undefined;
  const clamp = (value: number, maximum: number) => Math.min(maximum, Math.max(0, Math.round(value)));
  return {
    x: clamp(((event.clientX - rect.left) / rect.width) * frame.width, frame.width),
    y: clamp(((event.clientY - rect.top) / rect.height) * frame.height, frame.height),
  };
}

/** Touch movement is measured in screen CSS pixels, before scaling to the remote page. */
export function touchMoved(start: { clientX: number; clientY: number }, at: { clientX: number; clientY: number }): boolean {
  return Math.hypot(at.clientX - start.clientX, at.clientY - start.clientY) > 4;
}

/** Midpoint and page-pixel wheel displacement for a two-finger pan. */
export function touchWheel(
  before: readonly [{ clientX: number; clientY: number }, { clientX: number; clientY: number }],
  after: readonly [{ clientX: number; clientY: number }, { clientX: number; clientY: number }],
  rect: { left: number; top: number; width: number; height: number }, frame: Size,
): { x: number; y: number; deltaX: number; deltaY: number } | undefined {
  const midpoint = (pair: typeof before) => ({ clientX: (pair[0].clientX + pair[1].clientX) / 2, clientY: (pair[0].clientY + pair[1].clientY) / 2 });
  const from = midpoint(before), to = midpoint(after);
  const point = operatorPoint(to, rect, frame);
  if (!point) return undefined;
  return { ...point, deltaX: (from.clientX - to.clientX) * frame.width / rect.width, deltaY: (from.clientY - to.clientY) * frame.height / rect.height };
}

/** Keys a page never sees as a keystroke: modifiers alone, dead keys and IME in progress. */
const INVISIBLE_KEYS: ReadonlySet<string> = new Set([
  "Shift", "Control", "Alt", "Meta", "CapsLock", "NumLock", "ScrollLock", "AltGraph", "Fn", "Dead", "Unidentified", "Process",
]);

/**
 * A KeyboardEvent as the key name the browser tool understands, or undefined
 * when the pane should leave the key alone. Modified keys become the tool's
 * chord form ("Control+a"); Shift is already in a printable character.
 */
export function operatorKey(event: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; isComposing?: boolean }): string | undefined {
  const { key } = event;
  if (event.isComposing || !key || INVISIBLE_KEYS.has(key)) return undefined;
  const modifier = event.ctrlKey ? "Control+" : event.metaKey ? "Meta+" : event.altKey ? "Alt+" : "";
  if (!modifier) return key;
  return key.length === 1 ? `${modifier}${key.toLowerCase()}` : `${modifier}${key}`;
}
