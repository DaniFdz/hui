/** An automation task can be a codemode script: a quiet one sends nothing, and one that prompts sends exactly one message (SET-106). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

/**
 * How many messages the operator actually sent to a session: the server's own receipt of what reached it. The chat the
 * script prompts is not what this use case is about, so the count is read rather than driven.
 */
async function userMessages(hui: Pick<Hui, "api">, sessionId: string): Promise<string[]> {
  const { snapshot } = await hui.api<{ snapshot: { transcript: { kind: string; role?: string; text?: string }[] } }>(
    "POST",
    `/__hui/sessions/${sessionId}/open`,
  );
  return snapshot.transcript
    .filter((entry) => entry.kind === "message" && entry.role === "user")
    .map((entry) => entry.text ?? "");
}

/**
 * Daily, and never due while the test runs: every run in this spec is manual, so a schedule that fires on its own would
 * add a second user message to the session and break the exact count this use case is about.
 */
const EVERY_WEEKDAY_AT_NINE = "0 9 * * 1-5";

test("a silent script automation sends nothing, and one that prompts sends one message", { tags: ["SET-106"], platforms: ["web"] }, async ({ screen, hui }) => {
  const session = await hui.createSession({ title: "Script automation session" });
  // Opening it first is the baseline the quiet run must not move.
  await expect.poll(async () => (await userMessages(hui, session.id)).length).toBe(0);

  await hui.open("/cron");
  await screen.getByPlaceholder("Nightly review").fill("Quiet script");
  await screen.getByLabel("Session").first().tap();
  await screen.getByText("Script automation session", { exact: true }).last().tap();
  await hui.picker(screen, { prefix: "Task kind" }).tap();
  await screen.getByRole("listbox", "Task kind").getByRole("option", { name: "Script" }).tap();
  // The script row is the one that is drawn now; the prompt row it replaced is gone.
  await expect(screen.getByPlaceholder("await hui.prompt(\"Summarise today\")")).toBeVisible();
  await expect(screen.getByPlaceholder("What should the session do?")).toBeHidden();
  await screen.getByPlaceholder("await hui.prompt(\"Summarise today\")").fill("text(\"nothing to report\");");
  await screen.getByPlaceholder("0 9 * * 1-5").fill(EVERY_WEEKDAY_AT_NINE);
  await screen.getByRole("button", "Create task").tap();

  // The task row says what it is, where the other task facts are drawn.
  const row = screen.getByRole("button", "Edit Quiet script");
  await expect(row).toContainText("script");

  const run = screen.getByTestId("automation-run").filter({ hasText: "Quiet script" }).first();
  await screen.getByRole("button", "Run now: Quiet script").tap();
  await expect(run.getByText("Completed", { exact: true })).toBeVisible({ timeout: 60_000 });
  // What the script printed is drawn as code, and the run says no prompt went out.
  await expect(run.getByTestId("automation-script-output")).toHaveText("nothing to report");
  await expect(run.getByText("No prompt sent", { exact: true })).toBeVisible();
  await expect.poll(async () => (await userMessages(hui, session.id)).length).toBe(0);

  // A script that asks for a prompt delivers exactly one, and its run says so.
  await screen.getByPlaceholder("Nightly review").fill("Prompting script");
  await screen.getByLabel("Session").first().tap();
  await screen.getByText("Script automation session", { exact: true }).last().tap();
  await hui.picker(screen, { prefix: "Task kind" }).tap();
  await screen.getByRole("listbox", "Task kind").getByRole("option", { name: "Script" }).tap();
  await screen.getByPlaceholder("await hui.prompt(\"Summarise today\")").fill("await hui.prompt(\"E2E_SCRIPT_PROMPT: summarise today\");");
  await screen.getByPlaceholder("0 9 * * 1-5").fill(EVERY_WEEKDAY_AT_NINE);
  await screen.getByRole("button", "Create task").tap();

  const prompting = screen.getByTestId("automation-run").filter({ hasText: "Prompting script" }).first();
  await screen.getByRole("button", "Run now: Prompting script").tap();
  await expect(prompting.getByText("Completed", { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(prompting.getByText("Prompt sent", { exact: true })).toBeVisible();
  await expect.poll(async () => (await userMessages(hui, session.id)).length, { timeout: 120_000 }).toBe(1);
  expect(await userMessages(hui, session.id)).toEqual(["E2E_SCRIPT_PROMPT: summarise today"]);
});
