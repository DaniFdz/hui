/**
 * What `./pages.ts` must do: hold a session's pages inside its bounds, find one by any canonical spelling of its
 * address, and turn a query into non-overlapping passages with the line they start on. Every fixture is built here; no
 * test reads the network or downloads a page.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import { findInPage, PageStore } from "./pages.ts";
import { MAX_PASSAGES, PAGE_CACHE_CHARS, PAGE_CACHE_PAGES, PAGE_CACHE_SESSIONS, PAGE_CACHE_TOTAL_CHARS, PASSAGE_CHARS } from "./types.ts";
import type { CachedPage } from "./types.ts";

/** One cached page, with the fields a test does not care about filled in. */
function cached(url: string, markdown: string, finalUrl = url): CachedPage {
  return { url, finalUrl, title: "A page", publishedAt: null, markdown, truncated: false, fetchedAt: 0 };
}

/** A page of numbered lines, so a passage's starting line can be checked against the text it carries. */
function numbered(fill: (line: string, index: number) => string): CachedPage {
  const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}: nothing here`);
  return cached("https://example.com/long", lines.map(fill).join("\n"));
}

test("a page put for a session is found by its address and by the address it ended on", () => {
  const store = new PageStore();
  const page = cached("https://example.com/start", "# Page\n\nBody text.", "https://example.com/final");
  store.put("s1", page);
  assert.equal(store.size, 1);
  assert.equal(store.get("s1", "https://example.com/start"), page);
  assert.equal(store.get("s1", "https://example.com/final"), page);
  assert.equal(store.get("s1", "https://example.com/elsewhere"), undefined);
  assert.equal(store.get("s2", "https://example.com/start"), undefined);
  // A page fetched again replaces the copy instead of holding both, so the budget is not spent twice on one address.
  const again = cached("https://example.com/start", "A newer body.");
  store.put("s1", again);
  assert.equal(store.get("s1", "https://example.com/start"), again);
  assert.equal(store.get("s1", "https://example.com/final"), undefined);
  store.forget("s1");
  assert.equal(store.size, 0);
  assert.equal(store.get("s1", "https://example.com/start"), undefined);
});

test("every canonical spelling of an address finds the same page", () => {
  const store = new PageStore();
  const page = cached("https://www.example.com/a/?utm_source=newsletter", "Body.");
  store.put("s1", page);
  for (const spelling of [
    "https://example.com/a/",
    "https://example.com/a",
    "https://EXAMPLE.com/a/?utm_medium=email",
    "http://www.example.com/a",
  ]) {
    assert.equal(store.get("s1", spelling), page, `“${spelling}” names the page that was cached`);
  }
});

test("a session keeps only its last pages, evicting the least recently used", () => {
  const store = new PageStore({ pages: 2 });
  const first = cached("https://example.com/1", "one");
  const second = cached("https://example.com/2", "two");
  const third = cached("https://example.com/3", "three");
  store.put("s1", first);
  store.put("s1", second);
  // Reading the first page makes it the most recently used one, so the second is the one that goes.
  assert.equal(store.get("s1", "https://example.com/1"), first);
  store.put("s1", third);
  assert.equal(store.get("s1", "https://example.com/1"), first);
  assert.equal(store.get("s1", "https://example.com/2"), undefined);
  assert.equal(store.get("s1", "https://example.com/3"), third);
});

test("a session's Markdown budget evicts its oldest pages, and a page bigger than the budget is not cached", () => {
  const store = new PageStore({ pages: 10, totalChars: 30 });
  const small = cached("https://example.com/a", "x".repeat(20));
  const larger = cached("https://example.com/b", "y".repeat(20));
  store.put("s1", small);
  store.put("s1", larger);
  assert.equal(store.get("s1", "https://example.com/a"), undefined, "20 + 20 characters do not fit in 30");
  assert.equal(store.get("s1", "https://example.com/b"), larger);

  // A page larger than the whole budget is dropped rather than emptying the cache to hold it.
  store.put("s1", cached("https://example.com/huge", "z".repeat(40)));
  assert.equal(store.get("s1", "https://example.com/b"), larger);
  assert.equal(store.get("s1", "https://example.com/huge"), undefined);
  assert.equal(store.size, 1);
});

test("a page over its own cap is not cached, and the session's other pages stay", () => {
  const store = new PageStore({ pages: 4, chars: 100, totalChars: 1_000 });
  const kept = cached("https://example.com/kept", "k".repeat(100));
  store.put("s1", kept);
  store.put("s1", kept);
  // One character over the page's own cap: the cache cannot hold it, and it does not evict what it does hold for it.
  store.put("s1", cached("https://example.com/over", "o".repeat(101)));
  assert.equal(store.get("s1", "https://example.com/over"), undefined);
  assert.equal(store.get("s1", "https://example.com/kept"), kept);
});

test("a new session past the cap drops the least recently used session", () => {
  const store = new PageStore({ sessions: 2 });
  const one = cached("https://example.com/1", "one");
  const two = cached("https://example.com/2", "two");
  store.put("s1", one);
  store.put("s2", two);
  assert.equal(store.get("s1", "https://example.com/1"), one);
  store.put("s3", cached("https://example.com/3", "three"));
  assert.equal(store.size, 2);
  assert.equal(store.get("s1", "https://example.com/1"), one);
  assert.equal(store.get("s2", "https://example.com/2"), undefined);
  assert.ok(store.get("s3", "https://example.com/3") !== undefined);
});

test("put survives a page it cannot key, and the default bounds hold a page the fetcher allowed", () => {
  const store = new PageStore();
  store.put("s1", cached("", ""));
  assert.equal(store.size, 0);
  const page = cached("https://example.com/ok", "k".repeat(PAGE_CACHE_CHARS));
  store.put("s1", page);
  assert.equal(store.get("s1", "https://example.com/ok"), page, "a page at the fetcher's own cap fits the cache");
  assert.equal(new PageStore().size, 0);
  // The bounds are the numbers the comments and the docs state, in characters.
  assert.equal(PAGE_CACHE_PAGES, 8);
  assert.equal(PAGE_CACHE_CHARS, 512_000);
  assert.equal(PAGE_CACHE_TOTAL_CHARS, 1_000_000);
  assert.equal(PAGE_CACHE_SESSIONS, 32);
  // A page one character over the stored copy's cap is not kept at all.
  store.put("s1", cached("https://example.com/too-long", "k".repeat(PAGE_CACHE_CHARS + 1)));
  assert.equal(store.get("s1", "https://example.com/too-long"), undefined);
});

test("the default session total evicts the oldest page before it is exceeded", () => {
  const store = new PageStore();
  const one = cached("https://example.com/1", "a".repeat(500_000));
  const two = cached("https://example.com/2", "b".repeat(500_000));
  const three = cached("https://example.com/3", "c".repeat(200_000));
  store.put("s1", one);
  store.put("s1", two);
  // 1 000 000 characters are held exactly: a third page makes room by dropping the least recently used one.
  store.put("s1", three);
  assert.equal(store.get("s1", "https://example.com/1"), undefined);
  assert.equal(store.get("s1", "https://example.com/2"), two);
  assert.equal(store.get("s1", "https://example.com/3"), three);
});

test("a find reports every match, with the line the match starts on and the three lines it was decided in", () => {
  const page = numbered((line, index) => {
    if (index === 4) return "line 5: the needle sits here";
    if (index === 9) return "line 10: another needle is down here";
    return line;
  });
  const found = findInPage(page, "needle", 5);
  assert.equal(found.total, 2);
  assert.equal(found.passages.length, 2);
  assert.deepEqual(found.passages[0], {
    line: 5,
    text: "line 5: the needle sits here\nline 6: nothing here\nline 7: nothing here",
  });
  assert.equal(found.passages[1]?.line, 10);
  assert.equal(found.passages[1]?.text, "line 10: another needle is down here\nline 11: nothing here\nline 12: nothing here");
});

test("a passage always holds every term that made it match, terms lines apart included", () => {
  const page = numbered((line, index) => {
    if (index === 4) return "line 5: alpha here";
    if (index === 6) return "line 7: beta here";
    return line;
  });
  const found = findInPage(page, "alpha beta", 3);
  assert.equal(found.total, 1);
  assert.ok(found.passages[0]?.text.includes("alpha here"), "the passage holds the first term");
  assert.ok(found.passages[0]?.text.includes("beta here"), "and the second term that made it a match");
});

test("a find matches its terms in any order", () => {
  const page = numbered((line, index) => (index === 19 ? "line 20: alpha comes before beta" : line));
  const found = findInPage(page, "BETA   alpha", 3);
  assert.equal(found.total, 1);
  assert.equal(found.passages[0]?.line, 20);
});

test("passages do not overlap: a match inside another passage's context is not a second one", () => {
  const page = numbered((line, index) => {
    if (index === 24) return "line 25: needle here";
    if (index === 25) return "line 26: needle again";
    if (index === 30) return "line 31: needle far away";
    return line;
  });
  const found = findInPage(page, "needle", 5);
  assert.equal(found.total, 2);
  assert.deepEqual(found.passages.map((passage) => passage.line), [25, 31]);
});

test("passages are cut to the requested count and to MAX_PASSAGES, while the total counts all of them", () => {
  const page = numbered((line, index) => (index % 3 === 0 ? `line ${index + 1}: needle at ${index + 1}` : line));
  const cut = findInPage(page, "needle", 2);
  assert.equal(cut.total, 14);
  assert.equal(cut.passages.length, 2);
  const capped = findInPage(page, "needle", 50);
  assert.equal(capped.total, 14);
  assert.equal(capped.passages.length, MAX_PASSAGES);
  assert.equal(findInPage(page, "needle", 0).passages.length, 0);
});

test("a passage is clipped to PASSAGE_CHARS and an empty query finds nothing", () => {
  const long = `line 2: needle ${"padding ".repeat(200)}`;
  const page = cached("https://example.com/long", `line 1: nothing here\n${long}\nline 3: nothing here`);
  const found = findInPage(page, "needle", 1);
  assert.equal(found.total, 1);
  assert.ok((found.passages[0]?.text.length ?? 0) <= PASSAGE_CHARS);

  assert.deepEqual(findInPage(page, "", 5), { total: 0, passages: [] });
  assert.deepEqual(findInPage(page, "   \t ", 5), { total: 0, passages: [] });
});

test("a long matched line cannot spend the budget of the lines below it, so every term stays in the passage", () => {
  // The first line is 426 characters with its term at offset 300; the second term sits two lines below it. Clipping the
  // whole window would cut the third line away; each line is clipped on its own instead.
  const long = `${"x".repeat(300)}needle${"x".repeat(120)}`;
  assert.equal(long.length, 426);
  const page = cached("https://example.com/long", `${long}\nline 2: filler\nline 3: beta sits here\nline 4: tail`);

  const found = findInPage(page, "needle beta", 1);

  assert.equal(found.total, 1);
  const text = found.passages[0]?.text ?? "";
  assert.ok(text.includes("needle"), "the term in the long first line survives its clipping");
  assert.ok(text.includes("beta sits here"), "and the term two lines below is not cut away by it");
  assert.ok(text.length <= PASSAGE_CHARS, "the passage still fits the passage budget");
});
