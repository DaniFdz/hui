/**
 * Browser client for the gateway's "needs you" surface: the per-rail counts (`GET /__hui/attention`) and the live
 * needs-input event stream (`GET /__hui/attention/events`) the shell's popover shows. The gateway owns what each event
 * means; this module parses what it receives and reconnects like the other live streams.
 */
import type { AttentionEvent, AttentionResponse } from "./schema/attention.ts";
import { CLIENT_HEADERS, fetchEventStream, fetchJson, trackedFetch } from "./request.ts";
import { readEventStream } from "./sessions.ts";
import { reconnectDelay } from "../lib/event-stream.ts";

export type { AttentionCounts, AttentionEvent, AttentionResponse } from "./schema/attention.ts";

const ATTENTION_URL = "/__hui/attention";
const ATTENTION_EVENTS_URL = "/__hui/attention/events";

/** The counts as the gateway computes them right now. A caller's own `AbortSignal` cancels the read. */
export function fetchAttention(signal?: AbortSignal): Promise<AttentionResponse> {
  return fetchJson<AttentionResponse>(ATTENTION_URL, undefined, signal);
}

/** One event from the stream, or nothing for a malformed payload the popover should drop. */
export function parseAttentionEvent(value: unknown): AttentionEvent | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const section = row["section"];
  if (section !== "agents" && section !== "bots" && section !== "factory") return undefined;
  if (typeof row["seq"] !== "number" || typeof row["at"] !== "string") return undefined;
  if (typeof row["title"] !== "string" || typeof row["subtitle"] !== "string" || typeof row["path"] !== "string") return undefined;
  if (row["message"] !== undefined && typeof row["message"] !== "string") return undefined;
  return {
    seq: row["seq"], at: row["at"], section, title: row["title"], subtitle: row["subtitle"], path: row["path"],
    ...(row["message"] !== undefined ? { message: row["message"] } : {}),
  };
}

function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** Streams each needs-input event the gateway raises while this page is connected. A dropped stream reconnects with
 * the shared backoff and only receives what happens after it reconnects; nothing old is ever replayed. */
export function subscribeAttentionEvents(onEvent: (event: AttentionEvent) => void, fetcher: typeof fetch = trackedFetch): () => void {
  const abort = new AbortController();
  void (async () => {
    let attempt = 0;
    while (!abort.signal.aborted) {
      await connectAttentionOnce(onEvent, abort.signal, fetcher, () => { attempt = 0; });
      if (abort.signal.aborted) return;
      attempt += 1;
      await waitFor(reconnectDelay(attempt), abort.signal);
    }
  })();
  return () => abort.abort();
}

async function connectAttentionOnce(
  onEvent: (event: AttentionEvent) => void,
  signal: AbortSignal,
  fetcher: typeof fetch,
  onLive: () => void,
): Promise<void> {
  let response: Response;
  try {
    response = await fetchEventStream(fetcher, ATTENTION_EVENTS_URL, {
      headers: { ...CLIENT_HEADERS, accept: "text/event-stream" },
      cache: "no-store",
      signal,
    });
  } catch {
    return;
  }
  if (!response.ok || !response.body) return;
  let live = false;
  try {
    await readEventStream(response.body, (frame) => {
      const event = parseAttentionEvent(frame.payload);
      if (!event) return;
      if (!live) {
        live = true;
        onLive();
      }
      onEvent(event);
    });
  } catch {
    // A dropped stream reconnects; the missing events are covered by the rail counts.
  }
}
