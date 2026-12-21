/** The shell's rail-count poll: one read in flight, the next only after the last settled, and a redraw only when a
 * number changed. */
import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import type { AttentionCounts } from "../api/attention.ts";
import { ATTENTION_POLL_MS, AttentionController } from "./attention-controller.ts";

type Read = { resolve: (counts: AttentionCounts) => void; reject: (error: Error) => void; signal?: AbortSignal };

const settle = async (): Promise<void> => {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
};

function setup() {
  const reads: Read[] = [];
  const host = { updates: 0, requestUpdate() { this.updates += 1; }, addController() {} };
  const controller = new AttentionController(host, {
    fetchAttention: (signal) => new Promise((resolve, reject) => {
      reads.push({ resolve: (counts) => resolve({ counts }), reject, signal });
    }),
  });
  return { controller, host, reads };
}

const counts = (patch: Partial<AttentionCounts> = {}): AttentionCounts => ({
  dashboard: 0, agents: 0, bots: 0, factory: 0, ...patch,
});

afterEach(() => {
  vi.useRealTimers();
});

test("a started controller reads at once, asks nothing more while that read is in flight, and redraws only when a number changed", async () => {
  const { controller, host, reads } = setup();
  controller.start();
  controller.start();
  assert.equal(reads.length, 1, "a second start asks nothing more");
  controller.refresh();
  assert.equal(reads.length, 1, "a slow gateway is not asked twice");
  reads[0]!.resolve(counts({ dashboard: 2, agents: 2 }));
  await settle();
  assert.deepEqual(controller.counts, { dashboard: 2, agents: 2, bots: 0, factory: 0 });
  assert.equal(host.updates, 1);
  controller.refresh();
  assert.equal(reads.length, 2);
  reads[1]!.resolve(counts({ dashboard: 2, agents: 2 }));
  await settle();
  assert.equal(host.updates, 1, "the same counts redraw nothing");
  controller.stop();
});

test("the next poll is scheduled only once the last read settled, and stops with the controller", async () => {
  vi.useFakeTimers();
  const { controller, reads } = setup();
  controller.start();
  assert.equal(reads.length, 1);
  await vi.advanceTimersByTimeAsync(ATTENTION_POLL_MS * 2);
  assert.equal(reads.length, 1, "no timer runs while the first read has not answered");
  reads[0]!.resolve(counts({ bots: 1 }));
  await settle();
  assert.equal(reads.length, 1);
  await vi.advanceTimersByTimeAsync(ATTENTION_POLL_MS - 1);
  assert.equal(reads.length, 1);
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(reads.length, 2, "the next poll goes out one interval after the settle");
  controller.stop();
  reads[1]!.resolve(counts({ bots: 2 }));
  await settle();
  assert.deepEqual(controller.counts, { dashboard: 0, agents: 0, bots: 1, factory: 0 }, "a stopped controller ignores the answer");
  await vi.advanceTimersByTimeAsync(ATTENTION_POLL_MS * 2);
  assert.equal(reads.length, 2, "and schedules no more reads");
});

test("a failed read keeps the counts that last answered and the next poll tries again", async () => {
  const { controller, host, reads } = setup();
  controller.start();
  reads[0]!.resolve(counts({ factory: 3 }));
  await settle();
  assert.equal(host.updates, 1);
  controller.refresh();
  reads[1]!.reject(new Error("gateway unreachable"));
  await settle();
  assert.deepEqual(controller.counts, { dashboard: 0, agents: 0, bots: 0, factory: 3 }, "the old counts stay");
  assert.equal(host.updates, 1, "a failure redraws nothing");
  controller.refresh();
  reads[2]!.resolve(counts({ factory: 1 }));
  await settle();
  assert.deepEqual(controller.counts, { dashboard: 0, agents: 0, bots: 0, factory: 1 });
  assert.equal(host.updates, 2);
  controller.stop();
});

test("stop aborts the read in flight and a late answer cannot change the counts", async () => {
  const { controller, host, reads } = setup();
  controller.start();
  controller.stop();
  assert.equal(reads[0]!.signal?.aborted, true);
  reads[0]!.resolve(counts({ dashboard: 9 }));
  await settle();
  assert.equal(host.updates, 0);
  assert.equal(controller.counts.dashboard, 0);
});
