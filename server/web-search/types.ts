/**
 * What every part of the gateway's web search and fetch toolset agrees on: the categories, the request a call makes,
 * the hit an adapter returns, the fused result a call answers with, and the two shapes that cross a module boundary —
 * the HTTP request/response the adapters and the fetcher share, and nothing else.
 *
 * It owns no behaviour. Each module beside it owns one job (see its own header), and a limit lives here only when more
 * than one of them has to enforce it.
 */

/** The three searches a call may ask for, each with its own engines. */
export const SEARCH_CATEGORIES = ["general", "news", "tech"] as const;
export type SearchCategory = (typeof SEARCH_CATEGORIES)[number];

/** At most this many queries in one call: four engines times four queries is the widest fan-out a call may make. */
export const MAX_QUERIES = 4;
export const MAX_QUERY_CHARS = 300;
/** The results a call may ask for, and the ones it gets when it does not say. */
export const MAX_RESULTS = 20;
export const DEFAULT_RESULTS = 8;
/** A snippet is a citation's text, not the page: this bounds what one result can cost a conversation. */
export const MAX_SNIPPET_CHARS = 300;
/** The content types that are an HTML document, and so the only ones an antibot challenge can hide in. */
export const HTML_TYPES: ReadonlySet<string> = new Set(["text/html", "application/xhtml+xml"]);
/** How long a source stays skipped after it answers a challenge, and how long a soft failure cluster skips it. */
export const HARD_COOLDOWN_MS = 12 * 60_000;
export const SOFT_COOLDOWN_MS = 2 * 60_000;
/** A search answers from its own TTL cache rather than asking the engines again. */
export const SEARCH_CACHE_TTL_MS = 10 * 60_000;
export const SEARCH_CACHE_ENTRIES = 200;
/** A page a `web_fetch` reads, and what is kept of it: the Markdown the conversation reads, the HTML never. */
export const FETCH_TIMEOUT_MS = 20_000;
export const FETCH_MAX_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MARKDOWN_CHARS = 20_000;
/** The least a call may ask for, which is also the floor the docs state for `maxChars`. */
export const MIN_MARKDOWN_CHARS = 500;
/** How much of a page one call may hand back: a call asking for more is cut to here whatever the copy holds. */
export const MAX_MARKDOWN_CHARS = 60_000;
/**
 * The per-session page cache behind in-page `find`, counted in characters of Markdown and never in bytes: at most 8
 * pages per session, at most 512 000 characters of one stored page, at most 1 000 000 characters in a session, and at
 * most 32 sessions. A stored copy is what a later `find` reads, so it is the cache's cap (`PAGE_CACHE_CHARS`) and not
 * the call's budget (`MAX_MARKDOWN_CHARS`) that bounds it.
 */
export const PAGE_CACHE_PAGES = 8;
export const PAGE_CACHE_CHARS = 512_000;
export const PAGE_CACHE_TOTAL_CHARS = 1_000_000;
export const PAGE_CACHE_SESSIONS = 32;
/** How many passages one `find` answers with, and how much of the page each passage carries. */
export const MAX_PASSAGES = 10;
export const PASSAGE_CHARS = 400;
/** The request HUI makes of every engine and page: one agent, so an engine's own policy and a 429 have one thing to name. */
export const HUI_USER_AGENT = "HUI/0.3 (+https://github.com/DaniFdz/hui) web-search";

/** One search a caller asked for, normalized: the queries, the category and the four filters, each already checked. */
export type SearchRequest = {
  queries: string[];
  category: SearchCategory;
  /** The exact host or its parent domain to keep, as typed (`example.com`, never a pattern). */
  site?: string | undefined;
  /** Two letters, or two and a region: `en`, `en-GB`. */
  lang: string;
  /** `YYYY-MM-DD`: results older than this are dropped, and an undated hit is kept since it cannot be shown older. */
  after?: string | undefined;
  count: number;
};

/** The order an adapter answers in, so the fusion can weight it: `rank` starts at 1. */
export type SearchHit = {
  title: string;
  url: string;
  /** `YYYY-MM-DD`, when the adapter said one; null when it did not, which is not "old". */
  date: string | null;
  snippet: string;
  /** The source id the hit came from, so a result can name its engines. */
  engine: string;
  rank: number;
  /** The query that produced it: two queries that find the same page are two ranks, and the page keeps both. */
  query: string;
};

/** One fused result: a page first seen at the best rank any engine gave it, with every engine that found it. */
export type SearchResult = {
  title: string;
  url: string;
  date: string | null;
  snippet: string;
  engines: string[];
};

/** A source the call did not get an answer from — because it is inside its cooldown, or because it failed in this call —
 * and the reason in HUI's words, so a short answer says why it is short. */
export type SkippedSource = { engine: string; reason: string };

export type SearchOutcome = {
  results: SearchResult[];
  /** Every source that answered, in the order they were asked. */
  engines: string[];
  skipped: SkippedSource[];
  /** True when the whole answer came from the TTL cache and no engine was asked. */
  cached: boolean;
};

/** What a `web_fetch` extracts from one page, before it is framed for the model. */
export type ExtractedPage = {
  title: string;
  publishedAt: string | null;
  markdown: string;
  /** True when the document is an empty application mount rather than prose: the conversation then needs `browser`. */
  looksLikeShell: boolean;
};

