/**
 * The Software Factory's durable state: `<factory>/factory.json`, one writer at a time, written through a temporary
 * file and renamed so a crash mid-write cannot leave a half document.
 *
 * Every mutation goes through `update`: it clones the state, runs the transition from `state-machine.ts` against the
 * draft, bumps the revision, writes atomically and only then notifies subscribers — so an event a subscriber sees
 * always describes state that is on disk, and a transition that emitted nothing and changed nothing writes nothing.
 * A transition returns a copy of its value, and each subscriber is handed its own copy of the committed state, so no
 * caller can mutate what the store holds. A file that is missing (ENOENT), unparseable or written by another format
 * version reads as an empty state instead of throwing, and the next write preserves the file it could not read by
 * renaming it to a unique `<file>.corrupt-<timestamp>` sibling before the fresh document replaces it, so nothing the
 * store could not understand is ever destroyed; a file that was simply absent has nothing to preserve. Any other read
 * error is the caller's to see, so a permission or I/O failure can never be mistaken for an empty state and
 * overwritten. Membership maps are written and read one own property at a time, so a name like `__proto__` can never
 * reach a prototype. Lanes, decisions, artifacts, follow-ups, drafts and group bindings all live in that one document;
 * a draft or a follow-up that no longer makes sense on a read is dropped rather than guessed at, and a lane read back
 * without a leader session or a pause simply has neither. A stage that finished with accepted `memory_notes` — or a
 * failed attempt whose loop arc was taken — hands them, once the transition is committed, to an optional memory sink
 * whose own failure can never undo the commit. A verdict
 * never lands apart from the transition it belongs to: settling a stage and taking a loop arc each commit in one write,
 * so an operator pause can never fall between a recorded verdict and the stage it judged.
 */
import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { FACTORY_STATE_FILE } from "../paths.ts";
import {
  FACTORY_DRAFT_FIELD_LIMIT,
  FACTORY_DRAFT_SOURCE_SESSION_LIMIT,
  FACTORY_DRAFT_SPEC_LIMIT,
  FACTORY_DRAFT_TITLE_LIMIT,
  FACTORY_LEADER_SESSION_ID_LIMIT,
  FACTORY_STATE_VERSION,
  FACTORY_TRANSITION_DETAIL_LIMIT,
  FactoryValidationError,
  answerDecision,
  assignFollowup,
  capArtifacts,
  capDecisions,
  capDrafts,
  capFollowups,
  capLanes,
  claimDraft,
  closeLane,
  completeStage,
  createDraft,
  createLane,
  dismissDraft,
  dismissFollowup,
  emptyFactoryState,
  escalate,
  failQueuedLane,
  isReservedStateKey,
  loopTo,
  normalizeDecision,
  pauseLane,
  promoteFollowup,
  raiseDecision,
  recordArtifact,
  recordFollowup,
  recordVerdict,
  resumeLane,
  setLeaderSession,
  startQueuedLane,
  supersedePullRequestCards,
  updateLanePipeline,
  updateLaneWorktree,
  updateStageRunAttribution,
} from "./state-machine.ts";
import type {
  AnswerDecisionInput,
  AssignFollowupInput,
  ClaimDraftInput,
  CloseLaneInput,
  CompleteStageInput,
  CreateDraftInput,
  CreateLaneInput,
  DismissDraftInput,
  DismissFollowupInput,
  EscalateInput,
  FailQueuedLaneInput,
  FactoryArtifact,
  FactoryContext,
  FactoryDecision,
  FactoryDraft,
  FactoryEvent,
  FactoryFollowup,
  FactoryGroupBinding,
  FactoryLane,
  FactoryState,
  FactoryTransition,
  FactoryVerdict,
  LoopToInput,
  PauseLaneInput,
  PromoteFollowupInput,
  RaiseDecisionInput,
  RecordArtifactInput,
  RecordFollowupInput,
  RecordVerdictInput,
  ResumeLaneInput,
  SetLeaderSessionInput,
  StartQueuedLaneInput,
  SupersedePullRequestCardsInput,
  SupersededPullRequestCards,
  UpdateLanePipelineInput,
  UpdateLaneWorktreeInput,
  UpdateStageRunAttributionInput,
} from "./state-machine.ts";
import { FACTORY_LANE_LOOP_EVENT_LIMIT, FACTORY_LANE_STAGE_RUN_LIMIT, FACTORY_LANE_TRANSITION_LIMIT, FACTORY_LANE_VERDICT_LIMIT } from "./state-machine.ts";

