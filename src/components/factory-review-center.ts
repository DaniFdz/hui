/**
 * `<hui-factory-review-center>`: the Software Factory's Decisions card, backed by the shared
 * `<hui-questionnaire-card>` the chat uses. It walks open decisions one at a time with a compact `1 of N` stepper
 * (Prev / Next / Skip, hidden in `single` mode), shows the strict three-part agent brief above the questionnaire, a
 * decision-level shared proof pane that gives way to an option's own preview on hover, focus or selection, and a
 * link to open the lane; answering queues a 5-second Undo before committing the structured answer to the gateway,
 * and an unmount, a hidden page or a pagehide flushes every pending commit with `keepalive` so a navigation off the
 * page does not lose the answer.
 */
import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import type { FactoryAnswerOptions } from "../api/factory.ts";
import type { FactoryDecision } from "../api/schema/factory.ts";
import type { QuestionResponse } from "../api/sessions.ts";
import { HuiElement } from "../lit/hui-element.ts";
import {
  REVIEW_UNDO_MS,
  buildDecisionAnswer,
  decisionQuestionnaire,
  focusedReviewSelection,
  queueDecisionItems,
  type ReviewCommitAnswer,
  type ReviewDecisionItem,
} from "../lib/factory/review-center.ts";
import type { QuestionnaireInitialAnswer } from "./questionnaire-card.ts";
import "./questionnaire-card.ts";

export type { ReviewCommitAnswer } from "../lib/factory/review-center.ts";

type PendingUndo = {
  decisionId: string;
  title: string;
  answer: ReviewCommitAnswer;
  timer: ReturnType<typeof setTimeout>;
};

export class FactoryReviewCenterElement extends HuiElement {
  @property({ attribute: false }) decisions: readonly FactoryDecision[] = [];
  @property({ attribute: false }) busyIds: ReadonlySet<string> = new Set();
  @property({ attribute: false }) onCommitAnswer?: (decisionId: string, answer: ReviewCommitAnswer, options?: FactoryAnswerOptions) => void;
  @property({ attribute: false }) onOpenLane?: (laneId: string) => void;
  @property({ type: String }) override title = "Decisions";
  /** Single-decision mode (used on Lane Detail): omits the stepper and draws just the card. */
  @property({ type: Boolean }) single = false;
  @property({ type: Number }) undoWindowMs = REVIEW_UNDO_MS;
  /** The decision a deep link named: once it is among the visible items, it is selected and its card scrolled into view. */
  @property({ attribute: false }) focusId = "";

  @state() private selectedId = "";
  @state() private pendingOrder: readonly string[] = [];
  @state() private committedIds: ReadonlySet<string> = new Set();
  @state() private restoreAnswers: ReadonlyMap<string, readonly QuestionnaireInitialAnswer[]> = new Map();
  @state() private liveAnnouncement = "";

  #pending = new Map<string, PendingUndo>();
  #scrollToFocus = false;
  /** The focusId last applied to the selection: a poll that redraws the list must not pull the operator back to it. */
  #appliedFocus = "";

