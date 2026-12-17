import assert from "node:assert/strict";
import { test } from "vitest";
import { buildBotsBoard } from "./board.ts";
import { botLook, type BotView } from "./bots.ts";
import type { SessionGroup, SessionView } from "../../api/schema/sessions.ts";
import { botWorkQueues, type WorkQueue } from "./work-queue.ts";

const at = (minute: number) => `2026-11-20T09:${String(minute).padStart(2, "0")}:00.000Z`;

function botView(id: string, overrides: Partial<BotView> = {}): BotView {
  return {
    id, handle: id, name: id[0]!.toUpperCase() + id.slice(1), cwd: `/bots/${id}`, sessionId: `chat-${id}`,
    createdAt: at(0), updatedAt: at(0), status: "idle", soul: false, unread: false, routines: 0, ...overrides,
  } as BotView;
}

function session(id: string, overrides: Partial<SessionView> = {}): SessionView {
  return {
    id, title: id, group: "g", cwd: "/work/app", displayCwd: "", tool: "durable", status: "idle",
    createdAt: at(0), updatedAt: at(0), ...overrides,
  } as SessionView;
}

function group(label: string, sessions: readonly SessionView[]): SessionGroup {
  return { label, sessions: [...sessions] };
}

/** The bot's own chat row, the root of its tree in the agent forest. */
function botChat(bot: BotView, overrides: Partial<SessionView> = {}): SessionView {
  return session(bot.sessionId, {
    title: `Chat with ${bot.name}`,
    bot: { id: bot.id, handle: bot.handle, name: bot.name },
    ...overrides,
  });
}

function started(id: string, createdBy: BotView, overrides: Partial<SessionView> = {}): SessionView {
  return session(id, {
    title: id,
    createdBy: { id: createdBy.id, handle: createdBy.handle, name: createdBy.name },
    ...overrides,
  });
}

function subagent(id: string, parentId: string, overrides: Partial<SessionView> = {}): SessionView {
  return session(id, {
    title: id,
    parentId,
    subagent: { taskId: `task-${id}`, label: `${id} label`, status: "completed", startedAt: at(0), updatedAt: at(0), endedAt: at(1) },
    ...overrides,
  });
}

function queues(entries: Record<string, readonly SessionView[]>): ReadonlyMap<string, WorkQueue> {
  return botWorkQueues(new Map(Object.entries(entries)));
}

function ids(nodes: readonly { session: SessionView }[]): string[] {
  return nodes.map((node) => node.session.id).sort();
}

test("an empty board is empty and carries no flat session list or output totals", () => {
  const board = buildBotsBoard({ bots: [], work: new Map(), groups: [] });
  assert.equal(board.empty, true);
  assert.deepEqual(board.bots, []);
  assert.deepEqual(board.summary, { bots: 0, withCrew: 0, delegated: 0, working: 0, waiting: 0, failed: 0 });
  assert.ok(!("sessions" in board), "the flat delegated-sessions list is gone");
  assert.ok(!("outputs" in board), "the outputs totals are gone");
});

test("visible bots exclude archived and hidden ones, order by activity, and carry their in-flight counts and color", () => {
  const working = botView("ada", { name: "Ada", title: "Reviewer", status: "running", routines: 2, updatedAt: at(5) });
  const resting = botView("bo", { name: "Bo", lastMessage: { role: "assistant", text: "hi", at: at(7) } });
  const bots = [
    resting,
    botView("archived", { archived: true, updatedAt: at(9) }),
    botView("hidden", { hidden: true, updatedAt: at(8) }),
    working,
  ];
  const work = queues({ ada: [
    session("s-wait", { status: "waiting", updatedAt: at(8) }),
    session("s-run", { status: "running", updatedAt: at(7) }),
    session("s-done", { updatedAt: at(2) }),
  ] });
  // Ada's chat is in the forest, so her card can report the sessions in flight; Bo has no row here and none in flight.
  const groups = [group("g", [botChat(working)])];
  const board = buildBotsBoard({ bots, work, groups });
  assert.equal(board.empty, false);
  assert.deepEqual(board.bots.map((card) => card.name), ["Bo", "Ada"]);
  const ada = board.bots[1]!;
  assert.equal(ada.bot.id, "ada");
  assert.equal(ada.activity, "running");
  assert.equal(ada.activityLabel, "working");
  assert.equal(ada.sessions, 2, "the waiting and running sessions in flight, not the idle one");
  assert.equal(ada.working, 0);
  assert.equal(ada.waiting, 0);
  assert.equal(ada.failed, 0);
  assert.equal(ada.color, botLook(working).color);
  assert.deepEqual(ada.crew, []);
  assert.equal(ada.delegated, 0);
  assert.ok(!("inFlight" in ada), "the board card no longer carries the roster's in-flight count");
  const bo = board.bots[0]!;
  assert.equal(bo.activity, "sleeping");
  assert.equal(bo.activityLabel, "sleeping");
  assert.equal(bo.sessions, 0);
  assert.ok(!("inFlight" in bo));
  assert.deepEqual(board.summary, { bots: 2, withCrew: 0, delegated: 0, working: 0, waiting: 0, failed: 0 });
  // A board with only archived or hidden bots is not the empty board, but it carries no visible bot card.
  const onlyHidden = buildBotsBoard({ bots: [botView("hidden", { hidden: true })], work: new Map(), groups: [] });
  assert.equal(onlyHidden.empty, false);
  assert.deepEqual(onlyHidden.bots, []);
});

