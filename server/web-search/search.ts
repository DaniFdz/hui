/**
 * One `web_search` call: the fan-out over the category's sources, one request per query, fused into one answer, with
 * every source that failed or is being skipped named once and why, in source order, and the whole answer kept for the
 * next identical call.
 *
 * It owns the orchestration and nothing else: the cache lookup, the per-source cooldown check, the pacing, the parallel
 * requests, the call's deadline and what a failure does to an engine's health. What a source asks and how it reads an
 * answer is `adapters.ts`'s, how a request is made and read is `http.ts`'s, when a source is skipped is `breaker.ts`'s,
 * what is worth remembering is `cache.ts`'s, and how hits become one ranked list is `rank.ts`'s. The transport, the
 * clock, the pacing and the limiter are injected, so a test asks its own engines and moves its own time.
 *
 * Two rules make a short answer honest. A source is asked at most once per query in a call, so a source that refuses
 * costs the call one answer and not a retry loop. And an answer is cached only when at least one healthy source spoke:
 * an answer every engine refused is not worth repeating for ten minutes, and an answer in which any source served a bot
 * challenge instead of its results is not remembered at all, since the challenge is the one thing a second call must not
 * be spared.
 */
import { detectAntibotChallenge } from "../browser/antibot.ts";
import type { AdapterQuery, SearchSource } from "./adapters.ts";
import type { Breaker, BreakerSignal } from "./breaker.ts";
import type { TtlCache } from "./cache.ts";
import { HttpFailure, mediaType } from "./http.ts";
import { fuse } from "./rank.ts";
import { HTML_TYPES, WebFetchError, type HttpRequest, type HttpResponse, type SearchHit, type SearchOutcome, type SearchRequest, type SkippedSource } from "./types.ts";

/** One engine's own deadline: an engine slower than this costs its hits, not the call's whole budget. */
const SOURCE_TIMEOUT_MS = 8_000;
/** What one engine's answer may cost to read: a feed or a JSON API, never a page. */
const SOURCE_MAX_BYTES = 2 * 1024 * 1024;
/** The whole call's deadline: whatever finished by then is fused and the rest is left behind. */
const CALL_TIMEOUT_MS = 15_000;
/**
 * The statuses that mean the engine answered and will not answer HUI again soon: a challenge, a refusal, a rate limit.
 * `202` is a success by number, which is why it is named here rather than left to the range check. A challenge may hide
 * in one of these answers, so the body is checked before the status is taken for the whole story.
 */
const CHALLENGE_STATUSES = new Set([202, 403, 429]);

export type SearchDeps = {
  /** The engines a call may ask, in the order it asks them; a call uses the ones whose categories hold its own. */
  sources: readonly SearchSource[];
  /** The one transport, injected so a test answers with a fixture and no socket is ever opened. */
  request: (request: HttpRequest, options: { timeoutMs: number; maxBytes: number; signal?: AbortSignal }) => Promise<HttpResponse>;
  breaker: Breaker;
  cache: TtlCache<SearchOutcome>;
  pace: (engine: string, gapMs: number) => Promise<void>;
  limit: <T>(task: () => Promise<T>) => Promise<T>;
  now: () => number;
  /** The whole call's deadline; `CALL_TIMEOUT_MS` when the caller does not say. */
  timeoutMs?: number | undefined;
};

/**
 * The key one request is cached under: the category, the language, the site and day filters, the count and the queries,
 * with each query trimmed, folded to lower case, deduped and sorted, so two spellings of one search are one entry.
 */
export function cacheKeyOf(request: SearchRequest): string {
  const queries = [...new Set(request.queries.map((query) => query.trim().toLowerCase()).filter((query) => query !== ""))].sort();
  return JSON.stringify([request.category, request.lang.trim().toLowerCase(), (request.site ?? "").toLowerCase(), request.after ?? "", request.count, ...queries]);
}

