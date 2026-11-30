/**
 * The one module that imports the UI SDK's web components: it registers the entry a HUI control needs, once, at the
 * moment that control upgrades itself.
 *
 * The imports are dynamic on purpose. These packages are ~200 kB of element definitions a page may never draw, and a
 * static import would put them in a chunk every boot waits for. Only `@ui-sdk/web/<entry>` is imported, never the
 * package barrel, and the library's own stylesheet (`@ui-sdk/core/web.css`) is never imported: HUI styles the parts it
 * draws in `styles/ui-sdk-controls.css`.
 *
 * A browser below the form-associated-custom-elements floor gets HUI's native control, so nothing loads for it.
 */
import { supportsUiSdkControls } from "./support.ts";

/** Every entry HUI may register, keyed by the name its loader is named after. */
const ENTRIES = {
  "date-picker": () => import("@ui-sdk/web/date-picker"),
  slider: () => import("@ui-sdk/web/slider"),
} as const;

type UiSdkEntry = keyof typeof ENTRIES;

/** One promise per entry, so two controls that upgrade together register the elements once. */
const pending = new Map<UiSdkEntry, Promise<unknown>>();

function load(entry: UiSdkEntry): Promise<unknown> {
  if (!supportsUiSdkControls()) return Promise.resolve(undefined);
  const started = pending.get(entry);
  if (started) return started;
  const load = ENTRIES[entry]() as Promise<unknown>;
  // A failed download (an offline page, a stalled request) is not remembered: the next control retries it.
  const attempt = load.catch((error: unknown) => {
    pending.delete(entry);
    throw error;
  });
  pending.set(entry, attempt);
  return attempt;
}

/** Registers `<ui-date-picker>` and the calendar parts it needs. */
export function loadDatePicker(): Promise<unknown> {
  return load("date-picker");
}

/** Registers `<ui-slider>` and the parts it needs: the control, the track, the indicator and the thumb. */
export function loadSlider(): Promise<unknown> {
  return load("slider");
}
