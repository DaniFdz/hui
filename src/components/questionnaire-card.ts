/**
 * HUI's `ask_user_question` card, the transcript's last row while a question
 * waits: one to eight questions one at a time, stepped like ChatGPT's
 * questionnaire (a segmented progress bar, "Step 1 of 4", Back and Next in a
 * sticky footer). A question takes options (radios, or checkboxes for a
 * multi-select question) with a free-text row and, when options carry one, a
 * Markdown preview or a sandboxed HTML mockup beside them, showing the picked
 * option, the keyboard's focus, or the option a pointer hovers where the device
 * has a hover; a slider over a numeric range; or a long text. It keeps the
 * operator's picks while they move between questions and sends them all at once.
 * The card folds to one row, keeping every pick and the progress, so the
 * operator can read the conversation it covers and open it again where they
 * left it.
 *
 * Once the answer is sent the card is `resolved`: it draws one confirmed row
 * in place of the question and its footer — what was recorded, and that it
 * was — touches nothing and takes no second answer, and the stylesheet folds
 * it away from the height it was read at. The row carries no `role="status"`
 * of its own: the chat's dock around the card is the live region that
 * announces it, once.
 */
import { html, nothing, type PropertyValues } from "lit";
import { live } from "lit/directives/live.js";
import { HuiElement } from "../lit/hui-element.ts";
import { icons } from "../lib/icons.ts";
import { renderMarkdown } from "../lib/markdown/markdown.ts";
import { markdownBlocks } from "../lib/markdown/blocks.ts";
import { loadViewAssets } from "../lib/view-assets.ts";
import type { QuestionResponse, RuntimeQuestion } from "../api/sessions.ts";
import type { QuestionnaireOption, QuestionnaireQuestion } from "../api/schema/sessions.ts";
import { isPreviewImageUrl, isPreviewVideoUrl, questionnairePreview, type QuestionnairePreview, type QuestionnairePreviewFields } from "../lib/questionnaire-preview.ts";
import type { SliderChange } from "./ui-sdk/slider.ts";
import "./widget-card.ts";
// Registers `<hui-slider>`, HUI's slider: the SDK's where the browser supports it, HUI's own native range below it.
import "./ui-sdk/slider.ts";

loadViewAssets(() => import("../styles/questionnaire-card.css"));

type Draft = { selected: string[]; custom: string; customChosen: boolean; slider: number; text: string };

type OptionPreview = QuestionnairePreview;

/** The preview an option offers: its richest proof field (image, video, Mermaid, sandboxed HTML or Markdown). */
export function optionPreview(option: QuestionnaireOption | QuestionnairePreviewFields | undefined): OptionPreview | undefined {
  return questionnairePreview(option);
}

const emptyDraft = (question: QuestionnaireQuestion | undefined): Draft => ({
  selected: [],
  custom: "",
  customChosen: false,
  slider: question?.input === "slider" ? sliderStart(question) : 0,
  text: "",
});

/** An answer the card was handed to restore: the labels it had picked and any text it had typed. */
export type QuestionnaireInitialAnswer = { selected: readonly string[]; custom?: string };

/** A restored answer's draft for one question: picks back in their rows, typed text back in its field. */
function restoredDraft(question: QuestionnaireQuestion, answer: QuestionnaireInitialAnswer | undefined): Draft {
  const base = emptyDraft(question);
  if (!answer) return base;
  const custom = answer.custom ?? "";
  if (question.input === "text") return { ...base, text: custom || answer.selected[0] || "" };
  if (question.input === "slider") {
    const value = Number(custom || answer.selected[0]);
    return { ...base, slider: Number.isFinite(value) ? value : base.slider };
  }
  const labels = new Set(question.options.map((option) => option.label));
  const known = answer.selected.filter((label) => labels.has(label));
  const unknown = answer.selected.filter((label) => !labels.has(label)).join(", ");
  const typed = custom || unknown;
  return {
    ...base,
    selected: question.multiSelect ? known : known.slice(0, 1),
    custom: typed,
    customChosen: typed.trim() !== "",
  };
}

