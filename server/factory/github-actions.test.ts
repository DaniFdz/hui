/** The Factory's GitHub write actions: the pull request a lane's artifacts name, and what `mark-ready` and `merge` run
 * against a fake `gh` — the exact argument arrays, the read-back that decides whether a merge happened, and every
 * refusal reported as one clipped line instead of a throw. */
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "vitest";

import { createGitHubPullRequestActions, ghFailureLine, lanePullRequestUrl } from "./github-actions.ts";
import type { FactoryState } from "./state-machine.ts";

/** A fake `gh` that keeps one pull request's state in `$HUI_FAKE_GH_DIR/pr.json`, logs each call and fails a merge
 * when the state names a `mergeError`. `viewBroken` makes `gh pr view` answer something unreadable. */
const FAKE_GH = `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.env.HUI_FAKE_GH_DIR;
const args = process.argv.slice(2);
appendFileSync(join(dir, "calls.log"), args.join(" ") + "\\n");
const file = join(dir, "pr.json");
const read = () => JSON.parse(readFileSync(file, "utf8"));
const write = (state) => writeFileSync(file, JSON.stringify(state));
if (args[0] !== "pr") { process.stderr.write("unsupported: " + args.join(" ") + "\\n"); process.exit(2); }
const state = read();
if (args[1] === "view") {
  if (state.viewBroken) { process.stdout.write("not json\\n"); process.exit(0); }
  process.stdout.write(JSON.stringify({ state: state.state, isDraft: state.isDraft }) + "\\n");
  process.exit(0);
}
if (args[1] === "ready") {
  if (state.readyError) { process.stderr.write("X " + state.readyError + "\\n"); process.exit(1); }
  write({ ...state, isDraft: false });
  process.exit(0);
}
if (args[1] === "merge") {
  if (state.mergeError) { process.stderr.write("X " + state.mergeError + "\\n"); process.exit(1); }
  if (!state.mergeLeavesOpen) write({ ...state, state: "MERGED", isDraft: false });
  process.exit(0);
}
process.stderr.write("unsupported: " + args.join(" ") + "\\n");
process.exit(2);
`;

const PR_URL = "https://github.com/acme/widgets/pull/42";

async function fixture(t: TestContext, state: Record<string, unknown>) {
  const root = await mkdtemp(join(tmpdir(), "hui-factory-github-"));
  t.onTestFinished(() => rm(root, { recursive: true, force: true }));
  const gh = join(root, "gh");
  await writeFile(gh, FAKE_GH);
  await chmod(gh, 0o755);
  await writeFile(join(root, "pr.json"), JSON.stringify({ state: "OPEN", isDraft: true, ...state }));
  const calls = async (): Promise<string[]> => {
    const log = await readFile(join(root, "calls.log"), "utf8").catch(() => "");
    return log.split("\n").filter((line) => line !== "");
  };
  const port = createGitHubPullRequestActions({ command: gh, env: { ...process.env, HUI_FAKE_GH_DIR: root } });
  return { root, port, calls };
}

/** A ledger holding one lane's artifacts, in record order. */
function stateWithArtifacts(artifacts: FactoryState["artifacts"]): Pick<FactoryState, "artifacts"> {
  return { artifacts };
}

const artifact = (id: string, laneId: string, kind: FactoryState["artifacts"][number]["kind"], href?: string) => ({
  id, laneId, kind, label: id, ...(href !== undefined ? { href } : {}), createdAt: "2026-12-20T10:00:00.000Z",
});

test("lanePullRequestUrl takes the lane's newest pr artifact that is a GitHub pull request URL", () => {
  const state = stateWithArtifacts([
    artifact("a1", "lane-1", "pr", "https://github.com/acme/widgets/pull/41"),
    artifact("a2", "lane-1", "diff", "https://github.com/acme/widgets/pull/99"),
    artifact("a3", "lane-2", "pr", "https://github.com/acme/widgets/pull/50"),
    artifact("a4", "lane-1", "pr", "/tmp/local.patch"),
    artifact("a5", "lane-1", "pr", "https://github.com/acme/widgets/pull/42"),
    artifact("a6", "lane-1", "note"),
  ]);
  assert.equal(lanePullRequestUrl(state, "lane-1"), "https://github.com/acme/widgets/pull/42");
  assert.equal(lanePullRequestUrl(state, "lane-3"), undefined);
  assert.equal(lanePullRequestUrl(stateWithArtifacts([artifact("b1", "lane-1", "pr", "http://github.com/a/b/pull/1")]), "lane-1"), undefined);
});

test("ghFailureLine strips gh's marker, takes the first line and clips what is left", () => {
  assert.equal(ghFailureLine("", "X Pull request acme/widgets#42 is not mergeable.\nmore detail\n", "fallback"), "Pull request acme/widgets#42 is not mergeable.");
  assert.equal(ghFailureLine("stdout line\n", "", "fallback"), "stdout line");
  assert.equal(ghFailureLine("", "", "fallback"), "fallback");
  const long = ghFailureLine("", `X ${"x".repeat(400)}`, "fallback");
  assert.equal(long.length, 300);
  assert.ok(long.endsWith("…"));
});

