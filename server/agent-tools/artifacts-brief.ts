/**
 * The `## Artifacts` prompt section a conversation carries on each request while it has artifacts: the ones its
 * Artifacts panel shows the operator, with how fresh each stands, and the rule to keep them current.
 *
 * Pure on purpose, like the coordination brief. It is composed from the store's own summaries and says them in bounded
 * text, so it can be proven without a gateway, a store or a model: a conversation whose transcript was compacted away
 * still knows what it published and how stale each artifact is. It relies on two things the store already does: the
 * summaries arrive newest-updated first (it lists them that way), and each line cuts its id to 64 characters, its title
 * to 80 and its summary to 160, so no single artifact can crowd the rest out of the section.
 *
 * Freshness is spelled in coarse words rather than a minute count, so an unchanged panel renders the same text until an
 * artifact is upserted or its freshness word reaches the next boundary — at most five boundary changes per artifact per
 * day (5 minutes, 30 minutes, 1 hour, 6 hours and a day) — and the Durable harness appends a system entry only when
 * the text actually changes.
 */
import type { ArtifactSummary } from "../api/artifacts.ts";

/** The section never grows past this: a conversation with many artifacts lists the newest and names the rest. */
export const ARTIFACTS_BRIEF_LIMIT = 2_048;

const INTRO = [
  "The operator follows this session from this conversation's Artifacts panel without reading its transcript; these are the live artifacts it shows.",
  "Keep them current with the `artifact` tool (`action: \"upsert\"` and the same `id`) whenever what one shows changes, and refresh a stale one before you reply; `action: \"remove\"` drops one that no longer applies.",
];

const oneLine = (text: string, maximum: number): string => {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length <= maximum ? line : `${line.slice(0, maximum - 1).trimEnd()}…`;
};

/** How fresh an artifact stands, in coarse words: a minute count would change the section on every request. */
function freshness(ageMs: number): string {
  if (!Number.isFinite(ageMs) || ageMs < 0) return "updated just now";
  if (ageMs < 5 * 60_000) return "updated just now";
  if (ageMs < 30 * 60_000) return "updated minutes ago";
  if (ageMs < 60 * 60_000) return "updated over 30 minutes ago";
  if (ageMs < 6 * 60 * 60_000) return "updated over an hour ago";
  if (ageMs < 24 * 60 * 60_000) return "updated over 6 hours ago";
  return "updated over a day ago";
}

/** One artifact's line: what it is, its version, how fresh it stands and what it shows. */
function artifactLine(artifact: ArtifactSummary, now: Date): string {
  const age = now.getTime() - Date.parse(artifact.updatedAt);
  const id = oneLine(artifact.id, 64);
  const head = `- \`${id}\` (${artifact.kind}, v${artifact.version}, ${freshness(age)}): ${oneLine(artifact.title, 80)}`;
  const summary = artifact.summary ? oneLine(artifact.summary, 160) : "";
  return summary ? `${head} — ${summary}` : head;
}

/**
 * The section, or undefined when the conversation has published no artifacts. Whole artifact lines are dropped from the
 * end once the text would pass the limit, and the tail says how many the panel still holds. The cap holds even when
 * every line is dropped and the intro alone outgrows it: the text is then cut, never returned over the limit.
 */
export function artifactsBriefSection(summaries: readonly ArtifactSummary[], now: Date): string | undefined {
  if (!summaries.length) return undefined;
  const lines = summaries.map((artifact) => artifactLine(artifact, now));
  const assemble = (kept: number): string => {
    const dropped = lines.length - kept;
    const body = ["## Artifacts", ...INTRO, ...lines.slice(0, kept)];
    if (dropped > 0) body.push(`- and ${dropped} more in the panel: \`artifact\` with \`action: "list"\` reads them.`);
    return body.join("\n");
  };
  let kept = lines.length;
  while (kept > 0 && assemble(kept).length > ARTIFACTS_BRIEF_LIMIT) kept -= 1;
  const text = assemble(kept);
  return text.length <= ARTIFACTS_BRIEF_LIMIT ? text : `${text.slice(0, ARTIFACTS_BRIEF_LIMIT - 1)}…`;
}
