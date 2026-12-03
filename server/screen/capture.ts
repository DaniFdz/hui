/**
 * One frame at a time from a capture child's stdout: the JPEG splitter, the size a frame really is, the long-lived
 * child a capture loop holds, and the still a tool asks for.
 *
 * A capture backend writes a continuous JPEG stream, so frames are found by scanning for the `SOI`/`EOI` markers
 * instead of trusting chunk boundaries: a header split across two reads is ordinary, and a frame is only handed on
 * once its end marker arrived. Everything is in memory — no file, no temporary directory, nothing kept after a frame
 * is replaced — and a stream that grows past `MAX_FRAME_BYTES` is dropped rather than held.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import type { ScreenDisplay } from "../api/screen.ts";
import { CAPTURE_SPAWN, detectBackend, runStill, ScreenCaptureError, STILL_TIMEOUT_MS, type BackendDetection, type CaptureSource } from "./backends.ts";

/** The most one frame may hold before the splitter drops the stream it is reading. */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;
/** How long a stopping child has after `SIGTERM` before it is killed. */
const KILL_GRACE_MS = 1_500;
/** The markers as two-byte needles: `Buffer.indexOf` takes a number as one byte, which would drop the `0xff` of `SOI`
 * and hand on frames that are not JPEGs at all. */
const SOI = Buffer.from([0xff, 0xd8]);
const EOI = Buffer.from([0xff, 0xd9]);

/**
 * Complete JPEG frames out of a byte stream read in arbitrary chunks.
 *
 * Bytes before a start marker are dropped (a child that greets with a warning on stdout costs nothing), and the
 * buffer keeps only what may yet become a frame, so a frame split mid-header waits for its rest instead of being
 * decoded short.
 */
export class JpegSplitter {
  #buffer: Buffer = Buffer.alloc(0);

  push(chunk: Uint8Array): Uint8Array[] {
    this.#buffer = this.#buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.#buffer, chunk]);
    const frames: Uint8Array[] = [];
    for (;;) {
      const start = this.#buffer.indexOf(SOI);
      if (start < 0) {
        // Nothing here can start a frame; one trailing byte could still be half of a start marker.
        this.#buffer = this.#buffer.at(-1) === 0xff ? this.#buffer.subarray(-1) : Buffer.alloc(0);
        return frames;
      }
      if (start > 0) this.#buffer = this.#buffer.subarray(start);
      const end = this.#buffer.indexOf(EOI, 2);
      if (end < 0) {
        if (this.#buffer.length > MAX_FRAME_BYTES) this.#buffer = Buffer.alloc(0);
        return frames;
      }
      frames.push(this.#buffer.subarray(0, end + 2));
      this.#buffer = this.#buffer.subarray(end + 2);
    }
  }
}

/** A JPEG's real size, read from its start-of-frame segment: what the child produced, not what was asked for. */
export function jpegSize(bytes: Uint8Array): ScreenDisplay | undefined {
  let index = 2;
  while (index < bytes.length - 1) {
    if (bytes[index] !== 0xff) return undefined;
    const marker = bytes[index + 1]!;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      index += 2;
      continue;
    }
    const length = ((bytes[index + 2] ?? 0) << 8) | (bytes[index + 3] ?? 0);
    if (length < 2) return undefined;
    const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (frame) {
      const height = ((bytes[index + 5] ?? 0) << 8) | (bytes[index + 6] ?? 0);
      const width = ((bytes[index + 7] ?? 0) << 8) | (bytes[index + 8] ?? 0);
      return width > 0 && height > 0 ? { width, height } : undefined;
    }
    index += 2 + length;
  }
  return undefined;
}

/** Whether two frames are the same picture: a screen that is not changing must cost nothing. */
export function frameDigest(bytes: Uint8Array): string {
  return createHash("sha1").update(bytes).digest("base64url");
}

/** A running capture: complete frames until it ends, and the one way to end it. `frames` throws the reason a capture
 * ended badly, which is the sentence a view shows. */
export type CaptureHandle = {
  pid?: number;
  frames: AsyncIterable<Uint8Array>;
  stop(): void;
};

/** Frames waiting to be read, woken by the writer: one consumer, and an end that may carry its reason. */
class FrameQueue {
  #frames: Uint8Array[] = [];
  #ended = false;
  #error: unknown;
  #wake: (() => void) | undefined;

  push(frame: Uint8Array): void {
    if (this.#ended) return;
    this.#frames.push(frame);
    this.#wake?.();
  }

  end(error?: unknown): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#error = error;
    this.#wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array> {
    for (;;) {
      const frame = this.#frames.shift();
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

/**
 * Start one capture child and hand back its frames. Exactly one child per call, stdin closed, stdout split into
 * JPEGs; `stop()` ends it (and kills it if it will not go), so a closed viewer never leaves a capture running.
 */
export function startCapture(source: CaptureSource): CaptureHandle {
  const child: ChildProcess = spawn(source.command, source.args, { ...CAPTURE_SPAWN, env: source.env });
  const splitter = new JpegSplitter();
  const queue = new FrameQueue();
  let stderr = "";
  let stopped = false;
  let grace: ReturnType<typeof setTimeout> | undefined;

  child.stdout?.on("data", (chunk: Buffer) => { for (const frame of splitter.push(chunk)) queue.push(frame); });
  child.stderr?.on("data", (chunk: Buffer) => { if (stderr.length < 300) stderr += chunk.toString("utf8").slice(0, 300 - stderr.length); });
  const reason = (suffix: string) => stderr.trim().split("\n")[0] || `The screen capture stopped ${suffix}.`;
  child.once("error", (error: Error) => queue.end(new ScreenCaptureError(`The screen capture could not start: ${error.message}`, 502)));
  child.once("close", (code) => {
    if (grace) { clearTimeout(grace); grace = undefined; }
    if (stopped) { queue.end(); return; }
    queue.end(new ScreenCaptureError(reason(`(exit ${code ?? "signal"})`), 502));
  });

  return {
    ...(child.pid === undefined ? {} : { pid: child.pid }),
    frames: queue,
    stop() {
      if (stopped) return;
      stopped = true;
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        grace = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); }, KILL_GRACE_MS);
        grace.unref();
      }
      queue.end();
    },
  };
}

/** A still as a tool call receives it: the picture, what size it is, and when it was taken. */
export type ScreenStill = { bytes: Uint8Array; width: number; height: number; at: string };

/**
 * One frame from this gateway's screen, without a viewer and without a loop. The caller owns the picture; nothing is
 * kept, so two stills cost two captures. An unavailable backend refuses with the status route's own sentence.
 */
export async function captureStill(options: { detection?: BackendDetection; timeoutMs?: number } = {}): Promise<ScreenStill> {
  const detection = options.detection ?? detectBackend();
  if (!detection.available) throw new ScreenCaptureError(detection.reason, 409);
  const bytes = await runStill(detection.source, { timeoutMs: options.timeoutMs ?? STILL_TIMEOUT_MS });
  const size = jpegSize(bytes);
  if (!size) throw new ScreenCaptureError("The screen capture did not answer a picture.", 502);
  return { bytes, width: size.width, height: size.height, at: new Date().toISOString() };
}
