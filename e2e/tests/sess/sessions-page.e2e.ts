/** The Sessions page lists every session with its runtime, status and update, opens on All (then Active, Archived), filters by text, status and grouping, opens a session and copies a row's path, and shows its empty, loading and error states (SESS-058). */
import { basename } from "node:path";
import { expect } from "e2e";
import { expectChatTitle } from "./chat-header.ts";
import { test } from "../../fixtures/hui.ts";

type Listed = { groups: { label: string; sessions: { id: string; title: string; status: string }[] }[] };

test("the Sessions page lists every session with its runtime, status and update, and its state opens on All, then Active and Archived", { tags: ["SESS-058"], platforms: ["web"] }, async ({ screen, hui }) => {
  const listed = (title: string) => screen.getByTestId("session-data-row").filter({ hasText: title });
  await hui.createSession({ title: "Zulu listed" });
  const archived = await hui.createSession({ title: "Bravo archived" });
  await hui.api("PATCH", `/__hui/sessions/${archived.id}`, { archived: true });

  await hui.open("/sessions");
  const zulu = listed("Zulu listed");
  await expect(zulu).toBeVisible();
  await expect(zulu.getByText("durable", { exact: true })).toBeVisible();
  await expect(zulu.getByText("idle", { exact: true })).toBeVisible();
  // The Updated cell reads a relative time from the page's clock against the gateway's: a phone and its gateway keep
  // separate clocks, so a session updated a moment ago is "now" there and "just now" on the web.
  await expect(zulu.getByText(/^(now|just now)$/u)).toBeVisible();
  const bravo = listed("Bravo archived");
  await expect(bravo.getByText("archived", { exact: true })).toBeVisible();
  await expect(screen.getByRole("button", { name: "All", pressed: true })).toBeVisible();

  await screen.getByRole("button", "Active").tap();
  await expect(zulu).toBeVisible();
  await expect(bravo).toBeHidden();
  await screen.getByRole("button", "Archived").tap();
  await expect(bravo).toBeVisible();
  await expect(zulu).toBeHidden();
  await screen.getByRole("button", "All").tap();
  await expect(zulu).toBeVisible();
  await expect(bravo).toBeVisible();

  await screen.getByRole("button", "Open Zulu listed").tap();
  await expect.poll(() => hui.url()).toContain("/sessions/");
  await expectChatTitle(screen, "Zulu listed");
});

test("Search session registry filters by title, directory, runtime and group, and Filters narrows by status and groups rows by group or project until Reset filters", { tags: ["SESS-058"], platforms: ["web"] }, async ({ screen, hui }) => {
  const listed = (title: string) => screen.getByTestId("session-data-row").filter({ hasText: title });
  const status = async (title: string) => (await hui.api<Listed>("GET", "/__hui/sessions")).groups
    .flatMap((group) => group.sessions).find((session) => session.title === title)?.status;
  const search = screen.getByLabel("Search session registry");
  const repo = await hui.repository();
  await hui.createSession({ title: "Zulu registry", group: "Registry team" });
  await hui.createSession({ title: "Bravo registry", cwd: repo.path, group: "Registry team" });
  await hui.createSession({ title: "SDK charlie", tool: "pi", group: "Worker team" });
  const running = await hui.createSession({ title: "Delta running", group: "Registry team" });
  await hui.prompt(running, "E2E_REPLAY");
  await hui.provider.held();

  await hui.open("/sessions");
  await expect.poll(() => status("Delta running")).toBe("running");
  await expect(listed("Zulu registry")).toBeVisible();

  await search.fill("Zulu");
  await expect(listed("Zulu registry")).toBeVisible();
  await expect(listed("Bravo registry")).toBeHidden();
  await expect(listed("SDK charlie")).toBeHidden();
  await expect(listed("Delta running")).toBeHidden();

  await search.fill(basename(repo.path));
  await expect(listed("Bravo registry")).toBeVisible();
  await expect(listed("Zulu registry")).toBeHidden();
  await expect(listed("SDK charlie")).toBeHidden();

  await search.fill("durable");
  await expect(listed("Zulu registry")).toBeVisible();
  await expect(listed("Bravo registry")).toBeVisible();
  await expect(listed("SDK charlie")).toBeHidden();

  await search.fill("Worker team");
  await expect(listed("SDK charlie")).toBeVisible();
  await expect(listed("Zulu registry")).toBeHidden();
  await expect(listed("Bravo registry")).toBeHidden();

  await search.fill("");
  await expect(listed("Zulu registry")).toBeVisible();
  await screen.getByRole("button", { name: "Filters" }).tap();
  await screen.getByRole("button", "Running").tap();
  await expect(listed("Delta running")).toBeVisible();
  await expect(listed("Zulu registry")).toBeHidden();
  await expect(listed("SDK charlie")).toBeHidden();
  await screen.getByRole("button", "Reset filters").tap();
  await expect(listed("Zulu registry")).toBeVisible();
  await expect(listed("SDK charlie")).toBeVisible();

  // The page's own grouping headings, not the sidebar's: a phone keeps the session list in a drawer, so the page's
  // headings are all a narrow screen draws and the count is the same on both.
  const table = screen.getByTestId("session-data-table");
  const registry = table.getByText("REGISTRY TEAM", { exact: true });
  const project = table.getByText(basename(repo.path), { exact: true });
  await expect(registry).toHaveCount(0);
  await expect(project).toHaveCount(0);
  await screen.getByRole("button", "Group").tap();
  await expect(registry).toHaveCount(1);
  await expect(screen.getByText("3 sessions", { exact: true })).toBeVisible();
  await expect(screen.getByText("1 session", { exact: true })).toBeVisible();
  await screen.getByRole("button", "Project").tap();
  await expect(registry).toHaveCount(0);
  await expect(project).toHaveCount(1);
  await expect(screen.getByText("3 sessions", { exact: true })).toBeVisible();
  await expect(screen.getByText("1 session", { exact: true })).toBeVisible();

  await screen.getByRole("button", "Reset filters").tap();
  await expect(screen.getByRole("button", { name: "Filters" })).toBeVisible();
  await expect(project).toHaveCount(0);
  await expect(listed("Zulu registry")).toBeVisible();
  await expect(listed("SDK charlie")).toBeVisible();
});

