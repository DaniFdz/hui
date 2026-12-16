/** A live stretch of activity draws one compact activity trail whose disclosure button carries the working status, the
 * call it is on and a clock that counts on its own from the composer's send; once it settles the line freezes to its
 * measured wording and counted kinds and marks a failed call with its own pill, and a closed trail draws nothing
 * under that line (CHAT-099). Opened, its body starts with the proved file, pull-request and session chips above the
 * capped, focusable Steps list that lands at its newest step and opens its rows in transcript order; Escape folds an
 * open step body first and the trail after it. A second prompt after a trail holding a session chip is the regression
 * for the transcript freezing: the session chip writes its own text, so Lit owns no part of it and a re-render still
 * draws. */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const call = (verb: "CALL" | "HOLD", calls: { name: string; input: Record<string, unknown> }[]) =>
  `E2E_${verb}:${Buffer.from(JSON.stringify(calls)).toString("base64url")}`;

/** One trail's disclosure button text, whitespace-normalized, so its words and clock read in order. */
const normalize = (text: string) => text.replace(/\s+/gu, " ").trim();

test("an activity trail times the turn, marks a failure, proves its chips and opens its steps", { tags: ["CHAT-099"], platforms: ["web"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const message = screen.getByLabel("Message");
  const send = screen.getByRole("button", "Send message");
  const idle = screen.getByLabel("Session status: Idle");
  // The session chip needs a session the registry knows by its own id.
  const referenced = await hui.createSession({ title: "Referenced session" });
  const session = await hui.createSession({ title: "Activity trail clock" });
  await hui.open(`/sessions/${session.id}`);
  await expect(idle).toBeVisible();
  const trails = transcript.getByTestId("activity-trail-group");

  // A settled stretch: its summary line reads its own wording with the measured span it counted, and it is not live.
  await hui.prompt(session, "E2E_RICH");
  await expect(idle).toBeVisible();
  await expect(trails).toHaveCount(1);
  const first = trails.first();
  const firstSummary = first.getByTestId("activity-trail");
  expect(await first.getAttribute("data-live")).toBeNull();
  await expect(firstSummary.getByText(/^(?:Worked for \d+(?:\.\d+)?s|Used 1 tool) · 1 read, 1 thought$/u)).toBeVisible();
  await expect(transcript.getByRole("status").last()).toHaveText(/^(?:Worked for \d+(?:\.\d+)?s|Worked), 1 read, 1 thought, 2 steps$/u);

  // A turn the composer's own Send button starts counts from that moment, one tick at a time and with no reload: the
  // summary line carries the breathing mark and the rolling working status, names the call it is on, and its total
  // advances on its own while the separate working indicator row is suppressed.
  await message.fill(call("HOLD", [{ name: "fixture_echo", input: { text: "held" } }]));
  await send.tap();
  await hui.provider.held();
  await expect(trails).toHaveCount(2);
  const live = trails.nth(1);
  await expect(live).toHaveAttribute("data-live");
  await expect(live.getByLabel("Agent activity: Working…")).toBeVisible();
  await expect(live.getByRole("status", "Agent activity: Working…")).toBeVisible();
  await expect.poll(() => hui.contentOf(".chat-activity-trail__detail")).toBe("·Using fixture echo");
  expect(await hui.drawn(".chat-activity-trail__head--live .chat-working-indicator__mark")).toBe(true);
  expect(await hui.drawn(".chat-group--working")).toBe(false);
  await expect.poll(() => hui.contentOf(".chat-activity-trail__total")).toMatch(/^·\d+(?:\.\d+)?s$/u);
  const firstTotal = await hui.contentOf(".chat-activity-trail__total");
  await expect.poll(async () => (await hui.contentOf(".chat-activity-trail__total")) !== firstTotal, {
    timeout: 15_000,
    message: "the live trail's clock never advanced past its first reading",
  }).toBe(true);
  // The earlier stretch of the turn stays settled while the later one runs.
  expect(await first.getAttribute("data-live")).toBeNull();
  await expect(firstSummary.getByText(/^(?:Worked for \d+(?:\.\d+)?s|Used 1 tool) · 1 read, 1 thought$/u)).toBeVisible();
  await hui.provider.release();
  await expect(idle).toBeVisible();
  expect(await live.getAttribute("data-live")).toBeNull();
  const liveSummary = live.getByTestId("activity-trail");
  await expect(liveSummary.getByText(/^(?:Worked for \d+(?:\.\d+)?s|Used 1 tool) · 1 call$/u)).toBeVisible();
  expect(normalize(await hui.textOf(liveSummary))).toMatch(/^(?:Worked for \d+(?:\.\d+)?s|Used 1 tool) · 1 call\b/u);
  await expect(transcript.getByRole("status").last()).toHaveText(/^(?:Worked for \d+(?:\.\d+)?s|Worked), 1 call, 1 step$/u);

  // Closed, the trail draws no row at all, no chip under its line and no scroll region; opening its summary draws one
  // row per call in transcript order, and a row still opens its own body with its Copy output and folds again without
  // folding the list.
  await hui.scrollTo(transcript, liveSummary);
  await expect(liveSummary).toHaveAttribute("aria-expanded", "false");
  await expect(live).not.toHaveAttribute("data-open");
  await expect(live.getByTestId("activity-trail-chips")).toHaveCount(0);
  await expect(live.getByRole("list", "Steps")).toHaveCount(0);
  await expect(live.getByRole("group", "Steps")).toHaveCount(0);
  await expect(live.getByRole("button", /^Used fixture echo/u)).toHaveCount(0);
  await liveSummary.tap();
  await expect(liveSummary).toHaveAttribute("aria-expanded", "true");
  await expect(live).toHaveAttribute("data-open");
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
  await expect(liveSummary).toHaveAttribute("aria-expanded", "true");
  // Escape closes the fold itself when no step body is open, restoring focus to its disclosure button.
  await liveSummary.press("Escape");
  await expect(liveSummary).toHaveAttribute("aria-expanded", "false");
  await expect(live).not.toHaveAttribute("data-open");
  await expect(live.getByRole("group", "Steps")).toHaveCount(0);
  await expect(liveSummary).toBeFocused();

  // A failed edit marks the summary line beside its clock without opening anything, and the calls' own data is what
  // the proved chips on that line carry. The trail has to hold more rows than its Steps cap for that region to have an
  // end to land on, and a row is what gives it height: the twelve echoes after the named calls overflow it.
  await hui.prompt(session, call("CALL", [
    { name: "read", input: { path: `${hui.workspace}/fixture.txt` } },
    { name: "bash", input: { command: `echo https://github.com/DaniFdz/HUI/pull/580 && echo session:${referenced.id}` } },
    { name: "edit", input: { path: `${hui.workspace}/missing.txt`, edits: [{ oldText: "before", newText: "after" }] } },
    ...Array.from({ length: 12 }, (_, index) => ({ name: "fixture_echo", input: { text: `echo ${index}` } })),
  ]));
  await expect(idle).toBeVisible();
  await expect(trails).toHaveCount(3);
  const last = trails.nth(2);
  const lastSummary = last.getByTestId("activity-trail");
  await expect(lastSummary.getByText("failed", { exact: true })).toBeVisible();
  await expect(lastSummary.getByText(/^(?:Worked for \d+(?:\.\d+)?s|Used 15 tools) · 1 edit, 1 read, 1 run, \+1$/u)).toBeVisible();
  await expect(firstSummary.getByText(/^(?:Worked for \d+(?:\.\d+)?s|Used 1 tool) · 1 read, 1 thought$/u)).toBeVisible();
  await expect(liveSummary.getByText(/^(?:Worked for \d+(?:\.\d+)?s|Used 1 tool) · 1 call$/u)).toBeVisible();
  // A closed trail is its one summary line: the proved chips wait inside the fold, so nothing sits under the
  // closed disclosure button.
  await hui.scrollTo(transcript, lastSummary);
  await expect(lastSummary).toHaveAttribute("aria-expanded", "false");
  await expect(last.getByTestId("activity-trail-chips")).toHaveCount(0);
  await expect(lastSummary.getByRole("link")).toHaveCount(0);
  await expect(transcript.getByRole("link", { name: /^Open session Referenced session/u })).toHaveCount(1);

  // Opened, the one Steps list is a capped scroll region that lands at its newest step, and a reader reaches it by
  // keyboard. The body starts with the proved chips, deduplicated and capped at three: the file, the pull request
  // and the session draw while a fourth proved file is left out. The reply below quotes the same output as prose,
  // whose own session reference is a link outside the trail, so the two session links both draw.
  await expect(last.getByRole("list", "Steps")).toHaveCount(0);
  await lastSummary.tap();
  await expect(lastSummary).toHaveAttribute("aria-expanded", "true");
  const chips = last.getByTestId("activity-trail-chips");
  const fileChip = chips.getByRole("link", { name: /^Open .*fixture\.txt in Files$/u });
  await expect(fileChip).toBeVisible();
  const pull = chips.getByRole("link", { name: "PR #580" });
  await expect(pull).toBeVisible();
  await expect(pull).toHaveAttribute("href", "https://github.com/DaniFdz/HUI/pull/580");
  await expect(pull).toHaveAttribute("target", "_blank");
  const sessionChip = chips.getByRole("link", { name: /^Open session Referenced session/u });
  await expect(sessionChip).toHaveAttribute("href", `/sessions/${referenced.id}`);
  await expect(chips.getByRole("link")).toHaveCount(3);
  await expect(chips.getByRole("link", { name: /^Open .*missing\.txt in Files$/u })).toHaveCount(0);
  await expect(transcript.getByRole("link", { name: /^Open session Referenced session/u })).toHaveCount(2);
  await expect(last.getByText("No sources")).toHaveCount(0);
  await expect(lastSummary.getByRole("button", /sources?$/u)).toHaveCount(0);
  // No chip sits inside the disclosure button: the chips row opens the opened body, and a click on its own padding
  // never folds the trail.
  await expect(lastSummary.getByRole("link")).toHaveCount(0);
  await expect(chips).toBeVisible();
  await chips.tap({ position: { x: 2, y: 1 } });
  await expect(lastSummary).toHaveAttribute("aria-expanded", "true");
  const region = last.getByRole("group", "Steps");
  const chipsBox = (await chips.boundingBox())!;
  const regionBox = (await region.boundingBox())!;
  expect(chipsBox.y, `the chips row sits above the Steps region: ${JSON.stringify({ chips: chipsBox, region: regionBox })}`).toBeLessThan(regionBox.y);
  await expect(region).toHaveAttribute("tabindex", "0");
  await expect(last.getByRole("list", "Steps").getByRole("listitem")).toHaveCount(15);
  const readRow = region.getByRole("button", /^Read fixture\.txt/u);
  const runRow = region.getByRole("button", /^Ran echo https:/u);
  const editRow = region.getByRole("button", /^Edited missing\.txt/u);
  const tops: number[] = [];
  for (const row of [readRow, runRow, editRow]) {
    await expect(row).toBeVisible();
    tops.push((await row.boundingBox())!.y);
  }
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  const viewport = await hui.viewportSize();
  const box = (await hui.rect(".chat-reasoning-summary__steps"))!;
  expect(box.height, `the Steps list keeps its cap: ${JSON.stringify(box)}`).toBeLessThanOrEqual(Math.min(420, viewport.height * 0.58) + 1);
  const list = (await hui.scrolls(".chat-reasoning-summary__steps")).at(-1)!;
  expect(list.scroll, `the opened Steps list is taller than its cap: ${JSON.stringify(list)}`).toBeGreaterThan(list.client);
  await expect.poll(async () => {
    const newest = (await hui.scrolls(".chat-reasoning-summary__steps")).at(-1)!;
    return newest.top + newest.client >= newest.scroll - 1;
  }, { message: "the opened Steps list never landed the reader on its newest step" }).toBe(true);

  // A row of the list opens that call's own body, and folds again without folding the trail; a generic call's body
  // carries its Copy output.
  await readRow.tap();
  await expect(readRow).toHaveAttribute("aria-expanded", "true");
  await expect(last.getByTestId("tool-call-body")).toContainText("Real SDK browser fixture");
  await readRow.tap();
  await expect(readRow).toHaveAttribute("aria-expanded", "false");
  await expect(last.getByTestId("tool-call-body")).toHaveCount(0);
  await expect(lastSummary).toHaveAttribute("aria-expanded", "true");
  const echoCall = region.getByRole("button", /^Used fixture echo/u).first();
  await echoCall.tap();
  await expect(echoCall).toHaveAttribute("aria-expanded", "true");
  await expect(last.getByRole("button", "Copy output")).toBeVisible();
  // Escape closes the open step body first, giving its toggle the focus back, and leaves the fold open; one more
  // closes the fold itself.
  await lastSummary.press("Escape");
  await expect(echoCall).toHaveAttribute("aria-expanded", "false");
  await expect(lastSummary).toHaveAttribute("aria-expanded", "true");
  await expect(echoCall).toBeFocused();
  await expect(last.getByRole("button", "Copy output")).toHaveCount(0);
  await lastSummary.press("Escape");
  await expect(lastSummary).toHaveAttribute("aria-expanded", "false");
  await expect(last).not.toHaveAttribute("data-open");
  await expect(last.getByRole("group", "Steps")).toHaveCount(0);
  await expect(lastSummary).toBeFocused();

  // A trail holding a session chip, then one more turn from the composer: everything the new turn draws must appear.
  // A chip that ejected the template's own child part threw on this render and left the transcript frozen.
  await message.fill("E2E_RICH");
  await send.tap();
  await expect(idle).toBeVisible();
  await expect(trails).toHaveCount(4);
  await expect(transcript.getByText("E2E_RICH", { exact: true })).toHaveCount(2);
  await expect(transcript.getByText("Tool complete")).toHaveCount(2);
  const newest = trails.nth(3);
  const newestSummary = newest.getByTestId("activity-trail");
  await hui.scrollTo(transcript, newestSummary);
  await expect(newestSummary).toHaveAttribute("aria-expanded", "false");
  await expect(newest).not.toHaveAttribute("data-open");
  await expect(newest.getByRole("button", /^Read fixture\.txt/u)).toHaveCount(0);
  // The trail that holds the chips still draws them once it opens, so the transcript was not left half-rendered.
  await hui.scrollTo(transcript, lastSummary);
  await lastSummary.tap();
  await expect(lastSummary).toHaveAttribute("aria-expanded", "true");
  await expect(sessionChip).toBeVisible();
  await expect(pull).toBeVisible();
  await lastSummary.press("Escape");
  await expect(lastSummary).toHaveAttribute("aria-expanded", "false");

  // At a phone width the trail's settled wording, its failed pill and the proved chips its opened body starts with
  // stay readable, and nothing widens the page.
  await hui.phoneScreen();
  await hui.scrollTo(transcript, last);
  await expect(last).toBeVisible();
  await expect(lastSummary.getByText(/^(?:Worked for \d+(?:\.\d+)?s|Used 15 tools) · 1 edit, 1 read, 1 run, \+1$/u)).toBeVisible();
  await expect(lastSummary.getByText("failed", { exact: true })).toBeVisible();
  await lastSummary.tap();
  await expect(lastSummary).toHaveAttribute("aria-expanded", "true");
  await expect(fileChip).toBeVisible();
  await expect(pull).toBeVisible();
  await expect(sessionChip).toBeVisible();
  expect(await hui.overflowX()).toBe(0);
});
