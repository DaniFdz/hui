/**
 * What `./fetch.ts` must do: one page in, the Markdown a conversation reads out — with its title, its publication day and
 * its size — and the four refusals it has to state rather than hide: an HTTP error status, a challenge served as one, a
 * non-text type, and an address the guard will not fetch, the first hop's or a redirect's. Every transport, resolver and
 * clock is injected here; no test opens a socket or asks a name server.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import { createFetcher, type FetchDeps } from "./fetch.ts";
import { HttpFailure, type HttpOptions } from "./http.ts";
import { SsrfError } from "./ssrf.ts";
import { PAGE_CACHE_CHARS, WebFetchError, type HttpRequest, type HttpResponse } from "./types.ts";

/** One answer with the fields a test does not set filled in. `url` is empty until the harness fills it from the request. */
function response(overrides: Partial<HttpResponse> = {}): HttpResponse {
  return { status: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: "", url: "", bytes: 0, announcedBytes: undefined, truncated: false, ...overrides };
}

/** A fetcher whose transport answers a fixture and whose guard resolves one public address, unless a test says otherwise. */
function fetcher(
  answer: (request: HttpRequest, options: HttpOptions) => HttpResponse | Promise<HttpResponse>,
  options: { vet?: FetchDeps["vet"]; now?: number } = {},
) {
  const seen: { request: HttpRequest; options: HttpOptions }[] = [];
  const deps: FetchDeps = {
    request: async (request, sent) => {
      seen.push({ request, options: sent });
      const answered = await answer(request, sent);
      // The transport reports the address that served the answer: the one it was asked for, unless a test says a
      // redirect landed somewhere else.
      return answered.url === "" ? { ...answered, url: request.url } : answered;
    },
    vet: options.vet ?? (async () => ({ address: "93.184.216.34", family: 4 })),
    now: () => options.now ?? 1_700_000_000_000,
  };
  return { fetch: createFetcher(deps), seen };
}

