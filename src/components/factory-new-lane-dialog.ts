/**
 * `<hui-factory-new-lane-dialog>`: "New Session"-style modal for starting a Software Factory Agent Lane from a prompt.
 * Mirrors HUI's New Session layout with compact pill triggers (Group, Worker, Folder — the machine before the folder,
 * since a folder is a path on that machine) sitting directly above a native HUI chat composer supporting file &
 * screenshot attachments (file picker, drag-and-drop, clipboard paste), live voice dictation (`renderDictateButton`), and
 * one-click send. Pipeline and worktree inherit silently from the chosen group.
 */
import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import type { FactoryCreateLaneRequest, FactoryLaneSuggestion } from "../api/schema/factory.ts";
import { HuiElement } from "../lit/hui-element.ts";
import { closeModal, ensureModal } from "../lib/modal-dialog.ts";
import type { PickerOption } from "../lib/picker-options.ts";
import { renderDirectoryPicker } from "../views/directory-picker.ts";
import { renderDictateButton, type DictationProps } from "../views/home.ts";
import { renderPicker } from "../views/settings-picker.ts";
import "./ui-sdk/dialog.ts";

export type NewLanePrefill = {
  title?: string;
  spec?: string;
  group?: string;
  cwd?: string;
  /** The pending suggestion the modal was opened from: the lane request names it, so its card leaves the session
   * once the lane runs. */
  suggestion?: FactoryLaneSuggestion;
};

export type NewLaneGroupInfo = {
  name: string;
  cwd?: string;
  factoryCwd?: string;
};

type LaneAttachment = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  previewUrl?: string;
  textContent?: string;
};

const attachIcon = html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>`;
const arrowUpIcon = html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>`;
const fileIcon = html`<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg>`;

/**
 * The Worker picker's rows. Auto leaves the request without a worker, so the lane's worker pool picks the least-loaded
 * eligible one; it is not the group's default, which nothing here reads. This machine (`local`) can be pinned outright,
 * and then each remote worker the registry lists.
 */
export function laneWorkerOptions(workers: readonly PickerOption[]): PickerOption[] {
  return [
    { value: "", label: "Auto (pool picks)", description: "The lane's worker pool chooses the least-loaded eligible worker." },
    { value: "local", label: "This machine (local)", description: "Run the lane here, on this gateway's machine." },
    ...workers.filter((worker) => worker.value !== "local"),
  ];
}

/** Extract a concise lane title from a prompt (first heading or first non-empty line). */
export function deriveLaneTitleFromSpec(prompt: string, fallback = ""): string {
  if (fallback.trim()) return fallback.trim().slice(0, 120);
  for (const rawLine of prompt.split(/\r?\n/u)) {
    const line = rawLine.replace(/^#+\s*/u, "").trim();
    if (line) return line.slice(0, 120);
  }
  return "New lane";
}

async function readAttachmentFile(file: File): Promise<LaneAttachment> {
  const id = `${file.name}-${file.size}-${Date.now().toString(36)}`;
  const mimeType = file.type || "application/octet-stream";
  if (mimeType.startsWith("image/")) {
    const previewUrl = await new Promise<string | undefined>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : undefined);
      reader.onerror = () => resolve(undefined);
      reader.readAsDataURL(file);
    });
    return { id, name: file.name || "screenshot.png", mimeType, size: file.size, ...(previewUrl ? { previewUrl } : {}) };
  }
  let textContent: string | undefined;
  if (file.size <= 64 * 1024 && (/^text\//u.test(mimeType) || /\.(md|txt|json|ya?ml|ts|tsx|js|jsx|css|html|py|go|rs|sh)$/iu.test(file.name))) {
    textContent = await file.text().catch(() => undefined);
  }
  return { id, name: file.name, mimeType, size: file.size, ...(textContent ? { textContent } : {}) };
}

export class FactoryNewLaneDialogElement extends HuiElement {
  @property({ type: Boolean }) open = false;
  @property({ type: Boolean }) launching = false;
  @property({ type: String }) error = "";
  @property({ attribute: false }) groups: readonly NewLaneGroupInfo[] = [];
  @property({ attribute: false }) workers: readonly PickerOption[] = [];
  @property({ attribute: false }) directorySuggestions: readonly string[] = [];
  @property({ attribute: false }) prefill: NewLanePrefill | undefined = undefined;
  @property({ attribute: false }) dictation: DictationProps | undefined = undefined;
  @property({ attribute: false }) dictatedChunk: { seq: number; text: string } | undefined = undefined;
  /** Folder completion for the machine the lane will run on: `worker` is the picked worker's id, or undefined for
   * this gateway's own machine while Auto leaves the machine to the pool. */
  @property({ attribute: false }) onDirectoryInput?: (value: string, worker?: string) => void;
  @property({ attribute: false }) onSubmitLane?: (request: FactoryCreateLaneRequest) => void;
  @property({ attribute: false }) onClose?: () => void;

