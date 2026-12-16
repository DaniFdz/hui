/** Every stretch of activity between messages draws one always-visible compact activity trail: a WAI-ARIA disclosure
 * button carrying the live working line or the settled wording and its failed pill, and nothing under it while it
 * stays closed; its opened body starts with the proved chips above the attributed Models list — provider mark, name,
 * effort meter, tensed role word, time, proportional mini step bar and facts — right above the capped Steps list that
 * opens each step's own body (CHAT-023). A message written mid-turn keeps its own row with its links, live and after
 * a reload, and only the activity between messages is a trail (CHAT-024). */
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

/** The activity trail each stretch draws: one disclosure over a sibling Steps region, whose button is the fold's own control. */
const trailsIn = (transcript: Locator) => transcript.getByTestId("activity-trail-group");
const summaryOf = (trail: Locator) => trail.getByTestId("activity-trail");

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
    // Only the activity between the messages is an activity trail: one stretch, one disclosure button, which reads
    // its settled wording without anything being opened.
    const trails = trailsIn(transcript);
    await expect(trails).toHaveCount(1);
    const trail = trails.first();
    const summary = summaryOf(trail);
    await expect(summary).toHaveAttribute("aria-expanded", "false");
    await expect(trail).not.toHaveAttribute("data-open");
    await expect(summary.getByText(/^(?:Worked for \d+(?:\.\d+)?s|Used 1 tool) · 1 read$/u)).toBeVisible();
    // Closed, the trail draws no step row and no scroll region at all.
    await hui.scrollTo(transcript, summary);
    await expect(trail.getByRole("list", "Steps")).toHaveCount(0);
    await expect(trail.getByRole("group", "Steps")).toHaveCount(0);
    expect(await hui.drawn(".chat-reasoning-summary__steps")).toBe(false);
    await summary.tap();
    await expect(summary).toHaveAttribute("aria-expanded", "true");
    await expect(trail).toHaveAttribute("data-open");
    const read = trail.getByRole("button", /^Read fixture\.txt/u);
    await expect(read).toBeVisible();
    await read.tap();
    await expect(trail.getByTestId("tool-call-body")).toContainText("Real SDK browser fixture");
    // The message written mid-turn keeps its own row above the trail.
    await inOrder(midTurn, trail);
  }
});

