import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import {
  MAX_CONVERSATION_BYTES, MAX_STORED_OUTPUT_CHARS, READ_LIMIT, SPILL_THRESHOLD_CHARS, ToolOutputStore, clipHead, outputLines,
  readToolOutputLines, searchToolOutput, spillableText, storedOutputPreview, toolOutputSpillHook,
} from "./tool-outputs.ts";

const LONG = "0123456789abcdef".repeat(1_100); // 17,600 chars, over the spill threshold

test("only a large successful top-level text bash or read result is spilled", () => {
  const result = (text: string, extra: Record<string, unknown> = {}) => ({ output: [{ type: "text" as const, text }], isError: false, ...extra }) as never;
  assert.equal(spillableText("bash", {} as never, result(LONG)), LONG);
  assert.equal(spillableText("read", {} as never, result(LONG)), LONG);
  assert.equal(spillableText("bash", { parent: { taskId: 1, callId: "c" } } as never, result(LONG)), undefined, "a codemode script keeps its structured output");
  assert.equal(spillableText("grep", {} as never, result(LONG)), undefined, "other tools are untouched");
  assert.equal(spillableText("bash", {} as never, result(LONG, { isError: true })), undefined, "errors keep their text");
  assert.equal(spillableText("bash", {} as never, result("small")), undefined);
  assert.equal(spillableText("bash", {} as never, { output: [{ type: "text", text: LONG }, { type: "image", data: "eA==", mimeType: "image/png" }], isError: false } as never), undefined, "mixed content is left alone");
  assert.equal(spillableText("bash", {} as never, result("x".repeat(MAX_STORED_OUTPUT_CHARS + 1))), undefined);
  assert.equal(spillableText("bash", {} as never, result(LONG, { details: "not an object" })), undefined);
  assert.equal(spillableText("bash", {} as never, { output: [], isError: false } as never), undefined);
});

test("the preview names the handle, shows a bounded head and tail, and never splits a surrogate pair", () => {
  const text = `HEAD-${"a".repeat(10_000)}-MIDDLE-MARKER-${"b".repeat(10_000)}-TAIL`;
  const preferences = { handle: "out_0123456789abcdef", chars: text.length, lines: outputLines(text).length };
  const preview = storedOutputPreview("bash", text, preferences);
  assert.match(preview, /Handle: out_0123456789abcdef/u);
  assert.match(preview, /\nHEAD-/u);
  assert.match(preview, /-TAIL\n/u);
  assert.match(preview, /chars omitted/u);
  assert.match(preview, /tool_output/u);
  assert.ok(!preview.includes("MIDDLE-MARKER"), "the middle of the output is not in the preview");
  assert.ok(preview.length < SPILL_THRESHOLD_CHARS, "the preview is far smaller than the spill threshold");
  const emoji = "😀".repeat(9_000);
  const emojiPreview = storedOutputPreview("read", emoji, { handle: "out_fedcba9876543210", chars: emoji.length, lines: 1 });
  assert.doesNotMatch(emojiPreview, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u);
  assert.equal(clipHead("a😀b", 2), "a");
});

test("search finds lines case-insensitively with bounded excerpts and an honest total", () => {
  const text = ["alpha", "Beta NEEDLE here", "gamma", "needle again " + "z".repeat(500), "last"].join("\n");
  const search = searchToolOutput(text, "needle", 1);
  assert.equal(search.totalMatches, 2);
  assert.equal(search.totalLines, 5);
  assert.equal(search.matches.length, 1);
  assert.equal(search.matches[0]!.line, 2);
  assert.equal(search.matches[0]!.text, "Beta NEEDLE here");
  assert.equal(searchToolOutput(text, "neither", 5).totalMatches, 0);
  const long = searchToolOutput(text, "needle", 5).matches[1]!;
  assert.ok(long.text.length <= 242, `excerpt is bounded (${long.text.length})`);
  assert.ok(long.text.includes("…"), "a clipped excerpt says so");
  assert.ok(long.text.toLowerCase().includes("needle"));
});

