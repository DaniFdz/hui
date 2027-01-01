/**
 * Voice mode's speech service: `pi-speech` on this machine, run by the gateway from a verified download with its
 * models in HUI's cache folder, or a speech service the operator started elsewhere (`HUI_SPEECH_URL` and
 * `HUI_SPEECH_TOKEN`). Owns the license acceptance record, the status the browser polls (including the voices and
 * languages the server offers), text-to-speech requests, and the token that never leaves the gateway. `pi-speech`
 * is badlogic/pi-roam-voice's server (MIT); its models are Supertonic 3 (OpenRAIL-M) and Parakeet (CC BY 4.0).
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { SPEECH_ACCEPTED_FILE, SPEECH_DIR } from "../paths.ts";
import { OwnProcess, type OwnProgress } from "./own-process.ts";

/** A request the voice routes answer with a 4xx/503 and a sentence for the operator. */
export class SpeechError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status = 500, code = "failed") {
    super(message);
    this.name = "SpeechError";
    this.status = status;
    this.code = code;
  }
}

export type VoiceInfo = { id: string; name: string };
export type VoiceStatus = {
  /** `external` when HUI was pointed at a speech server with HUI_SPEECH_URL; otherwise this machine's own process. */
  where: "local" | "external";
  state: "unset" | "starting" | "downloading" | "ready" | "failed";
  done: number;
  total: number;
  error: string | null;
  licenseAccepted: boolean;
  voices: VoiceInfo[];
  languages: VoiceInfo[];
  defaultVoice: string;
  defaultLanguage: string;
  version: string | null;
};

type Catalog = { voices: VoiceInfo[]; languages: VoiceInfo[]; defaultVoice: string; defaultLanguage: string; version: string | null };

const ANSWER_MS = 10_000;
const PROBE_MS = 2_000;
/** pi-speech's `/speak` accepts at most 2000 characters. */
export const SPEECH_MAX_TEXT = 2_000;

const emptyStatus = (where: VoiceStatus["where"]): VoiceStatus => ({
  where, state: where === "local" ? "unset" : "starting", done: 0, total: 0, error: null,
  licenseAccepted: where === "external", voices: [], languages: [], defaultVoice: "", defaultLanguage: "", version: null,
});

const messageOf = (error: unknown): string => {
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: unknown }).cause;
    return cause instanceof Error ? `${error.message}: ${cause.message}` : error.message;
  }
  return String(error);
};

export type SpeechServiceOptions = {
  folder?: string;
  acceptedFile?: string;
  env?: NodeJS.ProcessEnv;
  log?: (line: string) => void;
  firstRetryMs?: number;
};

export class SpeechService {
  readonly #folder: string;
  readonly #acceptedFile: string;
  readonly #env: NodeJS.ProcessEnv;
  readonly #log: (line: string) => void;
  #own: OwnProcess | undefined;
  #accepted = false;
  #ready = false;
  #started: Promise<void> | undefined;
  #external: { url: string; token: string } | undefined;
  #externalCache: { at: number; value: VoiceStatus } | undefined;
  #externalProbe: Promise<VoiceStatus> | undefined;
  #ownCatalog: Catalog | undefined;
  #ownCatalogFailed: string | undefined;
  #voicesPromise: Promise<Catalog> | undefined;

  constructor(options: SpeechServiceOptions = {}) {
    this.#folder = options.folder ?? SPEECH_DIR;
    this.#acceptedFile = options.acceptedFile ?? (options.folder ? join(options.folder, "accepted.json") : SPEECH_ACCEPTED_FILE);
    this.#env = options.env ?? process.env;
    this.#log = options.log ?? ((line) => process.stderr.write(`[speech] ${line}\n`));
    const url = this.#env["HUI_SPEECH_URL"]?.trim();
    if (url) this.#external = { url: url.replace(/\/+$/u, ""), token: this.#env["HUI_SPEECH_TOKEN"]?.trim() ?? "" };
  }

  /** The speech server's location field the status reports. */
  get where(): VoiceStatus["where"] {
    return this.#external ? "external" : "local";
  }

