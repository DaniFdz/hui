/** The Diff view opens on the changes a conversation has: an uncommitted file, else the previous branch (WORK-063). */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { openWork } from "./work-views.ts";

test("the Diff view lists an uncommitted file, and opens on the previous branch when the tree is clean", { tags: ["WORK-063"], platforms: ["web"] }, async ({ screen, hui }) => {
  const repository = await hui.repository();
  await writeFile(join(repository.path, "change.txt"), "changed\n");
  const session = await hui.createSession({ title: "Diff review", cwd: repository.path });

  await hui.open(`/sessions/${session.id}`);
  await openWork(screen, "Diff");
  // The Work pane can hold a second, undrawn Diff view, and the row's hover tooltip portals the same path, so the file
  // is read as its own row: a role query skips the undrawn copy, and the tooltip is not a button.
  await expect(screen.getByRole("button", { name: /^Added change\.txt(?:\s|$)/u })).toBeVisible();

  // Nothing is uncommitted in a fresh checkout, so the view opens on the previous branch instead.
  const clean = await hui.repository();
  const committed = await hui.createSession({ title: "Diff on a clean tree", cwd: clean.path });
  await hui.open(`/sessions/${committed.id}`);
  await openWork(screen, "Diff");
  await expect(hui.picker(screen, { prefix: "Compare:" })).toHaveAttribute("aria-label", "Compare: Against the previous branch");
  // A second, undrawn copy of this view can draw this summary too, so the read is the drawn one.
  await expect(screen.getByText(/merge base with main/u, { visible: true })).toBeVisible();
});
