/**
 * The agent's `screen` tool: one picture of the gateway host's own display, read-only.
 *
 * A call is a viewer like any other: it joins the device-wide capture, takes the newest frame, and leaves in a `finally`
 * so a failed call cannot leave the capture running. A still returns at once; `waitMs` holds until the screen changes,
 * or answers with the newest frame and says so when it did not. Nothing is written anywhere: the picture is one JPEG in
 * the tool's own result, which is the one place a frame may end up, with the Settings copy saying so.
 */
import { Buffer } from "node:buffer";
import { frameDigest } from "../screen/capture.ts";
import type { ScreenManager, ScreenViewFrame } from "../screen/manager.ts";

/** The longest a call may wait for a change; a model that asks for more is refused rather than held. */
export const SCREEN_WAIT_MAX_MS = 30_000;
/** The shortest meaningful wait: under the frame floor, a wait could not see a change. */
export const SCREEN_WAIT_MIN_MS = 100;
/** How long a still waits for the first frame before it says the display answered nothing. */
export const SCREEN_FIRST_FRAME_MS = 10_000;

export class ScreenToolError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "ScreenToolError";
    this.status = status;
  }
}

export type ScreenToolResult = {
  text: string;
  details: Record<string, unknown>;
  image?: { data: string; mimeType: string };
};

export type ScreenToolDeps = {
  manager: ScreenManager;
  /** How long a still waits for its first frame; a test shortens it. */
  firstFrameMs?: number;
};

/** `waitMs` as asked for: absent for a still, a bounded wait for a change, or a refusal that names the bound. */
export function parseScreenWait(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new ScreenToolError("waitMs must be a number of milliseconds.");
  if (value < SCREEN_WAIT_MIN_MS || value > SCREEN_WAIT_MAX_MS) {
    throw new ScreenToolError(`waitMs must be between ${SCREEN_WAIT_MIN_MS} and ${SCREEN_WAIT_MAX_MS} milliseconds.`);
  }
  return Math.round(value);
}

function deadline<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ScreenToolError(message, 504)), ms);
    timer.unref();
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error: unknown) => { clearTimeout(timer); reject(error); });
  });
}

function result(frame: ScreenViewFrame, backend: string | undefined, sentence: string): ScreenToolResult {
  return {
    text: `${sentence} ${frame.width}×${frame.height}, read-only; nothing was stored.`,
    details: {
      width: frame.width, height: frame.height, seq: frame.seq, capturedAt: new Date().toISOString(),
      ...(backend ? { backend } : {}),
    },
    image: { data: Buffer.from(frame.image).toString("base64"), mimeType: "image/jpeg" },
  };
}

/**
 * One still, or one change. The viewer leaves in `finally`; when it was the only one, that stops the capture with it.
 */
export async function screenTool(deps: ScreenToolDeps, params: Record<string, unknown>, options: { enabled: boolean }): Promise<ScreenToolResult> {
  if (!options.enabled) throw new ScreenToolError("The screen tool is off. The operator can turn it on in Settings → Tools → Screen.", 409);
  const wait = parseScreenWait(params["waitMs"]);
  const status = deps.manager.status();
  if (!status.available) throw new ScreenToolError(status.reason ?? "This gateway cannot capture its screen.", 409);

  const frames: ScreenViewFrame[] = [];
  let wake: (() => void) | undefined;
  /** The manager's own sentence when the capture stops: a failed backend says why, not that a wait expired. */
  let failure: ScreenToolError | undefined;
  /** The next frame, or the capture's own failure the moment it is reported, without waiting out a deadline. */
  const next = async (ms: number, message: string): Promise<ScreenViewFrame> => {
    const arrived = (async () => {
      for (;;) {
        const frame = frames.shift();
        if (frame) return frame;
        if (failure) throw failure;
        await new Promise<void>((resolve) => { wake = resolve; });
        wake = undefined;
      }
    })();
    return deadline(arrived, ms, message);
  };

  const viewer = deps.manager.watch({
    state: (state) => {
      failure = state.capturing || !state.reason ? undefined : new ScreenToolError(state.reason, 502);
      if (failure) wake?.();
    },
    frame: (frame) => { frames.push(frame); wake?.(); },
  });
  try {
    const first = await next(deps.firstFrameMs ?? SCREEN_FIRST_FRAME_MS, "The gateway's display answered no frame in time.");
    if (wait === undefined) return result(first, status.backend, "Captured this gateway's screen.");

    const firstDigest = frameDigest(first.image);
    const started = Date.now();
    const changed = (async () => {
      for (;;) {
        const frame = frames.shift();
        if (frame) {
          if (frameDigest(frame.image) !== firstDigest) return frame;
          continue;
        }
        if (failure) throw failure;
        await new Promise<void>((resolve) => { wake = resolve; });
        wake = undefined;
      }
    })();
    const frame = await Promise.race([
      changed,
      new Promise<undefined>((resolve) => {
        const timer = setTimeout(() => resolve(undefined), wait);
        timer.unref();
      }),
    ]);
    if (!frame) {
      return result(frames.at(-1) ?? first, status.backend, `The screen did not change in ${wait} ms; this is the newest frame.`);
    }
    return result(frame, status.backend, `The screen changed after ${Date.now() - started} ms; this is the new frame.`);
  } finally {
    viewer.close();
  }
}
