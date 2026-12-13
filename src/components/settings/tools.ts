/**
 * Settings → Tool catalog: a live look at one running session's tools and assembled prompt, then the shipped catalog
 * grouped by the source that ships it, the configured PI sources and HUI's default prompt. Owns only this read-only
 * surface; runtime protocol never enters the view, nothing here starts a session, and every row is drawn through the
 * Settings layout vocabulary.
 */
import { LitElement, html, nothing } from "lit";
import type { SessionView } from "../../api/sessions.ts";
import type { RuntimeTool, SessionTools, ToolCatalogEntry, ToolsCatalog } from "../../api/schema/tools.ts";
import { inspectSessionTools, loadToolsCatalog } from "../../api/tools.ts";
import { groupCatalogBySource } from "../../lib/settings/tool-catalog.ts";
import {
  renderSettingsAction,
  renderSettingsChoice,
  renderSettingsGroup,
  renderSettingsRow,
  renderSettingsRows,
  renderSettingsSection,
  renderSettingsValue,
} from "../../views/settings-layout.ts";
import { loadViewAssets } from "../../lib/view-assets.ts";

loadViewAssets(() => import("../../styles/tools.css"));

export class HuiToolsSettings extends LitElement {
  static override properties = { sessions: { attribute: false } };
  declare sessions: readonly SessionView[];
  #catalog?: ToolsCatalog;
  #inspection?: SessionTools;
  #sessionId = "";
  #loading = true;
  #error = "";
  #request = 0;

  constructor() { super(); this.sessions = []; }
  override createRenderRoot() { return this; }
  override connectedCallback() { super.connectedCallback(); void this.#load(); }
  override disconnectedCallback() { super.disconnectedCallback(); this.#request++; }

  async #load() {
    const request = ++this.#request;
    this.#loading = true;
    this.#error = "";
    this.#inspection = undefined;
    this.requestUpdate();
    try {
      const [catalog, inspection] = await Promise.all([
        loadToolsCatalog(), this.#sessionId ? inspectSessionTools(this.#sessionId) : undefined,
      ]);
      if (request !== this.#request) return;
      this.#catalog = catalog;
      this.#inspection = inspection;
    } catch (error) {
      if (request !== this.#request) return;
      this.#error = error instanceof Error ? error.message : "Tools could not be loaded.";
    } finally {
      if (request === this.#request) { this.#loading = false; this.requestUpdate(); }
    }
  }

  /** One row per shipped tool: its name, what it does, and the source with whether sessions get it by default. */
  #renderTool(tool: ToolCatalogEntry) {
    return renderSettingsRow({
      title: tool.name,
      description: tool.description,
      control: renderSettingsValue(`${tool.source} · ${tool.defaultEnabled ? "Default" : "Optional"}`),
      className: "tool-catalog__row",
      data: { "data-filter": `${tool.name} ${tool.source} ${tool.description}` },
    });
  }

  /** One source group: a quiet heading with its count, then its tools in one card. `data-filter-group` lets the
   * page's own search hide a group whose rows all went away, and with them a count that no longer describes it. */
  #renderSourceGroup(source: string, tools: readonly ToolCatalogEntry[]) {
    return html`<div class="tool-catalog__source" data-filter-group>
      <h3 class="tool-catalog__source-heading"><span>${source}</span><span class="tool-catalog__count">${tools.length}</span></h3>
      ${renderSettingsGroup({ body: html`${tools.map((tool) => this.#renderTool(tool))}` })}
    </div>`;
  }

  #renderShipped(catalog: ToolsCatalog) {
    return renderSettingsSection({
      heading: html`Shipped tools <span class="tool-catalog__total">· ${catalog.tools.length}</span>`,
      description: `New sessions use ${catalog.backend === "sdk" ? `HUI SDK ${catalog.sdkVersion}` : "the CLI fallback"}. Defaults below describe the SDK; settings and extensions can change a session's active tools.`,
      body: html`${groupCatalogBySource(catalog.tools).map((group) => this.#renderSourceGroup(group.source, group.tools))}`,
    });
  }

  #renderSources(catalog: ToolsCatalog) {
    return renderSettingsSection({
      card: "none",
      reason: "the configured sources' diagnostics follow the list outside the card",
      heading: `Configured sources · ${catalog.sources.length}`,
      description: "Global PI packages and extensions, not verified tool definitions. A package may add commands, hooks or skills without adding tools. Workspace-specific loading is visible in live inspection.",
      body: html`${renderSettingsGroup({
        body: catalog.sources.length
          ? catalog.sources.map((source) => renderSettingsRow({ title: source, control: renderSettingsValue("Configured · not inspected") }))
          : renderSettingsRow({ title: "No global sources configured." }),
      })}
      ${catalog.diagnostics.map((message) => html`<p class="tools-error" role="status">${message}</p>`)}`,
    });
  }

  /** One live tool: its name, its source and whether it is active, with the schema one disclosure away. */
  #renderLiveTool(tool: RuntimeTool) {
    return html`<details class="tools-definition" data-filter=${`${tool.name} ${tool.source} ${tool.description}`}>
      <summary>
        <span class="tools-definition__name">${tool.name}</span>
        <span class="tools-definition__meta">${tool.source}</span>
        <span class="tools-definition__flag" data-active=${String(tool.active)}>${tool.active ? "Active" : "Inactive"}</span>
      </summary>
      <p>${tool.description}</p>
      <pre aria-label=${`${tool.name} schema`}>${JSON.stringify(tool.parameters, null, 2)}</pre>
    </details>`;
  }

