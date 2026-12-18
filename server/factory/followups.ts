/**
 * The Software Factory's follow-ups: work a lane saw that belongs to a later lane, collected against the lane it came
 * from and aggregated across lanes for the Control Room's own Follow-ups section.
 *
 * Two sources feed one list. A node's `state.yaml` manifest carries `followups` (the work its stage would hand a later
 * lane), and `suggest_task` cards raised inside a lane's conversations are work too. `manifestFollowups` reads the
 * first from the recorded stage-run manifests; `suggestTaskFollowups` reads the second from the `suggest_task` store
 * for every conversation the lane owns. Which conversations those are is the injectable `sessionIds` an operator of
 * this module passes, and its default is `laneSessionIds`: the lane's leader session (the lane's `leaderSessionId`,
 * or any session record carrying `factoryLane`) and every session whose `parentId` chain reaches one of those,
 * transitively, which is how HUI records a subagent. `collectFollowups` records everything not already recorded and
 * is idempotent: a candidate whose title is already an open follow-up of the lane is skipped, and the batch itself
 * is deduplicated by lane, stage and title, so a retried collection records nothing twice. A closed lane collects
 * nothing (the store refuses a follow-up on a closed lane).
 *
 * `aggregateFollowups` is the pure reader `GET /__hui/factory/followups` answers from: every lane's follow-ups in
 * one list, the leader's promoted ones first — exactly `sortFollowups`' order inside each half — narrowed by group
 * when asked, each entry naming its lane, its group, the stage the manifest named it in when one can be derived
 * from the lane's recorded manifests, and where it was assigned. The action helpers are the routes' one-line
 * calls: `promote`, `dismiss`, `assign`, and `assignToNewLane`, which starts a lane from one follow-up and hands
 * that follow-up to it. Nothing here reads a provider or starts a lane except `assignToNewLane`, which starts one
 * through the injected engine.
 */
import type { TaskSuggestion } from "../api/task-suggestions.ts";
import { readRegistry } from "../sessions/sessions.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import { FACTORY_PROMPT_LIMIT, FACTORY_TITLE_LIMIT, FactoryConflictError, FactoryNotFoundError, sortFollowups } from "./state-machine.ts";
import type {
  FactoryFollowup,
  FactoryFollowupStatus,
  FactoryLane,
  FactoryState,
  RecordFollowupInput,
} from "./state-machine.ts";
import type { FactoryStore } from "./store.ts";
import type { FactoryStartLaneInput, FactoryStartLaneResult } from "./engine.ts";

/** The stage a `suggest_task` card is filed under: it came from a conversation, not from a node's manifest. */
export const SUGGEST_TASK_STAGE = "suggest_task";
/** How far `laneSessionIds` follows a `parentId` chain before it stops; a subagent tree is never this deep. */
export const FOLLOWUP_LINEAGE_DEPTH = 32;
/** One follow-up candidate before it is recorded: where it came from and what it says. */
export type FollowupCandidate = {
  source: "manifest" | "suggest_task";
  /** The node stage whose manifest named it, or `SUGGEST_TASK_STAGE` for a suggestion card. */
  stage: string;
  title: string;
  problem: string;
  fix?: string;
  severity: string;
  files: string[];
};

/** A follow-up recorded from one source, with the stage it came from (the ledger's record carries no stage). */
export type CollectedFollowup = {
  followup: FactoryFollowup;
  stage: string;
  source: FollowupCandidate["source"];
};

/** What one collection pass did: what it recorded and how many candidates were already recorded. */
export type CollectFollowupsResult = { laneId: string; collected: CollectedFollowup[]; skipped: number };

/** The key one candidate is deduplicated by inside a collection batch: its lane, its stage and its title. */
export function followupKey(input: { laneId: string; stage: string; title: string }): string {
  return `${input.laneId}\u0000${input.stage}\u0000${input.title}`;
}

