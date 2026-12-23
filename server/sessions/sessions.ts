/**
 * HUI's own session registry.
 *
 * Only HUI writes it, and the conversations themselves stay pi's business — a record here stores *which* pi
 * session to resume, never the messages.
 *
 *   ~/.config/hui/sessions.json
 */
import { closeSync, constants, mkdirSync, openSync, statSync, writev, type BigIntStats } from "node:fs";
import { copyFile, mkdir, readFile, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";

import { CONFIG_DIR } from "../paths.ts";
import { isGroupSupervisorMode, storedAutonomousMode } from "../api/sessions.ts";
import type {
  AutonomousMode, GroupSupervisorMode, ProgressCard, SessionGoal, SessionGoalAttempt, SessionGoalMetric, SessionGoalStatus,
} from "../api/sessions.ts";
import { parseProgressCard } from "./progress-card.ts";

/** HUI's registry file; `hui doctor --fix` rewrites it through `writeRegistryDocument`. */
export const REGISTRY_FILE = join(CONFIG_DIR, "sessions.json");

/** Bumped when the shape changes in a way older code could not read. */
const REGISTRY_VERSION = 2;
/** The longest session name a session boundary accepts; anything longer is refused. */
export const SESSION_TITLE_MAX = 200;

/** What an investigation session explains: one expensive history or one pull request. */
export type SessionInvestigation = {
  target: { kind: "session"; id: string } | { kind: "pullRequest"; repository: string; number: number };
  range: { from: string; to: string; timeZone: string };
};

export type SessionRecord = {
  id: string;
  title: string;
  /** Flattened group label, e.g. `pr-signal-notifications - v1`. */
  group: string;
  /** The directory the session runs in. */
  cwd: string;
  /** Which runtime adapter drives it. HUI creates only `pi` sessions. */
  tool: string;
  /** pi's own session file, when there is one to resume. On a remote worker
   * both this and `cwd` are paths on that machine. */
  piSessionFile?: string;
  /** Remote worker (workers.json id) that runs the session; absent: local. */
  worker?: string;
  /** `provider/id` the session started on. Persisted so resuming keeps the
   * model the user chose instead of falling back to pi's default. */
  model?: string;
  /** Reasoning budget, same reasoning as `model`. */
  thinking?: string;
  /** Fast mode on, for the models that have one (`RuntimeModel.fast`). */
  fast?: boolean;
  /** Autonomous mode on: the session leads its own task and reports each stop to its chief of staff. */
  autonomous?: boolean;
  /** How much the session decides on its own; absent on a record that was never given a mode, and on every session
   * that is not Autonomous (`autonomous` is then absent too). */
  autonomousMode?: AutonomousMode;
  /** Durable crash-recovery marker. Set before HUI hands a new prompt to the
   * runtime and cleared only when that run settles or the operator stops it. */
  runStartedAt?: string;
  /** Temporary recovery journal for runtimes that have not flushed their
   * transcript yet. Cleared with `runStartedAt`; never returned in views. */
  runPrompt?: string;
  /** Failed automatic restart admissions for the current interrupted run.
   * Cleared once a replacement backend turn starts or the run settles. */
  runRecoveryAttempts?: number;
  /** When the last run ended on a failure HUI retries by itself. It outlives
   * the gateway, so a run a shutdown or a slept Mac cut off is retried on the
   * next start instead of waiting for the operator to continue each session. */
  runFailedAt?: string;
  /** Pinned sessions sort to the top of their group. Persisted like the rest,
   * so a pin survives a gateway restart. */
  pinned?: boolean;
  /** OpenClaw-style organizer metadata. These fields affect only HUI's
   * presentation; PI's transcript and runtime remain untouched. */
  archived?: boolean;
  unread?: boolean;
  icon?: string;
  /** A session created by a chief for one pull request: its prompt carries the PR-lead phase protocol. */
  lead?: true;
  /** Other sessions this session watches: they become visible to its sessions_list, sessions_history and sessions_send, so a heartbeat can read and continue them. Only HUI's session tools write this field. */
  watches?: string[];
  /** The Software Factory lane this session leads, as the lane ledger's id. Optional and
   * additive like `parentId`, so existing version-2 registries remain valid without a
   * migration; its prompt carries the Lane Leader rules while it holds one. */
  factoryLane?: string;
  /** Session that spawned this one through HUI's agent tools. Kept optional so
   * existing version-2 registries remain valid without a migration. */
  parentId?: string;
  /** Durable task projection for a session-born subagent. PI still owns the
   * transcript; HUI only owns lineage and lifecycle presentation. */
  subagent?: SubagentRecord;
  /** The bot (bots.json id) whose forever chat this is. Optional like
   * `parentId`, so existing version-2 registries need no migration. The bot
   * registry decides: a record whose bot is gone is an ordinary session. */
  bot?: string;
  /** The bot (bots.json id) that started this session with `create_session`.
   * Optional and additive like `parentId`, so existing version-2 registries
   * need no migration; a record whose bot is gone is an ordinary session. */
  createdByBot?: string;
  /** For a subagent under a bot's chat: the bot whose own skills its prompt
   * loads (`botSkillsDoc`), so the staff pack reaches the workers that need it
   * without loading into every session. */
  botSkills?: string;
  /** Jira work items created for this session from HUI, oldest first. Only
   * the reference is stored; Jira facts are fetched and cached in memory. */
  jiraIssues?: { key: string; url: string }[];
  /** The objective this conversation pursues, with how far it got. Absent on
   * every session without a goal, so existing registries need no migration. */
  goal?: SessionGoal;
  /** The Usage report this session explains, and the range it read. Absent on
   * every ordinary session, so existing registries need no migration; a record
   * whose target is gone still starts no second report. */
  investigation?: SessionInvestigation;
  /** The Task progress card HUI's utility model last wrote for this
   * conversation. Optional and additive, so existing registries need no
   * migration; absent means no card yet. */
  progress?: ProgressCard;
  /** Per-conversation MCP connector overrides (`connectorId -> enabled`), set from the composer `+` menu. */
  connectors?: Record<string, boolean>;
  createdAt: string;
  updatedAt: string;
  /** Where the record came from, so an import can be reported honestly. */
  source?: "hui";
};

export type SubagentStatus =
  | "starting"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "timed_out"
  | "interrupted";

export type SubagentRecord = {
  taskId: string;
  task: string;
  label?: string;
  status: SubagentStatus;
  startedAt: string;
  updatedAt: string;
  endedAt?: string;
  summary?: string;
  error?: string;
  /** Absent on legacy tasks; pending until observed in the parent transcript. */
  completionDelivery?: "pending" | "delivered";
  /** Spawned with `collect: true`: the parent collects the result with `agents_wait`. A collected child waiting for
   * a free slot is saved as `starting`; its queue is rebuilt at startup, in spawn order, for a runtime that continues
   * its runs. */
  collect?: true;
};

export class SessionRegistryError extends Error {
  override name = "SessionRegistryError";
}

export class SessionNotFoundError extends Error {
  override name = "SessionNotFoundError";
}

/** A group's Software Factory defaults for the lanes it launches: where they work, the pipeline they start on, the
 * worker pool that picks a machine, and whether each lane gets a worktree. Absent fields fall back to the group's
 * `cwd` and to Factory's own defaults. */
export type SessionGroupFactoryDefaults = {
  /** Base directory a lane works in or is cut from; absent falls back to the group's `cwd`. */
  cwd?: string;
  /** Pipeline name a run starts on; absent is `default-sdlc`. */
  pipeline?: string;
  /** Worker pool name from `workers.yaml`; absent is the pool named `default`. */
  pool?: string;
  /** Whether a lane gets its own git worktree. Default `true`. */
  worktree?: boolean;
};

/** A group's Factory defaults as a request states them: an empty string clears a text field, `null` clears the
 * worktree choice back to Factory's default, and an absent key leaves the stored value alone. */
export type SessionGroupFactoryDefaultsPatch = {
  cwd?: string;
  pipeline?: string;
  pool?: string;
  worktree?: boolean | null;
};

export type SessionGroupConfig = {
  label: string;
  /** Defaults for sessions created from this group. HUI owns these values;
   * PI only sees them when the user starts a session. */
  cwd?: string;
  workspaceMode?: "branch" | "worktree";
  baseRef?: string;
  /** Remote worker its sessions run on; absent runs them on this machine. */
  worker?: string;
  /** Default MCP connector overrides for sessions in this group (`connectorId -> enabled`). */
  connectors?: Record<string, boolean>;
  /** The mode its sessions start in, and what New Session pre-selects from this group; absent inherits Settings. */
  autonomousMode?: AutonomousMode;
  /** This group's own supervisor setting; absent inherits Settings → Tools. */
  supervisorMode?: GroupSupervisorMode;
  /** Software Factory defaults for the lanes this group launches; absent uses the group's `cwd` and Factory's own. */
  factory?: SessionGroupFactoryDefaults;
};

/** A group's New session defaults as a request states them: an empty string
 * clears a field, and an absent key leaves it as it was. */
export type SessionGroupDefaults = {
  cwd?: string;
  workspaceMode?: "branch" | "worktree" | "";
  baseRef?: string;
  worker?: string;
  connectors?: Record<string, boolean>;
  autonomousMode?: AutonomousMode | "";
  supervisorMode?: GroupSupervisorMode | "";
  /** Factory defaults as a request states them; a map left empty clears the group's Factory defaults. */
  factory?: SessionGroupFactoryDefaultsPatch;
};

/** Merges a Factory-defaults patch onto the group's stored ones: a cleared field is dropped and a map with nothing
 * left clears the group's Factory defaults. */
function mergeGroupFactoryDefaults(
  current: SessionGroupFactoryDefaults | undefined,
  patch: SessionGroupFactoryDefaultsPatch | undefined,
): SessionGroupFactoryDefaults | undefined {
  if (patch === undefined) return current;
  const cwd = patch.cwd === undefined ? current?.cwd : patch.cwd || undefined;
  const pipeline = patch.pipeline === undefined ? current?.pipeline : patch.pipeline || undefined;
  const pool = patch.pool === undefined ? current?.pool : patch.pool || undefined;
  const worktree = patch.worktree === undefined ? current?.worktree : patch.worktree === null ? undefined : patch.worktree;
  const merged: SessionGroupFactoryDefaults = {
    ...(cwd ? { cwd } : {}),
    ...(pipeline ? { pipeline } : {}),
    ...(pool ? { pool } : {}),
    ...(worktree !== undefined ? { worktree } : {}),
  };
  return Object.keys(merged).length ? merged : undefined;
}

/** The group with `defaults` applied; a cleared field is dropped rather than
 * stored as an empty string, so the registry keeps no unset value. */
function withGroupDefaults(group: SessionGroupConfig, defaults: SessionGroupDefaults): SessionGroupConfig {
  const cwd = defaults.cwd === undefined ? group.cwd : defaults.cwd;
  const workspaceMode = defaults.workspaceMode === undefined ? group.workspaceMode : defaults.workspaceMode || undefined;
  const baseRef = defaults.baseRef === undefined ? group.baseRef : defaults.baseRef || undefined;
  const worker = defaults.worker === undefined ? group.worker : defaults.worker || undefined;
  const connectors = defaults.connectors === undefined
    ? group.connectors
    : defaults.connectors && Object.keys(defaults.connectors).length ? defaults.connectors : undefined;
  const autonomousMode = defaults.autonomousMode === undefined ? group.autonomousMode : defaults.autonomousMode || undefined;
  const supervisorMode = defaults.supervisorMode === undefined ? group.supervisorMode : defaults.supervisorMode || undefined;
  const factory = mergeGroupFactoryDefaults(group.factory, defaults.factory);
  return {
    label: group.label,
    ...(cwd ? { cwd } : {}),
    ...(workspaceMode ? { workspaceMode } : {}),
    ...(baseRef ? { baseRef } : {}),
    ...(worker ? { worker } : {}),
    ...(connectors ? { connectors } : {}),
    ...(autonomousMode ? { autonomousMode } : {}),
    ...(supervisorMode ? { supervisorMode } : {}),
    ...(factory ? { factory } : {}),
  };
}

type Registry = {
  version: number;
  sessions: SessionRecord[];
  groups: SessionGroupConfig[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

const SUBAGENT_STATUSES = new Set<SubagentStatus>([
  "starting",
  "running",
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "interrupted",
]);

function toSubagent(raw: unknown): SubagentRecord | undefined {
  if (!isRecord(raw)) return undefined;
  const taskId = str(raw["taskId"]).trim();
  const task = str(raw["task"]).trim();
  const status = str(raw["status"]) as SubagentStatus;
  const startedAt = str(raw["startedAt"]);
  const updatedAt = str(raw["updatedAt"]);
  if (!taskId || !task || !SUBAGENT_STATUSES.has(status) || !startedAt || !updatedAt) {
    return undefined;
  }
  const label = str(raw["label"]).trim();
  const endedAt = str(raw["endedAt"]);
  const summary = str(raw["summary"]);
  const error = str(raw["error"]);
  return {
    taskId,
    task,
    status,
    startedAt,
    updatedAt,
    ...(label ? { label } : {}),
    ...(endedAt ? { endedAt } : {}),
    ...(summary ? { summary } : {}),
    ...(error ? { error } : {}),
    ...(raw["completionDelivery"] === "pending" || raw["completionDelivery"] === "delivered"
      ? { completionDelivery: raw["completionDelivery"] } : {}),
    ...(raw["collect"] === true ? { collect: true as const } : {}),
  };
}

const GOAL_STATUSES = new Set<SessionGoalStatus>(["active", "paused", "blocked", "complete"]);
const GOAL_METRIC_DIRECTIONS = new Set<SessionGoalMetric["direction"]>(["lower", "higher"]);
/** The decisions one attempt records, in the order a refused call names them back. */
export const GOAL_ATTEMPT_DECISIONS = [
  "baseline", "kept", "reverted", "discarded", "running",
] as const satisfies readonly SessionGoalAttempt["decision"][];
const GOAL_ATTEMPT_DECISION_SET = new Set<SessionGoalAttempt["decision"]>(GOAL_ATTEMPT_DECISIONS);

/** The bounds a goal's metric and attempts are stored within. `recordGoalAttempt` refuses what a read would trim. */
export const GOAL_ATTEMPT_LIMITS = {
  hypothesis: 200, note: 200, commit: 40, metricLabel: 80, metricUnit: 8,
} as const;

/** Attempts a goal keeps: the baseline plus the newest 49. A goal's history never outgrows its payload. */
export const MAX_GOAL_ATTEMPTS = 50;

/**
 * A goal's attempts bounded to what is stored: the baseline survives, and the newest attempts fill the rest of the
 * window in recorded order. Appends and hand-edited files both come through here, so neither can outgrow the bound.
 */
export function capGoalAttempts(attempts: readonly SessionGoalAttempt[]): SessionGoalAttempt[] {
  if (attempts.length <= MAX_GOAL_ATTEMPTS) return [...attempts];
  const baseline = attempts.find((attempt) => attempt.decision === "baseline");
  const rest = attempts.filter((attempt) => attempt !== baseline);
  const room = MAX_GOAL_ATTEMPTS - (baseline ? 1 : 0);
  return [...(baseline ? [baseline] : []), ...rest.slice(-room)];
}

/** What a goal's attempts measure; a metric without a label and a direction reads as none, and takes attempts with it. */
function storedGoalMetric(raw: unknown): SessionGoalMetric | undefined {
  if (!isRecord(raw)) return undefined;
  const label = str(raw["label"]).trim().slice(0, GOAL_ATTEMPT_LIMITS.metricLabel);
  const direction = str(raw["direction"]) as SessionGoalMetric["direction"];
  if (!label || !GOAL_METRIC_DIRECTIONS.has(direction)) return undefined;
  const unit = str(raw["unit"]).trim().slice(0, GOAL_ATTEMPT_LIMITS.metricUnit);
  return { label, direction, ...(unit ? { unit } : {}) };
}

/** One stored attempt; a malformed one is dropped on its own, without the goal or its other attempts. */
function storedGoalAttempt(raw: unknown): SessionGoalAttempt | undefined {
  if (!isRecord(raw)) return undefined;
  const n = raw["n"];
  const hypothesis = str(raw["hypothesis"]).trim().slice(0, GOAL_ATTEMPT_LIMITS.hypothesis);
  const decision = str(raw["decision"]) as SessionGoalAttempt["decision"];
  const at = str(raw["at"]);
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || !hypothesis || !at
    || !GOAL_ATTEMPT_DECISION_SET.has(decision)) return undefined;
  const value = typeof raw["value"] === "number" && Number.isFinite(raw["value"]) ? raw["value"] : undefined;
  const note = str(raw["note"]).trim().slice(0, GOAL_ATTEMPT_LIMITS.note);
  const commit = str(raw["commit"]).trim().slice(0, GOAL_ATTEMPT_LIMITS.commit);
  return {
    n, hypothesis, decision, at,
    ...(value !== undefined ? { value } : {}),
    ...(note ? { note } : {}),
    ...(commit ? { commit } : {}),
  };
}

/** A stored goal the operator or the agent wrote; anything malformed reads as no goal. */
function storedGoal(raw: unknown): SessionGoal | undefined {
  if (!isRecord(raw)) return undefined;
  const objective = str(raw["objective"]).trim().slice(0, 2_000);
  const status = str(raw["status"]) as SessionGoalStatus;
  const createdAt = str(raw["createdAt"]);
  const updatedAt = str(raw["updatedAt"]);
  if (!objective || !GOAL_STATUSES.has(status) || !createdAt || !updatedAt) return undefined;
  const note = str(raw["note"]).trim().slice(0, 2_000);
  const continuations = typeof raw["continuations"] === "number" && Number.isInteger(raw["continuations"])
    && raw["continuations"] >= 0 ? raw["continuations"] : 0;
  const metric = storedGoalMetric(raw["metric"]);
  // An attempt without a metric measures nothing: the metric defines the value, so both stand or fall together. And a
  // metric without a settled baseline measures nothing either: the log refuses a second baseline and every settled run
  // before one, so keeping the pair would refuse every later call for good. The goal itself always survives.
  const attempts = metric && Array.isArray(raw["attempts"])
    ? capGoalAttempts(raw["attempts"].flatMap((each) => storedGoalAttempt(each) ?? []))
    : [];
  const measured = attempts.some((attempt) => attempt.decision === "baseline" && Number.isFinite(attempt.value));
  return {
    objective, status, createdAt, updatedAt, continuations,
    ...(note ? { note } : {}),
    ...(metric && measured ? { metric } : {}),
    ...(measured ? { attempts } : {}),
  };
}

/** Records and groups already normalized, so a cache fill after a write reuses
 * them and normalizes only what the batch changed. */
const normalizedRecords = new WeakSet<object>();
const normalizedGroups = new WeakSet<object>();

/** Every field is checked, because the file is hand-editable and predates any
 * schema we might add. */
function toRecord(raw: unknown): SessionRecord | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const id = str(raw["id"]).trim();
  const cwd = str(raw["cwd"]).trim();
  if (!id || !cwd) {
    return undefined;
  }
  const piSessionFile = str(raw["piSessionFile"]).trim();
  const worker = str(raw["worker"]).trim();
  const model = str(raw["model"]).trim();
  const thinking = str(raw["thinking"]).trim();
  const runStartedAt = str(raw["runStartedAt"]).trim();
  const runPrompt = str(raw["runPrompt"]);
  const runRecoveryAttempts = typeof raw["runRecoveryAttempts"] === "number"
    && Number.isInteger(raw["runRecoveryAttempts"])
    && raw["runRecoveryAttempts"] >= 0
      ? raw["runRecoveryAttempts"]
      : undefined;
  const runFailedAt = str(raw["runFailedAt"]).trim();
  const parentId = str(raw["parentId"]).trim();
  const factoryLaneRaw = str(raw["factoryLane"]).trim();
  const factoryLane = factoryLaneRaw && factoryLaneRaw.length <= 200 ? factoryLaneRaw : "";
  const bot = str(raw["bot"]).trim();
  const createdByBot = str(raw["createdByBot"]).trim();
  const botSkills = str(raw["botSkills"]).trim();
  const subagent = raw["subagent"] === undefined ? undefined : toSubagent(raw["subagent"]);
  if (raw["subagent"] !== undefined && !subagent) return undefined;
  const jiraIssues = Array.isArray(raw["jiraIssues"])
    ? raw["jiraIssues"].flatMap((item) => {
      if (!isRecord(item)) return [];
      const key = str(item["key"]).trim();
      const url = str(item["url"]).trim();
      return /^[A-Z][A-Z0-9_]{0,19}-[1-9]\d{0,8}$/u.test(key) && /^https?:\/\/[^/\s]+\/browse\//u.test(url) ? [{ key, url }] : [];
    }).slice(-20)
    : [];
  const source = str(raw["source"]);
  const icon = str(raw["icon"]).trim();
  const lead = raw["lead"] === true;
  const watches = Array.isArray(raw["watches"])
    ? raw["watches"].filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 200).slice(0, 50)
    : [];
  const goal = storedGoal(raw["goal"]);
  const progress = parseProgressCard(raw["progress"]);
  const investigation = toInvestigation(raw["investigation"]);
  const connectors = toConnectorOverrides(raw["connectors"]);
  const record: SessionRecord = {
    id,
    title: str(raw["title"]).trim() || id,
    group: str(raw["group"]).trim(),
    cwd,
    tool: str(raw["tool"]).trim() || "pi",
    ...(piSessionFile ? { piSessionFile } : {}),
    ...(worker ? { worker } : {}),
    ...(model ? { model } : {}),
    ...(thinking ? { thinking } : {}),
    ...(raw["fast"] === true ? { fast: true } : {}),
    ...(storedAutonomousMode(raw["autonomousMode"]) === "autonomous"
      ? { autonomous: true, autonomousMode: "autonomous" as const }
      : {}),
    ...(runStartedAt ? { runStartedAt } : {}),
    ...(runPrompt ? { runPrompt } : {}),
    ...(runRecoveryAttempts !== undefined ? { runRecoveryAttempts } : {}),
    ...(runFailedAt ? { runFailedAt } : {}),
    ...(raw["pinned"] === true ? { pinned: true } : {}),
    ...(raw["archived"] === true ? { archived: true } : {}),
    ...(raw["unread"] === true ? { unread: true } : {}),
    ...(icon ? { icon } : {}),
    ...(lead ? { lead: true } : {}),
    ...(watches.length ? { watches } : {}),
    ...(parentId ? { parentId } : {}),
    ...(factoryLane ? { factoryLane } : {}),
    ...(progress ? { progress } : {}),
    ...(subagent ? { subagent } : {}),
    ...(bot ? { bot } : {}),
    ...(createdByBot ? { createdByBot } : {}),
    ...(botSkills ? { botSkills } : {}),
    ...(jiraIssues.length ? { jiraIssues } : {}),
    ...(goal ? { goal } : {}),
    ...(investigation ? { investigation } : {}),
    ...(connectors ? { connectors } : {}),
    createdAt: str(raw["createdAt"]),
    updatedAt: str(raw["updatedAt"]),
    ...(source === "hui" ? { source } : {}),
  };
  normalizedRecords.add(record);
  return record;
}

