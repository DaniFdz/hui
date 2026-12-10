import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import type { SessionView } from "../api/sessions.ts";
import type { TaskSuggestion } from "../lib/task-suggestions.ts";
import { SuggestionController } from "./suggestion-controller.ts";

const fake = vi.hoisted(() => ({
  calls: [] as { call: string; answer: (outcome: unknown) => void }[],
}));

const pending = (call: string) => new Promise((resolve, reject) => {
  fake.calls.push({ call, answer: (outcome) => outcome instanceof Error ? reject(outcome) : resolve(outcome) });
});

vi.mock("../api/task-suggestions.ts", () => ({
  startTaskSuggestion: (session: string, id: string, mode: string) => pending(`start ${session} ${id} ${mode}`),
  dismissTaskSuggestion: (session: string, id: string) => pending(`dismiss ${session} ${id}`),
}));
vi.mock("../api/jira.ts", () => ({ loadJiraConnection: () => pending("jira connection") }));

beforeEach(() => { fake.calls = []; });

/* Every request here is answered by a promise the test settles, and the controller's own continuation is what changes the
 * rows: each test waits on the state that continuation writes — the row that stops waiting, the note it shows — rather
 * than on a turn of the clock. */

const SOURCE = { id: "source", title: "Source" } as SessionView;
const suggestion = (id: string) => ({ id, title: `Do ${id}`, problem: `${id} is broken`, cwd: "/repo" }) as TaskSuggestion;

function setup() {
  const notes: string[] = [];
  const opened: { session: SessionView; suggestion: TaskSuggestion }[] = [];
  const selected: SessionView[] = [];
  let sessionRefreshes = 0;
  let paneChanges = 0;
  const shell = { selected: SOURCE as SessionView | undefined };
  const host = { updates: 0, addController: () => {}, removeController: () => {}, requestUpdate() { this.updates += 1; }, updateComplete: Promise.resolve(true) };
  const suggestions = new SuggestionController(host, {
    selected: () => shell.selected,
    selectSession: (session) => selected.push(session),
    refreshSessions: async () => { sessionRefreshes += 1; },
    paneRegistryChanged: () => { paneChanges += 1; },
    showNote: (message, level) => notes.push(`${level} note: ${message}`),
    openJiraCreate: (session, card) => opened.push({ session, suggestion: card }),
  });
  return {
    suggestions, notes, opened, selected, shell,
    sessionRefreshes: () => sessionRefreshes,
    paneChanges: () => paneChanges,
  };
}

test("the rows ask once whether Jira is connected and follow the snapshot", async () => {
  const { suggestions } = setup();
  suggestions.adoptSnapshot([suggestion("a"), suggestion("b")]);
  assert.deepEqual(fake.calls.map(({ call }) => call), ["jira connection"], "the rows ask the connection once");
  fake.calls[0]!.answer({ configured: true });
  await vi.waitFor(() => assert.equal(suggestions.jiraConfigured, true));
  suggestions.adoptSnapshot([suggestion("new"), suggestion("a")]);
  assert.deepEqual(suggestions.items.map(({ id }) => id), ["new", "a"], "the snapshot is the only source of the rows");
  assert.deepEqual(fake.calls.map(({ call }) => call), ["jira connection"], "a known connection is not asked again");
});

test("filing a row hands it to the Jira form, and it leaves the list when the work item is created", () => {
  const { suggestions, opened, paneChanges } = setup();
  suggestions.adoptSnapshot([suggestion("a"), suggestion("b")]);
  suggestions.fileInJira(suggestions.items[1]!);
  assert.deepEqual(opened, [{ session: SOURCE, suggestion: suggestions.items[1]! }]);
  suggestions.resolved("b");
  assert.deepEqual(suggestions.items.map(({ id }) => id), ["a"]);
  assert.equal(paneChanges(), 1, "the panes hear that a row was filed");
});

test("starting a card drops it at once, refreshes the registry and opens the session it created", async () => {
  const { suggestions, selected, sessionRefreshes, paneChanges } = setup();
  suggestions.adoptSnapshot([suggestion("a"), suggestion("b")]);
  suggestions.start(suggestions.items[0]!, "worktree");
  suggestions.start(suggestions.items[1]!, "session");
  assert.deepEqual(fake.calls.map(({ call }) => call), ["jira connection", "start source a worktree"], "one start at a time");
  assert.equal(suggestions.pendingId, "a");
  fake.calls[1]!.answer({ id: "made", title: "Made" } as SessionView);
  await vi.waitFor(() => assert.equal(suggestions.pendingId, "", "the row stops waiting once its request settled"));
  assert.deepEqual(suggestions.items.map(({ id }) => id), ["b"]);
  assert.equal(sessionRefreshes(), 1);
  assert.equal(paneChanges(), 1);
  assert.deepEqual(selected.map(({ id }) => id), ["made"]);
});

test("a card that ran in the recorded session leaves the operator where they are", async () => {
  const { suggestions, selected } = setup();
  suggestions.adoptSnapshot([suggestion("a")]);
  suggestions.start(suggestions.items[0]!, "current");
  fake.calls[1]!.answer({ id: "source", title: "Source" } as SessionView);
  await vi.waitFor(() => assert.equal(suggestions.pendingId, "", "the request settles"));
  assert.deepEqual(selected, [], "no selection change for the session already on screen");
});

test("dismissing drops the card only while its own session is on screen, and a failure becomes a note", async () => {
  const { suggestions, notes, shell } = setup();
  suggestions.adoptSnapshot([suggestion("a")]);
  suggestions.dismiss(suggestions.items[0]!);
  assert.deepEqual(fake.calls.map(({ call }) => call), ["jira connection", "dismiss source a"]);
  shell.selected = { id: "other" } as SessionView;
  fake.calls[1]!.answer([]);
  await vi.waitFor(() => assert.equal(suggestions.pendingId, "", "the card stops waiting even when the answer is for another session"));
  assert.deepEqual(suggestions.items.map(({ id }) => id), ["a"], "another session's answer is dropped");
  suggestions.dismiss(suggestions.items[0]!);
  fake.calls[2]!.answer(new Error("No such suggestion."));
  await vi.waitFor(() => assert.deepEqual(notes, ["error note: No such suggestion."]));
});

test("a cleared session drops its rows and its pending request", () => {
  const { suggestions } = setup();
  suggestions.adoptSnapshot([suggestion("a"), suggestion("b")]);
  suggestions.clearSession();
  assert.deepEqual(suggestions.items, []);
  assert.equal(suggestions.pendingId, "");
});
