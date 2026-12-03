/**
 * The composer's microphone: hold to talk (or toggle with the keyboard), record in memory, send the recording once
 * for its text and hand that text to the composer's caret. It never sends a message, never keeps audio beyond the
 * request in flight, and drops everything on cancel (Escape, a send, leaving the page). One retry follows a transport
 * failure; a refusal the gateway explained is shown in its own words and not retried. Browser capabilities, the API
 * and the insertion are injected, so the rules run under test; the view binds `insert` to the composer's editor.
 */
import type { TranscriptionRequest, TranscriptionResult, TranscriptionStatus } from "../api/transcriptions.ts";
import { GatewayHttpError } from "../api/gateway-error.ts";
import { blobToBase64, recordingSupported, startRecording, type Recording, type RecorderPlatform } from "../lib/dictation/recorder.ts";
import {
  MAX_AUDIO_BYTES, MAX_DURATION_MS, SHORT_PRESS_MS, audioMimeType, dictationAvailability, isAllowedAudioMime,
} from "../lib/dictation/state.ts";

export type DictationPhase = "idle" | "requesting" | "recording" | "transcribing" | "error";

export const DICTATION_FAILED = "Dictation failed. Try again.";
export const NOTHING_HEARD = "No speech was heard. Try again.";
export const NOTHING_RECORDED = "Nothing was recorded. Try again.";
export const RECORDING_TOO_LONG = "That recording is too long to transcribe. Try a shorter one.";
export const UNSUPPORTED_AUDIO = "This browser records audio HUI cannot transcribe.";

/** Lit's host, as far as this controller uses it. */
export type DictationHost = {
  requestUpdate(): void;
  addController(controller: { hostConnected?(): void; hostDisconnected?(): void }): void;
};

export type DictationDeps = {
  /** `getTranscriptionStatus`. */
  status(signal?: AbortSignal): Promise<TranscriptionStatus>;
  /** `postTranscription`. */
  transcribe(request: TranscriptionRequest, signal?: AbortSignal): Promise<TranscriptionResult>;
  /** `browserRecorderPlatform()`. */
  platform: RecorderPlatform;
  /** Puts a transcript where the caret is; the view binds it to the composer (`insertDictation`). Never a send. */
  insert(text: string): void;
  /** Whether a call holds the microphone: `voice.call` is set and not failed. */
  isCallRunning(): boolean;
  now(): number;
  /** Runs `callback` after `ms`; the returned function cancels it. */
  setTimeout(callback: () => void, ms: number): () => void;
};

/** What the view draws: nothing in it is audio. */
export type DictationView = {
  phase: DictationPhase;
  /** The sentence to show after a failure; present exactly in the `error` phase. */
  error: string | undefined;
  /** Whether a press starts a dictation now. */
  available: boolean;
  /** A keyboard toggle started the recording, so only another toggle ends it: letting go of a key is not how it stops. */
  latched: boolean;
  /** The button can be pressed: it can start one, or stop or cancel the one in progress. */
  enabled: boolean;
  /** Why the button is disabled, when it is. */
  reason: string | undefined;
  /** The gateway's answer; undefined until it is read, or when it could not be. */
  status: TranscriptionStatus | undefined;
};

type Failure = { message: string; retry: boolean };

/** What a failed request means: the gateway's own sentence for a refusal it explained, a retry for anything else. */
function failureOf(error: unknown): Failure {
  if (error instanceof GatewayHttpError) {
    const own = [400, 409, 413].includes(error.status) || (error.status === 502 && !/ returned HTTP \d+$/u.test(error.message));
    if (own) return { message: error.message, retry: false };
    return { message: DICTATION_FAILED, retry: error.status >= 500 };
  }
  return { message: DICTATION_FAILED, retry: true };
}

export class DictationController {
  readonly #host: DictationHost;
  readonly #deps: DictationDeps;
  #phase: DictationPhase = "idle";
  #error: string | undefined;
  #status: TranscriptionStatus | "loading" | "failed" = "loading";
  #statusRun = 0;
  /** Bumped by every start and cancel, so work that outlives its dictation finds out and drops its result. */
  #run = 0;
  #recording: Recording | undefined;
  #abort: AbortController | undefined;
  #stopTimer: (() => void) | undefined;
  /** When the gesture began: the pointer's press or the keyboard's first toggle. */
  #gestureAt = 0;
  /** A pointer is down: releasing it ends the recording. */
  #held = false;
  /** Started by a toggle: only another toggle or a click ends it. */
  #latched = false;
  /** The pointer came up while the microphone was still being opened. */
  #stopWhenReady = false;

  constructor(host: DictationHost, deps: DictationDeps) {
    this.#host = host;
    this.#deps = deps;
    host.addController(this);
    void this.refreshStatus();
  }

  hostDisconnected(): void {
    this.cancel();
  }

