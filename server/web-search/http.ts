/**
 * The one transport under the gateway's web tools: what HUI sends an engine or a page, read to a byte cap, decoded and
 * bounded, with redirects followed by hand and every hop's address pinned to the one that was checked.
 *
 * It owns connecting, the timeout, the byte caps, decompression, redirects, the media type an answer declares, and the
 * pacing of an engine that asks for it. It does not decide which addresses are allowed — that is `ssrf.ts`, asked through `options.vetted` — and it does
 * not read a page (`readable.ts`) or shape a citation (`search.ts`). Cookies are never sent: one agent reads every
 * page, so no page ever answers as the person reading the conversation.
 */
import { request as nodeHttpRequest } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage, RequestOptions } from "node:http";
import { request as nodeHttpsRequest } from "node:https";
import type { Transform } from "node:stream";
import { createBrotliDecompress, createGunzip, createUnzip } from "node:zlib";
import { clip, collapse } from "./text.ts";
import { HUI_USER_AGENT, type HttpRequest, type HttpResponse } from "./types.ts";

/** How many redirects one request may follow: three hops, then HUI stops and says so. */
export const MAX_REDIRECTS = 3;

/** The one agent identity HUI has: one string, so a page's policy and a 429 have one thing to name. */
const ACCEPT = "text/html,application/xhtml+xml,application/xml,application/json,text/plain;q=0.9,*/*;q=0.8";
const ACCEPT_ENCODING = "gzip, deflate, br";
/** The statuses that move a page somewhere else, and are therefore followed by hand. */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** HUI's own fallback for a POST body whose caller did not name its type. */
const FORM_TYPE = "application/x-www-form-urlencoded";

/** A request HUI could not complete: it ran out of time, exceeded a cap, or never reached the host at all. */
export class HttpFailure extends Error {
  readonly kind: "timeout" | "too-large" | "network";
  constructor(kind: HttpFailure["kind"], message: string) {
    super(message);
    this.name = "HttpFailure";
    this.kind = kind;
  }
}

export type HttpOptions = {
  timeoutMs: number;
  maxBytes: number;
  signal?: AbortSignal | undefined;
  /** Present only for a page the agent named: every hop is resolved and checked, and the socket is pinned to the address
   *  that passed, so a name cannot answer publicly once and privately the second time. */
  vetted?: { lookup: (host: string) => Promise<{ address: string; family: 4 | 6 }> } | undefined;
  /** Redirects followed by hand so each hop can be checked again; 0 for an adapter, 3 for a page. */
  maxRedirects?: number | undefined;
};

/** A response's head, before its body is read: enough to know whether this hop is a redirect nobody needs to read. */
type HopHead = { status: number; headers: Record<string, string>; response: IncomingMessage };

/** What was read of one body, and what the server said it would send. */
type Body = { body: string; bytes: number; announcedBytes: number | undefined; truncated: boolean };

/**
 * One request HUI makes, answered as the body it read, with the status, the headers and the address of the last hop.
 * Redirects are followed by hand so every hop is checked by `options.vetted` again, and a hop that redirect is dropped
 * unread.
 */
export async function httpRequest(request: HttpRequest, options: HttpOptions): Promise<HttpResponse> {
  const maxRedirects = Math.max(0, options.maxRedirects ?? 0);
  const maxBytes = Math.max(0, options.maxBytes);
  const outer = options.signal;
  if (outer?.aborted === true) throw outer.reason;
  let target = parseTarget(request.url);
  let method: "GET" | "POST" = request.method;
  let body = request.body;

  // The whole request — connect, headers, every hop and the body — has one deadline, so a slow server cannot buy
  // itself more time with a redirect.
  const controller = new AbortController();
  let waitingFor = target.host;
  const timer = setTimeout(() => {
    controller.abort(new HttpFailure("timeout", `HUI stopped waiting for ${waitingFor} after ${options.timeoutMs} ms.`));
  }, Math.max(1, options.timeoutMs));
  const forward = (): void => controller.abort(outer?.reason);
  outer?.addEventListener("abort", forward, { once: true });

  try {
    for (let redirects = 0; ; redirects++) {
      waitingFor = target.host;
      const pinned = options.vetted === undefined ? undefined : await pin(target, options.vetted, controller.signal);
      const head = await openHop(target, method, body, request.headers, pinned, controller.signal);
      const location = REDIRECT_STATUSES.has(head.status) ? head.headers["location"] : undefined;
      if (location === undefined) {
        const read = await readBody(head, { maxBytes, signal: controller.signal, host: target.host });
        // The last hop's own address: the page a redirect landed on is the one that served it, not the one asked for.
        return { status: head.status, headers: head.headers, url: target.href, ...read };
      }
      // A redirect's body is of no use to anyone: drop it rather than download it to a cap.
      head.response.destroy();
      if (redirects >= maxRedirects) {
        throw new HttpFailure("network", `HUI stopped following ${target.host}: it redirected more than ${maxRedirects} times.`);
      }
      const next = redirectTarget(target, location);
      if (head.status === 303) {
        method = "GET";
        body = undefined;
      }
      target = next;
    }
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", forward);
  }
}

