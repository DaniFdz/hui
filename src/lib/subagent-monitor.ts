/**
 * The Agent Monitor's model: what one helper's card inside the Run status popover says and how it reads — its state
 * word and pill, its role line and cost, the lane it is doing now, the proportional step strip, the finished steps
 * newest first with their facts, and the distinct tool marks a folded bar shows. Presentation belongs to
 * `components/subagent-monitor.ts`, which draws these values; nothing here reads the DOM or a clock, `now` is passed in.
 */
import type { SubagentStep, SubagentTaskView } from "../api/schema/session-events.ts";
import { isSubagentActive, subagentElapsed, type SubagentTiming } from "./subagent-activity.ts";
import { CLI_MARKS, KIND_GLYPHS, type ToolMark, type ToolMarkKind } from "./tool-marks.ts";

/** What one helper's card is: a child with a question for the operator reads as "waiting", never as plain running. */
export type MonitorState = "queued" | "running" | "waiting" | "finished" | "failed" | "cancelled";

const STATE_LABELS: Record<MonitorState, string> = {
  queued: "Queued",
  running: "Running",
  waiting: "Needs you",
  finished: "Finished",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** A step's own state word, as the details panel's facts print it. */
const STEP_STATE_TEXT: Record<MonitorStepState, string> = { running: "Running", done: "Done", failed: "Failed" };

export type MonitorStepState = "running" | "done" | "failed";

/** One fact cell of the open step's panel: Started, Took, Share and State. */
export type MonitorStepFact = { label: string; value: string };

/** One tool call the child made, read into everything the strip, the rows and the details panel print. */
export type MonitorStep = {
  id: string;
  tool: string;
  kind: SubagentStep["kind"];
  mark: string | undefined;
  label: string;
  detail: string | undefined;
  output: string | undefined;
  state: MonitorStepState;
  stateText: string;
  /** What a row or the strip's own name prints for the step's time: `Failed`, a duration, or a live clock. */
  timeText: string;
  /** The strip's proportional weight: the measured duration, or 1 while it is unknown or zero. */
  weight: number;
  /** The step's share of the strip, in whole percent. */
  sharePercent: number;
  /** `+m:ss` from the child's start, or an em dash when either time is unknown. */
  started: string;
  /** Its duration, `Failed` or an em dash. */
  took: string;
  facts: readonly MonitorStepFact[];
  /** The row's accessible name: `${label} – details`. */
  rowLabel: string;
  /** The details panel's close control: `${label} – close details`. */
  closeLabel: string;
  /** The distinct-mark key this step's tile belongs to (`cli:git`, `read`, …). */
  markKey: string;
  /** The mark its tile and a folded bar draw. */
  glyph: ToolMark;
  /** What a folded bar's mark tooltip names: the CLI binary, or the tool's own name. */
  markLabel: string;
};

/** A distinct tool mark a folded card shows, with the newest step that used it. */
export type MonitorMark = {
  key: string;
  glyph: ToolMark;
  /** Hover and focus detail: `Reading foo.ts · 1.7s`. */
  tip: string;
};

/** One segment of the proportional time strip, in the order the calls ran. */
export type MonitorSegment = { id: string; state: MonitorStepState; weight: number };

export type MonitorStrip = {
  /** The strip's own name, listing each step and its duration. */
  label: string;
  segments: readonly MonitorSegment[];
};

/** The lane under the card's header: the one line the child is doing now, or how it ended. */
export type MonitorWell = {
  tile: "step" | "think" | "waiting" | "finished" | "failed" | "cancelled" | "queued";
  /** The running call a step lane carries its tile and label from. */
  step?: MonitorStep;
  label: string;
  /** The line under the label: a finished child's outcome, a stopped one's error. */
  note?: string;
  /** `m:ss` (or `h:mm:ss`) while the child is live. */
  clock?: string;
  /** The label shimmers: the child is still doing this. */
  live: boolean;
};

export type SubagentMonitorModel = {
  title: string;
  /** The face tile's letter: the title's first character, uppercased. */
  initial: string;
  /** `Subagent · <short model>`, or `Subagent` when no model is known. */
  role: string;
  state: MonitorState;
  stateLabel: string;
  cost: string | undefined;
  /** The child is still working: the pill and the lane shimmer. */
  live: boolean;
  clock: string | undefined;
  /** The live activity the card's labels carry after the state word, or nothing once the child settled. */
  current: string | undefined;
  /** `${title}: ${stateLabel}${current ? ` – ${current}` : ""}`: the expanded region's name. */
  regionLabel: string;
  /** The folded bar's name: `${regionLabel} – expand`. */
  foldedLabel: string;
  /** `Open subagent ${title}${elapsed ? `, ${elapsed}` : ""}`: the Open control's name, as the old row had it. */
  openLabel: string;
  well: MonitorWell;
  /** Every step the child made, oldest first: the strip and the details panel read this order. */
  steps: readonly MonitorStep[];
  /** The finished and failed steps only, newest first: the rows under the strip. */
  rows: readonly MonitorStep[];
  /** More rows than the three the list shows, so it scrolls and takes focus. */
  stepsScroll: boolean;
  /** `${finished}/${total}`, or nothing while no call has started. */
  stepCount: string | undefined;
  strip: MonitorStrip | undefined;
  /** Up to four distinct tool marks, then the count the rest make. */
  marks: readonly MonitorMark[];
  extraMarks: number;
};

/** The child's state: queued waits for a slot, an active child with a pending question needs the operator. */
export function monitorState(task: Pick<SubagentTaskView, "status" | "waiting">): MonitorState {
  if (task.status === "queued") return "queued";
  if (isSubagentActive(task.status)) return task.waiting?.trim() ? "waiting" : "running";
  if (task.status === "completed") return "finished";
  if (task.status === "cancelled") return "cancelled";
  return "failed";
}

export function monitorStateLabel(state: MonitorState): string {
  return STATE_LABELS[state];
}

/** A cost in USD: `$0.00` at zero, below a tenth of a cent reads `<$0.001`, three decimals under a dollar and two above. */
export function monitorCost(cost: number | undefined): string | undefined {
  if (typeof cost !== "number" || !Number.isFinite(cost)) return undefined;
  if (cost <= 0) return "$0.00";
  if (cost < 0.001) return "<$0.001";
  if (cost < 1) return `$${cost.toFixed(3)}`;
  return `$${cost.toFixed(2)}`;
}

/** The role line under the name: the child's model, shortened to its last path segment. */
export function monitorRole(model: string | undefined): string {
  const name = (model ?? "").trim().split("/").at(-1) ?? "";
  return name ? `Subagent · ${name}` : "Subagent";
}

/** The face tile's letter. */
export function monitorInitial(title: string): string {
  const first = [...title.trim()][0] ?? "?";
  return first.toUpperCase();
}

/** A ticking clock: `m:ss`, and `h:mm:ss` once it has run an hour. */
export function monitorClock(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/** A step's measured duration: `340ms` under a second, one decimal under ten, whole seconds under a minute, then `1m 2s`. */
export function formatStepDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) {
    const rounded = Math.round(ms);
    return rounded < 1000 ? `${rounded}ms` : "1.0s";
  }
  if (ms < 10_000) {
    const tenths = Math.round(ms / 100);
    return tenths >= 100 ? "10s" : `${(tenths / 10).toFixed(1)}s`;
  }
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
  return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

/** How long a step has taken: a running step counts to `now`, a settled one reports its own measurement. */
export function stepDurationMs(step: Pick<SubagentStep, "state" | "startedAt" | "tookMs">, now: number): number | undefined {
  if (step.state === "running") {
    return typeof step.startedAt === "number" && Number.isFinite(step.startedAt) ? Math.max(0, now - step.startedAt) : undefined;
  }
  return typeof step.tookMs === "number" && Number.isFinite(step.tookMs) ? Math.max(0, step.tookMs) : undefined;
}

/** How long the child has run: to `now` while active, to its own end once settled. */
export function monitorElapsedMs(task: SubagentTiming, now: number): number | undefined {
  const start = Date.parse(task.startedAt);
  if (!Number.isFinite(start)) return undefined;
  const endSource = isSubagentActive(task.status) ? undefined : task.endedAt ?? task.updatedAt;
  const end = endSource ? Date.parse(endSource) : now;
  if (!Number.isFinite(end)) return undefined;
  return Math.max(0, end - start);
}

/** One line, capped so a long summary cannot grow the card's DOM; CSS ellipsizes what the cap keeps. */
function oneLine(text: string | undefined, max = 280): string | undefined {
  const line = (text ?? "").replace(/\s+/gu, " ").trim();
  if (!line) return undefined;
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** The mark a step's tile draws: a command's CLI mark, else the glyph of the kind of call it is. */
function stepGlyph(step: SubagentStep): { key: string; glyph: ToolMark; label: string } {
  const name = (step.mark ?? "").trim().toLowerCase() || step.tool.trim().toLowerCase();
  if (step.kind === "run") {
    const cli = CLI_MARKS[name];
    if (cli) return { key: `cli:${name === "gh" ? "git" : name}`, glyph: cli, label: name };
    return { key: "run", glyph: { glyph: KIND_GLYPHS.run }, label: name || "command" };
  }
  const kind: ToolMarkKind = step.kind === "think" ? "other" : step.kind;
  return { key: kind, glyph: { glyph: KIND_GLYPHS[kind] }, label: name || step.tool };
}

/** The child's start as epoch ms, when it parses. */
function startedMs(task: SubagentTiming): number | undefined {
  const start = Date.parse(task.startedAt);
  return Number.isFinite(start) ? start : undefined;
}

/** Every step, read into the values the strip, the rows and the details panel print. */
function readSteps(task: SubagentTaskView, steps: readonly SubagentStep[], now: number): MonitorStep[] {
  const taskStart = startedMs(task);
  const durations = steps.map((step) => stepDurationMs(step, now));
  const weights = durations.map((ms) => Math.max(ms ?? 0, 1));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return steps.map((step, index) => {
    const weight = weights[index]!;
    const duration = durations[index];
    const mark = stepGlyph(step);
    const state = step.state;
    const timeText = state === "failed" ? "Failed" : duration !== undefined ? formatStepDuration(duration) : "—";
    // A running call has taken nothing yet: its duration is only what the strip and the share count so far.
    const took = state === "failed" ? "Failed" : state === "running" || duration === undefined ? "—" : formatStepDuration(duration);
    const started = typeof step.startedAt === "number" && taskStart !== undefined && Number.isFinite(step.startedAt)
      ? `+${monitorClock(step.startedAt - taskStart)}`
      : "—";
    const sharePercent = total > 0 ? Math.round((weight / total) * 100) : 0;
    const stateText = STEP_STATE_TEXT[state];
    return {
      id: step.id,
      tool: step.tool,
      kind: step.kind,
      mark: step.mark,
      label: step.label,
      detail: step.detail?.trim() || undefined,
      output: step.output?.trim() || undefined,
      state,
      stateText,
      timeText,
      weight,
      sharePercent,
      started,
      took,
      facts: [
        { label: "Started", value: started },
        { label: "Took", value: took },
        { label: "Share", value: `${sharePercent}%` },
        { label: "State", value: stateText },
      ],
      rowLabel: `${step.label} – details`,
      closeLabel: `${step.label} – close details`,
      markKey: mark.key,
      glyph: mark.glyph,
      markLabel: mark.label,
    } satisfies MonitorStep;
  });
}

/** The lane under the header, by the state the card is in. */
function readWell(task: SubagentTaskView, state: MonitorState, steps: readonly MonitorStep[], elapsed: string | undefined, clock: string | undefined): MonitorWell {
  if (state === "queued") return { tile: "queued", label: "Waiting for a free slot…", live: false };
  if (state === "waiting") {
    return { tile: "waiting", label: oneLine(task.waiting, 120) ?? "Waiting for your input", ...(clock ? { clock } : {}), live: true };
  }
  if (state === "running") {
    const running = steps.findLast((step) => step.state === "running");
    if (running) return { tile: "step", step: running, label: running.label, ...(clock ? { clock } : {}), live: true };
    return { tile: "think", label: task.status === "starting" ? "Starting…" : "Thinking", ...(clock ? { clock } : {}), live: true };
  }
  if (state === "finished") {
    const note = oneLine(task.summary);
    return { tile: "finished", label: elapsed ? `Finished in ${elapsed}` : "Finished", ...(note ? { note } : {}), live: false };
  }
  if (state === "cancelled") {
    const note = oneLine(task.error);
    return { tile: "cancelled", label: elapsed ? `Cancelled after ${elapsed}` : "Cancelled", ...(note ? { note } : {}), live: false };
  }
  return { tile: "failed", label: oneLine(task.error) ?? "Something went wrong", live: false };
}

/** The distinct marks of the calls a folded bar carries: the newest step names each one, up to four and then `+N`. */
function readMarks(steps: readonly MonitorStep[]): { marks: MonitorMark[]; extraMarks: number } {
  const distinct = new Map<string, MonitorMark>();
  for (const step of steps.toReversed()) {
    if (distinct.has(step.markKey)) continue;
    distinct.set(step.markKey, { key: step.markKey, glyph: step.glyph, tip: `${step.label} · ${step.timeText}` });
  }
  const all = [...distinct.values()];
  return { marks: all.slice(0, 4), extraMarks: Math.max(0, all.length - 4) };
}

/** The whole card's model for one helper at one moment. The task is only read, never written or reordered. */
export function subagentMonitor(task: SubagentTaskView, now: number): SubagentMonitorModel {
  const state = monitorState(task);
  const stateLabel = monitorStateLabel(state);
  const steps = readSteps(task, task.steps ?? [], now);
  const el = monitorElapsedMs(task, now);
  const active = state === "running" || state === "waiting" || state === "queued";
  // A queued child has not started running yet: only a child doing the work carries a ticking clock.
  const clock = (state === "running" || state === "waiting") && el !== undefined ? monitorClock(el) : undefined;
  const elapsed = state === "queued" ? undefined : subagentElapsed(task, now);
  const well = readWell(task, state, steps, elapsed, clock);
  const rows = steps.filter((step) => step.state !== "running").toReversed();
  const { marks, extraMarks } = readMarks(steps);
  const current = active ? well.label : undefined;
  const regionLabel = `${task.title}: ${stateLabel}${current ? ` – ${current}` : ""}`;
  const strip: MonitorStrip | undefined = steps.length > 0
    ? {
      label: `Steps: ${steps.map((step) => `${step.label} ${step.timeText}`).join(", ")}`,
      segments: steps.map((step) => ({ id: step.id, state: step.state, weight: step.weight })),
    }
    : undefined;
  return {
    title: task.title,
    initial: monitorInitial(task.title),
    role: monitorRole(task.model),
    state,
    stateLabel,
    cost: monitorCost(task.costUsd),
    live: state === "running" || state === "waiting",
    clock,
    current,
    regionLabel,
    foldedLabel: `${regionLabel} – expand`,
    openLabel: `Open subagent ${task.title}${elapsed ? `, ${elapsed}` : ""}`,
    well,
    steps,
    rows,
    stepsScroll: rows.length > 3,
    stepCount: steps.length > 0 ? `${steps.length - steps.filter((step) => step.state === "running").length}/${steps.length}` : undefined,
    strip,
    marks,
    extraMarks,
  };
}
