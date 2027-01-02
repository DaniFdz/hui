/**
 * HUI's supervisor: what continues an Autonomous session that stopped, with nobody watching.
 *
 * It replaces the push the gateway used to make into a Chief of Staff's chat (the removed `server/heartbeat.ts`): nothing is
 * written into a bot's conversation, no bot turn is spent, and no session is prompted that the operator is looking at.
 * One pass per stopped session, in three tiers:
 *
 * 1. `supervisor-guards.ts` decides for free — the session's own state, what HUI is doing in it, the operator's last
 *    word, and the fingerprint of the stop it already acted on.
 * 2. `supervisor-judge.ts` reads a digest (never the transcript) and answers one strict-JSON verdict.
 * 3. This module carries it out: one `[Supervisor]` continuation, one answered technical question, or one durable ask
 *    on `/dashboard` that stops driving the session until the operator looks. A `done` is settled only when the digest
 *    can point at something the session produced (`unprovenCompletion`); otherwise completion nobody can prove becomes
 *    that ask, with the reason it is unproven.
 *
 * Every pass also takes back the cards the board no longer needs: one whose session the registry lost, one whose question
 * the session no longer shows, and one the session wrote past while running again (`staleness.ts` states the rule).
 * Settling them is one write through the store, and a pass that settles nothing writes nothing, so an idle board does not
 * redraw.
 *
 * A group may answer for its own sessions: `off` leaves every one of them alone, `rules-only` drives them with tier 0
 * alone, and `auto` asks for the judge even where Settings → Tools says rules only. A group that states nothing
 * inherits Settings.
 *
 * Everything it counts is kept in `coordination.json`, beside each session's row: no `sessions.json` migration, and a
 * restart remembers what it already tried. One scan at a time (`previousScan`), at most `MAX_CONCURRENT_AUTO_TURNS`
 * verdicts and continuations at once, a run end as the usual trigger and a two-minute sweep as the fallback. Its
 * dependency type is the other half of the contract: it can read, prompt, answer a question and raise an ask, and it
 * cannot abort, kill, delete or send into a bot's chat.
 */
import { createHash } from "node:crypto";
import type { CoordinationSessionRow, DurableAsk } from "../api/coordination.ts";
import type { GroupSupervisorMode, SessionStatus } from "../api/sessions.ts";
import type { Settings } from "../api/settings.ts";
import { recordDiagnosticEvent } from "../observability.ts";
import { SUPERVISOR_PROMPT_PREFIX } from "../runtimes/turn-origins.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import { staleAskIds, type AskSessionFacts } from "./staleness.ts";
import { CoordinationConflictError, CoordinationNotFoundError, type CoordinationState, type CoordinationStore } from "./store.ts";
import {
  classifyStop, isAbsoluteQuestion, progressAfterContinuation, MAX_CONCURRENT_AUTO_TURNS, MAX_STALL_CONTINUATIONS,
  SUPERVISOR_SWEEP_MS, type EscalationCause, type GuardQuestion, type OperatorOnlyCategory, type StopSkip,
} from "./supervisor-guards.ts";
import { supervisorJudgeModelFor, supervisorMode, type StopVerdict, type SupervisorJudge, type SupervisorMode } from "./supervisor-judge.ts";

export { MAX_CONCURRENT_AUTO_TURNS, SUPERVISOR_SWEEP_MS };

/** What the supervisor may do, and what it may never do: no abort, no kill, no delete, no bot chat. */
export type SupervisorDeps = {
  store: CoordinationStore;
  /** Every session HUI knows, as the registry holds it. */
  records: () => Promise<readonly SessionRecord[]>;
  status: (id: string) => SessionStatus;
  /** Whether this gateway has the session open; a cold one is booted before it is judged. */
  isLive: (id: string) => boolean;
  /** Opens a session's runtime so a stopped run can be continued; false for one HUI cannot open. */
  ensure: (record: SessionRecord) => boolean;
  watchers: (id: string) => readonly { state: string }[];
  subagents: (id: string) => readonly { status: string }[];
  /** The question cards the session is showing right now. */
  questions: (id: string) => readonly GuardQuestion[];
  /** An unsent composer draft a screen reported, and when it last changed; the gateway sees no draft of its own. */
  hasComposerDraft: (id: string) => { at: number } | undefined;
  /** When the operator last said something in this session, from its transcript. */
  lastOperatorAt: (id: string) => number | undefined;
  lastAssistant: (id: string) => string | undefined;
  /** A hash of what the session has produced, so a continuation that changed nothing can be told from one that did. */
  artifactHash: (record: SessionRecord) => string;
  /** One continuation, prefixed with `SUPERVISOR_PROMPT_PREFIX` and named by its deterministic request id. */
  prompt: (id: string, text: string, requestId: string) => Promise<void>;
  /** Settles the live question this session is stopped on, with the body its own question route takes. */
  answerQuestion: (id: string, questionId: string, body: Record<string, unknown>) => Promise<void>;
  runJudge: SupervisorJudge;
  settings: () => Promise<Settings>;
  /** A group's own Supervisor setting, or undefined when it inherits Settings → Tools. Read once per group per pass, so
   * a scan over a long list costs one read per group rather than one per session. */
  groupSupervisorMode?: (group: string) => Promise<GroupSupervisorMode | undefined>;
  now: () => number;
};

