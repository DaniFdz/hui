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
  return { status: 200, headers: {}, body: "", url: "", bytes: 0, announcedBytes: undefined, truncated: false, ...overrides };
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
      // The transport reports the address that served the answer, which is the one it was asked for.
      return answer.url === "" ? { ...answer, url: made.url } : answer;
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

test("a JSON answer whose snippet quotes challenge markers is answered normally and cached", async () => {
  const h = harness();
  // A query about bot protection is an ordinary search: these markers appear in titles and snippets, and only an HTML
  // answer can be a challenge page.
  const markers = "`_pxcaptcha`, `__cf_chl_opt` and `Akamai Reference #18.abcdef` are the markers.";
  h.engine("wikipedia", () => response({ headers: { "content-type": "application/json; charset=utf-8" }, body: JSON.stringify({ snippet: markers }) }), {
    hits: (_body, query) => [hit("How bot protection works", "https://example.com/bot", "wikipedia", 1, query.query, null, markers)],
  });
  const search = createSearch(h.deps);

  const first = await search(request());

  assert.deepEqual(first.skipped, [], "a JSON answer is never a challenge page");
  assert.deepEqual(first.engines, ["wikipedia"]);
  assert.equal(first.results.length, 1);
  assert.deepEqual(h.deps.breaker.verdict("wikipedia", h.at()), { open: false }, "the engine stays healthy");

  const second = await search(request());
  assert.equal(second.cached, true, "and the answer is cached like any other");
  assert.equal(h.requests.length, 1, "no engine was asked a second time");
  assert.deepEqual(second.results, first.results);
});

test("a challenge served as a 202, 403 or 429 is skipped as a challenge, and the answer is not cached", async () => {
  for (const status of [202, 403, 429]) {
    const h = harness();
    const challengePage = "<html><head><title>Just a moment...</title></head><body><p>Checking your browser.</p></body></html>";
    h.engine("bing", () => response({ status, headers: { "content-type": "text/html" }, body: challengePage }), {
      // A parser that would have found hits in the challenge body, so the answer would carry them if it were trusted.
      hits: (_body, query) => [hit("Challenge junk", "https://example.com/challenge", "bing", 1, query.query)],
    });
    h.engine("wikipedia", () => response({ headers: { "content-type": "application/json" }, body: "{}" }), {
      hits: (_body, query) => [hit("Example", "https://example.com/a", "wikipedia", 1, query.query)],
    });
    const search = createSearch(h.deps);

    const first = await search(request());

    assert.deepEqual(first.skipped, [{ engine: "bing", reason: "answered a bot challenge" }], `a ${status} challenge names the challenge, not the status`);
    assert.deepEqual(first.engines, ["wikipedia"]);
    assert.deepEqual(first.results.map((result) => result.url), ["https://example.com/a"]);

    const second = await search(request());

    assert.equal(second.cached, false, `an answer a source challenged with ${status} is not remembered`);
    assert.deepEqual(second.skipped, [{ engine: "bing", reason: "answered a bot challenge" }]);
    assert.equal(h.requests.filter((url) => url.includes("wikipedia")).length, 2, "the healthy source answered a second time");
  }
});

test("a challenge is detected from the address that served the answer, not the one that was asked for", async () => {
  const h = harness();
  h.engine("bing", () => response({
    // The transport followed a redirect to Google's block: the answer's own address is the one that carries the signal.
    url: "https://www.google.com/sorry/index?continue=https%3A%2F%2Fexample.com",
    headers: { "content-type": "text/html" },
    body: "<html><head><title>Sorry...</title></head><body><p>Our systems have detected unusual traffic.</p></body></html>",
  }));

  const outcome = await createSearch(h.deps)(request());

  assert.deepEqual(outcome.skipped, [{ engine: "bing", reason: "answered a bot challenge" }], "the /sorry/ path of the address that answered was read");
  assert.deepEqual(outcome.engines, []);
  assert.equal(h.deps.breaker.verdict("bing", h.at()).open, true, "the challenge opens the hard cooldown");
});

