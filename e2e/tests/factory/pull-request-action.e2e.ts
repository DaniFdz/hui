/** Answering a card whose option names a GitHub action: the Control Room's one action banner says what GitHub did with
 * the lane's pull request, or why GitHub refused it (FACTORY-014). The gateway's own `gh` run is proven under
 * `server/factory/github-actions.test.ts`, `server/factory/engine.test.ts` and `server/routes/factory.test.ts`; the
 * answer route is answered here so the shared suite never reaches GitHub. */
import { expect, type Screen } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { factoryDecision, factoryLane } from "./fixtures.ts";

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

const PR_URL = "https://github.com/owner/repo/pull/42";

/** Answers the open card (picking Candidate B) and answers the gateway call with `action`, the GitHub outcome. */
async function approveWith(hui: Hui, screen: Screen, action: Record<string, unknown>): Promise<void> {
  const answering = await hui.intercept("POST", /\/__hui\/factory\/decisions\/decision-e2e\/answer$/u);
  const card = screen.getByTestId("question-card");
  await card.getByTestId("question-option").filter({ hasText: "Candidate B" }).tap();
  await card.getByRole("button", { name: /Next/u }).tap();
  await card.getByRole("button", { name: /Next/u }).tap();
  await card.getByRole("button", { name: "Submit" }).tap();
  await expect(screen.getByTestId("factory-decision-undo")).toBeVisible();
  await answering.arrived();
  await answering.answer(JSON.stringify({
    decision: factoryDecision({ status: "answered", answer: { optionId: "b", answeredAt: "2026-12-17T10:05:00.000Z" } }),
    lane: factoryLane(),
    action,
  }));
}

test("answering a merge card says on the page that GitHub merged the lane's pull request", { tags: ["FACTORY-014"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.open("/factory");
  await expect(screen.getByTestId("factory-control-room")).toBeVisible();

  await approveWith(hui, screen, {
    action: "merge", ok: true, prUrl: PR_URL, pullRequest: "owner/repo#42", state: "MERGED", draft: false, merged: true,
  });
  await expect(screen.getByTestId("factory-action-notice")).toHaveText("Merged owner/repo#42 on GitHub.");
  await expect(screen.getByTestId("factory-action-error")).toHaveCount(0);
});

test("a GitHub action the gateway could not take says why in the page's alert", { tags: ["FACTORY-014"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.open("/factory");
  await expect(screen.getByTestId("factory-control-room")).toBeVisible();

  await approveWith(hui, screen, {
    action: "merge", ok: false, prUrl: PR_URL, pullRequest: "owner/repo#42",
    error: "Pull request owner/repo#42 is not mergeable: the base branch policy prohibits the merge.",
  });
  await expect(screen.getByTestId("factory-action-error")).toContainText(
    "GitHub did not merge owner/repo#42: Pull request owner/repo#42 is not mergeable: the base branch policy prohibits the merge.",
  );
  await expect(screen.getByTestId("factory-action-notice")).toHaveCount(0);
});
