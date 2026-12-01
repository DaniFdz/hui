import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, vi } from "vitest";
import { BOOT_LOOK_KEY, bootFailureMessage, nextBootLook, rememberBootLook } from "./boot-screen.ts";

test("a chunk that did not download reads as a connection problem", () => {
  assert.equal(bootFailureMessage(new TypeError("Failed to fetch dynamically imported module: https://hui/assets/hui-app.js")), "HUI could not load over this connection.");
  assert.equal(bootFailureMessage(new TypeError("error loading dynamically imported module")), "HUI could not load over this connection.");
  assert.equal(bootFailureMessage(new TypeError("Importing a module script failed.")), "HUI could not load over this connection.");
  assert.equal(bootFailureMessage(new Error("x is not a function")), "HUI could not start.");
});

test("the page paints the boot screen before the app's script, and the app replaces it", () => {
  const page = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  const boot = page.indexOf('id="hui-boot"');
  assert(boot > 0 && boot < page.indexOf("<hui-app>"), "the boot screen is markup ahead of the app");
  assert.match(page, /<style>[\s\S]*#hui-boot[\s\S]*<\/style>/u, "its styles are inline");
  assert.match(page, /class="hui-boot__slow">[^<]*<a href="">Reload<\/a>/u, "a reload stays possible without script");
  const main = readFileSync(new URL("../main.ts", import.meta.url), "utf8");
  assert.match(main, /Promise\.all\(\[import\("\.\/hui-app\.ts"\), resolveAppearance\(\)\]\)/u, "the app's code downloads while the appearance resolves");
});

test("the boot screen remembers each mode's colours and the preference, and drops anything malformed", () => {
  const dark = { bg: "#1e1e2e", text: "#cdd6f4", muted: "#a6adc8", accent: "#a78bfa" };
  const light = { bg: "#eff1f5", text: "#4c4f69", muted: "#6c6f85", accent: "#8839ef" };
  const first = nextBootLook(null, "system", "dark", dark);
  assert.deepEqual(first, { preference: "system", dark });
  assert.deepEqual(nextBootLook(first, "system", "light", light), { preference: "system", light, dark });
  assert.deepEqual(nextBootLook({ dark: { bg: 3 }, light: "x" }, "light", "light", light), { preference: "light", light });
  assert.deepEqual(nextBootLook(null, "dark", "dark", { ...dark, bg: "" }), { preference: "dark" });
});

const DARK_TOKENS = { "--bg": "#1e1e2e", "--text-strong": "#cdd6f4", "--muted": "#a6adc8", "--accent": "#a78bfa" };
const LIGHT_TOKENS = { "--bg": "#eff1f5", "--text-strong": "#4c4f69", "--muted": "#6c6f85", "--accent": "#8839ef" };

/**
 * The page as `rememberBootLook` sees it, faked: a root carrying the tokens the theme put on it, a cascade resolving
 * each `var(--token)` to what the root carries — the browser's own cascade, which no DOM double in node provides —
 * and this device's storage. Returns the storage, the keys each write touched, and how often the colour probe went
 * into the root and came back out of it.
 */
function fakePage(mode: string | undefined, tokens: Record<string, string>, stored = new Map<string, string>(), preference = "system") {
  const style = new Map(Object.entries(tokens));
  const writes: string[] = [];
  const probe = { appended: 0, removed: 0 };
  vi.stubGlobal("document", {
    documentElement: {
      dataset: { themeMode: mode, themePreference: preference },
      style: {
        setProperty: (name: string, value: string) => { style.set(name, value); },
        removeProperty: (name: string) => style.delete(name),
      },
      append: () => { probe.appended += 1; },
    },
    // The probe is a hidden span the helper reads and takes back out: only its colour matters here.
    createElement: () => ({ hidden: false, style: { color: "" }, remove: () => { probe.removed += 1; } }),
  });
  vi.stubGlobal("getComputedStyle", (span: { style: { color: string } }) => {
    const token = /^var\((--[\w-]+)\)$/u.exec(span.style.color)?.[1];
    return { color: token === undefined ? span.style.color : style.get(token) ?? "" };
  });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { writes.push(key); stored.set(key, value); },
  });
  return { stored, writes, probe };
}

