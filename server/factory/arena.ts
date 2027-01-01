/**
 * Tier 2 of the Software Factory's escalation ladder: the Arena the gateway owns.
 *
 * A leader that judges a design fork real opens an Arena with `factory_escalate { tier: 2 }` and offers the designs
 * it wants compared as the request's options. `createFactoryArena(deps)` answers the `FactoryArenaPort` the engine
 * calls: it cuts one isolated candidate checkout at a time off the lane's own HEAD commit — under the lane's
 * repository, on a `factory-arena/` branch, never the shared checkout — briefs every candidate with the same brief
 * and a rubric of three to six gradeable criteria the candidates do not see, assigns each candidate the model its
 * stage configures (the stage's `routes` cycling one per candidate, else the model the stage's node would launch
 * on), runs each candidate through the
 * injected `runCandidate`, scores the reports per criterion and settles one of three ways:
 *
 * - a **clear winner** (the rubric's rule: strictly the highest total and either strictly leading more than half of
 *   the criteria or behind on no criterion) has its diff applied to the lane's checkout through the injected `apply`,
 *   its comparison recorded as a lane artifact, and the engine then records the winner and re-enters the lane; each
 *   candidate's work is committed in its own checkout before the comparison runs, and a winner whose diff changes
 *   nothing is an error rather than a recorded win;
 * - a **split** records the same comparison and answers one option per candidate carrying the proof a Decision
 *   Inbox option already holds — a metrics table of the per-criterion scores, `diffSize`, `openRisk`, the
 *   comparison's `artifactIds` and a self-contained, fully escaped `previewHtml` (candidate text is never trusted as
 *   HTML) — for the engine to raise as the tier-3 card;
 * - an **error** (no lane checkout, an unknown lane, fewer than two options, zero candidates that could finish, a
 *   candidate whose work could not be committed, a winner whose diff changed nothing, or an apply that failed) is
 *   returned as `{ kind: "error" }` so the engine falls back to its tier-3 card carrying the escalation content
 *   verbatim.
 *
 * A candidate that fails to run is retried in a fresh checkout cut from the same base, at most
 * `ARENA_CANDIDATE_MAX_RETRIES` times (three attempts in all), while a finished candidate is never rerun and a
 * timeout is never retried. The lane is read again before every side effect that follows a candidate's run — before
 * every retry, before cutting each further candidate's checkout, and once after the last candidate has run or failed
 * before anything is compared, recorded or landed: a lane that is missing, not `running`, or on a different stage
 * stops the Arena there, returns an error, removes its checkouts and lands and records nothing; the engine reads the
 * lane again after the Arena returns and refuses such a lane with `stale_stage` instead of raising a card. Only
 * finished candidates are compared: a sole finished candidate lands as the winner with a reason naming
 * why the others could not run (their attempt count and final error), more finished candidates compare with the
 * failed candidates' summary appended to the winner or split reason, and none finished is an error naming each
 * candidate's reason. Each failed retry checkout is removed before its replacement is cut; one that cannot be removed
 * stays for the final cleanup.
 *
 * This module also owns `promptArenaCandidate`: waiting for one candidate conversation's turn to settle and
 * classifying how it ended (its assistant answer, or the runtime, timeout or failure reason that ended it), with a
 * timeout rejected as `ArenaCandidateTimeoutError`. The `factory-arena/` branch prefix and the pure tie between a
 * candidate branch and the lane whose candidate cut it live in `worktrees.ts`; this module re-exports them and uses
 * the prefix for its candidate checkouts.
 *
 * Every candidate checkout is removed and its candidate branch deleted before a retry replaces it and again as soon
 * as the Arena settles, whether it chose a winner, split or failed. Cleanup never decides an outcome: a checkout
 * that cannot be removed is kept in this arena's registry for `closeArena(laneId)` to retry and a lane note names
 * the failure. Nothing here spawns an
 * agent, runs git or writes the store directly: the lane reader, worktree port, git port, candidate runner, artifact
 * recorder and the Settings model routing all arrive through `FactoryArenaDeps`, so unit tests drive the whole Arena
 * with fakes.
 */
import type { FactoryArenaPort, FactoryArenaRequest, FactoryArenaResult, FactoryWorktreePort } from "./engine.ts";
import type { SessionStatus } from "../api/sessions.ts";
import type { SessionStreamMessage } from "../sessions/live-sessions.ts";
import type { TranscriptEntry } from "../runtimes/types.ts";
import { classifySubagentEnd } from "../agent-tools/subagent-completion.ts";
import { resolveNodeModel, resolveNodeRoute } from "./leader.ts";
import type { FactoryStage } from "./pipelines.ts";
import { FACTORY_ARENA_BRANCH_PREFIX } from "./worktrees.ts";
export { arenaBranchBelongsToLane, arenaBranchLaneId, FACTORY_ARENA_BRANCH_PREFIX } from "./worktrees.ts";
import {
  FACTORY_ARTIFACT_CONTENT_LIMIT,
  FACTORY_DECISION_OPTION_ARTIFACT_ID_LIMIT,
  FACTORY_DECISION_OPTION_ARTIFACT_LIMIT,
  FACTORY_DECISION_OPTION_DIFF_SIZE_LIMIT,
  FACTORY_DECISION_OPTION_METRICS_LIMIT,
  FACTORY_DECISION_OPTION_METRIC_TEXT_LIMIT,
  FACTORY_DECISION_OPTION_OPEN_RISK_LIMIT,
  FACTORY_DECISION_OPTION_PREVIEW_LIMIT,
  FactoryValidationError,
} from "./state-machine.ts";
import type { FactoryArtifact, FactoryDecisionOption, FactoryLane, RecordArtifactInput } from "./state-machine.ts";

/** How many fresh checkouts a failed candidate gets after its first attempt: at most three attempts in all. */
export const ARENA_CANDIDATE_MAX_RETRIES = 2;
/** An Arena compares at least two candidates; a request with fewer options is refused back to the tier-3 card. */
export const FACTORY_ARENA_CANDIDATE_MIN = 2;
/** At most four candidate checkouts: a stage's `fanout` is a hint, and a checkout per candidate is not free. */
export const FACTORY_ARENA_CANDIDATE_MAX = 4;
/** How many gradeable criteria the rubric carries: the spec's three to six. */
export const ARENA_CRITERIA_MIN = 3;
export const ARENA_CRITERIA_MAX = 6;
/** The score a candidate earns per criterion: an integer from 1 to the rubric's ceiling. */
export const ARENA_SCORE_MIN = 1;
export const ARENA_SCORE_MAX = 5;
/** One criterion's id and label bound, so a metrics table can never overflow the option's metric cap. */
export const ARENA_CRITERION_ID_LIMIT = 40;
export const ARENA_CRITERION_LABEL_LIMIT = 60;
/** The whole candidate brief's bound: one brief, the same for every candidate. */
export const ARENA_BRIEF_LIMIT = 2_400;
/** The commit message bound for a candidate's work, matching the lane settle commit message. */
const ARENA_COMMIT_MESSAGE_LIMIT = 200;
/** A candidate's own prose in the comparison: its summary and its open risk. */
export const ARENA_SUMMARY_LIMIT = 600;
export const ARENA_OPEN_RISK_LIMIT = 300;
export const ARENA_DIFF_SIZE_LIMIT = 100;

