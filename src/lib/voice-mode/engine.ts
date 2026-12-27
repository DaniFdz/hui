/**
 * Voice mode in the browser for one open session: the microphone streams 16 kHz PCM16 speech to the gateway's
 * listen socket, each finished utterance becomes the operator's message, and the open conversation's new assistant
 * answers are read aloud sentence by sentence as they stream. Talking over an answer (the barge-in detector in
 * `barge-in.ts`) stops it once a final transcript holds real words; "stop" also stops the agent's run; a tap on the
 * orb stops the reading, and a second tap turns voice mode off. Everything is tied to one session and this page:
 * stopping, switching sessions or closing the page ends it.
 *
 * Simplified from badlogic/pi-roam-voice's `voice/engine.ts` (MIT; see THIRD_PARTY_NOTICES.md) to HUI's single-user
 * conversation: no rooms or other participants, HTTP synthesis per sentence, and no interim transcript channel.
 */
import type { TranscriptItem } from "../../api/sessions.ts";
import { BargeInDetector, bargeInPhase, isEcho, meaningful, Pcm16kResampler } from "./barge-in.ts";
import { SpeechPlayback } from "./playback.ts";
import { isStopCommand, SpeechChunker } from "./speech-text.ts";

export type VoicePhase = "off" | "starting" | "listening" | "hearing" | "thinking" | "preparing" | "speaking" | "error";

export type VoicePreferences = { voice: string; language: string; speed: number; pause: number };

export type VoiceEngineDeps = {
  sessionId: () => string | undefined;
  settings: () => VoicePreferences;
  /** A single-use socket path for this session's microphone. */
  listenPath: (pause: number, language: string) => Promise<string>;
  openSocket: (path: string) => WebSocket;
  speak: (text: string, preferences: VoicePreferences, signal: AbortSignal) => Promise<ArrayBuffer>;
  /** Stops the session's run if one is going; resolves when it settled or gave up waiting. */
  stopRun: () => Promise<void>;
  /** Whether the session is working on a run now. */
  busy: () => boolean;
  /** Sends an utterance as the operator's message (stopping a busy run first); false when it could not be sent. */
  sendUtterance: (text: string) => Promise<boolean>;
  /** Recent assistant text, to tell the agent's echo from the speaker's words. */
  said: () => readonly string[];
  onChange: () => void;
  onLevel: (level: number) => void;
};

/** The room's largest microphone frame the speech server accepts: 8000 samples of PCM16. */
const MAX_MIC_SAMPLES = 8000;
const HEARD_MS = 5_000;
const ERROR_MS = 8_000;
const CANDIDATE_START_MS = 1500;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Why the microphone could not start, in words that say what to do. */
export function microphoneError(error: unknown): string {
  const name = error instanceof Error || error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "The microphone is not allowed: allow it for this site in the browser's settings, then tap again";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone found";
  if (name === "NotReadableError") return "The microphone is in use by another app";
  if (typeof navigator !== "undefined" && navigator.mediaDevices === undefined) return "The microphone needs the page over https";
  return messageOf(error);
}

const micConstraints = (echoCancellation: boolean): MediaTrackConstraints & { latency?: ConstrainDouble } => ({
  echoCancellation: { ideal: echoCancellation },
  noiseSuppression: { ideal: false },
  autoGainControl: { ideal: false },
  channelCount: { ideal: 1 },
  sampleRate: { ideal: 48000 },
  latency: { ideal: 0.02 },
});

type AnswerState = { text: string; chunker: SpeechChunker; seen: number; finalized: boolean; silenced: boolean };

export class VoiceEngine {
  phase: VoicePhase = "off";
  error = "";
  heard = "";
  muted = false;
  saying = "";
  level = 0;

  readonly #deps: VoiceEngineDeps;
  #running = false;
  #socket: WebSocket | undefined;
  #micStream: MediaStream | undefined;
  #micContext: AudioContext | undefined;
  #micSource: MediaStreamAudioSourceNode | undefined;
  #micProcessor: ScriptProcessorNode | undefined;
  readonly #resampler = new Pcm16kResampler();
  readonly #detector = new BargeInDetector(16000);
  readonly #playback: SpeechPlayback;
  #baseline = 0;
  #answers: AnswerState[] = [];
  readonly #silenced = new Set<number>();
  #streaming = false;
  #userSpeaking = false;
  #candidate = false;
  #candidateUntil = 0;
  #ignoreMicUntil = 0;
  #generation = 0;
  #pendingSpeech = 0;
  #speakChain: Promise<void> = Promise.resolve();
  readonly #inflight = new Set<AbortController>();
  #heardTimer: ReturnType<typeof setTimeout> | undefined;
  #errorTimer: ReturnType<typeof setTimeout> | undefined;
  #audioBlocked = false;
  #micLogged = false;

