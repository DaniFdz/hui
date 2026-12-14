/**
 * A Chief of Staff starts an ordinary session with create_session. No sidebar row carries a bot mark: the group the
 * session belongs to draws its chief's own face in the group header, one link per group that opens the chief's chat
 * while the row's title still opens the session; the open session's header shows a "Started by <chief>" chip that leads
 * to the chief's chat too (SESS-081). The chief's own chat also lists what it started: its Run status popover's Sessions
 * section shows the same sessions a parent's children draw in, sorted into lanes with the fold that hides the idle ones
 * and the count that tints what the operator owes, and the head takes the waiting child's word once nothing else is live
 * (SESS-082).
 */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const call = (name: string, input: unknown) => `E2E_CALL:${Buffer.from(JSON.stringify({ name, input })).toString("base64url")}`;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

type ListedSession = { id: string; title: string; group: string; status: string };

test("a session a chief started draws its chief in the group header, and its own header keeps the Started by chip", { tags: ["SESS-081"], platforms: ["web"] }, async ({ screen, hui }) => {
  const chief = await hui.createChief();
  const title = "Started by the chief";
  const listed = async () => (await hui.api<{ groups: Array<{ sessions: ListedSession[] }> }>("GET", "/__hui/sessions"))
    .groups.flatMap((group) => group.sessions);
  const find = async () => (await listed()).filter((session) => session.title === title);
  try {
    await hui.prompt({ id: chief.sessionId }, call("create_session", {
      prompt: "Report that the chief started you.",
      title,
      cwd: hui.workspace,
      worker: "local",
      worktree: false,
    }));
    await expect.poll(find, { timeout: 30_000 }).toHaveLength(1);
    const [created] = await find();

    // One link per group, in the group header: the row itself draws no bot mark of its own.
    await hui.open("/");
    await hui.sessionList();
    const row = screen.getByTestId("session-row").filter({ hasText: title });
    const sessionLink = row.getByRole("link", { name: new RegExp(`^${escaped(title)}, status`, "u") });
    await expect(sessionLink).toBeVisible();
    const face = screen.getByRole("link", { name: `Open ${chief.name}'s chat` });
    await expect(face).toHaveCount(1);
    await expect(face).toBeVisible();

    // The face opens the chief's chat, never the session. Its header keeps the panel toggle, not an actions menu.
    await face.tap();
    await expect.poll(() => hui.url()).toMatch(new RegExp(`/bots/${chief.id}$`, "u"));
    const botHeader = screen.getByTestId("chat-header");
    await expect(botHeader.getByRole("button", { name: /^(?:Show|Hide) the bot panel$/u })).toBeVisible();
    await expect(botHeader.getByRole("button", /^Actions for/u)).toHaveCount(0);

    // The row's title still opens the session, whose header names the chief that started it. Opening a bot's chat
    // leaves the sidebar on its Bots tab, so the Agents list comes back first.
    await hui.open("/");
    await hui.sessionList();
    await screen.getByRole("tab", "Agents").tap();
    await screen.getByTestId("session-row").filter({ hasText: title }).getByRole("link", { name: new RegExp(`^${escaped(title)}, status`, "u") }).tap();
    await expect.poll(() => hui.url()).toMatch(new RegExp(`/sessions/${created!.id}$`, "u"));
    await hui.expectLinkTo(screen.getByTestId("chat-header"), `Started by ${chief.name}`, `/bots/${chief.id}`);
    const chip = screen.getByTestId("chat-pane-creator");
    await expect(chip).toBeVisible();
    // The chip drops the words "Started by" where the header line is narrow, a phone's drawer layout among them, and keeps
    // the accessibility tree's full sentence: the name is the chip's accessible name at any width, its painted text the
    // bot's own name.
    await expect(chip).toHaveAccessibleName(`Started by ${chief.name}`);
    expect(await hui.textOf(chip)).toContain(chief.name);
    await chip.tap();
    await expect.poll(() => hui.url()).toMatch(new RegExp(`/bots/${chief.id}$`, "u"));
  } finally {
    await hui.api("PATCH", `/__hui/sessions/${chief.sessionId}`, { unread: false });
  }
});

