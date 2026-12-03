/**
 * Settings → Workers: machines HUI runs sessions on. The gateway owns the worker list and their connections; this
 * page adds, edits, removes and acts on workers, and polls faster while a worker is changing state.
 */
import { LitElement, html, nothing } from "lit";
import { createWorker, loadWorkers, removeWorker, updateWorker, workerAction, type WorkerView } from "../../api/workers.ts";
import {
  renderSettingsAction, renderSettingsForm, renderSettingsGroup, renderSettingsInput, renderSettingsIntro, renderSettingsRow,
  renderSettingsSection, renderSettingsStatus, renderSettingsTextarea, type SettingsTone,
} from "../../views/settings-layout.ts";

const POLL_FAST_MS = 1_500;
const POLL_MS = 10_000;

const STATUS: Record<WorkerView["state"], { kind: SettingsTone; label: string }> = {
  connected: { kind: "ok", label: "Connected" },
  connecting: { kind: "warn", label: "Connecting" },
  error: { kind: "danger", label: "Not connected" },
  disconnected: { kind: "muted", label: "Disconnected" },
};

export class HuiWorkersSettings extends LitElement {
  #workers: WorkerView[] = [];
  #loading = true;
  #error = "";
  /** The reason the last action was refused: it outlives the refresh that follows, until the operator acts again. */
  #refused = false;
  #notice = "";
  #busy = new Set<string>();
  /** Editing keeps the worker's sessions; only the next connection changes. */
  #editingWorker: WorkerView | undefined;
  #poll?: ReturnType<typeof setTimeout>;
  #request = 0;

  override createRenderRoot() { return this; }
  override connectedCallback() { super.connectedCallback(); void this.#refresh(); }
  override disconnectedCallback() { super.disconnectedCallback(); this.#request++; if (this.#poll) clearTimeout(this.#poll); }

  async #refresh() {
    const request = ++this.#request;
    if (this.#poll) clearTimeout(this.#poll);
    try {
      const workers = await loadWorkers();
      if (request !== this.#request) return;
      this.#workers = workers;
      if (!this.#refused) this.#error = "";
    } catch (error) {
      if (request !== this.#request) return;
      this.#error = error instanceof Error ? error.message : "Workers could not be loaded.";
    }
    this.#loading = false;
    this.requestUpdate();
    const fast = this.#workers.some((worker) => worker.state === "connecting");
    this.#poll = setTimeout(() => void this.#refresh(), fast ? POLL_FAST_MS : POLL_MS);
  }

  async #act(key: string, action: () => Promise<unknown>, notice = "") {
    this.#busy.add(key);
    this.#refused = false;
    this.#error = "";
    this.#notice = "";
    this.requestUpdate();
    try {
      await action();
      this.#notice = notice;
    } catch (error) {
      this.#refused = true;
      this.#error = error instanceof Error ? error.message : "That did not work.";
    } finally {
      this.#busy.delete(key);
      // The refresh that follows the action must not clear the reason it was refused before it is ever drawn.
      await this.#refresh();
    }
  }

  #saveWorker(event: SubmitEvent) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const input = {
      name: String(data.get("name") ?? ""), command: String(data.get("command") ?? ""),
      extraPaths: String(data.get("extraPaths") ?? "").split("\n").map((line) => line.trim()).filter(Boolean),
    };
    const editing = this.#editingWorker;
    void this.#act("add", async () => {
      if (editing) await updateWorker(editing.id, input);
      else await workerAction((await createWorker(input)).id, "connect");
      this.#editingWorker = undefined;
      form.reset();
    }, editing ? "Worker saved. Connect again to use the new command." : "Worker added. HUI is setting it up now.");
  }

