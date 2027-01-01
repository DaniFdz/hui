import assert from "node:assert/strict";
import { test } from "vitest";
import { voiceLanguage, voiceLanguageName } from "./voice-languages.ts";

test("pi-speech language codes and names", () => {
  assert.equal(voiceLanguage(" ES "), "es");
  assert.equal(voiceLanguage("haw"), undefined, "codes pi-speech does not speak are not accepted");
  assert.equal(voiceLanguageName("de", null), "German");
  assert.equal(voiceLanguageName("es", { of: (code) => code === "es" ? "Spanish" : undefined }), "Spanish");
});
