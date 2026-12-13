/**
 * `session_transcript` over a real Durable store: that a conversation finds the turns its compaction dropped as well as
 * the ones the summary kept, that it finds nothing of another conversation and cannot read its ids, that an excerpt
 * stays short and `more` is honest, that a scan stops at its newest turns and says so with `partial`, that a read is
 * capped, and that a missing record and a conversation on a worker are refused. The reader itself is
 * `runtimes/transcript-search.ts`; `runtimes/durable.test.ts` proves the same tool reaches HUI from a Durable session.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, test, type TestContext } from "vitest";
import type { Message } from "@earendil-works/pi-ai";
import { AssistantEntry, CompactionEntry, UserEntry, type EntryDraft } from "@earendil-works/pi-durable";

// HUI's configuration directory is resolved at import time, and PI finds skills in ~/.agents/skills: never read the
// operator's own.
const root = await mkdtemp(join(tmpdir(), "hui-session-transcript-home-"));
process.env["HOME"] = root;
process.env["XDG_CONFIG_HOME"] = join(root, "config");
afterAll(() => rm(root, { recursive: true, force: true }));
const { DurableHost, durableContext } = await import("../runtimes/durable-host.ts");
const { createDurableBots } = await import("../bots/durable-access.ts");
const { normalizeSettings } = await import("../hui-settings.ts");
const { READ_LIMIT, SEARCH_LIMIT, sessionTranscript, SessionTranscriptError } = await import("./session-transcript.ts");
const { SCAN_TURNS } = await import("../runtimes/transcript-search.ts");
type DurableHost = import("../runtimes/durable-host.ts").DurableHost;

const LONG_ANSWER = `LONG_ANSWER ${"the relay log repeats itself. ".repeat(400)}DEEP_MARKER ${"and it goes on. ".repeat(20)}`;

const user = (text: string, at = 1): Message => ({ role: "user", content: [{ type: "text", text }], timestamp: at }) as Message;
const assistant = (text: string, at = 2): Message =>
  ({ role: "assistant", content: [{ type: "text", text }], api: "anthropic-messages", provider: "hui-e2e", model: "fixture", stopReason: "stop", usage: {}, timestamp: at }) as unknown as Message;
const wrapped = (summary: string) => `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${summary}\n</summary>`;

/** This conversation's own turns, the id each one carries, and the two conversations' records in HUI's registry. */
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "hui-session-transcript-"));
  const agentDir = join(dir, "agent");
  const cwd = join(dir, "workspace");
  await mkdir(agentDir);
  await mkdir(cwd);
  await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: { "hui-e2e": {
    baseUrl: "http://127.0.0.1:9", api: "anthropic-messages", apiKey: "fixture-key", models: [{
      id: "fixture", name: "fixture", reasoning: true, input: ["text"], contextWindow: 200_000, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }],
  } } }));
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "hui-e2e", defaultModel: "fixture" }));
  const piFile = join(dir, "pi-session.jsonl");
  await writeFile(piFile, [
    { type: "session", version: 3, id: "pi-1", timestamp: new Date().toISOString(), cwd },
    { type: "message", id: "p1", parentId: null, timestamp: new Date().toISOString(),
      message: { role: "user", content: [{ type: "text", text: "PI_VAULT the old key is in the drawer." }], timestamp: 1 } },
    { type: "message", id: "p2", parentId: "p1", timestamp: new Date().toISOString(),
      message: { role: "assistant", content: [{ type: "text", text: "PI_ANSWER noted." }], timestamp: 2, api: "anthropic-messages",
        provider: "hui-e2e", model: "fixture", stopReason: "stop" } },
  ].map((line) => JSON.stringify(line)).join("\n") + "\n");
  const host: DurableHost = new DurableHost({
    dir: join(dir, "store"), agentDir, resume: false,
    readSettings: async () => normalizeSettings(undefined),
    invokeTool: async () => ({ ok: true }),
    lookupCaller: async () => undefined,
  });
  host.configureDurableBots(createDurableBots(host, {}));
  t.onTestFinished(async () => {
    await host.close().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });

  const harness = await host.open();
  /** One conversation whose turns are known by name, so a test can search and read them. */
  const conversation = async (turns: Array<(ids: Record<string, string>) => EntryDraft>) => {
    const ids: Record<string, string> = {};
    let next = 0;
    const created = await harness.createConversation({
      ownership: { kind: "ownerless" },
      agent: { cwd },
      init: async (tx, conversationId) => {
        for (const draft of turns) ids[String(next++)] = String((await tx.appendEntry(conversationId, draft(ids))).id);
      },
    }, durableContext);
    return { id: created.id, ids };
  };

  const now = new Date().toISOString();
  const record = (id: string, piSessionFile: string, extra: Record<string, unknown> = {}) =>
    ({ id, title: id, tool: "durable", cwd, createdAt: now, updatedAt: now, piSessionFile, ...extra });
  // The registry grows as a test needs another conversation: a record added later keeps the ones before it.
  const sessions: Record<string, unknown>[] = [];
  const write = async (more: Record<string, unknown>[]) => {
    sessions.push(...more);
    await mkdir(join(root, "config", "hui"), { recursive: true });
    await writeFile(join(root, "config", "hui", "sessions.json"), JSON.stringify({ version: 2, groups: [], sessions }));
  };

  // The caller's own conversation: two turns a compaction drops, the turn it keeps, its summary, a long answer, and six
  // turns that match one phrase.
  const own = await conversation([
    (_ids) => ({ kind: UserEntry.kind, model: [user("The FLUX capacitor is wired behind the seat.")] }),
    (_ids) => ({ kind: AssistantEntry.kind, model: [assistant("Noted: the flux capacitor sits behind the seat.")] }),
    (_ids) => ({ kind: UserEntry.kind, model: [user("COMPACT_KEPT the deployment window is Thursday.")] }),
    (ids) => ({ kind: CompactionEntry.kind, model: [user(wrapped("The seat and the capacitor were discussed."))], head: ids["2"]!, data: { reason: "manual" } }),
    (_ids) => ({ kind: AssistantEntry.kind, model: [assistant(LONG_ANSWER)] }),
    ...Array.from({ length: 6 }, (_, index) => (_ids: Record<string, string>): EntryDraft =>
      ({ kind: UserEntry.kind, model: [user(`REPEAT_MARKER ${index + 1}: a line of this turn.`)] })),
  ]);
  // Another conversation of this gateway, which this one must never read.
  const other = await conversation([
    (_ids) => ({ kind: UserEntry.kind, model: [user("Only BETA_VAULT mentions the OBSIDIAN code.")] }),
  ]);
  await write([
    record("alpha-chat", `durable:${own.id}`),
    record("beta-chat", `durable:${other.id}`),
    record("worker-chat", `durable:${other.id}`, { worker: "laptop" }),
    // A session still on PI's own file, which the same tool reads where it is stored.
    record("pi-chat", piFile),
  ]);

  const call = (callerSessionId: string, params: Record<string, unknown>) => sessionTranscript(callerSessionId, params, { durableHost: () => host });
  return { host, own, other, call, conversation, record, write };
}

