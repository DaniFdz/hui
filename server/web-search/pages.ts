/**
 * What this owns: the pages one session already fetched, held so a later `web_fetch ... find` reads a page the session
 * has instead of asking the network again, and the in-page search that turns a query into passages. Three bounds and
 * one lookup identity: at most `pages` pages per session, at most `chars` characters of any one stored page and
 * `totalChars` characters of the session, at most `sessions` sessions, and pages found by their canonical address
 * whichever spelling the caller uses.
 *
 * What it leaves to another module: whether two addresses are one page is `./canonical.ts`'s, the bounds and the
 * shape of a cached page and a passage are `./types.ts`'s, and the download, the anti-bot check and the framing of a
 * passage for the model belong to the fetcher and the tool that call this.
 *
 * The budget counts the characters of a page's Markdown — not bytes — which is what `PAGE_CACHE_CHARS` (the cap on one
 * stored page) and `PAGE_CACHE_TOTAL_CHARS` (the cap on a session) state. `put` never throws and never grows past its
 * bounds: it drops the least recently used page (or session) to make room, and a single page larger than a whole
 * session's budget is dropped rather than emptying the session's cache for it.
 */

import { canonicalKey, canonicalUrl } from "./canonical.ts";
import { clip } from "./text.ts";
import { MAX_PASSAGES, PAGE_CACHE_CHARS, PAGE_CACHE_PAGES, PAGE_CACHE_SESSIONS, PAGE_CACHE_TOTAL_CHARS, PASSAGE_CHARS } from "./types.ts";
import type { CachedPage, Passage } from "./types.ts";

/** The most characters one line of a passage may take: the passage's own bound, less its two newlines, split three ways. */
const LINE_CHARS = Math.floor((PASSAGE_CHARS - 2) / 3);

/** One page as the cache holds it: every canonical spelling that finds it, its size, and when it was last read. */
type Entry = { keys: string[]; page: CachedPage; chars: number; used: number };

/** One session's pages, by every canonical spelling, with the count, the characters and the last use the bounds need. */
type Bucket = { entries: Map<string, Entry>; count: number; chars: number; used: number };

/** The two identity spellings of an address: the absolute URL, and the weaker key that also folds `www.` and a slash. */
function cacheKeys(raw: string): string[] {
  if (typeof raw !== "string" || raw.trim() === "") return [];
  const keys: string[] = [];
  for (const key of [canonicalUrl(raw), canonicalKey(raw)]) if (key !== "" && !keys.includes(key)) keys.push(key);
  return keys;
}

/** A whole number of at least `min`, so a caller's option cannot make a bound mean the opposite of what it says. */
function boundOf(value: number | undefined, fallback: number, min: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.trunc(value));
}

/** The pages a session fetched, kept in memory only, so a `find` on a page that was just read costs nothing. */
export class PageStore {
  private readonly sessions = new Map<string, Bucket>();
  private readonly maxPages: number;
  /** The most characters one stored page may hold, and the most one session may hold over all of its pages. */
  private readonly maxChars: number;
  private readonly maxTotalChars: number;
  private readonly maxSessions: number;
  /** A monotonic tick, so the least recently used page or session is the smallest one without trusting a clock. */
  private clock = 0;

  constructor(options?: { pages?: number; chars?: number; totalChars?: number; sessions?: number }) {
    this.maxPages = boundOf(options?.pages, PAGE_CACHE_PAGES, 1);
    this.maxChars = boundOf(options?.chars, PAGE_CACHE_CHARS, 0);
    this.maxTotalChars = boundOf(options?.totalChars, PAGE_CACHE_TOTAL_CHARS, 0);
    this.maxSessions = boundOf(options?.sessions, PAGE_CACHE_SESSIONS, 1);
  }

  /** The sessions held, for tests and for a caller that reports its own memory. */
  get size(): number {
    return this.sessions.size;
  }

  /** Keep one page for a session, inside every bound. Never throws, and never partly inserts. */
  put(sessionId: string, page: CachedPage): void {
    try {
      if (typeof sessionId !== "string" || sessionId === "") return;
      if (page === null || typeof page !== "object") return;
      const markdown = typeof page.markdown === "string" ? page.markdown : "";
      const chars = markdown.length;
      // A page over its own cap, or over a whole session's budget, is one the cache cannot keep: dropping the
      // session's other pages for it would buy one read and lose eight, so it is not cached at all and the cache is
      // left as it was.
      if (chars > this.maxChars || chars > this.maxTotalChars) return;
      const keys: string[] = [];
      for (const raw of [page.url, page.finalUrl]) {
        for (const key of cacheKeys(raw)) if (!keys.includes(key)) keys.push(key);
      }
      if (keys.length === 0) return;
      const bucket = this.#bucket(sessionId);
      // A page re-fetched under one of these spellings replaces the copy held under any of them.
      for (const entry of new Set(bucket.entries.values())) {
        if (entry.keys.some((key) => keys.includes(key))) this.#remove(bucket, entry);
      }
      while (bucket.count > 0 && (bucket.count >= this.maxPages || bucket.chars + chars > this.maxTotalChars)) {
        if (!this.#evict(bucket)) break;
      }
      const entry: Entry = { keys, page, chars, used: ++this.clock };
      for (const key of keys) bucket.entries.set(key, entry);
      bucket.count++;
      bucket.chars += chars;
      bucket.used = this.clock;
    } catch {
      // A cache that cannot hold a page is not a failed fetch: the tool answers with the Markdown it already has.
    }
  }

  /** The page a session holds for an address, by any canonical spelling of it. Reading a page marks it as used. */
  get(sessionId: string, url: string): CachedPage | undefined {
    const bucket = this.sessions.get(sessionId);
    if (bucket === undefined) return undefined;
    for (const key of cacheKeys(url)) {
      const entry = bucket.entries.get(key);
      if (entry === undefined) continue;
      entry.used = ++this.clock;
      bucket.used = this.clock;
      return entry.page;
    }
    return undefined;
  }

  /** Forget every page of a session, for a session that ended or was cleared. */
  forget(sessionId: string): void {
    this.sessions.delete(sessionId);
  }

  /** The session's bucket, created (evicting the least recently used session when at the cap) on first use. */
  #bucket(sessionId: string): Bucket {
    const existing = this.sessions.get(sessionId);
    if (existing !== undefined) return existing;
    while (this.sessions.size >= this.maxSessions) {
      let oldestId: string | null = null;
      let oldest = Number.POSITIVE_INFINITY;
      for (const [id, bucket] of this.sessions) {
        if (bucket.used < oldest) {
          oldest = bucket.used;
          oldestId = id;
        }
      }
      if (oldestId === null) break;
      this.sessions.delete(oldestId);
    }
    const bucket: Bucket = { entries: new Map(), count: 0, chars: 0, used: ++this.clock };
    this.sessions.set(sessionId, bucket);
    return bucket;
  }

