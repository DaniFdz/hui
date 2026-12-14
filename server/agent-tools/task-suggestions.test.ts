import assert from "node:assert/strict";
import { test, type TestContext } from "vitest";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { FINDINGS_TREE_LIMIT, TaskSuggestionInputError, TaskSuggestionNotFoundError, TaskSuggestionStore, taskSuggestionPrompt, taskSuggestionJiraDescription } from "./task-suggestions.ts";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "hui-suggestions-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const changes: string[] = [];
  let next = 0;
  const store = new TaskSuggestionStore({
    onChange: (id) => changes.push(id),
    uuid: () => `s-${++next}`,
    now: () => new Date("2026-09-25T10:00:00.000Z"),
  });
  return { dir, store, changes };
}

const valid = { title: "Replace native select", problem: "The switcher in src/x.ts is a native select.", fix: "Use the shared picker." };

test("suggest_task records newest first, defaults cwd and notifies", async (t) => {
  const { dir, store, changes } = await fixture(t);
  const first = await store.tool("alpha", "suggest_task", valid, dir);
  assert.deepEqual(first, { taskId: "s-1", title: valid.title, cwd: dir, status: "pending" });
  await store.suggest("alpha", { ...valid, title: "Second", cwd: dir }, "/does/not/matter");
  assert.deepEqual(store.list("alpha").map(({ id }) => id), ["s-2", "s-1"]);
  assert.equal(store.list("alpha")[1]?.createdAt, "2026-09-25T10:00:00.000Z");
  assert.equal(store.list("alpha")[1]?.severity, "note");
  assert.equal(store.list("alpha")[1]?.location, undefined);
  assert.deepEqual(store.list("beta"), []);
  assert.deepEqual(changes, ["alpha", "alpha"]);
  const unknown = await store.suggest("alpha", { title: "Unknown", problem: "Only the symptom." }, dir);
  assert.equal(unknown.fix, "");
});

test("suggest_task validates severity and location", async (t) => {
  const { dir, store, changes } = await fixture(t);
  const critical = await store.suggest("alpha", { ...valid, severity: "critical", location: "Vault.sol:142" }, dir);
  assert.equal(critical.severity, "critical");
  assert.equal(critical.location, "Vault.sol:142");
  assert.equal((await store.suggest("alpha", { ...valid, severity: "warning" }, dir)).severity, "warning");
  assert.equal((await store.suggest("alpha", { ...valid }, dir)).severity, "note");
  assert.equal(store.list("alpha").length, 3);
  changes.length = 0;
  await assert.rejects(store.suggest("alpha", { ...valid, severity: "urgent" }, dir), /severity must be critical, warning or note/);
  await assert.rejects(store.suggest("alpha", { ...valid, severity: 42 }, dir), /severity must be critical, warning or note/);
  await assert.rejects(store.suggest("alpha", { ...valid, location: 42 }, dir), /location must be text/);
  await assert.rejects(store.suggest("alpha", { ...valid, location: "x".repeat(201) }, dir), /location must be at most 200/);
  assert.deepEqual(changes, []);
  assert.equal(store.list("alpha").length, 3);
});

test("suggest_task rejects malformed input without recording anything", async (t) => {
  const { dir, store, changes } = await fixture(t);
  await assert.rejects(store.suggest("alpha", { ...valid, title: "  " }, dir), TaskSuggestionInputError);
  await assert.rejects(store.suggest("alpha", { ...valid, problem: 42 }, dir), /problem must be text/);
  await assert.rejects(store.suggest("alpha", { ...valid, title: "x".repeat(121) }, dir), /at most 120/);
  await assert.rejects(store.suggest("alpha", { ...valid, problem: "x".repeat(12_001) }, dir), /at most 12000/);
  await assert.rejects(store.suggest("alpha", { ...valid, fix: "x".repeat(8_001) }, dir), /at most 8000/);
  await assert.rejects(store.suggest("alpha", { ...valid, cwd: "relative/path" }, dir), /absolute/);
  await assert.rejects(store.suggest("alpha", { ...valid, cwd: join(dir, "missing") }, dir), /not a directory/);
  assert.deepEqual(store.list("alpha"), []);
  assert.deepEqual(store.findings("alpha"), []);
  assert.deepEqual(changes, []);
});

