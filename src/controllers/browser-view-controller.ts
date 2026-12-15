/**
 * Lit controller behind every live view of a conversation's browser tabs. It owns the live-view socket and
 * its reconnects, the decoded frames as object URLs, and a small cross-view cache of each conversation's newest
 * frame so a remounted view paints at once. Layout and wording stay in `lib/browser-view.ts`.
 */
import type { ReactiveController, ReactiveControllerHost } from "lit";
import { BrowserProtocolIncompatible, decodeBrowserFrame, parseBrowserViewMessage } from "../api/browser.ts";
import { OutdatedBuildError } from "../api/offline.ts";
import type { BrowserViewAction, BrowserViewControl, BrowserViewState } from "../api/schema/browser.ts";
import { pointPosition, type BrowserViewConnection, type PreviewFrame } from "../lib/browser-view.ts";

/** `stream` follows the page while it repaints; `snapshot` takes the current
 * frame once and disconnects, for a view nobody is actively watching. */
export type BrowserViewMode = "stream" | "snapshot";

/** A frame ready for an `<img>`; `src` is an object URL this controller owns. */
export type BrowserFrameImage = PreviewFrame & { src: string; width: number; height: number };

export type BrowserViewSocketFactory = (sessionId: string) => Promise<WebSocket>;

const POINTER_MS = 1_600;
const SNAPSHOT_TIMEOUT_MS = 8_000;
const STREAM_PAUSED_MS = 2_000;
const MAX_RETRIES = 5;
const RECENT_LIMIT = 16;

type RecentFrame = PreviewFrame & { blob: Blob; width: number; height: number };

/** The newest frame per conversation, shared by every view of it, so a view
 * that remounts (a re-render, a new turn, a reopened panel) shows the page at
 * once. Blobs, not object URLs: each controller creates and revokes its own. */
const recent = new Map<string, RecentFrame>();

function remember(sessionId: string, frame: RecentFrame): void {
  recent.delete(sessionId);
  recent.set(sessionId, frame);
  const oldest = recent.keys().next();
  if (recent.size > RECENT_LIMIT && !oldest.done) recent.delete(oldest.value);
}

/** Test isolation only. */
export function forgetRecentBrowserFrames(): void {
  recent.clear();
}

/**
 * One view of a conversation's managed-browser tabs over the live-view socket:
 * its state, the latest frame, the latest agent action and a short-lived
 * marker where the agent clicked. The last frame survives disconnecting.
 */
export class BrowserViewController implements ReactiveController {
  view: BrowserViewState | undefined;
  connection: BrowserViewConnection = "idle";
  streamPaused = false;
  frame: BrowserFrameImage | undefined;
  action: BrowserViewAction | undefined;
  /** The page selection the operator copied, for the pane to write to their clipboard. */
  clipboard: { text: string; seq: number } | undefined;
  pointer: { left: number; top: number; key: number } | undefined;
  readonly #host: ReactiveControllerHost;
  readonly #open: BrowserViewSocketFactory;
  readonly #onStreamLoss: (() => void) | undefined;
  readonly #onState: (() => void) | undefined;
  #sessionId = "";
  #mode: BrowserViewMode | undefined;
  #socket: WebSocket | undefined;
  #generation = 0;
  #retries = 0;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #pointerTimer: ReturnType<typeof setTimeout> | undefined;
  #clipboardSeq = 0;
  #inputSeq = 0;
  #pendingInput = new Set<number>();
  #onInput: ((accepted: boolean, reason?: string) => void) | undefined;
  #snapshotTimer: ReturnType<typeof setTimeout> | undefined;
  #stallTimer: ReturnType<typeof setTimeout> | undefined;
  #pendingFrameAck: number | undefined;
  #ackScheduled = false;

  constructor(host: ReactiveControllerHost, open: BrowserViewSocketFactory, onStreamLoss?: () => void, onState?: () => void) {
    this.#host = host;
    this.#open = open;
    this.#onStreamLoss = onStreamLoss;
    this.#onState = onState;
    host.addController(this);
  }

