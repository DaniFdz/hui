/**
 * The app's one live call: run by a local ephemeral session on the utility model (`lib/voice/live-call.ts`). The
 * top-level app owns it and renders slices of it; a call outlives navigating away from its conversation (its bar stays
 * in sight). Browser capabilities are injected through the call factory so the rules run under test.
 */
import type { CallView } from "../lib/voice/live-call.ts";

export type CallBot = {
  id: string;
  sessionId: string;
  name: string;
  /** A bot's chat, whose call knows the bot's voice and language; or a plain conversation. */
  kind?: "bot" | "session";
};
export type ActiveCall = { bot: CallBot; state: CallView; minimized: boolean };

/** What a call offers the controller. */
export type CallSession = {
  readonly state: CallView;
  readonly micLevel: number;
  readonly voiceLevel: number;
  onChange(listener: (state: CallView) => void): () => void;
  start(): Promise<void>;
  hangUp(leaving?: boolean): void;
  setMicMuted(muted: boolean): void;
  setSpeakerMuted(muted: boolean): void;
  /** The operator typed this into the conversation: it reaches the live model. */
  say(text: string): boolean;
};

export type VoiceControllerDeps = {
  createCall(bot: CallBot, options: { notice?: string; onNeedsSetup?: (message: string) => void }): CallSession;
  onNeedsSetup?: (message: string) => void;
  now(): number;
  setInterval(callback: () => void, ms: number): () => void;
};

export class VoiceController {
  call: ActiveCall | undefined;
  /** Ticks every second during a call, for its timer. */
  now: number;
  readonly #host: { requestUpdate(): void };
  readonly #deps: VoiceControllerDeps;
  #session: CallSession | undefined;
  #stopTicking: (() => void) | undefined;

  constructor(host: { requestUpdate(): void }, deps: VoiceControllerDeps) {
    this.#host = host;
    this.#deps = deps;
    this.now = deps.now();
  }

  micLevel(): number {
    return this.call ? this.#session?.micLevel ?? 0 : 0;
  }

  voiceLevel(): number {
    return this.call ? this.#session?.voiceLevel ?? 0 : 0;
  }

  /**
   * Calls a bot or a conversation, or brings its call back. One live session at a time: a different target's call is
   * refused (false), unless the caller asks to replace it — the composer's conversation button does, because there is
   * one microphone and the operator pressed it to talk now; the call that replaces it opens with a sentence saying so.
   */
  startCall(bot: CallBot, options: { replace?: boolean } = {}): boolean {
    let ended: string | undefined;
    if (this.call) {
      if (this.call.bot.id !== bot.id || this.call.bot.sessionId !== bot.sessionId) {
        if (!options.replace) return false;
        ended = this.call.bot.name;
        this.#session?.hangUp();
        this.#endCall();
      } else {
        this.call = { ...this.call, minimized: false };
        this.#host.requestUpdate();
        return true;
      }
    }
    const session = this.#deps.createCall(bot, {
      ...(ended ? { notice: `The call with ${ended} ended: there is one live session at a time, and one microphone.` } : {}),
      ...(this.#deps.onNeedsSetup ? { onNeedsSetup: this.#deps.onNeedsSetup } : {}),
    });
    this.#session = session;
    this.call = { bot, state: session.state, minimized: false };
    session.onChange((state) => {
      if (this.#session !== session || !this.call) return;
      // Hanging up returns to the chat at once; a failure stays on screen until it is read.
      if (state.phase === "ended") this.#endCall();
      else {
        this.call = { ...this.call, state };
        this.#host.requestUpdate();
      }
    });
    this.now = this.#deps.now();
    this.#stopTicking = this.#deps.setInterval(() => {
      this.now = this.#deps.now();
      this.#host.requestUpdate();
    }, 1_000);
    void session.start();
    this.#host.requestUpdate();
    return true;
  }

  hangUp(): void {
    if (this.#session && this.call?.state.phase !== "failed") this.#session.hangUp();
    else this.#endCall();
  }

  toggleMic(): void {
    if (this.call) this.#session?.setMicMuted(!this.call.state.micMuted);
  }

  toggleSpeaker(): void {
    if (this.call) this.#session?.setSpeakerMuted(!this.call.state.speakerMuted);
  }

  /** The composer's typed words, on their way to the live model: false when no call can hear them. */
  say(text: string): boolean {
    return this.#session?.say(text) ?? false;
  }

  minimize(): void {
    if (!this.call) return;
    this.call = { ...this.call, minimized: true };
    this.#host.requestUpdate();
  }

  expand(): void {
    if (!this.call) return;
    this.call = { ...this.call, minimized: false };
    this.#host.requestUpdate();
  }

  /** Leaves a call that failed. */
  closeCall(): void {
    this.#endCall();
  }

  dispose(): void {
    this.#session?.hangUp(true);
    this.#endCall();
  }

  #endCall(): void {
    this.#session = undefined;
    this.call = undefined;
    this.#stopTicking?.();
    this.#stopTicking = undefined;
    this.#host.requestUpdate();
  }
}