  /** Reads the acceptance record and starts this machine's server when its models were already accepted. */
  async start(): Promise<void> {
    this.#started ??= (async () => {
      if (this.#external) return;
      this.#accepted = (await readFile(this.#acceptedFile, "utf8").then(() => true, () => false));
      this.#own = new OwnProcess({
        folder: this.#folder,
        ...(this.#env["HUI_SPEECH_BIN"] ? { file: this.#env["HUI_SPEECH_BIN"] } : {}),
        ...(optionsFirstRetry(this.#env) !== undefined ? { firstRetryMs: optionsFirstRetry(this.#env) } : {}),
        log: (line) => this.#log(line),
        onProgress: (progress) => this.#progressed(progress),
      });
      if (this.#accepted) this.#own.want(true);
    })();
    await this.#started;
  }

  #progressed(progress: OwnProgress): void {
    if (progress.phase === "ready") {
      this.#ready = true;
      this.#ownCatalogFailed = undefined;
      void this.#loadOwnCatalog().catch(() => undefined);
    } else if (progress.phase === "failed" || progress.phase === "off") {
      this.#ready = false;
      this.#ownCatalog = undefined;
      this.#voicesPromise = undefined;
      if (progress.phase === "failed") this.#ownCatalogFailed = progress.problem || "the speech server stopped";
    } else {
      this.#ready = false;
      this.#ownCatalog = undefined;
      this.#voicesPromise = undefined;
    }
  }

