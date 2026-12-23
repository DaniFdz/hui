/** Answering a card's force option under the worktree guard: the Control Room shows the guard's *Lane worktree has work to
 * lose* card (*Keep the lane open*, *Close and discard the worktree*) and the merged-cleanup card's *Remove the checkout
 * and its branch anyway*, the operator's pick posts `optionId: "force"` to the answer route, and the page shows the lane
 * closed in the Archive with no error; *Keep the lane open* leaves the lane open and running instead (FACTORY-008). The
 * gateway's own guarded close, checkout removal and branch deletion are proven under `server/factory/engine.test.ts`,
 * `server/factory/shepherd.test.ts` and `server/routes/factory.test.ts`; the state and answer routes are answered here so
 * the shared suite never touches a real checkout. */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import type { FactoryDecision, FactoryDecisionOption, FactoryLane, FactoryStateResponse } from "../../../src/api/schema/factory.ts";
import { LANE_ID, factoryLane, factoryLaneSummary, factoryState } from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

const STATE_PATH = /\/__hui\/factory\/state$/u;
const GUARD_CARD_ID = "decision-guard";
const MERGED_CARD_ID = "decision-merged-cleanup";
const TITLE = "Ship the inbox";

const GUARD_KEEP: FactoryDecisionOption = {
  id: "keep", label: "Keep the lane open", recommended: true, description: "Inspect or commit the worktree's work first.",
};
const GUARD_FORCE: FactoryDecisionOption = {
  id: "force", label: "Close and discard the worktree", description: "Close the lane with force and remove the checkout.",
};
const MERGED_KEEP: FactoryDecisionOption = {
  id: "keep", label: "Keep the checkout for now", recommended: true, description: "Inspect or commit the checkout's work first; nothing is removed.",
};
const MERGED_FORCE: FactoryDecisionOption = {
  id: "force", label: "Remove the checkout and its branch anyway", description: "Close the lane with force: the checkout is removed and its branch deleted, discarding the work.",
};

/** The tier-3 card the gateway raises with one derived options question, as `raiseDecision` builds it. */
function card(id: string, headline: string, options: readonly FactoryDecisionOption[]): FactoryDecision {
  return {
    id,
    laneId: LANE_ID,
    stageId: "verify",
    loop: 2,
    kind: "escalation",
    priority: 10,
    header: { project: "E2E Factory", lane: TITLE, stage: "verify", loop: 2 },
    impact: {
      headline,
      detail: 'Closing lane "Ship the inbox" was refused: its worktree has dirty work. Nothing was removed. Close with force: true to discard it.',
    },
    whatChanged: 'Closing lane "Ship the inbox" was refused because its worktree still holds work.',
    whyBlocked: 'Closing lane "Ship the inbox" was refused: its worktree has dirty work. Nothing was removed. Close with force: true to discard it.',
    recommendation: "Keep the lane open and inspect its worktree first.",
    questions: [{
      header: "Decision",
      question: headline,
      multiSelect: false,
      input: "options",
      options: options.map((option) => ({
        label: option.label,
        ...(option.description !== undefined ? { description: option.description } : {}),
      })),
    }],
    options: [...options],
    freeText: true,
    status: "open",
    createdAt: new Date().toISOString(),
  };
}

/** The Control Room's snapshot with the lane waiting on this guard card. */
function waitingState(decision: FactoryDecision): FactoryStateResponse {
  return factoryState({
    revision: 11,
    lanes: [factoryLaneSummary({ status: "waiting_decision", waitingDecisionId: decision.id })],
    decisions: [decision],
    counts: { lanes: 1, running: 0, waitingDecision: 1, paused: 0, openDecisions: 1, completed: 0, failed: 0, closed: 0 },
  });
}

/** The card as the gateway records it once the operator answers it with this option. */
function answered(decision: FactoryDecision, option: FactoryDecisionOption, at: string): FactoryDecision {
  return {
    ...decision,
    status: "answered",
    answeredAt: at,
    answer: { optionId: option.id, answers: [{ header: "Decision", selected: [option.label] }], answeredAt: at },
  };
}

/** The closed lane as the gateway merges it back on a force answer. */
function closedLane(at: string): FactoryLane {
  return factoryLane({ status: "closed", closedAt: at, waitingDecisionId: undefined });
}

