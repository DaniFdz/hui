/**
 * The Software Factory's worktree handling: one git checkout per lane, what state it is in, and whether removing it
 * would lose work.
 *
 * This wraps `git/worktrees.ts` rather than reimplementing git: a lane's checkout is created with the same rollback
 * contract a new session's is, on a `factory/` branch unless told otherwise, and cut from the base the caller names
 * or, when it names none, from the branch the repository publishes as its remote default (`origin/<default>`) as long
 * as that ref resolves — in a stale shared checkout that is the published base rather than the local branch checked
 * out there, which can sit hundreds of commits behind. A repository that advertises no remote default, or advertises
 * one that no longer resolves, falls back the way `inspectGitCheckout` prefers: a local `main`/`master`, then the
 * current branch, then `HEAD`, so a dangling `refs/remotes/origin/HEAD` never stops a lane from starting. Before the
 * checkout is cut, a base ref that is one of the repository's remote-tracking refs (including the default
 * `origin/<default>` and a named remote branch such as `origin/release`) is fetched from its configured remote into
 * that remote-tracking ref, bounded to 30 seconds and non-interactive, and serialized per repository — keyed by its
 * common git dir, so every linked worktree shares one queue — so two lane starts never race Git's ref and FETCH_HEAD
 * locks. A base ref that names a local branch (`refs/heads/<baseRef>`) is decided first, so a local branch called
 * `origin/feature` stays local: with no remote-tracking upstream (no upstream, a local branch, a tag or a commit)
 * nothing is fetched; when it tracks a configured remote branch, that upstream is fetched the same way and the local
 * branch is never moved. A local branch with no commits of its own (equal to or behind its upstream) is cut from the
 * fetched upstream ref so the lane starts at the remote tip, and one with its own commits is cut from the local
 * branch as asked, carrying the divergence (`baseFetch.behind`) when it is also behind so the engine can record a
 * lane note. The checkout names a local branch as `refs/heads/<branch>` and a remote-tracking ref as
 * `refs/remotes/<remote>/<branch>`, so a same-named tag never shadows either. A fetch that fails still cuts the lane
 * from the local ref exactly as before and reports the failed fetch on the creation (`baseFetch`) so the engine can
 * record a lane note; a tag, commit, revision or branch with no remote-tracking upstream is cut as named, never
 * fetched, and reports no base fetch.
 * Inspection reads only (`status --porcelain`, `rev-list --count --not --remotes`, and `rev-parse --verify` for the
 * branch a missing checkout left behind), and removal refuses to touch a dirty or unpushed worktree unless the
 * caller forces it, so a lane cleanup can never be the thing that loses a change. A checkout whose directory is
 * already gone is still inspected: its branch may still carry commits no remote has, and removing the lane then
 * prunes the stale worktree metadata and deletes that branch instead of leaving it behind — unless the caller
 * passes `keepBranch`, which keeps the local branch for a lane that opened no pull request while still removing the
 * checkout. It also owns the `factory-arena/` candidate-branch prefix and the pure tie between such a branch and
 * the lane whose Arena candidate cut it, which recovery's leftover-checkout sweep reads.
 */
import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";

import { createSessionWorktree, inspectGitCheckout, removeSessionWorktree, runGit } from "../git/worktrees.ts";
import type { GitRunner } from "../git/worktrees.ts";
import { worktreeSlug } from "../git/branch-names.ts";
import type { FactoryLaneWorktree } from "./state-machine.ts";

export { WorktreeInputError } from "../git/worktrees.ts";

/** The branch prefix a lane's branch gets unless the caller names another. */
export const FACTORY_BRANCH_PREFIX = "factory/";
/** The branch prefix every Arena candidate checkout gets. Distinct from `factory/`, so a candidate never collides
 * with a lane's own branch and the two are told apart at a glance. */
export const FACTORY_ARENA_BRANCH_PREFIX = "factory-arena/";
/** How many changed paths an inspection lists; the count itself is what `dirty` carries. */
export const FACTORY_CHANGED_FILE_LIMIT = 20;

/** Whether a `factory-arena/` branch is one of the candidate branches cut for `laneId` (or a suffixed collision or
 * retry branch of one). */
