import assert from "node:assert/strict";
import { test } from "vitest";
import { rssItems } from "./feed.ts";

/** The shape `https://www.bing.com/search?q=…&format=rss` answers with, cut to two items. */
const BING_RSS = `<?xml version="1.0" encoding="utf-8" ?>
<rss version="2.0"><channel><title>Bing: typescript satisfies operator</title><link>https://www.bing.com/search?q=typescript+satisfies+operator</link><description>Search results for typescript satisfies operator</description>
<item><title>Documentation - TypeScript 5.0</title><link>https://www.typescriptlang.org/docs/handbook/2/narrowing.html#the-satisfies-operator</link><description>The &quot;satisfies&quot; operator validates the type of an expression against a type, without changing the type of that expression.</description><pubDate>Tue, 14 Mar 2023 11:03:00 GMT</pubDate></item>
<item><title>TypeScript &amp; the satisfies operator</title><link>https://www.bing.com/ck/a?!&amp;&amp;p=8f2c&amp;u=a1aHR0cHM6Ly9leGFtcGxlLmNvbS9zYXRpc2ZpZXM</link><description>Worked examples, one per narrowing case.</description><pubDate>Sun, 10 Mar 2024 09:30:00 GMT</pubDate></item>
</channel></rss>`;

/** A small Atom feed: a self link at feed level, a rel="replies" link before the real one, and an entity in the href. */
const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>HUI releases</title>
  <link rel="self" type="application/atom+xml" href="https://example.com/releases.atom"/>
  <updated>2024-03-10T09:30:00Z</updated>
  <entry>
    <title>HUI 0.3: web &amp; fetch</title>
    <link rel="replies" type="text/html" href="https://example.com/releases/0.3/comments"/>
    <link rel="alternate" type="text/html" href="https://example.com/releases/0.3?utm_source=atom&amp;id=7"/>
    <summary>Web search, web fetch and a page cache: &#39;find&#39; reads what fetch kept.</summary>
    <updated>2024-03-10T09:30:00+02:00</updated>
  </entry>
  <entry>
    <title>Notes with &#x27;quotes&#x27;</title>
    <link href="https://example.com/notes/a-b"/>
    <content type="html">&lt;p&gt;The body of the note.&lt;/p&gt;</content>
  </entry>
</feed>`;

/** Two items and then a third the proxy cut in half, which is what a truncated body looks like. */
const TRUNCATED = `<?xml version="1.0" encoding="utf-8" ?>
<rss version="2.0"><channel>
<item><title>Complete</title><link>https://example.com/complete</link><description>Read in full.</description><pubDate>Mon, 04 Mar 2024 08:00:00 GMT</pubDate></item>
<item><title>Half-written</title><link>https://example.com/half</link><description>Cut off in the middle of a sent`;

test("a Bing RSS excerpt comes back as titles, decoded links, snippets and days", () => {
  const items = rssItems(BING_RSS);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], {
    title: "Documentation - TypeScript 5.0",
    link: "https://www.typescriptlang.org/docs/handbook/2/narrowing.html#the-satisfies-operator",
    description: "The \"satisfies\" operator validates the type of an expression against a type, without changing the type of that expression.",
    pubDate: "2023-03-14",
  });
  // Bing's redirector carries `&amp;&amp;`, which is two ampersands once the entity is decoded.
  assert.equal(items[1]?.link, "https://www.bing.com/ck/a?!&&p=8f2c&u=a1aHR0cHM6Ly9leGFtcGxlLmNvbS9zYXRpc2ZpZXM");
  assert.equal(items[1]?.title, "TypeScript & the satisfies operator");
  assert.equal(items[1]?.description, "Worked examples, one per narrowing case.");
  assert.equal(items[1]?.pubDate, "2024-03-10");
});

test("an Atom entry takes its address from href, its snippet from summary and its day from updated", () => {
  const items = rssItems(ATOM);
  assert.equal(items.length, 2);
  assert.equal(items[0]?.title, "HUI 0.3: web & fetch");
  // `rel="replies"` points at the comment feed, so the `rel="alternate"` link is the entry's own page.
  assert.equal(items[0]?.link, "https://example.com/releases/0.3?utm_source=atom&id=7");
  assert.equal(items[0]?.description, "Web search, web fetch and a page cache: 'find' reads what fetch kept.");
  // The offset is read, not assumed: 09:30+02:00 is still the 10th in UTC.
  assert.equal(items[0]?.pubDate, "2024-03-10");
});

