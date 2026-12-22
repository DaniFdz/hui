import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import {
  DEFAULT_SESSIONS_PAGE_FILTERS,
  formatBootDuration,
  formatRuntimeMemory,
  groupSessionRows,
  matchingSessions,
  nextColumnSort,
  renderSessionsPage,
  sortSessionRows,
  toggleGroupFilter,
  type SessionsPageFilters,
  type SessionsPageProps,
} from "./sessions.ts";
import type { SessionGroup, SessionView } from "../api/sessions.ts";
import { childStatusRank } from "../lib/session/sidebar-sessions.ts";

const groups: SessionGroup[] = [
  {
    label: "client work",
    sessions: [
      { id: "a", title: "Fix login", group: "client work", cwd: "/repo/app", tool: "pi", status: "idle", displayCwd: "", createdAt: "", updatedAt: "" },
    ],
  },
  {
    label: "infra",
    sessions: [
      { id: "b", title: "Deploy", group: "infra", cwd: "/repo/ops", tool: "pi", status: "running", archived: true, displayCwd: "", createdAt: "", updatedAt: "" },
    ],
  },
];

test("session registry search covers title, group, path and runtime", () => {
  assert.deepEqual(matchingSessions(groups, "login").map(({ session }) => session.id), ["a"]);
  assert.deepEqual(matchingSessions(groups, "infra", "archived").map(({ session }) => session.id), ["b"]);
  assert.deepEqual(matchingSessions(groups, "/repo/app").map(({ session }) => session.id), ["a"]);
  assert.deepEqual(matchingSessions(groups, "PI", "all").map(({ session }) => session.id), ["a", "b"]);
});

test("the default state shows every session, active and archived", () => {
  assert.deepEqual(matchingSessions(groups, "").map(({ session }) => session.id), ["a", "b"]);
});

test("runtime telemetry uses compact truthful units", () => {
  assert.equal(formatRuntimeMemory(8.25 * 1024 * 1024), "8.3 MB");
  assert.equal(formatRuntimeMemory(128.4 * 1024 * 1024), "128 MB");
  assert.equal(formatRuntimeMemory(undefined), "Unavailable");
  assert.equal(formatBootDuration(842), "842 ms");
  assert.equal(formatBootDuration(4_840), "4.8 s");
  assert.equal(formatBootDuration(undefined), "Unavailable");
});

test("the status filter narrows rows and Running includes starting sessions", () => {
  const withStarting: SessionGroup[] = [...groups, {
    label: "", sessions: [{ id: "c", title: "Boot", group: "", cwd: "/repo/app", tool: "pi", status: "starting", displayCwd: "", createdAt: "", updatedAt: "" }],
  }];
  assert.deepEqual(matchingSessions(withStarting, "", "all", "running").map(({ session }) => session.id), ["b", "c"]);
  assert.deepEqual(matchingSessions(withStarting, "", "all", "idle").map(({ session }) => session.id), ["a"]);
  assert.deepEqual(matchingSessions(withStarting, "", "active", "running").map(({ session }) => session.id), ["c"]);
});

test("rows group by custom group or project directory in first-seen order", () => {
  const rows = [
    ...matchingSessions(groups, ""),
    { group: "client work", session: { id: "c", title: "Docs", group: "client work", cwd: "/repo/ops", tool: "pi", status: "idle" as const, displayCwd: "", createdAt: "", updatedAt: "" } },
  ];
  assert.equal(groupSessionRows(rows, "none"), undefined);
  assert.deepEqual(groupSessionRows(rows, "group")?.map(({ label, rows }) => [label, rows.map(({ session }) => session.id)]),
    [["CLIENT WORK", ["a", "c"]], ["INFRA", ["b"]]]);
  assert.deepEqual(groupSessionRows(rows, "project")?.map(({ label, title, rows }) => [label, title, rows.map(({ session }) => session.id)]),
    [["app", "/repo/app", ["a"]], ["ops", "/repo/ops", ["b", "c"]]]);
});

