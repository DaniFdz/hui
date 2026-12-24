/**
 * Pure projections of the Factory Control Room: the project filter pills and the filters behind them (including the
 * Finished list of lanes still to close and the Archive of the lanes already closed with its search), a lane's status
 * label and tone, its loop total, its current stage, its worktree and pull-request links, the readable lines a refused
 * close draws from the worktree guard's risks, and the Decision Inbox's header, impact lines, option order and
 * structured answer payload, plus the follow-up labels.
 *
 * Nothing here fetches: every function takes the payload the gateway published (`src/api/schema/factory.ts`) and hands
 * back what a view draws, so the same inputs always draw the same Control Room.
 */
import type {
  FactoryArtifact,
  FactoryDecision,
  FactoryDecisionAnswerEntry,
  FactoryDecisionOption,
  FactoryFollowup,
  FactoryLane,
  FactoryLaneStatus,
  FactoryLaneSummary,
  FactoryWorktreeInspection,
  FactoryWorktreeRef,
} from "../../api/schema/factory.ts";

/** How a lane's status is written wherever the Control Room names it. */
export type FactoryLaneTone = "muted" | "accent" | "warn" | "ok" | "danger";

/** One project filter pill: the empty value is *All projects*. */
export type FactoryGroupPill = { value: string; label: string; count: number };

/** The stage ids the built-in pipelines use, named the way the Control Room's track names them. */
const STAGE_LABELS: Readonly<Record<string, string>> = {
  plan: "Plan",
  implement: "Impl",
  verify: "Verify",
  review: "Review",
  pr: "PR",
  shepherd: "Shepherd",
};

/** A stage's display label: the built-in ids have short names, and any other id is drawn as the pipeline wrote it. */
export function laneStageLabel(stageId: string): string {
  return STAGE_LABELS[stageId] ?? stageId;
}

/** A session group as the operator reads it: the implicit `default` group is *Default*, every other keeps its name. */
export function groupLabel(group: string): string {
  return group === "" || group === "default" ? "Default" : group;
}

/**
 * The project filter pills: *All projects* first, counting every lane, then one pill per group that holds a lane, sorted
 * by label. A `selected` group the lane list no longer holds keeps its pill, at zero, so a filter the operator set never
 * disappears from under them.
 */
export function factoryGroupPills(lanes: readonly FactoryLaneSummary[], selected = ""): readonly FactoryGroupPill[] {
  const counts = new Map<string, number>();
  for (const lane of lanes) counts.set(lane.group, (counts.get(lane.group) ?? 0) + 1);
  if (selected && !counts.has(selected)) counts.set(selected, 0);
  const groups = [...counts.keys()].sort((one, other) => groupLabel(one).localeCompare(groupLabel(other)));
  return [
    { value: "", label: "All projects", count: lanes.length },
    ...groups.map((group) => ({ value: group, label: groupLabel(group), count: counts.get(group) ?? 0 })),
  ];
}

/** The lanes one project filter pill shows; an empty group is every lane. */
export function filterFactoryLanes(lanes: readonly FactoryLaneSummary[], group: string): readonly FactoryLaneSummary[] {
  return group ? lanes.filter((lane) => lane.group === group) : lanes;
}

/** Whether a lane has finished and is still the operator's to close: `completed` or `failed`, never `closed` and never
 * a status in hand. */
export function laneFinished(status: FactoryLaneStatus): boolean {
  return status === "completed" || status === "failed";
}

/**
 * The finished lanes one project filter shows, newest first: the lanes that ended and have not been closed yet, which
 * the Control Room's Finished list offers to close. A lane in hand belongs to Agent Lanes and a closed lane is gone, so
 * only `completed` and `failed` appear here. A lane whose `updatedAt` is missing or unreadable sorts last, and lanes
 * whose stamps tie keep the order the snapshot gave them.
 */
