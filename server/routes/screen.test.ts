import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { ScreenError, ScreenStatus, ScreenViewConnection } from "../api/screen.ts";
import { expectSchema } from "../test-support/api-schema.ts";

test("the screen routes are guarded, answer this host honestly and stop idempotently", { timeout: 30_000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-screen-routes-"));
  process.env["XDG_CONFIG_HOME"] = dir;
  await mkdir(join(dir, "hui"));
  const now = new Date().toISOString();
  await writeFile(join(dir, "hui", "sessions.json"), JSON.stringify({ version: 1, sessions: [
    { id: "alpha", title: "Alpha", tool: "pi", cwd: dir, createdAt: now, updatedAt: now },
  ], groups: [] }));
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
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });

  const api = async (path: string, init: RequestInit = {}) => {
    const response = await fetch(origin + path, { ...init, headers: { "x-hui": "1", "content-type": "application/json", ...init.headers } });
    const body = await response.json() as Record<string, unknown>;
    expectSchema(response.status >= 400 ? ScreenError : path.endsWith("/connect") ? ScreenViewConnection : ScreenStatus, body as unknown);
    return { status: response.status, body };
  };

  assert.equal((await fetch(`${origin}/__hui/screen`)).status, 403, "a browser request carries x-hui");

  const initial = await api("/__hui/screen");
  assert.equal(initial.status, 200);
  assert.equal(initial.body["available"], false, "this host has no display to capture");
  assert.equal(initial.body["permission"], "unknown");
  assert.equal(initial.body["reason"], "This gateway has no display to capture.");
  assert.equal(initial.body["maxWidth"], 1_280);
  assert.equal(initial.body["intervalMs"], 250);
  assert.deepEqual(Object.keys(initial.body).sort(), ["available", "intervalMs", "maxWidth", "permission", "reason"]);

  assert.equal((await api("/__hui/screen", { method: "PUT", body: "{}" })).status, 405);
  const invalid = await api("/__hui/screen", { method: "POST", body: JSON.stringify({ action: "explode" }) });
  assert.equal(invalid.status, 400);
  assert.match(String(invalid.body["error"]), /start or stop/u);
  assert.equal((await api("/__hui/screen", { method: "POST", body: "not json" })).status, 400);

  // Stopping needs no backend, so it stays idempotent on a gateway that cannot capture at all.
  const stopped = await api("/__hui/screen", { method: "POST", body: JSON.stringify({ action: "stop" }) });
  assert.equal(stopped.status, 200);
  assert.equal(stopped.body["available"], false);
  assert.equal((await api("/__hui/screen", { method: "POST", body: JSON.stringify({ action: "stop" }) })).status, 200);

  // Starting on a host that cannot capture is refused with the reason the status route gives, not a silent success.
  const started = await api("/__hui/screen", { method: "POST", body: JSON.stringify({ action: "start" }) });
  assert.equal(started.status, 409);
  assert.equal(started.body["error"], "This gateway has no display to capture.");

  const connection = await api("/__hui/screen/connect", { method: "POST", body: "{}" });
  assert.equal(connection.status, 200);
  assert.match(String(connection.body["url"]), /^\/__hui\/screen-stream\?ticket=[\w-]{43}$/u);
  assert.equal((await fetch(`${origin}/__hui/screen/connect`, { headers: { "x-hui": "1" } })).status, 405);
});
