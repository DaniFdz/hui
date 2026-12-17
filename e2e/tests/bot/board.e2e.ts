/** The Bots landing board is an overview of the visible bots with a fleet summary, each card expandable to the delegated session and nested-subagent tree its bot started, with one crew open at a time and no outputs: expanding Chief of Staff shows both chief-started sessions and a real nested subagent, whose card opens its session, expanding another bot closes the chief's crew, and collapsing hides the tree; Create a bot makes a bot and opens its chat (BOT-001). */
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

test("the Bots landing board is an overview of expandable bot cards whose crew tree shows delegated sessions and nested subagents", { tags: ["BOT-001"], platforms: ["web"] }, async ({ screen, hui }) => {
  const { bot } = await hui.api<{ bot: { id: string; name: string } }>("POST", "/__hui/bots", { name: "Board Bot", title: "Board fixture", soul });
  const chief = await hui.createChief();
  let createdBotId = "";
  const listed = async () => (await hui.api<{ groups: Array<{ sessions: ListedSession[] }> }>("GET", "/__hui/sessions"))
    .groups.flatMap((group) => group.sessions);
  const find = async (title: string) => (await listed()).find((session) => session.title === title);
  const chiefStatus = async () => (await listed()).find((session) => session.id === chief.sessionId)?.status;
  // A bot's chat answers one brief at a time: wait for its turn to settle before delivering the next brief.
  const promptChief = async (text: string) => {
    await hui.prompt({ id: chief.sessionId }, text);
    await expect.poll(chiefStatus, { timeout: 30_000 }).toBe("idle");
  };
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
    // The fleet summary sits beside the Your bots heading: bot and delegated counts, with no pills while nothing works.
    await expect(board.getByText(/^\d+ bots?$/u)).toBeVisible();
    await expect(board.getByText(/^\d+ delegated$/u)).toBeVisible();
    await expect(board.getByText(/^\d+ (?:working|waiting|failed)$/u)).toHaveCount(0);

    const botCard = board.getByRole("link", { name: /^Open Board Bot's chat, Board fixture: /u });
    await expect(botCard).toBeVisible();
    await expect(botCard).not.toContainText("in flight");
    await expect(botCard).toHaveAttribute("href", `/bots/${bot.id}`);
    await botCard.tap();
    await expect.poll(() => hui.url()).toMatch(new RegExp(`/bots/${escaped(bot.id)}$`, "u"));

    // Two chief-started sessions, and one of them spawns a real nested subagent.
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

    await hui.open("/bots");
    const again = screen.getByTestId("bots-board");
    await expect(again).toBeVisible();
    await expect(again.getByRole("heading", { name: "Delegated sessions", exact: true })).toHaveCount(0);
    await expect(again.getByRole("heading", { name: "Outputs", exact: true })).toHaveCount(0);
    // The chief's bot card counts both delegated sessions, and Board Bot keeps its own card.
    const chiefCard = again.getByRole("link", { name: new RegExp(`^Open ${escaped(chief.name)}'s chat.*2 sessions`, "u") });
    await expect(chiefCard).toBeVisible();
    await expect(chiefCard).toHaveAttribute("href", `/bots/${chief.id}`);
    await expect(chiefCard).not.toContainText("in flight");
    await expect(again.getByRole("link", { name: /^Open Board Bot's chat, Board fixture: /u })).toBeVisible();
    await expect(again.getByText(/^\d+ bots?$/u)).toBeVisible();
    await expect(again.getByText(/^\d+ delegated$/u)).toBeVisible();
    // Collapsed cards draw no crew tree at all.
    await expect(again.getByTestId("bot-crew")).toHaveCount(0);
    await expect(again.getByTestId("agent-tree")).toHaveCount(0);

    // Expanding the chief's card draws its crew region with an Agent Tree holding both delegated sessions and the
    // nested subagent beneath the session that spawned it.
    const expand = again.getByRole("button", { name: new RegExp(`^Show \\d+ delegated nodes? by ${escaped(chief.name)}$`, "u") });
    await expect(expand).toHaveAttribute("aria-expanded", "false");
    await expand.tap();
    const collapse = again.getByRole("button", { name: new RegExp(`^Hide \\d+ delegated nodes? by ${escaped(chief.name)}$`, "u") });
    await expect(collapse).toHaveAttribute("aria-expanded", "true");
    const crew = again.getByTestId("bot-crew");
    await expect(crew).toHaveCount(1);
    await expect(crew).toBeVisible();
    const tree = crew.getByTestId("agent-tree");
    await expect(tree).toBeVisible();
    for (const created of [first, second]) {
      const card = tree.getByRole("link", { name: new RegExp(escaped(created.title), "u") });
      await expect(card).toBeVisible();
      await expect(card).toHaveAttribute("href", `/sessions/${created.id}`);
    }
    const subagentCard = tree.getByRole("link", { name: new RegExp(escaped(subagent.title), "u") });
    await expect(subagentCard).toBeVisible();
    await expect(subagentCard).toHaveAttribute("href", `/sessions/${subagent.id}`);
    // The nested subagent sits under the session that spawned it: its node is inside the parent's node at depth 2.
    const nodes = await tree.getByTestId("agent-tree-node").all();
    let parentNode;
    for (const node of nodes) if ((await node.getAttribute("data-session-id")) === first.id) parentNode = node;
    assert.ok(parentNode, "the first session has a tree node");
    await expect(parentNode.getByRole("link", { name: new RegExp(escaped(subagent.title), "u") })).toBeVisible();
    assert.equal(await parentNode.getAttribute("data-depth"), "1");
    let subagentNode;
    for (const node of nodes) if ((await node.getAttribute("data-session-id")) === subagent.id) subagentNode = node;
    assert.ok(subagentNode, "the nested subagent has a tree node");
    assert.equal(await subagentNode.getAttribute("data-depth"), "2");

    // Expanding a second bot closes the chief's crew: only one .bot-crew is open at a time.
    const boardBotToggle = again.getByRole("button", { name: /^(?:Show|Hide) 0 delegated nodes by Board Bot$/u });
    await boardBotToggle.tap();
    await expect(again.getByTestId("bot-crew")).toHaveCount(1);
    await expect(boardBotToggle).toHaveAttribute("aria-expanded", "true");
    await expect(again.getByRole("button", { name: new RegExp(`^Show \\d+ delegated nodes? by ${escaped(chief.name)}$`, "u") })).toHaveAttribute("aria-expanded", "false");
    await expect(again.getByText("Board Bot has not delegated any sessions or subagents yet.")).toBeVisible();
    await expect(again.getByTestId("agent-tree")).toHaveCount(0);
    // Reopening the chief closes Board Bot's empty crew, leaving one crew region again.
    await again.getByRole("button", { name: new RegExp(`^Show \\d+ delegated nodes? by ${escaped(chief.name)}$`, "u") }).tap();
    await expect(again.getByTestId("bot-crew")).toHaveCount(1);
    await expect(boardBotToggle).toHaveAttribute("aria-expanded", "false");
    await expect(again.getByTestId("agent-tree")).toBeVisible();

    // A plain tap on the nested subagent's card opens its session in the app.
    await subagentCard.tap();
    await expect.poll(() => hui.url()).toMatch(new RegExp(`/sessions/${escaped(subagent.id)}$`, "u"));

    // Collapsing hides the crew tree and leaves no tree DOM behind.
    await hui.open("/bots");
    const reopened = screen.getByTestId("bots-board");
    await expect(reopened).toBeVisible();
    await reopened.getByRole("button", { name: new RegExp(`^Show \\d+ delegated nodes? by ${escaped(chief.name)}$`, "u") }).tap();
    await expect(reopened.getByTestId("bot-crew")).toHaveCount(1);
    await reopened.getByRole("button", { name: new RegExp(`^Hide \\d+ delegated nodes? by ${escaped(chief.name)}$`, "u") }).tap();
    await expect(reopened.getByTestId("bot-crew")).toHaveCount(0);
    await expect(reopened.getByTestId("agent-tree")).toHaveCount(0);
    await expect(reopened.getByRole("button", { name: new RegExp(`^Show \\d+ delegated nodes? by ${escaped(chief.name)}$`, "u") })).toHaveAttribute("aria-expanded", "false");

    // The board's own Create a bot makes a bot and opens its chat, as the roster's New bot does.
    await hui.open("/bots");
    const opening = screen.getByTestId("bots-board");
    await expect(opening).toBeVisible();
    await opening.getByRole("button", "Create a bot").tap();
    await expect.poll(() => hui.url()).toMatch(/\/bots\/[0-9a-f-]+$/u);
    createdBotId = (await hui.url()).match(/\/bots\/([0-9a-f-]+)$/u)![1]!;
    expect(createdBotId).not.toBe(bot.id);
  } finally {
    // A just-created bot's folder may still be written; the fixture removes anything a test leaves behind anyway.
    if (createdBotId) await hui.api("DELETE", `/__hui/bots/${createdBotId}?permanent=1`).catch(() => undefined);
    await hui.api("PATCH", `/__hui/sessions/${chief.sessionId}`, { unread: false });
    await hui.api("DELETE", `/__hui/bots/${bot.id}?permanent=1`);
  }
});
