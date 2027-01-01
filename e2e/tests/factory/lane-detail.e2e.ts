/** The reworked Task View: minimal header, Task Decisions (the questionnaire-backed Decisions card in its single
 * mode), non-wrapping Agent Loop (horizontal scroll on desktop, vertical scroll on phone), step-linked Artifacts with
 * HUI rich viewer, and inline Leader Prompt (FACTORY-004). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { factoryLane } from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

async function openLane(hui: Hui): Promise<void> {
  await hui.open("/factory?lane=lane-e2e");
}

/** The Artifacts section of the Task View, by its test id: the tiles and their verdict badges sit inside it. */
const ARTIFACTS = "[data-testid='factory-lane-artifacts']";

test("the Task View renders minimal header, Task Decisions, Agent Loop, step-linked Artifacts, and inline Leader Prompt", { tags: ["FACTORY-004"], platforms: ["web"] }, async ({ app, screen, hui }) => {
  await enableFactory(hui);
  await openLane(hui);

  const detail = screen.getByTestId("factory-lane-detail");
  await expect(detail).toContainText("Ship the inbox");
  await expect(detail).toContainText("E2E Factory");
  await expect(detail).toContainText("factory/ship-the-inbox");

  // Task Decisions uses the Decisions card in single mode when open decisions exist: no stepper, same brief.
  await expect(screen.getByTestId("factory-task-decisions")).toBeVisible();
  await expect(screen.getByTestId("factory-decision-brief")).toContainText("Take B");
  await expect(screen.getByTestId("question-card")).toBeVisible();
  await expect(screen.getByTestId("factory-decision-stepper")).toHaveCount(0);

  // Agent Loop state machine renders nodes, labelled hand-off transitions, counted loop-back arcs + artifacts below.
  const loop = screen.getByTestId("factory-agent-loop");
  await expect(loop).toBeVisible();
  await expect(loop.getByTestId("factory-al-step")).toHaveCount(6);
  const handOffs = loop.getByTestId("factory-al-edge");
  await expect(handOffs).toHaveCount(5);
  await expect(handOffs.first()).toContainText("plan ready");
  await expect(handOffs.first()).toContainText("1×");
  const loopPills = loop.getByTestId("factory-al-loop-pill");
  await expect(loopPills.first()).toBeVisible();
  await expect(loopPills).toHaveCount(2);
  const selfRetry = loopPills.filter({ hasText: "retried" });
  await expect(selfRetry).toBeVisible();
  await expect(selfRetry).toContainText("1×");
  await expect(selfRetry).toHaveAttribute("aria-label", "retried: Verify back to Verify, 1 time");

  // A step's `% ctx` is the context its own attempt reported, never the attempt's token spend over a default window:
  // the implement card reads 22% of its model's 200,000-token window and its popover the rows its runtime estimated,
  // while the plan card, whose attempt reported no context, draws no `% ctx` badge at all.
  const steps = loop.getByTestId("factory-al-step");
  const badge = loop.getByTestId("factory-al-ctx-badge");
  await expect(badge).toHaveCount(1);
  await expect(steps.nth(1)).toContainText("22% ctx");
  await expect(steps.nth(0)).not.toContainText("% ctx");
  await badge.hover();
  const contextPopover = screen.getByTestId("factory-al-context-popover");
  await expect(contextPopover).toBeVisible();
  await expect(contextPopover).toContainText("Context window");
  await expect(contextPopover).toContainText("22% · 43K / 200K");
  await expect(contextPopover).toContainText("System prompt");
  await expect(contextPopover).toContainText("Tool outputs");
  await expect(contextPopover).toContainText("Conversation");
  await expect(contextPopover).not.toContainText("Files & outputs");
  // The popover labels the attempt's spend as processed tokens and draws the split its session reported.
  const stepTokens = screen.getByTestId("factory-al-token-breakdown");
  await expect(stepTokens).toContainText("101K processed · 91% cached");
  await expect(stepTokens).toContainText("Fresh input");
  await expect(stepTokens).toContainText("5K");
  await expect(stepTokens).toContainText("Cache read");
  await expect(stepTokens).toContainText("92K");
  await expect(stepTokens).toContainText("Output");
  await expect(stepTokens).toContainText("2.5K");
  await expect(stepTokens).toContainText("Cache write");
  await expect(stepTokens).toContainText("1.5K");
  // The open popover is the visual proof the PR's evidence artifact carries.
  await app.screenshot("factory-al-context-popover");

  // The header total reads processed tokens, and its cost popover splits the lane's processed total the same way.
  await expect(loop).toContainText("225K processed");
  const totalCost = loop.getByTestId("factory-al-total-cost");
  await totalCost.hover();
  const laneTokens = screen.getByTestId("factory-al-total-token-breakdown");
  await expect(laneTokens).toBeVisible();
  await expect(laneTokens).toContainText("225K processed · 89% cached");
  await expect(laneTokens).toContainText("Fresh input");
  await expect(laneTokens).toContainText("13.5K");
  await expect(laneTokens).toContainText("Cache read");
  await expect(laneTokens).toContainText("201K");
  await expect(laneTokens).toContainText("Output");
  await expect(laneTokens).toContainText("7.5K");
  await expect(laneTokens).toContainText("Cache write");
  await expect(laneTokens).toContainText("3.5K");
  await screen.getByTestId("factory-lane-detail").hover();

  // Selecting a transition opens its hand-off card: what passed, how often it was taken and the recorded reasons.
  await handOffs.first().tap();
  const transitionDetail = screen.getByTestId("factory-al-transition-detail");
  await expect(transitionDetail).toBeVisible();
  await expect(transitionDetail).toContainText("Plan → Impl");
  await expect(transitionDetail).toContainText("plan ready");
  await expect(transitionDetail).toContainText("What passed");
  await expect(transitionDetail).toContainText("Wrote the spec");
  await expect(transitionDetail).toContainText("taken 1×");

  // Clicking a node opens a full inspector: stage config, decision, Leader verdicts, its attempts and state.yaml
  // manifest (checks, findings, memory notes), its hand-offs and its artifacts.
  await loop.getByTestId("factory-al-step").nth(2).tap();
  const stepDetail = screen.getByTestId("factory-al-step-detail");
  await expect(stepDetail).toBeVisible();
  await expect(stepDetail).toContainText("factory-verify");
  await expect(stepDetail).toContainText("Verifier");
  await expect(stepDetail).toContainText("2 / 3 used");
  await expect(screen.getByTestId("factory-al-step-decision")).toContainText("Both candidates pass");
  await expect(screen.getByTestId("factory-al-step-verdicts")).toContainText("Two checks red: the retry test and the reader swap.");
  const manifest = screen.getByTestId("factory-al-attempt-manifest").first();
  await expect(manifest).toBeVisible();
  await expect(manifest).toContainText("Two checks red in the verify suite.");
  await expect(manifest).toContainText("npm test -- src/store.test.ts");
  await expect(manifest).toContainText("Retry test fails after the store swap");
  await expect(manifest).toContainText("Reader order changed with the store swap.");
  await expect(screen.getByTestId("factory-al-step-handoffs")).toContainText("checks failed");
  await expect(screen.getByTestId("factory-al-step-artifacts")).toBeVisible();
  // Clicking an artifact inside the node inspector opens HUI's rich artifact viewer below.
  await screen.getByTestId("factory-al-step-artifacts").getByRole("button", { name: "Verify report" }).tap();
  const viewer = screen.getByTestId("factory-al-artifact-viewer");
  await expect(viewer).toBeVisible();
  await expect(viewer).toContainText("Verify report");
  await viewer.getByRole("button", { name: "Close" }).tap();
  await expect(viewer).toBeHidden();

  const artifacts = screen.getByTestId("factory-lane-artifacts");
  await expect(artifacts).toBeVisible();

  // An artifact's badge reads its verdict, not a keyword in its prose: the verify report names `@ts-expect-error` in a
  // green log and still badges Pass, and no tile in the section is badged Fail.
  await expect.poll(() => hui.contentOf(`${ARTIFACTS} [data-artifact-id='art-report'] .factory-al__tile-badge`)).toBe("Pass");
  const badges = await hui.measure(`${ARTIFACTS} .factory-al__tile-badge`);
  expect(badges.length).toBeGreaterThan(0);
  expect(badges.map((badge) => badge.text)).not.toContain("Fail");

  await artifacts.getByTestId("factory-al-artifact-tile").first().tap();
  await expect(screen.getByTestId("factory-al-artifact-viewer")).toBeVisible();

  // Inline Leader Prompt sends steer to the lane leader.
  await expect(screen.getByLabel("Prompt lane leader")).toBeVisible();
  const steer = await hui.intercept("POST", /\/__hui\/factory\/lanes\/lane-e2e\/steer$/u);
  const promptField = screen.getByLabel("Prompt the lane leader");
  await promptField.fill("Focus on the retry test first.");
  await screen.getByTestId("factory-leader-prompt-send").tap();
  await steer.arrived();
  await steer.answer(JSON.stringify({ lane: factoryLane(), queued: false }));
});

