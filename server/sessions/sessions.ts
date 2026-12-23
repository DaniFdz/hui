/**
 * HUI's own session registry.
 *
 * Only HUI writes it, and the conversations themselves stay pi's business — a record here stores *which* pi
 * session to resume, never the messages.
 *
 *   ~/.config/hui/sessions.json
 */
import { constants } from "node:fs";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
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
  return {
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
  return { label, ...(cwd ? { cwd } : {}),
    ...(workspaceMode ? { workspaceMode } : {}), ...(baseRef ? { baseRef } : {}),
    ...(worker ? { worker } : {}), ...(connectors ? { connectors } : {}),
    ...(autonomousMode !== undefined ? { autonomousMode: storedAutonomousMode(autonomousMode) } : {}),
    ...(supervisorMode ? { supervisorMode } : {}),
    ...(factory ? { factory } : {}) };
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

async function readRegistryState(): Promise<Registry> {
  let source: string;
  try {
    source = await readFile(REGISTRY_FILE, "utf8");
  } catch (error) {
    if (isRecord(error) && error["code"] === "ENOENT") {
      return { version: REGISTRY_VERSION, sessions: [], groups: [] };
    }
    throw new SessionRegistryError("HUI's session registry could not be read.", { cause: error });
  }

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
  return {
    version: REGISTRY_VERSION,
    sessions,
    groups: normalizeGroups(rawGroups as SessionGroupConfig[], sessions),
  };
}

export async function readRegistry(): Promise<SessionRecord[]> {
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

export async function readSessionGroups(): Promise<SessionGroupConfig[]> {
  return (await readRegistryState()).groups;
}

export async function readSessionRegistry(): Promise<{
  sessions: SessionRecord[];
  groups: SessionGroupConfig[];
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

/**
 * Writes the registry file's document through a temporary file and a rename, so a crash mid-write cannot leave a
 * truncated registry behind. `hui doctor --fix` uses it to rewrite the file's raw records.
 */
export async function writeRegistryDocument(document: unknown): Promise<void> {
  await mkdir(dirname(REGISTRY_FILE), { recursive: true });
  // A unique temporary name: two writers (a boot racing a rename, or two HUI
  // instances) must not clobber each other and fail the rename.
  const temporary = `${REGISTRY_FILE}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  await rename(temporary, REGISTRY_FILE);
}

async function writeRegistryState(registry: Registry): Promise<void> {
  try {
    await writeRegistryDocument(registry);
    writes += 1;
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
 * A unique temporary filename prevents two writes from clobbering the same
 * temp file, but it does not prevent a slower writer from replacing a newer
 * snapshot. Session boot, rename and prompt activity can all write at once, so
 * callers that mutate existing state must use this function rather than pair
 * `readRegistry` and `writeRegistry` themselves.
 */
let registryMutation = Promise.resolve();

/** Registry writes enqueued in this process. A settle compares it across its wait:
 * a write that joined the queue while it waited has to be waited for too. */
let registryEnqueues = 0;

export function updateRegistry(
  mutate: (sessions: readonly SessionRecord[]) => readonly SessionRecord[],
): Promise<SessionRecord[]> {
  const operation = registryMutation.then(async () => {
    const current = await readRegistryState();
    const next = [...mutate(current.sessions)];
    await writeRegistryState({
      version: REGISTRY_VERSION,
      sessions: next,
      groups: normalizeGroups(current.groups, next),
    });
    return next;
  });
  // A failed mutation must not poison the queue for all later requests.
  registryMutation = operation.then(
    () => undefined,
    () => undefined,
  );
  registryEnqueues += 1;
  return operation;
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
    await registryMutation;
    if (registryEnqueues === enqueued) return;
    enqueued = registryEnqueues;
  }
}

function updateRegistryState(
  mutate: (registry: Readonly<Registry>) => Registry,
): Promise<Registry> {
  const operation = registryMutation.then(async () => {
    const current = await readRegistryState();
    const next = mutate(current);
    const normalized = {
      version: REGISTRY_VERSION,
      sessions: [...next.sessions],
      groups: normalizeGroups(next.groups, next.sessions),
    };
    await writeRegistryState(normalized);
    return normalized;
  });
  registryMutation = operation.then(
    () => undefined,
    () => undefined,
  );
  registryEnqueues += 1;
  return operation;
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