/** Reads an investigation marker, dropping one whose target or range cannot be meant. */
function toInvestigation(raw: unknown): SessionInvestigation | undefined {
  if (!isRecord(raw) || !isRecord(raw["target"]) || !isRecord(raw["range"])) return undefined;
  const from = str(raw["range"]["from"]).trim();
  const to = str(raw["range"]["to"]).trim();
  const timeZone = str(raw["range"]["timeZone"]).trim();
  if (!from || !to || !timeZone) return undefined;
  const target = raw["target"];
  const range = { from, to, timeZone };
  if (target["kind"] === "session") {
    const id = str(target["id"]).trim();
    return id ? { target: { kind: "session", id }, range } : undefined;
  }
  if (target["kind"] === "pullRequest") {
    const repository = str(target["repository"]).trim();
    const number = target["number"];
    return /^[\w.-]+\/[\w.-]+$/u.test(repository) && typeof number === "number" && Number.isSafeInteger(number) && number >= 1
      ? { target: { kind: "pullRequest", repository, number }, range }
      : undefined;
  }
  return undefined;
}

function toConnectorOverrides(raw: unknown): Record<string, boolean> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (/^[a-z0-9][a-z0-9_-]{0,63}$/u.test(key) && typeof value === "boolean") out[key] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

function toGroupFactoryDefaults(raw: unknown): SessionGroupFactoryDefaults | undefined | null {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) return null;
  const cwd = storedFactoryText(raw["cwd"]);
  const pipeline = storedFactoryText(raw["pipeline"]);
  const pool = storedFactoryText(raw["pool"]);
  const worktree = raw["worktree"];
  if (cwd === null || pipeline === null || pool === null) return null;
  if (worktree !== undefined && typeof worktree !== "boolean") return null;
  const factory: SessionGroupFactoryDefaults = {
    ...(cwd ? { cwd } : {}),
    ...(pipeline ? { pipeline } : {}),
    ...(pool ? { pool } : {}),
    ...(worktree !== undefined ? { worktree } : {}),
  };
  return Object.keys(factory).length ? factory : undefined;
}

