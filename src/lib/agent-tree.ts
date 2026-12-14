/**
 * Pure projection of HUI's live Agent & Bot Tree: turns the flat session list and optional coordination board into a
 * foldable forest connecting bots to the sessions they started (`createdBy`) and sessions to their subagents
 * (`parentId`), with single-pass indexing and rolled-up branch counts. Rendering belongs to `components/agent-tree.ts`.
 */
import type { CoordinationSessionRow, CoordinationSessionState, CoordinationSnapshot } from "../api/schema/coordination.ts";
import type { SessionGroup, SessionView } from "../api/schema/sessions.ts";

export type AgentNodeKind = "bot" | "agent" | "subagent";
export type AgentEdgeKind = "root" | "subagent" | "created-by-bot";

export type AgentBranchRollup = {
  total: number;
  active: number;
  waiting: number;
  failed: number;
};

export type AgentNodeCoordination = {
  state: CoordinationSessionState;
  prLabel?: string;
  prUrl?: string;
  dependsOnCount: number;
};

export type AgentTreeNode = {
  session: SessionView;
  kind: AgentNodeKind;
  edge: AgentEdgeKind;
  depth: number;
  children: readonly AgentTreeNode[];
  rollup: AgentBranchRollup;
  coordination?: AgentNodeCoordination;
};

export type AgentForestOptions = {
  includeArchived?: boolean;
  /** Keep only roots that are bots, have children, or are actively running/waiting. */
  onlyActiveOrConnected?: boolean;
};

const ACTIVE_STATUSES = new Set<SessionView["status"]>(["running", "starting", "reconnecting"]);
const WAITING_STATUSES = new Set<SessionView["status"]>(["waiting"]);
const FAILED_STATUSES = new Set<SessionView["status"]>(["error", "disconnected"]);

function isActive(session: SessionView): boolean {
  return ACTIVE_STATUSES.has(session.status);
}

function isWaiting(session: SessionView): boolean {
  return WAITING_STATUSES.has(session.status);
}

function isFailed(session: SessionView): boolean {
  return FAILED_STATUSES.has(session.status) || Boolean(session.runFailed);
}

function nodeKind(session: SessionView): AgentNodeKind {
  if (session.bot) return "bot";
  if (session.subagent || session.parentId) return "subagent";
  return "agent";
}

function coordinationMap(board: CoordinationSnapshot | undefined): Map<string, CoordinationSessionRow> {
  const rows = new Map<string, CoordinationSessionRow>();
  if (!board) return rows;
  for (const group of board.groups) {
    for (const row of group.sessions) rows.set(row.sessionId, row);
  }
  return rows;
}

function nodeUrgency(node: AgentTreeNode): number {
  if (node.rollup.waiting > 0 || node.rollup.failed > 0) return 0;
  if (node.rollup.active > 0) return 1;
  if (node.children.length > 0) return 2;
  return 3;
}

function compareNodes(a: AgentTreeNode, b: AgentTreeNode): number {
  return nodeUrgency(a) - nodeUrgency(b)
    || b.session.updatedAt.localeCompare(a.session.updatedAt)
    || a.session.id.localeCompare(b.session.id);
}

type IndexedSessions = {
  sessions: SessionView[];
  byId: Map<string, SessionView>;
  parentOf: Map<string, { parentId: string; edge: Exclude<AgentEdgeKind, "root"> }>;
  childrenOf: Map<string, { session: SessionView; edge: Exclude<AgentEdgeKind, "root"> }[]>;
};

function indexSessions(groups: readonly SessionGroup[], includeArchived: boolean): IndexedSessions {
  const sessions: SessionView[] = [];
  const byId = new Map<string, SessionView>();
  const botSessionByBotId = new Map<string, string>();

  for (const group of groups) {
    for (const session of group.sessions) {
      if (session.archived && !includeArchived) continue;
      if (byId.has(session.id)) continue;
      sessions.push(session);
      byId.set(session.id, session);
      if (session.bot) botSessionByBotId.set(session.bot.id, session.id);
    }
  }

  const parentOf = new Map<string, { parentId: string; edge: Exclude<AgentEdgeKind, "root"> }>();
  const childrenOf = new Map<string, { session: SessionView; edge: Exclude<AgentEdgeKind, "root"> }[]>();

  for (const session of sessions) {
    let parentId: string | undefined;
    let edge: Exclude<AgentEdgeKind, "root"> | undefined;
    if (session.parentId && session.parentId !== session.id && byId.has(session.parentId)) {
      parentId = session.parentId;
      edge = "subagent";
    } else if (session.createdBy) {
      const botSessionId = botSessionByBotId.get(session.createdBy.id);
      if (botSessionId && botSessionId !== session.id) {
        parentId = botSessionId;
        edge = "created-by-bot";
      }
    }
    if (!parentId || !edge) continue;
    parentOf.set(session.id, { parentId, edge });
    const list = childrenOf.get(parentId);
    if (list) list.push({ session, edge });
    else childrenOf.set(parentId, [{ session, edge }]);
  }

  return { sessions, byId, parentOf, childrenOf };
}

