/** Settings → Models account priority and the models a connection offers: removing the connection (SET-038), adding and removing accounts (SET-043), choosing the models a provider offers (SET-037) and the models a newer upstream catalog added (SET-109). */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Screen } from "e2e";
import { test, type Hui } from "../../fixtures/hui.ts";

type Provider = { id: string; configured: boolean; authenticated: boolean; accounts: { id: string; name: string }[]; selected: string[]; models: { id: string; name: string; contextWindow?: number; maxTokens?: number }[] };
type Snapshot = { providers: Provider[] };
type Pi = { model: { catalog: { provider: string; id: string; name: string }[] } };

/** OpenAI's API-key sign-in asks PI for the key and saves it locally, so a card can be added without a live provider. */
const PROVIDER = "openai";
const CARD = "OpenAI";
const KEY = "sk-e2e-not-a-secret";
const ADDED = `${CARD} added. You can change its models any time.`;

const snapshot = (hui: Hui) => hui.api<Snapshot>("GET", "/__hui/providers");
const configured = async (hui: Hui, id = PROVIDER) => (await snapshot(hui)).providers.find((provider) => provider.id === id);
/** Leaves the run without a connection a failed test could not remove. */
const disconnect = (hui: Hui) => hui.api("DELETE", `/__hui/providers/${PROVIDER}`).catch(() => undefined);
/** The model labels the picker draws for a provider's catalog. */
const labels = (models: Provider["models"]) => models.map((model) =>
  `${model.name} ${model.id} Context: ${model.contextWindow?.toLocaleString() ?? "reported during the session"} · Max output: ${model.maxTokens?.toLocaleString() ?? "CLI-managed"}`);

/** The PI-ready page replaces the loading page's provider section, folding its disclosures. */
const modelsReady = async (screen: Screen) => {
  await expect(screen.getByText(/^Saved by HUI\./u)).toBeVisible({ timeout: 60_000 });
  await expect(screen.getByRole("button", "Connect a provider")).toBeVisible();
  await expect(screen.getByRole("button", "Connect a provider")).toBeEnabled();
};

/** Opens Settings → Models once both PI and the final provider section have loaded. */
const openModels = async (screen: Screen, hui: Hui) => {
  await hui.open("/settings/models");
  await modelsReady(screen);
};

/** Submits the key and leaves the wizard's model step, which saves the one model it holds and closes the dialog. */
const signIn = async (screen: Screen, name: string, key: string) => {
  await screen.getByLabel("Label when email is unavailable (optional)", { exact: true }).fill(name);
  await screen.getByRole("button", /^API key /u).tap();
  await screen.getByLabel("Enter OpenAI API key", { exact: true }).fill(key);
  await screen.getByRole("button", "Continue").tap();
  await expect(screen.getByText("Account connected. Choose a model when you want to test a reply.", { exact: true })).toBeVisible();
  const close = screen.getByRole("button", "Close provider dialog");
  await expect(close).toBeEnabled();
  await close.tap();
  await expect(close).toBeHidden();
};

/** Adds the provider connection from Settings → Models and returns the notices it showed. */
const addProvider = async (screen: Screen, hui: Hui, name: string) => {
  await openModels(screen, hui);
  await screen.getByRole("button", "Connect a provider").tap();
  await screen.getByRole("button", /^OpenAI /u).tap();
  await signIn(screen, name, KEY);
  await expect(screen.getByText(ADDED, { exact: true })).toBeVisible();
};

const addAccount = async (screen: Screen, name: string, key: string) => {
  await screen.getByRole("button", "Add account").tap();
  await signIn(screen, name, key);
};

/** A pi.dev catalog newer than the pinned Pi data, which HUI keeps in its own providers directory and restores
 * without a network. */
const LAST_MODIFIED = Date.parse("2100-01-01T00:00:00Z");
const UPSTREAM = { id: "gpt-upstream-e2e", name: "GPT Upstream E2E", provider: PROVIDER, api: "openai-responses",
  baseUrl: "https://api.openai.com/v1", reasoning: false, contextWindow: 400_000, maxTokens: 100_000, input: ["text"],
  cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } };
