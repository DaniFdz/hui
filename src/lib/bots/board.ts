/**
 * The Bots landing board's presentation model, read from the bots list and the
 * started-session work queues the app already holds: one card per visible bot,
 * one delegated-session card for every session a visible bot started (in bot
 * order, then the bot's own queue order, with no workspace grouping and no
 * cap), and the three output totals (pull requests, routines and started
 * sessions). Pure and synchronous: it makes no reads of its own, keeps no
 * timers, and shows empty data as it is.
 */
import { botLook, type BotView } from "./bots.ts";
import { botActivity, botActivityLabel, rosterBots, type BotActivity } from "./roster.ts";
import { WORK_LANE_LABELS, type WorkLane, type WorkQueue } from "./work-queue.ts";
import type { SessionPullRequest } from "../../api/schema/github.ts";
import type { SessionView } from "../../api/sessions.ts";
import { sessionStatusLabel } from "../session/labels.ts";

/** Longest pull request title shown after its number in the outputs lane and on a session card. */
export const BOARD_PR_TITLE_MAX = 48;

export type BotsBoardInput = {
  bots: readonly BotView[];
  /** What each bot started, by bot id; absent where a bot started nothing. */
  work: ReadonlyMap<string, WorkQueue>;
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
};

/** One delegated session the board draws: the session a visible bot started, and where it runs. */
export type BotsBoardSession = {
  sessionId: string;
  title: string;
  botId: string;
  botName: string;
  /** The bot's look color, for accents and never for text. */
  color: string;
  /** The folder name the session works in, falling back to the display path or "Workspace". */
  workspaceName: string;
  /** The display path when the session has one, else its cwd. */
  workspacePath: string;
  /** The remote worker's name, when the session runs on one. */
  worker?: string;
  lane: WorkLane;
  laneLabel: string;
  /** What the session is doing, in words (`sessionStatusLabel`). */
  statusText: string;
  /** The session's latest pull request, rendered as "#42 · title" and clipped; absent when it has none. */
  pullRequest?: string;
};

export type BotsBoardOutputKind = "pull-requests" | "routines" | "sessions";

export type BotsBoardOutput = { kind: BotsBoardOutputKind; label: string; count: number; detail: string };

export type BotsBoard = {
  /** No bot exists at all (archived and hidden bots included): the board shows its empty illustration. */
  empty: boolean;
  bots: readonly BotsBoardBot[];
  /** Every session a visible bot started, in bot order then each bot's queue order. */
  sessions: readonly BotsBoardSession[];
  /** Always the same three: pull requests, routines and sessions started. */
  outputs: readonly BotsBoardOutput[];
};

/** A path's last folder name: a bare root and a Windows drive name no folder. */
function lastPathSegment(value: string): string {
  return value.split(/[\\/]+/u).filter((part) => part && !/^[A-Za-z]:$/u.test(part)).at(-1) ?? "";
}

/** The local path a display path names: a remote session's displayCwd reads "devbox:/repo/alpha", and the worker's
 * name in front of it is not a folder. The known worker's name is stripped when there is one, else a leading
 * "name:" before a separator or alone. */
function withoutWorkerPrefix(displayCwd: string, worker?: string): string {
  const trimmed = displayCwd.trim();
  const prefix = worker ? `${worker}:` : (/^[A-Za-z0-9][\w.-]*:(?=[\\/]|$)/u.exec(trimmed)?.[0] ?? "");
  return prefix && trimmed.toLowerCase().startsWith(prefix.toLowerCase()) ? trimmed.slice(prefix.length) : trimmed;
}

function workspaceName(cwd: string, displayCwd: string, worker?: string): string {
  return lastPathSegment(cwd) || lastPathSegment(withoutWorkerPrefix(displayCwd, worker)) || "Workspace";
}

function clip(text: string, max: number): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
}

/** One pull request counts once however a session recorded it: the repository is case-insensitive and the number
 * is always there, so a URL and a bare reference meet on the same key. */
function pullRequestKey(pr: SessionPullRequest): string {
  return `${pr.repository.trim().toLowerCase()}#${pr.number}`;
}

function pullRequestReference(pr: SessionPullRequest): string {
  const number = `#${pr.number}`;
  const title = pr.title ? clip(pr.title, BOARD_PR_TITLE_MAX) : "";
  return title ? `${number} · ${title}` : number;
}

/** Newest first, the id breaking ties so two redraws of the same registry never pick differently. */
function newerSession(candidate: SessionView, current: SessionView | undefined): boolean {
  if (!current) return true;
  return candidate.updatedAt > current.updatedAt
    || (candidate.updatedAt === current.updatedAt && candidate.id < current.id);
}

/** The board model for the Bots landing, from the bot list and the existing work queues. */
export function buildBotsBoard({ bots, work }: BotsBoardInput): BotsBoard {
  const visible = rosterBots(bots, { query: "", showHidden: false });

  const botCards: BotsBoardBot[] = visible.map((bot) => {
    const queue = work.get(bot.id);
    return {
      bot,
      name: bot.name,
      activity: botActivity(bot),
      activityLabel: botActivityLabel(bot),
      sessions: queue?.rows.length ?? 0,
      inFlight: queue?.inFlight ?? 0,
      color: botLook(bot).color,
    };
  });

  const sessions: BotsBoardSession[] = [];
  const prKeys = new Set<string>();
  let newestSession: SessionView | undefined;
  let newestPrSession: SessionView | undefined;
  let newestPrReference: string | undefined;
  for (const bot of visible) {
    const queue = work.get(bot.id);
    if (!queue) continue;
    const color = botLook(bot).color;
    // The queue already carries the rows in lane order and newest first inside each lane.
    for (const row of queue.rows) {
      const session = row.session;
      const pullRequests = session.pullRequests ?? [];
      let pullRequest: string | undefined;
      if (pullRequests.length) {
        for (const pr of pullRequests) prKeys.add(pullRequestKey(pr));
        pullRequest = pullRequestReference(pullRequests.at(-1)!);
        if (newerSession(session, newestPrSession)) {
          newestPrSession = session;
          newestPrReference = pullRequest;
        }
      }
      if (newerSession(session, newestSession)) newestSession = session;
      sessions.push({
        sessionId: session.id,
        title: session.title,
        botId: bot.id,
        botName: bot.name,
        color,
        workspaceName: workspaceName(session.cwd, session.displayCwd, session.worker?.name),
        workspacePath: session.displayCwd || session.cwd,
        ...(session.worker?.name ? { worker: session.worker.name } : {}),
        lane: row.lane,
        laneLabel: WORK_LANE_LABELS[row.lane],
        statusText: sessionStatusLabel(session),
        ...(pullRequest !== undefined ? { pullRequest } : {}),
      });
    }
  }

  const routineCount = visible.reduce((sum, bot) => sum + (bot.routines ?? 0), 0);
  const outputs: BotsBoardOutput[] = [
    {
      kind: "pull-requests",
      label: "Pull requests",
      count: prKeys.size,
      detail: prKeys.size > 0 && newestPrReference !== undefined ? newestPrReference : "None yet",
    },
    {
      kind: "routines",
      label: "Routines",
      count: routineCount,
      detail: routineCount > 0 ? `${routineCount} scheduled` : "None yet",
    },
    {
      kind: "sessions",
      label: "Sessions started",
      count: sessions.length,
      detail: newestSession ? newestSession.title : "None yet",
    },
  ];

  return { empty: bots.length === 0, bots: botCards, sessions, outputs };
}
