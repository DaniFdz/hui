/** Public managed-browser status, live-view JSON messages and control payloads. */
import { Type, type Static } from "typebox";

export const BrowserTabView = Type.Object({
  id: Type.String(), ownerSessionId: Type.String(), ownerTitle: Type.String(), title: Type.String(), url: Type.String(),
}, { $id: "BrowserTabView" });
export type BrowserTabView = Static<typeof BrowserTabView>;

export const BrowserExecutableView = Type.Object({
  path: Type.String(), name: Type.String(), source: Type.Union([Type.Literal("configured"), Type.Literal("detected")]),
}, { $id: "BrowserExecutableView" });
export type BrowserExecutableView = Static<typeof BrowserExecutableView>;

export const BrowserState = Type.Union([
  Type.Literal("stopped"), Type.Literal("starting"), Type.Literal("running"), Type.Literal("stopping"),
], { $id: "BrowserState" });
export type BrowserState = Static<typeof BrowserState>;

export const BrowserStatus = Type.Object({
  enabled: Type.Boolean(), headless: Type.Boolean(), executablePath: Type.String(), executable: Type.Union([BrowserExecutableView, Type.Null()]),
  executableError: Type.String(), state: BrowserState, mode: Type.Optional(Type.Union([Type.Literal("headless"), Type.Literal("windowed")])),
  version: Type.Optional(Type.String()), startedAt: Type.Optional(Type.String()), profileDir: Type.String(), lastError: Type.String(), tabs: Type.Array(BrowserTabView),
}, { $id: "BrowserStatus" });
export type BrowserStatus = Static<typeof BrowserStatus>;

export const BrowserViewTab = Type.Object({
  id: Type.String(), title: Type.String(), url: Type.String(), quarantined: Type.Optional(Type.Boolean()),
  inputOutcome: Type.Optional(Type.Object({ cancelled: Type.Number(), dropped: Type.Number(), uncertain: Type.Boolean(), releaseUnconfirmed: Type.Boolean() })),
}, { $id: "BrowserViewTab" });
export type BrowserViewTab = Static<typeof BrowserViewTab>;

/** A tab waiting for the operator: `by` says whether the agent handed it over and waits, or the operator took it
 * and the agent's run was stopped. */
export const BrowserHandoff = Type.Object({
  tabId: Type.String(), message: Type.String(), since: Type.String(), inputDeadline: Type.Optional(Type.String()),
  by: Type.Union([Type.Literal("agent"), Type.Literal("operator")]),
}, { $id: "BrowserHandoff" });
export type BrowserHandoff = Static<typeof BrowserHandoff>;

export const BrowserViewState = Type.Object({
  running: Type.Boolean(), mode: Type.Optional(Type.Union([Type.Literal("headless"), Type.Literal("windowed")])), tabs: Type.Array(BrowserViewTab),
  current: Type.Union([Type.String(), Type.Null()]), watching: Type.Union([Type.String(), Type.Null()]), following: Type.Boolean(),
  handoff: Type.Union([BrowserHandoff, Type.Null()]),
}, { $id: "BrowserViewState" });
export type BrowserViewState = Static<typeof BrowserViewState>;

export const BrowserViewAction = Type.Object({
  tabId: Type.String(),
  /** Step kind: the browser action (`open`, `snapshot`, `screenshot`…) or the act kind (`click`, `type`…). */
  kind: Type.Optional(Type.String()),
  text: Type.String(), point: Type.Optional(Type.Object({ x: Type.Number(), y: Type.Number() })), at: Type.String(),
}, { $id: "BrowserViewAction" });
export type BrowserViewAction = Static<typeof BrowserViewAction>;

export const BrowserViewClipboard = Type.Object({ type: Type.Literal("clipboard"), text: Type.String() }, { $id: "BrowserViewClipboard" });
export type BrowserViewClipboard = Static<typeof BrowserViewClipboard>;

export const BrowserViewMessage = Type.Union([
  Type.Object({ type: Type.Literal("state"), ...BrowserViewState.properties }),
  Type.Object({ type: Type.Literal("action"), ...BrowserViewAction.properties }),
  BrowserViewClipboard,
  Type.Object({ type: Type.Literal("input"), seq: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }), accepted: Type.Boolean(), reason: Type.Optional(Type.String()) }),
], { $id: "BrowserViewMessage" });
export type BrowserViewMessage = Static<typeof BrowserViewMessage>;

const leaseIdentity = { since: Type.String(), by: Type.Union([Type.Literal("agent"), Type.Literal("operator")]), seq: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })) };

/** What a browser view sends back: pick a tab, take one from the agent, or drive the tab the operator holds.
 * Input is only applied while that tab waits for the operator, and only by the conversation that owns it. */