export function filterFactoryFinishedLanes(lanes: readonly FactoryLaneSummary[], group: string): readonly FactoryLaneSummary[] {
  const stamp = (lane: FactoryLaneSummary): number | undefined => {
    const ms = lane.updatedAt ? Date.parse(lane.updatedAt) : NaN;
    return Number.isFinite(ms) ? ms : undefined;
  };
  return filterFactoryLanes(lanes, group)
    .filter((lane) => laneFinished(lane.status))
    .sort((one, other) => {
      const left = stamp(one);
      const right = stamp(other);
      if (left === undefined && right === undefined) return 0;
      if (left === undefined) return 1;
      if (right === undefined) return -1;
      return right - left;
    });
}

/** The stamp a closed lane is ordered by: when it closed, falling back to its last update; none when neither reads as a
 * date. */
function closedStamp(lane: FactoryLaneSummary): number | undefined {
  for (const stamp of [lane.closedAt, lane.updatedAt]) {
    const ms = stamp ? Date.parse(stamp) : NaN;
    if (Number.isFinite(ms)) return ms;
  }
  return undefined;
}

/**
 * The closed lanes the Control Room's Archive section lists, newest first by when the lane closed (`closedAt`, falling
 * back to `updatedAt`): every lane in status `closed`, whatever project filter pill is pressed, so an old lane is
 * always one search away. A lane whose stamps are missing or unreadable sorts last, and lanes whose stamps tie keep
 * the order the snapshot gave them.
 */
export function archivedLanes(lanes: readonly FactoryLaneSummary[]): readonly FactoryLaneSummary[] {
  return lanes
    .filter((lane) => lane.status === "closed")
    .sort((one, other) => {
      const left = closedStamp(one);
      const right = closedStamp(other);
      if (left === undefined && right === undefined) return 0;
      if (left === undefined) return 1;
      if (right === undefined) return -1;
      return right - left;
    });
}

/**
 * The archived lanes one search query keeps, in the order it was handed (`archivedLanes`): a case-insensitive match of
 * the whitespace-collapsed query against the lane's title, its group label and its pipeline name. An empty or blank
 * query keeps every archived lane, and a query nothing matches keeps none.
 */
export function filterArchivedLanes(lanes: readonly FactoryLaneSummary[], query: string): readonly FactoryLaneSummary[] {
  const needle = query.replace(/\s+/gu, " ").trim().toLowerCase();
  if (!needle) return lanes;
  return lanes.filter((lane) => [lane.title, groupLabel(lane.group), lane.pipelineName]
    .some((field) => field.toLowerCase().includes(needle)));
}

/** What a risk code the guard named says when the inspection gave nothing to draw: the two codes the guard raises,
 * and any other code drawn as the gateway wrote it. */
const WORKTREE_RISK_LABELS: Readonly<Record<string, string>> = {
  dirty: "Uncommitted changes in the checkout.",
  unpushed: "Commits the remote does not have yet.",
};

/** The changed files one risk line names before it counts the rest, so a wide checkout stays one readable line. */
const WORKTREE_RISK_FILES_SHOWN = 5;

/**
 * What a refused close says it would lose, composed from the guard's `risks` codes and the checkout inspection it
 * read: a missing checkout, the files with uncommitted changes (the first five, then how many more), the commits no
 * remote has and the branch they sit on. When the inspection says nothing — no inspection, or one with nothing to
 * draw — the codes are written out instead, and a refusal whose codes are all empty still names what is at stake.
 * The list is never empty, so the dialog always has something to show beside the gateway's sentence.
 */
export function worktreeRiskLines(
  risks: readonly string[],
  worktree: FactoryWorktreeInspection | undefined,
): readonly string[] {
  const lines: string[] = [];
  if (worktree?.missing === true) lines.push(`The checkout at ${worktree.path} is gone.`);
  const changed = worktree?.changedFiles ?? [];
  if (changed.length > 0) {
    const shown = changed.slice(0, WORKTREE_RISK_FILES_SHOWN).join(", ");
    const more = changed.length - WORKTREE_RISK_FILES_SHOWN;
    lines.push(`Uncommitted changes in ${changed.length} file${changed.length === 1 ? "" : "s"}: ${shown}${more > 0 ? `, and ${more} more` : ""}.`);
  }
  const unpushed = worktree?.unpushedCommits ?? 0;
  if (worktree !== undefined && unpushed > 0) {
    const branch = worktree.branch.trim();
    lines.push(`${unpushed} unpushed commit${unpushed === 1 ? "" : "s"}${branch ? ` on ${branch}` : ""}.`);
  }
  if (lines.length === 0) {
    for (const risk of risks) {
      const line = WORKTREE_RISK_LABELS[risk] ?? risk.trim();
      if (line && !lines.includes(line)) lines.push(line);
    }
  }
  if (lines.length === 0) lines.push("The checkout carries work that would be lost.");
  return lines;
}

