/** The model chip's reasoning controls offer Off, Plan-first and Full-auto, keep the choice with the session, wait for a
 * run to settle, start New Session on Settings' own default, draw that mode as a switch on New Session's form itself in
 * step with the chip, reach a worker, and a session a Chief of Staff starts runs Autonomous under it (CHAT-088). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

const call = (name: string, input: unknown) => `E2E_CALL:${Buffer.from(JSON.stringify({ name, input })).toString("base64url")}`;

const reply = (text: string) => `E2E_REPLY:${Buffer.from(text, "utf8").toString("base64url")}`;

/** The plan card an Autonomous session shows its operator for a screen change: the current screen and the planned one. */
const PLAN = `<div id="plan">
<h3>The thinking picker, before and after</h3>
<div class="pair">
<div class="screen"><h4>Before</h4><p>Speed: Fast</p><p>Effort: High</p></div>
<div class="screen"><h4>After</h4><p>Speed: Fast</p><p>Effort: High</p><p>Autonomy: Autonomous</p></div>
</div>
</div>`;

/** What the session says after showing the card: the short plan and the one question that asks for approval. */
const PLAN_QUESTION = "Before, the picker ends at Effort. After, Autonomy sits under Speed with Autonomous chosen. Evidence: typecheck, build, session and worker tests. Risks: a chief-started session keeps its plan as text. Stops at a draft pull request. Approve this plan, or tell me what to change?";

const say = (text: string) => `E2E_SAY:${Buffer.from(text, "utf8").toString("base64url")}`;

type Listed = { groups: Array<{ sessions: Array<{ id: string; title: string; status: string }> }> };
type Bots = { bots: Array<{ id: string; name: string; sessionId: string }> };

const chiefIdle = (hui: Hui, chief: { sessionId: string }) => expect.poll(async () => (await hui.api<Listed>("GET", "/__hui/sessions"))
  .groups.flatMap((group) => group.sessions).find((session) => session.id === chief.sessionId)?.status, { timeout: 30_000 }).toBe("idle");

test("Autonomous is chosen in the model chip's reasoning controls, stays with the session, and reports in its own chat", { tags: ["CHAT-088"], platforms: ["web"] }, async ({ screen, hui }) => {
  const chief = (await hui.api<Bots>("GET", "/__hui/bots")).bots.find((bot) => bot.name === "Chief of Staff")!;
  const { id } = await hui.createSession({ title: "Autonomy plan" });
  await hui.open(`/sessions/${id}`);
  const picker = screen.getByTestId("model-picker-trigger");
  const autonomy = () => screen.getByRole("radiogroup", { name: "Autonomy" });
  await picker.tap();
  await autonomy().getByRole("radio", { name: "Plan-first" }).tap();
  await expect(picker).toHaveAccessibleName(/^Model: HUI SDK Fixture · Thinking: High, plan-first$/u);
  await hui.reload();
  await expect(picker).toHaveAccessibleName(/^Model: HUI SDK Fixture · Thinking: High, plan-first$/u);

  await screen.getByLabel("Message").fill(`${call("show_widget", { title: "Plan: the thinking picker", widget_code: PLAN })} ${say(PLAN_QUESTION)}`);
  await screen.getByRole("button", "Send message").tap();
  await expect(screen.getByLabel("Widget: Plan: the thinking picker")).toBeVisible();
  await expect(screen.getByTestId("transcript")).toContainText("Approve this plan, or tell me what to change?");

  // The operator supervises this session, so its prompt asks for the form that explains the change and bundles chief-mode.
  const tools = await hui.api<{ prompt: string }>("GET", `/__hui/sessions/${id}/tools`);
  expect(tools.prompt).toContain("before/after card with `show_widget`, following the `visualize` skill");
  expect(tools.prompt).toContain("`mermaid` diagram");
  expect(tools.prompt).toContain("a short text plan is the right plan");
  expect(tools.prompt).toContain("chief-mode");
  expect(tools.prompt).toContain("submit_plan");
  expect(tools.prompt).not.toContain("A chief reads text and cannot see a widget");

  // Nothing started before the approval: the next turn answers the operator's answer.
  await screen.getByLabel("Message").fill("Approved, go ahead");
  await screen.getByRole("button", "Send message").tap();
  await expect(screen.getByTestId("transcript")).toContainText("Fixture response.");

  // The session the operator started reports in its own chat: no chief is pushed a heartbeat turn.
  await hui.open(`/bots/${chief.id}`);
  await expect(screen.getByTestId("transcript").getByText(/Autonomous session "Autonomy plan"/u)).toHaveCount(0);

  await hui.open(`/sessions/${id}`);
  await picker.tap();
  await autonomy().getByRole("radio", { name: "Off" }).tap();
  await expect(picker).toHaveAccessibleName(/^Model: HUI SDK Fixture · Thinking: High$/u);

  // A run under way does not let the mode change under it: the three choices wait for the turn to settle.
  // The popover is open from the check above, so this tap closes it and the composer takes the message.
  await picker.tap();
  await screen.getByLabel("Message").fill("E2E_REPLAY");
  await screen.getByRole("button", "Send message").tap();
  await hui.provider.held();
  await picker.tap();
  for (const name of ["Off", "Plan-first", "Full-auto"]) await expect(autonomy().getByRole("radio", { name })).toBeDisabled();
  await hui.provider.release();
  await expect(screen.getByLabel("Session status: Idle")).toBeVisible();
  for (const name of ["Off", "Plan-first", "Full-auto"]) await expect(autonomy().getByRole("radio", { name })).toBeEnabled();
});

