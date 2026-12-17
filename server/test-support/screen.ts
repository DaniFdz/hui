/**
 * Screen-view test support: a JPEG fixture a backend would have written, a capture handle a test drives frame by
 * frame, a clock that advances on command, and the pid check a shutdown test needs.
 *
 * Test support only: tsconfig.server.json keeps this directory out of the build.
 */
import { Buffer } from "node:buffer";
import type { CaptureSource } from "../screen/backends.ts";
import type { CaptureHandle } from "../screen/capture.ts";
import type { ScreenClock } from "../screen/manager.ts";

/** A JPEG as a capture backend writes one: a start-of-frame segment the size reader can trust, then filler. */
export function fixtureJpeg(width: number, height: number, filler = 0x20): Buffer {
  const frame = Buffer.alloc(2 + 17 + 8 + 2);
  frame.set([0xff, 0xd8], 0);
  // SOF0: marker, length (17), precision, height, width, then three components of three bytes.
  frame.set([0xff, 0xc0, 0x00, 0x11, 0x08], 2);
  frame.writeUInt16BE(height, 7);
  frame.writeUInt16BE(width, 9);
  frame.set([0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01], 11);
  frame.fill(filler, 23, frame.length - 2);
  frame.set([0xff, 0xd9], frame.length - 2);
  return frame;
}

/** A source running this Node as an arbitrary tiny program: a real child, without needing a capture tool. */
export function nodeSource(script: string, still = script): CaptureSource {
  return { backend: "x11grab", command: process.execPath, args: ["-e", script], stillArgs: ["-e", still], env: process.env };
}

/** A capture a test drives: frames as it emits them, an end it chooses, and the number of stops it was given. */
export class FakeCapture {
  readonly frames: AsyncIterable<Uint8Array>;
  readonly pid: number | undefined;
  stops = 0;
  #queue: Uint8Array[] = [];
  #ended = false;
  #error: unknown;
  #wake: (() => void) | undefined;

  constructor(options: { pid?: number } = {}) {
    this.pid = options.pid;
    this.frames = this.#iterate();
  }

  emit(bytes: Uint8Array): void {
    this.#queue.push(bytes);
    this.#wake?.();
  }

  fail(message: string): void {
    this.#error = new Error(message);
    this.#end();
  }

  end(): void {
    this.#end();
  }

  stop(): void {
    this.stops += 1;
    this.#end();
  }

  /** The handle the manager holds; the test keeps the driving side. */
  get handle(): CaptureHandle {
    return this;
  }

  #end(): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#wake?.();
  }

  async *#iterate(): AsyncGenerator<Uint8Array> {
    for (;;) {
      const frame = this.#queue.shift();
      if (frame) {
        yield frame;
        continue;
      }
      if (this.#ended) {
        if (this.#error) throw this.#error;
        return;
      }
      await new Promise<void>((resolve) => { this.#wake = resolve; });
      this.#wake = undefined;
    }
  }
}

/** A clock the test advances: the frame floor and the failure backoff are timing rules, not waits. */
export function testClock(start = 1_000) {
  let now = start;
  let next = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  const clock: ScreenClock = {
    now: () => now,
    after(ms, run) {
      const id = next += 1;
      timers.set(id, { at: now + ms, run });
      return () => { timers.delete(id); };
    },
  };
  return {
    clock,
    now: () => now,
    /** Moves time, then runs every timer that came due (and any it scheduled along the way). */
    advance(ms: number) {
      now += ms;
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= now).sort(([, a], [, b]) => a.at - b.at)[0];
        if (!due) return;
        timers.delete(due[0]);
        due[1].run();
      }
    },
    pending: () => timers.size,
  };
}

/** Whether a process still exists: how a shutdown test proves no capture child survived. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
