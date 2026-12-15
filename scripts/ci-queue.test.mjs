/**
 * Guards the pull-request job budget under the account's 20 concurrent jobs: advisory phone work stays off
 * dependency pull requests, superseded runs cancel on their ref, and the web shard matrix leaves room for the rest.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";

const workflow = (name) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8");

/** One two-space-indented key's lines of a workflow's `on:` block, or "" when the trigger is absent. */
const trigger = (source, key) => {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => line === `  ${key}:`);
  if (start === -1) return "";
  const end = lines.findIndex((line, index) => index > start && /^ {0,2}\S/u.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
};

test("dependency-only changes do not wake Mobile's advisory emulator shards", () => {
  const mobile = workflow("mobile.yml");
  for (const event of ["pull_request", "push"]) {
    const block = trigger(mobile, event);
    assert.match(block, /paths:/u, `${event} filters Mobile by path`);
    assert.match(block, /"mobile\/\*\*"/u, `${event} still validates mobile changes`);
    assert.match(block, /"capacitor\.config\.ts"/u, `${event} still validates the Capacitor config`);
    assert.match(block, /"\.github\/workflows\/mobile\.yml"/u, `${event} still validates the workflow itself`);
    assert.doesNotMatch(block, /package(?:-lock)?\.json/u, `${event} does not spend the phone shards on a dependency bump`);
  }
});

test("Mobile WebKit runs on a schedule and dispatch, not on every pull request", () => {
  const webkit = workflow("mobile-webkit-phone.yml");
  assert.equal(trigger(webkit, "pull_request"), "");
  assert.equal(trigger(webkit, "push"), "");
  assert.match(trigger(webkit, "schedule"), /cron: "23 4 \* \* \*"/u);
  assert.match(trigger(webkit, "workflow_dispatch"), /scope:/u);
});

test("workflows that stack per push cancel a superseded run on the same ref", () => {
  for (const name of ["codeql.yml", "lockfile.yml", "pr-checks.yml"]) {
    const source = workflow(name);
    const block = source.match(/^concurrency:\n(?: {2}[^\n]+\n)+/mu)?.[0] ?? "";
    assert.match(block, /^ {2}group: [^\n]*github\.ref[^\n]*$/mu, `${name} groups runs by ref`);
    assert.match(block, /^ {2}cancel-in-progress: true$/mu, `${name} cancels the superseded run`);
  }
  assert.match(workflow("codeql.yml"), /github\.event_name == 'schedule' && github\.run_id/u, "a scheduled CodeQL scan is not cancelled by a push");

  const nix = workflow("nix.yml");
  const nixConcurrency = nix.match(/^concurrency:\n(?: {2}[^\n]+\n)+/mu)?.[0] ?? "";
  assert.match(nixConcurrency, /^ {2}group: nix-\$\{\{ inputs\.concurrency_group \|\| 'direct' \}\}-\$\{\{ github\.ref \}\}$/mu);
  assert.match(nixConcurrency, /^ {2}cancel-in-progress: true$/mu);

  const release = workflow("release.yml");
  const calledNix = release.slice(release.indexOf("\n  nix:"), release.indexOf("\n  # The phone app's release APK"));
  assert.match(calledNix, /uses: \.\/\.github\/workflows\/nix\.yml\n    with:\n      concurrency_group: release/u, "the release's Nix job keeps a group of its own");
  const plan = release.slice(release.indexOf("\n  plan:"), release.indexOf("\n    outputs:"));
  assert.match(plan, /^ {4}concurrency:\n(?: {6}#[^\n]*\n)* {6}group: release-plan-\$\{\{ github\.ref \}\}\n {6}cancel-in-progress: true$/mu, "a superseded release plan cancels");
  const publish = release.slice(release.indexOf("\n  publish:"));
  assert.match(publish, /group: publish-\$\{\{ needs\.plan\.outputs\.tag \}\}\n {6}cancel-in-progress: false/u, "publishing stays non-cancellable");
});

test("a pull request's web shards leave the account's 20-job budget to other workflows", () => {
  for (const name of ["e2e.yml", "nightly.yml"]) {
    const matrix = workflow(name).match(/^ {8}shard: (\[[^\n]+\])$/mu)?.[1];
    assert.ok(matrix, `${name} declares a shard matrix`);
    const shards = JSON.parse(matrix);
    assert.ok(shards.length <= 6, `${name} asks for ${shards.length} shards; the 20-job account cannot run more beside other work`);
  }
});
