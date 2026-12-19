/** The managed browser driven by an agent in steps calls and handoffs: a sequence of dependent steps in one call, with
 * the failures that name themselves, and the tab a person takes over until Continue, its timeout or the browser
 * stopping underneath it (AGENT-064, AGENT-065). */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { backToChat, openWork } from "../work/work-views.ts";

const browserCall = (input: Record<string, unknown>) =>
  `E2E_CALL:${Buffer.from(JSON.stringify({ name: "browser", input })).toString("base64url")}`;

test("a dependent browser flow runs as one steps call that lists every step and names a failing one", { tags: ["AGENT-064"], platforms: ["web"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const idle = screen.getByLabel("Session status: Idle");
  const session = await hui.createSession({ title: "Browser steps" });
  await hui.open(`/sessions/${session.id}`);
  await hui.prompt(session, "E2E_BROWSER_STEPS");
  // The chat is Idle before the prompt's run starts, so the flow's own card is what says it ran and ended.
  await expect(transcript.getByText(/^The flow ran in one call:/u)).toBeVisible({ timeout: 120_000 });
  await expect(idle).toBeVisible({ timeout: 120_000 });

  // The one call reports every step in order with what it did, and the card says a sequence ran.
  const steps = [
    transcript.getByText(/^type: Typed 12 characters into e\d+ \(textbox "Name"\)\.$/u),
    transcript.getByText(/^click: Clicked e\d+ \(button "Greet"\)\.$/u),
    transcript.getByText(/^wait: /u),
  ];
  const tops: number[] = [];
  for (const step of steps) {
    await expect(step).toBeVisible();
    tops.push((await step.boundingBox())!.y);
  }
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  await expect(transcript.getByText("Ran a sequence of steps")).toBeVisible();

  // A failing step names itself and the steps that already ran.
  await hui.prompt(session, browserCall({ action: "steps", steps: [{ kind: "type", ref: "e1", text: "x" }, { kind: "click", ref: "e99" }] }));
  await expect(transcript.getByText(/Step 2 \(click\) failed: Ref e99 is not in tab t\d+'s latest snapshot/u)).toBeVisible();
  await expect(transcript.getByText(/Steps that ran: 1\. type: Typed 1 character into e\d+ \(textbox "Name"\)\./u)).toBeVisible();

  // A navigation retires the refs the earlier snapshot handed out, so a later step using one fails.
  const page = await hui.textOf(transcript.getByText(/^http:\/\/127\.0\.0\.1:\d+\/browser-fixture$/u).first());
  await hui.prompt(session, browserCall({ action: "navigate", url: page }));
  await expect(idle).toBeVisible({ timeout: 60_000 });
  await hui.prompt(session, browserCall({ action: "steps", steps: [{ kind: "click", ref: "e1" }] }));
  await expect(transcript.getByText(/Step 1 \(click\) failed: Ref e1 is not in tab t\d+'s latest snapshot/u)).toBeVisible({ timeout: 60_000 });
});

test("an agent hands its tab to the operator, and the wait ends on Continue, on its timeout or when the browser stops", { tags: ["AGENT-065"], platforms: ["web"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const idle = screen.getByLabel("Session status: Idle");
  const pane = screen.getByRole("complementary", "Work pane");
  const session = await hui.createSession({ title: "Browser handoff" });
  await hui.open(`/sessions/${session.id}`);
  const instruction = "Type your name into the Name field and click Greet, then press I'm done — continue.";
  await hui.prompt(session, "E2E_BROWSER_HANDOFF");

  // The chat's card says whose turn it is, with the agent's instruction and the way to take over.
  const waiting = /Your turn\. Type your name into the Name field/u;
  await expect(transcript.getByText(waiting)).toBeVisible({ timeout: 120_000 });
  await expect(transcript.getByText(waiting)).toContainText(instruction);
  const takeOver = transcript.getByRole("button", "Take over");
  await expect(takeOver).toBeVisible();
  await takeOver.tap();
  // On a phone Take over opens the browser view as the screen's one destination, where the web opens it beside the chat.
  await expect(pane.getByText("You have control; the agent waits.")).toBeVisible();
  await expect(pane.getByText(waiting)).toContainText(instruction);
  await expect(pane.getByText("Your turn", { exact: true })).toBeVisible();

  // The operator's own pointer and keys reach the page: the field, then the button that submits it.
  const frame = screen.getByLabel("Your turn: the agent is waiting");
  await frame.tap();
  await hui.type("Operator");
  await hui.keyboard.down("Tab");
  await hui.keyboard.up("Tab");
  await hui.keyboard.down("Enter");
  await hui.keyboard.up("Enter");
  await screen.getByRole("button", "I'm done — continue").tap();

  // The tab stays open and the agent has it back: the badge is Live again, with the mode as its spoken name.
  await expect(screen.getByRole("status", { name: /^(Live|Idle) · headless$/u })).toBeVisible();
  // A phone shows the chat or the browser view, never both, so the chat comes back before its transcript is read.
  await backToChat(screen);

  // Continue returns the page as the operator left it, which is what the agent reports next.
  await expect(transcript.getByText(/^The operator finished in the browser:/u)).toContainText("Hello, Operator! Typed by the operator.", { timeout: 120_000 });
  await expect(idle).toBeVisible();
  await expect(transcript.getByText(waiting)).toBeHidden();
  // Returning from the phone's browser destination can leave the chat at its top; come back to the live edge.
  const latest = screen.getByRole("button", "Scroll to latest");
  if (await latest.count()) await latest.tap();

  // A wait nobody answers ends after its own timeout.
  const second = /Your turn\. Finish the page yourself/u;
  await hui.prompt(session, browserCall({ action: "handoff", message: "Finish the page yourself.", timeoutMs: 10_000 }));
  await expect(transcript.getByText(second)).toBeVisible({ timeout: 60_000 });
  await expect(transcript.getByText(/did not take over tab t\d+ within 10 seconds/u)).toBeVisible({ timeout: 60_000 });
  await expect(transcript.getByText(second)).toBeHidden();

  // The browser stopping under the wait ends it too.
  await hui.prompt(session, browserCall({ action: "handoff", message: "Finish the page yourself.", timeoutMs: 300_000 }));
  await openWork(screen, "Browser");
  await expect(pane.getByText(second)).toBeVisible();
  await hui.open("/settings/tools");
  await screen.getByRole("button", "Stop").tap();
  await hui.open(`/sessions/${session.id}`);
  await expect(transcript.getByText(/The managed browser stopped while the operator had tab t\d+\./u)).toBeVisible({ timeout: 60_000 });
});
