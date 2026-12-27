import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, test } from "vitest";
import { botKickoffName, type BotCatalog, type BotMemoryStatus, type BotQuestion, type BotsUpdate, type BotView } from "../bots-format.ts";
import type { BotIO } from "../../cli/gateway-client.ts";
import type { RouteRequest } from "../http/route.ts";
import type { TranscriptEntry } from "../runtimes/types.ts";
import { completeLines } from "../test-support/json-lines.ts";
import { expectSchema } from "../test-support/api-schema.ts";
import { BotCatalog as BotCatalogSchema, BotInput, BotOwnSkill, BotResponse, BotsResponse, BotsStreamFrame } from "../api/bots.ts";

// One isolated gateway: its home, HUI's directory, PI's agent directory and a deterministic provider, all temporary.
const dir = await mkdtemp(join(tmpdir(), "hui-bot-routes-"));
const agentDir = join(dir, "agent");
const workspace = join(dir, "workspace");
await mkdir(agentDir);
await mkdir(workspace);
process.env["HOME"] = dir;
process.env["XDG_CONFIG_HOME"] = join(dir, "config");
process.env["PI_CODING_AGENT_DIR"] = agentDir;
// No gh: startup would run the operator's in the background, writing into this home while afterAll() removes it.
process.env["HUI_GITHUB_CLI"] = join(dir, "no-gh");
const log = join(dir, "requests.jsonl");
const provider = spawn(process.execPath, [fileURLToPath(new URL("../../e2e/fixtures/pi-provider-fixture.mjs", import.meta.url))], {
  stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, HUI_E2E_PROVIDER_PORT: "0", HUI_E2E_WORKSPACE: workspace, HUI_E2E_PROVIDER_LOG: log },
});
const [ready] = await once(provider.stdout!, "data");
const providerUrl = String(ready).match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
assert(providerUrl, String(ready));
await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: { "hui-e2e": {
  baseUrl: providerUrl, api: "anthropic-messages", apiKey: "fixture-key", models: ["fixture", "other"].map((id) => ({
    id, name: id, reasoning: true, input: ["text"], contextWindow: 200_000, maxTokens: 4096,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  })),
} } }));
await writeFile(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "hui-e2e", defaultModel: "fixture", defaultThinkingLevel: "low" }));
await mkdir(join(dir, "config", "hui"), { recursive: true });

const { middleware } = await import("../hui.ts");
const { startBackend, stopBackend } = await import("../backend.ts");
const { liveSessions } = await import("../sessions/live-sessions.ts");
const { readRegistry } = await import("../sessions/sessions.ts");
const { durableHost } = await import("../runtimes/durable-host.ts");
const { optChatBotMemory } = await import("../bots/memory.ts");
const { botChat } = await import("../../cli/bots.ts");
const { HUI_SETTINGS_FILE, DEFAULT_SETTINGS } = await import("../hui-settings.ts");
const { createStaffRoutes } = await import("./staff.ts");
const { GROUP_PROJECT_MISSING } = await import("../sessions/group-session-defaults.ts");
const { BotDoc } = await import("../bots/durable.ts");
const { OptChatDoc } = await import("../runtimes/durable-optchat.ts");
const { durableContext } = await import("../runtimes/durable-host.ts");
let origin = "";
const server = createServer((request, response) => middleware(request, response, () => { response.writeHead(404).end(); }));

beforeAll(async () => {
  await startBackend();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  origin = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await stopBackend();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const exit = once(provider, "exit");
  provider.kill();
  await exit;
  await rm(dir, { recursive: true, force: true });
});

