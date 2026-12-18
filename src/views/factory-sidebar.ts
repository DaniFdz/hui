/**
 * The Control Room's collapsible right sidebar: one view for General Chief and the Agent Crew with project memory, and
 * one for the 1-Prompt Quick Task. It borrows the Work pane's chrome (`hui-side-panel`) so its header, title and
 * collapse read like the panel beside it, collapses to a rail a click reopens, and on a phone becomes the drawer the
 * stylesheet presents.
 *
 * Every list it draws is bounded by the payload it was given: the crew rows come capped from the gateway, the quick-task
 * pickers list the pipelines and pools the factory resolves, and the memory viewer draws the one file the operator
 * opened. Nothing here fetches.
 */
import { html, nothing, type TemplateResult } from "lit";
import type { FactoryCreateLaneRequest, FactoryWorkerPool, FactoryPipelineInfo } from "../api/schema/factory.ts";
import type { FactoryChiefResponse, FactoryCrewLane, FactoryCrewResponse, FactoryCrewSubagent, FactoryProjectMemoryResponse } from "../api/schema/factory.ts";
import {
  chiefDigestLines,
  clipCrewText,
  contextLabel,
  contextPercent,
  formatMemoryBadge,
  groupOptions,
  pipelineOptions,
  poolOptions,
  quickTaskPayload,
  subagentStatusLabel,
} from "../lib/factory/sidebar.ts";
import { groupLabel, laneStatusLabel, laneStatusTone } from "../lib/factory/control-room.ts";
import { renderPicker } from "./settings-picker.ts";
import { renderSettingsToggle } from "./settings-toggle.ts";

/** The sidebar's two views. */
export type FactorySidebarView = "chief" | "quick";

export type FactorySidebarHandlers = {
  onChooseView: (view: FactorySidebarView) => void;
  onToggleSidebar: () => void;
  onOpenChief: () => void;
  onReloadCrew: () => void;
  onOpenSession: (sessionId: string) => void;
  onLoadMemory: (repo: string) => void;
  onClearMemory: () => void;
  /** Starts a lane from the Quick Task form; true once the gateway started it, so only then does the form reset. */
  onCreateLane: (request: FactoryCreateLaneRequest) => Promise<boolean>;
  /** Drops the refusal a previous launch left in the form, the moment the operator tries again. */
  onClearQuickTaskError: () => void;
};

/** One subagent row: what it works on, its route and model, its context bar and what it was given and returned. */
function renderCrewSubagent(subagent: FactoryCrewSubagent): TemplateResult {
  const percent = contextPercent(subagent.context);
  const brief = clipCrewText(subagent.brief);
  const returned = clipCrewText(subagent.returned);
  return html`<li class="factory-crew__subagent" data-testid="factory-crew-subagent" data-status=${subagent.status}>
    <div class="factory-crew__subagent-head">
      <span class="factory-crew__stage">${subagent.stage}</span>
      <span class="factory-crew__role">${subagent.role}${subagent.attempt > 1 ? ` · attempt ${subagent.attempt}` : ""}</span>
      <span class="factory-crew__status">${subagentStatusLabel(subagent.status)}</span>
    </div>
    <p class="factory-crew__meta">
      ${subagent.route ? html`<span>${subagent.route}</span>` : nothing}
      ${subagent.model ? html`<span>${subagent.model}</span>` : nothing}
      ${subagent.visits > 1 ? html`<span>${subagent.visits} visits</span>` : nothing}
    </p>
    ${percent === undefined
      ? nothing
      : html`<div class="factory-crew__context" data-hui-tooltip=${contextLabel(subagent.context)}>
          <span class="factory-crew__context-bar" style=${`width:${percent}%`}></span>
          <span class="factory-crew__context-label">${contextLabel(subagent.context)}</span>
        </div>`}
    ${brief ? html`<p class="factory-crew__brief"><strong>Brief</strong> ${brief}</p>` : nothing}
    ${returned ? html`<p class="factory-crew__returned"><strong>Returned</strong> ${returned}</p>` : nothing}
  </li>`;
}

/** One lane's crew: its leader, its memory badge and its subagents. */
function renderCrewLane(lane: FactoryCrewLane, handlers: FactorySidebarHandlers): TemplateResult {
  const memory = lane.memory ?? lane.leader.memory;
  return html`<li class="factory-crew__lane" data-testid="factory-crew-lane" data-lane-id=${lane.id}>
    <div class="factory-crew__leader">
      <span class="factory-crew__leader-title">${lane.leader.title}</span>
      <span class="factory-lane__status" data-tone=${laneStatusTone(lane.leader.status)}>${laneStatusLabel(lane.leader.status)}</span>
    </div>
    <p class="factory-crew__meta">
      <span>${groupLabel(lane.group)}</span>
      ${lane.leader.stage ? html`<span>${lane.leader.stage}</span>` : nothing}
      <span>${lane.leader.visits === 1 ? "1 visit" : `${lane.leader.visits} visits`}</span>
      ${memory
        ? html`<button type="button" class="factory-crew__memory" data-testid="factory-memory-badge" @click=${() => handlers.onLoadMemory(memory.repo)}>${formatMemoryBadge(memory)}</button>`
        : nothing}
    </p>
    ${lane.subagents.length
      ? html`<ul class="factory-crew__subagents">${lane.subagents.map(renderCrewSubagent)}</ul>`
      : html`<p class="factory-crew__empty">No subagent is running in this lane.</p>`}
  </li>`;
}

