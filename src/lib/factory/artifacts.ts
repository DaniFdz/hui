/**
 * The Software Factory's adapter onto the shared Artifacts renderer: a lane's artifact (a pull request, a staged
 * screenshot, a diff, a rendered plan, report, review or note) and a Decision Inbox evidence item (a screenshot, a
 * diff or a preview link) expressed as the `Artifact` payload `components/artifact-content.ts` draws. A Factory card
 * therefore shows the same GitHub embed, Markdown body, link card and zoomable media viewer as the Artifacts Work
 * view, without a second set of drawing code.
 *
 * Pure: no filesystem or network access and no markup. An item the shared renderer has nothing to draw for — a bare
 * path, a report with no body — adapts to `undefined` and its view keeps its own plain fallback.
 *
 * Three rules keep a card from fetching or running anything it was not handed by the gateway: an image is only ever the
 * gateway's own media route or an inline data URL, a diff's fence is always longer than any backtick run its content
 * already holds (and an already fenced diff is left as it arrived), and a plain anchor goes through `safeLinkHref`.
 */
import type { Artifact } from "../../api/artifacts.ts";
import type { FactoryArtifact, FactoryDecisionEvidence } from "../../api/schema/factory.ts";

/** Factory payloads are synthesized per render and never revised in place, so every one is version 1. */
const VERSION = 1;

/** The identity and stamps every adapted artifact carries, which `renderArtifactBody` keys its own memoisation on. */
type Stamp = { id: string; version: number; createdAt: string; updatedAt: string };

/** A URL the browser opens: only an http(s) href is the shared renderer's to embed or card. */
function isHttpUrl(value: string | undefined): value is string {
  return Boolean(value && /^https?:\/\//iu.test(value));
}

/**
 * A URL the browser draws as an image: the gateway's own media route or an inline data URL. A remote `https?://` link
 * is never accepted, so rendering a card never puts a third-party image request on the page.
 */
function isImageUrl(value: string | undefined): value is string {
  if (!value) return false;
  return value.startsWith("/__hui/media/") || /^data:image\//iu.test(value);
}

/**
 * The href safe to put in a plain anchor: an http(s) URL, or a root-relative path (`/…`, but never the
 * protocol-relative `//host`). Anything else — `javascript:`, `data:`, `vbscript:`, `file:`, empty — answers
 * `undefined`, and the view draws no anchor for it.
 */
export function safeLinkHref(value: string | undefined): string | undefined {
  const href = value?.trim();
  if (!href) return undefined;
  if (/^https?:\/\//iu.test(href)) return href;
  return href.startsWith("/") && !href.startsWith("//") ? href : undefined;
}

/** The filename a staged screenshot is named after: the URL's own basename when it has one, else its label. */
function imageName(url: string, label: string): string {
  if (!url.startsWith("data:")) {
    const path = url.split(/[?#]/u)[0] ?? "";
    const base = path.slice(path.lastIndexOf("/") + 1);
    if (base.includes(".")) return base;
  }
  return label.trim() || "screenshot.png";
}

/** An image artifact: the shared renderer draws it as a zoomable thumbnail in the shared media viewer. */
function imageArtifact(stamp: Stamp, title: string, url: string): Artifact {
  return {
    ...stamp,
    kind: "media",
    title,
    media: { id: stamp.id, name: imageName(url, title), kind: "image", mimeType: "image/png", size: 0, url },
  };
}

/**
 * A diff's content as Markdown: fenced as a diff, unless it already arrives as one complete fenced block at the top
 * level (its first non-empty line opens a fence and its last line closes one at least that long), which is handed over
 * as it arrived. The fence it adds is longer than any backtick run the content already holds, so the diff's own
 * backticks can never close it early and leave the rest of the diff as Markdown prose.
 */
function fencedDiff(content: string): string {
  const trimmed = content.replace(/\n+$/u, "");
  const lines = trimmed.split("\n");
  const firstIndex = lines.findIndex((line) => line.trim() !== "");
  const opener = /^(`{3,})[^`]*$/u.exec((lines[firstIndex] ?? "").trim());
  const closer = /^(`{3,})$/u.exec((lines[lines.length - 1] ?? "").trim());
  if (opener && closer && firstIndex < lines.length - 1 && closer[1]!.length >= opener[1]!.length) return trimmed;

  const longestRun = Math.max(0, ...[...trimmed.matchAll(/`+/gu)].map((match) => match[0].length));
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return `${fence}diff\n${trimmed}\n${fence}`;
}

/**
 * One lane artifact as the shared renderer's payload: a pull request becomes a PR embed, a preview a link card, a
 * staged screenshot media, and any artifact carrying `content` a Markdown body (a diff fenced as a diff). An artifact
 * with neither a usable href nor content returns `undefined`.
 */
export function factoryArtifactBody(artifact: FactoryArtifact): Artifact | undefined {
  const href = artifact.href?.trim();
  const stamp: Stamp = { id: artifact.id, version: VERSION, createdAt: artifact.createdAt, updatedAt: artifact.createdAt };

  if (artifact.kind === "pr" && isHttpUrl(href)) return { ...stamp, kind: "pr", title: artifact.label, url: href };
  if (artifact.kind === "preview" && isHttpUrl(href)) return { ...stamp, kind: "link", title: artifact.label, url: href };
  if (artifact.kind === "screenshot" && isImageUrl(href)) return imageArtifact(stamp, artifact.label, href);

  const content = artifact.content ?? "";
  if (content.trim() === "") return undefined;
  return { ...stamp, kind: "markdown", title: artifact.label, content: artifact.kind === "diff" ? fencedDiff(content) : content };
}

/**
 * One Decision Inbox evidence item as the shared renderer's payload: a staged screenshot becomes zoomable media and a
 * diff or preview link a link card (or a GitHub embed, for a GitHub URL). Evidence carries no id and no timestamp of
 * its own — its kind and link (or label) name it, and its card owns the time — and its summary stays the view's own
 * Markdown, so evidence the renderer has nothing to draw for returns `undefined`.
 */
export function factoryEvidenceBody(item: FactoryDecisionEvidence): Artifact | undefined {
  const href = item.href?.trim();
  const stamp: Stamp = {
    id: `evidence-${item.kind}-${href ?? item.label}`.replace(/[^A-Za-z0-9._-]+/gu, "-").slice(0, 96),
    version: VERSION,
    createdAt: "",
    updatedAt: "",
  };

  if (item.kind === "screenshot" && isImageUrl(href)) return imageArtifact(stamp, item.label, href);
  if ((item.kind === "diff" || item.kind === "preview") && isHttpUrl(href)) return { ...stamp, kind: "link", title: item.label, url: href };
  return undefined;
}