/** Where a slider starts: the middle of its range, on a step, like a neutral default. */
function sliderStart(question: QuestionnaireQuestion): number {
  const min = question.min ?? 0;
  const max = question.max ?? 0;
  const step = question.step ?? 1;
  return min + Math.round((max - min) / 2 / step) * step;
}

/** The answer a draft gives: chosen labels and typed text, a slider's raw value, or a long text. */
function draftReply(question: QuestionnaireQuestion, draft: Draft): { selected: string[]; custom?: string } {
  if (question.input === "slider") return { selected: [], custom: String(draft.slider) };
  if (question.input === "text") return { selected: [], custom: draft.text.trim() };
  const custom = draft.customChosen ? draft.custom.trim() : "";
  return { selected: [...draft.selected], ...(custom ? { custom } : {}) };
}

/** Whether the operator has an answer to give: a slider always has one, the rest need a pick or text. */
function answered(question: QuestionnaireQuestion, draft: Draft): boolean {
  if (question.input === "slider") return true;
  if (question.input === "text") return draft.text.trim() !== "";
  return draft.selected.length > 0 || (draft.customChosen && draft.custom.trim() !== "");
}

/** How many questions of the card already have an answer. */
export function answeredCount(questions: readonly QuestionnaireQuestion[], drafts: readonly Draft[]): number {
  return questions.filter((question, index) => answered(question, drafts[index] ?? emptyDraft(question))).length;
}

/** What one answer recorded, as the confirmed row says it back: the pick or the words of the question the card asks, a
 * slider's value as it reads, or nothing when the card asked several and says how many instead. */
export function recordedAnswer(question: QuestionnaireQuestion | undefined, draft: Draft | undefined): string {
  if (!question || !draft) return "";
  if (question.input === "text") return draft.text.trim();
  if (question.input === "slider") return sliderLabel(question, draft.slider);
  const typed = draft.customChosen ? draft.custom.trim() : "";
  return typed || draft.selected.join(", ");
}

/** A slider value as the operator reads it: grouped digits, then its unit. */
function sliderLabel(question: QuestionnaireQuestion, value: number): string {
  const step = question.step ?? 1;
  const digits = String(step).includes(".") ? String(step).split(".")[1]!.length : 0;
  const shown = new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
  return question.unit ? `${shown} ${question.unit}` : shown;
}

/** The same reading as the slider's format, kept stable per question: a new function every render would rewrite it. */
const sliderFormats = new WeakMap<QuestionnaireQuestion, (value: number) => string>();

function sliderFormat(question: QuestionnaireQuestion): (value: number) => string {
  const known = sliderFormats.get(question);
  if (known) return known;
  const format = (value: number) => sliderLabel(question, value);
  sliderFormats.set(question, format);
  return format;
}

/** No decorators: the chat view (and so this module) also loads in Node tests. */
export class QuestionnaireCard extends HuiElement {
  static override properties = {
    prompt: { attribute: false },
    onAnswer: { attribute: false },
    sharedPreview: { attribute: false },
    initialAnswers: { attribute: false },
    allowCancel: { attribute: false },
    idPrefix: {},
    step: { state: true },
    drafts: { state: true },
    previewed: { state: true },
    collapsed: { state: true },
    resolved: { attribute: false },
  };
  declare prompt: RuntimeQuestion;
  declare onAnswer: (answer: QuestionResponse) => void;
  /** Decision-level shared proof shown when the active option carries no preview of its own. */
  declare sharedPreview: QuestionnairePreviewFields | undefined;
  /** Answers to restore when the card opens again after an undo. */
  declare initialAnswers: readonly QuestionnaireInitialAnswer[] | undefined;
  /** Whether this caller offers Cancel: Factory Decisions hides it, since cancelling a card closes nothing. */
  declare allowCancel: boolean;
  /** The answer is sent: the card confirms it, then the stylesheet folds it away. */
  declare resolved: boolean;
  /** Unique within the page: two panes can show a card each. */
  declare idPrefix: string;
  declare private step: number;
  declare private drafts: Draft[];
  /** The option whose preview shows, per question. */
  declare private previewed: number[];
  /** Folded to one row so the conversation behind the card can be read. */
  declare private collapsed: boolean;
  /**
   * The device's hover capability, read from its first pointer: a phone has none, and its tap begins with a hover of
   * its own that must not preview before the pick.
   */
  #hover = typeof matchMedia === "function" ? matchMedia("(hover: hover)") : undefined;
  #promptId = "";
  /** The height the card was read at, taken once as it resolves: the fold starts there. */
  #resolvedHeight: number | undefined;
  /** Whether the answer that settled this card was a cancel, which records nothing. */
  #cancelled = false;

