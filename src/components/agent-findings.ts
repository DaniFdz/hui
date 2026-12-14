/**
 * Host element for the Agent findings section in Run status. It owns the one piece of state the section has — which
 * helpers the operator filtered out — so a parent snapshot update re-renders the rows and feed without losing the
 * filter, and resets it when a new batch starts. Light DOM, so Run status's stylesheet applies directly.
 */
import { nothing, type PropertyValues } from "lit";
import { HuiElement } from "../lit/hui-element.ts";
import type { AgentFinding, SubagentTaskView } from "../api/sessions.ts";
import { renderAgentFindings } from "../views/chat/agent-findings.ts";
import "./file-link.ts";

let sequence = 0;

export class HuiAgentFindings extends HuiElement {
  static override properties = {
    tasks: { attribute: false },
    findings: { attribute: false },
  };
  declare tasks: readonly SubagentTaskView[];
  declare findings: readonly AgentFinding[];
  #excluded = new Set<string>();
  #batch = "";
  readonly #idPrefix: string;

  constructor() {
    super();
    this.tasks = [];
    this.findings = [];
    this.#idPrefix = `agent-findings-${++sequence}`;
  }

  protected override willUpdate(changed: PropertyValues): void {
    // The batch is the set of helpers, not their order in the list: a snapshot that reorders them keeps the filter.
    const batch = this.tasks.map((task) => task.taskId).sort().join(",");
    if (batch !== this.#batch) {
      this.#batch = batch;
      this.#excluded = new Set();
    }
    if (changed.has("tasks") && this.#excluded.size > 0) {
      const ids = new Set(this.tasks.map((task) => task.taskId));
      const kept = [...this.#excluded].filter((id) => ids.has(id));
      if (kept.length !== this.#excluded.size) this.#excluded = new Set(kept);
    }
  }

  #toggle = (taskId: string): void => {
    const next = new Set(this.#excluded);
    if (next.has(taskId)) next.delete(taskId);
    else next.add(taskId);
    this.#excluded = next;
    this.requestUpdate();
  };

  protected override render() {
    if (!this.tasks.length) return nothing;
    return renderAgentFindings({
      tasks: this.tasks,
      findings: this.findings,
      excluded: this.#excluded,
      now: Date.now(),
      idPrefix: this.#idPrefix,
      onToggle: this.#toggle,
    });
  }
}

if (typeof customElements !== "undefined" && !customElements.get("hui-agent-findings")) {
  customElements.define("hui-agent-findings", HuiAgentFindings);
}
