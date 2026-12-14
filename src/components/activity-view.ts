/**
 * `<hui-activity-view>`: the Activity inspector for any agent or bot session, hosted in the Work pane (`views/work/activity.ts`)
 * and in a bot's side panel (`views/bots.ts`). Combines three live views behind `<hui-tabs>`: Live Agent & Bot Tree,
 * Run Trace Waterfall and Living Context Map. State arrives from `lib/session/activity-store.ts`.
 */
import { html, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { HuiElement } from "../lit/hui-element.ts";
import { buildSessionTrace, type TraceSpan, type TraceTurn } from "../lib/agent-trace.ts";
import { formatCompactDuration, sessionAgentTree } from "../lib/agent-tree.ts";
import { compactTokens, contextBreakdown, type ContextBreakdownRow } from "../lib/context-breakdown.ts";
import { activityGlobalState, activitySessionState, subscribeActivity } from "../lib/session/activity-store.ts";
import { loadViewAssets } from "../lib/view-assets.ts";
import "./agent-tree.ts";
import "./ui-sdk/tabs.ts";
import type { HuiTab } from "./ui-sdk/tabs.ts";

loadViewAssets(() => import("../styles/agent-activity.css"));

export type ActivitySubTab = "tree" | "trace" | "context";

function formatUsd(usd: number | null | undefined): string {
  if (usd === null || usd === undefined) return "";
  if (usd > 0 && usd < 0.001) return "<$0.001";
  return usd < 0.1 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(2)}`;
}

@customElement("hui-activity-view")
export class HuiActivityView extends HuiElement {
  @property() sessionId = "";
  @property({ type: Boolean }) compact = false;
  @state() private tab: ActivitySubTab = "tree";
  @state() private selectedTurn = -1;
  @state() private selectedSpanId = "";
  @state() private selectedContextId = "";
  #stop: (() => void) | undefined;

  override connectedCallback() {
    super.connectedCallback();
    this.#stop = subscribeActivity(() => this.requestUpdate());
  }

  override disconnectedCallback() {
    this.#stop?.();
    this.#stop = undefined;
    super.disconnectedCallback();
  }

  private tabs(treeCount: number, turnCount: number, percent: number | null | undefined): readonly HuiTab[] {
    const mk = (value: ActivitySubTab, label: string, count?: string): HuiTab => ({
      value,
      label: html`${label}${count ? html`<span class="agent-activity__tab-count">${count}</span>` : nothing}`,
      boxClass: `agent-activity__tab ${this.tab === value ? "agent-activity__tab--active" : ""}`,
      buttonClass: "agent-activity__tab-btn",
    });
    return [
      mk("tree", "Tree", treeCount > 1 ? String(treeCount) : undefined),
      mk("trace", "Trace", turnCount > 0 ? String(turnCount) : undefined),
      mk("context", "Context", percent !== null && percent !== undefined ? `${Math.round(percent)}%` : undefined),
    ];
  }

  private renderTree(root: ReturnType<typeof sessionAgentTree>, onOpenSession?: (id: string) => void) {
    if (!root) {
      return html`<p class="agent-activity__empty" data-testid="activity-tree-empty">Session hierarchy is loading.</p>`;
    }
    const { rollup } = root;
    return html`
      <div class="agent-activity__summary" data-testid="activity-tree-summary">
        <span><strong>${rollup.total}</strong> ${rollup.total === 1 ? "agent" : "agents"} in tree</span>
        <span>${rollup.active ? `${rollup.active} active` : "Idle"}${rollup.waiting ? ` · ${rollup.waiting} waiting` : ""}${rollup.failed ? ` · ${rollup.failed} failed` : ""}</span>
      </div>
      <hui-agent-tree
        .roots=${[root]}
        .activeSessionId=${this.sessionId}
        .now=${Date.now()}
        .onOpenSession=${onOpenSession}
      ></hui-agent-tree>`;
  }

  private renderSpanDetail(span: TraceSpan, onOpenSession?: (id: string) => void) {
    const cost = formatUsd(span.costUsd);
    return html`<div class="agent-trace__detail" data-testid="activity-trace-detail">
      <div class="agent-trace__detail-head">
        <strong>${span.label}</strong>
        <span class="agent-trace__detail-meta">
          ${span.timed ? html`<span>${formatCompactDuration(span.durationMs)}</span>` : nothing}
          ${span.tokens ? html`<span>${compactTokens(span.tokens)} tok</span>` : nothing}
          ${cost ? html`<span>${cost}</span>` : nothing}
          ${span.failed ? html`<span>failed</span>` : nothing}
          ${span.running ? html`<span>running</span>` : nothing}
        </span>
      </div>
      ${span.detail ? html`<p class="agent-trace__detail-preview">${span.detail}</p>` : nothing}
      ${span.sessionId && onOpenSession
        ? html`<div><button type="button" class="btn btn--sm btn--ghost" @click=${() => onOpenSession(span.sessionId!)}>Open subagent</button></div>`
        : nothing}
    </div>`;
  }

  private renderTrace(turns: readonly TraceTurn[], onOpenSession?: (id: string) => void) {
    if (!turns.length) {
      return html`<p class="agent-activity__empty" data-testid="activity-trace-empty">No turns recorded yet. Tool calls, reasoning steps and subagent runs appear here as a timeline.</p>`;
    }
    const idx = this.selectedTurn >= 0 && this.selectedTurn < turns.length ? this.selectedTurn : turns.length - 1;
    const turn = turns[idx]!;
    const selectedSpan = turn.spans.find((s) => s.id === this.selectedSpanId) ?? turn.spans.find((s) => s.slowest) ?? turn.spans[0];
    const cost = formatUsd(turn.totalCostUsd);

    return html`<div class="agent-trace" data-testid="activity-trace">
      ${turns.length > 1 ? html`<div class="agent-trace__turns">${turns.map((item, i) => html`
        <button type="button" class="agent-trace__turn-btn" aria-pressed=${String(i === idx)}
          @click=${() => { this.selectedTurn = i; this.selectedSpanId = ""; }}>#${item.index} ${item.prompt}</button>
      `)}</div>` : nothing}
      <div class="agent-activity__summary" data-testid="activity-trace-summary">
        <span><strong>Turn #${turn.index}</strong> · ${turn.spans.length} ${turn.spans.length === 1 ? "step" : "steps"}</span>
        <span>${turn.hasLiveTimings ? formatCompactDuration(turn.totalDurationMs) : "Reopened"}${turn.totalTokens ? ` · ${compactTokens(turn.totalTokens)} tok` : ""}${turn.cacheHitPercent !== null ? ` · ${turn.cacheHitPercent}% cached` : ""}${cost ? ` · ${cost}` : ""}</span>
      </div>
      <ul class="agent-trace__rows">${turn.spans.map((span) => html`<li>
        <button type="button" class="agent-trace__row ${selectedSpan?.id === span.id ? "agent-trace__row--selected" : ""}"
          data-testid="activity-trace-span"
          @click=${() => { this.selectedSpanId = span.id; }}>
          <span class="agent-trace__label">
            <span class="agent-trace__label-text">${span.label}</span>
            ${span.slowest ? html`<span class="agent-trace__slow">slow</span>` : nothing}
          </span>
          <span class="agent-trace__track" aria-hidden="true">
            <span class="agent-trace__bar agent-trace__bar--${span.kind} ${span.failed ? "agent-trace__bar--failed" : ""}"
              style=${`left: ${span.offsetPercent.toFixed(1)}%; width: ${span.widthPercent.toFixed(1)}%`}></span>
          </span>
          <span class="agent-trace__dur">${span.timed ? formatCompactDuration(span.durationMs) : span.tokens ? compactTokens(span.tokens) : "—"}</span>
        </button>
      </li>`)}</ul>
      ${!turn.hasLiveTimings ? html`<p class="agent-trace__note">Live step timings reset after a gateway restart; token and cost totals are preserved.</p>` : nothing}
      ${selectedSpan ? this.renderSpanDetail(selectedSpan, onOpenSession) : nothing}
    </div>`;
  }

  private renderContext(session: ReturnType<typeof activitySessionState>) {
    const usage = session?.usage;
    if (!usage) {
      return html`<p class="agent-activity__empty" data-testid="activity-context-empty">Context usage has not been reported for this session yet.</p>`;
    }
    const total = usage.contextTokens ?? 0;
    const windowSize = usage.contextWindow;
    const remaining = Math.max(0, windowSize - total);
    const rows: ContextBreakdownRow[] = contextBreakdown(usage.breakdown ?? [], total, windowSize);
    const activeId = rows.some((r) => r.id === this.selectedContextId) ? this.selectedContextId : rows[0]?.id ?? "";

    return html`<div class="agent-context" data-testid="activity-context">
      <div class="agent-activity__summary" data-testid="activity-context-summary">
        <span><strong>${usage.contextTokens === null ? "Unavailable" : `${compactTokens(total)} / ${compactTokens(windowSize)}`}</strong></span>
        <span>${usage.percent === null ? "Occupancy unavailable" : `${Math.round(usage.percent)}% used · ${compactTokens(remaining)} free`}</span>
      </div>
      ${rows.length ? html`
        <div class="agent-context__bar" data-testid="activity-context-bar">
          ${rows.map((row) => html`<button type="button"
            class="agent-context__seg agent-context__seg--${row.id} ${activeId === row.id ? "agent-context__seg--selected" : ""}"
            style=${`flex-grow: ${row.tokens}`}
            @click=${() => { this.selectedContextId = row.id; }}>${row.percent >= 14 ? `${row.label} ${Math.round(row.percent)}%` : ""}</button>`)}
          ${remaining > 0 ? html`<span class="agent-context__seg agent-context__seg--remaining" style=${`flex-grow: ${remaining}`}></span>` : nothing}
        </div>
        <ul class="agent-context__list">${rows.map((row) => html`<li>
          <button type="button" class="agent-context__row agent-context__row--${row.id} ${activeId === row.id ? "agent-context__row--selected" : ""}"
            data-testid="activity-context-row"
            @click=${() => { this.selectedContextId = row.id; }}>
            <span class="agent-context__dot" aria-hidden="true"></span>
            <span class="agent-context__label">${row.label}</span>
            ${row.detail ? html`<span class="agent-context__detail">${row.detail}</span>` : nothing}
            <span class="agent-context__val">${compactTokens(row.tokens)}</span>
            <span class="agent-context__pct">${Math.round(row.percent)}%</span>
          </button>
        </li>`)}
        ${remaining > 0 ? html`<li class="agent-context__row agent-context__row--static">
          <span class="agent-context__dot" aria-hidden="true"></span>
          <span class="agent-context__label">Free headroom</span>
          <span class="agent-context__val">${compactTokens(remaining)}</span>
          <span class="agent-context__pct">${Math.round((remaining / Math.max(total, windowSize)) * 100)}%</span>
        </li>` : nothing}
        </ul>
      ` : html`<p class="agent-activity__empty">Category breakdown is not available for this runtime.</p>`}
      <div class="agent-context__actions">
        <span class="agent-trace__note">Category breakdown is estimated</span>
        ${session?.compactable && session.onCompact
          ? html`<button type="button" class="btn btn--sm btn--ghost" @click=${() => session.onCompact?.()}>Compact now</button>`
          : nothing}
      </div>
    </div>`;
  }

  override render() {
    const global = activityGlobalState();
    const session = activitySessionState(this.sessionId);
    const root = sessionAgentTree(global.groups, this.sessionId, global.board);
    const trace = buildSessionTrace(session?.transcript ?? [], session?.subagents ?? []);

    return html`<div class="agent-activity ${this.compact ? "agent-activity--compact" : ""}" data-testid="agent-activity-view">
      <hui-tabs class="agent-activity__tabs" aria-label="Activity views" .value=${this.tab}
        .tabs=${this.tabs(root?.rollup.total ?? 0, trace.turns.length, session?.usage?.percent)}
        @hui-tab-select=${(event: CustomEvent<{ value: string }>) => {
          const next = event.detail.value;
          if (next === "tree" || next === "trace" || next === "context") this.tab = next;
        }}></hui-tabs>
      <div class="agent-activity__body">
        ${this.tab === "tree"
          ? this.renderTree(root, global.onOpenSession)
          : this.tab === "trace"
            ? this.renderTrace(trace.turns, global.onOpenSession)
            : this.renderContext(session)}
      </div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap { "hui-activity-view": HuiActivityView }
}
