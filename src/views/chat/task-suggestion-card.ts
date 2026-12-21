/** Suggested tasks as folded rows at the live edge of the transcript, and as an always-expanded arrow-navigated card in
 * the Software Factory Control Room. HUI rows describe a problem and, when known, a proposed fix instead of an
 * instruction prompt. Actions: start it as a Factory Agent Lane ("Start Factory task", when `labs.factory` is on),
 * start it in a session/worktree/current chat, file it as a Jira work item when Jira is connected, copy or dismiss.
 * One request at a time: while one is in flight every row's mutating control is disabled, and Copy alone stays live. */
import { html, nothing, type TemplateResult } from "lit";
import { brandIcons } from "../../lib/brand-icons.ts";
import { followupStatusLabel } from "../../lib/factory/control-room.ts";
import { huiIcons, icons } from "../../lib/icons.ts";
import { renderMarkdown } from "../../lib/markdown/markdown.ts";
import type { TaskSuggestion, TaskSuggestionStartMode } from "../../lib/task-suggestions.ts";
import "../../components/ui-sdk/menu.ts";

export type TaskSuggestionCardProps = {
  suggestions: readonly TaskSuggestion[];
  /** Id of the suggestion whose start/dismiss request is in flight. */
  pendingId: string;
  /** Id of the suggestion whose "Copied task" confirmation is showing. */
  copiedId: string;
  /** Open rows, keyed `suggestion:<id>`. */
  expanded: ReadonlySet<string>;
  jiraConfigured: boolean;
  /** When `labs.factory` is enabled, offers "Start Factory task" to launch an Agent Lane from the followup. */
  factoryEnabled?: boolean;
  onToggle: (suggestion: TaskSuggestion, expanded: boolean) => void;
  onStart: (suggestion: TaskSuggestion, mode: TaskSuggestionStartMode) => void;
  onStartFactoryTask?: (suggestion: TaskSuggestion) => void;
  /** Jira connected: the row also files the task as a Jira work item. */
  onCreateJira: (suggestion: TaskSuggestion) => void;
  onCopy: (suggestion: TaskSuggestion) => void;
  onDismiss: (suggestion: TaskSuggestion) => void;
};

/** One followup item rendered by the Factory main page's always-expanded arrow-navigated Followups section. */
export type ExpandedFollowupItem = {
  id: string;
  title: string;
  problem: string;
  fix?: string;
  cwd?: string;
  group?: string;
  laneId?: string;
  laneTitle?: string;
  severity?: string;
  files?: readonly string[];
  status?: "open" | "promoted" | "dismissed";
};

export type ExpandedFollowupNavigatorProps = {
  items: readonly ExpandedFollowupItem[];
  index: number;
  pendingId: string;
  copiedId: string;
  jiraConfigured: boolean;
  onIndex: (index: number) => void;
  onStartFactoryTask: (item: ExpandedFollowupItem) => void;
  onCreateJira?: (item: ExpandedFollowupItem) => void;
  onCopy: (item: ExpandedFollowupItem) => void;
  onDismiss: (item: ExpandedFollowupItem) => void;
  onOpenLane?: (laneId: string) => void;
};

const playIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 4 13 8-13 8Z"></path></svg>`;
/** Exact same Software Factory icon used in the primary sidebar (`src/views/shell.ts`). */
const factoryLaneIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="6" rx="1" /><rect x="3" y="15" width="7" height="6" rx="1" /><rect x="14" y="9" width="7" height="6" rx="1" /><path d="M10 6h2a2 2 0 0 1 2 2v1" /><path d="M10 18h2a2 2 0 0 0 2-2v-1" /></svg>`;
const chevronLeftIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>`;
const chevronRightIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>`;

/** The opened row: where the work would run, the problem and fix, and the filing and start actions. */
function renderBody(props: TaskSuggestionCardProps, suggestion: TaskSuggestion) {
  const busy = props.pendingId === suggestion.id;
  // The controller answers one request at a time and drops the next, so every row's mutating control
  // waits for the request in flight; Copy stays live because it is local.
  const held = props.pendingId !== "";
  const copied = props.copiedId === suggestion.id;
  return html`<div class="chat-suggestion__body">
    <div class="chat-suggestion__full-title">${suggestion.title}</div>
    <div class="chat-suggestion__meta">
      <code class="chat-suggestion__path" title=${suggestion.cwd}>${suggestion.cwd}</code>
      <span class="chat-suggestion__tools">
        <button type="button" class="task-suggestion__header-action" aria-label=${copied ? "Copied task" : "Copy task"} data-hui-tooltip=${copied ? "Copied" : "Copy problem and fix"} @click=${() => props.onCopy(suggestion)}>${copied ? icons.check : icons.copy}</button>
        <button type="button" class="task-suggestion__header-action" aria-label="Dismiss suggestion" data-hui-tooltip="Dismiss suggestion" ?disabled=${held} @click=${() => props.onDismiss(suggestion)}>${icons.close}</button>
      </span>
    </div>
    <div class="chat-suggestion__field">
      <h4 class="task-suggestion__section">Problem</h4>
      <div class="chat-text">${renderMarkdown(suggestion.problem)}</div>
    </div>
    <div class="chat-suggestion__field">
      <h4 class="task-suggestion__section">Proposed fix</h4>
      ${suggestion.fix
        ? html`<div class="chat-text">${renderMarkdown(suggestion.fix)}</div>`
        : html`<p class="task-suggestion__unknown">Not known yet.</p>`}
    </div>
    <div class="task-suggestion__actions">
      ${props.jiraConfigured ? html`<button type="button" class="task-suggestion__start task-suggestion__jira" ?disabled=${held} @click=${() => props.onCreateJira(suggestion)}>
        <span class="task-suggestion__jira-icon" aria-hidden="true">${brandIcons.jira}</span>Create Jira task
      </button>` : nothing}
      ${props.factoryEnabled && props.onStartFactoryTask ? html`<button type="button" class="task-suggestion__start task-suggestion__factory" data-testid="suggestion-start-factory" ?disabled=${held} @click=${() => props.onStartFactoryTask?.(suggestion)}>
        <span class="task-suggestion__factory-icon" aria-hidden="true">${factoryLaneIcon}</span>Start Factory task
      </button>` : nothing}
      <span class="task-suggestion__start-group">
        <button type="button" class="task-suggestion__start task-suggestion__start--primary task-suggestion__start--run" ?disabled=${held} @click=${() => props.onStart(suggestion, "session")}>
          ${busy ? html`<span class="hui-orbit" aria-hidden="true"><i></i><i></i><i></i></span>Starting…` : html`${playIcon}Start in a new session`}
        </button>
        <hui-menu class="session-menu task-suggestion__start-menu" placement="top-end" distance="4" @wa-select=${(event: CustomEvent<{ item: HTMLElement }>) => {
          const mode = event.detail.item.getAttribute("value");
          // Act after Web Awesome restores trigger focus, as the pane menu does.
          if (mode === "worktree" || mode === "current" || mode === "session") queueMicrotask(() => props.onStart(suggestion, mode));
        }}>
          <button slot="trigger" type="button" class="task-suggestion__start task-suggestion__start--options" aria-label="More start options" data-hui-tooltip="More start options" ?disabled=${held}>${icons.chevronDown}</button>
          <hui-menu-item value="session" class="session-menu__item"><span class="session-menu__text">Start in a new session</span></hui-menu-item>
          <hui-menu-item value="worktree" class="session-menu__item"><span class="session-menu__text">Start in a new worktree</span></hui-menu-item>
          <hui-menu-item value="current" class="session-menu__item"><span class="session-menu__text">Start in this session</span></hui-menu-item>
        </hui-menu>
      </span>
    </div>
  </div>`;
}

function renderSuggestion(props: TaskSuggestionCardProps, suggestion: TaskSuggestion) {
  const open = props.expanded.has(`suggestion:${suggestion.id}`);
  return html`<details class="chat-suggestion" data-suggestion-id=${suggestion.id} data-testid="suggested-task" .open=${open}
    @toggle=${(event: Event) => {
      const next = (event.currentTarget as HTMLDetailsElement).open;
      if (next !== open) props.onToggle(suggestion, next);
    }}>
    <summary class="chat-suggestion__row">
      <span class="chat-suggestion__mark" aria-hidden="true">${huiIcons.flag}</span>
      <span class="chat-suggestion__label">Suggested task</span>
      <strong class="chat-suggestion__title">${suggestion.title}</strong>
      <span class="chat-suggestion__chevron" aria-hidden="true">${icons.chevronDown}</span>
    </summary>
    ${open ? renderBody(props, suggestion) : nothing}
  </details>`;
}

export function renderTaskSuggestions(props: TaskSuggestionCardProps) {
  const { suggestions } = props;
  if (!suggestions.length) return nothing;
  // The snapshot lists the newest first; rows read oldest first, so a new one
  // lands at the end of the transcript, nearest the composer.
  return html`${[...suggestions].reverse().map((suggestion) => renderSuggestion(props, suggestion))}`;
}

/**
 * Always-expanded, non-collapsible followup card with arrow navigation (`← 1 / N →`), sharing the session followup
 * visual anatomy (Problem, Proposed fix, Copy, Dismiss, optional Jira, and "Start Factory task").
 *
 * A follow-up the operator already settled (the one they just dismissed, kept in its slot by the Factory page) is drawn
 * exactly as it was, dimmed by its `data-status`, its eyebrow reading `Dismissed` in place of `Follow-up`: only the
 * mutating controls rest. The card keeps its height and its place, so dismissing it moves nothing the operator sees.
 */
export function renderExpandedFollowupNavigator(props: ExpandedFollowupNavigatorProps): TemplateResult {
  const total = props.items.length;
  if (total === 0) {
    return html`<div class="factory-followup-card factory-followup-card--empty" data-testid="factory-followups-empty">
      <p class="factory-empty">No open follow-ups. Suggestions raised by lanes or sessions will appear here.</p>
    </div>`;
  }
  const safeIndex = Math.max(0, Math.min(props.index, total - 1));
  const item = props.items[safeIndex]!;
  const held = props.pendingId !== "";
  const busy = props.pendingId === item.id;
  /** A follow-up the card holds after the operator settled it (`dismissed`): it stays where it was, dimmed. */
  const settled = item.status === "dismissed" ? item.status : undefined;
  /** Moving a settled follow-up on is the operator's to do from the arrows or a fresh read, so its controls rest. */
  const rested = held || settled !== undefined;
  const copied = props.copiedId === item.id;
  const hasPrev = total > 1;
  const hasNext = total > 1;
  const go = (delta: number) => props.onIndex((safeIndex + delta + total) % total);

  // Extract inline "Fix:" from legacy problem text when structured `fix` is absent.
  let problemText = item.problem;
  let fixText = item.fix?.trim() ?? "";
  if (!fixText) {
    const marker = /\n\nFix:\s*([\s\S]+)$/u.exec(problemText);
    if (marker) {
      fixText = marker[1]!.trim();
      problemText = problemText.slice(0, marker.index).trim();
    }
  }

  return html`<article class="chat-suggestion factory-followup-card" data-testid="factory-followup" data-followup-id=${item.id}
    data-status=${item.status ?? "open"} data-busy=${String(busy)}
    @keydown=${(event: KeyboardEvent) => {
      if (total <= 1) return;
      if (event.key === "ArrowLeft") { event.preventDefault(); go(-1); }
      else if (event.key === "ArrowRight") { event.preventDefault(); go(1); }
    }}>
    <header class="factory-followup-card__head">
      <div class="factory-followup-card__eyebrow">
        <span class="chat-suggestion__mark" aria-hidden="true">${huiIcons.flag}</span>
        <span class="chat-suggestion__label">${settled ? followupStatusLabel(settled) : "Follow-up"}</span>
        ${item.severity ? html`<span class="factory-followup-card__severity" data-severity=${item.severity}>${item.severity}</span>` : nothing}
        ${item.laneId && props.onOpenLane
          ? html`<button type="button" class="factory-followup-card__lane" @click=${() => props.onOpenLane?.(item.laneId!)}>${item.laneTitle ?? item.laneId}</button>`
          : nothing}
      </div>
      <div class="factory-followup-card__nav">
        <span class="factory-followup-card__pos" data-testid="factory-followup-position">${safeIndex + 1} / ${total}</span>
        <button type="button" class="task-suggestion__header-action" data-testid="factory-followup-prev"
          aria-label="Previous follow-up" data-hui-tooltip="Previous follow-up" ?disabled=${!hasPrev}
          @click=${() => go(-1)}>${chevronLeftIcon}</button>
        <button type="button" class="task-suggestion__header-action" data-testid="factory-followup-next"
          aria-label="Next follow-up" data-hui-tooltip="Next follow-up" ?disabled=${!hasNext}
          @click=${() => go(1)}>${chevronRightIcon}</button>
        <button type="button" class="task-suggestion__header-action" aria-label=${copied ? "Copied follow-up" : "Copy follow-up"}
          data-hui-tooltip=${copied ? "Copied" : "Copy problem and fix"} @click=${() => props.onCopy(item)}>${copied ? icons.check : icons.copy}</button>
        <button type="button" class="task-suggestion__header-action" data-testid="factory-followup-dismiss"
          aria-label="Dismiss follow-up" data-hui-tooltip="Dismiss follow-up" ?disabled=${rested}
          @click=${() => props.onDismiss(item)}>${icons.close}</button>
      </div>
    </header>
    <div class="chat-suggestion__body factory-followup-card__body">
      <div class="chat-suggestion__full-title">${item.title}</div>
      ${item.cwd || (item.files && item.files.length > 0) ? html`<div class="chat-suggestion__meta">
        ${item.cwd ? html`<code class="chat-suggestion__path" data-hui-tooltip=${item.cwd}>${item.cwd}</code>` : nothing}
        ${item.files && item.files.length > 0
          ? html`<span class="factory-followup-card__files">${item.files.slice(0, 6).join(", ")}${item.files.length > 6 ? ` +${item.files.length - 6}` : ""}</span>`
          : nothing}
      </div>` : nothing}
      <div class="chat-suggestion__field">
        <h4 class="task-suggestion__section">Problem</h4>
        <div class="chat-text">${renderMarkdown(problemText)}</div>
      </div>
      <div class="chat-suggestion__field">
        <h4 class="task-suggestion__section">Proposed fix</h4>
        ${fixText
          ? html`<div class="chat-text">${renderMarkdown(fixText)}</div>`
          : html`<p class="task-suggestion__unknown">Not known yet.</p>`}
      </div>
      <div class="task-suggestion__actions">
        ${props.jiraConfigured && props.onCreateJira ? html`<button type="button" class="task-suggestion__start task-suggestion__jira" ?disabled=${rested} @click=${() => props.onCreateJira?.(item)}>
          <span class="task-suggestion__jira-icon" aria-hidden="true">${brandIcons.jira}</span>Create Jira task
        </button>` : nothing}
        <button type="button" class="btn btn--sm factory-followup-card__start-btn"
          data-testid="factory-followup-start-factory" ?disabled=${rested} @click=${() => props.onStartFactoryTask(item)}>
          ${busy ? html`<span class="hui-orbit" aria-hidden="true"><i></i><i></i><i></i></span>Starting…` : html`<span class="task-suggestion__factory-icon" aria-hidden="true">${factoryLaneIcon}</span><span>Start Factory task</span>`}
        </button>
      </div>
    </div>
  </article>`;
}
