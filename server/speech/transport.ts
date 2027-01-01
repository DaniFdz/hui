/**
 * The microphone's listen socket for voice mode: a guarded POST mints a short-lived, single-use ticket bound to one
 * HUI session, and the browser opens `/__hui/voice/listen?ticket=…` without any header it could not send. The gateway
 * connects to `pi-speech`'s `/listen` with the speech service's token (the browser never sees it), relays the
 * browser's 16 kHz PCM16 microphone frames and the service's JSON events, and marks the session's voice mode on while
 * the speech service; tickets are single-use and bound to no session. Adapted from `sessions/transport.ts` and
 * pi-roam-voice's `bridge.ts` (MIT).
 */
import { randomBytes } from "node:crypto";
import type { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { validTerminalOrigin } from "../terminals/transport.ts";
import type { SpeechService } from "./speech-service.ts";

export const VOICE_LISTEN_PATH = "/__hui/voice/listen";
const TICKET_MS = 15_000;
const MAX_CLIENTS = 32;
const MAX_TICKETS = 128;
const MAX_PAYLOAD = 256 * 1024;
const UPSTREAM_OPEN_MS = 5_000;
const MAX_BUFFERED = 64;

type ListenTicket = { silence: number; interim: boolean; expires: number };
const tickets = new Map<string, ListenTicket>();

/** A single-use socket path for a microphone hearing a pause of `silence` seconds; undefined when there are too many
 * unused tickets. */
export function voiceListenTicket(silence: number, interim = false): string | undefined {
  const now = Date.now();
  for (const [key, ticket] of tickets) if (ticket.expires <= now) tickets.delete(key);
  if (tickets.size >= MAX_TICKETS) return undefined;
  const ticket = randomBytes(32).toString("base64url");
  tickets.set(ticket, { silence, interim, expires: now + TICKET_MS });
  return `${VOICE_LISTEN_PATH}?ticket=${ticket}`;
}

/** Test hook: forget every unused ticket. */
export function clearVoiceListenTickets(): void {
  tickets.clear();
}

/** `/__hui/voice/listen`: relays one browser's microphone socket to the speech service's `/listen`. */
export function attachVoiceTransport(server: EventEmitter, speech: SpeechService, allowedHosts?: ReadonlySet<string>): () => void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD });
  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== VOICE_LISTEN_PATH) return;
    const reject = (status: string) => { socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); };
    if (!validTerminalOrigin(request, allowedHosts) || wss.clients.size >= MAX_CLIENTS) { reject("403 Forbidden"); return; }
    const token = url.searchParams.get("ticket") ?? "";
    const ticket = tickets.get(token);
    tickets.delete(token);
    if (!ticket || ticket.expires <= Date.now()) { reject("403 Forbidden"); return; }
    void relay(request, socket, head, ticket);
  };

  async function relay(request: IncomingMessage, socket: Duplex, head: Buffer, ticket: ListenTicket): Promise<void> {
    let target: { url: string; token: string; headers?: Record<string, string> };
    try {
      target = await speech.listenTarget(ticket.silence, ticket.interim);
    } catch (error) {
      socket.end(`HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n`);
      void error;
      return;
    }
    const upstream = new WebSocket(target.url, { headers: { Authorization: `Bearer ${target.token}`, ...target.headers }, maxPayload: MAX_PAYLOAD });
    // The speech server greets a new socket at once (`ready`); keep anything that arrives before the browser is wired.
    const early: { data: unknown; binary: boolean }[] = [];
    let sink: ((data: unknown, binary: boolean) => void) | undefined;
    upstream.on("message", (data, binary) => {
      if (sink) sink(data, binary);
      else if (early.length < MAX_BUFFERED) early.push({ data, binary });
    });
    const opened = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), UPSTREAM_OPEN_MS);
      upstream.once("open", () => { clearTimeout(timer); resolve(true); });
      upstream.once("error", () => { clearTimeout(timer); resolve(false); });
      upstream.once("close", () => { clearTimeout(timer); resolve(false); });
    });
    if (!opened) {
      upstream.terminate();
      socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(request, socket, head, (browser) => {
      browser.binaryType = "nodebuffer";
      let closed = false;
      let alive = true;
      const finish = () => {
        if (closed) return;
        closed = true;
        clearInterval(ping);
        if (browser.readyState === WebSocket.OPEN || browser.readyState === WebSocket.CONNECTING) browser.close(1000);
        if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) upstream.close(1000);
      };
      const ping = setInterval(() => {
        if (!alive) { finish(); browser.terminate(); upstream.terminate(); return; }
        alive = false;
        if (browser.readyState === WebSocket.OPEN) browser.ping();
      }, 30_000);
      ping.unref();
      const buffered: Buffer[] = [];
      browser.on("pong", () => { alive = true; });
      browser.on("message", (data, binary) => {
        if (upstream.readyState !== WebSocket.OPEN) {
          if (binary && buffered.length < MAX_BUFFERED) buffered.push(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
          return;
        }
        if (binary) {
          upstream.send(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
          return;
        }
        const text = data.toString();
        try {
          const command = JSON.parse(text) as { type?: unknown; silence?: unknown };
          if (command.type === "reset") upstream.send(JSON.stringify({ type: "reset" }));
          else if (command.type === "vad" && typeof command.silence === "number" && command.silence >= 0.3 && command.silence <= 2) {
            upstream.send(JSON.stringify({ type: "vad", silence: command.silence }));
          }
        } catch { /* only known commands pass */ }
      });
      sink = (data, binary) => {
        if (browser.readyState !== WebSocket.OPEN) return;
        if (binary) {
          // The room sends binary TTS frames from other members; a dictation room has none to forward.
          if (!ticket.interim) browser.send(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
          return;
        }
        const text = String(data);
        if (!ticket.interim) { browser.send(text); return; }
        let event: { type?: unknown; micSampleRate?: unknown };
        try { event = JSON.parse(text) as typeof event; } catch { return; }
        if (event.type === "welcome") {
          const sampleRate = typeof event.micSampleRate === "number" ? event.micSampleRate : 16000;
          browser.send(JSON.stringify({ type: "ready", sampleRate, silence: ticket.silence }));
          return;
        }
        if (event.type === "speech_start" || event.type === "speech_end" || event.type === "final" || event.type === "interim" || event.type === "vad" || event.type === "error") browser.send(text);
      };
      for (const message of early.splice(0)) sink(message.data, message.binary);
      upstream.on("close", () => finish());
      upstream.on("error", () => finish());
      browser.on("close", () => finish());
      browser.on("error", () => finish());
      for (const frame of buffered.splice(0)) if (upstream.readyState === WebSocket.OPEN) upstream.send(frame);
    });
  }

  server.on("upgrade", onUpgrade);
  return () => {
    server.off("upgrade", onUpgrade);
    for (const client of wss.clients) client.terminate();
    wss.close();
    tickets.clear();
  };
}
