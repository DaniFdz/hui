/**
 * The Software Factory's project memory: one Markdown file per repository under `<factory>/memory/<slug>.md`, keyed
 * by repository rather than by group, so two groups working in the same repository read one file and a group spanning
 * two repositories does not mix them.
 *
 * Memory is distilled, not accumulated. The file is written only through the `memory_notes` a node's `state.yaml`
 * carries once the leader accepts its attempt or takes its loop-back: each note is collapsed to one line, clipped,
 * deduplicated by a digest of its own text, and a size cap drops the oldest entries first, so a file cannot grow
 * without bound and something
 * dropped from it cannot come back from a restarted lane. A write goes through a temporary file and a rename (mode
 * 0600), the way every other Factory document does, and every read-modify-write of one memory file runs serialized
 * behind the previous one, so two lanes settling in the same repository never lose an accepted note.
 *
 * What keys a file is the repository's IDENTITY, not the path a caller happens to hold (`repoIdentity`): the
 * `owner/name` its origin remote carries, else the base name of its root directory, slugified by `repoSlug` — so the
 * same repository at two paths, or in a worktree, reads one file. The file's first line names that identity, so two
 * identities that slugify alike (`owner/a` and `owner-a`) get one file each — the second on a `<slug>-<digest8>`
 * variant — and only `repoSlug` output is ever interpolated into a file name, so no repository name can escape the
 * memory directory. A header names its repository without regard to case, so one repository cloned over https and
 * over ssh is still one file. A lookup by a file's own key — the `<key>` of its `<key>.md`, the name a memory answer
 * and a crew badge hand out — finds that file whatever its header says, unless the requesting repository has a file
 * of its own (its digest variant), which is then the one it reads; a writer never takes the key shortcut, so a
 * repository named like another's slug cannot re-header that repository's file. The module imports node built-ins
 * only, so `factory/store.ts` can import it without a cycle.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

/** Size cap for one repository's memory file, in UTF-8 bytes. */
export const FACTORY_MEMORY_LIMIT_BYTES = 16_384;
/** Longest single memory note kept, in characters. */
export const FACTORY_MEMORY_NOTE_LIMIT = 600;

/** Longest memory file name slug, in characters. */
const SLUG_LIMIT = 64;
/** Longest raw repository name a memory file's header line carries, in characters. */
const HEADER_NAME_LIMIT = 200;
/** How many memory files one listing answers. */
const LIST_LIMIT = 200;
/** An entry id: the first 8 hex characters of the sha256 of the entry's text. */
const ENTRY_ID = /^[0-9a-f]{8}$/u;
/** One entry line: `- [<id8>] <text>` or `- [<id8>] <text> (<date>)`. */
const ENTRY_LINE = /^-\s+\[([0-9a-f]{8})\]\s(.*)$/u;
/** The date suffix an entry line may end with, as a bare date or a full ISO timestamp. */
const ENTRY_DATE = /^(.*) \((\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?)\)$/u;
/** The header line that names the raw repository a file belongs to. */
const HEADER_LINE = /^<!--\s*repo:(.*)-->$/u;
/** The widest header a file can carry, used to measure the cap when no repository name is known. */
const WIDEST_REPO = "x".repeat(HEADER_NAME_LIMIT);

/** One repository's distilled memory file. */
export type ProjectMemory = {
  /**
   * The key the file is filed under: the `<repo>` of the `<repo>.md` file in the memory directory, so a lookup by
   * this value always finds this same file. It is the plain slug for `<slug>.md` and the whole variant key
   * (`<slug>-<digest8>`) for a colliding repository's variant file.
   */
  repo: string;
  /**
   * The canonical slug the repository slugifies to (`repoSlug`). It equals `repo` unless the file is a variant, in
   * which case `repo` is the variant key that names the file and `slug` is the slug it was derived from.
   */
  slug: string;
  /** Absolute path of the file. */
  path: string;
  /** The whole file, "" when it does not exist yet. */
  text: string;
  /** UTF-8 byte length of `text` (0 when the file is absent). */
  bytes: number;
  /** ISO mtime of the file; absent when it does not exist. */
  updatedAt?: string;
};

