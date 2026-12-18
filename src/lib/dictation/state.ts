/**
 * The rules of dictation, pure so tests feed them plain values: which recording format to ask the browser for, which
 * ones the gateway accepts, how long and how large a recording may be, when the microphone button can be used and
 * the sentence it shows when it cannot, and how a transcript enters the draft. The recorder, the controller and the
 * composer's view own everything that touches the browser.
 */
import { microphoneErrorMessage } from "../voice/voice.ts";

/** A press shorter than this is a tap, not a dictation: it is discarded and sends nothing. */
export const SHORT_PRESS_MS = 300;
/** A recording stops itself here, which is about what the size cap holds of Opus. */
export const MAX_DURATION_MS = 120_000;
/** The most audio the gateway accepts, decoded: its own cap (`MAX_AUDIO_BYTES` in server/transcriptions/service.ts). */
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
/** A recording stops itself with this much room left, so the chunk in flight cannot push it past the cap. */
export const AUTO_STOP_BYTES = MAX_AUDIO_BYTES - 128 * 1024;

/** What to ask the browser to record, best first: Chrome and Firefox, then Safari, then the rest. */
export const PREFERRED_MIME_TYPES: readonly string[] = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"];
/** The audio types the gateway accepts (`AUDIO_MIME_TYPES` in server/transcriptions/service.ts). */
export const ALLOWED_MIME_TYPES: ReadonlySet<string> = new Set(["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg", "audio/wav"]);

/** The first preferred type the browser can record; undefined leaves the choice to the browser. */
export function preferredMimeType(isTypeSupported?: (type: string) => boolean): string | undefined {
  if (!isTypeSupported) return undefined;
  return PREFERRED_MIME_TYPES.find((type) => {
    try { return isTypeSupported(type); } catch { return false; }
  });
}

/** `audio/webm;codecs=opus` → `audio/webm`: the type a request names. */
export function audioMimeType(mimeType: string): string {
  return (mimeType.split(";")[0] ?? "").trim().toLowerCase();
}

export function isAllowedAudioMime(mimeType: string): boolean {
  return ALLOWED_MIME_TYPES.has(audioMimeType(mimeType));
}

/** What the microphone button needs to know to be used. */
export type DictationAvailabilityInput = {
  /** Whether this browser has `MediaRecorder` and a microphone to open. */
  supported: boolean;
  /** Why the page cannot have a microphone at all (`microphoneContext`); used only for the sentence. */
  context: { secure: boolean; desktop: boolean };
  /** The gateway's answer, `"loading"` while it is unread, or `"failed"` when it could not be read. */
  status: { available: boolean; reason: string | null } | "loading" | "failed";
  /** A call holds the microphone. */
  callRunning: boolean;
  /** A recording is being turned into text. */
  sending: boolean;
};

export type DictationAvailability = { available: true } | { available: false; reason: string };

export const CALL_RUNNING_REASON = "A call is using the microphone.";
export const SENDING_REASON = "Dictation is turning your recording into text.";
export const NO_RECORDER_REASON = "This browser cannot record audio.";
export const STATUS_LOADING_REASON = "Checking whether dictation is available.";
export const STATUS_FAILED_REASON = "HUI could not check whether dictation is available.";
export const UNAVAILABLE_REASON = "Dictation is not available.";

/** Whether the button works, and when it does not, the sentence its tooltip shows. */
export function dictationAvailability(input: DictationAvailabilityInput): DictationAvailability {
  if (!input.supported) {
    // A page that may not have a microphone says why in the words a call uses; any other browser just lacks a recorder.
    const page = !input.context.secure || input.context.desktop ? microphoneErrorMessage(undefined, input.context) : NO_RECORDER_REASON;
    return { available: false, reason: page };
  }
  if (input.status === "loading") return { available: false, reason: STATUS_LOADING_REASON };
  if (input.status === "failed") return { available: false, reason: STATUS_FAILED_REASON };
  if (!input.status.available) return { available: false, reason: input.status.reason?.trim() || UNAVAILABLE_REASON };
  if (input.callRunning) return { available: false, reason: CALL_RUNNING_REASON };
  if (input.sending) return { available: false, reason: SENDING_REASON };
  return { available: true };
}

/** A transcript as it enters the draft: trimmed, with one leading space when it would otherwise touch a word. */
export function spacedInsertion(text: string, textBeforeCaret: string): string {
  const spoken = text.trim();
  if (!spoken) return "";
  const before = textBeforeCaret.slice(-1);
  return before && !/\s/u.test(before) ? ` ${spoken}` : spoken;
}

/** The part of the composer's editor the insertion needs: `ComposerControl` satisfies it. */
export type DictationTarget = {
  text(): string;
  selection(): { start: number; end: number };
  replaceRange(from: number, to: number, insert: string, caret: number): void;
};

/** Puts a transcript where the caret is (replacing a selection), leaving the caret after it. Never sends. */
export function insertDictation(target: DictationTarget, text: string): boolean {
  const { start, end } = target.selection();
  const insert = spacedInsertion(text, target.text().slice(0, start));
  if (!insert) return false;
  target.replaceRange(start, end, insert, start + insert.length);
  return true;
}
