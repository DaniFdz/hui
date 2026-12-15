/**
 * The Reasoning Summary card: one always-visible card per stretch of activity between messages. It draws the header
 * mark or live spinner, label, failed badge and clock; the kind status bar; the kinds and models that took part; the
 * sources its calls proved; and the Steps list that opens the transcript's own reasoning and tool card bodies. It reads the pure
 * summary `lib/reasoning-summary.ts` decides, and owns the card's DOM helpers: hover and focus highlight, list arrow
 * keys and Escape close. Presentation only: `views/home.ts` places the card and owns the open keys and callbacks.
 */
import { html, nothing, type TemplateResult } from "lit";
import { ref } from "lit/directives/ref.js";
import "../../components/file-link.ts";
import "../../components/session-ref.ts";
import { formatCount } from "../../lib/message-metadata.ts";
import { brandMarks, icons } from "../../lib/icons.ts";
import { renderMarkdown } from "../../lib/markdown/markdown.ts";
import { renderProviderBrandIcon } from "../../lib/provider-icons.ts";
import { toolReferenceLabel, type ToolReference } from "../../lib/activity-trail.ts";
import {
  reasoningDuration,
  reasoningKindInfo,
  type ReasoningKind,
  type ReasoningModel,
  type ReasoningStep,
  type ReasoningSummary,
  type TrailItem,
} from "../../lib/reasoning-summary.ts";
import { COMMAND_TOOLS } from "../../lib/tool-kinds.ts";
import { commandBinary, renderToolBody, toolCallLabel, toolCallMeta, toolIconName, TOOL_EMOJI } from "./tool-call-group.ts";

/** Where the gateway serves a user's icon files (`server/tool-icons.ts`); the card only builds the URL. */
const TOOL_ICON_BASE = "/__hui/tool-icons/";
/** How many bar segments one closed card may draw: one per kind family, never one per call. */
const BAR_SEGMENT_LIMIT = 9;
/** How many sources the opened Sources list draws before `+N more`. */
const SOURCE_LIMIT = 24;
/** How many stacked source marks the footer button carries. */
const SOURCE_MARK_LIMIT = 4;

export type ReasoningSummaryCardOptions = {
  /** The stretch's own key (`views/home.ts` builds it from the session and the stretch's first transcript position):
   * every open key the card toggles hangs from it, and it stays the same when the row id changes at settle. */
  expansionId: string;
  /** The newest running call's label while the stretch is live; absent when no call is running. */
  currentCall?: string;
  /** The open keys the page holds (`HomeProps.expandedActivityIds`). */
  expandedIds: ReadonlySet<string>;
  onToggle: (key: string, open: boolean) => void;
  onCopy: (text: string, key: string) => void;
  /** Draws a reasoning step's measured metrics under its body (`views/home.ts` owns `renderMetrics`). */
  renderMetrics?: (item: TrailItem) => unknown;
  /** `chat.toolMarks`: the user's own emoji per CLI or tool name. */
  marks?: Readonly<Record<string, string>>;
  /** `chat.toolIcons`: the user's own image per CLI or tool name. */
  icons?: Readonly<Record<string, string>>;
};

/** The key the Steps list opens under. */
export function reasoningStepsKey(expansionId: string): string {
  return `${expansionId}:steps`;
}

/** The key the Sources list opens under. */
export function reasoningSourcesKey(expansionId: string): string {
  return `${expansionId}:sources`;
}

/** The key one model's details open under. */
export function reasoningModelKey(expansionId: string, modelKey: string): string {
  return `${expansionId}:model:${modelKey}`;
}

/** The key one step row's body opens under: its position in the list, so it survives an item id changing at settle. */
export function reasoningStepKey(expansionId: string, index: number): string {
  return `${expansionId}:step:${index}`;
}

