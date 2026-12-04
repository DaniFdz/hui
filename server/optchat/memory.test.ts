import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "vitest";
import type { Summarize, Timers } from "./compactor.ts";
import { OptChatMemory, type OptChatOptions } from "./memory.ts";
import { Store } from "./store.ts";
import { localDateTime } from "./text.ts";
import { PLACEHOLDER } from "./tree.ts";

/** The memories each test opened, closed before its directory is removed. */
const opened = new WeakMap<TestContext, OptChatMemory[]>();

async function directory(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "hui-optchat-memory-"));
  // Closes the test's memories itself before removing the directory, whatever order cleanups run in: a memory
  // still saving its view while the directory is removed fails the rm with ENOTEMPTY.
  t.onTestFinished(async () => {
    for (const memory of opened.get(t) ?? []) await memory.close();
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function open(t: TestContext, dir: string, options: Partial<OptChatOptions> = {}): Promise<OptChatMemory> {
  const memory = await OptChatMemory.open(dir, { name: "Grok", summarize: refuse, ...options });
  opened.set(t, [...(opened.get(t) ?? []), memory]);
  t.onTestFinished(() => memory.close());
  return memory;
}

function until(memory: OptChatMemory, done: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    if (done()) { resolve(); return; }
    const off = memory.onChange(() => { if (done()) { off(); resolve(); } });
  });
}

const refuse: Summarize = async () => { throw new Error("no model call expected"); };
/** A deterministic 32-byte line for any request. */
const digest: Summarize = async (request) => `summary ${createHash("sha256").update(JSON.stringify(request.messages)).digest("hex").slice(0, 24)}`;
const never: Summarize = (_request, signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));

test("a tool result keeps CAP characters, head and tail; other messages stay whole", { timeout: 10_000 }, async (t) => {
  const memory = await open(t, await directory(t), { cap: 100 });
  const long = `HEAD${"x".repeat(1_000)}TAIL`;
  assert.equal(await memory.append("echo", long), 0);
  assert.equal(await memory.append("user", long), 1);
  const echo = memory.message(0)!;
  assert(echo.text.length <= 100 && echo.text.startsWith("HEAD") && echo.text.endsWith("TAIL"), echo.text);
  assert.match(echo.text, /\n\[\d+ characters cut\]\n/u);
  assert.equal(echo.size, Buffer.byteLength(`echo: ${echo.text}`));
  assert.equal(memory.message(1)!.text, long);
});

test("zoom and date answer in the spec's formats, and refuse lines that do not exist", { timeout: 10_000 }, async (t) => {
  let now = new Date(2026, 9, 5, 19, 9, 33);
  const memory = await open(t, await directory(t), { now: () => now });
  await memory.append("user", "first line\nsecond line", { entry: 3, part: 0 });
  now = new Date(2026, 9, 5, 19, 10, 0);
  for (const [kind, text] of [["talk", "done"], ["tool", "read {\"path\":\"a\"}"], ["echo", "a\nb"]] as const) await memory.append(kind, text);
  await until(memory, () => memory.status().pending === 0);
  assert.equal(memory.zoom(0, 1), "0+0|user: first line\nsecond line", "a message whole, newlines kept");
  assert.equal(memory.zoom(0, 2), "0+1|user: first line second line\n1+1|talk: done", "the two lines under it, one per line");
  assert.equal(memory.zoom(0, 4), `0+2|user: first line second line talk: done\n2+2|tool: read {"path":"a"} echo: a b`);
  for (const [id, n] of [[1, 2], [0, 3], [0, 8], [4, 1], [-1, 1], [2, 0]] as const) assert.equal(memory.zoom(id, n), `No line ${id}+${n}.`);
  assert.equal(memory.date(0), localDateTime(new Date(2026, 9, 5, 19, 9, 33)));
  assert.equal(memory.date(3), localDateTime(new Date(2026, 9, 5, 19, 10, 0)));
  assert.deepEqual([memory.date(4), memory.date(-1), memory.date(1.5)], ["No message 4.", "No message -1.", "No message 1.5."]);
  assert.deepEqual(memory.message(0)!.src, { entry: 3, part: 0 });

  const pending = await open(t, await directory(t), { summarize: never, node: 16 });
  await pending.append("user", "far too long for sixteen bytes");
  await pending.append("talk", "also too long for it");
  assert.equal(pending.zoom(0, 2), `0+1|${PLACEHOLDER}\n1+1|${PLACEHOLDER}`, "lines not summarized yet say so");
});

