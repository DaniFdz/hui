/**
 * What needs the operator, counted for the shell's rails. Pure: it reads the board's asks, the registry's sessions and
 * the Factory ledger as the gateway hands them to it and answers one `AttentionCounts`, so the rule is tested with no
 * gateway, no registry and no session process.
 *
 * - Agents: non-bot sessions that wait on a question, or hold an ask that still wants the operator, counted once per
 *   session. A Factory leader conversation is a session like any other here: a question it raises is the board's.
 * - Bots: bots whose own chat is waiting on the operator, counted once per bot.
 * - Factory: open decisions plus pending drafts, and only while `labs.factory` is on.
 * - Dashboard: the sum of the three, so the rail that holds every destination equals the parts it holds.
 */
import type { AttentionCounts } from "../api/attention.ts";
import type { DurableAsk } from "../api/coordination.ts";
import type { SessionStatus } from "../api/sessions.ts";
import { needsOperator } from "../coordination/projection.ts";

/** One session fact the count reads: who owns it and what state the live gateway reports. */
export type AttentionSession = {
  id: string;
  status: SessionStatus;
  archived?: boolean;
  parentId?: string;
  /** The bot whose chat this session is, when it is one (a bot id). */
  bot?: string;
};

export type AttentionInputs = {
  /** The shared status board's asks, as the projection holds them. */
  asks: readonly DurableAsk[];
  sessions: readonly AttentionSession[];
  factory: {
    /** Settings → Labs holds `labs.factory` on: otherwise no Factory item is counted. */
    enabled: boolean;
    decisions: readonly { status: string }[];
    drafts: readonly { status: string }[];
  };
};

/** The rail counts: `dashboard` is their sum, and each owner is counted once. */
export function attentionCounts(input: AttentionInputs): AttentionCounts {
  const visible = new Map<string, AttentionSession>();
  for (const session of input.sessions) {
    if (session.archived || session.parentId) continue;
    visible.set(session.id, session);
  }

  const agents = new Set<string>();
  for (const session of visible.values()) {
    if (!session.bot && session.status === "waiting") agents.add(session.id);
  }
  for (const ask of input.asks) {
    if (!needsOperator(ask)) continue;
    const session = visible.get(ask.sessionId);
    if (session && !session.bot) agents.add(session.id);
  }

  const bots = new Set<string>();
  for (const session of visible.values()) {
    if (session.bot && session.status === "waiting") bots.add(session.bot);
  }

  const factory = input.factory.enabled
    ? input.factory.decisions.filter((decision) => decision.status === "open").length
      + input.factory.drafts.filter((draft) => draft.status === "pending").length
    : 0;

  return {
    dashboard: agents.size + bots.size + factory,
    agents: agents.size,
    bots: bots.size,
    factory,
  };
}
