/**
 * Browser client for the Software Factory's `/__hui/factory/*` routes (owned by `server/routes/factory.ts`; the contract
 * is in `docs/api.md`, "Software Factory"): the Control Room's state snapshot (including pending drafts), lanes and the
 * operator's controls on one lane, the Decision Inbox and answering a card, draft specs and reading or dismissing a
 * draft, follow-ups, the outcome aggregate, pipelines, worker pools and worker selection, General Chief's conversation,
 * Agent Crew telemetry and a repository's distilled memory.
 *
 * Every payload type is the generated `schema/factory.ts`, so this module declares no shape of its own. A read takes the
 * caller's `AbortSignal` as its third argument to `fetchJson`, which cancels the read without replacing the header
 * deadline; a write takes its body as JSON and omits the body for the actions the gateway reads as empty (pause, resume,
 * takeover, chief, and the ones whose request body is an optional object, which default to `{}`). `closeWorktreeRisk`
 * reads the worktree guard's objection off a refused close — its `risks` codes and the checkout inspection that came
 * with them — so a caller offers the forced close only when the guard is what refused.
 */
import type {
  FactoryAnswerDecisionRequest,
  FactoryAnswerDecisionResponse,
  FactoryAssignFollowupRequest,
  FactoryChiefResponse,
  FactoryCloseLaneRequest,
  FactoryCloseLaneResponse,
  FactoryCreateLaneRequest,
  FactoryCrewResponse,
  FactoryDecisionListResponse,
  FactoryDraftResponse,
  FactoryDraftSpecRequest,
  FactoryDraftSpecResponse,
  FactoryFollowupAssignResponse,
  FactoryFollowupListResponse,
  FactoryFollowupResponse,
  FactoryLaneCreateResponse,
  FactoryLaneListResponse,
  FactoryLaneResponse,
  FactoryLaneSteerResponse,
  FactoryLaneTakeoverRequest,
  FactoryLaneTakeoverResponse,
  FactoryLaneWorkersResponse,
  FactoryOutcomesResponse,
  FactoryPipelineListResponse,
  FactoryProjectMemoryResponse,
  FactorySelectWorkerRequest,
  FactoryStateResponse,
  FactorySteerLaneRequest,
  FactoryWorkerPoolListResponse,
  FactoryWorkerPoolsUpdateRequest,
  FactoryWorkerSelection,
  FactoryWorktreeInspection,
} from "./schema/factory.ts";
import { CLIENT_HEADERS, fetchJson, gatewayRequestError } from "./request.ts";
import { GatewayHttpError } from "./gateway-error.ts";

const FACTORY_URL = "/__hui/factory";
const JSON_HEADERS = { "content-type": "application/json" } as const;

const laneUrl = (id: string, suffix = "") => `${FACTORY_URL}/lanes/${encodeURIComponent(id)}${suffix}`;
const followupUrl = (id: string, suffix = "") => `${FACTORY_URL}/followups/${encodeURIComponent(id)}${suffix}`;

/** How long the gateway may take to answer the Factory writes that wait on a session's runtime, on the delivery of a
 * message into the leader's conversation, or on the utility model: a lane start cuts its checkout and then waits for
 * the leader session to boot (`server/services.ts` allows 120 s for it, and the worktree is cut inside the same
 * request), General Chief's answer waits for its own conversation the same way, a resume, a steer and an answered
 * decision reach the leader through `liveSessions.deliver`, which starts a cold session and awaits its boot up to 60 s
 * (`DELIVER_BOOT_TIMEOUT_MS`), and a compiled draft spec gives the utility model 45 s. The generic
 * `RESPONSE_TIMEOUT_MS` is 20 s, so it aborted these writes in the browser while the gateway still finished them:
 * the New Agent Lane modal then reported a failed start for a lane that had started, and a steer or an answered card
 * reported a failure for a message the leader had taken. `startTaskSuggestion` carries a deadline of its own for the
 * same reason. */
const RUNTIME_WRITE_RESPONSE_MS = 10 * 60_000;

/** How a decision answer is written: `keepalive` hands the request to the browser so it survives the page going away
 * (`pagehide` / `visibilitychange`), skipping the build preflight a teardown page cannot wait for. */