/** At most `limit` tasks running, the rest queued in the order they were handed over. */
export function createLimiter(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  const width = Math.max(1, Math.trunc(limit));
  const queue: (() => void)[] = [];
  let active = 0;
  const startNext = (): void => {
    if (active < width) queue.shift()?.();
  };
  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const run = (): void => {
        active++;
        task().then(
          (value) => {
            active--;
            startNext();
            resolve(value);
          },
          (error: unknown) => {
            active--;
            startNext();
            reject(error instanceof Error ? error : new Error(String(error)));
          },
        );
      };
      if (active < width) run();
      else queue.push(run);
    });
}

/**
 * A per-engine "not before" clock, so one engine is asked again no sooner than its gap while another is asked at
 * once. Each call reserves its slot synchronously, before it waits, so two calls to one engine can never be reordered
 * by however long the first one waited.
 */
export function createPacer(): { pace(engine: string, gapMs: number, now?: number): Promise<void> } {
  const notBefore = new Map<string, number>();
  return {
    pace(engine, gapMs, now = Date.now()) {
      const reserved = notBefore.get(engine) ?? now;
      const start = Math.max(now, reserved);
      const wait = start - now;
      notBefore.set(engine, start + gapMs);
      if (wait <= 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        setTimeout(resolve, wait);
      });
    },
  };
}

/** A response's `content-type` down to its media type: `Text/HTML; charset=utf-8` is `text/html`. */
export function mediaType(header: string | undefined): string {
  if (header === undefined) return "";
  return header.split(";")[0]?.trim().toLowerCase() ?? "";
}

/** A URL HUI may ask, from its scheme alone: which hosts and addresses are allowed is `ssrf.ts`'s rule. */
function parseTarget(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpFailure("network", "HUI needs a full http or https address to fetch.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new HttpFailure("network", `HUI fetches http and https only, never ${url.protocol.replace(/:$/u, "")}.`);
  }
  return url;
}

/** Where a redirect points, resolved against the hop that sent it. Only `http(s)` is ever followed. */
function redirectTarget(current: URL, location: string): URL {
  let next: URL;
  try {
    next = new URL(location, current);
  } catch {
    throw new HttpFailure("network", `HUI stopped following a redirect from ${current.host}: its location is not an address.`);
  }
  if (next.protocol !== "http:" && next.protocol !== "https:") {
    throw new HttpFailure("network", `HUI stopped following a redirect to ${next.protocol.replace(/:$/u, "")}.`);
  }
  return next;
}

/**
 * The address this hop may connect to, asked of the guard so a redirect is checked like the first hop was. The guard's
 * refusal is passed on as it is, since it is HUI's own words about a host; nothing the target sent is ever in it. The
 * lookup is raced against the request's own abort, so a resolver that never answers cannot outlast `timeoutMs` and
 * leave a hop waiting on a name HUI has already stopped waiting for.
 */
async function pin(
  target: URL,
  vetted: NonNullable<HttpOptions["vetted"]>,
  signal: AbortSignal,
): Promise<{ address: string; family: 4 | 6 }> {
  const host = target.hostname.replace(/^\[/u, "").replace(/\]$/u, "");
  if (signal.aborted) throw signal.reason;
  try {
    const answer = await untilAborted(vetted.lookup(host), signal);
    return { address: answer.address, family: answer.family === 6 ? 6 : 4 };
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    const why = error instanceof Error ? collapse(error.message) : "";
    throw new HttpFailure("network", why === "" ? `HUI could not check ${host}, so it did not fetch it.` : clip(why, 300));
  }
}

