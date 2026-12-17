/**
 * The Dashboard page: two views behind one tab strip. **Work** is the queue of decisions the sessions in flight wait on —
 * three lanes, *Needs you*, *In flight* and *Ready & Parked* — and **Host metrics** is the activity monitor that was
 * beside it. Work owns the whole width while it shows, on a desktop and a phone alike.
 *
 * A *Needs you* card is a decision answered in place, never a link out to the chat that asked: the kind of decision, the
 * session it belongs to, its group, its pull request — the record the card carries, or one link per pull request the
 * session that asked opened — and how long it has waited lead it; the question follows, and a `#<n>` it names that the
 * session opened is its own link out to read it, so the operator can decide knowing what the pull request holds; *Context*
 * opens what the operator needs to decide (what it blocks, what they asked for, why it is asked, its evidence, and the
 * whole plan when there is one); and its options are radio cards with the recommended one marked, a box for the
 * operator's own words and one **Send Answer** that stays disabled until there is something to send. A live questionnaire
 * steps through its questions as the chat's own card does: *Step n of m* with a segmented progress bar, one question's
 * block at a time with its own options, its own words box and its own header, and **Back** and **Next** under it, with
 * **Send Answer** on the last question sending every answer together. A question that offers one answer takes it one
 * way, a pick or the operator's own words, and each question's fieldset and words box name the question they answer, so
 * two questions of one card never read alike to a reader; a slider's number carries the range, step and unit it was
 * asked with, and a long text its prompt. A question that asks yes or no has those two buttons instead. **Open session**
 * keeps its link into the chat, and **Dismiss** puts aside a card that is not a live question. A card the gateway
 * delivered the answer to confirms it where it stands — one row saying the answer was sent, the head still naming what
 * was decided — and folds away from the height it was read at. A stopped session no card
 * speaks for keeps its **Resume** here, with the provider's own reason. An *In flight* row adds what the status board
 * knows: whether it is planning or executing, how many contract revisions it still owes, how the supervisor spent its
 * budget and what it depends on. A *Ready & Parked* row says what it waits for — an unread answer, or nothing.
 *
 * A session row's title is the one way into its session: no lane draws an **Open** link beside it. The head's own
 * toggle opens that session's status in place, in the shape the chat's Run status popover uses rather than a dump of the
 * row's fields: what the session is in one line (its status and the machine it runs on), its plan as Task progress
 * draws it — one marked line per step, the step in hand stronger — its goal and the run it is measured against, the
 * helpers working for it and, when it stopped, why. A folded row builds none of it. A *Ready & Parked* row archives
 * itself from the head's one icon button.
 *
 * The queue narrows by group, status, worker and a text query, a choice's long name shortened there so the count
 * beside it stays readable, and it counts what it shows in three cells. The asks narrow by group and text too. One link
 * (`/dashboard?ask=<id>`) opens the Work view with that card's context and marks it. The activity monitor is one chart
 * with a line per selected machine over the last 5, 15 or 30 minutes, a switch for the metric it draws, chips that choose
 * the machines it and the cards show, and a card per host metric for each of them with its value and a bar. A metric that
 * reads above 85% is marked; one the host can't report says so.
 */
import { html, nothing, svg, type TemplateResult } from "lit";
import { live } from "lit/directives/live.js";
import type { AskKind, CoordinationSessionRow, CoordinationSessionState, CoordinationSnapshot, DurableAsk } from "../api/schema/coordination.ts";
import type { SessionPullRequest } from "../api/schema/github.ts";
import type { HostMetrics } from "../api/schema/host.ts";
import type { ProgressCard, ProgressStep, SessionGoal, SessionGroup, SessionStatus, SessionView } from "../api/schema/sessions.ts";
import type { WorkerMetrics } from "../api/workers.ts";
import type { HuiTab } from "../components/ui-sdk/tabs.ts";
import "../components/ui-sdk/tabs.ts";
import "../components/agent-tree.ts";
import { buildAgentForest, forestTotals, pruneFinishedForest } from "../lib/agent-tree.ts";
import "../components/hui-count.ts";
import { goalStatusLabel } from "../lib/chat/run-status.ts";
import {
  DASHBOARD_ROWS, DASHBOARD_STATUS_LABELS, askCardQuestions, askDrafts, askQuestionAnswered, askStep, coordinationRowBySession, filterOptions,
  pendingRevisions, summarizeSessions,
  type AskCardQuestion, type AskDraft, type DashboardRow, type FilterOption, type FilterOptions, type SessionFilters, type SessionLane,
  type SessionLaneKey, type SessionSummary,
} from "../lib/dashboard.ts";
import { formatChangePercent, formatMetricValue, goalMeasure } from "../lib/goal-attempts.ts";
import { icons } from "../lib/icons.ts";
import { relativeTime } from "../lib/message-metadata.ts";
import { CHART_METRICS, CHART_METRIC_KEYS, CHART_WINDOWS, chartSeries, snapTime, valueAt, type ChartMetric, type ChartWindow } from "../lib/metric-chart.ts";
import { navigationPath } from "../lib/navigation.ts";
import { pullRequestAccessibleLabel, pullRequestMentions, pullRequestStateLabel } from "../lib/pull-requests.ts";
import { sessionStatusLabel } from "../lib/session/labels.ts";
import { sessionGroupLabel } from "../lib/session/sessions.ts";
import { childStatusRank } from "../lib/session/sidebar-sessions.ts";
import { loadViewAssets } from "../lib/view-assets.ts";
import { formatBytes } from "../lib/worktrees.ts";
import { renderSettingsPicker } from "./settings-picker.ts";

loadViewAssets(() => import("../styles/dashboard.css"));

const HIGH_PERCENT = 85;
/** The most answer buttons one row draws; the gateway sends at most this many options. */
const MAX_ANSWER_OPTIONS = 8;
/** The most helpers a row's status panel lists before it counts the rest. */
const MAX_HELPERS = 6;
/** The pickers' value for "no filter on this dimension". */
const ALL = "all";
/** What every real choice's value starts with, so a group literally named "all" is still a choice. */
const CHOICE = "filter:";
/** The longest name a choice shows before it ends in an ellipsis: a choice draws its name and count on one line that
 * clips from the end, so a longer name would take the count with it in a narrow filter row. */
const CHOICE_NAME = 24;
/** One colour per machine, in the order its chip appears. */
const SERIES_COLORS = ["var(--session-color-blue)", "var(--session-color-green)", "var(--session-color-purple)", "var(--session-color-orange)", "var(--session-color-pink)", "var(--session-color-cyan)", "var(--session-color-yellow)", "var(--session-color-red)"];

/** What each kind of decision is called on its card. */
const ASK_KIND_LABELS: Readonly<Record<AskKind, string>> = {
  question: "Question",
  plan: "Plan",
  secret: "Secret",
  decision: "Decision",
  stalled: "Stalled",
  conflict: "Conflict",
  failed: "Failed",
  report: "Report",
};

/**
 * The kinds a card may be put aside. A live question — one a session is blocked on right now — is settled by answering
 * it, which is what the session is waiting for; a plan, a stall, a failure, a conflict or a report is the board's own
 * card, so dismissing it only stops it asking.
 */
const DISMISSIBLE_KINDS: ReadonlySet<AskKind> = new Set(["plan", "decision", "stalled", "failed", "conflict", "report"]);

/** What the status board says a session is doing, when that is worth a chip in the lane it is drawn in. */
const COORDINATION_STATE_LABELS: Readonly<Record<CoordinationSessionState, string>> = {
  planning: "Planning",
  executing: "Executing",
  blocked: "Blocked",
  ready: "Ready",
  merged: "Merged",
};

export type DashboardTab = "work" | "tree" | "host";

export type DashboardChartProps = {
  /** The machine this gateway runs on, which the controller keys its samples by. */
  gateway: string;
  metric: ChartMetric;
  window: ChartWindow;
  hidden: ReadonlySet<string>;
  samples: ReadonlyMap<string, readonly HostMetrics[]>;
  /** The instant the pointer or the keyboard is on, or none. */
  hover: number | null;
  onMetric: (metric: ChartMetric) => void;
  onWindow: (minutes: ChartWindow) => void;
  onToggleMachine: (machine: string) => void;
  onHover: (at: number | null) => void;
};