export type FactoryAnswerOptions = { keepalive?: boolean };

/** The largest serialized body a keepalive write may carry: browsers cap a keepalive request near 64 KiB and the
 * answer route caps its body at 64,000 bytes, so a body past this safe budget falls back to the ordinary fetch. */
const KEEPALIVE_BODY_LIMIT = 60_000;

/** Posts a serialized body with `keepalive`, issuing `fetch` before its first await (so a teardown page hands the
 * write over at once) and skipping `trackedFetch`'s build preflight, which may never resolve before teardown. The
 * whole request and its body are bounded by `timeoutMs`, so a stalled connection cannot keep the card busy forever. */
async function postKeepalive<T>(url: string, method: "POST" | "PUT", body: string, timeoutMs: number): Promise<T> {
  const deadline = new AbortController();
  const timer = setTimeout(() => {
    deadline.abort(new DOMException("The gateway did not answer in time.", "TimeoutError"));
  }, timeoutMs);
  const timeoutError = (cause: unknown): Error =>
    new Error(
      `HUI did not answer within ${Math.max(1, Math.round(timeoutMs / 1000))} s. Check the connection and try again.`,
      { cause },
    );
  try {
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: { ...CLIENT_HEADERS, ...JSON_HEADERS },
        body,
        keepalive: true,
        cache: "no-store",
        signal: deadline.signal,
      });
    } catch (error) {
      if (deadline.signal.aborted) throw timeoutError(error);
      throw gatewayRequestError(error, timeoutMs);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch (error) {
      if (!response.ok) throw new GatewayHttpError(response.status, `${url} returned HTTP ${response.status}`);
      if (deadline.signal.aborted) throw timeoutError(error);
      throw error;
    }
    if (!response.ok) {
      const detail = payload as { error?: string } | undefined;
      throw new GatewayHttpError(response.status, detail?.error ?? `${url} returned HTTP ${response.status}`, detail);
    }
    return payload as T;
  } finally {
    clearTimeout(timer);
  }
}

/** A write whose request body is a JSON object, sent with the JSON content type. `responseTimeoutMs` replaces the
 * generic response deadline for a write the gateway cannot answer within it. A keepalive write hands its serialized
 * body straight to `fetch` while it fits the browser's keepalive budget; an oversized body uses the ordinary write. */
function writeJson<T>(url: string, method: "POST" | "PUT", body: unknown, responseTimeoutMs?: number, options?: FactoryAnswerOptions): Promise<T> {
  const serialized = JSON.stringify(body);
  if (options?.keepalive && new TextEncoder().encode(serialized).byteLength <= KEEPALIVE_BODY_LIMIT) {
    return postKeepalive<T>(url, method, serialized, responseTimeoutMs ?? RUNTIME_WRITE_RESPONSE_MS);
  }
  return fetchJson<T>(url, { method, headers: JSON_HEADERS, body: serialized }, undefined, responseTimeoutMs);
}

/** A write an operator's click triggers with nothing to send: no body, so the gateway reads it as the empty one. */
function writeAction<T>(url: string, method: "POST" | "PUT" = "POST", responseTimeoutMs?: number): Promise<T> {
  return fetchJson<T>(url, { method, headers: JSON_HEADERS }, undefined, responseTimeoutMs);
}

/** The whole factory as the Control Room draws it: `revision`, lane summaries, the decision queue, follow-ups, pending drafts, counts. */
export function fetchFactoryState(signal?: AbortSignal): Promise<FactoryStateResponse> {
  return fetchJson<FactoryStateResponse>(`${FACTORY_URL}/state`, undefined, signal);
}

/** Every lane the ledger holds, as the summaries the state snapshot carries. */
export function fetchFactoryLanes(signal?: AbortSignal): Promise<FactoryLaneListResponse> {
  return fetchJson<FactoryLaneListResponse>(`${FACTORY_URL}/lanes`, undefined, signal);
}

/** One lane in full, with its own cards in queue order and its newest artifacts. */
export function fetchFactoryLane(id: string, signal?: AbortSignal): Promise<FactoryLaneResponse> {
  return fetchJson<FactoryLaneResponse>(laneUrl(id), undefined, signal);
}

