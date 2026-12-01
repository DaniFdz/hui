/** A goal's measured attempts: the agent records the baseline with its metric and one hypothesis per run through
 * `record_goal_attempt`, and Run status draws the metric line and one row per attempt while the panel is open
 * (CHAT-100). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { openRunStatus } from "../agent/run-status.ts";

/** One ordinary message that makes the fixture provider call the real tool with `input`. */
const record = (input: Record<string, unknown>) =>
  `E2E_CALL:${Buffer.from(JSON.stringify({ name: "record_goal_attempt", input })).toString("base64url")}`;

const ATTEMPTS = "[data-testid=\"goal-attempts\"]";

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
  // 11.56mJ/op lower, the reverted one 7.16mJ/op higher and the discarded one keeps its measurement without winning
  // anything. The unit is five characters, so a numeric column must widen for it instead of cutting the number.
  await expect(table.getByRole("cell")).toHaveText([
    "1", "12.84mJ/op", "0mJ/op", "baseline",
    "2", "1.28mJ/op", "−11.56mJ/op", "kept",
    "3", "20mJ/op", "+7.16mJ/op", "reverted",
    "4", "0.5mJ/op", "−12.34mJ/op", "discarded",
  ]);
  const verdicts = ["baseline", "better", "worse", "none"];
  for (const [index, verdict] of verdicts.entries()) await expect(rows.nth(index + 1)).toHaveAttribute("data-verdict", verdict);
  // The panel's own head names the same count and change beside the goal's state.
  await expect.poll(() => hui.contentOf(".chat-run-status__head .chat-run-status__count")).toBe("· 4 runs · best −90%");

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
