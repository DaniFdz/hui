/**
 * Settings → Tools → Dictation: which provider turns the microphone's recordings into text, with which model and in
 * which language. The page passes the setting in and saves it; whether dictation can run now comes from
 * `/__hui/transcriptions`, which names the protocol and model and never a credential. The status exposes the provider's
 * protocol, not the list of PI's providers, so the provider is "Automatic" (blank) or a PI provider id typed by the
 * operator, or `whisper-cpp`, which runs the command the page then asks for on the gateway machine.
 */
import { LitElement, html, nothing, type PropertyValues } from "lit";
import { getTranscriptionStatus, type TranscriptionStatus } from "../../api/transcriptions.ts";
import { voiceLanguage, voiceLanguageName } from "../../lib/voice/languages.ts";
import { DEFAULT_DICTATION_SETTINGS, type DictationSettings } from "../../lib/settings/settings.ts";
import {
  renderSettingsChoice, renderSettingsInput, renderSettingsRow, renderSettingsSection, renderSettingsState,
  renderSettingsStatus,
} from "../../views/settings-layout.ts";

/** The language picker's rows: automatic detection first, then the codes the gateway accepts by name. A saved code the
 * gateway no longer lists stays a row, so the picker never shows a value it cannot name. */
export function dictationLanguageOptions(offered: readonly string[], saved: string): { value: string; label: string }[] {
  const codes = new Set<string>();
  for (const code of [...offered, saved]) {
    const known = voiceLanguage(code);
    if (known) codes.add(known);
  }
  const named = [...codes].map((code) => ({ value: code, label: voiceLanguageName(code as never) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return [{ value: "", label: "Detect automatically" }, ...named];
}

/** What the state slot says: the provider and model that will transcribe, or the gateway's reason it cannot. */
export function dictationAvailability(status: TranscriptionStatus): { available: boolean; text: string } {
  if (status.available && status.provider === "whisper-cpp") {
    return { available: true, text: `Dictation is available through the local command ${status.model ?? "whisper-cpp"}, which runs on the gateway machine with the recording as its stdin.` };
  }
  if (status.available) {
    const where = status.provider ? ` through the ${status.provider} protocol` : "";
    return { available: true, text: `Dictation is available${where}, with the ${status.model ?? "whisper-1"} model.` };
  }
  return { available: false, text: status.reason ?? "Dictation is not available." };
}

export class HuiDictationSettings extends LitElement {
  static override properties = {
    settings: { attribute: false },
    onChange: { attribute: false },
  };
  declare settings: DictationSettings;
  declare onChange: (next: DictationSettings) => Promise<unknown> | void;
  #status: TranscriptionStatus | undefined;
  #error = "";
  #request = 0;

  constructor() {
    super();
    this.settings = DEFAULT_DICTATION_SETTINGS;
    this.onChange = () => undefined;
  }

  override createRenderRoot() { return this; }

  override connectedCallback() {
    super.connectedCallback();
    void this.#load();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.#request++;
  }

  /** A saved provider or model changes what is available, so the page asks again once it changes. */
  override willUpdate(changed: PropertyValues<this>) {
    const before = changed.get("settings");
    if (before && (before.provider !== this.settings.provider || before.model !== this.settings.model || before.command !== this.settings.command)) void this.#load();
  }

  async #load() {
    const request = ++this.#request;
    try {
      const status = await getTranscriptionStatus();
      if (request !== this.#request) return;
      this.#status = status;
      this.#error = "";
    } catch (error) {
      if (request !== this.#request) return;
      this.#error = error instanceof Error ? error.message : "Dictation's availability could not be read.";
    }
    this.requestUpdate();
  }

  #set(next: Partial<DictationSettings>) {
    void this.onChange({ ...this.settings, ...next });
  }

  #state() {
    if (this.#error) return renderSettingsState({ kind: "error", content: this.#error, retry: { label: "Check again", size: "sm", onClick: () => void this.#load() } });
    if (!this.#status) return renderSettingsState({ kind: "loading", content: "Checking dictation…" });
    const { available, text } = dictationAvailability(this.#status);
    return available
      ? renderSettingsStatus({ tone: "ok", label: text, data: { "data-dictation-available": "true" } })
      : renderSettingsState({ kind: "notice", content: text, data: { "data-dictation-available": "false" } });
  }

  override render() {
    const settings = this.settings;
    return renderSettingsSection({
      className: "hui-dictation-settings",
      section: "dictation",
      heading: "Dictation",
      description: "The microphone in the composer turns what you say into text for you to read and send. The recording goes to the provider below, and that provider's own retention applies. HUI keeps no copy. Automatic uses the first provider PI already has with a base URL and sign-in; to pick one, type its PI provider id.",
      body: html`
        ${renderSettingsRow({ title: "Availability", description: "Whether dictation can transcribe right now, and with what.", control: this.#state() })}
        ${renderSettingsRow({
          title: "Provider",
          description: "Blank is Automatic. Otherwise a PI provider id, such as openai, or whisper-cpp to run a command on the gateway machine.",
          as: "label",
          control: renderSettingsInput({
            label: "Dictation provider",
            value: settings.provider === "auto" ? "" : settings.provider,
            placeholder: "Automatic",
            spellcheck: false,
            autocomplete: "off",
            data: { "data-hui-tooltip": "A PI provider id, or blank for Automatic" },
            onChange: (value) => this.#set({ provider: value.trim() === "" ? "auto" : value.trim().toLowerCase() }),
          }),
        })}
        ${settings.provider === "whisper-cpp" ? renderSettingsRow({
          title: "Command",
          description: "The program the gateway runs, with its arguments, such as whisper-cli -m /path/ggml-base.en.bin -f - -nt. It is split on spaces, with quotes and backslashes to keep one argument together, and no shell runs it. The recording is its stdin and its stdout is the text. It must read the recording's format itself; the type is in HUI_AUDIO_MIME.",
          as: "label",
          control: renderSettingsInput({
            label: "Dictation command",
            value: settings.command,
            placeholder: "whisper-cli -m /path/to/ggml-base.en.bin -f - -nt",
            spellcheck: false,
            autocomplete: "off",
            onChange: (value) => this.#set({ command: value.trim() }),
          }),
        }) : nothing}
        ${renderSettingsRow({
          title: "Model",
          description: "Blank is whisper-1.",
          as: "label",
          control: renderSettingsInput({
            label: "Dictation model",
            value: settings.model,
            placeholder: "whisper-1",
            spellcheck: false,
            autocomplete: "off",
            onChange: (value) => this.#set({ model: value.trim() }),
          }),
        })}
        ${renderSettingsRow({
          title: "Language",
          description: "Leave it on automatic to let the provider detect what you speak, or name one to keep it from guessing.",
          control: renderSettingsChoice({
            label: "Dictation language",
            value: settings.language,
            options: dictationLanguageOptions(this.#status?.languages ?? [], settings.language),
            searchable: true,
            searchPlaceholder: "Search languages",
            onChange: (value) => this.#set({ language: value }),
          }),
        })}`,
    });
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-dictation-settings")) customElements.define("hui-dictation-settings", HuiDictationSettings);
