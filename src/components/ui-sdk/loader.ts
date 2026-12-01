/**
 * The one module that imports the UI SDK's web components: it registers the entry a HUI control needs, once, at the
 * moment that control upgrades itself.
 *
 * The imports are dynamic on purpose. These packages are ~200 kB of element definitions a page may never draw, and a
 * static import would put them in a chunk every boot waits for. Only `@ui-sdk/web/<entry>` is imported, never the
 * package barrel, and the library's own stylesheet (`@ui-sdk/core/web.css`) is never imported: HUI styles the parts it
 * draws in `styles/ui-sdk-controls.css`.
 *
 * A browser below the floor in `support.ts` gets HUI's native control, so nothing loads for it.
 *
 * A download that fails is not remembered here, so the next control that asks starts the import again — but the browser
 * keeps a failed dynamic import in its own module map, so that retry may resolve only after a reload. Nothing waits on
 * it: the native control is still the control.
 */
import { supportsUiSdkControls } from "./support.ts";

/** Every entry HUI may register, named after the loader that loads it. */
export type UiSdkEntry = "date-picker" | "slider";

/**
 * The registry of the two entries: each is a function of no arguments that downloads it.
 *
 * It is exported and mutable so `loader.test.ts` can put its own function in an entry's place and exercise the floor and
 * the shared download without loading the library, whose entries are element definitions and need a DOM. A substituted
 * function is one registry entry swapped for another; nothing mocks a module specifier to get there.
 */
export const ENTRIES: Record<UiSdkEntry, () => Promise<unknown>> = {
  "date-picker": () => import("@ui-sdk/web/date-picker"),
  slider: () => import("@ui-sdk/web/slider"),
};

/**
 * One promise per entry, so two controls that upgrade together register the elements once.
 *
 * Exported for `loader.test.ts`, which starts from an empty cache and leaves it empty.
 */
export const pendingDownloads = new Map<UiSdkEntry, Promise<unknown>>();

function start(entry: UiSdkEntry): Promise<unknown> {
  if (!supportsUiSdkControls()) return Promise.resolve(undefined);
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
