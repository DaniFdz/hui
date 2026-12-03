/** A link the agent read with `summarize`: the card names the source, measures what came back and shows the
 * opening of the text without drawing the transcript, and it survives a reload (CHAT-086). */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

/** The activity trail a turn's stretch folds into: its live header, or the settled one. */
const trail = /^(?:Work(?:ing|ed) for .*|Us(?:ing|ed) \d+ tools?(?: · .*)?|Reasoning|Thinking…)$/u;

const ARTICLE = `<!doctype html><html><head><meta charset="utf-8">
  <title>Fixture page</title>
  <meta property="og:title" content="The Fixture Article">
  <meta name="author" content="Ada Lovelace">
  <meta property="article:published_time" content="2026-02-03T09:00:00Z">
  <meta property="og:description" content="A short page about what summarising a link costs.">
  </head><body>
  <nav>Home · About · Pricing</nav>
  <article><h1>The Fixture Article</h1>
    <p>A short page about what summarising a link costs.</p>
    <p>The second paragraph explains that the transcript never becomes the card.</p>
    <p>The third paragraph is the one a reader remembers.</p>
  </article>
  <footer>Copyright 2026</footer>
  </body></html>`;

test("a link the agent read shows its source, measurements and opening, and comes back after a reload", { tags: ["CHAT-101"], platforms: ["web"] }, async ({ screen, hui }) => {
  const server = createServer((request, response) => {
    if (request.url === "/article") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(ARTICLE);
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" }).end("not here");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const phone = await hui.phoneScreen();
    const session = await hui.createSession({ title: "Summarize a link" });
    await hui.open(`/sessions/${session.id}`);
    const transcript = screen.getByTestId("transcript");
    const call = JSON.stringify({ name: "summarize", input: { url: `http://127.0.0.1:${port}/article` } });
    await hui.prompt(session, `E2E_CALL:${Buffer.from(call).toString("base64url")}`);
    await expect(transcript.getByText(/^tool answered: /u)).toBeVisible();
    await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

    await hui.scrollTo(transcript, transcript.getByText(trail));
    const row = transcript.getByRole("button", /^Read The Fixture Article/u);
    if (!(await row.isVisible())) await transcript.getByText(trail).tap();
    await hui.scrollTo(transcript, row);
    await expect(row).toBeVisible();
    await row.tap();
    const card = transcript.getByTestId("summarize-card");
    await expect(card).toBeVisible();
    await expect(card.getByText("Web page")).toBeVisible();
    await hui.expectLinkTo(card, "The Fixture Article", `http://127.0.0.1:${port}/article`);
    await expect(card.getByText(/Ada Lovelace · /u)).toBeVisible();
    await expect(card.getByText(/A short page about what summarising a link costs\./u)).toBeVisible();
    // The extracted text is the tool result; the card shows only the opening, never the whole response.
    await expect(card.getByText(/The third paragraph is the one a reader remembers\./u)).toBeVisible();
    await expect(card.getByText("Copyright 2026")).toBeHidden();
    const edges = await card.boundingBox();
    expect(edges!.x + edges!.width).toBeLessThanOrEqual(phone.width);
    expect(await hui.overflowX()).toBe(0);

    // A reload keeps the transcript, not which folds a reader had opened: the card is proved by opening its row again.
    await hui.reload();
    await expect(transcript.getByText(/^tool answered: /u)).toBeVisible();
    await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
    await hui.scrollTo(transcript, transcript.getByText(trail));
    const reloadedRow = transcript.getByRole("button", /^Read The Fixture Article/u);
    if (!(await reloadedRow.isVisible())) await transcript.getByText(trail).tap();
    await hui.scrollTo(transcript, reloadedRow);
    await expect(reloadedRow).toBeVisible();
    await reloadedRow.tap();
    await expect(transcript.getByTestId("summarize-card")).toBeVisible();
    await hui.expectLinkTo(transcript.getByTestId("summarize-card"), "The Fixture Article", `http://127.0.0.1:${port}/article`);
  } finally {
    // The gateway keeps its fetch connection alive; close it, or the test waits on the server forever.
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