  async #catalogFrom(base: string, token: string): Promise<Catalog> {
    const headers = { Authorization: `Bearer ${token}` };
    let version: string | null = null;
    try {
      const health = await fetch(`${base}/health`, { signal: AbortSignal.timeout(ANSWER_MS) });
      if (health.ok) {
        const body = (await health.json()) as { server?: unknown; version?: unknown };
        if (typeof body.version === "string") version = body.version;
        if (body.server !== undefined && body.server !== "pi-speech") throw new SpeechError("The speech server is not pi-speech.", 502, "unusable");
      }
    } catch (error) {
      if (error instanceof SpeechError) throw error;
      throw new SpeechError(`The speech server doesn't answer (${messageOf(error)}).`, 503, "unreachable");
    }
    const listed = await fetch(`${base}/voices`, { headers, signal: AbortSignal.timeout(ANSWER_MS) });
    if (listed.status === 401) throw new SpeechError("The speech server refuses the token.", 502, "token");
    if (!listed.ok) throw new SpeechError(`The speech server answered HTTP ${listed.status} for its voices.`, 502, "unreachable");
    const answer = (await listed.json()) as {
      engines?: { voices?: unknown; languages?: unknown }[];
      default?: { voice?: unknown; language?: unknown };
    };
    const engine = Array.isArray(answer.engines) ? answer.engines[0] : undefined;
    const list = (raw: unknown): VoiceInfo[] | undefined => {
      if (!Array.isArray(raw)) return undefined;
      const entries: VoiceInfo[] = [];
      for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const id = (item as { id?: unknown }).id;
        const name = (item as { name?: unknown }).name;
        if (typeof id === "string" && typeof name === "string") entries.push({ id, name });
      }
      return entries.length === raw.length ? entries : undefined;
    };
    const voices = list(engine?.voices);
    const languages = list(engine?.languages);
    if (!voices || !languages || voices.length === 0) throw new SpeechError("The speech server did not describe its voices.", 502, "unusable");
    const defaultVoice = typeof answer.default?.voice === "string" ? answer.default.voice : voices[0]?.id ?? "";
    const defaultLanguage = typeof answer.default?.language === "string" ? answer.default.language : languages[0]?.id ?? "";
    return { voices, languages, defaultVoice, defaultLanguage, version };
  }

  async #loadOwnCatalog(): Promise<Catalog> {
    const address = this.#own?.address;
    if (!address) throw new SpeechError("The speech server is not ready yet.", 503, "not_ready");
    this.#voicesPromise ??= this.#catalogFrom(address.url, address.token).then((catalog) => {
      this.#ownCatalog = catalog;
      this.#ownCatalogFailed = undefined;
      return catalog;
    }, (error: unknown) => {
      this.#voicesPromise = undefined;
      this.#ownCatalogFailed = messageOf(error);
      throw error;
    });
    return this.#voicesPromise;
  }

  /** What this machine's server is doing, with its voices once ready. */
  async #localStatus(): Promise<VoiceStatus> {
    await this.start();
    if (!this.#accepted) return emptyStatus("local");
    const progress = this.#own?.progress;
    if (!progress) return { ...emptyStatus("local"), state: "starting", licenseAccepted: true };
    if (progress.phase === "failed") {
      return {
        ...emptyStatus("local"), state: "failed", licenseAccepted: true,
        done: progress.done, total: progress.total, error: progress.problem || "the speech server failed",
      };
    }
    if (progress.phase === "downloading") {
      return { ...emptyStatus("local"), state: "downloading", licenseAccepted: true, done: progress.done, total: progress.total };
    }
    if (progress.phase !== "ready") return { ...emptyStatus("local"), state: "starting", licenseAccepted: true };
    let catalog: Catalog | undefined = this.#ownCatalog;
    if (!catalog) {
      try {
        catalog = await this.#loadOwnCatalog();
      } catch (error) {
        return { ...emptyStatus("local"), state: "failed", licenseAccepted: true, error: this.#ownCatalogFailed ?? messageOf(error) };
      }
    }
    return {
      where: "local", state: "ready", done: 0, total: 0, error: null, licenseAccepted: true,
      voices: catalog.voices, languages: catalog.languages, defaultVoice: catalog.defaultVoice, defaultLanguage: catalog.defaultLanguage,
      version: catalog.version,
    };
  }

  /** What the external speech server answers now (probed at most every PROBE_MS). */
  async #externalStatus(force = false): Promise<VoiceStatus> {
    const cached = this.#externalCache;
    if (!force && cached && Date.now() - cached.at < PROBE_MS) return cached.value;
    if (!force && this.#externalProbe) return this.#externalProbe;
    const external = this.#external!;
    this.#externalProbe = (async (): Promise<VoiceStatus> => {
      const base: VoiceStatus = { ...emptyStatus("external") };
      try {
        const catalog = await this.#catalogFrom(external.url, external.token);
        const models = await fetch(`${external.url}/models`, {
          headers: { Authorization: `Bearer ${external.token}` }, signal: AbortSignal.timeout(ANSWER_MS),
        });
        if (!models.ok) throw new SpeechError(`The speech server answered HTTP ${models.status} for its models.`, 502, "unreachable");
        const report = (await models.json()) as { state?: unknown; done?: unknown; total?: unknown; error?: unknown };
        const done = typeof report.done === "number" ? report.done : 0;
        const total = typeof report.total === "number" ? report.total : 0;
        if (report.state === "ready") {
          return {
            ...base, state: "ready", licenseAccepted: true, voices: catalog.voices, languages: catalog.languages,
            defaultVoice: catalog.defaultVoice, defaultLanguage: catalog.defaultLanguage, version: catalog.version,
          };
        }
        if (report.state === "downloading") return { ...base, state: "downloading", done, total };
        if (report.state === "failed") {
          return { ...base, state: "failed", done, total, error: typeof report.error === "string" ? report.error : "the download failed" };
        }
        return { ...base, state: "failed", done, total, error: "The speech server has no models yet. Start it with --download." };
      } catch (error) {
        return { ...base, state: "failed", error: messageOf(error) };
      }
    })();
    try {
      const value = await this.#externalProbe;
      this.#externalCache = { at: Date.now(), value };
      return value;
    } finally {
      this.#externalProbe = undefined;
    }
  }

  /** The service's status for the browser and the prompt. */
  async status(force = false): Promise<VoiceStatus> {
    return this.#external ? this.#externalStatus(force) : this.#localStatus();
  }

  /** Records the voices' license acceptance and starts the download (models and executable) on this machine. */
  async download(): Promise<VoiceStatus> {
    if (this.#external) throw new SpeechError("The speech server runs elsewhere; there is nothing to download here.", 409, "external");
    await this.start();
    await mkdir(this.#folder, { recursive: true });
    await writeFile(this.#acceptedFile, `${JSON.stringify({ acceptedAt: new Date().toISOString(), license: "supertonic-3-openrail-m+parakeet-cc-by-4.0" }, null, 2)}\n`, "utf8");
    this.#accepted = true;
    this.#own?.want(true);
    return this.#localStatus();
  }

  /** Stops this machine's server and deletes its downloaded models and the acceptance record. */
  async removeModels(): Promise<VoiceStatus> {
    if (this.#external) throw new SpeechError("The speech server runs elsewhere; its models are not on this machine.", 409, "external");
    await this.start();
    this.#accepted = false;
    this.#ready = false;
    this.#ownCatalog = undefined;
    await rm(this.#acceptedFile, { force: true });
    await this.#own?.removeModels();
    await rm(join(this.#folder, "models"), { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
    return this.#localStatus();
  }

  /** Tries a failed download or a stopped server again now. */
  retry(): void {
    this.#own?.retry();
  }

  /** Why voice mode cannot run right now, in words that say what to do; undefined when it can. */
  async readiness(): Promise<string | undefined> {
    const status = await this.status();
    if (status.state === "ready") return undefined;
    if (status.state === "unset") return "Speech isn't set up yet: accept and download the speech models in Settings → Voice.";
    if (status.state === "downloading") return "Speech is still being set up; try again when the download finishes.";
    if (status.state === "starting") return "Voice mode is starting; try again in a moment.";
    return status.error ?? "Voice mode's speech service failed.";
  }

  /** The address and token for an API call, or a 4xx/503 with what to do when the service is not ready. */
  async #address(): Promise<{ url: string; token: string }> {
    if (this.#external) {
      const status = await this.#externalStatus();
      if (status.state !== "ready") {
        throw new SpeechError(status.error ?? "The speech service is not ready yet.", 503, "not_ready");
      }
      return this.#external;
    }
    await this.start();
    const address = this.#own?.address;
    if (!address) {
      const status = await this.#localStatus();
      if (status.state === "unset") throw new SpeechError("Voice mode isn't set up yet: accept and download the speech models in Settings → Voice.", 409, "unset");
      if (status.state === "downloading") throw new SpeechError("Voice mode is still being set up; try again when the download finishes.", 409, "not_ready");
      if (status.state === "starting") throw new SpeechError("Voice mode is starting; try again in a moment.", 409, "not_ready");
      throw new SpeechError(status.error ?? "Voice mode's speech service failed.", 503, "failed");
    }
    return address;
  }

  /** The speech server's websocket target and token, once it can listen. With `interim`, it opens the voice-room
   * socket, whose microphone side also emits `interim { text, ms }` while an utterance is in progress. */
  async listenTarget(silence: number, interim = false): Promise<{ url: string; token: string; headers?: Record<string, string> }> {
    if (!(silence >= 0.3 && silence <= 2)) throw new SpeechError("The pause before sending must be between 0.3 and 2 seconds.", 400, "input");
    const address = await this.#address();
    const base = address.url.replace(/^http/u, "ws");
    if (!interim) return { url: `${base}/listen?silence=${encodeURIComponent(String(silence))}`, token: address.token };
    const id = randomBytes(12).toString("hex");
    return {
      url: `${base}/room?silence=${encodeURIComponent(String(silence))}`,
      token: address.token,
      headers: {
        "X-Room": `p2-hui-${id}`,
        "X-Participant-Id": `hui-${id}`,
        "X-Participant-Role": "guest",
        "X-Participant-Name": "HUI",
      },
    };
  }

  /** Synthesizes `text` to a WAV file. `voice`, `language` and `speed` follow the operator's settings when given. */
  async speak(input: { text: string; voice?: string; speed?: number; language?: string }): Promise<Buffer> {
    const text = input.text.trim();
    if (!text) throw new SpeechError("There is nothing to say.", 400, "input");
    if (text.length > SPEECH_MAX_TEXT) throw new SpeechError(`A sentence can be at most ${SPEECH_MAX_TEXT} characters.`, 400, "input");
    if (input.voice !== undefined && !/^[A-Za-z0-9_-]{1,64}$/u.test(input.voice)) throw new SpeechError("That voice is not valid.", 400, "input");
    if (input.language !== undefined && !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?$/u.test(input.language)) throw new SpeechError("That language is not valid.", 400, "input");
    if (input.speed !== undefined && !(Number.isFinite(input.speed) && input.speed >= 0.5 && input.speed <= 2)) {
      throw new SpeechError("Speech speed must be between 0.5 and 2.", 400, "input");
    }
    const address = await this.#address();
    const body: Record<string, unknown> = { text };
    if (input.voice) body["voice"] = input.voice;
    if (input.language) body["language"] = input.language;
    if (input.speed !== undefined) body["speed"] = input.speed;
    let response: Response;
    try {
      response = await fetch(`${address.url}/speak`, {
        method: "POST",
        headers: { Authorization: `Bearer ${address.token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120_000),
      });
    } catch (error) {
      throw new SpeechError(`The speech service did not answer: ${messageOf(error)}`, 503, "unreachable");
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      let message = detail;
      try {
        const parsed = JSON.parse(detail) as { error?: unknown };
        if (typeof parsed.error === "string") message = parsed.error;
      } catch { /* plain text */ }
      if (response.status === 503) throw new SpeechError("The speech models are not ready yet.", 503, "not_ready");
      throw new SpeechError(message || `The speech service answered HTTP ${response.status}.`, response.status === 400 ? 400 : 502, "failed");
    }
    if (!response.headers.get("content-type")?.startsWith("audio/")) throw new SpeechError("The speech service did not return audio.", 502, "failed");
    return Buffer.from(await response.arrayBuffer());
  }

  /** Stops this machine's server when the gateway stops. */
  async close(): Promise<void> {
    await this.#own?.close();
    this.#own = undefined;
    this.#started = undefined;
    this.#ready = false;
  }

  /** Whether this machine's process is ready (for diagnostics). */
  get localReady(): boolean {
    return this.#ready;
  }
}

function optionsFirstRetry(env: NodeJS.ProcessEnv): number | undefined {
  const value = Number(env["HUI_SPEECH_RETRY_MS"]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}