test("search answers from the log, newest first, and never changes it", { timeout: 10_000 }, async (t) => {
  const memory = await open(t, await directory(t), { summarize: never });
  await memory.append("user", "the deploy window is Tuesdays");
  await memory.append("talk", "Noted.");
  await memory.append("echo", "deploys: Tuesdays\nfridays: frozen");
  assert.equal(memory.search("tuesdays"), [
    `2 lines mention "tuesdays", newest first:`,
    `2+1|echo: deploys: Tuesdays fridays: frozen`,
    `0+1|user: the deploy window is Tuesdays`,
  ].join("\n"));
  assert.equal(memory.search("Tuesdays", 1), [`1 line mentions "Tuesdays", newest first:`, `2+1|echo: deploys: Tuesdays fridays: frozen`, `[at most 1 shown]`].join("\n"));
  assert.equal(memory.search("nothing"), `No line mentions "nothing" in the chat.`);
  assert.equal(memory.search("  "), "No word to search for.");
  assert.equal(memory.status().messages, 3, "a search reads the log and appends nothing to it");
});

/** Message `i` of a synthetic chat: every third one too long to be its own line. */
const chatText = (i: number) => i % 3 === 0 ? `message ${i} ${"long ".repeat(12)}` : `a short message, number ${i}`;
const chatKind = (i: number) => i % 2 ? "talk" as const : "user" as const;

// A view folded again from the log differs from the live one wherever a batch met unbuilt parents or placeholders, and
// every cached prefix dies with it: the memory saves its views and a reopen loads them as they were.
test("a reopen loads both views as the memory left them, byte for byte, even where a fold would differ", { timeout: 20_000 }, async (t) => {
  const dir = await directory(t);
  // The summaries wait until the test releases them: batches run while lines are placeholders and parents unbuilt.
  const held: (() => void)[] = [];
  const slow: Summarize = (request, signal) => new Promise((resolve) => { held.push(() => resolve(digest(request, signal))); });
  const memory = await OptChatMemory.open(dir, { name: "Grok", summarize: slow, node: 40, view: 320, context: 200 });
  for (let i = 0; i < 60; i++) {
    await memory.append(chatKind(i), chatText(i));
    // Every fourth message lets the summaries so far through, so the views fill with lines built at odd moments.
    if (i % 4 === 3) { while (held.length) held.shift()!(); await new Promise((resolve) => setImmediate(resolve)); }
  }
  while (memory.status().pending) { while (held.length) held.shift()!(); await new Promise((resolve) => setImmediate(resolve)); }
  const view = memory.view();
  const parts = memory.parts();
  const compaction = memory.compaction();
  assert(parts.some(([l]) => l >= 3), "old lines cover many messages");
  assert(compaction.parts.length < parts.length, "the compaction view is the chat view merged further");
  await memory.close();
  const saved = JSON.parse(await readFile(join(dir, "view.json"), "utf8")) as { version: number; chat: { parts: unknown; batch: boolean } };
  assert.deepEqual([saved.version, saved.chat.parts], [1, parts]);
  const reports: string[] = [];
  const reopened = await open(t, dir, { summarize: refuse, node: 40, view: 320, context: 200, report: (problem) => reports.push(problem) });
  assert.equal(reopened.view(), view, "the same bytes: the next turn reads its prefix from the cache");
  assert.deepEqual([reopened.parts(), reopened.compaction()], [parts, compaction]);
  assert.equal(reports.join("\n"), "", "nothing folded, nothing to report");
  assert.deepEqual(reopened.status(), { messages: 60, built: reopened.status().built, pending: 0, viewBytes: reopened.status().viewBytes, viewLines: parts.length, usage: { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } });
  await reopened.close();
  // Without the file the views are folded from message 0 with every node built: other views, and a diagnostic.
  await rm(join(dir, "view.json"));
  const folded = await open(t, dir, { summarize: refuse, node: 40, view: 320, context: 200, report: (problem) => reports.push(problem) });
  assert.match(reports.join("\n"), /folded the views of .* again from message 0: view\.json is missing/u);
  assert.notEqual(folded.view(), view, "a fold does not give back the live view");
});

