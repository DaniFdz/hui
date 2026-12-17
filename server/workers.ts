/**
 * Remote workers: other machines this gateway runs sessions on.
 *
 * A worker is a name and a connect command — any argv prefix that yields a
 * stdio pipe to a shell there (`ssh devbox`, `docker exec -i box`,
 * `kubectl exec -i pod --`): a POSIX shell, or PowerShell on a Windows machine,
 * whichever the first probe answers with (`worker/bootstrap.ts`). Through it
 * HUI installs its own worker release, starts the durable host (worker/host.ts),
 * mirrors the user's PI resources and
 * then multiplexes every remote session over that one connection; the host
 * runs the session's own runtime adapter and `runtimes/remote.ts` drives it. The gateway
 * answers the host's credential and agent tool requests, so no PI credential is
 * written on the remote. What the mirror does carry is the operator's own
 * integration logins (`worker/integration-logins.ts`) and the answer to a
 * session's `secret_request`, which the host keeps in a private file for ten minutes.
 *
 *   ~/.config/hui/workers.json
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { CONFIG_DIR, CONNECTORS_AUTH_FILE, CONNECTORS_FILE, CONNECTORS_SECRETS_FILE } from "./paths.ts";
import { resolvePiAgentDir } from "./pi/paths.ts";
import { credentialStore, ProviderAccounts, type CredentialStore } from "./pi/provider-accounts.ts";
import { PROVIDERS_DIR, readProviderSelections } from "./runtimes/hui-models.ts";
import { attachPeer, HOST_METRICS_FEATURE, isRecord, PROTOCOL_VERSION, type Frame, type Peer } from "./worker/protocol.ts";
import type { HostMetrics } from "./api/host.ts";
import type { WorkerMetrics, WorkerMetricsHistory } from "./api/workers.ts";
import { BROKERED_PROVIDER_FILE } from "./worker/credentials.ts";
import { writeAtomic, type SyncResult } from "./worker/sync-apply.ts";
import { bundledSkills, enabledBundledSkillPaths, isBundledSkillPreference } from "./pi/bundled-skills.ts";
import { readHuiSettings } from "./hui-settings.ts";
import { BootstrapError, connectStep, detectShellKind, markers, nodeInstallStep, probeStep, releaseInstallStep, runScript, type ShellDetection, type ShellKind } from "./worker/bootstrap.ts";
import { remoteReleasePath, workerRelease, type WorkerRelease } from "./worker/release.ts";
import { brokeredModels, buildSyncPlan, contentFile, mirrorPath } from "./worker/sync.ts";
import { gatherIntegrationLogins } from "./worker/integration-logins.ts";
import type { Settings } from "./hui-settings.ts";
import type { HostInfo, RemoteLaunch, RemoteState } from "./worker/protocol.ts";
import { RuntimeUnreachableError, type RuntimeEvent, type TranscriptEntry } from "./runtimes/types.ts";
import { formatCommand, parseCommand, type WorkerInput, type WorkerView } from "./worker/workers.ts";
import { parseRunOrigins } from "./runtimes/turn-origins.ts";
import { invokeAgentTool } from "./agent-tools/bridge.ts";
import { GATEWAY_ONLY_TOOLS, HOST_BROWSER_FEATURE } from "./worker/gateway-tools.ts";
import { BrowserMirrorStore } from "./browser/mirror.ts";
import { normalizeBrowserState, sizeOf } from "./browser/state.ts";
import { readRegistry } from "./sessions/sessions.ts";
import { recordDiagnosticEvent } from "./observability.ts";
import type { TranscriptHit } from "./runtimes/transcript-search.ts";
import type { GitCheckoutInfo } from "./api/local-paths.ts";
import type { WorktreeProgress } from "./api/sessions.ts";

/** A worker's own resources are one small request to its host; a wedged remote must not hold the Dashboard. */
const METRICS_REQUEST_TIMEOUT_MS = 4_000;

/** Git on a worker can take as long as a large monorepo does, like the local run's own ceiling. */
const GIT_REQUEST_TIMEOUT_MS = 45 * 60_000;

export const WORKERS_FILE = join(CONFIG_DIR, "workers.json");
/** The browser state mirrored with each worker (Settings → Tools → Browser): one document per worker, holding the
 * cookies and per-origin storage this machine's browser and that worker's lend each other. State goes through this
 * machine and never from one worker to another. */
export const browserMirror = new BrowserMirrorStore(CONFIG_DIR);
/** What a worker may send at once; a mirror stays small. */
const MAX_MIRRORED_STATE_BYTES = 8 * 1024 * 1024;
const MAX_WORKERS = 32;
const SYNC_BATCH_BYTES = 8 * 1024 * 1024;
/** A session start re-checks the mirror at most this often. */
const SYNC_INTERVAL_MS = 30_000;
const RECONNECT_MS = [5_000, 30_000, 60_000, 300_000];
/** How long the first question to a remote may take: a slow SSH login, not a wedged machine. */
const PROBE_TIMEOUT_MS = 90_000;

export type WorkerConfig = {
  id: string;
  name: string;
  command: string[];
  extraPaths: string[];
  createdAt: string;
  updatedAt: string;
};

export class WorkerInputError extends Error {}
export class WorkerNotFoundError extends Error {}
/** HUI holds no live connection to the worker; nothing was sent. */
export class WorkerOfflineError extends Error {}

/** A request a worker host may send the gateway beyond credentials and tools (`bot.section`), by worker. */
export type HostRequestHandler = (workerId: string, params: Record<string, unknown>) => Promise<unknown>;

/** What every connection shares with the service that owns it. */
type ConnectionHooks = {
  /** The requests registered with `WorkerService.serve`. */
  served(): Iterable<[string, HostRequestHandler]>;
  /** A frame that belongs to no session (`bot.memory.status`). */
  onHostFrame(frame: Frame): void;
};