/**
 * A promise answered only while the signal has not aborted: the signal's own reason wins the race, and whatever the
 * promise was waiting on is left behind. Its own rejection is still caught, so a lookup that fails after the abort is
 * never an unhandled rejection.
 */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    // The lookup may abort the signal synchronously, before this promise ever attaches its listener: the abort is
    // already the answer then, and a lookup that never settles must not outlast it.
    if (signal.aborted) {
      work.catch(() => undefined);
      reject(signal.reason);
      return;
    }
    const onAbort = (): void => {
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/** The headers of one hop: HUI's own identity, then whatever its caller meant to say. */
function headerSet(base: Record<string, string> | undefined, method: "GET" | "POST", body: string | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(base ?? {})) {
    const lower = name.toLowerCase();
    // A page is read as HUI, never as the person reading the conversation, and that person's cookies are not HUI's.
    if (lower === "cookie" || lower === "cookie2") continue;
    // HUI names itself on every request, and HUI is the one that has to decode what comes back, so neither the agent
    // nor the encodings are a caller's to change.
    if (lower === "user-agent" || lower === "accept-encoding") continue;
    headers[lower] = value;
  }
  headers["user-agent"] = HUI_USER_AGENT;
  headers["accept-encoding"] = ACCEPT_ENCODING;
  // An adapter that asks a JSON or feed API for its format says so in `accept`; a page is asked for as a page.
  headers["accept"] ??= ACCEPT;
  if (method === "POST" && body !== undefined && headers["content-type"] === undefined) headers["content-type"] = FORM_TYPE;
  return headers;
}

