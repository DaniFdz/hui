/**
 * `tool_output` over a real spilled-output store: search and read of the caller's own stored output, bounded range and
 * excerpt answers, and refusals for another conversation's handle, an evicted or malformed handle, a session on a
 * worker and a non-Durable session. The caller is always the bound HUI session, never a tool argument.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import type { DurableHost } from "../runtimes/durable-host.ts";
import { ToolOutputStore } from "../runtimes/tool-outputs.ts";
import { toolOutput, ToolOutputError } from "./tool-outputs.ts";

async function fixture(t: { onTestFinished(fn: () => Promise<void>): void }) {
  const dir = await mkdtemp(join(tmpdir(), "hui-tool-output-tool-"));
  const store = new ToolOutputStore(join(dir, "outputs"));
  const text = Array.from({ length: 300 }, (_, index) => `line ${index + 1}${index === 149 ? " NEEDLE_FOUND here" : ""}`).join("\n");
  const stored = await store.write(7, text);
  const other = await store.write(8, "another conversation's output NEEDLE_FOUND too\n");
  const records = [
    { id: "alpha", tool: "durable", piSessionFile: "durable:7" },
    { id: "beta", tool: "durable", piSessionFile: "durable:8" },
    { id: "remote", tool: "durable", piSessionFile: "durable:7", worker: "laptop" },
    { id: "legacy", tool: "pi", piSessionFile: "/tmp/pi-session.jsonl" },
  ];
  const options = {
    readRegistry: (async () => records) as unknown as typeof import("../sessions/sessions.ts").readRegistry,
    durableHost: (() => ({ toolOutputs: store })) as unknown as () => DurableHost,
  };
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return { store, stored, other, options, text };
}

test("search reads the caller's own stored output and bounds matches and excerpts", async (t) => {
  const f = await fixture(t);
  const result = await toolOutput("alpha", { action: "search", handle: f.stored.handle, query: "needle_found" }, f.options) as {
    handle: string; query: string; totalLines: number; totalChars: number; matches: { line: number; text: string }[]; totalMatches: number; more: boolean;
  };
  assert.equal(result.handle, f.stored.handle);
  assert.equal(result.query, "needle_found");
  assert.equal(result.totalLines, 300);
  assert.equal(result.totalChars, f.text.length);
  assert.equal(result.totalMatches, 1);
  assert.deepEqual(result.matches, [{ line: 150, text: "line 150 NEEDLE_FOUND here" }]);
  assert.equal(result.more, false);
  const none = await toolOutput("alpha", { action: "search", handle: f.stored.handle, query: "absent" }, f.options) as { matches: unknown[]; totalMatches: number; more: boolean };
  assert.deepEqual({ matches: none.matches, totalMatches: none.totalMatches, more: none.more }, { matches: [], totalMatches: 0, more: false });
});

test("read returns a bounded line range, a next offset and a truncation flag, and refuses past the end", async (t) => {
  const f = await fixture(t);
  const one = await toolOutput("alpha", { action: "read", handle: f.stored.handle, offset: 149, limit: 3 }, f.options) as {
    handle: string; startLine: number; endLine: number; totalLines: number; totalChars: number; text: string; truncated: boolean; nextOffset?: number;
  };
  assert.equal(one.startLine, 149);
  assert.equal(one.endLine, 151);
  assert.equal(one.totalLines, 300);
  assert.equal(one.text, "line 149\nline 150 NEEDLE_FOUND here\nline 151");
  assert.equal(one.truncated, false);
  assert.equal(one.nextOffset, 152);
  const last = await toolOutput("alpha", { action: "read", handle: f.stored.handle, offset: 299, limit: 10 }, f.options) as { endLine: number; nextOffset?: number };
  assert.equal(last.endLine, 300);
  assert.equal(last.nextOffset, undefined);
  await assert.rejects(
    () => toolOutput("alpha", { action: "read", handle: f.stored.handle, offset: 301 }, f.options),
    (error: unknown) => error instanceof ToolOutputError && /offset 301 is past the end of the stored output \(300 lines\)/u.test(error.message),
  );
});

test("tool_output refuses malformed calls and outputs outside the caller's conversation", async (t) => {
  const f = await fixture(t);
  const rejects = (caller: string, params: Record<string, unknown>, message: RegExp) =>
    assert.rejects(() => toolOutput(caller, params, f.options), (error: unknown) => error instanceof ToolOutputError && message.test(error.message));
  await rejects("alpha", { action: "explode", handle: f.stored.handle }, /Unknown tool_output action: explode/u);
  await rejects("alpha", { action: "search", handle: "not-a-handle", query: "x" }, /handle must be the stored-output handle/u);
  await rejects("alpha", { action: "search", handle: f.stored.handle, query: "x" }, /query must be text of 2 to 200 characters/u);
  await rejects("alpha", { action: "search", handle: f.stored.handle, query: "needle", limit: 21 }, /limit must be a whole number from 1 to 20/u);
  await rejects("alpha", { action: "read", handle: f.stored.handle, offset: 0 }, /offset must be a whole number/u);
  await rejects("alpha", { action: "read", handle: f.stored.handle, limit: 201 }, /limit must be a whole number from 1 to 200/u);
  await rejects("missing", { action: "read", handle: f.stored.handle }, /Conversation no longer exists/u);
  await rejects("remote", { action: "read", handle: f.stored.handle }, /runs on laptop; its stored tool outputs are read there/u);
  await rejects("legacy", { action: "read", handle: f.stored.handle }, /has no stored tool outputs/u);
  await rejects("alpha", { action: "read", handle: f.other.handle }, /No stored tool output for handle/u);
  await rejects("alpha", { action: "read", handle: "out_ffffffffffffffff" }, /No stored tool output for handle/u);
});
