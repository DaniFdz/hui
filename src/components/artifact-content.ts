/**
 * Shared artifact rendering helpers used by both the Artifacts Work view (`components/artifacts-view.ts`) and inline
 * live artifact previews in the chat (`components/artifact-inline.ts`). Keeps PR embeds, Mermaid diagrams, sandboxed
 * HTML POCs, media previews, Markdown notes and links identical everywhere they appear.
 */
import { html, nothing, svg, type SVGTemplateResult, type TemplateResult } from "lit";
import { keyed } from "lit/directives/keyed.js";
import type { Artifact, ArtifactKind } from "../api/artifacts.ts";
import { artifactLinkHost, formatArtifactBytes, isGitHubArtifactUrl } from "../lib/artifacts.ts";
import { renderAgentMarkdown, renderMarkdown } from "../lib/markdown/markdown.ts";
import "./github-embeds.ts";
import "./widget-card.ts";

const svg14 = (body: SVGTemplateResult) => html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const artifactKindIcons: Record<ArtifactKind, TemplateResult> = {
  pr: svg14(svg`<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><line x1="6" x2="6" y1="9" y2="21"/>`),
  mermaid: svg14(svg`<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="15" width="6" height="6" rx="1"/><rect x="15" y="3" width="6" height="6" rx="1"/><path d="M9 6h6"/><path d="M6 9v6a3 3 0 0 0 3 3h6"/>`),
  html: svg14(svg`<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>`),
  media: svg14(svg`<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>`),
  markdown: svg14(svg`<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="16" x2="8" y1="13" y2="13"/><line x1="16" x2="8" y1="17" y2="17"/>`),
  link: svg14(svg`<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>`),
};

export const externalLinkIcon = svg14(svg`<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>`);
export const fileOpenIcon = svg14(svg`<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>`);
export const layersSmallIcon = svg14(svg`<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>`);

export type ArtifactBodyOptions = {
  refreshEpoch?: number;
  onOpenFile?: (path: string) => void;
  /** Inline chat previews show their own artifact link caption below the media, so omit the redundant filename bar. */
  compactMedia?: boolean;
};

export function renderArtifactBody(artifact: Artifact, options: ArtifactBodyOptions = {}): TemplateResult {
  const epoch = options.refreshEpoch ?? 0;

  if (artifact.kind === "pr" || artifact.kind === "link") {
    const url = artifact.url ?? "";
    if (isGitHubArtifactUrl(url)) {
      return html`<div class="artifacts-card__embed">${keyed(`${artifact.version}:${epoch}`, html`<hui-github-embeds .text=${url}></hui-github-embeds>`)}</div>`;
    }
    return html`<a class="artifacts-link-card" href=${url} target="_blank" rel="noopener noreferrer">
      <span class="artifacts-link-card__host">${artifactLinkHost(url)}</span>
      <span class="artifacts-link-card__url">${url}</span>
      <span class="artifacts-link-card__open">${externalLinkIcon}</span>
    </a>`;
  }

  if (artifact.kind === "mermaid") {
    const source = `\`\`\`mermaid\n${artifact.content ?? ""}\n\`\`\``;
    return html`<div class="artifacts-card__mermaid chat-text">${keyed(artifact.version, renderMarkdown(source))}</div>`;
  }

  if (artifact.kind === "html") {
    return html`<div class="artifacts-card__widget">
      <hui-widget-card .widgetTitle=${artifact.title} .code=${artifact.content ?? ""}></hui-widget-card>
    </div>`;
  }

  if (artifact.kind === "markdown") {
    return html`<div class="artifacts-card__markdown chat-text">${keyed(artifact.version, renderAgentMarkdown(artifact.content ?? ""))}</div>`;
  }

  const media = artifact.media;
  if (!media) {
    return html`<p class="artifacts-card__empty-media">Media file is unavailable.</p>`;
  }
  const caption = options.compactMedia ? nothing : html`<div class="artifacts-media__meta">
    <span class="artifacts-media__name">${media.name}</span>
    <span class="artifacts-media__size">${formatArtifactBytes(media.size)}</span>
    ${media.path && options.onOpenFile ? html`<button type="button" class="btn btn--ghost btn--sm artifacts-media__files" @click=${() => options.onOpenFile!(media.path!)}>${fileOpenIcon} Open in Files</button>` : nothing}
  </div>`;

  if (media.kind === "image") {
    return html`<div class="artifacts-media">
      <button type="button" class="artifacts-media__image-btn" data-hui-tooltip="Open image viewer"
        @click=${(event: MouseEvent) => {
          const trigger = event.currentTarget as HTMLElement;
          void import("./media-viewer.ts").then(({ openMediaViewer }) => openMediaViewer({ kind: "image", src: media.url, name: media.name }, trigger));
        }}>
        <img class="artifacts-media__image" src=${media.url} alt=${artifact.title} loading="lazy" />
      </button>
      ${caption}
    </div>`;
  }

  if (media.kind === "video") {
    return html`<div class="artifacts-media">
      ${keyed(media.url, html`<video class="artifacts-media__video" controls playsinline preload="metadata" src=${media.url}></video>`)}
      ${caption}
    </div>`;
  }

  if (media.kind === "audio") {
    return html`<div class="artifacts-media">
      ${keyed(media.url, html`<audio class="artifacts-media__audio" controls preload="metadata" src=${media.url}></audio>`)}
      ${caption}
    </div>`;
  }

  return html`<div class="artifacts-media">
    <a class="artifacts-file-card" href=${media.url} download=${media.name}>
      <span class="artifacts-file-card__icon">${fileOpenIcon}</span>
      <span class="artifacts-file-card__info">
        <span class="artifacts-file-card__name">${media.name}</span>
        <span class="artifacts-file-card__meta">${media.mimeType} · ${formatArtifactBytes(media.size)}</span>
      </span>
    </a>
    ${media.path && options.onOpenFile ? html`<div class="artifacts-media__meta"><button type="button" class="btn btn--ghost btn--sm artifacts-media__files" @click=${() => options.onOpenFile!(media.path!)}>${fileOpenIcon} Open in Files</button></div>` : nothing}
  </div>`;
}