/** What a committed stage manifest's accepted `memory_notes` are handed to: the factory's distilled project memory
 * (`server/factory/memory.ts`), one call per stage that finished with notes. */
export type FactoryMemorySink = (accepted: { laneId: string; stageId: string; repoDir: string; notes: readonly string[] }) => Promise<void> | void;

/** What a subscriber is handed after a write is on disk: the committed state, the transition's events, its revision. */
export type FactoryStoreUpdate = {
  revision: number;
  state: FactoryState;
  events: FactoryEvent[];
};

/** The answer to a decision, with the lane it put back to work. */
export type FactoryAnsweredDecision = {
  decision: FactoryDecision;
  lane: FactoryLane;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A stored lane, kept only when its own identity and pipeline survive a read. Fields a document written before they
 * existed never carried are filled in, so an older `factory.json` reads as a lane with no visits, timing, transitions
 * or verdicts yet instead of one a transition would then crash on. */
function laneValue(value: unknown): FactoryLane | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value["id"] !== "string" || typeof value["title"] !== "string" || typeof value["repoDir"] !== "string") return undefined;
  const pipeline = value["pipeline"];
  if (!isRecord(pipeline) || typeof pipeline["name"] !== "string" || !Array.isArray(pipeline["stages"]) || pipeline["stages"].length === 0) return undefined;
  const lane = value as unknown as FactoryLane;
  lane.stageRuns = Array.isArray(lane.stageRuns) ? lane.stageRuns.slice(-FACTORY_LANE_STAGE_RUN_LIMIT) : [];
  lane.loopEvents = Array.isArray(lane.loopEvents) ? lane.loopEvents.slice(-FACTORY_LANE_LOOP_EVENT_LIMIT) : [];
  lane.loopCounts = isRecord(lane.loopCounts) ? lane.loopCounts : {};
  lane.verdicts = Array.isArray(lane.verdicts) ? lane.verdicts.slice(-FACTORY_LANE_VERDICT_LIMIT) : [];
  lane.stageVisits = isRecord(lane.stageVisits) ? lane.stageVisits : {};
  lane.stageTimeMs = isRecord(lane.stageTimeMs) ? lane.stageTimeMs : {};
  lane.transitions = Array.isArray(lane.transitions)
    ? lane.transitions.slice(-FACTORY_LANE_TRANSITION_LIMIT).flatMap((each) => transitionValue(each) ?? [])
    : [];
  // A leader session id is what the validated tools compare a caller against: only a non-empty one is kept, so a lane
  // read back from a damaged document has no leader yet instead of a blank id nothing can ever match.
  if (typeof lane.leaderSessionId !== "string" || lane.leaderSessionId.trim() === "") delete lane.leaderSessionId;
  else lane.leaderSessionId = lane.leaderSessionId.trim().slice(0, FACTORY_LEADER_SESSION_ID_LIMIT);
  // A lane read back carrying no pause string was never paused, and one whose pause cannot be named is not paused either.
  if (typeof lane.pausedAt !== "string" || lane.pausedAt === "") delete lane.pausedAt;
  // A queued lane's launch request is kept as the fields a start reads; a malformed one is dropped rather than carried.
  if (isRecord(lane.launch)) {
    const launch = lane.launch as Record<string, unknown>;
    const text = (key: string): string | undefined => (typeof launch[key] === "string" && launch[key] !== "" ? launch[key] as string : undefined);
    const worker = text("worker");
    const baseRef = text("baseRef");
    const branchName = text("branchName");
    lane.launch = {
      worktree: launch["worktree"] === true,
      ...(worker !== undefined ? { worker } : {}),
      ...(baseRef !== undefined ? { baseRef } : {}),
      ...(branchName !== undefined ? { branchName } : {}),
    };
  } else delete lane.launch;
  return lane;
}

function transitionValue(value: unknown): FactoryTransition | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value["id"] !== "string" || typeof value["from"] !== "string" || typeof value["to"] !== "string") return undefined;
  if (typeof value["label"] !== "string" || typeof value["count"] !== "number") return undefined;
  return {
    id: value["id"],
    from: value["from"],
    to: value["to"],
    label: value["label"],
    count: Math.max(1, Math.trunc(value["count"])),
    ...(typeof value["lastDetail"] === "string"
      ? { lastDetail: value["lastDetail"].slice(0, FACTORY_TRANSITION_DETAIL_LIMIT) }
      : {}),
    ...(typeof value["lastAt"] === "string" ? { lastAt: value["lastAt"] } : {}),
  };
}