test("read returns a bounded line range and names the next offset", () => {
  const text = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`).join("\n");
  const first = readToolOutputLines(text, 1, 3);
  assert.deepEqual(first, { startLine: 1, endLine: 3, nextOffset: 4, text: "line 1\nline 2\nline 3", truncated: false });
  const last = readToolOutputLines(text, 99, 10);
  assert.deepEqual(last, { startLine: 99, endLine: 100, text: "line 99\nline 100", truncated: false });
  const big = readToolOutputLines("x".repeat(READ_LIMIT.chars + 10) + "\nafter", 1, 5);
  assert.equal(big.text.length, READ_LIMIT.chars);
  assert.equal(big.truncated, true);
  assert.equal(big.startLine, 1);
  assert.equal(big.endLine, 1);
  assert.equal(big.nextOffset, 2);
  const many = readToolOutputLines(Array.from({ length: 500 }, () => "y".repeat(100)).join("\n"), 1, 200);
  assert.equal(many.truncated, true);
  assert.ok(many.text.length <= READ_LIMIT.chars);
  assert.ok(many.nextOffset !== undefined && many.nextOffset > 1);
});

test("the store keeps handles per conversation and evicts within the conversation cap", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-tool-output-store-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const store = new ToolOutputStore(join(dir, "outputs"), { maxConversationBytes: 700 });
  const one = await store.write(7, "first ".repeat(50));
  const two = await store.write(7, "second ".repeat(50));
  await utimes(join(dir, "outputs", "7", `${one.handle}.txt`), new Date(1_000), new Date(1_000));
  await utimes(join(dir, "outputs", "7", `${two.handle}.txt`), new Date(2_000), new Date(2_000));
  assert.equal(await store.read(7, one.handle), "first ".repeat(50));
  assert.equal(await store.read(7, two.handle), "second ".repeat(50));
  assert.equal(await store.read(8, one.handle), undefined, "another conversation cannot read the handle");
  assert.equal(await store.read(7, "out_ffffffffffffffff"), undefined);
  assert.equal(await store.read(7, "../7"), undefined);
  assert.equal(await store.read(7, `${one.handle}.txt`), undefined);
  await assert.rejects(() => store.write("7/../8", "x"));
  const three = await store.write(7, "third ".repeat(50));
  // The cap is 700 bytes and each entry is 300 bytes: the newest survives and the oldest is gone.
  assert.equal(await store.read(7, three.handle), "third ".repeat(50));
  assert.equal(await store.read(7, one.handle), undefined);
  const files = await readdir(join(dir, "outputs", "7"));
  assert.ok(files.every((name) => /^out_[0-9a-f]{16}\.txt$/u.test(name)));
  assert.ok((await stat(join(dir, "outputs", "7", `${three.handle}.txt`))).isFile());
  assert.equal(MAX_CONVERSATION_BYTES, 4 * 1024 * 1024);
});

test("the hook replaces an eligible result with the preview and leaves the full text in the store", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "hui-tool-output-hook-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const store = new ToolOutputStore(join(dir, "outputs"));
  const registration = toolOutputSpillHook(store);
  const afterTool = (registration.handlers as { afterTool: (call: unknown, result: unknown, api: unknown) => Promise<unknown> }).afterTool;
  const full = `START ${"m".repeat(20_000)} END`;
  const replaced = await afterTool(
    { id: "call-1", name: "bash", arguments: { command: "fixture" } },
    { output: [{ type: "text", text: full }], isError: false, details: { truncated: false } },
    { conversationId: 7 },
  ) as { output: { type: string; text: string }[]; details: { truncated: boolean; huiOutput: { handle: string; chars: number; lines: number } } };
  assert.match(replaced.output[0]!.text, /\[HUI stored this bash result: 20,010 chars, 1 line\. Handle: out_[0-9a-f]{16}\]/u);
  assert.equal(replaced.details.truncated, false, "existing details are kept");
  assert.equal(replaced.details.huiOutput.chars, full.length);
  assert.equal(await store.read(7, replaced.details.huiOutput.handle), full);
  assert.equal(await afterTool(
    { id: "call-2", name: "bash", arguments: {}, parent: { taskId: "t", callId: "c" } },
    { output: [{ type: "text", text: full }], isError: false },
    { conversationId: 7 },
  ), undefined, "a nested call is left to its script");
  assert.equal(await afterTool(
    { id: "call-3", name: "bash", arguments: {} },
    { output: [{ type: "text", text: full }], isError: true },
    { conversationId: 7 },
  ), undefined, "an error is kept as it is");
  const failed = new ToolOutputStore(join(dir, "missing-file"));
  await writeFile(join(dir, "missing-file"), "not a directory");
  const failing = (toolOutputSpillHook(failed).handlers as { afterTool: (call: unknown, result: unknown, api: unknown) => Promise<unknown> }).afterTool;
  assert.equal(await failing(
    { id: "call-4", name: "bash", arguments: {} },
    { output: [{ type: "text", text: full }], isError: false },
    { conversationId: 7 },
  ), undefined, "a store failure leaves the result as it was");
});
