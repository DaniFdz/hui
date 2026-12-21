/**
 * The Sessions page's browser-local reading state: the state segment, status, group by, group filter and table sort
 * kept in `hui.sessions-page-options`. The normalizer is pure and tolerates missing or corrupt JSON, unknown values
 * and an unavailable `localStorage`; none of these preferences reach the registry.
 */
import type { SessionStatus } from "../../api/sessions.ts";

export type SessionsPageState = "all" | "active" | "archived";
/** `starting` is never a chosen status: its sessions are the Running filter's. */
export type SessionsPageStatus = "all" | Exclude<SessionStatus, "starting">;
export type SessionsPageGroupBy = "none" | "group" | "project";
/** The Sessions table's sortable columns; no Created column exists. */
export type SessionsSortKey = "title" | "tool" | "status" | "updated" | "memory" | "startup";
/** `registry` renders the registry's own order, pinned rows included, and ignores `dir`. */
export type SessionsSort = { by: SessionsSortKey | "registry"; dir: "asc" | "desc" };

export type SessionsPageOptions = {
  state: SessionsPageState;
  status: SessionsPageStatus;
  groupBy: SessionsPageGroupBy;
  /** Registry group labels; an empty list keeps every group. */
  groups: readonly string[];
  sort: SessionsSort;
};

export const SESSIONS_PAGE_OPTIONS_KEY = "hui.sessions-page-options";

export const SESSIONS_PAGE_STATES = ["all", "active", "archived"] as const;
export const SESSIONS_PAGE_STATUSES = ["all", "running", "waiting", "idle", "error", "reconnecting", "disconnected"] as const;
export const SESSIONS_PAGE_GROUP_BYS = ["none", "group", "project"] as const;
export const SESSIONS_SORT_KEYS = ["title", "tool", "status", "updated", "memory", "startup", "registry"] as const;

/** The direction a column sorts in when its header is first clicked: newest, largest and slowest first. */
export const SESSIONS_SORT_FIRST_DIRECTION: Readonly<Record<SessionsSortKey, "asc" | "desc">> = {
  title: "asc", tool: "asc", status: "asc", updated: "desc", memory: "desc", startup: "desc",
};

export const DEFAULT_SESSIONS_PAGE_OPTIONS: Readonly<SessionsPageOptions> = {
  state: "all",
  status: "all",
  groupBy: "none",
  groups: [],
  sort: { by: "updated", dir: "desc" },
};

/** A fresh copy of the defaults, so a caller can hold one without sharing its arrays. */
function defaultSessionsPageOptions(): SessionsPageOptions {
  return { ...DEFAULT_SESSIONS_PAGE_OPTIONS, groups: [], sort: { ...DEFAULT_SESSIONS_PAGE_OPTIONS.sort } };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** Browser reading preferences only; the registry's labels and order stay intact. */
export function normalizeSessionsPageOptions(value: unknown): SessionsPageOptions {
  const raw = isRecord(value) ? value : {};
  const sortRaw = isRecord(raw["sort"]) ? raw["sort"] : {};
  const by = SESSIONS_SORT_KEYS.find((key) => key === sortRaw["by"]) ?? DEFAULT_SESSIONS_PAGE_OPTIONS.sort.by;
  const dir = sortRaw["dir"] === "asc" || sortRaw["dir"] === "desc"
    ? sortRaw["dir"]
    : by === "registry" ? DEFAULT_SESSIONS_PAGE_OPTIONS.sort.dir : SESSIONS_SORT_FIRST_DIRECTION[by];
  return {
    state: SESSIONS_PAGE_STATES.find((state) => state === raw["state"]) ?? DEFAULT_SESSIONS_PAGE_OPTIONS.state,
    status: SESSIONS_PAGE_STATUSES.find((status) => status === raw["status"]) ?? DEFAULT_SESSIONS_PAGE_OPTIONS.status,
    groupBy: SESSIONS_PAGE_GROUP_BYS.find((groupBy) => groupBy === raw["groupBy"]) ?? DEFAULT_SESSIONS_PAGE_OPTIONS.groupBy,
    groups: Array.isArray(raw["groups"])
      ? [...new Set(raw["groups"].filter((label): label is string => typeof label === "string"))]
      : [],
    sort: { by, dir },
  };
}

export function readSessionsPageOptions(): SessionsPageOptions {
  try {
    return normalizeSessionsPageOptions(JSON.parse(localStorage.getItem(SESSIONS_PAGE_OPTIONS_KEY) ?? "null"));
  } catch {
    return defaultSessionsPageOptions();
  }
}

export function writeSessionsPageOptions(options: SessionsPageOptions): void {
  try { localStorage.setItem(SESSIONS_PAGE_OPTIONS_KEY, JSON.stringify(options)); } catch { /* Keep the in-memory choice if storage is unavailable. */ }
}
