/**
 * Browser client for the gateway's "needs you" counts (`GET /__hui/attention`): the numbers each rail of the shell
 * draws — the Dashboard total, the Agents sessions, the Bots and the Factory. The gateway computes them from the
 * status board, the live sessions and the Factory ledger; this module only reads them.
 */
import type { AttentionResponse } from "./schema/attention.ts";
import { fetchJson } from "./request.ts";

export type { AttentionCounts, AttentionResponse } from "./schema/attention.ts";

const ATTENTION_URL = "/__hui/attention";

/** The counts as the gateway computes them right now. A caller's own `AbortSignal` cancels the read. */
export function fetchAttention(signal?: AbortSignal): Promise<AttentionResponse> {
  return fetchJson<AttentionResponse>(ATTENTION_URL, undefined, signal);
}