test("a row's copy button copies its full path, and the table shows its empty, loading and error states", { tags: ["SESS-058"], platforms: ["web"] }, async ({ screen, hui }) => {
  const repo = await hui.repository();
  const session = await hui.createSession({ title: "Zulu copied", cwd: repo.path });
  await hui.clipboard();
  await hui.open("/sessions");
  const copy = screen.getByRole("button", "Copy path of Zulu copied");
  await copy.tap();
  await expect.poll(() => hui.copied()).toBe(repo.path);
  await expect(copy).toHaveAttribute("data-hui-tooltip", "Copied");

  const events = await hui.intercept("GET", /\/__hui\/sessions\/events(?:\?.*)?$/u);
  const loading = await hui.intercept("GET", /\/__hui\/sessions$/u);
  await hui.reload();
  await loading.arrived();
  await expect(screen.getByTestId("session-data-table")).toContainText("Loading sessions…");
  await loading.deliver();
  await expect(screen.getByTestId("session-data-row").filter({ hasText: "Zulu copied" })).toBeVisible();
  await events.deliver();

  const statuses = await hui.intercept("GET", /\/__hui\/sessions\/events(?:\?.*)?$/u);
  const failing = await hui.intercept("GET", /\/__hui\/sessions$/u);
  await hui.reload();
  await failing.arrived();
  await failing.reject(503, "The session registry is unavailable.");
  await expect(screen.getByText("The session registry is unavailable.", { visible: true }).last()).toBeVisible();
  await statuses.deliver();

  await hui.api("DELETE", `/__hui/sessions/${session.id}`);
  await hui.reload();
  await expect(screen.getByText("No sessions yet", { visible: true }).last()).toBeVisible();
});

type SortableSession = { title: string; runtime?: { active: true; memoryBytes?: number; bootDurationMs?: number } };
type ListedForSort = { groups: { label: string; sessions: SortableSession[] }[] };