/** A page's HTML, with whatever head and body a test wants. */
function html(head: string, body: string): string {
  return `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
}

test("an HTML page becomes Markdown with its title, its publication day and its fetched time", async () => {
  const { fetch, seen } = fetcher(() => response({
    body: html(
      '<title>Wiring the gateway — Example</title><meta property="article:published_time" content="2026-12-14">',
      "<main><h1>Wiring the gateway</h1><p>A paragraph about wiring.</p></main>",
    ),
  }));

  const { page } = await fetch("https://example.com/articles/wiring", {});

  // The title's trailing site suffix names the page's own host, so it is dropped; nothing else is rewritten.
  assert.equal(page.title, "Wiring the gateway");
  assert.equal(page.publishedAt, "2026-12-14");
  assert.match(page.markdown, /^# Wiring the gateway$/mu);
  assert.match(page.markdown, /A paragraph about wiring\./u);
  assert.equal(page.truncated, false);
  assert.equal(page.challenge, undefined);
  assert.equal(page.shell, false);
  assert.equal(page.fetchedAt, 1_700_000_000_000);
  assert.equal(page.url, "https://example.com/articles/wiring");
  // The page is asked for as a page, with the caller's address and the fetch caps.
  assert.equal(seen[0]?.request.method, "GET");
  assert.equal(seen[0]?.request.url, "https://example.com/articles/wiring");
  assert.equal(seen[0]?.options.maxRedirects, 3);
});

test("a page longer than the stored copy's cap is cut there and says so", async () => {
  const { fetch } = fetcher(() => response({
    body: html("<title>Long</title>", `<main><p>${"a".repeat(PAGE_CACHE_CHARS + 5_000)}</p></main>`),
  }));

  const { page } = await fetch("https://example.com/long", {});

  assert.equal(page.markdown.length, PAGE_CACHE_CHARS);
  assert.equal(page.truncated, true);
});

test("a body the byte cap cut is a truncated page too", async () => {
  const { fetch } = fetcher(() => response({ body: html("<title>Cut</title>", "<p>Some prose.</p>"), truncated: true }));

  const { page } = await fetch("https://example.com/cut", {});

  assert.equal(page.truncated, true);
  assert.match(page.markdown, /Some prose\./u);
});

test("a 404 is an HTTP status failure naming the status", async () => {
  const { fetch } = fetcher(() => response({ status: 404, body: "not found" }));

  await assert.rejects(fetch("https://example.com/missing", {}), (error: unknown) => {
    assert.ok(error instanceof WebFetchError);
    assert.equal(error.code, "http-status");
    assert.match(error.message, /404/u);
    return true;
  });
});

test("a 403 that is not a challenge is an HTTP status failure, not a page", async () => {
  const { fetch } = fetcher(() => response({ status: 403, body: html("<title>Forbidden</title>", "<p>Forbidden</p>") }));

  await assert.rejects(fetch("https://example.com/denied", {}), (error: unknown) => {
    assert.ok(error instanceof WebFetchError);
    assert.equal(error.code, "http-status");
    assert.match(error.message, /403/u);
    assert.match(error.message, /example\.com\/denied/u);
    return true;
  });

  // The same status on a text answer: no challenge detector ever reads it, and it is still not a page.
  const plain = fetcher(() => response({ status: 429, headers: { "content-type": "text/plain" }, body: "slow down" }));
  await assert.rejects(plain.fetch("https://example.com/limited", {}), (error: unknown) => {
    assert.ok(error instanceof WebFetchError);
    assert.equal(error.code, "http-status");
    assert.match(error.message, /429/u);
    return true;
  });
});

test("a challenge status served as a type HUI cannot read is the status, not the type", async () => {
  // A refusal is decided before the type rule: a 403 or 429 served as a PDF or an image is a refusal either way.
  const pdf = fetcher(() => response({ status: 403, headers: { "content-type": "application/pdf" }, body: "%PDF-1.7" }));
  await assert.rejects(pdf.fetch("https://example.com/denied.pdf", {}), (error: unknown) => {
    assert.ok(error instanceof WebFetchError);
    assert.equal(error.code, "http-status");
    assert.match(error.message, /403/u);
    return true;
  });

  const png = fetcher(() => response({ status: 429, headers: { "content-type": "image/png" }, body: "\u0089PNG" }));
  await assert.rejects(png.fetch("https://example.com/limited.png", {}), (error: unknown) => {
    assert.ok(error instanceof WebFetchError);
    assert.equal(error.code, "http-status");
    assert.match(error.message, /429/u);
    return true;
  });
});

test("a plain 202 is an HTTP status failure, and a 202 challenge is still a challenge", async () => {
  // 202 is an acknowledgement, not content HUI read: the status is the answer, not a page titled 202.
  const accepted = fetcher(() => response({ status: 202, headers: { "content-type": "text/html" }, body: "accepted, here is some text" }));
  await assert.rejects(accepted.fetch("https://example.com/accepted", {}), (error: unknown) => {
    assert.ok(error instanceof WebFetchError);
    assert.equal(error.code, "http-status");
    assert.match(error.message, /202/u);
    return true;
  });

  const challenged = fetcher(() => response({
    status: 202,
    body: html("<title>Just a moment...</title>", "<p>Checking your browser before accessing the site.</p>"),
  }));
  assert.equal((await challenged.fetch("https://example.com/protected", {})).page.challenge, "cloudflare");
});

test("a text/plain body that is Cloudflare's interstitial is a challenge, not text", async () => {
  const { fetch } = fetcher(() => response({
    headers: { "content-type": "text/plain; charset=utf-8" },
    body: html("<title>Just a moment...</title>", "<p>Checking your browser before accessing the site.</p>"),
  }));

  const { page } = await fetch("https://example.com/mislabelled", {});

  assert.equal(page.challenge, "cloudflare");
  assert.equal(page.markdown, "", "a challenge verdict is not handed over as content");
});

test("a challenge served as a 403 comes back as a page with the challenge named", async () => {
  const { fetch } = fetcher(() => response({
    status: 403,
    body: html("<title>Just a moment...</title>", "<p>Checking your browser before accessing the site.</p>"),
  }));

  const { page } = await fetch("https://example.com/protected", {});

  assert.equal(page.challenge, "cloudflare");
  assert.equal(page.url, "https://example.com/protected");
});

test("the address that served the page is the last hop, not the one that was asked for", async () => {
  const { fetch } = fetcher(() => response({
    url: "https://mirror.example.com/real",
    headers: { "content-type": "text/html; charset=utf-8" },
    body: html("<title>Real</title>", "<main><p>Served from the mirror.</p></main>"),
  }));

  const { page } = await fetch("https://example.com/start", {});

  assert.equal(page.url, "https://example.com/start", "the address HUI was asked for");
  assert.equal(page.finalUrl, "https://mirror.example.com/real", "the address that answered");
});

test("a JSON body holding a backtick run is fenced in one backtick more than the run", async () => {
  const body = "{\"code\":\"````\"}";
  const { fetch } = fetcher(() => response({ headers: { "content-type": "application/json" }, body }));

  const { page } = await fetch("https://example.com/data", {});

  assert.equal(page.markdown, `\`\`\`\`\`json\n${body}\n\`\`\`\`\``);
});

