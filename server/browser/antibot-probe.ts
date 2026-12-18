/**
 * Reads the document one managed tab has committed — its URL, its HTTP status and its leading markup — so
 * `antibot.ts` can say whether the page is an antibot challenge instead of the page that was asked for. It reads
 * the committed document and nothing else: it never navigates, reloads or retries, so a probe that cannot answer
 * leaves the navigation exactly as it was.
 */
import { ANTIBOT_HEAD_BYTES, detectAntibotChallenge, type AntibotChallenge } from "./antibot.ts";
import type { CdpConnection } from "./cdp.ts";

/** One `Runtime.evaluate` that answers the question the detector asks, and serializes no more DOM than it reads. */
export const ANTIBOT_PROBE_SCRIPT = String.raw`(() => {
  const limit = ${ANTIBOT_HEAD_BYTES};
  // A marker in the body must never be starved by a bloated head: a 403 whose head holds a stylesheet bigger than the
  // whole budget would otherwise fill it before the body is read. The head contributes at most three quarters of the
  // budget, and the body's children are appended until the full 64 KiB is read, so the detector still reads no more.
  const headLimit = ${Math.floor((ANTIBOT_HEAD_BYTES * 3) / 4)};
  const navigation = performance.getEntriesByType("navigation")[0];
  const status = typeof navigation?.responseStatus === "number" ? navigation.responseStatus : 0;
  let html = document.head ? document.head.outerHTML : "";
  if (html.length > headLimit) html = html.slice(0, headLimit);
  // The detector reads the first 64 KiB and no further, so an early exit keeps a multi-megabyte page from being
  // serialized in full just to answer one question about a challenge page it will not match beyond that point.
  for (const child of Array.from(document.body ? document.body.children : [])) {
    if (html.length >= limit) break;
    html += child.outerHTML;
  }
  return { url: location.href, status, html: html.slice(0, limit) };
})()`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The challenge this tab's committed document shows, or `null`.
 *
 * Best effort by design: a probe that cannot read the page must never fail a navigation, so every failure — a
 * non-HTTP page, a closed connection, a timeout, a page that throws — answers `null` and the call proceeds as if
 * there were no challenge.
 */
export async function readAntibotChallenge(
  connection: Pick<CdpConnection, "send">,
  sessionId: string,
  url: string,
): Promise<AntibotChallenge | null> {
  if (!/^https?:/iu.test(url)) return null;
  const answer = await connection
    .send("Runtime.evaluate", { expression: ANTIBOT_PROBE_SCRIPT, returnByValue: true }, sessionId, 5_000)
    .catch(() => undefined);
  if (!answer || answer["exceptionDetails"] !== undefined) return null;
  const remote = isRecord(answer["result"]) ? answer["result"] : undefined;
  const value = isRecord(remote?.["value"]) ? remote["value"] : undefined;
  const status = typeof value?.["status"] === "number" ? value["status"] as number : undefined;
  const html = typeof value?.["html"] === "string" ? value["html"] as string : "";
  const committed = typeof value?.["url"] === "string" && value["url"] ? value["url"] as string : url;
  return detectAntibotChallenge({ url: committed, ...(status === undefined ? {} : { status }), html });
}
