/** A dropped session stream keeps the draft and holds sending until the stream is back, then the transcript catches up; a runtime that exited stops the stream (CHAT-016). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

test("a dropped stream keeps the draft and holds sending until it is back, and an exited runtime stops the stream", { tags: ["CHAT-016"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  // The draft's source: the form field keeps it across a dropped stream; the visible editor draws markers away.
  const wire = screen.getByTestId("chat-composer-shell", { visible: true }).getByTestId("composer-markdown");
  const send = screen.getByRole("button", "Send message");
  const transcript = screen.getByTestId("transcript");
  const reconnecting = screen.getByText("Reconnecting…");

  const session = await hui.createSession({ title: "Dropped stream" });
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await hui.streamOpen();
  const reconnect = await hui.intercept("POST", /\/__hui\/sessions\/[^/]+\/connect$/u);
  await hui.dropStreams();
  await reconnect.arrived();
  await expect(reconnecting).toBeVisible();
  await message.fill("Written while away");
  await expect(send).toBeDisabled();
  await hui.prompt(session, "Sent from elsewhere");

  await reconnect.deliver();
  await expect(transcript.getByText("Sent from elsewhere")).toBeVisible();
  await expect(transcript.getByText("Fixture response.")).toBeVisible();
  await expect(reconnecting).toBeHidden();
  await expect(wire).toHaveValue("Written while away");
  await send.tap();
  await expect(transcript.getByText("Written while away")).toBeVisible();
  await expect(transcript.getByText("Fixture response.")).toHaveCount(2);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await expect(screen.getByRole("button", "Dismiss notification")).toBeHidden();

  const worker = await hui.createSession({ title: "Exited runtime", tool: "pi" });
  await hui.open(`/sessions/${worker.id}`);
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await message.fill("Kept through the exit");
  await hui.exitRuntimes();
  await expect(screen.getByText("The runtime exited — this session is no longer streaming.")).toBeVisible();
  await expect(wire).toHaveValue("Kept through the exit");});