/** A stored follow-up, kept only when its identity and its lane survive a read; an older document carries none. */
function followupValue(value: unknown): FactoryFollowup | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value["id"] !== "string" || typeof value["laneId"] !== "string" || typeof value["title"] !== "string") return undefined;
  const status = value["status"];
  const promoted = value["promoted"] === true || status === "promoted";
  // An assignment is only meaningful with the lane it names: a stored time with no target is dropped with it.
  const assignedTo = typeof value["assignedTo"] === "string" && value["assignedTo"] !== "" ? value["assignedTo"] : undefined;
  const fix = typeof value["fix"] === "string" && value["fix"].trim() !== "" ? value["fix"].trim() : undefined;
  return {
    id: value["id"],
    laneId: value["laneId"],
    group: typeof value["group"] === "string" ? value["group"] : "default",
    title: value["title"],
    problem: typeof value["problem"] === "string" ? value["problem"] : "",
    ...(fix !== undefined ? { fix } : {}),
    severity: typeof value["severity"] === "string" ? value["severity"] : "nit",
    files: Array.isArray(value["files"]) ? value["files"].filter((file): file is string => typeof file === "string") : [],
    promoted,
    status: promoted ? "promoted" : status === "dismissed" ? "dismissed" : "open",
    createdAt: typeof value["createdAt"] === "string" ? value["createdAt"] : new Date(0).toISOString(),
    ...(typeof value["promotedAt"] === "string" ? { promotedAt: value["promotedAt"] } : {}),
    ...(typeof value["promotedTo"] === "string" ? { promotedTo: value["promotedTo"] } : {}),
    ...(typeof value["promoteRequestId"] === "string" ? { promoteRequestId: value["promoteRequestId"] } : {}),
    ...(assignedTo !== undefined ? { assignedTo } : {}),
    ...(assignedTo !== undefined && typeof value["assignedAt"] === "string" ? { assignedAt: value["assignedAt"] } : {}),
  };
}

/**
 * A stored draft, kept only when its identity, its title, its spec and its status all survive a read. A draft is a spec
 * the operator is about to confirm, so anything else — another status, a missing spec — is dropped rather than
 * guessed at, and lengths come back within the same caps a new draft has.
 */
function draftValue(value: unknown): FactoryDraft | undefined {
  if (!isRecord(value)) return undefined;
  const id = value["id"];
  if (typeof id !== "string" || id === "") return undefined;
  const title = value["title"];
  const spec = value["spec"];
  if (typeof title !== "string" || title.trim() === "") return undefined;
  if (typeof spec !== "string" || spec.trim() === "") return undefined;
  const status = value["status"];
  if (status !== "pending" && status !== "claimed" && status !== "dismissed") return undefined;
  const createdAt = typeof value["createdAt"] === "string" ? value["createdAt"] : new Date(0).toISOString();
  const text = (key: string, max: number): string | undefined => {
    const raw = value[key];
    return typeof raw === "string" && raw.trim() !== "" ? raw.trim().slice(0, max) : undefined;
  };
  const pipeline = text("pipeline", FACTORY_DRAFT_FIELD_LIMIT);
  const pool = text("pool", FACTORY_DRAFT_FIELD_LIMIT);
  const sourceSessionId = text("sourceSessionId", FACTORY_DRAFT_SOURCE_SESSION_LIMIT);
  return {
    id,
    title: title.trim().slice(0, FACTORY_DRAFT_TITLE_LIMIT),
    spec: spec.trim().slice(0, FACTORY_DRAFT_SPEC_LIMIT),
    group: text("group", FACTORY_DRAFT_FIELD_LIMIT) ?? "default",
    ...(pipeline !== undefined ? { pipeline } : {}),
    ...(pool !== undefined ? { pool } : {}),
    status,
    ...(sourceSessionId !== undefined ? { sourceSessionId } : {}),
    createdAt,
    updatedAt: typeof value["updatedAt"] === "string" ? value["updatedAt"] : createdAt,
    ...(typeof value["claimedAt"] === "string" ? { claimedAt: value["claimedAt"] } : {}),
    ...(typeof value["dismissedAt"] === "string" ? { dismissedAt: value["dismissedAt"] } : {}),
  };
}

