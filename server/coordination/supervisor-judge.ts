/**
 * HUI's supervisor, tier 1: the model that reads a stopped Autonomous session's digest and says what to do next, once
 * tier 0 (`supervisor-guards.ts`) has said the session is HUI's to continue at all.
 *
 * Two strict-JSON questions, asked of a throwaway utility session: a stop (`continue`, `wait_external`, `ask_operator`
 * or `done`) and one technical question (`answer_technical` or `escalate_dashboard`). It never sees a full transcript
 * and keeps no memory: the digest is rebuilt from the registry, the progress card and the group's rows every time, so
 * the call's cost does not grow with the conversation.
 *
 * Both answers fail closed. Anything unreadable, timed out or ambiguous becomes the decision that keeps the operator in
 * charge: a stop becomes `ask_operator`, and a question becomes `escalate_dashboard`. So does an answer that would take
 * an action only the operator may take (`OPERATOR_ONLY_CATEGORIES` in `supervisor-guards.ts`), which is the one list
 * both prompts and that post-check read.
 *
 * A call that produced nothing at all (HUI's own timeout, an empty answer, a reasoning-only one) is asked once more with
 * the same prompt before it fails closed, because a provider stall has decided nothing and the card it would raise is
 * the operator's work. Any other failure, such as a refusal or a rejected key, is not asked twice: it would fail the
 * same way.
 */
import type { Settings } from "../api/settings.ts";
import { isRetryableUtilityError, runPiUtilityPrompt } from "../runtimes/pi.ts";
import { OPERATOR_ONLY_CATEGORIES, operatorOnlyCategoriesIn, type OperatorOnlyCategory } from "./supervisor-guards.ts";

/** The model gets 25 s per attempt: a supervisor that hangs would hold the session's turn end behind it. */
export const SUPERVISOR_JUDGE_TIMEOUT_MS = 25_000;
/** How many times one verdict is asked. A second attempt at most, so a stalled provider costs a minute and not a card. */
export const SUPERVISOR_JUDGE_ATTEMPTS = 2;
/** The most of a digest's last assistant reply the prompt carries: enough to read the stop, never a whole plan. */
export const SUPERVISOR_DIGEST_REPLY_MAX = 1_200;

/** How HUI drives Autonomous sessions: by itself, or by the rules alone with no model call at all. */
export type SupervisorMode = "auto" | "rules-only";

/** The operator's choice, from Settings → Tools → Supervisor. A gateway that has never saved one runs `auto`. */
export function supervisorMode(settings: Settings): SupervisorMode {
  return settings.sessions?.supervisorMode === "rules-only" ? "rules-only" : "auto";
}

/**
 * The model a verdict runs on, for the mode that session's group resolves to: the `supervisor` route from Settings →
 * Models → Subagent routes, else the utility model. Undefined means no verdict is asked for, which is what rules-only
 * and off both say and what a gateway with no utility model can only do.
 */
export function supervisorJudgeModelFor(settings: Settings, mode: SupervisorMode | "off"): string | undefined {
  if (mode !== "auto") return undefined;
  const route = settings.models.routes.find((candidate) => candidate.name === "supervisor");
  return route?.model || settings.models.utility || undefined;
}

/** The judge model for a session whose mode is Settings' own: a group's `auto` may ask for one Settings turned off. */
export function supervisorJudgeModel(settings: Settings): string | undefined {
  return supervisorJudgeModelFor(settings, supervisorMode(settings));
}

/** What the model says about a stopped session. */
export type StopVerdict =
  /** Go on, with this one next step. */
  | { verdict: "continue"; reason: string; nextStep: string }
  /** It waits on something outside HUI: a check, a review, a deploy. Nothing to do now, nothing for the operator. */
  | { verdict: "wait_external"; reason: string }
  /** Only the operator can decide: HUI raises one card on `/dashboard` and stops driving the session. */
  | { verdict: "ask_operator"; reason: string; title?: string; question?: string; options?: string[] }
  /** The work is finished: nothing left to continue, and nothing left to ask. */
  | { verdict: "done"; reason: string };

/** What the model says about one technical question the session is stopped on. */
export type QuestionVerdict =
  /** The gateway answers it: a chosen option, or text it wrote. */
  | { verdict: "answer_technical"; rationale: string; optionId?: string; text?: string }
  /** It is the operator's after all: the card stays on `/dashboard`. */
  | { verdict: "escalate_dashboard"; rationale: string };

