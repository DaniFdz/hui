/** The sidebar's session list is one tree with one tab stop: a press moves the tree's focus to the row, the arrow keys
 * walk the visible rows, ArrowRight opens a folded branch and ArrowLeft folds it, and Enter opens the focused session
 * (SESS-083). A folded branch keeps its children out of the tree, so the arrows only ever reach rows a person can see. */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("the sidebar session tree moves with the arrow keys, folds from the keyboard and opens the focused row with Enter", { tags: ["SESS-083"], platforms: ["web"] }, async ({ screen, hui }) => {
  const parent = await hui.createSession({ title: "Keys parent" });
  const child = await hui.createSubagent(parent);
  await hui.api("PATCH", `/__hui/sessions/${child.id}`, { title: "Keys child" });
  await hui.createSession({ title: "Keys sibling" });
  await hui.open(`/sessions/${parent.id}`);

  const item = (title: string) => screen.getByRole("treeitem", { name: new RegExp(`^${title}, status `, "u") });
  const link = (title: string) => screen.getByRole("link", { name: new RegExp(`^${title}, status `, "u") });
  const heading = screen.getByTestId("session-title", { visible: true });
  const press = async (key: string) => { await hui.keyboard.down(key); await hui.keyboard.up(key); };

  // The tree is the library's, and the open session's row is its one tab stop.
  await expect(item("Keys parent")).toBeVisible();
  await expect(item("Keys parent")).toHaveAttribute("aria-current", "page");
  await expect(item("Keys parent")).toHaveAttribute("tabindex", "0");
  await expect(item("Keys sibling")).toHaveAttribute("tabindex", "-1");

  // A press on a row moves the tree's focus to that row instead of dropping it to the page.
  await link("Keys parent").tap();
  await expect(item("Keys parent")).toBeFocused();

  // The folded child is not a row the arrows reach: they walk the rows on screen.
  await press("ArrowDown");
  await expect(item("Keys sibling")).toBeFocused();
  await press("ArrowUp");
  await expect(item("Keys parent")).toBeFocused();
  await press("Home");
  await expect(item("Keys parent")).toBeFocused();
  await press("End");
  await expect(item("Keys sibling")).toBeFocused();
  await press("Home");

  // ArrowRight opens the branch and the child joins the tree below it; Enter opens the focused session.
  await press("ArrowRight");
  await expect(item("Keys parent")).toHaveAttribute("aria-expanded", "true");
  await expect(item("Keys child")).toBeVisible();
  await press("ArrowDown");
  await expect(item("Keys child")).toBeFocused();
  await press("Enter");
  await expect(heading).toHaveText("Keys child");

  // ArrowLeft folds the branch again and the folded child leaves the arrows' reach.
  await press("ArrowUp");
  await expect(item("Keys parent")).toBeFocused();
  await press("ArrowLeft");
  await expect(item("Keys parent")).toHaveAttribute("aria-expanded", "false");
  await expect(item("Keys child")).toBeHidden();
});
