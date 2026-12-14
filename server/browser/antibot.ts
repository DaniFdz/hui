/**
 * Telling an antibot block from a page: what a navigation the browser landed on
 * came back as a Cloudflare, DataDome, HUMAN/PerimeterX, Google, Akamai or
 * CAPTCHA challenge, and the two lines a conversation shows for one.
 *
 * It reads only what the caller already holds — the final URL, the status, the
 * response headers when a recorded request log supplied them, and the document —
 * and of the document only the first `ANTIBOT_HEAD_BYTES`, so a ten-megabyte
 * page costs what a small one does. Every answer names a fixed `signal` token
 * declared here; a page's own text is never copied into one, so nothing
 * page-sourced can reach a transcript through it.
 *
 * The header rule has no live caller. The probe that reads a managed tab sends
 * one `Runtime.evaluate` and starts no request log, and CDP reports response
 * headers only while one is capturing, so on the browser path Cloudflare is
 * recognised from its markup and its title. `cf-mitigated-header` is the rule for
 * a caller that does supply recorded headers, and it needs the value `challenge`.
 *
 * It is pure — no browser, no socket, no clock — and deliberately conservative.
 * A bare `403` or `503` is not a signal (a status may sharpen one, never stand
 * for one, since Cloudflare answers 200 with a managed challenge), nor is a
 * `server: cloudflare` or `x-datadome` header, which ordinary pages behind those
 * front ends carry. Prose never fires either: `Just a moment` counts inside
 * `<title>` only, `captcha` only as a real widget, `unusual traffic` only as the
 * identifier `unusualTraffic`, and Akamai only with its hex reference number.
 *
 * The widget is the one marker a status has to sharpen: it counts only on a
 * 400-599 response, because a 200 page that draws `g-recaptcha` is a page that
 * embeds a CAPTCHA — a sign-in or contact form — not a page a challenge replaced.
 * The cost is stated rather than hidden: a challenge served as a 200 whose only
 * marker is a widget is not reported, and every vendor marker above still is.
 */

/** The kinds of challenge this recognizes, in the order they are looked for: a page that is two at once is the earlier one. */
export const ANTIBOT_KINDS = ["cloudflare", "datadome", "perimeterx", "google", "akamai", "captcha"] as const;

export type AntibotKind = (typeof ANTIBOT_KINDS)[number];

/** A block and the fixed token that named it: `signal` is never page text, so it is safe to show. */
export type AntibotChallenge = { kind: AntibotKind; signal: string };

/** How much of a document is read: every challenge shows its marker near the top, and the bound keeps the cost flat. */
export const ANTIBOT_HEAD_BYTES = 65_536;

export type AntibotPage = {
  url: string;
  /** The response's status, when the caller knows it; never required, and never a signal on its own. */
  status?: number | undefined;
  /** Response headers, when the caller has them (only a recorded request log does). */
  headers?: Readonly<Record<string, string | undefined>> | undefined;
  html: string;
};

/** What each kind is called in the line a conversation reads; the summary is HUI's own words, never the page's. */
const SUMMARIES: Record<AntibotKind, string> = {
  cloudflare: "Cloudflare served a browser challenge instead of the page",
  datadome: "DataDome served a CAPTCHA instead of the page",
  perimeterx: "HUMAN/PerimeterX served a verification challenge instead of the page",
  google: "Google served its unusual-traffic block instead of results",
  akamai: "Akamai served a reference-number block instead of the page",
  captcha: "the page shows a CAPTCHA challenge instead of its content",
};

/** The second line every block carries: the one way out, and the reason a second try is not it. */
const HANDOFF_LINE =
  "To clear it by hand, call handoff once with one sentence saying what the operator must do; HUI's browser keeps the cookies of the challenge they clear, so later calls pass. If a second block appears on the same attempt, stop there and report it instead of retrying.";

/** Cloudflare's interstitial is titled this, sometimes with an ellipsis: the only place the words count. */
const JUST_A_MOMENT = "just a moment";