  constructor(deps: VoiceEngineDeps) {
    this.#deps = deps;
    this.#playback = new SpeechPlayback({
      log: (message) => this.#log(message),
      setMicInputBlockedUntil: (time) => { this.#ignoreMicUntil = time; },
      onSpeakingChange: (speaking) => { this.#updatePhase(speaking ? "speaking" : undefined); },
      onPlaybackAudio: (samples, sampleRate) => this.#detector.handlePlaybackAudio(samples, sampleRate),
      onLevel: (level) => this.#setLevel(level),
      onSentenceStart: (label) => { this.saying = label; this.#deps.onChange(); },
      onSentenceEnd: () => { if (this.saying) { this.saying = ""; this.#deps.onChange(); } },
      onContextState: (context) => this.#checkAudioContext(context),
    });
  }

  get running(): boolean {
    return this.#running;
  }

  /** Whether a sentence is being prepared or read now: a tap on the orb stops the reading. */
  get reading(): boolean {
    return this.#running && (this.#playback.speaking || this.#pendingSpeech > 0);
  }

  #log(message: string): void {
    console.debug(`[voice] ${message}`);
  }

  #setLevel(level: number): void {
    this.level = level;
    this.#deps.onLevel(level);
  }

  #emit(): void {
    this.#deps.onChange();
  }

