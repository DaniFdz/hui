import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import type { CoordinationSessionRow, CoordinationSnapshot, DurableAsk } from "../api/schema/coordination.ts";
import type { HostMetrics } from "../api/schema/host.ts";
import type { SessionGroup, SessionView } from "../api/schema/sessions.ts";
import type { WorkerMetrics } from "../api/workers.ts";
import { EMPTY_FILTERS, type SessionFilters } from "../lib/dashboard.ts";
import { icons } from "../lib/icons.ts";
import { renderDashboard, type DashboardChartProps, type DashboardProps, type DashboardTab } from "./dashboard.ts";

/** A template's text with every nested template and value in place; handlers and directives drop out. */
function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: readonly unknown[] };
    return template.strings.map((part, index) => part + (index < template.values.length ? text(template.values[index]) : "")).join("");
  }
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value) : "";
}

/** Strip `<...>` markup in a single character scan so test helpers read visible text without HTML regexes. */
function stripTags(source: string): string {
  let out = "";
  let inTag = false;
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index];
    if (ch === "<") {
      inTag = true;
    } else if (ch === ">") {
      inTag = false;
    } else if (!inTag) {
      out += ch;
    }
  }
  return out;
}

/** A rendered label with its markup gone: the words a reader and a screen reader are given. */
const plain = (value: unknown) => stripTags(text(value));

type Action = { label: string; handler: (event: unknown) => void };

/** The text the element around a binding shows: its own content from just after the tag the binding belongs to, up to
 * that element's closing tag, read through whatever markup draws it. */
function elementLabel(template: { strings: readonly string[]; values: readonly unknown[] }, index: number): string {
  let label = "";
  for (let at = index + 1; at < template.strings.length; at += 1) {
    const part = template.strings[at] ?? "";
    // The first string after the binding is what opens the element's content: everything past the tag's own `>`.
    const content = at === index + 1 ? part.slice(part.indexOf(">") + 1) : part;
    const close = content.indexOf("</");
    label += text(content.slice(0, close < 0 ? undefined : close));
    if (close >= 0) break;
    label += text(template.values[at]);
  }
  return stripTags(label).replace(/\s+/gu, " ").trim();
}

/** The elements a view binds one template attribute to, with the text they show, in document order. */
function actions(value: unknown, attribute: string, found: Action[] = []): Action[] {
  if (Array.isArray(value)) {
    value.forEach((item) => actions(item, attribute, found));
    return found;
  }
  if (!value || typeof value !== "object" || !("strings" in value && "values" in value)) return found;
  const template = value as { strings: readonly string[]; values: readonly unknown[] };
  template.strings.forEach((part, index) => {
    const bound = template.values[index];
    if (part.includes(attribute) && typeof bound === "function") {
      found.push({ label: elementLabel(template, index), handler: bound as (event: unknown) => void });
    }
    actions(bound, attribute, found);
  });
  return found;
}

type PickerParams = { label: string; value: string | null; options: readonly { value: string; label: string }[]; showOptionTooltips?: boolean; onChange: (value: string) => void };

/** The settings pickers a view draws, in render order. */
function pickers(value: unknown, found: PickerParams[] = []): PickerParams[] {
  if (Array.isArray(value)) {
    value.forEach((item) => pickers(item, found));
    return found;
  }
  if (!value || typeof value !== "object" || !("strings" in value && "values" in value)) return found;
  const template = value as { strings: readonly string[]; values: readonly unknown[] };
  template.strings.forEach((part, index) => {
    const bound = template.values[index];
    if (part.includes(".params=") && bound && typeof bound === "object" && "onChange" in bound) found.push(bound as PickerParams);
    pickers(bound, found);
  });
  return found;
}

/** The tab strip the page hands `<hui-tabs>`, in strip order. */
function strip(value: unknown): readonly { value: string; label: unknown; boxClass?: string; tooltip?: string }[] {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = strip(item);
      if (found.length) return found;
    }
    return [];
  }
  if (!value || typeof value !== "object" || !("strings" in value && "values" in value)) return [];
  const template = value as { strings: readonly string[]; values: readonly unknown[] };
  for (const [index, part] of template.strings.entries()) {
    if (!part.includes(".tabs=")) continue;
    const bound = template.values[index];
    if (Array.isArray(bound) && bound.every((tab) => tab && typeof tab === "object" && "value" in tab)) return bound as ReturnType<typeof strip>;
  }
  return template.values.flatMap(strip);
}

const NOW = Date.parse("2026-10-23T12:00:00Z");

function session(id: string, overrides: Partial<SessionView> = {}): SessionView {
  return {
    id, title: `Session ${id}`, group: "", cwd: "/work", displayCwd: "~/work", tool: "pi", status: "idle",
    createdAt: "2026-10-23T10:00:00Z", updatedAt: "2026-10-23T11:55:00Z",
    ...overrides,
  };
}

const listed = (...sessions: SessionView[]): SessionGroup[] => [{ label: "", sessions }];

/** One decision waiting on the operator, as the gateway's board sends it. */
function ask(id: string, overrides: Partial<DurableAsk> = {}): DurableAsk {
  return {
    id, sessionId: "runner", sessionTitle: "Retry-safe checkout", group: "hui", kind: "question", title: "Which scope?",
    question: "Which scope should the retry cover?", options: [], freeText: true, evidence: [], state: "open",
    createdAt: "2026-10-23T11:54:00Z",
    ...overrides,
  };
}

function metrics(overrides: Partial<HostMetrics> = {}): HostMetrics {
  return {
    sampledAt: "2026-10-23T12:00:00Z",
    host: { platform: "darwin", cores: 10 },
    cpu: { percent: 42, load: [2, 1.5, 1] },
    memory: { totalBytes: 32 * 1024 ** 3, usedBytes: 30 * 1024 ** 3, swapUsedBytes: 0 },
    disk: { path: "/Users/me/.config/hui", totalBytes: 1000 * 1024 ** 3, usedBytes: 400 * 1024 ** 3 },
    network: null,
    gpu: null,
    gateway: { cpuPercent: 3, rssBytes: 200 * 1024 ** 2 },
    ...overrides,
  };
}

function chart(overrides: Partial<DashboardChartProps> = {}): DashboardChartProps {
  return {
    gateway: "gateway", metric: "cpu", window: 5, hidden: new Set(), samples: new Map(), hover: null,
    onMetric: () => {}, onWindow: () => {}, onToggleMachine: () => {}, onHover: () => {},
    ...overrides,
  };
}

/** The board the page draws: one group, the rows a chief recorded, and the asks. */
function board(rows: CoordinationSessionRow[] = [], asks: DurableAsk[] = []): CoordinationSnapshot {
  const needsYou = asks.filter((entry) => entry.state === "open" || entry.state === "answered").length;
  return {
    revision: 4,
    groups: rows.length ? [{ group: "hui", revision: 4, sessions: rows, revisions: [], openAsks: needsYou }] : [],
    asks,
    counts: { needsYou, openPlans: 0, openQuestions: needsYou, inFlight: rows.length, ready: 0 },
  };
}

function row(sessionId: string, overrides: Partial<CoordinationSessionRow> = {}): CoordinationSessionRow {
  return {
    sessionId, title: `Session ${sessionId}`, group: "hui", state: "executing", dependsOn: [], files: [],
    contractRev: 0, appliedRev: 0, supervisorAttempts: 0, supervisorBudget: 0, autoAnsweredCount: 0, driver: "operator",
    updatedAt: "2026-10-23T11:55:00Z",
    ...overrides,
  };
}

function view(overrides: Partial<DashboardProps> = {}) {
  return renderDashboard({
    groups: [], sessionsLoading: false, sessionsError: "", board: undefined, boardError: "", tab: "work", treeShowFinished: false,
    focusedAskId: null,
    filters: EMPTY_FILTERS, busy: new Set(), busyAskIds: new Set(), resolvingAskIds: new Map(), actionError: "",
    metrics: undefined, metricsError: "", workers: [], workersError: "", chart: chart(), expandedLists: new Set(),
    expandedRows: new Set(),
    expandedAskIds: new Set(), askDraftsByAsk: new Map(), askStepByAsk: new Map(), askErrorByAsk: new Map(), now: NOW,
    onTab: () => {}, onRetry: () => {}, onToggleList: () => {}, onTreeShowFinished: () => {}, onToggleRow: () => {}, onToggleAskContext: () => {}, onSelectAskOption: () => {},
    onAskText: () => {}, onAskStep: () => {}, onAnswerAsk: () => {}, onDismissAsk: () => {}, onFilters: () => {}, onClearFilters: () => {},
    onDismissActionError: () => {}, onAnswer: () => {}, onResume: () => {}, onOpenSession: () => {},
    ...overrides,
  });
}

/** The trees a rendered view hands `<hui-agent-tree>` through its `.roots` binding. */
function treeRoots(value: unknown): readonly { session: { id: string }; children: readonly { session: { id: string } }[] }[] | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = treeRoots(item);
      if (found) return found;
    }
    return undefined;
  }
  if (!value || typeof value !== "object" || !("strings" in value && "values" in value)) return undefined;
  const template = value as { strings: readonly string[]; values: readonly unknown[] };
  for (const [index, part] of template.strings.entries()) {
    if (part.includes(".roots=")) return template.values[index] as ReturnType<typeof treeRoots>;
  }
  for (const bound of template.values) {
    const found = treeRoots(bound);
    if (found) return found;
  }
  return undefined;
}

const page = (overrides: Partial<DashboardProps> = {}) => text(view(overrides));

/** The second view, which is where the machines are drawn. */
const hostPage = (overrides: Partial<DashboardProps> = {}) => page({ tab: "host", ...overrides });

/** Where an element with this test id starts, whether Lit drew the attribute quoted or bound. */
function at(markup: string, id: string, from = 0): number {
  const quoted = markup.indexOf(`data-testid="${id}"`, from);
  return quoted >= 0 ? quoted : markup.indexOf(`data-testid=${id}`, from);
}

/** The Work view's markup, up to the tab strip's end. */
function workArea(markup: string): string {
  const start = at(markup, "dashboard-work");
  assert.ok(start >= 0, "the page draws the work view");
  return markup.slice(start);
}

/** One lane's markup, from its section to the next lane. */
function lane(markup: string, key: string): string {
  const start = at(markup, `dashboard-lane-${key}`);
  assert.ok(start >= 0, `the ${key} lane is drawn`);
  const next = markup.indexOf("data-testid=dashboard-lane-", start + 1);
  return markup.slice(start, next < 0 ? undefined : next);
}

/** One decision's markup, from its own list item to the card after it. */
function card(markup: string, id: string): string {
  const found = markup.indexOf(`data-ask-id=${id}`);
  assert.ok(found >= 0, `the card for ${id} is drawn`);
  const start = markup.lastIndexOf("<li class=", found);
  const next = markup.indexOf("data-ask-id=", found + 1);
  const end = next < 0 ? markup.length : markup.lastIndexOf("<li class=", next);
  return markup.slice(start < 0 ? found : start, end < 0 ? undefined : end);
}

/** Each row's session id, in the order it is drawn. */
const rowIds = (markup: string) => [...markup.matchAll(/data-session-id=([\w-]+)/gu)].map((match) => match[1]!);

/** Each card's ask id, in the order it is drawn. */
const cardIds = (markup: string) => [...markup.matchAll(/data-ask-id=([\w-]+)/gu)].map((match) => match[1]!);

/** The lane keys the work view draws, in order. */
const laneKeys = (markup: string) => [...workArea(markup).matchAll(/data-testid=dashboard-lane-([\w-]+)/gu)].map((match) => match[1]);

/** The handler of the one action whose label is `label`, in a rendered view. */
function actionAt(value: unknown, attribute: string, label: string): (event: unknown) => void {
  const matches = actions(value, attribute).filter((entry) => entry.label === label);
  assert.equal(matches.length, 1, `one action reads ${label}: ${JSON.stringify(actions(value, attribute).map((entry) => entry.label))}`);
  return matches[0]!.handler;
}

const click = {} as MouseEvent;

/** The handler of the one button a view draws with `className`: an icon button shows no text for `actionAt` to read, so
 * it is found by the class it is given. */
