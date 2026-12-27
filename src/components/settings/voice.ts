/**
 * Settings → Voice: the speech service's setup on this machine (accept the voices' licence and download 1.1 GB,
 * progress, running state, removing the models again), and the operator's voice preferences (the voice, its language,
 * speed and the pause before an utterance is sent). The status is polled while this page is open; preferences save
 * through the page's callback like every other Settings section.
 */
import { LitElement, html, nothing } from "lit";
import type { VoiceStatus } from "../../api/schema/voice.ts";
import { downloadVoiceModels, loadVoiceStatus, removeVoiceModels, speakVoice } from "../../api/voice.ts";
import { loadViewAssets } from "../../lib/view-assets.ts";
import type { Settings } from "../../lib/settings/settings.ts";
import {
  renderSettingsAction, renderSettingsChoice, renderSettingsRow, renderSettingsSection,
} from "../../views/settings-layout.ts";

loadViewAssets(() => import("../../styles/voice-mode.css"));

const SPEEDS = [0.75, 1, 1.05, 1.25, 1.5];
const PAUSES = [0.5, 0.8, 1.2, 2];
const PREVIEW_TEXT = "Hi, this is how I sound in HUI.";
const GIGABYTE = 1e9;
const LICENCE_URL = "https://github.com/badlogic/pi-roam-voice/blob/main/licenses/supertonic-3-OpenRAIL-M.txt";
const NOTICES_URL = "https://github.com/badlogic/pi-roam-voice/blob/main/THIRD-PARTY-NOTICES.md";

function languageLabel(status: VoiceStatus): string {
  const entry = status.languages.find((language) => language.id === status.defaultLanguage);
  return entry?.name ?? status.defaultLanguage;
}


/** The voice picker's value and rows, or undefined until the speech service reports its voices. Mounting the picker
 * only then, with its value already chosen, keeps it from drawing an empty placeholder after the service answers. */
export function voicePicker(status: VoiceStatus | undefined, saved: string): { value: string; options: { value: string; label: string }[] } | undefined {
  const voices = status?.voices ?? [];
  if (!voices.length) return undefined;
  const value = saved || status?.defaultVoice || voices[0]?.id || "";
  const options = voices.map((voice) => ({
    value: voice.id,
    label: voice.id === status?.defaultVoice ? `${voice.name} (default)` : voice.name,
  }));
  if (value && !options.some((option) => option.value === value)) options.push({ value, label: value });
  return { value, options };
}

export class HuiVoiceSettings extends LitElement {
  #voice: Settings["voice"] = { voice: "", language: "", speed: 1.05, pause: 0.8 };
  #status: VoiceStatus | undefined;
  #loading = true;
  #busy = false;
  #previewing = false;
  #confirmRemove = false;
  #loadError = "";
  #actionError = "";
  #request = 0;
  #poll: ReturnType<typeof setTimeout> | undefined;
  onChangeVoice: ((next: Settings["voice"]) => void) | undefined;

  get voice(): Settings["voice"] {
    return this.#voice;
  }
  set voice(value: Settings["voice"]) {
    this.#voice = value;
    this.requestUpdate();
  }

  override createRenderRoot() { return this; }

  override connectedCallback() {
    super.connectedCallback();
    void this.#load();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.#request++;
    if (this.#poll) clearTimeout(this.#poll);
    this.#poll = undefined;
  }

  #schedule(): void {
    if (this.#poll) clearTimeout(this.#poll);
    const waiting = this.#status?.state === "downloading" || this.#status?.state === "starting";
    this.#poll = this.isConnected ? setTimeout(() => void this.#load(), waiting ? 1_000 : 4_000) : undefined;
  }

  async #load(): Promise<void> {
    const request = ++this.#request;
    try {
      const status = await loadVoiceStatus();
      if (request !== this.#request) return;
      this.#status = status;
      this.#loadError = "";
    } catch (error) {
      if (request === this.#request) this.#loadError = error instanceof Error ? error.message : "The speech service status could not be read.";
    } finally {
      if (request === this.#request) {
        this.#loading = false;
        this.requestUpdate();
        this.#schedule();
      }
    }
  }

  async #download(): Promise<void> {
    this.#busy = true;
    this.#actionError = "";
    this.requestUpdate();
    try {
      this.#status = await downloadVoiceModels();
    } catch (error) {
      this.#actionError = error instanceof Error ? error.message : "The speech models could not be downloaded.";
    } finally {
      this.#busy = false;
      this.requestUpdate();
      this.#schedule();
    }
  }

  async #remove(): Promise<void> {
    this.#busy = true;
    this.#actionError = "";
    this.requestUpdate();
    try {
      this.#status = await removeVoiceModels();
      this.#confirmRemove = false;
    } catch (error) {
      this.#actionError = error instanceof Error ? error.message : "The downloaded speech models could not be removed.";
    } finally {
      this.#busy = false;
      this.requestUpdate();
      this.#schedule();
    }
  }