/** The memory file the operator opened, read-only and bounded by its own scroll box. */
function renderMemoryViewer(memory: FactoryProjectMemoryResponse | undefined, repo: string, loading: boolean, error: string, handlers: FactorySidebarHandlers): TemplateResult {
  return html`<section class="factory-memory" data-testid="factory-memory-viewer" aria-label=${`Project memory: ${repo}`}>
    <header class="factory-memory__head">
      <h3 class="factory-memory__title">${repo}</h3>
      <button type="button" class="btn btn--sm" @click=${() => handlers.onClearMemory()}>Close</button>
    </header>
    ${loading
      ? html`<p class="factory-empty" role="status">Reading the memory file…</p>`
      : error
        ? html`<p class="factory-error" role="alert">${error}</p>`
        : memory
          ? html`<p class="factory-memory__meta">${memory.bytes} bytes${memory.updatedAt ? ` · ${memory.updatedAt.slice(0, 10)}` : ""}</p><pre class="factory-memory__text">${memory.text || "No entries yet."}</pre>`
          : nothing}
  </section>`;
}

export type FactorySidebarProps = {
  view: FactorySidebarView;
  chief: FactoryChiefResponse | undefined;
  chiefLoading: boolean;
  chiefError: string;
  crew: FactoryCrewResponse | undefined;
  crewError: string;
  memory: FactoryProjectMemoryResponse | undefined;
  memoryRepo: string;
  memoryLoading: boolean;
  memoryError: string;
  pipelines: readonly FactoryPipelineInfo[];
  pipelinesError: string;
  pools: readonly FactoryWorkerPool[];
  poolsError: string;
  groups: readonly string[];
  quickTaskWorktree: boolean;
  onQuickTaskWorktree: (checked: boolean) => void;
  busy: boolean;
  notice: string;
  error: string;
  handlers: FactorySidebarHandlers;
};

/** General Chief and the Agent Crew. */
function renderChiefView(props: FactorySidebarProps): TemplateResult {
  const chief = props.chief;
  return html`<div class="factory-sidebar__body" data-testid="factory-sidebar-chief">
    <section class="factory-crew" data-testid="factory-chief">
      <header class="factory-section__head">
        <h3 class="factory-section__title">General Chief</h3>
        <button type="button" class="btn btn--sm" data-testid="factory-open-chief" ?disabled=${props.chiefLoading}
          @click=${() => props.handlers.onOpenChief()}>${props.chiefLoading ? "Opening…" : "Open General Chief"}</button>
      </header>
      ${props.chiefError ? html`<p class="factory-error" role="alert">${props.chiefError}</p>` : nothing}
      ${chief
        ? html`<div class="factory-chief">
            <ul class="factory-chief__digest">${chiefDigestLines(chief.context).map((line) => html`<li>${line}</li>`)}</ul>
            <button type="button" class="btn btn--sm" data-testid="factory-open-chief-session" @click=${() => props.handlers.onOpenSession(chief.sessionId)}>Open Chief conversation</button>
          </div>`
        : html`<p class="factory-empty">One conversation per gateway. It reads the inbox, the lanes and the memory only when you ask it something.</p>`}
    </section>
    <section class="factory-crew" data-testid="factory-crew">
      <header class="factory-section__head">
        <h3 class="factory-section__title">Agent Crew</h3>
        <button type="button" class="btn btn--sm" @click=${() => props.handlers.onReloadCrew()}>Refresh</button>
      </header>
      ${props.crewError ? html`<p class="factory-error" role="alert">${props.crewError}</p>` : nothing}
      ${props.crew && props.crew.lanes.length
        ? html`<ul class="factory-crew__lanes">${props.crew.lanes.map((lane) => renderCrewLane(lane, props.handlers))}</ul>`
        : html`<p class="factory-empty">No lane is in hand right now.</p>`}
    </section>
    ${props.memory || props.memoryRepo || props.memoryError
      ? renderMemoryViewer(props.memory, props.memoryRepo, props.memoryLoading, props.memoryError, props.handlers)
      : nothing}
  </div>`;
}

