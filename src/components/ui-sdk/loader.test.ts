/**
 * The loader in Node, driven by the real floor check in `support.ts`: a page below it downloads no UI SDK entry, an
 * entry on a page above it is downloaded once however many controls ask, and a download that fails is not remembered
 * forever.
 *
 * Nothing here mocks a module. The loader's entries are element definitions that need a DOM, so a test puts its own
 * counting function in an entry's place through the loader's exported `ENTRIES` record and lets the real loader functions
 * run their real path: the floor check, then the entry table read at the moment a control upgrades. That is the seam the
 * properties are proven at, and it needs no mocked specifier — the bare `@ui-sdk/web/<entry>` ones are exactly what a
 * Node test cannot depend on, since a factory registered for one may simply not be the one a dynamic `import()` of it
 * resolves.
 *
 * The floor itself is never stubbed in the first test: Node answers false by itself, so it runs exactly the check a
 * browser runs, and the substitute's call count proves nothing was downloaded below it. The second test stands above
 * the floor by defining the globals `support.ts` probes — `HTMLElement`, `ElementInternals` carrying `setFormValue` and
 * `CSS.supports` — with `vi.stubGlobal`, so the loader's real upgrade path runs against substitutes and the real check
 * agrees with the stubs.
 *
 * `afterEach` gives back what a test changed: the loader's own entries, an empty cache and the globals, so no test
 * inherits another's floor, substitute or started download, whatever order they run in. Nothing resets the module
 * registry.
 *
 * The overlay entries carry a floor of their own — the Popover API — so the stubs come in two halves: one test stands
 * above both floors, one above the control floor alone and one above the overlay floor alone, and the real checks have to
 * agree with each in turn. That is how "an overlay never downloads below its own floor, and never stops a control from
 * upgrading on its" is proven, rather than assumed from the same stub answering both.
 */
import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";

import {
  ENTRIES,
  loadColorPicker,
  loadCommand,
  loadDateInput,
  loadDatePicker,
  loadDialog,
  loadDrawer,
  loadHoverCard,
  loadMenu,
  loadPopover,
  loadProgress,
  loadResizable,
  loadSelect,
  loadSlider,
  loadSwitch,
  loadTabs,
  loadTimeInput,
  loadTree,
  pendingDownloads,
  shareDownload,
  type UiSdkEntry,
} from "./loader.ts";
import { supportsUiSdkControls, supportsUiSdkHoverCards, supportsUiSdkOverlays } from "./support.ts";


/**
 * Every control entry the loader offers, with the loader that downloads it. The date and time inputs share one module but
 * not one registration, so they are two entries: a page that only draws a date never downloads the time input's
 * definitions.
 */
const CONTROL_LOADERS: readonly (readonly [UiSdkEntry, () => Promise<unknown>])[] = [
  ["date-input", loadDateInput],
  ["date-picker", loadDatePicker],
  ["time-input", loadTimeInput],
  ["color-picker", loadColorPicker],
  ["slider", loadSlider],
  ["switch", loadSwitch],
  ["progress", loadProgress],
  ["select", loadSelect],
  ["tabs", loadTabs],
  ["tree", loadTree],
  ["resizable", loadResizable],
  ["command", loadCommand],
];
/**
 * Every overlay entry: the dialogs, the drawer, the menus and the hover cards HUI draws, and the popover the Run-status
 * panel may move to. Their fallback is HUI's own markup, so they gate on the Popover API floor, never on the controls'.
 */
const OVERLAY_LOADERS: readonly (readonly [UiSdkEntry, () => Promise<unknown>])[] = [
  ["dialog", loadDialog],
  ["drawer", loadDrawer],
  ["menu", loadMenu],
  ["popover", loadPopover],
  ["hover-card", loadHoverCard],
];
const LOADERS: readonly (readonly [UiSdkEntry, () => Promise<unknown>])[] = [...CONTROL_LOADERS, ...OVERLAY_LOADERS];
const ENTRIES_NAMED = LOADERS.map(([entry]) => entry);
const CONTROL_NAMES = CONTROL_LOADERS.map(([entry]) => entry);
const OVERLAY_NAMES = OVERLAY_LOADERS.map(([entry]) => entry);

