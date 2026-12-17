/**
 * `<hui-select-picker>`: the one choice control HUI draws, a button that opens its options.
 *
 * It is the OpenClaw v2026.9.5 picker (MIT) ported to HUI's light DOM, and it draws the choice twice:
 *
 * - Once the UI SDK's select entry has loaded, as a `<ui-select>`: the library owns opening, closing, focus, the
 *   keyboard, typeahead and the top-layer popup, and HUI keeps its own classes on the parts so every existing box stays
 *   what it was. The host's `params` are the caller's own; the library's `valuechange` is the one selection event.
 * - Below the SDK's floor (`support.ts`; Safari < 16.4) and after a failed download, as the hand-rolled picker this
 *   file started as: the same markup, `wa-popup` for positioning and HUI's own keyboard and focus handling. That path is
 *   the floor fallback, and it stays until the library can be the control.
 *
 * Both paths keep the public tag and `PickerParams`, one `chosen` value the caller hears about through `onChange` (or
 * `onChangeTarget`), and one form value: when the caller names the field, a hidden input carries it, so a form reads the
 * same entry on both paths and inside a `<label>`.
 *
 * The download waits until the picker is first seen (`first-view.ts`), so a closed panel or a dialog nobody opened
 * registers nothing. A picker that is swapped keeps the focus a keyboard operator already had.
 */