export type DashboardProps = {
  groups: readonly SessionGroup[];
  sessionsLoading: boolean;
  sessionsError: string;
  /** All groups including bot chats, used by the Tree view to root bot-started sessions under their bot. */
  allGroups?: readonly SessionGroup[];
  /** The gateway's shared status board: its asks and its rows. */
  board: CoordinationSnapshot | undefined;
  boardError: string;
  /** Which of the page's two views is in front. */
  tab: DashboardTab;
  /** The Tree view draws finished branches too, rather than folding them behind `Show N finished`. */
  treeShowFinished: boolean;
  /** The ask a link named, which the page marks. */
  focusedAskId: string | null;
  /** What narrows the lanes; a filter is set when any dimension is non-empty. */
  filters: SessionFilters;
  /** Session ids with an action in flight. */
  busy: ReadonlySet<string>;
  /** Ask ids with an answer or a dismissal in flight. */
  busyAskIds: ReadonlySet<string>;
  /** Delivered ask ids still drawn for their fold, with the words each card confirms itself with. */
  resolvingAskIds: ReadonlyMap<string, string>;
  /** The last action's failure, shown until the operator dismisses it. */
  actionError: string;
  metrics: HostMetrics | undefined;
  metricsError: string;
  workers: readonly WorkerMetrics[];
  workersError: string;
  chart: DashboardChartProps;
  /** Lane keys shown in full. */
  expandedLists: ReadonlySet<string>;
  /** Session ids whose row shows its own status. */
  expandedRows: ReadonlySet<string>;
  /** Ask ids whose context block is open. */
  expandedAskIds: ReadonlySet<string>;
  /** What the operator picked and typed on each card, one draft per question it draws. */
  askDraftsByAsk: ReadonlyMap<string, readonly AskDraft[]>;
  /** Which of its questions each card is showing, by ask id: a live questionnaire draws one question at a time. */
  askStepByAsk: ReadonlyMap<string, number>;
  /** Why the last attempt to send a card asked nothing, by ask id. */
  askErrorByAsk: ReadonlyMap<string, string>;
  now: number;
  onTab: (tab: DashboardTab) => void;
  onRetry: () => void;
  onToggleList: (key: string) => void;
  /** Shows or folds the Tree view's finished branches. */
  onTreeShowFinished: () => void;
  onToggleRow: (id: string) => void;
  onToggleAskContext: (id: string) => void;
  onSelectAskOption: (id: string, questionIndex: number, optionId: string) => void;
  onAskText: (id: string, questionIndex: number, text: string) => void;
  onAnswerAsk: (ask: DurableAsk, confirmed?: boolean) => void;
  /** Steps a card to one of its questions. */
  onAskStep: (id: string, step: number) => void;
  onDismissAsk: (ask: DurableAsk) => void;
  onFilters: (patch: Partial<SessionFilters>) => void;
  onClearFilters: () => void;
  onDismissActionError: () => void;
  onAnswer: (session: SessionView, question: NonNullable<SessionView["question"]>, answer: { value: string } | { confirmed: boolean }) => void;
  onResume: (session: SessionView) => void;
  onOpenSession: (id: string) => void;
  /** Archives a finished or parked session from Ready & Parked (restorable anytime from Sessions → Archived). */
  onArchiveSession?: (session: SessionView) => void;
  /** Opens the Sessions page filtered to archived sessions so one can be recovered. */
  onOpenArchived?: () => void;
};

type Metric = { value: string; detail: string; path?: string; percent?: number; count?: number };

const whole = (value: number) => `${Math.round(value)}`;
const percentLabel = (value: number) => `${Math.round(value)}%`;
const share = (used: number, total: number) => (total > 0 ? (used / total) * 100 : 0);
const rate = (arrow: string, bytes: number) => `${arrow} ${formatBytes(bytes)}/s`.replaceAll(" ", "\u00a0");

/** What a machine is called here, and what this page knows about it. */
type Machine = { id: string; name: string; metrics?: HostMetrics; note?: string };

const WORKER_STATE_NOTES: Record<WorkerMetrics["state"], string> = {
  connected: "Reading this machine's metrics…",
  connecting: "Connecting…",
  disconnected: "HUI is not connected to this worker, so its activity is not read here.",
  error: "HUI cannot reach this worker.",
};

const machines = (props: DashboardProps, gateway: string): Machine[] => [
  { id: gateway, name: "This gateway", metrics: props.metrics, note: props.metricsError ? `Could not read this machine: ${props.metricsError}` : props.metrics ? undefined : "Reading this machine's metrics…" },
  ...props.workers.map((worker) => ({ id: worker.id, name: worker.name, metrics: worker.metrics, note: worker.metrics ? undefined : worker.error ?? WORKER_STATE_NOTES[worker.state] })),
];

const valueLabel = (metric: ChartMetric, value: number | null) => value === null ? "—"
  : metric === "network" ? `${formatBytes(value)}/s` : percentLabel(value);

function card(id: string, title: string, metric: Metric | null) {
  if (!metric) {
    return html`<article data-testid=${`dashboard-metric-${id}`} class="dashboard-metric"><div class="dashboard-metric__head"><span class="dashboard-metric__title">${title}</span></div><p class="dashboard-metric__unavailable">Not available on this host</p></article>`;
  }
  const high = metric.percent !== undefined && Math.round(metric.percent) > HIGH_PERCENT;
  return html`<article data-testid=${`dashboard-metric-${id}`} class="dashboard-metric ${high ? "dashboard-metric--high" : ""}">
    <div class="dashboard-metric__head"><span class="dashboard-metric__title">${title}</span><strong class="dashboard-metric__value">${metric.count === undefined ? metric.value : html`<hui-count .value=${metric.count} .format=${percentLabel}>${metric.value}</hui-count>`}</strong></div>
    ${metric.percent === undefined ? nothing : html`<div class="dashboard-metric__bar" role="meter" aria-label=${`${title} use`} aria-valuemin="0" aria-valuemax="100" aria-valuenow=${Math.round(metric.percent)}><span style=${`width: ${Math.min(100, metric.percent)}%`}></span></div>`}
    <small class="dashboard-metric__detail">${metric.detail}${metric.path ? html`<span class="dashboard-metric__path" data-hui-tooltip=${metric.path}><span dir="ltr">${metric.path}</span></span>` : nothing}</small>
  </article>`;
}

function hostCards(metrics: HostMetrics, processTitle: string) {
  const { cpu, memory, disk, network, gpu, gateway } = metrics;
  const memoryPercent = share(memory.usedBytes, memory.totalBytes);
  return [
    card("cpu", "CPU", {
      value: percentLabel(cpu.percent), percent: cpu.percent, count: cpu.percent,
      detail: `Load ${cpu.load.map((value) => value.toFixed(2)).join(" · ")} · ${metrics.host.cores} cores`,
    }),
    card("memory", "Memory", {
      value: percentLabel(memoryPercent), percent: memoryPercent, count: memoryPercent,
      detail: `${formatBytes(memory.usedBytes)} of ${formatBytes(memory.totalBytes)}${memory.swapUsedBytes === undefined ? "" : ` · swap ${formatBytes(memory.swapUsedBytes)}`}`,
    }),
    card("disk", "Disk", disk && {
      value: percentLabel(share(disk.usedBytes, disk.totalBytes)), percent: share(disk.usedBytes, disk.totalBytes), count: share(disk.usedBytes, disk.totalBytes),
      detail: `${formatBytes(disk.usedBytes)} of ${formatBytes(disk.totalBytes)}`, path: disk.path,
    }),
    card("gpu", "GPU", gpu && { value: percentLabel(gpu.percent), percent: gpu.percent, count: gpu.percent, detail: "Busiest accelerator" }),
    card("network", "Network", network && {
      value: `${rate("↓", network.rxBytesPerSecond)} ${rate("↑", network.txBytesPerSecond)}`,
      detail: "Physical interfaces",
    }),
    card("gateway", processTitle, {
      value: percentLabel(gateway.cpuPercent), count: gateway.cpuPercent,
      detail: `CPU of one core · ${formatBytes(gateway.rssBytes)} resident`,
    }),
  ];
}

/** Every point of one line, as the SVG path data the plot draws. */
const y = (share: number) => 35.5 - Math.min(1, Math.max(0, share)) * 35;

/** The instant a pointer at this x of the plot names. */
function timeFromPointer(event: PointerEvent, window: ChartWindow, now: number): number | null {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  if (!rect.width) return null;
  const share = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  return now - window * 60_000 + share * window * 60_000;
}

/** The plot's own key handling: the arrow keys step through the window, Home and End jump to its ends. */
function hoverKey(event: KeyboardEvent, state: DashboardChartProps, now: number): number | null | undefined {
  const step = (state.window * 60_000) / 50;
  if (event.key === "Escape") return null;
  if (event.key === "Home") return now - state.window * 60_000;
  if (event.key === "End") return now;
  if (event.key === "ArrowLeft") return (state.hover ?? now) - step;
  if (event.key === "ArrowRight") return Math.min(now, (state.hover ?? now) + step);
  return undefined;
}

/** The one chart: a line per shown machine over the window for the metric the switch picks, with the reading under the
 * pointer (or the keyboard) marked and listed. */
