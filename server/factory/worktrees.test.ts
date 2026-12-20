/** The factory's worktrees against real git repositories: one checkout per lane on a `factory/` branch, the
 * inspection that reads its state (including the branch a missing checkout left behind), and a removal that refuses
 * to lose a dirty or unpushed worktree unless forced. */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { runGit } from "../git/worktrees.ts";
import {
  FACTORY_BRANCH_PREFIX,
  WorktreeInputError,
  createLaneWorktree,
  inspectLaneWorktree,
  removeLaneWorktree,
} from "./worktrees.ts";

async function workspace(): Promise<{
  dir: string;
  repository: string;
  root: string;
  branch: string;
  path: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), "hui-factory-worktree-"));
  const repository = join(dir, "repo");
  const root = join(dir, "worktrees");
  await mkdir(repository, { recursive: true });
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["config", "user.email", "hui@example.invalid"],
    ["config", "user.name", "HUI tests"],
  ]) assert.equal((await runGit(repository, args)).code, 0, args.join(" "));
  await writeFile(join(repository, "README.md"), "test\n", "utf8");
  assert.equal((await runGit(repository, ["add", "."])).code, 0);
  assert.equal((await runGit(repository, ["commit", "-q", "-m", "initial"])).code, 0);
  // A published main branch, so "unpushed" counts what no remote has rather than every commit in the repository.
  const origin = join(dir, "origin.git");
  assert.equal((await runGit(dir, ["init", "-q", "--bare", origin])).code, 0);
  assert.equal((await runGit(repository, ["remote", "add", "origin", origin])).code, 0);
  assert.equal((await runGit(repository, ["push", "-q", "-u", "origin", "main"])).code, 0);

  const created = await createLaneWorktree({ repository, title: "Fix the login form", root });
  return {
    dir,
    repository,
    root,
    branch: created.branch,
    path: created.path,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

/** A repository whose local `main` has fallen behind `origin/main` while the remote advertises `main` as its
 * default branch: the shape of a shared checkout whose local branches nobody refreshed, which is where a lane cut
 * from the wrong base was reported. */
async function staleLocalMainWorkspace(): Promise<{
  repository: string;
  root: string;
  localMain: string;
  originMain: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), "hui-factory-stale-main-"));
  const repository = join(dir, "repo");
  const origin = join(dir, "origin.git");
  const root = join(dir, "worktrees");
  await mkdir(repository, { recursive: true });
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["config", "user.email", "hui@example.invalid"],
    ["config", "user.name", "HUI tests"],
  ]) assert.equal((await runGit(repository, args)).code, 0, args.join(" "));
  await writeFile(join(repository, "README.md"), "stale local main\n", "utf8");
  assert.equal((await runGit(repository, ["add", "."])).code, 0);
  assert.equal((await runGit(repository, ["commit", "-q", "-m", "stale local main"])).code, 0);
  assert.equal((await runGit(dir, ["init", "-q", "--bare", origin])).code, 0);
  assert.equal((await runGit(repository, ["remote", "add", "origin", origin])).code, 0);
  assert.equal((await runGit(repository, ["push", "-q", "-u", "origin", "main"])).code, 0);
  // The remote advertises its default branch, then moves ahead of the local `main` without the local branch
  // following it: local `main` stays where it was published, `origin/main` carries the newer commit.
  assert.equal((await runGit(repository, ["remote", "set-head", "origin", "main"])).code, 0);
  assert.equal((await runGit(repository, ["checkout", "-q", "-b", "published"])).code, 0);
  await writeFile(join(repository, "README.md"), "published later\n", "utf8");
  assert.equal((await runGit(repository, ["add", "."])).code, 0);
  assert.equal((await runGit(repository, ["commit", "-q", "-m", "published later"])).code, 0);
  assert.equal((await runGit(repository, ["push", "-q", "origin", "published:main"])).code, 0);
  assert.equal((await runGit(repository, ["fetch", "-q", "origin"])).code, 0);
  assert.equal((await runGit(repository, ["checkout", "-q", "main"])).code, 0);
  const localMain = (await runGit(repository, ["rev-parse", "main"])).stdout.trim();
  const originMain = (await runGit(repository, ["rev-parse", "origin/main"])).stdout.trim();
  assert.notEqual(localMain, originMain, "the fixture's local main is behind origin/main");
  return { repository, root, localMain, originMain, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/** A repository whose `refs/remotes/origin/HEAD` dangles: the remote's default branch was deleted and the refresh
 * pruned it, while the local checkout kept no branch of that name, so the advertised `origin/<default>` resolves to
 * nothing. Git leaves the symbolic ref behind in exactly this state, and every lane in that repository still has to
 * start. */
async function danglingOriginHeadWorkspace(): Promise<{
  repository: string;
  root: string;
  feature: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), "hui-factory-dangling-origin-head-"));
  const repository = join(dir, "repo");
  const origin = join(dir, "origin.git");
  const root = join(dir, "worktrees");
  await mkdir(repository, { recursive: true });
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["config", "user.email", "hui@example.invalid"],
    ["config", "user.name", "HUI tests"],
  ]) assert.equal((await runGit(repository, args)).code, 0, args.join(" "));
  await writeFile(join(repository, "README.md"), "default branch to be renamed\n", "utf8");
  assert.equal((await runGit(repository, ["add", "."])).code, 0);
  assert.equal((await runGit(repository, ["commit", "-q", "-m", "default branch to be renamed"])).code, 0);
  assert.equal((await runGit(dir, ["init", "-q", "--bare", origin])).code, 0);
  assert.equal((await runGit(repository, ["remote", "add", "origin", origin])).code, 0);
  assert.equal((await runGit(repository, ["push", "-q", "-u", "origin", "main"])).code, 0);
  assert.equal((await runGit(repository, ["remote", "set-head", "origin", "main"])).code, 0);
  // The shared checkout sits on `feature`. The remote renames its default branch `main` -> `trunk`, and the refresh
  // prunes `origin/main` without touching `refs/remotes/origin/HEAD`, which still points at the deleted branch.
  assert.equal((await runGit(repository, ["checkout", "-q", "-b", "feature"])).code, 0);
  await writeFile(join(repository, "README.md"), "work in progress on feature\n", "utf8");
  assert.equal((await runGit(repository, ["add", "."])).code, 0);
  assert.equal((await runGit(repository, ["commit", "-q", "-m", "work in progress on feature"])).code, 0);
  assert.equal((await runGit(repository, ["checkout", "-q", "-b", "trunk"])).code, 0);
  await writeFile(join(repository, "README.md"), "renamed default\n", "utf8");
  assert.equal((await runGit(repository, ["add", "."])).code, 0);
  assert.equal((await runGit(repository, ["commit", "-q", "-m", "renamed default"])).code, 0);
  assert.equal((await runGit(repository, ["push", "-q", "origin", "trunk"])).code, 0);
  assert.equal((await runGit(origin, ["branch", "-D", "main"])).code, 0);
  assert.equal((await runGit(repository, ["fetch", "-q", "--prune", "origin"])).code, 0);
  assert.equal((await runGit(repository, ["checkout", "-q", "feature"])).code, 0);
  assert.equal((await runGit(repository, ["branch", "-D", "main"])).code, 0);
  const feature = (await runGit(repository, ["rev-parse", "feature"])).stdout.trim();
  // The fixture is the dangling shape only when the advertised default still names the deleted branch and neither it
  // nor a local branch of that name resolves.
  assert.equal(
    (await runGit(repository, ["symbolic-ref", "refs/remotes/origin/HEAD"])).stdout.trim(),
    "refs/remotes/origin/main",
    "the fixture keeps origin/HEAD pointing at the deleted default branch",
  );
  assert.notEqual((await runGit(repository, ["rev-parse", "--verify", "--quiet", "origin/main"])).code, 0);
  assert.notEqual((await runGit(repository, ["rev-parse", "--verify", "--quiet", "refs/heads/main"])).code, 0);
  return { repository, root, feature, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test("a lane still starts from the current branch when origin/HEAD dangles at a deleted remote default", async () => {
  const { repository, root, feature, cleanup } = await danglingOriginHeadWorkspace();
  try {
    const lane = await createLaneWorktree({ repository, title: "Fix the login form", root });
    const laneHead = (await runGit(lane.path, ["rev-parse", "HEAD"])).stdout.trim();
    assert.equal(
      laneHead,
      feature,
      "the lane is cut from the branch the checkout is on, not an unresolvable origin/main",
    );
  } finally {
    await cleanup();
  }
});

test("a lane with no baseRef is cut from the advertised remote default branch, not the stale local main", async () => {
  const { repository, root, localMain, originMain, cleanup } = await staleLocalMainWorkspace();
  try {
    const lane = await createLaneWorktree({ repository, title: "Fix the login form", root });
    const laneHead = (await runGit(lane.path, ["rev-parse", "HEAD"])).stdout.trim();
    assert.equal(laneHead, originMain, "the lane starts at origin/main");
    assert.notEqual(laneHead, localMain, "and not at the stale local main");

    // A base ref the caller names still cuts exactly what it names, even when that is the stale local branch.
    const pinned = await createLaneWorktree({ repository, title: "Pinned to local main", baseRef: "main", root });
    assert.equal(
      (await runGit(pinned.path, ["rev-parse", "HEAD"])).stdout.trim(),
      localMain,
      "an explicit baseRef is still honoured",
    );
  } finally {
    await cleanup();
  }
});

test("a lane's worktree is checked out on a factory/ branch with a rollback that removes it again", async () => {
  const { dir, repository, root, branch, path, cleanup } = await workspace();
  try {
    assert.equal(FACTORY_BRANCH_PREFIX, "factory/");
    assert.match(branch, /^factory\/fix-the-login-form/u);
    assert.ok(path.startsWith(root), "the checkout lives under the worktree root it was given");
    assert.equal((await stat(path)).isDirectory(), true);
    assert.equal((await runGit(repository, ["branch", "--list", branch])).stdout.includes(branch), true);

    const inspected = await inspectLaneWorktree({ repository, path, branch });
    assert.equal(inspected.missing, undefined);
    assert.equal(inspected.dirty, false);
    assert.deepEqual(inspected.changedFiles, []);
    assert.equal(inspected.unpushedCommits, 0);
    assert.deepEqual(inspected.risks, []);
    assert.equal(inspected.repository, repository);
    assert.equal(inspected.branch, branch);
    assert.equal(inspected.path, path);

    // A second lane gets its own branch, and a named branch and prefix are honoured.
    const named = await createLaneWorktree({ repository, title: "Other work", branchName: "lane-two", branchPrefix: "lane/", root });
    assert.equal(named.branch, "lane/lane-two");
    assert.notEqual(named.path, path);
    await named.rollback();
    assert.equal((await stat(named.path).catch(() => undefined)), undefined, "the rollback removed the checkout");
    assert.equal((await runGit(repository, ["branch", "--list", "lane/lane-two"])).stdout.trim(), "");
    assert.equal((await stat(join(dir, "repo"))).isDirectory(), true);
  } finally {
    await cleanup();
  }
});

test("a clean worktree is removed with its branch", async () => {
  const { repository, branch, path, cleanup } = await workspace();
  try {
    const removal = await removeLaneWorktree({ repository, path, branch });
    assert.equal(removal.removed, true);
    assert.deepEqual(removal.risks, []);
    assert.equal(removal.error, undefined);
    assert.equal(await stat(path).catch(() => undefined), undefined, "the checkout directory is gone");
    assert.equal((await runGit(repository, ["branch", "--list", branch])).stdout.trim(), "", "the branch is gone too");
    assert.equal((await stat(repository)).isDirectory(), true, "the repository itself is untouched");
  } finally {
    await cleanup();
  }
});

test("a lane that opened no pull request keeps its local branch", async () => {
  const { repository, root, branch, path, cleanup } = await workspace();
  try {
    const removal = await removeLaneWorktree({ repository, path, branch, keepBranch: true });
    assert.equal(removal.removed, true);
    assert.deepEqual(removal.risks, []);
    assert.equal(removal.error, undefined);
    assert.equal(await stat(path).catch(() => undefined), undefined, "the checkout directory is gone");
    assert.equal(
      (await runGit(repository, ["worktree", "list", "--porcelain"])).stdout.includes(path),
      false,
      "git no longer lists the worktree",
    );
    assert.equal(
      (await runGit(repository, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code,
      0,
      "the local branch still resolves",
    );

    // An explicit keepBranch: false deletes both, exactly as leaving it out does.
    const dropped = await createLaneWorktree({ repository, title: "Second lane", root });
    const cleaned = await removeLaneWorktree({ repository, path: dropped.path, branch: dropped.branch, keepBranch: false });
    assert.equal(cleaned.removed, true);
    assert.equal(cleaned.error, undefined);
    assert.equal(await stat(dropped.path).catch(() => undefined), undefined, "the checkout directory is gone");
    assert.equal((await runGit(repository, ["branch", "--list", dropped.branch])).stdout.trim(), "", "the branch is gone too");
  } finally {
    await cleanup();
  }
});

test("a dirty worktree is refused with keepBranch too, and force removes only the checkout", async () => {
  const { repository, branch, path, cleanup } = await workspace();
  try {
    await writeFile(join(path, "notes.txt"), "a new file\n", "utf8");

    const refused = await removeLaneWorktree({ repository, path, branch, keepBranch: true });
    assert.equal(refused.removed, false);
    assert.deepEqual(refused.risks, ["dirty"]);
    assert.equal(refused.error, undefined);
    assert.equal((await stat(path)).isDirectory(), true, "the checkout is still there");
    assert.ok((await runGit(repository, ["branch", "--list", branch])).stdout.includes(branch), "and so is the branch");

    const forced = await removeLaneWorktree({ repository, path, branch, force: true, keepBranch: true });
    assert.equal(forced.removed, true);
    assert.deepEqual(forced.risks, ["dirty"]);
    assert.equal(await stat(path).catch(() => undefined), undefined, "the checkout is gone");
    assert.equal(
      (await runGit(repository, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code,
      0,
      "the branch was kept, even with force",
    );
  } finally {
    await cleanup();
  }
});

test("a missing checkout keeps its branch when keepBranch is set and prunes its registration", async () => {
  const { repository, root, path, cleanup } = await workspace();
  try {
    const gone = await createLaneWorktree({ repository, title: "Gone lane", root });
    assert.equal((await runGit(repository, ["branch", "--list", gone.branch])).stdout.includes(gone.branch), true);
    await rm(gone.path, { recursive: true, force: true });
    assert.equal(await stat(gone.path).catch(() => undefined), undefined, "the checkout directory is already gone");

    const removal = await removeLaneWorktree({ repository, path: gone.path, branch: gone.branch, keepBranch: true });
    assert.equal(removal.removed, true);
    assert.deepEqual(removal.risks, []);
    assert.equal(removal.error, undefined);
    assert.equal(
      (await runGit(repository, ["rev-parse", "--verify", "--quiet", `refs/heads/${gone.branch}`])).code,
      0,
      "the branch left behind by the missing checkout is kept",
    );
    assert.equal(
      (await runGit(repository, ["worktree", "list", "--porcelain"])).stdout.includes(gone.path),
      false,
      "the stale worktree registration is pruned",
    );
    assert.equal((await runGit(repository, ["worktree", "list", "--porcelain"])).stdout.includes(path), true, "other lanes are untouched");
  } finally {
    await cleanup();
  }
});

test("a dirty worktree is refused without force and removed with it", async () => {
  const { repository, branch, path, cleanup } = await workspace();
  try {
    await writeFile(join(path, "README.md"), "changed in the lane\n", "utf8");
    await writeFile(join(path, "notes.txt"), "a new file\n", "utf8");

    const inspection = await inspectLaneWorktree({ repository, path, branch });
    assert.equal(inspection.dirty, true);
    assert.equal(inspection.changedFiles.includes("README.md"), true);
    assert.equal(inspection.changedFiles.includes("notes.txt"), true);
    assert.deepEqual(inspection.risks, ["dirty"]);

    const refused = await removeLaneWorktree({ repository, path, branch });
    assert.equal(refused.removed, false);
    assert.deepEqual(refused.risks, ["dirty"]);
    assert.equal(refused.error, undefined);
    assert.equal((await stat(path)).isDirectory(), true, "the checkout is still there");
    assert.ok((await runGit(repository, ["branch", "--list", branch])).stdout.includes(branch), "and so is the branch");

    const forced = await removeLaneWorktree({ repository, path, branch, force: true });
    assert.equal(forced.removed, true);
    assert.deepEqual(forced.risks, ["dirty"]);
    assert.equal(await stat(path).catch(() => undefined), undefined);
  } finally {
    await cleanup();
  }
});

test("an unpushed commit is refused without force and removed with it", async () => {
  const { repository, branch, path, cleanup } = await workspace();
  try {
    await writeFile(join(path, "notes.txt"), "committed in the lane\n", "utf8");
    for (const args of [["add", "."], ["commit", "-q", "-m", "lane work"]]) {
      assert.equal((await runGit(path, args)).code, 0, args.join(" "));
    }

    const inspection = await inspectLaneWorktree({ repository, path, branch });
    assert.equal(inspection.dirty, false);
    assert.equal(inspection.unpushedCommits, 1);
    assert.deepEqual(inspection.risks, ["unpushed"]);

    const refused = await removeLaneWorktree({ repository, path, branch });
    assert.equal(refused.removed, false);
    assert.deepEqual(refused.risks, ["unpushed"]);
    assert.equal((await stat(path)).isDirectory(), true);

    const forced = await removeLaneWorktree({ repository, path, branch, force: true });
    assert.equal(forced.removed, true);
    assert.equal(await stat(path).catch(() => undefined), undefined);
  } finally {
    await cleanup();
  }
});

test("a worktree that is dirty and ahead reports both risks, and a missing path is not an error", async () => {
  const { repository, branch, path, cleanup } = await workspace();
  try {
    await writeFile(join(path, "notes.txt"), "committed in the lane\n", "utf8");
    for (const args of [["add", "."], ["commit", "-q", "-m", "lane work"]]) {
      assert.equal((await runGit(path, args)).code, 0, args.join(" "));
    }
    await writeFile(join(path, "notes.txt"), "and changed again\n", "utf8");

    const inspection = await inspectLaneWorktree({ repository, path, branch });
    assert.equal(inspection.dirty, true);
    assert.equal(inspection.unpushedCommits, 1);
    assert.deepEqual(inspection.risks, ["dirty", "unpushed"]);

    const refused = await removeLaneWorktree({ repository, path, branch });
    assert.equal(refused.removed, false);
    assert.deepEqual(refused.risks, ["dirty", "unpushed"]);

    // A directory that is gone is not an error, and a clean branch left behind by it is deleted on removal.
    const ghostBranch = "factory/gone-lane";
    assert.equal((await runGit(repository, ["branch", ghostBranch, "main"])).code, 0);
    const gone = join(path, "not-there");
    const missing = await inspectLaneWorktree({ repository, path: gone, branch: ghostBranch });
    assert.deepEqual(missing, {
      path: gone,
      branch: ghostBranch,
      repository,
      missing: true,
      dirty: false,
      changedFiles: [],
      unpushedCommits: 0,
      risks: [],
    });
    const removal = await removeLaneWorktree({ repository, path: gone, branch: ghostBranch });
    assert.equal(removal.removed, true);
    assert.deepEqual(removal.risks, []);
    assert.equal(removal.error, undefined);
    assert.equal((await runGit(repository, ["branch", "--list", ghostBranch])).stdout.trim(), "", "the stale branch is gone");
  } finally {
    await cleanup();
  }
});

test("a missing checkout whose branch has unpushed commits risks losing them until forced", async () => {
  const { repository, branch, path, cleanup } = await workspace();
  try {
    await writeFile(join(path, "notes.txt"), "committed in the lane\n", "utf8");
    for (const args of [["add", "."], ["commit", "-q", "-m", "lane work"]]) {
      assert.equal((await runGit(path, args)).code, 0, args.join(" "));
    }
    await rm(path, { recursive: true, force: true });
    assert.equal(await stat(path).catch(() => undefined), undefined);

    const inspection = await inspectLaneWorktree({ repository, path, branch });
    assert.equal(inspection.missing, true);
    assert.equal(inspection.dirty, false);
    assert.deepEqual(inspection.changedFiles, []);
    assert.equal(inspection.unpushedCommits, 1, "the branch outlived the checkout and still holds a commit");
    assert.deepEqual(inspection.risks, ["unpushed"]);

    const refused = await removeLaneWorktree({ repository, path, branch });
    assert.equal(refused.removed, false);
    assert.deepEqual(refused.risks, ["unpushed"]);
    assert.equal(refused.error, undefined);
    assert.ok((await runGit(repository, ["branch", "--list", branch])).stdout.includes(branch), "the branch was kept");

    const forced = await removeLaneWorktree({ repository, path, branch, force: true });
    assert.equal(forced.removed, true);
    assert.deepEqual(forced.risks, ["unpushed"]);
    assert.equal(forced.error, undefined);
    assert.equal((await runGit(repository, ["branch", "--list", branch])).stdout.trim(), "", "the branch is deleted");
    assert.equal(
      (await runGit(repository, ["worktree", "list", "--porcelain"])).stdout.includes(path),
      false,
      "the stale worktree registration is pruned",
    );
  } finally {
    await cleanup();
  }
});

test("creating a lane worktree in a directory that is not a git repository is refused", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hui-factory-not-a-repo-"));
  try {
    await assert.rejects(
      () => createLaneWorktree({ repository: dir, title: "Nowhere", root: join(dir, "worktrees") }),
      WorktreeInputError,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
