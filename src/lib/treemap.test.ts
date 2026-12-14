import assert from "node:assert/strict";
import { test } from "vitest";
import { buildContextTiles, layoutTreemap } from "./treemap.ts";

test("squarified treemap tiles the full 100x100 box without overlap", () => {
  const rects = layoutTreemap([
    { id: "a", value: 40 },
    { id: "b", value: 30 },
    { id: "c", value: 20 },
    { id: "d", value: 10 },
  ]);
  assert.equal(rects.length, 4);
  const area = rects.reduce((sum, r) => sum + r.width * r.height, 0);
  assert(Math.abs(area - 10_000) < 0.5, `total area fills 100x100 (got ${area})`);
  for (const r of rects) {
    assert(r.x >= -0.01 && r.y >= -0.01 && r.x + r.width <= 100.01 && r.y + r.height <= 100.01);
  }
});

test("buildContextTiles splits tool outputs by file/command and appends the Free tile", () => {
  const tiles = buildContextTiles(
    [
      { id: "system", label: "System prompt", tokens: 18_000, percent: 9 },
      { id: "toolResults", label: "Tool outputs", tokens: 60_000, percent: 30, detail: "2 outputs" },
      { id: "conversation", label: "Conversation", tokens: 42_000, percent: 21, detail: "8 messages" },
    ],
    [
      { kind: "tool", id: "t1", name: "read", args: { path: "src/views/home.ts" }, output: "a".repeat(4_000) },
      { kind: "tool", id: "t2", name: "bash", args: { command: "npm test" }, output: "b".repeat(2_000) },
    ],
    80_000,
    200_000,
  );
  assert.deepEqual(tiles.map((t) => t.label), ["System prompt", "home.ts", "npm test", "Conversation", "Free"]);
  assert.equal(tiles.find((t) => t.label === "home.ts")?.tokens, 40_000);
  assert.equal(tiles.find((t) => t.label === "npm test")?.tokens, 20_000);
  assert.equal(tiles.find((t) => t.kind === "free")?.tokens, 80_000);
});

test("buildContextTiles deduplicates repeated tool IDs and guards non-finite windows", () => {
  const tiles = buildContextTiles(
    [{ id: "toolResults", label: "Tool outputs", tokens: 10_000, percent: 5 }],
    [
      { kind: "tool", id: "dup", name: "read", args: { path: "a.ts" }, output: "aaaa" },
      { kind: "tool", id: "dup", name: "read", args: { path: "b.ts" }, output: "bbbb" },
    ],
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
  );
  assert.equal(tiles.length, 2);
  assert.notEqual(tiles[0]!.id, tiles[1]!.id);
  for (const t of tiles) {
    assert(Number.isFinite(t.x) && Number.isFinite(t.y) && Number.isFinite(t.width) && Number.isFinite(t.height));
  }
});
