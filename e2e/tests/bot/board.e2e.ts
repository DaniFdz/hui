/** The Bots landing board shows every visible bot and every session those bots delegate to, as rows (Your bots, Delegated sessions, Outputs), all read from the gateway's own bots and started sessions; its cards open their pages and its Create a bot makes a bot and opens its chat (BOT-001). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const soul = "# Who I am\nA terse fixture bot.\n";
const call = (name: string, input: unknown) => `E2E_CALL:${Buffer.from(JSON.stringify({ name, input })).toString("base64url")}`;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

type ListedSession = { id: string; title: string; status: string; cwd: string; displayCwd: string };

test("the Bots landing board draws every bot and every delegated session as rows, with the three outputs, and its cards open their pages", { tags: ["BOT-001"], platforms: ["web"] }, async ({ screen, hui }) => {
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
    await expect(board.getByRole("heading", { name: "Delegated sessions", exact: true })).toBeVisible();
    await expect(board.getByRole("heading", { name: "Outputs", exact: true })).toBeVisible();
    const botsList = board.getByRole("list", { name: "Your bots", exact: true });
    await expect(botsList).toBeVisible();
    const sessionsList = board.getByRole("list", { name: "Delegated sessions", exact: true });
    await expect(sessionsList).toBeAttached();
    const outputs = board.getByRole("list", { name: "Outputs", exact: true });
    await expect(outputs).toBeVisible();
    for (const label of ["Pull requests", "Routines", "Sessions started"]) {
      await expect(outputs.getByText(label, { exact: true })).toBeVisible();
    }

    const botCard = board.getByRole("link", { name: /^Open Board Bot's chat, Board fixture: /u });
    await expect(botCard).toBeVisible();
    await expect(botCard).toHaveAttribute("href", `/bots/${bot.id}`);
    await botCard.tap();
    await expect.poll(() => hui.url()).toMatch(new RegExp(`/bots/${escaped(bot.id)}$`, "u"));

    // Two chief-started sessions make two separate delegated-session cards, both attributed to the chief bot.
    const firstTitle = "Board started session";
    const secondTitle = "Board second session";
    const start = async (title: string, prompt: string) => {
      await promptChief(call("create_session", { prompt, title, cwd: hui.workspace, worker: "local", worktree: false }));
      await expect.poll(() => find(title), { timeout: 30_000 }).toBeTruthy();
      return (await find(title))!;
    };
    const first = await start(firstTitle, "Report that the board test started you.");
    const second = await start(secondTitle, "Report that the board test started a second session.");

    await hui.open("/bots");
    const again = screen.getByTestId("bots-board");
    await expect(again).toBeVisible();
    // The chief's bot card counts both delegated sessions.
    const chiefCard = again.getByRole("link", { name: new RegExp(`^Open ${escaped(chief.name)}'s chat.*2 sessions`, "u") });
    await expect(chiefCard).toBeVisible();
    await expect(chiefCard).toHaveAttribute("href", `/bots/${chief.id}`);
    // Every delegated session has its own card in the Delegated sessions row, attributed to the bot that started it.
    const delegated = again.getByRole("list", { name: "Delegated sessions", exact: true });
    await expect(delegated).toBeVisible();
    const workspaceName = hui.workspace.split(/[\\/]+/u).filter(Boolean).at(-1)!;
    for (const created of [first, second]) {
      const card = delegated.getByRole("link", { name: new RegExp(`^Open ${escaped(created.title)} by ${escaped(chief.name)} in ${escaped(workspaceName)} `, "u") });
      await expect(card).toBeVisible();
      await expect(card).toHaveAttribute("href", `/sessions/${created.id}`);
      await expect(card).toHaveAttribute("data-bot-id", chief.id);
      await expect(card.getByText(created.title, { exact: true })).toBeVisible();
      await expect(card.getByText(chief.name, { exact: true })).toBeVisible();
      await expect(card.getByText(workspaceName, { exact: true })).toBeVisible();
      await expect(card.getByText(created.displayCwd || created.cwd, { exact: true })).toBeVisible();
      // The card's footer names what the session is doing and the lane it sits in.
      await expect(card.getByText(/^(?:Idle|Running|Waiting for your answer|Starting|Error|Reconnecting|Disconnected)$/u)).toBeVisible();
      await expect(card.getByText(/^(?:Needs you|Working|Recent)$/u)).toBeVisible();
    }
    // The sessions output reports a real started-session count now that a bot started two.
    const outputsAgain = again.getByRole("list", { name: "Outputs", exact: true });
    await expect(outputsAgain).toBeVisible();
    await expect.poll(async () => hui.textOf(outputsAgain)).toMatch(/Sessions started\s*[2-9]\d*/u);
    // A plain tap on a delegated session's card opens that session in the app.
    const firstCard = delegated.getByRole("link", { name: new RegExp(`^Open ${escaped(firstTitle)} by `, "u") });
    await firstCard.tap();
    await expect.poll(() => hui.url()).toMatch(new RegExp(`/sessions/${escaped(first.id)}$`, "u"));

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
