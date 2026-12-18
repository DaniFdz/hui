import assert from "node:assert/strict";
import { test, vi } from "vitest";

import {
  applyWithViewTransition,
  effectiveColorScheme,
  modeIsSelectable,
  nextThemeMode,
  resolvedThemeMode,
  resolvedPaletteSelector,
  THEME_MODES,
  type ThemeMode,
} from "./theme.ts";

test("cycles system -> light -> dark", () => {
  assert.equal(nextThemeMode("system"), "light");
  assert.equal(nextThemeMode("light"), "dark");
});

test("wraps back to the start after every mode", () => {
  let mode: ThemeMode = "system";
  for (let step = 0; step < THEME_MODES.length; step += 1) {
    mode = nextThemeMode(mode);
  }
  assert.equal(mode, "system");
});

test("a paired theme follows the preference", () => {
  assert.equal(effectiveColorScheme("system", "both"), "");
  assert.equal(effectiveColorScheme("light", "both"), "light");
  assert.equal(effectiveColorScheme("dark", "both"), "dark");
});

// The bug this guards: a dark-only theme left the browser painting light native
// controls (scrollbars, select popups) over the theme's dark surfaces.
test("a single-mode theme overrules the preference", () => {
  assert.equal(effectiveColorScheme("light", "dark"), "dark");
  assert.equal(effectiveColorScheme("dark", "dark"), "dark");
  assert.equal(effectiveColorScheme("system", "dark"), "dark");
  assert.equal(effectiveColorScheme("dark", "light"), "light");
  assert.equal(effectiveColorScheme("system", "light"), "light");
});

test("only a paired theme exposes the mode control", () => {
  assert.equal(modeIsSelectable("both"), true);
  assert.equal(modeIsSelectable("dark"), false);
  assert.equal(modeIsSelectable("light"), false);
});

test("upstream CSS always receives a resolved light or dark mode", () => {
  assert.equal(resolvedThemeMode("system", "both", true), "dark");
  assert.equal(resolvedThemeMode("system", "both", false), "light");
  assert.equal(resolvedThemeMode("light", "both", true), "light");
  assert.equal(resolvedThemeMode("dark", "both", false), "dark");
  assert.equal(resolvedThemeMode("system", "dark", false), "dark");
  assert.equal(resolvedThemeMode("dark", "light", true), "light");
});

test("native palettes retain their upstream selectors in both modes", () => {
  assert.equal(resolvedPaletteSelector("claw", "light"), "light");
  assert.equal(resolvedPaletteSelector("rose", "dark"), "rose");
  assert.equal(resolvedPaletteSelector("rose", "light"), "rose-light");
  assert.equal(resolvedPaletteSelector("miami", "dark"), "miami");
  assert.equal(resolvedPaletteSelector("miami", "light"), "miami-light");
  assert.equal(resolvedPaletteSelector("custom", "dark"), "custom");
  assert.equal(resolvedPaletteSelector("custom", "light"), "custom-light");
});

/** The page as the helper reads it, faked: a root whose classes it toggles, and
 * the browser's API when the test gives it one. */
function fakeDocument(startViewTransition?: (update: () => void) => Pick<ViewTransition, "ready" | "finished">) {
  const classes = new Set<string>();
  vi.stubGlobal("document", {
    documentElement: {
      classList: {
        add: (name: string) => { classes.add(name); },
        remove: (name: string) => { classes.delete(name); },
      },
    },
    startViewTransition,
  });
  return classes;
}

function stubMotion(reduced: boolean): void {
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
}

test("a recolour happens inside the view transition and drops its class when the reveal ends", async () => {
  let end: () => void = () => {};
  const classes = fakeDocument((update) => {
    update();
    return { ready: Promise.resolve(), finished: new Promise<void>((resolve) => { end = resolve; }) };
  });
  stubMotion(false);

  let recoloured = false;
  applyWithViewTransition(() => { recoloured = true; });

  assert.equal(recoloured, true);
  assert.equal(classes.has("theme-transition"), true);
  end();
  await Promise.resolve();
  assert.equal(classes.has("theme-transition"), false);
});

test("a browser without the view transition API recolours directly", () => {
  const classes = fakeDocument();

  let recoloured = false;
  applyWithViewTransition(() => { recoloured = true; });

  assert.equal(recoloured, true);
  assert.equal(classes.has("theme-transition"), false);
});

test("a page asking for reduced motion recolours without starting a transition", () => {
  let started = 0;
  const classes = fakeDocument(() => {
    started += 1;
    return { ready: Promise.resolve(), finished: Promise.resolve() };
  });
  stubMotion(true);

  let recoloured = false;
  applyWithViewTransition(() => { recoloured = true; });

  assert.equal(started, 0);
  assert.equal(recoloured, true);
  assert.equal(classes.has("theme-transition"), false);
});

test("a reveal that never ran still drops the class", async () => {
  let fail: (error: Error) => void = () => {};
  const classes = fakeDocument((update) => {
    update();
    return {
      ready: Promise.reject(new Error("Transition was skipped")),
      finished: new Promise<void>((_resolve, reject) => { fail = reject; }),
    };
  });
  stubMotion(false);

  applyWithViewTransition(() => {});
  assert.equal(classes.has("theme-transition"), true);

  fail(new Error("Transition was skipped"));
  await Promise.resolve();
  assert.equal(classes.has("theme-transition"), false);
});
