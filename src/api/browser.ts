/**
 * Browser client for HUI's managed, agent-only browser: its status, start and stop, tab previews, the live-view socket
 * for a conversation's tabs and `POST /__hui/browser/cookies`, which hands the gateway the absolute path of an exported
 * login and gets back a count of what it read. The gateway owns the browser process and the file; this module only
 * crosses `/__hui/` routes to reach it, and no cookie name or value comes back.
 */
import { normalizeBrowserStatus } from "../lib/browser-status.ts";
import type { BrowserCookieImportReport, BrowserHandoff, BrowserSecretView, BrowserSecrets, BrowserStatus, BrowserViewConnection, BrowserViewTab, BrowserViewMessage } from "./schema/browser.ts";
import { fetchJson } from "./request.ts";

const BROWSER_URL = "/__hui/browser";

export type BrowserFrameHeader = { tabId: string; width: number; height: number; seq: number; id: number; dropped: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, maximum = 4_096): string {
  return typeof value === "string" ? value.slice(0, maximum) : "";
}

const TAB_ID = /^t\d{1,6}$/u;
const MAX_FRAME_HEADER = 4_096;
/** A step kind is a short name (`open`, `click`); anything longer is not one. */
const MAX_KIND = 64;

function viewTab(value: unknown): BrowserViewTab | undefined {
  if (!isRecord(value) || typeof value["id"] !== "string" || !TAB_ID.test(value["id"])) return undefined;
  const outcome = value["inputOutcome"];
  return { id: value["id"], title: text(value["title"], 300), url: text(value["url"], 2_048), ...(typeof value["quarantined"] === "boolean" ? { quarantined: value["quarantined"] } : {}),
    ...(isRecord(outcome) && (outcome["cancelled"] === undefined || (Number.isSafeInteger(outcome["cancelled"]) && Number(outcome["cancelled"]) >= 0)) && Number.isSafeInteger(outcome["dropped"]) && Number(outcome["dropped"]) >= 0 && typeof outcome["uncertain"] === "boolean" && typeof outcome["releaseUnconfirmed"] === "boolean"
      ? { inputOutcome: { cancelled: Number(outcome["cancelled"] ?? 0), dropped: Number(outcome["dropped"]), uncertain: outcome["uncertain"], releaseUnconfirmed: outcome["releaseUnconfirmed"] } } : {}) };
}

function tabRef(value: unknown): string | null {
  return typeof value === "string" && TAB_ID.test(value) ? value : null;
}

/** The tab waiting for the operator, or null. A message is required: a banner with nothing to do is worse than none. */
function handoff(value: unknown): BrowserHandoff | null {
  if (!isRecord(value)) return null;
  const tabId = tabRef(value["tabId"]);
  const message = text(value["message"], 500).trim();
  if (!tabId || !message) return null;
  const inputDeadline = text(value["inputDeadline"], 64);
  return { tabId, message, since: text(value["since"], 64), by: value["by"] === "operator" ? "operator" : "agent", ...(inputDeadline && Number.isFinite(Date.parse(inputDeadline)) ? { inputDeadline } : {}) };
}


export function parseBrowserViewMessage(raw: unknown): BrowserViewMessage | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw["type"] === "state") {
    const tabs = Array.isArray(raw["tabs"]) ? raw["tabs"].flatMap((tab) => viewTab(tab) ?? []) : [];
    return {
      type: "state",
      running: raw["running"] === true,
      ...(raw["mode"] === "headless" || raw["mode"] === "windowed" ? { mode: raw["mode"] } : {}),
      tabs,
      current: tabRef(raw["current"]),
      watching: tabRef(raw["watching"]),
      following: raw["following"] !== false,
      handoff: handoff(raw["handoff"]),
    };
  }
  if (raw["type"] === "input" && typeof raw["seq"] === "number" && Number.isSafeInteger(raw["seq"]) && raw["seq"] >= 0 && typeof raw["accepted"] === "boolean") {
    const reason = raw["reason"];
    if (reason !== undefined && typeof reason !== "string") return undefined;
    return { type: "input", seq: raw["seq"], accepted: raw["accepted"], ...(reason ? { reason } : {}) };
  }
  if (raw["type"] === "clipboard" && typeof raw["text"] === "string") {
    return { type: "clipboard", text: text(raw["text"], 64_000) };
  }
  if (raw["type"] === "action" && typeof raw["tabId"] === "string" && TAB_ID.test(raw["tabId"]) && typeof raw["text"] === "string") {
    const point = isRecord(raw["point"]) && Number.isFinite(raw["point"]["x"]) && Number.isFinite(raw["point"]["y"])
      ? { x: Number(raw["point"]["x"]), y: Number(raw["point"]["y"]) }
      : undefined;
    const kind = typeof raw["kind"] === "string" ? raw["kind"].slice(0, MAX_KIND) : undefined;
    return { type: "action", tabId: raw["tabId"], ...(kind ? { kind } : {}), text: text(raw["text"], 300), ...(point ? { point } : {}), at: text(raw["at"], 64) };
  }
  return undefined;
}

