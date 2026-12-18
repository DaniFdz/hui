import assert from "node:assert/strict";
import { test } from "vitest";
import { SOURCES, sourcesFor, type SearchSource } from "./adapters.ts";
import { HUI_USER_AGENT, MAX_SNIPPET_CHARS, WebFetchError, type SearchHit } from "./types.ts";

/** The headers every feed source names itself with, and the two JSON APIs' own. */
const RSS_HEADERS = { "user-agent": HUI_USER_AGENT, accept: "application/rss+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.8" };
const JSON_HEADERS = { "user-agent": HUI_USER_AGENT, accept: "application/json" };

/** The shape `https://www.bing.com/search?q=…&format=rss` answers with, cut to three items. */
const BING_RSS = `<?xml version="1.0" encoding="utf-8" ?>
<rss version="2.0"><channel><title>Bing: typescript satisfies</title><link>https://www.bing.com/search?q=typescript+satisfies</link>
<item><title>Documentation - TypeScript 5.0</title><link>https://www.typescriptlang.org/docs/handbook/2/narrowing.html</link><description>The &quot;satisfies&quot; operator validates an expression against a type.</description><pubDate>Tue, 14 Mar 2023 11:03:00 GMT</pubDate></item>
<item><title>Open this in the app</title><link>javascript:void(0)</link><description>A link that is not a page.</description><pubDate>Tue, 14 Mar 2023 11:03:00 GMT</pubDate></item>
<item><title>TypeScript &amp; the satisfies operator</title><link>https://example.com/satisfies</link><description>Worked examples, one per narrowing case.</description><pubDate>Sun, 10 Mar 2024 09:30:00 GMT</pubDate></item>
</channel></rss>`;

/** `https://www.bing.com/news/search?q=…&format=rss` answers in the same RSS shape, with a source in the description. */
const BING_NEWS_RSS = `<?xml version="1.0" encoding="utf-8" ?>
<rss version="2.0"><channel><title>typescript satisfies - Bing News</title><link>https://www.bing.com/news/search?q=typescript+satisfies</link>
<item><title>TypeScript 5.5 ships inferred type predicates</title><link>https://example.com/news/ts-5-5</link><description>Inferred type predicates close a long-standing gap in narrowing.</description><pubDate>Fri, 21 Jun 2024 06:12:00 GMT</pubDate></item>
<item><title>Why satisfies beats a type annotation</title><link>https://example.com/news/satisfies</link><description>An annotation widens; satisfies checks without widening.</description><pubDate>Thu, 20 Jun 2024 12:00:00 GMT</pubDate></item>
<item><title>Narrowing, in one page</title><link>https://example.com/news/narrowing</link><description>Every narrowing form TypeScript has, with an example each.</description><pubDate>Wed, 19 Jun 2024 09:00:00 GMT</pubDate></item>
</channel></rss>`;

/** `action=query&list=search&formatversion=2` answers with the page titles and an HTML snippet carrying `searchmatch`. */
const WIKIPEDIA_JSON = JSON.stringify({
  batchcomplete: true,
  query: {
    searchinfo: { totalhits: 3412 },
    search: [
      { ns: 0, title: "TypeScript", pageid: 37428471, size: 91842, wordcount: 8100, snippet: "<span class=\"searchmatch\">TypeScript</span> is a free and open-source high-level programming language.", timestamp: "2024-02-01T10:00:00Z" },
      { ns: 0, title: "Borrow checker", pageid: 45120001, size: 20110, wordcount: 2400, snippet: "The <span class=\"searchmatch\">borrow</span> checker enforces Rust&#39;s ownership rules.", timestamp: "2024-02-02T11:00:00Z" },
      { ns: 0, title: "Structural type system", pageid: 31100455, size: 15400, wordcount: 1900, snippet: "A <span class=\"searchmatch\">structural</span> type system compares shapes, not names.", timestamp: "2024-02-03T12:00:00Z" },
    ],
  },
});