test("the filter button opens a working popover instead of a disabled placeholder", () => {
  const source = readFileSync(new URL("./sessions.ts", import.meta.url), "utf8");
  assert.match(source, /<wa-popover class="sessions-filter-popover" for="sessions-filter-popover-trigger"/);
  assert.doesNotMatch(source, /sessions-filter-button[^>]*disabled/);
  assert.match(source, /STATE_OPTIONS = \[\["all", "All"\], \["active", "Active"\], \["archived", "Archived"\]\]/);
});

test("blank search retains registry order", () => {
  assert.deepEqual(matchingSessions(groups, "  ", "active").map(({ session }) => session.id), ["a"]);
  assert.deepEqual(matchingSessions(groups, "  ", "archived").map(({ session }) => session.id), ["b"]);
});

test("sessions use the OpenClaw workspace and data-table hierarchy", () => {
  const source = readFileSync(new URL("./sessions.ts", import.meta.url), "utf8");
  assert.match(source, /settings-workspace hui-workspace-page/);
  assert.match(source, /settings-page settings-page--wide sessions-page/);
  assert.match(source, /settings-section[\s\S]*settings-group[\s\S]*sessions-toolbar/);
  assert.match(source, /table class="data-table sessions-table"/);
  assert.doesNotMatch(source, /surface-table/);
  assert.match(source, /sessions-runtime-summary/);
  const headers = markup(renderSessionsPage(pageProps()))
    .slice(0, markup(renderSessionsPage(pageProps())).indexOf("</thead>"))
    .replace(/\s+/gu, " ");
  for (const label of ["Key", "Runtime", "Status", "Updated", "Memory", "Startup"]) {
    assert.match(headers, new RegExp(`data-table-sort-button[^>]*> ${label}`, "u"), `${label} is a sortable header`);
  }
});

test("workspace stylesheet keeps OpenClaw provenance and canonical breakpoints", () => {
  const css = readFileSync(new URL("../styles/openclaw-workspaces.css", import.meta.url), "utf8");
  const reference = readFileSync(new URL("../styles/openclaw-reference/settings.css", import.meta.url), "utf8");
  assert.match(css, /@import "\.\/openclaw-reference\/sessions\.css"/);
  assert.match(css, /@import "\.\/openclaw-reference\/settings\.css"/);
  assert.match(css, /Copyright \(c\) 2026 OpenClaw Foundation/);
  // The shared shell gives rail, sidebar and content one grid; the sidebar reads the one stored width.
  const shellCss = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");
  assert.match(shellCss, /--shell-rail-width:\s*56px/);
  assert.match(shellCss, /--shell-nav-expanded-width:\s*var\(--hui-sidebar-width, 258px\)/);
  assert.match(shellCss, /grid-template-areas:\s*"rail nav topbar"\s*"rail nav content"/);
  assert.match(reference, /max-width: 760px/);
  assert.match(reference, /max-width: 1120px/);
  assert.match(css, /max-width: 932px[\s\S]*max-height: 500px/);
});

