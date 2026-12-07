/** The agent's read-only screen tool (AGENT-079): refused while Settings → Tools → Screen is off, and one still of this
 * gateway's own display once it is on, left in the conversation it was taken in. */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const call = (name: string, input: Record<string, unknown>) =>
  `E2E_CALL:${Buffer.from(JSON.stringify({ name, input })).toString("base64url")}`;

test("the screen tool is refused while it is off, then answers one still the conversation keeps", { tags: ["AGENT-079"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const session = await hui.createSession({ title: "Screen tool" });
  await hui.open(`/sessions/${session.id}`);

  // Off by default: the call reaches the session's tool list and the gateway refuses it with the sentence that says
  // where to turn it on, which is the one the Settings row carries.
  await hui.prompt(session, call("screen", {}));
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible({ timeout: 120_000 });
  await expect(transcript.getByText(/The screen tool is off\. The operator can turn it on in Settings → Tools → Screen\./u)).toBeVisible();

  // On: the same call answers a still of the fixture display, and the image stays in this conversation.
  const settings = await hui.api<{ settings: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings.settings, screen: { enabled: true } });
  await hui.prompt(session, call("screen", {}));
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible({ timeout: 120_000 });
  await expect(transcript.getByText(/Captured this gateway's screen\. 480×300, read-only; nothing was stored\./u)).toBeVisible();
  // The picture itself is checked at the owning boundary (server/agent-tools/screen.test.ts): the row's sentence is only
  // written when a frame was captured and attached, so it proves the still crossed the tool, not a path.
});
