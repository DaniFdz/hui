import assert from "node:assert/strict";
import { test } from "vitest";
import {
  factoryDecisionFromSearch,
  factoryDraftFromSearch,
  factoryLaneFromSearch,
  navigationPath,
  isRoutablePage,
  resolveNavigation,
  ROUTABLE_SETTINGS_PAGES,
  settingsCloseNavigation,
  settingsReturnTarget,
  type NavigationTarget,
} from "./navigation.ts";
import { HUI_PAGES } from "./pages.ts";
import routes from "./navigation.fixture.json";

test("every route kind, page and settings area is covered by the production reload fixture", () => {
  const targets: { [K in Exclude<NavigationTarget["kind"], "extension-page">]: readonly Extract<NavigationTarget, { kind: K }>[] } = {
    home: [{ kind: "home" }],
    page: HUI_PAGES.map((page) => ({ kind: "page", page })),
    settings: ROUTABLE_SETTINGS_PAGES.map((page) => ({ kind: "settings", page })),
    session: [{ kind: "session", id: "fixture" }, { kind: "session", id: "4f0c2d9e-7a1b-4c3d-9e8f-0a1b2c3d4e5f" }],
    bots: [{ kind: "bots" }],
    bot: [{ kind: "bot", id: "4f0c2d9e-7a1b-4c3d-9e8f-0a1b2c3d4e5f" }, { kind: "bot", id: "scout" }, { kind: "bot", id: "4f0c bot?#" }],
  };
  assert.deepEqual(Object.values(targets).flat().map(navigationPath).sort(), [...routes.app].sort());
  for (const path of routes.app) assert.equal(resolveNavigation(path).path, path);
  for (const path of routes.files) assert.deepEqual(resolveNavigation(path), { target: { kind: "home" }, path: "/" });
});

test("an extension page is served only under /ext/<id>", () => {
  assert.deepEqual(resolveNavigation("/ext/contributions"), { target: { kind: "extension-page", id: "contributions" }, path: "/ext/contributions" });
  assert.equal(navigationPath({ kind: "extension-page", id: "contributions" }), "/ext/contributions");
  for (const path of ["/ext", "/ext/", "/ext/Bad", "/ext/a/b", "/ext/../settings"]) {
    assert.deepEqual(resolveNavigation(path), { target: { kind: "home" }, path: "/" }, path);
  }
});

test("home has a stable canonical route", () => {
  assert.deepEqual(resolveNavigation("/"), { target: { kind: "home" }, path: "/" });
});

test("every page is served at its own top-level route", () => {
  assert.equal(new Set(HUI_PAGES.map((page) => page.id)).size, HUI_PAGES.length);
  for (const page of HUI_PAGES) {
    const resolved = resolveNavigation(`/${page.id}`);
    assert.deepEqual(resolved, { target: { kind: "page", page }, path: `/${page.id}` }, page.id);
    assert.equal(navigationPath({ kind: "page", page }), `/${page.id}`);
  }
});

test("page routing survives a structurally equivalent page from an older HMR module", () => {
  const plugins = HUI_PAGES.find((page) => page.id === "plugins");
  assert.ok(plugins);
  assert.equal(isRoutablePage({ ...plugins }), true);
  assert.equal(isRoutablePage({ ...plugins, id: "not-real" }), false);
});

test("the removed capability catalogue and placeholder pages resolve home", () => {
  for (const path of ["/capabilities", "/capabilities/skills", "/chat", "/contributions", "/permissions", "/question", "/secrets", "/agents", "/dashboards"]) {
    assert.deepEqual(resolveNavigation(path), { target: { kind: "home" }, path: "/" }, path);
  }
});

test("only retained settings areas are routable", () => {
  for (const page of ROUTABLE_SETTINGS_PAGES) {
    assert.deepEqual(resolveNavigation(`/settings/${page}`), {
      target: { kind: "settings", page },
      path: `/settings/${page}`,
    });
  }
  assert.deepEqual(resolveNavigation("/settings/channels"), {
    target: { kind: "home" },
    path: "/",
  });
  assert.deepEqual(resolveNavigation("/settings/nodes"), {
    target: { kind: "home" },
    path: "/",
  });
});

