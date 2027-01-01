/**
 * The composer's local dictation: hold the microphone (or toggle with Space/Enter) while pi-speech listens, release or
 * toggle again to flush the last utterance and insert the assembled transcript at the caret. Never sends a message,
 * never keeps audio, and drops everything on Escape, send, leaving the draft or a live call taking the microphone.
 */
import { GatewayHttpError } from "../api/gateway-error.ts";
import {
  CALL_RUNNING_REASON, DICTATION_FAILED, NOTHING_HEARD, SENDING_REASON, SHORT_PRESS_MS,
  type DictationRecorder,
} from "../lib/voice/dictation.ts";
import { openBrowserDictation } from "../api/dictation.ts";

export type DictationPhase = "idle" | "requesting" | "recording" | "transcribing" | "error";
export type { DictationRecorder } from "../lib/voice/dictation.ts";
export { NOTHING_HEARD, DICTATION_FAILED } from "../lib/voice/dictation.ts";

export type DictationHost = {
  requestUpdate(): void;
  addController(controller: { hostConnected?(): void; hostDisconnected?(): void }): void;
};

export type DictationDeps = {
  /** Opens the local microphone stream; defaults to the browser/pi-speech implementation. */
  open?: (options: { onPreview?: (text: string) => void }) => Promise<DictationRecorder>;
  /** Whether this page can open a microphone at all (false under Node or a page without getUserMedia). */
  microphoneAvailable?: () => boolean;
  /** Puts a transcript where the caret is; never sends. */
  insert(text: string): void;
  /** Whether a live call holds the microphone. */
  isCallRunning(): boolean;
  /** Speech isn't set up yet: the app shows its notice with the Voice settings button. */
  onNeedsSetup?(message: string): void;
  now(): number;
};

export type DictationView = {
  phase: DictationPhase;
  error: string | undefined;
  available: boolean;
  latched: boolean;
  enabled: boolean;
  reason: string | undefined;
  /** Finalized chunks plus the newest provisional interim heard while recording; empty otherwise. */
  preview: string;
};

const browserHasMicrophone = (): boolean =>
  typeof window === "undefined" || (Boolean(window.isSecureContext) && Boolean(navigator.mediaDevices?.getUserMedia));

/** Why speech could not be opened, when the gateway's refusal is actionable setup rather than a failure. */
function setupMessage(error: unknown): string | undefined {
  if (!(error instanceof GatewayHttpError) || error.status !== 409) return undefined;
  const code = error.body && typeof error.body === "object" ? (error.body as { code?: unknown }).code : undefined;
  return code === "not_ready" ? error.message : undefined;
}

export class DictationController {
  readonly #host: DictationHost;
  readonly #deps: DictationDeps;
  #phase: DictationPhase = "idle";
  #error: string | undefined;
  #run = 0;
  #recorder: DictationRecorder | undefined;
  #gestureAt = 0;
  #held = false;
  #latched = false;
  #stopWhenReady = false;
  #preview = "";

  constructor(host: DictationHost, deps: DictationDeps) {
    this.#host = host;
    this.#deps = deps;
    host.addController(this);
  }

  hostDisconnected(): void { this.cancel(); }

  #microphoneAvailable(): boolean {
    return (this.#deps.microphoneAvailable ?? browserHasMicrophone)();
  }

