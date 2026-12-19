/**
 * The Agent Monitor's model: what one helper's card inside the Run status popover says and how it reads — its state
 * word and pill, its role line and cost, the lane it is doing now, the proportional step strip, the finished steps
 * newest first with their facts, and the distinct tool marks a folded bar shows. A card reads at most the newest
 * `MAX_MONITOR_STEPS` steps, keyed by ids that are unique within the card, so a malformed payload can never grow the
 * rows, the strip or its DOM past the contract the server caps at. Presentation belongs to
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

/** How many steps one card reads, matching the server's `MAX_SUBAGENT_STEPS`: the contract caps the payload, and a
 * card that is handed more keeps only the newest, so the rows, the strip and their DOM stay bounded. */
export const MAX_MONITOR_STEPS = 8;

/** A step's own state word, as the details panel's facts print it; an unknown state reads as `Unknown`. */
const STEP_STATE_TEXT: Record<MonitorStepState, string> = { running: "Running", done: "Done", failed: "Failed" };

/** What a card calls a helper whose title is blank: the name, its labels and its fold control need a word. */
const FALLBACK_TITLE = "Helper";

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
  /** `+m:ss` from the child's start, or an em dash when either time is unknown or the call predates the child. */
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

/** One segment of the proportional time strip, in the order the calls ran: its kind paints it the colour the chat's
 * activity trail gives that kind of call. */
export type MonitorSegment = { id: string; kind: SubagentStep["kind"]; state: MonitorStepState; weight: number };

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
  /** The face tile's letter: the title's first grapheme, uppercased, or `?` for a title with no letter. */
  initial: string;
  /** The runtime provider whose brand mark replaces the letter when it is known. */
  provider: string | undefined;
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

/** A number in fixed-point with `decimals` places and never an exponent: `toFixed` switches to exponent form at
 * 1e21, and every finite double that large is a whole number. */
function fixedDecimal(value: number, decimals: number): string {
  if (value < 1e21) return value.toFixed(decimals);
  return `${BigInt(value).toString()}.${"0".repeat(decimals)}`;
}

/** A cost in USD: `$0.00` at zero, below a tenth of a cent reads `<$0.001`, three decimals under a dollar and two
 * above; a negative cost is not a price and reads as unknown. */
export function monitorCost(cost: number | undefined): string | undefined {
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) return undefined;
  if (cost === 0) return "$0.00";
  if (cost < 0.001) return "<$0.001";
  if (cost < 1) {
    // A mill that rounds up to the whole dollar reads as dollars, never as `$1.000`.
    const mills = Number(cost.toFixed(3));
    return mills >= 1 ? `$${fixedDecimal(mills, 2)}` : `$${cost.toFixed(3)}`;
  }
  return `$${fixedDecimal(cost, 2)}`;
}

/** The role line under the name: the child's model, shortened to its last path segment. */
export function monitorRole(model: string | undefined): string {
  const name = (model ?? "").trim().split("/").at(-1) ?? "";
  return name ? `Subagent · ${name}` : "Subagent";
}

const GRAPHEMES = typeof Intl === "undefined" || typeof Intl.Segmenter !== "function"
  ? undefined
  : new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** A string with each unpaired surrogate replaced by U+FFFD, as `String.prototype.toWellFormed` does (the declared
 * lib is ES2023, which does not type that method). */
function wellFormed(text: string): string {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const low = text.charCodeAt(index + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        out += text.slice(index, index + 2);
        index += 1;
      } else {
        out += "\uFFFD";
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += "\uFFFD";
    } else {
      out += text[index];
    }
  }
  return out;
}

/** The first grapheme cluster of a string, or nothing for an empty one: a surrogate pair, a combining mark or a
 * joined emoji stays whole. */
function firstGrapheme(text: string): string {
  if (!text) return "";
  if (GRAPHEMES) {
    for (const part of GRAPHEMES.segment(text)) return part.segment;
    return "";
  }
  // Without Intl.Segmenter: the first code point, keeping a variation selector or combining marks attached to it.
  const code = text.codePointAt(0);
  if (code === undefined) return "";
  const base = String.fromCodePoint(code);
  const rest = text.slice(base.length);
  return base + (/^(?:\p{M}|[\uFE0E\uFE0F])*/u.exec(rest)?.[0] ?? "");
}

/** The provider a card draws when it knows one: an explicit runtime provider, else the provider prefix of a
 * `provider/id` model label. A model name with no provider prefix leaves the letter face in place. */
export function monitorProvider(task: Pick<SubagentTaskView, "provider" | "model">): string | undefined {
  const explicit = task.provider?.trim();
  if (explicit) return explicit;
  const model = task.model?.trim();
  if (!model) return undefined;
  const slash = model.indexOf("/");
  return slash > 0 ? model.slice(0, slash).trim() || undefined : undefined;
}

/** The face tile's letter: the title's first grapheme, uppercased and kept to one grapheme (`ß` reads `S`, not `SS`),
 * never a lone surrogate, and `?` when the title has no letter at all. */
export function monitorInitial(title: string): string {
  const first = firstGrapheme(wellFormed(title.trim()));
  return firstGrapheme(first.toUpperCase()) || "?";
}

