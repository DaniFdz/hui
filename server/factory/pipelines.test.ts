/** The factory's pipelines: the built-in default, the snake_case YAML a user writes, strict validation that names
 * the file, and the order the built-in, user, repository, group and per-run layers override each other in. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import {
  DEFAULT_PIPELINE_NAME,
  PipelineValidationError,
  defaultPipeline,
  isLegacyBuiltinPipeline,
  listPipelines,
  parsePipelineYaml,
  pipelineToYaml,
  resolvePipeline,
  resolvePipelineWithSource,
  upgradeLegacyBuiltinPipeline,
  validatePipeline,
} from "./pipelines.ts";
import type { FactoryPipeline } from "./pipelines.ts";

async function workspace(): Promise<{ dir: string; configDir: string; repoDir: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "hui-factory-pipelines-"));
  const configDir = join(dir, "config");
  const repoDir = join(dir, "repo");
  await mkdir(join(configDir, "pipelines"), { recursive: true });
  await mkdir(repoDir, { recursive: true });
  return { dir, configDir, repoDir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

const MINIMAL = [
  "name: quick-fix",
  "stages:",
  "  - id: implement",
  "    skill: factory-implement",
  "  - id: verify",
  "    skill: factory-verify",
  "    loop_to: implement",
  "    max_retries: 2",
  "",
].join("\n");

test("the built-in pipeline runs plan, implement, verify, review, pr and shepherd with its loop budgets", () => {
  const pipeline = defaultPipeline();
  assert.equal(pipeline.name, DEFAULT_PIPELINE_NAME);
  assert.equal(pipeline.worktree, true);
  assert.deepEqual(pipeline.stages.map((stage) => stage.id), ["plan", "implement", "verify", "review", "pr", "shepherd"]);
  assert.deepEqual(pipeline.stages.map((stage) => stage.skill), [
    "factory-plan", "factory-implement", "factory-verify", "factory-review", "factory-pr", "factory-shepherd",
  ]);
  assert.deepEqual(pipeline.stages.map((stage) => stage.route), [
    "planner", "worker", "verifier", "reviewer", "worker", "reviewer",
  ], "every built-in stage names a route the staff pack offers, so a fresh install can spawn every node");
  // The built-in is an ordinary pipeline: its routes survive a YAML round trip like a user file's.
  assert.deepEqual(
    parsePipelineYaml(pipelineToYaml(pipeline), { routeNames: ["planner", "worker", "verifier", "reviewer"] }),
    defaultPipeline(),
  );
  const plan = pipeline.stages[0]!;
  assert.equal(plan.silent, true, "planning runs without asking the operator anything");
  assert.equal(plan.loopTo, "plan", "a failed plan retries itself inside its budget");
  assert.equal(plan.maxRetries, 3);
  const implement = pipeline.stages[1]!;
  assert.equal(implement.loopTo, "implement", "a failed implement attempt gets a fresh worker inside its budget");
  assert.equal(implement.maxRetries, 3);
  const verify = pipeline.stages[2]!;
  assert.equal(verify.loopTo, "implement");
  assert.equal(verify.maxRetries, 3);
  const review = pipeline.stages[3]!;
  assert.equal(review.loopTo, "implement");
  assert.equal(review.maxRetries, 2);
  const pr = pipeline.stages[4]!;
  assert.equal(pr.loopTo, "implement", "a moved base, stale change or red check at pr loops back to implement");
  assert.equal(pr.maxRetries, 3);
  const shepherd = pipeline.stages[5]!;
  assert.equal(shepherd.route, "reviewer", "the shepherd keeps the reviewer route");
  assert.equal(shepherd.loopTo, "implement", "a failed shepherd pass loops back to implement instead of ending the lane");
  assert.equal(shepherd.maxRetries, 3, "the shepherd carries the default retry budget of 3");

  pipeline.stages[0]!.skill = "changed";
  assert.equal(defaultPipeline().stages[0]!.skill, "factory-plan", "each call hands back its own copy");
});

test("both previous built-in default-sdlc snapshots are matched exactly, never by name, and upgraded to the current one", () => {
  // The snapshot shipped before the early-stage retries: shepherd loops back, plan/implement/pr name no loop_to.
  const previous = defaultPipeline();
  delete previous.stages[0]!.loopTo;
  delete previous.stages[1]!.loopTo;
  delete previous.stages[4]!.loopTo;
  assert.equal(isLegacyBuiltinPipeline(previous), true, "the snapshot before the early-stage retries is recognized");
  assert.deepEqual(upgradeLegacyBuiltinPipeline(previous), defaultPipeline(), "the upgrade is the current built-in pipeline");

  // The earliest snapshot: neither early-stage retries nor the shepherd's loop_to.
  const legacy = structuredClone(previous);
  delete legacy.stages[5]!.loopTo;
  assert.equal(isLegacyBuiltinPipeline(legacy), true, "the earliest built-in snapshot is recognized too");
  assert.deepEqual(upgradeLegacyBuiltinPipeline(legacy), defaultPipeline(), "both snapshots upgrade to the current built-in");

  assert.equal(isLegacyBuiltinPipeline(defaultPipeline()), false, "the current built-in is not a legacy snapshot");
  assert.equal(upgradeLegacyBuiltinPipeline(defaultPipeline()), undefined, "a current lane is left alone");

  const retuned = structuredClone(legacy);
  retuned.stages[5]!.maxRetries = 2;
  assert.equal(upgradeLegacyBuiltinPipeline(retuned), undefined, "one changed field is no longer the snapshot");
  const described = { ...structuredClone(legacy), description: "The operator's own default." };
  assert.equal(upgradeLegacyBuiltinPipeline(described), undefined, "a changed description is not the snapshot either");
  const earlyRetuned = structuredClone(previous);
  earlyRetuned.stages[0]!.loopTo = "plan";
  assert.equal(upgradeLegacyBuiltinPipeline(earlyRetuned), undefined, "a previous snapshot with an early loop changed is not a snapshot");
  assert.equal(isLegacyBuiltinPipeline({ name: DEFAULT_PIPELINE_NAME }), false, "a bare name is not the snapshot");
  assert.equal(upgradeLegacyBuiltinPipeline(undefined), undefined, "nothing stored is never the snapshot");
});

test("a custom pipeline named default-sdlc is never treated as a built-in snapshot or rewritten", () => {
  const custom = parsePipelineYaml([
    "name: default-sdlc",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "",
  ].join("\n"));
  assert.equal(custom.name, DEFAULT_PIPELINE_NAME);
  assert.equal(isLegacyBuiltinPipeline(custom), false, "a custom pipeline named default-sdlc is not the built-in");
  assert.equal(upgradeLegacyBuiltinPipeline(custom), undefined, "the operator's own default-sdlc is never rewritten");
});

test("a stage may name itself in loop_to", () => {
  const pipeline = parsePipelineYaml([
    "name: self-retry",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "    loop_to: implement",
    "    max_retries: 2",
    "",
  ].join("\n"));
  assert.equal(pipeline.stages[0]!.loopTo, "implement");
  assert.equal(pipeline.stages[0]!.maxRetries, 2);
  assert.deepEqual(parsePipelineYaml(pipelineToYaml(pipeline)), pipeline);
});

test("a minimal pipeline file parses with its defaults applied", () => {
  const pipeline = parsePipelineYaml(MINIMAL, { source: "quick-fix.yaml" });
  assert.equal(pipeline.name, "quick-fix");
  assert.equal(pipeline.worktree, true, "a lane gets a worktree unless the pipeline says otherwise");
  assert.deepEqual(pipeline.stages, [
    { id: "implement", skill: "factory-implement", maxRetries: 3 },
    { id: "verify", skill: "factory-verify", loopTo: "implement", maxRetries: 2 },
  ]);
  assert.deepEqual(
    parsePipelineYaml(MINIMAL, { source: "quick-fix.yaml", routeNames: ["planner"] }).stages,
    pipeline.stages,
    "a stage that names no route is accepted, and the leader lets it inherit its own model",
  );
});

test("every snake_case key a stage may set round-trips through YAML", () => {
  const source = [
    "name: full-kitchen",
    "description: A pipeline that uses every stage key.",
    "worker_pool: builders",
    "worktree: false",
    "stages:",
    "  - id: plan",
    "    skill: factory-plan",
    "    route: planner",
    "    silent: true",
    "    artifacts: [plan]",
    "  - id: implement",
    "    skill: factory-implement",
    "    routes: [coder, backup]",
    "    fanout: 4",
    "    arena: true",
    "  - id: verify",
    "    skill: factory-verify",
    "    loop_to: implement",
    "    max_retries: 9",
    "    model: anthropic/claude-sonnet-4",
    "    reads:",
    "      - SPEC.md",
    "      - docs/api.md",
    "",
  ].join("\n");
  const pipeline = parsePipelineYaml(source, { source: "full.yaml", routeNames: ["planner", "coder", "backup"] });
  assert.equal(pipeline.description, "A pipeline that uses every stage key.");
  assert.equal(pipeline.workerPool, "builders");
  assert.equal(pipeline.worktree, false);
  assert.deepEqual(pipeline.stages[0], { id: "plan", skill: "factory-plan", route: "planner", maxRetries: 3, silent: true, artifacts: ["plan"] });
  assert.deepEqual(pipeline.stages[1], { id: "implement", skill: "factory-implement", routes: ["coder", "backup"], maxRetries: 3, fanout: 4, arena: true });
  assert.deepEqual(pipeline.stages[2], { id: "verify", skill: "factory-verify", loopTo: "implement", maxRetries: 9, model: "anthropic/claude-sonnet-4", reads: ["SPEC.md", "docs/api.md"] });
  assert.deepEqual(parsePipelineYaml(pipelineToYaml(pipeline), { source: "full.yaml", routeNames: ["planner", "coder", "backup"] }), pipeline);
  assert.match(pipelineToYaml(pipeline), /^    model: anthropic\/claude-sonnet-4$/mu, "the model is written back as `model:`");
});

test("a stage's `model:` takes a provider/id model and refuses a bad one, naming the file and the field", () => {
  const withModel = (model: string): string => [
    "name: pinned",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    `    model: ${model}`,
    "",
  ].join("\n");
  const parsed = parsePipelineYaml(withModel("openai/gpt-5"), { source: "pinned.yaml" });
  assert.equal(parsed.stages[0]!.model, "openai/gpt-5");
  assert.equal(parsed.stages[0]!.route, undefined, "a model-pinned stage names no route");
  // A model name is a raw `provider/id`, never one of Settings' route names, so the route vocabulary does not apply.
  assert.equal(
    parsePipelineYaml(withModel("openai/gpt-5"), { source: "pinned.yaml", routeNames: ["planner"] }).stages[0]!.model,
    "openai/gpt-5",
    "a model is not checked against the configured route names",
  );
  assert.throws(
    () => parsePipelineYaml(withModel("opus"), { source: "/tmp/pinned.yaml" }),
    (error: unknown) => error instanceof PipelineValidationError
      && error.message.includes("/tmp/pinned.yaml")
      && /stages\[0\]\.model must use provider\/id format/u.test(error.message),
  );
  assert.throws(
    () => parsePipelineYaml(withModel("\"\""), { source: "/tmp/pinned.yaml" }),
    /stages\[0\]\.model must be a provider\/id model name/u,
  );
  assert.throws(
    () => parsePipelineYaml(withModel("provider with space/model"), { source: "/tmp/pinned.yaml" }),
    /stages\[0\]\.model must use provider\/id format/u,
  );
});

test("a stage may name a route or a model, never both", () => {
  const besideRoute = [
    "name: both",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "    route: worker",
    "    model: openai/gpt-5",
    "",
  ].join("\n");
  assert.throws(
    () => parsePipelineYaml(besideRoute, { source: "/tmp/both.yaml", routeNames: ["worker"] }),
    (error: unknown) => error instanceof PipelineValidationError
      && error.message.includes("/tmp/both.yaml")
      && /stages\[0\]\.model cannot be set beside route or routes/u.test(error.message),
  );
  const besideRoutes = [
    "name: both",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "    routes: [worker, reviewer]",
    "    model: openai/gpt-5",
    "",
  ].join("\n");
  assert.throws(
    () => parsePipelineYaml(besideRoutes, { source: "/tmp/both.yaml", routeNames: ["worker", "reviewer"] }),
    (error: unknown) => error instanceof PipelineValidationError
      && error.message.includes("/tmp/both.yaml")
      && /stages\[0\]\.model cannot be set beside route or routes/u.test(error.message),
  );
});

test("a stage's reads list the paths its node is handed, and a bad one names the file", () => {
  const pipeline = parsePipelineYaml([
    "name: read-first",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "    reads: [SPEC.md, AGENTS.md, docs/api.md]",
    "",
  ].join("\n"), { source: "read-first.yaml" });
  assert.deepEqual(pipeline.stages[0]!.reads, ["SPEC.md", "AGENTS.md", "docs/api.md"]);
  assert.equal(pipelineToYaml(pipeline).includes("reads:"), true, "reads is written back to the file");

  const bad = (source: string): string => {
    let caught: unknown;
    try {
      parsePipelineYaml(source, { source: "bad.yaml" });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof PipelineValidationError);
    assert.match(caught.message, /bad\.yaml/u);
    return caught.message;
  };
  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    reads: SPEC.md\n"), /reads must be a list of paths/u);
  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    reads: [\"\"]\n"), /reads\[0\] must not be empty/u);
  assert.match(bad(`name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    reads: ["${"x".repeat(501)}"]\n`), /reads\[0\] must be at most 500 characters/u);
  assert.match(
    bad(`name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    reads: [${Array.from({ length: 65 }, (_, index) => `p${index}`).join(", ")}]\n`),
    /reads names at most 64 paths/u,
  );
  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    reads: [42]\n"), /reads\[0\] must be a string/u);
});

test("a stage may loop to itself, and to an earlier stage", () => {
  const pipeline = parsePipelineYaml([
    "name: self-loop",
    "stages:",
    "  - id: implement",
    "    skill: factory-implement",
    "    loop_to: implement",
    "    max_retries: 1",
    "  - id: verify",
    "    skill: factory-verify",
    "    loop_to: implement",
    "",
  ].join("\n"));
  assert.equal(pipeline.stages[0]!.loopTo, "implement");
  assert.equal(pipeline.stages[1]!.loopTo, "implement");
});

test("a bad pipeline file is refused with an error that names the file", () => {
  const bad = (source: string, options: { routeNames?: readonly string[] } = {}) => {
    let caught: unknown;
    try {
      parsePipelineYaml(source, { source: "bad.yaml", ...options });
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof PipelineValidationError, "a bad pipeline throws PipelineValidationError");
    assert.equal(caught.name, "PipelineValidationError");
    assert.match(caught.message, /bad\.yaml/u, "the message names the file it came from");
    return caught.message;
  };

  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\nextra: 1\n"), /unknown key "extra"/u);
  assert.match(bad("name: quick\nworkerPool: builders\nstages:\n  - id: a\n    skill: factory-plan\n"), /unknown key "workerPool"/u, "YAML is snake_case");
  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    retries: 2\n"), /unknown key "retries"/u);
  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\n  - id: a\n    skill: factory-verify\n"), /used twice/u);
  assert.match(bad("name: quick\nstages:\n  - id: \"\"\n    skill: factory-plan\n"), /non-empty lowercase id/u);
  assert.match(bad("name: quick\nstages: []\n"), /non-empty list/u);
  assert.match(bad("name: Quick Fix\nstages:\n  - id: a\n    skill: factory-plan\n"), /lowercase slug/u);
  assert.match(bad("name: quick\nworktree: yes\nstages:\n  - id: a\n    skill: factory-plan\n"), /must be true or false/u);
  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    loop_to: b\n  - id: b\n    skill: factory-verify\n"), /unknown or later stage "b"/u);
  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    loop_to: nowhere\n"), /unknown or later stage "nowhere"/u);
  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    max_retries: 11\n"), /between 0 and 10/u);
  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    max_retries: -1\n"), /between 0 and 10/u);
  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    max_retries: 1.5\n"), /integer/u);
  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    fanout: 17\n"), /between 1 and 16/u);
  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    route: ghost\n", { routeNames: ["planner"] }), /unknown route "ghost"/u);
  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    routes: [planner, ghost]\n", { routeNames: ["planner"] }), /unknown route "ghost"/u);
  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    route: Planner\n", { routeNames: ["Planner"] }), /lowercase slug/u);
  assert.match(bad("name: quick\nstages:\n  - id: a\n"), /skill must be a lowercase slug/u);
  assert.match(bad("just a string\n"), /must hold a mapping/u);
  assert.match(bad("name: [unclosed\n"), /invalid YAML/u);
  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    silent: \"yes\"\n"), /must be true or false/u);
  assert.match(bad("name: quick\nstages:\n  - id: a\n    skill: factory-plan\n    artifacts: plan\n"), /must be a list/u);
});

test("the in-memory validator refuses the same shapes without a file to name", () => {
  assert.throws(() => validatePipeline({ name: "quick", stages: [] }), PipelineValidationError);
  assert.throws(() => validatePipeline({ name: "quick", worktree: true }), PipelineValidationError);
  assert.throws(() => validatePipeline({ name: "quick", stages: [{ id: "a", skill: "factory-plan" }], unknownKey: true }), PipelineValidationError);
  assert.throws(() => validatePipeline("not a pipeline"), PipelineValidationError);
  const validated = validatePipeline({ name: "quick", stages: [{ id: "a", skill: "factory-plan" }] });
  assert.deepEqual(validated, { name: "quick", worktree: true, stages: [{ id: "a", skill: "factory-plan", maxRetries: 3 }] });
});

test("built-in, user files and the repository pipeline layer in that order", async () => {
  const { configDir, repoDir, cleanup } = await workspace();
  try {
    await writeFile(join(configDir, "pipelines", "01-user.yaml"), [
      "name: shared",
      "description: From the first user file.",
      "stages:",
      "  - id: implement",
      "    skill: factory-implement",
      "",
    ].join("\n"));
    await writeFile(join(configDir, "pipelines", "02-override.yaml"), [
      "name: shared",
      "description: From the second user file, which wins by file order.",
      "stages:",
      "  - id: verify",
      "    skill: factory-verify",
      "",
    ].join("\n"));
    await writeFile(join(configDir, "pipelines", "10-replace-default.yaml"), [
      "name: default-sdlc",
      "description: The operator's own default.",
      "stages:",
      "  - id: implement",
      "    skill: factory-implement",
      "",
    ].join("\n"));
    await writeFile(join(configDir, "pipelines", "notes.txt"), "not a pipeline");
    await mkdir(join(repoDir, ".hui"), { recursive: true });
    await writeFile(join(repoDir, ".hui", "factory.yaml"), [
      "name: shared",
      "description: From the repository, which wins over both.",
      "stages:",
      "  - id: implement",
      "    skill: factory-implement",
      "  - id: pr",
      "    skill: factory-pr",
      "",
    ].join("\n"));

    const listed = await listPipelines({ configDir, repoDir });
    assert.deepEqual(listed.map((entry) => `${entry.pipeline.name}:${entry.source}`), ["default-sdlc:user", "shared:repo"]);
    assert.equal(listed[0]!.pipeline.description, "The operator's own default.");
    assert.equal(listed[1]!.pipeline.description, "From the repository, which wins over both.");

    assert.equal((await resolvePipeline({ configDir })).description, "The operator's own default.", "the user file replaces the built-in default");
    assert.equal((await resolvePipeline({ configDir, repoDir, name: "shared" })).stages.length, 2);
    assert.equal((await resolvePipeline({ configDir, repoDir: join(repoDir, "elsewhere"), name: "shared" })).description, "From the second user file, which wins by file order.");
    assert.equal((await resolvePipeline({ configDir, name: "default-sdlc", groupBinding: "shared" })).description, "From the second user file, which wins by file order.", "a group binding outranks an explicit name");
    assert.equal((await resolvePipeline({ configDir, repoDir, groupBinding: "shared", override: DEFAULT_PIPELINE_NAME })).name, "default-sdlc", "a per-run override outranks the group binding");
    assert.deepEqual((await listPipelines({ configDir, groupBinding: "shared" })).length, 2, "a binding that still resolves lists what the group can pick");
    await assert.rejects(() => listPipelines({ configDir, groupBinding: "deleted-pipeline" }), (error: unknown) =>
      error instanceof PipelineValidationError && /Unknown pipeline bound to the group: deleted-pipeline/u.test(error.message));
  } finally {
    await cleanup();
  }
});

test("a fresh install resolves only the built-in, and an unknown name is an error", async () => {
  const { configDir, cleanup } = await workspace();
  try {
    const listed = await listPipelines({ configDir });
    assert.deepEqual(listed.map((entry) => [entry.pipeline.name, entry.source]), [[DEFAULT_PIPELINE_NAME, "builtin"]]);
    assert.equal((await resolvePipeline({ configDir })).name, DEFAULT_PIPELINE_NAME);
    await assert.rejects(() => resolvePipeline({ configDir, name: "does-not-exist" }), PipelineValidationError);
    await assert.rejects(() => resolvePipeline({ configDir, override: "does-not-exist" }), PipelineValidationError);
    await assert.rejects(() => resolvePipeline({ configDir, groupBinding: "does-not-exist" }), PipelineValidationError);
  } finally {
    await cleanup();
  }
});

test("an inline override patches the chosen pipeline and is validated like a file", async () => {
  const { configDir, cleanup } = await workspace();
  try {
    const patched = await resolvePipeline({
      configDir,
      override: { workerPool: "builders", worktree: false, description: "Run on the build pool." },
    });
    assert.equal(patched.name, DEFAULT_PIPELINE_NAME);
    assert.equal(patched.workerPool, "builders");
    assert.equal(patched.worktree, false);
    assert.equal(patched.description, "Run on the build pool.");
    assert.deepEqual(patched.stages.map((stage) => stage.id), defaultPipeline().stages.map((stage) => stage.id));

    const retuned = await resolvePipeline({
      configDir,
      // A partial stage as a route reads it from JSON: the fields it does not restate come from the base stage.
      override: { stages: [{ id: "implement", skill: "factory-implement" }, { id: "verify", skill: "factory-verify", maxRetries: 5 }] } as unknown as Partial<FactoryPipeline>,
    });
    assert.deepEqual(retuned.stages.map((stage) => stage.id), ["implement", "verify"]);
    assert.equal(retuned.stages[1]!.maxRetries, 5, "the override field wins");
    assert.equal(retuned.stages[1]!.loopTo, "implement", "the base stage keeps the fields the override does not restate");

    await assert.rejects(
      () => resolvePipeline({ configDir, override: { stages: [{ id: "verify", skill: "factory-verify", maxRetries: 3, route: "ghost" }] }, routeNames: ["planner"] }),
      /unknown route "ghost"/u,
    );
  } finally {
    await cleanup();
  }
});

test("the source-aware resolver names the user file, repository file, override and built-in without changing payloads", async () => {
  const { configDir, repoDir, cleanup } = await workspace();
  try {
    const userFile = join(configDir, "pipelines", "quick.yaml");
    await writeFile(userFile, [
      "name: quick",
      "stages:",
      "  - id: implement",
      "    skill: factory-implement",
      "",
    ].join("\n"));
    const repoFile = join(repoDir, ".hui", "factory.yaml");
    await mkdir(join(repoDir, ".hui"), { recursive: true });
    await writeFile(repoFile, [
      "name: repo-flow",
      "stages:",
      "  - id: plan",
      "    skill: factory-plan",
      "",
    ].join("\n"));

    const listed = await listPipelines({ configDir, repoDir });
    assert.equal(listed.find((entry) => entry.source === "builtin")?.file, undefined, "the built-in carries no file");
    assert.equal(listed.find((entry) => entry.pipeline.name === "quick")?.file, userFile);
    assert.equal(listed.find((entry) => entry.pipeline.name === "repo-flow")?.file, repoFile);

    const builtin = await resolvePipelineWithSource({ configDir });
    assert.equal(builtin.pipeline.name, DEFAULT_PIPELINE_NAME);
    assert.equal(builtin.source, `built-in pipeline ${DEFAULT_PIPELINE_NAME}`);
    const user = await resolvePipelineWithSource({ configDir, name: "quick" });
    assert.equal(user.source, userFile);
    const repo = await resolvePipelineWithSource({ configDir, repoDir, name: "repo-flow" });
    assert.equal(repo.source, repoFile);
    assert.equal(repo.pipeline.name, "repo-flow");
    const inline = await resolvePipelineWithSource({ configDir, override: { description: "Patched." } });
    assert.equal(inline.source, `pipeline override for ${DEFAULT_PIPELINE_NAME}`);
    assert.equal(inline.pipeline.description, "Patched.");
    // The older resolver still answers the pipeline alone.
    assert.equal((await resolvePipeline({ configDir, name: "quick" })).name, "quick");
  } finally {
    await cleanup();
  }
});

test("a user file that cannot be used fails the list and the resolution that reads it", async () => {
  const { configDir, cleanup } = await workspace();
  try {
    const file = join(configDir, "pipelines", "broken.yaml");
    await writeFile(file, "name: broken\nstages: []\n");
    await assert.rejects(() => listPipelines({ configDir }), (error: unknown) => {
      assert.ok(error instanceof PipelineValidationError);
      assert.ok(error.message.includes(file), "the error names the file");
      return true;
    });
    await assert.rejects(() => resolvePipeline({ configDir }), PipelineValidationError);
  } finally {
    await cleanup();
  }
});
