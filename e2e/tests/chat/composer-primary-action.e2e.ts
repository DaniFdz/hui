/** The composer spends one primary action, and it is always the thing the operator came to do: the conversation's live
 * call while the draft is empty, Send once it holds words, Stop while a run streams with nothing to send and the steer
 * control while it streams with something (CHAT-004). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("the composer's one primary action is the call, Send, Stop or Steer, and never a second control", { tags: ["CHAT-004"], platforms: ["web"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const idle = screen.getByLabel("Session status: Idle");
  const transcript = screen.getByTestId("transcript");
  const slot = screen.getByTestId("composer-primary-action");
  const slotButtons = () => slot.getByRole("button");

  const session = await hui.createSession({ title: "One primary action" });
  await hui.open(`/sessions/${session.id}`);
  await expect(idle).toBeVisible();
  // An empty draft in a conversation that can be called leaves the slot to the call: there is no Send to press at all,
  // not even a disabled one.
  await expect(slot).toHaveAttribute("data-state", "live");
  await expect(slot.getByTestId("live-voice-button")).toBeVisible();
  await expect(screen.getByRole("button", "Send message")).toHaveCount(0);
  await expect(slotButtons()).toHaveCount(1);

  // Words take it as Send, and clearing them gives it back to the call.
  await message.fill("A turn to keep");
  await expect(slot).toHaveAttribute("data-state", "send");
  await expect(slot.getByRole("button", "Send message")).toBeVisible();
  await expect(slotButtons()).toHaveCount(1);
  await message.fill("");
  await expect(slot).toHaveAttribute("data-state", "live");
  await message.fill("A turn to keep");
  await slot.getByRole("button", "Send message").tap();
  await expect(transcript.getByText("Fixture response.")).toBeVisible();
  await expect(idle).toBeVisible();

  // While a run streams and the draft is empty, the same one control is Stop, and something to send turns it into the
  // steer control — never a row of two.
  await message.fill("E2E_REPLAY");
  await slot.getByRole("button", "Send message").tap();
  await hui.provider.held();
  await expect(slot).toHaveAttribute("data-state", "stop");
  await expect(slot.getByRole("button", "Stop")).toBeVisible();
  await expect(screen.getByRole("button", "Send message")).toHaveCount(0);
  await expect(slotButtons()).toHaveCount(1);
  await message.fill("Steer this into the run");
  await expect(slot).toHaveAttribute("data-state", "send");
  await expect(slot.getByRole("button", "Steer message; touch and hold to enqueue")).toBeVisible();
  await expect(slotButtons()).toHaveCount(1);
  await message.fill("");
  await expect(slot).toHaveAttribute("data-state", "stop");
  await hui.provider.release();
  await expect(idle).toBeVisible();

  // Stop ends a run: the session returns to Idle, Stop disappears, the slot is the call again and the next message is
  // answered normally.
  await message.fill("E2E_ABORT");
  await slot.getByRole("button", "Send message").tap();
  await expect(transcript.getByText("Abort prefix", { exact: false })).toBeVisible();
  await expect(slot).toHaveAttribute("data-state", "stop");
  await slot.getByRole("button", "Stop").tap();
  await expect(idle).toBeVisible();
  await expect(screen.getByRole("button", "Stop")).toBeHidden();
  await expect(slot).toHaveAttribute("data-state", "live");
  await message.fill("Answered after the stop");
  await slot.getByRole("button", "Send message").tap();
  await expect(transcript.getByText("Answered after the stop")).toBeVisible();
  await expect(transcript.getByText("Fixture response.")).toHaveCount(2);
  await expect(idle).toBeVisible();
});
