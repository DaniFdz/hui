/** An agent's ask_user_question call opens one card at the end of the transcript, and what the operator picks, types, slides or declines reaches the agent (AGENT-001, AGENT-002, AGENT-003, AGENT-004, AGENT-006, AGENT-009, AGENT-010, AGENT-011, AGENT-074). */
import { expect, type Locator, type Screen } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

/** The activity trail a turn's stretch folds into: today's wording, or the count wording an older iOS build shows. */

type Question = { header: string; question: string; multiSelect?: boolean; options: { label: string; description: string; preview?: string; previewHtml?: string }[] };

const ask = (...calls: Question[][]) =>
  `E2E_CALL:${Buffer.from(JSON.stringify(calls.map((questions) => ({ name: "ask_user_question", input: { questions } })))).toString("base64url")}`;

/** One call with questions of any input: a slider or a long text has no options to type here. */
const askWith = (questions: Record<string, unknown>[]) =>
  `E2E_CALL:${Buffer.from(JSON.stringify({ name: "ask_user_question", input: { questions } })).toString("base64url")}`;

const DATABASE: Question = {
  header: "Database",
  question: "Which database should the service use?",
  options: [
    { label: "Postgres", description: "Relational, already deployed." },
    { label: "SQLite", description: "One file, no server." },
  ],
};

const box = async (target: Locator) => (await target.boundingBox())!;

const openSession = async (hui: Hui, title: string) => {
  const session = await hui.createSession({ title });
  await hui.open(`/sessions/${session.id}`);
  return session;
};

const asked = async (hui: Hui, screen: Screen, title: string, prompt: string) => {
  const session = await openSession(hui, title);
  await expect(screen.getByLabel("Message")).toBeVisible();
  await hui.prompt(session, prompt);
};

