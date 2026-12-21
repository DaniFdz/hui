/**
 * Live per-conversation artifacts published and updated by agents through the `artifact` tool.
 *
 * Each artifact has a caller-chosen stable slug `id` (such as `pr`, `architecture`, `poc` or `preview`), so calling
 * `upsert` with the same `id` updates the artifact in place instead of creating stale duplicates. Records persist to
 * `artifacts.json` under HUI's config directory; media files are staged into HUI's presented-media store so the browser
 * never reads local filesystem paths, and HTML artifacts are validated with the same rules as `show_widget`. A media
 * artifact may instead name an item already in that store by its `/__hui/media/<id>/<name>` URL: the store then
 * reuses that one copy rather than staging a second.
 *
 * An upsert accepts only what the acceptance rules allow: an id's kind never changes, a `pr` must be a GitHub pull
 * request URL, a mermaid diagram must name a known diagram type, no second id may repeat a live artifact's URL
 * identity or media SHA-256, `factory-` ids belong to the Factory mirror, and an operator-removed id is tombstoned
 * against recreation (an agent's own removal is not). Records already in `artifacts.json` are grandfathered: they
 * load as they are and only new upserts are validated. A media record keeps its file's SHA-256 so the duplicate
 * check costs no read of its copy.
 *
 * An upsert stages its file, resolves its url, hashes media or validates its html before it merges, and the merge
 * itself reads the conversation's artifacts and writes them back without awaiting, so two upserts that overlap an
 * await both keep their artifact.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import type { Artifact, ArtifactKind, ArtifactMedia, ArtifactSummary } from "../api/artifacts.ts";
import { validateWidget, WIDGET_CODE_MAX_BYTES, WidgetInputError } from "../runtimes/widget-code.mjs";
import {
  artifactUrlIdentity,
  canonicalGitHubPullUrl,
  isReservedArtifactId,
  mermaidDiagramType,
} from "./artifact-rules.ts";
import {
  isPresentedMediaUrl,
  presentedMediaFromUrl,
  presentedMediaSha256,
  PresentedMediaInputError,
  stagePresentedMedia,
  type PresentedMedia,
} from "./presented-media.ts";

export const ARTIFACT_KINDS: readonly ArtifactKind[] = ["pr", "mermaid", "html", "media", "markdown", "link"];

export const ARTIFACT_LIMITS = {
  id: 64,
  title: 120,
  summary: 500,
  url: 2_048,
  mermaidBytes: 64 * 1024,
  markdownBytes: 128 * 1024,
  htmlBytes: WIDGET_CODE_MAX_BYTES,
  perSession: 30,
} as const;

const ARTIFACT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

export class ArtifactInputError extends Error {
  override name = "ArtifactInputError";
}

export class ArtifactNotFoundError extends Error {
  override name = "ArtifactNotFoundError";
}

type StoredFile = {
  version: 1;
  sessions: Record<string, Artifact[]>;
  /** Ids the operator removed from each conversation: tombstones no upsert may recreate. Omitted when empty. */
  removed?: Record<string, string[]>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseId(raw: unknown): string {
  if (typeof raw !== "string") throw new ArtifactInputError("id must be a string slug (e.g. \"pr\", \"architecture\", \"poc\").");
  const value = raw.trim();
  if (!value || value.length > ARTIFACT_LIMITS.id || !ARTIFACT_ID.test(value)) {
    throw new ArtifactInputError("id must start with a letter or digit and use only letters, digits, '.', '_' or '-' (at most 64 characters).");
  }
  return value;
}

function parseKind(raw: unknown): ArtifactKind {
  if (typeof raw !== "string" || !ARTIFACT_KINDS.includes(raw as ArtifactKind)) {
    throw new ArtifactInputError(`kind must be one of: ${ARTIFACT_KINDS.join(", ")}.`);
  }
  return raw as ArtifactKind;
}

function parseTitle(raw: unknown): string {
  if (typeof raw !== "string") throw new ArtifactInputError("title must be text.");
  const value = raw.trim();
  if (!value) throw new ArtifactInputError("title must not be empty.");
  if (value.length > ARTIFACT_LIMITS.title) throw new ArtifactInputError(`title must be at most ${ARTIFACT_LIMITS.title} characters.`);
  return value;
}