test("a bot's crew is its root's children with nested subagents intact, and delegated counts every live node but the bot", () => {
  const ada = botView("ada", { name: "Ada", updatedAt: at(9) });
  const bo = botView("bo", { name: "Bo", updatedAt: at(8) });
  const groups = [group("E2E group", [
    botChat(ada),
    botChat(bo),
    started("ada-one", ada, { status: "running", updatedAt: at(6) }),
    started("ada-two", ada, { status: "starting", updatedAt: at(5) }),
    // Four subagents under the two sessions, nested three levels deep, each still live in its own way.
    subagent("ada-one-child-a", "ada-one", { status: "running", updatedAt: at(4) }),
    subagent("ada-one-child-b", "ada-one", { status: "waiting", updatedAt: at(3) }),
    subagent("ada-one-grandchild-a", "ada-one-child-a", { status: "error", updatedAt: at(2) }),
    subagent("ada-one-grandchild-b", "ada-one-child-a", { status: "disconnected", updatedAt: at(1) }),
    started("bo-one", bo, { status: "running", updatedAt: at(7) }),
  ])];
  const board = buildBotsBoard({ bots: [ada, bo], work: new Map(), groups });
  const cards = new Map(board.bots.map((card) => [card.bot.id, card]));

  const adaCard = cards.get("ada")!;
  assert.equal(adaCard.delegated, 6, "2 live started sessions and 4 live subagents, not the bot itself");
  assert.equal(adaCard.crew.length, 2, "the bot root's children are its two started sessions");
  assert.deepEqual(ids(adaCard.crew), ["ada-one", "ada-two"]);
  const one = adaCard.crew.find((node) => node.session.id === "ada-one")!;
  assert.equal(one.depth, 1);
  assert.equal(one.edge, "created-by-bot");
  assert.equal(one.kind, "agent");
  assert.deepEqual(ids(one.children), ["ada-one-child-a", "ada-one-child-b"], "each session keeps its direct subagents");
  const childA = one.children.find((node) => node.session.id === "ada-one-child-a")!;
  assert.equal(childA.kind, "subagent");
  assert.equal(childA.edge, "subagent");
  assert.equal(childA.depth, 2);
  assert.deepEqual(ids(childA.children), ["ada-one-grandchild-a", "ada-one-grandchild-b"], "nested subagents are preserved");
  assert.equal(childA.children[0]!.depth, 3);
  assert.equal(one.rollup.total, 5);
  const two = adaCard.crew.find((node) => node.session.id === "ada-two")!;
  assert.deepEqual(two.children, []);
  assert.equal(two.rollup.total, 1);

  const boCard = cards.get("bo")!;
  assert.equal(boCard.delegated, 1);
  assert.deepEqual(ids(boCard.crew), ["bo-one"], "each bot's crew holds only its own tree");
  assert.deepEqual(board.summary, { bots: 2, withCrew: 2, delegated: 7, working: 4, waiting: 1, failed: 2 });
});

