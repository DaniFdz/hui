/**
 * Dictation through a local program the operator names in `Settings.dictation.command` (whisper.cpp's `whisper-cli`, or
 * a script wrapping one). The command is split into an argv by a small quote-aware splitter and run directly — never
 * through a shell, never from a request — with the recording on its stdin and the transcript read from its stdout. The
 * gateway converts nothing: the program must read the recording's container itself and is told its type in
 * `HUI_AUDIO_MIME`. The run is asynchronous, so the event loop keeps serving while it works, and bounded: stdout is cut
 * and the child killed past a cap, stderr is drained and never reported, and a timeout or the request's abort kills it.
 * `whisperCppStatus` only looks at the file system. No audio, argument or stderr reaches an error or a log.
 */
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { basename, delimiter, isAbsolute, join } from "node:path";
import type { TranscriptionResult } from "../api/transcriptions.ts";

/** The program ran or could not run, or answered in a way that is no transcript: the route states it with 502. */
export class TranscriptionLocalError extends Error {
  override name = "TranscriptionLocalError";
}

export const UNSET_COMMAND = "Set the whisper.cpp command in Settings → Tools → Dictation.";
/** The most of the program's stdout that is read; past it the child is killed. */
export const MAX_STDOUT_BYTES = 256 * 1024;
/** The most of its stderr that is kept; the rest is drained and dropped. Nothing of it is ever reported. */
export const MAX_STDERR_BYTES = 8 * 1024;
/** A program that has not answered in a minute will not. */
export const LOCAL_TIMEOUT_MS = 60_000;

/** A command line as an argv: whitespace separates, single and double quotes group, a backslash escapes the next
 * character (outside single quotes). No expansion of any kind happens. A quote left open is an error. */
export function parseCommand(command: string): string[] | { error: string } {
  const argv: string[] = [];
  let current = "";
  let started = false;
  let quote: "'" | '"' | undefined;
  for (let index = 0; index < command.length; index++) {
    const char = command[index] as string;
    if (quote === "'") {
      if (char === "'") quote = undefined; else current += char;
    } else if (char === "\\" && index + 1 < command.length) {
      current += command[++index] as string;
      started = true;
    } else if (quote === '"') {
      if (char === '"') quote = undefined; else current += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (/\s/u.test(char)) {
      if (started) argv.push(current);
      current = "";
      started = false;
    } else {
      current += char;
      started = true;
    }
  }
  if (quote) return { error: "The whisper.cpp command has a quote that is never closed." };
  if (started) argv.push(current);
  return argv;
}

async function isRunnable(path: string): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The program's file: a path as given, or a bare name found by looking through `PATH` — by `stat`, never by running it. */
export async function resolveProgram(program: string, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  if (isAbsolute(program) || program.includes("/") || program.includes("\\")) return (await isRunnable(program)) ? program : undefined;
  const extensions = process.platform === "win32" ? ["", ...(env["PATHEXT"] ?? ".EXE;.CMD;.BAT").split(";")] : [""];
  for (const dir of (env["PATH"] ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const extension of extensions) {
      const candidate = join(dir, program + extension);
      if (await isRunnable(candidate)) return candidate;
    }
  }
  return undefined;
}

export type WhisperCppCommand = { argv: string[]; program: string };

/** The command ready to run, or the sentence saying why it cannot. Starts nothing. */
export async function checkWhisperCppCommand(command: string, env: NodeJS.ProcessEnv = process.env): Promise<{ command: WhisperCppCommand } | { reason: string }> {
  if (!command.trim()) return { reason: UNSET_COMMAND };
  const argv = parseCommand(command);
  if ("error" in argv) return { reason: argv.error };
  const [name] = argv;
  if (name === undefined) return { reason: UNSET_COMMAND };
  const program = await resolveProgram(name, env);
  if (!program) return { reason: `The whisper.cpp command could not be started: ${basename(name)} was not found or is not executable on the gateway machine.` };
  return { command: { argv, program } };
}

export type LocalTranscription = {
  command: WhisperCppCommand;
  audio: { mimeType: string; data: Buffer };
  signal: AbortSignal;
  /** Replaced by tests only. */
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
};

/** One run: the recording on stdin, the transcript from stdout. One attempt, no retry. */
export async function runWhisperCpp(request: LocalTranscription): Promise<TranscriptionResult> {
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(request.timeoutMs ?? LOCAL_TIMEOUT_MS)]);
  return new Promise<TranscriptionResult>((resolve, reject) => {
    const name = basename(request.command.argv[0] ?? request.command.program);
    let settled = false;
    const child = spawn(request.command.program, request.command.argv.slice(1), {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...(request.env ?? process.env), HUI_AUDIO_MIME: request.audio.mimeType },
      windowsHide: true,
    });
    const finish = (settle: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      settle();
    };
    const fail = (message: string): void => finish(() => reject(new TranscriptionLocalError(message)));
    const onAbort = (): void => {
      const timedOut = !request.signal.aborted;
      fail(timedOut ? `The whisper.cpp command ${name} did not answer in time.` : `The whisper.cpp command ${name} was cancelled.`);
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });

    const out: Buffer[] = [];
    let outSize = 0;
    let errSize = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      outSize += chunk.byteLength;
      if (outSize > MAX_STDOUT_BYTES) {
        fail(`The whisper.cpp command ${name} answered with more than ${MAX_STDOUT_BYTES / 1024} KB.`);
        return;
      }
      out.push(chunk);
    });
    // stderr is drained so the child never blocks on a full pipe, and only its size is kept.
    child.stderr.on("data", (chunk: Buffer) => { errSize = Math.min(MAX_STDERR_BYTES, errSize + chunk.byteLength); });
    child.stdin.on("error", () => undefined);
    child.on("error", () => fail(`The whisper.cpp command could not be started: ${name}.`));
    child.on("close", (code, killedBy) => {
      if (code !== 0) {
        fail(code === null ? `The whisper.cpp command ${name} was stopped (${killedBy ?? "signal"}).` : `The whisper.cpp command ${name} failed with exit code ${code}.`);
        return;
      }
      finish(() => resolve({ text: Buffer.concat(out).toString("utf8").trim() }));
    });
    child.stdin.end(request.audio.data);
  });
}