  get state(): DictationView {
    const busy = this.#phase === "requesting" || this.#phase === "recording";
    const callRunning = this.#deps.isCallRunning();
    const supported = this.#microphoneAvailable();
    const available = busy || (supported && !callRunning && this.#phase !== "transcribing");
    const reason = busy || available ? undefined
      : !supported ? "This browser cannot open a microphone."
        : callRunning ? CALL_RUNNING_REASON
          : this.#phase === "transcribing" ? SENDING_REASON : undefined;
    return {
      phase: this.#phase,
      error: this.#phase === "error" ? this.#error : undefined,
      available: busy || (supported && !callRunning),
      latched: busy && this.#latched,
      enabled: busy || (supported && !callRunning && this.#phase !== "transcribing"),
      reason,
      preview: this.#phase === "recording" || this.#phase === "transcribing" ? this.#preview : "",
    };
  }

  press(): void {
    if (this.#phase === "transcribing") return;
    if (this.#phase === "requesting") { if (this.#latched) this.cancel(); return; }
    if (this.#phase === "recording") { if (this.#latched) void this.#finish(); return; }
    void this.#begin(false);
  }

  release(): void {
    if (!this.#held) return;
    this.#held = false;
    if (this.#phase === "requesting") {
      if (this.#deps.now() - this.#gestureAt < SHORT_PRESS_MS) this.cancel();
      else this.#stopWhenReady = true;
    } else if (this.#phase === "recording") {
      void this.#finish();
    }
  }

  toggle(): void {
    if (this.#phase === "transcribing") return;
    if (this.#phase === "requesting") { this.cancel(); return; }
    if (this.#phase === "recording") { void this.#finish(); return; }
    void this.#begin(true);
  }

  cancel(): void {
    const wasBusy = this.#phase !== "idle";
    this.#run += 1;
    this.#recorder?.cancel();
    this.#recorder = undefined;
    this.#held = false;
    this.#latched = false;
    this.#stopWhenReady = false;
    this.#error = undefined;
    this.#preview = "";
    this.#phase = "idle";
    if (wasBusy) this.#host.requestUpdate();
  }

  async #begin(latched: boolean): Promise<void> {
    if (!this.state.available) {
      if (this.state.reason) this.#fail(this.state.reason);
      return;
    }
    const run = ++this.#run;
    this.#error = undefined;
    this.#latched = latched;
    this.#held = !latched;
    this.#stopWhenReady = false;
    this.#preview = "";
    this.#gestureAt = this.#deps.now();
    this.#set("requesting");
    let recorder: DictationRecorder;
    try {
      const onPreview = (text: string) => {
        if (run !== this.#run) return;
        const next = text.trim();
        if (next === this.#preview) return;
        this.#preview = next;
        this.#host.requestUpdate();
      };
      recorder = await (this.#deps.open ?? openBrowserDictation)({ onPreview });
    } catch (error) {
      if (run !== this.#run) return;
      const setup = setupMessage(error);
      if (setup) {
        this.#phase = "idle";
        this.#held = false; this.#latched = false; this.#stopWhenReady = false;
        this.#host.requestUpdate();
        this.#deps.onNeedsSetup?.(setup);
        return;
      }
      const message = error instanceof Error && error.message ? error.message : DICTATION_FAILED;
      this.#fail(message);
      return;
    }
    if (run !== this.#run) { recorder.cancel(); return; }
    this.#recorder = recorder;
    this.#set("recording");
    if (this.#stopWhenReady) void this.#finish();
  }

  async #finish(): Promise<void> {
    const recorder = this.#recorder;
    if (!recorder) return;
    const run = this.#run;
    if (this.#deps.now() - this.#gestureAt < SHORT_PRESS_MS) { this.cancel(); return; }
    this.#recorder = undefined;
    this.#held = false;
    this.#latched = false;
    this.#set("transcribing");
    let text: string;
    try {
      text = await recorder.stop();
    } catch (error) {
      if (run === this.#run) this.#fail(error instanceof Error && error.message ? error.message : DICTATION_FAILED);
      return;
    }
    if (run !== this.#run) return;
    const spoken = text.trim();
    if (!spoken) { this.#fail(NOTHING_HEARD); return; }
    this.#phase = "idle";
    this.#preview = "";
    this.#deps.insert(spoken);
    this.#host.requestUpdate();
  }

  #fail(message: string): void {
    this.#recorder?.cancel();
    this.#recorder = undefined;
    this.#held = false; this.#latched = false; this.#stopWhenReady = false;
    this.#preview = "";
    this.#error = message;
    this.#set("error");
  }

  #set(phase: DictationPhase): void {
    this.#phase = phase;
    this.#host.requestUpdate();
  }
}
