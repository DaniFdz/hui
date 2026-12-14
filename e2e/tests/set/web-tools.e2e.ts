/** Settings → Tool catalog lists HUI's own web search and web fetch tools beside the other shipped tools (SET-109). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

type Tool = { name: string; source: string; defaultEnabled: boolean };
type Tools = { tools: Tool[] };

test("The Tool catalog lists HUI's web search and web fetch tools", { tags: ["SET-109"], platforms: ["web"] }, async ({ screen, hui }) => {
  const catalog = await hui.api<Tools>("GET", "/__hui/tools");
  const webTools = catalog.tools.filter((tool) => tool.name === "web_search" || tool.name === "web_fetch");
  expect(webTools.map((tool) => tool.name).sort()).toEqual(["web_fetch", "web_search"]);
  expect([...new Set(webTools.map((tool) => tool.source))]).toEqual(["HUI"]);

  await hui.open("/settings/tool-catalog");
  // The catalog draws a shipped tool as a row with its source and whether sessions get it by default.
  const [first] = webTools;
  await expect(screen.getByText(`${first!.source} · ${first!.defaultEnabled ? "Default" : "Optional"}`, { exact: true }).first()).toBeVisible();

  const filter = screen.getByLabel("Search tools");
  for (const tool of webTools) {
    await filter.fill(tool.name);
    await expect(screen.getByText(tool.name, { exact: true })).toBeVisible();
  }
});
