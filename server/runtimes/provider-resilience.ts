/**
 * Shared upstream provider resilience for Pi Durable sessions: classifies pre-output failures (rate limits,
 * quota/subscription exhaustion, upstream AI gateway / proxy disconnects), coordinates per-provider cooldowns and
 * capped-10-minute reconnect probes across every session in the gateway, wakes all paused sessions as soon as any
 * call to a disconnected provider succeeds, and drives automatic sticky model fallback for background sessions while
 * surfacing prompt-free pause/recovery state for interactive ones.
 */
import { findPackageJSON } from "node:module";
import { pathToFileURL } from "node:url";
import type { AssistantMessage, Context as PiContext, Model, Api } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { RuntimeRecovery } from "../api/session-events.ts";

type Stream = ReturnType<ModelRuntime["streamSimple"]>;
type StreamArgs = Parameters<ModelRuntime["streamSimple"]>;
type Event = Stream extends AsyncIterable<infer E> ? E : never;

const piAiPackage = findPackageJSON("@earendil-works/pi-ai", import.meta.resolve("@earendil-works/pi-coding-agent"))!;
const { AssistantMessageEventStream } = await import(new URL("./dist/utils/event-stream.js", pathToFileURL(piAiPackage)).href) as {
  AssistantMessageEventStream: new () => Stream;
};

export type FailureKind = "rate_limit" | "quota" | "gateway_disconnected" | "other";

export type ClassifiedFailure = {
  kind: FailureKind;
  retryAt?: number;
  detail: string;
};

export type ResilienceTuning = {
  rateLimitStage1MaxMs?: number;
  rateLimitBackoffMs?: readonly number[];
  gatewayBlipRetryMs?: number;
  gatewayProbeBackoffMs?: readonly number[];
  slowRateLimitProbeMs?: number;
  quotaDefaultCooldownMs?: number;
  staggerResumeMs?: number;
  jitter?: (ms: number) => number;
  now?: () => number;
  probeUrl?: (url: string, signal: AbortSignal) => Promise<boolean>;
};

export type FallbackCandidate = {
  provider: string;
  id: string;
  name?: string;
  contextWindow?: number;
};

export type ProviderResilienceHost = {
  sessionOf?: (signal: AbortSignal | undefined) => string | undefined;
  isBackgroundSession?: (sessionId: string) => Promise<boolean> | boolean;
  readFallbackModels?: () => Promise<{ primary: string; fallbacks: readonly string[] }>;
  listCatalogModels?: () => Promise<readonly FallbackCandidate[]> | readonly FallbackCandidate[];
  lookupQuotaReset?: (provider: string) => Promise<number | undefined>;
  resolveModel?: (provider: string, id: string) => Model<Api> | undefined;
  onSessionRecovery?: (sessionId: string, recovery: RuntimeRecovery | null) => void;
  onResumeSession?: (sessionId: string) => Promise<void>;
  onAutoFallback?: (sessionId: string, model: { provider: string; id: string; ref: string; fromRef: string; reason: string }) => Promise<void>;
  onDiagnostic?: (entry: { level: "info" | "warning" | "error"; action: string; summary: string; detail?: string; sessionId?: string }) => void;
};

const CERTIFICATE_PATTERN =
  /(?:ERR_CERT_|ERR_TLS_CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|CERT_SIGNATURE_FAILURE|CERT_REVOKED|HOSTNAME_MISMATCH|UNKNOWN_CA|certificate verify failed|self[ -]signed certificate)/i;

const QUOTA_PATTERN = new RegExp([
  "GoUsageLimitError",
  "FreeUsageLimitError",
  "Monthly usage limit reached",
  "available balance",
  "insufficient_quota",
  "out of budget",
  "quota.?exceeded",
  "usage_limit_reached",
  "usage limit (?:reached|exceeded)",
  "credits? (?:exhausted|depleted|exceeded)",
  "billing",
  "subscription_sharing_usage_limit_exceeded",
  "subscription_sharing_workplace_individual_usage_limit_exceeded",
  '"code"\\s*:\\s*"?1308(?![0-9])',
  "all provider accounts are waiting for their quota to reset",
  "subscription\\b.*\\b(?:ended|expired|cancelled|canceled|inactive)",
  "plan\\b.*\\b(?:limit|exhausted|expired)",
].join("|"), "i");

const SUBSCRIPTION_FORBIDDEN_PATTERN = /\b(?:subscription|quota|billing|plan|credit|usage limit|workspace has ended)\b/i;

const GATEWAY_DISCONNECTED_PATTERN = new RegExp([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ENETDOWN",
  "ETIMEDOUT",
  "EPIPE",
  "fetch failed",
  "other side closed",
  "socket hang up",
  "socket connection was closed",
  "upstream.?connect",
  "reset before headers",
  "unable to forward upstream",
  "upstream.?request.?failed",
  "upstream_stream_read_error",
  "stream disconnected before completion",
  "stream was interrupted",
  "stream ended before message_stop",
  "stream ended before a terminal response event",
  "ended without",
  "http2 request did not get a response",
  "http/?2 stream failed",
  "pending stream has been canceled",
  "connection.?error",
  "connection.?refused",
  "connection.?lost",
  "network.?error",
  "websocket.?closed",
  "websocket.?error",
  "request to \\S+ failed",
  "bad gateway",
  "gateway timeout",
  "timed? out",
  "timeout",
  "(?<![a-z0-9])(?:502|504|520|522|523|524)(?![a-z0-9])",
].join("|"), "i");