  /** The session's least recently used page, gone from every spelling it was held under. */
  #evict(bucket: Bucket): boolean {
    let oldest: Entry | null = null;
    for (const entry of new Set(bucket.entries.values())) {
      if (oldest === null || entry.used < oldest.used) oldest = entry;
    }
    if (oldest === null) return false;
    this.#remove(bucket, oldest);
    return true;
  }

  /** One entry out of the bucket, from every key it answers to, with its characters given back to the budget. */
  #remove(bucket: Bucket, entry: Entry): void {
    for (const key of entry.keys) {
      if (bucket.entries.get(key) === entry) bucket.entries.delete(key);
    }
    bucket.count = Math.max(0, bucket.count - 1);
    bucket.chars = Math.max(0, bucket.chars - entry.chars);
  }
}

/**
 * The passages of a page that hold a query: the Markdown is split into lines, a passage starts at the first line that
 * holds one of the terms, and that line and the two after it — the same three-line window the match was decided in —
 * are its passage: its terms are checked in exactly the lines the reader is then shown (case-insensitively, in any
 * order, and never a match starting above the terms it found). Each of those lines is clipped on its own to a third of
 * `PASSAGE_CHARS`, so a long line cannot spend the budget of the lines below it; a line longer than its share is
 * clipped around the first query term it holds, so the term that made the match stays visible. Passages never overlap —
 * the scan resumes past the last line a passage took — `total` counts every match in the page and `passages` is cut to
 * `count` and to `MAX_PASSAGES`. An empty `find` finds nothing, because a search for nothing is a listing, not a search.
 */
export function findInPage(page: CachedPage, find: string, count: number): { total: number; passages: Passage[] } {
  const terms = find.toLowerCase().split(/\s+/u).filter((term) => term !== "");
  if (terms.length === 0) return { total: 0, passages: [] };
  const markdown = typeof page.markdown === "string" ? page.markdown : "";
  const lines = markdown.split("\n");
  const folded = lines.map((line) => line.toLowerCase());
  const wanted = Math.min(MAX_PASSAGES, Math.max(0, Number.isFinite(count) ? Math.trunc(count) : 0));
  const passages: Passage[] = [];
  let total = 0;
  let index = 0;
  while (index < lines.length) {
    const line = folded[index] ?? "";
    const to = Math.min(lines.length, index + 3);
    const window = folded.slice(index, to).join("\n");
    // The line itself has to hold one of the terms, and its three-line window the rest: otherwise a match would start
    // one or two lines above the terms it found. A term repeated in the window never counts a match twice.
    const start = terms.some((term) => line.includes(term)) && terms.every((term) => window.includes(term));
    if (!start) {
      index++;
      continue;
    }
    total++;
    if (passages.length < wanted) {
      passages.push({ line: index + 1, text: passageOf(lines.slice(index, to), folded.slice(index, to), terms) });
    }
    // The passage took the three lines the match was decided in, so the next match starts after them.
    index = Math.max(index + 1, to);
  }
  return { total, passages };
}

/**
 * One passage's text: the three lines of the matched window, each clipped to its own share of the passage budget. A line
 * within its share is shown whole; a longer one is clipped around the earliest query term it holds, so no term is lost
 * because the line above it was long.
 */
function passageOf(lines: readonly string[], folded: readonly string[], terms: readonly string[]): string {
  const shown = lines.map((line, offset) => clipLine(line, folded[offset] ?? "", terms));
  return shown.join("\n");
}

/** One line of a passage, clipped to its share around the first term it holds: at most `LINE_CHARS` characters. */
function clipLine(line: string, folded: string, terms: readonly string[]): string {
  if (line.length <= LINE_CHARS) return line;
  let at = -1;
  for (const term of terms) {
    const found = folded.indexOf(term);
    if (found >= 0 && (at < 0 || found < at)) at = found;
  }
  const start = at < 0 ? 0 : Math.min(at, line.length - LINE_CHARS);
  return clip(line.slice(start), LINE_CHARS);
}
