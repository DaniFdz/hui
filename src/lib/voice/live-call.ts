/**
 * A local live call: pi-speech hears the microphone and speaks the utility model's answers, while the ephemeral live
 * session on the gateway answers from a handoff note and falls back to the conversation through its one tool. The
 * browser owns the microphone, the listen socket, sentence synthesis through `/__hui/voice/speak`, playback and the
 * barge-in detector; the gateway owns the model turns and fallback questions. The call view state (`CallView`) is
 * shaped for the existing shell, bot face, captions and controls.
 */
import type { LiveClientMessage, LiveServerEvent } from "../../api/live.ts";
import { BargeInDetector, bargeInPhase, isEcho, meaningful } from "./barge-in.ts";
import { microphoneError } from "./engine-error.ts";
import { SpeechPlayback } from "./playback.ts";
import { isStopCommand, SpeechChunker } from "./speech-text.ts";
import type { SpeechEvent, SpeechMic, SpeechMicOptions } from "../../api/speech-mic.ts";
import { supertonicVoiceLabel } from "./catalog.ts";

export type CallPhase = "connecting" | "listening" | "hearing" | "thinking" | "speaking" | "ended" | "failed";

/** What the call view, its minimized bar and the bot's face read of a call. */
export type CallView = {
  phase: CallPhase;
  startedAt: number;
  endedAt?: number;
  micMuted: boolean;
  speakerMuted: boolean;
  you: string;
  bot: string;
  voice?: string;
  /** The sentence being spoken now (for captions/tests and the demo recorder). */
  saying?: string;
  tool?: string;
  delegating: number;
  notice?: string;
  error?: string;
  turn: number;
  pauseMs?: number;
  pauses: number[];
};

/** The call's status line, in its view and its bar. */
export function callStatusLabel(state: Pick<CallView, "phase" | "micMuted" | "tool" | "delegating">, summarizing = false, botName = ""): string {
  switch (state.phase) {
    case "connecting": return "Connecting…";
    case "listening": return state.micMuted ? "Microphone muted" : "Listening";
    case "hearing": return "Hearing you…";
    case "thinking":
      if (summarizing) return "Summarizing memory…";
      if (state.tool) return `Using ${state.tool}…`;
      return state.delegating > 0 ? `Asking ${botName || "the conversation"}…` : "Thinking…";
    case "speaking": return "Speaking";
    case "ended": return "Call ended";
    case "failed": return "Call failed";
  }
}

/** The newest thing said on the call, for its strip: the operator's words while the call hears them, the bot's
 * otherwise, each falling back to the other while one side has said nothing yet. */
export function newestCaption(state: Pick<CallView, "phase" | "you" | "bot">): { speaker: "you" | "bot"; text: string } | undefined {
  const you = state.you.trim();
  const bot = state.bot.trim();
  if (state.phase === "hearing" && you) return { speaker: "you", text: you };
  if (bot) return { speaker: "bot", text: bot };
  return you ? { speaker: "you", text: you } : undefined;
}

/** One live socket from the browser to the gateway. */
export type LiveSocket = {
  send(message: LiveClientMessage): boolean;
  close(): void;
};

export type LiveSocketHandlers = {
  onOpen?: () => void;
  onMessage(raw: unknown): void;
  onClose(reason?: string): void;
};

/**
 * The browser capabilities a live call needs: the gateway start, its event socket, a pi-speech microphone stream, WAV
 * synthesis, the ringback tone and the call's own clock. Injected so the call runs under test where it can.
 */
export type LiveCallPlatform = {
  start(): Promise<{ callId: string; path: string; name: string; voice: string; language: string; speed: number; pause: number }>;
  connect(path: string, handlers: LiveSocketHandlers): LiveSocket;
  listen(options: SpeechMicOptions): Promise<SpeechMic>;
  speak(text: string, preferences: { voice: string; language: string; speed: number }, signal: AbortSignal): Promise<ArrayBuffer>;
  ring(): () => void;
  now(): number;
};

export type LiveCallOptions = {
  botName: string;
  notice?: string;
  onNeedsSetup?: (message: string) => void;
};

const PAUSE_SAMPLES = 20;
const CANDIDATE_MS = 1500;
const MAX_SENTENCE = 2_000;

