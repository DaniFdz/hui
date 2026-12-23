import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { fileURLToPath } from "node:url";
import type { SessionSnapshot } from "./sessions/live-sessions.ts";
import { waitFor } from "./test-support/wait-for.ts";

// HUI's configuration directory (and the Durable store in it) and PI's agent
// directory are resolved at import time; never read the operator's own.
const dir = await mkdtemp(join(tmpdir(), "hui-backend-stop-"));
const agentDir = join(dir, "agent");
const workspace = join(dir, "workspace");
await mkdir(agentDir);
await mkdir(workspace);
// The gateway's home, HUI's directory and PI's agent directory: never the operator's own.
process.env["HOME"] = dir;
process.env["XDG_CONFIG_HOME"] = join(dir, "config");
process.env["PI_CODING_AGENT_DIR"] = agentDir;
// No gh: startup would run the operator's in the background, writing into this home while it is removed.
process.env["HUI_GITHUB_CLI"] = join(dir, "no-gh");
for (const name of ["HUI_CONFIG_DIR", "HUI_DURABLE_DIR", "HUI_SESSION_RUNTIME"]) delete process.env[name];

const { middleware } = await import("./hui.ts");
const { startBackend, stopBackend } = await import("./backend.ts");
const { durableHost, DURABLE_DIR } = await import("./runtimes/durable-host.ts");
const { liveSessions } = await import("./sessions/live-sessions.ts");
const { readRegistry } = await import("./sessions/sessions.ts");
const { CONFIG_DIR } = await import("./paths.ts");

/** Resolves once the live session satisfies `ready`; a session that fails instead rejects with its error. */
function sessionWhere(id: string, ready: (snapshot: SessionSnapshot) => boolean): Promise<SessionSnapshot> {
  return new Promise((resolve, reject) => {
    let failure = "The session runtime failed.";
    const check = (): void => {
      const snapshot = liveSessions.snapshot(id);
      if (snapshot.status === "error") { watched.unsubscribe(); reject(new Error(failure)); }
      else if (ready(snapshot)) { watched.unsubscribe(); resolve(snapshot); }
    };
    const watched = liveSessions.watch(id, (message) => {
      if (message.kind === "event" && message.event.type === "error") failure = message.event.message;
      check();
    });
    check();
  });
}

