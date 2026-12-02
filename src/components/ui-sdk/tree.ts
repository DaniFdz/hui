/**
 * The sidebar session tree's lazy upgrade to the UI SDK's `<ui-tree>`.
 *
 * The tree is not a control HUI draws itself: it is the same rows the sidebar always drew (the same boxes, classes, links,
 * pin, actions menu and subagent toggle), wrapped in the library's `ui-tree-item` / `ui-tree-item-label` markup. Those
 * tags are inert until this module registers the entry, so before the download — and on a browser below the floor in
 * `support.ts` — the rows keep exactly today's behaviour: every row is its own tab stop, and no tree role is written.
 * Once the entry loads, the elements already in the page upgrade in place and the library owns `role="tree"`, the roving
 * tab stop, arrows, Home/End, `*`, typeahead, Enter/Space and the expanded state.
 *
 * Nothing renders the rows from here: the sidebar writes them, and this module only starts the download when the tree is
 * first seen (`hui-tree-view`, a marker element with no render of its own, so its children are never replaced) and keeps
 * the library's key handling away from the row's own controls (`treeRowPress`, `treeRowKey`). The library treats any
 * event inside a `[role="treeitem"]` as the item's own and calls `preventDefault()` on the keys it handles, which would
 * otherwise swallow a pin, menu or toggle press.
 *
 * The two pure helpers the sidebar needs to drive the tree are here so they are tested at the boundary that owns them:
 * `treeExpandedChanges` turns the library's absolute expanded list into the branches that changed, and `treeOpenedId`
 * reads an `action` event the row's link did not already handle.
 */
import { onFirstView, type FirstView } from "./first-view.ts";
import { loadTree } from "./loader.ts";

/** The keys `<ui-tree>` answers on a focused item: the ones a row's own control must keep for itself. */
const TREE_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Enter", " ", "*"]);
/** A printable key: the library's typeahead answers it by moving the tree's focus, so a row control keeps it too. */
const isTypeahead = (event: KeyboardEvent) => event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;

/**
 * Starts the tree's download the first time a tree is on screen. `hui-tree-view` is the marker the sidebar wraps its
 * rows in: it has no shadow root and never renders, so the rows Lit wrote stay its children, before and after the swap.
 * It exists only in a browser (a Node test imports this module for the helpers below and has no elements).
 */
if (typeof customElements !== "undefined" && typeof HTMLElement !== "undefined") {
  class HuiTreeView extends HTMLElement {
    #view: FirstView | undefined;

    connectedCallback(): void {
      this.#view?.stop();
      this.#view = onFirstView(this, () => {
        this.#view = undefined;
        void loadTree().catch(() => {
          // The entry did not load: the inert tags stay inert and the rows keep today's behaviour until a reload retries.
        });
      });
    }

    disconnectedCallback(): void {
      this.#view?.stop();
      this.#view = undefined;
    }
  }

  if (!customElements.get("hui-tree-view")) customElements.define("hui-tree-view", HuiTreeView);
}

/** Whether a row's press came from one of the row's own controls rather than the row itself. */
function onRowControl(event: Event): boolean {
  const target = event.target as { closest?: (selector: string) => unknown } | null;
  return Boolean(target?.closest?.("[data-hui-tree-actions]"));
}

/**
 * A press on a row's pin, actions menu or subagent toggle is not a press on the row: the library would otherwise focus
 * the item, select it and run its action from the button's click. Runs in the row box's bubble phase, after the button's
 * own handler and before the `ui-tree-item` around it.
 */
export function treeRowPress(event: Event): void {
  if (onRowControl(event)) event.stopPropagation();
}

/** The same for the keys the library answers, so Enter on a row's toggle presses the toggle, not the row. */
export function treeRowKey(event: KeyboardEvent): void {
  if (!onRowControl(event)) return;
  if (TREE_KEYS.has(event.key) || isTypeahead(event)) event.stopPropagation();
}

/** The branch ids whose expanded state differs between the list the sidebar passed and the one the library reports. */
export function treeExpandedChanges(next: readonly string[], current: readonly string[]): string[] {
  const wanted = new Set(next);
  const shown = new Set(current);
  return [...new Set([...next, ...current])].filter((id) => wanted.has(id) !== shown.has(id));
}

/**
 * The row an `action` event ran for, or undefined when the row's own link already answered it: the sidebar's anchor
 * handler calls `preventDefault()` before the library sees the click, and Enter on a focused item has no link press.
 */
export function treeOpenedId(event: Event): string | undefined {
  const detail = (event as CustomEvent<{ value?: unknown; event?: Event }>).detail;
  const trigger = detail?.event;
  if (!trigger || trigger.defaultPrevented) return undefined;
  // A click opens where the row's own link is, and nowhere else: the box around the link never opened a session before.
  const target = trigger.target as (Element & { closest?: (selector: string) => Element | null }) | null;
  if (trigger.type === "click" && !target?.closest?.("a[href]")) return undefined;
  // A modifier-click opens the row in a new tab or window, as it always did: the page beside it does not change.
  const click = trigger as MouseEvent;
  if (trigger.type === "click" && (click.ctrlKey || click.metaKey || click.shiftKey || click.altKey)) return undefined;
  return typeof detail.value === "string" ? detail.value : undefined;
}

/** The ids in an `expandedchange` payload. */
export function treeExpandedIds(event: Event): string[] {
  const detail = (event as CustomEvent<{ value?: unknown }>).detail;
  return Array.isArray(detail?.value) ? detail.value.filter((value): value is string => typeof value === "string") : [];
}
