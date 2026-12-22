/**
 * The Send to Factory confirmation: one modal that shows the drafted spec the utility model compiled for an ordinary
 * session, lets the operator edit its title and Markdown, choose the group, pipeline and worker pool, and Launch it. It
 * draws the draft it is handed and reports every change up; nothing starts, and closing writes nothing, until Launch.
 *
 * It is also where a pending `factory_dispatch` draft is confirmed: a form carrying its `draftId` launches that draft,
 * which the gateway claims once the lane exists.
 */
import { html, nothing, type PropertyValues } from "lit";
import { HuiElement } from "../lit/hui-element.ts";
import { ensureModal } from "../lib/modal-dialog.ts";
import type { PickerOption } from "../lib/picker-options.ts";
import type { SendForm } from "../lib/factory/send-to-factory.ts";
import { renderPicker } from "../views/settings-picker.ts";
// Registers the one modal box this dialog is drawn in.
import "./ui-sdk/dialog.ts";

/** What the dialog needs from its owner. */
export type FactorySendDialogProps = {
  /** The form being confirmed. */
  form: SendForm;
  /** Why the last launch was refused, or nothing. */
  error: string;
  /** Launch is in flight. */
  launching: boolean;
  groups: readonly PickerOption[];
  pipelines: readonly PickerOption[];
  pools: readonly PickerOption[];
  onUpdateDraft: (patch: Partial<SendForm>) => void;
  onLaunch: () => void;
  onDismiss: () => void;
};

/** The markup, pure, so a test reads it without a DOM. */
export function renderFactorySendDialog(props: FactorySendDialogProps) {
  return html`<hui-dialog class="hui-modal-dialog factory-send-dialog" data-testid="factory-send-dialog"
    aria-labelledby="factory-send-title" dismissible=${props.launching ? "false" : nothing}
    @cancel=${(event: Event) => {
      event.preventDefault();
      if (!props.launching) props.onDismiss();
    }}>
    <form class="exec-approval-card factory-send-dialog__form" @submit=${(event: SubmitEvent) => {
      event.preventDefault();
      if (props.launching) return;
      props.onLaunch();
    }}>
      <h2 class="exec-approval-title" id="factory-send-title">Send to Factory</h2>
      <p class="exec-approval-sub">Review the spec before it becomes a lane. Nothing runs until you launch it.</p>
      <label class="factory-send-dialog__field">Lane title
        <input class="input" type="text" name="title" maxlength="200" autocomplete="off" ?disabled=${props.launching}
          .value=${props.form.title}
          @input=${(event: InputEvent) => props.onUpdateDraft({ title: (event.currentTarget as HTMLInputElement).value })} />
      </label>
      <label class="factory-send-dialog__field">Spec
        <textarea class="input factory-send-dialog__spec" name="spec" rows="12" spellcheck="false" ?disabled=${props.launching}
          .value=${props.form.spec}
          @input=${(event: InputEvent) => props.onUpdateDraft({ spec: (event.currentTarget as HTMLTextAreaElement).value })}></textarea>
      </label>
      <div class="factory-send-dialog__choices">
        ${renderPicker({
          label: "Group",
          value: props.form.group || "default",
          options: [...props.groups],
          ...(props.launching ? { disabled: true } : {}),
          onChange: (value) => props.onUpdateDraft({ group: value }),
        })}
        ${renderPicker({
          label: "Pipeline",
          value: props.form.pipeline,
          placeholder: "Default pipeline",
          options: [{ value: "", label: "Default pipeline" }, ...props.pipelines],
          ...(props.launching ? { disabled: true } : {}),
          onChange: (value) => props.onUpdateDraft({ pipeline: value }),
        })}
        ${renderPicker({
          label: "Worker pool",
          value: props.form.pool,
          placeholder: "Default pool",
          options: [{ value: "", label: "Default pool" }, ...props.pools],
          ...(props.launching ? { disabled: true } : {}),
          onChange: (value) => props.onUpdateDraft({ pool: value }),
        })}
      </div>
      ${props.form.draftId ? html`<p class="factory-send-dialog__draft">Confirming draft ${props.form.draftId}.</p>` : nothing}
      ${props.error ? html`<p class="factory-error" role="alert" data-testid="factory-send-error">${props.error}</p>` : nothing}
      <div class="factory-send-dialog__actions">
        <button type="button" class="btn" ?disabled=${props.launching} @click=${() => props.onDismiss()}>Cancel</button>
        <button type="submit" class="btn primary" ?disabled=${props.launching}>${props.launching ? "Launching…" : "Launch lane"}</button>
      </div>
    </form>
  </hui-dialog>`;
}

export class HuiFactorySendDialog extends HuiElement {
  static override properties = {
    form: { attribute: false },
    error: {},
    launching: { type: Boolean },
    groups: { attribute: false },
    pipelines: { attribute: false },
    pools: { attribute: false },
    onUpdateDraft: { attribute: false },
    onLaunch: { attribute: false },
    onDismiss: { attribute: false },
  };

  declare form: SendForm;
  declare error: string;
  declare launching: boolean;
  declare groups: readonly PickerOption[];
  declare pipelines: readonly PickerOption[];
  declare pools: readonly PickerOption[];
  declare onUpdateDraft: (patch: Partial<SendForm>) => void;
  declare onLaunch: () => void;
  declare onDismiss: () => void;

  constructor() {
    super();
    this.form = { title: "", spec: "", group: "default", pipeline: "", pool: "" };
    this.error = "";
    this.launching = false;
    this.groups = [];
    this.pipelines = [];
    this.pools = [];
  }

  protected override updated(_changed: PropertyValues<this>): void {
    const dialog = this.querySelector("hui-dialog");
    if (dialog) ensureModal(dialog);
  }

  override render() {
    return renderFactorySendDialog({
      form: this.form,
      error: this.error,
      launching: this.launching,
      groups: this.groups,
      pipelines: this.pipelines,
      pools: this.pools,
      onUpdateDraft: (patch) => this.onUpdateDraft(patch),
      onLaunch: () => this.onLaunch(),
      onDismiss: () => this.onDismiss(),
    });
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-factory-send-dialog")) {
  customElements.define("hui-factory-send-dialog", HuiFactorySendDialog);
}

declare global {
  interface HTMLElementTagNameMap {
    "hui-factory-send-dialog": HuiFactorySendDialog;
  }
}
