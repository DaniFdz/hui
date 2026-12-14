/**
 * What `./search.ts` must do: answer one call from every source of its category and every query, fused into one list;
 * name a source it skipped and why; keep an engine's cooldown and its cache across calls; and answer within its deadline
 * with whatever finished. Every engine, every body and every clock is a fixture here; no test reaches the network.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { AdapterQuery, SearchSource } from "./adapters.ts";
import { Breaker } from "./breaker.ts";
import { TtlCache } from "./cache.ts";
import { HttpFailure } from "./http.ts";
import { cacheKeyOf, createSearch, type SearchDeps } from "./search.ts";
import { HARD_COOLDOWN_MS, WebFetchError, type HttpRequest, type HttpResponse, type SearchHit, type SearchOutcome, type SearchRequest } from "./types.ts";

/** One engine a test owns: the answer its request gets, how often it was asked, and what its parser makes of a body. */
type Engine = SearchSource & { asked: AdapterQuery[] };

/** The source a test names, with the answer its own address carries. */
type EngineOptions = {
  categories?: SearchSource["categories"];
  hits?: (body: string, query: AdapterQuery) => SearchHit[];
  /** The address this source asks, when a test needs one that is not its default; a throw is that source's own refusal. */
  request?: (query: AdapterQuery) => HttpRequest;
};

/** One complete answer, with the fields a fixture does not care about filled in. */
function response(overrides: Partial<HttpResponse>): HttpResponse {
  return { status: 200, headers: {}, body: "", bytes: 0, announcedBytes: undefined, truncated: false, ...overrides };
}

/** One hit, in the shape an adapter answers with. */
function hit(title: string, url: string, engine: string, rank: number, query: string, date: string | null = null, snippet = ""): SearchHit {
  return { title, url, date, snippet, engine, rank, query };
}

/** One request, with the fields a test does not set defaulted as a caller's would be. */
function request(overrides: Partial<SearchRequest> = {}): SearchRequest {
  return { queries: ["example"], category: "general", lang: "en", count: 8, ...overrides };
}