test("the Sessions table sorts by any column header with aria-sort and pinned rows first, keeps rows without Memory or Startup last in both directions, and Registry order brings the registry's own rows back", { tags: ["SESS-086"], platforms: ["web"] }, async ({ screen, hui }) => {
  const table = screen.getByTestId("session-data-table");
  const titles = ["Alpha registry", "Bravo registry", "Charlie infra", "Delta loose"];
  /** The four rows this test made, in the order the table draws them. */
  const order = async () => {
    const text = await hui.textOf(table);
    return [...titles].sort((a, b) => text.indexOf(a) - text.indexOf(b));
  };
  const header = (name: string) => screen.getByRole("columnheader", { name });
  const registryOrder = async () => (await hui.api<ListedForSort>("GET", "/__hui/sessions"))
    .groups.flatMap((group) => group.sessions.map(({ title }) => title))
    .filter((title) => titles.includes(title));
  const answer = async (mutate: (sessions: SortableSession[]) => void) => {
    const listed = await hui.api<ListedForSort>("GET", "/__hui/sessions");
    mutate(listed.groups.flatMap((group) => group.sessions));
    return JSON.stringify(listed);
  };

  await hui.createSession({ title: "Alpha registry", group: "Registry team" });
  await hui.createSession({ title: "Bravo registry", group: "Registry team" });
  await hui.createSession({ title: "Delta loose" });
  const charlie = await hui.createSession({ title: "Charlie infra", group: "Infra team" });
  await hui.api("PATCH", `/__hui/sessions/${charlie.id}`, { pinned: true });

  await hui.open("/sessions");
  // Updated descending is the default: the pinned row leads and the newest row follows it.
  await expect(header("Updated")).toHaveAttribute("aria-sort", "descending");
  await expect(header("Key")).toHaveAttribute("aria-sort", "none");
  await expect.poll(order).toEqual(["Charlie infra", "Delta loose", "Bravo registry", "Alpha registry"]);

  // Give two rows a memory and startup reading and leave the third cold, so the columns have values and one empty row.
  const measured = await hui.intercept("GET", /\/__hui\/sessions$/u);
  await screen.getByRole("button", "Refresh").tap();
  await measured.arrived();
  await measured.answer(await answer((sessions) => {
    sessions.find(({ title }) => title === "Bravo registry")!.runtime = { active: true, memoryBytes: 987_654_321, bootDurationMs: 4_321 };
    sessions.find(({ title }) => title === "Alpha registry")!.runtime = { active: true, memoryBytes: 100_000_000, bootDurationMs: 1_200 };
    delete sessions.find(({ title }) => title === "Delta loose")!.runtime;
  }));
  await expect.poll(order).toEqual(["Charlie infra", "Delta loose", "Bravo registry", "Alpha registry"]);

  // Memory, largest first: the pinned row leads whatever its own cell holds, then the measured rows, then the empty one.
  await screen.getByRole("button", "Memory").tap();
  await expect(header("Memory")).toHaveAttribute("aria-sort", "descending");
  await expect(header("Updated")).toHaveAttribute("aria-sort", "none");
  await expect.poll(order).toEqual(["Charlie infra", "Bravo registry", "Alpha registry", "Delta loose"]);
  // The second tap reverses the column but never lifts the empty cell to the top.
  await screen.getByRole("button", "Memory").tap();
  await expect(header("Memory")).toHaveAttribute("aria-sort", "ascending");
  await expect.poll(order).toEqual(["Charlie infra", "Alpha registry", "Bravo registry", "Delta loose"]);

  // Startup, slowest first, keeps the same empty cell last and reverses the same way.
  await screen.getByRole("button", "Startup").tap();
  await expect(header("Startup")).toHaveAttribute("aria-sort", "descending");
  await expect(header("Memory")).toHaveAttribute("aria-sort", "none");
  await expect.poll(order).toEqual(["Charlie infra", "Bravo registry", "Alpha registry", "Delta loose"]);
  await screen.getByRole("button", "Startup").tap();
  await expect(header("Startup")).toHaveAttribute("aria-sort", "ascending");
  await expect.poll(order).toEqual(["Charlie infra", "Alpha registry", "Bravo registry", "Delta loose"]);

  // Key starts A to Z and reverses; Runtime and Status start ascending too.
  await screen.getByRole("button", "Key").tap();
  await expect(header("Key")).toHaveAttribute("aria-sort", "ascending");
  await expect.poll(order).toEqual(["Charlie infra", "Alpha registry", "Bravo registry", "Delta loose"]);
  await screen.getByRole("button", "Key").tap();
  await expect(header("Key")).toHaveAttribute("aria-sort", "descending");
  await expect.poll(order).toEqual(["Charlie infra", "Delta loose", "Bravo registry", "Alpha registry"]);
  await screen.getByRole("button", "Runtime").tap();
  await expect(header("Runtime")).toHaveAttribute("aria-sort", "ascending");
  await screen.getByRole("button", "Status").tap();
  await expect(header("Status")).toHaveAttribute("aria-sort", "ascending");
  await expect(header("Runtime")).toHaveAttribute("aria-sort", "none");

  // Registry order is the choice that brings the registry's own rows back: no column active, no arrow, no hoisting.
  const registry = await registryOrder();
  await screen.getByRole("button", /^Filters/u).tap();
  await screen.getByRole("button", "Registry order").tap();
  await expect(screen.getByRole("button", { name: "Registry order", pressed: true })).toBeVisible();
  await expect.poll(order).toEqual(registry);
  expect(registry).not.toEqual(["Charlie infra", "Delta loose", "Bravo registry", "Alpha registry"]);
  for (const name of ["Key", "Runtime", "Status", "Updated", "Memory", "Startup"]) {
    await expect(header(name)).toHaveAttribute("aria-sort", "none");
  }

  // The choice is the page's reading state, so a reload keeps it and closes the popover over the table.
  await hui.reload();
  await expect.poll(order).toEqual(registry);
  await expect(header("Updated")).toHaveAttribute("aria-sort", "none");
  // And a header tap goes back to sorting by that column, in its first direction.
  await screen.getByRole("button", "Key").tap();
  await expect(header("Key")).toHaveAttribute("aria-sort", "ascending");
  await expect.poll(order).toEqual(["Charlie infra", "Alpha registry", "Bravo registry", "Delta loose"]);
  await screen.getByRole("button", /^Filters/u).tap();
  await expect(screen.getByRole("button", { name: "Column headers", pressed: true })).toBeVisible();
});

