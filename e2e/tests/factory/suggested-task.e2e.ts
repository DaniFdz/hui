/** Starting a Factory lane from a suggested task: the card stays pending while the modal is only open, and leaves the
 * conversation as soon as the lane has started (FACTORY-015). */
import { expect, type Screen } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

const SUGGESTION = {
  title: "Drop the legacy reader",
  problem: "The Control Room's follow-up card still reads the legacy file.\n\n- Seen while closing a lane",
  fix: "Delete the reader and the test that covers it.",
};

const suggest = (suggestion: typeof SUGGESTION) =>
  `E2E_CALL:${Buffer.from(JSON.stringify({ name: "suggest_task", input: suggestion })).toString("base64url")}`;

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

/** The one suggested task row the card's title names. */
const card = (screen: Screen) => screen.getByTestId("suggested-task").filter({ hasText: SUGGESTION.title });

test("a lane started from a suggested task resolves the card once the lane runs", { tags: ["FACTORY-015"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  // The group lets its lanes share the workspace checkout, so the launch cuts no worktree.
  await hui.api("POST", "/__hui/session-groups", {
    name: "Factory suggestion",
    cwd: hui.workspace,
    factory: { cwd: hui.workspace, worktree: false },
  });
  const session = await hui.createSession({ title: "Suggested lane", group: "Factory suggestion" });
  await hui.open(`/sessions/${session.id}`);
  await hui.prompt(session, suggest(SUGGESTION));
  await expect(card(screen)).toBeVisible();

  // Opening the row and its Factory start prefills the modal from the card and leaves the card pending.
  await card(screen).getByText("Suggested task").tap();
  await card(screen).getByTestId("suggestion-start-factory").tap();
  const dialog = screen.getByTestId("factory-new-lane-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Prompt")).toHaveValue(new RegExp(`# ${SUGGESTION.title}`, "u"));
  await expect(dialog.getByLabel("Prompt")).toHaveValue(new RegExp(SUGGESTION.fix, "u"));

  // Closing the modal starts nothing, so the card is still there for the operator to try again.
  await dialog.getByLabel("Close modal").tap();
  await expect(dialog).toHaveCount(0);
  await expect(card(screen)).toBeVisible();
  await expect(screen.getByLabel("1 suggested task")).toBeVisible();

  // Starting the lane resolves the card the same way a started suggestion does.
  await card(screen).getByTestId("suggestion-start-factory").tap();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("factory-new-lane-submit").tap();
  await expect(dialog).toHaveCount(0);
  await expect(card(screen)).toHaveCount(0);
  await expect(screen.getByLabel("1 suggested task")).toHaveCount(0);
  await expect(screen.getByLabel("0 suggested tasks")).toHaveCount(0);
  const lanes = await hui.api<{ lanes: { title: string }[] }>("GET", "/__hui/factory/lanes");
  expect(lanes.lanes.some((lane) => lane.title === SUGGESTION.title)).toBe(true);
});
