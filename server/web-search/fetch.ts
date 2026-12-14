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
 * One fact is stated here rather than hidden: the transport follows redirects itself and reports the last hop's status,
 * headers and body, not its address, so a page's `finalUrl` is the address that was asked for. Every hop is still
 * resolved and checked, so no redirect reaches a private address.
 */
import { detectAntibotChallenge } from "../browser/antibot.ts";
import { canonicalUrl } from "./canonical.ts";
import { HttpFailure, MAX_REDIRECTS, type HttpOptions } from "./http.ts";
import { extractReadable } from "./readable.ts";
import { assertFetchableUrl, SsrfError } from "./ssrf.ts";
import { clip } from "./text.ts";
import { FETCH_MAX_BYTES, FETCH_TIMEOUT_MS, MAX_MARKDOWN_CHARS, WebFetchError, type CachedPage, type HttpRequest, type HttpResponse } from "./types.ts";

/** The content types that are a document, and therefore Markdown once `readable.ts` has read them. */
const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);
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
    if ((response.status < 200 || response.status >= 300) && !CHALLENGE_STATUSES.has(response.status)) {
      throw new WebFetchError("http-status", `HUI fetched ${address} and it answered ${response.status}: there is no page to read.`);
    }

    const type = mediaType(response.headers["content-type"]);
    if (type !== "" && !HTML_TYPES.has(type) && !TEXT_TYPES.has(type)) {
      throw new WebFetchError("unsupported-type", `${address} is ${type}, and HUI reads HTML and text pages: open it with the browser tool instead.`);
    }

    let title = "";
    let publishedAt: string | null = null;
    let markdown = "";
    let shell = false;
    let challenge: string | undefined;
    if (HTML_TYPES.has(type) || type === "") {
      // A document that names no type is read as a page: the alternative is refusing a page a server mislabelled.
      const readable = extractReadable(response.body, address);
      title = readable.title;
      publishedAt = readable.publishedAt;
      markdown = readable.markdown;
      shell = readable.looksLikeShell;
      // The body is read even when the answer was a content status: Cloudflare answers 200 with a managed challenge.
      const detected = detectAntibotChallenge({ url: address, status: response.status, headers: response.headers, html: response.body });
      if (detected !== null) challenge = detected.kind;
    } else {
      markdown = type === "application/json" ? fenced(response.body) : response.body;
      title = nameOf(address);
    }

    const cut = markdown.length > MAX_MARKDOWN_CHARS;
    return {
      page: {
        url: address,
        finalUrl: address,
        title,
        publishedAt,
        markdown: clip(markdown, MAX_MARKDOWN_CHARS),
        // The page is longer than what is held either way: the Markdown cap cut it, or the byte cap cut the document it
        // was read from.
        truncated: cut || response.truncated,
        ...(challenge === undefined ? {} : { challenge }),
        shell,
        fetchedAt: deps.now(),
      },
    };
  };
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

/** A `content-type` down to its media type: `Text/HTML; charset=utf-8` is `text/html`. */
function mediaType(header: string | undefined): string {
  if (header === undefined) return "";
  return header.split(";")[0]?.trim().toLowerCase() ?? "";
}

/** A JSON answer as Markdown: one fenced block, in a fence longer than any run of backticks the body already holds. */
function fenced(body: string): string {
  const fence = body.includes("```") ? "````" : "```";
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
