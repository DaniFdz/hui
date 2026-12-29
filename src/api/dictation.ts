/**
 * Browser dictation over pi-speech: opens the microphone through the gateway's single-use listen socket, collects
 * final transcripts while the operator holds the Dictate button and flushes the last utterance on stop.
 */
import { SpeechMic, type SpeechEvent } from "./speech-mic.ts";
import type { DictationRecorder } from "../lib/voice/dictation.ts";

/** Opens the browser microphone through pi-speech and collects its final transcripts until stopped. */
export async function openBrowserDictation(options: { silence?: number } = {}): Promise<DictationRecorder> {
  const finals: string[] = [];
  let pending = false;
  let closed = false;
  let settle: (() => void) | undefined;
  const wake = () => { settle?.(); settle = undefined; };
  const mic = new SpeechMic();
  const onEvent = (event: SpeechEvent) => {
    if (event.type === "speech_start") pending = true;
    else if (event.type === "final") {
      const text = typeof event.text === "string" ? event.text.trim() : "";
      if (text) finals.push(text);
      pending = false;
      wake();
    }
  };
  await mic.start({
    silence: options.silence ?? 0.8,
    onEvent,
    onFrame: ({ pcm, send }) => send(pcm),
    onClosed: () => { closed = true; wake(); },
  });
  const waitForFinal = (ms: number): Promise<void> => new Promise((resolve) => {
    if (!pending || closed) { resolve(); return; }
    const timer = setTimeout(() => { settle = undefined; resolve(); }, ms);
    settle = () => { clearTimeout(timer); resolve(); };
  });
  return {
    async stop() {
      if (closed) return finals.join(" ").trim();
      mic.sendSilence(1_200);
      if (pending) await waitForFinal(2_500);
      closed = true;
      mic.close();
      return finals.join(" ").trim();
    },
    cancel() {
      closed = true;
      settle = undefined;
      mic.close();
    },
  };
}
