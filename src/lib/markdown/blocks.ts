/** Interactive-code subset of OpenClaw 2026.9.5 markdown-blocks.ts and
 * markdown-code-blocks.ts. Source ec9c1a13; see THIRD_PARTY_NOTICES.md.
 * Static tables are rendered by markdown.ts; rich embeds are isolated custom
 * elements rather than part of this code-block behavior.
 *
 * It owns the controls every renderer draws, copy included, and one delegated
 * listener (`installCodeBlockInteractions`) covers them wherever Markdown is
 * rendered: the transcript, the Files view's Rendered preview, hovercards and
 * cards. Copy reads the line text spans so line numbers never reach the
 * clipboard, and a viewport that scrolls is marked as a labelled focusable
 * region. */
import { nothing } from "lit";
import { AsyncDirective } from "lit/async-directive.js";
import { directive, type ElementPart } from "lit/directive.js";
import { writeClipboardText } from "../clipboard.ts";

/** The accessible name of a scrolling viewport: the block's own label plus "code", or plain "Code" when the label
 * is missing or already reads code. */
function codeBlockRegionLabel(wrapper: HTMLElement): string {
  const lang = wrapper.querySelector<HTMLElement>(".code-block-lang")?.textContent?.trim() ?? "";
  return lang && lang.toLowerCase() !== "code" ? `${lang}, code` : "Code";
}

export function updateCodeBlockWidthOverflow(wrapper: HTMLElement): void {
  const viewport = wrapper.querySelector<HTMLElement>(".code-block-viewport");
  const code = viewport?.querySelector<HTMLElement>("code");
  if (!viewport || !code) return;
  const horizontal = !wrapper.classList.contains("is-wrapped") && code.scrollWidth > viewport.clientWidth + 1;
  wrapper.classList.toggle("has-horizontal-overflow", horizontal);
  const vertical = wrapper.classList.contains("has-max-height") && viewport.scrollHeight > viewport.clientHeight + 1;
  if (horizontal || vertical) {
    viewport.setAttribute("tabindex", "0");
    viewport.setAttribute("role", "region");
    viewport.setAttribute("aria-label", codeBlockRegionLabel(wrapper));
  } else {
    viewport.removeAttribute("tabindex");
    viewport.removeAttribute("role");
    viewport.removeAttribute("aria-label");
  }
}

export function handleCodeBlockDisclosure(target: Element): void {
  const wrapper = target.closest<HTMLElement>(".code-block-wrapper");
  if (!wrapper) return;
  if (target.closest(".code-block-expand")) {
    wrapper.classList.add("is-expanded");
    target.closest<HTMLButtonElement>(".code-block-expand")?.setAttribute("aria-expanded", "true");
  }
  const wrapButton = target.closest<HTMLButtonElement>(".code-block-wrap");
  if (!wrapButton) return;
  const wrapped = wrapper.classList.toggle("is-wrapped");
  const label = wrapped ? "Disable word wrap" : "Enable word wrap";
  wrapButton.setAttribute("aria-pressed", String(wrapped));
  wrapButton.setAttribute("aria-label", label);
  wrapButton.dataset["huiTooltip"] = label;
  updateCodeBlockWidthOverflow(wrapper);
}

const copyAttempts = new WeakMap<HTMLElement, symbol>();

/** The block's code as the reader sees it: the renderer already dropped the fence's trailing newline, so copy keeps
 * every displayed character and never includes line numbers. */
export function codeBlockCopyContent(wrapper: HTMLElement | null | undefined): string {
  const code = wrapper?.querySelector<HTMLElement>("code");
  if (!code) return "";
  const lines = code.querySelectorAll<HTMLElement>(".code-block-text");
  return lines.length > 0
    ? Array.from(lines, (line) => line.textContent ?? "").join("\n")
    : code.textContent ?? "";
}

/** Copies the block's code and reports the outcome on the button itself. */
export async function handleCodeBlockCopy(target: Element, copy: (text: string) => Promise<boolean> | boolean = writeClipboardText): Promise<void> {
  const button = target.closest<HTMLElement>("[data-copy-code]");
  if (!button) return;
  const content = codeBlockCopyContent(button.closest<HTMLElement>(".code-block-wrapper"));
  const attempt = Symbol();
  copyAttempts.set(button, attempt);
  const copied = await copy(content);
  if (!button.isConnected || copyAttempts.get(button) !== attempt) return;
  button.classList.toggle("copied", copied);
  button.classList.toggle("copy-failed", !copied);
  button.setAttribute("aria-label", copied ? "Copied" : "Copy failed");
  setTimeout(() => {
    if (!button.isConnected || copyAttempts.get(button) !== attempt) return;
    button.classList.remove("copied", "copy-failed");
    button.setAttribute("aria-label", "Copy code");
    copyAttempts.delete(button);
  }, copied ? 1500 : 2000);
}

let listening = false;

/** Watches the document for code blocks inserted outside the transcript's directive: hovercard portals (the session
 * notepad), new Markdown surfaces and re-rendered panes all receive the same overflow measurement, wrap/region state
 * and expand-button wiring through one shared ResizeObserver. */
