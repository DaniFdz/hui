/**
 * The `bot_admin` tool a bot's chat selects (`durable-admin.ts`) over a real Durable host: that HUI's own bot maker is
 * the only chat offered it, that it asks the gateway as that chat's session with what the model gave, and that HUI's
 * refusal comes back as the model's to read. `admin.test.ts` holds the rules themselves and `admin.ts` owns them.
 */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test, type TestContext } from "vitest";
import type { ConversationId, ToolExecutionApi } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { normalizeSettings } from "../hui-settings.ts";
import type { AgentToolInvocation } from "../agent-tools/bridge.ts";
import type { BotMemory } from "./memory.ts";

// HUI's configuration directory is resolved at import time, and PI finds skills in ~/.agents/skills: never the operator's own.
const root = await mkdtemp(join(tmpdir(), "hui-bot-admin-tool-home-"));
process.env["HOME"] = root;
process.env["XDG_CONFIG_HOME"] = join(root, "config");
afterAll(() => rm(root, { recursive: true, force: true }));
const { DurableHost, durableContext } = await import("../runtimes/durable-host.ts");
const { startDurable, durableConversationId } = await import("../runtimes/durable.ts");
const { BotDoc } = await import("./durable.ts");
const { durableBotConversations } = await import("./conversations.ts");
const { builtinBotOffer, createDurableBots, describeTool } = await import("./durable-access.ts");
const { BOT_ADMIN_TOOL } = await import("./admin.ts");
type DurableHost = import("../runtimes/durable-host.ts").DurableHost;

function fakeMemory(): BotMemory {
  return {
    enable: async () => {}, configure: async () => {}, disable: async () => {}, purge: async () => {}, status: async () => undefined,
    view: async () => "", zoom: async () => "", html: async () => "", subscribe: () => () => {},
  };
}

/** The one bot id this gateway says may configure bots, as `services.ts` says it from the roster. */
const STEVE = "bot-steve";

/** A real host; no request reaches a model, so its provider is never contacted. */
async function fixture(t: TestContext, answer: (invocation: AgentToolInvocation) => unknown = () => ({ text: "3 bots: 2 active, 1 archived." })) {
  const dir = await mkdtemp(join(tmpdir(), "hui-bot-admin-tool-"));
  const agentDir = join(dir, "agent");
  const cwd = join(dir, "workspace");
  await mkdir(agentDir);
  await mkdir(cwd);
  await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: { "hui-e2e": {
    baseUrl: "http://127.0.0.1:9", api: "anthropic-messages", apiKey: "***", models: [{
      id: "fixture", name: "fixture", reasoning: true, input: ["text"], contextWindow: 200_000, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }],
  } } }));
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "hui-e2e", defaultModel: "fixture" }));
  const invocations: AgentToolInvocation[] = [];
  const host: DurableHost = new DurableHost({
    dir: join(dir, "store"), agentDir,
    readSettings: async () => normalizeSettings(undefined),
    invokeTool: async (invocation) => { invocations.push(invocation); return answer(invocation); },
    lookupCaller: async () => undefined,
  });
  // What `services.ts` passes: the gateway's roster decides which bot may make and change bots.
  host.configureDurableBots(createDurableBots(host, { capability: (botId) => botId === STEVE }));
  t.onTestFinished(async () => {
    await host.close().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });
  const port = durableBotConversations(host, fakeMemory());
  /** A bot's chat (`bot-<name>`), open as the HUI session `<name>-chat`, with `disabledTools` off. */
  const bot = async (name: string, disabledTools: string[] = []) => {
    const reference = await port.create({ botId: `bot-${name}`, cwd, memory: { name: "Ada" } });
    const id = durableConversationId(reference)!;
    if (disabledTools.length) await (await host.open()).commit(async (tx) => { (await tx.doc(BotDoc, id)).disabledTools = [...disabledTools]; }, durableContext);
    const session = await startDurable({ cwd, sessionFile: reference, huiSessionId: `${name}-chat` }, host);
    return { id, session };
  };
  const harness = await host.open();
  const api = (conversationId: ConversationId) => ({
    conversationId, callId: `call-${String(conversationId)}`,
    snapshot: (doc: never, conversation: ConversationId, context: never) => harness.snapshot(doc, conversation, context),
  }) as unknown as ToolExecutionApi;
  const tool = host.botTools.find((candidate) => candidate.name === BOT_ADMIN_TOOL)!;
  return { cwd, host, invocations, bot, api, tool };
}

const textOf = (result: { output?: unknown }) => JSON.stringify(result.output);