  /** Admission acknowledgements return credit; acceptance does not mean the page applied input. */
  onInput(callback: (accepted: boolean, reason?: string) => void): void { this.#onInput = callback; }
  get unacknowledgedInput(): number { return this.#pendingInput.size; }

  /** The current connection's purpose; undefined while idle or given up. */
  get mode(): BrowserViewMode | undefined {
    return this.#mode;
  }

  hostDisconnected(): void {
    this.disconnect();
    this.#setFrame(undefined);
  }

  connect(sessionId: string, mode: BrowserViewMode): void {
    if (sessionId === this.#sessionId && mode === this.#mode && this.connection !== "disconnected") return;
    this.disconnect();
    if (sessionId !== this.#sessionId) {
      this.#sessionId = sessionId;
      this.view = undefined;
      this.action = undefined;
      const cached = recent.get(sessionId);
      this.#setFrame(cached ? { ...this.#describe(cached), src: URL.createObjectURL(cached.blob) } : undefined);
    }
    this.#mode = mode;
    this.#retries = 0;
    const generation = this.#generation;
    if (mode === "snapshot") this.#snapshotTimer = setTimeout(() => { if (generation === this.#generation) this.disconnect(); }, SNAPSHOT_TIMEOUT_MS);
    void this.#attempt(generation);
  }

  /** Stop receiving; the last frame, state and action stay. */
  disconnect(): void {
    this.#generation += 1;
    this.#pendingInput.clear();
    clearTimeout(this.#retry);
    clearTimeout(this.#snapshotTimer);
    clearTimeout(this.#pointerTimer);
    this.#clearStall();
    this.#pendingFrameAck = undefined;
    this.#ackScheduled = false;
    this.pointer = undefined;
    this.#mode = undefined;
    if (this.#socket) {
      this.#socket.onmessage = null;
      this.#socket.onclose = null;
      this.#socket.close();
      this.#socket = undefined;
    }
    this.connection = "idle";
    this.#host.requestUpdate();
  }

  /** Watch one of the conversation's tabs; null follows the agent. */
  select(tabId: string | null): void {
    this.send({ action: "select", tabId });
  }

  /** Operator input or Continue for a tab the agent handed over; dropped while disconnected. */
  /** Bytes still waiting for the browser's WebSocket transport. */
  get bufferedAmount(): number { return this.#socket?.bufferedAmount ?? 0; }

  send(control: BrowserViewControl): void {
    if (this.connection !== "live" || this.#socket?.readyState !== WebSocket.OPEN) return;
    if (control.action === "select" || control.action === "takeover") {
      this.#socket.send(JSON.stringify(control));
      return;
    }
    if (this.#pendingInput.size >= 8) return;
    const seq = ++this.#inputSeq;
    this.#pendingInput.add(seq);
    try { this.#socket.send(JSON.stringify({ ...control, seq })); }
    catch (error) { this.#pendingInput.delete(seq); throw error; }
  }

  async #attempt(generation: number): Promise<void> {
    this.connection = this.#retries ? "reconnecting" : "connecting";
    this.#host.requestUpdate();
    let socket: WebSocket;
    try {
      socket = await this.#open(this.#sessionId);
    } catch (error) {
      if (generation === this.#generation) {
        if (error instanceof BrowserProtocolIncompatible || error instanceof OutdatedBuildError) this.#incompatible();
        else this.#failed(generation);
      }
      return;
    }
    if (generation !== this.#generation) {
      socket.close();
      return;
    }
    this.#socket = socket;
    socket.binaryType = "arraybuffer";
    socket.onmessage = (message: MessageEvent) => {
      if (generation === this.#generation) this.#receive(message.data);
    };
    socket.onclose = (event) => {
      if (generation !== this.#generation) return;
      this.#socket = undefined;
      this.#pendingInput.clear();
      this.#clearStall();
      this.#pendingFrameAck = undefined;
      this.#ackScheduled = false;
      if (event?.code === 4406) this.#incompatible();
      else this.#failed(generation);
    };
  }

  #incompatible(): void {
    this.#onStreamLoss?.();
    clearTimeout(this.#retry);
    clearTimeout(this.#snapshotTimer);
    this.#pendingInput.clear();
    this.connection = "incompatible";
    this.#host.requestUpdate();
  }

  #failed(generation: number): void {
    if (this.#mode === "stream") this.#onStreamLoss?.();
    // A snapshot is best effort; a stream retries a few times, then waits for connect().
    if (this.#mode === "snapshot") {
      this.disconnect();
      return;
    }
    if (++this.#retries > MAX_RETRIES) {
      this.#mode = undefined;
      this.connection = "disconnected";
      this.#host.requestUpdate();
      return;
    }
    this.connection = "reconnecting";
    this.#host.requestUpdate();
    this.#retry = setTimeout(() => {
      if (generation === this.#generation) void this.#attempt(generation);
    }, Math.min(1000 * 2 ** (this.#retries - 1), 10_000));
  }

  #receive(data: unknown): void {
    if (typeof data === "string") {
      let raw: unknown;
      try {
        raw = JSON.parse(data);
      } catch {
        return;
      }
      const message = parseBrowserViewMessage(raw);
      if (!message) return;
      if (message.type === "input") {
        if (this.#pendingInput.delete(message.seq)) this.#onInput?.(message.accepted, message.reason);
        return;
      }
      if (message.type === "clipboard") {
        this.clipboard = { text: message.text, seq: ++this.#clipboardSeq };
        this.#host.requestUpdate();
        return;
      }
      if (message.type === "state") {
        const { type: _type, ...view } = message;
        const wasCapturing = this.#mode === "stream" && this.connection === "live" && this.view?.running && this.view.watching;
        const captureChanged = !wasCapturing || this.view?.watching !== view.watching;
        this.view = view;
        if (this.#mode === "stream" && view.running && view.watching) {
          if (captureChanged) this.#watchStall();
        } else this.#clearStall();
        this.connection = "live";
        this.#retries = 0;
        this.#onState?.();
        this.#host.requestUpdate();
        // Nothing to take: the browser is stopped or this conversation has no tab.
        if (this.#mode === "snapshot" && (!view.running || view.watching === null)) this.disconnect();
        return;
      }
      const { type: _type, ...action } = message;
      this.action = action;
      const frame = this.frame;
      if (action.point && frame && action.tabId === frame.tabId) {
        this.pointer = { ...pointPosition(action.point, frame), key: (this.pointer?.key ?? 0) + 1 };
        clearTimeout(this.#pointerTimer);
        this.#pointerTimer = setTimeout(() => {
          this.pointer = undefined;
          this.#host.requestUpdate();
        }, POINTER_MS);
      }
      this.#host.requestUpdate();
      return;
    }
    if (!(data instanceof ArrayBuffer)) return;
    const decoded = decodeBrowserFrame(data);
    if (!decoded) return;
    this.#ackFrame(decoded.header.id);
    if (this.#mode === "stream" && this.connection === "live" && this.view?.running && this.view.watching === decoded.header.tabId) this.#watchStall();
    const tab = this.view?.tabs.find(({ id }) => id === decoded.header.tabId);
    // Copy into an ArrayBuffer-backed view; Blob does not accept shared memory.
    const frame: RecentFrame = {
      blob: new Blob([decoded.image.slice()], { type: "image/jpeg" }),
      tabId: decoded.header.tabId,
      title: tab?.title ?? "",
      pageUrl: tab?.url ?? "",
      width: decoded.header.width,
      height: decoded.header.height,
    };
    remember(this.#sessionId, frame);
    this.#setFrame({ ...this.#describe(frame), src: URL.createObjectURL(frame.blob) });
    this.#host.requestUpdate();
    if (this.#mode === "snapshot") { this.#flushFrameAck(); this.disconnect(); }
  }

  #ackFrame(id: number): void {
    // WebSocket frames arrive in order, including across uint32 wrap and tab changes.
    this.#pendingFrameAck = id;
    if (this.#ackScheduled) return;
    this.#ackScheduled = true;
    const generation = this.#generation;
    const socket = this.#socket;
    queueMicrotask(() => {
      if (generation !== this.#generation || socket !== this.#socket) return;
      this.#flushFrameAck();
    });
  }

  #flushFrameAck(): void {
    const id = this.#pendingFrameAck;
    this.#pendingFrameAck = undefined;
    this.#ackScheduled = false;
    if (id !== undefined && this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify({ f: id }));
  }

  #clearStall(): void {
    clearTimeout(this.#stallTimer);
    this.#stallTimer = undefined;
    this.streamPaused = false;
  }

  #watchStall(): void {
    this.#clearStall();
    this.#stallTimer = setTimeout(() => {
      this.#stallTimer = undefined;
      this.streamPaused = true;
      this.#host.requestUpdate();
    }, STREAM_PAUSED_MS);
  }

  #describe(frame: RecentFrame): Omit<BrowserFrameImage, "src"> {
    return { tabId: frame.tabId, title: frame.title, pageUrl: frame.pageUrl, width: frame.width, height: frame.height };
  }

  #setFrame(next: BrowserFrameImage | undefined): void {
    const previous = this.frame;
    this.frame = next;
    if (previous && previous.src !== next?.src) URL.revokeObjectURL(previous.src);
  }
}
