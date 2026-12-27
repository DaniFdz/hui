/**
 * HUI's own settings file in its config directory: reading and writing it, always normalized.
 * A missing or malformed file reads as the defaults instead of an error. The gateway's own name
 * lives here beside the operator's profile (`name`); what a client sees when it is empty is
 * `control-surfaces.ts`'s effective name.
 *
 * Appearance is not here. A theme, colour mode, accent, typeface, text size or conversation
 * preference belongs to the screen that shows it, kept in that device's own storage
 * (`src/lib/appearance/store.ts`), because one gateway serves many screens and people.
 * `cli/doctor-appearance.ts` reports and clears the keys an older file still carries.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { CONFIG_DIR } from "./paths.ts";
import { isToolIconName } from "./tool-icons.ts";
import { THINKING_LEVELS } from "./sessions/thinking.ts";
import type { Settings, BrowserSettings, VscodeSettings, VscodeProviderPreference, NtfySettings, PushSettings, DictationSettings, VoiceSettings, SessionDefaults, FactorySettings } from "./api/settings.ts";
import { normalizeOriginPatterns } from "./browser/origins.ts";
import { voiceLanguage } from "./bots/voice-languages.ts";
import { storedAutonomousMode } from "./api/sessions.ts";
export type { Settings, BrowserSettings, VscodeSettings, VscodeProviderPreference, NtfySettings, PushSettings, DictationSettings, VoiceSettings, SessionDefaults, FactorySettings } from "./api/settings.ts";

const GPT_LIVE_VOICES = ["cove", "arbor", "breeze", "ember", "juniper", "maple", "sol", "spruce", "vale"] as const;

type GptLiveVoice = (typeof GPT_LIVE_VOICES)[number];
const DEFAULT_GPT_LIVE_VOICE: GptLiveVoice = "cove";

function gptLiveVoice(value: unknown): GptLiveVoice | undefined {
  if (typeof value !== "string") return undefined;
  const voice = value.trim().toLowerCase();
  return GPT_LIVE_VOICES.find((candidate) => candidate === voice);
}

export const HUI_SETTINGS_FILE = join(CONFIG_DIR, "settings.json");

export async function readHuiSettingsAt(path: string): Promise<Settings> {
  try {
    return normalizeSettings(JSON.parse(await readFile(path, "utf8")));
  } catch {
    return normalizeSettings(undefined);
  }
}

export function readHuiSettings(): Promise<Settings> {
  return readHuiSettingsAt(HUI_SETTINGS_FILE);
}

export async function writeHuiSettings(raw: unknown): Promise<Settings> {
  const settings = normalizeSettings(raw);
  await writeFile(HUI_SETTINGS_FILE, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  return settings;
}

export const QUESTION_TIMEOUTS = [0, 5, 10, 15, 30, 60] as const;

export const DEFAULT_BRANCH_PREFIX = "feature/";
export const DEFAULT_BROWSER_SETTINGS: BrowserSettings = { enabled: true, headless: true, executablePath: "", mirrorState: false, allowedOrigins: [] };
export const DEFAULT_VSCODE_SETTINGS: VscodeSettings = { enabled: false, executable: "", provider: "auto", licenseAcceptedAt: "" };
/** The public ntfy service: a phone subscribes to a topic there, and a gateway that runs its own sets its address. */
export const DEFAULT_NTFY_SERVER = "https://ntfy.sh";
export const DEFAULT_NTFY_SETTINGS: NtfySettings = { server: DEFAULT_NTFY_SERVER, topic: "", link: "web" };
/** Web Push is off until a device subscribes and the operator turns it on; no subject means no VAPID `sub` claim. */
export const DEFAULT_PUSH_SETTINGS: PushSettings = { enabled: false, subject: "" };
/** Dictation runs on whichever provider can answer, with `whisper-1`, in whatever language the provider detects. */
export const DEFAULT_DICTATION_SETTINGS: DictationSettings = { provider: "auto", model: "", language: "", command: "" };
/** Voice mode's spoken-answer preferences: `voice` and `language` empty follow the speech service's defaults. */
export const DEFAULT_VOICE_SETTINGS: VoiceSettings = { voice: "", language: "", speed: 1.05, pause: 0.8 };
/** HUI drives Autonomous sessions by itself until the operator asks for its own rules alone, and a session nobody chose
 * a mode for stays off: the operator drives it, and no supervisor continues it. */
