/**
 * Asks on the shared status board whose session is gone or archived. An ask that still wants an operator can only be
 * answered through its session; when that session no longer exists — deleted while the gateway was down, or archived —
 * nothing can deliver the answer, so the card sits on the board for good and every "needs you" count is wrong. The
 * check reports them and `--fix` expires them, which is the one state that keeps the record without asking anything of
 * the operator. Nothing else in `coordination.json` is touched: a delivered answer is history, and another group's rows
 * are none of this check's business.
 */
import { readRegistry } from "../server/sessions/sessions.ts";
import { COORDINATION_FILE, CoordinationStore } from "../server/coordination/store.ts";
import type { DurableAsk } from "../server/api/coordination.ts";
import type { DoctorCheck, DoctorItem, DoctorResult } from "./doctor-types.ts";

const ID = "coordination-asks";
const TITLE = "Status board";

const NOTES = [
  "An ask can only be answered through its session: one whose session was deleted or archived can never be delivered, so it stays on the board and inflates every \"needs you\" count.",
  "`--fix` marks those asks expired. Their record stays in coordination.json; nothing else in it changes.",
];

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const stillWaiting = (ask: DurableAsk) => ask.state === "open" || ask.state === "answered";

type Session = Awaited<ReturnType<typeof readRegistry>>[number];

/** The store and registry as a stopped gateway left them; reading never creates the file. */
async function read(): Promise<{ asks: DurableAsk[]; sessions: Session[] }> {
  const [state, sessions] = await Promise.all([new CoordinationStore({ file: COORDINATION_FILE }).read(), readRegistry()]);
  return { asks: state.asks, sessions };
}

/** The ids an ask may still be delivered to: a session that exists and is not archived. */
function answerable(sessions: readonly Session[]): Set<string> {
  return new Set(sessions.filter((session) => !session.archived).map((session) => session.id));
}

function orphans(asks: readonly DurableAsk[], sessions: readonly Session[]): DurableAsk[] {
  const valid = answerable(sessions);
  return asks.filter((ask) => stillWaiting(ask) && !valid.has(ask.sessionId));
}

function item(ask: DurableAsk, sessions: readonly Session[]): DoctorItem {
  const session = sessions.find((each) => each.id === ask.sessionId);
  return {
    id: ask.id,
    label: `${ask.sessionTitle || ask.sessionId} — ${ask.title}`,
    status: "issue",
    detail: session ? `session ${session.id} is archived` : `session ${ask.sessionId} no longer exists`,
  };
}

async function inspect(): Promise<DoctorResult> {
  const { asks, sessions } = await read();
  const found = orphans(asks, sessions);
  return {
    id: ID,
    title: TITLE,
    status: found.length ? "issue" : "ok",
    summary: found.length
      ? `${found.length} ask${found.length === 1 ? "" : "s"} can never be delivered: ${found.length === 1 ? "its session is" : "their sessions are"} gone or archived`
      : "every open ask still has a session to deliver it to",
    items: found.map((ask) => item(ask, sessions)),
    notes: found.length ? [...NOTES] : [],
  };
}

export const coordinationCheck: DoctorCheck = {
  id: ID,
  title: TITLE,
  inspect,
  async fix() {
    const { asks, sessions } = await read();
    const found = orphans(asks, sessions);
    if (!found.length) return inspect();
    try {
      await new CoordinationStore({ file: COORDINATION_FILE }).pruneOrphanedAsks(answerable(sessions));
    } catch (error) {
      return {
        ...(await inspect()),
        summary: "the status board's asks could not be rewritten",
        items: found.map((ask) => ({ ...item(ask, sessions), status: "failed" as const, detail: `${item(ask, sessions).detail ?? ""}: ${message(error)}` })),
      };
    }
    const after = await inspect();
    if (after.status !== "ok") return after;
    return {
      ...after,
      status: "fixed",
      summary: `expired ${found.length} ask${found.length === 1 ? "" : "s"} no session can deliver`,
      items: found.map((ask) => ({ ...item(ask, sessions), status: "fixed" as const })),
      notes: [...NOTES],
    };
  },
};
