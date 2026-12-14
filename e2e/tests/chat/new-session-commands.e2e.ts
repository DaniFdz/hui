/** New Session runs the two HUI commands that need no conversation: /reload re-reads PI's resources without starting
 * anything, and /goal <objective> starts the session on that goal; the commands that act on a conversation are refused
 * there (CHAT-042, CHAT-073). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

type Listed = { groups: { sessions: { id: string; title: string; goal?: { objective: string } }[] }[] };

test("New Session reloads PI's resources and starts a session on a goal, and refuses the commands a conversation owns", { tags: ["CHAT-042", "CHAT-073"], platforms: ["web"] }, async ({ screen, hui }) => {
  const folder = screen.getByPlaceholder("~/");
  const prompt = screen.getByPlaceholder("What should this session work on?");
  const start = screen.getByRole("button", "Start session");
  const sessions = async () => (await hui.api<Listed>("GET", "/__hui/sessions")).groups.flatMap((group) => group.sessions);
  const known = (await sessions()).length;

  await hui.open("/");
  await folder.fill(hui.workspace);
  await prompt.fill("/");
  const menu = screen.getByLabel("Commands and paths");
  await expect(menu.getByText("/reload", { exact: true })).toBeVisible();
  await expect(menu.getByText("/goal", { exact: true })).toBeVisible();
  await expect(menu.getByText("/compact", { exact: true })).toBeHidden();

  // /reload re-reads the folder's PI setup and starts nothing.
  const before = await hui.providerRequests();
  await prompt.fill("/reload");
  await start.tap();
  await expect(screen.getByText("Reloaded extensions, skills, prompts and context files.")).toBeVisible();
  expect(await sessions()).toHaveLength(known);
  expect(await hui.providerRequests()).toBe(before);

  // A command that acts on a conversation is refused rather than sent to the model as a first prompt.
  await prompt.fill("/clear");
  await start.tap();
  await expect(screen.getByText("Start the session to use /clear: it acts on a conversation.")).toBeVisible();
  expect(await sessions()).toHaveLength(known);
  expect(await hui.providerRequests()).toBe(before);

  // /goal starts the session on that goal: the objective is its first turn, sent once, and the header pursues it.
  const objective = "E2E_REPLAY ship the release notes once the checks pass";
  await prompt.fill(`/goal ${objective}`);
  await start.tap();
  const transcript = screen.getByTestId("transcript");
  await expect(transcript.getByText(objective)).toHaveCount(1);
  await expect(transcript.getByText(objective)).toBeVisible();
  await expect(screen.getByText("Goal set. The agent keeps working until it is achieved or you pause it.")).toBeVisible();
  await expect(screen.getByTestId("run-status-trigger")).toHaveAccessibleName(/goal pursuing/u);
  const listed = await sessions();
  expect(listed).toHaveLength(known + 1);
  expect(listed.find((session) => session.goal)?.goal?.objective).toBe(objective);
  await hui.provider.release();
});
