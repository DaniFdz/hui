/**
 * What the model reads of the two web tools: the compact answer a `web_search` call is, and the page — or the passages of
 * it — a `web_fetch` call is. It owns the wording, the markers that separate HUI's own words from a page's, the parameter
 * checks the schema cannot make, and the per-session decision of whether a `find` reads a page already held or fetches it.
 *
 * It owns no search, no fetch and no cache: `search.ts` fans out, `fetch.ts` reads one page, `pages.ts` holds the pages a
 * session read and finds passages in them. The shapes and the bounds are `types.ts`'s, and a result's engine ids become
 * names only here, because naming an engine for a person is this module's job.
 *
 * Page-sourced text — a result's title, URL, date, snippet, a page's title and Markdown, a passage — always travels
 * between `HUI_PAGE_CONTENT` markers carrying a nonce minted for that answer, the same framing the browser tool uses,
 * minted here independently so a page that imitates it can never be mistaken for HUI. HUI's own lines never travel
 * inside them, and what HUI's own first line states is what HUI computed — the address that served the page, its date,
 * the sizes of the copy and how old the copy is — never a word a page wrote.
 */
import { randomBytes } from "node:crypto";
import { findInPage, type PageStore } from "./pages.ts";
import { createSearch, type SearchDeps } from "./search.ts";
import { createFetcher, type FetchDeps } from "./fetch.ts";
import { clip } from "./text.ts";
import {
  countOf,
  DEFAULT_MARKDOWN_CHARS,
  MAX_MARKDOWN_CHARS,
  MAX_PASSAGES,
  MAX_SNIPPET_CHARS,
  MIN_MARKDOWN_CHARS,
  searchRequestFrom,
  WebFetchError,
  type CachedPage,
  type SearchOutcome,
  type SearchRequest,
  type SearchResult,
  type SkippedSource,
} from "./types.ts";

/** How much of a page a `find` may look for: a phrase, not a paragraph. */
const MAX_FIND_CHARS = 200;

export type WebToolContext = { sessionId: string; signal?: AbortSignal | undefined };
export type WebToolResult = { text: string; details: Record<string, unknown> };

export function createWebTools(deps: { search: SearchDeps; fetch: FetchDeps; pages: PageStore; labels: Map<string, string> }): {
  search: (params: Record<string, unknown>, context: WebToolContext) => Promise<WebToolResult>;
  fetch: (params: Record<string, unknown>, context: WebToolContext) => Promise<WebToolResult>;
} {
  const search = createSearch(deps.search);
  const fetcher = createFetcher(deps.fetch);
  /** An engine's name as a person reads it; an id HUI does not know is shown as the id it is. */
  const label = (id: string): string => deps.labels.get(id) ?? id;

  return {
    async search(params, context) {
      const request = searchRequestFrom(params);
      const outcome = await search(request, context.signal);
      return writeSearch(request, outcome, label);
    },

    async fetch(params, context) {
      const url = typeof params["url"] === "string" ? params["url"].trim() : "";
      if (url === "") throw new WebFetchError("bad-url", "web_fetch needs a URL to read.");
      const find = findIn(params["find"]);
      const count = countOf(params["count"], MAX_PASSAGES, MAX_PASSAGES);
      const maxChars = Math.max(MIN_MARKDOWN_CHARS, countOf(params["maxChars"], DEFAULT_MARKDOWN_CHARS, MAX_MARKDOWN_CHARS));

      // A `find` reads the page this session already has; only a page it has not read costs a request.
      let page = find === undefined ? undefined : deps.pages.get(context.sessionId, url);
      const cached = page !== undefined;
      if (page === undefined) {
        page = (await fetcher(url, { signal: context.signal })).page;
        deps.pages.put(context.sessionId, page);
      }
      return writePage(page, { cached, find, count, maxChars, now: deps.fetch.now() });
    },
  };
}