export function arenaBranchBelongsToLane(branch: string, laneId: string): boolean {
  if (!branch.startsWith(FACTORY_ARENA_BRANCH_PREFIX)) return false;
  const slug = branch.slice(FACTORY_ARENA_BRANCH_PREFIX.length);
  const marker = worktreeSlug(`${laneId.trim()} arena`);
  return slug === marker || slug.startsWith(`${marker}-`);
}

/** The lane a `factory-arena/` branch belongs to among `laneIds`, or undefined when no lane's marker ties it (the
 * longest matching marker wins, so a lane id that prefixes another still ties its own branches). */
export function arenaBranchLaneId(branch: string, laneIds: readonly string[]): string | undefined {
  if (!branch.startsWith(FACTORY_ARENA_BRANCH_PREFIX)) return undefined;
  let matched: string | undefined;
  let matchedLength = -1;
  for (const laneId of laneIds) {
    if (!arenaBranchBelongsToLane(branch, laneId)) continue;
    const length = worktreeSlug(`${laneId.trim()} arena`).length;
    if (length > matchedLength) {
      matched = laneId;
      matchedLength = length;
    }
  }
  return matched;
}

/** What could be lost by removing a lane's worktree. */
export type FactoryWorktreeRisk = "dirty" | "unpushed";

/** How long a lane's remote-tracking base fetch may take before git is killed and the local ref is used. */
const BASE_FETCH_TIMEOUT_MS = 30_000;

/** What fetching a lane's base ref did before the checkout was cut. */
export type FactoryLaneBaseFetch = {
  attempted: true;
  ok: boolean;
  /** The base ref the lane resolved and asked for (`origin/<default>`, the caller's explicit ref, or a local branch). */
  baseRef: string;
  remote: string;
  branch: string;
  /** The local branch the caller named, present when the base ref named one (`refs/heads/<baseRef>` exists). */
  localBranch?: string;
  /** The ref the lane was cut from when it differs from `baseRef`: a local branch with no commits of its own is cut
   * from its fetched upstream (`origin/<branch>`) rather than the local branch. */
  usedRef?: string;
  /** Present when the local branch carries commits of its own that its upstream has also moved past. */
  behind?: {
    localBranch: string;
    upstream: string;
    commits: number;
  };
  /** Why the fetch failed; absent on success. */
  error?: string;
  /** The local commit the lane actually started from (short SHA), present when the fetch failed or the local branch
   * is behind its upstream. */
  commit?: string;
  /** That commit's committer date in strict ISO 8601, present with `commit`. */
  committedAt?: string;
};

/** A lane's checkout and the rollback that undoes it, valid until the lane's own registry write commits. */
export type FactoryLaneWorktreeCreation = FactoryLaneWorktree & {
  cwd: string;
  rollback: () => Promise<void>;
  /** Present when the lane's creation attempted a base fetch (a remote-tracking ref or a local branch tracking a
   * configured remote branch). */
  baseFetch?: FactoryLaneBaseFetch;
};

/** Per repository — keyed by its common git dir, so every linked worktree shares one queue — the tail of the
 * in-process fetch queue. */
const fetchQueues = new Map<string, Promise<void>>();

/** Serialize fetches for one repository so concurrent lane starts never race Git's ref/FETCH locks. */
async function serializedRepositoryFetch<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = fetchQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolveGate) => { release = resolveGate; });
  const tail = previous.then(() => gate);
  fetchQueues.set(key, tail);
  await previous;
  try {
    return await work();
  } finally {
    release();
    if (fetchQueues.get(key) === tail) fetchQueues.delete(key);
  }
}

/** A remote-tracking ref (`origin/main`, `refs/remotes/origin/main`) split into its configured remote and branch,
 * by longest matching remote prefix. */
function remoteTrackingRef(
  candidate: string,
  remotes: readonly string[],
): { remote: string; branch: string } | undefined {
  const rest = candidate.startsWith("refs/remotes/") ? candidate.slice("refs/remotes/".length) : candidate;
  const ordered = [...new Set(remotes.filter((remote) => remote !== ""))].sort((left, right) => right.length - left.length);
  for (const remote of ordered) {
    if (!rest.startsWith(`${remote}/`)) continue;
    const branch = rest.slice(remote.length + 1);
    if (branch === "" || branch === "HEAD") continue;
    return { remote, branch };
  }
  return undefined;
}

/** Whether `branch` is a valid branch name that may be fetched and interpolated into a refspec: no revision,
 * wildcard or colon syntax, no leading dash. */
