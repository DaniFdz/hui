/**
 * Pure view model for the Task View's Agent State Machine (AffectUI Agent State Machine port): transforms one
 * `FactoryLane`, its `FactoryDecision[]`, and its `FactoryArtifact[]` into ordered step cards with stage config, loop
 * budgets, verdicts and decisions; labelled forward hand-off edges and counted loop-back arcs with their details,
 * reasons, verdicts and live-edge selection; and step-linked artifact tiles. Cards keep fixed readable dimensions
 * (horizontal scroll on landscape/desktop, vertical stack on portrait/phone) with no wrapping or scale-shrinking, and
 * this module owns that strip's geometry: the card and gap widths the CSS matches, the strip width six stages take,
 * where the transparent scroller scrolls to reveal the stage a lane is at, and the wording that says a lane whose
 * ledger still reads `running` has nothing working in it — or, when a running watcher holds it, what it waits on —
 * shared with the Agent Lanes rows. A step's context report is the latest attempt's own measurement, the tokens its
 * session held of its model's window and the split its runtime estimated: nothing here derives one from the attempt's
 * token spend or from a default window, so an attempt that reported no context carries none and draws no `% ctx`.
 * A step's and the lane's token totals stay the processed tokens Usage counts, and carry their split across fresh
 * input, cache reads, cache writes and output so the popovers label the total as processed and show where it went.
 */
import type {
  FactoryArtifact,
  FactoryDecision,
  FactoryLane,
  FactoryStageRun,
  FactoryVerdict,
} from "../../api/schema/factory.ts";
import { groupLabel, laneStageLabel, laneWorktreeLabel, stageRunRoleLabel } from "./control-room.ts";

export type AgentLoopStepStatus = "queued" | "running" | "waiting" | "done" | "failed";

/** One part of an attempt's reported context split, toned by the kind of content the runtime named: the same kinds
 * the chat Context Window card draws. */
export type AgentLoopContextTone = "system" | "tools" | "toolResults" | "conversation" | "summary" | "memory";

export type AgentLoopContextPart = {
  id: string;
  label: string;
  tokens: number;
  tone: AgentLoopContextTone;
};

/** One stage's or the lane's processed tokens split the way Usage counts a session's history: fresh prompt input,
 * cache writes, cache reads and output. `total` is their sum and `cachedPercent` the rounded cache-read share, absent
 * while nothing was read from cache. */
export type AgentLoopTokenBreakdown = {
  total: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cachedPercent: number | undefined;
};

export type AgentLoopLoopBudget = {
  to: string;
  toLabel: string;
  used: number;
  max: number;
};

export type AgentLoopStep = {
  id: string;
  index: number;
  label: string;
  role: string;
  skill: string;
  route: string;
  routes: readonly string[];
  reads: readonly string[];
  expectedArtifacts: readonly string[];
  loopTo: AgentLoopLoopBudget | undefined;
  status: AgentLoopStepStatus;
  model: string;
  summary: string;
  timeMs: number;
  tokens: number | undefined;
  /** How that processed-token total split across fresh input, cache reads, cache writes and output; absent when the
   * lane or run carries no split, which draws the processed total without rows. */
  tokenBreakdown: AgentLoopTokenBreakdown | undefined;
  costUsd: number | undefined;
  /** The tokens the latest attempt's own session held of its model's window, as it reported them: absent when the
   * attempt reported no context, which is drawn as no `% ctx` badge and no Context window popover. */
  contextUsed: number | undefined;
  /** The context window of that attempt's model, absent with its report. */
  contextWindow: number | undefined;
  contextPercent: number | undefined;
  /** The split the attempt's runtime reported; empty when it reported none. Never a derived or default split. */
  contextParts: readonly AgentLoopContextPart[];
  visits: number;
  tools: readonly string[];
  verdicts: readonly FactoryVerdict[];
  decision: FactoryDecision | undefined;
  colorKey: "indigo" | "emerald" | "amber" | "sky" | "violet" | "rose";
  attempts: readonly FactoryStageRun[];
  artifactCount: number;
};

export type AgentLoopEdgeKind = "advance" | "loop-back" | "retry";

/** One transition drawn between two nodes: a forward hand-off or a recorded loop-back/retry, with its count and the
 * last piece of information that travelled along it. */
export type AgentLoopEdge = {
  id: string;
  from: string;
  to: string;
  fromLabel: string;
  toLabel: string;
  fromIndex: number;
  toIndex: number;
  kind: AgentLoopEdgeKind;
  label: string;
  count: number;
  planned: boolean;
  lastDetail?: string;
  lastAt?: string;
  reasons: readonly string[];
  verdicts: readonly FactoryVerdict[];
  maxRetries?: number;
  active: boolean;
  live: boolean;
};

export type AgentLoopBack = AgentLoopEdge;

export type AgentLoopArtifactTile = {
  id: string;
  title: string;
  kind: FactoryArtifact["kind"];
  stepId: string | undefined;
  stepLabel: string;
  status: "pass" | "fail" | "info";
  previewLines: readonly string[];
  artifact: FactoryArtifact;
};

export type AgentLoopModel = {
  title: string;
  subtitle: string;
  /** The ledger reads `running` while nothing in the lane's session tree is: no motion, and the stage says so. */
  quiet: boolean;
  /** What the lane waits on while a running watcher holds it (`pull request #12`): the lane is at rest like a quiet
   * one, but it is waiting on something rather than dead, so its pill keeps the running tone and names the wait. */
  waitingOn: string | undefined;
  iteration: number;
  totalTimeMs: number;
  totalTokens: number | undefined;
  /** The lane's processed-token split across its leader and every descendant; absent when it carries no split. */
  totalTokenBreakdown: AgentLoopTokenBreakdown | undefined;
  totalCostUsd: number | undefined;
  leaderCostUsd: number | undefined;
  subagentCostUsd: number | undefined;
  statusLabel: string;
  statusTone: "accent" | "warn" | "ok" | "danger" | "muted";
  steps: readonly AgentLoopStep[];
  edges: readonly AgentLoopEdge[];
  loops: readonly AgentLoopBack[];
  artifacts: readonly AgentLoopArtifactTile[];
};