test("an entry with no date is undated rather than dated today", () => {
  const items = rssItems(ATOM);
  assert.equal(items[1]?.title, "Notes with 'quotes'");
  assert.equal(items[1]?.link, "https://example.com/notes/a-b");
  assert.equal(items[1]?.pubDate, null);
});

test("markup a description carries, escaped or wrapped in CDATA, is stripped before anyone reads it", () => {
  const items = rssItems(`<rss version="2.0"><channel>
    <item><title>CDATA</title><link>https://example.com/cdata</link><description><![CDATA[<p>A <b>bold</b> claim &amp; a plain one.</p>]]></description></item>
    <item><title>Escaped</title><link>https://example.com/escaped</link><description>&lt;p&gt;An escaped paragraph, with an &lt;a href="https://example.com/x"&gt;anchor&lt;/a&gt; and a&nbsp;space.&lt;/p&gt;</description></item>
  </channel></rss>`);
  assert.equal(items[0]?.description, "A bold claim & a plain one.");
  // Google News and Hacker News both escape their markup, so an escaped paragraph is read as one, not shown as tags.
  assert.equal(items[1]?.description, "An escaped paragraph, with an anchor and a space.");
});

test("a CDATA section holding a literal closing tag does not end the item it sits in", () => {
  // The description carries `</item>` as its own text: the item's link after it has to still be read, and the second
  // item is still a second item.
  const items = rssItems(`<rss version="2.0"><channel>
    <item><title>First</title><description><![CDATA[a literal </item> inside]]></description><link>https://example.com/one</link></item>
    <item><title>Second</title><link>https://example.com/two</link></item>
  </channel></rss>`);
  assert.equal(items.length, 2);
  assert.equal(items[0]?.link, "https://example.com/one", "the field after the CDATA section was read");
  assert.equal(items[0]?.description, "a literal inside");
  assert.equal(items[1]?.title, "Second");
  assert.equal(items[1]?.link, "https://example.com/two");
  // A CDATA section between items is text too, so an `<item>` written inside one opens nothing.
  assert.deepEqual(rssItems(`<rss version="2.0"><channel><![CDATA[<item><title>Not an item</title></item>]]></channel></rss>`), []);
});

test("a truncated document returns the items before the damage, and never throws", () => {
  const items = rssItems(TRUNCATED);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], { title: "Complete", link: "https://example.com/complete", description: "Read in full.", pubDate: "2024-03-04" });
  // The half-written item keeps what it did write, and says it has no date rather than guessing one.
  assert.equal(items[1]?.title, "Half-written");
  assert.equal(items[1]?.link, "https://example.com/half");
  assert.equal(items[1]?.pubDate, null);
});

test("a document that is not a feed is no items, and never a throw", () => {
  assert.deepEqual(rssItems(""), []);
  assert.deepEqual(rssItems("<html><body><h1>Unfortunately, bots use DuckDuckGo too.</h1></body></html>"), []);
  assert.deepEqual(rssItems("<<<>>>"), []);
  assert.deepEqual(rssItems("<rss><channel><item></item></channel></rss>"), []);
});

test("an item that repeats one field is read to its bound and keeps the first", () => {
  const repeats = Array.from({ length: 40 }, (_, index) => `<title>Title ${index}</title>`).join("");
  const items = rssItems(`<rss version="2.0"><channel><item><link>https://example.com/repeats</link>${repeats}</item></channel></rss>`);
  assert.equal(items.length, 1);
  // The first of an equal priority wins, and the read stops at `MAX_FIELDS` rather than scanning forty element ends.
  assert.equal(items[0]?.title, "Title 0");
  assert.equal(items[0]?.link, "https://example.com/repeats");
});

test("at most 200 items of one document are read", () => {
  const one = (index: number): string => `<item><title>Item ${index}</title><link>https://example.com/${index}</link></item>`;
  const many = `<rss version="2.0"><channel>${Array.from({ length: 260 }, (_, index) => one(index)).join("")}</channel></rss>`;
  const items = rssItems(many);
  assert.equal(items.length, 200);
  assert.equal(items[0]?.title, "Item 0");
  assert.equal(items[199]?.link, "https://example.com/199");
});
