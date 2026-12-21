/**
 * Pure view model for the Factory Decisions card: open decisions in queue order (priority, then oldest), the
 * questionnaire prompt mapped from a decision's 1-8 questions, preview resolution (an option's own proof over the
 * decision's shared proof), and the structured answer payloads the card and the Agent Lanes popover send. Every
 * function takes the gateway's published payload and returns what the card draws or sends; nothing here fetches.
 */
import type {
  FactoryDecision,
  FactoryDecisionAnswerEntry,
  FactoryDecisionOption,
  FactoryDecisionQuestion,
} from "../../api/schema/factory.ts";
import type { QuestionnaireQuestion } from "../../api/schema/sessions.ts";
import { questionnairePreview, type QuestionnairePreview, type QuestionnairePreviewFields } from "../questionnaire-preview.ts";

/** Client-side undo window before committing an answer to the gateway. */
export const REVIEW_UNDO_MS = 5_000;

/** One structured answer the card sends: question headers and selected labels, plus any typed text. */
export type DecisionReply = { selected: readonly string[]; custom?: string };

/** What answering one card commits to the gateway. */
export type ReviewCommitAnswer = {
  optionId?: string;
  answers?: FactoryDecisionAnswerEntry[];
};

/** One open decision as the Decisions card draws it: brief, questions, options and shared proof. */
export type ReviewDecisionItem = {
  id: string;
  laneId: string;
  title: string;
  headerLabel: string;
  whatChanged: string;
  whyBlocked: string;
  recommendation: string;
  questions: readonly FactoryDecisionQuestion[];
  options: readonly FactoryDecisionOption[];
  /** The decision-level shared proof shown by default. */
  preview: QuestionnairePreview | undefined;
  previewFields: QuestionnairePreviewFields;
  decision: FactoryDecision;
  createdAtMs: number;
};

const textOf = (value: string | undefined, fallback: string): string => {
  const trimmed = value?.trim() ?? "";
  return trimmed || fallback;
};

/** Project one decision onto the card's view model. */
export function toReviewDecisionItem(decision: FactoryDecision): ReviewDecisionItem {
  const createdAtMs = Date.parse(decision.createdAt);
  const previewFields: QuestionnairePreviewFields = {
    ...(decision.preview !== undefined ? { preview: decision.preview } : {}),
    ...(decision.previewHtml !== undefined ? { previewHtml: decision.previewHtml } : {}),
    ...(decision.previewImage !== undefined ? { previewImage: decision.previewImage } : {}),
    ...(decision.previewVideo !== undefined ? { previewVideo: decision.previewVideo } : {}),
    ...(decision.previewMermaid !== undefined ? { previewMermaid: decision.previewMermaid } : {}),
  };
  const whatChanged = textOf(decision.whatChanged, textOf(decision.impact.headline, "Decision needed"));
  const whyBlocked = textOf(decision.whyBlocked, textOf(decision.impact.detail, "The lane is waiting on your decision."));
  const recommendation = textOf(decision.recommendation, "Review the brief and answer the questionnaire.");
  const questions = decision.questions.length > 0
    ? decision.questions
    : [{
      header: "Decision",
      question: whatChanged,
      multiSelect: false,
      options: decision.options.map((option) => ({
        label: option.label,
        ...(option.description !== undefined ? { description: option.description } : {}),
        ...(option.preview !== undefined ? { preview: option.preview } : {}),
        ...(option.previewHtml !== undefined ? { previewHtml: option.previewHtml } : {}),
        ...(option.previewImage !== undefined ? { previewImage: option.previewImage } : {}),
        ...(option.previewVideo !== undefined ? { previewVideo: option.previewVideo } : {}),
        ...(option.previewMermaid !== undefined ? { previewMermaid: option.previewMermaid } : {}),
      })),
      input: "options" as const,
    }];
  const { project, lane, stage, loop } = decision.header;
  return {
    id: decision.id,
    laneId: decision.laneId,
    title: textOf(decision.impact.headline, whatChanged),
    headerLabel: `${project} · ${lane} · ${stage} · loop ${loop}`,
    whatChanged,
    whyBlocked,
    recommendation,
    questions,
    options: decision.options,
    preview: questionnairePreview(previewFields),
    previewFields,
    decision,
    createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : 0,
  };
}

/** Open decisions only, in the queue's order: priority high to low, then oldest first, id breaking a tie. */
export function queueDecisionItems(decisions: readonly FactoryDecision[]): readonly ReviewDecisionItem[] {
  return decisions
    .filter((decision) => decision.status === "open")
    .map((decision) => toReviewDecisionItem(decision))
    .sort((left, right) => {
      const byPriority = right.decision.priority - left.decision.priority;
      if (byPriority !== 0) return byPriority;
      const byAge = left.createdAtMs - right.createdAtMs;
      if (byAge !== 0) return byAge;
      return left.id.localeCompare(right.id);
    });
}

/** The proof fields an option carries, if any. */
export function optionPreviewFields(option: Pick<FactoryDecisionOption, "preview" | "previewHtml" | "previewImage" | "previewVideo" | "previewMermaid"> | undefined): QuestionnairePreviewFields {
  if (!option) return {};
  return {
    ...(option.preview !== undefined ? { preview: option.preview } : {}),
    ...(option.previewHtml !== undefined ? { previewHtml: option.previewHtml } : {}),
    ...(option.previewImage !== undefined ? { previewImage: option.previewImage } : {}),
    ...(option.previewVideo !== undefined ? { previewVideo: option.previewVideo } : {}),
    ...(option.previewMermaid !== undefined ? { previewMermaid: option.previewMermaid } : {}),
  };
}