  /** The form sits below every worker, often out of view: bring it to the user. */
  async #edit(worker: WorkerView) {
    this.#editingWorker = worker;
    this.requestUpdate();
    await this.updateComplete;
    const form = this.querySelector<HTMLFormElement>("[data-worker-form]");
    form?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    form?.querySelector<HTMLInputElement>("input[name=name]")?.focus({ preventScroll: true });
  }

  #renderWorker(worker: WorkerView) {
    const status = STATUS[worker.state];
    const busy = this.#busy.has(worker.id);
    return renderSettingsGroup({
      data: { "data-worker": worker.id },
      body: html`
        ${renderSettingsRow({
          title: html`${worker.name} ${renderSettingsStatus({ tone: status.kind, label: status.label, role: "note", data: { "data-worker-state": worker.state } })}`,
          description: html`<code>${worker.command}</code>${worker.host ? html`<br /><span data-worker-host>${worker.host.hostname} · ${worker.host.platform}/${worker.host.arch} · Node ${worker.host.node} · home ${worker.host.home}</span>` : nothing}`,
          controlClassName: "jira-settings__actions",
          control: html`${worker.state === "connected"
            ? html`${renderSettingsAction({ label: "Sync now", size: "sm", disabled: busy, onClick: () => void this.#act(worker.id, () => workerAction(worker.id, "sync"), "Sync started.") })}${renderSettingsAction({ label: "Disconnect", size: "sm", disabled: busy, onClick: () => void this.#act(worker.id, () => workerAction(worker.id, "disconnect")) })}`
            : renderSettingsAction({ label: "Connect", variant: "primary", size: "sm", disabled: busy || worker.state === "connecting", onClick: () => void this.#act(worker.id, () => workerAction(worker.id, "connect")) })}${renderSettingsAction({ label: "Edit", size: "sm", onClick: () => void this.#edit(worker) })}${renderSettingsAction({
            label: "Remove",
            size: "sm",
            disabled: busy,
            onClick: () => {
              if (confirm(`Remove ${worker.name}? Sessions on it must be deleted first; nothing on the remote is deleted.`)) void this.#act(worker.id, () => removeWorker(worker.id));
            },
          })}`,
        })}
        ${worker.state === "connecting" ? renderSettingsRow({ description: html`<span role="status">${worker.phase ?? "Connecting"}…</span>` }) : nothing}
        ${worker.state === "error" && worker.error ? renderSettingsRow({ description: html`<span role="alert" data-worker-error>${worker.error}</span>` }) : nothing}
        ${worker.sync ? renderSettingsRow({
          title: "Configuration",
          description: html`<span data-worker-sync>Synced ${worker.sync.files} files (${worker.sync.uploaded} sent${worker.sync.deleted ? `, ${worker.sync.deleted} removed` : ""}) at ${new Date(worker.sync.at).toLocaleTimeString()}${worker.sync.installed.length ? ` · installed ${worker.sync.installed.join(", ")}` : ""}${worker.sync.skipped.length ? ` · skipped ${worker.sync.skipped.join("; ")}` : ""}${worker.sync.errors.length ? ` · ${worker.sync.errors.join("; ")}` : ""}</span>`,
        }) : nothing}
        ${worker.extraPaths.length ? renderSettingsRow({ title: "Extra paths", description: worker.extraPaths.join(", ") }) : nothing}`,
    });
  }

  override render() {
    const editing = this.#editingWorker;
    return html`
      ${renderSettingsIntro("Run sessions on another machine.")}
      ${renderSettingsSection({
        data: { "data-settings-workers": true },
        card: "none",
        reason: "every worker is its own card, and the add or edit form is another; the section holds them without a card wrapping them, and its failure and notice lines stay outside both",
        heading: "Remote workers",
        description: html`A worker is any command that opens a shell there — <code>ssh devbox</code>, <code>docker exec -i box</code>, <code>kubectl exec -i pod --</code>. HUI installs what it needs under <code>~/.local/share/hui-worker</code>, mirrors your HUI and PI settings, skills and extensions, and lends credentials without writing them to its disk. Sessions keep running there when HUI disconnects, on credentials kept in memory until they expire.`,
        body: html`
          ${this.#error ? html`<p class="jira-settings__error" role="alert">${this.#error}</p>` : nothing}
          ${this.#notice ? html`<p class="jira-settings__notice" role="status">${this.#notice}</p>` : nothing}
          ${this.#loading ? nothing : this.#workers.map((worker) => this.#renderWorker(worker))}
          ${renderSettingsForm({
            data: { "data-worker-form": "" },
            onSubmit: (event: SubmitEvent) => this.#saveWorker(event),
            body: html`
              ${renderSettingsRow({ title: editing ? `Edit ${editing.name}` : "Add a worker" })}
              ${renderSettingsRow({
                as: "label",
                title: "Name",
                control: html`<span class="cron-control">${renderSettingsInput({ label: "Name", name: "name", required: true, maxLength: 60, placeholder: "devbox", value: editing?.name ?? "" })}</span>`,
              })}
              ${renderSettingsRow({
                as: "label",
                title: "Connect command",
                description: "Must work without a password prompt.",
                control: html`<span class="cron-control">${renderSettingsInput({ label: "Connect command", name: "command", required: true, spellcheck: false, placeholder: "ssh devbox", value: editing?.command ?? "" })}</span>`,
              })}
              ${renderSettingsRow({
                as: "label",
                stacked: true,
                title: "Extra paths to mirror",
                description: html`Optional, one per line: files your extensions read, such as <code>~/.pi/agent/mcp.json</code>.`,
                control: html`<span class="cron-control">${renderSettingsTextarea({ label: "Extra paths to mirror", name: "extraPaths", spellcheck: false, value: editing?.extraPaths.join("\n") ?? "" })}</span>`,
              })}
              <div class="automation-actions cron-editor-actions">
                ${renderSettingsAction({ label: editing ? "Save worker" : "Add worker", variant: "primary", submit: true, disabled: this.#busy.has("add") })}
                ${editing ? renderSettingsAction({ label: "Cancel", onClick: () => { this.#editingWorker = undefined; this.requestUpdate(); } }) : nothing}
              </div>`,
          })}`,
      })}`;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-workers-settings")) customElements.define("hui-workers-settings", HuiWorkersSettings);
