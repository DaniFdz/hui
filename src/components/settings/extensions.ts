/**
 * Settings → Extensions: the installed gateway modules, their state and their enable switch. The gateway owns the
 * list and the enable store; this page reads them, toggles one, and shows the state that came back.
 */
import { LitElement, html, nothing } from "lit";

import { loadExtensions, reloadExtension, setExtensionEnabled } from "../../api/extensions.ts";
import type { ExtensionStatus } from "../../api/schema/extensions.ts";
import {
  EXTENSION_EMPTY_NOTE, EXTENSION_STATE_LABEL, EXTENSION_TRUST_NOTE, extensionRoutesSummary, extensionToggleLabel,
} from "../../lib/extensions/presentation.ts";
import { requestOpenExtensionPanel } from "../../lib/extensions/open-panel.ts";
import {
  renderSettingsAction, renderSettingsRow, renderSettingsSection, renderSettingsState, renderSettingsStatus, renderSettingsSwitch,
  type SettingsTone,
} from "../../views/settings-layout.ts";

const TONE: Readonly<Record<ExtensionStatus["state"], SettingsTone>> = {
  loaded: "ok",
  disabled: "muted",
  failed: "danger",
  missing: "warn",
};

export class HuiExtensionsSettings extends LitElement {
  static override properties = { panelAvailable: { type: Boolean } };
  declare panelAvailable: boolean;

  #extensions: ExtensionStatus[] = [];
  #storeError = "";
  #loading = true;
  #error = "";
  #busy = new Set<string>();
  #request = 0;

  override createRenderRoot() { return this; }
  override connectedCallback() { super.connectedCallback(); void this.#refresh(); }
  override disconnectedCallback() { super.disconnectedCallback(); this.#request++; }

  async #refresh() {
    const request = ++this.#request;
    try {
      const { extensions, storeError } = await loadExtensions();
      if (request !== this.#request) return;
      this.#extensions = extensions;
      this.#storeError = storeError ?? "";
      this.#error = "";
    } catch (error) {
      if (request !== this.#request) return;
      this.#error = error instanceof Error ? error.message : "Extensions could not be loaded.";
    }
    if (request !== this.#request) return;
    this.#loading = false;
    this.requestUpdate();
  }

  #openPanel(extension: ExtensionStatus) {
    const icon = extension.panel?.icon;
    if (!requestOpenExtensionPanel(this, { id: extension.id, ...(icon ? { icon } : {}) })) this.#error = "Open a conversation first.";
  }

  async #reload(extension: ExtensionStatus) {
    this.#busy.add(extension.id);
    this.#error = "";
    this.requestUpdate();
    try {
      const status = await reloadExtension(extension.id);
      this.#extensions = this.#extensions.map((entry) => entry.id === status.id ? status : entry);
      this.dispatchEvent(new CustomEvent("hui-extensions-changed", { bubbles: true, composed: true }));
    } catch (error) {
      this.#error = error instanceof Error ? error.message : "That extension could not be reloaded.";
    } finally {
      this.#busy.delete(extension.id);
      this.requestUpdate();
    }
  }

  async #toggle(extension: ExtensionStatus, enabled: boolean) {
    this.#busy.add(extension.id);
    this.#error = "";
    this.requestUpdate();
    try {
      const status = await setExtensionEnabled(extension.id, enabled);
      this.#extensions = this.#extensions.map((entry) => entry.id === status.id ? status : entry);
      this.dispatchEvent(new CustomEvent("hui-extensions-changed", { bubbles: true, composed: true }));
    } catch (error) {
      this.#error = error instanceof Error ? error.message : "That extension could not be changed.";
    } finally {
      this.#busy.delete(extension.id);
      this.requestUpdate();
    }
  }

  #contributions(extension: ExtensionStatus) {
    const prompt = extension.prompt ?? [];
    const tools = extension.tools ?? [];
    if (prompt.length === 0 && tools.length === 0) return nothing;
    return renderSettingsRow({
      stacked: true,
      data: { "data-testid": "extension-contributions" },
      description: html`<details class="extension-contributions">
        <summary class="extension-contributions__summary">Prompt and tools</summary>
        ${prompt.map((section) => html`<details data-testid="extension-prompt">
          <summary class="extension-contributions__subsection">${section.title} · ${section.text.length} characters</summary>
          <pre class="extension-contributions__text">${section.text}</pre>
        </details>`)}
        ${tools.map((tool) => html`<span class="extension-contributions__tool" data-testid="extension-tool"><code>${tool.runtimeName}</code> · ${tool.description}</span>`)}
      </details>`,
    });
  }

