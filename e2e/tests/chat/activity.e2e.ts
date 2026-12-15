/** Every stretch of activity between messages draws one always-visible Reasoning Summary card: its header, kind bar,
 * kinds and models, its sources and the Steps list that opens the transcript's own reasoning and tool bodies
 * (CHAT-023). A message written mid-turn keeps its own row with its links, live and after a reload, and only the
 * activity between messages is a Reasoning Summary card (CHAT-024). */
import { expect, type Locator } from "e2e";
import { test } from "../../fixtures/hui.ts";

const inOrder = async (...items: Locator[]) => {
  const tops: number[] = [];
  for (const item of items) {
    await expect(item).toBeVisible();
    tops.push((await item.boundingBox())!.y);
  }
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
};

const call = (verb: "CALL" | "HOLD", calls: { name: string; input: Record<string, unknown> }[]) =>
  `E2E_${verb}:${Buffer.from(JSON.stringify(calls)).toString("base64url")}`;

/** The Reasoning Summary card each stretch of activity draws, by the region name it carries. */
const cardsIn = (transcript: Locator) => transcript.getByRole("region", "Reasoning summary");

test("a message written mid-turn keeps its own row with its links, live and after a reload", { tags: ["CHAT-024"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const session = await hui.createSession({ title: "Mid-turn message" });
  await hui.open(`/sessions/${session.id}`);
  await screen.getByLabel("Message").fill("E2E_MIDTURN_MESSAGE");
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByText("Started two helpers in the background; I'll report when they're back.")).toBeVisible();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

  for (const pass of ["live", "reloaded"]) {
    if (pass === "reloaded") await hui.reload();
    const midTurn = transcript.getByText("What to check for the checkout alert");
    await expect(midTurn).toBeVisible();
    await hui.expectLinkTo(transcript, "service dashboard", "https://example.com/dashboard/checkout");
    await hui.expectLinkTo(transcript, "error logs", "https://example.com/logs?query=status%3Aerror");
    await expect(transcript.getByText("Started two helpers in the background; I'll report when they're back.")).toBeVisible();
    // Only the activity between the messages is a Reasoning Summary card: one stretch, one card, whose header reads
    // its settled wording without anything being opened.
    const cards = cardsIn(transcript);
    await expect(cards).toHaveCount(1);
    const card = cards.first();
    await expect(card.getByText(/^Reasoned(?: for)?$/u)).toBeVisible();
    // The call the card holds waits behind its Steps toggle: closed, the card draws no row at all.
    const steps = card.getByTestId("activity-trail");
    await hui.scrollTo(transcript, steps);
    await expect(steps).toHaveAttribute("aria-expanded", "false");
    await expect(card.getByRole("list", "Steps")).toHaveCount(0);
    await steps.tap();
    await expect(steps).toHaveAttribute("aria-expanded", "true");
    const read = card.getByRole("button", /^Read fixture\.txt/u);
    await expect(read).toBeVisible();
    await read.tap();
    await expect(card.getByTestId("tool-call-body")).toContainText("Real SDK browser fixture");
    // The message written mid-turn keeps its own row above the card.
    await inOrder(midTurn, card);
  }
});

