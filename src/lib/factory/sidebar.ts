/**
 * Pure helpers for the Factory sidebar: the picker options for pipelines, worker pools and session groups, the 1-Prompt
 * Quick Task form and the payload it posts, the Agent Crew rows' words (status, context bar, clipped brief and
 * returned text), a project memory badge, General Chief's digest summary lines and a pipeline's stage track summary.
 *
 * Everything is formatting and validation over the published payloads; nothing here reads or writes the gateway.
 */
import type {
  FactoryChiefContext,
  FactoryCreateLaneRequest,
  FactoryCrewContextWindow,
  FactoryCrewMemory,
  FactoryCrewSubagent,
  FactoryPipelineInfo,
  FactoryStage,
  FactoryWorkerPool,
} from "../../api/schema/factory.ts";
import { laneStageLabel } from "./control-room.ts";
import type { PickerOption } from "../picker-options.ts";

/** The gateway's own bound on a lane prompt, in bytes. */
export const QUICK_TASK_PROMPT_BYTES = 16_000;
/** How much of a subagent's brief or returned text the sidebar shows before it clips it. */
export const CREW_TEXT_LIMIT = 120;

/** The pipelines the factory resolves, in the gateway's precedence order. */
export function pipelineOptions(pipelines: readonly FactoryPipelineInfo[]): readonly PickerOption[] {
  return pipelines.map((pipeline) => ({
    value: pipeline.name,
    label: pipeline.name,
    ...(pipeline.description ? { description: pipeline.description } : {}),
  }));
}

/** The configured worker pools, each described by the workers it offers. */
export function poolOptions(pools: readonly FactoryWorkerPool[]): readonly PickerOption[] {
  return pools.map((pool) => ({
    value: pool.name,
    label: pool.name,
    ...(pool.workers.length ? { description: pool.workers.join(", ") } : {}),
  }));
}

/**
 * The session groups to pick from: *Default* first, then every other named group, sorted by label. A group already
 * named `default` is that first choice rather than a second one.
 */
export function groupOptions(groups: readonly string[] = []): readonly PickerOption[] {
  const others = [...new Set(groups.map((group) => group.trim()).filter((group) => group && group !== "default"))].sort();
  return [{ value: "default", label: "Default" }, ...others.map((group) => ({ value: group, label: group }))];
}

/** The 1-Prompt Quick Task form: one prompt, and the lane settings it may override. */
export type QuickTaskForm = {
  prompt: string;
  group?: string;
  pipeline?: string;
  pool?: string;
  worktree?: boolean;
};

/** What posting the Quick Task form would send, or the sentence saying why it sends nothing. */
export type QuickTaskPayload =
  | { ok: true; request: FactoryCreateLaneRequest }
  | { ok: false; error: string };

/**
 * Validates the Quick Task form into the body of `POST /__hui/factory/lanes`: the prompt is required, trimmed, and
 * within the gateway's own 16000-byte bound; a pipeline or pool the operator did not pick is left out rather than sent
 * blank, so the group's binding or the pipeline's own pool decides; the group defaults to `default`. No title is sent:
 * the gateway derives the lane's title from the prompt's first line when `title` is omitted.
 */
export function quickTaskPayload(form: QuickTaskForm): QuickTaskPayload {
  const prompt = form.prompt.trim();
  if (!prompt) return { ok: false, error: "Describe the task the lane should do." };
  if (new TextEncoder().encode(prompt).byteLength > QUICK_TASK_PROMPT_BYTES) {
    return { ok: false, error: `Keep the prompt to ${QUICK_TASK_PROMPT_BYTES} bytes or fewer.` };
  }
  const pipeline = form.pipeline?.trim() ?? "";
  const pool = form.pool?.trim() ?? "";
  const group = form.group?.trim() || "default";
  return {
    ok: true,
    request: {
      prompt,
      group,
      ...(pipeline ? { pipeline } : {}),
      ...(pool ? { workerPool: pool } : {}),
      ...(form.worktree === undefined ? {} : { worktree: form.worktree }),
    },
  };
}

/** A subagent's status word. */
export function subagentStatusLabel(status: FactoryCrewSubagent["status"]): string {
  switch (status) {
    case "pending": return "Pending";
    case "running": return "Running";
    case "waiting_decision": return "Waiting";
    case "passed": return "Passed";
    case "failed": return "Failed";
  }
}

/** How full a session's context window is, as a whole percent from 0 to 100; none when the row has no context bar. */
export function contextPercent(context: FactoryCrewContextWindow | undefined): number | undefined {
  if (!context || !Number.isFinite(context.window) || context.window <= 0) return undefined;
  const percent = Math.round((context.used / context.window) * 100);
  return Math.min(100, Math.max(0, percent));
}

/** A context bar's own label, such as `42% of 200k`; blank when the row has no context bar to describe. */
export function contextLabel(context: FactoryCrewContextWindow | undefined): string {
  const percent = contextPercent(context);
  if (percent === undefined || !context) return "";
  return `${percent}% of ${formatTokens(context.window)}`;
}

/** A token count the way a context window is written: `200k`, `1M`, and a plain number under a thousand. */
export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens < 1_000) return `${Math.max(0, Math.round(tokens || 0))}`;
  if (tokens < 1_000_000) return `${trimNumber(tokens / 1_000)}k`;
  return `${trimNumber(tokens / 1_000_000)}M`;
}

function trimNumber(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * A subagent's brief or returned text as one clipped line: whitespace collapsed, and cut at `limit` characters with an
 * ellipsis. The gateway already bounds either field at 400 characters; the sidebar shows less.
 */
export function clipCrewText(text: string | undefined, limit = CREW_TEXT_LIMIT): string {
  const oneLine = (text ?? "").replace(/\s+/gu, " ").trim();
  if (oneLine.length <= limit) return oneLine;
  return `${oneLine.slice(0, Math.max(1, limit - 1)).trimEnd()}…`;
}

/** A byte count the way a memory badge writes it: `950 B`, `2.4 kB`, `1.2 MB`. */
export function formatBytes(bytes: number): string {
  const value = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (value < 1_024) return `${Math.round(value)} B`;
  if (value < 1_048_576) return `${trimNumber(value / 1_024)} kB`;
  return `${trimNumber(value / 1_048_576)} MB`;
}

/** A project memory badge: the repository, how large its memory file is, and the day it last changed. */
export function formatMemoryBadge(memory: Pick<FactoryCrewMemory, "repo" | "bytes"> & { updatedAt?: string }): string {
  const parts = [memory.repo, formatBytes(memory.bytes)];
  const day = memory.updatedAt?.trim().slice(0, 10) ?? "";
  if (/^\d{4}-\d{2}-\d{2}$/u.test(day)) parts.push(day);
  return parts.join(" · ");
}

/** General Chief's digest as the summary lines the sidebar draws above the conversation. */
export function chiefDigestLines(context: FactoryChiefContext): readonly string[] {
  const lanes = context.lanes.length;
  const open = context.decisions.open;
  const memory = context.memory.length;
  return [
    `${lanes} ${lanes === 1 ? "lane" : "lanes"} in hand`,
    `${open} ${open === 1 ? "decision" : "decisions"} waiting`,
    `${memory} ${memory === 1 ? "project memory file" : "project memory files"}`,
  ];
}

/** One pipeline's stages in order, named as the Control Room's track names them. */
export function pipelineStageSummary(pipeline: { stages: readonly Pick<FactoryStage, "id">[] }): string {
  return pipeline.stages.map((stage) => laneStageLabel(stage.id)).join(" → ");
}