function normalizeInput(value: unknown, existing?: WorkerConfig): Omit<WorkerConfig, "id" | "createdAt" | "updatedAt"> {
  if (!isRecord(value)) throw new WorkerInputError("A worker is required.");
  const name = typeof value["name"] === "string" ? value["name"].trim() : existing?.name ?? "";
  if (!name || name.length > 60) throw new WorkerInputError("Worker name must be 1 to 60 characters.");
  let command = existing?.command ?? [];
  if (value["command"] !== undefined) {
    if (typeof value["command"] !== "string") throw new WorkerInputError("Connect command must be text.");
    try { command = parseCommand(value["command"]); } catch (error) { throw new WorkerInputError((error as Error).message); }
  }
  if (!command.length || command.length > 64 || command.some((word) => word.length > 1024 || word.includes("\0"))) {
    throw new WorkerInputError("Connect command is required, for example: ssh devbox");
  }
  let extraPaths = existing?.extraPaths ?? [];
  if (value["extraPaths"] !== undefined) {
    if (!Array.isArray(value["extraPaths"]) || value["extraPaths"].length > 50 || !value["extraPaths"].every((path) => typeof path === "string" && path.trim() && path.length <= 4096)) {
      throw new WorkerInputError("Extra paths must be up to 50 local paths.");
    }
    extraPaths = (value["extraPaths"] as string[]).map((path) => path.trim());
  }
  return { name, command, extraPaths };
}

export async function readWorkers(): Promise<WorkerConfig[]> {
  let raw: unknown;
  try { raw = JSON.parse(await readFile(WORKERS_FILE, "utf8")); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error("The worker list could not be read.");
  }
  const list = isRecord(raw) && Array.isArray(raw["workers"]) ? raw["workers"] : [];
  return list.filter((item): item is WorkerConfig => isRecord(item) && typeof item["id"] === "string" && typeof item["name"] === "string"
    && Array.isArray(item["command"]) && item["command"].every((word) => typeof word === "string")).map((item) => ({
    ...item, extraPaths: Array.isArray(item.extraPaths) ? item.extraPaths.filter((path) => typeof path === "string") : [],
  }));
}

function writeWorkers(workers: readonly WorkerConfig[]): Promise<void> {
  return writeAtomic(WORKERS_FILE, `${JSON.stringify({ version: 1, workers }, null, 2)}\n`, 0o600);
}

/** Gateway-side store for a name the host may ask about; nothing else. */
async function gatewayStore(name: unknown): Promise<CredentialStore> {
  if (name === "pi") {
    const agentDir = resolvePiAgentDir();
    return withModelKeys(credentialStore(join(agentDir, "auth.json")), (await brokeredModels(join(agentDir, "models.json"))).keys);
  }
  if (typeof name === "string" && name.startsWith("hui:")) {
    const rel = name.slice(4);
    if (BROKERED_PROVIDER_FILE.test(rel)) return credentialStore(join(PROVIDERS_DIR, ...rel.split("/")));
  }
  throw new Error("Unknown credential store.");
}

/** PI's login, plus the literal keys the worker's models.json leaves out:
 * one stands in for a missing login, as it does in PI. */
function withModelKeys(store: CredentialStore, keys: Map<string, string>): CredentialStore {
  type Credential = Awaited<ReturnType<CredentialStore["read"]>>;
  const served = (providerId: string, stored: Credential): Credential => {
    const key = keys.get(providerId);
    return stored ?? (key === undefined ? undefined : { type: "api_key", key });
  };
  return {
    read: async (providerId, options) => served(providerId, await store.read(providerId, options)),
    modify: async (providerId, fn, options) => served(providerId, await store.modify(providerId, fn, options)),
    delete: (providerId, options) => store.delete(providerId, options),
    list: async (options) => {
      const stored = await store.list(options);
      const missing = [...keys.keys()].filter((id) => !stored.some((entry) => entry.providerId === id));
      return [...stored, ...missing.map((providerId) => ({ providerId, type: "api_key" as const }))];
    },
  };
}

/** A state snapshot and maybe a transcript from the host, stamped with its
 * sequence; `transcriptPaged` stands in for a transcript too large to send
 * along. Frames the gateway makes up itself carry no state. */
export type RemoteSnapshot = { state?: RemoteState; seq?: number; transcript?: TranscriptEntry[]; transcriptPaged?: boolean };

/** What a remote session's proxy hears from its connection. */
export type RemoteSessionSink = {
  receive(frame: RemoteSnapshot & { event?: RuntimeEvent }): void;
  /** The remote runtime stopped, or only this connection did (`unreachable`). */
  lost(unreachable?: RuntimeUnreachableError): void;
};

export type RemoteSessionLink = {
  /** With the optional runtime methods the session offers. */
  started: RemoteSnapshot & { state: RemoteState; seq: number; methods: string[] };
  call(method: string, args: unknown[]): Promise<unknown>;
  /** The transcript a frame with sequence `seq` left to be read in pages. */
  transcript(seq: number): Promise<TranscriptEntry[]>;
  dispose(): void;
};

/** Long enough for a prompt that waits behind a busy runtime. */
const CALL_TIMEOUT_MS = 10 * 60_000;

type SyncState = NonNullable<WorkerView["sync"]> & { pluginIds: Map<string, string> };

/** HUI's skill and plugin choices, applied to remote sessions as to local ones. */
async function sessionSettings() {
  const settings = await readHuiSettings();
  return {
    browser: settings.browser,
    disabledSkills: settings.disabledSkills.filter((entry) => !isBundledSkillPreference(entry)),
    bundledSkillPaths: enabledBundledSkillPaths(settings.disabledSkills),
    disabledPluginIds: settings.disabledPlugins.map((plugin) => plugin.id),
  };
}

class WorkerConnection {
  readonly worker: WorkerConfig;
  host!: HostInfo;
  release!: WorkerRelease;
  #peer!: Peer;
  #transport!: ChildProcessWithoutNullStreams;
  #stderr = "";
  #sessions = new Map<string, RemoteSessionSink>();
  #onPhase: (phase: string) => void;
  #sync: SyncState | undefined;
  #syncedAt = 0;
  #syncing: Promise<SyncState> | undefined;
  /** The shell this remote answers with, detected when the connection opens and kept for its lifetime only: it is
   * never written to disk, so a machine that gains a POSIX shell is asked again. */
  #kind: ShellKind | undefined;
  /** Sessions were attached when the connection was lost. */
  lostSessions = false;
  /** Closed on purpose (a disconnect), so nothing reconnects by itself. */
  #closing = false;
  #hooks: ConnectionHooks;

  constructor(worker: WorkerConfig, onPhase: (phase: string) => void, hooks: ConnectionHooks) {
    this.worker = worker;
    this.#onPhase = onPhase;
    this.#hooks = hooks;
  }

  get closed(): boolean {
    return !this.#peer || this.#peer.closed;
  }

  get sync(): SyncState | undefined {
    return this.#sync;
  }

  onClose(listener: (reason: string) => void): void {
    this.#peer.onClose(listener);
  }