const RATE_LIMIT_PATTERN = new RegExp([
  "rate.?limit",
  "too many requests",
  "overloaded",
  "server_busy",
  "servers are currently busy",
  "currently experiencing high demand",
  "model is at capacity",
  "ResourceExhausted",
  "service.?(?:is.?)?(?:temporarily.?)?unavailable",
  "retry delay",
  "(?<![a-z0-9])(?:429|503|529)(?![a-z0-9])",
].join("|"), "i");

const DEFAULT_RATE_LIMIT_STAGE1_MAX_MS = 10 * 60_000;
const DEFAULT_RATE_LIMIT_BACKOFF_MS = [5_000, 10_000, 20_000, 40_000, 60_000] as const;
const DEFAULT_GATEWAY_BLIP_RETRY_MS = 1_500;
const DEFAULT_GATEWAY_PROBE_BACKOFF_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000] as const;
const DEFAULT_SLOW_RATE_LIMIT_PROBE_MS = 5 * 60_000;
const DEFAULT_QUOTA_COOLDOWN_MS = 15 * 60_000;
const DEFAULT_STAGGER_RESUME_MS = 300;
const PROBE_TIMEOUT_MS = 5_000;
const MAX_RETRY_AFTER_MS = 24 * 60 * 60_000;

/** Parses provider retry headers (`retry-after-ms`, `retry-after`, `*-reset*`) and common wait hints in error text. */
export function parseRetryAt(headers: Readonly<Record<string, string>> = {}, now = Date.now(), message = ""): number | undefined {
  const clamp = (at: number) => (Number.isFinite(at) && at > now && at - now <= MAX_RETRY_AFTER_MS ? Math.ceil(at) : undefined);
  const msHeader = Number(headers["retry-after-ms"]);
  if (Number.isFinite(msHeader) && msHeader > 0) return clamp(now + msHeader);

  const retryAfter = headers["retry-after"];
  if (retryAfter !== undefined && retryAfter.trim()) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) return clamp(now + seconds * 1_000);
    const parsedDate = Date.parse(retryAfter);
    if (Number.isFinite(parsedDate)) {
      const result = clamp(parsedDate);
      if (result) return result;
    }
  }

  for (const key of ["anthropic-ratelimit-requests-reset", "anthropic-ratelimit-tokens-reset", "x-ratelimit-reset-requests", "x-ratelimit-reset-tokens", "x-ratelimit-reset"]) {
    const raw = headers[key]?.trim();
    if (!raw) continue;
    const duration = parseDurationText(raw);
    if (duration !== undefined) {
      const result = clamp(now + duration);
      if (result) return result;
    }
    const epoch = Number(raw);
    if (Number.isFinite(epoch) && epoch > 1_000_000_000) {
      const result = clamp(epoch > 1e12 ? epoch : epoch * 1_000);
      if (result) return result;
    }
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) {
      const result = clamp(parsed);
      if (result) return result;
    }
  }

  const fromText = parseWaitHintFromMessage(message, now);
  return fromText !== undefined ? clamp(fromText) : undefined;
}

function parseDurationText(text: string): number | undefined {
  const match = /^(?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+(?:\.\d+)?)s)?(?:(\d+)ms)?$/i.exec(text);
  if (!match || !text) return undefined;
  const ms = (Number(match[1] ?? 0) * 3_600_000) + (Number(match[2] ?? 0) * 60_000) + (Number(match[3] ?? 0) * 1_000) + Number(match[4] ?? 0);
  return ms > 0 ? ms : undefined;
}

function parseWaitHintFromMessage(message: string, now: number): number | undefined {
  const hoursMinutes = /(?:try again|retry|resets?) in ~?(\d+)\s*h(?:ours?)?(?:\s*(\d+)\s*m(?:in(?:utes?)?)?)?/i.exec(message);
  if (hoursMinutes) return now + (Number(hoursMinutes[1]) * 60 + Number(hoursMinutes[2] ?? 0)) * 60_000;
  const minutes = /(?:try again|retry|resets?) in ~?(\d+)\s*m(?:in(?:utes?)?)?/i.exec(message);
  if (minutes) return now + Math.max(1, Number(minutes[1])) * 60_000;
  const seconds = /(?:try again|retry|resets?) in ~?(\d+)\s*s(?:ec(?:onds?)?)?/i.exec(message);
  if (seconds) return now + Math.max(1, Number(seconds[1])) * 1_000;
  const iso = /(?:resets? at|try again at)\s+(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)/i.exec(message);
  if (iso?.[1]) {
    const parsed = Date.parse(iso[1]);
    if (Number.isFinite(parsed) && parsed > now) return parsed;
  }
  return undefined;
}

/** Classifies a failed pre-output provider response into one actionable failure kind. */
export function classifyProviderFailure(input: {
  status?: number;
  headers?: Readonly<Record<string, string>>;
  message: string;
  now?: number;
}): ClassifiedFailure {
  const now = input.now ?? Date.now();
  const detail = input.message.trim() || (input.status ? `HTTP ${input.status}` : "Provider request failed");
  if (CERTIFICATE_PATTERN.test(detail)) return { kind: "other", detail };

  const retryAt = parseRetryAt(input.headers ?? {}, now, detail);
  if (
    input.status === 402 ||
    (input.status === 403 && SUBSCRIPTION_FORBIDDEN_PATTERN.test(detail)) ||
    QUOTA_PATTERN.test(detail)
  ) {
    return { kind: "quota", ...(retryAt ? { retryAt } : {}), detail };
  }

  if (
    (input.status !== undefined && (input.status === 502 || input.status === 504 || input.status === 520 || input.status === 522 || input.status === 523 || input.status === 524)) ||
    GATEWAY_DISCONNECTED_PATTERN.test(detail)
  ) {
    return { kind: "gateway_disconnected", ...(retryAt ? { retryAt } : {}), detail };
  }

  if (
    input.status === 429 ||
    input.status === 503 ||
    input.status === 529 ||
    RATE_LIMIT_PATTERN.test(detail)
  ) {
    return { kind: "rate_limit", ...(retryAt ? { retryAt } : {}), detail };
  }

  return { kind: "other", detail };
}