function installDocumentCodeBlockScan(): void {
  if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
  const observedNodes = new Set<HTMLElement>();
  const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver((entries) => {
    const wrappers = new Set(entries.map(({ target }) => target.closest<HTMLElement>(".code-block-wrapper")));
    for (const wrapper of wrappers) if (wrapper?.isConnected) updateCodeBlockWidthOverflow(wrapper);
  });
  const observe = (wrapper: HTMLElement) => {
    const viewport = wrapper.querySelector<HTMLElement>(".code-block-viewport");
    const code = viewport?.querySelector<HTMLElement>("code");
    if (!viewport || !code) return;
    if (!initializedCodeBlocks.has(wrapper)) {
      initializedCodeBlocks.add(wrapper);
      const expandButton = wrapper.querySelector<HTMLButtonElement>(".code-block-expand");
      if (expandButton) {
        viewport.id = `code-block-${++codeBlockRegionSequence}`;
        expandButton.setAttribute("aria-controls", viewport.id);
      }
    }
    for (const node of [viewport, code]) {
      if (!observedNodes.has(node)) {
        observedNodes.add(node);
        resizeObserver?.observe(node);
      }
    }
    // A ResizeObserver delivers an initial observation after layout; reading widths here would force layout on every
    // MutationObserver record (streaming transcript frames included).
    if (!resizeObserver) updateCodeBlockWidthOverflow(wrapper);
  };
  const wrappersIn = (node: Node): HTMLElement[] => {
    if (!(node instanceof Element)) return [];
    const wrappers = node.matches(".code-block-wrapper") ? [node as HTMLElement] : [];
    for (const wrapper of node.querySelectorAll<HTMLElement>(".code-block-wrapper")) wrappers.push(wrapper);
    return wrappers;
  };
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) for (const wrapper of wrappersIn(node)) observe(wrapper);
      for (const node of record.removedNodes) {
        for (const wrapper of wrappersIn(node)) {
          if (wrapper.isConnected) continue;
          const viewport = wrapper.querySelector<HTMLElement>(".code-block-viewport");
          const code = viewport?.querySelector<HTMLElement>("code");
          for (const observed of [viewport, code]) {
            if (!observed) continue;
            resizeObserver?.unobserve(observed);
            observedNodes.delete(observed);
          }
        }
      }
    }
  }).observe(document.documentElement ?? document.body, { childList: true, subtree: true });
  for (const wrapper of document.querySelectorAll<HTMLElement>(".code-block-wrapper")) observe(wrapper);
}

export function installCodeBlockInteractions(): void {
  if (listening) return;
  listening = true;
  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    handleCodeBlockDisclosure(event.target);
    void handleCodeBlockCopy(event.target);
  });
  installDocumentCodeBlockScan();
}

let codeBlockRegionSequence = 0;
const initializedCodeBlocks = new WeakSet<HTMLElement>();

class MarkdownBlocksDirective extends AsyncDirective {
  private root: HTMLElement | undefined;
  private scanPending = false;
  private readonly observedNodes = new Set<HTMLElement>();
  private readonly resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver((entries) => {
    if (!this.isConnected) return;
    const wrappers = new Set(entries.map(({ target }) => target.closest<HTMLElement>(".code-block-wrapper")));
    for (const wrapper of wrappers) if (wrapper) updateCodeBlockWidthOverflow(wrapper);
  });

  render() { return nothing; }

  override update(part: ElementPart) {
    this.root = part.element instanceof HTMLElement ? part.element : undefined;
    this.scheduleScan();
    return nothing;
  }

  protected override disconnected(): void {
    this.resizeObserver?.disconnect();
    this.observedNodes.clear();
  }

  protected override reconnected(): void { this.scheduleScan(); }

  private scheduleScan(): void {
    if (this.scanPending || !this.isConnected) return;
    this.scanPending = true;
    queueMicrotask(() => {
      this.scanPending = false;
      if (this.isConnected && this.root?.isConnected) this.scan(this.root);
    });
  }

  private scan(root: HTMLElement): void {
    for (const node of this.observedNodes) {
      if (!root.contains(node)) {
        this.resizeObserver?.unobserve(node);
        this.observedNodes.delete(node);
      }
    }
    for (const wrapper of root.querySelectorAll<HTMLElement>(".code-block-wrapper")) {
      const viewport = wrapper.querySelector<HTMLElement>(".code-block-viewport");
      const code = viewport?.querySelector<HTMLElement>("code");
      if (!viewport || !code) continue;
      if (!initializedCodeBlocks.has(wrapper)) {
        initializedCodeBlocks.add(wrapper);
        const expandButton = wrapper.querySelector<HTMLButtonElement>(".code-block-expand");
        if (expandButton) {
          viewport.id = `code-block-${++codeBlockRegionSequence}`;
          expandButton.setAttribute("aria-controls", viewport.id);
        }
      }
      for (const node of [viewport, code]) {
        if (!this.observedNodes.has(node)) {
          this.observedNodes.add(node);
          this.resizeObserver?.observe(node);
        }
      }
      if (!this.resizeObserver) updateCodeBlockWidthOverflow(wrapper);
    }
  }
}

export const markdownBlocks = directive(MarkdownBlocksDirective);
