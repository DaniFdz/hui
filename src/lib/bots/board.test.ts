import assert from "node:assert/strict";
import { test } from "vitest";
import { BOARD_PR_TITLE_MAX, buildBotsBoard } from "./board.ts";
import { botLook, type BotView } from "./bots.ts";
import type { SessionView } from "../../api/sessions.ts";
import type { SessionPullRequest } from "../../api/schema/github.ts";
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

function pr(number: number, repository = "acme/web", extra: Partial<SessionPullRequest> = {}): SessionPullRequest {
  return { number, repository, url: `https://github.com/${repository}/pull/${number}`, ...extra };
}

function queues(entries: Record<string, readonly SessionView[]>): ReadonlyMap<string, WorkQueue> {
  return botWorkQueues(new Map(Object.entries(entries)));
}

test("an empty board is empty and still carries the three honest zero outputs", () => {
  const board = buildBotsBoard({ bots: [], work: new Map() });
  assert.equal(board.empty, true);
  assert.deepEqual(board.bots, []);
  assert.deepEqual(board.sessions, []);
  assert.deepEqual(board.outputs.map((output) => [output.kind, output.label, output.count, output.detail]), [
    ["pull-requests", "Pull requests", 0, "None yet"],
    ["routines", "Routines", 0, "None yet"],
    ["sessions", "Sessions started", 0, "None yet"],
  ]);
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
  const board = buildBotsBoard({ bots, work });
  assert.equal(board.empty, false);
  assert.deepEqual(board.bots.map((card) => card.name), ["Bo", "Ada"]);
  const ada = board.bots[1]!;
  assert.equal(ada.bot.id, "ada");
  assert.equal(ada.activity, "running");
  assert.equal(ada.activityLabel, "working");
  assert.equal(ada.sessions, 3);
  assert.equal(ada.inFlight, 2);
  assert.equal(ada.color, botLook(working).color);
  const bo = board.bots[0]!;
  assert.equal(bo.activity, "sleeping");
  assert.equal(bo.activityLabel, "sleeping");
  assert.equal(bo.sessions, 0);
  assert.equal(bo.inFlight, 0);
  // A board with only archived or hidden bots is not the empty board, but its lanes carry no visible bot.
  const onlyHidden = buildBotsBoard({ bots: [botView("hidden", { hidden: true })], work: new Map() });
  assert.equal(onlyHidden.empty, false);
  assert.deepEqual(onlyHidden.bots, []);
  assert.deepEqual(onlyHidden.sessions, []);
  assert.equal(onlyHidden.outputs.find((output) => output.kind === "sessions")?.count, 0);
});

test("every delegated session of a visible bot is its own card, grouped by bot then by that bot's queue order", () => {
  // Bo's activity is newest, so the visible roster orders Bo before Ada, and Bo's sessions lead the lane.
  const bo = botView("bo", { name: "Bo", updatedAt: at(9) });
  const ada = botView("ada", { name: "Ada", updatedAt: at(8) });
  const hidden = botView("hidden", { name: "Hidden", hidden: true, updatedAt: at(10) });
  const work = queues({
    bo: [
      session("bo-recent", { title: "Beta work", cwd: "/repo/beta", displayCwd: "~/beta", updatedAt: at(4), status: "idle" }),
      session("bo-waiting", { title: "Answer the review", cwd: "/repo/alpha", displayCwd: "~/alpha", updatedAt: at(3), status: "waiting" }),
      session("bo-working", { title: "Old run", cwd: "/repo/alpha", displayCwd: "~/alpha", updatedAt: at(2), status: "running" }),
    ],
    ada: [
      session("ada-remote", { title: "Remote work", cwd: "/repo/alpha", displayCwd: "devbox:/repo/alpha", updatedAt: at(5), status: "running", worker: { id: "w1", name: "devbox" } }),
    ],
    hidden: [session("hidden-run", { title: "Hidden run", updatedAt: at(6) })],
  });
  const board = buildBotsBoard({ bots: [ada, bo, hidden], work });
  assert.deepEqual(board.bots.map((card) => card.name), ["Bo", "Ada"]);
  assert.deepEqual(board.sessions.map((card) => card.sessionId), [
    "bo-waiting",
    "bo-working",
    "bo-recent",
    "ada-remote",
  ], "Bo's queue first (lane order, newest inside a lane), then Ada's; the hidden bot's session is not drawn");

  const waiting = board.sessions[0]!;
  assert.equal(waiting.title, "Answer the review");
  assert.equal(waiting.botId, "bo");
  assert.equal(waiting.botName, "Bo");
  assert.equal(waiting.color, botLook(bo).color);
  assert.equal(waiting.workspaceName, "alpha");
  assert.equal(waiting.workspacePath, "~/alpha");
  assert.equal(waiting.worker, undefined);
  assert.equal(waiting.lane, "needs-you");
  assert.equal(waiting.laneLabel, "Needs you");
  assert.equal(waiting.statusText, "Waiting for your answer");
  assert.equal(waiting.pullRequest, undefined);

  const working = board.sessions[1]!;
  assert.equal(working.lane, "working");
  assert.equal(working.laneLabel, "Working");
  assert.equal(working.statusText, "Running");

  const recent = board.sessions[2]!;
  assert.equal(recent.lane, "recent");
  assert.equal(recent.laneLabel, "Recent");
  assert.equal(recent.statusText, "Idle");
  assert.equal(recent.workspaceName, "beta");
  assert.equal(recent.workspacePath, "~/beta");

  const remote = board.sessions[3]!;
  assert.equal(remote.botId, "ada");
  assert.equal(remote.botName, "Ada");
  assert.equal(remote.worker, "devbox");
  assert.equal(remote.workspaceName, "alpha");
  assert.equal(remote.workspacePath, "devbox:/repo/alpha");
});