test("a saved view behind the log gets the messages logged after it appended, as they were live", { timeout: 20_000 }, async (t) => {
  const dir = await directory(t);
  const options = { name: "Grok", summarize: digest, node: 40, view: 4_000, context: 1_000 };
  const memory = await OptChatMemory.open(dir, options);
  const built = () => until(memory, () => memory.status().pending === 0);
  for (let i = 0; i < 30; i++) { await memory.append(chatKind(i), chatText(i)); await built(); }
  await memory.close();
  await copyFile(join(dir, "view.json"), join(dir, "behind.json"));
  const live = await open(t, dir, { ...options });
  const head = live.parts();
  for (let i = 30; i < 40; i++) { await live.append(chatKind(i), chatText(i)); await until(live, () => live.status().pending === 0); }
  assert.deepEqual(live.parts(), [...head, ...Array.from({ length: 10 }, (_, k) => [0, 30 + k] as const)], "under the high mark: appends only");
  const view = live.view();
  const compaction = live.compaction();
  await live.close();
  // A crash lost the last saves: the file stops at message 30, the log at 40.
  await copyFile(join(dir, "behind.json"), join(dir, "view.json"));
  const reports: string[] = [];
  const reopened = await open(t, dir, { ...options, summarize: refuse, report: (problem) => reports.push(problem) });
  assert.deepEqual([reopened.view(), reopened.compaction(), reports], [view, compaction, []]);
  await reopened.close();
  assert.deepEqual((JSON.parse(await readFile(join(dir, "view.json"), "utf8")) as { chat: { parts: unknown } }).chat.parts, reopened.parts(), "and saved again");
});

test("a missing or invalid view file is folded again from the log, saved, and reported", { timeout: 20_000 }, async (t) => {
  const dir = await directory(t);
  const options = { name: "Grok", summarize: digest, node: 40, view: 400, context: 200 };
  const memory = await OptChatMemory.open(dir, options);
  for (let i = 0; i < 24; i++) { await memory.append(chatKind(i), chatText(i)); await until(memory, () => memory.status().pending === 0); }
  await memory.close();
  const good = JSON.parse(await readFile(join(dir, "view.json"), "utf8")) as { version: number; chat: { parts: [number, number][]; batch: boolean }; compaction: { parts: [number, number][]; batch: boolean } };
  assert(good.chat.parts.some(([l]) => l > 0), "some lines merged");
  const variants: [string, string, RegExp][] = [
    ["not JSON", "{\"version\": 1, \"chat\":", /view\.json is not valid JSON/u],
    ["another version", JSON.stringify({ ...good, version: 2 }), /view\.json has no version 1/u],
    ["a malformed part", JSON.stringify({ ...good, chat: { ...good.chat, parts: [[0, -1], ...good.chat.parts.slice(1)] } }), /chat view holds a malformed part/u],
    ["a gap", JSON.stringify({ ...good, chat: { ...good.chat, parts: good.chat.parts.filter((_, k) => k !== 1) } }), /chat view does not tile the chat/u],
    ["past the log", JSON.stringify({ ...good, chat: { ...good.chat, parts: [...good.chat.parts, [0, 24]] }, compaction: { ...good.compaction, parts: [...good.compaction.parts, [0, 24]] } }), /chat view covers 25 messages, but the log holds 24/u],
    ["views of different lengths", JSON.stringify({ ...good, compaction: { ...good.compaction, parts: good.compaction.parts.slice(0, -1) } }), /its views cover 24 and \d+ messages/u],
    ["no batch state", JSON.stringify({ ...good, compaction: { parts: good.compaction.parts } }), /compaction view is malformed/u],
  ];
  for (const [name, text, problem] of variants) {
    await writeFile(join(dir, "view.json"), text);
    const reports: string[] = [];
    const reopened = await open(t, dir, { ...options, summarize: refuse, report: (report) => reports.push(report) });
    assert.match(reports.join("\n"), problem, name);
    assert.deepEqual(reopened.parts(), good.chat.parts, `${name}: folded again, here to the same view since every node was built live`);
    await reopened.close();
    const rewritten = JSON.parse(await readFile(join(dir, "view.json"), "utf8")) as typeof good;
    assert.deepEqual([rewritten.version, rewritten.chat.parts], [1, good.chat.parts], `${name}: saved again`);
  }
  // A new memory has nothing to fold and nothing to report.
  const fresh: string[] = [];
  const empty = await open(t, await directory(t), { ...options, report: (report) => fresh.push(report) });
  assert.deepEqual([empty.parts(), fresh], [[], []]);
});