const trimmed = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/**
 * The follow-ups the lane's recorded stage-run manifests carry, oldest run first. A manifest follow-up without a
 * title or a problem cannot become a recorded follow-up, so it is dropped here rather than refused by the store.
 */
export function manifestFollowups(state: FactoryState, laneId: string): FollowupCandidate[] {
  const lane = state.lanes.find((each) => each.id === laneId);
  if (!lane) return [];
  const candidates: FollowupCandidate[] = [];
  for (const run of lane.stageRuns) {
    const followups = run.manifest?.followups ?? [];
    for (const followup of followups) {
      const title = trimmed(followup.title);
      const problem = trimmed(followup.problem);
      if (!title || !problem) continue;
      candidates.push({
        source: "manifest",
        stage: run.stageId,
        title,
        problem,
        severity: trimmed(followup.severity) || "nit",
        files: (followup.files ?? []).map((file) => trimmed(file)).filter((file) => file !== ""),
      });
    }
  }
  return candidates;
}

/**
 * The lane's conversations: its leader session and every session whose `parentId` chain reaches one of them,
 * transitively — which is how HUI records the subagents a leader spawns. A session carrying the lane's `factoryLane`
 * counts as a leader too, so a lane whose leader id was never recorded in the ledger still finds its tree. The
 * result is ordered: leaders first in registry order, then descendants in registry order, each session once.
 */
