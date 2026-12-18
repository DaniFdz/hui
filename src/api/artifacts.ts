/**
 * Browser client for a conversation's live artifacts: listing full artifact payloads (including HTML, Mermaid and
 * Markdown bodies) and letting the operator remove an artifact from the Artifacts Work view.
 */
import type { Artifact, ArtifactsResponse } from "./schema/artifacts.ts";
import { fetchJson } from "./request.ts";

export type { Artifact, ArtifactKind, ArtifactMedia, ArtifactMediaKind, ArtifactSummary } from "./schema/artifacts.ts";

function artifactsUrl(sessionId: string, artifactId?: string): string {
  const base = `/__hui/sessions/${encodeURIComponent(sessionId)}/artifacts`;
  return artifactId === undefined ? base : `${base}/${encodeURIComponent(artifactId)}`;
}

export async function fetchArtifacts(sessionId: string, signal?: AbortSignal): Promise<Artifact[]> {
  const { artifacts } = await fetchJson<ArtifactsResponse>(artifactsUrl(sessionId), signal ? { signal } : undefined);
  return Array.isArray(artifacts) ? artifacts : [];
}

export async function deleteArtifact(sessionId: string, artifactId: string): Promise<Artifact[]> {
  const { artifacts } = await fetchJson<ArtifactsResponse>(artifactsUrl(sessionId, artifactId), { method: "DELETE" });
  return Array.isArray(artifacts) ? artifacts : [];
}