export const DEFAULT_SESSION_SETTINGS: SessionDefaults = { supervisorMode: "auto", autonomousDefault: "off" };
/** No per-node route override until the operator sets one: every node runs on its pipeline's own route. */
export const DEFAULT_FACTORY_SETTINGS: FactorySettings = { nodeRoutes: {} };
const VSCODE_PROVIDERS: readonly VscodeProviderPreference[] = ["auto", "configured", "desktop", "managed", "path"];
/** PI's provider-id form, as `pi/providers.ts` and its neighbours write it: what a dictation provider may name. */
const DICTATION_PROVIDER_ID = /^[a-z0-9][a-z0-9-]{0,100}$/u;
/** A local transcription command is one line the operator edits: bounded, and never a null byte. */
const DICTATION_COMMAND_MAX = 4_000;

export const DEFAULT_SETTINGS: Settings = {
  // A tool's own mark and icon file stay here: the files live in the gateway's config directory, so every device
  // that draws a tool call reads them from the gateway that serves it.
  chat: { toolMarks: {}, toolIcons: {} },
  profileName: "HUI Operator",
  profileHandle: "",
  name: "",
  branchPrefix: DEFAULT_BRANCH_PREFIX,
  browser: DEFAULT_BROWSER_SETTINGS,
  codemode: { enabled: true },
  // The screen tool photographs the operator's own desktop, so it waits for one deliberate switch.
  screen: { enabled: false },
  questions: { timeoutMinutes: 0 },
  sessions: DEFAULT_SESSION_SETTINGS,
  vscode: DEFAULT_VSCODE_SETTINGS,
  power: { keepAwake: true },
  notifications: { tool: false, runFinished: false, runFailed: true, needsInput: true, popover: true, ntfy: DEFAULT_NTFY_SETTINGS, push: DEFAULT_PUSH_SETTINGS },
  models: { primary: "", fallback: "", fallbacks: [], utility: "", thinking: "", retryAttempts: 3, routes: [] },
  calls: { voice: DEFAULT_GPT_LIVE_VOICE },
  dictation: DEFAULT_DICTATION_SETTINGS,
  voice: DEFAULT_VOICE_SETTINGS,
  disabledSkills: [],
  disabledPlugins: [],
  labs: { denseObservability: false, detailedDebug: false, factory: false },
  factory: DEFAULT_FACTORY_SETTINGS,
};

export function normalizeSettings(raw: unknown): Settings {
  const source = isRecord(raw) ? raw : {};
  return {
    chat: normalizeChat(source["chat"]),
    profileName: boundedText(source["profileName"], DEFAULT_SETTINGS.profileName, 80),
    profileHandle: boundedText(source["profileHandle"], "", 80),
    // Empty is not a name: the gateway reports this machine's hostname until the operator sets one.
    name: boundedText(source["name"], "", 60),
    branchPrefix: normalizeBranchPrefix(source["branchPrefix"]),
    browser: normalizeBrowserSettings(source["browser"]),
    codemode: { enabled: !isRecord(source["codemode"]) || source["codemode"]["enabled"] !== false },
    screen: { enabled: isRecord(source["screen"]) && source["screen"]["enabled"] === true },
    questions: { timeoutMinutes: QUESTION_TIMEOUTS.find((minutes) => isRecord(source["questions"]) && source["questions"]["timeoutMinutes"] === minutes) ?? 0 },
    sessions: normalizeSessionDefaults(source["sessions"]),
    vscode: normalizeVscodeSettings(source["vscode"]),
    power: normalizePower(source["power"]),
    notifications: normalizeNotifications(source["notifications"]),

    models: normalizeModels(source["models"]),
    calls: normalizeCalls(source["calls"]),
    dictation: normalizeDictation(source["dictation"]),
    voice: normalizeVoice(source["voice"]),
    disabledSkills: normalizeDisabledSkills(source["disabledSkills"]),
    disabledPlugins: normalizeDisabledPlugins(source["disabledPlugins"]),
    labs: normalizeLabs(source["labs"]),
    factory: normalizeFactorySettings(source["factory"]),
  };
}

