/** The Lane Detail and its Agent State Machine: one card per node, counted transitions, a keyboard-opened detail with
 * Approve and Reject, and no sideways scroll on a phone (FACTORY-004). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { factoryDecision, factoryLane, STORE_DIFF } from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

/** Opens the lane at its own address; the seeded gateway answers its snapshot and its detail. */
async function openLane(hui: Hui): Promise<void> {
  await hui.open("/factory?lane=lane-e2e");
}

test("the Lane Detail draws the Agent State Machine, opens a waiting state from the keyboard and answers it in place", { tags: ["FACTORY-004"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await openLane(hui);

  const detail = screen.getByTestId("factory-lane-detail");
  await expect(detail).toContainText("Ship the inbox");
  await expect(detail).toContainText("E2E Factory");
  await expect(detail).toContainText("default-sdlc");
  await expect(detail).toContainText("2 loops");
  await expect(detail).toContainText("factory/ship-the-inbox");
  await expect(screen.getByTestId("factory-lane-pause")).toBeVisible();
  await expect(screen.getByTestId("factory-lane-takeover")).toHaveText("Take over session");
  await expect(screen.getByLabel("Steer the lane")).toBeVisible();
  await detail.getByText("Close this lane…").tap();
  await expect(detail.getByText("Force close even with uncommitted or unpushed work")).toBeVisible();
  await expect(screen.getByTestId("factory-lane-artifacts")).toContainText("Pull request");
  // The artifacts draw through the shared Artifacts presentation: the report's Markdown body, the screenshot in the
  // media viewer's own zoom button, and the diff inside the shared Markdown code block.
  const artifacts = screen.getByTestId("factory-lane-artifacts");
  await expect(artifacts.getByRole("heading", "Verify report")).toBeVisible();
  await expect(artifacts.getByText("npm test")).toBeVisible();
  await expect(artifacts.getByRole("img", "Inbox after merge")).toBeAttached();
  await artifacts.getByRole("button", "Inbox after merge").tap();
  const imageViewer = screen.getByLabel("Image viewer: Inbox after merge");
  await expect(imageViewer).toBeVisible();
  await screen.getByRole("button", "Close viewer").tap();
  await expect(imageViewer).toBeHidden();
  await hui.clipboard();
  await artifacts.getByRole("button", "Copy code").tap();
  await expect.poll(() => hui.copied()).toBe(STORE_DIFF);
  await expect(screen.getByTestId("factory-lane-attempts")).toContainText("Verify · attempt 2");

  // The Agent Lanes timeline: one lane per agent, a block per attempt, a hand-off curve and a Needs you count.
  const timeline = screen.getByLabel("Agent Lanes timeline");
  await expect(timeline).toBeVisible();
  await expect(timeline.getByLabel("Plan", { exact: true })).toBeVisible();
  await expect(timeline.getByRole("button", { name: /^Verify, Verify · attempt 2, Waiting for you/u })).toBeVisible();
  await expect(timeline.getByText("1 needs you")).toBeAttached();
  await expect(screen.getByTestId("factory-agent-handoffs").getByTestId("factory-agent-handoff")).toHaveCount(3);
  // Pressing the waiting block opens its decision with Approve focused; Escape closes it and returns to the block.
  const waitingBlock = timeline.getByRole("button", { name: /^Verify, Verify · attempt 2, Waiting for you/u });
  await waitingBlock.focus();
  await hui.keyboard.down("Enter");
  await hui.keyboard.up("Enter");
  const laneDetail = screen.getByTestId("factory-agent-lane-detail");
  await expect(laneDetail).toBeVisible();
  await expect(laneDetail.getByRole("button", "Approve")).toBeFocused();
  await expect(laneDetail.getByRole("button", "Close task details")).toBeVisible();
  await expect(laneDetail.getByLabel("Tools used")).toBeVisible();
  await expect(laneDetail).toContainText("Both candidates pass");
  await hui.keyboard.down("Escape");
  await hui.keyboard.up("Escape");
  await expect(screen.getByTestId("factory-agent-lane-detail")).toHaveCount(0);
  await expect(waitingBlock).toBeFocused();

  // The diagram: the group names itself, one button per state, and the waiting state says so.
  const machine = screen.getByLabel("Agent State Machine");
  await expect(machine).toBeVisible();
  const waiting = machine.getByRole("button", { name: /^Verify \d/u });
  await expect(waiting).toHaveAttribute("data-kind", "waiting");
  await expect(waiting).toHaveAttribute("aria-expanded", "false");
  await expect.poll(async () => (await hui.measure("[data-state-id]")).filter((node) => node.drawn).length).toBe(6);
  // Counted transitions: the loop-back and the self-retry are drawn, each with its count badge.
  await expect(machine.getByLabel("Verify to Implement: loop-back, 2")).toBeVisible();
  await expect(machine.getByLabel("Verify to Verify: retry, 1")).toBeVisible();
  await expect(machine.getByLabel("Plan to Implement: advance, 1")).toBeVisible();
  // A wait-and-resume on plan must not re-anchor onto the stage waiting now and arc back to plan.
  await expect(machine.getByLabel(/resume/u)).toHaveCount(0);

  // A keyboard press opens the state's own detail with its attempts, artifacts and the decision.
  await waiting.focus();
  await hui.keyboard.down("Enter");
  await hui.keyboard.up("Enter");
  await expect(waiting).toHaveAttribute("aria-expanded", "true");
  const opened = screen.getByTestId("factory-state-detail");
  await expect(opened).toBeVisible();
  await expect(opened.getByLabel("Latest attempts")).toContainText("Attempt 2");
  await expect(opened.getByLabel("Artifacts")).toContainText("Verify report");
  await expect(opened).toContainText("Both candidates pass");
  const approve = opened.getByRole("button", "Approve");
  const reject = opened.getByRole("button", "Reject");
  await expect(approve).toBeVisible();
  await expect(reject).toBeVisible();

  // Escape closes the detail and gives the focus back to the card that opened it.
  await waiting.focus();
  await hui.keyboard.down("Escape");
  await hui.keyboard.up("Escape");
  await expect(waiting).toHaveAttribute("aria-expanded", "false");
  await expect(screen.getByTestId("factory-state-detail")).toHaveCount(0);
  await expect(waiting).toBeFocused();
  await expect(screen.getByLabel("Close state details")).toHaveCount(0);

  // Reopened, the waiting state answers its card with Approve directly inside the diagram.
  await hui.keyboard.down("Enter");
  await hui.keyboard.up("Enter");
  await expect(screen.getByTestId("factory-state-detail")).toBeVisible();
  const answering = await hui.intercept("POST", /\/__hui\/factory\/decisions\/decision-e2e\/answer$/u);
  await screen.getByTestId("factory-state-detail").getByRole("button", "Approve").tap();
  await answering.arrived();
  await answering.answer(JSON.stringify({
    decision: factoryDecision({ status: "answered", answer: { optionId: "b", answeredAt: "2026-12-17T10:35:00.000Z" } }),
    lane: factoryLane(),
  }));
  await expect(screen.getByTestId("factory-state-detail")).toBeVisible();
});

test("the state machine and the lane panel never scroll sideways on a phone", { tags: ["FACTORY-004"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.phoneScreen();
  await openLane(hui);
  expect(await hui.overflowsSideways()).toBe(false);
  await expect(screen.getByLabel("Agent State Machine")).toBeVisible();
  await screen.getByTestId("factory-lane-back").tap();
  await expect(screen.getByTestId("factory-control-room")).toBeVisible();
  expect(await hui.url()).toMatch(/\/factory$/u);
});
