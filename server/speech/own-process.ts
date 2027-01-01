/**
 * Voice mode's speech server process (`pi-speech`, from badlogic/pi-roam-voice's `speech/`, MIT): the executable for
 * this system fetched from the pinned release commit and checked against its size and SHA-256, run as a child of the
 * gateway on 127.0.0.1 with a token made for each start, its models downloaded through its own API into HUI's cache
 * folder, and started again when it dies. It ends with the gateway (its standard input closes). Adapted from
 * pi-roam-voice's `own-process.ts` (MIT, see THIRD_PARTY_NOTICES.md).
 */
import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { access, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";

/** How long the server may take to listen, and to answer or end when asked. */
const START_MS = 30_000;
const ANSWER_MS = 10_000;
const STOP_MS = 3_000;
/** How long its file may take to arrive (6 MB). */
const FETCH_MS = 10 * 60_000;
/** How often its download progress is told. */
const POLL_MS = 1_000;
/** The wait before a dead server is started again: doubled each time, from the first again once one ran a minute. */
const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 60_000;
const STEADY_MS = 60_000;
/** What of the gateway's environment the server gets: what a system or a network needs, never HUI's own secrets. */
const PASSED = /^(SystemRoot|windir|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LOCALAPPDATA|https?_proxy|no_proxy|all_proxy|SSL_CERT_FILE|SSL_CERT_DIR)$/i;
/** What the whole download is about, the server's file being a fraction of its models: it shows as 0 % of this. */
const ALL_BYTES = 1.13e9;

/** Where the server is and what it is doing: `total` and `done` in bytes while it downloads. */
export type OwnProgress = {
  readonly phase: "off" | "starting" | "downloading" | "ready" | "failed";
  readonly done: number;
  readonly total: number;
  readonly problem: string | null;
};
export const OFF: OwnProgress = { phase: "off", done: 0, total: 0, problem: null };

/** A running server's address on this machine and its token. */
export type OwnAddress = { readonly url: string; readonly token: string };

/** A server's file to fetch: where from, how long it is and its content's sha256. */
export type Download = { readonly url: string; readonly size: number; readonly sha256: string };

/** The `release` branch commit the pinned files are in (v0.2.0, from 73ac44f1bdf9a855eb6e578b295ac4129e87b6ff). */
const COMMIT = "528bc0edfc2f59181224c3976e2149689a624104";

/** Their length and sha256, by their name (`executableName`). */
const FILES: Readonly<Record<string, Omit<Download, "url">>> = {
  "pi-speech-darwin-arm64": { size: 5_247_520, sha256: "74b76deab37b8144e058fdeac2f3c0d4088d5a81a1b843e7ee05f8658fcbeaf3" },
  "pi-speech-darwin-x64": { size: 5_649_344, sha256: "42b932b269301e540fd4b324c54265a5ee6c5a632e4d939b41e26fc0f0647480" },
  "pi-speech-linux-arm64": { size: 5_379_536, sha256: "6c3f47b2f9faaf23b97d2e3728584dd264298d4d5747456c1c23720108fc9f30" },
  "pi-speech-linux-x64": { size: 6_113_256, sha256: "8f564fcf2f401bce6719d6d41fbcc6d463c518d79bfba6803264ad5d2e57cbfd" },
  "pi-speech-windows-arm64.exe": { size: 5_718_528, sha256: "5b9f9a9c8c0506c61b5864a38eccfb22b2c2d464c8e1b1bfa904d239d936177e" },
  "pi-speech-windows-x64.exe": { size: 6_457_856, sha256: "1c7adb445f56168467bfe8304900a56eacf7942e08e79b4cf06f583fa91537ef" },
};

/** The server's file name for a system, `undefined` where none is built. Linux's needs no libc: musl has it too. */
export function executableName(platform: string = process.platform, arch: string = process.arch): string | undefined {
  const system = { linux: "linux", android: "android", darwin: "darwin", win32: "windows" }[platform];
  if (system === undefined || (arch !== "x64" && arch !== "arm64")) return undefined;
  return `pi-speech-${system}-${arch}${platform === "win32" ? ".exe" : ""}`;
}

/** Where file `name` is fetched from and what it must be; none for a system there is no file for. */
export function downloadOf(name: string): Download | undefined {
  const file = Object.hasOwn(FILES, name) ? FILES[name] : undefined;
  return file && { url: `https://raw.githubusercontent.com/badlogic/pi-roam-voice/${COMMIT}/bin/${name}`, ...file };
}

const sumOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A file's name in `folder` by its content (`sha256`, in hex). */
const nameOf = (sha256: string, exe: boolean) => `pi-speech-${sha256.slice(0, 16)}${exe ? ".exe" : ""}`;

/** Puts `bytes` at `folder`/`name`, executable, whole or not at all. */
async function put(folder: string, name: string, bytes: Uint8Array): Promise<void> {
  const part = join(folder, `${name}.${randomBytes(4).toString("hex")}.part`);
  try {
    await writeFile(part, bytes, { mode: 0o755 });
    await rename(part, join(folder, name));
  } finally {
    await rm(part, { force: true });
  }
}

/** Removes every file of `folder` but `name`. One still running stays (Windows), until the next start. */
async function onlyIn(folder: string, name: string): Promise<void> {
  for (const other of await readdir(folder)) if (other !== name) await rm(join(folder, other), { force: true }).catch(() => {});
}

/** The server's file that `download` names, in `folder`: fetched once, and used only when its length and sha256 match. */
export async function downloaded(
  { url, size, sha256 }: Download,
  folder: string,
  progress: (done: number) => void = () => {},
  signal?: AbortSignal,
): Promise<string> {
  const name = nameOf(sha256, url.endsWith(".exe"));
  const path = join(folder, name);
  await mkdir(folder, { recursive: true });
  const there = await readFile(path).catch(() => undefined);
  if (there === undefined || sumOf(there) !== sha256) {
    try {
      const late = AbortSignal.timeout(FETCH_MS);
      const reply = await fetch(url, { signal: signal === undefined ? late : AbortSignal.any([signal, late]) });
      if (!reply.ok || reply.body === null) throw new Error(`the server answered ${reply.status}`);
      const chunks: Uint8Array[] = [];
      let done = 0;
      for await (const chunk of reply.body) {
        const bytes = chunk as Uint8Array;
        done += bytes.byteLength;
        if (done > size) throw new Error("it is longer than expected");
        chunks.push(bytes);
        progress(done);
      }
      if (done < size) throw new Error("the connection ended early");
      const content = Buffer.concat(chunks);
      const sum = sumOf(content);
      if (sum !== sha256) throw new Error(`its checksum is ${sum}, not ${sha256}`);
      await put(folder, name, content);
    } catch (error) {
      const { message, cause } = error as Error;
      const why = cause instanceof Error ? `${message}: ${cause.message}` : message;
      throw new Error(`downloading ${url.slice(url.lastIndexOf("/") + 1)}: ${why}`, { cause: error });
    }
  }
  await onlyIn(folder, name);
  return path;
}

/** A server file the operator already has on disk (`HUI_SPEECH_BIN`), copied into `folder` by its content. */
async function installed(file: string, folder: string): Promise<string> {
  const bytes = await readFile(file);
  const name = nameOf(sumOf(bytes), file.endsWith(".exe"));
  const path = join(folder, name);
  await mkdir(folder, { recursive: true });
  await access(path).catch(() => put(folder, name, bytes));
  await onlyIn(folder, name);
  return path;
}

export type OwnOptions = {
  /** The server's own folder: `bin/` (its copy) and `models/`. */
  readonly folder: string;
  readonly onProgress: (progress: OwnProgress) => void;
  readonly log?: (line: string) => void;
  /** A local file to use instead of fetching the pinned one (`HUI_SPEECH_BIN`). */
  readonly file?: string;
  readonly firstRetryMs?: number;
};

/** Keeps the server running while it is wanted (`want`), telling each change (`onProgress`). */
export class OwnProcess {
  readonly #options: OwnOptions;
  #wanted = false;
  #closed = false;
  #progress = OFF;
  #address: OwnAddress | undefined;
  #child: ChildProcess | undefined;
  #fetching: AbortController | undefined;
  #running: Promise<void> | undefined;
  #wake: () => void = () => {};
  /** Its models are being removed: nothing starts meanwhile. */
  #removal: Promise<void> | undefined;

  constructor(options: OwnOptions) {
    this.#options = options;
  }

  /** The folder of its models, nobody else's. */
  get modelsFolder(): string {
    return join(this.#options.folder, "models");
  }

  /** The server's address once it can speak and listen. */
  get address(): OwnAddress | undefined {
    return this.#progress.phase === "ready" ? this.#address : undefined;
  }

  get progress(): OwnProgress {
    return this.#progress;
  }

  /** Starts the server, or stops it. */
  want(wanted: boolean): void {
    if (this.#closed || wanted === this.#wanted) return;
    this.#wanted = wanted;
    this.#wake();
    if (wanted) this.#start();
    else void this.#stop();
  }

  #start(): void {
    if (this.#removal !== undefined) return;
    this.#running ??= this.#run().finally(() => {
      this.#running = undefined;
    });
  }

  /** Stops the server and deletes its models. One wanted again meanwhile starts once they are gone. */
  removeModels(): Promise<void> {
    this.#removal ??= (async () => {
      this.want(false);
      await this.#running;
      await rm(this.modelsFolder, { recursive: true, force: true, maxRetries: 5 });
    })().finally(() => {
      this.#removal = undefined;
      if (this.#wanted) this.#start();
    });
    return this.#removal;
  }

  /** How many bytes its models take, a broken download's parts included. */
  async stored(): Promise<number> {
    const entries = await readdir(this.modelsFolder, { recursive: true, withFileTypes: true }).catch(() => []);
    const sizes = entries.filter((entry) => entry.isFile()).map((entry) =>
      stat(join(entry.parentPath, entry.name)).then(({ size }) => size, () => 0));
    return (await Promise.all(sizes)).reduce((sum, size) => sum + size, 0);
  }

  /** Tries again now: a failed download, or a server waiting to be started again. */
  retry(): void {
    this.#wake();
  }

  async close(): Promise<void> {
    this.want(false);
    this.#closed = true;
    await this.#running;
  }

  #say(phase: OwnProgress["phase"], change: Partial<OwnProgress> = {}): void {
    this.#progress = { ...OFF, phase, ...change };
    this.#options.onProgress(this.#progress);
  }

  /** Waits `ms`, or until something is asked of the keeper. */
  #pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.#wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  async #run(): Promise<void> {
    const first = this.#options.firstRetryMs ?? FIRST_RETRY_MS;
    let wait = first;
    while (this.#wanted) {
      const started = Date.now();
      let problem: string;
      try {
        this.#say("starting");
        problem = await this.#serve();
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
      }
      await this.#stop();
      if (!this.#wanted || this.#removal !== undefined) break;
      if (Date.now() - started > STEADY_MS) wait = first;
      this.#options.log?.(`the speech server stopped (${problem}); starting it again in ${wait / 1000} s`);
      this.#say("failed", { problem });
      await this.#pause(wait);
      wait = Math.min(wait * 2, LAST_RETRY_MS);
    }
    this.#say("off");
  }

  /** Runs one server until it ends or isn't wanted: why it ended. */
  async #serve(): Promise<string> {
    const { folder, log } = this.#options;
    const path = await this.#executable(join(folder, "bin"));
    const token = randomBytes(32).toString("hex");
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => PASSED.test(name)));
    if (!this.#wanted) return "not wanted";
    const child = spawn(path, ["serve", "--with-parent", "--data", this.modelsFolder], {
      env: { ...env, VOICE_TOKEN: token, HOST: "127.0.0.1", PORT: "0" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.#child = child;
    // A write to a process that is gone fails here, not as an uncaught error.
    child.stdin.on("error", () => {});
    let last = "";
    createInterface({ input: child.stderr }).on("line", (line) => {
      last = line;
      log?.(line);
    });
    const ended = new Promise<string>((resolve) => {
      child.once("error", (error) => resolve(error.message));
      child.once("exit", (code, signal) => resolve(last || `exit ${code ?? signal}`));
    });
    const port = await Promise.race([
      ended.then((why) => Promise.reject(new Error(why))),
      listening(child),
      this.#late(START_MS, "the speech server did not start"),
    ]);
    this.#address = { url: `http://127.0.0.1:${port}`, token };
    let over: string | undefined;
    void ended.then((why) => {
      over = why;
      this.#wake();
    });
    await this.#models(() => over !== undefined);
    return over ?? (await ended);
  }

  /** The server's file, ready to run: fetched from the pinned release, or the operator's local copy. */
  async #executable(folder: string): Promise<string> {
    const local = this.#options.file;
    if (local !== undefined) return installed(local, folder);
    const download = downloadOf(executableName() ?? "");
    if (!download) throw new Error(`there is no speech server for ${process.platform} ${process.arch}`);
    const stopped = new AbortController();
    this.#fetching = stopped;
    let told = 0;
    const tell = (done: number) => {
      if (Date.now() - told < POLL_MS) return;
      told = Date.now();
      this.#say("downloading", { done, total: ALL_BYTES });
    };
    try {
      return await downloaded(download, folder, tell, stopped.signal);
    } finally {
      this.#fetching = undefined;
    }
  }

  #late(ms: number, why: string): Promise<never> {
    return new Promise((_, reject) => {
      setTimeout(() => reject(new Error(why)), ms).unref();
    });
  }

  /** Has the models downloaded and tells how far they are, until they are there or `over`. */
  async #models(over: () => boolean): Promise<void> {
    let asked = false;
    while (this.#wanted && !over()) {
      const report = await this.#ask("GET", "/models").catch((error: Error) => {
        if (over()) return undefined;
        throw error;
      });
      if (report === undefined) return;
      const { state, done, total, error } = report;
      if (state === "ready") return this.#say("ready");
      if (state === "failed" && asked) {
        this.#say("failed", { done, total, problem: error ?? "the download failed" });
        await this.#pause(LAST_RETRY_MS);
        asked = false;
        continue;
      }
      this.#say("downloading", { done, total });
      if (state !== "downloading") {
        await this.#ask("POST", "/models/download");
        asked = true;
      }
      await this.#pause(POLL_MS);
    }
  }

  async #ask(method: string, path: string) {
    const { url, token } = this.#address!;
    const reply = await fetch(`${url}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    if (!reply.ok) throw new Error(`the speech server answered HTTP ${reply.status}`);
    return (await reply.json()) as { state: string; done: number; total: number; error: string | null };
  }

  /** Ends the server: asked by closing its input, killed when it doesn't. */
  async #stop(): Promise<void> {
    this.#fetching?.abort();
    const child = this.#child;
    this.#child = undefined;
    this.#address = undefined;
    if (child === undefined || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.stdin?.end();
    const timer = setTimeout(() => child.kill("SIGKILL"), STOP_MS);
    await ended;
    clearTimeout(timer);
  }
}

/** The port the server says it listens on, its first line. */
function listening(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    createInterface({ input: child.stdout! }).once("line", (line) => {
      try {
        const port = (JSON.parse(line) as { listening?: unknown }).listening;
        if (typeof port !== "number") throw new Error();
        resolve(port);
      } catch {
        reject(new Error(`the speech server said ${JSON.stringify(line.slice(0, 200))}`));
      }
    });
  });
}