function classAction(value: unknown, className: string): (event: unknown) => void {
  const found: ((event: unknown) => void)[] = [];
  const walk = (current: unknown): void => {
    if (Array.isArray(current)) {
      current.forEach(walk);
      return;
    }
    if (!current || typeof current !== "object" || !("strings" in current && "values" in current)) return;
    const template = current as { strings: readonly string[]; values: readonly unknown[] };
    if (template.strings.some((part) => part.includes(`class="${className}"`))) {
      const at = template.strings.findIndex((part) => part.includes("@click="));
      const bound = at < 0 ? undefined : template.values[at];
      assert.equal(typeof bound, "function", `${className} reports a click`);
      found.push(bound as (event: unknown) => void);
    }
    template.values.forEach(walk);
  };
  walk(value);
  assert.equal(found.length, 1, `one ${className} in the view`);
  return found[0]!;
}

/** One row's own status panel, from its own test id to the row drawn after it. */
function detailOf(markup: string): string {
  const start = markup.indexOf('data-testid="dashboard-detail"');
  assert.ok(start >= 0, "a row's status panel is drawn");
  const next = markup.indexOf("data-session-id=", start);
  return markup.slice(start, next < 0 ? undefined : next);
}

test("the page is three views behind one tab strip: Work, Tree and Host metrics", () => {
  const tabs = strip(view({ board: board([], [ask("a1"), ask("a2")]) }));
  assert.deepEqual(tabs.map((tab) => tab.value), ["work", "tree", "host"], "Work leads, Tree sits beside it and Host metrics follows");
  assert.equal(plain(tabs[0]!.label), "Work2", "the Work tab says how many decisions wait on the operator");
  assert.equal(tabs[1]!.label, "Tree");
  assert.equal(tabs[2]!.label, "Host metrics");
  assert.match(tabs[0]!.boxClass ?? "", /dashboard-tab--active/u, "the view in front is the one the strip marks");
  assert.doesNotMatch(tabs[1]!.boxClass ?? "", /--active/u);
  assert.doesNotMatch(tabs[2]!.boxClass ?? "", /--active/u);
  assert.match(text(view({ tab: "host" })), /aria-label="Dashboard views"/u, "the strip is HUI's own tab wrapper, named for a reader");

  const empty = strip(view());
  assert.equal(plain(empty[0]!.label), "Work", "no decision means no count beside Work");
  assert.match(workArea(page()), /data-testid="dashboard-work"/u, "work is the view the page opens on");
  assert.doesNotMatch(page(), /data-testid="dashboard-activity"/u, "the machines are the other view, not a column beside it");
  assert.match(hostPage(), /data-testid="dashboard-activity"/u);
  assert.doesNotMatch(hostPage(), /data-testid="dashboard-work"/u, "one view at a time");
  assert.match(hostPage(), /settings-section__heading">Host metrics</u);

  const treeMarkup = text(view({
    tab: "tree",
    groups: listed(
      session("bot-1", { title: "Chief", bot: { id: "chief", handle: "chief", name: "Chief" } }),
      session("lead-1", { title: "PR Lead", status: "running", createdBy: { id: "chief", handle: "chief", name: "Chief" } }),
    ),
  }));
  assert.match(treeMarkup, /data-testid="dashboard-tree"/u);
  assert.match(treeMarkup, /data-testid="dashboard-tree-summary"/u);
  assert.match(treeMarkup, /<hui-agent-tree/u);
});

test("the Dashboard Tree draws live work first, counts what it draws and folds finished trees behind Show N finished", () => {
  const finished = session("done-1", { title: "Old lead", updatedAt: "2026-10-23T11:00:00Z" });
  const live = session("live-1", { title: "Shipping", status: "running" });
  const helper = session("live-child", { title: "Finished helper", parentId: "live-1" });
  const groups = listed(finished, live, helper);

  const page = view({ tab: "tree", groups });
  const roots = treeRoots(page);
  assert.deepEqual(roots?.map((node) => node.session.id), ["live-1"], "the finished root is folded away by default");
  assert.equal(roots?.[0]?.children.length, 0, "the live root's finished child folds with it");
  const markup = text(page);
  assert.match(markup, /1 agent · 1 tree/u, "the summary counts what is drawn");
  assert.match(markup, /data-testid="dashboard-tree-finished"/u);
  assert.match(markup, /Show 2 finished/u, "the hidden count covers the finished root and its child");
  const toggleAt = markup.indexOf('data-testid="dashboard-tree-finished"');
  assert.match(markup.slice(toggleAt, toggleAt + 240), /\baria-expanded=false/u, "the toggle reads closed while the finished work is folded");

  const shown = view({ tab: "tree", groups, treeShowFinished: true });
  const shownMarkup = text(shown);
  assert.match(shownMarkup, /3 agents · 2 trees/u, "every tree and agent draws when finished work is shown");
  assert.match(shownMarkup, /Hide finished/u, "the open toggle names what it folds back");
  const shownToggleAt = shownMarkup.indexOf('data-testid="dashboard-tree-finished"');
  assert.match(shownMarkup.slice(shownToggleAt, shownToggleAt + 240), /\baria-expanded=true/u);
  assert.deepEqual(treeRoots(shown)?.map((node) => node.session.id), ["live-1", "done-1"]);
  assert.equal(treeRoots(shown)?.[0]?.children.length, 1, "the finished helper draws under its live lead");

  const filtered = view({ tab: "tree", groups, filters: { ...EMPTY_FILTERS, query: "Old" } });
  assert.doesNotMatch(text(filtered), /dashboard-tree-finished/u, "a search already narrows the forest, so no finished toggle is drawn");
  assert.deepEqual(treeRoots(filtered)?.map((node) => node.session.id), ["done-1"], "the match that already finished is still drawn");

  // Folding every finished tree leaves the view empty while the toggle still holds them.
  const foldedOnly = text(view({ tab: "tree", groups: listed(finished) }));
  assert.match(foldedOnly, /emptyText=No live agents or bots right now\. Use Show finished to see finished work\./u, "an empty folded view names the toggle that reveals the finished work");
  assert.match(foldedOnly, /Show 1 finished/u);
  assert.match(text(view({ tab: "tree" })), /emptyText=No active agents or bots yet\./u, "an empty forest with nothing folded keeps the plain empty state");

  let toggles = 0;
  const clickable = view({ tab: "tree", groups, onTreeShowFinished: () => { toggles += 1; } });
  const button = actions(clickable, "@click=").find((action) => action.label === "Show 2 finished");
  assert.ok(button, "the finished toggle is a button labelled with what it reveals");
  button.handler({});
  assert.equal(toggles, 1, "the toggle reports to the dashboard controller");
});

test("picking a tab reports which one, and nothing else", () => {
  const picked: DashboardTab[] = [];
  const render = view({ onTab: (tab) => picked.push(tab) });
  const stripHandler = actions(render, "@hui-tab-select=");
  assert.equal(stripHandler.length, 1, "the strip reports one selection, on <hui-tabs> itself");
  stripHandler[0]!.handler({ detail: { value: "tree" } });
  stripHandler[0]!.handler({ detail: { value: "host" } });
  stripHandler[0]!.handler({ detail: { value: "elsewhere" } });
  assert.deepEqual(picked, ["tree", "host", "work"], "a value the strip does not know falls back to the work view");
});

test("the page header draws the title alone, with no subtitle under it", () => {
  const markup = page();
  assert.match(markup, /<div class="page-title" data-testid="page-title">Dashboard<\/div>/u, "the title is the page's own, as every other page's is");
  assert.doesNotMatch(markup, /page-subtitle/u, "the page keeps its title only");
  assert.match(hostPage(), /data-testid="page-title">Dashboard</u, "and both views carry it");
});

test("the work view is three lanes, each holding what the operator can do next", () => {
  const groups = listed(
    session("waiting", { status: "waiting", question: { id: "q", method: "confirm", title: "Continue?" } }),
    session("crashed", { status: "error", failure: "The provider answered 500." }),
    session("failed", { status: "idle", runFailed: true, failure: "The key expired." }),
    session("runner", { status: "running" }),
    session("unread", { status: "idle", unread: true }),
    session("parked", { status: "idle" }),
  );
  const markup = page({ groups });
  assert.deepEqual(laneKeys(markup), ["needs-you", "flight", "ready"], "the lanes keep their order");
  assert.deepEqual(rowIds(lane(markup, "needs-you")), ["waiting", "crashed", "failed"], "one lane holds every reason, in the order the registry lists them");
  assert.deepEqual(rowIds(lane(markup, "flight")), ["runner"]);
  assert.deepEqual(rowIds(lane(markup, "ready")), ["unread", "parked"], "an unread answer and a parked session are ready");
  assert.match(lane(markup, "ready"), /Unread answer/u);
  assert.match(lane(markup, "needs-you"), /dashboard-row__failure">The provider answered 500\./u);
  assert.match(lane(markup, "flight"), /dashboard-row__progress">Running/u);
  assert.deepEqual([...markup.matchAll(/data-lane=([\w-]+)>\s*<strong class="dashboard-stat__count"><hui-count [^>]*>(\d+)<\/hui-count>/gu)].map((match) => `${match[1]} ${match[2]}`),
    ["needs-you 3", "flight 1", "ready 2"], "the stat strip counts one cell per lane");
  assert.equal(markup.match(/class="dashboard-stat"/gu)?.length, 3, "three cells, not five");
});

test("a decision is answered on the board, never by sending the operator to the chat that asked", () => {
  const asked = ask("a1", {
    kind: "plan", title: "Approve the retry plan", question: "Ship the retry loop behind a flag?",
    options: [
      { id: "flag", label: "Behind a flag", description: "Roll out to one group first.", consequence: "Ships today, no rollout.", recommended: true },
      { id: "hold", label: "Hold until Monday", consequence: "Nothing ships this week." },
    ],
    prLabel: "#41 open", prUrl: "https://github.com/o/r/pull/41", planDigest: "digest-1",
    blocks: "Wire the view", originRequest: "Make the checkout retry-safe", why: "The plan needs your sign-off.",
    evidence: [{ label: "flaky suite", detail: "3 failures in 40 runs" }, { label: "PR 41", href: "https://github.com/o/r/pull/41" }],
    planMarkdown: "# Plan\n\n1. Retry the loop\n2. Keep the flag off",
    group: "Alpha",
  });
  const markup = page({ groups: listed(session("runner", { status: "running" })), board: board([], [asked]) });
  const drawn = card(markup, "a1");
  assert.match(drawn, /dashboard-chip dashboard-chip--kind" data-kind=plan>Plan</u, "the kind of decision leads the card");
  assert.match(drawn, /class=dashboard-ask__session href=\/sessions\/runner[^>]*>Retry-safe checkout</u, "the session it belongs to is a link into it");
  assert.match(drawn, /dashboard-ask__group">ALPHA</u);
  assert.match(drawn, /class="dashboard-chip dashboard-chip--pr" href=https:\/\/github.com\/o\/r\/pull\/41[^>]*>#41 open</u);
  assert.match(drawn, /waiting <time class="dashboard-row__time" datetime=2026-10-23T11:54:00Z>6m ago<\/time>/u);
  assert.match(drawn, /dashboard-ask__question">Ship the retry loop behind a flag\?</u);
  assert.match(drawn, /aria-controls=dashboard-ask-context-a1\s+@click=>Context</u, "the context starts folded");
  assert.match(drawn, />Send Answer</u, "the card sends its own answer");
  assert.match(drawn, /class=dashboard-action dashboard-action--link href=\/sessions\/runner[^>]*>Open session</u);
  assert.match(drawn, />Dismiss</u, "a plan is the board's card, so it can be put aside");
  assert.doesNotMatch(drawn, /Open to answer/u, "no card sends the operator elsewhere to answer");

  const opened = card(page({ board: board([], [asked]), expandedAskIds: new Set(["a1"]) }), "a1");
  assert.match(opened, /aria-expanded=true/u);
  assert.match(opened, /dashboard-ask__context-label">Blocks<\/span><p class="dashboard-ask__context-value">Wire the view</u);
  assert.match(opened, /dashboard-ask__context-label">You asked<\/span><p class="dashboard-ask__context-value">Make the checkout retry-safe</u);
  assert.match(opened, /dashboard-ask__context-label">Why<\/span><p class="dashboard-ask__context-value">The plan needs your sign-off\.</u);
  assert.match(opened, /dashboard-chip--evidence[^>]*data-hui-tooltip=3 failures in 40 runs>flaky suite</u, "an evidence chip keeps its detail in HUI's tooltip");
  assert.match(opened, /dashboard-chip--evidence" href=https:\/\/github.com\/o\/r\/pull\/41[^>]*>PR 41</u, "and a link where it has one");
  assert.match(opened, /data-testid="dashboard-ask-plan" tabindex="0"># Plan\n\n1\. Retry the loop\n2\. Keep the flag off</u, "the plan is drawn whole, in its own scroll box");
});

test("a decision about a pull request links it, in the card's head and where the question names it", () => {
  const opened = { repository: "acme/web", number: 663, url: "https://github.com/acme/web/pull/663", state: "draft" as const, title: "Split settings and tools tools" };
  const asked = ask("a1", { question: "PR #663 is open, draft and mergeable. How should I proceed?" });
  // The session is the one waiting on this card, so the board draws the card in its place and not a row beside it.
  const waiting = { status: "waiting" as const, question: { id: "q", method: "confirm" as const, title: "Continue?" } };
  const drawn = card(page({ groups: listed(session("runner", { ...waiting, pullRequests: [opened] })), board: board([], [asked]) }), "a1");
  assert.match(drawn, /dashboard-ask__question-head" id=dashboard-ask-a1-question-0>/u, "the question keeps the id its own controls name it by");
  // Both ways in point at the pull request the session opened: the chip in the head, and the number the question names.
  const links = [...drawn.matchAll(/<a [^>]*?href=https:\/\/github\.com\/acme\/web\/pull\/663[^>]*>/gu)].map((match) => match[0]!);
  assert.equal(links.length, 2, `the card draws the head chip and the question's own link: ${JSON.stringify(links)}`);
  for (const link of links) {
    assert.match(link, /target="_blank"/u, "the pull request opens in another tab, never in the card");
    assert.match(link, /rel="noreferrer noopener"/u);
    assert.match(link, /data-hui-tooltip=Pull request acme\/web#663, draft: Split settings and tools tools/u, "a pointer learns which pull request each of them opens");
  }
  const head = links.find((link) => link.includes("dashboard-chip dashboard-chip--pr"));
  assert.ok(head, "the head carries one chip per pull request the session opened");
  // A name that begins with the words the chip draws keeps voice control and label-in-name checks agreeing with it.
  assert.match(head, /aria-label=#663 Draft, Pull request acme\/web#663, draft: Split settings and tools tools/u,
    "the chip's name is the words it draws first, then the whole reference");
  assert.match(head, /data-tone=draft/u, "the chip carries the state the gateway read, as a session row's chip does");
  assert.match(drawn, /data-tone=draft[^>]*>#663 Draft</u, "the chip says the number and its state");
  assert.equal(drawn.match(/dashboard-chip dashboard-chip--pr/gu)?.length, 1, "one chip, because the session opened one pull request");
  const inline = links.find((link) => link.includes("dashboard-ask__link"));
  assert.ok(inline, "the question's own number is a link");
  assert.doesNotMatch(inline, /aria-label/u, "the link is named by the number the question reads, so the question's own name reads as the sentence it was asked with");
  assert.match(drawn, /dashboard-ask__link[^>]*>#663<\/a>/u, "the link is the number the question reads");
  assert.match(drawn, /dashboard-ask__question">PR <a class="dashboard-ask__link" href=https:\/\/github\.com\/acme\/web\/pull\/663[^>]*>#663<\/a> is open, draft and mergeable\. How should I proceed\?</u,
    "the question's other words are still drawn around its link");
  assert.equal(stripTags(drawn.match(/dashboard-ask__question">([\s\S]*?)<\/p>/u)?.[1] ?? ""),
    "PR #663 is open, draft and mergeable. How should I proceed?",
    "with its markup gone the question reads the same sentence, so linking its number leaves what a reader hears untouched");
});

test("a card links only the pull requests its own session opened", () => {
  const waiting = { status: "waiting" as const, question: { id: "q", method: "confirm" as const, title: "Continue?" } };
  const bare = card(page({ groups: listed(session("runner", waiting)), board: board([], [ask("a1", { question: "PR #663 is open. How should I proceed?" })]) }), "a1");
  assert.doesNotMatch(bare, /dashboard-chip--pr/u, "a session that opened no pull request draws no chip");
  assert.doesNotMatch(bare, /dashboard-ask__link/u, "and the number its question names stays the question's own words");
  assert.match(bare, /dashboard-ask__question">PR #663 is open\. How should I proceed\?</u);

  const own = card(page({
    groups: listed(session("runner", { ...waiting, pullRequests: [{ repository: "acme/web", number: 663, url: "https://github.com/acme/web/pull/663", state: "draft" }] })),
    board: board([], [ask("a1", { prLabel: "#41 open", prUrl: "https://github.com/o/r/pull/41" })]),
  }), "a1");
  assert.equal(own.match(/dashboard-chip dashboard-chip--pr/gu)?.length, 1, "the record the card carries is the one chip it draws");
  assert.match(own, /class="dashboard-chip dashboard-chip--pr" href=https:\/\/github\.com\/o\/r\/pull\/41[^>]*>#41 open</u);
  assert.doesNotMatch(own, /acme\/web/u, "none of the session's pull requests is drawn beside it");
  assert.doesNotMatch(own, /dashboard-ask__link/u, "and a question that names no number links none");
});

test("the options are radio cards, the recommended one marked, and Send Answer waits for a choice or words", () => {
  const asked = ask("a1", {
    options: [
      { id: "flag", label: "Behind a flag", description: "One group first.", consequence: "Ships today.", recommended: true },
      { id: "hold", label: "Hold until Monday", consequence: "Nothing ships this week." },
    ],
  });
  const markup = page({ board: board([], [asked]) });
  const drawn = card(markup, "a1");
  assert.match(drawn, /<legend class="dashboard-ask__legend">Your answer<span class="sr-only">: Which scope should the retry cover\?</u,
    "the legend keeps its words for the operator and names the question it answers for a reader");
  assert.match(drawn, /<input type=radio name=ask-a1-option value=flag/u);
  assert.match(drawn, /dashboard-option__label">Behind a flag<\/span><span class="dashboard-option__badge">Recommended<\/span>/u, "the recommended choice says so");
  assert.match(drawn, /dashboard-option__description">One group first\./u);
  assert.match(drawn, /dashboard-option__consequence">Ships today\./u, "what the choice costs reads muted under it");
  assert.match(drawn, /dashboard-option__label">Hold until Monday<\/span><\/span>\s*<span class="dashboard-option__consequence">Nothing ships this week\./u);
  assert.doesNotMatch(card(markup, "a1").slice(drawn.indexOf("Hold until Monday")), /dashboard-option__badge/u, "only the recommended one is marked");
  assert.match(drawn, /dashboard-ask__send" type="button" \?disabled=true/u, "nothing to send yet");

  assert.match(card(page({ board: board([], [asked]), askDraftsByAsk: new Map([["a1", [{ selected: ["hold"], text: "" }]]]) }), "a1"), /\?disabled=false/u);
  assert.match(card(page({ board: board([], [asked]), askDraftsByAsk: new Map([["a1", [{ selected: ["hold"], text: "" }]]]) }), "a1"), /dashboard-option--selected">\s*<input type=radio name=ask-a1-option value=hold/u);
  assert.match(card(page({ board: board([], [asked]), askDraftsByAsk: new Map([["a1", [{ selected: [], text: "  " }]]]) }), "a1"), /dashboard-ask__send" type="button" \?disabled=true/u,
    "whitespace is not an answer");
  assert.match(card(page({ board: board([], [asked]), askDraftsByAsk: new Map([["a1", [{ selected: [], text: "make it async" }]]]) }), "a1"), /\?disabled=false/u);
});

test("the operator's own words have their own box, and a question that takes none has none", () => {
  const asked = ask("a1", { freeText: true, options: [{ id: "left", label: "Left" }] });
  const drawn = card(page({ board: board([], [asked]), askDraftsByAsk: new Map([["a1", [{ selected: [], text: "Ship it behind a flag" }]]]) }), "a1");
  assert.match(drawn, /dashboard-ask__text-label" id=dashboard-ask-a1-words-0>Or answer in your own words</u,
    "a question that offers options says its words are the way round them");
  assert.match(drawn, /<input type=text autocomplete="off" maxlength="4000"/u, "the box takes no more than the runtime records");
  assert.match(drawn, /aria-labelledby=dashboard-ask-a1-words-0 dashboard-ask-a1-question-0/u,
    "the box names its own label and the question it answers, so two boxes never read alike");
  // A question that offers nothing to pick says the words are the answer, and one that takes no words draws no box at all.
  assert.match(card(page({ board: board([], [ask("a3", { freeText: true, options: [] })]) }), "a3"),
    /dashboard-ask__text-label" id=dashboard-ask-a3-words-0>Your answer</u);
  assert.doesNotMatch(card(page({ board: board([], [ask("a2", { freeText: false, options: [{ id: "yes", label: "Yes" }] })]) }), "a2"), /dashboard-ask__text/u,
    "a card that offers options and no words draws no box");
});

test("each question of a card names itself to a reader, and its own field draws the bounds it was asked with", () => {
  const asked = ask("q1", {
    question: "Which scope should the queue answer?",
    options: [{ id: "0", label: "One lane" }, { id: "1", label: "Every lane" }],
    questions: [
      { header: "Scope", question: "Which scope should the queue answer?", input: "options", options: [{ id: "0", label: "One lane" }, { id: "1", label: "Every lane" }] },
      { header: "Cadence", question: "How often should the queue redraw?", input: "options", options: [{ id: "0", label: "Every minute" }] },
      { header: "Lanes", question: "How many lanes?", input: "slider", options: [], min: 1, max: 9, step: 2, unit: "lanes" },
      { header: "Naming", question: "What should the queue be called?", input: "text", options: [], placeholder: "Type the queue's name" },
    ],
  });
  // The card shows one question at a time, so each one is read on its own step: its head, its fieldset and its words box
  // name the question they belong to, so no two controls of one card read alike to a screen reader.
  const drawnAt = (step: number) => card(page({ board: board([], [asked]), askStepByAsk: new Map([["q1", step]]) }), "q1");
  for (const [index, name] of [[0, "Scope: Which scope should the queue answer?"], [1, "Cadence: How often should the queue redraw?"],
    [2, "Lanes: How many lanes?"], [3, "Naming: What should the queue be called?"]] as const) {
    const drawn = drawnAt(index);
    assert.equal(drawn.match(/dashboard-ask__question-head"/gu)?.length, 1, `only the question of step ${index} is drawn`);
    assert.match(drawn, new RegExp(`dashboard-ask__question-head" id=dashboard-ask-q1-question-${index}>`, "u"), `question ${index} heads its own block`);
    assert.match(drawn, new RegExp(`aria-labelledby=dashboard-ask-q1-words-${index} dashboard-ask-q1-question-${index}`, "u"),
      `the words box of ${index} names its label and its question`);
    // A question that offers options draws the fieldset whose legend names its own question beside the visible words.
    if (index < 2) {
      // A literal, never a pattern built from the question's words: a question may hold any punctuation.
      assert.ok(drawn.includes(`dashboard-ask__legend">Your answer<span class="sr-only">: ${name}<`),
        `the fieldset of ${index} names its own question`);
      assert.equal(drawn.match(/dashboard-ask__legend">Your answer/gu)?.length, 1, "one option set at a time");
    }
    assert.equal(drawn.match(/maxlength="4000"/gu)?.length, 1, "the question showing keeps its own words box");
  }

  // A slider's number is the range and step it was asked with, and its label says what the number counts in.
  const slider = drawnAt(2);
  assert.match(slider, /<input type=number autocomplete="off"/u, "a slider's answer is a number");
  assert.match(slider, /min=1\s+max=9\s+step=2/u);
  assert.match(slider, /dashboard-ask__text-label" id=dashboard-ask-q1-words-2>Your answer \(lanes\)</u);
  // A long text says what to write in it, and is given no bounds.
  const text = drawnAt(3);
  assert.match(text, /placeholder=Type the queue's name/u);
  assert.doesNotMatch(text, /<input type=number/u, "a question that takes words is given no number");
});

test("a question that asks yes or no answers with its two buttons, and sends no third one", () => {
  const asked = ask("q1", { questionId: "q1", options: [], freeText: false, kind: "question" });
  const answers: Array<{ ask: string; confirmed: boolean | undefined }> = [];
  const render = view({ board: board([], [asked]), onAnswerAsk: (entry: DurableAsk, confirmed?: boolean) => answers.push({ ask: entry.id, confirmed }) });
  const drawn = card(text(render), "q1");
  assert.match(drawn, /dashboard-ask__question">Which scope should the retry cover\?</u, "the question itself still reads on the card");
  assert.match(drawn, /dashboard-ask__legend">Your answer</u);
  assert.match(drawn, /\?disabled=false\s+@click=>Yes</u);
  assert.match(drawn, /\?disabled=false\s+@click=>No</u);
  assert.doesNotMatch(drawn, /Send Answer/u, "yes and no are the whole answer");
  actionAt(render, "@click=", "Yes")(click);
  actionAt(render, "@click=", "No")(click);
  assert.deepEqual(answers, [{ ask: "q1", confirmed: true }, { ask: "q1", confirmed: false }]);
  assert.doesNotMatch(drawn, />Dismiss</u, "a live question is settled by answering it");
});

test("only a card the board raised itself can be dismissed, and a live question cannot", () => {
  for (const [kind, dismissible] of [["question", false], ["secret", false], ["plan", true], ["stalled", true], ["failed", true], ["conflict", true], ["decision", true], ["report", true]] as const) {
    const drawn = card(page({ board: board([], [ask(`k-${kind}`, { kind })]) }), `k-${kind}`);
    assert.equal(/>Dismiss</u.test(drawn), dismissible, `a ${kind} card ${dismissible ? "can" : "cannot"} be dismissed`);
    assert.match(drawn, new RegExp(`data-kind=${kind}>${kind[0]!.toUpperCase()}${kind.slice(1)}<`, "u"), "every kind names itself");
  }
});

test("the page marks the card a link named, and reports the two actions a card takes", () => {
  const asked = ask("a2", { options: [{ id: "left", label: "Left" }, { id: "right", label: "Right" }] });
  const other = ask("a1");
  const markup = page({ board: board([], [other, asked]), focusedAskId: "a2", expandedAskIds: new Set(["a2"]) });
  assert.match(card(markup, "a2"), /class="dashboard-ask dashboard-ask--question dashboard-ask--focused"\s+data-testid="dashboard-ask"\s+data-ask-id=a2 data-kind=question data-focused=true/u);
  assert.match(card(markup, "a1"), /data-focused=false/u);
  assert.match(card(markup, "a2"), /aria-expanded=true/u, "the linked card's context is open");

  const toggled: string[] = [];
  const selected: Array<[string, number, string]> = [];
  const typed: Array<[string, number, string]> = [];
  const render = view({
    board: board([], [asked]),
    askDraftsByAsk: new Map([["a2", [{ selected: ["left"], text: "" }]]]),
    onToggleAskContext: (id) => toggled.push(id),
    onSelectAskOption: (id, index, option) => selected.push([id, index, option]),
    onAskText: (id, index, value) => typed.push([id, index, value]),
  });
  actionAt(render, "@click=", "Context")(click);
  assert.deepEqual(toggled, ["a2"]);
  actionAt(render, "@click=", "Send Answer")(click);
  const option = actions(render, "@change=")[0]!.handler;
  void option(click);
  const field = actions(render, "@input=").at(-1)!.handler;
  void field({ target: { value: "ship it" } } as unknown);
  assert.deepEqual(selected, [["a2", 0, "left"]], "an option names the question it belongs to");
  assert.deepEqual(typed, [["a2", 0, "ship it"]], "and so does a question's own words");
});

test("an answer already recorded but not delivered says so on its card", () => {
  const answered = ask("a1", { state: "answered", answerText: "Behind a flag", deliveryError: "That session is still starting." });
  const drawn = card(page({ board: board([], [answered]) }), "a1");
  assert.match(drawn, /dashboard-ask__error" role="alert">That session is still starting\.</u);
  assert.match(drawn, /Your answer is recorded\. It reached no session yet, so the card stays\./u);
  assert.match(drawn, /dashboard-ask__answered">Answered “Behind a flag” and not delivered yet\./u);
});

test("an ask without questions draws exactly what it draws today: one question, its choices and its words box", () => {
  const asked = ask("a1", {
    question: "Ship the retry loop behind a flag?",
    options: [{ id: "flag", label: "Behind a flag" }, { id: "hold", label: "Hold until Monday" }],
  });
  const drawn = card(page({ board: board([], [asked]) }), "a1");
  // The order the card has always drawn: the question line, the fieldset of radio cards, then the words box.
  const order = ["dashboard-ask__question\">Ship the retry loop behind a flag?", "dashboard-ask__legend\">Your answer", "name=ask-a1-option value=flag", "dashboard-ask__text-label\" id=dashboard-ask-a1-words-0>Or answer in your own words<"]
    .map((marker) => drawn.indexOf(marker));
  assert.deepEqual(order.map((at) => at >= 0), [true, true, true, true], `the card draws every part: ${order.join(", ")}`);
  assert.deepEqual([...order].sort((one, other) => one - other), order, "and in the order it always did");
  assert.doesNotMatch(drawn, /dashboard-ask__question-block/u, "one question is not a block");
  assert.doesNotMatch(drawn, /dashboard-ask__question-header/u, "and it invents no header");
  assert.equal(drawn.match(/dashboard-ask__question">/gu)?.length, 1, "the question is drawn once, not twice");
});

test("a questionnaire card steps through its questions one at a time, as the chat's own card does", () => {
  const asked = ask("q1", {
    question: "Which store should the queue use?",
    options: [{ id: "0", label: "Postgres" }, { id: "1", label: "SQLite" }],
    questions: [
      { header: "Storage", question: "Which store should the queue use?", input: "options", options: [{ id: "0", label: "Postgres" }, { id: "1", label: "SQLite" }] },
      { header: "Naming", question: "What should the queue be called?", input: "options", options: [{ id: "0", label: "Aurora" }, { id: "1", label: "Ledger" }] },
    ],
  });
  const steps: Array<[string, number]> = [];
  const drawnAt = (step: number, overrides: Partial<DashboardProps> = {}) => card(page({
    board: board([], [asked]), askStepByAsk: new Map([["q1", step]]), onAskStep: (id, next) => steps.push([id, next]), ...overrides,
  }), "q1");

  // The first step draws the first question alone: its own header, its own options and its own words box, under the
  // step it is on and one progress segment per question, the one showing marked current.
  const first = drawnAt(0);
  assert.match(first, /dashboard-ask__step-label">STEP 1 OF 2</u);
  assert.match(first, /role="progressbar"/u);
  assert.match(first, /aria-label=Step 1 of 2\s/u);
  assert.match(first, /aria-valuemin="1"/u);
  assert.match(first, /aria-valuemax=2/u);
  assert.match(first, /aria-valuenow=1/u);
  assert.equal(first.match(/dashboard-ask__segment/gu)?.length, 2, "one segment per question");
  assert.equal(first.match(/data-state=current/gu)?.length, 1, "and one of them is the question showing");
  assert.equal(first.match(/data-state=todo/gu)?.length, 1, "the one still to come is marked todo");
  assert.match(first, /dashboard-ask__question-header">Storage</u);
  assert.match(first, /dashboard-ask__question">Which store should the queue use\?</u);
  assert.match(first, /dashboard-option__label">SQLite</u);
  assert.match(first, /<input type=radio name=ask-q1-option-0 value=0/u);
  assert.doesNotMatch(first, /Naming/u, "the question still to come is not drawn on this step");
  assert.doesNotMatch(first, /Aurora|Ledger/u, "nor are its options");
  assert.equal(first.match(/dashboard-ask__question-block/gu)?.length, 1, "one question's block at a time");
  assert.match(first, /Or answer in your own words/u);
  assert.doesNotMatch(first, />Back<\//u, "the first question has nothing to go back to");
  assert.match(first, />Next <span class="dashboard-ask__arrow" aria-hidden="true">→<\/span>/u, "Next moves on");
  assert.doesNotMatch(first, /Send Answer/u, "the card sends from its last question, not from this one");
  // Next never waits for an answer: the operator can step past a blank question and come back to it.
  actionAt(view({
    board: board([], [asked]), askStepByAsk: new Map([["q1", 0]]), onAskStep: (id, next) => steps.push([id, next]),
  }), "@click=", "Next →")(click);
  assert.deepEqual(steps, [["q1", 1]], "Next names the card and the step after the one it shows");

  // The second step draws the second question alone, under Back and the one Send Answer the card sends every answer by.
  const second = drawnAt(1);
  assert.match(second, /dashboard-ask__step-label">STEP 2 OF 2</u);
  assert.match(second, /aria-label=Step 2 of 2\s/u);
  assert.match(second, /aria-valuenow=2/u);
  assert.equal(second.match(/data-state=done/gu)?.length, 1, "the question behind it is marked done");
  assert.equal(second.match(/data-state=current/gu)?.length, 1);
  assert.match(second, /dashboard-ask__question-header">Naming</u);
  assert.match(second, /dashboard-option__label">Ledger</u);
  assert.doesNotMatch(second, /Storage/u, "and the question before it is gone");
  assert.doesNotMatch(second, /SQLite/u);
  assert.match(second, />Back<\//u);
  assert.doesNotMatch(second, /dashboard-ask__next/u, "the last question has nothing after it");
  assert.match(second, /dashboard-ask__send" type="button" \?disabled=true/u, "nothing to send until a question is answered");
  actionAt(view({
    board: board([], [asked]), askStepByAsk: new Map([["q1", 1]]), onAskStep: (id, next) => steps.push([id, next]),
  }), "@click=", "Back")(click);
  assert.deepEqual(steps.at(-1), ["q1", 0], "Back returns to the question before it");

  // Every answer the operator gave stays on the card whichever question it was given on: one step's answer turns the one
  // Send Answer on for the whole card.
  const partly = drawnAt(1, { askDraftsByAsk: new Map([["q1", [{ selected: ["1"], text: "" }, { selected: [], text: "" }]]]) });
  assert.match(partly, /dashboard-ask__send" type="button" \?disabled=false/u,
    "Send Answer turns on with any question answered, so pressing it can name the one still missing");
  assert.doesNotMatch(partly, /dashboard-option--selected/u, "and only the question showing draws what was picked on it");

  // A question that takes several still draws checks, on its own step.
  const multi = card(page({
    board: board([], [ask("m1", { questions: [
      { header: "Changes", question: "Which changes ship?", input: "options", multiSelect: true, options: [{ id: "0", label: "Retry" }, { id: "1", label: "Metrics" }] },
      { header: "Docs", question: "Which docs?", input: "text", options: [] },
    ] })]),
    askDraftsByAsk: new Map([["m1", [{ selected: ["0", "1"], text: "" }, { selected: [], text: "" }]]]),
  }), "m1");
  assert.match(multi, /<input type=checkbox name=ask-m1-option-0 value=0[^>]*.checked=true/u, "a question that takes several draws checks");
  assert.equal(multi.match(/\.checked=true/gu)?.length, 2, "and every chosen one is checked");
});

test("a card with one question draws no step label, no progress bar and no Back or Next", () => {
  for (const asked of [
    ask("one", { question: "Ship the retry loop behind a flag?", options: [{ id: "flag", label: "Behind a flag" }] }),
    ask("many", { questions: [{ header: "Scope", question: "Which scope?", input: "options", options: [{ id: "0", label: "One lane" }] }] }),
  ]) {
    const drawn = card(page({ board: board([], [asked]), askStepByAsk: new Map([[asked.id, 3]]) }), asked.id);
    assert.doesNotMatch(drawn, /dashboard-ask__step-label/u, "a single question is never on a step");
    assert.doesNotMatch(drawn, /role="progressbar"/u);
    assert.doesNotMatch(drawn, /dashboard-ask__segment/u);
    assert.doesNotMatch(drawn, />Back<\//u);
    assert.doesNotMatch(drawn, /dashboard-ask__next/u);
    assert.match(drawn, /dashboard-ask__send/u, "and its one question carries the send");
  }
});

test("a question still holding the card back says which one it is, in the card's own error slot", () => {
  const asked = ask("q1", {
    questions: [
      { header: "Storage", question: "Which store?", input: "options", options: [{ id: "0", label: "Postgres" }] },
      { header: "Naming", question: "What should it be called?", input: "text", options: [] },
    ],
  });
  const drawn = card(page({ board: board([], [asked]), askErrorByAsk: new Map([["q1", "Answer “Naming”, or cancel."]]) }), "q1");
  assert.match(drawn, /dashboard-ask__error" role="alert">Answer “Naming”, or cancel\.</u);
  const failed = ask("q2", { options: [{ id: "go", label: "Go" }], state: "answered", deliveryError: "That session is still starting." });
  const both = card(page({
    board: board([], [failed]),
    askErrorByAsk: new Map([["q2", "Answer “Naming”, or cancel."]]),
  }), "q2");
  assert.match(both, /dashboard-ask__error" role="alert">Answer “Naming”, or cancel\.</u);
  assert.match(both, /dashboard-ask__error" role="alert">That session is still starting\.</u, "the gateway's own reason still draws");
});

test("a card being answered disables its own controls and says what it is doing", () => {
  const asked = ask("a1", { options: [{ id: "flag", label: "Behind a flag" }] });
  const markup = page({ board: board([], [asked]), busyAskIds: new Set(["a1"]), askDraftsByAsk: new Map([["a1", [{ selected: ["flag"], text: "" }]]]) });
  const drawn = card(markup, "a1");
  assert.match(drawn, /\?disabled=true\s+@click=>Sending…</u);
  assert.match(drawn, /<input type=radio name=ask-a1-option value=flag[^>]*\?disabled=true/u, "the choices wait too");
  assert.match(drawn, />Open session</u, "the way into the session stays open");
});

test("an In flight row adds what the board knows: the state, the revisions owed and the supervisor's budget", () => {
  const groups = listed(
    session("runner", { status: "running" }),
    session("planner", { status: "running" }),
    session("merged", { status: "idle", unread: true }),
  );
  const rows = [
    row("runner", { state: "executing", contractRev: 5, appliedRev: 3, supervisorAttempts: 2, supervisorBudget: 4, autoAnsweredCount: 3, dependsOn: ["planner"] }),
    row("planner", { state: "planning" }),
    row("merged", { state: "merged", prLabel: "#12 merged", prUrl: "https://github.com/o/r/pull/12" }),
  ];
  const markup = page({ groups, board: board(rows) });
  const runner = lane(markup, "flight");
  assert.match(runner, /dashboard-chip--state" data-tone=executing[^>]*>Executing</u);
  assert.match(runner, /dashboard-chip--pending" data-tone=pending[^>]*>Δ2 pending</u,
    "the revisions the contract moved past what the session applied");
  assert.match(runner, /dashboard-chip--supervisor[^>]*>auto 2\/4</u);
  assert.match(runner, /dashboard-chip--auto[^>]*>auto-answered 3</u);
  assert.match(runner, /dashboard-chip--depends[^>]*>after Session planner</u, "what it waits on is named");
  assert.match(runner, /dashboard-chip--state" data-tone=planning[^>]*>Planning</u);
  assert.doesNotMatch(lane(markup, "ready"), /dashboard-chip--state|Δ\d|auto /u, "a parked row carries no work state");
});

test("a card speaks for its session, so the same decision is not drawn twice", () => {
  const groups = listed(session("runner", { status: "waiting", question: { id: "q1", method: "select", title: "Pick a lane" } }));
  const markup = page({ groups, board: board([row("runner")], [ask("q1", { kind: "question" })]) });
  assert.deepEqual(cardIds(markup), ["q1"]);
  assert.deepEqual(rowIds(workArea(markup)), [], "the card holds the decision, and the session behind it is not a second row");
  assert.deepEqual(laneKeys(markup), ["needs-you"], "and a lane with no session of its own is not drawn");
  assert.match(markup, /dashboard-stat__count"><hui-count [^>]*>1<\/hui-count>/u, "the strip still counts it");
});

test("a stopped session no card speaks for keeps its Resume and its title's link, and only a card's own question answers in place", () => {
  const groups = listed(
    session("failed", { status: "idle", runFailed: true, failure: "The provider answered 401." }),
    session("crashed", { status: "error", failure: "The runtime exited." }),
    session("waiting", { status: "waiting", question: { id: "q", method: "select", title: "Which branch?", options: ["main", "next"] } }),
    session("typed", { status: "waiting", question: { id: "q2", method: "input", title: "Which tag?" } }),
  );
  const resumed: string[] = [];
  const render = view({ groups, onResume: (target) => resumed.push(target.id), expandedLists: new Set(["needs-you"]) });
  const markup = text(render);
  const laneMarkup = lane(markup, "needs-you");
  assert.match(laneMarkup, /dashboard-row__failure">The provider answered 401\./u);
  actionAt(render, "@click=", "Resume")(click);
  assert.deepEqual(resumed, ["failed"], "a failed turn continues where it stopped");
  const crashedRow = laneMarkup.slice(laneMarkup.indexOf("data-session-id=crashed"));
  assert.match(crashedRow, /dashboard-row__failure">The runtime exited\./u);
  assert.doesNotMatch(crashedRow.slice(0, crashedRow.indexOf("</li>")), /Resume/u, "a dead runtime cannot continue");
  assert.doesNotMatch(crashedRow.slice(0, crashedRow.indexOf("</li>")), />Open|dashboard-action--link/u,
    "the row offers no Open: its title is the session's one way in");
  assert.match(crashedRow, /class=dashboard-row__title href=\/sessions\/crashed[^>]*><span class="dashboard-row__title-text">Session crashed<\/span>/u,
    "the title links into the session, where the operator retries it");

  const waitingRow = laneMarkup.slice(laneMarkup.indexOf("data-session-id=waiting"));
  assert.deepEqual([...waitingRow.matchAll(/dashboard-action" type="button" \?disabled=false\s+@click=>([^<]+)</gu)].map((match) => match[1]), ["main", "next"],
    "a question the board has not seen yet still answers from its row");
  assert.match(laneMarkup.slice(laneMarkup.indexOf("data-session-id=typed")), /Open to answer/u, "a typed answer opens the session");
});

test("the stat strip, the count line and the filters narrow together, and a decision counts beside the sessions", () => {
  const patches: Partial<SessionFilters>[] = [];
  const groups: SessionGroup[] = [
    { label: "HUI", sessions: [
      session("run", { group: "HUI", status: "running" }),
      session("ask", { group: "HUI", status: "waiting", worker: { id: "w1", name: "Workspace One" } }),
    ] },
    { label: "Other", sessions: [session("parked", { group: "Other", status: "idle" })] },
  ];
  const asked = ask("plan", { group: "Other", title: "Approve the release" });
  const render = view({ groups, board: board([], [asked]), onFilters: (patch) => patches.push(patch) });
  const markup = text(render);
  assert.match(markup, /<input type="search" aria-label="Search sessions" placeholder="Search title, project or decision"/u);
  assert.match(markup, /dashboard-count__matched" aria-hidden="true"><hui-count [^>]*>3<\/hui-count> of <hui-count [^>]*>3<\/hui-count> sessions<\/strong>\s*<span class="sr-only">3 of 3 sessions<\/span>\s*<span class="dashboard-count__asks">· 1 decision</u);
  const drawn = pickers(render);
  assert.deepEqual(drawn.map((picker) => [picker.label, picker.value]), [["Group", "all"], ["Status", "all"], ["Worker", "all"]]);
  assert.deepEqual(drawn[0]!.options.map(({ value, label }) => ({ value, label })), [
    { value: "all", label: "All groups" },
    { value: "filter:HUI", label: "HUI (2)" },
    { value: "filter:Other", label: "OTHER (2)" },
  ], "a group choice counts the decisions its group holds too");

  drawn[0]!.onChange("filter:Other");
  drawn[1]!.onChange("all");
  assert.deepEqual(patches, [{ group: "Other" }, { status: "" }], "the sentinel filters nothing");

  const byGroup = page({ groups, board: board([], [asked]), filters: { ...EMPTY_FILTERS, group: "Other" } });
  assert.deepEqual(cardIds(byGroup), ["plan"], "a decision narrows by its group");
  assert.deepEqual(rowIds(byGroup), ["parked"]);
  const byQuery = page({ groups, board: board([], [asked]), filters: { ...EMPTY_FILTERS, query: "approve" } });
  assert.deepEqual(cardIds(byQuery), ["plan"], "and by its own words");
  assert.deepEqual(rowIds(byQuery), []);
  const byStatus = page({ groups, board: board([], [asked]), filters: { ...EMPTY_FILTERS, status: "running" } });
  assert.deepEqual(cardIds(byStatus), [], "a decision carries no status, so a status filter leaves it out");
  assert.deepEqual(rowIds(byStatus), ["run"]);
  assert.deepEqual([...byStatus.matchAll(/data-lane=([\w-]+)>\s*<strong class="dashboard-stat__count"><hui-count [^>]*>(\d+)<\/hui-count>/gu)].map((match) => match[2]), ["0", "1", "0"]);
});

test("a group name too long for its choice is shortened there so the count stays readable", () => {
  const patches: Partial<SessionFilters>[] = [];
  const group = "Atlas persistence and replication working group of reviewers";
  const [picker] = pickers(view({ groups: listed(session("long", { group, status: "running" })), onFilters: (patch) => patches.push(patch) }));
  assert.deepEqual(picker!.options.map(({ value, label }) => ({ value, label })), [
    { value: "all", label: "All groups" },
    { value: `filter:${group}`, label: "ATLAS PERSISTENCE AND R… (1)" },
  ], "the choice shows the shortened name with its count, and the sentinel keeps its whole label");
  const choice = picker!.options.find((option) => option.value !== "all")!;
  const shown = choice.label.slice(0, choice.label.lastIndexOf(" ("));
  assert.equal(shown.length, 24, "the name a choice shows is at most 24 characters long");
  assert.ok(shown.endsWith("…"), "ending in an ellipsis in place of the rest");
  picker!.onChange(choice.value);
  assert.deepEqual(patches, [{ group }], "picking the shortened choice still filters by the whole name");
});

test("a group literally named all is a choice of its own, not the sentinel", () => {
  const patches: Partial<SessionFilters>[] = [];
  const groups: SessionGroup[] = [
    { label: "all", sessions: [session("named-all", { group: "all", status: "running" })] },
    { label: "Other", sessions: [session("other", { group: "Other", status: "idle" })] },
  ];
  const [group] = pickers(view({ groups, onFilters: (patch) => patches.push(patch) }));
  assert.deepEqual(group!.options.map(({ value, label }) => ({ value, label })), [
    { value: "all", label: "All groups" },
    { value: "filter:all", label: "ALL (1)" },
    { value: "filter:Other", label: "OTHER (1)" },
  ], "the sentinel and the group named all are two different choices");
  group!.onChange("filter:all");
  group!.onChange("all");
  assert.deepEqual(patches, [{ group: "all" }, { group: "" }], "picking the group named all sets it, and only the sentinel clears");
  assert.equal(pickers(view({ groups, filters: { ...EMPTY_FILTERS, group: "all" } }))[0]!.value, "filter:all");
});

test("Clear shows only while a filter is set, and empties all of them", () => {
  const groups = listed(session("run", { status: "running" }));
  assert.doesNotMatch(page({ groups }), />Clear</u, "nothing to clear without a filter");
  const cleared: number[] = [];
  const render = view({ groups, filters: { ...EMPTY_FILTERS, group: "HUI", query: " hid " }, onClearFilters: () => cleared.push(1) });
  assert.match(workArea(text(render)), />Clear</u);
  actionAt(render, "@click=", "Clear")(click);
  assert.deepEqual(cleared, [1]);
  const patched: Partial<SessionFilters>[] = [];
  actionAt(view({ groups, onFilters: (patch) => patched.push(patch) }), "@input=", "")({ target: { value: "parser" } } as unknown);
  assert.deepEqual(patched, [{ query: "parser" }], "the search field patches the query");
});

test("nothing matched reads one empty state that clears the filters", () => {
  const groups = listed(session("run", { status: "running" }));
  const cleared: number[] = [];
  const render = view({ groups, filters: { ...EMPTY_FILTERS, status: "waiting" }, onClearFilters: () => cleared.push(1) });
  const markup = text(render);
  assert.deepEqual(laneKeys(markup), []);
  assert.match(markup, /data-testid="dashboard-empty"[\s\S]*No sessions match these filters\./u);
  actionAt(render, "@click=", "Clear filters")(click);
  assert.deepEqual(cleared, [1]);
  assert.match(page({ groups: [] }), /No sessions yet\./u);
  assert.match(page({ sessionsLoading: true }), /Reading sessions…/u, "the first read says it is reading");
  assert.match(page({ sessionsError: "the registry answered 500" }), /role="alert">the registry answered 500/u);
  assert.match(page({ boardError: "the board answered 500" }), /data-testid="dashboard-board-error">Could not read the status board: the board answered 500/u);
  assert.match(page({ board: board([], [ask("a1")]), sessionsLoading: false }), /data-testid="dashboard-ask"/u, "a decision draws without a single session");
  assert.doesNotMatch(page({ board: board([], [ask("a1")]) }), /No sessions in flight/u, "and the page does not claim it is empty");
});

test("each lane shows three rows and opens on its own Show all button", () => {
  const many = (prefix: string, status: SessionView["status"], count: number) =>
    Array.from({ length: count }, (_, index) => session(`${prefix}${index}`, { status, updatedAt: `2026-10-23T11:5${9 - index}:00Z` }));
  const groups = listed(...many("r", "running", 5), ...many("p", "idle", 4));
  const collapsed = page({ groups });
  assert.deepEqual(rowIds(lane(collapsed, "flight")), ["r0", "r1", "r2"], "a lane draws three rows");
  assert.match(lane(collapsed, "flight"), /<button class="dashboard-more" type="button" aria-controls=dashboard-list-flight aria-expanded=false/u);
  assert.match(lane(collapsed, "flight"), />Show all 5</u);
  assert.match(lane(collapsed, "ready"), />Show all 4</u);
  const toggled: string[] = [];
  const render = view({ groups, onToggleList: (key) => toggled.push(key) });
  actionAt(render, "@click=", "Show all 5")(click);
  assert.deepEqual(toggled, ["flight"]);
  const expanded = page({ groups, expandedLists: new Set(["flight"]) });
  assert.deepEqual(rowIds(lane(expanded, "flight")), ["r0", "r1", "r2", "r3", "r4"]);
  assert.match(lane(expanded, "flight"), />Show fewer</u);
  assert.match(lane(expanded, "ready"), /aria-expanded=false/u, "opening one lane leaves the others folded");
});

test("a folded row builds no status panel, and its toggle reports the session it belongs to", () => {
  const groups = listed(session("runner", { status: "running" }));
  const markup = page({ groups });
  assert.doesNotMatch(markup, /data-testid="dashboard-detail"/u, "a folded row builds none of its panel");
  assert.match(markup, /dashboard-row__toggle" type="button" aria-expanded=false aria-controls= aria-label=Status of Session runner/u,
    "the row says what its toggle is, and that it is folded");
  assert.doesNotMatch(markup, /aria-controls=dashboard-detail/u, "a folded toggle names no panel it has not built");
  const toggled: string[] = [];
  const render = view({ groups, onToggleRow: (id) => toggled.push(id) });
  classAction(render, "dashboard-row__toggle")(click);
  assert.deepEqual(toggled, ["runner"], "the toggle reports its own row's session");
});

test("an open row says what the session is, its plan, its goal, its helpers and why it stopped", () => {
  const goal = {
    objective: "Cut the p95 to 200ms", status: "active" as const, createdAt: "2026-10-23T09:00:00Z", updatedAt: "2026-10-23T11:00:00Z",
    continuations: 2, metric: { label: "p95", unit: "ms", direction: "lower" as const },
    attempts: [
      { n: 1, hypothesis: "Cache the read", value: 300, decision: "baseline" as const, at: "2026-10-23T10:00:00Z" },
      { n: 2, hypothesis: "Batch the writes", value: 240, decision: "kept" as const, at: "2026-10-23T11:00:00Z" },
    ],
  };
  const helpers = [
    ...Array.from({ length: 6 }, (_, index) => session(`helper-${index + 1}`, {
      parentId: "runner", title: `Helper ${index + 1}`, status: "idle",
    })),
    session("helper-7", { parentId: "runner", title: "Helper 7", status: "running" }),
    // Archived children are the ones the row's own chip leaves out, so the panel leaves them out too.
    session("helper-old", { parentId: "runner", title: "Archived helper", status: "running", archived: true }),
  ];
  const groups = listed(session("runner", {
    status: "running", group: "hui", model: "sonnet", thinking: "high",
    worker: { id: "w1", name: "Workspace One" }, displayCwd: "~/work/hui", createdAt: "2026-10-23T10:00:00Z",
    goal,
    progress: { markdown: "# Plan", steps: [
      { step: "Read the code", status: "completed" },
      { step: "Write the loop", status: "in_progress" },
      { step: "Ship it", status: "pending" },
    ] },
  }), ...helpers);
  const rows = [
    row("runner", {
      contractRev: 3, appliedRev: 1, planSummary: "Split the retry loop", branch: "feat/retry", dependsOn: ["planner"],
      files: ["src/a.ts", "src/b.ts"], supervisorAttempts: 1, supervisorBudget: 4, autoAnsweredCount: 2,
      lastSupervisorNote: "Held back one run.", paused: true,
    }),
    row("planner"),
  ];
  const markup = page({ groups, board: board(rows), expandedRows: new Set(["runner"]) });
  assert.equal(markup.match(/data-testid="dashboard-detail"/gu)?.length, 1, "only the open row builds a panel");
  assert.match(markup, /dashboard-row__toggle" type="button" aria-expanded=true aria-controls=dashboard-detail-runner/u);
  assert.match(markup, /data-testid="dashboard-detail" role="group" aria-label=Status of Session runner/u,
    "the panel is a named group, so the name it carries is exposed");
  const detail = detailOf(markup);

  // What the session is: one line, the pill's own word and where it is at — never a dump of the row's raw fields.
  assert.match(detail, /dashboard-detail__state">Running · Workspace One</u,
    "the status line reads the status and the machine it runs on, dotted like the page's other lines");
  for (const gone of ["Status", "Stage", "Group", "Machine", "Model", "Folder", "Created", "Last change", "State", "Branch", "Files", "Supervisor", "Paused"]) {
    assert.doesNotMatch(detail, new RegExp(`<dt>${gone}</dt>`, "u"), `the panel draws no ${gone} fact any more`);
  }
  assert.doesNotMatch(detail, /dashboard-detail__facts|dashboard-detail__board/u, "neither the facts list nor the board block is drawn");

  // How far the plan got: the chat's own Task progress card, one marked line per step and the step in hand named.
  assert.match(detail, /dashboard-detail__heading">Plan<\/h4>/u);
  assert.match(detail, /dashboard-detail__note">1 of 3 steps</u);
  for (const [status, step] of [["completed", "Read the code"], ["in_progress", "Write the loop"], ["pending", "Ship it"]] as const) {
    // The text renderer leaves an attribute whose value is `nothing` empty; the DOM drops it, so only the step in hand carries a value.
    const current = status === "in_progress" ? "step" : "";
    assert.match(detail, new RegExp(`<li class="dashboard-detail__step" data-status=${status} aria-current=${current}>\\s*<span class="dashboard-detail__mark" aria-hidden="true"><svg[^]*?<\\/span><span>${step}<\\/span>`, "u"),
      `a ${status} step carries its own mark`);
  }
  assert.match(detail, /<li class="dashboard-detail__step" data-status=in_progress aria-current=step>/u, "the step in hand is the one marked current");
  assert.equal(detail.match(/aria-current=step/gu)?.length, 1, "and only one step is in hand");

  // The goal, and the run the best one is measured against.
  assert.match(detail, /dashboard-detail__heading">Goal<\/h4>/u);
  assert.match(detail, /dashboard-detail__value">Cut the p95 to 200ms</u);
  assert.match(detail, /dashboard-detail__note">Pursuing goal · 2 automatic turns</u, "the goal reads in the chat's own words");
  assert.match(detail, /data-testid="dashboard-detail-metric"><span class="dashboard-detail__metric-label">p95<\/span> 300ms <span aria-hidden="true">→<\/span> 240ms <span class="dashboard-detail__change">−20\.0%<\/span>/u,
    "the metric line reads its baseline, its best run and the change between them");
  assert.ok(detail.indexOf('dashboard-detail__heading">Plan') < detail.indexOf('dashboard-detail__heading">Goal'),
    "the plan leads the goal, as the chat's own Run status does");

  // The helpers working for it, six of them and the rest counted, the running one first and no archived one at all.
  assert.match(detail, /dashboard-detail__heading">Helpers<\/h4>/u);
  assert.match(detail, /data-testid="dashboard-row-child">\s*<a class=dashboard-detail__child href=\/sessions\/helper-7[^>]*><span class="dashboard-detail__child-title">Helper 7<\/span><span class="dashboard-detail__child-status">Running<\/span><\/a>/u,
    "a child links into its own session with what it is doing, and the running one leads the list");
  assert.equal(detail.match(/data-testid="dashboard-row-child"/gu)?.length, 6, "six helpers are listed");
  assert.match(detail, /\+1 more</u, "and the rest are counted");
  assert.doesNotMatch(detail, /Archived helper/u, "an archived child is not listed, because the row's chip does not count it");

  // A card with no steps reads its first line of notes, and a part the session has nothing for is left out.
  const noted = detailOf(page({ groups: listed(session("noted", { status: "running", progress: { markdown: "Investigate the retry\nsecond line", steps: [] } })),
    expandedRows: new Set(["noted"]) }));
  assert.match(noted, /dashboard-detail__value">Investigate the retry</u);
  assert.doesNotMatch(noted, /dashboard-detail__heading">Goal|dashboard-detail__heading">Helpers|dashboard-detail__heading">Why it stopped/u,
    "a session with no goal, helper or stop draws none of them");

  // A session with no progress card reads the plan the status board holds, with the state it records beside it.
  const planned = detailOf(page({
    groups: listed(session("planned", { status: "running" })),
    board: board([row("planned", { state: "planning", planSummary: "Split the retry loop" })]),
    expandedRows: new Set(["planned"]),
  }));
  assert.match(planned, /dashboard-detail__heading">Plan<\/h4>/u, "a board-only plan keeps the Plan heading");
  assert.match(planned, /dashboard-detail__value">Split the retry loop</u, "the plan summary the board holds is drawn as the plan");
  assert.match(planned, /dashboard-detail__note">Planning</u, "with the state the board records beside it");
  assert.doesNotMatch(planned, /dashboard-detail__board|<dt>State<\/dt>/u, "and no other board field is dumped beside it");

  const failed = detailOf(page({ groups: listed(session("failed", { status: "idle", runFailed: true })), expandedRows: new Set(["failed"]) }));
  assert.match(failed, /dashboard-detail__state">Idle <span class="dashboard-detail__flag">· Last run failed<\/span>/u,
    "an idle session whose last run failed says so on its status line");
  assert.match(failed, /dashboard-detail__failure">The last run failed\.</u, "a failed turn with nothing on record still says why it stopped");
  const crashed = detailOf(page({ groups: listed(session("crashed", { status: "error", failure: "The runtime exited." })), expandedRows: new Set(["crashed"]) }));
  assert.match(crashed, /dashboard-detail__heading">Why it stopped<\/h4>/u);
  assert.match(crashed, /dashboard-detail__failure">The runtime exited\.</u, "the run's own words are kept verbatim when it left them");
  // An error with nothing on record — a cold session after a gateway restart — reads what its row reads, never less.
  const cold = detailOf(page({ groups: listed(session("cold", { status: "error" })), expandedRows: new Set(["cold"]) }));
  assert.match(cold, /dashboard-detail__heading">Why it stopped<\/h4>/u);
  assert.match(cold, /dashboard-detail__failure">The last run failed\.</u);
  const lost = detailOf(page({ groups: listed(session("lost", { status: "disconnected" })), expandedRows: new Set(["lost"]) }));
  assert.match(lost, /dashboard-detail__failure">Disconnected</u);
});

test("a Ready & Parked row archives from one icon button, and its title is the only way into the session", () => {
  const groups = listed(session("parked", { status: "idle", title: "Parked work" }));
  const archived: string[] = [];
  const render = view({ groups, onArchiveSession: (target) => archived.push(target.id) });
  const ready = lane(text(render), "ready");
  assert.doesNotMatch(ready, /dashboard-row__actions/u, "the lane draws no actions row at all");
  assert.doesNotMatch(ready, />Open<|dashboard-action--link/u, "and no Open beside the title");
  assert.match(ready, /<button class="dashboard-row__archive" type="button" aria-label=Archive Parked work data-hui-tooltip=Archive Parked work @click=>/u,
    "the head carries one icon button, named and tooltipped in HUI's own tooltip");
  assert.match(ready, /<div class="dashboard-row__tools">\s*<button class="dashboard-row__archive"[^]*?<\/button>\s*<button class="dashboard-row__toggle"/u,
    "the archive button and the toggle share the head's tools, the archive first");
  assert.ok(ready.includes(text(icons.archive)), "the button carries HUI's own archive glyph");
  assert.ok(!ready.includes(text(icons.box)), "and not the package glyph it used to carry");
  assert.match(ready, /class=dashboard-row__title href=\/sessions\/parked[^>]*><span class="dashboard-row__title-text">Parked work<\/span>/u, "the title still opens the session");
  classAction(render, "dashboard-row__archive")(click);
  assert.deepEqual(archived, ["parked"], "the button reports the session it archives");
  assert.doesNotMatch(lane(text(view({ groups, busy: new Set(["parked"]), onArchiveSession: () => {} })), "ready"), /\?disabled=true/u,
    "a second press asks for the same flag, so no work in flight ever disables it");
  assert.doesNotMatch(lane(page({ groups }), "ready"), /dashboard-row__archive/u, "a page that cannot archive draws no button");
});

test("the archived footer recovers from a button the size of the page's other actions", () => {
  const groups = listed(session("old", { status: "idle", archived: true }));
  const opened: number[] = [];
  const render = view({ groups, onOpenArchived: () => opened.push(1) });
  const markup = workArea(text(render));
  assert.match(markup, /data-testid="dashboard-archived"[\s\S]*1 archived session kept on disk\./u);
  assert.match(markup, /<button class="btn btn--sm" type="button" @click=>Recover in Sessions<\/button>/u,
    "the footer's one action is a button of the page's own size, not a link");
  assert.doesNotMatch(markup, /dashboard-action--link/u, "no standalone link-shaped action is left on the page");
  actionAt(render, "@click=", "Recover in Sessions")(click);
  assert.deepEqual(opened, [1]);
});

test("an answer or a resume in flight disables its buttons and says what it is doing", () => {
  const groups = listed(
    session("ask", { status: "waiting", question: { id: "q", method: "confirm", title: "Continue?" } }),
    session("failed", { status: "idle", runFailed: true }),
  );
  const markup = page({ groups, busy: new Set(["ask", "failed"]) });
  const needsYou = lane(markup, "needs-you");
  assert.equal(needsYou.match(/\?disabled=true\s+@click=>Answering…</gu)?.length, 2, "both answers are inert");
  assert.match(needsYou, /\?disabled=true\s+@click=>Resuming…</u);
  assert.doesNotMatch(needsYou, />Open|dashboard-action--link/u, "no row in Needs you draws a link out of its actions");
  assert.match(lane(page({ groups }), "needs-you"), /\?disabled=false @click=>Resume</u);
});

test("the page draws no native title tooltip, keeping its detail in HUI's own tooltip", () => {
  const title = "A".repeat(120);
  const worker = "workspace-with-a-long-name";
  const groups = listed(session("long", { status: "running", title, worker: { id: "w", name: worker },
    pullRequests: [{ repository: "o/r", number: 12, url: "https://github.com/o/r/pull/12", state: "open" }] }));
  const render = view({ groups, board: board([row("long")], [ask("a1", { options: [{ id: "go", label: "Go" }] })]), metrics: metrics() });
  const markup = text(render) + hostPage({ groups, metrics: metrics() });
  assert.doesNotMatch(markup, /\stitle=/u, "no element the page serializes falls back to the browser's own tooltip");
  assert.deepEqual(pickers(render).map((picker) => picker.showOptionTooltips), [false, false, false],
    "each filter picker keeps its option values out of a native title, where the serialized markup cannot show it");
  assert.match(workArea(markup), new RegExp(`dashboard-row__title-text">${title}<`, "u"), "a long title keeps its two lines");
  assert.match(workArea(markup), new RegExp(`dashboard-chip--worker[^>]*data-hui-tooltip=${worker}>${worker}<`, "u"),
    "a worker chip keeps its whole name in HUI's tooltip");
  assert.match(workArea(markup), /data-hui-tooltip=Pull request o\/r#12, open>#12 Open</u, "a pull request keeps its full label");
  assert.match(hostPage({ metrics: metrics() }), /dashboard-metric__path" data-hui-tooltip=\/Users\/me\/\.config\/hui/u, "the disk path keeps its full text");
});

test("the CSS lays the two views out one at a time, keeps the thumbs at 44px and blurs nothing", () => {
  const css = readFileSync(new URL("../styles/dashboard.css", import.meta.url), "utf8");
  const rule = (selector: string) => css.match(new RegExp(`^${selector.replaceAll(".", "\\.")} \\{([^}]*)\\}`, "mu"))?.[1] ?? "";
  assert.match(rule(".dashboard-page"), /font-size: var\(--text-base\)/u, "values, details and cards follow the text scale");
  assert.doesNotMatch(css, /grid-template-columns: minmax\(0, 1\.6fr\)/u, "the work no longer shares its width with the machines");
  assert.match(rule(".dashboard-page__activity"), /container-type: inline-size/u, "the metric cards follow their own view");
  assert.match(css, /\.dashboard-stats \{[^}]*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/u, "three cells carry the three lanes");
  assert.match(rule(".dashboard-tabs"), /display: flex;[^]*overflow-x: auto/u, "the strip scrolls rather than overflow");
  assert.match(rule(".dashboard-filters"), /display: flex;[^]*flex-wrap: wrap/u, "the filter bar wraps instead of overflowing");
  assert.match(rule(".dashboard-row"), /min-width: 0/u);
  assert.match(rule(".dashboard-row__title-text"), /-webkit-line-clamp: 2;[^]*overflow-wrap: anywhere/u, "a title takes two lines and never widens its row");
  assert.match(rule(".dashboard-row__head"), /display: flex;[^]*align-items: center/u,
    "the head centres its line, so the icon controls sit on the title's own line instead of hanging below a one-line title");
  assert.match(rule(".dashboard-row__tools"), /display: flex;[^]*margin-inline-start: auto/u, "the head's tools take the end of the line");
  assert.match(css, /\.dashboard-row__toggle, \.dashboard-row__archive \{[^}]*width: 28px; height: 28px;[^}]*border: 0;[^}]*background: transparent;[^}]*color: var\(--muted\)/u,
    "the toggle and the archive button are small square ghost icon buttons");
  assert.match(css, /\.dashboard-row__toggle svg, \.dashboard-row__archive svg \{ width: 16px; height: 16px; \}/u);
  assert.match(css, /\.dashboard-row__toggle:focus-visible, \.dashboard-row__archive:focus-visible \{ outline: 2px solid var\(--ring\)/u, "both keep the page's focus ring");
  assert.match(css, /@media \(pointer: coarse\) \{ \.dashboard-row__toggle, \.dashboard-row__archive \{ width: 44px; height: 44px; \} \}/u,
    "and grow to the 44px every other coarse rule in HUI uses");
  assert.match(css, /@media \(max-width: 640px\) \{[^]*\.dashboard-row__toggle, \.dashboard-row__archive \{ min-height: 44px; min-width: 44px; \}/u,
    "a phone's row-head controls are thumb-sized");
  assert.match(rule(".dashboard-detail"), /display: grid;[^]*gap: var\(--space-2\);[^]*min-width: 0;[^]*border: 1px solid var\(--border\);[^]*border-radius: var\(--radius-md\);[^]*background: var\(--bg-elevated\)/u,
    "the status panel is a bordered grid that never widens its row");
  assert.match(rule(".dashboard-detail__state"), /color: var\(--text-strong\);[^]*font-weight: 600;[^]*overflow-wrap: anywhere/u,
    "the status line takes the panel's strongest word and still wraps");
  assert.match(rule(".dashboard-detail__steps"), /display: grid;[^]*list-style: none/u);
  assert.match(css, /\.dashboard-detail__step\[aria-current="step"\] \{ color: var\(--text-strong\); font-weight: 600; \}/u,
    "the step in hand reads stronger than a completed one");
  assert.doesNotMatch(css, /\.dashboard-detail__facts|\.dashboard-detail__fact |\.dashboard-detail__note-inline/u,
    "the facts list the panel used to dump is gone");
  assert.match(css, /\.dashboard-detail__step\[data-status="completed"\] \.dashboard-detail__mark \{ color: var\(--ok\); \}/u);
  assert.match(css, /\.dashboard-detail__step\[data-status="in_progress"\] \.dashboard-detail__mark \{ color: var\(--info\); \}/u);
  assert.match(css, /\.dashboard-detail__step\[data-status="in_progress"\] \.dashboard-detail__mark svg circle \{ fill: currentColor; \}/u,
    "the step in hand is a filled dot, so work in hand reads apart from a ring still to do");
  assert.match(css, /\.dashboard-detail__step\[data-status="pending"\] \.dashboard-detail__mark \{ color: var\(--muted\); \}/u);
  assert.match(rule(".dashboard-detail__helpers"), /display: grid;[^]*list-style: none/u);
  assert.match(rule(".dashboard-detail__change"), /color: var\(--muted\)/u, "a measured change is drawn without a verdict on whether it is good");
  assert.match(rule(".dashboard-detail__child"), /flex-wrap: wrap/u, "a helper row wraps too");
  assert.match(rule(".dashboard-ask__question"), /overflow-wrap: anywhere/u);
  assert.match(rule(".dashboard-ask__plan"), /max-height: 40vh;[^]*overflow: auto;[^]*white-space: pre-wrap/u, "a plan scrolls in its own box");
  assert.match(rule(".dashboard-option"), /min-height: 40px/u, "a choice is a target on a desktop too");
  assert.match(css, /@media \(max-width: 640px\) \{[^]*\.dashboard-option \{ min-height: 44px/u, "and a thumb-sized one on a phone");
  assert.match(css, /@media \(max-width: 640px\) \{[^]*\.dashboard-ask__actions \.btn, \.dashboard-ask__confirm \.btn \{ min-height: 44px/u,
    "Send Answer, Yes and No are thumb-sized where the pointer is a finger, at the action row's own specificity");
  assert.match(rule(".dashboard-chip"), /display: inline-block;[^]*text-overflow: ellipsis/u, "a chip can show its ellipsis");
  assert.match(rule(".dashboard-metric__value"), /min-width: 0;[^]*overflow-wrap: anywhere/u, "a value wider than its card wraps instead of overflowing");
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.dashboard-lane\[data-lane="flight"\] \.dashboard-lane__dot \{ animation: none; \} \}/u);
  assert.doesNotMatch(css, /backdrop-filter/u, "no card composites a blur behind it");
});

test("each host metric shows its value, marks one above 85% and says when the host can't report it", () => {
  const markup = hostPage({ metrics: metrics() });
  const cpu = part(markup, "metric-cpu");
  assert.match(cpu, /dashboard-metric__value"><hui-count [^>]*>42%<\/hui-count>/u, "the figure travels to its new value instead of jumping to it");
  assert.match(cpu, /42%/u);
  assert.match(cpu, /Load 2\.00 · 1\.50 · 1\.00 · 10 cores/u);
  assert.match(cpu, /aria-valuenow=42/u);
  assert.doesNotMatch(cpu, /dashboard-metric--high/u);
  const memory = part(markup, "metric-memory");
  assert.match(memory, /dashboard-metric--high/u, "94% memory is marked");
  assert.match(memory, /30\.0 GiB of 32\.0 GiB · swap 0 B/u);
  assert.match(part(markup, "metric-disk"), /40%[\s\S]*\/Users\/me\/\.config\/hui/u);
  assert.match(part(markup, "metric-gpu"), /Not available on this host/u);
  assert.match(part(markup, "metric-network"), /Not available on this host/u);
  assert.match(part(markup, "metric-gateway"), /3%[\s\S]*CPU of one core · 200\.0 MiB resident/u);
  const busy = hostPage({ metrics: metrics({ gpu: { percent: 97 }, network: { rxBytesPerSecond: 2048, txBytesPerSecond: 512 } }) });
  assert.match(part(busy, "metric-gpu"), /dashboard-metric--high[\s\S]*97%/u);
  assert.match(part(busy, "metric-network"), /dashboard-metric__value">↓/u, "two rates in one cell stay one string, never a count");
  assert.match(part(busy, "metric-network"), /↓\u00a02\u00a0KiB\/s ↑\u00a0512\u00a0B\/s/u);
});

test("a metric is marked high only once it reads above 85%", () => {
  const disk = (usedBytes: number) => part(hostPage({ metrics: metrics({ disk: { path: "/", totalBytes: 1000, usedBytes } }) }), "metric-disk");
  assert.doesNotMatch(disk(850), /dashboard-metric--high/u);
  assert.doesNotMatch(disk(851), /dashboard-metric--high/u, "85.1% reads 85%");
  assert.match(disk(856), /dashboard-metric--high[\s\S]*86%/u);
});

test("a long network value wraps between its rates and a long disk path stays on one line inside its card", () => {
  const path = `/Users/me/${"deep/".repeat(30)}hui`;
  const markup = hostPage({ metrics: metrics({
    network: { rxBytesPerSecond: 999.9 * 1024 ** 4, txBytesPerSecond: 1.2 * 1024 ** 3 },
    disk: { path, totalBytes: 2 * 1024 ** 4, usedBytes: 1024 ** 4 },
  }) });
  assert.match(part(markup, "metric-network"), /__value">↓\u00a0999\.9\u00a0TiB\/s ↑\u00a01\.2\u00a0GiB\/s</u, "the only break opportunity is between the two rates");
  assert.match(part(markup, "metric-disk"), new RegExp(`__detail">1\\.0 TiB of 2\\.0 TiB<span class="dashboard-metric__path" data-hui-tooltip=${path}><span dir="ltr">${path}</span>`, "u"),
    "the path has its own line and its full text in HUI's tooltip");
});

test("the activity monitor shows what it read, what it is reading, and why a read failed", () => {
  assert.match(hostPage(), /This gateway[\s\S]*Reading this machine/u);
  assert.match(hostPage({ metricsError: "answered 500" }), /Could not read this machine: answered 500/u);
  const stale = hostPage({ metrics: metrics(), metricsError: "answered 500" });
  assert.match(stale, /The last read of this machine failed: answered 500\. Showing the one before\.[\s\S]*Retry/u);
  assert.match(stale, /data-testid=dashboard-metric-cpu/u);
});

test("every machine the operator shows gets its own cards, and one HUI cannot read says why instead", () => {
  const worker = (id: string, overrides: Partial<WorkerMetrics> = {}): WorkerMetrics => ({ id, name: `Worker ${id}`, state: "connected", metrics: metrics(), ...overrides });
  const markup = hostPage({
    metrics: metrics(),
    workers: [
      worker("a"),
      worker("b", { state: "disconnected", metrics: undefined }),
      worker("c", { state: "connected", metrics: undefined, error: "This worker runs an older HUI release." }),
    ],
    workersError: "gateway unreachable",
    chart: chart({ samples: new Map([["a", [metrics(), metrics({ sampledAt: "2026-10-23T12:00:05Z", cpu: { percent: 55, load: [2, 1.5, 1] } })]]]) }),
  });
  const first = block(markup, "Worker a");
  for (const title of ["CPU", "Memory", "Disk", "GPU", "Network", "Host process"]) assert.match(first, new RegExp(title, "u"));
  assert.doesNotMatch(first, /Gateway process/u, "a worker's card names its own host process");
  assert.match(block(markup, "Worker b"), /not connected to this worker/u);
  assert.match(block(markup, "Worker c"), /runs an older HUI release/u);
  assert.match(markup, /Could not read the workers: gateway unreachable/u);
  const names = (drawn: string) => [...drawn.matchAll(/dashboard-host__name">([^<]+)</gu)].map((match) => match[1]);
  assert.deepEqual(names(hostPage({ metrics: metrics(), workers: [worker("a")] })), ["This gateway", "Worker a"], "this machine comes first");
});

test("the chart draws one line per shown machine, and a hidden one leaves both the chart and the cards", () => {
  const samples = new Map([
    ["gateway", [metrics({ sampledAt: "2026-10-23T11:59:58Z" }), metrics()]],
    ["w", [metrics({ sampledAt: "2026-10-23T11:59:58Z", cpu: { percent: 90, load: [1, 1, 1] } }), metrics({ cpu: { percent: 70, load: [1, 1, 1] } })]],
  ]);
  const workers = [{ id: "w", name: "Worker w", state: "connected" as const, metrics: metrics() }];
  const shown = chartPart(hostPage({ metrics: metrics(), workers, chart: chart({ samples }) }));
  assert.equal(shown.match(/<polyline/gu)?.length, 2, "a line per machine");
  assert.match(shown, /Worker w/u);
  assert.match(shown, /70%/, "the legend carries each machine's latest value");
  assert.match(shown, /aria-label=CPU over the last 5 minutes: This gateway 42%, Worker w 70%\. Arrow keys/u);
  const markup = hostPage({ metrics: metrics(), workers, chart: chart({ samples, hidden: new Set(["w"]) }) });
  assert.equal(chartPart(markup).match(/<polyline/gu)?.length, 1, "the hidden machine is off the chart");
  assert.doesNotMatch(chartPart(markup), /Worker w/u);
  assert.deepEqual([...markup.matchAll(/dashboard-host__name">([^<]+)</gu)].map((match) => match[1]), ["This gateway"], "and its cards are gone too");
  assert.match(hostPage({ metrics: metrics(), chart: chart({ hidden: new Set(["gateway"]) }) }), /Pick a machine to chart\./u);
});

test("a line needs two samples, and the switch says which metric and window it draws", () => {
  const one = new Map([["gateway", [metrics()]]]);
  assert.doesNotMatch(chartPart(hostPage({ metrics: metrics(), chart: chart({ samples: one }) })), /<polyline/u);
  const chartMarkup = chartPart(hostPage({ metrics: metrics(), chart: chart({ metric: "network", window: 15, samples: one }) }));
  assert.match(chartMarkup, /aria-label=Network over the last 15 minutes/u);
  const controls = part(hostPage({ metrics: metrics(), chart: chart({ metric: "network", window: 15 }) }), "activity");
  assert.match(controls, /settings-segmented__btn--active"[^>]*>Network</u, "the metric switch names the metric it draws");
  assert.match(controls, /settings-segmented__btn--active"[^>]*>15m</u, "and the window");
});

test("the reading under the pointer is marked and listed, busiest first, and goes away with the pointer", () => {
  const samples = new Map([
    ["gateway", [metrics({ sampledAt: "2026-10-23T11:58:00Z" }), metrics({ sampledAt: "2026-10-23T11:59:30Z" })]],
    ["w", [metrics({ sampledAt: "2026-10-23T11:58:00Z" }), metrics({ sampledAt: "2026-10-23T11:59:30Z", cpu: { percent: 90, load: [1, 1, 1] } })]],
  ]);
  const workers = [{ id: "w", name: "Worker w", state: "connected" as const, metrics: metrics() }];
  const markup = hostPage({ metrics: metrics(), workers, chart: chart({ samples, hover: Date.parse("2026-10-23T11:59:20Z") }) });
  const tip = markup.slice(markup.indexOf('data-testid="dashboard-chart-tip"'));
  const when = new Date(Date.parse("2026-10-23T11:59:30Z")).toLocaleTimeString();
  assert.match(markup.slice(0, markup.indexOf('data-testid="dashboard-chart-tip"')), /dashboard-chart__crosshair/u, "the crosshair marks the time");
  assert.equal(markup.match(/class="dashboard-chart__dot"/gu)?.length, 2, "a dot per machine at its reading");
  assert.ok(tip.includes(`dashboard-chart__tip-time">${when}<`), "the tooltip names the time under the pointer");
  assert.ok(tip.indexOf("Worker w") < tip.indexOf("This gateway"), "the busiest machine comes first");
  assert.match(tip, /Worker w<strong>90%<\/strong>/u);
  assert.match(tip, /This gateway<strong>42%<\/strong>/u);
  const spoken = markup.slice(markup.indexOf('aria-live="polite"'));
  assert.ok(spoken.startsWith(`aria-live="polite">${when}: Worker w 90%, This gateway 42%`), "and a screen reader hears the same");
  assert.doesNotMatch(hostPage({ metrics: metrics(), workers, chart: chart({ samples, hover: null }) }), /dashboard-chart__crosshair|dashboard-chart-tip/u);
});

/** The chart, its plot and its legend, up to the first machine's cards. */
function chartPart(markup: string): string {
  const start = markup.indexOf('data-testid="dashboard-chart"');
  assert.ok(start >= 0, "chart");
  const next = markup.indexOf('data-testid="dashboard-machine"', start);
  return markup.slice(start, next < 0 ? undefined : next);
}

/** The markup of one `data-testid` element up to the next element with a test id. */
function part(markup: string, id: string): string {
  const start = markup.search(new RegExp(`data-testid="?dashboard-${id}\\b`, "u"));
  assert.ok(start >= 0, id);
  const next = markup.indexOf("data-testid=", start + 1);
  return markup.slice(start, next < 0 ? undefined : next);
}

/** One machine's whole block, found by the name it shows. */
function block(markup: string, name: string): string {
  const start = markup.indexOf(`dashboard-host__name">${name}<`);
  assert.ok(start >= 0, name);
  const from = markup.lastIndexOf('data-testid="dashboard-machine"', start);
  const next = markup.indexOf('data-testid="dashboard-machine"', start);
  return markup.slice(from, next < 0 ? undefined : next);
}

test("a card with nothing but its question says so when its context opens, rather than drawing an empty box", () => {
  const bare = ask("a1");
  assert.match(card(page({ board: board([], [bare]), expandedAskIds: new Set(["a1"]) }), "a1"),
    /dashboard-ask__context-value">Nothing else is recorded on this card yet\.</u,
    "a live question with no progress, request, evidence or plan explains the empty panel");
  const full = ask("a2", { why: "The plan needs a sign-off." });
  assert.doesNotMatch(card(page({ board: board([], [full]), expandedAskIds: new Set(["a2"]) }), "a2"), /Nothing else is recorded/u,
    "a card that has something to say says it instead");
  assert.match(card(page({ board: board([], [full]), expandedAskIds: new Set(["a2"]) }), "a2"), /dashboard-ask__context-value">The plan needs a sign-off\./u);
  assert.doesNotMatch(card(page({ board: board([], [bare]) }), "a1"), /dashboard-ask__context"/u, "a folded card draws no panel at all");
});

test("a delivered card confirms itself where it stands, and folds away", () => {
  const groups = listed(session("runner", { status: "waiting" }));
  const deliverable = ask("a1", { options: [{ id: "right", label: "Retry the checkout" }] });
  const opened = card(page({ groups, board: board([row("runner")], [deliverable]) }), "a1");
  assert.doesNotMatch(opened, /data-resolved=true/u, "a card says whether it is resolving");
  assert.doesNotMatch(opened, /dashboard-ask__resolved/u, "the card waiting for an answer draws its question and its actions");
  assert.match(opened, /dashboard-ask__send/u);

  const resolving = card(page({ groups, board: board([row("runner")], [deliverable]), resolvingAskIds: new Map([["a1", "Answer sent"]]) }), "a1");
  assert.match(resolving, /data-resolved=true/u, "the stylesheet folds the card on this attribute");
  assert.match(resolving, /<p class="dashboard-ask__resolved" role="status">[\s\S]*dashboard-ask__resolved-label">Answer sent</u,
    "one row says the answer was sent");
  assert.match(resolving, /dashboard-chip--kind/u, "the head still names what was decided");
  assert.match(resolving, /dashboard-ask__session/u);
  assert.match(resolving, /dashboard-ask__title">Which scope\?/u);
  assert.doesNotMatch(resolving, /dashboard-option|dashboard-ask__send|dashboard-ask__dismiss|dashboard-ask__actions|dashboard-ask__text|dashboard-ask__context-toggle|<input|<button/u,
    "nothing is left on it to answer, dismiss, type into or open with a keyboard");
  assert.doesNotMatch(resolving, /dashboard-ask__question/u, "the question itself has gone with them");
});

test("a resolving card folds from the height it was read at, and nothing at all when motion is reduced", () => {
  const css = readFileSync(new URL("../styles/dashboard.css", import.meta.url), "utf8");
  assert.match(css, /\.dashboard-ask\[data-resolved="true"\] \{[^}]*max-height: var\(--dashboard-ask-height, 36rem\);[^}]*overflow: hidden;[^}]*animation: dashboard-ask-fold var\(--duration-slow, 300ms\) var\(--ease-out, cubic-bezier\(0\.16, 1, 0\.3, 1\)\) both;/su,
    "the fold runs from the measured height, over the shared tokens");
  assert.match(css, /@keyframes dashboard-ask-fold \{[\s\S]*?100% \{ height: 0; max-height: 0; padding-block: 0; border-width: 0; opacity: 0; transform: translateY\(-6px\); \}/u,
    "and closes to nothing, its padding and border with it, fading as it lifts");
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.dashboard-ask\[data-resolved="true"\] \{ height: auto; max-height: none; animation: none; \} \}/u);
  assert.match(css, /\.dashboard-ask__resolved \{ display: flex;[^}]*min-width: 0/u, "the confirmed row fits a phone's card");
  // The card measures itself as the press on it lands, while it still holds what the fold takes away.
  const source = readFileSync(new URL("./dashboard.ts", import.meta.url), "utf8");
  assert.match(source, /@click=\$\{measureAskCard\}/u);
  assert.match(source, /card\.style\.setProperty\("--dashboard-ask-height", `\$\{card\.getBoundingClientRect\(\)\.height\}px`\);/u);
});