// Its appends wait on fsyncs, which a busy machine slows down: it keeps the suite's limit rather than one of its own.
test("the compaction view stays between its low and high marks, and merges whenever the chat view batches", async (t) => {
  const contexts: string[] = [];
  const summarize: Summarize = async (request, signal) => { contexts.push(request.messages[0]!.content[0] as string); return `${await digest(request, signal)} ${"z".repeat(360)}`; };
  const memory = await open(t, await directory(t), { summarize, view: 64_000, context: 32_000 });
  let chatSize = 0;
  let filled = false;
  let chatBatches = 0;
  for (let i = 0; i < 700; i++) {
    // 250-450 byte lines: each its own leaf, and two of them need a model call to merge.
    await memory.append(chatKind(i), `message ${i} ${"w".repeat(240 + ((i * 37) % 200))}`);
    await until(memory, () => memory.status().pending === 0);
    const { size } = memory.compaction();
    const { viewBytes } = memory.status();
    assert(size <= 32_000, `message ${i}: ${size} bytes, past the high mark`);
    if (size > 16_000) filled = true;
    else if (filled) assert(size > 16_000 - 1_024, `message ${i}: a batch stops just under the low mark, not at ${size}`);
    if (viewBytes < chatSize) {
      chatBatches++;
      // Down to its low mark, then the new message's line replaced its placeholder.
      assert(size <= 16_000 + 512, `message ${i}: the chat view batched, so the compaction view merged too, yet holds ${size} bytes`);
    }
    chatSize = viewBytes;
  }
  assert(filled && chatBatches >= 2, String(chatBatches));
  assert(contexts.length > 100);
  for (const context of contexts) assert(Buffer.byteLength(context) <= 32_000 + 20 + 400, `a compaction context of ${Buffer.byteLength(context)} bytes`);
});

test("a reopened backlog bounds every model context even while missing parents keep its view oversized", { timeout: 20_000 }, async (t) => {
  const dir = await directory(t);
  const { store } = await Store.open(dir, { now: () => new Date(), report: assert.fail });
  for (let i = 0; i < 30; i++) {
    const text = `message ${i} ${"x".repeat(100)}`;
    await store.appendMessage({ i, kind: "user", text, size: Buffer.byteLength(`user: ${text}`), date: new Date().toISOString() });
    const summary = `summary ${i} ${"y".repeat(70)}`;
    await store.appendNode({ l: 0, i, text: summary, size: Buffer.byteLength(summary) });
  }
  const tail = `message 30 ${"x".repeat(100)}`;
  await store.appendMessage({ i: 30, kind: "user", text: tail, size: Buffer.byteLength(`user: ${tail}`), date: new Date().toISOString() });
  await store.close();
  const contexts: string[] = [];
  let releaseMerges!: () => void;
  const held = new Promise<void>((resolve) => { releaseMerges = resolve; });
  let leafStarted!: () => void;
  const leaf = new Promise<void>((resolve) => { leafStarted = resolve; });
  const memory = await open(t, dir, {
    node: 64, context: 300, jobs: 2,
    summarize: async (request, signal) => {
      const blocks = request.messages[0]!.content as readonly string[];
      contexts.push(blocks[0]!);
      if (blocks[1]!.includes("Compress this message")) leafStarted();
      else await new Promise<void>((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        void held.then(() => { signal.removeEventListener("abort", abort); resolve(); });
      });
      return "merged";
    },
  });
  await leaf;
  releaseMerges();
  await until(memory, () => memory.status().pending === 0);
  assert(contexts.some((context) => context.includes("[Context shortened to fit the memory budget.]")), "the oversized persisted view reached a real compactor request");
  for (const context of contexts) {
    assert(Buffer.byteLength(context) <= 300 + Buffer.byteLength("<chat>\n\n</chat>"), `${Buffer.byteLength(context)} bytes`);
    assert(!context.includes(PLACEHOLDER), "no request reads an unbuilt summary");
  }
  assert.equal(memory.message(0)?.text, `message 0 ${"x".repeat(100)}`, "the full history stays intact");
});

