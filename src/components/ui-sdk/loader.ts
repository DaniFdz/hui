/**
 * The one module that imports the UI SDK's web components: it registers the entry a HUI control needs, once, at the
 * moment that control upgrades itself.
 *
 * The imports are dynamic on purpose. These packages are ~200 kB of element definitions a page may never draw, and a
 * static import would put them in a chunk every boot waits for. Only `@ui-sdk/web/<entry>` is imported, never the
 * package barrel, and the library's own stylesheet (`@ui-sdk/core/web.css`) is never imported: HUI styles the parts it
 * draws in `styles/ui-sdk-controls.css`.
 *
 * A browser below the floor in `support.ts` gets HUI's native control, so nothing loads for it. The overlay entries carry
 * a floor of their own (`supportsUiSdkOverlays()`): an overlay above the Popover API floor downloads, and one below it
 * keeps HUI's own path, whether or not that browser is above the control floor. The hover card's entry asks
 * `supportsUiSdkHoverCards()`, which is that same Popover API floor: a card is a popover in the top layer.
 *
 * A download that fails is not remembered here, so the next control that asks starts the import again — but the browser
 * keeps a failed dynamic import in its own module map, so that retry may resolve only after a reload. Nothing waits on
 * it: the native control is still the control.
 *
 * Every entry here is one control's own: a switch and a slider as much as the `progress` bar an operator only watches,
 * which upgrades on the control floor too so a page keeps all of HUI's own parts or all of the library's. Nothing is
 * registered for a page that never draws the control.
 */
import { supportsUiSdkControls, supportsUiSdkHoverCards, supportsUiSdkOverlays } from "./support.ts";

/** Every entry HUI may register, named after the loader that loads it. */
export type UiSdkEntry =
  | "date-input"
  | "date-picker"
  | "time-input"
  | "color-picker"
  | "slider"
  | "switch"
  | "progress"
  | "select"
  | "tabs"
  | "tree"
  | "resizable"
  | "command"
  | "dialog"
  | "drawer"
  | "menu"
  | "popover"
  | "hover-card";

/**
 * The registry of the entries: each is a function of no arguments that downloads it.
 *
 * It is exported and mutable so `loader.test.ts` can put its own function in an entry's place and exercise the floor and
 * the shared download without loading the library, whose entries are element definitions and need a DOM. A substituted
 * function is one registry entry swapped for another; nothing mocks a module specifier to get there.
 */
export const ENTRIES: Record<UiSdkEntry, () => Promise<unknown>> = {
  "date-input": () => import("@ui-sdk/web/date-input"),
  "date-picker": () => import("@ui-sdk/web/date-picker"),
  "time-input": () => import("@ui-sdk/web/time-input"),
  "color-picker": () => import("@ui-sdk/web/color-picker"),
  slider: () => import("@ui-sdk/web/slider"),
  switch: () => import("@ui-sdk/web/switch"),
  progress: () => import("@ui-sdk/web/progress"),
  select: () => import("@ui-sdk/web/select"),
  tabs: () => import("@ui-sdk/web/tabs"),
  tree: () => import("@ui-sdk/web/tree"),
  resizable: () => import("@ui-sdk/web/resizable"),
  command: () => import("@ui-sdk/web/command"),
  dialog: () => import("@ui-sdk/web/dialog"),
  drawer: () => import("@ui-sdk/web/drawer"),
  menu: () => import("@ui-sdk/web/menu"),
  popover: () => import("@ui-sdk/web/popover"),
  "hover-card": () => import("@ui-sdk/web/hover-card"),
};

/**
 * One promise per entry, so two controls that upgrade together register the elements once.
 *
 * Exported for `loader.test.ts`, which starts from an empty cache and leaves it empty.
 */
export const pendingDownloads = new Map<UiSdkEntry, Promise<unknown>>();

function start(entry: UiSdkEntry, floor: () => boolean = supportsUiSdkControls): Promise<unknown> {
  if (!floor()) return Promise.resolve(undefined);
  return shareDownload(pendingDownloads, entry, () => ENTRIES[entry]());
}

/**
 * One entry's download, shared by every control that wants it: the first caller starts it, the rest wait on the same
 * promise, and a failed one is dropped here so the next control starts it again.
 *
 * Exported for `loader.test.ts`, which is the only place that can hand it a download that fails: a real `import()`
 * cannot be made to reject in Node, so the retry policy is proven through this function, with a map of the test's own.
 */