test("a redirect to a blocked address is refused as a blocked address, not as a network error", async () => {
  // The transport asks its guard about the hop, as `http.ts` does, and passes the refusal on as it is given.
  const { fetch, seen } = fetcher(async (_request, options) => {
    await options.vetted?.lookup("127.0.0.1");
    return response();
  }, {
    vet: async (url) => {
      assert.equal(url, "https://127.0.0.1/", "the hop's host is what the guard is asked about");
      throw new SsrfError("HUI will not fetch 127.0.0.1: it is this machine's loopback address.");
    },
  });

  await assert.rejects(fetch("https://example.com/redirects-inward", {}), (error: unknown) => {
    assert.ok(error instanceof WebFetchError);
    assert.equal(error.code, "blocked-address");
    assert.equal(error.message, "HUI will not fetch 127.0.0.1: it is this machine's loopback address.");
    return true;
  });
  assert.equal(seen.length, 1);
});

test("a transport that folds the guard's refusal into a network failure still arrives as a blocked address", async () => {
  // This is what `http.ts` does with a refused hop: it catches the guard's error and states it as a `network` failure of
  // that hop, which on its own would read as a socket that never opened.
  const reason = "HUI will not fetch 169.254.169.254: it is a link-local address, where cloud metadata endpoints live.";
  const { fetch } = fetcher(async (_request, options) => {
    await options.vetted?.lookup("169.254.169.254").catch(() => undefined);
    throw new HttpFailure("network", reason);
  }, {
    vet: async () => {
      throw new SsrfError(reason);
    },
  });

  await assert.rejects(fetch("https://example.com/metadata", {}), (error: unknown) => {
    assert.ok(error instanceof WebFetchError);
    assert.equal(error.code, "blocked-address");
    assert.equal(error.message, reason);
    return true;
  });
});

test("a PDF is an unsupported type, named", async () => {
  const { fetch } = fetcher(() => response({ headers: { "content-type": "application/pdf" }, body: "%PDF-1.7" }));

  await assert.rejects(fetch("https://example.com/paper.pdf", {}), (error: unknown) => {
    assert.ok(error instanceof WebFetchError);
    assert.equal(error.code, "unsupported-type");
    assert.match(error.message, /application\/pdf/u);
    return true;
  });
});

test("an address the guard refuses by name never opens a request", async () => {
  const { fetch, seen } = fetcher(() => response());

  for (const url of ["http://127.0.0.1/", "http://localhost:3000/", "file:///etc/passwd"]) {
    await assert.rejects(fetch(url, {}), (error: unknown) => {
      assert.ok(error instanceof WebFetchError);
      assert.equal(error.code, "blocked-address");
      return true;
    });
  }
  assert.equal(seen.length, 0, "the guard is asked before anything is sent");
});

test("a JSON answer is one fenced block and a plain-text answer is handed over as it is", async () => {
  const json = fetcher(() => response({ headers: { "content-type": "application/json" }, body: "{\"ok\":true}" }));
  const text = fetcher(() => response({ headers: { "content-type": "text/plain; charset=utf-8" }, body: "line one\nline two" }));

  assert.equal((await json.fetch("https://example.com/data", {})).page.markdown, "```json\n{\"ok\":true}\n```");
  assert.equal((await text.fetch("https://example.com/notes.txt", {})).page.markdown, "line one\nline two");
});

test("a page whose Markdown is an empty mount is a shell", async () => {
  const { fetch } = fetcher(() => response({
    body: html("<title>An app</title><noscript>You need to enable JavaScript to run this app.</noscript>", '<div id="root"></div>'),
  }));

  const { page } = await fetch("https://example.com/app", {});

  assert.equal(page.shell, true);
});

test("a request that runs out of time is a timeout of the fetch", async () => {
  const { fetch } = fetcher(() => {
    throw new HttpFailure("timeout", "HUI stopped waiting for example.com after 20000 ms.");
  });

  await assert.rejects(fetch("https://example.com/slow", {}), (error: unknown) => {
    assert.ok(error instanceof WebFetchError);
    assert.equal(error.code, "timeout");
    assert.match(error.message, /stopped waiting/u);
    return true;
  });
});

test("a socket that never opened is passed on in HUI's own words", async () => {
  const { fetch } = fetcher(() => {
    throw new HttpFailure("network", "HUI could not reach example.com (ENOTFOUND).");
  });

  await assert.rejects(fetch("https://example.com/nowhere", {}), (error: unknown) => {
    assert.ok(error instanceof HttpFailure);
    assert.equal(error.kind, "network");
    return true;
  });
});
