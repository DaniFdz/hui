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

test("visible bots exclude archived and hidden ones, order by activity, and carry their queue counts and color", () => {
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
  const board = buildBotsBoard({ bots, work, groups: [] });
  assert.equal(board.empty, false);
  assert.deepEqual(board.bots.map((card) => card.name), ["Bo", "Ada"]);
  const ada = board.bots[1]!;
  assert.equal(ada.bot.id, "ada");
  assert.equal(ada.activity, "running");
  assert.equal(ada.activityLabel, "working");
  assert.equal(ada.sessions, 3);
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

test("a bot's crew is its root's children with nested subagents intact, and delegated counts every node but the bot", () => {
  const ada = botView("ada", { name: "Ada", updatedAt: at(9) });
  const bo = botView("bo", { name: "Bo", updatedAt: at(8) });
  const groups = [group("E2E group", [
    botChat(ada),
    botChat(bo),
    started("ada-one", ada, { updatedAt: at(6) }),
    started("ada-two", ada, { updatedAt: at(5) }),
    // Four subagents under the two sessions, nested three levels deep.
    subagent("ada-one-child-a", "ada-one", { updatedAt: at(4) }),
    subagent("ada-one-child-b", "ada-one", { updatedAt: at(3) }),
    subagent("ada-one-grandchild-a", "ada-one-child-a", { updatedAt: at(2) }),
    subagent("ada-one-grandchild-b", "ada-one-child-a", { updatedAt: at(1) }),
    started("bo-one", bo, { updatedAt: at(7) }),
  ])];
  const board = buildBotsBoard({ bots: [ada, bo], work: new Map(), groups });
  const cards = new Map(board.bots.map((card) => [card.bot.id, card]));

  const adaCard = cards.get("ada")!;
  assert.equal(adaCard.delegated, 6, "2 started sessions and 4 subagents, not the bot itself");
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
  assert.deepEqual(board.summary, { bots: 2, withCrew: 2, delegated: 7, working: 0, waiting: 0, failed: 0 });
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
  const startedSessions = Array.from({ length: 25 }, (_, index) => started(`s-${String(index).padStart(2, "0")}`, ada, { updatedAt: at(index + 1) }));
  const helpers = Array.from({ length: 12 }, (_, index) => subagent(`helper-${index}`, startedSessions[index]!.id, { updatedAt: at(30 + index) }));
  const board = buildBotsBoard({ bots: [ada], work: new Map(), groups: [group("g", [botChat(ada), ...startedSessions, ...helpers])] });
  const card = board.bots[0]!;
  assert.equal(card.crew.length, 25);
  assert.equal(card.delegated, 37, "25 started sessions plus 12 subagents");
  const all = card.crew.flatMap((node) => [node.session.id, ...node.children.map((child) => child.session.id)]);
  assert.equal(new Set(all).size, 37);
  assert.deepEqual(new Set(all), new Set([...startedSessions.map((entry) => entry.id), ...helpers.map((entry) => entry.id)]));
});

test("a bot with no root in the registry, or whose chat is archived, has an empty crew and zero delegated", () => {
  const missing = botView("missing", { updatedAt: at(9) });
  const archivedBot = botView("shelved", { updatedAt: at(8) });
  const groups = [group("g", [
    started("orphan", missing, { updatedAt: at(5) }),
    botChat(archivedBot, { archived: true }),
    started("shelved-work", archivedBot, { updatedAt: at(4) }),
  ])];
  const board = buildBotsBoard({ bots: [missing, archivedBot], work: new Map(), groups });
  const cards = new Map(board.bots.map((card) => [card.bot.id, card]));
  assert.deepEqual(cards.get("missing")!.crew, []);
  assert.equal(cards.get("missing")!.delegated, 0);
  assert.deepEqual(cards.get("shelved")!.crew, [], "an archived bot chat is not a root");
  assert.equal(cards.get("shelved")!.delegated, 0);
});

test("a bot root is found by its session id when the session's bot id differs", () => {
  const ada = botView("ada", { sessionId: "chat-ada", updatedAt: at(9) });
  const groups = [group("g", [
    session("chat-ada", { bot: { id: "elsewhere", handle: "elsewhere", name: "Elsewhere" }, title: "Ada's chat" }),
    subagent("chat-child", "chat-ada", { updatedAt: at(5) }),
  ])];
  const board = buildBotsBoard({ bots: [ada], work: new Map(), groups });
  assert.deepEqual(ids(board.bots[0]!.crew), ["chat-child"], "the root is found by the bot's chat session id");
  assert.equal(board.bots[0]!.delegated, 1);
});

test("archived sessions and subagents are left out of the crew", () => {
  const ada = botView("ada", { updatedAt: at(9) });
  const groups = [group("g", [
    botChat(ada),
    started("live", ada, { updatedAt: at(5) }),
    started("archived-work", ada, { archived: true, updatedAt: at(6) }),
    subagent("live-child", "live", { updatedAt: at(4) }),
    subagent("archived-child", "live", { archived: true, updatedAt: at(3) }),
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
  const groups = [group("g", [botChat(ada), started("s-wait", ada), started("s-run", ada), started("s-idle", ada)])];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => { throw new Error("buildBotsBoard must not read anything"); }) as typeof fetch;
  try {
    const board = buildBotsBoard({ bots: [ada], work, groups });
    const card = board.bots[0]!;
    assert.equal(card.sessions, 3);
    assert.equal(card.delegated, 3);
    assert.deepEqual(board.summary, { bots: 1, withCrew: 1, delegated: 3, working: 0, waiting: 0, failed: 0 });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