/** Starts a lane from a confirmed spec, a Quick Task prompt or a pending draft. The gateway answers once it has cut
 * the checkout and the leader session's runtime is up, so the write carries its own response budget. */
export function createFactoryLane(request: FactoryCreateLaneRequest): Promise<FactoryLaneCreateResponse> {
  return writeJson<FactoryLaneCreateResponse>(`${FACTORY_URL}/lanes`, "POST", request, RUNTIME_WRITE_RESPONSE_MS);
}

/** Closes a lane and cleans up its worktree; without `force` a checkout still holding work answers 409. */
export function closeFactoryLane(id: string, request: FactoryCloseLaneRequest = {}): Promise<FactoryCloseLaneResponse> {
  return writeJson<FactoryCloseLaneResponse>(laneUrl(id, "/close"), "POST", request);
}

/** What the worktree guard refused a close for: the risk codes it named and, when the gateway read one, the checkout
 * inspection that goes with them, so a view can draw readable lines instead of the bare codes. */
export type FactoryCloseWorktreeRisk = {
  risks: readonly string[];
  worktree?: FactoryWorktreeInspection;
};

/**
 * What the worktree guard refused a close for, read off the refused answer: the gateway answers 409 with
 * `{ error, code: "worktree-risk", risks, worktree }` while the lane's checkout still holds uncommitted or unpushed
 * work. Anything else — a refusal of another kind, another status, a plain error, or a body whose `risks` is not a
 * list — is no worktree refusal and answers `undefined`, so only the guard's own refusal offers the forced close. A
 * `worktree` that is not an inspection the dialog can read (an older gateway, a malformed body) is left off, and the
 * refusal keeps its codes.
 */
export function closeWorktreeRisk(error: unknown): FactoryCloseWorktreeRisk | undefined {
  if (!(error instanceof GatewayHttpError) || error.status !== 409) return undefined;
  const body = error.body;
  if (typeof body !== "object" || body === null) return undefined;
  const { code, risks, worktree } = body as { code?: unknown; risks?: unknown; worktree?: unknown };
  if (code !== "worktree-risk" || !Array.isArray(risks)) return undefined;
  const inspection = readWorktreeInspection(worktree);
  return {
    risks: risks.filter((risk): risk is string => typeof risk === "string"),
    ...(inspection !== undefined ? { worktree: inspection } : {}),
  };
}

/** The checkout inspection a guard refusal carries, read only when the body holds every field the dialog draws. */
function readWorktreeInspection(value: unknown): FactoryWorktreeInspection | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const each = value as Record<string, unknown>;
  if (typeof each.path !== "string" || typeof each.branch !== "string" || typeof each.repository !== "string") return undefined;
  if (typeof each.dirty !== "boolean" || typeof each.unpushedCommits !== "number") return undefined;
  if (!Array.isArray(each.changedFiles) || !Array.isArray(each.risks)) return undefined;
  return {
    path: each.path,
    branch: each.branch,
    repository: each.repository,
    ...(typeof each.missing === "boolean" ? { missing: each.missing } : {}),
    dirty: each.dirty,
    changedFiles: each.changedFiles.filter((file): file is string => typeof file === "string"),
    unpushedCommits: each.unpushedCommits,
    risks: each.risks.filter((risk): risk is string => typeof risk === "string"),
  };
}

/** Pauses a running or waiting lane, keeping its stage run and the card it waits on. */
export function pauseFactoryLane(id: string): Promise<FactoryLaneResponse> {
  return writeAction<FactoryLaneResponse>(laneUrl(id, "/pause"));
}

/** Resumes a paused lane; the gateway refuses a lane that is not paused, and a resumed lane's brief goes into the
 * leader's conversation through a delivery that may wait for its session to boot, so the write carries its own
 * response budget. */
export function resumeFactoryLane(id: string): Promise<FactoryLaneResponse> {
  return writeAction<FactoryLaneResponse>(laneUrl(id, "/resume"), "POST", RUNTIME_WRITE_RESPONSE_MS);
}

