/**
 * `<hui-factory-new-lane-dialog>`: "new chat"-style modal for starting a Software Factory Agent Lane from a spec.
 * Carries only the four minimal controls settled for the rework — Group, Folder (working directory autocomplete),
 * Worker, and the Markdown Spec composer — while Pipeline and Worktree inherit silently from the selected group's
 * Factory defaults. Also supports pre-filling from a Followup card's "Start Factory task" action.
 */
import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import type { FactoryCreateLaneRequest } from "../api/schema/factory.ts";
import { HuiElement } from "../lit/hui-element.ts";
import { closeModal, ensureModal } from "../lib/modal-dialog.ts";
import type { PickerOption } from "../lib/picker-options.ts";
import { renderDirectoryPicker } from "../views/directory-picker.ts";
import { renderPicker } from "../views/settings-picker.ts";
import "./ui-sdk/dialog.ts";

export type NewLanePrefill = {
  title?: string;
  spec?: string;
  group?: string;
  cwd?: string;
};

export type NewLaneGroupInfo = {
  name: string;
  cwd?: string;
  factoryCwd?: string;
};

/** Extract a concise lane title from a Markdown spec (first heading or first non-empty line). */
export function deriveLaneTitleFromSpec(spec: string, fallback = ""): string {
  if (fallback.trim()) return fallback.trim().slice(0, 120);
  for (const rawLine of spec.split(/\r?\n/u)) {
    const line = rawLine.replace(/^#+\s*/u, "").trim();
    if (line) return line.slice(0, 120);
  }
  return "New lane";
}

export class FactoryNewLaneDialogElement extends HuiElement {
  @property({ type: Boolean }) open = false;
  @property({ type: Boolean }) launching = false;
  @property({ type: String }) error = "";
  @property({ attribute: false }) groups: readonly NewLaneGroupInfo[] = [];
  @property({ attribute: false }) workers: readonly PickerOption[] = [];
  @property({ attribute: false }) directorySuggestions: readonly string[] = [];
  @property({ attribute: false }) prefill: NewLanePrefill | undefined = undefined;
  @property({ attribute: false }) onDirectoryInput?: (value: string) => void;
  @property({ attribute: false }) onSubmitLane?: (request: FactoryCreateLaneRequest) => void;
  @property({ attribute: false }) onClose?: () => void;

  @state() private group = "default";
  @state() private cwd = "";
  @state() private worker = "";
  @state() private spec = "";
  @state() private titleHint = "";
  @state() private cwdEdited = false;
  @state() private localError = "";

  #wasOpen = false;

  #defaultCwdForGroup(groupName: string): string {
    const found = this.groups.find((entry) => entry.name === groupName);
    return found?.factoryCwd?.trim() || found?.cwd?.trim() || "";
  }

  override willUpdate(changed: PropertyValues): void {
    if (changed.has("open") && this.open && !this.#wasOpen) {
      this.#wasOpen = true;
      const pre = this.prefill;
      const nextGroup = pre?.group?.trim() || this.groups[0]?.name || "default";
      this.group = nextGroup;
      this.cwd = pre?.cwd?.trim() || this.#defaultCwdForGroup(nextGroup);
      this.worker = "";
      this.spec = pre?.spec ?? "";
      this.titleHint = pre?.title ?? "";
      this.cwdEdited = Boolean(pre?.cwd?.trim());
      this.localError = "";
    } else if (changed.has("open") && !this.open) {
      this.#wasOpen = false;
    }
  }

  override updated(changed: PropertyValues): void {
    const dialog = this.querySelector("hui-dialog");
    if (this.open && dialog) ensureModal(dialog);
    else if (changed.has("open") && !this.open && dialog) closeModal(dialog);
  }

  #onGroupChange(nextGroup: string): void {
    this.group = nextGroup;
    if (!this.cwdEdited) {
      const nextCwd = this.#defaultCwdForGroup(nextGroup);
      if (nextCwd) this.cwd = nextCwd;
    }
  }

  #onDirectoryChange(value: string): void {
    this.cwd = value;
    this.cwdEdited = true;
    this.onDirectoryInput?.(value);
  }

  #submit(): void {
    if (this.launching) return;
    const specText = this.spec.trim();
    if (!specText) {
      this.localError = "Write or paste a spec before starting the lane.";
      return;
    }
    this.localError = "";
    const title = deriveLaneTitleFromSpec(specText, this.titleHint);
    const request: FactoryCreateLaneRequest = {
      title,
      prompt: specText,
      group: this.group || "default",
      ...(this.cwd.trim() ? { cwd: this.cwd.trim() } : {}),
      ...(this.worker.trim() ? { worker: this.worker.trim() } : {}),
    };
    this.onSubmitLane?.(request);
  }

  override render(): TemplateResult {
    if (!this.open) return html``;
    const groupOptions: PickerOption[] = this.groups.length > 0
      ? this.groups.map((entry) => ({
          value: entry.name,
          label: entry.name === "" || entry.name === "default" ? "Default" : entry.name,
        }))
      : [{ value: "default", label: "Default" }];
    const workerOptions: PickerOption[] = [
      { value: "", label: "Auto (group default)" },
      ...this.workers,
    ];
    const messageError = this.localError || this.error;

    return html`<hui-dialog class="hui-modal-dialog factory-new-lane-dialog" data-testid="factory-new-lane-dialog"
      aria-labelledby="factory-new-lane-title" dismissible=${this.launching ? "false" : nothing}
      @cancel=${(event: Event) => {
        event.preventDefault();
        if (!this.launching) this.onClose?.();
      }}>
      <form class="exec-approval-card factory-new-lane" @submit=${(event: SubmitEvent) => {
        event.preventDefault();
        this.#submit();
      }}>
        <header class="factory-new-lane__head">
          <div>
            <h2 class="exec-approval-title" id="factory-new-lane-title">New Agent Lane</h2>
            <p class="exec-approval-sub">Start a lane from a spec. Pipeline and worktree inherit from the chosen group.</p>
          </div>
          <button type="button" class="btn btn--ghost btn--icon" aria-label="Close modal" ?disabled=${this.launching}
            @click=${() => this.onClose?.()}>×</button>
        </header>

        <div class="factory-new-lane__triggers">
          <div class="factory-new-lane__trigger">
            <span class="factory-new-lane__trigger-label">Group</span>
            ${renderPicker({
              label: "Group",
              value: this.group,
              options: groupOptions,
              ...(this.launching ? { disabled: true } : {}),
              onChange: (value) => this.#onGroupChange(value),
            })}
          </div>
          <div class="factory-new-lane__trigger factory-new-lane__trigger--folder">
            <span class="factory-new-lane__trigger-label">Folder</span>
            ${renderDirectoryPicker({
              id: "factory-new-lane-cwd",
              label: "Folder",
              value: this.cwd,
              suggestions: this.directorySuggestions,
              onInput: (value) => this.#onDirectoryChange(value),
              inputClass: "input factory-new-lane__dir-input",
              placeholder: "Group default folder",
              openOnFocus: false,
              disabled: this.launching,
            })}
          </div>
          <div class="factory-new-lane__trigger">
            <span class="factory-new-lane__trigger-label">Worker</span>
            ${renderPicker({
              label: "Worker",
              value: this.worker,
              options: workerOptions,
              ...(this.launching ? { disabled: true } : {}),
              onChange: (value) => { this.worker = value; },
            })}
          </div>
        </div>

        <div class="factory-new-lane__composer">
          <label class="sr-only" for="factory-new-lane-spec">Spec</label>
          <textarea id="factory-new-lane-spec" class="factory-new-lane__spec" name="spec" rows="8"
            placeholder="# Task title&#10;&#10;Describe the goal, constraints, and acceptance criteria…"
            ?disabled=${this.launching}
            .value=${this.spec}
            @input=${(event: InputEvent) => {
              this.spec = (event.currentTarget as HTMLTextAreaElement).value;
              if (this.localError) this.localError = "";
            }}
            @keydown=${(event: KeyboardEvent) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                this.#submit();
              }
            }}></textarea>
        </div>

        ${messageError ? html`<p class="factory-error" role="alert" data-testid="factory-new-lane-error">${messageError}</p>` : nothing}

        <div class="exec-approval-actions factory-new-lane__actions">
          <button type="button" class="btn" ?disabled=${this.launching} @click=${() => this.onClose?.()}>Cancel</button>
          <button type="submit" class="btn primary" data-testid="factory-new-lane-submit" ?disabled=${this.launching}>
            ${this.launching ? "Starting lane…" : "Start Agent Lane"}
          </button>
        </div>
      </form>
    </hui-dialog>`;
  }
}

if (!customElements.get("hui-factory-new-lane-dialog")) {
  customElements.define("hui-factory-new-lane-dialog", FactoryNewLaneDialogElement);
}

declare global {
  interface HTMLElementTagNameMap {
    "hui-factory-new-lane-dialog": FactoryNewLaneDialogElement;
  }
}