/**
 * The preview shown beside the questionnaire: the active option's own proof when it defines one, else the decision's
 * shared proof. Returns the label the pane names as well as the proof itself.
 */
export function resolveDecisionPreview(
  item: Pick<ReviewDecisionItem, "preview" | "previewFields" | "questions" | "options">,
  activeOptionLabel?: string,
): { preview: QuestionnairePreview; label: string; fromOption: boolean } | undefined {
  if (activeOptionLabel !== undefined) {
    const questionOption = item.questions
      .flatMap((question) => question.options)
      .find((option) => option.label === activeOptionLabel);
    const optionOwn = questionnairePreview(optionPreviewFields(questionOption))
      ?? questionnairePreview(optionPreviewFields(item.options.find((option) => option.label === activeOptionLabel)));
    if (optionOwn) return { preview: optionOwn, label: activeOptionLabel, fromOption: true };
  }
  if (item.preview) return { preview: item.preview, label: "Shared proof", fromOption: false };
  return undefined;
}

/** The questionnaire prompt the shared `<hui-questionnaire-card>` draws for one decision. */
export function decisionQuestionnaire(item: Pick<ReviewDecisionItem, "id" | "title" | "questions" | "options">): {
  id: string;
  method: "questionnaire";
  title: string;
  questions: QuestionnaireQuestion[];
} {
  const questions: QuestionnaireQuestion[] = item.questions.map((question) => ({
    header: question.header,
    question: question.question,
    multiSelect: question.multiSelect,
    input: question.input,
    options: question.options.map((option) => {
      const decisionOption = item.options.find((each) => each.label === option.label);
      const own = optionPreviewFields(option);
      const inherited = optionPreviewFields(decisionOption);
      const fields = Object.keys(own).length > 0 ? own : inherited;
      return {
        label: option.label,
        description: option.description ?? decisionOption?.description ?? decisionOption?.consequence ?? "",
        ...fields,
      };
    }),
    ...(question.min !== undefined ? { min: question.min } : {}),
    ...(question.max !== undefined ? { max: question.max } : {}),
    ...(question.step !== undefined ? { step: question.step } : {}),
    ...(question.unit !== undefined ? { unit: question.unit } : {}),
    ...(question.placeholder !== undefined ? { placeholder: question.placeholder } : {}),
  }));
  return {
    id: `factory-decision-${item.id}`,
    method: "questionnaire",
    title: questions[0]?.question ?? item.title,
    questions,
  };
}

/** The option id a single-question reply names, when its first selected label matches a decision option. */
export function optionIdForReplies(
  decision: Pick<FactoryDecision, "questions" | "options">,
  replies: readonly DecisionReply[],
): string | undefined {
  if (decision.questions.length !== 1) return undefined;
  const first = decision.questions[0]!;
  if (first.input !== "options") return undefined;
  const label = replies[0]?.selected.find((value) => value.trim() !== "");
  if (label === undefined) return undefined;
  return decision.options.find((option) => option.label === label)?.id;
}

/**
 * The structured answer payload for one card's replies: entries in question order with the labels picked and any
 * typed text, plus the matching option id when a one-question options card picked one.
 */
export function buildDecisionAnswer(
  decision: Pick<FactoryDecision, "questions" | "options">,
  replies: readonly DecisionReply[],
): ReviewCommitAnswer | undefined {
  const answers: FactoryDecisionAnswerEntry[] = [];
  decision.questions.forEach((question, index) => {
    const reply = replies[index];
    if (!reply) return;
    const selected = reply.selected.map((label) => label.trim()).filter((label) => label !== "");
    const custom = reply.custom?.trim() ?? "";
    if (selected.length === 0 && custom === "") return;
    answers.push({
      header: question.header,
      selected,
      ...(custom !== "" ? { custom } : {}),
    });
  });
  if (answers.length === 0) return undefined;
  const optionId = optionIdForReplies(decision, replies);
  return { ...(optionId !== undefined ? { optionId } : {}), answers };
}

/** The answer payload picking one known option by id, used by the Agent Lanes waiting popover. */
export function buildDecisionOptionAnswer(
  decision: Pick<FactoryDecision, "questions" | "options">,
  optionId: string,
): ReviewCommitAnswer | undefined {
  const option = decision.options.find((each) => each.id === optionId);
  if (!option) return undefined;
  const first = decision.questions[0];
  if (!first) return { optionId: option.id };
  return {
    optionId: option.id,
    answers: [{ header: first.header, selected: [option.label] }],
  };
}

const REJECT_PATTERN = /\b(reject|deny|abort|close|stop|cancel|decline|no)\b/iu;
const APPROVE_PATTERN = /\b(approve|accept|continue|proceed|merge|retry|confirm|go|yes)\b/iu;

/** Choose the option corresponding to Approve on the Agent Lanes popover. */
export function primaryApproveOption(decision: Pick<FactoryDecision, "options">): FactoryDecisionOption | undefined {
  const options = decision.options;
  if (!options.length) return undefined;
  return options.find((option) => option.recommended && !REJECT_PATTERN.test(`${option.id} ${option.label}`))
    ?? options.find((option) => APPROVE_PATTERN.test(`${option.id} ${option.label}`))
    ?? options[0];
}

/** Choose the option corresponding to Reject on the Agent Lanes popover. */
export function primaryRejectOption(decision: Pick<FactoryDecision, "options">): FactoryDecisionOption | undefined {
  const approve = primaryApproveOption(decision);
  return decision.options.find((option) => option.id !== approve?.id && REJECT_PATTERN.test(`${option.id} ${option.label}`))
    ?? decision.options.find((option) => option.id !== approve?.id);
}
