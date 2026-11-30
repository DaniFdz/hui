/**
 * The GitHub section of Settings → Integrations. Status and sign-in go through the gateway's `gh` CLI; this view
 * never sees a token. While `gh` waits for the device approval, the section keeps polling for the result.
 */
import { LitElement, html, nothing } from "lit";
import { GITHUB_CLI_URL } from "../../lib/github.ts";
import type { GitHubConnection } from "../../api/schema/github.ts";
import { writeClipboardText } from "../../lib/clipboard.ts";
import { gitHubStatusLabel } from "../../lib/github.ts";
import { cancelGitHubLogin, loadGitHubConnection, startGitHubLogin } from "../../api/github.ts";
import { icons } from "../../lib/icons.ts";
import { renderSettingsAction, renderSettingsGroup, renderSettingsRow, renderSettingsSection, renderSettingsStatus, renderSettingsValue } from "../../views/settings-layout.ts";

const POLL_MS = 2_000;

export class HuiGitHubSettings extends LitElement {
  #connection?: GitHubConnection;
  #loading = true;
  #busy = false;
  #error = "";
  #notice = "";
  #copied = false;
  #request = 0;
  #poll?: ReturnType<typeof setTimeout>;

  override createRenderRoot() { return this; }
  override connectedCallback() { super.connectedCallback(); void this.#refresh(); }
  override disconnectedCallback() { super.disconnectedCallback(); this.#request++; this.#stopPolling(); }

  #stopPolling() {
    if (this.#poll) clearTimeout(this.#poll);
    this.#poll = undefined;
  }

  /** Applies a server view; keeps polling while gh waits for approval. */
  #apply(next: GitHubConnection) {
    const previous = this.#connection;
    const wasWaiting = previous?.login.phase === "pending" || previous?.login.phase === "starting";
    this.#connection = next;
    if (wasWaiting && next.status === "connected" && next.login.phase === "idle") {
      this.#notice = `Connected as ${next.account?.login ?? "your GitHub account"}.`;
    }
    this.#stopPolling();
    if (next.login.phase === "pending" || next.login.phase === "starting") {
      this.#poll = setTimeout(() => void this.#refresh(), POLL_MS);
    }
  }

  async #refresh() {
    const request = ++this.#request;
    try {
      const next = await loadGitHubConnection();
      if (request !== this.#request) return;
      this.#apply(next);
      this.#error = "";
    } catch (error) {
      if (request !== this.#request) return;
      this.#error = error instanceof Error ? error.message : "GitHub status could not be loaded.";
      // A dropped poll must not strand a pending login on screen.
      if (this.#connection?.login.phase === "pending") this.#poll = setTimeout(() => void this.#refresh(), POLL_MS * 2);
    } finally {
      if (request === this.#request) { this.#loading = false; this.requestUpdate(); }
    }
  }

  async #connect() {
    const request = ++this.#request;
    this.#busy = true;
    this.#error = "";
    this.#notice = "";
    this.#copied = false;
    if (this.#connection) this.#connection = { ...this.#connection, login: { phase: "starting" } };
    this.requestUpdate();
    try {
      const next = await startGitHubLogin();
      if (request === this.#request) this.#apply(next);
    } catch (error) {
      if (request === this.#request) {
        this.#error = error instanceof Error ? error.message : "GitHub sign-in could not be started.";
        void this.#refresh();
      }
    } finally {
      this.#busy = false;
      this.requestUpdate();
    }
  }

  async #cancel() {
    const request = ++this.#request;
    this.#stopPolling();
    this.#busy = true;
    this.#error = "";
    this.requestUpdate();
    try {
      const next = await cancelGitHubLogin();
      if (request === this.#request) this.#apply(next);
    } catch (error) {
      if (request === this.#request) this.#error = error instanceof Error ? error.message : "The sign-in could not be cancelled.";
    } finally {
      this.#busy = false;
      this.requestUpdate();
    }
  }

  async #copy(code: string) {
    this.#copied = await writeClipboardText(code);
    this.requestUpdate();
  }

  #renderStatus(connection: GitHubConnection | undefined) {
    const { kind, label } = gitHubStatusLabel(this.#loading ? undefined : connection);
    return renderSettingsStatus({ tone: kind, label, role: "note", data: { "data-github-status": kind } });
  }

  #renderBody(connection: GitHubConnection) {
    if (!connection.cli.installed) {
      return renderSettingsRow({
        title: "GitHub CLI not found",
        description: html`HUI signs in and reads GitHub through <code>gh</code> on the machine running the HUI gateway. Install it, make sure it is on the gateway's <code>PATH</code>, then check again.`,
        controlClassName: "jira-settings__actions",
        control: html`<a class="btn btn--sm" href=${GITHUB_CLI_URL} target="_blank" rel="noopener noreferrer">Install gh ${icons.externalLink}</a>${renderSettingsAction({ label: "Check again", size: "sm", onClick: () => void this.#refresh() })}`,
      });
    }
    const login = connection.login;
    if (login.phase === "starting") {
      return renderSettingsRow({
        title: "Authorization",
        description: html`Running <code>gh auth login --web</code>…`,
      });
    }
    if (login.phase === "pending") {
      const expires = new Date(login.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      return html`
        ${renderSettingsRow({
          title: "Authorization",
          description: "Open GitHub yourself, then enter the one-time code shown here. HUI turns this into Connected as soon as GitHub confirms.",
        })}
        ${renderSettingsRow({
          title: "One-time code",
          description: `Expires at ${expires}.`,
          controlClassName: "github-settings__code",
          control: html`${renderSettingsValue(login.userCode, { mono: true, className: "github-device-code", data: { "data-github-code": true } })}${renderSettingsAction({
            label: html`${this.#copied ? icons.check : icons.copy}<span>${this.#copied ? "Copied" : "Copy code"}</span>`,
            size: "sm",
            onClick: () => void this.#copy(login.userCode),
          })}`,
        })}
        ${renderSettingsRow({
          className: "settings-row--actions",
          control: html`<a class="btn primary" href=${login.verificationUri} target="_blank" rel="noopener noreferrer">Open github.com/login/device ${icons.externalLink}</a>${renderSettingsAction({ label: "Cancel", disabled: this.#busy, onClick: () => void this.#cancel() })}`,
        })}`;
    }
    if (connection.status === "connected" && connection.account) {
      const account = connection.account;
      return renderSettingsRow({
        title: account.login,
        description: `${account.host} · gh ${connection.cli.version}${account.scopes.length ? ` · ${account.scopes.join(", ")}` : ""}`,
        controlClassName: "jira-settings__actions",
        control: renderSettingsAction({ label: "Reconnect", size: "sm", disabled: this.#busy, onClick: () => void this.#connect() }),
      });
    }
    const failed = login.phase === "failed" ? login.message : "";
    return renderSettingsRow({
      title: connection.status === "invalid" ? "Sign in again" : connection.status === "unknown" ? "GitHub could not be verified" : "Sign in with GitHub",
      description: failed || connection.message || "Runs gh auth login on the HUI machine and shows a one-time code to approve at github.com.",
      controlClassName: "jira-settings__actions",
      control: renderSettingsAction({
        label: failed ? "Try again" : "Connect GitHub",
        variant: "primary",
        size: "sm",
        disabled: this.#busy,
        onClick: () => void this.#connect(),
      }),
    });
  }

  override render() {
    const connection = this.#connection;
    return renderSettingsSection({
      data: { "data-integration": "github", "data-testid": "settings-github" },
      card: "none",
      reason: "the section's failure and notice lines sit between its header and its card, so the body draws the card itself",
      heading: "GitHub",
      description: html`Pull request badges and agent <code>gh</code> commands use the GitHub CLI login of the machine running HUI. The token stays in gh's own keyring or config.`,
      actions: this.#renderStatus(connection),
      body: html`
        ${this.#error ? html`<p class="jira-settings__error" role="alert">${this.#error}</p>` : nothing}
        ${this.#notice ? html`<p class="jira-settings__notice" role="status">${this.#notice}</p>` : nothing}
        ${renderSettingsGroup({ body: this.#loading || !connection ? nothing : this.#renderBody(connection) })}`,
    });
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-github-settings")) customElements.define("hui-github-settings", HuiGitHubSettings);