function estimateContextTokens(context: PiContext): number {
  let chars = context.systemPrompt?.length ?? 0;
  for (const message of context.messages) {
    const content = (message as { content?: unknown }).content;
    if (typeof content === "string") chars += content.length;
    else if (Array.isArray(content)) {
      for (const block of content) {
        if (block && typeof block === "object" && "text" in block && typeof block.text === "string") chars += block.text.length;
      }
    }
  }
  return Math.ceil(chars / 4);
}

function abortedMessage(model: Model<Api>, now: number): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "aborted",
    timestamp: now,
  };
}

function defaultJitter(ms: number): number {
  return Math.max(100, Math.round(ms * (0.85 + Math.random() * 0.3)));
}

async function defaultProbeUrl(url: string, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(url, { method: "HEAD", signal });
    return response.status !== 502 && response.status !== 504 && response.status !== 520 && response.status !== 522 && response.status !== 523 && response.status !== 524;
  } catch {
    return false;
  }
}

type ProviderProbeState = {
  kind: "gateway_disconnected" | "rate_limit";
  provider: string;
  since: number;
  attempt: number;
  nextProbeAt: number;
  baseUrl?: string;
  detail: string;
  timer?: NodeJS.Timeout;
  probing: boolean;
};

type PausedSession = {
  sessionId: string;
  kind: "gateway_disconnected" | "rate_limit" | "quota";
  provider: string;
  model: string;
  detail: string;
  retryAt?: number;
  autoResumeAt?: number;
  autoResumeTimer?: NodeJS.Timeout;
  suggestedFallback?: string;
  pausedAt: number;
};

type ActiveSleep = {
  provider: string;
  wake: () => void;
};

export class ProviderResilience {
  readonly #host: ProviderResilienceHost;
  readonly #stage1MaxMs: number;
  readonly #rateLimitBackoff: readonly number[];
  readonly #blipRetryMs: number;
  readonly #gatewayProbeBackoff: readonly number[];
  readonly #slowRateLimitProbeMs: number;
  readonly #quotaDefaultCooldownMs: number;
  readonly #staggerResumeMs: number;
  readonly #jitter: (ms: number) => number;
  readonly #now: () => number;
  readonly #probeUrl: (url: string, signal: AbortSignal) => Promise<boolean>;

  #rateLimitUntil = new Map<string, number>();
  #quotaCooldowns = new Map<string, { until: number; detail: string }>();
  #probes = new Map<string, ProviderProbeState>();
  #paused = new Map<string, PausedSession>();
  #activeSleeps = new Map<string, ActiveSleep>();
  /** Sessions allowed to bypass a disconnected provider gate because they are the active probe or an explicit user send. */
  #bypassSessions = new Set<string>();
  #probeSessions = new Set<string>();
  #resuming = new Set<string>();
  #staggerTimers = new Set<NodeJS.Timeout>();
  #closed = false;

  constructor(host: ProviderResilienceHost = {}, tuning: ResilienceTuning = {}) {
    this.#host = host;
    this.#stage1MaxMs = tuning.rateLimitStage1MaxMs ?? DEFAULT_RATE_LIMIT_STAGE1_MAX_MS;
    this.#rateLimitBackoff = tuning.rateLimitBackoffMs ?? DEFAULT_RATE_LIMIT_BACKOFF_MS;
    this.#blipRetryMs = tuning.gatewayBlipRetryMs ?? DEFAULT_GATEWAY_BLIP_RETRY_MS;
    this.#gatewayProbeBackoff = tuning.gatewayProbeBackoffMs ?? DEFAULT_GATEWAY_PROBE_BACKOFF_MS;
    this.#slowRateLimitProbeMs = tuning.slowRateLimitProbeMs ?? DEFAULT_SLOW_RATE_LIMIT_PROBE_MS;
    this.#quotaDefaultCooldownMs = tuning.quotaDefaultCooldownMs ?? DEFAULT_QUOTA_COOLDOWN_MS;
    this.#staggerResumeMs = tuning.staggerResumeMs ?? DEFAULT_STAGGER_RESUME_MS;
    this.#jitter = tuning.jitter ?? defaultJitter;
    this.#now = tuning.now ?? (() => Date.now());
    this.#probeUrl = tuning.probeUrl ?? defaultProbeUrl;
  }

  /** Marks an explicit user-initiated action (new prompt or Retry now) so it bypasses any paused provider gate and
   * wakes all other sessions on that provider if it succeeds. */
  markUserAttempt(sessionId: string): void {
    this.#bypassSessions.add(sessionId);
    this.#clearPaused(sessionId, true);
  }

  /** Returns the current paused recovery state for a session, if any. */
  pausedState(sessionId: string): RuntimeRecovery | undefined {
    const entry = this.#paused.get(sessionId);
    return entry ? this.#toRecovery(entry) : undefined;
  }

  /** Whether a provider currently has an active disconnect probe. */
  isProviderDisconnected(provider: string): boolean {
    return this.#probes.get(provider)?.kind === "gateway_disconnected";
  }