  constructor() {
    super();
    this.onAnswer = () => {};
    this.sharedPreview = undefined;
    this.initialAnswers = undefined;
    this.allowCancel = true;
    this.idPrefix = "questionnaire";
    this.step = 0;
    this.drafts = [];
    this.previewed = [];
    this.collapsed = false;
    this.resolved = false;
  }

  private get questions(): readonly QuestionnaireQuestion[] {
    return this.prompt.questions ?? [];
  }

  protected override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has("resolved")) {
      if (this.resolved && this.#resolvedHeight === undefined) {
        // The render that draws the confirmation cannot measure the card it replaces, so the height it folds from is
        // read here, while the question is still on screen. Focus leaves with it, before the card has nothing to hold it.
        this.#resolvedHeight = this.querySelector("form")?.getBoundingClientRect().height;
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && this.contains(focused)) focused.blur();
      } else if (!this.resolved && this.#resolvedHeight !== undefined) {
        // A refused answer puts the questions back as they were, so the control they left with takes the focus again.
        this.#resolvedHeight = undefined;
        void this.updateComplete.then(() => this.focusCurrent());
      }
    }
    // A snapshot re-sends the same card; only a new one starts over.
    if (this.prompt.id === this.#promptId) return;
    this.#promptId = this.prompt.id;
    this.step = 0;
    this.drafts = this.questions.map((question, index) => restoredDraft(question, this.initialAnswers?.[index]));
    const hasShared = questionnairePreview(this.sharedPreview) !== undefined;
    this.previewed = this.questions.map((question, index) => {
      const selected = this.drafts[index]?.selected[0];
      const picked = selected === undefined ? -1 : question.options.findIndex((option) => option.label === selected);
      if (picked >= 0) return picked;
      return hasShared ? -1 : Math.max(0, question.options.findIndex((option) => optionPreview(option)));
    });
    // A new call's questions open in full: only this card's operator folds it.
    this.collapsed = false;
    this.#cancelled = false;
  }

  /** The control the card focuses when it opens or changes question. */
  focusCurrent(): void {
    const target = this.querySelector<HTMLElement>(".questionnaire-card__options [tabindex=\"0\"], .questionnaire-card__slider, .questionnaire-card__text");
    target?.focus();
  }

  #update(index: number, change: (draft: Draft) => Draft): void {
    this.drafts = this.drafts.map((draft, each) => each === index ? change(draft) : draft);
  }

  #pick(label: string): void {
    const question = this.questions[this.step]!;
    this.#update(this.step, (draft) => question.multiSelect
      ? { ...draft, selected: draft.selected.includes(label) ? draft.selected.filter((each) => each !== label) : [...draft.selected, label] }
      : { ...draft, selected: [label], customChosen: false });
  }

  /**
   * Shows one option's preview. The preview follows the option the operator picked, the one the keyboard's focus moved
   * to, or the one a pointer hovers where the device has a hover — never the focus a press gives a row: the card would
   * grow to hold the other preview, the transcript would keep its live edge, and the row under the finger would move
   * before the press is released, which loses the very pick the press was for.
   */
  #preview(index: number): void {
    const option = this.questions[this.step]?.options[index];
    if (!option) return;
    // An option with no own preview falls back to the shared proof beside the question, instead of keeping the last
    // hovered option's proof on screen.
    const target = optionPreview(option) ? index : -1;
    if (this.previewed[this.step] === target) return;
    this.previewed = this.previewed.map((each, step) => step === this.step ? target : each);
  }

  /** Whether this device has a hover at all: without one, a tap's own hover must not swap the preview. */
  #hasHover(): boolean {
    return this.#hover?.matches ?? true;
  }

  #go(step: number): void {
    if (step < 0 || step >= this.questions.length) return;
    this.step = step;
    void this.updateComplete.then(() => this.focusCurrent());
  }

  /** Folds the card to one row, or opens it again where the operator left it. */
  #fold(folded: boolean): void {
    if (this.resolved || this.collapsed === folded) return;
    this.collapsed = folded;
    void this.updateComplete.then(() => {
      if (folded) this.querySelector<HTMLElement>(".chat-question-panel__collapsed-button")?.focus();
      else this.focusCurrent();
    });
  }

  /** Next question, or Submit on the last one. */
  #advance(): void {
    if (this.step < this.questions.length - 1) this.#go(this.step + 1);
    else this.#submit();
  }

  #submit(): void {
    if (this.resolved) return;
    if (!this.drafts.some((draft, index) => answered(this.questions[index]!, draft))) return;
    // A cancel that never left HUI, or an answer that was refused and restored, leaves the mark behind: this one is an
    // answer, and the row it confirms says so.
    this.#cancelled = false;
    this.onAnswer({ answers: this.drafts.map((draft, index) => draftReply(this.questions[index]!, draft)) });
  }

  /** Sends a cancel, which the confirmed row says in place of an answer. A caller with no Cancel ignores it. */
  #cancel(): void {
    if (!this.allowCancel) return;
    this.#cancelled = true;
    this.onAnswer({ cancelled: true });
  }

  #keydown(event: KeyboardEvent): void {
    // A sent answer leaves nothing to answer: no key reaches the card again.
    if (this.resolved) return;
    // An input method's Enter and Escape belong to its composition.
    if (event.isComposing) return;
    // Folded, the bar's own Enter and Space open the card. Escape does too, since
    // an Escape that reached the page while the questions wait would stop the run.
    if (this.collapsed) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      this.#fold(false);
      return;
    }
    const target = event.target as HTMLElement;
    const field = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target : undefined;
    const typing = field !== undefined;
    const slider = field instanceof HTMLInputElement && field.type === "range";
    if (event.key === "Escape") {
      // Consumed either way, or the page's Escape would stop the run. Typed text is
      // worth more than a keystroke: the first Escape only leaves the field, for the options.
      event.preventDefault();
      if (field && field.value.trim()) this.focusCurrent();
      else this.#cancel();
      return;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      this.#advance();
      return;
    }
    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const question = this.questions[this.step]!;
    const rows = [...this.querySelectorAll<HTMLElement>(".questionnaire-card__options [data-row]")];
    const current = rows.indexOf(target.closest<HTMLElement>("[data-row]")!);
    // ↑/↓ leave the one-line field too; every other key types in it. A slider owns its arrows.
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !slider) {
      event.preventDefault();
      const next = rows[(current + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length];
      this.#focusRow(next);
      return;
    }
    if (typing) return;
    if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && this.questions.length > 1) {
      event.preventDefault();
      this.#go(this.step + (event.key === "ArrowRight" ? 1 : -1));
      return;
    }
    if (question.input !== "options") return;
    const number = Number(event.key);
    if (Number.isInteger(number) && number >= 1 && number <= rows.length) {
      event.preventDefault();
      const row = rows[number - 1]!;
      if (number <= question.options.length) this.#pick(question.options[number - 1]!.label);
      this.#focusRow(row);
      return;
    }
    // Enter on an option moves on, choosing a single-select one first; Space toggles a checkbox, as a click does.
    if (event.key === "Enter" && target.dataset["option"] !== undefined) {
      event.preventDefault();
      if (!question.multiSelect) this.#pick(target.dataset["option"]);
      this.#advance();
    }
  }

  #focusRow(row: HTMLElement | undefined): void {
    if (!row) return;
    const input = row.querySelector("input");
    (input ?? row).focus();
  }

  /** The folded card: one row with the progress, what is answered and how to open it again. */
  #renderFolded(question: QuestionnaireQuestion, titleId: string) {
    const questions = this.questions;
    const done = answeredCount(questions, this.drafts);
    const single = questions.length === 1;
    // A lone question shows itself; several show how many are already answered.
    const note = single ? question.question : done ? `${done} answered` : "";
    return html`<form class="session-question-card chat-question-panel questionnaire-card questionnaire-card--collapsed chat-question-panel--collapsed"
      data-testid="question-card" aria-labelledby=${titleId} @keydown=${(event: KeyboardEvent) => this.#keydown(event)}>
      <button type="button" class="chat-question-panel__collapsed-button" aria-expanded="false" data-testid="question-unfold"
        @click=${() => this.#fold(false)}>
        <span id=${titleId} class="questionnaire-card__collapsed-copy"><strong>${single ? question.header : "Interactive questionnaire"}</strong>${note ? html`<span class="questionnaire-card__collapsed-note">${note}</span>` : nothing}</span>
        <span class="chat-question-panel__progress" aria-label=${`Question ${this.step + 1} of ${questions.length}`}>${this.step + 1}/${questions.length}</span>
        <span class="chat-question-panel__chevron">${icons.chevronUp}</span>
      </button>
    </form>`;
  }

  /** The card once its answer is sent: one row that says what was recorded, in place of the question and its footer.
   * It carries no control at all, so nothing on it can be pressed or typed into while the stylesheet folds it away. */
  #renderResolved() {
    const several = this.questions.length > 1;
    const label = this.#cancelled ? "Cancelled" : several ? "Answers sent" : "Answer sent";
    // "Answers sent" already says how it went; the count earns its place only when some question was left blank.
    const answered = answeredCount(this.questions, this.drafts);
    const recorded = this.#cancelled ? ""
      : several ? (answered < this.questions.length ? `${answered} of ${this.questions.length}` : "")
        : recordedAnswer(this.questions[0], this.drafts[0]);
    return html`<form class="session-question-card chat-question-panel questionnaire-card" data-testid="question-card" data-resolved="true"
      style=${this.#resolvedHeight === undefined ? nothing : `--questionnaire-card-height: ${this.#resolvedHeight}px`}>
      <p class="questionnaire-card__resolved" data-testid="question-resolved">
        <span class="questionnaire-card__resolved-mark" aria-hidden="true">${icons.check}</span>
        <span class="questionnaire-card__resolved-label">${label}</span>
        ${recorded ? html`<span class="questionnaire-card__resolved-detail">${recorded}</span>` : nothing}
      </p>
    </form>`;
  }

  protected override render() {
    if (this.resolved) return this.#renderResolved();
    const questions = this.questions;
    const question = questions[this.step];
    if (!question) return nothing;
    const titleId = `${this.idPrefix}-title`;
    if (this.collapsed) return this.#renderFolded(question, titleId);
    const draft = this.drafts[this.step] ?? emptyDraft(question);
    const multi = question.multiSelect;
    const last = this.step === questions.length - 1;
    const previewIndex = this.previewed[this.step] ?? -1;
    const previewOption = question.input === "options" && previewIndex >= 0 ? question.options[previewIndex] : undefined;
    const optionOwn = question.input === "options" ? optionPreview(previewOption) : undefined;
    const preview = optionOwn ?? questionnairePreview(this.sharedPreview);
    const previewTitle = optionOwn && previewOption ? previewOption.label : question.header;
    const previewNode = this.#renderPreview(preview, previewTitle);
    const answerBody = question.input === "slider" ? this.#renderSlider(question, draft) : question.input === "text" ? this.#renderText(question, draft) : undefined;
    const focusIndex = Math.max(0, question.options.findIndex((option) => draft.selected.includes(option.label)));
    const customOn = draft.customChosen && draft.custom.trim() !== "";
    return html`<form class="session-question-card chat-question-panel questionnaire-card" data-testid="question-card" aria-labelledby=${titleId}
      @submit=${(event: SubmitEvent) => { event.preventDefault(); this.#advance(); }}
      @keydown=${(event: KeyboardEvent) => this.#keydown(event)}>
      <button type="button" class="chat-question-panel__topline questionnaire-card__fold" aria-expanded="true" data-testid="question-fold"
        @click=${() => this.#fold(true)}>
        <strong class="chat-question-panel__title">${questions.length > 1 ? "Interactive questionnaire" : question.header}</strong>
        <span class="questionnaire-card__step-label">${questions.length > 1 ? `STEP ${this.step + 1} OF ${questions.length}` : "1/1"}</span>
        <span class="chat-question-panel__chevron">${icons.chevronDown}</span>
      </button>
      ${questions.length > 1 ? html`<div class="questionnaire-card__progress" role="progressbar" aria-label=${`Step ${this.step + 1} of ${questions.length}`}
        aria-valuemin="1" aria-valuemax=${questions.length} aria-valuenow=${this.step + 1}>
        ${questions.map((each, index) => html`<span class="questionnaire-card__segment" data-state=${index < this.step ? "done" : index === this.step ? "current" : "todo"}
          title=${each.header}></span>`)}
      </div>` : nothing}
      ${questions.length > 1 ? html`<div class="questionnaire-card__section">${question.header}</div>` : nothing}
      <div class="chat-question-panel__heading">
        <span id=${titleId} class="chat-question-panel__prompt">${question.question}</span>
      </div>
      ${multi ? html`<div class="questionnaire-card__hint">Choose all that apply.</div>` : nothing}
      ${answerBody !== undefined ? (previewNode ? html`<div class="questionnaire-card__body questionnaire-card__body--preview">${answerBody}${previewNode}</div>` : answerBody) : html`
      <div class="questionnaire-card__body ${preview ? "questionnaire-card__body--preview" : ""}">
        <div class="chat-question-panel__options questionnaire-card__options" role=${multi ? "group" : "radiogroup"} aria-labelledby=${titleId}>
          ${question.options.map((option, index) => {
            const selected = draft.selected.includes(option.label);
            return html`<button type="button" data-row data-option=${option.label} data-testid="question-option"
              class="chat-question-panel__option ${selected ? "chat-question-panel__option--selected" : ""}"
              role=${multi ? "checkbox" : "radio"} aria-checked=${String(selected)} tabindex=${index === focusIndex ? "0" : "-1"}
              @click=${() => { this.#pick(option.label); this.#preview(index); }}
              @focus=${(event: FocusEvent) => { if ((event.currentTarget as HTMLElement).matches(":focus-visible")) this.#preview(index); }}
              @mouseenter=${() => { if (this.#hasHover()) this.#preview(index); }}>
              <span class="chat-question-panel__option-marker" aria-hidden="true">${selected ? "✓" : ""}</span>
              <span class="chat-question-panel__option-copy"><strong>${option.label}</strong>${option.description ? html`<small>${option.description}</small>` : nothing}</span>
              <kbd>${index + 1}</kbd>
            </button>`;
          })}
          <label data-row class="chat-question-panel__option chat-question-panel__option--other ${customOn ? "chat-question-panel__option--selected" : ""}">
            <span class="chat-question-panel__option-marker" aria-hidden="true">${customOn ? "✓" : ""}</span>
            <input type="text" class="chat-question-panel__other" data-testid="question-free-text" maxlength="4000" placeholder="Type something…" aria-label="Your own answer"
              .value=${live(draft.custom)}
              @input=${(event: Event) => {
                const value = (event.currentTarget as HTMLInputElement).value;
                this.#update(this.step, (each) => ({ ...each, custom: value, customChosen: value.trim() !== "", ...(multi || !value.trim() ? {} : { selected: [] }) }));
              }} />
            <kbd>${question.options.length + 1}</kbd>
          </label>
        </div>
        ${previewNode}
      </div>`}
      <footer class="chat-question-panel__footer">
        ${this.step > 0 ? html`<button type="button" class="btn btn--sm chat-question-panel__back" @click=${() => this.#go(this.step - 1)}>Back</button>` : nothing}
        ${this.allowCancel
          ? html`<button type="button" class="btn btn--sm chat-question-panel__skip" @click=${() => this.#cancel()}>Cancel</button>`
          : nothing}
        <button type="submit" class="btn btn--sm primary" ?disabled=${last && !this.drafts.some((draft, index) => answered(this.questions[index]!, draft))}>${last ? "Submit" : html`Next <span class="questionnaire-card__arrow" aria-hidden="true">→</span>`}</button>
      </footer>
    </form>`;
  }

  /** One proof pane preview: image (zoomable), video (inline), Mermaid, sandboxed HTML or Markdown. */
  #renderPreview(preview: QuestionnairePreview | undefined, title: string) {
    if (!preview) return nothing;
    if (preview.kind === "html") {
      return html`<div class="questionnaire-card__preview questionnaire-card__preview--widget" aria-label="Preview" role="region" data-testid="question-preview" data-preview-kind="html">
        <hui-widget-card compact .widgetTitle=${`${title} preview`} .code=${preview.value}></hui-widget-card>
      </div>`;
    }
    if (preview.kind === "image") {
      if (!isPreviewImageUrl(preview.value)) return nothing;
      return html`<div class="questionnaire-card__preview questionnaire-card__preview--image" aria-label="Preview" role="region" data-testid="question-preview" data-preview-kind="image">
        <button type="button" class="questionnaire-card__preview-image-btn" data-hui-tooltip="Open image viewer"
          @click=${(event: MouseEvent) => {
            const trigger = event.currentTarget as HTMLElement;
            void import("./media-viewer.ts").then(({ openMediaViewer }) => openMediaViewer({ kind: "image", src: preview.value, name: title }, trigger));
          }}>
          <img class="questionnaire-card__preview-image" data-testid="question-preview-image" src=${preview.value} alt=${title} loading="lazy" />
        </button>
      </div>`;
    }
    if (preview.kind === "video") {
      if (!isPreviewVideoUrl(preview.value)) return nothing;
      return html`<div class="questionnaire-card__preview questionnaire-card__preview--video" aria-label="Preview" role="region" data-testid="question-preview" data-preview-kind="video">
        <video class="questionnaire-card__preview-video" data-testid="question-preview-video" controls playsinline preload="none" src=${preview.value} aria-label=${`${title} video`}></video>
      </div>`;
    }
    if (preview.kind === "mermaid") {
      return html`<div class="questionnaire-card__preview questionnaire-card__preview--mermaid" aria-label="Preview" role="region" data-testid="question-preview" data-preview-kind="mermaid">
        <div class="chat-text" ${markdownBlocks()}>${renderMarkdown(`\`\`\`mermaid\n${preview.value}\n\`\`\``)}</div>
      </div>`;
    }
    return html`<div class="questionnaire-card__preview" aria-label="Preview" role="region" data-testid="question-preview" data-preview-kind="markdown">
      <div class="chat-text" ${markdownBlocks()}>${renderMarkdown(preview.value)}</div>
    </div>`;
  }

  /**
   * A numeric answer with its range: the value reads large above the track. The slider is announced as the answer the
   * operator reads — its unit and grouping — rather than as the raw number it stores.
   */
  #renderSlider(question: QuestionnaireQuestion, draft: Draft) {
    const min = question.min ?? 0;
    const max = question.max ?? 0;
    const step = question.step ?? 1;
    return html`<div class="questionnaire-card__answer questionnaire-card__answer--slider">
      <output class="questionnaire-card__value" for=${`${this.idPrefix}-slider`} aria-live="polite">${sliderLabel(question, draft.slider)}</output>
      <hui-slider id=${`${this.idPrefix}-slider`} class="questionnaire-card__slider" .value=${draft.slider} min=${min} max=${max} step=${step}
        labelledby=${`${this.idPrefix}-title`} .valueText=${sliderFormat(question)}
        @hui-input=${(event: CustomEvent<SliderChange>) => {
          this.#update(this.step, (each) => ({ ...each, slider: event.detail.value }));
        }}></hui-slider>
      <div class="questionnaire-card__range"><span>${sliderLabel(question, min)}</span><span>${sliderLabel(question, max)}</span></div>
    </div>`;
  }

  /** Long text, in a field that grows with what the operator writes. */
  #renderText(question: QuestionnaireQuestion, draft: Draft) {
    return html`<div class="questionnaire-card__answer questionnaire-card__answer--text">
      <textarea class="questionnaire-card__text" rows="4" maxlength="4000" aria-labelledby=${`${this.idPrefix}-title`}
        placeholder=${question.placeholder ?? "Type your answer…"}
        .value=${live(draft.text)}
        @input=${(event: Event) => {
          const value = (event.currentTarget as HTMLTextAreaElement).value;
          this.#update(this.step, (each) => ({ ...each, text: value }));
        }}></textarea>
    </div>`;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-questionnaire-card")) customElements.define("hui-questionnaire-card", QuestionnaireCard);