test("an appearance change remembers this page's colours for the boot screen, under its mode and preference", () => {
  const look = (stored: Map<string, string>) => JSON.parse(stored.get(BOOT_LOOK_KEY) ?? "null") as unknown;
  const dark = { bg: "#1e1e2e", text: "#cdd6f4", muted: "#a6adc8", accent: "#a78bfa" };
  const light = { bg: "#eff1f5", text: "#4c4f69", muted: "#6c6f85", accent: "#8839ef" };

  // The four tokens on screen, stored under the mode the document resolved to.
  const darkPage = fakePage("dark", DARK_TOKENS);
  rememberBootLook();
  assert.deepEqual(look(darkPage.stored), { preference: "system", dark });

  // Keyed by the mode the document resolved to, not by the preference the call carries: this page is told "system"
  // while it resolved to dark, so the colours belong under dark and never under the preference's own name.
  const toldPage = fakePage("dark", DARK_TOKENS);
  rememberBootLook("system");
  const told = look(toldPage.stored) as Record<string, unknown>;
  assert.deepEqual(told, { preference: "system", dark });
  assert.equal("system" in told, false, "the preference is not where the colours go");

  // The probe that resolves the tokens goes into the root and comes back out of it, once per call.
  const probePage = fakePage("dark", DARK_TOKENS);
  rememberBootLook();
  assert.deepEqual(probePage.probe, { appended: 1, removed: 1 }, "the colour probe is added once and removed once");

  // A mode this device stored before survives a change in the other one.
  const bothPage = fakePage("light", LIGHT_TOKENS);  rememberBootLook();
  assert.deepEqual(look(bothPage.stored), { preference: "system", light });
  fakePage("dark", DARK_TOKENS, bothPage.stored);
  rememberBootLook();
  assert.deepEqual(look(bothPage.stored), { preference: "system", light, dark });

  // The mode argument is this device's, and beats what the document carries.
  const chosenPage = fakePage("dark", DARK_TOKENS, new Map(), "light");
  rememberBootLook("dark");
  assert.deepEqual(look(chosenPage.stored), { preference: "dark", dark });

  // A mode that is neither light nor dark has no colours to remember.
  const unresolvedPage = fakePage("system", DARK_TOKENS);
  rememberBootLook();
  assert.deepEqual(unresolvedPage.writes, []);

  // A record this device cannot read never breaks the page: the call swallows it and the next load falls back to
  // HUI's palette. (It does not repair the record — a corrupt cache stays until something else replaces it.)
  const corruptPage = fakePage("dark", DARK_TOKENS);
  corruptPage.stored.set(BOOT_LOOK_KEY, "{not json");
  assert.doesNotThrow(() => rememberBootLook("dark"));
  assert.equal(corruptPage.stored.get(BOOT_LOOK_KEY), "{not json");

  // A storage that refuses the write leaves the caller alone: the next load falls back to HUI's palette.
  fakePage("dark", DARK_TOKENS);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new Error("quota"); } });
  assert.doesNotThrow(() => rememberBootLook("dark"));
});

/** Runs index.html's inline head script against a fake page. */
function bootScript(stored: unknown, systemLight: boolean) {
  const page = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  // index.html is our own file with exactly one inline script, opened by a bare
  // tag in the head: slice it out by position rather than parse HTML.
  const start = page.indexOf("<script>") + "<script>".length;
  const source = page.slice(start, page.indexOf("</script>", start));
  assert(start > "<script>".length - 1 && source.includes("hui.boot-look"), "found the inline boot script");
  const attributes: Record<string, string> = {};
  const properties: Record<string, string> = {};
  const root = { setAttribute: (name: string, value: string) => { attributes[name] = value; }, style: { colorScheme: "", setProperty: (name: string, value: string) => { properties[name] = value; } } };
  const fake = {
    document: { documentElement: root },
    localStorage: { getItem: (key: string) => key === BOOT_LOOK_KEY && stored !== undefined ? JSON.stringify(stored) : null },
    matchMedia: (query: string) => ({ matches: query.includes("light") ? systemLight : !systemLight }),
    CSS: { supports: (_: string, value: string) => !value.includes(";") },
  };
  new Function(...Object.keys(fake), "window", source)(...Object.values(fake), fake);
  return { mode: attributes["data-theme-mode"], scheme: root.style.colorScheme, properties };
}

test("before any script loads, the boot screen takes the remembered colours, else HUI's palette for the mode — never a bare white page", () => {
  const dark = { bg: "#1e1e2e", text: "#cdd6f4", muted: "#a6adc8", accent: "#a78bfa" };
  assert.deepEqual(bootScript(undefined, true), { mode: "light", scheme: "light", properties: {} });
  assert.deepEqual(bootScript(undefined, false), { mode: "dark", scheme: "dark", properties: {} });
  assert.deepEqual(bootScript({ preference: "system", dark }, false).properties, { "--hui-boot-bg": "#1e1e2e", "--hui-boot-text": "#cdd6f4", "--hui-boot-muted": "#a6adc8", "--hui-boot-accent": "#a78bfa" });
  // System light with only dark colours remembered: HUI's light palette, not dark colours.
  assert.deepEqual(bootScript({ preference: "system", dark }, true), { mode: "light", scheme: "light", properties: {} });
  assert.equal(bootScript({ preference: "dark", dark }, true).mode, "dark", "an explicit preference beats the system");
  assert.deepEqual(bootScript({ preference: "dark", dark: { ...dark, bg: "red;}" } }, false).properties["--hui-boot-bg"], undefined);
  const page = readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  assert.match(page, /#hui-boot \{ --boot-bg: #0e1015;[\s\S]*:root\[data-theme-mode="light"\] #hui-boot \{ --boot-bg: #faf9f7;/u, "HUI's own dark and light backgrounds");
  assert.doesNotMatch(page, /Canvas/u);
  assert.match(page, /<img class="hui-boot__logo" [^>]*src="data:image\/webp;base64,/u, "the logo is inline: no request before it shows");
});