  /** Wakes an active Stage-1 rate-limit sleep immediately, or resumes a paused session immediately as a user bypass. */
  async retryNow(sessionId: string): Promise<void> {
    const active = this.#activeSleeps.get(sessionId);
    if (active) {
      this.#rateLimitUntil.delete(active.provider);
      active.wake();
      return;
    }
    const paused = this.#paused.get(sessionId);
    if (paused) {
      this.#quotaCooldowns.delete(paused.model);
      this.#rateLimitUntil.delete(paused.provider);
      this.#clearPaused(sessionId, true);
    }
    this.#bypassSessions.add(sessionId);
    try {
      await this.#host.onResumeSession?.(sessionId);
    } catch (error) {
      this.#bypassSessions.delete(sessionId);
      throw error;
    }
  }

  /** Schedules a prompt-free automatic resume at `at` (defaults to the paused entry's reset time). */
  scheduleAutoResume(sessionId: string, at?: number): RuntimeRecovery | undefined {
    const entry = this.#paused.get(sessionId);
    if (!entry) return undefined;
    const target = at ?? entry.retryAt;
    if (!target || !Number.isFinite(target)) throw new Error("No reset time is available to schedule auto-resume.");
    if (entry.autoResumeTimer) clearTimeout(entry.autoResumeTimer);
    const delay = Math.max(0, target - this.#now());
    entry.autoResumeAt = target;
    entry.autoResumeTimer = setTimeout(() => {
      entry.autoResumeTimer = undefined;
      entry.autoResumeAt = undefined;
      if (this.#closed || this.#paused.get(sessionId) !== entry) return;
      void this.retryNow(sessionId).catch(() => {});
    }, delay);
    entry.autoResumeTimer.unref?.();
    const recovery = this.#toRecovery(entry);
    this.#host.onSessionRecovery?.(sessionId, recovery);
    return recovery;
  }

  /** Cancels a scheduled auto-resume while keeping the session paused. */
  cancelAutoResume(sessionId: string): RuntimeRecovery | undefined {
    const entry = this.#paused.get(sessionId);
    if (!entry) return undefined;
    if (entry.autoResumeTimer) clearTimeout(entry.autoResumeTimer);
    entry.autoResumeTimer = undefined;
    entry.autoResumeAt = undefined;
    const recovery = this.#toRecovery(entry);
    this.#host.onSessionRecovery?.(sessionId, recovery);
    return recovery;
  }

  /** Stops waiting for a session and tears down any provider probe that no longer has waiters. */
  dismiss(sessionId: string): void {
    this.#bypassSessions.delete(sessionId);
    this.#probeSessions.delete(sessionId);
    this.#clearPaused(sessionId, true);
  }

  /** Called when a session manually switched models or started fresh work. */
  clearSession(sessionId: string): void {
    this.#bypassSessions.delete(sessionId);
    this.#probeSessions.delete(sessionId);
    this.#clearPaused(sessionId, true);
  }

  /** Re-enables scheduling when a Durable host reopens after an in-process restart (`stopBackend`/`startBackend`). */
  reopen(): void {
    this.#closed = false;
  }

  /** Cancels every active timer on gateway shutdown. */
  close(): void {
    this.#closed = true;
    for (const probe of this.#probes.values()) if (probe.timer) clearTimeout(probe.timer);
    this.#probes.clear();
    for (const paused of this.#paused.values()) if (paused.autoResumeTimer) clearTimeout(paused.autoResumeTimer);
    this.#paused.clear();
    for (const timer of this.#staggerTimers) clearTimeout(timer);
    this.#staggerTimers.clear();
    this.#activeSleeps.clear();
  }

  /** Wraps `ModelRuntime.streamSimple` / `stream` so every Durable model request participates in shared resilience. */
  wrapStream(original: ModelRuntime["streamSimple"]): ModelRuntime["streamSimple"] {
    return (initialModel, context, options) => {
      const output = new AssistantMessageEventStream();
      void this.#runStream(original, initialModel, context, options, output).catch((error: unknown) => {
        const now = this.#now();
        output.push({
          type: "error",
          reason: options?.signal?.aborted ? "aborted" : "error",
          error: {
            role: "assistant",
            content: [],
            api: initialModel.api,
            provider: initialModel.provider,
            model: initialModel.id,
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: options?.signal?.aborted ? "aborted" : "error",
            timestamp: now,
            errorMessage: error instanceof Error ? error.message : "Provider request failed.",
          },
        });
      }).finally(() => output.end());
      return output;
    };
  }

  async #runStream(
    original: ModelRuntime["streamSimple"],
    initialModel: Model<Api>,
    context: PiContext,
    options: StreamArgs[2],
    output: Stream,
  ): Promise<void> {
    const sessionId = this.#host.sessionOf?.(options?.signal);
    const isProbe = sessionId !== undefined && this.#probeSessions.delete(sessionId);
    const isUserBypass = sessionId !== undefined && this.#bypassSessions.delete(sessionId);
    const isBackground = sessionId !== undefined ? Boolean(await this.#host.isBackgroundSession?.(sessionId)) : false;

    let model = initialModel;
    const triedModels = new Set<string>([`${model.provider}/${model.id}`]);
    const startedAt = this.#now();
    let rateLimitAttempt = 0;
    let blipRetried = false;

    for (;;) {
      options?.signal?.throwIfAborted();
      const ref = `${model.provider}/${model.id}`;

      // If this provider is already known to be disconnected and this is neither the active probe nor a manual user
      // attempt, pause immediately instead of hammering the dead upstream gateway.
      const existingProbe = this.#probes.get(model.provider);
      if (existingProbe?.kind === "gateway_disconnected" && !isProbe && !isUserBypass && sessionId) {
        this.#pauseSession({
          sessionId,
          kind: "gateway_disconnected",
          provider: model.provider,
          model: ref,
          detail: existingProbe.detail,
          retryAt: existingProbe.nextProbeAt,
        });
        output.push({ type: "error", reason: "aborted", error: abortedMessage(model, this.#now()) });
        return;
      }

      // Honor any shared provider rate-limit cooldown before sending.
      const cooldownUntil = this.#rateLimitUntil.get(model.provider) ?? 0;
      if (cooldownUntil > this.#now() && !isUserBypass && !isProbe) {
        const waitMs = cooldownUntil - this.#now();
        if (waitMs <= this.#stage1MaxMs && this.#now() - startedAt + waitMs <= this.#stage1MaxMs) {
          if (sessionId) {
            this.#host.onSessionRecovery?.(sessionId, {
              kind: "rate_limit",
              phase: "retrying",
              provider: model.provider,
              model: ref,
              attempt: Math.max(1, rateLimitAttempt),
              retryAt: cooldownUntil,
              message: `Rate limited on ${model.provider}`,
            });
          }
          const woke = await this.#sleepInterruptible(waitMs, options?.signal, sessionId, model.provider);
          if (woke === "aborted") {
            if (sessionId) this.#host.onSessionRecovery?.(sessionId, null);
            output.push({ type: "error", reason: "aborted", error: abortedMessage(model, this.#now()) });
            return;
          }
        }
      }

      let status: number | undefined;
      let headers: Record<string, string> = {};
      let emitted = false;
      let healthyMarked = false;
      const buffered: Event[] = [];

      const baseFetch = (options as { fetch?: typeof fetch } | undefined)?.fetch ?? globalThis.fetch;
      const wrappedFetch: typeof fetch = async (input, init) => {
        const response = await baseFetch(input, init);
        status = response.status;
        headers = {};
        response.headers.forEach((value, key) => { headers[key.toLowerCase()] = value; });
        if (response.status >= 200 && response.status < 400 && !healthyMarked) {
          healthyMarked = true;
          this.#markProviderHealthy(model.provider, sessionId);
        }
        return response;
      };

      const requestOptions: StreamArgs[2] = {
        ...options,
        fetch: wrappedFetch,
        onResponse: async (response, currentModel) => {
          status = response.status;
          headers = Object.fromEntries(Object.entries(response.headers).map(([k, v]) => [k.toLowerCase(), v]));
          if (response.status >= 200 && response.status < 400 && !healthyMarked) {
            healthyMarked = true;
            this.#markProviderHealthy(model.provider, sessionId);
          }
          await options?.onResponse?.(response, currentModel);
        },
      };

      const stream = original(model, context, requestOptions);
      let failedEvent: Extract<Event, { type: "error" }> | undefined;

      for await (const event of stream) {
        if (event.type === "error") {
          if (emitted || event.reason === "aborted" || options?.signal?.aborted || event.error.content.length > 0) {
            if (sessionId) this.#host.onSessionRecovery?.(sessionId, null);
            output.push(event);
            return;
          }
          failedEvent = event;
          break;
        }
        // Hold only the empty opening start event; once any content/thinking/tool event arrives, never replay.
        if (event.type === "start" && !event.partial.content.length) {
          buffered.push(event);
          continue;
        }
        if (!healthyMarked) {
          healthyMarked = true;
          this.#markProviderHealthy(model.provider, sessionId);
        }
        for (const start of buffered.splice(0)) output.push(start);
        emitted = true;
        output.push(event);
      }

      if (!failedEvent) {
        if (!healthyMarked) this.#markProviderHealthy(model.provider, sessionId);
        return;
      }

      const now = this.#now();
      const classified = classifyProviderFailure({
        status,
        headers,
        message: failedEvent.error.errorMessage ?? "",
        now,
      });

      if (classified.kind === "other") {
        if (sessionId) this.#host.onSessionRecovery?.(sessionId, null);
        output.push(failedEvent);
        return;
      }

      // --- 1. QUOTA / SUBSCRIPTION EXHAUSTED ---
      if (classified.kind === "quota") {
        const quotaReset = classified.retryAt ?? (await this.#host.lookupQuotaReset?.(model.provider).catch(() => undefined));
        const cooldownEnd = quotaReset && quotaReset > now ? quotaReset : now + this.#quotaDefaultCooldownMs;
        this.#quotaCooldowns.set(ref, { until: cooldownEnd, detail: classified.detail });

        const fallback = await this.#selectFallback({
          failedRef: ref,
          tried: triedModels,
          contextTokens: estimateContextTokens(context),
          includePrimary: isBackground,
        });

        if (isBackground && fallback && sessionId) {
          const nextModel = this.#host.resolveModel?.(fallback.provider, fallback.id);
          if (nextModel) {
            const nextRef = `${nextModel.provider}/${nextModel.id}`;
            triedModels.add(nextRef);
            this.#host.onDiagnostic?.({
              level: "warning",
              action: "background_fallback",
              summary: `Switched background session from ${ref} to ${nextRef}`,
              detail: classified.detail,
              sessionId,
            });
            await this.#host.onAutoFallback?.(sessionId, {
              provider: nextModel.provider,
              id: nextModel.id,
              ref: nextRef,
              fromRef: ref,
              reason: classified.detail,
            }).catch(() => {});
            model = nextModel;
            continue;
          }
        }

        if (!isBackground && sessionId) {
          this.#pauseSession({
            sessionId,
            kind: "quota",
            provider: model.provider,
            model: ref,
            detail: classified.detail,
            ...(quotaReset && quotaReset > now ? { retryAt: quotaReset } : {}),
            ...(fallback ? { suggestedFallback: `${fallback.provider}/${fallback.id}` } : {}),
          });
          output.push({ type: "error", reason: "aborted", error: abortedMessage(model, now) });
          return;
        }

        if (sessionId) this.#host.onSessionRecovery?.(sessionId, null);
        output.push(failedEvent);
        return;
      }