export type StopJudgeRequest = {
  model: string;
  /** The directory the utility session runs in: the session's own, so a relative path in the digest reads as it does. */
  cwd: string;
  /** The compact facts: the goal, the progress card's steps, the group's rows, the last reply and the git/PR facts. */
  digest: string;
};

export type QuestionJudgeRequest = {
  model: string;
  cwd: string;
  /** The question as the session asked it, and the options its card draws, which an answer must name. */
  question: { title: string; detail: string; options: readonly { id: string; label: string }[] };
  /** What the session was doing, in the same compact form a stop verdict reads. */
  digest: string;
  /** The operator-only categories the question's own words hinted at, which an answer has to answer for. */
  hints: readonly OperatorOnlyCategory[];
};

export type SupervisorJudge = {
  stop(request: StopJudgeRequest): Promise<StopVerdict>;
  question(request: QuestionJudgeRequest): Promise<QuestionVerdict>;
};

const OPERATOR_ONLY_ACTIONS = OPERATOR_ONLY_CATEGORIES.map((category) => `- ${category.label}`).join("\n");

const STOP_PROMPT = [
  "You are HUI's supervisor, deciding the next step of one autonomous coding session that has stopped.",
  "You never see the whole conversation and never will. What follows is a digest of it.",
  "Decide only from the digest. Never invent a file, a command, a pull request or a check.",
  "Reply with exactly one JSON object and nothing else, one of:",
  '{"verdict":"continue","reason":"one line","nextStep":"the one concrete thing the session does next"}',
  '{"verdict":"wait_external","reason":"one line"}',
  '{"verdict":"ask_operator","reason":"one line","title":"a card title","question":"the question","options":["a choice","another choice"]}',
  '{"verdict":"done","reason":"one line"}',
  "continue: the session can go on by itself, and nextStep is one step, not a plan.",
  "wait_external: a check, a review or another system is still working; nothing to do and nothing to ask.",
  "ask_operator: only the operator can decide this. Never use it for something you can decide.",
  "done: the work is finished and its report was made.",
  "Only the operator may take any of these actions:",
  OPERATOR_ONLY_ACTIONS,
  "A continue never takes one, promises one or asks for permission to: that is ask_operator by definition.",
  "",
  "Digest:",
].join("\n");

const QUESTION_PROMPT = [
  "You are HUI's supervisor. One autonomous coding session stopped on a technical question, and an operator is not here.",
  "Answer it yourself only when the answer is technical and the options or the session's own work make it clear.",
  "Reply with exactly one JSON object and nothing else, one of:",
  '{"verdict":"answer_technical","rationale":"one line","optionId":"one of the option ids"}',
  '{"verdict":"answer_technical","rationale":"one line","text":"the answer you would type"}',
  '{"verdict":"escalate_dashboard","rationale":"one line"}',
  "Only the operator may take any of these actions, so an answer never takes one:",
  OPERATOR_ONLY_ACTIONS,
  "escalate_dashboard: the question is really one of those, or the options do not settle it.",
  "When unsure, escalate_dashboard.",
  "",
  "Question:",
].join("\n");