/**
 * Horizontal strip geometry: one card and the labelled hand-off gap beside it. The stylesheet keeps the same two
 * numbers (`.factory-al__card` and `.factory-al__edge--h`) and the hand-off SVG is drawn to `gap × card height`.
 * Six stages take `122 × 6 + 68 × 5 = 1072px`, which with the scroller's 18px of padding on each side fits the
 * 1126px scroller the lane page has at a 1280px window; narrower windows scroll the strip instead of squeezing the
 * cards.
 */
export const AGENT_LOOP_STEP_WIDTH_PX = 122;
export const AGENT_LOOP_STEP_GAP_PX = 68;

/** The width of a horizontal strip of `stepCount` cards with the hand-off gap between each pair. */
export function agentLoopStripWidth(
  stepCount: number,
  stepWidthPx = AGENT_LOOP_STEP_WIDTH_PX,
  gapPx = AGENT_LOOP_STEP_GAP_PX,
): number {
  if (stepCount <= 0) return 0;
  return stepCount * stepWidthPx + (stepCount - 1) * gapPx;
}

/** Where one card starts along the horizontal strip, measured from the strip's first card. */
export function agentLoopStepLeft(
  index: number,
  stepWidthPx = AGENT_LOOP_STEP_WIDTH_PX,
  gapPx = AGENT_LOOP_STEP_GAP_PX,
): number {
  return Math.max(0, index) * (stepWidthPx + gapPx);
}

/** What one horizontal strip scroller looks like when a stage has to be brought into view. */
export type AgentLoopReveal = {
  /** The step's index along the strip. */
  index: number;
  stepCount: number;
  /** The scroller's current `scrollLeft`. */
  scrollLeft: number;
  /** The scroller's client width, its horizontal padding included (what `clientWidth` reports). */
  viewportWidth: number;
  /** The scroller's horizontal padding: where its content starts inside the client box. */
  viewportPadding?: number;
  /** Room kept between a revealed card and the scroller's content edge. */
  margin?: number;
  stepWidthPx?: number;
  gapPx?: number;
};

/**
 * The `scrollLeft` that puts one card fully inside a horizontal strip scroller: the current offset when the card is
 * already in view, otherwise the offset that centres it where the strip allows, clamped to the strip's own end. Only
 * this scroller moves — the page around it is left where the operator has it.
 */
export function agentLoopRevealScrollLeft(reveal: AgentLoopReveal): number {
  const stepWidthPx = reveal.stepWidthPx ?? AGENT_LOOP_STEP_WIDTH_PX;
  const gapPx = reveal.gapPx ?? AGENT_LOOP_STEP_GAP_PX;
  const padding = reveal.viewportPadding ?? 0;
  const margin = reveal.margin ?? 0;
  const stripWidth = agentLoopStripWidth(reveal.stepCount, stepWidthPx, gapPx);
  const maxScroll = Math.max(0, stripWidth + padding * 2 - reveal.viewportWidth);
  const left = agentLoopStepLeft(reveal.index, stepWidthPx, gapPx);
  const right = left + stepWidthPx;
  const clientLeft = padding + left - reveal.scrollLeft;
  const clientRight = padding + right - reveal.scrollLeft;
  let next = reveal.scrollLeft;
  if (clientLeft < margin || clientRight > reveal.viewportWidth - margin) {
    next = padding + (left + right) / 2 - reveal.viewportWidth / 2;
  }
  return Math.max(0, Math.min(maxScroll, Math.round(next)));
}

/** How long ago a lane last showed activity (`48s ago`, `2m 05s ago`, `1h 04m ago`), or nothing with no stamp. */
export function activityAgeLabel(lastActivityMs: number | undefined, nowMs: number): string | undefined {
  if (lastActivityMs === undefined || !Number.isFinite(lastActivityMs) || lastActivityMs <= 0) return undefined;
  const ageMs = Math.max(0, nowMs - lastActivityMs);
  if (ageMs < 1_000) return "just now";
  const age = formatLoopDuration(ageMs);
  return age ? `${age} ago` : undefined;
}

/**
 * The honest line for a lane whose ledger still reads `running` while nothing in its leader tree is: what the lane page
 * and the lane row say in place of a spinner. A lane a running watcher holds waits on it (`Waiting on pull request
 * #12 · last activity 48s ago`); one with nothing behind it says nothing is running. The time since the lane last
 * showed activity is added when one is known.
 */
export function laneInactivityLabel(lastActivityMs: number | undefined, nowMs: number, waitingOn?: string): string {
  const age = activityAgeLabel(lastActivityMs, nowMs);
  const waiting = waitingOn?.trim();
  if (waiting) return age ? `Waiting on ${waiting} · last activity ${age}` : `Waiting on ${waiting}`;
  return age ? `Nothing is running · last activity ${age}` : "Nothing is running";
}

/** The status pill a lane whose ledger still reads `running` while nothing in its session tree is working draws: a lane
 * a running watcher holds keeps the accent tone and names what it waits on (`Waiting on pull request #12 · Verify`);
 * one with nothing behind it is muted and says nothing is running (`Nothing is running · Verify`). Absent for every
 * lane that is not in that state, so callers keep their own status wording. */
export function restingLanePill(
  lane: Pick<FactoryLane, "status" | "working" | "waitingOn">,
  stageLabel?: string,
): { label: string; tone: "accent" | "muted" } | undefined {
  if (lane.status !== "running" || lane.working !== false) return undefined;
  const suffix = stageLabel ? ` · ${stageLabel}` : "";
  const waiting = lane.waitingOn?.trim();
  if (waiting) return { label: `Waiting on ${waiting}${suffix}`, tone: "accent" };
  return { label: `Nothing is running${suffix}`, tone: "muted" };
}

/** A count a stage run reported: a finite non-negative whole number, else nothing. */
function finiteCount(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : undefined;
}

/** The tone a reported part draws in: the runtime's own kind, and the conversation's tone for a kind unknown here. */
function partTone(id: string): AgentLoopContextTone {
  switch (id.toLowerCase()) {
    case "system": return "system";
    case "tools": return "tools";
    case "toolresults": return "toolResults";
    case "summary": return "summary";
    case "memory": return "memory";
    case "conversation": return "conversation";
    default: return "conversation";
  }
}