function chart(props: DashboardProps, shown: readonly Machine[]) {
  const { chart: state } = props;
  const start = props.now - state.window * 60_000;
  const sampled = shown.map((machine) => state.samples.get(machine.id) ?? []);
  const { top, series } = chartSeries(sampled, state.metric, state.window, props.now);
  const colored = shown.map((machine, index) => ({ machine, series: series[index]!, color: SERIES_COLORS[index % SERIES_COLORS.length]! }));
  const lines = colored.filter((line) => line.series.points.length > 1);
  const snapped = state.hover === null ? null : snapTime(series, state.hover);
  const picked = snapped === null ? [] : colored
    .map((line) => ({ ...line, point: valueAt(line.series, snapped) }))
    .sort((one, other) => (other.point?.y ?? -1) - (one.point?.y ?? -1));
  const crosshair = snapped === null ? null : ((snapped - start) / (props.now - start)) * 100;
  const shownValue = (value: number | null) => valueLabel(state.metric, value);
  const summary = picked.map((line) => `${line.machine.name} ${shownValue(line.point ? line.point.y * top : null)}`).join(", ");
  return html`<figure class="dashboard-chart" data-testid="dashboard-chart">
    <div class="dashboard-chart__plot" data-testid="dashboard-chart-plot" tabindex="0" role="img"
      aria-label=${`${CHART_METRICS[state.metric].label} over the last ${state.window} minutes: ${colored.map((line) => `${line.machine.name} ${shownValue(line.series.latest)}`).join(", ") || "no machine shown"}. Arrow keys read the values under a time.`}
      @pointermove=${(event: PointerEvent) => state.onHover(timeFromPointer(event, state.window, props.now))}
      @pointerdown=${(event: PointerEvent) => state.onHover(timeFromPointer(event, state.window, props.now))}
      @pointerleave=${(event: PointerEvent) => { if (event.pointerType === "mouse") state.onHover(null); }}
      @pointercancel=${() => state.onHover(null)}
      @keydown=${(event: KeyboardEvent) => {
        const at = hoverKey(event, state, props.now);
        if (at === undefined) return;
        event.preventDefault();
        state.onHover(at);
      }}
      @blur=${() => state.onHover(null)}>
      ${svg`<svg viewBox="0 0 100 36" preserveAspectRatio="none" aria-hidden="true">
        <line class="dashboard-chart__grid" x1="0" x2="100" y1=${y(0.5)} y2=${y(0.5)}></line>
        ${lines.map((line) => svg`<polyline class="dashboard-chart__line" points=${line.series.points.map((point) => `${(point.x * 100).toFixed(2)},${y(point.y).toFixed(2)}`).join(" ")} style=${`stroke: ${line.color}`}></polyline>`)}
        ${crosshair === null ? nothing : svg`<line class="dashboard-chart__crosshair" data-testid="dashboard-chart-crosshair" x1=${crosshair} x2=${crosshair} y1="0" y2="36"></line>`}
        ${picked.map((line) => line.point ? svg`<line class="dashboard-chart__dot-halo" x1=${line.point.x * 100} x2=${line.point.x * 100} y1=${y(line.point.y)} y2=${y(line.point.y)}></line><line class="dashboard-chart__dot" x1=${line.point.x * 100} x2=${line.point.x * 100} y1=${y(line.point.y)} y2=${y(line.point.y)} style=${`stroke: ${line.color}`}></line>` : nothing)}
      </svg>`}
      <span class="dashboard-chart__top">${shownValue(top)}</span>
      ${snapped === null ? nothing : html`<div class="dashboard-chart__tip" data-testid="dashboard-chart-tip" style=${`left: ${Math.min(88, Math.max(12, crosshair ?? 0))}%`}>
        <span class="dashboard-chart__tip-time">${new Date(snapped).toLocaleTimeString()}</span>
        <ul>${picked.map((line) => html`<li><span class="dashboard-chart__swatch" style=${`background: ${line.color}`}></span>${line.machine.name}<strong>${line.point ? shownValue(line.point.y * top) : "—"}</strong></li>`)}</ul>
      </div>`}
    </div>
    <figcaption class="dashboard-legend dashboard-legend--chart">${colored.map((line) => html`<span class="dashboard-chart__key"><span class="dashboard-chart__swatch" style=${`background: ${line.color}`}></span>${line.machine.name}<strong>${shownValue(line.series.latest)}</strong></span>`)}</figcaption>
    <p class="sr-only" aria-live="polite">${crosshair === null ? "" : `${new Date(snapped!).toLocaleTimeString()}: ${summary}`}</p>
  </figure>`;
}

function machineChip(props: DashboardProps, machine: Machine, index: number) {
  const shown = !props.chart.hidden.has(machine.id);
  return html`<button type="button" class="dashboard-machine ${shown ? "dashboard-machine--on" : ""}" aria-pressed=${shown} @click=${() => props.chart.onToggleMachine(machine.id)}><span class="dashboard-chart__swatch" style=${`background: ${shown ? SERIES_COLORS[index % SERIES_COLORS.length] : "transparent"}`}></span>${machine.name}</button>`;
}

function machineBlock(machine: Machine, processTitle: string) {
  return html`<article class="dashboard-host" data-testid="dashboard-machine">
    <header class="dashboard-host__head"><h3 class="dashboard-host__name">${machine.name}</h3><p class="dashboard-host__note">${machine.metrics ? `${machine.metrics.host.platform} · sampled ${new Date(machine.metrics.sampledAt).toLocaleTimeString()}` : machine.note}</p></header>
    ${machine.metrics ? html`<div class="dashboard-metrics">${hostCards(machine.metrics, processTitle)}</div>` : nothing}
  </article>`;
}

/** The second view: one chart and a card per host metric for every machine HUI may read. */
function activitySection(props: DashboardProps) {
  const { chart: state } = props;
  const all = machines(props, state.gateway);
  const shown = all.filter((machine) => !state.hidden.has(machine.id));
  const retry = html`<button class="btn btn--sm" type="button" @click=${props.onRetry}>Retry</button>`;
  return html`<section class="settings-section dashboard-page__activity" data-testid="dashboard-activity"><header class="settings-section__header"><div class="settings-section__copy"><h2 class="settings-section__heading">Host metrics</h2><p class="settings-section__desc">This gateway's host and every worker's own machine, sampled every 15 seconds, and every 5 while this page is open. Opening this page never wakes a worker.</p></div></header>
    ${props.metricsError && props.metrics ? html`<div class="callout warning dashboard-callout" role="alert">The last read of this machine failed: ${props.metricsError}. Showing the one before.${retry}</div>` : nothing}
    ${props.workersError ? html`<div class="callout warning dashboard-callout" role="alert">Could not read the workers: ${props.workersError}</div>` : nothing}
    <div class="dashboard-machines" role="group" aria-label="Machines">${all.map((machine, index) => machineChip(props, machine, index))}</div>
    <div class="dashboard-chart-controls">
      <div class="settings-segmented" role="group" aria-label="Metric">${CHART_METRIC_KEYS.map((key) => html`<button type="button" class="settings-segmented__btn ${state.metric === key ? "settings-segmented__btn--active" : ""}" aria-pressed=${state.metric === key} @click=${() => state.onMetric(key)}>${CHART_METRICS[key].label}</button>`)}</div>
      <div class="settings-segmented" role="group" aria-label="Window">${CHART_WINDOWS.map((minutes) => html`<button type="button" class="settings-segmented__btn ${state.window === minutes ? "settings-segmented__btn--active" : ""}" aria-pressed=${state.window === minutes} @click=${() => state.onWindow(minutes)}>${minutes}m</button>`)}</div>
    </div>
    ${shown.length ? chart(props, shown) : html`<p class="dashboard-empty">Pick a machine to chart.</p>`}
    <div class="dashboard-hosts">${shown.map((machine) => machineBlock(machine, machine.id === state.gateway ? "Gateway process" : "Host process"))}</div>
  </section>`;
}

/** Whether any filter narrows the lanes, so the filter bar and its Clear button are worth drawing. */
const hasFilters = (filters: SessionFilters) => Boolean(filters.group || filters.status || filters.worker || filters.query.trim());

/** The dotted line of a row: each part that has something to say, separated by a middle dot. */
const dotted = (parts: readonly unknown[]) => parts
  .filter((part) => typeof part === "string" ? part.length > 0 : part !== nothing && part !== undefined)
  .flatMap((part, index) => (index === 0 ? [part] : [" · ", part]));

/** A time HUI can read, in the row's own type; nothing when it cannot. */
function timeAgo(updatedAt: string, now: number) {
  const at = Date.parse(updatedAt);
  return Number.isNaN(at) ? nothing : html`<time class="dashboard-row__time" datetime=${updatedAt}>${relativeTime(at, now)}</time>`;
}

/** A time with the verb that makes it read in its lane ("waiting 5m ago"). */
function ago(verb: string, updatedAt: string, now: number) {
  const time = timeAgo(updatedAt, now);
  return time === nothing ? nothing : html`${verb} ${time}`;
}

/** The first line of a progress card's notes that says anything: what a card that lists no steps reads as, both in
 * the row's one-line reading and in its own status panel. */
function firstNote(card: ProgressCard): string | undefined {
  return card.markdown.split("\n").map((line) => line.trim()).find(Boolean);
}

/** The one-line reading of a progress card: how many steps are done, and the one in hand. A card without steps reads
 * as its first line of notes; a session without a card has nothing to say here. */
function progressReading(card: ProgressCard | undefined): string | undefined {
  const steps = card?.steps ?? [];
  const completed = steps.filter((step) => step.status === "completed").length;
  const running = steps.find((step) => step.status === "in_progress")?.step;
  if (steps.length) return `${completed} of ${steps.length} steps${running ? ` · ${running}` : ""}`;
  return card ? firstNote(card) : undefined;
}

/** Why a stopped session is in a lane: what the run reported, else what HUI knows about how it stopped. */
const failureOf = (session: SessionView) => session.failure?.trim()
  || (session.status === "disconnected" ? "Disconnected" : "The last run failed.");

const pause = (event: MouseEvent) => event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;

function chip(kind: string, label: string, tone?: string, tooltip?: string) {
  return html`<span class="dashboard-chip dashboard-chip--${kind}" data-tone=${tone ?? nothing} data-hui-tooltip=${tooltip ?? nothing}>${label}</span>`;
}

/** A link into a session that opens it in place, keeping a modified click for the browser. */
function sessionAnchor(id: string, className: string, content: unknown, props: DashboardProps, label?: string) {
  const href = navigationPath({ kind: "session", id });
  const open = (event: MouseEvent) => {
    if (pause(event)) return;
    event.preventDefault();
    props.onOpenSession(id);
  };
  // The title link takes its name from its own text; an action link says which session it opens.
  return label === undefined
    ? html`<a class=${className} href=${href} @click=${open}>${content}</a>`
    : html`<a class=${className} href=${href} aria-label=${label} @click=${open}>${content}</a>`;
}

