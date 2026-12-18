/**
 * Settings → Tools → Browser. The switches, the path and the origin allowlist save through the shared settings store;
 * the gateway reports the process, its tabs and previews, which this page polls and captures while it is open. Site
 * secrets are their own list: names and origins come back from the gateway, values only ever go one way. An import of
 * an exported login is an action rather than a setting: the typed path goes to the gateway, which reads the file on
 * its own disk, and only a count of cookies and the domains they name come back.
 */
import { LitElement, html, nothing, type PropertyValues } from "lit";
import { keyed } from "lit/directives/keyed.js";
import type { BrowserSecretView, BrowserStatus, BrowserTabView } from "../../api/schema/browser.ts";
import { browserStatusLabel, browserVersionLabel } from "../../lib/browser-status.ts";
import { controlBrowser, importBrowserCookies, loadBrowserSecrets, loadBrowserStatus, previewBrowserTab, removeBrowserSecret, saveBrowserSecret } from "../../api/browser.ts";
import { DEFAULT_BROWSER_SETTINGS, type BrowserSettings } from "../../lib/settings/settings.ts";
import {
  renderSettingsForm, renderSettingsGroup, renderSettingsInput, renderSettingsRow, renderSettingsSection,
  renderSettingsStatus, renderSettingsSwitch, renderSettingsTextarea, renderSettingsValue,
} from "../../views/settings-layout.ts";
import { loadViewAssets } from "../../lib/view-assets.ts";

loadViewAssets(() => import("../../styles/tools.css"));

/** Tabs and state change as agents work; this page is the only reader. */
const POLL_MS = 4_000;

/** The route's own sentence for a path it will not accept (server/routes/browser.ts). Kept in step with it so an empty
 * field is refused here instead of costing a round-trip to say the same thing. */
export const COOKIE_PATH_SENTENCE = "Give an absolute path to the cookie file.";

/** What a submission sends: the path as typed but trimmed, or the refusal to show without asking the gateway. */
export function cookieImportPath(value: string): { path: string } | { error: string } {
  const path = value.trim();
  return path ? { path } : { error: COOKIE_PATH_SENTENCE };
}

/** The report's message as the lines to draw: it counts cookies, names domains, and says when they apply. Each line is
 * its own element because the text is the gateway's and its breaks are meaningful. */
export function cookieReportLines(message: string): string[] {
  return message.split("\n").map((line) => line.trimEnd()).filter((line) => line !== "");
}

export class HuiBrowserSettings extends LitElement {
  static override properties = {
    settings: { attribute: false },
    onChange: { attribute: false },
  };
  declare settings: BrowserSettings;
  declare onChange: (next: BrowserSettings) => Promise<unknown> | void;
  #status?: BrowserStatus;
  #loading = true;
  #busy = false;
  #error = "";
  #request = 0;
  #poll?: ReturnType<typeof setTimeout>;
  #secrets: BrowserSecretView[] | undefined;
  #secretError = "";
  /** Remounts the add form after a save so its value field is empty again. */
  #secretForm = 0;
  /** The last import's report, and the refusal of the last one. Neither is a setting, so neither is saved, and both
   * outlive the status poll that rewrites everything the gateway reports. */
  #cookieReport = "";
  #cookieError = "";
  #importing = false;
  /** Preview data URLs keyed by tab id, with the URL they were captured for. */
  readonly #previews = new Map<string, { url: string; image?: string; error?: string }>();

  constructor() {
    super();
    this.settings = DEFAULT_BROWSER_SETTINGS;
    this.onChange = () => undefined;
  }

  override createRenderRoot() { return this; }

  override connectedCallback() {
    super.connectedCallback();
    void this.#refresh();
    void this.#refreshSecrets();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.#request++;
    if (this.#poll) clearTimeout(this.#poll);
    this.#poll = undefined;
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("settings") && !this.settings) this.settings = DEFAULT_BROWSER_SETTINGS;
  }

  #schedule() {
    if (this.#poll) clearTimeout(this.#poll);
    this.#poll = this.isConnected ? setTimeout(() => void this.#refresh(), POLL_MS) : undefined;
  }