test("a source that answers a challenge page as a 200 is skipped and named, and the answer is not cached", async () => {
  const h = harness();
  // Cloudflare answers an interception as a 200 with its interstitial: the body is the challenge, not the feed.
  const challengePage = "<html><head><title>Just a moment...</title></head><body><p>Checking your browser.</p></body></html>";
  h.engine("bing", () => response({ headers: { "content-type": "text/html" }, body: challengePage }), {
    // A parser that would have found hits in the challenge body, so the answer would carry them if the body were trusted.
    hits: (_body, query) => [hit("Challenge junk", "https://example.com/challenge", "bing", 1, query.query)],
  });
  h.engine("wikipedia", () => response({ body: "wiki" }), {
    hits: (_body, query) => [hit("Example", "https://example.com/a", "wikipedia", 1, query.query)],
  });
  const search = createSearch(h.deps);

  const first = await search(request());

  // The challenged source contributed none of its hits, is named with HUI's own words, and the other source still answered.
  assert.deepEqual(first.skipped, [{ engine: "bing", reason: "answered a bot challenge" }]);
  assert.deepEqual(first.engines, ["wikipedia"]);
  assert.deepEqual(first.results.map((result) => result.url), ["https://example.com/a"]);
  // A challenge opens the hard cooldown, so the next call does not ask the engine again.
  const askedOnce = h.requests.filter((url) => url.includes("bing")).length;
  const second = await search(request());
  assert.equal(h.requests.filter((url) => url.includes("bing")).length, askedOnce, "the challenged engine is not asked again inside its cooldown");
  assert.deepEqual(second.skipped, [{ engine: "bing", reason: "answered a bot challenge" }]);
  // The answer was asked again rather than served from the cache: an outcome a source challenged is not remembered.
  assert.equal(second.cached, false);
  assert.equal(h.requests.filter((url) => url.includes("wikipedia")).length, 2, "the healthy source answered a second time");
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

test("a source that answers 404 is named and the other source still answers", async () => {
  const h = harness();
  // A status the breaker does not skip for: HUI will ask this engine again, and this call still says it lost it.
  h.engine("bing", () => response({ status: 404, body: "no such feed" }));
  h.engine("wikipedia", () => response({ body: "wiki" }), {
    hits: (_body, query) => [hit("Example", "https://example.com/a", "wikipedia", 1, query.query)],
  });

  const outcome = await createSearch(h.deps)(request());

  assert.deepEqual(outcome.skipped, [{ engine: "bing", reason: "answered 404" }], "a source that failed is named even when the breaker left it alone");
  assert.deepEqual(outcome.engines, ["wikipedia"], "only the source that answered is an engine of the answer");
  assert.equal(outcome.results.length, 1, "the source that answered still fills the answer");
  assert.deepEqual(h.deps.breaker.verdict("bing", h.at()), { open: false }, "one 404 does not skip the engine");
});

test("sources that fail in one call are named once each, in source order", async () => {
  const h = harness();
  // Two queries each: the 5xx engine fails twice in this call and the 429 engine once, and each is named once.
  h.engine("bing", () => response({ status: 500, body: "boom" }));
  h.engine("wikipedia", () => response({ status: 429, body: "" }));
  h.engine("hackernews", () => response({ body: "hn" }), {
    hits: (_body, query) => [hit("Example", "https://example.com/a", "hackernews", 1, query.query)],
  });

  const outcome = await createSearch(h.deps)(request({ queries: ["one", "two"] }));

  assert.deepEqual(outcome.skipped, [
    { engine: "bing", reason: "answered 500" },
    { engine: "wikipedia", reason: "answered 429" },
  ]);
  assert.deepEqual(outcome.engines, ["hackernews"]);
  assert.equal(outcome.results.length, 1);
});

test("a single network error names the source and the other source still answers", async () => {
  const h = harness();
  h.engine("bing", () => new HttpFailure("network", "HUI could not reach bing (ECONNRESET)."));
  h.engine("wikipedia", () => response({ body: "wiki" }), {
    hits: (_body, query) => [hit("Example", "https://example.com/a", "wikipedia", 1, query.query)],
  });

  const outcome = await createSearch(h.deps)(request());

  assert.deepEqual(outcome.skipped, [{ engine: "bing", reason: "did not answer" }], "one dropped connection is named");
  assert.deepEqual(outcome.engines, ["wikipedia"]);
  assert.equal(outcome.results.length, 1);
  assert.deepEqual(h.deps.breaker.verdict("bing", h.at()), { open: false }, "one dropped connection does not hide the engine");
});

test("two 5xx answers in a row open the soft cooldown and the engine is skipped after them", async () => {
  const h = harness();
  h.engine("bing", () => response({ status: 500, body: "boom" }));
  h.engine("wikipedia", () => response({ body: "wiki" }), {
    hits: (_body, query) => [hit("Example", "https://example.com/a", "wikipedia", 1, query.query)],
  });
  const search = createSearch(h.deps);
  const first = await search(request({ queries: ["first"] }));
  assert.deepEqual(first.skipped, [{ engine: "bing", reason: "answered 500" }], "one flaky answer is named without hiding the engine");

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
  assert.deepEqual(outcome.skipped, [{ engine: "wikipedia", reason: "this engine has no host for that language" }], "the query it refused is named with HUI's reason");
  assert.deepEqual(h.deps.breaker.verdict("wikipedia", h.at()), { open: false }, "a query the engine cannot take is not a failure of the engine");
});

test("a transport failure is a soft failure with its kind, and two of them skip the engine", async () => {
  const h = harness();
  h.engine("bing", () => new HttpFailure("network", "HUI could not reach bing (ECONNRESET)."));
  const search = createSearch(h.deps);

  const first = await search(request({ queries: ["first"] }));
  assert.deepEqual(first.skipped, [{ engine: "bing", reason: "did not answer" }], "one dropped connection names the source without hiding it");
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
