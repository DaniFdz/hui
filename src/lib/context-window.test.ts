import assert from "node:assert/strict";
import { test } from "vitest";
import { contextBreakdown, type ContextBreakdownRow } from "./context-breakdown.ts";
import {
  CONTEXT_WINDOW_CELLS,
  CONTEXT_WINDOW_FULL,
  CONTEXT_WINDOW_WARN,
  contextWindowCells,
  contextWindowLevel,
  contextWindowPartShare,
  contextWindowRemaining,
  type ContextWindowCell,
} from "./context-window.ts";

function runs(cells: readonly ContextWindowCell[]): Array<[string, number]> {
  const found: Array<[string, number]> = [];
  for (const cell of cells) {
    const last = found.at(-1);
    if (last && last[0] === cell.part) last[1] += 1;
    else found.push([cell.part, 1]);
  }
  return found;
}

test("the field is drawn from a full rectangle of sequential cells", () => {
  const rows = contextBreakdown([
    { id: "system", tokens: 4_200 },
    { id: "tools", tokens: 12_800, count: 12 },
    { id: "toolResults", tokens: 36_700, count: 9 },
    { id: "conversation", tokens: 30_400, count: 22 },
    { id: "summary", tokens: 3_900, count: 1 },
  ], 88_000, 200_000);
  const cells = contextWindowCells(rows, 88_000, 200_000);
  assert.equal(CONTEXT_WINDOW_CELLS, 216);
  assert.equal(cells.length, 216, "the field is always a full rectangle");
  assert.deepEqual(cells.map((cell) => cell.index), Array.from({ length: 216 }, (_, index) => index));
  assert.deepEqual(cells.map((cell) => cell.part).filter((part) => part !== "empty").length, 95);
  assert.deepEqual(runs(cells), [
    ["system", 5],
    ["tools", 14],
    ["toolResults", 39],
    ["conversation", 32],
    ["summary", 5],
    ["empty", 121],
  ]);
});

test("a row too small to earn a cell still gets one, and the used cells stop at the fitted count", () => {
  const rows = contextBreakdown([
    { id: "system", tokens: 1_000 },
    { id: "tools", tokens: 1 },
    { id: "conversation", tokens: 1 },
  ], 3_700, 200_000);
  assert.deepEqual(rows.map((row) => row.tokens), [3_693, 3, 4], "the split fits the reported total");
  const cells = contextWindowCells(rows, 3_700, 200_000);
  assert.equal(cells.length, 216);
  assert.deepEqual(runs(cells), [
    ["system", 2],
    ["tools", 1],
    ["conversation", 1],
    ["empty", 212],
  ], "every part with tokens is visible and the used cells add up to the fitted count");
});

test("a full window gives every part a cell, even the smallest", () => {
  const rows = contextBreakdown([
    { id: "system", tokens: 199_999 },
    { id: "summary", tokens: 1 },
  ], 200_000, 200_000);
  const cells = contextWindowCells(rows, 200_000, 200_000);
  assert.equal(cells.length, 216);
  assert.deepEqual(runs(cells), [["system", 215], ["summary", 1]]);
  assert.equal(cells.some((cell) => cell.part === "empty"), false);
});

test("a context larger than the window fills the whole field", () => {
  const rows = contextBreakdown([
    { id: "system", tokens: 40_000 },
    { id: "conversation", tokens: 260_000 },
  ], 300_000, 200_000);
  const cells = contextWindowCells(rows, 300_000, 200_000);
  assert.equal(cells.length, 216);
  assert.equal(cells.some((cell) => cell.part === "empty"), false);
  assert.deepEqual(runs(cells), [["system", 30], ["conversation", 186]]);
  const plain = contextWindowCells([], 300_000, 200_000);
  assert.equal(plain.length, 216);
  assert.equal(plain.every((cell) => cell.part === "used"), true, "with no rows the whole field is used");
});

test("a token sum too large to divide by still shares the field over its rows", () => {
  // Two finite token counts whose sum overflows to Infinity: the rows share the used cells evenly rather than vanish.
  const rows: ContextBreakdownRow[] = [
    { id: "system", label: "System prompt", tokens: Number.MAX_VALUE, percent: 50 },
    { id: "conversation", label: "Conversation", tokens: Number.MAX_VALUE, percent: 50 },
  ];
  const cells = contextWindowCells(rows, 100_000, 200_000);
  assert.equal(cells.length, 216);
  assert.deepEqual(runs(cells), [["system", 54], ["conversation", 54], ["empty", 108]]);
});

