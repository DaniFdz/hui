/**
 * Pure presentation helpers for the Artifacts Work view: kind labels, live revision signatures, relative timestamps,
 * byte-size formatting and URL helpers. Fetching and live caching live in `api/artifacts.ts` and `lib/artifacts-store.ts`.
 */
import type { ArtifactKind, ArtifactMediaKind, ArtifactSummary } from "../api/schema/artifacts.ts";
import { githubRefsInText } from "./markdown/github-links.ts";

export function artifactKindLabel(kind: ArtifactKind, mediaKind?: ArtifactMediaKind): string {
  if (kind === "pr") return "Pull request";
  if (kind === "mermaid") return "Mermaid";
  if (kind === "html") return "HTML POC";
  if (kind === "markdown") return "Markdown";
  if (kind === "link") return "Link";
  if (mediaKind === "image") return "Image";
  if (mediaKind === "video") return "Video";
  if (mediaKind === "audio") return "Audio";
  return "File";
}

/** Stable change signature for a conversation's artifacts; changes whenever an artifact is added, edited or removed. */
export function artifactSignature(items: readonly Pick<ArtifactSummary, "id" | "version" | "updatedAt">[]): string {
  return items.map((item) => `${item.id}@${item.version}:${item.updatedAt}`).join("|");
}

export function formatArtifactBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(value >= 10 ? 1 : 2).replace(/\.0+$/u, "")} ${units[index]!}`;
}

export function formatRelativeArtifactTime(iso: string, nowMs = Date.now()): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "";
  const seconds = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (seconds < 10) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function artifactLinkHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).host;
  } catch {
    return rawUrl;
  }
}

export function isGitHubArtifactUrl(rawUrl: string | undefined): boolean {
  return Boolean(rawUrl && githubRefsInText(rawUrl).length > 0);
}

const ARTIFACT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

/** Parses an exact `artifact:<id>` reference (e.g. inside an inline code span) into its artifact id. */
export function parseArtifactReference(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith("artifact:")) return undefined;
  const id = trimmed.slice("artifact:".length);
  return ARTIFACT_ID_RE.test(id) ? id : undefined;
}

export type InlineArtifactCall = {
  artifactId: string;
  title?: string;
  kind?: ArtifactKind;
  pending: boolean;
};

/**
 * Extracts an inline-shown `artifact` tool call (`action: "show"` or `upsert` with `inline: true`).
 * Silent background upserts/lists/removes and failed calls return `undefined` so they stay ordinary tool rows.
 */
export function inlineArtifactCall(item: {
  kind?: string;
  name?: string;
  status?: string;
  failed?: boolean;
  args?: unknown;
  details?: unknown;
}): InlineArtifactCall | undefined {
  if (item.kind !== "tool" || item.name !== "artifact") return undefined;
  if (item.failed || item.status === "failed") return undefined;

  const details = item.details && typeof item.details === "object" && !Array.isArray(item.details)
    ? item.details as Record<string, unknown>
    : undefined;
  const args = item.args && typeof item.args === "object" && !Array.isArray(item.args)
    ? item.args as Record<string, unknown>
    : undefined;

  const running = (item.status ?? "running") === "running";
  if (details?.["inline"] === true) {
    const art = details["artifact"] && typeof details["artifact"] === "object" && !Array.isArray(details["artifact"])
      ? details["artifact"] as Record<string, unknown>
      : undefined;
    const artifactId = typeof art?.["id"] === "string" ? art["id"] : (typeof args?.["id"] === "string" ? args["id"].trim() : "");
    if (!artifactId) return undefined;
    const title = typeof art?.["title"] === "string" ? art["title"] : (typeof args?.["title"] === "string" ? args["title"].trim() : undefined);
    const kind = typeof art?.["kind"] === "string" ? art["kind"] as ArtifactKind : (typeof args?.["kind"] === "string" ? args["kind"] as ArtifactKind : undefined);
    return { artifactId, ...(title ? { title } : {}), ...(kind ? { kind } : {}), pending: false };
  }

  if (running) {
    const action = typeof args?.["action"] === "string" ? args["action"].trim() : "";
    const isInline = action === "show" || (action === "upsert" && args?.["inline"] === true);
    const artifactId = typeof args?.["id"] === "string" ? args["id"].trim() : "";
    if (!isInline || !artifactId) return undefined;
    const title = typeof args?.["title"] === "string" && args["title"].trim() ? args["title"].trim() : undefined;
    const kind = typeof args?.["kind"] === "string" ? args["kind"] as ArtifactKind : undefined;
    return { artifactId, ...(title ? { title } : {}), ...(kind ? { kind } : {}), pending: true };
  }

  return undefined;
}