test("a finding aggregates into the recording session and every ancestor newest first", async (t) => {
  const { dir, store, changes } = await fixture(t);
  await store.suggest("child", { ...valid, title: "First", severity: "critical", location: "Vault.sol:142" }, dir, undefined, {
    agent: "Child agent", ancestors: ["parent", "grandparent", "parent"],
  });
  assert.deepEqual(changes, ["child", "parent", "grandparent"]);
  await store.suggest("child", { ...valid, title: "Second", problem: "Later." }, dir, undefined, {
    agent: "Child agent", ancestors: ["parent", "grandparent"],
  });
  assert.deepEqual(changes, ["child", "parent", "grandparent", "child", "parent", "grandparent"]);
  for (const id of ["child", "parent", "grandparent"]) {
    assert.deepEqual(store.findings(id).map(({ title }) => title), ["Second", "First"]);
  }
  assert.deepEqual(store.findings("grandparent")[1], {
    id: "s-1", sessionId: "child", agent: "Child agent", title: "First",
    severity: "critical", location: "Vault.sol:142", createdAt: "2026-09-25T10:00:00.000Z",
  });
  assert.equal(store.findings("parent")[0]?.severity, "note");
  assert.equal(store.findings("parent")[0]?.location, undefined);
  assert.deepEqual(store.findings("other"), []);
  // The feed returns copies: a caller cannot mutate the store.
  store.findings("parent")[0]!.title = "Changed";
  assert.equal(store.findings("parent")[0]?.title, "Second");
});

test("a tree's findings feed keeps the newest 50 across its sessions, and removal still works after trimming", async (t) => {
  const { dir, store } = await fixture(t);
  assert.equal(FINDINGS_TREE_LIMIT, 50);
  // Four descendant sessions record fifteen findings each: the per-session cap of 20 pending cards still lets a
  // tree's aggregated feed pass the limit.
  for (let session = 0; session < 4; session += 1) {
    for (let index = 0; index < 15; index += 1) {
      await store.suggest(`descendant-${session}`, { ...valid, title: `Finding ${session}-${index}` }, dir, undefined, {
        agent: `Agent ${session}`, ancestors: ["parent", "root"],
      });
    }
  }
  const root = store.findings("root");
  assert.equal(root.length, FINDINGS_TREE_LIMIT);
  assert.deepEqual(root.map(({ id }) => id), Array.from({ length: 50 }, (_, i) => `s-${60 - i}`), "newest first, the oldest ten trimmed");
  assert.deepEqual(root.slice(0, 2).map(({ title }) => title), ["Finding 3-14", "Finding 3-13"]);
  assert.equal(store.findings("root").some(({ id }) => id === "s-1"), false, "the oldest finding was trimmed");
  // A descendant's own feed is untouched by its ancestors' cap.
  assert.equal(store.findings("descendant-0").length, 15);

  // Dismissing a retained finding removes it from the tree's feed and its descendants'.
  await store.tool("descendant-3", "dismiss_task", { task_id: "s-60" }, dir);
  assert.equal(store.findings("root").length, 49);
  assert.equal(store.findings("root")[0]?.id, "s-59");
  // Dismissing a finding the ancestor's feed already trimmed leaves the kept rows alone.
  await store.tool("descendant-0", "dismiss_task", { task_id: "s-1" }, dir);
  assert.equal(store.findings("root").length, 49);
  assert.equal(store.findings("root").some(({ id }) => id === "s-1"), false);
  assert.equal(store.findings("descendant-0").length, 14);
});

test("dismissing a finding removes it from every ancestor's feed", async (t) => {
  const { dir, store, changes } = await fixture(t);
  await store.suggest("child", valid, dir, undefined, { agent: "Child agent", ancestors: ["parent", "grandparent"] });
  changes.length = 0;
  await store.tool("child", "dismiss_task", { task_id: "s-1" }, dir);
  for (const id of ["child", "parent", "grandparent"]) assert.deepEqual(store.findings(id), []);
  assert.deepEqual(changes, ["child", "parent", "grandparent"]);

  await store.suggest("child", valid, dir, undefined, { agent: "Child agent", ancestors: ["parent", "grandparent"] });
  changes.length = 0;
  store.claim("child", "s-2");
  store.remove("child", "s-2");
  for (const id of ["child", "parent", "grandparent"]) assert.deepEqual(store.findings(id), []);
  assert.deepEqual(changes, ["child", "parent", "grandparent"]);
});

