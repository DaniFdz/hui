/**
 * Who is watching the gateway's screen, and the capture loop's lifetime.
 *
 * One loop per gateway, because a screen belongs to the device: the first viewer starts it and the last one stops it,
 * so a screen nobody watches costs nothing. A frame reaches viewers only when its bytes changed, at most every
 * `FRAME_INTERVAL_MS`, and a change that arrives inside that floor is kept as the one pending frame and sent when the
 * floor passes, so a single change is never dropped. A capture that fails is reported once and retried after a
 * backoff — never in a spin — and `shutdown()` leaves no child alive.
 */
import type { ScreenDisplay, ScreenStatus } from "../api/screen.ts";
import { detectBackend, FRAME_INTERVAL_MS, MAX_WIDTH, type BackendDetection, type CaptureSource } from "./backends.ts";
import { frameDigest, jpegSize, startCapture, type CaptureHandle } from "./capture.ts";

/** A frame as the socket sends it: the browser's own header, with the window screen as the device. */
export type ScreenViewFrame = { width: number; height: number; seq: number; image: Uint8Array };

/** What a viewer is told: the state without its `type`, which the transport adds. */
export type ScreenViewSnapshot = {
  capturing: boolean; backend?: ScreenStatus["backend"]; permission: ScreenStatus["permission"]; reason?: string;
  display?: ScreenDisplay; maxWidth: number; intervalMs: number; viewers: number;
};

export type ScreenViewListener = {
  state(state: ScreenViewSnapshot): void;
  frame(frame: ScreenViewFrame): void;
};

/** A viewer's place in the loop: closing it twice is harmless, and the last close stops the capture. */
export type ScreenViewHandle = { close(): void };

/** The clock the loop's floor and its backoff run on, replaced by a test so neither needs a real wait. */
export type ScreenClock = { now(): number; after(ms: number, run: () => void): () => void };

