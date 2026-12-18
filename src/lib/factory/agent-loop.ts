/**
 * Pure view model for the Task View's Agent Loop (AffectUI Agent Loop port): transforms one `FactoryLane`, its
 * `FactoryDecision[]`, and its `FactoryArtifact[]` into ordered step cards, counted loop-back arcs with reasons, and
 * step-linked artifact tiles. Cards keep fixed readable dimensions (horizontal scroll on landscape/desktop, vertical
 * stack on portrait/phone) with no wrapping or scale-shrinking.
 */
import type {
  FactoryArtifact,
  FactoryDecision,
  FactoryLane,
  FactoryStageRun,
} from "../../api/schema/factory.ts";
import { groupLabel, laneStageLabel, laneWorktreeLabel, stageRunRoleLabel } from "./control-room.ts";

export type AgentLoopStepStatus = "queued" | "running" | "waiting" | "done" | "failed";

export type AgentLoopContextPart = {
  id: string;
  label: string;
  tokens: number;
  tone: "system" | "tools" | "files" | "conversation";
};

export type AgentLoopStep = {
  id: string;
  index: number;
  label: string;
  role: string;
  status: AgentLoopStepStatus;
  model: string;
  summary: string;
  timeMs: number;
  tokens: number | undefined;
  costUsd: number | undefined;
  contextUsed: number | undefined;
  contextWindow: number;
  contextPercent: number | undefined;
  contextParts: readonly AgentLoopContextPart[];
  visits: number;
  tools: readonly string[];
  colorKey: "indigo" | "emerald" | "amber" | "sky" | "violet" | "rose";
  attempts: readonly FactoryStageRun[];
  artifactCount: number;
};

export type AgentLoopBack = {
  id: string;
  from: string;
  to: string;
  fromIndex: number;
  toIndex: number;
  label: string;
  count: number;
  reasons: readonly string[];
};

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
  iteration: number;
  totalTimeMs: number;
  totalTokens: number | undefined;
  totalCostUsd: number | undefined;
  leaderCostUsd: number | undefined;
  subagentCostUsd: number | undefined;
  statusLabel: string;
  statusTone: "accent" | "warn" | "ok" | "danger" | "muted";
  steps: readonly AgentLoopStep[];
  loops: readonly AgentLoopBack[];
  artifacts: readonly AgentLoopArtifactTile[];
};

const DEFAULT_CONTEXT_WINDOW = 200_000;

function partTone(id: string): AgentLoopContextPart["tone"] {
  const token = id.toLowerCase();
  if (token.includes("sys")) return "system";
  if (token.includes("tool")) return "tools";
  if (token.includes("file") || token.includes("read") || token.includes("artifact")) return "files";
  return "conversation";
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

function deriveRunSummary(
  status: AgentLoopStepStatus,
  latest: FactoryStageRun | undefined,
  openDecision: FactoryDecision | undefined,
): string {
  if (status === "waiting" && openDecision) return openDecision.impact.headline;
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

function deriveArtifactStatus(artifact: FactoryArtifact): "pass" | "fail" | "info" {
  const text = `${artifact.label} ${artifact.content ?? ""}`.toLowerCase();
  if (/\b(fail|failed|error|broken|blocked)\b/u.test(text)) return "fail";
  if (/\b(pass|passed|ok|green|approved|merged|built)\b/u.test(text) || artifact.kind === "pr") return "pass";
  return "info";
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

  const runsByStage = new Map<string, FactoryStageRun[]>();
  for (const run of lane.stageRuns) {
    const list = runsByStage.get(run.stageId) ?? [];
    list.push(run);
    runsByStage.set(run.stageId, list);
  }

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

    const contextWindow = latest?.contextWindow && latest.contextWindow > 0 ? latest.contextWindow : DEFAULT_CONTEXT_WINDOW;
    const contextUsed = latest?.contextUsed && latest.contextUsed > 0
      ? latest.contextUsed
      : stageHasTokens ? Math.min(contextWindow, stageTokens) : undefined;
    const contextPercent = contextUsed !== undefined ? Math.min(100, Math.round((contextUsed / contextWindow) * 100)) : undefined;
    const contextParts: AgentLoopContextPart[] = latest?.contextParts && latest.contextParts.length > 0
      ? latest.contextParts.map((part) => ({ id: part.id, label: part.label, tokens: part.tokens, tone: partTone(part.id) }))
      : contextUsed !== undefined
        ? [
            { id: "system", label: "System prompt", tokens: Math.round(contextUsed * 0.08), tone: "system" },
            { id: "tools", label: "Tools", tokens: Math.round(contextUsed * 0.14), tone: "tools" },
            { id: "files", label: "Files & outputs", tokens: Math.round(contextUsed * 0.31), tone: "files" },
            { id: "conversation", label: "Conversation", tokens: Math.max(0, contextUsed - Math.round(contextUsed * 0.53)), tone: "conversation" },
          ]
        : [];

    const role = latest?.role ?? stageRunRoleLabel({
      stageId: stage.id,
      skill: stage.skill,
      ...(latest?.route ? { route: latest.route } : stage.route ? { route: stage.route } : {}),
    });
    const model = latest?.model?.trim() || "";

    return {
      id: stage.id,
      index,
      label: laneStageLabel(stage.id),
      role,
      status,
      model,
      summary: deriveRunSummary(status, latest, openDecision),
      timeMs,
      tokens: stageHasTokens ? stageTokens : undefined,
      costUsd: stageHasCost ? stageCostUsd : undefined,
      contextUsed,
      contextWindow,
      contextPercent,
      contextParts,
      visits: lane.stageVisits[stage.id] ?? runs.length,
      tools: stageTools(stage.id, stage.skill),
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
    const reasons = reasonsByPair.get(key) ?? (transition.lastDetail ? [transition.lastDetail] : []);
    const shortLabel = transition.from === transition.to
      ? "retried"
      : transition.from === "verify" || transition.from === "qa"
        ? "checks failed"
        : transition.from === "review"
          ? "changes requested"
          : "looped back";
    loops.push({
      id: transition.id,
      from: transition.from,
      to: transition.to,
      fromIndex,
      toIndex,
      label: shortLabel,
      count: Math.max(1, transition.count),
      reasons,
    });
  }

  const totalLoopBacks = loops.reduce((sum, loop) => sum + loop.count, 0);
  const iteration = 1 + totalLoopBacks;
  const activeStep = steps.find((step) => step.status === "running" || step.status === "waiting");

  const statusInfo = (() => {
    switch (lane.status) {
      case "running":
        return { label: activeStep ? `Running · ${activeStep.label}` : "Running", tone: "accent" as const };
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
    iteration,
    totalTimeMs,
    totalTokens: lane.totalTokens ?? (hasTokens ? totalTokens : undefined),
    totalCostUsd,
    leaderCostUsd,
    subagentCostUsd,
    statusLabel: statusInfo.label,
    statusTone: statusInfo.tone,
    steps,
    loops,
    artifacts: artifactTiles,
  };
}
