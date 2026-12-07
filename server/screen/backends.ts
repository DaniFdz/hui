/**
 * Which capture tool this host has, and the exact command it runs.
 *
 * Discovery is a `PATH` lookup for `ffmpeg` (X11 through `DISPLAY`, Windows through `gdigrab`) or `grim` (Wayland
 * through `WAYLAND_DISPLAY`), never a shell and never a new dependency. Nothing found is `available: false` with the
 * sentence the status route shows, so a headless gateway says so instead of failing per frame. Frames come from the
 * child's stdout — no file, no temporary directory — and every command is pinned here so a test can assert the argv
 * per platform without a display.
 *
 * macOS capture is deliberately absent: `screencapture` writes to a file, and a frame never touches the disk. It
 * arrives with the desktop-shell path in a later slice.
 */
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { statSync, constants, accessSync } from "node:fs";
import type { ScreenBackend, ScreenPermission } from "../api/screen.ts";

/** The width frames are scaled to, and the shortest gap between two of them: at most four a second. */
export const MAX_WIDTH = 1_280;
export const FRAME_INTERVAL_MS = 250;
/** A still may take this long before the call is refused rather than left hanging. */
export const STILL_TIMEOUT_MS = 20_000;
/** A still larger than this is refused: a JPEG at `MAX_WIDTH` is around 100 KiB. */
export const MAX_STILL_BYTES = 8 * 1024 * 1024;

/** ffmpeg's own scale expression, quoted for ffmpeg's filter parser: the comma in `min()` would otherwise split the
 * graph. It is one argv element, so no shell ever reads it. */
export const SCALE_FILTER = `scale='min(${MAX_WIDTH},iw)':-2`;

/** One way to capture this host, already resolved: `args` streams frames until the child is stopped, `stillArgs`
 * yields exactly one frame and exits so a still can be run under a deadline and a byte cap. */
export type CaptureSource = { backend: ScreenBackend; command: string; args: string[]; stillArgs: string[]; env: NodeJS.ProcessEnv };

export type BackendDetection =
  | { available: true; permission: ScreenPermission; source: CaptureSource }
  | { available: false; permission: ScreenPermission; reason: string };

export type DetectDeps = {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  /** Whether a `PATH` candidate is an executable file; tests replace it instead of touching the host. */
  isExecutable?: (path: string) => boolean;
};

/** What a capture child is: never a shell, never a window, with stdin closed so it cannot wait on the gateway. */
export const CAPTURE_SPAWN: SpawnOptions = { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, shell: false };

export function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The first `PATH` entry holding an executable of that name, as every shell would find it. The separator is the
 * asked platform's, so a Windows answer is asserted without running there. */
export function findExecutable(name: string, path: string | undefined, isExecutable: (path: string) => boolean = isExecutableFile, platform: NodeJS.Platform = process.platform): string | undefined {
  const extensions = platform === "win32" && !name.includes(".") ? [".exe", ".cmd", ""] : [""];
  const separator = platform === "win32" ? "\\" : "/";
  const entries = (path ?? "").split(platform === "win32" ? ";" : ":");
  for (const directory of entries) {
    if (!directory) continue;
    for (const extension of extensions) {
      const candidate = `${directory.replace(/[\\/]+$/u, "")}${separator}${name}${extension}`;
      if (isExecutable(candidate)) return candidate;
    }
  }
  return undefined;
}

/** The ffmpeg command line for one input: the same flags whatever the platform feeds it, so the scale, the codec and
 * the cap cannot drift between backends. */
export function ffmpegArgs(input: readonly string[], still: boolean): string[] {
  return [
    "-hide_banner", "-loglevel", "error", ...input,
    "-vf", SCALE_FILTER,
    "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "5",
    ...(still ? ["-frames:v", "1"] : []),
    "-",
  ];
}

/** `DISPLAY` with a screen number: x11grab needs `:0.0`, not `:0`. */
export function x11Screen(display: string): string {
  const colon = display.lastIndexOf(":");
  if (colon < 0) return `${display}.0`;
  const screen = display.slice(colon + 1);
  return screen.includes(".") ? display : `${display}.0`;
}

function candidate(backend: ScreenBackend, command: string, args: string[], stillArgs: string[], env: NodeJS.ProcessEnv): CaptureSource {
  return { backend, command, args, stillArgs, env };
}

/**
 * The one way this host can capture its screen, or the sentence that says why it cannot. A gateway with no display
 * variable says exactly that rather than blaming a missing tool.
 */