/** The entries as the loader defines them, read before any test replaces one. */
const shipped: Record<UiSdkEntry, () => Promise<unknown>> = { ...ENTRIES };

/** The loader as the module shipped it: its own entries and no download started by a substitute. */
function restoreLoader(): void {
  Object.assign(ENTRIES, shipped);
  pendingDownloads.clear();
}

afterEach(() => {
  restoreLoader();
  vi.unstubAllGlobals();
});

/** One entry's calls, so a test can tell whether the loader downloaded it at all, and how often. */
const calls: UiSdkEntry[] = [];

/**
 * Puts a counting function in each named entry's place, from an empty cache: the entry the loader calls itself records
 * its name and resolves what it downloaded, so both the download and the sharing are visible without loading the
 * library. `afterEach` puts the loader's own entries back.
 */
function substitute(...entries: UiSdkEntry[]): void {
  calls.length = 0;
  pendingDownloads.clear();
  for (const entry of entries) {
    ENTRIES[entry] = () => {
      calls.push(entry);
      return Promise.resolve({ entry });
    };
  }
}

/**
 * The platform `support.ts` asks for, which Node does not have: form-associated custom elements and `:has()`, and — for
 * the overlay entries — `showPopover` and `togglePopover` on the element. A floor left out is a browser below it, so one
 * helper proves both floors and each of them alone.
 */
function stubPlatform({ controls = true, popovers = true }: { controls?: boolean; popovers?: boolean } = {}): void {
  vi.stubGlobal("HTMLElement", popovers
    ? class { showPopover(): void {} togglePopover(): boolean { return false; } }
    : class {});
  if (!controls) return;
  vi.stubGlobal("ElementInternals", class { setFormValue(): void {} });
  // The one selector `support.ts` probes, so this stub is the floor check's own question answered "yes".
  vi.stubGlobal("CSS", { supports: (condition: string) => condition === "selector(:has(*))" });
}

/** The platform every entry asks for: the controls' floor and the overlays' floor together. */
function aboveTheFloor(): void {
  stubPlatform();
}

test("a browser below the floor downloads no entry, and its controls resolve without a module", async () => {
  // The real check, never a stub of it: Node has no form-associated custom elements, so this is the answer every page
  // below the floor gets, and the loader's below-floor path is the one that runs.
  assert.equal(supportsUiSdkControls(), false, "Node is below the floor by itself");
  assert.equal(supportsUiSdkOverlays(), false, "Node is below the overlay floor too: no Popover API");
  substitute(...ENTRIES_NAMED);
  assert.deepEqual(await Promise.all(LOADERS.map(([, load]) => load())), ENTRIES_NAMED.map(() => undefined));
  // Resolving is not enough: an entry downloaded here would be ~200 kB every page below the floor still pays for.
  assert.deepEqual(calls, [], "no entry was downloaded below the floor");
});

test("two controls that upgrade together share one download, per entry", async () => {
  aboveTheFloor();
  // The stubs are only worth anything if the real check agrees with them, which is what puts this test above the floor.
  assert.equal(supportsUiSdkControls(), true, "the real floor check answers true above the stubs");
  assert.equal(supportsUiSdkOverlays(), true, "the real overlay check answers true above its stubs too");
  substitute(...ENTRIES_NAMED);

  const downloads: unknown[] = [];
  for (const [entry, load] of LOADERS) {
    const first = load();
    assert.equal(load(), first, `${entry}: the second caller waits on the first caller's download`);
    assert.deepEqual(await first, { entry }, `the ${entry} caller gets what the entry's download returned`);
    downloads.push(first);
  }
  // One call per entry for two callers each: a loader that started its own download per caller would show twelve here.
  assert.deepEqual(calls.toSorted(), [...ENTRIES_NAMED].sort(), "one download per entry, never one per caller");
  // A date input and a time input are two entries even though the library ships them in one module: a page that only
  // draws a date must not register the time input.
  assert.equal(new Set(downloads).size, ENTRIES_NAMED.length, "each entry has its own download");
});

