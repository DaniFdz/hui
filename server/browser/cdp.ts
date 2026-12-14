/**
 * Chrome DevTools Protocol over `--remote-debugging-pipe`.
 *
 * Commands are NUL-terminated JSON written to the browser's fd 3; responses and
 * events arrive the same way on fd 4. No TCP port is opened, so neither another
 * local user nor a web page can attach to the managed browser, and the browser
 * exits as soon as the gateway's end of the pipe closes.
 */
import type { Readable, Writable } from "node:stream";

export type CdpEvent = { method: string; params: Record<string, unknown>; sessionId?: string };

export class CdpError extends Error {
  readonly code: number | undefined;
  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
  }
}

export type CdpLateSettlement = "ok" | "error" | "disposed";

/** A timed-out input may still execute. Overflow requires quarantine until disposal. */
export class CdpInputTimeoutError extends CdpError {
  readonly completion: Promise<CdpLateSettlement> | undefined;
  readonly overflow: boolean;
  constructor(message: string, completion: Promise<CdpLateSettlement> | undefined, overflow: boolean) {
    super(message);
    this.completion = completion;
    this.overflow = overflow;
  }
}

type LateInput = { completion: Promise<CdpLateSettlement>; resolve: (value: CdpLateSettlement) => void; release: boolean };
type LateInputs = { commands: Map<number, LateInput>; overflow: boolean };