async function fetchableBranch(repository: string, branch: string, git: GitRunner): Promise<boolean> {
  if (branch === "" || branch.startsWith("-")) return false;
  const checked = await git(repository, ["check-ref-format", "--branch", branch]);
  return checked.code === 0;
}

/** A remote-tracking ref that is safe to fetch: one of the configured remotes, whose branch name is a valid branch
 * name. A revision expression (`origin/main~1`), a wildcard (`origin/*`) or a non-branch (`origin/HEAD`) is not. */
async function configuredTracking(options: {
  repository: string;
  candidate: string;
  remotes: readonly string[];
  git: GitRunner;
}): Promise<{ remote: string; branch: string } | undefined> {
  const parsed = remoteTrackingRef(options.candidate, options.remotes);
  if (parsed === undefined) return undefined;
  return await fetchableBranch(options.repository, parsed.branch, options.git) ? parsed : undefined;
}

/** Whether `baseRef` names an existing local branch (`refs/heads/<baseRef>`), read exactly with `show-ref` rather
 * than revision parsing, so `origin/main~1` is never mistaken for a branch. */
async function localBranchExists(repository: string, baseRef: string, git: GitRunner): Promise<boolean> {
  if (baseRef === "" || baseRef.startsWith("-")) return false;
  const valid = await git(repository, ["check-ref-format", "--branch", baseRef]);
  if (valid.code !== 0) return false;
  const ref = await git(repository, ["show-ref", "--verify", "--quiet", `refs/heads/${baseRef}`]);
  return ref.code === 0;
}

/** The configured remote-tracking upstream a local branch tracks, or undefined when it has none, or tracks a local
 * branch, a tag or a commit instead. */
async function localBranchUpstream(options: {
  repository: string;
  branch: string;
  remotes: readonly string[];
  git: GitRunner;
}): Promise<{ remote: string; branch: string } | undefined> {
  const { repository, branch, remotes, git } = options;
  const upstream = await git(repository, [
    "rev-parse", "--symbolic-full-name", "--verify", "--quiet", `${branch}@{upstream}`,
  ]);
  if (upstream.code !== 0) return undefined;
  const full = upstream.stdout.trim();
  if (!full.startsWith("refs/remotes/")) return undefined;
  return await configuredTracking({ repository, candidate: full, remotes, git });
}

/** The ahead/behind counts `git rev-list --count --left-right A...B` prints, or undefined when unreadable. */
function countPair(stdout: string): { ahead: number; behind: number } | undefined {
  const [aheadText, behindText] = stdout.trim().split(/\s+/u);
  const ahead = Number.parseInt(aheadText ?? "", 10);
  const behind = Number.parseInt(behindText ?? "", 10);
  return Number.isFinite(ahead) && Number.isFinite(behind) ? { ahead, behind } : undefined;
}

/** The real path of the repository's common git dir (shared by every linked worktree), which the fetch queue is
 * keyed by; falls back to the real top-level or repository path when git cannot report it. */
async function repositoryFetchKey(repository: string, git: GitRunner): Promise<string> {
  const common = await git(repository, ["rev-parse", "--git-common-dir"]);
  const reported = common.code === 0 ? common.stdout.trim() : "";
  if (reported !== "") {
    const path = resolve(repository, reported);
    return realpath(path).catch(() => path);
  }
  const topLevel = await git(repository, ["rev-parse", "--show-toplevel"]);
  const root = topLevel.code === 0 && topLevel.stdout.trim() !== "" ? topLevel.stdout.trim() : repository;
  return realpath(root).catch(() => resolve(root));
}