async function call(path: string, method = "GET", body?: unknown, guard = true): Promise<{ status: number; body: Record<string, unknown>; text: string; type: string; headers: Headers }> {
  const response = await fetch(origin + path, {
    method,
    headers: { ...(guard ? { "x-hui": "1" } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  try { parsed = JSON.parse(text) as Record<string, unknown>; } catch { /* html */ }
  return { status: response.status, body: parsed, text, type: response.headers.get("content-type") ?? "", headers: response.headers };
}

const botOf = (reply: { body: Record<string, unknown> }) => reply.body["bot"] as BotView;
const EMPTY_MEMORY = { messages: 0, built: 0, pending: 0, viewBytes: 0, viewLines: 0, usage: { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } };

/** A chief request routed straight to its module, for the cases the running gateway's own service cannot make here. */
const staffRequest = (body: unknown): RouteRequest => ({
  method: "POST",
  path: "/__hui/staff/chiefs",
  query: new URLSearchParams(),
  headers: {},
  json: async () => body,
  bytes: async () => Buffer.alloc(0),
  stream: async function* () {},
  signal: new AbortController().signal,
});

/** Resolves with a bot's memory status once `done` holds, as OptChat reports each change. */
async function memoryWhere(sessionId: string, done: (status: BotMemoryStatus) => boolean): Promise<BotMemoryStatus> {
  const reference = (await readRegistry()).find((record) => record.id === sessionId)?.piSessionFile;
  assert(reference, `no conversation for ${sessionId}`);
  return new Promise((resolve) => {
    let off = (): void => {};
    off = optChatBotMemory(durableHost()).subscribe(reference, (status) => {
      if (!done(status)) return;
      off();
      resolve(status);
    });
  });
}

/** Resolves once a session is idle with a transcript `predicate` accepts. */
function settledWith(id: string, predicate: (entries: TranscriptEntry[]) => boolean): Promise<TranscriptEntry[]> {
  return new Promise((resolve) => {
    let done = false;
    const check = () => {
      if (done || liveSessions.status(id) !== "idle" || !predicate(liveSessions.transcript(id))) return;
      done = true;
      watched.unsubscribe();
      resolve(liveSessions.transcript(id));
    };
    const watched = liveSessions.watch(id, check);
    check();
  });
}

/** Every request the provider received, compactor calls included. */
async function providerRequests(): Promise<Array<{ model?: string; system?: unknown; messages?: unknown }>> {
  return completeLines(await readFile(log, "utf8")).map((line) => JSON.parse(line) as { model?: string; system?: unknown; messages?: unknown });
}

const says = (role: "user" | "assistant", text: string) => (entries: TranscriptEntry[]) =>
  entries.some((entry) => entry.kind === "message" && entry.role === role && entry.text.includes(text));

test("bots are created, read, edited, archived and restored through the guarded routes", { timeout: 120_000 }, async () => {
  assert.equal((await call("/__hui/bots", "GET", undefined, false)).status, 403, "the local-client guard applies");
  assert.deepEqual(((await call("/__hui/bots")).body["bots"] as BotView[]).filter((bot) => bot.handle !== "chief-of-staff"), [], "only the seeded Chief of Staff");
  for (const [body, pattern] of [
    [{ name: "Ada", nickname: "x" }, /Unknown bot field: nickname/u],
    [{ name: "Ada", model: "hui-e2e/missing" }, /Unknown model: hui-e2e\/missing/u],
    [{ name: "Ada", cwd: join(dir, "missing") }, /No such directory/u],
    [{ name: "Ada", worker: "nowhere" }, /No worker named nowhere/u],
    [{ name: "Ada", instructions: "You are Ada." }, /no instructions any more: a bot's persona is its SOUL\.md/u],
    [{ name: "Ada", soul: "s".repeat(20_001) }, /SOUL\.md must be at most 20000 characters/u],
  ] as const) {
    const refused = await call("/__hui/bots", "POST", body);
    assert.equal(refused.status, 400, JSON.stringify(body));
    assert.match(String(refused.body["error"]), pattern);
  }
  assert.deepEqual(((await call("/__hui/bots")).body["bots"] as BotView[]).filter((bot: BotView) => bot.handle !== "chief-of-staff"), [], "a refused create leaves nothing (the seeded Chief of Staff aside)");

  // These bots get a soul at creation, so no first-conversation turn runs beside the turns these tests start.
  const created = await call("/__hui/bots", "POST", { name: "Ada", title: "Researcher", soul: "# Who I am\nYou are Ada." });
  assert.equal(created.status, 201);
  expectSchema(BotResponse, created.body);
  const ada = botOf(created);
  assert.equal(ada.handle, "ada");
  assert.equal(ada.cwd, join(dir, "config", "hui", "bots", ada.id));
  assert.equal(ada.soul, true);
  assert.equal(await readFile(join(ada.cwd, "SOUL.md"), "utf8"), "# Who I am\nYou are Ada.\n");
  assert.equal(ada.routines, 0);
  assert.deepEqual(ada.memory, EMPTY_MEMORY, "its chat has OptChat memory from the start");
  assert.equal(botOf(await call("/__hui/bots", "POST", { name: "Bob", avatar: { emoji: "🐻" }, soul: "You are Bob." })).handle, "bob");
  const listed = (await call("/__hui/bots")).body;
  expectSchema(BotsResponse, listed);
  assert.deepEqual(listed.bots.filter((bot: BotView) => bot.handle !== "chief-of-staff").map((bot) => bot.handle), ["ada", "bob"]);
  assert.equal(botOf(await call(`/__hui/bots/${ada.id}`)).handle, "ada");
  assert.equal(botOf(await call("/__hui/bots/bob")).avatar?.emoji, "🐻", "a handle addresses a bot too");
  assert.equal((await call("/__hui/bots/nobody")).status, 404);
  assert.equal((await call("/__hui/bots/ada", "PUT", {})).status, 405);
  assert.equal((await call("/__hui/bots/ada/restore", "GET")).status, 405);

  // The chat is an ordinary Durable session that names its bot.
  const sessions = (await call("/__hui/sessions")).body["groups"] as Array<{ sessions: Array<{ id: string; tool: string; title: string; bot?: unknown }> }>;
  const chat = sessions.flatMap((group) => group.sessions).find((session) => session.id === ada.sessionId);
  assert.deepEqual([chat?.tool, chat?.title, chat?.bot], ["durable", "Ada", { id: ada.id, handle: "ada", name: "Ada" }]);

  assert.equal(botOf(await call("/__hui/bots/ada", "PATCH", { title: "Lead" })).title, "Lead");
  assert.equal((await call("/__hui/bots/ada", "PATCH", {})).status, 400);
  const moved = await call("/__hui/bots/ada", "PATCH", { worker: "devbox" });
  assert.deepEqual([moved.status, moved.body["error"]], [400, "A bot stays on the machine it was created on."]);
  assert.equal(botOf(await call("/__hui/bots/ada")).worker, undefined, "a bot made here runs here");
  // The look: a face's shape and color beside the emoji; "" clears one key (emoji: "" switches to the face), null all.
  assert.deepEqual(botOf(await call("/__hui/bots/bob", "PATCH", { avatar: { shape: "heart", color: "#2FC49A" } })).avatar, { emoji: "🐻", color: "#2fc49a", shape: "heart" });
  assert.deepEqual(botOf(await call("/__hui/bots/bob", "PATCH", { avatar: { emoji: "" } })).avatar, { color: "#2fc49a", shape: "heart" });
  assert.deepEqual(botOf(await call("/__hui/bots/bob")).avatar, { color: "#2fc49a", shape: "heart" }, "kept in bots.json");
  assert.deepEqual(botOf(await call("/__hui/bots/bob", "PATCH", { avatar: { shape: "" } })).avatar, { color: "#2fc49a" });
  assert.deepEqual(botOf(await call("/__hui/bots/bob", "PATCH", { avatar: { shape: "ghost", ears: "horns" } })).avatar, { color: "#2fc49a", shape: "ghost", ears: "horns" });
  assert.deepEqual(botOf(await call("/__hui/bots/bob")).avatar, { color: "#2fc49a", shape: "ghost", ears: "horns" }, "ears kept in bots.json");
  const shapeRefused = await call("/__hui/bots/bob", "PATCH", { avatar: { shape: "dragon" } });
  assert.equal(shapeRefused.status, 400);
  assert.match(String(shapeRefused.body["error"]), /Avatar shape must be one of: blob, round, triangle, heart, cookie, star/u);
  assert.equal(botOf(await call("/__hui/bots/bob", "PATCH", { avatar: null })).avatar, undefined);
  assert.equal((await call("/__hui/bots/ada", "PATCH", { handle: "bob" })).status, 409);

  // An empty memory: nothing to zoom into yet; the routes validate their input first.
  assert.deepEqual((await call("/__hui/bots/ada/memory")).body, { status: EMPTY_MEMORY, view: "<chat>\n\n</chat>" });
  assert.deepEqual((await call("/__hui/bots/ada/memory/zoom?id=0&n=1")).body, { text: "No line 0+1." });
  assert.equal((await call("/__hui/bots/ada/memory/zoom?id=x&n=1")).status, 400);
  assert.equal((await call("/__hui/bots/nobody/memory")).status, 404);
  assert.equal((await call("/__hui/bots/ada/memory", "POST", {})).status, 405);

  // A forever chat refuses what would shorten, fork or delete it. A clear and a rewind are allowed: they keep the
  // bot's memory to the kept branch, so they reach their handlers rather than the forever-chat refusal.
  for (const [path, method, body] of [["compact", "POST", {}], ["fork", "POST", { entryId: "1" }]] as const) {
    const refused = await call(`/__hui/sessions/${ada.sessionId}/${path}`, method, body);
    assert.equal(refused.status, 409, path);
    assert.match(String(refused.body["error"]), /@ada's forever chat/u);
  }
  const cleared = await call(`/__hui/sessions/${ada.sessionId}/clear`, "POST", {});
  assert.equal(cleared.status, 200, "a bot's chat clears");
  // An unknown rewind point is an ordinary 400 for the rewind handler, not the forever-chat refusal.
  const rewound = await call(`/__hui/sessions/${ada.sessionId}/rewind`, "POST", { entryId: "missing" });
  assert.equal(rewound.status, 400);
  assert.doesNotMatch(String(rewound.body["error"]), /forever chat/u);
  const deleted = await call(`/__hui/sessions/${ada.sessionId}`, "DELETE");
  assert.equal(deleted.status, 409);
  assert.match(String(deleted.body["error"]), /archive the bot instead/u);
  const botsFile = join(dir, "config", "hui", "bots.json");
  const registry = await readFile(botsFile, "utf8");
  await writeFile(botsFile, "not json");
  try {
    const unread = await call(`/__hui/sessions/${ada.sessionId}`, "DELETE");
    assert.equal(unread.status, 409, "an unreadable bot registry refuses rather than orphan the bot");
    assert.match(String(unread.body["error"]), /a bot's forever chat/u);
  } finally {
    await writeFile(botsFile, registry);
  }

  const archived = await call("/__hui/bots/bob", "DELETE");
  assert.equal(archived.status, 200);
  assert.equal(botOf(archived).archived, true);
  assert.deepEqual(((await call("/__hui/bots")).body["bots"] as BotView[]).filter((bot: BotView) => bot.handle !== "chief-of-staff").map((bot) => bot.handle), ["ada"]);
  assert.deepEqual(((await call("/__hui/bots?archived=1")).body["bots"] as BotView[]).filter((bot: BotView) => bot.handle !== "chief-of-staff").map((bot) => bot.handle), ["bob"]);
  assert.equal((await call("/__hui/bots/bob/messages", "POST", { text: "hello?" })).status, 409);
  assert.equal(botOf(await call("/__hui/bots/bob/restore", "POST", {})).archived, undefined);
});

test("a bot's home files are read by name, and only the operator's BOOTSTRAP.md can be replaced through the API", async () => {
  const created = botOf(await call("/__hui/bots", "POST", {
    name: "Files", soul: "# Who I am\nFiles.", user: "Prefers brief answers.", memory: "# MEMORY.md\n\n## Projects\n\nHUI.", bootstrap: "Ask what they need.",
  }));
  assert.deepEqual((await call(`/__hui/bots/${created.id}/files/user`)).body, { file: "user", text: "Prefers brief answers." });
  assert.deepEqual((await call(`/__hui/bots/${created.id}/files/memory`)).body, { file: "memory", text: "# MEMORY.md\n\n## Projects\n\nHUI." });
  assert.deepEqual((await call(`/__hui/bots/${created.id}/files/soul`)).body, { file: "soul", text: "# Who I am\nFiles." });
  assert.deepEqual((await call(`/__hui/bots/${created.id}/files/bootstrap`)).body, { file: "bootstrap", text: "Ask what they need." });
  // Only the operator's onboarding may be replaced here; the bot writes USER.md and MEMORY.md itself.
  assert.deepEqual((await call(`/__hui/bots/${created.id}/files/bootstrap`, "PUT", { text: "  Greet them.  " })).body, { file: "bootstrap", text: "Greet them." });
  assert.equal((await call(`/__hui/bots/${created.id}/files/bootstrap`, "PUT", { text: "" })).body["text"], null);
  for (const [file, body, pattern] of [
    ["user", { text: "x" }, /USER\.md and MEMORY\.md are the bot's/u],
    ["memory", { text: "x" }, /USER\.md and MEMORY\.md are the bot's/u],
    ["bootstrap", { text: "x", extra: true }, /Unknown bootstrap field: extra/u],
  ] as const) {
    const refused = await call(`/__hui/bots/${created.id}/files/${file}`, "PUT", body);
    assert.equal(refused.status, 400, file);
    assert.match(String(refused.body["error"]), pattern);
  }
  assert.equal((await call(`/__hui/bots/${created.id}/files/nope`)).status, 404, "a file that is no bot file is no route");
  assert.equal((await call(`/__hui/bots/${created.id}/files/bootstrap`, "POST", {})).status, 405);
  await call(`/__hui/bots/${created.id}`, "DELETE", undefined);
  await call(`/__hui/bots/${created.id}?permanent=1`, "DELETE");
});

test("messages reach the chat, a wait returns the reply, and message_bot crosses to another bot", { timeout: 120_000 }, async () => {
  const bots = (await call("/__hui/bots")).body["bots"] as BotView[];
  const ada = bots.find((bot) => bot.handle === "ada")!;
  const bob = bots.find((bot) => bot.handle === "bob")!;
  for (const [body, pattern] of [
    [{}, /A message is required/u],
    [{ text: "/clear" }, /\/clear is a HUI command/u],
    [{ text: "hi", timeoutSeconds: 5 }, /timeoutSeconds needs wait/u],
    [{ text: "hi", wait: "yes" }, /wait must be a boolean/u],
    [{ text: "hi", tone: "warm" }, /Unknown message field/u],
  ] as const) {
    const refused = await call("/__hui/bots/ada/messages", "POST", body);
    assert.equal(refused.status, 400, JSON.stringify(body));
    assert.match(String(refused.body["error"]), pattern);
  }
  const answered = await call("/__hui/bots/ada/messages", "POST", { text: "hello there", wait: true, timeoutSeconds: 60 });
  assert.equal(answered.status, 200);
  assert.deepEqual(answered.body, { status: "answered", reply: "Fixture response." });

  const relayed = await call("/__hui/bots/ada/messages", "POST", { text: "E2E_MESSAGE_BOT say hello to bob", wait: true, timeoutSeconds: 60 });
  assert.deepEqual(relayed.body, { status: "answered", reply: "message_bot answered: Queued for @bob." });
  await settledWith(bob.sessionId, (entries) => says("user", "[from @ada] hello from the fixture")(entries) && says("assistant", "Fixture response.")(entries));

  const sent = await call("/__hui/bots/ada/messages", "POST", { text: "no need to wait" });
  assert.equal(sent.status, 202);
  assert.deepEqual(sent.body, { status: "sent" });
  await settledWith(ada.sessionId, says("user", "no need to wait"));
  assert.equal(botOf(await call("/__hui/bots/ada/stop", "POST", {})).status, "idle", "stopping an idle bot changes nothing");
  const view = botOf(await call("/__hui/bots/ada"));
  assert.equal(view.lastMessage?.role, "assistant");
  assert.equal(view.lastMessage?.text, "Fixture response.");
});

test("a bot's memory is OptChat's: built summaries, the view, zoom down to a whole message, and its page", { timeout: 120_000 }, async () => {
  const mem = botOf(await call("/__hui/bots", "POST", { name: "Mem", soul: "You are Mem." }));
  // Over 512 bytes, so the compactor writes its line; the reply and the second message fit as they are.
  const long = `OPT_MEM <b>keep</b> ${"the blue door opens at nine ".repeat(20).trim()}`;
  for (const text of [long, "second message"]) {
    assert.deepEqual((await call(`/__hui/bots/${mem.handle}/messages`, "POST", { text, wait: true, timeoutSeconds: 60 })).body, { status: "answered", reply: "Fixture response." });
  }
  // The log catches up and the compactor finishes beside the chat: wait until OptChat reports it.
  await memoryWhere(mem.sessionId, (status) => status.messages === 4 && status.pending === 0);
  const lines = ["user: FIXTURE_MEMORY OPT_MEM", "talk: Fixture response.", "user: second message", "talk: Fixture response."];
  const memory = await call(`/__hui/bots/${mem.handle}/memory`);
  assert.equal(memory.status, 200);
  assert.deepEqual(memory.body, {
    status: { messages: 4, built: 7, pending: 0, viewBytes: Buffer.byteLength(lines.join("")), viewLines: 4, usage: { calls: 1, input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0 } },
    view: `<chat>\n${lines.map((line, index) => `${index}+1|${line}`).join("\n")}\n</chat>`,
  }, "the long message is a summary line written by one compactor call; the rest are their own lines");
  assert.deepEqual(botOf(await call(`/__hui/bots/${mem.handle}`)).memory, memory.body["status"], "the bot's view carries the same status");

  // From the top of the tree down to the original message.
  assert.deepEqual((await call(`/__hui/bots/${mem.handle}/memory/zoom?id=0&n=4`)).body, { text: `0+2|${lines[0]} ${lines[1]}\n2+2|${lines[2]} ${lines[3]}` });
  assert.deepEqual((await call(`/__hui/bots/${mem.handle}/memory/zoom?id=0&n=2`)).body, { text: `0+1|${lines[0]}\n1+1|${lines[1]}` });
  assert.deepEqual((await call(`/__hui/bots/${mem.handle}/memory/zoom?id=0&n=1`)).body, { text: `0+0|user: ${long}` }, "the whole message, word for word");
  assert.deepEqual((await call(`/__hui/bots/${mem.handle}/memory/zoom?id=8&n=1`)).body, { text: "No line 8+1." });

  // The browse page: the view, every message and each level, escaped, under a policy that runs and frames nothing.
  const page = await call(`/__hui/bots/${mem.handle}/memory/html`);
  assert.equal(page.status, 200);
  assert.equal(page.type, "text/html; charset=utf-8");
  assert.match(page.text, /<title>OptChat memory of Mem<\/title>/u);
  assert.match(page.text, /<h2>View · 4 lines<\/h2>[\s\S]*<h2>ROOT · 4 messages<\/h2>[\s\S]*<h2>Level 2 · 1 nodes<\/h2>/u);
  assert.match(page.text, /&lt;b&gt;keep&lt;\/b&gt; the blue door/u);
  assert.doesNotMatch(page.text, /<b>keep<\/b>/u, "chat text never becomes markup");
  assert.deepEqual(Object.fromEntries(["content-security-policy", "x-content-type-options", "cache-control", "cross-origin-resource-policy"].map((name) => [name, page.headers.get(name)])), {
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
    "cross-origin-resource-policy": "same-origin",
  });
});

test("a bot's memory page opens from a same-origin link, which cannot send x-hui; everything cross-site is refused", { timeout: 60_000 }, async () => {
  const load = (path: string, headers: Record<string, string>, method = "GET") => fetch(origin + path, { method, headers });
  const linked = await load("/__hui/bots/mem/memory/html", { "sec-fetch-site": "same-origin", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" });
  assert.equal(linked.status, 200, "a link on HUI's own page");
  assert.match(await linked.text(), /<title>OptChat memory of Mem<\/title>/u);
  assert.match(linked.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/u);
  for (const site of ["cross-site", "same-site", "none"]) {
    const refused = await load("/__hui/bots/mem/memory/html", { "sec-fetch-site": site });
    assert.equal(refused.status, 403, site);
    assert.deepEqual(await refused.json(), { error: "missing x-hui header" });
  }
  assert.equal((await load("/__hui/bots/mem/memory/html", {})).status, 403, "no browser attestation at all");
  assert.equal((await load("/__hui/bots/mem/memory/html", { "sec-fetch-site": "same-origin" }, "POST")).status, 405, "the page is read-only");
  assert.equal((await load("/__hui/bots/nobody/memory/html", { "sec-fetch-site": "same-origin" })).status, 404);
  // Only the page: every other bot route still needs x-hui.
  for (const path of ["/__hui/bots/mem/memory", "/__hui/bots/mem/memory/zoom?id=0&n=1", "/__hui/bots/mem", "/__hui/bots"]) {
    assert.equal((await load(path, { "sec-fetch-site": "same-origin" })).status, 403, path);
  }
});

test("clearing a bot's model and thinking puts its live chat back on the gateway defaults, as a new chat", { timeout: 120_000 }, async () => {
  const chosen = botOf(await call("/__hui/bots/mem", "PATCH", { model: "hui-e2e/other", thinking: "high" }));
  assert.deepEqual([chosen.model, chosen.thinking], ["hui-e2e/other", "high"]);
  assert.deepEqual([liveSessions.snapshot(chosen.sessionId).model?.id, liveSessions.currentThinking(chosen.sessionId)], ["other", "high"]);

  const cleared = await call("/__hui/bots/mem", "PATCH", { model: "", thinking: "" });
  assert.equal(cleared.status, 200);
  assert.deepEqual([botOf(cleared).model, botOf(cleared).thinking], [undefined, undefined], "no choice of its own: the default");
  assert.deepEqual([liveSessions.snapshot(chosen.sessionId).model?.id, liveSessions.currentThinking(chosen.sessionId)], ["fixture", "low"], "PI's default model and level");
  const record = (await readRegistry()).find((each) => each.id === chosen.sessionId);
  assert.deepEqual([record?.model, record?.thinking], [undefined, undefined], "its chat's record keeps no choice either");
  assert.deepEqual((await call("/__hui/bots/mem/messages", "POST", { text: "OPT_RESET after clearing", wait: true, timeoutSeconds: 60 })).body, { status: "answered", reply: "Fixture response." });
  const turn = (await providerRequests()).findLast((request) => JSON.stringify(request.messages).includes("OPT_RESET after clearing") && !JSON.stringify(request.system).includes("You write the memory of"));
  assert.equal(turn?.model, "fixture", "its next turn asks the default model");

  for (const [body, pattern] of [[{ model: "gpt" }, /provider\/id/u], [{ model: "hui-e2e/missing" }, /Unknown model/u], [{ thinking: "loud" }, /Thinking level/u]] as const) {
    const refused = await call("/__hui/bots/mem", "PATCH", body);
    assert.equal(refused.status, 400, JSON.stringify(body));
    assert.match(String(refused.body["error"]), pattern);
  }
});

test("a routine runs marked as one, and archiving the bot disables it", { timeout: 120_000 }, async () => {
  const ada = botOf(await call("/__hui/bots/ada"));
  const created = await call("/__hui/automation/tasks", "POST", {
    name: "Morning", sessionId: ada.sessionId, prompt: "status report", schedule: { kind: "every", everyMs: 3_600_000 },
  });
  assert.equal(created.status, 201);
  const task = created.body["task"] as { id: string };
  assert.equal(botOf(await call("/__hui/bots/ada")).routines, 1);
  assert.equal((await call(`/__hui/automation/tasks/${task.id}/run`, "POST", {})).status, 202);
  await settledWith(ada.sessionId, (entries) => {
    const index = entries.findIndex((entry) => entry.kind === "message" && entry.role === "user" && entry.text === "[routine: Morning] status report");
    return index >= 0 && entries.slice(index + 1).some((entry) => entry.kind === "message" && entry.role === "assistant");
  });

  assert.equal(botOf(await call("/__hui/bots/ada", "DELETE")).archived, true);
  const tasks = (await call("/__hui/automation")).body["tasks"] as Array<{ id: string; enabled: boolean }>;
  assert.equal(tasks.find((each) => each.id === task.id)?.enabled, false);
  assert.equal(botOf(await call("/__hui/bots/ada/restore", "POST", {})).routines, 1);
  assert.equal(((await call("/__hui/automation")).body["tasks"] as Array<{ id: string; enabled: boolean }>).find((each) => each.id === task.id)?.enabled, false, "restoring leaves it off");
});

/** A scripted terminal for `hui bot chat`: lines the test types, and everything written. */
function terminal() {
  let out = "";
  const watchers = new Set<() => void>();
  const queued: string[] = [];
  let ended = false;
  let wake: (() => void) | undefined;
  const written = (text: string) => {
    out += text;
    for (const watcher of [...watchers]) watcher();
  };
  const io: BotIO = {
    out: written,
    err: written,
    readStdin: async () => "",
    lines: () => ({
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          while (!queued.length && !ended) await new Promise<void>((resolve) => { wake = resolve; });
          return queued.length ? { done: false, value: queued.shift()! } : { done: true, value: undefined };
        },
        return: async () => { ended = true; wake?.(); return { done: true, value: undefined }; },
      }),
    }),
    onInterrupt: () => () => {},
    interactive: false,
    ask: async () => "",
    cwd: dir,
    timezone: "UTC",
  };
  return {
    io,
    get out() { return out; },
    type: (line: string) => { queued.push(line); wake?.(); },
    end: () => { ended = true; wake?.(); },
    /** Resolves once what was written matches. */
    until: (pattern: RegExp) => new Promise<void>((resolve) => {
      const check = () => {
        if (!pattern.test(out)) return;
        watchers.delete(check);
        resolve();
      };
      watchers.add(check);
      check();
    }),
  };
}

test("the bot list streams: the whole list first, then the bots that changed", { timeout: 60_000 }, async () => {
  const stop = new AbortController();
  const response = await fetch(`${origin}/__hui/bots/events`, { headers: { "x-hui": "1" }, signal: stop.signal });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/u);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const next = async (): Promise<BotsUpdate> => {
    for (;;) {
      const end = buffer.indexOf("\n\n");
      if (end >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (frame.startsWith("event: bots")) {
          const data: unknown = JSON.parse(frame.slice(frame.indexOf("data: ") + 6));
          const message = { event: "bots", data };
          expectSchema(BotsStreamFrame, message);
          return message.data;
        }
        continue;
      }
      const { value, done } = await reader.read();
      assert.equal(done, false);
      buffer += decoder.decode(value, { stream: true });
    }
  };
  const first = await next();
  const listed = ((await call("/__hui/bots")).body["bots"] as BotView[]).map((bot) => bot.handle).toSorted();
  assert.ok(["ada", "bob", "mem"].every((handle) => listed.includes(handle)));
  assert.deepEqual(first.upserts.map((bot) => bot.handle).toSorted(), listed);
  assert.deepEqual(first.ids?.length, listed.length);
  const views = new Map(first.upserts.map((bot) => [bot.id, JSON.stringify(bot)]));
  await call("/__hui/bots/bob", "PATCH", { title: "Helper" });
  // Other bots may change meanwhile (the last test's chat settling, its memory building): each frame carries only
  // bots whose view changed, until the one with bob's new title.
  let changed: BotsUpdate;
  do {
    changed = await next();
    assert.equal(changed.ids, undefined, "membership did not change");
    assert.ok(changed.revision > first.revision);
    for (const bot of changed.upserts) {
      assert.notEqual(JSON.stringify(bot), views.get(bot.id), `@${bot.handle} is sent only when its view changed`);
      views.set(bot.id, JSON.stringify(bot));
    }
  } while (!changed.upserts.some((bot) => bot.handle === "bob" && bot.title === "Helper"));
  stop.abort();
  await reader.cancel().catch(() => {});
});

test("a bot's voice is its language and call voice, and VoiceStudio's routes and voice fields are gone", { timeout: 60_000 }, async () => {
  const created = await call("/__hui/bots", "POST", { name: "Vox", voice: { language: "ES", live: "Sol" } });
  assert.equal(created.status, 201);
  assert.deepEqual(botOf(created).voice, { language: "es", live: "sol" });
  for (const voice of [{ profile: "vp-aria" }, { speed: 1.25 }]) {
    const refused = await call("/__hui/bots", "POST", { name: "Vox 2", voice });
    assert.equal(refused.status, 400, JSON.stringify(voice));
    assert.match(String(refused.body["error"]), /^Unknown voice field: (?:profile|speed)\.$/u);
    assert.equal((await call("/__hui/bots/vox", "PATCH", { voice })).status, 400, JSON.stringify(voice));
  }
  assert.deepEqual(botOf(await call("/__hui/bots/vox", "PATCH", { voice: { language: "" } })).voice, { live: "sol" }, "back to Auto");
  assert.deepEqual(botOf(await call("/__hui/bots/vox")).voice, { live: "sol" }, "stored, not just echoed");
  assert.equal(botOf(await call("/__hui/bots/vox", "PATCH", { voice: null })).voice, undefined);
  // The VoiceStudio connection, its voices, speech and transcription: no routes answer for them. Voice mode's own
  // /__hui/voice answers GET only; its old VoiceStudio methods are refused.
  for (const [path, method, expected] of [
    ["/__hui/voice", "GET", 200], ["/__hui/voice", "PUT", 405], ["/__hui/voice", "DELETE", 405], ["/__hui/voices", "GET", 404],
    ["/__hui/voice/voices", "GET", 404], ["/__hui/voice/speech", "POST", 404], ["/__hui/voice/transcriptions", "POST", 404],
  ] as const) {
    assert.equal((await call(path, method, method === "PUT" || method === "POST" ? { url: "http://127.0.0.1:9", text: "hi" } : undefined)).status, expected, `${method} ${path}`);
  }
});

// Last: hui bot chat also follows the bot list, whose cached frame would otherwise lead the stream test.
test("hui bot chat shows what the bot gets from elsewhere before its reply, and never repeats what was typed in it", { timeout: 120_000 }, async () => {
  const bob = botOf(await call("/__hui/bots/bob"));
  const term = terminal();
  const chat = botChat(origin, bob, term.io);
  await term.until(/^Chatting with @bob \(Bob\)\. .*\n@bob: Fixture response\.\n$/u);
  // A typed line goes out once the live stream is attached, so its reply also proves the stream is.
  term.type("hello from the terminal");
  await term.until(/\n@bob: Fixture response\.\n@bob: Fixture response\.\n$/u);

  // A message from another client (the Bots tab, hui bot send), then a routine: each shown as a user line first.
  assert.deepEqual((await call("/__hui/bots/bob/messages", "POST", { text: "sent from elsewhere", wait: true, timeoutSeconds: 60 })).body, { status: "answered", reply: "Fixture response." });
  await term.until(/\n> sent from elsewhere\n@bob: Fixture response\.\n$/u);
  const created = await call("/__hui/automation/tasks", "POST", { name: "Ping", sessionId: bob.sessionId, prompt: "ping", schedule: { kind: "every", everyMs: 3_600_000 } });
  const task = created.body["task"] as { id: string };
  assert.equal((await call(`/__hui/automation/tasks/${task.id}/run`, "POST", {})).status, 202);
  await term.until(/\n> \[routine: Ping\] ping\n@bob: Fixture response\.\n$/u);
  term.end();
  assert.equal(await chat, 0);
  assert.doesNotMatch(term.out, /> hello from the terminal/u, "a line typed here is on screen already");
  await settledWith(bob.sessionId, says("user", "[routine: Ping] ping"));
});


test("settings.json saved while HUI had VoiceStudio loads, and the next save leaves its fields out", { timeout: 30_000 }, async () => {
  const before = await readFile(HUI_SETTINGS_FILE, "utf8").catch(() => undefined);
  await mkdir(dirname(HUI_SETTINGS_FILE), { recursive: true });
  await writeFile(HUI_SETTINGS_FILE, JSON.stringify({ profileName: "Dani", voice: { sendNotesImmediately: true }, calls: { engine: "voicestudio", voice: "sol" } }));
  try {
    const loaded = await call("/__hui/settings");
    assert.equal(loaded.status, 200);
    assert.deepEqual(loaded.body["voice"], { voice: "", language: "", speed: 1.05, pause: 0.8 }, "VoiceStudio's voice-notes switch is gone; voice mode's preferences are the defaults");
    assert.deepEqual(loaded.body["calls"], { voice: "sol" }, "no engine; the default call voice stays");
    assert.equal(loaded.body["profileName"], "Dani");
    assert.equal((await call("/__hui/settings", "PUT", loaded.body)).status, 200);
    const saved = JSON.parse(await readFile(HUI_SETTINGS_FILE, "utf8")) as Record<string, unknown>;
    assert.deepEqual([saved["profileName"], saved["calls"], saved["voice"]], ["Dani", { voice: "sol" }, { voice: "", language: "", speed: 1.05, pause: 0.8 }]);
    assert.doesNotMatch(JSON.stringify(saved), /sendNotesImmediately|engine|voicestudio/u);
  } finally {
    if (before === undefined) await rm(HUI_SETTINGS_FILE, { force: true });
    else await writeFile(HUI_SETTINGS_FILE, before);
  }
});

test("call routes take the x-hui guard like every other route, and say what calls need here", { timeout: 60_000 }, async () => {
  const offer = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n";
  for (const [path, method] of [["/__hui/calls", "GET"], ["/__hui/bots/mem/calls", "POST"], ["/__hui/bots/mem/calls/0f8fad5b-d9cb-469f-a165-70867728950e/lines", "POST"], ["/__hui/bots/mem/calls/0f8fad5b-d9cb-469f-a165-70867728950e", "DELETE"]] as const) {
    const refused = await call(path, method, method === "POST" ? { sdp: offer } : undefined, false);
    assert.equal(refused.status, 403, path);
    assert.deepEqual(refused.body, { error: "missing x-hui header" }, path);
  }
  const status = await call("/__hui/calls");
  assert.equal(status.status, 200);
  assert.deepEqual(status.body["chatgpt"], { signedIn: false }, "this gateway has no ChatGPT login");
  // Calls run on GPT-Live only, whatever settings.json says: without a ChatGPT login there is no call, and the gateway
  // says where to sign in.
  const unavailable = await call("/__hui/bots/mem/calls", "POST", { sdp: offer });
  assert.equal(unavailable.status, 409);
  assert.equal(unavailable.body["error"], "Sign in to ChatGPT in Settings → Models → OpenAI → ChatGPT account to call bots with GPT-Live.");
  assert.equal((await call("/__hui/bots/mem/calls/0f8fad5b-d9cb-469f-a165-70867728950e/heartbeat", "POST")).status, 404, "no such call");
});

test("deleting a bot, active or archived, removes its routines, its chat, its memory and its whole folder", { timeout: 120_000 }, async () => {
  const cleo = botOf(await call("/__hui/bots", "POST", { name: "Cleo", soul: "You are Cleo." }));
  await call("/__hui/bots/cleo/messages", "POST", { text: "OPT_CLEO remember the red door", wait: true, timeoutSeconds: 60 });
  await writeFile(join(cleo.cwd, "MEMORY.md"), "Cleo's own notes");
  const reference = (await readRegistry()).find((record) => record.id === cleo.sessionId)?.piSessionFile;
  assert(reference);
  const created = await call("/__hui/automation/tasks", "POST", {
    name: "Evening", sessionId: cleo.sessionId, prompt: "wrap up", schedule: { kind: "every", everyMs: 3_600_000 },
  });
  assert.equal(created.status, 201);
  const task = created.body["task"] as { id: string };
  assert.equal(botOf(await call("/__hui/bots/cleo", "DELETE")).archived, true, "without permanent=1 a DELETE archives");
  assert.deepEqual((await call("/__hui/bots/cleo/soul")).body, { soul: "You are Cleo." }, "archiving keeps SOUL.md");
  assert.equal(botOf(await call("/__hui/bots/cleo/restore", "POST", {})).archived, undefined);
  // Active: no need to archive first.
  const deleted = await call(`/__hui/bots/${cleo.id}?permanent=1`, "DELETE");
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.body, { ok: true });
  assert.equal((await call(`/__hui/bots/${cleo.id}`)).status, 404);
  assert.equal(((await call("/__hui/bots?archived=1")).body["bots"] as BotView[]).some((bot) => bot.id === cleo.id), false);
  assert.equal((await readRegistry()).some((record) => record.id === cleo.sessionId), false, "its chat's session record is gone");
  assert.equal(((await call("/__hui/automation")).body["tasks"] as Array<{ id: string }>).some((each) => each.id === task.id), false, "and its routine");
  await assert.rejects(stat(cleo.cwd), { code: "ENOENT" }, "its whole folder went: SOUL.md and its own files");
  const id = Number(reference.slice("durable:".length)) as never;
  const harness = await durableHost().open();
  assert.deepEqual(await harness.snapshot(BotDoc, id, durableContext), { bot: "" }, "its conversation is no bot's chat any more");
  assert.equal((await harness.snapshot(OptChatDoc, id, durableContext))?.enabled, false, "and its memory is off");
  await assert.rejects(stat(join(dir, "config", "hui", "durable", "optchat", String(id))), { code: "ENOENT" }, "OptChat's files are gone");
  assert.equal((await call(`/__hui/bots/${cleo.id}?permanent=1`, "DELETE")).status, 404);
});

test("a bot whose worker is offline answers 503, like a memory HUI cannot read", async () => {
  const { botErrorStatus } = await import("./bots.ts");
  const { BotWorkerOfflineError } = await import("../bots/bots.ts");
  const { BotMemoryUnavailableError } = await import("../bots/memory.ts");
  assert.equal(botErrorStatus(new BotWorkerOfflineError("devbox, where this bot runs, is offline.")), 503);
  assert.equal(botErrorStatus(new BotMemoryUnavailableError()), 503);
});

/** The chat requests the provider got (OptChat's compactor calls left out). */
async function chatRequests(): Promise<Array<{ model?: string; system?: unknown; messages?: unknown }>> {
  return (await providerRequests()).filter((request) => !JSON.stringify(request.system).includes("You write the memory of"));
}

test("a bot without a soul speaks first on the primary model, writes SOUL.md itself with write_soul, and every request carries it", { timeout: 120_000 }, async (t) => {
  // Settings' primary model, which a bot without a model of its own starts on, as a new session does.
  const settingsFile = join(dir, "config", "hui", "settings.json");
  await writeFile(settingsFile, JSON.stringify({ models: { primary: "hui-e2e/other" } }));
  t.onTestFinished(() => rm(settingsFile, { force: true }));
  const created = await call("/__hui/bots", "POST", { name: "Nova" });
  assert.equal(created.status, 201);
  const nova = botOf(created);
  assert.equal(nova.soul, false);
  const home = join(dir, "config", "hui", "bots", nova.id);
  const soulPath = join(home, "SOUL.md");

  // HUI starts its first turn by itself: a kickoff the chat shows as a note, then the bot's opening question.
  const opened = await settledWith(nova.sessionId, says("assistant", "What would you like me to look after for you?"));
  const users = opened.filter((entry) => entry.kind === "message" && entry.role === "user");
  assert.equal(users.length, 1, "nobody typed anything");
  assert.equal(users[0]?.kind === "message" ? botKickoffName(users[0].text) : undefined, "Nova");
  // Nova's own kickoff: Vox, created without a soul by an earlier test, had one too.
  const first = (await chatRequests()).find((request) => JSON.stringify(request.messages).includes("[HUI bot created]\\nname: Nova\\n"));
  assert.ok(first, "the kickoff reached the model");
  assert.equal(first.model, "other", "on Settings' primary model, not PI's default");
  const firstSystem = JSON.stringify(first.system);
  assert.ok(firstSystem.includes(JSON.stringify(`<soul>\nYou have no soul yet: ${soulPath} does not exist.`).slice(1, -1)), "the first conversation, with where to write SOUL.md");
  assert.match(firstSystem, /greet the operator in a sentence and ask what they expect from you/u, "Settings has no profile name here");
  assert.equal(botOf(await call(`/__hui/bots/${nova.id}`)).lastMessage?.text, "Hi, I'm new here. What would you like me to look after for you?", "the list previews the opener, not the kickoff");
  assert.deepEqual((await call(`/__hui/bots/${nova.id}/soul`)).body, { soul: null });

  // The operator answers; the bot saves SOUL.md with write_soul, and the next request carries it.
  const wrote = await call(`/__hui/bots/${nova.id}/messages`, "POST", { text: "E2E_WRITE_SOUL keep my notes tidy", wait: true, timeoutSeconds: 60 });
  assert.deepEqual(wrote.body, { status: "answered", reply: "I wrote my SOUL.md. To change it, just tell me." });
  assert.equal(await readFile(soulPath, "utf8"), "# Who I am\nE2E_SOUL_TEXT: a terse fixture bot.\n");
  assert.deepEqual((await call(`/__hui/bots/${nova.id}/soul`)).body, { soul: "# Who I am\nE2E_SOUL_TEXT: a terse fixture bot." });
  assert.equal(botOf(await call(`/__hui/bots/${nova.id}`)).soul, true, "the list sees it once that turn settled");
  await call(`/__hui/bots/${nova.id}/messages`, "POST", { text: "SOUL_NEXT what now?", wait: true, timeoutSeconds: 60 });
  const next = JSON.stringify((await chatRequests()).findLast((request) => JSON.stringify(request.messages).includes("SOUL_NEXT"))?.system);
  assert.ok(next.includes(JSON.stringify(`<soul>\nYour soul is ${soulPath}, which you wrote with the operator`).slice(1, -1)));
  assert.match(next, /E2E_SOUL_TEXT: a terse fixture bot\.\\n<\/soul>/u, "SOUL.md itself closes the section");
  assert.doesNotMatch(next, /You have no soul yet/u);

  // The operator replaces it through the guarded route; an empty soul brings the first conversation back.
  for (const [body, pattern] of [
    [{ soul: "s".repeat(20_001) }, /at most 20000 characters/u],
    [{ soul: 7 }, /SOUL\.md must be text/u],
    [{ text: "x" }, /Unknown soul field: text/u],
    [{}, /soul is required/u],
    [[], /must be an object/u],
  ] as const) {
    const refused = await call(`/__hui/bots/${nova.id}/soul`, "PUT", body);
    assert.equal(refused.status, 400, JSON.stringify(body));
    assert.match(String(refused.body["error"]), pattern);
  }
  assert.equal((await call(`/__hui/bots/${nova.id}/soul`, "PUT", { soul: "x" }, false)).status, 403, "the local-client guard applies");
  assert.equal((await call(`/__hui/bots/${nova.id}/soul`, "POST", { soul: "x" })).status, 405);
  assert.equal((await call("/__hui/bots/nobody/soul")).status, 404);
  assert.equal(await readFile(soulPath, "utf8"), "# Who I am\nE2E_SOUL_TEXT: a terse fixture bot.\n", "refusals change nothing");
  assert.deepEqual((await call("/__hui/bots/nova/soul", "PUT", { soul: "# Who I am\r\nOPERATOR_SOUL, by hand.\n" })).body, { soul: "# Who I am\nOPERATOR_SOUL, by hand." });
  assert.equal(await readFile(soulPath, "utf8"), "# Who I am\nOPERATOR_SOUL, by hand.\n");
  await call("/__hui/bots/nova/messages", "POST", { text: "SOUL_AFTER_PUT", wait: true, timeoutSeconds: 60 });
  assert.match(JSON.stringify((await chatRequests()).findLast((request) => JSON.stringify(request.messages).includes("SOUL_AFTER_PUT"))?.system), /OPERATOR_SOUL, by hand\./u);
  assert.deepEqual((await call("/__hui/bots/nova/soul", "PUT", { soul: "" })).body, { soul: null });
  await assert.rejects(stat(soulPath), { code: "ENOENT" });
  assert.equal(botOf(await call("/__hui/bots/nova")).soul, false);
  await call("/__hui/bots/nova/messages", "POST", { text: "SOUL_GONE", wait: true, timeoutSeconds: 60 });
  assert.match(JSON.stringify((await chatRequests()).findLast((request) => JSON.stringify(request.messages).includes("SOUL_GONE"))?.system), /<soul>\\nYou have no soul yet/u);

  // A soul given at creation: no kickoff, and its first request already carries it.
  const given = botOf(await call("/__hui/bots", "POST", { name: "Given", soul: "# Who I am\nGIVEN_SOUL." }));
  assert.equal(given.soul, true);
  await call("/__hui/bots/given/messages", "POST", { text: "GIVEN_HELLO", wait: true, timeoutSeconds: 60 });
  const givenUsers = liveSessions.transcript(given.sessionId).filter((entry) => entry.kind === "message" && entry.role === "user");
  assert.deepEqual(givenUsers.map((entry) => entry.kind === "message" ? entry.text : ""), ["GIVEN_HELLO"], "no first turn of its own");
  assert.match(JSON.stringify((await chatRequests()).findLast((request) => JSON.stringify(request.messages).includes("GIVEN_HELLO"))?.system), /GIVEN_SOUL\./u);

  // Deleting removes SOUL.md (HUI's file), then the home folder, empty.
  await call("/__hui/bots/given/soul", "PUT", { soul: "kept until the delete" });
  await call("/__hui/bots/given", "DELETE");
  await call(`/__hui/bots/${given.id}?permanent=1`, "DELETE");
  await assert.rejects(stat(join(dir, "config", "hui", "bots", given.id)), { code: "ENOENT" });
});


test("a bot created without a name is New Bot, asks what to call it, and names itself with set_profile", { timeout: 120_000 }, async () => {
  expectSchema(BotInput, {});
  const created = await call("/__hui/bots", "POST", {});
  assert.equal(created.status, 201);
  const fresh = botOf(created);
  assert.deepEqual([fresh.name, fresh.handle], ["New Bot", "new-bot"]);
  // The fixture asks for a name only when the prompt says the bot has none, as a model told so would.
  await settledWith(fresh.sessionId, says("assistant", "What would you like to call me?"));
  const kickoff = (await chatRequests()).findLast((request) => JSON.stringify(request.messages).includes("[HUI bot created]\\nname: New Bot\\n"));
  assert.ok(kickoff, "its own kickoff");
  assert.match(JSON.stringify(kickoff.system), /You have no name yet/u, "it asks for a name first");
  const named = await call(`/__hui/bots/${fresh.id}/messages`, "POST", { text: "E2E_SET_PROFILE call yourself Echo", wait: true, timeoutSeconds: 60 });
  assert.deepEqual(named.body, { status: "answered", reply: "set_profile answered: Saved: you are Echo (@echo), Fixture tester. Tell the operator." });
  const echo = botOf(await call("/__hui/bots/echo"));
  assert.deepEqual([echo.id, echo.name, echo.title], [fresh.id, "Echo", "Fixture tester"], "the derived handle followed the name");
  assert.equal((await readRegistry()).find((record) => record.id === fresh.sessionId)?.title, "Echo");
  await call("/__hui/bots/echo/messages", "POST", { text: "NAMED_TURN hello", wait: true, timeoutSeconds: 60 });
  const next = JSON.stringify((await chatRequests()).findLast((request) => JSON.stringify(request.messages).includes("NAMED_TURN"))?.system);
  assert.match(next, /You are @echo \(Echo\)/u);
  assert.doesNotMatch(next, /You have no name yet/u);
  await call(`/__hui/bots/${fresh.id}?permanent=1`, "DELETE");
});

/** The prompt that makes the fixture provider call these tools in one response. */
const toolCalls = (...each: { name: string; input: Record<string, unknown> }[]) => `E2E_CALL:${Buffer.from(JSON.stringify(each)).toString("base64url")}`;
const offered = (request: object | undefined) => (((request as { tools?: unknown } | undefined)?.tools ?? []) as Array<{ name?: string }>).map((tool) => tool.name);

test("a bot's tools and skills through the routes: what is off leaves its requests, a granted tool is on the next one, the roster follows", { timeout: 120_000 }, async () => {
  for (const [name, description] of [["tools-alpha", "Alpha procedures."], ["tools-beta", "Beta procedures."]] as const) {
    await mkdir(join(agentDir, "skills", name), { recursive: true });
    await writeFile(join(agentDir, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`);
  }
  const refused = await call("/__hui/bots", "POST", { name: "Refused", soul: "x", disabledTools: ["teleport"] });
  assert.equal(refused.status, 400);
  assert.match(String(refused.body["error"]), /^Unknown tool: teleport\. Tools you can turn off: read, write, edit, bash, .*message_bot, triggers, routines\. An extension's tools can be turned off once the bot's chat runs\.$/u);
  const created = await call("/__hui/bots", "POST", { name: "Tooly", soul: "# Who I am\nTOOLY_SOUL.", disabledTools: ["bash"], disabledSkills: ["tools-beta"] });
  assert.equal(created.status, 201);
  const tooly = botOf(created);
  const betaPath = join(agentDir, "skills", "tools-beta", "SKILL.md");
  assert.deepEqual([tooly.disabledTools, tooly.disabledSkills], [["bash"], [{ name: "tools-beta", path: betaPath }]]);

  const catalog = (await call(`/__hui/bots/${tooly.id}/catalog`)).body as unknown as BotCatalog;
  expectSchema(BotCatalogSchema, catalog);
  assert.equal(catalog.live, true, "reading the catalog opens the chat, so its extensions' tools are listed");
  assert.deepEqual(catalog.tools.filter((tool) => !tool.enabled).map((tool) => tool.name), ["bash"]);
  assert.equal(catalog.tools.find((tool) => tool.name === "bash")?.powerful, true);
  assert.deepEqual(catalog.skills.filter((skill) => skill.name.startsWith("tools-")).map((skill) => [skill.name, skill.enabled]), [["tools-alpha", true], ["tools-beta", false]]);
  assert.ok(!catalog.tools.some((tool) => ["write_soul", "set_profile", "request_access"].includes(tool.name)), "a bot's own tools are never offered");
  assert.equal((await call(`/__hui/bots/${tooly.id}/catalog`, "POST", {})).status, 405);
  assert.equal((await call("/__hui/bots/nobody/catalog")).status, 404);

  // Its requests go without what is off.
  await call("/__hui/bots/tooly/messages", "POST", { text: "TOOLY_FIRST hello", wait: true, timeoutSeconds: 60 });
  const first = (await chatRequests()).findLast((request) => JSON.stringify(request.messages).includes("TOOLY_FIRST"));
  assert.ok(first);
  assert.ok(!offered(first).includes("bash") && offered(first).includes("read") && offered(first).includes("request_access"));
  const system = JSON.stringify(first.system);
  assert.match(system, /<name>tools-alpha<\/name>/u);
  assert.doesNotMatch(system, /<name>tools-beta<\/name>/u, "a skill that is off is not in the prompt");
  assert.match(system, /<bot_access>\\nThe operator turned off some of your tools and skills in this chat:\\nTools:\\n- bash: Run shell commands \(powerful\)\\nSkills:\\n- tools-beta: Beta procedures\./u);

  // It asks; only the operator answers, here through the session question route the chat uses.
  const asked = await call("/__hui/bots/tooly/messages", "POST", { text: toolCalls({ name: "request_access", input: { tools: ["bash"], reason: "To run the checks." } }), wait: true, timeoutSeconds: 60 });
  assert.equal(asked.body["status"], "needs-input");
  const [question] = asked.body["questions"] as BotQuestion[];
  assert.deepEqual({ ...question, id: undefined }, { id: undefined, method: "select", title: "Allow access to bash (powerful)?", message: "To run the checks.", options: ["Allow", "Deny"] });
  const pending = (await call(`/__hui/bots/${tooly.id}/catalog`)).body as unknown as BotCatalog;
  assert.deepEqual(pending.request, { id: question!.id, sessionId: tooly.sessionId, title: "Allow access to bash (powerful)?", message: "To run the checks." });
  assert.equal(botOf(await call("/__hui/bots/tooly")).status, "waiting");
  assert.equal((await call(`/__hui/sessions/${tooly.sessionId}/question`, "POST", { id: question!.id, value: "Allow" })).status, 200);
  await settledWith(tooly.sessionId, says("assistant", "you now have bash, from your next step"));
  const after = (await chatRequests()).at(-1);
  assert.ok(offered(after).includes("bash"), "the request after the answer offers it");
  assert.ok(offered(after).includes("request_access"), "a skill is still off, so it can still ask");
  const view = botOf(await call("/__hui/bots/tooly"));
  assert.equal("disabledTools" in view, false, "the roster followed the grant");
  assert.deepEqual(view.disabledSkills, [{ name: "tools-beta", path: betaPath }]);
  const stored = JSON.parse(await readFile(join(dir, "config", "hui", "bots.json"), "utf8")) as { bots: Array<{ id: string; disabledTools?: string[] }> };
  assert.equal(stored.bots.find((bot) => bot.id === tooly.id)?.disabledTools, undefined, "and so did bots.json");

  // The operator turns a tool off again, and back on; each applies from the next request.
  const patched = await call("/__hui/bots/tooly", "PATCH", { disabledTools: ["sessions_spawn"], disabledSkills: [] });
  assert.equal(patched.status, 200);
  assert.deepEqual([botOf(patched).disabledTools, "disabledSkills" in botOf(patched)], [["sessions_spawn"], false]);
  await call("/__hui/bots/tooly/messages", "POST", { text: "TOOLY_AFTER_PATCH", wait: true, timeoutSeconds: 60 });
  const later = (await chatRequests()).findLast((request) => JSON.stringify(request.messages).includes("TOOLY_AFTER_PATCH"));
  assert.ok(!offered(later).includes("sessions_spawn") && offered(later).includes("bash"));
  assert.match(JSON.stringify(later?.system), /<name>tools-beta<\/name>/u, "the skill is back");
  for (const [body, pattern] of [
    [{ disabledTools: ["write_soul"] }, /write_soul can't be turned off/u],
    [{ disabledTools: ["nope"] }, /^Unknown tool: nope\. Tools you can turn off: /u],
    [{ disabledSkills: ["tools-gamma"] }, /^Unknown skill: tools-gamma\./u],
  ] as const) {
    const rejected = await call("/__hui/bots/tooly", "PATCH", body);
    assert.equal(rejected.status, 400, JSON.stringify(body));
    assert.match(String(rejected.body["error"]), pattern);
  }
  await call(`/__hui/bots/${tooly.id}?permanent=1`, "DELETE");
});

test("a bot's chat asks for a secret as a session does: on in its Tools catalog by default, the Secret card in its chat, and gone once turned off", { timeout: 120_000 }, async () => {
  const created = await call("/__hui/bots", "POST", { name: "Keyholder", soul: "# Who I am\nKEYHOLDER_SOUL." });
  assert.equal(created.status, 201);
  const bot = botOf(created);
  const catalog = (await call(`/__hui/bots/${bot.id}/catalog`)).body as unknown as BotCatalog;
  const listed = catalog.tools.find((tool) => tool.name === "secret_request");
  assert.deepEqual(listed && [listed.group, listed.source, listed.enabled, listed.powerful], ["hui", "HUI", true, false], "a HUI tool, on by default; not powerful, it only asks the operator");

  const value = "keyholder-only-SECRET-58";
  const asked = await call(`/__hui/bots/${bot.handle}/messages`, "POST", { text: "E2E_SECRET_REQUEST for the deploy", wait: true, timeoutSeconds: 60 });
  assert.equal(asked.body["status"], "needs-input", JSON.stringify(asked.body));
  const [question] = asked.body["questions"] as BotQuestion[];
  assert.deepEqual({ ...question, id: undefined }, { id: undefined, method: "secret", title: "Fixture API key", message: "The fixture proves an agent can use a secret without seeing it." });
  // The chat's own snapshot carries it, so its pane shows the Secret card as a session's does.
  assert.deepEqual(liveSessions.snapshot(bot.sessionId).questions, [question]);
  assert.equal(botOf(await call(`/__hui/bots/${bot.id}`)).status, "waiting");
  assert.equal((await call(`/__hui/sessions/${bot.sessionId}/question`, "POST", { id: question!.id, value })).status, 200);
  const entries = await settledWith(bot.sessionId, says("assistant", "I used the secret in a command without seeing it"));
  assert.match(JSON.stringify(entries), new RegExp(`Secret length: ${value.length}`, "u"), "its next command read the file");
  assert.ok(!JSON.stringify(entries).includes(value), "the value never enters the chat");
  assert.ok(!(await readFile(log, "utf8")).includes(value), "nor reaches the model");

  // Turned off, it leaves the chat's requests, and request_access may ask for it back.
  const patched = await call(`/__hui/bots/${bot.id}`, "PATCH", { disabledTools: ["secret_request"] });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  await call(`/__hui/bots/${bot.handle}/messages`, "POST", { text: "KEYHOLDER_AFTER_PATCH", wait: true, timeoutSeconds: 60 });
  const later = (await chatRequests()).findLast((request) => JSON.stringify(request.messages).includes("KEYHOLDER_AFTER_PATCH"));
  assert.ok(later && !offered(later).includes("secret_request") && offered(later).includes("request_access"), JSON.stringify(offered(later)));
  await call(`/__hui/bots/${bot.id}?permanent=1`, "DELETE");
});

test("explicit memories are guarded, revisioned and freshly included without changing OptChat", { timeout: 120_000 }, async () => {
  const bot = botOf(await call("/__hui/bots", "POST", { name: "Remember", soul: "A helpful assistant." }));
  const path = `/__hui/bots/${bot.id}/facts`;
  assert.equal((await call(path, "GET", undefined, false)).status, 403);
  const before = (await call(`/__hui/bots/${bot.id}/memory`)).body;
  const added = await call(path, "POST", { kind: "preference", text: "EXPLICIT_SHORT_ANSWERS", source: "Our planning chat", pinned: true });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const fact = (added.body["facts"] as Array<{ id: string; revision: number }>)[0]!;
  assert.deepEqual((await call(`/__hui/bots/${bot.id}/memory`)).body, before, "saving memory neither runs a model nor mutates OptChat");
  assert.equal((await call(`${path}/${fact.id}`, "PATCH", { text: "EXPLICIT_CORRECTED", revision: 1 })).status, 200);
  assert.equal((await call(`${path}/${fact.id}`, "PATCH", { text: "STALE", revision: 1 })).status, 409);
  await call(`/__hui/bots/${bot.id}/messages`, "POST", { text: "FACTS_REQUEST_ONE", wait: true });
  const request = (await providerRequests()).findLast((entry) => JSON.stringify(entry.messages).includes("FACTS_REQUEST_ONE"));
  assert.match(JSON.stringify(request?.system), /EXPLICIT_CORRECTED/u);
  assert.doesNotMatch(JSON.stringify(request?.system), /EXPLICIT_SHORT_ANSWERS/u);
  assert.equal((await call(`${path}/${fact.id}?revision=2`, "DELETE")).status, 200);
  await call(`/__hui/bots/${bot.id}/messages`, "POST", { text: "FACTS_REQUEST_TWO", wait: true });
  const after = (await providerRequests()).findLast((entry) => JSON.stringify(entry.messages).includes("FACTS_REQUEST_TWO"));
  assert.doesNotMatch(JSON.stringify(after?.system), /EXPLICIT_CORRECTED/u);
  await call(`/__hui/bots/${bot.id}`, "DELETE");
  assert.equal((await call(path, "POST", { kind: "fact", text: "archived" })).status, 409);
  await call(`/__hui/bots/${bot.id}/restore`, "POST");
  const saves = Array.from({ length: 10 }, (_, index) => call(path, "POST", { kind: "fact", text: `Pending delete ${index}` }));
  assert.equal((await call(`/__hui/bots/${bot.id}?permanent=1`, "DELETE")).status, 200);
  const results = await Promise.all(saves);
  assert.ok(results.every((reply) => reply.status === 201 || reply.status === 404), JSON.stringify(results.map((reply) => reply.status)));
  await assert.rejects(stat(join(process.env["XDG_CONFIG_HOME"]!, "hui", "bots", bot.id)), { code: "ENOENT" });
});

test("a group gets one Chief of Staff with the pack's skills", async () => {
  // A chief needs its group's project directory: that is where the sessions it starts run.
  assert.equal((await call("/__hui/session-groups", "POST", { name: "Chief E2E", cwd: workspace })).status, 200);
  const made = await call("/__hui/staff/chiefs", "POST", { group: "Chief E2E" });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const bot = botOf(made);
  assert.equal(bot.group, "Chief E2E");
  assert.equal(bot.cwd, join(process.env["XDG_CONFIG_HOME"]!, "hui", "bots", bot.id), "the chief's chat works in its own folder");
  assert.notEqual(bot.cwd, workspace, "the project directory is where its sessions run, not where it works");
  assert.match(bot.name, /^Chief of Staff · Chief E2E$/u);
  const again = await call("/__hui/staff/chiefs", "POST", { group: "Chief E2E" });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(botOf(again).id, bot.id, "the group's menu cannot create a second chief");
  const skill = await call(`/__hui/bots/${bot.id}/skills/verify`);
  assert.equal(skill.status, 200, JSON.stringify(skill.body));
  assert.match(String(skill.body["text"]), /Read the project first/u, "the pack's verify is installed in its home");
  assert.equal((await call("/__hui/staff/chiefs", "POST", { group: " " })).status, 400);
});

test("a chief needs a configured group, and the group is its only input", async () => {
  const unknown = await call("/__hui/staff/chiefs", "POST", { group: "No such group" });
  assert.equal(unknown.status, 400, JSON.stringify(unknown.body));
  assert.match(String(unknown.body["error"]), /No session group named No such group/u);
  assert.deepEqual(((await call("/__hui/bots")).body["bots"] as BotView[]).filter((bot) => bot.group === "No such group"), [], "an unknown group creates no bot");

  const directory = await call("/__hui/staff/chiefs", "POST", { group: "Chief E2E", cwd: workspace });
  assert.equal(directory.status, 400, JSON.stringify(directory.body));
  assert.match(String(directory.body["error"]), /Unknown chief field: cwd\./u);
});

test("a group with no project directory gets no chief either", async () => {
  // The New group dialog refuses a chief without a working directory; the route refuses it by the same sentence, so a
  // client that does not is answered the same way.
  assert.equal((await call("/__hui/session-groups", "POST", { name: "No project chief E2E" })).status, 200);
  const refused = await call("/__hui/staff/chiefs", "POST", { group: "No project chief E2E" });
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  assert.equal(refused.body["error"], GROUP_PROJECT_MISSING);
  assert.deepEqual(((await call("/__hui/bots")).body["bots"] as BotView[]).filter((bot) => bot.group === "No project chief E2E"), [], "no chief was created");
});

test("a chief is created for a group with a project, on the machine its group runs on", async () => {
  const created: Record<string, unknown>[] = [];
  const routes = createStaffRoutes({
    groups: async () => [{ label: "Remote project", worker: "w1", cwd: "/srv/project" }],
    bots: async () => [],
    getBot: async () => { throw new Error("the chief already exists"); },
    createBot: async (body) => { created.push(body); return { id: "chief-remote" } as BotView; },
    restoreBot: async () => { throw new Error("the chief is archived"); },
    skills: () => ({ files: true, write: async () => {}, read: async () => [] }),
    readSettings: async () => DEFAULT_SETTINGS,
    writeSettings: async (settings) => settings,
    recordChief: async () => {},
  });
  const made = await routes.handle(staffRequest({ group: "Remote project" }));
  assert.equal(made?.status, 201);
  assert.equal(created.length, 1);
  assert.equal(created[0]!["worker"], "w1", "the chief runs where its group runs");
  assert.equal("cwd" in created[0]!, false, "the service makes the chief's own folder");
  assert.equal(created[0]!["group"], "Remote project");
});

test("a session a chief starts opens with its brief tagged from the chief, never as the operator's own words", { timeout: 120_000 }, async () => {
  // The group names the project its sessions belong to: a chief works in its own folder, never in theirs.
  assert.equal((await call("/__hui/session-groups", "POST", { name: "Brief E2E", cwd: workspace })).status, 200);
  const chief = botOf(await call("/__hui/staff/chiefs", "POST", { group: "Brief E2E" }));
  const brief = "This session owns PR #167221: address the three open review threads, then request review again.";
  const asked = await call(`/__hui/bots/${chief.id}/messages`, "POST", {
    text: toolCalls({ name: "create_session", input: { prompt: brief, title: "PR shepherding" } }),
    wait: true,
    timeoutSeconds: 120,
  });
  assert.equal(asked.body["status"], "answered", JSON.stringify(asked.body));
  const child = (await readRegistry()).find((record) => record.title === "PR shepherding");
  assert.ok(child, JSON.stringify(asked.body));
  await settledWith(child.id, says("user", brief));
  assert.deepEqual(liveSessions.transcript(child.id).flatMap((entry) => entry.kind === "message" && entry.role === "user" ? [entry.text] : []),
    [`[from @${chief.handle}] ${brief}`]);
  const groups = (await call("/__hui/sessions")).body["groups"] as Array<{ sessions: Array<{ id: string; createdBy?: unknown }> }>;
  const view = groups.flatMap((group) => group.sessions).find(({ id }) => id === child.id);
  assert.deepEqual(view?.createdBy, { id: chief.id, handle: chief.handle, name: chief.name }, "the session shows the chief that started it");
});

test("a group that loses its project directory refuses a session rather than place it in its chief's folder", { timeout: 120_000 }, async () => {
  // The chief exists because its group named a directory; clearing it later leaves a chief whose sessions have no place.
  assert.equal((await call("/__hui/session-groups", "POST", { name: "No project E2E", cwd: workspace })).status, 200);
  const chief = botOf(await call("/__hui/staff/chiefs", "POST", { group: "No project E2E" }));
  const cleared = await call(`/__hui/session-groups/${encodeURIComponent("No project E2E")}`, "PATCH", { cwd: "" });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  const before = (await readRegistry()).length;
  const asked = await call(`/__hui/bots/${chief.id}/messages`, "POST", {
    text: toolCalls({ name: "create_session", input: { prompt: "Work somewhere.", title: "Nowhere child" } }),
    wait: true,
    timeoutSeconds: 120,
  });
  assert.equal(asked.body["status"], "answered", JSON.stringify(asked.body));
  assert.ok(String(asked.body["reply"]).includes(GROUP_PROJECT_MISSING), String(asked.body["reply"]));
  const records = await readRegistry();
  assert.equal(records.length, before, "no session was created");
  assert.equal(records.some((record) => record.title === "Nowhere child"), false);
});

test("a chief naming a group that does not exist is refused by name", { timeout: 120_000 }, async () => {
  assert.equal((await call("/__hui/session-groups", "POST", { name: "Named group E2E", cwd: workspace })).status, 200);
  const chief = botOf(await call("/__hui/staff/chiefs", "POST", { group: "Named group E2E" }));
  const before = (await readRegistry()).length;
  const asked = await call(`/__hui/bots/${chief.id}/messages`, "POST", {
    text: toolCalls({ name: "create_session", input: { prompt: "Work somewhere.", title: "Ghost child", group: "Ghost group E2E" } }),
    wait: true,
    timeoutSeconds: 120,
  });
  assert.equal(asked.body["status"], "answered", JSON.stringify(asked.body));
  assert.ok(String(asked.body["reply"]).includes("No session group named Ghost group E2E."), String(asked.body["reply"]));
  assert.equal((await readRegistry()).length, before, "no session was created");
});

test("a chief may open a session under a label no group carries yet when the call names its directory", { timeout: 120_000 }, async () => {
  assert.equal((await call("/__hui/session-groups", "POST", { name: "Label E2E", cwd: workspace })).status, 200);
  const chief = botOf(await call("/__hui/staff/chiefs", "POST", { group: "Label E2E" }));
  const asked = await call(`/__hui/bots/${chief.id}/messages`, "POST", {
    text: toolCalls({ name: "create_session", input: { prompt: "Work under a new label.", title: "Labelled child", group: "Fresh label E2E", cwd: workspace } }),
    wait: true,
    timeoutSeconds: 120,
  });
  assert.equal(asked.body["status"], "answered", JSON.stringify(asked.body));
  const created = (await readRegistry()).find((record) => record.title === "Labelled child");
  assert.ok(created, JSON.stringify(asked.body));
  assert.equal(created.group, "Fresh label E2E", "a label the registry does not carry yet is the session's group");
  assert.equal(created.cwd, workspace, "the directory the call named places it, never the chief's own folder");
});

test("a group chief's chat carries its project's context file, and what it spawns lands in that project", { timeout: 180_000 }, async () => {
  const project = join(dir, "chief-project");
  await mkdir(project);
  await writeFile(join(project, "AGENTS.md"), "PROJECT_CONTEXT_MARKER\n");
  const group = "Chief context E2E";
  assert.equal((await call("/__hui/session-groups", "POST", { name: group, cwd: project })).status, 200);
  const chief = botOf(await call("/__hui/staff/chiefs", "POST", { group }));
  // The chief works in its own folder, with context of its own beside the project's. A folder's context files are read
  // once per loader, as in PI, so a file written after the chief's first read needs the reload any PI session would.
  await writeFile(join(dir, "config", "hui", "bots", chief.id, "AGENTS.md"), "CHIEF_FOLDER_MARKER\n");
  durableHost().prompt.reload(chief.cwd);
  assert.equal((await call(`/__hui/bots/${chief.id}/messages`, "POST", { text: "PROJECT_CONTEXT_TURN", wait: true })).body["status"], "answered");
  const request = (await providerRequests()).findLast((entry) => JSON.stringify(entry.messages).includes("PROJECT_CONTEXT_TURN"));
  const system = JSON.stringify(request?.system);
  assert.match(system, /CHIEF_FOLDER_MARKER/u, "its own folder's context file");
  assert.match(system, /PROJECT_CONTEXT_MARKER/u, "the group's project's context file");
  assert.ok(system.indexOf("CHIEF_FOLDER_MARKER") < system.indexOf("PROJECT_CONTEXT_MARKER"), "its own folder's file first");

  // A child it starts belongs to the project, not to the chief's folder.
  const asked = await call(`/__hui/bots/${chief.id}/messages`, "POST", {
    text: toolCalls({ name: "sessions_spawn", input: { task: "Inspect the project", label: "Project child" } }),
    wait: true,
    timeoutSeconds: 120,
  });
  assert.equal(asked.body["status"], "answered", JSON.stringify(asked.body));
  const child = (await readRegistry()).find((record) => record.title === "Project child");
  assert.ok(child, JSON.stringify(asked.body));
  assert.equal(child.cwd, project);
});

test("an ordinary bot filed under a group carries its own folder's context, not that group's project", { timeout: 120_000 }, async () => {
  const project = join(dir, "filed-bot-project");
  await mkdir(project);
  await writeFile(join(project, "AGENTS.md"), "FILED_GROUP_PROJECT_MARKER\n");
  const group = "Filed bot E2E";
  assert.equal((await call("/__hui/session-groups", "POST", { name: group, cwd: project })).status, 200);
  // A group is an ordinary bot field: only a Chief of Staff's group lends its project to its chat.
  const bot = botOf(await call("/__hui/bots", "POST", { name: "Filed bot", group, soul: "# Who I am\nFiled.\n" }));
  assert.equal(bot.group, group);
  assert.equal((await call(`/__hui/bots/${bot.id}/messages`, "POST", { text: "FILED_GROUP_TURN", wait: true })).body["status"], "answered");
  const request = (await providerRequests()).findLast((entry) => JSON.stringify(entry.messages).includes("FILED_GROUP_TURN"));
  assert.doesNotMatch(JSON.stringify(request?.system), /FILED_GROUP_PROJECT_MARKER/u, "its group's project is not its project");
  await call(`/__hui/bots/${bot.id}?permanent=1`, "DELETE");
});

test("a chief's session follows its group's New session defaults", { timeout: 120_000 }, async () => {
  // A real checkout: the group's Worktree default must create one of its own.
  const repo = join(dir, "group-defaults-repo");
  await mkdir(repo);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", ["-C", repo, "config", "user.email", "e2e@example.com"]);
  execFileSync("git", ["-C", repo, "config", "user.name", "E2E"]);
  await writeFile(join(repo, "README.md"), "# Group defaults\n");
  execFileSync("git", ["-C", repo, "add", "README.md"]);
  execFileSync("git", ["-C", repo, "commit", "-q", "-m", "init"]);

  const group = "Group defaults E2E";
  assert.equal((await call("/__hui/session-groups", "POST", { name: group })).status, 200);
  const saved = await call(`/__hui/session-groups/${encodeURIComponent(group)}`, "PATCH", {
    cwd: repo, workspaceMode: "worktree", baseRef: "main",
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const chief = botOf(await call("/__hui/staff/chiefs", "POST", { group }));

  // The chief's own directory, machine and "no worktree" cannot move the session off the group's defaults.
  const asked = await call(`/__hui/bots/${chief.id}/messages`, "POST", {
    text: toolCalls({ name: "create_session", input: {
      prompt: "Work in the group's checkout.",
      title: "Group defaults child",
      cwd: workspace,
      worker: "local",
      worktree: false,
      branchName: "e2e-group-defaults",
    } }),
    wait: true,
    timeoutSeconds: 120,
  });
  assert.equal(asked.body["status"], "answered", JSON.stringify(asked.body));
  const child = (await readRegistry()).find((record) => record.title === "Group defaults child");
  assert.ok(child, JSON.stringify(asked.body));
  assert.equal(child.group, group);
  assert.equal(child.cwd.startsWith(`${join(dir, "config", "hui", "worktrees")}${sep}`), true, child.cwd);
  assert.notEqual(child.cwd, repo);
  assert.equal(execFileSync("git", ["-C", child.cwd, "branch", "--show-current"], { encoding: "utf8" }).trim(), "feature/e2e-group-defaults");
  assert.equal(
    execFileSync("git", ["-C", child.cwd, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    execFileSync("git", ["-C", repo, "rev-parse", "main"], { encoding: "utf8" }).trim(),
    "the group's base ref is the worktree's base",
  );
  await settledWith(child.id, says("user", "Work in the group's checkout."));
});

test("one of a bot's own skills is read and replaced through the guarded routes", async () => {
  const created = await call("/__hui/bots", "POST", { name: "Scribe", soul: "# Who I am\nA fixture bot.\n" });
  const bot = botOf(created);
  const { localBotSkills } = await import("../bots/skills.ts");
  const { BOTS_DIR } = await import("../bots/bots.ts");
  await localBotSkills().write(bot.id, [{ name: "verify", text: "---\nname: verify\ndescription: Verify a change.\n---\n\nOld body.\n" }]);
  const read = await call(`/__hui/bots/${bot.id}/skills/verify`);
  assert.equal(read.status, 200, JSON.stringify(read.body));
  expectSchema(BotOwnSkill, read.body);
  assert.match(String(read.body["text"]), /Old body/u);
  const next = "---\nname: verify\ndescription: Verify a change.\n---\n\nRun the project's own check.\n";
  const saved = await call(`/__hui/bots/${bot.id}/skills/verify`, "PUT", { text: next });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal((await call(`/__hui/bots/${bot.id}/skills/verify`)).body["text"], next);
  assert.equal(await readFile(join(BOTS_DIR, bot.id, "skills", "verify", "SKILL.md"), "utf8"), next);
  assert.equal((await call(`/__hui/bots/${bot.id}/skills/verify`, "PUT", { text: "---\nname: other\n---\n" })).status, 400, "the folder's name and the frontmatter name stay together");
  assert.equal((await call(`/__hui/bots/${bot.id}/skills/none`)).status, 404);
});

test("a lead starts on the model Settings selects, the route it names, or the saved default, never the caller's own", { timeout: 180_000 }, async (t) => {
  // Settings are the operator's choice, read when the session is created: the chief's own chat keeps the values it was
  // created with while the lead takes what the file holds at its own creation.
  const writeModels = (models: unknown) => writeFile(HUI_SETTINGS_FILE, JSON.stringify({ models }));
  t.onTestFinished(() => rm(HUI_SETTINGS_FILE, { force: true }));
  await writeModels({ primary: "hui-e2e/fixture", thinking: "low" });
  const group = "Lead routing E2E";
  assert.equal((await call("/__hui/session-groups", "POST", { name: group, cwd: workspace })).status, 200);
  const chief = botOf(await call("/__hui/staff/chiefs", "POST", { group }));
  const chiefChat = () => readRegistry().then((records) => records.find((record) => record.id === chief.sessionId));
  assert.deepEqual([(await chiefChat())?.model, (await chiefChat())?.thinking], ["hui-e2e/fixture", "low"], "the chief's own chat");

  // A raw model Settings does not select is refused before any session exists, and the refusal names the selected ones.
  const before = (await readRegistry()).length;
  const refused = await call(`/__hui/bots/${chief.id}/messages`, "POST", {
    text: toolCalls({ name: "create_session", input: { prompt: "Run on a model nobody chose.", title: "Raw model lead", model: "hui-e2e/other" } }),
    wait: true,
    timeoutSeconds: 120,
  });
  assert.equal(refused.body["status"], "answered", JSON.stringify(refused.body));
  // The refusal offers the routes Settings holds, by their own names: never a pair written into the tool.
  const configured = ((await call("/__hui/settings")).body as { models: { routes: Array<{ name: string }> } }).models.routes.map((route) => route.name);
  assert.ok(configured.length, "the staff pack configures subagent routes");
  assert.ok(
    String(refused.body["reply"]).includes(`The lead runs on a model selected in HUI's Settings → Models. Selected: hui-e2e/fixture, or a route (${configured.join(", ")}).`),
    String(refused.body["reply"]),
  );
  const afterRefusal = await readRegistry();
  assert.equal(afterRefusal.length, before, "no session was created");
  assert.equal(afterRefusal.some((record) => record.title === "Raw model lead"), false);

  // A route lands the lead on that route's own model and pinned level, whatever Settings' primary is by then.
  await writeModels({ primary: "hui-e2e/other", thinking: "high", routes: [{ name: "worker", description: "Implements one scoped change.", model: "hui-e2e/fixture", thinking: "medium" }] });
  const routed = await call(`/__hui/bots/${chief.id}/messages`, "POST", {
    text: toolCalls({ name: "create_session", input: { prompt: "Work on the route's model.", title: "Route lead", route: "worker" } }),
    wait: true,
    timeoutSeconds: 120,
  });
  assert.equal(routed.body["status"], "answered", JSON.stringify(routed.body));
  const routeLead = (await readRegistry()).find((record) => record.title === "Route lead");
  assert.ok(routeLead, JSON.stringify(routed.body));
  assert.deepEqual([routeLead.model, routeLead.thinking], ["hui-e2e/fixture", "medium"], "the route's model and pinned level");
  await settledWith(routeLead.id, says("user", "Work on the route's model."));

  // With neither, the lead starts on the saved primary and default reasoning, not on the chief's own pair.
  const saved = await call(`/__hui/bots/${chief.id}/messages`, "POST", {
    text: toolCalls({ name: "create_session", input: { prompt: "Work on the saved default.", title: "Default lead" } }),
    wait: true,
    timeoutSeconds: 120,
  });
  assert.equal(saved.body["status"], "answered", JSON.stringify(saved.body));
  const defaultLead = (await readRegistry()).find((record) => record.title === "Default lead");
  assert.ok(defaultLead, JSON.stringify(saved.body));
  assert.deepEqual([defaultLead.model, defaultLead.thinking], ["hui-e2e/other", "high"], "Settings' primary model and default reasoning");
  assert.deepEqual([(await chiefChat())?.model, (await chiefChat())?.thinking], ["hui-e2e/fixture", "low"], "the calling chat never lends its own");
  await settledWith(defaultLead.id, says("user", "Work on the saved default."));
  // Archived so their runtimes are gone before the gateway stops, as a test that created them owes the harness.
  for (const id of [routeLead.id, defaultLead.id]) assert.equal((await call(`/__hui/sessions/${id}`, "DELETE")).status, 200);
});
