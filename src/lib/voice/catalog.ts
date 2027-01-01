/** The Supertonic 3 voices and the languages pi-speech speaks, the browser's copy of `server/speech/catalog.ts`. */
import type { SupertonicVoice, VoiceLanguage } from "../../api/schema/bots.ts";

export const SUPERTONIC_VOICES: readonly SupertonicVoice[] = [
  "supertonic-F1", "supertonic-F2", "supertonic-F3", "supertonic-F4", "supertonic-F5",
  "supertonic-M1", "supertonic-M2", "supertonic-M3", "supertonic-M4", "supertonic-M5",
];
export const DEFAULT_SUPERTONIC_VOICE: SupertonicVoice = "supertonic-F1";
export function supertonicVoice(value: unknown): SupertonicVoice | undefined {
  if (typeof value !== "string") return undefined;
  const clean = value.trim().toLowerCase();
  return SUPERTONIC_VOICES.find((voice) => voice.toLowerCase() === clean);
}

export function isSupertonicVoice(value: unknown): value is SupertonicVoice {
  return supertonicVoice(value) === value;
}

export function supertonicVoiceLabel(voice: string): string {
  const match = /^supertonic-([FM])(\d+)$/u.exec(voice);
  if (match) return `${match[1] === "M" ? "Male" : "Female"} ${match[2]}`;
  return voice || "Default";
}

export const SPEECH_LANGUAGES: readonly { id: VoiceLanguage; name: string }[] = [
  { id: "en", name: "English" }, { id: "ar", name: "Arabic" }, { id: "bg", name: "Bulgarian" }, { id: "cs", name: "Czech" },
  { id: "da", name: "Danish" }, { id: "de", name: "German" }, { id: "el", name: "Greek" }, { id: "es", name: "Spanish" },
  { id: "et", name: "Estonian" }, { id: "fi", name: "Finnish" }, { id: "fr", name: "French" }, { id: "hi", name: "Hindi" },
  { id: "hr", name: "Croatian" }, { id: "hu", name: "Hungarian" }, { id: "id", name: "Indonesian" }, { id: "it", name: "Italian" },
  { id: "ja", name: "Japanese" }, { id: "ko", name: "Korean" }, { id: "lt", name: "Lithuanian" }, { id: "lv", name: "Latvian" },
  { id: "nl", name: "Dutch" }, { id: "pl", name: "Polish" }, { id: "pt", name: "Portuguese" }, { id: "ro", name: "Romanian" },
  { id: "ru", name: "Russian" }, { id: "sk", name: "Slovak" }, { id: "sl", name: "Slovenian" }, { id: "sv", name: "Swedish" },
  { id: "tr", name: "Turkish" }, { id: "uk", name: "Ukrainian" }, { id: "vi", name: "Vietnamese" },
];
export const DEFAULT_SPEECH_LANGUAGE: VoiceLanguage = "en";
const LANGUAGE_IDS = new Set<string>(SPEECH_LANGUAGES.map((language) => language.id));
export function isSpeechLanguage(value: unknown): value is VoiceLanguage {
  return typeof value === "string" && LANGUAGE_IDS.has(value);
}

export function speechLanguageLabel(code: string): string {
  return SPEECH_LANGUAGES.find((language) => language.id === code)?.name ?? code;
}