/** The name a card and its labels carry: the title, or the fallback word when the title is blank or whitespace. */
function monitorTitle(title: string): string {
  return title.trim() || FALLBACK_TITLE;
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
  // Under a minute, whole seconds that never round up to a minute of their own.
  if (ms < 60_000) return `${Math.min(59, Math.round(ms / 1000))}s`;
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

/** One line, capped so a long summary cannot grow the card's DOM; CSS ellipsizes what the cap keeps. A surrogate pair
 * at the cut stays whole, as the server's own clip does. */
function oneLine(text: string | undefined, max = 280): string | undefined {
  const line = (text ?? "").replace(/\s+/gu, " ").trim();
  if (!line) return undefined;
  if (line.length <= max) return line;
  const cut = max - 1;
  const end = /[\uD800-\uDBFF]/.test(line[cut - 1] ?? "") && /[\uDC00-\uDFFF]/.test(line[cut] ?? "") ? cut - 1 : cut;
  return `${line.slice(0, end).trimEnd()}…`;
}

/** The mark a step's tile draws: a command's CLI mark, else the glyph of the kind of call it is. Both maps are
 * plain objects, so a name that is an Object.prototype member (`__proto__`, `constructor`, …) is not a mark: it falls
 * back to the run glyph or to `other`, never to an inherited value. */
function stepGlyph(step: SubagentStep): { key: string; glyph: ToolMark; label: string } {
  const name = (step.mark ?? "").trim().toLowerCase() || step.tool.trim().toLowerCase();
  if (step.kind === "run") {
    const cli = Object.hasOwn(CLI_MARKS, name) ? CLI_MARKS[name] : undefined;
    if (cli) return { key: `cli:${name === "gh" ? "git" : name}`, glyph: cli, label: name };
    return { key: "run", glyph: { glyph: KIND_GLYPHS.run }, label: name || "command" };
  }
  const kind: ToolMarkKind = step.kind === "think" ? "other" : step.kind;
  const glyph = Object.hasOwn(KIND_GLYPHS, kind) ? KIND_GLYPHS[kind] : KIND_GLYPHS.other;
  return { key: kind, glyph: { glyph }, label: name || step.tool };
}

/** The child's start as epoch ms, when it parses. */
function startedMs(task: SubagentTiming): number | undefined {
  const start = Date.parse(task.startedAt);
  return Number.isFinite(start) ? start : undefined;
}

/** The newest steps a task carries: a payload past the cap keeps only its newest ones, in the order they ran. */
function boundedSteps(steps: readonly SubagentStep[] | undefined): SubagentStep[] {
  return (steps ?? []).slice(-MAX_MONITOR_STEPS);
}

/** One id per step, unique within the card: of a repeated id the newest step keeps it and each earlier duplicate
 * takes a stable `#2`, `#3` … suffix, so a row, a strip segment and an open step all address one call. */
function stepIds(steps: readonly SubagentStep[]): string[] {
  const taken = new Set<string>();
  const ids: string[] = new Array(steps.length);
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const raw = steps[index]!.id;
    let id = raw;
    for (let copy = 2; taken.has(id); copy += 1) id = `${raw}#${copy}`;
    taken.add(id);
    ids[index] = id;
  }
  return ids;
}

/** Every step, read into the values the strip, the rows and the details panel print. */
function readSteps(task: SubagentTaskView, steps: readonly SubagentStep[], ids: readonly string[], now: number): MonitorStep[] {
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
    // A call that started before its child reads an em dash rather than a clamped zero offset.
    const offset = typeof step.startedAt === "number" && Number.isFinite(step.startedAt) && taskStart !== undefined
      ? step.startedAt - taskStart
      : undefined;
    const started = offset !== undefined && offset >= 0 ? `+${monitorClock(offset)}` : "—";
    const sharePercent = total > 0 ? Math.round((weight / total) * 100) : 0;
    const stateText = Object.hasOwn(STEP_STATE_TEXT, state) ? STEP_STATE_TEXT[state] : "Unknown";
    return {
      id: ids[index]!,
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
  const title = monitorTitle(task.title);
  const state = monitorState(task);
  const stateLabel = monitorStateLabel(state);
  const bounded = boundedSteps(task.steps);
  const steps = readSteps(task, bounded, stepIds(bounded), now);
  const el = monitorElapsedMs(task, now);
  const active = state === "running" || state === "waiting" || state === "queued";
  // A queued child has not started running yet: only a child doing the work carries a ticking clock.
  const clock = (state === "running" || state === "waiting") && el !== undefined ? monitorClock(el) : undefined;
  const elapsed = state === "queued" ? undefined : subagentElapsed(task, now);
  const well = readWell(task, state, steps, elapsed, clock);
  const rows = steps.filter((step) => step.state !== "running").toReversed();
  const { marks, extraMarks } = readMarks(steps);
  const current = active ? well.label : undefined;
  const regionLabel = `${title}: ${stateLabel}${current ? ` – ${current}` : ""}`;
  const strip: MonitorStrip | undefined = steps.length > 0
    ? {
      label: `Steps: ${steps.map((step) => `${step.label} ${step.timeText}`).join(", ")}`,
      segments: steps.map((step) => ({ id: step.id, kind: step.kind, state: step.state, weight: step.weight })),
    }
    : undefined;
  return {
    title,
    initial: monitorInitial(task.title),
    provider: monitorProvider(task),
    role: monitorRole(task.model),
    state,
    stateLabel,
    cost: monitorCost(task.costUsd),
    live: state === "running" || state === "waiting",
    clock,
    current,
    regionLabel,
    foldedLabel: `${regionLabel} – expand`,
    openLabel: `Open subagent ${title}${elapsed ? `, ${elapsed}` : ""}`,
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
