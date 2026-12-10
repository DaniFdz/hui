/**
 * The Kanban board HUI no longer has: the backlog file it kept in HUI's directory, and the stage fields a session
 * record may still carry. Nothing reads either any more, so `--fix` deletes the file and rewrites `sessions.json`
 * without those fields, keeping every other field as it was. The board's local tasks and its Jira grouping go with the
 * file, and no copy is kept: HUI has no backlog to restore them into. Jira is a separate integration and is untouched.
 * A file this check cannot read may still hold the operator's own notes, so `--fix` leaves it for them to remove.
 */
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { CONFIG_DIR } from "../server/paths.ts";
import { REGISTRY_FILE, writeRegistryDocument } from "../server/sessions/sessions.ts";
import type { DoctorCheck, DoctorItem, DoctorResult } from "./doctor-types.ts";

const ID = "kanban";
const TITLE = "Kanban";
const BACKLOG_FILE = join(CONFIG_DIR, "backlog.json");
/** What a session record kept apart from a Kanban board HUI no longer has. */
const STAGE_FIELDS = ["stage", "stageSource", "stagePullRequests"] as const;

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const missing = (error: unknown) => isRecord(error) && error["code"] === "ENOENT";
/** Two titles name what the operator would recognize; the rest are counted. */
const named = (staged: readonly Staged[]) => {
  const titles = staged.slice(0, 2).map(({ title }) => `"${title}"`);
  const rest = staged.length - titles.length;
  return [...titles, ...rest ? [`${rest} more`] : []].join(", ");
};

type Staged = { id: string; title: string };

/** What is left: the backlog file, and the session records still carrying stage fields. */
type Found = {
  backlog?: { path: string; tasks?: number; unreadable?: string };
  /** Absent when `sessions.json` is missing. */
  registry?: { path: string; document: Record<string, unknown>; staged: Staged[]; unreadable?: string };
};

async function findBacklog(): Promise<Found["backlog"]> {
  let text: string;
  try {
    text = await readFile(BACKLOG_FILE, "utf8");
  } catch (error) {
    return missing(error) ? undefined : { path: BACKLOG_FILE, unreadable: message(error) };
  }
  try {
    const raw: unknown = JSON.parse(text);
    // Only the count is read: the tasks themselves are what `--fix` deletes.
    return { path: BACKLOG_FILE, tasks: isRecord(raw) && Array.isArray(raw["tasks"]) ? raw["tasks"].length : 0 };
  } catch (error) {
    return { path: BACKLOG_FILE, unreadable: message(error) };
  }
}

async function findRegistry(): Promise<Found["registry"]> {
  let text: string;
  try {
    text = await readFile(REGISTRY_FILE, "utf8");
  } catch (error) {
    return missing(error) ? undefined : { path: REGISTRY_FILE, document: {}, staged: [], unreadable: message(error) };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { path: REGISTRY_FILE, document: {}, staged: [], unreadable: `it is not valid JSON: ${message(error)}` };
  }
  if (!isRecord(raw) || !Array.isArray(raw["sessions"])) {
    return { path: REGISTRY_FILE, document: {}, staged: [], unreadable: "it holds no sessions list" };
  }
  const staged = raw["sessions"].flatMap((row, index): Staged[] => {
    if (!isRecord(row) || !STAGE_FIELDS.some((field) => field in row)) return [];
    const id = typeof row["id"] === "string" ? row["id"] : `record ${index + 1}`;
    const title = typeof row["title"] === "string" && row["title"].trim() ? row["title"] : id;
    return [{ id, title }];
  });
  return { path: REGISTRY_FILE, document: raw, staged };
}

async function find(): Promise<Found> {
  return { backlog: await findBacklog(), registry: await findRegistry() };
}

/** The items a report shows; `fix` replaces each with what it did. A file it cannot read may still hold the
 * operator's own tasks and notes, so that item is `blocked` for them to judge. */
function backlogItem(backlog: NonNullable<Found["backlog"]>): DoctorItem {
  return {
    id: backlog.path,
    label: "backlog.json",
    status: backlog.unreadable ? "blocked" : "issue",
    detail: backlog.unreadable ? `it cannot be read: ${backlog.unreadable}` : plural(backlog.tasks ?? 0, "local task"),
  };
}

