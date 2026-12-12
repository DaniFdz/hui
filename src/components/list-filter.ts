/**
 * The search field on long settings lists (skills, plugins, tools). It hides its page's `[data-filter]` rows, the
 * sections they leave empty, and any `[data-filter-group]` (a source's heading and its rows) left without a match, and
 * re-applies when rows arrive or change, so late loads and re-renders stay filtered. It marks the page while a search
 * runs, because a total on it must not contradict the rows the search left. The app's Cmd/Ctrl+F shortcut focuses it.
 */
import { LitElement, html } from "lit";

import { renderSettingsInput } from "../views/settings-layout.ts";

export function renderListFilter(label: string) {
  return html`<hui-list-filter class="settings-list-filter" role="search" .label=${label}></hui-list-filter>`;
}

/** Cmd+F on Apple platforms, Ctrl+F elsewhere, as the command palette's shortcut. */
export function isListFilterShortcut(
  event: Pick<KeyboardEvent, "altKey" | "ctrlKey" | "defaultPrevented" | "isComposing" | "key" | "metaKey" | "shiftKey">,
  isApplePlatform = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/u.test(navigator.platform),
): boolean {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || event.key.toLocaleLowerCase() !== "f") return false;
  return isApplePlatform ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

export class HuiListFilter extends LitElement {
  static override properties = { label: { attribute: false } };
  declare label: string;
  #query = "";
  #empty = false;
  // Only row additions and changed row text: the `hidden` this sets is not observed, so applying cannot loop.
  #observer = new MutationObserver(() => this.#apply());

  constructor() { super(); this.label = "Search"; }
  override createRenderRoot() { return this; }
  override connectedCallback() {
    super.connectedCallback();
    const page = this.closest(".settings-page");
    if (page) this.#observer.observe(page, { childList: true, subtree: true, attributeFilter: ["data-filter"] });
  }
  override disconnectedCallback() { super.disconnectedCallback(); this.#observer.disconnect(); }

  #apply() {
    const page = this.closest(".settings-page");
    let visible = 0;
    for (const item of page?.querySelectorAll<HTMLElement>("[data-filter]") ?? []) {
      item.hidden = !item.dataset.filter?.toLocaleLowerCase().includes(this.#query);
      if (!item.hidden) visible += 1;
    }
    for (const section of page?.querySelectorAll<HTMLElement>("[data-settings-section]:has([data-filter])") ?? []) {
      section.hidden = !section.querySelector("[data-filter]:not([hidden])");
    }
    for (const group of page?.querySelectorAll<HTMLElement>("[data-filter-group]") ?? []) {
      group.hidden = !group.querySelector("[data-filter]:not([hidden])");
    }
    // A page reads the filtered state for what it must not claim during a search (a source's total count).
    page?.toggleAttribute("data-filtering", this.#query !== "");
    const empty = this.#query !== "" && visible === 0;
    if (empty !== this.#empty) { this.#empty = empty; this.requestUpdate(); }
  }

  override render() {
    return html`${renderSettingsInput({
        label: this.label,
        type: "search",
        placeholder: `${this.label}…`,
        className: "settings-list-filter__input",
        autocomplete: "off",
        onInput: (value) => { this.#query = value.trim().toLocaleLowerCase(); this.#apply(); },
      })}
      <p class="settings-list-filter__empty" role="status">${this.#empty ? "No matches." : ""}</p>`;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-list-filter")) customElements.define("hui-list-filter", HuiListFilter);