  @state() private group = "default";
  @state() private cwd = "";
  @state() private worker = "";
  @state() private prompt = "";
  @state() private titleHint = "";
  @state() private cwdEdited = false;
  @state() private localError = "";
  @state() private attachments: readonly LaneAttachment[] = [];
  @state() private dragActive = false;

  #wasOpen = false;
  #lastDictatedSeq = 0;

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
      this.prompt = pre?.spec ?? "";
      this.titleHint = pre?.title ?? "";
      this.cwdEdited = Boolean(pre?.cwd?.trim());
      this.localError = "";
      this.error = "";
      this.attachments = [];
      this.dragActive = false;
    } else if (changed.has("open") && !this.open) {
      this.#wasOpen = false;
    }
    if (changed.has("dictatedChunk") && this.open && this.dictatedChunk && this.dictatedChunk.seq !== this.#lastDictatedSeq) {
      this.#lastDictatedSeq = this.dictatedChunk.seq;
      const chunk = this.dictatedChunk.text.trim();
      if (chunk) {
        this.prompt = this.prompt.trim() ? `${this.prompt.trimEnd()} ${chunk}` : chunk;
        this.localError = "";
      }
    }
  }

  override updated(changed: PropertyValues): void {
    const dialog = this.querySelector("hui-dialog");
    if (this.open && dialog) ensureModal(dialog);
    else if (changed.has("open") && !this.open && dialog) closeModal(dialog);
  }

  #onGroupChange(nextGroup: string): void {
    this.group = nextGroup;
    // The Folder follows the group: a group with no directory of its own empties it, so Start sends no folder and the
    // gateway's own refusal names the group. A folder the operator typed, or the modal opened with, is theirs.
    if (!this.cwdEdited) this.cwd = this.#defaultCwdForGroup(nextGroup);
    // The refusal on screen — the group's, or the gateway's folder answer — answered the choices the operator just
    // moved away from.
    this.error = "";
  }

  #onWorkerChange(nextWorker: string): void {
    this.worker = nextWorker;
    // Folders belong to a machine, so the list a worker just replaced is not the one the operator is about to type into.
    this.onDirectoryInput?.(this.cwd, nextWorker || undefined);
  }

  #onDirectoryChange(value: string): void {
    // Opening the field's list asks for completion of the value it already holds; that is not the operator choosing a
    // folder, so a group picked afterwards still lends its own folder.
    if (value !== this.cwd) this.cwdEdited = true;
    this.cwd = value;
    this.onDirectoryInput?.(value, this.worker || undefined);
  }

  async #addFiles(fileList: FileList | readonly File[]): Promise<void> {
    const files = Array.from(fileList).slice(0, Math.max(0, 8 - this.attachments.length));
    if (files.length === 0) return;
    const loaded = await Promise.all(files.map(readAttachmentFile));
    this.attachments = [...this.attachments, ...loaded];
  }

  #removeAttachment(id: string): void {
    this.attachments = this.attachments.filter((item) => item.id !== id);
  }

  #composePrompt(): string {
    const base = this.prompt.trim();
    if (this.attachments.length === 0) return base;
    const blocks = this.attachments.map((att) => {
      if (att.textContent) {
        return `\n\n--- Attached file: ${att.name} ---\n${att.textContent.slice(0, 4000)}`;
      }
      return `\n\n[Attached ${att.mimeType.startsWith("image/") ? "screenshot/image" : "file"}: ${att.name} (${Math.max(1, Math.round(att.size / 1024))} KB)]`;
    });
    return `${base}${blocks.join("")}`.trim();
  }

  #submit(): void {
    if (this.launching) return;
    const fullPrompt = this.#composePrompt();
    if (!fullPrompt) {
      this.localError = "Describe what the Agent Lane should do before starting.";
      return;
    }
    this.localError = "";
    const title = deriveLaneTitleFromSpec(this.prompt || this.attachments[0]?.name || "", this.titleHint);
    const request: FactoryCreateLaneRequest = {
      title,
      prompt: fullPrompt,
      group: this.group || "default",
      ...(this.cwd.trim() ? { cwd: this.cwd.trim() } : {}),
      ...(this.worker.trim() ? { worker: this.worker.trim() } : {}),
      ...(this.prefill?.suggestion ? { suggestion: this.prefill.suggestion } : {}),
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
    const workerOptions = laneWorkerOptions(this.workers);
    const messageError = this.localError || this.error;
    const hasInput = this.prompt.trim() !== "" || this.attachments.length > 0;

    return html`<hui-dialog class="hui-modal-dialog factory-new-lane-dialog" data-testid="factory-new-lane-dialog"
      aria-labelledby="factory-new-lane-title" dismissible=${this.launching ? "false" : nothing}
      @cancel=${(event: Event) => {
        event.preventDefault();
        if (!this.launching) this.onClose?.();
      }}>
      <form class="exec-approval-card factory-new-lane ${this.dragActive ? "factory-new-lane--drag" : ""}"
        @dragover=${(e: DragEvent) => { e.preventDefault(); this.dragActive = true; }}
        @dragleave=${() => { this.dragActive = false; }}
        @drop=${(e: DragEvent) => {
          e.preventDefault();
          this.dragActive = false;
          if (e.dataTransfer?.files?.length) void this.#addFiles(e.dataTransfer.files);
        }}
        @submit=${(event: SubmitEvent) => {
          event.preventDefault();
          this.#submit();
        }}>
        <header class="factory-new-lane__head">
          <div class="factory-new-lane__identity">
            <h2 class="exec-approval-title" id="factory-new-lane-title">New Agent Lane</h2>
            <p class="exec-approval-sub">Pick the group, the worker and the folder, then describe the task. Pipeline and worktree inherit from the group.</p>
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
          <div class="factory-new-lane__trigger">
            <span class="factory-new-lane__trigger-label">Worker</span>
            ${renderPicker({
              label: "Worker",
              value: this.worker,
              options: workerOptions,
              ...(this.launching ? { disabled: true } : {}),
              onChange: (value) => this.#onWorkerChange(value),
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
              inputClass: "new-session-page__trigger factory-new-lane__dir-input",
              placeholder: "Group default folder",
              // This modal's autofocus lands on its Close button, never on this field, so the Folder trigger opens its
              // list on focus the way New Session's directory field does.
              disabled: this.launching,
            })}
          </div>
        </div>

        <div class="agent-chat__input factory-new-lane__composer">
          ${this.attachments.length > 0 ? html`<div class="factory-new-lane__attachments" data-testid="factory-new-lane-attachments">
            ${this.attachments.map((att) => html`<span class="factory-new-lane__chip">
              ${att.previewUrl ? html`<img class="factory-new-lane__thumb" src=${att.previewUrl} alt=${att.name} />` : fileIcon}
              <span class="factory-new-lane__chip-name">${att.name}</span>
              <button type="button" class="factory-new-lane__chip-remove" aria-label=${`Remove ${att.name}`}
                @click=${() => this.#removeAttachment(att.id)}>×</button>
            </span>`)}
          </div>` : nothing}
          <label class="sr-only" for="factory-new-lane-prompt">Prompt</label>
          <textarea id="factory-new-lane-prompt" class="factory-new-lane__prompt" name="prompt" rows="4"
            placeholder="Describe what you want the Agent Lane to build…"
            ?disabled=${this.launching}
            .value=${this.prompt}
            @input=${(event: InputEvent) => {
              this.prompt = (event.currentTarget as HTMLTextAreaElement).value;
              if (this.localError) this.localError = "";
            }}
            @paste=${(event: ClipboardEvent) => {
              const files = event.clipboardData?.files;
              if (files && files.length > 0) {
                event.preventDefault();
                void this.#addFiles(files);
              }
            }}
            @keydown=${(event: KeyboardEvent) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                this.#submit();
              }
            }}></textarea>
          <input type="file" class="sr-only" data-factory-lane-file-input multiple accept="image/*,.md,.txt,.json,.yaml,.yml,.ts,.tsx,.js,.jsx,.css,.html,.py,.go,.rs"
            @change=${(event: Event) => {
              const input = event.currentTarget as HTMLInputElement;
              if (input.files?.length) void this.#addFiles(input.files);
              input.value = "";
            }} />
          <div class="agent-chat__composer-footer factory-new-lane__composer-footer">
            <div class="agent-chat__composer-lead">
              <button type="button" class="btn btn--ghost btn--icon factory-new-lane__attach-btn"
                data-testid="factory-new-lane-attach" aria-label="Attach files or screenshots" data-hui-tooltip="Attach files or screenshots"
                ?disabled=${this.launching}
                @click=${() => this.querySelector<HTMLInputElement>("[data-factory-lane-file-input]")?.click()}>
                ${attachIcon}
              </button>
            </div>
            <div class="agent-chat__composer-actions">
              ${renderDictateButton(this.dictation, this.launching)}
              <button type="submit" class="chat-send-btn chat-send-btn--send factory-new-lane__send"
                data-testid="factory-new-lane-submit" aria-label="Start Agent Lane" data-hui-tooltip="Start Agent Lane (⌘↵)"
                ?disabled=${this.launching || !hasInput}>
                ${this.launching ? html`<span class="btn__spinner"></span>` : arrowUpIcon}
              </button>
            </div>
          </div>
        </div>

        ${messageError ? html`<p class="factory-error" role="alert" data-testid="factory-new-lane-error">${messageError}</p>` : nothing}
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