const realClock: ScreenClock = {
  now: () => Date.now(),
  after(ms, run) {
    const timer = setTimeout(run, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

/** How long a capture that failed waits before it is tried again: long enough not to spin, short enough to recover. */
export const CAPTURE_BACKOFF_MS = 3_000;

type Viewer = { listener: ScreenViewListener; closed: boolean };

export type ScreenManagerDeps = {
  /** Which backend this host has; a test answers its own. */
  detection?: () => BackendDetection;
  /** How a backend becomes a running child; a test answers a fake one so nothing is spawned. */
  start?: (source: CaptureSource) => CaptureHandle;
  clock?: ScreenClock;
};

export class ScreenManager {
  #detection: () => BackendDetection;
  #start: NonNullable<ScreenManagerDeps["start"]>;
  #clock: ScreenClock;
  #viewers = new Set<Viewer>();
  #capture: CaptureHandle | undefined;
  /** Bumped whenever a loop is ended, so a pump that is still unwinding cannot touch the next one. */
  #run = 0;
  #paused = false;
  #backoff: (() => void) | undefined;
  #reason: string | undefined;
  #display: ScreenDisplay | undefined;
  #seq = 0;
  #lastDigest: string | undefined;
  /** The frame the last send carried: a viewer that arrives on an unchanged screen is handed it rather than nothing. */
  #lastFrame: ScreenViewFrame | undefined;
  #lastSentAt = Number.NEGATIVE_INFINITY;
  #pending: { digest: string; bytes: Uint8Array; size: ScreenDisplay | undefined } | undefined;
  #flush: (() => void) | undefined;
  #changedQueued = false;

  constructor(deps: ScreenManagerDeps = {}) {
    this.#detection = deps.detection ?? (() => detectBackend());
    this.#start = deps.start ?? startCapture;
    this.#clock = deps.clock ?? realClock;
  }

  get viewers(): number {
    return this.#viewers.size;
  }

  get capturing(): boolean {
    return this.#capture !== undefined;
  }

  /** Whether this gateway can capture at all, and why not. Reading it starts nothing. */
  status(): ScreenStatus {
    const detection = this.#detection();
    const reason = this.#reason ?? (detection.available ? undefined : detection.reason);
    return {
      available: detection.available,
      ...(detection.available ? { backend: detection.source.backend } : {}),
      permission: detection.permission,
      ...(reason ? { reason } : {}),
      ...(this.#display ? { display: this.#display } : {}),
      maxWidth: MAX_WIDTH,
      intervalMs: FRAME_INTERVAL_MS,
    };
  }

  /** Start capturing if someone is watching; with no viewer this is a no-op, as the route promises. */
  start(): ScreenStatus {
    this.#paused = false;
    this.#ensureLoop();
    return this.status();
  }

  /** End the capture for every viewer, idempotently. The viewers stay connected and are told it stopped. */
  stop(): ScreenStatus {
    this.#paused = this.#viewers.size > 0;
    this.#stopLoop();
    return this.status();
  }

  /**
   * One viewer: the pane's socket, or an agent tool call that is its own viewer. The first state goes out before
   * `watch` returns, so a socket's first message is the state and never a frame.
   */
  watch(listener: ScreenViewListener): ScreenViewHandle {
    const viewer: Viewer = { listener, closed: false };
    this.#viewers.add(viewer);
    this.#paused = false;
    this.#emit(viewer, () => listener.state(this.#snapshot()));
    // No "except this viewer": the state sent above is the one before the loop started, and the coalesced update below
    // is the one that tells every viewer, this one included, that it is running. Skipping it would leave a fresh view
    // reading "Ready" beside frames it is already drawing.
    // A screen that is not changing still has a picture: a late viewer gets the newest one at once, then changes only.
    const last = this.#lastFrame;
    if (last) this.#emit(viewer, () => listener.frame(last));
    this.#changed();
    this.#ensureLoop();
    return { close: () => this.#close(viewer) };
  }

  /** Gateway shutdown: no child survives it, and the manager is usable again if the gateway restarts in place. */
  shutdown(): void {
    this.#stopLoop();
    this.#viewers.clear();
    this.#paused = false;
  }

  #close(viewer: Viewer): void {
    if (viewer.closed) return;
    viewer.closed = true;
    this.#viewers.delete(viewer);
    if (this.#viewers.size === 0) {
      this.#paused = false;
      this.#stopLoop();
      return;
    }
    this.#changed();
  }

  #snapshot(): ScreenViewSnapshot {
    const detection = this.#detection();
    const reason = this.#reason ?? (detection.available ? undefined : detection.reason);
    return {
      capturing: this.#capture !== undefined,
      ...(detection.available ? { backend: detection.source.backend } : {}),
      permission: detection.permission,
      ...(reason ? { reason } : {}),
      ...(this.#display ? { display: this.#display } : {}),
      maxWidth: MAX_WIDTH,
      intervalMs: FRAME_INTERVAL_MS,
      viewers: this.#viewers.size,
    };
  }

  /** Coalesces bursts of changes into one state per viewer. */
  #changed(): void {
    if (this.#changedQueued) return;
    this.#changedQueued = true;
    queueMicrotask(() => {
      this.#changedQueued = false;
      for (const viewer of [...this.#viewers]) this.#emit(viewer, () => viewer.listener.state(this.#snapshot()));
    });
  }

  #emit(viewer: Viewer, deliver: () => void): void {
    if (viewer.closed) return;
    try {
      deliver();
    } catch {
      // A broken viewer must not disturb the capture or another viewer.
    }
  }

  #ensureLoop(): void {
    if (this.#capture || this.#backoff || this.#paused || this.#viewers.size === 0) return;
    const detection = this.#detection();
    if (!detection.available) {
      this.#reason = detection.reason;
      this.#changed();
      return;
    }
    const run = ++this.#run;
    const handle = this.#start(detection.source);
    this.#capture = handle;
    this.#changed();
    void this.#pump(run, handle);
  }

  #pump(run: number, handle: CaptureHandle): void {
    void (async () => {
      let frames = 0;
      try {
        for await (const bytes of handle.frames) {
          if (run !== this.#run) return;
          frames += 1;
          this.#onFrame(bytes);
        }
        if (run !== this.#run) return;
        if (frames > 0) {
          // A backend that answers one frame per run (grim) is simply started again, paced like any other frame.
          this.#capture = undefined;
          this.#retry(FRAME_INTERVAL_MS);
          return;
        }
        this.#failed(handle, "The screen capture produced no frame.");
      } catch (error) {
        if (run !== this.#run) return;
        this.#failed(handle, error instanceof Error ? error.message : "The screen capture stopped.");
      }
    })();
  }

  #failed(handle: CaptureHandle, reason: string): void {
    handle.stop();
    this.#capture = undefined;
    this.#reason = reason;
    this.#changed();
    if (this.#viewers.size === 0 || this.#paused) return;
    this.#retry(CAPTURE_BACKOFF_MS);
  }

  /** One more attempt after a wait, so a backend that fails costs a few seconds instead of a spin. */
  #retry(ms: number): void {
    if (this.#backoff) return;
    this.#backoff = this.#clock.after(ms, () => {
      this.#backoff = undefined;
      this.#ensureLoop();
    });
  }

  #stopLoop(): void {
    this.#run += 1;
    this.#backoff?.();
    this.#backoff = undefined;
    this.#flush?.();
    this.#flush = undefined;
    this.#pending = undefined;
    const handle = this.#capture;
    this.#capture = undefined;
    handle?.stop();
    this.#changed();
  }

  #onFrame(bytes: Uint8Array): void {
    const size = jpegSize(bytes);
    if (size && (size.width !== this.#display?.width || size.height !== this.#display?.height)) {
      this.#display = size;
      this.#changed();
    }
    const digest = frameDigest(bytes);
    // The screen did not change: nothing to send, and nothing to remember twice.
    if (digest === this.#lastDigest) return;
    if (this.#reason) {
      this.#reason = undefined;
      this.#changed();
    }
    this.#pending = { digest, bytes: Buffer.from(bytes), size };
    this.#schedule();
  }

  /** The floor: at most one frame per interval, and a frame that arrives inside it waits rather than being dropped. */
  #schedule(): void {
    if (!this.#pending || this.#flush) return;
    const wait = this.#lastSentAt + FRAME_INTERVAL_MS - this.#clock.now();
    if (wait <= 0) {
      this.#send();
      return;
    }
    this.#flush = this.#clock.after(wait, () => {
      this.#flush = undefined;
      this.#send();
    });
  }

  #send(): void {
    const pending = this.#pending;
    this.#pending = undefined;
    if (!pending || pending.digest === this.#lastDigest) return;
    this.#lastDigest = pending.digest;
    this.#lastSentAt = this.#clock.now();
    this.#seq += 1;
    const frame: ScreenViewFrame = {
      width: pending.size?.width ?? MAX_WIDTH, height: pending.size?.height ?? 0, seq: this.#seq, image: pending.bytes,
    };
    this.#lastFrame = frame;
    for (const viewer of [...this.#viewers]) this.#emit(viewer, () => viewer.listener.frame(frame));
  }
}
