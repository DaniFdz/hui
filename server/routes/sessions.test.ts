import assert from "node:assert/strict";
import { test } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { waitFor } from "../test-support/wait-for.ts";
import { expectSchema } from "../test-support/api-schema.ts";
import { SessionError, SessionList, SessionOk, SessionResponse } from "../api/sessions.ts";
import type { SessionSnapshot } from "../sessions/live-sessions.ts";
import type { SessionRecord } from "../sessions/sessions.ts";
import type { RouteRequest } from "../http/route.ts";

test("a failed worktree launch stays listed with its prompt until dismissed", { timeout: 20_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-worktree-routes-"));
  const notRepository = await mkdtemp(join(tmpdir(), "hui-not-a-repo-"));
  process.env["XDG_CONFIG_HOME"] = dir;
  const { middleware } = await import("../hui.ts");
  const { stopBackend } = await import("../backend.ts");
  const server = createServer((req, res) => middleware(req, res, () => { res.writeHead(404).end(); }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  t.onTestFinished(async () => {
    await stopBackend();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    await rm(dir, { recursive: true, force: true });
    await rm(notRepository, { recursive: true, force: true });
  });

  type View = { id: string; title: string; status: string; creating?: unknown; creationError?: string; initialPrompt?: string };
  const route = async (path: string, method = "GET", payload?: unknown) => {
    const response = await fetch(origin + path, {
      method,
      headers: { "x-hui": "1", "content-type": "application/json" },
      ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
    });
    return { status: response.status, body: await response.json() as { session?: View; groups?: { sessions: View[] }[]; error?: string } };
  };
  const listed = async () => {
    const { body } = await route("/__hui/sessions");
    expectSchema(SessionList, body);
    return body.groups.flatMap(({ sessions }) => sessions);
  };

  const started = await route("/__hui/sessions", "POST", {
    cwd: notRepository, title: "Doomed", initialPrompt: "keep this prompt", worktree: true,
  });
  assert.equal(started.status, 200);
  expectSchema(SessionResponse, started.body);
  const id = started.body.session?.id ?? "";
  assert.equal(started.body.session?.status, "starting");
  assert.ok(started.body.session?.creating);

  const failed = await waitFor("the worktree session to fail", async () => (await listed()).find((session) => session.id === id && session.status === "error"), {
    state: listed,
  });
  assert.equal(failed.creating, undefined);
  assert.match(failed.creationError ?? "", /requires a Git repository/);
  assert.equal(failed.initialPrompt, "keep this prompt");
  const opened = await route(`/__hui/sessions/${id}/open`, "POST", {});
  assert.equal(opened.status, 409);
  assert.match(opened.body.error ?? "", /Git/);
  expectSchema(SessionError, opened.body);

  const dismissed = await route(`/__hui/sessions/${id}`, "DELETE");
  assert.equal(dismissed.status, 200);
  expectSchema(SessionOk, dismissed.body);
  assert.deepEqual(await listed(), []);
});

test("a plain create delivers its first prompt through the lifecycle, and one without a prompt delivers nothing", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-plain-create-routes-"));
  process.env["XDG_CONFIG_HOME"] = dir;
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const { createSessionLifecycle } = await import("../sessions/lifecycle.ts");
  const { createSessionRoutes } = await import("./sessions.ts");

  const delivered: string[] = [];
  const watched: string[] = [];
  const read: string[] = [];
  // The route's own delivery, against a runtime that reports idle at once.
  const lifecycle = createSessionLifecycle({
    views: {} as never,
    readAttachments: async (sessionId, raw) => {
      const listed = Array.isArray(raw) ? raw : [];
      read.push(`${sessionId} ${listed.length}`);
      return {
        attachments: listed.map((attachment: { name: string; mimeType: string; dataBase64: string }) => ({
          kind: "image" as const, name: attachment.name, mimeType: attachment.mimeType, dataBase64: attachment.dataBase64,
        })),
        cleanupRejected: async () => undefined,
      };
    },
    subagents: () => ({ forgetSessions: () => undefined }),
    taskSuggestions: () => ({ forget: () => undefined }),
    watchers: () => ({ forget: async () => undefined }),
    managedBrowser: () => ({ closeOwner: () => undefined }),
  });
  const created = {
    id: "plain-1", title: "Plain", group: "", cwd: "/repo", tool: "durable",
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  } as SessionRecord;
  const routes = createSessionRoutes({
    sessionList: {
      refresh: async () => ({ revision: 1, groups: [] }),
      snapshot: async () => ({ revision: 1, groups: [] }),
    },
    lifecycle: {
      createSession: async () => created,
      sendInitialPrompt: (record, body) => lifecycle.sendInitialPrompt(record, body, {
        watch: (id) => {
          watched.push(id);
          return { snapshot: { status: "idle" } as SessionSnapshot, unsubscribe: () => undefined };
        },
        prompt: async (id, text, attachments) => {
          delivered.push(`${id} ${text} ${attachments?.map(({ name }) => name).join()}`);
        },
      }),
      startWorktreeSession: () => { throw new Error("a plain create never starts a worktree"); },
      deleteSession: async () => undefined,
      updateSession: async () => created,
    },
    views: {
      toView: (record) => ({
        id: record.id, title: record.title, group: record.group, cwd: record.cwd, displayCwd: record.cwd,
        tool: record.tool, status: "idle", createdAt: record.createdAt, updatedAt: record.updatedAt,
      }),
    },
    bots: { botForSession: async () => undefined },
    workers: { list: async () => [] },
  });
  const post = (body: unknown) => routes.handle({
    method: "POST",
    path: "/__hui/sessions",
    query: new URLSearchParams(),
    headers: {},
    json: async () => body,
    bytes: async () => Buffer.alloc(0),
    stream: () => (async function* () {})() as AsyncIterable<Buffer>,
    signal: new AbortController().signal,
  } satisfies RouteRequest);

  const answered = await post({
    cwd: "/repo",
    initialPrompt: " first turn ",
    initialAttachments: [{ kind: "image", name: "shot.png", mimeType: "image/png", dataBase64: "iVBORw0K" }],
  });
  assert.equal(answered?.status, 200);
  assert.equal((answered?.body as { session?: { id: string } }).session?.id, created.id);
  await waitFor("the first prompt", () => delivered.length >= 1, { state: () => delivered });
  assert.deepEqual(delivered, ["plain-1 first turn shot.png"], "the create answers and the gateway sends the trimmed prompt with its attachment");
  assert.deepEqual(watched, [created.id], "the runtime is watched for idle once");

  // Without an initial prompt nothing is read, watched or sent.
  delivered.length = 0;
  watched.length = 0;
  read.length = 0;
  const silent = await post({ cwd: "/repo" });
  assert.equal(silent?.status, 200);
  assert.deepEqual([delivered, watched, read], [[], [], []], "a create without a prompt asks the runtime for nothing");
});
