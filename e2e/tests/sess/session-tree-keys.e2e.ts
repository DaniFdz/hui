/** The sidebar's session list is one tree with one tab stop: the arrow keys walk the rows in the order the list draws
 * them, Home and End go to the ends, ArrowRight opens a folded branch and ArrowLeft folds it, and Enter opens the focused
 * session. A folded branch keeps its children out of the tree, so the arrows only ever reach rows a person can see
 * (SESS-083). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("the sidebar session tree moves with the arrow keys, folds from the keyboard and opens the focused row with Enter", { tags: ["SESS-083"], platforms: ["web"] }, async ({ screen, hui }) => {
  const parent = await hui.createSession({ title: "Keys parent" });
  const child = await hui.createSubagent(parent);
  await hui.api("PATCH", `/__hui/sessions/${child.id}`, { title: "Keys child" });
  await hui.createSession({ title: "Keys sibling" });
  await hui.open(`/sessions/${parent.id}`);

  const item = (title: string) => screen.getByRole("treeitem", { name: new RegExp(`^${title}, status `, "u") });
  const rows = screen.getByRole("treeitem");
  const heading = screen.getByTestId("session-title", { visible: true });
  const press = async (key: string) => { await hui.keyboard.down(key); await hui.keyboard.up(key); };

  // The boot screen's progress bar goes away once the app has drawn itself; a press before that lands on the boot page.
  await expect(screen.getByRole("progressbar")).toBeHidden();
  await expect(screen.getByPlaceholder("Send a message…")).toBeVisible();
  await expect(heading).toBeVisible();

  // The tree is the library's, and the open session's row is its one tab stop.
  await expect(item("Keys parent")).toBeVisible();
  await expect(item("Keys parent")).toHaveAttribute("aria-current", "page");
  await expect(item("Keys parent")).toHaveAttribute("tabindex", "0");
  await expect(item("Keys sibling")).toHaveAttribute("tabindex", "-1");
  await expect(rows).toHaveCount(2);

  // Home and End walk to the ends of the list in the order it is drawn, and the arrows step between neighbours.
  await item("Keys parent").focus();
  await expect(item("Keys parent")).toBeFocused();
  await press("Home");
  await expect(rows.first()).toBeFocused();
  await press("End");
  await expect(rows.nth(1)).toBeFocused();
  await press("ArrowUp");
  await expect(rows.first()).toBeFocused();
  await press("ArrowDown");
  await expect(rows.nth(1)).toBeFocused();

  // ArrowRight opens the branch; its child joins the tree directly below it and Enter opens the focused session.
  await item("Keys parent").focus();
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