/** One thing the supervisor did, which is also what the gateway records in diagnostics. */
export type SupervisorStep =
  | { sessionId: string; action: "continued"; prompt: string }
  | { sessionId: string; action: "resumed"; prompt: string; retry: boolean }
  | { sessionId: string; action: "answered"; questionId: string; answer: string }
  | { sessionId: string; action: "escalated"; cause: EscalationCause; reason: string }
  | { sessionId: string; action: "asked"; reason: string }
  | { sessionId: string; action: "waiting"; reason: string }
  | { sessionId: string; action: "finished"; reason: string }
  | { sessionId: string; action: "booted" }
  | { sessionId: string; action: "skipped"; skip: StopSkip }
  | { sessionId: string; action: "failed"; reason: string };

export type SupervisorOutcome = { steps: SupervisorStep[] };

/** The facts a stop verdict reads: the operator's goal, HUI's own progress card, the group, the reply and the git
 * facts. Everything is bounded, so a long conversation costs no more than a short one. */
export type SupervisorDigest = {
  title: string;
  group: string;
  status: SessionStatus;
  goal?: string;
  /** HUI's progress card: its summary and the steps it lists, in its own order. */
  progress?: { summary?: string; steps: readonly string[] };
  /** The other sessions of the group, as the board shows them, so a verdict can see what the work waits on. */
  groupRows: readonly string[];
  /** The newest assistant reply, clipped to what a verdict needs to read the stop. */
  lastReply?: string;
  branch?: string;
  pullRequest?: string;
  /** Why the session stopped, in HUI's words: a failure, an interruption, or an idle turn. */
  reason?: string;
};

const REPLY_MAX = 1_200;
const GROUP_ROWS_MAX = 8;

const firstLine = (text: string | undefined, max: number): string | undefined => {
  const line = text?.split("\n").map((each) => each.trim()).find((each) => each.length > 0);
  return line ? line.slice(0, max) : undefined;
};

/** The digest as the judge reads it: labelled lines, nothing a model has to parse twice. */
export function supervisorDigestText(digest: SupervisorDigest): string {
  const lines = [
    `Session: ${digest.title} (${digest.group})`,
    `Status: ${digest.status}`,
  ];
  if (digest.goal) lines.push(`Goal: ${digest.goal}`.slice(0, 600));
  if (digest.progress?.summary) lines.push(`Progress: ${digest.progress.summary}`.slice(0, 600));
  if (digest.progress?.steps.length) lines.push(`Plan:\n${digest.progress.steps.map((step) => `- ${step}`).join("\n")}`);
  if (digest.branch || digest.pullRequest) lines.push(`Git: ${[digest.branch, digest.pullRequest].filter(Boolean).join("; ")}`);
  if (digest.groupRows.length) lines.push(`Group:\n${digest.groupRows.map((row) => `- ${row}`).join("\n")}`);
  if (digest.reason) lines.push(`Why it stopped: ${digest.reason}`.slice(0, 400));
  if (digest.lastReply) lines.push(`Last reply:\n${digest.lastReply.slice(0, REPLY_MAX)}`);
  return lines.join("\n");
}

const WORKING = new Set(["starting", "running"]);

/** A session status that means a turn is already HUI's to run: nothing may be prompted into it. */
const TURN_GOING = new Set(["starting", "running"]);