test("Filters narrows the Sessions table by a group checkbox list with counts, ungrouped last, counts only visible rows and Reset filters restores Updated descending across a reload", { tags: ["SESS-086"], platforms: ["web"] }, async ({ screen, hui }) => {
  const listed = (title: string) => screen.getByTestId("session-data-row").filter({ hasText: title });
  const panel = screen.getByTestId("sessions-filter-panel");
  const header = (name: string) => screen.getByRole("columnheader", { name });

  await hui.createSession({ title: "Alpha registry", group: "Registry team" });
  await hui.createSession({ title: "Bravo registry", group: "Registry team" });
  await hui.createSession({ title: "Charlie infra", group: "Infra team" });
  await hui.createSession({ title: "Delta loose" });

  await hui.open("/sessions");
  await expect(listed("Delta loose")).toBeVisible();
  // A hidden selected row stays selected: it is not counted while it is hidden, and is checked again when it returns.
  await screen.getByRole("checkbox", { name: "Select Charlie infra" }).tap();
  await expect(screen.getByText("1 selected", { exact: true })).toBeVisible();

  await screen.getByRole("button", { name: "Filters" }).tap();
  // Every group the registry holds, each checkbox named for its group and the rows it matches, ungrouped last.
  await expect(screen.getByLabel("Group REGISTRY TEAM (2)")).toBeVisible();
  await expect(screen.getByLabel("Group INFRA TEAM (1)")).toBeVisible();
  await expect(screen.getByLabel("Group OTHER (1)")).toBeVisible();
  const groups = await hui.textOf(panel);
  expect(groups.indexOf("OTHER")).toBeGreaterThan(groups.indexOf("REGISTRY TEAM"));
  expect(groups.indexOf("OTHER")).toBeGreaterThan(groups.indexOf("INFRA TEAM"));

  // The counts follow the search, not the checkboxes.
  await screen.getByLabel("Search session registry").fill("Bravo");
  await expect(screen.getByLabel("Group REGISTRY TEAM (1)")).toBeVisible();
  await expect(screen.getByLabel("Group INFRA TEAM (0)")).toBeVisible();
  await expect(screen.getByLabel("Group OTHER (0)")).toBeVisible();
  await screen.getByLabel("Search session registry").fill("");
  await expect(screen.getByLabel("Group REGISTRY TEAM (2)")).toBeVisible();

  // Checking a group keeps its rows; the hidden selected row leaves the bulk bar and keeps its tick.
  await screen.getByLabel("Group REGISTRY TEAM (2)").tap();
  await expect(listed("Alpha registry")).toBeVisible();
  await expect(listed("Bravo registry")).toBeVisible();
  await expect(listed("Charlie infra")).toBeHidden();
  await expect(listed("Delta loose")).toBeHidden();
  await expect(screen.getByText("1 selected", { exact: true })).toHaveCount(0);
  await screen.getByLabel("Group REGISTRY TEAM (2)").tap();
  await expect(listed("Charlie infra")).toBeVisible();
  await expect(screen.getByRole("checkbox", { name: "Select Charlie infra" })).toBeChecked();

  // A group filter is the page's reading state too: a reload keeps it, with the Filters button marked active.
  await screen.getByLabel("Group OTHER (1)").tap();
  await expect(listed("Delta loose")).toBeVisible();
  await expect(listed("Alpha registry")).toBeHidden();
  await hui.reload();
  await expect(listed("Delta loose")).toBeVisible();
  await expect(listed("Alpha registry")).toBeHidden();
  await expect(screen.getByRole("button", { name: "Filters (active)" })).toBeVisible();

  // Reset filters restores the whole reading state: every group, and Updated descending.
  await screen.getByRole("button", { name: "Filters (active)" }).tap();
  await screen.getByRole("button", "Reset filters").tap();
  await expect(listed("Alpha registry")).toBeVisible();
  await expect(listed("Delta loose")).toBeVisible();
  await expect(screen.getByRole("button", { name: "Registry order", pressed: false })).toBeVisible();
  await expect(screen.getByRole("button", { name: "Column headers", pressed: true })).toBeVisible();
  await hui.reload();
  await expect(listed("Alpha registry")).toBeVisible();
  await expect(listed("Delta loose")).toBeVisible();
  await expect(screen.getByRole("button", { name: "Filters" })).toBeVisible();
  await expect(header("Updated")).toHaveAttribute("aria-sort", "descending");
});
