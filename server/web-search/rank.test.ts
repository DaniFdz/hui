import assert from "node:assert/strict";
import { test } from "vitest";
import { RRF_K, fuse } from "./rank.ts";
import type { SearchHit } from "./types.ts";

/** One hit as an adapter hands it over, with only what a test cares about spelled out. */
function hit(spec: Partial<SearchHit> & { url: string }): SearchHit {
  return { title: "A title", date: null, snippet: "A snippet.", engine: "bing-rss", rank: 1, query: "query", ...spec };
}

const urls = (hits: SearchHit[], options: { count: number; after?: string; site?: string }): string[] =>
  fuse(hits, options).map((result) => result.url);

test("two engines finding one page give one result that names both, and it outranks a single first place", () => {
  const results = fuse([
    hit({ url: "https://example.com/a", engine: "bing-rss", rank: 3 }),
    // The same page, spelled with a trailing slash by another engine: one page, two weights.
    hit({ url: "https://example.com/a/", engine: "wikipedia", rank: 4 }),
    hit({ url: "https://example.com/b", engine: "bing-rss", rank: 1 }),
  ], { count: 10 });
  assert.equal(results.length, 2);
  assert.deepEqual(results[0], {
    title: "A title",
    url: "https://example.com/a",
    date: null,
    snippet: "A snippet.",
    engines: ["bing-rss", "wikipedia"],
  });
  // 1/63 + 1/64 is worth more than a single 1/61: being found twice beats being found once, first.
  assert.equal(results[1]?.url, "https://example.com/b");
});

test("the same page from two queries keeps both ranks, and its engine is named once", () => {
  const results = fuse([
    hit({ url: "https://example.com/a", query: "first", rank: 2 }),
    hit({ url: "https://example.com/a", query: "second", rank: 5 }),
    hit({ url: "https://example.com/b", query: "first", rank: 1 }),
  ], { count: 10 });
  assert.equal(results.length, 2);
  assert.equal(results[0]?.url, "https://example.com/a");
  // 1/62 + 1/65 beats the 1/61 the other page has from one query.
  assert.equal(results[1]?.url, "https://example.com/b");
  assert.deepEqual(results[0]?.engines, ["bing-rss"]);
});

test("an equal score goes to the fresher page, and an undated one behind both", () => {
  const results = fuse([
    hit({ url: "https://example.com/old", date: "2023-01-01" }),
    hit({ url: "https://example.com/new", date: "2024-06-01" }),
    hit({ url: "https://example.com/undated" }),
  ], { count: 10 });
  assert.deepEqual(results.map((result) => result.url), [
    "https://example.com/new",
    "https://example.com/old",
    "https://example.com/undated",
  ]);
  assert.deepEqual(results.map((result) => result.date), ["2024-06-01", "2023-01-01", null]);
});

test("after drops what is provably older, and keeps an undated hit that cannot be shown to be", () => {
  const results = fuse([
    hit({ url: "https://example.com/old", date: "2020-01-01", rank: 1 }),
    hit({ url: "https://example.com/new", date: "2024-05-01", rank: 3 }),
    hit({ url: "https://example.com/undated", rank: 2 }),
  ], { count: 10, after: "2024-01-01" });
  assert.deepEqual(results.map((result) => result.url), ["https://example.com/undated", "https://example.com/new"]);
  // The day itself is not older than the day asked for.
  assert.deepEqual(urls([hit({ url: "https://example.com/same-day", date: "2024-01-01" })], { count: 10, after: "2024-01-01" }), [
    "https://example.com/same-day",
  ]);
});

test("site keeps that host and its subdomains, and drops every other host", () => {
  const results = fuse([
    hit({ url: "https://example.com/a" }),
    hit({ url: "https://docs.example.com/b" }),
    hit({ url: "https://other.com/c" }),
    // A host that merely ends with the site's letters is not a subdomain of it.
    hit({ url: "https://notexample.com/d" }),
  ], { count: 10, site: "example.com" });
  assert.deepEqual(results.map((result) => result.url).sort(), ["https://docs.example.com/b", "https://example.com/a"]);
});

test("count cuts the list after it is ordered", () => {
  const results = fuse([
    hit({ url: "https://example.com/1", rank: 1 }),
    hit({ url: "https://example.com/2", rank: 2 }),
    hit({ url: "https://example.com/3", rank: 3 }),
  ], { count: 2 });
  assert.deepEqual(results.map((result) => result.url), ["https://example.com/1", "https://example.com/2"]);
  assert.deepEqual(fuse([hit({ url: "https://example.com/1" })], { count: 0 }), []);
});

test("the card comes from the occurrence that ranked best, a longer snippet breaking a tie", () => {
  const best = fuse([
    hit({ url: "https://example.com/a", rank: 5, title: "Fifth", snippet: "Short." }),
    hit({ url: "https://example.com/a", rank: 1, title: "First", snippet: "A much longer snippet." }),
  ], { count: 10 });
  assert.equal(best[0]?.title, "First");
  assert.equal(best[0]?.snippet, "A much longer snippet.");

  const tied = fuse([
    hit({ url: "https://example.com/a", rank: 2, engine: "bing-rss", title: "Terse", snippet: "Short." }),
    hit({ url: "https://example.com/a", rank: 2, engine: "wikipedia", title: "Fuller", snippet: "A much longer snippet." }),
  ], { count: 10 });
  assert.equal(tied[0]?.title, "Fuller");
  assert.equal(tied[0]?.snippet, "A much longer snippet.");
  assert.deepEqual(tied[0]?.engines, ["bing-rss", "wikipedia"]);
});

test("the date a merged page carries is the newest any finder gave it", () => {
  const results = fuse([
    hit({ url: "https://example.com/a", date: "2022-01-01", rank: 1 }),
    hit({ url: "https://example.com/a", date: "2024-01-01", engine: "wikipedia", rank: 4 }),
    hit({ url: "https://example.com/a", date: "2023-06-01", engine: "hackernews", rank: 2 }),
  ], { count: 10 });
  assert.equal(results[0]?.date, "2024-01-01");
});

test("the key is what merges hits, so www, a trailing slash and the scheme cannot split one page", () => {
  const results = fuse([
    hit({ url: "https://www.example.com/a/?utm_source=x", engine: "bing-rss", rank: 2 }),
    hit({ url: "http://example.com/a", engine: "wikipedia", rank: 3 }),
  ], { count: 10 });
  assert.equal(results.length, 1);
  assert.deepEqual(results[0]?.engines, ["bing-rss", "wikipedia"]);
  // The best occurrence's own spelling is the address a reader is sent to.
  assert.equal(results[0]?.url, "https://www.example.com/a/");
});

test("an address that is not a page is not a result, and fusion never throws on one", () => {
  assert.deepEqual(fuse([hit({ url: "javascript:void(0)" }), hit({ url: "" })], { count: 10 }), []);
  assert.deepEqual(fuse([], { count: 10 }), []);
  assert.equal(RRF_K, 60);
});
