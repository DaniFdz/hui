/** The factory's worktrees against real git repositories: one checkout per lane on a `factory/` branch, the
 * inspection that reads its state (including the branch a missing checkout left behind), and a removal that refuses
 * to lose a dirty or unpushed worktree unless forced. */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { runGit } from "../git/worktrees.ts";
import type { GitRunner } from "../git/worktrees.ts";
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

/** A shared checkout whose remote branches moved ahead after its last fetch: `origin/main`, `origin/release/1.0` and
 * `origin/feature/x` in the shared checkout are stale while the bare origin holds the newer tips. */
async function remoteAheadWorkspace(): Promise<{
  dir: string;
  repository: string;
  root: string;
  oldMain: string;
  newMain: string;
  newRelease: string;
  newFeature: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), "hui-factory-remote-ahead-"));
  const repository = join(dir, "repo");
  const origin = join(dir, "origin.git");
  const publisher = join(dir, "publisher");
  const root = join(dir, "worktrees");
  await mkdir(repository, { recursive: true });
  const ok = async (cwd: string, args: string[]): Promise<string> => {
    const result = await runGit(cwd, args);
    assert.equal(result.code, 0, `${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["config", "user.email", "hui@example.invalid"],
    ["config", "user.name", "HUI tests"],
  ]) await ok(repository, args);
  await writeFile(join(repository, "README.md"), "main base\n", "utf8");
  await ok(repository, ["add", "."]);
  await ok(repository, ["commit", "-q", "-m", "main base"]);
  await ok(repository, ["checkout", "-q", "-b", "release/1.0"]);
  await writeFile(join(repository, "release.txt"), "release base\n", "utf8");
  await ok(repository, ["add", "."]);
  await ok(repository, ["commit", "-q", "-m", "release base"]);
  await ok(repository, ["checkout", "-q", "-b", "feature/x", "main"]);
  await writeFile(join(repository, "feature.txt"), "feature base\n", "utf8");
  await ok(repository, ["add", "."]);
  await ok(repository, ["commit", "-q", "-m", "feature base"]);
  await ok(repository, ["checkout", "-q", "main"]);
  await ok(dir, ["init", "-q", "--bare", origin]);
  await ok(repository, ["remote", "add", "origin", origin]);
  await ok(repository, ["push", "-q", "-u", "origin", "main"]);
  await ok(repository, ["push", "-q", "-u", "origin", "release/1.0"]);
  await ok(repository, ["push", "-q", "-u", "origin", "feature/x"]);
  await ok(repository, ["remote", "set-head", "origin", "main"]);
  const oldMain = await ok(repository, ["rev-parse", "origin/main"]);

  await ok(dir, ["clone", "-q", origin, publisher]);
  await ok(publisher, ["config", "user.email", "hui@example.invalid"]);
  await ok(publisher, ["config", "user.name", "HUI tests"]);
  await ok(publisher, ["checkout", "-q", "main"]);
  await writeFile(join(publisher, "README.md"), "main moved\n", "utf8");
  await ok(publisher, ["add", "."]);
  await ok(publisher, ["commit", "-q", "-m", "main moved"]);
  await ok(publisher, ["push", "-q", "origin", "main"]);
  const newMain = await ok(publisher, ["rev-parse", "HEAD"]);

  await ok(publisher, ["checkout", "-q", "-b", "release-update", "origin/release/1.0"]);
  await writeFile(join(publisher, "release.txt"), "release moved\n", "utf8");
  await ok(publisher, ["add", "."]);
  await ok(publisher, ["commit", "-q", "-m", "release moved"]);
  await ok(publisher, ["push", "-q", "origin", "HEAD:refs/heads/release/1.0"]);
  const newRelease = await ok(publisher, ["rev-parse", "HEAD"]);

  await ok(publisher, ["checkout", "-q", "-b", "feature-update", "origin/feature/x"]);
  await writeFile(join(publisher, "feature.txt"), "feature moved\n", "utf8");
  await ok(publisher, ["add", "."]);
  await ok(publisher, ["commit", "-q", "-m", "feature moved"]);
  await ok(publisher, ["push", "-q", "origin", "HEAD:refs/heads/feature/x"]);
  const newFeature = await ok(publisher, ["rev-parse", "HEAD"]);

  assert.equal(await ok(repository, ["rev-parse", "origin/main"]), oldMain, "the shared checkout's origin/main is stale");
  assert.notEqual(newMain, oldMain);
  return { dir, repository, root, oldMain, newMain, newRelease, newFeature, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/** A repository whose local `main` tracks `origin/main`, plus a publisher clone that can move the remote while the
 * local branch stays put, for the local-branch tracking rules. */
async function trackedLocalBranchWorkspace(): Promise<{
  dir: string;
  repository: string;
  origin: string;
  publisher: string;
  root: string;
  localMain: string;
  originMain: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await mkdtemp(join(tmpdir(), "hui-factory-tracked-main-"));
  const repository = join(dir, "repo");
  const origin = join(dir, "origin.git");
  const publisher = join(dir, "publisher");
  const root = join(dir, "worktrees");
  await mkdir(repository, { recursive: true });
  const ok = async (cwd: string, args: string[]): Promise<string> => {
    const result = await runGit(cwd, args);
    assert.equal(result.code, 0, `${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };
  for (const args of [
    ["init", "-q", "-b", "main"],
    ["config", "user.email", "hui@example.invalid"],
    ["config", "user.name", "HUI tests"],
  ]) await ok(repository, args);
  await writeFile(join(repository, "README.md"), "local base\n", "utf8");
  await ok(repository, ["add", "."]);
  await ok(repository, ["commit", "-q", "-m", "base"]);
  await ok(dir, ["init", "-q", "--bare", origin]);
  await ok(repository, ["remote", "add", "origin", origin]);
  await ok(repository, ["push", "-q", "-u", "origin", "main"]);
  await ok(repository, ["remote", "set-head", "origin", "main"]);
  await ok(dir, ["clone", "-q", origin, publisher]);
  await ok(publisher, ["checkout", "-q", "main"]);
  await ok(publisher, ["config", "user.email", "hui@example.invalid"]);
  await ok(publisher, ["config", "user.name", "HUI tests"]);
  const localMain = await ok(repository, ["rev-parse", "refs/heads/main"]);
  const originMain = await ok(repository, ["rev-parse", "refs/remotes/origin/main"]);
  return { dir, repository, origin, publisher, root, localMain, originMain, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/** Commit one file in `cwd`'s checked-out branch and answer the new commit's full SHA. */
async function commitFixtureFile(cwd: string, file: string, content: string, message: string): Promise<string> {
  await writeFile(join(cwd, file), content, "utf8");
  for (const args of [["add", "."], ["commit", "-q", "-m", message]]) {
    const result = await runGit(cwd, args);
    assert.equal(result.code, 0, `${args.join(" ")}: ${result.stderr}`);
  }
  const head = await runGit(cwd, ["rev-parse", "HEAD"]);
  assert.equal(head.code, 0);
  return head.stdout.trim();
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

    // A base ref naming a local branch that tracks origin/main is decided first: behind with no commits of its own,
    // it fetches and cuts from the upstream tip while the local branch itself is never moved.
    const pinned = await createLaneWorktree({ repository, title: "Pinned to local main", baseRef: "main", root });
    assert.equal(
      (await runGit(pinned.path, ["rev-parse", "HEAD"])).stdout.trim(),
      originMain,
      "an explicit local baseRef behind its upstream cuts from the fetched upstream tip",
    );
    assert.equal(pinned.baseFetch?.ok, true);
    assert.equal(pinned.baseFetch?.baseRef, "main");
    assert.equal(pinned.baseFetch?.remote, "origin");
    assert.equal(pinned.baseFetch?.branch, "main");
    assert.equal(pinned.baseFetch?.localBranch, "main");
    assert.equal(pinned.baseFetch?.usedRef, "origin/main");
    assert.equal(pinned.baseFetch?.behind, undefined);
    assert.equal(
      (await runGit(repository, ["rev-parse", "refs/heads/main"])).stdout.trim(),
      localMain,
      "the local branch itself is never moved",
    );
  } finally {
    await cleanup();
  }
});

test("a lane's remote default base is fetched before checkout so it starts at the moved origin tip", async () => {
  const { repository, root, oldMain, newMain, cleanup } = await remoteAheadWorkspace();
  try {
    const lane = await createLaneWorktree({ repository, title: "Fix the login form", root });
    const head = (await runGit(lane.path, ["rev-parse", "HEAD"])).stdout.trim();
    assert.equal(head, newMain, "the lane starts at the moved origin/main tip");
    assert.notEqual(head, oldMain, "not at the stale remote-tracking ref in the shared checkout");
    assert.deepEqual(lane.baseFetch, {
      attempted: true,
      ok: true,
      baseRef: "origin/main",
      remote: "origin",
      branch: "main",
    });
  } finally {
    await cleanup();
  }
});

test("a named remote base ref with a slash branch is fetched before checkout too", async () => {
  const { repository, root, newRelease, newFeature, cleanup } = await remoteAheadWorkspace();
  try {
    const release = await createLaneWorktree({ repository, title: "Release lane", baseRef: "origin/release/1.0", root });
    const releaseHead = (await runGit(release.path, ["rev-parse", "HEAD"])).stdout.trim();
    assert.equal(releaseHead, newRelease, "the lane starts at the moved origin/release/1.0 tip");
    assert.equal(release.baseFetch?.ok, true);
    assert.equal(release.baseFetch?.baseRef, "origin/release/1.0");
    assert.equal(release.baseFetch?.remote, "origin");
    assert.equal(release.baseFetch?.branch, "release/1.0");

    const feature = await createLaneWorktree({
      repository,
      title: "Feature lane",
      baseRef: "refs/remotes/origin/feature/x",
      root,
    });
    assert.equal(
      (await runGit(feature.path, ["rev-parse", "HEAD"])).stdout.trim(),
      newFeature,
      "a full refs/remotes/<remote>/<branch> base is fetched too",
    );
    assert.equal(feature.baseFetch?.remote, "origin");
    assert.equal(feature.baseFetch?.branch, "feature/x");
  } finally {
    await cleanup();
  }
});

test("a failed base fetch still cuts the lane from the local ref and reports the failure with its commit and date", async () => {
  const { dir, repository, root, oldMain, cleanup } = await remoteAheadWorkspace();
  try {
    assert.equal((await runGit(repository, ["remote", "set-url", "origin", join(dir, "missing.git")])).code, 0);
    const lane = await createLaneWorktree({ repository, title: "Old base lane", root });
    assert.equal((await runGit(lane.path, ["rev-parse", "HEAD"])).stdout.trim(), oldMain, "the lane falls back to the local ref");
    const baseFetch = lane.baseFetch;
    assert.ok(baseFetch, "the creation reports what the base fetch did");
    assert.equal(baseFetch.attempted, true);
    assert.equal(baseFetch.ok, false);
    assert.equal(baseFetch.baseRef, "origin/main");
    assert.equal(baseFetch.remote, "origin");
    assert.equal(baseFetch.branch, "main");
    assert.ok((baseFetch.error ?? "").trim() !== "", "the fetch failure is recorded");
    const shortCommit = (await runGit(lane.path, ["rev-parse", "--short", "HEAD"])).stdout.trim();
    const committedAt = (await runGit(lane.path, ["show", "-s", "--format=%cI", "HEAD"])).stdout.trim();
    assert.equal(baseFetch.commit, shortCommit, "the local commit is the lane's actual HEAD");
    assert.equal(baseFetch.committedAt, committedAt, "with that commit's committer date");
  } finally {
    await cleanup();
  }
});

test("a local base branch behind its upstream cuts from the fetched upstream tip without moving the branch", async () => {
  const h = await trackedLocalBranchWorkspace();
  try {
    const moved = await commitFixtureFile(h.publisher, "remote.txt", "remote moved\n", "remote moved");
    assert.equal((await runGit(h.publisher, ["push", "-q", "origin", "main"])).code, 0);
    const lane = await createLaneWorktree({ repository: h.repository, title: "Behind lane", baseRef: "main", root: h.root });
    assert.equal((await runGit(lane.path, ["rev-parse", "HEAD"])).stdout.trim(), moved, "the lane starts at the fetched upstream tip");
    assert.deepEqual(lane.baseFetch, {
      attempted: true,
      ok: true,
      baseRef: "main",
      remote: "origin",
      branch: "main",
      localBranch: "main",
      usedRef: "origin/main",
    });
    assert.equal((await runGit(h.repository, ["rev-parse", "refs/heads/main"])).stdout.trim(), h.localMain, "the local branch is never moved");
    assert.equal((await runGit(h.repository, ["rev-parse", "refs/remotes/origin/main"])).stdout.trim(), moved, "the fetch refreshed the remote-tracking ref");
  } finally {
    await h.cleanup();
  }
});

test("a local base branch ahead of its upstream cuts from its own commit with no behind report", async () => {
  const h = await trackedLocalBranchWorkspace();
  try {
    const local = await commitFixtureFile(h.repository, "local.txt", "local work\n", "local work");
    const lane = await createLaneWorktree({ repository: h.repository, title: "Ahead lane", baseRef: "main", root: h.root });
    assert.equal((await runGit(lane.path, ["rev-parse", "HEAD"])).stdout.trim(), local, "the lane includes the local own commit");
    assert.deepEqual(lane.baseFetch, {
      attempted: true,
      ok: true,
      baseRef: "main",
      remote: "origin",
      branch: "main",
      localBranch: "main",
    });
    assert.equal(lane.baseFetch?.behind, undefined, "an ahead-only local branch reports no divergence");
    assert.equal((await runGit(h.repository, ["rev-parse", "refs/heads/main"])).stdout.trim(), local);
    assert.equal((await runGit(h.repository, ["rev-parse", "refs/remotes/origin/main"])).stdout.trim(), h.originMain);
  } finally {
    await h.cleanup();
  }
});

test("a diverged local base branch starts from its own commit and reports how far behind its upstream it is", async () => {
  const h = await trackedLocalBranchWorkspace();
  try {
    const local = await commitFixtureFile(h.repository, "local.txt", "local work\n", "local work");
    const remote = await commitFixtureFile(h.publisher, "remote.txt", "remote work\n", "remote work");
    assert.equal((await runGit(h.publisher, ["push", "-q", "origin", "main"])).code, 0);
    const lane = await createLaneWorktree({ repository: h.repository, title: "Diverged lane", baseRef: "main", root: h.root });
    assert.equal((await runGit(lane.path, ["rev-parse", "HEAD"])).stdout.trim(), local, "the lane includes the local own commit");
    assert.equal(lane.baseFetch?.ok, true);
    assert.deepEqual(lane.baseFetch?.behind, { localBranch: "main", upstream: "origin/main", commits: 1 });
    const short = (await runGit(h.repository, ["rev-parse", "--short", local])).stdout.trim();
    const committedAt = (await runGit(h.repository, ["show", "-s", "--format=%cI", local])).stdout.trim();
    assert.equal(lane.baseFetch?.commit, short, "the report names the local short commit the lane started from");
    assert.equal(lane.baseFetch?.committedAt, committedAt, "and that commit's committer date");
    assert.equal((await runGit(h.repository, ["rev-parse", "refs/heads/main"])).stdout.trim(), local, "the local branch is not moved");
    assert.equal((await runGit(h.repository, ["rev-parse", "refs/remotes/origin/main"])).stdout.trim(), remote, "the fetch updated the remote-tracking ref");
  } finally {
    await h.cleanup();
  }
});

test("a tag named like a local base branch never shadows the branch the lane is cut from", async () => {
  const h = await trackedLocalBranchWorkspace();
  try {
    const local = await commitFixtureFile(h.repository, "local.txt", "local work\n", "local work");
    assert.equal((await runGit(h.repository, ["tag", "main", h.localMain])).code, 0);
    const bare = await runGit(h.repository, ["rev-parse", "main"]);
    assert.equal(bare.stdout.trim(), h.localMain, "the fixture's tag shadows local main by bare name");
    const lane = await createLaneWorktree({ repository: h.repository, title: "Tag shadowed branch lane", baseRef: "main", root: h.root });
    const head = (await runGit(lane.path, ["rev-parse", "HEAD"])).stdout.trim();
    assert.equal(head, local, "the lane starts at the local branch tip, not the tag");
    assert.notEqual(head, h.localMain, "the tag's older commit is not the base");
    assert.equal((await runGit(h.repository, ["rev-parse", "refs/heads/main"])).stdout.trim(), local, "the local branch is unchanged");
  } finally {
    await h.cleanup();
  }
});

test("a tag named like a remote-tracking base never shadows the fetched remote tip", async () => {
  const { repository, root, oldMain, newMain, cleanup } = await remoteAheadWorkspace();
  try {
    assert.equal((await runGit(repository, ["tag", "origin/main", oldMain])).code, 0);
    const bare = await runGit(repository, ["rev-parse", "origin/main"]);
    assert.equal(bare.stdout.trim(), oldMain, "the fixture's tag shadows origin/main by bare name");
    const lane = await createLaneWorktree({ repository, title: "Tag shadowed remote lane", baseRef: "origin/main", root });
    const head = (await runGit(lane.path, ["rev-parse", "HEAD"])).stdout.trim();
    assert.equal(head, newMain, "the lane starts at the fetched remote-tracking tip, not the tag");
    assert.notEqual(head, oldMain, "the tag's stale commit is not the base");
    assert.equal((await runGit(repository, ["rev-parse", "refs/tags/origin/main"])).stdout.trim(), oldMain, "the tag itself is untouched");
    assert.equal((await runGit(repository, ["rev-parse", "refs/remotes/origin/main"])).stdout.trim(), newMain, "the fetch updated the remote-tracking ref");
  } finally {
    await cleanup();
  }
});

test("a base ref with no remote-tracking upstream is cut as named and never fetched", async () => {
  const h = await trackedLocalBranchWorkspace();
  try {
    assert.equal((await runGit(h.repository, ["branch", "topic"])).code, 0);
    assert.equal((await runGit(h.repository, ["branch", "local-tracking"])).code, 0);
    assert.equal((await runGit(h.repository, ["branch", "--set-upstream-to=main", "local-tracking"])).code, 0);
    assert.equal((await runGit(h.repository, ["tag", "v1"])).code, 0);
    const fetchCalls: string[][] = [];
    const git: GitRunner = async (cwd, args, onProgress, options) => {
      if (args[0] === "fetch") fetchCalls.push([...args]);
      return runGit(cwd, args, onProgress, options);
    };
    for (const each of [
      { title: "Topic lane", baseRef: "topic" },
      { title: "Local tracking lane", baseRef: "local-tracking" },
      { title: "Tag lane", baseRef: "v1" },
      { title: "Commit lane", baseRef: h.localMain },
    ]) {
      const lane = await createLaneWorktree({ repository: h.repository, title: each.title, baseRef: each.baseRef, root: h.root, git });
      assert.equal((await runGit(lane.path, ["rev-parse", "HEAD"])).stdout.trim(), h.localMain, `${each.baseRef} resolves to the branch as it is`);
      assert.equal(lane.baseFetch, undefined, `${each.baseRef} reports no base fetch`);
    }
    assert.deepEqual(fetchCalls, [], "none of a local branch, a local upstream, a tag or a commit is fetched");
  } finally {
    await h.cleanup();
  }
});

test("a failed fetch of a tracked local branch falls back to the local branch and reports its commit and date", async () => {
  const h = await trackedLocalBranchWorkspace();
  try {
    const moved = await commitFixtureFile(h.publisher, "remote.txt", "remote moved\n", "remote moved");
    assert.equal((await runGit(h.publisher, ["push", "-q", "origin", "main"])).code, 0);
    assert.equal((await runGit(h.repository, ["remote", "set-url", "origin", join(h.dir, "missing.git")])).code, 0);
    const lane = await createLaneWorktree({ repository: h.repository, title: "Failed tracked fetch lane", baseRef: "main", root: h.root });
    assert.equal((await runGit(lane.path, ["rev-parse", "HEAD"])).stdout.trim(), h.localMain, "the lane falls back to the local branch");
    assert.notEqual(h.localMain, moved);
    const baseFetch = lane.baseFetch;
    assert.ok(baseFetch, "the creation reports the failed fetch");
    assert.equal(baseFetch.attempted, true);
    assert.equal(baseFetch.ok, false);
    assert.equal(baseFetch.baseRef, "main");
    assert.equal(baseFetch.remote, "origin");
    assert.equal(baseFetch.branch, "main");
    assert.equal(baseFetch.localBranch, "main");
    assert.ok((baseFetch.error ?? "").trim() !== "", "the fetch failure is recorded");
    const short = (await runGit(h.repository, ["rev-parse", "--short", h.localMain])).stdout.trim();
    const committedAt = (await runGit(h.repository, ["show", "-s", "--format=%cI", h.localMain])).stdout.trim();
    assert.equal(baseFetch.commit, short);
    assert.equal(baseFetch.committedAt, committedAt);
    assert.equal((await runGit(h.repository, ["rev-parse", "refs/heads/main"])).stdout.trim(), h.localMain, "the local branch was not moved");
    assert.equal((await runGit(h.repository, ["rev-parse", "refs/remotes/origin/main"])).stdout.trim(), h.originMain, "the failed fetch left the remote-tracking ref as it was");
  } finally {
    await h.cleanup();
  }
});

test("a local branch named like a remote-tracking ref stays local and is never fetched", async () => {
  const h = await trackedLocalBranchWorkspace();
  try {
    assert.equal((await runGit(h.repository, ["switch", "-q", "-c", "origin/feature"])).code, 0);
    const featureTip = await commitFixtureFile(h.repository, "feature.txt", "local branch named origin feature\n", "local origin feature");
    assert.equal((await runGit(h.repository, ["switch", "-q", "main"])).code, 0);
    const fetchCalls: string[][] = [];
    const git: GitRunner = async (cwd, args, onProgress, options) => {
      if (args[0] === "fetch") fetchCalls.push([...args]);
      return runGit(cwd, args, onProgress, options);
    };
    const lane = await createLaneWorktree({ repository: h.repository, title: "Shadow lane", baseRef: "origin/feature", root: h.root, git });
    assert.equal((await runGit(lane.path, ["rev-parse", "HEAD"])).stdout.trim(), featureTip);
    assert.equal(lane.baseFetch, undefined);
    assert.deepEqual(fetchCalls, [], "a local branch whose name looks like a remote ref is not fetched");
  } finally {
    await h.cleanup();
  }
});

test("remote revision expressions and wildcard base refs are never fetched", async () => {
  const h = await trackedLocalBranchWorkspace();
  try {
    const newer = await commitFixtureFile(h.repository, "newer.txt", "newer\n", "newer");
    assert.equal((await runGit(h.repository, ["push", "-q", "origin", "main"])).code, 0);
    assert.notEqual(newer, h.localMain);
    const fetchCalls: string[][] = [];
    const git: GitRunner = async (cwd, args, onProgress, options) => {
      if (args[0] === "fetch") fetchCalls.push([...args]);
      return runGit(cwd, args, onProgress, options);
    };
    const revision = await createLaneWorktree({ repository: h.repository, title: "Revision lane", baseRef: "origin/main~1", root: h.root, git });
    assert.equal((await runGit(revision.path, ["rev-parse", "HEAD"])).stdout.trim(), h.localMain, "origin/main~1 resolves like any revision");
    assert.equal(revision.baseFetch, undefined);
    await assert.rejects(
      () => createLaneWorktree({ repository: h.repository, title: "Wildcard lane", baseRef: "origin/*", root: h.root, git }),
      WorktreeInputError,
    );
    assert.deepEqual(fetchCalls, [], "neither a revision expression nor a wildcard is fetched");
  } finally {
    await h.cleanup();
  }
});

test("a dash-prefixed configured remote is passed after -- to git fetch", async () => {
  const h = await trackedLocalBranchWorkspace();
  try {
    const fetchCalls: string[][] = [];
    let fetchOptions: { timeoutMs?: number; env?: Record<string, string> } | undefined;
    const git: GitRunner = async (cwd, args, onProgress, options) => {
      if (args[0] === "remote" && args.length === 1) return { code: 0, stdout: "-evil\n", stderr: "" };
      if (args[0] === "rev-parse" && args[1] === "--verify" && args[2] === "--end-of-options"
        && (args[3] === "-evil/main^{commit}" || args[3] === "refs/remotes/-evil/main^{commit}")) {
        return { code: 0, stdout: `${h.localMain}\n`, stderr: "" };
      }
      if (args[0] === "fetch") {
        fetchCalls.push([...args]);
        fetchOptions = options;
        return { code: 0, stdout: "", stderr: "" };
      }
      return runGit(cwd, args, onProgress, options);
    };
    const lane = await createLaneWorktree({ repository: h.repository, title: "Dash remote lane", baseRef: "-evil/main", root: h.root, git });
    assert.deepEqual(fetchCalls, [["fetch", "--quiet", "--no-tags", "--", "-evil", "+refs/heads/main:refs/remotes/-evil/main"]]);
    assert.equal(fetchOptions?.env?.["GIT_TERMINAL_PROMPT"], "0");
    assert.equal(fetchOptions?.timeoutMs, 30_000);
    assert.equal(lane.baseFetch?.ok, true);
    assert.equal(lane.baseFetch?.remote, "-evil");
    assert.equal(lane.baseFetch?.branch, "main");
  } finally {
    await h.cleanup();
  }
});

test("linked worktrees serialize their base fetches on one common git dir queue", async () => {
  const { dir, repository, root, newMain, cleanup } = await remoteAheadWorkspace();
  const linked = join(dir, "linked");
  const added = await runGit(repository, ["worktree", "add", "-q", "-b", "linked-checkout", linked, "HEAD"]);
  assert.equal(added.code, 0, added.stderr);
  const starts: string[] = [];
  let active = 0;
  let peak = 0;
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let enteredFirst!: () => void;
  const firstEntered = new Promise<void>((resolve) => { enteredFirst = resolve; });
  let commonDirCalls = 0;
  let secondKeySeen!: () => void;
  const secondKey = new Promise<void>((resolve) => { secondKeySeen = resolve; });
  let fetchOptions: { timeoutMs?: number; env?: Record<string, string> } | undefined;
  const git: GitRunner = async (cwd, args, onProgress, options) => {
    if (args[0] === "rev-parse" && args[1] === "--git-common-dir") {
      const result = await runGit(cwd, args, onProgress, options);
      if (result.code === 0) {
        commonDirCalls += 1;
        if (commonDirCalls === 2) secondKeySeen();
      }
      return result;
    }
    if (args[0] === "fetch") {
      starts.push(args.join(" "));
      fetchOptions ??= options;
      active += 1;
      peak = Math.max(peak, active);
      try {
        if (starts.length === 1) {
          enteredFirst();
          await firstGate;
        }
        return await runGit(cwd, args, onProgress, options);
      } finally {
        active -= 1;
      }
    }
    return runGit(cwd, args, onProgress, options);
  };
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  const first = createLaneWorktree({ repository, title: "First lane", root, git });
  const second = createLaneWorktree({ repository: linked, title: "Second lane", root, git });
  try {
    const entered = await Promise.race([
      firstEntered.then(() => "fetch" as const),
      first.then(() => "no-fetch" as const, () => "failed" as const),
    ]);
    assert.equal(entered, "fetch", "the lane fetched its remote-tracking base before checkout");
    const reached = await Promise.race([
      secondKey.then(() => "key" as const),
      second.then(() => "settled" as const, () => "failed" as const),
    ]);
    assert.equal(reached, "key", "the linked worktree computed the shared queue key");
    await flush();
    await flush();
    assert.equal(starts.length, 1, "the linked lane waits for the first fetch");
    assert.equal(peak, 1, "only one fetch runs at a time");
    assert.equal(fetchOptions?.env?.["GIT_TERMINAL_PROMPT"], "0", "the fetch is non-interactive");
    assert.equal(fetchOptions?.timeoutMs, 30_000, "the fetch is bounded in time");
    releaseFirst();
    const [firstLane, secondLane] = await Promise.all([first, second]);
    assert.equal(starts.length, 2, "the linked lane fetched after the first finished");
    assert.equal(peak, 1, "fetches never overlapped");
    assert.equal(firstLane.baseFetch?.ok, true);
    assert.equal(secondLane.baseFetch?.ok, true);
    assert.equal((await runGit(firstLane.path, ["rev-parse", "HEAD"])).stdout.trim(), newMain);
    assert.equal((await runGit(secondLane.path, ["rev-parse", "HEAD"])).stdout.trim(), newMain);
  } finally {
    releaseFirst();
    const settled = await Promise.allSettled([first, second]);
    for (const entry of settled) {
      if (entry.status === "fulfilled") await entry.value.rollback().catch(() => undefined);
    }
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
