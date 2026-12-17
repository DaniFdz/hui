/**
 * `<hui-artifact-inline>`: live inline artifact preview rendered inside a chat turn when an agent calls `artifact`
 * with `action: "show"` or `upsert` + `inline: true`. Renders the artifact content directly (matching HUI's native
 * presented media, widget and GitHub embed anatomy without an extra card wrapper), stays synchronized to the latest
 * version via `lib/artifacts-store.ts`, and shows a quiet caption link directly below it to open the artifact in the
 * Artifacts side panel.
 *
 * No decorators: `views/home.ts` imports this module and loads in Node tests.
 */
import { html, type PropertyValues } from "lit";
import { HuiElement } from "../lit/hui-element.ts";
import type { Artifact, ArtifactKind } from "../api/artifacts.ts";
import { artifactKindLabel } from "../lib/artifacts.ts";
import {
  cachedSessionArtifact,
  loadSessionArtifacts,
  onSessionArtifacts,
  OPEN_ARTIFACT_EVENT,
  type OpenArtifactDetail,
} from "../lib/artifacts-store.ts";
import { OPEN_FILE_EVENT, type OpenFileDetail } from "../lib/files/file-link-store.ts";
import { loadViewAssets } from "../lib/view-assets.ts";
import { layersSmallIcon, renderArtifactBody } from "./artifact-content.ts";

loadViewAssets(() => import("../styles/artifacts-view.css"));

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
      return html`<figure class="artifact-inline" data-testid="artifact-inline" data-artifact-id=${this.artifactId}>
        <div class="artifact-inline__status" role="status">
          <span class="session-run-spinner" aria-hidden="true"></span>
          <span>Updating artifact${this.fallbackTitle ? ` “${this.fallbackTitle}”` : ""}…</span>
        </div>
      </figure>`;
    }

    const artifact = this.artifact;
    if (this.loading && !artifact) {
      return html`<figure class="artifact-inline" data-testid="artifact-inline" data-artifact-id=${this.artifactId}>
        <div class="artifact-inline__status" role="status">
          <span class="session-run-spinner" aria-hidden="true"></span>
          <span>Loading artifact…</span>
        </div>
      </figure>`;
    }

    if (this.error && !artifact) {
      return html`<figure class="artifact-inline" data-testid="artifact-inline" data-artifact-id=${this.artifactId}>
        <div class="artifact-inline__status artifact-inline__status--error" role="alert">
          <span>${this.error}</span>
          <button type="button" class="btn btn--sm" @click=${() => void this.#sync(true)}>Retry</button>
        </div>
      </figure>`;
    }

    if (!artifact) {
      return html`<figure class="artifact-inline artifact-inline--missing" data-testid="artifact-inline" data-artifact-id=${this.artifactId}>
        <figcaption class="artifact-inline__caption">
          <button type="button" class="artifact-inline__link" @click=${() => this.#openSidePanel()}>
            ${layersSmallIcon}<span>Artifacts</span>
          </button>
          <span class="artifact-inline__meta">“${this.fallbackTitle || this.artifactId}” was removed</span>
        </figcaption>
      </figure>`;
    }

    const kindText = artifactKindLabel(artifact.kind, artifact.media?.kind);
    const metaParts = [
      kindText,
      ...(artifact.version > 1 ? [`v${artifact.version}`] : []),
      ...(artifact.summary ? [artifact.summary] : []),
    ];

    return html`<figure class="artifact-inline" data-testid="artifact-inline" data-artifact-id=${artifact.id} data-artifact-kind=${artifact.kind}>
      <div class="artifact-inline__content">${renderArtifactBody(artifact, { onOpenFile: this.#openFile, compactMedia: true })}</div>
      <figcaption class="artifact-inline__caption">
        <button type="button" class="artifact-inline__link"
          aria-label=${`Open ${artifact.title} in Artifacts`}
          data-hui-tooltip="Open in Artifacts"
          @click=${() => this.#openSidePanel()}>
          ${layersSmallIcon}<span>${artifact.title}</span>
        </button>
        <span class="artifact-inline__meta">${metaParts.join(" · ")}</span>
      </figcaption>
    </figure>`;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-artifact-inline")) {
  customElements.define("hui-artifact-inline", ArtifactInlineCard);
}

declare global {
  interface HTMLElementTagNameMap { "hui-artifact-inline": ArtifactInlineCard }
}