  /** Flushes pending answers as the page goes away, with the browser keeping the write alive past teardown. */
  #onPageHide = (): void => {
    this.flushPending({ keepalive: true });
  };

  /** A hidden page (a locked phone, a backgrounded tab) commits its pending answers before the browser may freeze it. */
  #onVisibilityChange = (): void => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") this.flushPending({ keepalive: true });
  };

  override connectedCallback(): void {
    super.connectedCallback();
    if (typeof window !== "undefined") window.addEventListener("pagehide", this.#onPageHide);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.#onVisibilityChange);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (typeof window !== "undefined") window.removeEventListener("pagehide", this.#onPageHide);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.#onVisibilityChange);
    this.flushPending({ keepalive: true });
  }

  /** Commit every pending undo immediately (unmount or teardown): each answer still reaches the gateway once. */
  flushPending(options?: FactoryAnswerOptions): void {
    const entries = [...this.#pending.values()];
    this.#pending.clear();
    this.pendingOrder = [];
    if (entries.length === 0) return;
    const committed = new Set(this.committedIds);
    for (const entry of entries) {
      clearTimeout(entry.timer);
      committed.add(entry.decisionId);
      this.onCommitAnswer?.(entry.decisionId, entry.answer, options);
    }
    this.committedIds = committed;
  }

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has("decisions") || changed.has("busyIds")) this.#reconcileCommitted();
    if (changed.has("decisions") || changed.has("busyIds") || changed.has("pendingOrder") || changed.has("committedIds") || changed.has("single")) {
      const visible = this.#visibleItems();
      if (!visible.some((item) => item.id === this.selectedId)) {
        this.selectedId = visible[0]?.id ?? "";
      }
    }
    const target = this.focusId.trim();
    if (!target) this.#appliedFocus = "";
    if (target && target !== this.#appliedFocus && (changed.has("focusId") || changed.has("decisions"))) {
      const next = focusedReviewSelection(this.#visibleItems(), target, this.selectedId);
      if (next === target) {
        this.#appliedFocus = target;
        this.selectedId = target;
        this.#scrollToFocus = true;
      }
    }
  }

  override updated(changed: PropertyValues): void {
    super.updated(changed);
    if (!this.#scrollToFocus) return;
    this.#scrollToFocus = false;
    this.querySelector<HTMLElement>(`[data-testid="factory-decision-card"]`)?.scrollIntoView?.({ block: "nearest" });
  }

  /**
   * Keeps the hidden set honest after a commit settles: a decision still open in the ledger once its answer request is
   * no longer busy (the POST failed) is shown again, and a settled decision's committed id and restored draft are let
   * go. A card stays hidden between the undo window ending and the busy prop arriving, while its answer is in flight.
   */
  #reconcileCommitted(): void {
    const openIds = new Set(this.decisions.filter((decision) => decision.status === "open").map((decision) => decision.id));
    if (this.committedIds.size > 0) {
      const kept = [...this.committedIds].filter((id) => openIds.has(id) && this.busyIds.has(id));
      if (kept.length !== this.committedIds.size) this.committedIds = new Set(kept);
    }
    if (this.restoreAnswers.size > 0) {
      const kept = [...this.restoreAnswers].filter(([id]) => openIds.has(id));
      if (kept.length !== this.restoreAnswers.size) this.restoreAnswers = new Map(kept);
    }
  }

  #visibleItems(): readonly ReviewDecisionItem[] {
    const pending = new Set(this.pendingOrder);
    return queueDecisionItems(this.decisions).filter((item) =>
      !pending.has(item.id) && !this.committedIds.has(item.id) && !this.busyIds.has(item.id));
  }

  #currentItem(items: readonly ReviewDecisionItem[]): ReviewDecisionItem | undefined {
    return items.find((item) => item.id === this.selectedId) ?? items[0];
  }

  #latestUndo(): PendingUndo | undefined {
    const id = this.pendingOrder[this.pendingOrder.length - 1];
    return id === undefined ? undefined : this.#pending.get(id);
  }

  #select(id: string): void {
    if (this.selectedId === id) return;
    this.selectedId = id;
  }

  #step(delta: 1 | -1): void {
    const items = this.#visibleItems();
    if (items.length <= 1) return;
    const index = items.findIndex((item) => item.id === this.selectedId);
    const next = items[(Math.max(0, index) + delta + items.length) % items.length];
    if (next) this.#select(next.id);
  }

  #skip(): void {
    const items = this.#visibleItems();
    const current = this.#currentItem(items);
    if (!current) return;
    const index = items.findIndex((item) => item.id === current.id);
    const next = items[(index + 1) % items.length];
    if (next && next.id !== current.id) this.#select(next.id);
    this.liveAnnouncement = `Skipped ${current.title}.`;
  }

  #onAnswer(item: ReviewDecisionItem, response: QuestionResponse): void {
    if (response.cancelled) return;
    if (this.busyIds.has(item.id) || this.#pending.has(item.id) || this.committedIds.has(item.id)) return;
    const replies = response.answers ?? [];
    const answer = buildDecisionAnswer(item.decision, replies.map((reply) => ({
      selected: reply.selected,
      ...(reply.custom !== undefined ? { custom: reply.custom } : {}),
    })));
    if (answer === undefined) return;
    const restoreAnswers: readonly QuestionnaireInitialAnswer[] = replies.map((reply) => ({
      selected: [...reply.selected],
      ...(reply.custom !== undefined ? { custom: reply.custom } : {}),
    }));
    const timer = setTimeout(() => this.#commit(item.id), this.undoWindowMs);
    this.#pending.set(item.id, { decisionId: item.id, title: item.title, answer, timer });
    this.pendingOrder = [...this.pendingOrder, item.id];
    this.restoreAnswers = new Map(this.restoreAnswers).set(item.id, restoreAnswers);
    const remaining = this.#visibleItems();
    if (remaining.length > 0) this.selectedId = remaining[0]!.id;
    this.liveAnnouncement = `Answer queued for ${item.title}. Undo within ${Math.round(this.undoWindowMs / 1000)} seconds.`;
  }

  #commit(decisionId: string): void {
    const entry = this.#pending.get(decisionId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.#pending.delete(decisionId);
    this.pendingOrder = this.pendingOrder.filter((id) => id !== decisionId);
    const committed = new Set(this.committedIds);
    committed.add(decisionId);
    this.committedIds = committed;
    this.onCommitAnswer?.(decisionId, entry.answer);
    this.liveAnnouncement = `Answer sent for ${entry.title}.`;
  }

  #undo(): void {
    const decisionId = this.pendingOrder[this.pendingOrder.length - 1];
    if (decisionId === undefined) return;
    const entry = this.#pending.get(decisionId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.#pending.delete(decisionId);
    this.pendingOrder = this.pendingOrder.filter((id) => id !== decisionId);
    this.selectedId = decisionId;
    this.liveAnnouncement = `Undid the answer for ${entry.title}.`;
  }

  #restoreFor(decisionId: string): readonly QuestionnaireInitialAnswer[] | undefined {
    return this.restoreAnswers.get(decisionId);
  }

  #renderStepper(items: readonly ReviewDecisionItem[], current: ReviewDecisionItem | undefined): TemplateResult | typeof nothing {
    if (this.single || !current) return nothing;
    const index = Math.max(0, items.findIndex((item) => item.id === current.id));
    return html`<div class="factory-decisions__stepper" data-testid="factory-decision-stepper">
      <button type="button" class="btn btn--sm" data-testid="factory-decision-prev" ?disabled=${items.length <= 1}
        @click=${() => this.#step(-1)}>Prev</button>
      <span class="factory-decisions__position" data-testid="factory-decision-position">${index + 1} of ${items.length}</span>
      <button type="button" class="btn btn--sm" data-testid="factory-decision-next" ?disabled=${items.length <= 1}
        @click=${() => this.#step(1)}>Next</button>
      <button type="button" class="btn btn--sm" data-testid="factory-decision-skip"
        ?disabled=${items.length <= 1} @click=${() => this.#skip()}>Skip</button>
    </div>`;
  }

  #renderUndo(): TemplateResult | typeof nothing {
    const latest = this.#latestUndo();
    if (!latest) return nothing;
    return html`<div class="factory-decisions__undo" data-testid="factory-decision-undo" role="status">
      <span class="factory-decisions__undo-copy">Answer queued: ${latest.title}</span>
      <button type="button" class="btn btn--sm" data-testid="factory-decision-undo-button"
        @click=${() => this.#undo()}>Undo</button>
    </div>`;
  }

  #renderCard(item: ReviewDecisionItem): TemplateResult {
    const busy = this.busyIds.has(item.id);
    const focused = this.focusId.trim() !== "" && this.focusId.trim() === item.id;
    return html`<article class="factory-decision" data-testid="factory-decision-card" data-decision-id=${item.id} data-busy=${String(busy)} data-focused=${String(focused)}>
      <header class="factory-decision__head">
        <div class="factory-decision__heading">
          <h3 class="factory-decision__title">${item.title}</h3>
          <p class="factory-decision__meta">${item.headerLabel}</p>
        </div>
        ${this.onOpenLane
          ? html`<button type="button" class="btn btn--sm factory-decision__lane-link" data-testid="factory-decision-open-lane"
              @click=${() => this.onOpenLane?.(item.laneId)}>Open lane</button>`
          : nothing}
      </header>
      <dl class="factory-decision__brief" data-testid="factory-decision-brief">
        <div class="factory-decision__brief-part">
          <dt>What changed</dt>
          <dd>${item.whatChanged}</dd>
        </div>
        <div class="factory-decision__brief-part">
          <dt>Why blocked</dt>
          <dd>${item.whyBlocked}</dd>
        </div>
        <div class="factory-decision__brief-part">
          <dt>Recommended</dt>
          <dd>${item.recommendation}</dd>
        </div>
      </dl>
      <div class="factory-decision__questionnaire">
        <hui-questionnaire-card
          .prompt=${decisionQuestionnaire(item)}
          .sharedPreview=${item.previewFields}
          .allowCancel=${false}
          .initialAnswers=${this.#restoreFor(item.id)}
          .onAnswer=${(response: QuestionResponse) => this.#onAnswer(item, response)}
          .resolved=${false}
          idPrefix=${`factory-decision-${item.id}`}
        ></hui-questionnaire-card>
      </div>
    </article>`;
  }

  override render(): TemplateResult {
    const items = this.#visibleItems();
    const current = this.#currentItem(items);
    const latest = this.#latestUndo();
    return html`<section class="factory-decisions ${this.single ? "factory-decisions--single" : ""}" data-testid="factory-review-center" data-single=${String(this.single)}>
      <header class="factory-decisions__bar">
        <div class="factory-decisions__bar-left">
          <h2 class="factory-decisions__title">${this.title}</h2>
          ${this.#renderStepper(items, current)}
        </div>
        ${this.#renderUndo()}
      </header>
      ${current
        ? this.#renderCard(current)
        : items.length === 0 && !latest
          ? html`<div class="factory-decisions__empty" data-testid="factory-inbox-empty">
              <p>All clear — nothing waits on your decision right now.</p>
            </div>`
          : nothing}
      <span class="sr-only" aria-live="polite">${this.liveAnnouncement}</span>
    </section>`;
  }
}

if (!customElements.get("hui-factory-review-center")) {
  customElements.define("hui-factory-review-center", FactoryReviewCenterElement);
}

declare global {
  interface HTMLElementTagNameMap {
    "hui-factory-review-center": FactoryReviewCenterElement;
  }
}
