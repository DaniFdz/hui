/**
 * Mirrors a lane's recorded artifacts into its Lane Leader conversation's ArtifactStore: the one pure mapping from a
 * ledger `FactoryArtifact` to the `artifact` tool's `upsert` params (`leaderArtifactParams`), and the subscription
 * that applies it (`subscribeFactoryArtifactMirror`). A pull request becomes a `pr` artifact, a preview link a `link`,
 * a screenshot a staged `media` (reusing the `/__hui/media/…` item the ledger record already carries, or staging the
 * local file when the record has no staged URL), and the written kinds (`plan`, `diff`, `test-report`, `review`,
 * `note`) a `markdown` artifact. The id carries the `factory-` prefix, which the artifact tool reserves for the mirror:
 * an agent's `artifact` upsert or remove on a `factory-` id is refused, so a mirrored record and a conversation's
 * own ids never collide.
 *
 * The mapper is pure and never throws: an artifact it cannot map (an unmirrorable id, no label, a non-http link, a
 * body past the store's byte limit) answers `undefined` and the ledger record simply stays unmirrored. The bounds it
 * applies are the store's own (`ARTIFACT_LIMITS`) and measured as the store measures them — UTF-16 length for a title
 * or summary — so what it returns is what `ArtifactStore.upsert` accepts.
 *
 * The mirror is best-effort by construction: it runs after the ledger write has committed, one artifact at a time, and
 * `FactoryStore` stays the source of truth, so a mirror that is switched off, refused by the conversation's artifact
 * cap or duplicate rules, or fails to stage a file leaves the ledger untouched.
 */
import { ARTIFACT_LIMITS } from "../agent-tools/artifacts.ts";
import { isPresentedMediaUrl } from "../agent-tools/presented-media.ts";
import type { FactoryArtifact } from "./state-machine.ts";
import type { FactoryStore } from "./store.ts";

/** The id prefix a mirrored artifact carries: `factory-<ledger artifact id>`. */
export const LEADER_ARTIFACT_ID_PREFIX = "factory-";

/** The bounds a mirrored artifact respects, taken from the ArtifactStore that will store it. */
export const LEADER_ARTIFACT_BOUNDS = {
  id: ARTIFACT_LIMITS.id,
  title: ARTIFACT_LIMITS.title,
  summary: ARTIFACT_LIMITS.summary,
  url: ARTIFACT_LIMITS.url,
  markdownBytes: ARTIFACT_LIMITS.markdownBytes,
} as const;

/** The ArtifactStore's own id rule: a mirrored id outside it is never returned. */
const LEADER_ARTIFACT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

const trimmed = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);

/** `value` cut to at most `max` UTF-16 code units — the unit `ArtifactStore` measures a title or summary in, so a
 * clipped value always fits the store's limit — without splitting an astral character in half. */
function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  let end = max;
  const last = value.charCodeAt(end - 1);
  const next = value.charCodeAt(end);
  // A high surrogate on the cut with its low surrogate just past it: drop the pair rather than half of it.
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end -= 1;
  return value.slice(0, end).trim();
}

/** `value` when it is a usable http(s) URL, else undefined: an artifact's `link`/`pr` needs a real web address. */
function httpUrl(value: unknown): string | undefined {
  const raw = trimmed(value);
  if (raw === undefined || raw.length > LEADER_ARTIFACT_BOUNDS.url) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }
  return parsed.protocol === "http:" || parsed.protocol === "https:" ? raw : undefined;
}

/** Markdown content for a recorded artifact's `content`: trimmed, and fenced in `language` when one is given. A
 * fence longer than any backtick run already inside the body keeps the block intact. */
