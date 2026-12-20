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
 * current branch, then `HEAD`, so a dangling `refs/remotes/origin/HEAD` never stops a lane from starting.
 * Inspection reads only (`status --porcelain`, `rev-list --count --not --remotes`, and `rev-parse --verify` for the
 * branch a missing checkout left behind), and removal refuses to touch a dirty or unpushed worktree unless the
 * caller forces it, so a lane cleanup can never be the thing that loses a change. A checkout whose directory is
 * already gone is still inspected: its branch may still carry commits no remote has, and removing the lane then
 * prunes the stale worktree metadata and deletes that branch instead of leaving it behind — unless the caller
 * passes `keepBranch`, which keeps the local branch for a lane that opened no pull request while still removing the
 * checkout.
 */
import { stat } from "node:fs/promises";

import { createSessionWorktree, inspectGitCheckout, removeSessionWorktree, runGit } from "../git/worktrees.ts";
import type { GitRunner } from "../git/worktrees.ts";
import type { FactoryLaneWorktree } from "./state-machine.ts";

export { WorktreeInputError } from "../git/worktrees.ts";

/** The branch prefix a lane's branch gets unless the caller names another. */
export const FACTORY_BRANCH_PREFIX = "factory/";
/** How many changed paths an inspection lists; the count itself is what `dirty` carries. */
export const FACTORY_CHANGED_FILE_LIMIT = 20;

/** What could be lost by removing a lane's worktree. */
export type FactoryWorktreeRisk = "dirty" | "unpushed";

/** A lane's checkout and the rollback that undoes it, valid until the lane's own registry write commits. */
export type FactoryLaneWorktreeCreation = FactoryLaneWorktree & {
  cwd: string;
  rollback: () => Promise<void>;
};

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
 * when the caller names none (`defaultLaneBaseRef`). The returned rollback removes the worktree and branch if the
 * lane is never registered.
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
  const created = await createSessionWorktree({
    sourceDirectory: options.repository,
    title: options.title,
    branchPrefix: options.branchPrefix ?? FACTORY_BRANCH_PREFIX,
    baseRef,
    ...(options.branchName !== undefined ? { branchName: options.branchName } : {}),
    ...(options.root !== undefined ? { root: options.root } : {}),
    ...(options.git !== undefined ? { git: options.git } : {}),
  });
  return { ...created, repository: options.repository };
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
