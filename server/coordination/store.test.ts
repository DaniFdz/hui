/** The gateway's own ask store: written through a temporary file, one writer at a time, deduped raises, idempotent
 * answers that a resend repeats and a different choice conflicts with, and settled asks capped without ever dropping
 * one that still wants the operator. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import type { CoordinationSessionRow, DurableAsk } from "../api/coordination.ts";
import { CoordinationConflictError, CoordinationNotFoundError, CoordinationStore, COORDINATION_STORE_VERSION, MAX_SETTLED_ASKS } from "./store.ts";

const root = await mkdtemp(join(tmpdir(), "hui-coordination-store-"));
afterAll(() => rm(root, { recursive: true, force: true }));

let counter = 0;
const temporary = () => join(root, `coordination-${counter += 1}.json`);
const at = (iso: string) => () => new Date(iso);

function ask(id: string, extra: Partial<DurableAsk> = {}): DurableAsk {
  return {
    id, sessionId: "s1", sessionTitle: "Fix the tests", group: "hui", kind: "question", title: "Deploy?",
    question: "Deploy to staging?", options: [], freeText: true, evidence: [], state: "open",
    createdAt: "2026-01-01T00:00:00.000Z", ...extra,
  };
}

function row(extra: Partial<CoordinationSessionRow> = {}): CoordinationSessionRow {
  return {
    sessionId: "s1", title: "Fix the tests", group: "hui", state: "planning", dependsOn: [], files: [],
    contractRev: 0, appliedRev: 0, supervisorAttempts: 0, supervisorBudget: 0, autoAnsweredCount: 0, driver: "operator",
    updatedAt: "2026-01-01T00:00:00.000Z", ...extra,
  };
}

test("a store with no file reads empty, and reading writes nothing", async () => {
  const file = temporary();
  const store = new CoordinationStore({ file });
  assert.deepEqual(await store.read(), { version: COORDINATION_STORE_VERSION, revision: 0, groups: {}, asks: [] });
  assert.equal(existsSync(file), false, "a read never creates the file");
});

test("an ask is written once and deduped by id or by its fingerprint while it still waits", async () => {
  const file = temporary();
  const store = new CoordinationStore({ file });
  const first = await store.raiseAsk(ask("a1", { fingerprint: "deploy" }));
  assert.equal(first.state, "open");
  assert.equal((await store.raiseAsk(ask("a1", { title: "Different title" }))).title, "Deploy?", "an id that is already here keeps the card it has");
  assert.equal((await store.raiseAsk(ask("a2", { fingerprint: "deploy" }))).id, "a1", "one fingerprint is one card");
  assert.deepEqual((await store.read()).asks.map((each) => each.id), ["a1"]);
  // A settled card no longer absorbs the next raise of the same question.
  await store.recordAnswer("a1", { optionId: "yes", requestId: "r1" });
  await store.markDelivered("a1");
  assert.equal((await store.raiseAsk(ask("a3", { fingerprint: "deploy" }))).id, "a3");
  // The file is the store: a second instance reads what the first wrote.
  assert.deepEqual((await new CoordinationStore({ file }).read()).asks.map((each) => each.id), ["a1", "a3"]);
});

test("an answer is committed before delivery, repeated by its request id, and refused when it names another plan", async () => {
  const file = temporary();
  const store = new CoordinationStore({ file, now: at("2026-02-01T10:00:00.000Z") });
  await store.raiseAsk(ask("a1", { planDigest: "digest-1", planMarkdown: "# Plan" }));

  const answers = [{ selected: ["Yes"] }];
  const answered = await store.recordAnswer("a1", { optionId: "approve", requestId: "r1", expectedPlanDigest: "digest-1", answers });
  assert.equal(answered.state, "answered");
  assert.equal(answered.answeredAt, "2026-02-01T10:00:00.000Z");
  assert.equal(answered.answerOptionId, "approve");
  assert.equal(answered.requestId, "r1");
  assert.deepEqual(answered.answerAnswers, answers, "a questionnaire's per-question answer is kept with the card");

  // A resend of the same request is the first outcome, never a second answer.
  assert.deepEqual(await store.recordAnswer("a1", { optionId: "reject", requestId: "r1" }), answered);
  // The same choice from another request is the same answer, its per-question answers included.
  assert.equal((await store.recordAnswer("a1", { optionId: "approve", requestId: "r2", answers })).requestId, "r1");

  // Another answer to the same questions is a different answer.
  await assert.rejects(
    () => store.recordAnswer("a1", { optionId: "approve", requestId: "r3", answers: [{ selected: ["No"] }] }),
    CoordinationConflictError,
  );
  await assert.rejects(() => store.recordAnswer("a1", { optionId: "reject", requestId: "r4" }), CoordinationConflictError);
  await assert.rejects(() => store.recordAnswer("nope", { requestId: "r5" }), CoordinationNotFoundError);

  const stale = new CoordinationStore({ file });
  await stale.recordAnswer("a1", { optionId: "approve", requestId: "r6", answers });
  await assert.rejects(
    () => new CoordinationStore({ file }).recordAnswer("a1", { optionId: "approve", requestId: "r7", expectedPlanDigest: "digest-2" }),
    /The plan changed since this card was drawn/u,
  );
});

test("a delivery that failed leaves the card answerable again; a delivered one is final", async () => {
  const file = temporary();
  const store = new CoordinationStore({ file, now: at("2026-03-01T10:00:00.000Z") });
  await store.raiseAsk(ask("a1", { planDigest: "d1" }));
  await store.recordAnswer("a1", { optionId: "approve", requestId: "r1", answers: [{ selected: ["Postgres"] }] });
  const failed = await store.markDeliveryError("a1", "The session is disconnected.");
  assert.equal(failed.state, "answered");
  assert.equal(failed.deliveryError, "The session is disconnected.");

  // The first choice never reached the session, so a corrected one replaces it, per-question answer included.
  const corrected = await store.recordAnswer("a1", { optionId: "reject", requestId: "r2" });
  assert.equal(corrected.answerOptionId, "reject");
  assert.equal(corrected.deliveryError, undefined, "answering again clears the old failure");
  assert.equal(corrected.answerAnswers, undefined, "and the answer it no longer stands behind");

  const delivered = await store.markDelivered("a1");
  assert.equal(delivered.state, "delivered");
  assert.equal(delivered.deliveredAt, "2026-03-01T10:00:00.000Z");
  await assert.rejects(() => store.recordAnswer("a1", { optionId: "approve", requestId: "r3" }), CoordinationConflictError);
  await assert.rejects(() => store.dismissAsk("a1"), /already answered and delivered/u);
});

test("dismissing settles a card once, and a settled card is never answered", async () => {
  const file = temporary();
  const store = new CoordinationStore({ file });
  await store.raiseAsk(ask("a1"));
  assert.equal((await store.dismissAsk("a1")).state, "dismissed");
  assert.equal((await store.dismissAsk("a1")).state, "dismissed", "dismissing twice is the same dismissal");
  await assert.rejects(() => store.recordAnswer("a1", { requestId: "r1", text: "yes" }), /That ask is dismissed/u);
  // A delivered answer is not dismissed by a late click.
  await store.raiseAsk(ask("a2"));
  await store.recordAnswer("a2", { requestId: "r2", text: "yes" });
  await store.markDelivered("a2");
  await assert.rejects(() => store.dismissAsk("a2"), CoordinationConflictError);
});

test("a group's rows and its requirement revisions keep their own revision", async () => {
  const file = temporary();
  const store = new CoordinationStore({ file });
  await store.upsertSessionRow("hui", row({ planSummary: "First plan", dependsOn: ["s0"] }));
  const merged = await store.upsertSessionRow("hui", row({ appliedRev: 2, state: "executing" }));
  assert.equal(merged.planSummary, "First plan", "a later update keeps what it does not state");
  assert.equal(merged.appliedRev, 2);
  assert.equal(merged.state, "executing");

  await store.appendRevision("hui", { seq: 1, statement: "Ship the dashboard", by: "operator", at: "2026-01-01T00:00:00.000Z", affectedSessionIds: ["s1"] });
  const later = await store.appendRevision("hui", { seq: 3, statement: "And the doctor", by: "chief", at: "2026-01-02T00:00:00.000Z", affectedSessionIds: ["s1"] });
  assert.equal(later.seq, 3);

  const state = await store.read();
  assert.equal(state.groups["hui"]?.revision, 3);
  assert.deepEqual(state.groups["hui"]?.revisions.map((rev) => rev.seq), [1, 3]);
  assert.equal(state.groups["hui"]?.rows["s1"]?.appliedRev, 2);
});

test("an expired card raised again comes back open with a fresh time and no answer on it; a dismissed one stays put", async () => {
  const file = temporary();
  let clock = "2026-05-01T09:00:00.000Z";
  const store = new CoordinationStore({ file, now: () => new Date(clock) });
  await store.raiseAsk(ask("plan", { sessionId: "gone", kind: "plan", title: "Ship it?", options: [{ id: "approve", label: "Approve" }] }));
  await store.recordAnswer("plan", { optionId: "approve", requestId: "r1", answers: [{ selected: ["Yes"] }] });
  // The session left the registry, so its answered card is settled the one way an answer cannot be delivered.
  assert.deepEqual(await store.pruneOrphanedAsks(new Set()), ["plan"]);

  // The same card comes back: the plan is re-submitted with the same digest, and the operator may answer it now.
  clock = "2026-05-01T10:00:00.000Z";
  const reopened = await store.raiseAsk(ask("plan", { sessionId: "gone", kind: "plan", title: "Ship it?" }));
  assert.equal(reopened.state, "open");
  assert.equal(reopened.createdAt, "2026-05-01T10:00:00.000Z", "the fresh card is timed from now, so no later write settles it");
  assert.equal(reopened.title, "Ship it?", "it keeps the card the operator knows");
  assert.deepEqual(reopened.options, [{ id: "approve", label: "Approve" }]);
  for (const field of ["answeredAt", "requestId", "answerOptionId", "answerAnswers", "answeredBy", "deliveredAt", "deliveryError"] as const) {
    assert.equal(reopened[field], undefined, `${field} is gone with the answer nobody gave`);
  }
  const answered = await store.recordAnswer("plan", { optionId: "approve", requestId: "r2" });
  assert.equal(answered.state, "answered", "and it is answerable again");

  // A card the operator put aside is theirs to leave aside: raising it again never reopens it.
  await store.raiseAsk(ask("dismissed"));
  await store.dismissAsk("dismissed");
  assert.equal((await store.raiseAsk(ask("dismissed"))).state, "dismissed");
  assert.equal((await store.read()).asks.find((each) => each.id === "dismissed")!.state, "dismissed");
});

test("expiring a batch settles only the open asks it names, once, and reports exactly those", async () => {
  const file = temporary();
  const store = new CoordinationStore({ file });
  await store.raiseAsk(ask("open-1"));
  await store.raiseAsk(ask("open-2"));
  await store.raiseAsk(ask("answered"));
  await store.recordAnswer("answered", { requestId: "r1", text: "yes" });
  await store.raiseAsk(ask("dismissed"));
  await store.dismissAsk("dismissed");
  await store.raiseAsk(ask("named-but-closed", { sessionId: "elsewhere" }));
  await store.dismissAsk("named-but-closed");
  await store.raiseAsk(ask("not-named", { sessionId: "elsewhere" }));

  const before = (await store.read()).revision;
  assert.deepEqual(await store.expireAsks(["open-2", "open-1", "answered", "dismissed", "unknown"]), ["open-1", "open-2"]);
  assert.equal((await store.read()).revision, before + 1, "one write, one revision bump");

  const states = new Map((await store.read()).asks.map((each) => [each.id, each.state]));
  assert.equal(states.get("open-1"), "expired");
  assert.equal(states.get("open-2"), "expired");
  assert.equal(states.get("answered"), "answered", "an answer still being delivered is never settled");
  assert.equal(states.get("dismissed"), "dismissed");
  assert.equal(states.get("named-but-closed"), "dismissed");
  assert.equal(states.get("not-named"), "open");

  // The same call again settles nothing, and the card that is already expired stays as it is.
  const settled = (await store.read()).revision;
  assert.deepEqual(await store.expireAsks(["open-1", "open-2"]), []);
  assert.equal((await store.read()).revision, settled, "a batch that settles nothing does not write");
  assert.equal((await store.read()).asks.find((each) => each.id === "open-1")!.state, "expired");
  assert.deepEqual(await store.expireAsks([]), [], "an empty batch settles nothing");
  assert.equal((await store.read()).revision, settled, "and writes nothing either");
});

test("pruning expires only the asking cards nothing can deliver, and reports them", async () => {
  const file = temporary();
  const store = new CoordinationStore({ file });
  await store.raiseAsk(ask("open-gone", { sessionId: "gone" }));
  await store.raiseAsk(ask("answered-gone", { sessionId: "gone" }));
  await store.recordAnswer("answered-gone", { requestId: "r1", text: "yes" });
  await store.raiseAsk(ask("kept", { sessionId: "kept" }));
  await store.raiseAsk(ask("settled", { sessionId: "gone" }));
  await store.dismissAsk("settled");

  assert.deepEqual((await store.pruneOrphanedAsks(new Set(["kept"]))).sort(), ["answered-gone", "open-gone"]);
  const states = new Map((await store.read()).asks.map((each) => [each.id, each.state]));
  assert.equal(states.get("open-gone"), "expired");
  assert.equal(states.get("answered-gone"), "expired");
  assert.equal(states.get("kept"), "open");
  assert.equal(states.get("settled"), "dismissed", "a settled card is not touched");
  const pruned = (await store.read()).revision;
  assert.deepEqual(await store.pruneOrphanedAsks(new Set(["kept"])), [], "a second pass finds nothing");
  assert.equal((await store.read()).revision, pruned, "and does not write");
});

test("settled asks are capped while every open and answered one is kept", async () => {
  const file = temporary();
  const store = new CoordinationStore({ file });
  await store.raiseAsk(ask("still-open"));
  await store.raiseAsk(ask("still-answered"));
  await store.recordAnswer("still-answered", { requestId: "r1", text: "yes" });
  for (let index = 0; index < MAX_SETTLED_ASKS + 5; index += 1) {
    const id = `done-${index}`;
    await store.raiseAsk(ask(id, { createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString() }));
    await store.recordAnswer(id, { requestId: `r-${index}`, text: "yes" });
    await store.markDelivered(id);
  }
  const ids = (await store.read()).asks.map((each) => each.id);
  assert.equal(ids.length, MAX_SETTLED_ASKS + 2);
  assert.ok(ids.includes("still-open") && ids.includes("still-answered"));
  assert.equal(ids.includes("done-0"), false, "the oldest settled card is dropped");
  assert.ok(ids.includes(`done-${MAX_SETTLED_ASKS + 4}`));
});

test("concurrent writes are serialised and nothing is lost", async () => {
  const file = temporary();
  const store = new CoordinationStore({ file });
  await Promise.all(Array.from({ length: 20 }, (_, index) => store.raiseAsk(ask(`c-${index}`, { fingerprint: `f-${index}` }))));
  const ids = (await store.read()).asks.map((each) => each.id).sort();
  assert.deepEqual(ids, Array.from({ length: 20 }, (_, index) => `c-${index}`).sort());
  const written = JSON.parse(await readFile(file, "utf8")) as { version: number; asks: unknown[]; revision: number };
  assert.equal(written.version, COORDINATION_STORE_VERSION);
  assert.equal(written.asks.length, 20);
  assert.equal(written.revision, 20, "every write bumps the revision a browser compares");
});

test("a corrupt file reads as empty and the next write repairs it", async () => {
  const file = temporary();
  await writeFile(file, "{ not json");
  const store = new CoordinationStore({ file });
  assert.deepEqual((await store.read()).asks, []);
  await store.raiseAsk(ask("a1"));
  const written = JSON.parse(await readFile(file, "utf8")) as { asks: Array<{ id: string }> };
  assert.deepEqual(written.asks.map((each) => each.id), ["a1"]);
});