/** The 1-Prompt Quick Task: one prompt, the pipeline and pool it may override, and a worktree toggle. */
function renderQuickTask(props: FactorySidebarProps): TemplateResult {
  const pipelines = pipelineOptions(props.pipelines);
  const pools = poolOptions(props.pools);
  return html`<form class="factory-quick" data-testid="factory-quick-task" @submit=${(event: SubmitEvent) => {
    event.preventDefault();
    if (props.busy) return;
    // A new attempt drops the refusal the last one left, so the form never carries two alerts at once.
    props.handlers.onClearQuickTaskError();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const check = quickTaskPayload({
      prompt: String(data.get("prompt") ?? ""),
      group: String(data.get("group") ?? ""),
      pipeline: String(data.get("pipeline") ?? ""),
      pool: String(data.get("pool") ?? ""),
      worktree: props.quickTaskWorktree,
    });
    if (!check.ok) {
      const error = form.querySelector<HTMLElement>("[data-quick-error]");
      if (error) {
        error.textContent = check.error;
        error.hidden = false;
      }
      return;
    }
    // A form check that passed clears its own sentence, so a stale one never sits beside the launch's outcome.
    const local = form.querySelector<HTMLElement>("[data-quick-error]");
    if (local) {
      local.textContent = "";
      local.hidden = true;
    }
    // The form resets only once the gateway started the lane: a refused launch keeps the prompt and every pick.
    // `onCreateLane` reports a refusal as false and keeps the sentence in `props.error`; a throw is a refusal too.
    void (async () => {
      const started = await props.handlers.onCreateLane(check.request).catch(() => false);
      if (started) form.reset();
    })();
  }}>
    <label class="factory-quick__label" for="factory-quick-prompt">Quick task prompt</label>
    <textarea class="input factory-quick__prompt" id="factory-quick-prompt" name="prompt" rows="4" placeholder="One prompt: the lane writes the spec, then runs the pipeline." ?disabled=${props.busy}></textarea>
    <div class="factory-quick__choice">${renderPicker({
      name: "group",
      label: "Group",
      value: "default",
      options: [...groupOptions(props.groups)],
      ...(props.busy ? { disabled: true } : {}),
    })}</div>
    <div class="factory-quick__choice">${renderPicker({
      name: "pipeline",
      label: "Pipeline",
      value: "",
      placeholder: "Default pipeline",
      options: [{ value: "", label: "Default pipeline" }, ...pipelines],
      ...(props.busy ? { disabled: true } : {}),
    })}</div>
    <div class="factory-quick__choice">${renderPicker({
      name: "pool",
      label: "Worker pool",
      value: "",
      placeholder: "Default pool",
      options: [{ value: "", label: "Default pool" }, ...pools],
      ...(props.busy ? { disabled: true } : {}),
    })}</div>
    <div class="factory-quick__switch"><span class="factory-quick__switch-label">Create a worktree</span>${renderSettingsToggle("Create a worktree", props.quickTaskWorktree, (checked) => props.onQuickTaskWorktree(checked), props.busy)}</div>
    <p class="factory-error" data-quick-error hidden role="alert"></p>
    ${props.error ? html`<p class="factory-error" role="alert" data-testid="factory-quick-error">${props.error}</p>` : nothing}
    ${props.notice ? html`<p class="factory-notice" role="status">${props.notice}</p>` : nothing}
    ${props.pipelinesError ? html`<p class="factory-error">${props.pipelinesError}</p>` : nothing}
    ${props.poolsError ? html`<p class="factory-error">${props.poolsError}</p>` : nothing}
    <button type="submit" class="btn primary" ?disabled=${props.busy}>${props.busy ? "Starting…" : "Start lane"}</button>
  </form>`;
}

const VIEWS: readonly { id: FactorySidebarView; label: string }[] = [
  { id: "chief", label: "Chief & Crew" },
  { id: "quick", label: "Quick task" },
];

/** The whole sidebar, header and body. */
export function renderFactorySidebar(props: FactorySidebarProps): TemplateResult {
  const title = props.view === "chief" ? "General Chief & Agent Crew" : "1-Prompt Quick Task";
  return html`<aside class="hui-side-panel factory-sidebar" data-testid="factory-sidebar" aria-label=${title}>
    <header class="hui-side-panel__header factory-sidebar__head">
      <h2 class="hui-side-panel__title">${title}</h2>
      <button type="button" class="btn btn--ghost btn--icon hui-side-panel__icon-btn" data-testid="factory-sidebar-collapse"
        aria-label="Hide Factory sidebar" aria-expanded="true" @click=${() => props.handlers.onToggleSidebar()}>×</button>
    </header>
    <div class="factory-sidebar__tabs" role="group" aria-label="Factory sidebar views">
      ${VIEWS.map((view) => html`<button type="button" class="factory-sidebar__tab" data-view=${view.id}
        aria-pressed=${String(view.id === props.view)} @click=${() => props.handlers.onChooseView(view.id)}>${view.label}</button>`)}
    </div>
    ${props.view === "chief" ? renderChiefView(props) : renderQuickTask(props)}
  </aside>`;
}

/** The collapsed rail the sidebar leaves behind, with the control that opens it again. */
export function renderFactorySidebarRail(handlers: FactorySidebarHandlers): TemplateResult {
  return html`<aside class="factory-sidebar-rail" data-testid="factory-sidebar-collapsed">
    <button type="button" class="btn btn--ghost btn--icon" data-testid="factory-sidebar-expand"
      aria-label="Show Factory sidebar" aria-expanded="false" @click=${() => handlers.onToggleSidebar()}>☰</button>
    <span class="factory-sidebar-rail__label">Factory</span>
  </aside>`;
}
