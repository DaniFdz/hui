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

test("a local command's availability says it runs on the gateway machine", () => {
  const base = { reason: null, maxBytes: 2_000_000, languages: [] };
  assert.deepEqual(dictationAvailability({ ...base, available: true, provider: "whisper-cpp", model: "whisper-cli" }),
    { available: true, text: "Dictation is available through the local command whisper-cli, which runs on the gateway machine with the recording as its stdin." });
  assert.deepEqual(dictationAvailability({ ...base, available: false, provider: "whisper-cpp", reason: "Set the whisper.cpp command in Settings → Tools → Dictation." }),
    { available: false, text: "Set the whisper.cpp command in Settings → Tools → Dictation." });
});

test("the group says where the audio goes, and draws the Command row only for the whisper-cpp provider", () => {
  const source = readFileSync(new URL("./dictation.ts", import.meta.url), "utf8");
  assert.match(source, /The recording goes to the provider below, and that provider's own retention applies/u);
  assert.match(source, /settings\.provider === "whisper-cpp" \? renderSettingsRow\(\{\s+title: "Command"/u);
});
