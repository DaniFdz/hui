/** A finished model call's own metrics line reads its decode speed and its time to first token beside the output tokens
 * and the duration it already showed, and the disclosure under it names both rows (CHAT-033). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("a finished reply's metrics line reads its own speed and time to first token, and its disclosure names both", { tags: ["CHAT-033"], platforms: ["web"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const session = await hui.createSession({ title: "Measured reply" });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await hui.prompt(session, "Say something measurable E2E_SLOW_TTFT");
  await expect(transcript.getByText("Fixture response.")).toBeVisible();

  // The row's one line for its call: what it produced, how fast it wrote, and how long its first token took. All four
  // come from the same measurement the Settings → Models dialog reads, so the formats are the ones HUI prints there.
  const line = transcript.getByText(/^Completed in (?:\d+ ms|\d+s|\d+m \d+s) · \d+ output tokens? · \d+(?:\.\d)? tok\/s · (?:\d+\.\d+|\d+)s TTFT$/u);
  await expect(line).toBeVisible();
  // The disclosure under the line keeps the tokens, cache counts and cost, and names the two new rows.
  await line.tap();
  await expect(transcript.getByText("Decode speed", { exact: true })).toBeVisible();
  await expect(transcript.getByText("Time to first token", { exact: true })).toBeVisible();
  await expect(transcript.getByText("Output tokens", { exact: true })).toBeVisible();
});