test("each stretch of activity is one Reasoning Summary card that opens its steps in order", { tags: ["CHAT-023"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const send = screen.getByRole("button", "Send message");
  const transcript = screen.getByTestId("transcript");
  const idle = screen.getByLabel("Session status: Idle");
  const session = await hui.createSession({ title: "Reasoning summary" });
  await hui.open(`/sessions/${session.id}`);
  await expect(idle).toBeVisible();
  const cards = cardsIn(transcript);

  // Reasoning alone is one stretch and one always-visible card: its header reads its settled wording, the kind bar and
  // the kinds list name Reasoning, the fresh Durable session's model is listed, and a closed card draws no step at all.
  await message.fill("E2E_THINKING");
  await send.tap();
  await expect(transcript.getByText("Thought it through.")).toBeVisible();
  await expect(idle).toBeVisible();
  await expect(cards).toHaveCount(1);
  const thinking = cards.first();
  expect(await thinking.getAttribute("data-live")).toBeNull();
  await expect(thinking.getByText(/^Reasoned(?: for)?$/u)).toBeVisible();
  // The card paints no blur behind it, and its bar names the kinds that took time.
  expect(await hui.drawn(".chat-reasoning-summary__mark")).toBe(true);
  expect(await hui.styleOf(".chat-reasoning-summary", "backdrop-filter")).toBe("none");
  await expect(thinking.getByRole("img", { name: /^Reasoning /u })).toBeVisible();
  await expect(thinking.getByRole("list", "Time per kind").getByRole("button", /^Reasoning /u)).toBeVisible();
  const models = thinking.getByRole("list", "Models");
  await expect(models.getByRole("button")).toHaveCount(1);
  const steps = thinking.getByTestId("activity-trail");
  await expect(steps).toHaveAttribute("aria-expanded", "false");
  await expect(thinking.getByRole("list", "Steps")).toHaveCount(0);
  await expect(thinking.getByRole("group", "Steps")).toHaveCount(0);

  // Steps opens the one focusable scroll region, which lists the reasoning row: closed it draws only its own line, and
  // opened it draws the Markdown the model thought.
  await hui.scrollTo(transcript, steps);
  await steps.tap();
  await expect(steps).toHaveAttribute("aria-expanded", "true");
  const stepsRegion = thinking.getByRole("group", "Steps");
  await expect(stepsRegion).toHaveAttribute("tabindex", "0");
  await expect(thinking.getByRole("list", "Steps").getByRole("listitem")).toHaveCount(1);
  const reasoning = stepsRegion.getByRole("button", /^Weighing the fixture\./u);
  await expect(reasoning).toHaveAttribute("aria-expanded", "false");
  await expect(thinking.getByText("Weighing the fixture.")).toHaveCount(1);
  await reasoning.tap();
  await expect(reasoning).toHaveAttribute("aria-expanded", "true");
  await expect(thinking.getByText("Weighing the fixture.")).toHaveCount(2);
  await expect.poll(() => hui.drawn(".chat-activity-message")).toBe(true);

  // Escape closes the innermost open details first: the step body folds inside the open Steps list, and one more Escape
  // closes the list itself.
  await reasoning.press("Escape");
  await expect(reasoning).toHaveAttribute("aria-expanded", "false");
  await expect(steps).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => hui.drawn(".chat-activity-message")).toBe(false);
  await steps.press("Escape");
  await expect(steps).toHaveAttribute("aria-expanded", "false");
  await expect(thinking.getByRole("group", "Steps")).toHaveCount(0);

  // A model row names its own role, time and effort, and clicking it opens its details: a mini bar of its own steps and
  // the facts of its work, closed again by Escape.
  const model = models.getByRole("button").first();
  expect(await model.getAttribute("aria-label")).toMatch(/, Reasoning, .+, .+ effort$/u);
  await model.tap();
  await expect(model).toHaveAttribute("aria-expanded", "true");
  await expect(thinking.getByRole("img", { name: / steps$/u })).toBeVisible();
  await expect(thinking.getByText(/^\d+ steps?$/u)).toBeVisible();
  await expect(thinking.getByText("High")).toBeVisible();
  await model.press("Escape");
  await expect(model).toHaveAttribute("aria-expanded", "false");

  // A turn the composer's send starts names the one call it is on while the call is held, and settles back to the
  // header's own wording with a total beside it. The reasoning card above stays settled while the later turn runs.
  await message.fill(call("HOLD", [{ name: "fixture_echo", input: { text: "live" } }]));
  await send.tap();
  await hui.provider.held();
  await expect(cards).toHaveCount(2);
  const liveCard = cards.nth(1);
  await expect(liveCard).toHaveAttribute("data-live", "");
  await expect(liveCard.getByText("Using fixture echo", { exact: true })).toBeVisible();
  expect(await hui.drawn(".chat-reasoning-summary__spinner")).toBe(true);
  expect(await thinking.getAttribute("data-live")).toBeNull();
  await expect(thinking.getByText(/^Reasoned(?: for)?$/u)).toBeVisible();
  await hui.provider.release();
  await expect(idle).toBeVisible();
  expect(await liveCard.getAttribute("data-live")).toBeNull();
  expect(await hui.drawn(".chat-reasoning-summary__spinner")).toBe(false);
  await expect(liveCard.getByText(/^Reasoned for$/u)).toBeVisible();
  await expect(liveCard.getByRole("status")).toHaveText(/^Reasoned for \d+(?:\.\d+)?s, 1 step$/u);

  // A thinking block and the call it shares a stretch with are one card: Steps lists both rows in transcript order, a
  // row opens its own body, the bar names the kinds that took time, and the Sources button opens the list the call
  // proved.
  await hui.prompt(session, "E2E_RICH");
  await expect(idle).toBeVisible();
  await expect(cards).toHaveCount(3);
  const rich = cards.nth(2);
  await expect(rich.getByText(/^Reasoned for$/u)).toBeVisible();
  await expect(rich.getByRole("img", { name: /^Reasoning .+, Reading .+$/u })).toBeVisible();
  const richKinds = rich.getByRole("list", "Time per kind");
  await expect(richKinds.getByRole("button", /^Reasoning /u)).toBeVisible();
  await expect(richKinds.getByRole("button", /^Read /u)).toBeVisible();
  await expect(rich.getByRole("list", "Models").getByRole("button")).toHaveCount(1);
  // Nothing of the stretch is drawn while Steps stays closed, and its file link waits in the closed Sources list.
  const richSteps = rich.getByTestId("activity-trail");
  await hui.scrollTo(transcript, richSteps);
  await expect(rich.getByRole("list", "Steps")).toHaveCount(0);
  await expect(rich.getByRole("link", { name: /^Open .*fixture\.txt in Files$/u })).toHaveCount(0);
  await richSteps.tap();
  await expect(richSteps).toHaveAttribute("aria-expanded", "true");
  const richRegion = rich.getByRole("group", "Steps");
  await expect(richRegion).toHaveAttribute("tabindex", "0");
  const inspected = richRegion.getByRole("button", /^Inspecting the fixture\./u);
  const readRow = richRegion.getByRole("button", /^Read fixture\.txt/u);
  await inOrder(inspected, readRow);
  // The reasoning row draws its own Markdown body once opened, and folds again without folding the list.
  await expect(rich.getByText("Inspecting the fixture.")).toHaveCount(1);
  await inspected.tap();
  await expect(rich.getByText("Inspecting the fixture.")).toHaveCount(2);
  await inspected.tap();
  await expect(rich.getByText("Inspecting the fixture.")).toHaveCount(1);
  // The call's row opens its own card body with the content it read.
  await readRow.tap();
  await expect(rich.getByTestId("tool-call-body")).toContainText("Real SDK browser fixture");
  await readRow.tap();
  await expect(rich.getByTestId("tool-call-body")).toHaveCount(0);
  const richSourcesButton = rich.getByRole("button", /^\d+ sources?$/u);
  await expect(rich.getByRole("list", "Sources")).toHaveCount(0);
  await hui.scrollTo(transcript, richSourcesButton);
  await richSourcesButton.tap();
  await expect(rich.getByRole("list", "Sources")).toBeVisible();
  await expect(rich.getByRole("link", { name: /^Open .*fixture\.txt in Files$/u })).toBeVisible();

  // A failed call marks the header without opening anything, and the calls of the stretch share one card whose bar
  // names every kind.
  await hui.prompt(session, call("CALL", [
    { name: "read", input: { path: `${hui.workspace}/fixture.txt` } },
    { name: "bash", input: { command: "echo folded" } },
    { name: "edit", input: { path: `${hui.workspace}/missing.txt`, edits: [{ oldText: "before", newText: "after" }] } },
  ]));
  await expect(idle).toBeVisible();
  await expect(cards).toHaveCount(4);
  const calls = cards.nth(3);
  await expect(calls.getByText("failed", { exact: true })).toBeVisible();
  await expect(calls.getByText(/^Reasoned for$/u)).toBeVisible();
  await expect(calls.getByRole("img", { name: /^Reading .+, Running .+, Editing .+$/u })).toBeVisible();
  const callSteps = calls.getByTestId("activity-trail");
  await hui.scrollTo(transcript, callSteps);
  await callSteps.tap();
  const callRegion = calls.getByRole("group", "Steps");
  const readCall = callRegion.getByRole("button", /^Read fixture\.txt/u);
  const ranEcho = callRegion.getByRole("button", /^Ran echo folded/u);
  const edited = callRegion.getByRole("button", /^Edited missing\.txt/u);
  await inOrder(readCall, ranEcho, edited);
  await expect(edited.getByRole("img", { name: "Failed" })).toBeVisible();
  await ranEcho.tap();
  await expect(calls.getByTestId("tool-call-body")).toContainText("folded");
  await ranEcho.tap();
  await expect(calls.getByTestId("tool-call-body")).toHaveCount(0);
});
