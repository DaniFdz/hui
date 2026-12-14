/**
 * The gateway's one copy of what the two web tools remember between calls, and the wiring that makes them callable: the
 * engine breaker, the answer cache, the request limiter, the pacer, the page cache, and the real transport and resolver.
 *
 * It owns that shared state and nothing else — no search, no fetch, no wording. `search.ts`, `fetch.ts` and `tool.ts`
 * own the behaviour; this module only hands each of them the same instance the gateway has kept since it started, so an
 * engine's cooldown and a session's pages are the ones a previous call left, rather than a fresh copy per call.
 */
import { SOURCES } from "./adapters.ts";
import { Breaker } from "./breaker.ts";
import { TtlCache } from "./cache.ts";
import type { FetchDeps } from "./fetch.ts";
import { createLimiter, createPacer, httpRequest } from "./http.ts";
import { PageStore } from "./pages.ts";
import type { SearchDeps } from "./search.ts";
import { vetUrl } from "./ssrf.ts";
import { createWebTools } from "./tool.ts";
import { SEARCH_CACHE_ENTRIES, SEARCH_CACHE_TTL_MS, type SearchOutcome } from "./types.ts";

/** How many engine or page requests may be in flight at once, so four queries over several engines queue rather than race. */
const LIMIT = 6;

/** One clock per engine, so two calls to one engine are spaced the way its own policy asks without holding another one. */
const pacer = createPacer();

/** The search one gateway makes: one breaker per engine, one cache of answers, one pacing clock and one limiter. */
const search: SearchDeps = {
  sources: SOURCES,
  request: httpRequest,
  breaker: new Breaker(),
  cache: new TtlCache<SearchOutcome>({ ttlMs: SEARCH_CACHE_TTL_MS, maxEntries: SEARCH_CACHE_ENTRIES }),
  pace: async (engine, gapMs) => await pacer.pace(engine, gapMs),
  limit: createLimiter(LIMIT),
  now: () => Date.now(),
};

/** One page read: the same transport, and the guard's DNS half with the address that passed pinned into the socket. */
const fetch: FetchDeps = {
  request: httpRequest,
  vet: async (raw) => {
    const vetted = await vetUrl(raw);
    return { address: vetted.address, family: vetted.family };
  },
  now: () => Date.now(),
};

/** The two tools one gateway serves every conversation with, over the state above. */
export const webTools = createWebTools({
  search,
  fetch,
  pages: new PageStore(),
  labels: new Map(SOURCES.map((source) => [source.id, source.label])),
});