export function normalizeCalls(value: unknown): Settings["calls"] {
  const source = isRecord(value) ? value : {};
  return { voice: gptLiveVoice(source["voice"]) ?? DEFAULT_GPT_LIVE_VOICE };
}

/** Dictation: an unknown provider is `auto`, a language HUI does not offer is none, and the model and command are kept
 * as typed, bounded. The provider id is only the shape PI accepts; whether it can answer is the status route's. */
export function normalizeDictation(value: unknown): DictationSettings {
  const source = isRecord(value) ? value : {};
  const named = typeof source["provider"] === "string" ? source["provider"].trim().toLowerCase() : "";
  const command = boundedText(source["command"], "", DICTATION_COMMAND_MAX);
  return {
    provider: named === "auto" || DICTATION_PROVIDER_ID.test(named) ? named : DEFAULT_DICTATION_SETTINGS.provider,
    model: boundedText(source["model"], "", 80),
    language: voiceLanguage(source["language"]) ?? "",
    command: command.includes("\u0000") ? "" : command,
  };
}

/** A supervisor mode or autonomy default HUI does not know reads as its default: the gateway drives Autonomous sessions
 * unless told otherwise, and a session nobody chose a mode for stays off. A default stored under a mode HUI used to
 * carry reads as the mode it means today (`storedAutonomousMode`). */
/** Voice mode preferences: an unknown voice or language falls back to the server's default (empty), an out-of-range
 * speed or pause to the default one. */
export function normalizeVoice(value: unknown): VoiceSettings {
  const source = isRecord(value) ? value : {};
  const voice = typeof source["voice"] === "string" && /^[A-Za-z0-9_-]{0,64}$/u.test(source["voice"]) ? source["voice"] : "";
  const rawLanguage = typeof source["language"] === "string" ? source["language"] : "";
  const language = /^(?:[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?)?$/u.test(rawLanguage) ? rawLanguage : "";
  const numberIn = (raw: unknown, low: number, high: number, fallback: number): number =>
    typeof raw === "number" && Number.isFinite(raw) && raw >= low && raw <= high ? Math.round(raw * 100) / 100 : fallback;
  return {
    voice,
    language,
    speed: numberIn(source["speed"], 0.5, 2, DEFAULT_VOICE_SETTINGS.speed),
    pause: numberIn(source["pause"], 0.3, 2, DEFAULT_VOICE_SETTINGS.pause),
  };
}

export function normalizeSessionDefaults(value: unknown): SessionDefaults {
  const source = isRecord(value) ? value : {};
  return {
    supervisorMode: source["supervisorMode"] === "rules-only" ? "rules-only" : "auto",
    autonomousDefault: storedAutonomousMode(source["autonomousDefault"]),
  };
}

export function normalizeBrowserSettings(value: unknown): BrowserSettings {
  const source = isRecord(value) ? value : {};
  const path = typeof source["executablePath"] === "string" ? source["executablePath"].trim() : "";
  return {
    enabled: source["enabled"] !== false,
    headless: source["headless"] !== false,
    executablePath: path.length <= 4_096 && !/[\p{Cc}]/u.test(path) ? path : "",
    // Opt-in: only an explicit true lends a machine's cookies and logins to another.
    mirrorState: source["mirrorState"] === true,
    // Empty is anywhere; a set list is the browser's whole reach.
    allowedOrigins: normalizeOriginPatterns(source["allowedOrigins"]),
  };
}

export function normalizeVscodeSettings(value: unknown): VscodeSettings {
  const source = isRecord(value) ? value : {};
  const path = typeof source["executable"] === "string" ? source["executable"].trim() : "";
  const provider = VSCODE_PROVIDERS.find((value) => value === source["provider"]) ?? "auto";
  const accepted = typeof source["licenseAcceptedAt"] === "string" ? source["licenseAcceptedAt"].trim() : "";
  return {
    enabled: source["enabled"] === true,
    executable: path.length <= 4_096 && !/[\p{Cc}]/u.test(path) ? path : "",
    provider,
    licenseAcceptedAt: accepted.length <= 64 && !Number.isNaN(Date.parse(accepted)) ? accepted : "",
  };
}

function normalizePower(value: unknown): Settings["power"] {
  return { keepAwake: !(isRecord(value) && value["keepAwake"] === false) };
}

function normalizeNotifications(value: unknown): Settings["notifications"] {
  const source = isRecord(value) ? value : {};
  return {
    tool: source["tool"] === true,
    runFinished: source["runFinished"] === true,
    runFailed: source["runFailed"] !== false,
    needsInput: source["needsInput"] !== false,
    popover: source["popover"] !== false,
    ntfy: normalizeNtfySettings(source["ntfy"]),
    push: normalizePushSettings(source["push"]),
  };
}

/**
 * The ntfy relay a phone subscribes to. A topic is ntfy's own capability: `[-_A-Za-z0-9]` up to 64 characters, and
 * nothing else means off. The server is an `http(s)` base address with no credentials, query or fragment, so a saved
 * address cannot smuggle a token into a URL HUI prints, and anything malformed falls back to the public service with
 * no topic rather than publishing somewhere else. `link` names what a tap opens; an unknown value is the web address,
 * which every device can open.
 */
export function normalizeNtfySettings(value: unknown): NtfySettings {
  const source = isRecord(value) ? value : {};
  const server = typeof source["server"] === "string" ? source["server"].trim() : "";
  const topic = typeof source["topic"] === "string" ? source["topic"].trim() : "";
  return {
    server: normalizeNtfyServer(server),
    topic: /^[A-Za-z0-9_-]{1,64}$/u.test(topic) ? topic : "",
    link: source["link"] === "phone" || source["link"] === "desktop" ? source["link"] : "web",
  };
}

function normalizeNtfyServer(server: string): string {
  if (!server) return DEFAULT_NTFY_SERVER;
  if (server.length > 2_048 || /[\p{Cc}\s]/u.test(server)) return DEFAULT_NTFY_SERVER;
  try {
    const url = new URL(server);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || !url.hostname || url.username || url.password || url.search || url.hash) {
      return DEFAULT_NTFY_SERVER;
    }
    return `${url.origin}${url.pathname}`.replace(/\/+$/u, "") || DEFAULT_NTFY_SERVER;
  } catch {
    return DEFAULT_NTFY_SERVER;
  }
}

