import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, vi } from "vitest";
import {
  type DrawerMediaQuery,
  APP_SHELL_DRAWER_MEDIA,
  closeNavigationDrawerOnBack,
  filterSessionGroups,
  isSessionGroupCollapsed,
  PRIMARY_NAV,
  railKeepsDrawer,
  railLink,
  renderSidebar,
  setNavigationDrawer,
  SHELL_DRAWER_DEFAULT_OPEN,
  SHELL_NARROW_MEDIA,
  syncNavigationDrawerControls,
} from "./shell.ts";
import { sessionAccessibleName, sessionGlyph } from "../lib/session/labels.ts";
import {
  adaptedSettingsCopy,
  filterSettingsPages,
  piSettingsState,
  renderSettingsMainContent,
  SETTINGS_PAGES,
  type SettingsProps,
} from "./settings.ts";
import { ACCENTS } from "../lib/theme/appearance.ts";
import { DEFAULT_SETTINGS } from "../lib/settings/settings.ts";
import { DEFAULT_DEVICE_APPEARANCE } from "../lib/appearance/store.ts";
import type { SessionGroup, SessionView } from "../api/sessions.ts";
import type { BotView } from "../lib/bots/bots.ts";
import { DEFAULT_SIDEBAR_SESSION_OPTIONS } from "../lib/session/sidebar-sessions.ts";
import { HUI_PAGES } from "../lib/pages.ts";

function renderedText(value: unknown): string {
  if (Array.isArray(value)) return value.map(renderedText).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, i) => part + renderedText(template.values[i])).join("");
  }
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function session(
  id: string,
  title: string,
  group: string,
  overrides: Partial<SessionView> = {},
): SessionView {
  return {
    id,
    title,
    group,
    cwd: `/work/${group}`,
    tool: "pi",
    status: "idle",
    displayCwd: "",
    createdAt: "2026-09-22T00:00:00.000Z",
    updatedAt: "2026-09-22T00:00:00.000Z",
    ...overrides,
  } as SessionView;
}

const SESSION_GROUPS: SessionGroup[] = [
  {
    label: "Frontend",
    sessions: [
      session("one", "Fix navigation", "Frontend"),
      session("two", "Review styles", "Frontend", { tool: "codex", cwd: "/repo/web" }),
    ],
  },
  {
    label: "Runtime",
    sessions: [session("three", "Resume gateway", "Runtime", { cwd: "/repo/server" })],
  },
];

const GATEWAYS = [
  { url: "http://127.0.0.1:8787", name: "Studio Mac", state: "current" as const },
  { url: "http://loft.local:8787", name: "Loft", state: "known" as const, lastSeen: 1 },
  { url: "http://attic.local:8787", name: "Attic", state: "offline" as const, lastSeen: 2 },
];

function controlledMedia(initialMatches = true) {
  let matches = initialMatches;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const media = {
    get matches() {
      return matches;
    },
    addEventListener(_type: "change", listener: (event: MediaQueryListEvent) => void) {
      listeners.add(listener);
    },
    removeEventListener(_type: "change", listener: (event: MediaQueryListEvent) => void) {
      listeners.delete(listener);
    },
  } as DrawerMediaQuery;
  return {
    media,
    listenerCount: () => listeners.size,
    setMatches(next: boolean) {
      matches = next;
      const event = { matches: next } as MediaQueryListEvent;
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
  };
}

test("the icon rail lists Agents, Bots, work destinations, the gateway picker and Settings", () => {
  assert.deepEqual(PRIMARY_NAV.map((item) => item.id), ["factory", "dashboard", "connectors", "usage"]);
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  const navStart = source.indexOf('<nav class="shell-rail"');
  const nav = source.slice(navStart, source.indexOf("</nav>", navStart));
  assert.doesNotMatch(nav, /(?<![A-Z_])NAV\.map|icons\.home/u);
  assert.match(nav, /aria-label="Agents"/u);
  assert.match(nav, /aria-label="Bots"/u);
  assert.ok(nav.indexOf("nav-settings") > nav.indexOf("props.extensionPages.map"), "Settings follows the mapped destinations");
  assert.match(nav.slice(nav.indexOf("nav-settings")), /aria-label="Settings"[\s\S]*props\.onOpenSettings/u);
  assert.ok(nav.indexOf("renderGatewayPicker(props, true)") < nav.indexOf("nav-settings"), "the gateway picker sits above Settings");
  assert.doesNotMatch(source, /class="sidebar-footer"/u, "the gateway picker moved into the rail");
});

test("Agents is the only sessions mark on the rail, and Settings owns the Sessions registry", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  const rail = source.slice(source.indexOf("function renderRail"), source.indexOf("function renderSidebarHeader"));
  assert.match(rail, /\$\{icons\.messageSquare\}<span class="sr-only">Agents/u);
  assert.doesNotMatch(rail, /aria-label="Sessions"|>Sessions</u);
  assert.match(readFileSync(new URL("../lib/settings/pages.ts", import.meta.url), "utf8"), /id: "sessions", label: "Sessions", group: "Agents & Tools", icon: "messageSquare"/u);
});