/**
 * One memory file as a list or a badge reads it. `repo` is the key the file is filed under — the `<repo>` of its
 * `<repo>.md` — so a reader that asks for it reads the same file.
 */
export type ProjectMemorySummary = { repo: string; path: string; bytes: number; updatedAt?: string };

/** One distilled entry as the file stores it. */
export type ProjectMemoryEntry = { id: string; text: string; at?: string };

const errnoCode = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : undefined;

const digest = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

/**
 * `repoSlug("owner/name")` or `repoSlug("/abs/path/to/repo")`: lowercased, every run of non-alphanumeric characters
 * collapsed to one "-", trimmed of leading and trailing "-", capped at 64 characters. A result never contains a
 * separator, "." or "..", so no input can escape the memory directory; an input with no alphanumeric character at all
 * becomes "repo".
 */
export function repoSlug(repo: string): string {
  const collapsed = repo.toLowerCase().replace(/[^a-z0-9]+/gu, "-");
  const trimmed = collapsed.replace(/^-+|-+$/gu, "");
  const capped = trimmed.slice(0, SLUG_LIMIT).replace(/-+$/u, "");
  return capped === "" ? "repo" : capped;
}

/**
 * The colliding-suffix form of a slug: `${repoSlug(repo)}-${digest8}`, where `digest8` is the first 8 hex characters
 * of the sha256 of the raw repository string. Used when the plain slug file already belongs to a different raw
 * repository name.
 */
export function repoSlugVariant(repo: string): string {
  return `${repoSlug(repo)}-${digest(repo).slice(0, 8)}`;
}

/**
 * The repository identity a memory file is keyed by: the `owner/name` the repository's origin remote carries, else the
 * base name of its root directory. Reads `<repo>/.git/config` (following a worktree's `.git` pointer file) as text —
 * no git process — and answers the value unchanged when it names no repository: a key, an `owner/name` or a plain
 * name.
 */
export async function repoIdentity(repo: string): Promise<string> {
  if (isRepositoryIdentity(repo)) return repo;
  const config = await gitConfigText(repo);
  const url = config === undefined ? undefined : originUrl(config);
  const identity = url === undefined ? undefined : identityFromUrl(url);
  return identity ?? directoryName(repo);
}

/**
 * Whether a value already names a repository rather than a path to one: no separator at all (a key or a plain
 * name), or exactly one separator with neither side empty and no leading `/`, `~` or `.` — an `owner/name`.
 */
function isRepositoryIdentity(value: string): boolean {
  if (!value.includes("/")) return true;
  if (value.startsWith("/") || value.startsWith("~") || value.startsWith(".")) return false;
  const segments = value.split("/");
  return segments.length === 2 && segments.every((part) => part !== "");
}

/** A file read as text, or undefined for any error at all: a config this module cannot read is only ever a fallback. */
async function readSwallowing(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

/** The base name of a repository directory, the identity a repository with no usable origin falls back to. */
function directoryName(path: string): string {
  const base = basename(path);
  return base === "" || base === "." || base === ".." ? path : base;
}

/**
 * The text of a repository's git config: `<repo>/.git/config`, following a `.git` POINTER file (a worktree, a
 * submodule) to its `gitdir`, and from there to the main repository's config through `commondir` when the gitdir
 * carries none of its own. Undefined when there is no readable config — no `.git`, or nothing usable inside it.
 */
async function gitConfigText(repo: string): Promise<string | undefined> {
  const dotGit = join(repo, ".git");
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(dotGit);
  } catch {
    return undefined;
  }
  let gitDir = dotGit;
  if (info.isFile()) {
    const pointer = (await readSwallowing(dotGit)) ?? "";
    const target = /^gitdir:\s*(.+)$/mu.exec(pointer)?.[1]?.trim() ?? "";
    if (target === "") return undefined;
    gitDir = isAbsolute(target) ? target : resolve(repo, target);
  }
  const direct = await readSwallowing(join(gitDir, "config"));
  if (direct !== undefined) return direct;
  const common = ((await readSwallowing(join(gitDir, "commondir"))) ?? "").trim();
  if (common === "") return undefined;
  const commonDir = isAbsolute(common) ? common : resolve(gitDir, common);
  return readSwallowing(join(commonDir, "config"));
}