const id = (f: Awaited<ReturnType<typeof fixture>>, index: number) => f.own.ids[String(index)]!;

test("a compacted conversation finds the turns its summary dropped, and the ones it kept", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  // Newest first: the answer about the capacitor is newer than the turn that asked for it, and both are older than the
  // summary that dropped them.
  const dropped = await f.call("alpha-chat", { action: "search", query: "flux capacitor" }) as { query: string; matches: { id: string; role: string; excerpt: string }[]; more: boolean };
  assert.equal(dropped.query, "flux capacitor");
  assert.deepEqual(dropped.matches.map(({ id, role }) => ({ id, role })), [
    { id: id(f, 1), role: "assistant" },
    { id: id(f, 0), role: "user" },
  ], "the two turns before the summary's head");
  assert.equal(dropped.matches[1]?.excerpt, "The FLUX capacitor is wired behind the seat.");
  assert.equal(dropped.more, false);

  const kept = await f.call("alpha-chat", { action: "search", query: "deployment window" }) as { matches: { id: string; role: string }[] };
  assert.deepEqual(kept.matches.map(({ id, role }) => ({ id, role })), [{ id: id(f, 2), role: "user" }], "the turn the summary kept");
  // The summary itself is no turn to read back: it is what says the rest is still there.
  assert.deepEqual((await f.call("alpha-chat", { action: "search", query: "were discussed" }) as { matches: unknown[] }).matches, []);
});