export function decodeBrowserFrame(data: ArrayBuffer | Uint8Array): { header: BrowserFrameHeader; image: Uint8Array } | undefined {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length < 4) return undefined;
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
  if (length === 0 || length > MAX_FRAME_HEADER || 12 + length >= bytes.length) return undefined;
  let header: unknown;
  try {
    header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + length)));
  } catch {
    return undefined;
  }
  if (!isRecord(header) || typeof header["tabId"] !== "string" || !TAB_ID.test(header["tabId"])) return undefined;
  const size = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 16_384;
  if (!size(header["width"]) || !size(header["height"]) || typeof header["seq"] !== "number") return undefined;
  return {
    header: { tabId: header["tabId"], width: header["width"] as number, height: header["height"] as number, seq: header["seq"], id: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4 + length), dropped: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8 + length) },
    image: bytes.subarray(12 + length),
  };
}

export async function loadBrowserStatus(): Promise<BrowserStatus> {
  return normalizeBrowserStatus(await fetchJson<unknown>(BROWSER_URL));
}

/** Launching waits for the browser's DevTools handshake, which can take a
 * while on a cold start; the default 5-second fetch ceiling is too short. */
export async function controlBrowser(action: "start" | "stop"): Promise<BrowserStatus> {
  return normalizeBrowserStatus(await fetchJson<unknown>(BROWSER_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action }),
    signal: AbortSignal.timeout(45_000),
  }));
}

/**
 * The login another browser exported, read on the gateway's machine from the path given here: a Playwright
 * `storageState` file or a list of cookies. The report counts what was read and names its domains, and the sentence it
 * carries is the one to show. Reading a file up to 4 MiB can outlast the default 5-second ceiling, so the caller owns
 * the whole deadline.
 */
export async function importBrowserCookies(path: string): Promise<BrowserCookieImportReport> {
  return fetchJson<BrowserCookieImportReport>(`${BROWSER_URL}/cookies`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path }),
    signal: AbortSignal.timeout(30_000),
  });
}

export class BrowserProtocolIncompatible extends Error {}

const BROWSER_STREAM_PROTO = 2;

export function browserProtocolSupported(result: unknown): boolean {
  return isRecord(result) && typeof result["protoMin"] === "number" && typeof result["protoMax"] === "number" && Number.isSafeInteger(result["protoMin"]) && Number.isSafeInteger(result["protoMax"]) && result["protoMin"] >= 1 && result["protoMin"] <= result["protoMax"] && BROWSER_STREAM_PROTO >= result["protoMin"] && BROWSER_STREAM_PROTO <= result["protoMax"];
}

/** One-use live view of a conversation's tabs: JSON state/actions and binary frames. */
export async function connectBrowserView(sessionId: string): Promise<WebSocket> {
  const result = await fetchJson<BrowserViewConnection>(`/__hui/sessions/${encodeURIComponent(sessionId)}/browser/connect`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  // Absence is an older gateway, not an invitation to use its unversioned stream.
  if (!browserProtocolSupported(result)) throw new BrowserProtocolIncompatible("Browser stream protocol is incompatible.");
  const address = new URL(result.url, location.href);
  address.searchParams.set("proto", String(BROWSER_STREAM_PROTO));
  address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(address);
  socket.binaryType = "arraybuffer";
  return socket;
}

/** A JPEG data URL of one tab's viewport, captured without changing focus. */
export async function previewBrowserTab(id: string): Promise<string> {
  const body = await fetchJson<{ image?: unknown }>(`${BROWSER_URL}/tabs/${encodeURIComponent(id)}/preview`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (typeof body.image !== "string" || !body.image.startsWith("data:image/")) throw new Error("The preview was not an image.");
  return body.image;
}

/** The operator's stored site secrets: names and origins only, never a value. */
export function secretViews(body: unknown): BrowserSecretView[] {
  const secrets = isRecord(body) ? body["secrets"] : undefined;
  return Array.isArray(secrets) ? secrets.filter(isRecord).flatMap((entry) => {
    const name = text(entry["name"], 60);
    const origin = text(entry["origin"], 300);
    if (!name || !origin) return [];
    return [{ name, origin, createdAt: text(entry["createdAt"], 64) }];
  }) : [];
}

export async function loadBrowserSecrets(): Promise<BrowserSecretView[]> {
  return secretViews(await fetchJson<BrowserSecrets>("/__hui/browser/secrets"));
}

/** A stored value never comes back: the response is the list of names and origins. */
export async function saveBrowserSecret(input: { name: string; origin: string; value: string }): Promise<BrowserSecretView[]> {
  return secretViews(await fetchJson<BrowserSecrets>("/__hui/browser/secrets", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15_000),
  }));
}

export async function removeBrowserSecret(name: string): Promise<BrowserSecretView[]> {
  return secretViews(await fetchJson<BrowserSecrets>("/__hui/browser/secrets/remove", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
    signal: AbortSignal.timeout(15_000),
  }));
}