test("a partial block carries built summaries and the log lines of the rest, and never a placeholder", { timeout: 10_000 }, async (t) => {
  const memory = await open(t, await directory(t), { summarize: never });
  // Short enough to be its own line without a model call, then a message that waits for its summary.
  await memory.append("user", "first line\nsecond line");
  const long = `a message far too long to be its own line ${"y".repeat(600)}`;
  await memory.append("talk", long);
  await until(memory, () => memory.status().built === 1);
  assert.equal(memory.settled(2), false);
  const partial = memory.partial(2);
  assert.deepEqual([partial.raw, partial.dropped], [1, 0]);
  const lines = partial.text.split("\n");
  assert.deepEqual([lines[0], lines.at(-1)], ["<chat>", "</chat>"]);
  assert.equal(lines.length, 4, "a summary and one line per message: nothing from the log carries a newline in");
  assert.equal(lines[1], "0+1|user: first line second line", "a built summary, flattened as the view renders it");
  assert(lines[2]!.startsWith("1+1|talk: a message far too long to be its own line yyy"), lines[2]!);
  assert(lines[2]!.includes("characters cut"), "a raw line is cut at a summary's size, like the line that replaces it");
  assert(!partial.text.includes(PLACEHOLDER), "no request carries the placeholder");
  assert.equal(await memory.zoom(1, 1), `1+0|talk: ${long}`, "the raw line names a message zoom opens whole");
  assert.equal(memory.partial(1).text, "<chat>\n0+1|user: first line second line\n</chat>", "only what is before the input, as the freeze has it");
});

test("a partial block keeps the newest raw lines within its budget and names the ones it left out", { timeout: 10_000 }, async (t) => {
  const memory = await open(t, await directory(t), { summarize: never, node: 32 });
  for (let i = 0; i < 5; i++) await memory.append("user", `message ${i} ${"x".repeat(60)}`);
  assert.deepEqual([memory.partial(5).raw, memory.partial(5).dropped], [5, 0], "nothing to drop while the block fits");
  const bounded = memory.partial(5, 200);
  assert(bounded.dropped > 0 && bounded.raw > 0, `${bounded.raw} raw, ${bounded.dropped} left out`);
  assert(Buffer.byteLength(bounded.text) <= 200, `${Buffer.byteLength(bounded.text)} bytes`);
  const lines = bounded.text.split("\n");
  assert.deepEqual([lines[0], lines.at(-1)], ["<chat>", "</chat>"]);
  const markers = lines.filter((line) => /not summarized yet and left out/u.test(line));
  assert.equal(markers.length, 1, "one marker for the drop");
  assert.match(markers[0]!, /^\[\d+ earlier messages not summarized yet and left out to fit the memory budget; zoom\(0, 1\) reads each one whole\.\]$/u);
  assert(markers[0]!.startsWith(`[${bounded.dropped} earlier messages`), markers[0]!);
  assert.equal(lines.indexOf(markers[0]!), 1, "the marker stands where the first line left out was");
  const kept = lines.slice(2, -1).map((line) => Number(/^(\d+)\+/u.exec(line)![1]));
  assert.deepEqual(kept, Array.from({ length: bounded.raw }, (_, k) => 5 - bounded.raw + k), "the newest raw lines are the ones kept");
});

test("status says the compactor is building now, and nothing while it is idle", { timeout: 10_000 }, async (t) => {
  let release!: (text: string) => void;
  const gate: Summarize = () => new Promise((resolve) => { release = resolve; });
  const memory = await open(t, await directory(t), { summarize: gate, node: 16 });
  assert.equal(memory.status().waiting, undefined, "nothing is building yet");
  const changes: string[] = [];
  memory.onChange(() => changes.push(JSON.stringify(memory.status().waiting ?? false)));
  await memory.append("user", "far too long for sixteen bytes");
  assert.equal(memory.status().waiting, true);
  release("short");
  await until(memory, () => memory.status().waiting === undefined);
  assert.equal(memory.status().waiting, undefined);
  assert(changes.includes("true") && changes.at(-1) === "false", changes.join(","));
  await memory.append("user", "another one too long for it");
  assert.equal(memory.status().waiting, true, "the next message builds too");
  await memory.close();
  await assert.rejects(() => memory.append("user", "after close"), /closed/u);
});