test("forgetting a session drops its findings and notifies surviving ancestors", async (t) => {
  const { dir, store, changes } = await fixture(t);
  await store.suggest("child", valid, dir, undefined, { agent: "Child agent", ancestors: ["parent", "grandparent"] });
  await store.suggest("parent", { ...valid, title: "Parent card" }, dir, undefined, { agent: "Parent agent", ancestors: ["grandparent"] });
  changes.length = 0;
  store.forget(["child"]);
  assert.deepEqual(store.list("child"), []);
  assert.deepEqual(store.findings("child"), []);
  assert.deepEqual(store.findings("parent").map(({ title }) => title), ["Parent card"]);
  assert.deepEqual(store.findings("grandparent").map(({ title, sessionId, agent }) => ({ title, sessionId, agent })), [
    { title: "Parent card", sessionId: "parent", agent: "Parent agent" },
  ]);
  assert.deepEqual(changes, ["parent", "grandparent"]);
  changes.length = 0;
  store.forget(["parent"]);
  assert.deepEqual(store.list("parent"), []);
  assert.deepEqual(store.findings("parent"), []);
  assert.deepEqual(store.findings("grandparent"), []);
  assert.deepEqual(changes, ["grandparent"]);
});

test("a session holds at most twenty pending suggestions", async (t) => {
  const { dir, store } = await fixture(t);
  for (let index = 0; index < 20; index += 1) await store.suggest("alpha", valid, dir);
  await assert.rejects(store.suggest("alpha", valid, dir), /already has 20 pending/);
});

test("dismiss_task removes only pending cards and is refused while starting", async (t) => {
  const { dir, store } = await fixture(t);
  await store.suggest("alpha", valid, dir);
  await store.suggest("alpha", valid, dir);
  store.claim("alpha", "s-2");
  assert.throws(() => store.claim("alpha", "s-2"), /already starting/);
  await assert.rejects(store.tool("alpha", "dismiss_task", { task_id: "s-2" }, dir), /already starting/);
  assert.deepEqual(await store.tool("alpha", "dismiss_task", { task_id: "s-1" }, dir), { taskId: "s-1", status: "dismissed" });
  await assert.rejects(store.tool("alpha", "dismiss_task", { task_id: "s-1" }, dir), TaskSuggestionNotFoundError);
  await assert.rejects(store.tool("beta", "dismiss_task", { task_id: "s-2" }, dir), TaskSuggestionNotFoundError);
  store.release("s-2");
  store.remove("alpha", "s-2");
  assert.deepEqual(store.list("alpha"), []);
  await assert.rejects(store.tool("alpha", "unknown", {}, dir), /Unknown task suggestion action/);
});

test("forgetting deleted sessions drops their cards", async (t) => {
  const { dir, store } = await fixture(t);
  await store.suggest("alpha", valid, dir);
  await store.suggest("beta", valid, dir);
  store.forget(["alpha"]);
  assert.deepEqual(store.list("alpha"), []);
  assert.equal(store.list("beta").length, 1);
});

test("suggest_task guidance covers operator-requested follow-ups", async () => {
  const { huiToolDefinitions } = await import("../runtimes/hui-tools.ts");
  const tool = huiToolDefinitions().find(({ name }) => name === "suggest_task");
  const guidance = (tool?.promptGuidelines ?? []).join("\n");
  assert.match(guidance, /asks for a follow-up/);
  assert.match(guidance, /let's add a follow-up for this/);
  assert.match(guidance, /omit it rather than guessing/);
  assert.match(guidance, /severity/);
  assert.match(guidance, /location/);
});

const portableFixture: { input: { title: string; problem: string; fix: string }; prompt: string; jira: string }[] = JSON.parse(readFileSync(new URL("./task-suggestions.fixture.json", import.meta.url), "utf8"));

test("task-suggestions preserves the shared runtime fixtures", () => {
  for (const { input, prompt, jira } of portableFixture) {
    assert.equal(taskSuggestionPrompt(input), prompt);
    assert.equal(taskSuggestionJiraDescription(input), jira);
  }
});
