/**
 * `<hui-artifacts-view>`: the Artifacts Work view, rendering a conversation's live agent-managed artifacts (PRs,
 * Mermaid architecture diagrams, interactive HTML/SVG POCs, screenshots, videos, Markdown notes and links).
 *
 * It shares full artifact caching and reveal requests through `lib/artifacts-store.ts`, so any agent `artifact`
 * upsert/remove updates the dashboard automatically while the agent works, and clicking an `artifact:<id>` chip or an
 * inline preview's "Open in Artifacts" link scrolls directly to and highlights the target card. No decorators: the Work
 * pane registry imports this module lazily and Node tests also load it.
 */
import { html, nothing, svg, type PropertyValues, type SVGTemplateResult } from "lit";
import { HuiElement } from "../lit/hui-element.ts";
import { loadViewAssets } from "../lib/view-assets.ts";
import { writeClipboardText } from "../lib/clipboard.ts";
import { OPEN_FILE_EVENT, type OpenFileDetail } from "../lib/files/file-link-store.ts";
import { deleteArtifact, fetchArtifacts, type Artifact } from "../api/artifacts.ts";
import { artifactKindLabel, formatRelativeArtifactTime } from "../lib/artifacts.ts";
import {
  consumeArtifactReveal,
  loadSessionArtifacts,
  onArtifactReveal,
  onSessionArtifacts,
  sessionArtifactSignature,
  setCachedSessionArtifacts,
} from "../lib/artifacts-store.ts";
import { artifactKindIcons, externalLinkIcon, renderArtifactBody } from "./artifact-content.ts";

loadViewAssets(() => import("../styles/artifacts-view.css"));

const svg16 = (body: SVGTemplateResult) => html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const svg14 = (body: SVGTemplateResult) => html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const refreshIcon = svg16(svg`<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>`);
const copyIcon = svg14(svg`<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>`);
const checkIcon = svg14(svg`<polyline points="20 6 9 17 4 12"/>`);
const trashIcon = svg14(svg`<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>`);
const layersEmptyIcon = html`<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/></svg>`;

const FRESH_HIGHLIGHT_MS = 4_000;
const CLOCK_TICK_MS = 30_000;

export type ArtifactsViewDeps = {
  fetchArtifacts: typeof fetchArtifacts;
  deleteArtifact: typeof deleteArtifact;
};

const defaultDeps: ArtifactsViewDeps = {
  fetchArtifacts,
  deleteArtifact,
};

export class ArtifactsView extends HuiElement {
  static override properties = {
    sessionId: { type: String },
    visible: { type: Boolean },
    narrow: { type: Boolean },
    deps: { attribute: false },
    artifacts: { state: true },
    loading: { state: true },
    error: { state: true },
    selectedId: { state: true },
    copiedId: { state: true },
    removingId: { state: true },
    freshIds: { state: true },
    nowMs: { state: true },
    refreshEpoch: { state: true },
  };

  declare sessionId: string;
  declare visible: boolean;
  declare narrow: boolean;
  declare deps: ArtifactsViewDeps;
  declare artifacts: readonly Artifact[];
  declare loading: boolean;
  declare error: string;
  declare selectedId: string;
  declare copiedId: string;
  declare removingId: string;
  declare freshIds: ReadonlySet<string>;
  declare nowMs: number;
  declare refreshEpoch: number;

  #stopStore: (() => void) | undefined;
  #stopReveal: (() => void) | undefined;
  #loadToken = 0;
  #loadedFor = "";
  #loadedSignature = "";
  #seenVersions = new Map<string, number>();
  #freshTimers = new Map<string, number>();
  #copyTimer: number | undefined;
  #clockTimer: number | undefined;

