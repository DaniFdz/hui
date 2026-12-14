/** Parallel helpers vote on a question opened for them, and the Run status popover's Consensus section shows the
 * question, the round, the agreement, each option's votes (a helper's later vote replaces its earlier one) and the
 * dissenters' reasons (AGENT-083). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { openRunStatus } from "./run-status.ts";

const PANEL = "[data-testid=\"run-status\"]";

test("parallel helpers' votes, agreement and dissent show in Run status", { tags: ["AGENT-083"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Agent consensus" });
  await hui.open(`/sessions/${session.id}`);
  await hui.prompt(session, "E2E_AGENT_CONSENSUS");

  const popover = await openRunStatus(screen);
  await expect.poll(() => hui.contentOf(PANEL), { timeout: 90_000 }).toContain("2 of 3 agree");
  await expect.poll(() => hui.contentOf(PANEL)).toContain("Round 1 · 3 of 3 answered");

  const board = popover.getByTestId("agent-consensus");
  await expect(board).toBeVisible();
  const shown = await hui.textOf(board);
  expect(shown).toContain("Which fix should we ship?");
  expect(shown).toContain("Round 1 · 3 of 3 answered");
  expect(shown).toContain("2 of 3 agree");
  expect(shown).toContain("Architect");
  expect(shown).toContain("Verifier");
  expect(shown).toContain("Cost agent");
  expect(shown).toContain("Add the index");
  expect(shown).toContain("one migration");
  expect(shown).toContain("Paginate the list");
  expect(shown).toContain("no migration");
  const lower = shown.toLocaleLowerCase();
  expect(lower).toContain("dissent");
  expect(lower).toContain("cost agent · paginate the list: avoids a migration on the hot table");

  // Verifier voted Paginate the list first and then Add the index: only its latest vote counts, so the two
  // options hold 2 and 1 votes rather than 4 votes in all.
  expect(await hui.contentOf(`${PANEL} [data-option-id="option-1"] .chat-consensus__option-count`)).toBe("2 votes");
  expect(await hui.contentOf(`${PANEL} [data-option-id="option-2"] .chat-consensus__option-count`)).toBe("1 vote");
});