/** Sends one prompt into the lane leader's conversation. Steering writes no lane state; `queued` is true when the
 * leader was mid-turn and the text waits behind its run. Delivering to a leader whose session is cold waits for its
 * boot on the gateway's side, so the write carries its own response budget. */
export function steerFactoryLane(id: string, request: FactorySteerLaneRequest): Promise<FactoryLaneSteerResponse> {
  return writeJson<FactoryLaneSteerResponse>(laneUrl(id, "/steer"), "POST", request, RUNTIME_WRITE_RESPONSE_MS);
}

/** Pauses the lane when it is at work and answers the navigation target that opens one of its conversations: its
 * leader's, or the worker session `request.sessionId` names. */
export function takeoverFactoryLane(id: string, request: FactoryLaneTakeoverRequest = {}): Promise<FactoryLaneTakeoverResponse> {
  return writeJson<FactoryLaneTakeoverResponse>(laneUrl(id, "/takeover"), "POST", request);
}

/** The worker sessions the lane still has at work, as the takeover controls beside its leader name them. */
export function fetchFactoryLaneWorkers(id: string, signal?: AbortSignal): Promise<FactoryLaneWorkersResponse> {
  return fetchJson<FactoryLaneWorkersResponse>(laneUrl(id, "/workers"), undefined, signal);
}

/** The Decision Inbox: every card the ledger holds, open ones first in the queue's own order. */
export function fetchFactoryDecisions(signal?: AbortSignal): Promise<FactoryDecisionListResponse> {
  return fetchJson<FactoryDecisionListResponse>(`${FACTORY_URL}/decisions`, undefined, signal);
}

/** Answers one card with its structured questionnaire `answers` (or a legacy `optionId`/`text`); the `requestId`
 * makes a resend of the same answer idempotent at the gateway. A card the lane was waiting on also delivers the next
 * brief into the leader's conversation, which may wait for its session to boot, so the write carries its own
 * response budget. `keepalive` sends a teardown write straight to `fetch` while its body fits the keepalive budget,
 * with no build preflight to wait for. */
export function answerFactoryDecision(id: string, request: FactoryAnswerDecisionRequest, options?: FactoryAnswerOptions): Promise<FactoryAnswerDecisionResponse> {
  return writeJson<FactoryAnswerDecisionResponse>(`${FACTORY_URL}/decisions/${encodeURIComponent(id)}/answer`, "POST", request, RUNTIME_WRITE_RESPONSE_MS, options);
}

/** Compiles one session's transcript into a draft spec with HUI's utility model; nothing starts and nothing is stored.
 * The utility model has 45 s on the gateway's side, so the write carries its own response budget. */
export function compileFactoryDraftSpec(request: FactoryDraftSpecRequest): Promise<FactoryDraftSpecResponse> {
  return writeJson<FactoryDraftSpecResponse>(`${FACTORY_URL}/draft-spec`, "POST", request, RUNTIME_WRITE_RESPONSE_MS);
}

/** One pending draft for the confirmation dialog; reading it claims and dismisses nothing. */
export function fetchFactoryDraft(id: string, signal?: AbortSignal): Promise<FactoryDraftResponse> {
  return fetchJson<FactoryDraftResponse>(`${FACTORY_URL}/drafts/${encodeURIComponent(id)}`, undefined, signal);
}

/** Drops one pending draft the operator does not want; an already claimed draft answers 409. */
export function dismissFactoryDraft(id: string): Promise<FactoryDraftResponse> {
  return writeJson<FactoryDraftResponse>(`${FACTORY_URL}/drafts/${encodeURIComponent(id)}/dismiss`, "POST", {});
}

/** The follow-ups every visible lane raised, the leader's promoted ones first; `group` narrows the list. */
export function fetchFactoryFollowups(group?: string, signal?: AbortSignal): Promise<FactoryFollowupListResponse> {
  const query = group?.trim() ? `?${new URLSearchParams({ group: group.trim() })}` : "";
  return fetchJson<FactoryFollowupListResponse>(`${FACTORY_URL}/followups${query}`, undefined, signal);
}