export class LiveCall {
  readonly #platform: LiveCallPlatform;
  readonly #options: LiveCallOptions;
  readonly #listeners = new Set<(state: CallView) => void>();
  readonly #playback: SpeechPlayback;
  readonly #detector = new BargeInDetector(16000);
  #state: CallView;
  #mic: SpeechMic | undefined;
  #socket: LiveSocket | undefined;
  #ring: (() => void) | undefined;
  #prefs: { voice: string; language: string; speed: number; pause: number } | undefined;
  #started = false;
  #closed = false;
  #ending = false;
  #connected = false;
  #thinking = false;
  #micActive = false;
  #micLevel = 0;
  #voiceLevel = 0;
  #turnId: string | undefined;
  #turnText = "";
  #turnSpoken: string[] = [];
  #chunker: SpeechChunker | undefined;
  #generation = 0;
  #pendingSpeech = 0;
  #speakChain: Promise<void> = Promise.resolve();
  readonly #inflight = new Set<AbortController>();
  #lastUserAt: number | undefined;
  #ignoreMicUntil = 0;
  #candidate = false;
  #candidateUntil = 0;

  constructor(platform: LiveCallPlatform, options: LiveCallOptions) {
    this.#platform = platform;
    this.#options = options;
    this.#state = {
      phase: "connecting", startedAt: platform.now(), micMuted: false, speakerMuted: false,
      you: "", bot: "", delegating: 0, turn: 0, pauses: [], ...(options.notice ? { notice: options.notice } : {}),
    };
    this.#playback = new SpeechPlayback({
      log: () => undefined,
      setMicInputBlockedUntil: (time) => { this.#ignoreMicUntil = time; },
      onSpeakingChange: (speaking) => {
        if (speaking && this.#lastUserAt !== undefined) {
          const pause = Math.max(0, Math.round(this.#platform.now() - this.#lastUserAt));
          this.#lastUserAt = undefined;
          this.#state.pauseMs = pause;
          this.#state.pauses = [...this.#state.pauses, pause].slice(-PAUSE_SAMPLES);
        }
        if (speaking) this.#thinking = false;
        else { this.#state.saying = ""; }
        this.#updatePhase();
        this.#emit();
      },
      onPlaybackAudio: (samples, sampleRate) => this.#detector.handlePlaybackAudio(samples, sampleRate),
      onLevel: (level) => { this.#voiceLevel = level; },
      onSentenceStart: (label) => { if (label) { this.#turnSpoken.push(label); this.#state.saying = label; this.#emit(); } },
      onSentenceEnd: () => undefined,
      onContextState: (context) => {
        if (context.state !== "running") void context.resume().catch(() => undefined);
      },
    });
  }

  get state(): CallView { return { ...this.#state, pauses: [...this.#state.pauses] }; }
  get micLevel(): number { return this.#state.micMuted || this.#state.phase === "ended" || this.#state.phase === "failed" ? 0 : this.#micLevel; }
  get voiceLevel(): number { return this.#state.speakerMuted || this.#state.phase === "ended" || this.#state.phase === "failed" ? 0 : this.#voiceLevel; }
  get connected(): boolean { return this.#connected; }

  onChange(listener: (state: CallView) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #emit(): void { const state = this.state; for (const listener of this.#listeners) listener(state); }

  #updatePhase(): void {
    if (this.#closed) return;
    if (this.#state.phase === "ended" || this.#state.phase === "failed") return;
    let phase: CallPhase;
    if (!this.#connected) phase = "connecting";
    else if (this.#playback.speaking && !this.#state.speakerMuted) phase = "speaking";
    else if (this.#micActive && !this.#state.micMuted) phase = "hearing";
    else if (this.#state.delegating > 0 || this.#thinking || this.#pendingSpeech > 0) phase = "thinking";
    else phase = "listening";
    if (this.#state.phase !== phase) this.#state.phase = phase;
  }

  async start(): Promise<void> {
    if (this.#started) return;
    this.#started = true;
    this.#state.startedAt = this.#platform.now();
    this.#state.phase = "connecting";
    // The ringback begins in the click that placed the call: the browser only lets audio start there.
    try { this.#ring = this.#platform.ring(); } catch { this.#ring = undefined; }
    try {
      const started = await this.#platform.start();
      if (this.#closed) return;
      this.#prefs = { voice: started.voice, language: started.language, speed: started.speed, pause: started.pause };
      this.#state.voice = supertonicVoiceLabel(started.voice);
      await this.#openMicrophone();
      if (this.#closed) return;
      this.#socket = this.#platform.connect(started.path, {
        onMessage: (raw) => this.#onServerEvent(raw),
        onClose: (reason) => this.#onSocketClose(reason),
      });
    } catch (error) {
      if (this.#closed) return;
      const code = error && typeof error === "object" && "body" in error ? ((error as { body?: { code?: unknown } }).body?.code) : undefined;
      const message = error instanceof Error && error.message ? error.message : "The live call could not start.";
      if (code === "not_ready" && this.#options.onNeedsSetup) {
        this.#stopAudio();
        this.#state.phase = "ended";
        this.#state.endedAt = this.#platform.now();
        this.#closed = true;
        this.#emit();
        this.#options.onNeedsSetup(message);
        return;
      }
      this.#fail(message);
    }
  }

  async #openMicrophone(): Promise<void> {
    const pause = this.#prefs?.pause ?? 0.8;
    try {
      this.#mic = await this.#platform.listen({
        silence: pause,
        onEvent: (event) => this.#onSpeechEvent(event),
        onFrame: (frame) => this.#onMicFrame(frame),
        onClosed: (reason) => { if (!this.#closed && !this.#ending) this.#fail(reason || "The speech service disconnected."); },
        onError: (message) => { if (!this.#closed) this.#state.notice = message; this.#emit(); },
      });
    } catch (error) {
      const name = error instanceof Error || error instanceof DOMException ? error.name : "";
      throw new Error(["NotAllowedError", "SecurityError", "NotFoundError", "NotReadableError", "OverconstrainedError"].includes(name) ? microphoneError(error) : error instanceof Error ? error.message : String(error));
    }
  }

  /** Sends one typed line to the live model; false when the live socket is not up yet. */
  say(text: string): boolean {
    const said = text.trim();
    if (!said || !this.#socket || this.#state.phase === "ended" || this.#state.phase === "failed") return false;
    if (this.#isSpeakingOrThinking()) this.#interruptReply();
    this.#state.you = said.slice(0, 4_000);
    this.#state.turn += 1;
    this.#lastUserAt = this.#platform.now();
    this.#thinking = true;
    this.#markUserSpoke();
    const sent = this.#socket.send({ type: "input", text: said });
    this.#updatePhase();
    this.#emit();
    return sent;
  }

  hangUp(leaving = false): void {
    if (this.#closed) return;
    this.#ending = true;
    if (!leaving) {
      try { this.#socket?.send({ type: "hangup" }); } catch { /* already gone */ }
    }
    this.#finish("ended");
  }

  setMicMuted(muted: boolean): void {
    if (this.#state.micMuted === muted) return;
    this.#state.micMuted = muted;
    if (muted) {
      this.#micLevel = 0;
      this.#micActive = false;
      this.#candidate = false;
      this.#detector.resetStreaming();
    }
    this.#updatePhase();
    this.#emit();
  }

  setSpeakerMuted(muted: boolean): void {
    if (this.#state.speakerMuted === muted) return;
    this.#state.speakerMuted = muted;
    if (muted) this.#voiceLevel = 0;
    this.#playback.setMuted(muted);
    this.#updatePhase();
    this.#emit();
  }

  #isSpeakingOrThinking(): boolean {
    return this.#playback.speaking || this.#pendingSpeech > 0 || this.#thinking || this.#state.delegating > 0;
  }

  #markUserSpoke(): void {
    this.#micActive = false;
    this.#micActive = false;
    this.#detector.resetStreaming();
    this.#candidate = false;
  }

  #onMicFrame(frame: { input: Float32Array; sampleRate: number; pcm: Int16Array; send(chunk: Int16Array): void; reset(): void }): void {
    if (this.#closed || this.#state.phase === "failed" || this.#state.phase === "ended") return;
    const energy = frame.input.reduce((sum, sample) => sum + sample * sample, 0) / Math.max(1, frame.input.length);
    const rms = Math.sqrt(energy);
    this.#micLevel = this.#state.micMuted ? 0 : Math.max(0, Math.min(1, rms * 8));
    if (this.#state.micMuted) return;
    if (!this.#socket || !this.#connected) {
      // Do not stream before the call is ready; pi-speech is not listening for this call yet.
      if (!this.#socket) return;
    }
    const input = frame.input;
    const sampleRate = frame.sampleRate;
    const pcm = frame.pcm;
    const playing = this.#playback.speaking;
    const phase = bargeInPhase({ hearing: this.#micActive || this.#detector.isStreaming(), playing });
    const barge = this.#detector.observeMic(input, sampleRate, pcm, phase, playing);
    if (this.#candidate && this.#platform.now() > this.#candidateUntil) {
      this.#candidate = false;
      this.#detector.resetStreaming();
      frame.reset();
    }
    if (barge.triggered) {
      this.#candidate = true;
      this.#candidateUntil = this.#platform.now() + CANDIDATE_MS;
      this.#ignoreMicUntil = 0;
      const preroll = barge.preroll ?? new Int16Array(0);
      for (let at = 0; at < preroll.length; at += 8000) frame.send(preroll.slice(at, Math.min(preroll.length, at + 8000)));
      return;
    }
    if (this.#detector.isStreaming() || (this.#platform.now() >= this.#ignoreMicUntil && this.#detector.shouldStreamMicNormally(phase))) {
      frame.send(pcm);
    }
  }

  #onSpeechEvent(event: SpeechEvent): void {
    if (this.#closed) return;
    if (event.type === "speech_start") {
      this.#micActive = true;
      this.#updatePhase();
      this.#emit();
    } else if (event.type === "speech_end") {
      this.#micActive = false;
      this.#updatePhase();
      this.#emit();
    } else if (event.type === "final") {
      const text = typeof event.text === "string" ? event.text.trim() : "";
      this.#micActive = false;
      if (text) this.#onUserUtterance(text);
      else { this.#updatePhase(); this.#emit(); }
    } else if (event.type === "error" && typeof event.message === "string") {
      this.#state.notice = event.message;
      this.#emit();
    }
  }

  #onUserUtterance(text: string): void {
    if (!meaningful(text)) { this.#updatePhase(); this.#emit(); return; }
    if (isEcho(text, this.#turnSpoken)) { this.#updatePhase(); this.#emit(); return; }
    const speaking = this.#isSpeakingOrThinking();
    if (isStopCommand(text) && speaking) {
      this.#interruptReply();
      this.#markUserSpoke();
      this.#updatePhase();
      this.#emit();
      return;
    }
    if (speaking) this.#interruptReply();
    this.#state.you = text.slice(0, 4_000);
    this.#state.turn += 1;
    this.#lastUserAt = this.#platform.now();
    this.#thinking = true;
    this.#markUserSpoke();
    this.#socket?.send({ type: "input", text });
    this.#updatePhase();
    this.#emit();
  }

  #interruptReply(): void {
    const spoken = this.#turnSpoken.join(" ").trim();
    try { this.#socket?.send({ type: "interrupt", ...(this.#turnId ? { turnId: this.#turnId } : {}), spoken }); } catch { /* socket gone */ }
    this.#abortSpeech();
    this.#playback.cancelSpeechForBargeIn();
    this.#state.bot = spoken;
    this.#thinking = false;
    this.#turnSpoken = [];
    this.#chunker = undefined;
    this.#updatePhase();
    this.#emit();
  }

  #abortSpeech(): void {
    this.#generation += 1;
    for (const controller of this.#inflight) controller.abort();
    this.#inflight.clear();
    this.#speakChain = Promise.resolve();
    this.#pendingSpeech = 0;
  }

  #onServerEvent(raw: unknown): void {
    if (this.#closed) return;
    let event: LiveServerEvent;
    try {
      const parsed: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || typeof (parsed as { type?: unknown }).type !== "string") return;
      event = parsed as LiveServerEvent;
    } catch { return; }
    switch (event.type) {
      case "ready":
        this.#ready();
        break;
      case "turn_start":
        this.#turnId = event.turnId;
        this.#turnText = "";
        this.#turnSpoken = [];
        this.#chunker = new SpeechChunker();
        this.#thinking = true;
        this.#updatePhase();
        this.#emit();
        break;
      case "delta": {
        if (event.turnId !== this.#turnId) break;
        this.#turnText += event.text;
        this.#state.bot = this.#turnText.trim();
        this.#chunker ??= new SpeechChunker();
        for (const sentence of this.#chunker.push(this.#turnText, false)) this.#enqueueSpeech(sentence);
        this.#updatePhase();
        this.#emit();
        break;
      }
      case "turn_end": {
        if (event.turnId !== this.#turnId) break;
        if (event.interrupted) {
          this.#state.bot = event.text.trim() || this.#state.bot;
          this.#thinking = false;
        } else {
          this.#state.bot = (event.text || this.#turnText).trim() || this.#state.bot;
          const chunker = this.#chunker ?? new SpeechChunker();
          for (const sentence of chunker.push(this.#turnText || event.text, true)) this.#enqueueSpeech(sentence);
          this.#thinking = false;
        }
        this.#chunker = undefined;
        this.#updatePhase();
        this.#emit();
        break;
      }
      case "tool":
        if (event.name === "ask_main_session") {
          if (event.status === "running") this.#state.delegating += 1;
          else this.#state.delegating = Math.max(0, this.#state.delegating - 1);
          if (event.status === "error" && event.message) this.#state.notice = event.message;
          else if (event.status === "running") delete this.#state.notice;
          this.#updatePhase();
          this.#emit();
        }
        break;
      case "error":
        if (event.fatal) this.#fail(event.message);
        else { this.#state.notice = event.message; this.#emit(); }
        break;
      case "closed":
        if (!this.#closed) this.#finish("ended");
        break;
    }
  }

  #ready(): void {
    if (this.#closed || this.#connected) return;
    this.#ring?.();
    this.#ring = undefined;
    this.#connected = true;
    this.#updatePhase();
    this.#emit();
  }

  #onSocketClose(reason?: string): void {
    if (this.#closed) return;
    if (this.#ending) { this.#finish("ended"); return; }
    this.#fail(reason ? `The live call ended: ${reason}` : "The connection to the live call was lost.");
  }

  #enqueueSpeech(text: string): void {
    const sentence = text.trim();
    if (!sentence || this.#closed) return;
    const preferences = this.#prefs;
    if (!preferences) return;
    const generation = this.#generation;
    const controller = new AbortController();
    this.#inflight.add(controller);
    this.#pendingSpeech += 1;
    this.#speakChain = this.#speakChain.then(async () => {
      try {
        if (generation !== this.#generation || this.#closed) return;
        const audio = await this.#platform.speak(sentence.slice(0, MAX_SENTENCE), preferences, controller.signal);
        if (generation !== this.#generation || this.#closed) return;
        await this.#playback.enqueue(audio, sentence);
      } catch (error) {
        if (generation === this.#generation && !controller.signal.aborted && !this.#closed) {
          this.#state.notice = `Speech failed: ${error instanceof Error ? error.message : String(error)}`;
          this.#emit();
        }
      } finally {
        this.#inflight.delete(controller);
        this.#pendingSpeech = Math.max(0, this.#pendingSpeech - 1);
        this.#updatePhase();
        this.#emit();
      }
    });
    this.#updatePhase();
    this.#emit();
  }

  #stopAudio(): void {
    this.#ring?.();
    this.#ring = undefined;
    this.#abortSpeech();
    this.#playback.close();
    this.#mic?.close();
    this.#mic = undefined;
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close();
    this.#detector.resetStreaming();
    this.#micLevel = 0;
    this.#voiceLevel = 0;
  }

  #finish(phase: "ended" | "failed"): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#state.endedAt = this.#platform.now();
    const error = phase === "failed" ? this.#state.error : undefined;
    this.#stopAudio();
    this.#state.phase = phase;
    if (phase === "failed" && error) this.#state.error = error;
    this.#emit();
  }

  #fail(message: string): void {
    if (this.#closed) return;
    this.#state.error = message;
    this.#state.phase = "failed";
    this.#state.endedAt = this.#platform.now();
    // Stop audio and close the socket, keeping the failure visible until the operator closes it.
    this.#ending = true;
    this.#ring?.();
    this.#ring = undefined;
    this.#abortSpeech();
    this.#playback.close();
    this.#mic?.close();
    this.#mic = undefined;
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close();
    this.#closed = true;
    this.#micLevel = 0;
    this.#voiceLevel = 0;
    this.#emit();
  }
}
