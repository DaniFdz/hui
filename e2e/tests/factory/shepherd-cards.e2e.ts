/** A lane waiting at shepherd on a merge card whose pull request closes or changes: the Control Room stops drawing
 * the card and shows the Decision Inbox's empty state, and the lane returns to `running` (FACTORY-022). This shared
 * suite proves the Control Room drawing of the seeded before and after state through the answered state route. The
 * lane-level card withdrawal and re-arm helpers (`withdrawStalePullRequestCards`, `rearmShepherdWatcherAfterChange`)
 * are proven in `server/factory/shepherd.test.ts`, the card withdrawal transition in
 * `server/factory/state-machine.test.ts` and `server/factory/store.test.ts`, and the shepherd-watcher settle guard in
 * `server/factory/settle-guard.test.ts`; the gateway hook wiring in `server/services.ts` only delegates to those
 * helpers and is not separately unit-tested here. */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import type {
  FactoryDecision,
  FactoryDecisionOption,
  FactoryLaneSummary,
  FactoryStateResponse,
} from "../../../src/api/schema/factory.ts";
import { factoryLaneSummary, factoryState } from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

const STATE_PATH = /\/__hui\/factory\/state$/u;
const CARD_ID = "decision-shepherd";
const TITLE = "Ship the inbox";
const HEADLINE = "Merge draft pull request owner/repo#42?";

const MERGE_OPTION: FactoryDecisionOption = {
  id: "merge",
  label: "Mark ready and merge",
  description: "Marks the draft ready for review and merges it on GitHub.",
  recommended: true,
  action: "merge",
};
const KEEP_OPTION: FactoryDecisionOption = {
  id: "keep",
  label: "Keep the draft",
  description: "Leaves the pull request as a draft and keeps the lane watching.",
};

/** The open merge card the shepherd stage raises: options carry `action: "merge"`, one question in option order. */
function shepherdCard(): FactoryDecision {
  return {
    id: CARD_ID,
    laneId: "lane-e2e",
    stageId: "shepherd",
    loop: 1,
    kind: "escalation",
    priority: 10,
    header: { project: "E2E Factory", lane: TITLE, stage: "shepherd", loop: 1 },
    impact: {
      headline: HEADLINE,
      detail: "The pull request's checks are green and the operator approved the plan.",
    },
    whatChanged: "The shepherd fixed the failing check on the lane's draft pull request and pushed the result.",
    whyBlocked: "Merging the draft pull request is the operator's decision.",
    recommendation: "Mark ready and merge owner/repo#42.",
    questions: [{
      header: "Merge",
      question: HEADLINE,
      multiSelect: false,
      input: "options",
      options: [MERGE_OPTION, KEEP_OPTION].map((option) => ({
        label: option.label,
        ...(option.description !== undefined ? { description: option.description } : {}),
      })),
    }],
    options: [MERGE_OPTION, KEEP_OPTION],
    freeText: true,
    status: "open",
    createdAt: new Date().toISOString(),
  };
}

/** The lane waiting at shepherd on that card, as `GET /__hui/factory/state` lists it. */
function waitingLane(): FactoryLaneSummary {
  return factoryLaneSummary({
    status: "waiting_decision",
    currentStageId: "shepherd",
    waitingDecisionId: CARD_ID,
  });
}

/** The lane after the stale card was withdrawn: running at shepherd with no decision waiting on it. */
function runningLane(): FactoryLaneSummary {
  return factoryLaneSummary({
    status: "running",
    currentStageId: "shepherd",
    waitingDecisionId: undefined,
  });
}

/** The Control Room's snapshot for one decision and lane, with counts matching. */
function state(decision: FactoryDecision, lane: FactoryLaneSummary, revision: number): FactoryStateResponse {
  const open = decision.status === "open";
  return factoryState({
    revision,
    lanes: [lane],
    decisions: [decision],
    followups: [],
    drafts: [],
    counts: {
      lanes: 1,
      running: lane.status === "running" ? 1 : 0,
      waitingDecision: lane.status === "waiting_decision" ? 1 : 0,
      paused: 0,
      openDecisions: open ? 1 : 0,
      completed: 0,
      failed: 0,
      closed: 0,
    },
  });
}

test("a stale merge card is withdrawn from the Control Room when its pull request changes or closes", { tags: ["FACTORY-022"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const open = shepherdCard();
  const stateRoute = await hui.answerAll("GET", STATE_PATH, JSON.stringify(state(open, waitingLane(), 21)));
  await hui.open("/factory");
  await expect(screen.getByTestId("factory-control-room")).toBeVisible();

  // The lane waits at shepherd on the open merge card: its headline and both options are drawn.
  await expect(screen.getByTestId("factory-decision-card")).toContainText(HEADLINE);
  const question = screen.getByTestId("question-card");
  await expect(question.getByTestId("question-option").filter({ hasText: "Mark ready and merge" })).toBeVisible();
  await expect(question.getByTestId("question-option").filter({ hasText: "Keep the draft" })).toBeVisible();
  const laneRow = screen.getByTestId("factory-lanes").getByTestId("factory-lane-row");
  await expect(laneRow).toHaveAttribute("data-status", "waiting_decision");
  await expect(screen.getByTestId("factory-inbox-empty")).toHaveCount(0);

  // The pull request closes or changes: the gateway withdraws the card and returns the lane to running.
  const dismissed: FactoryDecision = { ...open, status: "dismissed" };
  await stateRoute.stop();
  await hui.answerAll("GET", STATE_PATH, JSON.stringify(state(dismissed, runningLane(), 22)));

  await expect(screen.getByTestId("factory-decision-card")).toHaveCount(0);
  await expect(screen.getByTestId("factory-inbox-empty")).toBeVisible();
  await expect(laneRow).toHaveCount(1);
  await expect(laneRow).toHaveAttribute("data-status", "running");
  await expect(screen.getByTestId("factory-action-error")).toHaveCount(0);

  // The withdrawn state holds on a phone with nothing scrolling sideways.
  await hui.phoneScreen();
  expect(await hui.overflowsSideways()).toBe(false);
  await expect(screen.getByTestId("factory-decision-card")).toHaveCount(0);
  await expect(screen.getByTestId("factory-inbox-empty")).toBeVisible();
  await expect(laneRow).toHaveAttribute("data-status", "running");
});
