/**
 * The engines a search can ask: one request builder and one parser per source, plus the table the caller picks from by
 * category. A source owns only its own protocol — the address it asks, the language it asks in, the shape it answers in —
 * and returns hits in document order with their rank, engine and query filled in.
 *
 * It owns no fusion, no dedupe and no cache: `rank.ts` merges and orders the hits, `types.ts` holds the bounds, `feed.ts`
 * reads the feeds and `canonical.ts` decides whether an address is one. Every parser is total: junk gives the hits it
 * could read instead of a throw, so a challenge page is a short answer and not a failed search.
 *
 * DuckDuckGo is deliberately absent. Measured repeatedly on this host with HUI's own user agent, both
 * `POST https://lite.duckduckgo.com/lite/` and `GET https://html.duckduckgo.com/html/` answer 202 with DuckDuckGo's
 * challenge shell and no result links, so the source is gone rather than shipped broken.
 *
 * Google News is deliberately absent too. Its RSS feed parses, but every `/rss/articles/…` link it answers with
 * redirects a plain HTTP client to a `consent.google.com` interstitial or Google's `/sorry/` bot block, so a result's
 * URL would name a page HUI could not read — and the agent's own next fetch of its search result would fail. A source
 * is added here only after it has been measured returning parseable results whose links are pages HUI can fetch.
 */
import { WebFetchError, HUI_USER_AGENT, MAX_SNIPPET_CHARS, type HttpRequest, type SearchCategory, type SearchHit } from "./types.ts";
import { canonicalUrl } from "./canonical.ts";
import { rssItems } from "./feed.ts";
import { clip, plainText } from "./text.ts";

/** One search one source is asked for: the terms, the language, the site filter the source can use, and how many hits. */
export type AdapterQuery = { query: string; lang: string; site?: string | undefined; count: number };

export type SearchSource = {
  /** The source's own name, which a hit carries as its `engine` and a result lists once per finder. */
  id: string;
  /** The name a person reads. */
  label: string;
  /** Every category this source can answer for: one engine may serve more than one. */
  categories: SearchCategory[];
  /** The least time between two starts to this engine, so one call does not spend another's patience. */
  pacingMs: number;
  /** The request this source answers, or a `WebFetchError` for a query it cannot take. */
  request(query: AdapterQuery): HttpRequest;
  /** The hits this source's body holds, ranked from 1 in document order after anything unusable is dropped. */
  parse(body: string, query: AdapterQuery): SearchHit[];
};

/**
 * An engine that answers RSS: a feed, a label, a pacing, how to word its own query, and — for a feed that links through
 * a redirector — how one item's link names the page itself.
 */
function rssSource(
  id: string,
  label: string,
  categories: SearchCategory[],
  pacingMs: number,
  request: (query: AdapterQuery) => HttpRequest,
  pageOf: (link: string) => string = (link) => link,
): SearchSource {
  return { id, label, categories, pacingMs, request, parse: (body, query) => rssHits(body, query, id, pageOf) };
}

/** HUI's own agent on every engine, so an engine's policy, a 429 and a block all have one thing to name. */
const RSS_HEADERS: Record<string, string> = {
  "user-agent": HUI_USER_AGENT,
  accept: "application/rss+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.8",
};

/** The same agent for the two JSON APIs, whose answers are read as data rather than as a page. */
const JSON_HEADERS: Record<string, string> = { "user-agent": HUI_USER_AGENT, accept: "application/json" };

const BING_RSS = rssSource("bing-rss", "Bing", ["general"], 300, (query) => ({
  // Bing's own page ordering is what the RSS endpoint returns; the site filter is part of the query, as Bing words it.
  url: `https://www.bing.com/search?q=${encode(searchTerms(query))}&format=rss`,
  method: "GET",
  headers: RSS_HEADERS,
}));

