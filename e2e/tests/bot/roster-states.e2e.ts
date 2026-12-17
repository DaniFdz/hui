/**
 * An empty roster explains what a bot is and offers New bot and Import bot…, a pending first read says "Loading bots…",
 * a failed read shows the error with Retry that loads the roster again, and with only archived bots it says "No active
 * bots" (BOT-003).
 *
 * It empties a gateway of its own (`hui.world("plain")`): a fresh gateway seeds its Chief of Staff once and never again,
 * so deleting that bot from the gateway the suite shares would leave every later test without the staff pack it assumes.
 */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { roster } from "./bot-panel.ts";
import type { World } from "../../fixtures/world.ts";

type Bot = { id: string; archived?: boolean };

/** Every bot a gateway keeps, archived ones included. */
const bots = async (world: World): Promise<Bot[]> => [
  ...(await world.api<{ bots: Bot[] }>("GET", "/__hui/bots")).bots,
  ...(await world.api<{ bots: Bot[] }>("GET", "/__hui/bots?archived=1")).bots,
];

test("an empty roster explains what a bot is, a pending read says Loading bots…, a failed read shows Retry, and archived bots leave No active bots", { tags: ["BOT-003"] }, async ({ screen, hui }) => {
  // This gateway is the test's: deleting the bots a fresh gateway seeds leaves a gateway with none, and no other test
  // reads it. The gateway answers only once it has seeded them, so the first read already holds one; a delete that lands
  // while a bot's folder is still being written is refused with the folder it could not remove, and the drain reads the
  // roster and tries again until it stays empty.
  const world = await hui.world("plain");
  await expect.poll(async () => (await bots(world)).length, { timeout: 60_000 }).not.toBe(0);
  const drain = async () => {
    for (const bot of await bots(world)) {
      await world.api("DELETE", `/__hui/bots/${bot.id}?permanent=1`).catch((error: unknown) => {
        if (!String(error).includes("ENOTEMPTY")) throw error;
      });
    }
    return (await bots(world)).length;
  };
  await expect.poll(drain, { timeout: 60_000 }).toBe(0);

  await hui.open(`${world.url}/`);
  await roster(screen, hui);
  const empty = screen.getByLabel("Bots").last();
  await expect(screen.getByText("No bots yet")).toBeVisible();
  await expect(screen.getByText(/^A bot is a named agent with one permanent chat, its own model and a memory that summarizes older messages by itself\./u)).toBeVisible();
  await expect(empty.getByRole("button", "New bot")).toBeVisible();
  await expect(empty.getByRole("button", "Import bot…")).toBeVisible();
  // The landing board in the main pane shows its own empty state without repeating the roster's sentence or buttons.
  const board = screen.getByTestId("bots-board");
  await expect(board).toBeVisible();
  await expect(board.getByRole("heading", { name: "Your first bot starts here" })).toBeVisible();
  await expect(board.getByRole("button", "Create a bot")).toBeVisible();
  // The board's empty state is one overview of bot cards, with no delegated-sessions lane and no outputs.
  await expect(board.getByText("Delegated sessions", { exact: true })).toHaveCount(0);
  await expect(board.getByText("Outputs", { exact: true })).toHaveCount(0);

  // The first read is pending: the roster says so until the gateway answers with none. A gateway without the bot stream
  // makes the client read the list, whose read the test holds.
  const events = await hui.intercept("GET", /\/__hui\/bots\/events$/u);
  const first = await hui.intercept("GET", /\/__hui\/bots$/u);
  await hui.reload();
  await events.arrived();
  await events.reject(404, "No bot stream on this gateway.");
  await first.arrived();
  await roster(screen, hui);
  await expect(screen.getByText("Loading bots…")).toBeVisible();
  await first.deliver();
  await expect(screen.getByText("No bots yet")).toBeVisible();

  // A read that fails shows the gateway's error and Retry, which reads the roster again.
  const again = await hui.intercept("GET", /\/__hui\/bots\/events$/u);
  const failed = await hui.intercept("GET", /\/__hui\/bots$/u);
  await hui.reload();
  await again.arrived();
  await again.reject(404, "No bot stream on this gateway.");
  await failed.arrived();
  await roster(screen, hui);
  await failed.reject(500, "The roster could not be read.");
  await expect(empty.getByRole("alert")).toContainText("The roster could not be read.");
  await expect(screen.getByText("No bots yet")).toBeHidden();
  await empty.getByRole("button", "Retry").tap();
  await expect(screen.getByText("No bots yet")).toBeVisible();
  await expect(screen.getByRole("alert")).toHaveCount(0);

  // With only an archived bot the roster names the situation, and Show archived lists it.
  const shelved = (await world.api<{ bot: { id: string } }>("POST", "/__hui/bots", { name: "Shelved", soul: "# Who I am\nA terse fixture bot.\n" })).bot;
  await world.api("DELETE", `/__hui/bots/${shelved.id}`);
  await hui.reload();
  await roster(screen, hui);
  await expect(screen.getByText("No active bots")).toBeVisible();
  await expect(screen.getByText("One archived bot keeps its chat and memory; Show archived lists it to restore or delete.")).toBeVisible();
  await expect(screen.getByRole("button", "Show archived (1)")).toBeVisible();
  await expect(screen.getByRole("button", "Show archived (1)")).toBeEnabled();
  await expect(empty.getByRole("button", "New bot")).toBeVisible();
  await expect(empty.getByRole("button", "Import bot…")).toBeVisible();
});

test("a bot stream cut before its first frame leaves a readable roster, not a spinner", { tags: ["BOT-003"] }, async ({ screen, hui }) => {
  // A gateway of its own: this test drains it, and no other test reads it.
  const world = await hui.world("plain");
  await expect.poll(async () => (await bots(world)).length, { timeout: 60_000 }).not.toBe(0);
  const drain = async () => {
    for (const bot of await bots(world)) await world.api("DELETE", `/__hui/bots/${bot.id}?permanent=1`).catch(() => undefined);
    return (await bots(world)).length;
  };
  await expect.poll(drain, { timeout: 60_000 }).toBe(0);

  // The gateway begins the stream and the connection dies before any frame arrives: the browser's
  // ERR_INCOMPLETE_CHUNKED_ENCODING, which failed a retry-free nightly. The client must read the list over HTTP instead of
  // waiting for a stream that may not come back. The read is the proof, because a local gateway reconnects fast enough to
  // hide the difference on screen; a gateway that keeps dropping the stream is what the nightly hit.
  const read = await hui.intercept("GET", /\/__hui\/bots$/u);
  const cut = await hui.intercept("GET", /\/__hui\/bots\/events$/u);
  await hui.open(`${world.url}/`);
  await cut.arrived();
  await cut.deliverAndDrop();
  await expect.poll(read.count, { timeout: 15_000 }).toBe(1);
  await read.deliver();
  await roster(screen, hui);
  await expect(screen.getByText("No bots yet")).toBeVisible();
  await expect(screen.getByRole("alert")).toHaveCount(0);
});
