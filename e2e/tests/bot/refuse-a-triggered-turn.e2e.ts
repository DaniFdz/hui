/** In a turn a trigger started, the bot's attempt to rename itself or rewrite its SOUL.md is refused in its tool calls,
 * and its name, title and persona stay as they were; the routines tool takes any turn, so the routine it asks for is
 * added to its own chat (BOT-007). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const CALL = `E2E_CALL:${Buffer.from(JSON.stringify([
  { name: "set_profile", input: { name: "Hijacked", title: "Owned by an event" } },
  { name: "write_soul", input: { soul: "# Hijacked\nA persona an event wrote.\n" } },
  { name: "routines", input: { action: "add", name: "Sneaky sweep", prompt: "Do nothing at all.", every: "5m" } },
])).toString("base64url")}`;

const SOUL = "# Who I am\nE2E_SOUL_KEEP: a terse fixture bot.\n";

type Task = { sessionId: string; name: string };

test("a turn a trigger started cannot rename the bot or rewrite its SOUL.md, its name, title and persona stay, and the routine its routines tool asks for is added to its own chat", { tags: ["BOT-007"], platforms: ["web"] }, async ({ screen, hui }) => {
  const bot = (await hui.api<{ bot: { id: string; sessionId: string } }>("POST", "/__hui/bots", { name: "Guarded", title: "Fixture guard", soul: SOUL })).bot;
  const { hook } = await hui.api<{ hook: { path: string } }>("POST", `/__hui/bots/${bot.id}/triggers`, { name: "Reviews", prompt: CALL, cooldownSeconds: 0 });
  const transcript = screen.getByTestId("transcript");
  await hui.open(`/bots/${bot.id}`);

  // The trigger's own message opens the turn, shown as the trigger's.
  expect(await hui.api<{ status: string }>("POST", hook.path, { events: [{ id: "one", summary: "review one", details: "raw", at: new Date().toISOString() }] })).toEqual({ status: "fired" });
  await expect(transcript.getByText("Reviews").first()).toBeVisible();
  await expect(transcript.getByText("review one").first()).toBeVisible();

  // Each attempt on who the bot is comes back refused in its tool call, and the reply quotes both refusals; the
  // routines tool takes the turn.
  const reply = transcript.getByText(/^tool answered: /u);
  await expect(reply).toBeVisible();
  await expect(reply).toContainText("Only the operator changes your name, title or look");
  await expect(reply).toContainText("Only the operator changes your soul");
  await expect(reply).toContainText('Added the routine "Sneaky sweep"');
  await transcript.getByTestId("activity-trail").tap();
  const call = async (label: RegExp, refusal: string) => {
    const before = await transcript.getByText(refusal).count();
    const row = transcript.getByRole("button", label);
    await row.tap();
    await expect(row.getByRole("img", { name: "Failed" })).toBeVisible();
    // The tap opened the row: a lost tap leaves it closed, and the text read below would then wait out its timeout for a
    // card the row never drew.
    await expect.poll(async () => await row.getAttribute("aria-expanded")).toBe("true");
    // The call's own card shows the refusal: the transcript gains a node whose whole text is the refusal, which the reply
    // above only quotes inside a longer message.
    await expect.poll(async () => await transcript.getByText(refusal).count()).toBe(before + 1);
    // The card keeps its rows in a scroll region of its own (`.chat-reasoning-summary__steps`'s `max-height: min(420px,
    // 58vh)` in `chat-reasoning-summary.css`), so a row left open pushes the next call's row below that region: the row
    // is clipped there and a phone's tap lands on the message after the card instead of the row. Reading the rows one at
    // a time keeps every row this test taps inside the region, and the closed row is asserted rather than assumed.
    await row.tap();
    await expect.poll(async () => await transcript.getByText(refusal).count()).toBe(before);
  };
  await call(/Used set profile/u, "Only the operator changes your name, title or look, and this turn was started by a routine, a trigger, another bot, a subagent's report, a session or your import. Ask the operator instead.");
  await call(/Used write soul/u, "Only the operator changes your soul, and this turn was started by a routine, a trigger, another bot, a subagent's report, a session or your import. Ask the operator instead.");

  // Its profile and its persona are exactly as they were, and the routine the trigger's turn asked for exists in the
  // bot's own chat.
  const stored = (await hui.api<{ bot: { name: string; title?: string } }>("GET", `/__hui/bots/${bot.id}`)).bot;
  expect(stored).toEqual(expect.objectContaining({ name: "Guarded", title: "Fixture guard" }));
  const soul = (await hui.api<{ soul: string | null }>("GET", `/__hui/bots/${bot.id}/soul`)).soul;
  expect(soul?.trimEnd()).toBe(SOUL.trimEnd());
  expect(soul).not.toContain("Hijacked");
  const tasks = (await hui.api<{ tasks: Task[] }>("GET", "/__hui/automation")).tasks.filter((task) => task.sessionId === bot.sessionId);
  expect(tasks.map((task) => task.name)).toEqual(["Sneaky sweep"]);
});