const WIKIPEDIA: SearchSource = {
  id: "wikipedia",
  label: "Wikipedia",
  categories: ["general", "tech"],
  pacingMs: 400,
  request(query) {
    requireQuery(query);
    const language = wikiLanguage(query.lang);
    return {
      url: `https://${language}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encode(query.query)}&srlimit=${query.count}&format=json&formatversion=2`,
      method: "GET",
      // Wikimedia answers 429 to a generic agent: this engine names HUI, which is what its policy asks for.
      headers: JSON_HEADERS,
    };
  },
  // Wikipedia's search has no host filter, and `srsearch` plus `site:` finds nothing: the caller post-filters by host.
  parse: (body, query) => wikipediaHits(body, query),
};

const HACKER_NEWS: SearchSource = {
  id: "hackernews",
  label: "Hacker News",
  categories: ["general", "tech"],
  pacingMs: 300,
  request(query) {
    requireQuery(query);
    return {
      url: `https://hn.algolia.com/api/v1/search?query=${encode(query.query)}&hitsPerPage=${query.count}`,
      method: "GET",
      headers: JSON_HEADERS,
    };
  },
  // Algolia searches titles, text and URLs by default; narrowing it to titles would lose the discussions worth reading.
  // It has no host filter either, so the caller post-filters by host.
  parse: (body, query) => hackerNewsHits(body, query),
};

const BING_NEWS = rssSource(
  "bing-news-rss",
  "Bing News",
  ["news"],
  400,
  (query) => {
    requireQuery(query);
    return {
      url: `https://www.bing.com/news/search?q=${encode(query.query)}&format=rss`,
      method: "GET",
      headers: RSS_HEADERS,
    };
  },
  bingNewsLink,
);

/** Every source HUI can ask, in the order a call asks them. */
export const SOURCES: readonly SearchSource[] = [BING_RSS, WIKIPEDIA, HACKER_NEWS, BING_NEWS];

/** The sources one category is answered by, in `SOURCES` order. */
export function sourcesFor(category: SearchCategory): SearchSource[] {
  return SOURCES.filter((source) => source.categories.includes(category));
}

/** The query terms an engine that understands `site:` is given: the words, and the host they are pinned to. */
function searchTerms(query: AdapterQuery): string {
  requireQuery(query);
  return query.site === undefined ? query.query : `${query.query} site:${query.site}`;
}

/** A source that is asked for nothing cannot answer: a query this empty is a caller's bug, named where it happened. */
function requireQuery(query: AdapterQuery): void {
  if (query.query.trim() === "") throw new WebFetchError("bad-url", "A source needs a query: this one is empty.");
}

/** One path segment or parameter value, with everything a URL would otherwise misread escaped. */
function encode(value: string): string {
  return encodeURIComponent(value);
}

/** The two letters of a language tag: the only part a Wikipedia host name takes. */
function languageOf(lang: string): string {
  return lang.slice(0, 2).toLowerCase();
}

/** The language a Wikipedia article host is asked in. A tag that is not two letters cannot be one, so it is refused. */
function wikiLanguage(lang: string): string {
  const language = languageOf(lang);
  if (!/^[a-z]{2}$/u.test(language)) throw new WebFetchError("bad-url", `“${lang}” is not a language Wikipedia has a host for.`);
  return language;
}

/** The same language for a parse: the request was already refused for a tag with no host, and a parser never throws. */
function wikiLanguageOf(lang: string): string {
  const language = languageOf(lang);
  return /^[a-z]{2}$/u.test(language) ? language : "en";
}

/**
 * The page a Bing News item names rather than the redirector it links through. An item's link is
 * `www.bing.com/news/apiclick.aspx?…&url=<percent-encoded publisher URL>&…`, and a citation has to be the page the
 * article is on, so the `url` parameter's target is the hit's address. A link that is not that redirector, has no
 * `url` parameter, or whose target is not an absolute address is kept as the feed wrote it.
 */
function bingNewsLink(link: string): string {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return link;
  }
  const bingHost = url.hostname === "bing.com" || url.hostname.endsWith(".bing.com");
  if (!bingHost || !url.pathname.toLowerCase().endsWith("/news/apiclick.aspx")) return link;
  const target = url.searchParams.get("url")?.trim() ?? "";
  if (target === "") return link;
  try {
    new URL(target);
  } catch {
    return link;
  }
  return target;
}