/** The chips a session row keeps in its compact meta line: its machine, an unread mark outside the lane that says it,
 * its subagents and its pull requests. A chip whose name is already on the row adds nothing and is left out. */
function sessionChips(lane: SessionLaneKey, session: SessionView, summary: SessionSummary) {
  const subagents = summary.subagents.get(session.id);
  return [
    // A chip ends in an ellipsis when its name is wider than its row, so it keeps the whole name in HUI's tooltip.
    session.worker ? chip("worker", session.worker.name, undefined, session.worker.name) : nothing,
    session.unread && lane !== "ready" ? chip("unread", "Unread") : nothing,
    subagents ? chip("subagent", `${subagents.total} subagent${subagents.total === 1 ? "" : "s"}${subagents.active ? ` · ${subagents.active} running` : ""}`) : nothing,
    ...(session.pullRequests ?? []).map((pullRequest) => chip("pr", `#${pullRequest.number}${pullRequest.state ? ` ${pullRequestStateLabel(pullRequest.state)}` : ""}`,
      pullRequest.state ?? "unknown", pullRequestAccessibleLabel(pullRequest))),
  ].filter((entry) => entry !== nothing);
}

/** A link to one pull request a session opened: its number, the state when the gateway read one, and the whole
 * reference in HUI's tooltip. Its name starts with the words it draws and only then says which pull request that is, so
 * voice control and a label-in-name check find the chip's own text at the start of the name it announces. */
function pullRequestChip(pullRequest: SessionPullRequest) {
  const label = pullRequestAccessibleLabel(pullRequest);
  const visible = `#${pullRequest.number}${pullRequest.state ? ` ${pullRequestStateLabel(pullRequest.state)}` : ""}`;
  return html`<a class="dashboard-chip dashboard-chip--pr" href=${pullRequest.url} target="_blank" rel="noreferrer noopener"
    data-tone=${pullRequest.state ?? "unknown"} aria-label=${`${visible}, ${label}`} data-hui-tooltip=${label}>${visible}</a>`;
}

/** What the status board adds to a row at work: the state it is in, the contract revisions it still owes, the
 * supervisor's budget and what it depends on. A row the board does not hold adds nothing. */
function coordinationChips(row: CoordinationSessionRow | undefined, rows: ReadonlyMap<string, CoordinationSessionRow>): unknown[] {
  if (!row) return [];
  const pending = pendingRevisions(row);
  return [
    row.state === "planning" || row.state === "executing" || row.state === "blocked" ? chip("state", COORDINATION_STATE_LABELS[row.state], row.state) : nothing,
    pending ? chip("pending", `Δ${pending} pending`, "pending", `${pending} contract revision${pending === 1 ? "" : "s"} not applied yet`) : nothing,
    row.supervisorAttempts > 0 ? chip("supervisor", `auto ${row.supervisorAttempts}/${row.supervisorBudget}`, "supervisor", "Runs the supervisor spent on this session") : nothing,
    row.autoAnsweredCount > 0 ? chip("auto", `auto-answered ${row.autoAnsweredCount}`, "auto", "Questions HUI answered for the supervisor") : nothing,
    ...row.dependsOn.map((id) => chip("depends", `after ${rows.get(id)?.title ?? id.slice(0, 8)}`, "depends", rows.get(id)?.title ?? id)),
  ];
}

/** The one-line answer control of a waiting session that no card speaks for yet: the method the question asks for. A
 * row keeps one way into its session, its title's, so a question that wants typed words, a secret, the editor or a
 * questionnaire offers *Open to answer* alone, and a select or a confirm draws its own buttons with nothing beside
 * them. A session the board holds is drawn as its card instead, so this is the fallback for a question the last read
 * has not seen. */
function answerActions(session: SessionView, props: DashboardProps): unknown[] {
  const question = session.question;
  if (!question) return [];
  const busy = props.busy.has(session.id);
  const answer = (label: string, choice: { value: string } | { confirmed: boolean }) => html`
    <button class="btn btn--sm dashboard-action" type="button" ?disabled=${busy}
      @click=${() => props.onAnswer(session, question, choice)}>${busy ? "Answering…" : label}</button>`;
  if (question.method === "select") {
    const choices = (question.options ?? []).slice(0, MAX_ANSWER_OPTIONS);
    if (choices.length) return choices.map((option) => answer(option, { value: option }));
  }
  if (question.method === "confirm") return [answer("Yes", { confirmed: true }), answer("No", { confirmed: false })];
  return [sessionAnchor(session.id, "dashboard-action dashboard-action--link", "Open to answer", props)];
}

/** What a session row offers by its lane: an answer given in place, and **Resume** for the one stop a runtime can still
 * continue. No lane draws a plain *Open*: the row's title is its one way into the session. Resume is offered only for
 * an idle session whose last run failed, the one state the resume route accepts: that turn settles idle with its
 * runtime still there, while `error` and `disconnected` mean the runtime is gone, so that row is opened and retried in
 * the session. */
function rowActions(lane: SessionLaneKey, session: SessionView, props: DashboardProps): unknown[] {
  if (lane !== "needs-you") return [];
  if (session.status === "waiting" && session.question) return answerActions(session, props);
  if (session.status !== "idle" || !session.runFailed) return [];
  const busy = props.busy.has(session.id);
  return [
    html`<button class="btn btn--sm dashboard-action" type="button" ?disabled=${busy} @click=${() => props.onResume(session)}>${busy ? "Resuming…" : "Resume"}</button>`,
  ];
}

/** What a row says it waits for, in its own lane. */
function rowReason(lane: SessionLaneKey, session: SessionView): unknown {
  if (lane === "needs-you") {
    // A question is the card's to state; a row here is a session that stopped, or one no card speaks for yet.
    return session.status === "waiting" ? nothing : html`<p class="dashboard-row__failure">${failureOf(session)}</p>`;
  }
  if (lane === "flight") return html`<p class="dashboard-row__progress">${progressReading(session.progress) ?? DASHBOARD_STATUS_LABELS[session.status]}</p>`;
  if (session.unread) return html`<p class="dashboard-row__progress"><span class="dashboard-row__why" data-tone="info">Unread answer</span></p>`;
  return nothing;
}

/** The meta line under a session's title: its group, and the verb its lane gives the time it changed. */
function rowLine(lane: SessionLaneKey, session: SessionView, props: DashboardProps): unknown[] {
  const group = session.group ? sessionGroupLabel(session.group) : nothing;
  if (lane === "needs-you") return dotted([group, ago("stopped", session.updatedAt, props.now)]);
  if (lane === "flight") return dotted([group, timeAgo(session.updatedAt, props.now)]);
  return dotted([group, session.unread ? nothing : ago("last answer read", session.updatedAt, props.now)]);
}

/** Every child session by its parent's id, built once per render and only when a row is marked open. It is built here
 * rather than taken from `childSessionsByParent` because a row lists the children its own chip counts: the
 * `subagent`-marked ones `childSessionsByParent` leaves to a Helpers section, and none of the archived ones the chip
 * skips — otherwise a row could say "2 subagents" while its panel listed three. Siblings keep the sidebar's own status
 * ranking, so a running helper leads the list. */
function childIndex(groups: readonly SessionGroup[]): ReadonlyMap<string, readonly SessionView[]> {
  const index = new Map<string, SessionView[]>();
  for (const group of groups) {
    for (const session of group.sessions) {
      if (!session.parentId || session.archived) continue;
      const known = index.get(session.parentId);
      if (known) known.push(session);
      else index.set(session.parentId, [session]);
    }
  }
  for (const siblings of index.values()) siblings.sort((a, b) => childStatusRank(a.status) - childStatusRank(b.status));
  return index;
}

/** The index a render with every row folded shares: nothing to look up, so nothing is walked. */
const NO_CHILDREN: ReadonlyMap<string, readonly SessionView[]> = new Map();

/** Every session by its id, built once per render and only when a lane holds a card: a card names the session that asked
 * it, and that session's own pull requests are the ones the card may link. */
function sessionIndex(groups: readonly SessionGroup[]): ReadonlyMap<string, SessionView> {
  const index = new Map<string, SessionView>();
  for (const group of groups) for (const session of group.sessions) index.set(session.id, session);
  return index;
}

/** The index a render with no card shares, which is every render whose lanes hold no decision. */
const NO_SESSIONS: ReadonlyMap<string, SessionView> = new Map();

/** The pill's own word, with the failed turn that left the session idle beside it: the panel's first line. */
function statusWord(session: SessionView) {
  const failed = session.status === "idle" && session.runFailed;
  return html`${sessionStatusLabel(session)}${failed ? html` <span class="dashboard-detail__flag">· Last run failed</span>` : nothing}`;
}

/** What the session is, in the one line the chat's Run status popover opens with: its status and, on a worker, the
 * machine that runs it — dotted like the page's other lines. No folder, model, group or timestamp belongs here: a panel
 * that lists them reads as dumped fields, not as the session's status. */
function stateSection(session: SessionView) {
  return html`<p class="dashboard-detail__state">${dotted([
    statusWord(session),
    session.worker ? session.worker.name : nothing,
  ])}</p>`;
}

