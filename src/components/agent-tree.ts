/**
 * `<hui-agent-tree>`: spatial Agent & Bot Tree inspired by affectUI's Agent Tree — elevated rounded cards connected by
 * crisp branch lines, with role icons, model subtitles, soft tinted status pills, task summary lines, durations and
 * branch fold controls that roll child counts up onto one line. Adapts via container queries from wide org-chart rows
 * (Dashboard / wide Work pane) down to indented L-elbow branches (Bot panel / phone).
 */
import { html, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { HuiElement } from "../lit/hui-element.ts";
import { formatCompactDuration, nodeElapsedMs, type AgentTreeNode } from "../lib/agent-tree.ts";
import { navigationPath } from "../lib/navigation.ts";
import { sessionStatusLabel } from "../lib/session/labels.ts";
import { loadViewAssets } from "../lib/view-assets.ts";

loadViewAssets(() => import("../styles/agent-activity.css"));

const chevronIcon = html`<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>`;
const botGlyph = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 8V4H8" /><rect width="16" height="12" x="4" y="8" rx="2" /><path d="M2 14h2M20 14h2M15 13v2M9 13v2" /></svg>`;
const agentGlyph = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z" /></svg>`;
const subagentGlyph = html`<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3" /></svg>`;
const checkGlyph = html`<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>`;
const alertGlyph = html`<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" /><path d="M12 9v4M12 17h.01" /></svg>`;

type CardTone = "running" | "waiting" | "failed" | "done";

function nodeTone(node: AgentTreeNode): CardTone {
  const status = node.session.status;
  if (status === "error" || status === "disconnected" || node.session.runFailed) return "failed";
  if (status === "waiting") return "waiting";
  if (status === "running" || status === "starting" || status === "reconnecting") return "running";
  return "done";
}

function statusPillLabel(node: AgentTreeNode, tone: CardTone): string {
  if (tone === "done") return node.kind === "bot" ? "Ready" : "Done";
  if (tone === "running") return "Running";
  if (tone === "failed") return "Failed";
  return sessionStatusLabel(node.session);
}

function shortModel(model: string | undefined): string {
  if (!model) return "";
  const slash = model.lastIndexOf("/");
  return slash >= 0 ? model.slice(slash + 1) : model;
}

function cardSummary(node: AgentTreeNode): string {
  const { session, coordination } = node;
  if (session.failure) return session.failure;
  if (session.question?.title) return session.question.title;
  if (session.initialPrompt && !session.initialPrompt.startsWith("E2E_")) return session.initialPrompt;
  if (session.bot) return session.group ? `@${session.bot.handle} · ${session.group}` : `@${session.bot.handle}`;
  if (coordination?.prLabel) return `${session.group} · PR ${coordination.prLabel} (${coordination.state})`;
  if (coordination) return `${session.group} · ${coordination.state}`;
  return session.subagent ? `Subagent in ${session.group}` : session.group || session.displayCwd;
}

@customElement("hui-agent-tree")
export class HuiAgentTree extends HuiElement {
  @property({ attribute: false }) roots: readonly AgentTreeNode[] = [];
  @property() activeSessionId = "";
  @property({ type: Number }) now = Date.now();
  @property() emptyText = "No connected agents or bots yet.";
  @property({ attribute: false }) onOpenSession?: (sessionId: string) => void;
  @state() private collapsed = new Set<string>();

  private toggle(event: Event, id: string): void {
    event.preventDefault();
    event.stopPropagation();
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

  private renderCard(node: AgentTreeNode, hasChildren: boolean, isCollapsed: boolean): TemplateResult {
    const { session, rollup, coordination } = node;
    const active = this.activeSessionId === session.id;
    const tone = nodeTone(node);
    const elapsed = nodeElapsedMs(session, this.now);
    const model = shortModel(session.model) || (node.kind === "bot" ? "Bot" : node.kind === "subagent" ? "Subagent" : session.tool);
    const summary = cardSummary(node);
    const descCount = rollup.total - 1;
    const glyph = node.kind === "bot" ? botGlyph : node.kind === "subagent" ? subagentGlyph : agentGlyph;

    const href = session.bot
      ? navigationPath({ kind: "bot", id: session.bot.id })
      : navigationPath({ kind: "session", id: session.id });

    return html`<div class="at-card ${active ? "at-card--active" : ""}" data-tone=${tone} data-kind=${node.kind}>
      <a class="at-card__link" href=${href}
        @click=${(event: MouseEvent) => this.openSession(event, session.id)}>
        <div class="at-card__head">
          <span class="at-card__avatar at-card__avatar--${node.kind}" aria-hidden="true">${glyph}</span>
          <div class="at-card__ident">
            <span class="at-card__title">${session.title}</span>
            <span class="at-card__model">${model}</span>
          </div>
          <span class="at-status at-status--${tone}">
            ${tone === "running" ? html`<span class="at-status__spinner" aria-hidden="true"></span>`
              : tone === "done" ? checkGlyph
                : tone === "failed" ? alertGlyph
                  : html`<span class="at-status__dot" aria-hidden="true"></span>`}
            <span>${statusPillLabel(node, tone)}</span>
          </span>
        </div>
        ${summary ? html`<p class="at-card__summary">${summary}</p>` : nothing}
      </a>
      <div class="at-card__foot">
        <span class="at-card__metrics">
          ${coordination?.prLabel ? html`<span class="at-card__tag">${coordination.prLabel}</span>` : nothing}
          ${coordination ? html`<span class="at-card__tag">${coordination.state}</span>` : nothing}
          ${elapsed !== undefined ? html`<span class="at-card__time">${formatCompactDuration(elapsed)}</span>` : nothing}
        </span>
        ${hasChildren
          ? html`<button type="button" class="at-card__fold" aria-expanded=${String(!isCollapsed)}
              aria-label=${`${isCollapsed ? "Expand" : "Collapse"} ${session.title}`}
              @click=${(event: Event) => this.toggle(event, session.id)}>
              ${isCollapsed ? html`<span data-testid="agent-tree-rollup">+${descCount}</span>` : html`<span>${node.children.length}</span>`}
              ${isCollapsed && rollup.active ? html`<span class="at-card__fold-meta">· ${rollup.active} active</span>` : nothing}
              ${isCollapsed && rollup.failed ? html`<span class="at-card__fold-meta at-card__fold-meta--err">· ${rollup.failed} failed</span>` : nothing}
              ${chevronIcon}
            </button>`
          : nothing}
      </div>
    </div>`;
  }

  private renderNode(node: AgentTreeNode): TemplateResult {
    const hasChildren = node.children.length > 0;
    const isCollapsed = hasChildren && this.collapsed.has(node.session.id);
    const horizontalBranch = node.depth <= 1 && node.children.length >= 2 && node.children.length <= 4;
    const activeEdge = node.rollup.active > 0;

    return html`<li class="at-node ${horizontalBranch ? "at-node--spread" : "at-node--stack"}" data-testid="agent-tree-node" data-session-id=${node.session.id} data-depth=${node.depth}>
      ${this.renderCard(node, hasChildren, isCollapsed)}
      ${hasChildren && !isCollapsed
        ? html`<div class="at-branch ${horizontalBranch ? "at-branch--row" : "at-branch--col"} ${activeEdge ? "at-branch--live" : ""}">
            <span class="at-branch__stem" aria-hidden="true"></span>
            <ul class="at-branch__list" style=${horizontalBranch ? `--branch-cols: ${node.children.length}` : nothing} data-count=${node.children.length}>
              ${node.children.map((child) => this.renderNode(child))}
            </ul>
          </div>`
        : nothing}
    </li>`;
  }

  override render() {
    if (!this.roots.length) {
      return html`<p class="agent-activity__empty" data-testid="agent-tree-empty">${this.emptyText}</p>`;
    }
    return html`<div class="at-canvas" data-testid="agent-tree">
      <ul class="at-roots">${this.roots.map((root) => this.renderNode(root))}</ul>
    </div>`;
  }
}

declare global {
  interface HTMLElementTagNameMap { "hui-agent-tree": HuiAgentTree }
}
