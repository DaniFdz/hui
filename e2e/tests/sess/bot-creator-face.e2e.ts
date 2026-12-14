/**
 * A Chief of Staff starts an ordinary session with create_session. No sidebar row carries a bot mark: the group the
 * session belongs to draws its chief's own face in the group header, one link per group that opens the chief's chat
 * while the row's title still opens the session; the open session's header shows a "Started by <chief>" chip that leads
 * to the chief's chat too (SESS-081). The chief's own chat also lists
 * what it started: its Run status popover's Sessions section shows the same session, live while it runs, with the
 * section's own count, its state word and the press that opens it (SESS-082).
 */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";

const call = (name: string, input: unknown) => `E2E_CALL:${Buffer.from(JSON.stringify({ name, input })).toString("base64url")}`;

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
    const sessionLink = row.getByRole("link", { name: new RegExp(`^${title}, status`, "u") });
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
    await screen.getByTestId("session-row").filter({ hasText: title }).getByRole("link", { name: new RegExp(`^${title}, status`, "u") }).tap();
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

test("a chief's own chat lists the session it started under Run status, live while it runs", { tags: ["SESS-082"], platforms: ["web"] }, async ({ screen, hui }) => {
  const chief = await hui.createChief();
  const title = "Started by the chief, running";
  const listed = async () => (await hui.api<{ groups: Array<{ sessions: ListedSession[] }> }>("GET", "/__hui/sessions"))
    .groups.flatMap((group) => group.sessions);
  const find = async () => (await listed()).filter((session) => session.title === title);
  try {
    // E2E_REPLAY holds the created session's own first turn open, so it reads "running" until the provider is released:
    // the one state Run status's Sessions section has to prove, not just that the row exists.
    await hui.prompt({ id: chief.sessionId }, call("create_session", {
      prompt: "E2E_REPLAY",
      title,
      cwd: hui.workspace,
      worker: "local",
      worktree: false,
    }));
    await expect.poll(find, { timeout: 30_000 }).toHaveLength(1);
    const [created] = await find();
    await hui.provider.held();
    await expect.poll(async () => (await find())[0]?.status).toBe("running");

    await hui.open(`/bots/${chief.id}`);
    const trigger = screen.getByTestId("run-status-trigger");
    const popover = screen.getByLabel("Run status");
    await expect(trigger).toBeVisible();
    await trigger.tap();
    await expect(popover).toBeVisible();

    // The same Sessions section a parent's own children draw in, fed by what the bot started instead: a head counting
    // what it holds, and a row whose own glyph and state word say the session is live.
    const sessions = popover.getByRole("region", { name: "Sessions" });
    const row = sessions.getByRole("button", new RegExp(`^Open session ${title}, `, "u"));
    await expect(row).toBeVisible();
    await expect(row.getByText("Running", { exact: true })).toBeVisible();
    await expect(sessions.getByText("1 running", { exact: true })).toBeVisible();
    await expect(row).toHaveAttribute("data-session-kind", "running");
    await expect(row).toHaveAccessibleName(/^Open session .+, Running, /u);
    await expect(sessions.getByTestId("run-status-sessions-idle-fold")).toHaveCount(0);

    await row.tap();
    await expect.poll(() => hui.url()).toMatch(new RegExp(`/sessions/${created!.id}$`, "u"));
  } finally {
    await hui.provider.release().catch(() => undefined);
    await hui.api("PATCH", `/__hui/sessions/${chief.sessionId}`, { unread: false });
  }
});
