/**
 * Live view of a conversation's managed-browser tabs for its browser pane.
 *
 * Same capability model as shared terminals: WebSocket cannot carry x-hui, so
 * a guarded POST mints a short-lived, single-use ticket bound to one
 * conversation, and the upgrade also enforces same-origin and Host checks.
 * The stream is view-only except for a tab the agent handed to the operator or
 * the operator took: there the socket also carries their pointer, wheel, key
 * and pasted-text input, the takeover that stops the run, and the Continue that
 * ends it. Frames go out in the binary layout `encodeBrowserFrame` writes.
 */
import { randomBytes } from "node:crypto";
import type { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type { BrowserViewControl, BrowserViewMessage } from "../api/browser.ts";
import { BrowserToolError, type BrowserViewFrame, type BrowserViewHandle, type BrowserViewListener } from "./manager.ts";
import { validTerminalOrigin } from "../terminals/transport.ts";

export const BROWSER_STREAM_PATH = "/__hui/browser-stream";
export const BROWSER_STREAM_PROTO = 2;
export const BROWSER_STREAM_INCOMPATIBLE = 4406;
/** A slow client skips frames instead of queueing them; the newest frame is
 * sent once it catches up, so an idle page never stays stale. */
const MAX_BUFFERED_BYTES = 2 * 1024 * 1024;
const CATCH_UP_MS = 100;
const MAX_CLIENTS = 32;
const TICKET_MS = 15_000;

/** Socket-wide IDs continue across tab switches; only actually sent IDs can release credit. */
export class BrowserFrameCredit {
  #next: number;
  #outstanding: number[] = [];
  constructor(next = 0) { this.#next = next >>> 0; }
  get full(): boolean { return this.#outstanding.length >= 2; }
  issue(): number {
    if (this.full) throw new Error("Browser frame credit exhausted");
    const id = this.#next;
    this.#next = (id + 1) >>> 0;
    this.#outstanding.push(id);
    return id;
  }
  ack(id: number): boolean {
    const index = this.#outstanding.indexOf(id);
    if (index < 0) return false;
    this.#outstanding.splice(0, index + 1);
    return true;
  }
  reset(): void { this.#outstanding.length = 0; }
}

export type BrowserViewSource = {
  watch(owner: string, listener: BrowserViewListener): BrowserViewHandle;
};

const TAB_ID = /^t\d{1,6}$/u;
const MAX_COORDINATE = 100_000;
/** A pasted value the operator's view may insert, in UTF-16 code units. */
const MAX_INSERTED = 1_024;

/** Untrusted client frame → the control it may be. Anything else is ignored. */
export function parseBrowserViewControl(value: unknown): BrowserViewControl | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const action = record["action"];
  if ((action === "select" || action === "takeover") && Object.keys(record).some((key) => key !== "action" && key !== "tabId")) return undefined;
  if (action === "select") {
    const tabId = record["tabId"];
    return tabId === null || (typeof tabId === "string" && TAB_ID.test(tabId)) ? { action: "select", tabId: tabId as string | null } : undefined;
  }
  const tabId = record["tabId"];
  if (typeof tabId !== "string" || !TAB_ID.test(tabId)) return undefined;
  const coordinate = (raw: unknown): number | undefined =>
    typeof raw === "number" && Number.isFinite(raw) && Math.abs(raw) <= MAX_COORDINATE ? raw : undefined;
  if (action === "takeover") return { action: "takeover", tabId };
  const since = record["since"], by = record["by"];
  if (typeof since !== "string" || !since || since.length > 64 || (by !== "agent" && by !== "operator")) return undefined;
  const seq = record["seq"];
  if (seq !== undefined && (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0)) return undefined;
  const identity: { since: string; by: "agent" | "operator"; seq?: number } = { since, by, ...(seq === undefined ? {} : { seq }) };
  if (action === "continue") return { action: "continue", tabId, ...identity };
  if (action === "copy") return { action: "copy", tabId, ...identity };
  if (action === "insert") {
    const text = record["text"];
    return typeof text === "string" && text.length >= 1 && text.length <= MAX_INSERTED ? { action: "insert", tabId, ...identity, text } : undefined;
  }
  if (action === "key") {
    const key = record["key"];
    return typeof key === "string" && key.length >= 1 && key.length <= 40 ? { action: "key", tabId, ...identity, key } : undefined;
  }
  const x = coordinate(record["x"]);
  const y = coordinate(record["y"]);
  if (x === undefined || y === undefined) return undefined;
  if (action === "wheel") {
    const deltaX = coordinate(record["deltaX"]);
    const deltaY = coordinate(record["deltaY"]);
    return deltaX === undefined || deltaY === undefined ? undefined : { action: "wheel", tabId, ...identity, x, y, deltaX, deltaY };
  }
  if (action !== "pointer") return undefined;
  const kind = record["kind"];
  if (kind !== "move" && kind !== "down" && kind !== "up") return undefined;
  const button = record["button"];
  if (button !== "left" && button !== "right") return undefined;
  const rawCount = record["clickCount"];
  const clickCount = typeof rawCount === "number" && Number.isInteger(rawCount) && rawCount >= 1 && rawCount <= 3 ? rawCount : 1;
  return { action: "pointer", tabId, ...identity, kind, x, y, button, clickCount };
}

const tickets = new Map<string, { owner: string; expires: number }>();

export function browserViewTicket(owner: string): string {
  const now = Date.now();
  for (const [key, ticket] of tickets) if (ticket.expires <= now) tickets.delete(key);
  if (tickets.size >= 128) throw new BrowserToolError("Too many pending browser view connections.", 429);
  const ticket = randomBytes(32).toString("base64url");
  tickets.set(ticket, { owner, expires: now + TICKET_MS });
  return `${BROWSER_STREAM_PATH}?ticket=${ticket}`;
}

export function attachBrowserTransport(server: EventEmitter, source: BrowserViewSource, allowedHosts?: ReadonlySet<string>): () => void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024, perMessageDeflate: false });
  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== BROWSER_STREAM_PATH) return;
    const reject = () => { socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); };
    if (!validTerminalOrigin(request, allowedHosts) || wss.clients.size >= MAX_CLIENTS) { reject(); return; }
    const token = url.searchParams.get("ticket") ?? "";
    const ticket = tickets.get(token);
    tickets.delete(token);
    if (!ticket || ticket.expires <= Date.now()) { reject(); return; }
    wss.handleUpgrade(request, socket, head, (ws) => {
      // Do not attach a viewer or send data until the client explicitly names
      // a supported protocol. In particular, an old pane sends no proto.
      if (url.searchParams.getAll("proto").length !== 1 || url.searchParams.get("proto") !== String(BROWSER_STREAM_PROTO)) {
        ws.close(BROWSER_STREAM_INCOMPATIBLE, "incompatible protocol");
        return;
      }
      let alive = true;
      ws.on("pong", () => { alive = true; });
      const heartbeat = setInterval(() => { if (!alive) ws.terminate(); else { alive = false; ws.ping(); } }, 30_000);
      heartbeat.unref();
      let pending: BrowserViewFrame | undefined;
      let catchUp: ReturnType<typeof setTimeout> | undefined;
      let watching: string | null | undefined;
      let dropped = 0;
      const credit = new BrowserFrameCredit();
      const sendText = (message: BrowserViewMessage) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)); };
      const sendFrame = (frame: BrowserViewFrame) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (watching !== undefined && frame.tabId !== watching) return;
        if (credit.full || ws.bufferedAmount > MAX_BUFFERED_BYTES) {
          if (pending) dropped = Math.min(0xffffffff, dropped + 1);
          pending = frame;
          if (!credit.full) catchUp ??= setTimeout(() => {
            catchUp = undefined;
            const latest = pending;
            pending = undefined;
            if (latest) sendFrame(latest);
          }, CATCH_UP_MS);
          return;
        }
        if (pending) dropped = Math.min(0xffffffff, dropped + 1);
        pending = undefined;
        if (catchUp) { clearTimeout(catchUp); catchUp = undefined; }
        const id = credit.issue();
        const header: BrowserFrameHeader = { tabId: frame.tabId, width: frame.width, height: frame.height, seq: frame.seq, id, dropped };
        ws.send(encodeBrowserFrame(header, frame.image));
        dropped = 0;
      };
      const view = source.watch(ticket.owner, {
        state: (state) => {
          if (watching !== state.watching) {
            watching = state.watching;
            pending = undefined;
            dropped = 0;
            credit.reset();
            if (catchUp) { clearTimeout(catchUp); catchUp = undefined; }
          }
          sendText({ type: "state", ...state });
        },
        action: (action) => sendText({ type: "action", ...action }),
        frame: sendFrame,
      });
      ws.on("message", (data, binary) => {
        if (binary) return;
        try {
          const raw: unknown = JSON.parse(data.toString());
          if (typeof raw === "object" && raw !== null && !Array.isArray(raw) && Object.keys(raw).length === 1 && "f" in raw) {
            const id = (raw as { f: unknown }).f;
            if (typeof id === "number" && Number.isInteger(id) && id >= 0 && id <= 0xffffffff) {
              if (credit.ack(id)) {
                const latest = pending;
                pending = undefined;
                if (latest) sendFrame(latest);
              }
            }
            return;
          }
          const control = parseBrowserViewControl(raw);
          if (!control) {
            if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
              const seq = (raw as Record<string, unknown>)["seq"];
              if (typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0) sendText({ type: "input", seq, accepted: false, reason: "invalid" });
            }
            return;
          }
          if (control.action === "select") view.select(control.tabId);
          else view.operator(control, (text) => sendText({ type: "clipboard", text }), (reason) => {
            if ("seq" in control && control.seq !== undefined) sendText({ type: "input", seq: control.seq, accepted: reason === undefined, ...(reason ? { reason } : {}) });
            else if (reason) sendText({ type: "action", tabId: control.tabId, text: `Browser input was not sent (${reason}).`, at: new Date().toISOString() });
          });
        } catch {
          // Malformed control messages are ignored; the view stays as it is.
        }
      });
      ws.on("error", () => ws.terminate());
      ws.once("close", () => {
        clearInterval(heartbeat);
        if (catchUp) clearTimeout(catchUp);
        pending = undefined;
        credit.reset();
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

export type LegacyFrameHeader = { tabId: string; width: number; height: number; seq: number; id?: never; dropped?: never };
export type BrowserFrameHeader = { tabId: string; width: number; height: number; seq: number; id: number; dropped: number };

export function encodeBrowserFrame(header: LegacyFrameHeader, image: Uint8Array): Uint8Array;
export function encodeBrowserFrame(header: BrowserFrameHeader, image: Uint8Array): Uint8Array;
export function encodeBrowserFrame(header: LegacyFrameHeader | BrowserFrameHeader, image: Uint8Array): Uint8Array {
  const { id, dropped, ...metadata } = header;
  const json = new TextEncoder().encode(JSON.stringify(metadata));
  const protocol2 = id !== undefined && dropped !== undefined;
  const out = new Uint8Array(4 + json.length + (protocol2 ? 8 : 0) + image.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, json.length);
  out.set(json, 4);
  if (protocol2) {
    view.setUint32(4 + json.length, id);
    view.setUint32(8 + json.length, dropped);
  }
  out.set(image, 4 + json.length + (protocol2 ? 8 : 0));
  return out;
}