export const BrowserViewControl = Type.Union([
  Type.Object({ action: Type.Literal("select"), tabId: Type.Union([Type.String(), Type.Null()]) }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal("takeover"), tabId: Type.String() }, { additionalProperties: false }),
  Type.Object({ action: Type.Literal("copy"), tabId: Type.String(), ...leaseIdentity }),
  // The published schema has no length keywords; the transport enforces 1–1024 code units.
  Type.Object({ action: Type.Literal("insert"), tabId: Type.String(), ...leaseIdentity, text: Type.String() }),
  Type.Object({
    action: Type.Literal("pointer"), tabId: Type.String(), ...leaseIdentity,
    kind: Type.Union([Type.Literal("move"), Type.Literal("down"), Type.Literal("up")]),
    x: Type.Number(), y: Type.Number(), button: Type.Union([Type.Literal("left"), Type.Literal("right")]),
    clickCount: Type.Optional(Type.Number()),
  }),
  Type.Object({ action: Type.Literal("wheel"), tabId: Type.String(), ...leaseIdentity, x: Type.Number(), y: Type.Number(), deltaX: Type.Number(), deltaY: Type.Number() }),
  Type.Object({ action: Type.Literal("key"), tabId: Type.String(), ...leaseIdentity, key: Type.String() }),
  Type.Object({ action: Type.Literal("continue"), tabId: Type.String(), ...leaseIdentity }),
], { $id: "BrowserViewControl" });
export type BrowserViewControl = Static<typeof BrowserViewControl>;

/** A cumulative frame acknowledgement, scoped to this socket's current tab. */
export const BrowserFrameAck = Type.Object({ f: Type.Integer({ minimum: 0, maximum: 0xffffffff }) }, { $id: "BrowserFrameAck", additionalProperties: false });
export const BrowserStreamControl = Type.Union([BrowserViewControl, BrowserFrameAck], { $id: "BrowserStreamControl" });

/** A stored site secret as any route may see it: never its value. */
export const BrowserSecretView = Type.Object({ name: Type.String(), origin: Type.String(), createdAt: Type.String() }, { $id: "BrowserSecretView" });
export type BrowserSecretView = Static<typeof BrowserSecretView>;

export const BrowserSecrets = Type.Object({ secrets: Type.Array(BrowserSecretView) }, { $id: "BrowserSecrets" });
export type BrowserSecrets = Static<typeof BrowserSecrets>;

export const BrowserSecretInput = Type.Object({ name: Type.String(), origin: Type.String(), value: Type.String() }, { $id: "BrowserSecretInput" });
export type BrowserSecretInput = Static<typeof BrowserSecretInput>;

export const BrowserSecretRemoval = Type.Object({ name: Type.String() }, { $id: "BrowserSecretRemoval" });
export type BrowserSecretRemoval = Static<typeof BrowserSecretRemoval>;

export const BrowserControl = Type.Object({ action: Type.Union([Type.Literal("start"), Type.Literal("stop")]) }, { $id: "BrowserControl" });
export type BrowserControl = Static<typeof BrowserControl>;

/** The operator's exported login to read: an absolute path to the cookie file, never its contents. */
export const BrowserCookieImport = Type.Object({ path: Type.String() }, { $id: "BrowserCookieImport" });
export type BrowserCookieImport = Static<typeof BrowserCookieImport>;

/** What an import did: counts and domains only, so no cookie's name or value can be answered back. */
export const BrowserCookieImportReport = Type.Object({
  imported: Type.Number(), expired: Type.Number(), domains: Type.Array(Type.String()),
  applied: Type.Union([Type.Literal("now"), Type.Literal("next-start")]), message: Type.String(),
}, { $id: "BrowserCookieImportReport" });
export type BrowserCookieImportReport = Static<typeof BrowserCookieImportReport>;

export const BrowserViewConnection = Type.Object({ url: Type.String(), protoMin: Type.Integer({ minimum: 1 }), protoMax: Type.Integer({ minimum: 1 }) }, { $id: "BrowserViewConnection" });
export type BrowserViewConnection = Static<typeof BrowserViewConnection>;

export const BrowserPreview = Type.Object({ image: Type.String() }, { $id: "BrowserPreview" });
export type BrowserPreview = Static<typeof BrowserPreview>;

export const BrowserError = Type.Object({ error: Type.String() }, { $id: "BrowserError" });
export type BrowserError = Static<typeof BrowserError>;

export const routeSchemas = [
  { method: "GET", path: "/__hui/browser", response: BrowserStatus },
  { method: "POST", path: "/__hui/browser", request: BrowserControl, response: BrowserStatus },
  { method: "POST", path: "/__hui/browser/cookies", request: BrowserCookieImport, response: BrowserCookieImportReport },
  { method: "GET", path: "/__hui/browser/secrets", response: BrowserSecrets },
  { method: "POST", path: "/__hui/browser/secrets", request: BrowserSecretInput, response: BrowserSecrets },
  { method: "POST", path: "/__hui/browser/secrets/remove", request: BrowserSecretRemoval, response: BrowserSecrets },
  { method: "GET", path: "/__hui/browser/tabs/:tab/preview", response: BrowserPreview },
  { method: "POST", path: "/__hui/sessions/:id/browser/connect", response: BrowserViewConnection },
  { method: "WS", path: "/__hui/browser-stream", request: BrowserStreamControl, response: BrowserViewMessage, events: BrowserViewMessage },
];