  async open(allowUpgrade = true): Promise<void> {
    const command = this.worker.command;
    this.release = await workerRelease();
    this.#onPhase("Checking the remote");
    const { kind, probe } = await this.#detect();
    let node = probe["NODE"];
    if (!node) {
      this.#onPhase("Installing Node.js on the remote");
      node = markers((await runScript(nodeInstallStep(kind, command, process.version), 600_000)).stdout)["NODE"];
      if (!node) throw new BootstrapError("Node.js could not be installed on the remote.");
    }
    if (probe["RELEASE"] !== "ready") {
      this.#onPhase("Installing the HUI worker on the remote");
      await runScript(releaseInstallStep(kind, command, this.release, node), 900_000);
    }
    this.#onPhase("Starting the worker host");
    await this.#connect(node);
    const hello = await this.#peer.request<HostInfo>("hello");
    if (hello.release !== this.release.id || hello.version !== PROTOCOL_VERSION) {
      // An older host is replaced once it is idle; a busy one keeps serving
      // its sessions if it still speaks this protocol.
      const { stopping } = await this.#peer.request<{ stopping: boolean }>("shutdown");
      if (stopping) {
        await new Promise<void>((resolve) => this.#peer.onClose(() => resolve()));
        this.#transport.kill();
        if (allowUpgrade) return this.open(false);
        throw new BootstrapError("The remote worker host restarted twice in a row; try connecting again.");
      }
      if (hello.version !== PROTOCOL_VERSION) throw new BootstrapError("The remote is running an incompatible HUI worker that is still busy. Try again when its sessions finish.");
    }
    this.host = hello;
    this.#onPhase("Syncing your PI configuration");
    // A failed sync is reported, not fatal: sessions already running there
    // must stay reachable.
    await this.syncNow().catch(() => undefined);
  }

  /** Which shell this remote answers with, asked once per connection: a POSIX shell first, as every worker was one
   * before Windows, and PowerShell only when that fails or when the shell that answered is a POSIX one on a Windows
   * kernel (`detectShellKind`). Nothing about the answer reaches the disk; the kind belongs to this connection. */
  async #detect(): Promise<ShellDetection> {
    const command = this.worker.command;
    const ask = async (kind: ShellKind) => markers((await runScript(probeStep(kind, command, this.release), PROBE_TIMEOUT_MS)).stdout);
    if (this.#kind) return { kind: this.#kind, probe: await ask(this.#kind) };
    const detected = await detectShellKind(ask);
    this.#kind = detected.kind;
    if (detected.kind === "windows") this.#onPhase("Windows remote detected: running its commands with PowerShell");
    return detected;
  }

  #connect(node: string): Promise<void> {
    const command = this.worker.command;
    const step = connectStep(this.#kind ?? "posix", command, this.release, node);
    const transport = spawn(step.argv[0]!, step.argv.slice(1), { stdio: ["pipe", "pipe", "pipe"] });
    this.#transport = transport;
    transport.stderr.setEncoding("utf8").on("data", (chunk: string) => { this.#stderr = (this.#stderr + chunk).slice(-8192); });
    transport.stdin.on("error", () => undefined);
    return new Promise((resolve, reject) => {
      let ready = false;
      const fail = (message: string) => {
        if (ready) return;
        ready = true;
        clearTimeout(timer);
        transport.kill();
        reject(new BootstrapError(message, this.#stderr));
      };
      const timer = setTimeout(() => fail("The worker host did not start in time."), 60_000);
      const peer = attachPeer(transport.stdout, transport.stdin, (line) => {
        if (ready) return false;
        if (line === JSON.stringify({ t: "ready" })) {
          ready = true;
          peer.keepAlive();
          clearTimeout(timer);
          resolve();
        }
        return true;
      });
      this.#peer = peer;
      // The host may ask for credentials in the very chunk that says ready.
      peer.handle("credential", (params) => this.#credential(params));
      peer.handle("bridge", (params, signal) => this.#bridge(params, signal));
      peer.handle("secret-request", (params, signal) => this.#secretRequest(params, signal));
      /** Browser state a session there captured, or the state to seed its next browser with: the answer is what both
       * sides hold, so a login made on either machine reaches the other. */
      peer.handle("browser.state", async (params) => {
        if (!(await readHuiSettings()).browser.mirrorState) return {};
        const state = normalizeBrowserState(params["state"]);
        if (sizeOf(state) > MAX_MIRRORED_STATE_BYTES) throw new Error("That browser state is too large to mirror.");
        return { state: await browserMirror.merge(this.worker.id, state) };
      });
      for (const [op, handler] of this.#hooks.served()) this.serve(op, handler);
      peer.onFrame((frame) => this.#frame(frame));
      transport.on("error", (error) => fail(`Could not run ${command[0]}: ${error.message}`));
      transport.on("exit", (code, signal) => {
        fail(`${command[0]} exited with code ${code} before the worker host started.`);
        peer.close(`${command[0]} exited${signal ? ` after ${signal}` : ` with code ${code}`}`);
      });
      peer.onClose(() => {
        this.lostSessions = this.#sessions.size > 0;
        const sinks = [...this.#sessions.values()];
        this.#sessions.clear();
        // Their runs go on there; HUI reconnects unless this was a disconnect.
        for (const sink of sinks) sink.lost(new RuntimeUnreachableError(`Lost the connection to ${this.worker.name}.`, !this.#closing));
        transport.kill();
      });
      // A script that travelled in argv leaves stdin to the bridge, which owns it from here.
      if (step.stdin) transport.stdin.write(step.stdin);
    });
  }

  close(): void {
    this.#closing = true;
    this.#peer?.close(`Disconnected from ${this.worker.name}.`);
    this.#transport?.kill();
  }

  request<T>(op: string, params: Record<string, unknown> = {}, timeoutMs?: number, signal?: AbortSignal): Promise<T> {
    return this.#peer.request<T>(op, params, timeoutMs, signal);
  }

  /** Answers `op` from the host with `handler`, as this worker. */
  serve(op: string, handler: HostRequestHandler): void {
    this.#peer?.handle(op, (params) => handler(this.worker.id, params));
  }

  /** Sync if the mirror may be stale; concurrent callers share one run. */
  async ensureSynced(): Promise<void> {
    if (Date.now() - this.#syncedAt < SYNC_INTERVAL_MS) return;
    await this.syncNow();
  }

  syncNow(): Promise<SyncState> {
    this.#syncing ??= this.#runSync().catch((error: unknown) => {
      // Kept visible in Settings; the next session start tries again.
      this.#sync = {
        ...(this.#sync ?? { files: 0, uploaded: 0, deleted: 0, installed: [], skipped: [], pluginIds: new Map() }),
        at: new Date().toISOString(), errors: [`Sync failed: ${error instanceof Error ? error.message : String(error)}`],
      };
      throw error;
    }).finally(() => { this.#syncing = undefined; });
    return this.#syncing;
  }

  async #runSync(): Promise<SyncState> {
    const providerFiles: Record<string, string> = {};
    if (Object.keys(await readProviderSelections()).length) {
      providerFiles["models.json"] = await readFile(join(PROVIDERS_DIR, "models.json"), "utf8");
      // Defaults made explicit: the remote cannot look at local auth files.
      providerFiles["accounts.json"] = `${JSON.stringify(await new ProviderAccounts(PROVIDERS_DIR).all(), null, 2)}\n`;
    }
    const agentDir = resolvePiAgentDir();
    const plan = await buildSyncPlan({ agentDir, home: homedir(), remoteMirror: this.host.mirrorDir, extraPaths: this.worker.extraPaths, providerFiles });
    plan.files.push(contentFile("hui/settings.json", Buffer.from(`${JSON.stringify(await this.#remoteSettings(plan.pluginIds), null, 2)}\n`)));
    // Plain file sync of HUI's MCP connectors, secrets and OAuth tokens into the worker mirror (0600).
    for (const [local, mirror, mutable] of [
      [CONNECTORS_FILE, "hui/connectors.json", false],
      [CONNECTORS_SECRETS_FILE, "hui/connectors-secrets.json", false],
      [CONNECTORS_AUTH_FILE, "hui/connectors-auth.json", true],
    ] as const) {
      const content = await readFile(local).catch(() => undefined);
      if (content) plan.files.push({ ...contentFile(mirror, content, 0o600), ...(mutable ? { mutable: true } : {}) });
    }
    const integrations = await gatherIntegrationLogins({ gh: process.env["HUI_GITHUB_CLI"] || "gh" });
    plan.files.push(...integrations.files);
    plan.skipped.push(...integrations.skipped);
    const entries = plan.files.map(({ path, hash, mode, size, mutable }) => ({ path, hash, mode, size, mutable }));
    const { need } = await this.#peer.request<{ need: string[] }>("sync-plan", { entries }, 120_000);
    const wanted = new Set(need);
    let batch: { path: string; mode: number; data: string }[] = [];
    let bytes = 0;
    const flush = async () => {
      if (!batch.length) return;
      await this.#peer.request("sync-put", { files: batch }, 300_000);
      batch = [];
      bytes = 0;
    };
    for (const file of plan.files) {
      if (!wanted.has(file.path)) continue;
      const data = file.content ?? await readFile(file.local!).catch(() => undefined);
      if (!data) continue;
      if (bytes + data.byteLength > SYNC_BATCH_BYTES) await flush();
      batch.push({ path: file.path, mode: file.mode, data: data.toString("base64") });
      bytes += data.byteLength;
    }
    await flush();
    // The header values the mirrored models.json names, for host memory only, and the integration tokens whose CLI
    // cannot keep them in a file the sync carries.
    const result = await this.#peer.request<SyncResult>("sync-commit", { entries, packageRoots: plan.packageRoots, env: { ...plan.env, ...integrations.env } }, 1_800_000);
    this.#sync = {
      at: new Date().toISOString(), files: result.files, uploaded: wanted.size, deleted: result.deleted,
      installed: result.installed, skipped: plan.skipped, errors: result.errors, pluginIds: plan.pluginIds,
    };
    this.#syncedAt = Date.now();
    return this.#sync;
  }

  /** How the host names a skill this machine has at `path`: a bundled skill by its stable preference, which any release
   * matches, any other by its mirrored path there. Settings' disabled skills and bots' lists (`skillPath`) alike. */
  skillPath(path: string): string {
    if (isBundledSkillPreference({ path })) return bundledSkills.find((bundled) => bundled.path === path)?.preferencePath ?? path;
    return `${this.host.mirrorDir}/${mirrorPath(path, { agentDir: resolvePiAgentDir(), home: homedir() })}`;
  }

  /** HUI's settings as the host reads them: skills and plugins named by their
   * mirrored paths, and the browser's settings for that machine, which finds its
   * own executable. */
  async #remoteSettings(pluginIds: Map<string, string>): Promise<Settings> {
    const settings = await readHuiSettings();
    return {
      ...settings,
      // The operator's choice, but not the gateway's browser: the executable is a file of the machine that runs it.
      browser: { ...settings.browser, executablePath: "" },
      disabledSkills: settings.disabledSkills.map((skill) => ({ ...skill, path: this.skillPath(skill.path) })),
      disabledPlugins: settings.disabledPlugins.map((plugin) => ({ ...plugin, id: pluginIds.get(plugin.id) ?? plugin.id })),
    };
  }

  async #launchDefaults(pluginIds: Map<string, string>): Promise<Record<string, unknown>> {
    const settings = await sessionSettings();
    return {
      disabledPluginIds: settings.disabledPluginIds.map((id) => pluginIds.get(id) ?? id),
      bundledSkillPaths: settings.bundledSkillPaths.flatMap((path) => remoteReleasePath(this.release, this.host.releaseDir, path) ?? []),
      // The browser runs where the session runs, so it goes with it, as Settings → Tools → Browser decides.
      browserTool: settings.browser.enabled !== false,
      disabledSkills: settings.disabledSkills.map((skill) => ({ name: skill.name, path: this.skillPath(skill.path) })),
    };
  }

  async startSession(key: string, tool: string, options: { cwd: string; sessionFile?: string; model?: string; thinking?: string; title?: string; botSkills?: string }, sink: RemoteSessionSink): Promise<RemoteSessionLink> {
    const launch: RemoteLaunch = {
      ...await this.#launchDefaults(this.#sync?.pluginIds ?? new Map()), cwd: options.cwd,
      ...(options.sessionFile ? { sessionFile: options.sessionFile } : {}),
      ...(options.model ? { model: options.model } : {}),
      ...(options.thinking ? { thinking: options.thinking } : {}),
      ...(options.title ? { title: options.title } : {}),
      ...(options.botSkills ? { botSkills: options.botSkills } : {}),
    };
    // Registered before the request: events can arrive in the same chunk as
    // the reply, before the awaiting code below resumes.
    this.#sessions.get(key)?.lost();
    this.#sessions.set(key, sink);
    const release = () => { if (this.#sessions.get(key) === sink) this.#sessions.delete(key); };
    try {
      // Starting a runtime can include installing PI packages on first use.
      const started = await this.#peer.request<RemoteSessionLink["started"]>("session.start", { key, tool, launch }, 300_000);
      return {
        started,
        // A tracked receipt waits for the original routine, whose configured timeout can be a full day. It is not an
        // acceptance RPC: the normal ten-minute transport deadline must not mark healthy long work as failed.
        call: (method, args) => this.#peer.request("session.call", { key, method, args }, method === "waitForTrackedPrompt" ? 25 * 60 * 60_000 : CALL_TIMEOUT_MS),
        transcript: async (seq) => {
          const transcript: TranscriptEntry[] = [];
          for (;;) {
            const page = await this.#peer.request<{ entries: TranscriptEntry[]; total: number }>("session.transcript", { key, seq, offset: transcript.length }, CALL_TIMEOUT_MS);
            transcript.push(...page.entries);
            if (transcript.length >= page.total || !page.entries.length) return transcript;
          }
        },
        dispose: () => {
          release();
          if (!this.closed) void this.#peer.request("session.dispose", { key }).catch(() => undefined);
        },
      };
    } catch (error) {
      release();
      throw error;
    }
  }

  #frame(frame: Frame): void {
    if (frame.t.startsWith("bot.")) {
      this.#hooks.onHostFrame(frame);
      return;
    }
    const sink = typeof frame["key"] === "string" ? this.#sessions.get(frame["key"]) : undefined;
    if (!sink) return;
    if (frame.t === "session.event") sink.receive(frame as Parameters<RemoteSessionSink["receive"]>[0]);
    else if (frame.t === "session.exit") {
      this.#sessions.delete(frame["key"] as string);
      if (typeof frame["message"] === "string") sink.receive({ event: { type: "error", message: frame["message"] } });
      sink.lost();
    }
  }

  async #credential(params: Record<string, unknown>): Promise<unknown> {
    const store = await gatewayStore(params["store"]);
    const providerId = typeof params["providerId"] === "string" ? params["providerId"] : "";
    switch (params["op"]) {
      case "read": return (await store.read(providerId)) ?? null;
      case "list": return store.list();
      case "modify": {
        // PI's refresh callback runs remotely while this side holds the lock.
        // A remote may refresh what exists; it cannot log in or swap kinds.
        const result = await store.modify(providerId, async (current) => {
          if (!current) throw new Error("Sign in on the HUI machine first; a remote worker cannot add credentials.");
          const step = await this.#peer.request<{ next?: unknown }>("credential-step", { step: params["step"], current }, 90_000);
          const next = step.next as typeof current | undefined;
          if (next !== undefined && (!isRecord(next) || next["type"] !== current.type)) throw new Error("A remote worker may only refresh an existing credential.");
          return next;
        });
        return result ?? null;
      }
      default: throw new Error("Unknown credential operation.");
    }
  }

  /** The calling session, which must run on this worker. */
  async #caller(params: Record<string, unknown>) {
    const key = typeof params["key"] === "string" ? params["key"] : "";
    const caller = (await readRegistry()).find((record) => record.id === key && record.worker === this.worker.id);
    if (!caller) throw new Error("That conversation does not run on this worker.");
    return caller;
  }

  async #bridge(params: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    const action = typeof params["action"] === "string" ? params["action"] : "";
    const toolParams = isRecord(params["params"]) ? params["params"] : {};
    // Beside the tool's own parameters, which its model chose: who brought each input of the run, as the host saw them.
    const runOrigins = parseRunOrigins(params["runOrigins"]);
    const caller = await this.#caller(params);
    const key = caller.id;
    if (!action) throw new Error("That conversation does not run on this worker.");
    // These act on the gateway's machine, not the worker's (a bot's chat there isn't even offered them). A browser is
    // the session machine's own, which a host only has from the release that runs it.
    if (GATEWAY_ONLY_TOOLS.includes(action)) throw new Error(`The ${action} tool is not available to sessions on a remote worker yet.`);
    if (action === "browser" && !this.host.features?.includes(HOST_BROWSER_FEATURE)) {
      throw new Error("This worker runs an older HUI release with no browser of its own; it updates once its sessions are idle.");
    }
    // Not one of them: a secret's file is written where the session's commands run, so a current host asks with
    // `secret-request`, and one that asks through the bridge predates it.
    if (action === "secret_request") throw new Error("This worker runs an older HUI release without secret requests; it updates once its sessions are idle.");
    if (action === "artifact" && toolParams["action"] === "upsert" && typeof toolParams["path"] === "string" && toolParams["path"].trim()) {
      const dir = await mkdtemp(join(tmpdir(), "hui-remote-artifact-"));
      try {
        const file = await this.#peer.request<{ path: string; data: string }>("get-file", { path: toolParams["path"].trim(), cwd: caller.cwd }, 300_000);
        const target = join(dir, basename(file.path));
        await writeFile(target, Buffer.from(file.data, "base64"));
        return await invokeAgentTool({ callerSessionId: key, action, params: { ...toolParams, path: target }, signal });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }
    if (action !== "present_media") return invokeAgentTool({ callerSessionId: key, action, params: toolParams, signal, ...(runOrigins ? { runOrigins } : {}) });
    // Media lives on the remote: copy it here, then present it as usual.
    const paths = Array.isArray(toolParams["paths"]) ? toolParams["paths"].filter((path): path is string => typeof path === "string").slice(0, 8) : [];
    const dir = await mkdtemp(join(tmpdir(), "hui-remote-media-"));
    try {
      const local: string[] = [];
      for (const [index, path] of paths.entries()) {
        const file = await this.#peer.request<{ path: string; data: string }>("get-file", { path, cwd: caller.cwd }, 300_000);
        const target = join(dir, String(index), basename(file.path));
        await mkdir(join(dir, String(index)));
        await writeFile(target, Buffer.from(file.data, "base64"));
        local.push(target);
      }
      return await invokeAgentTool({ callerSessionId: key, action, params: { ...toolParams, paths: local }, signal });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** A session's `secret_request`: the card is shown here, and the answer
   * goes back to the host, which writes the file the agent's commands read. */
  async #secretRequest(params: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    const caller = await this.#caller(params);
    return invokeAgentTool({ callerSessionId: caller.id, action: "secret_request", params: isRecord(params["params"]) ? params["params"] : {}, signal, fromWorker: this.worker.id });
  }
}

export class WorkerService {
  #connections = new Map<string, WorkerConnection>();
  #connecting = new Map<string, Promise<WorkerConnection>>();
  #status = new Map<string, { state: WorkerView["state"]; phase?: string; error?: string }>();
  #reconnect = new Map<string, { timer: NodeJS.Timeout; attempt: number }>();
  #listeners = new Set<() => void>();
  #stopped = false;
  /** Bumped by disconnect, so a connect still in progress is discarded. */
  #generation = new Map<string, number>();
  /** Last reconnect attempt per worker, so quick failures keep backing off. */
  #attempts = new Map<string, number>();
  #names = new Map<string, string>();
  /** Workers the user disconnected: opening a session never reconnects them. */
  #disconnectedByUser = new Set<string>();
  #served = new Map<string, HostRequestHandler>();
  #hostFrameListeners = new Set<(workerId: string, frame: Frame) => void>();
  #closedListeners = new Set<(workerId: string) => void>();

  async #read(): Promise<WorkerConfig[]> {
    const list = await readWorkers();
    this.#names = new Map(list.map((worker) => [worker.id, worker.name]));
    return list;
  }

  /** Last known display name, for session views; refreshed on every read. */
  nameOf(id: string): string | undefined {
    return this.#names.get(id);
  }

  #connectedListeners = new Set<(workerId: string) => void>();

  /** Every successful connection, including automatic reconnects. */
  onConnected(listener: (workerId: string) => void): () => void {
    this.#connectedListeners.add(listener);
    return () => this.#connectedListeners.delete(listener);
  }

  #removedListeners = new Set<(workerId: string) => void>();

  /** A worker deleted from Settings → Workers, once it is gone from the list. */
  onRemoved(listener: (workerId: string) => void): () => void {
    this.#removedListeners.add(listener);
    return () => this.#removedListeners.delete(listener);
  }

  #stoppedListeners = new Set<(workerId: string) => void>();

  /** HUI stopped trying to reach a worker: a disconnect, a removal, or a
   * worker that no longer exists when a reconnect comes due. */
  onStopped(listener: (workerId: string) => void): () => void {
    this.#stoppedListeners.add(listener);
    return () => this.#stoppedListeners.delete(listener);
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Every connection that ends: a disconnect, a removal, or a lost link HUI may reconnect. */
  onClosed(listener: (workerId: string) => void): () => void {
    this.#closedListeners.add(listener);
    return () => this.#closedListeners.delete(listener);
  }

  /** Frames hosts send that belong to no session, such as `bot.memory.status`. */
  onHostFrame(listener: (workerId: string, frame: Frame) => void): () => void {
    this.#hostFrameListeners.add(listener);
    return () => this.#hostFrameListeners.delete(listener);
  }

  /** Answers a request worker hosts send, on every connection, now and later. */
  serve(op: string, handler: HostRequestHandler): void {
    this.#served.set(op, handler);
    for (const connection of this.#connections.values()) if (!connection.closed) connection.serve(op, handler);
  }

  /** How a connected worker's host names a skill this machine has at `path` (`WorkerConnection.skillPath`): its
   * mirrored path there, or a bundled skill's stable preference; undefined while HUI is not connected to it. */
  skillPath(id: string, path: string): string | undefined {
    const connection = this.#connections.get(id);
    return connection && !connection.closed ? connection.skillPath(path) : undefined;
  }

  /** Whether HUI holds a live connection to the worker. */
  connected(id: string): boolean {
    const connection = this.#connections.get(id);
    return Boolean(connection && !connection.closed);
  }

  /** What the connected worker's host offers beyond sessions (`bots`): empty for an older host, undefined while not connected. */
  features(id: string): readonly string[] | undefined {
    const connection = this.#connections.get(id);
    return connection && !connection.closed ? connection.host.features ?? [] : undefined;
  }

  /** Resolves once this worker's connection is registered here, or rejects with why opening it failed. A host sends its
   * own requests as soon as its socket is up, which is before the gateway has finished connecting: anything that must
   * reach the worker's chats waits for this instead of failing on a connection it cannot see yet. */
  async ready(id: string): Promise<void> {
    const connection = this.#connections.get(id);
    if (connection && !connection.closed) return;
    await this.#connecting.get(id);
  }

  /** The loopback port a connected worker's host listens on for the reports of listeners running on that machine:
   * undefined while HUI is not connected, for a host that predates the endpoint, and for one that could not bind it. */
  hookPort(id: string): number | undefined {
    const connection = this.#connections.get(id);
    const port = connection && !connection.closed ? connection.host.hookPort : undefined;
    return typeof port === "number" && port > 0 ? port : undefined;
  }

  /** One request to the host of a connected worker. Never connects: without a live connection it fails at once. */
  hostRequest<T>(id: string, op: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    const connection = this.#connections.get(id);
    if (!connection || connection.closed) return Promise.reject(new WorkerOfflineError(`HUI is not connected to ${this.nameOf(id) ?? "that worker"}.`));
    return connection.request<T>(op, params, timeoutMs);
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  async list(): Promise<WorkerView[]> {
    return (await this.#read()).map((worker) => this.#view(worker));
  }

  async get(id: string): Promise<WorkerConfig> {
    const worker = (await this.#read()).find((item) => item.id === id);
    if (!worker) throw new WorkerNotFoundError("That worker no longer exists.");
    return worker;
  }

  #view(worker: WorkerConfig): WorkerView {
    const connection = this.#connections.get(worker.id);
    const status = this.#status.get(worker.id) ?? { state: "disconnected" as const };
    const sync = connection?.sync;
    return {
      id: worker.id, name: worker.name, command: formatCommand(worker.command), extraPaths: worker.extraPaths,
      state: connection && !connection.closed ? "connected" : status.state,
      ...(status.phase && status.state === "connecting" ? { phase: status.phase } : {}),
      ...(status.error && status.state === "error" ? { error: status.error } : {}),
      ...(connection?.host ? { host: {
        hostname: connection.host.hostname, platform: connection.host.platform, arch: connection.host.arch,
        node: connection.host.node, home: connection.host.home, release: connection.host.release,
      } } : {}),
      ...(sync ? { sync: (({ pluginIds: _ids, ...view }) => view)(sync) } : {}),
    };
  }

  /** Every configured worker's own resource use. Never connects: a worker HUI holds no connection to answers with its
   * state alone, and one whose host is older or unreachable with the reason. */
  async metrics(): Promise<WorkerMetrics[]> {
    return await Promise.all((await this.list()).map(async ({ id, name, state }): Promise<WorkerMetrics> => {
      if (state !== "connected") return { id, name, state };
      if (!this.features(id)?.includes(HOST_METRICS_FEATURE)) return { id, name, state, error: "This worker runs an older HUI release." };
      try {
        return { id, name, state, metrics: await this.hostRequest<HostMetrics>(id, "host.metrics", {}, METRICS_REQUEST_TIMEOUT_MS) };
      } catch (error) {
        return { id, name, state, error: error instanceof Error ? error.message : String(error) };
      }
    }));
  }

  /** The samples each connected worker's own host kept for the last `minutes`, for the Dashboard's chart. `ids`
   * narrows the request to the machines that chart draws; nothing here connects a worker. */
  async metricsHistory(minutes: number, ids?: readonly string[]): Promise<WorkerMetricsHistory[]> {
    const wanted = ids && new Set(ids);
    return await Promise.all((await this.list())
      .filter(({ id, state }) => state === "connected" && (!wanted || wanted.has(id)) && this.features(id)?.includes(HOST_METRICS_FEATURE))
      .map(async ({ id }): Promise<WorkerMetricsHistory> => {
        try {
          const { history } = await this.hostRequest<{ history: HostMetrics[] }>(id, "host.metrics", { history: minutes }, METRICS_REQUEST_TIMEOUT_MS);
          return { id, history };
        } catch (error) {
          return { id, history: [], error: error instanceof Error ? error.message : String(error) };
        }
      }));
  }

  async create(input: WorkerInput): Promise<WorkerView> {
    const workers = await this.#read();
    if (workers.length >= MAX_WORKERS) throw new WorkerInputError(`HUI holds at most ${MAX_WORKERS} workers.`);
    const now = new Date().toISOString();
    const worker: WorkerConfig = { id: randomUUID(), ...normalizeInput(input), createdAt: now, updatedAt: now };
    await writeWorkers([...workers, worker]);
    this.#changed();
    return this.#view(worker);
  }

  async update(id: string, input: Partial<WorkerInput>): Promise<WorkerView> {
    const workers = await this.#read();
    const existing = workers.find((item) => item.id === id);
    if (!existing) throw new WorkerNotFoundError("That worker no longer exists.");
    const worker = { ...existing, ...normalizeInput(input, existing), updatedAt: new Date().toISOString() };
    await writeWorkers(workers.map((item) => item.id === id ? worker : item));
    // A new command applies to the next connection.
    if (worker.command.join("\0") !== existing.command.join("\0")) this.disconnect(id);
    this.#changed();
    return this.#view(worker);
  }

  async remove(id: string): Promise<void> {
    const workers = await this.#read();
    if (!workers.some((item) => item.id === id)) throw new WorkerNotFoundError("That worker no longer exists.");
    this.disconnect(id);
    await writeWorkers(workers.filter((item) => item.id !== id));
    // A removed worker's mirrored cookies do not outlive it.
    await browserMirror.forget(id).catch(() => undefined);
    this.#status.delete(id);
    this.#changed();
    for (const listener of this.#removedListeners) listener(id);
  }

  /** The live connection, opening (and if needed installing) it first. */
  connect(id: string): Promise<WorkerConnection> {
    this.#disconnectedByUser.delete(id);
    const current = this.#connections.get(id);
    if (current && !current.closed) return Promise.resolve(current);
    const pending = this.#connecting.get(id);
    if (pending) return pending;
    const generation = this.#generation.get(id) ?? 0;
    const attempt = (async () => {
      const worker = await this.get(id);
      this.#status.set(id, { state: "connecting", phase: "Connecting" });
      this.#changed();
      const connection = new WorkerConnection(worker, (phase) => {
        this.#status.set(id, { state: "connecting", phase });
        this.#changed();
      }, {
        served: () => this.#served.entries(),
        onHostFrame: (frame) => { for (const listener of this.#hostFrameListeners) listener(id, frame); },
      });
      try {
        await connection.open();
        if (connection.closed) throw new BootstrapError("The connection closed while connecting.");
      } catch (error) {
        connection.close();
        const output = error instanceof BootstrapError && error.output.trim() ? ` ${error.output.trim().split("\n").slice(-3).join(" ")}` : "";
        this.#status.set(id, { state: "error", error: `${error instanceof Error ? error.message : String(error)}${output}`.slice(0, 2000) });
        this.#changed();
        // A remote that refused both shells keeps the POSIX error in its row, which is the attempt that says what the
        // connect command did; the PowerShell attempt's own cause would be lost there, so Logs keeps it.
        if (error instanceof BootstrapError && error.attempts) {
          recordDiagnosticEvent({
            area: "runtime", level: "warning", action: "worker_shell_failed",
            summary: `${worker.name} refused the POSIX shell and PowerShell too, so HUI could not detect a shell there`,
            detail: error.attempts,
          });
        }
        throw error;
      }
      if ((this.#generation.get(id) ?? 0) !== generation) {
        connection.close();
        throw new Error(`${worker.name} was disconnected while connecting.`);
      }
      const openedAt = Date.now();
      this.#connections.set(id, connection);
      this.#status.set(id, { state: "connected" });
      this.#reconnect.delete(id);
      connection.onClose(() => { for (const listener of this.#closedListeners) listener(id); });
      connection.onClose((reason) => {
        if (this.#connections.get(id) !== connection) return;
        this.#connections.delete(id);
        this.#status.set(id, { state: "error", error: reason });
        this.#changed();
        // Interrupted sessions come back on their own once the remote is
        // reachable; a connection that dies right away keeps backing off.
        const attempt = Date.now() - openedAt < 60_000 ? (this.#attempts.get(id) ?? 0) + 1 : 0;
        if (connection.lostSessions) this.#scheduleReconnect(id, attempt);
      });
      this.#changed();
      for (const listener of this.#connectedListeners) listener(id);
      return connection;
    })().finally(() => this.#connecting.delete(id));
    this.#connecting.set(id, attempt);
    return attempt;
  }

  /** Retries a connection whose loss interrupted sessions, backing off. */
  #scheduleReconnect(id: string, attempt = 0): void {
    if (this.#stopped || this.#reconnect.has(id)) return;
    // A disconnect or removal in the meantime cancels the retries.
    const generation = this.#generation.get(id) ?? 0;
    const current = () => !this.#stopped && (this.#generation.get(id) ?? 0) === generation;
    this.#attempts.set(id, attempt);
    const timer = setTimeout(() => {
      this.#reconnect.delete(id);
      if (!current()) return;
      this.connect(id).catch((error: unknown) => {
        if (!current()) return;
        if (error instanceof WorkerNotFoundError) this.#notifyStopped(id);
        else this.#scheduleReconnect(id, attempt + 1);
      });
    }, RECONNECT_MS[Math.min(attempt, RECONNECT_MS.length - 1)]);
    timer.unref();
    this.#reconnect.set(id, { timer, attempt });
  }

  /** `byUser`: it stays disconnected until the user connects it again. */
  disconnect(id: string, byUser = false): void {
    if (byUser) this.#disconnectedByUser.add(id);
    this.#generation.set(id, (this.#generation.get(id) ?? 0) + 1);
    const timer = this.#reconnect.get(id);
    if (timer) clearTimeout(timer.timer);
    this.#reconnect.delete(id);
    const connection = this.#connections.get(id);
    this.#connections.delete(id);
    connection?.close();
    this.#status.set(id, { state: "disconnected" });
    this.#notifyStopped(id);
  }

  #notifyStopped(id: string): void {
    for (const listener of this.#stoppedListeners) listener(id);
  }

  /** Gateway shutdown: remote sessions keep running and are reattached later. */
  disconnectAll(): void {
    this.#stopped = true;
    for (const id of [...this.#connections.keys(), ...this.#reconnect.keys()]) this.disconnect(id);
  }

  async sync(id: string): Promise<WorkerView> {
    const connection = await this.connect(id);
    await connection.syncNow();
    this.#changed();
    return this.#view(connection.worker);
  }

  /** Starts (or reattaches to) one HUI session's runtime on the worker. */
  async startSession(id: string, key: string, tool: string, options: { cwd: string; sessionFile?: string; model?: string; thinking?: string; title?: string; botSkills?: string }, sink: RemoteSessionSink): Promise<RemoteSessionLink> {
    // An unreachable (or removed) worker says nothing about the session, which
    // may well be running there.
    const unreachable = (error: unknown) => new RuntimeUnreachableError(error instanceof Error ? error.message : String(error), this.#reconnect.has(id));
    if (this.#disconnectedByUser.has(id)) throw unreachable(`Disconnected from ${this.nameOf(id) ?? "the worker"}.`);
    const connection = await this.connect(id).catch((error: unknown) => { throw unreachable(error); });
    // Reported in Settings; never a reason to refuse a running session.
    await connection.ensureSynced().catch(() => undefined);
    return connection.startSession(key, tool, options, sink).catch((error: unknown) => { throw connection.closed ? unreachable(error) : error; });
  }

  /** Deleted sessions: stop their remote processes, attached or not. */
  async forget(id: string, keys: readonly string[]): Promise<void> {
    const connection = this.#connections.get(id);
    if (connection && !connection.closed && keys.length) await connection.request("forget", { keys: [...keys] });
  }

  /** Folder completion on the worker; empty while the user keeps it disconnected. */
  async directories(id: string, query: string): Promise<string[]> {
    if (this.#disconnectedByUser.has(id)) return [];
    const connection = await this.connect(id);
    return (await connection.request<{ directories: string[] }>("directories", { q: query })).directories;
  }

  /** The Git checkout of a folder on that machine, for New Session's picker. Never connects. */
  gitCheckout(id: string, cwd: string): Promise<GitCheckoutInfo> {
    return this.hostRequest<{ checkout: GitCheckoutInfo }>(id, "git.checkout", { cwd }).then((result) => result.checkout);
  }

  /** Switches that machine's checkout before a Branch session starts. */
  async checkoutRef(id: string, cwd: string, ref: string): Promise<void> {
    await this.hostRequest(id, "git.checkout-ref", { cwd, ref }, GIT_REQUEST_TIMEOUT_MS);
  }

  /** Creates a session's worktree there, relaying its Git progress to `onProgress`, and hands back a rollback that
   * removes it there too, so the caller never needs its paths. */
  async createWorktree(id: string, options: {
    sourceDirectory: string;
    title: string;
    branchName?: string;
    baseRef?: string;
    branchPrefix: string;
    onProgress?: (progress: WorktreeProgress) => void;
  }): Promise<{ cwd: string; branch: string; rollback: () => Promise<void> }> {
    const token = randomUUID();
    const stop = options.onProgress
      ? this.onHostFrame((workerId, frame) => {
          if (workerId !== id || frame.t !== "git.progress" || frame["token"] !== token) return;
          options.onProgress?.(frame["progress"] as WorktreeProgress);
        })
      : undefined;
    const created = await this.hostRequest<{ cwd: string; path: string; branch: string }>(id, "git.worktree.add", {
      token,
      cwd: options.sourceDirectory,
      title: options.title,
      ...(options.branchName ? { branchName: options.branchName } : {}),
      ...(options.baseRef ? { baseRef: options.baseRef } : {}),
      branchPrefix: options.branchPrefix,
    }, GIT_REQUEST_TIMEOUT_MS).finally(() => stop?.());
    return {
      cwd: created.cwd,
      branch: created.branch,
      rollback: () => this.hostRequest(id, "git.worktree.remove", {
        repository: options.sourceDirectory,
        path: created.path,
        branch: created.branch,
      }, GIT_REQUEST_TIMEOUT_MS).then(() => undefined),
    };
  }

  /** Never connects: a worker without a live connection fails at once. */
  async searchTranscripts(id: string, sessionFiles: readonly string[], query: string, signal?: AbortSignal): Promise<TranscriptHit[]> {
    const connection = this.#connections.get(id);
    if (!connection || connection.closed) throw new WorkerOfflineError("HUI is not connected to it.");
    return (await connection.request<{ hits: TranscriptHit[] }>("sessions.search", { sessionFiles: [...sessionFiles], q: query }, 60_000, signal)).hits;
  }

  async putFile(id: string, name: string, data: Buffer): Promise<string> {
    const connection = await this.connect(id);
    return (await connection.request<{ path: string }>("put-file", { name, data: data.toString("base64") }, 300_000)).path;
  }
}

export const workers = new WorkerService();
