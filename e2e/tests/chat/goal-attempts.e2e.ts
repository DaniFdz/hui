/** A goal's measured attempts: the agent records the baseline with its metric and one hypothesis per run through
 * `record_goal_attempt`, and Run status draws the metric line and one row per attempt while the panel is open
 * (CHAT-100). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { openRunStatus } from "../agent/run-status.ts";

/** One ordinary message that makes the fixture provider call the real tool with `input`. */
const record = (input: Record<string, unknown>) =>
  `E2E_CALL:${Buffer.from(JSON.stringify({ name: "record_goal_attempt", input })).toString("base64url")}`;

const ATTEMPTS = "[data-testid=\"goal-attempts\"]";
/** The panel section that holds the goal: its own `aria-labelledby` names the goal's title, which no other section has. */
const GOAL_SECTION = ".chat-run-status__section[aria-labelledby$=\"-goal-title\"]";
/** The card the open morph travels: while its box is still growing or folding, the panel runs its own animation. */
const PANEL = ".chat-run-status__panel";

/**
 * The table fits inside the Goal section's content box, read as the section's border box less its own padding-inline.
 * The panel clips at its edge, so a table a few pixels wider than the box under it pushes the decision words under
 * that clip; neither the table's own scroll width nor a cell's own overflow can see that, because both are measured
 * against the box the table already overflows.
 */
async function expectTableInsideGoalSection(hui: Hui, paddingInline: number) {
  // The panel's open morph carries a box measured before a live resize and ends by re-anchoring the panel for the new
  // viewport, so wait for that animation to end, then read both boxes in one page read: a rect per call can take the
  // section from before the re-anchor and the table from after it.
  await expect.poll(async () => (await hui.selectorAnimation(PANEL))?.count ?? 0).toBe(0);
  const [section, table] = await hui.rects([GOAL_SECTION, ATTEMPTS]);
  expect(section, "the Goal section is drawn").not.toBeNull();
  expect(table, "the attempt table is drawn").not.toBeNull();
  expect(table!.x, "the table starts at or right of the section's content left edge")
    .toBeGreaterThanOrEqual(section!.x + paddingInline - 1);
  expect(table!.x + table!.width, "and ends at or left of the section's content right edge")
    .toBeLessThanOrEqual(section!.x + section!.width - paddingInline + 1);
}

