import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { FACTORY_DISPATCH_TOOL, FACTORY_LANE_TOOLS } from "../agent-tools/factory.ts";
import { normalizeSettings } from "../hui-settings.ts";
import { DurableHost } from "./durable-host.ts";
import { factoryLaneToolRemovals, huiDurableTools, replayPolicy } from "./durable-tools.ts";

test("only HUI tools that just read rerun after a crash; every other one is reported as interrupted", () => {
  const tools = huiDurableTools({ invoke: async () => ({}) }).tools ?? [];
  const safe = tools.filter((tool) => tool.replay === "safe").map((tool) => tool.name).sort();
  assert.deepEqual(safe, ["agents_wait", "read_coordination", "session_transcript", "sessions_history", "sessions_list", "tool_output"]);
  for (const name of ["sessions_spawn", "sessions_send", "terminal", "browser", "secret_request", "present_media", "notify_user"]) {
    const tool = tools.find((each) => each.name === name);
    assert.ok(tool, name);
    assert.equal(tool.replay, "unsafe", name);
  }
});

test("the five Factory tools are offered by the Durable extension and marked unsafe to replay after a crash", () => {
  const tools = huiDurableTools({ invoke: async () => ({}) }).tools ?? [];
  for (const name of [...FACTORY_LANE_TOOLS, FACTORY_DISPATCH_TOOL]) {
    const tool = tools.find((each) => each.name === name);
    assert.ok(tool, `${name} is offered`);
    assert.equal(replayPolicy(name), "unsafe", `${name} is never replayed`);
    assert.equal(tool.replay, "unsafe", `${name} is never replayed`);
  }
});

test("a lane leader keeps the four leader tools, a node subagent keeps factory_node_done and factory_escalate, and every other conversation loses all five", () => {
  assert.deepEqual(factoryLaneToolRemovals("leader"), ["factory_node_done"]);
  const node = factoryLaneToolRemovals("node");
  assert.deepEqual(node, ["factory_advance", "factory_loop_back", "factory_record_artifact"], "a node subagent finishes or escalates and does nothing else");
  assert.ok(!node.includes("factory_escalate"), "a node subagent keeps factory_escalate");
  assert.ok(!node.includes("factory_node_done"), "a node subagent keeps factory_node_done");
  const none: string[] = factoryLaneToolRemovals("none");
  assert.ok(!none.includes(FACTORY_DISPATCH_TOOL), "factory_dispatch stays offered everywhere");
  assert.deepEqual(none, [...FACTORY_LANE_TOOLS]);
  assert.equal(none.length, 5);
});

test("the host's Factory lane-role lookup defaults to none, follows the injected lookup and hides the tools on failure", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-durable-lane-role-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const host = new DurableHost({
    dir,
    agentDir: dir,
    readSettings: async () => normalizeSettings(undefined),
  });
  assert.equal(await host.factoryLaneRoleFor("session-1"), "none", "no lookup answers none");
  host.setFactoryLaneRoleLookup(async (sessionId) => (sessionId === "leader" ? "leader" : sessionId === "node-1" ? "node" : "none"));
  assert.equal(await host.factoryLaneRoleFor("leader"), "leader");
  assert.equal(await host.factoryLaneRoleFor("node-1"), "node");
  assert.equal(await host.factoryLaneRoleFor("session-1"), "none");
  host.setFactoryLaneRoleLookup(async () => {
    throw new Error("registry unavailable");
  });
  assert.equal(await host.factoryLaneRoleFor("leader"), "none", "a failing lookup keeps the lane tools hidden");
  host.setFactoryLaneRoleLookup(async () => "something-else" as never);
  assert.equal(await host.factoryLaneRoleFor("leader"), "none", "an unknown role keeps the lane tools hidden");
});
