/**
 * `<hui-factory-review-center>`: Lit-native port of AffectUI's Review Center for Software Factory decisions. Renders a
 * risk-sorted queue beside one focused proposal (stacked below 640px via container query), with `All` / `High risk` /
 * `Unsure` filters, progress bar and SLA aging, flagged spans with focusable Agent's Note tooltips (`F`), unified diff
 * previews, numbered plan steps, Arena candidate cards, and single-key `Approve (A)`, `Edit (E)`, `Reject (R + 1–4)`,
 * `Skip (S)`, `J/K`, and `Undo (Z)` backed by a 5-second undo window before committing the answer to the gateway.
 */
import { html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";
import type {
  FactoryDecision,
  FactoryDecisionEvidence,
  FactoryDecisionOption,
  FactoryReviewFile,
  FactoryReviewSegment,
  FactoryReviewStep,
} from "../api/schema/factory.ts";
import { HuiElement } from "../lit/hui-element.ts";
import {
  REVIEW_LOW_CONFIDENCE,
  REVIEW_REJECT_REASONS,
  REVIEW_SLA_MS,
  REVIEW_UNDO_MS,
  buildApproveAnswer,
  buildRejectAnswer,
  filterReviewItems,
  focusedReviewSelection,
  formatWaitAge,
  parseUnifiedDiffLines,
  reviewSlaTone,
  sortReviewItems,
  toReviewCenterItem,
  type ReviewCenterItem,
  type ReviewFilter,
} from "../lib/factory/review-center.ts";
import { factoryEvidenceBody, safeLinkHref } from "../lib/factory/artifacts.ts";
import { renderMarkdown } from "../lib/markdown/markdown.ts";
import { markdownBlocks } from "../lib/markdown/blocks.ts";
import { renderArtifactBody } from "./artifact-content.ts";
import "./widget-card.ts";

export type ReviewCommitAnswer = { optionId?: string; text?: string };

type PendingUndo = {
  item: ReviewCenterItem;
  kind: "approved" | "rejected";
  reason?: string;
  answer: ReviewCommitAnswer;
  timer: ReturnType<typeof setTimeout>;
};

const shieldCheckIcon = html`<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/><path d="m9 12 2 2 4-4"/></svg>`;
const undoIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>`;
const checkIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;
const editIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`;
const xIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;
const skipIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/></svg>`;
const flagIcon = html`<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`;

function agentInitials(name: string): string {
  const parts = name.trim().split(/\s+/u).filter(Boolean);
  if (parts.length === 0) return "AG";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export class FactoryReviewCenterElement extends HuiElement {
  @property({ attribute: false }) decisions: readonly FactoryDecision[] = [];
  @property({ type: Number }) reviewed = 0;
  @property({ type: Number }) sla = REVIEW_SLA_MS;
  @property({ type: Number }) lowConfidence = REVIEW_LOW_CONFIDENCE;
  @property({ type: Number }) undoWindowMs = REVIEW_UNDO_MS;
  @property({ type: String }) override title = "Review center";
  /** Single-decision mode (used on Task View when a task has one decision): omits the left queue, filters, and Skip. */
  @property({ type: Boolean }) single = false;
  /** The decision a deep link named: once it is among the visible items, it is selected and its detail scrolled into view. */
  @property({ attribute: false }) focusId = "";
  @property({ attribute: false }) busyIds: ReadonlySet<string> = new Set();
  @property({ attribute: false }) now: number | undefined = undefined;
  @property({ attribute: false }) onCommitAnswer?: (decisionId: string, answer: ReviewCommitAnswer) => void;

  @state() private filter: ReviewFilter = "all";
  @state() private selectedId = "";
  @state() private skippedIds: ReadonlySet<string> = new Set();
  @state() private editing = false;
  @state() private editDraft = "";
  @state() private rejecting = false;
  @state() private rejectNote = "";
  @state() private activeFlagId = "";
  @state() private liveAnnouncement = "";
  @state() private clock = Date.now();
  @state() private pendingOrder: readonly string[] = [];

  #pending = new Map<string, PendingUndo>();
  #tickTimer: ReturnType<typeof setInterval> | undefined;
  #scrollToFocus = false;
  /** The focusId last applied to the selection: a poll that redraws the list must not pull the operator back to it. */
  #appliedFocus = "";

  override connectedCallback(): void {
    super.connectedCallback();
    if (this.now === undefined) {
      this.#tickTimer = setInterval(() => {
        this.clock = Date.now();
      }, 10_000);
    }
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    if (this.#tickTimer !== undefined) {
      clearInterval(this.#tickTimer);
      this.#tickTimer = undefined;
    }
    this.flushPendingUndos();
  }

  /** Commit all pending undo entries immediately (e.g. on unmount). */
  flushPendingUndos(): void {
    if (this.#pending.size === 0) return;
    const entries = [...this.#pending.values()];
    this.#pending.clear();
    this.pendingOrder = [];
    for (const entry of entries) {
      clearTimeout(entry.timer);
      this.onCommitAnswer?.(entry.item.id, entry.answer);
    }
  }

  override willUpdate(changed: PropertyValues): void {
    if (changed.has("decisions") || changed.has("filter")) {
      const visible = this.#visibleItems();
      if (!visible.some((item) => item.id === this.selectedId)) {
        this.selectedId = visible[0]?.id ?? "";
        this.editing = false;
        this.rejecting = false;
        this.activeFlagId = "";
      }
    }
    const target = this.focusId.trim();
    if (!target) this.#appliedFocus = "";
    if (target && target !== this.#appliedFocus && (changed.has("focusId") || changed.has("decisions") || changed.has("filter"))) {
      const next = focusedReviewSelection(this.#visibleItems(), target, this.selectedId);
      if (next === target) {
        this.#appliedFocus = target;
        if (this.selectedId !== target) {
          this.selectedId = target;
          this.editing = false;
          this.rejecting = false;
          this.rejectNote = "";
          this.activeFlagId = "";
        }
        this.#scrollToFocus = true;
      }
    }
  }

  override updated(changed: PropertyValues): void {
    super.updated(changed);
    if (!this.#scrollToFocus) return;
    this.#scrollToFocus = false;
    this.querySelector<HTMLElement>('[data-testid="factory-rc-detail"]')?.scrollIntoView?.({ block: "nearest" });
  }

  #currentNow(): number {
    return this.now ?? this.clock;
  }

  #allWaitingItems(): readonly ReviewCenterItem[] {
    const waiting = this.decisions
      .filter((decision) => decision.status === "open" && !this.#pending.has(decision.id))
      .map((decision) => toReviewCenterItem(decision, this.lowConfidence));
    return sortReviewItems(waiting);
  }

  #visibleItems(): readonly ReviewCenterItem[] {
    return filterReviewItems(this.#allWaitingItems(), this.filter);
  }

  #selectedItem(visible: readonly ReviewCenterItem[]): ReviewCenterItem | undefined {
    return visible.find((item) => item.id === this.selectedId) ?? visible[0];
  }

  #latestUndo(): PendingUndo | undefined {
    const lastId = this.pendingOrder[this.pendingOrder.length - 1];
    return lastId ? this.#pending.get(lastId) : undefined;
  }

  #selectItem(id: string): void {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.editing = false;
    this.rejecting = false;
    this.rejectNote = "";
    this.activeFlagId = "";
  }

  #stepSelection(delta: 1 | -1): void {
    const visible = this.#visibleItems();
    if (visible.length <= 1) return;
    const index = visible.findIndex((item) => item.id === this.selectedId);
    const next = (index + delta + visible.length) % visible.length;
    const target = visible[next];
    if (target) this.#selectItem(target.id);
  }

  #queueDecision(item: ReviewCenterItem, kind: "approved" | "rejected", answer: ReviewCommitAnswer, reason?: string): void {
    if (this.busyIds.has(item.id) || this.#pending.has(item.id)) return;
    const visible = this.#visibleItems();
    const index = visible.findIndex((each) => each.id === item.id);
    const nextItem = visible[index + 1] ?? visible[index - 1];

    const commit = () => {
      const entry = this.#pending.get(item.id);
      if (!entry) return;
      this.#pending.delete(item.id);
      this.pendingOrder = this.pendingOrder.filter((id) => id !== item.id);
      this.onCommitAnswer?.(entry.item.id, entry.answer);
    };

    const timer = setTimeout(commit, this.undoWindowMs);
    this.#pending.set(item.id, { item, kind, ...(reason ? { reason } : {}), answer, timer });
    this.pendingOrder = [...this.pendingOrder, item.id];

    this.editing = false;
    this.editDraft = "";
    this.rejecting = false;
    this.rejectNote = "";
    this.activeFlagId = "";
    this.selectedId = nextItem?.id ?? "";
    const remaining = Math.max(0, this.#allWaitingItems().length);
    this.liveAnnouncement = `${kind === "approved" ? "Approved" : "Rejected"}${reason ? ` (${reason})` : ""}: ${item.title}. ${remaining} remaining. Press Z to undo.`;
  }

  #undoLast(): void {
    const lastId = this.pendingOrder[this.pendingOrder.length - 1];
    if (!lastId) return;
    const entry = this.#pending.get(lastId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.#pending.delete(lastId);
    this.pendingOrder = this.pendingOrder.slice(0, -1);
    this.selectedId = entry.item.id;
    this.editing = false;
    this.rejecting = false;
    this.activeFlagId = "";
    this.liveAnnouncement = `Undid ${entry.kind} on ${entry.item.title}.`;
  }

  #approveCurrent(editedText?: string): void {
    const item = this.#selectedItem(this.#visibleItems());
    if (!item) return;
    const answer = buildApproveAnswer(item.decision, editedText);
    this.#queueDecision(item, "approved", answer);
  }

  #chooseOption(item: ReviewCenterItem, option: FactoryDecisionOption): void {
    this.#queueDecision(item, "approved", { optionId: option.id });
  }

  #startEdit(): void {
    const item = this.#selectedItem(this.#visibleItems());
    if (!item || !item.freeText) return;
    this.rejecting = false;
    this.editing = true;
    this.editDraft = item.bodyPlainText || item.recommendation || "";
    void this.updateComplete.then(() => {
      this.querySelector<HTMLTextAreaElement>("[data-review-edit-field]")?.focus();
    });
  }

  #startReject(): void {
    const item = this.#selectedItem(this.#visibleItems());
    if (!item) return;
    this.editing = false;
    this.rejecting = true;
    this.rejectNote = "";
  }

  #rejectWithReason(reason: string): void {
    const item = this.#selectedItem(this.#visibleItems());
    if (!item) return;
    const answer = buildRejectAnswer(item.decision, reason, this.rejectNote);
    this.#queueDecision(item, "rejected", answer, reason);
  }

  #skipCurrent(): void {
    const visible = this.#visibleItems();
    const item = this.#selectedItem(visible);
    if (!item) return;
    const nextSkipped = new Set(this.skippedIds);
    nextSkipped.add(item.id);
    this.skippedIds = nextSkipped;
    this.editing = false;
    this.rejecting = false;
    this.activeFlagId = "";
    this.liveAnnouncement = `Skipped ${item.title}.`;
    this.#stepSelection(1);
  }

  #cycleFlag(item: ReviewCenterItem): void {
    if (item.flags.length === 0) return;
    const currentIndex = item.flags.findIndex((flag) => flag.id === this.activeFlagId);
    const next = item.flags[(currentIndex + 1) % item.flags.length]!;
    this.activeFlagId = next.id;
    void this.updateComplete.then(() => {
      this.querySelector<HTMLElement>(`[data-flag-id="${CSS.escape(next.id)}"]`)?.focus();
    });
  }

  #onKeydown = (event: KeyboardEvent): void => {
    const visible = this.#visibleItems();
    const item = this.#selectedItem(visible);

    if (event.key === "Escape") {
      if (this.editing) {
        event.preventDefault();
        this.editing = false;
        return;
      }
      if (this.rejecting) {
        event.preventDefault();
        this.rejecting = false;
        return;
      }
      if (this.activeFlagId) {
        event.preventDefault();
        this.activeFlagId = "";
        return;
      }
      return;
    }

    if (this.editing && (event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      this.#approveCurrent(this.editDraft);
      return;
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && !isEditableTarget(event.target)) {
      if (this.#latestUndo()) {
        event.preventDefault();
        this.#undoLast();
      }
      return;
    }

    if (event.metaKey || event.ctrlKey || event.altKey || isEditableTarget(event.target)) return;

    const key = event.key.toLowerCase();
    if (this.rejecting) {
      if (key >= "1" && key <= "4") {
        const reason = REVIEW_REJECT_REASONS[Number(key) - 1];
        if (reason) {
          event.preventDefault();
          this.#rejectWithReason(reason);
        }
      }
      return;
    }

    if (key === "z" && this.#latestUndo()) {
      event.preventDefault();
      this.#undoLast();
      return;
    }
    if (!item) return;

    switch (key) {
      case "a":
        event.preventDefault();
        this.#approveCurrent();
        break;
      case "e":
        event.preventDefault();
        this.#startEdit();
        break;
      case "r":
        event.preventDefault();
        this.#startReject();
        break;
      case "s":
        event.preventDefault();
        this.#skipCurrent();
        break;
      case "j":
      case "arrowdown":
        event.preventDefault();
        this.#stepSelection(1);
        break;
      case "k":
      case "arrowup":
        event.preventDefault();
        this.#stepSelection(-1);
        break;
      case "f":
        if (item.flags.length > 0) {
          event.preventDefault();
          this.#cycleFlag(item);
        }
        break;
    }
  };

  #renderFlaggedText(value: string | readonly FactoryReviewSegment[], prefix: string): TemplateResult {
    if (typeof value === "string") return html`${value}`;
    return html`${value.map((segment, index) => {
      if (typeof segment === "string") return segment;
      const flagId = `${prefix}-${index}`;
      const open = this.activeFlagId === flagId;
      const tipId = `rc-tip-${flagId}`;
      return html`<span class="factory-rc__flag-wrap">
        <button type="button" class="factory-rc__flag" data-flag-id=${flagId}
          aria-describedby=${open ? tipId : nothing} aria-expanded=${String(open)}
          @click=${() => { this.activeFlagId = open ? "" : flagId; }}
          @mouseenter=${() => { this.activeFlagId = flagId; }}
          @mouseleave=${() => { if (this.activeFlagId === flagId) this.activeFlagId = ""; }}
          @focus=${() => { this.activeFlagId = flagId; }}>
          ${segment.text}
        </button>
        ${open ? html`<span class="factory-rc__note" id=${tipId} role="tooltip">
          <span class="factory-rc__note-head">${flagIcon} AGENT'S NOTE</span>
          <span class="factory-rc__note-body">${segment.note}</span>
          ${segment.source ? html`<span class="factory-rc__note-source">${segment.source}</span>` : nothing}
        </span>` : nothing}
      </span>`;
    })}`;
  }

  #renderFileDiff(file: FactoryReviewFile, fileIndex: number): TemplateResult {
    const lines = file.diff ? parseUnifiedDiffLines(file.diff, file.start ?? 1) : [];
    const flagByLine = new Map<number, { flag: NonNullable<FactoryReviewFile["flags"]>[number]; flagIndex: number }>();
    (file.flags ?? []).forEach((flag, flagIndex) => flagByLine.set(flag.line, { flag, flagIndex }));
    const activeFileFlag = (file.flags ?? [])
      .map((flag, flagIndex) => ({ flag, flagId: `file-${fileIndex}-${flagIndex}` }))
      .find((entry) => entry.flagId === this.activeFlagId);
    return html`<div class="factory-rc__file">
      <div class="factory-rc__file-head">
        <code class="factory-rc__file-path">${file.path}</code>
        <span class="factory-rc__file-stats">
          ${file.added !== undefined ? html`<span class="factory-rc__stat-add">+${file.added}</span>` : nothing}
          ${file.removed !== undefined ? html`<span class="factory-rc__stat-del">−${file.removed}</span>` : nothing}
        </span>
      </div>
      ${lines.length ? html`<div class="factory-rc__diff" role="region" aria-label=${`${file.path} diff`}>${lines.map((line) => {
        const flagged = line.lineNo !== undefined ? flagByLine.get(line.lineNo) : undefined;
        const flagId = flagged ? `file-${fileIndex}-${flagged.flagIndex}` : "";
        const open = flagId !== "" && this.activeFlagId === flagId;
        const tipId = flagId ? `rc-tip-${flagId}` : "";
        return html`<div class="factory-rc__diff-line factory-rc__diff-line--${line.kind} ${flagged ? "factory-rc__diff-line--flagged" : ""}"><span class="factory-rc__diff-sign">${line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}</span><span class="factory-rc__diff-no">${line.lineNo ?? ""}</span><span class="factory-rc__diff-code">${flagged ? html`<button type="button" class="factory-rc__flag factory-rc__flag--code" data-flag-id=${flagId} aria-describedby=${open ? tipId : nothing} aria-expanded=${String(open)} @click=${() => { this.activeFlagId = open ? "" : flagId; }} @mouseenter=${() => { this.activeFlagId = flagId; }} @focus=${() => { this.activeFlagId = flagId; }}>${line.text}</button>` : line.text}</span></div>`;
      })}</div>` : nothing}
      ${activeFileFlag ? html`<div class="factory-rc__note-inline" id=${`rc-tip-${activeFileFlag.flagId}`} role="tooltip" data-testid="factory-rc-agent-note">
        <span class="factory-rc__note-head">${flagIcon} AGENT'S NOTE</span>
        <span class="factory-rc__note-body">${activeFileFlag.flag.note}</span>
        ${activeFileFlag.flag.source ? html`<span class="factory-rc__note-source">${activeFileFlag.flag.source}</span>` : nothing}
      </div>` : nothing}
    </div>`;
  }

  #renderSteps(steps: readonly FactoryReviewStep[]): TemplateResult {
    return html`<ol class="factory-rc__steps">
      ${steps.map((step, index) => {
        const flagId = step.flag ? `step-${index}` : "";
        const open = flagId !== "" && this.activeFlagId === flagId;
        const tipId = flagId ? `rc-tip-${flagId}` : "";
        return html`<li class="factory-rc__step ${step.flag ? "factory-rc__step--flagged" : ""}">
          <span class="factory-rc__step-num">${index + 1}</span>
          <div class="factory-rc__step-main">
            ${step.flag
              ? html`<span class="factory-rc__flag-wrap">
                  <button type="button" class="factory-rc__flag" data-flag-id=${flagId}
                    aria-describedby=${open ? tipId : nothing} aria-expanded=${String(open)}
                    @click=${() => { this.activeFlagId = open ? "" : flagId; }}
                    @mouseenter=${() => { this.activeFlagId = flagId; }}
                    @mouseleave=${() => { if (this.activeFlagId === flagId) this.activeFlagId = ""; }}
                    @focus=${() => { this.activeFlagId = flagId; }}>${step.title}</button>
                  ${open ? html`<span class="factory-rc__note" id=${tipId} role="tooltip">
                    <span class="factory-rc__note-head">${flagIcon} AGENT'S NOTE</span>
                    <span class="factory-rc__note-body">${step.flag.note}</span>
                    ${step.flag.source ? html`<span class="factory-rc__note-source">${step.flag.source}</span>` : nothing}
                  </span>` : nothing}
                </span>`
              : html`<span class="factory-rc__step-title">${step.title}</span>`}
            ${step.tool ? html`<span class="factory-rc__step-tool">${step.tool}</span>` : nothing}
            ${step.detail ? html`<p class="factory-rc__step-detail">${step.detail}</p>` : nothing}
          </div>
        </li>`;
      })}
    </ol>`;
  }

  #renderEvidenceItem(item: FactoryDecisionEvidence): TemplateResult {
    const link = safeLinkHref(item.href);
    const body = factoryEvidenceBody(item);
    const shared = body !== undefined && (item.kind === "screenshot" || !item.summary);
    return html`<li class="factory-rc__evidence-item" data-kind=${item.kind}>
      <span class="factory-rc__evidence-label">${item.label}</span>
      ${shared && body
        ? html`<div class="factory-rc__evidence-body">${renderArtifactBody(body, { compactMedia: true })}</div>`
        : item.summary
          ? html`<div class="factory-rc__evidence-summary" ${markdownBlocks()}>${renderMarkdown(item.summary)}</div>`
          : nothing}
      ${link && !shared ? html`<a class="factory-rc__evidence-link" href=${link} target="_blank" rel="noopener noreferrer">Open ${item.label}</a>` : nothing}
    </li>`;
  }

  #renderArenaOptions(item: ReviewCenterItem, busy: boolean): TemplateResult {
    return html`<div class="factory-arena" data-testid="factory-decision-arena">
      ${item.options.map((option) => {
        const metrics = Object.entries(option.metrics ?? {}).slice(0, 12);
        return html`<article class="factory-arena__candidate ${option.recommended ? "factory-arena__candidate--recommended" : ""}"
          data-testid="factory-decision-arena-option" data-option-id=${option.id}>
          <header class="factory-arena__head">
            <h4 class="factory-arena__label">${option.label}</h4>
            ${option.recommended ? html`<span class="factory-arena__recommended">Recommended</span>` : nothing}
          </header>
          ${option.description ? html`<p class="factory-arena__description">${option.description}</p>` : nothing}
          ${option.consequence ? html`<p class="factory-arena__consequence">${option.consequence}</p>` : nothing}
          ${option.previewHtml
            ? html`<div class="factory-arena__preview"><hui-widget-card compact .widgetTitle=${`${option.label} preview`} .code=${option.previewHtml}></hui-widget-card></div>`
            : nothing}
          ${metrics.length
            ? html`<table class="factory-arena__metrics"><caption>Measured</caption><tbody>
                ${metrics.map(([name, value]) => html`<tr><th scope="row">${name}</th><td>${String(value)}</td></tr>`)}
              </tbody></table>`
            : nothing}
          <dl class="factory-arena__facts">
            ${option.diffSize ? html`<div><dt>Diff</dt><dd>${option.diffSize}</dd></div>` : nothing}
            ${option.openRisk ? html`<div><dt>Open risk</dt><dd>${option.openRisk}</dd></div>` : nothing}
          </dl>
          <button type="button" class="btn btn--sm ${option.recommended ? "primary" : ""}" ?disabled=${busy}
            @click=${() => this.#chooseOption(item, option)}>Choose ${option.label}</button>
        </article>`;
      })}
    </div>`;
  }

  #renderDetail(item: ReviewCenterItem): TemplateResult {
    const busy = this.busyIds.has(item.id);
    const hasCustomOptions = !item.arena && item.options.length > 2;
    return html`<article class="factory-rc__detail" data-testid="factory-rc-detail" data-decision-id=${item.id}
      data-risk=${item.risk} data-focused=${String(this.focusId.trim() !== "" && this.focusId.trim() === item.id)}>
      <div class="factory-rc__detail-scroll">
        <div class="factory-rc__agent-row">
          <span class="factory-rc__avatar" aria-hidden="true">${agentInitials(item.agent)}</span>
          <div class="factory-rc__agent-meta">
            <div class="factory-rc__agent-top">
              <span class="factory-rc__agent-name">${item.agent}</span>
              ${item.risk !== "low" ? html`<span class="factory-rc__risk-tag factory-rc__risk-tag--${item.risk}">${item.risk === "high" ? "High risk" : "Medium risk"}</span>` : nothing}
              ${item.unsure ? html`<span class="factory-rc__unsure-tag">Unsure · ${Math.round((item.confidence ?? 0) * 100)}%</span>` : nothing}
            </div>
            <div class="factory-rc__agent-sub">
              ${item.model ? html`<span>${item.model}</span><span>·</span>` : nothing}
              <span>${item.headerLabel}</span>
            </div>
          </div>
          ${item.flags.length > 0 ? html`<button type="button" class="factory-rc__flag-counter" @click=${() => this.#cycleFlag(item)}>
            ${flagIcon} ${item.flags.length} ${item.flags.length === 1 ? "flag" : "flags"} <kbd>F</kbd>
          </button>` : nothing}
        </div>

        <h3 class="factory-rc__item-title">${item.title}</h3>

        ${item.reasoning ? html`<p class="factory-rc__why"><strong>Why</strong> ${item.reasoning}</p>` : nothing}
        ${item.recommendation ? html`<p class="factory-rc__rec"><strong>Recommended</strong> ${item.recommendation}</p>` : nothing}

        ${item.fields.length ? html`<dl class="factory-rc__fields">
          ${item.fields.map((field, index) => html`<div class="factory-rc__field">
            <dt>${field.label}</dt>
            <dd>${this.#renderFlaggedText(field.value, `field-${index}`)}</dd>
          </div>`)}
        </dl>` : nothing}

        ${item.steps.length ? this.#renderSteps(item.steps) : nothing}
        ${item.files.length ? html`<div class="factory-rc__files">${item.files.map((file, idx) => this.#renderFileDiff(file, idx))}</div>` : nothing}

        ${item.body !== undefined && !this.editing ? html`<div class="factory-rc__proposal">
          ${item.bodyLabel ? html`<div class="factory-rc__proposal-label">${item.bodyLabel}</div>` : nothing}
          ${item.format === "code"
            ? this.#renderFileDiff({ path: item.bodyLabel || "Patch", diff: item.bodyPlainText }, 99)
            : html`<div class="factory-rc__proposal-body">${this.#renderFlaggedText(item.body, "body")}</div>`}
        </div>` : nothing}

        ${item.evidence.length ? html`<ul class="factory-rc__evidence">${item.evidence.map((ev) => this.#renderEvidenceItem(ev))}</ul>` : nothing}
        ${item.arena ? this.#renderArenaOptions(item, busy) : nothing}
        ${hasCustomOptions ? html`<div class="factory-rc__multi-options">
          ${item.options.map((opt) => html`<button type="button" class="factory-rc__opt-btn ${opt.recommended ? "factory-rc__opt-btn--rec" : ""}"
            ?disabled=${busy} @click=${() => this.#chooseOption(item, opt)}>
            <span class="factory-rc__opt-label">${opt.label}</span>
            ${opt.description ? html`<span class="factory-rc__opt-desc">${opt.description}</span>` : nothing}
          </button>`)}
        </div>` : nothing}

        ${item.sources.length ? html`<div class="factory-rc__sources">
          ${item.sources.map((src) => html`<span class="factory-rc__source-chip">${src}</span>`)}
        </div>` : nothing}

        ${this.editing ? html`<div class="factory-rc__editor" data-testid="factory-rc-editor">
          <label class="factory-rc__editor-label">Edit proposal / steer before approving
            <textarea class="input factory-rc__editor-field" data-review-edit-field rows="4"
              .value=${this.editDraft}
              @input=${(e: InputEvent) => { this.editDraft = (e.currentTarget as HTMLTextAreaElement).value; }}></textarea>
          </label>
          <div class="factory-rc__editor-actions">
            <button type="button" class="btn btn--sm primary" ?disabled=${busy} @click=${() => this.#approveCurrent(this.editDraft)}>Save & approve <kbd>⌘↵</kbd></button>
            <button type="button" class="btn btn--sm" @click=${() => { this.editing = false; }}>Cancel <kbd>Esc</kbd></button>
          </div>
        </div>` : nothing}
      </div>

      <footer class="factory-rc__footer">
        ${this.rejecting ? html`<div class="factory-rc__reject-bar" role="group" aria-label="Rejection reason" data-testid="factory-rc-reject-picker">
          <div class="factory-rc__reject-reasons">
            ${REVIEW_REJECT_REASONS.map((reason, idx) => html`<button type="button" class="btn btn--sm factory-rc__reason-btn"
              data-testid="factory-rc-reason" data-reason=${reason}
              @click=${() => this.#rejectWithReason(reason)}><kbd>${idx + 1}</kbd> ${reason}</button>`)}
          </div>
          <div class="factory-rc__reject-extra">
            <input class="input factory-rc__reject-input" type="text" placeholder="Optional note for the agent…"
              .value=${this.rejectNote}
              @input=${(e: InputEvent) => { this.rejectNote = (e.currentTarget as HTMLInputElement).value; }}
              @keydown=${(e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); this.#rejectWithReason("Other"); } }} />
            <button type="button" class="btn btn--sm" @click=${() => { this.rejecting = false; }}>Cancel</button>
          </div>
        </div>` : html`<div class="factory-rc__actions">
          <button type="button" class="factory-rc__action factory-rc__action--approve" data-testid="factory-rc-approve"
            aria-keyshortcuts="a" ?disabled=${busy} @click=${() => this.#approveCurrent()}>
            ${checkIcon}<span>Approve</span><kbd>A</kbd>
          </button>
          ${item.freeText ? html`<button type="button" class="factory-rc__action" data-testid="factory-rc-edit"
            aria-keyshortcuts="e" ?disabled=${busy} @click=${() => this.#startEdit()}>
            ${editIcon}<span>Edit</span><kbd>E</kbd>
          </button>` : nothing}
          <button type="button" class="factory-rc__action factory-rc__action--reject" data-testid="factory-rc-reject"
            aria-keyshortcuts="r" ?disabled=${busy} @click=${() => this.#startReject()}>
            ${xIcon}<span>Reject</span><kbd>R</kbd>
          </button>
          ${!this.single ? html`<button type="button" class="factory-rc__action factory-rc__action--skip" data-testid="factory-rc-skip"
            aria-keyshortcuts="s" ?disabled=${busy} @click=${() => this.#skipCurrent()}>
            ${skipIcon}<span>Skip</span><kbd>S</kbd>
          </button>` : nothing}
        </div>`}
      </footer>
    </article>`;
  }

  override render(): TemplateResult {
    const now = this.#currentNow();
    const allWaiting = this.#allWaitingItems();
    const visible = filterReviewItems(allWaiting, this.filter);
    const current = this.#selectedItem(visible);
    const highCount = allWaiting.filter((item) => item.risk === "high").length;
    const unsureCount = allWaiting.filter((item) => item.unsure).length;
    const reviewedNow = this.reviewed + this.#pending.size;
    const total = reviewedNow + allWaiting.length;
    const progressPct = total > 0 ? Math.min(100, Math.round((reviewedNow / total) * 100)) : 100;
    const oldestMs = allWaiting.reduce((max, item) => Math.max(max, Math.max(0, now - item.createdAtMs)), 0);
    const oldestTone = reviewSlaTone(oldestMs, this.sla);
    const latestUndo = this.#latestUndo();

    const singleMode = this.single && allWaiting.length <= 1;

    return html`<section class="factory-rc ${singleMode ? "factory-rc--single" : ""}" data-testid="factory-review-center" data-single=${String(singleMode)} tabindex="0" @keydown=${this.#onKeydown}>
      <header class="factory-rc__bar">
        <div class="factory-rc__bar-left">
          <span class="factory-rc__bar-icon">${shieldCheckIcon}</span>
          <h2 class="factory-rc__bar-title">${this.title}</h2>
          ${singleMode
            ? (allWaiting.length > 0 ? html`<span class="factory-rc__progress-text"><span class="factory-rc__oldest factory-rc__oldest--${oldestTone}">waiting ${formatWaitAge(oldestMs)}</span></span>` : nothing)
            : html`
              <span class="factory-rc__progress" aria-hidden="true"><span class="factory-rc__progress-fill" style=${`width:${progressPct}%`}></span></span>
              <span class="factory-rc__progress-text" data-testid="factory-rc-counts">
                <strong>${reviewedNow}</strong> of ${total} reviewed
                ${allWaiting.length > 0 ? html` · <span class="factory-rc__oldest factory-rc__oldest--${oldestTone}">oldest ${formatWaitAge(oldestMs)}</span>` : nothing}
              </span>
            `}
        </div>
        ${latestUndo ? html`<div class="factory-rc__undo" data-testid="factory-rc-undo">
          <span class="factory-rc__undo-state factory-rc__undo-state--${latestUndo.kind}">
            ${latestUndo.kind === "approved" ? "✓ Approved" : `✕ Rejected${latestUndo.reason ? ` · ${latestUndo.reason}` : ""}`}
          </span>
          <button type="button" class="factory-rc__undo-btn" aria-keyshortcuts="z" @click=${() => this.#undoLast()}>
            ${undoIcon} Undo <kbd>Z</kbd>
          </button>
        </div>` : nothing}
      </header>

      ${allWaiting.length === 0
        ? html`<div class="factory-rc__empty" data-testid="factory-inbox-empty">
            <p>All clear — nothing waits on your decision right now.</p>
          </div>`
        : singleMode
          ? html`<div class="factory-rc__workspace factory-rc__workspace--single">
              ${current ? this.#renderDetail(current) : nothing}
            </div>`
          : html`<div class="factory-rc__workspace">
            <aside class="factory-rc__queue" aria-label="Pending decisions">
              <div class="factory-rc__filters" role="group" aria-label="Filter decisions">
                <button type="button" class="factory-rc__filter" aria-pressed=${String(this.filter === "all")}
                  @click=${() => { this.filter = "all"; }}>All <span>${allWaiting.length}</span></button>
                <button type="button" class="factory-rc__filter" aria-pressed=${String(this.filter === "high")}
                  @click=${() => { this.filter = "high"; }}>High risk <span>${highCount}</span></button>
                <button type="button" class="factory-rc__filter" aria-pressed=${String(this.filter === "unsure")}
                  @click=${() => { this.filter = "unsure"; }}>Unsure <span>${unsureCount}</span></button>
              </div>
              <div class="factory-rc__rows" role="list">
                ${visible.length === 0
                  ? html`<p class="factory-rc__queue-empty">No matching decisions.</p>`
                  : visible.map((item) => {
                      const selected = current?.id === item.id;
                      const ageMs = Math.max(0, now - item.createdAtMs);
                      const tone = reviewSlaTone(ageMs, this.sla);
                      const skipped = this.skippedIds.has(item.id);
                      const label = `${item.title}, ${item.type}, ${item.risk} risk, waiting ${formatWaitAge(ageMs)}`;
                      return html`<button type="button" role="listitem" class="factory-rc__row ${selected ? "factory-rc__row--active" : ""}"
                        data-testid="factory-rc-row" data-decision-id=${item.id} aria-current=${selected ? "true" : "false"} aria-label=${label}
                        @click=${() => this.#selectItem(item.id)}>
                        <span class="factory-rc__row-avatar factory-rc__row-avatar--${item.risk}" aria-hidden="true">${agentInitials(item.agent)}</span>
                        <span class="factory-rc__row-copy">
                          <span class="factory-rc__row-title">${item.title}</span>
                          <span class="factory-rc__row-sub">${item.type}${skipped ? " · skipped" : ""}</span>
                        </span>
                        <span class="factory-rc__row-age factory-rc__row-age--${tone}">${formatWaitAge(ageMs)}</span>
                      </button>`;
                    })}
              </div>
            </aside>
            ${current ? this.#renderDetail(current) : html`<div class="factory-rc__empty"><p>Select a decision to review.</p></div>`}
          </div>`}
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
