/**
 * The `triggers` tool's schema against the calls the model is told it may make: a filter key cleared with `null` (or
 * `false`) reaches HUI as the model wrote it, and the tool offers no `test` — a sample event skips the cooldown and the
 * hourly cap, so in a trigger's own turn it would wake the bot without end.
 */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test, type TestContext } from "vitest";
import type { ConversationId, ToolExecutionApi } from "@earendil-works/pi-durable";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Value } from "typebox/value";
import { normalizeSettings } from "../hui-settings.ts";
import type { AgentToolInvocation } from "../agent-tools/bridge.ts";
import type { BotMemory } from "./memory.ts";

// HUI's configuration directory is resolved at import time, and PI finds skills in ~/.agents/skills: never the operator's own.
const root = await mkdtemp(join(tmpdir(), "hui-bot-triggers-tool-home-"));
process.env["HOME"] = root;
process.env["XDG_CONFIG_HOME"] = join(root, "config");
afterAll(() => rm(root, { recursive: true, force: true }));
const { DurableHost, durableContext } = await import("../runtimes/durable-host.ts");
const { startDurable, durableConversationId } = await import("../runtimes/durable.ts");
const { BotDoc } = await import("./durable.ts");
const { durableBotConversations } = await import("./conversations.ts");
const { createDurableBots } = await import("./durable-access.ts");
const { TRIGGERS_TOOL, TRIGGER_TOOL_ACTIONS } = await import("./durable-triggers.ts");
type DurableHost = import("../runtimes/durable-host.ts").DurableHost;

function fakeMemory(): BotMemory {
  return {
    enable: async () => {}, configure: async () => {}, disable: async () => {}, purge: async () => {}, status: async () => undefined,
    view: async () => "", zoom: async () => "", html: async () => "", subscribe: () => () => {},
  };
}

/** A real host; no request reaches a model, so its provider is never contacted. */
async function fixture(t: TestContext, answer: (invocation: AgentToolInvocation) => unknown = () => ({ text: "You have no triggers." })) {
  const dir = await mkdtemp(join(tmpdir(), "hui-bot-triggers-tool-"));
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
  host.configureDurableBots(createDurableBots(host, {}));
  t.onTestFinished(async () => {
    await host.close().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });
  const port = durableBotConversations(host, fakeMemory());
  const bot = async (huiSessionId: string) => {
    const reference = await port.create({ botId: `bot-${huiSessionId}`, cwd, memory: { name: "Ada" } });
    const id = durableConversationId(reference)!;
    await (await host.open()).commit(async (tx) => { (await tx.doc(BotDoc, id)).disabledTools = []; }, durableContext);
    const session = await startDurable({ cwd, sessionFile: reference, huiSessionId }, host);
    return { id, session };
  };
  const harness = await host.open();
  const api = (conversationId: ConversationId) => ({
    conversationId, callId: `call-${String(conversationId)}`,
    snapshot: (doc: never, conversation: ConversationId, context: never) => harness.snapshot(doc, conversation, context),
  }) as unknown as ToolExecutionApi;
  const tool = host.botTools.find((candidate) => candidate.name === TRIGGERS_TOOL)!;
  return { cwd, host, invocations, bot, api, tool };
}

const textOf = (result: { output?: unknown }) => JSON.stringify(result.output);

/** What one param's schema allows as its value: a union of literals, in whichever shape the schema writes it. */
function literals(schema: unknown): string[] {
  const field = schema as { const?: unknown; enum?: unknown; anyOf?: unknown[]; oneOf?: unknown[] } | undefined;
  if (typeof field?.const === "string") return [field.const];
  if (Array.isArray(field?.enum)) return field.enum.filter((value): value is string => typeof value === "string");
  return [...field?.anyOf ?? [], ...field?.oneOf ?? []].flatMap((option) => literals(option));
}

test("the triggers tool takes no test action, and its schema accepts a filter key cleared with null", { timeout: 60_000 }, async (t) => {
  const f = await fixture(t);
  assert.deepEqual(TRIGGER_TOOL_ACTIONS.toSorted(), ["add", "list", "remove", "rotate", "update"], "a sample event skips the cooldown and the cap: it stays the operator's route");
  const schema = (f.tool.parameters ?? {}) as { properties?: Record<string, unknown> };
  assert.deepEqual(literals(schema.properties?.["action"]).toSorted(), ["add", "list", "remove", "rotate", "update"]);

  // Every filter key the description says null clears is one the schema lets through as null: TypeBox refuses what it
  // does not declare, so a call it advertised would come back as an invalid argument before HUI ever saw it.
  const clears = [
    { action: "update", trigger: "Reviews", filter: { prLinks: null } },
    { action: "update", trigger: "Reviews", filter: { bots: null } },
    { action: "update", trigger: "Reviews", filter: { external: null } },
    { action: "update", trigger: "Reviews", filter: { match: null } },
    { action: "update", trigger: "Reviews", filter: { match: { field: "fields.channel", op: "equals", value: "C0123" }, prLinks: true, bots: false, external: true } },
    { action: "add", name: "Reviews", filter: { prLinks: true } },
  ];
  for (const args of clears) assert.equal(Value.Check(f.tool.parameters as never, args), true, JSON.stringify(args));
  assert.equal(Value.Check(f.tool.parameters as never, { action: "add", name: "Reviews", filter: { prLinks: "yes" } }), false, "and nothing else sneaks through");
  assert.equal(Value.Check(f.tool.parameters as never, { action: "test", trigger: "Reviews" }), false, "the tool has no test action");
});

test("a filter key given null reaches HUI as the model wrote it, never dropped on the way", { timeout: 60_000 }, async (t) => {
  const f = await fixture(t, () => ({ text: 'Updated the trigger "Reviews" (id t1): Listener · Any event · cooldown 5 min · on · never fired · added by you.' }));
  const { id } = await f.bot("ada-chat");
  const params = { action: "update", trigger: "Reviews", filter: { prLinks: null, match: null } };
  const result = await f.tool.execute(params as never, f.api(id), BACKGROUND_CONTEXT);
  assert.equal(result.isError, undefined);
  assert.match(textOf(result), /Updated the trigger/u);
  assert.deepEqual(f.invocations, [{ callerSessionId: "ada-chat", action: TRIGGERS_TOOL, params, runOrigins: [] }], "the nulls ride along, for HUI to clear the filter's keys with");
});
