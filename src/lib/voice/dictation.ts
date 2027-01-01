/**
 * Local dictation: one recording held in memory by the browser and streamed to pi-speech's microphone socket; the
 * final transcripts are collected until the operator stops (a pause inside a long dictation inserts nothing yet) and
 * then the assembled text goes into the composer at the caret. At the same time it implements the small parts of
 * dictation's gesture rules that the controller and its tests share.
 */

/** A press shorter than this is a tap, not a dictation: it is discarded and sends nothing. */
export const SHORT_PRESS_MS = 300;
export const SENDING_REASON = "Dictation is turning your recording into text.";
export const CALL_RUNNING_REASON = "A call is using the microphone.";
export const NOTHING_HEARD = "No speech was heard. Try again.";
export const DICTATION_FAILED = "Dictation failed. Try again.";

export type DictationRecorder = {
  /** Ends the recording, flushes the last utterance and resolves with all it heard. */
  stop(): Promise<string>;
  /** Drops the recording and closes the microphone without resolving text. */
  cancel(): void;
};

export type DictationTarget = {
  text(): string;
  selection(): { start: number; end: number };
  replaceRange(from: number, to: number, insert: string, caret: number): void;
};

/** A transcript as it enters the draft: trimmed, with one leading space when it would otherwise touch a word. */
export function spacedInsertion(text: string, textBeforeCaret: string): string {
  const spoken = text.trim();
  if (!spoken) return "";
  const before = textBeforeCaret.slice(-1);
  return before && !/\s/u.test(before) ? ` ${spoken}` : spoken;
}

/** Puts a transcript where the caret is (replacing a selection), leaving the caret after it. Never sends. */
export function insertDictation(target: DictationTarget, text: string): boolean {
  const { start, end } = target.selection();
  const insert = spacedInsertion(text, target.text().slice(0, start));
  if (!insert) return false;
  target.replaceRange(start, end, insert, start + insert.length);
  return true;
}