function decisionValue(value: unknown): FactoryDecision | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value["id"] !== "string" || typeof value["laneId"] !== "string" || typeof value["status"] !== "string") return undefined;
  if (!Array.isArray(value["options"]) || value["options"].length === 0) return undefined;
  // Old decisions are normalized on read into the three-part brief, derived question and preview fields; the stored
  // ledger is never rewritten, so a rollback still reads what it wrote.
  const decision = normalizeDecision(value);
  return decision.id !== "" && decision.laneId !== "" ? decision : undefined;
}

function artifactValue(value: unknown): FactoryArtifact | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value["id"] !== "string" || typeof value["laneId"] !== "string" || typeof value["kind"] !== "string") return undefined;
  return value as unknown as FactoryArtifact;
}

function bindingValue(value: unknown): FactoryGroupBinding | undefined {
  if (!isRecord(value)) return undefined;
  const binding: FactoryGroupBinding = {};
  if (typeof value["pipeline"] === "string" && value["pipeline"] !== "") binding.pipeline = value["pipeline"];
  if (typeof value["workerPool"] === "string" && value["workerPool"] !== "") binding.workerPool = value["workerPool"];
  return binding;
}

/** How a ledger file's text reads against this build's format: the version it reads, one written by another version,
 * or one that cannot be read as a state document at all. */
export type FactoryLedgerReading =
  | { kind: "ok" }
  | { kind: "unknown-version"; version: unknown }
  | { kind: "unreadable"; reason: string };

/**
 * Classify one ledger file's text without building a state from it. `parseFactoryState` answers an empty state for
 * anything but this build's version, so the store and `hui doctor` ask this first to tell a file worth preserving —
 * moved aside instead of overwritten or silently replaced — from one a fresh build reads.
 */
