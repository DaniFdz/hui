/**
 * Screen client for HUI's own gateway: whether the machine that runs the gateway can capture its screen, the start and
 * stop control, and the one device-wide live view whose frames are JPEGs. A screen has no conversation, so nothing here
 * takes one. The gateway owns the capture; this module only crosses `/__hui/` routes and never spawns anything.
 */
import type { ScreenBackend, ScreenControl, ScreenDisplay, ScreenPermission, ScreenStatus, ScreenViewConnection, ScreenViewState } from "./schema/screen.ts";
import { fetchJson } from "./request.ts";

export const SCREEN_URL = "/__hui/screen";
/** How wide a frame may be drawn from the header the gateway sends: the same bound the browser's own layout uses. */
const MAX_FRAME_HEADER = 4_096;
const DEVICE_ID = "screen";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, maximum = 4_096): string | undefined {
  return typeof value === "string" && value.length > 0 ? value.slice(0, maximum) : undefined;
}

const BACKENDS: readonly ScreenBackend[] = ["screencapture", "grim", "x11grab", "gdigrab"];

function backend(value: unknown): ScreenBackend | undefined {
  return BACKENDS.find((candidate) => candidate === value);
}

function permission(value: unknown): ScreenPermission {
  return value === "granted" || value === "denied" ? value : "unknown";
}

/** What the gateway says it captured: the display's real size, never the size frames are scaled to. */
export function parseScreenDisplay(value: unknown): ScreenDisplay | undefined {
  if (!isRecord(value)) return undefined;
  const width = value["width"];
  const height = value["height"];
  const size = (candidate: unknown) => typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0 && candidate <= 16_384;
  return size(width) && size(height) ? { width: width as number, height: height as number } : undefined;
}

function positive(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** A status answer, normalized: a shape HUI does not understand is a gateway that cannot capture, not a crash. */
export function normalizeScreenStatus(raw: unknown): ScreenStatus {
  if (!isRecord(raw)) {
    return { available: false, permission: "unknown", reason: "HUI did not answer what this gateway can capture.", maxWidth: 1_280, intervalMs: 250 };
  }
  const available = raw["available"] === true;
  const display = parseScreenDisplay(raw["display"]);
  return {
    available,
    ...(backend(raw["backend"]) ? { backend: backend(raw["backend"])! } : {}),
    permission: permission(raw["permission"]),
    ...(text(raw["reason"]) ? { reason: text(raw["reason"])! } : {}),
    ...(display ? { display } : {}),
    maxWidth: positive(raw["maxWidth"], 1_280),
    intervalMs: positive(raw["intervalMs"], 250),
  };
}

/** The state message a screen socket sends, or undefined for anything else. */
export function parseScreenViewState(raw: unknown): ScreenViewState | undefined {
  if (!isRecord(raw) || raw["type"] !== "state") return undefined;
  const display = parseScreenDisplay(raw["display"]);
  return {
    type: "state",
    capturing: raw["capturing"] === true,
    ...(backend(raw["backend"]) ? { backend: backend(raw["backend"])! } : {}),
    permission: permission(raw["permission"]),
    ...(text(raw["reason"]) ? { reason: text(raw["reason"])! } : {}),
    ...(display ? { display } : {}),
    maxWidth: positive(raw["maxWidth"], 1_280),
    intervalMs: positive(raw["intervalMs"], 250),
    viewers: positive(raw["viewers"], 1),
  };
}

export type ScreenFrame = { width: number; height: number; seq: number; image: Uint8Array };

/**
 * One binary frame: a big-endian `u32` header length, the JSON header the managed browser's encoder writes (the device
 * is `screen`, a screen having no tab) and the JPEG bytes. A frame that does not decode is dropped, never drawn.
 */
export function decodeScreenFrame(data: ArrayBuffer | Uint8Array): ScreenFrame | undefined {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length < 4) return undefined;
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
  if (length === 0 || length > MAX_FRAME_HEADER || 4 + length >= bytes.length) return undefined;
  let header: unknown;
  try {
    header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + length)));
  } catch {
    return undefined;
  }
  if (!isRecord(header) || header["tabId"] !== DEVICE_ID) return undefined;
  const size = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 16_384;
  if (!size(header["width"]) || !size(header["height"]) || typeof header["seq"] !== "number") return undefined;
  return { width: header["width"] as number, height: header["height"] as number, seq: header["seq"], image: bytes.subarray(4 + length) };
}

export async function loadScreenStatus(): Promise<ScreenStatus> {
  return normalizeScreenStatus(await fetchJson<unknown>(SCREEN_URL));
}

export async function controlScreen(action: ScreenControl["action"]): Promise<ScreenStatus> {
  return normalizeScreenStatus(await fetchJson<unknown>(SCREEN_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action } satisfies ScreenControl),
  }));
}

/**
 * The address of the one device-wide view: a single-use ticket, already turned into this page's `ws:`/`wss:` origin.
 * The caller makes the socket and attaches its handlers in the same turn, because the gateway sends the first state as
 * soon as the upgrade completes: a socket awaited across a tick loses it.
 */
async function screenStreamUrl(): Promise<string> {
  const result = await fetchJson<ScreenViewConnection>(`${SCREEN_URL}/connect`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  const address = new URL(result.url, location.href);
  address.protocol = address.protocol === "https:" ? "wss:" : "ws:";
  return address.toString();
}

/**
 * The one device-wide view, with its message handler attached in the same turn the socket is made: the gateway sends
 * its first state as the upgrade completes, so a socket that waited for its caller would lose it and show a stopped
 * view beside frames it is already drawing. The caller owns `onclose`/`onerror` and closing it.
 */
export async function openScreenView(onMessage: (data: unknown) => void): Promise<WebSocket> {
  const socket = new WebSocket(await screenStreamUrl());
  socket.binaryType = "arraybuffer";
  socket.onmessage = (event: MessageEvent) => onMessage(event.data);
  return socket;
}
