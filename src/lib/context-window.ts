/** The context window's visual field: turns the fitted breakdown the runtime's usage reports into the cells a context
 * window popover draws, with the warning level its colour follows, the caption beside it and each part's share of the
 * window. Pure: the rows come from `context-breakdown.ts`, the cells are drawn by the view. */
import { compactTokens, type ContextBreakdownRow } from "./context-breakdown.ts";

/** How many cells the field is drawn with, so a full window is a clean rectangle. */
export const CONTEXT_WINDOW_CELLS = 216;
/** The share of the window from which the field warns, and from which it reads as full. */
export const CONTEXT_WINDOW_WARN = 0.8;
export const CONTEXT_WINDOW_FULL = 0.95;

export type ContextWindowLevel = "normal" | "warn" | "full";

/** What a cell stands for: one of the breakdown's parts, the plain used share when there are no parts, or nothing. */
export type ContextWindowCellPart = ContextBreakdownRow["id"] | "used" | "empty";

export type ContextWindowCell = {
  part: ContextWindowCellPart;
  index: number;
};

/** The warning level of an occupancy percent (0–100): warn from 80, full from 95. Unknown is normal. */
export function contextWindowLevel(percent: number | null | undefined): ContextWindowLevel {
  if (percent === null || percent === undefined || !Number.isFinite(percent)) return "normal";
  const share = percent / 100;
  if (share >= CONTEXT_WINDOW_FULL) return "full";
  if (share >= CONTEXT_WINDOW_WARN) return "warn";
  return "normal";
}

/** The share of the window the context occupies, 0–1, or 0 when the total or the window is unknown. */
function windowShare(total: number, window: number): number {
  if (!Number.isFinite(total) || !Number.isFinite(window) || window <= 0) return 0;
  return Math.min(1, Math.max(0, total / window));
}

/**
 * The cells of the field, left to right, in row order: the field is fitted to the share of the window the context
 * occupies, each row of the breakdown gets a run of its own cells and the rest of the field is empty. Every row with
 * tokens gets one cell, and the remaining fitted cells are shared over the rows' token sum with cumulative rounding,
 * so each run follows its share and the used cells total exactly the fitted count, never more than `cells`. With more
 * rows than cells the field keeps the first rows that fit. With no positive row the field is one used run and the
 * empty remainder; a token sum too large to divide by shares the remainder evenly instead of dropping every row.
 */
export function contextWindowCells(
  rows: readonly ContextBreakdownRow[],
  total: number,
  window: number,
  options?: { cells?: number },
): ContextWindowCell[] {
  const cells = options?.cells ?? CONTEXT_WINDOW_CELLS;
  if (!Number.isInteger(cells) || cells < 1) return [];
  if (!Number.isFinite(window) || window <= 0) return [];
  const share = windowShare(total, window);

  const parts = rows.filter((row) => Number.isFinite(row.tokens) && row.tokens > 0);
  const result: ContextWindowCell[] = [];
  const push = (part: ContextWindowCellPart, count: number) => {
    const bounded = Math.min(count, cells - result.length);
    for (let i = 0; i < bounded; i += 1) result.push({ part, index: result.length });
  };

  if (parts.length === 0) {
    push("used", share > 0 ? Math.max(1, Math.round(share * cells)) : 0);
  } else {
    const fitted = Math.min(cells, Math.max(Math.round(share * cells), parts.length));
    const estimated = parts.reduce((sum, row) => sum + row.tokens, 0);
    const extra = Math.max(0, fitted - parts.length);
    const byTokens = Number.isFinite(estimated) && estimated > 0;
    let seen = 0;
    let counted = 0;
    let previousTarget = 0;
    for (const row of parts) {
      seen += row.tokens;
      counted += 1;
      const target = Math.round((byTokens ? seen / estimated : counted / parts.length) * extra);
      push(row.id, 1 + (target - previousTarget));
      previousTarget = target;
    }
  }
  push("empty", cells - result.length);
  return result;
}

/**
 * The caption beside the field: how much room the context still has, or that the window is full. Without a measured
 * total or a usable window the occupancy is unknown and says so.
 */
export function contextWindowRemaining(
  percent: number | null | undefined,
  total: number | null | undefined,
  window: number,
): string {
  if (total === null || total === undefined || !Number.isFinite(total)) return "Occupancy unavailable";
  if (!Number.isFinite(window) || window <= 0) return "Occupancy unavailable";
  if (contextWindowLevel(percent) === "full") return "Window full";
  const remaining = window - total;
  if (remaining <= 0) return "Window full";
  return `${compactTokens(remaining)} left`;
}

/** A part's share of the whole window as a rounded integer percent, 0 without a usable window. */
export function contextWindowPartShare(tokens: number, window: number): number {
  if (!Number.isFinite(tokens) || !Number.isFinite(window) || window <= 0) return 0;
  return Math.round((tokens / window) * 100);
}