import WaPopup from "@awesome.me/webawesome/dist/components/popup/popup.js";
import { LitElement, html, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import { configureAnchoredPopup, observePickerAnchor, pickerAnchorInViewport } from "../lib/anchored-overlay.ts";
import { icons } from "../lib/icons.ts";
import { pickerRows, type PickerOption } from "../lib/picker-options.ts";
import { onFirstView, type FirstView } from "./ui-sdk/first-view.ts";
import { loadSelect } from "./ui-sdk/loader.ts";
import { supportsUiSdkControls } from "./ui-sdk/support.ts";

import type { PickerParams } from "../views/settings-picker.ts";

let pickerCount = 0;

function nextPickerId() {
  pickerCount += 1;
  return `hui-picker-${pickerCount}`;
}

/** The library root, as much as HUI reads of it: the open state the label activation needs. */
type UiSelectRoot = HTMLElement & { api?: { toggle?: () => void; open?: () => Promise<void> } };

export class SelectPicker<
  Option extends PickerOption = PickerOption,
> extends LitElement {
  protected override createRenderRoot() { return this; }
  @property({ attribute: false }) params!: PickerParams<Option>;
  /** True once the library's elements are registered, so this render is the SDK's select. */
  @state() private upgraded = false;
  /** The value drawn now: the caller's last value until someone picks, then the pick until the caller changes it. */
  @state() private chosen: string | null = null;
  /** The caller's value the picker has already adopted, so a parent re-render does not undo an uncontrolled pick. */
  private paramValue: string | null | undefined;
  @state() private mode: "closed" | "compact" | "search" = "closed";
  @state() private query = "";
  @state() private activeValue: string | null = null;

  private readonly listboxId = nextPickerId();
  private typeahead = "";
  private typeaheadAt = 0;
  private popupAnchor: { getBoundingClientRect(): DOMRect } | undefined;
  private stopPopupPositioning: (() => void) | undefined;
  /** The form this picker belongs to, so a reset returns it to the value the caller drew. */
  private form: HTMLFormElement | null = null;
  /** The wait for this picker to be on screen, dropped when it leaves the page. */
  private view: FirstView | undefined;
  /** One upgrade attempt at a time: a second connect never starts a second download. */
  private starting = false;
  /** False again once the element leaves the page, so a late upgrade never touches a discarded control. */
  private connected = false;
  /** The library's open state, so a close's emptied query is not reported as the caller's search. */
  private sdkOpen = false;
  /** The value `valuechange` just reported for the current pick, so the bubbling `click` on that same item does not pick it twice. */
  private sdkPickedValue: string | null = null;

  private options(): readonly Option[] {
    const { options } = this.params;
    const current = this.chosen;
    return current === null || current === "" || options.some((option) => option.value === current)
      ? options
      : [...options, { value: current, label: current } as Option];
  }

  private rows(): readonly Option[] {
    return pickerRows(this.options(), this.query, this.params.customOption);
  }

  /** The search field the picker opens with: a typed custom row or a server query always searches. */
  private searches(): boolean {
    return Boolean(this.params.customOption || this.params.onQuery || (this.params.searchable && this.options().length > 8));
  }

  private get trigger() {
    return this.querySelector<HTMLButtonElement>(".picker-select__trigger");
  }

  private closeMenu(restoreFocus = false) {
    this.mode = "closed";
    this.stopPopupPositioning?.();
    this.query = "";
    this.activeValue = null;
    this.typeahead = "";
    this.ownerDocument.removeEventListener("pointerdown", this.handleOutsidePointer, true);
    // Tab's default action runs before Lit removes the panel's focus targets.
    this.querySelectorAll<HTMLElement>("[data-picker-focus]").forEach((element) => {
      element.tabIndex = -1;
    });
    if (restoreFocus) {
      this.trigger?.focus();
    }
  }

  private openMenu(last = false) {
    if (this.params.disabled || this.mode !== "closed") {
      return undefined;
    }
    // A download that failed when this picker was first seen is retried on the next press: the loader forgets a failed
    // download, and the fallback menu opens either way.
    if (!this.upgraded && !this.starting && supportsUiSdkControls()) void this.upgrade();
    this.mode = this.searches() ? "search" : "compact";
    const choices = this.rows().filter((option) => !option.disabled);
    this.activeValue =
      choices.find((option) => option.value === this.chosen)?.value ??
      (last ? choices.at(-1) : choices[0])?.value ??
      null;
    this.ownerDocument.addEventListener("pointerdown", this.handleOutsidePointer, true);
    this.params.onOpen?.();
    void this.updateComplete.then(() => {
      if (this.mode !== "closed") {
        this.querySelector<HTMLElement>("[data-picker-focus]")?.focus({ preventScroll: true });
      }
    });
    return this.mode;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.connected = true;
    this.attachForm();
    if (!supportsUiSdkControls() || this.upgraded) return;
    this.view ??= onFirstView(this, () => void this.upgrade());
  }

  override disconnectedCallback() {
    this.connected = false;
    this.view?.stop();
    this.view = undefined;
    this.detachForm();
    this.closeMenu();
    super.disconnectedCallback();
  }

  protected override willUpdate() {
    if (!this.params) return;
    const next = this.params.value ?? null;
    // The caller's value is adopted when it changes, not on every parent render: a caller that never writes the pick
    // back (a form field read through `FormData`) must keep showing what the operator chose.
    if (this.paramValue !== next) {
      this.paramValue = next;
      this.chosen = next;
    }
    if (this.params.disabled && this.mode !== "closed") {
      this.closeMenu();
    }
    if (this.mode !== "closed") {
      const choices = this.rows().filter((option) => !option.disabled);
      if (!choices.some((option) => option.value === this.activeValue)) {
        this.activeValue = choices[0]?.value ?? null;
      }
    }
  }

  protected override updated(changed: PropertyValues) {
    if (this.upgraded) return;
    this.configurePopup();
    if (this.mode === "closed" || (!changed.has("activeValue") && !changed.has("query"))) {
      return;
    }
    const menu = this.querySelector<HTMLElement>(".picker-select__options");
    const active = menu?.querySelector<HTMLElement>("[data-active]");
    if (menu && active) {
      const bounds = menu.getBoundingClientRect();
      const row = active.getBoundingClientRect();
      if (row.top < bounds.top) {
        menu.scrollTop -= bounds.top - row.top;
      } else if (row.bottom > bounds.bottom) {
        menu.scrollTop += row.bottom - bounds.bottom;
      }
    }
  }

  /** One pick: the value changes here first, so every path shows it before the caller answers. */
  private commit(value: string | null) {
    const option = this.rows().find((row) => row.value === value);
    if (this.mode === "closed" || this.params.disabled || !option || option.disabled) {
      return;
    }
    this.closeMenu(true);
    this.pick(option.value);
  }

  private pick(value: string) {
    this.chosen = value;
    if (this.params.onChangeTarget) {
      this.params.onChangeTarget(value, this);
    } else {
      this.params.onChange?.(value);
    }
  }

  /** The library starts the download when the picker is first seen, and the fallback stays until it is registered. */
  /** Waits out a press in flight: swapping the trigger between pointerdown and click would drop the click. */
  private async whenReleased(): Promise<void> {
    const trigger = this.querySelector<HTMLElement>(".picker-select__trigger");
    if (!trigger?.matches(":active")) return;
    await new Promise<void>((resolve) => {
      const released = () => {
        window.removeEventListener("pointerup", released, true);
        window.removeEventListener("pointercancel", released, true);
        // Let the click after this release reach the button before the template swaps it away.
        setTimeout(resolve, 0);
      };
      window.addEventListener("pointerup", released, true);
      window.addEventListener("pointercancel", released, true);
    });
  }

  private async upgrade() {
    if (!this.connected || this.starting || this.upgraded) return;
    this.starting = true;
    try {
      await loadSelect();
    } catch {
      // A failed download keeps the picker HUI already drew; the next one asks again.
      return;
    } finally {
      this.starting = false;
    }
    if (!this.connected) return;
    await this.whenReleased();
    if (!this.connected || this.upgraded) return;
    // Read at the swap, not when the download started: an operator can press the fallback while the entry is still on its
    // way (a slow link), and the list they opened under the pointer must not disappear with the button.
    const hadFocus = this.matches(":focus-within");
    const wasOpen = this.mode !== "closed";
    if (wasOpen) this.closeMenu(true);
    this.upgraded = true;
    void this.updateComplete.then(() => {
      if (wasOpen) void this.querySelector<UiSelectRoot>("ui-select")?.api?.open?.();
      if (hadFocus || wasOpen) this.querySelector<HTMLElement>(".picker-select__trigger")?.focus({ preventScroll: true });
    });
  }

  /**
   * The library's value. `""` is one of the caller's own options in many pickers — a group's "Run on: Local", a bot's
   * "Use PI default", "Gateway default", "No default" — so it must arrive as that chosen key and draw that row.
   *
   * An empty string no option names is different: it is no selection at all, and the library's `listOf("")` is one key,
   * `[""]`, so a root handed it believes something is chosen, drops the placeholder from its value part and draws nothing
   * there. Handing it `null`, the library's own "nothing chosen", is what makes it draw the placeholder again.
   */
  private sdkValue(value: string | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    if (value === "" && !this.params.options.some((option) => option.value === "")) return null;
    return value;
  }

  private attachForm() {
    const form = this.closest("form");
    if (form === this.form) return;
    this.form?.removeEventListener("reset", this.handleFormReset);
    this.form = form;
    this.form?.addEventListener("reset", this.handleFormReset);
  }

  private detachForm() {
    this.form?.removeEventListener("reset", this.handleFormReset);
    this.form = null;
  }

  private readonly handleFormReset = () => {
    this.chosen = this.paramValue ?? null;
    this.requestUpdate();
    // The library takes part in the form itself, so the browser resets it to its own default after this event. Write the
    // caller's value back once that has happened, so the face the operator sees and the entry they submit agree.
    void this.updateComplete.then(() => {
      const root = this.querySelector<UiSelectRoot & { value?: string | null }>("ui-select");
      const value = this.sdkValue(this.chosen);
      if (root && root.value !== value) root.value = value;
    });
  };

  private readonly handleOutsidePointer = (event: PointerEvent) => {
    if (!event.composedPath().includes(this)) {
      this.closeMenu();
    }
  };

  private readonly handleFocusOut = (event: FocusEvent) => {
    if (!(event.relatedTarget instanceof Node) || !this.contains(event.relatedTarget)) {
      this.closeMenu();
    }
  };

  /**
   * A press anywhere in the fallback's menu belongs to the menu, not to the `<label>` row that wraps the picker: the
   * popup's own padding and its empty status row have no option to cancel the press, so without this a miss would bubble
   * to the label and press the trigger again, reopening the list it just closed. The search field is the one target that
   * keeps the press, so a click into it still focuses it and places the caret.
   */
  private readonly handleMenuClick = (event: MouseEvent) => {
    if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
  };

  /** The library's own change event: one pick, from the option the operator pressed or the keys chose. */
  private readonly handleSdkValueChange = (event: Event) => {
    const detail = (event as CustomEvent<{ value?: unknown }>).detail;
    const value = typeof detail?.value === "string" ? detail.value : null;
    if (value === null || this.params.disabled) return;
    if (value !== this.chosen) this.chosen = value;
    this.sdkPickedValue = value;
    if (this.params.onChangeTarget) {
      this.params.onChangeTarget(value, this);
    } else {
      this.params.onChange?.(value);
    }
  };

  /**
   * A press on the row already chosen still names it, as HUI's picker always did: the library closes the list without a
   * change, so a page that acts on the pick (the Active panel selector activates the pane it names) hears it here. A
   * different row is the library's own `valuechange`.
   */
  private readonly handleSdkItemClick = (event: MouseEvent) => {
    const item = (event.target as Element | null)?.closest?.("ui-select-item");
    const value = item?.getAttribute("value") ?? null;
    if (value === null || this.params.disabled) return;
    if (this.sdkPickedValue === value) {
      this.sdkPickedValue = null;
      event.stopPropagation();
      return;
    }
    if (value !== this.chosen) return;
    this.pick(value);
  };

  /** The library's query, including the empty one it clears a closed list with: only an open list is a search. */
  private readonly handleSdkQueryChange = (event: Event) => {
    const value = (event as CustomEvent<{ value?: unknown }>).detail?.value;
    const query = typeof value === "string" ? value : "";
    if (this.query === query) return;
    this.query = query;
    if (this.sdkOpen) this.params.onQuery?.(query);
  };

  private readonly handleSdkOpenChange = (event: Event) => {
    const open = Boolean((event as CustomEvent<{ value?: unknown }>).detail?.value);
    this.sdkOpen = open;
    if (!open) return;
    this.sdkPickedValue = null;
    this.params.onOpen?.();
    if (this.searches()) {
      void this.updateComplete.then(() => {
        this.querySelector<HTMLInputElement>("ui-select-input input")?.focus({ preventScroll: true });
      });
    }
  };

  /**
   * A `<label>` wrapping the picker activates the form-associated library root, not the button inside it, so the picker
   * opens from the label the same way its own trigger does.
   */
  private readonly handleRootClick = (event: MouseEvent) => {
    if (event.target !== event.currentTarget) return;
    (event.currentTarget as UiSelectRoot).api?.toggle?.();
  };

  private configurePopup() {
    const element = this.querySelector<WaPopup>("wa-popup");
    if (!(element instanceof WaPopup) || !this.trigger) {
      return;
    }
    const trigger = this.trigger;
    if (!this.popupAnchor) {
      this.popupAnchor = { getBoundingClientRect: () => pickerAnchorInViewport(trigger.getBoundingClientRect(), {
        offsetTop: window.visualViewport?.offsetTop ?? 0,
        height: window.visualViewport?.height ?? window.innerHeight,
      }) };
    }
    configureAnchoredPopup(element, this.popupAnchor, this.params.placement ?? "bottom");
    element.sync = "width";
    if (this.mode !== "closed" && !this.stopPopupPositioning) {
      // The virtual reference retains the real trigger's width. Observe its actual scroll/resize sources only while open.
      const reposition = () => element.reposition();
      const viewport = window.visualViewport;
      const stopAnchor = observePickerAnchor(trigger, reposition);
      this.ownerDocument.addEventListener("scroll", reposition, true);
      window.addEventListener("resize", reposition);
      viewport?.addEventListener("resize", reposition);
      viewport?.addEventListener("scroll", reposition);
      const resize = new ResizeObserver(reposition);
      resize.observe(trigger);
      this.stopPopupPositioning = () => {
        stopAnchor();
        this.ownerDocument.removeEventListener("scroll", reposition, true);
        window.removeEventListener("resize", reposition);
        viewport?.removeEventListener("resize", reposition);
        viewport?.removeEventListener("scroll", reposition);
        resize.disconnect();
        this.stopPopupPositioning = undefined;
      };
    }
  }

  private readonly handleKeydown = (event: KeyboardEvent) => {
    const editing = event.target instanceof HTMLInputElement;
    const printable = event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
    const opensMenu = ["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key);
    if (this.mode === "closed" && !opensMenu && !printable) {
      return;
    }
    event.stopPropagation();
    if (event.isComposing || this.params.disabled) {
      return;
    }
    const now = performance.now();
    const typing = now - this.typeaheadAt < 1000 ? this.typeahead : "";
    if (this.mode === "closed") {
      if (opensMenu) {
        event.preventDefault();
        this.openMenu(event.key === "ArrowUp");
        return;
      }
      if (!printable) {
        return;
      }
      event.preventDefault();
      if (this.openMenu() === "search") {
        this.query = event.key;
        this.activeValue = null;
        this.params.onQuery?.(this.query);
        return;
      }
    }
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") {
        event.preventDefault();
      }
      this.closeMenu(true);
      return;
    }
    if (event.key === "Enter" || (event.key === " " && !editing && !typing)) {
      event.preventDefault();
      this.commit(this.activeValue);
      return;
    }
    const choices = this.rows().filter((option) => !option.disabled);
    let index = choices.findIndex((option) => option.value === this.activeValue);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      index += event.key === "ArrowDown" ? 1 : -1;
      if (index < 0) {
        index = choices.length - 1;
      }
      if (index >= choices.length) {
        index = 0;
      }
    } else if (!editing && (event.key === "Home" || event.key === "End")) {
      event.preventDefault();
      index = event.key === "Home" ? 0 : choices.length - 1;
    } else if (!editing && (printable || event.key === "Backspace")) {
      event.preventDefault();
      this.typeahead =
        event.key === "Backspace" ? typing.slice(0, -1) : typing + event.key.toLocaleLowerCase();
      this.typeaheadAt = now;
      index = choices.findIndex((option) =>
        option.label.toLocaleLowerCase().startsWith(this.typeahead),
      );
    }
    const choice = choices[index];
    if (choice) {
      this.activeValue = choice.value;
    }
  };

  private leading(option: Option | undefined) {
    const content = option && this.params.renderLeading?.(option);
    return content === undefined || content === null || content === nothing
      ? nothing
      : html`<span class="picker-select__leading">${content}</span>`;
  }

  /** The current value in a form: one hidden entry on both paths, so a `<label>` and a reset behave. */
  private formValue() {
    if (!this.params.name) return nothing;
    return html`<input
      type="hidden"
      name=${this.params.name}
      value=${this.paramValue ?? ""}
      .value=${this.chosen ?? ""}
    />`;
  }

  private row(option: Option) {
    return html`
      <span class="picker-select__copy">
        <span class="picker-select__label" style=${option.labelStyle ?? nothing}
          >${option.label}</span
        >
        ${option.description ? html`<span class="picker-select__description">${option.description}</span>` : nothing}
      </span>
      <span class="picker-select__check" aria-hidden="true"
        >${option.value === this.chosen ? icons.check : nothing}</span
      >
    `;
  }

  private triggerLabel(selected: Option | undefined) {
    return selected
      ? `${this.params.label}: ${[selected.label, this.params.showSelectedDescription && selected.description].filter(Boolean).join(" · ")}`
      : this.params.label;
  }

  override render() {
    if (!this.params) return nothing;
    return this.upgraded ? this.renderSdk() : this.renderFallback();
  }

  /** The library's select: HUI's classes on the parts, so every box the page styles stays the box it was. */
  private renderSdk() {
    const rows = this.rows();
    const selected = this.options().find((option) => option.value === this.chosen);
    return html`
      ${this.formValue()}
      <ui-select
        .value=${this.sdkValue(this.chosen)}
        default-value=${this.sdkValue(this.paramValue) ?? nothing}
        ?disabled=${this.params.disabled}
        placeholder=${this.params.placeholder ?? this.params.label}
        aria-label=${this.params.label}
        .filter=${false}
        presentation="popover"
        @valuechange=${this.handleSdkValueChange}
        @querychange=${this.handleSdkQueryChange}
        @openchange=${this.handleSdkOpenChange}
        @click=${this.handleRootClick}
      >
        <ui-select-trigger>
          <button
            id=${this.params.id ?? nothing}
            class="picker-select__trigger"
            type="button"
            aria-label=${this.triggerLabel(selected)}
            title=${this.params.title ?? nothing}
            ?disabled=${this.params.disabled}
          >
            ${this.leading(selected)}
            <span class="picker-select__copy">
              <ui-select-value class="picker-select__label"></ui-select-value>
              ${
                this.params.showSelectedDescription && selected?.description
                  ? html`<span class="picker-select__description">${selected.description}</span>`
                  : nothing
              }
            </span>
            <span class="picker-select__chevron" aria-hidden="true">${icons.chevronDown}</span>
          </button>
        </ui-select-trigger>
        <ui-select-content
          class="picker-select__menu"
          side=${this.params.placement ?? "bottom"}
          align="start"
          side-offset="4"
        >
          ${
            this.searches()
              ? html`<ui-select-input
                  ><input
                    class="picker-select__search settings-input"
                    aria-label=${this.params.searchPlaceholder ?? "Search"}
                    placeholder=${this.params.searchPlaceholder ?? "Search"}
                    autocomplete="off"
                    spellcheck="false"
                /></ui-select-input>`
              : nothing
          }
          <ui-select-list
            class="picker-select__options"
            data-testid="picker-list"
            aria-label=${this.params.label}
            @click=${this.handleSdkItemClick}
          >
            ${rows.map(
              (option) => html`
                <ui-select-item
                  class="picker-select__option"
                  value=${option.value}
                  label=${option.label}
                  data-value=${option.value}
                  title=${this.params.showOptionTooltips === false ? nothing : option.value}
                  ?disabled=${Boolean(option.disabled)}
                >
                  ${this.leading(option)} ${this.row(option)}
                </ui-select-item>
              `,
            )}
          </ui-select-list>
          <ui-select-empty class="picker-select__empty" data-testid="picker-empty">No matches</ui-select-empty>
        </ui-select-content>
      </ui-select>
    `;
  }

  /** The hand-rolled picker: the floor fallback for a browser the library cannot take, and a failed download. */
  private renderFallback() {
    const rows = this.rows();
    const selected = this.options().find((option) => option.value === this.chosen);
    const active = rows.findIndex((option) => option.value === this.activeValue);
    const open = this.mode !== "closed";
    return html`
      ${this.formValue()}
      <div class="picker-select" @focusout=${this.handleFocusOut} @keydown=${this.handleKeydown}>
        <button
          id=${this.params.id ?? nothing}
          class="picker-select__trigger"
          type="button"
          aria-label=${this.triggerLabel(selected)}
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded=${String(open)}
          aria-controls=${this.listboxId}
          title=${this.params.title ?? nothing}
          ?disabled=${this.params.disabled}
          @click=${() => (open ? this.closeMenu() : this.openMenu())}
        >
          ${this.leading(selected)}
          <span class="picker-select__copy">
            <span class="picker-select__label">${selected?.label ?? this.params.placeholder ?? this.params.label}</span>
            ${
              this.params.showSelectedDescription && selected?.description
                ? html`<span class="picker-select__description">${selected.description}</span>`
                : nothing
            }
          </span>
          <span class="picker-select__chevron" aria-hidden="true">${icons.chevronDown}</span>
        </button>
        <wa-popup ?active=${open}>
          <div class="picker-select__menu" @click=${this.handleMenuClick}>
            ${
              this.mode === "search"
                ? html` <input
                    class="picker-select__search settings-input"
                    type="search"
                    role="combobox"
                    data-picker-focus
                    tabindex="0"
                    autocomplete="off"
                    spellcheck="false"
                    aria-label=${this.params.searchPlaceholder ?? "Search"}
                    placeholder=${this.params.searchPlaceholder ?? "Search"}
                    aria-autocomplete="list"
                    aria-expanded="true"
                    aria-controls=${this.listboxId}
                    aria-activedescendant=${active >= 0 ? `${this.listboxId}-${active}` : nothing}
                    .value=${live(this.query)}
                    @input=${(event: InputEvent) => {
                      this.query = (event.currentTarget as HTMLInputElement).value;
                      this.activeValue = null;
                      this.params.onQuery?.(this.query);
                    }}
                  />`
                : nothing
            }
            <div
              class="picker-select__options"
              role="listbox"
              id=${this.listboxId}
              aria-label=${this.params.label}
              data-testid="picker-list"
              ?data-picker-focus=${this.mode === "compact"}
              tabindex=${this.mode === "compact" ? 0 : -1}
              aria-activedescendant=${this.mode === "compact" && active >= 0 ? `${this.listboxId}-${active}` : nothing}
            >
              ${rows.map(
                (option, index) => html`
                  <div
                    class="picker-select__option"
                    role="option"
                    id=${`${this.listboxId}-${index}`}
                    data-value=${option.value}
                    title=${this.params.showOptionTooltips === false ? nothing : option.value}
                    aria-selected=${String(option.value === this.chosen)}
                    aria-disabled=${String(Boolean(option.disabled))}
                    ?data-active=${option.value === this.activeValue}
                    @mousedown=${(event: MouseEvent) => event.preventDefault()}
                    @mousemove=${() => {
                      if (!option.disabled) {
                        this.activeValue = option.value;
                      }
                    }}
                    @click=${(event: MouseEvent) => {
                      // A picker inside a `<label>` row (the automation form) must not let the label's activation press
                      // the trigger again and reopen the list it just closed.
                      event.preventDefault();
                      this.commit(option.value);
                    }}
                  >
                    ${this.leading(option)} ${this.row(option)}
                  </div>
                `,
              )}
            </div>
            <div class="picker-select__empty" role="status" data-testid="picker-empty" ?hidden=${rows.length > 0}>
              ${"No matches"}
            </div>
          </div>
        </wa-popup>
      </div>
    `;
  }
}

if (!customElements.get("hui-select-picker")) {
  customElements.define("hui-select-picker", SelectPicker);
}