test("a stop with a roster read in flight keeps the store locked-closed and resumes no run", { timeout: 90_000 }, async (t) => {
  const provider = spawn(process.execPath, [fileURLToPath(new URL("../e2e/fixtures/pi-provider-fixture.mjs", import.meta.url))], {
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, HUI_E2E_PROVIDER_PORT: "0", HUI_E2E_WORKSPACE: workspace, HUI_E2E_PROVIDER_LOG: join(dir, "requests.jsonl") },
  });
  const [ready] = await once(provider.stdout!, "data");
  const providerUrl = /http:\/\/127\.0\.0\.1:\d+/u.exec(String(ready))?.[0];
  assert(providerUrl, String(ready));
  await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: { "hui-e2e": {
    baseUrl: providerUrl, api: "anthropic-messages", apiKey: "fixture", models: [{
      id: "fixture", name: "fixture", reasoning: true, input: ["text"], contextWindow: 32000, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }],
  } } }));
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "hui-e2e", defaultModel: "fixture" }));

  await startBackend();
  const server = createServer((request, response) => middleware(request, response, () => { response.writeHead(404).end(); }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const host = durableHost();
  const lock = join(DURABLE_DIR, "harness.lock");
  const startedFile = join(workspace, "held.started");
  const releaseFile = join(workspace, "held.release");
  const originalOpen = host.open;
  t.onTestFinished(async () => {
    host.open = originalOpen;
    await writeFile(releaseFile, "").catch(() => undefined);
    await stopBackend();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const exited = once(provider, "exit");
    provider.kill();
    await exited;
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const uri = (path: string) => `http://127.0.0.1:${address.port}${path}`;
  const post = async (path: string, body: unknown) => {
    const response = await fetch(uri(path), {
      method: "POST", headers: { "x-hui": "1", "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const json = await response.json() as Record<string, unknown>;
    assert.equal(response.status, 200, JSON.stringify(json));
    return json;
  };

  const heldCall = `E2E_CALL:${Buffer.from(JSON.stringify({
    name: "bash",
    input: {
      command: `touch ${JSON.stringify(startedFile)}; while [ ! -f ${JSON.stringify(releaseFile)} ]; do sleep 0.2; done; printf '%s\\n' held`,
      timeout: 120,
    },
  })).toString("base64url")}`;
  const { session } = await post("/__hui/sessions", { cwd: workspace, title: "Stop" }) as { session: { id: string } };
  await sessionWhere(session.id, (snapshot) => snapshot.status === "idle");
  await post(`/__hui/sessions/${session.id}/prompt`, { text: heldCall });
  await waitFor("the Durable run's held bash command to start", () => existsSync(startedFile));
  await waitFor("the interrupted run to be recorded", async () =>
    Boolean((await readRegistry()).find((entry) => entry.id === session.id)?.runStartedAt));
  const record = (await readRegistry()).find((entry) => entry.id === session.id);
  assert.match(record?.piSessionFile ?? "", /^durable:\d+$/u, "the session's registry record names its Durable conversation");
  assert.ok(record?.runStartedAt, "the interrupted run is recorded as unfinished");
  await writeFile(join(CONFIG_DIR, "bots.json"), JSON.stringify({ version: 1, bots: [{
    id: "bot-stop", handle: "stop-bot", name: "Stop Bot", cwd: workspace,
    sessionId: session.id, createdAt: record.createdAt, updatedAt: record.updatedAt,
  }] }));

  // A roster read reaches the store's open: hold it there, then stop the backend while it is in flight.
  let reached!: () => void;
  const reachedGate = new Promise<void>((resolve) => { reached = resolve; });
  let release!: () => void;
  const releaseGate = new Promise<void>((resolve) => { release = resolve; });
  host.open = () => {
    reached();
    return releaseGate.then(() => originalOpen.call(host));
  };
  const botsResponse = fetch(uri("/__hui/bots"), { headers: { "x-hui": "1" } })
    .then(async (response) => ({ status: response.status, json: await response.json() as Record<string, unknown> }));
  await reachedGate;

  await stopBackend();
  assert.equal(existsSync(lock), false, "the stopped backend released the Durable store");
  assert.equal(host.isOpen, false, "the stopped backend closed the Durable host");
  release();
  const answer = await botsResponse;
  assert.equal(answer.status, 200, JSON.stringify(answer.json));
  assert.equal(existsSync(lock), false, "the in-flight roster read did not reopen the stopped store");
  assert.equal(host.isOpen, false, "the in-flight roster read left the host closed, so no interrupted run resumed after the stop");

  host.open = originalOpen;
  await assert.rejects(() => host.open(), /stopped|closing/u);
  assert.equal(existsSync(lock), false, "a refused open leaves the lock absent");
  await startBackend();
  assert.ok(await host.open(), "starting the backend opens the Durable store again");
  assert.equal(host.isOpen, true);
  assert.equal(existsSync(lock), true);

  // A stop that arrives while a start is running wins and leaves the store closed.
  await stopBackend();
  const starting = startBackend();
  const stopping = stopBackend();
  await Promise.allSettled([starting, stopping]);
  assert.equal(host.isOpen, false, "a stop during start leaves the host closed");
  assert.equal(existsSync(lock), false, "a stop during start leaves the lock absent");
  await assert.rejects(() => host.open(), /stopped|closing/u);

  // A start queued behind a stop, with another stop requested after it, settles with the store closed (no deadlock).
  const firstStop = stopBackend();
  const queuedStart = startBackend();
  const nextStop = stopBackend();
  await Promise.allSettled([firstStop, queuedStart, nextStop]);
  assert.equal(host.isOpen, false, "a stop after a queued start wins");
  assert.equal(existsSync(lock), false, "a stop after a queued start leaves the lock absent");
  await assert.rejects(() => host.open(), /stopped|closing/u);
});
