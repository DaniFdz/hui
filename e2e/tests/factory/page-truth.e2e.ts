/** What the Factory page says that is true of a lane right now: a running lane whose session tree is at work keeps its
 * moving row and stage, while one nothing is working in rests and says so — `Nothing is running · last activity 48s ago`
 * — and one that instead waits on its own running watcher says what it waits on; a worker the leader spawns appears in
 * the Task View's takeover row without a reload; an answered card still reaches the gateway when the page goes away
 * inside the 5-second undo; the Task View's own Pause lane, Resume lane and Close lane; the six Agent Loop stages
 * fitting a wide window while a narrower one scrolls the stage the lane is at into view; and a long unbroken title
 * wrapping on a phone with nothing scrolling sideways (FACTORY-003, FACTORY-004, FACTORY-011, FACTORY-013). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import {
  factoryDecision,
  factoryFinishedLaneSummary,
  factoryLane,
  factoryLaneSummary,
  factoryState,
} from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

/** One unbroken 199-character lane title, as a lane started from a long prompt can carry. */
const LONG_TITLE = "ship-the-inbox-reader-rewrite-with-fallback-".repeat(6).slice(0, 199);

const STATE_PATH = /\/__hui\/factory\/state$/u;
const LANE_PATH = /\/__hui\/factory\/lanes\/lane-e2e$/u;
const WORKERS_PATH = /\/__hui\/factory\/lanes\/lane-e2e\/workers$/u;
/** The relative inactivity line, accepting a slow run that crossed from seconds into minutes. */
const ACTIVITY_AGE = /last activity (?:\d+s|\d+m(?: \d{2}s)?|\d+h \d{2}m) ago/u;

