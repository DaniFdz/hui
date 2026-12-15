/** Live Agent & Bot Tree, Run Time Split, Trace Waterfall and Living Context Map (WORK-088): verifies the Activity
 * Work pane view (Tree, Trace, Context and Time tabs with branch folding), a long Trace scrolling inside the view to
 * its last span, Dashboard's Tree tab, and the Bot panel's Inspector view on web and phone. */
import { join } from "node:path";
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { showBotPanel } from "../bot/bot-panel.ts";
import { openWork } from "./work-views.ts";

/** Tool calls the fixture provider asks HUI to run in one answer, the way the model would. */
const calls = (list: { name: string; input: Record<string, unknown> }[]) => `E2E_CALL:${Buffer.from(JSON.stringify(list)).toString("base64url")}`;

/** More read calls in one turn than the Trace draws rows for inside the pane, so its list runs off the view even on a
 * tall viewport (~1200+ CSS px of pane height); the fixture read calls are fast. */
const reads = 40;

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

  // A turn with more tool calls than fit the pane: the Trace list scrolls inside the Activity view to its last span,
  // at a desktop's width and on a phone's. The pane stays open while the prompt goes through the API.
  await tabs.getByRole("tab", /^Trace/u).tap();
  await expect(pane.getByTestId("activity-trace")).toBeVisible();
  const keep = join(repository.path, "sub", "keep.txt");
  await hui.prompt(session, calls(Array.from({ length: reads }, () => ({ name: "read", input: { path: keep } }))));
  const spans = pane.getByTestId("activity-trace-span");
  await expect.poll(async () => {
    const labels = await spans.allTextContents();
    return labels.length >= reads + 1 && labels.at(-1)?.includes("Assistant reply") === true;
  }, { timeout: 30_000, message: "the turn's reads and its reply are drawn as Trace spans" }).toBe(true);
  // The Activity view's own box holds the list before anything scrolls, with the last span below that box, so
  // reaching it proves the view scrolls its content rather than letting the pane clip it.
  const lastSpan = spans.last();
  const view = pane.getByTestId("agent-activity-view");
  const [spanBox, viewBox] = [await lastSpan.boundingBox(), await view.boundingBox()];
  expect(spanBox, "the last Trace span has a layout box").not.toBeNull();
  expect(viewBox, "the Activity view has a layout box").not.toBeNull();
  if (!spanBox || !viewBox) throw new Error("unreachable: boxes asserted non-null above");
  expect(spanBox.y, "the last span sits below the Activity view's box until the view scrolls").toBeGreaterThan(viewBox.y + viewBox.height);
  await expect.poll(() => hui.reachable(lastSpan), {
    message: "the last Trace span scrolls into reach inside the Activity view",
  }).toBe(true);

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