/** A stored Factory text default: absent or empty is unset, another string is kept trimmed, and anything else
 * invalidates the group record as a bad environment does. */
function storedFactoryText(raw: unknown): string | undefined | null {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  return text || undefined;
}

function toGroupConfig(raw: unknown): SessionGroupConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const label = str(raw["label"]).trim();
  if (!label || label === "ungrouped") return undefined;
  const cwd = str(raw["cwd"]).trim();
  const workspaceMode = raw["workspaceMode"];
  const baseRef = str(raw["baseRef"]).trim();
  const worker = str(raw["worker"]).trim();
  const connectors = toConnectorOverrides(raw["connectors"]);
  const autonomousMode = raw["autonomousMode"];
  const supervisorMode = raw["supervisorMode"];
  const factory = toGroupFactoryDefaults(raw["factory"]);
  if (workspaceMode !== undefined && workspaceMode !== "branch" && workspaceMode !== "worktree") return undefined;
  // A stored mode the registry cannot read invalidates the whole group record, as a bad environment does; one of the
  // modes HUI used to carry reads as the mode it means today.
  if (autonomousMode !== undefined && typeof autonomousMode !== "string") return undefined;
  if (supervisorMode !== undefined && !isGroupSupervisorMode(supervisorMode)) return undefined;
  if (factory === null) return undefined;
  const group: SessionGroupConfig = { label, ...(cwd ? { cwd } : {}),
    ...(workspaceMode ? { workspaceMode } : {}), ...(baseRef ? { baseRef } : {}),
    ...(worker ? { worker } : {}), ...(connectors ? { connectors } : {}),
    ...(autonomousMode !== undefined ? { autonomousMode: storedAutonomousMode(autonomousMode) } : {}),
    ...(supervisorMode ? { supervisorMode } : {}),
    ...(factory ? { factory } : {}) };
  normalizedGroups.add(group);
  return group;
}