/** Every RSS source's hits: the items it reads, its own id, and the query that asked for them. */
function rssHits(body: string, query: AdapterQuery, engine: string, pageOf: (link: string) => string): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const item of rssItems(body)) {
    // The page the item names, canonicalized like every other link, so two spellings of one page fuse once.
    const url = canonicalUrl(pageOf(item.link));
    // A feed item whose address is not a page — a tracker, a malformed link, an empty stub — is not a result.
    if (url === "") continue;
    hits.push({
      title: item.title === "" ? url : item.title,
      url,
      date: item.pubDate,
      snippet: clip(item.description, MAX_SNIPPET_CHARS),
      engine,
      rank: hits.length + 1,
      query: query.query,
    });
  }
  return hits;
}

/** Wikipedia's search API: the article titles and snippets it answered, as article addresses. */
function wikipediaHits(body: string, query: AdapterQuery): SearchHit[] {
  const data = asRecord(parseJson(body));
  const search = asArray(asRecord(data?.["query"])?.["search"]);
  const language = wikiLanguageOf(query.lang);
  const hits: SearchHit[] = [];
  for (const entry of search) {
    const record = asRecord(entry);
    const title = asText(record?.["title"]).trim();
    if (title === "") continue;
    hits.push({
      title,
      url: `https://${language}.wikipedia.org/wiki/${encode(title)}`,
      // The API's `timestamp` is the last edit, not the publication: an undated hit is honest, and a page edited
      // yesterday must not outrank today's news on freshness.
      date: null,
      snippet: clip(plainText(asText(record?.["snippet"])), MAX_SNIPPET_CHARS),
      engine: WIKIPEDIA.id,
      rank: hits.length + 1,
      query: query.query,
    });
  }
  return hits;
}

/** Hacker News through Algolia: each story's own address, or its discussion when the story points nowhere. */
function hackerNewsHits(body: string, query: AdapterQuery): SearchHit[] {
  const data = asRecord(parseJson(body));
  const found = asArray(data?.["hits"]);
  const hits: SearchHit[] = [];
  for (const entry of found) {
    const record = asRecord(entry);
    if (record === null) continue;
    const objectId = asText(record["objectID"]).trim();
    const own = asText(record["url"]).trim();
    // A `Show HN` or an `Ask HN` has no address of its own; its discussion is the page that holds it.
    const address = own !== "" ? own : objectId !== "" ? `https://news.ycombinator.com/item?id=${encode(objectId)}` : "";
    const url = canonicalUrl(address);
    if (url === "") continue;
    const title = asText(record["title"]).trim() || asText(record["story_title"]).trim() || url;
    const points = asNumber(record["points"]);
    const author = asText(record["author"]).trim();
    const text = plainText(asText(record["story_text"])) || plainText(asText(record["comment_text"]));
    hits.push({
      title,
      url,
      date: isoDay(asText(record["created_at"])),
      snippet: clip(text !== "" ? text : summaryOf(points, author), MAX_SNIPPET_CHARS),
      engine: HACKER_NEWS.id,
      rank: hits.length + 1,
      query: query.query,
    });
  }
  return hits;
}

/** What a story with no text of its own still says about itself: its points and who posted it. */
function summaryOf(points: number | null, author: string): string {
  const parts: string[] = [];
  if (points !== null) parts.push(`${points} points`);
  if (author !== "") parts.push(`by ${author}`);
  return parts.join(" ");
}

/** An ISO timestamp's `YYYY-MM-DD`, or null when the value is not one — an undated hit is kept as undated. */
function isoDay(value: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})(?:$|[T ])/u.exec(value.trim());
  const state = match?.[1];
  if (state === undefined) return null;
  return Number.isNaN(Date.parse(`${state}T00:00:00Z`)) ? null : state;
}

/** A body read as JSON, or null when it is not JSON: an HTML error page is a source that answered nothing usable. */
function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

/** A JSON value as an object, or null: every field is read through this, so no shape a source invents can throw. */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** A JSON value as a list, or an empty one: a source that answered an object where a list belongs gave no hits. */
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** A JSON value as text, or `""`. A number is text — an engine may send either. */
function asText(value: unknown): string {
  if (typeof value === "string") return value;
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}

/** A JSON value as a finite number, or null: a missing score is not zero points. */
function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
