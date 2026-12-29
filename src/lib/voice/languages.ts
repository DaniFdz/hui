/** The language a bot speaks on live calls, the browser's copy of server/bots/voice-languages.ts. */
import type { VoiceLanguage } from "../../api/schema/bots.ts";

export const VOICE_LANGUAGES = {
  en: "english", ar: "arabic", bg: "bulgarian", cs: "czech", da: "danish", de: "german", el: "greek", es: "spanish",
  et: "estonian", fi: "finnish", fr: "french", hi: "hindi", hr: "croatian", hu: "hungarian", id: "indonesian",
  it: "italian", ja: "japanese", ko: "korean", lt: "lithuanian", lv: "latvian", nl: "dutch", pl: "polish",
  pt: "portuguese", ro: "romanian", ru: "russian", sk: "slovak", sl: "slovenian", sv: "swedish", tr: "turkish",
  uk: "ukrainian", vi: "vietnamese",
} as const satisfies Record<VoiceLanguage, string>;

const LANGUAGE_CODES: ReadonlySet<string> = new Set(Object.keys(VOICE_LANGUAGES));

/** One of Whisper's language codes (trimmed, in any case); undefined for anything else, a name included. */
export function voiceLanguage(value: unknown): VoiceLanguage | undefined {
  if (typeof value !== "string") return undefined;
  const code = value.trim().toLowerCase();
  return LANGUAGE_CODES.has(code) ? code as VoiceLanguage : undefined;
}

/** The language's name, capitalized: `German`. */
export function whisperLanguageName(code: VoiceLanguage): string {
  return VOICE_LANGUAGES[code].replace(/(^|\s)\p{Ll}/gu, (initial) => initial.toUpperCase());
}

/** What names languages: the platform's `Intl.DisplayNames`, or a stand-in under test. */
export type LanguageNames = { of(code: string): string | undefined };

let englishNames: LanguageNames | null | undefined;

function platformNames(): LanguageNames | null {
  if (englishNames === undefined) {
    try {
      englishNames = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
    } catch {
      englishNames = null;
    }
  }
  return englishNames;
}

/** The language's English name (HUI's UI language): the platform's, else Whisper's. */
export function voiceLanguageName(code: VoiceLanguage, names: LanguageNames | null = platformNames()): string {
  let name: string | undefined;
  try {
    name = names?.of(code);
  } catch {
    name = undefined;
  }
  return name || whisperLanguageName(code);
}
