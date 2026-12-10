import assert from "node:assert/strict";
import { test } from "vitest";
import { renderSidebarSessionOptions } from "./sidebar-session-options.ts";
import { DEFAULT_SIDEBAR_SESSION_OPTIONS } from "../lib/session/sidebar-sessions.ts";

function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, i) => part + markup(template.values[i])).join("");
  }
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

const menu = markup(renderSidebarSessionOptions(DEFAULT_SIDEBAR_SESSION_OPTIONS, () => {}));

test("every checkbox menu item hides the native checkmark so only one tick shows", () => {
  const items = menu.match(/<hui-menu-item[^>]*type="checkbox"[^>]*>/gu) ?? [];
  assert.ok(items.length >= 2, "the menu renders its choices");
  for (const item of items) assert.match(item, /sidebar-session-sort-menu__item/u, item);
});

test("the sort section renders at least two choices", () => {
  const sort = menu.slice(menu.indexOf("Sort by"), menu.indexOf("Status"));
  const options = sort.match(/<hui-menu-item[^>]*type="checkbox"[^>]*>/gu) ?? [];
  assert.ok(options.length >= 2, "Sort by offers more than one order");
});