test("a goal's measured attempts draw their metric line and one row per run", { tags: ["CHAT-100"], platforms: ["web"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const send = screen.getByRole("button", "Send message");
  const trigger = screen.getByTestId("run-status-trigger");
  const transcript = screen.getByTestId("transcript");
  const idle = screen.getByLabel("Session status: Idle");

  // Start a measured goal and pause it, so no automatic continuation turn can overlap the attempts. The provider holds
  // the first turn (`E2E_REPLAY`), so the goal is still running when the operator presses Pause, the state the goal route
  // allows a pause in; releasing afterwards ends that turn instead of letting it settle into another one.
  const session = await hui.createSession({ title: "Measured goal" });
  await hui.open(`/sessions/${session.id}`);
  await message.fill("/goal E2E_REPLAY Cut the parser's latency on the fixture below 2s");
  await send.tap();
  await expect(transcript.getByText("E2E_REPLAY Cut the parser's latency on the fixture below 2s")).toBeVisible();
  await expect(trigger).toHaveAccessibleName(/^Run status: Working, goal pursuing/u);
  const panel = await openRunStatus(screen);
  await panel.getByRole("button", "Pause goal").tap();
  // The held turn still runs, so the pill reports that work beside the paused goal; once it ends the goal is the only word.
  await expect(trigger).toHaveAccessibleName(/(^|, )goal paused$/u);
  await hui.provider.release();
  await screen.getByTestId("run-status-head-close").tap();
  await expect(panel).toBeHidden();
  await expect(idle).toBeVisible();
  await expect(trigger).toHaveAccessibleName(/^Run status: Goal paused$/u);

  // Every attempt is its own ordinary turn: the baseline settles the metric, then one hypothesis per run. The pill's own
  // name carries how many runs the log holds before the panel is opened again.
  await message.fill(record({ hypothesis: "measure the parser as it stands", value: 12.84, decision: "baseline", metric: { label: "energy per operation", unit: "mJ/op", direction: "lower" } }));
  await send.tap();
  await expect(trigger).toHaveAccessibleName(/^Run status: Goal paused, 1 run/u, { timeout: 20_000 });
  await expect(idle).toBeVisible();

  await message.fill(record({ hypothesis: "parse each lazily and skip the retry pass", value: 1.28, decision: "kept" }));
  await send.tap();
  await expect(trigger).toHaveAccessibleName(/^Run status: Goal paused, 2 runs, best −90%$/u, { timeout: 20_000 });
  await expect(idle).toBeVisible();

  await message.fill(record({ hypothesis: "hand the parse to a worker thread pool", value: 20, decision: "reverted" }));
  await send.tap();
  await expect(trigger).toHaveAccessibleName(/^Run status: Goal paused, 3 runs, best −90%$/u, { timeout: 20_000 });
  await expect(idle).toBeVisible();

  // The lowest value of all measured nothing: a discarded run can neither set the best nor win a row.
  await message.fill(record({ hypothesis: "skip the parser and answer from the cache", value: 0.5, decision: "discarded" }));
  await send.tap();
  await expect(trigger).toHaveAccessibleName(/^Run status: Goal paused, 4 runs, best −90%$/u, { timeout: 20_000 });
  await expect(idle).toBeVisible();

  // The metric line reads the baseline, the best settled run and the change between them.
  const opened = await openRunStatus(screen);
  await expect.poll(() => hui.contentOf("[data-testid=\"goal-metric\"]")).toBe("energy per operation 12.84mJ/op → 1.28mJ/op · −90.0%");
  const table = opened.getByTestId("goal-attempts");
  await expect(table).toBeVisible();
  const rows = table.getByRole("row");
  await expect(rows).toHaveCount(5);
  await expect(table.getByRole("rowheader")).toHaveText([
    "measure the parser as it stands",
    "parse each lazily and skip the retry pass",
    "hand the parse to a worker thread pool",
    "skip the parser and answer from the cache",
  ]);
  // Run, value, distance from the baseline and decision, per row: the baseline's own distance is zero, the kept run is
  // 11.56 lower, the reverted one 7.16 higher and the discarded one keeps its measurement without winning anything.
  // The rows print bare numbers, because the metric line above them carries the unit once: a five-character unit like
  // `mJ/op` never reaches a numeric column, so it can no longer widen one past the table's own box.
  await expect(table.getByRole("cell")).toHaveText([
    "1", "12.84", "0", "baseline",
    "2", "1.28", "−11.56", "kept",
    "3", "20", "+7.16", "reverted",
    "4", "0.5", "−12.34", "discarded",
  ]);
  const verdicts = ["baseline", "better", "worse", "none"];
  for (const [index, verdict] of verdicts.entries()) await expect(rows.nth(index + 1)).toHaveAttribute("data-verdict", verdict);
  // The panel's own head names the same count and change beside the goal's state.
  await expect.poll(() => hui.contentOf(".chat-run-status__head .chat-run-status__count")).toBe("· 4 runs · best −90%");
  // The section the table must fit is the goal's own, and only one section answers to that name.
  const goalSections = await hui.measure(GOAL_SECTION);
  expect(goalSections, "one Goal section, and it holds the metric line").toHaveLength(1);
  expect(goalSections[0]!.text).toContain("energy per operation 12.84mJ/op");
  // At a desktop width the section keeps its 12px padding-inline and the table has to sit inside what that leaves.
  await expectTableInsideGoalSection(hui, 12);

  // A closed panel builds no rows at all: the table leaves the page with the panel that drew it.
  await screen.getByTestId("run-status-head-close").tap();
  await expect(opened).toBeHidden();
  await expect(trigger).toBeVisible();
  await expect(screen.getByTestId("goal-attempts")).toHaveCount(0);

  // On a phone's popover the table fits: nothing scrolls sideways, the table's own box is not wider than the panel, and
  // every number and decision cell prints its whole text. Only the hypothesis may ellipsize in its own cell.
  await openRunStatus(screen);
  await expect(table).toBeVisible();
  await hui.phoneScreen();
  await expect(table).toBeVisible();
  expect(await hui.overflowsSideways()).toBe(false);
  const tableOverflow = await hui.textOverflow(ATTEMPTS);
  expect(tableOverflow, "the table is drawn").not.toBeNull();
  expect(tableOverflow!.scrollWidth - tableOverflow!.clientWidth, "the table does not scroll sideways").toBeLessThanOrEqual(1);
  // 390px keeps 11px of section padding-inline, so the table has to fit inside the 294px content box that leaves: the
  // box the table's own scroll width cannot see, and where the decision words went under the panel's clip while the
  // table was auto-laid.
  await expectTableInsideGoalSection(hui, 11);
  for (const row of [1, 2, 3, 4]) {
    for (const cell of [3, 4, 5]) {
      const selector = `${ATTEMPTS} tbody tr:nth-child(${row}) td:nth-child(${cell})`;
      const overflow = await hui.textOverflow(selector);
      expect(overflow, `${selector} is drawn`).not.toBeNull();
      expect(overflow!.scrollWidth - overflow!.clientWidth, `${selector} is not clipped`).toBeLessThanOrEqual(1);
    }
  }

  // A goal with no metric and no attempts reads as it did before the log existed: no metric line, no table, and no run
  // count in the pill's own name. Its first turns may pause it at the automatic-turn cap, so the name allows every state
  // such a goal reaches — anchored, so the missing count is part of what this reads.
  const plain = await hui.createSession({ title: "Unmeasured goal" });
  await hui.open(`/sessions/${plain.id}`);
  await message.fill("/goal Keep the release notes current");
  await send.tap();
  await expect(transcript.getByText("Keep the release notes current")).toBeVisible();
  const plainPanel = await openRunStatus(screen);
  await expect(plainPanel.getByRole("region", "Goal")).toBeVisible();
  await expect(plainPanel.getByTestId("goal-metric")).toHaveCount(0);
  await expect(screen.getByTestId("goal-attempts")).toHaveCount(0);
  await expect(trigger).toHaveAccessibleName(/^Run status: (Working, goal pursuing|Pursuing goal|Goal paused|Goal blocked|Goal achieved)$/u);
});
