/** HUI's own bot maker is on a gateway that has never run: the roster lists Steve, Bot maker, its face among the bots, his chat opens on the bot he is, and asked there to make a bot he calls bot_admin, which is always on in his catalog and in no other bot's (BOT-082). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

type ListedBot = {
  id: string; name: string; handle: string; title?: string; tagging?: string; soul: boolean;
  avatar?: { shape?: string; ears?: string; color?: string };
};
type Catalog = { alwaysOn: { name: string }[]; tools: { name: string }[]; disabledTools: string[] };

const json = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

test("a gateway that has never run lists Steve, the bot maker, whose chat creates a bot through bot_admin, always on for him and absent from the bot he made", { tags: ["BOT-082"], platforms: ["web"] }, async ({ screen, hui }) => {
  const bots = async () => (await hui.api<{ bots: ListedBot[] }>("GET", "/__hui/bots")).bots;
  const catalog = async (id: string) => hui.api<Catalog>("GET", `/__hui/bots/${id}/catalog`);
  // The gateway seeds the bots HUI ships as it starts: wait for Steve instead of reading the roster once.
  const steveSeeded = async () => (await bots()).find((bot) => bot.handle === "steve");
  await expect.poll(async () => (await steveSeeded())?.id).toBeTruthy();
  const steve = await steveSeeded();
  expect(steve).toBeDefined();
  expect(steve).toMatchObject({
    name: "Steve", title: "Bot maker", tagging: "mention", soul: true,
    avatar: { shape: "hexagon", ears: "antenna", color: "#2fc49a" },
  });
  const before = (await bots()).length;

  await hui.open("/");
  await screen.getByLabel("Primary navigation").getByLabel(/^Bots(?:, unread)?$/u).tap();
  const row = screen.getByLabel(/^Steve,/u);
  await expect(row).toBeVisible();
  await expect(row.getByText("Bot maker")).toBeVisible();
  // His face twice on the landing board: the roster row and the board card both draw the same sm face. The staff pack
  // seeds the Chief of Staff as well, and earlier tests leave bots here, so filter by his geometry and colour.
  await expect.poll(async () => (await hui.faces()).filter((face) => face.shape === "hexagon" && face.color === "#2fc49a"))
    .toEqual([
      { size: "sm", shape: "hexagon", ears: "antenna", emoji: "", color: "#2fc49a" },
      { size: "sm", shape: "hexagon", ears: "antenna", emoji: "", color: "#2fc49a" },
    ]);

  await row.tap();
  await expect.poll(() => hui.url()).toMatch(new RegExp(`/bots/${steve!.id}$`, "u"));
  const header = screen.getByTestId("chat-header");
  await expect(header.getByText("Steve", { exact: true })).toBeVisible();
  await expect(header.getByText("Bot maker · Idle")).toBeVisible();
  await expect(screen.getByLabel("Steve: bot panel")).toBeVisible();

  // The operator asks him for a bot, and the model calls the one tool only his chat is offered.
  const call = { name: "bot_admin", input: { action: "create", name: "Ada", title: "Release helper", soul: "# Who I am\nHelps check releases.\n" } };
  await screen.getByLabel("Message").fill(`E2E_CALL:${json(call)} Make me a bot called Ada who helps check releases.`);
  await screen.getByRole("button", "Send message").tap();
  const transcript = screen.getByTestId("transcript");
  await expect(transcript.getByText(/^tool answered: Created @ada \(Ada\), Release helper, in /u)).toBeVisible();
  const used = transcript.getByRole("button", /^Used bot admin/u);
  if (!(await used.isVisible())) await transcript.getByTestId("activity-trail").last().tap();
  await expect(used).toBeVisible();

  const made = (await bots()).find((bot) => bot.handle === "ada");
  expect(made).toMatchObject({ name: "Ada", title: "Release helper", soul: true });
  expect((await bots()).length).toBe(before + 1);
  await expect(screen.getByLabel(/^Ada,/u)).toBeVisible();
  await expect(screen.getByLabel(/^Ada, Release helper,/u)).toBeVisible();

  const his = await catalog(steve!.id);
  expect(his.alwaysOn.map((tool) => tool.name)).toContain("bot_admin");
  expect(his.tools.map((tool) => tool.name)).not.toContain("bot_admin");
  expect(his.disabledTools).not.toContain("bot_admin");
  const hers = await catalog(made!.id);
  expect(hers.alwaysOn.map((tool) => tool.name)).not.toContain("bot_admin");
  expect(hers.tools.map((tool) => tool.name)).not.toContain("bot_admin");
  expect(hers.disabledTools).not.toContain("bot_admin");
  // The operated bot stays as HUI made it, for every test that follows.
  expect((await bots()).find((bot) => bot.handle === "steve")).toMatchObject({ id: steve!.id, name: "Steve", title: "Bot maker", avatar: steve!.avatar, soul: true });
});