/** Build the AffectUI Context Window cell matrix (`totalCells` cells colored by category, rest empty). */
export function buildContextCells(
  parts: readonly AgentLoopContextPart[],
  limit: number,
  totalCells = 120,
): readonly (AgentLoopContextPart["tone"] | "empty")[] {
  const cells: (AgentLoopContextPart["tone"] | "empty")[] = [];
  const safeLimit = Math.max(1, limit);
  for (const part of parts) {
    if (part.tokens <= 0) continue;
    const share = Math.max(1, Math.round((part.tokens / safeLimit) * totalCells));
    for (let i = 0; i < share && cells.length < totalCells; i += 1) cells.push(part.tone);
  }
  while (cells.length < totalCells) cells.push("empty");
  return cells;
}

const STEP_COLORS: readonly AgentLoopStep["colorKey"][] = ["indigo", "emerald", "amber", "sky", "violet", "rose"];

/** Short human token count like `4.8K`, `130K`, `1.2M`. */
export function formatShortTokens(tokens: number | undefined): string {
  if (tokens === undefined || !Number.isFinite(tokens) || tokens <= 0) return "";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/u, "")}M`;
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return k >= 100 ? `${Math.round(k)}K` : `${k.toFixed(1).replace(/\.0$/u, "")}K`;
  }
  return `${Math.round(tokens)}`;
}

/** One processed-token breakdown from its four counters, or nothing when none of them was recorded or they add up to
 * zero. */
function tokenBreakdownOf(
  input: number | undefined,
  output: number | undefined,
  cacheRead: number | undefined,
  cacheWrite: number | undefined,
): AgentLoopTokenBreakdown | undefined {
  if (input === undefined && output === undefined && cacheRead === undefined && cacheWrite === undefined) return undefined;
  const inputTokens = finiteCount(input) ?? 0;
  const outputTokens = finiteCount(output) ?? 0;
  const cacheReadTokens = finiteCount(cacheRead) ?? 0;
  const cacheWriteTokens = finiteCount(cacheWrite) ?? 0;
  const total = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
  if (total <= 0) return undefined;
  return {
    total,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cachedPercent: cacheReadTokens > 0 ? Math.round((cacheReadTokens / total) * 100) : undefined,
  };
}

/** One stage's processed-token split, added across every attempt of the stage. */
function stageTokenBreakdown(runs: readonly FactoryStageRun[]): AgentLoopTokenBreakdown | undefined {
  let input: number | undefined;
  let output: number | undefined;
  let cacheRead: number | undefined;
  let cacheWrite: number | undefined;
  for (const run of runs) {
    if (run.inputTokens !== undefined) input = (input ?? 0) + (finiteCount(run.inputTokens) ?? 0);
    if (run.outputTokens !== undefined) output = (output ?? 0) + (finiteCount(run.outputTokens) ?? 0);
    if (run.cacheReadTokens !== undefined) cacheRead = (cacheRead ?? 0) + (finiteCount(run.cacheReadTokens) ?? 0);
    if (run.cacheWriteTokens !== undefined) cacheWrite = (cacheWrite ?? 0) + (finiteCount(run.cacheWriteTokens) ?? 0);
  }
  return tokenBreakdownOf(input, output, cacheRead, cacheWrite);
}

/** The one-line label of a processed-token breakdown: `10M processed · 97% cached`, with the cached share only when
 * the history actually read from cache. */
export function formatProcessedTokens(breakdown: AgentLoopTokenBreakdown | undefined): string {
  if (!breakdown) return "";
  const total = formatShortTokens(breakdown.total);
  if (!total) return "";
  return `${total} processed${breakdown.cachedPercent !== undefined ? ` · ${breakdown.cachedPercent}% cached` : ""}`;
}

/** The rows a processed-token breakdown draws: fresh input, cache reads and output, plus cache writes when any. */
export function tokenBreakdownRows(breakdown: AgentLoopTokenBreakdown): { label: string; value: string }[] {
  const row = (label: string, tokens: number) => ({ label, value: formatShortTokens(tokens) || "0" });
  const rows = [
    row("Fresh input", breakdown.inputTokens),
    row("Cache read", breakdown.cacheReadTokens),
    row("Output", breakdown.outputTokens),
  ];
  if (breakdown.cacheWriteTokens > 0) rows.push(row("Cache write", breakdown.cacheWriteTokens));
  return rows;
}

/** Compact duration format (`12s`, `2m 05s`, `1h 04m`). */
export function formatLoopDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) return "";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remSec = seconds % 60;
  if (minutes < 60) return `${minutes}m ${String(remSec).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  const remMin = minutes % 60;
  return `${hours}h ${String(remMin).padStart(2, "0")}m`;
}

/** What a forward hand-off from this stage communicates, in the built-in pipeline's own words; every other stage
 * keeps the engine's plain `advance` label. */
function forwardEdgeLabel(stageId: string): string {
  switch (stageId.toLowerCase()) {
    case "plan": return "plan ready";
    case "implement":
    case "impl": return "change ready";
    case "verify":
    case "qa": return "verified";
    case "review": return "reviewed";
    case "pr": return "PR open";
    case "shepherd": return "handed off";
    default: return "advance";
  }
}

function stageTools(stageId: string, skill: string): readonly string[] {
  const token = `${stageId} ${skill}`.toLowerCase();
  if (token.includes("plan")) return ["spec", "git"];
  if (token.includes("impl") || token.includes("build")) return ["code", "test"];
  if (token.includes("verify") || token.includes("qa")) return ["browser", "test"];
  if (token.includes("review")) return ["diff", "git"];
  if (token.includes("pr")) return ["github", "git"];
  if (token.includes("shepherd")) return ["github", "ci"];
  return ["agent"];
}

function deriveStepStatus(
  lane: FactoryLane,
  stageId: string,
  stageIndex: number,
  currentIndex: number,
  runs: readonly FactoryStageRun[],
): AgentLoopStepStatus {
  const latest = runs[runs.length - 1];
  if (stageId === lane.currentStageId) {
    if (lane.status === "waiting_decision") return "waiting";
    if (lane.status === "running") return "running";
    if (lane.status === "failed" || lane.status === "blocked") return "failed";
    if (lane.status === "completed") return "done";
  }
  if (latest) {
    if (latest.status === "waiting_decision") return "waiting";
    if (latest.status === "running") return "running";
    if (latest.status === "failed") return "failed";
    if (latest.status === "passed") return "done";
  }
  if (lane.status === "completed" || (currentIndex >= 0 && stageIndex < currentIndex)) return "done";
  return "queued";
}

