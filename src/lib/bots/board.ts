/**
 * The Bots landing board's presentation model, read from the bots list, the started-session work queues the app
 * already holds and the session registry: one overview card per visible bot, carrying its session counts and the
 * delegated crew tree its chat roots in the agent forest (the sessions and nested subagents it started, recursively,
 * with no cap) and the fleet summary rolled up once from those cards. Pure and synchronous: it makes no reads of its
 * own, keeps no timers, and shows empty data as it is.
 */
import { botLook, type BotView } from "./bots.ts";
import { botActivity, botActivityLabel, rosterBots, type BotActivity } from "./roster.ts";
import { buildAgentForest, type AgentTreeNode } from "../agent-tree.ts";
import type { WorkQueue } from "./work-queue.ts";
import type { SessionGroup } from "../../api/schema/sessions.ts";

export type BotsBoardInput = {
  bots: readonly BotView[];
  /** What each bot started, by bot id; absent where a bot started nothing. */
  work: ReadonlyMap<string, WorkQueue>;
  /** The session registry groups the agent forest is projected from, once for every visible bot. */
  groups: readonly SessionGroup[];
};

export type BotsBoardBot = {
  bot: BotView;
  name: string;
  activity: BotActivity;
  activityLabel: string;
  /** Sessions the bot started, from its work queue. */
  sessions: number;
  /** Working, waiting and failed counts across the bot's crew tree, nested subagents included. */
  working: number;
  waiting: number;
  failed: number;
  /** The bot's look color, for accents and never for text. */
  color: string;
  /** The bot root's children: its delegated sessions and direct subagents, each with its nested subagents. */
  crew: readonly AgentTreeNode[];
  /** Every node in the bot's tree except the bot itself; zero when no bot root exists. */
  delegated: number;
};

/** Fleet totals across the board's visible cards, computed once from them. */
export type BotsBoardSummary = {
  bots: number;
  /** Visible bots that have a crew or any delegated node. */
  withCrew: number;
  delegated: number;
  working: number;
  waiting: number;
  failed: number;
};

export type BotsBoard = {
  /** No bot exists at all (archived and hidden bots included): the board shows its empty illustration. */
  empty: boolean;
  bots: readonly BotsBoardBot[];
  summary: BotsBoardSummary;
};

/** The board model for the Bots landing, from the bot list, work queues and session groups. */
export function buildBotsBoard({ bots, work, groups }: BotsBoardInput): BotsBoard {
  const visible = rosterBots(bots, { query: "", showHidden: false });
  const forest = buildAgentForest(groups);
  const rootsByBotId = new Map<string, AgentTreeNode>();
  const rootsBySessionId = new Map<string, AgentTreeNode>();
  for (const root of forest) {
    if (root.kind !== "bot") continue;
    if (root.session.bot?.id) rootsByBotId.set(root.session.bot.id, root);
    rootsBySessionId.set(root.session.id, root);
  }

  const botCards: BotsBoardBot[] = visible.map((bot) => {
    const queue = work.get(bot.id);
    const root = rootsByBotId.get(bot.id) ?? rootsBySessionId.get(bot.sessionId);
    const crew = root?.children ?? [];
    let working = 0;
    let waiting = 0;
    let failed = 0;
    for (const node of crew) {
      // Each crew node's rollup already includes its nested subagents.
      working += node.rollup.active;
      waiting += node.rollup.waiting;
      failed += node.rollup.failed;
    }
    return {
      bot,
      name: bot.name,
      activity: botActivity(bot),
      activityLabel: botActivityLabel(bot),
      sessions: queue?.rows.length ?? 0,
      working,
      waiting,
      failed,
      color: botLook(bot).color,
      crew,
      delegated: root ? Math.max(0, root.rollup.total - 1) : 0,
    };
  });

  const summary: BotsBoardSummary = { bots: 0, withCrew: 0, delegated: 0, working: 0, waiting: 0, failed: 0 };
  for (const card of botCards) {
    summary.bots += 1;
    if (card.crew.length > 0 || card.delegated > 0) summary.withCrew += 1;
    summary.delegated += card.delegated;
    summary.working += card.working;
    summary.waiting += card.waiting;
    summary.failed += card.failed;
  }

  return { empty: bots.length === 0, bots: botCards, summary };
}