test("New Session opens on Settings' default each time and carries the mode it was given", { tags: ["CHAT-088"], platforms: ["web"] }, async ({ screen, hui }) => {
  const picker = screen.getByTestId("model-picker-trigger");
  const autonomy = () => screen.getByRole("radiogroup", { name: "Autonomy" });
  await hui.open("/");
  await screen.getByPlaceholder("~/").fill(hui.workspace);
  await screen.getByPlaceholder("What should this session work on?").fill("Start on Full-auto");
  // Settings ships plan-first as the default, and the form may choose another mode before it starts the session.
  await picker.tap();
  await expect(autonomy().getByRole("radio", { name: "Plan-first" })).toHaveAttribute("aria-checked", "true");
  await autonomy().getByRole("radio", { name: "Full-auto" }).tap();
  await expect(picker).toHaveAccessibleName(/^Model: .+ · Thinking: .+, full-auto$/u);
  await picker.tap();
  await screen.getByRole("button", "Start session").tap();

  await expect(screen.getByTestId("transcript").getByText("Fixture response.")).toBeVisible();
  await expect(picker).toHaveAccessibleName(/^Model: .+ · Thinking: .+, full-auto$/u);

  // A second visit opens on the default again, not on the last session's mode.
  await hui.open("/");
  await screen.getByPlaceholder("~/").fill(hui.workspace);
  await screen.getByPlaceholder("What should this session work on?").fill("Back to the default");
  await picker.tap();
  await expect(autonomy().getByRole("radio", { name: "Plan-first" })).toHaveAttribute("aria-checked", "true");
});

test("New Session draws the mode it starts on as a three-way switch, and the switch and the model picker stay in step", { tags: ["CHAT-088"], platforms: ["web"] }, async ({ screen, hui }) => {
  const autonomySwitch = screen.getByTestId("new-session-autonomy-switch");
  const picker = screen.getByTestId("model-picker-trigger");
  const autonomy = () => screen.getByRole("radiogroup", { name: "Autonomy" });
  const option = (name: string) => autonomySwitch.getByRole("button", { name });
  await hui.open("/");
  await screen.getByPlaceholder("~/").fill(hui.workspace);
  await screen.getByPlaceholder("What should this session work on?").fill("Start on Full-auto");

  // The mode is on the form itself, so it is read and changed without opening the model chip first: one tap switches it.
  await expect(autonomySwitch).toBeVisible();
  await expect(autonomySwitch).toHaveAccessibleName("Choose autonomy mode");
  await expect(option("Plan-first")).toHaveAttribute("aria-pressed", "true");
  await option("Full-auto").tap();
  await expect(option("Full-auto")).toHaveAttribute("aria-pressed", "true");
  await expect(option("Plan-first")).toHaveAttribute("aria-pressed", "false");

  // One choice, two controls: the model chip opens on the mode the form shows, and its own choice moves the switch.
  await picker.tap();
  await expect(autonomy().getByRole("radio", { name: "Full-auto" })).toHaveAttribute("aria-checked", "true");
  await autonomy().getByRole("radio", { name: "Off" }).tap();
  await expect(option("Off")).toHaveAttribute("aria-pressed", "true");
  await expect(option("Full-auto")).toHaveAttribute("aria-pressed", "false");
  await picker.tap();
  await expect(picker).toHaveAccessibleName(/^Model: .+ · Thinking: .+$/u);
});

