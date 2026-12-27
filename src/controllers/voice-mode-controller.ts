/**
 * `VoiceModeController` owns voice mode for this app's open conversation: one `VoiceEngine` bound to the selected
 * session (started by the microphone beside Send, stopped when the session changes or the app disconnects), the
 * requests that send its utterances and stop a run, and the `HomeProps["voice"]` the composer renders. The speech
 * service itself is the gateway's (`api/voice.ts`); this holds only this page's microphone and playback.
 */
import type { ReactiveController, ReactiveControllerHost } from "lit";
import type { SessionView, TranscriptItem } from "../api/sessions.ts";
import { openVoiceSocket, speakVoice, voiceListenTicket } from "../api/voice.ts";
import type { Settings } from "../lib/settings/settings.ts";
import { VoiceEngine } from "../lib/voice-mode/engine.ts";
import type { VoiceModeProps } from "../views/home.ts";

export type VoiceModeDeps = {
  host: ReactiveControllerHost;
  session: () => SessionView | undefined;
  /** Whether this conversation's stream is live (not a saved copy or reconnecting). */
  live: () => boolean;
  transcript: () => readonly TranscriptItem[];
  streaming: () => boolean;
  /** The session is working on a run now (streaming, or its status is not idle). */
  busy: () => boolean;
  settings: () => Settings["voice"];
  /** Sends an utterance as the operator's message, stopping a busy run first; false when it could not be sent. */
  sendUtterance: (text: string) => Promise<boolean>;
  /** Stops the open conversation's run, resolving once it settled (or after giving up waiting). */
  stopRun: () => Promise<void>;
  /** Playback and microphone loudness for the orb (0..1), called as it changes rather than rendered. */
  onLevel: (level: number) => void;
  onOpenVoiceSettings: () => void;
};

export class VoiceModeController implements ReactiveController {
  readonly #deps: VoiceModeDeps;
  readonly #engine: VoiceEngine;
  #sessionId: string | undefined;
  #transcript: readonly TranscriptItem[] | undefined;
  #streaming = false;
  #busy = false;

  constructor(deps: VoiceModeDeps) {
    this.#deps = deps;
    deps.host.addController(this);
    this.#engine = new VoiceEngine({
      sessionId: () => this.#deps.session()?.id,
      settings: () => this.#deps.settings(),
      listenPath: (pause, language) => {
        const id = this.#deps.session()?.id;
        if (!id) return Promise.reject(new Error("Open a conversation first."));
        return voiceListenTicket(id, pause, language);
      },
      openSocket: openVoiceSocket,
      speak: (text, preferences, signal) => speakVoice(text, {
        ...(preferences.voice ? { voice: preferences.voice } : {}),
        speed: preferences.speed,
        ...(preferences.language ? { language: preferences.language } : {}),
        signal,
      }),
      stopRun: () => this.#deps.stopRun(),
      busy: () => this.#deps.busy(),
      sendUtterance: (text) => this.#deps.sendUtterance(text),
      said: () => {
        const answers = this.#deps.transcript().filter((item) => item.kind === "message" && item.role === "assistant");
        return answers.slice(-2).map((item) => (item.kind === "message" ? item.text : ""));
      },
      // Deferred past the current render: `sync()` runs from Lit's `updated` hook, where requesting an update again
      // synchronously is the warned "scheduled after an update completed" path.
      onChange: () => { queueMicrotask(() => this.#deps.host.requestUpdate()); },
      onLevel: (level) => this.#deps.onLevel(level),
    });
  }

  hostDisconnected(): void {
    this.#engine.stop();
  }

  /** Follows the open conversation; also ends voice mode when another session is shown. */
  sync(): void {
    const id = this.#deps.session()?.id;
    if (id !== this.#sessionId) {
      if (this.#engine.running) this.#engine.stop();
      this.#sessionId = id;
      this.#transcript = undefined;
    }
    const transcript = this.#deps.transcript();
    const streaming = this.#deps.streaming();
    const busy = this.#deps.busy();
    if (transcript === this.#transcript && streaming === this.#streaming && busy === this.#busy) return;
    this.#transcript = transcript;
    this.#streaming = streaming;
    this.#busy = busy;
    if (this.#engine.running) this.#engine.sync(transcript, streaming);
  }

  /** The microphone, orb and mute controls: turns voice mode on, stops reading, or turns it off. */
  toggle = (): void => {
    this.sync();
    if (this.#engine.running) {
      if (this.#engine.reading) this.#engine.interrupt();
      else this.#engine.stop();
      return;
    }
    this.#engine.unblock();
    void this.#engine.start(this.#deps.transcript(), this.#deps.streaming());
  };

  mute = (): void => {
    this.#engine.toggleMute();
  };

  openSettings = (): void => {
    this.#deps.onOpenVoiceSettings();
  };

  /** A tap anywhere may unlock audio the browser held back after a locked screen or a tab switch. */
  tap = (): void => {
    if (this.#engine.running) this.#engine.unblock();
  };

  /** The orb's loudness (0..1), for the element's `--voice-level` style after a re-render. */
  level(): number {
    return this.#engine.level;
  }

  /** What the composer renders; `available` hides the microphone when voice mode cannot run in this conversation. */
  props(): VoiceModeProps {
    const session = this.#deps.session();
    return {
      available: Boolean(session && this.#deps.live() && !session.worker),
      running: this.#engine.running,
      phase: this.#engine.phase,
      heard: this.#engine.heard,
      error: this.#engine.error,
      muted: this.#engine.muted,
      saying: this.#engine.saying,
      reading: this.#engine.reading,
      onToggle: this.toggle,
      onMute: this.mute,
      onOpenSettings: this.openSettings,
    };
  }
}
