import assert from "node:assert/strict";
import { test } from "vitest";
import { TtlCache } from "./cache.ts";

test("a value is a hit inside its time and a miss after it", () => {
  const cache = new TtlCache<string>({ ttlMs: 1_000, maxEntries: 4 });
  cache.set("q", "answer", 0);
  assert.equal(cache.get("q", 0), "answer");
  assert.equal(cache.get("q", 999), "answer");
  assert.equal(cache.get("q", 1_000), undefined, "the time is up at the millisecond it was set for");
  assert.equal(cache.size, 0, "a miss past the time drops the entry it found");
  assert.equal(cache.get("never set", 0), undefined);
});

test("a full cache drops the least recently used entry", () => {
  const cache = new TtlCache<string>({ ttlMs: 60_000, maxEntries: 2 });
  cache.set("a", "one", 0);
  cache.set("b", "two", 0);
  cache.set("c", "three", 0);
  assert.equal(cache.size, 2);
  assert.equal(cache.get("a", 0), undefined, "the oldest entry made room");
  assert.equal(cache.get("b", 0), "two");
  assert.equal(cache.get("c", 0), "three");
});

test("reading a value makes it the most recently used one", () => {
  const cache = new TtlCache<string>({ ttlMs: 60_000, maxEntries: 2 });
  cache.set("a", "one", 0);
  cache.set("b", "two", 0);
  assert.equal(cache.get("a", 1), "one");
  cache.set("c", "three", 2);
  assert.equal(cache.get("a", 2), "one", "a was read, so b is the one that made room");
  assert.equal(cache.get("b", 2), undefined);
});

test("setting a key again replaces it and makes it the freshest", () => {
  const cache = new TtlCache<string>({ ttlMs: 1_000, maxEntries: 2 });
  cache.set("a", "one", 0);
  cache.set("b", "two", 0);
  cache.set("a", "again", 500);
  assert.equal(cache.size, 2);
  cache.set("c", "three", 600);
  assert.equal(cache.get("a", 600), "again", "the rewritten entry is fresh, so b made room");
  assert.equal(cache.get("b", 600), undefined);
  assert.equal(cache.get("a", 1_500), undefined, "and its own time runs from the rewrite");
});

test("a cache of one entry keeps only the newest, and time is whenever the caller says", () => {
  const cache = new TtlCache<number>({ ttlMs: 100, maxEntries: 1 });
  for (const [index, now] of [0, 10, 20].entries()) cache.set(`k${index}`, index, now);
  assert.equal(cache.size, 1);
  assert.equal(cache.get("k2", 20), 2);
  assert.equal(cache.get("k0", 0), undefined);
});