/** Fetch one remote branch into its remote-tracking ref, serialized per repository, bounded and non-interactive. */
async function fetchTrackingRef(options: {
  repository: string;
  baseRef: string;
  remote: string;
  branch: string;
  localBranch?: string;
  git: GitRunner;
}): Promise<FactoryLaneBaseFetch> {
  const { repository, baseRef, remote, branch, localBranch, git } = options;
  const key = await repositoryFetchKey(repository, git);
  return serializedRepositoryFetch(key, async () => {
    const fetched = await git(
      repository,
      // `--` keeps a remote name that starts with a dash a remote name rather than a git option.
      ["fetch", "--quiet", "--no-tags", "--", remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`],
      undefined,
      { timeoutMs: BASE_FETCH_TIMEOUT_MS, env: { GIT_TERMINAL_PROMPT: "0" } },
    );
    const common = {
      attempted: true as const,
      baseRef,
      remote,
      branch,
      ...(localBranch !== undefined ? { localBranch } : {}),
    };
    if (fetched.code === 0) return { ...common, ok: true };
    const error = fetched.stderr.trim() || fetched.stdout.trim() || `git fetch exited with ${fetched.code}`;
    return { ...common, ok: false, error };
  });
}

/** Resolve what a lane's base ref names and fetch a remote-tracking base before the checkout is cut. A local branch
 * is decided first: one with no remote-tracking upstream (none, a local branch, a tag or a commit) is cut as it is
 * and never fetched; one that tracks a configured remote branch fetches that upstream and is cut from the upstream
 * when it has no commits of its own, else from the local branch, reporting when it is also behind. */
async function resolveLaneBase(options: {
  repository: string;
  baseRef: string;
  git: GitRunner;
}): Promise<{ ref: string; baseFetch?: FactoryLaneBaseFetch }> {
  const { repository, baseRef, git } = options;
  const listed = await git(repository, ["remote"]);
  const remotes = listed.code === 0
    ? listed.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "")
    : [];
  if (await localBranchExists(repository, baseRef, git)) {
    const localRef = `refs/heads/${baseRef}`;
    const tracking = await localBranchUpstream({ repository, branch: baseRef, remotes, git });
    if (tracking === undefined) return { ref: localRef };
    const fetched = await fetchTrackingRef({ repository, baseRef, ...tracking, localBranch: baseRef, git });
    if (!fetched.ok) return { ref: localRef, baseFetch: fetched };
    const upstreamRef = `refs/remotes/${tracking.remote}/${tracking.branch}`;
    const counted = await git(repository, ["rev-list", "--count", "--left-right", `refs/heads/${baseRef}...${upstreamRef}`]);
    const counts = counted.code === 0 ? countPair(counted.stdout) : undefined;
    if (counts === undefined) return { ref: localRef, baseFetch: fetched };
    if (counts.ahead === 0) {
      return {
        ref: upstreamRef,
        baseFetch: { ...fetched, usedRef: `${tracking.remote}/${tracking.branch}` },
      };
    }
    if (counts.behind === 0) return { ref: localRef, baseFetch: fetched };
    return {
      ref: localRef,
      baseFetch: {
        ...fetched,
        behind: { localBranch: baseRef, upstream: `${tracking.remote}/${tracking.branch}`, commits: counts.behind },
      },
    };
  }
  const tracking = await configuredTracking({ repository, candidate: baseRef, remotes, git });
  if (tracking === undefined) return { ref: baseRef };
  return {
    ref: `refs/remotes/${tracking.remote}/${tracking.branch}`,
    baseFetch: await fetchTrackingRef({ repository, baseRef, ...tracking, git }),
  };
}

/** What a lane's worktree looks like right now, and what removing it would risk. */
export type FactoryLaneWorktreeInspection = {
  path: string;
  branch: string;
  repository: string;
  /** True only when the checkout directory is gone. */
  missing?: boolean;
  dirty: boolean;
  changedFiles: string[];
  unpushedCommits: number;
  risks: FactoryWorktreeRisk[];
};

/** The outcome of trying to remove a lane's worktree. */
export type FactoryLaneWorktreeRemoval = {
  removed: boolean;
  risks: FactoryWorktreeRisk[];
  inspection: FactoryLaneWorktreeInspection;
  error?: string;
};

const exists = (path: string): Promise<boolean> => stat(path).then(() => true).catch(() => false);

/** The message a failed git command carries: its stderr when it wrote one, else its exit code. */
const gitMessage = (what: string, result: { code: number; stderr: string }): string =>
  `${what}: ${result.stderr.trim() || `git exited with ${String(result.code)}`}`;

/** Whether `refs/heads/<branch>` exists in the repository. */
async function branchExists(git: GitRunner, repository: string, branch: string): Promise<boolean> {
  const ref = await git(repository, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
  return ref.code === 0;
}

/**
 * The base ref a lane's worktree is cut from when the caller names none, tried in order: `origin/<default>` for the
 * branch the repository advertises through `refs/remotes/origin/HEAD` when that ref resolves; what
 * `inspectGitCheckout` prefers, a local `main`/`master` or the current branch, when the advertised ref resolves to
 * nothing or the repository advertises none; the current branch; and `HEAD`. A local branch of the same name is
 * deliberately not preferred while the advertised ref resolves — in a shared checkout local `main` can sit hundreds
 * of commits behind `origin/main`, which is exactly the stale base a lane must not start from. Every candidate is
 * verified to resolve, because `inspectGitCheckout`'s own default names the same unresolvable `origin/<default>`
 * while `refs/remotes/origin/HEAD` dangles at a remote default branch that was deleted or renamed and pruned; handing
 * that to `createSessionWorktree` would refuse every lane in the repository.
 */
async function defaultLaneBaseRef(repository: string, git: GitRunner): Promise<string> {
  const resolves = async (ref: string): Promise<boolean> =>
    (await git(repository, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`])).code === 0;
  const head = await git(repository, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  const remoteDefault = head.code === 0 ? head.stdout.trim().replace(/^origin\//u, "") : "";
  if (remoteDefault && await resolves(`origin/${remoteDefault}`)) return `origin/${remoteDefault}`;
  const checkout = await inspectGitCheckout(repository, git);
  for (const candidate of [checkout.defaultBranch, checkout.headBranch]) {
    if (candidate && await resolves(candidate)) return candidate;
  }
  return "HEAD";
}

/**
 * Create a lane's own worktree and branch: `branchPrefix` defaults to `factory/` and `branchName` defaults to the
 * lane's title, and a base ref the caller names wins over the repository's remote default branch, which is the base
 * when the caller names none (`defaultLaneBaseRef`). A base ref that names a local branch tracking a remote branch is
 * cut from that fetched upstream when the local branch has no commits of its own, and from the local branch as asked
 * otherwise (`resolveLaneBase`). The returned rollback removes the worktree and branch if the lane is never
 * registered.
 */
export async function createLaneWorktree(options: {
  repository: string;
  title: string;
  branchName?: string;
  baseRef?: string;
  branchPrefix?: string;
  root?: string;
  git?: GitRunner;
}): Promise<FactoryLaneWorktreeCreation> {
  const git = options.git ?? runGit;
  const baseRef = options.baseRef?.trim() || await defaultLaneBaseRef(options.repository, git);
  const base = await resolveLaneBase({ repository: options.repository, baseRef, git });
  const created = await createSessionWorktree({
    sourceDirectory: options.repository,
    title: options.title,
    branchPrefix: options.branchPrefix ?? FACTORY_BRANCH_PREFIX,
    baseRef: base.ref,
    ...(options.branchName !== undefined ? { branchName: options.branchName } : {}),
    ...(options.root !== undefined ? { root: options.root } : {}),
    ...(options.git !== undefined ? { git: options.git } : {}),
  });
  let baseFetch = base.baseFetch;
  // A failed fetch and a local branch behind its upstream both earn a lane note naming the commit the lane started
  // from and how old it is; a clean cut from the upstream tip needs neither.
  if (baseFetch !== undefined && (!baseFetch.ok || baseFetch.behind !== undefined)) {
    const commit = await git(created.path, ["rev-parse", "--short", "HEAD"]);
    if (commit.code === 0 && commit.stdout.trim() !== "") baseFetch = { ...baseFetch, commit: commit.stdout.trim() };
    const committedAt = await git(created.path, ["show", "-s", "--format=%cI", "HEAD"]);
    if (committedAt.code === 0 && committedAt.stdout.trim() !== "") {
      baseFetch = { ...baseFetch, committedAt: committedAt.stdout.trim() };
    }
  }
  return {
    ...created,
    repository: options.repository,
    ...(baseFetch !== undefined ? { baseFetch } : {}),
  };
}

/**
 * Read a lane worktree's state: whether the directory is there, whether the checkout has changes, and whether the
 * branch carries commits no remote has. A missing directory is not an error: it returns `missing: true`, and the
 * branch is still inspected in the repository, because a branch left behind can still hold unpushed commits.
 */
export async function inspectLaneWorktree(options: {
  repository: string;
  path: string;
  branch: string;
  git?: GitRunner;
}): Promise<FactoryLaneWorktreeInspection> {
  const { repository, path, branch } = options;
  const git = options.git ?? runGit;
  if (!(await exists(path))) {
    let unpushedCommits = 0;
    if (await branchExists(git, repository, branch)) {
      const counted = await git(repository, ["rev-list", "--count", branch, "--not", "--remotes"]);
      const parsed = counted.code === 0 ? Number.parseInt(counted.stdout.trim(), 10) : 0;
      unpushedCommits = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }
    const missingRisks: FactoryWorktreeRisk[] = unpushedCommits > 0 ? ["unpushed"] : [];
    return { path, branch, repository, missing: true, dirty: false, changedFiles: [], unpushedCommits, risks: missingRisks };
  }
  const status = await git(path, ["status", "--porcelain"]);
  const changed = status.code === 0
    ? status.stdout.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim() !== "")
    : [];
  // Commits the branch carries that no remote ref has. `HEAD` must come before `--not --remotes`: with `--not` first
  // every revision after it is negated, so nothing would be counted at all. In a repository with no remote at all
  // every commit counts, which is the truth: nothing has been pushed anywhere.
  const unpushedResult = await git(path, ["rev-list", "--count", "HEAD", "--not", "--remotes"]);
  const parsedCount = unpushedResult.code === 0 ? Number.parseInt(unpushedResult.stdout.trim(), 10) : 0;
  const unpushedCommits = Number.isFinite(parsedCount) && parsedCount > 0 ? parsedCount : 0;
  const risks: FactoryWorktreeRisk[] = [];
  if (changed.length > 0) risks.push("dirty");
  if (unpushedCommits > 0) risks.push("unpushed");
  const changedFiles = changed.slice(0, FACTORY_CHANGED_FILE_LIMIT).map((line) => line.slice(3).trim() || line.trim());
  return { path, branch, repository, dirty: changed.length > 0, changedFiles, unpushedCommits, risks };
}

/**
 * Remove a lane's worktree and branch. A worktree with changes or unpushed commits, or a missing directory whose
 * branch still carries unpushed commits, is refused without `force`: the result says what was found and why nothing
 * was removed. A missing directory with nothing to lose prunes the stale worktree metadata and deletes the branch.
 * With `keepBranch` the checkout is removed and the local branch is kept, in both the present and missing-directory
 * paths, so a lane that opened no pull request leaves its branch for the operator; the risk guard is unchanged.
 */
export async function removeLaneWorktree(options: {
  repository: string;
  path: string;
  branch: string;
  force?: boolean;
  keepBranch?: boolean;
  git?: GitRunner;
}): Promise<FactoryLaneWorktreeRemoval> {
  const git = options.git ?? runGit;
  const keepBranch = options.keepBranch === true;
  const inspection = await inspectLaneWorktree({
    repository: options.repository,
    path: options.path,
    branch: options.branch,
    ...(options.git !== undefined ? { git: options.git } : {}),
  });
  if (inspection.risks.length > 0 && options.force !== true) {
    return { removed: false, risks: inspection.risks, inspection };
  }
  if (inspection.missing) {
    // The checkout is gone already, so there is nothing to remove: prune its stale registration and, unless the
    // caller keeps it, delete the branch that would otherwise outlive the lane. A branch that is already gone is
    // tolerated, one git refuses is not.
    const pruned = await git(options.repository, ["worktree", "prune"]);
    if (pruned.code !== 0) {
      return { removed: false, risks: inspection.risks, inspection, error: gitMessage("Could not prune the lane's worktree", pruned) };
    }
    if (keepBranch) return { removed: true, risks: inspection.risks, inspection };
    const ref = await git(options.repository, ["rev-parse", "--verify", "--quiet", `refs/heads/${options.branch}`]);
    if (ref.code === 0) {
      const deleted = await git(options.repository, ["branch", "-D", "--", options.branch]);
      if (deleted.code !== 0) {
        return { removed: false, risks: inspection.risks, inspection, error: gitMessage("Could not delete the lane's branch", deleted) };
      }
    } else if (ref.code !== 1) {
      return { removed: false, risks: inspection.risks, inspection, error: gitMessage("Could not inspect the lane's branch", ref) };
    }
    return { removed: true, risks: inspection.risks, inspection };
  }
  await removeSessionWorktree({
    repository: options.repository,
    path: options.path,
    branch: options.branch,
    ...(keepBranch ? { keepBranch } : {}),
    ...(options.git !== undefined ? { git: options.git } : {}),
  });
  return { removed: true, risks: inspection.risks, inspection };
}
