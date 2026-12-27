/** Public HUI settings payloads, including browser and VS Code preferences. */
import { Type, type Static } from "typebox";
import { ThinkingLevel } from "./sessions.ts";

export const VscodeProviderPreference = Type.Union([
  Type.Literal("auto"), Type.Literal("configured"), Type.Literal("desktop"), Type.Literal("managed"), Type.Literal("path"),
], { $id: "VscodeProviderPreference" });
export type VscodeProviderPreference = Static<typeof VscodeProviderPreference>;

export const BrowserSettings = Type.Object({
  enabled: Type.Boolean(), headless: Type.Boolean(), executablePath: Type.String(), mirrorState: Type.Boolean(),
  /** Pages agents may reach; empty is anywhere. */
  allowedOrigins: Type.Array(Type.String()),
}, { $id: "BrowserSettings" });
export type BrowserSettings = Static<typeof BrowserSettings>;

export const VscodeSettings = Type.Object({
  enabled: Type.Boolean(), executable: Type.String(), provider: VscodeProviderPreference, licenseAcceptedAt: Type.String(),
}, { $id: "VscodeSettings" });
export type VscodeSettings = Static<typeof VscodeSettings>;

/** What a notification's tap opens: the gateway's own address in a browser, or one of the HUI apps. An app link
 * carries no address — `hui://open?path=/sessions/<id>` for the phone shell, `hui://sessions/<id>` for the desktop app —
 * so it opens on the gateway that app is already connected to, and a device without the app ignores the tap. */
export const NtfyLink = Type.Union([
  Type.Literal("web"), Type.Literal("phone"), Type.Literal("desktop"),
], { $id: "NtfyLink" });
export type NtfyLink = Static<typeof NtfyLink>;

/** The ntfy relay a phone or another device subscribes to. An empty topic means no relay; the server defaults to
 * `https://ntfy.sh`, and `HUI_NTFY_TOKEN` in the gateway's environment authenticates a protected topic without the
 * token ever entering settings or a payload. */
export const NtfySettings = Type.Object({
  server: Type.String(), topic: Type.String(), link: NtfyLink,
}, { $id: "NtfySettings" });
export type NtfySettings = Static<typeof NtfySettings>;

/** Web Push to this browser or a phone: off until the operator enables it on a device. `subject` is the VAPID `sub`
 * claim, a `mailto:` or `https:` contact address a push service may use for this gateway; empty omits the claim. The
 * gateway's private VAPID key never enters settings or a payload: it stays in `CONFIG_DIR/notifications/vapid.json`. */
export const PushSettings = Type.Object({
  enabled: Type.Boolean(), subject: Type.String(),
}, { $id: "PushSettings" });
export type PushSettings = Static<typeof PushSettings>;

/**
 * Dictation: the operator's microphone through a provider the gateway already holds. `provider` is `auto` or one of
 * PI's provider ids, `model` empty for `whisper-1`, `language` empty for whatever the provider detects, and `command`
 * the local command a whisper.cpp provider would run.
 */
export const DictationSettings = Type.Object({
  provider: Type.String(), model: Type.String(), language: Type.String(), command: Type.String(),
}, { $id: "DictationSettings" });
export type DictationSettings = Static<typeof DictationSettings>;

/** How HUI drives Autonomous sessions: by itself with the `supervisor` route or the utility model, or by its own rules
 * alone with no model call at all. */
export const SupervisorMode = Type.Union([Type.Literal("auto"), Type.Literal("rules-only")], { $id: "SupervisorMode" });
export type SupervisorMode = Static<typeof SupervisorMode>;

/** The mode a new session starts in when nobody picks one, `off` unless the operator saves another: the operator drives
 * that session and no supervisor continues it, while `autonomous` drives the task to a verified outcome and reports. */
export const AutonomousDefault = Type.Union([
  Type.Literal("off"), Type.Literal("autonomous"),
], { $id: "AutonomousDefault" });
export type AutonomousDefault = Static<typeof AutonomousDefault>;

/** HUI's own defaults for the sessions it runs, which never reach PI. */
export const SessionDefaults = Type.Object({
  /** `auto` drives an Autonomous session that stopped; `rules-only` only resumes and escalates, never asks a model. */
  supervisorMode: SupervisorMode,
  /** What New session offers a session nobody chose a mode for. */
  autonomousDefault: AutonomousDefault,
}, { $id: "SessionDefaults" });
export type SessionDefaults = Static<typeof SessionDefaults>;

/**
 * Software Factory settings: `nodeRoutes` maps a pipeline node id to the subagent route name its attempts run on,
 * overriding the pipeline's own route per node. Empty runs every node on its pipeline's route.
 */