  get state(): DictationView {
    const availability = dictationAvailability({
      supported: recordingSupported(this.#deps.platform),
      context: this.#deps.platform.context(),
      status: this.#status,
      callRunning: this.#deps.isCallRunning(),
      sending: this.#phase === "transcribing",
    });
    const busy = this.#phase === "requesting" || this.#phase === "recording";
    return {
      phase: this.#phase,
      error: this.#phase === "error" ? this.#error : undefined,
      available: availability.available,
      latched: busy && this.#latched,
      enabled: busy || availability.available,
      reason: busy || availability.available ? undefined : availability.reason,
      status: typeof this.#status === "object" ? this.#status : undefined,
    };
  }

  /** Reads whether the gateway can transcribe. The newest read wins. */
  async refreshStatus(): Promise<void> {
    const run = ++this.#statusRun;
    let next: TranscriptionStatus | "failed";
    try {
      next = await this.#deps.status();
    } catch {
      next = "failed";
    }
    if (run !== this.#statusRun) return;
    this.#status = next;
    this.#host.requestUpdate();
  }

  /** The pointer went down on the button: start recording, or end a latched recording. */
  press(): void {
    if (this.#phase === "transcribing") return;
    if (this.#phase === "requesting") {
      if (this.#latched) this.cancel();
      return;
    }
    if (this.#phase === "recording") {
      if (this.#latched) void this.#finish(this.#run, false);
      return;
    }
    void this.#begin(false);
  }

  /** The pointer came up: a held recording ends, and a tap shorter than 300 ms is discarded. */
  release(): void {
    if (!this.#held) return;
    this.#held = false;
    if (this.#phase === "requesting") {
      if (this.#deps.now() - this.#gestureAt < SHORT_PRESS_MS) this.cancel();
      else this.#stopWhenReady = true;
    } else if (this.#phase === "recording") {
      void this.#finish(this.#run, false);
    }
  }

  /** The keyboard's Space or Enter: start a latched recording, and end it with the next one. */
  toggle(): void {
    if (this.#phase === "transcribing") return;
    if (this.#phase === "requesting") {
      this.cancel();
      return;
    }
    if (this.#phase === "recording") {
      void this.#finish(this.#run, false);
      return;
    }
    void this.#begin(true);
  }

  /** Escape, a send, leaving the page: drops the audio, sends nothing and inserts nothing. */
  cancel(): void {
    const wasBusy = this.#phase !== "idle";
    this.#run += 1;
    this.#recording?.cancel();
    this.#recording = undefined;
    this.#abort?.abort();
    this.#abort = undefined;
    this.#clearTimer();
    this.#held = false;
    this.#latched = false;
    this.#stopWhenReady = false;
    this.#error = undefined;
    this.#phase = "idle";
    if (wasBusy) this.#host.requestUpdate();
  }

  async #begin(latched: boolean): Promise<void> {
    if (!this.state.available) return;
    const run = ++this.#run;
    this.#error = undefined;
    this.#latched = latched;
    this.#held = !latched;
    this.#stopWhenReady = false;
    this.#gestureAt = this.#deps.now();
    this.#set("requesting");
    let recording: Recording;
    try {
      recording = await startRecording(this.#deps.platform, {
        onLimit: () => { if (run === this.#run) void this.#finish(run, true); },
        onError: (message) => { if (run === this.#run) this.#fail(message); },
      });
    } catch (error) {
      if (run === this.#run) this.#fail(error instanceof Error ? error.message : DICTATION_FAILED);
      return;
    }
    if (run !== this.#run) {
      recording.cancel();
      return;
    }
    this.#recording = recording;
    this.#stopTimer = this.#deps.setTimeout(() => { if (run === this.#run) void this.#finish(run, true); }, MAX_DURATION_MS);
    this.#set("recording");
    if (this.#stopWhenReady) void this.#finish(run, false);
  }

  /** Ends the recording and sends it. `automatic` is the two-minute and size stops, which are never taps. */
  async #finish(run: number, automatic: boolean): Promise<void> {
    const recording = this.#recording;
    if (!recording || run !== this.#run) return;
    if (!automatic && this.#deps.now() - this.#gestureAt < SHORT_PRESS_MS) {
      this.cancel();
      return;
    }
    this.#recording = undefined;
    this.#clearTimer();
    this.#held = false;
    this.#latched = false;
    this.#set("transcribing");
    let request: TranscriptionRequest;
    try {
      const audio = await recording.stop();
      if (run !== this.#run) return;
      if (audio.bytes === 0) return this.#fail(NOTHING_RECORDED);
      if (audio.bytes > MAX_AUDIO_BYTES) return this.#fail(RECORDING_TOO_LONG);
      if (!isAllowedAudioMime(audio.mimeType)) return this.#fail(UNSUPPORTED_AUDIO);
      const data = await blobToBase64(audio.blob);
      if (run !== this.#run) return;
      request = { audio: { mimeType: audioMimeType(audio.mimeType), data } };
    } catch (error) {
      if (run === this.#run) this.#fail(error instanceof Error && error.name !== "RecordingCancelled" ? error.message : DICTATION_FAILED);
      return;
    }
    await this.#transcribe(run, request);
  }

  async #transcribe(run: number, request: TranscriptionRequest): Promise<void> {
    const abort = new AbortController();
    this.#abort = abort;
    for (let attempt = 0; ; attempt += 1) {
      try {
        const result = await this.#deps.transcribe(request, abort.signal);
        if (run !== this.#run) return;
        const text = result.text.trim();
        if (!text) return this.#fail(NOTHING_HEARD);
        this.#abort = undefined;
        this.#phase = "idle";
        this.#deps.insert(text);
        this.#host.requestUpdate();
        return;
      } catch (error) {
        if (run !== this.#run || abort.signal.aborted) return;
        const failure = failureOf(error);
        if (!failure.retry || attempt >= 1) return this.#fail(failure.message);
      }
    }
  }

  #fail(message: string): void {
    this.#recording?.cancel();
    this.#recording = undefined;
    this.#abort = undefined;
    this.#clearTimer();
    this.#held = false;
    this.#latched = false;
    this.#error = message;
    this.#set("error");
  }

  #clearTimer(): void {
    this.#stopTimer?.();
    this.#stopTimer = undefined;
  }

  #set(phase: DictationPhase): void {
    this.#phase = phase;
    this.#host.requestUpdate();
  }
}