test("it reads only its own conversation: another's phrase is not found and its ids are not readable", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.call("alpha-chat", { action: "search", query: "OBSIDIAN" }), { query: "OBSIDIAN", matches: [], more: false, partial: false });
  // The other conversation does hold it, so the empty answer is about whose transcript this is.
  const theirs = await f.call("beta-chat", { action: "search", query: "OBSIDIAN" }) as { matches: { id: string; role: string; excerpt: string }[] };
  assert.deepEqual(theirs.matches.map(({ role, excerpt }) => ({ role, excerpt })), [{ role: "user", excerpt: "Only BETA_VAULT mentions the OBSIDIAN code." }]);
  const otherTurn = theirs.matches[0]!.id;
  await assert.rejects(f.call("alpha-chat", { action: "read", id: otherTurn }), /No turn \d+ in this conversation's transcript/u);
  assert.equal((await f.call("beta-chat", { action: "read", id: otherTurn }) as { text: string }).text, "Only BETA_VAULT mentions the OBSIDIAN code.");
});

test("excerpts stay short and `more` says older matching turns exist", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  const found = await f.call("alpha-chat", { action: "search", query: "REPEAT_MARKER" }) as { matches: { id: string; excerpt: string }[]; more: boolean };
  assert.equal(found.matches.length, SEARCH_LIMIT.default, "the default limit");
  assert.equal(found.more, true, "six turns match, five came back");
  assert.deepEqual(found.matches.map(({ id }) => id), [10, 9, 8, 7, 6].map((index) => id(f, index)), "newest first");
  const all = await f.call("alpha-chat", { action: "search", query: "REPEAT_MARKER", limit: 6 }) as { matches: unknown[]; more: boolean };
  assert.deepEqual([all.matches.length, all.more], [6, false], "every match returned: nothing older is left");

  // A match inside a long turn is excerpted around, not printed whole.
  const long = await f.call("alpha-chat", { action: "search", query: "DEEP_MARKER" }) as { matches: { excerpt: string }[] };
  const excerpt = long.matches[0]!.excerpt;
  assert.ok(excerpt.length <= 160, `excerpt length ${excerpt.length}`);
  assert.ok(excerpt.startsWith("…") && excerpt.endsWith("…"), excerpt);
  assert.match(excerpt, /DEEP_MARKER and it goes on\./u);
});

test("a read returns the whole turn, or 4000 characters and says it truncated", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  const short = await f.call("alpha-chat", { action: "read", id: id(f, 0) }) as { id: string; role: string; text: string; truncated: boolean };
  assert.deepEqual(short, { id: id(f, 0), role: "user", text: "The FLUX capacitor is wired behind the seat.", truncated: false });

  const long = await f.call("alpha-chat", { action: "read", id: id(f, 4) }) as { role: string; text: string; truncated: boolean };
  assert.equal(long.role, "assistant");
  assert.equal(long.text.length, READ_LIMIT);
  assert.equal(long.truncated, true);
  assert.ok(LONG_ANSWER.startsWith(long.text), "the turn from its first character");
});