  constructor() {
    super();
    this.sessionId = "";
    this.visible = false;
    this.narrow = false;
    this.deps = defaultDeps;
    this.artifacts = [];
    this.loading = false;
    this.error = "";
    this.selectedId = "";
    this.copiedId = "";
    this.removingId = "";
    this.freshIds = new Set();
    this.nowMs = Date.now();
    this.refreshEpoch = 0;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.#stopStore = onSessionArtifacts((id) => {
      if (id !== this.sessionId) return;
      if (this.visible) void this.load(false);
    });
    this.#stopReveal = onArtifactReveal((id, artifactId) => {
      if (id !== this.sessionId) return;
      this.#reveal(artifactId);
    });
    if (this.sessionId && this.visible) void this.load(true);
    this.#syncClock();
  }

  override disconnectedCallback() {
    this.#stopStore?.();
    this.#stopStore = undefined;
    this.#stopReveal?.();
    this.#stopReveal = undefined;
    this.#loadToken += 1;
    for (const timer of this.#freshTimers.values()) window.clearTimeout(timer);
    this.#freshTimers.clear();
    if (this.#copyTimer !== undefined) window.clearTimeout(this.#copyTimer);
    this.#copyTimer = undefined;
    this.#stopClock();
    super.disconnectedCallback();
  }

  protected override updated(changed: PropertyValues) {
    if (changed.has("sessionId")) {
      this.selectedId = "";
      this.error = "";
      this.#seenVersions.clear();
      this.freshIds = new Set();
      this.#loadedFor = "";
      this.#loadedSignature = "";
      if (this.sessionId && this.visible) void this.load(true);
    } else if (changed.has("visible") && this.visible && this.sessionId) {
      const pending = consumeArtifactReveal(this.sessionId);
      const currentSig = sessionArtifactSignature(this.sessionId);
      if (this.#loadedFor !== this.sessionId || this.#loadedSignature !== currentSig) {
        void this.load(this.#loadedFor !== this.sessionId).then(() => {
          if (pending) this.#reveal(pending);
        });
      } else if (pending) {
        this.#reveal(pending);
      }
    }
    this.#syncClock();
  }

  #syncClock() {
    if (typeof window === "undefined") return;
    if (this.visible && this.artifacts.length > 0) {
      if (this.#clockTimer === undefined) {
        this.#clockTimer = window.setInterval(() => {
          this.nowMs = Date.now();
        }, CLOCK_TICK_MS);
      }
    } else {
      this.#stopClock();
    }
  }

  #stopClock() {
    if (this.#clockTimer !== undefined) {
      window.clearInterval(this.#clockTimer);
      this.#clockTimer = undefined;
    }
  }

  #highlight(id: string) {
    const next = new Set(this.freshIds);
    next.add(id);
    this.freshIds = next;
    const existingTimer = this.#freshTimers.get(id);
    if (existingTimer !== undefined) window.clearTimeout(existingTimer);
    if (typeof window !== "undefined") {
      this.#freshTimers.set(id, window.setTimeout(() => {
        this.#freshTimers.delete(id);
        const updated = new Set(this.freshIds);
        updated.delete(id);
        this.freshIds = updated;
      }, FRESH_HIGHLIGHT_MS));
    }
  }

  #reveal(artifactId: string) {
    if (!artifactId) return;
    if (this.selectedId && this.selectedId !== artifactId) this.selectedId = "";
    this.#highlight(artifactId);
    void this.updateComplete.then(() => {
      const card = this.querySelector<HTMLElement>(`.artifacts-card[data-artifact-id="${CSS.escape(artifactId)}"]`);
      card?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }

  async load(showSpinner: boolean, bumpEpoch = false): Promise<void> {
    const sessionId = this.sessionId;
    if (!sessionId) return;
    const token = ++this.#loadToken;
    if (showSpinner) this.loading = true;
    this.error = "";
    try {
      const items = await loadSessionArtifacts(sessionId, {
        force: bumpEpoch,
        fetcher: this.deps.fetchArtifacts,
      });
      if (token !== this.#loadToken || sessionId !== this.sessionId) return;
      const hadPriorLoad = this.#loadedFor === sessionId;
      this.#loadedFor = sessionId;
      this.#loadedSignature = sessionArtifactSignature(sessionId);
      this.#markFresh(items, hadPriorLoad);
      this.artifacts = items;
      this.nowMs = Date.now();
      if (bumpEpoch) this.refreshEpoch += 1;
      if (this.selectedId && !items.some((item) => item.id === this.selectedId)) this.selectedId = "";
      const pending = consumeArtifactReveal(sessionId);
      if (pending) this.#reveal(pending);
    } catch (error) {
      if (token !== this.#loadToken || sessionId !== this.sessionId) return;
      this.error = error instanceof Error && error.message ? error.message : "Could not load artifacts.";
    } finally {
      if (token === this.#loadToken && sessionId === this.sessionId) this.loading = false;
    }
  }

  #markFresh(items: readonly Artifact[], highlightUpdates: boolean) {
    const activeIds = new Set(items.map((item) => item.id));
    const pruned = new Set([...this.freshIds].filter((id) => activeIds.has(id)));
    this.freshIds = pruned;

    for (const item of items) {
      const previous = this.#seenVersions.get(item.id);
      this.#seenVersions.set(item.id, item.version);
      if (highlightUpdates && (previous === undefined || previous !== item.version)) {
        this.#highlight(item.id);
      }
    }
    for (const id of [...this.#seenVersions.keys()]) {
      if (!activeIds.has(id)) this.#seenVersions.delete(id);
    }
  }

  async #remove(artifact: Artifact) {
    if (!this.sessionId || this.removingId) return;
    this.removingId = artifact.id;
    this.error = "";
    try {
      const next = await this.deps.deleteArtifact(this.sessionId, artifact.id);
      this.artifacts = next;
      if (this.selectedId === artifact.id) this.selectedId = "";
      setCachedSessionArtifacts(this.sessionId, next);
    } catch (error) {
      this.error = error instanceof Error && error.message ? error.message : "Could not remove artifact.";
    } finally {
      this.removingId = "";
    }
  }

  async #copySource(artifact: Artifact) {
    const text = artifact.content ?? artifact.url ?? "";
    if (!text) return;
    try {
      await writeClipboardText(text);
      this.copiedId = artifact.id;
      if (this.#copyTimer !== undefined) window.clearTimeout(this.#copyTimer);
      if (typeof window !== "undefined") {
        this.#copyTimer = window.setTimeout(() => {
          this.#copyTimer = undefined;
          this.copiedId = "";
        }, 1_800);
      }
    } catch {
      this.error = "Could not copy to the clipboard.";
    }
  }

  #openFile = (path: string) => {
    const detail: OpenFileDetail = { sessionId: this.sessionId, path, kind: "file" };
    this.dispatchEvent(new CustomEvent<OpenFileDetail>(OPEN_FILE_EVENT, { detail, bubbles: true, composed: true }));
  };

  #renderCard(artifact: Artifact) {
    const fresh = this.freshIds.has(artifact.id);
    const relative = formatRelativeArtifactTime(artifact.updatedAt, this.nowMs);
    const kindText = artifactKindLabel(artifact.kind, artifact.media?.kind);
    const hasCopyableSource = artifact.kind === "mermaid" || artifact.kind === "html" || artifact.kind === "markdown";
    const isCopied = this.copiedId === artifact.id;
    const isRemoving = this.removingId === artifact.id;

    return html`<article class="artifacts-card ${fresh ? "artifacts-card--fresh" : ""}" data-testid="artifact-card" data-artifact-id=${artifact.id} data-artifact-kind=${artifact.kind}>
      <header class="artifacts-card__header">
        <div class="artifacts-card__heading">
          <span class="artifacts-card__kind" data-kind=${artifact.kind}>${artifactKindIcons[artifact.kind]}<span>${kindText}</span></span>
          <h3 class="artifacts-card__title">${artifact.title}</h3>
          ${artifact.version > 1 ? html`<span class="artifacts-card__version" data-hui-tooltip=${`Updated ${artifact.version} times`}>v${artifact.version}</span>` : nothing}
          ${fresh ? html`<span class="artifacts-card__fresh-pill">Updated</span>` : nothing}
        </div>
        <div class="artifacts-card__actions">
          ${relative ? html`<span class="artifacts-card__time" data-hui-tooltip=${`Updated ${artifact.updatedAt}`}>${relative}</span>` : nothing}
          ${hasCopyableSource ? html`<button type="button" class="btn btn--ghost btn--icon artifacts-card__action"
            aria-label=${isCopied ? `Copied ${artifact.title}` : `Copy ${artifact.title}`}
            data-hui-tooltip=${isCopied ? "Copied" : "Copy source"}
            @click=${() => void this.#copySource(artifact)}>${isCopied ? checkIcon : copyIcon}</button>` : nothing}
          ${artifact.url ? html`<a class="btn btn--ghost btn--icon artifacts-card__action" href=${artifact.url} target="_blank" rel="noopener noreferrer"
            aria-label=${`Open ${artifact.title}`} data-hui-tooltip="Open in new tab">${externalLinkIcon}</a>` : nothing}
          <button type="button" class="btn btn--ghost btn--icon artifacts-card__action artifacts-card__remove"
            aria-label=${`Remove ${artifact.title}`} data-hui-tooltip="Remove artifact"
            ?disabled=${Boolean(this.removingId)}
            @click=${() => void this.#remove(artifact)}>${isRemoving ? "…" : trashIcon}</button>
        </div>
      </header>
      ${artifact.summary ? html`<p class="artifacts-card__summary">${artifact.summary}</p>` : nothing}
      <div class="artifacts-card__body">${renderArtifactBody(artifact, { refreshEpoch: this.refreshEpoch, onOpenFile: this.#openFile })}</div>
    </article>`;
  }

  override render() {
    const shown = this.selectedId ? this.artifacts.filter((item) => item.id === this.selectedId) : this.artifacts;
    return html`<div class="artifacts-view ${this.narrow ? "artifacts-view--narrow" : ""}" data-testid="artifacts-view">
      <div class="artifacts-view__bar">
        <div class="artifacts-view__bar-left">
          <h2 class="artifacts-view__title">Artifacts</h2>
          ${this.artifacts.length ? html`<span class="artifacts-view__count" data-testid="artifacts-count">${this.artifacts.length}</span>` : nothing}
        </div>
        <button type="button" class="btn btn--ghost btn--icon artifacts-view__refresh" aria-label="Refresh artifacts" data-hui-tooltip="Refresh artifacts"
          ?disabled=${this.loading}
          @click=${() => void this.load(false, true)}>${refreshIcon}</button>
      </div>
      ${this.artifacts.length > 1 ? html`<div class="artifacts-view__filters" role="group" aria-label="Filter artifacts">
        <button type="button" class="artifacts-filter ${this.selectedId === "" ? "artifacts-filter--active" : ""}" aria-pressed=${String(this.selectedId === "")}
          @click=${() => { this.selectedId = ""; }}>All (${this.artifacts.length})</button>
        ${this.artifacts.map((artifact) => html`<button type="button" class="artifacts-filter ${this.selectedId === artifact.id ? "artifacts-filter--active" : ""}"
          aria-pressed=${String(this.selectedId === artifact.id)}
          @click=${() => { this.selectedId = this.selectedId === artifact.id ? "" : artifact.id; }}>
          ${artifactKindIcons[artifact.kind]}<span class="artifacts-filter__label">${artifact.title}</span>
        </button>`)}
      </div>` : nothing}
      ${this.error ? html`<div class="artifacts-view__error" role="alert">
        <span>${this.error}</span>
        <button type="button" class="btn btn--sm" @click=${() => void this.load(true)}>Retry</button>
      </div>` : nothing}
      <div class="artifacts-view__body">
        ${this.loading && !this.artifacts.length ? html`<div class="artifacts-view__status" role="status">
          <span class="session-run-spinner" aria-hidden="true"></span>Loading artifacts…
        </div>` : !this.artifacts.length ? html`<div class="artifacts-view__empty">
          <span class="artifacts-view__empty-icon">${layersEmptyIcon}</span>
          <p class="artifacts-view__empty-title">No artifacts yet</p>
          <p class="artifacts-view__empty-text">Agents can publish and keep pull requests, Mermaid diagrams, HTML proofs of concept, screenshots, videos and Markdown notes updated here while they work.</p>
        </div>` : html`<div class="artifacts-view__list" role="list" aria-label="Conversation artifacts">
          ${shown.map((artifact) => html`<div role="listitem">${this.#renderCard(artifact)}</div>`)}
        </div>`}
      </div>
    </div>`;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-artifacts-view")) {
  customElements.define("hui-artifacts-view", ArtifactsView);
}

declare global {
  interface HTMLElementTagNameMap { "hui-artifacts-view": ArtifactsView }
}
