import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { renderTaskSuggestions, type TaskSuggestionCardProps } from "./task-suggestion-card.ts";
import type { TaskSuggestion } from "../../lib/task-suggestions.ts";

function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).join("");
  if (value && typeof value === "object" && "strings" in value && "values" in value) {
    const template = value as { strings: readonly string[]; values: unknown[] };
    return template.strings.map((part, i) => part + text(template.values[i])).join("");
  }
  // A directive's arguments, such as the HTML `unsafeHTML` renders for a suggestion's Markdown.
  if (value && typeof value === "object" && "_$litDirective$" in value && "values" in value) return text((value as { values: unknown }).values);
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

/** The handlers a rendered view binds, in render order, for the controls whose own static markup
 * (anywhere since the previous handler) contains `attribute`. */
function handlers(value: unknown, attribute: string, found: ((event: unknown) => void)[] = []): ((event: unknown) => void)[] {
  if (Array.isArray(value)) {
    for (const item of value) handlers(item, attribute, found);
    return found;
  }
  if (!value || typeof value !== "object" || !("strings" in value && "values" in value)) return found;
  const template = value as { strings: readonly string[]; values: unknown[] };
  let element = "";
  template.strings.forEach((part, index) => {
    const bound = template.values[index];
    if (typeof bound === "function") {
      if ((element + part).includes(attribute)) found.push(bound as (event: unknown) => void);
      element = "";
    } else {
      // Bound text is part of the control's markup too; Lit writes it unquoted.
      element += part + (typeof bound === "string" ? bound : "");
    }
    handlers(bound, attribute, found);
  });
  return found;
}

const picker: TaskSuggestion = { id: "s1", title: "Fix the picker", problem: "It differs.", fix: "", cwd: "/repo/web", createdAt: "2026-09-26T00:00:00.000Z" };
const terminal: TaskSuggestion = { id: "s2", title: "Drop the native select", problem: "It ignores the theme.", fix: "Use the HUI picker.", cwd: "/repo/cli", createdAt: "2026-09-26T01:00:00.000Z" };

type Calls = {
  starts: [string, string][];
  toggles: [string, boolean][];
  backlog: string[];
  jira: string[];
  copies: string[];
  dismissals: string[];
};

function render(overrides: Partial<TaskSuggestionCardProps> = {}): { view: unknown; html: string; calls: Calls } {
  const calls: Calls = { starts: [], toggles: [], backlog: [], jira: [], copies: [], dismissals: [] };
  const props: TaskSuggestionCardProps = {
    // The snapshot lists the newest first.
    suggestions: [terminal, picker],
    pendingId: "",
    copiedId: "",
    expanded: new Set<string>(),
    jiraConfigured: false,
    onToggle: (suggestion, open) => calls.toggles.push([suggestion.id, open]),
    onStart: (suggestion, mode) => calls.starts.push([suggestion.id, mode]),
    onCreateJira: (suggestion) => calls.jira.push(suggestion.id),
    onAddToBacklog: (suggestion) => calls.backlog.push(suggestion.id),
    onCopy: (suggestion) => calls.copies.push(suggestion.id),
    onDismiss: (suggestion) => calls.dismissals.push(suggestion.id),
    ...overrides,
  };
  const view = renderTaskSuggestions(props);
  return { view, html: text(view), calls };
}

/** The markup from one row's opening tag to the next row's, or the end. */
function row(html: string, id: string): string {
  const start = html.indexOf(`data-suggestion-id=${id}`);
  assert.notEqual(start, -1, `row ${id} is drawn`);
  const next = html.indexOf("data-suggestion-id=", start + 1);
  return html.slice(start, next === -1 ? undefined : next);
}

test("nothing renders without suggestions", () => {
  assert.equal(render({ suggestions: [] }).html, "");
});

test("each suggestion is its own folded row, oldest first", () => {
  const { html } = render();
  assert.equal(html.split('class="chat-suggestion"').length - 1, 2);
  assert.equal(html.split('data-testid="suggested-task"').length - 1, 2);
  // The snapshot's newest-first list is reversed, so a new row lands last.
  assert.ok(html.indexOf("Fix the picker") < html.indexOf("Drop the native select"));
  assert.match(row(html, "s1"), /<summary class="chat-suggestion__row">[\s\S]*>Suggested task<[\s\S]*>Fix the picker</u);
  assert.match(row(html, "s1"), /class="chat-suggestion__chevron"/);
  assert.doesNotMatch(row(html, "s1"), / title=/, "a folded summary carries no native hover detail to read it by");
  assert.doesNotMatch(row(html, "s1"), /class="chat-suggestion__body"/);
});

