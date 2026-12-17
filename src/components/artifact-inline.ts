/**
 * `<hui-artifact-inline>`: live inline artifact preview rendered inside a chat turn when an agent calls `artifact`
 * with `action: "show"` or `upsert` + `inline: true`. Always stays synchronized to the latest version of that artifact
 * via `lib/artifacts-store.ts`, and shows a footer link below the preview to open it in the Artifacts side panel.
 *
 * No decorators: `views/home.ts` imports this module and loads in Node tests.
 */
import { html, nothing, svg, type PropertyValues } from "lit";
import { HuiElement } from "../lit/hui-element.ts";
import type { Artifact, ArtifactKind } from "../api/artifacts.ts";
import { artifactKindLabel, formatRelativeArtifactTime } from "../lib/artifacts.ts";
import {
  cachedSessionArtifact,
  loadSessionArtifacts,
  onSessionArtifacts,
  OPEN_ARTIFACT_EVENT,
  type OpenArtifactDetail,
} from "../lib/artifacts-store.ts";
import { OPEN_FILE_EVENT, type OpenFileDetail } from "../lib/files/file-link-store.ts";
import { loadViewAssets } from "../lib/view-assets.ts";
import { artifactKindIcons, externalLinkIcon, layersSmallIcon, renderArtifactBody } from "./artifact-content.ts";

loadViewAssets(() => import("../styles/artifacts-view.css"));

const arrowRightIcon = html`<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svg`<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>`}</svg>`;

export class ArtifactInlineCard extends HuiElement {
  static override properties = {
    sessionId: { type: String },
    artifactId: { type: String },
    fallbackTitle: { type: String },
    fallbackKind: { type: String },
    pending: { type: Boolean },
    artifact: { state: true },
    loading: { state: true },
    error: { state: true },
  };

  declare sessionId: string;
  declare artifactId: string;
  declare fallbackTitle: string;
  declare fallbackKind: ArtifactKind | "";
  declare pending: boolean;
  declare artifact: Artifact | undefined;
  declare loading: boolean;
  declare error: string;

  #stopStore: (() => void) | undefined;
  #loadToken = 0;

  constructor() {
    super();
    this.sessionId = "";
    this.artifactId = "";
    this.fallbackTitle = "";
    this.fallbackKind = "";
    this.pending = false;
    this.artifact = undefined;
    this.loading = false;
    this.error = "";
  }

