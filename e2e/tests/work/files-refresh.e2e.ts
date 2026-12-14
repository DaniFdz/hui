/** The Files view follows the disk without a reload: an open folder and a clean open file show what is there now when
 * the agent's turn ends, when the view is shown again and on Refresh (WORK-047). */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { backToChat, openWork, reopenWork, showFiles } from "./work-views.ts";

/** The activity trail a turn's stretch folds into: today's wording, or the count wording an older iOS build shows. */
const trail = /^(?:Work(?:ing|ed) for .*|Us(?:ing|ed) \d+ tools?(?: · .*)?|Reasoning|Thinking…)$/u;

/** A tool call the fixture provider runs for real, the way the model would ask HUI to. */
const calls = (list: { name: string; input: Record<string, unknown> }[]) => `E2E_CALL:${Buffer.from(JSON.stringify(list)).toString("base64url")}`;

test("an open folder and a clean open file show the disk's current contents when the agent's turn ends, when the view is shown again and on Refresh", { tags: ["WORK-047"], platforms: ["web"] }, async ({ screen, hui }) => {
  const repository = await hui.repository();
  const notes = join(repository.path, "notes.txt");
  await writeFile(notes, "alpha\n");
  await mkdir(join(repository.path, "docs"));
  await writeFile(join(repository.path, "docs", "a.md"), "# A\n");
  const session = await hui.createSession({ title: "Changed files", cwd: repository.path });
  const navigator = screen.getByRole("complementary", "Files navigator");
  const editor = screen.getByLabel(/Contents of .*notes\.txt/u);
  const pane = screen.getByLabel("Work pane");

  await hui.open(`/sessions/${session.id}`);
  await openWork(screen, "Files");
  await showFiles(screen);
  await navigator.getByRole("button", "docs").tap();
  await expect(navigator.getByRole("button", "a.md")).toBeVisible();
  await navigator.getByRole("button", "notes.txt").tap();
  await expect(editor).toHaveText(/alpha/u);

  // A turn that writes the file and adds one to the open folder brings both without a reload.
  await hui.prompt(session, calls([
    { name: "write", input: { path: notes, content: "beta\n" } },
    { name: "write", input: { path: join(repository.path, "docs", "added.md"), content: "# Added\n" } },
  ]));
  // A phone shows the Work destination instead of the chat, so the reply is read from the chat and the view is then
  // shown again from the chooser; a wide split shows both and neither step moves.
  await backToChat(screen);
  await expect(screen.getByTestId("transcript").getByText(trail)).toBeVisible();
  await reopenWork(screen, "notes.txt");
  await expect(editor).toHaveText(/beta/u);
  await expect(navigator.getByRole("button", "added.md")).toBeVisible();

  // Refresh reads the disk again, the open folder included.
  await writeFile(notes, "gamma\n");
  await writeFile(join(repository.path, "docs", "extra.md"), "# Extra\n");
  await screen.getByRole("button", "Refresh").tap();
  await expect(editor).toHaveText(/gamma/u);
  await expect(navigator.getByRole("button", "extra.md")).toBeVisible();

  // So does showing the view again after another tab had the pane.
  await writeFile(notes, "delta\n");
  await openWork(screen, "Diff");
  await expect(pane.getByRole("tab", "Diff")).toHaveAttribute("aria-selected", "true");
  await pane.getByRole("tab", "notes.txt").tap();
  await expect(editor).toHaveText(/delta/u);
});
