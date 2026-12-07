/**
 * One microphone recording for dictation: `MediaRecorder` over a stream the page opens, its chunks held in memory
 * only, and the microphone's tracks stopped on every way out. The browser's capabilities arrive as a platform, so
 * tests record with fakes. Audio leaves a recording only through an explicit `stop()`; `cancel()` drops it.
 */
import { microphoneContext, microphoneErrorMessage } from "../voice/voice.ts";
import { AUTO_STOP_BYTES, preferredMimeType } from "./state.ts";

export type RecorderTrack = { stop(): void };
export type RecorderStream = { getTracks(): RecorderTrack[] };

/** The part of `MediaRecorder` a recording uses. */
export type RecorderEngine = {
  readonly state: string;
  readonly mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: unknown) => void) | null;
  start(timeslice?: number): void;
  stop(): void;
  /** Asks the encoder for the audio it holds before the next chunk is due, where the browser implements it. */
  requestData?(): void;
};

export type RecorderConstructor = {
  new (stream: RecorderStream, options?: { mimeType?: string }): RecorderEngine;
  isTypeSupported?(type: string): boolean;
};

/** What a recording needs from the browser. */
export type RecorderPlatform = {
  /** Absent when the page has no microphone to open (an insecure page, an old browser). */
  getUserMedia: ((constraints: { audio: true }) => Promise<RecorderStream>) | undefined;
  MediaRecorder: RecorderConstructor | undefined;
  now(): number;
  /** What `microphoneContext` reports: why a page may not have a microphone. */
  context(): { secure: boolean; desktop: boolean };
};

export function recordingSupported(platform: Pick<RecorderPlatform, "getUserMedia" | "MediaRecorder">): boolean {
  return Boolean(platform.getUserMedia && platform.MediaRecorder);
}

/** This browser's platform. `MediaRecorder` is cast to the part this module uses; its event types are narrower. */
export function browserRecorderPlatform(): RecorderPlatform {
  const devices = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
  return {
    getUserMedia: devices?.getUserMedia ? (constraints) => devices.getUserMedia(constraints) : undefined,
    MediaRecorder: typeof MediaRecorder === "undefined" ? undefined : MediaRecorder as unknown as RecorderConstructor,
    now: () => Date.now(),
    context: microphoneContext,
  };
}

/** The recording was dropped before it could be returned. */
export class RecordingCancelled extends Error {
  override name = "RecordingCancelled";
  constructor() { super("The recording was cancelled."); }
}

/** What `stop()` hands back: the one place audio leaves a recording. */
export type RecordedAudio = { blob: Blob; mimeType: string; bytes: number; durationMs: number };

/**
 * How long a stop keeps the microphone open when nothing has been captured yet. A hold shorter than the device's first
 * audio frame used to end with a 0-byte recording and the sentence "Nothing was recorded", even though the microphone
 * was open the whole time; the first frame lands within a few tens of milliseconds, so this waits for it (and for the
 * chunk the encoder flushes with it) instead of guessing. It is only a bound on a device that never delivers.
 */
const FIRST_AUDIO_GRACE_MS = 250;

export type RecordingOptions = {
  /** The recording reached `AUTO_STOP_BYTES`: stop it and send what it holds. Called once. */
  onLimit?: () => void;
  /** The recorder failed on its own while recording; the recording is already dropped. */
  onError?: (message: string) => void;
  /** How often the recorder hands over a chunk, which is how the size is watched. */
  timesliceMs?: number;
  /** The bound on waiting for a first audio frame at `stop()`. Tests shorten it. */
  firstAudioGraceMs?: number;
};

/** A recording in progress: `stop()` ends it and returns the audio, `cancel()` ends it and returns nothing. */
export class Recording {
  readonly #stream: RecorderStream;
  readonly #engine: RecorderEngine;
  readonly #platform: RecorderPlatform;
  readonly #options: RecordingOptions;
  readonly #startedAt: number;
  readonly #requested: string | undefined;
  #chunks: Blob[] = [];
  #bytes = 0;
  #state: "recording" | "stopping" | "done" | "dropped" = "recording";
  #limited = false;
  #grace: ReturnType<typeof setTimeout> | undefined;
  #ending = false;
  #pending: { resolve(audio: RecordedAudio): void; reject(error: Error): void } | undefined;

  constructor(platform: RecorderPlatform, stream: RecorderStream, engine: RecorderEngine, requested: string | undefined, options: RecordingOptions) {
    this.#platform = platform;
    this.#stream = stream;
    this.#engine = engine;
    this.#requested = requested;
    this.#options = options;
    this.#startedAt = platform.now();
    engine.ondataavailable = (event) => this.#onData(event.data);
    engine.onstop = () => this.#onStop();
    engine.onerror = () => this.#fail("Recording stopped unexpectedly. Try again.");
  }