      // --- 2. UPSTREAM AI GATEWAY / PROXY DISCONNECTED ---
      if (classified.kind === "gateway_disconnected") {
        // One quick silent retry absorbs a single dropped TCP packet before pausing all sessions on this provider.
        if (!blipRetried && !isProbe && !this.#probes.has(model.provider) && this.#blipRetryMs > 0) {
          blipRetried = true;
          if (sessionId) {
            this.#host.onSessionRecovery?.(sessionId, {
              kind: "gateway_disconnected",
              phase: "retrying",
              provider: model.provider,
              model: ref,
              attempt: 1,
              retryAt: now + this.#blipRetryMs,
              message: `Reconnecting to ${model.provider}`,
              detail: classified.detail,
            });
          }
          const woke = await this.#sleepInterruptible(this.#blipRetryMs, options?.signal, sessionId, model.provider);
          if (woke === "aborted") {
            if (sessionId) this.#host.onSessionRecovery?.(sessionId, null);
            output.push({ type: "error", reason: "aborted", error: abortedMessage(model, this.#now()) });
            return;
          }
          continue;
        }

        if (sessionId) {
          const baseUrl = typeof model.baseUrl === "string" && /^https?:\/\//i.test(model.baseUrl) ? model.baseUrl : undefined;
          const probe = this.#recordProviderDisconnect(model.provider, classified.detail, baseUrl, isProbe);
          const fallback = await this.#selectFallback({
            failedRef: ref,
            tried: triedModels,
            contextTokens: estimateContextTokens(context),
            includePrimary: false,
          });
          this.#pauseSession({
            sessionId,
            kind: "gateway_disconnected",
            provider: model.provider,
            model: ref,
            detail: classified.detail,
            retryAt: probe.nextProbeAt,
            ...(fallback ? { suggestedFallback: `${fallback.provider}/${fallback.id}` } : {}),
          });
          output.push({ type: "error", reason: "aborted", error: abortedMessage(model, now) });
          return;
        }

        output.push(failedEvent);
        return;
      }

      // --- 3. RATE LIMIT / OVERLOADED ---
      rateLimitAttempt += 1;
      const baseDelay = this.#rateLimitBackoff[Math.min(rateLimitAttempt - 1, this.#rateLimitBackoff.length - 1)] ?? 60_000;
      const backoffUntil = now + this.#jitter(baseDelay);
      const nextRetryAt = classified.retryAt && classified.retryAt > backoffUntil ? classified.retryAt : backoffUntil;
      const waitMs = Math.max(0, nextRetryAt - now);
      const elapsedMs = now - startedAt;

      const currentCooldown = this.#rateLimitUntil.get(model.provider) ?? 0;
      if (nextRetryAt > currentCooldown) this.#rateLimitUntil.set(model.provider, nextRetryAt);

      // Background sessions fail over immediately when rate-limited for longer than 60s if another healthy model exists.
      if (isBackground && waitMs > 60_000 && sessionId) {
        const fallback = await this.#selectFallback({
          failedRef: ref,
          tried: triedModels,
          contextTokens: estimateContextTokens(context),
          includePrimary: true,
        });
        if (fallback) {
          const nextModel = this.#host.resolveModel?.(fallback.provider, fallback.id);
          if (nextModel) {
            const nextRef = `${nextModel.provider}/${nextModel.id}`;
            triedModels.add(nextRef);
            await this.#host.onAutoFallback?.(sessionId, {
              provider: nextModel.provider,
              id: nextModel.id,
              ref: nextRef,
              fromRef: ref,
              reason: classified.detail,
            }).catch(() => {});
            model = nextModel;
            rateLimitAttempt = 0;
            continue;
          }
        }
      }

      // Stage 1: active backoff inside the request (up to 10 minutes), zero transcript error spam.
      if (!isProbe && elapsedMs + waitMs <= this.#stage1MaxMs && waitMs <= this.#stage1MaxMs) {
        if (sessionId) {
          this.#host.onSessionRecovery?.(sessionId, {
            kind: "rate_limit",
            phase: "retrying",
            provider: model.provider,
            model: ref,
            attempt: rateLimitAttempt,
            retryAt: nextRetryAt,
            message: `Rate limited on ${model.provider}`,
            detail: classified.detail,
          });
        }
        const woke = await this.#sleepInterruptible(waitMs, options?.signal, sessionId, model.provider);
        if (woke === "aborted") {
          if (sessionId) this.#host.onSessionRecovery?.(sessionId, null);
          output.push({ type: "error", reason: "aborted", error: abortedMessage(model, this.#now()) });
          return;
        }
        continue;
      }

      // Stage 2: transition cleanly to paused + shared slow probe (exact Retry-After if known, else every 5 min).
      if (sessionId) {
        const probeAt = classified.retryAt && classified.retryAt > now ? classified.retryAt : now + this.#slowRateLimitProbeMs;
        const probe = this.#recordRateLimitSlowProbe(model.provider, classified.detail, probeAt);
        const fallback = await this.#selectFallback({
          failedRef: ref,
          tried: triedModels,
          contextTokens: estimateContextTokens(context),
          includePrimary: false,
        });
        this.#pauseSession({
          sessionId,
          kind: "rate_limit",
          provider: model.provider,
          model: ref,
          detail: classified.detail,
          retryAt: probe.nextProbeAt,
          ...(fallback ? { suggestedFallback: `${fallback.provider}/${fallback.id}` } : {}),
        });
        output.push({ type: "error", reason: "aborted", error: abortedMessage(model, now) });
        return;
      }

      output.push(failedEvent);
      return;
    }
  }

  async #selectFallback(params: {
    failedRef: string;
    tried: ReadonlySet<string>;
    contextTokens: number;
    includePrimary: boolean;
  }): Promise<FallbackCandidate | undefined> {
    const settings = await this.#host.readFallbackModels?.().catch(() => undefined);
    if (!settings) return undefined;
    const refs = [
      ...settings.fallbacks,
      ...(params.includePrimary && settings.primary ? [settings.primary] : []),
    ];
    const catalog = (await this.#host.listCatalogModels?.()) ?? [];
    const byRef = new Map(catalog.map((item) => [`${item.provider}/${item.id}`, item]));
    const now = this.#now();

    for (const ref of refs) {
      if (!ref || ref === params.failedRef || params.tried.has(ref)) continue;
      const slash = ref.indexOf("/");
      if (slash < 1) continue;
      const provider = ref.slice(0, slash);
      const id = ref.slice(slash + 1);
      if (this.#probes.get(provider)?.kind === "gateway_disconnected") continue;
      const cooldown = this.#quotaCooldowns.get(ref);
      if (cooldown && cooldown.until > now) continue;
      const entry = byRef.get(ref);
      if (catalog.length > 0 && !entry) continue;
      if (entry?.contextWindow && params.contextTokens > 0 && entry.contextWindow < params.contextTokens) continue;
      return entry ?? { provider, id };
    }
    return undefined;
  }

  #recordProviderDisconnect(provider: string, detail: string, baseUrl: string | undefined, fromProbe: boolean): ProviderProbeState {
    const now = this.#now();
    const existing = this.#probes.get(provider);
    if (existing && existing.kind === "gateway_disconnected") {
      existing.detail = detail;
      if (baseUrl) existing.baseUrl = baseUrl;
      if (fromProbe || existing.probing) {
        existing.probing = false;
        existing.attempt += 1;
        this.#scheduleProbe(existing);
      }
      return existing;
    }
    if (existing?.timer) clearTimeout(existing.timer);
    const created: ProviderProbeState = {
      kind: "gateway_disconnected",
      provider,
      since: now,
      attempt: 0,
      nextProbeAt: now,
      ...(baseUrl ? { baseUrl } : {}),
      detail,
      probing: false,
    };
    this.#probes.set(provider, created);
    this.#scheduleProbe(created);
    this.#host.onDiagnostic?.({
      level: "warning",
      action: "provider_disconnected",
      summary: `Upstream provider ${provider} disconnected; pausing sessions and probing`,
      detail,
    });
    return created;
  }

  #recordRateLimitSlowProbe(provider: string, detail: string, nextAt: number): ProviderProbeState {
    const now = this.#now();
    const existing = this.#probes.get(provider);
    if (existing?.kind === "gateway_disconnected") return existing;
    if (existing?.timer) clearTimeout(existing.timer);
    const probe: ProviderProbeState = {
      kind: "rate_limit",
      provider,
      since: existing?.since ?? now,
      attempt: (existing?.attempt ?? -1) + 1,
      nextProbeAt: nextAt,
      detail,
      probing: false,
    };
    this.#probes.set(provider, probe);
    this.#scheduleProbeAt(probe, nextAt);
    return probe;
  }

  #scheduleProbe(probe: ProviderProbeState): void {
    const now = this.#now();
    const delay = this.#gatewayProbeBackoff[Math.min(probe.attempt, this.#gatewayProbeBackoff.length - 1)] ?? 600_000;
    this.#scheduleProbeAt(probe, now + delay);
  }

  #scheduleProbeAt(probe: ProviderProbeState, at: number): void {
    if (this.#closed) return;
    if (probe.timer) clearTimeout(probe.timer);
    probe.nextProbeAt = at;
    const delay = Math.max(0, at - this.#now());
    probe.timer = setTimeout(() => {
      probe.timer = undefined;
      void this.#runProbe(probe);
    }, delay);
    probe.timer.unref?.();
    this.#syncProviderWaiters(probe.provider, probe.nextProbeAt);
  }

  async #runProbe(probe: ProviderProbeState): Promise<void> {
    if (this.#closed || this.#probes.get(probe.provider) !== probe) return;
    const waiters = this.#waitersFor(probe.provider, probe.kind);
    if (!waiters.length) {
      this.#probes.delete(probe.provider);
      return;
    }
    probe.probing = true;
    // For disconnected HTTP gateways, test reachability first so an unreachable proxy advances backoff without
    // waking any session.
    if (probe.kind === "gateway_disconnected" && probe.baseUrl) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
      timeout.unref?.();
      const reachable = await this.#probeUrl(probe.baseUrl, controller.signal).catch(() => false);
      clearTimeout(timeout);
      if (this.#closed || this.#probes.get(probe.provider) !== probe) return;
      if (!reachable) {
        probe.probing = false;
        probe.attempt += 1;
        this.#scheduleProbe(probe);
        return;
      }
    }

    // Wake one canary session; if its real model request succeeds, `#markProviderHealthy` wakes the rest.
    const canary = waiters[0]!;
    this.#probeSessions.add(canary.sessionId);
    try {
      await this.#host.onResumeSession?.(canary.sessionId);
    } catch {
      this.#probeSessions.delete(canary.sessionId);
      if (!this.#closed && this.#probes.get(probe.provider) === probe) {
        probe.probing = false;
        probe.attempt += 1;
        if (probe.kind === "gateway_disconnected") this.#scheduleProbe(probe);
        else this.#scheduleProbeAt(probe, this.#now() + this.#slowRateLimitProbeMs);
      }
    }
  }

  #markProviderHealthy(provider: string, triggerSessionId?: string): void {
    this.#rateLimitUntil.delete(provider);
    if (triggerSessionId) {
      this.#clearPaused(triggerSessionId, true);
      this.#host.onSessionRecovery?.(triggerSessionId, null);
    }
    const probe = this.#probes.get(provider);
    const waiters = this.#waitersFor(provider, probe?.kind ?? "gateway_disconnected")
      .filter((entry) => entry.sessionId !== triggerSessionId);
    if (probe) {
      if (probe.timer) clearTimeout(probe.timer);
      this.#probes.delete(provider);
      this.#host.onDiagnostic?.({
        level: "info",
        action: "provider_reconnected",
        summary: `Upstream provider ${provider} reconnected; resuming ${waiters.length} paused session(s)`,
      });
    }
    if (!waiters.length) return;
    waiters.forEach((entry, index) => {
      this.#clearPaused(entry.sessionId, true);
      if (this.#resuming.has(entry.sessionId)) return;
      this.#resuming.add(entry.sessionId);
      const delay = index * this.#staggerResumeMs;
      const resume = () => {
        this.#resuming.delete(entry.sessionId);
        if (this.#closed) return;
        void this.#host.onResumeSession?.(entry.sessionId).catch(() => {});
      };
      if (delay <= 0) resume();
      else {
        const timer = setTimeout(() => {
          this.#staggerTimers.delete(timer);
          resume();
        }, delay);
        timer.unref?.();
        this.#staggerTimers.add(timer);
      }
    });
  }

  #pauseSession(input: Omit<PausedSession, "pausedAt" | "autoResumeAt" | "autoResumeTimer">): void {
    const existing = this.#paused.get(input.sessionId);
    if (existing?.autoResumeTimer) clearTimeout(existing.autoResumeTimer);
    const entry: PausedSession = { ...input, pausedAt: this.#now() };
    this.#paused.set(input.sessionId, entry);
    this.#host.onSessionRecovery?.(input.sessionId, this.#toRecovery(entry));
  }

  #clearPaused(sessionId: string, emitClear: boolean): void {
    const entry = this.#paused.get(sessionId);
    if (!entry) return;
    if (entry.autoResumeTimer) clearTimeout(entry.autoResumeTimer);
    this.#paused.delete(sessionId);
    if (emitClear) this.#host.onSessionRecovery?.(sessionId, null);
    const probe = this.#probes.get(entry.provider);
    if (probe && this.#waitersFor(entry.provider, probe.kind).length === 0) {
      if (probe.timer) clearTimeout(probe.timer);
      this.#probes.delete(entry.provider);
    }
  }

  #syncProviderWaiters(provider: string, nextProbeAt: number): void {
    for (const entry of this.#paused.values()) {
      if (entry.provider !== provider || entry.kind === "quota") continue;
      entry.retryAt = nextProbeAt;
      this.#host.onSessionRecovery?.(entry.sessionId, this.#toRecovery(entry));
    }
  }

  #waitersFor(provider: string, kind: "gateway_disconnected" | "rate_limit"): PausedSession[] {
    return [...this.#paused.values()]
      .filter((entry) => entry.provider === provider && entry.kind === kind)
      .sort((a, b) => a.pausedAt - b.pausedAt);
  }

  #toRecovery(entry: PausedSession): RuntimeRecovery {
    const message = entry.kind === "gateway_disconnected"
      ? `Waiting for ${entry.provider} to reconnect`
      : entry.kind === "quota"
        ? `Quota reached on ${entry.model}`
        : `Rate limited on ${entry.provider}`;
    return {
      kind: entry.kind,
      phase: "paused",
      provider: entry.provider,
      model: entry.model,
      message,
      detail: entry.detail,
      ...(entry.retryAt ? { retryAt: entry.retryAt } : {}),
      ...(entry.autoResumeAt ? { autoResumeAt: entry.autoResumeAt } : {}),
      ...(entry.suggestedFallback ? { suggestedFallback: entry.suggestedFallback } : {}),
    };
  }

  #sleepInterruptible(
    ms: number,
    signal: AbortSignal | undefined,
    sessionId: string | undefined,
    provider: string,
  ): Promise<"elapsed" | "woken" | "aborted"> {
    if (signal?.aborted) return Promise.resolve("aborted");
    if (ms <= 0) return Promise.resolve("elapsed");
    return new Promise((resolve) => {
      let settled = false;
      const finish = (outcome: "elapsed" | "woken" | "aborted") => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (sessionId && this.#activeSleeps.get(sessionId)?.wake === onWake) this.#activeSleeps.delete(sessionId);
        resolve(outcome);
      };
      const onAbort = () => finish("aborted");
      const onWake = () => finish("woken");
      const timer = setTimeout(() => finish("elapsed"), ms);
      timer.unref?.();
      signal?.addEventListener("abort", onAbort, { once: true });
      if (sessionId) this.#activeSleeps.set(sessionId, { provider, wake: onWake });
    });
  }
}
