import assert from "node:assert/strict";
import { test } from "vitest";

import { languageName, resetVoiceModes, sessionVoiceSection, setVoiceMode, VOICE_PROMPT, voiceModeOn, voicePrompt } from "./voice-sessions.ts";

test("voice mode's prompt asks for short spoken answers and announces tools", () => {
  assert.match(VOICE_PROMPT, /short, plain spoken sentences/u);
  assert.match(VOICE_PROMPT, /no\s+Markdown, headings, lists, tables, code blocks, URLs/u);
  assert.match(VOICE_PROMPT, /first say in one short sentence/u);
  assert.match(VOICE_PROMPT, /Hand anything that takes more than a few\s+seconds.*subagent/u);
});

test("the prompt asks for the chosen language only when it is not English", () => {
  assert.equal(voicePrompt(undefined), VOICE_PROMPT);
  assert.equal(voicePrompt(""), VOICE_PROMPT);
  assert.equal(voicePrompt("en"), VOICE_PROMPT);
  assert.equal(voicePrompt("en-GB"), VOICE_PROMPT);
  assert.equal(languageName("de"), "German");
  assert.equal(voicePrompt("de"), `${VOICE_PROMPT} Speak German: reply in German, since your replies are read aloud in German.`);
  assert.equal(voicePrompt("xx-not-real").startsWith(`${VOICE_PROMPT} Speak `), true);
});

test("voice mode is on for a session only while its socket holds it", () => {
  resetVoiceModes();
  assert.equal(voiceModeOn("s1"), false);
  assert.equal(sessionVoiceSection("s1"), undefined);
  setVoiceMode("s1", true, "de");
  assert.equal(voiceModeOn("s1"), true);
  assert.match(sessionVoiceSection("s1") ?? "", /Speak German/u);
  assert.equal(sessionVoiceSection("s2"), undefined);
  setVoiceMode("s1", true, "");
  assert.equal(sessionVoiceSection("s1"), VOICE_PROMPT);
  setVoiceMode("s1", false);
  assert.equal(voiceModeOn("s1"), false);
  assert.equal(sessionVoiceSection("s1"), undefined);
});
