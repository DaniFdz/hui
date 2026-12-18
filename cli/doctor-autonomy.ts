/**
 * What the removal of the `plan-first` Autonomy mode and the `submit_plan` tool left in HUI's own files: a stored
 * Autonomy mode that names one of the two values HUI no longer carries (`full-auto` is `autonomous` today, and
 * `plan-first` is `off`), and a plan card the tool raised, which the board can no longer draw.
 *
 * HUI already reads both stored values as what they mean today (`storedAutonomousMode`), so nothing is broken before
 * this runs; what stays behind is a string the operator cannot see in Settings, a session record that says
 * `full-auto`, a board card of a kind HUI does not know, and the plan fields nothing writes any more.
 *
 * `inspect` only reads. `--fix` writes the mode each stored value means now, drops every stored plan ask and the
 * plan fields from the board's rows. Nothing else changes: another group's rows are none of this check's business.
 */
import { readFile, rename, writeFile } from "node:fs/promises";

import { HUI_SETTINGS_FILE } from "../server/hui-settings.ts";
import { REGISTRY_FILE, updateRegistry } from "../server/sessions/sessions.ts";
import { storedAutonomousMode } from "../server/api/sessions.ts";
import { COORDINATION_FILE } from "../server/coordination/store.ts";
import type { DoctorCheck, DoctorItem, DoctorResult } from "./doctor-types.ts";

const ID = "autonomy-mode";
const TITLE = "Autonomy modes and removed plans";

const NOTES = [
  "Autonomy now has two modes: `off` and `autonomous`. `full-auto` was this mode's earlier name, and `plan-first` was the mode that stopped for a plan's approval.",
  "`--fix` writes the mode each stored value means now: `full-auto` becomes `autonomous`, and `plan-first` becomes `off`, since a session that waited for approval must not start driving itself.",
  "The `submit_plan` tool is gone, so a plan card can neither be drawn nor answered: `--fix` drops every stored plan ask and the plan fields from the board.",
];

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The stored modes HUI no longer writes, kept as they were found so the report can name each one. */
type StaleModes = { settings?: string; sessions: Array<{ id: string; title: string; mode: string }>; groups: Array<{ label: string; mode: string }> };
type StalePlan = { asks: Array<{ id: string; title: string; state: string }>; rows: Array<{ sessionId: string; title: string }> };

type Found = { modes: StaleModes; plan: StalePlan; unreadable: string[] };
/** The same findings with the documents as they were read, so a fix rewrites what it inspected. */
type FoundWithFiles = Found & { settings?: unknown; registry?: unknown; board?: unknown };

/** A stored Autonomy mode that is neither of the two HUI writes today, or nothing. */
const legacyMode = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "off" && value !== "autonomous" ? value : undefined;

