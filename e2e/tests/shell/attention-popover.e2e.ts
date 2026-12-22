/** The in-app attention popover: a live needs-input event grows it out of its destination's rail icon, a newer event
 * replaces it, a click opens the item, and outside click / reload / the switch keep it away (SHELL-061). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

type FactoryStateView = { decisions: { status: string }[]; drafts: { id: string; title: string }[] };

async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

async function setPopoverSwitch(hui: Hui, on: boolean): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { notifications: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, notifications: { ...settings.notifications, popover: on } });
}

const encodeCall = (name: string, input: Record<string, unknown>) =>
  `E2E_CALL:${Buffer.from(JSON.stringify({ name, input })).toString("base64url")}`;

const ask = (question: string) => encodeCall("ask_user_question", {
  questions: [{
    header: "Scope",
    question,
    options: [
      { label: "The narrow slice", description: "Ships first." },
      { label: "Both slices", description: "Ships together." },
    ],
  }],
});

const draftCall = (title: string) => encodeCall("factory_dispatch", {
  title,
  spec: `# ${title}\n\nWrite a short status note for the operator.`,
  group: "E2E Factory",
});

/** Writes a pending Factory draft of the test's own through the `factory_dispatch` tool and answers its id. */
async function createDraft(hui: Hui, title: string): Promise<string> {
  const session = await hui.createSession({ title: `Drafting ${title}` });
  await hui.prompt(session, draftCall(title));
  await expect.poll(async () => (await hui.api<FactoryStateView>("GET", "/__hui/factory/state")).drafts.find((draft) => draft.title === title)?.id)
    .toBeTruthy();
  return (await hui.api<FactoryStateView>("GET", "/__hui/factory/state")).drafts.find((draft) => draft.title === title)!.id;
}

const factoryCount = (state: FactoryStateView): number =>
  state.decisions.filter((decision) => decision.status === "open").length + state.drafts.length;

test("a new needs-you event opens a popover from its rail icon, replaces it, and a click opens the item", { tags: ["SHELL-061"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.open("/");

  // A waiting chat raised while the Agents page is open pops from the Agents rail icon.
  const waiting = await hui.createSession({ title: "Popover waiting chat" });
  await hui.prompt(waiting, ask("Which slice should this ship?"));
  const popover = screen.getByTestId("attention-popover");
  await expect(popover).toBeVisible();
  await expect(popover).toHaveAttribute("data-section", "agents");
  await expect(popover).toContainText("Needs your input");
  await expect(popover).toContainText("Popover waiting chat");
  await expect(popover.getByRole("button", "Open")).toBeVisible();
  await expect(popover.getByRole("button", "Dismiss")).toBeVisible();

  // Beside its rail icon on a wide screen (under the top bar on a narrow one).
  const size = await hui.viewportSize();
  if (size.width > 900) {
    const rail = await hui.rect('[data-rail="agents"]');
    const card = await hui.rect('[data-testid="attention-popover"]');
    expect(rail && card && card.x >= rail.x + rail.width, "the card grows to the right of the rail icon").toBe(true);
    expect(card && rail && card.y < rail.y + rail.height && rail.y < card.y + card.height, "and beside it vertically").toBe(true);
  }

  // The primary Open button opens the chat where the question waits, and the popover is gone.
  await popover.getByRole("button", "Open").tap();
  await expect.poll(() => hui.url()).toContain(`/sessions/${waiting.id}`);
  await expect(screen.getByTestId("question-card")).toBeVisible();
  await expect(screen.getByTestId("attention-popover")).toHaveCount(0);

  // Two Factory events in a row: the newer popover replaces the older one, and its click opens that draft.
  await createDraft(hui, "Popover draft older");
  await expect(popover).toBeVisible();
  await expect(popover).toHaveAttribute("data-section", "factory");
  await expect(popover).toContainText("Popover draft older");
  const draftId = await createDraft(hui, "Popover draft newer");
  await expect(popover).toContainText("Popover draft newer");
  await expect(popover).toHaveCount(1);
  await popover.getByRole("button", "Open").tap();
  await expect.poll(async () => new URL(await hui.url()).pathname).toBe("/factory");
  const focused = screen.getByTestId("factory-drafts").getByTestId("factory-draft").filter({ hasText: "Popover draft newer" });
  await expect(focused).toHaveAttribute("data-focused", "true");
  await expect(focused).toHaveAttribute("data-draft-id", draftId);
});

test("the popover stays quiet in front, stays dismissed across a reload, and obeys its switch", { tags: ["SHELL-061"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);
  await hui.open("/");

  // In front: the chat is open when it starts waiting, so the rail count moves and no popover covers it.
  const inFront = await hui.createSession({ title: "Already in front" });
  await hui.open(`/sessions/${inFront.id}`);
  await expect(screen.getByLabel("Message")).toBeVisible();
  await hui.prompt(inFront, ask("Should this pop?"));
  await expect(screen.getByTestId("question-card")).toBeVisible();
  await hui.sessionList();
  await expect(screen.getByTestId("nav-agents-count")).toHaveText("1");
  await expect(screen.getByTestId("attention-popover")).toHaveCount(0);

  // A Factory draft raised while reading the chat pops beside the Factory rail icon; its Dismiss cross closes it.
  await hui.open(`/sessions/${inFront.id}`);
  await expect(screen.getByLabel("Message")).toBeVisible();
  await createDraft(hui, "Popover dismissed draft");
  const popover = screen.getByTestId("attention-popover");
  await expect(popover).toBeVisible();
  await expect(popover).toContainText("Popover dismissed draft");
  await popover.getByRole("button", "Dismiss").tap();
  await expect(screen.getByTestId("attention-popover")).toHaveCount(0);

  // Another draft pops again; clicking elsewhere in the chat (not the popover) also dismisses it.
  await createDraft(hui, "Popover outside click draft");
  await expect(popover).toBeVisible();
  await expect(popover).toContainText("Popover outside click draft");
  await screen.getByTestId("transcript").tap();
  await expect(screen.getByTestId("attention-popover")).toHaveCount(0);

  // A reload neither brings the dismissed popover back nor replays old events; the rail count still shows the work.
  await hui.reload();
  await expect(screen.getByLabel("Message")).toBeVisible();
  await hui.sessionList();
  const factoryNow = factoryCount(await hui.api<FactoryStateView>("GET", "/__hui/factory/state"));
  await expect(screen.getByTestId("nav-factory-count")).toHaveText(String(factoryNow));
  await expect(screen.getByTestId("attention-popover")).toHaveCount(0);

  // With the switch off, a new event opens no popover while the rail count still follows the ledger.
  await setPopoverSwitch(hui, false);
  await hui.open(`/sessions/${inFront.id}`);
  await expect(screen.getByLabel("Message")).toBeVisible();
  await createDraft(hui, "Popover silenced draft");
  const expected = factoryNow + 1;
  await hui.sessionList();
  await expect(screen.getByTestId("nav-factory-count")).toHaveText(String(expected));
  await expect(screen.getByTestId("attention-popover")).toHaveCount(0);
});