test("a refused leader message keeps the typed text, and one to a busy leader says it is queued", { tags: ["FACTORY-004"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await openLane(hui);
  const promptField = screen.getByLabel("Prompt the lane leader");
  await expect(promptField).toBeVisible();
  await promptField.fill("Focus on the retry test first.");

  // The leader cannot take the message right now: the gateway answers a conflict, the box keeps the text and the one
  // action message says why.
  const refused = await hui.intercept("POST", /\/__hui\/factory\/lanes\/lane-e2e\/steer$/u);
  await screen.getByTestId("factory-leader-prompt-send").tap();
  await refused.arrived();
  await refused.reject(409, "The lane's leader conversation is busy with another message.");
  await expect(screen.getByTestId("factory-action-error")).toContainText("The lane's leader conversation is busy with another message.");
  await expect(promptField).toHaveValue("Focus on the retry test first.");

  // The leader is mid-turn: the gateway queues the message behind its run, the box empties and the notice says when
  // the text reaches the leader.
  const queued = await hui.intercept("POST", /\/__hui\/factory\/lanes\/lane-e2e\/steer$/u);
  await screen.getByTestId("factory-leader-prompt-send").tap();
  await queued.arrived();
  await queued.answer(JSON.stringify({ lane: factoryLane(), queued: true }));
  await expect(screen.getByTestId("factory-action-notice")).toContainText("Message queued. It reaches the leader when its turn ends.");
  await expect(promptField).toHaveValue("");
});

test("the Task View stacks Agent Loop vertically on a phone without sideways page overflow", { tags: ["FACTORY-004"], platforms: ["web"] }, async ({ app, screen, hui }) => {
  await enableFactory(hui);
  await hui.phoneScreen();
  await openLane(hui);
  expect(await hui.overflowsSideways()).toBe(false);
  const loop = screen.getByTestId("factory-agent-loop");
  await expect(loop).toHaveAttribute("data-orientation", "vertical");
  await expect(loop.getByTestId("factory-al-edge").first()).toBeVisible();
  await expect(loop.getByTestId("factory-al-loop-pill").first()).toBeVisible();
  await expect(loop.getByTestId("factory-al-loop-pill").filter({ hasText: "retried" })).toBeVisible();
  // Only the attempt that reported its context carries a `% ctx` badge on the phone layout too.
  await expect(loop.getByTestId("factory-al-ctx-badge")).toHaveCount(1);
  await hui.scrollTo(screen.getByTestId("factory-lane-detail"), loop);
  await app.screenshot("factory-task-view-phone");
  await screen.getByTestId("factory-lane-back").tap();
  await expect(screen.getByTestId("factory-control-room")).toBeVisible();
  expect(await hui.url()).toMatch(/\/factory$/u);
});