export function laneSessionIds(input: {
  laneId: string;
  leaderSessionId?: string;
  sessions: readonly SessionRecord[];
}): string[] {
  const { laneId, sessions } = input;
  const roots: string[] = [];
  const addRoot = (id: string): void => {
    if (id !== "" && !roots.includes(id)) roots.push(id);
  };
  if (input.leaderSessionId !== undefined) addRoot(input.leaderSessionId);
  for (const session of sessions) if (session.factoryLane === laneId) addRoot(session.id);
  const children = new Map<string, string[]>();
  for (const session of sessions) {
    const parent = session.parentId;
    if (parent === undefined || parent === "" || parent === session.id) continue;
    const known = children.get(parent) ?? [];
    known.push(session.id);
    children.set(parent, known);
  }
  const found = new Set<string>();
  const order: string[] = [];
  const visit = (id: string, depth: number): void => {
    if (found.has(id) || depth > FOLLOWUP_LINEAGE_DEPTH) return;
    found.add(id);
    order.push(id);
    for (const child of children.get(id) ?? []) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  return order;
}

/**
 * The `suggest_task` cards raised in the lane's conversations, newest first per conversation as the store lists
 * them. A card maps to one follow-up input: its title, its problem — with the card's suggested fix appended, because
 * the ledger stores one problem text and the fix is what a later lane needs — the severity `suggestion`, and no
 * files (a card names none).
 */
export function suggestTaskFollowups(input: {
  laneId: string;
  leaderSessionId?: string;
  listSuggestions: (sessionId: string) => readonly TaskSuggestion[];
  /** The conversations whose cards belong to the lane; defaults to the leader session alone. */
  sessionIds?: readonly string[];
}): FollowupCandidate[] {
  const sessionIds = input.sessionIds ?? (input.leaderSessionId !== undefined ? [input.leaderSessionId] : []);
  const candidates: FollowupCandidate[] = [];
  for (const sessionId of sessionIds) {
    for (const suggestion of input.listSuggestions(sessionId)) {
      const title = trimmed(suggestion.title);
      const problem = trimmed(suggestion.problem);
      if (!title || !problem) continue;
      const fix = trimmed(suggestion.fix);
      candidates.push({
        source: "suggest_task",
        stage: SUGGEST_TASK_STAGE,
        title,
        problem: fix === "" ? problem : `${problem}\n\nFix: ${fix}`,
        ...(fix !== "" ? { fix } : {}),
        severity: "suggestion",
        files: [],
      });
    }
  }
  return candidates;
}

/** What `collectFollowups` is handed: the ledger, the suggestion store, the lane and the conversations it owns. */
export type CollectFollowupsDeps = {
  store: Pick<FactoryStore, "read" | "recordFollowup">;
  /** The `suggest_task` store's list for one session (`TaskSuggestionStore.list`). */
  listSuggestions: (sessionId: string) => readonly TaskSuggestion[];
  laneId: string;
  /** The conversations whose cards belong to the lane; defaults to `laneSessionIds` over the session registry. */
  sessionIds?: readonly string[];
  /** The session registry, for the default conversation scope; tests inject it. */
  readSessions?: () => Promise<readonly SessionRecord[]>;
};

/**
 * Collect one lane's follow-ups from its manifests and its suggestion cards into the ledger. Idempotent: a candidate
 * whose title already names an open follow-up of the lane is skipped, and repeated candidates inside the batch are
 * recorded once, so calling this again records nothing new. A closed lane collects nothing: the store refuses a
 * follow-up on a closed lane.
 */
export async function collectFollowups(deps: CollectFollowupsDeps): Promise<CollectFollowupsResult> {
  const state = await deps.store.read();
  const lane = state.lanes.find((each) => each.id === deps.laneId);
  if (!lane) throw new FactoryNotFoundError(`Unknown lane: ${deps.laneId}`);
  if (lane.status === "closed") return { laneId: lane.id, collected: [], skipped: 0 };
  const sessionIds = deps.sessionIds ?? laneSessionIds({
    laneId: lane.id,
    ...(lane.leaderSessionId !== undefined ? { leaderSessionId: lane.leaderSessionId } : {}),
    sessions: await (deps.readSessions ?? readRegistry)(),
  });
  const candidates = [
    ...manifestFollowups(state, lane.id),
    ...suggestTaskFollowups({
      laneId: lane.id,
      ...(lane.leaderSessionId !== undefined ? { leaderSessionId: lane.leaderSessionId } : {}),
      listSuggestions: deps.listSuggestions,
      sessionIds,
    }),
  ];
  const openTitles = new Set(state.followups.filter((each) => each.laneId === lane.id && each.status === "open").map((each) => each.title));
  const seen = new Set<string>();
  const collected: CollectedFollowup[] = [];
  let skipped = 0;
  for (const candidate of candidates) {
    const key = followupKey({ laneId: lane.id, stage: candidate.stage, title: candidate.title });
    if (seen.has(key) || openTitles.has(candidate.title)) {
      skipped += 1;
      continue;
    }
    seen.add(key);
    const input: RecordFollowupInput = {
      laneId: lane.id,
      title: candidate.title,
      problem: candidate.problem,
      ...(candidate.fix !== undefined ? { fix: candidate.fix } : {}),
      severity: candidate.severity,
      files: candidate.files,
    };
    const followup = await deps.store.recordFollowup(input);
    if (followup.status !== "open") {
      // The store answered a follow-up it already had (a concurrent collection recorded the same title).
      skipped += 1;
      continue;
    }
    openTitles.add(followup.title);
    collected.push({ followup, stage: candidate.stage, source: candidate.source });
  }
  return { laneId: lane.id, collected, skipped };
}

/** One follow-up as the cross-lane list draws it: its own record plus the lane it belongs to. */
export type FactoryFollowupEntry = {
  id: string;
  laneId: string;
  laneTitle: string;
  group: string;
  /** The stage whose manifest named it; absent for a suggestion card, which came from a conversation. */
  stage?: string;
  title: string;
  problem: string;
  fix?: string;
  severity: string;
  files: string[];
  status: FactoryFollowupStatus;
  promoted: boolean;
  promotedAt?: string;
  promotedTo?: string;
  assignedTo?: string;
  createdAt: string;
};

/**
 * The stage each recorded follow-up came from, derived from the lanes' own manifests: the newest stage run whose
 * manifest names a follow-up with that title. A suggestion card has no manifest behind it and derives none.
 */
function derivedStages(state: FactoryState): Map<string, string> {
  const stages = new Map<string, string>();
  for (const lane of state.lanes) {
    for (const run of lane.stageRuns) {
      for (const followup of run.manifest?.followups ?? []) {
        const title = trimmed(followup.title);
        if (title === "") continue;
        stages.set(`${lane.id}\u0000${title}`, run.stageId);
      }
    }
  }
  return stages;
}

/**
 * Every visible lane's follow-ups in one list for `GET /__hui/factory/followups`: the leader's promoted ones first,
 * then the rest, each half in `sortFollowups`' order (open ones newest first, then the settled ones the same way).
 * `group` narrows the list to one session group. A follow-up whose lane is gone from the state is dropped rather
 * than drawn with no lane.
 */
export function aggregateFollowups(state: FactoryState, options: { group?: string } = {}): FactoryFollowupEntry[] {
  const lanes = new Map(state.lanes.map((lane) => [lane.id, lane]));
  const stages = derivedStages(state);
  const visible = state.followups.filter((followup) => {
    const lane = lanes.get(followup.laneId);
    if (!lane) return false;
    if (options.group !== undefined && followup.group !== options.group) return false;
    return true;
  });
  const ordered = sortFollowups(visible);
  const promoted = ordered.filter((followup) => followup.promoted || followup.status === "promoted");
  const rest = ordered.filter((followup) => !(followup.promoted || followup.status === "promoted"));
  return [...promoted, ...rest].map((followup) => {
    const lane = lanes.get(followup.laneId)!;
    const stage = stages.get(`${followup.laneId}\u0000${followup.title}`);
    return {
      id: followup.id,
      laneId: followup.laneId,
      laneTitle: lane.title,
      group: followup.group,
      ...(stage !== undefined ? { stage } : {}),
      title: followup.title,
      problem: followup.problem,
      ...(followup.fix !== undefined ? { fix: followup.fix } : {}),
      severity: followup.severity,
      files: [...followup.files],
      status: followup.status,
      promoted: followup.promoted,
      ...(followup.promotedAt !== undefined ? { promotedAt: followup.promotedAt } : {}),
      ...(followup.promotedTo !== undefined ? { promotedTo: followup.promotedTo } : {}),
      ...(followup.assignedTo !== undefined ? { assignedTo: followup.assignedTo } : {}),
      createdAt: followup.createdAt,
    };
  });
}

/** The store surface the follow-up action helpers need: the routes' store satisfies it and tests fake it. */
export type FollowupActionStore = Pick<FactoryStore, "read" | "promoteFollowup" | "dismissFollowup" | "assignFollowup">;

/** Promote one follow-up into what it became (`promotedTo`), idempotent for a resent `requestId`. */
export async function promote(
  store: FollowupActionStore,
  id: string,
  options: { promotedTo?: string; requestId?: string } = {},
): Promise<FactoryFollowup> {
  return store.promoteFollowup({
    followupId: id,
    ...(options.promotedTo !== undefined ? { promotedTo: options.promotedTo } : {}),
    ...(options.requestId !== undefined ? { requestId: options.requestId } : {}),
  });
}

/** Dismiss one follow-up the operator does not want; a dismissed follow-up answers unchanged. */
export async function dismiss(store: FollowupActionStore, id: string): Promise<FactoryFollowup> {
  return store.dismissFollowup({ followupId: id });
}

/** Hand one follow-up to an existing lane, which must exist and not be closed. */
export async function assign(store: FollowupActionStore, id: string, laneId: string): Promise<FactoryFollowup> {
  return store.assignFollowup({ followupId: id, laneId });
}

/**
 * The body `POST /__hui/factory/followups/:id/assign` may carry when it starts a new lane: any lane-start field,
 * each one optional. What the body leaves out comes from the follow-up (`title`, a spec built from its problem, its
 * group) and from the lane the follow-up was raised on (`cwd`).
 */
export type AssignFollowupToLaneRequest = {
  title?: string;
  spec?: string;
  group?: string;
  pipeline?: string;
  workerPool?: string;
  worker?: string;
  worktree?: boolean;
  branchName?: string;
  baseRef?: string;
  cwd?: string;
};

/** The lane-start port `assignToNewLane` is given: the engine's `startLane`. */
export type FollowupLaneStarter = { startLane(input: FactoryStartLaneInput): Promise<FactoryStartLaneResult> };

/**
 * The prompt/spec a follow-up becomes when the operator starts a lane from it: its title, its problem (which carries
 * a suggestion card's fix), and where it came from, bounded to the prompt limit a lane accepts.
 */
export function followupSpec(followup: Pick<FactoryFollowup, "title" | "problem" | "severity" | "files" | "laneId">, lane?: FactoryLane): string {
  const lines = [
    `# ${followup.title}`,
    "",
    followup.problem,
    "",
    `Severity: ${followup.severity}`,
  ];
  if (followup.files.length > 0) lines.push(`Files: ${followup.files.join(", ")}`);
  lines.push(lane !== undefined ? `Raised by lane ${followup.laneId} ("${lane.title}").` : `Raised by lane ${followup.laneId}.`);
  const spec = lines.join("\n");
  return spec.length <= FACTORY_PROMPT_LIMIT ? spec : `${spec.slice(0, FACTORY_PROMPT_LIMIT - 1)}…`;
}

/**
 * Start a new lane from one follow-up and hand that follow-up to it: the lane starts through the injected engine
 * with a title and a spec built from the follow-up (unless the request names its own), in the follow-up's group
 * unless the request names another, in the lane's repository unless the request names another directory. The
 * follow-up is then assigned to the new lane and promoted with that lane as what it became; a follow-up already
 * promoted somewhere else keeps that record and the new lane still runs. Nothing is started for an unknown
 * follow-up, and a lane that fails to start leaves the follow-up untouched.
 */
export async function assignToNewLane(input: {
  store: FollowupActionStore;
  engine: FollowupLaneStarter;
  id: string;
  request?: AssignFollowupToLaneRequest;
}): Promise<{ followup: FactoryFollowup; lane: FactoryLane }> {
  const state = await input.store.read();
  const followup = state.followups.find((each) => each.id === input.id);
  if (!followup) throw new FactoryNotFoundError(`Unknown follow-up: ${input.id}`);
  const origin = state.lanes.find((each) => each.id === followup.laneId);
  const request = input.request ?? {};
  const title = trimmed(request.title) || followup.title;
  const prompt = trimmed(request.spec) || followupSpec(followup, origin);
  const group = trimmed(request.group) || followup.group;
  const cwd = trimmed(request.cwd) || origin?.repoDir || origin?.cwd;
  if (!cwd) throw new FactoryNotFoundError(`Follow-up ${followup.id} names lane ${followup.laneId}, which is gone from the ledger, so there is no repository to start its lane in.`);
  const started = await input.engine.startLane({
    title: title.slice(0, FACTORY_TITLE_LIMIT),
    prompt,
    cwd,
    group,
    ...(request.pipeline !== undefined ? { pipeline: request.pipeline } : {}),
    ...(request.workerPool !== undefined ? { workerPool: request.workerPool } : {}),
    ...(request.worker !== undefined ? { worker: request.worker } : {}),
    ...(request.worktree !== undefined ? { worktree: request.worktree } : {}),
    ...(request.branchName !== undefined ? { branchName: request.branchName } : {}),
    ...(request.baseRef !== undefined ? { baseRef: request.baseRef } : {}),
  });
  const lane = started.lane;
  await input.store.assignFollowup({ followupId: followup.id, laneId: lane.id });
  let settled: FactoryFollowup = { ...followup, assignedTo: lane.id };
  try {
    settled = await input.store.promoteFollowup({ followupId: followup.id, promotedTo: lane.id });
  } catch (error) {
    if (!(error instanceof FactoryConflictError)) throw error;
    // Already promoted somewhere else: that record stands, and the lane it started still runs.
    settled = (await input.store.read()).followups.find((each) => each.id === followup.id) ?? settled;
  }
  return { followup: settled, lane };
}