test("each stretch of activity is one activity trail that opens its own steps in order", { tags: ["CHAT-023"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const send = screen.getByRole("button", "Send message");
  const transcript = screen.getByTestId("transcript");
  const idle = screen.getByLabel("Session status: Idle");
  const session = await hui.createSession({ title: "Activity trail" });
  await hui.open(`/sessions/${session.id}`);
  await expect(idle).toBeVisible();
  const trails = trailsIn(transcript);

  // Reasoning alone is one stretch and one always-visible trail: its summary line reads its settled wording, no
  // kind bar, kinds grid or models grid sits behind it, and a closed trail draws no step row at all.
  await message.fill("E2E_THINKING");
  await send.tap();
  await expect(transcript.getByText("Thought it through.")).toBeVisible();
  await expect(idle).toBeVisible();
  await expect(trails).toHaveCount(1);
  const thinking = trails.first();
  const summary = summaryOf(thinking);
  expect(await thinking.getAttribute("data-live")).toBeNull();
  await expect(summary.getByText(/^(?:Thought for \d+(?:\.\d+)?s|Reasoning)$/u)).toBeVisible();
  // The trail paints no blur behind it, no old kind bar or grids, and no native title on its own controls.
  expect(await hui.styleOf(".chat-activity-trail", "backdrop-filter")).toBe("none");
  await expect(thinking.getByRole("img", { name: /^Reasoning /u })).toHaveCount(0);
  await expect(thinking.getByRole("list", "Time per kind")).toHaveCount(0);
  await expect(thinking.getByRole("list", "Models")).toHaveCount(0);
  await expect(thinking.getByRole("img", { name: / steps$/u })).toHaveCount(0);
  await expect(thinking.getByText("No sources")).toHaveCount(0);
  expect(await hui.measure(".chat-activity-trail [title]")).toHaveLength(0);
  await expect(thinking.getByRole("list", "Steps")).toHaveCount(0);
  await expect(thinking.getByRole("group", "Steps")).toHaveCount(0);

  // Opening the fold draws the attributed Models list above the one focusable Steps region: the model's header row
  // with its past-tense role word, its proportional mini step bar and its facts, all in the one click, and the Steps
  // list holding the reasoning row. Closed the row draws only its own clipped line, and opened it draws the Markdown
  // the model thought.
  await hui.scrollTo(transcript, summary);
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await summary.tap();
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  const models = thinking.getByRole("list", "Models");
  await expect(models).toBeVisible();
  await expect(models.getByRole("listitem")).toHaveCount(1);
  await expect(models.getByText("HUI SDK Fixture")).toBeVisible();
  const modelBar = models.getByRole("img", { name: / steps$/u });
  await expect(modelBar).toBeVisible();
  await expect(modelBar).toHaveAttribute("aria-label", "HUI SDK Fixture steps");
  await expect(models.getByText("Reasoned", { exact: true })).toBeVisible();
  await expect(models.getByText(/^1 step$/u)).toBeVisible();
  await expect(models.getByText("High", { exact: true })).toBeVisible();
  const stepsRegion = thinking.getByRole("group", "Steps");
  await inOrder(models, stepsRegion);
  await expect(stepsRegion).toHaveAttribute("tabindex", "0");
  await expect(thinking.getByRole("list", "Steps").getByRole("listitem")).toHaveCount(1);
  const reasoning = stepsRegion.getByRole("button", /^Weighing the fixture\./u);
  await expect(reasoning).toHaveAttribute("aria-expanded", "false");
  await expect(thinking.getByText("Weighing the fixture.")).toHaveCount(1);
  await reasoning.tap();
  await expect(reasoning).toHaveAttribute("aria-expanded", "true");
  await expect(thinking.getByText("Weighing the fixture.")).toHaveCount(2);
  await expect.poll(() => hui.drawn(".chat-activity-message")).toBe(true);

  // Escape closes the innermost open step body first and the fold after that, restoring focus to the disclosure button.
  await reasoning.press("Escape");
  await expect(reasoning).toHaveAttribute("aria-expanded", "false");
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => hui.drawn(".chat-activity-message")).toBe(false);
  await summary.press("Escape");
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await expect(thinking).not.toHaveAttribute("data-open");
  await expect(thinking.getByRole("group", "Steps")).toHaveCount(0);
  await expect(summary).toBeFocused();

  // A turn the composer's send starts names what it is doing while the call is held, on the trail's own line: the
  // breathing H mark and the rolling working label carry the working status, so no separate working row repeats it.
  await message.fill(call("HOLD", [{ name: "fixture_echo", input: { text: "live" } }]));
  await send.tap();
  await hui.provider.held();
  await expect(trails).toHaveCount(2);
  const live = trails.nth(1);
  await expect(live).toHaveAttribute("data-live");
  await expect(live.getByLabel("Agent activity: Working…")).toBeVisible();
  await expect.poll(() => hui.contentOf(".chat-activity-trail__detail")).toBe("·Using fixture echo");
  await expect.poll(() => hui.contentOf(".chat-activity-trail__total")).toMatch(/^·\d+(?:\.\d+)?s$/u);
  expect(await hui.drawn(".chat-activity-trail__head--live .chat-working-indicator__mark")).toBe(true);
  expect(await hui.drawn(".chat-group--working")).toBe(false);
  // The earlier stretch stays a settled receipt while the later one runs.
  expect(await thinking.getAttribute("data-live")).toBeNull();
  await expect(summary.getByText(/^(?:Thought for \d+(?:\.\d+)?s|Reasoning)$/u)).toBeVisible();
  await hui.provider.release();
  await expect(idle).toBeVisible();
  expect(await live.getAttribute("data-live")).toBeNull();
  expect(await hui.drawn(".chat-activity-trail__head--live")).toBe(false);
  await expect(summaryOf(live).getByText(/^(?:Worked for \d+(?:\.\d+)?s|Used 1 tool) · 1 call$/u)).toBeVisible();
  await expect(transcript.getByRole("status").last()).toHaveText(/^(?:Worked for \d+(?:\.\d+)?s|Worked), 1 call, 1 step$/u);

  // A thinking block and the call it shares a stretch with are one trail: a closed trail draws no chip under its
  // summary line, and opened, its body starts with the proved file chip above the Steps list that lists both rows in
  // transcript order with each row's own body.
  await hui.prompt(session, "E2E_RICH");
  await expect(idle).toBeVisible();
  await expect(trails).toHaveCount(3);
  const rich = trails.nth(2);
  const richSummary = summaryOf(rich);
  await expect(richSummary.getByText(/^(?:Worked for \d+(?:\.\d+)?s|Used 1 tool) · 1 read, 1 thought$/u)).toBeVisible();
  await hui.scrollTo(transcript, richSummary);
  await expect(richSummary).toHaveAttribute("aria-expanded", "false");
  await expect(rich.getByTestId("activity-trail-chips")).toHaveCount(0);
  await expect(rich.getByRole("link", { name: /^Open .*fixture\.txt in Files$/u })).toHaveCount(0);
  await expect(rich.getByRole("list", "Steps")).toHaveCount(0);
  await expect(rich.getByRole("group", "Steps")).toHaveCount(0);
  await richSummary.tap();
  await expect(richSummary).toHaveAttribute("aria-expanded", "true");
  await expect(rich.getByRole("link", { name: /^Open .*fixture\.txt in Files$/u })).toBeVisible();
  await expect(rich.getByText("No sources")).toHaveCount(0);
  const richRegion = rich.getByRole("group", "Steps");
  await expect(richRegion).toHaveAttribute("tabindex", "0");
  await inOrder(rich.getByTestId("activity-trail-chips"), richRegion);
  const inspected = richRegion.getByRole("button", /^Inspecting the fixture\./u);
  const readRow = richRegion.getByRole("button", /^Read fixture\.txt/u);
  await inOrder(inspected, readRow);
  // The reasoning row draws its own Markdown body once opened, and folds again without folding the list.
  await expect(rich.getByText("Inspecting the fixture.")).toHaveCount(1);
  await inspected.tap();
  await expect(rich.getByText("Inspecting the fixture.")).toHaveCount(2);
  await inspected.tap();
  await expect(rich.getByText("Inspecting the fixture.")).toHaveCount(1);
  // The call's row opens its own card body with the content it read, and folds again.
  await readRow.tap();
  await expect(rich.getByTestId("tool-call-body")).toContainText("Real SDK browser fixture");
  await readRow.tap();
  await expect(rich.getByTestId("tool-call-body")).toHaveCount(0);
  await expect(richSummary).toHaveAttribute("aria-expanded", "true");

  // A failed call marks the summary line itself without opening anything, and the shared stretch's Steps list holds
  // the read, the command and the failed edit in transcript order.
  await hui.prompt(session, call("CALL", [
    { name: "read", input: { path: `${hui.workspace}/fixture.txt` } },
    { name: "bash", input: { command: "echo folded" } },
    { name: "edit", input: { path: `${hui.workspace}/missing.txt`, edits: [{ oldText: "before", newText: "after" }] } },
  ]));
  await expect(idle).toBeVisible();
  await expect(trails).toHaveCount(4);
  const calls = trails.nth(3);
  await expect(calls.getByText("failed", { exact: true })).toBeVisible();
  await expect(summaryOf(calls).getByText(/^(?:Worked for \d+(?:\.\d+)?s|Used 3 tools) · 1 edit, 1 read, 1 run$/u)).toBeVisible();
  const callSummary = summaryOf(calls);
  await hui.scrollTo(transcript, callSummary);
  await callSummary.tap();
  await expect(callSummary).toHaveAttribute("aria-expanded", "true");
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
