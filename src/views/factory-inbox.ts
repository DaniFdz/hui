/**
 * The Decision Inbox: the zero-context cards the operator answers in place. Each card carries its project, lane, stage
 * and loop, the two lines of impact, the evidence bundle (a diff's summary, a screenshot, a preview, a log tail or the
 * tier-2 Arena's candidates side by side with their own rendered proof), the recommended choice first and a free-text
 * steer. Answering one calls back; the card folds once the controller has the gateway's answer. A screenshot and a link
 * draw through the shared Artifacts renderer (`components/artifact-content.ts`), so a screenshot zooms in the media
 * viewer and a GitHub link embeds, exactly as in the Artifacts Work view.
 *
 * Everything is rendered from the payload `src/api/schema/factory.ts` publishes; the order is the gateway's own
 * priority order and this module never re-sorts it. Settled cards draw as compact folded rows, capped so a long-lived
 * inbox cannot grow the page.
 */
import { html, nothing, type TemplateResult } from "lit";
import type { FactoryDecision, FactoryDecisionEvidence, FactoryDecisionOption } from "../api/schema/factory.ts";
import {
  decisionEvidence,
  decisionHeader,
  decisionImpactLines,
  decisionOptions,
  decisionPriorityLabel,
} from "../lib/factory/control-room.ts";
import { factoryEvidenceBody, safeLinkHref } from "../lib/factory/artifacts.ts";
import { renderMarkdown } from "../lib/markdown/markdown.ts";
import { markdownBlocks } from "../lib/markdown/blocks.ts";
// The shared Artifacts renderer: a screenshot's zoomable image and a link's card or GitHub embed, the markup the
// Artifacts Work view draws.
import { renderArtifactBody } from "../components/artifact-content.ts";
// The sandboxed frame a tier-2 candidate's rendered proof runs in, the same one a questionnaire option's mockup uses.
import "../components/widget-card.ts";

/** How many settled cards the inbox folds into its history row. */
export const FACTORY_SETTLED_LIMIT = 20;

export type FactoryInboxHandlers = {
  /** Answers one card: the option picked, or the operator's own words. */
  onAnswer: (decisionId: string, answer: { optionId?: string; text?: string }) => void;
};

/** One card's proof: a candidate an Arena compared, drawing the rendered HTML, metrics and risk it carries. */
function renderArenaCandidate(decision: FactoryDecision, option: FactoryDecisionOption, busy: boolean, handlers: FactoryInboxHandlers): TemplateResult {
  const metrics = Object.entries(option.metrics ?? {}).slice(0, 12);
  return html`<article class="factory-arena__candidate ${option.recommended ? "factory-arena__candidate--recommended" : ""}"
    data-testid="factory-decision-arena-option" data-option-id=${option.id} data-recommended=${String(option.recommended === true)}>
    <header class="factory-arena__head">
      <h4 class="factory-arena__label">${option.label}</h4>
      ${option.recommended ? html`<span class="factory-arena__recommended">Recommended</span>` : nothing}
    </header>
    ${option.description ? html`<p class="factory-arena__description">${option.description}</p>` : nothing}
    ${option.consequence ? html`<p class="factory-arena__consequence">${option.consequence}</p>` : nothing}
    ${option.previewHtml
      ? html`<div class="factory-arena__preview" role="region" aria-label=${`${option.label} rendered proof`}>
          <hui-widget-card compact .widgetTitle=${`${option.label} preview`} .code=${option.previewHtml}></hui-widget-card>
        </div>`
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
    <button type="button" class="btn btn--sm ${option.recommended ? "primary" : ""}" data-testid="factory-decision-option"
      data-option-id=${option.id} ?disabled=${busy}
      @click=${() => handlers.onAnswer(decision.id, { optionId: option.id })}>Choose ${option.label}</button>
  </article>`;
}