/** A search wired to engines a test invents, with a clock it moves and the requests it actually made. */
function harness() {
  let now = 0;
  const requests: string[] = [];
  const answers = new Map<string, HttpResponse | Error>();
  const sources: Engine[] = [];
  const pace: { engine: string; gapMs: number }[] = [];

  const engine = (id: string, answer: (query: AdapterQuery) => HttpResponse | Error, options: EngineOptions = {}): Engine => {
    const asked: AdapterQuery[] = [];
    const source: Engine = {
      id,
      label: id,
      categories: options.categories ?? ["general"],
      pacingMs: 25,
      asked,
      request(query) {
        asked.push(query);
        const url = `https://${id}.example/s?q=${encodeURIComponent(query.query)}`;
        // The answer belongs to this engine's own address, so a second call to the same engine and query asks again and
        // finds the same answer, exactly as a real engine in the same state would.
        if (!answers.has(url)) answers.set(url, answer(query));
        return options.request?.(query) ?? { url, method: "GET" };
      },
      // A parser that is not given one answers nothing, which is what a junk body does.
      parse(body, query) {
        return options.hits?.(body, query) ?? [];
      },
    };
    sources.push(source);
    return source;
  };

  const deps: SearchDeps = {
    sources,
    request: async (made) => {
      requests.push(made.url);
      const answer = answers.get(made.url);
      if (answer === undefined) throw new Error(`no fixture answers ${made.url}`);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    breaker: new Breaker(),
    cache: new TtlCache<SearchOutcome>({ ttlMs: 10 * 60_000, maxEntries: 50 }),
    pace: async (engineId, gapMs) => {
      pace.push({ engine: engineId, gapMs });
    },
    limit: (task) => task(),
    now: () => now,
  };

  return { deps, engine, requests, pace, advance: (ms: number) => { now += ms; }, at: () => now };
}

test("two sources are asked for the one query and fused into one answer naming both engines", async () => {
  const h = harness();
  h.engine("bing", () => response({ body: "bing feed" }), {
    hits: (_body, query) => [hit("Example — the page", "https://example.com/a", "bing", 1, query.query), hit("Other", "https://example.com/b", "bing", 2, query.query)],
  });
  h.engine("wikipedia", () => response({ body: "wiki json" }), {
    // The same page under two spellings: one result, found by both engines.
    hits: (_body, query) => [hit("Example (article)", "https://www.example.com/a/", "wikipedia", 1, query.query)],
  });

  const outcome = await createSearch(h.deps)(request());

  assert.deepEqual(outcome.engines, ["bing", "wikipedia"], "the sources that answered, in the order they were asked");
  assert.deepEqual(outcome.skipped, []);
  assert.equal(outcome.cached, false);
  assert.equal(outcome.results.length, 2);
  assert.deepEqual(outcome.results[0]?.engines, ["bing", "wikipedia"], "the page both engines found is first, with both");
  assert.deepEqual(outcome.results[1]?.engines, ["bing"]);
});

test("a source that answers 202 is skipped for the hard cooldown and named, and the other sources still answer", async () => {
  const h = harness();
  h.engine("bing", () => response({ status: 202, body: "<html>a challenge</html>" }));
  h.engine("wikipedia", () => response({ body: "wiki" }), {
    hits: (_body, query) => [hit("Example", "https://example.com/a", "wikipedia", 1, query.query)],
  });

  const outcome = await createSearch(h.deps)(request());

  assert.deepEqual(outcome.skipped, [{ engine: "bing", reason: "answered 202" }]);
  assert.deepEqual(outcome.engines, ["wikipedia"]);
  assert.equal(outcome.results.length, 1, "the source that answered still fills the answer");
});

test("a skipped source is not asked again while its cooldown runs, and is asked once it is over", async () => {
  const h = harness();
  // The engine refuses while `blocked` holds, so the call after the cooldown can show it answering again.
  let blocked = true;
  h.engine("bing", () => blocked
    ? response({ status: 429, body: "" })
    : response({ body: "bing" }), {
    hits: (_body, query) => [hit("Example", "https://example.com/a", "bing", 1, query.query)],
  });
  h.engine("wikipedia", () => response({ body: "wiki" }), {
    hits: (_body, query) => [hit("Example", "https://example.com/a", "wikipedia", 1, query.query)],
  });
  const search = createSearch(h.deps);
  await search(request({ queries: ["first"] }));
  const askedWhileBlocked = h.requests.filter((url) => url.includes("bing")).length;

  // A different query, so the cache cannot answer this call in the engine's place.
  const second = await search(request({ queries: ["second"] }));

  assert.equal(h.requests.filter((url) => url.includes("bing")).length, askedWhileBlocked, "no request was made to a skipped engine");
  assert.deepEqual(second.skipped, [{ engine: "bing", reason: "answered 429" }]);

  blocked = false;
  h.advance(HARD_COOLDOWN_MS);
  const third = await search(request({ queries: ["third"] }));

  assert.equal(h.requests.filter((url) => url.includes("bing")).length, askedWhileBlocked + 1, "the engine is asked again after its cooldown");
  assert.deepEqual(third.skipped, [], "nothing is skipped once the cooldown is over");
  assert.deepEqual(third.engines, ["bing", "wikipedia"], "and the engine that recovered answers again");
});

test("two 5xx answers in a row open the soft cooldown and the engine is skipped after them", async () => {
  const h = harness();
  h.engine("bing", () => response({ status: 500, body: "boom" }));
  h.engine("wikipedia", () => response({ body: "wiki" }), {
    hits: (_body, query) => [hit("Example", "https://example.com/a", "wikipedia", 1, query.query)],
  });
  const search = createSearch(h.deps);
  const first = await search(request({ queries: ["first"] }));
  assert.deepEqual(first.skipped, [], "one flaky answer does not hide an engine");

  const second = await search(request({ queries: ["second"] }));
  assert.deepEqual(second.skipped, [{ engine: "bing", reason: "answered 500 2 times in a row" }]);

  const askedTwice = h.requests.filter((url) => url.includes("bing")).length;
  const third = await search(request({ queries: ["third"] }));
  assert.equal(h.requests.filter((url) => url.includes("bing")).length, askedTwice, "the engine is not asked inside the soft cooldown");
  assert.deepEqual(third.skipped, [{ engine: "bing", reason: "answered 500 2 times in a row" }]);
});

test("a source whose body holds nothing usable costs its hits and is not taken for a block", async () => {
  const h = harness();
  h.engine("bing", () => response({ body: "<html>junk</html>" }));
  h.engine("wikipedia", () => response({ body: "wiki" }), {
    hits: (_body, query) => [hit("Example", "https://example.com/a", "wikipedia", 1, query.query)],
  });

  const outcome = await createSearch(h.deps)(request());

  assert.deepEqual(outcome.engines, ["bing", "wikipedia"], "a 2xx that answered no hits still answered");
  assert.deepEqual(outcome.skipped, []);
  assert.deepEqual(h.deps.breaker.verdict("bing", h.at()), { open: false });
  assert.equal(outcome.results.length, 1);
});

test("a repeated search is answered from the cache with no request made", async () => {
  const h = harness();
  h.engine("bing", () => response({ body: "bing" }), {
    hits: (_body, query) => [hit("Example", "https://example.com/a", "bing", 1, query.query)],
  });
  const search = createSearch(h.deps);
  const first = await search(request({ queries: ["Rust Async"] }));
  assert.equal(first.cached, false);
  const made = h.requests.length;

  // One spelling of the same search: trimmed, folded and sorted into the first one's own key.
  const second = await search(request({ queries: [" rust async "] }));

  assert.equal(h.requests.length, made, "no engine was asked a second time");
  assert.equal(second.cached, true);
  assert.deepEqual(second.results, first.results);
  assert.equal(second.engines.length, 1);
});

test("an answer no healthy source spoke is not cached", async () => {
  const h = harness();
  h.engine("bing", () => response({ status: 202, body: "" }));
  const search = createSearch(h.deps);

  await search(request());
  const again = await search(request());

  assert.equal(again.cached, false, "the call is made again rather than answered from an empty cache");
  assert.deepEqual(again.skipped, [{ engine: "bing", reason: "answered 202" }]);
});

test("four queries fan out to four requests per source", async () => {
  const h = harness();
  h.engine("bing", () => response({ body: "bing" }), { hits: () => [hit("A", "https://example.com/a", "bing", 1, "a")] });
  h.engine("wikipedia", () => response({ body: "wiki" }), { hits: () => [] });

  await createSearch(h.deps)(request({ queries: ["one", "two", "three", "four"] }));

  assert.equal(h.requests.filter((url) => url.includes("bing")).length, 4);
  assert.equal(h.requests.filter((url) => url.includes("wikipedia")).length, 4);
  assert.equal(h.requests.length, 8);
  // Every request was paced, so no engine's own patience is spent by another's.
  assert.deepEqual(h.pace.filter(({ engine }) => engine === "bing").map(({ gapMs }) => gapMs), [25, 25, 25, 25]);
});

test("the site, after and count filters reach the fusion", async () => {
  const h = harness();
  h.engine("bing", () => response({ body: "bing" }), {
    hits: (_body, query) => [
      hit("Old, on the site", "https://example.com/old", "bing", 1, query.query, "2026-01-01"),
      hit("New, elsewhere", "https://example.org/new", "bing", 2, query.query, "2026-05-01"),
      hit("Undated, on the site", "https://docs.example.com/undated", "bing", 3, query.query),
    ],
  });

  const outcome = await createSearch(h.deps)(request({ site: "example.com", after: "2026-02-01", count: 1 }));

  // `example.org` is another host, `example.com/old` is provably older than the day asked for, and an undated hit cannot
  // be shown to be older, so it is the one result — and `count` cuts the answer to one.
  assert.equal(outcome.results.length, 1);
  assert.equal(outcome.results[0]?.url, "https://docs.example.com/undated");
});

test("the call's deadline answers with what finished and leaves the rest behind", async () => {
  const h = harness();
  h.deps.timeoutMs = 20;
  h.engine("bing", () => response({ body: "bing" }), {
    hits: (_body, query) => [hit("Example", "https://example.com/a", "bing", 1, query.query)],
  });
  h.engine("wikipedia", () => new Promise<never>(() => {}) as never);

  const started = Date.now();
  const outcome = await createSearch(h.deps)(request());

  assert.deepEqual(outcome.engines, ["bing"], "the source that answered is in the answer");
  assert.equal(outcome.results.length, 1);
  assert.deepEqual(outcome.skipped, [], "a source still in flight is not a source that refused");
  assert.ok(Date.now() - started < 5_000, "the call answered at its deadline instead of waiting for the engine");
});

test("a source whose request refuses one query is dropped for that query only and keeps its health", async () => {
  const h = harness();
  const wiki = h.engine("wikipedia", () => response({ body: "wiki" }), {
    request: (query) => {
      if (query.query === "unservable") throw new WebFetchError("bad-url", "this engine has no host for that language");
      return { url: `https://wikipedia.example/s?q=${encodeURIComponent(query.query)}`, method: "GET" };
    },
    hits: (_body, query) => [hit("Example", "https://example.com/a", "wikipedia", 1, query.query)],
  });

  const outcome = await createSearch(h.deps)(request({ queries: ["unservable", "servable"] }));

  assert.equal(wiki.asked.length, 2, "both queries reached the source; the second one was answered");
  assert.deepEqual(outcome.engines, ["wikipedia"]);
  assert.equal(outcome.results.length, 1);
  assert.deepEqual(outcome.skipped, [], "a query the engine cannot take is not a failure of the engine");
  assert.deepEqual(h.deps.breaker.verdict("wikipedia", h.at()), { open: false });
});

test("a transport failure is a soft failure with its kind, and two of them skip the engine", async () => {
  const h = harness();
  h.engine("bing", () => new HttpFailure("network", "HUI could not reach bing (ECONNRESET)."));
  const search = createSearch(h.deps);

  const first = await search(request({ queries: ["first"] }));
  assert.deepEqual(first.skipped, [], "one dropped connection does not hide an engine");
  assert.deepEqual(first.engines, []);

  const second = await search(request({ queries: ["second"] }));
  assert.deepEqual(second.skipped, [{ engine: "bing", reason: "did not answer 2 times in a row" }]);
});

test("the cache key is the same search however its queries are spelled", () => {
  const one = cacheKeyOf(request({ queries: ["Rust Async", "Tokio"] }));
  const same = cacheKeyOf(request({ queries: [" tokio ", "rust async"] }));

  assert.equal(one, same);
  assert.notEqual(one, cacheKeyOf(request({ queries: ["Rust Async", "Tokio"], count: 4 })));
  assert.notEqual(one, cacheKeyOf(request({ queries: ["Rust Async"] })));
  assert.notEqual(one, cacheKeyOf(request({ queries: ["Rust Async", "Tokio"], site: "example.com" })));
});
