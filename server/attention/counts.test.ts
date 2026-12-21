/** The rail counts: what each destination carries, counted once per owner and summed for the Dashboard. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { DurableAsk } from "../api/coordination.ts";
import { attentionCounts, type AttentionInputs, type AttentionSession } from "./counts.ts";

const session = (id: string, extra: Partial<AttentionSession> = {}): AttentionSession => ({
  id, status: "idle", ...extra,
});

const ask = (id: string, sessionId: string, state: DurableAsk["state"]): DurableAsk => ({
  id, sessionId, sessionTitle: `Session ${sessionId}`, group: "hui", kind: "question", title: "Deploy?",
  question: "Deploy to staging?", options: [], freeText: true, evidence: [], state,
  createdAt: "2026-06-01T09:00:00.000Z",
});

const counts = (input: Partial<AttentionInputs>) => attentionCounts({
  asks: [], sessions: [], factory: { enabled: true, decisions: [], drafts: [] }, ...input,
});

test("nothing waiting counts zero on every rail", () => {
  assert.deepEqual(counts({}), { dashboard: 0, agents: 0, bots: 0, factory: 0 });
});

test("Agents counts each non-bot session waiting on the operator once, Factory leaders included, and leaves out the sessions the list hides", () => {
  const result = counts({
    sessions: [
      session("waiting-1", { status: "waiting" }),
      session("waiting-2", { status: "waiting" }),
      session("running", { status: "running" }),
      session("archived", { status: "waiting", archived: true }),
      session("child", { status: "waiting", parentId: "waiting-1" }),
      session("leader", { status: "waiting" }),
      session("bot-chat", { status: "waiting", bot: "bot-1" }),
    ],
  });
  assert.equal(result.agents, 3, "a Factory leader's own waiting session counts with the other sessions");
  assert.equal(result.bots, 1, "the bot chat is the Bots rail's, not Agents'");
  assert.equal(result.dashboard, 4);
});

test("an ask that still wants the operator counts its session, once, beside a waiting status", () => {
  const result = counts({
    sessions: [
      session("waiting-with-ask", { status: "waiting" }),
      session("idle-with-ask", { status: "idle" }),
      session("delivered-ask", { status: "idle" }),
      session("bot-ask", { status: "idle", bot: "bot-1" }),
    ],
    asks: [
      ask("q1", "waiting-with-ask", "open"),
      ask("q2", "idle-with-ask", "answered"),
      ask("q3", "delivered-ask", "delivered"),
      ask("q4", "delivered-ask", "dismissed"),
      ask("q5", "bot-ask", "open"),
    ],
  });
  assert.equal(result.agents, 2, "the waiting session and its ask count once, plus the idle session whose ask is answered");
});

test("Bots counts each bot whose chat waits once, even when a bot owns more than one waiting session", () => {
  const result = counts({
    sessions: [
      session("chat-1", { status: "waiting", bot: "bot-1" }),
      session("chat-1-again", { status: "waiting", bot: "bot-1" }),
      session("chat-2", { status: "waiting", bot: "bot-2" }),
      session("chat-3", { status: "idle", bot: "bot-3" }),
      session("bot-child", { status: "waiting", bot: "bot-4", parentId: "chat-1" }),
      session("bot-archived", { status: "waiting", bot: "bot-5", archived: true }),
    ],
  });
  assert.equal(result.bots, 2);
});

test("Factory counts open decisions and pending drafts while labs.factory is on", () => {
  const decisions = [{ status: "open" }, { status: "open" }, { status: "answered" }, { status: "dismissed" }];
  const drafts = [{ status: "pending" }, { status: "claimed" }, { status: "dismissed" }];
  assert.equal(counts({ factory: { enabled: true, decisions, drafts } }).factory, 3);
  assert.equal(counts({ factory: { enabled: false, decisions, drafts } }).factory, 0, "preview off counts nothing");
});

test("the Dashboard total is the sum of the three rails", () => {
  const result = counts({
    sessions: [
      session("agent-wait", { status: "waiting" }),
      session("bot-wait", { status: "waiting", bot: "bot-1" }),
    ],
    factory: { enabled: true, decisions: [{ status: "open" }], drafts: [{ status: "pending" }, { status: "pending" }] },
  });
  assert.deepEqual(result, { dashboard: 5, agents: 1, bots: 1, factory: 3 });
});