/** The goal the session was given, the run it is measured against and how far the best one moved it. */
function goalSection(goal: SessionGoal) {
  const measure = goalMeasure(goal);
  return html`<section class="dashboard-detail__section" data-testid="dashboard-detail-goal">
    <h4 class="dashboard-detail__heading">Goal</h4>
    <p class="dashboard-detail__value">${goal.objective}</p>
    <p class="dashboard-detail__note">${goalStatusLabel(goal.status)}${goal.continuations ? ` · ${goal.continuations} automatic turn${goal.continuations === 1 ? "" : "s"}` : ""}</p>
    ${!measure ? nothing : html`<p class="dashboard-detail__metric" data-testid="dashboard-detail-metric"><span class="dashboard-detail__metric-label">${measure.metric.label}</span> ${formatMetricValue(measure.baseline.value, measure.metric.unit)} <span aria-hidden="true">→</span> ${measure.best ? formatMetricValue(measure.best.value, measure.metric.unit) : "—"}${measure.changePercent === undefined ? nothing : html` <span class="dashboard-detail__change">${formatChangePercent(measure.changePercent, 1)}</span>`}</p>`}
  </section>`;
}

/** The mark a step's own status gives it: done, being worked on, still to do. The step in hand is a filled dot — the
 * radio glyph reads as a signal, not as work — and its line is the one that carries weight. */
const STEP_MARKS: Readonly<Record<ProgressStep["status"], unknown>> = {
  completed: icons.check,
  in_progress: icons.circle,
  pending: icons.circle,
};

/** How far the session's plan got, as the chat's own Task progress card draws it: one marked line per step with the
 * step in hand marked `aria-current`, or, for a card that lists no steps, its first line of notes. */
function planSection(card: ProgressCard) {
  const steps = card.steps;
  const note = firstNote(card);
  if (!steps.length && !note) return nothing;
  const completed = steps.filter((step) => step.status === "completed").length;
  return html`<section class="dashboard-detail__section" data-testid="dashboard-detail-plan">
    <h4 class="dashboard-detail__heading">Plan</h4>
    ${steps.length ? html`<p class="dashboard-detail__note">${completed} of ${steps.length} steps</p>
      <ul class="dashboard-detail__steps">${steps.map((step) => html`<li class="dashboard-detail__step" data-status=${step.status} aria-current=${step.status === "in_progress" ? "step" : nothing}>
        <span class="dashboard-detail__mark" aria-hidden="true">${STEP_MARKS[step.status]}</span><span>${step.step}</span>
      </li>`)}</ul>` : html`<p class="dashboard-detail__value">${note}</p>`}
  </section>`;
}

/** The plan the status board holds for a session whose runtime has written no progress card: its summary under the same
 * Plan heading, with the state word the board records beside it. The only board field the panel keeps — a plan is what
 * the operator opens the row to read, and the folded row's chips already say what else the board adds. */
function boardPlanSection(row: CoordinationSessionRow) {
  return html`<section class="dashboard-detail__section" data-testid="dashboard-detail-plan">
    <h4 class="dashboard-detail__heading">Plan</h4>
    <p class="dashboard-detail__value">${row.planSummary}</p>
    <p class="dashboard-detail__note">${COORDINATION_STATE_LABELS[row.state]}</p>
  </section>`;
}

/** The sessions working under this one, each linking into its own session, and how many the panel leaves out. */
function helpersSection(children: readonly SessionView[], props: DashboardProps) {
  if (!children.length) return nothing;
  const shown = children.slice(0, MAX_HELPERS);
  return html`<section class="dashboard-detail__section" data-testid="dashboard-detail-helpers">
    <h4 class="dashboard-detail__heading">Helpers</h4>
    <ul class="dashboard-detail__helpers">${shown.map((child) => html`<li data-testid="dashboard-row-child">
      ${sessionAnchor(child.id, "dashboard-detail__child", html`<span class="dashboard-detail__child-title">${child.title}</span><span class="dashboard-detail__child-status">${sessionStatusLabel(child)}</span>`, props)}
    </li>`)}</ul>
    ${children.length > shown.length ? html`<p class="dashboard-detail__note">+${children.length - shown.length} more</p>` : nothing}
  </section>`;
}

/** Whether the session stopped: a runtime that exited or was lost, or a turn that failed where the runtime still is. */
const isStopped = (session: SessionView) =>
  session.status === "error" || session.status === "disconnected" || (session.status === "idle" && session.runFailed);

/** Why the session stopped: the run's own words when one is on record, and otherwise the same fallback the row reads,
 * so the panel is never the emptier of the two. */
function failureSection(session: SessionView) {
  if (!isStopped(session)) return nothing;
  return html`<section class="dashboard-detail__section" data-testid="dashboard-detail-failure">
    <h4 class="dashboard-detail__heading">Why it stopped</h4>
    <p class="dashboard-detail__failure">${failureOf(session)}</p>
  </section>`;
}

/** What a row's own status says when it opens, in the chat's Run status shape: what the session is in one line, its
 * plan and the step in hand, its goal with the run it is measured against, the helpers working for it and, when it
 * stopped, why. Folded, none of it is built. */
function rowDetail(session: SessionView, props: DashboardProps, rows: ReadonlyMap<string, CoordinationSessionRow>, children: readonly SessionView[]) {
  const boardRow = rows.get(session.id);
  const plan = session.progress ? planSection(session.progress) : nothing;
  return html`<div class="dashboard-detail" id=${`dashboard-detail-${session.id}`} data-testid="dashboard-detail" role="group" aria-label=${`Status of ${session.title}`}>
    ${stateSection(session)}
    ${plan === nothing && boardRow?.planSummary ? boardPlanSection(boardRow) : plan}
    ${session.goal ? goalSection(session.goal) : nothing}
    ${helpersSection(children, props)}
    ${failureSection(session)}
  </div>`;
}

function sessionRow(lane: SessionLane, session: SessionView, props: DashboardProps, summary: SessionSummary, rows: ReadonlyMap<string, CoordinationSessionRow>, children: ReadonlyMap<string, readonly SessionView[]>) {
  const line = rowLine(lane.key, session, props);
  const chips = [...sessionChips(lane.key, session, summary), ...(lane.key === "flight" ? coordinationChips(rows.get(session.id), rows) : [])]
    .filter((entry) => entry !== nothing);
  const question = lane.key === "needs-you" && session.status === "waiting" ? session.question?.title?.trim() : undefined;
  const open = props.expandedRows.has(session.id);
  const detailId = `dashboard-detail-${session.id}`;
  const actions = rowActions(lane.key, session, props);
  // Archiving sets a flag, so a second press asks for the same thing: the button is never disabled by work in flight.
  const archive = lane.key === "ready" && props.onArchiveSession
    ? html`<button class="dashboard-row__archive" type="button" aria-label=${`Archive ${session.title}`} data-hui-tooltip=${`Archive ${session.title}`} @click=${() => props.onArchiveSession?.(session)}>${icons.archive}</button>`
    : nothing;
  return html`<li class="dashboard-row dashboard-row--${lane.key}" data-testid="dashboard-row" data-session-id=${session.id}>
    <div class="dashboard-row__head">
      ${sessionAnchor(session.id, "dashboard-row__title", html`<span class="dashboard-row__title-text">${question ? `“${question}”` : session.title}</span>`, props)}
      ${lane.key === "needs-you" && question ? html`<span class="dashboard-row__why" data-tone="waiting">Waiting for your answer</span>` : nothing}
      <div class="dashboard-row__tools">
        ${archive}
        <button class="dashboard-row__toggle" type="button" aria-expanded=${String(open)} aria-controls=${open ? detailId : nothing} aria-label=${`Status of ${session.title}`} @click=${() => props.onToggleRow(session.id)}>${open ? icons.chevronUp : icons.chevronDown}</button>
      </div>
    </div>
    ${rowReason(lane.key, session)}
    ${line.length ? html`<p class="dashboard-row__line">${question ? dotted([session.title, ...line]) : line}</p>` : nothing}
    ${chips.length ? html`<p class="dashboard-row__chips">${chips}</p>` : nothing}
    ${actions.length ? html`<div class="dashboard-row__actions">${actions}</div>` : nothing}
    ${open ? rowDetail(session, props, rows, children.get(session.id) ?? []) : nothing}
  </li>`;
}

/** One line of an ask's context: what it is called, and what it says. */
function contextLine(label: string, value: string) {
  return html`<div class="dashboard-ask__context-line"><span class="dashboard-ask__context-label">${label}</span><p class="dashboard-ask__context-value">${value}</p></div>`;
}

/** One question's name, as a screen reader reads it: its header when it has one, then the question it asks. */
const questionName = (question: AskCardQuestion): string => [question.header.trim(), question.question].filter(Boolean).join(": ");

/** The element a question's own controls name themselves by: its head, drawn once per question of a card. */
const questionHeadId = (ask: DurableAsk, index: number) => `dashboard-ask-${ask.id}-question-${index}`;

/** The id of the visible words of one question's box, which the box names itself by beside its head. */
const answerLabelId = (ask: DurableAsk, index: number) => `dashboard-ask-${ask.id}-words-${index}`;

/** The options one question offers as radio cards — or check cards, for a question that takes several — with the
 * recommended one marked. A card is a thumb-sized target at a phone's width: the whole row is the control. Two
 * questions of one card never read alike: the fieldset's legend names the question it belongs to. */