async function readJson(file: string): Promise<{ value?: unknown; missing?: boolean; unreadable?: string }> {
  try {
    return { value: JSON.parse(await readFile(file, "utf8")) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { missing: true };
    return { unreadable: message(error) };
  }
}

async function find(): Promise<FoundWithFiles> {
  const unreadable: string[] = [];
  const [settingsFile, registryFile, boardFile] = await Promise.all([
    readJson(HUI_SETTINGS_FILE), readJson(REGISTRY_FILE), readJson(COORDINATION_FILE),
  ]);
  const modes: StaleModes = { sessions: [], groups: [] };
  const plan: StalePlan = { asks: [], rows: [] };

  if (settingsFile.unreadable) unreadable.push(`${HUI_SETTINGS_FILE}: ${settingsFile.unreadable}`);
  const sessionsSettings = isRecord(settingsFile.value) && isRecord(settingsFile.value["sessions"]) ? settingsFile.value["sessions"] : undefined;
  const storedDefault = sessionsSettings?.["autonomousDefault"];
  if (legacyMode(storedDefault)) modes.settings = storedDefault as string;

  if (registryFile.unreadable) unreadable.push(`${REGISTRY_FILE}: ${registryFile.unreadable}`);
  if (isRecord(registryFile.value)) {
    for (const record of Array.isArray(registryFile.value["sessions"]) ? registryFile.value["sessions"] : []) {
      if (!isRecord(record) || typeof record["id"] !== "string") continue;
      const mode = legacyMode(record["autonomousMode"]);
      if (mode) modes.sessions.push({ id: record["id"], title: typeof record["title"] === "string" ? record["title"] : "", mode });
    }
    for (const group of Array.isArray(registryFile.value["groups"]) ? registryFile.value["groups"] : []) {
      if (!isRecord(group) || typeof group["label"] !== "string") continue;
      const mode = legacyMode(group["autonomousMode"]);
      if (mode) modes.groups.push({ label: group["label"], mode });
    }
  }

  if (boardFile.unreadable) unreadable.push(`${COORDINATION_FILE}: ${boardFile.unreadable}`);
  if (isRecord(boardFile.value)) {
    for (const ask of Array.isArray(boardFile.value["asks"]) ? boardFile.value["asks"] : []) {
      if (!isRecord(ask) || typeof ask["id"] !== "string") continue;
      const planned = ask["kind"] === "plan" || ask["planMarkdown"] !== undefined || ask["planDigest"] !== undefined;
      if (planned) plan.asks.push({ id: ask["id"], title: typeof ask["title"] === "string" ? ask["title"] : "", state: typeof ask["state"] === "string" ? ask["state"] : "" });
    }
    const groups = isRecord(boardFile.value["groups"]) ? boardFile.value["groups"] : {};
    for (const group of Object.values(groups)) {
      const rows = isRecord(group) && isRecord(group["rows"]) ? group["rows"] : {};
      for (const row of Object.values(rows)) {
        if (!isRecord(row) || typeof row["sessionId"] !== "string") continue;
        if (row["planSummary"] !== undefined || row["planDigest"] !== undefined) {
          plan.rows.push({ sessionId: row["sessionId"], title: typeof row["title"] === "string" ? row["title"] : "" });
        }
      }
    }
  }

  return { modes, plan, unreadable, settings: settingsFile.value, registry: registryFile.value, board: boardFile.value };
}

const settingsItem = (mode: string): DoctorItem => ({
  id: "settings.sessions.autonomousDefault",
  label: "settings.json: sessions.autonomousDefault",
  status: "issue",
  detail: `${JSON.stringify(mode)} is no longer a mode: it means ${JSON.stringify(storedAutonomousMode(mode))}`,
});

const sessionItem = (session: { id: string; title: string; mode: string }): DoctorItem => ({
  id: `session:${session.id}`,
  label: `session ${session.title || session.id}`,
  status: "issue",
  detail: `autonomousMode ${JSON.stringify(session.mode)} is no longer a mode: it means ${JSON.stringify(storedAutonomousMode(session.mode))}`,
});

const groupItem = (group: { label: string; mode: string }): DoctorItem => ({
  id: `group:${group.label}`,
  label: `group ${group.label}`,
  status: "issue",
  detail: `default autonomy ${JSON.stringify(group.mode)} is no longer a mode: it means ${JSON.stringify(storedAutonomousMode(group.mode))}`,
});

const askItem = (ask: { id: string; title: string; state: string }): DoctorItem => ({
  id: `ask:${ask.id}`,
  label: `board card ${ask.title || ask.id}`,
  status: "issue",
  detail: `a plan card the removed submit_plan tool raised (${ask.state || "open"})`,
});

const rowItem = (row: { sessionId: string; title: string }): DoctorItem => ({
  id: `row:${row.sessionId}`,
  label: `board row ${row.title || row.sessionId}`,
  status: "issue",
  detail: "keeps planSummary or planDigest, which nothing writes now",
});

const itemsOf = (found: Found): DoctorItem[] => [
  ...found.modes.settings === undefined ? [] : [settingsItem(found.modes.settings)],
  ...found.modes.sessions.map(sessionItem),
  ...found.modes.groups.map(groupItem),
  ...found.plan.asks.map(askItem),
  ...found.plan.rows.map(rowItem),
];

function summaryOf(found: Found): string {
  const parts = [
    found.modes.settings === undefined ? "" : "a stored autonomy default",
    found.modes.sessions.length ? `${found.modes.sessions.length} session${found.modes.sessions.length === 1 ? "" : "s"}` : "",
    found.modes.groups.length ? `${found.modes.groups.length} group${found.modes.groups.length === 1 ? "" : "s"}` : "",
    found.plan.asks.length ? `${found.plan.asks.length} plan card${found.plan.asks.length === 1 ? "" : "s"}` : "",
    found.plan.rows.length ? `${found.plan.rows.length} board row${found.plan.rows.length === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  return parts.length ? `stores a removed Autonomy mode or plan: ${parts.join(", ")}` : "every stored Autonomy mode is current and no plan is left on the board";
}

function result(found: Found): DoctorResult {
  const items = itemsOf(found);
  const unreadable = found.unreadable.length > 0;
  return {
    id: ID,
    title: TITLE,
    status: items.length || unreadable ? "issue" : "ok",
    summary: unreadable ? `a HUI file can't be read: ${found.unreadable.join("; ")}` : summaryOf(found),
    items,
    notes: items.length || unreadable ? [...NOTES] : [],
  };
}

async function inspect(): Promise<DoctorResult> {
  return result(await find());
}

/** The settings document with its stored default written as the mode it means now. */
async function fixSettings(found: FoundWithFiles): Promise<void> {
  const document = found.settings;
  if (!isRecord(document) || !isRecord(document["sessions"]) || !legacyMode(document["sessions"]["autonomousDefault"])) return;
  const sessions = document["sessions"] as Record<string, unknown>;
  sessions["autonomousDefault"] = storedAutonomousMode(sessions["autonomousDefault"]);
  const temporary = `${HUI_SETTINGS_FILE}.${process.pid}-${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  await rename(temporary, HUI_SETTINGS_FILE);
}

/** The board without the plan asks and without the plan fields: a card of the removed kind cannot be drawn. */
async function fixBoard(found: FoundWithFiles): Promise<void> {
  const document = found.board;
  if (!isRecord(document)) return;
  const asks = Array.isArray(document["asks"]) ? document["asks"] : [];
  document["asks"] = asks.filter((ask) => isRecord(ask) && ask["kind"] !== "plan")
    .map((ask) => {
      if (!isRecord(ask)) return ask;
      const next = { ...ask };
      delete next["planMarkdown"];
      delete next["planDigest"];
      return next;
    });
  const groups = isRecord(document["groups"]) ? document["groups"] : {};
  for (const group of Object.values(groups)) {
    if (!isRecord(group) || !isRecord(group["rows"])) continue;
    for (const [id, row] of Object.entries(group["rows"])) {
      if (!isRecord(row)) continue;
      const next = { ...row };
      delete next["planSummary"];
      delete next["planDigest"];
      group["rows"][id] = next;
    }
  }
  const temporary = `${COORDINATION_FILE}.${process.pid}-${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, COORDINATION_FILE);
}

export const autonomyCheck: DoctorCheck = {
  id: ID,
  title: TITLE,
  inspect,
  async fix() {
    const found = await find();
    if (!itemsOf(found).length) return result(found);
    const failed: DoctorItem[] = [];
    if (found.unreadable.length) {
      // A file that does not parse proves nothing: leave it for the operator rather than write a guess.
      return result(found);
    }
    if (found.modes.settings !== undefined) {
      try {
        await fixSettings(found);
      } catch (error) {
        failed.push({ ...settingsItem(found.modes.settings), status: "failed", detail: message(error) });
      }
    }
    if (found.modes.sessions.length || found.modes.groups.length) {
      try {
        // The registry's own writer normalizes every record and group it writes, so one write settles both.
        await updateRegistry((records) => records);
      } catch (error) {
        failed.push(...found.modes.sessions.map((session) => ({ ...sessionItem(session), status: "failed" as const, detail: message(error) })));
        failed.push(...found.modes.groups.map((group) => ({ ...groupItem(group), status: "failed" as const, detail: message(error) })));
      }
    }
    if (found.plan.asks.length || found.plan.rows.length) {
      try {
        await fixBoard(found);
      } catch (error) {
        failed.push(...found.plan.asks.map((ask) => ({ ...askItem(ask), status: "failed" as const, detail: message(error) })));
        failed.push(...found.plan.rows.map((row) => ({ ...rowItem(row), status: "failed" as const, detail: message(error) })));
      }
    }
    if (failed.length) {
      return {
        ...result(found),
        status: "issue",
        summary: "some of what the removed Autonomy modes and plans left could not be changed",
        items: [...itemsOf(found).filter((item) => !failed.some((each) => each.id === item.id)), ...failed],
      };
    }
    const after = await find();
    if (itemsOf(after).length) return result(after);
    return {
      ...result(after),
      status: "fixed",
      summary: "wrote the mode each stored value means now and dropped the removed plans",
      items: itemsOf(found).map((item) => ({ ...item, status: "fixed" as const })),
      notes: [...NOTES],
    };
  },
};
