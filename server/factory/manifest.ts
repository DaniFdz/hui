/**
 * The node `state.yaml` manifest a Software Factory node writes when it finishes: what it did, what it produced,
 * which checks it ran and what each returned, the findings it left, whether it is blocked, the escalation it wants
 * and the follow-ups it would hand a later lane. The Leader reads it to decide one verdict — `advance`, `loop_back`
 * or `escalate` — and the verdict itself lives only in the lane ledger, never here: the node owns its manifest, the
 * Leader owns the decision.
 *
 * Validation is strict: an unknown key or a wrongly typed value is a `ManifestValidationError` naming the field
 * rather than a manifest that silently loses a finding, and every field is bounded so a runaway node cannot write a
 * document the state store would then carry forever. The bounds are not only per field: their sum is capped too, so a
 * manifest whose every field is legal cannot still be a document no lane should hold. A missing list reads as empty
 * (`artifacts`, `checks`, `findings`, `escalations`, `followups`, `memory_notes`), which is how a node that did nothing
 * yet reports it. `blocked_by` is the one optional single line of text, written only when the node is blocked; a bare
 * YAML key (`blocked_by:`) reads as absent, while a list — even an empty `[]` — is refused with a message naming the
 * shape it should have written. Nothing here touches disk: `store.ts` and the runtime own where the file lives.
 */
import { parse, stringify } from "yaml";

/** Every cap the manifest enforces, in one place so the schema, the errors and the docs agree. */
export const NODE_MANIFEST_LIMITS = {
  /** The node id or skill name the manifest belongs to. */
  node: 200,
  /** The highest attempt number a manifest may claim. */
  attemptMax: 10_000,
  summary: 2000,
  /** How many artifacts, checks, findings, escalations, follow-ups and notes one manifest may carry. */
  artifacts: 50,
  checks: 50,
  findings: 50,
  escalations: 20,
  followups: 50,
  memoryNotes: 50,
  /** One artifact path or id. */
  artifact: 500,
  /** One command, and the reference a check's log is kept under. */
  command: 2000,
  checkRef: 500,
  findingTitle: 300,
  findingFiles: 50,
  /** One file path inside a finding or a follow-up. */
  file: 500,
  blockedBy: 2000,
  escalationReason: 2000,
  proposedResolution: 2000,
  /** The highest escalation tier, so a tier is always one of the ladder's rungs. */
  tierMax: 5,
  followupTitle: 200,
  followupProblem: 4000,
  followupSeverity: 40,
  memoryNote: 2000,
  /** The whole manifest's text, added up over every string it carries, files and notes and commands included: a
   * document whose fields are each legal can still be far too big to keep on every stage run of a lane. */
  totalText: 32_000,
} as const;

/** What a node's own report says about itself. */
export type NodeManifestStatus = "ok" | "failed" | "blocked";
export const NODE_MANIFEST_STATUSES: readonly NodeManifestStatus[] = ["ok", "failed", "blocked"];

/** A finding's weight: `blocking` stops the advance, `nit` is the Leader's to promote or note. */
export type NodeManifestSeverity = "blocking" | "nit";
export const NODE_MANIFEST_SEVERITIES: readonly NodeManifestSeverity[] = ["blocking", "nit"];

/** One command the node ran, its exit code and where its log is kept. */
export type NodeManifestCheck = {
  cmd: string;
  exit: number;
  ref?: string;
};

/** One thing the node found while doing its work. */
export type NodeManifestFinding = {
  severity: NodeManifestSeverity;
  title: string;
  files: string[];
};

/** A rung of the escalation ladder: the tier, why the node climbed it and what it proposes. */
export type NodeManifestEscalation = {
  tier: number;
  reason: string;
  proposed_resolution: string;
};

/** Work the node saw that belongs to a later lane rather than this one. */
export type NodeManifestFollowup = {
  title: string;
  problem: string;
  severity: string;
  files: string[];
};

/** What one node writes as `state.yaml` when it finishes. */
export type NodeManifest = {
  node: string;
  attempt: number;
  status: NodeManifestStatus;
  summary: string;
  artifacts: string[];
  checks: NodeManifestCheck[];
  findings: NodeManifestFinding[];
  blocked_by?: string;
  escalations: NodeManifestEscalation[];
  followups: NodeManifestFollowup[];
  memory_notes: string[];
};

/** The same report as a node may hand it over: a list it had nothing for is left out rather than written empty, and
 * `validateNodeManifest` is what fills it in. What the state document stores is always the validated `NodeManifest`. */
export type NodeManifestInput = Omit<NodeManifest, "artifacts" | "checks" | "findings" | "escalations" | "followups" | "memory_notes"> & {
  artifacts?: string[];
  checks?: NodeManifestCheck[];
  findings?: NodeManifestFinding[];
  escalations?: NodeManifestEscalation[];
  followups?: NodeManifestFollowup[];
  memory_notes?: string[];
};