test("a bot's card and the fleet summary roll up working, waiting and failed across its crew, nested subagents included", () => {
  const ada = botView("ada", { name: "Ada", updatedAt: at(9) });
  const bo = botView("bo", { name: "Bo", updatedAt: at(8) });
  const quiet = botView("quiet", { name: "Quiet", updatedAt: at(7) });
  const groups = [group("g", [
    botChat(ada, { status: "error" }), // the bot's own chat is not part of its crew rollup
    botChat(bo),
    botChat(quiet),
    started("ada-run", ada, { status: "running", updatedAt: at(6) }),
    started("ada-wait", ada, { status: "waiting", updatedAt: at(5) }),
    started("ada-fail", ada, { status: "error", updatedAt: at(4) }),
    // Nested subagents carry their own status into their parent's rollup and the card's total exactly once.
    subagent("ada-run-child", "ada-run", { status: "running", updatedAt: at(3) }),
    subagent("ada-run-grandchild", "ada-run-child", { status: "waiting", updatedAt: at(2) }),
    subagent("ada-wait-child", "ada-wait", { status: "error", updatedAt: at(1) }),
    started("bo-run", bo, { status: "running", updatedAt: at(6) }),
  ])];
  const board = buildBotsBoard({ bots: [ada, bo, quiet], work: new Map(), groups });
  const cards = new Map(board.bots.map((card) => [card.bot.id, card]));
  const adaCard = cards.get("ada")!;
  assert.equal(adaCard.working, 2, "ada-run and its running subagent, not the bot's own chat");
  assert.equal(adaCard.waiting, 2, "ada-wait and its nested waiting subagent");
  assert.equal(adaCard.failed, 2, "ada-fail and its nested failed subagent");
  assert.equal(adaCard.delegated, 6);
  const boCard = cards.get("bo")!;
  assert.equal(boCard.working, 1);
  assert.equal(boCard.waiting, 0);
  assert.equal(boCard.failed, 0);
  const quietCard = cards.get("quiet")!;
  assert.deepEqual([quietCard.working, quietCard.waiting, quietCard.failed], [0, 0, 0]);
  assert.deepEqual(board.summary, { bots: 3, withCrew: 2, delegated: 7, working: 3, waiting: 2, failed: 2 });
});

test("no cap: every delegated session and subagent is in the crew, however many a bot started", () => {
  const ada = botView("ada", { updatedAt: at(9) });
  const startedSessions = Array.from({ length: 25 }, (_, index) => started(`s-${String(index).padStart(2, "0")}`, ada, { status: "running", updatedAt: at(index + 1) }));
  const helpers = Array.from({ length: 12 }, (_, index) => subagent(`helper-${index}`, startedSessions[index]!.id, { status: "running", updatedAt: at(30 + index) }));
  const board = buildBotsBoard({ bots: [ada], work: new Map(), groups: [group("g", [botChat(ada), ...startedSessions, ...helpers])] });
  const card = board.bots[0]!;
  assert.equal(card.crew.length, 25);
  assert.equal(card.delegated, 37, "25 started sessions plus 12 subagents");
  const all = card.crew.flatMap((node) => [node.session.id, ...node.children.map((child) => child.session.id)]);
  assert.equal(new Set(all).size, 37);
  assert.deepEqual(new Set(all), new Set([...startedSessions.map((entry) => entry.id), ...helpers.map((entry) => entry.id)]));
});

test("a bot with no root in the registry, or whose chat is archived, has an empty crew, zero delegated and no sessions", () => {
  const missing = botView("missing", { updatedAt: at(9) });
  const archivedBot = botView("shelved", { updatedAt: at(8) });
  const groups = [group("g", [
    started("orphan", missing, { status: "running", updatedAt: at(5) }),
    botChat(archivedBot, { archived: true }),
    started("shelved-work", archivedBot, { status: "running", updatedAt: at(4) }),
  ])];
  // Both bots have a session in flight in their work queue, which their missing root must not let onto the card.
  const work = queues({
    missing: [started("orphan", missing, { status: "running", updatedAt: at(5) })],
    shelved: [started("shelved-work", archivedBot, { status: "running", updatedAt: at(4) })],
  });
  const board = buildBotsBoard({ bots: [missing, archivedBot], work, groups });
  const cards = new Map(board.bots.map((card) => [card.bot.id, card]));
  assert.deepEqual(cards.get("missing")!.crew, []);
  assert.equal(cards.get("missing")!.delegated, 0);
  assert.equal(cards.get("missing")!.sessions, 0, "with no crew to draw the card claims no live work");
  assert.deepEqual(cards.get("shelved")!.crew, [], "an archived bot chat is not a root");
  assert.equal(cards.get("shelved")!.delegated, 0);
  assert.equal(cards.get("shelved")!.sessions, 0, "an archived chat's running session is not counted on its card");
});