  /** The inspection panel: the picker, its read state, then the tools the chosen session has registered. */
  #renderInspection(live: Extract<SessionTools, { status: "live" }> | undefined) {
    const active = live ? live.tools.filter((tool) => tool.active).length : 0;
    const picked = this.#sessionId !== "";
    return renderSettingsSection({
      section: "inspect",
      heading: "Live inspection",
      description: "What one running session has loaded right now: its tools, their schemas, load diagnostics and its assembled prompt. Reading here never starts a session.",
      actions: renderSettingsAction({
        label: "Refresh tools",
        disabled: this.#loading,
        onClick: () => void this.#load(),
      }),
      className: "tools-inspect",
      card: "none",
      reason: "the live prompt and the load diagnostics follow the tools inside the same section",
      body: html`${renderSettingsGroup({
        body: html`${renderSettingsRow({
          title: "Inspect",
          description: picked
            ? "The live tools this session has registered."
            : "Pick a running session. The catalog below is what new sessions start with.",
          control: renderSettingsChoice({
            label: "Inspect",
            value: this.#sessionId,
            showOptionTooltips: false,
            options: [
              { value: "", label: "Default catalog · no session" },
              ...this.sessions.map((session) => ({ value: session.id, label: session.title || session.id })),
            ],
            onChange: (value) => { this.#sessionId = value; void this.#load(); },
          }),
        })}
        ${this.#error ? renderSettingsRow({ description: html`<span class="tools-error" role="alert">${this.#error}</span>` }) : nothing}
        ${this.#loading ? renderSettingsRow({ description: html`<span role="status">Reading the tools…</span>` }) : nothing}
        ${this.#inspection?.status === "cold" ? renderSettingsRow({ description: html`<span role="status">This session has no running backend. Open it in chat, then refresh here. Inspection does not start sessions.</span>` }) : nothing}
        ${this.#inspection?.status === "unsupported" ? renderSettingsRow({ description: html`<span role="status">This backend does not support live inspection. The CLI fallback still works for chat.</span>` }) : nothing}
        ${live ? html`${renderSettingsRows([{
          title: `Live tools · ${active} active / ${live.tools.length} registered`,
          description: `${live.backend} ${live.version} · snapshot ${live.revision}. Refresh after extensions or active tools change.`,
        }])}${live.tools.map((tool) => this.#renderLiveTool(tool))}` : nothing}`,
      })}
      ${live ? html`<details class="tools-prompt"><summary>Effective session prompt · ${live.promptSource}</summary>
          <p>${live.promptPhase === "last-turn" ? "Last turn's assembled prompt; tool activation may have changed since then."
            : live.promptPhase === "current-turn" ? "Current turn's assembled prompt." : "Initialized prompt; turn-time extension changes have not been observed in this worker yet."}
            Includes workspace context and can contain private instructions.</p>
          <pre>${live.prompt}</pre>
        </details>
        ${live.diagnostics.map((message) => html`<p class="tools-error" role="status">${message}</p>`)}` : nothing}`,
    });
  }

  #renderPrompt(catalog: ToolsCatalog) {
    return html`<details class="tools-prompt"><summary>HUI default prompt · ${catalog.prompt.revision}</summary>
      <p>SDK base prompt. SYSTEM.md overrides it; APPEND_SYSTEM.md, project instructions, skills and active-tool guidance are composed by the runtime. The CLI uses its own prompt.</p>
      <pre>${catalog.prompt.text}</pre>
    </details>`;
  }

  override render() {
    const catalog = this.#catalog;
    const live = this.#inspection?.status === "live" ? this.#inspection : undefined;
    return html`<div class="tool-catalog">
      ${this.#renderInspection(live)}
      ${catalog ? this.#renderShipped(catalog) : nothing}
      ${catalog ? this.#renderSources(catalog) : nothing}
      ${catalog ? this.#renderPrompt(catalog) : nothing}
    </div>`;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-tools-settings")) customElements.define("hui-tools-settings", HuiToolsSettings);