function normalizeGroups(
  groups: readonly SessionGroupConfig[],
  sessions: readonly SessionRecord[],
): SessionGroupConfig[] {
  const byLabel = new Map<string, SessionGroupConfig>();
  for (const group of groups) {
    if (!byLabel.has(group.label)) byLabel.set(group.label, group);
  }
  for (const label of sessions.map((session) => session.group).filter(Boolean).toSorted()) {
    if (!byLabel.has(label)) byLabel.set(label, { label });
  }
  return [...byLabel.values()];
}

/** What identifies one version of the registry file on disk. */
type FileIdentity = string;

/** The identity of a path that does not exist yet. */
const MISSING_FILE: FileIdentity = "missing";

/**
 * The validated registry last read or written by this process, paired with the
 * identity of the file that produced it. `readRegistry`,
 * `readSessionGroups` and `readSessionRegistry` return this snapshot as
 * readonly arrays of readonly records and groups: it is shared between reads
 * and is never mutated here.
 */
let registryCache: { identity: FileIdentity; registry: Registry } | null = null;

function fileIdentity(stats: BigIntStats): FileIdentity {
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}`;
}

/**
 * The identity probe runs synchronously: it is one constant-time metadata
 * syscall on a local file, and a cached read should not wait on a threadpool
 * round-trip for it. The file's bytes are still read asynchronously on a miss.
 */
function statIdentity(path: string): FileIdentity {
  return fileIdentity(statSync(path, { bigint: true }));
}

function emptyRegistry(): Registry {
  return { version: REGISTRY_VERSION, sessions: [], groups: [] };
}

/** Parses and validates a registry document into the normalized state every
 * reader sees; every failure is a SessionRegistryError with its own message. */
function parseRegistry(source: string): Registry {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw new SessionRegistryError("HUI's session registry is not valid JSON.", { cause: error });
  }
  if (!isRecord(parsed) || !Array.isArray(parsed["sessions"])) {
    throw new SessionRegistryError("HUI's session registry has an invalid shape.");
  }
  const records = parsed["sessions"].map(toRecord);
  if (records.some((record) => record === undefined)) {
    throw new SessionRegistryError("HUI's session registry contains an invalid session record.");
  }
  const rawGroups = Array.isArray(parsed["groups"]) ? parsed["groups"].map(toGroupConfig) : [];
  if (rawGroups.some((group) => group === undefined)) {
    throw new SessionRegistryError("HUI's session registry contains an invalid group record.");
  }
  const sessions = records as SessionRecord[];
  // Groups `toGroupConfig` built are tagged there. A group `normalizeGroups`
  // synthesizes from a session's label is not validated yet: the write that
  // caches it validates it as the reader would, so a label the reader refuses
  // ("ungrouped") never reaches the cache through an unvalidated object.
  const groups = normalizeGroups(rawGroups as SessionGroupConfig[], sessions);
  return { version: REGISTRY_VERSION, sessions, groups };
}

/**
 * The normalized state a reader sees after parsing the bytes just written,
 * built from the in-memory registry without serializing or parsing it again:
 * only records and groups this process has not already normalized go through
 * their normalizer once. A record or group a reader would refuse leaves
 * nothing cached, so the next read validates the file from disk as before.
 */
function normalizeRegistryForCache(registry: Registry): Registry | null {
  const sessions: SessionRecord[] = [];
  for (const session of registry.sessions) {
    if (normalizedRecords.has(session)) {
      sessions.push(session);
      continue;
    }
    const normalized = toRecord(session);
    if (normalized === undefined) return null;
    sessions.push(normalized);
  }
  const groups: SessionGroupConfig[] = [];
  for (const group of registry.groups) {
    if (normalizedGroups.has(group)) {
      groups.push(group);
      continue;
    }
    const normalized = toGroupConfig(group);
    if (normalized === undefined) return null;
    groups.push(normalized);
  }
  // `normalizeGroups` can synthesize a group from a session's label; a
  // synthetic group no normalizer has accepted yet is validated here, so a
  // group a reader would refuse leaves nothing cached.
  const normalizedGroupList: SessionGroupConfig[] = [];
  for (const group of normalizeGroups(groups, sessions)) {
    if (normalizedGroups.has(group)) {
      normalizedGroupList.push(group);
      continue;
    }
    const normalized = toGroupConfig(group);
    if (normalized === undefined) return null;
    normalizedGroupList.push(normalized);
  }
  return { version: REGISTRY_VERSION, sessions, groups: normalizedGroupList };
}

async function readRegistryState(): Promise<Registry> {
  let before: FileIdentity;
  try {
    before = statIdentity(REGISTRY_FILE);
  } catch (error) {
    if (isRecord(error) && error["code"] === "ENOENT") {
      const empty = emptyRegistry();
      registryCache = { identity: MISSING_FILE, registry: empty };
      return empty;
    }
    throw new SessionRegistryError("HUI's session registry could not be read.", { cause: error });
  }
  if (registryCache?.identity === before) {
    return registryCache.registry;
  }

  let source: string;
  try {
    source = await readFile(REGISTRY_FILE, "utf8");
  } catch (error) {
    if (isRecord(error) && error["code"] === "ENOENT") {
      const empty = emptyRegistry();
      registryCache = { identity: MISSING_FILE, registry: empty };
      return empty;
    }
    registryCache = null;
    throw new SessionRegistryError("HUI's session registry could not be read.", { cause: error });
  }

  let registry: Registry;
  try {
    registry = parseRegistry(source);
  } catch (error) {
    registryCache = null;
    throw error;
  }
  // Cache only when the file did not change while it was being read; another
  // process may have replaced it between the first stat and the read, and the
  // next read retries instead of trusting a mismatched identity.
  let after: FileIdentity | null = null;
  try {
    after = statIdentity(REGISTRY_FILE);
  } catch {
    after = null;
  }
  if (after === before) {
    registryCache = { identity: before, registry };
  } else {
    registryCache = null;
  }
  return registry;
}

export async function readRegistry(): Promise<readonly Readonly<SessionRecord>[]> {
  return (await readRegistryState()).sessions;
}

/**
/**
 * The mode a session runs in: its stored mode, where the values HUI used to carry read as what they mean today (see
 * `storedAutonomousMode`). A record that only carries the older boolean reads `off`: that boolean meant the removed
 * plan-first mode. A session that is not Durable cannot run autonomously at all, so it reads `off`.
 */
export function resolveAutonomousMode(record: Pick<SessionRecord, "autonomous" | "autonomousMode" | "tool" | "bot" | "subagent">): AutonomousMode {
  return record.autonomousMode === undefined ? "off" : storedAutonomousMode(record.autonomousMode);
}

/** A background conversation: a subagent child, a bot's own chat, or a Factory lane leader (no parent and no bot,
 * but carrying `factoryLane`). Used where automatic model fallback or resilience would interrupt an operator chat. */
export function isBackgroundSession(record: Pick<SessionRecord, "parentId" | "bot" | "factoryLane"> | undefined): boolean {
  return Boolean(record?.parentId || record?.bot || record?.factoryLane !== undefined);
}

export async function readSessionGroups(): Promise<readonly Readonly<SessionGroupConfig>[]> {
  return (await readRegistryState()).groups;
}

export async function readSessionRegistry(): Promise<{
  sessions: readonly Readonly<SessionRecord>[];
  groups: readonly Readonly<SessionGroupConfig>[];
}> {
  const registry = await readRegistryState();
  return { sessions: registry.sessions, groups: registry.groups };
}

/** How many times this gateway has written the registry. A shared list is only
 * worth reusing while nothing has changed it. */
let writes = 0;

export function sessionRegistryWrites(): number {
  return writes;
}

const REGISTRY_INDENT = "    ";
const EMPTY_JSON_ARRAY = Buffer.from("[]", "utf8");
const ARRAY_OPEN = Buffer.from("[\n", "utf8");
const ARRAY_CLOSE = Buffer.from("\n  ]", "utf8");
const ITEM_SEPARATOR = Buffer.from(",\n", "utf8");
const GROUPS_PREFIX = Buffer.from(",\n  \"groups\": ", "utf8");
const REGISTRY_SUFFIX = Buffer.from("\n}\n", "utf8");
const MAX_WRITE_BUFFERS = 256;
/** Records or groups per cached render chunk. */
const REGISTRY_CHUNK_ITEMS = 64;

type RegistryChunk = {
  items: readonly unknown[];
  buffer: Buffer;
};

/** Contiguous rendered chunks of the sessions and groups arrays. Records and
 * groups are read-only, so a chunk whose object references are unchanged is
 * reused instead of serializing its items again. */
const sessionChunks: RegistryChunk[] = [];
const groupChunks: RegistryChunk[] = [];

function renderFragment(value: unknown): Buffer {
  const pretty = JSON.stringify(value, null, 2) ?? "null";
  return Buffer.from(
    `${REGISTRY_INDENT}${pretty.replaceAll("\n", `\n${REGISTRY_INDENT}`)}`,
    "utf8",
  );
}

function renderChunk(items: readonly unknown[]): Buffer {
  const fragments: Buffer[] = [];
  for (let index = 0; index < items.length; index += 1) {
    if (index > 0) fragments.push(ITEM_SEPARATOR);
    fragments.push(renderFragment(items[index]));
  }
  return Buffer.concat(fragments);
}

function chunkMatches(
  cached: readonly unknown[],
  items: readonly unknown[],
  start: number,
  end: number,
): boolean {
  if (cached.length !== end - start) return false;
  for (let index = 0; index < cached.length; index += 1) {
    if (cached[index] !== items[start + index]) return false;
  }
  return true;
}

function renderedChunks(cache: RegistryChunk[], items: readonly unknown[]): Buffer[] {
  const buffers: Buffer[] = [];
  let chunkIndex = 0;
  for (let start = 0; start < items.length; start += REGISTRY_CHUNK_ITEMS) {
    const end = Math.min(start + REGISTRY_CHUNK_ITEMS, items.length);
    const cached = cache[chunkIndex];
    if (cached !== undefined && chunkMatches(cached.items, items, start, end)) {
      buffers.push(cached.buffer);
    } else {
      const slice = items.slice(start, end);
      const buffer = renderChunk(slice);
      cache[chunkIndex] = { items: slice, buffer };
      buffers.push(buffer);
    }
    chunkIndex += 1;
  }
  if (cache.length > chunkIndex) cache.length = chunkIndex;
  return buffers;
}

function appendRegistryArray(
  chunks: Buffer[],
  cache: RegistryChunk[],
  items: readonly unknown[],
): void {
  if (items.length === 0) {
    cache.length = 0;
    chunks.push(EMPTY_JSON_ARRAY);
    return;
  }
  chunks.push(ARRAY_OPEN);
  const rendered = renderedChunks(cache, items);
  for (let index = 0; index < rendered.length; index += 1) {
    if (index > 0) chunks.push(ITEM_SEPARATOR);
    chunks.push(rendered[index]!);
  }
  chunks.push(ARRAY_CLOSE);
}

/** The document's bytes in the exact order and indentation `JSON.stringify(document, null, 2)`
 * produces with a trailing newline: `{ version, sessions, groups }` in that key order. */
function registryChunks(registry: Registry): Buffer[] {
  const chunks: Buffer[] = [
    Buffer.from(`{\n  "version": ${JSON.stringify(registry.version)},\n  "sessions": `, "utf8"),
  ];
  appendRegistryArray(chunks, sessionChunks, registry.sessions);
  chunks.push(GROUPS_PREFIX);
  appendRegistryArray(chunks, groupChunks, registry.groups);
  chunks.push(REGISTRY_SUFFIX);
  return chunks;
}

function writevAsync(fd: number, buffers: Buffer[], position: number): Promise<number> {
  return new Promise((resolve, reject) => {
    writev(fd, buffers, position, (error, bytesWritten) => {
      if (error) reject(error);
      else resolve(bytesWritten);
    });
  });
}

/** Writes every buffer in order, handling partial writes, with bounded writev batches. */
async function writeBuffers(fd: number, buffers: readonly Buffer[]): Promise<void> {
  let index = 0;
  let offset = 0;
  let position = 0;
  for (;;) {
    while (index < buffers.length && offset >= buffers[index]!.length) {
      index += 1;
      offset = 0;
    }
    if (index >= buffers.length) return;
    const batch: Buffer[] = [];
    let cursor = index;
    let cursorOffset = offset;
    while (cursor < buffers.length && batch.length < MAX_WRITE_BUFFERS) {
      const buffer = buffers[cursor]!;
      if (cursorOffset < buffer.length) {
        batch.push(cursorOffset === 0 ? buffer : buffer.subarray(cursorOffset));
        cursorOffset = 0;
      }
      cursor += 1;
    }
    if (batch.length === 0) return;
    const bytesWritten = await writevAsync(fd, batch, position);
    if (bytesWritten <= 0) {
      throw new Error("HUI's registry write made no progress.");
    }
    position += bytesWritten;
    let remaining = bytesWritten;
    while (remaining > 0) {
      while (index < buffers.length && offset >= buffers[index]!.length) {
        index += 1;
        offset = 0;
      }
      if (index >= buffers.length) {
        remaining = 0;
        break;
      }
      const available = buffers[index]!.length - offset;
      if (remaining < available) {
        offset += remaining;
        remaining = 0;
      } else {
        remaining -= available;
        index += 1;
        offset = 0;
      }
    }
  }
}

/**
 * Writes buffers to one new uniquely named temporary file beside the registry
 * and renames it over `REGISTRY_FILE` in one atomic step, so a crash mid-write
 * cannot leave a truncated registry behind. The committed path always names
 * either the previous complete document or the new complete one. Returns the
 * identity the renamed file has when the write succeeded: the temporary is
 * statted before the rename, which preserves dev, ino, size and mtimeNs, so
 * the destination needs no additional stat afterwards.
 */
async function writeRegistryBuffers(buffers: readonly Buffer[]): Promise<FileIdentity | null> {
  mkdirSync(dirname(REGISTRY_FILE), { recursive: true });
  const temporary = `${REGISTRY_FILE}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
  const fd = openSync(temporary, "w");
  try {
    await writeBuffers(fd, buffers);
  } finally {
    closeSync(fd);
  }
  let written: BigIntStats | null = null;
  try {
    written = statSync(temporary, { bigint: true });
  } catch {
    // The write still stands without the temporary identity; the caller
    // leaves the cache invalid so the next read reloads from disk.
  }
  await rename(temporary, REGISTRY_FILE);
  if (written === null) return null;
  return fileIdentity(written);
}

