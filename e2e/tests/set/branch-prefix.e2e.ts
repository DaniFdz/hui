/** The Worktrees page saves a default branch prefix, adds a missing trailing slash, keeps it across a reload, and its
 * search and scope filter with no match reads No matching worktrees with Clear filters back to the inventory (SET-032). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("the Worktrees page saves a default branch prefix with its trailing slash", { tags: ["SET-032"], platforms: ["web"] }, async ({ screen, hui }) => {
  const page = screen.getByTestId("settings-page");
  const field = page.getByLabel("Workspace branch prefix");

  await hui.open("/settings/worktrees");
  await expect(field).toHaveValue("feature/");
  await field.fill("hui-e2e");
  await field.press("Enter");
  await expect(field).toHaveValue("hui-e2e/");
  expect((await hui.api<{ branchPrefix: string }>("GET", "/__hui/settings")).branchPrefix).toBe("hui-e2e/");

  await hui.reload();
  await expect(field).toHaveValue("hui-e2e/");
});

test("the Worktrees page's filter with no match reads No matching worktrees and Clear filters returns to the inventory", { tags: ["SET-032"], platforms: ["web"] }, async ({ screen, hui }) => {
  const page = screen.getByTestId("settings-page");
  const search = page.getByLabel("Filter worktrees");
  const clear = page.getByRole("button", "Clear filters");
  const scope = page.getByRole("group", { name: "Worktree scope" });
  const row = page.getByRole("button", { name: /^Copy path of /u });

  await hui.open("/settings/worktrees");
  await expect(search).toBeVisible();
  // The inventory settles on its rows, or on the first-run empty state when it holds none.
  await expect(row.first().or(page.getByText("No worktrees yet"))).toBeVisible();
  const rows = await row.count();

  // A scope filter and a query no worktree matches leave the table with no row, and offer one press back.
  await scope.getByRole("button", "Merged").tap();
  await expect(scope.getByRole("button", "Merged")).toHaveAttribute("aria-pressed", "true");
  await search.fill("no-such-worktree-branch");
  await expect(page.getByText("No matching worktrees")).toBeVisible();
  await expect(clear).toBeVisible();
  await clear.tap();

  // One press empties the search and returns the scope to All: the inventory it started with is back.
  await expect(search).toHaveValue("");
  await expect(scope.getByRole("button", "All")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("No matching worktrees")).toBeHidden();
  await expect(clear).toBeHidden();
  // The rows it held are listed again; an empty inventory shows No worktrees yet and no button to press.
  if (rows === 0) await expect(page.getByText("No worktrees yet")).toBeVisible();
  else await expect(row).toHaveCount(rows);
});
