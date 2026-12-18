/**
 * Pure projection of HUI's live Agent & Bot Tree: turns the flat session list and optional coordination board into a
 * foldable forest connecting bots to the sessions they started (`createdBy`) and sessions to their subagents
 * (`parentId`), with single-pass indexing and rolled-up branch counts. It also scopes the tree to one focused
 * conversation's own branch (the ancestors it came through, keeping only the child on the way down, and every subagent
 * the focus started) and prunes finished branches for the `Show N finished` toggles, recomputing the counts the views
 * draw. Rendering belongs to `components/agent-tree.ts`.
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
};

const ACTIVE_STATUSES = new Set<SessionView["status"]>(["running", "starting", "reconnecting"]);
const WAITING_STATUSES = new Set<SessionView["status"]>(["waiting"]);
const FAILED_STATUSES = new Set<SessionView["status"]>(["error", "disconnected"]);
/** The statuses a card paints as live work rather than a finished tone (`components/agent-tree.ts`'s `nodeTone`). */
const LIVE_STATUSES = new Set<SessionView["status"]>(["running", "starting", "reconnecting", "waiting", "error", "disconnected"]);

function isActive(session: SessionView): boolean {
  return ACTIVE_STATUSES.has(session.status);
}

function isWaiting(session: SessionView): boolean {
  return WAITING_STATUSES.has(session.status);
}

function isFailed(session: SessionView): boolean {
  return FAILED_STATUSES.has(session.status) || Boolean(session.runFailed);
}

/** Whether a session still shows live work: its card draws running, waiting or failed, so finished pruning keeps it.
 * `session.runFailed` counts, exactly as the card's failed tone does. */
