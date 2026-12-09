/**
 * What the browser sees of a session: the `SessionView` wire shape built from a registry record and its live state,
 * the grouped session list (with the stages pull requests prove persisted), and worktree sessions still pending
 * creation. `createSessionViews(deps)` takes the gateway services a view reads.
 */
import { displayPath } from "../git/working-directories.ts";
import { liveSessions, type HuiQuestion, type SessionStatusUpdate } from "./live-sessions.ts";
import { recordDiagnosticEvent } from "../observability.ts";
import { pullRequestsFromTranscript, type PullRequestStatuses } from "../integrations/pull-requests.ts";
import { runtimeMemoryByPid } from "../runtimes/resources.ts";
import type { RuntimeQuestion, TranscriptEntry } from "../runtimes/types.ts";
import { botTurnOrigin } from "../runtimes/turn-origins.ts";
import { groupSessions, readSessionRegistry, resolveAutonomousMode, sessionRegistryWrites, updateRegistry, type SessionRecord, type SubagentRecord } from "./sessions.ts";
import type { WatcherService } from "../agent-tools/watchers.ts";
import { workers } from "../workers.ts";
import type { SessionJiraIssue, SessionStatus, SessionSubagent, SessionView, WorktreeProgress } from "../api/sessions.ts";
import { effectiveSessionStage, stageRank } from "./session-stages.ts";

/** Worktree sessions whose checkout is still being created, shown in the
 * sidebar before their record exists. Memory only: a restart forgets them. */
export type PendingSession = { record: SessionRecord; creating?: WorktreeProgress; error?: string; prompt: string };
export type PendingStatusUpdate = Pick<SessionStatusUpdate, "id" | "status">
  & Pick<SessionView, "creating" | "creationError">
  & { title?: string };
/** A launch in progress, counted so a list built before it appeared or after it left is known to be stale. */
class PendingSessions extends Map<string, PendingSession> {
  revision = 0;
  override set(id: string, entry: PendingSession): this {
    this.revision += 1;
    return super.set(id, entry);
  }
  override delete(id: string): boolean {
    this.revision += 1;
    return super.delete(id);
  }
}
export const pendingSessions = new PendingSessions();
export const pendingStatusSubscribers = new Set<(update: PendingStatusUpdate) => void>();

export function pendingStatus({ record, creating, error }: PendingSession): PendingStatusUpdate {
  return {
    id: record.id,
    status: error ? "error" : "starting",
    ...(creating ? { creating } : {}),
    ...(error ? { creationError: error } : {}),
  };
}

export function publishPendingStatus(update: PendingStatusUpdate): void {
  for (const subscriber of pendingStatusSubscribers) subscriber(update);
}

/** Pull-request evidence is only visible while a transcript is loaded. Persist
 * each advance it proves so a cold session keeps its column after a restart.
 * Only a changed stage writes; ordinary polling stays read-only. */
let stagePersistence: Promise<unknown> = Promise.resolve();
/** The registry write count the last built list saw. */
let listedWrites = -1;
let listedPending = -1;
function persistInferredStages(records: readonly SessionRecord[], views: readonly SessionView[]): void {
  const stored = new Map(records.map((record) => [record.id, record.stage]));
  const inferred = new Map(views
    .filter((view) => view.stageOrigin === "pullRequest" && stored.get(view.id) !== view.stage)
    .map((view) => [view.id, view.stage]));
  if (!inferred.size) return;
  stagePersistence = stagePersistence.then(() => updateRegistry((current) => current.map((record) => {
    const stage = inferred.get(record.id);
    if (!stage || record.stageSource === "operator" || record.stage === stage) return record;
    return stageRank(stage) > stageRank(effectiveSessionStage(record).stage)
      ? { ...record, stage, stageSource: "pullRequest" }
      : record;
  }))).catch((error: unknown) => {
    recordDiagnosticEvent({
      area: "session",
      level: "error",
      action: "session_stage_persist_failed",
      summary: error instanceof Error ? error.message : "Could not persist an inferred session stage.",
    });
  });
}

/** Flags sessions whose own turn may be idle while work they started goes on:
 * a running watcher, or a running subagent anywhere below them. */
export function markBackgroundWork(views: SessionView[], watching: (id: string) => boolean): void {
  const byId = new Map(views.map((view) => [view.id, view]));
  for (const view of views) {
    if (watching(view.id)) view.background = true;
    if (view.status !== "running" && !watching(view.id)) continue;
    // `seen` stops a corrupt parent cycle from looping forever.
    const seen = new Set([view.id]);
    for (let parent = byId.get(view.parentId ?? ""); parent && !seen.has(parent.id); parent = byId.get(parent.parentId ?? "")) {
      seen.add(parent.id);
      parent.background = true;
    }
  }
}

function subagentView({ task: _task, summary: _summary, ...view }: SubagentRecord): SessionSubagent {
  return view;
}