/** One search as the model reads it: HUI's first line, what was skipped, then every result between the markers. */
function writeSearch(request: SearchRequest, outcome: SearchOutcome, label: (id: string) => string): WebToolResult {
  const queries = request.queries.map((query) => `"${query}"`).join(", ");
  const engines = outcome.engines.map(label);
  const found = outcome.results.length;
  const summary = found === 0
    ? engines.length === 0 ? "no results, and no source answered" : `no results from ${engines.join(", ")}`
    : `${found} result${found === 1 ? "" : "s"} from ${engines.join(", ")}`;
  const lines = [`web_search: ${queries} — ${summary}${outcome.cached ? " (cached)" : ""}`];
  // A source that answered one query and refused another is in both lists: it is not `Skipped:` beside its own results,
  // which reads as if it contributed nothing, and `Skipped:` stays for the engines this answer got nothing from.
  const answered = new Set(outcome.engines);
  const absent = outcome.skipped.filter(({ engine }) => !answered.has(engine));
  const incomplete = outcome.skipped.filter(({ engine }) => answered.has(engine));
  const named = (source: SkippedSource): string => `${label(source.engine)} (${source.reason})`;
  if (absent.length > 0) lines.push(`Skipped: ${absent.map(named).join(", ")}.`);
  if (incomplete.length > 0) lines.push(`Incomplete: ${incomplete.map(named).join(", ")}.`);
  // The marker's origin is a host for a page — the one that served it — and this tool's own name for a mixed answer,
  // since a fused result is assembled from several sites and belongs to none of them.
  if (found > 0) lines.push(fenced("web-search", outcome.results.map((result, index) => entry(result, index + 1, label)).join("\n")));
  return {
    text: lines.join("\n"),
    details: {
      results: outcome.results.map((result) => ({ ...result, engines: result.engines.map(label) })),
      engines,
      skipped: outcome.skipped.map(({ engine, reason }) => ({ engine: label(engine), reason })),
      cached: outcome.cached,
    },
  };
}

/** One numbered result: its card on a line, then its snippet indented under it. */
function entry(result: SearchResult, index: number, label: (id: string) => string): string {
  const title = result.title.trim() === "" ? result.url : result.title.trim();
  const date = result.date === null ? "" : ` (${result.date})`;
  const head = `${index}. ${title} — ${result.url}${date} [${result.engines.map(label).join(", ")}]`;
  const snippet = clip(result.snippet.trim(), MAX_SNIPPET_CHARS);
  if (snippet === "") return head;
  return `${head}\n${snippet.split("\n").map((line) => `  ${line}`).join("\n")}`;
}

/** One page, or the passages of it a `find` asked for, as the model reads it. */
function writePage(page: CachedPage, options: { cached: boolean; find: string | undefined; count: number; maxChars: number; now: number }): WebToolResult {
  const { cached, find, count, maxChars } = options;
  const lines: string[] = [headerOf(page, { cached, now: options.now })];
  // A challenge or a shell is the answer to the page, not a footnote: it comes before anything the page says.
  if (page.challenge !== undefined) {
    lines.push(`This page is a ${page.challenge} antibot challenge rather than content: open it with the browser tool's open, and web_fetch will not retry it.`);
  } else if (page.shell === true) {
    lines.push("This page is a JavaScript shell rather than prose: open it with the browser tool's open, and web_fetch will not retry it.");
  }

  let shown = "";
  /** The characters of the page this answer returns: a `find` counts its passage texts, never HUI's own line labels. */
  let returned = 0;
  let found: Record<string, unknown> = {};
  if (find === undefined) {
    // The stored copy is the cache's; what comes back is this call's budget clipped out of it.
    shown = clip(page.markdown, maxChars);
    returned = shown.length;
    if (shown.length < page.markdown.length) {
      // Asking for more only helps while the call's budget is below its ceiling: at the ceiling there is nothing more
      // to ask for, and the only way further is `find` inside the stored copy.
      lines.push(maxChars < MAX_MARKDOWN_CHARS
        ? `The page was cut to ${shown.length} characters: ask for more with maxChars (up to ${MAX_MARKDOWN_CHARS}), or find inside it with find.`
        : `The page was cut to ${shown.length} characters: find inside it with find.`);
    }
  } else {
    const result = findInPage(page, find, count);
    lines.push(`find "${find}": ${result.passages.length} of ${result.total} passage${result.total === 1 ? "" : "s"}`);
    if (result.total === 0) {
      // A `find` reads the copy the cache kept, so when that copy was cut the answer cannot claim the page lacks the
      // words: it says how far the copy reached instead.
      lines.push(page.truncated
        ? `No passage of the copy HUI holds holds those words: the copy is limited to ${page.markdown.length} characters of the page.`
        : "No passage of this page holds those words.");
    } else {
      if (result.total > result.passages.length) {
        lines.push(`This answer carries ${result.passages.length} of them: ask for more with count (up to ${MAX_PASSAGES} passages).`);
      }
      shown = result.passages.map((passage) => `[line ${passage.line}] ${passage.text}`).join("\n\n");
      returned = result.passages.reduce((total, passage) => total + passage.text.length, 0);
    }
    found = { find: { query: find, total: result.total, lines: result.passages.map((passage) => passage.line) } };
  }
  // The page's own title is the page's words, so it goes inside the markers with its text and never on HUI's first line.
  const title = page.title.trim();
  const framed = shown === "" ? "" : title === "" ? shown : `title: ${title}\n\n${shown}`;
  // Nothing page-sourced is worth a marker pair, and an empty pair would only be noise.
  if (framed !== "") lines.push(fenced(originOf(page), framed));

  return {
    text: lines.join("\n"),
    details: {
      url: page.url,
      finalUrl: page.finalUrl,
      title: page.title,
      publishedAt: page.publishedAt,
      /** The stored copy's length, and how much of the page this answer handed back. */
      markdownChars: page.markdown.length,
      /** How many characters of page text this answer returned: the Markdown for a page, the passage texts for a
       *  `find`, without HUI's own line labels or the `title:` line. */
      returnedChars: returned,
      /** The stored copy was cut, either by the cache's cap or by the byte cap of the download. */
      truncated: page.truncated,
      /** What came back is shorter than the stored copy, because the call's `maxChars` cut it. */
      cut: find === undefined && shown.length < page.markdown.length,
      ...found,
      cached,
      ...(page.challenge === undefined ? {} : { challenge: page.challenge }),
      ...(page.shell === true ? { shell: true } : {}),
    },
  };
}