test("mark-ready flips a draft ready and reads it back, running no merge", async (t) => {
  const { port, calls } = await fixture(t, { isDraft: true });
  const result = await port.perform({ action: "mark-ready", prUrl: PR_URL });
  assert.deepEqual(result, { ok: true, state: "OPEN", draft: false, merged: false });
  assert.deepEqual(await calls(), [
    `pr view ${PR_URL} --json state,isDraft`,
    `pr ready ${PR_URL}`,
    `pr view ${PR_URL} --json state,isDraft`,
  ]);
});

test("merge marks a draft ready first, merges with --squash --delete-branch, and only a MERGED read-back counts", async (t) => {
  const { port, calls } = await fixture(t, { isDraft: true });
  const result = await port.perform({ action: "merge", prUrl: PR_URL });
  assert.deepEqual(result, { ok: true, state: "MERGED", draft: false, merged: true });
  assert.deepEqual(await calls(), [
    `pr view ${PR_URL} --json state,isDraft`,
    `pr ready ${PR_URL}`,
    `pr merge ${PR_URL} --squash --delete-branch`,
    `pr view ${PR_URL} --json state,isDraft`,
  ]);
});

test("a merge on a pull request that is already ready runs no pr ready, and one already merged writes nothing", async (t) => {
  const ready = await fixture(t, { isDraft: false });
  assert.deepEqual(await ready.port.perform({ action: "merge", prUrl: PR_URL }), { ok: true, state: "MERGED", draft: false, merged: true });
  assert.deepEqual(await ready.calls(), [
    `pr view ${PR_URL} --json state,isDraft`,
    `pr merge ${PR_URL} --squash --delete-branch`,
    `pr view ${PR_URL} --json state,isDraft`,
  ]);

  const merged = await fixture(t, { state: "MERGED", isDraft: false });
  assert.deepEqual(await merged.port.perform({ action: "merge", prUrl: PR_URL }), { ok: true, state: "MERGED", draft: false, merged: true });
  assert.deepEqual(await merged.calls(), [`pr view ${PR_URL} --json state,isDraft`]);
});

test("a refused merge, a refused ready and a closed pull request each answer ok: false with GitHub's own words", async (t) => {
  const refused = await fixture(t, { isDraft: false, mergeError: "Pull request acme/widgets#42 is not mergeable: the base branch policy prohibits the merge." });
  assert.deepEqual(await refused.port.perform({ action: "merge", prUrl: PR_URL }), {
    ok: false,
    error: "Pull request acme/widgets#42 is not mergeable: the base branch policy prohibits the merge.",
    state: "OPEN",
    draft: false,
    merged: false,
  });
  assert.equal((await refused.calls()).length, 2, "a refused merge is not read back as merged");

  const notReady = await fixture(t, { isDraft: true, readyError: "Pull request #42 is already ready for review" });
  assert.deepEqual(await notReady.port.perform({ action: "mark-ready", prUrl: PR_URL }), {
    ok: false,
    error: "Pull request #42 is already ready for review",
    state: "OPEN",
    draft: true,
    merged: false,
  });

  const closed = await fixture(t, { state: "CLOSED", isDraft: false });
  assert.deepEqual(await closed.port.perform({ action: "merge", prUrl: PR_URL }), {
    ok: false,
    error: "GitHub reports the pull request closed without merging.",
    state: "CLOSED",
    draft: false,
    merged: false,
  });
  assert.deepEqual(await closed.calls(), [`pr view ${PR_URL} --json state,isDraft`]);
});

test("a merge command that leaves the pull request open is reported as not merged, and an unreadable view as an error", async (t) => {
  const leftOpen = await fixture(t, { isDraft: false, mergeLeavesOpen: true });
  assert.deepEqual(await leftOpen.port.perform({ action: "merge", prUrl: PR_URL }), {
    ok: false,
    error: "GitHub reports the pull request OPEN after the merge command.",
    state: "OPEN",
    draft: false,
    merged: false,
  });

  const broken = await fixture(t, { viewBroken: true });
  assert.deepEqual(await broken.port.perform({ action: "mark-ready", prUrl: PR_URL }), {
    ok: false,
    error: "gh pr view did not answer a pull request state.",
  });
});

test("a missing gh and a URL that is not a pull request are refused before anything runs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "hui-factory-github-"));
  t.onTestFinished(() => rm(root, { recursive: true, force: true }));
  const missing = createGitHubPullRequestActions({ command: join(root, "no-gh"), env: { ...process.env, HUI_FAKE_GH_DIR: root } });
  const absent = await missing.perform({ action: "merge", prUrl: PR_URL });
  assert.equal(absent.ok, false);
  assert.match(absent.ok === false ? absent.error : "", /GitHub CLI \(gh\) is required/u);

  const { port, calls } = await fixture(t, {});
  const refused = await port.perform({ action: "merge", prUrl: "https://example.com/acme/widgets/pull/42" });
  assert.equal(refused.ok, false);
  assert.match(refused.ok === false ? refused.error : "", /Not an https:\/\/github\.com/u);
  assert.deepEqual(await calls(), [], "an unaccepted URL never reaches gh");
});