/**
 * Writes the registry file's document through a temporary file and a rename, so a crash mid-write cannot leave a
 * truncated registry behind. `hui doctor --fix` uses it to rewrite the file's raw records.
 */
export async function writeRegistryDocument(document: unknown): Promise<void> {
  const source = `${JSON.stringify(document, null, 2)}\n`;
  await writeRegistryBuffers([Buffer.from(source, "utf8")]);
  // A raw doctor document may be unnormalized: never cache it, let the next read validate from disk.
  registryCache = null;
}

async function writeRegistryState(registry: Registry): Promise<void> {
  try {
    const identity = await writeRegistryBuffers(registryChunks(registry));
    writes += 1;
    // Only after the rename succeeded, so no read can see uncommitted state.
    // Cache what a reader will parse from the bytes just written, not the raw
    // working object: a record field the reader normalizes away must not
    // survive in the cache.
    let validated: Registry | null = null;
    if (identity !== null) {
      try {
        validated = normalizeRegistryForCache(registry);
      } catch {
        validated = null;
      }
    }
    registryCache = validated === null || identity === null ? null : { identity, registry: validated };
  } catch (error) {
    throw new SessionRegistryError("HUI's session registry could not be written.", {
      cause: error,
    });
  }
}

/** Copies the registry into `backups/` in HUI's directory, named by time, before a migration changes it. */
export async function backupRegistry(): Promise<string> {
  const directory = join(CONFIG_DIR, "backups");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const backup = join(directory, `sessions-${new Date().toISOString().replace(/[:.]/gu, "-")}.json`);
  await copyFile(REGISTRY_FILE, backup, constants.COPYFILE_EXCL);
  return backup;
}