test("a folded row draws no Problem, no proposed fix and no Markdown", () => {
  const { html } = render();
  assert.doesNotMatch(html, /Problem/u);
  assert.doesNotMatch(html, /Proposed fix/u);
  assert.doesNotMatch(html, /It ignores the theme\./u);
  assert.doesNotMatch(html, /Not known yet\./u);
  assert.doesNotMatch(html, /class="chat-text/u);
});

test("an opened row shows where the work would run, the problem and the proposed fix", () => {
  const { html } = render({ expanded: new Set(["suggestion:s2"]) });
  const opened = row(html, "s2");
  // The summary line ellipsizes its title, so the opened body repeats it whole, above the path chip.
  const fullTitle = opened.indexOf('<div class="chat-suggestion__full-title">Drop the native select</div>');
  assert.ok(fullTitle > opened.indexOf('class="chat-suggestion__body"'), "the opened body repeats the title the summary ellipsizes");
  assert.ok(fullTitle < opened.indexOf("chat-suggestion__path"), "and reads above the path chip");
  assert.match(opened, /class="chat-suggestion__path" title=\/repo\/cli>\/repo\/cli</u);
  assert.match(opened, /<h4 class="task-suggestion__section">Problem<\/h4>[\s\S]*It ignores the theme\./u);
  assert.match(opened, /<h4 class="task-suggestion__section">Proposed fix<\/h4>[\s\S]*Use the HUI picker\./u);
  // Only the opened row draws its Markdown.
  const folded = row(html, "s1");
  assert.doesNotMatch(folded, /class="chat-text/u);
  assert.doesNotMatch(folded, /It differs\./u);
});

test("an opened row says when no fix is known", () => {
  const { html } = render({ expanded: new Set(["suggestion:s1"]) });
  assert.match(row(html, "s1"), /Proposed fix<\/h4>[\s\S]*<p class="task-suggestion__unknown">Not known yet\.<\/p>/u);
});

test("only the copied row's copy button reads Copied task", () => {
  const folded = row(render({ expanded: new Set(["suggestion:s1"]) }).html, "s1");
  assert.match(folded, /aria-label=Copy task/u);
  const copied = render({ expanded: new Set(["suggestion:s1", "suggestion:s2"]), copiedId: "s1" }).html;
  assert.match(row(copied, "s1"), /aria-label=Copied task/u);
  assert.match(row(copied, "s2"), /aria-label=Copy task/u);
});

test("a folded row's disclosure hands back that row and its new open state", () => {
  const closed = render({ suggestions: [picker] });
  handlers(closed.view, "@toggle=")[0]!({ currentTarget: { open: true } });
  assert.deepEqual(closed.calls.toggles, [["s1", true]], "opening the row asks for it to expand");
  const open = render({ suggestions: [picker], expanded: new Set(["suggestion:s1"]) });
  handlers(open.view, "@toggle=")[0]!({ currentTarget: { open: true } });
  assert.deepEqual(open.calls.toggles, [], "a controlled row that already matches its state does not loop");
});

test("copy, dismiss, backlog and start call back with that row's suggestion", async () => {
  const { view, calls } = render({ suggestions: [picker], expanded: new Set(["suggestion:s1"]) });
  handlers(view, 'aria-label=Copy task')[0]!({});
  handlers(view, 'aria-label="Dismiss suggestion"')[0]!({});
  handlers(view, "task-suggestion__backlog")[0]!({});
  handlers(view, "task-suggestion__start--run")[0]!({});
  // The start split button's menu carries its own mode, applied once Web Awesome restores focus.
  handlers(view, 'task-suggestion__start-menu" placement')[0]!({ detail: { item: { getAttribute: () => "worktree" } } });
  // That pick lands a microtask later, so the poll waits for the arrival instead of the clock.
  await vi.waitFor(() => assert.deepEqual(calls.starts, [["s1", "session"], ["s1", "worktree"]]));
  assert.deepEqual(calls.copies, ["s1"]);
  assert.deepEqual(calls.dismissals, ["s1"]);
  assert.deepEqual(calls.backlog, ["s1"]);
  assert.deepEqual(calls.jira, []);
});

test("with Jira, the row files to Jira and its menu still offers the backlog", async () => {
  const { view, calls } = render({ suggestions: [picker], expanded: new Set(["suggestion:s1"]), jiraConfigured: true });
  handlers(view, 'task-suggestion__jira" ?disabled=')[0]!({});
  handlers(view, 'task-suggestion__file-menu" placement')[0]!({ detail: { item: { getAttribute: () => "backlog" } } });
  // The menu's pick lands a microtask later, so the poll waits for the arrival instead of the clock.
  await vi.waitFor(() => assert.deepEqual(calls.backlog, ["s1"]));
  assert.deepEqual(calls.jira, ["s1"]);
});

test("without Jira a row files to the backlog only", () => {
  const opened = row(render({ expanded: new Set(["suggestion:s1"]) }).html, "s1");
  assert.match(opened, /class="task-suggestion__start task-suggestion__jira task-suggestion__backlog"/);
  assert.doesNotMatch(opened, /Create Jira task/u);
  assert.doesNotMatch(opened, /task-suggestion__file-menu/u);
});

test("with Jira, Create Jira task is a split button whose menu adds Add to backlog", () => {
  const opened = row(render({ expanded: new Set(["suggestion:s1"]), jiraConfigured: true }).html, "s1");
  assert.match(opened, /task-suggestion__start--primary task-suggestion__jira[\s\S]*Create Jira task/u);
  assert.match(opened, /task-suggestion__file-menu[\s\S]*value="jira"[\s\S]*Create Jira task[\s\S]*value="backlog"[\s\S]*Add to backlog/u);
  assert.match(opened, /aria-label="More filing options"/);
  assert.doesNotMatch(opened, /task-suggestion__backlog/u);
  // The start split button is unchanged.
  assert.match(opened, /aria-label="More start options"/);
  assert.match(opened, /<hui-menu class="session-menu task-suggestion__start-menu"/u, "both split menus are the overlay seam's");
});

test("the suggestion's menus carry their rows onto the seam, which draws the dropdown or the library's menu", () => {
  const opened = render({ expanded: new Set(["suggestion:s1"]), jiraConfigured: true }).html;
  assert.doesNotMatch(opened, /<wa-dropdown/u);
  assert.match(opened, /<hui-menu-item value="session"/u);
  assert.match(opened, /<button slot="trigger"/u);
});

test("an in-flight start shows Starting… in place of that row's start label", () => {
  const opened = row(render({ expanded: new Set(["suggestion:s1"]), pendingId: "s1" }).html, "s1");
  assert.match(opened, /hui-orbit[\s\S]*Starting…/u);
  const other = row(render({ expanded: new Set(["suggestion:s2"]), pendingId: "s1" }).html, "s2");
  assert.doesNotMatch(other, /Starting…/u);
});