function parseSummary(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "string") throw new ArtifactInputError("summary must be text.");
  const value = raw.trim();
  if (value.length > ARTIFACT_LIMITS.summary) throw new ArtifactInputError(`summary must be at most ${ARTIFACT_LIMITS.summary} characters.`);
  return value;
}

function parseUrl(raw: unknown): string {
  if (typeof raw !== "string") throw new ArtifactInputError("url must be a valid http(s) URL.");
  const value = raw.trim();
  if (!value || value.length > ARTIFACT_LIMITS.url) {
    throw new ArtifactInputError(`url must be between 1 and ${ARTIFACT_LIMITS.url} characters.`);
  }
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new ArtifactInputError("url must be a valid http(s) URL."); }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ArtifactInputError("url must use http:// or https://.");
  }
  return parsed.toString();
}

function stripMermaidFence(source: string): string {
  const trimmed = source.trim();
  const match = /^```(?:mermaid)?\s*\r?\n([\s\S]*?)\r?\n```$/iu.exec(trimmed);
  return match ? match[1]!.trim() : trimmed;
}

function parseTextContent(raw: unknown, label: string, maxBytes: number, transform?: (value: string) => string): string {
  if (typeof raw !== "string") throw new ArtifactInputError(`${label} requires a string content.`);
  const value = transform ? transform(raw) : raw.trim();
  if (!value) throw new ArtifactInputError(`${label} content must not be empty.`);
  if (Buffer.byteLength(value, "utf8") > maxBytes) {
    throw new ArtifactInputError(`${label} content must be at most ${Math.round(maxBytes / 1024)} KiB.`);
  }
  return value;
}

function compareArtifacts(a: Artifact, b: Artifact): number {
  return b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id);
}

/** The one refusal a conversation's per-session cap makes: creating an id it does not hold yet while `current`
 * already holds the cap. Updating an id it does hold still works at the cap. */
function assertArtifactRoom(current: readonly Artifact[], existing: Artifact | undefined): void {
  if (!existing && current.length >= ARTIFACT_LIMITS.perSession) {
    throw new ArtifactInputError(`This conversation already has ${ARTIFACT_LIMITS.perSession} artifacts. Update or remove an existing one instead.`);
  }
}

/** Refuses an upsert whose canonical URL another live artifact already shows, naming that artifact's id. */
function assertUrlAvailable(current: readonly Artifact[], id: string, url: string): void {
  const identity = artifactUrlIdentity(url);
  const other = current.find((item) => item.id !== id && item.url !== undefined && artifactUrlIdentity(item.url) === identity);
  if (other) {
    throw new ArtifactInputError(`Artifact "${other.id}" already shows this URL. Update that artifact instead, or remove it first.`);
  }
}

/** Refuses an upsert whose media file another live artifact already holds: the same staged copy or the same SHA-256. */
function assertMediaAvailable(
  current: readonly Artifact[],
  id: string,
  media: ArtifactMedia,
  knownHash: (media: ArtifactMedia) => string | undefined,
): void {
  const other = current.find((item) => {
    if (item.id === id || item.kind !== "media" || item.media === undefined) return false;
    if (item.media.url === media.url) return true;
    if (media.sha256 === undefined) return false;
    return (item.media.sha256 ?? knownHash(item.media)) === media.sha256;
  });
  if (other) {
    throw new ArtifactInputError(`Artifact "${other.id}" already holds this file. Update that artifact instead, or remove it first.`);
  }
}

/** Refuses a mermaid body whose first real line names no diagram type mermaid knows. */
function assertMermaidDiagramType(source: string): void {
  if (mermaidDiagramType(source) !== undefined) return;
  throw new ArtifactInputError("Mermaid content must start with a known diagram type (such as flowchart, sequenceDiagram or classDiagram).");
}

/** The agent's `artifact` tool never writes the Factory mirror's ids; the mirror's own upsert bypasses the tool. */
function assertAgentArtifactId(id: string): void {
  if (isReservedArtifactId(id)) throw new ArtifactInputError("`factory-` ids belong to the Factory mirror; choose another id.");
}

/** The presented-media URL a `media` upsert may carry instead of a local file: it must name a staged item, since
 * that address is the only one the store can reuse without copying. */
