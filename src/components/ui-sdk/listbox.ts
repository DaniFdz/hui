/**
 * The composer menus' listbox seam: the option list the slash palette and the `@` mention menu draw — each group's
 * label and status rows, and each option's icon, name, description, title and disabled state — in the caller's order.
 *
 * The composer's editor owns the query, the ranking, the active index and every key, while `@ui-sdk/core` beta.20's
 * `createListbox` — even with `focus: "virtual"`, which keeps focus where it is — owns its own active key, keyboard and
 * filtering, so adopting it would create a second owner: this seam draws only the state the composer has already decided
 * (`activeId`) and keeps no tab stop, no focus and no key handling of its own.
 *
 * The container is the `listbox` the composer's field points at with `aria-activedescendant`, so an option's id is the
 * seam's (`listboxOptionId`) and the caller composes the same id for that attribute. A group without a label draws its
 * status rows and options straight into the listbox, which is what the `@` mention menu has always done.
 */
import { html, nothing, type TemplateResult } from "lit";

/** An option's id, from the listbox's own id and the place the caller ranked the option: the id `aria-activedescendant` names. */
export const listboxOptionId = (menuId: string, index: number) => `${menuId}-${index}`;

/** One option: what it says, how it is drawn, and the caller's own value for it. */
export type ListboxOption<T> = {
  id: string;
  label: string;
  description?: string;
  icon?: TemplateResult;
  iconClass?: string;
  /** A native tooltip, only for a surface that already carried one. */
  title?: string;
  disabled?: boolean;
  value: T;
};

/** One section of the list: an optional label, its status rows, and its options in drawing order. */
export type ListboxGroup<T> = {
  label?: string;
  options: readonly ListboxOption<T>[];
  status?: TemplateResult;
};

export type ListboxProps<T> = {
  id: string;
  label: string;
  busy?: boolean;
  groups: readonly ListboxGroup<T>[];
  /** The id of the option the caller's keyboard state names: the only one drawn as selected and highlighted. */
  activeId?: string;
  onPick: (value: T) => void;
};

/** One option's markup: the classes, ids and ARIA the composer menus have always drawn. */
function renderOption<T>(props: ListboxProps<T>, option: ListboxOption<T>): TemplateResult {
  const active = option.id === props.activeId;
  return html`<button type="button" role="option" tabindex="-1" id=${option.id}
    aria-selected=${String(active)}
    class="slash-menu-item ${active ? "slash-menu-item--active" : ""}"
    data-highlighted=${active ? "true" : nothing}
    aria-disabled=${option.disabled ? "true" : nothing}
    disabled=${option.disabled ? "true" : nothing}
    title=${option.title ?? nothing}
    @pointerdown=${(event: PointerEvent) => event.preventDefault()}
    @click=${() => {
      if (!option.disabled) props.onPick(option.value);
    }}>
    ${option.icon ? html`<span class=${option.iconClass ?? "slash-menu-icon"} aria-hidden="true">${option.icon}</span>` : nothing}
    <span class="slash-menu-copy"><span class="slash-menu-name">${option.label}</span>${option.description ? html`<span class="slash-menu-desc">${option.description}</span>` : nothing}</span>
  </button>`;
}

/** One group's status rows and options, labelled with a group the page can name or drawn straight into the listbox. */
function renderGroup<T>(props: ListboxProps<T>, group: ListboxGroup<T>): TemplateResult {
  const body = html`${group.status}${group.options.map((option) => renderOption(props, option))}`;
  if (group.label === undefined) return body;
  return html`<div class="slash-menu-group" role="group" aria-label=${group.label}>
      <div class="slash-menu-group__label" aria-hidden="true">${group.label}</div>
      ${body}
    </div>`;
}

/** The whole list: one `listbox` naming its options, and the groups the caller owns the order of. */
export function renderListbox<T>(props: ListboxProps<T>): TemplateResult {
  return html`<div id=${props.id} role="listbox" aria-label=${props.label} aria-busy=${String(props.busy ?? false)}>
      ${props.groups.map((group) => renderGroup(props, group))}
    </div>`;
}