function stagedItem(staged: readonly Staged[], path: string): DoctorItem {
  const label = `${plural(staged.length, "session")} still ${staged.length === 1 ? "carries" : "carry"} a development stage`;
  return { id: path, label, status: "issue", detail: named(staged) };
}

function unreadableRegistry(registry: NonNullable<Found["registry"]>): DoctorItem {
  return { id: registry.path, label: "sessions.json", status: "blocked", detail: registry.unreadable ?? "it cannot be read" };
}

function items(found: Found): DoctorItem[] {
  return [
    ...(found.backlog ? [backlogItem(found.backlog)] : []),
    ...(found.registry?.staged.length ? [stagedItem(found.registry.staged, found.registry.path)] : []),
    ...(found.registry?.unreadable ? [unreadableRegistry(found.registry)] : []),
  ];
}

function result(found: Found, reported: DoctorItem[], notes: string[]): DoctorResult {
  if (!reported.length) {
    return { id: ID, title: TITLE, status: "ok", summary: "nothing left of the backlog or session stages", items: reported, notes };
  }
  const left = [
    ...(found.backlog && !found.backlog.unreadable ? ["the backlog file"] : []),
    ...(found.registry?.staged.length ? [`stage fields in ${plural(found.registry.staged.length, "session record")}`] : []),
  ].join(" and ");
  const failed = reported.filter((item) => item.status === "failed").length;
  const summary = [
    ...(!left ? [] : failed ? [`${plural(failed, "item")} could not be deleted`]
      : reported.some((item) => item.status === "fixed") ? [`deleted ${left}`]
        : [`${left} left by the Kanban board HUI no longer has`]),
    ...(found.backlog?.unreadable ? ["backlog.json can't be read, so it is left in place"] : []),
    ...(found.registry?.unreadable ? ["sessions.json can't be read"] : []),
  ].join("; ");
  return { id: ID, title: TITLE, status: reported.every((item) => item.status === "fixed") ? "fixed" : "issue", summary, items: reported, notes };
}

function notes(found: Found): string[] {
  return [
    "HUI no longer has a backlog: hui doctor --fix deletes these while the gateway is stopped, and the backlog's local tasks and the Jira grouping its board kept go with its file, with no copy kept.",
    "Jira is untouched: the connection, the work items sessions created or linked, and their cards all stay; only the grouping the board kept for them does not.",
    ...(found.backlog?.unreadable ? ["An unreadable backlog.json is left for you to inspect and remove by hand."] : []),
  ];
}

export const kanbanCheck: DoctorCheck = {
  id: ID,
  title: TITLE,
  async inspect() {
    const found = await find();
    const reported = items(found);
    return result(found, reported, reported.length ? notes(found) : []);
  },
  async fix() {
    const found = await find();
    const reported: DoctorItem[] = [];
    if (found.backlog?.unreadable) {
      // A file that fails to parse may still hold the operator's own tasks and notes: they judge it, not this check.
      reported.push(backlogItem(found.backlog));
    } else if (found.backlog) {
      const failed = await rm(found.backlog.path, { force: true }).then(() => undefined, message);
      reported.push({ ...backlogItem(found.backlog), ...(failed ? { status: "failed", detail: failed } : { status: "fixed" }) });
    }
    if (found.registry?.staged.length) {
      const document = {
        ...found.registry.document,
        sessions: (found.registry.document["sessions"] as unknown[]).map((row) =>
          isRecord(row) ? Object.fromEntries(Object.entries(row).filter(([key]) => !(STAGE_FIELDS as readonly string[]).includes(key))) : row),
      };
      const failed = await writeRegistryDocument(document).then(() => undefined, message);
      reported.push({ ...stagedItem(found.registry.staged, found.registry.path), ...(failed ? { status: "failed", detail: failed } : { status: "fixed" }) });
    }
    if (found.registry?.unreadable) reported.push(unreadableRegistry(found.registry));
    const explains = reported.some((item) => item.status === "failed" || item.status === "blocked");
    return result(found, reported, explains ? notes(found) : []);
  },
};
