/**
 * The Close lane confirmation: one modal that says what closing a lane does — stops it, dismisses its open decision
 * cards as superseded, removes its checkout when nothing would be lost, keeps the branch of a lane that never opened a
 * pull request, keeps its artifacts and ledger record, and archives its leader conversation in the session registry —
 * and asks before the gateway closes anything. When the worktree guard refused the close (`409` `worktree-risk`), the
 * same dialog stays up with the lines the refusal was composed into and offers the forced close that discards the
 * checkout.
 *
 * It draws what it is handed and reports both answers up: nothing is sent and nothing is dismissed until the operator
 * presses a button. Which lane it names, and whether a close is in flight, belong to the controller.
 */
import { html, nothing, type PropertyValues } from "lit";
import { HuiElement } from "../lit/hui-element.ts";
import { ensureModal } from "../lib/modal-dialog.ts";
// Registers the one modal box this dialog is drawn in.
import "./ui-sdk/dialog.ts";

/** What the dialog needs from its owner. */
export type FactoryCloseDialogProps = {
  /** The lane's title, as the question names it. */
  title: string;
  /** What a refused close would lose, one readable line each: present once the worktree guard is what refused. */
  riskLines?: readonly string[];
  /** The gateway's own sentence for that refusal. */
  error?: string;
  /** A close is in flight: both actions rest and the dialog refuses to be dismissed. */
  pending: boolean;
  /** The operator answered: `false` closes the lane, `true` closes it discarding the worktree. */
  onConfirm: (force: boolean) => void;
  onDismiss: () => void;
};

/** One lane's close confirmation as the controller holds it: which lane, what the guard refused, and why. */
export type FactoryCloseDialogState = {
  laneId: string;
  title: string;
  riskLines?: readonly string[];
  error?: string;
};

/** The markup, pure, so a test reads it without a DOM. */
export function renderFactoryCloseDialog(props: FactoryCloseDialogProps) {
  const riskLines = props.riskLines;
  const guard = riskLines === undefined
    ? nothing
    : html`<div class="factory-close-dialog__alert" role="alert" data-testid="factory-close-error">
        <p class="factory-close-dialog__error">${props.error ?? ""}</p>
        <ul class="factory-close-dialog__risks" data-testid="factory-close-risks">
          ${riskLines.map((line) => html`<li class="factory-close-dialog__risk">${line}</li>`)}
        </ul>
        <p class="factory-close-dialog__warn">Closing anyway discards that work.</p>
      </div>`;
  return html`<hui-dialog class="hui-modal-dialog factory-close-dialog" data-testid="factory-close-dialog"
    aria-labelledby="factory-close-title" dismissible=${props.pending ? "false" : nothing}
    @cancel=${(event: Event) => {
      event.preventDefault();
      if (!props.pending) props.onDismiss();
    }}>
    <div class="exec-approval-card factory-close-dialog__body">
      <h2 class="exec-approval-title factory-close-dialog__title" id="factory-close-title">Close “${props.title}”?</h2>
      <p class="exec-approval-sub factory-close-dialog__copy">Closing stops the lane and dismisses its open decision
        cards as superseded. Its checkout is removed when nothing would be lost, the branch of a lane that never opened
        a pull request is kept, its artifacts and ledger record stay, and its leader conversation is archived.</p>
      ${guard}
      <div class="factory-close-dialog__actions">
        ${riskLines === undefined
          ? html`<button type="button" class="btn" ?disabled=${props.pending} @click=${() => props.onDismiss()}>Cancel</button>
            <button type="button" class="btn primary" data-testid="factory-close-confirm" ?disabled=${props.pending}
              @click=${() => props.onConfirm(false)}>Close lane</button>`
          : html`<button type="button" class="btn" ?disabled=${props.pending} @click=${() => props.onDismiss()}>Keep it open</button>
            <button type="button" class="btn primary" data-testid="factory-close-force" ?disabled=${props.pending}
              @click=${() => props.onConfirm(true)}>Close and discard the worktree</button>`}
      </div>
    </div>
  </hui-dialog>`;
}

export class HuiFactoryCloseDialog extends HuiElement {
  static override properties = {
    title: { attribute: false },
    riskLines: { attribute: false },
    error: { attribute: false },
    pending: { type: Boolean },
    onConfirm: { attribute: false },
    onDismiss: { attribute: false },
  };

  declare title: string;
  declare riskLines: readonly string[] | undefined;
  declare error: string;
  declare pending: boolean;
  declare onConfirm: (force: boolean) => void;
  declare onDismiss: () => void;

  constructor() {
    super();
    this.title = "";
    this.riskLines = undefined;
    this.error = "";
    this.pending = false;
    this.onConfirm = () => undefined;
    this.onDismiss = () => undefined;
  }

  protected override updated(_changed: PropertyValues<this>): void {
    const dialog = this.querySelector("hui-dialog");
    if (dialog) ensureModal(dialog);
  }

  override render() {
    return renderFactoryCloseDialog({
      title: this.title,
      ...(this.riskLines !== undefined ? { riskLines: this.riskLines } : {}),
      error: this.error,
      pending: this.pending,
      onConfirm: (force) => this.onConfirm(force),
      onDismiss: () => this.onDismiss(),
    });
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-factory-close-dialog")) {
  customElements.define("hui-factory-close-dialog", HuiFactoryCloseDialog);
}

declare global {
  interface HTMLElementTagNameMap {
    "hui-factory-close-dialog": HuiFactoryCloseDialog;
  }
}