  /** keepError preserves the message of the action that triggered this read. */
  async #refresh(keepError = false) {
    const request = ++this.#request;
    try {
      const status = await loadBrowserStatus();
      if (request !== this.#request) return;
      this.#status = status;
      if (!keepError) this.#error = "";
      this.#syncPreviews(status.tabs);
    } catch (error) {
      if (request !== this.#request) return;
      this.#error = error instanceof Error ? error.message : "Browser status could not be loaded.";
    } finally {
      if (request === this.#request) {
        this.#loading = false;
        this.requestUpdate();
        this.#schedule();
      }
    }
  }

  /** Capture a tab when it first appears or navigates; drop closed tabs. */
  #syncPreviews(tabs: readonly BrowserTabView[]) {
    const open = new Set(tabs.map((tab) => tab.id));
    for (const id of this.#previews.keys()) if (!open.has(id)) this.#previews.delete(id);
    for (const tab of tabs) {
      if (this.#previews.get(tab.id)?.url !== tab.url) void this.#capture(tab);
    }
  }

  async #capture(tab: BrowserTabView) {
    const previous = this.#previews.get(tab.id);
    this.#previews.set(tab.id, { url: tab.url, ...(previous?.image ? { image: previous.image } : {}) });
    try {
      const image = await previewBrowserTab(tab.id);
      if (this.#previews.get(tab.id)?.url === tab.url) this.#previews.set(tab.id, { url: tab.url, image });
    } catch (error) {
      if (this.#previews.get(tab.id)?.url === tab.url) {
        this.#previews.set(tab.id, { url: tab.url, error: error instanceof Error ? error.message : "Preview unavailable." });
      }
    }
    this.requestUpdate();
  }

  async #save(next: BrowserSettings) {
    this.#error = "";
    this.requestUpdate();
    try {
      await this.onChange(next);
    } finally {
      await this.#refresh();
    }
  }

  async #control(action: "start" | "stop") {
    const request = ++this.#request;
    this.#busy = true;
    this.#error = "";
    this.requestUpdate();
    try {
      const status = await controlBrowser(action);
      if (request === this.#request) {
        this.#status = status;
        this.#syncPreviews(status.tabs);
      }
    } catch (error) {
      if (request === this.#request) {
        this.#error = error instanceof Error ? error.message : `The browser could not ${action}.`;
        // The gateway recorded the failure too; show its current state.
        void this.#refresh(true);
      }
    } finally {
      this.#busy = false;
      this.#loading = false;
      this.requestUpdate();
      if (request === this.#request) this.#schedule();
    }
  }

  #renderExecutable(status: BrowserStatus | undefined) {
    const settings = this.settings;
    const detail = !status
      ? "Leave empty to auto-detect Google Chrome, Brave, Microsoft Edge or Chromium."
      : status.executable
        ? html`${status.executable.source === "configured" ? "Using" : "Detected"} ${status.executable.name} · <code class="browser-settings__path">${status.executable.path}</code>`
        : html`<span class="browser-settings__problem">${status.executableError}</span>`;
    return renderSettingsRow({
      as: "form",
      className: "pi-install-form browser-settings__executable",
      onSubmit: (event: SubmitEvent) => {
        event.preventDefault();
        const value = String(new FormData(event.currentTarget as HTMLFormElement).get("executablePath") ?? "").trim();
        void this.#save({ ...settings, executablePath: value });
      },
      title: "Browser executable",
      description: html`${detail}`,
      control: html`${renderSettingsInput({
        label: "Browser executable",
        name: "executablePath",
        spellcheck: false,
        autocomplete: "off",
        placeholder: "Auto-detect",
        value: settings.executablePath,
      })}<button type="submit" class="btn">Save</button>`,
    });
  }

