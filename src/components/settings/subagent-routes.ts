/** Compact subagent route summaries and the shared Add/Edit modal. Only confirmed saves replace a stored route. */
import { html, nothing } from "lit";
import { property } from "lit/decorators.js";
import { HuiElement } from "../../lit/hui-element.ts";
import { closeModal, ensureModal } from "../../lib/modal-dialog.ts";
import { routeNameIsValid, type Settings } from "../../lib/settings/settings.ts";
import { PI_THINKING_LEVELS } from "../../lib/thinking.ts";
import type { PickerOption } from "../../lib/picker-options.ts";
import {
  renderSettingsAction, renderSettingsChoice, renderSettingsInput, renderSettingsRow, renderSettingsSection,
} from "../../views/settings-layout.ts";

type Route = Settings["models"]["routes"][number];
type Editor = { kind: "add"; draft: Route } | { kind: "edit"; original: Route; draft: Route };

export class HuiSubagentRoutes extends HuiElement {
  @property({ attribute: false }) routes: readonly Route[] = [];
  @property({ attribute: false }) models: readonly PickerOption[] = [];
  @property({ attribute: false }) onSave!: (route: Route, originalName?: string) => Promise<boolean>;
  @property({ attribute: false }) onRemove!: (name: string) => void;
  #editor: Editor | undefined;
  #pending = false;
  #error = "";

  override updated() {
    const dialog = this.querySelector("dialog");
    if (dialog) ensureModal(dialog);
  }