/**
 * The search one call makes: answered from the cache when the same search was made inside its time, else asked of every
 * source of the category that is not being skipped, for every query, and fused into one ranked answer.
 */
export function createSearch(deps: SearchDeps): (request: SearchRequest, signal?: AbortSignal) => Promise<SearchOutcome> {
  const asked = deps.timeoutMs;
  const timeoutMs = asked !== undefined && Number.isFinite(asked) && asked >= 1 ? Math.trunc(asked) : CALL_TIMEOUT_MS;
  return async (request, signal) => {
    const key = cacheKeyOf(request);
    const remembered = deps.cache.get(key, deps.now());
    if (remembered !== undefined) return { ...remembered, cached: true };

    const hits: SearchHit[] = [];
    /** The sources that answered, by id: the answer's `engines` is these ids in the order the sources were asked. */
    const answered = new Set<string>();
    const skipped = new Map<string, string>();
    /** Each source's place in `sources`, so `skipped` names its sources in that order whatever failed first. */
    const rank = new Map<string, number>();
    for (const [index, source] of deps.sources.entries()) if (!rank.has(source.id)) rank.set(source.id, index);
    /** The sources this call asked, in `sources` order, so `engines` is deterministic whatever answers first. */
    const asked: string[] = [];
    // Aborted by the call's deadline or by the caller, so a request nobody waits for any more is dropped.
    const call = new AbortController();
    /** False once the call is finished: a request that lands afterwards must not change an engine's health. */
    let open = true;
    /** True once any source answered with a bot challenge: such an outcome is never remembered for ten minutes. */
    let challenged = false;

    const noteSkipped = (engine: string, reason: string): void => {
      if (!skipped.has(engine)) skipped.set(engine, reason);
    };
    /**
     * One failure, then the verdict it produced. A source that failed is named once whatever the breaker decided: with
     * the breaker's own words when it now skips the engine, and with HUI's words for what the call saw when it did not,
     * so a call that lost a source never answers short in silence.
     */
    const failed = (engine: string, failure: BreakerSignal): void => {
      if (!open) return;
      deps.breaker.failure(engine, failure, deps.now());
      const verdict = deps.breaker.verdict(engine, deps.now());
      noteSkipped(engine, verdict.open ? verdict.reason : failure.reason);
    };

    const ask = async (source: SearchSource, query: string): Promise<void> => {
      const adapter: AdapterQuery = { query, lang: request.lang, site: request.site, count: request.count };
      try {
        // Another query of this call may already have skipped the engine: never ask an engine twice in one call.
        const verdict = deps.breaker.verdict(source.id, deps.now());
        if (verdict.open) {
          noteSkipped(source.id, verdict.reason);
          return;
        }
        await deps.pace(source.id, source.pacingMs);
        const made = source.request(adapter);
        const response = await deps.limit(async () => await deps.request(made, {
          timeoutMs: SOURCE_TIMEOUT_MS,
          maxBytes: SOURCE_MAX_BYTES,
          signal: call.signal,
        }));
        if (!open) return;
        const type = mediaType(response.headers["content-type"]);
        // Only an HTML document can be a challenge page: a JSON or feed answer is never one, however many challenge
        // markers its titles and snippets quote, and a challenge served as RSS is not something a reader can be shown.
        // The detector reads only the first `ANTIBOT_HEAD_BYTES`, so this costs a fixed slice of any answer.
        const htmlLike = type === "" || HTML_TYPES.has(type);
        // The address that served the answer, not the one it asked for: a followed redirect is where a challenge's own
        // URL signal lives.
        const served = response.url === "" ? made.url : response.url;
        // `202` is a status in the 2xx range and still a refusal, which is why it is checked before the range. A challenge
        // served as one of these is the answer, not a status: it is named as a challenge and the answer is not cached.
        if (CHALLENGE_STATUSES.has(response.status)) {
          const detected = htmlLike
            ? detectAntibotChallenge({ url: served, status: response.status, headers: response.headers, html: response.body })
            : null;
          if (detected !== null) {
            challenged = true;
            failed(source.id, { challenge: true, status: response.status, reason: `answered a ${detected.kind} challenge` });
          } else {
            failed(source.id, { status: response.status, reason: `answered ${response.status}` });
          }
          return;
        }
        if (response.status < 200 || response.status >= 300) {
          failed(source.id, { status: response.status, reason: `answered ${response.status}` });
          return;
        }
        /**
         * A challenge is served as a 200 as often as not, so the body is read before the engine is called healthy: a
         * source that answered with Cloudflare's interception answered HUI nothing, and its hits are not contributed.
         */
        const detected = htmlLike
          ? detectAntibotChallenge({ url: served, status: response.status, headers: response.headers, html: response.body })
          : null;
        if (detected !== null) {
          challenged = true;
          failed(source.id, { challenge: true, reason: `answered a ${detected.kind} challenge` });
          return;
        }
        // It answered, so it is healthy however many hits its answer held: an empty feed is a short answer, not a block.
        deps.breaker.success(source.id, deps.now());
        answered.add(source.id);
        try {
          hits.push(...source.parse(response.body, adapter));
        } catch {
          // A parser is total by contract. A source's own bug costs that source's hits, never the call, and must never be
          // read as the engine refusing HUI.
        }
      } catch (error) {
        // The call is over, or was aborted: a request HUI stopped waiting for says nothing about the engine.
        if (!open || call.signal.aborted) return;
        // A query this engine cannot take is not the engine's health: that one query is dropped and the rest is asked,
        // and the refusal is HUI's own sentence about the query, so it is named without counting against the engine.
        if (error instanceof WebFetchError) {
          noteSkipped(source.id, error.message);
          return;
        }
        failed(source.id, { reason: reasonOf(error) });
      }
    };

    const tasks: Promise<void>[] = [];
    for (const source of deps.sources) {
      if (!source.categories.includes(request.category)) continue;
      const verdict = deps.breaker.verdict(source.id, deps.now());
      if (verdict.open) {
        noteSkipped(source.id, verdict.reason);
        continue;
      }
      asked.push(source.id);
      for (const query of request.queries) tasks.push(ask(source, query));
    }

    const forward = (): void => {
      call.abort(signal?.reason);
    };
    signal?.addEventListener("abort", forward, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => {
          open = false;
          call.abort(new HttpFailure("timeout", `HUI stopped waiting for the engines after ${timeoutMs} ms.`));
          resolve("timeout");
        }, timeoutMs);
      });
      // Every task catches what it throws, so this race cannot reject: the deadline answers with what finished, and a
      // request still in flight is aborted and then ignored, because the call is no longer open.
      await Promise.race([Promise.all(tasks), deadline]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", forward);
      open = false;
    }

    const outcome: SearchOutcome = {
      results: fuse(hits, { count: request.count, after: request.after, site: request.site }),
      engines: asked.filter((id) => answered.has(id)),
      skipped: [...skipped]
        .map(([engine, reason]): SkippedSource => ({ engine, reason }))
        .sort((left, right) => (rank.get(left.engine) ?? Number.MAX_SAFE_INTEGER) - (rank.get(right.engine) ?? Number.MAX_SAFE_INTEGER)),
      cached: false,
    };
    // Only an answer somebody gave is worth repeating, and never one a source answered with a challenge instead of
    // its results: one every engine refused is asked again rather than served, and a challenged one is asked again too.
    if (outcome.engines.length > 0 && !challenged) deps.cache.set(key, outcome, deps.now());
    return outcome;
  };
}

/** What a request that threw is called, for the breaker's own log: its kind when HUI knows one. */
function reasonOf(error: unknown): string {
  if (!(error instanceof HttpFailure)) return "did not answer";
  if (error.kind === "timeout") return "did not answer in time";
  if (error.kind === "too-large") return "answered more than HUI reads";
  return "did not answer";
}
