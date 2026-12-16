/**
 * The activity trail: one lightweight WAI-ARIA disclosure per stretch of activity between messages, a plain `<button>`
 * that owns its `aria-expanded` and `aria-controls` over a sibling steps region, so no control ever nests inside
 * another one. The button carries the single-line header: the chevron and, while the stretch is live, the breathing H
 * mark and `<hui-working-label>` in a polite `role="status"` region (the working status the chat would otherwise draw
 * again below it), or the settled sentence — what the stretch thought or worked on, how long it measured and what it
 * counted — beside a failed pill, and nothing else: a closed trail is that one line. Its opened body starts with the
 * up to three references its calls proved — a chips row inside the body, so a click on a chip or its padding never
 * reaches the disclosure button — right above the attributed Models list: each model's provider mark, name, four-bar
 * effort meter, tensed role word and time with its proportional colored mini step bar and facts (provider, steps,
 * tokens, cost, effort) directly visible right above the Steps list, one row per step in transcript order (its own
 * icon, tensed label, result size, attributed model mark, clock and status mark) with each step's own reasoning, error
 * or tool card body behind its row. Only an open fold draws chip, model or step rows; a closed trail draws none. It
 * reads the pure summary `lib/reasoning-summary.ts` decides and owns the
 * trail's DOM helpers: the fold and step keys and Escape closing the focused or last open step body first, then the
 * fold, returning focus to the closed step's toggle or the disclosure button. Its settled polite status line sits
 * beside the fold rather than inside it, so a closed trail still announces its settled stretch. Presentation only:
 * `views/home.ts` places the trail and owns the open keys and callbacks.
 */
import { html, nothing, type TemplateResult } from "lit";
import { ref } from "lit/directives/ref.js";
import "../../components/working-label.ts";
import { formatCount } from "../../lib/message-metadata.ts";
import { icons } from "../../lib/icons.ts";
import type { TranscriptItem } from "../../api/sessions.ts";
import { renderMarkdown } from "../../lib/markdown/markdown.ts";
import { renderProviderBrandIcon } from "../../lib/provider-icons.ts";
import {
  reasoningAnnouncement,
  reasoningCounts,
  reasoningDuration,
  type ReasoningModel,
  type ReasoningStep,
  type ReasoningSummary,
} from "../../lib/reasoning-summary.ts";
import { COMMAND_TOOLS } from "../../lib/tool-kinds.ts";
import { commandBinary, renderReferenceChips, renderToolBody, toolCallLabel, toolCallMeta, toolIconName, TOOL_EMOJI } from "./tool-call-group.ts";

/** Where the gateway serves a user's icon files (`server/tool-icons.ts`); the trail only builds the URL. */
const TOOL_ICON_BASE = "/__hui/tool-icons/";
/** How many proved references the opened fold lists before the rest wait for the single steps. */
const CHIP_LIMIT = 3;

export type ReasoningSummaryCardOptions = {
  /** The stretch's own key (`views/home.ts` builds it from the session and the stretch's first transcript position):
   * the fold's open key is this key, each step's open key hangs from it, and it stays the same when the row id changes
   * at settle. */
  expansionId: string;
  /** The newest running call's label while the stretch is live; drawn beside the working label and used as the live
   * label when no working label was absorbed. */
  currentCall?: string;
  /** The working status the chat would otherwise draw on its own line below the trail (`views/home.ts` passes it only
   * when `lib/chat-projection.ts#workingIndicatorRedundant` says the two would say the same words): the trail draws it
   * on the live summary line itself. */
  liveWorkingLabel?: string;
  /** The open keys the page holds (`HomeProps.expandedActivityIds`). */
  expandedIds: ReadonlySet<string>;
  onToggle: (key: string, open: boolean) => void;
  onCopy: (text: string, key: string) => void;
  /** Draws a reasoning step's measured metrics under its body (`views/home.ts` owns `renderMetrics`). */
  renderMetrics?: (item: TranscriptItem) => TemplateResult | typeof nothing;
  /** `chat.toolMarks`: the user's own emoji per CLI or tool name. */
  marks?: Readonly<Record<string, string>>;
  /** `chat.toolIcons`: the user's own image per CLI or tool name. */
  icons?: Readonly<Record<string, string>>;
};

/** The key the trail's own fold opens under: the stretch's key itself, so one key names the trail and its steps hang
 * from it. */
export function reasoningFoldKey(expansionId: string): string {
  return expansionId;
}

/** The key one step row's body opens under: its position in the list, so it survives an item id changing at settle. */
export function reasoningStepKey(expansionId: string, index: number): string {
  return `${expansionId}:step:${index}`;
}