function askOptions(ask: DurableAsk, question: AskCardQuestion, draft: AskDraft, index: number, count: number, props: DashboardProps) {
  if (!question.options.length) return nothing;
  const busy = props.busyAskIds.has(ask.id);
  // Every question keeps its own radio group, and the one question of an ordinary ask keeps the name it always had.
  const name = `ask-${ask.id}-option${count > 1 ? `-${index}` : ""}`;
  return html`<fieldset class="dashboard-ask__choices"><legend class="dashboard-ask__legend">Your answer<span class="sr-only">: ${questionName(question)}</span></legend>
    ${question.options.map((option) => html`<label class="dashboard-option ${draft.selected.includes(option.id) ? "dashboard-option--selected" : ""}">
      <input type=${question.multiSelect ? "checkbox" : "radio"} name=${name} value=${option.id}
        .checked=${draft.selected.includes(option.id)} ?disabled=${busy} @change=${() => props.onSelectAskOption(ask.id, index, option.id)} />
      <span class="dashboard-option__body">
        <span class="dashboard-option__line"><span class="dashboard-option__label">${option.label}</span>${option.recommended ? html`<span class="dashboard-option__badge">Recommended</span>` : nothing}</span>
        ${option.description ? html`<span class="dashboard-option__description">${option.description}</span>` : nothing}
        ${option.consequence ? html`<span class="dashboard-option__consequence">${option.consequence}</span>` : nothing}
      </span>
    </label>`)}
  </fieldset>`;
}

/** Whether one question takes the operator's own words beside its options: every question that is not a choice of
 * options does, and an options question does when the ask takes free text at all. */
const takesWords = (ask: DurableAsk, question: AskCardQuestion) => question.input !== "options" || ask.freeText;

/** What the words box calls itself where the operator reads it: a question that offers options says its words are the
 * way round them, one that offers none says the words are the answer, and a slider's number names the unit it counts in
 * because a bare number cannot. */
function wordsLabel(question: AskCardQuestion): string {
  const label = question.options.length ? "Or answer in your own words" : "Your answer";
  return question.unit ? `${label} (${question.unit})` : label;
}

/** The box for the operator's own words on one question, which every question that takes them always offers beside its
 * options. A slider's answer is a number, so its box takes one from the range and step the question was asked with; a
 * long text's box says what to write in it. Neither takes more than the runtime records. */
function askTextInput(ask: DurableAsk, question: AskCardQuestion, draft: AskDraft, index: number, props: DashboardProps) {
  if (!takesWords(ask, question)) return nothing;
  const busy = props.busyAskIds.has(ask.id);
  const labelId = answerLabelId(ask, index);
  const value = live(draft.text);
  const onInput = (event: Event) => props.onAskText(ask.id, index, (event.target as HTMLInputElement).value);
  const field = question.input === "slider"
    ? html`<input type=number autocomplete="off" maxlength="4000" .value=${value} ?disabled=${busy} @input=${onInput}
        aria-labelledby=${`${labelId} ${questionHeadId(ask, index)}`}
        min=${question.min ?? nothing} max=${question.max ?? nothing} step=${question.step ?? nothing} />`
    : html`<input type=text autocomplete="off" maxlength="4000" .value=${value} ?disabled=${busy} @input=${onInput}
        aria-labelledby=${`${labelId} ${questionHeadId(ask, index)}`}
        placeholder=${question.placeholder ?? nothing} />`;
  return html`<label class="dashboard-ask__text">
    <span class="dashboard-ask__text-label" id=${labelId}>${wordsLabel(question)}</span>
    ${field}
  </label>`;
}

/** One question's own words on a card: its header when it has one, and the question it asks, under one id that its own
 * fieldset and its own words box name themselves by, so a reader is told which question a control answers. A number the
 * question names that the session opened is a link to that pull request, named by the number the sentence says — the
 * whole reference rides its tooltip, so the question still reads as the words it was asked with — and the words around
 * it are drawn as they were. */
function askQuestionHead(ask: DurableAsk, question: AskCardQuestion, index: number, pullRequests: readonly SessionPullRequest[]) {
  const header = question.header.trim();
  return html`<div class="dashboard-ask__question-head" id=${questionHeadId(ask, index)}>${header ? html`<p class="dashboard-ask__question-header">${header}</p>` : nothing}
    <p class="dashboard-ask__question">${pullRequestMentions(question.question, pullRequests).map((mention) => "text" in mention
      ? mention.text
      : html`<a class="dashboard-ask__link" href=${mention.pullRequest.url} target="_blank" rel="noreferrer noopener"
        data-hui-tooltip=${pullRequestAccessibleLabel(mention.pullRequest)}>#${mention.pullRequest.number}</a>`)}</p></div>`;
}

/** One question of a card that draws several: its header, its question, its own options and its own words box, kept
 * together so the answer to one question never reads as the answer to the next. */
function askQuestionBlock(ask: DurableAsk, question: AskCardQuestion, draft: AskDraft, index: number, count: number, props: DashboardProps, pullRequests: readonly SessionPullRequest[]) {
  return html`<div class="dashboard-ask__question-block">
    ${askQuestionHead(ask, question, index, pullRequests)}
    ${askOptions(ask, question, draft, index, count, props)}
    ${askTextInput(ask, question, draft, index, props)}
  </div>`;
}

/**
 * Where a card is among its questions, drawn above the one question it shows: *Step n of m* and one segment per
 * question, the ones already passed done, the one showing current and the rest still to come. A card with one question is
 * never on a step, so it draws none of this.
 */
function askStepper(step: number, count: number) {
  return html`<div class="dashboard-ask__stepper" data-testid="dashboard-ask-stepper">
    <p class="dashboard-ask__step-label">STEP ${step + 1} OF ${count}</p>
    <div class="dashboard-ask__progress" role="progressbar" aria-label=${`Step ${step + 1} of ${count}`}
      aria-valuemin="1" aria-valuemax=${count} aria-valuenow=${step + 1}>
      ${Array.from({ length: count }, (_, index) => html`<span class="dashboard-ask__segment"
        data-state=${index < step ? "done" : index === step ? "current" : "todo"}></span>`)}
    </div>
  </div>`;
}

/** The two buttons a question that asks yes or no takes, which is what a runtime's own confirm is: it offers no option
 * and takes no words, so there is nothing left to send. */
function askConfirm(ask: DurableAsk, props: DashboardProps) {
  const busy = props.busyAskIds.has(ask.id);
  return html`<fieldset class="dashboard-ask__choices dashboard-ask__choices--confirm"><legend class="dashboard-ask__legend">Your answer</legend>
    <div class="dashboard-ask__confirm">
      <button class="btn btn--sm dashboard-ask__confirm-yes" type="button" ?disabled=${busy} @click=${() => props.onAnswerAsk(ask, true)}>${busy ? "Sending…" : "Yes"}</button>
      <button class="btn btn--sm dashboard-ask__confirm-no" type="button" ?disabled=${busy} @click=${() => props.onAnswerAsk(ask, false)}>No</button>
    </div>
  </fieldset>`;
}

/** The card's own height, taken as the press on it lands: the render that follows swaps the card's body for its
 * confirmation, and the fold has to start where the operator was reading. */
function measureAskCard(event: Event): void {
  const card = event.currentTarget as HTMLElement;
  card.style.setProperty("--dashboard-ask-height", `${card.getBoundingClientRect().height}px`);
}

/** What a delivered card says in place of its question and its actions: the head above still names what was decided, so
 * one row saying it was is all that is left to read while the card folds away. It keeps the `role="status"`: nothing
 * around the Dashboard's cards is a live region. */
function askResolved(words: string) {
  return html`<p class="dashboard-ask__resolved" role="status">
    <span class="dashboard-ask__resolved-mark" aria-hidden="true">${icons.check}</span>
    <span class="dashboard-ask__resolved-label">${words}</span>
  </p>`;
}

/** One decision waiting on the operator, answered where it is written. The session that asked it is looked up once, so
 * the card can link what that session opened: a chip per pull request in its head, and every `#<n>` of its question. */
