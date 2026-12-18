/**
 * The fixture worlds' capability checks: each world is another disposable gateway started by the checkout's own
 * visual-verification launcher with the flag that seeds it (`world.ts`), which is what the suite's single launcher
 * cannot be reconfigured into per test. Proven here, not in `e2e/tests/**`, because they check what the fixture can
 * drive: a Jira world makes a session's row carry its linked work item's key, status and summary (BOARD-033).
 */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("hui.world('jira') starts a gateway whose Jira is connected, so a linked session's row carries its work item's key, status and summary", { tags: ["BOARD-033"], platforms: ["web"] }, async ({ screen, hui }) => {
  const world = await hui.world("jira");
  const session = await world.createSession({ title: "Linked to CI-1" });
  // The dialog's own call: store the reference, then read what Jira answers for it.
  await world.api("POST", `/__hui/sessions/${session.id}/jira/link`, { key: "CI-1" });
  // The facts come from the fake Jira, not from the key alone: its search finds the work item with its status and summary.
  const found = await world.api<{ issues: { key: string; summary: string; status?: string }[] }>("GET", "/__hui/jira/issues?query=CI-1");
  const issue = found.issues.find((candidate) => candidate.key === "CI-1");
  expect(issue?.summary).toBe("Pipeline reliability");
  expect(issue?.status).toBe("In Progress");

  await hui.open(`${world.url}/`);
  await expect(screen.getByRole("link", { name: /^Linked to CI-1, status idle, tool \w+, Jira CI-1, in progress: Pipeline reliability$/u })).toBeVisible();
});
