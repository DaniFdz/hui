/** Guards the web suite's shard matrix: the pull-request workflow and the nightly must slice it identically. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

const workflow = (name) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");

/** The `shard:` matrix of one job, or null when the job declares none. */
const matrixOf = (source, job) => {
  const start = source.indexOf(`\n  ${job}:`);
  assert.notEqual(start, -1, `the workflow declares a "${job}" job`);
  const match = source.slice(start).match(/^ {8}shard: (\[[^\n]+\])$/mu);
  return match === null ? null : JSON.parse(match[1]);
};

test("the nightly shards the web suite exactly as the pull-request workflow does", () => {
  const onPullRequest = matrixOf(workflow("e2e.yml"), "web");
  const nightly = matrixOf(workflow("nightly.yml"), "e2e");
  assert.ok(Array.isArray(onPullRequest), "e2e.yml declares a web shard matrix");
  assert.deepEqual(nightly, onPullRequest, "nightly.yml slices the suite the same way");
});

test("every shard of the matrix exists, is named once, and is the slice its step runs", () => {
  const suite = workflow("e2e.yml");
  const matrix = matrixOf(suite, "web");
  const total = matrix.length;
  assert.ok(total >= 2, `the suite is sharded, not run whole (${total} shard)`);
  assert.deepEqual(matrix, Array.from({ length: total }, (_, index) => `${index + 1}/${total}`));
  const job = suite.slice(suite.indexOf("\n  web:"));
  assert.match(job, /^ {6}- run: npm run e2e -- --shard \$\{\{ matrix\.shard \}\}$/mu);
});

test("e2e.yml emits one required `e2e` aggregator check on every pull request without paths-ignore", () => {
  const suite = workflow("e2e.yml");
  assert.doesNotMatch(suite, /^\s+paths-ignore:/mu, "paths-ignore would leave docs-only PRs stuck waiting on a required check");
  assert.match(suite, /^  changes:\n/mu, "a fast changes job decides whether web shards run");
  assert.match(suite, /^  e2e:\n/mu, "an e2e aggregator job reports one stable status check");
  assert.match(suite, /^    needs: \[changes, web\]$/mu);
  assert.match(suite, /^    if: \$\{\{ always\(\) && !cancelled\(\) \}\}$/mu);
});

test("test.yml and e2e.yml do not duplicate Nightly on pushes to main", () => {
  for (const name of ["test.yml", "e2e.yml"]) {
    const source = workflow(name);
    const pushBlock = source.match(/^  push:\n(?:    [^\n]+\n)+/mu)?.[0] ?? "";
    assert.ok(pushBlock.includes('"mobile/**"'), `${name} still validates mobile/** package branches`);
    assert.doesNotMatch(pushBlock, /\bmain\b/u, `${name} leaves main push validation to Nightly`);
  }
});

test("nightly publish runs in its own non-cancellable workflow and release-package does not shadow Nix's package check", () => {
  const nightly = workflow("nightly.yml");
  assert.doesNotMatch(nightly, /^  publish:\n/mu, "nightly.yml does not run publish under cancel-in-progress: true");
  const publish = workflow("nightly-publish.yml");
  assert.match(publish, /^  group: nightly-publish$/mu);
  assert.match(publish, /^  cancel-in-progress: false$/mu);
  assert.match(publish, /workflows: \["Nightly"\]/u);
  const release = workflow("release.yml");
  assert.doesNotMatch(release, /^  package:\n/mu, "release.yml does not reuse Nix's required `package` check context");
  assert.match(release, /^  release-package:\n/mu);
});

test("test.yml runs plain npm test without preloading dd-trace", () => {
  const source = workflow("test.yml");
  const codeLines = source.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n");
  assert.doesNotMatch(codeLines, /NODE_OPTIONS|dd-trace/u);
  assert.match(codeLines, /^ {6}- run: npm test$/mu);
});
