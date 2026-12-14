/**
 * One `web_fetch` call: one page, downloaded once, checked at every hop, and turned into the Markdown a conversation
 * reads — with the three verdicts that are not a page (a bot challenge, a script shell, nothing to read) reported rather
 * than retried.
 *
 * It owns the request a page is and what comes back of it: the scheme-and-host guard before any socket, the pinned
 * address of every hop, the caps, the content type, the challenge check and the Markdown budget. What an address may be
 * is `ssrf.ts`'s, the transport is `http.ts`'s, HTML to Markdown is `readable.ts`'s, the challenge verdict is the browser's
 * own detection (`../browser/antibot.ts`) so `web_fetch` and a browser navigation agree on what a challenge is, and the
 * page's own cache is `pages.ts`'s.
 *
 * Two sizes are stated rather than confused: the transport reports the address that served the page, so `finalUrl` is
 * the last hop and never the address that was asked for, and the copy kept is bounded by the cache's own cap
 * (`PAGE_CACHE_CHARS`), not by what one call returns (`MAX_MARKDOWN_CHARS`), so a later `find` can read past 60 000
 * characters.
 */
import { detectAntibotChallenge } from "../browser/antibot.ts";
import { canonicalUrl } from "./canonical.ts";
import { HttpFailure, MAX_REDIRECTS, mediaType, type HttpOptions } from "./http.ts";
import { extractReadable } from "./readable.ts";
import { assertFetchableUrl, SsrfError } from "./ssrf.ts";
import { clip, fenceFor } from "./text.ts";
import { FETCH_MAX_BYTES, FETCH_TIMEOUT_MS, HTML_TYPES, PAGE_CACHE_CHARS, WebFetchError, type CachedPage, type HttpRequest, type HttpResponse } from "./types.ts";

/** The types HUI hands over as they are, because they are already prose rather than markup. */
const TEXT_TYPES = new Set(["text/plain", "text/markdown", "application/json"]);
/**
 * The statuses that are not the end of the story: an antibot challenge is served as 403, 429 or even 202, so the body is
 * read and the challenge detector decides, because a challenge has to reach the agent as a challenge and not as a status.
 */
const CHALLENGE_STATUSES = new Set([202, 403, 429]);

export type FetchDeps = {
  request: (request: HttpRequest, options: HttpOptions) => Promise<HttpResponse>;
  /** The guard's DNS half: the address a host resolves to, and its family, with the URL it was asked about. */
  vet: (url: string) => Promise<{ address: string; family: 4 | 6 }>;
  now: () => number;
};

/**
 * The fetcher one call uses: the URL is checked before anything is opened, every hop is resolved and pinned by `vet`, and
 * what comes back is one page to keep.
 */