export function shareDownload(
  downloads: Map<string, Promise<unknown>>,
  entry: string,
  download: () => Promise<unknown>,
): Promise<unknown> {
  const started = downloads.get(entry);
  if (started) return started;
  // A failed download (an offline page, a stalled request) is dropped here, so the next control asks again.
  const attempt = download().catch((error: unknown) => {
    downloads.delete(entry);
    throw error;
  });
  downloads.set(entry, attempt);
  return attempt;
}

/** Registers `<ui-date-picker>` and the calendar parts it needs. */
export function loadDatePicker(): Promise<unknown> {
  return start("date-picker");
}

/** Registers `<ui-slider>` and the parts it needs: the control, the track, the indicator and the thumb. */
export function loadSlider(): Promise<unknown> {
  return start("slider");
}

/** Registers `<ui-switch>` and its thumb: one boolean, drawn as a two-state switch. */
export function loadSwitch(): Promise<unknown> {
  return start("switch");
}

/**
 * Registers `<ui-progress>` and its parts: the track, the indicator, the label and the value.
 *
 * It gates on the control floor like every other entry, though a bar takes no focus and submits nothing: HUI draws the
 * whole bar below that floor, and a browser that keeps one control keeps all of them.
 */
export function loadProgress(): Promise<unknown> {
  return start("progress");
}

/**
 * Registers `<ui-date-input>` and its segments: one date, or one date and time, without the calendar.
 *
 * It shares its module with `<ui-time-input>` but not its registration: importing this entry does not define the time
 * input, so a page that only draws a date never pays for the other control's code.
 */
export function loadDateInput(): Promise<unknown> {
  return start("date-input");
}

/** Registers `<ui-time-input>` and its segments: one time of day. It shares a module with the date input, not a load. */
export function loadTimeInput(): Promise<unknown> {
  return start("time-input");
}

/** Registers `<ui-color-picker>` and the parts HUI draws: the area, the hue slider and the text input. */
export function loadColorPicker(): Promise<unknown> {
  return start("color-picker");
}

/** Registers `<ui-select>` and the parts HUI draws: the trigger, the value, the content, the list and the items. */
export function loadSelect(): Promise<unknown> {
  return start("select");
}

/**
 * Registers `<ui-dialog>` and the parts it needs.
 *
 * The overlay entries gate on `supportsUiSdkOverlays()`, the Popover API floor in `support.ts`, never on the control
 * floor: an overlay is a top-layer surface, and a browser without the Popover API keeps HUI's own.
 */
export function loadDialog(): Promise<unknown> {
  return start("dialog", supportsUiSdkOverlays);
}

/** Registers `<ui-drawer>` and the parts it needs. */
export function loadDrawer(): Promise<unknown> {
  return start("drawer", supportsUiSdkOverlays);
}

/** Registers `<ui-menu>` and the parts it needs. */
export function loadMenu(): Promise<unknown> {
  return start("menu", supportsUiSdkOverlays);
}

/** Registers `<ui-popover>` and the parts it needs. */
export function loadPopover(): Promise<unknown> {
  return start("popover", supportsUiSdkOverlays);
}

/**
 * Registers `<ui-hover-card>` and its parts: the trigger, the content and the arrow.
 *
 * It gates on `supportsUiSdkHoverCards()`, the card's own Popover API floor in `support.ts`: a card is a popover in the top
 * layer, and a browser without one keeps HUI's own portaled card.
 */
export function loadHoverCard(): Promise<unknown> {
  return start("hover-card", supportsUiSdkHoverCards);
}

/** Registers `<ui-tabs>` and its parts: the list, a tab, its icon and the panel. */
export function loadTabs(): Promise<unknown> {
  return start("tabs");
}

/** Registers `<ui-tree>` and its parts: an item, its label, its indicator, its checkbox and a group of children. */
export function loadTree(): Promise<unknown> {
  return start("tree");
}

/**
 * Registers `<ui-resizable>` and its parts: a panel and the handle that moves the split.
 *
 * The divider wrapper asks `supportsUiSdkResizable()` before calling this, because the group measures its panels and reads
 * pointer types; the loader's own floor stays the one every control entry shares.
 */
export function loadResizable(): Promise<unknown> {
  return start("resizable");
}

/**
 * Registers `<ui-command>` and its parts: the field, the list, a group and its label, an item, the empty row and a
 * shortcut.
 *
 * It is an inline listbox, not an overlay: the palette stays in the `<dialog>` HUI has always drawn it in, and the
 * library owns the combobox roles, the highlight and the keys inside it. So it gates on the control floor, never on the
 * Popover API.
 */
export function loadCommand(): Promise<unknown> {
  return start("command");
}
