import assert from "node:assert/strict";
import { test } from "vitest";
import { compactTokens, contextBreakdown } from "./context-breakdown.ts";

test("the breakdown fits its estimated parts to the measured total", () => {
  const rows = contextBreakdown([
    { id: "system", tokens: 60 },
    { id: "tools", tokens: 30, count: 2 },
    { id: "conversation", tokens: 10, count: 4 },
    { id: "summary", tokens: 0 },
  ], 1_000, 10_000);
  assert.deepEqual(rows.map((row) => row.id), ["system", "tools", "conversation"], "a part with no tokens has no row");
  assert.deepEqual(rows.map((row) => row.tokens), [600, 300, 100]);
  assert.deepEqual(rows.map((row) => row.label), ["System prompt", "Tool definitions", "Conversation"]);
  assert.deepEqual(rows.map((row) => row.detail), [undefined, "2 tools", "4 messages"]);
  assert.deepEqual(rows.map((row) => row.percent), [6, 3, 1], "each share is of the whole window");
});

test("rounding never gives more than the total it fits, in the order the parts come", () => {
  const rows = contextBreakdown([
    { id: "system", tokens: 1 }, { id: "tools", tokens: 1 }, { id: "conversation", tokens: 1 },
  ], 10, 100);
  assert.deepEqual(rows.map((row) => row.tokens), [3, 4, 3]);
  const tiny = contextBreakdown([
    { id: "system", tokens: 1 }, { id: "tools", tokens: 1 }, { id: "conversation", tokens: 1 }, { id: "summary", tokens: 1 },
  ], 2, 100);
  assert.deepEqual(tiny.map((row) => row.tokens).reduce((sum, tokens) => sum + tokens, 0), 2, "four equal parts of a two-token total still add up");
});

test("a memory chat names its view of the chat, not a conversation", () => {
  const rows = contextBreakdown([{ id: "system", tokens: 1 }, { id: "memory", tokens: 3 }], 400, 1_000);
  assert.deepEqual(rows.map((row) => row.label), ["System prompt", "Memory view"]);
  assert.deepEqual(rows.map((row) => row.detail), [undefined, undefined]);
});

test("a context holding more than the window keeps each row's share of the bar", () => {
  const rows = contextBreakdown([{ id: "system", tokens: 1 }, { id: "conversation", tokens: 1 }], 150_000, 100_000);
  assert.deepEqual(rows.map((row) => row.percent), [50, 50], "half the bar each, not three quarters");
});

test("tool outputs get their own label and count", () => {
  const rows = contextBreakdown([
    { id: "system", tokens: 20 },
    { id: "toolResults", tokens: 50, count: 3 },
    { id: "conversation", tokens: 30, count: 1 },
  ], 1_000, 10_000);
  assert.deepEqual(rows.map((row) => [row.id, row.label, row.detail, row.tokens]), [
    ["system", "System prompt", undefined, 200],
    ["toolResults", "Tool outputs", "3 outputs", 500],
    ["conversation", "Conversation", "1 message", 300],
  ]);
});

test("without a measured total or any estimate there is no breakdown", () => {
  assert.deepEqual(contextBreakdown([{ id: "system", tokens: 5 }], 0, 1_000), []);
  assert.deepEqual(contextBreakdown([{ id: "system", tokens: 0 }], 100, 1_000), []);
  assert.deepEqual(contextBreakdown([], 100, 1_000), []);
});

test("compactTokens transitions cleanly to millions without 1000k rounding artifacts", () => {
  assert.equal(compactTokens(999_999), "1.0m");
  assert.equal(compactTokens(Number.NaN), "0");
});
