/** The folded rows an agent's suggest_task calls add to the end of its conversation: their titles and order, opening one
 * in place, copy and dismiss, and starting one in a new session or in this one (AGENT-045, AGENT-046, AGENT-047,
 * AGENT-049, AGENT-050). */
import { expect, type Screen } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";
import { expectChatTitle } from "../sess/chat-header.ts";

/** The activity trail a turn's stretch folds into: today's wording, or the count wording an older iOS build shows. */
const trail = /^(?:Work(?:ing|ed) for .*|Us(?:ing|ed) \d+ tools?(?: · .*)?|Reasoning|Thinking…)$/u;

type Suggestion = { title: string; problem: string; fix?: string };

/** The row without a fix, then the row that knows one: each is one turn of its own, recorded in that order, so the rows
 * read without a fix first, nearest the turn that recorded it. */
const NO_FIX: Suggestion = {
  title: "Investigate transcript jump after reconnect",
  problem: "After the event stream reconnects the transcript sometimes scrolls back to the top.\n\n- Seen twice with long sessions\n- Not reproduced on demand yet",
};
const WITH_FIX: Suggestion = {
  title: "Replace the native terminal switcher select",
  problem: "The terminal pane header still switches terminals with a native `<select>`.",
  fix: "Render it with `renderPicker`, as the panel selector already does.",
};

const suggest = (suggestion: Suggestion) =>
  `E2E_CALL:${Buffer.from(JSON.stringify({ name: "suggest_task", input: suggestion })).toString("base64url")}`;

/** The prompt a started suggestion sends (`taskSuggestionPrompt`), which is what its session's first turn holds. */
const promptOf = ({ title, problem, fix }: Suggestion) =>
  [`# ${title}`, "## Problem", problem, "## Proposed fix", fix || "Not known yet. Investigate and confirm the root cause before changing code."].join("\n\n");

/** How a turn or a row reads once Markdown renders it: code as the words it styles. */
const styled = (text: string) => text.replaceAll("`", "");

/** The one row a suggestion's title names: the row is a test id, so the same query reads on the web and on a phone. */
const row = (screen: Screen, title: string) => screen.getByTestId("suggested-task").filter({ hasText: title });

/** Opens a row in place. Its title is the disclosure's own line, so a tap on it folds or unfolds the row. */
const open = async (screen: Screen, title: string) => {
  await row(screen, title).getByText(title).tap();
  await expect(row(screen, title).getByRole("heading", { name: "Problem" })).toBeVisible();
};

/** A session with both rows, the fixed one recorded last so it sits nearest the composer. */
const suggested = async (hui: Hui, screen: Screen, title: string, group?: string) => {
  const session = await hui.createSession({ title, ...(group ? { group } : {}) });
  await hui.open(`/sessions/${session.id}`);
  await hui.prompt(session, suggest(NO_FIX));
  await expect(row(screen, NO_FIX.title)).toBeVisible();
  await hui.prompt(session, suggest(WITH_FIX));
  await expect(row(screen, WITH_FIX.title)).toBeVisible();
  return session;
};