test("a delegated session takes its workspace name from the folder, falling back to the display path or Workspace", () => {
  const bot = botView("ada", { updatedAt: at(9) });
  const work = queues({ ada: [
    session("s-display", { cwd: "/", displayCwd: "~/picked", updatedAt: at(3) }),
    session("s-none", { cwd: "", displayCwd: "", updatedAt: at(2) }),
    session("s-trailing", { cwd: "/home/dani/project/alpha/", displayCwd: "", updatedAt: at(4) }),
  ] });
  const board = buildBotsBoard({ bots: [bot], work });
  const byId = new Map(board.sessions.map((card) => [card.sessionId, card]));
  assert.deepEqual([byId.get("s-trailing")!.workspaceName, byId.get("s-trailing")!.workspacePath], ["alpha", "/home/dani/project/alpha/"]);
  assert.deepEqual([byId.get("s-display")!.workspaceName, byId.get("s-display")!.workspacePath], ["picked", "~/picked"]);
  assert.deepEqual([byId.get("s-none")!.workspaceName, byId.get("s-none")!.workspacePath], ["Workspace", ""]);
});

test("root folders name no workspace: a local root, a Windows drive and a remote worker's root all fall back to Workspace", () => {
  const bot = botView("ada", { updatedAt: at(9) });
  const work = queues({ ada: [
    session("s-drive", { cwd: "C:\\", displayCwd: "C:\\", updatedAt: at(5) }),
    session("s-root", { cwd: "/", displayCwd: "/", updatedAt: at(4) }),
    session("s-remote-root", { cwd: "/", displayCwd: "devbox:/", updatedAt: at(3), worker: { id: "w1", name: "devbox" } }),
    session("s-remote-drive", { cwd: "D:\\", displayCwd: "devbox:D:\\", updatedAt: at(2), worker: { id: "w1", name: "devbox" } }),
    session("s-remote-folder", { cwd: "/repo/alpha", displayCwd: "devbox:/repo/alpha", updatedAt: at(1), worker: { id: "w1", name: "devbox" } }),
  ] });
  const board = buildBotsBoard({ bots: [bot], work });
  const byId = new Map(board.sessions.map((card) => [card.sessionId, card]));
  assert.equal(byId.get("s-drive")!.workspaceName, "Workspace");
  assert.equal(byId.get("s-root")!.workspaceName, "Workspace");
  assert.equal(byId.get("s-remote-root")!.workspaceName, "Workspace");
  assert.equal(byId.get("s-remote-drive")!.workspaceName, "Workspace");
  assert.equal(byId.get("s-remote-folder")!.workspaceName, "alpha");
  assert.equal(byId.get("s-remote-folder")!.workspacePath, "devbox:/repo/alpha");
});

test("no cap: every delegated session is drawn, however many a bot started and however many folders they touch", () => {
  const bot = botView("ada", { updatedAt: at(9) });
  // Fifteen sessions in one folder plus one each in ten more, well past the old workspace and block caps.
  const sessions = Array.from({ length: 15 }, (_, index) => session(`s-same-${String(index).padStart(2, "0")}`, { cwd: "/work/one", updatedAt: at(index + 1) }));
  sessions.push(...Array.from({ length: 10 }, (_, index) => session(`s-folder-${index}`, { cwd: `/work/folder-${index}`, updatedAt: at(30 + index) })));
  const board = buildBotsBoard({ bots: [bot], work: queues({ ada: sessions }) });
  assert.equal(board.sessions.length, 25);
  assert.equal(board.bots[0]!.sessions, 25);
  assert.deepEqual(new Set(board.sessions.map((card) => card.sessionId)).size, 25);
  assert.ok(!("moreWorkspaces" in board), "the board no longer reports hidden workspaces");
  assert.equal(board.outputs.find((output) => output.kind === "sessions")?.count, 25);
});

