import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { barHeight, LANE_BARS, LaneHistory } from "./call-lanes.ts";

const source = readFileSync(new URL("./call-lanes.ts", import.meta.url), "utf8");

test("a bar draws from the floor to the ceiling, and a broken level draws silence", () => {
  assert.equal(barHeight(0), 2);
  assert.equal(barHeight(1), 22);
  assert.equal(barHeight(0.5), 12);
  assert.equal(barHeight(-3), 2, "below silence is silence");
  assert.equal(barHeight(4), 22, "above full scale is full scale");
  assert.equal(barHeight(Number.NaN), 2, "an unmeasured level draws silence");
});

test("a lane keeps its newest bars and scrolls the oldest out", () => {
  const lane = new LaneHistory();
  assert.deepEqual(lane.heights(), Array<number>(LANE_BARS).fill(2), "a lane starts quiet");
  lane.push(1);
  assert.equal(lane.heights().at(-1), 22, "the newest level is the last bar");
  lane.push(0);
  assert.deepEqual(lane.heights().slice(-2), [22, 2]);
  for (let index = 0; index < LANE_BARS; index += 1) lane.push(1);
  assert.equal(lane.heights().length, LANE_BARS, "never more bars than the lane draws");
  assert(lane.heights().every((height) => height === 22));
});

test("the lanes are decoration, read on animation frames, and still when the page is hidden", () => {
  assert.match(source, /this\.setAttribute\("aria-hidden", "true"\);/u, "the call view says who speaks in text");
  assert.match(source, /this\.#lanes\[0\]!\.push\(this\.mic\(\)\);\s*this\.#lanes\[1\]!\.push\(this\.voice\(\)\);/u, "each lane reads its own voice");
  assert.match(source, /if \(!document\.hidden\) \{/u, "a hidden page samples nothing");
  assert.match(source, /if \(drawn\[index\] === heights\[index\]\) continue;/u, "a bar is written only when its height changed");
  assert.match(source, /cancelAnimationFrame\(this\.#frame\);/u, "a removed element stops sampling");
  assert.match(source, /requestAnimationFrame\(this\.#tick\)/u, "the sampling rides the frame clock, so a controlled clock is not starved");
  assert.doesNotMatch(source, /setInterval/u, "no self-rescheduling timer: one stalls a test clock that advances time at once");
});