test("a bot root is found by its session id when the session's bot id differs", () => {
  const ada = botView("ada", { sessionId: "chat-ada", updatedAt: at(9) });
  const groups = [group("g", [
    session("chat-ada", { bot: { id: "elsewhere", handle: "elsewhere", name: "Elsewhere" }, title: "Ada's chat" }),
    subagent("chat-child", "chat-ada", { status: "running", updatedAt: at(5) }),
  ])];
  const board = buildBotsBoard({ bots: [ada], work: new Map(), groups });
  assert.deepEqual(ids(board.bots[0]!.crew), ["chat-child"], "the root is found by the bot's chat session id");
  assert.equal(board.bots[0]!.delegated, 1);
});

test("archived sessions and subagents are left out of the crew", () => {
  const ada = botView("ada", { updatedAt: at(9) });
  const groups = [group("g", [
    botChat(ada),
    started("live", ada, { status: "running", updatedAt: at(5) }),
    started("archived-work", ada, { archived: true, status: "running", updatedAt: at(6) }),
    subagent("live-child", "live", { status: "running", updatedAt: at(4) }),
    subagent("archived-child", "live", { archived: true, status: "running", updatedAt: at(3) }),
  ])];
  const board = buildBotsBoard({ bots: [ada], work: new Map(), groups });
  const card = board.bots[0]!;
  assert.deepEqual(ids(card.crew), ["live"]);
  assert.deepEqual(ids(card.crew[0]!.children), ["live-child"]);
  assert.equal(card.delegated, 2);
});

test("the board keeps the started-session counts from the work queues and makes no requests", () => {
  const ada = botView("ada", { updatedAt: at(9) });
  const work = queues({ ada: [
    started("s-wait", ada, { status: "waiting", updatedAt: at(8) }),
    started("s-run", ada, { status: "running", updatedAt: at(7) }),
    started("s-idle", ada, { updatedAt: at(6) }),
  ] });
  const groups = [group("g", [
    botChat(ada),
    started("s-wait", ada, { status: "waiting", updatedAt: at(8) }),
    started("s-run", ada, { status: "running", updatedAt: at(7) }),
    started("s-idle", ada, { updatedAt: at(6) }),
  ])];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => { throw new Error("buildBotsBoard must not read anything"); }) as typeof fetch;
  try {
    const board = buildBotsBoard({ bots: [ada], work, groups });
    const card = board.bots[0]!;
    assert.equal(card.sessions, 2, "the waiting and running sessions in flight, not the finished one");
    assert.equal(card.delegated, 2, "the finished session is out of the crew too");
    assert.deepEqual(board.summary, { bots: 1, withCrew: 1, delegated: 2, working: 1, waiting: 1, failed: 0 });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a finished branch is dropped from the crew and from delegated, while a finished parent holding live work stays", () => {
  const ada = botView("ada", { name: "Ada", updatedAt: at(9) });
  const groups = [group("g", [
    botChat(ada),
    // One finished branch: a settled session and its own settled subagent.
    started("ada-done", ada, { updatedAt: at(6) }),
    subagent("ada-done-child", "ada-done", { updatedAt: at(5) }),
    // A finished parent that still carries a live subagent, plus its finished subagent beside it.
    started("ada-holding", ada, { updatedAt: at(4) }),
    subagent("ada-holding-live", "ada-holding", { status: "running", updatedAt: at(3) }),
    subagent("ada-holding-done", "ada-holding", { updatedAt: at(2) }),
  ])];
  const board = buildBotsBoard({ bots: [ada], work: new Map(), groups });
  const card = board.bots[0]!;
  assert.deepEqual(ids(card.crew), ["ada-holding"], "the finished branch leaves; the finished parent stays for its child");
  const holding = card.crew[0]!;
  assert.equal(holding.session.id, "ada-holding");
  assert.deepEqual(ids(holding.children), ["ada-holding-live"], "its finished subagent folds away");
  assert.deepEqual(holding.rollup, { total: 2, active: 1, waiting: 0, failed: 0 }, "the rollup is recomputed for what stayed");
  assert.equal(card.delegated, 2, "the finished parent and its live child only");
  assert.deepEqual([card.working, card.waiting, card.failed], [1, 0, 0]);
  assert.deepEqual(board.summary, { bots: 1, withCrew: 1, delegated: 2, working: 1, waiting: 0, failed: 0 });
});

