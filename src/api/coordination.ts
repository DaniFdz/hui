/**
 * Browser client for the gateway's shared status board: one snapshot of every group's sessions and every decision
 * waiting on the operator, and the two writes the board takes — answer one ask, or put one aside.
 *
 * The gateway owns the board (`server/coordination/`), so a read here is only ever a read: the shape it returns is the
 * generated `schema/coordination.ts`, and this module adds no interpretation of its own. A caller's own `AbortSignal`
 * cancels the read; without one the request keeps the standard response deadline.
 */
import type { AskAnswerRequest, AskAnswerResponse, CoordinationSnapshot } from "./schema/coordination.ts";
import { fetchJson } from "./request.ts";

export type {
  AskAnswerRequest, AskAnswerResponse, AskEvidence, AskKind, AskListResponse, AskOption, AskState,
  CoordinationCounts, CoordinationSessionRow, CoordinationSessionState, CoordinationSnapshot, DurableAsk,
  GroupCoordinationSummary, RequirementRevision,
} from "./schema/coordination.ts";

const COORDINATION_URL = "/__hui/coordination";
const ASKS_URL = "/__hui/asks";

/** The whole board: `revision`, every group's rows and revisions, every ask, and the counts. */
export function fetchCoordination(signal?: AbortSignal): Promise<CoordinationSnapshot> {
  return fetchJson<CoordinationSnapshot>(COORDINATION_URL, undefined, signal);
}

/** Answers one ask. The `requestId` makes a resend of the same decision idempotent at the gateway. */
export function answerAsk(id: string, body: AskAnswerRequest): Promise<AskAnswerResponse> {
  return fetchJson<AskAnswerResponse>(`${ASKS_URL}/${encodeURIComponent(id)}/answer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Takes one ask off the board; dismissing it twice answers the same outcome. */
export function dismissAsk(id: string): Promise<AskAnswerResponse> {
  return fetchJson<AskAnswerResponse>(`${ASKS_URL}/${encodeURIComponent(id)}/dismiss`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
}