export type SessionViewDeps = {
  bots: () => { identity(botId: string): SessionView["bot"]; byHandle(handle: string): SessionView["bot"] };
  botRegistry: { list(): Promise<unknown> };
  pullRequestStatuses: () => Pick<PullRequestStatuses, "view">;
  jiraIssues: (record: SessionRecord, transcript: readonly TranscriptEntry[]) => SessionJiraIssue[];
  watchers: () => Pick<WatcherService, "list">;
};

/** The run a conversation ends with failed when its last entry, a compaction aside, is that failure's error. */
export function transcriptRunFailed(transcript: readonly TranscriptEntry[]): boolean {
  return transcript.findLast((entry) => entry.kind !== "compaction")?.kind === "error";
}

/** The list caps: a session row shows one line of each, so a long question or
 * provider error must not grow the payload the list carries every second. A
 * select's options are bounded by leaving the list out rather than by cutting
 * one: see `selectOptions`. */
const MAX_QUESTION_TITLE = 200;
const MAX_QUESTION_OPTION = 120;
const MAX_QUESTION_OPTIONS = 8;
const MAX_FAILURE = 240;

/** One line of text: whitespace runs collapse to a single space, then the text
 * is cut to `maximum` characters ending in an ellipsis, at a word boundary
 * when one fits. */
export function boundedText(value: string, maximum: number): string {
  const oneLine = value.replace(/\s+/g, " ").trim();
  if (oneLine.length <= maximum) return oneLine;
  const room = oneLine.slice(0, maximum - 1);
  // Back up to the last whole word only when the cut itself would split one.
  const split = room.length > 0 && oneLine[room.length] !== " ";
  const wordEnd = split ? room.lastIndexOf(" ") : -1;
  return `${(wordEnd > 0 ? room.slice(0, wordEnd) : room).trimEnd()}…`;
}

type QuestionView = NonNullable<SessionView["question"]>;

/** The first options of a select, exactly as the runtime offered them, or none.
 * The row answers with the string it drew, so an option is either that string
 * or left out: a list holding one over `MAX_QUESTION_OPTION` is omitted whole
 * (the row falls back to *Open to answer*), never collapsed, trimmed or cut,
 * because a renamed choice would answer with text the agent never offered. */
function selectOptions(options: readonly string[]): string[] | undefined {
  return options.every((option) => option.length <= MAX_QUESTION_OPTION) ? options.slice(0, MAX_QUESTION_OPTIONS) : undefined;
}

/** The one question a session row can afford: its identity and title, and the
 * options only for a select, never a message body, prefill or questionnaire. */
export function questionView(question: RuntimeQuestion | HuiQuestion): QuestionView {
  const options = question.method === "select" ? selectOptions(question.options) : undefined;
  return {
    id: question.id,
    method: question.method,
    title: boundedText(question.title, MAX_QUESTION_TITLE),
    ...(options ? { options } : {}),
  };
}

/** Why the failed run ended: the transcript's last error, or the live run's
 * report when its settled history has not been refreshed yet. */
export function runFailureMessage(transcript: readonly TranscriptEntry[], loggedRunError?: string): string | undefined {
  const message = transcript.findLast((entry) => entry.kind === "error")?.message ?? loggedRunError;
  return message === undefined ? undefined : boundedText(message, MAX_FAILURE);
}

/** The mode an Autonomous session runs in, as the view carries it: a bot's chat, a subagent and a session that is not
 * Autonomous have none, and neither does one the registry holds only as a boolean-true legacy record's opposite. */
function autonomousView(record: SessionRecord): Pick<SessionView, "autonomousMode"> {
  if (record.bot || record.subagent) return {};
  const mode = resolveAutonomousMode(record);
  return mode === "off" ? {} : { autonomousMode: mode };
}

