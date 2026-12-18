/** Filing a suggested task instead of starting it: into a new worktree on a branch named with the configured prefix
 * (AGENT-048). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { expectChatTitle } from "../sess/chat-header.ts";

const SUGGESTION = {
  title: "Replace the native terminal switcher select",
  problem: "The terminal pane header in `src/components/terminal-pane.ts` still switches terminals with a native `<select>`.\n\nIt looks different from every other HUI picker.",
  fix: "Render the switcher with `renderPicker` from `src/views/settings-picker.ts`.",
};

const suggest = (suggestion: Record<string, unknown>) =>
  `E2E_CALL:${Buffer.from(JSON.stringify({ name: "suggest_task", input: suggestion })).toString("base64url")}`;

/** How a rendered prompt reads: Markdown code as the words it styles. */
const styled = (text: string) => text.replaceAll("`", "");

test("Start in a new worktree creates a checkout on a branch with the configured prefix, opens the row as its first turn and removes it", { tags: ["AGENT-048"], platforms: ["web"] }, async ({ screen, hui }) => {
  const row = screen.getByTestId("suggested-task").filter({ hasText: SUGGESTION.title });
  // A session swap leaves the pane it came from on screen for a moment: the open conversation is the visible one.
  const transcript = screen.getByTestId("transcript", { visible: true });
  const repo = await hui.repository();
  // The branch name comes from HUI's utility model.
  const settings = await hui.api<{ branchPrefix: string; models: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, models: { ...settings.models, utility: "hui-e2e/fixture" } });

  const session = await hui.createSession({ title: "Worktree from a suggestion", cwd: repo.path });
  await hui.open(`/sessions/${session.id}`);
  await hui.prompt(session, suggest(SUGGESTION));
  await expect(row).toBeVisible();

  // A row's actions are drawn once it is open.
  await row.getByText(SUGGESTION.title).tap();
  await row.getByRole("button", "More start options").tap();
  await screen.getByRole("menuitem", { name: "Start in a new worktree" }).tap();

  // The new conversation opens on the card's prompt, in a checkout of its own.
  await expectChatTitle(screen, SUGGESTION.title);
  await expect.poll(() => hui.url()).not.toContain(`/sessions/${session.id}`);
  // The new session's first turn is the card's prompt, rendered as its Markdown. Text matching reads one element, so
  // the problem's two paragraphs are checked one at a time.
  await expect(transcript.getByRole("heading", { name: SUGGESTION.title })).toBeVisible();
  await expect(transcript.getByRole("heading", { name: "Problem" })).toBeVisible();
  for (const paragraph of styled(SUGGESTION.problem).split("\n\n")) await expect(transcript.getByText(paragraph)).toBeVisible();
  await expect(transcript.getByRole("heading", { name: "Proposed fix" })).toBeVisible();
  await expect(transcript.getByText(styled(SUGGESTION.fix))).toBeVisible();
  await expect(transcript).not.toContainText(`# ${SUGGESTION.title}`);
  await expect(transcript).not.toContainText("## Problem");
  await expect(transcript).not.toContainText("## Proposed fix");
  const created = (await hui.api<{ groups: { sessions: { id: string; title: string; cwd: string }[] }[] }>("GET", "/__hui/sessions"))
    .groups.flatMap(({ sessions }) => sessions).find((row) => row.title === SUGGESTION.title);
  expect(created?.cwd).not.toBe(repo.path);
  const worktrees = repo.git("worktree", "list", "--porcelain");
  expect(worktrees).toContain(`worktree ${created!.cwd}`);
  const branch = /^branch refs\/heads\/(.+)$/mu.exec(worktrees)?.[1];
  expect(branch?.startsWith(settings.branchPrefix)).toBe(true);

  // The row is gone from the conversation it came from.
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByTestId("suggested-task")).toHaveCount(0);
});
