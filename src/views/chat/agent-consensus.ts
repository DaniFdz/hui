/**
 * The Agent consensus board inside Run status: the question, the round and whether an option passed the quorum, one
 * fixed row per helper and per option joined by coloured connectors, and the reasons of helpers who differ from the
 * consensus. Read-only: the operator reads it, the subagents vote through the gateway, and the lines step back for a
 * narrow panel where each helper row names its own pick.
 */
import { html, nothing, svg, type TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { AgentConsensus, SubagentTaskView } from "../../api/sessions.ts";
import {
  consensusGeometry,
  consensusLinePath,
  consensusTally,
  dissentReasons,
} from "../../lib/agent-consensus.ts";
import { agentColor } from "../../lib/subagent-activity.ts";

export type AgentConsensusProps = {
  tasks: readonly SubagentTaskView[];
  consensus: AgentConsensus;
  /** Names the section's heading uniquely in the page. */
  idPrefix: string;
};

export function renderAgentConsensus(props: AgentConsensusProps): TemplateResult | typeof nothing {
  const { tasks, consensus, idPrefix } = props;
  if (!tasks.length) return nothing;
  const tally = consensusTally(tasks, consensus);
  const geometry = consensusGeometry(tasks.length, consensus.options.length);
  const optionIndex = new Map(consensus.options.map((option, index) => [option.id, index]));
  const optionsById = new Map(consensus.options.map((option) => [option.id, option]));
  const lines = tasks.flatMap((task, index) => {
    const vote = tally.votesByAgent.get(task.taskId);
    const target = vote ? optionIndex.get(vote.option) : undefined;
    if (target === undefined) return [];
    return [{ taskId: task.taskId, d: consensusLinePath(index, target, geometry), color: agentColor(index) }];
  });
  const reasons = dissentReasons(tasks, consensus, tally);
  const titleId = `${idPrefix}-consensus-title`;
  return html`<section class="chat-run-status__section chat-consensus" aria-labelledby=${titleId} data-testid="agent-consensus">
    <div class="chat-run-status__section-head">
      <span class="chat-run-status__section-title" id=${titleId}>Consensus</span>
      <span class="chat-run-status__meta">${tally.status}</span>
    </div>
    <div class="chat-consensus__head">
      <p class="chat-consensus__question">${consensus.question}</p>
      <span class="chat-consensus__badge" data-consensus=${tally.hasConsensus ? "yes" : "no"}>${tally.badge}</span>
    </div>
    <span class="sr-only" role="status" aria-live="polite">${`${tally.status} · ${tally.badge}`}</span>
    <div class="chat-consensus__board" style=${`--consensus-height: ${geometry.height}px`}>
      <ul class="chat-consensus__agents">
        ${repeat(tasks, (task) => task.taskId, (task, index) => {
          const vote = tally.votesByAgent.get(task.taskId);
          const picked = vote ? optionsById.get(vote.option)?.label : undefined;
          return html`<li class="chat-consensus__agent" data-agent-task-id=${task.taskId} style=${`--agent-color: ${agentColor(index)}`}>
            <span class="chat-consensus__dot" aria-hidden="true"></span>
            <span class="chat-consensus__name">${task.title}</span>
            <span class="chat-consensus__pick" data-voted=${vote ? "true" : "false"}>${picked ?? "Thinking…"}</span>
          </li>`;
        })}
      </ul>
      ${svg`<svg class="chat-consensus__lines" viewBox=${`0 0 100 ${geometry.height}`} preserveAspectRatio="none" aria-hidden="true">
        ${lines.map((line) => svg`<path d=${line.d} style=${`stroke: ${line.color}`} vector-effect="non-scaling-stroke"></path>`)}
      </svg>`}
      <ul class="chat-consensus__options">
        ${repeat(consensus.options, (option) => option.id, (option) => {
          const count = tally.counts.get(option.id) ?? 0;
          const chosen = tally.hasConsensus && tally.winner?.id === option.id;
          return html`<li class="chat-consensus__option" data-option-id=${option.id} data-consensus-option=${chosen ? "true" : "false"}>
            <span class="chat-consensus__option-copy">
              <span class="chat-consensus__option-label">${option.label}</span>
              ${option.detail ? html`<span class="chat-consensus__option-detail">${option.detail}</span>` : nothing}
            </span>
            <span class="chat-consensus__option-count">${count} ${count === 1 ? "vote" : "votes"}</span>
          </li>`;
        })}
      </ul>
    </div>
    ${reasons.length === 0 ? nothing : html`<div class="chat-consensus__reasons">
      <p class="chat-consensus__reasons-title">Dissent</p>
      <ul class="chat-consensus__reasons-list">
        ${reasons.map((reason) => html`<li><strong>${reason.agent}</strong> · ${reason.optionLabel}: ${reason.reason}</li>`)}
      </ul>
    </div>`}
  </section>`;
}