function parseMediaUrl(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim() : raw;
  if (!isPresentedMediaUrl(value)) {
    throw new ArtifactInputError("A media artifact's url must be an existing presented-media URL (/__hui/media/<id>/<name>).");
  }
  return value;
}

/** The await a media upsert still owes for the conversation's artifacts as they stand: the presented-media URL it
 * would resolve or the local file it would stage, or undefined when it owes none. A param that needs no awaiting is
 * not work, a media url the conversation already shows is reused without resolving it, and a missing or refused field
 * is left for the merge's own refusal to report. */
type MediaWork = { url?: string; path?: string };

/** What an upsert's awaits produced: the staged or reused media file and its SHA-256, the validated html code, the
 * presented-media URL a pass already failed to resolve so it is not looked up again, and the media URL `sha256`
 * belongs to (so a repeated pass does not read the file again and a changed payload is hashed afresh). */
type UpsertStaged = {
  media?: ArtifactMedia;
  sha256?: string;
  hashedUrl?: string;
  missingUrl?: string;
  html?: { title: string; code: string };
};

function pendingMediaWork(params: Record<string, unknown>, existing: Artifact | undefined, staged: UpsertStaged): MediaWork | undefined {
  if (staged.media !== undefined) return undefined;
  const url = params["url"] !== undefined ? parseMediaUrl(params["url"]) : undefined;
  const rawPath = params["path"];
  const path = typeof rawPath === "string" && rawPath.trim() !== "" ? rawPath.trim() : undefined;
  if (url === undefined) return path === undefined ? undefined : { path };
  // The conversation already shows this staged item: reuse it without asking the store again.
  if (existing?.kind === "media" && existing.media?.url === url) return undefined;
  if (staged.missingUrl !== url) return { url, ...(path !== undefined ? { path } : {}) };
  // The url named nothing in the store: a path beside it still gives the artifact something to show.
  return path === undefined ? undefined : { path };
}

/** The html validation an upsert still owes, or undefined when the body it would validate is already validated. */
function pendingHtmlWork(
  kind: ArtifactKind | undefined,
  params: Record<string, unknown>,
  existing: Artifact | undefined,
  staged: UpsertStaged,
): { title: string; code: string } | undefined {
  if (kind !== "html" || typeof params["content"] !== "string") return undefined;
  const title = params["title"] !== undefined ? parseTitle(params["title"]) : existing?.title;
  if (!title) return undefined;
  if (staged.html?.title === title && staged.html.code === params["content"]) return undefined;
  return { title, code: params["content"] };
}

export function artifactSummary(artifact: Artifact): ArtifactSummary {
  return {
    id: artifact.id,
    kind: artifact.kind,
    title: artifact.title,
    ...(artifact.summary ? { summary: artifact.summary } : {}),
    ...(artifact.url ? { url: artifact.url } : {}),
    ...(artifact.media ? { media: artifact.media } : {}),
    version: artifact.version,
    createdAt: artifact.createdAt,
    updatedAt: artifact.updatedAt,
  };
}

const MEDIA_SHA256 = /^[0-9a-f]{64}$/u;

function sanitizeMedia(raw: unknown): ArtifactMedia | undefined {
  if (!isRecord(raw)) return undefined;
  const { id, name, kind, mimeType, size, url, path, sha256 } = raw;
  if (
    typeof id !== "string" || typeof name !== "string" || typeof mimeType !== "string" ||
    typeof size !== "number" || typeof url !== "string" ||
    !(kind === "image" || kind === "video" || kind === "audio" || kind === "file")
  ) return undefined;
  return {
    id, name, kind, mimeType, size, url,
    ...(typeof path === "string" ? { path } : {}),
    ...(typeof sha256 === "string" && MEDIA_SHA256.test(sha256) ? { sha256 } : {}),
  };
}

