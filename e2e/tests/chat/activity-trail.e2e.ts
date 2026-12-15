/** A live stretch of activity draws a Reasoning Summary card whose header names the call it is on and whose clock counts
 * on its own from the composer's send; once it settles it freezes to its measured span, marks a failed call, keeps its
 * earlier stretches settled, and waits with its sources and Steps closed until a reader opens them (CHAT-099). Opened,
 * the Sources list names what the calls proved and the capped, focusable Steps list opens its rows in transcript order.
 * A second prompt after a card holding a session source is the regression for the transcript freezing: the session chip
 * writes its own text, so Lit owns no part of it and a re-render still draws. */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const call = (verb: "CALL" | "HOLD", calls: { name: string; input: Record<string, unknown> }[]) =>
  `E2E_${verb}:${Buffer.from(JSON.stringify(calls)).toString("base64url")}`;

/** One card's own text, whitespace-normalized, so a header's words and clock read in order. */
const normalize = (text: string) => text.replace(/\s+/gu, " ").trim();

test("a turn's Reasoning Summary card times the turn, marks a failure and opens its sources and steps", { tags: ["CHAT-099"], platforms: ["web"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const message = screen.getByLabel("Message");
  const send = screen.getByRole("button", "Send message");
  const idle = screen.getByLabel("Session status: Idle");
  // The session chip needs a session the registry knows by its own id.
  const referenced = await hui.createSession({ title: "Referenced session" });
  const session = await hui.createSession({ title: "Reasoning summary clock" });
  await hui.open(`/sessions/${session.id}`);
  await expect(idle).toBeVisible();
  const cards = transcript.getByRole("region", "Reasoning summary");

  // A settled stretch: its header reads its own wording with the measured span beside it, and it is not live.
  await hui.prompt(session, "E2E_RICH");
  await expect(idle).toBeVisible();
  await expect(cards).toHaveCount(1);
  const first = cards.first();
  expect(await first.getAttribute("data-live")).toBeNull();
  await expect(first.getByText(/^Reasoned for$/u)).toBeVisible();
  await expect(first.getByRole("status")).toHaveText(/^Reasoned for \d+(?:\.\d+)?s, 2 steps$/u);

  // A turn the composer's own Send button starts counts from that moment, one tick at a time and with no reload: the
  // header names the call it is on and its total advances on its own.
  await message.fill(call("HOLD", [{ name: "fixture_echo", input: { text: "held" } }]));
  await send.tap();
  await hui.provider.held();
  await expect(cards).toHaveCount(2);
  const live = cards.nth(1);
  await expect(live).toHaveAttribute("data-live", "");
  await expect.poll(() => hui.contentOf(".chat-reasoning-summary[data-live] .chat-reasoning-summary__label")).toBe("Using fixture echo");
  const firstTotal = await hui.contentOf(".chat-reasoning-summary[data-live] .chat-reasoning-summary__total");
  expect(firstTotal).toMatch(/^\d+(?:\.\d+)?s$/u);
  await expect.poll(async () => (await hui.contentOf(".chat-reasoning-summary[data-live] .chat-reasoning-summary__total")) !== firstTotal, {
    timeout: 15_000,
    message: "the live card's clock never advanced past its first reading",
  }).toBe(true);
  // The earlier stretch of the turn stays settled while the later one runs.
  expect(await first.getAttribute("data-live")).toBeNull();
  await expect(first.getByText(/^Reasoned for$/u)).toBeVisible();
  await hui.provider.release();
  await expect(idle).toBeVisible();
  expect(await live.getAttribute("data-live")).toBeNull();
  await expect(live.getByText(/^Reasoned for$/u)).toBeVisible();
  expect(normalize(await hui.textOf(live))).toMatch(/^Reasoned for \d+(?:\.\d+)?s /u);
  await expect(live.getByRole("status")).toHaveText(/^Reasoned for \d+(?:\.\d+)?s, 1 step$/u);

  // Closed, the card draws no row at all and no tool-group header anywhere; Steps opens one row per call in transcript
  // order, and a row still opens its own body with its Copy output and folds again without folding the list.
  const liveSteps = live.getByTestId("activity-trail");
  await hui.scrollTo(transcript, liveSteps);
  await expect(liveSteps).toHaveAttribute("aria-expanded", "false");
  await expect(live.getByRole("list", "Steps")).toHaveCount(0);
  await expect(live.getByRole("button", /^Used fixture echo/u)).toHaveCount(0);
  await expect(live.getByText(/^(?:Using|Used) 1 tools?$/u)).toHaveCount(0);
  await expect(live.getByText("No sources")).toBeVisible();
  await liveSteps.tap();
  await expect(liveSteps).toHaveAttribute("aria-expanded", "true");
  const liveRegion = live.getByRole("group", "Steps");
  await expect(liveRegion).toHaveAttribute("tabindex", "0");
  await expect(live.getByRole("list", "Steps").getByRole("listitem")).toHaveCount(1);
  const echoRow = liveRegion.getByRole("button", /^Used fixture echo/u);
  await expect(echoRow).toHaveAttribute("aria-expanded", "false");
  await echoRow.tap();
  await expect(echoRow).toHaveAttribute("aria-expanded", "true");
  await expect(live.getByTestId("tool-call-body")).toBeVisible();
  await expect(live.getByRole("button", "Copy output")).toBeVisible();
  await echoRow.tap();
  await expect(echoRow).toHaveAttribute("aria-expanded", "false");
  await expect(live.getByTestId("tool-call-body")).toHaveCount(0);
  await expect(liveSteps).toHaveAttribute("aria-expanded", "true");
  // Escape folds the whole Steps list again, with no row body open to close first.
  await liveSteps.press("Escape");
  await expect(liveSteps).toHaveAttribute("aria-expanded", "false");
  await expect(live.getByRole("group", "Steps")).toHaveCount(0);

  // A failed edit marks the header beside its clock without opening anything, and the calls' own data is what its
  // Sources list proves once opened. The card has to be taller than the Steps list's cap for that region to have an
  // end to land on, and a row is what gives it height: the twelve echoes after the named calls overflow it.
  await hui.prompt(session, call("CALL", [
    { name: "read", input: { path: `${hui.workspace}/fixture.txt` } },
    { name: "bash", input: { command: `echo https://github.com/DaniFdz/HUI/pull/580 && echo session:${referenced.id}` } },
    { name: "edit", input: { path: `${hui.workspace}/missing.txt`, edits: [{ oldText: "before", newText: "after" }] } },
    ...Array.from({ length: 12 }, (_, index) => ({ name: "fixture_echo", input: { text: `echo ${index}` } })),
  ]));
  await expect(idle).toBeVisible();
  await expect(cards).toHaveCount(3);
  const last = cards.nth(2);
  await expect(last.getByText("failed", { exact: true })).toBeVisible();
  await expect(first.getByText(/^Reasoned for$/u)).toBeVisible();
  await expect(live.getByText(/^Reasoned for$/u)).toBeVisible();
  // The reply below quotes the same output as prose, whose own session reference is a chip outside the card: while the
  // Sources list stays closed the transcript draws that one link alone.
  await expect(transcript.getByRole("link", { name: /^Open session Referenced session/u })).toHaveCount(1);

  const stepsToggle = last.getByTestId("activity-trail");
  await hui.scrollTo(transcript, stepsToggle);
  await expect(stepsToggle).toHaveAttribute("aria-expanded", "false");
  await expect(last.getByRole("list", "Steps")).toHaveCount(0);
  await expect(last.getByRole("button", /^Ran echo https:/u)).toHaveCount(0);
  await stepsToggle.tap();
  await expect(stepsToggle).toHaveAttribute("aria-expanded", "true");
  await expect(last.getByRole("group", "Steps")).toHaveAttribute("tabindex", "0");
  await expect(last.getByText(/^(?:Using|Used) 15 tools$/u)).toHaveCount(0);
  const readRow = last.getByRole("group", "Steps").getByRole("button", /^Read fixture\.txt/u);
  const runRow = last.getByRole("group", "Steps").getByRole("button", /^Ran echo https:/u);
  const editRow = last.getByRole("group", "Steps").getByRole("button", /^Edited missing\.txt/u);
  const tops: number[] = [];
  for (const row of [readRow, runRow, editRow]) {
    await expect(row).toBeVisible();
    tops.push((await row.boundingBox())!.y);
  }
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  // The one Steps list is a capped scroll region that opens at its newest step, and a reader reaches it by keyboard.
  const viewport = await hui.viewportSize();
  const region = (await hui.rect(".chat-reasoning-summary__steps"))!;
  expect(region.height, `the Steps list keeps its cap: ${JSON.stringify(region)}`).toBeLessThanOrEqual(Math.min(420, viewport.height * 0.58) + 1);
  const list = (await hui.scrolls(".chat-reasoning-summary__steps")).at(-1)!;
  expect(list.scroll, `the opened Steps list is taller than its cap: ${JSON.stringify(list)}`).toBeGreaterThan(list.client);
  await expect.poll(async () => {
    const newest = (await hui.scrolls(".chat-reasoning-summary__steps")).at(-1)!;
    return newest.top + newest.client >= newest.scroll - 1;
  }, { message: "the opened Steps list never landed the reader on its newest step" }).toBe(true);

  // A row of the list opens that call's own body, and folds again without folding the card; a generic call's body
  // carries its Copy output.
  await readRow.tap();
  await expect(readRow).toHaveAttribute("aria-expanded", "true");
  await expect(last.getByTestId("tool-call-body")).toContainText("Real SDK browser fixture");
  await readRow.tap();
  await expect(readRow).toHaveAttribute("aria-expanded", "false");
  await expect(last.getByTestId("tool-call-body")).toHaveCount(0);
  await expect(stepsToggle).toHaveAttribute("aria-expanded", "true");
  const echoCall = last.getByRole("group", "Steps").getByRole("button", /^Used fixture echo/u).first();
  await echoCall.tap();
  await expect(echoCall).toHaveAttribute("aria-expanded", "true");
  await expect(last.getByRole("button", "Copy output")).toBeVisible();
  await echoCall.tap();
  await expect(last.getByRole("button", "Copy output")).toHaveCount(0);

  // The Sources button opens the deduplicated list the calls proved: the file, the pull request and the session.
  const sourcesButton = last.getByRole("button", /^\d+ sources?$/u);
  await expect(last.getByRole("list", "Sources")).toHaveCount(0);
  await hui.scrollTo(transcript, sourcesButton);
  await sourcesButton.tap();
  await expect(sourcesButton).toHaveAttribute("aria-expanded", "true");
  const sources = last.getByRole("list", "Sources");
  await expect(sources).toBeVisible();
  await expect(sources.getByRole("link", { name: /^Open .*fixture\.txt in Files$/u })).toBeVisible();
  const pull = sources.getByRole("link", { name: "PR #580" });
  await expect(pull).toHaveAttribute("href", "https://github.com/DaniFdz/HUI/pull/580");
  await expect(pull).toHaveAttribute("target", "_blank");
  const sessionChip = sources.getByRole("link", { name: /^Open session Referenced session/u });
  await expect(sessionChip).toHaveAttribute("href", `/sessions/${referenced.id}`);
  // With the list open the transcript draws two session links: the card's own and the reply's.
  await expect(transcript.getByRole("link", { name: /^Open session Referenced session/u })).toHaveCount(2);
  // Escape closes the open list and leaves the Steps list it sits above open.
  await sourcesButton.press("Escape");
  await expect(last.getByRole("list", "Sources")).toHaveCount(0);
  await expect(sourcesButton).toHaveAttribute("aria-expanded", "false");
  await expect(stepsToggle).toHaveAttribute("aria-expanded", "true");
  await sourcesButton.tap();
  await expect(sources).toBeVisible();

  // The kinds list moves focus with the arrow keys, and a focused kind dims the kinds unrelated to it along the way.
  const kinds = last.getByRole("list", "Time per kind");
  const firstKind = kinds.getByRole("button").first();
  const secondKind = kinds.getByRole("button").nth(1);
  await hui.scrollTo(transcript, kinds);
  await firstKind.focus();
  await expect(firstKind).toBeFocused();
  await expect.poll(() => hui.drawn('[data-rs-highlight="kind"][data-rs-id="run"][data-dim]')).toBe(true);
  await expect.poll(() => hui.drawn('[data-rs-kind-seg][data-kind="run"][data-dim]')).toBe(true);
  await firstKind.press("ArrowRight");
  await expect(secondKind).toBeFocused();
  await expect.poll(() => hui.drawn('[data-rs-highlight="kind"][data-rs-id="edit"][data-dim]')).toBe(true);
  await expect.poll(() => hui.drawn('[data-rs-highlight="kind"][data-rs-id="run"][data-dim]')).toBe(false);
  await expect.poll(() => hui.drawn('[data-rs-kind-seg][data-kind="run"][data-dim]')).toBe(false);
  // Looking away clears the dim again.
  await message.focus();
  await expect.poll(() => hui.drawn(".chat-reasoning-summary [data-dim]")).toBe(false);

  // A card holding a session source, then one more turn from the composer: everything the new turn draws must appear.
  // A chip that ejected the template's own child part threw on this render and left the transcript frozen.
  await message.fill("E2E_RICH");
  await send.tap();
  await expect(idle).toBeVisible();
  await expect(cards).toHaveCount(4);
  await expect(transcript.getByText("E2E_RICH", { exact: true })).toHaveCount(2);
  await expect(transcript.getByText("Tool complete")).toHaveCount(2);
  await expect(cards.nth(3).getByRole("button", /^Read fixture\.txt/u)).toHaveCount(0);
  // The card that holds the sources still draws them, so the transcript was not left half-rendered.
  await expect(sessionChip).toBeVisible();
  await expect(pull).toBeVisible();

  // At a phone width the card's label, its failed mark and its open Sources list stay readable, and nothing widens the
  // page.
  await hui.phoneScreen();
  await hui.scrollTo(transcript, last);
  await expect(last).toBeVisible();
  await expect(last.getByText(/^Reasoned for$/u)).toBeVisible();
  await expect(last.getByText("failed", { exact: true })).toBeVisible();
  await expect(sources.getByRole("link", { name: /^Open .*fixture\.txt in Files$/u })).toBeVisible();
  await expect(pull).toBeVisible();
  await expect(sessionChip).toBeVisible();
  expect(await hui.overflowX()).toBe(0);
});