/** The first JSON object in whatever the model wrote: a fence, a sentence before it, or neither. */
function firstObject(answer: string): unknown {
  const start = answer.indexOf("{");
  const end = answer.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(answer.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

const string = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);

const strings = (value: unknown): string[] | undefined => Array.isArray(value)
  ? value.flatMap((item) => string(item) ?? [])
  : undefined;

/** The stop verdict a model's answer states, or the one that keeps the operator in charge. A next step that would take an
 * operator-only action is the operator's card: the gateway never sends that prompt. */
export function stopVerdictFromAnswer(answer: string): StopVerdict {
  const parsed = firstObject(answer);
  const record = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  const reason = string(record["reason"]) ?? "";
  switch (record["verdict"]) {
    case "continue": {
      const nextStep = string(record["nextStep"]);
      // A continuation with nothing to do would be a generic "continue", which this supervisor never sends.
      if (!nextStep) return { verdict: "ask_operator", reason: reason || "the supervisor named no next step" };
      const operatorOnly = operatorOnlyCategoriesIn(nextStep)[0];
      if (operatorOnly) return { verdict: "ask_operator", reason: `the next step is ${operatorOnly.label}, which only you may decide`, question: nextStep };
      return { verdict: "continue", reason, nextStep };
    }
    case "wait_external":
      return { verdict: "wait_external", reason: reason || "it waits on something outside HUI" };
    case "ask_operator": {
      const options = strings(record["options"])?.slice(0, 4);
      return {
        verdict: "ask_operator",
        reason: reason || "only the operator can decide",
        ...(string(record["title"]) ? { title: string(record["title"])! } : {}),
        ...(string(record["question"]) ? { question: string(record["question"])! } : {}),
        ...(options?.length ? { options } : {}),
      };
    }
    case "done":
      return { verdict: "done", reason: reason || "the work is finished" };
    default:
      return { verdict: "ask_operator", reason: reason || "the supervisor's answer could not be read" };
  }
}

/**
 * The question verdict an answer states, or `escalate_dashboard`. An `answer_technical` that names neither an option
 * the card draws nor text of its own is an answer nobody can deliver, so it escalates too — and so does text that would
 * take an operator-only action. An option is the session's own words, and the judge was told which categories applied.
 */
export function questionVerdictFromAnswer(answer: string, options: readonly { id: string }[] = []): QuestionVerdict {
  const parsed = firstObject(answer);
  const record = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  const rationale = string(record["rationale"]) ?? "";
  if (record["verdict"] !== "answer_technical") {
    return { verdict: "escalate_dashboard", rationale: rationale || "the supervisor's answer could not be read" };
  }
  const optionId = string(record["optionId"]);
  const text = string(record["text"]);
  const chosen = optionId !== undefined && options.some((option) => option.id === optionId) ? optionId : undefined;
  if (chosen === undefined && text === undefined) {
    return { verdict: "escalate_dashboard", rationale: rationale || "the answer named no option the card draws" };
  }
  // The text reaches the session beside a chosen option too, so it is read whichever shape the answer took.
  const operatorOnly = text === undefined ? undefined : operatorOnlyCategoriesIn(text)[0];
  if (operatorOnly) {
    return { verdict: "escalate_dashboard", rationale: `${operatorOnly.label} is only yours to decide` };
  }
  return { verdict: "answer_technical", rationale: rationale || "a technical question the gateway can answer", ...(chosen ? { optionId: chosen } : {}), ...(text ? { text } : {}) };
}

/** The judge: two prompts to a throwaway utility session, each bounded, each recorded under a diagnostic label so a
 * slow or failing model shows up in `hui doctor` instead of disappearing into a silent stop. */
export function createSupervisorJudge(options: {
  run?: typeof runPiUtilityPrompt;
  timeoutMs?: number;
} = {}): SupervisorJudge {
  const run = options.run ?? runPiUtilityPrompt;
  const timeoutMs = options.timeoutMs ?? SUPERVISOR_JUDGE_TIMEOUT_MS;

  async function ask(request: { model: string; cwd: string; prompt: string }): Promise<string> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await run({ cwd: request.cwd, model: request.model, prompt: request.prompt, timeoutMs });
      } catch (error) {
        // Only a failure the utility call marked retryable is asked again: the same digest, a fresh 25 s.
        if (attempt >= SUPERVISOR_JUDGE_ATTEMPTS || !isRetryableUtilityError(error)) throw error;
      }
    }
  }

  return {
    async stop(request) {
      let answer: string;
      try {
        answer = await ask({ model: request.model, cwd: request.cwd, prompt: `${STOP_PROMPT}\n${request.digest}` });
      } catch (error) {
        // Fail closed: a model that timed out or refused has decided nothing, so the operator does.
        return { verdict: "ask_operator", reason: `the supervisor's check did not answer (${error instanceof Error ? error.message : String(error)})` };
      }
      return stopVerdictFromAnswer(answer);
    },
    async question(request) {
      const options = request.question.options.map((option) => `- ${option.id}: ${option.label}`).join("\n");
      const hints = request.hints.length
        ? `\nYour question's own words hint at: ${request.hints.map((category) => category.label).join("; ")}.\nAnswer only if the result is demonstrably local and recoverable, and say so in your rationale; otherwise escalate_dashboard.`
        : "";
      let answer: string;
      try {
        answer = await ask({
          model: request.model,
          cwd: request.cwd,
          prompt: `${QUESTION_PROMPT}\n${request.question.title}\n${request.question.detail}\n${options ? `\nOptions:\n${options}\n` : ""}${hints}\nDigest:\n${request.digest}`,
        });
      } catch (error) {
        return { verdict: "escalate_dashboard", rationale: `the supervisor's check did not answer (${error instanceof Error ? error.message : String(error)})` };
      }
      return questionVerdictFromAnswer(answer, request.question.options);
    },
  };
}