test("an unknown action, a short query and an unknown id are refused", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.call("alpha-chat", { action: "list" }), /Unknown session_transcript action: list/u);
  await assert.rejects(f.call("alpha-chat", { action: "search", query: "   " }), /query must be text/u);
  await assert.rejects(f.call("alpha-chat", { action: "search", query: " a " }), /at least 2 characters/u);
  await assert.rejects(f.call("alpha-chat", { action: "search", query: "flux", limit: 11 }), /limit must be a whole number from 1 to 10/u);
  await assert.rejects(f.call("alpha-chat", { action: "read", id: "999999" }), /No turn 999999/u);
  await assert.rejects(f.call("alpha-chat", { action: "read" }), /id must be text/u);
  assert.ok(new SessionTranscriptError("x") instanceof Error);
});

test("a search reads the newest turns only and says so with `partial`, and a read reaches no further", { timeout: 120_000 }, async (t) => {
  const f = await fixture(t);
  // A short conversation is searched whole, so nothing about it is partial.
  const whole = await f.call("alpha-chat", { action: "search", query: "flux capacitor" }) as { partial: boolean };
  assert.equal(whole.partial, false, "the scan reached the start of this conversation");

  // A conversation longer than one call reads: its oldest turn is out of reach and its newest three are not.
  const length = SCAN_TURNS + 5;
  const long = await f.conversation(Array.from({ length }, (_, index) => (_ids: Record<string, string>): EntryDraft => ({
    kind: UserEntry.kind,
    model: [user(index === 0 ? "DEEP_START the very first turn of a long conversation." : index >= length - 3 ? `EDGE_MARKER turn ${index}.` : `turn ${index} of a long conversation.`)],
  })));
  await f.write([f.record("long-chat", `durable:${long.id}`)]);
  const newest = Array.from({ length: 3 }, (_, offset) => long.ids[String(length - 1 - offset)]!);

  // The turn at the very start is behind the bound, so it was not searched at all, and the answer says so.
  const oldest = await f.call("long-chat", { action: "search", query: "DEEP_START" }) as { matches: unknown[]; more: boolean; partial: boolean };
  assert.deepEqual(oldest.matches, []);
  assert.deepEqual([oldest.more, oldest.partial], [false, true], "nothing matched in what was read, and older turns were left unread");

  // The newest turns are still found, and the scan still stopped at the bound: `partial` is about the scan, not a match.
  const edge = await f.call("long-chat", { action: "search", query: "EDGE_MARKER" }) as { matches: { id: string; role: string }[]; more: boolean; partial: boolean };
  assert.deepEqual(edge.matches.map(({ id, role }) => ({ id, role })), newest.map((id) => ({ id, role: "user" })), "newest first");
  assert.deepEqual([edge.more, edge.partial], [false, true]);

  // A read scans the same turns: the id a search could not have returned is not found, the newest ones are.
  await assert.rejects(f.call("long-chat", { action: "read", id: long.ids["0"] }), /No turn \d+ in this conversation's transcript/u);
  assert.equal((await f.call("long-chat", { action: "read", id: newest[0]! }) as { text: string }).text, `EDGE_MARKER turn ${length - 1}.`);

  // A call the operator stopped before it read anything is partial too: nothing about the conversation was searched.
  const stopped = await sessionTranscript("alpha-chat", { action: "search", query: "flux" }, { durableHost: () => f.host, signal: AbortSignal.abort() });
  assert.deepEqual(stopped, { query: "flux", matches: [], more: false, partial: true });
});

test("a session still on PI's own file reads where it is stored", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  const found = await f.call("pi-chat", { action: "search", query: "PI_VAULT" }) as { matches: { id: string; role: string; excerpt: string }[]; more: boolean };
  assert.deepEqual(found.matches, [{ id: "p1", role: "user", excerpt: "PI_VAULT the old key is in the drawer." }]);
  assert.deepEqual(await f.call("pi-chat", { action: "read", id: "p2" }), { id: "p2", role: "assistant", text: "PI_ANSWER noted.", truncated: false });
});

test("a conversation nobody has a record for, and one on a remote worker, are refused", { timeout: 30_000 }, async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.call("nobody", { action: "search", query: "flux" }), /Conversation no longer exists\./u);
  await assert.rejects(f.call("worker-chat", { action: "search", query: "flux" }), /This conversation runs on laptop; its transcript cannot be read here\./u);
});
