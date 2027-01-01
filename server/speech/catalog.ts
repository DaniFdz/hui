/**
 * The fixed catalog of HUI's local pi-speech server (Supertonic 3 voices and the languages it speaks): the ids and
 * codes bot voice settings, the doctor's migration and the settings schema share. The browser keeps its own copy in
 * `src/lib/voice/catalog.ts`; the live catalog comes from `GET /__hui/voice` when the service is ready.
 */
export const SUPERTONIC_VOICES = [
  "supertonic-F1", "supertonic-F2", "supertonic-F3", "supertonic-F4", "supertonic-F5",
  "supertonic-M1", "supertonic-M2", "supertonic-M3", "supertonic-M4", "supertonic-M5",
] as const;
export type SupertonicVoice = (typeof SUPERTONIC_VOICES)[number];

export const SPEECH_LANGUAGE_CODES = [
  "en", "ar", "bg", "cs", "da", "de", "el", "es", "et", "fi", "fr", "hi", "hr", "hu", "id", "it", "ja", "ko", "lt", "lv",
  "nl", "pl", "pt", "ro", "ru", "sk", "sl", "sv", "tr", "uk", "vi",
] as const;
export type SpeechLanguage = (typeof SPEECH_LANGUAGE_CODES)[number];

const LANGUAGES = new Set<string>(SPEECH_LANGUAGE_CODES);

export function supertonicVoice(value: unknown): SupertonicVoice | undefined {
  if (typeof value !== "string") return undefined;
  const clean = value.trim().toLowerCase();
  return SUPERTONIC_VOICES.find((voice) => voice.toLowerCase() === clean);
}

export function isSupertonicVoice(value: unknown): value is SupertonicVoice {
  return supertonicVoice(value) === value;
}

export function isSpeechLanguage(value: unknown): value is SpeechLanguage {
  return typeof value === "string" && LANGUAGES.has(value);
}

export function supertonicVoiceName(voice: SupertonicVoice): string {
  return `${voice.includes("-M") ? "Male" : "Female"} ${voice.slice(voice.lastIndexOf("-") + 2)}`;
}
