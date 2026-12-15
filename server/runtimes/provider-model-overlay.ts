/**
 * Metadata overlay for providers whose OpenAI-compatible model list HUI manages itself. A fixed first-party table
 * names the provider and the one https URL HUI reads its model list from (OpenCode Go today); user-defined custom
 * providers are never fetched and redirects are refused. During a catalog pass HUI fetches that list with an account's
 * API key read through HUI's credential store (so a remote worker gets its broker's key) and overlays the provider's
 * display name, context/output limits and cost onto the pi.dev catalog entries that already exist. It never adds or
 * drops a model, never touches PI's callable fields (api, baseUrl, compat, thinkingLevelMap, headers), never calls
 * quota or inference endpoints and never mutates account cooldowns. One overall time budget bounds the whole pass over
 * every account. Any failure is silent to callers (the pi.dev catalog stays) and logs one bounded line naming the
 * provider and reason.
 */
import { stat } from "node:fs/promises";
import type { AnyModel, ModelCost, ModelsStoreEntry } from "@earendil-works/pi-ai";
import { credentialStore, credentialStoreIsBrokered, ProviderAccounts, type Account } from "../pi/provider-accounts.ts";

/** The fixed first-party model-list sources. To add another HUI-managed provider with a known OpenAI-compatible
 * `/models` endpoint, add one row here: only `https:` URLs on the declared origin are accepted, and only this table
 * ever authorizes a stored key to leave the gateway. */
const MANAGED_MODEL_SOURCES: Record<string, { origin: string; url: string }> = {
  "opencode-go": { origin: "https://opencode.ai", url: "https://opencode.ai/inference/go/openai/v1/models" },
};

const OVERLAY_TIMEOUT_MS = 4_000;
const MAX_BODY_BYTES = 128_000;
const MAX_PROVIDER_NAME = 120;
const MAX_LIMIT = 100_000_000;
const UNSAFE_NAME = /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u;

export type ProviderModelCostPatch = Partial<Pick<ModelCost, "input" | "output" | "cacheRead" | "cacheWrite">>;
export type ProviderModelPatch = {
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  cost?: ProviderModelCostPatch;
};
export type ProviderModelOverlay = Map<string, ProviderModelPatch>;
export type ProviderModelOverlayResult =
  | { status: "ok"; overlay: ProviderModelOverlay }
  | { status: "skipped"; reason: "not-connected" | "unsupported" | "cooling-down" }
  | { status: "failed"; reason: string };

/** The fixed source HUI reads a managed provider's model list from, or undefined for any other provider. */
export function managedModelSource(providerId: string): { origin: string; url: string } | undefined {
  return Object.hasOwn(MANAGED_MODEL_SOURCES, providerId) ? MANAGED_MODEL_SOURCES[providerId] : undefined;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function nonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= MAX_LIMIT ? value : undefined;
}

function providerName(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_PROVIDER_NAME
    && value === value.trim() && !UNSAFE_NAME.test(value)
    ? value
    : undefined;
}

function priceOf(value: unknown): number | undefined {
  if (typeof value === "number") return nonNegative(value);
  return nonNegative(record(value)["price"]);
}

/** Provider payloads nest prices under `cost.text` (`input.price`, `output.price`, `input.cache.read`); a flat
 * `input`/`output`/`cacheRead`/`cacheWrite` cost is accepted too, including the `cache_read`/`cache_write` aliases.
 * Only finite numbers >= 0 are kept. */
function providerCostPatch(raw: unknown): ProviderModelCostPatch | undefined {
  const cost = record(raw);
  if (!Object.keys(cost).length) return undefined;
  const text = record(cost["text"]);
  const nested = Object.keys(text).length ? text : undefined;
  const nestedInput = nested ? record(nested["input"]) : {};
  const cache = record(nestedInput["cache"]);
  const patch: ProviderModelCostPatch = {};
  const input = nonNegative(cost["input"]) ?? (nested ? priceOf(nested["input"]) : undefined);
  const output = nonNegative(cost["output"]) ?? (nested ? priceOf(nested["output"]) : undefined);
  const cacheRead = nonNegative(cost["cacheRead"]) ?? nonNegative(cost["cache_read"]) ?? (nested ? priceOf(cache["read"]) : undefined);
  const cacheWrite = nonNegative(cost["cacheWrite"]) ?? nonNegative(cost["cache_write"]) ?? (nested ? priceOf(cache["write"]) : undefined);
  if (input !== undefined) patch.input = input;
  if (output !== undefined) patch.output = output;
  if (cacheRead !== undefined) patch.cacheRead = cacheRead;
  if (cacheWrite !== undefined) patch.cacheWrite = cacheWrite;
  return Object.keys(patch).length ? patch : undefined;
}

