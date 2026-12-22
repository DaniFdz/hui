/**
 * Pure view model for the Factory Review Center (AffectUI Review Center port): normalizes `FactoryDecision` cards into
 * risk-sorted review items with fallback derivation when rich metadata is absent, computes SLA waiting tones, parses
 * unified diff hunks for line-numbered code previews, collects focusable flagged spans for `F`-key cycling, and builds
 * gateway answer payloads for Approve, Edit+Approve, and Reject+Reason actions.
 */
import type {
  FactoryDecision,
  FactoryDecisionEvidence,
  FactoryDecisionOption,
  FactoryDecisionRisk,
  FactoryReviewField,
  FactoryReviewFile,
  FactoryReviewFlag,
  FactoryReviewSegment,
  FactoryReviewStep,
} from "../../api/schema/factory.ts";
import { decisionEvidence, decisionHeader, decisionOptions, laneStageLabel } from "./control-room.ts";

/** Default SLA before a waiting review turns red (30 minutes). */
export const REVIEW_SLA_MS = 30 * 60_000;
/** Confidence threshold below which a review item is marked Unsure. */
export const REVIEW_LOW_CONFIDENCE = 0.7;
/** Client-side undo window before committing an Approve/Reject answer to the gateway. */
export const REVIEW_UNDO_MS = 5_000;

/** Quick rejection reasons mapped to single-digit keys 1–4. */
export const REVIEW_REJECT_REASONS = [
  "Wrong scope",
  "Risky change",
  "Needs rework",
  "Other",
] as const;

export type ReviewFilter = "all" | "high" | "unsure";
export type ReviewSlaTone = "ok" | "warn" | "danger";

export type ReviewFlagTarget = {
  id: string;
  text: string;
  note: string;
  source?: string;
};

export type ReviewCenterItem = {
  id: string;
  laneId: string;
  title: string;
  agent: string;
  model: string;
  type: string;
  risk: FactoryDecisionRisk;
  confidence: number | undefined;
  unsure: boolean;
  createdAtMs: number;
  headerLabel: string;
  reasoning: string;
  recommendation: string;
  fields: readonly FactoryReviewField[];
  bodyLabel: string;
  body: string | readonly FactoryReviewSegment[] | undefined;
  bodyPlainText: string;
  format: "text" | "code";
  files: readonly FactoryReviewFile[];
  steps: readonly FactoryReviewStep[];
  sources: readonly string[];
  evidence: readonly FactoryDecisionEvidence[];
  options: readonly FactoryDecisionOption[];
  arena: boolean;
  freeText: boolean;
  flags: readonly ReviewFlagTarget[];
  decision: FactoryDecision;
};

export type ParsedDiffLine = {
  kind: "hunk" | "add" | "del" | "ctx";
  lineNo: number | undefined;
  text: string;
};

const RISK_ORDER: Readonly<Record<FactoryDecisionRisk, number>> = {
  high: 0,
  medium: 1,
  low: 2,
};

function deriveRisk(decision: FactoryDecision): FactoryDecisionRisk {
  if (decision.risk === "high" || decision.risk === "medium" || decision.risk === "low") return decision.risk;
  if (decision.priority >= 10) return "high";
  if (decision.priority >= 5) return "medium";
  return "low";
}

function deriveType(decision: FactoryDecision): string {
  if (decision.type?.trim()) return decision.type.trim();
  if (decision.files?.length) return "Code change";
  if (decision.steps?.length) return "Plan";
  switch (decision.kind) {
    case "approval": return "Approval";
    case "review": return "Review";
    case "escalation": return "Escalation";
    case "question": return "Question";
  }
}

function deriveAgent(decision: FactoryDecision): string {
  if (decision.agent?.trim()) return decision.agent.trim();
  return `${laneStageLabel(decision.stageId)} agent`;
}

/** Whether a decision carries tier-2 Arena candidates with visual proof or metrics. */
export function isArenaDecision(decision: FactoryDecision): boolean {
  return decision.evidence.some((item) => item.kind === "arena-option")
    || decision.options.some((option) => Boolean(option.previewHtml || option.metrics || option.diffSize || option.openRisk));
}

/** Flatten a string or flagged-segment array into plain text for editing and summaries. */
export function segmentsToPlainText(value: string | readonly FactoryReviewSegment[] | undefined): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  return value.map((segment) => (typeof segment === "string" ? segment : segment.text)).join("");
}

