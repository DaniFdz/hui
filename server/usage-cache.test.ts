/**
 * The Usage scan's cache: counters a real Durable store produced, written to a temporary file and read back, so a
 * restart continues from what was already counted, and a file HUI cannot use is only a miss.
 */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test } from "vitest";
import { AssistantEntry, ToolResultEntry, UserEntry } from "@earendil-works/pi-durable";
import type { SessionRecord } from "./sessions/sessions.ts";

const root = await mkdtemp(join(tmpdir(), "hui-usage-cache-"));
const agentDir = join(root, "agent");
process.env["HOME"] = root;
process.env["XDG_CONFIG_HOME"] = join(root, "config");
process.env["PI_CODING_AGENT_DIR"] = agentDir;
await mkdir(agentDir, { recursive: true });
await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: { "hui-e2e": {
  baseUrl: "http://127.0.0.1:9", api: "anthropic-messages", apiKey: "***", models: [{
    id: "fixture", name: "fixture", reasoning: true, input: ["text"], contextWindow: 200_000, maxTokens: 4096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }],
} } }));
await writeFile(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "hui-e2e", defaultModel: "fixture" }));

const { durableContext, durableHost } = await import("./runtimes/durable-host.ts");
const { recordUsage } = await import(new URL("./harness/usage.js", import.meta.resolve("@earendil-works/pi-durable")).href) as {
  recordUsage(tx: unknown, conversationId: unknown, bucket: "models" | "tools", key: string, usage: unknown): Promise<void>;
};
const { scanUsage, sliceUsage, usageQuery } = await import("./usage.ts");
const { createUsageScanCache } = await import("./usage-cache.ts");

const host = durableHost();
host.configureDurableBots(null);
const harness = await host.open();
afterAll(async () => {
  await host.close().catch(() => {});
  await rm(root, { recursive: true, force: true });
});

const STORE = "/stores/durable";
const T1 = Date.UTC(2026, 5, 1, 20, 0);
const T2 = Date.UTC(2026, 5, 2, 10, 0);

function priced(input: number, output: number, totalTokens: number, total: number) {
  return { input, output, cacheRead: 0, cacheWrite: 0, totalTokens, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total } };
}
const assistant = (timestamp: number, usage: unknown, content: unknown[] = []) => ({
  role: "assistant", api: "anthropic-messages", provider: "fixture", model: "model-a", content, stopReason: "stop", usage, timestamp,
});

async function seed(): Promise<SessionRecord[]> {
  const conversation = await harness.commit(async (tx) => {
    const id = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
    await tx.appendEntry(id, { kind: UserEntry.kind, model: [{ role: "user", content: "ship it", timestamp: T1 } as never] });
    await tx.appendEntry(id, { kind: AssistantEntry.kind, model: [assistant(T1, priced(10, 5, 20, 0.5), [
      { type: "text", text: "Opening a pull request." },
      { type: "toolCall", id: "call-pr", name: "bash", arguments: { command: "git push && gh pr create --fill" } },
    ]) as never] });
    await tx.appendEntry(id, { kind: ToolResultEntry.kind, model: [{
      role: "toolResult", toolCallId: "call-pr", toolName: "bash", isError: false, timestamp: T2,
      content: [{ type: "text", text: "Creating pull request\nhttps://github.com/acme/web/pull/12\n" }],
    } as never] });
    await recordUsage(tx, id, "models", "fixture/model-a", priced(10, 5, 20, 0.5));
    await recordUsage(tx, id, "tools", "nested-model", priced(0, 0, 0, 0.25));
    await tx.appendEntry(id, { kind: "hui.pi-entry", data: { customType: "hui.session-cost", data: { usd: 12, source: "Billing", asOf: T2 } } });
    return id;
  }, durableContext);
  return [{ id: "cached", title: "cached", group: "fixture", cwd: "/tmp", tool: "pi", piSessionFile: `durable:${conversation}`, createdAt: new Date(T1).toISOString(), updatedAt: new Date(T2).toISOString() }];
}

