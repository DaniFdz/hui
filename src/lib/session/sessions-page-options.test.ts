/**
 * The Sessions page's browser-local reading state (`hui.sessions-page-options`): what its normalizer keeps, ignores and
 * falls back to, the Registry order choice's round trip, and what storage that is missing, corrupt or unavailable does.
 * The page that reads and writes it is `views/sessions.test.ts`'s and `controllers/sessions-controller.test.ts`'s.
 */
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import {
  DEFAULT_SESSIONS_PAGE_OPTIONS,
  SESSIONS_PAGE_OPTIONS_KEY,
  normalizeSessionsPageOptions,
  readSessionsPageOptions,
  writeSessionsPageOptions,
} from "./sessions-page-options.ts";

function stubStorage(initial: Record<string, string> = {}) {
  const stored = new Map(Object.entries(initial));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
  });
  return stored;
}

test("a missing or corrupt stored value reads the defaults", () => {
  stubStorage();
  assert.deepEqual(readSessionsPageOptions(), {
    state: "all", status: "all", groupBy: "none", groups: [], sort: { by: "updated", dir: "desc" },
  });
  assert.deepEqual(normalizeSessionsPageOptions(null), DEFAULT_SESSIONS_PAGE_OPTIONS);
  assert.deepEqual(normalizeSessionsPageOptions("not an object"), DEFAULT_SESSIONS_PAGE_OPTIONS);
  assert.deepEqual(normalizeSessionsPageOptions([]), DEFAULT_SESSIONS_PAGE_OPTIONS);
  stubStorage({ [SESSIONS_PAGE_OPTIONS_KEY]: "{not json" });
  assert.deepEqual(readSessionsPageOptions(), DEFAULT_SESSIONS_PAGE_OPTIONS);
});

test("unknown values fall back one field at a time, never all of them", () => {
  assert.deepEqual(normalizeSessionsPageOptions({
    state: "deleted", status: "starting", groupBy: "owner", groups: "Work", sort: { by: "created", dir: "sideways" },
  }), DEFAULT_SESSIONS_PAGE_OPTIONS);
  assert.deepEqual(normalizeSessionsPageOptions({
    state: "archived", status: "waiting", groupBy: "project",
    groups: ["infra", "infra", 7, null], sort: { by: "memory", dir: "nonsense" },
  }), {
    state: "archived", status: "waiting", groupBy: "project", groups: ["infra"], sort: { by: "memory", dir: "desc" },
  });
});

test("a column starts in the direction the table reads it: newest, largest and slowest first", () => {
  for (const [key, dir] of [["title", "asc"], ["tool", "asc"], ["status", "asc"], ["updated", "desc"], ["memory", "desc"], ["startup", "desc"]] as const) {
    assert.deepEqual(normalizeSessionsPageOptions({ sort: { by: key } }).sort, { by: key, dir }, key);
    assert.deepEqual(normalizeSessionsPageOptions({ sort: { by: key, dir: dir === "asc" ? "desc" : "asc" } }).sort,
      { by: key, dir: dir === "asc" ? "desc" : "asc" }, `${key} keeps the other direction`);
  }
});

test("the Registry order choice round-trips through storage like any other sort", () => {
  const stored = stubStorage();
  const options = {
    state: "active", status: "running", groupBy: "group", groups: ["infra"],
    sort: { by: "registry", dir: "desc" },
  } as const;
  writeSessionsPageOptions(options);
  assert.equal(stored.has(SESSIONS_PAGE_OPTIONS_KEY), true);
  assert.deepEqual(readSessionsPageOptions(), options);
  assert.deepEqual(normalizeSessionsPageOptions({ sort: { by: "registry" } }).sort, { by: "registry", dir: "desc" });
});

test("storage that is unavailable never throws and keeps the caller's defaults", () => {
  vi.stubGlobal("localStorage", {
    getItem: () => { throw new Error("blocked"); },
    setItem: () => { throw new Error("blocked"); },
  });
  assert.deepEqual(readSessionsPageOptions(), DEFAULT_SESSIONS_PAGE_OPTIONS);
  assert.doesNotThrow(() => writeSessionsPageOptions({ ...DEFAULT_SESSIONS_PAGE_OPTIONS, state: "active" }));
});
