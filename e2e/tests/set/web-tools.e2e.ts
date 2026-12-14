/** Settings → Tool catalog lists HUI's own web search and web fetch tools beside the other shipped tools (SET-110). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

type Tool = { name: string; source: string; description: string; defaultEnabled: boolean };
type Tools = { tools: Tool[] };

test("The Tool catalog lists HUI's web search and web fetch tools", { tags: ["SET-110"], platforms: ["web"] }, async ({ screen, hui }) => {
  const catalog = await hui.api<Tools>("GET", "/__hui/tools");
  const webTools = catalog.tools.filter((tool) => tool.name === "web_search" || tool.name === "web_fetch");
  expect(webTools.map((tool) => tool.name).sort()).toEqual(["web_fetch", "web_search"]);
  expect([...new Set(webTools.map((tool) => tool.source))]).toEqual(["HUI"]);
  expect(webTools.filter((tool) => tool.defaultEnabled)).toHaveLength(2);

  await hui.open("/settings/tool-catalog");
  // The shipped-tool total counts both tools with the rest of what HUI and PI ship.
  await expect(screen.getByText(`Shipped tools · ${catalog.tools.length}`, { exact: true })).toBeVisible();

  const filter = screen.getByLabel("Search tools");
  for (const tool of webTools) {
    const other = webTools.find((candidate) => candidate.name !== tool.name)!;
    // One row of its own under HUI: its name, its own description and the tag saying sessions get it by default.
    await filter.fill(tool.name);
    await expect(screen.getByText(tool.name, { exact: true, visible: true })).toBeVisible();
    await expect(screen.getByText(tool.description.slice(0, 48), { exact: false, visible: true })).toBeVisible();
    await expect(screen.getByText(`${tool.source} · ${tool.defaultEnabled ? "Default" : "Optional"}`, { exact: true, visible: true })).toBeVisible();
    // The row the search does not match is hidden by it, not left beside the match.
    await expect(screen.getByText(other.name, { exact: true })).toBeHidden();
  }

  // Clearing the field draws both rows again.
  await filter.clear();
  for (const tool of webTools) await expect(screen.getByText(tool.name, { exact: true, visible: true })).toBeVisible();

  // Neither tool has a setting of its own: the Tools page offers no switch that turns it off.
  await hui.open("/settings/tools");
  await expect(screen.getByText("web_search", { exact: false })).toHaveCount(0);
  await expect(screen.getByText("web_fetch", { exact: false })).toHaveCount(0);
});
