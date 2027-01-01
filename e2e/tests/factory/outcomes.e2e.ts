/** The Control Room's Outcomes section: the real `GET /__hui/factory/outcomes` aggregates the ledger the gateway
 * retains — the seeded lanes included — and the section draws those figures above one row per pipeline with its
 * stages, and none of it scrolls sideways on a phone (FACTORY-025). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

/** The outcome aggregate as the gateway publishes it, narrowed to the fields this test reads. */
type Outcomes = {
  lanes: number;
  loopBacks: number;
  loopBacksPerLane?: number;
  escalations: number;
  escalationRate?: number;
  verifyAttempts: number;
  verifyFailed: number;
  verifyRedRate?: number;
  shepherdRounds: number;
  arenaWinners: number;
  arenaSplits: number;
  timeMs: number;
  costUsd: number;
  pipelines: Array<{
    pipeline: string;
    lanes: number;
    stages: Array<{ stageId: string; attempts: number; failed: number; failedRate?: number; loopBacks: number }>;
  }>;
};

/** The share the section prints for a rate: a whole percent, and an em dash when the ledger has no denominator. */
const percent = (rate: number | undefined): string => (rate === undefined ? "—" : `${Math.round(rate * 100)}%`);

test("the Control Room draws the Factory's outcome aggregate from the real ledger", { tags: ["FACTORY-025"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.open("/factory");

  // The route answers the aggregate over the ledger the launcher seeded: both seeded lanes ran the built-in
  // pipeline, its two loop-backs, its red verify attempt and its escalation card are counted, and every stage the
  // stored pipeline names has its own row.
  const outcomes = await hui.api<Outcomes>("GET", "/__hui/factory/outcomes");
  expect(outcomes.lanes >= 2).toBe(true);
  const builtin = outcomes.pipelines.find((row) => row.pipeline === "default-sdlc");
  expect(builtin === undefined).toBe(false);
  expect(builtin!.lanes >= 2).toBe(true);
  expect(builtin!.stages.map((stage) => stage.stageId).join(",")).toBe("plan,implement,verify,review,pr,shepherd");
  const verify = builtin!.stages.find((stage) => stage.stageId === "verify")!;
  expect(verify.loopBacks >= 2).toBe(true);
  expect(verify.failed >= 1).toBe(true);
  expect(verify.attempts >= 3).toBe(true);
  expect(outcomes.loopBacks >= 2).toBe(true);
  expect(outcomes.verifyFailed >= 1).toBe(true);
  expect(outcomes.escalations >= 1).toBe(true);

  // The section draws those figures, each in the place the section names it.
  const section = screen.getByTestId("factory-outcomes");
  await expect(section).toBeVisible();
  await expect(section.getByRole("heading", "Outcomes")).toBeVisible();
  await expect(section.getByTestId("factory-outcomes-count")).toHaveText(`${outcomes.lanes} ${outcomes.lanes === 1 ? "lane" : "lanes"}`);
  await expect(section.getByTestId("factory-outcomes-loops")).toHaveText(outcomes.loopBacksPerLane === undefined ? "—" : String(outcomes.loopBacksPerLane));
  await expect(section.getByTestId("factory-outcomes-escalation")).toHaveText(percent(outcomes.escalationRate));
  await expect(section.getByTestId("factory-outcomes-verify")).toHaveText(outcomes.verifyAttempts === 0
    ? "—"
    : `${percent(outcomes.verifyRedRate)} (${outcomes.verifyFailed} of ${outcomes.verifyAttempts})`);
  await expect(section.getByTestId("factory-outcomes-shepherd")).toHaveText(String(outcomes.shepherdRounds));
  await expect(section.getByTestId("factory-outcomes-arena")).toHaveText(`${outcomes.arenaWinners} won · ${outcomes.arenaSplits} split`);
  await expect(section.getByTestId("factory-outcomes-spend")).toContainText(/\$\d/u);

  // One row per pipeline, the seeded built-in among them, carrying its stages' attempts, failures and loop-backs.
  const rows = section.getByTestId("factory-outcomes-pipeline");
  await expect(rows).toHaveCount(outcomes.pipelines.length);
  const builtinRow = await hui.contentOf('[data-testid="factory-outcomes-pipeline"][data-pipeline="default-sdlc"]');
  expect(builtinRow).toContain("default-sdlc");
  expect(builtinRow).toContain(`${verify.attempts} attempts`);
  expect(builtinRow).toContain(`${verify.loopBacks} loop-backs`);
  const verifyStage = await hui.contentOf('[data-testid="factory-outcomes-stage"][data-stage="verify"]');
  expect(verifyStage).toContain(`${verify.attempts} attempts`);
  expect(verifyStage).toContain(`${percent(verify.failedRate)} failed`);
  expect(verifyStage).toContain(`${verify.loopBacks} loop-backs`);

  // The section draws below Follow-ups, and none of it scrolls sideways on a phone.
  const followupsY = (await hui.rect('[data-testid="factory-followups"]'))!.y;
  const outcomesY = (await hui.rect('[data-testid="factory-outcomes"]'))!.y;
  expect(outcomesY > followupsY).toBe(true);
  expect(await hui.overflowsSideways()).toBe(false);
});
