import assert from "node:assert/strict";
import { test } from "vitest";
import { ArtifactStore } from "../agent-tools/artifacts.ts";
import { createArtifactRoutes } from "./artifacts.ts";
import { ArtifactError, ArtifactsResponse } from "../api/artifacts.ts";
import { expectSchema } from "../test-support/api-schema.ts";
import type { RouteRequest } from "../http/route.ts";
import type { SessionRecord } from "../sessions/sessions.ts";

const session: SessionRecord = {
  id: "s1",
  title: "Artifacts test",
  cwd: "/tmp",
  group: "OTHER",
  tool: "durable",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const req = (method: string, path: string): RouteRequest => ({
  method,
  path,
  query: new URLSearchParams(),
  headers: {},
  json: async () => ({}),
  bytes: async () => Buffer.alloc(0),
  stream: () => ({} as never),
  signal: new AbortController().signal,
});

test("artifact routes serve GET and DELETE with schema conformance and 404/405 guards", async () => {
  const store = new ArtifactStore();
  const routes = createArtifactRoutes({ artifacts: store, readRegistry: async () => [session] });

  assert.equal(await routes.handle(req("GET", "/__hui/sessions/s1/other")), undefined);

  const unknownSession = await routes.handle(req("GET", "/__hui/sessions/missing/artifacts"));
  assert.equal(unknownSession?.status, 404);
  expectSchema(ArtifactError, unknownSession?.body);

  const wrongMethod = await routes.handle(req("POST", "/__hui/sessions/s1/artifacts"));
  assert.equal(wrongMethod?.status, 405);
  expectSchema(ArtifactError, wrongMethod?.body);

  await store.upsert("s1", { id: "arch", kind: "mermaid", title: "Architecture", content: "graph TD\nA-->B" }, "/tmp");
  const listed = await routes.handle(req("GET", "/__hui/sessions/s1/artifacts"));
  assert.equal(listed?.status, 200);
  expectSchema(ArtifactsResponse, listed?.body);
  assert.equal((listed?.body as { artifacts: Array<{ id: string }> }).artifacts[0]?.id, "arch");

  const deleted = await routes.handle(req("DELETE", "/__hui/sessions/s1/artifacts/arch"));
  assert.equal(deleted?.status, 200);
  expectSchema(ArtifactsResponse, deleted?.body);
  assert.equal((deleted?.body as { artifacts: unknown[] }).artifacts.length, 0);

  const missingArtifact = await routes.handle(req("DELETE", "/__hui/sessions/s1/artifacts/arch"));
  assert.equal(missingArtifact?.status, 404);
  expectSchema(ArtifactError, missingArtifact?.body);
});

test("the operator's DELETE tombstones the id so the agent cannot recreate it", async () => {
  const store = new ArtifactStore();
  const routes = createArtifactRoutes({ artifacts: store, readRegistry: async () => [session] });
  await store.upsert("s1", { id: "arch", kind: "mermaid", title: "Architecture", content: "graph TD\nA-->B" }, "/tmp");
  const deleted = await routes.handle(req("DELETE", "/__hui/sessions/s1/artifacts/arch"));
  assert.equal(deleted?.status, 200);
  await assert.rejects(
    store.tool("s1", { action: "upsert", id: "arch", kind: "mermaid", title: "Architecture", content: "graph TD\nA-->B" }, "/tmp"),
    (error: unknown) => error instanceof Error && /operator removed the artifact "arch"/u.test(error.message),
  );
});