/** One gradeable criterion of the rubric: what it asks and what its id means in a metrics table. */
export type ArenaCriterion = { id: string; label: string; description: string };

/**
 * The rubric's default four criteria. A criterion the injected candidate runner does not score earns
 * `ARENA_SCORE_MIN`, so a report that ignores a criterion cannot win on the ones it did answer.
 */
export const DEFAULT_ARENA_RUBRIC: readonly ArenaCriterion[] = [
  { id: "correctness", label: "Correctness", description: "Does what the brief asks, with nothing in the paths it touches regressed." },
  { id: "simplicity", label: "Simplicity", description: "The smallest shape that solves it: fewer moving parts, no speculative abstraction." },
  { id: "evidence", label: "Evidence", description: "Checks and tests that prove the behaviour, rather than prose that claims it." },
  { id: "risk", label: "Risk", description: "What stays open: compatibility, migration, security and blast radius." },
];

/** One candidate checkout: which option it implements, where its checkout is and the commit it was cut from. */
export type ArenaCandidate = {
  id: string;
  path: string;
  cwd: string;
  branch: string;
  /** The lane's HEAD commit the checkout was cut from, so the diff compared is the diff against it. */
  base: string;
  /** The id of the option in the Arena request this candidate implements. */
  optionId: string;
  /** The model route this candidate was assigned from its stage, when one was: the stage's own `routes` entry it took
   * or the route its node would launch on. Absent when nothing named a route. */
  route?: string;
  /** The `provider/id` model this candidate's session starts on: the model the assigned route names, or the model the
   * stage pins with `model:`. Absent when nothing named one, and the candidate then starts on HUI's primary model. */
  model?: string;
  /** The thinking level the assigned route pins, when it pins one, handed to the candidate's session as
   * `sessions_spawn` hands it to a child. */
  thinking?: string;
};

/** A candidate checkout together with the repository its branch lives in, which removal needs. */
export type ArenaCandidateRecord = ArenaCandidate & { repository: string };

/** What one candidate is asked to do: the one brief every candidate gets, and where it works. */
export type ArenaCandidateBrief = {
  laneId: string;
  stageId: string;
  candidate: ArenaCandidate;
  /** The brief text from `arenaBrief`: the same for every candidate, and it names no rubric criterion. */
  brief: string;
  /** The design this candidate was asked to implement, when the leader offered one. */
  option?: FactoryDecisionOption;
  request: FactoryArenaRequest;
};

/** What a candidate run answers: its per-criterion scores and the proof the comparison shows. */
export type ArenaCandidateReport = {
  /** Score per rubric criterion id, on the rubric's 1..`ARENA_SCORE_MAX` scale. */
  scores: Readonly<Record<string, number>>;
  /** How much diff the candidate is, in words (`+120 −40`). */
  diffSize?: string;
  /** The risk that stays open if this candidate is chosen. */
  openRisk?: string;
  /** Lane artifacts that hold this candidate's evidence. */
  artifactIds?: readonly string[];
  /** Plain prose about what the candidate did; escaped, never trusted as HTML. */
  summary?: string;
};

/** One candidate, scored, with the proof the Decision Inbox option carries. */
export type ArenaScoredCandidate = {
  candidate: ArenaCandidate;
  /** The option label of the design it implements, when the request offered one. */
  label?: string;
  /** Score per rubric criterion id, clamped to the rubric's scale. */
  scores: Record<string, number>;
  total: number;
  /** How many criteria this candidate strictly led. */
  criteriaWon: number;
  diffSize?: string;
  openRisk?: string;
  artifactIds: string[];
  summary?: string;
};

/** What the comparison settled: a clear winner, or a split the operator chooses between. */
export type ArenaComparison = {
  kind: "winner" | "split";
  candidates: ArenaScoredCandidate[];
  /** The winning candidate's id when there is one. */
  winnerId?: string;
  /** The rule, in one line, naming the evidence: recorded in the artifact and returned to the engine. */
  reason: string;
};

/** The git work the Arena needs injected: the base commit to cut from, committing each candidate, and landing a winner's diff. */
export type ArenaGitPort = {
  /** The commit the lane's checkout is at; every candidate is cut from it. */
  head(cwd: string): Promise<string>;
  /** Commit all of a candidate's work in its checkout, so its diff is on the branch before the comparison. */
  commitAll(cwd: string, message: string): Promise<{ commit?: string; error?: string }>;
  /** Land the winning candidate's work in the lane's checkout and report whether its diff changed anything. */
  apply(input: { laneCwd: string; candidatePath: string; candidateBranch: string; base: string }): Promise<{ changed: boolean }>;
};

/** What one candidate runs on: the route it took and the model (and pinned thinking level) that route or the stage's
 * `model:` names. Every field is absent when nothing was assigned, and the candidate then starts on HUI's primary
 * model. */
export type ArenaCandidateModel = {
  route?: string;
  model?: string;
  thinking?: string;
};

/** How the Arena reads the models a stage's candidates run on from HUI's Settings: the per-node overrides that win over
 * the pipeline, and the model each configured subagent route names. Optional, so a test whose stage names no route
 * needs none. */
export type ArenaModelRouting = {
  /** HUI's Settings → Factory per-node overrides (`factory.nodeRoutes`): they win over the pipeline's route or model. */
  nodeRoutes(): Promise<Readonly<Record<string, string>>> | Readonly<Record<string, string>>;
  /** Resolve one configured subagent route to the model and thinking level it pins. Throws naming the route when
   * Settings no longer holds it: a route the operator removed is an Arena error, never a silent primary fallback. */
  route(name: string): Promise<{ model?: string; thinking?: string }> | { model?: string; thinking?: string };
};

