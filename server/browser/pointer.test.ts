import assert from "node:assert/strict";
import { test } from "vitest";
import { cursorPath, landingPoint, pressDwell, scrollChunks, type Point } from "./pointer.ts";

/** A repeatable source of numbers in [0, 1), so a path can be measured twice. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
}

const distance = (from: Point, to: Point): number => Math.hypot(to.x - from.x, to.y - from.y);
/** How far a point sits from the straight line between two others. */
const offLine = (point: Point, from: Point, to: Point): number => {
  const length = distance(from, to);
  return length === 0 ? distance(point, from) : Math.abs((to.x - from.x) * (from.y - point.y) - (from.x - point.x) * (to.y - from.y)) / length;
};
/** Whether a point is inside a quad given as CDP's `[x1, y1, … x4, y4]`, clockwise. */
const insideQuad = (point: Point, quad: readonly number[]): boolean => {
  const corners = [0, 2, 4, 6].map((index) => ({ x: quad[index] ?? 0, y: quad[index + 1] ?? 0 }));
  let sign = 0;
  for (let index = 0; index < corners.length; index += 1) {
    const current = corners[index]!;
    const next = corners[(index + 1) % corners.length]!;
    const cross = (next.x - current.x) * (point.y - current.y) - (next.y - current.y) * (point.x - current.x);
    if (Math.abs(cross) < 1e-9) continue;
    const side = Math.sign(cross);
    if (sign !== 0 && side !== sign) return false;
    sign = side;
  }
  return true;
};

test("a pointer path starts at the cursor, eases to the target and lands on it", () => {
  const from = { x: 40, y: 30 };
  const to = { x: 640, y: 420 };
  for (let seed = 1; seed <= 200; seed += 1) {
    const points = cursorPath(from, to, seeded(seed));
    assert.ok(points.length >= 6 && points.length <= 10, `expected 6 to 10 steps, got ${points.length}`);
    assert.deepEqual(points.at(-1), to, "the last step is the target itself");
    const first = points[0]!;
    assert.ok(distance(first, from) > 0, "the path leaves the cursor");
    assert.ok(distance(first, from) < distance(from, to) * 0.25, "the first step is eased, not a jump");
    for (const [index, point] of points.entries()) {
      assert.ok(offLine(point, from, to) <= 120, `step ${index + 1} bows no further than 120 px`);
      assert.ok(point.x >= from.x - 121 && point.x <= to.x + 121, `step ${index + 1} stays near the move`);
    }
    // The eased sampling is monotone towards the target, so a page sees progress.
    for (let index = 1; index < points.length; index += 1) {
      assert.ok(distance(points[index]!, to) < distance(points[index - 1]!, to), `step ${index + 1} gets closer`);
    }
  }
});

test("a pointer path curves off the straight line", () => {
  const from = { x: 0, y: 0 };
  const to = { x: 400, y: 0 };
  const bowed = Array.from({ length: 100 }, (_, seed) => cursorPath(from, to, seeded(seed + 1)))
    .flat()
    .filter((point) => Math.abs(point.y) > 1);
  assert.ok(bowed.length > 0, "expected at least one step to leave the straight line");
});

test("a landing point is near the centre of the quad, inside it and never on it", () => {
  const quad = [100, 200, 340, 200, 340, 244, 100, 244];
  const centre = { x: 220, y: 222 };
  for (let seed = 1; seed <= 200; seed += 1) {
    const point = landingPoint(quad, seeded(seed));
    assert.ok(insideQuad(point, quad), `${JSON.stringify(point)} is inside the quad`);
    assert.ok(Math.abs(point.x - centre.x) <= 240 * 0.15 + 1e-9, "stays within 15% of the width");
    assert.ok(Math.abs(point.y - centre.y) <= 44 * 0.15 + 1e-9, "stays within 15% of the height");
    assert.notDeepEqual(point, centre, "the landing point is near the centre, not on it");
  }
});

test("a landing point inside a rotated quad is still inside it", () => {
  // A square turned 45°: no axis-aligned box describes it.
  const quad = [200, 100, 300, 200, 200, 300, 100, 200];
  for (let seed = 1; seed <= 200; seed += 1) {
    assert.ok(insideQuad(landingPoint(quad, seeded(seed)), quad));
  }
});

test("a small target gets no jitter and its landing point is its centre", () => {
  const quad = [20, 20, 22, 20, 22, 22, 20, 22];
  for (let seed = 1; seed <= 50; seed += 1) {
    assert.deepEqual(landingPoint(quad, seeded(seed)), { x: 21, y: 21 });
  }
});

test("a press is held for a person's dwell", () => {
  for (const sample of [0, 0.25, 0.5, 0.75, 0.999, 1]) {
    const dwell = pressDwell(() => sample);
    assert.ok(dwell >= 50 && dwell <= 110, `expected 50 to 110 ms, got ${dwell}`);
  }
  for (let seed = 1; seed <= 200; seed += 1) {
    const dwell = pressDwell(seeded(seed));
    assert.ok(dwell >= 50 && dwell <= 110, `expected 50 to 110 ms, got ${dwell}`);
  }
});

test("wheel chunks add up to exactly the distance asked for", () => {
  for (const deltaY of [900, 600, -450, 1, 12, -1, 0, 20_000, -20_000, 33.5]) {
    for (let seed = 1; seed <= 50; seed += 1) {
      const chunks = scrollChunks(deltaY, seeded(seed));
      assert.ok(chunks.length >= 4 && chunks.length <= 6, `expected 4 to 6 ticks, got ${chunks.length}`);
      assert.equal(chunks.reduce((sum, chunk) => sum + chunk.deltaY, 0), deltaY);
      for (const chunk of chunks) {
        assert.ok(chunk.offsetX !== 0 && Math.abs(chunk.offsetX) <= 4, `expected a 1 to 4 px offset, got ${chunk.offsetX}`);
        assert.ok(chunk.offsetY !== 0 && Math.abs(chunk.offsetY) <= 3, `expected a 1 to 3 px offset, got ${chunk.offsetY}`);
      }
    }
  }
});

test("wheel chunks ramp up and settle instead of arriving in equal bites", () => {
  const chunks = scrollChunks(1000, seeded(7)).map((chunk) => chunk.deltaY);
  assert.ok(chunks.every((deltaY) => deltaY > 0), "every tick moves the page the same way");
  // A person's wheel is not a constant rate: the middle ticks carry more than
  // the ones that start and end the gesture.
  const first = chunks[0]!;
  const last = chunks.at(-1)!;
  const middle = Math.max(...chunks.slice(1, -1));
  assert.ok(middle > first && middle > last, `expected the middle to carry more, got ${JSON.stringify(chunks)}`);
});
