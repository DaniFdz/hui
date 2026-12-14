/**
 * `<hui-agent-tree>`: reusable foldable hierarchy of bots, sessions and subagents, used in the Work pane Activity
 * view, the Bots panel and the Dashboard Tree tab. Owns only local branch-collapse state; tree projection lives in
 * `lib/agent-tree.ts`.
 */
import { html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { HuiElement } from "../lit/hui-element.ts";
import { formatCompactDuration, nodeElapsedMs, type AgentTreeNode } from "../lib/agent-tree.ts";
import { navigationPath } from "../lib/navigation.ts";
import { sessionStatusLabel } from "../lib/session/labels.ts";
import { loadViewAssets } from "../lib/view-assets.ts";

loadViewAssets(() => import("../styles/agent-activity.css"));

const chevronIcon = html`<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>`;

function nodeTone(node: AgentTreeNode): "busy" | "warn" | "danger" | "rest" {
  const status = node.session.status;
  if (status === "error" || status === "disconnected" || node.session.runFailed) return "danger";
  if (status === "waiting") return "warn";
  if (status === "running" || status === "starting" || status === "reconnecting") return "busy";
  return "rest";
}

function shortModel(model: string | undefined): string {
  if (!model) return "";
  const slash = model.lastIndexOf("/");
  return slash >= 0 ? model.slice(slash + 1) : model;
}

@customElement("hui-agent-tree")
export class HuiAgentTree extends HuiElement {
  @property({ attribute: false }) roots: readonly AgentTreeNode[] = [];
  @property() activeSessionId = "";
  @property({ type: Number }) now = Date.now();
  @property() emptyText = "No connected agents or bots yet.";
  @property({ attribute: false }) onOpenSession?: (sessionId: string) => void;
  @state() private collapsed = new Set<string>();

  private toggle(id: string): void {
    const next = new Set(this.collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.collapsed = next;
  }

  private openSession(event: MouseEvent, id: string): void {
    if (!this.onOpenSession) return;
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    this.onOpenSession(id);
  }

  private renderNode(node: AgentTreeNode): TemplateResult {
    const { session, children, rollup, coordination } = node;
    const hasChildren = children.length > 0;
    const isCollapsed = hasChildren && this.collapsed.has(session.id);
    const active = this.activeSessionId === session.id;
    const tone = nodeTone(node);
    const elapsed = nodeElapsedMs(session, this.now);
    const model = shortModel(session.model);
    const descCount = rollup.total - 1;

    return html`<li class="agent-tree__node" data-testid="agent-tree-node" data-session-id=${session.id}>
      <div class="agent-tree__card ${active ? "agent-tree__card--active" : ""}" data-tone=${tone}>
        ${hasChildren
          ? html`<button type="button" class="agent-tree__toggle" aria-expanded=${String(!isCollapsed)}
              aria-label=${`${isCollapsed ? "Expand" : "Collapse"} ${session.title}`}
              @click=${() => this.toggle(session.id)}>${chevronIcon}</button>`
          : html`<span class="agent-tree__leaf-spacer" aria-hidden="true"></span>`}
        <a class="agent-tree__link" href=${navigationPath({ kind: "session", id: session.id })}
          @click=${(event: MouseEvent) => this.openSession(event, session.id)}>
          <span class="agent-tree__dot" aria-hidden="true"></span>
          <span class="agent-tree__title">${session.title}</span>
          <span class="agent-tree__chips">
            ${node.kind === "bot" ? html`<span class="agent-tree__chip agent-tree__chip--bot">Bot</span>` : nothing}
            ${node.kind === "subagent" ? html`<span class="agent-tree__chip agent-tree__chip--subagent">Subagent</span>` : nothing}
            ${coordination ? html`<span class="agent-tree__chip">${coordination.state}</span>` : nothing}
            ${coordination?.prLabel ? html`<span class="agent-tree__chip agent-tree__chip--mono">${coordination.prLabel}</span>` : nothing}
            ${model ? html`<span class="agent-tree__chip agent-tree__chip--mono">${model}</span>` : nothing}
            ${tone === "busy" ? html`<span class="agent-tree__chip agent-tree__chip--ok">${sessionStatusLabel(session)}</span>`
              : tone === "warn" ? html`<span class="agent-tree__chip agent-tree__chip--warn">${sessionStatusLabel(session)}</span>`
                : tone === "danger" ? html`<span class="agent-tree__chip agent-tree__chip--danger">${sessionStatusLabel(session)}</span>`
                  : nothing}
            ${isCollapsed && descCount > 0 ? html`<span class="agent-tree__chip" data-testid="agent-tree-rollup">+${descCount}${rollup.active ? ` · ${rollup.active} active` : ""}${rollup.waiting ? ` · ${rollup.waiting} waiting` : ""}${rollup.failed ? ` · ${rollup.failed} failed` : ""}</span>` : nothing}
            ${elapsed !== undefined ? html`<span class="agent-tree__chip agent-tree__chip--mono">${formatCompactDuration(elapsed)}</span>` : nothing}
          </span>
        </a>
      </div>
      ${hasChildren && !isCollapsed
        ? html`<ul class="agent-tree__children">${children.map((child) => this.renderNode(child))}</ul>`
        : nothing}
    </li>`;
  }

  override render() {
    if (!this.roots.length) {
      return html`<p class="agent-activity__empty" data-testid="agent-tree-empty">${this.emptyText}</p>`;
    }
    return html`<div class="agent-tree" data-testid="agent-tree">
      <ul class="agent-tree__list">${this.roots.map((root) => this.renderNode(root))}</ul>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap { "hui-agent-tree": HuiAgentTree }
}
