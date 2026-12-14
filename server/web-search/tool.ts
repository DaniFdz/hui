/**
 * What the model reads of the two web tools: the compact answer a `web_search` call is, and the page — or the passages of
 * it — a `web_fetch` call is. It owns the wording, the markers that separate HUI's own words from a page's, the parameter
 * checks the schema cannot make, and the per-session decision of whether a `find` reads a page already held or fetches it.
 *
 * It owns no search, no fetch and no cache: `search.ts` fans out, `fetch.ts` reads one page, `pages.ts` holds the pages a
 * session read and finds passages in them. The shapes and the bounds are `types.ts`'s, and a result's engine ids become
 * names only here, because naming an engine for a person is this module's job.
 *
 * Page-sourced text — a result's title, URL, date, snippet, a page's Markdown, a passage — always travels between
 * `HUI_PAGE_CONTENT` markers carrying a nonce minted for that answer, the same framing the browser tool uses, minted
 * here independently so a page that imitates it can never be mistaken for HUI. HUI's own lines never travel inside them.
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
  searchRequestFrom,
  WebFetchError,
  type CachedPage,
  type SearchOutcome,
  type SearchRequest,
  type SearchResult,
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
      const maxChars = countOf(params["maxChars"], DEFAULT_MARKDOWN_CHARS, MAX_MARKDOWN_CHARS);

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
  if (outcome.skipped.length > 0) {
    lines.push(`Skipped: ${outcome.skipped.map(({ engine, reason }) => `${label(engine)} (${reason})`).join(", ")}.`);
  }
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
  let details: Record<string, unknown> = {};
  if (find === undefined) {
    shown = clip(page.markdown, maxChars);
    if (shown.length < page.markdown.length) {
      lines.push(`The page was cut to ${shown.length} characters: ask for more with maxChars (up to ${MAX_MARKDOWN_CHARS}), or find inside it with find.`);
    }
    details = { truncated: shown.length < page.markdown.length || page.truncated };
  } else {
    const result = findInPage(page, find, count);
    lines.push(`find "${find}": ${result.passages.length} of ${result.total} passage${result.total === 1 ? "" : "s"}`);
    if (result.total === 0) {
      lines.push(`No passage of this page holds those words.`);
    } else {
      if (result.total > result.passages.length) {
        lines.push(`This answer carries ${result.passages.length} of them: ask for more with count (up to ${MAX_PASSAGES} passages).`);
      }
      shown = result.passages.map((passage) => `[line ${passage.line}] ${passage.text}`).join("\n\n");
    }
    details = {
      truncated: page.truncated,
      find: { query: find, total: result.total, lines: result.passages.map((passage) => passage.line) },
    };
  }
  // Nothing page-sourced is worth a marker pair, and an empty pair would only be noise.
  if (shown !== "") lines.push(fenced(originOf(page), shown));

  return {
    text: lines.join("\n"),
    details: {
      url: page.url,
      finalUrl: page.finalUrl,
      title: page.title,
      publishedAt: page.publishedAt,
      markdownChars: page.markdown.length,
      ...details,
      cached,
      ...(page.challenge === undefined ? {} : { challenge: page.challenge }),
      ...(page.shell === true ? { shell: true } : {}),
    },
  };
}

/** HUI's own first line for a page: its title and address, then what the copy is worth. */
function headerOf(page: CachedPage, options: { cached: boolean; now: number }): string {
  const title = page.title.trim() === "" ? page.finalUrl : page.title.trim();
  const facts: string[] = [];
  if (page.publishedAt !== null) facts.push(`published ${page.publishedAt}`);
  facts.push(`${page.markdown.length} characters`);
  // The cache's age is stated rather than implied: a page read five minutes ago is not the page as it is now.
  facts.push(options.cached ? `from the page cache, ${ageOf(options.now - page.fetchedAt)}` : "fetched just now");
  return `web_fetch: "${title}" — ${page.finalUrl} (${facts.join(", ")})`;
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

/** The words a `find` looks for, refused when they cannot be a find: a phrase of 1 to `MAX_FIND_CHARS` characters. */
function findIn(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new WebFetchError("bad-url", "find takes the words to look for in the page.");
  const text = value.trim();
  if (text === "") return undefined;
  if (text.length > MAX_FIND_CHARS) throw new WebFetchError("bad-url", `find takes at most ${MAX_FIND_CHARS} characters.`);
  return text;
}
