/**
 * Speech playback for voice mode: each sentence's WAV is decoded and played in order through the same voice chain
 * pi-roam-voice uses (high-pass 150 Hz, low-pass 7.2 kHz, +3.5 dB presence at 2.6 kHz, compressor, gain 0.98). The
 * chain feeds an analyser for the orb's level and a muted script processor that gives the barge-in detector a
 * reference of what is playing (so the microphone's echo of the agent is not taken for a voice). Cancelling stops the
 * source and drops the queue; `unlock()` resumes the context in the click that turns voice mode on.
 */
const PCM_GAIN = 0.98;

export type PlaybackDeps = {
  log: (message: string) => void;
  setMicInputBlockedUntil: (time: number) => void;
  onSpeakingChange: (speaking: boolean) => void;
  onPlaybackAudio: (samples: Float32Array, sampleRate: number) => void;
  onLevel: (level: number) => void;
  onSentenceStart: (label: string) => void;
  onSentenceEnd: () => void;
  onContextState: (context: AudioContext) => void;
};

type Queued = { buffer: AudioBuffer; label: string };

export class SpeechPlayback {
  readonly #deps: PlaybackDeps;
  #audioContext: AudioContext | undefined;
  #input: AudioNode | undefined;
  #analyser: AnalyserNode | undefined;
  #output: GainNode | undefined;
  readonly #queue: Queued[] = [];
  #current: AudioBufferSourceNode | undefined;
  #currentLabel = "";
  #speaking = false;
  #generation = 0;
  #levelStop: (() => void) | undefined;

  constructor(deps: PlaybackDeps) {
    this.#deps = deps;
  }