test("each suggest_task call adds a folded row at the end of the transcript, oldest first, and the rows survive a reload", { tags: ["AGENT-045"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const rows = screen.getByTestId("suggested-task");
  const session = await hui.createSession({ title: "Suggested rows" });
  await hui.open(`/sessions/${session.id}`);
  await hui.prompt(session, suggest(NO_FIX));
  await expect(row(screen, NO_FIX.title)).toBeVisible();
  // The header counts what is pending, and the tray's pager is gone with its position counter.
  await expect(screen.getByLabel("1 suggested task")).toBeVisible();
  await expect(screen.getByRole("button", "Previous suggestion")).toHaveCount(0);
  await expect(screen.getByRole("button", "Next suggestion")).toHaveCount(0);
  await expect(screen.getByText(/^\d+\/\d+$/u)).toHaveCount(0);

  await hui.prompt(session, suggest(WITH_FIX));
  await expect(row(screen, WITH_FIX.title)).toBeVisible();
  await expect(screen.getByLabel("2 suggested tasks")).toBeVisible();
  // Both rows read at once, oldest first: the first call's row above the second's.
  await expect(rows).toHaveCount(2);
  await expect(rows).toContainText([NO_FIX.title, WITH_FIX.title]);
  // A row is a transcript row now, not an overlay in the chat's gutter: the transcript holds it, below the turn's last
  // message, so nothing of it can cover the composer.
  await expect(transcript.getByTestId("suggested-task")).toHaveCount(2);
  expect(await hui.drawn(".chat-gutter-stack")).toBe(false);
  const answered = transcript.getByText(/^tool answered: /u).last();
  await expect(answered).toBeVisible();
  const turnEnd = (await answered.boundingBox())!;
  const lastRow = (await row(screen, WITH_FIX.title).boundingBox())!;
  expect(lastRow.y).toBeGreaterThanOrEqual(turnEnd.y + turnEnd.height);

  // The call itself stays in the turn's activity disclosure.
  const used = transcript.getByText(trail);
  await expect(used).toHaveCount(2);
  await used.first().tap();
  await expect(transcript.getByRole("button", /^Used suggest task/u)).toHaveCount(2);
  await expect(transcript.getByRole("button", /^Used suggest task/u).first()).toBeVisible();

  await hui.reload();
  await expect(rows).toHaveCount(2);
  await expect(rows).toContainText([NO_FIX.title, WITH_FIX.title]);
  await expect(screen.getByLabel("2 suggested tasks")).toBeVisible();
});

test("opening a row in place reveals its directory, the problem and proposed fix as Markdown, folding it draws neither, and Copy task copies both", { tags: ["AGENT-046"] }, async ({ screen, hui }) => {
  await hui.clipboard();
  await suggested(hui, screen, "Suggestion details");
  const fixed = row(screen, WITH_FIX.title);
  const noFix = row(screen, NO_FIX.title);

  // A folded row draws its title and nothing else.
  await expect(fixed.getByRole("heading", { name: "Problem" })).toHaveCount(0);
  await open(screen, WITH_FIX.title);
  await expect(fixed.getByText(hui.workspace)).toBeVisible();
  await expect(fixed.getByRole("heading", { name: "Problem" })).toBeVisible();
  await expect(fixed.getByRole("heading", { name: "Proposed fix" })).toBeVisible();
  await expect(fixed.getByText(styled(WITH_FIX.problem))).toBeVisible();
  await expect(fixed.getByText(styled(WITH_FIX.fix!))).toBeVisible();
  await expect(fixed.getByText("Not known yet.")).toHaveCount(0);

  // A second row opens in place, without folding the first.
  await open(screen, NO_FIX.title);
  await expect(screen.getByTestId("suggested-task")).toHaveCount(2);
  await expect(fixed.getByRole("heading", { name: "Problem" })).toBeVisible();
  // A row whose agent gave no fix says so, and its Markdown problem renders as a list.
  await expect(noFix.getByText("Not known yet.")).toBeVisible();
  await expect(noFix.getByRole("list")).toHaveCount(1);
  await expect(noFix.getByText("Seen twice with long sessions")).toBeVisible();

  await noFix.getByRole("button", "Copy task").tap();
  await expect(noFix.getByRole("button", "Copied task")).toBeVisible();
  await expect.poll(() => hui.copied()).toBe(promptOf(NO_FIX));
  // "Copied task" is brief: the control reads Copy task again on its own.
  await expect(noFix.getByRole("button", "Copy task")).toBeVisible();

  // Folding the row draws both sections away again.
  await noFix.getByText(NO_FIX.title).tap();
  await expect(noFix.getByRole("heading", { name: "Problem" })).toHaveCount(0);
  await expect(noFix.getByRole("heading", { name: "Proposed fix" })).toHaveCount(0);
  await expect(noFix.getByText("Not known yet.")).toHaveCount(0);
});

test("Dismiss suggestion removes its row and the header's count, and the agent can withdraw its own row", { tags: ["AGENT-050"] }, async ({ screen, hui }) => {
  const session = await suggested(hui, screen, "Dismissed suggestions");
  await expect(screen.getByLabel("2 suggested tasks")).toBeVisible();

  await open(screen, WITH_FIX.title);
  await row(screen, WITH_FIX.title).getByRole("button", "Dismiss suggestion").tap();
  await expect(screen.getByTestId("suggested-task")).toHaveCount(1);
  await expect(row(screen, WITH_FIX.title)).toHaveCount(0);
  await expect(screen.getByLabel("1 suggested task")).toBeVisible();

  // A row being started is not dismissed: the operator's own control is disabled for as long as the start is in flight.
  await open(screen, NO_FIX.title);
  const start = await hui.intercept("POST", /\/suggestions\/[^/]+\/start$/u);
  await row(screen, NO_FIX.title).getByRole("button", "Start in a new session").tap();
  await start.arrived();
  await expect(row(screen, NO_FIX.title).getByRole("button", "Dismiss suggestion")).toBeDisabled();
  await start.reject(409, "That suggestion is already starting.");
  await expect(row(screen, NO_FIX.title).getByRole("button", "Dismiss suggestion")).toBeEnabled();
  await expect(row(screen, NO_FIX.title)).toBeVisible();

  // The row's own id is what the agent's dismiss_task names; the agent withdraws it from the same conversation.
  const remaining = await row(screen, NO_FIX.title).getAttribute("data-suggestion-id");
  await hui.prompt(session, `E2E_CALL:${Buffer.from(JSON.stringify({ name: "dismiss_task", input: { task_id: remaining, reason: "Superseded." } })).toString("base64url")}`);
  await expect(screen.getByTestId("suggested-task")).toHaveCount(0);
  await expect(screen.getByLabel(/suggested tasks?/u)).toHaveCount(0);
});

test("Start in this session sends the row as a new turn in the same conversation and removes it", { tags: ["AGENT-049"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  await suggested(hui, screen, "Started in this session");
  const url = await hui.url();
  await open(screen, WITH_FIX.title);

  await row(screen, WITH_FIX.title).getByRole("button", "More start options").tap();
  await screen.getByRole("menuitem", { name: "Start in this session" }).tap();

  await expect(row(screen, WITH_FIX.title)).toHaveCount(0);
  await expect(screen.getByTestId("suggested-task")).toHaveCount(1);
  expect(await hui.url()).toBe(url);
  await expectChatTitle(screen, "Started in this session");
  // The operator's own turn renders the row's Markdown, so the headings read without source markers.
  await expect(transcript.getByRole("heading", { name: WITH_FIX.title })).toBeVisible();
  await expect(transcript.getByRole("heading", { name: "Problem" })).toBeVisible();
  await expect(transcript.getByText(styled(WITH_FIX.problem))).toBeVisible();
  await expect(transcript.getByRole("heading", { name: "Proposed fix" })).toBeVisible();
  await expect(transcript.getByText(styled(WITH_FIX.fix!))).toBeVisible();
  await expect(transcript).not.toContainText(`# ${WITH_FIX.title}`);
  await expect(transcript).not.toContainText("## Problem");
  await expect(transcript).not.toContainText("## Proposed fix");
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
});

test("Start in a new session reads Starting…, keeps the row when it fails, then opens the new session with the row as its first turn", { tags: ["AGENT-047"] }, async ({ screen, hui }) => {
  // A session swap leaves the pane it came from on screen for a moment: the open conversation is the visible one.
  const transcript = screen.getByTestId("transcript", { visible: true });
  const source = await suggested(hui, screen, "Suggestion source", "Suggestion group");
  await open(screen, WITH_FIX.title);

  const start = await hui.intercept("POST", /\/suggestions\/[^/]+\/start$/u);
  await row(screen, WITH_FIX.title).getByRole("button", "Start in a new session").tap();
  await start.arrived();
  await expect(row(screen, WITH_FIX.title).getByText("Starting…")).toBeVisible();
  await start.reject(500, "Could not create the session.");
  await expect(screen.getByText("Could not create the session.")).toBeVisible();
  await expect(row(screen, WITH_FIX.title)).toBeVisible();
  expect(await hui.url()).toContain(`/sessions/${source.id}`);

  await row(screen, WITH_FIX.title).getByRole("button", "Start in a new session").tap();
  await expectChatTitle(screen, WITH_FIX.title);
  expect(await hui.url()).not.toContain(`/sessions/${source.id}`);
  // The new session's first turn is the row's prompt, rendered as its Markdown.
  await expect(transcript.getByRole("heading", { name: WITH_FIX.title })).toBeVisible();
  await expect(transcript.getByRole("heading", { name: "Problem" })).toBeVisible();
  await expect(transcript.getByText(styled(WITH_FIX.problem))).toBeVisible();
  await expect(transcript.getByRole("heading", { name: "Proposed fix" })).toBeVisible();
  await expect(transcript.getByText(styled(WITH_FIX.fix!))).toBeVisible();
  await expect(transcript).not.toContainText(`# ${WITH_FIX.title}`);
  await expect(transcript).not.toContainText("## Problem");
  await expect(transcript).not.toContainText("## Proposed fix");
  // The session lands in the row's directory and the source conversation's group; the chat header shows the group
  // only as an upper-cased label beside a status that moves, so the registry is what this reads.
  const created = (await hui.api<{ groups: { sessions: { id: string; title: string; cwd: string; group: string }[] }[] }>("GET", "/__hui/sessions"))
    .groups.flatMap(({ sessions }) => sessions).find(({ title }) => title === WITH_FIX.title);
  expect(created?.cwd).toBe(hui.workspace);
  expect(created?.group).toBe("Suggestion group");

  await hui.open(`/sessions/${source.id}`);
  // The started row left the source conversation and the row nobody started is still there to start.
  await expect(screen.getByTestId("suggested-task")).toHaveCount(1);
  await expect(row(screen, NO_FIX.title)).toBeVisible();
  await expect(row(screen, WITH_FIX.title)).toHaveCount(0);
});