/** One page the session fetched, kept so a later `find` reads it without asking the network again. */
export type CachedPage = {
  /** The address HUI was asked for, canonicalized. */
  url: string;
  /** The address that served the page: the last hop of any redirect, canonicalized. */
  finalUrl: string;
  title: string;
  publishedAt: string | null;
  markdown: string;
  /** Where the truncation cut the Markdown, when it did: a caller then knows the page is longer than it reads. */
  truncated: boolean;
  /** The challenge kind `detectAntibotChallenge` named, when the page was one instead of content. */
  challenge?: string | undefined;
  /** True when the document was an empty application mount rather than prose: a `find` on the cached copy has to say so
   *  too, since it never asks the network again. */
  shell?: boolean | undefined;
  /** Milliseconds since the epoch, so a result can say how old its copy is. */
  fetchedAt: number;
};

/** One match `find` found: the line the match starts on, and the passage — that line and the two after it, the three
 *  lines the match was decided in. Each line is clipped to its share of `PASSAGE_CHARS`, and a line longer than that
 *  share is clipped around the first query term it holds, so a term that made the match is not lost to a long line. */
export type Passage = { line: number; text: string };

/** The HTTP request an adapter or the fetcher makes. A rate-limited engine is paced by the caller, not here. */
export type HttpRequest = {
  url: string;
  method: "GET" | "POST";
  headers?: Record<string, string> | undefined;
  body?: string | undefined;
};

/** One answer, read to its cap: `truncated` says the body was longer than `maxBytes` and was cut there. */
export type HttpResponse = {
  status: number;
  headers: Record<string, string>;
  body: string;
  /** The address that served this answer: the last hop's URL, after every redirect that was followed. */
  url: string;
  /** The bytes read, and the `content-length` the server announced when it announced one. */
  bytes: number;
  announcedBytes: number | undefined;
  truncated: boolean;
};

/** A URL that is not a plain `http(s)` public address: the guard's own refusal, with HUI's reason. */
export class WebFetchError extends Error {
  readonly code: "bad-url" | "blocked-address" | "unsupported-scheme" | "unsupported-type" | "too-large" | "timeout" | "http-status";
  constructor(code: WebFetchError["code"], message: string) {
    super(message);
    this.name = "WebFetchError";
    this.code = code;
  }
}

/** Two letters, or two and a region in capitals: the language tag every engine is asked in. */
const LANGUAGE = /^[a-z]{2}(?:-[A-Z]{2})?$/u;
/** A calendar day, which is all an engine can say about when a page was published. */
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
/** A host as a person types it: labels, dots, and no scheme, path or pattern. */
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])$/u;

/**
 * The request one call makes, from the parameters a model sent: the queries trimmed to their bounds, the category
 * defaulted to `general`, and each filter refused when it cannot be what it claims, so no engine is asked something
 * malformed. Throws `WebFetchError` for a call that cannot be served, naming the parameter.
 */
export function searchRequestFrom(params: Record<string, unknown>): SearchRequest {
  const raw = params["queries"];
  const queries = (Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [])
    .map((query) => (typeof query === "string" ? query.trim() : ""))
    .filter((query) => query.length > 0);
  if (queries.length === 0) throw new WebFetchError("bad-url", "web_search needs at least one query.");
  if (queries.length > MAX_QUERIES) throw new WebFetchError("bad-url", `web_search takes at most ${MAX_QUERIES} queries in one call.`);
  for (const query of queries) {
    if (query.length > MAX_QUERY_CHARS) throw new WebFetchError("bad-url", `A query is longer than ${MAX_QUERY_CHARS} characters.`);
  }
  const category = typeof params["category"] === "string" ? params["category"] : "general";
  if (!(SEARCH_CATEGORIES as readonly string[]).includes(category)) {
    throw new WebFetchError("bad-url", `web_search's category is one of ${SEARCH_CATEGORIES.join(", ")}.`);
  }
  const site = typeof params["site"] === "string" && params["site"].trim() !== "" ? params["site"].trim().toLowerCase().replace(/^https?:\/\//u, "").replace(/\/.*$/u, "") : undefined;
  if (site !== undefined && !HOST.test(site)) throw new WebFetchError("bad-url", `“${site}” is not a site: give a host such as example.com, never a pattern.`);
  const lang = typeof params["lang"] === "string" && params["lang"].trim() !== "" ? params["lang"].trim() : "en";
  if (!LANGUAGE.test(lang)) throw new WebFetchError("bad-url", `“${lang}” is not a language: give two letters, or two and a region such as en-GB.`);
  const after = typeof params["after"] === "string" && params["after"].trim() !== "" ? params["after"].trim() : undefined;
  if (after !== undefined && (!DAY.test(after) || Number.isNaN(Date.parse(`${after}T00:00:00Z`)))) {
    throw new WebFetchError("bad-url", `“${after}” is not a day: give YYYY-MM-DD.`);
  }
  const count = countOf(params["count"], DEFAULT_RESULTS, MAX_RESULTS);
  return { queries: queries.map((query) => query.slice(0, MAX_QUERY_CHARS)), category: category as SearchCategory, site, lang, after, count };
}

/** A whole count from a model's parameter, clamped into its bounds; a missing or unusable one takes the default. */
export function countOf(value: unknown, fallback: number, max: number): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(1, Math.trunc(parsed)));
}
