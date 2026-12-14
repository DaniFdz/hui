import assert from "node:assert/strict";
import { test } from "vitest";
import type { AgentFinding, SubagentTaskView } from "../../api/sessions.ts";
import { renderAgentFindings } from "./agent-findings.ts";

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
const now = Date.parse("2026-12-14T12:00:40.000Z");
const task = (taskId: string, title: string, extra: Partial<SubagentTaskView> = {}): SubagentTaskView => ({
  taskId,
  sessionId: `s-${taskId}`,
  parentSessionId: "parent",
  title,
  status: "running",
  startedAt: at,
  updatedAt: at,
  ...extra,
});
const finding = (id: string, taskId: string, severity: AgentFinding["severity"], title: string, extra: Partial<AgentFinding> = {}): AgentFinding => ({
  id,
  taskId,
  sessionId: `s-${taskId}`,
  title,
  severity,
  at,
  ...extra,
});
const tasks = [
  task("a", "Reviewer", { progress: { step: "Checking call sites", done: 2, total: 2, updatedAt: at } }),
  task("b", "Verifier", { progress: { step: "Running the suite", done: 1, total: 2, updatedAt: at } }),
  task("c", "Docs", { status: "completed", summary: "Checked the guides" }),
];
const findings = [
  finding("f5", "b", "warning", "Session index misses archived rows", { location: "server/usage.ts:214" }),
  finding("f4", "a", "critical", "Retry never settles"),
  finding("f3", "b", "warning", "Guide shows the old route", { location: "docs/guide.md" }),
  finding("f2", "c", "note", "Heading is stale"),
  finding("f1", "a", "note", "Older finding"),
];

const render = (overrides: Partial<Parameters<typeof renderAgentFindings>[0]> = {}) =>
  markup(renderAgentFindings({ tasks, findings, excluded: new Set(), now, idPrefix: "af", ...overrides })).replace(/\s+/gu, " ");

test("the findings section reads the batch's checks and severities, then draws each agent's step and count", () => {
  const html = render();
  assert.match(html, /<section class="chat-run-status__section chat-findings" aria-labelledby=af-title data-testid="agent-findings">/u);
  assert.match(html, /id=af-title>Findings<\/span> <span class="chat-run-status__meta">3 of 4 checks · 1 critical · 2 warnings · 2 notes<\/span>/u);
  assert.equal(html.match(/class="chat-findings__agent"/gu)?.length, 3);
  assert.equal(html.match(/aria-pressed=true/gu)?.length, 3);
  assert.match(html, /class="chat-findings__agent" data-agent-task-id=a style=--agent-color: var\(--session-color-blue\) aria-pressed=true/u);
  assert.match(html, /Reviewer<\/span> <span class="chat-findings__agent-step">Checking call sites<\/span>/u);
  assert.match(html, /style=width:100%><\/i><\/span> <\/span> <span class="chat-findings__agent-count">2\/2<\/span>/u);
  assert.match(html, /Verifier<\/span> <span class="chat-findings__agent-step">Running the suite<\/span>/u);
  assert.match(html, /Docs<\/span> <span class="chat-findings__agent-step">Checked the guides<\/span>/u);
  assert.match(html, /chat-findings__agent-count"><\/span>/u, "an agent without checks prints no count");
});

test("the feed is a polite live log of the newest four findings with severity in words and a file link", () => {
  const html = render();
  assert.match(html, /<ul class="chat-findings__feed" role="log" aria-live="polite" aria-relevant="additions" aria-labelledby=af-feed>/u);
  assert.equal(html.match(/class="chat-findings__finding"/gu)?.length, 4);
  assert.match(html, /class="chat-findings__severity chat-findings__severity--warning">Warning<\/span>/u);
  assert.match(html, /Session index misses archived rows<\/span>/u);
  assert.match(html, /Verifier<\/span> <span class="chat-findings__finding-where"><hui-file-ref data-path=server\/usage.ts data-line=214>server\/usage.ts:214<\/hui-file-ref><\/span> <span class="chat-findings__finding-time">just now<\/span>/u);
  assert.match(html, /class="chat-findings__severity chat-findings__severity--critical">Critical<\/span>/u);
  assert.match(html, /<hui-file-ref data-path=docs\/guide.md[^>]*>docs\/guide.md<\/hui-file-ref>/u, "a location without a line links the file");
  assert.doesNotMatch(html, /Older finding/u, "the fifth finding is left out of the feed");
  assert.doesNotMatch(html, /chat-findings__empty/u);
});

test("filtering agents hides their findings and says why the feed is empty", () => {
  const withoutVerifier = render({ excluded: new Set(["b"]) });
  assert.match(withoutVerifier, /data-agent-task-id=b [^>]*aria-pressed=false/u);
  assert.doesNotMatch(withoutVerifier, /Session index misses archived rows|Guide shows the old route/u);
  assert.match(withoutVerifier, /Retry never settles/u);
  assert.match(withoutVerifier, /Heading is stale/u);
  assert.match(withoutVerifier, /Older finding/u, "the older finding fits once two are hidden");

  const allOff = render({ excluded: new Set(["a", "b", "c"]) });
  assert.match(allOff, /class="chat-findings__empty">All agents are filtered out\.<\/p>/u);
  assert.equal(allOff.match(/class="chat-findings__finding"/gu)?.length ?? 0, 0);

  const noneYet = render({ findings: [] });
  assert.match(noneYet, /class="chat-findings__empty">No findings yet\.<\/p>/u);
  assert.match(noneYet, /3 of 4 checks/u, "progress still prints when no finding exists");

  const silentAgent = render({
    tasks: [task("a", "Reviewer"), task("b", "Verifier")],
    findings: [finding("f1", "b", "note", "Only Verifier found this")],
    excluded: new Set(["b"]),
  });
  assert.match(silentAgent, /class="chat-findings__empty">No findings from the selected agents\.<\/p>/u);
});

test("nothing draws without a batch", () => {
  assert.equal(render({ tasks: [], findings: [] }), "");
});