/**
 * The `url` of a git config's `[remote "origin"]` section, or undefined when the config has no origin remote. Only
 * the section and key names are matched case-insensitively; a `#` or `;` line is a comment, as git reads it.
 */
function originUrl(config: string): string | undefined {
  let inOrigin = false;
  for (const raw of config.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    const section = /^\[(.*)\]$/u.exec(line);
    if (section) {
      const name = (section[1] ?? "").replace(/\s+/gu, " ").trim().toLowerCase();
      inOrigin = name === 'remote "origin"';
      continue;
    }
    if (!inOrigin) continue;
    const eq = line.indexOf("=");
    if (eq < 0 || line.slice(0, eq).trim().toLowerCase() !== "url") continue;
    const value = line.slice(eq + 1).trim();
    if (value !== "") return value;
  }
  return undefined;
}

/**
 * The `owner/name` a remote URL names, or undefined when the URL carries no host (a local path remote, which names
 * no repository in the `owner/name` sense): `https://host/owner/name(.git)`, `ssh://git@host/owner/name(.git)`,
 * `git@host:owner/name(.git)`. A last segment with no owner before it stays that segment.
 */
function identityFromUrl(url: string): string | undefined {
  let path: string;
  const scheme = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/(.*)$/u.exec(url);
  if (scheme) {
    const rest = scheme[1] ?? "";
    const slash = rest.indexOf("/");
    // The host is everything before the first `/`: without one (a `file://` URL) or with an empty one there is none.
    if (slash <= 0) return undefined;
    path = rest.slice(slash + 1);
  } else {
    // The scp-like form `[user@]host:path`: a host with no separator before its colon.
    const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/u.exec(url);
    if (!scp || (scp[1] ?? "") === "") return undefined;
    path = scp[2] ?? "";
  }
  const trimmed = path.replace(/\/+$/u, "").replace(/\.git$/u, "").replace(/\/+$/u, "");
  const segments = trimmed.split("/").filter((part) => part !== "");
  if (segments.length === 0) return undefined;
  return segments.slice(-2).join("/");
}

/** A comment's closing tag broken up so it can sit inside a one-line comment: a space before the `>`, which keeps the
 * text and stops either `-->` or the legacy `--!>` from ending the comment early. */
function breakCommentEnd(text: string): string {
  return text.replace(/--!?>/gu, (match) => `${match.slice(0, -1)} >`);
}

/** The raw repository name a header line carries, in the one-line form a header can hold. */
function headerName(repo: string): string {
  const oneLine = repo.replace(/\s+/gu, " ").trim();
  return breakCommentEnd(breakCommentEnd(oneLine).slice(0, HEADER_NAME_LIMIT)).trim();
}

/** The raw repository name a memory file's first line names, or undefined when the file carries no header. */
function memoryHeaderRepo(text: string): string | undefined {
  const first = text.split("\n", 1)[0] ?? "";
  const match = HEADER_LINE.exec(first.replace(/\r$/u, "").trimEnd());
  return match ? (match[1] ?? "").trim() : undefined;
}

/**
 * One note as the file stores it: one line, no run of whitespace, clipped to `FACTORY_MEMORY_NOTE_LIMIT`. Returns ""
 * for a note that holds nothing once whitespace is collapsed.
 */
function noteText(raw: string): string {
  return raw.replace(/\s+/gu, " ").trim().slice(0, FACTORY_MEMORY_NOTE_LIMIT).trim();
}

/** One entry as one line of the file: the date is the first ten characters of `at`, omitted when there is none. */
function entryLine(entry: ProjectMemoryEntry): string {
  const date = typeof entry.at === "string" ? entry.at.slice(0, 10) : "";
  return date === "" ? `- [${entry.id}] ${entry.text}` : `- [${entry.id}] ${entry.text} (${date})`;
}