/** A stable 32-bit hash of a row's key, for the ids the trail's own elements carry. */
function hashString(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** The open key Escape closes: the focused step body when the reader is inside an open one, else the last open step
 * body inside an open trail, and the trail itself after that. A closed trail holds nothing to close, so it leaves the
 * key to the page's own Escape handling. */
export function reasoningEscapeTarget(
  summary: ReasoningSummary,
  expansionId: string,
  expandedIds: ReadonlySet<string>,
  activeStepIndex?: number,
): string | undefined {
  const foldKey = reasoningFoldKey(expansionId);
  if (!expandedIds.has(foldKey)) return undefined;
  if (activeStepIndex !== undefined && activeStepIndex >= 0 && activeStepIndex < summary.steps.length) {
    const activeKey = reasoningStepKey(expansionId, activeStepIndex);
    if (expandedIds.has(activeKey)) return activeKey;
  }
  for (let index = summary.steps.length - 1; index >= 0; index -= 1) {
    const key = reasoningStepKey(expansionId, index);
    if (expandedIds.has(key)) return key;
  }
  return foldKey;
}

/** A step's kind glyph: the one mark each kind family keeps, colored by its palette token in CSS. */
function kindGlyph(kind: ReasoningStep["kind"]): TemplateResult {
  switch (kind) {
    case "reasoning": return icons.book;
    case "read": return icons.fileText;
    case "edit": return icons.edit;
    case "write": return icons.edit;
    case "search": return icons.search;
    case "run": return icons.squareTerminal;
    case "fetch": return icons.globe;
    case "browser": return icons.eye;
    case "error": return icons.alertTriangle;
    default: return icons.wrench;
  }
}

/** A step's own line: the first non-empty line of what it said, clipped, or the call's words in its own tense. */
function stepLabel(step: ReasoningStep): string {
  const item = step.item;
  if (item.kind === "thinking") return clipLine(item.text) || "Reasoning";
  if (item.kind === "error") return clipLine(item.text) || "Error";
  const label = toolCallLabel(item);
  const failed = item.failed === true || item.status === "failed";
  const running = !failed && (item.status ?? "running") === "running";
  return running ? label.running : label.done;
}

function clipLine(text: string, max = 68): string {
  const first = text.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? "";
  return clip(first, max);
}

function clip(text: string, max: number): string {
  const oneLine = text.replace(/\s+/gu, " ").trim();
  if (oneLine.length <= max) return oneLine;
  const end = /[\uD800-\uDBFF]/u.test(oneLine[max - 1] ?? "") && /[\uDC00-\uDFFF]/u.test(oneLine[max] ?? "") ? max - 1 : max;
  return `${oneLine.slice(0, end).trimEnd()}…`;
}

/** The bodies a reader has opened scroll to their end once: a live trail redraws its summary line every second, and
 * lit's own `ref` bookkeeping is shared by every body handed the same callback, so the element itself is what
 * remembers it was opened. Its height is only final once the render has committed. */
const openedStepLists = new WeakSet<Element>();

function scrollStepsToEnd(element?: Element) {
  if (!(element instanceof HTMLElement) || openedStepLists.has(element)) return;
  openedStepLists.add(element);
  requestAnimationFrame(() => { element.scrollTop = element.scrollHeight; });
}

/** A segment's share of a mini step bar: measured time, one unit for a step nothing measured. */
export function growFor(ms: number | undefined): number {
  return ms === undefined ? 1 : Math.max(ms, 0);
}

function formatCost(usd: number): string {
  if (!Number.isFinite(usd) || usd < 0) return "$0.00";
  if (usd === 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

type CardContext = { summary: ReasoningSummary; options: ReasoningSummaryCardOptions; idBase: string };

/** A model's provider mark: its brand icon when the attributed provider has one, else the model's first letter. */
function modelProviderMark(model: ReasoningModel): TemplateResult | typeof nothing {
  if (model.provider) return renderProviderBrandIcon(model.provider, "chat-reasoning-summary__provider-icon");
  const name = model.name || model.id;
  return html`<span class="chat-reasoning-summary__provider-fallback" aria-hidden="true">${name.slice(0, 1).toUpperCase()}</span>`;
}

/** What one model's own entries measured, in the order the facts line prints them: provider, step count, tokens and
 * cost only when measured, and the effort word only when an attributed level named one. */
function modelFacts(model: ReasoningModel): string[] {
  const facts: string[] = [];
  if (model.provider) facts.push(model.provider);
  facts.push(`${model.steps.length} ${model.steps.length === 1 ? "step" : "steps"}`);
  if (model.tokens !== undefined) facts.push(`${formatCount(model.tokens)} tokens`);
  if (model.costUsd !== undefined) facts.push(formatCost(model.costUsd));
  if (model.effortLabel) facts.push(model.effortLabel);
  return facts;
}

/** One attributed model inside the opened fold: its header row and, directly visible under it, the proportional mini
 * step bar and the facts of its work. A live model reads its role verb with the live shimmer; a settled one reads its
 * past-tense word. */
function renderModelRow(model: ReasoningModel): TemplateResult {
  const time = reasoningDuration(model.ms) ?? "—";
  const facts = modelFacts(model);
  return html`<li class="chat-reasoning-summary__model-item">
    <div class="chat-reasoning-summary__model">
      <span class="chat-reasoning-summary__provider" aria-hidden="true">${modelProviderMark(model)}</span>
      <span class="chat-reasoning-summary__model-name" data-hui-tooltip=${model.name}>${model.name}</span>
      <span class="chat-reasoning-summary__effort" aria-hidden="true">${[0, 1, 2, 3].map((step) => html`<i data-on=${step < model.effort ? "" : nothing}></i>`)}</span>
      <span class=${model.running ? "chat-reasoning-summary__role chat-reasoning-summary__role--live" : "chat-reasoning-summary__role"}>${model.running ? model.roleVerb : model.roleDone}</span>
      <span class="chat-reasoning-summary__time">${time}</span>
    </div>
    <div class="chat-reasoning-summary__model-details">
      <div class="chat-reasoning-summary__mini-bar" role="img" aria-label=${`${model.name} steps`}>
        ${model.steps.map((step) => html`<span class="chat-reasoning-summary__mini-segment" data-kind=${step.kind} style=${`--rs-grow:${growFor(step.ms)}`}></span>`)}
      </div>
      <p class="chat-reasoning-summary__model-facts">${facts.map((fact) => html`<span>${fact}</span>`)}</p>
    </div>
  </li>`;
}

function stepGlyph(context: CardContext, step: ReasoningStep): TemplateResult {
  const item = step.item;
  if (item.kind !== "tool") return kindGlyph(step.kind);
  const iconName = toolIconName(item, context.options.icons ?? {});
  if (iconName) {
    return html`<img class="chat-reasoning-summary__step-icon-img" data-testid="tool-icon" src=${`${TOOL_ICON_BASE}${encodeURIComponent(iconName)}`} alt="">`;
  }
  const name = item.name.trim().toLowerCase();
  const key = COMMAND_TOOLS.has(name) ? commandBinary(item) : name;
  const marks = context.options.marks ?? {};
  const emoji = marks[key] ?? marks[name] ?? TOOL_EMOJI[key] ?? TOOL_EMOJI[name] ?? TOOL_EMOJI[step.kind];
  if (emoji) return html`<span class="chat-reasoning-summary__step-emoji">${emoji}</span>`;
  return kindGlyph(step.kind);
}

function stepModelMark(step: ReasoningStep): TemplateResult {
  const name = step.modelName ?? step.model ?? "";
  const provider = step.modelProvider ?? "";
  return html`<span class="chat-reasoning-summary__step-model" data-hui-tooltip=${name} aria-hidden="true">${
    provider ? renderProviderBrandIcon(provider, "chat-reasoning-summary__step-model-icon") : name.slice(0, 1).toUpperCase()
  }</span>`;
}

function stepBody(context: CardContext, step: ReasoningStep): unknown {
  const item = step.item;
  if (item.kind === "thinking") {
    return html`<div class="chat-activity-message">${renderMarkdown(item.text)}</div>${context.options.renderMetrics?.(item) ?? nothing}`;
  }
  if (item.kind === "error") {
    return html`<p class="chat-run-error" role="alert">${item.text}</p>`;
  }
  return html`${renderToolBody(item, context.options.onCopy)}`;
}

function stepStatusMark(step: ReasoningStep): TemplateResult | typeof nothing {
  const item = step.item;
  if (item.kind === "tool") {
    if (item.failed === true || item.status === "failed") {
      return html`<span class="chat-reasoning-summary__step-status chat-reasoning-summary__step-status--failed" role="img" aria-label="Failed">${icons.alertTriangle}</span>`;
    }
    if ((item.status ?? "running") === "running") {
      return html`<span class="chat-reasoning-summary__step-status chat-reasoning-summary__step-status--running" aria-hidden="true"></span>`;
    }
    return html`<span class="chat-reasoning-summary__step-status chat-reasoning-summary__step-status--done" role="img" aria-label="Done">${icons.check}</span>`;
  }
  return step.running
    ? html`<span class="chat-reasoning-summary__step-status chat-reasoning-summary__step-status--running" aria-hidden="true"></span>`
    : nothing;
}

function renderStepRow(context: CardContext, step: ReasoningStep, index: number): TemplateResult {
  const { options, idBase } = context;
  const key = reasoningStepKey(options.expansionId, index);
  const open = options.expandedIds.has(key);
  const bodyId = `${idBase}-step-${index}`;
  const time = reasoningDuration(step.ms) ?? "—";
  const meta = step.item.kind === "tool" ? toolCallMeta(step.item) : undefined;
  return html`<li class="chat-reasoning-summary__step" data-kind=${step.kind} data-failed=${step.failed ? "" : nothing} data-rs-step-index=${index}>
    <button type="button" class="chat-reasoning-summary__step-toggle" aria-expanded=${String(open)} aria-controls=${bodyId}
      @click=${() => options.onToggle(key, !open)}>
      <span class="chat-reasoning-summary__step-icon" aria-hidden="true">${stepGlyph(context, step)}</span>
      <span class="chat-reasoning-summary__step-label">${stepLabel(step)}</span>
      ${meta ? html`<span class="chat-reasoning-summary__step-meta">${meta}</span>` : nothing}
      ${step.model ? stepModelMark(step) : nothing}
      <span class=${step.running ? "chat-reasoning-summary__step-time chat-reasoning-summary__step-time--live" : "chat-reasoning-summary__step-time"}>${time}</span>
      ${stepStatusMark(step)}
    </button>
    ${open ? html`<div class="chat-reasoning-summary__step-body" id=${bodyId}>${stepBody(context, step)}</div>` : nothing}
  </li>`;
}

/** What a settled trail says in one line: what the stretch did and how long it measured (`Thought for 1.9s`,
 * `Worked for 4.8s`), the tools it ran when nothing measured a span (`Used 2 tools`), then the kinds it counted
 * (`· 1 edit, 1 read`). A stretch that thought for no measured span reads `Reasoning`, and one that holds nothing at
 * all `Run details`. */
function settledTrailLabel(summary: ReasoningSummary, time: string | undefined, counts: string): string {
  const tools = summary.steps.filter((step) => step.item.kind === "tool").length;
  const hasThinking = summary.steps.some((step) => step.item.kind === "thinking");
  let base: string;
  if (summary.work === "thought") {
    base = time !== undefined ? `Thought for ${time}` : hasThinking ? "Reasoning" : "Run details";
  } else if (time !== undefined) {
    base = `Worked for ${time}`;
  } else {
    base = tools > 0 ? `Used ${tools} ${tools === 1 ? "tool" : "tools"}` : "Run details";
  }
  return counts === "" ? base : `${base} · ${counts}`;
}

/** Escape closes the innermost open body the trail holds — the focused step's body first, else the last open one — and
 * then the trail itself, restoring focus to the closed step's toggle or the disclosure button once its open body
 * leaves the page. */
function trailKeyDown(event: KeyboardEvent, summary: ReasoningSummary, options: ReasoningSummaryCardOptions): void {
  if (event.key !== "Escape") return;
  const activeElement = typeof document !== "undefined" ? document.activeElement as Element | null : null;
  const activeStepIndexText = activeElement?.closest?.("[data-rs-step-index]")?.getAttribute("data-rs-step-index");
  const activeStepIndex = activeStepIndexText !== null && activeStepIndexText !== undefined && activeStepIndexText !== ""
    && Number.isFinite(Number(activeStepIndexText))
    ? Number(activeStepIndexText)
    : undefined;
  const target = reasoningEscapeTarget(summary, options.expansionId, options.expandedIds, activeStepIndex);
  if (target === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  options.onToggle(target, false);
  if (typeof requestAnimationFrame !== "function") return;
  const root = event.currentTarget as Element | null;
  if (target === reasoningFoldKey(options.expansionId)) {
    requestAnimationFrame(() => root?.querySelector<HTMLButtonElement>('[data-testid="activity-trail"]')?.focus());
    return;
  }
  const stepPrefix = `${options.expansionId}:step:`;
  if (!target.startsWith(stepPrefix)) return;
  const closedIndex = target.slice(stepPrefix.length);
  requestAnimationFrame(() => root?.querySelector<HTMLElement>(
    `[data-rs-step-index="${closedIndex}"] .chat-reasoning-summary__step-toggle`,
  )?.focus());
}

/** One stretch's activity trail: the one-line disclosure button the reader scans closed, and the opened body its own
 * fold reveals — the proved chips first, then the attributed Models list above the Steps list. */
export function renderReasoningSummary(summary: ReasoningSummary, options: ReasoningSummaryCardOptions): TemplateResult {
  const live = summary.live;
  const idBase = `rs-${hashString(options.expansionId).toString(36)}`;
  const foldKey = reasoningFoldKey(options.expansionId);
  const open = options.expandedIds.has(foldKey);
  const time = reasoningDuration(summary.ms);
  const counts = reasoningCounts(summary);
  const hasSteps = summary.steps.length > 0;
  const hasModels = summary.models.length > 0;
  const panelId = `${idBase}-body`;
  const chips = renderReferenceChips(summary.sources, CHIP_LIMIT);
  // The absorbed working status names what the turn is doing in the chat's own words; the running call beside it says
  // which call those words are about, and is dropped when it would only repeat them.
  const liveWorking = live ? options.liveWorkingLabel : undefined;
  const liveDetail = liveWorking !== undefined && options.currentCall !== undefined && options.currentCall !== liveWorking
    ? options.currentCall
    : undefined;
  const label = live
    ? liveWorking === undefined ? options.currentCall ?? summary.liveLabel : ""
    : settledTrailLabel(summary, time, counts);
  const total = live && time !== undefined
    ? html`<span class="chat-activity-trail__total"><span class="chat-activity-trail__sep" aria-hidden="true">·</span>${time}</span>`
    : nothing;
  const liveCounts = live && counts !== ""
    ? html`<span class="chat-activity-trail__counts"><span class="chat-activity-trail__sep" aria-hidden="true">·</span>${counts}</span>`
    : nothing;
  const context: CardContext = { summary, options, idBase };
  return html`<div class="chat-activity-group chat-activity-trail" data-testid="activity-trail-group" data-open=${open ? "" : nothing} data-live=${live ? "" : nothing}
    @keydown=${(event: KeyboardEvent) => trailKeyDown(event, summary, options)}>
    <button type="button" class="chat-inline-disclosure chat-activity-group__summary chat-activity-trail__head ${live ? "chat-activity-trail__head--live" : ""}" data-testid="activity-trail"
      aria-expanded=${String(open)} aria-controls=${panelId} @click=${() => options.onToggle(foldKey, !open)}>
      <span class="chat-activity-group__icon" aria-hidden="true">${icons.chevronDown}</span>
      ${liveWorking !== undefined
        ? html`<span class="chat-working-indicator__mark" aria-hidden="true"><i></i><i></i><i></i></span>
          <span class="chat-activity-trail__working" role="status" aria-live="polite" aria-label=${`Agent activity: ${liveWorking}`}><hui-working-label .label=${liveWorking}></hui-working-label></span>
          ${liveDetail !== undefined ? html`<span class="chat-activity-trail__detail"><span class="chat-activity-trail__sep" aria-hidden="true">·</span>${liveDetail}</span>` : nothing}`
        : html`<span class=${live ? "chat-activity-group__label chat-activity-trail__label chat-activity-trail__label--live" : "chat-activity-group__label chat-activity-trail__label"}>${label}</span>`}
      ${total}
      ${liveCounts}
      ${summary.failed
        ? html`<span class="chat-activity-trail__failed"><span class="chat-activity-trail__failed-mark" aria-hidden="true">${icons.alertTriangle}</span>${summary.failed === 1 ? "failed" : `${summary.failed} failed`}</span>`
        : nothing}
    </button>
    ${open && (chips.length || hasModels || hasSteps)
      ? html`<div class="chat-activity-group__body" id=${panelId}>
        ${chips.length
          ? html`<div class="chat-activity-trail__chips" data-testid="activity-trail-chips">${chips}</div>`
          : nothing}
        ${hasModels
          ? html`<ul class="chat-reasoning-summary__models" aria-label="Models">
            ${summary.models.map((model) => renderModelRow(model))}
          </ul>`
          : nothing}
        ${hasSteps
          ? html`<div class="chat-reasoning-summary__steps" role="group" aria-label="Steps" tabindex="0" ${ref(scrollStepsToEnd)}>
            <ol aria-label="Steps">${summary.steps.map((step, index) => renderStepRow(context, step, index))}</ol>
          </div>`
          : nothing}
      </div>`
      : nothing}
    <span class="chat-reasoning-summary__status" role="status" aria-live="polite">${reasoningAnnouncement(summary)}</span>
  </div>`;
}
