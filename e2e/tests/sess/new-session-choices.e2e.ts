/** New Session starts on the chosen model, effort and speed, and reopens recent chats (SESS-004, SESS-006). */
import { expect } from "e2e";
import { expectChatTitle } from "./chat-header.ts";
import { test } from "../../fixtures/hui.ts";

type Listed = { groups: { sessions: { id: string; title: string; model?: string }[] }[] };

test("the model, effort and speed chosen on New Session are what the session starts on", { tags: ["SESS-004"], platforms: ["web"] }, async ({ screen, hui }) => {
  const picker = screen.getByTestId("model-picker-trigger");
  const popover = screen.getByTestId("model-picker-popover");
  const options = popover.getByRole("listbox", { name: "Model" });
  const effort = () => popover.getByLabel("Thinking effort");

  await hui.open("/");
  await screen.getByPlaceholder("~/").fill(hui.workspace);
  await screen.getByPlaceholder("What should this session work on?").fill("Run on Opus");
  // One chip carries the model and its reasoning: opening it shows the models and, below them, the reasoning controls.
  await expect(picker).toHaveAccessibleName(/^Model: HUI SDK Fixture · Thinking: High, plan-first$/u);
  await picker.tap();
  await expect(effort()).toBeVisible();
  await expect(popover.getByRole("region", { name: "Reasoning" })).toBeVisible();
  // The fixture model has no fast mode, so the picker holds Effort and Autonomy alone.
  await expect(popover.getByRole("radiogroup", { name: "Speed" })).toHaveCount(0);
  await expect(popover.getByRole("radiogroup", { name: "Autonomy" }).getByRole("radio")).toHaveCount(3);
  await picker.tap();
  await expect(effort()).toBeHidden();

  await picker.tap();
  await popover.getByLabel("Search models").fill("opus");
  await expect(options.getByRole("option", { name: /^HUI SDK Fixture\b/u })).toBeHidden();
  await options.getByRole("option", { name: /^Opus fixture\b/u }).tap();
  await expect(popover).toBeHidden();
  await expect(picker).toHaveAccessibleName(/^Model: Opus fixture · Thinking: High, plan-first$/u);

  await picker.tap();
  // Choosing a level keeps the picker open; the chip behind it already names the choice.
  await effort().fill("0");
  await expect(picker).toHaveAccessibleName(/^Model: Opus fixture · Thinking: Low, plan-first$/u);
  await expect(effort()).toBeVisible();
  // The Opus fixture's own fast mode adds Speed, and the chip says so.
  await popover.getByRole("radiogroup", { name: "Speed" }).getByRole("radio", { name: "Fast" }).tap();
  await expect(picker).toHaveAccessibleName(/^Model: Opus fixture · Thinking: Low, fast, plan-first$/u);
  await picker.tap();
  await screen.getByRole("button", "Start session").tap();

  await expect(screen.getByTestId("transcript").getByText("Fixture response.")).toBeVisible();
  // The session starts on the model, the level and the speed New Session was left on, and its header says so.
  await expect(screen.getByTestId("model-picker-trigger")).toHaveAccessibleName(/^Model: Opus fixture · Thinking: Low, fast, plan-first$/u);
  const sessions = (await hui.api<Listed>("GET", "/__hui/sessions")).groups.flatMap((group) => group.sessions);
  expect(sessions.find((session) => session.title === "Run on Opus")?.model).toBe("hui-e2e/anthropic/claude-opus-5-5");
});

test("Recent chats lists the five most recently updated top-level sessions that are not archived, and opens one", { tags: ["SESS-006"], platforms: ["web"] }, async ({ screen, hui }) => {
  const ids: string[] = [];
  for (const title of ["Recent 0", "Recent 1", "Recent 2", "Recent 3", "Recent 4"]) ids.push((await hui.createSession({ title })).id);
  const parent = await hui.createSession({ title: "Recent parent" });
  await hui.createSubagent(parent);
  const archived = await hui.createSession({ title: "Recent archived" });
  await hui.api("PATCH", `/__hui/sessions/${archived.id}`, { archived: true });
  await hui.prompt({ id: ids[0]! }, "Bring Recent 0 back up");
  const recent = screen.getByLabel("Recent chats");

  await hui.open("/");
  await expect.poll(() => recent.getByRole("button").allTextContents())
    .toEqual(["Recent 0", "Recent parent", "Recent 4", "Recent 3", "Recent 2"].map((title) => `${title} this hour`));
  await recent.getByRole("button", "Open Recent 3").tap();
  await expectChatTitle(screen, "Recent 3");
  expect(await hui.url()).toMatch(new RegExp(`/sessions/${ids[3]}$`, "u"));
});