test("each destination marks itself current, and Settings when it is open", () => {
  const rendered = markup(renderSidebar({
    view: "surface", activePage: { id: "usage" }, pages: HUI_PAGES, extensionPages: [], activeExtensionPageId: "", onOpenExtensionPage: () => undefined, selectedSessionId: "", splitSessionId: "", groups: [], draftSessionIds: new Set(),
    collapsed: new Set(), toggledSessionTrees: new Set(), loading: false, error: "", importNote: "", importFailed: false, search: "",
    sessionOptions: DEFAULT_SIDEBAR_SESSION_OPTIONS, menuFor: "", groupMenuFor: "", draggingSessionId: "", sessionDropTarget: "",
    sessionMovePendingId: "", draggingGroup: "", groupDropTarget: undefined, groupReorderPending: false,
    bots: { tab: "agents", search: "", workers: [], creating: false, roster: { bots: [] } },
    gateways: GATEWAYS,
  } as unknown as Parameters<typeof renderSidebar>[0]));
  const current = (path: string) => new RegExp("href=" + path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[\\s\\S]{0,220}?aria-current=page", "u");
  assert.match(rendered, current("/usage"));
  assert.doesNotMatch(rendered, current("/sessions"));
  assert.doesNotMatch(rendered, current("/settings/appearance"));
  assert.doesNotMatch(rendered, /data-testid="rail-item"[^>]*aria-current=page/u);
  const settings = markup(renderSidebar({
    view: "home", pages: HUI_PAGES, extensionPages: [], activeExtensionPageId: "", onOpenExtensionPage: () => undefined, selectedSessionId: "", splitSessionId: "", groups: [], draftSessionIds: new Set(),
    collapsed: new Set(), toggledSessionTrees: new Set(), loading: false, error: "", importNote: "", importFailed: false, search: "",
    sessionOptions: DEFAULT_SIDEBAR_SESSION_OPTIONS, menuFor: "", groupMenuFor: "", draggingSessionId: "", sessionDropTarget: "",
    sessionMovePendingId: "", draggingGroup: "", groupDropTarget: undefined, groupReorderPending: false,
    bots: { tab: "agents", search: "", workers: [], creating: false, roster: { bots: [] } },
    gateways: GATEWAYS, settingsOpen: true,
  } as unknown as Parameters<typeof renderSidebar>[0]));
  assert.match(settings, current("/settings/appearance"));
  assert.doesNotMatch(settings, current("/usage"));
});

test("the Software Factory destination is a Labs-gated preview entry, drawn only while labs.factory is on, with no badge in the rail", () => {
  const rendered = (labsFactory?: boolean) => markup(renderSidebar({
    view: "home", pages: HUI_PAGES, extensionPages: [], activeExtensionPageId: "", onOpenExtensionPage: () => undefined, selectedSessionId: "", splitSessionId: "", groups: [],
    draftSessionIds: new Set(), collapsed: new Set(), toggledSessionTrees: new Set(), loading: false, error: "", importNote: "",
    importFailed: false, search: "", sessionOptions: DEFAULT_SIDEBAR_SESSION_OPTIONS, menuFor: "", groupMenuFor: "",
    draggingSessionId: "", sessionDropTarget: "", sessionMovePendingId: "", draggingGroup: "", groupDropTarget: undefined,
    groupReorderPending: false, bots: { tab: "agents", search: "", workers: [], creating: false, roster: { bots: [] } },
    gateways: GATEWAYS, ...(labsFactory === undefined ? {} : { labsFactory }),
  } as unknown as Parameters<typeof renderSidebar>[0]));
  const on = rendered(true);
  const entry = on.slice(on.indexOf("href=/factory"), on.indexOf("href=/dashboard"));
  assert.match(entry, /href=\/factory\b/u, "the destination routes to the Control Room");
  assert.match(entry, /aria-label=Software Factory, Preview/u, "its accessible name says it is a preview");
  assert.doesNotMatch(entry, /rail-preview-badge/u, "the icon rail draws no Preview badge");
  assert.doesNotMatch(entry, /rail-item__badge/u, "no rail badge markup is drawn at all");
  assert.match(entry, /<span class="sr-only">Software Factory, Preview<\/span>/u, "the visible name is in the entry too");
  assert.ok(on.indexOf("href=/factory") > on.indexOf("aria-label=Bots"), "the Factory entry sits under Bots");
  assert.ok(on.indexOf("href=/factory") < on.indexOf("href=/dashboard"), "and above Dashboard");
  const divider = on.indexOf('<div class="rail-divider"');
  assert.ok(divider > on.indexOf("href=/factory"), "the Factory entry sits above the rail divider, beside Agents and Bots");
  assert.ok(divider < on.indexOf("href=/dashboard"), "Dashboard stays below the rail divider");
  for (const off of [false, undefined]) {
    const hidden = rendered(off);
    assert.doesNotMatch(hidden, /href=\/factory\b/u, `labs.factory ${String(off)} hides the destination`);
    assert.doesNotMatch(hidden, /rail-preview-badge/u, "an off preview draws no badge either");
    assert.ok(hidden.indexOf('<div class="rail-divider"') > hidden.indexOf("aria-label=Bots"), `${String(off)} still draws the divider under Bots`);
    assert.ok(hidden.indexOf('<div class="rail-divider"') < hidden.indexOf("href=/dashboard"), `${String(off)} keeps Dashboard below it`);
  }
});

test("the rail lists Dashboard with the other destinations", () => {
  const rendered = markup(renderSidebar({
    view: "home", pages: HUI_PAGES, extensionPages: [], activeExtensionPageId: "", onOpenExtensionPage: () => undefined, selectedSessionId: "", splitSessionId: "", groups: [],
    draftSessionIds: new Set(), collapsed: new Set(), toggledSessionTrees: new Set(), loading: false, error: "", importNote: "",
    importFailed: false, search: "", sessionOptions: DEFAULT_SIDEBAR_SESSION_OPTIONS, menuFor: "", groupMenuFor: "",
    draggingSessionId: "", sessionDropTarget: "", sessionMovePendingId: "", draggingGroup: "", groupDropTarget: undefined,
    groupReorderPending: false, bots: { tab: "agents", search: "", workers: [], creating: false, roster: { bots: [] } },
    gateways: GATEWAYS,
  } as unknown as Parameters<typeof renderSidebar>[0]));
  assert.match(rendered, /href=\/dashboard\b[\s\S]*?aria-label=Dashboard/u);
  assert.match(rendered, /href=\/usage\b/u, "the other destinations stay");
});

test("the rail destinations count what waits on the operator, and draw no count when there is none", () => {
  const view = (counts: { agentsNeedsCount?: number; botsNeedsCount?: number; factoryNeedsCount?: number } = {}) => markup(renderSidebar({
    view: "home", pages: HUI_PAGES, extensionPages: [], activeExtensionPageId: "", onOpenExtensionPage: () => undefined, selectedSessionId: "", splitSessionId: "", groups: [],
    draftSessionIds: new Set(), collapsed: new Set(), toggledSessionTrees: new Set(), loading: false, error: "", importNote: "",
    importFailed: false, search: "", sessionOptions: DEFAULT_SIDEBAR_SESSION_OPTIONS, menuFor: "", groupMenuFor: "",
    draggingSessionId: "", sessionDropTarget: "", sessionMovePendingId: "", draggingGroup: "", groupDropTarget: undefined,
    groupReorderPending: false, bots: { tab: "agents", search: "", workers: [], creating: false, roster: { bots: [] } },
    gateways: GATEWAYS, labsFactory: true, ...counts,
  } as unknown as Parameters<typeof renderSidebar>[0]));
  const rendered = view({ agentsNeedsCount: 1, botsNeedsCount: 2, factoryNeedsCount: 3 });
  const slice = (from: string, to: string) => rendered.slice(rendered.indexOf(from), rendered.indexOf(to));
  const agents = slice('aria-label="Agents"', "href=/bots");
  assert.match(agents, /<span class="rail-item__count" data-testid="nav-agents-count">1<\/span>/u,
    "the Agents entry counts the sessions waiting on the operator");
  assert.match(agents, /aria-describedby=nav-agents-count-desc/u, "and a screen reader hears the count too");
  assert.match(agents, /1 waiting on you/u);
  assert.match(slice("href=/bots", "href=/factory"), /<span class="rail-item__count" data-testid="nav-bots-count">2<\/span>/u,
    "the Bots entry counts the bots waiting on a question, in place of the unread dot");
  assert.match(slice("href=/factory", "href=/dashboard"), /<span class="rail-item__count" data-testid="nav-factory-count">3<\/span>/u,
    "the Factory entry counts its open decisions and pending drafts");
  const dashboard = slice("href=/dashboard", "href=/usage");
  assert.doesNotMatch(dashboard, /rail-item__count/u, "the Dashboard entry carries no count: that destination is being retired");
  assert.match(dashboard, /aria-label=Dashboard/u, "and the entry keeps its own name");
  assert.doesNotMatch(rendered.slice(rendered.indexOf("href=/usage")), /rail-item__count/u, "no other destination counts it");
  const zero = view({ agentsNeedsCount: 0, botsNeedsCount: 0, factoryNeedsCount: 0 });
  assert.doesNotMatch(zero, /rail-item__count/u, "zero draws no badge anywhere");
  assert.doesNotMatch(zero, /aria-describedby=nav-/u, "and nothing to describe");
  assert.doesNotMatch(view(), /rail-item__count/u, "and an absent count draws none either");
});
test("both sidebar lists keep the same rail destinations and Settings", () => {
  for (const tab of ["agents", "bots"] as const) {
    const rendered = sidebar(1, "", tab);
    assert.match(rendered, /data-testid="primary-navigation"/u);
    for (const label of ["Sessions", "Usage", "Settings"]) {
      assert.match(rendered, new RegExp('aria-label="?' + label), `${tab} lists ${label}`);
    }
  }
});

test("the rail gateway picker lists the others with the current one marked", () => {
  const switched: string[] = [];
  let openedAdd = 0;
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  assert.match(source, /<hui-menu class="session-menu sidebar-gateway-menu[^"]*"[^>]*@keydown=\$\{closeDropdownOnEscape\}/u, "Escape closes it and returns focus to the trigger, as the session menus do");
  const view = renderSidebar({
    view: "home", pages: HUI_PAGES, extensionPages: [], activeExtensionPageId: "", onOpenExtensionPage: () => undefined, selectedSessionId: "", splitSessionId: "",
    groups: [], draftSessionIds: new Set(), collapsed: new Set(), toggledSessionTrees: new Set(), loading: false, error: "", importNote: "",
    importFailed: false, search: "", sessionOptions: DEFAULT_SIDEBAR_SESSION_OPTIONS, menuFor: "", groupMenuFor: "",
    draggingSessionId: "", sessionDropTarget: "", sessionMovePendingId: "", draggingGroup: "", groupDropTarget: undefined,
    groupReorderPending: false, bots: { tab: "agents", search: "", workers: [], creating: false, roster: { bots: [] } },
    gateways: GATEWAYS,
    onSwitchGateway: (url: string) => switched.push(url),
    onAddGateway: () => { openedAdd += 1; },
  } as unknown as Parameters<typeof renderSidebar>[0]);
  const rendered = markup(view);
  // One icon-only button in the rail, with the gateway shown by its dot and its menu.
  assert.match(rendered, /data-testid="rail-gateway"[\s\S]{0,250}?aria-label=Gateway: Studio Mac/u);
  assert.match(rendered, /class="sidebar-gateway__dot sidebar-gateway__dot--current"/u);
  // Every gateway this device knows, with the current one marked and not offered again.
  assert.match(rendered, /data-url=http:\/\/127\.0\.0\.1:8787[\s\S]{0,160}?data-state=current[\s\S]{0,500}?>Current</u);
  assert.match(rendered, /data-url=http:\/\/loft\.local:8787[\s\S]{0,160}?data-state=known/u);
  assert.match(rendered, /data-url=http:\/\/attic\.local:8787[\s\S]{0,160}?data-state=offline[\s\S]{0,500}?>Offline</u);
  assert.match(rendered, />Loft</u);
  assert.match(rendered, />Attic</u);
  assert.match(rendered, />Add a gateway…</u);
  const select = handlers(view, "@wa-select=")[0];
  assert.equal(typeof select, "function", "the menu reports the chosen item");
  const choose = (value: string) => select!({
    currentTarget: { querySelector: () => null },
    detail: { item: { value } },
    preventDefault: () => undefined,
  } as unknown as { preventDefault(): void });
  choose("switch:http://loft.local:8787");
  assert.deepEqual(switched, ["http://loft.local:8787"]);
  vi.stubGlobal("HTMLElement", class HTMLElement {});
  choose("add");
  assert.equal(openedAdd, 1);
  vi.unstubAllGlobals();
});

test("the rail's gateway button paints like its link siblings, not like a native button", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  const css = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");
  // The gateway picker is the rail's only <button>: every other destination is an <a>, so the shared
  // rail rule has to cancel the native button fill (the browser's ButtonFace grey) and its font.
  assert.match(source, /<button slot="trigger" type="button" class="rail-item rail-gateway"/u);
  const rail = source.slice(source.indexOf("function renderRail"), source.indexOf("function renderSidebarHeader"));
  assert.doesNotMatch(rail, /<button\b/u, "no other rail destination is a button");
  const start = css.indexOf(".app-shell .rail-item {");
  assert.notEqual(start, -1, "the rail has one shared item rule");
  const rule = css.slice(start, css.indexOf("}", start));
  assert.match(rule, /background:\s*transparent;/u, "the rail item cancels the native button fill");
  assert.match(rule, /font:\s*inherit;/u);
  assert.match(rule, /cursor:\s*pointer;/u);
  // Its open menu wears that same hovered tile, so the expanded button is not a second look on the rail.
  const hoverStart = css.indexOf(".app-shell .rail-item:hover,");
  assert.notEqual(hoverStart, -1, "the hovered rail item has its own tile rule");
  const hover = css.slice(hoverStart, css.indexOf("}", hoverStart));
  assert.match(hover, /:where\(\[aria-expanded="true"\]\)/u, "the gateway's open menu joins the hovered tile");
  assert.match(hover, /:where\(\[aria-pressed="true"\]\)/u);
});

test("a gateway that stopped answering says so in the rail and keeps Retry connection, the other gateways and Add", () => {
  const switched: string[] = [];
  let retried = 0;
  const view = renderSidebar({
    view: "home", pages: HUI_PAGES, extensionPages: [], activeExtensionPageId: "", onOpenExtensionPage: () => undefined, selectedSessionId: "", splitSessionId: "",
    groups: [], draftSessionIds: new Set(), collapsed: new Set(), toggledSessionTrees: new Set(), loading: false, error: "", importNote: "",
    importFailed: false, search: "", sessionOptions: DEFAULT_SIDEBAR_SESSION_OPTIONS, menuFor: "", groupMenuFor: "",
    draggingSessionId: "", sessionDropTarget: "", sessionMovePendingId: "", draggingGroup: "", groupDropTarget: undefined,
    groupReorderPending: false, bots: { tab: "agents", search: "", workers: [], creating: false, roster: { bots: [] } },
    gateways: GATEWAYS,
    onSwitchGateway: (url: string) => switched.push(url),
    onAddGateway: () => undefined,
    gatewayOffline: true,
    onRetryGateway: () => { retried += 1; },
  } as unknown as Parameters<typeof renderSidebar>[0]);
  const rendered = markup(view);
  assert.match(rendered, /data-testid="rail-gateway"[\s\S]{0,250}?aria-label=Gateway offline: Studio Mac\. Choose another gateway\./u);
  assert.match(rendered, /class="sidebar-gateway__dot sidebar-gateway__dot--offline"/u);
  assert.match(rendered, /data-url=http:\/\/127\.0\.0\.1:8787[\s\S]{0,160}?data-state=current[\s\S]{0,500}?>Offline</u);
  assert.match(rendered, /value="retry"[\s\S]{0,400}?>Retry connection</u);
  assert.match(rendered, /data-url=http:\/\/loft\.local:8787[\s\S]{0,160}?data-state=known/u);
  assert.match(rendered, /data-url=http:\/\/attic\.local:8787[\s\S]{0,160}?data-state=offline[\s\S]{0,500}?>Offline</u);
  assert.match(rendered, />Loft</u);
  assert.match(rendered, />Add a gateway…</u);
  const select = handlers(view, "@wa-select=")[0];
  assert.equal(typeof select, "function", "the menu reports the chosen item");
  const choose = (value: string) => select!({
    currentTarget: { querySelector: () => null },
    detail: { item: { value } },
    preventDefault: () => undefined,
  } as unknown as { preventDefault(): void });
  vi.stubGlobal("HTMLElement", class HTMLElement {});
  choose("retry");
  assert.equal(retried, 1, "Retry connection asks this page's gateway again");
  choose("switch:http://loft.local:8787");
  assert.deepEqual(switched, ["http://loft.local:8787"]);
  vi.unstubAllGlobals();
});

test("settings navigation contains only the accepted regions, and the Factory preview is one of them", () => {
  assert.deepEqual(
    SETTINGS_PAGES.map((page) => page.id),
    [
      "appearance",
      "notifications",
      "connection",
      "integrations",
      "workers",
      "factory",
      "sessions",
      "models",
      "plugins",
      "extensions",
      "skills",
      "tools",
      "tool-catalog",
      "memory",
      "automation",
      "security",
      "worktrees",
      "diagnostics",
    ],
  );
});

