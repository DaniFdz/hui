/** When the item an attention event names is already in front, so its popover stays away. */
import assert from "node:assert/strict";
import { test } from "vitest";
import { attentionEventInFront } from "./attention.ts";

const at = (pathname: string, search = "") => ({ pathname, search });

test("a chat or bot event is in front exactly on its own address", () => {
  assert.equal(attentionEventInFront({ path: "/sessions/s1" }, at("/sessions/s1")), true);
  assert.equal(attentionEventInFront({ path: "/sessions/s1" }, at("/sessions/s2")), false);
  assert.equal(attentionEventInFront({ path: "/sessions/s1" }, at("/")), false);
  assert.equal(attentionEventInFront({ path: "/bots/bot-7" }, at("/bots/bot-7")), true);
  assert.equal(attentionEventInFront({ path: "/bots/bot-7" }, at("/bots/bot-8")), false);
});

test("a Factory decision, completed or failed lane is in front on that lane page, with or without its card query", () => {
  assert.equal(attentionEventInFront({ path: "/factory?lane=lane-1&decision=dec-2" }, at("/factory", "?lane=lane-1")), true);
  assert.equal(attentionEventInFront({ path: "/factory?lane=lane-1&decision=dec-2" }, at("/factory", "?lane=lane-2")), false);
  assert.equal(attentionEventInFront({ path: "/factory?lane=lane-1" }, at("/factory", "?lane=lane-1")), true);
  assert.equal(attentionEventInFront({ path: "/factory?lane=lane-1" }, at("/factory")), false, "the Control Room is not the lane page");
  assert.equal(attentionEventInFront({ path: "/factory?lane=lane-1&decision=dec-2" }, at("/sessions/s1")), false);
});

test("a pending draft is in front on the Control Room, and not while a lane page is open", () => {
  assert.equal(attentionEventInFront({ path: "/factory?draft=draft-3" }, at("/factory")), true);
  assert.equal(attentionEventInFront({ path: "/factory?draft=draft-3" }, at("/factory", "?lane=lane-1")), false);
  assert.equal(attentionEventInFront({ path: "/factory?draft=draft-3" }, at("/")), false);
});