test("session paths truncate from the start with a full-path tooltip and copy button, like worktrees", () => {
  const source = readFileSync(new URL("./sessions.ts", import.meta.url), "utf8");
  assert.match(source, /worktree-path__text" data-hui-tooltip=\$\{session\.cwd\}><bdi dir="ltr">\$\{session\.displayCwd \|\| session\.cwd\}<\/bdi>/u);
  assert.match(source, /props\.onCopyPath\(session\.cwd/u);
  assert.doesNotMatch(source, /title=\$\{session\.cwd\}/u);
  const css = readFileSync(new URL("../styles/openclaw-workspaces.css", import.meta.url), "utf8");
  assert.match(css, /:is\(\.worktrees-table, \.sessions-table\) \.worktree-path__text \{\s*direction: rtl;/u);
});

test("bulk delete removes only worktrees no surviving session uses", async () => {
  const { worktreesOnlyUsedBy } = await import("../lib/worktrees.ts");
  const row = (path: string, ids: string[]) => ({ path, sessions: ids.map((id) => ({ id, title: id, archived: true })) }) as never;
  assert.deepEqual(
    worktreesOnlyUsedBy([row("/wt/a", ["a", "a-child"]), row("/wt/shared", ["a", "other"]), row("/wt/none", [])], new Set(["a", "a-child"])),
    ["/wt/a"],
  );
});

/** The table's projections: the six sortable columns, the Registry order choice, empty cells, pinned rows, the group
 * filter, the shared status ranking and the grouped sections that follow them. */
function row(id: string, overrides: Partial<SessionView> = {}): SessionView {
  return {
    id, title: id, group: "Work", cwd: "/work/app", tool: "pi", status: "idle",
    displayCwd: "", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", ...overrides,
  };
}

const sortable: SessionGroup[] = [
  { label: "Work", sessions: [
    row("charlie", { title: "Charlie", tool: "pi", status: "idle", updatedAt: "2026-01-03T00:00:00.000Z" }),
    row("alpha", { title: "Alpha", tool: "durable", status: "running", updatedAt: "2026-01-01T00:00:00.000Z" }),
    row("bravo", { title: "Bravo", tool: "durable", status: "waiting", updatedAt: "2026-01-02T00:00:00.000Z", pinned: true }),
  ] },
  { label: "ungrouped", sessions: [
    row("delta", { title: "Delta", group: "", tool: "durable", status: "error", updatedAt: "2026-01-04T00:00:00.000Z" }),
    row("echo", { title: "Echo", group: "", tool: "durable", status: "error", updatedAt: "2026-01-04T00:00:00.000Z" }),
  ] },
];

const ids = (rows: ReadonlyArray<{ session: SessionView }>) => rows.map(({ session }) => session.id);
const allRows = matchingSessions(sortable, "");
const sorted = (by: SessionsPageFilters["sort"]["by"], dir: "asc" | "desc") => ids(sortSessionRows(allRows, { by, dir }));

test("every column sorts by its key in both directions, with pinned rows first and ties on the id", () => {
  // Updated desc, the default, and its reverse: Delta and Echo share an instant, so the id breaks the tie.
  assert.deepEqual(sorted("updated", "desc"), ["bravo", "delta", "echo", "charlie", "alpha"]);
  assert.deepEqual(sorted("updated", "asc"), ["bravo", "alpha", "charlie", "delta", "echo"]);
  assert.deepEqual(sorted("title", "asc"), ["bravo", "alpha", "charlie", "delta", "echo"]);
  assert.deepEqual(sorted("title", "desc"), ["bravo", "echo", "delta", "charlie", "alpha"]);
  // Runtime: the pinned row leads whatever its own runtime, then the durable rows by id, then pi.
  assert.deepEqual(sorted("tool", "asc"), ["bravo", "alpha", "delta", "echo", "charlie"]);
  assert.deepEqual(sorted("tool", "desc"), ["bravo", "charlie", "alpha", "delta", "echo"]);
  // Status: one shared ranking, running first.
  assert.deepEqual(sorted("status", "asc"), ["bravo", "alpha", "delta", "echo", "charlie"]);
  assert.deepEqual(sorted("status", "desc"), ["bravo", "charlie", "delta", "echo", "alpha"]);
});

test("a second click on the active column reverses it, and any other column starts in its own first direction", () => {
  const defaults = { ...DEFAULT_SESSIONS_PAGE_FILTERS.sort };
  assert.deepEqual(nextColumnSort(defaults, "updated"), { by: "updated", dir: "asc" });
  assert.deepEqual(nextColumnSort({ by: "updated", dir: "asc" }, "updated"), { by: "updated", dir: "desc" });
  assert.deepEqual(nextColumnSort(defaults, "memory"), { by: "memory", dir: "desc" });
  assert.deepEqual(nextColumnSort(defaults, "startup"), { by: "startup", dir: "desc" });
  assert.deepEqual(nextColumnSort(defaults, "title"), { by: "title", dir: "asc" });
  assert.deepEqual(nextColumnSort(defaults, "tool"), { by: "tool", dir: "asc" });
  assert.deepEqual(nextColumnSort(defaults, "status"), { by: "status", dir: "asc" });
  // A header click leaves Registry order for that column.
  assert.deepEqual(nextColumnSort({ by: "registry", dir: "desc" }, "title"), { by: "title", dir: "asc" });
});

test("rows with no Memory or Startup value sort last in both directions", () => {
  const runtime = (memoryBytes: number, bootDurationMs: number) => ({ id: "r", active: true, memoryBytes, bootDurationMs, startedAt: "" });
  const empties: SessionGroup[] = [{ label: "Work", sessions: [
    row("cold", { updatedAt: "2026-01-00T00:00:00.000Z" }),
    row("light", { runtime: runtime(100, 2_000) as SessionView["runtime"] }),
    row("heavy", { runtime: runtime(900, 500) as SessionView["runtime"] }),
    row("booting", { status: "starting", runtime: runtime(50, 1) as SessionView["runtime"] }),
  ] }];
  const rows = matchingSessions(empties, "");
  assert.deepEqual(ids(sortSessionRows(rows, { by: "memory", dir: "desc" })), ["heavy", "light", "booting", "cold"]);
  assert.deepEqual(ids(sortSessionRows(rows, { by: "memory", dir: "asc" })), ["booting", "light", "heavy", "cold"]);
  // A starting session's startup is "Measuring…", so it has no value: last with the cold one.
  assert.deepEqual(ids(sortSessionRows(rows, { by: "startup", dir: "desc" })), ["light", "heavy", "booting", "cold"]);
  assert.deepEqual(ids(sortSessionRows(rows, { by: "startup", dir: "asc" })), ["heavy", "light", "booting", "cold"]);
});

test("pinned rows lead even when their own cell is empty, and Registry order keeps the registry's rows as they come", () => {
  const pinnedCold = [{ label: "Work", sessions: [
    row("plain", { runtime: { id: "r", active: true, memoryBytes: 100, bootDurationMs: 1, startedAt: "" } as SessionView["runtime"] }),
    row("pinned-cold", { pinned: true }),
  ] }];
  assert.deepEqual(ids(sortSessionRows(matchingSessions(pinnedCold, ""), { by: "memory", dir: "asc" })), ["pinned-cold", "plain"]);
  // Registry order is the registry's own, pinned rows included: nothing is hoisted and nothing is sorted.
  assert.deepEqual(sorted("registry", "desc"), ids(allRows));
  assert.deepEqual(sorted("registry", "asc"), ids(allRows));
  assert.deepEqual(ids(allRows), ["charlie", "alpha", "bravo", "delta", "echo"]);
});

test("the group filter keeps the checked registry groups and an empty selection drops nothing", () => {
  assert.deepEqual(ids(matchingSessions(sortable, "", "all", "all", ["Work"])), ["charlie", "alpha", "bravo"]);
  assert.deepEqual(ids(matchingSessions(sortable, "", "all", "all", ["ungrouped"])), ["delta", "echo"]);
  assert.deepEqual(ids(matchingSessions(sortable, "", "all", "all", ["Work", "ungrouped"])), ids(allRows));
  assert.deepEqual(ids(matchingSessions(sortable, "", "all", "all", [])), ids(allRows));
  assert.deepEqual(ids(matchingSessions(sortable, "", "all", "error", ["Work"])), []);
  assert.deepEqual(toggleGroupFilter([], "Work", true), ["Work"]);
  assert.deepEqual(toggleGroupFilter(["Work"], "ungrouped", true), ["Work", "ungrouped"]);
  assert.deepEqual(toggleGroupFilter(["Work", "ungrouped"], "Work", false), ["ungrouped"]);
});

test("the Status column sorts by the one shared urgency ranking, which now ranks every status", () => {
  const order = ["running", "waiting", "error", "idle", "starting", "reconnecting", "disconnected"] as const;
  assert.deepEqual(order.map((status) => childStatusRank(status)), [0, 1, 2, 3, 4, 5, 6]);
  const shuffled = [...order].reverse().map((status) => row(status, { status }));
  const rows = matchingSessions([{ label: "Work", sessions: shuffled }], "");
  assert.deepEqual(sortSessionRows(rows, { by: "status", dir: "asc" }).map(({ session }) => session.status), [...order]);
  assert.deepEqual(sortSessionRows(rows, { by: "status", dir: "desc" }).map(({ session }) => session.status), [...order].reverse());
});

test("grouped sections follow their first row after sorting, and keep the sort order inside", () => {
  const grouped: SessionGroup[] = [
    { label: "Work", sessions: [row("w1", { updatedAt: "2026-01-01T00:00:00.000Z" }), row("w2", { updatedAt: "2026-01-02T00:00:00.000Z" })] },
    { label: "infra", sessions: [row("i1", { group: "infra", updatedAt: "2026-01-05T00:00:00.000Z" })] },
  ];
  const rows = sortSessionRows(matchingSessions(grouped, ""), { by: "updated", dir: "desc" });
  assert.deepEqual(groupSessionRows(rows, "group")?.map(({ label, rows }) => [label, ids(rows)]),
    [["INFRA", ["i1"]], ["WORK", ["w2", "w1"]]]);
  const byTitle = sortSessionRows(matchingSessions(grouped, ""), { by: "title", dir: "desc" });
  assert.deepEqual(groupSessionRows(byTitle, "group")?.map(({ label }) => label), ["WORK", "INFRA"]);
});

/** A Lit template's markup, with bound values written out. */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, index) => part + markup(template.values[index])).join("");
  }
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : "";
}