test("a chief's own chat lists the sessions it started under Run status, in lanes, folds and an escalating count", { tags: ["SESS-082"], platforms: ["web"] }, async ({ screen, hui }) => {
  const chief = await hui.createChief();
  const live = "Started by the chief, running";
  const asks = "Started by the chief, waiting";
  const rest = "Started by the chief, resting";
  const question = "Which slice should ship first?";
  const asked = call("ask_user_question", { questions: [{
    header: "Scope",
    question,
    options: [
      { label: "The interface", description: "Rows, folds and counts first." },
      { label: "The registry", description: "The server projection first." },
    ],
  }] });
  const listed = async () => (await hui.api<{ groups: Array<{ sessions: ListedSession[] }> }>("GET", "/__hui/sessions"))
    .groups.flatMap((group) => group.sessions);
  const found = async (title: string) => (await listed()).find((session) => session.title === title);
  const start = async (title: string, prompt: string) => {
    await hui.prompt({ id: chief.sessionId }, call("create_session", { prompt, title, cwd: hui.workspace, worker: "local", worktree: false }));
    await expect.poll(async () => (await found(title))?.status, { timeout: 30_000 }).toBeDefined();
  };
  const settles = async (title: string, status: string) => {
    await expect.poll(async () => (await found(title))?.status, { timeout: 30_000 }).toBe(status);
    return (await found(title))!;
  };
  try {
    // A child holding a question, and one that already finished: the two lanes the section sorts apart, both settled
    // enough to read before the third starts.
    await start(asks, asked);
    const waiting = await settles(asks, "waiting");
    await start(rest, "Report that the chief started you.");
    await settles(rest, "idle");
    // The live one goes last: E2E_REPLAY holds its first turn open at the provider's barrier until this test lets go,
    // so it reads "running" for as long as the section has to prove it.
    await start(live, "E2E_REPLAY");
    await hui.provider.held();
    await settles(live, "running");

    await hui.open(`/bots/${chief.id}`);
    const trigger = screen.getByTestId("run-status-trigger");
    const popover = screen.getByLabel("Run status");
    await expect(trigger).toBeVisible();
    await trigger.tap();
    await expect(popover).toBeVisible();

    // The same Sessions section a parent's own children draw in, fed by what the bot started instead: its head counts
    // what it holds and names the tint, a question outranks live work, and a row's line is its name too.
    const sessions = popover.getByRole("region", { name: "Sessions" });
    const count = sessions.getByText("1 needs you", { exact: true });
    await expect(count).toBeVisible();
    await expect(count).toHaveAttribute("data-status", "waiting");
    await expect(sessions.getByRole("button", { name: /^Open session /u }).first())
      .toHaveAccessibleName(new RegExp(`^Open session ${escaped(asks)}, Waiting, ${escaped(question)}`, "u"));
    const asking = sessions.getByRole("button", { name: new RegExp(`^Open session ${escaped(asks)}`, "u") });
    await expect(asking).toHaveAttribute("data-session-kind", "waiting");
    await expect(asking).toHaveAttribute("data-lane", "needs-you");
    const working = sessions.getByRole("button", { name: new RegExp(`^Open session ${escaped(live)}`, "u") });
    await expect(working).toHaveAttribute("data-session-kind", "running");
    await expect(working).toHaveAttribute("data-lane", "working");

    // The finished child spends no room of its own: it sits behind the idle fold until the operator opens it.
    const idleFold = sessions.getByTestId("run-status-sessions-idle-fold");
    await expect(idleFold.getByText(/^1 idle/u)).toBeVisible();
    const resting = sessions.getByRole("button", { name: new RegExp(`^Open session ${escaped(rest)}`, "u") });
    await expect(resting).toBeHidden();
    await idleFold.getByText(/^1 idle/u).tap();
    await expect(resting).toBeVisible();
    await expect(resting).toHaveAttribute("data-lane", "idle");

    // Once the live child settles, the question is all that is left: the head takes its word and keeps the tint.
    await hui.provider.release();
    await settles(live, "idle");
    await expect(popover.getByTestId("run-status-head-close").getByText("Session waiting", { exact: true })).toBeVisible();
    await expect(count).toHaveAttribute("data-status", "waiting");

    await asking.tap();
    await expect.poll(() => hui.url()).toMatch(new RegExp(`/sessions/${waiting.id}$`, "u"));
  } finally {
    await hui.provider.release().catch(() => undefined);
    await hui.api("PATCH", `/__hui/sessions/${chief.sessionId}`, { unread: false });
  }
});
