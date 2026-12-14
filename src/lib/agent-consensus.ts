/**
 * Pure helpers for the Agent consensus board in Run status: one latest pick per helper, the option tally, whether
 * an option passes the session's quorum, the dissent reasons, and the fixed-row geometry of the connectors. The
 * gateway owns the round and the votes; the view only draws them.
 */
import type { AgentConsensus, ConsensusOption, ConsensusVote, SubagentTaskView } from "../api/sessions.ts";

/** Fixed row height: the connector geometry depends on it, and rows never jump while votes arrive. */
export const CONSENSUS_ROW_HEIGHT = 34;

export type ConsensusTally = {
  /** Helpers in the batch, answered or not. */
  total: number;
  answered: number;
  /** Votes from helpers in the batch, keyed by the option's id. */
  counts: ReadonlyMap<string, number>;
  /** Each helper's latest vote, keyed by task id. */
  votesByAgent: ReadonlyMap<string, ConsensusVote>;
  /** The option with the most votes when it alone passes the quorum; undefined otherwise. */
  winner: ConsensusOption | undefined;
  hasConsensus: boolean;
  /** "2 of 3 agree" or "No consensus". */
  badge: string;
  /** "Round 2 · 1 of 3 answered". */
  status: string;
};

/**
 * Tallies one round. Only helpers in the latest batch count, so a late vote from an older batch cannot change the
 * board. A consensus needs a unique most-picked option whose share of all helpers is more than `quorum`.
 */
export function consensusTally(tasks: readonly SubagentTaskView[], consensus: AgentConsensus): ConsensusTally {
  const total = tasks.length;
  const ids = new Set(tasks.map((task) => task.taskId));
  const votesByAgent = new Map<string, ConsensusVote>();
  for (const vote of consensus.votes) {
    if (ids.has(vote.agent)) votesByAgent.set(vote.agent, vote);
  }
  const counts = new Map<string, number>(consensus.options.map((option) => [option.id, 0]));
  for (const vote of votesByAgent.values()) {
    if (counts.has(vote.option)) counts.set(vote.option, (counts.get(vote.option) ?? 0) + 1);
  }
  let max = 0;
  let leaders: ConsensusOption[] = [];
  for (const option of consensus.options) {
    const count = counts.get(option.id) ?? 0;
    if (count > max) {
      max = count;
      leaders = [option];
    } else if (count === max && count > 0) {
      leaders.push(option);
    }
  }
  const winner = leaders.length === 1 && total > 0 && max / total > consensus.quorum ? leaders[0] : undefined;
  const hasConsensus = winner !== undefined;
  return {
    total,
    answered: votesByAgent.size,
    counts,
    votesByAgent,
    winner,
    hasConsensus,
    badge: winner && total > 0 ? `${counts.get(winner.id) ?? 0} of ${total} agree` : "No consensus",
    status: `Round ${consensus.round} · ${votesByAgent.size} of ${total} answered`,
  };
}

export type DissentReason = { taskId: string; agent: string; optionLabel: string; reason: string };

/** Reasons from helpers whose pick is not the consensus winner; with no consensus, every reason given. */
export function dissentReasons(tasks: readonly SubagentTaskView[], consensus: AgentConsensus, tally: ConsensusTally): DissentReason[] {
  const options = new Map(consensus.options.map((option) => [option.id, option.label]));
  return tasks.flatMap((task) => {
    const vote = tally.votesByAgent.get(task.taskId);
    if (!vote?.reason?.trim()) return [];
    if (tally.winner && vote.option === tally.winner.id) return [];
    return [{ taskId: task.taskId, agent: task.title, optionLabel: options.get(vote.option) ?? vote.option, reason: vote.reason.trim() }];
  });
}

export type ConsensusGeometry = {
  /** The taller of the two lists; the board is this many rows tall. */
  rows: number;
  /** Board height in pixels, the svg's viewBox height too. */
  height: number;
  agentY: (index: number) => number;
  optionY: (index: number) => number;
};

/** Fixed-row positions: both lists are centred against each other so rows never move as votes arrive. */
export function consensusGeometry(agentCount: number, optionCount: number, rowHeight = CONSENSUS_ROW_HEIGHT): ConsensusGeometry {
  const rows = Math.max(agentCount, optionCount, 1);
  const height = rows * rowHeight;
  const centred = (index: number, count: number) => ((rows - count) * rowHeight) / 2 + index * rowHeight + rowHeight / 2;
  return { rows, height, agentY: (index) => centred(index, agentCount), optionY: (index) => centred(index, optionCount) };
}

/** One cubic connector from an agent row's right edge (x=0) to its option row's left edge (x=100). */
export function consensusLinePath(agentIndex: number, optionIndex: number, geometry: ConsensusGeometry): string {
  const from = geometry.agentY(agentIndex);
  const to = geometry.optionY(optionIndex);
  return `M 0 ${from} C 35 ${from} 65 ${to} 100 ${to}`;
}
