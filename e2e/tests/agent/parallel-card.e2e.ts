/** A parent's collected helpers as the Agent Monitor cards of Run status's Helpers section: the counts and dots, each
 * helper's state pill, cost, model, current step with its clock, step strip, finished steps and opened step details,
 * the folded bar, and a helper that gets no sidebar row or completion card while its parent waits (AGENT-031). A child
 * a gateway restart interrupted is `subagent-restart.e2e.ts`, which proves the run its own runtime carries on
 * (AGENT-027). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { openHelpers, openSettledHelpers } from "./run-status.ts";

const calls = (...list: { name: string; input: Record<string, unknown> }[]) =>
  `E2E_CALL:${Buffer.from(JSON.stringify(list)).toString("base64url")}`;
const call = (name: string, input: Record<string, unknown>) => ({ name, input });
/** A child whose task holds a read_file call, so its card shows the same step in flight until the test releases it. */
const heldRead = (path: string) =>
  `E2E_HOLD:${Buffer.from(JSON.stringify({ name: "read_file", input: { path } })).toString("base64url")}`;
/** A child whose task holds an extension tool call with no special phrasing, to prove the fallback row. */
const heldEcho = (text: string) =>
  `E2E_HOLD:${Buffer.from(JSON.stringify({ name: "fixture_echo", input: { text } })).toString("base64url")}`;

/** The child session ids the spawns returned, which are the ids `agents_wait` takes. */
const children = async (hui: Hui, parent: string) =>
  (await hui.api<{ groups: { sessions: { id: string; parentId?: string }[] }[] }>("GET", "/__hui/sessions"))
    .groups.flatMap(({ sessions }) => sessions).filter(({ parentId }) => parentId === parent).map(({ id }) => id);