export function classifyFactoryLedger(source: string): FactoryLedgerReading {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch (error) {
    return { kind: "unreadable", reason: `is not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!isRecord(raw)) return { kind: "unreadable", reason: "does not hold a JSON object" };
  if (raw["version"] !== FACTORY_STATE_VERSION) return { kind: "unknown-version", version: raw["version"] };
  return { kind: "ok" };
}

/** A parsed state beside the raw decision records the ledger held, so the store can write an untouched legacy record back
 * exactly as it read it while normalizing it for every reader. */
type ParsedFactoryState = {
  state: FactoryState;
  rawDecisions: Map<string, { raw: unknown; normalized: FactoryDecision }>;
};

/** Read a state document. Anything unusable — bad JSON, another version, the wrong shape — is an empty state. */
export function parseFactoryState(source: string): FactoryState {
  return parseFactoryStateValue(source).state;
}

function parseFactoryStateValue(source: string): ParsedFactoryState {
  const rawDecisions = new Map<string, { raw: unknown; normalized: FactoryDecision }>();
  const empty = (): ParsedFactoryState => ({ state: emptyFactoryState(), rawDecisions });
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return empty();
  }
  if (!isRecord(raw) || raw["version"] !== FACTORY_STATE_VERSION) return empty();
  const state: FactoryState = {
    version: FACTORY_STATE_VERSION,
    revision: typeof raw["revision"] === "number" && Number.isFinite(raw["revision"]) ? Math.max(0, Math.trunc(raw["revision"])) : 0,
    lanes: (Array.isArray(raw["lanes"]) ? raw["lanes"] : []).flatMap((value) => laneValue(value) ?? []),
    decisions: (Array.isArray(raw["decisions"]) ? raw["decisions"] : []).flatMap((value) => {
      const decision = decisionValue(value);
      if (!decision) return [];
      rawDecisions.set(decision.id, { raw: value, normalized: structuredClone(decision) });
      return [decision];
    }),
    artifacts: (Array.isArray(raw["artifacts"]) ? raw["artifacts"] : []).flatMap((value) => artifactValue(value) ?? []),
    followups: (Array.isArray(raw["followups"]) ? raw["followups"] : []).flatMap((value) => followupValue(value) ?? []),
    drafts: (Array.isArray(raw["drafts"]) ? raw["drafts"] : []).flatMap((value) => draftValue(value) ?? []),
    groupBindings: {},
  };
  for (const [group, value] of Object.entries(isRecord(raw["groupBindings"]) ? raw["groupBindings"] : {})) {
    // A stored key that names an object's prototype machinery is dropped rather than read: it can only have come from
    // a hand-edited or corrupted document, and `setGroupBinding` refuses to write one.
    if (isReservedStateKey(group)) continue;
    const binding = bindingValue(value);
    if (binding && (binding.pipeline !== undefined || binding.workerPool !== undefined)) {
      Object.defineProperty(state.groupBindings, group, { value: binding, enumerable: true, writable: true, configurable: true });
    }
  }
  capDecisions(state);
  capLanes(state);
  capArtifacts(state);
  capFollowups(state);
  capDrafts(state);
  return { state, rawDecisions };
}

/** `<factory>/factory.json`: every lane, decision, artifact, follow-up, draft and group binding, one writer at a time. */
export class FactoryStore {
  readonly #file: string;
  readonly #now: () => Date;
  readonly #uuid: () => string;
  readonly #memory: FactoryMemorySink | undefined;
  #state: FactoryState | undefined;
  #loading: Promise<FactoryState> | undefined;
  /** The raw decision records as the ledger holds them, keyed by id: an untouched legacy record is written back
   * verbatim on any later write, so read-path normalization never rewrites stored user data. */
  #decisionsOnDisk = new Map<string, { raw: unknown; normalized: FactoryDecision }>();
  #queue: Promise<unknown> = Promise.resolve();
  /** Set when the file this store read could not be read as this build's ledger: the next write preserves it first. */
  #preserveLedger = false;
  readonly #listeners = new Set<(update: FactoryStoreUpdate) => void>();

  constructor(options: { file?: string; now?: () => Date; uuid?: () => string; memory?: FactoryMemorySink } = {}) {
    this.#file = options.file ?? FACTORY_STATE_FILE;
    this.#now = options.now ?? (() => new Date());
    this.#uuid = options.uuid ?? randomUUID;
    this.#memory = options.memory;
  }

  /** The state as it stands, as a copy: a caller never holds what the next write mutates. */
  async read(): Promise<FactoryState> {
    return structuredClone(await this.#load());
  }

  /**
   * One mutation, after every mutation asked for before it. The transition runs against a clone, the revision is
   * bumped, the file is written atomically, and only once it is on disk are subscribers told. A transition that
   * throws writes nothing and leaves the queue free for the next one.
   */
  update<T>(mutate: (state: FactoryState, ctx: FactoryContext) => { value: T; events: FactoryEvent[] }): Promise<T> {
    const run = this.#queue.then(async () => {
      const current = await this.#load();
      const draft = structuredClone(current);
      const ctx: FactoryContext = { now: this.#now, uuid: this.#uuid };
      const result = mutate(draft, ctx);
      // A transition that emitted nothing and left the document as it was is not a write: no revision, no disk
      // write and no notification for a change that did not happen (an idempotent answer, closing a closed lane).
      if (result.events.length === 0 && isDeepStrictEqual(draft, current)) return structuredClone(result.value);
      draft.revision = current.revision + 1;
      draft.version = FACTORY_STATE_VERSION;
      await this.#write(draft);
      this.#state = draft;
      const committed: FactoryStoreUpdate = {
        revision: draft.revision,
        state: draft,
        events: result.events,
      };
      for (const listener of [...this.#listeners]) {
        try {
          // Each subscriber gets its own copy: what one listener mutates is neither the store's nor another's.
          listener(structuredClone(committed));
        } catch {
          // A subscriber's own failure cannot undo a committed write.
        }
      }
      return structuredClone(result.value);
    });
    // A refused mutation must not break the chain every later write waits on.
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /** Listen for committed updates. The returned function unsubscribes, and a listener that throws is ignored. */
  subscribe(listener: (update: FactoryStoreUpdate) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  async createLane(input: CreateLaneInput): Promise<FactoryLane> {
    return this.update((state, ctx) => createLane(state, input, ctx));
  }

  async startQueuedLane(input: StartQueuedLaneInput): Promise<FactoryLane> {
    return this.update((state, ctx) => startQueuedLane(state, input, ctx));
  }

  async failQueuedLane(input: FailQueuedLaneInput): Promise<FactoryLane> {
    return this.update((state, ctx) => failQueuedLane(state, input, ctx));
  }

  async completeStage(input: CompleteStageInput): Promise<FactoryLane> {
    // The stage that finished is read before the transition advances the lane: after it, `currentStageId` names the
    // next stage, so an omitted `stageId` would name the wrong one.
    let finishedStageId = "";
    const lane = await this.update((state, ctx) => {
      finishedStageId = input.stageId ?? state.lanes.find((each) => each.id === input.laneId)?.currentStageId ?? "";
      return completeStage(state, input, ctx);
    });
    await this.#remember(lane, finishedStageId, input.manifest?.memory_notes);
    return lane;
  }

  /**
   * Record a leader's verdict and finish the stage it judged in one write. Recorded as two updates, a pause landing
   * between them left the verdict committed and the completion refused; here the pair commits together or not at all,
   * so a paused lane refuses both and leaves its verdicts and its running stage as they were.
   */
  async settleStage(input: { verdict: RecordVerdictInput; completion: CompleteStageInput }): Promise<{ verdict: FactoryVerdict; lane: FactoryLane }> {
    // The stage that finished is read before the transition advances the lane, as `completeStage` reads it.
    let finishedStageId = "";
    const settled = await this.update((state, ctx) => {
      finishedStageId = input.completion.stageId ?? state.lanes.find((each) => each.id === input.completion.laneId)?.currentStageId ?? "";
      const recorded = recordVerdict(state, input.verdict, ctx);
      const finished = completeStage(state, input.completion, ctx);
      return { value: { verdict: recorded.value, lane: finished.value }, events: [...recorded.events, ...finished.events] };
    });
    await this.#remember(settled.lane, finishedStageId, input.completion.manifest?.memory_notes);
    return settled;
  }

  async loopTo(input: LoopToInput): Promise<FactoryLane> {
    return this.update((state, ctx) => loopTo(state, input, ctx));
  }

  /**
   * Take one loop arc and record its `loop_back` verdict in one write. An arc whose budget is spent moves nothing:
   * `loopTo` raises its escalation card instead of counting the arc, and no verdict is recorded for an arc that was
   * never taken, so the answer comes back with the lane alone and no `verdict`. Only an arc that was taken remembers
   * the failed attempt's `memory_notes`: an arc nobody took has no note to keep.
   */
  async loopWithVerdict(input: {
    loop: LoopToInput;
    verdict: RecordVerdictInput;
    memoryNotes?: readonly string[];
  }): Promise<{ verdict?: FactoryVerdict; lane: FactoryLane }> {
    // The stage that failed is read before the transition loops the lane: after it, `currentStageId` names the stage
    // the arc moved to, so an omitted `stageId` would name the wrong one.
    let failedStageId = "";
    let taken = false;
    const looped = await this.update<{ verdict?: FactoryVerdict; lane: FactoryLane }>((state, ctx) => {
      failedStageId = input.verdict.stageId ?? state.lanes.find((each) => each.id === input.loop.laneId)?.currentStageId ?? "";
      // What the arc costs the lane is its loop count: `loopTo` advances it when it takes the arc and leaves it alone
      // when the budget is spent.
      const countsBefore = { ...(state.lanes.find((each) => each.id === input.loop.laneId)?.loopCounts ?? {}) };
      const looped = loopTo(state, input.loop, ctx);
      const lane = looped.value;
      const advanced = Object.entries(lane.loopCounts).some(([key, count]) => count !== (countsBefore[key] ?? 0));
      if (!advanced) return { value: { lane }, events: looped.events };
      taken = true;
      const recorded = recordVerdict(state, input.verdict, ctx);
      return { value: { verdict: recorded.value, lane }, events: [...looped.events, ...recorded.events] };
    });
    if (taken) await this.#remember(looped.lane, failedStageId, input.memoryNotes);
    return looped;
  }

  async escalate(input: EscalateInput): Promise<FactoryDecision> {
    return this.update((state, ctx) => escalate(state, input, ctx));
  }

  async raiseDecision(input: RaiseDecisionInput): Promise<FactoryDecision> {
    return this.update((state, ctx) => raiseDecision(state, input, ctx));
  }

  async answerDecision(input: AnswerDecisionInput): Promise<FactoryAnsweredDecision> {
    return this.update((state, ctx) => answerDecision(state, input, ctx));
  }

  /** Withdraw a lane's open GitHub-action cards before its leader hears that the pull request closed or changed. */
  async supersedePullRequestCards(input: SupersedePullRequestCardsInput): Promise<SupersededPullRequestCards> {
    return this.update((state, ctx) => supersedePullRequestCards(state, input, ctx));
  }

  async recordArtifact(input: RecordArtifactInput): Promise<FactoryArtifact> {
    return this.update((state, ctx) => recordArtifact(state, input, ctx));
  }

  /** The Leader's verdict on a node's report, recorded in the lane's ledger. */
  async recordVerdict(input: RecordVerdictInput): Promise<FactoryVerdict> {
    return this.update((state, ctx) => recordVerdict(state, input, ctx));
  }

  async recordFollowup(input: RecordFollowupInput): Promise<FactoryFollowup> {
    return this.update((state, ctx) => recordFollowup(state, input, ctx));
  }

  async promoteFollowup(input: PromoteFollowupInput): Promise<FactoryFollowup> {
    return this.update((state, ctx) => promoteFollowup(state, input, ctx));
  }

  async dismissFollowup(input: DismissFollowupInput): Promise<FactoryFollowup> {
    return this.update((state) => dismissFollowup(state, input));
  }

  /** Hand a follow-up to a lane. The follow-up's status is the operator's to settle, so assigning leaves it alone. */
  async assignFollowup(input: AssignFollowupInput): Promise<FactoryFollowup> {
    return this.update((state, ctx) => assignFollowup(state, input, ctx));
  }

  /** Record or clear the Pi Durable conversation that leads a lane. */
  async setLeaderSession(input: SetLeaderSessionInput): Promise<FactoryLane> {
    return this.update((state, ctx) => setLeaderSession(state, input, ctx));
  }

  /** Pause a running or waiting lane: it keeps its stage run and waiting card, and nothing else moves it. */
  async pauseLane(input: PauseLaneInput): Promise<FactoryLane> {
    return this.update((state, ctx) => pauseLane(state, input, ctx));
  }

  /** Put a paused lane back to work, or back to the card it waits on. */
  async resumeLane(input: ResumeLaneInput): Promise<FactoryLane> {
    return this.update((state, ctx) => resumeLane(state, input, ctx));
  }

  /** Record a pending draft of a lane's spec. A draft is never a lane: nothing here creates one. */
  async createDraft(input: CreateDraftInput): Promise<FactoryDraft> {
    return this.update((state, ctx) => createDraft(state, input, ctx));
  }

  async claimDraft(input: ClaimDraftInput): Promise<FactoryDraft> {
    return this.update((state, ctx) => claimDraft(state, input, ctx));
  }

  async dismissDraft(input: DismissDraftInput): Promise<FactoryDraft> {
    return this.update((state, ctx) => dismissDraft(state, input, ctx));
  }

  async closeLane(input: CloseLaneInput): Promise<FactoryLane> {
    return this.update((state, ctx) => closeLane(state, input, ctx));
  }

  async updateLaneWorktree(input: UpdateLaneWorktreeInput): Promise<FactoryLane> {
    return this.update((state, ctx) => updateLaneWorktree(state, input, ctx));
  }

  /** Replace the pipeline a lane carries. Setting the pipeline it already has writes nothing. */
  async updateLanePipeline(input: UpdateLanePipelineInput): Promise<FactoryLane> {
    return this.update((state, ctx) => updateLanePipeline(state, input, ctx));
  }

  async updateStageRunAttribution(input: UpdateStageRunAttributionInput): Promise<FactoryLane> {
    return this.update((state, ctx) => updateStageRunAttribution(state, input, ctx));
  }

  /** What a group lends its new lanes: the pipeline and worker pool a lane uses unless it says otherwise. A binding
   * with neither field removes the group's entry. A group named `__proto__`, `constructor` or `prototype` is refused:
   * assigning it would mutate an object's prototype instead of recording a binding. */
  async setGroupBinding(group: string, binding: FactoryGroupBinding): Promise<FactoryGroupBinding> {
    const label = group.trim();
    if (label === "") throw new FactoryValidationError("A group binding needs a group.");
    if (isReservedStateKey(label)) throw new FactoryValidationError(`"${label}" cannot name a group binding.`);
    const clean: FactoryGroupBinding = {};
    if (binding.pipeline !== undefined && binding.pipeline.trim() !== "") clean.pipeline = binding.pipeline.trim();
    if (binding.workerPool !== undefined && binding.workerPool.trim() !== "") clean.workerPool = binding.workerPool.trim();
    return this.update((state) => {
      if (clean.pipeline === undefined && clean.workerPool === undefined) {
        delete state.groupBindings[label];
      } else {
        Object.defineProperty(state.groupBindings, label, { value: { ...clean }, enumerable: true, writable: true, configurable: true });
      }
      return { value: { ...clean }, events: [] };
    });
  }

  /** Hand the accepted `memory_notes` of a stage that finished — or of a failed attempt whose loop arc was taken — to
   * the memory sink, once the transition that recorded them is committed. Only a committed transition reaches the sink,
   * and a sink that throws or rejects cannot undo it: the lane the store answered is the one it committed. */
  async #remember(lane: FactoryLane, finishedStageId: string, notes: readonly string[] | undefined): Promise<void> {
    if (this.#memory === undefined || notes === undefined || notes.length === 0) return;
    try {
      await this.#memory({ laneId: lane.id, stageId: finishedStageId, repoDir: lane.repoDir, notes: [...notes] });
    } catch {
      // A sink's own failure cannot undo a committed transition.
    }
  }

  #load(): Promise<FactoryState> {
    if (this.#state) return Promise.resolve(this.#state);
    // One read in flight at a time, and a failed read clears it: a later read after the cause is fixed succeeds
    // instead of waiting on a rejection that was already decided.
    this.#loading ??= this.#read().then(
      (state) => {
        this.#loading = undefined;
        this.#state ??= state;
        return this.#state;
      },
      (error: unknown) => {
        this.#loading = undefined;
        throw error;
      },
    );
    return this.#loading;
  }

  /** Read the state file. Only a missing file is an empty state; any other read error is rethrown instead of read
   * as empty, so an unreadable file is never replaced by the next write. A file that is there but cannot be read as
   * this build's ledger is remembered, so the first write after it moves it aside before writing a fresh document. */
  async #read(): Promise<FactoryState> {
    let source: string;
    try {
      source = await readFile(this.#file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyFactoryState();
      throw error;
    }
    if (classifyFactoryLedger(source).kind !== "ok") this.#preserveLedger = true;
    const parsed = parseFactoryStateValue(source);
    this.#decisionsOnDisk = parsed.rawDecisions;
    return parsed.state;
  }

  async #write(state: FactoryState): Promise<void> {
    // An untouched decision is written back as the ledger held it (a legacy record keeps its stored shape); only one a
    // transition actually changed is written in the current shape.
    const decisions = state.decisions.map((decision) => {
      const loaded = this.#decisionsOnDisk.get(decision.id);
      return loaded !== undefined && isDeepStrictEqual(decision, loaded.normalized) ? loaded.raw : decision;
    });
    const body = `${JSON.stringify({ ...state, decisions }, null, 2)}\n`;
    const temporary = `${this.#file}.${this.#uuid()}.tmp`;
    await mkdir(dirname(this.#file), { recursive: true });
    // Preserve what this build could not read before the fresh document takes its place, so no ledger is ever
    // dropped by a store that simply did not understand it.
    if (this.#preserveLedger) {
      await this.#preserveUnreadableLedger();
      this.#preserveLedger = false;
    }
    await writeFile(temporary, body, { mode: 0o600 });
    await rename(temporary, this.#file);
  }

  /**
   * Move a ledger this build could not read or does not know the version of aside as `<file>.corrupt-<timestamp>`, so
   * the next write starts a fresh document with what was there kept beside it. The backup name is unique: a name
   * already taken (an earlier run's, or a second one in the same second) takes the next free numeric suffix instead
   * of overwriting it, bounded so a directory that refuses every name fails the write instead of looping. A file that
   * is already gone has nothing to preserve.
   */
  async #preserveUnreadableLedger(): Promise<void> {
    const stamp = this.#now().toISOString().replace(/[:.]/gu, "-");
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const target = attempt === 0 ? `${this.#file}.corrupt-${stamp}` : `${this.#file}.corrupt-${stamp}-${attempt}`;
      const taken = await access(target).then(() => true, () => false);
      if (taken) continue;
      try {
        await rename(this.#file, target);
      } catch (error) {
        // Nothing left to preserve: the file went away between the read and this write.
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      return;
    }
    throw new Error(`The unreadable ledger at ${this.#file} could not be preserved: every backup name was taken.`);
  }
}
