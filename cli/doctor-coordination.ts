/**
 * HUI's shared status board and the supervisor's leftovers, as only the gateway's own files know them.
 *
 * Two kinds of record become dead and stay dead: an ask that still wants an operator whose session is gone or archived
 * (an ask can only be answered through its session, so nothing can deliver it and every "needs you" count is wrong), and
 * a session's watch on a target that no longer exists or was archived (nothing will ever continue it). A third is
 * history: the `Heartbeat` routine a previous build put in every chief's chat, which HUI replaced with the supervisor and
 * no longer writes.
 *
 * `inspect` only reads. `--fix` expires the asks, drops the dead watches from `sessions.json` and removes only the
 * routines HUI itself provisioned; a routine with any other name or description is the operator's and is never touched.
 * Nothing else in either file changes: a delivered answer is history, and another group's rows are none of this check's
 * business.
 */
import { readFile, rename, writeFile } from "node:fs/promises";

import { AUTOMATION_FILE } from "../server/paths.ts";
import { readRegistry, updateRegistry } from "../server/sessions/sessions.ts";
import { COORDINATION_FILE, CoordinationStore } from "../server/coordination/store.ts";
import { LEGACY_HEARTBEAT_DESCRIPTION, isLegacyHeartbeatRoutine } from "../server/coordination/legacy.ts";
import type { DurableAsk } from "../server/api/coordination.ts";
import type { DoctorCheck, DoctorItem, DoctorResult } from "./doctor-types.ts";

const ID = "coordination";
const TITLE = "Status board and supervisor";

const NOTES = [
  "An ask can only be answered through its session: one whose session was deleted or archived can never be delivered, so it stays on the board and inflates every \"needs you\" count.",
  "A watch on a session that no longer exists can never continue it. `--fix` drops only those watches; the operator's own watches on live sessions stay.",
  `A previous build gave every chief a \`Heartbeat\` routine ("${LEGACY_HEARTBEAT_DESCRIPTION}"). HUI's supervisor replaced it, and \`--fix\` removes the ones still stored.`,
  "`--fix` marks those asks expired and changes nothing else: a delivered answer is history.",
];

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const stillWaiting = (ask: DurableAsk) => ask.state === "open" || ask.state === "answered";

type Session = Awaited<ReturnType<typeof readRegistry>>[number];

/** The three kinds of item, each prefixed so one `hui doctor` list can hold them. */
type Found = { asks: DurableAsk[]; routines: LegacyRoutine[]; watches: Array<{ sessionId: string; target: string; title: string }> };

type LegacyRoutine = { id: string; name: string; description?: string; sessionId?: string };

/** One automation task as this check reads it: enough to recognize the routine HUI used to provision. */
function legacyRoutine(value: unknown): LegacyRoutine | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const task = value as Record<string, unknown>;
  if (typeof task["id"] !== "string" || typeof task["name"] !== "string") return undefined;
  const routine: LegacyRoutine = {
    id: task["id"], name: task["name"],
    ...(typeof task["description"] === "string" ? { description: task["description"] } : {}),
    ...(typeof task["sessionId"] === "string" ? { sessionId: task["sessionId"] } : {}),
  };
  return isLegacyHeartbeatRoutine(routine) ? routine : undefined;
}

/** The automation file as a stopped gateway left it, read and never created. */
async function readAutomation(): Promise<{ routines: LegacyRoutine[]; remove: ((ids: ReadonlySet<string>) => Promise<void>) | undefined }> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(AUTOMATION_FILE, "utf8"));
  } catch {
    return { routines: [], remove: undefined };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { routines: [], remove: undefined };
  const file = raw as { tasks?: unknown };
  const tasks = Array.isArray(file.tasks) ? file.tasks : [];
  return {
    routines: tasks.flatMap((task) => legacyRoutine(task) ?? []),
    remove: async (ids) => {
      const next = { ...(raw as Record<string, unknown>), tasks: tasks.filter((task) => !ids.has((task as { id?: string }).id ?? "")) };
      const temporary = `${AUTOMATION_FILE}.${process.pid}-${Date.now()}.tmp`;
      await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      await rename(temporary, AUTOMATION_FILE);
    },
  };
}

/** The ids an ask may still be delivered to, and a watch may still continue: a session that exists and is not archived. */
function answerable(sessions: readonly Session[]): Set<string> {
  return new Set(sessions.filter((session) => !session.archived).map((session) => session.id));
}

async function find(): Promise<Found & { sessions: readonly Session[]; removeRoutines: ((ids: ReadonlySet<string>) => Promise<void>) | undefined }> {
  const [state, sessions, automation] = await Promise.all([
    new CoordinationStore({ file: COORDINATION_FILE }).read(),
    readRegistry(),
    readAutomation(),
  ]);
  const valid = answerable(sessions);
  return {
    sessions,
    asks: state.asks.filter((ask) => stillWaiting(ask) && !valid.has(ask.sessionId)),
    routines: automation.routines,
    watches: sessions.flatMap((session) => (session.watches ?? [])
      .filter((target) => !valid.has(target))
      .map((target) => ({ sessionId: session.id, target, title: session.title }))),
    removeRoutines: automation.remove,
  };
}