function markdownBody(content: unknown, language?: string): string | undefined {
  const body = trimmed(content);
  if (body === undefined) return undefined;
  if (language === undefined) {
    return Buffer.byteLength(body, "utf8") > LEADER_ARTIFACT_BOUNDS.markdownBytes ? undefined : body;
  }
  const longestRun = Math.max(0, ...[...body.matchAll(/`+/gu)].map((match) => match[0].length));
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  const fenced = `${fence}${language}\n${body}\n${fence}`;
  return Buffer.byteLength(fenced, "utf8") > LEADER_ARTIFACT_BOUNDS.markdownBytes ? undefined : fenced;
}

/**
 * The `ArtifactStore.upsert` params that mirror one recorded Factory artifact into its leader conversation, or
 * undefined when the artifact cannot be mirrored: an id that would break the store's slug rule, no label to title
 * it with, an http(s) link it lacks, no local file and no staged URL for a screenshot, or a body past the store's
 * markdown limit.
 */
export function leaderArtifactParams(artifact: FactoryArtifact): Record<string, unknown> | undefined {
  const ledgerId = trimmed(artifact.id);
  if (ledgerId === undefined) return undefined;
  const id = `${LEADER_ARTIFACT_ID_PREFIX}${ledgerId}`;
  if (id.length > LEADER_ARTIFACT_BOUNDS.id || !LEADER_ARTIFACT_ID.test(id)) return undefined;
  const label = trimmed(artifact.label);
  const title = label === undefined ? "" : clip(label, LEADER_ARTIFACT_BOUNDS.title);
  if (title === "") return undefined;
  const stageId = trimmed(artifact.stageId);
  const summary = clip(`${artifact.kind}${stageId === undefined ? "" : ` · ${stageId}`}`, LEADER_ARTIFACT_BOUNDS.summary);
  const base = { id, title, summary };

  switch (artifact.kind) {
    case "pr": {
      const url = httpUrl(artifact.href);
      return url === undefined ? undefined : { ...base, kind: "pr", url };
    }
    case "preview": {
      const url = httpUrl(artifact.href);
      return url === undefined ? undefined : { ...base, kind: "link", url };
    }
    case "screenshot": {
      const path = trimmed(artifact.path);
      const href = trimmed(artifact.href);
      // A screenshot the ledger already staged carries its presented-media URL: the conversation reuses that one copy
      // rather than staging another, and keeps the path only as a fallback for a URL its store cannot resolve.
      if (href !== undefined && isPresentedMediaUrl(href)) {
        return { ...base, kind: "media", url: href, ...(path !== undefined ? { path } : {}) };
      }
      return path === undefined ? undefined : { ...base, kind: "media", path };
    }
    case "diff": {
      const content = markdownBody(artifact.content, "diff");
      return content === undefined ? undefined : { ...base, kind: "markdown", content };
    }
    case "plan":
    case "test-report":
    case "review":
    case "note": {
      const content = markdownBody(artifact.content);
      return content === undefined ? undefined : { ...base, kind: "markdown", content };
    }
    default:
      return undefined;
  }
}

/** What the mirror needs: the ledger store it follows, the leader conversation's artifact `upsert`, and whether
 * mirroring is switched on (`Settings → Labs → labs.factory`). */
export type FactoryArtifactMirrorDeps = {
  store: FactoryStore;
  /** `ArtifactStore.upsert` of the leader conversation, given the lane leader's own directory. */
  upsert: (sessionId: string, params: Record<string, unknown>, cwd: string) => Promise<unknown>;
  enabled: () => Promise<boolean>;
};

/**
 * Mirror every artifact a lane records into its Lane Leader conversation's ArtifactStore, and return the function
 * that stops it. Each `artifact.recorded` event that the ledger committed (so the write is already on disk) is
 * mapped by `leaderArtifactParams` and filed under `factory-<artifact id>` in the recorded lane's leader
 * conversation — the one `lane.leaderSessionId` names, which `createLeader` created in `lane.cwd`, so the params
 * and the conversation's directory agree about where a screenshot's file sits.
 *
 * The mirror is best-effort and never touches the ledger: an artifact it cannot map, a lane with no leader
 * conversation yet (only records made after `leaderSessionId` is set mirror), a settings read that fails, an id the
 * store refuses (a duplicate URL or file, the conversation's 30-artifact cap), a staged URL the store cannot resolve
 * or a file it cannot stage all just leave that record unmirrored.
 */
export function subscribeFactoryArtifactMirror(deps: FactoryArtifactMirrorDeps): () => void {
  return deps.store.subscribe((update) => {
    for (const event of update.events) {
      if (event.type !== "artifact.recorded") continue;
      const artifact = update.state.artifacts.find((each) => each.id === event.artifactId && each.laneId === event.laneId);
      if (artifact === undefined) continue;
      const lane = update.state.lanes.find((each) => each.id === artifact.laneId);
      const leaderSessionId = lane?.leaderSessionId;
      if (lane === undefined || leaderSessionId === undefined) continue;
      const params = leaderArtifactParams(artifact);
      if (params === undefined) continue;
      // The leader session's own directory, not the lane's worktree: `createLeader` opens the conversation in
      // `lane.cwd`, so a staged screenshot's `media.path` is read against the directory the conversation has.
      const cwd = lane.cwd;
      void deps.enabled()
        .then((on) => (on ? deps.upsert(leaderSessionId, params, cwd) : undefined))
        .catch(() => undefined);
    }
  });
}
