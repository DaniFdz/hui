/** A large successful bash result is previewed with a Full output link to the stored text (CHAT-106). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const call = (name: string, input: Record<string, unknown>) =>
  `E2E_CALL:${Buffer.from(JSON.stringify({ name, input })).toString("base64url")}`;

const LARGE_COMMAND = `node -e "const lines = []; for (let i = 1; i <= 400; i += 1) lines.push(i === 1 ? 'SPILL_HEAD_LINE' : i === 400 ? 'SPILL_TAIL_LINE' : i === 200 ? 'SPILL_MIDDLE_LINE' : 'tool output line ' + i + ' ' + 'x'.repeat(40)); console.log(lines.join('\\n'));"`;

test("a large command result is previewed with a Full output link to the stored text", { tags: ["CHAT-106"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const trail = transcript.getByTestId("activity-trail-group");
  const idle = screen.getByLabel("Session status: Idle");
  const session = await hui.createSession({ title: "Stored tool output" });
  await hui.open(`/sessions/${session.id}`);
  await expect(idle).toBeVisible();
  await screen.getByLabel("Message").fill(call("bash", { command: LARGE_COMMAND }));
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByText(/^tool answered: \[HUI stored this bash result:/u)).toBeVisible();
  await expect(idle).toBeVisible();
  await hui.scrollTo(transcript, trail);
  const summary = trail.getByTestId("activity-trail");
  await summary.tap();
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  const row = transcript.getByRole("button", /^Ran node -e/u);
  await hui.scrollTo(transcript, row);
  await row.tap();
  const output = transcript.getByTestId("tool-call-output");
  await expect(output).toContainText("SPILL_HEAD_LINE");
  await expect(output).toContainText("SPILL_TAIL_LINE");
  await expect(output).not.toContainText("tool output line 200 SPILL_MIDDLE_LINE");
  const link = transcript.getByRole("link", /^Full output \(/u);
  await hui.scrollTo(transcript, link);
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", new RegExp(`^/__hui/sessions/${session.id}/tool-outputs/out_[0-9a-f]{16}$`, "u"));
});
