/** Live Agent & Bot Tree, Run Time Split, Trace Waterfall and Living Context Map (WORK-088): verifies the Activity
 * Work pane view (Tree, Trace, Context and Time tabs with branch folding), Dashboard's Tree tab, and the Bot panel's
 * Inspector view on web and phone. */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { showBotPanel } from "../bot/bot-panel.ts";
import { openWork } from "./work-views.ts";

test("inspects live agent and bot trees, turn traces and context maps across Work pane, Dashboard and Bots", { tags: ["WORK-088"] }, async ({ screen, hui }) => {
  const repository = await hui.repository();
  const title = "Inspect activity";
  const session = await hui.createSession({ title, cwd: repository.path });
  const child = await hui.createSubagent(session);

  await hui.open(`/sessions/${session.id}`);
  await hui.prompt(session, "Hello inspector");
  await expect(screen.getByText(/Hello inspector/u).first()).toBeVisible({ timeout: 30_000 });

  await openWork(screen, "Activity");
  const pane = screen.getByLabel("Work pane");
  const tabs = pane.getByRole("tablist", "Activity views");
  await expect(tabs).toBeVisible();
  await expect(pane.getByTestId("activity-tree-summary")).toBeVisible();
  await expect(pane.getByTestId("agent-tree")).toBeVisible();
  await expect(pane.getByText(child.title)).toBeVisible();

  await pane.getByRole("button", `Collapse ${title}`).tap();
  await expect(pane.getByTestId("agent-tree-rollup")).toBeVisible();
  await expect(pane.getByText(child.title)).toBeHidden();
  await pane.getByRole("button", `Expand ${title}`).tap();
  await expect(pane.getByText(child.title)).toBeVisible();

  await tabs.getByRole("tab", /^Trace/u).tap();
  await expect(pane.getByTestId("activity-trace")).toBeVisible();
  await expect(pane.getByTestId("activity-trace-span").first()).toBeVisible();
  await expect(pane.getByTestId("activity-trace-detail")).toBeVisible();

  await tabs.getByRole("tab", /^Context/u).tap();
  await expect(pane.getByTestId("activity-context")).toBeVisible();
  await expect(pane.getByTestId("activity-context-summary")).toBeVisible();

  const timeSplit = await hui.intercept("GET", /\/__hui\/sessions\/[^/]+\/time-split/u);
  await tabs.getByRole("tab", /^Time/u).tap();
  await timeSplit.arrived();
  await timeSplit.answer(JSON.stringify({ workingMs: 25_100_000, toolMs: 6_500_000, waitingMs: 10_410_000, idleMs: 3_390_000 }));
  await expect(pane.getByTestId("activity-time")).toBeVisible();
  await expect(pane.getByTestId("agent-time-split")).toContainText("Time split");

  // Dashboard Tree tab renders the live agent & bot forest.
  await hui.open("/dashboard");
  const dashTabs = screen.getByRole("tablist", "Dashboard views");
  await dashTabs.getByRole("tab", "Tree").tap();
  await expect(screen.getByTestId("dashboard-tree")).toBeVisible();
  await expect(screen.getByTestId("dashboard-tree-summary")).toBeVisible();
  await expect(screen.getByTestId("dashboard-tree").getByText(title)).toBeVisible();

  // Bot side panel exposes the same Activity Inspector for bots.
  const bot = (await hui.api<{ bot: { id: string; name: string } }>("POST", "/__hui/bots", {
    name: "Inspector Bot",
    title: "QA",
    soul: "# Who I am\nA fixture bot.\n",
  })).bot;
  await hui.open(`/bots/${bot.id}`);
  const panel = await showBotPanel(screen, bot.name);
  await panel.getByRole("button", /^Inspector/u).tap();
  await expect(panel.getByRole("tablist", "Activity views")).toBeVisible();
  await expect(panel.getByTestId("agent-tree")).toBeVisible();
});