/** The Control Room's snapshot after a force answer closed the lane. */
function closedState(decision: FactoryDecision, at: string): FactoryStateResponse {
  return factoryState({
    revision: 12,
    lanes: [factoryLaneSummary({ status: "closed", closedAt: at, waitingDecisionId: undefined })],
    decisions: [decision],
    counts: { lanes: 1, running: 0, waitingDecision: 0, paused: 0, openDecisions: 0, completed: 0, failed: 0, closed: 1 },
  });
}

test("answering the worktree guard card's Close and discard the worktree option closes the lane", { tags: ["FACTORY-008"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const initial = card(GUARD_CARD_ID, "Lane worktree has work to lose", [GUARD_KEEP, GUARD_FORCE]);
  const stateRoute = await hui.answerAll("GET", STATE_PATH, JSON.stringify(waitingState(initial)));
  await hui.open("/factory");
  await expect(screen.getByTestId("factory-control-room")).toBeVisible();

  await expect(screen.getByTestId("factory-decision-card")).toContainText("Lane worktree has work to lose");
  const question = screen.getByTestId("question-card");
  const keepOption = question.getByTestId("question-option").filter({ hasText: "Keep the lane open" });
  const forceOption = question.getByTestId("question-option").filter({ hasText: "Close and discard the worktree" });
  await expect(keepOption).toBeVisible();
  await expect(forceOption).toBeVisible();

  const answering = await hui.intercept("POST", /\/__hui\/factory\/decisions\/decision-guard\/answer$/u);
  await forceOption.tap();
  await expect(forceOption).toHaveAttribute("aria-checked", "true");
  await question.getByRole("button", { name: "Submit" }).tap();
  await expect(screen.getByTestId("factory-decision-undo")).toBeVisible();
  await answering.arrived();
  const body = JSON.parse(answering.request().body) as { optionId?: string; answers?: { header: string; selected: string[] }[] };
  expect(body.optionId).toBe("force");
  expect(body.answers).toEqual([{ header: "Decision", selected: ["Close and discard the worktree"] }]);

  const at = new Date().toISOString();
  const settled = answered(initial, GUARD_FORCE, at);
  await stateRoute.stop();
  await hui.answerAll("GET", STATE_PATH, JSON.stringify(closedState(settled, at)));
  await answering.answer(JSON.stringify({ decision: settled, lane: closedLane(at) }));

  await expect(screen.getByTestId("factory-decision-undo")).toHaveCount(0);
  await expect(screen.getByTestId("factory-decision-card")).toHaveCount(0);
  await expect(screen.getByTestId("factory-inbox-empty")).toBeVisible();
  await expect(screen.getByTestId("factory-lane-row")).toHaveCount(0);
  const archive = screen.getByTestId("factory-archive");
  await expect(archive).toBeVisible();
  const archived = archive.getByTestId("factory-archive-row");
  await expect(archived).toHaveCount(1);
  await expect(archived).toContainText(TITLE);
  await expect(archived).toContainText(/closed/iu);
  await expect(archived).toContainText(at.slice(0, 10));
  await expect(screen.getByTestId("factory-action-error")).toHaveCount(0);
});

test("answering the worktree guard card's Keep the lane open option leaves the lane open and running", { tags: ["FACTORY-008"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const initial = card(GUARD_CARD_ID, "Lane worktree has work to lose", [GUARD_KEEP, GUARD_FORCE]);
  const stateRoute = await hui.answerAll("GET", STATE_PATH, JSON.stringify(waitingState(initial)));
  await hui.open("/factory");
  await expect(screen.getByTestId("factory-control-room")).toBeVisible();

  const question = screen.getByTestId("question-card");
  const keepOption = question.getByTestId("question-option").filter({ hasText: "Keep the lane open" });
  await expect(keepOption).toBeVisible();

  const answering = await hui.intercept("POST", /\/__hui\/factory\/decisions\/decision-guard\/answer$/u);
  await keepOption.tap();
  await expect(keepOption).toHaveAttribute("aria-checked", "true");
  await question.getByRole("button", { name: "Submit" }).tap();
  await expect(screen.getByTestId("factory-decision-undo")).toBeVisible();
  await answering.arrived();
  const body = JSON.parse(answering.request().body) as { optionId?: string; answers?: { header: string; selected: string[] }[] };
  expect(body.optionId).toBe("keep");
  expect(body.answers).toEqual([{ header: "Decision", selected: ["Keep the lane open"] }]);

  const at = new Date().toISOString();
  const settled = answered(initial, GUARD_KEEP, at);
  const running = factoryLane({ status: "running", waitingDecisionId: undefined });
  await stateRoute.stop();
  await hui.answerAll("GET", STATE_PATH, JSON.stringify(factoryState({
    revision: 12,
    lanes: [factoryLaneSummary({ status: "running", waitingDecisionId: undefined })],
    decisions: [settled],
    counts: { lanes: 1, running: 1, waitingDecision: 0, paused: 0, openDecisions: 0, completed: 0, failed: 0, closed: 0 },
  })));
  // The keep answer resumes the lane and delivers the resumed stage brief to its leader.
  await answering.answer(JSON.stringify({ decision: settled, lane: running, delivery: { delivered: true, sessionId: "leader-e2e" } }));

  await expect(screen.getByTestId("factory-decision-undo")).toHaveCount(0);
  await expect(screen.getByTestId("factory-decision-card")).toHaveCount(0);
  await expect(screen.getByTestId("factory-inbox-empty")).toBeVisible();
  const laneRow = screen.getByTestId("factory-lanes").getByTestId("factory-lane-row");
  await expect(laneRow).toHaveCount(1);
  await expect(laneRow).toContainText(TITLE);
  await expect(laneRow).toHaveAttribute("data-status", "running");
  await expect(screen.getByTestId("factory-archive")).toHaveCount(0);
  await expect(screen.getByTestId("factory-action-error")).toHaveCount(0);
});

test("answering the merged-cleanup card's Remove the checkout and its branch anyway option closes the lane", { tags: ["FACTORY-008"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const initial = card(MERGED_CARD_ID, "Merged lane worktree has work to lose", [MERGED_KEEP, MERGED_FORCE]);
  const stateRoute = await hui.answerAll("GET", STATE_PATH, JSON.stringify(waitingState(initial)));
  await hui.open("/factory");
  await expect(screen.getByTestId("factory-control-room")).toBeVisible();

  await expect(screen.getByTestId("factory-decision-card")).toContainText("Merged lane worktree has work to lose");
  const question = screen.getByTestId("question-card");
  const forceOption = question.getByTestId("question-option").filter({ hasText: "Remove the checkout and its branch anyway" });
  await expect(question.getByTestId("question-option").filter({ hasText: "Keep the checkout for now" })).toBeVisible();
  await expect(forceOption).toBeVisible();

  const answering = await hui.intercept("POST", /\/__hui\/factory\/decisions\/decision-merged-cleanup\/answer$/u);
  await forceOption.tap();
  await expect(forceOption).toHaveAttribute("aria-checked", "true");
  await question.getByRole("button", { name: "Submit" }).tap();
  await expect(screen.getByTestId("factory-decision-undo")).toBeVisible();
  await answering.arrived();
  const body = JSON.parse(answering.request().body) as { optionId?: string; answers?: { header: string; selected: string[] }[] };
  expect(body.optionId).toBe("force");
  expect(body.answers).toEqual([{ header: "Decision", selected: ["Remove the checkout and its branch anyway"] }]);

  const at = new Date().toISOString();
  const settled = answered(initial, MERGED_FORCE, at);
  await stateRoute.stop();
  await hui.answerAll("GET", STATE_PATH, JSON.stringify(closedState(settled, at)));
  await answering.answer(JSON.stringify({ decision: settled, lane: closedLane(at) }));

  await expect(screen.getByTestId("factory-decision-undo")).toHaveCount(0);
  await expect(screen.getByTestId("factory-decision-card")).toHaveCount(0);
  await expect(screen.getByTestId("factory-lane-row")).toHaveCount(0);
  const archive = screen.getByTestId("factory-archive");
  await expect(archive).toBeVisible();
  const archived = archive.getByTestId("factory-archive-row");
  await expect(archived).toHaveCount(1);
  await expect(archived).toContainText(TITLE);
  await expect(archived).toContainText(/closed/iu);
  await expect(screen.getByTestId("factory-action-error")).toHaveCount(0);
});
