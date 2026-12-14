import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import type { SessionView } from "../api/sessions.ts";
import type { Watcher } from "../api/watchers.ts";
import { WatcherController } from "./watcher-controller.ts";

const fake = vi.hoisted(() => ({
  calls: [] as { call: string; answer: (outcome: unknown) => void }[],
}));

const pending = (call: string) => new Promise((resolve, reject) => {
  fake.calls.push({ call, answer: (outcome) => outcome instanceof Error ? reject(outcome) : resolve(outcome) });
});

vi.mock("../api/watchers.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("../api/watchers.ts")>(),
  stopWatcher: (session: string, id: string) => pending(`stop ${session} ${id}`),
  restartWatcher: (session: string, id: string) => pending(`restart ${session} ${id}`),
  dismissWatcher: (session: string, id: string) => pending(`dismiss ${session} ${id}`),
  readWatcherLog: (session: string, id: string) => pending(`log ${session} ${id}`),
}));

beforeEach(() => { fake.calls = []; });

/* Every request here is answered by a promise the test settles, and the controller's own continuation is what changes the
 * state: a test waits on the row that stops waiting or on the log whose tail arrived, never on a turn of the clock. */

const SOURCE = { id: "source", title: "Source" } as SessionView;
const watcher = (id: string, lastLine = "") => ({
  id, purpose: `Watch ${id}`, target: "npm test", outcome: "Reports the run", command: "npm test",
  logPath: `/tmp/${id}.log`, state: "running", pid: 12, startedAt: "2026-10-23T10:00:00Z", lastLine,
}) as Watcher;

function setup() {
  const notes: string[] = [];
  const shell = { selected: SOURCE as SessionView | undefined };
  const host = { updates: 0, addController: () => {}, removeController: () => {}, requestUpdate() { this.updates += 1; }, updateComplete: Promise.resolve(true) };
  const watchers = new WatcherController(host, {
    selected: () => shell.selected,
    showNote: (message, level) => notes.push(`${level} note: ${message}`),
  });
  return { watchers, notes, shell };
}

test("one watcher mutation at a time, and an answer for another session is dropped", async () => {
  const { watchers, notes, shell } = setup();
  watchers.adoptSnapshot([watcher("one"), watcher("two")]);
  watchers.stop(watchers.items[0]!);
  watchers.restart(watchers.items[1]!);
  assert.deepEqual(fake.calls.map(({ call }) => call), ["stop source one"]);
  assert.equal(watchers.pendingId, "one");
  shell.selected = { id: "elsewhere" } as SessionView;
  fake.calls[0]!.answer([]);
  await vi.waitFor(() => assert.equal(watchers.pendingId, "", "the card stops waiting even when the answer is for another session"));
  assert.deepEqual(watchers.items.map(({ id }) => id), ["one", "two"], "another session's list is not adopted");
  shell.selected = SOURCE;
  watchers.dismiss(watchers.items[1]!);
  fake.calls[1]!.answer(new Error("Watcher two is gone."));
  await vi.waitFor(() => assert.deepEqual(notes, ["error note: Watcher two is gone."]));
});

test("an opened log follows new output and closes when its watcher is gone", async () => {
  const { watchers } = setup();
  watchers.adoptSnapshot([watcher("one", "step 1"), watcher("two")]);
  watchers.toggleLog(watchers.items[0]!, true);
  assert.equal(watchers.log?.id, "one");
  assert.equal(watchers.log?.loading, true);
  assert.deepEqual(fake.calls.map(({ call }) => call), ["log source one"]);
  fake.calls[0]!.answer({ id: "one", lines: ["step 1"], truncated: false });
  await vi.waitFor(() => assert.equal(watchers.log?.loading, false, "the tail arrives"));
  assert.deepEqual(watchers.log, { id: "one", lines: ["step 1"], truncated: false, loading: false });

  // A snapshot whose watcher logged more asks for the tail again, without the operator.
  watchers.adoptSnapshot([watcher("one", "step 2"), watcher("two")]);
  assert.equal(watchers.log?.loading, true, "new output re-reads the open row");
  fake.calls[1]!.answer({ id: "one", lines: ["step 1", "step 2"], truncated: false });
  await vi.waitFor(() => assert.equal(watchers.log?.loading, false, "the second tail arrives"));
  assert.deepEqual(watchers.log?.lines, ["step 1", "step 2"]);

  watchers.adoptSnapshot([watcher("two")]);
  assert.equal(watchers.log, null, "a dismissed watcher's log closes with it");
});

test("closing a row drops its tail, and a dismissed open watcher closes the log", async () => {
  const { watchers } = setup();
  watchers.adoptSnapshot([watcher("one")]);
  watchers.toggleLog(watchers.items[0]!, true);
  fake.calls[0]!.answer({ id: "one", lines: ["step 1"], truncated: true });
  await vi.waitFor(() => assert.equal(watchers.log?.loading, false, "the tail arrives"));
  watchers.toggleLog(watchers.items[0]!, false);
  assert.equal(watchers.log, null);
  watchers.toggleLog(watchers.items[0]!, true);
  fake.calls[1]!.answer({ id: "one", lines: ["step 1"], truncated: false });
  await vi.waitFor(() => assert.equal(watchers.log?.loading, false, "the tail arrives again"));
  watchers.dismiss(watchers.items[0]!);
  fake.calls[2]!.answer([]);
  await vi.waitFor(() => assert.equal(watchers.log, null, "the open log cannot outlive its watcher"));
  assert.deepEqual(watchers.items, []);
});