/** A manifest that cannot be used: a missing field, an unknown key, a wrong type or a value past its cap. */
export class ManifestValidationError extends Error {
  override name = "ManifestValidationError";
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const TOP_LEVEL_KEYS = [
  "node", "attempt", "status", "summary", "artifacts", "checks", "findings", "blocked_by", "escalations", "followups",
  "memory_notes",
] as const;
/** The top-level keys one node manifest carries, published so a doc or a skill check can name every one of them. */
export const NODE_MANIFEST_KEYS = TOP_LEVEL_KEYS;
const CHECK_KEYS = ["cmd", "exit", "ref"] as const;
const FINDING_KEYS = ["severity", "title", "files"] as const;
const ESCALATION_KEYS = ["tier", "reason", "proposed_resolution"] as const;
const FOLLOWUP_KEYS = ["title", "problem", "severity", "files"] as const;

function fail(message: string): never {
  throw new ManifestValidationError(message);
}

/** One required string, non-empty after trimming and within its cap. */
function text(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") fail(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed === "") fail(`${field} must not be empty`);
  if (trimmed.length > max) fail(`${field} is at most ${max} characters`);
  return trimmed;
}

/** One optional string: absent means nothing was said, a non-string is refused. YAML reads a bare `key:` as null,
 * which is the same as leaving the key out: an omitted `blocked_by` is how a node with nothing blocking it writes it. */
function optionalText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  return text(value, field, max);
}

/** Why one optional single-line field was refused, naming the shape a node should have written instead: a list (even an
 * empty one, which YAML writes as `[]`) or anything else is one line of text, not a collection. */
function singleLineRefusal(value: unknown, field: string): never {
  if (Array.isArray(value)) {
    fail(`${field} is one line of text, not a list — write it only when status is blocked, and omit the key otherwise`);
  }
  fail(`${field} must be a string`);
}

/** One bounded list of strings; an absent list is empty. */
function textList(value: unknown, field: string, count: number, max: number): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail(`${field} must be a list of strings`);
  if (value.length > count) fail(`${field} carries at most ${count} entries`);
  return value.map((entry, index) => text(entry, `${field}[${index}]`, max));
}

/** One bounded list of mappings, each checked for unknown keys and shape before it is read. */
function records(value: unknown, field: string, count: number, keys: readonly string[]): Record<string, unknown>[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail(`${field} must be a list`);
  if (value.length > count) fail(`${field} carries at most ${count} entries`);
  return value.map((entry, index) => {
    if (!isRecord(entry)) fail(`${field}[${index}] must be a mapping`);
    for (const key of Object.keys(entry)) {
      if (!keys.includes(key)) fail(`unknown key "${key}" in ${field}[${index}]`);
    }
    return entry;
  });
}

function integer(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value)) fail(`${field} must be an integer`);
  if (value < min || value > max) fail(`${field} must be between ${min} and ${max}`);
  return value;
}

/** How many characters of text a value carries, adding up every string in it wherever it sits. */
function textLength(value: unknown): number {
  if (typeof value === "string") return value.length;
  if (Array.isArray(value)) return value.reduce<number>((total, entry) => total + textLength(entry), 0);
  if (isRecord(value)) return Object.values(value).reduce<number>((total, entry) => total + textLength(entry), 0);
  return 0;
}

/**
 * Validate one node manifest, in memory's snake_case shape as the node wrote it. Unknown keys and wrong types are
 * refused, every value is capped, and an absent list reads as empty. Returns a fresh object the caller owns.
 */
