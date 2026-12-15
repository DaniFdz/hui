/** Tool calls show as cards: a shell command, a read's copied output, any other tool, and a failed call's error (CHAT-026, CHAT-068, CHAT-028, CHAT-029). */
import { expect, type Locator } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

const call = (verb: "CALL" | "HOLD", name: string, input: Record<string, unknown>) =>
  `E2E_${verb}:${Buffer.from(JSON.stringify({ name, input })).toString("base64url")}`;

/** Opens an activity trail's Steps fold, which waits closed behind its disclosure button: one tap, and the button's
 * own `aria-expanded` proves the fold opened, the assertion retrying until the page has caught up. */
const openSteps = async (trail: Locator) => {
  const summary = trail.getByTestId("activity-trail");
  await summary.tap();
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  await expect(trail.getByRole("group", "Steps")).toBeAttached();
};

const openSession = async (hui: Hui, title: string) => {
  const session = await hui.createSession({ title });
  await hui.open(`/sessions/${session.id}`);
  return session;
};

test("a command shows a bounded preview and opens to its output, state and copy", { tags: ["CHAT-026"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const send = screen.getByRole("button", "Send message");
  const transcript = screen.getByTestId("transcript");
  const trail = transcript.getByTestId("activity-trail-group");
  const idle = screen.getByLabel("Session status: Idle");
  await hui.clipboard();
  const session = await openSession(hui, "Command cards");
  await expect(idle).toBeVisible();

  const words = Array.from({ length: 50 }, (_, index) => `word${index}`).join(" ");
  const command = `cd '${hui.workspace}' && echo ${words}`;
  await hui.prompt(session, call("CALL", "bash", { command }));
  await expect(transcript.getByText(/^tool answered: /u)).toBeVisible();
  await expect(idle).toBeVisible();
  await hui.scrollTo(transcript, trail);
  await openSteps(trail);
  const row = transcript.getByRole("button", /^Ran echo word0/u);
  await hui.scrollTo(transcript, row);
  await row.tap();
  await expect(transcript.getByText(command).first()).toBeVisible();
  const output = transcript.getByText(words).last();
  await expect(output).toBeVisible();
  // The card's own outcome, not a footer's model metrics, which also read "Completed in …".
  await expect(screen.getByTestId("tool-call-body").getByText(/^Completed(?: in .*)?$/u)).toBeVisible();
  await hui.contextMenu(output);
  await screen.getByText("Copy as markdown").tap();
  await expect.poll(() => hui.copied()).toBe(`${words}\n`);

  await message.fill("E2E_COMMAND_RUNNING");
  await send.tap();
  await hui.provider.held();
  await hui.scrollTo(transcript, trail.last());
  await openSteps(trail.last());
  const live = transcript.getByRole("button", /^Running curl --silent/u);
  await hui.scrollTo(transcript, live);
  await live.tap();
  await expect(live).toHaveAttribute("aria-expanded", "true");
  // The opened card's own body is the one that says the command is still running: the row's own label reads "Running
  // curl --silent" too, so the body is read inside its own card.
  const liveBody = transcript.getByTestId("activity-trail-group").last().getByTestId("tool-call-body");
  await expect(liveBody).toBeVisible();
  await expect(liveBody.getByText("Running", { exact: true })).toBeVisible();
  await hui.provider.release();
  await expect(idle).toBeVisible();
  await expect(transcript.getByTestId("tool-call-body").getByText(/^Completed(?: in .*)?$/u)).toHaveCount(2);

  await openSession(hui, "Failed command");
  await message.fill("E2E_COMMAND_FAILURE");
  await send.tap();
  await expect(transcript.getByText("Tool complete")).toBeVisible();
  await expect(idle).toBeVisible();
  await hui.scrollTo(transcript, trail);
  await openSteps(trail);
  const failedCommand = transcript.getByRole("button", /^Ran false/u);
  await hui.scrollTo(transcript, failedCommand);
  await failedCommand.tap();
  await expect(transcript.getByText("false", { exact: true }).first()).toBeVisible();
  await expect(transcript.getByText("failed", { exact: true })).toBeVisible();
});

test("a read's output copies from its context menu", { tags: ["CHAT-068"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const trail = transcript.getByTestId("activity-trail-group");
  await hui.clipboard();
  await openSession(hui, "Read copy");
  await screen.getByLabel("Message").fill("E2E_RICH");
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByText("Tool complete")).toBeVisible();
  await hui.scrollTo(transcript, trail);
  await openSteps(trail);
  const read = transcript.getByRole("button", /^Read fixture\.txt/u);
  await hui.scrollTo(transcript, read);
  await read.tap();
  const content = transcript.getByText("Real SDK browser fixture", { exact: false });
  await hui.contextMenu(content);
  await screen.getByText("Copy as markdown").tap();
  await expect.poll(() => hui.copied()).toBe("Real SDK browser fixture\n");
});

test("another tool shows its state, input and output, with Copy output", { tags: ["CHAT-028"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const send = screen.getByRole("button", "Send message");
  const transcript = screen.getByTestId("transcript");
  const trail = transcript.getByTestId("activity-trail-group");
  const idle = screen.getByLabel("Session status: Idle");
  await hui.clipboard();
  await openSession(hui, "Other tools");
  await expect(idle).toBeVisible();

  await message.fill(call("HOLD", "fixture_echo", { text: "from the model" }));
  await send.tap();
  await hui.provider.held();
  await hui.scrollTo(transcript, trail);
  await openSteps(trail);
  const echo = transcript.getByRole("button", /^Using fixture echo/u);
  await hui.scrollTo(transcript, echo);
  await echo.tap();
  await expect(echo).toHaveAttribute("aria-expanded", "true");
  // The live summary line names the call it is on, and the open row names it too.
  await expect.poll(() => hui.contentOf(".chat-activity-trail__detail")).toBe("·Using fixture echo");
  await expect(echo).toBeVisible();
  await expect(transcript.getByText("Input")).toBeVisible();
  await hui.provider.release();
  await expect(idle).toBeVisible();
  await expect(trail.getByText("Used fixture echo")).toBeVisible();
  await expect(transcript.getByText("Input")).toBeVisible();
  await expect(transcript.getByText(/"text": "from the model"/u)).toBeVisible();
  await expect(transcript.getByText("Output")).toBeVisible();
  await expect(transcript.getByText("Extension tool executed: from the model")).toBeVisible();
  await hui.scrollTo(transcript, transcript.getByRole("button", "Copy output"));
  await transcript.getByRole("button", "Copy output").tap();
  await expect.poll(() => hui.copied()).toBe("Extension tool executed: from the model");

  await message.fill(call("CALL", "fixture_echo", { text: "" }));
  await send.tap();
  await expect(transcript.getByText(/^tool answered: /u).last()).toBeVisible();
  await expect(idle).toBeVisible();
  await hui.scrollTo(transcript, trail.last());
  // A settled card's Steps list starts closed, so its row is not on the screen yet, while an
  // earlier turn's row of the same name still is: open the newest card rather than look it up.
  await openSteps(trail.last());
  const empty = transcript.getByRole("button", /^Used fixture echo/u).last();
  await hui.scrollTo(transcript, empty);
  await empty.tap();
  await expect(transcript.getByText("No output")).toBeVisible();

  await openSession(hui, "Failed tool");
  await message.fill(call("CALL", "fixture_echo", { text: "fail" }));
  await send.tap();
  await expect(transcript.getByText(/^tool answered: /u)).toBeVisible();
  await expect(idle).toBeVisible();
  await hui.scrollTo(transcript, trail);
  await openSteps(trail);
  const failedTool = transcript.getByRole("button", /^Used fixture echo/u);
  await hui.scrollTo(transcript, failedTool);
  await failedTool.tap();
  await expect(transcript.getByText("Used fixture echo")).toBeVisible();
  await expect(transcript.getByText("Fixture echo failed on purpose.")).toBeVisible();
});

test("a failed tool call keeps its error live and after a reload", { tags: ["CHAT-029"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const trail = transcript.getByTestId("activity-trail-group");
  await openSession(hui, "Failed read");
  await screen.getByLabel("Message").fill("E2E_TOOL_FAILURE");
  await screen.getByRole("button", "Send message").tap();
  await expect(transcript.getByText("Tool complete")).toBeVisible();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

  for (const pass of ["live", "reloaded"]) {
    if (pass === "reloaded") await hui.reload();
    await hui.scrollTo(transcript, trail);
    await openSteps(trail);
    const read = transcript.getByRole("button", /^Read missing\.txt/u);
    await hui.scrollTo(transcript, read);
    await read.tap();
    await expect(transcript.getByText("failed", { exact: true })).toBeVisible();
    await expect(transcript.getByText("Tool error")).toBeVisible();
    await expect(transcript.getByText(/ENOENT.*missing\.txt/u)).toBeVisible();
  }
});
test("a generic tool card copies its Input and Output separately and folds a long output with Show all", { tags: ["CHAT-023"] }, async ({ screen, hui }) => {
  const message = screen.getByLabel("Message");
  const send = screen.getByRole("button", "Send message");
  const transcript = screen.getByTestId("transcript");
  const trail = transcript.getByTestId("activity-trail-group");
  const idle = screen.getByLabel("Session status: Idle");
  await hui.clipboard();
  await openSession(hui, "Generic tool blocks");
  await expect(idle).toBeVisible();

  await message.fill(call("HOLD", "fixture_echo", { text: "from the model" }));
  await send.tap();
  await hui.provider.held();
  await hui.scrollTo(transcript, trail);
  const echo = transcript.getByRole("button", /^Using fixture echo/u);
  if (!(await echo.isVisible())) await trail.getByTestId("activity-trail").tap();
  await hui.scrollTo(transcript, echo);
  await echo.tap();
  await expect(transcript.getByText("Input")).toBeVisible();
  await hui.provider.release();
  await expect(idle).toBeVisible();
  await expect(transcript.getByText("Used fixture echo")).toBeVisible();
  await expect(transcript.getByText("Output")).toBeVisible();
  await expect(transcript.getByText(/"text": "from the model"/u)).toBeVisible();
  await expect(transcript.getByText("Extension tool executed: from the model")).toBeVisible();
  const copyInput = transcript.getByRole("button", "Copy input");
  await hui.scrollTo(transcript, copyInput);
  await copyInput.tap();
  await expect.poll(() => hui.copied()).toBe('{\n  "text": "from the model"\n}');
  const copyOutput = transcript.getByRole("button", "Copy output");
  await hui.scrollTo(transcript, copyOutput);
  await copyOutput.tap();
  await expect.poll(() => hui.copied()).toBe("Extension tool executed: from the model");

  // A block taller than its cap folds behind Show all and comes back with Show less.
  const lines = Array.from({ length: 24 }, (_, index) => `line-${index + 1}`).join("\n");
  await message.fill(call("CALL", "fixture_echo", { text: lines }));
  await send.tap();
  await expect(transcript.getByText(/^tool answered: /u).last()).toBeVisible();
  await expect(idle).toBeVisible();
  await hui.scrollTo(transcript, trail.last());
  await trail.last().getByTestId("activity-trail").tap();
  const newest = transcript.getByRole("button", /^Used fixture echo/u).last();
  await hui.scrollTo(transcript, newest);
  await newest.tap();
  await expect(transcript.getByText("Output").last()).toBeVisible();
  const showAll = transcript.getByRole("button", "Show all");
  await hui.scrollTo(transcript, showAll);
  await expect(showAll).toBeVisible();
  await showAll.tap();
  await expect(transcript.getByRole("button", "Show less")).toBeVisible();
  await expect(transcript.getByText(/^Extension tool executed: [\s\S]*line-24/u)).toBeVisible();
  const showLess = transcript.getByRole("button", "Show less");
  await hui.scrollTo(transcript, showLess);
  await showLess.tap();
  await expect(transcript.getByRole("button", "Show all")).toBeVisible();
});
