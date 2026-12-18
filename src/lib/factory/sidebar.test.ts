/** The Factory sidebar's pure helpers: picker options, the Quick Task payload and its validation, Agent Crew row
 * formatting, a memory badge, Chief's digest lines and a pipeline's stage summary. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { FactoryChiefContext, FactoryPipelineInfo, FactoryWorkerPool } from "../../api/schema/factory.ts";
import {
  chiefDigestLines,
  clipCrewText,
  contextLabel,
  contextPercent,
  formatBytes,
  formatMemoryBadge,
  formatTokens,
  groupOptions,
  pipelineOptions,
  pipelineStageSummary,
  poolOptions,
  quickTaskPayload,
  subagentStatusLabel,
} from "./sidebar.ts";

test("the pickers offer the pipelines, the pools and the groups the sidebar can pick", () => {
  const pipelines: FactoryPipelineInfo[] = [
    { name: "default-sdlc", description: "Plan, implement, verify", worktree: true, stages: [], source: "builtin" },
    { name: "hotfix", worktree: false, stages: [], source: "user" },
  ];
  assert.deepEqual(pipelineOptions(pipelines), [
    { value: "default-sdlc", label: "default-sdlc", description: "Plan, implement, verify" },
    { value: "hotfix", label: "hotfix" },
  ]);
  const pools: FactoryWorkerPool[] = [
    { name: "default", workers: ["local", "box-2"], strategy: "least-loaded" },
    { name: "quiet", workers: [], strategy: "first" },
  ];
  assert.deepEqual(poolOptions(pools), [
    { value: "default", label: "default", description: "local, box-2" },
    { value: "quiet", label: "quiet" },
  ]);
  assert.deepEqual(groupOptions(), [{ value: "default", label: "Default" }]);
  assert.deepEqual(groupOptions(["proj", "default", "alpha", "proj"]), [
    { value: "default", label: "Default" },
    { value: "alpha", label: "alpha" },
    { value: "proj", label: "proj" },
  ]);
});

test("a Quick Task needs a prompt, omits what was not picked, and defaults the group", () => {
  // Every body here is title-less: the gateway derives the lane's title from the prompt when `title` is omitted.
  assert.deepEqual(quickTaskPayload({ prompt: "   " }), { ok: false, error: "Describe the task the lane should do." });
  assert.equal(quickTaskPayload({ prompt: "x".repeat(16_001) }).ok, false);
  assert.deepEqual(quickTaskPayload({ prompt: "  Fix the flaky test  " }), {
    ok: true,
    request: { prompt: "Fix the flaky test", group: "default" },
  });
  assert.deepEqual(
    quickTaskPayload({ prompt: "Fix it", group: "proj", pipeline: "hotfix", pool: "quiet", worktree: false }),
    { ok: true, request: { prompt: "Fix it", group: "proj", pipeline: "hotfix", workerPool: "quiet", worktree: false } },
  );
  assert.deepEqual(
    quickTaskPayload({ prompt: "Fix it", group: "  ", pipeline: " ", pool: "" }),
    { ok: true, request: { prompt: "Fix it", group: "default" } },
    "a blank pipeline, pool or group never reaches the gateway",
  );
});

test("a crew row's status, context bar and clipped text read the way the sidebar draws them", () => {
  assert.equal(subagentStatusLabel("pending"), "Pending");
  assert.equal(subagentStatusLabel("running"), "Running");
  assert.equal(subagentStatusLabel("waiting_decision"), "Waiting");
  assert.equal(subagentStatusLabel("passed"), "Passed");
  assert.equal(subagentStatusLabel("failed"), "Failed");

  assert.equal(contextPercent({ used: 84_000, window: 200_000 }), 42);
  assert.equal(contextPercent({ used: 300, window: 200 }), 100, "an overfull window draws a full bar");
  assert.equal(contextPercent({ used: 1, window: 0 }), undefined);
  assert.equal(contextPercent(undefined), undefined);
  assert.equal(contextLabel({ used: 84_000, window: 200_000 }), "42% of 200k");
  assert.equal(contextLabel(undefined), "");
  assert.equal(formatTokens(900), "900");
  assert.equal(formatTokens(1_000_000), "1M");
  assert.equal(formatTokens(12_500), "12.5k");

  assert.equal(clipCrewText("  read\n the   tests  ", 40), "read the tests");
  assert.equal(clipCrewText("x".repeat(30), 10), "xxxxxxxxx…");
  assert.equal(clipCrewText(undefined), "");
});

test("a memory badge names the repository, the file size and the day it changed", () => {
  assert.equal(formatBytes(950), "950 B");
  assert.equal(formatBytes(2_458), "2.4 kB");
  assert.equal(formatBytes(1_258_291), "1.2 MB");
  assert.equal(formatMemoryBadge({ repo: "hui", bytes: 2_458, updatedAt: "2026-11-04T12:00:00Z" }), "hui · 2.4 kB · 2026-11-04");
  assert.equal(formatMemoryBadge({ repo: "hui", bytes: 2_458 }), "hui · 2.4 kB");
});

test("Chief's digest summary counts the lanes, the open cards and the memory files it read", () => {
  const context: FactoryChiefContext = {
    revision: 4,
    lanes: [],
    decisions: { open: 0, cards: [] },
    memory: [],
    text: "",
  };
  assert.deepEqual(chiefDigestLines(context), ["0 lanes in hand", "0 decisions waiting", "0 project memory files"]);
  const fuller: FactoryChiefContext = {
    ...context,
    lanes: [{ id: "l1", title: "One", group: "proj", repo: "hui", status: "running", loop: 0 }],
    decisions: { open: 1, cards: [] },
    memory: [{ repo: "hui", bytes: 10, head: "# hui" }],
  };
  assert.deepEqual(chiefDigestLines(fuller), ["1 lane in hand", "1 decision waiting", "1 project memory file"]);
});

test("a pipeline's stage summary names every stage in order", () => {
  const stages = ["plan", "implement", "verify", "review", "pr", "shepherd"].map((id) => ({
    id, skill: `factory-${id}`, maxRetries: 2,
  }));
  assert.equal(pipelineStageSummary({ stages }), "Plan → Impl → Verify → Review → PR → Shepherd");
  assert.equal(pipelineStageSummary({ stages: [] }), "");
});
