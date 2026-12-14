/** The four coordination tools: what a chief reads, the one answer path it shares with the dashboard, the numbered
 * revisions it states, and the acknowledgement an executing session owes. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import type { CoordinationSessionRow, CoordinationSnapshot, DurableAsk, RequirementRevision } from "../api/coordination.ts";
import { CoordinationStore } from "../coordination/store.ts";
import { CoordinationToolError, CoordinationTools } from "./coordination.ts";
import type { PlanSession } from "./plans.ts";

const root = await mkdtemp(join(tmpdir(), "hui-coordination-tools-"));
afterAll(() => rm(root, { recursive: true, force: true }));

let counter = 0;
const newStore = () => new CoordinationStore({ file: join(root, `coordination-${counter += 1}.json`), now: () => new Date("2026-05-01T09:00:00.000Z") });

const row = (sessionId: string, extra: Partial<CoordinationSessionRow> = {}): CoordinationSessionRow => ({
  sessionId,
  title: `Session ${sessionId}`,
  group: "hui",
  state: "executing",
  dependsOn: [],
  files: [],
  contractRev: 0,
  appliedRev: 0,
  supervisorAttempts: 0,
  supervisorBudget: 0,
  autoAnsweredCount: 0,
  driver: "operator",
  updatedAt: "2026-05-01T09:00:00.000Z",
  ...extra,
});

const ask = (id: string, extra: Partial<DurableAsk> = {}): DurableAsk => ({
  id,
  sessionId: "s1",
  sessionTitle: "Session s1",
  group: "hui",
  kind: "plan",
  title: "Rewrite the parser",
  question: "Approve it?",
  options: [{ id: "approve", label: "Approve" }, { id: "changes", label: "Request changes" }],
  freeText: true,
  evidence: [],
  state: "open",
  createdAt: "2026-05-01T08:00:00.000Z",
  ...extra,
});

const session = (overrides: Partial<PlanSession> = {}): PlanSession => ({
  id: "s1",
  title: "Parser rewrite",
  group: "hui",
  autonomousMode: "plan-first",
  updatedAt: "2026-05-01T08:00:00.000Z",
  ...overrides,
});

function harness(options: { sessions?: PlanSession[]; chief?: string[]; asks?: DurableAsk[]; revisions?: RequirementRevision[] } = {}) {
  const store = newStore();
  const sessions = new Map((options.sessions ?? [
    session({ id: "chief", title: "Chief", autonomousMode: "off" }), session(), session({ id: "s2", title: "Tokenizer" }),
  ]).map((each) => [each.id, each]));
  const chiefs = new Set(options.chief ?? ["chief"]);
  const answered: Array<{ askId: string; request: { optionId?: string; text?: string; requestId: string } }> = [];
  const snapshot = async (): Promise<CoordinationSnapshot> => {
    const state = await store.read();
    const group = state.groups["hui"];
    const rows = [...sessions.values()].map((each) => ({ ...row(each.id, { title: each.title }), ...group?.rows[each.id] }));
    return {
      revision: state.revision,
      groups: [{
        group: "hui",
        revision: Math.max(group?.revision ?? 0, options.revisions?.at(-1)?.seq ?? 0),
        sessions: rows,
        revisions: [...(group?.revisions ?? []), ...(options.revisions ?? [])].sort((left, right) => left.seq - right.seq),
        openAsks: (options.asks ?? []).filter((each) => each.state === "open").length,
      }],
      asks: options.asks ?? [],
      counts: { needsYou: 0, openPlans: 0, openQuestions: 0, inFlight: 0, ready: 0 },
    };
  };
  const tools = new CoordinationTools({
    store,
    snapshot,
    answerAsk: async (askId, request) => {
      answered.push({ askId, request });
      return { ...ask(askId), state: "delivered", answerOptionId: request.optionId };
    },
    session: async (id) => sessions.get(id),
    isChief: async (id) => chiefs.has(id),
    now: () => new Date("2026-05-01T09:00:00.000Z"),
  });
  return { tools, store, answered, snapshot };
}

test("a chief reads its group's sessions, the cards waiting on the operator and the revisions", async () => {
  const { tools, store, snapshot } = harness({ asks: [ask("a1")] });
  await store.patchSessionRow("hui", row("s1"), { planSummary: "Rewrite the parser", prUrl: "https://github.com/o/r/pull/7", contractRev: 2, appliedRev: 1 });
  const read = await tools.read("chief");
  assert.equal(read.group, "hui");
  assert.deepEqual(read.sessions.map((each) => each.id), ["chief", "s1", "s2"]);
  const first = read.sessions.find((each) => each.id === "s1")!;
  assert.equal(first.plan, "Rewrite the parser");
  assert.equal(first.pullRequest, "https://github.com/o/r/pull/7");
  assert.equal(first.contractRev, "r2");
  assert.equal(first.appliedRev, "r1");
  assert.deepEqual(read.needsYou.map((each) => each.id), ["a1"]);
  assert.deepEqual(read.needsYou[0]!.options, ["Approve", "Request changes"]);
  assert.equal(read.revision, 0);
  assert.ok(snapshot);
});

test("a session answers its own card through the dashboard's own answer path, and another session's is refused", async () => {
  const { tools, answered } = harness({ asks: [ask("a1")] });
  const answeredAsk = await tools.answer("s1", { askId: "a1", optionId: "changes", text: "Keep the old flag name" });
  assert.deepEqual(answered, [{ askId: "a1", request: { optionId: "changes", text: "Keep the old flag name", requestId: "agent-s1-a1-22" } }]);
  assert.equal(answeredAsk.ask.state, "delivered");
  assert.match(answeredAsk.message, /reached the session/u);
  await assert.rejects(tools.answer("s2", { askId: "a1", optionId: "approve" }), /belongs to another session|its own cards/u);
});

test("a chief answers any card in its group, and an answer the card does not offer is refused", async () => {
  const { tools, answered } = harness({ asks: [ask("a1")] });
  await tools.answer("chief", { askId: "a1", optionId: "approve" });
  assert.equal(answered.length, 1);
  await assert.rejects(tools.answer("chief", { askId: "a1", optionId: "merge" }), /That card offers: approve, changes/u);
  await assert.rejects(tools.answer("chief", { askId: "missing", optionId: "approve" }), /Unknown ask/u);
  await assert.rejects(tools.answer("chief", { askId: "a1" }), CoordinationToolError);
});

test("a chief's revision is numbered, verbatim, and moves every affected session's contract", async () => {
  const { tools, snapshot } = harness();
  const revision = await tools.recordRevision("chief", {
    statement: "Keep the old flag name",
    note: "The CLI documents it",
    affectedSessionIds: ["s1", "s2"],
  });
  assert.equal(revision.revision, "r1");
  assert.deepEqual(revision.affectedSessionIds, ["s1", "s2"]);
  assert.match(revision.message, /Send it to them with sessions_send, starting the message with \[Revision r1\]/u);
  const board = await snapshot();
  assert.equal(board.groups[0]!.revision, 1);
  assert.deepEqual(board.groups[0]!.revisions[0], {
    seq: 1, statement: "Keep the old flag name", note: "The CLI documents it", by: "chief",
    at: "2026-05-01T09:00:00.000Z", affectedSessionIds: ["s1", "s2"],
  });
  assert.deepEqual(board.groups[0]!.sessions.map((each) => each.contractRev), [0, 1, 1], "the two named sessions moved; the chief is not one of them");

  // A second revision is r2, and naming no session applies it to the whole group.
  const next = await tools.recordRevision("chief", { statement: "Ship it behind a flag" });
  assert.equal(next.revision, "r2");
  assert.deepEqual(next.affectedSessionIds, ["chief", "s1", "s2"]);
  assert.equal((await snapshot()).groups[0]!.revision, 2);
});

test("a session cannot state a requirement, and a chief cannot name a session outside its group", async () => {
  const { tools } = harness();
  await assert.rejects(tools.recordRevision("s1", { statement: "Mine now" }), /Only a group's chief/u);
  await assert.rejects(tools.recordRevision("chief", { statement: "Elsewhere", affectedSessionIds: ["s9"] }), /Not in this group: s9/u);
  await assert.rejects(tools.recordRevision("chief", { statement: "" }), /statement must not be empty/u);
});

test("an executing session acknowledges the revision it applied, once", async () => {
  const revision: RequirementRevision = { seq: 1, statement: "Keep the old flag name", by: "chief", at: "2026-05-01T08:30:00.000Z", affectedSessionIds: ["s1"] };
  const { tools, snapshot } = harness({ revisions: [revision] });
  const acked = await tools.ackRevision("s1", { revision: "r1" });
  assert.equal(acked.appliedRev, "r1");
  assert.match(acked.message, /no longer counts it as waiting/u);
  const board = await snapshot();
  assert.equal(board.groups[0]!.sessions.find((each) => each.sessionId === "s1")!.appliedRev, 1, "the acknowledgement is in its own row");
  assert.equal(board.groups[0]!.sessions.find((each) => each.sessionId === "s2")!.appliedRev, 0, "and nobody else's");

  const again = await tools.ackRevision("s1", { revision: "r1" });
  assert.equal(again.appliedRev, "r1");

  await assert.rejects(tools.ackRevision("s1", { revision: "r9" }), /Unknown revision r9/u);
  await assert.rejects(tools.ackRevision("s1", { revision: "later" }), /revision must be a revision name/u);
});