test("Agent Lanes and the Task View rest a running lane nothing is working in, and keep a lane that is working moving", { tags: ["FACTORY-003", "FACTORY-004"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const idleAt = new Date(Date.now() - 48_000).toISOString();
  // The ledger still calls the lane running while the gateway answers that nothing in its session tree is working.
  const quietOverrides = { status: "running", waitingDecisionId: undefined, working: false, lastActivityAt: idleAt } as const;
  const quietState = await hui.answerAll("GET", STATE_PATH, JSON.stringify(factoryState({
    lanes: [factoryLaneSummary(quietOverrides), factoryFinishedLaneSummary()],
    decisions: [],
  })));
  const quietLane = await hui.answerAll("GET", LANE_PATH, JSON.stringify({
    lane: factoryLane(quietOverrides),
    decisions: [],
    artifacts: [],
  }));
  try {
    // The Agent Lanes row says what is true of it instead of drawing the lane as alive.
    await hui.open("/factory");
    const row = screen.getByTestId("factory-lane-row");
    await expect(row).toContainText("Ship the inbox");
    await expect(row).toHaveAttribute("data-quiet", "");
    const quiet = row.getByTestId("factory-lane-quiet");
    await expect(quiet).toContainText("Nothing is running");
    await expect(quiet).toContainText(ACTIVITY_AGE);
    // The section counts it as not running, and never among the running lanes.
    await expect(screen.getByTestId("factory-lanes-quiet")).toHaveText("1 not running");
    expect(await hui.measure('[data-testid="factory-lanes"] .factory-tl__count--running')).toHaveLength(0);

    // On the lane's own page the Agent Loop draws at rest: the stage says so and no progress bar sweeps under it.
    await hui.open("/factory?lane=lane-e2e");
    const loop = screen.getByTestId("factory-agent-loop");
    await expect(loop).toHaveAttribute("data-quiet", "");
    await expect(loop).toContainText(new RegExp(`Nothing is running · ${ACTIVITY_AGE.source}`, "u"));
    await expect(loop).not.toContainText("Working on this stage…");
    await expect(loop.getByRole("status")).toContainText("Nothing is running");
    expect(await hui.measure('[data-testid="factory-agent-loop"] .factory-al__bar-fill')).toHaveLength(0);
  } finally {
    await quietState.stop();
    await quietLane.stop();
  }

  // The same lane with its session tree at work keeps its moving row, its moving stage and its sweeping bar.
  const workingOverrides = { status: "running", waitingDecisionId: undefined, working: true } as const;
  const workingState = await hui.answerAll("GET", STATE_PATH, JSON.stringify(factoryState({
    lanes: [factoryLaneSummary(workingOverrides), factoryFinishedLaneSummary()],
    decisions: [],
  })));
  const workingLane = await hui.answerAll("GET", LANE_PATH, JSON.stringify({
    lane: factoryLane(workingOverrides),
    decisions: [],
    artifacts: [],
  }));
  try {
    await hui.open("/factory");
    const row = screen.getByTestId("factory-lane-row");
    await expect(row).toContainText("Ship the inbox");
    await expect(row).not.toHaveAttribute("data-quiet", "");
    await expect(screen.getByTestId("factory-lane-quiet")).toHaveCount(0);
    await expect(screen.getByTestId("factory-lanes-quiet")).toHaveCount(0);
    expect(await hui.measure('[data-testid="factory-lanes"] .factory-tl__count--running')).toHaveLength(1);

    await hui.open("/factory?lane=lane-e2e");
    const loop = screen.getByTestId("factory-agent-loop");
    await expect(loop).toContainText("Working on this stage…");
    await expect(loop).not.toHaveAttribute("data-quiet", "");
    expect(await hui.measure('[data-testid="factory-agent-loop"] .factory-al__bar-fill')).toHaveLength(1);
  } finally {
    await workingState.stop();
    await workingLane.stop();
  }
});

test("a running lane that waits on its own running watcher says what it waits on, with no motion and no not-running count", { tags: ["FACTORY-003", "FACTORY-004"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const idleAt = new Date(Date.now() - 14 * 60_000).toISOString();
  // The shepherd stage's watcher is still running on the lane's pull request: nothing in the session tree works, but
  // the lane is waiting on something rather than dead.
  const waitingOverrides = { status: "running", waitingDecisionId: undefined, working: false, waitingOn: "pull request #12", lastActivityAt: idleAt } as const;
  const state = await hui.answerAll("GET", STATE_PATH, JSON.stringify(factoryState({
    lanes: [factoryLaneSummary(waitingOverrides), factoryFinishedLaneSummary()],
    decisions: [],
  })));
  const detail = await hui.answerAll("GET", LANE_PATH, JSON.stringify({
    lane: factoryLane(waitingOverrides),
    decisions: [],
    artifacts: [],
  }));
  try {
    await hui.open("/factory");
    const row = screen.getByTestId("factory-lane-row");
    await expect(row).toContainText("Ship the inbox");
    await expect(row).toContainText("Waiting on pull request #12");
    await expect(row).toContainText(ACTIVITY_AGE);
    await expect(row).not.toContainText("Nothing is running");
    // A lane waiting on its watcher keeps the running tone and counts as running, never as not running.
    await expect(screen.getByTestId("factory-lanes")).toContainText("1 running");
    await expect(screen.getByTestId("factory-lanes-quiet")).toHaveCount(0);

    // The Agent Loop draws at rest and names the same wait in place of the stage's own summary.
    await hui.open("/factory?lane=lane-e2e");
    const loop = screen.getByTestId("factory-agent-loop");
    await expect(loop).toContainText("Waiting on pull request #12");
    await expect(loop).toContainText(ACTIVITY_AGE);
    await expect(loop).not.toContainText("Nothing is running");
    await expect(loop).not.toContainText("Working on this stage…");
    await expect(loop.getByRole("status")).not.toContainText("Nothing is running");
    expect(await hui.measure('[data-testid="factory-agent-loop"] .factory-al__bar-fill')).toHaveLength(0);
  } finally {
    await state.stop();
    await detail.stop();
  }
});

test("a worker the leader spawns appears in the Task View's takeover row without a reload", { tags: ["FACTORY-004", "FACTORY-011"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  // The snapshot never changes: spawning a worker moves no ledger revision, so the row has to come from the worker
  // read the state poll makes beside it.
  const state = await hui.answerAll("GET", STATE_PATH, JSON.stringify(factoryState()));
  const none = await hui.answerAll("GET", WORKERS_PATH, JSON.stringify({ workers: [] }));
  let spawned: { stop(): Promise<void> } | undefined;
  try {
    await hui.open("/factory?lane=lane-e2e");
    await expect(screen.getByTestId("factory-lane-takeover")).toBeVisible();
    await expect(screen.getByTestId("factory-lane-worker")).toHaveCount(0);

    // The leader spawns a worker while the operator has the lane open: the next poll's worker read carries it.
    await none.stop();
    spawned = await hui.answerAll("GET", WORKERS_PATH, JSON.stringify({
      workers: [{ id: "worker-e2e-live", title: "Implement the cache split", status: "running", updatedAt: new Date().toISOString() }],
    }));
    const worker = screen.getByTestId("factory-lane-worker");
    await expect(worker).toContainText("Implement the cache split", { timeout: 30_000 });
    await expect(worker).toContainText("Working");
  } finally {
    await spawned?.stop();
    await none.stop();
    await state.stop();
  }
});

test("an answered card still reaches the gateway when the operator leaves the page inside the 5-second undo", { tags: ["FACTORY-003", "FACTORY-004"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.open("/factory");

  // Answer the open card in the Decision Inbox: the undo window holds the write, exactly as it does for 5 seconds.
  const questionnaire = screen.getByTestId("question-card");
  await expect(questionnaire).toBeVisible();
  await questionnaire.getByTestId("question-option").filter({ hasText: "Candidate B" }).tap();
  await questionnaire.getByRole("button", { name: /Next/u }).tap();
  await questionnaire.getByTestId("question-option").filter({ hasText: "Screenshot" }).tap();
  await questionnaire.getByRole("button", { name: /Next/u }).tap();
  await questionnaire.getByRole("textbox").fill("Keep the rollout small.");

  const answering = await hui.intercept("POST", /\/__hui\/factory\/decisions\/decision-e2e\/answer$/u);
  await questionnaire.getByRole("button", { name: "Submit" }).tap();
  await expect(screen.getByTestId("factory-decision-undo")).toBeVisible();
  expect(answering.count()).toBe(0);

  // The operator leaves the Factory page inside the undo window: clicking another destination in the app unmounts
  // the Decisions card without unloading the document, so the flushed keepalive answer reaches the gateway once.
  // On a phone the navigation lives in the drawer; open it first the portable way.
  await hui.sessionList();
  await screen.getByTestId("rail-item").filter({ hasText: "Agents" }).tap();
  await expect(screen.getByTestId("factory-control-room")).toHaveCount(0);
  await answering.arrived();
  const body = JSON.parse(answering.request().body) as { requestId?: string; answers?: { header: string; selected: string[]; custom?: string }[] };
  expect(body.answers).toEqual([
    { header: "Candidate", selected: ["Candidate B"] },
    { header: "Proof", selected: ["Screenshot"] },
    { header: "Steer", selected: [], custom: "Keep the rollout small." },
  ]);
  expect(typeof body.requestId).toBe("string");
  expect(body.requestId).not.toBe("");
  await expect.poll(() => answering.count(), { message: "the flushed answer is sent exactly once" }).toBe(1);
  await answering.answer(JSON.stringify({
    decision: factoryDecision({ status: "answered", answer: { answers: body.answers, answeredAt: "2026-12-17T10:05:00.000Z" } }),
    lane: factoryLane(),
  }));
});

test("the Task View header pauses a lane at work, resumes a paused one and closes any lane that is not closed", { tags: ["FACTORY-004", "FACTORY-013"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const running = factoryLane({ status: "running", waitingDecisionId: undefined, working: true });
  const pausedLane = factoryLane({ status: "paused", waitingDecisionId: undefined, pausedAt: new Date().toISOString() });
  const detail = await hui.answerAll("GET", LANE_PATH, JSON.stringify({ lane: running, decisions: [], artifacts: [] }));
  try {
    await hui.open("/factory?lane=lane-e2e");
    await expect(screen.getByTestId("factory-lane-detail")).toHaveAttribute("data-status", "running");
    await expect(screen.getByRole("button", { name: "Pause lane" })).toBeVisible();
    await expect(screen.getByRole("button", { name: "Close lane" })).toBeVisible();
    await expect(screen.getByRole("button", { name: "Resume lane" })).toHaveCount(0);

    // Pause lane posts the pause route and the lane in front becomes the paused lane the gateway answered.
    const pausing = await hui.intercept("POST", /\/__hui\/factory\/lanes\/lane-e2e\/pause$/u);
    await screen.getByRole("button", { name: "Pause lane" }).tap();
    await pausing.arrived();
    expect(JSON.parse(pausing.request().body || "{}")).toEqual({});
    await pausing.answer(JSON.stringify({ lane: pausedLane, decisions: [], artifacts: [] }));
    await expect(screen.getByTestId("factory-lane-detail")).toHaveAttribute("data-status", "paused");
    await expect(screen.getByRole("button", { name: "Resume lane" })).toBeVisible();
    await expect(screen.getByRole("button", { name: "Close lane" })).toBeVisible();
    await expect(screen.getByRole("button", { name: "Pause lane" })).toHaveCount(0);

    // Resume lane posts the resume route and the lane is back at work.
    const resuming = await hui.intercept("POST", /\/__hui\/factory\/lanes\/lane-e2e\/resume$/u);
    await screen.getByRole("button", { name: "Resume lane" }).tap();
    await resuming.arrived();
    expect(JSON.parse(resuming.request().body || "{}")).toEqual({});
    await resuming.answer(JSON.stringify({ lane: running, decisions: [], artifacts: [] }));
    await expect(screen.getByTestId("factory-lane-detail")).toHaveAttribute("data-status", "running");
    await expect(screen.getByRole("button", { name: "Pause lane" })).toBeVisible();
    await expect(screen.getByRole("button", { name: "Resume lane" })).toHaveCount(0);
  } finally {
    await detail.stop();
  }

  // A closed lane draws none of the three controls.
  const closed = await hui.answerAll("GET", LANE_PATH, JSON.stringify({
    lane: factoryLane({ status: "closed", closedAt: new Date().toISOString(), waitingDecisionId: undefined }),
    decisions: [],
    artifacts: [],
  }));
  try {
    await hui.open("/factory?lane=lane-e2e");
    await expect(screen.getByTestId("factory-lane-detail")).toHaveAttribute("data-status", "closed");
    await expect(screen.getByRole("button", { name: "Close lane" })).toHaveCount(0);
    await expect(screen.getByRole("button", { name: "Pause lane" })).toHaveCount(0);
    await expect(screen.getByRole("button", { name: "Resume lane" })).toHaveCount(0);
  } finally {
    await closed.stop();
  }
});

test("the Agent Loop's six stages fit the lane page on a wide window and a narrower one scrolls the stage the lane is at into view", { tags: ["FACTORY-004"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  // The lane is at its last stage, so the strip has to scroll to show it at any window narrower than the whole row.
  const atEnd = factoryLane({ status: "running", waitingDecisionId: undefined, currentStageId: "shepherd", working: true });
  const detail = await hui.answerAll("GET", LANE_PATH, JSON.stringify({ lane: atEnd, decisions: [], artifacts: [] }));
  try {
    await hui.open("/factory?lane=lane-e2e");
    const loop = screen.getByTestId("factory-agent-loop");
    await expect(loop.getByTestId("factory-al-step")).toHaveCount(6);
    const viewport = await hui.viewportSize();
    if (viewport.width < 1280) {
      // A phone stacks the loop vertically, where every stage is drawn without anything scrolling sideways.
      await expect(loop).toHaveAttribute("data-orientation", "vertical");
      await expect(loop.getByTestId("factory-al-step").first()).toBeVisible();
      expect(await hui.overflowsSideways()).toBe(false);
      return;
    }
    await expect(loop).toHaveAttribute("data-orientation", "horizontal");

    /** The stage the lane is at is fully inside the strip's own scroller, not left off its edge. */
    const revealed = (width: number) => expect.poll(async () => {
      const edge = await hui.rect('[data-testid="factory-al-viewport"]');
      const stage = await hui.rect('[data-testid="factory-al-step"][data-loop-step-id="shepherd"]');
      if (!edge || !stage) return { measured: false };
      return { measured: true, onScreen: stage.x >= edge.x - 1 && stage.x + stage.width <= edge.x + edge.width + 1 };
    }, { message: `the stage the lane is at is fully on screen at ${width}px` }).toMatchObject({ measured: true, onScreen: true });

    // The wide window draws all six stages with no scrolling of the strip at all.
    await hui.wideScreen(1600, 900);
    await expect.poll(async () => {
      const scroller = await hui.textOverflow('[data-testid="factory-al-viewport"]');
      return scroller === null ? -1 : scroller.clientWidth - scroller.scrollWidth;
    }, { message: "all six Agent Loop stages fit the lane page on a wide window" }).toBeGreaterThanOrEqual(0);
    await revealed(1600);

    // The 1280px window still fits all six stages with no sideways scroll of the strip.
    await hui.wideScreen(1280, 900);
    await expect.poll(async () => {
      const scroller = await hui.textOverflow('[data-testid="factory-al-viewport"]');
      return scroller === null ? -1 : scroller.clientWidth - scroller.scrollWidth;
    }, { message: "all six Agent Loop stages fit the lane page at 1280px" }).toBeGreaterThanOrEqual(0);
    await revealed(1280);
    await hui.wideScreen(1024, 800);
    await expect.poll(async () => {
      const scroller = await hui.textOverflow('[data-testid="factory-al-viewport"]');
      return scroller === null ? -1 : scroller.scrollWidth - scroller.clientWidth;
    }, { message: "at 1024px the strip scrolls rather than squeezing the six cards" }).toBeGreaterThan(0);
    await revealed(1024);
    await hui.wideScreen(viewport.width, viewport.height);
  } finally {
    await detail.stop();
  }
});

test("a long unbroken lane title wraps inside a phone's page with nothing scrolling sideways", { tags: ["FACTORY-004"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const state = await hui.answerAll("GET", STATE_PATH, JSON.stringify(factoryState({
    lanes: [factoryLaneSummary({ title: LONG_TITLE }), factoryFinishedLaneSummary()],
  })));
  const detail = await hui.answerAll("GET", LANE_PATH, JSON.stringify({
    lane: factoryLane({ title: LONG_TITLE }),
    decisions: [],
    artifacts: [],
  }));
  try {
    await hui.phoneScreen();
    await hui.open("/factory?lane=lane-e2e");
    await expect(screen.getByTestId("factory-lane-detail")).toContainText(LONG_TITLE);
    // The title breaks anywhere it has to inside the page instead of running off it, so none of it is clipped.
    await expect.poll(async () => {
      const title = await hui.textOverflow(".factory-task__title");
      return title === null ? 999 : title.scrollWidth - title.clientWidth;
    }, { message: "the long unbroken title wraps inside the phone's page" }).toBeLessThanOrEqual(1);
    expect(await hui.overflowsSideways()).toBe(false);

    // The Agent Lanes row of the same lane fits the phone too.
    await hui.open("/factory");
    await expect(screen.getByTestId("factory-lane-row")).toContainText(LONG_TITLE.slice(0, 24));
    expect(await hui.overflowsSideways()).toBe(false);
  } finally {
    await state.stop();
    await detail.stop();
  }
});

test("a worktree-risk refusal moves to the guard's second card and says so in the notice", { tags: ["FACTORY-003"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  const stop = factoryDecision({
    id: "decision-e2e",
    status: "open",
    priority: 20,
    impact: { headline: "Stop this lane?", detail: "One commit, not pushed." },
    questions: [{ header: "Decision", question: "Stop this lane?", multiSelect: false, input: "options", options: [{ label: "Close the lane" }] }],
    options: [{ id: "abort", label: "Close the lane", recommended: true }],
  });
  const guard = factoryDecision({
    id: "decision-guard",
    status: "open",
    priority: 10,
    impact: { headline: "Lane worktree has work to lose", detail: "The checkout holds unpushed commits." },
    questions: [{
      header: "Decision", question: "What happens to the work?", multiSelect: false, input: "options",
      options: [{ label: "Keep the lane open" }, { label: "Close and discard the worktree" }],
    }],
    options: [{ id: "keep", label: "Keep the lane open", recommended: true }, { id: "discard", label: "Close and discard the worktree" }],
  });
  const counts = { lanes: 1, running: 0, waitingDecision: 1, paused: 0, openDecisions: 2, completed: 0, failed: 0, closed: 0 };
  const before = await hui.answerAll("GET", STATE_PATH, JSON.stringify(factoryState({
    lanes: [factoryLaneSummary({ status: "waiting_decision" })],
    decisions: [stop],
    counts: { ...counts, openDecisions: 1 },
  })));
  const lane = await hui.answerAll("GET", LANE_PATH, JSON.stringify({
    lane: factoryLane({ status: "waiting_decision" }),
    decisions: [stop, guard],
    artifacts: [],
  }));
  let after: { stop(): Promise<void> } | undefined;
  let answering: Awaited<ReturnType<typeof hui.intercept>> | undefined;
  try {
    await hui.open("/factory");
    const card = screen.getByTestId("factory-decision-card");
    await expect(card).toContainText("Stop this lane?");
    await screen.getByTestId("question-option").filter({ hasText: "Close the lane" }).tap();
    answering = await hui.intercept("POST", /\/__hui\/factory\/decisions\/decision-e2e\/answer$/u);
    await screen.getByRole("button", { name: "Submit" }).tap();
    await expect(screen.getByTestId("factory-decision-undo")).toBeVisible();
    await answering.arrived();

    // The guard's new card is in the ledger from the refusal on; the state poll agrees before the refusal is answered.
    await before.stop();
    after = await hui.answerAll("GET", STATE_PATH, JSON.stringify(factoryState({
      lanes: [factoryLaneSummary({ status: "waiting_decision" })],
      decisions: [stop, guard],
      counts,
    })));
    const message = "The lane's worktree has uncommitted or unpushed work.";
    await answering.reject(409, message, {
      code: "worktree-risk",
      risks: ["unpushed"],
      worktree: { path: "/tmp/wt", branch: "factory/e2e", repository: "/tmp/repo", exists: true, dirty: false, changedFiles: [], unpushedCommits: 1, risks: ["unpushed"] },
    });

    await expect.poll(async () => (await screen.getByTestId("factory-decision-card").textContent()) ?? "").toContain("Lane worktree has work to lose");
    await expect(screen.getByTestId("factory-decision-card")).toHaveAttribute("data-decision-id", "decision-guard");
    await expect(screen.getByTestId("factory-action-error")).toHaveCount(0);
    await expect(screen.getByTestId("factory-action-notice")).toContainText("still holds work");
    await expect(screen.getByTestId("factory-decision-undo")).toHaveCount(0);
  } finally {
    await answering?.answer("{}").catch(() => undefined);
    await lane.stop();
    await after?.stop();
    if (!after) await before.stop();
  }
});