type Pending = {
  method: string;
  sessionId?: string;
  disposed?: boolean;
  tracked?: LateInput;
  overflow?: boolean;
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

/** A full-page screenshot is the largest legitimate message. */
export const CDP_MAX_MESSAGE_BYTES = 128 * 1024 * 1024;
export const CDP_COMMAND_TIMEOUT_MS = 30_000;
export const CDP_MAX_LATE_INPUTS_PER_SESSION = 128;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class CdpConnection {
  readonly #writer: Writable;
  readonly #pending = new Map<number, Pending>();
  readonly #lateInputs = new Map<string, LateInputs>();
  readonly #listeners = new Set<(event: CdpEvent) => void>();
  readonly #closeListeners = new Set<(reason: Error) => void>();
  #chunks: Buffer[] = [];
  #buffered = 0;
  #nextId = 0;
  #closed: Error | undefined;

  constructor(writer: Writable, reader: Readable) {
    this.#writer = writer;
    reader.on("data", (chunk: Buffer) => this.#receive(chunk));
    reader.once("end", () => this.#close(new CdpError("The browser connection closed.")));
    reader.once("close", () => this.#close(new CdpError("The browser connection closed.")));
    reader.once("error", (error: Error) => this.#close(new CdpError(`The browser connection failed: ${error.message}`)));
    writer.once("error", (error: Error) => this.#close(new CdpError(`The browser connection failed: ${error.message}`)));
  }

  get closed(): boolean {
    return this.#closed !== undefined;
  }

  send<T extends Record<string, unknown> = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = CDP_COMMAND_TIMEOUT_MS,
    options?: { trackSettlement?: boolean },
  ): Promise<T> {
    if (this.#closed) return Promise.reject(this.#closed);
    const id = ++this.#nextId;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const pending = this.#pending.get(id);
        this.#pending.delete(id);
        const message = `The browser did not answer ${method} within ${Math.round(timeoutMs / 1000)} s.`;
        if (pending && sessionId && (options?.trackSettlement ?? method.startsWith("Input."))) {
          reject(new CdpInputTimeoutError(message, pending.disposed ? Promise.resolve("disposed") : pending.tracked?.completion, pending.disposed ? false : pending.overflow ?? false));
        } else reject(new CdpError(message));
      }, timeoutMs);
      const pending: Pending = { method, sessionId, resolve: resolve as (value: Record<string, unknown>) => void, reject, timer };
      this.#pending.set(id, pending);
      try {
        const frame = `${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`;
        if (sessionId && (options?.trackSettlement ?? method.startsWith("Input."))) {
          let state = this.#lateInputs.get(sessionId);
          if (!state) {
            state = { commands: new Map(), overflow: false };
            this.#lateInputs.set(sessionId, state);
          }
          if (state.commands.size >= CDP_MAX_LATE_INPUTS_PER_SESSION) {
            state.overflow = true;
            pending.overflow = true;
          } else {
            let settle!: (value: CdpLateSettlement) => void;
            const completion = new Promise<CdpLateSettlement>((resolveLate) => { settle = resolveLate; });
            const release = (method === "Input.dispatchMouseEvent" && params["type"] === "mouseReleased") ||
              (method === "Input.dispatchKeyEvent" && params["type"] === "keyUp");
            pending.tracked = { completion, resolve: settle, release };
            state.commands.set(id, pending.tracked);
          }
        }
        // A throwing write can have partially delivered the frame; retain its tracker.
        this.#writer.write(frame);
      } catch (error) {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(error instanceof Error ? error : new CdpError("The browser connection is not writable."));
      }
    });
  }

  /** Snapshot of dispatched, unsettled mutations; overflow stays set until disposal.
   * Input commands are tracked by default; opt other operator mutations in with
   * send's trackSettlement option. Unrelated Runtime.evaluate calls stay untracked. */
  lateInputs(sessionId: string): { completions: readonly Promise<CdpLateSettlement>[]; releases?: readonly Promise<CdpLateSettlement>[]; overflow: boolean } {
    const state = this.#lateInputs.get(sessionId);
    const commands = state ? [...state.commands.values()] : [];
    const releases = commands.filter((item) => item.release).map((item) => item.completion);
    return { completions: commands.map((item) => item.completion), ...(releases.length ? { releases } : {}), overflow: state?.overflow ?? false };
  }

  /** Call when a tab is discarded, even if Chrome has not emitted a detach event. */
  disposeSession(sessionId: string): void {
    for (const pending of this.#pending.values()) if (pending.sessionId === sessionId) pending.disposed = true;
    const state = this.#lateInputs.get(sessionId);
    if (!state) return;
    this.#lateInputs.delete(sessionId);
    for (const item of state.commands.values()) item.resolve("disposed");
  }

  on(listener: (event: CdpEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  onClose(listener: (reason: Error) => void): () => void {
    if (this.#closed) {
      listener(this.#closed);
      return () => undefined;
    }
    this.#closeListeners.add(listener);
    return () => this.#closeListeners.delete(listener);
  }

  close(reason = "The browser connection was closed."): void {
    this.#close(new CdpError(reason));
    try { this.#writer.end(); } catch { /* Already closed. */ }
  }

  #receive(chunk: Buffer): void {
    if (this.#closed) return;
    let start = 0;
    let end = chunk.indexOf(0, start);
    while (end !== -1) {
      this.#chunks.push(chunk.subarray(start, end));
      const text = Buffer.concat(this.#chunks).toString("utf8");
      this.#chunks = [];
      this.#buffered = 0;
      this.#dispatch(text);
      if (this.#closed) return;
      start = end + 1;
      end = chunk.indexOf(0, start);
    }
    if (start < chunk.length) {
      this.#chunks.push(chunk.subarray(start));
      this.#buffered += chunk.length - start;
      if (this.#buffered > CDP_MAX_MESSAGE_BYTES) this.#close(new CdpError("The browser sent an oversized protocol message."));
    }
  }

  #dispatch(text: string): void {
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      this.#close(new CdpError("The browser sent malformed protocol data."));
      return;
    }
    if (!isRecord(message)) return;
    const id = message["id"];
    if (typeof id === "number") {
      const pending = this.#pending.get(id);
      for (const [sessionId, state] of this.#lateInputs) {
        const item = state.commands.get(id);
        if (!item) continue;
        state.commands.delete(id);
        if (!state.commands.size && !state.overflow) this.#lateInputs.delete(sessionId);
        item.resolve(isRecord(message["error"]) ? "error" : "ok");
        break;
      }
      if (!pending) return;
      this.#pending.delete(id);
      clearTimeout(pending.timer);
      const error = message["error"];
      if (isRecord(error)) {
        const detail = typeof error["message"] === "string" ? error["message"] : `${pending.method} failed.`;
        pending.reject(new CdpError(detail, typeof error["code"] === "number" ? error["code"] : undefined));
      } else {
        pending.resolve(isRecord(message["result"]) ? message["result"] : {});
      }
      return;
    }
    const method = message["method"];
    if (typeof method !== "string") return;
    const event: CdpEvent = {
      method,
      params: isRecord(message["params"]) ? message["params"] : {},
      ...(typeof message["sessionId"] === "string" ? { sessionId: message["sessionId"] } : {}),
    };
    if (method === "Target.detachedFromTarget" && typeof event.params["sessionId"] === "string") {
      this.disposeSession(event.params["sessionId"]);
    }
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch {
        // One faulty observer must not stop protocol dispatch for the rest.
      }
    }
  }

  #close(reason: Error): void {
    if (this.#closed) return;
    this.#closed = reason;
    this.#chunks = [];
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(reason);
    }
    this.#pending.clear();
    for (const sessionId of this.#lateInputs.keys()) this.disposeSession(sessionId);
    const listeners = [...this.#closeListeners];
    this.#closeListeners.clear();
    this.#listeners.clear();
    for (const listener of listeners) {
      try { listener(reason); } catch { /* Observers cannot veto closing. */ }
    }
  }
}
