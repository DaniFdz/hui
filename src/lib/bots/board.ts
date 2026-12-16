/**
 * The Bots landing board's presentation model, read from the bots list and the
 * started-session work queues the app already holds: one card per visible bot,
 * the workspaces those bots worked in (grouped by worker and folder) with their
 * latest update and activity blocks, and the three output totals (pull
 * requests, routines and started sessions). Pure and synchronous: it makes no
 * reads of its own, keeps no timers, and shows empty data as it is.
 */
import { botLook, type BotView } from "./bots.ts";
import { botActivity, botActivityLabel, rosterBots, type BotActivity } from "./roster.ts";
import { WORK_LANE_LABELS, workLane, type WorkLane, type WorkQueue } from "./work-queue.ts";
import type { SessionPullRequest } from "../../api/schema/github.ts";
import type { SessionView } from "../../api/sessions.ts";

/** How many workspaces the board draws before `moreWorkspaces` reports the rest. */
export const BOARD_WORKSPACE_CAP = 8;
/** How many decorative activity blocks one workspace card keeps from its sessions. */
export const BOARD_BLOCKS_CAP = 12;
/** Longest pull request title shown after its number in the outputs lane. */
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

export type BotsBoardWorkspaceBot = { id: string; name: string; color: string };

/** One decorative activity bar: a started session's bot color and lane. */
export type BotsBoardBlock = { sessionId: string; botId: string; lane: WorkLane; color: string };

export type BotsBoardUpdate = {
  sessionId: string;
  title: string;
  botId: string;
  botName: string;
  color: string;
  lane: WorkLane;
  laneLabel: string;
  updatedAt: string;
};

export type BotsBoardWorkspace = {
  /** Worker id plus folder: what two sessions share to sit in one workspace. */
  key: string;
  name: string;
  path: string;
  workerId: string;
  /** The worker's display name when the sessions ran on a remote worker. */
  worker?: string;
  updates: number;
  latest: BotsBoardUpdate;
  bots: readonly BotsBoardWorkspaceBot[];
  blocks: readonly BotsBoardBlock[];
};

export type BotsBoardOutputKind = "pull-requests" | "routines" | "sessions";

export type BotsBoardOutput = { kind: BotsBoardOutputKind; label: string; count: number; detail: string };

export type BotsBoard = {
  /** No bot exists at all (archived and hidden bots included): the board shows its empty illustration. */
  empty: boolean;
  bots: readonly BotsBoardBot[];
  workspaces: readonly BotsBoardWorkspace[];
  moreWorkspaces: number;
  /** Always the same three: pull requests, routines and sessions started. */
  outputs: readonly BotsBoardOutput[];
};

type SessionEntry = {
  /** Worker id plus folder: what two sessions share to sit in one workspace. */
  key: string;
  workerId: string;
  worker?: string;
  bot: BotView;
  session: SessionView;
  color: string;
  lane: WorkLane;
};

type WorkspaceGroup = {
  key: string;
  workerId: string;
  worker?: string;
  cwd: string;
  entries: SessionEntry[];
};

/** Newest update first, then the workspace key and the session id: one sort both orders the sessions inside a
 * workspace and leads each workspace by its newest update (ties broken by key). */
function boardOrder(a: SessionEntry, b: SessionEntry): number {
  return b.session.updatedAt.localeCompare(a.session.updatedAt)
    || a.key.localeCompare(b.key)
    || a.session.id.localeCompare(b.session.id);
}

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

  // One sort for the whole board: walking it in order opens each workspace at its newest update (ties by key) and
  // fills it newest first, so neither the groups nor a second pass sorts again.
  const allEntries: SessionEntry[] = [];
  for (const bot of visible) {
    const queue = work.get(bot.id);
    if (!queue) continue;
    const color = botLook(bot).color;
    for (const row of queue.rows) {
      const session = row.session;
      const workerId = session.worker?.id ?? "local";
      allEntries.push({
        key: `${workerId}\u0000${session.cwd}`,
        workerId,
        ...(session.worker?.name ? { worker: session.worker.name } : {}),
        bot,
        session,
        color,
        lane: workLane(session),
      });
    }
  }
  allEntries.sort(boardOrder);

  const groups = new Map<string, WorkspaceGroup>();
  for (const entry of allEntries) {
    let group = groups.get(entry.key);
    if (!group) {
      group = { key: entry.key, workerId: entry.workerId, ...(entry.worker ? { worker: entry.worker } : {}), cwd: entry.session.cwd, entries: [] };
      groups.set(entry.key, group);
    } else if (!group.worker && entry.worker) {
      group.worker = entry.worker;
    }
    group.entries.push(entry);
  }

  const allWorkspaces: BotsBoardWorkspace[] = [];
  for (const group of groups.values()) {
    const entries = group.entries;
    const latest = entries[0]!;
    const latestSession = latest.session;
    const present = new Map<string, BotsBoardWorkspaceBot>();
    for (const entry of entries) {
      if (!present.has(entry.bot.id)) present.set(entry.bot.id, { id: entry.bot.id, name: entry.bot.name, color: entry.color });
    }
    allWorkspaces.push({
      key: group.key,
      name: workspaceName(group.cwd, latestSession.displayCwd, group.worker),
      path: latestSession.displayCwd || latestSession.cwd,
      workerId: group.workerId,
      ...(group.worker ? { worker: group.worker } : {}),
      updates: entries.length,
      latest: {
        sessionId: latestSession.id,
        title: latestSession.title,
        botId: latest.bot.id,
        botName: latest.bot.name,
        color: latest.color,
        lane: latest.lane,
        laneLabel: WORK_LANE_LABELS[latest.lane],
        updatedAt: latestSession.updatedAt,
      },
      bots: [...present.values()],
      blocks: entries.slice(0, BOARD_BLOCKS_CAP).map((entry) => ({
        sessionId: entry.session.id,
        botId: entry.bot.id,
        lane: entry.lane,
        color: entry.color,
      })),
    });
  }
  const workspaces = allWorkspaces.slice(0, BOARD_WORKSPACE_CAP);
  const moreWorkspaces = Math.max(0, allWorkspaces.length - workspaces.length);

  const prKeys = new Set<string>();
  let latestPrReference: string | undefined;
  for (const entry of allEntries) {
    const pullRequests = entry.session.pullRequests ?? [];
    if (!pullRequests.length) continue;
    for (const pr of pullRequests) prKeys.add(pullRequestKey(pr));
    // The newest session that has one names the detail with its own newest pull request.
    if (latestPrReference === undefined) latestPrReference = pullRequestReference(pullRequests.at(-1)!);
  }
  const routineCount = visible.reduce((sum, bot) => sum + (bot.routines ?? 0), 0);
  const sessionCount = allEntries.length;
  const latestSession = allEntries[0]?.session;
  const outputs: BotsBoardOutput[] = [
    {
      kind: "pull-requests",
      label: "Pull requests",
      count: prKeys.size,
      detail: prKeys.size > 0 && latestPrReference !== undefined ? latestPrReference : "None yet",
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
      count: sessionCount,
      detail: latestSession ? latestSession.title : "None yet",
    },
  ];

  return { empty: bots.length === 0, bots: botCards, workspaces, moreWorkspaces, outputs };
}