/** The handler a rendered button binds for `events`, found by the label it draws or by its own markup. */
function handlerFor(value: unknown, label: string, events: "click" | "change" = "click"): ((event: never) => void) | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = handlerFor(item, label, events);
      if (found) return found;
    }
    return undefined;
  }
  if (!value || typeof value !== "object" || !("strings" in value) || !("values" in value)) return undefined;
  const { strings, values } = value as { strings: readonly string[]; values: unknown[] };
  if (values.includes(label) || strings.join("").includes(label)) {
    const at = strings.findIndex((part) => part.endsWith(`@${events}=`));
    if (at >= 0) return values[at] as (event: never) => void;
  }
  return handlerFor(values, label, events);
}

function pageProps(overrides: Partial<SessionsPageProps> = {}): SessionsPageProps {
  return {
    groups: sortable, loading: false, error: "", query: "", state: "all",
    filters: { ...DEFAULT_SESSIONS_PAGE_FILTERS, sort: { ...DEFAULT_SESSIONS_PAGE_FILTERS.sort } },
    onQuery: () => {}, onState: () => {}, onFilters: () => {}, onOpen: () => {}, onRestore: () => {}, onCopyPath: () => {},
    onNew: () => {}, onRefresh: () => {}, selected: new Set<string>(), onSelect: () => {}, confirmingDelete: false,
    deleting: false, onDeleteSelected: () => {}, onCancelDelete: () => {}, onConfirmDelete: () => {},
    transcriptSearch: { query: "", searching: false, searched: "" }, onTranscriptQuery: () => {}, onTranscriptSearch: () => {},
    ...overrides,
  };
}