/** Writes HUI's copy of the upstream catalog, the file it reads a provider's overlay from. */
const writeStore = async (hui: Hui, catalog: unknown) => {
  await mkdir(join(hui.configDir, "providers"), { recursive: true });
  await writeFile(join(hui.configDir, "providers", "models-store.json"), JSON.stringify(catalog));
};

test("Remove asks before dropping a provider connection, Keep connection leaves it, and Confirm removal keeps the models PI configures itself", { tags: ["SET-038"], platforms: ["web"] }, async ({ screen, hui }) => {
  const page = screen.getByTestId("settings-page");
  const pi = await hui.api<Pi>("GET", "/__hui/pi");
  try {
    await addProvider(screen, hui, "Personal");
    const remove = screen.getByRole("button", `Remove ${CARD}`);
    await expect(remove).toBeVisible();

    await remove.tap();
    await expect(screen.getByText("Remove this HUI connection and its saved credentials? PI configuration is kept. Existing sessions keep their current runtime until reopened.", { exact: true })).toBeVisible();
    await screen.getByRole("button", "Keep connection").tap();
    await expect(screen.getByText("Remove this HUI connection and its saved credentials? PI configuration is kept. Existing sessions keep their current runtime until reopened.", { exact: true })).toBeHidden();
    await expect(screen.getByText("Credentials available", { exact: true })).toBeVisible();
    expect((await configured(hui))?.authenticated).toBe(true);

    await remove.tap();
    await screen.getByRole("button", "Confirm removal").tap();
    await expect(screen.getByText("Connection removed. PI configuration is unchanged.", { exact: true })).toBeVisible();
    await expect(screen.getByRole("article", { name: CARD })).toBeHidden();
    await expect(page.getByText("No model providers configured", { exact: true })).toBeVisible();
    await expect(page.getByText("Sign in to a provider or add an API key, then continue.", { exact: true })).toBeVisible();
    expect((await configured(hui))?.configured).toBe(false);
  } finally {
    await disconnect(hui);
  }
  // The models PI's own models.json configures still reach the pickers.
  expect((await hui.api<Pi>("GET", "/__hui/pi")).model.catalog).toEqual(pi.model.catalog);
});

test("Remove account asks to confirm, Keep account cancels, and Confirm removal keeps the other accounts and the selected models", { tags: ["SET-043"], platforms: ["web"] }, async ({ screen, hui }) => {
  try {
    await addProvider(screen, hui, "Personal");
    await addAccount(screen, "Work", "sk-e2e-work-not-a-secret");
    await expect(screen.getByRole("article", { name: "Personal" })).toBeVisible();
    await expect(screen.getByRole("article", { name: "Work" })).toBeVisible();

    // Save a model selection, so the removal has selections to keep.
    // The card re-renders with the saved selection once the wizard's write lands; open it only then.
    const disclosure = screen.getByText("Models 1 selected", { exact: true });
    await expect(disclosure).toBeVisible();
    await disclosure.tap();
    const [first, second] = (await configured(hui))!.models;
    await expect(screen.getByRole("checkbox", labels([first!])[0]!, { exact: true })).toBeChecked();
    await screen.getByRole("checkbox", labels([second!])[0]!, { exact: true }).tap();
    await screen.getByRole("button", "Save models").tap();
    await expect(screen.getByText("Model selection saved.", { exact: true })).toBeVisible();
    await expect(screen.getByText("Models 2 selected", { exact: true })).toBeVisible();

    const remove = screen.getByRole("button", "Remove account Work");
    await remove.tap();
    await expect(screen.getByText("Remove Work? Other accounts and model selections are kept.", { exact: true })).toBeVisible();
    await screen.getByRole("button", "Keep account").tap();
    await expect(screen.getByText("Remove Work? Other accounts and model selections are kept.", { exact: true })).toBeHidden();
    await expect(screen.getByRole("article", { name: "Work" })).toBeVisible();

    await remove.tap();
    await screen.getByRole("button", "Confirm removal").tap();
    await expect(screen.getByText("Account removed.", { exact: true })).toBeVisible();
    await expect(screen.getByRole("article", { name: "Work" })).toBeHidden();
    await expect(screen.getByRole("article", { name: "Personal" })).toBeVisible();
    await expect(screen.getByText("Models 2 selected", { exact: true })).toBeVisible();
    const left = (await configured(hui))!;
    expect(left.accounts.map((account) => account.name)).toEqual(["Personal"]);
    expect(left.selected).toEqual([first!.id, second!.id]);
  } finally {
    await disconnect(hui);
  }
});

