/** New bot makes a bot at once and opens its chat on its own first question, and a bot's chat shows its face, name, title, status and panel, invites you when empty and marks the bot read (BOT-004, BOT-010). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { hideBotPanel, roster } from "./bot-panel.ts";

const NAME_QUESTION = "Hi, I'm new here and I don't have a name yet. What would you like to call me?";

test("New bot creates a bot at once and opens its chat on its centered note and its first question, lists it first and shows a refusal in the roster", { tags: ["BOT-004"], platforms: ["web"] }, async ({ screen, hui }) => {
  const create = screen.getByRole("button", "New bot");
  const item = screen.getByText("New bot", { exact: true, visible: true });
  await hui.api("POST", "/__hui/bots", { name: "Zeta", soul: "# Who I am\nA fixture bot.\n" });
  await screen.getByLabel("Primary navigation").getByLabel(/^Bots(?:, unread)?$/u).tap();
  await expect(screen.getByLabel(/^Zeta,/u)).toBeVisible();
  const before = (await hui.api<{ bots: unknown[] }>("GET", "/__hui/bots")).bots.length;

  const hold = await hui.intercept("POST", /\/__hui\/bots$/u);
  await create.tap();
  await item.tap();
  await hold.arrived();
  await expect(create).toHaveAttribute("aria-busy", "true");
  await expect(screen.getByRole("textbox", "Name")).toHaveCount(0);
  await expect(screen.getByRole("button", "Create bot")).toHaveCount(0);
  await hold.deliver();
  await expect.poll(() => hui.url()).toMatch(/\/bots\/[0-9a-f-]+$/u);
  const created = (await hui.api<{ bots: { id: string; name: string }[] }>("GET", "/__hui/bots")).bots.find((bot) => bot.name === "New Bot")!;
  expect(await hui.url()).toMatch(new RegExp(`/bots/${created.id}$`, "u"));
  const transcript = screen.getByTestId("transcript");
  const note = transcript.getByText("New Bot was created");
  await expect(note).toBeVisible();
  await expect.poll(async () => {
    const box = (await note.boundingBox())!;
    const chat = (await transcript.boundingBox())!;
    return { centered: Math.abs(box.x + box.width / 2 - (chat.x + chat.width / 2)) <= 2, narrower: box.width < chat.width - 100 };
  }).toEqual({ centered: true, narrower: true });
  await expect(transcript.getByText(NAME_QUESTION)).toBeVisible();
  await expect.poll(async () => (await note.boundingBox())!.y < (await transcript.getByText(NAME_QUESTION).boundingBox())!.y).toBe(true);
  await expect.poll(async () => (await note.boundingBox())!.y < (await transcript.getByText(NAME_QUESTION).boundingBox())!.y).toBe(true);
  // The roster grows by one: Zeta, the bot HUI ships, and the seeded Chief of Staff are the rest.
  await expect.poll(async () => (await hui.api<{ bots: { name: string }[] }>("GET", "/__hui/bots")).bots.length).toBe(before + 1);
  const made = screen.getByLabel(/^New Bot,/u);
  await expect(made).toBeVisible();
  await expect.poll(async () => (await made.boundingBox())!.y < (await screen.getByLabel(/^Zeta,/u).boundingBox())!.y).toBe(true);

  const url = await hui.url();
  const refusal = await hui.intercept("POST", /\/__hui\/bots$/u);
  await create.tap();
  await item.tap();
  await refusal.reject(409, "HUI is not connected to devbox. Connect it in Settings → Workers, then create the bot again.");
  await expect(screen.getByText("HUI is not connected to devbox. Connect it in Settings → Workers, then create the bot again.")).toBeVisible();
  expect(await hui.url()).toBe(url);
});

test("opening a bot's chat shows its name, status and panel, an empty chat invites you, and opening it marks the bot read", { tags: ["BOT-010"] }, async ({ screen, hui }) => {
  const bot = (await hui.api<{ bot: { id: string; sessionId: string } }>("POST", "/__hui/bots", { name: "Solo", title: "Fixture helper", soul: "# Who I am\nA terse fixture bot.\n" })).bot;
  // HUI ships a bot of its own, and a fresh gateway has also seeded the Chief of Staff, so this test puts every other bot
  // away for the faces it counts, and back afterwards: the gateway outlives the test, the bots HUI made included.
  const others = (await hui.api<{ bots: { id: string; hidden?: boolean }[] }>("GET", "/__hui/bots")).bots.filter((other) => other.id !== bot.id);
  try {
    for (const other of others) await hui.api("PATCH", `/__hui/bots/${other.id}`, { hidden: true });
    const row = screen.getByLabel(/^Solo,/u);
    await hui.open("/");
    await roster(screen, hui);
    await expect(row).toBeVisible();
    await row.tap();
    await expect.poll(() => hui.url()).toMatch(new RegExp(`/bots/${bot.id}$`, "u"));

    // A wide layout docks the panel open; a phone opens its chat with the panel closed. Either way the chat is behind it.
    const panel = screen.getByLabel("Solo: bot panel");
    if (await panel.isVisible()) await hideBotPanel(screen);
    await expect(panel).toBeHidden();
    await expect.poll(() => screen.getByText("Solo", { exact: true }).count()).toBe(2);
    await expect.poll(async () => (await hui.faces()).map((face) => face.size)).toEqual(["sm", "md", "lg"]);
    await expect.poll(async () => (await hui.faces()).filter((face) => face.shape !== "")).toHaveLength(3);
    await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
    await expect(screen.getByText("Fixture helper · Idle")).toBeVisible();
    await expect(screen.getByText("Say hi to Solo")).toBeVisible();

    const header = screen.getByTestId("chat-header");
    await expect(header.getByText("Solo", { exact: true })).toBeVisible();
    await expect(header.getByText("Fixture helper · Idle")).toBeVisible();
    await expect(header.getByLabel("Session status: Idle")).toBeVisible();
    // The header keeps one bot control, its panel toggle; no ⋯ menu sits beside it.
    await expect(header.getByRole("button", /^Actions for/u)).toHaveCount(0);
    await expect(header.getByRole("button", "Show the bot panel")).toBeVisible();

    await screen.getByRole("button", "Show the bot panel").tap();
    await expect(panel).toBeVisible();
    // Settings ends with the Manage section: the menu's Archive and Delete entries live there now.
    await panel.getByRole("button", /^Model /u).tap();
    await expect(panel.getByLabel("Settings")).toBeVisible();
    await expect(panel.getByRole("heading", "Manage")).toBeVisible();
    await expect(panel.getByRole("button", "Archive bot…")).toBeVisible();
    await expect(panel.getByRole("button", "Delete bot…")).toBeVisible();

    await hui.open("/");
    await hui.api("POST", `/__hui/bots/${bot.id}/messages`, { text: "E2E_REPLY:UmVhZHkgd2hlbiB5b3UgYXJlLg" });
    await roster(screen, hui);
    await expect(screen.getByLabel(/^Solo,.*unread$/u)).toBeVisible();
    await screen.getByLabel(/^Solo,.*unread$/u).tap();
    await expect(screen.getByTestId("transcript").getByText("Ready when you are.")).toBeVisible();
    await expect(screen.getByLabel(/unread$/u)).toBeHidden();
  } finally {
    for (const other of others) await hui.api("PATCH", `/__hui/bots/${other.id}`, { hidden: other.hidden ?? false });
  }
});
