/** The attention popover's state: a live event shows, replaces the showing one, and stays quiet for the switch or an
 * item already in front; an outside click dismisses it until the next event. */
import assert from "node:assert/strict";
import { test } from "vitest";
import type { AttentionEvent } from "../api/attention.ts";
import { AttentionPopoverController } from "./attention-popover-controller.ts";

const event = (seq: number, patch: Partial<AttentionEvent> = {}): AttentionEvent => ({
  seq, at: new Date(seq).toISOString(), section: "factory", title: `Lane ${seq}`, subtitle: "Needs your input",
  path: `/factory?lane=lane-${seq}`, ...patch,
});

function harness(options: { enabled?: () => boolean; inFront?: (event: AttentionEvent) => boolean } = {}) {
  const host = { updates: 0, requestUpdate() { this.updates += 1; }, addController() {} };
  const controller = new AttentionPopoverController(host, {
    enabled: options.enabled ?? (() => true),
    inFront: options.inFront ?? (() => false),
  });
  return { controller, host };
}

test("a live event opens the popover, and a newer event replaces it even from another destination", () => {
  const { controller, host } = harness();
  controller.show(event(100));
  assert.equal(controller.popover?.seq, 100);
  assert.equal(host.updates, 1);
  controller.show(event(200, { section: "agents", path: "/sessions/s1" }));
  assert.equal(controller.popover?.seq, 200, "the newer popover replaces the one showing");
  assert.equal(controller.popover?.section, "agents");
  assert.equal(host.updates, 2);
});

test("dismissing hides the popover, and a newer event opens a fresh one", () => {
  const { controller, host } = harness();
  controller.show(event(100));
  controller.dismiss();
  assert.equal(controller.popover, undefined);
  assert.equal(host.updates, 2);
  controller.dismiss();
  assert.equal(host.updates, 2, "dismissing closed nothing to redraw");
  controller.show(event(101));
  assert.equal((controller.popover as AttentionEvent | undefined)?.seq, 101);
});

test("the switch silences the popover and the item's own surface in front skips it", () => {
  const off = harness({ enabled: () => false });
  off.controller.show(event(100));
  assert.equal(off.controller.popover, undefined, "switch off shows nothing");
  assert.equal(off.host.updates, 0);

  const front = harness({ inFront: (item) => item.section === "factory" });
  front.controller.show(event(100));
  assert.equal(front.controller.popover, undefined, "the lane in front gets no popover");
  front.controller.show(event(101, { section: "agents", path: "/sessions/s1" }));
  assert.equal((front.controller.popover as AttentionEvent | undefined)?.seq, 101, "another destination still pops");
});
