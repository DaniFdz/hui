/**
 * Which HUI sessions have voice mode on right now, and the prompt section that tells their agent how to answer when
 * someone is listening rather than reading. Voice mode is tied to the browser's live listen socket (the proxy in
 * `transport.ts`), never persisted: a page that closes or loses its socket turns it off with it. Memory only.
 */

/** The prompt text while voice mode is on (adapted from pi-roam-voice's `worker.ts`, MIT; English, like all prompts). */
export const VOICE_PROMPT = [
  "The person is talking to you by voice: their messages are transcribed speech (expect recognition errors; read them",
  "charitably), and your text replies are read aloud sentence by sentence. Reply in short, plain spoken sentences: no",
  "Markdown, headings, lists, tables, code blocks, URLs or long file paths; say what matters and offer details on",
  "request.",
  "When you are about to use tools, first say in one short sentence what you are about to do: the person cannot see",
  "your screen, and silence while you work is confusing. A direct answer needs no announcement.",
  "Stay responsive: when the person talks over you, your run is stopped. Hand anything that takes more than a few",
  "seconds (coding, commands, research, multi-step work) to a subagent with your subagent tools, if you have them:",
  "give it a complete brief and do not wait for it, say in one sentence what you handed off, and end your turn. Do",
  "quick lookups yourself. When the subagent reports, tell the person the outcome briefly.",
].join(" ");

/** A language code's English name ("German" for "de"), or the tag itself where the runtime has none. */
export function languageName(language: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(language) ?? language;
  } catch {
    return language;
  }
}

/** The section's text: the spoken style, and the language to answer in when one other than English was chosen. */
export function voicePrompt(language: string | undefined): string {
  if (!language) return VOICE_PROMPT;
  const base = language.toLowerCase().split("-")[0];
  if (!base || base === "en") return VOICE_PROMPT;
  const name = languageName(language);
  return `${VOICE_PROMPT} Speak ${name}: reply in ${name}, since your replies are read aloud in ${name}.`;
}

/** Active voice modes: the session's id → the language its voice mode asks the agent to speak (undefined: English). */
const active = new Map<string, string | undefined>();

/** Turns voice mode on or off for `session`; `language` is the operator's chosen spoken-answer language, if any. */
export function setVoiceMode(session: string, on: boolean, language?: string): void {
  if (on) active.set(session, language || undefined);
  else active.delete(session);
}

/** Whether the session has a voice listen socket open. */
export function voiceModeOn(session: string): boolean {
  return active.has(session);
}

/** The prompt section of a session with voice mode on; undefined for every other session. */
export function sessionVoiceSection(session: string): string | undefined {
  if (!active.has(session)) return undefined;
  return voicePrompt(active.get(session));
}

/** Test hook: forget every active voice mode. */
export function resetVoiceModes(): void {
  active.clear();
}