test("a failed node and an idle node whose run failed stay in the crew, while a sleeping bot reads no live work", () => {
  const ada = botView("ada", { name: "Ada", updatedAt: at(9) });
  const sleeping = botView("dozing", { name: "Dozing", updatedAt: at(8) });
  const groups = [group("g", [
    botChat(ada),
    botChat(sleeping),
    started("ada-error", ada, { status: "error", updatedAt: at(6) }),
    started("ada-run-failed", ada, { runFailed: true, updatedAt: at(5) }),
    // A bot with 35 finished sessions and subagents carries none of them on the board.
    ...Array.from({ length: 35 }, (_, index) => started(`dozing-${index}`, sleeping, { updatedAt: at(4) })),
  ])];
  const board = buildBotsBoard({ bots: [ada, sleeping], work: new Map(), groups });
  const cards = new Map(board.bots.map((card) => [card.bot.id, card]));
  const adaCard = cards.get("ada")!;
  assert.deepEqual(ids(adaCard.crew), ["ada-error", "ada-run-failed"], "an error status and a failed idle run both stay");
  assert.equal(adaCard.delegated, 2);
  assert.deepEqual([adaCard.working, adaCard.waiting, adaCard.failed], [0, 0, 2]);
  const dozingCard = cards.get("dozing")!;
  assert.deepEqual(dozingCard.crew, [], "a sleeping bot with history has no crew");
  assert.equal(dozingCard.delegated, 0, "its 35 finished sessions are not counted");
  assert.deepEqual([dozingCard.working, dozingCard.waiting, dozingCard.failed], [0, 0, 0]);
  assert.equal(board.summary.withCrew, 1, "the sleeping bot is not counted as a bot with a crew");
});

test("sessions counts only the started sessions still in flight, so finished work reads zero", () => {
  const ada = botView("ada", { name: "Ada", updatedAt: at(9) });
  const groups = [group("g", [botChat(ada)])];
  const finished = queues({ ada: [
    started("s-idle", ada, { updatedAt: at(6) }),
    started("s-archived", ada, { archived: true, updatedAt: at(5) }),
  ] });
  assert.equal(buildBotsBoard({ bots: [ada], work: finished, groups }).bots[0]!.sessions, 0, "settled sessions are the panel's Recent lane, not the board");

  // What needs the operator and what is being worked on both count; a finished one never does.
  const mixed = queues({ ada: [
    started("s-error", ada, { status: "error", updatedAt: at(5) }),
    started("s-run", ada, { status: "running", updatedAt: at(4) }),
    started("s-idle", ada, { updatedAt: at(3) }),
  ] });
  assert.equal(buildBotsBoard({ bots: [ada], work: mixed, groups }).bots[0]!.sessions, 2);
});

test("a bot whose only live work is a subagent counts no sessions, and a finished started session holding a live subagent counts both", () => {
  const ada = botView("ada", { name: "Ada", updatedAt: at(9) });
  const bo = botView("bo", { name: "Bo", updatedAt: at(8) });
  const groups = [group("g", [
    botChat(ada),
    botChat(bo),
    // Ada's own chat runs one direct subagent and Ada started no session of its own.
    subagent("ada-chat-child", ada.sessionId, { status: "running", updatedAt: at(6) }),
    // Bo's one started session has settled while the subagent inside it still runs.
    started("bo-session", bo, { updatedAt: at(5) }),
    subagent("bo-session-child", "bo-session", { status: "running", updatedAt: at(4) }),
  ])];
  const work = queues({ bo: [started("bo-session", bo, { updatedAt: at(5) })] });
  const board = buildBotsBoard({ bots: [ada, bo], work, groups });
  const cards = new Map(board.bots.map((card) => [card.bot.id, card]));

  const adaCard = cards.get("ada")!;
  assert.equal(adaCard.sessions, 0, "the bot's own chat is not a session it started");
  assert.deepEqual(ids(adaCard.crew), ["ada-chat-child"]);
  assert.equal(adaCard.working, 1);
  assert.equal(adaCard.delegated, 1);

  const boCard = cards.get("bo")!;
  assert.equal(boCard.sessions, 0, "its one started session has settled, so no session is in flight");
  assert.deepEqual(ids(boCard.crew), ["bo-session"], "the finished session stays for the live subagent it holds");
  assert.deepEqual(ids(boCard.crew[0]!.children), ["bo-session-child"]);
  assert.equal(boCard.working, 1);
  assert.equal(boCard.delegated, 2, "the finished session and its live subagent");
  assert.deepEqual(board.summary, { bots: 2, withCrew: 2, delegated: 3, working: 2, waiting: 0, failed: 0 });
});