  /** The list is the browser's whole reach: a page outside it is refused, and a link that leaves it is stopped. */
  #renderOrigins() {
    const settings = this.settings;
    const count = settings.allowedOrigins.length;
    const description = count
      ? `${count} pattern${count === 1 ? "" : "s"}. A page outside them is refused, a link or redirect that leaves them is stopped and the tab is left blank, and a local file is refused. Subresources a page loads are not filtered.`
      : "Empty lets agents browse anywhere, which is the default. One pattern per line: example.com, example.com:8443, https://app.example.com, or *.example.com for subdomains only.";
    return renderSettingsRow({
      as: "form",
      className: "browser-settings__origins",
      onSubmit: (event: SubmitEvent) => {
        event.preventDefault();
        const raw = new FormData(event.currentTarget as HTMLFormElement).get("allowedOrigins");
        const patterns = String(raw ?? "").split(/[\n,]/u).map((pattern) => pattern.trim()).filter(Boolean);
        void this.#save({ ...settings, allowedOrigins: patterns });
      },
      title: "Allowed origins",
      description,
      stacked: true,
      control: html`${renderSettingsTextarea({
        label: "Allowed origins",
        id: "browser-allowed-origins",
        name: "allowedOrigins",
        rows: 4,
        spellcheck: false,
        placeholder: "example.com\n*.example.com",
        value: settings.allowedOrigins.join("\n"),
      })}<button type="submit" class="btn">Save origins</button>`,
    });
  }

  /**
   * An import is one action against the gateway's own disk: the path leaves exactly as typed, and nothing of a cookie
   * comes back. The field keeps its value so a corrected file can be retried without typing the path again.
   */
  async #importCookies(event: SubmitEvent) {
    event.preventDefault();
    const value = String(new FormData(event.currentTarget as HTMLFormElement).get("cookiesFile") ?? "");
    const target = cookieImportPath(value);
    this.#cookieReport = "";
    this.#cookieError = "error" in target ? target.error : "";
    if ("error" in target) {
      this.requestUpdate();
      return;
    }
    this.#importing = true;
    this.requestUpdate();
    try {
      this.#cookieReport = (await importBrowserCookies(target.path)).message;
      this.#cookieError = "";
    } catch (error) {
      this.#cookieError = error instanceof Error ? error.message : "The cookies could not be imported.";
    } finally {
      this.#importing = false;
      this.requestUpdate();
    }
  }

  /**
   * A login another browser exported, as an absolute path on this machine: only cookies are read, and the report below
   * counts them and names their domains. An action, so it writes no setting and the status poll leaves its answer alone.
   */
  #renderCookieImport() {
    return renderSettingsRow({
      as: "form",
      className: "pi-install-form browser-settings__cookies",
      onSubmit: (event: SubmitEvent) => void this.#importCookies(event),
      title: "Import cookies",
      description: html`The login another browser exported, as a Playwright <code>storageState</code> file or a list of cookies, by absolute path on this machine, so this HUI browser starts signed in. Only cookies are read; a file's <code>origins</code> are ignored. No cookie name or value comes back to this page: the line below only counts them and names their domains.${this.#cookieError ? html`<br /><span class="browser-settings__problem" role="alert">${this.#cookieError}</span>` : nothing}<div class="browser-settings__report" role="status">${cookieReportLines(this.#cookieReport).map((line) => html`<span>${line}</span>`)}</div>`,
      control: html`${renderSettingsInput({
        label: "Cookies file",
        name: "cookiesFile",
        spellcheck: false,
        autocomplete: "off",
        placeholder: "/home/you/cookies.json",
      })}<button type="submit" class="btn" ?disabled=${this.#importing}>Import cookies</button>`,
    });
  }

  async #refreshSecrets() {
    try {
      this.#secrets = await loadBrowserSecrets();
      this.#secretError = "";
    } catch (error) {
      this.#secretError = error instanceof Error ? error.message : "The site secrets could not be loaded.";
    } finally {
      this.requestUpdate();
    }
  }

  async #addSecret(event: SubmitEvent) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const name = String(data.get("name") ?? "").trim();
    const origin = String(data.get("origin") ?? "").trim();
    const value = String(data.get("value") ?? "");
    try {
      this.#secrets = await saveBrowserSecret({ name, origin, value });
      this.#secretError = "";
      this.#secretForm += 1;
    } catch (error) {
      this.#secretError = error instanceof Error ? error.message : "The secret could not be saved.";
    } finally {
      this.requestUpdate();
    }
  }

  async #removeSecret(name: string) {
    try {
      this.#secrets = await removeBrowserSecret(name);
      this.#secretError = "";
    } catch (error) {
      this.#secretError = error instanceof Error ? error.message : "The secret could not be removed.";
    } finally {
      this.requestUpdate();
    }
  }

  /** What is stored is a name and an origin; a value is write-only from here. */
  #renderSecrets() {
    const secrets = this.#secrets;
    return html`<h3 class="browser-settings__subheading">Site secrets</h3>
      ${renderSettingsForm({
        className: "browser-settings__secrets",
        onSubmit: (event: SubmitEvent) => void this.#addSecret(event),
        body: html`
          ${secrets === undefined
            ? renderSettingsRow({ description: "Loading…" })
            : secrets.length === 0
              ? renderSettingsRow({ description: "None stored. An agent can type one into a login field without ever seeing it, and this machine keeps it in a file only you can read." })
              : secrets.map((secret) => renderSettingsRow({
                  title: secret.name,
                  description: `${secret.origin}${secret.createdAt ? ` · stored ${new Date(secret.createdAt).toLocaleDateString()}` : ""}`,
                  control: html`<button type="button" class="btn btn--sm" @click=${() => void this.#removeSecret(secret.name)}>Delete ${secret.name}</button>`,
                }))}
          ${renderSettingsRow({
            title: "Add a site secret",
            description: html`The agent types it into a field whose page is exactly this origin, and its value never appears in the chat, a tool result or a log. Page script on that origin can still read the field once it is filled, so keep the origin allowlist narrow.${this.#secretError ? html`<br /><span class="browser-settings__problem">${this.#secretError}</span>` : nothing}`,
          })}
          ${keyed(this.#secretForm, html`
            ${renderSettingsRow({
              as: "label",
              title: "Secret name",
              description: "The name this list shows.",
              control: renderSettingsInput({ label: "Secret name", id: "browser-secret-name", name: "name", spellcheck: false, autocomplete: "off", placeholder: "github" }),
            })}
            ${renderSettingsRow({
              as: "label",
              title: "Secret origin",
              description: "The exact page origin the field is typed into.",
              control: renderSettingsInput({ label: "Secret origin", id: "browser-secret-origin", name: "origin", spellcheck: false, autocomplete: "off", placeholder: "https://github.com" }),
            })}
            ${renderSettingsRow({
              as: "label",
              title: "Secret value",
              description: "Write-only: saving it never shows it again.",
              control: renderSettingsInput({ label: "Secret value", id: "browser-secret-value", name: "value", type: "password", autocomplete: "new-password" }),
            })}
          `)}
          ${renderSettingsRow({ control: html`<button type="submit" class="btn">Add secret</button>` })}
        `,
      })}`;
  }

  #renderProcess(status: BrowserStatus) {
    const running = status.state === "running";
    const pending = status.state === "starting" || status.state === "stopping";
    const started = status.startedAt ? new Date(status.startedAt) : undefined;
    const description = running
      ? `${browserVersionLabel(status)} · ${status.mode === "windowed" ? "visible window" : "headless, no window"}${started ? ` · started ${started.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}`
      : "Starts when an agent opens a page and stops when its last tab closes. Stopping a turn closes its tabs; unused tabs close after 10 minutes.";
    return renderSettingsRow({
      data: { "data-browser-process": status.state },
      title: "Managed browser",
      description: html`${description}${!running && status.lastError && status.lastError !== this.#error ? html`<br /><span class="browser-settings__problem">${status.lastError}</span>` : nothing}`,
      controlClassName: "jira-settings__actions",
      control: html`${running || status.state === "stopping"
        ? html`<button type="button" class="btn btn--sm" ?disabled=${this.#busy || pending} @click=${() => void this.#control("stop")}>Stop</button>`
        : html`<button type="button" class="btn btn--sm" ?disabled=${this.#busy || pending || !status.enabled || !status.executable} @click=${() => void this.#control("start")}>Start</button>`}`,
    });
  }

  #renderTab(tab: BrowserTabView) {
    const preview = this.#previews.get(tab.id);
    return renderSettingsRow({
      className: "browser-tab",
      data: { "data-browser-tab": tab.id },
      title: `${tab.id} · ${tab.title || "Untitled"}`,
      description: html`<span class="browser-tab__url">${tab.url}</span><br /><span>Opened by ${tab.ownerTitle || "a removed conversation"}</span>`,
      below: preview?.image
        ? html`<img class="browser-tab__preview" src=${preview.image} alt=${`Preview of ${tab.title || tab.url}`} />`
        : preview?.error ? html`<p class="browser-tab__preview-note">${preview.error}</p>` : nothing,
      control: html`<button type="button" class="btn btn--sm" aria-label=${`Refresh preview of ${tab.id}`} @click=${() => void this.#capture(tab)}>Refresh preview</button>`,
    });
  }

  override render() {
    const status = this.#status;
    const settings = this.settings;
    const pill = browserStatusLabel(this.#loading ? undefined : status);
    return html`${renderSettingsSection({
      className: "browser-settings",
      section: "browser",
      card: "none",
      reason: "the section's failure line sits between its header and its cards, and the open-tabs card and the site-secrets block are their own cards",
      heading: "Browser",
      description: "Agents get a dedicated Chromium-family browser with its own HUI profile. It never uses your browser windows, tabs, cookies or passwords.",
      actions: renderSettingsStatus({ tone: pill.kind, label: pill.label, data: { "data-browser-status": pill.kind } }),
      body: html`
        ${this.#error ? html`<p class="jira-settings__error" role="alert">${this.#error}</p>` : nothing}
        ${renderSettingsGroup({
          body: html`
            ${renderSettingsRow({
              title: "Browser tool",
              description: "Offer the browser tool to new and restarted sessions. Off, calls from sessions that are already running are refused too.",
              control: renderSettingsSwitch({ label: "Browser tool", checked: settings.enabled, onChange: (checked) => void this.#save({ ...settings, enabled: checked }) }),
            })}
            ${renderSettingsRow({
              title: "Run headless",
              description: "No window, Dock icon or focus change while you work. Turn off to watch the agent in a visible window; a running browser restarts in the new mode on its next use.",
              control: renderSettingsSwitch({ label: "Run headless", checked: settings.headless, onChange: (checked) => void this.#save({ ...settings, headless: checked }) }),
            })}
            ${this.#renderOrigins()}
            ${renderSettingsRow({
              title: "Mirror browser state",
              description: "A session on a worker starts with the cookies, localStorage and IndexedDB this machine's browser holds, and the worker's own state comes back here. Log in once instead of twice; signing out on one machine does not sign out the other.",
              control: renderSettingsSwitch({ label: "Mirror browser state", checked: settings.mirrorState, onChange: (checked) => void this.#save({ ...settings, mirrorState: checked }) }),
            })}
            ${this.#renderCookieImport()}
            ${this.#renderExecutable(status)}
            ${status ? this.#renderProcess(status) : nothing}
            ${status?.profileDir ? renderSettingsRow({
              title: "Profile",
              description: "Cookies and logins created by agents stay in this HUI-only directory.",
              control: renderSettingsValue(status.profileDir, { mono: true, className: "browser-settings__path" }),
            }) : nothing}`,
        })}
        ${this.#renderSecrets()}
        ${status && status.tabs.length > 0 ? html`
          <h3 class="browser-settings__subheading">Open tabs · ${status.tabs.length}</h3>
          ${renderSettingsGroup({ className: "browser-settings__tabs", body: status.tabs.map((tab) => this.#renderTab(tab)) })}` : nothing}`,
    })}`;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-browser-settings")) customElements.define("hui-browser-settings", HuiBrowserSettings);