/** The Factory's outcome aggregate over the lanes the ledger retains; `group` narrows it to one session group. */
export function fetchFactoryOutcomes(group?: string, signal?: AbortSignal): Promise<FactoryOutcomesResponse> {
  const query = group?.trim() ? `?${new URLSearchParams({ group: group.trim() })}` : "";
  return fetchJson<FactoryOutcomesResponse>(`${FACTORY_URL}/outcomes${query}`, undefined, signal);
}

/** Settles one follow-up as promoted; promoting an already promoted one answers the recorded promotion. */
export function promoteFactoryFollowup(id: string): Promise<FactoryFollowupResponse> {
  return writeJson<FactoryFollowupResponse>(followupUrl(id, "/promote"), "POST", {});
}

/** Drops one follow-up the operator does not want; a promoted one answers 409. */
export function dismissFactoryFollowup(id: string): Promise<FactoryFollowupResponse> {
  return writeJson<FactoryFollowupResponse>(followupUrl(id, "/dismiss"), "POST", {});
}

/** Hands one follow-up to an existing lane, or starts a new lane from it when the request names none; starting one
 * is the same slow start `createFactoryLane` is, so the write carries the same response budget. */
export function assignFactoryFollowup(id: string, request: FactoryAssignFollowupRequest = {}): Promise<FactoryFollowupAssignResponse> {
  return writeJson<FactoryFollowupAssignResponse>(followupUrl(id, "/assign"), "POST", request, RUNTIME_WRITE_RESPONSE_MS);
}

/** The pipelines the factory resolves, lowest precedence first; `cwd` adds a repository's own and `group` checks its binding. */
export function fetchFactoryPipelines(
  query: { cwd?: string; group?: string } = {},
  signal?: AbortSignal,
): Promise<FactoryPipelineListResponse> {
  const params = new URLSearchParams();
  if (query.cwd) params.set("cwd", query.cwd);
  if (query.group) params.set("group", query.group);
  const search = params.toString();
  return fetchJson<FactoryPipelineListResponse>(`${FACTORY_URL}/pipelines${search ? `?${search}` : ""}`, undefined, signal);
}

/** The configured worker pools; a missing workers file answers the implicit `default` pool. */
export function fetchFactoryWorkerPools(signal?: AbortSignal): Promise<FactoryWorkerPoolListResponse> {
  return fetchJson<FactoryWorkerPoolListResponse>(`${FACTORY_URL}/worker-pools`, undefined, signal);
}

/** Replaces the pools in `workers.yaml`; the gateway validates strictly and answers the normalized list. */
export function saveFactoryWorkerPools(request: FactoryWorkerPoolsUpdateRequest): Promise<FactoryWorkerPoolListResponse> {
  return writeJson<FactoryWorkerPoolListResponse>(`${FACTORY_URL}/worker-pools`, "PUT", request);
}

/** Picks the worker one lane would run on, with the reason and the candidates it weighed. */
export function selectFactoryWorker(request: FactorySelectWorkerRequest = {}): Promise<FactoryWorkerSelection> {
  return writeJson<FactoryWorkerSelection>(`${FACTORY_URL}/worker-pools/select`, "POST", request);
}

/** Ensures General Chief's conversation exists and answers it with the bounded digest it reads. No body is sent, and
 * the gateway waits for that conversation's runtime to boot, so the write carries its own response budget. */
export function ensureFactoryChief(): Promise<FactoryChiefResponse> {
  return writeAction<FactoryChiefResponse>(`${FACTORY_URL}/chief`, "POST", RUNTIME_WRITE_RESPONSE_MS);
}

/** Agent Crew telemetry: one row per live subagent across the lanes still in hand. */
export function fetchFactoryCrew(signal?: AbortSignal): Promise<FactoryCrewResponse> {
  return fetchJson<FactoryCrewResponse>(`${FACTORY_URL}/crew`, undefined, signal);
}

/** One repository's distilled memory file; `:repo` takes a memory key, an `owner/name` or a directory path. */
export function fetchFactoryMemory(repo: string, signal?: AbortSignal): Promise<FactoryProjectMemoryResponse> {
  return fetchJson<FactoryProjectMemoryResponse>(`${FACTORY_URL}/memory/${encodeURIComponent(repo)}`, undefined, signal);
}
