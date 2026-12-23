/**
 * The Factory tools' parameters against the calls the gateway clips rather than refuses. A verdict `reason` longer
 * than the store's own cap used to be refused by `factory_advance`/`factory_loop_back`'s schema, though the store
 * clips the same field and settles the call: a wasted model turn for a call the gateway would have accepted. So this
 * exercises the schema, and the store that clips, not a mock of either.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import { Value } from "typebox/value";

import { defaultPipeline } from "../factory/pipelines.ts";
import {
  FACTORY_LOOP_REASON_LIMIT,
  FACTORY_SUMMARY_LIMIT,
  completeStage,
  createLane,
  emptyFactoryState,
  loopTo,
  recordVerdict,
} from "../factory/state-machine.ts";
import type { FactoryContext } from "../factory/state-machine.ts";
import agentToolsExtension from "./agent-tools-extension.mjs";

type RegisteredTool = { name: string; parameters: unknown };

function registered(): Map<string, RegisteredTool> {
  const tools = new Map<string, RegisteredTool>();
  const pi = { registerTool: (tool: RegisteredTool) => { tools.set(tool.name, tool); } };
  agentToolsExtension(pi as unknown as Parameters<typeof agentToolsExtension>[0]);
  return tools;
}

const tools = registered();

/** A realistic over-long verdict reason: prose a leader would write, far past the store's clip. */
const overLongReason = "evidence: report.md records npm test exit 0 for every touched file and typecheck clean. ".repeat(6);
const overLongSummary = "the attempt wrote report.md and state.yaml and ran the unit suite to green. ".repeat(20);

assert.ok(overLongReason.length > FACTORY_LOOP_REASON_LIMIT * 1.5, `the sample reason is ${overLongReason.length} characters`);
assert.ok(overLongSummary.length > FACTORY_SUMMARY_LIMIT, `the sample summary is ${overLongSummary.length} characters`);

function accepts(name: string, call: Record<string, unknown>): void {
  const tool = tools.get(name);
  assert.ok(tool, `${name} is registered`);
  assert.equal(
    Value.Check(tool.parameters as never, call as never),
    true,
    `the schema refuses ${name} with a ${String(call["reason"] ?? call["summary"]).length}-character text`,
  );
}

test("a Factory tool accepts an over-long text the store clips instead of refusing it", () => {
  accepts("factory_advance", { lane: "lane-1", stage: "plan", reason: overLongReason });
  accepts("factory_loop_back", { lane: "lane-1", stage: "verify", reason: overLongReason });
  accepts("factory_node_done", { lane: "lane-1", stage: "plan", attempt: 1, summary: overLongSummary });
});

test("a Factory tool keeps a ceiling past the store's clip, so a runaway text is still refused", () => {
  for (const name of ["factory_advance", "factory_loop_back"]) {
    const tool = tools.get(name)!;
    const call = { lane: "lane-1", stage: "plan", reason: "x".repeat(2_001) };
    assert.equal(Value.Check(tool.parameters as never, call as never), false, `${name} refuses a 2001-character reason`);
  }
  const nodeDone = tools.get("factory_node_done")!;
  const summary = { lane: "lane-1", stage: "plan", attempt: 1, summary: "x".repeat(2_001) };
  assert.equal(Value.Check(nodeDone.parameters as never, summary as never), false, "factory_node_done refuses a 2001-character summary");
});

test("the store settles the over-long call and clips the text to its own cap", () => {
  let clock = 0;
  let id = 0;
  const ctx: FactoryContext = {
    now: () => new Date(Date.UTC(2024, 0, 1, 0, 0, 0) + (clock++) * 60_000),
    uuid: () => `id-${++id}`,
  };
  const state = emptyFactoryState();
  const lane = createLane(state, {
    title: "Fix the login form",
    prompt: "Make the login form accept a recovery code.",
    repoDir: "/repos/hui",
    cwd: "/worktrees/hui",
    pipeline: defaultPipeline(),
  }, ctx).value;

  const verdict = recordVerdict(state, { laneId: lane.id, stageId: "plan", decision: "advance", reason: overLongReason }, ctx);
  assert.equal(verdict.value.reason.length, FACTORY_LOOP_REASON_LIMIT, "the verdict reason is clipped, not refused");
  assert.equal(verdict.value.reason, overLongReason.slice(0, FACTORY_LOOP_REASON_LIMIT));

  const passed = completeStage(state, { laneId: lane.id, outcome: "passed", summary: overLongSummary }, ctx);
  assert.equal(passed.value.stageRuns.find((run) => run.stageId === "plan")?.summary?.length, FACTORY_SUMMARY_LIMIT);

  const planToVerify = completeStage(state, { laneId: lane.id, outcome: "passed" }, ctx).value;
  assert.equal(planToVerify.currentStageId, "verify");
  const looped = loopTo(state, { laneId: lane.id, reason: overLongReason }, ctx);
  assert.equal(looped.value.loopEvents.at(-1)?.reason.length, FACTORY_LOOP_REASON_LIMIT, "the loop reason is clipped, not refused");
  assert.equal(looped.value.currentStageId, "implement");
});