const askItem = (ask: DurableAsk, sessions: readonly Session[]): DoctorItem => {
  const session = sessions.find((each) => each.id === ask.sessionId);
  return {
    id: `ask:${ask.id}`,
    label: `${ask.sessionTitle || ask.sessionId} — ${ask.title}`,
    status: "issue",
    detail: session ? `session ${session.id} is archived` : `session ${ask.sessionId} no longer exists`,
  };
};

const routineItem = (routine: LegacyRoutine): DoctorItem => ({
  id: `routine:${routine.id}`,
  label: `Heartbeat routine${routine.sessionId ? " in a chief's chat" : ""}`,
  status: "issue",
  detail: `a previous build's routine HUI's supervisor replaced; description "${LEGACY_HEARTBEAT_DESCRIPTION}"`,
});

const watchItem = (watch: { sessionId: string; target: string; title: string }): DoctorItem => ({
  id: `watch:${watch.sessionId}:${watch.target}`,
  label: `${watch.title || watch.sessionId} watches ${watch.target}`,
  status: "issue",
  detail: `session ${watch.target} no longer exists or is archived, so nothing can continue it`,
});

/** The three counts, in the one sentence a clean run states. */
function summaryOf(found: Found): string {
  const parts = [
    found.asks.length ? `${found.asks.length} ask${found.asks.length === 1 ? "" : "s"} no session can deliver` : "",
    found.routines.length ? `${found.routines.length} legacy Heartbeat routine${found.routines.length === 1 ? "" : "s"}` : "",
    found.watches.length ? `${found.watches.length} watch${found.watches.length === 1 ? "" : "es"} on a session that is gone` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "no dead ask, no legacy Heartbeat routine and no watch on a session that is gone";
}

async function inspect(): Promise<DoctorResult> {
  const found = await find();
  const items = [
    ...found.asks.map((ask) => askItem(ask, found.sessions)),
    ...found.routines.map((routine) => routineItem(routine)),
    ...found.watches.map((watch) => watchItem(watch)),
  ];
  return {
    id: ID,
    title: TITLE,
    status: items.length ? "issue" : "ok",
    summary: summaryOf(found),
    items,
    notes: items.length ? [...NOTES] : [],
  };
}

export const coordinationCheck: DoctorCheck = {
  id: ID,
  title: TITLE,
  inspect,
  async fix() {
    const found = await find();
    const fixed: DoctorItem[] = [
      ...found.asks.map((ask) => askItem(ask, found.sessions)),
      ...found.routines.map((routine) => routineItem(routine)),
      ...found.watches.map((watch) => watchItem(watch)),
    ];
    if (!fixed.length) return inspect();
    const failed: DoctorItem[] = [];
    if (found.asks.length) {
      try {
        await new CoordinationStore({ file: COORDINATION_FILE }).pruneOrphanedAsks(answerable(found.sessions));
      } catch (error) {
        failed.push(...found.asks.map((ask) => ({ ...askItem(ask, found.sessions), status: "failed" as const, detail: message(error) })));
      }
    }
    if (found.routines.length) {
      try {
        if (!found.removeRoutines) throw new Error("automation.json could not be read, so nothing was removed");
        await found.removeRoutines(new Set(found.routines.map((routine) => routine.id)));
      } catch (error) {
        failed.push(...found.routines.map((routine) => ({ ...routineItem(routine), status: "failed" as const, detail: message(error) })));
      }
    }
    if (found.watches.length) {
      const drop = new Map<string, Set<string>>();
      for (const watch of found.watches) drop.set(watch.sessionId, new Set([...(drop.get(watch.sessionId) ?? []), watch.target]));
      try {
        await updateRegistry((records) => records.map((record) => {
          const targets = drop.get(record.id);
          if (!targets) return record;
          const watches = (record.watches ?? []).filter((target) => !targets.has(target));
          const next = { ...record };
          if (watches.length) next.watches = watches;
          else delete next.watches;
          return next;
        }));
      } catch (error) {
        failed.push(...found.watches.map((watch) => ({ ...watchItem(watch), status: "failed" as const, detail: message(error) })));
      }
    }
    if (failed.length) {
      return {
        ...(await inspect()),
        status: "issue",
        items: [...fixed.filter((item) => !failed.some((each) => each.id === item.id)).map((item) => ({ ...item, status: "fixed" as const })), ...failed],
        summary: "some of what HUI found could not be changed",
        notes: [...NOTES],
      };
    }
    const after = await inspect();
    if (after.status !== "ok") return after;
    return {
      ...after,
      status: "fixed",
      summary: `cleared what HUI's previous builds left behind: ${summaryOf(found)}`,
      items: fixed.map((item) => ({ ...item, status: "fixed" as const })),
      notes: [...NOTES],
    };
  },
};