/** Collect every flagged span across fields, body, files, and steps in reading order. */
export function collectReviewFlags(decision: FactoryDecision): readonly ReviewFlagTarget[] {
  const flags: ReviewFlagTarget[] = [];
  const push = (id: string, flag: FactoryReviewFlag) => {
    flags.push({ id, text: flag.text, note: flag.note, ...(flag.source ? { source: flag.source } : {}) });
  };
  (decision.fields ?? []).forEach((field, fieldIndex) => {
    if (!Array.isArray(field.value)) return;
    field.value.forEach((segment, segIndex) => {
      if (typeof segment !== "string") push(`field-${fieldIndex}-${segIndex}`, segment);
    });
  });
  (decision.steps ?? []).forEach((step, stepIndex) => {
    if (step.flag) push(`step-${stepIndex}`, { text: step.flag.text || step.title, note: step.flag.note, ...(step.flag.source ? { source: step.flag.source } : {}) });
  });
  (decision.files ?? []).forEach((file, fileIndex) => {
    (file.flags ?? []).forEach((flag, flagIndex) => {
      push(`file-${fileIndex}-${flagIndex}`, { text: flag.text || `Line ${flag.line}`, note: flag.note, ...(flag.source ? { source: flag.source } : {}) });
    });
  });
  if (Array.isArray(decision.body)) {
    decision.body.forEach((segment, segIndex) => {
      if (typeof segment !== "string") push(`body-${segIndex}`, segment);
    });
  }
  return flags;
}

/** Normalize one `FactoryDecision` into a Review Center item with full fallback support. */
export function toReviewCenterItem(decision: FactoryDecision, lowConfidence = REVIEW_LOW_CONFIDENCE): ReviewCenterItem {
  const risk = deriveRisk(decision);
  const confidence = typeof decision.confidence === "number" && Number.isFinite(decision.confidence)
    ? Math.max(0, Math.min(1, decision.confidence))
    : undefined;
  const createdAtMs = Date.parse(decision.createdAt);
  const arena = isArenaDecision(decision);
  const bodyPlainText = segmentsToPlainText(decision.body);
  return {
    id: decision.id,
    laneId: decision.laneId,
    title: decision.impact.headline.trim() || decisionHeader(decision),
    agent: deriveAgent(decision),
    model: decision.model?.trim() ?? "",
    type: deriveType(decision),
    risk,
    confidence,
    unsure: confidence !== undefined && confidence < lowConfidence,
    createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : 0,
    headerLabel: decisionHeader(decision),
    reasoning: (decision.reasoning?.trim() || decision.impact.detail.trim()),
    recommendation: decision.recommendation?.trim() ?? "",
    fields: decision.fields ?? [],
    bodyLabel: decision.bodyLabel?.trim() ?? "",
    body: decision.body,
    bodyPlainText,
    format: decision.format === "code" ? "code" : "text",
    files: decision.files ?? [],
    steps: decision.steps ?? [],
    sources: decision.sources ?? [],
    evidence: decisionEvidence(decision).filter((item) => !(arena && item.kind === "arena-option")),
    options: decisionOptions(decision),
    arena,
    freeText: decision.freeText !== false,
    flags: collectReviewFlags(decision),
    decision,
  };
}

/** Sort Review Center items by risk (high → medium → low), then oldest first. */
export function sortReviewItems(items: readonly ReviewCenterItem[]): readonly ReviewCenterItem[] {
  return [...items].sort((left, right) => {
    const byRisk = RISK_ORDER[left.risk] - RISK_ORDER[right.risk];
    if (byRisk !== 0) return byRisk;
    const byAge = left.createdAtMs - right.createdAtMs;
    if (byAge !== 0) return byAge;
    return left.id.localeCompare(right.id);
  });
}

/** Filter Review Center items by the active queue tab. */
/** The selection a deep link asks for: the focused item when it is among the visible ones, else the current selection. */
export function focusedReviewSelection(visible: readonly { id: string }[], focusId: string, current: string): string {
  const target = focusId.trim();
  return target && visible.some((item) => item.id === target) ? target : current;
}