test("the registry covers every entry HUI draws, and no other", () => {
  assert.deepEqual(Object.keys(ENTRIES).toSorted(), [...ENTRIES_NAMED].sort(), "every control's entry is in the registry, and every entry in the registry belongs to a control");
});

test("a failed download is forgotten, so the next control asks again", async () => {
  // Handed its own map, as the loader hands the module's own to its entries: a real `import()` cannot be made to reject
  // in Node, so the retry policy is proven through the function the loaders call.
  const downloads = new Map<string, Promise<unknown>>();
  const attempts: string[] = [];
  const failing = shareDownload(downloads, "slider", () => {
    attempts.push("fail");
    return Promise.reject(new Error("offline"));
  });
  await assert.rejects(failing, /offline/u);
  assert.equal(downloads.has("slider"), false, "the rejected promise is not kept");

  const retried = shareDownload(downloads, "slider", async () => {
    attempts.push("retry");
    return "registered";
  });
  assert.equal(await retried, "registered", "the next caller starts the download again");
  assert.deepEqual(attempts, ["fail", "retry"]);
  // A download that worked is kept: every later control waits on it instead of importing again.
  assert.equal(shareDownload(downloads, "slider", async () => "again"), retried, "a finished download is reused");
});

test("an overlay entry downloads once for two callers, above the Popover API floor alone", async () => {
  // The overlay floor, and only that one: this browser never upgrades a control.
  stubPlatform({ controls: false });
  assert.equal(supportsUiSdkOverlays(), true, "the real overlay check answers true above its own stubs");
  assert.equal(supportsUiSdkControls(), false, "and says nothing about the control floor, which this browser is below");
  substitute(...ENTRIES_NAMED);

  const first = loadMenu();
  assert.equal(loadMenu(), first, "the second caller waits on the first caller's download");
  assert.deepEqual(await first, { entry: "menu" }, "the caller gets what the entry's download returned");
  assert.deepEqual(calls, ["menu"], "one download for two callers");
});

test("a browser below the overlay floor downloads no overlay entry, while the control floor still admits a control", async () => {
  // Every control stub the first test stands on, and no Popover API: the two floors are proven apart, not together.
  stubPlatform({ popovers: false });
  assert.equal(supportsUiSdkControls(), true, "the real control check answers true above its stubs");
  assert.equal(supportsUiSdkOverlays(), false, "the real overlay check answers false without the Popover API");
  substitute(...ENTRIES_NAMED);

  assert.deepEqual(await Promise.all(OVERLAY_LOADERS.map(([, load]) => load())), OVERLAY_NAMES.map(() => undefined));
  assert.deepEqual(calls, [], "no overlay entry is downloaded below the overlay floor");

  for (const [entry, load] of CONTROL_LOADERS) assert.deepEqual(await load(), { entry }, `the ${entry} control still upgrades`);
  assert.deepEqual(calls.toSorted(), [...CONTROL_NAMES].sort(), "the control floor still admits every control");
});

test("the hover card's floor is the overlay floor: a card is a popover in the top layer", async () => {
  // The two checks agree on both stubs, so a card is never downloaded on a browser that cannot draw it and never held back
  // on one that can. Node is below both by itself, which is the third answer.
  assert.equal(supportsUiSdkHoverCards(), false, "Node has no Popover API, so the card keeps HUI's own path");
  stubPlatform({ popovers: false });
  assert.equal(supportsUiSdkHoverCards(), false);
  stubPlatform();
  assert.equal(supportsUiSdkHoverCards(), true);
  assert.equal(supportsUiSdkOverlays(), true);

  // And the entry itself asks that check: above its floor the card's one download is shared like every other entry's.
  substitute("hover-card");
  assert.equal(loadHoverCard(), loadHoverCard(), "the second caller waits on the first caller's download");
  assert.deepEqual(await loadHoverCard(), { entry: "hover-card" });
  assert.deepEqual(calls, ["hover-card"]);
});
