/** Remote worker layout. Everything HUI writes on a remote lives under one per-user data directory; the remote user's
 * own files are never touched. A POSIX remote keeps that directory under its XDG data home and reaches the host
 * through a socket file in it; a Windows remote keeps it under `%LOCALAPPDATA%` and reaches the host through a named
 * pipe, whose name is derived from the data directory so two data directories never share one. Everything below the
 * data directory — `state`, `mirror`, `attachments`, `releases`, `node` — keeps the same layout on both. */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { resolvePiAgentDir } from "../pi/paths.ts";

export type WorkerPaths = {
  home: string;
  dataDir: string;
  stateDir: string;
  socket: string;
  /** The endpoint is a Windows named pipe, not a socket file: it has no directory of its own to make private, nothing
   * to `chmod`, and nothing to unlink before a start or after a stop. */
  socketIsPipe: boolean;
  /** Mirror of the gateway user's PI resources: `agent/` is its PI agent directory, `home/` and `root/` hold other files by local path. */
  mirrorDir: string;
  agentDir: string;
  providersDir: string;
  attachmentsDir: string;
  /** The remote user's own PI login, used when no gateway is connected. */
  fallbackAgentDir: string;
};

/** The gateway's `~/.agents/skills` where the sync keeps it (`sync.ts` mirrors it under `home/`), once it is there.
 * PI finds a user-agents skills dir under the home it runs with, and on this host that is the host user's own home.
 * Nothing until that directory exists is load-bearing: the absence is part of Durable's loader cache key (`loader` in
 * `durable-prompt.ts`), so the sync that first brings it builds a fresh loader rather than a stale one. */
export function mirroredUserSkillPaths(paths: Pick<WorkerPaths, "mirrorDir">): string[] {
  const dir = join(paths.mirrorDir, "home", ".agents", "skills");
  return existsSync(dir) ? [dir] : [];
}

/** The endpoint's file, when the endpoint is one: a named pipe is not a file, so a start has no stale endpoint to
 * remove and a stop has nothing to leave behind. */
export function endpointFile(paths: Pick<WorkerPaths, "socket" | "socketIsPipe">): string | undefined {
  return paths.socketIsPipe ? undefined : paths.socket;
}

export function workerPaths(env: NodeJS.ProcessEnv = process.env, home?: string, platform: NodeJS.Platform = process.platform): WorkerPaths {
  if (platform === "win32") return windowsPaths(env, home);
  const userHome = home ?? (env["HOME"] || homedir());
  const dataDir = posix.join(env["XDG_DATA_HOME"] || posix.join(userHome, ".local", "share"), "hui-worker");
  const stateDir = posix.join(dataDir, "state");
  const mirrorDir = posix.join(dataDir, "mirror");
  // Unix socket paths are limited to about 104 bytes; a deep data directory
  // gets a short, per-directory one instead (created 0700 by the host).
  const preferred = posix.join(stateDir, "host.sock");
  const socket = Buffer.byteLength(preferred) <= 100 ? preferred
    : posix.join("/tmp", `hui-worker-${createHash("sha256").update(stateDir).digest("hex").slice(0, 16)}`, "host.sock");
  return {
    home: userHome,
    dataDir,
    stateDir,
    socket,
    socketIsPipe: false,
    mirrorDir,
    agentDir: posix.join(mirrorDir, "agent"),
    providersDir: posix.join(mirrorDir, "hui", "providers"),
    attachmentsDir: posix.join(dataDir, "attachments"),
    fallbackAgentDir: resolvePiAgentDir(env, userHome),
  };
}

/** A Windows remote: `%LOCALAPPDATA%\hui-worker`, its user's profile as the fallback, and `XDG_DATA_HOME` ignored (it
 * means nothing there). Named pipes have no path length to stay under, so the endpoint is always a pipe, never a file. */
function windowsPaths(env: NodeJS.ProcessEnv, home?: string): WorkerPaths {
  const userHome = home ?? (env["USERPROFILE"] || env["HOME"] || homedir());
  const dataDir = win32.join(env["LOCALAPPDATA"] || win32.join(userHome, "AppData", "Local"), "hui-worker");
  const stateDir = win32.join(dataDir, "state");
  const mirrorDir = win32.join(dataDir, "mirror");
  return {
    home: userHome,
    dataDir,
    stateDir,
    socket: `\\\\.\\pipe\\hui-worker-${createHash("sha256").update(dataDir).digest("hex").slice(0, 16)}`,
    socketIsPipe: true,
    mirrorDir,
    agentDir: win32.join(mirrorDir, "agent"),
    providersDir: win32.join(mirrorDir, "hui", "providers"),
    attachmentsDir: win32.join(dataDir, "attachments"),
    fallbackAgentDir: resolvePiAgentDir(env, userHome),
  };
}