/** Everything the Arena is handed: no provider, git command, worktree or store is reached any other way. */
export type FactoryArenaDeps = {
  /** Read the lane the Arena runs for: its own checkout, and its stage's `fanout` hint. */
  readLane: (laneId: string) => Promise<FactoryLane | undefined>;
  worktrees: FactoryWorktreePort;
  git: ArenaGitPort;
  /** Run one candidate in its own checkout. Production wiring starts a subagent here; tests fake it. */
  runCandidate: (input: ArenaCandidateBrief) => Promise<ArenaCandidateReport>;
  /** Record one lane artifact through the store's `recordArtifact`. */
  recordArtifact: (input: RecordArtifactInput) => Promise<FactoryArtifact>;
  /** The rubric; defaults to `DEFAULT_ARENA_RUBRIC`. Three to six criteria must be given. */
  rubric?: readonly ArenaCriterion[];
  /** Candidate count override; a stage's `fanout` hint still wins over it. */
  candidates?: number;
  /** The models a candidate runs on, read from HUI's Settings; absent leaves every candidate on the primary model. */
  models?: ArenaModelRouting;
};

/** What prompting one Arena candidate's conversation needs: its status, brief delivery, the stream to wait on and
 * its transcript. The gateway's live session manager satisfies it; unit tests fake it. */
export type ArenaCandidateSession = {
  status(id: string): SessionStatus;
  prompt(id: string, text: string): Promise<void>;
  followUp(id: string, text: string): Promise<void>;
  watch(id: string, subscriber: (message: SessionStreamMessage) => void): { unsubscribe(): void };
  transcript(id: string): readonly TranscriptEntry[];
};

/** Rejects when an Arena candidate's conversation does not settle before its timeout; the Arena never retries it. */
export class ArenaCandidateTimeoutError extends Error {
  override name = "ArenaCandidateTimeoutError";
  constructor(message = "The Arena candidate did not finish in time.") {
    super(message);
  }
}

/**
 * Prompt a candidate conversation with its brief and wait for the settle that ends the turn; answers its final
 * assistant text. A runtime failure, a closed runtime, a timeout (`ArenaCandidateTimeoutError`) or a run that ended
 * failed (an error entry after the last answer, or no answer at all) rejects with the reason.
 */
export async function promptArenaCandidate(
  sessions: ArenaCandidateSession,
  sessionId: string,
  text: string,
  timeoutMs: number,
): Promise<string> {
  let settle!: () => void;
  let fail!: (error: Error) => void;
  const done = new Promise<void>((resolve, reject) => { settle = resolve; fail = reject; });
  done.catch(() => undefined);
  // A Durable run's error lives in the history only until settling refreshes it, and a run that answers after one
  // has recovered: this holds the run's latest error for the settle that needs it.
  let runtimeError: string | undefined;
  const watched = sessions.watch(sessionId, (message) => {
    if (message.kind === "event" && message.event.type === "error") runtimeError = message.event.message;
    else if (message.kind === "event" && message.event.type === "text" && message.event.delta.trim()) {
      // The run kept answering after that error, so it recovered.
      runtimeError = undefined;
    } else if (message.kind === "event" && message.event.type === "settled") settle();
    else if (message.kind === "status" && message.status === "error") fail(new Error("The Arena candidate's runtime failed."));
    else if (message.kind === "closed") fail(new Error("The Arena candidate's runtime exited."));
  });
  const timer = setTimeout(() => fail(new ArenaCandidateTimeoutError("The Arena candidate did not finish in time.")), timeoutMs);
  timer.unref();
  try {
    const status = sessions.status(sessionId);
    if (status === "idle") await sessions.prompt(sessionId, text);
    else if (status === "running" || status === "waiting") await sessions.followUp(sessionId, text);
    else throw new Error(`The Arena candidate's conversation is ${status}, so it cannot take its brief.`);
    await done;
  } finally {
    clearTimeout(timer);
    watched.unsubscribe();
  }
  const end = classifySubagentEnd(sessions.transcript(sessionId), runtimeError);
  if (end.status === "failed") throw new Error(`The Arena candidate's run failed: ${end.error}`);
  return end.summary;
}

/** The arena over the engine's port: `run`, plus the candidate registry its close and tests read. */
export type FactoryArena = FactoryArenaPort & {
  /** Remove every candidate checkout this arena still holds for the lane, and its branch. Idempotent. */
  closeArena(laneId: string, records?: readonly ArenaCandidateRecord[]): Promise<ArenaCleanupOutcome>;
  /** The candidate checkouts the arena still holds for the lane: cut, not yet removed. */
  candidatesOf(laneId: string): ArenaCandidateRecord[];
};