test("a provider's Models disclosure lists its models with their limits, filters them, selects and clears them, saves the choice and discards a cancelled draft", { tags: ["SET-037"], platforms: ["web"] }, async ({ screen, hui }) => {
  try {
    await addProvider(screen, hui, "Personal");
    const catalog = (await configured(hui))!.models;
    const list = screen.getByRole("checkbox");
    const count = () => list.count();
    const matching = (query: string) => catalog.filter((model) => `${model.id} ${model.name}`.toLocaleLowerCase().includes(query));
    const disclose = () => screen.getByText("Provider configuration · 1 provider", { exact: true }).tap();

    // The card re-renders with the saved selection once the wizard's write lands; open it only then.
    const disclosure = screen.getByText("Models 1 selected", { exact: true });
    await expect(disclosure).toBeVisible();
    await disclosure.tap();
    // Every model of the provider is listed, each with its context and output limits.
    await expect.poll(count).toBe(catalog.length);
    for (const model of [catalog[0]!, catalog.at(-1)!]) await expect(screen.getByRole("checkbox", labels([model])[0]!, { exact: true })).toBeVisible();

    // The filter keeps the models whose name or id matches.
    const search = screen.getByLabel(/^Search models/u);
    const matches = matching("gpt-4o-mini");
    await search.fill("gpt-4o-mini");
    await expect.poll(count).toBe(matches.length);
    await expect(screen.getByRole("checkbox", labels([matches[0]!])[0]!, { exact: true })).toBeVisible();

    // The wizard saved one model, so the draft starts with it: empty it, then Select visible takes the listed models.
    await screen.getByRole("button", "Clear selection").tap();
    await expect(screen.getByText("Models Choose models", { exact: true })).toBeVisible();
    await screen.getByRole("button", "Select visible").tap();
    await expect(screen.getByText(`Models ${matches.length} selected`, { exact: true })).toBeVisible();
    await expect(screen.getByRole("checkbox", { checked: true })).toHaveCount(matches.length);
    await screen.getByRole("button", "Clear selection").tap();
    await expect(screen.getByText("Models Choose models", { exact: true })).toBeVisible();

    // Save models keeps the chosen models as the provider's selection.
    const [first, second] = catalog;
    await search.fill("");
    await expect.poll(count).toBe(catalog.length);
    await screen.getByRole("checkbox", labels([first!])[0]!, { exact: true }).tap();
    await screen.getByRole("checkbox", labels([second!])[0]!, { exact: true }).tap();
    await screen.getByRole("button", "Save models").tap();
    await expect(screen.getByText("Model selection saved.", { exact: true })).toBeVisible();
    await expect(screen.getByText("Models 2 selected", { exact: true })).toBeVisible();
    await expect(search).toBeHidden();
    expect((await configured(hui))!.selected).toEqual([first!.id, second!.id]);

    // The provider card can arrive before PI. Wait for the final page before opening its disclosure.
    const piRead = await hui.intercept("GET", /\/__hui\/pi$/u);
    await hui.reload();
    await piRead.arrived();
    await expect(screen.getByText("Provider configuration · 1 provider", { exact: true })).toBeVisible();
    await expect(screen.getByText("Reading pi configuration…", { exact: true })).toBeVisible();
    await piRead.deliver();
    await modelsReady(screen);
    await disclose();
    await expect(screen.getByText("Models 2 selected", { exact: true })).toBeVisible();
    expect((await configured(hui))!.selected).toEqual([first!.id, second!.id]);

    // A cancelled draft discards what was picked.
    await screen.getByText("Models 2 selected", { exact: true }).tap();
    await screen.getByRole("button", "Select visible").tap();
    await expect(screen.getByText(`Models ${catalog.length} selected`, { exact: true })).toBeVisible();
    await screen.getByRole("button", "Cancel").tap();
    await expect(screen.getByText("Models 2 selected", { exact: true })).toBeVisible();
    expect((await configured(hui))!.selected).toEqual([first!.id, second!.id]);

    // Only the saved models reach the model pickers. A catalog that spans providers opens on Providers and folds the
    // model rows away, so the chip's own search — which reaches every provider's models at once — is what answers.
    const offered = (await hui.api<Pi>("GET", "/__hui/pi")).model.catalog.filter((model) => model.provider === PROVIDER);
    expect(offered.map((model) => model.id).toSorted()).toEqual([first!.id, second!.id].toSorted());
    await hui.open("/");
    await screen.getByLabel(/^Model: /u).first().tap();
    const chipSearch = screen.getByLabel("Search models");
    const rows = screen.getByTestId("model-picker-popover").getByRole("listbox", { name: "Model" }).getByRole("option");
    for (const kept of [first!, second!]) {
      await chipSearch.fill(kept.name);
      await expect(rows.filter({ hasText: kept.name })).toHaveCount(1);
    }
    await chipSearch.fill(catalog[2]!.name);
    await expect(rows.filter({ hasText: catalog[2]!.name })).toHaveCount(0);
    await expect(screen.getByText("No model matches that search.", { exact: true })).toBeVisible();
  } finally {
    await disconnect(hui);
  }
});

