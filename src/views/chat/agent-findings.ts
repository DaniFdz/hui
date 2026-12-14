/**
 * The Agent findings section inside Run status: one row per helper with its current step and checks done of total,
 * a filter that hides agents and their findings, and the latest findings as a polite live feed. Pure render: the
 * host element owns the filter, the gateway owns the reports, and a finding's `path:line` links to the Files view.
 */
import { html, nothing, type TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { AgentFinding, AgentFindingSeverity, SubagentTaskView } from "../../api/sessions.ts";
import { relativeTime } from "../../lib/message-metadata.ts";
import { agentColor } from "../../lib/subagent-activity.ts";
import {
  batchFindings,
  findingAgentCount,
  findingAgentPercent,
  findingAgentStep,
  FINDINGS_FEED_LIMIT,
  findingSummary,
  splitFindingLocation,
  visibleAgents,
  visibleFindings,
} from "../../lib/agent-findings.ts";

export type AgentFindingsProps = {
  tasks: readonly SubagentTaskView[];
  findings: readonly AgentFinding[];
  /** Task ids the operator filtered out of the feed; empty shows every agent. */
  excluded: ReadonlySet<string>;
  now: number;
  /** Names the heading and feed labels uniquely in the page. */
  idPrefix: string;
  onToggle?: (taskId: string) => void;
};

const SEVERITY_LABEL: Record<AgentFindingSeverity, string> = { critical: "Critical", warning: "Warning", note: "Note" };
const REGION_LABEL = "Findings";

function renderAgentRow(props: AgentFindingsProps, task: SubagentTaskView, index: number): TemplateResult {
  const pressed = !props.excluded.has(task.taskId);
  const step = findingAgentStep(task);
  const count = findingAgentCount(task);
  const percent = findingAgentPercent(task);
  return html`<li>
    <button type="button" class="chat-findings__agent" data-agent-task-id=${task.taskId}
      style=${`--agent-color: ${agentColor(index)}`} aria-pressed=${pressed ? "true" : "false"} @click=${() => props.onToggle?.(task.taskId)}>
      <span class="chat-findings__dot" aria-hidden="true"></span>
      <span class="chat-findings__agent-copy">
        <span class="chat-findings__agent-line">
          <span class="chat-findings__agent-name">${task.title}</span>
          <span class="chat-findings__agent-step">${step}</span>
        </span>
        ${percent === undefined ? nothing : html`<span class="chat-findings__bar" aria-hidden="true"><i style=${`width:${percent}%`}></i></span>`}
      </span>
      <span class="chat-findings__agent-count">${count}</span>
    </button>
  </li>`;
}

function renderFindingRow(finding: AgentFinding, tasks: readonly SubagentTaskView[], now: number): TemplateResult {
  const agent = tasks.find((task) => task.taskId === finding.taskId)?.title ?? "Subagent";
  const at = Date.parse(finding.at);
  const location = splitFindingLocation(finding.location);
  return html`<li class="chat-findings__finding" data-finding-id=${finding.id}>
    <span class="chat-findings__severity chat-findings__severity--${finding.severity}">${SEVERITY_LABEL[finding.severity]}</span>
    <span class="chat-findings__finding-copy">
      <span class="chat-findings__finding-title">${finding.title}</span>
      <span class="chat-findings__finding-meta">
        <span class="chat-findings__finding-agent">${agent}</span>
        ${finding.location
          ? html`<span class="chat-findings__finding-where">${location
              ? html`<hui-file-ref data-path=${location.path} data-line=${location.line ?? nothing}>${finding.location}</hui-file-ref>`
              : finding.location}</span>`
          : nothing}
        ${Number.isFinite(at) ? html`<span class="chat-findings__finding-time">${relativeTime(at, now)}</span>` : nothing}
      </span>
    </span>
  </li>`;
}

export function renderAgentFindings(props: AgentFindingsProps): TemplateResult | typeof nothing {
  const { tasks, findings, excluded, idPrefix } = props;
  if (!tasks.length) return nothing;
  const batch = batchFindings(findings, tasks);
  const summary = findingSummary(tasks, batch);
  const visible = visibleFindings(findings, tasks, excluded, FINDINGS_FEED_LIMIT);
  const active = visibleAgents(tasks, excluded);
  const empty = batch.length === 0
    ? "No findings yet."
    : active.length === 0
      ? "All agents are filtered out."
      : "No findings from the selected agents.";
  const titleId = `${idPrefix}-title`;
  const feedId = `${idPrefix}-feed`;
  return html`<section class="chat-run-status__section chat-findings" aria-labelledby=${titleId} data-testid="agent-findings">
    <div class="chat-run-status__section-head">
      <span class="chat-run-status__section-title" id=${titleId}>${REGION_LABEL}</span>
      ${summary ? html`<span class="chat-run-status__meta">${summary}</span>` : nothing}
    </div>
    <ul class="chat-findings__agents">
      ${repeat(tasks, (task) => task.taskId, (task, index) => renderAgentRow(props, task, index))}
    </ul>
    <p class="chat-findings__eyebrow" id=${feedId}>Latest findings</p>
    <ul class="chat-findings__feed" role="log" aria-live="polite" aria-relevant="additions" aria-labelledby=${feedId}>
      ${repeat(visible, (finding) => finding.id, (finding) => renderFindingRow(finding, tasks, props.now))}
    </ul>
    ${visible.length === 0 ? html`<p class="chat-findings__empty">${empty}</p>` : nothing}
  </section>`;
}