/**
 * The decision cards one project filter shows. A card carries only its lane's id, so the filter reads the group off the
 * lane list, and a card whose lane the snapshot does not hold is dropped rather than drawn under every project.
 */
export function filterFactoryDecisions(
  decisions: readonly FactoryDecision[],
  group: string,
  lanes: readonly FactoryLaneSummary[],
): readonly FactoryDecision[] {
  if (!group) return decisions;
  const visible = new Set(lanes.filter((lane) => lane.group === group).map((lane) => lane.id));
  return decisions.filter((decision) => visible.has(decision.laneId));
}

/** The follow-ups one project filter shows; each follow-up carries its own group. */
export function filterFactoryFollowups<T extends { group: string }>(followups: readonly T[], group: string): readonly T[] {
  return group ? followups.filter((followup) => followup.group === group) : followups;
}

/**
 * The follow-ups the Control Room's Follow-ups card walks, in the order it walks them: every open one, with the
 * follow-up the operator just dismissed (`heldId`) left in the slot it was dismissed from (`slot`, the card's own
 * position when the operator clicked Dismiss). The card draws one follow-up at a time, so dropping a dismissed one
 * would collapse the card and shove every section under it: holding it keeps the card the height it was, dimmed, until
 * the operator moves to another follow-up or reads the Control Room again. A follow-up the list no longer holds, or one
 * that is not dismissed, is left out.
 */
export function factoryFollowupCardItems<T extends { id: string; status: FactoryFollowup["status"] }>(
  followups: readonly T[],
  heldId: string,
  slot: number,
): readonly T[] {
  const open = followups.filter((followup) => followup.status === "open");
  const held = heldId ? followups.find((followup) => followup.id === heldId && followup.status === "dismissed") : undefined;
  if (!held) return open;
  const at = Math.max(0, Math.min(Math.trunc(slot), open.length));
  return [...open.slice(0, at), held, ...open.slice(at)];
}

/** The pending drafts one project filter shows; each draft carries its own group. */
export function filterFactoryDrafts<T extends { group: string }>(drafts: readonly T[], group: string): readonly T[] {
  return group ? drafts.filter((draft) => draft.group === group) : drafts;
}

/** A lane's status word. */
export function laneStatusLabel(status: FactoryLaneStatus): string {
  switch (status) {
    case "queued": return "Queued";
    case "running": return "Running";
    case "waiting_decision": return "Waiting";
    case "blocked": return "Blocked";
    case "paused": return "Paused";
    case "completed": return "Completed";
    case "failed": return "Failed";
    case "closed": return "Closed";
  }
}

/** The tone a lane's status paints: work in flight is the accent, a card waiting or a stall is amber, a failure is red. */
export function laneStatusTone(status: FactoryLaneStatus): FactoryLaneTone {
  switch (status) {
    case "running": return "accent";
    case "waiting_decision": return "warn";
    case "blocked": return "danger";
    case "completed": return "ok";
    case "failed": return "danger";
    case "queued":
    case "paused":
    case "closed": return "muted";
  }
}

/** How many times the lane's arcs looped in total: the ledger's own per-arc counts, summed, never guessed. */
export function laneLoopCount(lane: { loopCounts?: Record<string, number> }): number {
  return Object.values(lane.loopCounts ?? {}).reduce((total, count) => total + (Number.isFinite(count) ? count : 0), 0);
}

/** The stage the lane is at, as the track names it; none while the lane holds no stage. */
export function laneCurrentStage(lane: { currentStageId?: string }): string | undefined {
  const id = lane.currentStageId?.trim();
  return id ? laneStageLabel(id) : undefined;
}