export function detectBackend(deps: DetectDeps = {}): BackendDetection {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const isExecutable = deps.isExecutable ?? isExecutableFile;
  const path = env["PATH"];
  const childEnv: NodeJS.ProcessEnv = { ...env };

  if (platform === "darwin") {
    return { available: false, permission: "unknown", reason: "Reading this Mac's screen is not supported yet." };
  }
  if (platform === "win32") {
    const command = findExecutable("ffmpeg", path, isExecutable, platform);
    if (!command) return { available: false, permission: "unknown", reason: "The gateway cannot capture its screen: ffmpeg was not found on PATH." };
    const input = ["-f", "gdigrab", "-framerate", String(Math.round(1_000 / FRAME_INTERVAL_MS)), "-i", "desktop"];
    return { available: true, permission: "unknown", source: candidate("gdigrab", command, ffmpegArgs(input, false), ffmpegArgs(input, true), childEnv) };
  }

  const wayland = env["WAYLAND_DISPLAY"];
  const x11 = env["DISPLAY"];
  // A Wayland session can also carry DISPLAY through XWayland, so both are tried and the native one first.
  const tried: Array<{ backend: ScreenBackend; name: string }> = [];
  if (wayland) {
    const command = findExecutable("grim", path, isExecutable, platform);
    if (command) return { available: true, permission: "unknown", source: candidate("grim", command, ["-t", "jpeg", "-"], ["-t", "jpeg", "-"], childEnv) };
    tried.push({ backend: "grim", name: "grim" });
  }
  if (x11) {
    const command = findExecutable("ffmpeg", path, isExecutable, platform);
    if (command) {
      const input = ["-f", "x11grab", "-framerate", String(Math.round(1_000 / FRAME_INTERVAL_MS)), "-i", x11Screen(x11)];
      return { available: true, permission: "unknown", source: candidate("x11grab", command, ffmpegArgs(input, false), ffmpegArgs(input, true), childEnv) };
    }
    tried.push({ backend: "x11grab", name: "ffmpeg" });
  }
  if (tried.length === 0) return { available: false, permission: "unknown", reason: "This gateway has no display to capture." };
  const missing = tried.map((entry) => entry.name).join(" or ");
  return { available: false, permission: "unknown", reason: `The gateway cannot capture its screen: ${missing} was not found on PATH.` };
}

/** A capture still leaves nothing behind: anything it wrote to stderr is read into the answer, never to a file. */
export type StillRun = { timeoutMs?: number; maxBytes?: number };

/** Why a capture produced nothing the caller could use, with the status a route should answer. */
export class ScreenCaptureError extends Error {
  readonly status: number;
  constructor(message: string, status = 500) {
    super(message);
    this.name = "ScreenCaptureError";
    this.status = status;
  }
}

/**
 * One still: the source's `stillArgs` child, its stdout collected under a byte cap and a deadline. The child is
 * killed on either, so a wedged capture costs one deadline and never a leaked process. A still never waits for the
 * stream to end on its own.
 */
export function runStill(source: CaptureSource, run: StillRun = {}): Promise<Buffer> {
  const timeoutMs = run.timeoutMs ?? STILL_TIMEOUT_MS;
  const maxBytes = run.maxBytes ?? MAX_STILL_BYTES;
  return new Promise<Buffer>((resolve, reject) => {
    const child: ChildProcess = spawn(source.command, source.stillArgs, { ...CAPTURE_SPAWN, env: source.env });
    const stdout = child.stdout!;
    const stderrStream = child.stderr!;
    const chunks: Buffer[] = [];
    let size = 0;
    let stderr = "";
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      stdout.removeAllListeners();
      stderrStream.removeAllListeners();
      child.removeAllListeners();
      if (error) reject(error);
      else resolve(Buffer.concat(chunks));
    };
    const reason = () => stderr.trim().split("\n")[0] ?? "";
    timer = setTimeout(() => settle(new ScreenCaptureError(`The screen capture did not answer within ${Math.round(timeoutMs / 1_000)} seconds.`, 504)), timeoutMs);
    timer.unref();
    stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        settle(new ScreenCaptureError("The screen capture answered more than a still can hold.", 502));
        return;
      }
      chunks.push(chunk);
    });
    stderrStream.on("data", (chunk: Buffer) => {
      if (stderr.length < 300) stderr += chunk.toString("utf8").slice(0, 300 - stderr.length);
    });
    child.once("error", (error: Error) => settle(new ScreenCaptureError(`The screen capture could not start: ${error.message}`, 502)));
    child.once("close", (code) => {
      if (size > 0) settle();
      else settle(new ScreenCaptureError(reason() || `The screen capture produced no image (exit ${code ?? "signal"}).`, 502));
    });
  });
}