/** The entries a memory file holds, in file order (oldest first). Text that is not an entry line is ignored. */
export function parseMemoryEntries(text: string): ProjectMemoryEntry[] {
  const entries: ProjectMemoryEntry[] = [];
  for (const line of text.split("\n")) {
    const match = ENTRY_LINE.exec(line.trimEnd());
    if (!match) continue;
    const id = match[1] ?? "";
    const rest = match[2] ?? "";
    const dated = ENTRY_DATE.exec(rest);
    const body = (dated ? (dated[1] ?? "") : rest).trim();
    const at = dated?.[2];
    if (!ENTRY_ID.test(id) || body === "") continue;
    entries.push({ id, text: body, ...(at !== undefined && at !== "" ? { at } : {}) });
  }
  return entries;
}

/** The file's own text for a set of entries and its raw repository name: the header line, a blank line, the entries. */
export function renderMemory(repo: string, entries: readonly ProjectMemoryEntry[]): string {
  return [`<!-- repo: ${headerName(repo)} -->`, "", ...entries.map(entryLine)].join("\n") + "\n";
}

/**
 * The pure curation step: the existing entries plus incoming notes, as the file keeps them. A blank note is dropped,
 * a note is clipped to `FACTORY_MEMORY_NOTE_LIMIT`, its id is the first 8 hex characters of the sha256 of its own
 * text (so the same note is never stored twice, whatever its date), and the notes not already there are appended
 * with `at` as their date. The oldest entries — from the front — are then dropped until the rendered file fits
 * `maxBytes`. `repo`, when given, measures the real header; without it the widest header a file can carry is
 * reserved, so the answer fits whichever repository it is written for.
 */