  /** An error shown under the composer (for a few seconds unless sticky); the mode keeps running unless it failed. */
  #report(message: string, sticky = false): void {
    this.error = message;
    clearTimeout(this.#errorTimer);
    if (!sticky) {
      this.#errorTimer = setTimeout(() => {
        if (this.error !== message) return;
        this.error = "";
        this.#emit();
      }, ERROR_MS);
    }
    this.#emit();
  }

  #hear(text: string): void {
    this.heard = text;
    clearTimeout(this.#heardTimer);
    this.#heardTimer = setTimeout(() => {
      this.heard = "";
      this.#emit();
    }, HEARD_MS);
  }

  #checkAudioContext(context: AudioContext): void {
    if (!this.#running) return;
    if (context.state === "running") {
      if (!this.#audioBlocked) return;
      this.#audioBlocked = false;
      this.error = "";
      this.#emit();
      return;
    }
    void context.resume().catch(() => undefined).then(() => {
      if (context.state === "running" || !this.#running) return;
      this.#audioBlocked = true;
      this.#cancelSpeech("audio blocked", true);
      this.#report("Audio is blocked: tap anywhere to let it play.", true);
    });
  }

  /** Resumes blocked audio; called from a tap on the orb. */
  unblock(): void {
    for (const context of [this.#playback.existingContext, this.#micContext]) {
      if (context && context.state !== "running") void context.resume().catch(() => {});
    }
  }

  /** Turns voice mode on for the session: asks for the microphone, opens the listen socket and plays its answers. */
  async start(transcript: readonly TranscriptItem[], streaming: boolean): Promise<void> {
    if (this.#running) return;
    if (!this.#deps.sessionId()) return;
    const preferences = this.#deps.settings();
    this.#running = true;
    this.error = "";
    this.heard = "";
    this.muted = false;
    this.saying = "";
    this.#audioBlocked = false;
    this.#baseline = countAssistant(transcript);
    this.#answers = [];
    this.#silenced.clear();
    this.#micLogged = false;
    this.#streaming = streaming;
    this.#userSpeaking = false;
    this.#candidate = false;
    this.#generation += 1;
    this.phase = "starting";
    // In the tap's gesture, before any await: iOS Safari plays audio only after it.
    this.#playback.unlock();
    this.#emit();
    try {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        throw Object.assign(new Error("The microphone needs the page over https"), { name: "SecurityError" });
      }
      // The gateway checks that the speech service is ready before the browser asks for the microphone: a session
      // whose service is not set up never prompts for one.
      const path = await this.#deps.listenPath(preferences.pause, preferences.language);
      if (!this.#running) return;
      const constraints = micConstraints(true);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints, video: false });
      if (!this.#running) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      this.#micStream = stream;
      await stream.getAudioTracks()[0]?.applyConstraints(constraints).catch(() => undefined);
      this.#openMicrophone(stream);
      const socket = this.#deps.openSocket(path);
      this.#socket = socket;
      socket.binaryType = "arraybuffer";
      socket.onopen = () => {
        if (this.#socket !== socket) return;
        this.#log("socket open");
        this.#updatePhase();
      };
      socket.onmessage = (event) => {
        if (this.#socket === socket) this.#onSocketMessage(event);
      };
      socket.onerror = () => {
        if (this.#socket === socket) this.#log("socket error");
      };
      socket.onclose = (event) => {
        if (this.#socket !== socket) return;
        this.#socket = undefined;
        if (!this.#running) return;
        const reason = event.reason || `The speech service disconnected${event.code ? ` (${event.code})` : ""}; tap the microphone to try again.`;
        this.#fail(reason);
      };
      this.#updatePhase();
      this.#emit();
    } catch (error) {
      const name = error instanceof Error || error instanceof DOMException ? error.name : "";
      const message = name === "NotAllowedError" || name === "SecurityError" || name === "NotFoundError" || name === "NotReadableError" || name === "OverconstrainedError"
        ? microphoneError(error)
        : messageOf(error);
      this.#fail(message);
    }
  }

  #openMicrophone(stream: MediaStream): void {
    const context = new AudioContext();
    this.#micContext = context;
    this.#log(`mic context ${context.state} ${context.sampleRate} Hz`);
    void context.resume().catch(() => {});
    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(1024, 1, 1);
    processor.onaudioprocess = (event) => {
      if (!this.#micLogged) {
        this.#micLogged = true;
        this.#log(`mic frames: ${event.inputBuffer.sampleRate} Hz, ${event.inputBuffer.length} samples, socket ${this.#socket?.readyState ?? "none"}`);
      }
      this.#onMic(event.inputBuffer.getChannelData(0), event.inputBuffer.sampleRate);
    };
    source.connect(processor);
    processor.connect(context.destination);
    this.#micSource = source;
    this.#micProcessor = processor;
  }

  #fail(message: string): void {
    this.#log(`failed: ${message}`);
    this.#stopInternal();
    this.error = message;
    this.phase = "error";
    this.#emit();
  }

  /** Turns voice mode off, ending the socket, microphone and playback. */
  stop(): void {
    this.#stopInternal();
    this.error = "";
    this.heard = "";
    this.phase = "off";
    this.#emit();
  }

  #stopInternal(): void {
    this.#running = false;
    clearTimeout(this.#heardTimer);
    clearTimeout(this.#errorTimer);
    this.#heardTimer = undefined;
    this.#errorTimer = undefined;
    const socket = this.#socket;
    this.#socket = undefined;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try { socket.close(1000); } catch { /* already closed */ }
    }
    this.#micProcessor?.disconnect();
    this.#micProcessor = undefined;
    this.#micSource?.disconnect();
    this.#micSource = undefined;
    for (const track of this.#micStream?.getTracks() ?? []) track.stop();
    this.#micStream = undefined;
    const mic = this.#micContext;
    this.#micContext = undefined;
    if (mic && mic.state !== "closed") void mic.close().catch(() => undefined);
    this.#generation += 1;
    for (const controller of this.#inflight) controller.abort();
    this.#inflight.clear();
    this.#speakChain = Promise.resolve();
    this.#playback.close();
    this.#detector.resetStreaming();
    this.#resampler.reset();
    this.#answers = [];
    this.#silenced.clear();
    this.#pendingSpeech = 0;
    this.#userSpeaking = false;
    this.#candidate = false;
    this.saying = "";
    this.heard = "";
    this.#setLevel(0);
  }

  toggleMute(): void {
    if (!this.#running) return;
    this.muted = !this.muted;
    if (this.muted) this.#setLevel(0);
    this.#emit();
  }

  /** A tap on the orb while an answer is read: stops the reading, never the agent's work. */
  interrupt(): void {
    if (!this.reading) return;
    this.#log("tap: speech stopped");
    this.#muteCurrent("tap", false);
    this.#updatePhase();
    this.#emit();
  }

  /** Feeds the open conversation's transcript: new assistant answers' sentences are read as they stream. */
  sync(transcript: readonly TranscriptItem[], streaming: boolean): void {
    this.#streaming = streaming;
    if (!this.#running) return;
    let ordinal = 0;
    for (const item of transcript) {
      if (item.kind !== "message" || item.role !== "assistant") continue;
      const index = ordinal++;
      if (index < this.#baseline) continue;
      const slot = index - this.#baseline;
      let answer = this.#answers[slot];
      if (!answer) {
        answer = { text: "", chunker: new SpeechChunker(), seen: 0, finalized: false, silenced: false };
        this.#answers[slot] = answer;
      }
      if (answer.silenced || this.#silenced.has(slot)) continue;
      if (item.text.length > answer.seen) {
        const sentences = answer.chunker.push(item.text, false);
        answer.text = item.text;
        answer.seen = item.text.length;
        for (const sentence of sentences) this.#enqueueSpeech(slot, sentence);
      }
    }
    if (!streaming) {
      for (const [slot, answer] of this.#answers.entries()) {
        if (answer.finalized) continue;
        answer.finalized = true;
        if (answer.silenced || this.#silenced.has(slot)) continue;
        for (const sentence of answer.chunker.push(answer.text, true)) this.#enqueueSpeech(slot, sentence);
      }
    }
    this.#updatePhase();
  }

  #enqueueSpeech(slot: number, text: string): void {
    if (!this.#running || this.#silenced.has(slot)) return;
    const generation = this.#generation;
    const preferences = this.#deps.settings();
    const controller = new AbortController();
    this.#inflight.add(controller);
    this.#pendingSpeech += 1;
    this.#speakChain = this.#speakChain.then(async () => {
      try {
        if (generation !== this.#generation || this.#silenced.has(slot)) return;
        const audio = await this.#deps.speak(text, preferences, controller.signal);
        if (generation !== this.#generation || this.#silenced.has(slot)) return;
        await this.#playback.enqueue(audio, text);
      } catch (error) {
        if (generation === this.#generation && !controller.signal.aborted && this.#running) {
          this.#report(`Speech failed: ${messageOf(error)}`);
        }
      } finally {
        this.#inflight.delete(controller);
        this.#pendingSpeech = Math.max(0, this.#pendingSpeech - 1);
        this.#updatePhase();
      }
    });
    this.#updatePhase();
  }

  /** Stops reading every answer known so far (and silences the rest of them as they keep streaming). */
  #muteCurrent(reason: string, bargeIn: boolean): void {
    for (const [slot, answer] of this.#answers.entries()) {
      answer.silenced = true;
      this.#silenced.add(slot);
    }
    this.#generation += 1;
    for (const controller of this.#inflight) controller.abort();
    this.#inflight.clear();
    this.#speakChain = Promise.resolve();
    if (bargeIn) this.#playback.cancelSpeechForBargeIn();
    else this.#playback.cancelSpeech(reason);
    this.saying = "";
  }

  #cancelSpeech(reason: string, bargeIn: boolean): void {
    this.#generation += 1;
    for (const controller of this.#inflight) controller.abort();
    this.#inflight.clear();
    this.#speakChain = Promise.resolve();
    if (bargeIn) this.#playback.cancelSpeechForBargeIn();
    else this.#playback.cancelSpeech(reason);
    this.saying = "";
  }

  #onSocketMessage(event: MessageEvent): void {
    if (typeof event.data !== "string") return;
    let message: { type?: unknown; text?: unknown; message?: unknown };
    try {
      message = JSON.parse(event.data) as typeof message;
    } catch {
      return;
    }
    this.#log(`socket event ${String(message.type)}`);
    if (message.type === "speech_start") {
      this.#candidate = false;
      this.#userSpeaking = true;
      this.#log("speech start");
      this.#updatePhase();
      this.#emit();
    } else if (message.type === "speech_end") {
      this.#userSpeaking = false;
      this.#log("speech end");
      this.#updatePhase();
      this.#emit();
    } else if (message.type === "final") {
      this.#onFinal(typeof message.text === "string" ? message.text : "");
    } else if (message.type === "error") {
      this.#report(typeof message.message === "string" ? message.message : "The speech service reported an error.");
    }
  }

  #onFinal(text: string): void {
    const words = text.trim();
    this.#log(`final: ${words.length} chars`);
    if (!meaningful(words)) {
      this.#log("dropped: no real words");
      this.#updatePhase();
      return;
    }
    this.#hear(words);
    if (isEcho(words, this.#deps.said())) {
      this.#log("dropped: the agent's own echo");
      return;
    }
    if (isStopCommand(words)) {
      this.#log("stop command");
      this.#muteCurrent("stop command", true);
      void this.#deps.stopRun().catch((error: unknown) => this.#report(`Stop failed: ${messageOf(error)}`));
      this.#updatePhase();
      this.#emit();
      return;
    }
    // Words: stop the answer being read and the run that is working, then send what was said as a message.
    if (this.#playback.speaking || this.#pendingSpeech > 0) this.#muteCurrent("new message", true);
    else {
      for (const [slot, answer] of this.#answers.entries()) {
        answer.silenced = true;
        this.#silenced.add(slot);
      }
    }
    void this.#deps.sendUtterance(words).then((sent) => {
      if (!sent && this.#running) this.#report("Could not send what you said.");
    }, (error: unknown) => {
      if (this.#running) this.#report(`Could not send what you said: ${messageOf(error)}`);
    });
    this.#updatePhase();
    this.#emit();
  }

  #onMic(input: Float32Array, sampleRate: number): void {
    if (!this.#running) return;
    if (this.muted) {
      if (!this.#playback.speaking) this.#setLevel(0);
      return;
    }
    if (!this.#playback.speaking) {
      let energy = 0;
      for (const sample of input) energy += sample * sample;
      this.#setLevel(Math.min(1, Math.sqrt(energy / Math.max(1, input.length)) * 8));
    }
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    const pcm = this.#resampler.push(input, sampleRate);
    const playing = this.#playback.speaking;
    const phase = bargeInPhase({ hearing: this.#userSpeaking || this.#detector.isStreaming(), playing });
    const barge = this.#detector.observeMic(input, sampleRate, pcm, phase, playing);
    if (this.#candidate && Date.now() > this.#candidateUntil) {
      this.#log("barge-in candidate dropped");
      this.#candidate = false;
      this.#detector.resetStreaming();
      socket.send(JSON.stringify({ type: "reset" }));
    }
    if (barge.triggered) {
      this.#log("barge-in candidate: forwarding preroll");
      this.#candidate = true;
      this.#candidateUntil = Date.now() + CANDIDATE_START_MS;
      this.#ignoreMicUntil = 0;
      const preroll = barge.preroll ?? new Int16Array(0);
      for (let at = 0; at < preroll.length; at += MAX_MIC_SAMPLES) {
        socket.send(preroll.slice(at, Math.min(preroll.length, at + MAX_MIC_SAMPLES)));
      }
      return;
    }
    if (this.#detector.isStreaming() || (Date.now() >= this.#ignoreMicUntil && this.#detector.shouldStreamMicNormally(phase))) {
      if (socket.bufferedAmount > 64 * 1024) return;
      socket.send(pcm as Int16Array<ArrayBuffer>);
    }
  }

  #updatePhase(override?: VoicePhase): void {
    if (!this.#running) {
      this.#phaseSet(override === "speaking" ? "off" : this.phase === "error" ? "error" : "off");
      return;
    }
    const socketOpen = this.#socket?.readyState === WebSocket.OPEN;
    let phase: VoicePhase;
    if (!socketOpen) phase = "starting";
    else if (override === "speaking" || this.#playback.speaking) phase = "speaking";
    else if (this.#userSpeaking || this.#detector.isStreaming()) phase = "hearing";
    else if (this.#pendingSpeech > 0) phase = "preparing";
    else if (this.#deps.busy() || this.#streaming) phase = "thinking";
    else phase = "listening";
    if (phase !== "hearing" && !this.#userSpeaking) this.#detector.resetStreaming();
    this.#phaseSet(phase);
  }

  #phaseSet(phase: VoicePhase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    if (phase !== "speaking" && phase !== "preparing") this.saying = "";
    this.#emit();
  }
}

function countAssistant(transcript: readonly TranscriptItem[]): number {
  let count = 0;
  for (const item of transcript) if (item.kind === "message" && item.role === "assistant") count += 1;
  return count;
}