export function createSessionViews(deps: SessionViewDeps) {
  function toView(
    record: SessionRecord,
    status: SessionStatus,
    runtime?: SessionView["runtime"],
  ): SessionView {
    const transcript = liveSessions.transcript(record.id);
    const runFailed = transcriptRunFailed(transcript);
    const question = liveSessions.questions(record.id)[0];
    const failure = runFailed ? runFailureMessage(transcript, liveSessions.loggedRunError(record.id)) : undefined;
    const pullRequests = pullRequestsFromTranscript(transcript).map((ref) => deps.pullRequestStatuses().view(ref));
    const jiraIssues = deps.jiraIssues(record, transcript);
    const bot = record.bot ? deps.bots().identity(record.bot) : undefined;
    // `createdByBot` is written by every lead a bot starts today; a lead from before it existed has none, so its
    // creator is read from the transcript it already keeps (its first prompt's `[from @handle] ` tag) instead of a
    // migration or a backfill write.
    const legacyCreator = !record.createdByBot && record.lead && !record.bot && !record.subagent
      ? (() => {
        const origin = botTurnOrigin(transcript.find((entry): entry is Extract<TranscriptEntry, { kind: "message" }> =>
          entry.kind === "message" && entry.role === "user")?.text);
        return origin.kind === "bot" ? deps.bots().byHandle(origin.handle) : undefined;
      })()
      : undefined;
    const createdBy = (record.createdByBot ? deps.bots().identity(record.createdByBot) : undefined) ?? legacyCreator;
    return {
      id: record.id,
      progress: record.progress,
      ...(pullRequests.length ? { pullRequests } : {}),
      ...(jiraIssues.length ? { jiraIssues } : {}),
      title: record.title,
      group: record.group,
      cwd: record.cwd,
      displayCwd: record.worker ? `${workers.nameOf(record.worker) ?? "Remote"}:${record.cwd}` : record.cwd ? displayPath(record.cwd) : "",
      ...(record.worker ? { worker: { id: record.worker, name: workers.nameOf(record.worker) ?? "Remote worker" } } : {}),
      tool: record.tool,
      status,
      ...(runtime ? { runtime } : {}),
      ...(record.runStartedAt && status !== "running" && status !== "waiting"
        ? { interrupted: true as const }
        : {}),
      ...(runFailed ? { runFailed: true as const } : {}),
      ...(question ? { question: questionView(question) } : {}),
      ...(failure !== undefined ? { failure } : {}),
      ...(record.model ? { model: record.model } : {}),
      ...(record.thinking ? { thinking: record.thinking } : {}),
      ...(record.pinned ? { pinned: true } : {}),
      ...(record.archived ? { archived: true } : {}),
      ...(record.unread ? { unread: true } : {}),
      ...(record.icon ? { icon: record.icon } : {}),
      ...(record.parentId ? { parentId: record.parentId } : {}),
      ...(record.subagent ? { subagent: subagentView(record.subagent) } : {}),
      ...(bot ? { bot } : {}),
      // A bot's own forever chat never reports a creator: `createdByBot` on such a record would say the bot started
      // itself, so the bot field itself, not the roster, decides.
      ...(createdBy && !bot ? { createdBy } : {}),
      ...effectiveSessionStage(record, pullRequests),
      ...autonomousView(record),
      ...(record.goal ? { goal: record.goal } : {}),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  function pendingView(entry: PendingSession): SessionView {
    const { id: _id, status, ...creation } = pendingStatus(entry);
    return {
      ...toView(entry.record, status),
      ...creation,
      // A failed launch hands its prompt back so dismissing it loses nothing.
      ...(entry.error && entry.prompt ? { initialPrompt: entry.prompt } : {}),
    };
  }

  /** The stored record has no idea whether a runtime is booting, so the live
   * status is layered on at read time. */
  async function listSessionViews(): Promise<{ label: string; sessions: SessionView[] }[]> {
    // Taken before the registry read: a record is persisted before its pending
    // entry is dropped, so every list contains a finishing session once.
    const pendingSnapshot = [...pendingSessions.values()];
    // Refreshes the bot names session views show; a broken bots.json leaves them plain sessions.
    await deps.botRegistry.list().catch(() => undefined);
    const writes = sessionRegistryWrites();
    const registry = await readSessionRegistry();
    const runtimes = liveSessions.runtimeTelemetry();
    const memoryByPid = await runtimeMemoryByPid([...runtimes.values()].flatMap(({ pid }) => pid ? [pid] : []));
    const runtimeViews = new Map([...runtimes].map(([id, runtime]) => [id, {
      active: true as const,
      ...(runtime.pid && memoryByPid.has(runtime.pid) ? { memoryBytes: memoryByPid.get(runtime.pid)! } : {}),
      ...(runtime.bootDurationMs !== undefined ? { bootDurationMs: runtime.bootDurationMs } : {}),
    }]));
    const registered = new Set(registry.sessions.map(({ id }) => id));
    const pending = new Map(pendingSnapshot.filter(({ record }) => !registered.has(record.id)).map((entry) => [entry.record.id, entry]));
    const views = groupSessions([...registry.sessions, ...[...pending.values()].map(({ record }) => record)], registry.groups).map((group) => ({
      label: group.label,
      ...(group.cwd ? { cwd: group.cwd } : {}),
      ...(group.workspaceMode ? { workspaceMode: group.workspaceMode } : {}),
      ...(group.baseRef ? { baseRef: group.baseRef } : {}),
      ...(group.worker ? { worker: group.worker } : {}),
      ...(group.autonomousMode ? { autonomousMode: group.autonomousMode } : {}),
      ...(group.supervisorMode ? { supervisorMode: group.supervisorMode } : {}),
      sessions: group.sessions.map((record) => {
        const entry = pending.get(record.id);
        return entry ? pendingView(entry) : toView(record, liveSessions.status(record.id), runtimeViews.get(record.id));
      }),
    }));
    const all = views.flatMap((group) => group.sessions);
    markBackgroundWork(all, (id) => deps.watchers().list(id).some((watcher) => watcher.state === "running"));
    persistInferredStages(registry.sessions, all);
    listedWrites = writes;
    listedPending = pendingSessions.revision;
    return views;
  }

  /** True once the registry has changed since the list was built, so a screen
   * asking for it gets a session it just created rather than the list before it. */
  function listSessionViewsStale(): boolean {
    return sessionRegistryWrites() !== listedWrites || pendingSessions.revision !== listedPending;
  }

  return { toView, pendingView, listSessionViews, listSessionViewsStale };
}
