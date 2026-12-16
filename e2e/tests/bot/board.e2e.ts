/** The Bots landing board shows every visible bot, the workspaces its bots started sessions in and what came out of them, all read from the gateway's own bots and started sessions; its cards open their pages and its Create a bot makes a bot and opens its chat (BOT-001). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const soul = "# Who I am\nA terse fixture bot.\n";
const call = (name: string, input: unknown) => `E2E_CALL:${Buffer.from(JSON.stringify({ name, input })).toString("base64url")}`;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

type ListedSession = { id: string; title: string; status: string };

test("the Bots landing board draws a card for the bot, a workspace card from a started session and the three outputs, and its cards open their pages", { tags: ["BOT-001"], platforms: ["web"] }, async ({ screen, hui }) => {
  const { bot } = await hui.api<{ bot: { id: string; name: string } }>("POST", "/__hui/bots", { name: "Board Bot", title: "Board fixture", soul });
  const chief = await hui.createChief();
  let createdBotId = "";
  try {
    await hui.open("/bots");
    const board = screen.getByTestId("bots-board");
    await expect(board).toBeVisible();
    await expect(board.getByRole("heading", { name: "Your bots", exact: true })).toBeVisible();
    await expect(board.getByRole("heading", { name: "Workspaces", exact: true })).toBeVisible();
    await expect(board.getByRole("heading", { name: "Outputs", exact: true })).toBeVisible();
    await expect(board.getByRole("list", { name: "Your bots", exact: true })).toBeVisible();
    await expect(board.getByRole("list", { name: "Workspaces", exact: true })).toBeAttached();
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

    // A chief's create_session makes a real workspace card from the started-session work queue.
    const title = "Board started session";
    await hui.prompt({ id: chief.sessionId }, call("create_session", {
      prompt: "Report that the board test started you.",
      title,
      cwd: hui.workspace,
      worker: "local",
      worktree: false,
    }));
    const find = async () => (await hui.api<{ groups: Array<{ sessions: ListedSession[] }> }>("GET", "/__hui/sessions"))
      .groups.flatMap((group) => group.sessions).find((session) => session.title === title);
    await expect.poll(find, { timeout: 30_000 }).toBeTruthy();
    const created = (await find())!;

    await hui.open("/bots");
    const again = screen.getByTestId("bots-board");
    await expect(again).toBeVisible();
    const workspaceCard = again.getByRole("link", { name: new RegExp(`^Open ${escaped(title)} in `, "u") });
    await expect(workspaceCard).toBeVisible();
    await expect(workspaceCard).toHaveAttribute("href", `/sessions/${created.id}`);
    await expect(workspaceCard.getByText(title, { exact: true })).toBeVisible();
    // The card names the lane its newest update sits in and draws the activity strip beside it.
    await expect(workspaceCard.getByText(/^(?:Needs you|Working|Recent)$/u)).toBeVisible();
    await expect(workspaceCard.getByTestId("workspace-activity")).toBeVisible();
    // The sessions output reports a real started-session count now that a bot started one.
    const outputsAgain = again.getByRole("list", { name: "Outputs", exact: true });
    await expect(outputsAgain).toBeVisible();
    await expect.poll(async () => hui.textOf(outputsAgain)).toMatch(/Sessions started\s*[1-9]\d*/u);
    await workspaceCard.tap();
    await expect.poll(() => hui.url()).toMatch(new RegExp(`/sessions/${escaped(created.id)}$`, "u"));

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
