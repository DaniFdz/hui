/**
 * HUI's client-side routes: parsing a browser path into a navigation target, building canonical paths and the
 * Settings return rules. Unknown or malformed paths resolve to Home rather than an error page.
 */
import { HUI_PAGES, type HuiPage } from "./pages.ts";

export const ROUTABLE_SETTINGS_PAGES = [
  "appearance",
  "sessions",
  "notifications",
  "connection",
  "integrations",
  "workers",
  "factory",
  "worktrees",
  "models",
  "tools",
  "tool-catalog",
  "voice",
  "skills",
  "automation",
  "plugins",
  "extensions",
  "memory",
  "security",
  "diagnostics",
] as const;

export type RoutableSettingsPage = (typeof ROUTABLE_SETTINGS_PAGES)[number];

export type NavigationTarget =
  | { kind: "home" }
  | { kind: "page"; page: HuiPage }
  /** A page contributed by an enabled gateway extension, at /ext/<id>. */
  | { kind: "extension-page"; id: string }
  | { kind: "settings"; page: RoutableSettingsPage }
  | { kind: "session"; id: string }
  /** The Bots landing: the roster is in the sidebar and main names the destination. */
  | { kind: "bots" }
  /** A bot's one permanent chat, opened from the sidebar's Bots tab. */
  | { kind: "bot"; id: string };

export type NavigationResolution = {
  target: NavigationTarget;
  /** Canonical path for replaceState when the input is invalid or non-canonical. */
  path: string;
};

const ROUTABLE_PAGES = new Map(HUI_PAGES.map((page) => [page.id, page]));
const SETTINGS_PAGES = new Set<string>(ROUTABLE_SETTINGS_PAGES);

function decodeSegment(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

/** Parse a browser pathname; anything unknown resolves to Home. */
export function resolveNavigation(pathname: string): NavigationResolution {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) {
    return { target: { kind: "home" }, path: "/" };
  }

  // Worktrees moved into Settings; keep old links working.
  if (segments.length === 1 && segments[0] === "worktrees") {
    return { target: { kind: "settings", page: "worktrees" }, path: "/settings/worktrees" };
  }

  if (segments.length === 1 && segments[0] === "bots") {
    return { target: { kind: "bots" }, path: "/bots" };
  }

  if (segments.length === 2 && segments[0] === "ext") {
    const id = decodeSegment(segments[1] ?? "");
    return id && /^[a-z][a-z0-9-]{0,31}$/u.test(id)
      ? { target: { kind: "extension-page", id }, path: navigationPath({ kind: "extension-page", id }) }
      : { target: { kind: "home" }, path: "/" };
  }

  if (segments.length === 1) {
    const page = ROUTABLE_PAGES.get(decodeSegment(segments[0] ?? "") ?? "");
    return page
      ? { target: { kind: "page", page }, path: navigationPath({ kind: "page", page }) }
      : { target: { kind: "home" }, path: "/" };
  }

  const value = segments.length === 2 ? decodeSegment(segments[1] ?? "") : undefined;
  if (!value) {
    return { target: { kind: "home" }, path: "/" };
  }

  if (segments[0] === "settings" && SETTINGS_PAGES.has(value)) {
    const page = value as RoutableSettingsPage;
    return { target: { kind: "settings", page }, path: navigationPath({ kind: "settings", page }) };
  }

  if (segments[0] === "sessions") {
    return { target: { kind: "session", id: value }, path: navigationPath({ kind: "session", id: value }) };
  }

  if (segments[0] === "bots") {
    return { target: { kind: "bot", id: value }, path: navigationPath({ kind: "bot", id: value }) };
  }

  return { target: { kind: "home" }, path: "/" };
}

export function navigationPath(target: NavigationTarget): string {
  switch (target.kind) {
    case "home":
      return "/";
    case "page":
      return `/${encodeURIComponent(target.page.id)}`;
    case "extension-page":
      return `/ext/${encodeURIComponent(target.id)}`;
    case "settings":
      return `/settings/${encodeURIComponent(target.page)}`;
    case "session":
      return `/sessions/${encodeURIComponent(target.id)}`;
    case "bots":
      return "/bots";
    case "bot":
      return `/bots/${encodeURIComponent(target.id)}`;
  }
}

/** Matches by stable id so a structurally equal page from an older HMR module still routes. */
export function isRoutablePage(page: HuiPage): boolean {
  return ROUTABLE_PAGES.has(page.id);
}

/**
 * The ask a Dashboard link names: `/dashboard?ask=<id>`, the address HUI writes when it points an operator at one
 * decision. The route's own canonicalising `replaceState` drops the query, so this is read from the address the browser
 * arrived with, before that happens. An empty or missing value names no ask.
 */
export function dashboardAskFromSearch(search: string): string | undefined {
  const ask = new URLSearchParams(search).get("ask")?.trim();
  return ask ? ask : undefined;
}

/**
 * The lane a Factory address names: `/factory?lane=<id>`. The Control Room writes that address when the operator opens
 * one lane, and the app reads it again on a reload, on Back and on Forward. An empty or missing value names no lane.
 */
export function factoryLaneFromSearch(search: string): string | undefined {
  const lane = new URLSearchParams(search).get("lane")?.trim();
  return lane ? lane : undefined;
}

/**
 * The decision a Factory address names: `/factory?lane=<id>&decision=<id>`, the address a Factory notification opens so
 * the lane and the card waiting on the operator are both in front. Empty or missing names no decision.
 */
export function factoryDecisionFromSearch(search: string): string | undefined {
  const decision = new URLSearchParams(search).get("decision")?.trim();
  return decision ? decision : undefined;
}

/**
 * The pending draft a Factory address names: `/factory?draft=<id>`, the address a draft notification opens so the
 * Control Room focuses that draft's row. Empty or missing names no draft.
 */
export function factoryDraftFromSearch(search: string): string | undefined {
  const draft = new URLSearchParams(search).get("draft")?.trim();
  return draft ? draft : undefined;
}

/** Settings opened from the app returns to that route; a direct Settings URL has no origin. */
export function settingsReturnTarget(current: NavigationTarget): NavigationTarget {
  return current.kind === "settings" ? { kind: "home" } : current;
}

/** Closing Settings consumes its history entry, so Back does not reopen it. */
export function settingsCloseNavigation(returnTarget: NavigationTarget): {
  target: NavigationTarget;
  replace: true;
} {
  return { target: returnTarget, replace: true };
}
