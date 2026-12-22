/** The attention event stream: malformed payloads are dropped, and live events reach the popover until it stops. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { parseAttentionEvent, subscribeAttentionEvents } from "./attention.ts";

const EVENT = {
  seq: 5_000, at: "2026-12-22T09:00:00.000Z", section: "factory", title: "Ship the inbox",
  subtitle: "Needs your input", message: "Approve the launch?", path: "/factory?lane=lane-1&decision=dec-7",
};

test("a malformed event payload is dropped instead of breaking the popover", () => {
  assert.deepEqual(parseAttentionEvent(EVENT), EVENT);
  assert.equal(parseAttentionEvent({ ...EVENT, section: "dashboard" }), undefined);
  assert.equal(parseAttentionEvent({ ...EVENT, seq: "5000" }), undefined);
  assert.equal(parseAttentionEvent({ ...EVENT, path: 7 }), undefined);
  assert.equal(parseAttentionEvent({ ...EVENT, message: 7 }), undefined);
  assert.equal(parseAttentionEvent(null), undefined);
  const { message: _message, ...withoutMessage } = EVENT;
  assert.deepEqual(parseAttentionEvent(withoutMessage), withoutMessage);
});

test("the attention stream delivers each event once and stops when asked", async () => {
  const encoder = new TextEncoder();
  const frames = [
    `data: ${JSON.stringify(EVENT)}\n\n`,
    ": heartbeat\n\n",
    `data: ${JSON.stringify({ ...EVENT, seq: 5_001, section: "agents", path: "/sessions/s1", message: undefined })}\n\n`,
    `data: ${JSON.stringify({ ...EVENT, section: "bogus" })}\n\n`,
  ];
  const received: number[] = [];
  let stop = () => {};
  const done = new Promise<void>((resolve) => {
    stop = subscribeAttentionEvents((event) => {
      received.push(event.seq);
      if (event.seq === 5_001) resolve();
    }, async (_url, init) => new Response(new ReadableStream({
      start(controller) {
        for (const frame of frames) controller.enqueue(encoder.encode(frame));
        (init?.signal as AbortSignal | undefined)?.addEventListener("abort", () => controller.error(new Error("aborted")));
      },
    }), { status: 200, headers: { "content-type": "text/event-stream" } }));
  });
  await done;
  stop();
  assert.deepEqual(received, [5_000, 5_001], "the malformed third payload never reached the popover");
});
