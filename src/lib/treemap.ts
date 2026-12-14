/**
 * Pure 2D squarified treemap layout and Context Map tile builder: splits a session's context breakdown (including
 * individual large tool outputs from the transcript plus free headroom) into near-square percentage rectangles that
 * glide smoothly when context grows or compacts.
 */
import type { ContextBreakdownRow } from "./context-breakdown.ts";
import type { TraceInputEntry } from "./agent-trace.ts";

export type TreemapItem = { id: string; value: number };
export type TreemapRect = { id: string; x: number; y: number; width: number; height: number };

export type ContextTileKind = ContextBreakdownRow["id"] | "free";

export type ContextMapTile = {
  id: string;
  kind: ContextTileKind;
  label: string;
  sublabel?: string;
  tokens: number;
  percent: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

function worstRatio(row: readonly number[], side: number): number {
  if (!row.length || side <= 0) return Number.POSITIVE_INFINITY;
  const sum = row.reduce((a, b) => a + b, 0);
  if (sum <= 0) return Number.POSITIVE_INFINITY;
  const max = Math.max(...row);
  const min = Math.min(...row);
  const s2 = sum * sum;
  const w2 = side * side;
  return Math.max((w2 * max) / s2, s2 / (w2 * min));
}

/** Squarified treemap layout over `[0, 100] x [0, 100]` in percentages with zero overlap. */
export function layoutTreemap(items: readonly TreemapItem[]): TreemapRect[] {
  const positive = items.filter((item) => item.value > 0);
  if (!positive.length) return [];
  const total = positive.reduce((sum, item) => sum + item.value, 0);
  const totalArea = 100 * 100;
  const scaled = positive
    .map((item) => ({ id: item.id, area: (item.value / total) * totalArea }))
    .sort((a, b) => b.area - a.area);

  const rects: TreemapRect[] = [];
  let x = 0;
  let y = 0;
  let w = 100;
  let h = 100;
  let i = 0;

  while (i < scaled.length) {
    const shortSide = Math.min(w, h);
    const row = [scaled[i]!];
    const rowAreas = [scaled[i]!.area];
    i += 1;

    while (i < scaled.length) {
      const candidate = scaled[i]!;
      const nextAreas = [...rowAreas, candidate.area];
      if (worstRatio(nextAreas, shortSide) <= worstRatio(rowAreas, shortSide)) {
        row.push(candidate);
        rowAreas.push(candidate.area);
        i += 1;
      } else {
        break;
      }
    }

    const rowSum = rowAreas.reduce((a, b) => a + b, 0);
    if (w >= h) {
      const colW = h > 0 ? rowSum / h : 0;
      let cy = y;
      for (const item of row) {
        const itemH = colW > 0 ? item.area / colW : 0;
        rects.push({ id: item.id, x, y: cy, width: colW, height: itemH });
        cy += itemH;
      }
      x += colW;
      w = Math.max(0, w - colW);
    } else {
      const rowH = w > 0 ? rowSum / w : 0;
      let cx = x;
      for (const item of row) {
        const itemW = rowH > 0 ? item.area / rowH : 0;
        rects.push({ id: item.id, x: cx, y, width: itemW, height: rowH });
        cx += itemW;
      }
      y += rowH;
      h = Math.max(0, h - rowH);
    }
  }

  return rects;
}

function shortToolName(entry: Extract<TraceInputEntry, { kind: "tool" }>): string {
  const args = entry.args && typeof entry.args === "object" ? entry.args as Record<string, unknown> : undefined;
  if (typeof args?.["path"] === "string") {
    const seg = args["path"].split("/").filter(Boolean).at(-1);
    if (seg) return seg;
  }
  if (typeof args?.["command"] === "string") {
    const cmd = args["command"].replace(/\s+/gu, " ").trim();
    return cmd.length > 22 ? `${cmd.slice(0, 21)}…` : cmd;
  }
  return entry.name;
}

/**
 * Turns context breakdown rows + transcript tool outputs + remaining free tokens into positioned 2D treemap tiles.
 * Gives very small non-zero categories a modest layout weight floor so tiles stay readable even when context is <5% full,
 * while always reporting exact token counts and percentages.
 */
export function buildContextTiles(
  rows: readonly ContextBreakdownRow[],
  transcript: readonly TraceInputEntry[],
  remaining: number,
  windowSize: number,
): ContextMapTile[] {
  const denom = Math.max(windowSize, rows.reduce((s, r) => s + r.tokens, 0) + Math.max(0, remaining), 1);
  type Draft = { id: string; kind: ContextTileKind; label: string; sublabel?: string; tokens: number; percent: number };
  const drafts: Draft[] = [];

  for (const row of rows) {
    if (row.id === "toolResults" && row.tokens > 0) {
      const toolOutputs = transcript
        .filter((e): e is Extract<TraceInputEntry, { kind: "tool" }> => e.kind === "tool" && Boolean(e.output))
        .map((e, idx) => ({ id: `tool:${e.id || idx}`, label: shortToolName(e), kindLabel: e.name, weight: Math.max(1, e.output?.length ?? 1) }))
        .sort((a, b) => b.weight - a.weight);

      if (toolOutputs.length >= 2) {
        const top = toolOutputs.slice(0, 3);
        const rest = toolOutputs.slice(3);
        const totalWeight = toolOutputs.reduce((s, t) => s + t.weight, 0);
        let assigned = 0;
        for (const item of top) {
          const share = Math.round((item.weight / totalWeight) * row.tokens);
          assigned += share;
          drafts.push({
            id: item.id,
            kind: "toolResults",
            label: item.label,
            sublabel: item.kindLabel,
            tokens: share,
            percent: (share / denom) * 100,
          });
        }
        const leftover = Math.max(0, row.tokens - assigned);
        if (rest.length > 0 && leftover > 0) {
          drafts.push({
            id: "toolResults:other",
            kind: "toolResults",
            label: "Other outputs",
            sublabel: `${rest.length} ${rest.length === 1 ? "output" : "outputs"}`,
            tokens: leftover,
            percent: (leftover / denom) * 100,
          });
        }
        continue;
      }
    }

    drafts.push({
      id: row.id,
      kind: row.id,
      label: row.label,
      ...(row.detail ? { sublabel: row.detail } : {}),
      tokens: row.tokens,
      percent: row.percent,
    });
  }

  if (remaining > 0) {
    drafts.push({
      id: "free",
      kind: "free",
      label: "Free",
      tokens: remaining,
      percent: (remaining / denom) * 100,
    });
  }

  if (!drafts.length) return [];

  // Visual layout floor: if real shares are tiny (e.g. 0.01% on turn 1), ensure used tiles still get readable area
  // while keeping Free proportional when usage is meaningful (>15%).
  const usedTokens = drafts.filter((d) => d.kind !== "free").reduce((s, d) => s + d.tokens, 0);
  const usedShare = usedTokens / denom;
  const layoutItems: TreemapItem[] = drafts.map((d) => {
    if (d.kind === "free") {
      return { id: d.id, value: usedShare < 0.15 && drafts.length > 1 ? Math.max(denom * 0.35, d.tokens * 0.25) : Math.max(1, d.tokens) };
    }
    const floor = usedShare < 0.15 ? denom * 0.14 : denom * 0.035;
    return { id: d.id, value: Math.max(floor, d.tokens) };
  });

  const rectById = new Map(layoutTreemap(layoutItems).map((r) => [r.id, r]));
  return drafts.flatMap((d) => {
    const rect = rectById.get(d.id);
    return rect ? [{ ...d, x: rect.x, y: rect.y, width: rect.width, height: rect.height }] : [];
  });
}
