/** The Factory's GitHub read: the pull request a lane's artifacts name, and what `gh pr view` reports for it against
 * a fake `gh` — the exact argument array, the states a pull request can answer, and every failure reported as one
 * clipped line instead of a throw. The gateway never writes to GitHub for a card: a pull request that is a draft,
 * ready, merged or closed is only ever read, so no `gh pr ready` or `gh pr merge` may run. */
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "vitest";

import { createGitHubPullRequestObserver, ghFailureLine, lanePullRequestUrl } from "./github-actions.ts";
import type { FactoryState } from "./state-machine.ts";

/** A fake `gh` that answers `pr view --json state,isDraft` from `$HUI_FAKE_GH_DIR/pr.json` and logs each call;
 * `viewBroken` makes the view answer something unreadable. Any other command is refused, so a write would fail the
 * test rather than pass quietly. */
const FAKE_GH = `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.env.HUI_FAKE_GH_DIR;
const args = process.argv.slice(2);
appendFileSync(join(dir, "calls.log"), args.join(" ") + "\\n");
if (args[0] !== "pr" || args[1] !== "view") {
  process.stderr.write("unsupported: " + args.join(" ") + "\\n");
  process.exit(2);
}
const state = JSON.parse(readFileSync(join(dir, "pr.json"), "utf8"));
if (state.viewBroken) {
  process.stdout.write("not json\\n");
  process.exit(0);
}
process.stdout.write(JSON.stringify({ state: state.state, isDraft: state.isDraft }) + "\\n");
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
  const port = createGitHubPullRequestObserver({ command: gh, env: { ...process.env, HUI_FAKE_GH_DIR: root } });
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

test("observe reads a draft, a ready, a merged and a closed pull request without writing anything to GitHub", async (t) => {
  const draft = await fixture(t, { isDraft: true });
  assert.deepEqual(await draft.port.observe({ prUrl: PR_URL }), { ok: true, state: "OPEN", draft: true, merged: false });
  assert.deepEqual(await draft.calls(), [`pr view ${PR_URL} --json state,isDraft`]);

  const ready = await fixture(t, { isDraft: false });
  assert.deepEqual(await ready.port.observe({ prUrl: PR_URL }), { ok: true, state: "OPEN", draft: false, merged: false });

  const merged = await fixture(t, { state: "MERGED", isDraft: false });
  assert.deepEqual(await merged.port.observe({ prUrl: PR_URL }), { ok: true, state: "MERGED", draft: false, merged: true });
  assert.deepEqual(await merged.calls(), [`pr view ${PR_URL} --json state,isDraft`], "a merged pull request is only read");

  const closed = await fixture(t, { state: "CLOSED", isDraft: false });
  assert.deepEqual(await closed.port.observe({ prUrl: PR_URL }), { ok: true, state: "CLOSED", draft: false, merged: false });
  assert.deepEqual(await closed.calls(), [`pr view ${PR_URL} --json state,isDraft`], "a closed pull request is only read");
});

test("an unreadable view answers ok: false with the reason rather than a state", async (t) => {
  const broken = await fixture(t, { viewBroken: true });
  assert.deepEqual(await broken.port.observe({ prUrl: PR_URL }), {
    ok: false,
    error: "gh pr view did not answer a pull request state.",
  });
});

test("a view gh refuses answers ok: false with gh's own clipped line", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "hui-factory-github-"));
  t.onTestFinished(() => rm(root, { recursive: true, force: true }));
  const gh = join(root, "gh");
  await writeFile(gh, `#!/bin/sh\nprintf 'X Could not resolve to a PullRequest with the number of 42.\\n' >&2\nexit 1\n`);
  await chmod(gh, 0o755);
  const port = createGitHubPullRequestObserver({ command: gh, env: { ...process.env, HUI_FAKE_GH_DIR: root } });
  assert.deepEqual(await port.observe({ prUrl: PR_URL }), {
    ok: false,
    error: "Could not resolve to a PullRequest with the number of 42.",
  });
});

test("a missing gh and a URL that is not a pull request are refused before anything runs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "hui-factory-github-"));
  t.onTestFinished(() => rm(root, { recursive: true, force: true }));
  const missing = createGitHubPullRequestObserver({ command: join(root, "no-gh"), env: { ...process.env, HUI_FAKE_GH_DIR: root } });
  const absent = await missing.observe({ prUrl: PR_URL });
  assert.equal(absent.ok, false);
  assert.match(absent.ok === false ? absent.error : "", /GitHub CLI \(gh\) is required/u);

  const { port, calls } = await fixture(t, {});
  const refused = await port.observe({ prUrl: "https://example.com/acme/widgets/pull/42" });
  assert.equal(refused.ok, false);
  assert.match(refused.ok === false ? refused.error : "", /Not an https:\/\/github\.com/u);
  assert.deepEqual(await calls(), [], "an unaccepted URL never reaches gh");
});