/**
 * HUI's own first line for a page: facts HUI computed — the address that served it, its publication day, the size of
 * the copy HUI holds and how old that copy is. The page's title is the page's own words and does not appear here.
 */
function headerOf(page: CachedPage, options: { cached: boolean; now: number }): string {
  const facts: string[] = [];
  if (page.publishedAt !== null) facts.push(`published ${page.publishedAt}`);
  facts.push(`${page.markdown.length} characters`);
  // The cache's age is stated rather than implied: a page read five minutes ago is not the page as it is now.
  facts.push(options.cached ? `from the page cache, ${ageOf(options.now - page.fetchedAt)}` : "fetched just now");
  return `web_fetch: ${page.finalUrl} (${facts.join(", ")})`;
}

/** One page's text between HUI's markers, the closing one carrying the same nonce the opening one does. */
function fenced(origin: string, text: string): string {
  const nonce = randomBytes(8).toString("hex");
  return `--- HUI_PAGE_CONTENT nonce=${nonce} origin=${origin} ---\n${text}\n--- END_HUI_PAGE_CONTENT nonce=${nonce} ---`;
}

/** The origin a page's text is attributed to: the host it came from, never the path or its parameters. */
function originOf(page: CachedPage): string {
  try {
    return new URL(page.finalUrl).host;
  } catch {
    return "unknown";
  }
}

/** How old a cached copy is, in the coarsest unit that still says something: it is read by a model, not displayed. */
function ageOf(milliseconds: number): string {
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} old`;
  const hours = Math.round(minutes / 60);
  return `${hours} hour${hours === 1 ? "" : "s"} old`;
}

/**
 * The words a `find` looks for, refused when they cannot be a find: a phrase of 1 to `MAX_FIND_CHARS` characters. An
 * absent `find` is no find at all; a `find` spelled as blanks is refused rather than read as one, because a caller
 * that asked for a passage must not be handed the whole page instead.
 */
function findIn(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new WebFetchError("bad-url", "find takes the words to look for in the page.");
  const text = value.trim();
  if (text === "") throw new WebFetchError("bad-url", "find needs the words to look for in the page: leave find out to read the whole page.");
  if (text.length > MAX_FIND_CHARS) throw new WebFetchError("bad-url", `find takes at most ${MAX_FIND_CHARS} characters.`);
  return text;
}