test("one question's card takes a pick or typed text and leaves a summary", { tags: ["AGENT-001"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const card = screen.getByTestId("question-card");
  const option = (label: string) => card.getByTestId("question-option").filter({ hasText: label });
  const submit = card.getByRole("button", "Submit");
  await asked(hui, screen, "One question", ask([DATABASE]));

  await expect(screen.getByLabel("Session status: Waiting for your answer")).toBeVisible();
  await expect(card).toHaveCount(1);
  // The card is the transcript's own last row, where it scrolls with the conversation.
  await expect(transcript.getByTestId("question-card")).toBeVisible();
  // Both boxes are read in one polled read: a single read can sample the layout before the transcript has laid the card out above the composer.
  await expect.poll(async () => {
    const row = await box(card);
    const composer = await box(screen.getByLabel("Message"));
    return composer.y - (row.y + row.height);
  }, { message: "the question card is the transcript's last row, ending above the composer" }).toBeGreaterThanOrEqual(0);
  await expect(card.getByText("Database")).toBeVisible();
  await expect(card.getByText("1/1")).toBeVisible();
  await expect(card.getByText("Which database should the service use?")).toBeVisible();
  await expect(option("Postgres").getByText("Relational, already deployed.")).toBeVisible();
  await expect(option("Postgres").getByText("1")).toBeVisible();
  await expect(option("SQLite").getByText("One file, no server.")).toBeVisible();
  await expect(option("SQLite").getByText("2")).toBeVisible();
  await expect(card.getByPlaceholder("Type something…")).toBeVisible();
  await expect(card.getByText("3")).toBeVisible();
  await expect(submit).toBeDisabled();

  await option("Postgres").tap();
  await expect(option("Postgres")).toBeChecked();
  await expect(submit).toBeEnabled();
  await option("SQLite").tap();
  await expect(option("SQLite")).toBeChecked();
  await expect(option("Postgres")).toBeChecked({ checked: false });
  await card.getByLabel("Your own answer").fill("MySQL, as the team knows it");
  await expect(option("SQLite")).toBeChecked({ checked: false });
  await submit.tap();

  // The questions went, and the card keeps one row saying what was recorded.
  await expect(card.getByTestId("question-option")).toHaveCount(0);
  await expect(card.getByTestId("question-resolved")).toHaveText("Answer sent MySQL, as the team knows it");
  await expect(transcript.getByText('tool answered: User has answered your questions: "Which database should the service use?"="MySQL, as the team knows it". You can now continue with the user\'s answers in mind.')).toBeVisible();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  const summary = transcript.getByLabel("Your answers");
  await expect(summary.getByText("Database")).toBeVisible();
  await expect(summary.getByText("MySQL, as the team knows it")).toBeVisible();

  await asked(hui, screen, "Typed answer", ask([DATABASE]));
  await expect(submit).toBeDisabled();
  await card.getByLabel("Your own answer").fill("DynamoDB");
  await expect(submit).toBeEnabled();
});

const SCOPE: Question = {
  header: "Scope",
  question: "What should the first release cover?",
  options: [
    { label: "Reading", description: "List and show only." },
    { label: "Writing", description: "Create and edit too." },
  ],
};
const DEPLOY: Question = {
  header: "Deploy",
  question: "Where should it run first?",
  options: [
    { label: "Staging", description: "Behind the VPN." },
    { label: "Production", description: "Public." },
  ],
};
const NOTES: Question = {
  header: "Notes",
  question: "Anything else to keep in mind?",
  options: [
    { label: "Nothing", description: "Go ahead." },
    { label: "Later", description: "I'll say when." },
  ],
};

test("four questions step through one card whose progress, Next and Back keep the answers", { tags: ["AGENT-002"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const card = screen.getByTestId("question-card");
  const option = (label: string) => card.getByTestId("question-option").filter({ hasText: label });
  await asked(hui, screen, "Four questions", ask([SCOPE, DATABASE, DEPLOY, NOTES]));

  await expect(card.getByText("Interactive questionnaire")).toBeVisible();
  await expect(card.getByText("STEP 1 OF 4")).toBeVisible();
  await expect(card.getByText("What should the first release cover?")).toBeVisible();
  await expect(card.getByText("Which database should the service use?")).toBeHidden();
  await option("Writing").tap();

  await card.getByRole("button", "Next").tap();
  await expect(card.getByText("STEP 2 OF 4")).toBeVisible();
  await card.getByLabel("Your own answer").fill("CockroachDB");
  await card.getByRole("button", "Back").tap();
  await expect(card.getByText("STEP 1 OF 4")).toBeVisible();
  await expect(option("Writing")).toBeChecked();
  await card.getByRole("button", "Next").tap();
  await expect(card.getByLabel("Your own answer")).toHaveValue("CockroachDB");
  await card.getByRole("button", "Next").tap();
  await expect(card.getByText("Where should it run first?")).toBeVisible();
  await card.getByRole("button", "Next").tap();
  await expect(card.getByText("STEP 4 OF 4")).toBeVisible();
  await expect(card.getByRole("button", "Next")).toBeHidden();
  await card.getByRole("button", "Submit").tap();

  await expect(transcript.getByText('tool answered: User has answered your questions: "What should the first release cover?"="Writing". "Which database should the service use?"="CockroachDB". You can now continue with the user\'s answers in mind.')).toBeVisible();
  const summary = transcript.getByLabel("Your answers");
  await expect(summary.getByText("Writing")).toBeVisible();
  await expect(summary.getByText("CockroachDB")).toBeVisible();
  await expect(summary.getByText("Deploy")).toBeHidden();
  await expect(summary.getByText("Notes")).toBeHidden();
});

test("a slider and a long text take the operator's number and words", { tags: ["AGENT-074"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const card = screen.getByTestId("question-card");
  const slider = card.getByLabel("Available budget?");
  const notes = card.getByRole("textbox");
  await asked(hui, screen, "Slider and text", askWith([
    { header: "Budget", question: "Available budget?", input: "slider", min: 100, max: 10_000, step: 50, unit: "€" },
    { header: "Constraints", question: "Anything else we should know?", input: "text", placeholder: "Daily usable, but capable on track" },
  ]));

  await expect(card.getByText("STEP 1 OF 2")).toBeVisible();
  await expect(card.getByText("Available budget?")).toBeVisible();
  await expect(slider).toHaveValue("5050");
  await expect(card.getByText("5,050 €")).toBeVisible();
  await expect(card.getByText("100 €")).toBeVisible();
  await expect(card.getByText("10,000 €")).toBeVisible();
  await expect(card.getByTestId("question-option")).toHaveCount(0);
  await expect(card.getByLabel("Your own answer")).toBeHidden();

  await card.getByRole("button", "Next").tap();
  await expect(card.getByText("STEP 2 OF 2")).toBeVisible();
  await expect(notes).toHaveAttribute("placeholder", "Daily usable, but capable on track");
  await expect(card.getByRole("button", "Submit")).toBeEnabled();
  await notes.fill("Daily usable, but capable on track");
  await card.getByRole("button", "Submit").tap();

  await expect(transcript.getByText('tool answered: User has answered your questions: "Available budget?"="5,050 €". "Anything else we should know?"="Daily usable, but capable on track". You can now continue with the user\'s answers in mind.')).toBeVisible();
  const summary = transcript.getByLabel("Your answers");
  await expect(summary.getByText("5,050 €")).toBeVisible();
  await expect(summary.getByText("Daily usable, but capable on track")).toBeVisible();
});

test("a multi-select question takes several picks and typed text", { tags: ["AGENT-003"] }, async ({ screen, hui }) => {
  const card = screen.getByTestId("question-card");
  const option = (label: string) => card.getByTestId("question-option").filter({ hasText: label });
  await asked(hui, screen, "Several answers", ask([{
    header: "Checks",
    question: "Which checks should run before merging?",
    multiSelect: true,
    options: [
      { label: "Lint", description: "Style and types." },
      { label: "Unit tests", description: "The fast suite." },
      { label: "Browser tests", description: "The slow suite." },
    ],
  }]));

  await expect(card.getByText("Choose all that apply.")).toBeVisible();
  await option("Browser tests").tap();
  await option("Lint").tap();
  await option("Unit tests").tap();
  await option("Unit tests").tap();
  await expect(option("Browser tests")).toBeChecked();
  await expect(option("Lint")).toBeChecked();
  await expect(option("Unit tests")).toBeChecked({ checked: false });
  await card.getByLabel("Your own answer").fill("A smoke run");
  await expect(option("Lint")).toBeChecked();
  await card.getByRole("button", "Submit").tap();

  await expect(screen.getByTestId("transcript").getByText('tool answered: User has answered your questions: "Which checks should run before merging?"="Lint, Browser tests, A smoke run". You can now continue with the user\'s answers in mind.')).toBeVisible();
});

const PREVIEWS = ask([{
  header: "Layout",
  question: "Which layout should the settings page use?",
  options: [
    { label: "Sidebar", description: "Sections in a left column.", preview: "Sections on the left.\n\n**Sidebar layout**" },
    { label: "Tabs", description: "Sections as tabs.", preview: `Tabs across the top.\n\n**Tabs layout**\n\n${Array.from({ length: 40 }, (_, index) => `- Tab line ${index + 1}`).join("\n")}` },
  ],
}]);

/** A small visual mockup: the kind of thing an agent drew with ASCII before the sandboxed preview. */
const MOCKUP = `<div style="padding:4px;font:13px system-ui">
  <h3 style="margin:0 0 10px">Sidebar layout</h3>
  <div style="display:flex;gap:8px">
    <nav style="width:86px;padding:8px;border-radius:8px;background:#8a8a8a24">Settings<br>Members<br>Billing</nav>
    <div style="flex:1;padding:8px;border-radius:8px;background:#8a8a8a12">
      <strong>Workspace</strong>
      <p style="margin:6px 0 10px">A short description of this section.</p>
      <button type="button">Save preferences</button>
    </div>
  </div>
</div>`;

const MOCKUPS = ask([{
  header: "Layout",
  question: "Which settings layout should we build?",
  options: [
    { label: "Sidebar", description: "Sections in a left column.", previewHtml: MOCKUP },
    { label: "Tabs", description: "Sections as tabs.", preview: "Tabs across the top.\n\n**Tabs layout**" },
  ],
}]);

test("the focused option's preview shows beside or under the options and scrolls on its own", { tags: ["AGENT-004"], platforms: ["web"] }, async ({ screen, hui }) => {
  const card = screen.getByTestId("question-card");
  const option = (label: string) => card.getByTestId("question-option").filter({ hasText: label });
  const preview = card.getByLabel("Preview");
  await asked(hui, screen, "Previews", PREVIEWS);

  await expect(preview.getByText("Sidebar layout")).toBeVisible();
  const sidebar = await box(option("Sidebar"));
  const first = await box(preview);
  // Wide cards put the preview beside the options; narrow ones stack it underneath.
  expect(first.x >= sidebar.x + sidebar.width || first.y >= sidebar.y + sidebar.height).toBe(true);
  await option("Tabs").tap();
  await expect(preview.getByText("Tabs layout")).toBeVisible();
  await expect(preview.getByText("Sidebar layout")).toBeHidden();
  const last = preview.getByText("Tab line 40");
  expect((await box(last)).y).toBeGreaterThan((await box(preview)).y + (await box(preview)).height);
  await last.scrollIntoView();
  expect((await box(last)).y + (await box(last)).height).toBeLessThanOrEqual((await box(preview)).y + (await box(preview)).height);
});

test("the focused option's preview shows under the options on a phone and reaches the agent", { tags: ["AGENT-004"] }, async ({ screen, hui }) => {
  const card = screen.getByTestId("question-card");
  const preview = card.getByLabel("Preview");
  await hui.phoneScreen();
  await asked(hui, screen, "Previews on a phone", PREVIEWS);

  const tabs = card.getByTestId("question-option").filter({ hasText: "Tabs" });
  await tabs.tap();
  await expect(tabs).toBeChecked();
  await expect(preview.getByText("Tabs layout")).toBeVisible();
  const typed = card.getByPlaceholder("Type something…");
  expect((await box(preview)).y).toBeGreaterThanOrEqual((await box(typed)).y + (await box(typed)).height);
  await card.getByRole("button", "Submit").tap();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  const transcript = screen.getByTestId("transcript");
  const answered = transcript.getByText('"Which layout should the settings page use?"="Tabs". selected preview: Tabs across the top.', { exact: false });
  await hui.scrollTo(transcript, answered);
  await expect(answered).toBeVisible();
});

test("an option's HTML mockup runs in the sandboxed preview and swaps with a Markdown preview", { tags: ["AGENT-004"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const card = screen.getByTestId("question-card");
  const option = (label: string) => card.getByTestId("question-option").filter({ hasText: label });
  const preview = card.getByLabel("Preview");
  const mockup = async () => (await hui.frame("iframe.hui-widget-card__frame")).frameLocator("iframe");
  await asked(hui, screen, "HTML previews", MOCKUPS);

  // The first option carries the mockup, so it shows before any focus moves, in the same sandbox as an agent widget.
  await expect(preview.getByRole("group", { name: "Preview: Sidebar preview" })).toBeVisible();
  const inside = await mockup();
  await expect(inside.getByRole("heading", "Sidebar layout")).toBeVisible();
  await expect(inside.getByRole("button", "Save preferences")).toBeVisible();
  await expect(preview.getByText("Sidebar layout")).toHaveCount(0);

  // A Markdown option takes the same pane; the frame is gone, and back again for the mockup.
  await option("Tabs").tap();
  await expect(preview.getByText("Tabs layout")).toBeVisible();
  await expect(preview.getByRole("group", { name: "Preview: Sidebar preview" })).toHaveCount(0);
  await option("Sidebar").tap();
  const again = await mockup();
  await expect(again.getByRole("heading", "Sidebar layout")).toBeVisible();

  // The agent gets the chosen label; the mockup's HTML is not echoed back.
  await card.getByRole("button", "Submit").tap();
  await expect(card.getByLabel("Preview")).toHaveCount(0);
  await expect(card.getByTestId("question-resolved")).toHaveText("Answer sent Sidebar");
  await expect(transcript.getByText('"Which settings layout should we build?"="Sidebar". You can now continue with the user\'s answers in mind.', { exact: false })).toBeVisible();
  await expect(transcript.getByText("selected preview:", { exact: false })).toHaveCount(0);
});

test("Cancel declines the questions and the agent goes on", { tags: ["AGENT-006"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const card = screen.getByTestId("question-card");
  await asked(hui, screen, "Declined questions", ask([DATABASE]));
  await card.getByRole("button", "Cancel").tap();

  await expect(card.getByTestId("question-resolved")).toHaveText("Cancelled");
  await expect(transcript.getByText("tool answered: User declined to answer questions")).toBeVisible();
  await expect(transcript.getByLabel("Your answers").getByText("You declined to answer.")).toBeVisible();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
});

test("parallel question calls show one card at a time, each answered on its own", { tags: ["AGENT-009"], platforms: ["web"] }, async ({ screen, hui }) => {
  const card = screen.getByTestId("question-card");
  const options = card.getByTestId("question-option");
  const questions = ["Which database should the service use?", "Where should it run first?"];
  await asked(hui, screen, "Parallel questions", ask([DATABASE], [DEPLOY]));

  const shown = card.getByText(new RegExp(`^(${questions.map((question) => question.replace("?", "\\?")).join("|")})$`, "u"));
  await expect(shown).toBeVisible();
  const first = (await shown.textContent())!;
  await expect(card).toHaveCount(1);
  await expect(options.first()).toBeFocused();
  await options.last().tap();
  await card.getByRole("button", "Submit").tap();

  await expect(card.getByText(questions.find((question) => question !== first)!)).toBeVisible();
  await expect(card).toHaveCount(1);
  await expect(options.first()).toBeFocused();
  await expect(options.first()).toBeChecked({ checked: false });
  await expect(options.last()).toBeChecked({ checked: false });
  await expect(card.getByRole("button", "Submit")).toBeDisabled();
  await options.last().tap();
  await card.getByRole("button", "Submit").tap();

  await expect(screen.getByTestId("transcript").getByText('tool answered: User has answered your questions: "Which database should the service use?"="SQLite". You can now continue with the user\'s answers in mind. | User has answered your questions: "Where should it run first?"="Production". You can now continue with the user\'s answers in mind.')).toBeVisible();
});

test("a call the card can't show opens no card and fails back to the agent with its reason", { tags: ["AGENT-010"] }, async ({ screen, hui }) => {
  const transcript = screen.getByTestId("transcript");
  const two = DATABASE.options;
  const session = await openSession(hui, "Invalid questions");
  await expect(screen.getByLabel("Message")).toBeVisible();
  await hui.prompt(session, ask(
    [SCOPE, DATABASE, DEPLOY, NOTES, { header: "Extra", question: "One too many?", options: two }],
    [{ ...DATABASE, options: [two[0]!, { label: "Other", description: "Something else." }] }],
    [{ ...DATABASE, options: [two[0]!, two[0]!] }],
    [{ ...DATABASE, header: "A header far too long" }],
    [{ ...DATABASE, multiSelect: true, options: [{ ...two[0]!, preview: "**Postgres**" }, two[1]!] }],
  ));
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  await expect(screen.getByTestId("question-card")).toBeHidden();

  const groups = transcript.getByTestId("activity-trail");
  await expect(groups).toHaveCount(5);

  await hui.reload();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

  // Every invalid call is one settled card of its own, and a reload folds all of them shut.
  const rows = transcript.getByRole("button", /^Used ask user question/u);
  for (let index = 0; index < 5; index += 1) {
    await groups.nth(index).tap();
    await expect(rows).toHaveCount(index + 1);
  }

  // The two bounds are part of the tool's schema, so Durable rejects them before HUI's own parse; the rest are HUI's.
  const reasons = ["expected at most 4 items", '"Other" is reserved', "must have unique labels", "expected at most 16 characters", "previews are for single-select questions only"];
  for (const [index, received] of reasons.entries()) {
    await rows.nth(index).tap();
    await expect(rows.nth(index).getByLabel("Failed")).toBeVisible();
    const handedBack = transcript.getByText(received, { exact: false }).first();
    await hui.scrollTo(transcript, handedBack);
    await expect(handedBack).toBeVisible();
  }

  const shown = transcript.getByText("<harness> [error] questions[0]: previews are for single-select questions only. </harness>", { exact: false }).first();
  await hui.scrollTo(transcript, shown);
  await expect(shown).toBeVisible();
});

test("question text from the agent shows as text, wraps and keeps the card's actions in reach", { tags: ["AGENT-011"], platforms: ["web"] }, async ({ screen, hui }) => {
  const card = screen.getByTestId("question-card");
  const word = "Unbroken".repeat(40);
  await asked(hui, screen, "Untrusted question", ask([{
    header: "<b>Bold</b>",
    question: `<img src=x onerror="document.title='owned'"> ${word}?`,
    options: [
      { label: "<i>Italic</i>", description: "<script>document.title='owned'</script>", preview: `Safe **bold** text.\n\n<img src=x onerror="document.title='owned'">\n\n<script>document.title='owned'</script>\n\n${"Long preview line.\n\n".repeat(30)}` },
      { label: "Plain", description: "Nothing odd.".repeat(30) },
      { label: "Third", description: "Another option.".repeat(30) },
      { label: "Fourth", description: "One more option.".repeat(30) },
    ],
  }]));

  await expect(card.getByText("<b>Bold</b>")).toBeVisible();
  await expect(card.getByText(`<img src=x onerror="document.title='owned'"> ${word}?`)).toBeVisible();
  await expect(card.getByText("<i>Italic</i>")).toBeVisible();
  await expect(card.getByText("<script>document.title='owned'</script>")).toBeVisible();
  const preview = card.getByLabel("Preview");
  await expect(preview.getByText("bold")).toBeVisible();
  await expect(preview.getByText(`<img src=x onerror="document.title='owned'"> <script>document.title='owned'</script>`, { exact: false })).toBeVisible();

  const cardBox = await box(card);
  const question = await box(card.getByText(`<img src=x onerror="document.title='owned'"> ${word}?`));
  expect(question.x + question.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
  const fourth = await box(card.getByTestId("question-option").filter({ hasText: "Fourth" }));
  expect(fourth.y + fourth.height).toBeGreaterThan(cardBox.y + cardBox.height);
  for (const action of ["Cancel", "Submit"]) {
    const button = await box(card.getByRole("button", action));
    expect(button.y).toBeGreaterThanOrEqual(cardBox.y);
    expect(button.y + button.height).toBeLessThanOrEqual(cardBox.y + cardBox.height);
  }
});