function sanitizeArtifact(raw: unknown): Artifact | undefined {
  if (!isRecord(raw)) return undefined;
  const id = typeof raw["id"] === "string" && ARTIFACT_ID.test(raw["id"]) ? raw["id"] : undefined;
  const kind = typeof raw["kind"] === "string" && ARTIFACT_KINDS.includes(raw["kind"] as ArtifactKind) ? raw["kind"] as ArtifactKind : undefined;
  const title = typeof raw["title"] === "string" && raw["title"].trim() ? raw["title"].trim().slice(0, ARTIFACT_LIMITS.title) : undefined;
  const version = typeof raw["version"] === "number" && Number.isInteger(raw["version"]) && raw["version"] > 0 ? raw["version"] : undefined;
  const createdAt = typeof raw["createdAt"] === "string" ? raw["createdAt"] : undefined;
  const updatedAt = typeof raw["updatedAt"] === "string" ? raw["updatedAt"] : undefined;
  if (!id || !kind || !title || !version || !createdAt || !updatedAt) return undefined;
  const summary = typeof raw["summary"] === "string" && raw["summary"].trim() ? raw["summary"].trim().slice(0, ARTIFACT_LIMITS.summary) : undefined;
  const url = typeof raw["url"] === "string" ? raw["url"] : undefined;
  const content = typeof raw["content"] === "string" ? raw["content"] : undefined;
  const media = sanitizeMedia(raw["media"]);
  if ((kind === "pr" || kind === "link") && !url) return undefined;
  if ((kind === "mermaid" || kind === "html" || kind === "markdown") && !content) return undefined;
  if (kind === "media" && !media) return undefined;
  return {
    id, kind, title, version, createdAt, updatedAt,
    ...(summary ? { summary } : {}),
    ...(url ? { url } : {}),
    ...(content ? { content } : {}),
    ...(media ? { media } : {}),
  };
}

export type ArtifactStoreOptions = {
  file?: string;
  onChange?: (sessionId: string) => void;
  now?: () => Date;
  stageMedia?: (cwd: string, paths: readonly string[]) => Promise<PresentedMedia[]>;
  /** The staged item a presented-media URL names, or undefined when the store has no such item. */
  resolveMedia?: (url: string) => Promise<PresentedMedia | undefined>;
  /** The SHA-256 of a media artifact's staged copy, or undefined when the copy cannot be read. */
  hashMedia?: (media: ArtifactMedia) => Promise<string | undefined>;
};

export class ArtifactStore {
  #file: string | undefined;
  #onChange: (sessionId: string) => void;
  #now: () => Date;
  #stageMedia: (cwd: string, paths: readonly string[]) => Promise<PresentedMedia[]>;
  #resolveMedia: (url: string) => Promise<PresentedMedia | undefined>;
  #hashMedia: (media: ArtifactMedia) => Promise<string | undefined>;
  #bySession = new Map<string, Artifact[]>();
  /** Operator-removed ids per conversation: tombstones that refuse recreation until the conversation is deleted. */
  #removed = new Map<string, Set<string>>();
  /** SHA-256 per staged presented-media URL (`null` for a copy already found unreadable), so a pass hashes it once. */
  #mediaHashes = new Map<string, string | null>();
  #writeChain: Promise<void> = Promise.resolve();

  constructor(options: ArtifactStoreOptions = {}) {
    this.#file = options.file;
    this.#onChange = options.onChange ?? (() => {});
    this.#now = options.now ?? (() => new Date());
    this.#stageMedia = options.stageMedia ?? ((cwd, paths) => stagePresentedMedia(cwd, paths));
    this.#resolveMedia = options.resolveMedia ?? ((url) => presentedMediaFromUrl(url));
    this.#hashMedia = options.hashMedia ?? ((media) => presentedMediaSha256(media.url));
  }

  setChangeListener(listener: (sessionId: string) => void): void {
    this.#onChange = listener;
  }

