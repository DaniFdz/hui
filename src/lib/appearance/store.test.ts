/** The device store's boundary: normalization, the storage adapter, and two devices on one gateway keeping their own. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, vi } from "vitest";

import {
  APPEARANCE_KEY,
  APPEARANCE_VERSION,
  DEFAULT_CHAT_APPEARANCE,
  DEFAULT_DEVICE_APPEARANCE,
  applyDeviceAppearance,
  hasStoredAppearance,
  normalizeDeviceAppearance,
  readAppearance,
  saveAppearance,
  type AppearanceStorage,
} from "./store.ts";

/** One device's localStorage: independent of any other, and as refusing as the operator's browser needs it to be. */
function storage(initial?: string, options: { refuse?: boolean } = {}): AppearanceStorage & { value: () => string | null } {
  let value = initial ?? null;
  return {
    getItem: (key: string) => (key === APPEARANCE_KEY ? value : null),
    setItem: (key: string, next: string) => {
      if (options.refuse) throw new DOMException("quota", "QuotaExceededError");
      if (key === APPEARANCE_KEY) value = next;
    },
    value: () => value,
  };
}

const stored = (patch: object) => JSON.stringify({ version: APPEARANCE_VERSION, ...patch });

/** Shared byte for byte with `cli/desktop-appearance-seed.fixture.json`: the look HUI exports for HUI's desktop app
 * must normalize exactly as this store does (scripts/boundaries.test.mjs keeps the pair identical). */
const lookFixtures: { case: string; input: unknown; expected: Record<string, unknown> }[] = JSON.parse(
  readFileSync(new URL("./look.fixture.json", import.meta.url), "utf8"),
);

test("a settings file normalizes to the same look this store keeps, and no chat preference or style reaches it", () => {
  for (const fixture of lookFixtures) {
    // The chat preferences are habits and the style is a choice of this screen alone: a settings file's look never
    // carries either, so the look fixture shared with `hui doctor` names neither.
    const { chat: _chat, style: _style, ...look } = normalizeDeviceAppearance(fixture.input);
    assert.deepEqual(look, fixture.expected, fixture.case);
  }
});

test("a device with nothing stored starts from HUI's defaults, not the gateway's old values", () => {
  assert.deepEqual(readAppearance(storage()), DEFAULT_DEVICE_APPEARANCE);
  assert.deepEqual(readAppearance(undefined), DEFAULT_DEVICE_APPEARANCE);
  assert.deepEqual(DEFAULT_DEVICE_APPEARANCE, {
    style: "hui",
    theme: "claw",
    themeMode: "system",
    accent: "",
    fontUi: "instrument-sans",
    fontChat: "instrument-sans",
    fontTerminal: "JetBrains Mono",
    textScale: 100,
    chat: { messageWidth: "comfortable", sendShortcut: "enter", githubEmbeds: true, datadogEmbeds: true },
  });
});

test("a corrupt, foreign or older record reads as the defaults and never throws", () => {
  for (const record of ["{", "null", "[]", "nope", JSON.stringify({ theme: "miami" }), JSON.stringify({ version: 2, theme: "miami" }), JSON.stringify({ version: "1", theme: "miami" })]) {
    assert.deepEqual(readAppearance(storage(record)), DEFAULT_DEVICE_APPEARANCE, record);
  }
  const unreadable: AppearanceStorage = { getItem: () => { throw new Error("denied"); }, setItem: () => undefined };
  assert.deepEqual(readAppearance(unreadable), DEFAULT_DEVICE_APPEARANCE);
});

