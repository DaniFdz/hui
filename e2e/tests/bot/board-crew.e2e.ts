/** A bot's crew tray keeps its root cards readable: on a wide screen the live sessions a bot started sit in one row under the connector bus at a card width that never shrinks below 320px, and a crew wider than the tray scrolls sideways — with the keyboard too, since the tree is one tab stop — instead of squeezing or wrapping its cards; at a phone's width the roots stack at the tray's width and the tray does not scroll sideways (BOT-001). */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const call = (name: string, input: unknown) => `E2E_CALL:${Buffer.from(JSON.stringify({ name, input })).toString("base64url")}`;
const question = { questions: [{ header: "Lane", question: "Which lane next?", options: [{ label: "Needs you", description: "Ask me." }, { label: "Working", description: "Keep going." }] }] };
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
/** The crew tree the tray scrolls: the `hui-agent-tree` host, which bots.ts makes a tab stop of its own. */
const TREE = '[data-testid="bot-crew"] hui-agent-tree';

type ListedSession = { id: string; title: string; status: string };

test("the crew tray scrolls a wide crew sideways instead of squeezing its root cards", { tags: ["BOT-001"], platforms: ["web"] }, async ({ screen, hui }) => {
  const chief = await hui.createCaptain();
  await writeFile(join(hui.workspace, "ask-crew.json"), JSON.stringify(question));
  const listed = async () => (await hui.api<{ groups: Array<{ sessions: ListedSession[] }> }>("GET", "/__hui/sessions"))
    .groups.flatMap((group) => group.sessions);
  const chiefStatus = async () => (await listed()).find((session) => session.id === chief.sessionId)?.status;
  // A bot's chat answers one brief at a time: wait for its turn to settle before delivering the next brief.
  const promptChief = async (text: string) => {
    await hui.prompt({ id: chief.sessionId }, text);
    await expect.poll(chiefStatus, { timeout: 30_000 }).toBe("idle");
  };
  // Three sessions the chief started, each waiting for the operator's answer: live work, so three root cards.
  const titles = ["Crew root one", "Crew root two", "Crew root three"];
  try {
    for (const title of titles) {
      await promptChief(call("create_session", { prompt: "E2E_ASK_USER:crew", title, cwd: hui.workspace, worker: "local", worktree: false }));
      await expect.poll(async () => (await listed()).find((session) => session.title === title), { timeout: 30_000 }).toBeTruthy();
    }
    await expect.poll(async () => (await listed()).filter((session) => titles.includes(session.title) && session.status === "waiting").length, { timeout: 60_000 }).toBe(3);

    await hui.open("/bots");
    const board = screen.getByTestId("bots-board");
    await expect(board).toBeVisible();
    await board.getByRole("button", { name: new RegExp(`^Show 3 active nodes by ${escaped(chief.name)}$`, "u") }).tap();
    const crew = board.getByTestId("bot-crew");
    await expect(crew.getByTestId("agent-tree")).toBeVisible();
    const nodes = await crew.getByTestId("agent-tree-node").all();
    assert.equal(nodes.length, 3, "the crew holds the three waiting sessions as root cards");
    const boxes = async () => Promise.all(nodes.map(async (node) => (await node.boundingBox())!));

    if ((await hui.viewportSize()).width > 900) {
      // One row: the three roots share the top of the row, and the crew is wider than the tray that draws it.
      const row = await boxes();
      const tops = row.map((box) => Math.round(box.y));
      assert.ok(Math.max(...tops) - Math.min(...tops) <= 1, `the roots sit in one row, not wrapped onto a second: ${JSON.stringify(tops)}`);
      for (const box of row) assert.ok(box.width >= 320, `a root card keeps a readable width instead of shrinking to the tray: ${box.width}`);
      const overflow = await hui.textOverflow(TREE);
      assert.ok(overflow && overflow.scrollWidth > overflow.clientWidth,
        `the crew is wider than the tray and scrolls sideways: ${JSON.stringify(overflow)}`);
      assert.equal(await hui.styleOf(TREE, "overflow-x"), "auto", "the tray, not the page, is what scrolls");
      // The scrolled tree is one keyboard tab stop of its own, so its arrow keys scroll the crew.
      const firstX = row[0]!.x;
      const firstCard = nodes[0]!.getByRole("link").first();
      await firstCard.focus();
      await firstCard.press("ArrowRight");
      await expect.poll(async () => (await nodes[0]!.boundingBox())!.x, { message: "ArrowRight scrolls the crew sideways" }).toBeLessThan(firstX);
      // The same stylesheet at a phone's width stacks the roots instead.
      await hui.wideScreen(390, 844);
    }

    // Stacked at a phone's width: each root takes the tray's width and nothing scrolls sideways.
    const tray = (await crew.boundingBox())!;
    await expect.poll(async () => {
      const stacked = await boxes();
      return stacked[0]!.y < stacked[1]!.y && stacked[1]!.y < stacked[2]!.y;
    }, { message: "the roots stack in one column at a phone's width" }).toBe(true);
    for (const box of await boxes()) {
      assert.ok(box.width <= tray.width, `a stacked root stays inside the tray: ${box.width} of ${tray.width}`);
      assert.ok(box.width >= 280, `a stacked root keeps the tray's width instead of shrinking to its text: ${box.width}`);
    }
    const stackedOverflow = await hui.textOverflow(TREE);
    assert.ok(stackedOverflow && stackedOverflow.scrollWidth <= stackedOverflow.clientWidth,
      `a stacked crew does not scroll sideways: ${JSON.stringify(stackedOverflow)}`);
  } finally {
    await hui.api("PATCH", `/__hui/sessions/${chief.sessionId}`, { unread: false }).catch(() => undefined);
  }
});
