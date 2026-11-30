/**
 * The loader in Node, where the floor check decides everything: a page below it imports no UI SDK entry at all, an
 * entry one page above it is imported once however many controls ask, and a download that fails is not remembered
 * forever. The entries are mocked here, because loading the real ones in Node would need the DOM they are written for.
 */
import assert from "node:assert/strict";
import { test, vi } from "vitest";

const state = vi.hoisted(() => ({ supported: false, imported: [] as string[] }));
vi.mock("./support.ts", () => ({ supportsUiSdkControls: () => state.supported }));
vi.mock("@ui-sdk/web/slider", () => {
  state.imported.push("slider");
  return { entry: "slider" };
});
vi.mock("@ui-sdk/web/date-picker", () => {
  state.imported.push("date-picker");
  return { entry: "date-picker" };
});

/** A loader with its own download cache, so one test's shared promise is never another's. */
async function loader() {
  vi.resetModules();
  state.imported = [];
  return await import("./loader.ts");
}

test("a browser below the floor downloads nothing, and its controls resolves without a module", async () => {
  state.supported = false;
  const { loadDatePicker, loadSlider } = await loader();
  assert.deepEqual(await Promise.all([loadDatePicker(), loadSlider()]), [undefined, undefined]);
  // `resolve` is not enough: the entries must not have been imported, or a page below the floor would still pay for them.
  assert.deepEqual(state.imported, [], "no entry was imported below the floor");
});

test("two controls that upgrade together share one download, per entry", async () => {
  state.supported = true;
  const { loadDatePicker, loadSlider } = await loader();
  const slider = loadSlider();
  assert.equal(loadSlider(), slider, "the second caller waits on the first caller's download");
  const picker = loadDatePicker();
  assert.equal(loadDatePicker(), picker);
  assert.notEqual(slider, picker, "each entry has its own download");
  assert.deepEqual(await slider, { entry: "slider" });
  assert.deepEqual(await picker, { entry: "date-picker" });
  assert.deepEqual(state.imported.toSorted(), ["date-picker", "slider"], "one import per entry, never one per caller");
});

test("a failed download is forgotten, so the next control asks again", async () => {
  const { shareDownload } = await loader();
  const downloads = new Map<string, Promise<unknown>>();
  const attempts: string[] = [];
  const failing = shareDownload(downloads, "slider", () => {
    attempts.push("fail");
    return Promise.reject(new Error("offline"));
  });
  await assert.rejects(failing, /offline/);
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