test("pull requests are distinct across sessions and the newest session with one names the detail", () => {
  const longTitle = "Fix the landing board with a very long title that keeps going well past the clip";
  const bot = botView("ada", { updatedAt: at(9) });
  const work = queues({ ada: [
    session("s-new", { updatedAt: at(9), pullRequests: [pr(42, "acme/web", { title: longTitle })] }),
    session("s-old", { updatedAt: at(7), pullRequests: [
      pr(42),
      { number: 7, repository: "acme/api", url: "" },
    ] }),
    session("s-same-fallback", { updatedAt: at(6), pullRequests: [{ number: 7, repository: "acme/api", url: "" }] }),
  ] });
  const board = buildBotsBoard({ bots: [bot], work });
  const pullRequests = board.outputs.find((output) => output.kind === "pull-requests")!;
  assert.equal(pullRequests.count, 2, "the repeated PR URL and the repeated repository#number each count once");
  assert.ok(pullRequests.detail.startsWith("#42 · "), "the newest session's first PR");
  assert.ok(pullRequests.detail.endsWith("…"));
  assert.ok(pullRequests.detail.length <= "#42 · ".length + BOARD_PR_TITLE_MAX);

  const untitled = buildBotsBoard({
    bots: [bot],
    work: queues({ ada: [session("s-pr", { pullRequests: [pr(43, "acme/web", { title: undefined })] })] }),
  });
  assert.equal(untitled.outputs.find((output) => output.kind === "pull-requests")?.detail, "#43");
  assert.equal(untitled.sessions[0]!.pullRequest, "#43", "a session card carries its latest pull request");
});

test("the newest session names the detail with its newest pull request, and a URL and bare reference to one count once", () => {
  const bot = botView("ada", { updatedAt: at(9) });
  const work = queues({ ada: [
    session("s-newest", { updatedAt: at(9), pullRequests: [
      pr(11, "acme/web", { title: "First in the list" }),
      { number: 12, repository: "Acme/API", url: "https://github.com/Acme/API/pull/12", title: "The one that shipped" },
    ] }),
    session("s-older", { updatedAt: at(7), pullRequests: [
      { number: 12, repository: "acme/api", url: "" },
      { number: 12, repository: "ACME/api", url: "https://github.com/acme/api/pull/12" },
    ] }),
  ] });
  const board = buildBotsBoard({ bots: [bot], work });
  const pullRequests = board.outputs.find((output) => output.kind === "pull-requests")!;
  assert.equal(pullRequests.detail, "#12 · The one that shipped", "the newest session's last pull request names the detail");
  assert.equal(pullRequests.count, 2, "acme/api#12 counts once however its repository is cased and whether it has a URL");
  const byId = new Map(board.sessions.map((card) => [card.sessionId, card]));
  assert.equal(byId.get("s-newest")!.pullRequest, "#12 · The one that shipped");
  assert.equal(byId.get("s-older")!.pullRequest, "#12");
});

test("output totals count only visible bots, and a board with no work has no session cards and zero outputs", () => {
  const visibleA = botView("ada", { routines: 2, updatedAt: at(9) });
  const visibleB = botView("bo", { routines: 3, updatedAt: at(8) });
  const hidden = botView("hidden", { hidden: true, routines: 10, updatedAt: at(10) });
  const archived = botView("archived", { archived: true, routines: 5, updatedAt: at(7) });
  const work = queues({
    ada: [
      session("s-1", { title: "Old the board", updatedAt: at(4) }),
      session("s-2", { title: "Newest visible", updatedAt: at(8) }),
    ],
    bo: [session("s-3", { title: "Bo's run", updatedAt: at(6) })],
    hidden: [session("s-hidden", { title: "Hidden run", updatedAt: at(9) })],
  });
  const board = buildBotsBoard({ bots: [visibleA, visibleB, hidden, archived], work });
  const output = (kind: string) => board.outputs.find((entry) => entry.kind === kind)!;
  assert.equal(output("routines").count, 5);
  assert.equal(output("routines").detail, "5 scheduled");
  assert.equal(output("sessions").count, 3);
  assert.equal(output("sessions").detail, "Newest visible");
  assert.equal(output("pull-requests").count, 0);
  assert.equal(output("pull-requests").detail, "None yet");
  assert.deepEqual(board.sessions.map((card) => card.sessionId), ["s-2", "s-1", "s-3"]);

  const noWork = buildBotsBoard({ bots: [botView("quiet")], work: new Map() });
  assert.equal(noWork.empty, false);
  assert.deepEqual(noWork.sessions, []);
  assert.deepEqual(noWork.outputs.map((entry) => [entry.count, entry.detail]), [[0, "None yet"], [0, "None yet"], [0, "None yet"]]);
  assert.equal(noWork.bots[0]!.sessions, 0);
  assert.equal(noWork.bots[0]!.inFlight, 0);
});