/** The decision that belongs to one stage: the run's own waiting card first, then the lane's waiting card when it
 * names this stage, then an open card for the stage, then its newest card. */
function decisionForStage(
  decisions: readonly FactoryDecision[],
  lane: FactoryLane,
  stageId: string,
  runs: readonly FactoryStageRun[],
): FactoryDecision | undefined {
  const latest = runs[runs.length - 1];
  if (latest?.decisionId) {
    const byRun = decisions.find((decision) => decision.id === latest.decisionId);
    if (byRun) return byRun;
  }
  if (lane.waitingDecisionId) {
    const waiting = decisions.find((decision) => decision.id === lane.waitingDecisionId);
    if (waiting && waiting.stageId === stageId) return waiting;
  }
  const forStage = decisions.filter((decision) => decision.stageId === stageId);
  const open = forStage.find((decision) => decision.status === "open");
  if (open) return open;
  return [...forStage].sort((one, other) => one.createdAt.localeCompare(other.createdAt)).at(-1);
}

function deriveRunSummary(
  status: AgentLoopStepStatus,
  latest: FactoryStageRun | undefined,
  openDecision: FactoryDecision | undefined,
  inactivity: string | undefined,
): string {
  if (status === "waiting" && openDecision) return openDecision.impact.headline;
  // A lane the ledger still calls `running` with nothing working in it says so here, in place of the stage's own
  // summary: "Working on this stage…" is the one line that would be untrue.
  if (status === "running" && inactivity) return inactivity;
  if (latest?.summary?.trim()) return latest.summary.trim();
  if (latest?.manifest?.summary?.trim()) return latest.manifest.summary.trim();
  if (latest?.failure?.trim()) return latest.failure.trim();
  switch (status) {
    case "running": return "Working on this stage…";
    case "waiting": return "Waiting for your decision";
    case "done": return "Stage passed";
    case "failed": return "Stage failed";
    case "queued": return "Queued";
  }
}

/** A green verdict in plain text; a negated pass (`not passed`, `0 passed`) states no pass. `not ok 1` is a TAP
 * failure caught before this runs. */
const PASS_TOKEN = /\b(pass|passed|ok|green|approved|merged|built)\b/giu;
const NEGATED_PASS = /(?<![\w@./-])(?:not|no|never|none|zero|0)[ \t]+$/iu;

/** Identifier-safe boundaries: a verdict word never matches inside an identifier, flag, path or quoted message
 * (`@ts-expect-error`, `TypeError`, `errors.ts`, `error_message`). A period ends a sentence (`verify failed.`,
 * `3 errors.`), so only a period that introduces a word keeps reading as a file extension. */
const VERDICT_START = String.raw`(?<![\w@./-])`;
const VERDICT_END = String.raw`(?![\w@/-]|\.\w)`;
/** The Markdown furniture a verdict line may lead with: bullets, heading marks, bold or italic. One character class,
 * so a long run of spaces is scanned once instead of backtracking through `(?:[-*+>#]\s*)*`. */
const VERDICT_LEAD = String.raw`^[\s>*#+_-]*`;
/** The closing emphasis a verdict line may end its failure word with: `**Failed**`, `- **Blocked**: no browser`. */
const EMPHASIS_CLOSE = String.raw`(?:\*\*|__|\*|_)?`;

/** A line that leads with an uppercase verdict word: `FAIL src/x.test.ts`, `ERROR: …`, `**BLOCKED**`. Kept
 * case-sensitive so a sentence that merely opens with the word stays prose. */
const LINE_UPPERCASE_VERDICT = new RegExp(
  `${VERDICT_LEAD}(?:FAIL|FAILED|ERROR|ERRORS|BROKEN|BLOCKED)${VERDICT_END}${EMPHASIS_CLOSE}`,
  "u",
);

/** A separator that introduces a zero or negated value (`errors: 0`, `error: none`, `- Error: none observed`) states no
 * failure; `Blocked: no browser` still does. */
const ZERO_OR_NEGATED_VALUE = String.raw`(?![ \t]*(?:0(?!\w)|none(?!\w)|zero(?!\w)|false(?!\w)|off(?!\w)|null(?!\w)))`;

/** A line that leads with a failure word followed by a separator, a count, a sentence period or nothing:
 * `Blocked: …`, `Blocked.`, `fail - why`, `error: 2 files`, `**Failed**`. */
const LINE_SEPARATED_VERDICT = new RegExp(
  `${VERDICT_LEAD}(?:fail|failed|failing|failure|failures|error|errors|broken|blocked)${VERDICT_END}${EMPHASIS_CLOSE}` +
    String.raw`\.?[ \t]*(?::|—|–|-(?=[ \t]|\d|$)|[1-9]|$)` + ZERO_OR_NEGATED_VALUE,
  "iu",
);

/** A line that leads with a plain failure statement: `Failed to apply patch`, `Blocked by missing token`,
 * `Error while parsing config`. `message` is a line a tool printed, not a verdict of its own
 * (`Error message quoted in a note`), so it is not in the list. */
const LINE_FAILURE_PHRASE = new RegExp(
  `${VERDICT_LEAD}(?:fail(?:ed|ing|s)?|blocked|broken|errors?)[ \\t]+(?:to|because|while|when|by|during|at)${VERDICT_END}`,
  "iu",
);

/** A short line that ends on `failed`: `Follow-up collection failed`, `Install failed.`, `**Failed**`. */
const LINE_ENDING_FAILED = /^(.{0,80}?)(?<![\w@./-])failed(?:\*\*|__|\*|_)?\.?[ \t]*$/iu;
/** A negation before the failure word says the failure did not happen: `No tests failed`, `0 failed`. */
const NEGATED_SUBJECT = /(?<![\w@./-])(?:not|no|never|none|zero|0)(?![\w@/-])/iu;
/** The same negation, immediately before a subject: `No tests failed`. */
const NEGATED_BEFORE = /(?<![\w@./-])(?:not|no|never|none|zero|0)[ \t]+$/iu;

