/**
 * `<hui-tool-code>`: one tool argument or output block, with JSON coloured by `lib/json-display` and the capped code
 * block adapted from affectUI's Tool Call Card. A block taller than 220px shows a fade and a Show all button; opening
 * releases its cap so the card's well scrolls the whole body. It measures itself with a ResizeObserver and toggles
 * locally, so opening a long block never redraws the conversation.
 */
import { LitElement, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { jsonTokens } from "../lib/json-display.ts";

/** The height at which a block is capped until the reader opens it. */
export const TOOL_CODE_CAP_HEIGHT = 220;

/** Above this many characters a block prints as plain text: one span per JSON token would bloat the DOM on phones. */
export const MAX_JSON_HIGHLIGHT_CHARS = 20_000;

/** The heading of the next element instance, so each block's content id and aria-controls answer one block. */
let toolCodeCount = 0;

/** Coloured JSON spans, shared by the code block and the read card's own Tool input block. */
export function renderJsonTokens(text: string): TemplateResult | string {
  if (text.length > MAX_JSON_HIGHLIGHT_CHARS) return text;
  return html`${jsonTokens(text).map((token) => token.kind
    ? html`<span class=${`tool-json__${token.kind}`}>${token.text}</span>`
    : token.text)}`;
}

export type ToolCodeTemplateOptions = {
  text: string;
  json: boolean;
  overflows: boolean;
  expanded: boolean;
  /** The content block's id, which the Show all/Show less button names in `aria-controls`. */
  id: string;
  onToggle?: () => void;
};

/** The block's whole markup as a pure function of its state, so the element and its test draw the same thing. */
export function renderToolCodeTemplate(options: ToolCodeTemplateOptions): TemplateResult {
  const { text, json, overflows, expanded, id, onToggle } = options;
  const body = json ? renderJsonTokens(text) : text;
  const classes = `tool-code${expanded ? " is-open" : ""}${overflows ? "" : " is-short"}`;
  return html`<div class=${classes}>
    <pre class="tool-code__content" id=${id}><code class="tool-code__code">${body}</code></pre>
    ${overflows ? html`<button type="button" class="tool-code__toggle" aria-expanded=${String(expanded)} aria-controls=${id} @click=${() => onToggle?.()}>${expanded ? "Show less" : "Show all"}</button>` : nothing}
  </div>`;
}

export class HuiToolCode extends LitElement {
  static override properties = {
    text: { attribute: false },
    json: { attribute: false },
  };

  declare text: string;
  declare json: boolean;
  #expanded = false;
  #overflows = false;
  #id: string;
  #observer: ResizeObserver | undefined;
  #observed = new Set<Element>();
  #measurePending = false;

  constructor() {
    super();
    this.text = "";
    this.json = false;
    this.#id = `tool-code-${++toolCodeCount}`;
  }

  override createRenderRoot() { return this; }

  override connectedCallback() {
    super.connectedCallback();
    if (typeof ResizeObserver !== "undefined") this.#observer ??= new ResizeObserver(() => this.#scheduleMeasure());
    this.#scheduleMeasure();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.#observer?.disconnect();
    this.#observed.clear();
  }

  override updated(changed: PropertyValues) {
    super.updated(changed);
    this.#observe();
    this.#scheduleMeasure();
  }

  /** Measure after the render commits, never from `updated()` itself, which Lit reports as a change in update. */
  #scheduleMeasure() {
    if (this.#measurePending) return;
    this.#measurePending = true;
    queueMicrotask(() => {
      this.#measurePending = false;
      this.#measure();
    });
  }

  /** Natural height is the content's own height, which max-height never clips, so observing it tracks the content. */
  #observe() {
    const observer = this.#observer;
    if (!observer) return;
    const targets = [this, this.querySelector(".tool-code__content"), this.querySelector(".tool-code__code")]
      .filter((target): target is Element => target !== null);
    if (targets.length === this.#observed.size && targets.every((target) => this.#observed.has(target))) return;
    observer.disconnect();
    this.#observed.clear();
    for (const target of targets) {
      observer.observe(target);
      this.#observed.add(target);
    }
  }

  #measure() {
    if (!this.isConnected) return;
    const content = this.querySelector<HTMLElement>(".tool-code__content");
    if (!content) return;
    const overflows = content.scrollHeight > TOOL_CODE_CAP_HEIGHT;
    if (overflows === this.#overflows) return;
    this.#overflows = overflows;
    this.requestUpdate();
  }

  #toggle() {
    this.#expanded = !this.#expanded;
    // Collapsing returns a block to its top instead of keeping a scroll offset from a previous layout.
    if (!this.#expanded) {
      const content = this.querySelector<HTMLElement>(".tool-code__content");
      if (content) content.scrollTop = 0;
    }
    this.requestUpdate();
  }

  override render() {
    return renderToolCodeTemplate({
      text: this.text,
      json: this.json,
      overflows: this.#overflows,
      expanded: this.#expanded,
      id: this.#id,
      onToggle: () => this.#toggle(),
    });
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-tool-code")) customElements.define("hui-tool-code", HuiToolCode);