export const FactorySettings = Type.Object({
  nodeRoutes: Type.Record(Type.String(), Type.String()),
}, { $id: "FactorySettings" });
export type FactorySettings = Static<typeof FactorySettings>;

/** Voice mode in sessions: the spoken-answer voice (empty follows the speech server's default), its language (empty:
 * the server's default), speed 0.5–2 and the pause before an utterance is sent, 0.3–2 s. */
export const VoiceSettings = Type.Object({
  voice: Type.String(), language: Type.String(), speed: Type.Number(), pause: Type.Number(),
}, { $id: "VoiceSettings" });
export type VoiceSettings = Static<typeof VoiceSettings>;

/** HUI's default reasoning is one of PI's levels: Ultra is the orchestrating session's own choice. */
const SavedReasoningLevel = Type.Exclude(ThinkingLevel, Type.Literal("ultra"));

export const Settings = Type.Object({
  // A tool's own mark and icon stay on the gateway: the icon files live in its config directory, so every device
  // that draws a tool call reads them from the gateway that serves it. Appearance is not here: a theme, colour
  // mode, accent, typeface, text size or chat preference belongs to the device that shows it.
  chat: Type.Object({
    toolMarks: Type.Record(Type.String(), Type.String()),
    toolIcons: Type.Record(Type.String(), Type.String()),
  }),
  profileName: Type.String(), profileHandle: Type.String(),
  /** The operator's name for this gateway; empty means the machine's hostname, which `GET /__hui/health` reports. */
  name: Type.String(),
  branchPrefix: Type.String(),
  browser: BrowserSettings, codemode: Type.Object({ enabled: Type.Boolean() }), questions: Type.Object({ timeoutMinutes: Type.Number() }),
  /** What HUI does by itself in the sessions it runs; see `SessionDefaults`. */
  sessions: SessionDefaults,
  /** The agent's `screen` tool: off until the operator turns it on, beside the managed browser. */
  screen: Type.Object({ enabled: Type.Boolean() }),
  vscode: VscodeSettings, power: Type.Object({ keepAwake: Type.Boolean() }),
  notifications: Type.Object({
    tool: Type.Boolean(), runFinished: Type.Boolean(), runFailed: Type.Boolean(), needsInput: Type.Boolean(),
    /** The in-app popover that grows out of the destination needing the operator, independent of push delivery. */
    popover: Type.Boolean(),
    ntfy: NtfySettings,
    // Web Push: the device subscribes through the browser, and the gateway's VAPID key signs for it.
    push: PushSettings,
  }),
  models: Type.Object({
    primary: Type.String(),
    fallback: Type.String(),
    fallbacks: Type.Immutable(Type.Array(Type.String())),
    utility: Type.String(),
    // Empty follows PI's own defaultThinkingLevel.
    thinking: Type.Union([Type.Literal(""), SavedReasoningLevel]),
    retryAttempts: Type.Number(),
    routes: Type.Immutable(Type.Array(Type.Object({
      name: Type.String(), description: Type.String(), model: Type.String(),
      thinking: Type.Optional(SavedReasoningLevel),
    }))),
  }),
  calls: Type.Object({ voice: Type.Union([
    Type.Literal("cove"), Type.Literal("arbor"), Type.Literal("breeze"), Type.Literal("ember"), Type.Literal("juniper"),
    Type.Literal("maple"), Type.Literal("sol"), Type.Literal("spruce"), Type.Literal("vale"),
  ]) }),
  dictation: DictationSettings,
  voice: VoiceSettings,
  disabledSkills: Type.Immutable(Type.Array(Type.Object({ name: Type.String(), path: Type.String() }))),
  disabledPlugins: Type.Immutable(Type.Array(Type.Object({
    id: Type.String(), name: Type.String(), kind: Type.Union([Type.Literal("package"), Type.Literal("extension")]),
  }))),
  labs: Type.Object({ denseObservability: Type.Boolean(), detailedDebug: Type.Boolean(), factory: Type.Boolean() }),
  /** Software Factory settings; see `FactorySettings`. */
  factory: FactorySettings,
}, { $id: "Settings" });
export type Settings = Static<typeof Settings>;

export const SettingsRequest = Type.Unknown({ $id: "SettingsRequest" });
export type SettingsRequest = Static<typeof SettingsRequest>;

export const SettingsError = Type.Object({ error: Type.String() }, { $id: "SettingsError" });
export type SettingsError = Static<typeof SettingsError>;

export const routeSchemas = [
  { method: "GET", path: "/__hui/settings", response: Settings },
  { method: "PUT", path: "/__hui/settings", request: SettingsRequest, response: Settings },
];
