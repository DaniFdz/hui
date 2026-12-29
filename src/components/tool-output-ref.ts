/**
 * `<hui-tool-output-ref>`: the Full output link on a read or command call whose large result HUI stored
 * (`details.huiOutput`). The conversation comes from the nearest `[data-hui-session]` ancestor (the chat thread), as
 * `<hui-artifact-ref>` reads it; the element becomes a real link opening the stored text at its `/__hui/` route in a
 * new tab, while a reference outside a conversation or with an unknown handle stays plain text. A plain custom
 * element, not Lit: it lives inside rendered tool cards and holds no shadow DOM.
 */
const STORED_OUTPUT_HANDLE = /^out_[0-9a-f]{16}$/u;

/** The stored output's same-origin route; the gateway accepts a browser-attested same-origin load there. */
export function toolOutputHref(sessionId: string, handle: string): string {
  return `/__hui/sessions/${encodeURIComponent(sessionId)}/tool-outputs/${handle}`;
}

export function toolOutputLabel(chars: number): string {
  return `Full output (${chars.toLocaleString("en-US")} chars)`;
}

const Base = (typeof HTMLElement === "undefined" ? class {} : HTMLElement) as typeof HTMLElement;

export class HuiToolOutputRef extends Base {
  connectedCallback() {
    if (this.querySelector("a")) return;
    const sessionId = this.closest<HTMLElement>("[data-hui-session]")?.dataset["huiSession"] ?? "";
    const handle = this.dataset["handle"] ?? "";
    const label = this.dataset["label"] ?? "Full output";
    if (!sessionId || !STORED_OUTPUT_HANDLE.test(handle)) {
      this.textContent = label;
      return;
    }
    const anchor = document.createElement("a");
    anchor.href = toolOutputHref(sessionId, handle);
    anchor.target = "_blank";
    anchor.rel = "noopener";
    anchor.textContent = label;
    this.replaceChildren(anchor);
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-tool-output-ref")) {
  customElements.define("hui-tool-output-ref", HuiToolOutputRef);
}

declare global {
  interface HTMLElementTagNameMap {
    "hui-tool-output-ref": HuiToolOutputRef;
  }
}
