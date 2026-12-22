/** The reworked Control Room: the questionnaire-backed Decisions card (three-part brief, stepper, option-bound proof
 * previews, 5-second undo and structured answers), Agent Lanes (30m task timeline), and expanded arrow-navigated
 * Follow-ups with "Start Factory task" (FACTORY-003, FACTORY-017). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { factoryDecision, factoryLane } from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

test("the Control Room draws the questionnaire Decisions card, 30m Agent Lanes, and expanded Follow-ups", { tags: ["FACTORY-003", "FACTORY-017"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.open("/factory");

  const reviewCenter = screen.getByTestId("factory-review-center");
  await expect(reviewCenter).toBeVisible();
  await expect(screen.getByTestId("factory-inbox")).toBeVisible();
  await expect(screen.getByLabel("Project filters")).toBeVisible();
  await expect(screen.getByTestId("factory-decision-card")).toHaveCount(1);

  // The strict three-part brief sits above the questionnaire, with a header link to the lane.
  const brief = screen.getByTestId("factory-decision-brief");
  await expect(brief).toContainText("What changed");
  await expect(brief).toContainText("Added the new inbox reader");
  await expect(brief).toContainText("Why blocked");
  await expect(brief).toContainText("Both candidates pass the suite");
  await expect(brief).toContainText("Recommended");
  await expect(brief).toContainText("Take B");
  await expect(screen.getByTestId("factory-decision-open-lane")).toBeVisible();

  // One card at a time with a compact stepper; a settled-only queue draws the empty state elsewhere.
  await expect(screen.getByTestId("factory-decision-stepper")).toBeVisible();
  await expect(screen.getByTestId("factory-decision-position")).toHaveText("1 of 1");
  await expect(screen.getByTestId("factory-decision-prev")).toBeDisabled();
  await expect(screen.getByTestId("factory-decision-next")).toBeDisabled();
  await expect(screen.getByTestId("factory-decision-skip")).toBeDisabled();

  // The card and its brief stay inside the Decisions card on desktop and phone, with nothing scrolling sideways.
  const card = screen.getByTestId("factory-decision-card");
  const cardFits = (mode: "wide" | "narrow") =>
    expect.poll(async () => {
      const center = await hui.rect(`[data-testid="factory-review-center"]`);
      const article = await hui.rect(`[data-testid="factory-decision-card"]`);
      const briefRect = await hui.rect(`[data-testid="factory-decision-brief"]`);
      const question = await hui.rect(`[data-testid="question-card"]`);
      if (!center || !article || !briefRect || !question) return { mode, missing: true };
      const edge = 1;
      return {
        mode,
        missing: false,
        cardInside: article.x >= center.x - edge && article.x + article.width <= center.x + center.width + edge
          && article.y + article.height <= center.y + center.height + edge,
        briefInside: briefRect.x >= article.x - edge && briefRect.x + briefRect.width <= article.x + article.width + edge,
        questionInside: question.x >= article.x - edge && question.x + question.width <= article.x + article.width + edge,
      };
    }, { message: `the decision card, brief and questionnaire stay inside the ${mode} Decisions card` })
      .toMatchObject({ missing: false, cardInside: true, briefInside: true, questionInside: true });
  const start = await hui.viewportSize();
  await cardFits("wide");
  await hui.phoneScreen();
  expect(await hui.overflowsSideways()).toBe(false);
  await cardFits("narrow");
  await hui.wideScreen(start.width, start.height);

  // The decision-level shared proof is the default, and an option's own preview takes over on selection.
  await expect(screen.getByTestId("question-preview")).toHaveAttribute("data-preview-kind", "image");
  await expect(screen.getByTestId("question-preview-image")).toBeAttached();
  const questionnaire = screen.getByTestId("question-card");
  await expect(questionnaire).toContainText("Which candidate should ship?");
  const option = (label: string) => questionnaire.getByTestId("question-option").filter({ hasText: label });
  await option("Candidate A").tap();
  await expect(screen.getByTestId("question-preview")).toHaveAttribute("data-preview-kind", "mermaid");
  await option("Candidate B").tap();
  await expect(screen.getByTestId("question-preview")).toHaveAttribute("data-preview-kind", "html");
  // The free-text row stays enabled on every options question.
  await expect(screen.getByTestId("question-free-text")).toBeEnabled();

  // Step through the multi-question card: proof kinds on the second question, then a text question.
  await questionnaire.getByRole("button", { name: /Next/u }).tap();
  await expect(questionnaire).toContainText("Which proof should the leader attach?");
  await expect(screen.getByTestId("question-preview")).toHaveAttribute("data-preview-kind", "image");
  await option("Video").tap();
  await expect(screen.getByTestId("question-preview")).toHaveAttribute("data-preview-kind", "video");
  await expect(screen.getByTestId("question-preview-video")).toBeAttached();
  await option("Markdown note").tap();
  await expect(screen.getByTestId("question-preview")).toHaveAttribute("data-preview-kind", "markdown");
  await expect(screen.getByTestId("question-preview")).toContainText("both suites are green");
  await questionnaire.getByRole("button", { name: /Next/u }).tap();
  await expect(questionnaire).toContainText("Anything to steer the leader by?");
  await questionnaire.getByRole("textbox").fill("Keep the rollout small.");

  // Answering queues a 5-second undo before the POST; Undo restores the card with its draft answers intact.
  const answering = await hui.intercept("POST", /\/__hui\/factory\/decisions\/decision-e2e\/answer$/u);
  await questionnaire.getByRole("button", { name: "Submit" }).tap();
  await expect(screen.getByTestId("factory-decision-undo")).toBeVisible();
  await expect(screen.getByTestId("factory-decision-undo")).toContainText("Answer queued");
  expect(answering.count()).toBe(0);
  await screen.getByTestId("factory-decision-undo-button").tap();
  await expect(screen.getByTestId("factory-decision-card")).toBeVisible();
  await expect(screen.getByTestId("factory-decision-undo")).toHaveCount(0);
  const restored = screen.getByTestId("question-card");
  await expect(restored.getByTestId("question-option").filter({ hasText: "Candidate B" })).toHaveAttribute("aria-checked", "true");
  await restored.getByRole("button", { name: /Next/u }).tap();
  await restored.getByRole("button", { name: /Next/u }).tap();
  await expect(restored.getByRole("textbox")).toHaveValue("Keep the rollout small.");

  // Submitting again commits after the undo window as the structured answer payload.
  await restored.getByRole("button", { name: "Submit" }).tap();
  await expect(screen.getByTestId("factory-decision-undo")).toBeVisible();
  await answering.arrived();
  const body = JSON.parse(answering.request().body) as { answers?: { header: string; selected: string[]; custom?: string }[] };
  expect(body.answers).toEqual([
    { header: "Candidate", selected: ["Candidate B"] },
    { header: "Proof", selected: ["Markdown note"] },
    { header: "Steer", selected: [], custom: "Keep the rollout small." },
  ]);
  await answering.answer(JSON.stringify({
    decision: factoryDecision({ status: "answered", answer: { answers: body.answers, answeredAt: "2026-12-17T10:05:00.000Z" } }),
    lane: factoryLane(),
  }));
  await expect(screen.getByTestId("factory-decision-card")).toHaveCount(0);

  const lanes = screen.getByTestId("factory-lanes");
  await expect(lanes).toBeVisible();
  await expect(screen.getByTestId("factory-tl-span")).toHaveText("Last 30m");
  const row = screen.getByTestId("factory-lane-row");
  await expect(row).toContainText("Ship the inbox");
  await expect(row).toContainText("E2E Factory");

  const followups = screen.getByTestId("factory-followups");
  await expect(followups).toBeVisible();
  await expect(followups).toContainText("Drop the legacy reader");
  await expect(followups.getByTestId("factory-followup-start-factory")).toBeVisible();
  await expect(followups.getByLabel("Previous follow-up")).toBeVisible();
  await expect(followups.getByLabel("Next follow-up")).toBeVisible();
  await expect(followups.getByLabel("Dismiss follow-up")).toBeVisible();
  // The answered card leaves the open queue, leaving the all-clear state when nothing else waits.
  await expect(card).toHaveCount(0);
});

test("the Decisions card's lane link opens the lane detail", { tags: ["FACTORY-004", "FACTORY-017"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.open("/factory");
  await screen.getByTestId("factory-decision-open-lane").tap();
  await expect(screen.getByTestId("factory-lane-detail")).toBeVisible();
  expect(await hui.url()).toMatch(/lane=lane-e2e/u);
  await screen.getByTestId("factory-lane-back").tap();
  await expect(screen.getByTestId("factory-control-room")).toBeVisible();
});

test("dismissing a follow-up keeps its card in place, dimmed, instead of collapsing it", { tags: ["FACTORY-003"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.open("/factory");

  const followups = screen.getByTestId("factory-followups");
  // The card walks the newer follow-up first; this test settles the older one, so the follow-up every other Factory
  // test starts from stays open and where it was.
  await expect(followups).toContainText("Drop the legacy reader");
  await followups.getByLabel("Next follow-up").tap();
  await expect(followups).toContainText("Tighten error retry");
  const dismiss = followups.getByLabel("Dismiss follow-up");
  await expect(followups.getByTestId("factory-followup-start-factory")).toBeVisible();
  // The card is the Control Room's last section, so it is scrolled to before anything is measured: a press that scrolled
  // would move the very boxes this proves never moved.
  await hui.scrollTo(followups, dismiss);

  const card = '[data-testid="factory-followup"]';
  const finished = '[data-testid="factory-finished"]';
  const box = async (selector: string) => {
    const rect = await hui.rect(selector);
    if (!rect) throw new Error(`no box for ${selector}`);
    return rect;
  };
  const boxOf = (name: string, rect: { x: number; y: number; width: number; height: number }) => ({ name, ...rect });
  const before = [boxOf("card", await box(card)), boxOf("finished", await box(finished))];

  await dismiss.tap();

  // The card is the same card, in the same box, with the same follow-up in it: it reads Dismissed and its controls rest.
  await expect(followups.getByTestId("factory-followup")).toHaveAttribute("data-status", "dismissed");
  await expect(followups.getByTestId("factory-followup")).toContainText("Tighten error retry");
  // The eyebrow is typed `Dismissed` and painted in capitals, the case the page reads it in.
  await expect(followups.getByTestId("factory-followup")).toContainText("DISMISSED");
  await expect(followups.getByTestId("factory-followup")).not.toContainText("FOLLOW-UP");
  await expect(followups.getByTestId("factory-followup-position")).toHaveText("2 / 2");
  await expect(followups.getByTestId("factory-followups-count")).toHaveText("1 open");
  await expect(followups.getByTestId("factory-followup-start-factory")).toBeDisabled();
  await expect(dismiss).toBeDisabled();
  await expect(screen.getByTestId("factory-action-notice")).toHaveCount(0);

  // Nothing the operator was looking at moved: not the card, and not the section above it either.
  await expect.poll(async () => [boxOf("card", await box(card)), boxOf("finished", await box(finished))], {
    message: "dismissing a follow-up leaves the card and every section above it exactly where they were",
  }).toEqual(before);

  // The same held card on a phone: it still reads Dismissed with its controls resting and nothing scrolls sideways.
  await hui.phoneScreen();
  await expect(followups.getByTestId("factory-followup")).toContainText("DISMISSED");
  await expect(followups.getByTestId("factory-followup")).toContainText("Tighten error retry");
  await expect(followups.getByTestId("factory-followup-start-factory")).toBeDisabled();
  await expect(followups.getByTestId("factory-followups-count")).toHaveText("1 open");
  expect(await hui.overflowsSideways()).toBe(false);
  await hui.wideScreen();

  // A Refresh is the Control Room as it stands, so the dismissed follow-up leaves the card then, and only then.
  await screen.getByTestId("factory-refresh").tap();
  await expect(followups).toContainText("Drop the legacy reader");
  await expect(followups.getByTestId("factory-followup-position")).toHaveText("1 / 1");
  await expect(followups.getByTestId("factory-followups-count")).toHaveText("1 open");
});