/** A stable 32-bit hash of a row's key, for the card's pixel mark and its ids. */
function hashString(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** The header's 3×3 pixel mark, taken deterministically from the row's key: never blank and never a solid block, so
 * every stretch is recognizable at a glance and the same row draws the same mark on every redraw. */
export function reasoningMarkPixels(seed: string): readonly boolean[] {
  const hash = hashString(seed);
  const pixels = Array.from({ length: 9 }, (_, index) => ((hash >>> index) & 1) === 1);
  if (pixels.every((on) => on)) pixels[4] = false;
  else if (!pixels.some((on) => on)) pixels[4] = true;
  return pixels;
}

/** What the closed bar says: its kinds as `Reading 3.8s, Running 1.2s`, in first-appearance order, or `No steps yet`. */
export function reasoningBarLabel(kinds: readonly { kind: ReasoningKind; ms?: number }[]): string {
  if (!kinds.length) return "No steps yet";
  return kinds
    .slice(0, BAR_SEGMENT_LIMIT)
    .map((total) => `${reasoningKindInfo(total.kind).role} ${reasoningDuration(total.ms) ?? "—"}`)
    .join(", ");
}

/** A kind's or step's share of the bar: measured time, one unit for a step nothing measured. */
function growFor(ms: number | undefined): number {
  return ms === undefined ? 1 : Math.max(ms, 0);
}

/** Where an arrow or Home/End key moves focus inside one of the card's button lists, or undefined when it stays. */
export function reasoningMoveIndex(index: number, key: string, count: number, columns: number): number | undefined {
  if (count <= 0) return undefined;
  let next: number;
  if (key === "ArrowLeft") next = index - 1;
  else if (key === "ArrowRight") next = index + 1;
  else if (key === "ArrowUp") next = index - columns;
  else if (key === "ArrowDown") next = index + columns;
  else if (key === "Home") next = 0;
  else if (key === "End") next = count - 1;
  else return undefined;
  return next >= 0 && next < count ? next : undefined;
}

/** The models a kind touched, read from its own kind button: the related rows a kind's highlight keeps lit. */
function modelsOfKind(root: Element, kind: string): string[] {
  for (const element of Array.from(root.querySelectorAll('[data-rs-highlight="kind"]'))) {
    if (element.getAttribute("data-rs-id") === kind) {
      return (element.getAttribute("data-rs-models") ?? "").split(/\s+/u).filter(Boolean);
    }
  }
  return [];
}

/** Highlights the bar segments, kinds and models related to one token, dimming every unrelated one with `data-dim`. */
export function applyReasoningHighlight(root: Element, group: "kind" | "model", id: string): void {
  const kindModels = group === "kind" ? modelsOfKind(root, id) : [];
  for (const element of Array.from(root.querySelectorAll("[data-rs-kind-seg], [data-rs-highlight]"))) {
    const highlight = element.getAttribute("data-rs-highlight");
    const kind = element.getAttribute("data-kind");
    const rsId = element.getAttribute("data-rs-id");
    const models = (element.getAttribute("data-rs-models") ?? "").split(/\s+/u).filter(Boolean);
    let related: boolean;
    if (group === "kind") {
      related = highlight === "model" ? kindModels.includes(rsId ?? "") : kind === id;
    } else {
      related = highlight === "model" ? rsId === id : models.includes(id);
    }
    if (related) element.removeAttribute("data-dim");
    else element.setAttribute("data-dim", "");
  }
}

/** Clears every dim mark the card set. */
export function clearReasoningHighlight(root: Element): void {
  for (const element of Array.from(root.querySelectorAll("[data-dim]"))) element.removeAttribute("data-dim");
}

/** The open key Escape closes first: one model's details, then an open step body, then Sources, then Steps. */
export function reasoningEscapeTarget(
  summary: ReasoningSummary,
  expansionId: string,
  expandedIds: ReadonlySet<string>,
): string | undefined {
  for (const model of summary.models) {
    const key = reasoningModelKey(expansionId, model.key);
    if (expandedIds.has(key)) return key;
  }
  for (let index = 0; index < summary.steps.length; index += 1) {
    const key = reasoningStepKey(expansionId, index);
    if (expandedIds.has(key)) return key;
  }
  const sources = reasoningSourcesKey(expansionId);
  if (expandedIds.has(sources)) return sources;
  const steps = reasoningStepsKey(expansionId);
  if (expandedIds.has(steps)) return steps;
  return undefined;
}

/** A card's kind glyph: the one mark each kind family keeps, colored by its palette token in CSS. */
function kindGlyph(kind: ReasoningKind): TemplateResult {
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

function sourceKind(reference: ToolReference): "file" | "pull" | "issue" | "session" {
  return reference.kind;
}

function sourceGlyph(reference: ToolReference): TemplateResult {
  if (reference.kind === "file") return icons.fileText;
  if (reference.kind === "pull") return brandMarks.pullRequest;
  if (reference.kind === "issue") return icons.circle;
  return icons.messageSquare;
}

function sourceDetail(reference: ToolReference): string {
  if (reference.kind === "file") return "File";
  if (reference.kind === "pull") return "Pull request";
  if (reference.kind === "issue") return "Issue";
  return "Session";
}

function sourceLink(reference: ToolReference): TemplateResult {
  if (reference.kind === "file") {
    return html`<hui-file-ref class="chat-reasoning-summary__source-link" data-path=${reference.path}>${reference.path}</hui-file-ref>`;
  }
  if (reference.kind === "session") {
    // No child expression: the element writes the text it shows (`components/session-ref.ts`), and a Lit child part
    // its own `replaceChildren` ejects leaves Lit holding a marker with no parent, which throws on the next render.
    return html`<hui-session-ref class="chat-reasoning-summary__source-link" data-query=${reference.query}></hui-session-ref>`;
  }
  return html`<a class="chat-reasoning-summary__source-link" href=${reference.href} target="_blank" rel="noopener">${toolReferenceLabel(reference)}</a>`;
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

function formatCost(usd: number): string {
  if (!Number.isFinite(usd) || usd < 0) return "$0.00";
  if (usd === 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

/** The bodies a reader has opened scroll to their end once: a live card redraws its header every second, and lit's
 * own `ref` bookkeeping is shared by every body handed the same callback, so the element itself is what remembers it
 * was opened. Its height is only final once the render has committed. */
const openedStepLists = new WeakSet<Element>();

function scrollStepsToEnd(element?: Element) {
  if (!(element instanceof HTMLElement) || openedStepLists.has(element)) return;
  openedStepLists.add(element);
  requestAnimationFrame(() => { element.scrollTop = element.scrollHeight; });
}

type CardContext = { summary: ReasoningSummary; options: ReasoningSummaryCardOptions; idBase: string };

function barSegment(kind: ReasoningKind, models: readonly string[], running: boolean): TemplateResult {
  return html`<span class="chat-reasoning-summary__segment" data-rs-kind-seg data-kind=${kind}
    data-rs-models=${models.join(" ")} data-running=${running ? "" : nothing}></span>`;
}

function modelProviderMark(model: ReasoningModel): TemplateResult | typeof nothing {
  if (model.provider) return renderProviderBrandIcon(model.provider, "chat-reasoning-summary__provider-icon");
  const name = model.name || model.id;
  return html`<span class="chat-reasoning-summary__provider-fallback" aria-hidden="true">${name.slice(0, 1).toUpperCase()}</span>`;
}

function modelFacts(model: ReasoningModel): string[] {
  const facts: string[] = [];
  if (model.provider) facts.push(model.provider);
  facts.push(`${model.steps.length} ${model.steps.length === 1 ? "step" : "steps"}`);
  if (model.tokens !== undefined) facts.push(`${formatCount(model.tokens)} tokens`);
  if (model.costUsd !== undefined) facts.push(formatCost(model.costUsd));
  if (model.effortLabel) facts.push(model.effortLabel);
  return facts;
}

function renderModelRow(context: CardContext, model: ReasoningModel, index: number): TemplateResult {
  const { options, idBase } = context;
  const key = reasoningModelKey(options.expansionId, model.key);
  const open = options.expandedIds.has(key);
  const detailsId = `${idBase}-model-${index}`;
  const time = reasoningDuration(model.ms) ?? "—";
  const ariaLabel = `${model.name}, ${model.roleVerb}, ${time}${model.effortLabel ? `, ${model.effortLabel} effort` : ""}`;
  const facts = modelFacts(model);
  return html`<li class="chat-reasoning-summary__model-item">
    <button type="button" class="chat-reasoning-summary__model" data-rs-highlight="model" data-rs-id=${model.key}
      data-rs-models=${model.key} aria-label=${ariaLabel} aria-expanded=${String(open)} aria-controls=${detailsId}
      @click=${() => options.onToggle(key, !open)}>
      <span class="chat-reasoning-summary__provider" aria-hidden="true">${modelProviderMark(model)}</span>
      <span class="chat-reasoning-summary__model-name" data-hui-tooltip=${model.name}>${model.name}</span>
      <span class="chat-reasoning-summary__effort" aria-hidden="true">${[0, 1, 2, 3].map((step) => html`<i data-on=${step < model.effort ? "" : nothing}></i>`)}</span>
      <span class=${model.running ? "chat-reasoning-summary__role chat-reasoning-summary__role--live" : "chat-reasoning-summary__role"}>${model.roleVerb}</span>
      <span class="chat-reasoning-summary__time">${time}</span>
    </button>
    ${open ? html`<div class="chat-reasoning-summary__model-details" id=${detailsId} data-rs-highlight="model" data-rs-id=${model.key}>
      <div class="chat-reasoning-summary__mini-bar" role="img" aria-label=${`${model.name} steps`}>
        ${model.steps.map((step) => html`<span class="chat-reasoning-summary__mini-segment" data-kind=${step.kind} style=${`--rs-grow:${growFor(step.ms)}`}></span>`)}
      </div>
      <p class="chat-reasoning-summary__model-facts">${facts.map((fact) => html`<span>${fact}</span>`)}</p>
    </div>` : nothing}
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

function stepModelMark(context: CardContext, modelKey: string): TemplateResult {
  const model = context.summary.models.find((candidate) => candidate.key === modelKey);
  const name = model?.name ?? modelKey.slice(modelKey.lastIndexOf("/") + 1);
  const provider = model?.provider ?? (modelKey.includes("/") ? modelKey.slice(0, modelKey.indexOf("/")) : "");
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
  return html`<li class="chat-reasoning-summary__step" data-kind=${step.kind} data-failed=${step.failed ? "" : nothing}>
    <button type="button" class="chat-reasoning-summary__step-toggle" aria-expanded=${String(open)} aria-controls=${bodyId}
      @click=${() => options.onToggle(key, !open)}>
      <span class="chat-reasoning-summary__step-icon" aria-hidden="true">${stepGlyph(context, step)}</span>
      <span class="chat-reasoning-summary__step-label">${stepLabel(step)}</span>
      ${meta ? html`<span class="chat-reasoning-summary__step-meta">${meta}</span>` : nothing}
      ${step.model ? stepModelMark(context, step.model) : nothing}
      <span class=${step.running ? "chat-reasoning-summary__step-time chat-reasoning-summary__step-time--live" : "chat-reasoning-summary__step-time"}>${time}</span>
      ${stepStatusMark(step)}
    </button>
    ${open ? html`<div class="chat-reasoning-summary__step-body" id=${bodyId}>${stepBody(context, step)}</div>` : nothing}
  </li>`;
}

function renderSourcesList(summary: ReasoningSummary, sourcesId: string): TemplateResult {
  return html`<ul class="chat-reasoning-summary__sources" id=${sourcesId} aria-label="Sources">
    ${summary.sources.slice(0, SOURCE_LIMIT).map((reference) => html`<li class="chat-reasoning-summary__source" data-source=${sourceKind(reference)}>
      <span class="chat-reasoning-summary__source-mark" aria-hidden="true">${sourceGlyph(reference)}</span>
      <span class="chat-reasoning-summary__source-body">
        ${sourceLink(reference)}
        <span class="chat-reasoning-summary__source-detail">${sourceDetail(reference)}</span>
      </span>
    </li>`)}
    ${summary.sources.length > SOURCE_LIMIT
      ? html`<li class="chat-reasoning-summary__source-more">+${summary.sources.length - SOURCE_LIMIT} more</li>`
      : nothing}
  </ul>`;
}

/** The kind or model token an event points at: the event's own target when it is one inside the card, else the
 * card's focused kind or model, so hovering non-token chrome inside the card never drops a focus it still holds. */
export function reasoningHighlightTarget(
  root: Element,
  target: unknown,
  active?: unknown,
): { group: "kind" | "model"; id: string } | undefined {
  for (const candidate of [target, active]) {
    const lookup = candidate as { closest?: (selector: string) => Element | null } | null;
    const token = typeof lookup?.closest === "function" ? lookup.closest("[data-rs-highlight]") : null;
    if (!token) continue;
    if (typeof root.contains === "function" && !root.contains(token)) continue;
    const group = token.getAttribute("data-rs-highlight");
    const id = token.getAttribute("data-rs-id");
    if ((group === "kind" || group === "model") && id) return { group, id };
  }
  return undefined;
}

function activeElementIn(root: Element): Element | null {
  const active = (root as Element & { ownerDocument?: Document | null }).ownerDocument?.activeElement ?? null;
  return active && (typeof root.contains !== "function" || root.contains(active)) ? active : null;
}

/** The card's delegated pointer/focus highlight: a hovered or focused kind or model lights its related bar segments,
 * kind buttons, model rows and open model details, and every unrelated one dims. */
function highlightFromEvent(event: Event): void {
  const root = event.currentTarget as Element | null;
  if (!root) return;
  const token = reasoningHighlightTarget(root, event.target, activeElementIn(root));
  if (token) applyReasoningHighlight(root, token.group, token.id);
  else clearReasoningHighlight(root);
}

function clearFromEvent(event: Event): void {
  const root = event.currentTarget as Element | null;
  if (!root) return;
  const token = reasoningHighlightTarget(root, activeElementIn(root));
  if (token) applyReasoningHighlight(root, token.group, token.id);
  else clearReasoningHighlight(root);
}

function focusOutFromEvent(event: FocusEvent): void {
  const root = event.currentTarget as Element | null;
  if (!root) return;
  const next = event.relatedTarget as Element | null;
  if (next && typeof root.contains === "function" && root.contains(next)) return;
  clearReasoningHighlight(root);
}

/** The card's delegated keys: arrow keys and Home/End move focus inside the kinds and models lists, Escape closes the
 * innermost open details, sources or steps and stops there so the page's own Escape handling leaves it alone. */
function keyDownOnCard(event: KeyboardEvent, context: CardContext): void {
  const { summary, options } = context;
  if (event.key === "Escape") {
    const key = reasoningEscapeTarget(summary, options.expansionId, options.expandedIds);
    if (key !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      options.onToggle(key, false);
    }
    return;
  }
  const value = event.target as { closest?: (selector: string) => Element | null } | null;
  const token = typeof value?.closest === "function" ? value.closest("[data-rs-highlight]") : null;
  if (!token) return;
  const group = token.getAttribute("data-rs-highlight");
  if (group !== "kind" && group !== "model") return;
  const root = event.currentTarget as Element | null;
  if (!root) return;
  const list = Array.from(root.querySelectorAll(
    group === "kind" ? 'button[data-rs-highlight="kind"]' : 'button[data-rs-highlight="model"]',
  ));
  const index = list.indexOf(token);
  if (index < 0) return;
  const next = reasoningMoveIndex(index, event.key, list.length, group === "kind" ? 2 : 1);
  if (next === undefined) return;
  event.preventDefault();
  const target = list[next] as { focus?: () => void } | undefined;
  if (typeof target?.focus === "function") target.focus();
}

/** One stretch's Reasoning Summary card: always visible, closed by itself, with its details waiting for the reader. */
export function renderReasoningSummary(summary: ReasoningSummary, options: ReasoningSummaryCardOptions): TemplateResult {
  const live = summary.live;
  const idBase = `rs-${hashString(options.expansionId).toString(36)}`;
  const time = reasoningDuration(summary.ms);
  const label = live ? (options.currentCall ?? "Reasoning") : time !== undefined ? "Reasoned for" : "Reasoned";
  const stepsKey = reasoningStepsKey(options.expansionId);
  const sourcesKey = reasoningSourcesKey(options.expansionId);
  const stepsOpen = options.expandedIds.has(stepsKey);
  const sourcesOpen = options.expandedIds.has(sourcesKey);
  const sourcesId = `${idBase}-sources`;
  const stepsId = `${idBase}-steps`;
  const hasSteps = summary.steps.length > 0;
  const stepCount = summary.steps.length;
  const stepsPhrase = `${stepCount} ${stepCount === 1 ? "step" : "steps"}`;
  const announcement = live
    ? ""
    : time !== undefined ? `Reasoned for ${time}, ${stepsPhrase}` : `Reasoned, ${stepsPhrase}`;
  const context: CardContext = { summary, options, idBase };
  const pixels = reasoningMarkPixels(options.expansionId);
  return html`<section class="chat-reasoning-summary" aria-label="Reasoning summary" data-testid="reasoning-summary"
    data-live=${live ? "" : nothing}
    @pointerover=${highlightFromEvent}
    @pointerleave=${clearFromEvent}
    @focusin=${highlightFromEvent}
    @focusout=${focusOutFromEvent}
    @keydown=${(event: KeyboardEvent) => keyDownOnCard(event, context)}>
    <header class="chat-reasoning-summary__head">
      ${live
        ? html`<span class="chat-reasoning-summary__spinner" aria-hidden="true"></span>`
        : html`<span class="chat-reasoning-summary__mark" aria-hidden="true">${pixels.map((on) => html`<i data-on=${on ? "" : nothing}></i>`)}</span>`}
      <span class=${live ? "chat-reasoning-summary__label chat-reasoning-summary__label--live" : "chat-reasoning-summary__label"}>${label}</span>
      ${summary.failed
        ? html`<span class="chat-reasoning-summary__failed"><span class="chat-reasoning-summary__failed-mark" aria-hidden="true">${icons.alertTriangle}</span>${summary.failed === 1 ? "failed" : `${summary.failed} failed`}</span>`
        : nothing}
      ${time !== undefined ? html`<span class="chat-reasoning-summary__total">${time}</span>` : nothing}
    </header>
    <div class="chat-reasoning-summary__bar" role="img" aria-label=${reasoningBarLabel(summary.kinds)}>
      ${summary.kinds.slice(0, BAR_SEGMENT_LIMIT).map((total) => barSegment(total.kind, total.models, total.running))}
    </div>
    ${summary.kinds.length
      ? html`<ul class="chat-reasoning-summary__kinds" aria-label="Time per kind">
        ${summary.kinds.map((total) => {
          const info = reasoningKindInfo(total.kind);
          return html`<li class="chat-reasoning-summary__kind-item">
            <button type="button" class="chat-reasoning-summary__kind" data-rs-highlight="kind" data-rs-id=${total.kind}
              data-kind=${total.kind} data-rs-models=${total.models.join(" ")} data-running=${total.running ? "" : nothing}>
              <span class="chat-reasoning-summary__kind-icon" aria-hidden="true">${kindGlyph(total.kind)}</span>
              <span class="chat-reasoning-summary__kind-label">${info.label}</span>
              <span class="chat-reasoning-summary__kind-time">${reasoningDuration(total.ms) ?? "—"}</span>
            </button>
          </li>`;
        })}
      </ul>`
      : nothing}
    ${summary.models.length
      ? html`<ul class="chat-reasoning-summary__models" aria-label="Models">
        ${summary.models.map((model, index) => renderModelRow(context, model, index))}
      </ul>`
      : nothing}
    <footer class="chat-reasoning-summary__footer">
      ${summary.sources.length
        ? html`<button type="button" class="chat-reasoning-summary__sources-toggle" aria-expanded=${String(sourcesOpen)}
            aria-label=${`${summary.sources.length} ${summary.sources.length === 1 ? "source" : "sources"}`}
            aria-controls=${sourcesId} data-rs-sources @click=${() => options.onToggle(sourcesKey, !sourcesOpen)}>
            <span class="chat-reasoning-summary__source-marks" aria-hidden="true">${summary.sources.slice(0, SOURCE_MARK_LIMIT).map((reference) => html`<span class="chat-reasoning-summary__source-mark" data-source=${sourceKind(reference)}>${sourceGlyph(reference)}</span>`)}</span>
            <span class="chat-reasoning-summary__sources-label">${summary.sources.length} ${summary.sources.length === 1 ? "source" : "sources"}</span>
          </button>`
        : html`<span class="chat-reasoning-summary__no-sources">No sources</span>`}
      ${hasSteps
        ? html`<button type="button" class="chat-reasoning-summary__steps-toggle" aria-label="Steps"
            aria-expanded=${String(stepsOpen)} aria-controls=${stepsId} data-testid="activity-trail"
            @click=${() => options.onToggle(stepsKey, !stepsOpen)}>${icons.menu}</button>`
        : nothing}
    </footer>
    ${sourcesOpen && summary.sources.length ? renderSourcesList(summary, sourcesId) : nothing}
    ${stepsOpen && hasSteps
      ? html`<div class="chat-reasoning-summary__steps" id=${stepsId} role="group" aria-label="Steps" tabindex="0" ${ref(scrollStepsToEnd)}>
        <ol aria-label="Steps">${summary.steps.map((step, index) => renderStepRow(context, step, index))}</ol>
      </div>`
      : nothing}
    <span class="chat-reasoning-summary__status" role="status" aria-live="polite">${announcement}</span>
  </section>`;
}
