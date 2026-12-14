/**
 * The motion behind HUI's managed pointer: the curved path a person's cursor
 * takes to a target, where inside the target it lands, how long it holds a
 * press, and how one wheel gesture splits into eased steps.
 *
 * Every helper takes its randomness as an argument, so the shape of the motion
 * is deterministic under test and can be replayed from a seeded source. The
 * manager (`manager.ts`) keeps the tab's cursor and sends the CDP events; these
 * functions decide only where the pointer goes.
 */

/** A page coordinate, in CSS pixels of the tab's main frame. */
export type Point = { x: number; y: number };

/** A source of numbers in `[0, 1)`, injected so a path can be replayed exactly. */
export type Random = () => number;

/** One step of a wheel gesture: the delta it carries, and where the pointer is
 * relative to the centre of the viewport while it carries it. */
export type ScrollChunk = { deltaY: number; offsetX: number; offsetY: number };

/** A pointer move takes at least six steps, so a page sees travel and not a jump. */
const MIN_STEPS = 6;
const MAX_STEPS = 10;
/** How long a press is held: a person's is never one millisecond. */
const MIN_DWELL_MS = 50;
const MAX_DWELL_MS = 110;
/** A wheel gesture arrives as several ticks, not one. */
const MIN_CHUNKS = 4;
const MAX_CHUNKS = 6;
/** The most a landing point strays from the centre, as a fraction of the size. */
const LANDING_SPREAD = 0.15;
/** A wheel tick never lands on the exact centre of the viewport. */
const SCROLL_JITTER_X = 4;
const SCROLL_JITTER_Y = 3;

function unit(random: Random): number {
  const value = random();
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0.5;
}

function clamp01(value: number): number {
  return Math.min(Math.max(value, 0), 1);
}

/** A whole number of steps between `minimum` and `maximum`, both ends reached. */
function countBetween(minimum: number, maximum: number, random: Random): number {
  const span = maximum - minimum + 1;
  return minimum + Math.min(Math.floor(unit(random) * span), span - 1);
}

function lengthBetween(from: Point, to: Point): number {
  return Math.hypot(to.x - from.x, to.y - from.y);
}

/** The points a pointer moves through from `from` to `to`: eased towards the
 * target with a small perpendicular bow, so the path curves instead of running
 * straight, and ending exactly on `to`. */
export function cursorPath(from: Point, to: Point, random: Random): Point[] {
  const steps = countBetween(MIN_STEPS, MAX_STEPS, random);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  // The path stays fractional on purpose: rounding every step to whole pixels
  // would put a short move's steps on the same point, and the caller rounds.
  const bow = distance > 0 ? Math.min(distance * (0.04 + unit(random) * 0.08), 120) * (unit(random) < 0.5 ? -1 : 1) : 0;
  const normal = distance > 0 ? { x: -dy / distance, y: dx / distance } : { x: 0, y: 0 };
  const points: Point[] = [];
  for (let step = 1; step <= steps; step += 1) {
    if (step === steps) {
      points.push({ x: to.x, y: to.y });
      break;
    }
    const progress = step / steps;
    const eased = progress * progress * (3 - 2 * progress);
    const swing = Math.sin(Math.PI * progress) * bow;
    points.push({ x: from.x + dx * eased + normal.x * swing, y: from.y + dy * eased + normal.y * swing });
  }
  return points;
}

/** How far from the centre of one axis a landing point may stray: a fraction of
 * the size, never closer than a pixel to the edge, and nothing at all for a
 * target too small to miss. */
function axisJitter(size: number, random: Random): number {
  if (!(size > 2)) return 0;
  const reach = Math.min(size * LANDING_SPREAD, (size - 2) / 2);
  return (unit(random) * 2 - 1) * reach;
}

/** A point inside the target's content quad, near its centre but not on it.
 *
 * A CDP quad is `[x1, y1, x2, y2, x3, y3, x4, y4]`, clockwise from the
 * top-left corner, and usually a rectangle: two parameters inside it reach every
 * point of it, so a pair inside `[0, 1]` is always inside the element, however
 * it is rotated or skewed on the page. */
export function landingPoint(quad: readonly number[], random: Random): Point {
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0, x3 = 0, y3 = 0, x4 = 0, y4 = 0] = quad;
  const topLeft = { x: x1, y: y1 };
  const topRight = { x: x2, y: y2 };
  const bottomRight = { x: x3, y: y3 };
  const bottomLeft = { x: x4, y: y4 };
  const across = (lengthBetween(topLeft, topRight) + lengthBetween(bottomLeft, bottomRight)) / 2;
  const down = (lengthBetween(topLeft, bottomLeft) + lengthBetween(topRight, bottomRight)) / 2;
  const u = across > 0 ? clamp01(0.5 + axisJitter(across, random) / across) : 0.5;
  const v = down > 0 ? clamp01(0.5 + axisJitter(down, random) / down) : 0.5;
  return {
    x: (1 - u) * (1 - v) * x1 + u * (1 - v) * x2 + u * v * x3 + (1 - u) * v * x4,
    y: (1 - u) * (1 - v) * y1 + u * (1 - v) * y2 + u * v * y3 + (1 - u) * v * y4,
  };
}

/** How long a click holds the button down, in milliseconds. */
export function pressDwell(random: Random): number {
  return Math.round(MIN_DWELL_MS + unit(random) * (MAX_DWELL_MS - MIN_DWELL_MS));
}

/** A small offset from the centre of the viewport, never zero. */
function scrollOffset(reach: number, random: Random): number {
  const magnitude = 1 + Math.floor(unit(random) * reach);
  return unit(random) < 0.5 ? -magnitude : magnitude;
}

/** One scroll gesture as a person's wheel makes it: several ticks that ramp up
 * and settle, whose deltas add up to exactly `deltaY`, each from a slightly
 * different point near the centre of the viewport. */
export function scrollChunks(deltaY: number, random: Random): ScrollChunk[] {
  const count = countBetween(MIN_CHUNKS, MAX_CHUNKS, random);
  const weights = Array.from({ length: count }, (_, index) => (0.6 + unit(random) * 0.8) * Math.sin((Math.PI * (index + 0.5)) / count));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const chunks: ScrollChunk[] = [];
  let travelled = 0;
  let accumulated = 0;
  for (const [index, weight] of weights.entries()) {
    accumulated += weight;
    // The last tick carries whatever is left, so the chunks sum exactly and no
    // rounding leaves the page a pixel short of what was asked for.
    const reached = index === count - 1 ? deltaY : Math.round((deltaY * accumulated) / total);
    chunks.push({ deltaY: reached - travelled, offsetX: scrollOffset(SCROLL_JITTER_X, random), offsetY: scrollOffset(SCROLL_JITTER_Y, random) });
    travelled = reached;
  }
  return chunks;
}
