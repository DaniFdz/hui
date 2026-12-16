import assert from "node:assert/strict";
import { test } from "vitest";
import { BOARD_BLOCKS_CAP, BOARD_PR_TITLE_MAX, BOARD_WORKSPACE_CAP, buildBotsBoard } from "./board.ts";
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
  assert.deepEqual(board.workspaces, []);
  assert.equal(board.moreWorkspaces, 0);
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
  assert.deepEqual(onlyHidden.workspaces, []);
  assert.equal(onlyHidden.outputs.find((output) => output.kind === "sessions")?.count, 0);
});

test("started sessions group by worker and folder, with the newest update, its lane and distinct bots", () => {
  const boss = botView("boss", { name: "Boss" });
  const helper = botView("helper", { name: "Helper" });
  const work = queues({
    boss: [
      session("s-old", { title: "Old run", cwd: "/repo/alpha", displayCwd: "~/alpha", updatedAt: at(5), status: "running", createdBy: { id: "boss", handle: "boss", name: "Boss" } }),
      session("s-latest", { title: "Answer the review", cwd: "/repo/alpha", displayCwd: "~/alpha", updatedAt: at(8), status: "waiting" }),
      session("s-beta", { title: "Beta work", cwd: "/repo/beta", displayCwd: "~/beta", updatedAt: at(9) }),
      session("s-remote", { title: "Remote work", cwd: "/repo/alpha", displayCwd: "devbox:/repo/alpha", updatedAt: at(6), worker: { id: "w1", name: "devbox" } }),
    ],
    helper: [
      session("s-helper", { title: "Helper pass", cwd: "/repo/alpha", displayCwd: "~/alpha", updatedAt: at(7) }),
    ],
  });
  const board = buildBotsBoard({ bots: [boss, helper], work });
  assert.deepEqual(board.workspaces.map((workspace) => workspace.name), ["beta", "alpha", "alpha"]);
  assert.deepEqual(board.workspaces.map((workspace) => workspace.workerId), ["local", "local", "w1"]);
  const beta = board.workspaces[0]!;
  assert.equal(beta.path, "~/beta");
  assert.equal(beta.updates, 1);
  assert.equal(beta.latest.title, "Beta work");
  assert.equal(beta.latest.laneLabel, "Recent");

  const alpha = board.workspaces[1]!;
  assert.equal(alpha.key, "local\u0000/repo/alpha");
  assert.equal(alpha.name, "alpha");
  assert.equal(alpha.path, "~/alpha");
  assert.equal(alpha.worker, undefined);
  assert.equal(alpha.updates, 3);
  assert.equal(alpha.latest.sessionId, "s-latest");
  assert.equal(alpha.latest.title, "Answer the review");
  assert.equal(alpha.latest.botId, "boss");
  assert.equal(alpha.latest.botName, "Boss");
  assert.equal(alpha.latest.color, botLook(boss).color);
  assert.equal(alpha.latest.lane, "needs-you");
  assert.equal(alpha.latest.laneLabel, "Needs you");
  assert.equal(alpha.latest.updatedAt, at(8));
  assert.deepEqual(alpha.bots.map((bot) => bot.name), ["Boss", "Helper"], "distinct bots, newest session first");
  assert.deepEqual(alpha.blocks.map((block) => [block.sessionId, block.botId, block.lane, block.color]), [
    ["s-latest", "boss", "needs-you", botLook(boss).color],
    ["s-helper", "helper", "recent", botLook(helper).color],
    ["s-old", "boss", "working", botLook(boss).color],
  ]);

  const remote = board.workspaces[2]!;
  assert.equal(remote.worker, "devbox");
  assert.equal(remote.key, "w1\u0000/repo/alpha");
  assert.equal(remote.path, "devbox:/repo/alpha");
  assert.equal(remote.updates, 1);
});

test("a workspace takes its name from the folder, falling back to the display path or Workspace", () => {
  const bot = botView("ada");
  const work = queues({ ada: [
    session("s-display", { cwd: "/", displayCwd: "~/picked", updatedAt: at(3) }),
    session("s-none", { cwd: "", displayCwd: "", updatedAt: at(2) }),
    session("s-trailing", { cwd: "/home/dani/project/alpha/", displayCwd: "", updatedAt: at(4) }),
  ] });
  const board = buildBotsBoard({ bots: [bot], work });
  assert.deepEqual(board.workspaces.map((workspace) => [workspace.name, workspace.path]), [
    ["alpha", "/home/dani/project/alpha/"],
    ["picked", "~/picked"],
    ["Workspace", ""],
  ]);
});