  /** The playback context, created on first use. */
  context(): AudioContext {
    if (this.#audioContext) return this.#audioContext;
    const context = new AudioContext();
    this.#audioContext = context;
    context.onstatechange = () => this.#deps.onContextState(context);
    const input = context.createGain();
    const highpass = context.createBiquadFilter();
    highpass.type = "highpass";
    highpass.frequency.value = 150;
    const lowpass = context.createBiquadFilter();
    lowpass.type = "lowpass";
    lowpass.frequency.value = 7200;
    const presence = context.createBiquadFilter();
    presence.type = "peaking";
    presence.frequency.value = 2600;
    presence.Q.value = 0.9;
    presence.gain.value = 3.5;
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 12;
    compressor.ratio.value = 3;
    compressor.attack.value = 0.005;
    compressor.release.value = 0.12;
    const master = context.createGain();
    master.gain.value = PCM_GAIN;
    const output = context.createGain();
    output.gain.value = 1;
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    const reference = context.createGain();
    const referenceTap = context.createScriptProcessor(1024, 1, 1);
    const silentReference = context.createGain();
    silentReference.gain.value = 0;
    referenceTap.onaudioprocess = (event) => {
      const data = event.inputBuffer.getChannelData(0);
      this.#deps.onPlaybackAudio(data, event.inputBuffer.sampleRate);
    };
    input.connect(highpass);
    highpass.connect(lowpass);
    lowpass.connect(presence);
    presence.connect(compressor);
    compressor.connect(master);
    master.connect(output);
    output.connect(analyser);
    analyser.connect(context.destination);
    analyser.connect(reference);
    reference.connect(referenceTap);
    referenceTap.connect(silentReference);
    silentReference.connect(context.destination);
    this.#input = input;
    this.#output = output;
    this.#analyser = analyser;
    this.#deps.onContextState(context);
    return context;
  }

  /** Creates the playback context and unlocks it in a gesture: iOS Safari plays audio only after one. */
  unlock(): void {
    const context = this.context();
    void context.resume().catch(() => {});
    try {
      const silence = context.createBuffer(1, 1, context.sampleRate);
      const source = context.createBufferSource();
      source.buffer = silence;
      source.connect(context.destination);
      source.start();
    } catch (error) {
      this.#deps.log(`unlock failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  get existingContext(): AudioContext | undefined {
    return this.#audioContext;
  }

  get speaking(): boolean {
    return this.#speaking;
  }

  /** Decodes one WAV sentence and plays it after what is queued. */
  async enqueue(audio: ArrayBuffer, label: string): Promise<void> {
    const generation = this.#generation;
    const context = this.context();
    const buffer = await context.decodeAudioData(audio.slice(0));
    if (generation !== this.#generation) return;
    this.#queue.push({ buffer, label });
    if (!this.#speaking) this.#playNext();
  }

  /** Decodes and plays one WAV without queueing it (a voice preview). */
  async preview(audio: ArrayBuffer): Promise<void> {
    const context = this.context();
    const buffer = await context.decodeAudioData(audio.slice(0));
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.#input ?? context.destination);
    source.start();
  }

  #playNext(): void {
    const next = this.#queue.shift();
    if (!next) {
      this.#finish();
      return;
    }
    const context = this.context();
    void context.resume().catch(() => {});
    const source = context.createBufferSource();
    source.buffer = next.buffer;
    source.connect(this.#input ?? context.destination);
    this.#current = source;
    this.#currentLabel = next.label;
    source.onended = () => {
      if (this.#current !== source) return;
      this.#current = undefined;
      this.#deps.onSentenceEnd();
      if (this.#queue.length > 0) this.#playNext();
      else this.#finish();
    };
    if (!this.#speaking) {
      this.#speaking = true;
      this.#startLevelLoop();
      this.#deps.onSpeakingChange(true);
    }
    this.#deps.onSentenceStart(next.label);
    source.start();
  }

  #finish(): void {
    if (!this.#speaking) return;
    this.#speaking = false;
    this.#current = undefined;
    this.#currentLabel = "";
    this.#levelStop?.();
    this.#levelStop = undefined;
    this.#deps.onLevel(0);
    this.#deps.onSpeakingChange(false);
    this.#deps.setMicInputBlockedUntil(Date.now() + 500);
  }

  #startLevelLoop(): void {
    if (this.#levelStop) return;
    const analyser = this.#analyser;
    if (!analyser) return;
    const data = new Uint8Array(analyser.fftSize);
    let smoothed = 0;
    let stopped = false;
    let handle = 0;
    const tick = () => {
      if (stopped) return;
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (const sample of data) {
        const centered = (sample - 128) / 128;
        sum += centered * centered;
      }
      const rms = Math.sqrt(sum / data.length);
      const amplitude = Math.min(1, rms * 3.4);
      smoothed = smoothed * 0.55 + amplitude * 0.45;
      this.#deps.onLevel(smoothed);
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    this.#levelStop = () => {
      stopped = true;
      cancelAnimationFrame(handle);
    };
  }

  /** Mutes or unmutes the played voice without stopping the queue; unmuting resumes what is playing. */
  setMuted(muted: boolean): void {
    if (this.#output) this.#output.gain.value = muted ? 0 : 1;
  }

  /** Stops the current sentence and clears what was queued; the microphone stays blocked briefly (the room's echo). */
  cancelSpeech(reason: string): void {
    if (this.#speaking) this.#deps.log(`speech cancelled: ${reason}`);
    this.#stopCurrent();
    this.#deps.setMicInputBlockedUntil(Date.now() + 500);
  }

  /** Barge-in: stops at once and unblocks the microphone. */
  cancelSpeechForBargeIn(): void {
    this.#deps.log("speech cancelled: barge-in");
    this.#stopCurrent();
    this.#deps.setMicInputBlockedUntil(0);
  }

  #stopCurrent(): void {
    this.#generation += 1;
    this.#queue.length = 0;
    const source = this.#current;
    this.#current = undefined;
    if (source) {
      source.onended = null;
      try { source.stop(); } catch { /* already stopped */ }
      source.disconnect();
    }
    if (this.#currentLabel) {
      this.#currentLabel = "";
      this.#deps.onSentenceEnd();
    }
    this.#finish();
  }

  /** Closes the context when voice mode ends. */
  close(): void {
    this.#stopCurrent();
    const context = this.#audioContext;
    this.#audioContext = undefined;
    this.#input = undefined;
    this.#output = undefined;
    this.#analyser = undefined;
    this.#levelStop?.();
    this.#levelStop = undefined;
    if (context && context.state !== "closed") void context.close().catch(() => {});
  }
}