  #renderExtension(extension: ExtensionStatus) {
    return html`${renderSettingsRow({
      data: { "data-extension-row": extension.id, "data-testid": "extension-row" },
      title: html`${extension.name} ${renderSettingsStatus({
        tone: TONE[extension.state],
        label: EXTENSION_STATE_LABEL[extension.state],
        role: "note",
        data: { "data-extension-state": extension.state, "data-testid": "extension-state" },
      })}`,
      description: html`<code>${extension.id}</code>${extension.description ? html` · ${extension.description}` : nothing}${extension.version ? html` · v${extension.version}` : nothing}${extension.engines ? html` · HUI ${[extension.engines.min ? `>=${extension.engines.min}` : "", extension.engines.max ? `<=${extension.engines.max}` : ""].filter(Boolean).join(" ")}` : nothing}${extension.mode === "process" ? html` · process${extension.restarts ? ` · ${extension.restarts} restart${extension.restarts === 1 ? "" : "s"}` : ""}` : nothing}${extension.reloadedAt ? html`<br /><span data-extension-reloaded>Reloaded ${new Date(extension.reloadedAt).toLocaleTimeString()}</span>` : nothing}${extension.page ? html`<br /><span data-extension-page data-testid="extension-page-info">Page · ${extension.page.title}</span>` : nothing}<br /><span data-extension-routes>${extensionRoutesSummary(extension.routes)}</span>${extension.error ? html`<br /><span role="alert" data-extension-error data-testid="extension-error">${extension.error}</span>` : nothing}`,
      controlClassName: "jira-settings__actions",
      control: html`${extension.enabled && (extension.state === "loaded" || extension.state === "failed") ? renderSettingsAction({
        label: "Reload",
        size: "sm",
        disabled: this.#busy.has(extension.id),
        data: { "data-extension-reload": extension.id },
        onClick: () => void this.#reload(extension),
      }) : nothing}${extension.panel ? renderSettingsAction({
        label: "Open panel",
        size: "sm",
        disabled: !this.panelAvailable || extension.state !== "loaded",
        tooltip: this.panelAvailable ? `Open ${extension.panel.title}` : "Open a conversation first",
        data: { "data-extension-open": extension.id },
        onClick: () => this.#openPanel(extension),
      }) : nothing}${renderSettingsSwitch({ label: extensionToggleLabel(extension), checked: extension.enabled, onChange: (checked) => void this.#toggle(extension, checked), disabled: this.#busy.has(extension.id) })}`,
    })}${this.#contributions(extension)}`;
  }

  override render() {
    return renderSettingsSection({
      card: "none",
      reason: "an extension's row is followed by the prompt sections and tools it contributes, which a shared card would box with the next extension's",
      data: { "data-settings-extensions": true, "data-testid": "settings-extensions" },
      heading: "Gateway extensions",
      description: html`Local modules that add JSON routes to the gateway, installed under <code>~/.config/hui/extensions</code> and off until enabled. ${EXTENSION_TRUST_NOTE}`,
      actions: renderSettingsAction({ label: "Refresh", size: "sm", disabled: this.#loading, onClick: () => void this.#refresh() }),
      body: html`
        ${this.#storeError ? html`<p class="jira-settings__error" role="alert" data-extensions-store-error data-testid="extensions-store-error">The enable list could not be read: ${this.#storeError}</p>` : nothing}
        ${this.#error ? html`<p class="jira-settings__error" role="alert">${this.#error}</p>` : nothing}
        ${this.#loading
          ? renderSettingsState({ kind: "loading", content: "Reading extensions…" })
          : this.#extensions.length === 0
            ? renderSettingsState({ kind: "empty", content: EXTENSION_EMPTY_NOTE, data: { "data-extensions-empty": true, "data-testid": "extensions-empty" } })
            : this.#extensions.map((extension) => this.#renderExtension(extension))}`,
    });
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-extensions-settings")) {
  customElements.define("hui-extensions-settings", HuiExtensionsSettings);
}