test("status says a retried node is building again", { timeout: 10_000 }, async (t) => {
  const timers: (() => void)[] = [];
  const fake: Timers = { set: (callback) => { timers.push(callback); return callback; }, clear: (handle) => { timers.splice(timers.indexOf(handle as () => void), 1); } };
  let release!: (text: string) => void;
  let calls = 0;
  const memory = await open(t, await directory(t), {
    timers: fake, retryMs: 60_000, node: 16,
    summarize: () => {
      calls++;
      return calls === 1 ? Promise.reject(new Error("provider down")) : new Promise((resolve) => { release = resolve; });
    },
  });
  await memory.append("user", "far too long for sixteen bytes");
  await until(memory, () => memory.status().failing !== undefined);
  assert.equal(memory.status().waiting, undefined, "nothing builds while it cools down");
  const changes: (true | undefined)[] = [];
  memory.onChange(() => changes.push(memory.status().waiting));
  timers.shift()!();
  assert.equal(memory.status().waiting, true, "the retry builds again");
  assert.deepEqual(changes, [true], "and the status it changes is announced");
  release("short");
  await until(memory, () => memory.status().failing === undefined);
  await memory.close();
});

test("the browse page shows the view, every message and each level, escaped", { timeout: 10_000 }, async (t) => {
  const memory = await open(t, await directory(t));
  await memory.append("user", "<script>alert('x')</script> & more");
  await memory.append("talk", "ok");
  await until(memory, () => memory.status().pending === 0);
  const page = memory.html();
  assert(page.startsWith("<!doctype html>"));
  assert(!page.includes("<script>"), "nothing from the log is markup");
  assert(page.includes("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; more"));
  for (const heading of ["View · 2 lines", "ROOT · 2 messages", "Level 0 · 2 nodes", "Level 1 · 1 nodes"]) assert(page.includes(heading), heading);
  assert(page.includes("<b>0+2</b>") || page.includes("<b>0+1</b>"));
});

test("what the compactor spent is kept beside the log, and counted again after a reopen", { timeout: 15_000 }, async (t) => {
  const dir = await directory(t);
  const spend: Summarize = async () => ({ text: "short line", usage: { input: 10, output: 5, cacheRead: 1, cacheWrite: 2, cost: 0.5 } });
  const first = await OptChatMemory.open(dir, { name: "Grok", summarize: spend, node: 16 });
  await first.append("user", "a message far too long for sixteen bytes");
  await until(first, () => first.status().usage.calls === 1 && first.status().pending === 0);
  const spent = { calls: 1, input: 10, output: 5, cacheRead: 1, cacheWrite: 2, cost: 0.5 };
  assert.deepEqual(first.status().usage, spent);
  await first.close();
  assert.deepEqual(JSON.parse(await readFile(join(dir, "usage.json"), "utf8")), { version: 1, usage: spent }, "the file holds the total, not the last call");

  const reopened = await open(t, dir, { summarize: spend, node: 16 });
  assert.deepEqual(reopened.status().usage, spent, "a restart counts the same total, not zero");
  await reopened.append("user", "another message far too long for it");
  await until(reopened, () => reopened.status().usage.calls > spent.calls && reopened.status().pending === 0);
  const grown = reopened.status().usage;
  assert(grown.calls > spent.calls, `${grown.calls} calls, was ${spent.calls}`);
  assert.deepEqual([grown.input, grown.output, grown.cost], [grown.calls * 10, grown.calls * 5, grown.calls * 0.5], "each call adds its own tokens and cost to the saved total");
});

test("a usage file that cannot be used is reported, starts from zero, and is replaced", { timeout: 10_000 }, async (t) => {
  const dir = await directory(t);
  await writeFile(join(dir, "usage.json"), "{ not json");
  const reports: string[] = [];
  const memory = await OptChatMemory.open(dir, { name: "Grok", summarize: refuse, report: (problem) => reports.push(problem) });
  assert.match(reports.join("\n"), /usage\.json is not valid JSON/u);
  assert.deepEqual(memory.status().usage, { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
  await memory.close();
  assert.deepEqual(JSON.parse(await readFile(join(dir, "usage.json"), "utf8")), { version: 1, usage: { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 } }, "the bad file is replaced, so the next open reads a good one");
});

test("a memory that has bought no summary keeps no usage file and reports nothing", { timeout: 10_000 }, async (t) => {
  const reports: string[] = [];
  const dir = await directory(t);
  const memory = await open(t, dir, { summarize: refuse, report: (problem) => reports.push(problem) });
  await memory.append("user", "hi");
  await memory.close();
  assert.deepEqual(reports, []);
  assert.equal(existsSync(join(dir, "usage.json")), false, "nothing spent, nothing to keep");
});