  #open(route?: Route) {
    if (route) this.#editor = { kind: "edit", original: route, draft: { ...route } };
    else {
      if (this.routes.length >= 50) return;
      this.#editor = { kind: "add", draft: { name: "", description: "", model: "" } };
    }
    this.#error = "";
    this.requestUpdate();
  }

  #close() {
    if (this.#pending) return;
    closeModal(this.querySelector("dialog") ?? undefined);
    this.#editor = undefined;
    this.#error = "";
    this.requestUpdate();
  }

  async #submit(event: SubmitEvent) {
    event.preventDefault();
    const editor = this.#editor;
    if (!editor || this.#pending) return;
    const { draft } = editor;
    const original = editor.kind === "edit" ? editor.original : undefined;
    const name = draft.name.trim();
    this.#error = !routeNameIsValid(name) ? "Use 1 to 40 letters, digits, underscores, dots or hyphens."
      : this.routes.some((route) => route.name !== original?.name && route.name === name) ? "That route name is already in use."
      : !original && this.routes.length >= 50 ? "You can add up to 50 routes."
      : draft.model !== "" && !this.models.some((model) => model.value === draft.model) && draft.model !== original?.model ? "Choose an available model." : "";
    if (this.#error) {
      this.requestUpdate();
      this.querySelector<HTMLInputElement>('input[name="name"]')?.focus();
      return;
    }
    this.#pending = true;
    this.requestUpdate();
    let saved = false;
    try {
      saved = await this.onSave({ ...draft, name }, original?.name);
    } catch {
      saved = false;
    }
    this.#pending = false;
    if (saved) this.#close();
    else {
      this.#error = "Could not save the route. Try again.";
      this.requestUpdate();
    }
  }

  #dialog() {
    const editor = this.#editor;
    if (!editor) return nothing;
    const { draft } = editor;
    const editing = editor.kind === "edit";
    return html`<dialog class="hui-modal-dialog subagent-route-dialog" aria-labelledby="route-editor-title" aria-describedby="route-editor-description"
      @cancel=${(event: Event) => { event.preventDefault(); this.#close(); }}
      @keydown=${(event: KeyboardEvent) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          this.#close();
        }
      }}>
      <form class="exec-approval-card" aria-busy=${String(this.#pending)} @submit=${(event: SubmitEvent) => void this.#submit(event)}>
        <div class="exec-approval-title" id="route-editor-title">${editing ? "Edit route" : "Add route"}</div>
        <div class="exec-approval-sub" id="route-editor-description">${editing ? "Changes apply to new subagents after you save." : "Choose a name; a model is optional and inherits the caller's."}</div>
        <label class="field input-dialog__field"><span>Name</span>
          ${renderSettingsInput({
            label: "Name",
            name: "name",
            required: true,
            maxLength: 40,
            autocomplete: "off",
            spellcheck: false,
            placeholder: "e.g. fast or deep",
            disabled: this.#pending,
            value: draft.name,
            data: { autofocus: true },
            onInput: (value) => { draft.name = value; this.#error = ""; this.requestUpdate(); },
          })}</label>
        <label class="field input-dialog__field"><span>Description</span>
          ${renderSettingsInput({
            label: "Description",
            name: "description",
            maxLength: 200,
            placeholder: "When should an agent use this route?",
            disabled: this.#pending,
            value: draft.description,
            onInput: (value) => { draft.description = value; },
          })}</label>
        <div class="field input-dialog__field"><span>Model</span>
          ${renderSettingsChoice({ label: "Model", value: draft.model, options: [{ value: "", label: "Inherit the caller's model" }, ...this.models], searchable: true, disabled: this.#pending,
            onChange: (model) => { draft.model = model; this.requestUpdate(); } })}</div>
        <div class="field input-dialog__field"><span>Thinking</span>
          ${renderSettingsChoice({ label: "Thinking", value: draft.thinking ?? "", disabled: this.#pending,
            options: [{ value: "", label: "Inherit parent" }, ...PI_THINKING_LEVELS.map((level) => ({ value: level, label: level }))],
            onChange: (value) => { draft.thinking = PI_THINKING_LEVELS.find((level) => level === value); this.requestUpdate(); } })}</div>
        ${this.#error ? html`<p class="exec-approval-error" role="alert">${this.#error}</p>` : nothing}
        <div class="exec-approval-actions">
          <button type="submit" class="btn primary" ?disabled=${this.#pending}>${this.#pending ? "Saving…" : editing ? "Save changes" : "Add route"}</button>
          <button type="button" class="btn" ?disabled=${this.#pending} @click=${() => this.#close()}>Cancel</button>
        </div>
      </form>
    </dialog>`;
  }

  override render() {
    return html`${renderSettingsSection({
      heading: "Subagent routes",
      description: html`Named roles for subagents. An agent passes a name to <code>sessions_spawn</code> as <code>route</code>; the prompt lists your names and descriptions. A route without a model inherits the caller's model and thinking.`,
      actions: renderSettingsAction({ label: "Add route", size: "sm", disabled: this.routes.length >= 50, onClick: () => this.#open() }),
      body: this.routes.length ? this.routes.map((route) => renderSettingsRow({
        data: { role: "group", "aria-label": `Route ${route.name}` },
        title: route.name,
        description: html`${route.description ? html`<span>${route.description}</span><br />` : nothing}<span>${route.model ? this.models.find((model) => model.value === route.model)?.label ?? route.model : "Inherits the caller's model"} · ${route.thinking ?? "Inherit parent"}</span>`,
        control: html`${renderSettingsAction({
          label: "Edit",
          size: "sm",
          data: { "aria-label": `Edit route ${route.name}` },
          onClick: () => this.#open(route),
        })}${renderSettingsAction({
          label: "Remove",
          size: "sm",
          variant: "ghost",
          data: { "aria-label": `Remove route ${route.name}` },
          onClick: () => this.onRemove(route.name),
        })}`,
      })) : renderSettingsRow({
        title: "No routes yet",
        description: this.models.length ? "Agents inherit their own model until you name a route." : "A route without a model works without a provider; agents inherit their own.",
      }),
    })}${this.#dialog()}`;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-subagent-routes")) customElements.define("hui-subagent-routes", HuiSubagentRoutes);