/** A TAP line reports a failing test: `not ok 1 - verify step` fails where `ok 1 - verify step` passes. */
const TAP_NOT_OK = /^\s*not ok\b/imu;

/** Explicit failure output that is not mnemonic prose: a tool's own `error: …` line (`error: none` reports no
 * error) or a bare `FAIL` line. */
const KNOWN_TOOL_ERROR = new RegExp(String.raw`^[ \t]*error:` + ZERO_OR_NEGATED_VALUE, "mu");
const TRAILING_FAIL_VERDICT = /^[ \t]*(?:FAIL|FAILED)[ \t]*\.?[ \t]*$/mu;

/** A verdict marker in plain text: `Result: fail`, `status=failed`, `status: failing`. Tested on the quote-stripped
 * text, so a quoted `"status: failed"` in prose and an inline-code `` `status: failed` `` read as someone's words. */
const VERDICT_MARKER = new RegExp(
  String.raw`\b(?:verdict|result|status)[ \t]*[:=][ \t]*(?:fail(?:ed|ing|ure)?|blocked|broken|errors?)` +
    VERDICT_END + String.raw`(?![ \t]+counts?\b)`,
  "iu",
);

/** The JSON pair `"status": "failed"`, whose colon sits outside the quoted key: read on the raw text, because the
 * quote stripper removes both halves of it. */
const VERDICT_MARKER_JSON = new RegExp(
  String.raw`["'](?:verdict|result|status)["'][ \t]*:[ \t]*["']?(?:fail(?:ed|ing|ure)?|blocked|broken|errors?)` + VERDICT_END,
  "iu",
);

/** A quoted span reports someone's words, not a verdict of its own: `the reviewer wrote "the stage failed"`. A
 * single quote only opens a span where a word ends, so an apostrophe (`It's broken`, `the author's report`) never
 * opens one and never deletes the verdict between two of them. Inline code is stripped only when it is one line and
 * not part of a fence, so a ```-fenced log keeps the verdict it reports. */