export function validateNodeManifest(input: unknown): NodeManifest {
  if (!isRecord(input)) fail("a node manifest must be a mapping");
  for (const key of Object.keys(input)) {
    if (!(TOP_LEVEL_KEYS as readonly string[]).includes(key)) fail(`unknown key "${key}" in a node manifest`);
  }
  const status = input["status"];
  if (typeof status !== "string" || !NODE_MANIFEST_STATUSES.includes(status as NodeManifestStatus)) {
    fail(`status must be one of ${NODE_MANIFEST_STATUSES.join(", ")}`);
  }
  const manifest: NodeManifest = {
    node: text(input["node"], "node", NODE_MANIFEST_LIMITS.node),
    attempt: integer(input["attempt"], "attempt", 1, NODE_MANIFEST_LIMITS.attemptMax),
    status: status as NodeManifestStatus,
    summary: text(input["summary"], "summary", NODE_MANIFEST_LIMITS.summary),
    artifacts: textList(input["artifacts"], "artifacts", NODE_MANIFEST_LIMITS.artifacts, NODE_MANIFEST_LIMITS.artifact),
    checks: records(input["checks"], "checks", NODE_MANIFEST_LIMITS.checks, CHECK_KEYS).map((entry, index) => {
      const where = `checks[${index}]`;
      const check: NodeManifestCheck = {
        cmd: text(entry["cmd"], `${where}.cmd`, NODE_MANIFEST_LIMITS.command),
        exit: integer(entry["exit"], `${where}.exit`, -255, 255),
      };
      const ref = optionalText(entry["ref"], `${where}.ref`, NODE_MANIFEST_LIMITS.checkRef);
      if (ref !== undefined) check.ref = ref;
      return check;
    }),
    findings: records(input["findings"], "findings", NODE_MANIFEST_LIMITS.findings, FINDING_KEYS).map((entry, index) => {
      const where = `findings[${index}]`;
      const severity = entry["severity"];
      if (typeof severity !== "string" || !NODE_MANIFEST_SEVERITIES.includes(severity as NodeManifestSeverity)) {
        fail(`${where}.severity must be one of ${NODE_MANIFEST_SEVERITIES.join(", ")}`);
      }
      return {
        severity: severity as NodeManifestSeverity,
        title: text(entry["title"], `${where}.title`, NODE_MANIFEST_LIMITS.findingTitle),
        files: textList(entry["files"], `${where}.files`, NODE_MANIFEST_LIMITS.findingFiles, NODE_MANIFEST_LIMITS.file),
      };
    }),
    escalations: records(input["escalations"], "escalations", NODE_MANIFEST_LIMITS.escalations, ESCALATION_KEYS).map((entry, index) => {
      const where = `escalations[${index}]`;
      return {
        tier: integer(entry["tier"], `${where}.tier`, 1, NODE_MANIFEST_LIMITS.tierMax),
        reason: text(entry["reason"], `${where}.reason`, NODE_MANIFEST_LIMITS.escalationReason),
        proposed_resolution: text(entry["proposed_resolution"], `${where}.proposed_resolution`, NODE_MANIFEST_LIMITS.proposedResolution),
      };
    }),
    followups: records(input["followups"], "followups", NODE_MANIFEST_LIMITS.followups, FOLLOWUP_KEYS).map((entry, index) => {
      const where = `followups[${index}]`;
      return {
        title: text(entry["title"], `${where}.title`, NODE_MANIFEST_LIMITS.followupTitle),
        problem: text(entry["problem"], `${where}.problem`, NODE_MANIFEST_LIMITS.followupProblem),
        severity: text(entry["severity"], `${where}.severity`, NODE_MANIFEST_LIMITS.followupSeverity),
        files: textList(entry["files"], `${where}.files`, NODE_MANIFEST_LIMITS.findingFiles, NODE_MANIFEST_LIMITS.file),
      };
    }),
    memory_notes: textList(input["memory_notes"], "memory_notes", NODE_MANIFEST_LIMITS.memoryNotes, NODE_MANIFEST_LIMITS.memoryNote),
  };
  const blockedByInput = input["blocked_by"];
  if (blockedByInput !== undefined && blockedByInput !== null && typeof blockedByInput !== "string") {
    singleLineRefusal(blockedByInput, "blocked_by");
  }
  const blockedBy = optionalText(blockedByInput, "blocked_by", NODE_MANIFEST_LIMITS.blockedBy);
  if (blockedBy !== undefined) manifest.blocked_by = blockedBy;
  // Every field above is legal on its own; the document as a whole is bounded too, because each run's manifest is kept
  // on its stage run and a lifetime of maximal-but-legal manifests is what a lane's own detail route would then draw.
  const total = textLength(manifest);
  if (total > NODE_MANIFEST_LIMITS.totalText) {
    fail(`a node manifest carries at most ${NODE_MANIFEST_LIMITS.totalText} characters of text in total, not ${total}`);
  }
  return manifest;
}

/** Parse a `state.yaml` document into a validated manifest. Bad YAML is refused like a bad field, and the refusal
 * trims the parser's own multi-line detail and adds its own line saying a value may need quoting. */
export function parseNodeManifest(source: string): NodeManifest {
  let raw: unknown;
  try {
    raw = parse(source);
  } catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).trim();
    fail(`invalid YAML: ${detail}\nA value may need quoting: a plain scalar holding ": " or " #", or starting with a YAML indicator ([ { * & ! | > % @ - \`), should be double-quoted, for example ref: "vitest: command not found"`);
  }
  return validateNodeManifest(raw);
}

/** One manifest as the `state.yaml` document `parseNodeManifest` reads back, keys in the node's own order. */
export function nodeManifestToYaml(manifest: NodeManifest): string {
  return stringify({
    node: manifest.node,
    attempt: manifest.attempt,
    status: manifest.status,
    summary: manifest.summary,
    artifacts: [...manifest.artifacts],
    checks: manifest.checks.map((check) => ({ cmd: check.cmd, exit: check.exit, ...(check.ref !== undefined ? { ref: check.ref } : {}) })),
    findings: manifest.findings.map((finding) => ({ severity: finding.severity, title: finding.title, files: [...finding.files] })),
    ...(manifest.blocked_by !== undefined ? { blocked_by: manifest.blocked_by } : {}),
    escalations: manifest.escalations.map((escalation) => ({
      tier: escalation.tier,
      reason: escalation.reason,
      proposed_resolution: escalation.proposed_resolution,
    })),
    followups: manifest.followups.map((followup) => ({
      title: followup.title,
      problem: followup.problem,
      severity: followup.severity,
      files: [...followup.files],
    })),
    memory_notes: [...manifest.memory_notes],
  });
}