export async function writeRegistry(sessions: readonly SessionRecord[]): Promise<void> {
  await writeRegistryState({
    version: REGISTRY_VERSION,
    sessions: [...sessions],
    groups: normalizeGroups([], sessions),
  });
}

/**
 * Serialises every in-process read/modify/write of the registry.
 *
 * A unique temporary filename keeps two processes from clobbering the same
 * temporary file, but it does not prevent a slower writer from replacing a
 * newer snapshot. Session boot, rename and prompt activity can all
 * write at once, so callers that mutate existing state must use this function
 * rather than pair `readRegistry` and `writeRegistry` themselves.
 *
 * Mutations that pile up while one write is in flight — or are enqueued in the
 * same turn before the drain starts — are applied in order to one working
 * snapshot and committed by a single atomic write. Every caller is answered
 * only after the write carrying its change has succeeded.
 */
type PendingRegistryMutation =
  | {
    kind: "sessions";
    mutate: (sessions: readonly SessionRecord[]) => readonly SessionRecord[];
    resolve: (sessions: SessionRecord[]) => void;
    reject: (error: unknown) => void;
  }
  | {
    kind: "state";
    mutate: (registry: Readonly<Registry>) => Registry;
    resolve: (registry: Registry) => void;
    reject: (error: unknown) => void;
  };