test("the Settings header keeps only its collapse control and title, and its pages live in the shared shell", () => {
  const source = readFileSync(new URL("settings.ts", import.meta.url), "utf8");
  const shell = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  const header = source.slice(source.indexOf("export function renderSettingsSidebar"), source.indexOf('<div class="settings-sidebar__search"'));
  assert.match(header, /aria-label="Collapse sidebar"/u);
  assert.match(header, /class="settings-sidebar__title settings-nav__title">Settings</u);
  assert.doesNotMatch(header, /settings-sidebar__back|aria-label="Exit Settings"|icons\.arrowLeft/u);
  assert.match(source, /export function renderSettingsSidebar/u);
  assert.match(source, /export function renderSettingsMainContent/u);
  assert.doesNotMatch(source, /settings-mobile-topbar|settings-backdrop|setSettingsDrawer|handleSettingsEscape/u);
  assert.match(shell, /settingsSidebar\?: TemplateResult/u);
  assert.match(shell, /const settings = context === "settings";/u);
});

test("settings search is case-insensitive and also matches group names", () => {
  assert.deepEqual(filterSettingsPages("  MODEL  ").map((page) => page.id), ["models"]);
  assert.deepEqual(
    filterSettingsPages("agents & tools").map((page) => page.id),
    ["factory", "sessions", "models", "plugins", "extensions", "skills", "tools", "tool-catalog", "memory", "automation"],
  );
  assert.deepEqual(filterSettingsPages("does not exist"), []);
  assert.equal(filterSettingsPages("").length, SETTINGS_PAGES.length);
});

test("session search indexes title, tool, cwd and group label without mutating groups", () => {
  assert.deepEqual(filterSessionGroups(SESSION_GROUPS, "NAVIGATION").map((group) =>
    group.sessions.map((item) => item.id)), [["one"]]);
  assert.deepEqual(filterSessionGroups(SESSION_GROUPS, "codex").map((group) =>
    group.sessions.map((item) => item.id)), [["two"]]);
  assert.deepEqual(filterSessionGroups(SESSION_GROUPS, "server").map((group) =>
    group.sessions.map((item) => item.id)), [["three"]]);
  assert.deepEqual(filterSessionGroups(SESSION_GROUPS, "frontend").map((group) =>
    group.sessions.map((item) => item.id)), [["one", "two"]]);
  assert.deepEqual(SESSION_GROUPS.map((group) => group.sessions.map((item) => item.id)), [
    ["one", "two"],
    ["three"],
  ]);
});

test("session accessible names expose live status, tool and pinned state", () => {
  const base = session("one", "Fix navigation", "Frontend", { status: "running" });
  assert.equal(sessionAccessibleName(base), "Fix navigation, status running, tool pi");
  assert.equal(
    sessionAccessibleName({ ...base, pinned: true, unread: true }),
    "Fix navigation, status running, tool pi, pinned, unread",
  );
  assert.equal(
    sessionAccessibleName({ ...base, status: "idle", background: true }),
    "Fix navigation, status idle, watcher or subagent running, tool pi",
  );
  assert.equal(
    sessionAccessibleName({ ...base, jiraIssues: [{ key: "CI-1", url: "https://x/CI-1", status: "To Do" }, { key: "CI-2", url: "https://x/CI-2", status: "In Progress", summary: "Fix flake" }] }, ["draft"]),
    "Fix navigation, status running, tool pi, draft, Jira CI-2, in progress: Fix flake, 1 more linked",
  );
});

test("a session whose last run failed is marked until its next turn replaces it", () => {
  const failed = session("one", "Fix navigation", "Frontend", { runFailed: true });
  assert.deepEqual(sessionGlyph(failed).attention, { label: "Session failed", tone: "error" });
  assert.equal(sessionAccessibleName(failed), "Fix navigation, status error, tool pi");
  // A turn in flight or a question waiting says what it is instead; a dead runtime reads the same failure.
  for (const status of ["running", "starting", "waiting", "error"] as const) {
    assert.equal(
      sessionAccessibleName({ ...failed, status }),
      `Fix navigation, status ${status === "error" ? "error" : status}, tool pi`,
      status,
    );
  }
  assert.equal(sessionGlyph({ ...failed, status: "running" }).busy, true, "a new turn works instead of showing the failure");
  assert.equal(sessionGlyph(session("two", "Review styles", "Frontend")).attention, undefined);
  // Its next turn's answer replaces the error entry, and with it the mark.
  assert.equal(sessionGlyph({ ...failed, runFailed: undefined }).attention, undefined);
  assert.equal(sessionAccessibleName({ ...failed, runFailed: undefined }), "Fix navigation, status idle, tool pi");
});

