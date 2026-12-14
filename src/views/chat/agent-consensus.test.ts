import assert from "node:assert/strict";
import { test } from "vitest";
import type { AgentConsensus, SubagentTaskView } from "../../api/sessions.ts";
import { renderAgentConsensus } from "./agent-consensus.ts";

/** A Lit template's markup, with bound values written out (repeat directives expanded). */
function markup(value: unknown): string {
  if (Array.isArray(value)) return value.map(markup).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, i) => part + markup(template.values[i])).join("");
  }
  if (value && typeof value === "object" && "_$litDirective$" in value && "values" in value) {
    const values = (value as { values: unknown[] }).values;
    const [items, , template] = values;
    if (Array.isArray(items) && typeof template === "function") {
      return markup(items.map((item, index) => (template as (item: unknown, index: number) => unknown)(item, index)));
    }
    return markup(values);
  }
  return ["string", "number", "boolean"].includes(typeof value) ? String(value) : "";
}

const at = "2026-12-14T12:00:00.000Z";
const task = (taskId: string, title: string): SubagentTaskView => ({
  taskId,
  sessionId: `s-${taskId}`,
  parentSessionId: "parent",
  title,
  status: "running",
  startedAt: at,
  updatedAt: at,
});
const tasks = [task("a", "Architect"), task("b", "Verifier"), task("c", "Cost agent")];
const consensus = (overrides: Partial<AgentConsensus> = {}): AgentConsensus => ({
  id: "c1",
  question: "Which fix should we ship?",
  options: [
    { id: "option-1", label: "Add the index", detail: "one migration" },
    { id: "option-2", label: "Paginate the list" },
  ],
  votes: [
    { agent: "a", option: "option-1" },
    { agent: "b", option: "option-1" },
    { agent: "c", option: "option-2", reason: "Avoids a migration on the hot table" },
  ],
  quorum: 0.5,
  round: 1,
  openedAt: at,
  ...overrides,
});
const render = (overrides: Partial<Parameters<typeof renderAgentConsensus>[0]> = {}) =>
  markup(renderAgentConsensus({ tasks, consensus: consensus(), idPrefix: "rs-consensus", ...overrides })).replace(/\s+/gu, " ");

test("the consensus board shows the question, the agreement and each agent's pick", () => {
  const html = render();
  assert.match(html, /<section class="chat-run-status__section chat-consensus" aria-labelledby=rs-consensus-consensus-title data-testid="agent-consensus">/u);
  assert.match(html, /id=rs-consensus-consensus-title>Consensus<\/span> <span class="chat-run-status__meta">Round 1 · 3 of 3 answered<\/span>/u);
  assert.match(html, /class="chat-consensus__question">Which fix should we ship\?<\/p> <span class="chat-consensus__badge" data-consensus=yes>2 of 3 agree<\/span>/u);
  assert.match(html, /class="sr-only" role="status" aria-live="polite">Round 1 · 3 of 3 answered · 2 of 3 agree<\/span>/u);
  assert.equal(html.match(/class="chat-consensus__agent"/gu)?.length, 3);
  assert.match(html, /Architect<\/span> <span class="chat-consensus__pick" data-voted=true>Add the index<\/span>/u);
  assert.match(html, /Cost agent<\/span> <span class="chat-consensus__pick" data-voted=true>Paginate the list<\/span>/u);
  assert.equal(html.match(/class="chat-consensus__line"/gu)?.length ?? 0, 0, "lines are paths, not rows");
  assert.equal(html.match(/<path /gu)?.length ?? 0, 3);
  assert.match(html, /viewBox=0 0 100 102/u);
  assert.match(html, /d=M 0 17 C 35 17 65 34 100 34 style=stroke: var\(--session-color-blue\)/u);
  assert.match(html, /d=M 0 85 C 35 85 65 68 100 68 style=stroke: var\(--session-color-pink\)/u);
  assert.match(html, /data-option-id=option-1 data-consensus-option=true/u);
  assert.match(html, /Add the index<\/span> <span class="chat-consensus__option-detail">one migration<\/span>/u);
  assert.match(html, /class="chat-consensus__option-count">2 votes<\/span>/u);
  assert.match(html, /class="chat-consensus__option-count">1 vote<\/span>/u);
  assert.match(html, /class="chat-consensus__reasons-title">Dissent<\/p> <ul class="chat-consensus__reasons-list"> <li><strong>Cost agent<\/strong> · Paginate the list: Avoids a migration on the hot table<\/li>/u);
});

test("a tie has no consensus, highlights no option and shows every given reason", () => {
  const html = render({
    tasks: tasks.slice(0, 2),
    consensus: consensus({ votes: [{ agent: "a", option: "option-1", reason: "Cheaper" }, { agent: "b", option: "option-2", reason: "Safer" }] }),
  });
  assert.match(html, /data-consensus=no>No consensus<\/span>/u);
  assert.match(html, /class="sr-only" role="status" aria-live="polite">Round 1 · 2 of 2 answered · No consensus<\/span>/u);
  assert.doesNotMatch(html, /data-consensus-option=true/u);
  assert.match(html, /<strong>Architect<\/strong> · Add the index: Cheaper/u);
  assert.match(html, /<strong>Verifier<\/strong> · Paginate the list: Safer/u);
});

test("a board before any vote says the helpers are thinking and draws no connectors", () => {
  const html = render({ consensus: consensus({ votes: [], round: 2 }) });
  assert.match(html, /Round 2 · 0 of 3 answered/u);
  assert.match(html, /No consensus/u);
  assert.equal(html.match(/data-voted=false>Thinking…/gu)?.length, 3);
  assert.equal(html.match(/<path /gu)?.length ?? 0, 0);
  assert.match(html, /data-option-id=option-1 data-consensus-option=false/u);
  assert.doesNotMatch(html, /chat-consensus__reasons/u);
});

test("nothing draws without a batch", () => {
  assert.equal(render({ tasks: [] }), "");
});