/** The page's rendered markup, whitespace collapsed. */
const page = (overrides: Partial<SessionsPageProps> = {}) => markup(renderSessionsPage(pageProps(overrides))).replace(/\s+/gu, " ");

test("the active column carries aria-sort and the only direction arrow, and defaults to Updated descending", () => {
  const html = page();
  const head = html.slice(html.indexOf("<thead>"), html.indexOf("</thead>"));
  assert.match(head, /<th data-sortable data-sort-dir=desc class= aria-sort=descending> <button type="button" class="data-table-sort-button" @click=> Updated<span class="data-table-sort-icon"/u);
  for (const label of ["Key", "Runtime", "Status", "Memory", "Startup"]) {
    assert.match(head, new RegExp(`<th data-sortable data-sort-dir= class=[^ ]* aria-sort=none> <button type="button" class="data-table-sort-button" @click=> ${label} </button>`, "u"), label);
  }
  assert.equal(html.match(/data-table-sort-icon/gu)?.length, 1, "only the active column draws an arrow");
  // The rows arrive in that order: the pinned row, then newest first.
  const rows = [...html.matchAll(/data-testid="session-data-row" data-session-id=([a-z]+)/gu)].map(([, id]) => id);
  assert.deepEqual(rows, ["bravo", "delta", "echo", "charlie", "alpha"]);
});