test("every stored value passes the validator the Appearance page uses", () => {
  assert.deepEqual(
    normalizeDeviceAppearance({ style: "grok", theme: "  miami ", themeMode: "dark", accent: " #5B9CF6 ", fontUi: "geist", fontChat: "lora", fontTerminal: " MesloLGS NF ", textScale: 125 }),
    {
      style: "grok",
      theme: "miami",
      themeMode: "dark",
      accent: "#5b9cf6",
      fontUi: "geist",
      fontChat: "lora",
      fontTerminal: "MesloLGS NF",
      textScale: 125,
      chat: DEFAULT_CHAT_APPEARANCE,
    },
  );
  const junk = normalizeDeviceAppearance({
    style: "paper", theme: 42, themeMode: "chartreuse", accent: "red", fontUi: {}, fontChat: [], fontTerminal: "bad;name", textScale: "big",
    chat: { messageWidth: "huge", sendShortcut: "space", githubEmbeds: "no", datadogEmbeds: 0 },
  });
  assert.deepEqual(junk, DEFAULT_DEVICE_APPEARANCE);
});

test("an unknown theme id is kept, so a missing theme file is not a forgotten choice", () => {
  assert.equal(normalizeDeviceAppearance({ theme: "not-installed" }).theme, "not-installed");
  assert.equal(normalizeDeviceAppearance({ theme: "  spaced  " }).theme, "spaced");
  assert.equal(normalizeDeviceAppearance({ theme: "   " }).theme, "claw");
});

test("the chat preferences keep the enums, and both previews are opt-out", () => {
  assert.deepEqual(normalizeDeviceAppearance({ chat: { messageWidth: "wide", sendShortcut: "modifierEnter", githubEmbeds: false, datadogEmbeds: false } }).chat, {
    messageWidth: "wide", sendShortcut: "modifierEnter", githubEmbeds: false, datadogEmbeds: false,
  });
  assert.deepEqual(normalizeDeviceAppearance({ chat: { githubEmbeds: null, datadogEmbeds: null } }).chat, DEFAULT_CHAT_APPEARANCE);
});

test("a stored collapseTaskProgress is dropped, so an old device gets the expanded plan without touching a setting", () => {
  // The preference is gone end to end; a `true` a device stored before it was removed is normalized away rather than
  // carried as a field nothing reads, and nothing in the record names it again.
  const normalized = normalizeDeviceAppearance({ chat: { messageWidth: "wide", collapseTaskProgress: true, sendShortcut: "enter", githubEmbeds: true, datadogEmbeds: true } });
  assert.equal("collapseTaskProgress" in normalized.chat, false);
  assert.deepEqual(normalized.chat, { messageWidth: "wide", sendShortcut: "enter", githubEmbeds: true, datadogEmbeds: true });
  const device = storage(JSON.stringify({ version: APPEARANCE_VERSION, ...DEFAULT_DEVICE_APPEARANCE, chat: { ...DEFAULT_CHAT_APPEARANCE, collapseTaskProgress: true } }));
  assert.equal("collapseTaskProgress" in readAppearance(device).chat, false, "an old record reads without the retired field");
  assert.deepEqual(saveAppearance({}, device)?.chat, DEFAULT_CHAT_APPEARANCE, "and a later write leaves it out");
});

test("a saved choice round-trips under one versioned key", () => {
  const device = storage();
  const saved = saveAppearance({ theme: "miami", textScale: 140 }, device);
  assert.equal(saved?.theme, "miami");
  assert.deepEqual(JSON.parse(device.value() ?? "{}"), { version: APPEARANCE_VERSION, ...DEFAULT_DEVICE_APPEARANCE, theme: "miami", textScale: 140 });
  assert.deepEqual(readAppearance(device), { ...DEFAULT_DEVICE_APPEARANCE, theme: "miami", textScale: 140 });
});

test("a patch keeps what the device already chose", () => {
  const device = storage(stored({ theme: "miami", chat: { ...DEFAULT_CHAT_APPEARANCE, sendShortcut: "modifierEnter" } }));
  saveAppearance({ accent: "#ff8066" }, device);
  const kept = readAppearance(device);
  assert.equal(kept.theme, "miami");
  assert.equal(kept.accent, "#ff8066");
  assert.equal(kept.chat.sendShortcut, "modifierEnter");
});

