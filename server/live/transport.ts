/**
 * The browser's live-call socket: `POST /__hui/sessions/:id/live` mints a single-use ticket for one call, and the
 * browser opens `/__hui/live?ticket=…` without a header it could not send. The gateway relays JSON events both ways
 * between that socket and the call manager; a closed ticket or a closed socket ends the call.
 */
import { randomBytes } from "node:crypto";
import type { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { validTerminalOrigin } from "../terminals/transport.ts";
import type { LiveCallManager } from "./live-calls.ts";

export const LIVE_SOCKET_PATH = "/__hui/live";
const TICKET_MS = 15_000;
const MAX_TICKETS = 64;
const MAX_PAYLOAD = 256 * 1024;

type LiveTicket = { callId: string; sessionId: string; expires: number };
const tickets = new Map<string, LiveTicket>();

/** A single-use socket path for one call; undefined when too many tickets wait unused. */
export function liveSocketTicket(callId: string, sessionId: string): string | undefined {
  const now = Date.now();
  for (const [key, ticket] of tickets) if (ticket.expires <= now) tickets.delete(key);
  if (tickets.size >= MAX_TICKETS) return undefined;
  const token = randomBytes(32).toString("base64url");
  tickets.set(token, { callId, sessionId, expires: now + TICKET_MS });
  return `${LIVE_SOCKET_PATH}?ticket=${token}`;
}

/** Test hook: forget every unused ticket. */
export function clearLiveSocketTickets(): void {
  tickets.clear();
}

export function attachLiveTransport(server: EventEmitter, calls: LiveCallManager, allowedHosts?: ReadonlySet<string>): () => void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });
  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== LIVE_SOCKET_PATH) return;
    const reject = (status: string) => { socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); };
    if (!validTerminalOrigin(request, allowedHosts) || wss.clients.size >= 32) { reject("403 Forbidden"); return; }
    const token = url.searchParams.get("ticket") ?? "";
    const ticket = tickets.get(token);
    tickets.delete(token);
    if (!ticket || ticket.expires <= Date.now()) { reject("403 Forbidden"); return; }
    wss.handleUpgrade(request, socket, head, (browser) => {
      let attached: ReturnType<LiveCallManager["attach"]>;
      let closed = false;
      const finish = () => {
        if (closed) return;
        closed = true;
        clearInterval(ping);
        attached?.disconnect();
        if (browser.readyState === browser.OPEN || browser.readyState === browser.CONNECTING) browser.close(1000);
      };
      const send = (event: unknown) => {
        if (browser.readyState === browser.OPEN) browser.send(JSON.stringify(event));
      };
      attached = calls.attach(ticket.callId, ticket.sessionId, send);
      if (!attached) { browser.close(1008, "call not available"); socket.destroy(); return; }
      let alive = true;
      browser.on("pong", () => { alive = true; });
      const ping = setInterval(() => {
        if (!alive) { browser.terminate(); finish(); return; }
        alive = false;
        if (browser.readyState === browser.OPEN) browser.ping();
      }, 30_000);
      ping.unref();
      browser.on("message", (data, binary) => {
        if (binary) return;
        attached?.receive(data.toString());
      });
      browser.on("close", finish);
      browser.on("error", finish);
    });
  };
  server.on("upgrade", onUpgrade);
  return () => {
    server.off("upgrade", onUpgrade);
    for (const client of wss.clients) client.terminate();
    wss.close();
  };
}
