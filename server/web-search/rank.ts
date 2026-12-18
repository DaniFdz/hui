/**
 * Merging every engine's and every query's hits into one ranked answer: reciprocal rank fusion, deduped by
 * `canonical.ts`'s key, with the date, site and count filters applied, so a page three sources found outranks the pages
 * one source found and the answer is one list rather than four.
 *
 * It owns the ordering only. A result's `engines` are the **source ids** (`bing-rss`, `wikipedia`) rather than labels,
 * because the ids are what `adapters.ts` keys a source by; a presenter maps them to labels with `SOURCES`, and this module
 * never imports a source table, so fusion stays testable without one. Which sources exist and what they return is
 * `adapters.ts`'s, and the hit and result shapes are `types.ts`'s.
 */
import type { SearchHit, SearchResult } from "./types.ts";
import { canonicalKey, canonicalUrl } from "./canonical.ts";

/**
 * The fusion constant: a hit's weight is `1 / (RRF_K + rank)`, so the first place is worth about twice the tenth and no
 * engine's own numbering can run the whole answer by itself.
 */
export const RRF_K = 60;

/** One page while it is being merged: the best spelling of its card, and every finder that reached it. */
type Merged = {
  url: string;
  host: string;
  title: string;
  snippet: string;
  /** The best rank any finder gave it, which breaks a score tie before the title does. */
  bestRank: number;
  score: number;
  /** The source ids, in the order they were first found, deduped: one engine that found a page twice names it once. */
  engines: string[];
  date: string | null;
};

/**
 * One ranked list from every hit of every source and query, cut to `count`.
 *
 * Two hits are one page when they share a `canonicalKey`, and their weights are summed, so a page several engines and
 * several queries found is worth more than one that a single query found once. The card — title and snippet — comes from
 * the occurrence that ranked best, a longer snippet winning a tie, and the date is the newest any finder dated it.
 * `after` drops what is provably older than that day and keeps an undated hit, which cannot be shown to be older; `site`
 * keeps that host and its subdomains, and is how a filter a source cannot express still holds for the whole answer.
 */
export function fuse(hits: SearchHit[], options: { count: number; after?: string | undefined; site?: string | undefined }): SearchResult[] {
  const merged = new Map<string, Merged>();
  for (const hit of hits) {
    const key = canonicalKey(hit.url);
    // An address that is not a page cannot be merged with anything or shown to a reader, so it is not a result.
    if (key === "") continue;
    const url = canonicalUrl(hit.url);
    const host = new URL(url).hostname;
    const rank = Number.isFinite(hit.rank) && hit.rank >= 1 ? hit.rank : 1;
    const weight = 1 / (RRF_K + rank);
    const existing = merged.get(key);
    if (existing === undefined) {
      merged.set(key, { url, host, title: hit.title, snippet: hit.snippet, bestRank: rank, score: weight, engines: [hit.engine], date: hit.date });
      continue;
    }
    existing.score += weight;
    if (!existing.engines.includes(hit.engine)) existing.engines.push(hit.engine);
    if (rank < existing.bestRank || (rank === existing.bestRank && hit.snippet.length > existing.snippet.length)) {
      existing.title = hit.title;
      existing.snippet = hit.snippet;
      existing.bestRank = rank;
      // The best occurrence's own address, so the reader is sent to the spelling its finder vouched for.
      existing.url = url;
    }
    if (hit.date !== null && (existing.date === null || hit.date > existing.date)) existing.date = hit.date;
  }

  const site = options.site?.toLowerCase();
  const kept: (SearchResult & { bestRank: number; score: number })[] = [];
  for (const page of merged.values()) {
    if (options.after !== undefined && page.date !== null && page.date < options.after) continue;
    if (site !== undefined && page.host !== site && !page.host.endsWith(`.${site}`)) continue;
    kept.push({ title: page.title, url: page.url, date: page.date, snippet: page.snippet, engines: page.engines, bestRank: page.bestRank, score: page.score });
  }

  kept.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    const freshness = compareDates(left.date, right.date);
    if (freshness !== 0) return freshness;
    if (left.bestRank !== right.bestRank) return left.bestRank - right.bestRank;
    if (left.title !== right.title) return left.title < right.title ? -1 : 1;
    return 0;
  });

  return kept.slice(0, Math.max(0, Math.trunc(options.count))).map(({ title, url, date, snippet, engines }) => ({ title, url, date, snippet, engines }));
}

/**
 * Two dates, newest first, with `null` (a hit no engine dated) behind every dated one: it cannot be shown to be fresher
 * than a page that says when it was written. `YYYY-MM-DD` sorts as text, which is the only form the engines answer in.
 */
function compareDates(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left < right ? 1 : -1;
}