export function sessionHasLiveWork(session: SessionView): boolean {
  return LIVE_STATUSES.has(session.status) || session.runFailed === true;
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
  const archivedIds = new Set<string>();
  const candidates: SessionView[] = [];
  const candidateById = new Map<string, SessionView>();
  // Bot chats by bot id: the candidates that are drawn, and the archived ones that were left out, so a session a bot
  // started is seen to hang off a hidden bot and a live bot chat still wins over an archived one for the same id.
  const botSessionByBotId = new Map<string, string>();
  const archivedBotSessionByBotId = new Map<string, string>();
  for (const group of groups) {
    for (const session of group.sessions) {
      if (session.archived) {
        archivedIds.add(session.id);
        if (!includeArchived) {
          if (session.bot && !archivedBotSessionByBotId.has(session.bot.id)) archivedBotSessionByBotId.set(session.bot.id, session.id);
          continue;
        }
      }
      if (candidateById.has(session.id)) continue;
      candidates.push(session);
      candidateById.set(session.id, session);
      if (session.bot && !botSessionByBotId.has(session.bot.id)) botSessionByBotId.set(session.bot.id, session.id);
    }
  }
  for (const botId of botSessionByBotId.keys()) archivedBotSessionByBotId.delete(botId);
  const botSessionIdOf = (botId: string): string | undefined =>
    botSessionByBotId.get(botId) ?? archivedBotSessionByBotId.get(botId);

  // A session whose parent chain, or whose `createdBy` bot link, reaches an archived (excluded) session leaves the index
  // with it rather than being promoted as a new root. A parent id that is simply missing keeps the orphan-root
  // behaviour below.
  const reachesArchivedMemo = new Map<string, boolean>();
  const reachesArchived = (id: string): boolean => {
    const trail: string[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined = id;
    let result = false;
    while (cursor) {
      if (archivedIds.has(cursor)) { result = true; break; }
      const known = reachesArchivedMemo.get(cursor);
      if (known !== undefined) { result = known; break; }
      const current = candidateById.get(cursor);
      if (!current) break;
      const botSessionId = current.createdBy ? botSessionIdOf(current.createdBy.id) : undefined;
      if (botSessionId && botSessionId !== current.id && archivedIds.has(botSessionId)) { result = true; break; }
      if (seen.has(cursor)) break;
      seen.add(cursor);
      trail.push(cursor);
      if (!current.parentId || current.parentId === current.id) break;
      cursor = current.parentId;
    }
    for (const visited of trail) reachesArchivedMemo.set(visited, result);
    return result;
  };
  const sessions = includeArchived ? candidates : candidates.filter((session) => !reachesArchived(session.id));
  const byId = new Map<string, SessionView>();
  for (const session of sessions) byId.set(session.id, session);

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

function rollupOf(session: SessionView, children: readonly AgentTreeNode[]): AgentBranchRollup {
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
  return rollup;
}

function makeNode(
  session: SessionView,
  edge: AgentEdgeKind,
  depth: number,
  children: readonly AgentTreeNode[],
  coordRows: ReadonlyMap<string, CoordinationSessionRow>,
): AgentTreeNode {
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
    rollup: rollupOf(session, children),
    ...(coordination ? { coordination } : {}),
  };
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
  return makeNode(session, edge, depth, children, coordRows);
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

  for (const session of index.sessions) {
    if (index.parentOf.has(session.id)) continue;
    const node = buildNode(session, "root", 0, index, coordRows, ancestors);
    markPlaced(node);
    roots.push(node);
  }

  // Promote any cyclic component so corrupted parentId/createdBy cycles never silently vanish.
  for (const session of index.sessions) {
    if (placed.has(session.id)) continue;
    const node = buildNode(session, "root", 0, index, coordRows, ancestors);
    markPlaced(node);
    roots.push(node);
  }

  roots.sort(compareNodes);
  return roots;
}

/** The focused conversation's own branch: the highest ancestor it came through (a bot or a parent session), each
 * ancestor keeping only the child on the path down to `sessionId`, and `sessionId` keeping every subagent it started.
 * Sibling sessions an ancestor created are left out, so the tree reads in O(path + focused subtree).
 *
 * `includeArchived` defaults to true, since the Activity view can focus a session that was archived; the bot panel
 * passes false. */
export function sessionAgentTree(
  groups: readonly SessionGroup[],
  sessionId: string,
  board?: CoordinationSnapshot,
  options: { includeArchived?: boolean } = {},
): AgentTreeNode | undefined {
  if (!sessionId) return undefined;
  const index = indexSessions(groups, options.includeArchived !== false);
  if (!index.byId.has(sessionId)) return undefined;

  // The chain the focus came through, highest ancestor first.
  const chain: SessionView[] = [];
  const seen = new Set<string>();
  let current = sessionId;
  while (true) {
    const session = index.byId.get(current);
    if (!session || seen.has(current)) break;
    seen.add(current);
    chain.unshift(session);
    const link = index.parentOf.get(current);
    if (!link || seen.has(link.parentId)) break;
    current = link.parentId;
  }

  const focus = chain[chain.length - 1]!;
  const coordRows = coordinationMap(board);
  const ancestors = new Set(chain.slice(0, -1).map((session) => session.id));
  const focusEdge: AgentEdgeKind = chain.length === 1 ? "root" : index.parentOf.get(focus.id)?.edge ?? "subagent";
  let node = buildNode(focus, focusEdge, chain.length - 1, index, coordRows, ancestors);
  for (let at = chain.length - 2; at >= 0; at -= 1) {
    const parent = chain[at]!;
    const edge: AgentEdgeKind = at === 0 ? "root" : index.parentOf.get(parent.id)?.edge ?? "subagent";
    node = makeNode(parent, edge, at, [node], coordRows);
  }
  return node;
}

type PruneKeep = (node: AgentTreeNode) => boolean;

/** One branch with finished nodes dropped: a node stays when it is kept or still holds a kept descendant, and its
 * rollup is recomputed from the children that stayed. */
function pruneBranch(node: AgentTreeNode, keep: PruneKeep, force: boolean): { node: AgentTreeNode | undefined; hidden: number } {
  const children: AgentTreeNode[] = [];
  for (const child of node.children) {
    const kept = pruneBranch(child, keep, false);
    if (kept.node) children.push(kept.node);
  }
  if (!force && !keep(node) && children.length === 0) return { node: undefined, hidden: node.rollup.total };
  const kept = { ...node, children, rollup: rollupOf(node.session, children) };
  return { node: kept, hidden: node.rollup.total - kept.rollup.total };
}

/** Drops every finished branch of one tree: a node stays only while it is live or still holds live work below it. */
function pruneFinishedTree(root: AgentTreeNode): { root: AgentTreeNode | undefined; hidden: number } {
  const kept = pruneBranch(root, (node) => sessionHasLiveWork(node.session), false);
  return { root: kept.node, hidden: kept.hidden };
}

/** Drops the roots of a forest that hold no live work. */
export function pruneFinishedForest(forest: readonly AgentTreeNode[]): { forest: AgentTreeNode[]; hidden: number } {
  const kept: AgentTreeNode[] = [];
  let hidden = 0;
  for (const root of forest) {
    const branch = pruneFinishedTree(root);
    hidden += branch.hidden;
    if (branch.root) kept.push(branch.root);
  }
  return { forest: kept, hidden };
}

/** Prunes a focused lineage: the root and every node on the path down to `focusId` always stay, since that is the
 * conversation the operator is looking at, while finished branches off that path and below the focus fold away. */
export function pruneFocusedTree(root: AgentTreeNode | undefined, focusId: string): { root: AgentTreeNode | undefined; hidden: number } {
  if (!root) return { root: undefined, hidden: 0 };
  const path = new Set<string>();
  const find = (node: AgentTreeNode): boolean => {
    if (node.session.id === focusId) {
      path.add(node.session.id);
      return true;
    }
    for (const child of node.children) {
      if (find(child)) {
        path.add(node.session.id);
        return true;
      }
    }
    return false;
  };
  find(root);
  const keep: PruneKeep = (node) => path.has(node.session.id) || sessionHasLiveWork(node.session);
  const kept = pruneBranch(root, keep, true);
  return { root: kept.node, hidden: kept.hidden };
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
