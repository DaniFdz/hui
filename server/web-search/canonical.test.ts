import assert from "node:assert/strict";
import { test } from "vitest";
import { canonicalKey, canonicalUrl } from "./canonical.ts";

test("a canonical address is absolute, lowercased and stripped of its tracking parameters", () => {
  assert.equal(
    canonicalUrl("HTTPS://WWW.Example.COM:443/Path?utm_source=newsletter&utm_medium=email&q=1#section"),
    "https://www.example.com/Path?q=1",
  );
});

test("every tracking family a link carries is dropped and the meaningful parameters stay", () => {
  const raw = "https://example.com/p?fbclid=1&gclid=2&gclsrc=3&dclid=4&msclkid=5&yclid=6&igshid=7&mc_cid=8&mc_eid=9"
    + "&ref=feed&ref_src=twsrc&ref_url=x&referrer=y&source=z&spm=a1z&_ga=GA1&_gl=GL&at_medium=cpc&at_campaign=c"
    + "&trk=t&trkCampaign=tc&sc_cid=sc&cmpid=1&campaign_id=2&ncid=3&oly_enc_id=4&oly_anon_id=5&vero_id=6&wickedid=7&__s=8&vero_conv=9"
    + "&utm_campaign=c&utm_term=t&utm_content=x&id=42&page=2";
  assert.equal(canonicalUrl(raw), "https://example.com/p?id=42&page=2");
});

test("a parameter that only looks like tracking keeps its place", () => {
  // `refused` starts with `ref`, and `sources` with `source`: neither names a campaign, so neither may be dropped.
  assert.equal(
    canonicalUrl("https://example.com/s?refused=1&sources=a,b&ref=x&source=feed"),
    "https://example.com/s?refused=1&sources=a%2Cb",
  );
});

test("two spellings of one query are one string: the parameters are sorted by name then value", () => {
  assert.equal(canonicalUrl("https://example.com/?b=2&a=1&a=0&b=1"), "https://example.com/?a=0&a=1&b=1&b=2");
  // `b%20c` and `b+c` mean the same value, and both are written the form way, so neither can split a page in two.
  assert.equal(canonicalUrl("https://example.com/?q=b%20c"), canonicalUrl("https://example.com/?q=b+c"));
  assert.equal(canonicalKey("https://example.com/x?b=2&a=1"), canonicalKey("https://example.com/x?a=1&b=2"));
});

test("the fragment is dropped and the default port with it", () => {
  assert.equal(canonicalUrl("https://example.com/a#top"), "https://example.com/a");
  assert.equal(canonicalUrl("http://example.com:80/a"), "http://example.com/a");
  assert.equal(canonicalUrl("https://example.com:8443/a"), "https://example.com:8443/a");
  // An empty path is the root, not an empty address.
  assert.equal(canonicalUrl("https://example.com"), "https://example.com/");
  assert.equal(canonicalUrl("https://example.com?utm_source=x"), "https://example.com/");
});

test("a relative address resolves against the base a source was asked in", () => {
  assert.equal(canonicalUrl("/a?utm_source=x", "https://www.example.com/b/c"), "https://www.example.com/a");
  assert.equal(canonicalUrl("../a?q=1", "https://example.com/b/c/"), "https://example.com/b/a?q=1");
  assert.equal(canonicalUrl("//example.com/a", "https://example.com/"), "https://example.com/a");
  // Without a base there is nothing to resolve it against, so it is not an address.
  assert.equal(canonicalUrl("/a"), "");
});

test("what is not an http(s) address is not one", () => {
  assert.equal(canonicalUrl("ftp://example.com/a"), "");
  assert.equal(canonicalUrl("mailto:person@example.com"), "");
  assert.equal(canonicalUrl("javascript:alert(1)"), "");
  assert.equal(canonicalUrl("data:text/html,hi"), "");
});

test("garbage is not an address, and never a throw", () => {
  assert.equal(canonicalUrl(""), "");
  assert.equal(canonicalUrl("   "), "");
  assert.equal(canonicalUrl("not a url"), "");
  assert.equal(canonicalUrl("example.com/a"), "");
  assert.equal(canonicalUrl("http://"), "");
  assert.equal(canonicalKey("not a url"), "");
  assert.equal(canonicalKey(""), "");
});

test("the key folds www., a trailing slash and the scheme, because they are one page", () => {
  assert.equal(canonicalKey("https://WWW.Example.com/a/?utm_source=x"), "example.com/a");
  assert.equal(canonicalKey("http://example.com/a"), "example.com/a");
  assert.equal(canonicalKey("https://www.example.com/a/"), canonicalKey("http://example.com/a"));
  assert.equal(canonicalKey("https://example.com"), "example.com/");
});

test("the key keeps what makes a different page: the path, its case, its inner slashes and its subdomain", () => {
  assert.equal(canonicalKey("https://example.com/A"), "example.com/A");
  assert.equal(canonicalKey("https://docs.example.com/a"), "docs.example.com/a");
  assert.equal(canonicalKey("https://example.com/a//"), "example.com/a/");
  assert.equal(canonicalKey("https://example.com/a?b=1&a=2"), "example.com/a?a=2&b=1");
  assert.notEqual(canonicalKey("https://example.com/a"), canonicalKey("https://example.com/a/b"));
  assert.notEqual(canonicalKey("https://example.com/a"), canonicalKey("https://example.com/A"));
});