test("Registry order renders the registry's rows with no active column, no arrow and no pinned hoisting", () => {
  const html = page({ filters: { ...DEFAULT_SESSIONS_PAGE_FILTERS, sort: { by: "registry", dir: "desc" } } });
  const head = html.slice(html.indexOf("<thead>"), html.indexOf("</thead>"));
  assert.doesNotMatch(head, /aria-sort=(?:ascending|descending)/u);
  assert.doesNotMatch(head, /data-sort-dir=(?:asc|desc)/u);
  assert.doesNotMatch(html, /data-table-sort-icon/u);
  assert.match(html, /aria-label=Sort> <button type="button" class="settings-segmented__btn " aria-pressed=false @click=>Column headers<\/button> <button type="button" class="settings-segmented__btn settings-segmented__btn--active" aria-pressed=true @click=>Registry order<\/button>/u);
  const rows = [...html.matchAll(/data-testid="session-data-row" data-session-id=([a-z]+)/gu)].map(([, id]) => id);
  assert.deepEqual(rows, ["charlie", "alpha", "bravo", "delta", "echo"]);
});

test("the popover lists every registry group with its count, ungrouped last, and keeps a checked group that matches nothing", () => {
  const html = page({ query: "Alpha", filters: { ...DEFAULT_SESSIONS_PAGE_FILTERS, groups: ["Work", "infra"] } });
  const list = html.match(/<ul class="sessions-filter-popover__groups">.*?<\/ul>/u)?.[0];
  assert.ok(list, "the popover draws the group list");
  const labels = [...list.matchAll(/aria-label=Group ([A-Z ]+?) \(\d+\) \.checked=(\w+)/gu)].map(([, label, checked]) => [label, checked]);
  assert.deepEqual(labels, [["WORK", "true"], ["INFRA", "true"], ["OTHER", "false"]], "ungrouped stays last and a checked group with no rows stays listed");
  const counts = [...list.matchAll(/sessions-filter-popover__group-count">(\d+)</gu)].map(([, count]) => count);
  assert.deepEqual(counts, ["1", "0", "0"], "counts follow the search, state and status, not the checkboxes");
});

test("the popover's Sort choice and the checked groups report the whole next filter through onFilters", () => {
  const seen: SessionsPageFilters[] = [];
  const states: string[] = [];
  const props = pageProps({ onFilters: (filters) => seen.push(filters), onState: (state) => states.push(state) });
  const rendered = renderSessionsPage(props);
  // Registry order is one choice; Column headers goes back to the default Updated descending.
  handlerFor(rendered, "Registry order")?.(undefined as never);
  assert.deepEqual(seen.at(-1)?.sort, { by: "registry", dir: "desc" });
  handlerFor(rendered, "Column headers")?.(undefined as never);
  assert.deepEqual(seen.at(-1)?.sort, { by: "updated", dir: "desc" });
  // A header click sorts by that column in its first direction.
  handlerFor(rendered, "Memory")?.(undefined as never);
  assert.deepEqual(seen.at(-1)?.sort, { by: "memory", dir: "desc" });
  // A checkbox adds its registry group and keeps the rest of the filters.
  handlerFor(rendered, "Group WORK (3)", "change")?.({ target: { checked: true } } as never);
  assert.deepEqual(seen.at(-1)?.groups, ["Work"]);
  // Reset filters restores the whole reading state, the state segment included.
  handlerFor(rendered, "Reset filters")?.(undefined as never);
  assert.deepEqual(seen.at(-1), DEFAULT_SESSIONS_PAGE_FILTERS);
  assert.deepEqual(states, ["all"]);
});

test("Reset filters is enabled once anything differs from the defaults, the state segment included", () => {
  assert.match(page(), /sessions-filter-popover__reset" \?disabled=true @click=>Reset filters/u);
  assert.match(page({ state: "archived" }), /sessions-filter-popover__reset" \?disabled=false @click=>Reset filters/u);
  assert.match(page({ filters: { ...DEFAULT_SESSIONS_PAGE_FILTERS, sort: { by: "registry", dir: "desc" } } }),
    /sessions-filter-popover__reset" \?disabled=false @click=>Reset filters/u);
  assert.match(page({ filters: { ...DEFAULT_SESSIONS_PAGE_FILTERS, groups: ["Work"] } }),
    /sessions-filter-popover__reset" \?disabled=false @click=>Reset filters/u);
});

test("a group filter that hides every row says so and names the group among the filters", () => {
  const html = page({ filters: { ...DEFAULT_SESSIONS_PAGE_FILTERS, groups: ["infra"] } });
  assert.match(html, /No matching sessions/u);
  assert.match(html, /Try another search, state, group or status filter\./u);
});