  /** How many bytes of audio are held. */
  get bytes(): number { return this.#bytes; }

  /** Ends the recording and returns its audio. Rejects with `RecordingCancelled` when it was dropped meanwhile. */
  stop(): Promise<RecordedAudio> {
    if (this.#state === "dropped") return Promise.reject(new RecordingCancelled());
    if (this.#pending) return Promise.reject(new Error("The recording is already stopping."));
    if (this.#state === "done") return Promise.reject(new Error("The recording already ended."));
    this.#state = "stopping";
    return new Promise<RecordedAudio>((resolve, reject) => {
      this.#pending = { resolve, reject };
      // A release that lands before the device's first audio frame would end with nothing to transcribe. Ask for the
      // audio the encoder holds and keep recording until the first frame arrives, so the microphone's own latency is
      // not reported as the operator having said nothing. A recording that already holds audio ends at once.
      if (this.#bytes === 0) {
        this.#grace = setTimeout(() => this.#endEngine(), this.#options.firstAudioGraceMs ?? FIRST_AUDIO_GRACE_MS);
        try {
          this.#engine.requestData?.();
          return;
        } catch {
          this.#fail("Recording stopped unexpectedly. Try again.");
          return;
        }
      }
      this.#endEngine();
    });
  }

  /** Ends the engine once the audio to keep is in hand, on the first frame or at the grace's bound. */
  #endEngine(): void {
    // A chunk may arrive from inside `engine.stop()` itself; ending twice would recurse or throw on an inactive engine.
    if (this.#ending) return;
    this.#ending = true;
    this.#clearGrace();
    try {
      this.#engine.stop();
    } catch {
      this.#fail("Recording stopped unexpectedly. Try again.");
    }
  }

  #clearGrace(): void {
    if (this.#grace === undefined) return;
    clearTimeout(this.#grace);
    this.#grace = undefined;
  }

  /** Drops the audio and releases the microphone. Safe to call at any time, more than once. */
  cancel(): void {
    if (this.#state === "dropped" || this.#state === "done") return;
    this.#drop();
    const pending = this.#pending;
    this.#pending = undefined;
    pending?.reject(new RecordingCancelled());
    try { if (this.#engine.state !== "inactive") this.#engine.stop(); } catch { /* already inactive */ }
  }

  #onData(data: Blob): void {
    if (this.#state === "dropped" || data.size === 0) return;
    this.#chunks.push(data);
    this.#bytes += data.size;
    if (this.#state === "recording" && !this.#limited && this.#bytes >= AUTO_STOP_BYTES) {
      this.#limited = true;
      this.#options.onLimit?.();
    }
    // The first frame a stop was waiting for has arrived: end now, so a healthy device never waits the whole bound.
    if (this.#state === "stopping" && this.#pending) this.#endEngine();
  }

  #onStop(): void {
    this.#clearGrace();
    if (this.#state !== "stopping" || !this.#pending) return;
    const { resolve } = this.#pending;
    this.#pending = undefined;
    const mimeType = this.#engine.mimeType || this.#requested || this.#chunks[0]?.type || "";
    const blob = new Blob(this.#chunks, { type: mimeType });
    this.#state = "done";
    this.#chunks = [];
    this.#releaseMicrophone();
    resolve({ blob, mimeType, bytes: blob.size, durationMs: Math.max(0, this.#platform.now() - this.#startedAt) });
  }

  #fail(message: string): void {
    if (this.#state === "dropped" || this.#state === "done") return;
    const pending = this.#pending;
    this.#drop();
    this.#pending = undefined;
    if (pending) pending.reject(new Error(message));
    else this.#options.onError?.(message);
  }

  #drop(): void {
    this.#state = "dropped";
    this.#chunks = [];
    this.#bytes = 0;
    this.#clearGrace();
    this.#releaseMicrophone();
  }

  #releaseMicrophone(): void {
    for (const track of this.#stream.getTracks()) {
      try { track.stop(); } catch { /* a track that is already ended */ }
    }
  }
}

/**
 * Opens the microphone and starts recording. A refused microphone rejects with an `Error` whose message is the
 * sentence calls already use (`microphoneErrorMessage`); the stream is stopped whenever recording cannot start.
 */
export async function startRecording(platform: RecorderPlatform, options: RecordingOptions = {}): Promise<Recording> {
  const { getUserMedia, MediaRecorder: Engine } = platform;
  if (!getUserMedia || !Engine) throw new Error(microphoneErrorMessage(undefined, platform.context()));
  let stream: RecorderStream;
  try {
    stream = await getUserMedia({ audio: true });
  } catch (error) {
    throw new Error(microphoneErrorMessage(error, platform.context()), { cause: error });
  }
  try {
    const requested = preferredMimeType(Engine.isTypeSupported?.bind(Engine));
    const engine = new Engine(stream, requested ? { mimeType: requested } : undefined);
    const recording = new Recording(platform, stream, engine, requested, options);
    engine.start(options.timesliceMs ?? 1_000);
    return recording;
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    throw new Error("This browser could not start recording audio.", { cause: error });
  }
}

/** Canonical base64 of a recording, which is what the gateway's request carries. */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}
