/**
 * The composer's rewrite action: `renderRewriteDraftButton` draws the button that hands the draft the operator is still
 * writing to the utility model, with its busy indicator and the polite line a screen reader hears; `renderRewriteNotice`
 * draws the two cards the composer shows afterwards — the Undo of a rewrite that landed, and the Retry of one that
 * failed. It draws the state it is handed and calls the handlers it is given: the composer controller owns the request,
 * the guard on a draft that moved while the model worked, and the exact bytes Undo puts back.
 */
import { html, nothing } from "lit";
import { icons } from "../lib/icons.ts";

/** What the composer's rewrite is doing; the gateway's own sentence is kept verbatim in `error`. */
export type PromptRewriteProps = {
  phase: "idle" | "running" | "applied" | "failed";
  error?: string;
};

/** What the rewrite's cards call: the composer controller's own handlers. */
export type PromptRewriteHandlers = {
  onUndo: () => void;
  onRetry: () => void;
};

/** The button's one name, for its accessible label and the tooltip on its wrapper (a disabled button takes no pointer
 * events, so the wrapper carries the hint). */
const REWRITE_LABEL = "Rewrite this prompt with the utility model";
/** Said while the utility model works, in a live region that is always drawn, so its first change is announced. */
const REWRITE_BUSY = "Rewriting your prompt…";

const orbit = html`<span class="hui-orbit" aria-hidden="true" data-testid="rewrite-orbit"><i></i><i></i><i></i></span>`;

/**
 * The rewrite button in a composer's action row, beside the microphone's own button and its size. A composer holding no
 * text draws nothing at all: there is no draft to rewrite. It rests disabled while it works, while a send or a start
 * owns the composer and while the chat is still booting; the element stays there, so the row never changes shape.
 */
export function renderRewriteDraftButton(
  state: PromptRewriteProps | undefined,
  options: {
    /** The composer's draft has something in it: `props.draft` does not trim to empty. */
    hasDraft: boolean;
    /** A send, a session start or a booting conversation owns the composer, so the button rests. */
    locked?: boolean;
    /** Asks the controller to rewrite the draft; absent where nothing is wired. */
    onRewrite?: () => void;
  },
) {
  if (!state || !options.hasDraft) return nothing;
  const running = state.phase === "running";
  const disabled = running || Boolean(options.locked);
  return html`<span class="agent-chat__rewrite" data-hui-tooltip=${REWRITE_LABEL}>
    <button type="button" class="agent-chat__input-btn agent-chat__input-btn--rewrite"
      data-testid="rewrite-draft-button" data-state=${state.phase}
      aria-label=${REWRITE_LABEL} aria-disabled=${disabled ? "true" : "false"} aria-busy=${running ? "true" : "false"}
      ?disabled=${disabled} @click=${() => options.onRewrite?.()}>
      ${running ? orbit : icons.edit}
    </button>
    <span class="sr-only" role="status" aria-live="polite">${running ? REWRITE_BUSY : ""}</span>
  </span>`;
}

/**
 * The rewrite's outcome, among the composer's other neighbour cards: `applied` offers the Undo that puts the exact
 * text it replaced back, and `failed` repeats the gateway's sentence — the one that says to choose a utility model —
 * beside a Retry that asks again from whatever the draft holds now. Nothing is drawn while it is idle or working.
 */
export function renderRewriteNotice(state: PromptRewriteProps | undefined, handlers: PromptRewriteHandlers) {
  if (state?.phase === "applied") {
    return html`<div class="chat-composer-neighbor-card chat-composer-neighbor-card--info chat-composer-rewrite-notice"
      role="status" data-testid="rewrite-notice" data-state="applied">
      <span class="chat-composer-neighbor-card__icon" aria-hidden="true">${icons.edit}</span>
      <span class="chat-composer-neighbor-card__copy"><strong>Prompt rewritten</strong></span>
      <span class="chat-composer-neighbor-card__actions">
        <button type="button" class="btn btn--sm chat-composer-rewrite-notice__action" @click=${() => handlers.onUndo()}>Undo</button>
      </span>
    </div>`;
  }
  if (state?.phase === "failed") {
    return html`<div class="chat-composer-neighbor-card chat-composer-neighbor-card--danger chat-composer-rewrite-notice"
      role="alert" data-testid="rewrite-notice" data-state="failed">
      <span class="chat-composer-neighbor-card__icon" aria-hidden="true">${icons.alertTriangle}</span>
      <span class="chat-composer-neighbor-card__copy"><span>${state.error ?? "The rewrite failed."}</span></span>
      <span class="chat-composer-neighbor-card__actions">
        <button type="button" class="btn btn--sm chat-composer-rewrite-notice__action" @click=${() => handlers.onRetry()}>Retry</button>
      </span>
    </div>`;
  }
  return nothing;
}