  override connectedCallback() {
    super.connectedCallback();
    this.#stopStore = onSessionArtifacts((id) => {
      if (id !== this.sessionId) return;
      void this.#sync(false);
    });
    void this.#sync(true);
  }

  override disconnectedCallback() {
    this.#stopStore?.();
    this.#stopStore = undefined;
    this.#loadToken += 1;
    super.disconnectedCallback();
  }

  protected override updated(changed: PropertyValues) {
    if (changed.has("sessionId") || changed.has("artifactId") || (changed.has("pending") && !this.pending)) {
      void this.#sync(true);
    }
  }

  async #sync(showLoading: boolean) {
    if (!this.sessionId || !this.artifactId || this.pending) return;
    const cached = cachedSessionArtifact(this.sessionId, this.artifactId);
    if (cached) this.artifact = cached;
    const token = ++this.#loadToken;
    if (showLoading && !this.artifact) this.loading = true;
    this.error = "";
    try {
      const items = await loadSessionArtifacts(this.sessionId);
      if (token !== this.#loadToken) return;
      this.artifact = items.find((item) => item.id === this.artifactId);
    } catch (error) {
      if (token !== this.#loadToken) return;
      this.error = error instanceof Error && error.message ? error.message : "Could not load artifact.";
    } finally {
      if (token === this.#loadToken) this.loading = false;
    }
  }

  #openSidePanel() {
    if (!this.sessionId) return;
    const detail: OpenArtifactDetail = {
      sessionId: this.sessionId,
      ...(this.artifact ? { artifactId: this.artifact.id } : {}),
    };
    this.dispatchEvent(new CustomEvent<OpenArtifactDetail>(OPEN_ARTIFACT_EVENT, { detail, bubbles: true, composed: true }));
  }

  #openFile = (path: string) => {
    const detail: OpenFileDetail = { sessionId: this.sessionId, path, kind: "file" };
    this.dispatchEvent(new CustomEvent<OpenFileDetail>(OPEN_FILE_EVENT, { detail, bubbles: true, composed: true }));
  };

  override render() {
    if (this.pending) {
      return html`<section class="artifact-inline" data-testid="artifact-inline" data-artifact-id=${this.artifactId}>
        <div class="artifact-inline__status" role="status">
          <span class="session-run-spinner" aria-hidden="true"></span>
          <span>Updating artifact${this.fallbackTitle ? ` “${this.fallbackTitle}”` : ""}…</span>
        </div>
      </section>`;
    }

    const artifact = this.artifact;
    if (this.loading && !artifact) {
      return html`<section class="artifact-inline" data-testid="artifact-inline" data-artifact-id=${this.artifactId}>
        <div class="artifact-inline__status" role="status">
          <span class="session-run-spinner" aria-hidden="true"></span>
          <span>Loading artifact…</span>
        </div>
      </section>`;
    }

    if (this.error && !artifact) {
      return html`<section class="artifact-inline" data-testid="artifact-inline" data-artifact-id=${this.artifactId}>
        <div class="artifact-inline__status artifact-inline__status--error" role="alert">
          <span>${this.error}</span>
          <button type="button" class="btn btn--sm" @click=${() => void this.#sync(true)}>Retry</button>
        </div>
      </section>`;
    }

    if (!artifact) {
      return html`<section class="artifact-inline artifact-inline--missing" data-testid="artifact-inline" data-artifact-id=${this.artifactId}>
        <div class="artifact-inline__status">
          <span>Artifact “${this.fallbackTitle || this.artifactId}” is no longer in this conversation.</span>
        </div>
        <footer class="artifact-inline__footer">
          <button type="button" class="artifact-inline__open" @click=${() => this.#openSidePanel()}>
            ${layersSmallIcon}<span>Open Artifacts side panel</span>${arrowRightIcon}
          </button>
        </footer>
      </section>`;
    }

    const kindText = artifactKindLabel(artifact.kind, artifact.media?.kind);
    const relative = formatRelativeArtifactTime(artifact.updatedAt);

    return html`<section class="artifact-inline" data-testid="artifact-inline" data-artifact-id=${artifact.id} data-artifact-kind=${artifact.kind}>
      <header class="artifacts-card__header">
        <div class="artifacts-card__heading">
          <span class="artifacts-card__kind" data-kind=${artifact.kind}>${artifactKindIcons[artifact.kind]}<span>${kindText}</span></span>
          <h3 class="artifacts-card__title">${artifact.title}</h3>
          ${artifact.version > 1 ? html`<span class="artifacts-card__version" data-hui-tooltip=${`Updated ${artifact.version} times`}>v${artifact.version}</span>` : nothing}
          <span class="artifact-inline__live-pill" data-hui-tooltip="Automatically updates as the agent edits this artifact">Live</span>
        </div>
        <div class="artifacts-card__actions">
          ${relative ? html`<span class="artifacts-card__time" data-hui-tooltip=${`Updated ${artifact.updatedAt}`}>${relative}</span>` : nothing}
          ${artifact.url ? html`<a class="btn btn--ghost btn--icon artifacts-card__action" href=${artifact.url} target="_blank" rel="noopener noreferrer"
            aria-label=${`Open ${artifact.title}`} data-hui-tooltip="Open in new tab">${externalLinkIcon}</a>` : nothing}
        </div>
      </header>
      ${artifact.summary ? html`<p class="artifacts-card__summary">${artifact.summary}</p>` : nothing}
      <div class="artifacts-card__body">${renderArtifactBody(artifact, { onOpenFile: this.#openFile })}</div>
      <footer class="artifact-inline__footer">
        <button type="button" class="artifact-inline__open" @click=${() => this.#openSidePanel()}>
          ${layersSmallIcon}<span>Open in Artifacts</span>${arrowRightIcon}
        </button>
      </footer>
    </section>`;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-artifact-inline")) {
  customElements.define("hui-artifact-inline", ArtifactInlineCard);
}

declare global {
  interface HTMLElementTagNameMap { "hui-artifact-inline": ArtifactInlineCard }
}