function patchFromProviderEntry(raw: unknown): { id: string; patch: ProviderModelPatch } | undefined {
  const entry = record(raw);
  const id = typeof entry["id"] === "string" && entry["id"].length > 0 ? entry["id"] : undefined;
  if (!id) return undefined;
  const patch: ProviderModelPatch = {};
  const name = providerName(entry["name"]);
  if (name !== undefined) patch.name = name;
  const limit = record(entry["limit"]);
  const contextWindow = positiveInteger(limit["context"]);
  if (contextWindow !== undefined) patch.contextWindow = contextWindow;
  const maxTokens = positiveInteger(limit["output"]);
  if (maxTokens !== undefined) patch.maxTokens = maxTokens;
  const cost = providerCostPatch(entry["cost"]);
  if (cost) patch.cost = cost;
  return Object.keys(patch).length ? { id, patch } : undefined;
}

/** A payload without an array `data` holding at least one usable patch is malformed; individual entries missing a
 * field keep pi.dev's value. */
function parseProviderOverlay(payload: unknown): ProviderModelOverlay | undefined {
  const data = record(payload)["data"];
  if (!Array.isArray(data)) return undefined;
  const overlay: ProviderModelOverlay = new Map();
  for (const entry of data) {
    const parsed = patchFromProviderEntry(entry);
    if (parsed) overlay.set(parsed.id, parsed.patch);
  }
  return overlay.size ? overlay : undefined;
}

type Attempt =
  | { ok: true; overlay: ProviderModelOverlay }
  | { ok: false; reason: string; retryable: boolean };

function failureReason(error: unknown): string {
  const name = error && typeof error === "object" && "name" in error ? (error as { name?: unknown }).name : undefined;
  return name === "TimeoutError" || name === "AbortError" ? "timeout" : "network";
}

async function requestOverlay(
  source: { origin: string; url: string },
  key: string,
  fetcher: typeof globalThis.fetch,
  signal: AbortSignal,
): Promise<Attempt> {
  let url: URL;
  try { url = new URL(source.url); } catch { return { ok: false, reason: "invalid-source", retryable: false }; }
  // The stored key goes only to the fixed first-party https origin named in the table, never to a redirect target.
  if (url.protocol !== "https:" || url.origin !== source.origin || url.username || url.password) {
    return { ok: false, reason: "invalid-source", retryable: false };
  }
  let response: Response;
  try {
    response = await fetcher(url.href, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json", "User-Agent": "HUI" },
      redirect: "error",
      signal,
    });
  } catch (error) {
    return { ok: false, reason: signal.aborted ? "timeout" : failureReason(error), retryable: false };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    const status = Number.isInteger(response.status) && response.status >= 100 && response.status <= 599 ? response.status : 0;
    return { ok: false, reason: status ? `http-${status}` : "http-error", retryable: status === 401 || status === 403 || status === 429 };
  }
  let text: string;
  try {
    const reader = response.body?.getReader();
    if (!reader) return { ok: false, reason: "invalid-payload", retryable: false };
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > MAX_BODY_BYTES) return { ok: false, reason: "oversized", retryable: false };
        chunks.push(chunk.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    text = Buffer.concat(chunks).toString("utf8");
  } catch (error) {
    return { ok: false, reason: signal.aborted ? "timeout" : failureReason(error), retryable: false };
  }
  let payload: unknown;
  try { payload = JSON.parse(text); } catch { return { ok: false, reason: "invalid-json", retryable: false }; }
  const overlay = parseProviderOverlay(payload);
  if (!overlay) return { ok: false, reason: "invalid-payload", retryable: false };
  return { ok: true, overlay };
}

/** One bounded diagnostic line per failure, naming only the provider and the fixed status or reason: never a key,
 * a response body or an upstream snippet. Success and a provider that is not connected log nothing. */
export function warnProviderOverlayFailure(providerId: string, reason: string): string {
  const label = /^[a-z0-9][a-z0-9-]{0,80}$/.test(providerId) ? providerId : "provider";
  const bounded = /^[a-z0-9 -]{1,40}$/.test(reason) ? reason : "error";
  console.warn(`[hui] ${label} model catalog overlay skipped: ${bounded}`);
  return bounded;
}

function failed(providerId: string, reason: string): ProviderModelOverlayResult {
  return { status: "failed", reason: warnProviderOverlayFailure(providerId, reason) };
}

const BUDGET_EXCEEDED = Symbol("hui.overlay-budget-exceeded");

