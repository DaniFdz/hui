/** The `## Coordination` prompt section: what a chief and an Autonomous session are told about their group on each
 * request, and the bound that keeps it small however long the group has been running. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { CoordinationSessionRow, CoordinationSnapshot, DurableAsk } from "../api/coordination.ts";
import { COORDINATION_BRIEF_LIMIT, coordinationBriefSection } from "./brief.ts";

const row = (sessionId: string, extra: Partial<CoordinationSessionRow> = {}): CoordinationSessionRow => ({
  sessionId,
  title: `Session ${sessionId}`,
  group: "hui",
  state: "executing",
  dependsOn: [],
  files: [],
  contractRev: 1,
  appliedRev: 1,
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
  title: "The parser rewrite",
  question: "Approve the plan?",
  options: [{ id: "approve", label: "Approve" }],
  freeText: true,
  evidence: [],
  state: "open",
  createdAt: "2026-05-01T08:00:00.000Z",
  ...extra,
});

const snapshot = (overrides: Partial<CoordinationSnapshot> = {}): CoordinationSnapshot => ({
  revision: 4,
  groups: [{
    group: "hui",
    revision: 2,
    sessions: [row("s1", { title: "Parser rewrite", planSummary: "Rewrite the parser", files: ["a.ts"], contractRev: 2, appliedRev: 1 })],
    revisions: [{ seq: 2, statement: "Keep the old flag name", by: "chief", at: "2026-05-01T08:30:00.000Z", affectedSessionIds: ["s1"] }],
    openAsks: 1,
  }],
  asks: [ask("a1")],
  counts: { needsYou: 1, openPlans: 1, openQuestions: 0, inFlight: 1, ready: 0 },
  ...overrides,
});

test("a chief reads its group, the cards waiting on the operator and the revision in flight", () => {
  const section = coordinationBriefSection(snapshot(), { group: "hui", sessionId: "chief", isChief: true })!;
  assert.match(section, /^## Coordination\n/u);
  assert.match(section, /You are this group's chief\. `read_coordination` reads this again, `answer_ask` answers a card/u);
  assert.match(section, /Group «hui», requirement revision r2: 1 executing\./u);
  assert.match(section, /- executing: Parser rewrite · plan: Rewrite the parser · you drive it · 1 file reserved · Δ1 revision pending/u, "the chief is told whose move the row is");
  assert.match(section, /Needs you \(1\): plan "The parser rewrite"\./u);
  assert.match(section, /Revision r2 \(chief\): Keep the old flag name/u);
});

test("a chief sees a supervised row and an operator-driven one, and a paused supervisor says so", () => {
  const rows = snapshot({
    groups: [{
      group: "hui",
      revision: 0,
      sessions: [
        { ...snapshot().groups[0]!.sessions[0]!, title: "Handed off", driver: "supervisor" as const },
        { ...snapshot().groups[0]!.sessions[0]!, title: "Kept by the operator", driver: "operator" as const },
        { ...snapshot().groups[0]!.sessions[0]!, title: "Escalated", driver: "supervisor" as const, paused: true },
      ],
      revisions: [],
      openAsks: 0,
    }],
  });
  const section = coordinationBriefSection(rows, { group: "hui", sessionId: "chief", isChief: true })!;
  assert.match(section, /- executing: Handed off · plan: Rewrite the parser · supervisor/u);
  assert.match(section, /- executing: Kept by the operator · plan: Rewrite the parser · you drive it/u, "an approved-but-kept session is visible to the chief");
  assert.match(section, /- executing: Escalated · plan: Rewrite the parser · supervisor · paused/u);
});

test("a session's own line does not tell it who drives it", () => {
  const section = coordinationBriefSection(snapshot(), { group: "hui", sessionId: "s1", isChief: false })!;
  assert.match(section, /Your session: executing: Parser rewrite · plan: Rewrite the parser/u);
  assert.doesNotMatch(section, /you drive it|supervisor/u);
});

test("a session reads itself, what it builds on and the revision it owes an acknowledgement for", () => {
  const withDependency = snapshot({
    groups: [{
      group: "hui",
      revision: 2,
      sessions: [
        row("s1", { title: "Parser rewrite", contractRev: 2, appliedRev: 1, dependsOn: ["s0"] }),
        row("s0", { title: "Tokenizer first", state: "ready" }),
      ],
      revisions: [
        { seq: 1, statement: "Keep the tokenizer untouched", by: "operator", at: "2026-05-01T08:00:00.000Z", affectedSessionIds: ["s0"] },
        { seq: 2, statement: "Keep the old flag name", by: "chief", at: "2026-05-01T08:30:00.000Z", affectedSessionIds: ["s1"] },
      ],
      openAsks: 0,
    }],
    asks: [],
  });
  const section = coordinationBriefSection(withDependency, { group: "hui", sessionId: "s1", isChief: false })!;
  assert.match(section, /This is your group's shared status/u);
  assert.match(section, /Your session: executing: Parser rewrite/u);
  assert.match(section, /You build on ready: Tokenizer first/u);
  assert.match(section, /Revision r2 \(chief\) applies to you: Keep the old flag name\. Apply it and call ack_revision with r2\./u);
  assert.doesNotMatch(section, /Revision r1/u, "a revision for another session is not this one's to acknowledge");
});

test("a card this session raised is named, and a group with nothing to say carries no section", () => {
  const waiting = coordinationBriefSection(snapshot(), { group: "hui", sessionId: "s1", isChief: false })!;
  assert.match(waiting, /Waiting on you: plan "The parser rewrite" \(open\)\./u);
  assert.equal(coordinationBriefSection(snapshot(), { group: "another", sessionId: "s1", isChief: false }), undefined);
  assert.equal(coordinationBriefSection(snapshot(), { group: "hui", sessionId: "s9", isChief: false }), undefined);
});

test("a long group's section keeps its heading and stays inside its bound", () => {
  const many = snapshot({
    groups: [{
      group: "hui",
      revision: 40,
      sessions: Array.from({ length: 60 }, (_, index) => row(`s${index}`, { title: `A session whose title is long enough to weigh on the budget ${index}`, planSummary: "x".repeat(120) })),
      revisions: Array.from({ length: 40 }, (_, index) => ({
        seq: index + 1, statement: `Change ${index}`, by: "chief" as const, at: "2026-05-01T08:00:00.000Z", affectedSessionIds: [],
      })),
      openAsks: 0,
    }],
    asks: [],
  });
  const section = coordinationBriefSection(many, { group: "hui", sessionId: "chief", isChief: true })!;
  assert.ok(section.length <= COORDINATION_BRIEF_LIMIT, `the section is ${section.length} characters`);
  assert.match(section, /^## Coordination\n/u);
  // Whole lines go: what survives still names the group and its revision.
  assert.match(section, /Group «hui», requirement revision r40/u);
});