test("Full-auto reaches a session on a worker, and stays with it", { tags: ["CHAT-088"], platforms: ["web"] }, async ({ screen, hui }) => {
  const worker = await hui.addWorker("autonomy-box");
  const { session } = await hui.api<{ session: { id: string } }>("POST", "/__hui/sessions", { cwd: worker.home, title: "Worker autonomy", worker: worker.id });
  await hui.open(`/sessions/${session.id}`);
  const picker = screen.getByTestId("model-picker-trigger");
  await picker.tap();
  await screen.getByRole("radiogroup", { name: "Autonomy" }).getByRole("radio", { name: "Plan-first" }).tap();
  await expect(picker).toHaveAccessibleName(/, plan-first$/u, { timeout: 60_000 });
  await hui.reload();
  await expect(screen.getByTestId("model-picker-trigger")).toHaveAccessibleName(/, plan-first$/u, { timeout: 60_000 });
});

test("a session a Chief of Staff starts runs Autonomous in the shared status store without pushing heartbeats into the chief chat", { tags: ["CHAT-088"], platforms: ["web"] }, async ({ screen, hui }) => {
  // A chief of its own group, which names this test's workspace as the directory its sessions run in, so the fixtures
  // delete it and its chat with the rest of the test.
  const chief = await hui.createChief();
  const find = async () => (await hui.api<Listed>("GET", "/__hui/sessions")).groups.flatMap((group) => group.sessions)
    .find((session) => session.title === "Autonomous lead");
  try {
    await hui.prompt({ id: chief.sessionId }, call("create_session", {
      prompt: reply("Ready for review: one pull request, its checks pass."),
      cwd: hui.workspace,
      title: "Autonomous lead",
      group: chief.group,
      worker: "local",
      worktree: false,
    }));
    await expect.poll(find, { timeout: 60_000 }).toBeTruthy();
    const lead = (await find())!;
    const tools = await hui.api<{ prompt: string }>("GET", `/__hui/sessions/${lead.id}/tools`);
    expect(tools.prompt).toContain("## Autonomous mode");
    expect(tools.prompt).toContain("Autonomous mode is on for this session, in `plan-first`");
    expect(tools.prompt).toContain("## PR lead");
    expect(tools.prompt).toContain("A chief reads text and cannot see a widget");
    expect(tools.prompt).toContain("`mermaid` diagram or a table stays readable to them");
    expect(tools.prompt).not.toContain("before/after card with `show_widget`");

    // Shared coordination store tracks the session; the Chief's chat receives zero heartbeat push turns.
    const board = await hui.api<{ groups: Array<{ group: string; sessions: Array<{ sessionId: string; state: string }> }> }>("GET", "/__hui/coordination");
    const row = board.groups.find((g) => g.group === chief.group)?.sessions.find((s) => s.sessionId === lead.id);
    expect(row?.sessionId).toBe(lead.id);

    await hui.open(`/bots/${chief.id}`);
    await chiefIdle(hui, chief);
    await expect(screen.getByTestId("transcript")).not.toContainText(/\[routine: Heartbeat\]/u);
    await hui.api("PATCH", `/__hui/sessions/${chief.sessionId}`, { unread: false });
  } finally {
    const lead = await find();
    if (lead) await hui.api("DELETE", `/__hui/sessions/${lead.id}`);
  }
});