/** One request, up to the moment its response head arrives; a redirect never reads further than this. */
async function openHop(
  target: URL,
  method: "GET" | "POST",
  body: string | undefined,
  base: Record<string, string> | undefined,
  pinned: { address: string; family: 4 | 6 } | undefined,
  signal: AbortSignal,
): Promise<HopHead> {
  // A request already stopped is never sent: no socket is opened for a caller that is gone.
  if (signal.aborted) throw signal.reason;
  return await new Promise<HopHead>((resolve, reject) => {
    const options: RequestOptions = {
      method,
      headers: headerSet(base, method, body),
      // A socket of its own: a pooled one was opened for whichever address the name had then, not for this one.
      agent: false,
    };
    if (pinned !== undefined) {
      // The address was chosen and checked already; the name is never resolved a second time for this socket.
      options.lookup = (_hostname, lookupOptions, callback) => {
        const all = (lookupOptions as { all?: boolean }).all === true;
        if (all) callback(null, [{ address: pinned.address, family: pinned.family }]);
        else callback(null, pinned.address, pinned.family);
      };
    }
    const send = target.protocol === "https:" ? nodeHttpsRequest : nodeHttpRequest;
    const request = send(target, options);
    let settled = false;
    const settle = (outcome: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      outcome();
    };
    const onAbort = (): void => {
      request.destroy(asError(signal.reason));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    // The error listener stays for the life of the request: a socket destroyed after the answer arrived must not
    // become an unhandled `error` event.
    request.on("error", (error: Error) => {
      settle(() => {
        reject(signal.aborted ? signal.reason : networkFailure(target, error));
      });
    });
    request.on("response", (response: IncomingMessage) => {
      settle(() => {
        resolve({ status: response.statusCode ?? 0, headers: flatten(response.headers), response });
      });
    });
    if (body !== undefined) request.write(body);
    request.end();
  });
}

/**
 * One response's body, read to `maxBytes` and decoded as UTF-8, with a compressed body inflated on the way (also to a
 * cap, so a decompression bomb cannot spend more than the request was allowed). `bytes` is what was kept of the
 * decoded body and `announcedBytes` the `content-length` the server announced, which for a compressed body is the
 * wire size.
 */
async function readBody(head: HopHead, limits: { maxBytes: number; signal: AbortSignal; host: string }): Promise<Body> {
  const { response } = head;
  const { maxBytes, signal } = limits;
  if (signal.aborted) {
    // Nothing will read this body: dropping the socket is the whole of what is left to do with it.
    response.destroy();
    throw signal.reason;
  }
  const decoder = decoderFor(head.headers["content-encoding"]);
  const stream: NodeJS.ReadableStream = decoder ?? response;
  // The body arrives compressed on the wire and is inflated as it is read, so the cap counts the page and not the
  // archive it came in.
  if (decoder !== undefined) response.pipe(decoder);
  const announcedBytes = announced(head.headers["content-length"]);
  return await new Promise<Body>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let kept = 0;
    let wire = 0;
    let truncated = false;
    let settled = false;

    const cut = (): void => {
      response.destroy();
      decoder?.destroy();
    };
    const done = (outcome: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      stream.removeListener("data", onData);
      stream.removeListener("end", onEnd);
      outcome();
    };
    const collected = (): Body => ({ body: Buffer.concat(chunks).toString("utf8"), bytes: kept, announcedBytes, truncated });
    const onAbort = (): void => {
      done(() => reject(signal.reason));
      cut();
    };
    const onData = (chunk: Buffer): void => {
      if (kept >= maxBytes) {
        // The cap was filled exactly and the body goes on: it is longer than what HUI may keep, and nothing more is
        // read, so the caller is told the page it holds is a cut one.
        truncated = true;
        done(() => resolve(collected()));
        cut();
        return;
      }
      const room = maxBytes - kept;
      if (chunk.length > room) {
        chunks.push(chunk.subarray(0, room));
        kept = maxBytes;
        truncated = true;
        done(() => resolve(collected()));
        cut();
        return;
      }
      chunks.push(chunk);
      kept += chunk.length;
    };
    const onEnd = (): void => done(() => resolve(collected()));
    // A compressed body is capped on the wire too: the decoder's own cap stops an inflated body, and this stops a
    // body that spends its whole allowance before it says anything.
    const onWire = (chunk: Buffer): void => {
      wire += chunk.length;
      if (wire <= maxBytes) return;
      done(() => reject(new HttpFailure("too-large", `HUI stopped reading ${limits.host}: its compressed body is larger than ${maxBytes} bytes.`)));
      cut();
    };
    const failed = (): void => {
      done(() => reject(signal.aborted ? signal.reason : new HttpFailure("network", `HUI could not read the page from ${limits.host}.`)));
      cut();
    };

    signal.addEventListener("abort", onAbort, { once: true });
    stream.on("data", onData);
    stream.on("end", onEnd);
    if (decoder !== undefined) response.on("data", onWire);
    // Errors stay attached after settlement for the same reason the request's does: a destroyed socket reports one.
    response.on("error", failed);
    decoder?.on("error", failed);
  });
}

/** The decoder a response's `content-encoding` asks for, or `undefined` when the body is what it says it is. */
function decoderFor(encoding: string | undefined): Transform | undefined {
  const value = encoding?.trim().toLowerCase();
  if (value === "gzip" || value === "x-gzip") return createGunzip();
  // `deflate` is served both zlib-wrapped and raw, so the decoder that recognises either is the one to use.
  if (value === "deflate") return createUnzip();
  if (value === "br") return createBrotliDecompress();
  // `identity`, an absent header or an encoding HUI does not know: read the bytes exactly as they arrived.
  return undefined;
}

/** A response's headers as one value per name, since a caller reads `location` and `content-type` and not lists. */
function flatten(headers: IncomingHttpHeaders): Record<string, string> {
  const flattened: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    flattened[name] = Array.isArray(value) ? value.join(", ") : value;
  }
  return flattened;
}

/** The `content-length` a server announced, when it announced one that could be a byte count. */
function announced(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number.parseInt(value.trim(), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

/** A connection failure in HUI's words: the host, and Node's own code for what happened to the socket. */
function networkFailure(target: URL, error: Error): HttpFailure {
  const code = (error as NodeJS.ErrnoException).code;
  return new HttpFailure("network", `HUI could not reach ${target.host}${typeof code === "string" ? ` (${code})` : ""}.`);
}

/** An abort reason as something `destroy` accepts: whatever awaited the request sees the reason itself, not a copy. */
function asError(reason: unknown): Error {
  if (reason instanceof Error) return reason;
  return new Error(typeof reason === "string" ? reason : "HUI stopped the request.");
}
