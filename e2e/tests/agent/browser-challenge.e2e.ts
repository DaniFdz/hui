/** A page that answers with an antibot challenge instead of the page asked for: the navigation's result names the
 * vendor and tells the agent once not to reload or retry it, the agent's reply repeats both of those lines, and the turn
 * holds one browser call, so nothing reloaded its way deeper into the check. The fixture retries once when the hint is
 * missing, so the single call is proof that the hint arrived (AGENT-081). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

/** The activity trail a turn's stretch folds into: today's wording, or the count wording an older iOS build shows. */
const trail = /^(?:Work(?:ing|ed) for .*|Us(?:ing|ed) \d+ tools?(?: · .*)?|Reasoning|Thinking…)$/u;

test("an agent that lands on an antibot challenge is told once and does not reload", { tags: ["AGENT-081"], platforms: ["web"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const session = await hui.createSession({ title: "Antibot challenge" });
  await hui.open(`/sessions/${session.id}`);
  await hui.prompt(session, "E2E_BROWSER_CHALLENGE");
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible({ timeout: 120_000 });

  // The reply carries both lines the call reported: the vendor, what it served instead of the page, the instruction not
  // to reload or retry it, and the one handoff that clears it by hand — which the fixture only repeats when the result
  // actually carried them, so a hint that never reached the agent would have retried instead.
  const reply = transcript.getByText(/^The page was blocked: Blocked by antibot challenge \(cloudflare\):/u);
  await expect(reply).toContainText(
    "Blocked by antibot challenge (cloudflare): Cloudflare served a browser challenge instead of the page. Do not reload or retry in a loop; hand off once to the operator or use a non-browser source.",
  );
  await expect(reply).toContainText(
    "To clear it by hand, call handoff once with one sentence saying what the operator must do; HUI's browser keeps the cookies of the challenge they clear, so later calls pass. If a second block appears on the same attempt, stop there and report it instead of retrying.",
  );
  await expect(transcript.getByText("I stopped after one page; I did not reload and I did not try to get past the check.")).toBeVisible();

  // One browser call ran: the settled trail folds its rows, and it holds exactly one navigation of the fixture's host.
  await hui.scrollTo(transcript, transcript.getByText(trail));
  await transcript.getByText(trail).tap();
  await expect(transcript.getByRole("button", /^Opened 127\.0\.0\.1(?: .+)? (?:Done|Running)$/u)).toHaveCount(1);
  // Nothing retried: a reload would be a second browser row, and its label names the browser rather than a host, so
  // both the name a reload row carries today and the name one would carry if it named the host have to be absent.
  await expect(transcript.getByRole("button", /^(?:Reloaded|Used the browser)(?: 127\.0\.0\.1)?(?: .+)? (?:Done|Running)$/u)).toHaveCount(0);
});
