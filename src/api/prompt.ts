/** Browser client for the composer's rewrite: the draft the operator is still writing goes to the gateway's utility
 * model, which answers a deepened draft for the composer's own editor. The prompt stays a draft — nothing here sends a
 * turn — and the model, its credential and the session's context all belong to the gateway. */
import type { PromptImproveRequest, PromptImproveResponse } from "./schema/prompt.ts";
import { fetchJson } from "./request.ts";

export type { PromptImproveRequest, PromptImproveResponse } from "./schema/prompt.ts";

const API = "/__hui/prompt/improve";
/** The gateway gives the utility model 30 s; the browser waits a little longer for its answer. */
const IMPROVE_TIMEOUT_MS = 35_000;

/**
 * Rewrites one draft. `signal` withdraws the request, which is how a session switch or an unmounted composer applies
 * nothing; the deadline is this client's own, longer than the gateway's ceiling so the gateway's answer wins that race.
 */
export function improvePrompt(
  request: PromptImproveRequest,
  options: { signal?: AbortSignal } = {},
): Promise<PromptImproveResponse> {
  const deadline = AbortSignal.timeout(IMPROVE_TIMEOUT_MS);
  return fetchJson<PromptImproveResponse>(API, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  }, options.signal ? AbortSignal.any([options.signal, deadline]) : deadline, IMPROVE_TIMEOUT_MS);
}
