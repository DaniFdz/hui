/** Public screen-view payloads: whether this gateway can capture its own screen, the view's start/stop control,
 * the one-use connection it opens and the state message its socket sends. A screen has no conversation. */
import { Type, type Static } from "typebox";

/** What captures the frames. `screencapture` is macOS, `grim` is Wayland, `x11grab` and `gdigrab` are ffmpeg's
 * X11 and Windows inputs. */
export const ScreenBackend = Type.Union([
  Type.Literal("screencapture"), Type.Literal("grim"), Type.Literal("x11grab"), Type.Literal("gdigrab"),
], { $id: "ScreenBackend" });
export type ScreenBackend = Static<typeof ScreenBackend>;

/** The platform's own answer where it has one: Screen Recording on macOS. Linux answers `unknown`, because its
 * display server decides per connection instead of granting a process a permission. */
export const ScreenPermission = Type.Union([
  Type.Literal("granted"), Type.Literal("denied"), Type.Literal("unknown"),
], { $id: "ScreenPermission" });
export type ScreenPermission = Static<typeof ScreenPermission>;

/** The captured display, read from a decoded frame: what the screen is, not what frames are scaled to. */
export const ScreenDisplay = Type.Object({ width: Type.Number(), height: Type.Number() }, { $id: "ScreenDisplay" });
export type ScreenDisplay = Static<typeof ScreenDisplay>;

/**
 * Whether this gateway can capture its own screen, and with what. `reason` is the sentence to show when nothing can
 * capture, or why a capture that was running stopped; `maxWidth` and `intervalMs` are the caps every viewer shares.
 * Reading it starts nothing.
 */
export const ScreenStatus = Type.Object({
  available: Type.Boolean(), backend: Type.Optional(ScreenBackend), permission: ScreenPermission, reason: Type.Optional(Type.String()),
  display: Type.Optional(ScreenDisplay), maxWidth: Type.Number(), intervalMs: Type.Number(),
}, { $id: "ScreenStatus" });
export type ScreenStatus = Static<typeof ScreenStatus>;

/** `start` starts the loop if a viewer is connected; `stop` ends it for every viewer and is idempotent. */
export const ScreenControl = Type.Object({ action: Type.Union([Type.Literal("start"), Type.Literal("stop")]) }, { $id: "ScreenControl" });
export type ScreenControl = Static<typeof ScreenControl>;

/** What a screen socket sends on connect and whenever it changes. The frames that follow are binary. */
export const ScreenViewState = Type.Object({
  type: Type.Literal("state"), capturing: Type.Boolean(), backend: Type.Optional(ScreenBackend), permission: ScreenPermission,
  reason: Type.Optional(Type.String()), display: Type.Optional(ScreenDisplay), maxWidth: Type.Number(), intervalMs: Type.Number(),
  viewers: Type.Number(),
}, { $id: "ScreenViewState" });
export type ScreenViewState = Static<typeof ScreenViewState>;

/** The socket a view opens: a single-use ticket that expires, owning no conversation because a screen has none. */
export const ScreenViewConnection = Type.Object({ url: Type.String() }, { $id: "ScreenViewConnection" });
export type ScreenViewConnection = Static<typeof ScreenViewConnection>;

export const ScreenError = Type.Object({ error: Type.String() }, { $id: "ScreenError" });
export type ScreenError = Static<typeof ScreenError>;

export const routeSchemas = [
  { method: "GET", path: "/__hui/screen", response: ScreenStatus },
  { method: "POST", path: "/__hui/screen", request: ScreenControl, response: ScreenStatus },
  { method: "POST", path: "/__hui/screen/connect", response: ScreenViewConnection },
  { method: "WS", path: "/__hui/screen-stream", response: ScreenViewState, events: ScreenViewState },
];