function askCard(ask: DurableAsk, props: DashboardProps, sessions: ReadonlyMap<string, SessionView>) {
  const busy = props.busyAskIds.has(ask.id);
  const resolved = props.resolvingAskIds.get(ask.id);
  const expanded = props.expandedAskIds.has(ask.id);
  const focused = props.focusedAskId === ask.id;
  const questions = askCardQuestions(ask);
  const drafts = askDrafts(ask, props.askDraftsByAsk);
  // A question that offers no option and takes no words asks yes or no, which is what a runtime's own confirm does.
  const confirm = !ask.questions?.length && ask.options.length === 0 && !ask.freeText;
  const canSend = questions.some((question, index) => askQuestionAnswered(question, drafts[index]));
  // One question draws the card it always drew; several are stepped through, the chat's own card's way, so the card
  // shows one question at a time and sends every answer together from the last one.
  const several = questions.length > 1;
  const step = askStep(ask, props.askStepByAsk);
  const last = step === questions.length - 1;
  // A question still blank anywhere holds the card back, so its complaint names the first of them even when the card is
  // not on that question: **Next** walks past it, **Send Answer** says which one it waits on.
  const askError = props.askErrorByAsk.get(ask.id) ?? "";
  const contextId = `dashboard-ask-context-${ask.id}`;
  // A card the board raised from a live question often has nothing but its question: the panel says so rather than
  // drawing an empty box, and the toggle still opens it.
  const hasContext = Boolean(ask.blocks || ask.originRequest || ask.why || ask.evidence.length || ask.planMarkdown);
  const group = ask.group ? sessionGroupLabel(ask.group) : nothing;
  // The record a card carries leads, as it always has; a card carrying none links what the session that asked opened.
  const pullRequests = sessions.get(ask.sessionId)?.pullRequests ?? [];
  const pr = ask.prLabel
    ? ask.prUrl
      ? html`<a class="dashboard-chip dashboard-chip--pr" href=${ask.prUrl} target="_blank" rel="noreferrer noopener">${ask.prLabel}</a>`
      : chip("pr", ask.prLabel)
    : pullRequests.map((pullRequest) => pullRequestChip(pullRequest));
  return html`<li class="dashboard-ask dashboard-ask--${ask.kind} ${focused ? "dashboard-ask--focused" : ""}" data-testid="dashboard-ask"
    data-ask-id=${ask.id} data-kind=${ask.kind} data-focused=${String(focused)} data-resolved=${resolved === undefined ? nothing : "true"}
    @click=${measureAskCard}>
    <div class="dashboard-ask__head">
      <span class="dashboard-chip dashboard-chip--kind" data-kind=${ask.kind}>${ASK_KIND_LABELS[ask.kind]}</span>
      ${sessionAnchor(ask.sessionId, "dashboard-ask__session", ask.sessionTitle, props)}
      ${group === nothing ? nothing : html`<span class="dashboard-ask__group">${group}</span>`}
      ${pr}
      ${ago("waiting", ask.createdAt, props.now)}
      ${resolved === undefined ? html`<button class="dashboard-ask__context-toggle" type="button" aria-expanded=${String(expanded)} aria-controls=${contextId}
        @click=${() => props.onToggleAskContext(ask.id)}>${expanded ? "Hide context" : "Context"}</button>` : nothing}
    </div>
    ${ask.title.trim() && ask.title.trim() !== ask.question.trim() ? html`<p class="dashboard-ask__title">${ask.title}</p>` : nothing}
    ${resolved === undefined ? html`
    ${several ? nothing : askQuestionHead(ask, questions[0]!, 0, pullRequests)}
    ${ask.answerText && !expanded ? html`<p class="dashboard-ask__answered">Answered “${ask.answerText}” and not delivered yet.</p>` : nothing}
    ${expanded ? html`<div class="dashboard-ask__context" id=${contextId}>
      ${hasContext ? nothing : html`<p class="dashboard-ask__context-value">Nothing else is recorded on this card yet.</p>`}
      ${ask.blocks ? contextLine("Blocks", ask.blocks) : nothing}
      ${ask.originRequest ? contextLine("You asked", ask.originRequest) : nothing}
      ${ask.why ? contextLine("Why", ask.why) : nothing}
      ${ask.evidence.length ? html`<div class="dashboard-ask__context-line"><span class="dashboard-ask__context-label">Evidence</span><p class="dashboard-ask__chips">${ask.evidence.map((evidence) => evidence.href
        ? html`<a class="dashboard-chip dashboard-chip--evidence" href=${evidence.href} target="_blank" rel="noreferrer noopener" data-hui-tooltip=${evidence.detail ?? nothing}>${evidence.label}</a>`
        : chip("evidence", evidence.label, undefined, evidence.detail))}</p></div>` : nothing}
      ${ask.planMarkdown ? html`<div class="dashboard-ask__context-line"><span class="dashboard-ask__context-label">Plan</span><pre class="dashboard-ask__plan" data-testid="dashboard-ask-plan" tabindex="0">${ask.planMarkdown}</pre></div>` : nothing}
    </div>` : nothing}
    ${confirm ? askConfirm(ask, props) : several
      ? html`${askStepper(step, questions.length)}${askQuestionBlock(ask, questions[step]!, drafts[step]!, step, questions.length, props, pullRequests)}`
      : html`${askOptions(ask, questions[0]!, drafts[0]!, 0, questions.length, props)}${askTextInput(ask, questions[0]!, drafts[0]!, 0, props)}`}
    <div class="dashboard-ask__actions">
      ${confirm ? nothing : html`
        ${step > 0 ? html`<button class="btn btn--sm dashboard-ask__back" type="button" @click=${() => props.onAskStep(ask.id, step - 1)}>Back</button>` : nothing}
        ${several && !last ? html`<button class="btn btn--sm dashboard-ask__next" type="button" @click=${() => props.onAskStep(ask.id, step + 1)}>Next <span class="dashboard-ask__arrow" aria-hidden="true">→</span></button>` : nothing}
        ${last ? html`<button class="btn btn--sm dashboard-ask__send" type="button" ?disabled=${!canSend || busy}
          @click=${() => props.onAnswerAsk(ask)}>${busy ? "Sending…" : "Send Answer"}</button>` : nothing}`}
      ${sessionAnchor(ask.sessionId, "dashboard-action dashboard-action--link", "Open session", props, `Open ${ask.sessionTitle}`)}
      ${DISMISSIBLE_KINDS.has(ask.kind) ? html`<button class="btn btn--sm dashboard-ask__dismiss" type="button" ?disabled=${busy}
        @click=${() => props.onDismissAsk(ask)}>Dismiss</button>` : nothing}
    </div>
    ${askError ? html`<p class="dashboard-ask__error" role="alert">${askError}</p>` : nothing}
    ${ask.deliveryError ? html`<p class="dashboard-ask__error" role="alert">${ask.deliveryError}</p>` : nothing}
    ${ask.state === "answered" ? html`<p class="dashboard-ask__note">Your answer is recorded. It reached no session yet, so the card stays.</p>` : nothing}` : askResolved(resolved)}
  </li>`;
}

/** A choice's name as its picker shows it: at most CHOICE_NAME characters, ending in an ellipsis, so the count drawn
 * after it always fits. Only the label shortens: the value keeps the whole name, so the choice still filters by it. */
function choiceName(label: string): string {
  return label.length > CHOICE_NAME ? `${label.slice(0, CHOICE_NAME - 1)}…` : label;
}

/** One picker's choices: every value with the count it would show, under the one that filters nothing. A real value
 * carries `CHOICE`, because the sentinel is a string a group or a worker can have too; the sentinel names no value,
 * so its own label is never shortened. */
function filterPicker(label: string, all: string, value: string, options: readonly FilterOption[], onChange: (value: string) => void) {
  return renderSettingsPicker(label, value === "" ? ALL : `${CHOICE}${value}`, [
    { value: ALL, label: all },
    ...options.map((option) => ({ value: `${CHOICE}${option.value}`, label: `${choiceName(option.label)} (${option.count})` })),
  ], (next) => onChange(next === ALL ? "" : next.slice(CHOICE.length)), { showOptionTooltips: false });
}

function filterBar(props: DashboardProps, choices: FilterOptions) {
  const { filters } = props;
  return html`<div class="dashboard-filters" data-testid="dashboard-filters">
    <div class="data-table-search dashboard-filters__search">
      <input type="search" aria-label="Search sessions" placeholder="Search title, project or decision" autocomplete="off"
        .value=${live(filters.query)} @input=${(event: Event) => props.onFilters({ query: (event.target as HTMLInputElement).value })} />
    </div>
    <div class="dashboard-filters__field">${filterPicker("Group", "All groups", filters.group, choices.groups, (group) => props.onFilters({ group }))}</div>
    <div class="dashboard-filters__field">${filterPicker("Status", "All statuses", filters.status, choices.statuses, (status) => props.onFilters({ status: status as SessionStatus }))}</div>
    <div class="dashboard-filters__field">${filterPicker("Worker", "Every machine", filters.worker, choices.workers, (worker) => props.onFilters({ worker }))}</div>
    ${hasFilters(filters) ? html`<button class="btn btn--sm dashboard-filters__clear" type="button" @click=${props.onClearFilters}>Clear</button>` : nothing}
  </div>`;
}

/** How many of the sessions in flight pass the filters, and how many decisions wait beside them. */
function countLine(props: DashboardProps, summary: SessionSummary) {
  const sessions = summary.total === 1 ? "session" : "sessions";
  // The counters travel, so the line they sit in is read once as the number they settle on.
  return html`<p class="dashboard-count" role="status" data-testid="dashboard-count">
    <strong class="dashboard-count__matched" aria-hidden="true"><hui-count .value=${summary.matched} .format=${whole}>${summary.matched}</hui-count> of <hui-count .value=${summary.total} .format=${whole}>${summary.total}</hui-count> ${sessions}</strong>
    <span class="sr-only">${summary.matched} of ${summary.total} ${sessions}</span>
    ${summary.asks ? html`<span class="dashboard-count__asks">· ${summary.asks} ${summary.asks === 1 ? "decision" : "decisions"}</span>` : nothing}
    ${props.sessionsLoading && summary.total > 0 ? html`<span class="dashboard-count__updating" data-testid="dashboard-updating">Updating…</span>` : nothing}
  </p>`;
}

/** What each lane holds, in lane order; a lane with nothing in it reads muted. */
function statStrip(summary: SessionSummary) {
  return html`<ul class="dashboard-stats" data-testid="dashboard-stats">${summary.lanes.map((lane) => html`
    <li class="dashboard-stat${lane.rows.length ? "" : " dashboard-stat--zero"}" data-lane=${lane.key}>
      <strong class="dashboard-stat__count"><hui-count .value=${lane.rows.length} .format=${whole}>${lane.rows.length}</hui-count></strong><span class="dashboard-stat__label">${lane.label}</span>
    </li>`)}</ul>`;
}

function emptyState(props: DashboardProps, summary: SessionSummary) {
  if (!hasFilters(props.filters)) {
    return html`<p class="dashboard-empty" data-testid="dashboard-empty">${summary.total ? "No sessions in flight." : "No sessions yet."}</p>`;
  }
  return html`<div class="dashboard-empty-state" data-testid="dashboard-empty">
    <p class="dashboard-empty">No sessions match these filters.</p>
    <button class="btn btn--sm" type="button" @click=${props.onClearFilters}>Clear filters</button>
  </div>`;
}

