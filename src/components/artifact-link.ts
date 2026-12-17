/**
 * `<hui-artifact-ref>`: an `artifact:<id>` reference the agent wrote in a chat reply (emitted by the agent Markdown
 * renderer). While that artifact exists in the conversation (`lib/artifacts-store.ts`), it upgrades in place into a
 * live clickable chip showing the artifact's current title and version; clicking or pressing Enter/Space dispatches
 * `OPEN_ARTIFACT_EVENT` to open the Artifacts side panel focused on that artifact. Unknown or removed references stay
 * plain text.
 *
 * A plain custom element, not Lit: it lives inside rendered Markdown HTML and holds no shadow DOM.
 */
import type { ArtifactSummary } from "../api/schema/artifacts.ts";
import { artifactKindLabel } from "../lib/artifacts.ts";
import {
  onSessionArtifacts,
  OPEN_ARTIFACT_EVENT,
  sessionArtifactSummary,
  type OpenArtifactDetail,
} from "../lib/artifacts-store.ts";

const Base = (typeof HTMLElement === "undefined" ? class {} : HTMLElement) as typeof HTMLElement;

export class HuiArtifactRef extends Base {
  #sessionId = "";
  #artifactId = "";
  #summary: ArtifactSummary | undefined;
  #originalText = "";
  #stopStore: (() => void) | undefined;

  connectedCallback() {
    this.#originalText ||= this.textContent ?? "";
    this.#artifactId = this.dataset["artifactId"] ?? "";
    this.#sessionId = this.closest<HTMLElement>("[data-hui-session]")?.dataset["huiSession"]
      ?? this.closest<HTMLElement>("[data-hui-files-session]")?.dataset["huiFilesSession"]
      ?? "";
    this.addEventListener("click", this.#onClick);
    this.addEventListener("keydown", this.#onKeydown);
    this.#stopStore = onSessionArtifacts((id) => {
      if (id === this.#sessionId) this.#refresh();
    });
    this.#refresh();
  }

  disconnectedCallback() {
    this.#stopStore?.();
    this.#stopStore = undefined;
    this.removeEventListener("click", this.#onClick);
    this.removeEventListener("keydown", this.#onKeydown);
  }

  #refresh() {
    const summary = this.#sessionId && this.#artifactId
      ? sessionArtifactSummary(this.#sessionId, this.#artifactId)
      : undefined;
    this.#summary = summary;

    if (!summary) {
      this.classList.remove("is-linked");
      for (const attr of ["role", "tabindex", "aria-label", "data-hui-tooltip", "data-kind"]) this.removeAttribute(attr);
      if (this.dataset["renderedChip"] === "1") {
        delete this.dataset["renderedChip"];
        this.textContent = this.#originalText || `artifact:${this.#artifactId}`;
      }
      return;
    }

    const kind = artifactKindLabel(summary.kind, summary.media?.kind);
    const label = `Open ${summary.title} in Artifacts`;
    const tooltip = `${kind} · ${summary.title}${summary.version > 1 ? ` (v${summary.version})` : ""} — Open in Artifacts`;
    this.classList.add("is-linked");
    this.setAttribute("role", "button");
    this.setAttribute("tabindex", "0");
    this.setAttribute("aria-label", label);
    this.setAttribute("data-hui-tooltip", tooltip);
    this.setAttribute("data-kind", summary.kind);
    this.dataset["renderedChip"] = "1";

    const titleSpan = document.createElement("span");
    titleSpan.className = "hui-artifact-ref__title";
    titleSpan.textContent = summary.title;

    const kindSpan = document.createElement("span");
    kindSpan.className = "hui-artifact-ref__kind";
    kindSpan.textContent = kind;

    const parts: Node[] = [kindSpan, titleSpan];
    if (summary.version > 1) {
      const versionSpan = document.createElement("span");
      versionSpan.className = "hui-artifact-ref__version";
      versionSpan.textContent = `v${summary.version}`;
      parts.push(versionSpan);
    }
    this.replaceChildren(...parts);
  }

  #activate() {
    if (!this.#summary || !this.#sessionId) return;
    const detail: OpenArtifactDetail = { sessionId: this.#sessionId, artifactId: this.#summary.id };
    this.dispatchEvent(new CustomEvent<OpenArtifactDetail>(OPEN_ARTIFACT_EVENT, { bubbles: true, composed: true, detail }));
  }

  readonly #onClick = (event: MouseEvent) => {
    if (!this.#summary || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    this.#activate();
  };

  readonly #onKeydown = (event: KeyboardEvent) => {
    if (!this.#summary || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    this.#activate();
  };
}

if (typeof customElements !== "undefined" && !customElements.get("hui-artifact-ref")) {
  customElements.define("hui-artifact-ref", HuiArtifactRef);
}

declare global {
  interface HTMLElementTagNameMap { "hui-artifact-ref": HuiArtifactRef }
}