/** The lane's worktree, named by its branch, falling back to the checkout's path; none when the lane has no worktree. */
export function laneWorktreeLabel(lane: { worktree?: FactoryWorktreeRef }): string | undefined {
  const worktree = lane.worktree;
  if (!worktree) return undefined;
  return worktree.branch?.trim() || worktree.path?.trim() || undefined;
}

/** Derive a concise agent role label when a stage run has no recorded role. */
export function stageRunRoleLabel(run: { role?: string; route?: string; stageId: string; skill?: string }): string {
  if (run.role?.trim()) return run.role.trim();
  const token = (run.route ?? "").trim().toLowerCase() || run.stageId.trim().toLowerCase() || (run.skill ?? "").trim().toLowerCase();
  if (token === "planner" || token === "plan" || token === "factory-plan") return "Planner";
  if (token === "worker" || token === "implement" || token === "factory-implement" || token === "build") return "Worker";
  if (token === "verifier" || token === "verify" || token === "factory-verify" || token === "qa") return "Verifier";
  if (token === "reviewer" || token === "review" || token === "factory-review") return "Reviewer";
  if (token === "explorer" || token === "research") return "Explorer";
  if (token === "pr" || token === "factory-pr") return "PR";
  if (token === "shepherd" || token === "factory-shepherd") return "Shepherd";
  const raw = run.route?.trim() || run.stageId.trim() || run.skill?.trim() || "Agent";
  return raw.slice(0, 1).toUpperCase() + raw.slice(1);
}

/**
 * One lane's row in the Control Room's list, from the lane's own full record: the summary the state snapshot carries,
 * so a lane a control action just answered takes its place in the list without waiting for the next poll.
 */
export function laneSummaryOf(lane: FactoryLane): FactoryLaneSummary {
  const timeline = lane.stageRuns.slice(-24).map((run) => ({
    id: run.id,
    stageId: run.stageId,
    role: stageRunRoleLabel(run),
    ...(run.route ? { route: run.route } : {}),
    ...(run.model ? { model: run.model } : {}),
    attempt: run.attempt,
    status: run.status,
    ...(run.startedAt ? { startedAt: run.startedAt } : {}),
    ...(run.endedAt ? { endedAt: run.endedAt } : {}),
    ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
    ...(run.summary ? { summary: run.summary } : {}),
    ...(run.decisionId ? { decisionId: run.decisionId } : {}),
  }));
  return {
    id: lane.id, title: lane.title, group: lane.group, repoDir: lane.repoDir, cwd: lane.cwd,
    pipelineName: lane.pipeline.name, status: lane.status, stageCount: lane.pipeline.stages.length,
    loopCount: laneLoopCount(lane), stageVisits: lane.stageVisits, stageTimeMs: lane.stageTimeMs,
    transitions: lane.transitions, timeline, createdAt: lane.createdAt, updatedAt: lane.updatedAt,
    ...(lane.working === undefined ? {} : { working: lane.working }),
    ...(lane.waitingOn ? { waitingOn: lane.waitingOn } : {}),
    ...(lane.lastActivityAt ? { lastActivityAt: lane.lastActivityAt } : {}),
    ...(lane.currentStageId ? { currentStageId: lane.currentStageId } : {}),
    ...(lane.currentStageStartedAt ? { currentStageStartedAt: lane.currentStageStartedAt } : {}),
    ...(lane.worker ? { worker: lane.worker } : {}),
    ...(lane.workerPool ? { workerPool: lane.workerPool } : {}),
    ...(lane.worktree ? { worktree: lane.worktree } : {}),
    ...(lane.costUsd !== undefined ? { costUsd: lane.costUsd } : {}),
    ...(lane.leaderCostUsd !== undefined ? { leaderCostUsd: lane.leaderCostUsd } : {}),
    ...(lane.subagentCostUsd !== undefined ? { subagentCostUsd: lane.subagentCostUsd } : {}),
    ...(lane.totalTokens !== undefined ? { totalTokens: lane.totalTokens } : {}),
    ...(lane.waitingDecisionId ? { waitingDecisionId: lane.waitingDecisionId } : {}),
    ...(lane.leaderSessionId ? { leaderSessionId: lane.leaderSessionId } : {}),
    ...(lane.pausedAt ? { pausedAt: lane.pausedAt } : {}),
    ...(lane.closedAt ? { closedAt: lane.closedAt } : {}),
  };
}

