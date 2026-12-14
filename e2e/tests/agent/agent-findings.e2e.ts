/** Parallel helpers report progress and findings into the Run status popover's Findings section: the batch summary,
 * each helper's current step, the agent filter, the newest-first live feed, and a location opening Files (AGENT-082). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { openRunStatus } from "./run-status.ts";

const PANEL = "[data-testid=\"run-status\"]";

test("parallel helpers' findings, filtering and file location show in Run status", { tags: ["AGENT-082"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Agent findings" });
  await hui.open(`/sessions/${session.id}`);
  await hui.prompt(session, "E2E_AGENT_FINDINGS");

  const popover = await openRunStatus(screen);
  await expect.poll(() => hui.contentOf(PANEL), { timeout: 90_000 }).toContain("Session index misses archived rows");
  await expect.poll(() => hui.contentOf(PANEL)).toContain("Guide shows the old route");

  const findings = popover.getByTestId("agent-findings");
  await expect(findings).toBeVisible();
  const shown = await hui.textOf(findings);
  expect(shown).toContain("4 of 4 checks · 1 warning · 1 note");
  expect(shown).toContain("Reviewer");
  expect(shown).toContain("Checked the call sites");
  expect(shown).toContain("Verifier");
  expect(shown).toContain("Ran the suite");
  const lower = shown.toLocaleLowerCase();
  expect(lower).toContain("warning");
  expect(lower).toContain("note");
  expect(shown).toContain("fixture.txt:1");
  expect(shown.indexOf("Guide shows the old route")).toBeLessThan(shown.indexOf("Session index misses archived rows"));

  // The helper row filters its own findings out and back in.
  const verifier = findings.getByRole("button", { name: /^Verifier/u });
  await expect(verifier).toHaveAttribute("aria-pressed", "true");
  await verifier.tap();
  await expect(verifier).toHaveAttribute("aria-pressed", "false");
  await expect(findings.getByText("Guide shows the old route")).toBeHidden();
  await expect(findings.getByText("Session index misses archived rows")).toBeVisible();
  await verifier.tap();
  await expect(findings.getByText("Guide shows the old route")).toBeVisible();

  // The finding's location opens the file at its line in the Files view.
  const link = findings.getByRole("link", "Open fixture.txt at line 1 in Files");
  await expect(link).toBeVisible();
  await link.tap();
  await expect(screen.getByRole("tab", "fixture.txt")).toBeVisible();
});