/** What a cleanup attempt left: how many checkouts and branches it removed, and what it could not. */
export type ArenaCleanupOutcome = { removed: number; errors: string[] };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Shorten a text to at most `max` characters, marking the cut. */
function clip(value: string, max: number): string {
  const clean = value.trim();
  if (clean.length <= max) return clean;
  return max <= 1 ? clean.slice(0, max) : `${clean.slice(0, max - 1).trimEnd()}…`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Key one candidate record in the arena's registry by its checkout identity: a retry reuses the candidate id, so a
 *  record is told apart by where its checkout is and the branch it is on. */
function candidateKey(record: ArenaCandidateRecord): string {
  return `${record.repository}\u0000${record.path}\u0000${record.branch}`;
}

/** Escape a text for a self-contained HTML fragment: candidate prose is never trusted as markup. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * The rubric the candidates are scored on: the given criteria when there are three to six of them with unique
 * non-empty ids and labels, else the default rubric. `undefined` selects the default; anything malformed is refused
 * rather than silently replaced.
 */
export function arenaRubric(criteria?: readonly ArenaCriterion[]): readonly ArenaCriterion[] {
  if (criteria === undefined) return DEFAULT_ARENA_RUBRIC;
  if (!Array.isArray(criteria) || criteria.length < ARENA_CRITERIA_MIN || criteria.length > ARENA_CRITERIA_MAX) {
    throw new FactoryValidationError(`An Arena rubric carries ${ARENA_CRITERIA_MIN} to ${ARENA_CRITERIA_MAX} gradeable criteria.`);
  }
  const seen = new Set<string>();
  return criteria.map((criterion, index) => {
    if (!isRecord(criterion)) throw new FactoryValidationError(`rubric[${index}] must be an object.`);
    const id = typeof criterion.id === "string" ? criterion.id.trim() : "";
    const label = typeof criterion.label === "string" ? criterion.label.trim() : "";
    const description = typeof criterion.description === "string" ? criterion.description.trim() : "";
    if (!id || !label || !description) {
      throw new FactoryValidationError(`rubric[${index}] needs an id, a label and a description.`);
    }
    const clipped = clip(id, ARENA_CRITERION_ID_LIMIT);
    if (seen.has(clipped)) throw new FactoryValidationError(`rubric names "${clipped}" twice.`);
    seen.add(clipped);
    return { id: clipped, label: clip(label, ARENA_CRITERION_LABEL_LIMIT), description: clip(description, 200) };
  });
}

/** How many candidate checkouts to cut: the stage's `fanout` hint, else the request's candidate count, at least two
 * and at most `FACTORY_ARENA_CANDIDATE_MAX`. */
export function arenaCandidateCount(input: { options: number; fanout?: number; requested?: number }): number {
  const wanted = input.fanout ?? input.requested ?? input.options;
  const count = Number.isFinite(wanted) ? Math.trunc(wanted) : FACTORY_ARENA_CANDIDATE_MIN;
  return Math.min(FACTORY_ARENA_CANDIDATE_MAX, Math.max(FACTORY_ARENA_CANDIDATE_MIN, count));
}

/**
 * The one brief every candidate receives: the fork, the design it implements, where its own checkout is and what to
 * hand back. It names no rubric criterion — the candidates do not see the rubric they are scored on — and it bounds
 * every field of the request it repeats.
 */
export function arenaBrief(input: {
  laneId: string;
  stageId: string;
  candidate: { id: string; branch: string; cwd: string; base: string };
  request: Pick<FactoryArenaRequest, "title" | "question" | "recommendation">;
  option?: Pick<FactoryDecisionOption, "label" | "description" | "consequence">;
  criteriaCount: number;
}): string {
  const { candidate, request, option } = input;
  const design = option
    ? [
        `Design to implement: ${clip(option.label ?? "", 200)}`,
        ...(option.description !== undefined && option.description.trim() !== "" ? [`Design notes: ${clip(option.description, 600)}`] : []),
        ...(option.consequence !== undefined && option.consequence.trim() !== "" ? [`Consequence to weigh: ${clip(option.consequence, 400)}`] : []),
      ]
    : ["Design to implement: the design your candidate id names; the leader named no separate option for it."];
  const lines = [
    `[factory arena] Lane ${input.laneId} — stage "${input.stageId}", candidate ${candidate.id}.`,
    "",
    `Fork: ${clip(request.title, 200)}`,
    `Question: ${clip(request.question, 1_200)}`,
    `What the leader recommends: ${clip(request.recommendation, 600)}`,
    ...design,
    "",
    `Work only in your own checkout: ${candidate.cwd}`,
    `It is on branch ${candidate.branch}, cut from ${candidate.base}. Never write outside it and never touch another candidate's checkout or the lane's own worktree.`,
    "",
    "Implement the design end to end in that checkout, run the checks this repository's AGENTS.md asks for, and commit your work on your branch so the diff can be compared against the base commit.",
    `Hand back: your per-criterion scores on the rubric's ${input.criteriaCount} criteria, how much diff you are, the risk that stays open if your design is chosen, and a short plain-text summary. Your brief confuses nothing: the same brief went to every candidate.`,
  ];
  return clip(lines.join("\n"), ARENA_BRIEF_LIMIT);
}

/** Clamp one score onto the rubric's scale; a missing or unreadable score earns the floor. */
export function arenaScore(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return ARENA_SCORE_MIN;
  return Math.min(ARENA_SCORE_MAX, Math.max(ARENA_SCORE_MIN, Math.round(value)));
}

/** One candidate's report, bounded, so a runaway candidate cannot write an option the store would refuse. */
function boundedReport(report: ArenaCandidateReport | undefined): {
  scores: Record<string, number>;
  diffSize?: string;
  openRisk?: string;
  artifactIds: string[];
  summary?: string;
} {
  const raw = report !== undefined && isRecord(report) && isRecord(report.scores) ? report.scores : {};
  const scores: Record<string, number> = {};
  for (const [key, value] of Object.entries(raw)) scores[key] = arenaScore(value);
  const diffSize = typeof report?.diffSize === "string" && report.diffSize.trim() !== ""
    ? clip(report.diffSize, ARENA_DIFF_SIZE_LIMIT)
    : undefined;
  const openRisk = typeof report?.openRisk === "string" && report.openRisk.trim() !== ""
    ? clip(report.openRisk, ARENA_OPEN_RISK_LIMIT)
    : undefined;
  const artifactIds = (Array.isArray(report?.artifactIds) ? report!.artifactIds : [])
    .filter((id): id is string => typeof id === "string" && id.trim() !== "")
    .map((id) => clip(id, FACTORY_DECISION_OPTION_ARTIFACT_ID_LIMIT))
    .slice(0, FACTORY_DECISION_OPTION_ARTIFACT_LIMIT);
  const summary = typeof report?.summary === "string" && report.summary.trim() !== ""
    ? clip(report.summary, ARENA_SUMMARY_LIMIT)
    : undefined;
  return {
    scores,
    ...(diffSize !== undefined ? { diffSize } : {}),
    ...(openRisk !== undefined ? { openRisk } : {}),
    artifactIds,
    ...(summary !== undefined ? { summary } : {}),
  };
}

/**
 * Score the candidates over the rubric and settle the comparison. The rule, documented once here and repeated in
 * every artifact: every candidate is scored on each criterion on the scale `ARENA_SCORE_MIN`..`ARENA_SCORE_MAX`; a
 * candidate **leads** a criterion when its score is strictly higher than every other candidate's, and a criterion
 * nobody strictly leads is awarded to none. One candidate is a **clear winner** when it is strictly the highest
 * total and either strictly leads more than half of the rubric's criteria or is behind on no criterion (its score is
 * at least every other candidate's on every criterion); anything else is a **split**, which is the operator's to
 * choose.
 */
export function compareArenaCandidates(
  rubric: readonly ArenaCriterion[],
  entries: ReadonlyArray<{ candidate: ArenaCandidate; label?: string; report: ArenaCandidateReport | undefined }>,
): ArenaComparison {
  const scored: ArenaScoredCandidate[] = entries.map((entry) => {
    const report = boundedReport(entry.report);
    const scores: Record<string, number> = {};
    let total = 0;
    for (const criterion of rubric) {
      const score = arenaScore(report.scores[criterion.id]);
      scores[criterion.id] = score;
      total += score;
    }
    return {
      candidate: entry.candidate,
      ...(entry.label !== undefined ? { label: clip(entry.label, 200) } : {}),
      scores,
      total,
      criteriaWon: 0,
      ...(report.diffSize !== undefined ? { diffSize: report.diffSize } : {}),
      ...(report.openRisk !== undefined ? { openRisk: report.openRisk } : {}),
      artifactIds: report.artifactIds,
      ...(report.summary !== undefined ? { summary: report.summary } : {}),
    };
  });
  for (const criterion of rubric) {
    const best = Math.max(...scored.map((each) => each.scores[criterion.id] ?? ARENA_SCORE_MIN));
    const leaders = scored.filter((each) => (each.scores[criterion.id] ?? ARENA_SCORE_MIN) === best);
    if (leaders.length === 1) leaders[0]!.criteriaWon += 1;
  }
  const majority = rubric.length / 2;
  const sorted = [...scored].sort((left, right) => right.total - left.total || right.criteriaWon - left.criteriaWon || left.candidate.id.localeCompare(right.candidate.id));
  const top = sorted[0];
  const runnerUp = sorted[1];
  const rule = `highest total and either more than half of the ${rubric.length} criteria led or behind on no criterion`;
  const clear = top !== undefined
    && (runnerUp === undefined || top.total > runnerUp.total)
    && (top.criteriaWon > majority || scored.every((other) => other.candidate.id === top.candidate.id
      || rubric.every((criterion) => (top.scores[criterion.id] ?? ARENA_SCORE_MIN) >= (other.scores[criterion.id] ?? ARENA_SCORE_MIN))));
  if (clear) {
    return {
      kind: "winner",
      candidates: scored,
      winnerId: top.candidate.id,
      reason: `${top.candidate.id} (${top.label ?? top.candidate.optionId}) is the clear winner: ${rule} — total ${top.total}, led ${top.criteriaWon}/${rubric.length}.`,
    };
  }
  const totals = sorted.map((each) => `${each.candidate.id}=${each.total}`).join(", ");
  return {
    kind: "split",
    candidates: scored,
    reason: `No candidate is the clear winner (${rule}); totals ${totals}.`,
  };
}

/** The metrics table one candidate's option carries: its score per criterion, plus its total. */
export function arenaOptionMetrics(
  rubric: readonly ArenaCriterion[],
  scored: ArenaScoredCandidate,
): Record<string, number> {
  const metrics: Record<string, number> = {};
  for (const criterion of rubric) {
    if (Object.keys(metrics).length >= FACTORY_DECISION_OPTION_METRICS_LIMIT - 1) break;
    metrics[clip(criterion.id, FACTORY_DECISION_OPTION_METRIC_TEXT_LIMIT)] = scored.scores[criterion.id] ?? ARENA_SCORE_MIN;
  }
  if (Object.keys(metrics).length < FACTORY_DECISION_OPTION_METRICS_LIMIT) {
    metrics["total"] = scored.total;
  }
  return metrics;
}

/** How one candidate's model assignment reads in the comparison table, an option's proof and its preview: the route
 * it took and the model that route or the stage's `model:` resolved to, or `no model assigned` when nothing named
 * one and the candidate ran on HUI's primary model. */
export function arenaCandidateModel(candidate: Pick<ArenaCandidate, "route" | "model">): string {
  const route = candidate.route?.trim() ?? "";
  const model = candidate.model?.trim() ?? "";
  if (route !== "" && model !== "") return `route ${route} → ${model}`;
  if (route !== "") return `route ${route}`;
  if (model !== "") return `model ${model}`;
  return "no model assigned";
}

/**
 * One candidate's preview as a self-contained HTML fragment, every candidate-supplied text escaped. The inputs are
 * bounded well under `FACTORY_DECISION_OPTION_PREVIEW_LIMIT`, so the fragment is never cut in the middle of a tag.
 */
export function arenaPreviewHtml(rubric: readonly ArenaCriterion[], scored: ArenaScoredCandidate): string {
  const rows = rubric
    .map((criterion) => {
      const score = scored.scores[criterion.id] ?? ARENA_SCORE_MIN;
      return `<tr><th scope="row">${escapeHtml(clip(criterion.label, ARENA_CRITERION_LABEL_LIMIT))}</th><td>${String(score)}/${String(ARENA_SCORE_MAX)}</td></tr>`;
    })
    .join("");
  const facts = [
    scored.candidate.route !== undefined || scored.candidate.model !== undefined
      ? `<dt>Model</dt><dd>${escapeHtml(arenaCandidateModel(scored.candidate))}</dd>`
      : "",
    scored.diffSize !== undefined ? `<dt>Diff size</dt><dd>${escapeHtml(clip(scored.diffSize, ARENA_DIFF_SIZE_LIMIT))}</dd>` : "",
    scored.openRisk !== undefined ? `<dt>Open risk</dt><dd>${escapeHtml(clip(scored.openRisk, ARENA_OPEN_RISK_LIMIT))}</dd>` : "",
    `<dt>Total</dt><dd>${String(scored.total)}/${String(rubric.length * ARENA_SCORE_MAX)} (led ${String(scored.criteriaWon)}/${String(rubric.length)})</dd>`,
  ].join("");
  const summary = scored.summary !== undefined
    ? `<p>${escapeHtml(clip(scored.summary, ARENA_SUMMARY_LIMIT))}</p>`
    : "";
  const html = `<figure><figcaption>Candidate ${escapeHtml(scored.candidate.id)}${scored.label !== undefined ? `: ${escapeHtml(clip(scored.label, 200))}` : ""} on <code>${escapeHtml(scored.candidate.branch)}</code></figcaption>`
    + `<table><caption>Per-criterion scores</caption><tbody>${rows}</tbody></table>`
    + `<dl>${facts}</dl>${summary}</figure>`;
  return clip(html, FACTORY_DECISION_OPTION_PREVIEW_LIMIT);
}

/**
 * The tier-3 card's options for a split: one per candidate, carrying the proof the store's `FactoryDecisionOption`
 * already holds. Two candidates of the same design (a `fanout` hint that asked for more candidates than the leader
 * offered) collapse to the better-scoring one, because a decision's option ids are unique; the winner of the tie is
 * the higher total, then the lower candidate id.
 */
export function arenaSplitOptions(input: {
  request: FactoryArenaRequest;
  rubric: readonly ArenaCriterion[];
  comparison: ArenaComparison;
  /** The comparison artifact, so each option can name the evidence behind it. */
  artifactId?: string;
}): FactoryDecisionOption[] {
  const { request, rubric, comparison } = input;
  const byOption = new Map<string, ArenaScoredCandidate>();
  for (const scored of comparison.candidates) {
    const existing = byOption.get(scored.candidate.optionId);
    const better = existing === undefined
      || scored.total > existing.total
      || (scored.total === existing.total && scored.candidate.id.localeCompare(existing.candidate.id) < 0);
    if (better) byOption.set(scored.candidate.optionId, scored);
  }
  const offered = new Map(request.options.map((option) => [option.id, option]));
  const options: FactoryDecisionOption[] = [];
  for (const [optionId, scored] of byOption) {
    const option = offered.get(optionId);
    const artifactIds = [...new Set([...(input.artifactId !== undefined ? [input.artifactId] : []), ...scored.artifactIds])]
      .slice(0, FACTORY_DECISION_OPTION_ARTIFACT_LIMIT);
    const description = clip(
      [
        `Candidate ${scored.candidate.id} on branch ${scored.candidate.branch} (${arenaCandidateModel(scored.candidate)}): total ${scored.total}/${rubric.length * ARENA_SCORE_MAX}, led ${scored.criteriaWon}/${rubric.length}`,
        ...(scored.summary !== undefined ? [scored.summary] : []),
      ].join(". "),
      600,
    );
    const previewLines = [
      `**Candidate ${scored.candidate.id}** — ${arenaCandidateModel(scored.candidate)}; total ${scored.total}/${rubric.length * ARENA_SCORE_MAX}, led ${scored.criteriaWon}/${rubric.length} criteria.`,
      ...rubric.map((criterion) => `- ${criterion.label}: ${scored.scores[criterion.id] ?? ARENA_SCORE_MIN}/${ARENA_SCORE_MAX}`),
      ...(scored.summary !== undefined ? ["", scored.summary] : []),
    ];
    options.push({
      id: optionId,
      label: clip(option?.label ?? `Candidate ${scored.candidate.id}`, 200),
      description,
      ...(option?.consequence !== undefined ? { consequence: option.consequence } : {}),
      ...(option?.recommended === true ? { recommended: true } : {}),
      preview: clip(previewLines.join("\n"), FACTORY_DECISION_OPTION_PREVIEW_LIMIT),
      previewHtml: arenaPreviewHtml(rubric, scored),
      metrics: arenaOptionMetrics(rubric, scored),
      ...(scored.diffSize !== undefined ? { diffSize: clip(scored.diffSize, FACTORY_DECISION_OPTION_DIFF_SIZE_LIMIT) } : {}),
      ...(scored.openRisk !== undefined ? { openRisk: clip(scored.openRisk, FACTORY_DECISION_OPTION_OPEN_RISK_LIMIT) } : {}),
      ...(artifactIds.length > 0 ? { artifactIds } : {}),
    });
  }
  return options;
}

/** The comparison as the lane artifact's content: the rule, the score table and each candidate's proof, bounded. */
export function arenaComparisonNote(input: {
  rubric: readonly ArenaCriterion[];
  comparison: ArenaComparison;
  stageId: string;
}): string {
  const { rubric, comparison } = input;
  const header = `| candidate | option | model | ${rubric.map((criterion) => clip(criterion.label, ARENA_CRITERION_LABEL_LIMIT)).join(" | ")} | total | led |`;
  const divider = `| --- | --- | --- | ${rubric.map(() => "---").join(" | ")} | --- | --- |`;
  const rows = comparison.candidates.map((scored) => {
    const scores = rubric.map((criterion) => String(scored.scores[criterion.id] ?? ARENA_SCORE_MIN)).join(" | ");
    return `| ${scored.candidate.id} (\`${scored.candidate.branch}\`) | ${scored.candidate.optionId} | ${arenaCandidateModel(scored.candidate)} | ${scores} | ${scored.total} | ${scored.criteriaWon} |`;
  });
  const proof = comparison.candidates.map((scored) => [
    `- ${scored.candidate.id} (option ${scored.candidate.optionId}):`,
    `model: ${arenaCandidateModel(scored.candidate)}`,
    scored.diffSize !== undefined ? `diff ${scored.diffSize}` : "diff size not reported",
    scored.openRisk !== undefined ? `open risk: ${scored.openRisk}` : "no open risk reported",
    ...(scored.artifactIds.length > 0 ? [`artifacts: ${scored.artifactIds.join(", ")}`] : []),
    ...(scored.summary !== undefined ? [`summary: ${scored.summary}`] : []),
  ].join("; "));
  const lines = [
    `Tier 2 Arena — stage "${input.stageId}": ${comparison.kind === "winner" ? `clear winner ${comparison.winnerId}` : "split"}`,
    `Rule: ${comparison.reason}`,
    "",
    header,
    divider,
    ...rows,
    "",
    ...proof,
  ];
  return clip(lines.join("\n"), FACTORY_ARTIFACT_CONTENT_LIMIT);
}

/** The arena the engine calls: `createFactoryArena(deps)` builds one over injected ports. */
class GatewayArena implements FactoryArena {
  readonly #deps: FactoryArenaDeps;
  /** Candidate checkouts that were cut and not yet removed, per lane, so a close can retry what failed. */
  readonly #candidates = new Map<string, ArenaCandidateRecord[]>();

  constructor(deps: FactoryArenaDeps) {
    this.#deps = deps;
  }

  candidatesOf(laneId: string): ArenaCandidateRecord[] {
    return [...(this.#candidates.get(laneId) ?? [])];
  }

  async run(request: FactoryArenaRequest): Promise<FactoryArenaResult> {
    const created: ArenaCandidateRecord[] = [];
    let result: FactoryArenaResult;
    try {
      result = await this.#run(request, created);
    } catch (error) {
      result = { kind: "error", message: messageOf(error) };
    }
    // Cleanup runs whatever happened above: a winner is applied, a split has its options, an error has its message,
    // and every candidate checkout goes either way.
    const cleanup = await this.#remove(request.laneId, created);
    if (cleanup.errors.length > 0) {
      await this.#deps.recordArtifact({
        laneId: request.laneId,
        stageId: request.stageId,
        kind: "note",
        label: "Arena cleanup incomplete",
        content: clip(`The Arena could not remove every candidate checkout: ${cleanup.errors.join("; ")}. closeArena("${request.laneId}") retries what is left.`, 2_000),
      }).catch(() => undefined);
    }
    return result;
  }

  async closeArena(laneId: string, records?: readonly ArenaCandidateRecord[]): Promise<ArenaCleanupOutcome> {
    const outstanding = records !== undefined ? [...records] : this.candidatesOf(laneId);
    if (records !== undefined) this.#remember(laneId, records);
    return this.#remove(laneId, outstanding);
  }

  /** The lane, the rubric, the fanout hint and the models the request is answered with. */
  async #setup(request: FactoryArenaRequest): Promise<{
    laneCwd: string;
    rubric: readonly ArenaCriterion[];
    count: number;
    base: string;
    models: ArenaCandidateModel[];
  }> {
    if (request.options.length < FACTORY_ARENA_CANDIDATE_MIN) {
      throw new FactoryValidationError(`A tier 2 Arena compares at least ${FACTORY_ARENA_CANDIDATE_MIN} options; the request offered ${request.options.length}.`);
    }
    const rubric = arenaRubric(this.#deps.rubric);
    const lane = await this.#deps.readLane(request.laneId);
    if (!lane) throw new FactoryValidationError(`Unknown lane: ${request.laneId}`);
    const worktree = lane.worktree;
    if (!worktree) {
      // The workspace's own checkout is shared with every lane: an Arena never cuts candidates there.
      throw new FactoryValidationError(`Lane ${lane.id} has no checkout of its own, so the Arena has nowhere to cut candidates.`);
    }
    const stage = lane.pipeline.stages.find((each) => each.id === request.stageId);
    const count = arenaCandidateCount({
      options: request.options.length,
      ...(stage?.fanout !== undefined ? { fanout: stage.fanout } : {}),
      ...(this.#deps.candidates !== undefined ? { requested: this.#deps.candidates } : {}),
    });
    // Every candidate's model is resolved before any checkout is cut, so a route Settings no longer holds fails
    // the Arena instead of leaving checkouts behind or silently running the candidate on the primary model.
    const models: ArenaCandidateModel[] = [];
    for (let index = 0; index < count; index += 1) {
      models.push(await this.#candidateModel(stage, index));
    }
    const base = await this.#deps.git.head(worktree.path);
    if (!base.trim()) throw new FactoryValidationError(`The lane's checkout at ${worktree.path} has no HEAD commit to cut candidates from.`);
    return { laneCwd: worktree.path, rubric, count, base: base.trim(), models };
  }

  /**
   * The model one candidate of the stage runs on: candidate `index` takes the stage's `routes` round-robin when it
   * names any, else the model its node would launch on — the operator's per-node Settings override, the stage's
   * route, or the model the stage pins with `model:`. Nothing distinct or family-specific is enforced: duplicate
   * routes, or one model for all of them, means the candidates simply share that model. Empty when nothing names a
   * model, and the candidate then starts on HUI's primary model.
   */
  async #candidateModel(stage: FactoryStage | undefined, index: number): Promise<ArenaCandidateModel> {
    if (stage === undefined) return {};
    const routing = this.#deps.models;
    const nodeRoutes = routing === undefined ? {} : await routing.nodeRoutes();
    const listed = (stage.routes ?? []).map((name) => name.trim()).filter((name) => name !== "");
    const route = listed.length > 0 ? listed[index % listed.length] : resolveNodeRoute(stage, nodeRoutes);
    if (route !== undefined && route !== "") {
      if (routing === undefined) {
        throw new FactoryValidationError(`The Arena cannot resolve route "${route}" of stage "${stage.id}" to a model: no Settings routing was given.`);
      }
      const resolved = await routing.route(route);
      const model = resolved.model?.trim() ?? "";
      const thinking = resolved.thinking?.trim() ?? "";
      return {
        route,
        ...(model !== "" ? { model } : {}),
        ...(thinking !== "" ? { thinking } : {}),
      };
    }
    const model = resolveNodeModel(stage, nodeRoutes);
    return model === undefined ? {} : { model };
  }

  /** Cut one isolated checkout for one candidate attempt off the lane's HEAD, on a `factory-arena/` branch. */
  async #cutCandidate(
    request: FactoryArenaRequest,
    candidateId: string,
    optionId: string,
    base: string,
    laneCwd: string,
    created: ArenaCandidateRecord[],
    model: ArenaCandidateModel,
  ): Promise<ArenaCandidateRecord> {
    const cut = await this.#deps.worktrees.create({
      repository: laneCwd,
      title: `${request.laneId} arena ${request.stageId} ${candidateId}`,
      baseRef: base,
      branchPrefix: FACTORY_ARENA_BRANCH_PREFIX,
    });
    const record: ArenaCandidateRecord = {
      id: candidateId,
      path: cut.path,
      cwd: cut.cwd,
      branch: cut.branch,
      base,
      optionId,
      repository: cut.repository,
      ...(model.route !== undefined ? { route: model.route } : {}),
      ...(model.model !== undefined ? { model: model.model } : {}),
      ...(model.thinking !== undefined ? { thinking: model.thinking } : {}),
    };
    created.push(record);
    this.#remember(request.laneId, [record]);
    return record;
  }

  /**
   * Read the lane again before any side effect that follows a candidate's run. Answers the Arena error to return
   * when the lane is missing, not `running` or on another stage, naming in `because` what was therefore not done;
   * `undefined` while the stage still runs.
   */
  async #stageLeftError(request: FactoryArenaRequest, because: string): Promise<{ kind: "error"; message: string } | undefined> {
    const laneNow = await this.#deps.readLane(request.laneId);
    if (laneNow !== undefined && laneNow.status === "running" && laneNow.currentStageId === request.stageId) return undefined;
    const reason = laneNow === undefined
      ? "the lane no longer exists"
      : laneNow.status !== "running"
        ? `the lane is ${laneNow.status}`
        : `the lane is on stage "${laneNow.currentStageId ?? "none"}"`;
    return { kind: "error", message: `Lane ${request.laneId} is no longer running stage "${request.stageId}" (${reason}), ${because}.` };
  }

  async #run(request: FactoryArenaRequest, created: ArenaCandidateRecord[]): Promise<FactoryArenaResult> {
    const { laneCwd, rubric, count, base, models } = await this.#setup(request);
    const entries: Array<{ candidate: ArenaCandidate; label?: string; report: ArenaCandidateReport }> = [];
    const failures: Array<{ id: string; attempts: number; error: string }> = [];
    for (let index = 0; index < count; index += 1) {
      const candidateId = `c${String(index + 1)}`;
      const option = request.options[index % request.options.length]!;
      // No extra read before the first candidate: setup just read the lane. Before every later candidate the lane is
      // read again, so a lane that left the stage cuts no further checkout and settles nothing.
      if (index > 0) {
        const stopped = await this.#stageLeftError(request, `so candidate ${candidateId} was not started`);
        if (stopped !== undefined) return stopped;
      }
      let attempts = 0;
      let lastError: string | undefined;
      let finished = false;
      for (let attempt = 0; attempt <= ARENA_CANDIDATE_MAX_RETRIES; attempt += 1) {
        const record = await this.#cutCandidate(request, candidateId, option.id, base, laneCwd, created, models[index] ?? {});
        const { repository: _repository, ...candidate } = record;
        const brief = arenaBrief({
          laneId: request.laneId,
          stageId: request.stageId,
          candidate,
          request,
          option,
          criteriaCount: rubric.length,
        });
        attempts = attempt + 1;
        let report: ArenaCandidateReport;
        try {
          report = await this.#deps.runCandidate({
            laneId: request.laneId,
            stageId: request.stageId,
            candidate,
            brief,
            option,
            request,
          });
        } catch (error) {
          lastError = messageOf(error);
          const timedOut = error instanceof ArenaCandidateTimeoutError;
          if (!timedOut && attempt < ARENA_CANDIDATE_MAX_RETRIES) {
            // Before every retry, read the lane again: a paused, closed, moved or missing lane starts no retry and no
            // further candidate work, lands nothing and records nothing.
            const stopped = await this.#stageLeftError(request, `so candidate ${candidateId} was not retried`);
            if (stopped !== undefined) return stopped;
            // Discard the failed checkout before cutting its replacement from the same base; one that cannot be
            // removed stays in the list for the final cleanup.
            const discarded = await this.#remove(request.laneId, [record]);
            if (discarded.errors.length === 0) {
              const at = created.indexOf(record);
              if (at >= 0) created.splice(at, 1);
            }
            continue;
          }
          break;
        }
        // Commit the candidate's own work before comparing, so a candidate that did not commit is not lost.
        const committed = await this.#deps.git.commitAll(
          candidate.cwd,
          clip(`factory: lane ${request.laneId} arena ${request.stageId} candidate ${candidate.id}`, ARENA_COMMIT_MESSAGE_LIMIT),
        ).catch((error: unknown) => ({ error: messageOf(error) }));
        if (committed.error !== undefined) {
          return { kind: "error", message: `Candidate ${record.id}'s work could not be committed: ${committed.error}` };
        }
        entries.push({
          candidate,
          ...(option.label !== undefined ? { label: option.label } : {}),
          report,
        });
        finished = true;
        break;
      }
      if (!finished) failures.push({ id: candidateId, attempts, error: lastError ?? "unknown error" });
    }
    // Once every candidate has run or failed, the lane is read once more before anything is compared, recorded or
    // landed: a lane that left the stage while the last candidate ran settles nothing and records nothing.
    const settledLeft = await this.#stageLeftError(request, "so the Arena settled nothing");
    if (settledLeft !== undefined) return settledLeft;
    const failureNote = (failure: { id: string; attempts: number; error: string }): string =>
      `Candidate ${failure.id} could not run after ${failure.attempts} ${failure.attempts === 1 ? "attempt" : "attempts"}: ${failure.error}`;
    if (entries.length === 0) {
      return { kind: "error", message: `No Arena candidate could run: ${failures.map(failureNote).join("; ")}` };
    }
    const comparison = compareArenaCandidates(rubric, entries);
    if (failures.length > 0) {
      const failed = `${failures.map(failureNote).join("; ")}.`;
      comparison.reason = entries.length === 1
        ? `Candidate ${entries[0]!.candidate.id} was the only candidate that finished, so it is the winner; ${failed}`
        : `${comparison.reason} ${failed}`;
    }
    if (comparison.kind === "winner") {
      const winner = comparison.candidates.find((each) => each.candidate.id === comparison.winnerId)!;
      let landed: { changed: boolean };
      try {
        landed = await this.#deps.git.apply({
          laneCwd,
          candidatePath: winner.candidate.path,
          candidateBranch: winner.candidate.branch,
          base,
        });
      } catch (error) {
        return { kind: "error", message: `Candidate ${winner.candidate.id} won but its diff did not apply to the lane's checkout: ${messageOf(error)}` };
      }
      if (landed.changed === false) {
        return { kind: "error", message: `Candidate ${winner.candidate.id} won but produced no change against ${base} to land in the lane's checkout.` };
      }
      // The winner has landed: a failure to record the comparison is reported as a note, never as a failed winner,
      // because replaying the Arena would apply the diff twice.
      await this.#recordComparison(request, rubric, comparison).catch(async (error) => {
        await this.#note(request.laneId, request.stageId, "Arena comparison not recorded", messageOf(error)).catch(() => undefined);
      });
      return { kind: "winner", optionId: winner.candidate.optionId, reason: comparison.reason, summary: winner.summary };
    }
    const artifact = await this.#recordComparison(request, rubric, comparison);
    const options = arenaSplitOptions({
      request,
      rubric,
      comparison,
      ...(artifact !== undefined ? { artifactId: artifact.id } : {}),
    });
    return { kind: "split", options };
  }

  async #recordComparison(
    request: FactoryArenaRequest,
    rubric: readonly ArenaCriterion[],
    comparison: ArenaComparison,
  ): Promise<FactoryArtifact> {
    return this.#deps.recordArtifact({
      laneId: request.laneId,
      stageId: request.stageId,
      kind: "note",
      label: comparison.kind === "winner" ? `Tier 2 Arena comparison: winner ${comparison.winnerId}` : "Tier 2 Arena comparison: split",
      content: arenaComparisonNote({ rubric, comparison, stageId: request.stageId }),
    });
  }

  async #note(laneId: string, stageId: string, label: string, content: string): Promise<FactoryArtifact> {
    return this.#deps.recordArtifact({
      laneId,
      stageId,
      kind: "note",
      label,
      content: clip(content, 2_000),
    });
  }

  /** Remember the given candidates as outstanding for the lane. A retry reuses a candidate id, so checkouts are
   * keyed by their repository, path and branch rather than by id. */
  #remember(laneId: string, records: readonly ArenaCandidateRecord[]): void {
    if (records.length === 0) return;
    const current = this.#candidates.get(laneId) ?? [];
    const known = new Set(current.map(candidateKey));
    for (const record of records) {
      const each = candidateKey(record);
      if (!known.has(each)) {
        current.push(record);
        known.add(each);
      }
    }
    this.#candidates.set(laneId, current);
  }

  /**
   * Remove every given candidate checkout and delete its branch. A candidate that is already gone is tolerated (the
   * worktree port prunes its stale registration); one that cannot be removed stays in the registry for a later
   * `closeArena` and is named in the errors.
   */
  async #remove(laneId: string, records: readonly ArenaCandidateRecord[]): Promise<ArenaCleanupOutcome> {
    const errors: string[] = [];
    let removed = 0;
    const gone: ArenaCandidateRecord[] = [];
    for (const record of records) {
      try {
        const result = await this.#deps.worktrees.remove({
          repository: record.repository,
          path: record.path,
          branch: record.branch,
          force: true,
        });
        if (result.removed) {
          removed += 1;
          gone.push(record);
          continue;
        }
        const reason = result.error ?? (result.risks.length > 0 ? `risks ${result.risks.join(", ")}` : "nothing was removed");
        errors.push(`${record.branch}: ${reason}`);
      } catch (error) {
        // A checkout that is already gone is what a retried cleanup finds: that is not a failure.
        if ((error as { code?: unknown }).code === "ENOENT") {
          removed += 1;
          gone.push(record);
          continue;
        }
        errors.push(`${record.branch}: ${messageOf(error)}`);
      }
    }
    // Only the checkouts this call actually removed leave the registry: a record that could not be removed stays for
    // a later `closeArena`, and every record this call never touched — an earlier finished candidate while a retry
    // discards its own failed checkout — stays tracked.
    const removedKeys = new Set(gone.map(candidateKey));
    const remaining = (this.#candidates.get(laneId) ?? []).filter((each) => !removedKeys.has(candidateKey(each)));
    if (remaining.length === 0) this.#candidates.delete(laneId);
    else this.#candidates.set(laneId, remaining);
    return { removed, errors };
  }
}

/** Build the Arena the engine's `FactoryArenaPort` calls, over the ports `FactoryArenaDeps` names. */
export function createFactoryArena(deps: FactoryArenaDeps): FactoryArena {
  return new GatewayArena(deps);
}