const QUOTED_SPAN = /(?<!`)`[^`\n]*`(?!`)|"[^"\\\n]*(?:\\.[^"\\\n]*)*"|(?<![\p{L}\p{N}])'[^'\\\n]*(?:\\.[^'\\\n]*)*'(?![\p{L}\p{N}])/gu;

/** A positive failure count (`1 failed`, `Tests  1 failed (1)`, `3 errors`); `0 failed` is not one, and a count of
 * failure modes (`2 failure modes`) counts prose, not tests. */
const FAILURE_COUNT = new RegExp(
  `${VERDICT_START}[1-9]\\d*\\s+(?:tests?\\s+)?(?:failed|failing|errors?)${VERDICT_END}`,
  "iu",
);

/** What a failing subject may be called: `Stage failed`, `verify step failed`, `lane is blocked`. */
const FAILURE_SUBJECT = String.raw`(?:stages?|steps?|verify|verification|tests?|checks?|build|typecheck|lint|ci|attempt|lane|suite|run)`;
/** The failure verbs a subject carries, with or without a separator before them: `Verify: failed`, `Verify - failed`,
 * `Stage failure`. */
const FAILURE_VERB = String.raw`(?:fail|fails|failed|failing|failures?|blocked|broke|broken|errored?)`;
/** A subject's failure noun names prose when a common noun follows it: `2 failure modes`, `failure handling`,
 * `broken into modules`. */
const PROSE_AFTER_FAILURE = String.raw`(?![ \t]+(?:modes?|handling|recovery|rates?|paths?|cases?|into|down|apart)\b)`;

/** A failing subject and its verb: `Stage failed`, `verify failed`, `stage "verify" blocked`, `checks are broken`,
 * `Verify: failed`, `Verify: FAIL`, `Verify - failed`, `Stage failure`, `Verify failure`. */
const FAILURE_SUBJECT_VERB = new RegExp(
  `${VERDICT_START}["']?${FAILURE_SUBJECT}(?:\\s+${FAILURE_SUBJECT})?["']?` +
    String.raw`(?:\s+(?:is|was|were|has|have|had|got|still|now))*` +
    String.raw`(?:\s*(?::|=|—|–|-)\s*|\s+)` +
    `${FAILURE_VERB}${VERDICT_END}${PROSE_AFTER_FAILURE}`,
  "giu",
);

/** A TypeScript diagnostic line, anchored on the shape tsc prints: `src/x.ts(3,7): error TS2322: …` or
 * `src/x.ts:3:7 - error TS2322: …`. A sentence that names a code (`Fixed error TS2322 by widening the type`) is
 * prose, not a diagnostic. */
const TS_DIAGNOSTIC = /^[ \t]*\S+\.\w+(?:\(\d+,\d+\)|:\d+:\d+)[ \t]*(?::|-|–)?[ \t]*error[ \t]+TS\d+\b/imu;

/** An `npm` failure line: `npm ERR! code 1`. */
const NPM_ERR = /^[ \t]*npm ERR!/mu;

/** A non-zero exit status (`exit 1`, `exit code 1`, `exit code: 1`, `exit status 1`, `exited 1`, `exited with code 1`,
 * `exited with status 1`); `exit 0` and `exit code 0` state no failure. */
const NONZERO_EXIT = new RegExp(
  `${VERDICT_START}exit(?:ed)?(?:[ \\t]+with)?(?:[ \\t]+(?:code|status))?[ \\t]*:?[ \\t]*[1-9]`,
  "iu",
);

/** Whether a line is a short failure summary: `Verify failed`, `Install failed.` */
function endsWithFailureSummary(line: string): boolean {
  const lead = LINE_ENDING_FAILED.exec(line);
  return lead !== null && !NEGATED_SUBJECT.test(lead[1] ?? "");
}

/** Whether the text states that a subject failed, ignoring a negated subject (`No tests failed`). */
function statesSubjectVerbFailure(text: string): boolean {
  for (const match of text.matchAll(FAILURE_SUBJECT_VERB)) {
    const start = match.index ?? 0;
    if (!NEGATED_BEFORE.test(text.slice(Math.max(0, start - 12), start))) return true;
  }
  return false;
}

/** Whether one text states a failure verdict. Prose that merely names a keyword (a directive, an error message, a
 * file name) carries none of these verdict shapes, so a green log that names one still reads as green. A quoted span
 * is someone's words and is stripped before the verdict shapes run, except the JSON pair `"status": "failed"`, whose
 * colon sits outside the quoted key: that one is read on the raw text. */
function statesFailure(text: string): boolean {
  if (VERDICT_MARKER_JSON.test(text)) return true;
  const bare = text.replace(QUOTED_SPAN, " ");
  if (
    VERDICT_MARKER.test(bare) || TAP_NOT_OK.test(bare) || TS_DIAGNOSTIC.test(bare) || NPM_ERR.test(bare) ||
    KNOWN_TOOL_ERROR.test(bare) || TRAILING_FAIL_VERDICT.test(bare)
  ) return true;
  const lineVerdict = bare.split(/\r?\n/u).some((line) =>
    LINE_UPPERCASE_VERDICT.test(line) ||
    LINE_SEPARATED_VERDICT.test(line) ||
    LINE_FAILURE_PHRASE.test(line) ||
    endsWithFailureSummary(line));
  return lineVerdict || FAILURE_COUNT.test(bare) || statesSubjectVerbFailure(bare) || NONZERO_EXIT.test(bare);
}

/** Badge for one artifact tile. A pull request always reads `pass` (its title is a change, not a verdict); otherwise
 * label and content are judged separately so the content's first line stays a line start, a failure verdict wins over
 * pass tokens, a pass token reads `pass`, and anything else is plain info. */
function deriveArtifactStatus(artifact: FactoryArtifact): "pass" | "fail" | "info" {
  if (artifact.kind === "pr") return "pass";
  const content = artifact.content ?? "";
  if (statesFailure(artifact.label) || statesFailure(content)) return "fail";
  const text = `${artifact.label}\n${content}`;
  for (const line of text.split(/\r?\n/u)) {
    for (const match of line.matchAll(PASS_TOKEN)) {
      const before = line.slice(Math.max(0, (match.index ?? 0) - 12), match.index ?? 0);
      if (!NEGATED_PASS.test(before)) return "pass";
    }
  }
  return "info";
}

/** The newest stamp one lane in hand carries: the session activity the gateway reported (it already took the newest of
 * the lane's sessions and its own ledger stamps), else its own ledger stamps and the runs it recorded. */
function latestActivityMs(lane: FactoryLane): number | undefined {
  const reported = lane.lastActivityAt ? Date.parse(lane.lastActivityAt) : NaN;
  if (Number.isFinite(reported)) return reported;
  let latest: number | undefined;
  const consider = (value: string | undefined): void => {
    if (!value) return;
    const ms = Date.parse(value);
    if (Number.isFinite(ms) && (latest === undefined || ms > latest)) latest = ms;
  };
  consider(lane.updatedAt);
  for (const run of lane.stageRuns) {
    consider(run.endedAt);
    consider(run.startedAt);
  }
  consider(lane.currentStageStartedAt);
  return latest;
}

/** Build the Task View's Agent Loop model from one full lane, its decisions, and its artifacts. */
export function buildAgentLoop(
  lane: FactoryLane,
  decisions: readonly FactoryDecision[],
  artifacts: readonly FactoryArtifact[],
  nowMs: number,
): AgentLoopModel {
  const stages = lane.pipeline.stages;
  const stageIndexById = new Map(stages.map((stage, index) => [stage.id, index] as const));
  const currentIndex = lane.currentStageId ? (stageIndexById.get(lane.currentStageId) ?? -1) : -1;
  const openDecision = decisions.find((decision) => decision.status === "open" && decision.id === lane.waitingDecisionId)
    ?? decisions.find((decision) => decision.status === "open");

  // A lane the gateway answers with `working: false` while its ledger status is still `running` has nothing moving in
  // it: its stage says so and nothing in the loop moves. A running watcher on one of its sessions means the lane is
  // waiting on that watcher, not dead, so the headline names what it waits on. A lane whose `working` was not
  // reported keeps the moving loop.
  const quiet = lane.status === "running" && lane.working === false;
  const waitingOn = quiet ? (lane.waitingOn?.trim() || undefined) : undefined;
  const inactivity = quiet ? laneInactivityLabel(latestActivityMs(lane), nowMs, waitingOn) : undefined;

  const runsByStage = new Map<string, FactoryStageRun[]>();
  for (const run of lane.stageRuns) {
    const list = runsByStage.get(run.stageId) ?? [];
    list.push(run);
    runsByStage.set(run.stageId, list);
  }

  const verdictsByStage = new Map<string, FactoryVerdict[]>();
  for (const verdict of lane.verdicts) {
    const list = verdictsByStage.get(verdict.stageId) ?? [];
    list.push(verdict);
    verdictsByStage.set(verdict.stageId, list);
  }

  const loopUsed = (stageId: string, toId: string): number => {
    const recorded = lane.loopCounts[`${stageId}->${toId}`];
    if (typeof recorded === "number" && Number.isFinite(recorded) && recorded >= 0) return recorded;
    const transition = lane.transitions.find((each) => each.from === stageId && each.to === toId &&
      (each.label === "loop-back" || each.label === "retry"));
    return transition?.count ?? 0;
  };

  const artifactsByStage = new Map<string, number>();
  for (const artifact of artifacts) {
    if (!artifact.stageId) continue;
    artifactsByStage.set(artifact.stageId, (artifactsByStage.get(artifact.stageId) ?? 0) + 1);
  }

  let totalTimeMs = 0;
  let totalTokens = 0;
  let hasTokens = false;
  let stageCostTotal = 0;
  let hasStageCost = false;

  const steps: AgentLoopStep[] = stages.map((stage, index) => {
    const runs = runsByStage.get(stage.id) ?? [];
    const latest = runs[runs.length - 1];
    const status = deriveStepStatus(lane, stage.id, index, currentIndex, runs);
    let timeMs = lane.stageTimeMs[stage.id] ?? 0;
    if ((status === "running" || status === "waiting") && latest?.startedAt) {
      const started = Date.parse(latest.startedAt);
      if (Number.isFinite(started) && nowMs > started && latest.durationMs === undefined) {
        timeMs += nowMs - started;
      }
    }
    totalTimeMs += timeMs;

    let stageTokens = 0;
    let stageHasTokens = false;
    let stageCostUsd = 0;
    let stageHasCost = false;
    for (const run of runs) {
      if (typeof run.tokens === "number" && Number.isFinite(run.tokens) && run.tokens > 0) {
        stageTokens += run.tokens;
        stageHasTokens = true;
      }
      if (typeof run.costUsd === "number" && Number.isFinite(run.costUsd) && run.costUsd > 0) {
        stageCostUsd += run.costUsd;
        stageHasCost = true;
      }
    }
    if (stageHasTokens) {
      totalTokens += stageTokens;
      hasTokens = true;
    }
    if (stageHasCost) {
      stageCostTotal += stageCostUsd;
      hasStageCost = true;
    }

    // The context report is the latest attempt's own measurement, never its token spend and never a default window:
    // an attempt whose session reported nothing draws no `% ctx` and no popover, and the same card's tokens stay its
    // cumulative spend.
    const reportedUsed = finiteCount(latest?.contextUsed);
    const reportedWindow = finiteCount(latest?.contextWindow);
    const contextWindow = reportedWindow !== undefined && reportedWindow > 0 ? reportedWindow : undefined;
    const contextUsed = contextWindow !== undefined ? reportedUsed : undefined;
    const contextPercent = contextUsed !== undefined && contextWindow !== undefined
      ? Math.min(100, Math.round((contextUsed / contextWindow) * 100))
      : undefined;
    const contextParts: AgentLoopContextPart[] = contextUsed === undefined
      ? []
      : (latest?.contextParts ?? [])
          .filter((part) => Number.isFinite(part.tokens) && part.tokens > 0)
          .map((part) => ({ id: part.id, label: part.label, tokens: part.tokens, tone: partTone(part.id) }));

    const role = latest?.role ?? stageRunRoleLabel({
      stageId: stage.id,
      skill: stage.skill,
      ...(latest?.route ? { route: latest.route } : stage.route ? { route: stage.route } : {}),
    });
    const model = latest?.model?.trim() || "";
    const route = latest?.route ?? stage.route ?? stage.routes?.[0] ?? "";
    const routes = stage.routes ?? (stage.route ? [stage.route] : []);
    const loopTo = stage.loopTo
      ? {
          to: stage.loopTo,
          toLabel: laneStageLabel(stage.loopTo),
          used: loopUsed(stage.id, stage.loopTo),
          max: stage.maxRetries,
        }
      : undefined;

    return {
      id: stage.id,
      index,
      label: laneStageLabel(stage.id),
      role,
      skill: latest?.skill ?? stage.skill,
      route,
      routes,
      reads: stage.reads ?? [],
      expectedArtifacts: stage.artifacts ?? [],
      loopTo,
      status,
      model,
      summary: deriveRunSummary(status, latest, openDecision, inactivity),
      timeMs,
      tokens: stageHasTokens ? stageTokens : undefined,
      tokenBreakdown: stageTokenBreakdown(runs),
      costUsd: stageHasCost ? stageCostUsd : undefined,
      contextUsed,
      contextWindow,
      contextPercent,
      contextParts,
      visits: lane.stageVisits[stage.id] ?? runs.length,
      tools: stageTools(stage.id, stage.skill),
      verdicts: verdictsByStage.get(stage.id) ?? [],
      decision: decisionForStage(decisions, lane, stage.id, runs),
      colorKey: STEP_COLORS[index % STEP_COLORS.length]!,
      attempts: runs,
      artifactCount: artifactsByStage.get(stage.id) ?? 0,
    };
  });

  // Build loop-back arcs (backward or self-retry edges between real pipeline stages).
  const reasonsByPair = new Map<string, string[]>();
  for (const event of lane.loopEvents) {
    const key = `${event.fromStageId}->${event.toStageId}`;
    const list = reasonsByPair.get(key) ?? [];
    if (event.reason.trim()) list.push(event.reason.trim());
    reasonsByPair.set(key, list);
  }

  const loops: AgentLoopBack[] = [];
  const seenLoopPairs = new Set<string>();
  for (const transition of lane.transitions) {
    if (transition.label !== "loop-back" && transition.label !== "retry") continue;
    const fromIndex = stageIndexById.get(transition.from);
    const toIndex = stageIndexById.get(transition.to);
    if (fromIndex === undefined || toIndex === undefined || fromIndex < toIndex) continue;
    const key = `${transition.from}->${transition.to}`;
    if (seenLoopPairs.has(key)) continue;
    seenLoopPairs.add(key);
    const reasons = reasonsByPair.get(key) ?? [];
    const verdicts = (verdictsByStage.get(transition.from) ?? []).filter((verdict) => verdict.decision === "loop_back");
    const lastDetail = transition.lastDetail ?? reasons[reasons.length - 1] ?? verdicts[verdicts.length - 1]?.reason;
    const shortLabel = transition.from === transition.to
      ? "retried"
      : transition.from === "verify" || transition.from === "qa"
        ? "checks failed"
        : transition.from === "review"
          ? "changes requested"
          : "looped back";
    const fromStage = stages[fromIndex];
    loops.push({
      id: transition.id,
      from: transition.from,
      to: transition.to,
      fromLabel: laneStageLabel(transition.from),
      toLabel: laneStageLabel(transition.to),
      fromIndex,
      toIndex,
      kind: transition.label === "retry" ? "retry" : "loop-back",
      label: shortLabel,
      count: Math.max(1, transition.count),
      planned: fromStage?.loopTo === transition.to,
      ...(lastDetail ? { lastDetail } : {}),
      ...(transition.lastAt ? { lastAt: transition.lastAt } : {}),
      reasons,
      verdicts,
      ...(fromStage ? { maxRetries: fromStage.maxRetries } : {}),
      active: true,
      live: false,
    });
  }

  // Every forward stage hand-off is a drawn transition, labelled `advance` with the times it was taken, even before
  // the lane reaches it; once taken, its last detail is the reason the Leader recorded.
  const forwardEdges: AgentLoopEdge[] = stages.slice(0, -1).map((fromStage, index) => {
    const toStage = stages[index + 1]!;
    const transition = lane.transitions.find((each) =>
      each.from === fromStage.id && each.to === toStage.id && each.label === "advance");
    const verdicts = (verdictsByStage.get(fromStage.id) ?? []).filter((verdict) => verdict.decision === "advance");
    const latestVerdict = verdicts[verdicts.length - 1];
    const count = transition?.count ?? 0;
    const lastDetail = transition?.lastDetail ?? (count > 0 ? latestVerdict?.reason : undefined);
    const lastAt = transition?.lastAt ?? (count > 0 ? latestVerdict?.at : undefined);
    return {
      id: transition?.id ?? `forward:${fromStage.id}->${toStage.id}`,
      from: fromStage.id,
      to: toStage.id,
      fromLabel: laneStageLabel(fromStage.id),
      toLabel: laneStageLabel(toStage.id),
      fromIndex: index,
      toIndex: index + 1,
      kind: "advance",
      label: forwardEdgeLabel(fromStage.id),
      count,
      planned: true,
      ...(lastDetail ? { lastDetail } : {}),
      ...(lastAt ? { lastAt } : {}),
      reasons: [],
      verdicts,
      active: count > 0,
      live: false,
    };
  });

  const allEdges: AgentLoopEdge[] = [...forwardEdges, ...loops];
  const currentStageId = lane.currentStageId;
  const stageInFlight = !quiet &&
    (lane.status === "running" || lane.status === "waiting_decision" || lane.status === "blocked");
  const liveCandidates = currentStageId && stageInFlight
    ? allEdges.filter((edge) => edge.to === currentStageId && edge.count > 0)
    : [];
  liveCandidates.sort((one, other) => {
    const oneAt = one.lastAt ? Date.parse(one.lastAt) : NaN;
    const otherAt = other.lastAt ? Date.parse(other.lastAt) : NaN;
    if (Number.isFinite(oneAt) && Number.isFinite(otherAt) && oneAt !== otherAt) return otherAt - oneAt;
    if (Number.isFinite(oneAt) !== Number.isFinite(otherAt)) return Number.isFinite(otherAt) ? 1 : -1;
    if (one.kind === "advance" && other.kind !== "advance") return -1;
    if (other.kind === "advance" && one.kind !== "advance") return 1;
    return 0;
  });
  const liveEdgeId = liveCandidates[0]?.id;
  if (liveEdgeId) {
    for (const edge of allEdges) {
      if (edge.id === liveEdgeId) edge.live = true;
    }
  }

  const totalLoopBacks = loops.reduce((sum, loop) => sum + loop.count, 0);
  const iteration = 1 + totalLoopBacks;
  const activeStep = steps.find((step) => step.status === "running" || step.status === "waiting");

  const statusInfo = (() => {
    switch (lane.status) {
      case "running": {
        const resting = restingLanePill(lane, activeStep?.label);
        // The pill ticks with the loop's clock, so the lane page shows the time since the lane last showed
        // activity where a glance finds it even when the card's own summary line has to clip a long phrase.
        if (resting) return inactivity ? { label: inactivity, tone: resting.tone } : resting;
        return { label: activeStep ? `Running · ${activeStep.label}` : "Running", tone: "accent" as const };
      }
      case "waiting_decision":
        return { label: activeStep ? `Needs you · ${activeStep.label}` : "Needs you", tone: "warn" as const };
      case "completed":
        return { label: "Done", tone: "ok" as const };
      case "failed":
      case "blocked":
        return { label: lane.status === "blocked" ? "Blocked" : "Failed", tone: "danger" as const };
      case "paused":
        return { label: "Paused", tone: "muted" as const };
      case "closed":
        return { label: "Closed", tone: "muted" as const };
      case "queued":
        return { label: "Queued", tone: "muted" as const };
    }
  })();

  const worktree = laneWorktreeLabel(lane);
  const subtitle = [groupLabel(lane.group), worktree || lane.pipeline.name].filter(Boolean).join(" · ");

  const artifactTiles: AgentLoopArtifactTile[] = artifacts.map((artifact) => {
    const rawContent = artifact.content?.trim() ?? "";
    const previewLines = rawContent
      ? rawContent.split(/\r?\n/u).slice(0, 4).map((line) => line.slice(0, 80))
      : artifact.href
        ? [artifact.href]
        : artifact.path
          ? [artifact.path]
          : [];
    return {
      id: artifact.id,
      title: artifact.label,
      kind: artifact.kind,
      stepId: artifact.stageId,
      stepLabel: artifact.stageId ? laneStageLabel(artifact.stageId) : "Lane",
      status: deriveArtifactStatus(artifact),
      previewLines,
      artifact,
    };
  });

  const leaderCostUsd = typeof lane.leaderCostUsd === "number" && Number.isFinite(lane.leaderCostUsd) ? lane.leaderCostUsd : undefined;
  const subagentCostUsd = typeof lane.subagentCostUsd === "number" && Number.isFinite(lane.subagentCostUsd)
    ? lane.subagentCostUsd
    : hasStageCost ? stageCostTotal : undefined;
  const totalCostUsd = typeof lane.costUsd === "number" && Number.isFinite(lane.costUsd)
    ? lane.costUsd
    : (leaderCostUsd !== undefined || subagentCostUsd !== undefined)
      ? (leaderCostUsd ?? 0) + (subagentCostUsd ?? 0)
      : undefined;

  return {
    title: lane.pipeline.name,
    subtitle,
    quiet,
    waitingOn,
    iteration,
    totalTimeMs,
    totalTokens: lane.totalTokens ?? (hasTokens ? totalTokens : undefined),
    totalTokenBreakdown: tokenBreakdownOf(
      lane.totalInputTokens,
      lane.totalOutputTokens,
      lane.totalCacheReadTokens,
      lane.totalCacheWriteTokens,
    ),
    totalCostUsd,
    leaderCostUsd,
    subagentCostUsd,
    statusLabel: statusInfo.label,
    statusTone: statusInfo.tone,
    steps,
    edges: forwardEdges,
    loops,
    artifacts: artifactTiles,
  };
}
