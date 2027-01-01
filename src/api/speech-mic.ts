/**
 * The microphone stream shared by dictation and live calls: asks the gateway for a single-use listen socket, opens
 * the browser microphone, resamples its frames to 16 kHz PCM16 and relays pi-speech's JSON events. How frames are
 * gated (barge-in, mute) is the caller's decision through `onFrame`.
 */
import { voiceListenTicket, openVoiceSocket } from "./voice.ts";
import { Pcm16kResampler } from "../lib/voice/barge-in.ts";
import { microphoneError } from "../lib/voice/engine-error.ts";

export type SpeechEvent = { type?: string; text?: string; message?: string };

export type SpeechMicFrame = {
  input: Float32Array;
  sampleRate: number;
  pcm: Int16Array;
  /** Sends one PCM16 chunk to pi-speech. */
  send(pcm: Int16Array): void;
  /** Drops the speech server's buffered utterance. */
  reset(): void;
};

export type SpeechMicOptions = {
  silence: number;
  /** Ask the gateway for the room-backed stream with provisional `interim` events while speaking. */
  interim?: boolean;
  onEvent(event: SpeechEvent): void;
  onFrame(frame: SpeechMicFrame): void;
  onClosed?(reason: string): void;
  onError?(message: string): void;
};

const MAX_CHUNK = 8000;
const CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: { ideal: true }, noiseSuppression: { ideal: true }, autoGainControl: { ideal: true },
  channelCount: { ideal: 1 }, sampleRate: { ideal: 48000 },
};

export class SpeechMic {
  #socket: WebSocket | undefined;
  #stream: MediaStream | undefined;
  #context: AudioContext | undefined;
  #source: MediaStreamAudioSourceNode | undefined;
  #processor: ScriptProcessorNode | undefined;
  readonly #resampler = new Pcm16kResampler();
  #closed = false;

  get open(): boolean { return !this.#closed && this.#socket?.readyState === WebSocket.OPEN; }

  async start(options: SpeechMicOptions): Promise<void> {
    // The gateway checks speech is ready before the browser asks for the microphone.
    const path = await voiceListenTicket(options.silence, options.interim === true);
    if (!navigator.mediaDevices?.getUserMedia) throw new Error(microphoneError(Object.assign(new Error("No mediaDevices"), { name: "SecurityError" })));
    const stream = await navigator.mediaDevices.getUserMedia({ audio: CONSTRAINTS, video: false });
    if (this.#closed) { for (const track of stream.getTracks()) track.stop(); return; }
    this.#stream = stream;
    await stream.getAudioTracks()[0]?.applyConstraints(CONSTRAINTS).catch(() => undefined);
    const socket = openVoiceSocket(path);
    this.#socket = socket;
    socket.binaryType = "arraybuffer";
    let readyResolve!: () => void;
    let readyReject!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
    const timer = setTimeout(() => readyReject(new Error("The speech service did not answer.")), 10_000);
    socket.onopen = () => { /* wait for the server's ready frame */ };
    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      let parsed: SpeechEvent;
      try { parsed = JSON.parse(event.data) as SpeechEvent; } catch { return; }
      if (parsed.type === "ready") { clearTimeout(timer); readyResolve(); }
      if (parsed.type === "error" && typeof parsed.message === "string") options.onError?.(parsed.message);
      options.onEvent(parsed);
    };
    socket.onerror = () => { /* close follows */ };
    socket.onclose = (event) => {
      clearTimeout(timer);
      if (!this.#closed) readyReject(new Error(event.reason || "The speech service disconnected."));
      if (!this.#closed) options.onClosed?.(event.reason || "The speech service disconnected.");
    };
    try {
      await ready;
    } catch (error) {
      this.close();
      throw error;
    }
    if (this.#closed || socket !== this.#socket) return;
    const context = new AudioContext();
    this.#context = context;
    void context.resume().catch(() => undefined);
    const source = context.createMediaStreamSource(stream);
    this.#source = source;
    const processor = context.createScriptProcessor(1024, 1, 1);
    this.#processor = processor;
    processor.onaudioprocess = (event) => {
      if (this.#closed) return;
      const input = event.inputBuffer.getChannelData(0);
      const sampleRate = event.inputBuffer.sampleRate;
      const pcm = this.#resampler.push(input, sampleRate);
      options.onFrame({
        input, sampleRate, pcm,
        send: (chunk) => this.send(chunk),
        reset: () => this.reset(),
      });
    };
    source.connect(processor);
    processor.connect(context.destination);
  }

  send(pcm: Int16Array): void {
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > 64 * 1024) return;
    for (let at = 0; at < pcm.length; at += MAX_CHUNK) {
      socket.send(pcm.slice(at, Math.min(pcm.length, at + MAX_CHUNK)));
    }
  }

  /** Sends `ms` of synthetic silence in 100 ms frames, to make the recognizer finish the last utterance now. */
  sendSilence(ms: number): void {
    const frames = Math.max(1, Math.ceil(ms / 100));
    const silence = new Int16Array(1600);
    for (let index = 0; index < frames; index++) this.send(silence);
  }

  reset(): void {
    const socket = this.#socket;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "reset" }));
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    const socket = this.#socket;
    this.#socket = undefined;
    if (socket) {
      socket.onopen = null; socket.onmessage = null; socket.onerror = null; socket.onclose = null;
      try { socket.close(1000); } catch { /* already closed */ }
    }
    this.#processor?.disconnect();
    this.#processor = undefined;
    this.#source?.disconnect();
    this.#source = undefined;
    for (const track of this.#stream?.getTracks() ?? []) track.stop();
    this.#stream = undefined;
    const context = this.#context;
    this.#context = undefined;
    if (context && context.state !== "closed") void context.close().catch(() => undefined);
  }
}
