/** `submit_plan`: the plan a session states, the row it writes and the card it raises — or, in full-auto, the record
 * that starts the work without waiting for anyone. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import type { DurableAsk } from "../api/coordination.ts";
import { CoordinationStore } from "../coordination/store.ts";
import { PLAN_OPTIONS, PlanInputError, Plans, planDigest, type PlanSession } from "./plans.ts";

const root = await mkdtemp(join(tmpdir(), "hui-plans-"));
afterAll(() => rm(root, { recursive: true, force: true }));

let counter = 0;
const newStore = () => new CoordinationStore({ file: join(root, `coordination-${counter += 1}.json`), now: () => new Date("2026-05-01T09:00:00.000Z") });

const session = (overrides: Partial<PlanSession> = {}): PlanSession => ({
  id: "s1",
  title: "Parser rewrite",
  group: "hui",
  autonomousMode: "plan-first",
  updatedAt: "2026-05-01T08:00:00.000Z",
  ...overrides,
});

function harness(options: { session?: PlanSession; revision?: number } = {}) {
  const store = newStore();
  const sessions = new Map([[options.session?.id ?? "s1", options.session ?? session()]]);
  const plans = new Plans({
    store,
    session: async (id) => sessions.get(id),
    groupRevision: async () => options.revision ?? 3,
    now: () => new Date("2026-05-01T09:00:00.000Z"),
  });
  return { store, plans, sessions };
}

const plan = { title: "Rewrite the parser", summary: "One parser, one pass.", plan: "# Plan\n\n- read\n- write" };

test("a plan's digest names its text and its connections, so two different plans are two cards", () => {
  const base = planDigest({ title: "t", plan: "p", files: ["a.ts", "b.ts"], dependsOn: ["s0"] });
  assert.equal(base, planDigest({ title: "t", plan: "p", files: ["b.ts", "a.ts"], dependsOn: ["s0"] }), "the order of the lists is not part of the plan");
  assert.notEqual(base, planDigest({ title: "t", plan: "p2", files: ["a.ts", "b.ts"], dependsOn: ["s0"] }));
  assert.notEqual(base, planDigest({ title: "t", plan: "p", files: ["a.ts"], dependsOn: ["s0"] }));
  assert.match(base, /^[0-9a-f]{64}$/u);
});

test("plan-first raises one card with the plan, its digest, the handoff recommended and room for an answer", async () => {
  const { plans, store } = harness();
  const result = await plans.submit("s1", { ...plan, files: ["server/parse.ts"], dependsOn: ["s0"], risks: ["two parsers at once"] });
  assert.equal(result.status, "awaiting-approval");
  assert.match(result.message, /End your turn/u);

  const state = await store.read();
  const cards = state.asks.filter((ask) => ask.kind === "plan");
  assert.equal(cards.length, 1);
  const card = cards[0]!;
  assert.equal(card.id, result.askId);
  assert.equal(card.sessionId, "s1");
  assert.equal(card.group, "hui");
  assert.equal(card.title, "Rewrite the parser");
  assert.equal(card.question, "One parser, one pass.");
  assert.equal(card.planMarkdown, "# Plan\n\n- read\n- write");
  assert.equal(card.planDigest, result.planDigest);
  assert.equal(card.freeText, true);
  assert.deepEqual(card.options, PLAN_OPTIONS.map((option) => ({ ...option })));
  assert.equal(card.options.find((option) => option.recommended)?.id, "approve-handoff");
  // Neither answer implies the chief is out of the loop: both name who keeps the work moving.
  assert.equal(card.options.find((option) => option.id === "approve")?.label, "Approve, I'll drive it");
  assert.match(card.options.find((option) => option.id === "approve")?.description ?? "", /Chief still sees the row/u);
  assert.match(card.options.find((option) => option.id === "approve-handoff")?.description ?? "", /supervisor continues it/u);
  assert.equal(card.why, "Risks: two parsers at once");
  assert.deepEqual(card.evidence, [{ label: "Files this plan touches", detail: "server/parse.ts" }]);

  const row = state.groups["hui"]!.rows["s1"]!;
  assert.equal(row.planSummary, "One parser, one pass.");
  assert.equal(row.planDigest, result.planDigest);
  assert.deepEqual(row.files, ["server/parse.ts"]);
  assert.deepEqual(row.dependsOn, ["s0"]);
  assert.equal(row.contractRev, 3, "the plan was written against the group's revision");
});

test("the same plan submitted twice is one card, and a changed plan is a second card", async () => {
  const { plans, store } = harness();
  const first = await plans.submit("s1", plan);
  const again = await plans.submit("s1", plan);
  assert.equal(again.askId, first.askId);
  assert.equal((await store.read()).asks.length, 1);
  const changed = await plans.submit("s1", { ...plan, plan: "# Plan\n\n- read\n- write\n- test" });
  assert.notEqual(changed.askId, first.askId);
  assert.equal((await store.read()).asks.length, 2);
});

test("full-auto records the plan and returns without a card to wait on", async () => {
  const { plans, store } = harness({ session: session({ autonomousMode: "full-auto" }) });
  const result = await plans.submit("s1", plan);
  assert.equal(result.status, "recorded");
  assert.equal(result.askId, undefined);
  assert.match(result.message, /carry on with the plan you just submitted/u);
  const state = await store.read();
  assert.deepEqual(state.asks, [], "nobody is blocking on a full-auto plan");
  assert.equal(state.groups["hui"]!.rows["s1"]!.planDigest, result.planDigest);
});

test("a session that is not Autonomous raises the card that hands its planning off", async () => {
  const { plans, store } = harness({ session: session({ autonomousMode: "off" }) });
  const result = await plans.submit("s1", plan);
  assert.equal(result.status, "awaiting-approval");
  const card = (await store.read()).asks[0] as DurableAsk;
  assert.equal(card.kind, "plan");
  assert.equal((await store.read()).groups["hui"]!.rows["s1"]!.state, "planning");
});

test("a plan without a group, a session, a title or inside the bounds is refused", async () => {
  const { plans } = harness();
  await assert.rejects(plans.submit("missing", plan), PlanInputError);
  await assert.rejects(plans.submit("s1", { ...plan, title: "  " }), /title must not be empty/u);
  await assert.rejects(plans.submit("s1", { ...plan, plan: "x".repeat(32 * 1_024 + 1) }), /at most 32768/u);
  await assert.rejects(plans.submit("s1", { ...plan, files: ["a", ""] }), /non-empty text/u);
  await assert.rejects(plans.submit("s1", { ...plan, title: "x".repeat(201) }), /at most 200/u);
  // A plan belongs to a group, because that is who approves it.
  const lone = harness({ session: session({ group: "" }) });
  await assert.rejects(lone.plans.submit("s1", plan), /needs a session group/u);
});