/** A VAPID `sub` claim's `mailto:` branch: one address, with nothing a push service would have to guess. */
const MAILTO_SUBJECT = /^mailto:[^@\s]+@[^@\s]+$/u;

/**
 * Whether a `sub` claim is an address a push service may use: a `mailto:` address, or an `https:` URL with a host and
 * no credentials, space or control character in it. `https://` on its own names nobody, and neither does one that
 * carries a user and a password in front of the host.
 */
function isPushSubject(subject: string): boolean {
  if (!subject || subject.length > 512 || /[\p{Cc}\s]/u.test(subject)) return false;
  if (subject.startsWith("mailto:")) return MAILTO_SUBJECT.test(subject);
  if (!subject.startsWith("https://")) return false;
  try {
    const url = new URL(subject);
    return url.protocol === "https:" && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

/**
 * Web Push to a browser or a phone that subscribed through this gateway. Off unless the operator switched it on for a
 * device, so no old settings file starts pushing. `subject` is the VAPID `sub` claim: a `mailto:` or `https:` contact
 * address a push service may use to reach this gateway's owner, at most 512 characters. A malformed one becomes empty,
 * and an empty subject omits the claim altogether, which every push service accepts.
 */
export function normalizePushSettings(value: unknown): PushSettings {
  const source = isRecord(value) ? value : {};
  const subject = typeof source["subject"] === "string" ? source["subject"].trim() : "";
  return {
    enabled: source["enabled"] === true,
    subject: isPushSubject(subject) ? subject : "",
  };
}

function normalizeModelRef(value: unknown): string {
  if (typeof value !== "string") return "";
  const ref = value.trim();
  return ref.length <= 200 && /^[^/\s]+\/\S+$/u.test(ref) ? ref : "";
}

function normalizeFallbacks(list: unknown, single: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  const add = (value: unknown) => {
    const ref = normalizeModelRef(value);
    if (!ref || seen.has(ref) || result.length >= 50) return;
    seen.add(ref);
    result.push(ref);
  };
  if (Array.isArray(list)) {
    for (const item of list) add(item);
  } else if (single) {
    add(single);
  }
  return result;
}

function normalizeModels(value: unknown): Settings["models"] {
  const source = isRecord(value) ? value : {};
  const attempts = Number(source["retryAttempts"]);
  const primary = normalizeModelRef(source["primary"]);
  const legacyFallback = normalizeModelRef(source["fallback"]);
  const fallbacks = normalizeFallbacks(source["fallbacks"], legacyFallback);
  return {
    primary,
    fallback: fallbacks[0] ?? "",
    fallbacks,
    utility: normalizeModelRef(source["utility"]),
    thinking: savedReasoningLevel(source["thinking"]) ?? "",
    retryAttempts: Number.isFinite(attempts) ? Math.min(5, Math.max(0, Math.trunc(attempts))) : 3,
    routes: normalizeSubagentRoutes(source["routes"]),
  };
}

/** PI's reasoning levels, which a saved default or a route may pin. Ultra is not one: it is a session's own choice. */
const SAVED_REASONING_LEVELS = THINKING_LEVELS.filter((level) => level !== "ultra");

function savedReasoningLevel(value: unknown): (typeof SAVED_REASONING_LEVELS)[number] | undefined {
  return SAVED_REASONING_LEVELS.find((level) => level === value);
}

function routeNameIsValid(name: string): boolean {
  return name.length <= 40 && /^[\p{L}\p{N}_.-]+$/u.test(name);
}

function normalizeSubagentRoutes(value: unknown): Settings["models"]["routes"] {
  if (!Array.isArray(value)) return [];
  const routes = new Map<string, Settings["models"]["routes"][number]>();
  for (const item of value) {
    if (!isRecord(item)) continue;
    const name = typeof item["name"] === "string" ? item["name"].trim() : "";
    const rawModel = typeof item["model"] === "string" ? item["model"].trim() : "";
    const model = normalizeModelRef(rawModel);
    const thinking = savedReasoningLevel(item["thinking"]);
    // A route with no model inherits the caller's model and thinking; a model that is present but malformed drops the route.
    if (!routeNameIsValid(name) || (rawModel && !model) || routes.has(name)) continue;
    routes.set(name, {
      name,
      description: boundedText(item["description"], "", 200).replace(/\s+/gu, " ").trim(),
      model,
      ...(thinking ? { thinking } : {}),
    });
    if (routes.size >= 50) break;
  }
  return [...routes.values()];
}

function normalizeDisabledPlugins(value: unknown): Settings["disabledPlugins"] {
  if (!Array.isArray(value)) return [];
  const plugins = new Map<string, Settings["disabledPlugins"][number]>();
  for (const item of value) {
    if (!isRecord(item)) continue;
    const id = boundedText(item["id"], "", 64);
    const name = boundedText(item["name"], "", 200);
    const kind = item["kind"];
    if (!/^[a-f0-9]{24}$/u.test(id) || !name || (kind !== "package" && kind !== "extension")) continue;
    if (!plugins.has(id)) plugins.set(id, { id, name, kind });
    if (plugins.size >= 1_000) break;
  }
  return [...plugins.values()];
}

function normalizeDisabledSkills(value: unknown): Settings["disabledSkills"] {
  if (!Array.isArray(value)) return [];
  const skills = new Map<string, { name: string; path: string }>();
  for (const item of value) {
    if (!isRecord(item)) continue;
    const name = boundedText(item["name"], "", 64);
    const path = boundedText(item["path"], "", 4_096);
    if (!name || !path || /[\p{Cc}]/u.test(path)) continue;
    if (!skills.has(path)) skills.set(path, { name, path });
    if (skills.size >= 1_000) break;
  }
  return [...skills.values()];
}

/** `chat.toolMarks`: the user's own emoji per CLI or tool name. Display-only, lowercased keys, capped so a
 * hand-edited settings file cannot bloat every settings payload. */
function normalizeToolMarks(value: unknown): Settings["chat"]["toolMarks"] {
  if (!isRecord(value)) return {};
  const marks: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(value)) {
    const key = rawKey.trim().toLowerCase().slice(0, 40);
    if (!key || /[\p{Cc}\s]/u.test(key) || typeof rawValue !== "string") continue;
    const mark = rawValue.trim();
    if (!mark || /[\p{Cc}]/u.test(mark) || Array.from(mark).length > 12) continue;
    marks[key] = mark;
    if (Object.keys(marks).length >= 200) break;
  }
  return marks;
}

/** `chat.toolIcons`: a CLI or tool name to one flat icon file name the gateway can serve. */
function normalizeToolIcons(value: unknown): Settings["chat"]["toolIcons"] {
  if (!isRecord(value)) return {};
  const icons: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(value)) {
    const key = rawKey.trim().toLowerCase().slice(0, 40);
    if (!key || /[\p{Cc}\s]/u.test(key) || !isToolIconName(rawValue)) continue;
    icons[key] = rawValue;
    if (Object.keys(icons).length >= 200) break;
  }
  return icons;
}

