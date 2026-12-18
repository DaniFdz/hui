import assert from "node:assert/strict";
import { test, vi } from "vitest";
import type { SessionView } from "../api/sessions.ts";
import type { TaskSuggestion } from "../lib/task-suggestions.ts";
import { JiraDialogsController } from "./jira-dialogs-controller.ts";

vi.mock("../components/jira-create-dialog.ts", () => ({}));
vi.mock("../components/jira-link-dialog.ts", () => ({}));

/* The form is set in the dynamic import's own continuation, so every read of it here waits on that state rather than on a
 * turn of the clock: `vi.waitFor` re-checks the field the controller writes until the module has landed. */

const SOURCE = { id: "source", title: "Source" } as SessionView;
const suggestion = { id: "s1", title: "Do it", problem: "It is broken", cwd: "/repo" } as TaskSuggestion;

function setup() {
  const notes: string[] = [];
  const filed: string[] = [];
  let sessionRefreshes = 0;
  const host = { updates: 0, addController: () => {}, removeController: () => {}, requestUpdate() { this.updates += 1; }, updateComplete: Promise.resolve(true) };
  const jira = new JiraDialogsController(host, {
    notify: (message, failed) => notes.push(failed ? `error: ${message}` : message),
    refreshSessions: async () => { sessionRefreshes += 1; },
    suggestionFiled: (id) => filed.push(id),
  });
  return { jira, notes, filed, sessionRefreshes: () => sessionRefreshes };
}

test("a create form opens for the session that asked once its component has loaded", async () => {
  const { jira } = setup();
  jira.openCreate(SOURCE);
  assert.equal(jira.create, undefined, "the form is not set before its module is there");
  await vi.waitFor(() => assert.deepEqual(jira.create, { session: SOURCE }));
  jira.openCreate(SOURCE, suggestion);
  await vi.waitFor(() => assert.deepEqual(jira.create, { session: SOURCE, suggestion }, "a suggestion card's filing keeps its card"));
  jira.closeCreate();
  assert.equal(jira.create, undefined);
});

test("a created work item closes the form, files the suggestion card and reads the sessions again", async () => {
  const { jira, notes, filed, sessionRefreshes } = setup();
  jira.openCreate(SOURCE, suggestion);
  await vi.waitFor(() => assert.deepEqual(jira.create, { session: SOURCE, suggestion }, "the form opens once its module is there"));
  jira.created({ key: "HUI-4", url: "https://jira/HUI-4", suggestionId: "s1" });
  assert.equal(jira.create, undefined);
  assert.deepEqual(filed, ["s1"], "the card leaves its queue");
  assert.equal(sessionRefreshes(), 1, "the session list carries the new link");
  assert.deepEqual(notes, ["Created Jira work item HUI-4."]);
});

test("a create that warned keeps the warning, and a session-only create files no card", () => {
  const { jira, notes, filed, sessionRefreshes } = setup();
  jira.created({ key: "HUI-5", url: "https://jira/HUI-5", warning: "HUI-5 was created without a parent." });
  assert.deepEqual(filed, []);
  assert.equal(sessionRefreshes(), 1);
  assert.deepEqual(notes, ["error: HUI-5 was created without a parent."], "a warning is shown as a failed outcome");
});

test("linking a work item closes its form, reports the key and reads the sessions again", async () => {
  const { jira, notes, sessionRefreshes } = setup();
  jira.openLink(SOURCE);
  await vi.waitFor(() => assert.equal(jira.link, SOURCE));
  jira.linked({ key: "HUI-6", url: "https://jira/HUI-6" });
  assert.equal(jira.link, undefined);
  assert.equal(sessionRefreshes(), 1);
  assert.deepEqual(notes, ["Linked Jira work item HUI-6."]);
  jira.openLink(SOURCE);
  await vi.waitFor(() => assert.equal(jira.link, SOURCE));
  jira.closeLink();
  assert.equal(jira.link, undefined);
  assert.equal(sessionRefreshes(), 1, "closing a form changes nothing");
});