test("Settings → Sessions keeps its settings address", () => {
  assert.deepEqual(resolveNavigation("/settings/sessions"), { target: { kind: "settings", page: "sessions" }, path: "/settings/sessions" });
});

test("the old Worktrees page URL opens its Settings page", () => {
  assert.deepEqual(resolveNavigation("/worktrees"), { target: { kind: "settings", page: "worktrees" }, path: "/settings/worktrees" });
});

test("session ids are encoded and decoded without changing identity", () => {
  const target = { kind: "session", id: "session id?#" } as const;
  const path = navigationPath(target);
  assert.equal(path, "/sessions/session%20id%3F%23");
  assert.deepEqual(resolveNavigation(path), { target, path });
});

test("the Bots landing is its own route", () => {
  assert.deepEqual(resolveNavigation("/bots"), { target: { kind: "bots" }, path: "/bots" });
  assert.equal(navigationPath({ kind: "bots" }), "/bots");
});

test("a bot's chat has its own route, distinct from its session's", () => {
  const target = { kind: "bot", id: "4f0c bot?#" } as const;
  const path = navigationPath(target);
  assert.equal(path, "/bots/4f0c%20bot%3F%23");
  assert.deepEqual(resolveNavigation(path), { target, path });
  assert.deepEqual(resolveNavigation("/bots/scout/"), { target: { kind: "bot", id: "scout" }, path: "/bots/scout" });
  for (const invalid of ["/bots/scout/memory", "/bots/%E0%A4%A"]) {
    assert.deepEqual(resolveNavigation(invalid), { target: { kind: "home" }, path: "/" }, invalid);
  }
  assert.deepEqual(settingsReturnTarget({ kind: "bot", id: "scout" }), { kind: "bot", id: "scout" });
});

test("unknown, malformed and overlong routes resolve to canonical home", () => {
  for (const path of [
    "/unknown",
    "/not-real",
    "/skills/extra",
    "/settings/appearance/extra",
    "/sessions/%E0%A4%A",
  ]) {
    assert.deepEqual(resolveNavigation(path), { target: { kind: "home" }, path: "/" }, path);
  }
  assert.equal(resolveNavigation("/sessions/").path, "/sessions", "a trailing slash canonicalizes to the Sessions page");
});

test("Settings returns to its app origin while a direct Settings route falls home", () => {
  const skills = HUI_PAGES.find((page) => page.id === "skills");
  assert.ok(skills);
  assert.deepEqual(settingsReturnTarget({ kind: "page", page: skills }), {
    kind: "page",
    page: skills,
  });
  assert.deepEqual(settingsReturnTarget({ kind: "session", id: "session-1" }), {
    kind: "session",
    id: "session-1",
  });
  assert.deepEqual(settingsReturnTarget({ kind: "settings", page: "models" }), {
    kind: "home",
  });
});

test("closing Settings replaces its history entry instead of pushing the origin again", () => {
  const activity = HUI_PAGES.find((page) => page.id === "activity");
  assert.ok(activity);

  const fromPage = settingsReturnTarget({ kind: "page", page: activity });
  assert.deepEqual(settingsCloseNavigation(fromPage), {
    target: { kind: "page", page: activity },
    replace: true,
  });

  const fromDirectLink = settingsReturnTarget({ kind: "settings", page: "models" });
  assert.deepEqual(settingsCloseNavigation(fromDirectLink), {
    target: { kind: "home" },
    replace: true,
  });
});

test("a Factory address names its lane, its decision and its draft, each read on its own", () => {
  assert.equal(factoryLaneFromSearch("?lane=lane-1&decision=dec-2&draft=draft-3"), "lane-1");
  assert.equal(factoryDecisionFromSearch("?lane=lane-1&decision=dec-2&draft=draft-3"), "dec-2");
  assert.equal(factoryDraftFromSearch("?lane=lane-1&decision=dec-2&draft=draft-3"), "draft-3");
  assert.equal(factoryLaneFromSearch("?lane=%20%20"), undefined);
  assert.equal(factoryDecisionFromSearch("?lane=lane-1"), undefined);
  assert.equal(factoryDraftFromSearch(""), undefined);
  assert.equal(factoryDraftFromSearch("?draft=%20draft-3%20"), "draft-3", "surrounding spaces name the same draft");
});
