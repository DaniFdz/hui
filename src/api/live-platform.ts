/**
 * Browser capabilities of a local live call: the gateway start and event socket, pi-speech's microphone stream, WAV
 * synthesis per sentence, and the ringback tone while the gateway writes the handoff note. No other dependencies;
 * `live-call.ts` owns the call's state and audio pipeline.
 */
import { startLive, openLiveSocket, type LiveClientMessage } from "./live.ts";
import { speakVoice } from "./voice.ts";
import { SpeechMic, type SpeechMicOptions } from "./speech-mic.ts";
import type { LiveCallPlatform, LiveSocket, LiveSocketHandlers } from "../lib/voice/live-call.ts";

/** The ringback while a call is placed: 425 Hz, 1.5 s on and 3 s off. */
export const RINGBACK = { hz: 425, onMs: 1_500, offMs: 3_000, gain: 0.06 } as const;

export function localLiveCallPlatform(sessionId: string): LiveCallPlatform {
  return {
    start: () => startLive(sessionId),
    connect(path: string, handlers: LiveSocketHandlers): LiveSocket {
      const socket = openLiveSocket(path);
      let closed = false;
      socket.onopen = () => handlers.onOpen?.();
      socket.onmessage = (event) => handlers.onMessage(event.data);
      socket.onclose = (event) => { if (!closed) { closed = true; handlers.onClose(event.reason || undefined); } };
      socket.onerror = () => { /* close follows */ };
      return {
        send: (message: LiveClientMessage) => {
          if (socket.readyState !== WebSocket.OPEN) return false;
          socket.send(JSON.stringify(message));
          return true;
        },
        close: () => {
          closed = true;
          try { socket.close(1000); } catch { /* already closed */ }
        },
      };
    },
    async listen(options: SpeechMicOptions): Promise<SpeechMic> {
      const mic = new SpeechMic();
      await mic.start(options);
      return mic;
    },
    speak(text, preferences, signal) {
      return speakVoice(text, {
        voice: preferences.voice,
        language: preferences.language,
        speed: preferences.speed,
        signal,
      });
    },
    ring(): () => void {
      let context: AudioContext | undefined;
      try {
        context = new AudioContext();
        void context.resume().catch(() => undefined);
        const gain = context.createGain();
        gain.gain.value = 0;
        gain.connect(context.destination);
        const oscillator = context.createOscillator();
        oscillator.type = "sine";
        oscillator.frequency.value = RINGBACK.hz;
        oscillator.connect(gain);
        oscillator.start();
        const burst = () => {
          if (!context) return;
          const now = context.currentTime;
          gain.gain.cancelScheduledValues(now);
          gain.gain.setValueAtTime(0, now);
          gain.gain.linearRampToValueAtTime(RINGBACK.gain, now + 0.02);
          gain.gain.setValueAtTime(RINGBACK.gain, now + RINGBACK.onMs / 1000);
          gain.gain.linearRampToValueAtTime(0, now + RINGBACK.onMs / 1000 + 0.05);
        };
        burst();
        const timer = setInterval(burst, RINGBACK.onMs + RINGBACK.offMs);
        let stopped = false;
        return () => {
          if (stopped) return;
          stopped = true;
          clearInterval(timer);
          try {
            gain.gain.cancelScheduledValues(context!.currentTime);
            gain.gain.setValueAtTime(0, context!.currentTime);
            oscillator.stop();
          } catch { /* already stopped */ }
          oscillator.disconnect();
          gain.disconnect();
          const closing = context;
          context = undefined;
          if (closing && closing.state !== "closed") void closing.close().catch(() => undefined);
        };
      } catch (error) {
        void context?.close().catch(() => undefined);
        void error;
        return () => undefined;
      }
    },
    now: () => Date.now(),
  };
}