test("bot_admin is the bot maker's own tool: only its chat is offered it, and never as a switch", { timeout: 60_000 }, async (t) => {
  const f = await fixture(t);
  assert.ok(f.tool, "in the extension bots' chats select");
  const steve = await f.bot("steve");
  const offered = (await steve.session.inspect()).tools.find((candidate) => candidate.name === BOT_ADMIN_TOOL);
  assert.deepEqual(offered && { name: offered.name, source: offered.source }, { name: BOT_ADMIN_TOOL, source: "HUI" }, "offered by the extension");
  // Another bot's chat goes without it, even though the extension is selected there too.
  const other = await f.bot("ada");
  assert.equal((await other.session.inspect()).tools.some((candidate) => candidate.name === BOT_ADMIN_TOOL), false);
  // Nobody's to turn off: not in the switches its catalog lists, in anyone's chat.
  for (const session of [steve.session, other.session]) {
    assert.equal(session.botOffer().some((tool) => tool.name === BOT_ADMIN_TOOL), false, "never a switch of the Tools & skills page");
  }
  assert.equal((await builtinBotOffer(f.host)).some((tool) => tool.name === BOT_ADMIN_TOOL), false, "and not of the tools every chat has");
  // Its catalog entry is the one `describeTool` gives it, for a chat that is not running here.
  assert.deepEqual(describeTool({ name: BOT_ADMIN_TOOL }, { kind: "bot" }), {
    name: BOT_ADMIN_TOOL, label: "Manage bots", description: "Create and change this HUI's other bots: their profile, soul, tools and skills, archive and restore",
    group: "bots", source: "HUI", powerful: false,
  });
  // An ordinary session never has it.
  const plain = await startDurable({ cwd: f.cwd, huiSessionId: "plain" }, f.host);
  assert.equal((await plain.inspect()).tools.some((candidate) => candidate.name === BOT_ADMIN_TOOL), false);
  // Turned off by hand it leaves the offer, which the gateway's own lists make impossible for the operator to do.
  const off = await f.bot("steve", [BOT_ADMIN_TOOL]);
  assert.equal((await off.session.inspect()).tools.some((candidate) => candidate.name === BOT_ADMIN_TOOL), false);
});

test("the tool asks HUI as the chat's session with what the model gave, and returns what it said", { timeout: 60_000 }, async (t) => {
  const f = await fixture(t, (invocation) => invocation.params["action"] === "create"
    ? { text: "Created @ada (Ada), Analyst, in /bots/ada." }
    : { text: "3 bots: 2 active, 1 archived." });
  const { id } = await f.bot("steve");
  const listed = await f.tool.execute({ action: "list" } as never, f.api(id), BACKGROUND_CONTEXT);
  assert.equal(listed.isError, undefined);
  assert.match(textOf(listed), /3 bots: 2 active, 1 archived\./u);
  const params = { action: "create", name: "Ada", title: "Analyst", soul: "# Who I am\nAda." };
  const created = await f.tool.execute(params as never, f.api(id), BACKGROUND_CONTEXT);
  assert.equal(created.isError, undefined);
  assert.match(textOf(created), /Created @ada \(Ada\), Analyst, in \/bots\/ada\./u);
  // Undefined fields never travel: what the model left out is left out here too.
  assert.deepEqual(f.invocations, [
    { callerSessionId: "steve-chat", action: BOT_ADMIN_TOOL, params: { action: "list" }, runOrigins: [] },
    { callerSessionId: "steve-chat", action: BOT_ADMIN_TOOL, params, runOrigins: [] },
  ], "HUI acts as the chat's session, with what the model gave");
});

test("HUI's refusal is the model's to read, and outside a bot's chat nothing reaches HUI", { timeout: 60_000 }, async (t) => {
  const f = await fixture(t, (invocation) => invocation.params["action"] === "archive"
    ? Promise.reject(new Error("bot_admin archive changes a bot, and this turn was started by the routine \"Nightly\": only the operator's own messages may."))
    : { text: "3 bots: 2 active, 1 archived." });
  assert.ok(f.tool);
  const { id } = await f.bot("steve");
  const refused = await f.tool.execute({ action: "archive", bot: "ada" } as never, f.api(id), BACKGROUND_CONTEXT);
  assert.equal(refused.isError, true, "a refusal is the model's to read and take to the operator");
  assert.match(textOf(refused), /started by the routine \\"Nightly\\"/u, "the gateway's own words, JSON-escaped in the output");
  // A conversation that is nobody's chat reaches nothing.
  const unowned = { conversationId: 7 as unknown as ConversationId, snapshot: async () => undefined } as unknown as ToolExecutionApi;
  const notABot = await f.tool.execute({ action: "list" } as never, unowned, BACKGROUND_CONTEXT);
  assert.equal(notABot.isError, true);
  assert.match(textOf(notABot), /bot_admin is only available in a bot's chat\./u);
  assert.equal(f.invocations.length, 1, "nothing reached HUI from outside a bot's chat");
});