let pendingMutations: PendingRegistryMutation[] = [];
let registryDrain: Promise<void> | null = null;

/** Registry writes enqueued in this process. A settle compares it across its wait:
 * a write that joined the queue while it waited has to be waited for too. */
let registryEnqueues = 0;

function enqueueMutation(mutation: PendingRegistryMutation): void {
  pendingMutations.push(mutation);
  registryEnqueues += 1;
  // Start the drain in a microtask so mutations issued in the same turn (for
  // example one Promise.all) land in the first shared write.
  if (!registryDrain) {
    registryDrain = Promise.resolve().then(drainRegistryMutations);
  }
}

async function drainRegistryMutations(): Promise<void> {
  try {
    while (pendingMutations.length > 0) {
      const batch = pendingMutations.splice(0);
      try {
        await commitRegistryBatch(batch);
      } catch (error) {
        // An unexpected failure outside the batch's own write handling rejects
        // that batch, keeps the last committed cache, and leaves later
        // mutations to drain.
        for (const mutation of batch) mutation.reject(error);
      }
    }
  } finally {
    // No await between the loop leaving and here: a new mutation either joined
    // the next batch above or sees `registryDrain` null and starts a new drain.
    registryDrain = null;
  }
}

async function commitRegistryBatch(batch: PendingRegistryMutation[]): Promise<void> {
  let current: Registry;
  try {
    current = await readRegistryState();
  } catch (error) {
    for (const mutation of batch) mutation.reject(error);
    return;
  }
  // A copy the mutators cannot reach the cached committed state through; the
  // cache swaps to `working` only after the rename succeeds.
  let working: Registry = {
    version: REGISTRY_VERSION,
    sessions: [...current.sessions],
    groups: [...current.groups],
  };
  const accepted: Array<{ resolve: () => void; reject: (error: unknown) => void }> = [];
  for (const mutation of batch) {
    try {
      if (mutation.kind === "sessions") {
        const next = [...mutation.mutate([...working.sessions])];
        working = {
          version: REGISTRY_VERSION,
          sessions: next,
          groups: normalizeGroups(working.groups, next),
        };
        accepted.push({ resolve: () => mutation.resolve(next), reject: mutation.reject });
      } else {
        const input: Registry = {
          version: REGISTRY_VERSION,
          sessions: [...working.sessions],
          groups: [...working.groups],
        };
        const next = mutation.mutate(input);
        const normalized: Registry = {
          version: REGISTRY_VERSION,
          sessions: [...next.sessions],
          groups: normalizeGroups(next.groups, next.sessions),
        };
        working = normalized;
        accepted.push({ resolve: () => mutation.resolve(normalized), reject: mutation.reject });
      }
    } catch (error) {
      // A refused mutation rejects only its own caller and leaves `working` at
      // the last good state for the mutations queued after it.
      mutation.reject(error);
    }
  }
  if (accepted.length === 0) return;
  try {
    await writeRegistryState(working);
  } catch (error) {
    // Every change in the batch is uncommitted: reject them all and leave the
    // cache at the last committed state so later mutations retry from it.
    for (const { reject } of accepted) reject(error);
    return;
  }
  for (const { resolve } of accepted) resolve();
}

