/** The Bots landing board is an overview of the visible bots with a fleet summary, counting and drawing only live work: each card is expandable to the live session and nested-subagent tree its bot started, with one crew open at a time and no outputs. A chief whose sessions have settled reads no active work and expands to none of them, and while one of them holds a real in-flight tool call the card counts it and its expanded crew draws it — not the finished sibling, not the finished nested subagent — and its card opens its session; with the subagent itself holding the call the card reads 1 working and no session count and its crew draws the finished parent kept for it with the subagent at depth 2, whose card opens its session; expanding another bot closes the chief's crew, a bot with no live work says so, releasing each call drops it from the crew again, and Create a bot makes a bot and opens its chat (BOT-001). */
import assert from "node:assert/strict";
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const soul = "# Who I am\nA terse fixture bot.\n";
const call = (name: string, input: unknown) => `E2E_CALL:${Buffer.from(JSON.stringify({ name, input })).toString("base64url")}`;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

type ListedSession = {
  id: string;
  title: string;
  status: string;
  cwd: string;
  displayCwd: string;
  parentId?: string;
  subagent?: { label?: string; status: string };
};

test("the Bots landing board counts and draws only live work, opening a running crew node, a nested subagent at depth 2 and their sessions", { tags: ["BOT-001"], platforms: ["web"] }, async ({ screen, hui }) => {
  const { bot } = await hui.api<{ bot: { id: string; name: string } }>("POST", "/__hui/bots", { name: "Board Bot", title: "Board fixture", soul });
  const chief = await hui.createCaptain();
  let createdBotId = "";
  let held: { release(): Promise<void> } | undefined;
  const listed = async () => (await hui.api<{ groups: Array<{ sessions: ListedSession[] }> }>("GET", "/__hui/sessions"))
    .groups.flatMap((group) => group.sessions);
  const find = async (title: string) => (await listed()).find((session) => session.title === title);
  const chiefStatus = async () => (await listed()).find((session) => session.id === chief.sessionId)?.status;
  const statusOf = async (id: string) => (await listed()).find((session) => session.id === id)?.status;
  // A bot's chat answers one brief at a time: wait for its turn to settle before delivering the next brief.
  const promptChief = async (text: string) => {
    await hui.prompt({ id: chief.sessionId }, text);
    await expect.poll(chiefStatus, { timeout: 30_000 }).toBe("idle");
  };
  // A bot card's accessible name: Open <name>'s chat[, <title>]: <activity>, then the stats it prints and nothing else.
  const chiefCardName = (stats: string) => new RegExp(`^Open ${escaped(chief.name)}'s chat(?:, [^:]*)?: [^,]+, ${escaped(stats)}$`, "u");
  try {
    await hui.open("/bots");
    const board = screen.getByTestId("bots-board");
    await expect(board).toBeVisible();
    await expect(board.getByRole("heading", { name: "Your bots", exact: true })).toBeVisible();
    await expect(board.getByRole("heading", { name: "Delegated sessions", exact: true })).toHaveCount(0);
    await expect(board.getByRole("heading", { name: "Outputs", exact: true })).toHaveCount(0);
    await expect(board.getByText("Delegated sessions", { exact: true })).toHaveCount(0);
    await expect(board.getByText("Outputs", { exact: true })).toHaveCount(0);
    const botsList = board.getByRole("list", { name: "Your bots", exact: true });
    await expect(botsList).toBeVisible();
    // The fleet summary sits beside the Your bots heading: bot and active counts, with no pills while nothing works.
    await expect(board.getByText(/^\d+ bots?$/u)).toBeVisible();
    await expect(board.getByText(/^\d+ active$/u)).toBeVisible();
    await expect(board.getByText(/^\d+ (?:working|waiting|failed)$/u)).toHaveCount(0);

    const botCard = board.getByRole("link", { name: /^Open Board Bot's chat, Board fixture: /u });
    await expect(botCard).toBeVisible();
    await expect(botCard).not.toContainText("in flight");
    await expect(botCard).toHaveAttribute("href", `/bots/${bot.id}`);
    await botCard.tap();
    await expect.poll(() => hui.url()).toMatch(new RegExp(`/bots/${escaped(bot.id)}$`, "u"));

    // Two chief-started sessions, and one of them spawns a real nested subagent. Both settle, so both are finished work.
    const firstTitle = "Board started session";
    const secondTitle = "Board second session";
    const start = async (title: string, prompt: string) => {
      await promptChief(call("create_session", { prompt, title, cwd: hui.workspace, worker: "local", worktree: false }));
      await expect.poll(() => find(title), { timeout: 30_000 }).toBeTruthy();
      return (await find(title))!;
    };
    const first = await start(firstTitle, "Report that the board test started you.");
    const second = await start(secondTitle, "Report that the board test started a second session.");
    await hui.prompt(first, "E2E_SUBAGENTS_START");
    const nested = async () => (await listed()).find((session) => session.parentId === first.id);
    await expect.poll(nested, { timeout: 30_000 }).toBeTruthy();
    const subagent = (await nested())!;
    // Let the nested subagent finish its own turn too: finished work is what the board must not draw.
    await expect.poll(() => statusOf(subagent.id), { timeout: 30_000 }).toBe("idle");
    await expect.poll(() => statusOf(first.id), { timeout: 30_000 }).toBe("idle");
    await expect.poll(() => statusOf(second.id), { timeout: 30_000 }).toBe("idle");

    await hui.open("/bots");
    const again = screen.getByTestId("bots-board");
    await expect(again).toBeVisible();
    await expect(again.getByRole("heading", { name: "Delegated sessions", exact: true })).toHaveCount(0);
    await expect(again.getByRole("heading", { name: "Outputs", exact: true })).toHaveCount(0);
    // The chief's settled sessions are finished work: its card counts none of them and its toggle shows none.
    // Its accessible name ends with No active work alone, with no session count and no crew pill beside it.
    const chiefCard = again.getByRole("link", { name: chiefCardName("No active work") });
    await expect(chiefCard).toBeVisible();
    await expect(chiefCard).toHaveAttribute("href", `/bots/${chief.id}`);
    await expect(chiefCard).not.toContainText("in flight");
    await expect(again.getByRole("link", { name: /^Open Board Bot's chat, Board fixture: /u })).toBeVisible();
    await expect(again.getByText(/^\d+ bots?$/u)).toBeVisible();
    await expect(again.getByText(/^\d+ active$/u)).toBeVisible();
    const chiefIdleToggle = again.getByRole("button", { name: new RegExp(`^Show 0 active nodes by ${escaped(chief.name)}$`, "u") });
    await expect(chiefIdleToggle).toHaveAttribute("aria-expanded", "false");
    // Collapsed cards draw no crew tree at all.
    await expect(again.getByTestId("bot-crew")).toHaveCount(0);
    await expect(again.getByTestId("agent-tree")).toHaveCount(0);
    // Neither settled session is anywhere on the board, and a bot with no live work says so.
    await chiefIdleToggle.tap();
    const emptyCrew = again.getByTestId("bot-crew");
    await expect(emptyCrew).toHaveCount(1);
    await expect(emptyCrew).toContainText(`${chief.name} has no active sessions or subagents.`);
    await expect(again.getByTestId("agent-tree")).toHaveCount(0);
    await expect(again.getByText(firstTitle, { exact: true })).toHaveCount(0);
    await expect(again.getByText(secondTitle, { exact: true })).toHaveCount(0);
    await again.getByRole("button", { name: new RegExp(`^Hide 0 active nodes by ${escaped(chief.name)}$`, "u") }).tap();
    await expect(again.getByTestId("bot-crew")).toHaveCount(0);

    // One real in-flight call: the started session runs again, and only that live work is on the board.
    held = await hui.holdTool(first, "read_file", { path: "notes.txt" });
    await expect.poll(() => statusOf(first.id), { timeout: 30_000 }).toBe("running");
    await expect.poll(() => statusOf(second.id), { timeout: 30_000 }).toBe("idle");

    await hui.open("/bots");
    const live = screen.getByTestId("bots-board");
    await expect(live).toBeVisible();
    const runningCard = live.getByRole("link", { name: new RegExp(`^Open ${escaped(chief.name)}'s chat.*1 active session, 1 working`, "u") });
    await expect(runningCard).toBeVisible();
    await expect(live.getByText(/^\d+ active$/u)).toBeVisible();
    // Expanding the chief's card draws its crew region with an Agent Tree holding the running session alone.
    const expand = live.getByRole("button", { name: new RegExp(`^Show 1 active node by ${escaped(chief.name)}$`, "u") });
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await expand.tap();
    const collapse = live.getByRole("button", { name: new RegExp(`^Hide 1 active node by ${escaped(chief.name)}$`, "u") });
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    const crew = live.getByTestId("bot-crew");
    await expect(crew).toHaveCount(1);
    await expect(crew).toBeVisible();
    const tree = crew.getByTestId("agent-tree");
    await expect(tree).toBeVisible();
    const runningLink = tree.getByRole("link", { name: new RegExp(escaped(first.title), "u") });
    await expect(runningLink).toBeVisible();
    await expect(runningLink).toHaveAttribute("href", `/sessions/${first.id}`);
    // The finished sibling and the finished nested subagent stay hidden: only live work is drawn.
    await expect(tree.getByRole("link", { name: new RegExp(escaped(second.title), "u") })).toHaveCount(0);
    await expect(tree.getByRole("link", { name: new RegExp(escaped(subagent.title), "u") })).toHaveCount(0);
    const nodes = await tree.getByTestId("agent-tree-node").all();
    assert.equal(nodes.length, 1, "the crew tree holds the running session and nothing finished");
    assert.equal(await nodes[0]!.getAttribute("data-session-id"), first.id);
    assert.equal(await nodes[0]!.getAttribute("data-depth"), "1");

    // A plain tap on a crew node's card opens its session in the app.
    await runningLink.tap();
    await expect.poll(() => hui.url()).toMatch(new RegExp(`/sessions/${escaped(first.id)}$`, "u"));

    // Expanding a second bot closes the chief's crew: only one .bot-crew is open at a time.
    await hui.open("/bots");
    const reopened = screen.getByTestId("bots-board");
    await expect(reopened).toBeVisible();
    await reopened.getByRole("button", { name: new RegExp(`^Show 1 active node by ${escaped(chief.name)}$`, "u") }).tap();
    await expect(reopened.getByTestId("bot-crew")).toHaveCount(1);
    const boardBotToggle = reopened.getByRole("button", { name: /^(?:Show|Hide) 0 active nodes by Board Bot$/u });
    await boardBotToggle.tap();
    await expect(reopened.getByTestId("bot-crew")).toHaveCount(1);
    await expect(boardBotToggle).toHaveAttribute("aria-expanded", "true");
    await expect(reopened.getByRole("button", { name: new RegExp(`^Show 1 active node by ${escaped(chief.name)}$`, "u") })).toHaveAttribute("aria-expanded", "false");
    await expect(reopened.getByText("Board Bot has no active sessions or subagents.")).toBeVisible();
    await expect(reopened.getByTestId("agent-tree")).toHaveCount(0);
    // Reopening the chief closes Board Bot's empty crew, leaving one crew region again.
    await reopened.getByRole("button", { name: new RegExp(`^Show 1 active node by ${escaped(chief.name)}$`, "u") }).tap();
    await expect(reopened.getByTestId("bot-crew")).toHaveCount(1);
    await expect(boardBotToggle).toHaveAttribute("aria-expanded", "false");
    await expect(reopened.getByTestId("agent-tree")).toBeVisible();
    // Collapsing hides the crew tree and leaves no tree DOM behind.
    await reopened.getByRole("button", { name: new RegExp(`^Hide 1 active node by ${escaped(chief.name)}$`, "u") }).tap();
    await expect(reopened.getByTestId("bot-crew")).toHaveCount(0);
    await expect(reopened.getByTestId("agent-tree")).toHaveCount(0);
    await expect(reopened.getByRole("button", { name: new RegExp(`^Show 1 active node by ${escaped(chief.name)}$`, "u") })).toHaveAttribute("aria-expanded", "false");

    // Releasing the held call settles the session: the board drops it again and the chief reads no live work.
    await held.release();
    held = undefined;
    await expect.poll(() => statusOf(first.id), { timeout: 30_000 }).toBe("idle");
    await hui.open("/bots");
    const settled = screen.getByTestId("bots-board");
    await expect(settled).toBeVisible();
    await expect(settled.getByRole("link", { name: chiefCardName("No active work") })).toBeVisible();
    const settledToggle = settled.getByRole("button", { name: new RegExp(`^Show 0 active nodes by ${escaped(chief.name)}$`, "u") });
    await expect(settledToggle).toBeVisible();
    await settledToggle.tap();
    await expect(settled.getByTestId("bot-crew")).toContainText(`${chief.name} has no active sessions or subagents.`);
    await expect(settled.getByTestId("agent-tree")).toHaveCount(0);

    // The subagent itself holds a real in-flight call: it is the chief's only live work, so the card carries no
    // session count and reads 1 working, and its crew draws the finished parent kept for that child at depth 2.
    held = await hui.holdTool(subagent, "read_file", { path: "notes.txt" });
    await expect.poll(() => statusOf(subagent.id), { timeout: 30_000 }).toBe("running");
    await expect.poll(() => statusOf(first.id), { timeout: 30_000 }).toBe("idle");
    await expect.poll(() => statusOf(second.id), { timeout: 30_000 }).toBe("idle");
    await hui.open("/bots");
    const nestedBoard = screen.getByTestId("bots-board");
    await expect(nestedBoard).toBeVisible();
    const subagentCard = nestedBoard.getByRole("link", { name: chiefCardName("1 working") });
    await expect(subagentCard).toBeVisible();
    await nestedBoard.getByRole("button", { name: new RegExp(`^Show 2 active nodes by ${escaped(chief.name)}$`, "u") }).tap();
    const nestedTree = nestedBoard.getByTestId("bot-crew").getByTestId("agent-tree");
    await expect(nestedTree).toBeVisible();
    // The finished sibling stays hidden: the live subagent under the finished session is all of the crew.
    await expect(nestedTree.getByRole("link", { name: new RegExp(escaped(secondTitle), "u") })).toHaveCount(0);
    const nestedNodes = await nestedTree.getByTestId("agent-tree-node").all();
    assert.equal(nestedNodes.length, 2, "the finished parent and the live subagent under it");
    let parentNode;
    let childNode;
    for (const node of nestedNodes) {
      const id = await node.getAttribute("data-session-id");
      if (id === first.id) parentNode = node;
      if (id === subagent.id) childNode = node;
    }
    assert.ok(parentNode, "the finished parent stays for the live subagent it holds");
    assert.ok(childNode, "the live subagent has a tree node");
    assert.equal(await parentNode.getAttribute("data-depth"), "1");
    assert.equal(await childNode.getAttribute("data-depth"), "2");
    // The subagent sits under the session that spawned it: its card is inside the parent's own node.
    const subagentLink = parentNode.getByRole("link", { name: new RegExp(escaped(subagent.title), "u") });
    await expect(subagentLink).toBeVisible();
    await expect(subagentLink).toHaveAttribute("href", `/sessions/${subagent.id}`);
    // A plain tap on the nested subagent's card opens its session in the app.
    await subagentLink.tap();
    await expect.poll(() => hui.url()).toMatch(new RegExp(`/sessions/${escaped(subagent.id)}$`, "u"));

    // Releasing the subagent's call settles it: the board drops it and the chief reads no live work again.
    await held.release();
    held = undefined;
    await expect.poll(() => statusOf(subagent.id), { timeout: 30_000 }).toBe("idle");
    await hui.open("/bots");
    const afterNested = screen.getByTestId("bots-board");
    await expect(afterNested).toBeVisible();
    await expect(afterNested.getByRole("link", { name: chiefCardName("No active work") })).toBeVisible();
    await expect(afterNested.getByRole("button", { name: new RegExp(`^Show 0 active nodes by ${escaped(chief.name)}$`, "u") })).toBeVisible();

    // The board's own Create a bot makes a bot and opens its chat, as the roster's New bot does.
    await hui.open("/bots");
    const opening = screen.getByTestId("bots-board");
    await expect(opening).toBeVisible();
    await opening.getByRole("button", "Create a bot").tap();
    await expect.poll(() => hui.url()).toMatch(/\/bots\/[0-9a-f-]+$/u);
    createdBotId = (await hui.url()).match(/\/bots\/([0-9a-f-]+)$/u)![1]!;
    expect(createdBotId).not.toBe(bot.id);
  } finally {
    if (held) await held.release().catch(() => undefined);
    // A just-created bot's folder may still be written; the fixture removes anything a test leaves behind anyway.
    if (createdBotId) await hui.api("DELETE", `/__hui/bots/${createdBotId}?permanent=1`).catch(() => undefined);
    await hui.api("PATCH", `/__hui/sessions/${chief.sessionId}`, { unread: false });
    await hui.api("DELETE", `/__hui/bots/${bot.id}?permanent=1`);
  }
});
