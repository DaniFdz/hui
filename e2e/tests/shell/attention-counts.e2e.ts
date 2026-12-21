/** What waits on the operator is counted on the rail from any page (SHELL-060), and a Factory link opens the decision
 * card or pending draft it names (FACTORY-016). */
import { expect } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

type AttentionCountsView = { dashboard: number; agents: number; bots: number; factory: number };
type FactoryStateView = {
  decisions: { id: string; laneId: string; status: string }[];
  drafts: { id: string; title: string }[];
};

/** Turns the preview on through the gateway, as Labs' switch does. */
async function enableFactory(hui: Hui): Promise<void> {
  const settings = await hui.api<Record<string, unknown> & { labs: Record<string, unknown> }>("GET", "/__hui/settings");
  await hui.api("PUT", "/__hui/settings", { ...settings, labs: { ...settings.labs, factory: true } });
}

/** The gateway's Factory state: the seeded ledger plus whatever earlier tests in a shared run left in it. */
const factoryState = (hui: Hui) => hui.api<FactoryStateView>("GET", "/__hui/factory/state");

/** What the Factory rail counts right now: open decisions plus pending drafts. */
const factoryCount = (state: FactoryStateView): number =>
  state.decisions.filter((decision) => decision.status === "open").length + state.drafts.length;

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
  await expect.poll(async () => (await factoryState(hui)).drafts.find((draft) => draft.title === title)?.id)
    .toBeTruthy();
  return (await factoryState(hui)).drafts.find((draft) => draft.title === title)!.id;
}

const bots = (hui: Hui, body: Record<string, unknown>) =>
  hui.api<{ bot: { id: string; sessionId: string; status: string } }>("POST", "/__hui/bots", { soul: "# Who I am\nA terse fixture bot.\n", ...body }).then((created) => created.bot);

test("the rail counts what waits on the operator, and draws no count at zero", { tags: ["SHELL-060"], platforms: ["web"] }, async ({ screen, hui }) => {
  // Nothing waits, and the Factory preview is off: the gateway counts zero on every rail and no badge is drawn.
  const idle = await hui.api<{ counts: AttentionCountsView }>("GET", "/__hui/attention");
  expect(idle.counts).toEqual({ dashboard: 0, agents: 0, bots: 0, factory: 0 });
  await hui.open("/");
  await hui.sessionList();
  for (const id of ["nav-dashboard-count", "nav-agents-count", "nav-bots-count", "nav-factory-count"]) {
    await expect(screen.getByTestId(id)).toHaveCount(0);
  }

  // Factory on: the Factory count is the ledger's open decisions plus its pending drafts, and the Dashboard total is
  // the same number while nothing else waits. The test writes a draft of its own so a shared run's earlier tests cannot
  // decide the count it reads.
  await enableFactory(hui);
  const baseline = factoryCount(await factoryState(hui));
  await createDraft(hui, "Rail attention draft");
  const expectedFactory = baseline + 1;
  await hui.open("/");
  await hui.sessionList();
  await expect(screen.getByTestId("nav-factory-count")).toHaveText(String(expectedFactory));
  await expect(screen.getByTestId("nav-dashboard-count")).toHaveText(String(expectedFactory));
  await expect(screen.getByTestId("nav-agents-count")).toHaveCount(0);
  await expect(screen.getByTestId("nav-bots-count")).toHaveCount(0);

  // A session asking the operator a question counts once on Agents, though its live ask is also on the board.
  const session = await hui.createSession({ title: "Waiting for instruction" });
  await hui.open(`/sessions/${session.id}`);
  await hui.prompt(session, ask("Which slice should this ship?"));
  await expect(screen.getByTestId("question-card")).toBeVisible();
  await hui.open("/");
  await hui.sessionList();
  await expect(screen.getByTestId("nav-agents-count")).toHaveText("1");
  await expect(screen.getByTestId("nav-dashboard-count")).toHaveText(String(expectedFactory + 1));
  await expect(screen.getByTestId("nav-factory-count")).toHaveText(String(expectedFactory));

  // A bot waiting on permission counts once on Bots: the rail carries the number, never the old unread dot.
  const asker = await bots(hui, { name: "Asker", disabledTools: ["bash"] });
  await expect.poll(async () => (await hui.api<{ bot: { status: string } }>("GET", `/__hui/bots/${asker.id}`)).bot.status, { timeout: 60_000 })
    .toBe("idle");
  await hui.open(`/bots/${asker.id}`);
  await screen.getByLabel("Message").fill("E2E_REQUEST_ACCESS run the fixture suite");
  await screen.getByRole("button", "Send message").tap();
  await expect(screen.getByTestId("question-card").getByRole("radiogroup", "Allow access to bash (powerful)?")).toBeVisible();
  await hui.open("/");
  await hui.sessionList();
  await expect(screen.getByTestId("nav-bots-count")).toHaveText("1");
  await expect(screen.getByTestId("nav-dashboard-count")).toHaveText(String(expectedFactory + 2));
  await expect(screen.getByLabel("Bots", { exact: true })).toBeVisible();
});

test("a Factory link focuses the decision card or pending draft it names", { tags: ["FACTORY-016"], platforms: ["web"] }, async ({ screen, hui }) => {
  await enableFactory(hui);

  // A decision link opens its lane and marks the open card it names.
  const open = (await factoryState(hui)).decisions.find((decision) => decision.status === "open");
  expect(open, "the seeded Factory ledger holds an open decision").toBeTruthy();
  await hui.open(`/factory?lane=${open!.laneId}&decision=${open!.id}`);
  const detail = screen.getByTestId("factory-rc-detail");
  await expect(detail).toBeVisible();
  await expect(detail).toHaveAttribute("data-decision-id", open!.id);
  await expect(detail).toHaveAttribute("data-focused", "true");
  await expect(screen.getByTestId("factory-lane-page")).toBeVisible();

  // A draft link opens the Control Room and marks that draft row alone.
  const draftId = await createDraft(hui, "Focused draft for the link");
  await hui.open(`/factory?draft=${draftId}`);
  const drafts = screen.getByTestId("factory-drafts");
  await expect(drafts).toBeVisible();
  const focused = drafts.getByTestId("factory-draft").filter({ hasText: "Focused draft for the link" });
  await expect(focused).toHaveAttribute("data-focused", "true");
  await expect(focused).toHaveAttribute("data-draft-id", draftId);

  // A plain Control Room visit marks nothing.
  await hui.open("/factory");
  await expect(drafts.getByTestId("factory-draft").filter({ hasText: "Focused draft for the link" }))
    .toHaveAttribute("data-focused", "false");
});
