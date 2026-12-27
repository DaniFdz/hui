import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

import { voicePicker } from "./voice.ts";
import type { VoiceStatus } from "../../api/schema/voice.ts";

const status = (voices: VoiceStatus["voices"], defaultVoice = ""): VoiceStatus => ({
  where: "local", state: "ready", done: 0, total: 0, error: null, licenseAccepted: true,
  voices, languages: [], defaultVoice, defaultLanguage: "en", version: "0.2.0",
});

test("the voice picker waits for the service's voices instead of mounting empty", () => {
  assert.equal(voicePicker(undefined, ""), undefined);
  assert.equal(voicePicker(status([]), ""), undefined, "no picker until the speech service reports its voices");
});

test("the voice picker starts on the saved voice, else the service default, else the first voice", () => {
  const voices = [{ id: "supertonic-F1", name: "Female 1" }, { id: "supertonic-F4", name: "Female 4" }];
  assert.deepEqual(voicePicker(status(voices, "supertonic-F1"), ""), {
    value: "supertonic-F1",
    options: [{ value: "supertonic-F1", label: "Female 1 (default)" }, { value: "supertonic-F4", label: "Female 4" }],
  });
  assert.equal(voicePicker(status(voices, "supertonic-F1"), "supertonic-F4")?.value, "supertonic-F4");
  assert.equal(voicePicker(status(voices, ""), "")?.value, "supertonic-F1", "the first voice stands in for a missing default");
});

test("a saved voice the service stopped listing stays a named row, never a raw empty value", () => {
  const choice = voicePicker(status([{ id: "supertonic-F1", name: "Female 1" }], "supertonic-F1"), "supertonic-F4");
  assert.ok(choice?.options.some((option) => option.value === "supertonic-F4" && option.label === "supertonic-F4"));
  assert.equal(choice?.value, "supertonic-F4");
});

test("the Voice page renders a plain placeholder, not a picker, until the voices arrive", () => {
  const source = readFileSync(new URL("./voice.ts", import.meta.url), "utf8");
  assert.match(source, /const choice = voicePicker\(status, this\.#voice\.voice\);/u);
  assert.match(source, /if \(!choice\) return html`<span class="voice-settings__placeholder">Available once the speech service is ready<\/span>`;/u);
});
