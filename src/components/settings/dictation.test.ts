import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

import { dictationAvailability, dictationLanguageOptions } from "./dictation.ts";

test("the language picker starts with automatic detection and names the codes the gateway offers", () => {
  const options = dictationLanguageOptions(["es", "en", "nope"], "");
  assert.deepEqual(options[0], { value: "", label: "Detect automatically" });
  assert.deepEqual(options.slice(1).map((option) => option.value).sort(), ["en", "es"], "an unknown code is not a row");
  assert.ok(options.slice(1).every((option) => option.label.length > 2 && option.label !== option.value));
});

test("a saved language the gateway stopped listing stays a row, so the picker never shows an unnamed value", () => {
  assert.ok(dictationLanguageOptions(["en"], "fr").some((option) => option.value === "fr"));
  assert.equal(dictationLanguageOptions([], "").length, 1);
});

test("availability names the provider and model, or says the gateway's reason", () => {
  const base = { reason: null, maxBytes: 2_000_000, languages: [] };
  assert.deepEqual(dictationAvailability({ ...base, available: true, provider: "openai-compatible", model: "whisper-1" }),
    { available: true, text: "Dictation is available through the openai-compatible protocol, with the whisper-1 model." });
  assert.deepEqual(dictationAvailability({ ...base, available: false, reason: "No provider with a sign-in." }),
    { available: false, text: "No provider with a sign-in." });
});

test("the group says where the audio goes and keeps the command for its own slice", () => {
  const source = readFileSync(new URL("./dictation.ts", import.meta.url), "utf8");
  assert.match(source, /The recording goes to the provider below, and that provider's own retention applies/u);
  assert.doesNotMatch(source, /title: "Command"/u);
});