/** The lane's pull request link: the newest `pr` artifact that carries a link (the artifacts arrive newest first). */
export function lanePullRequestHref(artifacts: readonly FactoryArtifact[] | undefined): string | undefined {
  for (const artifact of artifacts ?? []) {
    if (artifact.kind !== "pr") continue;
    const href = artifact.href?.trim();
    if (href) return href;
  }
  return undefined;
}

/**
 * One decision card's header. The card's `header` carries `{ project, lane, stage, loop }` and no bound on any of its
 * strings, so this draws the parts as they came; the gateway already bounded them when it built the card.
 */
export function decisionHeader(decision: Pick<FactoryDecision, "header">): string {
  const { project, lane, stage, loop } = decision.header;
  return `${project} · ${lane} · ${stage} · loop ${loop}`;
}

/** The card's two lines of impact: what the headline says, then the detail under it. Both trimmed, never blanked out. */
export function decisionImpactLines(decision: Pick<FactoryDecision, "impact">): [string, string] {
  return [decision.impact.headline.trim(), decision.impact.detail.trim()];
}

/** The card's options with the recommended one first, both halves keeping the order the gateway gave them. */
export function decisionOptions(decision: Pick<FactoryDecision, "options">): readonly FactoryDecisionOption[] {
  const options = decision.options ?? [];
  return [...options.filter((option) => option.recommended === true), ...options.filter((option) => option.recommended !== true)];
}

/**
 * The answer one card would send: the option picked and the operator's own words, both trimmed, and `undefined` when
 * neither is left, because the gateway refuses a body with neither field.
 */
export function answerDecisionPayload(
  optionId: string | undefined,
  text: string | undefined,
  answers?: readonly FactoryDecisionAnswerEntry[],
): { optionId?: string; text?: string; answers?: FactoryDecisionAnswerEntry[] } | undefined {
  const option = optionId?.trim() ?? "";
  const words = text?.trim() ?? "";
  const structured = (answers ?? []).flatMap((entry) => {
    const header = entry.header.trim();
    const selected = entry.selected.map((label) => label.trim()).filter((label) => label !== "");
    const custom = entry.custom?.trim() ?? "";
    if (!header || (selected.length === 0 && custom === "")) return [];
    return [{ header, selected, ...(custom !== "" ? { custom } : {}) }];
  });
  if (!option && !words && structured.length === 0) return undefined;
  return {
    ...(option ? { optionId: option } : {}),
    ...(words ? { text: words } : {}),
    ...(structured.length > 0 ? { answers: structured } : {}),
  };
}

/**
 * How urgent a card is, on the gateway's numeric priority: an escalation leads at 10, the ordinary cards sit at 5, and
 * anything an operator's own card carries under 5 is low.
 */
export function decisionPriorityLabel(priority: number): "High" | "Normal" | "Low" {
  if (!Number.isFinite(priority)) return "Normal";
  if (priority >= 10) return "High";
  if (priority >= 5) return "Normal";
  return "Low";
}

/** A follow-up's status word. */
export function followupStatusLabel(status: FactoryFollowup["status"]): string {
  switch (status) {
    case "open": return "Open";
    case "promoted": return "Promoted";
    case "dismissed": return "Dismissed";
  }
}

/** A follow-up's severity word: the three the factory raises are named, and any other is drawn as it came. */
export function followupSeverityLabel(severity: string): string {
  const trimmed = severity.trim();
  switch (trimmed) {
    case "blocking": return "Blocking";
    case "nit": return "Nit";
    case "suggestion": return "Suggestion";
    case "": return "Note";
    default: return trimmed;
  }
}

/** Whether a follow-up is still the operator's to settle (promoting or dismissing it is what settles one). */
export function followupOpen(followup: Pick<FactoryFollowup, "status">): boolean {
  return followup.status === "open";
}

/** A follow-up's one-line assignment: the lane it was handed to, or that it is still waiting for one. */
export function followupAssignmentLabel(followup: Pick<FactoryFollowup, "assignedTo">): string {
  const lane = followup.assignedTo?.trim();
  return lane ? `Assigned to ${lane}` : "Not assigned";
}
