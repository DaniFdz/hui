/**
 * The screen view's rules, kept pure so they can be read without a socket: the status line and its tone, the sentence a
 * platform's permission needs, when Start and Stop are offered, and what an unavailable gateway says instead of an empty
 * frame. Wording and layout stay here; the socket and the frames belong to `api/screen.ts` and `components/screen-pane.ts`.
 */
import type { ScreenBackend, ScreenPermission, ScreenStatus, ScreenViewState } from "../api/schema/screen.ts";

/** Where the view's socket stands: no attempt yet, dialling, open, or given up until the operator retries. */
export type ScreenConnection = "idle" | "connecting" | "live" | "disconnected";
export type ScreenTone = "idle" | "live" | "waiting" | "error";
export type ScreenStatusText = { text: string; tone: ScreenTone };

const BACKEND_LABELS: Record<ScreenBackend, string> = {
  screencapture: "macOS",
  grim: "Wayland",
  x11grab: "X11",
  gdigrab: "Windows",
};

/** How the capture is named when it has a name: "X11", not "x11grab". */
export function screenBackendLabel(backend: ScreenBackend | undefined): string | undefined {
  return backend ? BACKEND_LABELS[backend] : undefined;
}

/**
 * What the view says about itself. A gateway that cannot capture says why and nothing else, because a frame that never
 * arrives must not look like a slow screen. A socket that dropped says so instead of pretending the screen is still.
 */
export function screenStatusText(input: { connection: ScreenConnection; status?: ScreenStatus; state?: ScreenViewState }): ScreenStatusText {
  const { connection, status, state } = input;
  if (connection === "connecting") return { text: "Connecting…", tone: "waiting" };
  if (connection === "disconnected") return { text: "Disconnected · the last frame stays", tone: "error" };
  const available = status?.available ?? false;
  if (!available) return { text: status?.reason ?? "This gateway cannot capture its screen.", tone: "error" };
  const backend = screenBackendLabel(state?.backend ?? status?.backend);
  const display = state?.display ?? status?.display;
  const size = display ? ` · ${display.width}×${display.height}` : "";
  const capturing = state?.capturing ?? false;
  // A capture that failed says why instead of looking ready: "Ready" with a live-looking frame would be a lie.
  if (!capturing && state?.reason) return { text: state.reason, tone: "error" };
  if (!capturing) return { text: `Ready${backend ? ` · ${backend}` : ""}${size}`, tone: "idle" };
  return { text: `Live${backend ? ` · ${backend}` : ""}${size}`, tone: "live" };
}

/**
 * The platform's own permission, where this view can read one. Only macOS gates a process: Linux's display server
 * decides per connection and Windows has no prompt for an interactive session, so both say nothing here.
 */
export function screenPermissionNote(permission: ScreenPermission): string | undefined {
  if (permission === "granted") return undefined;
  if (permission === "denied") return "Allow Screen Recording for HUI in System Settings → Privacy & Security, then restart the gateway.";
  return undefined;
}

/** The sentence to show instead of a frame, when there is nothing to show. */
export function screenEmptyMessage(status: ScreenStatus | undefined): string | undefined {
  if (!status) return undefined;
  if (!status.available) return status.reason ?? "This gateway cannot capture its screen.";
  return undefined;
}

/** Start is offered when the gateway can capture and the loop is not running, and never on a gateway that cannot. */
export function screenOffersStart(status: ScreenStatus | undefined, state: ScreenViewState | undefined): boolean {
  if (!status?.available) return false;
  return !(state?.capturing ?? false);
}

/** Stop is offered while frames run; on a gateway that cannot capture there is nothing to stop. */
export function screenOffersStop(status: ScreenStatus | undefined, state: ScreenViewState | undefined): boolean {
  if (!status?.available) return false;
  return state?.capturing ?? false;
}

/** What the frame is, said once under it: the operator's own machine, read-only. */
export function screenFrameCaption(status: ScreenStatus | undefined): string {
  return status?.available ? "The gateway host's screen · read only" : "The gateway host’s screen";
}

/** How many views share the loop: one device-wide capture, so the number is the device's watchers, not a conversation's. */
export function screenViewerNote(state: ScreenViewState | undefined): string | undefined {
  if (!state || state.viewers <= 1) return undefined;
  return `${state.viewers} views are watching this screen`;
}
