/**
 * Browser dictation over pi-speech: opens the microphone through the gateway's single-use listen socket (the room
 * side, so provisional interim text arrives while the operator still speaks), collects final transcripts and flushes
 * the last utterance on stop. `onPreview` receives finalized utterances plus the current interim, or no callback when
 * the caller only needs the final text.
 */
import { SpeechMic, type SpeechEvent } from "./speech-mic.ts";
import type { DictationRecorder } from "../lib/voice/dictation.ts";

/** Opens the browser microphone through pi-speech and collects its final transcripts until stopped. */
export async function openBrowserDictation(options: { silence?: number; onPreview?: (text: string) => void } = {}): Promise<DictationRecorder> {
  const finals: string[] = [];
  let interim = "";
  let pending = false;
  let closed = false;
  let settle: (() => void) | undefined;
  const wake = () => { settle?.(); settle = undefined; };
  const preview = () => {
    const parts = [...finals];
    if (interim) parts.push(interim);
    options.onPreview?.(parts.join(" ").trim());
  };
  const mic = new SpeechMic();
  const onEvent = (event: SpeechEvent) => {
    if (event.type === "speech_start") pending = true;
    else if (event.type === "interim") {
      interim = typeof event.text === "string" ? event.text.trim() : "";
      preview();
    } else if (event.type === "final") {
      const text = typeof event.text === "string" ? event.text.trim() : "";
      if (text) finals.push(text);
      interim = "";
      pending = false;
      preview();
      wake();
    }
  };
  await mic.start({
    silence: options.silence ?? 0.8,
    interim: true,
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