/** A file saved before appearance moved to the device still carries the chat preferences that went with it: they
 * are not read, so the next save leaves them out and `hui doctor` offers to clear them now. */
function normalizeChat(value: unknown): Settings["chat"] {
  const source = isRecord(value) ? value : {};
  return {
    toolMarks: normalizeToolMarks(source["toolMarks"]),
    toolIcons: normalizeToolIcons(source["toolIcons"]),
  };
}

export function normalizeBranchPrefix(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_BRANCH_PREFIX;
  const raw = value.trim();
  if (!raw) return DEFAULT_BRANCH_PREFIX;
  const prefix = raw.endsWith("/") ? raw : `${raw}/`;
  if (
    prefix.length > 80 ||
    prefix.startsWith("/") ||
    prefix.includes("//") ||
    prefix.includes("..") ||
    prefix.includes("@{") ||
    /[\\\s~^:?*[\]]/u.test(prefix)
  ) return DEFAULT_BRANCH_PREFIX;
  const parts = prefix.slice(0, -1).split("/");
  if (parts.some((part) => !part || part.startsWith(".") || part.endsWith(".") || part.endsWith(".lock"))) {
    return DEFAULT_BRANCH_PREFIX;
  }
  return prefix;
}

function boundedText(value: unknown, fallback: string, maximum: number): string {
  if (typeof value !== "string") return fallback;
  return value.trim().slice(0, maximum);
}