/** One question's options, as ids a verdict can name: the id the card carries, or its position when it has none. */
function questionOptions(question: GuardQuestion | undefined): { id: string; label: string }[] {
  const first = question?.questions?.[0]?.options;
  const raw = first ?? question?.options ?? [];
  return raw.flatMap((option, index) => {
    const label = typeof option === "string" ? option : option.label;
    const id = typeof option === "string" ? String(index) : (option as { id?: string }).id ?? String(index);
    return label ? [{ id, label }] : [];
  });
}

/** What the session's own question route takes for this answer. */
function answerBody(question: GuardQuestion, answer: { optionId?: string; text?: string }): Record<string, unknown> {
  const option = questionOptions(question).find((each) => each.id === answer.optionId);
  if (question.questions?.length && question.questions[0]!.options?.length) {
    return { answers: [{ selected: option ? [option.label] : [], ...(answer.text ? { custom: answer.text } : {}) }] };
  }
  return { value: option?.label ?? answer.text ?? "" };
}

/** The ask a session waits on but HUI will not answer: raised once, and the session stops being driven. */
function askFor(options: {
  record: SessionRecord;
  kind: DurableAsk["kind"];
  title: string;
  question: string;
  why: string;
  options?: string[];
  fingerprint: string;
  now: number;
}): DurableAsk {
  const { record } = options;
  return {
    // The fingerprint is in the id too, so a stall that comes back after the operator read it is a new card.
    id: `supervisor:${record.id}:${options.kind}:${options.fingerprint.slice(0, 12)}`,
    sessionId: record.id,
    sessionTitle: record.title,
    group: record.group,
    kind: options.kind,
    title: options.title,
    question: options.question,
    why: options.why,
    options: (options.options ?? []).slice(0, 4).map((label, index) => ({ id: String(index), label })),
    freeText: true,
    evidence: [],
    state: "open",
    createdAt: new Date(options.now).toISOString(),
    fingerprint: options.fingerprint,
  };
}

/** What the session has produced, so a continuation that changed nothing can be told from one that did. */
export function supervisorArtifactHash(input: {
  /** The assistant's own output: what it built, fixed or changed. */
  lastReply?: string;
  /** How much the conversation grew, which any run at all moves. */
  activity: number;
  branch?: string;
  pullRequest?: string;
}): string {
  return createHash("sha256")
    .update(JSON.stringify({ v: 1, reply: (input.lastReply ?? "").trim(), activity: input.activity, branch: input.branch ?? "", pr: input.pullRequest ?? "" }))
    .digest("hex");
}

/** The request id a continuation carries: one per session per stop, so the same stop can never be sent twice. */
export function supervisorRequestId(sessionId: string, fingerprint: string): string {
  return `supervisor:${sessionId}:${fingerprint}`;
}

/**
 * What a `done` verdict has to point at, from the facts the digest already carries: something the session produced that
 * can be checked. It is undefined when one of them proves the work, and the phrase naming what is missing when none does.
 * The newest reply is the claim, never the proof, so it is not read here: a stop that points at no branch, no pull
 * request and no completed step is not finished work, whatever it says.
 */
export function unprovenCompletion(digest: SupervisorDigest): string | undefined {
  const steps = digest.progress?.steps ?? [];
  if (digest.pullRequest || digest.branch || (steps.length > 0 && steps.every((step) => step.startsWith("completed:")))) {
    return undefined;
  }
  return "it names no branch, no pull request and no completed step";
}

/** The row HUI writes when no Captain ever stated one: the board's own shape, with the supervisor's counters at zero. */
function rowBase(record: SessionRecord, now: number): CoordinationSessionRow {
  return {
    sessionId: record.id,
    title: record.title,
    group: record.group,
    state: "executing",
    dependsOn: [],
    files: [],
    contractRev: 0,
    appliedRev: 0,
    supervisorAttempts: 0,
    supervisorBudget: MAX_STALL_CONTINUATIONS,
    autoAnsweredCount: 0,
    driver: "supervisor",
    updatedAt: new Date(now).toISOString(),
  };
}

/** A stop's fingerprint: what the last verdict was about. A run that says the same thing again is never re-judged. */
function stopFingerprint(input: {
  status: SessionStatus;
  goalStatus?: string;
  lastReply?: string;
  questionIds: readonly string[];
  runFailed: boolean;
}): string {
  return createHash("sha256")
    .update(JSON.stringify({ v: 1, ...input, lastReply: input.lastReply?.trim() ?? "" }))
    .digest("hex");
}

/** At most `max` tasks at once, the rest waiting in the order they asked. */
function semaphore(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    active += 1;
    try {
      return await task();
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  };
}