test("root folders name no workspace: a local root, a Windows drive and a remote worker's root all fall back to Workspace", () => {
  const bot = botView("ada");
  const work = queues({ ada: [
    session("s-drive", { cwd: "C:\\", displayCwd: "C:\\", updatedAt: at(5) }),
    session("s-root", { cwd: "/", displayCwd: "/", updatedAt: at(4) }),
    session("s-remote-root", { cwd: "/", displayCwd: "devbox:/", updatedAt: at(3), worker: { id: "w1", name: "devbox" } }),
    session("s-remote-drive", { cwd: "D:\\", displayCwd: "devbox:D:\\", updatedAt: at(2), worker: { id: "w1", name: "devbox" } }),
    session("s-remote-folder", { cwd: "/repo/alpha", displayCwd: "devbox:/repo/alpha", updatedAt: at(1), worker: { id: "w1", name: "devbox" } }),
  ] });
  const board = buildBotsBoard({ bots: [bot], work });
  assert.deepEqual(board.workspaces.map((workspace) => [workspace.worker ?? "local", workspace.name]), [
    ["local", "Workspace"],
    ["local", "Workspace"],
    ["devbox", "Workspace"],
    ["devbox", "Workspace"],
    ["devbox", "alpha"],
  ]);
});

test("activity blocks cap at 12 while the update count keeps every session", () => {
  const bot = botView("ada");
  const sessions = Array.from({ length: 15 }, (_, index) => session(`s-${String(index).padStart(2, "0")}`, { cwd: "/work/one", updatedAt: at(index + 1) }));
  const board = buildBotsBoard({ bots: [bot], work: queues({ ada: sessions }) });
  const workspace = board.workspaces[0]!;
  assert.equal(workspace.updates, 15);
  assert.equal(workspace.blocks.length, BOARD_BLOCKS_CAP);
  assert.equal(workspace.blocks[0]!.sessionId, "s-14", "blocks order newest first");
  assert.equal(workspace.blocks.at(-1)!.sessionId, "s-03");
});

test("workspaces cap at 8, sort newest first then by key, and report the rest in moreWorkspaces", () => {
  const bot = botView("ada");
  const sessions = Array.from({ length: 10 }, (_, index) => session(`s-${index}`, { cwd: `/work/${String.fromCharCode(106 - index)}`, updatedAt: at(index + 1) }));
  // Two workspaces share the newest update time: the key breaks the tie.
  sessions.push(session("s-tie-a", { cwd: "/work/aa", updatedAt: at(12) }));
  const board = buildBotsBoard({ bots: [bot], work: queues({ ada: sessions }) });
  assert.equal(board.workspaces.length, BOARD_WORKSPACE_CAP);
  assert.equal(board.moreWorkspaces, 3, "11 workspaces in all, 8 drawn");
  assert.deepEqual(board.workspaces.map((workspace) => workspace.name), ["aa", "a", "b", "c", "d", "e", "f", "g"]);
  assert.equal(board.workspaces[0]!.latest.sessionId, "s-tie-a", "the newest time leads");
  // A second board where the tie decides between two kept folders.
  const tied = buildBotsBoard({
    bots: [bot],
    work: queues({ ada: [
      session("s-b", { cwd: "/work/b", updatedAt: at(5) }),
      session("s-a", { cwd: "/work/a", updatedAt: at(5) }),
    ] }),
  });
  assert.deepEqual(tied.workspaces.map((workspace) => workspace.name), ["a", "b"]);
});

test("pull requests are distinct across sessions and the newest session with one names the detail", () => {
  const longTitle = "Fix the landing board with a very long title that keeps going well past the clip";
  const bot = botView("ada");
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
});

test("the newest session names the detail with its newest pull request, and a URL and bare reference to one count once", () => {
  const bot = botView("ada");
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
});

test("output totals count only visible bots, and a board with no work has no workspaces and zero outputs", () => {
  const visibleA = botView("ada", { routines: 2 });
  const visibleB = botView("bo", { routines: 3 });
  const hidden = botView("hidden", { hidden: true, routines: 10 });
  const archived = botView("archived", { archived: true, routines: 5 });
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

  const noWork = buildBotsBoard({ bots: [botView("quiet")], work: new Map() });
  assert.equal(noWork.empty, false);
  assert.deepEqual(noWork.workspaces, []);
  assert.equal(noWork.moreWorkspaces, 0);
  assert.deepEqual(noWork.outputs.map((entry) => [entry.count, entry.detail]), [[0, "None yet"], [0, "None yet"], [0, "None yet"]]);
  assert.equal(noWork.bots[0]!.sessions, 0);
  assert.equal(noWork.bots[0]!.inFlight, 0);
});
