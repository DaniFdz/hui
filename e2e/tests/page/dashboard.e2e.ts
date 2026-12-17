/** The Dashboard is one of HUI's pages: its Work view queues the decisions the sessions in flight wait on, in three
 * lanes whose cards are answered where they are written, and its Host metrics view charts the machines' resource use
 * (PAGE-044, PAGE-045, PAGE-048). */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Screen } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

type Listed = { groups: { sessions: { id: string; status: string; runFailed?: true; failure?: string }[] }[] };
type Opened = { snapshot: { transcript: { kind: string; role?: string; text?: string }[] } };

/** One of the Work view's three lanes, by the key the view sets on it. */
const lane = (screen: Screen, key: string) => screen.getByTestId(new RegExp(`^dashboard-lane-${key}$`, "u"));

/** The queue's row for a session, found by the title it shows. */
const row = (screen: Screen, text: string) => screen.getByTestId("dashboard-row").filter({ hasText: text });

/** One decision's card, found by the words it asks. */
const card = (screen: Screen, text: string) => screen.getByTestId("dashboard-ask").filter({ hasText: text });

/** What the gateway reports for one session, for a state no screen shows yet. */
const listed = async (hui: Hui, id: string) =>
  (await hui.api<Listed>("GET", "/__hui/sessions")).groups.flatMap((group) => group.sessions).find((session) => session.id === id);

/** What a session's transcript holds, from the snapshot the gateway opens it with, for text no dashboard card shows. */
const transcriptOf = async (hui: Hui, id: string) =>
  (await hui.api<Opened>("POST", `/__hui/sessions/${id}/open`)).snapshot.transcript;

/** The board's cards for one session, for what a card's own words cannot prove: what the gateway holds of it. */
const asksOf = async (hui: Hui, id: string) =>
  (await hui.api<{ asks: { sessionId: string; state: string; answerAnswers?: unknown }[] }>("GET", "/__hui/asks")).asks.filter((ask) => ask.sessionId === id);

/** One tool call the fixture provider makes in an answer, which the session's runtime then runs for real. */
const call = (name: string, input: unknown) => `E2E_CALL:${Buffer.from(JSON.stringify({ name, input })).toString("base64url")}`;

test("the Dashboard is in the sidebar with the other destinations, by click and by address", { tags: ["PAGE-044"], platforms: ["web"] }, async ({ screen, hui }) => {
  const navigation = screen.getByTestId("primary-navigation");
  const dashboard = screen.getByTestId("dashboard");

  await hui.open("/");
  // A phone shows one screen, so the destinations live behind its drawer; on a wide screen this is a no-op.
  await hui.sessionList();
  await expect(navigation.getByText("Dashboard")).toBeVisible();
  await navigation.getByText("Dashboard").tap();
  await expect(dashboard).toBeVisible();
  await expect(screen.getByTestId("page-title")).toHaveText("Dashboard");

  await hui.open("/usage");
  await hui.open("/dashboard");
  await expect(dashboard).toBeVisible();

  await hui.reload();
  await expect(dashboard).toBeVisible();
});