/** `hn.algolia.com/api/v1/search` answers with hits that may have no address, text or points of their own. */
const HACKER_NEWS_JSON = JSON.stringify({
  hits: [
    { objectID: "40123456", title: "Rust ownership in practice", url: "https://example.com/rust-ownership", author: "pg", points: 312, story_text: "<p>A walk through <b>borrow</b> checking.</p>", comment_text: null, created_at: "2024-03-05T10:00:00Z" },
    { objectID: "40123457", title: "Ask HN: What did `satisfies` change for you?", url: null, author: "patio11", points: 42, story_text: null, comment_text: null, created_at: "2024-03-04T09:15:00Z" },
    { objectID: "40123458", title: null, story_title: "Show HN: A narrower TypeScript", url: "https://example.com/show-hn", author: "simonw", points: 7, story_text: null, comment_text: "<p>Ran it on a 40k-line <i>monorepo</i> and it held.</p>", created_at: "2024-03-03T08:00:00Z" },
  ],
});

/** The query every request and parse test asks in, unless it is testing the language. */
const QUERY = { query: "typescript satisfies", lang: "en", count: 5 } as const;

/** One source by id, which is what a caller that asks a category ends up with. */
function source(id: string): SearchSource {
  const found = SOURCES.find((candidate) => candidate.id === id);
  assert.ok(found, `no source is called ${id}`);
  return found;
}

test("the table is the four measured sources, in the order a call asks them", () => {
  assert.deepEqual(
    SOURCES.map(({ id, label, categories, pacingMs }) => ({ id, label, categories, pacingMs })),
    [
      { id: "bing-rss", label: "Bing", categories: ["general"], pacingMs: 300 },
      { id: "wikipedia", label: "Wikipedia", categories: ["general", "tech"], pacingMs: 400 },
      { id: "hackernews", label: "Hacker News", categories: ["general", "tech"], pacingMs: 300 },
      { id: "bing-news-rss", label: "Bing News", categories: ["news"], pacingMs: 400 },
    ],
  );
});

test("a category is answered by every source that serves it, in the table's order", () => {
  assert.deepEqual(sourcesFor("general").map((entry) => entry.id), ["bing-rss", "wikipedia", "hackernews"]);
  assert.deepEqual(sourcesFor("news").map((entry) => entry.id), ["bing-news-rss"]);
  assert.deepEqual(sourcesFor("tech").map((entry) => entry.id), ["wikipedia", "hackernews"]);
});

test("Bing's request is the RSS endpoint, with the site filter written into the query as Bing words it", () => {
  assert.deepEqual(source("bing-rss").request({ ...QUERY, site: "example.com" }), {
    url: "https://www.bing.com/search?q=typescript%20satisfies%20site%3Aexample.com&format=rss",
    method: "GET",
    headers: RSS_HEADERS,
  });
  assert.deepEqual(source("bing-rss").request({ query: "rust", lang: "en-GB", count: 3 }), {
    url: "https://www.bing.com/search?q=rust&format=rss",
    method: "GET",
    headers: RSS_HEADERS,
  });
});

test("Bing News' request is its own news endpoint", () => {
  assert.deepEqual(source("bing-news-rss").request(QUERY), {
    url: "https://www.bing.com/news/search?q=typescript%20satisfies&format=rss",
    method: "GET",
    headers: RSS_HEADERS,
  });
});

test("Wikipedia's request asks the language's own host for the count, and names HUI in its agent", () => {
  assert.deepEqual(source("wikipedia").request({ ...QUERY, lang: "fr-FR", count: 7 }), {
    url: "https://fr.wikipedia.org/w/api.php?action=query&list=search&srsearch=typescript%20satisfies&srlimit=7&format=json&formatversion=2",
    method: "GET",
    headers: JSON_HEADERS,
  });
  // Wikimedia answers 429 to a generic agent, which is why this engine's headers are the only ones that matter.
  assert.equal(source("wikipedia").request(QUERY).headers?.["user-agent"], HUI_USER_AGENT);
});

