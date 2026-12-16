/**
 * The Bots landing board's presentation model, read from the bots list, the started-session work queues the app
 * already holds and the session registry: one overview card per visible bot, carrying its session counts and the
 * delegated crew tree its chat roots in the agent forest (the sessions and nested subagents it started, recursively,
 * with no cap). Pure and synchronous: it makes no reads of its own, keeps no timers, and shows empty data as it is.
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
  inFlight: number;
  /** The bot's look color, for accents and never for text. */
  color: string;
  /** The bot root's children: its delegated sessions and direct subagents, each with its nested subagents. */
  crew: readonly AgentTreeNode[];
  /** Every node in the bot's tree except the bot itself; zero when no bot root exists. */
  delegated: number;
};

export type BotsBoard = {
  /** No bot exists at all (archived and hidden bots included): the board shows its empty illustration. */
  empty: boolean;
  bots: readonly BotsBoardBot[];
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
    return {
      bot,
      name: bot.name,
      activity: botActivity(bot),
      activityLabel: botActivityLabel(bot),
      sessions: queue?.rows.length ?? 0,
      inFlight: queue?.inFlight ?? 0,
      color: botLook(bot).color,
      crew: root?.children ?? [],
      delegated: root ? Math.max(0, root.rollup.total - 1) : 0,
    };
  });

  return { empty: bots.length === 0, bots: botCards };
}
