/**
 * Single-key mnemonics for a session's dropdown menu (pin, rename, unread, archive, delete). They run the
 * matching item instead of Web Awesome's typeahead and stay out of text fields and submenus. A key pressed while
 * the menu is still opening runs its item once the menu has opened: Web Awesome focuses the first item when its
 * open animation ends, which would otherwise take focus from whatever the action just opened, such as the rename
 * field.
 *
 * The menu is HUI's overlay seam (`components/ui-sdk/menu.ts`): Web Awesome's dropdown with its items inside it below the
 * library's overlay floor, and the library's `ui-menu` with its items inside `ui-menu-content` above it. One query finds a
 * row on either path, and a click runs that path's own selection — the seam reports it as the `wa-select` a view already
 * listens for, with the row it drew — so a mnemonic closes the menu and returns focus exactly as pressing the row does.
 */
import { closeDropdownOnEscape } from "../web-awesome.ts";

/** Menu mnemonics are actions, not Web Awesome typeahead navigation. */
const ACTIONS: Readonly<Record<string, string>> = { p: "pin", r: "rename", u: "unread", a: "archive", d: "delete" };

type ShortcutInput = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "repeat" | "isComposing">;
type Menu = HTMLElement & { open: boolean };
/** A row of the live panel: Web Awesome's item below the overlay floor, the library's above it. */
export type MenuRow = HTMLElement & { disabled?: boolean };

const opened = new WeakSet<Menu>();
const pending = new WeakMap<Menu, MenuRow>();

/** The row each path draws for one value: inside the dropdown below the floor, inside the content above it. */
export function rowSelector(action: string): string {
  return `wa-dropdown-item[value="${action}"], ui-menu-item[value="${action}"]`;
}

/**
 * The row a mnemonic runs: the first row of the menu itself with that value. A row a submenu holds is that panel's own —
 * its keys belong to it, and a mnemonic pressed there never reaches this one.
 */
export function sessionMenuItem(menu: Menu, action: string): MenuRow | undefined {
  for (const row of menu.querySelectorAll<MenuRow>(rowSelector(action))) {
    if (row.getAttribute("slot") !== "submenu" && !row.closest("ui-menu-sub-content")) return row;
  }
  return undefined;
}

/** A key pressed inside a submenu belongs to that panel: its rows, its grid, its own fields. */
function inSubmenu(element: Partial<HTMLElement>): boolean {
  return element.getAttribute?.("slot") === "submenu" || Boolean(element.localName?.startsWith("ui-menu-sub"));
}

export function sessionMenuAction(event: ShortcutInput): string | undefined {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.isComposing) return undefined;
  return ACTIONS[event.key.toLowerCase()];
}

/**
 * Listens on the menu for `keydown`, `wa-hide`, `wa-after-show` and `wa-after-hide`: a menu reopened while it was
 * still closing shows again without `wa-after-show`. Capture runs before its typeahead handler.
 */
export const sessionMenuShortcuts = {
  capture: true,
  handleEvent(event: Event): void {
    const menu = event.currentTarget as Menu;
    if (event.type === "wa-hide") {
      opened.delete(menu);
      pending.delete(menu);
      return;
    }
    if (event.type === "wa-after-show" || event.type === "wa-after-hide") {
      if (!menu.open) return;
      opened.add(menu);
      pending.get(menu)?.click();
      pending.delete(menu);
      return;
    }
    if (!menu.open) return;
    const keydown = event as KeyboardEvent;
    if (keydown.key === "Escape") { closeDropdownOnEscape(keydown); return; }
    const action = sessionMenuAction(keydown);
    if (!action) return;
    if (event.composedPath().some((target) => {
      const element = target as Partial<HTMLElement>;
      return element.isContentEditable || ["input", "textarea", "select"].includes(element.localName ?? "")
        || inSubmenu(element);
    })) return;
    const item = sessionMenuItem(menu, action);
    if (!item || item.disabled) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // Use the existing selection path, including focus return and menu closing. Web Awesome reports its after-show
    // once the opening animation ends, and a key pressed before it waits; the seam's open state is already the whole
    // truth, because its panel has no opening animation to finish.
    if (menu.localName === "hui-menu" || opened.has(menu)) item.click();
    else pending.set(menu, item);
  },
};