function laneSection(lane: SessionLane, props: DashboardProps, summary: SessionSummary, rows: ReadonlyMap<string, CoordinationSessionRow>, children: ReadonlyMap<string, readonly SessionView[]>, sessions: ReadonlyMap<string, SessionView>) {
  const id = `dashboard-list-${lane.key}`;
  const focusedBeyond = props.focusedAskId !== null && lane.rows.slice(DASHBOARD_ROWS).some((row) => row.kind === "ask" && row.ask.id === props.focusedAskId);
  const expanded = props.expandedLists.has(lane.key) || focusedBeyond;
  const shown = expanded ? lane.rows : lane.rows.slice(0, DASHBOARD_ROWS);
  const draw = (row: DashboardRow) => row.kind === "ask" ? askCard(row.ask, props, sessions) : sessionRow(lane, row.session, props, summary, rows, children);
  return html`<section class="dashboard-lane" data-testid=${`dashboard-lane-${lane.key}`} data-lane=${lane.key}>
    <header class="dashboard-lane__head">
      <h3 class="dashboard-lane__title"><span class="dashboard-lane__dot" aria-hidden="true"></span>${lane.label}</h3>
      <span class="settings-count">${lane.rows.length}</span>
    </header>
    <ul class="dashboard-rows" id=${id}>${shown.map(draw)}</ul>
    ${lane.rows.length > DASHBOARD_ROWS ? html`<button class="dashboard-more" type="button" aria-controls=${id} aria-expanded=${String(expanded)} @click=${() => props.onToggleList(lane.key)}>${expanded ? "Show fewer" : `Show all ${lane.rows.length}`}</button>` : nothing}
  </section>`;
}

/** The first view: the three lanes of work, narrowed and counted. */
function workSection(props: DashboardProps) {
  const summary = summarizeSessions(props.groups, props.filters, props.board?.asks ?? []);
  // Each choice counts what picking it would show, so the pickers need the filters that are on.
  const choices = filterOptions(props.groups, props.filters, props.board?.asks ?? []);
  const rows = coordinationRowBySession(props.board);
  // The open rows' helpers come from one index, built only while a row is marked open: a folded page walks no session
  // twice, and never once per row.
  const children = props.expandedRows.size ? childIndex(props.groups) : NO_CHILDREN;
  // A card links the pull requests its own session opened, from one index built only while a lane holds a card: a page
  // with none walks no session at all.
  const sessions = summary.lanes.some((lane) => lane.rows.some((row) => row.kind === "ask")) ? sessionIndex(props.groups) : NO_SESSIONS;
  const lanes = summary.lanes.filter((lane) => lane.rows.length);
  const empty = summary.lanes.every((lane) => lane.rows.length === 0)
    ? props.sessionsLoading && summary.total === 0
      ? html`<p class="dashboard-empty" role="status">Reading sessions…</p>`
      : emptyState(props, summary)
    : nothing;
  const actionError = props.actionError ? html`<div class="callout danger dashboard-callout" role="alert" data-testid="dashboard-action-error">${props.actionError}<button class="btn btn--sm" type="button" @click=${props.onDismissActionError}>Dismiss</button></div>` : nothing;
  const archivedCount = props.groups.flatMap((group) => group.sessions).filter((session) => session.archived && !session.subagent && !session.bot).length;
  const archivedFooter = archivedCount && props.onOpenArchived
    ? html`<p class="dashboard-archived" data-testid="dashboard-archived">
        <span>${archivedCount} archived session${archivedCount === 1 ? "" : "s"} kept on disk.</span>
        <button class="btn btn--sm" type="button" @click=${props.onOpenArchived}>Recover in Sessions</button>
      </p>`
    : nothing;
  return html`<section class="settings-section dashboard-page__work" data-testid="dashboard-work">
    ${props.sessionsError ? html`<div class="callout danger dashboard-callout" role="alert">${props.sessionsError}</div>` : nothing}
    ${props.boardError ? html`<div class="callout warning dashboard-callout" role="alert" data-testid="dashboard-board-error">Could not read the status board: ${props.boardError}</div>` : nothing}
    ${summary.total || summary.asks || hasFilters(props.filters) ? filterBar(props, choices) : nothing}
    ${countLine(props, summary)}
    ${statStrip(summary)}
    ${actionError}
    ${empty}
    ${lanes.map((lane) => laneSection(lane, props, summary, rows, children, sessions))}
    ${archivedFooter}
  </section>`;
}

/** The live Agent & Bot Tree view: connects bots to started sessions and sessions to subagents, filtered by group/status/worker.
 * Live work draws first; finished branches fold behind `Show N finished` unless a filter or search is active, which
 * draws the whole filtered forest so a match that already finished is never hidden. */
function treeSection(props: DashboardProps) {
  const { filters } = props;
  const query = filters.query.trim().toLowerCase();
  const sourceGroups = props.allGroups ?? props.groups;
  const filteredGroups = sourceGroups
    .filter((group) => !filters.group || group.label === filters.group)
    .map((group) => ({
      ...group,
      sessions: group.sessions.filter((session) => !filters.worker || (session.worker?.id ?? "gateway") === filters.worker),
    }));
  const fullForest = buildAgentForest(filteredGroups, props.board);
  const matchesTree = (node: ReturnType<typeof buildAgentForest>[number]): boolean => {
    const selfOk = (!filters.status || node.session.status === filters.status)
      && (!query || node.session.title.toLowerCase().includes(query) || node.session.group.toLowerCase().includes(query));
    return selfOk || node.children.some(matchesTree);
  };
  const forest = filters.status || query ? fullForest.filter(matchesTree) : fullForest;
  const live = pruneFinishedForest(forest);
  const filtering = hasFilters(filters);
  const shown = filtering || props.treeShowFinished ? forest : live.forest;
  const totals = forestTotals(shown);
  // Folding finished trees can empty the view while the toggle still holds them, which the empty state names.
  const emptyText = filtering
    ? "No agent or bot trees match these filters."
    : shown.length === 0 && !props.treeShowFinished && live.hidden > 0
      ? "No live agents or bots right now. Use Show finished to see finished work."
      : "No active agents or bots yet.";
  const choices = filterOptions(props.groups, props.filters, props.board?.asks ?? []);
  return html`<section class="settings-section dashboard-tree" data-testid="dashboard-tree">
    ${props.sessionsError ? html`<div class="callout danger dashboard-callout" role="alert">${props.sessionsError}</div>` : nothing}
    ${forest.length || hasFilters(props.filters) ? filterBar(props, choices) : nothing}
    <div class="av-surface">
      <header class="av-surface__head" data-testid="dashboard-tree-summary">
        <span class="av-surface__title"><strong>Agents</strong></span>
        <span class="av-surface__stats">
          <span>${totals.total} ${totals.total === 1 ? "agent" : "agents"} · ${shown.length} ${shown.length === 1 ? "tree" : "trees"}</span>
          ${totals.active ? html`<span class="av-pill av-pill--running">${totals.active} running</span>` : nothing}
          ${totals.waiting ? html`<span class="av-pill av-pill--warn">${totals.waiting} waiting</span>` : nothing}
          ${totals.failed ? html`<span class="av-pill av-pill--danger">${totals.failed} failed</span>` : nothing}
          ${!filtering && live.hidden > 0
            ? html`<button type="button" class="btn btn--sm btn--ghost" data-testid="dashboard-tree-finished"
                aria-expanded=${String(props.treeShowFinished)}
                @click=${() => props.onTreeShowFinished()}>${props.treeShowFinished ? "Hide finished" : `Show ${live.hidden} finished`}</button>`
            : nothing}
        </span>
      </header>
      <hui-agent-tree
        .roots=${shown}
        .now=${props.now}
        emptyText=${emptyText}
        .onOpenSession=${props.onOpenSession}
      ></hui-agent-tree>
    </div>
  </section>`;
}

/** The page's views, in strip order: the work in flight, the live agent & bot tree, and the machines that run it. */
function viewTabs(props: DashboardProps): readonly HuiTab[] {
  const waiting = summarizeSessions(props.groups, props.filters, props.board?.asks ?? []).lanes[0]?.rows.length ?? 0;
  const tab = (value: DashboardTab, label: unknown): HuiTab => ({
    value,
    label,
    boxClass: `dashboard-tab ${props.tab === value ? "dashboard-tab--active" : ""}`,
    buttonClass: "dashboard-tab__select",
    labelClass: "dashboard-tab__label",
  });
  return [
    tab("work", html`Work${waiting ? html`<span class="settings-count dashboard-tab__count" data-testid="dashboard-tab-count">${waiting}</span>` : nothing}`),
    tab("tree", "Tree"),
    tab("host", "Host metrics"),
  ];
}

export function renderDashboard(props: DashboardProps): TemplateResult {
  return html`<header class="content-header content-header--settings"><div><div class="page-title" data-testid="page-title">Dashboard</div></div></header>
    <main class="settings-page settings-page--wide dashboard-page" data-testid="dashboard">
      <hui-tabs class="dashboard-tabs" aria-label="Dashboard views" .value=${props.tab} .tabs=${viewTabs(props)}
        @hui-tab-select=${(event: CustomEvent<{ value: string }>) => {
          const next = event.detail.value;
          props.onTab(next === "host" || next === "tree" ? next : "work");
        }}></hui-tabs>
      ${props.tab === "host" ? activitySection(props) : props.tab === "tree" ? treeSection(props) : workSection(props)}
    </main>`;
}