export function curateMemoryEntries(
  existing: readonly ProjectMemoryEntry[],
  incoming: readonly { text: string; at?: string }[],
  options: { maxBytes?: number; repo?: string } = {},
): ProjectMemoryEntry[] {
  const maxBytes = typeof options.maxBytes === "number" && Number.isFinite(options.maxBytes) && options.maxBytes > 0
    ? Math.trunc(options.maxBytes)
    : FACTORY_MEMORY_LIMIT_BYTES;
  const entries: ProjectMemoryEntry[] = [];
  const seen = new Set<string>();
  for (const entry of existing) {
    const at = typeof entry.at === "string" && entry.at !== "" ? entry.at : undefined;
    const text = entry.text.replace(/\s+/gu, " ").trim();
    if (!ENTRY_ID.test(entry.id) || text === "" || seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push({ id: entry.id, text, ...(at !== undefined ? { at } : {}) });
  }
  for (const note of incoming) {
    const text = noteText(note.text);
    if (text === "") continue;
    const id = digest(text).slice(0, 8);
    if (seen.has(id)) continue;
    seen.add(id);
    const at = typeof note.at === "string" && note.at !== "" ? note.at : undefined;
    entries.push({ id, text, ...(at !== undefined ? { at } : {}) });
  }
  const header = Buffer.byteLength(renderMemory(options.repo ?? WIDEST_REPO, []), "utf8");
  const lineBytes = entries.map((entry) => Buffer.byteLength(`${entryLine(entry)}\n`, "utf8"));
  let total = header + lineBytes.reduce((sum, bytes) => sum + bytes, 0);
  let drop = 0;
  while (drop < entries.length && total > maxBytes) {
    total -= lineBytes[drop] ?? 0;
    drop++;
  }
  return entries.slice(drop);
}

/**
 * One memory file as the directory spells it: the key its `<key>.md` is filed under, the canonical slug the request
 * slugifies to, the path it resolved to, and the text that path held when it was read (undefined when absent).
 */
type ResolvedMemory = { key: string; slug: string; path: string; text: string | undefined };

/** Whether the caller is reading a memory or writing one: only a read may take a file's own key at face value. */
type MemoryMode = "read" | "write";

/**
 * Whether a file's header names this identity — a file with no header at all belongs to whoever writes to it. Case is
 * ignored, because one repository's remotes differ in case (`https://host/Acme/Widget.git` against
 * `git@host:acme/widget.git`) and both must land in the one file.
 */
function headerNames(owner: string | undefined, repo: string): boolean {
  return owner === undefined || owner.toLowerCase() === headerName(repo).toLowerCase();
}

/** A memory file's text, or undefined when there is no such file; any other read error is the caller's to see. */
async function readMemoryText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

/** Whether a request names a memory file by its own key: a slug-shaped value carrying no path separator. */
function isMemoryKey(value: string): boolean {
  return !value.includes("/") && repoSlug(value) === value;
}

/**
 * Which file a request reads from and writes to, and the key it is filed under. The request is a repository
 * IDENTITY (see `repoIdentity`) — a key, an `owner/name` or an already resolved identity.
 *
 * 1. The plain `<slug>.md` answers when its header names this same identity or it carries no header at all.
 * 2. A plain file whose header names a different identity belongs to that identity, so this one is the
 *    `<slug>-<digest8>` variant — whether or not that file exists yet: the writer creates it, a read of a missing
 *    one answers an empty memory keyed by the variant, and a write never rewrites another repository's header.
 * 3. On a READ of a key (slug-shaped, no separator) whose repository has no file of its own, the plain file the key
 *    names answers whatever its header says, so a key a memory answer or a crew badge handed out reads its file
 *    back. A write never takes this shortcut, and a repository that does have a variant of its own reads its own
 *    file instead of the one its name collides with.
 * 4. Otherwise the plain `<slug>.md`, a file that may not exist yet, for the writer to create.
 *
 * Every file a resolution touches is read once, and the text it read is handed back with the path.
 */
async function resolveMemoryFile(dir: string, repo: string, mode: MemoryMode): Promise<ResolvedMemory> {
  const slug = repoSlug(repo);
  const plain = join(dir, `${slug}.md`);
  const existing = await readMemoryText(plain);
  if (existing === undefined) return { key: slug, slug, path: plain, text: undefined };
  const owner = memoryHeaderRepo(existing);
  if (headerNames(owner, repo)) return { key: slug, slug, path: plain, text: existing };
  const variant = repoSlugVariant(repo);
  const variantPath = join(dir, `${variant}.md`);
  const variantText = await readMemoryText(variantPath);
  if (mode === "read" && isMemoryKey(repo) && variantText === undefined) {
    return { key: slug, slug, path: plain, text: existing };
  }
  return { key: variant, slug, path: variantPath, text: variantText };
}

/** One memory file as it stands from what the resolver already read. A missing file answers an empty memory. */
async function memoryFromResolved(resolved: ResolvedMemory): Promise<ProjectMemory> {
  const { key, slug, path, text } = resolved;
  if (text === undefined) return { repo: key, slug, path, text: "", bytes: 0 };
  let updatedAt: string | undefined;
  try {
    updatedAt = (await stat(path)).mtime.toISOString();
  } catch (error) {
    if (errnoCode(error) !== "ENOENT") throw error;
  }
  return { repo: key, slug, path, text, bytes: Buffer.byteLength(text, "utf8"), ...(updatedAt !== undefined ? { updatedAt } : {}) };
}

/** One memory file as it stands, read fresh. A missing file answers an empty memory. */
async function readMemoryAt(key: string, slug: string, path: string): Promise<ProjectMemory> {
  return memoryFromResolved({ key, slug, path, text: await readMemoryText(path) });
}

/**
 * Read one repository's memory. A missing file answers an empty memory (text "", bytes 0, no `updatedAt`) and never
 * throws; any other read error is the caller's to see. `repo` may be a file's own key, an `owner/name` or a directory
 * path (resolved to its identity, see `repoIdentity`); the answer's `repo` is the key the file is filed under, so
 * reading by it again answers the same file, and its `slug` is the canonical slug the identity slugifies to.
 */
export async function readProjectMemory(options: { dir: string; repo: string }): Promise<ProjectMemory> {
  const identity = await repoIdentity(options.repo);
  const resolved = await resolveMemoryFile(options.dir, identity, "read");
  return memoryFromResolved(resolved);
}

/** Every memory file in the directory, sorted by repo slug, at most 200. A missing directory answers []. */
export async function listProjectMemory(options: { dir: string }): Promise<ProjectMemorySummary[]> {
  let names: string[];
  try {
    names = await readdir(options.dir);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return [];
    throw error;
  }
  const summaries: ProjectMemorySummary[] = [];
  // Every name ends in ".md", so sorting the names sorts the keys they file, and the key of a file is its name
  // without the suffix — the same key `readProjectMemory` answers, so a reader of the listing finds each file.
  for (const name of names.filter((entry) => entry.endsWith(".md") && entry.length > 3).sort()) {
    if (summaries.length >= LIST_LIMIT) break;
    const path = join(options.dir, name);
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(path);
    } catch (error) {
      if (errnoCode(error) === "ENOENT") continue;
      throw error;
    }
    if (!info.isFile()) continue;
    summaries.push({ repo: name.slice(0, -3), path, bytes: info.size, updatedAt: info.mtime.toISOString() });
  }
  return summaries;
}