export function createFetcher(deps: FetchDeps): (url: string, options: { signal?: AbortSignal | undefined }) => Promise<{ page: CachedPage }> {
  return async (url, options) => {
    const target = guard(url);
    /**
     * The refusal a hop's address earned, kept so it can be told apart from a socket that never opened: the transport
     * folds both into one `network` failure, and only this knows which of them the guard said no to.
     */
    let refusal: string | undefined;
    const lookup = async (host: string): Promise<{ address: string; family: 4 | 6 }> => {
      try {
        return await deps.vet(hopUrl(target.protocol, host));
      } catch (error) {
        refusal ??= messageOf(error);
        throw error;
      }
    };

    let response: HttpResponse;
    try {
      response = await deps.request({ url: target.href, method: "GET" }, {
        timeoutMs: FETCH_TIMEOUT_MS,
        maxBytes: FETCH_MAX_BYTES,
        maxRedirects: MAX_REDIRECTS,
        vetted: { lookup },
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
    } catch (error) {
      throw transportFailure(error, refusal);
    }

    const address = canonicalUrl(target.href) || target.href;
    /** The address the page was served from: the last hop of any redirect, with its own spelling kept canonical. */
    const served = canonicalUrl(response.url) || response.url || address;
    // The status is decided before the type: a refusal served as a PDF is a refusal, not an unsupported type.
    const statusIsChallenge = CHALLENGE_STATUSES.has(response.status);
    if (!statusIsChallenge && (response.status < 200 || response.status >= 300)) throw httpStatus(served, response.status);

    const type = mediaType(response.headers["content-type"]);
    /** A document, which `readable.ts` turns into Markdown and the challenge detector reads as HTML. */
    const document = type === "" || HTML_TYPES.has(type);
    /** A type the detector may read: HTML-like, plain text (which a host may mislabel an interstitial as) or absent. */
    const challengeable = document || type === "text/plain";
    if (!document && !TEXT_TYPES.has(type)) {
      // A challenge status with a type that is no document is still the status, not an unsupported type: there is no
      // page either way, and the refusal is what the target said.
      if (statusIsChallenge) throw httpStatus(served, response.status);
      throw new WebFetchError("unsupported-type", `${served} is ${type}, and HUI reads HTML and text pages: open it with the browser tool instead.`);
    }
    if (statusIsChallenge && !challengeable) throw httpStatus(served, response.status);

    let title = "";
    let publishedAt: string | null = null;
    let markdown = "";
    let shell = false;
    let challenge: string | undefined;
    if (document) {
      // A document that names no type is read as a page: the alternative is refusing a page a server mislabelled.
      const readable = extractReadable(response.body, served);
      title = readable.title;
      publishedAt = readable.publishedAt;
      markdown = readable.markdown;
      shell = readable.looksLikeShell;
      // The body is read even when the answer was a content status: Cloudflare answers 200 with a managed challenge.
      const detected = detectAntibotChallenge({ url: served, status: response.status, headers: response.headers, html: response.body });
      if (detected !== null) challenge = detected.kind;
    } else if (challengeable) {
      // `text/plain` may be an interstitial a host mislabelled: the detector reads it, and only a plain page becomes text.
      const detected = detectAntibotChallenge({ url: served, status: response.status, headers: response.headers, html: response.body });
      if (detected !== null) {
        challenge = detected.kind;
      } else {
        markdown = response.body;
        title = nameOf(served);
      }
    } else {
      markdown = type === "application/json" ? fenced(response.body) : response.body;
      title = nameOf(served);
    }

    // A status kept for the challenge check that turned out to be no challenge is an ordinary HTTP failure: a plain
    // 403 or 429 is not a page, and neither is a 202, whose body is only an acknowledgement and never content HUI read.
    const accepted = response.status >= 200 && response.status < 300 && response.status !== 202;
    if (challenge === undefined && !accepted) throw httpStatus(served, response.status);

    // The copy the cache keeps is the cache's cap, never the call's budget: `find` reads this copy, so cutting it to
    // `MAX_MARKDOWN_CHARS` here is what would hide the words a long page holds.
    const cut = markdown.length > PAGE_CACHE_CHARS;
    return {
      page: {
        url: address,
        finalUrl: served,
        title,
        publishedAt,
        markdown: clip(markdown, PAGE_CACHE_CHARS),
        // The stored copy is shorter than the page either way: the cache's cap cut the Markdown, or the byte cap cut the
        // document it was read from.
        truncated: cut || response.truncated,
        ...(challenge === undefined ? {} : { challenge }),
        shell,
        fetchedAt: deps.now(),
      },
    };
  };
}

/** The one way HUI says an address answered a status that is not a page, naming the address and the status. */
function httpStatus(address: string, status: number): WebFetchError {
  return new WebFetchError("http-status", `HUI fetched ${address} and it answered ${status}: there is no page to read.`);
}

/** The URL a page may be fetched from, with the guard's own refusal stated as a `web_fetch` failure. */
function guard(raw: string): URL {
  try {
    return assertFetchableUrl(typeof raw === "string" ? raw.trim() : "");
  } catch (error) {
    if (error instanceof SsrfError) throw new WebFetchError("blocked-address", error.message);
    throw error;
  }
}

/**
 * The address one hop's host stands for. The transport asks the guard about a host — its address is what gets pinned,
 * never the path — and the guard reads a URL, so the hop is given the scheme the caller asked in.
 */
function hopUrl(protocol: string, host: string): string {
  return `${protocol}//${host.includes(":") ? `[${host}]` : host}/`;
}

/** Why the request never produced a response, in the words the tool should repeat. */
function transportFailure(error: unknown, refusal: string | undefined): Error {
  // The guard refused a hop's address: that is the answer, not a network error, whichever hop it was.
  if (refusal !== undefined) return new WebFetchError("blocked-address", refusal);
  if (error instanceof SsrfError) return new WebFetchError("blocked-address", error.message);
  if (error instanceof WebFetchError) return error;
  if (error instanceof HttpFailure) {
    if (error.kind === "timeout") return new WebFetchError("timeout", error.message);
    if (error.kind === "too-large") return new WebFetchError("too-large", error.message);
    // A socket that never opened is HUI's own sentence already; nothing the target sent is in it.
    return error;
  }
  return error instanceof Error ? error : new Error(String(error));
}

/** A JSON answer as Markdown: one fenced block, in a fence longer than any run of backticks the body already holds. */
function fenced(body: string): string {
  const fence = fenceFor(body);
  return `${fence}json\n${body.replace(/\s+$/u, "")}\n${fence}`;
}

/** The name a document has when it states none: its last path segment, else its host. */
function nameOf(url: string): string {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter((segment) => segment !== "");
    const last = segments.at(-1);
    if (last === undefined) return parsed.hostname;
    return decodeURIComponent(last.replace(/\.(?:html?|php|aspx?)$/iu, ""));
  } catch {
    return "";
  }
}

/** A refusal's own sentence, or HUI's when it was not an `Error` at all. */
function messageOf(error: unknown): string {
  return error instanceof Error && error.message.trim() !== "" ? error.message : "HUI will not fetch that address.";
}