/** The directory Cloudflare's challenge and JS-detections scripts share: on its own it names neither. */
const CHALLENGE_PLATFORM = "/cdn-cgi/challenge-platform/";

/** How far past that directory an orchestrated bundle's own path may sit, as in `h/b/orchestrate/chl_page/v1`. */
const CHALLENGE_PLATFORM_WINDOW = 80;

/** Iframe paths only a real CAPTCHA widget loads. */
const CAPTCHA_IFRAMES = ["recaptcha/api2/anchor", "recaptcha/enterprise/anchor", "hcaptcha.com", "challenges.cloudflare.com"];

/** The class names a CAPTCHA widget mounts into, matched as whole class values. */
const CAPTCHA_CLASSES = new Set(["g-recaptcha", "h-captcha", "cf-turnstile"]);

/** Akamai's block carries `Reference #18.` and six or more hex digits. Bounded: a literal prefix, one of two literals,
 * then one hex run — no nesting and no `.*` between optional groups, so it cannot backtrack. It runs on the folded
 * head, which is lowercase-only, so it needs no `i` flag. */
const AKAMAI_REFERENCE = /reference (?:#|&#35;)18\.[0-9a-f]{6,}/u;

/** The whitespace between class names. No nesting, so it cannot backtrack. */
const CLASS_SEPARATOR = /[ \t\r\n\f]+/u;

/** A class attribute longer than this belongs to no widget, and splitting it would only cost. */
const MAX_CLASS_ATTR = 1_024;

/** A URL's host is at most 253 bytes, which bounds the walk back to where it starts. */
const MAX_HOST_BYTES = 253;

const QUOTE_DOUBLE = 34;
const QUOTE_SINGLE = 39;
const EQUALS = 61;

/**
 * The challenge a page is, or `null` when it is an ordinary page: the first kind
 * in `ANTIBOT_KINDS` that a signal names, decided from the head of the document
 * and the response's own headers.
 */
export function detectAntibotChallenge(page: AntibotPage): AntibotChallenge | null {
  // Exactly once, and everything below searches this: a regex or `includes` over the whole document would make a long
  // page cost what its length says instead of a fixed 64 KiB.
  const head = page.html.slice(0, ANTIBOT_HEAD_BYTES);
  const folded = foldAscii(head);
  return (
    cloudflareChallenge(page.headers, folded) ??
    datadomeChallenge(folded) ??
    perimeterxChallenge(folded) ??
    googleChallenge(page.url, folded) ??
    akamaiChallenge(folded) ??
    captchaChallenge(page.status, folded)
  );
}

/** The two model-facing lines a blocked navigation result carries. */
export function antibotLine(challenge: AntibotChallenge): string {
  return [
    `Blocked by antibot challenge (${challenge.kind}): ${SUMMARIES[challenge.kind]}. Do not reload or retry in a loop; hand off once to the operator or use a non-browser source.`,
    HANDOFF_LINE,
  ].join("\n");
}

function cloudflareChallenge(headers: AntibotPage["headers"], folded: string): AntibotChallenge | null {
  // The one header that announces a challenge, and only with that value: `server: cloudflare` says nothing, since it
  // sits on every ordinary page behind Cloudflare. The status is not consulted, because a managed challenge is a 200.
  if (headerValue(headers, "cf-mitigated")?.trim().toLowerCase() === "challenge") return { kind: "cloudflare", signal: "cf-mitigated-header" };
  if (hasOrchestratedChallengeBundle(folded)) return { kind: "cloudflare", signal: "challenge-platform-script" };
  // Cloudflare's own challenge object, which a challenge page writes, rather than the `__cf_chl_` cookie family a help
  // page that talks about Cloudflare can name.
  if (folded.includes("__cf_chl_opt")) return { kind: "cloudflare", signal: "cf-chl-opt" };
  if (startsWithJustAMoment(titleText(folded))) return { kind: "cloudflare", signal: "just-a-moment-title" };
  return null;
}

function datadomeChallenge(folded: string): AntibotChallenge | null {
  // The domain has to be one the page loads from, not words a help page can name: the token is `-host`, and a prose
  // mention is not an address. The script and the cookie it writes, together, are the other way in.
  if (hasHostInUrl(folded, "captcha-delivery.com")) return { kind: "datadome", signal: "datadome-captcha-host" };
  // The script's own name plus one of the ways it writes a cookie: either alone is a mention, not a block.
  const setsCookie = folded.includes("document.cookie") || folded.includes("_dd_s") || folded.includes("dd_cookie_test_");
  if (folded.includes("datadome") && setsCookie) return { kind: "datadome", signal: "datadome-cookie-and-script" };
  return null;
}

function perimeterxChallenge(folded: string): AntibotChallenge | null {
  if (folded.includes("_pxcaptcha")) return { kind: "perimeterx", signal: "px-captcha" };
  // The CDN has to be one the page loads from, as DataDome's is: prose that names the host asks it for nothing.
  if (hasHostInUrl(folded, "px-cdn.net")) return { kind: "perimeterx", signal: "px-cdn-host" };
  return null;
}

function googleChallenge(url: string, folded: string): AntibotChallenge | null {
  if (urlPath(url).includes("/sorry/")) return { kind: "google", signal: "google-sorry-url" };
  // The identifier, not the phrase: a page that talks about unusual traffic writes two words.
  if (folded.includes("unusualtraffic")) return { kind: "google", signal: "google-unusual-traffic" };
  return null;
}

function akamaiChallenge(folded: string): AntibotChallenge | null {
  if (AKAMAI_REFERENCE.test(folded)) return { kind: "akamai", signal: "akamai-reference-number" };
  // An address the page loads, not words it prints: a mention of the error host is not a frame served from it.
  if (hasHostInUrl(folded, "errors.edgesuite.net")) return { kind: "akamai", signal: "akamai-edgesuite-host" };
  return null;
}

function captchaChallenge(status: AntibotPage["status"], folded: string): AntibotChallenge | null {
  // A widget is markup a page chooses to load, so on its own it says the page embeds a CAPTCHA, not that one replaced
  // the page: a sign-in or contact form carries the same markup a challenge does. Only a refused response, which is
  // what a challenge that failed to hide behind one looks like, sharpens it into a block. A page whose status the
  // caller never learned keeps its widget as ordinary markup, which is why `status` stays optional.
  if (!isErrorStatus(status)) return null;
  // A widget, not the word: a paragraph that names `g-recaptcha` draws nothing.
  if (hasCaptchaClass(folded) || folded.includes("data-sitekey")) return { kind: "captcha", signal: "captcha-widget" };
  if (CAPTCHA_IFRAMES.some((host) => folded.includes(host))) return { kind: "captcha", signal: "captcha-widget" };
  return null;
}

/**
 * Whether the page loads one of Cloudflare's orchestrated challenge bundles. The platform prefix alone is too wide: an
 * ordinary page behind Cloudflare carries its JS-detections script at `/cdn-cgi/challenge-platform/scripts/jsd/main.js`,
 * which is no challenge. A bundle's own directory — `h/b/orchestrate/chl_page/v1`, `orchestrate/managed`,
 * `orchestrate/jsch` — follows the prefix inside a fixed window, so every occurrence is examined and no regex sees the
 * page.
 */
function hasOrchestratedChallengeBundle(folded: string): boolean {
  let at = folded.indexOf(CHALLENGE_PLATFORM);
  while (at >= 0) {
    const path = at + CHALLENGE_PLATFORM.length;
    if (folded.slice(path, path + CHALLENGE_PLATFORM_WINDOW).includes("/orchestrate/")) return true;
    at = folded.indexOf(CHALLENGE_PLATFORM, path);
  }
  return false;
}

/** Whether a response says the page was refused. Cloudflare answers 200, so no other kind consults this. */
function isErrorStatus(status: AntibotPage["status"]): boolean {
  return status !== undefined && status >= 400 && status <= 599;
}

/** A response header by name, folded for the comparison: a recorded log keeps the name as the server sent it. */
function headerValue(headers: AntibotPage["headers"], name: string): string | undefined {
  if (!headers) return undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return value;
  }
  return undefined;
}