export function updateRegistry(
  mutate: (sessions: readonly SessionRecord[]) => readonly SessionRecord[],
): Promise<SessionRecord[]> {
  return new Promise<SessionRecord[]>((resolve, reject) => {
    enqueueMutation({ kind: "sessions", mutate, resolve, reject });
  });
}

/**
 * Resolves once no registry write is in flight and none is waiting behind
 * another. Callers of the queue above are fire-and-forget: a settle
 * continuation writes the unread flag and a compaction writes activity without
 * anyone awaiting them. Shutdown has to be able to say that no write it started
 * is still in flight — a development server restart, and a test removing the
 * state directory, both act the moment it returns — so this waits for the
 * queue, and waits again whenever a write joined while it waited. The queue
 * swallows failures, so this never rejects.
 */
export async function settleRegistryWrites(): Promise<void> {
  let enqueued = registryEnqueues;
  for (;;) {
    // Always yield before looking: with no drain in flight the queue is idle
    // right now, and a caller that enqueues in this same turn (after calling
    // settle) must not have its write slip past this wait.
    await (registryDrain ?? Promise.resolve());
    if (registryEnqueues === enqueued) return;
    enqueued = registryEnqueues;
  }
}

function updateRegistryState(
  mutate: (registry: Readonly<Registry>) => Registry,
): Promise<Registry> {
  return new Promise<Registry>((resolve, reject) => {
    enqueueMutation({ kind: "state", mutate, resolve, reject });
  });
}

/** Creates the group together with its New session defaults in one registry
 * write: a refused name or default leaves no half-configured group behind. */
export async function createSessionGroup(
  label: string,
  defaults: SessionGroupDefaults = {},
): Promise<SessionGroupConfig> {
  let created: SessionGroupConfig | undefined;
  await updateRegistryState((registry) => {
    if (registry.groups.some((group) => group.label === label)) {
      throw new Error(`A group named "${label}" already exists.`);
    }
    created = withGroupDefaults({ label }, defaults);
    return { ...registry, groups: [...registry.groups, created] };
  });
  if (!created) throw new Error("The group was not created.");
  return created;
}

export async function updateSessionGroup(
  label: string,
  patch: SessionGroupDefaults & { label?: string },
): Promise<SessionGroupConfig> {
  let updated: SessionGroupConfig | undefined;
  await updateRegistryState((registry) => {
    const current = registry.groups.find((group) => group.label === label);
    if (!current) throw new Error(`Unknown group: ${label}`);
    const nextLabel = patch.label ?? label;
    if (
      nextLabel !== label &&
      registry.groups.some((group) => group.label === nextLabel)
    ) {
      throw new Error(`A group named "${nextLabel}" already exists.`);
    }
    updated = { ...withGroupDefaults(current, patch), label: nextLabel };
    return {
      ...registry,
      groups: registry.groups.map((group) => (group.label === label ? updated! : group)),
      sessions: registry.sessions.map((session) =>
        session.group === label ? { ...session, group: nextLabel } : session,
      ),
    };
  });
  if (!updated) throw new Error(`Unknown group: ${label}`);
  return updated;
}

export async function deleteSessionGroup(label: string): Promise<void> {
  await updateRegistryState((registry) => {
    if (!registry.groups.some((group) => group.label === label)) {
      throw new Error(`Unknown group: ${label}`);
    }
    return {
      ...registry,
      groups: registry.groups.filter((group) => group.label !== label),
      sessions: registry.sessions.map((session) =>
        session.group === label ? { ...session, group: "" } : session,
      ),
    };
  });
}

/**
 * Replaces the catalog order, which is also the sidebar order. The request must
 * name every current group exactly once, so a stale browser cannot drop or
 * resurrect a group that another tab created, renamed or deleted meanwhile.
 */
export async function reorderSessionGroups(labels: readonly string[]): Promise<void> {
  await updateRegistryState((registry) => {
    const current = registry.groups.map((group) => group.label);
    const unique = new Set(labels);
    if (
      unique.size !== labels.length ||
      labels.length !== current.length ||
      current.some((label) => !unique.has(label))
    ) {
      throw new Error("The group list changed. Refresh and try again.");
    }
    const byLabel = new Map(registry.groups.map((group) => [group.label, group]));
    return { ...registry, groups: labels.map((label) => byLabel.get(label)!) };
  });
}

/** Adds or replaces by id, keeping the registry sorted for stable rendering. */
export function upsert(
  sessions: readonly SessionRecord[],
  incoming: readonly SessionRecord[],
): SessionRecord[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  for (const record of incoming) {
    const existing = byId.get(record.id);
    byId.set(record.id, existing ? { ...existing, ...record } : record);
  }
  return [...byId.values()];
}

export function remove(sessions: readonly SessionRecord[], id: string): SessionRecord[] {
  return sessions.filter((session) => session.id !== id);
}

export type SessionGroup = SessionGroupConfig & { sessions: SessionRecord[] };

/** Groups in catalog order with `ungrouped` last; sessions pinned first, then
 * most-recently-updated first inside each. */
export function groupSessions(
  sessions: readonly SessionRecord[],
  configuredGroups: readonly SessionGroupConfig[] = [],
): SessionGroup[] {
  const byGroup = new Map<string, SessionRecord[]>();
  for (const group of configuredGroups) byGroup.set(group.label, []);
  for (const session of sessions) {
    const label = session.group || "ungrouped";
    const list = byGroup.get(label);
    if (list) {
      list.push(session);
    } else {
      byGroup.set(label, [session]);
    }
  }
  return [...byGroup.entries()]
    .map(([label, list]) => ({
      ...(configuredGroups.find((group) => group.label === label) ?? { label }),
      label,
      sessions: list.toSorted((a, b) => {
        // Pinned first, then most recently updated. Pinning is the user saying
        // "this one matters"; recency should not override that.
        if (Boolean(a.pinned) !== Boolean(b.pinned)) {
          return a.pinned ? -1 : 1;
        }
        return b.updatedAt.localeCompare(a.updatedAt);
      }),
    }))
    // A stable sort keeps the user's catalog order and only moves `ungrouped`.
    .toSorted((a, b) => Number(a.label === "ungrouped") - Number(b.label === "ungrouped"));
}
