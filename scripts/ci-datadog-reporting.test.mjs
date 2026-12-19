/**
 * Guards that every workflow step that runs Vitest reports its tests and suites to Datadog Test Optimization, and that
 * the reporting cannot reintroduce the Vitest deadlock. The five Vitest steps of test.yml, nightly.yml and release.yml
 * preload dd-trace in no-worker-init mode (the tracer stays in Vitest's main process) and only when the repository's
 * `DD_API_KEY` secret is set, so a fork PR or local run never loads the tracer at all; they keep the flags that would
 * let Datadog change what CI runs off, and each reports under its own session name. A step that preloads dd-trace
 * through NODE_OPTIONS without that mode deadlocked `server/live-sessions.test.ts` and would again.
 *
 * Each step's env is read merged from the workflow, the job and the step, so a tracer preloaded one level up cannot
 * slip past, and a step's shell comments are stripped before its script is matched: a commented-out `npm test` is not
 * a Vitest step.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "vitest";
import { parse } from "yaml";

const workflowsDir = new URL("../.github/workflows/", import.meta.url);
const workflowNames = readdirSync(workflowsDir).filter((name) => name.endsWith(".yml")).sort();
const parsed = (name) => parse(readFileSync(new URL(name, workflowsDir), "utf8"));

/** The env a step runs with: the workflow's, then its job's, then its own, later ones winning as in Actions. */
const effectiveEnv = (workflow, job, step) => ({
  ...(workflow.env ?? {}),
  ...(job.env ?? {}),
  ...(step.env ?? {}),
});

/** Every step of every workflow, named by the workflow and job that hold it and carrying the env it runs with. */
const everyStep = workflowNames.flatMap((name) => {
  const workflow = parsed(name);
  return Object.entries(workflow.jobs ?? {}).flatMap(([jobName, job]) =>
    (job.steps ?? []).map((step) => ({ name, job: jobName, step, env: effectiveEnv(workflow, job, step) })),
  );
});

/** A `run` script without its shell comment lines, so a comment mentioning a command does not look like one. */
const codeOf = (run) =>
  run
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");

/**
 * A `run` script that invokes Vitest: `npm test`, `npm run test` or `vitest run` under any path prefix (`npx`,
 * `./node_modules/.bin/`). `npm run test:package` is not Vitest and must not match.
 */
const runsVitest = (run) =>
  /(?:^|[\s;&|])npm (?:run )?test(?:[\s;&|]|$)/u.test(codeOf(run)) ||
  /(?:^|[\s;&|/])vitest run\b/u.test(codeOf(run));
const vitestSteps = everyStep.filter(({ step }) => typeof step.run === "string" && runsVitest(step.run));

const WORKFLOWS_WITH_VITEST = ["nightly.yml", "release.yml", "test.yml"];
/**
 * The only preload a Vitest step may use. It is gated on the secret: with `DD_API_KEY` empty, as in a fork PR, a
 * Dependabot run or a local run, the tracer must never load — not even in a worker — because dd-trace's main process
 * refuses to initialize without a key and would leave every worker to initialize the tracer itself, the deadlock.
 */
const GATED_NODE_OPTIONS = "${{ secrets.DD_API_KEY != '' && '--import dd-trace/register.js -r dd-trace/ci/init' || '' }}";
/** Agentless reporting to the repository's Datadog secret, with every flag that could change what CI runs off. */
const REQUIRED_ENV = {
  "DD_CIVISIBILITY_AGENTLESS_ENABLED": "true",
  "DD_API_KEY": "${{ secrets.DD_API_KEY }}",
  "DD_ENV": "ci",
  "DD_EXPERIMENTAL_TEST_OPT_VITEST_NO_WORKER_INIT": "true",
  "DD_CIVISIBILITY_ITR_ENABLED": "false",
  "DD_CIVISIBILITY_EARLY_FLAKE_DETECTION_ENABLED": "false",
  "DD_CIVISIBILITY_FLAKY_RETRY_ENABLED": "false",
  "DD_TEST_MANAGEMENT_ENABLED": "false",
};
const SESSION_NAMES = [
  "hui-nightly-release-workflow",
  "hui-nightly-test",
  "hui-release-plan",
  "hui-release-test",
  "hui-test",
];

const labelOf = ({ name, job, step }) => `${name} ${job}: \`${step.run.trim().split("\n")[0]}\``;

test("every step that runs Vitest reports the run to Datadog in no-worker-init mode", () => {
  for (const entry of vitestSteps) {
    const label = labelOf(entry);
    const { env } = entry;
    assert.equal(
      env.NODE_OPTIONS,
      GATED_NODE_OPTIONS,
      `${label} preloads dd-trace only through the secret-gated NODE_OPTIONS: a run without the secret must never ` +
        "load the tracer, and with it set the tracer starts in Vitest's main process only, because the step sets " +
        "DD_EXPERIMENTAL_TEST_OPT_VITEST_NO_WORKER_INIT",
    );
    for (const [key, value] of Object.entries(REQUIRED_ENV)) {
      assert.equal(env[key], value, `${label} sets ${key}: ${value}`);
    }
    assert.equal(
      typeof env.DD_TEST_SESSION_NAME,
      "string",
      `${label} names the Datadog session it reports under`,
    );
    assert.ok(env.DD_TEST_SESSION_NAME.length > 0, `${label} names a non-empty Datadog session`);
  }
});

test("the guard finds every Vitest step, so it cannot pass having found none", () => {
  const scanned = [...new Set(vitestSteps.map(({ name }) => name))].sort();
  assert.deepEqual(
    scanned,
    WORKFLOWS_WITH_VITEST,
    `only ${WORKFLOWS_WITH_VITEST.join(", ")} run Vitest, out of the workflows scanned: ${workflowNames.join(", ")}`,
  );
  assert.equal(
    vitestSteps.length,
    SESSION_NAMES.length,
    `found every Vitest step in ${WORKFLOWS_WITH_VITEST.join(", ")}: ${vitestSteps.map(labelOf).join("; ")}`,
  );
  assert.deepEqual(
    vitestSteps.map(({ env }) => env.DD_TEST_SESSION_NAME).sort(),
    SESSION_NAMES,
    "each step reports under its own Datadog session name",
  );
});

test("a step that preloads dd-trace through NODE_OPTIONS keeps the no-worker-init mode", () => {
  // Deadlock guard: preloading dd-trace into Vitest 5 workers hung `server/live-sessions.test.ts` until the run hit
  // its timeout, so the tracer must stay in Vitest's main process wherever a step preloads it.
  const preloading = everyStep.filter(({ env }) => String(env.NODE_OPTIONS ?? "").includes("dd-trace"));
  assert.ok(
    preloading.length >= vitestSteps.length,
    `a Vitest step preloads the tracer through NODE_OPTIONS (${preloading.map(labelOf).join("; ")})`,
  );
  for (const entry of preloading) {
    assert.equal(
      entry.env.DD_EXPERIMENTAL_TEST_OPT_VITEST_NO_WORKER_INIT,
      "true",
      `${labelOf(entry)} preloads dd-trace, so it must set DD_EXPERIMENTAL_TEST_OPT_VITEST_NO_WORKER_INIT: "true"`,
    );
  }
});