/** The document's `<title>` text, from the folded head: found by `indexOf`, so no regex sees the page. */
function titleText(folded: string): string {
  const open = folded.indexOf("<title");
  if (open < 0) return "";
  const start = folded.indexOf(">", open);
  if (start < 0) return "";
  const end = folded.indexOf("</title", start + 1);
  if (end < 0) return "";
  return folded.slice(start + 1, end).trim();
}

/** A title that is Cloudflare's, not one that merely begins with the words: the rest has to be the ellipsis or nothing. */
function startsWithJustAMoment(title: string): boolean {
  if (!title.startsWith(JUST_A_MOMENT)) return false;
  const rest = title.slice(JUST_A_MOMENT.length).trim();
  return rest === "" || rest === "…" || rest === "...";
}

/** The URL's path, or `""` when the caller handed something that is not a URL: no throw, and no match made up from text. */
function urlPath(url: string): string {
  try {
    return new URL(url).pathname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Whether the page points at `host` as a URL does: a subdomain label or `//` before it. Prose that names the domain
 * ("a captcha-delivery.com notice") is not an address the page loads from, and the walk back over the labels it could
 * belong to is capped at the longest host a URL may carry.
 */
function hasHostInUrl(folded: string, host: string): boolean {
  let at = folded.indexOf(host);
  while (at >= 0) {
    const floor = Math.max(0, at - MAX_HOST_BYTES);
    let start = at;
    while (start > floor && isHostChar(folded.charCodeAt(start - 1))) start -= 1;
    if (start > 0 && folded[start - 1] === "/") return true;
    at = folded.indexOf(host, at + host.length);
  }
  return false;
}

/** Whether the head writes a class attribute whose value is a CAPTCHA widget's, as in `class="g-recaptcha"`. */
function hasCaptchaClass(folded: string): boolean {
  let at = folded.indexOf("class");
  while (at >= 0) {
    const next = at + "class".length;
    // `class` as the tail of another attribute's name, such as `data-class`, opens no class attribute.
    if (at === 0 || !isNameChar(folded.charCodeAt(at - 1))) {
      const value = classValueAt(folded, next);
      if (value !== undefined && classListHasCaptcha(value)) return true;
    }
    at = folded.indexOf("class", next);
  }
  return false;
}

/** The value of the `class="…"` attribute that starts at `from`, when there is one to read. */
function classValueAt(folded: string, from: number): string | undefined {
  let at = from;
  while (at < folded.length && isSpace(folded.charCodeAt(at))) at += 1;
  if (folded.charCodeAt(at) !== EQUALS) return undefined;
  at += 1;
  while (at < folded.length && isSpace(folded.charCodeAt(at))) at += 1;
  const quote = folded.charCodeAt(at);
  // A widget always quotes its class value; an unquoted one is a template fragment, not a mounted widget.
  if (quote !== QUOTE_DOUBLE && quote !== QUOTE_SINGLE) return undefined;
  const end = folded.indexOf(quote === QUOTE_DOUBLE ? "\"" : "'", at + 1);
  if (end < 0 || end - at - 1 > MAX_CLASS_ATTR) return undefined;
  return folded.slice(at + 1, end);
}

function classListHasCaptcha(value: string): boolean {
  for (const name of value.split(CLASS_SEPARATOR)) {
    if (CAPTCHA_CLASSES.has(name)) return true;
  }
  return false;
}

/** The head with ASCII letters folded to lowercase, which keeps every index: `toLowerCase` can change a string's
 * length, and every offset found during the search has to address the same copy it was found in. Bounded and literal. */
function foldAscii(text: string): string {
  return text.replace(/[A-Z]/gu, (letter) => letter.toLowerCase());
}

function isHostChar(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 45 || code === 46;
}

/** A character an attribute name may hold, so `data-class` does not read as `class`. */
function isNameChar(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 45 || code === 95 || code === 58;
}

function isSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}