  async #preview(): Promise<void> {
    const status = this.#status;
    if (!status || status.state !== "ready") return;
    this.#previewing = true;
    this.#actionError = "";
    this.requestUpdate();
    try {
      const audio = await speakVoice(PREVIEW_TEXT, {
        voice: this.#voice.voice || status.defaultVoice,
        speed: this.#voice.speed,
        language: this.#voice.language || status.defaultLanguage,
      });
      const url = URL.createObjectURL(new Blob([audio], { type: "audio/wav" }));
      const player = new Audio(url);
      const release = () => URL.revokeObjectURL(url);
      player.addEventListener("ended", release, { once: true });
      player.addEventListener("error", release, { once: true });
      await player.play().catch((error: unknown) => {
        release();
        throw error;
      });
    } catch (error) {
      this.#actionError = error instanceof Error ? error.message : "The voice could not be played.";
    } finally {
      this.#previewing = false;
      this.requestUpdate();
    }
  }

  #set(next: Partial<Settings["voice"]>): void {
    this.onChangeVoice?.({ ...this.#voice, ...next });
  }

  #renderVoiceOptions(status: VoiceStatus | undefined) {
    const choice = voicePicker(status, this.#voice.voice);
    // The picker mounts only once the voices are known, so it starts on the chosen voice rather than moving there
    // from an empty placeholder after the service answers.
    if (!choice) return html`<span class="voice-settings__placeholder">Available once the speech service is ready</span>`;
    return renderSettingsChoice({
      label: "Voice",
      ...choice,
      onChange: (value) => this.#set({ voice: value }),
    });
  }

  #renderLanguageOptions(status: VoiceStatus | undefined) {
    const languages = status?.languages ?? [];
    const options = [{ value: "", label: status?.defaultLanguage ? `Service default (${languageLabel(status)})` : "Service default" }];
    for (const language of languages) options.push({ value: language.id, label: language.name });
    const current = this.#voice.language;
    if (current && !options.some((option) => option.value === current)) options.push({ value: current, label: current });
    return renderSettingsChoice({ label: "Language", value: current, options, onChange: (value) => this.#set({ language: value }) });
  }

  #renderSpeed() {
    const options = SPEEDS.map((speed) => ({ value: String(speed), label: `${speed}×` }));
    const current = String(this.#voice.speed);
    if (!options.some((option) => option.value === current)) options.push({ value: current, label: `${current}×` });
    return renderSettingsChoice({ label: "Speed", value: current, options, onChange: (value) => this.#set({ speed: Number(value) }) });
  }

  #renderPause() {
    const options = PAUSES.map((pause) => ({ value: String(pause), label: `${pause} s` }));
    const current = String(this.#voice.pause);
    if (!options.some((option) => option.value === current)) options.push({ value: current, label: `${current} s` });
    return renderSettingsChoice({ label: "Pause before sending", value: current, options, onChange: (value) => this.#set({ pause: Number(value) }) });
  }

  #renderService() {
    const status = this.#status;
    if (this.#loading && !status) return html`<p class="voice-settings__note" role="status">Checking the speech service…</p>`;
    if (!status) {
      return html`<p class="voice-settings__error" role="alert">${this.#loadError || "The speech service status is unavailable."}</p>`;
    }
    if (status.where === "external") {
      const labels: Record<VoiceStatus["state"], string> = {
        unset: "Not configured", starting: "Starting", downloading: "Downloading its models",
        ready: "Ready", failed: "Not answering",
      };
      return html`<div class="voice-settings__status">
        <span class="voice-settings__state">${labels[status.state]}</span>
        <p class="voice-settings__note">HUI uses a speech server configured outside this page (HUI_SPEECH_URL). Its models and licence acceptance are managed there.</p>
        ${status.state === "ready" ? html`<span class="voice-settings__meta">${status.version ? `pi-speech ${status.version} · ` : ""}${status.voices.length} voices · ${status.languages.length} languages</span>` : nothing}
        ${status.error ? html`<p class="voice-settings__error" role="alert">${status.error}</p>` : nothing}
      </div>`;
    }
    if (status.state === "unset") {
      return html`<div class="voice-settings__status">
        <span class="voice-settings__state">Not set up</span>
        <p class="voice-settings__note">Voice mode needs its speech server, voices and speech recognizer: 1.1 GB, downloaded once into HUI's cache folder on this machine. What you say is turned into text here and never leaves this machine.</p>
        <p class="voice-settings__note">The voices are Supertonic 3 by Supertone, under the OpenRAIL-M licence. Nobody may use them to:</p>
        <ul class="voice-settings__license">
          <li>break the law, or harm, exploit or harass anyone</li>
          <li>spread false information, or imitate a person without their consent</li>
          <li>publish speech without saying that a machine made it</li>
          <li>give medical advice or interpret medical results</li>
          <li>discriminate, decide about people's rights automatically, or serve justice, police, immigration or asylum work</li>
        </ul>
        <p class="voice-settings__note">This holds for everyone who uses voice mode on this HUI. The licence's own words count: <a href=${LICENCE_URL} target="_blank" rel="noopener noreferrer">Supertonic 3 licence (OpenRAIL-M)</a> · <a href=${NOTICES_URL} target="_blank" rel="noopener noreferrer">Parakeet and third-party notices</a>.</p>
        <div class="voice-settings__actions">
          ${renderSettingsAction({ label: this.#busy ? "Starting…" : "Accept and download 1.1 GB", variant: "primary", disabled: this.#busy, onClick: () => void this.#download() })}
        </div>
      </div>`;
    }
    if (status.state === "downloading") {
      const percent = status.total > 0 ? Math.min(100, Math.floor((status.done / status.total) * 100)) : 0;
      const gigabytes = status.total > 0 ? (status.total / GIGABYTE).toFixed(1) : "1.1";
      return html`<div class="voice-settings__status">
        <span class="voice-settings__state" id="voice-download-state">Downloading voice mode</span>
        <progress class="voice-settings__meter" max="100" .value=${percent} aria-labelledby="voice-download-state"></progress>
        <span class="voice-settings__meta">${percent}% of ${gigabytes} GB downloaded</span>
        <p class="voice-settings__note">Downloaded once. You can close this page; voice mode starts listening when it is ready.</p>
      </div>`;
    }
    if (status.state === "starting") {
      return html`<div class="voice-settings__status">
        <span class="voice-settings__state">Starting the speech server…</span>
        <p class="voice-settings__note">The voices and the recognizer load on first use. This takes a moment on the CPU; no GPU is needed.</p>
      </div>`;
    }
    if (status.state === "failed") {
      return html`<div class="voice-settings__status">
        <span class="voice-settings__state">The speech server failed</span>
        ${status.error ? html`<p class="voice-settings__error" role="alert">${status.error}</p>` : nothing}
        <p class="voice-settings__note">HUI tries again by itself and resumes the download where it stopped.</p>
      </div>`;
    }
    return html`<div class="voice-settings__status">
      <span class="voice-settings__state">Running</span>
      <span class="voice-settings__meta">${status.version ? `pi-speech ${status.version} · ` : ""}${status.voices.length} voices · ${status.languages.length} languages</span>
      <p class="voice-settings__note">Listens on 127.0.0.1 only. The models sit in memory while voice mode is in use and unload after ten idle minutes.</p>
      ${this.#confirmRemove
        ? html`<div class="voice-settings__actions">
            <span class="voice-settings__note">Stop the speech server and delete its downloaded models? Voice mode asks for the licence again next time.</span>
            ${renderSettingsAction({ label: this.#busy ? "Removing…" : "Remove", variant: "danger", disabled: this.#busy, onClick: () => void this.#remove() })}
            ${renderSettingsAction({ label: "Cancel", disabled: this.#busy, onClick: () => { this.#confirmRemove = false; this.requestUpdate(); } })}
          </div>`
        : html`<div class="voice-settings__actions">
            ${renderSettingsAction({ label: "Remove downloaded models", disabled: this.#busy, onClick: () => { this.#confirmRemove = true; this.requestUpdate(); } })}
          </div>`}
    </div>`;
  }

  override render() {
    const status = this.#status;
    const ready = status?.state === "ready";
    const error = this.#actionError || this.#loadError;
    return html`<div class="voice-settings">
      ${renderSettingsSection({
        section: "voice",
        heading: "Voice",
        description: "Talk to an agent in any session: the microphone beside Send streams what you say to the local speech server, each finished utterance is sent as your message, and the agent's answers are read aloud sentence by sentence. Talking over an answer stops it; saying “stop” stops the agent. While voice mode is on, the agent is asked to answer in short spoken sentences.",
        body: html`
          ${renderSettingsRow({
            title: "Voice",
            description: "The voice that reads the agent's answers, in every conversation.",
            control: html`<span class="voice-settings__row-value">${this.#renderVoiceOptions(status)}${renderSettingsAction({
              label: this.#previewing ? "Saying…" : "Play voice", size: "sm", disabled: !ready || this.#previewing, className: "voice-settings__preview", onClick: () => void this.#preview(),
            })}</span>`,
          })}
          ${renderSettingsRow({
            title: "Language",
            description: "The language the voice speaks, and the one the agent is asked to answer in while voice mode is on.",
            control: this.#renderLanguageOptions(status),
          })}
          ${renderSettingsRow({ title: "Speed", description: "How fast the voice reads answers.", control: this.#renderSpeed() })}
          ${renderSettingsRow({ title: "Pause before sending", description: "How long you can pause before what you said is sent as your message.", control: this.#renderPause() })}
        `,
      })}
      ${renderSettingsSection({
        section: "speech",
        heading: "Speech service",
        description: "Speech to text with Silero VAD and Parakeet TDT 0.6B v3, and text to speech with Supertonic 3, on the CPU. HUI runs pi-speech on this machine, on 127.0.0.1 only.",
        body: this.#renderService(),
      })}
      ${error ? html`<p class="voice-settings__error" role="alert">${error}</p>` : nothing}
      <p class="voice-settings__note">Turn voice mode on with the microphone beside Send in a session. Speak; each pause sends what you said. Talk over an answer to stop it, or say “stop” to stop the agent. Tap the orb to stop the reading; tap it again to turn voice mode off.</p>
    </div>`;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-voice-settings")) {
  customElements.define("hui-voice-settings", HuiVoiceSettings);
}