function buildNode(
  session: SessionView,
  edge: AgentEdgeKind,
  depth: number,
  index: IndexedSessions,
  coordRows: ReadonlyMap<string, CoordinationSessionRow>,
  ancestors: Set<string>,
): AgentTreeNode {
  ancestors.add(session.id);
  const rawChildren = index.childrenOf.get(session.id) ?? [];
  const children: AgentTreeNode[] = [];
  for (const child of rawChildren) {
    if (ancestors.has(child.session.id)) continue;
    children.push(buildNode(child.session, child.edge, depth + 1, index, coordRows, ancestors));
  }
  ancestors.delete(session.id);
  children.sort(compareNodes);

  const rollup: AgentBranchRollup = {
    total: 1,
    active: isActive(session) ? 1 : 0,
    waiting: isWaiting(session) ? 1 : 0,
    failed: isFailed(session) ? 1 : 0,
  };
  for (const child of children) {
    rollup.total += child.rollup.total;
    rollup.active += child.rollup.active;
    rollup.waiting += child.rollup.waiting;
    rollup.failed += child.rollup.failed;
  }

  const row = coordRows.get(session.id);
  const coordination: AgentNodeCoordination | undefined = row
    ? {
        state: row.state,
        ...(row.prLabel ? { prLabel: row.prLabel } : {}),
        ...(row.prUrl ? { prUrl: row.prUrl } : {}),
        dependsOnCount: row.dependsOn.length,
      }
    : undefined;

  return {
    session,
    kind: nodeKind(session),
    edge,
    depth,
    children,
    rollup,
    ...(coordination ? { coordination } : {}),
  };
}

/** All top-level agent and bot trees across `groups`, sorted with waiting/failed and active branches first. */
export function buildAgentForest(
  groups: readonly SessionGroup[],
  board?: CoordinationSnapshot,
  options: AgentForestOptions = {},
): AgentTreeNode[] {
  const index = indexSessions(groups, options.includeArchived === true);
  const coordRows = coordinationMap(board);
  const roots: AgentTreeNode[] = [];
  const ancestors = new Set<string>();
  const placed = new Set<string>();

  const markPlaced = (node: AgentTreeNode): void => {
    placed.add(node.session.id);
    for (const child of node.children) markPlaced(child);
  };

  const keep = (node: AgentTreeNode): boolean =>
    !options.onlyActiveOrConnected
    || node.children.length > 0
    || node.kind === "bot"
    || node.rollup.active > 0
    || node.rollup.waiting > 0
    || node.rollup.failed > 0;

  for (const session of index.sessions) {
    if (index.parentOf.has(session.id)) continue;
    const node = buildNode(session, "root", 0, index, coordRows, ancestors);
    markPlaced(node);
    if (keep(node)) roots.push(node);
  }

  // Promote any cyclic component so corrupted parentId/createdBy cycles never silently vanish.
  for (const session of index.sessions) {
    if (placed.has(session.id)) continue;
    const node = buildNode(session, "root", 0, index, coordRows, ancestors);
    markPlaced(node);
    if (keep(node)) roots.push(node);
  }

  roots.sort(compareNodes);
  return roots;
}

/** The full tree that `sessionId` belongs to, rooted at its highest ancestor (bot or parent session). */
export function sessionAgentTree(
  groups: readonly SessionGroup[],
  sessionId: string,
  board?: CoordinationSnapshot,
): AgentTreeNode | undefined {
  if (!sessionId) return undefined;
  const index = indexSessions(groups, true);
  let current = sessionId;
  if (!index.byId.has(current)) return undefined;
  const seen = new Set<string>([current]);
  while (true) {
    const link = index.parentOf.get(current);
    if (!link || seen.has(link.parentId)) break;
    seen.add(link.parentId);
    current = link.parentId;
  }
  const root = index.byId.get(current);
  if (!root) return undefined;
  return buildNode(root, "root", 0, index, coordinationMap(board), new Set<string>());
}

/** Elapsed milliseconds for a session's subagent run or live update age. */
export function nodeElapsedMs(session: SessionView, now: number): number | undefined {
  if (session.subagent) {
    const start = Date.parse(session.subagent.startedAt);
    const end = session.subagent.endedAt ? Date.parse(session.subagent.endedAt) : now;
    if (Number.isFinite(start) && Number.isFinite(end)) return Math.max(0, end - start);
  }
  const created = Date.parse(session.createdAt);
  const updated = Date.parse(session.updatedAt);
  if (isActive(session) && Number.isFinite(updated)) return Math.max(0, now - updated);
  if (Number.isFinite(created) && Number.isFinite(updated)) return Math.max(0, updated - created);
  return undefined;
}

/** Compact human duration: "420ms", "12s", "3m 14s", "1h 5m". */
export function formatCompactDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0s";
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  const totalSeconds = Math.round(ms / 1_000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

/** Total agents/bots across a forest. */
export function forestTotals(forest: readonly AgentTreeNode[]): AgentBranchRollup {
  const totals: AgentBranchRollup = { total: 0, active: 0, waiting: 0, failed: 0 };
  for (const root of forest) {
    totals.total += root.rollup.total;
    totals.active += root.rollup.active;
    totals.waiting += root.rollup.waiting;
    totals.failed += root.rollup.failed;
  }
  return totals;
}