export function filterReviewItems(items: readonly ReviewCenterItem[], filter: ReviewFilter): readonly ReviewCenterItem[] {
  switch (filter) {
    case "high": return items.filter((item) => item.risk === "high");
    case "unsure": return items.filter((item) => item.unsure);
    case "all": return items;
  }
}

/** SLA tone for a waiting duration: amber at 75% of SLA, red past 100%. */
export function reviewSlaTone(ageMs: number, slaMs = REVIEW_SLA_MS): ReviewSlaTone {
  if (!Number.isFinite(ageMs) || ageMs <= 0 || slaMs <= 0) return "ok";
  if (ageMs >= slaMs) return "danger";
  if (ageMs >= slaMs * 0.75) return "warn";
  return "ok";
}

/** Short waiting age label like `<1m`, `4m`, `28m`, `2h`. */
export function formatWaitAge(ageMs: number): string {
  if (!Number.isFinite(ageMs) || ageMs < 60_000) return "<1m";
  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rem = minutes % 60;
    return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`;
  }
  return `${Math.floor(hours / 24)}d`;
}

const REJECT_PATTERN = /\b(reject|deny|abort|close|stop|cancel|decline|no)\b/iu;
const APPROVE_PATTERN = /\b(approve|accept|continue|proceed|merge|retry|confirm|go|yes)\b/iu;

/** Choose the option corresponding to Approve (`A`). */
export function primaryApproveOption(decision: FactoryDecision): FactoryDecisionOption | undefined {
  const options = decisionOptions(decision);
  if (!options.length) return undefined;
  return options.find((opt) => opt.recommended && !REJECT_PATTERN.test(`${opt.id} ${opt.label}`))
    ?? options.find((opt) => APPROVE_PATTERN.test(`${opt.id} ${opt.label}`))
    ?? options[0];
}

/** Choose the option corresponding to Reject (`R`). */
export function primaryRejectOption(decision: FactoryDecision): FactoryDecisionOption | undefined {
  const options = decisionOptions(decision);
  const approve = primaryApproveOption(decision);
  return options.find((opt) => opt.id !== approve?.id && REJECT_PATTERN.test(`${opt.id} ${opt.label}`))
    ?? options.find((opt) => opt.id !== approve?.id);
}

/** Build the gateway answer payload for Approve (with optional edited text). */
export function buildApproveAnswer(decision: FactoryDecision, editedText?: string): { optionId?: string; text?: string } {
  const option = primaryApproveOption(decision);
  const text = editedText?.trim();
  return {
    ...(option ? { optionId: option.id } : {}),
    ...(text ? { text } : !option ? { text: "Approved" } : {}),
  };
}

/** Build the gateway answer payload for Reject with a chosen reason and optional note. */
export function buildRejectAnswer(decision: FactoryDecision, reason: string, note?: string): { optionId?: string; text?: string } {
  const option = primaryRejectOption(decision);
  const detail = [reason.trim(), note?.trim() ?? ""].filter(Boolean).join(": ");
  return {
    ...(option ? { optionId: option.id } : {}),
    text: detail ? `Rejected (${detail})` : "Rejected",
  };
}

/** Parse a unified diff string into numbered lines for Review Center code previews. */
export function parseUnifiedDiffLines(diff: string, startLine = 1): readonly ParsedDiffLine[] {
  const lines = diff.split(/\r?\n/u);
  const parsed: ParsedDiffLine[] = [];
  let lineNo = Math.max(1, Math.trunc(startLine));
  for (const raw of lines) {
    if (raw.startsWith("@@")) {
      const match = /\+(\d+)/u.exec(raw);
      if (match) lineNo = Math.max(1, Number.parseInt(match[1]!, 10));
      parsed.push({ kind: "hunk", lineNo: undefined, text: raw });
      continue;
    }
    if (raw.startsWith("+") && !raw.startsWith("+++")) {
      parsed.push({ kind: "add", lineNo, text: raw.slice(1) });
      lineNo += 1;
      continue;
    }
    if (raw.startsWith("-") && !raw.startsWith("---")) {
      parsed.push({ kind: "del", lineNo, text: raw.slice(1) });
      continue;
    }
    parsed.push({ kind: "ctx", lineNo, text: raw.startsWith(" ") ? raw.slice(1) : raw });
    lineNo += 1;
  }
  return parsed;
}
