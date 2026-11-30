/**
 * The loader in Node, driven by the real floor check in `support.ts`: a page below it imports no UI SDK entry at all, an
 * entry on a page above it is downloaded once however many controls ask, and a download that fails is not remembered
 * forever.
 *
 * The two entries are mocked, because the real ones are element definitions written for a DOM Node does not have. Each
 * factory pushes its own name into a counter as it runs, so a test can tell that its own calls imported the mocked
 * entries, one evaluation per entry: the counter is what fails when a fresh module graph drops the factories (the
 * `vi.resetModules()` this file no longer uses) or when the floor answers false on a page above it and nothing loads.
 * The counter cannot see a second `import()` of an entry already evaluated — the module registry answers from its cache
 * — so the shared download itself is proven by the promise every caller gets back, and the counter proves the entry was
 * really imported, once, rather than by the real specifier or by nothing at all.
 *
 * The floor is never mocked. Node answers false by itself, so the first test runs exactly the check a browser runs and
 * proves the below-floor path imports nothing. The second test stands above the floor by defining the globals
 * `support.ts` probes — `HTMLElement`, `ElementInternals` carrying `setFormValue` and `CSS.supports` — with
 * `vi.stubGlobal`, which `vitest.config.ts` restores after the test (`unstubGlobals`), so the loader's real upgrade path
 * runs against the mocked entries and the real check agrees with the stubs.
 *
 * Nothing resets the module registry: the mocked factories, and the loader's one-promise-per-entry cache, stay the ones
 * the test holds. The tests do not depend on their order either — the below-floor path answers before it reads that
 * cache, so it imports nothing whichever test filled it first.
 */
import assert from "node:assert/strict";
import { test, vi } from "vitest";

import { loadDatePicker, loadSlider, shareDownload } from "./loader.ts";
import { supportsUiSdkControls } from "./support.ts";

/** Every entry module the mocked factories were asked to evaluate, in evaluation order. */
const imports = vi.hoisted(() => ({ entries: [] as string[] }));
vi.mock("@ui-sdk/web/slider", () => {
  imports.entries.push("slider");
  return { entry: "slider" };
});
vi.mock("@ui-sdk/web/date-picker", () => {
  imports.entries.push("date-picker");
  return { entry: "date-picker" };
});

/** The entries imported since the last drain, so each test asserts on its own calls and not on an earlier test's. */
function drain(): string[] {
  return imports.entries.splice(0);
}

/** The platform `support.ts` asks for, which Node does not have: form-associated custom elements and `:has()`. */
function aboveTheFloor(): void {
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("ElementInternals", class { setFormValue(): void {} });
  // The one selector `support.ts` probes, so this stub is the floor check's own question answered "yes".
  vi.stubGlobal("CSS", { supports: (condition: string) => condition === "selector(:has(*))" });
}

test("a browser below the floor imports no entry, and its controls resolve without a module", async () => {
  // The real check, never a mock of it: Node has no form-associated custom elements, so this is the answer every page
  // below the floor gets, and the loader's below-floor path is the one that runs.
  assert.equal(supportsUiSdkControls(), false, "Node is below the floor by itself");
  drain();
  assert.deepEqual(await Promise.all([loadDatePicker(), loadSlider()]), [undefined, undefined]);
  // Resolving is not enough: an entry imported here would be a download every page below the floor still pays for.
  assert.deepEqual(drain(), [], "no entry's module was imported below the floor");
});

test("two controls that upgrade together share one download, per entry", async () => {
  aboveTheFloor();
  // The stubs are only worth anything if the real check agrees with them, which is what puts this test above the floor.
  assert.equal(supportsUiSdkControls(), true, "the real floor check answers true above the stubs");
  drain();

  const slider = loadSlider();
  assert.equal(loadSlider(), slider, "the second caller waits on the first caller's download");
  const picker = loadDatePicker();
  assert.equal(loadDatePicker(), picker, "the second picker waits on the first picker's download");
  assert.notEqual(slider, picker, "each entry has its own download");
  assert.deepEqual(await slider, { entry: "slider" });
  assert.deepEqual(await picker, { entry: "date-picker" });
  // The entry modules, each evaluated once: the two readies above were one download, so the entries were imported by the
  // loader's real path and not once per caller.
  assert.deepEqual(drain().toSorted(), ["date-picker", "slider"], "one import per entry, never one per caller");
});

test("a failed download is forgotten, so the next control asks again", async () => {
  // Handed its own map, as the loader hands the module's own to its entries: a mocked `import()` cannot be made to
  // reject in Node, so the retry policy is proven through the function the loaders call.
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