test("Dashboard queues a parked session and a running one in three lanes, and charts the machines on its own view", { tags: ["PAGE-045"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Dashboard running" });
  await hui.createSession({ title: "Dashboard parked" });
  await hui.open("/dashboard");

  // Work is the view the page opens on, its tab strip naming all three views.
  const views = screen.getByLabel("Dashboard views");
  await expect(views.getByRole("tab")).toHaveText([/^Work/u, "Tree", "Host metrics"]);
  await expect(screen.getByTestId("dashboard-work")).toBeVisible();
  await expect(screen.getByTestId("dashboard-activity")).toHaveCount(0);

  // A session whose answer nobody waits on is parked, not a decision, and its lane holds it beside the two empty ones.
  await expect(lane(screen, "ready").getByText("Dashboard parked")).toBeVisible();
  await expect(screen.getByTestId("dashboard-count")).toContainText("2 of 2 sessions");
  await expect(lane(screen, "needs-you")).toHaveCount(0);
  await expect(screen.getByTestId("dashboard-stats")).toContainText("Needs you");
  await expect(screen.getByTestId("dashboard-stats")).toContainText("In flight");
  await expect(screen.getByTestId("dashboard-stats")).toContainText("Ready & Parked");
  await expect(screen.getByTestId("dashboard-tab-count")).toHaveCount(0);
  await expect(screen.getByTestId("nav-dashboard-count")).toHaveCount(0);

  // A session at work moves to In flight, with what it is doing.
  await hui.open(`/sessions/${session.id}`);
  await screen.getByLabel("Message").fill("E2E_REPLAY");
  await screen.getByRole("button", "Send message").tap();
  await hui.provider.held();
  await hui.open("/dashboard");
  await expect(lane(screen, "flight").getByText("Dashboard running")).toBeVisible();
  await expect(lane(screen, "flight")).toContainText("Running");
  // Every row says when it changed, the ones in flight included.
  await expect(row(screen, "Dashboard running")).toContainText(/just now|[0-9]+m ago/u);
  await expect(lane(screen, "ready").getByText("Dashboard running")).toHaveCount(0);
  await expect(screen.getByTestId("dashboard-count")).toContainText("2 of 2 sessions");

  // Host metrics is the second view, and it takes the page on its own: the chart, its switches and six cards per machine.
  await views.getByRole("tab", "Host metrics").tap();
  await expect(screen.getByTestId("dashboard-activity")).toBeVisible();
  await expect(screen.getByTestId("dashboard-work")).toHaveCount(0);
  const machines = screen.getByTestId("dashboard-machine");
  const gateway = machines.filter({ hasText: "This gateway" });
  await expect(gateway.getByTestId(/^dashboard-metric-/u)).toHaveCount(6);
  await expect(gateway.getByTestId(/^dashboard-metric-cpu$/u)).toContainText(/%/u);
  await expect(gateway.getByTestId(/^dashboard-metric-cpu$/u)).toContainText(/Load [\d.]+ · [\d.]+ · [\d.]+ · \d+ cores/u);
  await expect(gateway.getByTestId(/^dashboard-metric-memory$/u)).toContainText(/ of /u);
  await expect(gateway.getByTestId(/^dashboard-metric-gateway$/u)).toContainText(/CPU of one core/u);

  // One chart over every machine the chips show, for the metric and window their switches name.
  await expect(screen.getByLabel("Machines").getByRole("button", "This gateway")).toHaveAttribute("aria-pressed", "true");
  await expect(screen.getByLabel("Metric").getByRole("button", "CPU")).toHaveAttribute("aria-pressed", "true");
  await expect(screen.getByLabel("Window").getByRole("button", "5m")).toHaveAttribute("aria-pressed", "true");
  await expect(screen.getByTestId("dashboard-chart")).toContainText("This gateway");
  // Touching or pointing at the plot names the time and every machine's reading at it.
  const plot = screen.getByTestId("dashboard-chart-plot");
  const tip = screen.getByTestId("dashboard-chart-tip");
  await plot.tap();
  await expect(tip).toContainText("This gateway");
  await expect(screen.getByTestId("dashboard-chart-crosshair")).toBeAttached();
  await screen.getByLabel("Window").getByRole("button", "15m").tap();
  await expect(screen.getByLabel("Window").getByRole("button", "15m")).toHaveAttribute("aria-pressed", "true");
  await screen.getByLabel("Metric").getByRole("button", "Memory").tap();
  await expect(screen.getByLabel("Metric").getByRole("button", "Memory")).toHaveAttribute("aria-pressed", "true");

  // Every worker's own machine gets the same cards and a line, and one HUI holds no connection to says so.
  const offline = await hui.api<{ worker: { id: string } }>("POST", "/__hui/workers", { name: "Offline box", command: "ssh nowhere" });
  const remote = await hui.addWorker("E2E remote");
  try {
    await hui.open("/dashboard");
    await screen.getByLabel("Dashboard views").getByRole("tab", "Host metrics").tap();
    const remoteCards = machines.filter({ hasText: "E2E remote" });
    await expect(remoteCards).toBeVisible();
    await expect(remoteCards.getByTestId(/^dashboard-metric-/u)).toHaveCount(6);
    await expect(remoteCards.getByTestId(/^dashboard-metric-gateway$/u)).toContainText("Host process");
    await expect(remoteCards).toContainText(/sampled \d/u);
    await expect(screen.getByTestId("dashboard-chart")).toContainText("E2E remote");
    await expect(machines.filter({ hasText: "Offline box" })).toContainText("HUI is not connected to this worker");
    await screen.getByLabel("Machines").getByRole("button", "E2E remote").tap();
    await expect(screen.getByLabel("Machines").getByRole("button", "E2E remote")).toHaveAttribute("aria-pressed", "false");
    await expect(machines.filter({ hasText: "E2E remote" })).toBeHidden();
  } finally {
    await hui.api("DELETE", `/__hui/workers/${remote.id}`);
    await hui.api("DELETE", `/__hui/workers/${offline.worker.id}`);
  }

  // A row opens its session from the Work view, keeping the run it is in.
  await screen.getByLabel("Dashboard views").getByRole("tab", /^Work/u).tap();
  await lane(screen, "flight").getByRole("link", "Dashboard running", { exact: true }).tap();
  await expect(screen.getByTestId("transcript").getByText("Replay prefix —", { exact: false })).toBeVisible();
  await hui.provider.release();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

  // Back on the Dashboard, the parked row archives itself from its head, and the archived session the page counts
  // ends in a button that opens them in Sessions.
  await hui.open("/dashboard");
  const parked = row(screen, "Dashboard parked");
  await expect(parked).toBeVisible();
  await parked.getByRole("button", "Archive Dashboard parked").tap();
  await expect(lane(screen, "ready").getByText("Dashboard parked")).toHaveCount(0);
  await screen.getByRole("button", "Dismiss archive notification").tap();
  const archived = screen.getByTestId("dashboard-archived");
  await expect(archived).toContainText("1 archived session kept on disk.");
  await archived.getByRole("button", "Recover in Sessions").tap();
  await expect(screen.getByTestId("page-title")).toHaveText("Sessions");
});

test("a decision is answered on the board, from the options its card draws", { tags: ["PAGE-045"], platforms: ["web"] }, async ({ screen, hui }) => {
  const choices = await hui.createSession({ title: "Choice asked" });
  const confirmation = await hui.createSession({ title: "Confirm asked" });
  const typed = await hui.createSession({ title: "Typed asked" });
  await writeFile(join(hui.workspace, "ask-queue.json"), JSON.stringify({ questions: [{
    header: "Scope",
    question: "Which scope should the queue answer?",
    options: [{ label: "One lane", description: "Only the lane that waits." }, { label: "Every lane", description: "The whole queue." }],
  }] }));

  await hui.prompt(choices, "/hui-e2e-question select");
  await hui.prompt(confirmation, "/hui-e2e-question confirm");
  await hui.prompt(typed, "E2E_ASK_USER:queue");

  // Every decision waiting is one card of Needs you, each asked in full rather than linked out to the chat.
  await hui.open("/dashboard");
  const needs = lane(screen, "needs-you");
  await expect(needs.getByTestId("dashboard-ask")).toHaveCount(3);
  await expect(needs.getByTestId("dashboard-ask")).toHaveText([/HUI E2E choice/u, /HUI E2E confirmation/u, /Which scope should the queue answer\?/u]);
  await expect(screen.getByText("Open to answer")).toHaveCount(0);
  await expect(screen.getByTestId("dashboard-tab-count")).toContainText("3");

  // A select question draws one radio card per option, and its Send Answer waits until one is picked.
  const choice = card(screen, "HUI E2E choice");
  await expect(choice.getByRole("radio", "First option")).toBeVisible();
  await expect(choice.getByRole("radio", "Second option")).toBeVisible();
  await expect(choice.getByRole("button", "Send Answer")).toBeDisabled();
  await expect(choice.getByRole("link", "Open Choice asked", { exact: true })).toBeVisible();
  await choice.getByRole("radio", "Second option").tap();
  await expect(choice.getByRole("button", "Send Answer")).toBeEnabled();
  await choice.getByRole("button", "Send Answer").tap();
  await expect(card(screen, "HUI E2E choice")).toHaveCount(0);
  await expect(needs.getByTestId("dashboard-ask")).toHaveCount(2);

  // A confirm asks Yes or No, in the card, with no third button to send.
  const confirm = card(screen, "HUI E2E confirmation");
  await expect(confirm.getByRole("button", "Yes")).toBeVisible();
  await expect(confirm.getByRole("button", "No")).toBeVisible();
  await expect(confirm.getByRole("button", "Send Answer")).toHaveCount(0);
  await confirm.getByRole("button", "Yes").tap();
  await expect(card(screen, "HUI E2E confirmation")).toHaveCount(0);
  await expect(needs.getByTestId("dashboard-ask")).toHaveCount(1);

  // A questionnaire lists its first question's options here too, and the operator can also answer in their own words.
  const questionnaire = card(screen, "Which scope should the queue answer?");
  await expect(questionnaire.getByRole("radio", /Every lane/u)).toBeVisible();
  await questionnaire.getByRole("textbox", /Or answer in your own words/u).fill("Every lane, and the parked ones too.");
  await questionnaire.getByRole("button", "Send Answer").tap();
  await expect(screen.getByTestId("dashboard-ask")).toHaveCount(0);
  await expect(needs).toHaveCount(0, { timeout: 30_000 });

  // What was answered reached the sessions that asked: every session settled back to idle and the questionnaire
  // received the operator's typed answer.
  await expect.poll(async () => (await listed(hui, choices.id))?.status).toBe("idle");
  await expect.poll(async () => (await listed(hui, confirmation.id))?.status).toBe("idle");
  await expect.poll(async () => (await listed(hui, typed.id))?.status).toBe("idle");
  const typedTranscript = JSON.stringify(await transcriptOf(hui, typed.id));
  expect(typedTranscript).toContain("Every lane, and the parked ones too.");
});

test("a decision about a pull request links it, in the card's head and where the question names it", { tags: ["PAGE-045"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Ask about a pull request" });
  // A session's own transcript is where HUI learns which pull requests it created: the create command it ran, and the URL
  // that command printed. No GitHub login is configured here, so the gateway knows the reference and no state of it.
  await hui.prompt(session, call("bash", { command: "echo gh pr create; echo https://github.com/acme/web/pull/7" }));
  await writeFile(join(hui.workspace, "ask-pull-request.json"), JSON.stringify({ questions: [{
    header: "Merge",
    question: "PR #7 is open and mergeable, unlike #99. How should I proceed?",
    options: [{ label: "Merge it now", description: "Land the pull request straight away." }, { label: "Leave it in draft", description: "Keep it open and unread for now." }],
  }] }));
  await hui.prompt(session, "E2E_ASK_USER:pull-request");

  // The card links that pull request in two places: the chip it draws in its head beside the session's title and group,
  // and the mention the question itself makes, so the operator reads what they decide on without leaving the page.
  await hui.open("/dashboard");
  const decision = card(screen, "How should I proceed?");
  await expect(decision).toHaveCount(1);
  await expect(decision).toContainText("Ask about a pull request");
  // Two ways to that pull request and no more: the chip, named by the words it draws and then by the whole reference,
  // and the question's own #7, named by the number the sentence says.
  await expect(decision.getByRole("link", { name: /#7/u })).toHaveCount(2);
  const headChip = decision.getByRole("link", { name: /^#7, Pull request acme\/web#7, status unavailable$/u });
  const questionMention = decision.getByRole("link", { name: "#7" });
  await expect(headChip).toHaveCount(1);
  await expect(questionMention).toHaveCount(1);
  for (const mention of [headChip, questionMention]) {
    await expect(mention).toBeVisible();
    await expect(mention).toHaveAttribute("href", "https://github.com/acme/web/pull/7");
    // The link opens GitHub in a new tab and leaves the Dashboard where it was.
    await expect(mention).toHaveAttribute("target", "_blank");
    await expect(mention).toHaveAttribute("rel", "noreferrer noopener");
  }
  // One of them is the head's chip, above the question, and the other sits in the question itself, below it.
  expect((await headChip.boundingBox())!.y).toBeLessThan((await questionMention.boundingBox())!.y);

  // A number that session never opened stays the prose it was: the card invents no link from the words alone.
  await expect(decision.getByRole("link", { name: /#99/u })).toHaveCount(0);
  await expect(decision).toContainText("#99");
  await expect(decision).toContainText("How should I proceed?");
});

test("a questionnaire card steps through its questions and answers them together, naming the blank one", { tags: ["PAGE-045"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Two questions asked" });
  await writeFile(join(hui.workspace, "ask-queue-two.json"), JSON.stringify({ questions: [
    { header: "Scope", question: "Which scope should the queue answer?", options: [
      { label: "One lane", description: "Only the lane that waits." },
      { label: "Every lane", description: "The whole queue." },
    ] },
    { header: "Cadence", question: "How often should the queue redraw?", options: [
      { label: "Every minute", description: "Follow each change as it lands." },
      { label: "Every fifteen minutes", description: "Read the queue in batches." },
    ] },
  ] }));
  await hui.prompt(session, "E2E_ASK_USER:queue-two");

  // A live questionnaire is stepped through one question at a time, as the chat's own card is: the card says which step
  // it is on, draws a progress bar with one segment per question, and draws only the question that step asks.
  await hui.open("/dashboard");
  const needs = lane(screen, "needs-you");
  const questionnaire = card(screen, "Two questions asked");
  await expect(questionnaire).toHaveCount(1);
  await expect(questionnaire.getByTestId("dashboard-ask-stepper")).toContainText("STEP 1 OF 2");
  await expect(questionnaire.getByText("Which scope should the queue answer?")).toHaveCount(1);
  await expect(questionnaire.getByText("How often should the queue redraw?")).toHaveCount(0);
  const firstBar = questionnaire.getByRole("progressbar", { name: "Step 1 of 2" });
  await expect(firstBar).toHaveAttribute("aria-valuemin", "1");
  await expect(firstBar).toHaveAttribute("aria-valuemax", "2");
  await expect(firstBar).toHaveAttribute("aria-valuenow", "1");
  // The question showing keeps its own option set and its own box for words, named by the question it answers.
  // A string name matches the whole accessible name, so each option is found by the label the card draws first.
  const scope = questionnaire.getByRole("group", /Your answer.*Which scope should the queue answer\?/u);
  await expect(questionnaire.getByRole("group")).toHaveCount(1);
  await expect(scope.getByRole("radio")).toHaveCount(2);
  await expect(scope.getByRole("radio", "One lane", { exact: false })).toBeVisible();
  await expect(scope.getByRole("radio", "Every lane", { exact: false })).toBeVisible();
  await expect(questionnaire.getByRole("textbox", /Or answer in your own words.*Which scope should the queue answer\?/u)).toHaveCount(1);
  // The first step has nothing behind it and nothing to send: Next moves on and never waits for an answer.
  await expect(questionnaire.getByRole("button", "Back")).toHaveCount(0);
  await expect(questionnaire.getByRole("button", "Send Answer")).toHaveCount(0);

  // Next shows the second question alone, under a full bar, with Back and the card's one Send Answer.
  await questionnaire.getByRole("button", "Next").tap();
  await expect(questionnaire.getByTestId("dashboard-ask-stepper")).toContainText("STEP 2 OF 2");
  await expect(questionnaire.getByText("How often should the queue redraw?")).toHaveCount(1);
  await expect(questionnaire.getByText("Which scope should the queue answer?")).toHaveCount(0);
  await expect(questionnaire.getByRole("progressbar", { name: "Step 2 of 2" })).toHaveAttribute("aria-valuenow", "2");
  await expect(questionnaire.getByRole("group")).toHaveCount(1);
  const cadence = questionnaire.getByRole("group", /Your answer.*How often should the queue redraw\?/u);
  await expect(cadence.getByRole("radio")).toHaveCount(2);
  await expect(cadence.getByRole("radio", "Every fifteen minutes", { exact: false })).toBeVisible();
  await expect(questionnaire.getByRole("radio", "One lane", { exact: false })).toHaveCount(0);
  const send = questionnaire.getByRole("button", "Send Answer");
  await expect(send).toBeDisabled();
  await expect(questionnaire.getByRole("button", "Next")).toHaveCount(0);

  // Back returns to the question before it, and the pick the operator makes there stays on it when they come back to the
  // last question: the card keeps every answer whichever step it was given on.
  await questionnaire.getByRole("button", "Back").tap();
  await expect(questionnaire.getByTestId("dashboard-ask-stepper")).toContainText("STEP 1 OF 2");
  await expect(scope.getByRole("radio", "One lane", { exact: false })).toBeVisible();
  await expect(scope.getByRole("radio", "Every lane", { exact: false })).toBeChecked({ checked: false });
  await scope.getByRole("radio", "Every lane", { exact: false }).tap();
  await expect(scope.getByRole("radio", "Every lane", { exact: false })).toBeChecked();

  // Pressing Send Answer on the last question while the one behind it is still blank asks the gateway for nothing: the
  // card names that question, stays as it was, and the board still holds the ask open with no answer on it.
  const answerPost = await hui.intercept("POST", /\/__hui\/asks\/[^/]+\/answer$/u);
  await questionnaire.getByRole("button", "Next").tap();
  await expect(questionnaire.getByRole("progressbar", { name: "Step 2 of 2" })).toBeVisible();
  await expect(send).toBeEnabled();
  await send.tap();
  await expect(questionnaire.getByRole("alert")).toHaveText("Answer “Cadence”, or cancel.");
  // A card that posted would say Sending… until its answer settled; this one is still ready to send.
  await expect(send).toBeEnabled();
  expect(answerPost.count()).toBe(0);
  const refused = (await asksOf(hui, session.id))[0];
  expect(refused?.state).toBe("open");
  expect(refused?.answerAnswers).toBeUndefined();

  // Both questions answered, the one send posts one answer entry per question and the card leaves Needs you.
  await cadence.getByRole("radio", "Every fifteen minutes", { exact: false }).tap();
  await send.tap();
  await answerPost.arrived();
  expect(JSON.parse(answerPost.request().body)).toMatchObject({ answers: [{ selected: ["Every lane"] }, { selected: ["Every fifteen minutes"] }] });
  await answerPost.deliver();
  await expect(needs.getByTestId("dashboard-ask")).toHaveCount(0);
  await expect(needs).toHaveCount(0, { timeout: 30_000 });

  // What was answered reached the session, which settled and lists each question with the answer the operator picked.
  await expect.poll(async () => (await listed(hui, session.id))?.status, { timeout: 30_000 }).toBe("idle");
  const transcript = await transcriptOf(hui, session.id);
  const answered = transcript.filter((entry) => entry.role === "assistant" && entry.text?.includes("User has answered your questions")).at(-1)?.text ?? "";
  expect(answered).toContain(`"Which scope should the queue answer?"="Every lane"`);
  expect(answered).toContain(`"How often should the queue redraw?"="Every fifteen minutes"`);
});

test("a link names one decision, and the page opens its card marked", { tags: ["PAGE-045"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Linked question" });
  await hui.prompt(session, "/hui-e2e-question select");
  const asks = await hui.api<{ asks: { id: string; sessionId: string }[] }>("GET", "/__hui/asks");
  const id = asks.asks.find((ask) => ask.sessionId === session.id)!.id;

  await hui.open(`/dashboard?ask=${encodeURIComponent(id)}`);
  // A link opens the work, whatever view the page last showed, and the card it names is marked with its context open.
  await expect(screen.getByTestId("dashboard-work")).toBeVisible();
  const linked = screen.getByTestId("dashboard-ask").filter({ hasText: "HUI E2E choice" });
  await expect(linked).toHaveAttribute("data-focused", "true");
  await expect(linked.getByRole("button", "Hide context")).toBeVisible();
  await expect(linked).toHaveAttribute("data-ask-id", id);

  // A plain visit marks nothing, and the card's context can be folded again.
  await hui.open("/dashboard");
  await expect(screen.getByTestId("dashboard-ask")).toHaveAttribute("data-focused", "false");
  await screen.getByTestId("dashboard-ask").getByRole("button", "Hide context").tap();
  await expect(screen.getByTestId("dashboard-ask").getByRole("button", "Context")).toBeVisible();
});

test("a failed turn waits in Needs you with the provider's own reason, and Resume continues it", { tags: ["PAGE-045"], platforms: ["web"] }, async ({ screen, hui }) => {
  // A failed turn is what the common stop looks like, on the default runtime: Pi Durable cannot continue without a
  // prompt, so the gateway resumes it with HUI's continuation prompt.
  const session = await hui.createSession({ title: "Dashboard failed" });
  await hui.prompt(session, "E2E_FAIL_ONCE");
  // A failed turn settles the session idle with its runtime still there: HUI marks it failed, it is not an error.
  await expect.poll(async () => (await listed(hui, session.id))?.runFailed, { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => (await listed(hui, session.id))?.status).toBe("idle");
  await expect.poll(async () => String((await listed(hui, session.id))?.failure)).toContain("the API key expired");

  await hui.open("/dashboard");
  const failed = row(screen, "Dashboard failed");
  await expect(lane(screen, "needs-you")).toContainText("Dashboard failed");
  await expect(lane(screen, "needs-you")).toContainText("the API key expired");
  await expect(failed).toContainText("stopped");
  await expect(lane(screen, "ready").getByText("Dashboard failed")).toHaveCount(0);

  // Resume goes to the session's own route, and a refusal stays above the lanes until it is dismissed.
  const resume = await hui.intercept("POST", /\/__hui\/sessions\/[^/]+\/resume$/u);
  await failed.getByRole("button", "Resume").tap();
  await resume.arrived();
  await expect(failed.getByRole("button", "Resuming…")).toBeDisabled();
  await resume.reject(409, "That session was already continuing.");
  await expect(screen.getByTestId("dashboard-action-error")).toContainText("That session was already continuing.");
  await screen.getByTestId("dashboard-action-error").getByRole("button", "Dismiss").tap();
  await expect(screen.getByTestId("dashboard-action-error")).toHaveCount(0);
  await expect(failed.getByRole("button", "Resume")).toBeEnabled();

  // The second Resume reaches the gateway: the failed turn continues and its answer finishes the run, so the row
  // leaves Needs you for the unread answer in Ready & Parked.
  await failed.getByRole("button", "Resume").tap();
  await expect.poll(async () => (await listed(hui, session.id))?.runFailed, { timeout: 30_000 }).toBeUndefined();
  await expect.poll(async () => (await listed(hui, session.id))?.status).toBe("idle");
  await expect(lane(screen, "needs-you").getByText("Dashboard failed")).toHaveCount(0);
  await expect(lane(screen, "ready")).toContainText("Dashboard failed", { timeout: 30_000 });
  await expect(lane(screen, "ready")).toContainText("Unread answer");

  // On Pi Durable, Resume continues prompt-free on the existing unanswered user turn without appending a synthetic
  // continuation prompt. Opening a session answers with its snapshot and reads it, taking the row out of the unread
  // state, so this reads once that lane has been checked.
  const said = (await transcriptOf(hui, session.id)).filter((entry) => entry.kind === "message" && entry.role === "user");
  expect(said).toHaveLength(1);
  expect(said[0]?.text).toBe("E2E_FAIL_ONCE");
});

test("a crashed runtime waits in Needs you with no Resume, and its row opens the session to be retried", { tags: ["PAGE-045"], platforms: ["web"] }, async ({ screen, hui }) => {
  const desktop = (await hui.viewportSize()).width > 900;
  const session = await hui.createSession({ title: "Dashboard crashed", tool: "pi" });
  await hui.prompt(session, "Answer this, then go.");
  await hui.open("/dashboard");
  // With the run finished and nobody reading it, the row is a parked one whose answer nobody read.
  await expect(lane(screen, "ready")).toContainText("Dashboard crashed");

  // The runtime process exiting is what makes a session an error, and there is nothing left to continue.
  await hui.exitRuntimes();
  await expect(lane(screen, "needs-you")).toContainText("Dashboard crashed");
  const crashed = row(screen, "Dashboard crashed");
  await expect(crashed).toContainText("The last run failed.");
  await expect(crashed.getByRole("button", "Resume")).toHaveCount(0);
  // The row's title is its one way into the session: no lane draws a plain Open beside it any more.
  await expect(crashed.getByRole("link", "Dashboard crashed", { exact: true })).toBeVisible();
  await expect(crashed.getByRole("button", "Open Dashboard crashed")).toHaveCount(0);
  await expect(lane(screen, "ready").getByText("Dashboard crashed")).toHaveCount(0);
  await expect.poll(async () => (await listed(hui, session.id))?.status, { timeout: 30_000 }).toBe("error");

  // The head's own toggle opens that session's status in place, and folds it again.
  const toggle = crashed.getByRole("button", "Status of Dashboard crashed");
  await toggle.tap();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const detail = crashed.getByTestId("dashboard-detail");
  await expect(detail).toBeVisible();
  // The panel opens with the session's own status word and the reason it stopped, not the facts list it used to dump:
  // this run wrote no plan, so a status line and the failure are all it has to say.
  await expect(detail).toContainText("Error");
  await expect(detail.getByTestId("dashboard-detail-failure")).toBeVisible();
  await expect(detail).not.toContainText("Last change");
  await toggle.tap();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(crashed.getByTestId("dashboard-detail")).toHaveCount(0);

  // Opening it is the retry: the session is back in front of the operator, ready for its next message.
  await crashed.getByRole("link", "Dashboard crashed", { exact: true }).tap();
  if (desktop) await expect(screen.getByTestId("session-title", { visible: true })).toHaveText("Dashboard crashed");
  await expect(screen.getByLabel("Message")).toBeEnabled();
});

test("a decision card leaves Needs you by itself once its session is answered in its own chat", { tags: ["PAGE-045"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Settles itself" });
  await writeFile(join(hui.workspace, "ask-settle.json"), JSON.stringify({ questions: [{
    header: "Scope",
    question: "Which scope should the settled task cover?",
    options: [{ label: "The page only", description: "Read the page and nothing under it." }, { label: "The page and its route", description: "Read the page and the route that feeds it." }],
  }] }));
  await hui.prompt(session, "E2E_ASK_USER:settle");

  // Asking the operator is one card of Needs you, and it is the session's own question: it says who asks, links into
  // that chat, and offers no Dismiss, because it is no card the board raised.
  await hui.open("/dashboard");
  const needs = lane(screen, "needs-you");
  const settled = card(screen, "Which scope should the settled task cover?");
  await expect(settled).toHaveCount(1);
  await expect(settled).toContainText("Settles itself");
  await expect(settled.getByRole("button", "Dismiss")).toHaveCount(0);

  // The question is answered in the session's own chat, not on the Dashboard.
  await settled.getByRole("link", "Open Settles itself").tap();
  const answer = screen.getByTestId("question-card");
  await expect(answer).toHaveCount(1);
  await answer.getByTestId("question-option").filter({ hasText: "The page and its route" }).tap();
  await answer.getByRole("button", "Submit").tap();
  await expect(answer).toBeHidden();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

  // Back on the Dashboard in the app, with no reload, the card has gone: nobody dismissed it and the board was never
  // answered, so what took it away is the session no longer waiting. Its row reads as parked work instead.
  await hui.sessionList();
  await screen.getByTestId("primary-navigation").getByText("Dashboard").tap();
  await expect(screen.getByTestId("page-title")).toHaveText("Dashboard");
  await expect(card(screen, "Which scope should the settled task cover?")).toHaveCount(0);
  await expect(needs).toHaveCount(0);
  await expect(lane(screen, "ready")).toContainText("Settles itself");
  await expect(screen.getByTestId("dashboard-count")).toContainText("1 of 1 session");
});

test("a card a gateway restart left behind leaves Needs you once its session runs again", { tags: ["PAGE-048"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Left behind" });
  await writeFile(join(hui.workspace, "ask-left.json"), JSON.stringify({ questions: [{
    header: "Scope",
    question: "Which scope should the left-behind task cover?",
    options: [{ label: "The page only", description: "Read the page and nothing under it." }, { label: "The page and its route", description: "Read the page and the route that feeds it." }],
  }] }));
  await hui.prompt(session, "E2E_ASK_USER:left");
  await hui.open("/dashboard");
  await expect(card(screen, "Which scope should the left-behind task cover?")).toHaveCount(1);

  // A restart drops the pending card with the turn that showed it, so no chat can answer it any more: the question is
  // no longer waiting on the session that asked it, and the card settles instead of sitting in the lane.
  await hui.restartGateway();
  await hui.open(`/sessions/${session.id}`);
  await expect(screen.getByTestId("question-card")).toHaveCount(0);
  await screen.getByLabel("Message").fill("Carry on.");
  await screen.getByRole("button", "Send message").tap();
  await expect(screen.getByTestId("transcript").getByText("Fixture response.")).toBeVisible();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();

  await hui.sessionList();
  await screen.getByTestId("primary-navigation").getByText("Dashboard").tap();
  await expect(screen.getByTestId("page-title")).toHaveText("Dashboard");
  await expect(card(screen, "Which scope should the left-behind task cover?")).toHaveCount(0, { timeout: 30_000 });
  await expect(lane(screen, "ready")).toContainText("Left behind");
});

test("the filters narrow every lane together, the counts follow them, and a reload clears them", { tags: ["PAGE-045"], platforms: ["web"] }, async ({ screen, hui }) => {
  const running = await hui.createSession({ title: "Alpha queue", group: "Atlas" });
  await hui.createSession({ title: "Beta queue" });
  await hui.prompt(running, "E2E_REPLAY");
  await hui.provider.held();

  await hui.open("/dashboard");
  const filters = screen.getByTestId("dashboard-filters");
  const search = filters.getByLabel("Search sessions");
  const count = screen.getByTestId("dashboard-count");
  await expect(count).toContainText("2 of 2 sessions");
  await expect(lane(screen, "flight").getByText("Alpha queue")).toBeVisible();
  await expect(lane(screen, "ready").getByText("Beta queue")).toBeVisible();

  // The search narrows the lanes and the count follows it.
  await search.fill("alpha");
  await expect(count).toContainText("1 of 2 sessions");
  await expect(row(screen, "Alpha queue")).toBeVisible();
  await expect(row(screen, "Beta queue")).toHaveCount(0);
  await expect(filters.getByRole("button", "Clear", { exact: true })).toBeVisible();

  // The line keeps a settled copy for assistive technology from the start, so each read waits on the counted copy.
  await expect.poll(() => hui.textOf(screen.getByTestId("dashboard-stats"))).toMatch(/^\s*0\s*Needs you\s*1\s*In flight\s*0\s*Ready & Parked\s*$/u);
  await expect.poll(() => hui.textOf(count)).toMatch(/^\s*1 of 2 sessions\s+1 of 2 sessions/u);

  // The pickers combine with the search: under it Alpha is the only session left and it runs, so Idle has nothing
  // left to show.
  const groups = screen.getByRole("listbox", "Group");
  const statuses = screen.getByRole("listbox", "Status");
  const workers = screen.getByRole("listbox", "Worker");
  await hui.picker(filters, "Status: All statuses").tap();
  await statuses.getByText("Idle (0)", { exact: true }).tap();
  await expect(count).toContainText("0 of 2 sessions");
  await expect(screen.getByTestId("dashboard-empty")).toContainText("No sessions match these filters.");
  await screen.getByTestId("dashboard-empty").getByRole("button", "Clear filters").tap();
  await expect(count).toContainText("2 of 2 sessions");
  await expect(search).toHaveValue("");

  // A group choice counts the sessions it would show and leaves the rest of the queue out.
  await hui.picker(filters, "Group: All groups").tap();
  await groups.getByText("ATLAS (1)", { exact: true }).tap();
  await expect(count).toContainText("1 of 2 sessions");
  await expect(row(screen, "Alpha queue")).toBeVisible();
  await expect(lane(screen, "ready")).toHaveCount(0);

  // Another picker's choices are counted under the filters that are on, so a pick draws the rows it names. Alpha is
  // the only session left under ATLAS and it runs, so Status reads Running (1) and Idle (0).
  await hui.picker(filters, "Status: All statuses").tap();
  await expect(statuses.getByText("Running (1)", { exact: true })).toBeVisible();
  await expect(statuses.getByText("Idle (0)", { exact: true })).toBeVisible();
  // Tapping the picker's own trigger closes it without choosing, and the filter it was counted under stays on.
  await hui.picker(filters, "Status: All statuses").tap();
  await expect(statuses).toBeHidden();
  await expect(count).toContainText("1 of 2 sessions");
  await filters.getByRole("button", "Clear", { exact: true }).tap();
  await expect(count).toContainText("2 of 2 sessions");

  // Status narrows to the sessions in flight, and every choice stays on the page it was made on.
  await hui.picker(filters, "Status: All statuses").tap();
  await statuses.getByText("Running (1)", { exact: true }).tap();
  await expect(count).toContainText("1 of 2 sessions");
  await expect(lane(screen, "ready")).toHaveCount(0);
  // Leaving the page and coming back keeps the filters, because only a reload clears them.
  // In the app, not by address: a load would clear the state this step is about. A phone's destinations are behind
  // its drawer, which sessionList opens; on a wide screen the call does nothing.
  await hui.sessionList();
  await screen.getByTestId("primary-navigation").getByText("Usage").tap();
  await expect(screen.getByTestId("page-title")).toHaveText("Usage");
  await hui.sessionList();
  await screen.getByTestId("primary-navigation").getByText("Dashboard").tap();
  await expect(count).toContainText("1 of 2 sessions");

  // A reload clears them, and the worker choice counts this machine's sessions.
  await hui.reload();
  await expect(count).toContainText("2 of 2 sessions");
  await expect(hui.picker(filters, "Status: All statuses")).toBeVisible();
  await hui.picker(filters, "Worker: Every machine").tap();
  await workers.getByText("This gateway (2)", { exact: true }).tap();
  await expect(count).toContainText("2 of 2 sessions");
  await hui.provider.release();
  await expect(lane(screen, "ready").getByText("Alpha queue", { exact: true })).toBeVisible();
});
