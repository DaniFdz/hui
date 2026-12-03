/**
 * Pixel geometry for split session panes: track sizes with minimums, each pane's rectangle and the dividers
 * between them, with the ratio range each divider may be dragged across. Panes are positioned rather than
 * re-parented, so moving one never restarts its stream or terminal.
 */
import type { PaneRect, SessionLayout } from "./multiplexer.ts";

export const PANE_DIVIDER_SIZE = 6;
/** The narrowest chat column, and the shortest stacked pane. */
export const PANE_COLUMN_MIN_WIDTH = 320;
export const PANE_ROW_MIN_HEIGHT = 200;
/** `minRatio`/`maxRatio`: how far the divider may move so that neither side drops below its minimum; `ratio` is the
 * share the tracks actually give the side before the divider, which the group a divider draws is placed by. */
export type PaneDivider = PaneRect & { id: string; columnId?: string; index: number; ratio: number; extent: number; minRatio: number; maxRatio: number };

/** The narrowest each of `columns` chat columns may be in `width`: `preferred` (420px beside an open Work pane) when
 * every column can have it, otherwise an equal share of the room, never below the usual 320px (and never wider than
 * `width` itself). The columns then share the room by their weights above that minimum. */
export function paneColumnMinimum(width: number, columns: number, preferred = PANE_COLUMN_MIN_WIDTH): number {
  const base = Math.min(PANE_COLUMN_MIN_WIDTH, width);
  if (preferred <= base || columns < 1) return base;
  const share = Math.floor((width - PANE_DIVIDER_SIZE * (columns - 1)) / columns);
  return Math.max(base, Math.min(preferred, share));
}

/** A divider between two tracks spanning `extent` whose laid-out sizes give the first `share` of them: the range it may
 * be dragged across, keeping each track at `minimum` (within the divider's usual 15–85% limits; a pair too narrow for both
 * minimums stays at the middle), and the share those tracks really show. A pair nothing has measured yet — the first
 * render of a workspace whose width and height are still zero — gives no share at all: 0/0 is not one, so it stays at
 * the middle rather than handing `NaN` to every reader of the ratio.
 *
 * The share is reported as it is, never narrowed to the drag range: the tracks may sit outside 15–85% while no minimum
 * binds (closing a column re-normalizes the survivors' weights), and a control that draws the pair from the share has to
 * span the pair the layout drew. The range widens to include it, so the reported share is always inside it and the
 * divider can still be dragged, back inside the usual limits when it sits outside them. */
function dividerSplit(share: number, extent: number, minimum: number) {
  const edge = extent > 0 ? minimum / extent : 0.5;
  // `Math.max(0, NaN)` is still `NaN`, which a length and an `aria-valuenow` would both carry out of here.
  const slot = Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : 0.5;
  const limit = Math.min(0.5, Math.max(0.15, edge));
  const other = Math.max(0.5, Math.min(0.85, 1 - edge));
  return { ratio: slot, extent, minRatio: Math.min(limit, slot), maxRatio: Math.max(other, slot) };
}

/** Flex-like allocation, honoring the original 320px columns / 200px rows.
 * Overflow scrolls when the viewport cannot contain the minimum sizes. */
export function paneTrackSizes(size: number, weights: readonly number[], minimum: number): number[] {
  let remaining = Math.max(minimum * weights.length, size - PANE_DIVIDER_SIZE * (weights.length - 1));
  const result = weights.map(() => 0);
  const pending = new Set(weights.map((_, index) => index));
  while (pending.size) {
    const total = [...pending].reduce((sum, i) => sum + weights[i]!, 0);
    const constrained = [...pending].filter((i) => remaining * weights[i]! / total < minimum);
    if (!constrained.length) {
      for (const i of pending) result[i] = remaining * weights[i]! / total;
      break;
    }
    for (const i of constrained) { result[i] = minimum; remaining -= minimum; pending.delete(i); }
  }
  return result;
}

/** Keep pane DOM in a stable, flat host. Only these rectangles change when a
 * pane moves, so no custom-element disconnect, stream restart or PTY teardown
 * is necessary, including between columns and with duplicate sessions. */
export function sessionPaneGeometry(layout: SessionLayout, width: number, height: number, columnMinimum = PANE_COLUMN_MIN_WIDTH) {
  const panes = new Map<string, PaneRect>();
  const dividers: PaneDivider[] = [];
  const minimumWidth = paneColumnMinimum(width, layout.columns.length, columnMinimum);
  const widths = paneTrackSizes(width, layout.columnWeights, minimumWidth);
  let left = 0;
  let canvasHeight = height;
  for (const [columnIndex, column] of layout.columns.entries()) {
    const columnWidth = widths[columnIndex]!;
    const heights = paneTrackSizes(height, column.paneWeights, PANE_ROW_MIN_HEIGHT);
    let top = 0;
    for (const [paneIndex, pane] of column.panes.entries()) {
      const paneHeight = heights[paneIndex]!;
      const rect = { left, top, width: columnWidth, height: paneHeight };
      panes.set(pane.id, rect);
      // Hidden tabs keep their spot's rectangle so they stay laid out, ready to show.
      for (const tab of pane.tabs ?? []) panes.set(tab.id, rect);
      top += paneHeight;
      if (paneIndex < column.panes.length - 1) {
        // The share those two rows really show, which is the split's own when neither is held at its minimum.
        dividers.push({ id: `${column.id}:${paneIndex}`, columnId: column.id, index: paneIndex,
          ...dividerSplit(paneHeight / (paneHeight + heights[paneIndex + 1]!),
            paneHeight + heights[paneIndex + 1]!, PANE_ROW_MIN_HEIGHT),
          left, top, width: columnWidth, height: PANE_DIVIDER_SIZE });
        top += PANE_DIVIDER_SIZE;
      }
    }
    canvasHeight = Math.max(canvasHeight, top);
    left += columnWidth;
    if (columnIndex < layout.columns.length - 1) {
      dividers.push({ id: `columns:${columnIndex}`, index: columnIndex,
        ...dividerSplit(columnWidth / (columnWidth + widths[columnIndex + 1]!),
          columnWidth + widths[columnIndex + 1]!, minimumWidth),
        left, top: 0, width: PANE_DIVIDER_SIZE, height });
      left += PANE_DIVIDER_SIZE;
    }
  }
  for (const divider of dividers) if (!divider.columnId) divider.height = canvasHeight;
  return { panes, dividers, width: left, height: canvasHeight };
}