test("helpers wait as Agent Monitor cards with their current step, clock, steps and opened details, without a sidebar row or a completion card", { tags: ["AGENT-031"], platforms: ["web"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const session = await hui.createSession({ title: "Parallel card" });
  await hui.open(`/sessions/${session.id}`);

  // Two collected helpers: one reads a file through the held fixture tool, the other runs an unphrased extension tool.
  await hui.prompt(session, calls(
    call("sessions_spawn", { task: heldRead("docs/notes.md"), label: "First helper", collect: true }),
    call("sessions_spawn", { task: heldEcho("waiting"), label: "Second helper", collect: true }),
  ));
  await expect.poll(async () => (await children(hui, session.id)).length).toBe(2);

  // The Helpers section names the batch, how far it got and what each state is.
  const helpers = await openHelpers(screen);
  await expect(helpers.getByText("Helpers", { exact: true })).toBeVisible();
  await expect(helpers.getByText("0 of 2")).toBeVisible();
  await expect(helpers.getByText("2 running · 0 queued · 0 failed or stopped")).toBeVisible();

  // Every card starts folded. Wait for the first helper's read_file call to be in flight: the bar names the current
  // step and running state, and the card behind it carries the lane, strip, count, model and bill so far.
  const firstBar = helpers.getByRole("button", { name: /^First helper: Running – Reading notes\.md – expand$/u });
  const secondBar = helpers.getByRole("button", { name: /^Second helper: Running – Using fixture echo – expand$/u });
  await expect(firstBar).toBeVisible({ timeout: 60_000 });
  await expect(secondBar).toBeVisible({ timeout: 60_000 });
  const first = helpers.getByRole("region", { name: /^First helper: Running/u });
  await expect(first).toBeHidden();
  await firstBar.tap();
  await expect(first).toBeVisible();
  await expect(first.getByText("Reading notes.md", { exact: true })).toBeVisible();
  await expect(first.getByText(/^\d+:\d{2}$/u)).toBeVisible();
  await expect(first.getByText("Subagent · HUI SDK Fixture", { exact: true })).toBeVisible();
  await expect(first.getByText("$0.00", { exact: true })).toBeVisible();
  await expect(first.getByText("0/1", { exact: true })).toBeVisible();
  await expect(first.getByRole("img", { name: /^Steps: Reading notes\.md /u })).toBeVisible();
  await expect(first.getByRole("button", { name: /^Open subagent First helper, /u })).toBeVisible();
  // A running step opens its details from its own lane button, by keyboard too, and Escape returns focus to it.
  const runningStep = first.getByRole("button", { name: "Reading notes.md – details" });
  await expect(runningStep).toBeVisible();
  await runningStep.focus();
  await runningStep.press("Enter");
  const runningDetails = first.getByRole("dialog", { name: "Reading notes.md" });
  await expect(runningDetails).toBeVisible();
  await runningDetails.press("Escape");
  await expect(runningDetails).toBeHidden();
  await expect(runningStep).toBeFocused();
  await secondBar.tap();
  const second = helpers.getByRole("region", { name: /^Second helper: Running/u });
  await expect(second).toBeVisible();
  await expect.poll(async () => hui.textOf(second), { timeout: 60_000 }).toContain("Using fixture echo");

  // Folding leaves the compact bar with the name, marks, clock and state; expanding gives the focus back to its fold.
  await first.getByRole("button", { name: "Fold helper First helper" }).tap();
  const bar = helpers.getByRole("button", { name: /^First helper: Running – Reading notes\.md – expand$/u });
  await expect(bar).toBeVisible();
  await expect(first).toBeHidden();
  await bar.tap();
  await expect(first).toBeVisible();
  await expect(first.getByRole("button", { name: "Fold helper First helper" })).toBeFocused();

  // A helper gets no sidebar row of its own.
  await hui.sessionList();
  await expect(screen.getByLabel(/^First helper, status/u)).toHaveCount(0);
  await expect(screen.getByLabel(/^Second helper, status/u)).toHaveCount(0);
  await expect(screen.getByLabel(/^Parallel card, status/u)).toBeVisible();

  // The parent waits for them, and a helper the parent waited for arrives in the section, never as a completion card.
  await hui.open(`/sessions/${session.id}`);
  await openHelpers(screen);
  await hui.prompt(session, calls(call("agents_wait", { ids: await children(hui, session.id), timeoutSeconds: 120 })));
  await expect(screen.getByLabel("Session status: Running")).toBeVisible();
  await hui.provider.release();
  // The panel closed with the run that opened it, so the operator opens it again over the finished batch.
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  const openedHelpers = await openHelpers(screen);
  await expect(openedHelpers.getByText("2 completed")).toBeVisible({ timeout: 90_000 });
  // Success folds the batch into its summary, then every card starts folded again when that disclosure opens.
  const completedFirstBar = openedHelpers.getByRole("button", { name: /^First helper: Finished – expand$/u });
  if (!(await completedFirstBar.isVisible())) await openedHelpers.getByText("2 completed").tap();
  await expect(completedFirstBar).toBeVisible();
  await expect(openedHelpers.getByRole("region", { name: /^First helper: Finished$/u })).toBeHidden();
  await completedFirstBar.tap();
  const completedFirst = openedHelpers.getByRole("region", { name: /^First helper: Finished$/u });
  await expect(completedFirst).toBeVisible();
  await expect(openedHelpers.getByText("Child runs finished. Check the conversation for the final response.")).toBeVisible();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await expect(transcript.getByLabel(/subagents? finished/iu)).toHaveCount(0);

  // The finished card names its outcome and its finished step, newest first, with the step's own duration.
  await expect(completedFirst.getByText(/^Finished in /u)).toBeVisible();
  await expect(completedFirst.getByText("tool answered: Fixture read finished for docs/notes.md", { exact: true })).toBeVisible();
  const step = completedFirst.getByRole("button", { name: "Read notes.md – details" });
  await expect(step).toBeVisible();
  await expect(step).toContainText(/ \d+(?:ms|\.\d+s|s)$/u);

  // Opening the step shows its facts, the path it touched and what came back; Escape closes it and returns the focus.
  await step.tap();
  const details = completedFirst.getByRole("dialog", { name: "Read notes.md" });
  await expect(details).toBeVisible();
  for (const fact of ["Started", "Took", "Share", "State", "Done"]) await expect(details.getByText(fact, { exact: true })).toBeVisible();
  await expect(details.getByText("docs/notes.md", { exact: true })).toBeVisible();
  await expect(details.getByText("Fixture read finished for docs/notes.md", { exact: true })).toBeVisible();
  await details.press("Escape");
  await expect(details).toBeHidden();
  await expect(step).toBeFocused();

  // The unphrased extension tool falls back to its own readable name in its finished row.
  await openedHelpers.getByRole("button", { name: /^Second helper: Finished – expand$/u }).tap();
  const completedSecond = openedHelpers.getByRole("region", { name: /^Second helper: Finished$/u });
  await expect(completedSecond.getByRole("button", { name: "Used fixture echo – details" })).toBeVisible();

  // A helper the parent's own limit times out says so in its failed card.
  await hui.prompt(session, calls(call("sessions_spawn", { task: "E2E_SUBAGENT_CHILD_SLOW", label: "Timed out helper", collect: true, runTimeoutSeconds: 1 })));
  // The timed-out child's completion starts the parent's own turn after the spawn's run ends. Wait for that turn's own
  // reply — the only proof it has happened and settled — so the read below is made on a settled batch.
  await expect(transcript.getByText("Parent reviewed 1 subagent result(s) against the task and continued on its own.")).toBeVisible();
  const timedOutHelpers = await openSettledHelpers(hui, screen, "Timed out helper");
  await expect(timedOutHelpers.getByText("0 completed · 1 failed or stopped")).toBeVisible({ timeout: 90_000 });
  await timedOutHelpers.getByRole("button", { name: /^Timed out helper: Failed – expand$/u }).tap();
  const timedOut = timedOutHelpers.getByRole("region", { name: /^Timed out helper: Failed$/u });
  await expect(timedOut).toBeVisible();
  await expect(timedOut.getByText("The subagent exceeded 1 seconds.", { exact: true })).toBeVisible();
  await expect(timedOut.getByRole("button", { name: /^Open subagent Timed out helper, /u })).toBeVisible();
});
