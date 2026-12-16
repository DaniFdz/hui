/**
 * `<hui-activity-view>`: the Activity inspector for any agent or bot session, hosted in the Work pane (`views/work/activity.ts`)
 * and in a bot's side panel (`views/bots.ts`). Renders four affectUI-inspired surfaces behind `<hui-tabs>`:
 * spatial Live Agent & Bot Tree (the focused conversation's own branch, live work first, finished branches behind a
 * `Show N finished` toggle), Trace Waterfall (KPI strip + time-axis ruler + bordered bars), 2D squarified Context Map
 * (gliding pastel tiles + hatched Free headroom) and the Agent Time Split card. State arrives from
 * `lib/session/activity-store.ts`; the Time split is read from `GET /__hui/sessions/:id/time-split` when opened.
 */
import { html, nothing, type PropertyValues } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { HuiElement } from "../lit/hui-element.ts";
import { buildSessionTrace, type SessionTrace, type TraceInputEntry, type TraceSpan, type TraceSpanKind, type TraceTurn } from "../lib/agent-trace.ts";
import { formatActivityTimeSplitDuration } from "../lib/agent-time-split.ts";
import { formatCompactDuration, pruneFocusedTree, sessionAgentTree, type AgentTreeNode } from "../lib/agent-tree.ts";
import { compactTokens, contextBreakdown } from "../lib/context-breakdown.ts";
import { activityGlobalState, activitySessionState, subscribeActivity } from "../lib/session/activity-store.ts";
import { loadSessionTimeSplit, type SessionTimeSplit } from "../api/sessions.ts";
import { buildContextTiles, type ContextMapTile } from "../lib/treemap.ts";
import { loadViewAssets } from "../lib/view-assets.ts";
import type { CoordinationSnapshot } from "../api/schema/coordination.ts";
import type { SubagentTaskView } from "../api/schema/session-events.ts";
import type { SessionGroup } from "../api/schema/sessions.ts";
import "./agent-time-split.ts";
import "./agent-tree.ts";
import "./ui-sdk/tabs.ts";
import type { HuiTab } from "./ui-sdk/tabs.ts";

loadViewAssets(() => import("../styles/agent-activity.css"));

export type ActivitySubTab = "tree" | "trace" | "context" | "time";

const sparkleIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2 14.4 9.6 22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4Z" /></svg>`;
const gridIcon = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></svg>`;
const wrenchIcon = html`<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" /></svg>`;
const subIcon = html`<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3" /></svg>`;
const compactIcon = html`<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 8 4-4 4 4M7 4v16M21 16l-4 4-4-4M17 20V4" /></svg>`;