const sessions = await seed();
const scan = await scanUsage(sessions, "UTC");
const june = usageQuery(new URLSearchParams({ from: "2026-06-01", to: "2026-06-02", timeZone: "UTC" }));

function cacheAt(file: string, store = STORE) {
  return createUsageScanCache({ file, store });
}

async function persisted(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
}

test("a scan round-trips through the file with what it counted, and never with transcript content", async () => {
  const file = join(root, "round-trip.json");
  await cacheAt(file).write("UTC", { scan, sessions });
  const restored = await cacheAt(file).read("UTC");
  assert.ok(restored);
  assert.deepEqual(restored.scan, scan, "every map and set comes back as the scan held it");
  assert.deepEqual(restored.sessions, sessions, "the registry snapshot it was made from comes back with it");
  assert.ok(scan.marks.size && scan.claimed.size && scan.recordedSpend.size && scan.pullRequests.size && scan.reportedCost.size, "the scan counted something of each kind");
  assert.deepEqual(restored.scan.unplacedSpend, { totalTokens: 0, costUsd: 0.25 }, "spend the store keeps outside the entries is kept");
  const report = sliceUsage(restored.scan, june);
  assert.deepEqual({ ...report, generatedAt: 0 }, { ...sliceUsage(scan, june), generatedAt: 0 }, "the restored scan answers the report the scan itself answers");
  assert.equal(report.sessions[0]?.pullRequests?.[0]?.url, "https://github.com/acme/web/pull/12");
  assert.equal(report.sessions[0]?.tools[0]?.outputChars, "Creating pull request\nhttps://github.com/acme/web/pull/12\n".length);
  assert.doesNotMatch(await readFile(file, "utf8"), /ship it|Opening a pull request/u, "only counters are written, never a prompt or a body");
  assert.equal((await persisted(file))["version"], 1);
});

test("a file of another store, another version or another shape is a miss", async () => {
  const file = join(root, "foreign.json");
  await cacheAt(file).write("UTC", { scan, sessions });
  const held = await persisted(file);

  await writeFile(file, JSON.stringify({ ...held, store: "/stores/elsewhere" }));
  assert.equal(await cacheAt(file).read("UTC"), undefined, "a file for another store is never used");

  await writeFile(file, JSON.stringify({ ...held, version: 2 }));
  assert.equal(await cacheAt(file).read("UTC"), undefined, "a newer cache version is not guessed at");

  await writeFile(file, "{not json");
  assert.equal(await cacheAt(file).read("UTC"), undefined, "a corrupt file is a miss, not a failure");

  await writeFile(file, JSON.stringify(held));
  assert.ok(await cacheAt(file).read("UTC"), "the same file is used again once it reads");
});

test("two time zones are kept and the oldest of a third is evicted", async () => {
  const file = join(root, "zones.json");
  const cache = cacheAt(file);
  await cache.write("UTC", { scan, sessions });
  await cache.write("Asia/Kolkata", { scan, sessions });
  await cache.write("Europe/Madrid", { scan, sessions });
  assert.equal(await cache.read("UTC"), undefined, "the first zone written is the one evicted");
  assert.ok(await cache.read("Asia/Kolkata"));
  assert.ok(await cache.read("Europe/Madrid"));
  assert.deepEqual(Object.keys((await persisted(file))["zones"] as object), ["Asia/Kolkata", "Europe/Madrid"]);
});

test("two writes at once keep both zones, and a reading the snapshot no longer holds is dropped", async () => {
  const file = join(root, "concurrent.json");
  const cache = cacheAt(file);
  await Promise.all([cache.write("UTC", { scan, sessions }), cache.write("Asia/Kolkata", { scan, sessions })]);
  assert.ok(await cache.read("UTC"), "the second write kept the first zone");
  assert.ok(await cache.read("Asia/Kolkata"));

  await cache.write("UTC", { scan, sessions: [] });
  const restored = await cacheAt(file).read("UTC");
  assert.ok(restored);
  assert.equal(restored.scan.sessions.size, 0, "a reading for a session the snapshot does not hold is not reported");
  assert.ok(restored.scan.marks.size, "the entries it counted are still marked, so nothing is counted twice");
});
