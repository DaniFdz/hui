/**
 * Shared browser-side cache of per-conversation artifact summaries and full artifact payloads, plus the reveal/open
 * handoff between chat (`<hui-artifact-ref>`, `<hui-artifact-inline>`) and the Work pane (`<hui-artifacts-view>`).
 *
 * Summaries arrive on `SessionSnapshot` frames (including split chat panes); full payloads are fetched once per
 * version signature and shared across the Artifacts Work view and every inline live preview card in the chat.
 */
import { fetchArtifacts } from "../api/artifacts.ts";
import type { Artifact, ArtifactSummary } from "../api/schema/artifacts.ts";
import { artifactSignature } from "./artifacts.ts";

/** Dispatched (bubbling, composed) by an `artifact:<id>` chip or an inline preview's footer link; `hui-app.ts` opens
 * the conversation's Artifacts Work view and reveals that artifact. */
export const OPEN_ARTIFACT_EVENT = "hui-open-artifact";

export type OpenArtifactDetail = {
  sessionId: string;
  artifactId?: string;
};

type SummaryEntry = {
  items: readonly ArtifactSummary[];
  signature: string;
};

type FullEntry = {
  items: readonly Artifact[];
  signature: string;
};

const summariesBySession = new Map<string, SummaryEntry>();
const fullBySession = new Map<string, FullEntry>();
const inFlight = new Map<string, { signature: string; promise: Promise<readonly Artifact[]> }>();
const listeners = new Set<(sessionId: string) => void>();

const pendingReveal = new Map<string, string>();
const revealListeners = new Set<(sessionId: string, artifactId: string) => void>();

export function sessionArtifactSummaries(sessionId: string): readonly ArtifactSummary[] {
  return summariesBySession.get(sessionId)?.items ?? [];
}

export function sessionArtifactSummary(sessionId: string, artifactId: string): ArtifactSummary | undefined {
  return summariesBySession.get(sessionId)?.items.find((item) => item.id === artifactId);
}

export function sessionArtifactSignature(sessionId: string): string {
  return summariesBySession.get(sessionId)?.signature ?? "";
}

export function sessionArtifactCount(sessionId: string): number {
  return summariesBySession.get(sessionId)?.items.length ?? 0;
}

export function cachedSessionArtifacts(sessionId: string): readonly Artifact[] | undefined {
  return fullBySession.get(sessionId)?.items;
}

export function cachedSessionArtifact(sessionId: string, artifactId: string): Artifact | undefined {
  return fullBySession.get(sessionId)?.items.find((item) => item.id === artifactId);
}

/** Records the latest summaries for `sessionId` and notifies listeners only when the signature actually changed. */
export function recordArtifactSummaries(sessionId: string, items: readonly ArtifactSummary[] | undefined): void {
  if (!sessionId) return;
  const normalized = items ? [...items] : [];
  const signature = artifactSignature(normalized);
  const previous = summariesBySession.get(sessionId);
  if (previous && previous.signature === signature) return;
  if (normalized.length) summariesBySession.set(sessionId, { items: normalized, signature });
  else {
    summariesBySession.delete(sessionId);
    fullBySession.set(sessionId, { items: [], signature: "" });
  }
  for (const listener of listeners) listener(sessionId);
}

/** Stores full artifact payloads (e.g. after a fetch or delete) and keeps summaries in sync. */
export function setCachedSessionArtifacts(sessionId: string, items: readonly Artifact[]): void {
  if (!sessionId) return;
  const copy = [...items];
  const summaries: ArtifactSummary[] = copy.map(({ content: _content, ...summary }) => summary);
  const signature = artifactSignature(summaries);
  fullBySession.set(sessionId, { items: copy, signature });
  const prevSummary = summariesBySession.get(sessionId);
  if (!prevSummary || prevSummary.signature !== signature) {
    if (summaries.length) summariesBySession.set(sessionId, { items: summaries, signature });
    else summariesBySession.delete(sessionId);
  }
  for (const listener of listeners) listener(sessionId);
}

/**
 * Loads full artifacts for `sessionId`, deduplicating concurrent requests for the same version signature across the
 * Artifacts side panel and any inline live preview cards in the chat.
 */
export async function loadSessionArtifacts(
  sessionId: string,
  options: { force?: boolean; fetcher?: typeof fetchArtifacts } = {},
): Promise<readonly Artifact[]> {
  if (!sessionId) return [];
  const expectedSig = sessionArtifactSignature(sessionId);
  const cached = fullBySession.get(sessionId);
  if (!options.force && cached && cached.signature === expectedSig) return cached.items;

  const running = inFlight.get(sessionId);
  if (!options.force && running && running.signature === expectedSig) return running.promise;

  const fetcher = options.fetcher ?? fetchArtifacts;
  const promise = fetcher(sessionId).then((items) => {
    setCachedSessionArtifacts(sessionId, items);
    return items;
  }).finally(() => {
    if (inFlight.get(sessionId)?.promise === promise) inFlight.delete(sessionId);
  });
  inFlight.set(sessionId, { signature: expectedSig, promise });
  return promise;
}

export function onSessionArtifacts(listener: (sessionId: string) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Asks `sessionId`'s Artifacts Work view to scroll to and highlight `artifactId`. */
export function requestArtifactReveal(sessionId: string, artifactId: string): void {
  if (!sessionId || !artifactId) return;
  pendingReveal.set(sessionId, artifactId);
  for (const listener of revealListeners) listener(sessionId, artifactId);
}

export function consumeArtifactReveal(sessionId: string): string | undefined {
  const id = pendingReveal.get(sessionId);
  if (id !== undefined) pendingReveal.delete(sessionId);
  return id;
}

export function onArtifactReveal(listener: (sessionId: string, artifactId: string) => void): () => void {
  revealListeners.add(listener);
  return () => revealListeners.delete(listener);
}

/** Test helper. */
export function clearArtifactSummaries(): void {
  summariesBySession.clear();
  fullBySession.clear();
  inFlight.clear();
  pendingReveal.clear();
}