function formatUsd(usd: number | null | undefined): string {
  if (usd === null || usd === undefined) return "—";
  if (usd === 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

function spanIcon(kind: TraceSpanKind) {
  if (kind === "tool") return wrenchIcon;
  if (kind === "subagent") return subIcon;
  if (kind === "compaction") return compactIcon;
  return sparkleIcon;
}

function axisLabels(totalMs: number, timed: boolean): readonly string[] {
  if (!timed || totalMs <= 0) return ["Start", "", "Mid", "", "End"];
  return [0, 0.25, 0.5, 0.75, 1].map((frac) => frac === 0 ? "0s" : formatCompactDuration(totalMs * frac));
}

@customElement("hui-activity-view")
export class HuiActivityView extends HuiElement {
  @property() sessionId = "";
  @property({ type: Boolean, reflect: true }) compact = false;
  @property({ type: Boolean }) visible = true;
  @state() private tab: ActivitySubTab = "tree";
  /** Finished branches of the focused lineage are folded behind `Show N finished` until the operator opens them. */
  @state() private showFinished = false;
  @state() private selectedTurn = -1;
  @state() private selectedSpanId = "";
  @state() private selectedTileId = "";
  #stop: (() => void) | undefined;
  #subscribedFor = "";
  #time: { sessionId: string; loading: boolean; data?: SessionTimeSplit; error?: string; request: number; statusKey: string } | undefined;
  #queuedTimeLoad = false;
  #treeCache: { groups: readonly SessionGroup[]; sessionId: string; board: CoordinationSnapshot | undefined; root: AgentTreeNode | undefined } | undefined;
  #traceCache: { transcript: readonly TraceInputEntry[]; subagents: readonly SubagentTaskView[]; trace: SessionTrace } | undefined;

  #resubscribe(): void {
    this.#stop?.();
    this.#subscribedFor = this.sessionId;
    this.#stop = subscribeActivity(() => {
      if (this.visible) this.requestUpdate();
    }, this.sessionId || undefined);
  }

  override connectedCallback() {
    super.connectedCallback();
    this.#resubscribe();
  }

  override disconnectedCallback() {
    this.#stop?.();
    this.#stop = undefined;
    this.#subscribedFor = "";
    this.#time = undefined;
    super.disconnectedCallback();
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("sessionId")) {
      if (this.isConnected && this.#subscribedFor !== this.sessionId) this.#resubscribe();
      this.showFinished = false;
      this.selectedTurn = -1;
      this.selectedSpanId = "";
      this.selectedTileId = "";
      this.#time = undefined;
    }
  }

  override updated() {
    if (!this.visible || this.tab !== "time") return;
    const sessionId = this.sessionId;
    if (!sessionId) return;
    const time = this.#time;
    if (!time || time.sessionId !== sessionId || (!time.loading && time.statusKey !== this.#sessionStatus())) this.#scheduleTimeLoad();
  }

  /** Reads the split after the update finishes, so the element does not schedule another update inside its own. */
  #scheduleTimeLoad(): void {
    if (this.#queuedTimeLoad) return;
    this.#queuedTimeLoad = true;
    queueMicrotask(() => {
      this.#queuedTimeLoad = false;
      if (!this.isConnected || !this.visible || this.tab !== "time" || !this.sessionId) return;
      const time = this.#time;
      if (!time || time.sessionId !== this.sessionId) this.#loadTime();
      else if (!time.loading && time.statusKey !== this.#sessionStatus()) this.#loadTime();
    });
  }

  #sessionStatus(): string {
    for (const group of activityGlobalState().groups) {
      const found = group.sessions.find((session) => session.id === this.sessionId);
      if (found) return found.status;
    }
    return "";
  }

  #loadTime(): void {
    const sessionId = this.sessionId;
    if (!sessionId) return;
    const previous = this.#time?.sessionId === sessionId ? this.#time : undefined;
    const request = (previous?.request ?? 0) + 1;
    const statusKey = this.#sessionStatus();
    this.#time = {
      sessionId, loading: true, error: "", request, statusKey,
      ...(previous?.data ? { data: previous.data } : {}),
    };
    this.requestUpdate();
    void loadSessionTimeSplit(sessionId).then((data) => {
      const held = this.#time;
      if (!held || held.request !== request || held.sessionId !== sessionId) return;
      this.#time = { sessionId, loading: false, data, error: "", request, statusKey };
      this.requestUpdate();
    }).catch((error: unknown) => {
      const held = this.#time;
      if (!held || held.request !== request || held.sessionId !== sessionId) return;
      this.#time = {
        ...held, loading: false,
        error: error instanceof Error ? error.message : "Could not read this session's time split.",
      };
      this.requestUpdate();
    });
  }

  #cachedTree(groups: readonly SessionGroup[], board: CoordinationSnapshot | undefined): AgentTreeNode | undefined {
    const cached = this.#treeCache;
    if (cached && cached.groups === groups && cached.sessionId === this.sessionId && cached.board === board) {
      return cached.root;
    }
    const root = sessionAgentTree(groups, this.sessionId, board);
    this.#treeCache = { groups, sessionId: this.sessionId, board, root };
    return root;
  }

  #cachedTrace(transcript: readonly TraceInputEntry[], subagents: readonly SubagentTaskView[]): SessionTrace {
    const cached = this.#traceCache;
    if (cached && cached.transcript === transcript && cached.subagents === subagents) {
      return cached.trace;
    }
    const trace = buildSessionTrace(transcript, subagents);
    this.#traceCache = { transcript, subagents, trace };
    return trace;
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
      mk("time", "Time"),
    ];
  }

  private renderTree(root: AgentTreeNode | undefined, hidden: number, onOpenSession?: (id: string) => void) {
    if (!root) {
      return html`<p class="agent-activity__empty" data-testid="activity-tree-empty">Session hierarchy is loading.</p>`;
    }
    const { rollup } = root;
    return html`<div class="av-surface">
      <header class="av-surface__head" data-testid="activity-tree-summary">
        <span class="av-surface__title"><span class="av-surface__icon">${sparkleIcon}</span><strong>Agents</strong></span>
        <span class="av-surface__stats">
          <span>${rollup.total} ${rollup.total === 1 ? "agent" : "agents"}</span>
          ${rollup.active ? html`<span class="av-pill av-pill--running">${rollup.active} running</span>` : nothing}
          ${rollup.waiting ? html`<span class="av-pill av-pill--warn">${rollup.waiting} waiting</span>` : nothing}
          ${rollup.failed ? html`<span class="av-pill av-pill--danger">${rollup.failed} failed</span>` : nothing}
          ${hidden > 0
            ? html`<button type="button" class="btn btn--sm btn--ghost" data-testid="activity-tree-finished"
                aria-expanded=${String(this.showFinished)}
                @click=${() => { this.showFinished = !this.showFinished; }}>${this.showFinished ? "Hide finished" : `Show ${hidden} finished`}</button>`
            : nothing}
        </span>
      </header>
      <hui-agent-tree
        .roots=${[root]}
        .activeSessionId=${this.sessionId}
        .now=${Date.now()}
        .onOpenSession=${onOpenSession}
      ></hui-agent-tree>
    </div>`;
  }

  private renderSpanDetail(span: TraceSpan, onOpenSession?: (id: string) => void) {
    return html`<div class="wf-detail" data-testid="activity-trace-detail">
      <div class="wf-detail__head">
        <strong>${span.label}</strong>
        <span class="wf-detail__meta">
          ${span.timed ? html`<span>${formatCompactDuration(span.durationMs)}</span>` : nothing}
          ${span.tokens ? html`<span>${compactTokens(span.tokens)} tok</span>` : nothing}
          ${span.costUsd !== undefined ? html`<span>${formatUsd(span.costUsd)}</span>` : nothing}
          ${span.failed ? html`<span class="av-pill av-pill--danger">Failed</span>` : nothing}
          ${span.running ? html`<span class="av-pill av-pill--running">Running</span>` : nothing}
        </span>
      </div>
      ${span.detail ? html`<p class="wf-detail__preview">${span.detail}</p>` : nothing}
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
    const isLive = turn.spans.some((s) => s.running);
    const ticks = axisLabels(turn.totalDurationMs, turn.hasLiveTimings);

    return html`<div class="av-surface wf-card" data-testid="activity-trace">
      <header class="av-surface__head">
        <span class="av-surface__title">
          <span class="av-surface__icon">${sparkleIcon}</span>
          <strong>Trace</strong>
          <span class="wf-card__prompt">${turn.prompt}</span>
        </span>
        <span class="av-pill ${isLive ? "av-pill--running" : "av-pill--done"}">${isLive ? "Live" : `Turn #${turn.index}`}</span>
      </header>

      ${turns.length > 1 ? html`<div class="wf-turns">${turns.map((item, i) => html`
        <button type="button" class="wf-turn-pill" aria-pressed=${String(i === idx)}
          @click=${() => { this.selectedTurn = i; this.selectedSpanId = ""; }}>#${item.index} ${item.prompt}</button>
      `)}</div>` : nothing}

      <dl class="wf-kpis" data-testid="activity-trace-summary">
        <div><dt>DURATION</dt><dd>${turn.hasLiveTimings ? formatCompactDuration(turn.totalDurationMs) : "—"}</dd></div>
        <div><dt>COST</dt><dd>${formatUsd(turn.totalCostUsd)}</dd></div>
        <div><dt>TOKENS</dt><dd>${turn.totalTokens ? compactTokens(turn.totalTokens) : "0"}</dd></div>
        <div><dt>LLM CALLS</dt><dd>${turn.llmCalls}</dd></div>
        <div><dt>TOOL CALLS</dt><dd>${turn.toolCalls}</dd></div>
        <div><dt>ERRORS</dt><dd class=${turn.errorCount > 0 ? "wf-kpi--err" : ""}>${turn.errorCount}</dd></div>
      </dl>

      <div class="wf-table">
        <div class="wf-axis">
          <span class="wf-axis__col">SPAN</span>
          <div class="wf-axis__ticks" aria-hidden="true">
            ${ticks.map((tick) => html`<span>${tick}</span>`)}
          </div>
        </div>
        <ul class="wf-rows">
          ${turn.spans.map((span) => {
            const inlineMeta = [
              span.timed ? formatCompactDuration(span.durationMs) : "",
              span.costUsd !== undefined && span.costUsd > 0 ? formatUsd(span.costUsd) : "",
            ].filter(Boolean).join(" · ") || (span.tokens ? `${compactTokens(span.tokens)} tok` : "");
            const placeRight = span.widthPercent < 52 && span.offsetPercent + span.widthPercent <= 70;
            const placeLeft = !placeRight && span.widthPercent < 52 && span.offsetPercent >= 26;
            const insideBar = !placeRight && !placeLeft;
            return html`<li>
              <button type="button" class="wf-row ${selectedSpan?.id === span.id ? "wf-row--selected" : ""}"
                data-testid="activity-trace-span"
                @click=${() => { this.selectedSpanId = span.id; }}>
                <span class="wf-row__name">
                  <span class="wf-row__icon wf-row__icon--${span.kind}" aria-hidden="true">${spanIcon(span.kind)}</span>
                  <span class="wf-row__label">${span.label}</span>
                  ${span.slowest ? html`<span class="wf-row__slow">slowest</span>` : nothing}
                </span>
                <span class="wf-row__lane">
                  <span class="wf-row__grid" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
                  <span class="wf-bar wf-bar--${span.kind} ${span.failed ? "wf-bar--failed" : ""} ${span.running ? "wf-bar--running" : ""}"
                    style=${`left: ${span.offsetPercent.toFixed(1)}%; width: ${span.widthPercent.toFixed(1)}%`}></span>
                  ${inlineMeta ? html`<span class="wf-bar__meta ${insideBar ? "wf-bar__meta--inside" : ""}"
                    style=${insideBar
                      ? `right: calc(${(100 - span.offsetPercent - span.widthPercent).toFixed(1)}% + 6px)`
                      : placeRight
                        ? `left: calc(${(span.offsetPercent + span.widthPercent).toFixed(1)}% + 6px)`
                        : `right: calc(${(100 - span.offsetPercent).toFixed(1)}% + 6px)`}>${inlineMeta}</span>` : nothing}
                </span>
              </button>
            </li>`;
          })}
        </ul>
      </div>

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
    const pct = usage.percent === null ? null : Math.round(usage.percent);
    const pctTone = pct === null ? "neutral" : pct >= 85 ? "danger" : pct >= 65 ? "warn" : "done";
    const rows = contextBreakdown(usage.breakdown ?? [], total, windowSize);
    const tiles: ContextMapTile[] = buildContextTiles(rows, session?.transcript ?? [], remaining, windowSize);
    const activeTile = tiles.find((t) => t.id === this.selectedTileId) ?? tiles.find((t) => t.kind !== "free") ?? tiles[0];
    const lastCompaction = [...(session?.transcript ?? [])].reverse().find((e) => e.kind === "compaction");

    return html`<div class="av-surface cm-card" data-testid="activity-context">
      <header class="av-surface__head" data-testid="activity-context-summary">
        <span class="av-surface__title">
          <span class="av-surface__icon">${gridIcon}</span>
          <strong>Context</strong>
          <span class="cm-window-chip">${compactTokens(windowSize)}</span>
        </span>
        <span class="av-surface__stats">
          <span class="cm-ratio"><strong>${usage.contextTokens === null ? "—" : compactTokens(total)}</strong> / ${compactTokens(windowSize)}</span>
          ${pct !== null ? html`<span class="av-pill av-pill--${pctTone}">${pct}%</span>` : nothing}
        </span>
      </header>

      ${tiles.length ? html`
        <div class="cm-map" data-testid="activity-context-bar">
          ${tiles.map((tile) => {
            const roomy = tile.width >= 11 && tile.height >= 13;
            const showSub = tile.width >= 14 && tile.height >= 22;
            const selected = activeTile?.id === tile.id;
            const accessible = `${tile.label}: ${compactTokens(tile.tokens)} (${Math.round(tile.percent)}%)`;
            return html`<button type="button"
              class="cm-tile cm-tile--${tile.kind} ${selected ? "cm-tile--selected" : ""}"
              data-testid="activity-context-row"
              aria-label=${accessible}
              data-hui-tooltip=${accessible}
              style=${`left: ${tile.x.toFixed(2)}%; top: ${tile.y.toFixed(2)}%; width: ${tile.width.toFixed(2)}%; height: ${tile.height.toFixed(2)}%`}
              @click=${() => { this.selectedTileId = tile.id; }}>
              ${roomy ? html`<span class="cm-tile__label">${tile.label}</span>` : nothing}
              ${showSub ? html`<span class="cm-tile__meta">${compactTokens(tile.tokens)}${tile.sublabel ? ` · ${tile.sublabel}` : ""}</span>` : nothing}
            </button>`;
          })}
        </div>
        ${activeTile ? html`<div class="cm-inspector">
          <span class="cm-inspector__dot cm-tile--${activeTile.kind}" aria-hidden="true"></span>
          <strong>${activeTile.label}</strong>
          ${activeTile.sublabel ? html`<span class="cm-inspector__sub">${activeTile.sublabel}</span>` : nothing}
          <span class="cm-inspector__val">${compactTokens(activeTile.tokens)} · ${Math.round(activeTile.percent)}%</span>
        </div>` : nothing}
      ` : html`<p class="agent-activity__empty">Category breakdown is not available for this runtime.</p>`}

      <footer class="cm-foot">
        <span class="agent-trace__note">
          ${lastCompaction && lastCompaction.kind === "compaction"
            ? `Last compacted from ${compactTokens(lastCompaction.tokensBefore)} tokens · Category breakdown is estimated`
            : "Not compacted yet — once it is, compare before and after here."}
        </span>
        ${session?.compactable && session.onCompact
          ? html`<button type="button" class="btn btn--sm btn--ghost" @click=${() => session.onCompact?.()}>Compact now</button>`
          : nothing}
      </footer>
    </div>`;
  }

  private renderTime() {
    const sessionId = this.sessionId;
    const time = this.#time?.sessionId === sessionId ? this.#time : undefined;
    if (!time || (!time.data && time.loading)) {
      return html`<p class="agent-activity__empty" data-testid="activity-time-loading" role="status">Reading this session's recorded time…</p>`;
    }
    if (!time.data) {
      return html`<div class="callout danger" role="alert" data-testid="activity-time-error">${time.error || "Could not read this session's time split."}
        <button type="button" class="btn btn--sm" @click=${() => { this.#loadTime(); }}>Retry</button></div>`;
    }
    const data = time.data;
    const slices = [
      { id: "working", label: "Working", ms: data.workingMs },
      { id: "tool", label: "Tool calls", ms: data.toolMs },
      { id: "waiting", label: "Waiting on you", ms: data.waitingMs },
      { id: "idle", label: "Idle", ms: data.idleMs },
    ];
    if (data.workingMs + data.toolMs + data.waitingMs + data.idleMs <= 0) {
      return html`<p class="agent-activity__empty" data-testid="activity-time-empty">No recorded time yet. This session's time split appears once a turn has run.</p>`;
    }
    const live = this.#sessionStatus() === "running" || this.#sessionStatus() === "starting" || this.#sessionStatus() === "reconnecting";
    return html`<div class="activity-time" data-testid="activity-time" aria-busy=${String(time.loading)}>
      <hui-agent-time-split
        .slices=${slices}
        .live=${live}
        heading="Time split"
        .formatDuration=${formatActivityTimeSplitDuration}
        actionLabel=${time.loading ? "Refreshing…" : "Refresh"}
        .busy=${time.loading}
        .onAction=${() => { this.#loadTime(); }}
      ></hui-agent-time-split>
      ${time.error
        ? html`<p class="callout warning activity-time__error" role="alert" data-testid="activity-time-error">${time.error}
          <button type="button" class="btn btn--sm" @click=${() => { this.#loadTime(); }}>Retry</button></p>`
        : nothing}
    </div>`;
  }

  override render() {
    if (!this.visible) return nothing;
    const global = activityGlobalState();
    const session = activitySessionState(this.sessionId);
    const full = this.#cachedTree(global.groups, global.board);
    const live = pruneFocusedTree(full, this.sessionId);
    const drawn = this.showFinished ? full : live.root;
    const trace = this.#cachedTrace(session?.transcript ?? [], session?.subagents ?? []);

    return html`<div class="agent-activity ${this.compact ? "agent-activity--compact" : ""}" data-testid="agent-activity-view">
      <hui-tabs class="agent-activity__tabs" aria-label="Activity views" .value=${this.tab}
        .tabs=${this.tabs(drawn?.rollup.total ?? 0, trace.turns.length, session?.usage?.percent)}
        @hui-tab-select=${(event: CustomEvent<{ value: string }>) => {
          const next = event.detail.value;
          if (next === "tree" || next === "trace" || next === "context" || next === "time") this.tab = next;
        }}></hui-tabs>
      <div class="agent-activity__body">
        ${this.tab === "tree"
          ? this.renderTree(drawn, live.hidden, global.onOpenSession)
          : this.tab === "trace"
            ? this.renderTrace(trace.turns, global.onOpenSession)
            : this.tab === "time"
              ? this.renderTime()
              : this.renderContext(session)}
      </div>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap { "hui-activity-view": HuiActivityView }
}