test("a write the browser refuses resolves undefined instead of pretending it landed", () => {
  assert.equal(saveAppearance({ theme: "miami" }, storage(undefined, { refuse: true })), undefined);
});

test("two devices on one gateway keep their own appearance", () => {
  const laptop = storage();
  const phone = storage();
  saveAppearance({ theme: "miami", themeMode: "dark", fontUi: "lora" }, laptop);
  saveAppearance({ theme: "rose", chat: { ...DEFAULT_CHAT_APPEARANCE, messageWidth: "compact" } }, phone);
  assert.deepEqual(readAppearance(laptop), { ...DEFAULT_DEVICE_APPEARANCE, theme: "miami", themeMode: "dark", fontUi: "lora" });
  assert.deepEqual(readAppearance(phone), { ...DEFAULT_DEVICE_APPEARANCE, theme: "rose", chat: { ...DEFAULT_CHAT_APPEARANCE, messageWidth: "compact" } });
  // Nothing either device wrote is visible to the other, and nothing was written twice.
  saveAppearance({ theme: "claw" }, laptop);
  assert.equal(readAppearance(phone).theme, "rose");
  assert.equal(JSON.parse(laptop.value() ?? "{}").theme, "claw");
});

test("a record written before the style existed, or naming one this build does not know, reads as HUI's own", () => {
  const before = storage(stored({ theme: "miami", textScale: 125 }));
  assert.equal(readAppearance(before).style, "hui", "the older record has no style");
  assert.equal(readAppearance(before).theme, "miami", "and keeps the rest of what it held");
  for (const style of ["paper", "GROK", "", 7, null, {}, ["grok"]]) {
    assert.equal(readAppearance(storage(stored({ style }))).style, "hui", JSON.stringify(style));
  }
  assert.equal(normalizeDeviceAppearance({ style: "grok" }).style, "grok");
});

test("a saved style round-trips under the same key and version, beside what the device already chose", () => {
  assert.equal(APPEARANCE_KEY, "hui.appearance.v1");
  assert.equal(APPEARANCE_VERSION, 1);
  const device = storage(stored({ theme: "miami", accent: "#ff8066" }));
  assert.equal(saveAppearance({ style: "grok" }, device)?.style, "grok");
  const record = JSON.parse(device.value() ?? "{}");
  assert.equal(record.version, APPEARANCE_VERSION);
  assert.equal(record.style, "grok");
  assert.deepEqual(readAppearance(device), { ...DEFAULT_DEVICE_APPEARANCE, style: "grok", theme: "miami", accent: "#ff8066" });
  // Saving something else leaves the style, and choosing HUI again stores it as HUI's own rather than dropping it.
  saveAppearance({ textScale: 110 }, device);
  assert.equal(readAppearance(device).style, "grok");
  saveAppearance({ style: "hui" }, device);
  assert.equal(JSON.parse(device.value() ?? "{}").style, "hui");
  assert.equal(readAppearance(device).style, "hui");
});

test("a device that stored only its style has an appearance of its own, so a desktop seed cannot replace it", () => {
  assert.equal(hasStoredAppearance(storage(stored({ style: "grok" }))), true);
  assert.equal(hasStoredAppearance(storage(stored({}))), false);
});

test("the style reaches the page as data-style on the document element, and the next choice replaces it", () => {
  const dataset: Record<string, string> = {};
  vi.stubGlobal("document", { documentElement: { dataset, style: { setProperty: () => undefined, removeProperty: () => undefined } } });
  applyDeviceAppearance({ ...DEFAULT_DEVICE_APPEARANCE, style: "grok" });
  assert.equal(document.documentElement.dataset.style, "grok");
  assert.equal(dataset["chatMessageWidth"], "comfortable", "the other attributes are still written beside it");
  applyDeviceAppearance(DEFAULT_DEVICE_APPEARANCE);
  assert.equal(document.documentElement.dataset.style, "hui");
});