/** Races a promise against the pass budget, removing the abort listener when the promise settles first. */
function withinBudget<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | typeof BUDGET_EXCEEDED> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      promise.catch(() => undefined);
      resolve(BUDGET_EXCEEDED);
      return;
    }
    const onAbort = () => {
      signal.removeEventListener("abort", onAbort);
      resolve(BUDGET_EXCEEDED);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
      (error: unknown) => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

async function fileExists(path: string): Promise<boolean> {
  try { await stat(path); return true; } catch { return false; }
}

/** Fetches the managed provider's own model list using its first usable connected account (accounts in priority
 * order, skipping ones cooling down). A provider with no account is not connected and fetches nothing. On 401, 403
 * or 429 the next account is tried, all within one overall budget; other failures stop at once. Never throws and
 * never mutates stored state. */
export async function fetchProviderModels(
  dir: string,
  providerId: string,
  fetcher: typeof globalThis.fetch = globalThis.fetch,
  timeoutMs: number = OVERLAY_TIMEOUT_MS,
): Promise<ProviderModelOverlayResult> {
  const source = managedModelSource(providerId);
  if (!source) return { status: "skipped", reason: "unsupported" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref();
  const signal = controller.signal;
  try {
    const providerAccounts = new ProviderAccounts(dir);
    let accounts: Account[];
    try {
      const peeked = await withinBudget(providerAccounts.peek(providerId), signal);
      if (peeked === BUDGET_EXCEEDED) return failed(providerId, "timeout");
      accounts = peeked;
    } catch {
      return failed(providerId, signal.aborted ? "timeout" : "accounts-unreadable");
    }
    if (!accounts.length) return { status: "skipped", reason: "not-connected" };
    const brokered = credentialStoreIsBrokered();
    let readable = 0;
    let requests = 0;
    let lastFailure: string | undefined;
    let sawCooldown = false;
    for (const account of accounts) {
      if (signal.aborted) return failed(providerId, "timeout");
      const authPath = providerAccounts.authPath(account.id);
      if (!brokered && !(await fileExists(authPath))) continue;
      if (signal.aborted) return failed(providerId, "timeout");
      let key: string | undefined;
      try {
        const credential = await withinBudget(credentialStore(authPath).read(providerId, { signal }), signal);
        if (credential === BUDGET_EXCEEDED) return failed(providerId, "timeout");
        if (credential?.type === "api_key" && typeof credential.key === "string" && credential.key.trim()) key = credential.key;
      } catch {
        key = undefined;
      }
      if (signal.aborted) return failed(providerId, "timeout");
      if (!key) continue;
      readable += 1;
      if (account.cooldownUntil !== undefined && account.cooldownUntil > Date.now()) { sawCooldown = true; continue; }
      if (signal.aborted) return failed(providerId, "timeout");
      requests += 1;
      const attempt = await requestOverlay(source, key, fetcher, signal);
      if (attempt.ok) return { status: "ok", overlay: attempt.overlay };
      if (signal.aborted) return failed(providerId, "timeout");
      if (attempt.retryable) { lastFailure = attempt.reason; continue; }
      return failed(providerId, attempt.reason);
    }
    if (!readable) return failed(providerId, "unreadable credential");
    if (!requests && sawCooldown) return { status: "skipped", reason: "cooling-down" };
    return failed(providerId, lastFailure ?? "unavailable");
  } finally {
    clearTimeout(timer);
  }
}

function sameFields(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && Object.is(a[key], b[key]));
}

/** Applies the overlay to the models a pi.dev catalog entry already holds, matching by exact id. Existing models
 * without a patch, upstream-only ids and every non-model field of the entry are kept as they are; PI's callable
 * fields (api, baseUrl, compat, thinkingLevelMap, headers, ...) are never touched. A provider cost patch drops PI's
 * stale `tiers` so old threshold rates cannot override the provider's pricing, and maxTokens is clamped to a known
 * contextWindow so the persisted entry stays callable. Returns the same entry when nothing actually changes. */
export function overlayCatalogEntry(entry: ModelsStoreEntry, overlay: ProviderModelOverlay): ModelsStoreEntry {
  if (!overlay.size || !entry || !Array.isArray(entry.models)) return entry;
  let changed = false;
  const models = entry.models.map((model) => {
    if (!model || typeof model !== "object") return model;
    const patch = overlay.get(model.id);
    if (!patch) return model;
    const current = model as unknown as Record<string, unknown>;
    const currentCost = model && typeof model.cost === "object" && model.cost ? model.cost as unknown as Record<string, unknown> : {};
    let name = current["name"];
    let contextWindow = current["contextWindow"];
    let maxTokens = current["maxTokens"];
    if (patch.name !== undefined) name = patch.name;
    if (patch.contextWindow !== undefined) contextWindow = patch.contextWindow;
    if (patch.maxTokens !== undefined) maxTokens = patch.maxTokens;
    let cost: Record<string, unknown> | undefined;
    if (patch.cost !== undefined) {
      cost = { ...currentCost, ...patch.cost };
      delete cost["tiers"];
    }
    if (typeof contextWindow === "number" && Number.isFinite(contextWindow) && contextWindow > 0
      && typeof maxTokens === "number" && maxTokens > contextWindow) {
      maxTokens = contextWindow;
    }
    const costChanged = cost !== undefined && !sameFields(cost, currentCost);
    if (name === current["name"] && contextWindow === current["contextWindow"] && maxTokens === current["maxTokens"] && !costChanged) return model;
    changed = true;
    const next: Record<string, unknown> = { ...(model as AnyModel) };
    if (name !== current["name"]) next["name"] = name;
    if (contextWindow !== current["contextWindow"]) next["contextWindow"] = contextWindow;
    if (maxTokens !== current["maxTokens"]) next["maxTokens"] = maxTokens;
    if (costChanged) next["cost"] = cost;
    return next as unknown as AnyModel;
  });
  return changed ? { ...entry, models } : entry;
}
