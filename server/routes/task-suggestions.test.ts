/** Task-suggestion tool integration, session scoping and guarded HTTP dismiss/start actions. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { TaskSuggestionsResponse } from "../api/task-suggestions.ts";
import { SessionOpenResponse } from "../api/session-events.ts";
import { expectSchema } from "../test-support/api-schema.ts";

test("suggest_task bridge calls feed guarded dismiss and start routes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-suggestion-routes-"));
  process.env["HOME"] = dir;
  process.env["XDG_CONFIG_HOME"] = dir;
  process.env["PI_CODING_AGENT_DIR"] = join(dir, "agent");
  process.env["HUI_GITHUB_CLI"] = join(dir, "no-gh");
  await mkdir(join(dir, "hui"));
  await mkdir(join(dir, "agent"));
  const now = new Date().toISOString();
  await writeFile(join(dir, "hui", "sessions.json"), JSON.stringify({ version: 1, sessions: [
    { id: "alpha", title: "Alpha", tool: "durable", cwd: dir, createdAt: now, updatedAt: now },
    { id: "beta", title: "Beta", tool: "durable", cwd: dir, createdAt: now, updatedAt: now },
    { id: "child", title: "Child agent", tool: "durable", cwd: dir, parentId: "alpha", createdAt: now, updatedAt: now },
  ], groups: [] }));
  const { middleware } = await import("../hui.ts");
  const { stopBackend } = await import("../backend.ts");
  const { agentToolEnvironment } = await import("../agent-tools/bridge.ts");
  const server = createServer((req, res) => middleware(req, res, () => { res.writeHead(404).end(); }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  t.onTestFinished(async () => { await stopBackend(); server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); await rm(dir, { recursive: true, force: true }); });

  const env = await agentToolEnvironment("alpha");
  const tool = async (action: string, params: Record<string, unknown>) => {
    const response = await fetch(`${env["HUI_AGENT_BRIDGE_URL"]}/invoke`, {
      method: "POST",
      headers: { authorization: `Bearer ${env["HUI_AGENT_BRIDGE_TOKEN"]}`, "content-type": "application/json" },
      body: JSON.stringify({ callerSessionId: "alpha", action, params }),
    });
    return { status: response.status, body: await response.json() as { ok: boolean; result?: { taskId: string; cwd: string }; error?: string } };
  };
  const route = (path: string, method: string, guard = true) => fetch(origin + path, {
    method, headers: { ...(guard ? { "x-hui": "1" } : {}), "content-type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}),
  });

  const rejected = await tool("suggest_task", { title: "Fix", problem: "Broken", cwd: "relative" });
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error ?? "", /absolute/);
  const first = await tool("suggest_task", { title: "Fix the picker", problem: "It differs.", fix: "Use the picker." });
  assert.equal(first.status, 200);
  assert.equal(first.body.result?.cwd, dir);
  const second = await tool("suggest_task", { title: "Second", problem: "Unknown cause." });
  const firstId = first.body.result!.taskId;
  const secondId = second.body.result!.taskId;

  const base = "/__hui/sessions/alpha/suggestions";
  assert.equal((await route(`${base}/${firstId}`, "DELETE", false)).status, 403);
  assert.equal((await route(`${base}/${firstId}`, "GET")).status, 405);
  assert.equal((await route(`${base}/${firstId}/start`, "DELETE")).status, 405);
  assert.equal((await route(`/__hui/sessions/missing/suggestions/${firstId}`, "DELETE")).status, 404);
  // Suggestions are scoped to the session that recorded them.
  assert.equal((await route(`/__hui/sessions/beta/suggestions/${firstId}`, "DELETE")).status, 404);
  assert.equal((await route(`/__hui/sessions/beta/suggestions/${firstId}/start`, "POST")).status, 404);

  const badMode = await fetch(`${origin}${base}/${firstId}/start`, { method: "POST", headers: { "x-hui": "1", "content-type": "application/json" }, body: JSON.stringify({ mode: "cloud" }) });
  assert.equal(badMode.status, 400);
  assert.match((await badMode.json() as { error: string }).error, /session, worktree or current/);

  const dismissed = await route(`${base}/${firstId}`, "DELETE");
  assert.equal(dismissed.status, 200);
  const dismissedBody: unknown = await dismissed.json();
  expectSchema(TaskSuggestionsResponse, dismissedBody);
  const { suggestions } = dismissedBody;
  assert.deepEqual(suggestions.map(({ id, title }) => ({ id, title })), [{ id: secondId, title: "Second" }]);
  assert.equal((await route(`${base}/${firstId}`, "DELETE")).status, 404);

  const agentDismiss = await tool("dismiss_task", { task_id: secondId });
  assert.deepEqual(agentDismiss.body.result, { taskId: secondId, status: "dismissed" });
  assert.equal((await tool("dismiss_task", { task_id: secondId })).status, 400);

  // A child's suggestion is a finding in the child's tree: the child keeps its own card in suggestions and the
  // parent's snapshot gains the aggregated finding stamped with the child's title.
  const childEnv = await agentToolEnvironment("child");
  const childResponse = await fetch(`${childEnv["HUI_AGENT_BRIDGE_URL"]}/invoke`, {
    method: "POST",
    headers: { authorization: `Bearer ${childEnv["HUI_AGENT_BRIDGE_TOKEN"]}`, "content-type": "application/json" },
    body: JSON.stringify({ callerSessionId: "child", action: "suggest_task", params: {
      title: "Fix the vault leak", problem: "It leaks funds.", severity: "critical", location: "Vault.sol:142",
    } }),
  });
  assert.equal(childResponse.status, 200);
  const childResult = await childResponse.json() as { result?: { taskId: string } };
  const childId = childResult.result!.taskId;

  type SnapshotBody = { snapshot: { suggestions?: { id: string; title: string; severity?: string; location?: string }[]; findings?: { id: string; sessionId: string; agent: string; title: string; severity: string; location?: string; createdAt: string }[] } };
  const openedParent = await route("/__hui/sessions/alpha/open", "POST");
  assert.equal(openedParent.status, 200);
  const parentBody: unknown = await openedParent.json();
  expectSchema(SessionOpenResponse, parentBody);
  const parentFinding = (parentBody as SnapshotBody).snapshot.findings?.[0];
  assert.ok(parentFinding);
  assert.equal(parentFinding.id, childId);
  assert.equal(parentFinding.sessionId, "child");
  assert.equal(parentFinding.agent, "Child agent");
  assert.equal(parentFinding.title, "Fix the vault leak");
  assert.equal(parentFinding.severity, "critical");
  assert.equal(parentFinding.location, "Vault.sol:142");
  assert.equal(typeof parentFinding.createdAt, "string");

  const openedChild = await route("/__hui/sessions/child/open", "POST");
  assert.equal(openedChild.status, 200);
  const childBody: unknown = await openedChild.json();
  expectSchema(SessionOpenResponse, childBody);
  const childSnapshot = (childBody as SnapshotBody).snapshot;
  assert.deepEqual(childSnapshot.suggestions?.map(({ id, title, severity, location }) => ({ id, title, severity, location })), [
    { id: childId, title: "Fix the vault leak", severity: "critical", location: "Vault.sol:142" },
  ]);
  assert.deepEqual(childSnapshot.findings?.map(({ id }) => id), [childId]);

  // Dismissing the child's card removes the finding from the parent's feed too.
  const childBase = "/__hui/sessions/child/suggestions";
  assert.equal((await route(`${childBase}/${childId}`, "DELETE")).status, 200);
  const reopenedParent = await route("/__hui/sessions/alpha/open", "POST");
  assert.equal(reopenedParent.status, 200);
  const reopenedBody: unknown = await reopenedParent.json();
  expectSchema(SessionOpenResponse, reopenedBody);
  assert.equal((reopenedBody as SnapshotBody).snapshot.findings, undefined);
});