/** One option as a one-click action, its own description and consequence under its label. */
function renderOption(decision: FactoryDecision, option: FactoryDecisionOption, busy: boolean, handlers: FactoryInboxHandlers): TemplateResult {
  return html`<button type="button" class="factory-decision__option ${option.recommended ? "factory-decision__option--recommended" : ""}"
    data-testid="factory-decision-option" data-option-id=${option.id} data-recommended=${String(option.recommended === true)} ?disabled=${busy}
    @click=${() => handlers.onAnswer(decision.id, { optionId: option.id })}>
    <span class="factory-decision__option-label">${option.label}</span>
    ${option.recommended ? html`<span class="factory-decision__option-tag">Recommended</span>` : nothing}
    ${option.description ? html`<span class="factory-decision__option-description">${option.description}</span>` : nothing}
    ${option.consequence ? html`<span class="factory-decision__option-consequence">${option.consequence}</span>` : nothing}
  </button>`;
}

/**
 * One piece of evidence: a screenshot the gateway staged, a diff or preview link, or the summary that says what it is.
 * A screenshot draws through the shared Artifacts body, so it opens in the media viewer — the shared media body is the
 * only path that draws a screenshot image, so an unrenderable href never becomes a raw `<img>`. A link draws through
 * the shared body too when no summary says it in words. Anything the shared renderer has nothing to draw for keeps the
 * plain fallback, whose href goes through `safeLinkHref`: a link it rejects draws no anchor at all.
 */
function renderEvidence(item: FactoryDecisionEvidence): TemplateResult {
  const link = safeLinkHref(item.href);
  const body = factoryEvidenceBody(item);
  // A screenshot's proof is the image itself; a diff or preview states what it is in its summary, so the shared card
  // body only takes the place of the plain link when no summary says it in words.
  const shared = body !== undefined && (item.kind === "screenshot" || !item.summary);
  return html`<li class="factory-decision__evidence-item" data-kind=${item.kind}>
    <span class="factory-decision__evidence-label">${item.label}</span>
    ${shared && body
      ? html`<div class="factory-decision__evidence-body">${renderArtifactBody(body, { compactMedia: true })}</div>`
      : item.summary
        ? html`<div class="factory-decision__evidence-summary" ${markdownBlocks()}>${renderMarkdown(item.summary)}</div>`
        : nothing}
    ${link && !shared
      ? html`<a class="factory-decision__evidence-link" href=${link} target="_blank" rel="noopener noreferrer">Open ${item.label}</a>`
      : nothing}
  </li>`;
}

/** Whether a card is a tier-2 Arena split: an `arena-option` evidence item, or an option carrying its own proof. */
export function decisionIsArena(decision: FactoryDecision): boolean {
  return decision.evidence.some((item) => item.kind === "arena-option")
    || decision.options.some((option) => Boolean(option.previewHtml || option.metrics || option.diffSize || option.openRisk));
}

