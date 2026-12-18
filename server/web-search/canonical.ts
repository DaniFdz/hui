/**
 * What makes two spellings of one address the same page: the scheme and host folded, the default port and the fragment
 * gone, tracking parameters stripped, the rest sorted, and — for the weaker `canonicalKey` — `www.` and a trailing slash
 * folded too. The fusion dedupes on this, so it is the one place that decides whether two hits are one page.
 *
 * It owns addresses only. What a hit or a result holds is `types.ts`'s, and the sources that produce addresses are
 * `adapters.ts`'s.
 */

/**
 * Parameters that name a campaign or a visitor rather than a page: an engine's own tracking, a newsletter's, a social
 * network's. Dropping one can never change which page a server serves, which is why only these may go.
 */
const TRACKING = new Set([
  "fbclid", "gclid", "gclsrc", "dclid", "msclkid", "yclid", "igshid", "mc_cid", "mc_eid",
  "ref", "ref_src", "ref_url", "referrer", "source", "spm", "_ga", "_gl", "at_medium", "at_campaign",
  "trk", "trkcampaign", "sc_cid", "cmpid", "campaign_id", "ncid", "oly_enc_id", "oly_anon_id",
  "vero_id", "wickedid", "__s", "vero_conv",
]);

/** The family prefixes that are always tracking: every `utm_*` is a campaign tag. */
const TRACKING_PREFIXES = ["utm_"];

/**
 * An absolute `http(s)` address, normalized: an empty string when `raw` cannot be one — another scheme, garbage, or a
 * relative address with no `base` to resolve it against. The scheme and host are lowercased, the default port and the
 * fragment are gone, an empty path becomes `/`, and the query keeps only its meaningful parameters, sorted.
 */
export function canonicalUrl(raw: string, base?: string): string {
  const text = raw.trim();
  if (text === "") return "";
  let url: URL;
  try {
    url = base === undefined ? new URL(text) : new URL(text, base);
  } catch {
    // Not an address: a web search never invents one for it.
    return "";
  }
  // The WHATWG parser already lowercases the scheme and host and drops a port the scheme implies.
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  url.hash = "";
  url.search = meaningfulQuery(url.searchParams);
  return url.href;
}

/**
 * The identity of the page behind an address, or `""` when it cannot be one.
 *
 * The scheme is deliberately not part of it: the same page served over http and https is one page, and a source that
 * links to either must not fill the answer twice. The host keeps any non-default port, and a subdomain stays distinct —
 * `docs.example.com` and `example.com` are different pages — while a leading `www.` is folded because it is the same one.
 * A path keeps its case, its inner trailing slashes, and its parameters, and loses one trailing slash.
 */
export function canonicalKey(raw: string, base?: string): string {
  const absolute = canonicalUrl(raw, base);
  if (absolute === "") return "";
  const url = new URL(absolute);
  const host = url.hostname.startsWith("www.") ? url.hostname.slice(4) : url.hostname;
  const port = url.port === "" ? "" : `:${url.port}`;
  const path = url.pathname.endsWith("/") && url.pathname !== "/" ? url.pathname.slice(0, -1) : url.pathname;
  return `${host}${port}${path}${url.search}`;
}

/** The query with its tracking parameters gone and the rest sorted by name then value, so every spelling is one string. */
function meaningfulQuery(params: URLSearchParams): string {
  const kept: [string, string][] = [];
  for (const [name, value] of params) {
    if (isTracking(name)) continue;
    kept.push([name, value]);
  }
  kept.sort(comparePairs);
  // `URLSearchParams` encodes with the form rules, so `b%20c` and `b+c` both become `b+c` and stay one key.
  return kept.length === 0 ? "" : new URLSearchParams(kept).toString();
}

/** A name that only names a campaign or a visitor: the exact tracking names, and the `utm_*` family. */
function isTracking(name: string): boolean {
  const folded = name.toLowerCase();
  if (TRACKING.has(folded)) return true;
  return TRACKING_PREFIXES.some((prefix) => folded.startsWith(prefix));
}

/** Name, then value, by code unit: a stable order that does not depend on a locale or on the source's order. */
function comparePairs(left: [string, string], right: [string, string]): number {
  if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
  if (left[1] !== right[1]) return left[1] < right[1] ? -1 : 1;
  return 0;
}
