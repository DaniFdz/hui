/**
 * The environment a worker host hands to everything it starts: the login shell's on POSIX, the connect command's own
 * on Windows, with HUI's Node in front of the `PATH` on both.
 *
 * Windows spells that variable `Path`, and `process.env` keeps the spelling it was given; a second, differently-cased
 * entry would be the one the OS reads, so the Node directory is added to the entry that is already there instead of
 * shadowing it. Nothing here spawns or reads the filesystem: the caller owns the POSIX login shell, and this stays a
 * pure edit of an environment object.
 */
import { posix, win32 } from "node:path";

/** The `PATH` entry's name in `env`, in whatever case this platform spells it (`Path` on Windows), or undefined when
 * there is none. */
export function pathEntry(env: NodeJS.ProcessEnv): string | undefined {
  return Object.keys(env).find((name) => name.toUpperCase() === "PATH");
}

/** The same environment with `bin` first on its `PATH`, so the Node HUI runs on (possibly the one it installed) is the
 * one PI's `npm` runs use. POSIX keeps the `/usr/bin:/bin` fallback for an environment with no `PATH` at all; Windows
 * has no such default, and adds nothing when `bin` is already there. Neither platform ever gets an empty entry, which
 * both read as the current directory. */
export function nodeFirst(env: NodeJS.ProcessEnv, bin: string, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const windows = platform === "win32";
  const name = pathEntry(env) ?? "PATH";
  // `||`, not `??`: an empty `PATH` is no `PATH`, and writing `bin` in front of it would leave the empty entry behind.
  const current = env[name] || (windows ? "" : "/usr/bin:/bin");
  const separator = (windows ? win32 : posix).delimiter;
  if (!current.split(separator).includes(bin)) env[name] = current ? `${bin}${separator}${current}` : bin;
  return env;
}
