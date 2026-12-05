/**
 * The screen view's socket: a one-use ticket, the origin and Host checks, the state message, and JPEG frames in the
 * managed browser's own binary layout.
 *
 * A screen belongs to the device, so unlike a browser pane a ticket binds no conversation: it is single-use, expires
 * after 15 seconds, and anyone holding it may watch. The client sends nothing — a read-only view has no control
 * messages — and a slow client skips frames, then receives the newest, so a phone on a bad link loses frames and
 * never time.
 */
import { randomBytes } from "node:crypto";
import type { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { encodeBrowserFrame } from "../browser/transport.ts";
import { validTerminalOrigin } from "../terminals/transport.ts";
import type { ScreenViewFrame, ScreenViewHandle, ScreenViewListener, ScreenViewSnapshot } from "./manager.ts";

export const SCREEN_STREAM_PATH = "/__hui/screen-stream";
/** The device a frame belongs to, in the header the browser's encoder writes: a screen has no tab. */
export const SCREEN_DEVICE_ID = "screen";
const TICKET_MS = 15_000;
const MAX_CLIENTS = 32;
const MAX_BUFFERED_BYTES = 2 * 1024 * 1024;
const CATCH_UP_MS = 100;

export type ScreenViewSource = {
  watch(listener: ScreenViewListener): ScreenViewHandle;
};

export type ScreenTransportOptions = {
  /** How far behind a client may be before frames are skipped instead of queued. */
  slowBytes?: number;
  /** How long a behind client waits for the newest frame before it is sent. */
  catchUpMs?: number;
};

const tickets = new Map<string, number>();

/** The ticket a view connects with. `ttlMs` exists so the transport's own test can prove an expired one is refused. */
export function screenViewTicket(ttlMs = TICKET_MS): string {
  const now = Date.now();
  for (const [key, expires] of tickets) if (expires <= now) tickets.delete(key);
  if (tickets.size >= 128) throw new Error("Too many pending screen view connections.");
  const ticket = randomBytes(32).toString("base64url");
  tickets.set(ticket, now + ttlMs);
  return `${SCREEN_STREAM_PATH}?ticket=${ticket}`;
}

/** The binary frame: a big-endian `u32` header length, the JSON header and the JPEG, exactly as a browser pane sends. */
export function encodeScreenFrame(header: Omit<ScreenViewFrame, "image">, image: Uint8Array): Uint8Array {
  return encodeBrowserFrame({ tabId: SCREEN_DEVICE_ID, width: header.width, height: header.height, seq: header.seq }, image);
}

export function attachScreenTransport(server: EventEmitter, source: ScreenViewSource, allowedHosts?: ReadonlySet<string>, options: ScreenTransportOptions = {}): () => void {
  const slowBytes = options.slowBytes ?? MAX_BUFFERED_BYTES;
  const catchUpMs = options.catchUpMs ?? CATCH_UP_MS;
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== SCREEN_STREAM_PATH) return;
    const reject = () => { socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); };
    if (!validTerminalOrigin(request, allowedHosts) || wss.clients.size >= MAX_CLIENTS) { reject(); return; }
    const token = url.searchParams.get("ticket") ?? "";
    const expires = tickets.get(token);
    tickets.delete(token);
    if (expires === undefined || expires <= Date.now()) { reject(); return; }
    wss.handleUpgrade(request, socket, head, (ws) => {
      let alive = true;
      ws.on("pong", () => { alive = true; });
      const heartbeat = setInterval(() => { if (!alive) ws.terminate(); else { alive = false; ws.ping(); } }, 30_000);
      heartbeat.unref();
      let pending: ScreenViewFrame | undefined;
      let catchUp: ReturnType<typeof setTimeout> | undefined;
      const sendState = (state: ScreenViewSnapshot) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "state", ...state }));
      };
      const sendFrame = (frame: ScreenViewFrame) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (ws.bufferedAmount > slowBytes) {
          pending = frame;
          catchUp ??= setTimeout(() => {
            catchUp = undefined;
            const latest = pending;
            pending = undefined;
            if (latest) sendFrame(latest);
          }, catchUpMs);
          return;
        }
        ws.send(encodeScreenFrame(frame, frame.image));
      };
      const view = source.watch({ state: sendState, frame: sendFrame });
      ws.on("message", () => {
        // A read-only view sends nothing: an unexpected message is ignored rather than answered.
      });
      ws.on("error", () => ws.terminate());
      ws.once("close", () => {
        clearInterval(heartbeat);
        if (catchUp) clearTimeout(catchUp);
        view.close();
      });
    });
  };
  server.on("upgrade", onUpgrade);
  return () => {
    server.off("upgrade", onUpgrade);
    for (const client of wss.clients) client.terminate();
    wss.close();
    tickets.clear();
  };
}