/** One open card. */
export function renderFactoryDecisionCard(decision: FactoryDecision, busy: boolean, handlers: FactoryInboxHandlers): TemplateResult {
  const [headline, detail] = decisionImpactLines(decision);
  const options = decisionOptions(decision);
  const arena = decisionIsArena(decision);
  // An opened Arena's candidates are drawn side by side below, so their evidence rows would repeat the same proof.
  const evidence = decisionEvidence(decision).filter((item) => !(arena && item.kind === "arena-option"));
  return html`<article class="factory-decision" data-testid="factory-decision-card" data-decision-id=${decision.id}
    data-kind=${decision.kind} data-priority=${decision.priority} data-arena=${String(arena)} data-busy=${String(busy)}>
    <header class="factory-decision__head">
      <p class="factory-decision__header" data-testid="factory-decision-header">${decisionHeader(decision)}</p>
      <span class="factory-decision__priority" data-tone=${decision.priority >= 10 ? "danger" : decision.priority >= 5 ? "warn" : "muted"}>${decisionPriorityLabel(decision.priority)}</span>
    </header>
    <p class="factory-decision__headline" data-testid="factory-decision-impact">${headline}</p>
    <p class="factory-decision__detail">${detail}</p>
    ${decision.recommendation ? html`<p class="factory-decision__recommendation">${decision.recommendation}</p>` : nothing}
    ${evidence.length ? html`<ul class="factory-decision__evidence">${evidence.map(renderEvidence)}</ul>` : nothing}
    ${arena
      ? html`<div class="factory-arena" data-testid="factory-decision-arena">
          ${options.map((option) => renderArenaCandidate(decision, option, busy, handlers))}
        </div>`
      : options.length
        ? html`<div class="factory-decision__options">${options.map((option) => renderOption(decision, option, busy, handlers))}</div>`
        : nothing}
    ${decision.freeText !== false
      ? html`<form class="factory-decision__steer" @submit=${(event: SubmitEvent) => {
          event.preventDefault();
          const field = (event.currentTarget as HTMLFormElement).querySelector<HTMLTextAreaElement>("textarea");
          const text = field?.value.trim() ?? "";
          if (!text || busy) return;
          handlers.onAnswer(decision.id, { text });
          if (field) field.value = "";
        }}>
          <label class="factory-decision__steer-label">Steer this decision
            <textarea class="factory-decision__steer-field" name="steer" rows="2" placeholder="Neither: do this instead…" ?disabled=${busy}></textarea>
          </label>
          <button type="submit" class="btn btn--sm" ?disabled=${busy}>Answer with steer</button>
        </form>`
      : nothing}
    ${busy ? html`<p class="factory-decision__busy" role="status">Answering…</p>` : nothing}
  </article>`;
}

/** One settled card, folded to the header and what was answered. */
function renderSettledDecision(decision: FactoryDecision): TemplateResult {
  const answer = decision.answer;
  const option = answer?.optionId ? decision.options.find((each) => each.id === answer.optionId)?.label ?? answer.optionId : "";
  const said = [option, answer?.text?.trim() ?? ""].filter(Boolean).join(" · ");
  return html`<li class="factory-decision__folded" data-testid="factory-decision-folded" data-decision-id=${decision.id} data-status=${decision.status}>
    <span class="factory-decision__folded-header">${decisionHeader(decision)}</span>
    <span class="factory-decision__folded-state">${decision.status === "answered" ? "Answered" : "Dismissed"}${said ? ` · ${said}` : ""}</span>
  </li>`;
}

export type FactoryInboxProps = {
  /** The open cards, in the gateway's priority order, already narrowed by the project filter. */
  decisions: readonly FactoryDecision[];
  /** The settled cards, newest first, already narrowed the same way. */
  settled: readonly FactoryDecision[];
  busyDecisionIds: ReadonlySet<string>;
  onAnswer: FactoryInboxHandlers["onAnswer"];
};

/** The inbox section: the open cards, then the folded history. */
export function renderFactoryInbox(props: FactoryInboxProps): TemplateResult {
  const settled = props.settled.slice(0, FACTORY_SETTLED_LIMIT);
  return html`<section class="factory-inbox" data-testid="factory-inbox">
    <header class="factory-section__head">
      <h2 class="factory-section__title">Decision Inbox</h2>
      <span class="factory-section__count" data-testid="factory-inbox-count">${props.decisions.length} open</span>
    </header>
    ${props.decisions.length
      ? html`<div class="factory-inbox__cards">${props.decisions.map((decision) => renderFactoryDecisionCard(decision, props.busyDecisionIds.has(decision.id), { onAnswer: props.onAnswer }))}</div>`
      : html`<p class="factory-empty" data-testid="factory-inbox-empty">Nothing waits on you. Lanes that need a decision will appear here.</p>`}
    ${settled.length
      ? html`<details class="factory-inbox__history"><summary>Recently settled (${settled.length})</summary><ul class="factory-inbox__folded">${settled.map(renderSettledDecision)}</ul></details>`
      : nothing}
  </section>`;
}