test("Hacker News' request asks Algolia for the count, with its full search intact", () => {
  assert.deepEqual(source("hackernews").request({ query: "rust ownership", lang: "en", count: 3 }), {
    url: "https://hn.algolia.com/api/v1/search?query=rust%20ownership&hitsPerPage=3",
    method: "GET",
    headers: JSON_HEADERS,
  });
});

test("a source refuses a query it cannot take, and says which", () => {
  for (const entry of SOURCES) {
    assert.throws(
      () => entry.request({ query: "   ", lang: "en", count: 5 }),
      (error: unknown) => error instanceof WebFetchError && error.code === "bad-url",
      `${entry.id} took an empty query`,
    );
  }
  // Wikipedia has no host for a language tag that is not two letters.
  assert.throws(
    () => source("wikipedia").request({ query: "rust", lang: "e", count: 5 }),
    (error: unknown) => error instanceof WebFetchError && error.code === "bad-url",
  );
});

test("Bing's parser drops a link that is not a page and ranks what is left from 1", () => {
  const hits = source("bing-rss").parse(BING_RSS, QUERY);
  assert.equal(hits.length, 2);
  assert.deepEqual(hits[0], {
    title: "Documentation - TypeScript 5.0",
    url: "https://www.typescriptlang.org/docs/handbook/2/narrowing.html",
    date: "2023-03-14",
    snippet: "The \"satisfies\" operator validates an expression against a type.",
    engine: "bing-rss",
    rank: 1,
    query: "typescript satisfies",
  });
  assert.equal(hits[1]?.title, "TypeScript & the satisfies operator");
  assert.equal(hits[1]?.url, "https://example.com/satisfies");
  assert.equal(hits[1]?.rank, 2);
  assert.equal(hits[1]?.date, "2024-03-10");
});

test("Bing News' parser reads its feed like any other RSS document", () => {
  const hits = source("bing-news-rss").parse(BING_NEWS_RSS, QUERY);
  assert.equal(hits.length, 3);
  assert.equal(hits[0]?.title, "TypeScript 5.5 ships inferred type predicates");
  assert.equal(hits[0]?.snippet, "Inferred type predicates close a long-standing gap in narrowing.");
  assert.equal(hits[0]?.date, "2024-06-21");
  assert.equal(hits[1]?.title, "Why satisfies beats a type annotation");
  // A link that is not Bing's redirector is the page itself, and is left as the feed wrote it.
  assert.equal(hits[0]?.url, "https://example.com/news/ts-5-5");
  assert.deepEqual(hits.map((hit) => hit.rank), [1, 2, 3]);
  assert.deepEqual(hits.map((hit) => hit.engine), ["bing-news-rss", "bing-news-rss", "bing-news-rss"]);
});

test("Bing News' parser answers with the publisher's page a redirector link names", () => {
  const publisher = "https://www.rfi.fr/en/international/20240621-typescript-satisfies";
  const body = `<rss version="2.0"><channel><title>typescript satisfies - Bing News</title>
<item><title>TypeScript 5.5 ships inferred type predicates</title><link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;aid=&amp;tid=abc&amp;url=${encodeURIComponent(publisher)}&amp;c=1&amp;mkt=en-us</link><description>Inferred type predicates close a long-standing gap in narrowing.</description><pubDate>Fri, 21 Jun 2024 06:12:00 GMT</pubDate></item>
<item><title>Why satisfies beats a type annotation</title><link>https://example.com/news/satisfies</link><description>An annotation widens; satisfies checks without widening.</description><pubDate>Thu, 20 Jun 2024 12:00:00 GMT</pubDate></item>
<item><title>A redirector with no target</title><link>http://www.bing.com/news/apiclick.aspx?tid=def</link><description>A link that names no page of its own.</description><pubDate>Wed, 19 Jun 2024 09:00:00 GMT</pubDate></item>
</channel></rss>`;
  const hits = source("bing-news-rss").parse(body, QUERY);
  assert.equal(hits.length, 3);
  // The redirector's `url` parameter is the article, canonicalized like every other link.
  assert.equal(hits[0]?.url, publisher);
  // A plain link is the page already, so it stays as it is.
  assert.equal(hits[1]?.url, "https://example.com/news/satisfies");
  // A redirector with nothing to unwrap is kept as the feed wrote it rather than dropped.
  assert.equal(hits[2]?.url, "http://www.bing.com/news/apiclick.aspx?tid=def");
});

