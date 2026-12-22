/** The five Factory agent tools: the four validated lane tools forward to the engine's handlers with the caller's
 * session, `factory_dispatch` writes a pending draft, and every one of them refuses while `labs.factory` is off. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import type { FactoryEngine } from "../factory/engine.ts";
import { FactoryStore } from "../factory/store.ts";
import { huiToolDefinitions } from "../runtimes/hui-tools.ts";
import { FACTORY_DISPATCH_TOOL, FACTORY_LANE_TOOLS, FACTORY_LEADER_TOOLS, dispatchFactoryTool } from "./factory.ts";

const root = await mkdtemp(join(tmpdir(), "hui-factory-tools-"));
afterAll(() => rm(root, { recursive: true, force: true }));

let stores = 0;
function newStore(): FactoryStore {
  let ids = 0;
  return new FactoryStore({
    file: join(root, `factory-${stores += 1}.json`),
    now: () => new Date("2026-05-01T09:00:00.000Z"),
    uuid: () => `draft-${ids += 1}`,
  });
}

const labs = (factory: boolean) => ({ labs: { denseObservability: false, detailedDebug: false, factory } });

type EngineCall = { handler: string; callerSessionId: string; params: Record<string, unknown> };

function fakeEngine() {
  const calls: EngineCall[] = [];
  const record = (handler: string) => async (callerSessionId: string, params: Record<string, unknown>) => {
    calls.push({ handler, callerSessionId, params });
    return { ok: true as const, handler };
  };
  const engine: Pick<FactoryEngine, "advanceStage" | "loopBack" | "recordArtifact" | "escalate" | "nodeDone"> = {
    advanceStage: record("advanceStage"),
    loopBack: record("loopBack"),
    recordArtifact: record("recordArtifact"),
    escalate: record("escalate"),
    nodeDone: record("nodeDone"),
  };
  return { engine, calls };
}

test("each lane tool forwards the caller session, action and params to its engine handler", async () => {
  const { engine, calls } = fakeEngine();
  const dispatch = dispatchFactoryTool({ engine, store: newStore(), settings: async () => labs(true) });
  const advance = { lane: "lane-1", stage: "plan", reason: "checks recorded in report.md are green" };
  const loopBack = { lane: "lane-1", stage: "verify", reason: "lint failed on two files" };
  const artifact = { lane: "lane-1", stage: "plan", kind: "note", label: "Chose option A", text: "Reversible detail." };
  const escalate = {
    lane: "lane-1",
    stage: "plan",
    tier: 3,
    title: "Schema change needs approval",
    question: "May this lane change the session format?",
    options: [{ id: "yes", label: "Allow it", recommended: true }, { id: "no", label: "Keep it" }],
    recommendation: "Allow it; the change is additive.",
  };

  assert.deepEqual(await dispatch("leader-1", "factory_advance", advance), { ok: true, handler: "advanceStage" });
  assert.deepEqual(await dispatch("leader-1", "factory_loop_back", loopBack), { ok: true, handler: "loopBack" });
  assert.deepEqual(await dispatch("leader-1", "factory_record_artifact", artifact), { ok: true, handler: "recordArtifact" });
  assert.deepEqual(await dispatch("leader-1", "factory_escalate", escalate), { ok: true, handler: "escalate" });
  assert.deepEqual(calls, [
    { handler: "advanceStage", callerSessionId: "leader-1", params: advance },
    { handler: "loopBack", callerSessionId: "leader-1", params: loopBack },
    { handler: "recordArtifact", callerSessionId: "leader-1", params: artifact },
    { handler: "escalate", callerSessionId: "leader-1", params: escalate },
  ]);
});

test("a refusal the engine settles reaches the caller unchanged", async () => {
  const refusal = { ok: false as const, code: "wrong_caller", error: "Only the lane's leader conversation may call this tool." };
  const engine: Pick<FactoryEngine, "advanceStage" | "loopBack" | "recordArtifact" | "escalate" | "nodeDone"> = {
    advanceStage: async () => refusal,
    loopBack: async () => refusal,
    recordArtifact: async () => refusal,
    escalate: async () => refusal,
    nodeDone: async () => refusal,
  };
  const dispatch = dispatchFactoryTool({ engine, store: newStore(), settings: async () => labs(true) });
  assert.deepEqual(await dispatch("other-session", "factory_advance", { lane: "lane-1", stage: "plan", reason: "r" }), refusal);
});

test("malformed arguments settle as invalid_request without touching the engine or the store", async () => {
  const { engine, calls } = fakeEngine();
  const store = newStore();
  const dispatch = dispatchFactoryTool({ engine, store, settings: async () => labs(true) });
  const cases: Array<[string, unknown]> = [
    ["factory_advance", null],
    ["factory_advance", ["lane", "stage"]],
    ["factory_advance", "not an object"],
    ["factory_advance", { stage: "plan", reason: "r" }],
    ["factory_advance", { lane: "lane-1", stage: "  ", reason: "r" }],
    ["factory_loop_back", { lane: "lane-1" }],
    ["factory_record_artifact", { lane: "lane-1", kind: "note", label: "Note" }],
    ["factory_escalate", { lane: 7, stage: "plan" }],
    ["factory_dispatch", null],
  ];
  for (const [action, params] of cases) {
    const result = await dispatch("session-1", action, params);
    assert.equal(result.ok, false, `${action} ${JSON.stringify(params)}`);
    if (result.ok === false) {
      assert.equal(result.code, "invalid_request", `${action} ${JSON.stringify(params)}`);
      assert.ok(result.error.length > 0);
    }
  }
  assert.deepEqual(calls, []);
  assert.deepEqual((await store.read()).drafts, []);
});

test("an unknown Factory action settles as unknown_action", async () => {
  const { engine, calls } = fakeEngine();
  const dispatch = dispatchFactoryTool({ engine, store: newStore(), settings: async () => labs(true) });
  const result = await dispatch("session-1", "factory_teleport", { lane: "lane-1", stage: "plan" });
  assert.equal(result.ok, false);
  if (result.ok === false) assert.equal(result.code, "unknown_action");
  assert.deepEqual(calls, []);
});

test("factory_dispatch names labs.factory while the setting is off and stores nothing", async () => {
  const { engine, calls } = fakeEngine();
  const store = newStore();
  const dispatch = dispatchFactoryTool({ engine, store, settings: async () => labs(false) });
  const result = await dispatch("session-1", FACTORY_DISPATCH_TOOL, { title: "Fix the login form", spec: "Accept a recovery code." });
  assert.equal(result.ok, false);
  if (result.ok === false) {
    assert.equal(result.code, "factory_disabled");
    assert.match(result.error, /labs\.factory/u);
  }
  assert.deepEqual((await store.read()).drafts, []);
  assert.deepEqual(calls, []);
});

test("every Factory tool refuses factory_disabled naming labs.factory while the setting is off, touching neither engine nor store", async () => {
  const { engine, calls } = fakeEngine();
  const store = newStore();
  const dispatch = dispatchFactoryTool({ engine, store, settings: async () => labs(false) });
  const calls_: Array<[string, Record<string, unknown>]> = [
    ["factory_advance", { lane: "lane-1", stage: "plan", reason: "Fine." }],
    ["factory_loop_back", { lane: "lane-1", stage: "plan", reason: "Failed." }],
    ["factory_record_artifact", { lane: "lane-1", stage: "plan", kind: "note", label: "Note", text: "Body." }],
    ["factory_escalate", { lane: "lane-1", stage: "plan", tier: 3, title: "T", question: "Q?", recommendation: "R.", options: [{ id: "a", label: "A", recommended: true }] }],
    [FACTORY_DISPATCH_TOOL, { title: "Fix the login form", spec: "Accept a recovery code." }],
  ];
  for (const [action, params] of calls_) {
    const result = await dispatch("leader-1", action, params);
    assert.equal(result.ok, false, action);
    if (result.ok === false) {
      assert.equal(result.code, "factory_disabled", action);
      assert.match(result.error, /labs\.factory/u, action);
    }
  }
  assert.deepEqual(calls, [], "no lane tool reached the engine while the preview is off");
  const state = await store.read();
  assert.deepEqual(state.drafts, [], "no draft was recorded while the preview is off");
  assert.deepEqual(state.lanes, []);
});

test("factory_dispatch records a pending draft sourced from the calling session and starts no lane", async () => {
  const { engine, calls } = fakeEngine();
  const store = newStore();
  const dispatch = dispatchFactoryTool({ engine, store, settings: async () => labs(true) });
  const result = await dispatch("session-1", FACTORY_DISPATCH_TOOL, {
    title: "Fix the login form",
    spec: "Make the login form accept a recovery code.",
    group: "checkout",
    pipeline: "default-sdlc",
    pool: "builders",
  });
  assert.equal(result.ok, true);
  const state = await store.read();
  assert.equal(state.lanes.length, 0, "a dispatch never starts a lane");
  assert.equal(state.drafts.length, 1);
  const draft = state.drafts[0]!;
  assert.equal(draft.status, "pending");
  assert.equal(draft.sourceSessionId, "session-1");
  assert.equal(draft.title, "Fix the login form");
  assert.equal(draft.spec, "Make the login form accept a recovery code.");
  assert.equal(draft.group, "checkout");
  assert.equal(draft.pipeline, "default-sdlc");
  assert.equal(draft.pool, "builders");
  assert.deepEqual(calls, []);
  assert.equal(result.ok, true);
  if (result.ok === true) {
    assert.equal(result.draftId, draft.id);
    assert.equal(result.title, draft.title);
    assert.equal(result.group, "checkout");
    assert.equal(result.pipeline, "default-sdlc");
    assert.equal(result.pool, "builders");
    assert.equal(result.status, "pending");
    assert.match(String(result.message), /confirmation/u);
  }

  const minimal = await dispatch("session-2", FACTORY_DISPATCH_TOOL, { title: "Tidy the docs", spec: "Fix the broken links." });
  assert.equal(minimal.ok, true);
  if (minimal.ok === true) {
    assert.equal(minimal.group, "default");
    assert.equal("pipeline" in minimal, false);
    assert.equal("pool" in minimal, false);
  }
  const second = (await store.read()).drafts.find((each) => each.title === "Tidy the docs");
  assert.equal(second?.sourceSessionId, "session-2");
  assert.equal(second?.group, "default");
});

test("factory_dispatch enforces the draft's title, spec and field bounds", async () => {
  const { engine } = fakeEngine();
  const store = newStore();
  const dispatch = dispatchFactoryTool({ engine, store, settings: async () => labs(true) });
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ title: " ", spec: "Spec" }, /title is required/u],
    [{ title: "x".repeat(201), spec: "Spec" }, /title must be at most 200/u],
    [{ title: "Title", spec: "" }, /spec is required/u],
    [{ title: "Title", spec: "x".repeat(16_001) }, /spec must be at most 16000/u],
    [{ title: "Title", spec: "Spec", group: 5 }, /group must be text/u],
    [{ title: "Title", spec: "Spec", pipeline: "x".repeat(101) }, /pipeline must be at most 100/u],
    [{ title: "Title", spec: "Spec", pool: 3 }, /pool must be text/u],
  ];
  for (const [params, message] of cases) {
    const result = await dispatch("session-1", FACTORY_DISPATCH_TOOL, params);
    assert.equal(result.ok, false, JSON.stringify(params));
    if (result.ok === false) {
      assert.equal(result.code, "invalid_request");
      assert.match(result.error, message);
    }
  }
  assert.deepEqual((await store.read()).drafts, []);
  const atLimit = await dispatch("session-1", FACTORY_DISPATCH_TOOL, { title: "t".repeat(200), spec: "s".repeat(16_000) });
  assert.equal(atLimit.ok, true, "the exact limits are accepted");
});

test("the extension declares the five Factory tools with their prompts and parameter shapes", () => {
  const tools = huiToolDefinitions();
  for (const name of [...FACTORY_LANE_TOOLS, FACTORY_DISPATCH_TOOL]) {
    const tool = tools.find((each) => each.name === name);
    assert.ok(tool, `${name} is declared`);
    assert.ok(tool.promptSnippet && tool.promptSnippet.length > 0, `${name} has a prompt snippet`);
    assert.ok(tool.promptGuidelines && tool.promptGuidelines.length > 0, `${name} has prompt guidelines`);
  }
  const dispatch = tools.find((each) => each.name === FACTORY_DISPATCH_TOOL)!;
  assert.match(dispatch.description, /labs\.factory/u);
  assert.match(dispatch.promptGuidelines?.join(" ") ?? "", /pending draft/u);
  const dispatchSchema = dispatch.parameters as { required?: string[] } | undefined;
  assert.deepEqual([...(dispatchSchema?.required ?? [])].sort(), ["spec", "title"]);
  for (const name of FACTORY_LEADER_TOOLS) {
    const tool = tools.find((each) => each.name === name)!;
    const guidelines = tool.promptGuidelines?.join(" ") ?? "";
    assert.match(guidelines, /Factory lane leader/u, `${name} says it is for a Factory lane leader`);
    const schema = tool.parameters as { required?: string[] };
    assert.ok(schema.required?.includes("lane"), `${name} requires lane`);
    assert.ok(schema.required?.includes("stage"), `${name} requires stage`);
  }
  const nodeDone = tools.find((each) => each.name === "factory_node_done")!;
  assert.match(nodeDone.promptGuidelines?.join(" ") ?? "", /Factory node worker/u);
  const nodeDoneSchema = nodeDone.parameters as { required?: string[] };
  for (const field of ["lane", "stage", "attempt"]) {
    assert.ok(nodeDoneSchema.required?.includes(field), `factory_node_done requires ${field}`);
  }
  const verdictSchema = tools.find((each) => each.name === "factory_advance")!.parameters as { required?: string[] };
  assert.ok(verdictSchema.required?.includes("reason"), "factory_advance requires reason");
  const escalateSchema = tools.find((each) => each.name === "factory_escalate")!.parameters as { required?: string[] };
  for (const field of ["tier", "title", "question", "options", "recommendation", "whatChanged", "whyBlocked"]) {
    assert.ok(escalateSchema.required?.includes(field), `factory_escalate requires ${field}`);
  }
  const questionsSchema = (escalateSchema as { properties?: Record<string, { maxItems?: number }> }).properties?.["questions"];
  assert.equal(questionsSchema?.maxItems, 8, "factory_escalate accepts at most 8 questions");
});