  async initialize(): Promise<void> {
    if (!this.#file) return;
    let rawText: string;
    try {
      rawText = await readFile(this.#file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    const parsed = JSON.parse(rawText) as unknown;
    if (!isRecord(parsed) || !isRecord(parsed["sessions"])) return;
    const loaded = new Map<string, Artifact[]>();
    const hashes = new Map<string, string | null>();
    for (const [sessionId, list] of Object.entries(parsed["sessions"])) {
      if (!sessionId.trim() || !Array.isArray(list)) continue;
      const seen = new Set<string>();
      const valid: Artifact[] = [];
      for (const entry of list) {
        const artifact = sanitizeArtifact(entry);
        if (!artifact || seen.has(artifact.id)) continue;
        seen.add(artifact.id);
        valid.push(artifact);
      }
      if (valid.length) loaded.set(sessionId, valid.sort(compareArtifacts));
      for (const artifact of valid) {
        if (artifact.media?.sha256 !== undefined) hashes.set(artifact.media.url, artifact.media.sha256);
      }
    }
    const removed = new Map<string, Set<string>>();
    const storedRemoved = parsed["removed"];
    if (isRecord(storedRemoved)) {
      for (const [sessionId, list] of Object.entries(storedRemoved)) {
        if (!sessionId.trim() || !Array.isArray(list)) continue;
        const ids = new Set<string>();
        for (const entry of list) {
          if (typeof entry === "string" && ARTIFACT_ID.test(entry)) ids.add(entry);
        }
        // A live artifact always wins over a tombstone for the same id: only a removed id is blocked.
        for (const artifact of loaded.get(sessionId) ?? []) ids.delete(artifact.id);
        if (ids.size) removed.set(sessionId, ids);
      }
    }
    this.#bySession = loaded;
    this.#removed = removed;
    this.#mediaHashes = hashes;
  }

  async #persist(): Promise<void> {
    const file = this.#file;
    if (!file) return;
    const removed = [...this.#removed.entries()]
      .filter(([, ids]) => ids.size > 0)
      .map(([sessionId, ids]) => [sessionId, [...ids].sort()] as const);
    const snapshot: StoredFile = {
      version: 1,
      sessions: Object.fromEntries([...this.#bySession.entries()].map(([id, items]) => [id, [...items]])),
      ...(removed.length ? { removed: Object.fromEntries(removed) } : {}),
    };
    const body = `${JSON.stringify(snapshot, null, 2)}\n`;
    this.#writeChain = this.#writeChain.catch(() => undefined).then(async () => {
      await mkdir(dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(temp, body, "utf8");
      await rename(temp, file);
    });
    await this.#writeChain;
  }

  list(sessionId: string): Artifact[] {
    return [...(this.#bySession.get(sessionId) ?? [])];
  }

  summaries(sessionId: string): ArtifactSummary[] {
    return (this.#bySession.get(sessionId) ?? []).map(artifactSummary);
  }

  get(sessionId: string, id: string): Artifact {
    const found = this.#bySession.get(sessionId)?.find((artifact) => artifact.id === id);
    if (!found) throw new ArtifactNotFoundError(`No artifact "${id}" in this conversation.`);
    return found;
  }

  /** Create or update one artifact. Staging a media file, resolving a staged one, hashing media and validating html
   * code all await, and this conversation's artifacts can change while they do: a lane's screenshot mirror staging
   * its file while a markdown mirror merges, or the conversation's own `artifact` call writes. So each pass reads the
   * conversation's artifacts as they stand, does only the await that state still owes, and merges into the list it
   * just read without awaiting — two upserts can never both merge into the same list and lose one. What a pass
   * staged, resolved, hashed or validated is kept, so a file is staged once, a url resolved once and a body
   * validated once. */
  async upsert(sessionId: string, params: Record<string, unknown>, defaultCwd: string): Promise<{ artifact: Artifact; created: boolean }> {
    const id = parseId(params["id"]);
    const staged: UpsertStaged = {};
    for (let pass = 0; pass < 8; pass += 1) {
      const current = this.#bySession.get(sessionId) ?? [];
      const existing = current.find((item) => item.id === id);
      // The operator's removal is a tombstone: the id never comes back while the conversation exists.
      if (!existing && this.#removed.get(sessionId)?.has(id)) {
        throw new ArtifactInputError(`The operator removed the artifact "${id}" from this conversation; choose a new id.`);
      }
      const kind = params["kind"] !== undefined ? parseKind(params["kind"]) : existing?.kind;
      // An id names one thing: its kind is fixed once created, so its version history never switches payload shape.
      if (existing && kind !== undefined && kind !== existing.kind) {
        throw new ArtifactInputError(`Artifact "${id}" is ${existing.kind}; its kind cannot change. Use a new id for a ${kind} artifact.`);
      }
      // The cap is refused here as well as read by the merge below, so a full conversation answers before staging a
      // file it would not keep; the pass that merges re-reads both.
      assertArtifactRoom(current, existing);
      if (kind === "media") {
        const work = pendingMediaWork(params, existing, staged);
        if (work !== undefined) {
          if (work.url !== undefined) {
            // A url the store has no item for is remembered so the next pass falls back to the path or refuses,
            // instead of looking it up again on every pass.
            const resolved = await this.#resolveMedia(work.url);
            if (resolved !== undefined) staged.media = resolved;
            else staged.missingUrl = work.url;
          } else if (work.path !== undefined) {
            staged.media = await this.#stageUpsertMedia(defaultCwd, work.path);
          }
          continue;
        }
        // The merge compares media by SHA-256 without awaiting, so read the incoming file's hash and every other
        // media artifact's missing hash first; each read owes a fresh pass over the list.
        const incoming = staged.media ?? existing?.media;
        if (incoming !== undefined && staged.hashedUrl !== incoming.url) {
          const known = incoming.sha256 ?? this.#mediaHashes.get(incoming.url);
          if (typeof known === "string") {
            staged.sha256 = known;
            staged.hashedUrl = incoming.url;
          } else if (known === null) {
            staged.sha256 = undefined;
            staged.hashedUrl = incoming.url;
          } else {
            staged.sha256 = await this.#rememberMediaHash(incoming);
            staged.hashedUrl = incoming.url;
            continue;
          }
        }
        const owesHash = current.some((item) => item.kind === "media" && item.media !== undefined
          && item.media.sha256 === undefined && !this.#mediaHashes.has(item.media.url));
        if (owesHash) {
          for (const item of current) {
            if (item.kind !== "media" || item.media === undefined || item.media.sha256 !== undefined) continue;
            if (!this.#mediaHashes.has(item.media.url)) await this.#rememberMediaHash(item.media);
          }
          continue;
        }
      }
      const htmlWork = pendingHtmlWork(kind, params, existing, staged);
      if (htmlWork !== undefined) {
        staged.html = { title: htmlWork.title, code: await this.#validateUpsertHtml(htmlWork.title, htmlWork.code) };
        continue;
      }
      const merged = this.#mergeUpsert(sessionId, id, params, current, existing, staged);
      await this.#persist();
      this.#onChange(sessionId);
      return merged;
    }
    // Reaching this needs the conversation's artifacts to change under eight consecutive passes. Refuse rather than
    // stage again.
    throw new ArtifactInputError("This conversation's artifacts changed while this one was being saved. Try again.");
  }

  /** The SHA-256 of one media copy, read once and remembered (a `null` entry for a copy that could not be read). */
  async #rememberMediaHash(media: ArtifactMedia): Promise<string | undefined> {
    const cached = this.#mediaHashes.get(media.url);
    if (cached !== undefined) return cached ?? undefined;
    let hash: string | undefined;
    try { hash = await this.#hashMedia(media); } catch { hash = undefined; }
    const normalized = typeof hash === "string" ? hash.toLowerCase() : undefined;
    if (normalized !== undefined && MEDIA_SHA256.test(normalized)) {
      this.#mediaHashes.set(media.url, normalized);
      return normalized;
    }
    this.#mediaHashes.set(media.url, null);
    return undefined;
  }

  async #stageUpsertMedia(defaultCwd: string, path: string): Promise<ArtifactMedia> {
    try {
      const [staged] = await this.#stageMedia(defaultCwd, [path]);
      if (!staged) throw new ArtifactInputError("Media file could not be staged.");
      return staged;
    } catch (error) {
      if (error instanceof PresentedMediaInputError) throw new ArtifactInputError(error.message);
      throw error;
    }
  }

  async #validateUpsertHtml(title: string, code: string): Promise<string> {
    try {
      return (await validateWidget({ title, widget_code: code })).code;
    } catch (error) {
      if (error instanceof WidgetInputError) throw new ArtifactInputError(error.message);
      throw error;
    }
  }

  /** Merge one upsert into `current`, the conversation's artifacts as this pass read them, using the file staged or
   * the code validated beforehand. Synchronous on purpose: nothing may await between reading the list and writing it
   * back, or a second upsert for the same conversation would merge into the list this one has replaced. */
  #mergeUpsert(
    sessionId: string,
    id: string,
    params: Record<string, unknown>,
    current: readonly Artifact[],
    existing: Artifact | undefined,
    staged: UpsertStaged,
  ): { artifact: Artifact; created: boolean } {
    const kind = params["kind"] !== undefined ? parseKind(params["kind"]) : existing?.kind;
    if (!kind) throw new ArtifactInputError(`kind is required when creating a new artifact (${ARTIFACT_KINDS.join(", ")}).`);

    const title = params["title"] !== undefined ? parseTitle(params["title"]) : existing?.title;
    if (!title) throw new ArtifactInputError("title is required when creating a new artifact.");

    const parsedSummary = parseSummary(params["summary"]);
    const summary = parsedSummary === undefined ? existing?.summary : (parsedSummary || undefined);

    const sameKind = existing?.kind === kind;
    let url: string | undefined;
    let content: string | undefined;
    let media: ArtifactMedia | undefined;

    if (kind === "pr" || kind === "link") {
      if (params["url"] !== undefined) {
        const parsedUrl = parseUrl(params["url"]);
        if (kind === "pr") {
          const canonical = canonicalGitHubPullUrl(parsedUrl);
          if (canonical === undefined) {
            throw new ArtifactInputError("A pr artifact requires a GitHub pull request URL: https://github.com/<owner>/<repo>/pull/<number>.");
          }
          url = canonical;
        } else {
          url = parsedUrl;
        }
      } else if (sameKind && existing?.url) {
        url = existing.url;
      } else if (kind === "pr") {
        throw new ArtifactInputError("A pr artifact requires a GitHub pull request URL: https://github.com/<owner>/<repo>/pull/<number>.");
      } else {
        throw new ArtifactInputError("A link artifact requires a valid http(s) url.");
      }
    } else if (kind === "mermaid") {
      if (params["content"] !== undefined) {
        content = parseTextContent(params["content"], "Mermaid", ARTIFACT_LIMITS.mermaidBytes, stripMermaidFence);
        assertMermaidDiagramType(content);
      } else if (sameKind && existing?.content) {
        content = existing.content;
      } else {
        throw new ArtifactInputError("A mermaid artifact requires Mermaid diagram content.");
      }
    } else if (kind === "markdown") {
      if (params["content"] !== undefined) content = parseTextContent(params["content"], "Markdown", ARTIFACT_LIMITS.markdownBytes);
      else if (sameKind && existing?.content) content = existing.content;
      else throw new ArtifactInputError("A markdown artifact requires Markdown content.");
    } else if (kind === "html") {
      if (params["content"] !== undefined) {
        if (typeof params["content"] !== "string") throw new ArtifactInputError("An html artifact requires string content.");
        // As for html, the pass that reached this merge validated the body before it: `pendingHtmlWork` names any
        // html body a merge still owes, so the code here is the validated one.
        content = staged.html?.code;
        if (content === undefined) throw new ArtifactInputError("An html artifact requires HTML or SVG fragment content.");
      } else if (sameKind && existing?.content) {
        content = existing.content;
      } else {
        throw new ArtifactInputError("An html artifact requires HTML or SVG fragment content.");
      }
    } else if (kind === "media") {
      const url = params["url"] !== undefined ? parseMediaUrl(params["url"]) : undefined;
      const rawPath = params["path"];
      if (url !== undefined && sameKind && existing?.media?.url === url) {
        // The conversation already shows this staged item: reuse that copy rather than staging another.
        media = existing.media;
      } else if (url !== undefined) {
        // As for html, the pass that reached this merge staged or resolved what `pendingMediaWork` named.
        media = staged.media;
        if (media === undefined) throw new ArtifactInputError("Media file could not be staged.");
      } else if (rawPath !== undefined) {
        if (typeof rawPath !== "string" || !rawPath.trim()) throw new ArtifactInputError("path must be a non-empty local file path.");
        // As for html, the pass that reached this merge staged the file `pendingMediaWork` named.
        media = staged.media;
        if (media === undefined) throw new ArtifactInputError("Media file could not be staged.");
      } else if (sameKind && existing?.media) {
        media = existing.media;
      } else {
        throw new ArtifactInputError("A media artifact requires a local file path (screenshot, image, video, audio or file) or an existing presented-media url.");
      }
    }
    if (media !== undefined && staged.sha256 !== undefined && staged.hashedUrl === media.url) {
      media = { ...media, sha256: staged.sha256 };
    }

    // Duplicates are refused against the conversation's live artifacts only: a tombstone keeps no payload claim.
    // An edit that keeps the id's own payload is no new duplicate, so a grandfathered legacy duplicate stays editable.
    if (url !== undefined) {
      const previousUrl = existing?.url;
      if (previousUrl === undefined || artifactUrlIdentity(previousUrl) !== artifactUrlIdentity(url)) {
        assertUrlAvailable(current, id, url);
      }
    }
    if (media !== undefined) {
      const previous = existing?.media;
      const previousSha256 = previous?.sha256 ?? (previous ? this.#mediaHashes.get(previous.url) ?? undefined : undefined);
      const unchanged = previous !== undefined
        && (previous.url === media.url || (media.sha256 !== undefined && previousSha256 === media.sha256));
      if (!unchanged) {
        assertMediaAvailable(current, id, media, (other) => other.sha256 ?? this.#mediaHashes.get(other.url) ?? undefined);
      }
    }

    const timestamp = this.#now().toISOString();
    const artifact: Artifact = {
      id,
      kind,
      title,
      ...(summary ? { summary } : {}),
      ...(url ? { url } : {}),
      ...(content ? { content } : {}),
      ...(media ? { media } : {}),
      version: existing ? existing.version + 1 : 1,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };

    const next = [artifact, ...current.filter((item) => item.id !== id)].sort(compareArtifacts);
    this.#bySession.set(sessionId, next);
    if (artifact.media?.sha256 !== undefined) this.#mediaHashes.set(artifact.media.url, artifact.media.sha256);
    return { artifact, created: !existing };
  }

  /** Remove one artifact. The operator's removal (`tombstone: true`) remembers the id so no upsert can recreate it;
   * the agent's own removal drops the record and leaves the id re-creatable. */
  async remove(sessionId: string, id: string, options: { tombstone?: boolean } = {}): Promise<Artifact> {
    const cleanId = parseId(id);
    const current = this.#bySession.get(sessionId) ?? [];
    const found = current.find((item) => item.id === cleanId);
    if (!found) throw new ArtifactNotFoundError(`No artifact "${cleanId}" in this conversation.`);
    const next = current.filter((item) => item.id !== cleanId);
    if (next.length) this.#bySession.set(sessionId, next);
    else this.#bySession.delete(sessionId);
    if (options.tombstone === true) {
      const tombstones = this.#removed.get(sessionId) ?? new Set<string>();
      tombstones.add(cleanId);
      this.#removed.set(sessionId, tombstones);
    }
    await this.#persist();
    this.#onChange(sessionId);
    return found;
  }

  async forget(sessionIds: Iterable<string>): Promise<void> {
    let changed = false;
    for (const id of sessionIds) {
      if (this.#bySession.delete(id)) changed = true;
      if (this.#removed.delete(id)) changed = true;
    }
    if (changed) await this.#persist();
  }

  async prune(validSessionIds: ReadonlySet<string>): Promise<void> {
    let changed = false;
    for (const id of [...this.#bySession.keys()]) {
      if (!validSessionIds.has(id)) {
        this.#bySession.delete(id);
        changed = true;
      }
    }
    for (const id of [...this.#removed.keys()]) {
      if (!validSessionIds.has(id)) {
        this.#removed.delete(id);
        changed = true;
      }
    }
    if (changed) await this.#persist();
  }

  /** The bridge-facing tool contract for the `artifact` tool: `upsert`, `show`, `list` and `remove`. */
  async tool(sessionId: string, params: Record<string, unknown>, defaultCwd: string): Promise<unknown> {
    const action = typeof params["action"] === "string" ? params["action"].trim() : "";
    if (action === "list") {
      return { artifacts: this.summaries(sessionId) };
    }
    if (action === "show") {
      const id = parseId(params["id"]);
      const artifact = this.get(sessionId, id);
      return {
        status: "shown",
        inline: true,
        artifact: artifactSummary(artifact),
      };
    }
    if (action === "upsert") {
      assertAgentArtifactId(parseId(params["id"]));
      const inline = params["inline"] === true;
      const { artifact, created } = await this.upsert(sessionId, params, defaultCwd);
      return {
        status: created ? "created" : "updated",
        ...(inline ? { inline: true } : {}),
        artifact: artifactSummary(artifact),
      };
    }
    if (action === "remove") {
      const id = typeof params["id"] === "string" ? params["id"] : "";
      assertAgentArtifactId(parseId(id));
      const removed = await this.remove(sessionId, id);
      return { status: "removed", id: removed.id };
    }
    throw new ArtifactInputError("action must be one of: upsert, show, list, remove.");
  }
}