export function createSupervisor(deps: SupervisorDeps) {
  /** One scan at a time: the sweep, a run end and the operator's control chain behind each other. */
  let previousScan: Promise<unknown> = Promise.resolve();
  const limit = semaphore(MAX_CONCURRENT_AUTO_TURNS);

  /** Every session the supervisor may drive: Autonomous, its own, and not a bot's chat, a child, or a session that runs on
   * a worker — that one resumes on its own machine, and this gateway never wakes a machine to continue it. */
  const drivable = (record: SessionRecord): boolean =>
    record.autonomous === true && !record.archived && record.bot === undefined && record.parentId === undefined
    && record.worker === undefined;

  /** What one session's group leaves HUI to do: its own mode, or Settings → Tools when the group states none. */
  async function modeFor(group: string, settings: Settings): Promise<SupervisorMode | "off"> {
    return (await deps.groupSupervisorMode?.(group)) ?? supervisorMode(settings);
  }

  /** One group's answer per group in a pass, so a scan over a long sidebar costs one read per group, not per session. */
  async function modesFor(groups: readonly string[], settings: Settings): Promise<Map<string, SupervisorMode | "off">> {
    const wanted = [...new Set(groups)];
    const read = await Promise.all(wanted.map(async (group) => [group, await modeFor(group, settings)] as const));
    return new Map(read);
  }

  function chain<T>(run: () => Promise<T>): Promise<T> {
    const next = previousScan.then(run, run);
    previousScan = next.catch(() => undefined);
    return next;
  }

  /**
   * The cards whose session has moved on since they were raised, settled so the board stops asking about work that is
   * done. `only` names the one session a run end is about; a sweep settles every session's cards. The state the caller
   * should go on with comes back: a pass that settles nothing writes nothing and hands back what it read, and one whose
   * cards another writer settled first reads the board again rather than handing back the state before that write.
   */
  async function settleStaleAsks(
    state: CoordinationState,
    records: readonly SessionRecord[],
    only?: string,
  ): Promise<CoordinationState> {
    const asks = only === undefined ? state.asks : state.asks.filter((ask) => ask.sessionId === only);
    // Only the sessions an open card names are asked about: a session with no card, and one whose three cards name it,
    // costs one read of its own facts.
    const known = new Map(records.map((record) => [record.id, record]));
    const sessions = new Map<string, AskSessionFacts>();
    for (const ask of asks) {
      if (ask.state !== "open") continue;
      const record = known.get(ask.sessionId);
      if (!record || sessions.has(record.id)) continue;
      sessions.set(record.id, {
        shownQuestionIds: deps.questions(record.id).map((question) => question.id),
        updatedAt: record.updatedAt,
      });
    }
    const stale = staleAskIds(asks, sessions);
    if (stale.length === 0) return state;
    const expired = await deps.store.expireAsks(stale);
    // Not one card settled: another writer settled them all between this pass's read and its write.
    if (expired.length === 0) return deps.store.read();
    const settled = asks.filter((ask) => expired.includes(ask.id));
    const kinds = [...new Set(settled.map((ask) => ask.kind))];
    const sessionIds = new Set(settled.map((ask) => ask.sessionId));
    recordDiagnosticEvent({
      area: "session",
      level: "info",
      action: "coordination_asks_settled",
      summary: `Settled ${expired.length} dashboard card${expired.length === 1 ? "" : "s"} whose session moved on: ${kinds.join(", ")}`.slice(0, 300),
      ...(sessionIds.size === 1 ? { sessionId: [...sessionIds][0]! } : {}),
    });
    return deps.store.read();
  }

  /** One session's row as stored, and its group's other rows for the digest. */
  function storedRow(state: Awaited<ReturnType<CoordinationStore["read"]>>, record: SessionRecord): CoordinationSessionRow | undefined {
    return state.groups[record.group]?.rows[record.id];
  }

  /** The row written back for one session: its counters, its note and whether the supervisor still drives it. */
  function patch(record: SessionRecord, values: Partial<CoordinationSessionRow>, now: number): Promise<CoordinationSessionRow> {
    return deps.store.patchSessionRow(record.group, rowBase(record, now), { ...values, updatedAt: new Date(now).toISOString() });
  }

  async function digestFor(
    state: Awaited<ReturnType<CoordinationStore["read"]>>,
    record: SessionRecord,
    row: CoordinationSessionRow | undefined,
    reason: string | undefined,
  ): Promise<SupervisorDigest> {
    const groupRows = Object.values(state.groups[record.group]?.rows ?? {})
      .filter((each) => each.sessionId !== record.id)
      .slice(0, GROUP_ROWS_MAX)
      .map((each) => `${each.title} — ${each.state}${each.prLabel ? ` — ${each.prLabel}` : ""}${each.lastSupervisorNote ? ` — ${each.lastSupervisorNote}` : ""}`);
    return {
      title: record.title,
      group: record.group,
      status: deps.status(record.id),
      ...(record.goal?.objective ? { goal: record.goal.objective } : {}),
      ...(record.progress
        ? {
          progress: {
            ...(record.progress.markdown ? { summary: record.progress.markdown } : {}),
            steps: record.progress.steps.map((step) => `${step.status}: ${step.step}`),
          },
        }
        : {}),
      groupRows,
      ...(deps.lastAssistant(record.id) ? { lastReply: deps.lastAssistant(record.id)! } : {}),
      ...(row?.branch ? { branch: row.branch } : {}),
      ...(row?.prLabel ? { pullRequest: row.prLabel } : {}),
      ...(reason ? { reason } : {}),
    };
  }

  /** The one ask that is the operator's alone, raised once per stalled facts. */
  async function raiseStalled(record: SessionRecord, cause: EscalationCause, reason: string, fingerprint: string, now: number): Promise<void> {
    await deps.store.raiseAsk(askFor({
      record,
      kind: "stalled",
      title: `"${record.title}" is stalled`,
      question: `${reason}. What should it do next?`,
      why: `HUI's supervisor stopped driving this session after ${reason}.`,
      fingerprint: `${cause}:${fingerprint}`,
      now,
    }));
    await patch(record, {
      paused: true,
      lastFingerprint: fingerprint,
      lastSupervisorNote: `[Supervisor] Stopped driving it: ${reason}. This is on your dashboard.`,
    }, now);
  }

  /** One session, one decision. Everything it writes goes through `store.patchSessionRow`, so a restart resumes here. */
  async function step(
    record: SessionRecord,
    state: Awaited<ReturnType<CoordinationStore["read"]>>,
    judgeModel: string | undefined,
    mode: SupervisorMode | "off",
    now: number,
  ): Promise<SupervisorStep> {
    const row = storedRow(state, record);
    const status = deps.status(record.id);
    const questions = deps.questions(record.id);
    const lastReply = deps.lastAssistant(record.id);
    const absoluteQuestions = state.asks.filter((ask) => ask.sessionId === record.id
      && (ask.state === "open" || ask.state === "answered") && isAbsoluteQuestion(ask));
    // This contract has no view of HUI's chat queue: a queued message either starts its turn at once or waits behind
    // one, and both read as `running` here long before the next sweep.
    const queued = 0;
    const fingerprint = stopFingerprint({
      status,
      ...(record.goal?.status ? { goalStatus: record.goal.status } : {}),
      ...(lastReply ? { lastReply } : {}),
      questionIds: questions.map((question) => question.id),
      runFailed: record.runFailedAt !== undefined,
    });
    const decision = classifyStop({
      autonomous: record.autonomous === true,
      archived: record.archived === true,
      botChat: record.bot !== undefined,
      subagent: record.parentId !== undefined,
      planning: row?.state === "planning",
      paused: row?.paused === true,
      ...(record.goal?.status ? { goalStatus: record.goal.status } : {}),
      status,
      queued,
      runningWatchers: deps.watchers(record.id).filter((watcher) => watcher.state === "running").length,
      workingSubagents: deps.subagents(record.id).filter((child) => WORKING.has(child.status)).length,
      openAbsoluteQuestions: absoluteQuestions.length,
      ...(deps.hasComposerDraft(record.id) ? { composerDraftAt: deps.hasComposerDraft(record.id)!.at } : {}),
      ...(deps.lastOperatorAt(record.id) !== undefined ? { lastOperatorAt: deps.lastOperatorAt(record.id)! } : {}),
      fingerprint,
      ...(row?.lastFingerprint ? { lastFingerprint: row.lastFingerprint } : {}),
      artifactHash: deps.artifactHash(record),
      ...(row?.lastArtifactHash ? { lastArtifactHash: row.lastArtifactHash } : {}),
      stallAttempts: row?.supervisorAttempts ?? 0,
      totalContinuations: row?.totalContinuations ?? 0,
      noProgressStreak: row?.noProgressStreak ?? 0,
      interrupted: record.runStartedAt !== undefined && !TURN_GOING.has(status),
      retryableFailure: record.runFailedAt !== undefined,
      groupSupervisorOff: mode === "off",
      ...(record.runPrompt ? { resumePrompt: record.runPrompt } : {}),
      ...(questions.find((question) => !isAbsoluteQuestion(question)) ? { question: questions.find((question) => !isAbsoluteQuestion(question))! } : {}),
    }, now);

    if (decision.kind === "skip") return { sessionId: record.id, action: "skipped", skip: decision.skip };

    if (decision.kind === "escalate") {
      await raiseStalled(record, decision.cause, decision.reason, fingerprint, now);
      return { sessionId: record.id, action: "escalated", cause: decision.cause, reason: decision.reason };
    }

    if (decision.kind === "resume") {
      return limit(() => sendContinuation(record, row, decision.prompt, status, fingerprint, now, { resumed: true, retry: decision.retry }));
    }

    if (decision.kind === "triage-question") {
      // Rules only, or no model to ask: the card stays where the operator already looks.
      if (!judgeModel) return { sessionId: record.id, action: "skipped", skip: "hard-question" };
      return limit(() => answerQuestion(record, row, decision.question, decision.hints, state, judgeModel, fingerprint, now));
    }

    // A stop: tier 1 reads the digest, and a gateway without a model leaves the session exactly as it is.
    if (!judgeModel) return { sessionId: record.id, action: "skipped", skip: "unchanged" };
    return limit(async (): Promise<SupervisorStep> => {
      const digest = await digestFor(state, record, row, record.runFailedAt ? "the last run failed" : record.runStartedAt ? "the run was interrupted" : undefined);
      const verdict = await deps.runJudge.stop({ model: judgeModel, cwd: record.cwd, digest: supervisorDigestText(digest) });
      if (verdict.verdict === "continue") {
        return sendContinuation(record, row, `${verdict.nextStep}\n\nWhy: ${verdict.reason}`, status, fingerprint, now, { resumed: false });
      }
      if (verdict.verdict === "wait_external") {
        await patch(record, { lastFingerprint: fingerprint, lastSupervisorNote: `[Supervisor] Waiting: ${verdict.reason}` }, now);
        return { sessionId: record.id, action: "waiting", reason: verdict.reason };
      }
      // A `done` nothing in the digest proves is the operator's question, raised exactly as `ask_operator` is.
      const unproven = verdict.verdict === "done" ? unprovenCompletion(digest) : undefined;
      const settled: StopVerdict = verdict.verdict === "done" && unproven !== undefined
        ? {
          verdict: "ask_operator",
          reason: `it reports the work is done${digest.goal ? ` ("${digest.goal}")` : ""}, but ${unproven}`,
          title: `"${record.title}" finished without proof`,
          question: `It says the work is done${digest.goal ? ` for "${digest.goal}"` : ""}, but ${unproven}. Is it finished, or should it go on?`,
        }
        : verdict;
      if (settled.verdict === "done") {
        await patch(record, {
          paused: true,
          lastFingerprint: fingerprint,
          lastSupervisorNote: `[Supervisor] Finished: ${settled.reason}`,
        }, now);
        return { sessionId: record.id, action: "finished", reason: settled.reason };
      }
      await deps.store.raiseAsk(askFor({
        record,
        kind: "question",
        title: settled.title ?? `"${record.title}" needs you`,
        question: settled.question ?? settled.reason,
        why: `HUI's supervisor stopped driving this session because only you can decide this: ${settled.reason}`,
        ...(settled.options ? { options: settled.options } : {}),
        fingerprint,
        now,
      }));
      await patch(record, {
        paused: true,
        lastFingerprint: fingerprint,
        lastSupervisorNote: `[Supervisor] Asked you: ${settled.reason}`,
      }, now);
      return { sessionId: record.id, action: "asked", reason: settled.reason };
    });
  }

  /** One continuation, with the counters a restart needs: how many, how many in a row changed nothing, and the stop. */
  async function sendContinuation(
    record: SessionRecord,
    row: CoordinationSessionRow | undefined,
    body: string,
    status: SessionStatus,
    fingerprint: string,
    now: number,
    options: { resumed: boolean; retry?: boolean },
  ): Promise<SupervisorStep> {
    // A session cannot take a prompt while its turn runs: the operator's next message sets it going instead.
    if (TURN_GOING.has(status)) return { sessionId: record.id, action: "skipped", skip: "active-turn" };
    const text = `${SUPERVISOR_PROMPT_PREFIX} ${body}`;
    try {
      await deps.prompt(record.id, text, supervisorRequestId(record.id, fingerprint));
    } catch (error) {
      return { sessionId: record.id, action: "failed", reason: error instanceof Error ? error.message : String(error) };
    }
    const progress = progressAfterContinuation(
      { noProgressStreak: row?.noProgressStreak ?? 0, ...(row?.lastArtifactHash ? { lastArtifactHash: row.lastArtifactHash } : {}) },
      deps.artifactHash(record),
    );
    await patch(record, {
      supervisorAttempts: (row?.supervisorAttempts ?? 0) + 1,
      totalContinuations: (row?.totalContinuations ?? 0) + 1,
      noProgressStreak: progress.noProgressStreak,
      lastArtifactHash: progress.lastArtifactHash,
      lastFingerprint: fingerprint,
      lastSupervisorNote: `[Supervisor] Continued it: ${firstLine(body, 200) ?? "the next step"}`,
    }, now);
    return options.resumed
      ? { sessionId: record.id, action: "resumed", prompt: text, retry: options.retry === true }
      : { sessionId: record.id, action: "continued", prompt: text };
  }

  /** A technical question the gateway answers itself, recorded so the dashboard says who answered it. */
  async function answerQuestion(
    record: SessionRecord,
    row: CoordinationSessionRow | undefined,
    question: GuardQuestion,
    hints: readonly OperatorOnlyCategory[],
    state: Awaited<ReturnType<CoordinationStore["read"]>>,
    model: string,
    fingerprint: string,
    now: number,
  ): Promise<SupervisorStep> {
    const digest = await digestFor(state, record, row, "it stopped on a question");
    const verdict = await deps.runJudge.question({
      model,
      cwd: record.cwd,
      question: {
        title: question.title ?? question.question ?? "A question",
        detail: question.message ?? question.question ?? "",
        options: questionOptions(question),
      },
      hints,
      digest: supervisorDigestText(digest),
    });
    const ask = state.asks.find((each) => each.sessionId === record.id && (each.questionId ?? each.id) === question.id);
    if (verdict.verdict === "escalate_dashboard") {
      // The question stays the operator's: the stop it belongs to is recorded, so the same one is not judged again
      // until the question, the reply or the session's state moves it.
      await patch(record, { lastFingerprint: fingerprint, lastSupervisorNote: `[Supervisor] Left a question for you: ${verdict.rationale}` }, now);
      return { sessionId: record.id, action: "skipped", skip: "hard-question" };
    }
    const answer = questionOptions(question).find((option) => option.id === verdict.optionId)?.label ?? verdict.text ?? "";
    try {
      await deps.answerQuestion(record.id, question.id, answerBody(question, verdict));
    } catch (error) {
      // The card stays on the dashboard, with the reason: the operator can still answer it there.
      if (ask) await deps.store.markDeliveryError(ask.id, error instanceof Error ? error.message : String(error)).catch(() => undefined);
      await patch(record, { lastSupervisorNote: `[Supervisor] Could not answer: ${error instanceof Error ? error.message : String(error)}` }, now);
      return { sessionId: record.id, action: "failed", reason: error instanceof Error ? error.message : String(error) };
    }
    if (ask) await deps.store.markDelivered(ask.id).catch(() => undefined);
    await patch(record, {
      autoAnsweredCount: (row?.autoAnsweredCount ?? 0) + 1,
      lastSupervisorNote: `[Supervisor answered] ${firstLine(answer, 200) || verdict.rationale}`,
    }, now);
    return { sessionId: record.id, action: "answered", questionId: question.id, answer };
  }

  /** The sweep: every drivable session, at most `MAX_CONCURRENT_AUTO_TURNS` of them judged at once. */
  async function scan(): Promise<SupervisorOutcome> {
    return chain(async () => {
      const [records, settings] = await Promise.all([deps.records(), deps.settings()]);
      const now = deps.now();
      // Before the steps, so a card this sweep raises is the operator's until the next one: it is never settled on its
      // way onto the board.
      const state = await settleStaleAsks(await deps.store.read(), records);
      const drivableRecords = records.filter(drivable);
      const modes = await modesFor(drivableRecords.map((record) => record.group), settings);
      const steps = await Promise.all(drivableRecords
        .map((record) => {
          const mode = modes.get(record.group) ?? supervisorMode(settings);
          return step(record, state, supervisorJudgeModelFor(settings, mode), mode, now).catch((error: unknown): SupervisorStep => ({
            sessionId: record.id, action: "failed", reason: error instanceof Error ? error.message : String(error),
          }));
        }));
      return { steps };
    });
  }

  /** A run ended somewhere: judge that one session, and nothing else. A run the operator stopped is not judged. */
  function runEnded(sessionId: string, options?: { stopped?: boolean }): Promise<SupervisorOutcome> {
    if (options?.stopped === true) return Promise.resolve({ steps: [] });
    return chain(async () => {
      const records = await deps.records();
      const record = records.find((each) => each.id === sessionId);
      // A card leaves seconds after its session's run ends, rather than at the next two-minute sweep.
      const state = await settleStaleAsks(await deps.store.read(), records, sessionId);
      if (!record || !drivable(record)) return { steps: [] };
      const settings = await deps.settings();
      const mode = await modeFor(record.group, settings);
      const step0 = await step(record, state, supervisorJudgeModelFor(settings, mode), mode, deps.now())
        .catch((error: unknown): SupervisorStep => ({ sessionId, action: "failed", reason: error instanceof Error ? error.message : String(error) }));
      return { steps: [step0] };
    });
  }

  /**
   * A started gateway: every Autonomous session HUI may drive is opened once, so a run this machine lost mid-turn is
   * recovered even when nobody has that chat in front of them, and then one sweep runs. A session on a worker is left
   * to that machine, one whose group sets Supervisor Off is left to the operator, and one the operator paused — the
   * session's own goal, or the supervisor's row — waits for the operator.
   */
  async function boot(): Promise<SupervisorOutcome> {
    const state = await deps.store.read();
    const settings = await deps.settings();
    const records = (await deps.records()).filter(drivable);
    const modes = await modesFor(records.map((record) => record.group), settings);
    const started: string[] = [];
    for (const record of records) {
      if ((modes.get(record.group) ?? supervisorMode(settings)) === "off") continue;
      // A settled goal is finished work: nothing to recover, so its runtime is not started.
      if (record.goal?.status === "complete" || record.goal?.status === "paused") continue;
      if (storedRow(state, record)?.paused === true) continue;
      if (deps.isLive(record.id)) continue;
      if (deps.ensure(record)) started.push(record.id);
    }
    const outcome = await scan();
    const judged = new Set(outcome.steps.map((each) => each.sessionId));
    return { steps: [
      ...started.filter((sessionId) => !judged.has(sessionId)).map((sessionId): SupervisorStep => ({ sessionId, action: "booted" })),
      ...outcome.steps,
    ] };
  }

  /** The operator's control of one session: stop driving it, drive it again, or drive it now. */
  async function control(sessionId: string, action: "pause" | "resume" | "continue-now"): Promise<CoordinationSessionRow> {
    return chain(async () => {
      const record = (await deps.records()).find((each) => each.id === sessionId);
      if (!record) throw new CoordinationNotFoundError(`Unknown session: ${sessionId}`);
      if (record.autonomous !== true) throw new CoordinationConflictError("That session does not run Autonomous, so HUI's supervisor has nothing to drive.");
      const now = deps.now();
      if (action === "pause") {
        return patch(record, { paused: true, lastSupervisorNote: "[Supervisor] Paused by you." }, now);
      }
      // Driving it again starts from a clean slate: the stalls, the streak and the stop it last acted on are gone.
      const cleared = { paused: false, supervisorAttempts: 0, noProgressStreak: 0, lastFingerprint: undefined, lastArtifactHash: undefined, lastSupervisorNote: action === "resume" ? "[Supervisor] Resumed by you." : "[Supervisor] Continuing now, as you asked." };
      await patch(record, cleared, now);
      const settings = await deps.settings();
      const state = await deps.store.read();
      // An explicit "continue now" still resumes a session whose group sets Supervisor Off: the operator asked for this
      // one, and without a judge the continuation it takes is the mechanical one rules-only makes.
      const mode = await modeFor(record.group, settings);
      await step(record, state, supervisorJudgeModelFor(settings, mode), mode, now)
        .catch(() => undefined);
      return (await deps.store.read()).groups[record.group]?.rows[record.id] ?? patch(record, cleared, now);
    });
  }

  return { scan, runEnded, boot, control };
}

export type Supervisor = ReturnType<typeof createSupervisor>;