test("Wikipedia's parser turns each hit into an article address and strips the highlight markup", () => {
  const hits = source("wikipedia").parse(WIKIPEDIA_JSON, { ...QUERY, lang: "en-GB" });
  assert.equal(hits.length, 3);
  assert.deepEqual(hits[0], {
    title: "TypeScript",
    url: "https://en.wikipedia.org/wiki/TypeScript",
    // `list=search` dates the last edit, not the publication, so Wikipedia's hits are undated on purpose.
    date: null,
    snippet: "TypeScript is a free and open-source high-level programming language.",
    engine: "wikipedia",
    rank: 1,
    query: "typescript satisfies",
  });
  // An article title with a space is one path segment, encoded.
  assert.equal(hits[1]?.url, "https://en.wikipedia.org/wiki/Borrow%20checker");
  assert.equal(hits[1]?.snippet, "The borrow checker enforces Rust's ownership rules.");
  assert.equal(hits[2]?.title, "Structural type system");
  assert.deepEqual(hits.map((hit) => hit.rank), [1, 2, 3]);
});

test("Hacker News' parser falls back to the discussion, the story title and the points it has", () => {
  const hits = source("hackernews").parse(HACKER_NEWS_JSON, { query: "rust", lang: "en", count: 3 });
  assert.equal(hits.length, 3);
  assert.deepEqual(hits[0], {
    title: "Rust ownership in practice",
    url: "https://example.com/rust-ownership",
    date: "2024-03-05",
    snippet: "A walk through borrow checking.",
    engine: "hackernews",
    rank: 1,
    query: "rust",
  });
  // A hit with no address of its own is its discussion.
  assert.equal(hits[1]?.url, "https://news.ycombinator.com/item?id=40123457");
  assert.equal(hits[1]?.snippet, "42 points by patio11");
  assert.equal(hits[1]?.date, "2024-03-04");
  // A hit with no title of its own takes the story's, and its comment is the snippet.
  assert.equal(hits[2]?.title, "Show HN: A narrower TypeScript");
  assert.equal(hits[2]?.snippet, "Ran it on a 40k-line monorepo and it held.");
  assert.deepEqual(hits.map((hit) => hit.rank), [1, 2, 3]);
});

test("no parser throws on a body that is not what it asked for", () => {
  const challenge = "<!DOCTYPE html><html><body><h1>Unfortunately, bots use DuckDuckGo too.</h1></body></html>";
  for (const entry of SOURCES) {
    assert.deepEqual(entry.parse(challenge, QUERY), [], `${entry.id} read hits out of a challenge page`);
    assert.deepEqual(entry.parse("", QUERY), [], `${entry.id} read hits out of an empty body`);
  }
  assert.deepEqual(source("wikipedia").parse("{\"query\":{\"search\":[null,3,{\"title\":\"\"}]}}", QUERY), []);
  assert.deepEqual(source("hackernews").parse("{\"hits\":\"none\"}", QUERY), []);
  assert.deepEqual(source("hackernews").parse("{\"hits\":[{\"title\":\"no address\",\"url\":null}]}", QUERY), []);
});

test("a snippet is bounded to what a citation may cost a conversation", () => {
  const long = "a".repeat(MAX_SNIPPET_CHARS * 2);
  const body = `<rss version="2.0"><channel><item><title>Long</title><link>https://example.com/long</link><description>${long}</description></item></channel></rss>`;
  const hits: SearchHit[] = source("bing-rss").parse(body, QUERY);
  assert.equal(hits[0]?.snippet.length, MAX_SNIPPET_CHARS);
});