test("session rows expose group drag and a keyboard-accessible move menu", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  assert.match(source, /writeSessionDrag\(event\.dataTransfer, session\)/);
  assert.match(source, /sidebar-recent-sessions__group--session-drop/);
  assert.match(source, />Move to group</);
  assert.match(source, /slot="submenu" value=\$\{`move:/);
  assert.match(source, /group\.kind === "custom"/);
});

test("session menu mirrors the compatible OpenClaw action hierarchy", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  for (const label of [
    "Pin session", "Rename…", "Mark as unread", "Archive session", "Icon",
    "Move to group", "Copy", "Session link", "Conversation as Markdown", "Session ID",
    "Open in", "New tab", "New window", "Workspace · VS Code", "Delete…",
  ]) assert.match(source, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(source, />Assign to</);
  assert.doesNotMatch(source, />Fork conversation</);
  assert.doesNotMatch(source, /Icon &amp; color|Session color|session-menu__color/);
});

test("session appearance picker centers reset controls and accepts custom emoji", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");
  assert.match(source, /aria-label="Custom emoji…"/);
  assert.match(source, /class="session-menu__icon-custom-input"/);
  assert.match(source, /\$\{icons\.circleX\}/);
  assert.doesNotMatch(source, /Session color|session-menu__color/);
  assert.doesNotMatch(styles, /session-menu__color/);
  assert.match(styles, /\.session-menu__icon-choice--glyph svg\s*\{\s*width:\s*16px;\s*height:\s*16px;/);
});

test("session rows delegate previews to the pinned OpenClaw provider", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  assert.match(source, /<hui-session-hovercard-provider \.sessions=/);
  assert.match(source, /data-session-key=\$\{session.id\}/);
  assert.match(source, /openclaw-session-menu-open/);
  assert.doesNotMatch(source, /session-row__tooltip|session-row__progress|session-progress-trigger/);
  assert.match(source, /\$\{icons\.moreHorizontal\}/);
});

test("session rows retain original title marquee and two inline actions", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  assert.match(source, /sidebar-recent-session__title-row/);
  assert.match(source, /renderHoverMarquee\(session\.title, "sidebar-recent-session__name"\)/);
  assert.match(source, /class="session-action session-action--pin"/);
  assert.match(source, /session-row-host--pinned/);
  assert.doesNotMatch(source, /data-session-row-action-count="1"|class="session-row__pin"/);
});

test("session rows drag to panes and retain an accessible split fallback", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");

  assert.match(source, /writeSessionDrag\(event\.dataTransfer, session\)/);
  assert.match(source, /const canDrag = props\.sessionMovePendingId !== session\.id/);
  assert.match(source, /value="split"[\s\S]*?Open in split pane/);
  assert.match(source, /props\.onSplitSession\(session\)/);
  assert.match(source, /!props\.selectedSessionId \|\| selected \|\| splitOpen/);
  assert.match(source, /open in split pane/);
  assert.match(styles, /\.sidebar-recent-session--split/);
});

test("session rows mirror OpenClaw run and attention states", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");
  const components = readFileSync(new URL("../styles/openclaw-reference/components.css", import.meta.url), "utf8");
  const glyph = readFileSync(new URL("../lib/session/labels.ts", import.meta.url), "utf8");

  assert.match(glyph, /session\.status === "waiting"[\s\S]*?Waiting for your answer/);
  assert.match(glyph, /session\.status === "error"[\s\S]*?Session failed/);
  // A watcher or a subagent below it keeps an idle session spinning.
  assert.match(glyph, /const busy = session\.status === "running" \|\| background;/);
  assert.match(source, /busy \|\| session\.creating \? html`<span class="session-glyph session-glyph--running session-glyph--bare"/);
  assert.match(source, /class="session-glyph__ring"/);
  assert.match(components, /\.session-glyph__ring[\s\S]*?animation: session-run-spin 1\.6s linear infinite/);
  assert.match(styles, /\.sidebar-session-attention__icon--question \{ color: var\(--warn\)/);
  assert.match(styles, /\.sidebar-session-attention__icon--error \{ color: var\(--danger\)/);
  // A session out of reach is calm: its own muted mark, labelled by unreachableHost.
  assert.match(glyph, /away \? \{ label: away, tone: "away" as const \}/);
  assert.match(source, /away: icons\.plug/);
  assert.match(styles, /\.sidebar-session-attention__icon--away \{ color: var\(--status-stopped\)/);
  assert.match(glyph, /const unread = session\.unread === true && !attention/);
  assert.doesNotMatch(glyph, /const unread =[^;]*!selected/);
  assert.match(source, /class="sidebar-session-unread-dot"/);
  assert.match(styles, /\.sidebar-session-unread-dot[\s\S]*?background: var\(--accent\)/);
  assert.match(components, /prefers-reduced-motion: reduce[\s\S]*?\.session-glyph__ring/);
  assert.doesNotMatch(source, /session-row__avatar/);
});

test("session rows show state-colored pull request links that open GitHub", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");
  assert.match(source, /class="session-pr-badge"[\s\S]*?data-state=\$\{pullRequest\.state \?\? "unknown"\}[\s\S]*?href=\$\{pullRequest\.url\}[\s\S]*?target="_blank"[\s\S]*?rel="noopener noreferrer"/);
  assert.match(source, /aria-label=\$\{pullRequestAccessibleLabel\(pullRequest\)\}/);
  assert.match(source, /installPullRequestHovercard\(\)/);
  assert.match(source, /<hui-pull-request-strip class="session-pr-badges"[\s\S]*?\[\.\.\.pullRequests\]\.reverse\(\)/);
  assert.doesNotMatch(source, /session-pr-badges__more|data-touch-more/);
  assert.match(styles, /\.session-pr-badges \{[\s\S]*?flex-direction: row-reverse;[\s\S]*?max-width: calc\(var\(--pr-badge-size\) \* 1\.5 \+ var\(--pr-badge-gap\)\);[\s\S]*?overflow-x: auto;/);
  assert.match(styles, /\.session-pr-badges\[data-more-before\] \{\s*mask-image: linear-gradient\(to right, var\(--pr-strip-dim\)/);
  assert.match(styles, /:has\(\.sidebar-recent-session__link:is\(:hover, :focus-visible\)\) \.session-pr-badges \{\s*max-width: var\(--pr-badge-size\);/);
  assert.match(styles, /\.session-pr-badges:is\(:hover, :focus-within\) \{[^}]*?max-width: max\([^;]*?calc\(\(100% - var\(--session-row-actions-reserve, 52px\) - var\(--session-title-overhead\)\) \/ 2\)/);
  assert.doesNotMatch(styles, /:has\(> \.session-pr-badges:is\(:hover, :focus-within\)\) > \.sidebar-recent-session__link/);
  assert.match(styles, /\.session-pr-badge\[data-state="open"\] \{ --session-pr-color: var\(--ok\); \}/);
  assert.match(styles, /\.session-pr-badge\[data-state="merged"\] \{ --session-pr-color: var\(--pr-merged\); \}/);
  assert.match(styles, /\.session-pr-badge\[data-state="closed"\] \{ --session-pr-color: var\(--danger\); \}/);
});

test("the persistent draft pencil reserves its slot beside pull request marks", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");
  assert.match(source, /\$\{hasDraft \? "sidebar-recent-session--has-draft" : ""\}/);
  assert.match(styles, /\.sidebar-recent-session--has-draft \.session-pr-badges \{ margin-right: var\(--session-row-draft-reserve\); \}/);
});

test("session links preserve original single-line anatomy and real navigation targets", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  assert.match(source, /<a\s+href=\$\{navigationPath\(\{ kind: "session", id: session\.id \}\)\}/);
  assert.match(source, /class="sidebar-recent-session__text"/);
  assert.match(source, /class="sidebar-recent-session__aside session-row-aside"/);
  assert.match(source, /class="session-row-actions"/);
  assert.match(source, /sidebar-brand__icon sidebar-brand__header-control/);
});


test("session drafts project a persistent pencil into the action slot", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");
  assert.match(source, /props\.draftSessionIds\.has\(session\.id\)/);
  assert.match(source, /session-row__draft-icon[^\n]*\$\{icons\.edit\}/);
  assert.match(styles, /\.session-row__menu-btn--draft\s*\{\s*opacity:\s*1;/);
  assert.match(styles, /\.session-row-wrap:hover \.session-row__menu-btn--draft \.session-row__more-icon/);
});

test("active search reveals matches without changing the collapsed preference", () => {
  const collapsed = new Set(["Frontend"]);
  assert.equal(isSessionGroupCollapsed(collapsed, "Frontend", ""), true);
  assert.equal(isSessionGroupCollapsed(collapsed, "Frontend", "navigation"), false);
  assert.deepEqual([...collapsed], ["Frontend"]);
  assert.equal(isSessionGroupCollapsed(collapsed, "Frontend", "   "), true);
});

test("group menus expose OpenClaw's four actions and no way to create a Captain by hand", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  for (const label of ["New session defaults", "Rename group", "New group", "Delete group"]) {
    assert.match(source, new RegExp(label));
  }
  assert.match(source, /aria-label=\$\{`Group options for \$\{group\.label\}`\}/);
  assert.match(source, /<hui-menu class="session-menu sidebar-session-group-menu"/);
  assert.match(source, /<hui-menu-item value=\$\{action\}/);
  assert.doesNotMatch(source, /<wa-dropdown/u, "the sidebar's three menus are the overlay seam's, on both paths");
  assert.match(source, /import "\.\.\/components\/ui-sdk\/menu\.ts";/u, "and the seam is what registers them");
});

test("session group headers do not display session counts", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  const styles = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");
  assert.doesNotMatch(source, /session-group__count/);
  assert.doesNotMatch(styles, /session-group__count/);
});

test("narrow navigation drawers start closed and share the reference breakpoint", () => {
  assert.equal(SHELL_DRAWER_DEFAULT_OPEN, false);
  assert.doesNotMatch(readFileSync(new URL("./settings.ts", import.meta.url), "utf8"), /settings-mobile-topbar|settings-backdrop/u);
  assert.match(SHELL_NARROW_MEDIA, /max-width: 768px/);
  assert.match(SHELL_NARROW_MEDIA, /orientation: landscape/);
  assert.equal(APP_SHELL_DRAWER_MEDIA, "(max-width: 900px), (max-width: 932px) and (max-height: 500px) and (orientation: landscape)");
});

test("a phone drawer keeps one row control so session names fit, and hosts the edge drag's states", () => {
  const css = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");
  const opened = css.indexOf("@media (max-width: 900px), (max-width: 932px) and (max-height: 500px) and (orientation: landscape)");
  const drawer = css.slice(opened, css.indexOf("@media (hover: none), (pointer: coarse)", opened));
  assert.match(drawer, /width:\s*min\(calc\(100vw - var\(--shell-rail-width\) - var\(--safe-area-left, 0px\) - var\(--safe-area-right, 0px\) - 16px\), 300px\)/);
  assert.match(drawer, /\.app-shell \.shell-rail \{[^}]*border-radius: 0;/u);
  assert.match(drawer, /\.app-shell \.shell-nav \{[^}]*border-radius: 0 22px 22px 0;/u);
  // Both fixed pieces clear the phone's own safe areas through the shell's tokens: top/bottom like the floating
  // panels, and the left band in landscape where the cutout sits on the rail's edge. Never env() directly, which
  // would count a cutout twice wherever the native shell pads the frame and zeroes the tokens.
  const rail = /\.app-shell \.shell-rail \{([^}]*)\}/u.exec(drawer)?.[1] ?? "";
  const nav = /\.app-shell \.shell-nav \{([^}]*)\}/u.exec(drawer)?.[1] ?? "";
  assert.match(rail, /top:\s*max\(8px, var\(--safe-area-top, 0px\)\)/u);
  assert.match(rail, /bottom:\s*max\(8px, var\(--safe-area-bottom, 0px\)\)/u);
  assert.match(rail, /left:\s*var\(--safe-area-left, 0px\)/u);
  assert.match(rail, /transform:\s*translateX\(calc\(-100% - var\(--safe-area-left, 0px\) - 8px\)\)/u);
  assert.match(nav, /top:\s*max\(8px, var\(--safe-area-top, 0px\)\)/u);
  assert.match(nav, /bottom:\s*max\(8px, var\(--safe-area-bottom, 0px\)\)/u);
  assert.match(nav, /left:\s*calc\(var\(--safe-area-left, 0px\) \+ var\(--shell-rail-width\)\)/u);
  assert.match(nav, /transform:\s*translateX\(calc\(-100% - var\(--shell-rail-width\) - var\(--safe-area-left, 0px\) - 8px\)\)/u);
  assert.doesNotMatch(drawer, /env\(safe-area/u, "the drawer reads the safe-area tokens, not env()");
  // The row's one trailing control is its actions menu, which carries Pin session.
  assert.match(drawer, /\.app-shell \.session-row-actions \.session-action--pin \{\s*display: none;/);
  assert.match(drawer, /\.app-shell \.sidebar-recent-session\.session-row-host \{\s*--session-row-actions-reserve: 48px;/);
  // A drag writes the drawer's own transform until it settles into a state.
  assert.match(drawer, /\.app-shell\.shell--drawer-dragging \.shell-rail,\s*\.app-shell\.shell--drawer-dragging \.shell-nav,\s*\.app-shell\.shell--drawer-dragging \.shell-nav-backdrop \{\s*transition: none;/);
  assert.match(drawer, /\.app-shell\.shell--drawer-settling \.shell-rail[\s\S]{0,500}visibility: visible/);
  // The wide layout keeps both row controls and none of the drag states.
  const wide = css.slice(0, opened);
  assert.doesNotMatch(wide, /session-action--pin \{\s*display: none/);
  assert.doesNotMatch(wide, /shell--drawer-(dragging|settling)/);
  // Every layout gives a one-line row's whole text slot to its name.
  assert.match(css, /\.app-shell \.sidebar-recent-session--single-line \.sidebar-recent-session__details:empty \{\s*display: none;/);
});

test("the floating sidebar restore control matches the in-sidebar collapse control", () => {
  const css = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");
  const rule = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    assert.notEqual(start, -1, selector);
    return css.slice(start, css.indexOf("}", start));
  };
  assert.match(rule(".app-shell"), /--shell-chrome-control-size:\s*28px/);
  assert.match(rule(".app-shell .sidebar-brand__icon"), /width:\s*28px[\s\S]*height:\s*28px/);
  const restore = rule(".app-shell .shell-chrome-controls");
  assert.match(restore, /border:\s*0/);
  assert.match(restore, /background:\s*transparent/);
  assert.match(rule(".app-shell .sidebar-brand__icon svg"), /width:\s*16px[\s\S]*height:\s*16px/);
  assert.match(rule(".app-shell .shell-chrome-controls svg"), /width:\s*16px[\s\S]*height:\s*16px/);
  // One spot for both: the toggle opens the sidebar's top row, one row tall below the
  // sidebar's top padding, and the restore control is placed from the same numbers, so
  // collapsing and expanding need no mouse travel.
  assert.match(rule(".app-shell"), /--shell-chrome-controls-inset:\s*10px/);
  // One chat header tall from the very top, so the row lines up with the header beside it.
  assert.match(rule(".app-shell"), /--shell-sidebar-pad-top:\s*0px;\s*--shell-sidebar-top-row-height:\s*48px/);
  assert.match(rule(".app-shell .sidebar-shell"), /--sidebar-pad-x:\s*10px/);
  assert.match(rule(".app-shell .sidebar-shell"), /padding:\s*var\(--shell-sidebar-pad-top\) var\(--sidebar-pad-x\)/);
  assert.match(rule(".app-shell .sidebar-brand"), /min-height:\s*var\(--shell-sidebar-top-row-height\)/);
  assert.match(restore, /top:\s*calc\(var\(--shell-sidebar-pad-top\) \+ \(var\(--shell-sidebar-top-row-height\) - var\(--shell-chrome-control-size\)\) \/ 2\)/);
  assert.match(restore, /left:\s*calc\(var\(--shell-rail-width\) \+ var\(--shell-chrome-controls-inset\)\)/);
  // Focus moves to whichever control is now shown, so a second Enter undoes the first.
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  assert.match(source, /const next = collapsed \? "\.shell-chrome-controls" : "\.sidebar-brand__collapse";/);
  assert.match(source, /shell\.querySelector<HTMLElement>\(next\)\?\.focus\(\)/);
  // The touch block grows both controls; the 48px row already fits them.
  assert.match(css, /@media \(hover: none\), \(pointer: coarse\) \{[^@]*\.app-shell \{ --shell-chrome-control-size: 44px; \}[^@]*\.app-shell \.sidebar-brand__icon \{\s*width: 44px;\s*height: 44px;/u);
});

test("the shell keeps reference chrome geometry and the three regions", () => {
  const css = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");

  assert.match(css, /--shell-rail-width:\s*56px/);
  assert.match(css, /--shell-nav-expanded-width:\s*var\(--hui-sidebar-width, 258px\)/);
  assert.match(css, /--shell-topbar-height:\s*58px/);
  assert.match(css, /--shell-chrome-safe-area-left:\s*12px/);
  assert.match(css, /grid-template-areas:\s*"rail nav topbar"\s*"rail nav content"/);
  assert.match(css, /data-nav-collapsed="true"[^}]*--shell-chrome-safe-area-left:\s*calc\(/s);
  assert.match(css, /\.app-shell:not\(\.shell--mobile-nav\)\[data-nav-collapsed="true"\] > \.content--chat > \.chat-pane__header\s*\{\s*padding-left:\s*var\(--shell-chrome-safe-area-left\)/);
  assert.match(css, /\.app-shell:not\(\.shell--mobile-nav\)\[data-nav-collapsed="true"\] \.chat-split-view__cell--origin \.chat-pane-cache__pane--visible \.chat-pane__header\s*\{\s*padding-left:\s*var\(--shell-chrome-safe-area-left\)/);
  const multiplexer = readFileSync(new URL("../components/session-multiplexer.ts", import.meta.url), "utf8");
  assert.match(multiplexer, /rect\.left === 0 && rect\.top === 0 \? "chat-split-view__cell--origin"/);
  assert.doesNotMatch(css, /@media \(min-width: 1101px\)/);
  assert.match(css, /width:\s*min\(calc\(100vw - var\(--shell-rail-width\) - var\(--safe-area-left, 0px\) - var\(--safe-area-right, 0px\) - 16px\), 300px\)/);
  assert.match(source, /class="topbar"/);
  assert.match(source, /class="shell-nav"/);
  assert.match(source, /class="shell-rail"/);
  assert.match(source, /class="sidebar-shell sidebar-drawer__body"/);
  assert.doesNotMatch(source, /sidebar-shell__footer|sidebar-footer-bar|renderFooter/);
  assert.doesNotMatch(source, /sidebar-agent-card|deck-card/);
  const header = source.slice(source.indexOf("function renderSidebarHeader"), source.indexOf("function renderSidebarSearch"));
  assert.match(header, /aria-label="Collapse sidebar"/u);
  assert.match(header, /class="sidebar-brand__title">\$\{title\}/u);
  assert.doesNotMatch(source, /sidebar-brand__(new-thread|search|utilities|actions|settings)/u);
  assert.match(source, /aria-label=\$\{`New session in \$\{sessionGroupLabel\(group\.label\)\}`\}/u);
  assert.match(source, /class="topbar-search" aria-label=\$\{searchLabel\} @click=\$\{focusSessionSearch\}/u);
  assert.match(source, /const searchLabel = settings \? "Search settings" : context === "bots" \? "Search bots" : "Search sessions";/);
  assert.match(source.slice(source.indexOf("function renderSidebarSearch")), /^function renderSidebarSearch[\s\S]*?<label class="sidebar-search /u);
  assert.doesNotMatch(source, /sidebar-identity-card/);
});

test("the icon rail replaces the sidebar tabs and marks Agents and Bots", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /renderSidebarTabs|sidebar-tabs__tab|SIDEBAR_TABS/u);
  assert.match(source, /aria-label="Agents"/u);
  assert.match(source, /aria-label="Bots"/u);
  assert.match(source, /nav-agents-count/u, "Agents carries its own count");
  assert.match(source, /nav-bots-count/u, "Bots carries the bots waiting on a question");
  assert.doesNotMatch(source, /rail-item__dot/u, "the Bots rail shows the count, not the unread dot");
  assert.match(source, /const botsActive = !settingsActive && \(props\.view === "bot" \|\| props\.view === "bots"\);/u);
  const rail = sidebar(1).match(/<nav class="shell-rail"[\s\S]*?<\/nav>/u)?.[0] ?? "";
  assert.match(rail, /aria-label="Agents"/u);
  assert.match(rail, /aria-label="Bots"/u);
  assert.match(rail, /data-testid="nav-settings"/u);
});

test("a collapsed sidebar keeps the bot view's header clear of the restore control", () => {
  const css = readFileSync(new URL("../styles/bots.css", import.meta.url), "utf8");
  const app = readFileSync(new URL("../styles/app.css", import.meta.url), "utf8");
  // The bot view has no content padding, so its headers start right under the control:
  // the placeholder's directly, and the chat's inside the embedded pane app, which only
  // a custom property reaches.
  assert.match(css, /\.app-shell:not\(\.shell--mobile-nav\)\.shell--nav-collapsed \.bot-workspace__header,\s*\.app-shell:not\(\.shell--mobile-nav\)\[data-nav-collapsed="true"\] \.bot-workspace__header \{\s*padding-left: var\(--shell-chrome-safe-area-left\);/u);
  assert.match(css, /\.app-shell:not\(\.shell--mobile-nav\)\.shell--nav-collapsed \.bot-workspace__pane,\s*\.app-shell:not\(\.shell--mobile-nav\)\[data-nav-collapsed="true"\] \.bot-workspace__pane \{\s*--hui-pane-chrome-inset: var\(--shell-chrome-safe-area-left\);/u);
  assert.match(app, /\.hui-embedded-session > \.transcript__head\.chat-pane__header \{ padding-left: var\(--hui-pane-chrome-inset, 12px\); \}/u);
});

test("mobile topbar icons have a fixed glyph size inside their touch target", () => {
  const css = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");
  assert.match(css, /\.app-shell \.topbar-icon-btn svg,\s*\.app-shell \.topbar-search svg \{\s*width: 20px;\s*height: 20px;/u);
});

test("the active session follows the reference neutral row state", () => {
  const css = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  assert.match(source, /selected \? "sidebar-recent-session--active"/u);
  assert.match(css, /\.session-row-wrap\.sidebar-recent-session--active\s*\{[^}]*color-mix\(in srgb, var\(--text\) 10%, transparent\)/u);
  assert.doesNotMatch(source, /session-row__active-bar/u);
});

test("the mobile topbar uses PI branding instead of the OpenClaw app icon", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  assert.match(source, /class="topbar-brand" aria-label="PI"/);
  assert.match(source, /class="topbar-brand__logo" src="\/pi-logo-3d\.png"/);
  assert.doesNotMatch(source, /class="topbar-brand__logo" src="\/apple-touch-icon\.png"/);
});

test("PI-backed settings distinguish loading, failure, empty and ready states", () => {
  assert.equal(piSettingsState({ pi: undefined, piLoading: true, piError: "" }), "loading");
  assert.equal(piSettingsState({ pi: undefined, piLoading: false, piError: "offline" }), "error");
  assert.equal(piSettingsState({ pi: undefined, piLoading: false, piError: "" }), "missing");
  assert.equal(
    piSettingsState({ pi: {} as never, piLoading: false, piError: "" }),
    "ready",
  );
});

test("accepted settings describe implementation status without reopening product decisions", () => {
  const connection = adaptedSettingsCopy("connection");
  assert.match(connection.description, /accepted for adaptation/i);
  assert.match(connection.description, /not implemented yet/i);
  assert.doesNotMatch(`${connection.summary} ${connection.description}`, /approval/i);
});

test("security renders implemented settings instead of placeholders", () => {
  const source = readFileSync(new URL("./settings.ts", import.meta.url), "utf8");

  assert.match(source, /case "security": return renderSecurityPage\(props\);/);
  assert.doesNotMatch(source, /sessions: "Session defaults/);
  assert.doesNotMatch(source, /security: "Secrets, audit history/);
});

test("appearance exposes OpenClaw accent presets and a custom color", () => {
  const result = renderedText(
    renderSettingsMainContent({
      page: "appearance",
      settings: DEFAULT_SETTINGS,
      appearance: { ...DEFAULT_DEVICE_APPEARANCE, accent: "#ff8066" },
      previews: [],
      variant: "dark",
      themeId: "claw",
    } as unknown as SettingsProps),
  );

  for (const accent of ACCENTS) {
    assert.match(result, new RegExp(accent.label));
    if (accent.value) {
      assert.match(result, new RegExp(accent.value));
    }
  }
  assert.match(result, /<hui-color-field label="Custom accent color"/);
  assert.match(result, /\.value=#ff8066/);
  assert.doesNotMatch(result, /type="color"/);
  // The value carries its test id through the helper's attribute slot, which a recorded template does not spell out
  // (e2e/tests/set/accent.e2e.ts reads it), so the page proves both halves: it passes the id and draws the label.
  assert.match(
    readFileSync(new URL("./settings.ts", import.meta.url), "utf8"),
    /renderSettingsValue\(preset\?\.label \?\? "Custom color", \{ testId: "settings-current-accent" \}\)/u,
  );
  assert.match(result, /settings-row__value[\s\S]{0,120}?>Coral</u);
});

test("app and settings share the shell's narrow drawer breakpoint", () => {
  const css = readFileSync(new URL("../styles/app.css", import.meta.url), "utf8");
  const settingsSource = readFileSync(new URL("./settings.ts", import.meta.url), "utf8");
  const shellCss = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");
  const workspaceCss = readFileSync(new URL("../styles/openclaw-workspaces.css", import.meta.url), "utf8");
  assert.ok(shellCss.includes(`@media ${APP_SHELL_DRAWER_MEDIA}`));
  assert.ok(workspaceCss.includes(`@media ${APP_SHELL_DRAWER_MEDIA}`));
  assert.doesNotMatch(css, /\.settings-mobile-topbar|\.settings-backdrop|\.settings-sidebar__drawer/u);
  assert.doesNotMatch(css, /\.settings-mobile-topbar|\.settings-backdrop|\.settings-sidebar__drawer/u);
  assert.doesNotMatch(settingsSource, /matchMedia\(APP_SHELL_DRAWER_MEDIA\)|matchMedia\("\(max-width: 768px\)"\)/);
  assert.doesNotMatch(workspaceCss, /\.settings-shell/u);
});

test("navigation drawer makes main inert and clears it before returning focus", () => {
  const attributes = new Map<string, string>();
  const sequence: string[] = [];
  const trigger = {
    setAttribute(name: string, value: string) {
      attributes.set(name, value);
    },
    focus() {
      sequence.push("focus-trigger");
    },
  };
  const main = {
    toggleAttribute(name: string, force: boolean) {
      sequence.push(`${force ? "set" : "clear"}-${name}`);
      return force;
    },
  };
  const sidebar = {
    dataset: {} as DOMStringMap,
    querySelector(selector: string) {
      return selector === ".topbar" ? trigger : null;
    },
    parentElement: {
      querySelector(selector: string) {
        return selector === ".main" ? main : null;
      },
    },
  } as unknown as HTMLElement;
  const narrow = controlledMedia();

  setNavigationDrawer(sidebar, true, false, narrow.media);
  assert.equal(sidebar.dataset.open, "true");
  assert.equal(attributes.get("aria-expanded"), "true");
  assert.equal(attributes.get("aria-label"), "Close navigation");
  assert.deepEqual(sequence, ["set-inert"]);

  setNavigationDrawer(sidebar, false, true);
  assert.equal(sidebar.dataset.open, "false");
  assert.equal(attributes.get("aria-expanded"), "false");
  assert.equal(attributes.get("aria-label"), "Open navigation");
  assert.deepEqual(sequence, ["set-inert", "clear-inert", "focus-trigger"]);
});

test("only Agents and Bots keep the phone drawer open when the rail is tapped", () => {
  assert.equal(railKeepsDrawer("agents"), true, "the brand and Agents swap the sidebar's list");
  assert.equal(railKeepsDrawer("bots"), true, "Bots swaps it too");
  for (const destination of ["page", "extension", "settings"] as const) {
    assert.equal(railKeepsDrawer(destination), false, `${destination} draws a page in main and closes the drawer`);
  }
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  const rail = source.slice(source.indexOf("function renderRail"), source.indexOf("function renderSidebarHeader"));
  // The brand and Agents open the same destination, so both links read the rule the same way.
  assert.equal(rail.split('railLink(event, props.onOpenAgents, railKeepsDrawer("agents"))').length - 1, 2);
  assert.match(rail, /railLink\(event, props\.onOpenBots, railKeepsDrawer\("bots"\)\)/u);
  assert.match(rail, /railLink\(event, \(\) => props\.onOpenPage\(page\), railKeepsDrawer\("page"\)\)/u);
  assert.match(rail, /railLink\(event, \(\) => props\.onOpenExtensionPage\(page\.id\), railKeepsDrawer\("extension"\)\)/u);
  assert.match(rail, /railLink\(event, props\.onOpenSettings, railKeepsDrawer\("settings"\)\)/u);
});

test("a rail link that swaps the sidebar leaves the open drawer alone, while a page destination closes it", () => {
  class FakeElement {}
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  try {
    const attributes = new Map<string, string>();
    const trigger = { setAttribute: (name: string, value: string) => attributes.set(name, value), focus: () => undefined };
    const sidebar = {
      dataset: { open: "true" } as DOMStringMap,
      closest: (selector: string) => selector === ".app-shell" ? shell : null,
      querySelector: () => null,
      parentElement: null,
    };
    const shell = {
      querySelector(selector: string) {
        if (selector === ".sidebar") return sidebar;
        return null;
      },
      querySelectorAll(selector: string) {
        return selector === ".topbar-nav-toggle" ? [trigger] : [];
      },
      toggleAttribute: () => true,
    };
    const calls: string[] = [];
    const click = (destination: Parameters<typeof railKeepsDrawer>[0], init: Partial<MouseEvent> = {}) => {
      const currentTarget = new FakeElement();
      Object.assign(currentTarget, { closest: (selector: string) => selector === ".app-shell" ? shell : null });
      const event = {
        button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
        currentTarget, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; },
        ...init,
      };
      railLink(event as unknown as MouseEvent, () => { calls.push(destination); }, railKeepsDrawer(destination));
      return event;
    };
    const agents = click("agents");
    assert.equal(agents.defaultPrevented, true, "the app handles the navigation");
    assert.equal(sidebar.dataset.open, "true", "Agents swaps the sidebar, so the phone drawer stays open");
    const bots = click("bots");
    assert.equal(bots.defaultPrevented, true);
    assert.equal(sidebar.dataset.open, "true", "Bots swaps the sidebar too");
    // A modifier click keeps the browser's own link behaviour: no navigation and no drawer change.
    const modified = click("bots", { ctrlKey: true });
    assert.equal(modified.defaultPrevented, false);
    assert.equal(sidebar.dataset.open, "true");
    const settings = click("settings");
    assert.equal(settings.defaultPrevented, true);
    assert.equal(sidebar.dataset.open, "false", "Settings draws a page in main, so the drawer closes");
    assert.equal(attributes.get("aria-label"), "Open navigation");
    assert.deepEqual(calls, ["agents", "bots", "settings"]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("the sidebar's data-open is static so a re-render never closes an open drawer", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  assert.match(source, new RegExp(`data-open="${String(SHELL_DRAWER_DEFAULT_OPEN)}"`, "u"), "the aside ships closed as a plain attribute");
  assert.doesNotMatch(source, /data-open=\$\{/u, "a Lit binding would rewrite it on every render");
});

test("syncNavigationDrawerControls tells freshly rendered controls an open drawer is open without moving focus", () => {
  const inert: boolean[] = [];
  const marks: boolean[] = [];
  const toggle = () => ({
    attributes: new Map<string, string>(),
    focused: 0,
    setAttribute(name: string, value: string) { this.attributes.set(name, value); },
    focus() { this.focused += 1; },
  });
  const chatPane = toggle();
  const topbar = toggle();
  const main = { toggleAttribute: (_name: string, force: boolean) => { inert.push(force); return force; } };
  const notice = { toggleAttribute: (_name: string, force: boolean) => { inert.push(force); return force; } };
  let chatPanePresent = true;
  const shell = {
    querySelector(selector: string) {
      return selector === ".main" ? main : null;
    },
    querySelectorAll(selector: string) {
      if (selector === ".chat-pane__nav-toggle") return chatPanePresent ? [chatPane] : [];
      if (selector === ".topbar-nav-toggle") return [topbar];
      return [];
    },
    toggleAttribute: (name: string, force: boolean) => {
      if (name === "data-hui-drawer-open") marks.push(force);
      return force;
    },
  };
  const sidebar = {
    dataset: { open: "true" } as DOMStringMap,
    closest(selector: string) {
      if (selector === ".app-shell") return shell;
      if (selector === ".hui-application") {
        return { querySelector: (query: string) => query === ":scope > .hui-update-notice" ? notice : null };
      }
      return null;
    },
    querySelector: () => null,
    focus() { throw new Error("a re-sync must not focus the sidebar"); },
  } as unknown as HTMLElement;

  syncNavigationDrawerControls(sidebar);
  assert.equal(chatPane.attributes.get("aria-expanded"), "true", "the chat pane's toggle leads, as in setNavigationDrawer");
  assert.equal(chatPane.attributes.get("aria-label"), "Close navigation");
  assert.equal(topbar.attributes.get("aria-expanded"), "true", "every toggle in the shell says the drawer is open");
  assert.equal(topbar.attributes.get("aria-label"), "Close navigation", "including the topbar one a route hides behind the chat's");
  assert.deepEqual(inert, [true, true], "main and the update notice are unreachable behind the drawer");
  assert.equal(chatPane.focused + topbar.focused, 0, "no focus moves");
  assert.equal(sidebar.dataset.open, "true", "the open drawer stays open");

  // A closed drawer normalizes every trigger to closed in the same sync.
  sidebar.dataset.open = "false";
  syncNavigationDrawerControls(sidebar);
  assert.equal(chatPane.attributes.get("aria-expanded"), "false");
  assert.equal(chatPane.attributes.get("aria-label"), "Open navigation");
  assert.equal(topbar.attributes.get("aria-expanded"), "false", "no trigger keeps a stale open state");
  assert.equal(topbar.attributes.get("aria-label"), "Open navigation");
  assert.deepEqual(inert, [true, true, false, false]);
  assert.deepEqual(marks, [true, false], "the shell's marker follows the drawer the re-sync was given");
  assert.equal(chatPane.focused + topbar.focused, 0, "a closed normalization moves no focus either");

  // With only the topbar toggle in the shell, the chat pane's is not touched.
  chatPanePresent = false;
  chatPane.attributes.clear();
  sidebar.dataset.open = "true";
  syncNavigationDrawerControls(sidebar);
  assert.equal(chatPane.attributes.size, 0, "a toggle the shell does not hold is not told");
  assert.equal(topbar.attributes.get("aria-expanded"), "true");
  assert.equal(topbar.attributes.get("aria-label"), "Close navigation");
});

test("a drawer closed after a board swapped its toggle resets the topbar one too, so no route shows a stale Close navigation", () => {
  const focused: string[] = [];
  const toggle = (name: string) => {
    const attributes = new Map<string, string>();
    return {
      attributes,
      setAttribute(key: string, value: string) { attributes.set(key, value); },
      focus() { focused.push(name); },
    };
  };
  const chatPane = toggle("chat-pane");
  const topbar = toggle("topbar");
  let chatPanePresent = false;
  const main = { toggleAttribute: () => true };
  const shell = {
    querySelector(selector: string) {
      return selector === ".main" ? main : null;
    },
    querySelectorAll(selector: string) {
      if (selector === ".chat-pane__nav-toggle") return chatPanePresent ? [chatPane] : [];
      if (selector === ".topbar-nav-toggle") return [topbar];
      return [];
    },
    toggleAttribute: () => true,
  };
  const sidebar = {
    dataset: {} as DOMStringMap,
    closest: (selector: string) => selector === ".app-shell" ? shell : null,
    querySelector: () => null,
    parentElement: null,
  } as unknown as HTMLElement;
  const narrow = controlledMedia();
  const state = (button: { attributes: Map<string, string> }) => `${button.attributes.get("aria-label")} ${button.attributes.get("aria-expanded")}`;

  // On the home route the topbar toggle is the only one: it opens the drawer.
  setNavigationDrawer(sidebar, true, false, narrow.media);
  assert.equal(state(topbar), "Close navigation true");

  // Tapping Bots on the rail keeps the drawer open while the board draws its own toggle and a render re-syncs.
  chatPanePresent = true;
  syncNavigationDrawerControls(sidebar);
  assert.equal(state(chatPane), "Close navigation true");
  assert.equal(state(topbar), "Close navigation true", "the hidden topbar toggle follows the open drawer");

  // Tapping outside on the board closes the drawer: every trigger closes, and focus returns to the chat's toggle.
  setNavigationDrawer(sidebar, false, true, narrow.media);
  assert.equal(state(chatPane), "Open navigation false");
  assert.equal(state(topbar), "Open navigation false", "the topbar toggle the route hid is reset with the drawer");
  assert.deepEqual(focused, ["chat-pane"]);

  // Back on a route where the topbar toggle is the visible one, a render's sync keeps it closed: no stale Close.
  chatPanePresent = false;
  sidebar.dataset.open = "false";
  syncNavigationDrawerControls(sidebar);
  assert.equal(state(topbar), "Open navigation false");
  assert.equal(state(chatPane), "Open navigation false");

  // With only the topbar toggle, closing returns focus to it.
  setNavigationDrawer(sidebar, true, false, narrow.media);
  setNavigationDrawer(sidebar, false, true, narrow.media);
  assert.deepEqual(focused, ["chat-pane", "topbar"]);
});

test("the shell marks an open drawer and clears the mark when it closes, so a render can check it in one read", () => {
  const marks: boolean[] = [];
  const shell = {
    querySelector: () => null,
    querySelectorAll: () => [],
    toggleAttribute: (name: string, force: boolean) => {
      if (name === "data-hui-drawer-open") marks.push(force);
      return force;
    },
  };
  const sidebar = {
    dataset: {} as DOMStringMap,
    closest: (selector: string) => selector === ".app-shell" ? shell : null,
    querySelector: () => null,
    parentElement: null,
  } as unknown as HTMLElement;
  const narrow = controlledMedia();

  setNavigationDrawer(sidebar, true, false, narrow.media);
  assert.deepEqual(marks, [true], "opening the drawer marks the shell it sits in");
  setNavigationDrawer(sidebar, false, true);
  assert.deepEqual(marks, [true, false], "closing it clears the mark in the same transaction");
  sidebar.dataset.open = "true";
  syncNavigationDrawerControls(sidebar);
  assert.deepEqual(marks, [true, false, true], "a render's re-sync keeps the mark in step with the drawer");
  sidebar.dataset.open = "false";
  syncNavigationDrawerControls(sidebar);
  assert.deepEqual(marks, [true, false, true, false]);
});

test("a back press closes the narrow drawer and leaves a wide sidebar alone", () => {
  const narrow = controlledMedia(true);
  vi.stubGlobal("matchMedia", () => narrow.media);
  const attributes = new Map<string, string>();
  let focused = 0;
  const trigger = { setAttribute: (name: string, value: string) => attributes.set(name, value), focus: () => { focused += 1; } };
  const sidebar = {
    dataset: {} as DOMStringMap,
    querySelector: () => trigger,
  } as unknown as HTMLElement;
  const root = { querySelector: (selector: string) => (selector === '.sidebar[data-open="true"]' && sidebar.dataset.open === "true" ? sidebar : null) } as unknown as ParentNode;

  assert.equal(closeNavigationDrawerOnBack(root), false, "nothing is open: the press falls through to the next thing");

  sidebar.dataset.open = "true";
  assert.equal(closeNavigationDrawerOnBack(root), true);
  assert.equal(sidebar.dataset.open, "false", "the drawer is closed, the way Escape closes it");
  assert.equal(attributes.get("aria-expanded"), "false");
  assert.equal(focused, 1, "focus goes back to the toggle that opened it");

  // A wide layout keeps its sidebar: there is no drawer to close, so back belongs to something else.
  sidebar.dataset.open = "true";
  const wide = controlledMedia(false);
  vi.stubGlobal("matchMedia", () => wide.media);
  assert.equal(closeNavigationDrawerOnBack(root), false);
  assert.equal(sidebar.dataset.open, "true");
});

test("app drawer closes and releases its media listener when the layout becomes desktop", () => {
  const attributes = new Map<string, string>();
  const inertStates: boolean[] = [];
  const narrow = controlledMedia();
  const sidebar = {
    dataset: {} as DOMStringMap,
    querySelector() {
      return { setAttribute: (name: string, value: string) => attributes.set(name, value) };
    },
    parentElement: {
      querySelector() {
        return { toggleAttribute: (_name: string, force: boolean) => inertStates.push(force) };
      },
    },
  } as unknown as HTMLElement;

  setNavigationDrawer(sidebar, true, false, narrow.media);
  assert.equal(narrow.listenerCount(), 1);
  narrow.setMatches(false);

  assert.equal(sidebar.dataset.open, "false");
  assert.equal(attributes.get("aria-expanded"), "false");
  assert.deepEqual(inertStates, [true, false]);
  assert.equal(narrow.listenerCount(), 0);
});

test("the mobile drawer makes the global update notice inert until closed", () => {
  const states: boolean[] = [];
  const queried: string[] = [];
  const notice = { toggleAttribute: (_name: string, value: boolean) => states.push(value) };
  const sidebar = {
    dataset: {},
    closest: (selector: string) => selector === ".hui-application" ? { querySelector: (query: string) => { queried.push(query); return notice; } } : null,
    querySelector: () => null,
  } as unknown as HTMLElement;
  const narrow = controlledMedia();
  setNavigationDrawer(sidebar, true, false, narrow.media);
  setNavigationDrawer(sidebar, false, false);
  assert.deepEqual(states, [true, false]);
  assert.deepEqual(queried, [":scope > .hui-update-notice", ":scope > .hui-update-notice"]);
});

test("session link names retain upstream single-line navigation semantics", () => {
  const row = session("progress", "Build", "Frontend", { status: "idle", progress: {
    markdown: "Review is pending", steps: [
      { step: "Implement", status: "completed" }, { step: "Review", status: "in_progress" },
    ],
  } });
  assert.equal(sessionAccessibleName(row), "Build, status idle, tool pi");
  // The name carries the status and the tool, then only the marks the row adds to it.
  assert.equal(sessionAccessibleName({ ...row, pinned: true }), "Build, status idle, tool pi, pinned");
});

function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, i) => part + markup(template.values[i])).join("");
  }
  if (value && typeof value === "object" && "_$litDirective$" in value && "values" in value) {
    const values = (value as { values: unknown[] }).values;
    const [items, , template] = values;
    if (Array.isArray(items) && typeof template === "function") return markup(items.map((item, index) => (template as (item: unknown, index: number) => unknown)(item, index)));
    return markup(values);
  }
  return ["string", "number", "boolean"].includes(typeof value) ? String(value) : "";
}

/** The handlers a rendered view binds to one template attribute, in render order. */
function handlers(value: unknown, attribute: string): ((event: { preventDefault(): void }) => void)[] {
  const found: ((event: { preventDefault(): void }) => void)[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (node && typeof node === "object" && "strings" in node && "values" in node) {
      const template = node as { strings: readonly string[]; values: unknown[] };
      template.strings.forEach((part, index) => {
        const bound = template.values[index];
        if (part.includes(attribute) && typeof bound === "function") found.push(bound as (event: { preventDefault(): void }) => void);
        visit(bound);
      });
      return;
    }
    if (node && typeof node === "object" && "_$litDirective$" in node && "values" in node) {
      const [items, , render] = (node as { values: unknown[] }).values;
      if (Array.isArray(items) && typeof render === "function") {
        items.forEach((item, index) => visit((render as (item: unknown, index: number) => unknown)(item, index)));
      }
    }
  };
  visit(value);
  return found;
}

function sidebar(count: number, open = "", tab: "agents" | "bots" = "agents", loading = false): string {
  const sessions = Array.from({ length: count }, (_, index) => session(`s${index}`, `Session ${index}`, "Work"));
  if (open) sessions.push(session(open, "Open", "Work"));
  const data = {
    view: "home", pages: HUI_PAGES, extensionPages: [], activeExtensionPageId: "", onOpenExtensionPage: () => undefined, selectedSessionId: "", splitSessionId: "", groups: [{ label: "Work", sessions }],
    draftSessionIds: new Set(), collapsed: new Set(), toggledSessionTrees: new Set(), loading, error: "",
    importNote: "", importFailed: false, search: "", sessionOptions: DEFAULT_SIDEBAR_SESSION_OPTIONS, menuFor: open,
    groupMenuFor: "", draggingSessionId: "", sessionDropTarget: "", sessionMovePendingId: "", draggingGroup: "",
    groupDropTarget: undefined, groupReorderPending: false,
    bots: { tab, search: "", workers: [], creating: false, roster: { bots: [] } },
    gateways: GATEWAYS,
  };
  return markup(renderSidebar(data as unknown as Parameters<typeof renderSidebar>[0]));
}

/** The Agents list as rendered, with the roster and the bot opener the shell hands it for a row's creator face. */
function sidebarView(sessions: SessionView[], bots: BotView[], onOpenBot?: (botId: string) => void) {
  return renderSidebar({
    view: "home", pages: HUI_PAGES, extensionPages: [], activeExtensionPageId: "", onOpenExtensionPage: () => undefined,
    selectedSessionId: "", splitSessionId: "", groups: [{ label: "Work", sessions }],
    draftSessionIds: new Set(), collapsed: new Set(), toggledSessionTrees: new Set(), loading: false, error: "",
    importNote: "", importFailed: false, search: "", sessionOptions: DEFAULT_SIDEBAR_SESSION_OPTIONS, menuFor: "",
    groupMenuFor: "", draggingSessionId: "", sessionDropTarget: "", sessionMovePendingId: "", draggingGroup: "",
    groupDropTarget: undefined, groupReorderPending: false,
    bots: { tab: "agents", search: "", workers: [], creating: false, roster: { bots } },
    gateways: GATEWAYS,
    ...(onOpenBot ? { onOpenBot } : {}),
  } as unknown as Parameters<typeof renderSidebar>[0]);
}

/** The handler bound to `@click` on the innermost template whose own markup holds `marker`. */
function clickHandler(value: unknown, marker: string): ((event: MouseEvent) => void) | undefined {
  if (Array.isArray(value)) return value.map((item) => clickHandler(item, marker)).find(Boolean);
  if (!value || typeof value !== "object" || !("strings" in value) || !("values" in value)) return undefined;
  const { strings, values } = value as { strings: readonly string[]; values: unknown[] };
  const child = values.map((item) => clickHandler(item, marker)).find(Boolean);
  if (child) return child;
  if (!strings.join("").includes(marker)) return undefined;
  const at = strings.findIndex((part) => part.endsWith("@click="));
  return at >= 0 ? values[at] as (event: MouseEvent) => void : undefined;
}

const CAPTAIN = { id: "bot-ada", handle: "ada", name: "Ada", group: "Work", captain: true, avatar: { emoji: "🦊" }, status: "idle" } as unknown as BotView;
const STARTED_BY_CAPTAIN = session("made", "Started by a Captain", "Work", { createdBy: { id: "bot-ada", handle: "ada", name: "Ada" } });

test("a session row draws its actions menu only once it opens, so a long list stays light", () => {
  const elements = (text: string) => text.match(/<[a-z][\w-]*/gu)?.length ?? 0;
  const closed = sidebar(100);
  const perRow = (elements(sidebar(200)) - elements(closed)) / 100;
  assert.doesNotMatch(closed, /value="pin"/u, "a closed row's menu has no items");
  assert.ok(perRow > 5 && perRow <= 40, `each session row draws ${perRow} elements; draw what a row only shows on demand when it is asked for`);
  assert.equal(sidebar(100, `open-${crypto.randomUUID()}`).split('value="pin"').length - 1, 1, "the open row's menu has its items");
});

test("a group with a Captain draws that Captain in its header as the one link to its chat", () => {
  const opened: string[] = [];
  const view = sidebarView([STARTED_BY_CAPTAIN], [CAPTAIN], (botId: string) => opened.push(botId));
  const rendered = markup(view);
  // The header owns it: after the group label and before the new-session control, so it reads as part of the group.
  const label = rendered.indexOf("sidebar-recent-sessions__label-text");
  const captain = rendered.indexOf('class="session-group__captain"');
  const plus = rendered.indexOf("New session in WORK");
  assert.ok(label >= 0 && captain > label, "the Captain sits after the group label");
  assert.ok(plus > captain, "and before the new-session and menu controls");
  const control = rendered.match(/<a\s+href=\/bots\/bot-ada\b[\s\S]*?<\/a>/u)?.[0] ?? "";
  assert.match(control, /data-testid="session-group-captain"/u);
  assert.match(control, /aria-label=Open Ada's chat/u, "the face's link is named for the chat it opens");
  assert.match(control, /bot-avatar--emoji/u, "the header draws the Captain's own face");
  assert.match(control, /\ud83e\udd8a/u, "the face is the Captain's own mark");
  assert.match(control, /aria-hidden="true"/u, "the face stays decorative: the link carries the name");
  // One control per group replaces the mark every bot-started row used to draw.
  assert.doesNotMatch(rendered, /session-row-creator/u, "no row carries a bot mark any more");
  assert.equal(rendered.split('class="session-group__captain"').length - 1, 1, "one Captain link per group");

  // It matches the ＋ and ⋯ beside it, and grows where the pointer is a finger.
  const styles = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");
  assert.match(styles, /\.session-group__captain \{[^}]*?width: 24px;[^}]*?height: 24px;/u, "the target fills the header's own line");
  assert.match(styles, /\.session-group__captain \.bot-avatar--face hui-bot-face \{ --bot-face-size: 18px; \}/u, "a face draws at 18px");
  assert.match(styles, /\.session-group__captain \.bot-avatar--emoji \{ width: 18px; height: 18px; margin: 0; font-size: 11px; \}/u, "an emoji tile reads at that same 18px");
  assert.match(styles, /@media \(hover: none\), \(pointer: coarse\) \{\s*\.app-shell \.session-group__captain \{ width: 32px; height: 32px; \}/u, "and 32px on a phone");
  assert.match(styles, /\.sidebar-session-group-actions svg:not\(\.bot-face\)/u, "the header's 14px icon size never squashes the face drawn beside it");
  assert.doesNotMatch(styles, /session-row-creator/u, "the row's old mark is gone from the stylesheet too");

  // One click on the face opens the Captain's chat and never a session.
  const click = clickHandler(view, 'class="session-group__captain"');
  assert.equal(typeof click, "function", "the face binds its own click handler");
  vi.stubGlobal("HTMLElement", class {});
  let prevented = false;
  try {
    click!({ button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, preventDefault: () => { prevented = true; } } as unknown as MouseEvent);
  } finally {
    vi.unstubAllGlobals();
  }
  assert.equal(prevented, true, "the face does not let the browser leave the app");
  assert.deepEqual(opened, ["bot-ada"], "the click opens the Captain's chat");
});

test("a group without a Captain draws no face, and neither does a bot the operator only filed under one", () => {
  // The roster's Captain belongs to another group, so this one has none.
  const other = { ...CAPTAIN, group: "Elsewhere" } as unknown as BotView;
  const rendered = markup(sidebarView([STARTED_BY_CAPTAIN], [other], () => undefined));
  assert.doesNotMatch(rendered, /session-group-captain|session-row-creator|bot-avatar/u);
  assert.match(rendered, /href=\/sessions\/made\b/u, "the row still opens the session itself");
  // A bot filed under the group without the Captain role is not the group's Captain.
  const helper = { ...CAPTAIN, captain: undefined } as unknown as BotView;
  assert.doesNotMatch(markup(sidebarView([STARTED_BY_CAPTAIN], [helper], () => undefined)), /session-group-captain|bot-avatar/u);
});

test("without a bot opener the header draws no Captain", () => {
  const rendered = markup(sidebarView([STARTED_BY_CAPTAIN], [CAPTAIN]));
  assert.doesNotMatch(rendered, /session-group-captain|bot-avatar/u);
});

test("an archived Captain leaves its group without one", () => {
  const archived = { ...CAPTAIN, group: "Work", archived: true } as unknown as BotView;
  const rendered = markup(sidebarView([STARTED_BY_CAPTAIN], [archived], () => undefined));
  assert.doesNotMatch(rendered, /session-group-captain|bot-avatar/u);
});

test("the roster is indexed once per render, never searched per group", () => {
  const source = readFileSync(new URL("./shell.ts", import.meta.url), "utf8");
  assert.equal(source.split("captainsByGroup(").length - 1, 2, "one definition, one call: the render that owns the list builds it");
  assert.match(source, /function groupSection\(group: SidebarSessionGroup, props: ShellProps, captains: ReadonlyMap<string, BotView>, filtering: boolean\)/u, "the index is threaded down to the groups");
  assert.match(source, /const captains = captainsByGroup\(props\.bots\.roster\.bots\);/u, "built from the roster the shell already holds");
  assert.doesNotMatch(source, /roster\.bots\.find|\.roster\.bots\s*\.filter/u, "a group never searches the roster");
  assert.doesNotMatch(source, /botsById/u, "no row receives the roster at all");
});

test("the session list draws placeholder rows until its first read answers", () => {
  const loading = sidebar(0, "", "agents", true);
  assert.match(loading, /role="status" aria-label="Loading sessions…"/u);
  assert.equal(loading.split('class="sidebar-placeholder__row"').length - 1, 6, "the placeholder keeps the list's shape");
  assert.doesNotMatch(loading, /sidebar-list__note/u, "no loading note stands beside the placeholder");
  assert.doesNotMatch(sidebar(2), /sidebar-placeholder/u, "rows replace the placeholder");
});

test("a parent opened on its own keeps its subagents folded until its disclosure opens the tree", () => {
  const tree = (selectedId: string, toggled: string[] = []): string => markup(renderSidebar({
    view: "home", pages: HUI_PAGES, extensionPages: [], activeExtensionPageId: "", onOpenExtensionPage: () => undefined,
    selectedSessionId: selectedId, splitSessionId: "",
    groups: [{ label: "Work", sessions: [session("parent", "Parent task", "Work"), session("child", "Child task", "Work", { parentId: "parent" }) ] }],
    draftSessionIds: new Set(), collapsed: new Set(), toggledSessionTrees: new Set(toggled), loading: false, error: "",
    importNote: "", importFailed: false, search: "", sessionOptions: DEFAULT_SIDEBAR_SESSION_OPTIONS, menuFor: "",
    groupMenuFor: "", draggingSessionId: "", sessionDropTarget: "", sessionMovePendingId: "", draggingGroup: "",
    groupDropTarget: undefined, groupReorderPending: false,
    bots: { tab: "agents", search: "", workers: [], creating: false, roster: { bots: [] } },
    gateways: GATEWAYS,
  } as unknown as Parameters<typeof renderSidebar>[0]));

  // The open parent shows no subagent row: its disclosure is the only thing that opens the tree.
  const parentOpen = tree("parent");
  assert.match(parentOpen, /aria-current=true/u, "the parent is the open chat");
  assert.match(parentOpen, /class="session-tree-toggle"\s+aria-label=Expand subagents of Parent task\s+aria-expanded=false\s+@click=/u);
  assert.doesNotMatch(parentOpen, /Child task/u, "opening the parent is not an opening of its subagents");

  // Its own choice opens the whole subtree, and the button now offers to fold it again.
  const unfolded = tree("parent", ["parent"]);
  assert.match(unfolded, /aria-label=Collapse subagents of Parent task\s+aria-expanded=true/u);
  assert.match(unfolded, />Child task</u);

  // Loading or opening the subagent itself shows the path down to it.
  const childOpen = tree("child");
  assert.match(childOpen, /aria-current=true[^]{0,120}Child task/u, "the subagent is the open chat");
  assert.match(childOpen, /aria-label=Collapse subagents of Parent task\s+aria-expanded=true/u);
  assert.match(childOpen, />Child task</u);
  // A row without children has no disclosure to offer.
  const childRow = childOpen.slice(childOpen.indexOf("data-session-id=child"));
  assert.ok(childRow.length < childOpen.length, "the subagent's own row is drawn");
  assert.doesNotMatch(childRow, /session-tree-toggle/u);
});

test("the session tree is the library's, nested by depth and folded by the projection", () => {
  const rendered = (toggled: string[] = []): string => markup(renderSidebar({
    view: "home", pages: HUI_PAGES, extensionPages: [], activeExtensionPageId: "", onOpenExtensionPage: () => undefined,
    selectedSessionId: "parent", splitSessionId: "",
    groups: [{ label: "Work", sessions: [session("parent", "Parent task", "Work"), session("child", "Child task", "Work", { parentId: "parent" })] }],
    draftSessionIds: new Set(), collapsed: new Set(), toggledSessionTrees: new Set(toggled), loading: false, error: "",
    importNote: "", importFailed: false, search: "", sessionOptions: DEFAULT_SIDEBAR_SESSION_OPTIONS, menuFor: "",
    groupMenuFor: "", draggingSessionId: "", sessionDropTarget: "", sessionMovePendingId: "", draggingGroup: "",
    groupDropTarget: undefined, groupReorderPending: false,
    bots: { tab: "agents", search: "", workers: [], creating: false, roster: { bots: [] } },
    gateways: GATEWAYS,
  } as unknown as Parameters<typeof renderSidebar>[0]));

  // The rows are the library's tree items, named and seeded with the open session, and the library keeps expansion to the
  // keys and the toggle: a press on a parent row opens it, as it always did.
  assert.match(rendered(), /class="session-group__rows sidebar-recent-sessions__list"/u);
  assert.match(rendered(), /<hui-tree-view/u, "the marker that downloads the tree wraps the rows");
  assert.match(rendered(), /<ui-tree aria-label=Work/u);
  assert.match(rendered(), /current=parent/u, "the open session seeds the tree's tab stop");
  assert.match(rendered(), /expand-on-press="false"/u, "a press on a parent row opens it instead of folding it");
  assert.match(rendered(), /<ui-tree-item value=parent \?branch=true/u, "a parent is a branch even while it is folded");
  // A folded branch renders none of its children; the toggle is the only thing that opens it.
  assert.doesNotMatch(rendered(), /Child task/u);
  // Opened, the child is nested in the parent's group, so the library reads its level.
  assert.match(rendered(["parent"]), /<ui-tree-group><ui-tree-item value=child \?branch=false/u);
  assert.match(rendered(["parent"]), /\.expanded=parent/);
});

test("a right click on a session row asks for the actions menu its button opens", () => {
  const menus: string[] = [];
  const selected: string[] = [];
  const view = renderSidebar({
    view: "home", pages: HUI_PAGES, extensionPages: [], activeExtensionPageId: "", onOpenExtensionPage: () => undefined, selectedSessionId: "other", splitSessionId: "",
    groups: [{ label: "Work", sessions: [session("ctx", "Build", "Work")] }],
    draftSessionIds: new Set(), collapsed: new Set(), toggledSessionTrees: new Set(), loading: false, error: "",
    importNote: "", importFailed: false, search: "", sessionOptions: DEFAULT_SIDEBAR_SESSION_OPTIONS, menuFor: "",
    groupMenuFor: "", draggingSessionId: "", sessionDropTarget: "", sessionMovePendingId: "", draggingGroup: "",
    groupDropTarget: undefined, groupReorderPending: false,
    bots: { tab: "agents", search: "", workers: [], creating: false, roster: { bots: [] } },
    gateways: GATEWAYS,
    onToggleMenu: (id: string) => menus.push(id),
    onSelectSession: (row: SessionView) => selected.push(row.id),
  } as unknown as Parameters<typeof renderSidebar>[0]);
  const [contextmenu] = handlers(view, "@contextmenu=");
  assert.equal(typeof contextmenu, "function", "a session row answers a right click");
  let prevented = false;
  contextmenu!({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true, "the browser's own link menu does not open");
  assert.deepEqual(menus, ["ctx"], "the right click opens the row's actions menu");
  assert.deepEqual(selected, [], "a right click never opens the session");
});

test("an enabled extension page is a primary destination with its own icon", () => {
  const rendered = markup(renderSidebar({
    view: "surface", activePage: undefined, activeExtensionPageId: "hello",
    pages: HUI_PAGES, extensionPages: [{ id: "hello", title: "Hello page", icon: "github" }],
    onOpenExtensionPage: () => undefined, selectedSessionId: "", splitSessionId: "", groups: [],
    draftSessionIds: new Set(), collapsed: new Set(), toggledSessionTrees: new Set(), loading: false, error: "",
    importNote: "", importFailed: false, search: "", sessionOptions: DEFAULT_SIDEBAR_SESSION_OPTIONS,
    menuFor: "", groupMenuFor: "", draggingSessionId: "", sessionDropTarget: "", sessionMovePendingId: "",
    draggingGroup: "", groupDropTarget: undefined, groupReorderPending: false,
    bots: { tab: "agents", search: "", workers: [], creating: false, roster: { bots: [] } },
    gateways: GATEWAYS,
  } as unknown as Parameters<typeof renderSidebar>[0]));
  assert.match(rendered, /href=\/ext\/hello\b/u);
  assert.match(rendered, /aria-current=page/u);
  assert.match(rendered, /aria-label=Hello page/u);
  assert.match(rendered, /viewBox="0 0 16 16"/u, "the named icon is drawn");
});

test("the sidebar's right edge is a separator the arrow keys move, with none in the drawer", () => {
  const css = readFileSync(new URL("../styles/openclaw-shell.css", import.meta.url), "utf8");
  const handle = sidebar(1).match(/<div\s+class="sidebar-resize-handle"[\s\S]*?>/u)?.[0] ?? "";
  assert.match(handle, /role="separator"/);
  assert.match(handle, /aria-orientation="vertical"/);
  assert.match(handle, /aria-label="Resize sidebar"/);
  assert.match(handle, /tabindex="0"/);
  assert.match(handle, /aria-valuemin=200/);
  assert.match(handle, /aria-valuemax=460/);
  assert.match(handle, /aria-valuenow=258/);
  assert.match(css, /\.app-shell \.sidebar-resize-handle \{[^}]*cursor: col-resize/u);
  assert.match(css, /@media \(max-width: 900px\)[^@]*?\.app-shell \.sidebar-resize-handle \{\s*display: none;/u);
  assert.doesNotMatch(readFileSync(new URL("./settings.ts", import.meta.url), "utf8"), /class="sidebar-resize-handle"/u);
  assert.match(readFileSync(new URL("./shell.ts", import.meta.url), "utf8"), /class="sidebar-resize-handle"[\s\S]*?aria-label="Resize sidebar"[\s\S]*?@pointerdown=\$\{startSidebarResize\}[\s\S]*?@keydown=\$\{resizeSidebarWithKeys\}/u);
});