/**
 * The in-flight write chains of this process, one per memory file. `appendMemoryNotes` is a read-modify-write, so
 * two calls on one repository would interleave and the later rename would erase the earlier note; chaining them
 * makes every caller safe — the `FactoryStore` sink, the CLI, a leader tool — without any of them knowing about it.
 */
const memoryChains = new Map<string, Promise<void>>();

/**
 * Run `run` after every earlier call for `key` has settled and before any later one starts. A failure inside `run`
 * is the caller's to see and does not poison the chain: the next call still runs. The entry is dropped once its
 * chain settles, so nothing is held for a directory that is no longer written.
 */
async function withMemoryChain<T>(key: string, run: () => Promise<T>): Promise<T> {
  const previous = memoryChains.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((settled) => {
    release = settled;
  });
  const chained = previous.then(() => current);
  memoryChains.set(key, chained);
  await previous;
  try {
    return await run();
  } finally {
    release();
    if (memoryChains.get(key) === chained) memoryChains.delete(key);
  }
}

/**
 * Append `memory_notes` a settled stage or a taken loop arc accepted to a repository's memory: the ONLY writer.
 * Deduplicates, clips, drops the oldest entries past the cap, writes through a temporary file and a rename (mode
 * 0600, directory created on demand)
 * and answers the file as it now stands. An empty notes list — and a note the file already holds — writes nothing
 * and answers the current memory. `repo` is a key, an `owner/name` or a directory path (resolved to its identity,
 * see `repoIdentity`), and the header names that identity; the writer never takes a file at face value by its key,
 * so a repository named like another's slug cannot re-header that repository's file. Concurrent calls on one
 * repository run one after another, so no accepted note is lost.
 */
export async function appendMemoryNotes(options: {
  dir: string;
  repo: string;
  notes: readonly string[];
  at?: string;
  uuid?: () => string;
}): Promise<ProjectMemory> {
  const identity = await repoIdentity(options.repo);
  const key = join(resolve(options.dir), repoSlug(identity));
  return withMemoryChain(key, async () => {
    const resolved = await resolveMemoryFile(options.dir, identity, "write");
    const current = await memoryFromResolved(resolved);
    if (options.notes.length === 0) return current;
    // A file that already names this repository keeps the header it carries (two remotes of one repository may spell
    // it in either case), so one repository's file never churns its first line between two writes.
    const headerRepo = (resolved.text === undefined ? undefined : memoryHeaderRepo(resolved.text)) ?? identity;
    const at = options.at ?? new Date().toISOString();
    const entries = curateMemoryEntries(
      parseMemoryEntries(current.text),
      options.notes.map((text) => ({ text, at })),
      { maxBytes: FACTORY_MEMORY_LIMIT_BYTES, repo: headerRepo },
    );
    const text = renderMemory(headerRepo, entries);
    if (text === current.text) return current;
    const temporary = `${resolved.path}.${(options.uuid ?? randomUUID)()}.tmp`;
    await mkdir(dirname(resolved.path), { recursive: true });
    await writeFile(temporary, text, { mode: 0o600 });
    await rename(temporary, resolved.path);
    return readMemoryAt(resolved.key, resolved.slug, resolved.path);
  });
}