test("a provider's Models list also holds a model only a newer upstream catalog has, and provider metadata in the store replaces a pinned model's label and limits", { tags: ["SET-109"], platforms: ["web"] }, async ({ screen, hui }) => {
  try {
    // The pinned Pi data alone decides the list before HUI has a newer catalog to add.
    const pinned = (await configured(hui))!.models;
    expect(pinned.map((model) => model.id)).not.toContain(UPSTREAM.id);
    const base = pinned[0]!;
    // Simulates a persisted provider overlay for a model pi.dev already lists.
    const overridden = { id: base.id, name: "GPT Provider Overlay E2E", provider: PROVIDER, api: "openai-responses",
      baseUrl: "https://api.openai.com/v1", reasoning: false,
      contextWindow: (base.contextWindow ?? 200_000) + 12_000, maxTokens: (base.maxTokens ?? 16_000) + 1_000,
      input: ["text"], cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } };
    await writeStore(hui, { [PROVIDER]: { models: [UPSTREAM, overridden], lastModified: LAST_MODIFIED, checkedAt: Date.now() } });

    await addProvider(screen, hui, "Personal");
    const catalog = (await configured(hui))!.models;
    expect(catalog.length).toBe(pinned.length + 1);
    expect(catalog.map((model) => model.id)).toContain(UPSTREAM.id);
    const merged = catalog.find((model) => model.id === base.id);
    expect(merged?.name).toBe(overridden.name);
    expect(merged?.contextWindow).toBe(overridden.contextWindow);
    expect(merged?.maxTokens).toBe(overridden.maxTokens);
    const upstream = catalog.find((model) => model.id === UPSTREAM.id);
    expect(upstream?.name).toBe(UPSTREAM.name);
    expect(upstream?.contextWindow).toBe(UPSTREAM.contextWindow);

    // The card's Models disclosure lists both beside the pinned models, with the merged label and limits.
    const disclosure = screen.getByText(/^Models (?:(?:\d+) selected|Choose models)$/u);
    await expect(disclosure).toBeVisible();
    await disclosure.tap();
    await expect.poll(() => screen.getByRole("checkbox").count()).toBe(catalog.length);
    await expect(screen.getByRole("checkbox", labels([UPSTREAM])[0]!, { exact: true })).toBeVisible();
    await expect(screen.getByRole("checkbox", labels([overridden])[0]!, { exact: true })).toBeVisible();
  } finally {
    await writeStore(hui, {});
    await disconnect(hui);
  }
});
