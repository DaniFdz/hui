/** Fake microphone and `MediaRecorder` for dictation's tests: a recording is driven by hand, with a clock they set. */
import type { RecorderConstructor, RecorderEngine, RecorderPlatform, RecorderStream } from "./recorder.ts";

export class FakeTrack {
  stopped = 0;
  stop(): void { this.stopped += 1; }
}

export class FakeEngine implements RecorderEngine {
  static supported = new Set<string>();
  static instances: FakeEngine[] = [];
  static isTypeSupported(type: string): boolean { return FakeEngine.supported.has(type); }
  state = "inactive";
  mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  timeslice: number | undefined;
  readonly options: { mimeType?: string } | undefined;
  constructor(readonly stream: RecorderStream, options?: { mimeType?: string }) {
    this.options = options;
    this.mimeType = options?.mimeType ?? "";
    FakeEngine.instances.push(this);
  }
  start(timeslice?: number): void { this.state = "recording"; this.timeslice = timeslice; }
  /** A browser asks for the audio it holds; a device that has not produced a frame yet answers with nothing. */
  requestData(): void {}
  /** A chunk the browser would deliver while recording. */
  emit(size: number): void { this.ondataavailable?.({ data: new Blob([new Uint8Array(size).fill(1)], { type: this.mimeType }) }); }
  /** The real recorder flushes a last chunk, then reports it stopped. */
  stop(): void {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob([new Uint8Array(4).fill(2)], { type: this.mimeType }) });
    this.onstop?.();
  }
  fail(): void { this.state = "inactive"; this.onerror?.(new Event("error")); }
}

export type FakeMicrophone = {
  platform: RecorderPlatform;
  tracks: FakeTrack[];
  clock: { now: number };
  /** Settle the pending `getUserMedia`, when it was set to wait. */
  grant(): void;
  deny(error: unknown): void;
  engines(): FakeEngine[];
};

/** A platform whose microphone grants at once, or waits for `grant()`/`deny()` when `waits` is set. */
export function fakeMicrophone(options: { waits?: boolean; denied?: unknown; context?: { secure: boolean; desktop: boolean }; types?: string[] } = {}): FakeMicrophone {
  FakeEngine.instances = [];
  FakeEngine.supported = new Set(options.types ?? ["audio/webm;codecs=opus"]);
  const tracks: FakeTrack[] = [];
  const clock = { now: 1_000 };
  let settle: { resolve(stream: RecorderStream): void; reject(error: unknown): void } | undefined;
  const open = (): RecorderStream => {
    const track = new FakeTrack();
    tracks.push(track);
    return { getTracks: () => [track] };
  };
  const platform: RecorderPlatform = {
    getUserMedia: async () => {
      if (options.denied !== undefined) throw options.denied;
      if (!options.waits) return open();
      return new Promise<RecorderStream>((resolve, reject) => { settle = { resolve, reject }; });
    },
    MediaRecorder: FakeEngine as unknown as RecorderConstructor,
    now: () => clock.now,
    context: () => options.context ?? { secure: true, desktop: false },
  };
  return {
    platform, tracks, clock,
    grant: () => settle?.resolve(open()),
    deny: (error) => settle?.reject(error),
    engines: () => FakeEngine.instances,
  };
}
