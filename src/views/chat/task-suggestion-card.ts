/** Suggested tasks as folded rows at the live edge of the transcript: one
 * disclosure per `suggest_task`, oldest first, expanded in place. HUI rows
 * describe a problem and, when known, a proposed fix instead of an instruction
 * prompt. Actions: start it (a new session by default, or a worktree or this
 * session from the menu), file it as a Jira work item when Jira is connected,
 * copy or dismiss. Start is the row's one action when there is no Jira, so it
 * keeps the primary slot and the filing button sits beside it as the secondary
 * one. A folded row draws no problem or fix, and only
 * an opened row renders their Markdown. Its summary line ellipsizes the title,
 * so the opened body repeats it whole. One request at a time: while one is in
 * flight every row's mutating control is disabled, and Copy alone stays live. */
import { html, nothing } from "lit";
import { brandIcons } from "../../lib/brand-icons.ts";
import { FINDING_SEVERITY_LABEL, findingSeverity } from "../../lib/chat/findings.ts";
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
  onToggle: (suggestion: TaskSuggestion, expanded: boolean) => void;
  onStart: (suggestion: TaskSuggestion, mode: TaskSuggestionStartMode) => void;
  /** Jira connected: the row also files the task as a Jira work item.
   * Otherwise Start is the only action the row offers. */
  onCreateJira: (suggestion: TaskSuggestion) => void;
  onCopy: (suggestion: TaskSuggestion) => void;
  onDismiss: (suggestion: TaskSuggestion) => void;
};

const playIcon = html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 4 13 8-13 8Z"></path></svg>`;

/** The opened row: where the work would run, the problem and fix, and the
 * filing and start actions. */
function renderBody(props: TaskSuggestionCardProps, suggestion: TaskSuggestion) {
  const busy = props.pendingId === suggestion.id;
  // The controller answers one request at a time and drops the next, so every row's mutating control
  // waits for the request in flight; Copy stays live because it is local.
  const held = props.pendingId !== "";
  const copied = props.copiedId === suggestion.id;
  const severity = findingSeverity(suggestion.severity);
  const location = suggestion.location?.trim();
  return html`<div class="chat-suggestion__body">
    <div class="chat-suggestion__full-title">${suggestion.title}</div>
    <div class="chat-suggestion__meta">
      <code class="chat-suggestion__path" title=${suggestion.cwd}>${suggestion.cwd}</code>
      <span class="chat-suggestion__meta-tags">
        <span class="chat-suggestion__severity" data-severity=${severity}>${FINDING_SEVERITY_LABEL[severity]}</span>
        ${location ? html`<code class="chat-suggestion__location">${location}</code>` : nothing}
      </span>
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
    <summary class="chat-suggestion__row" data-testid="suggestion-summary">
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