test("without rows the field marks the used share of the window", () => {
  const cells = contextWindowCells([], 100_000, 200_000);
  assert.equal(cells.length, 216);
  assert.equal(cells.filter((cell) => cell.part === "used").length, 108);
  assert.equal(cells.filter((cell) => cell.part === "empty").length, 108);
  assert.deepEqual(runs(cells), [["used", 108], ["empty", 108]]);
  const speck = contextWindowCells([], 1, 200_000);
  assert.equal(speck.filter((cell) => cell.part === "used").length, 1, "a context with tokens is still visible");
  const idle = contextWindowCells([], 0, 200_000);
  assert.equal(idle.every((cell) => cell.part === "empty"), true);
});

test("a field needs a window and a whole number of cells", () => {
  assert.deepEqual(contextWindowCells([], 1_000, 0), []);
  assert.deepEqual(contextWindowCells([], 1_000, -1), []);
  assert.deepEqual(contextWindowCells([], 1_000, Number.NaN), []);
  assert.deepEqual(contextWindowCells([], 1_000, 2_000, { cells: 0 }), []);
  assert.deepEqual(contextWindowCells([], 1_000, 2_000, { cells: 2.5 }), []);
  assert.deepEqual(contextWindowCells([], 1_000, 2_000, { cells: Number.NaN }), []);
  const few = contextWindowCells([], 1_000, 2_000, { cells: 10 });
  assert.equal(few.length, 10);
  assert.deepEqual(few.map((cell) => cell.index), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(contextWindowCells([], Number.NaN, 2_000).filter((cell) => cell.part === "used"), []);
  // More rows than cells fills the field with the rows that fit, never past it.
  const crowdedRows = contextBreakdown([
    { id: "system", tokens: 1 },
    { id: "tools", tokens: 1 },
    { id: "conversation", tokens: 1 },
    { id: "summary", tokens: 1 },
  ], 4, 4);
  const crowded = contextWindowCells(crowdedRows, 4, 4, { cells: 2 });
  assert.equal(crowded.length, 2);
  assert.deepEqual(runs(crowded), [["system", 1], ["tools", 1]]);
});

test("the warning level steps at 80 and 95 percent", () => {
  assert.equal(CONTEXT_WINDOW_WARN, 0.8);
  assert.equal(CONTEXT_WINDOW_FULL, 0.95);
  assert.equal(contextWindowLevel(79.9), "normal");
  assert.equal(contextWindowLevel(80), "warn");
  assert.equal(contextWindowLevel(94.9), "warn");
  assert.equal(contextWindowLevel(95), "full");
  assert.equal(contextWindowLevel(Number.NaN), "normal");
  assert.equal(contextWindowLevel(null), "normal");
  assert.equal(contextWindowLevel(undefined), "normal");
});

test("the caption says what is left, or that the window is full", () => {
  assert.equal(contextWindowRemaining(44, 88_000, 200_000), "112k left");
  assert.equal(contextWindowRemaining(87.8, 175_600, 200_000), "24.4k left");
  assert.equal(contextWindowRemaining(95, 190_000, 200_000), "Window full");
  assert.equal(contextWindowRemaining(99, 220_000, 200_000), "Window full");
  assert.equal(contextWindowRemaining(100, 200_000, 200_000), "Window full");
  assert.equal(contextWindowRemaining(40, null, 200_000), "Occupancy unavailable");
  assert.equal(contextWindowRemaining(40, undefined, 200_000), "Occupancy unavailable");
  assert.equal(contextWindowRemaining(40, 88_000, 0), "Occupancy unavailable");
  assert.equal(contextWindowRemaining(40, 88_000, -1), "Occupancy unavailable");
  assert.equal(contextWindowRemaining(40, 88_000, Number.NaN), "Occupancy unavailable");
});

test("a part's share is its rounded percent of the window", () => {
  assert.equal(contextWindowPartShare(108_600, 200_000), 54);
  assert.equal(contextWindowPartShare(4_200, 200_000), 2);
  assert.equal(contextWindowPartShare(260_000, 200_000), 130);
  assert.equal(contextWindowPartShare(4_200, 0), 0);
  assert.equal(contextWindowPartShare(4_200, -1), 0);
  assert.equal(contextWindowPartShare(Number.NaN, 200_000), 0);
});