function normalizeLabs(value: unknown): Settings["labs"] {
  const source = isRecord(value) ? value : {};
  return {
    denseObservability: source["denseObservability"] === true,
    detailedDebug: source["detailedDebug"] === true,
    factory: source["factory"] === true,
  };
}

/** A node id and a subagent route name are short identifiers; the map is capped so a hand-edited settings file
 * cannot bloat every settings payload. */
const NODE_ROUTE_KEY = /^[A-Za-z0-9_.-]{1,40}$/u;
const NODE_ROUTE_NAME = /^[\p{L}\p{N}_.-]{1,40}$/u;
const NODE_ROUTE_MAX = 64;

/** `factory.nodeRoutes`: the operator's per-node route overrides, a map from a pipeline node id to the subagent route
 * name its attempts run on. Values are trimmed, malformed keys or route names are dropped, and an absent or
 * malformed map is empty, so every node runs on its pipeline's route. */
export function normalizeNodeRoutes(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const routes: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!NODE_ROUTE_KEY.test(key) || typeof raw !== "string") continue;
    const route = raw.trim();
    if (!NODE_ROUTE_NAME.test(route)) continue;
    routes[key] = route;
    if (Object.keys(routes).length >= NODE_ROUTE_MAX) break;
  }
  return routes;
}

/** Factory's settings: an absent or malformed object reads as an empty node-route map. */
export function normalizeFactorySettings(value: unknown): FactorySettings {
  const source = isRecord(value) ? value : {};
  return { nodeRoutes: normalizeNodeRoutes(source["nodeRoutes"]) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
