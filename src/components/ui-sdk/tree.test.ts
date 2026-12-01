/**
 * The sidebar tree's boundary: the loader entry, and the four helpers the sidebar drives the library with. There is no
 * element to render here — the sidebar writes the rows, and below the library's floor they are exactly today's markup —
 * so this proves the download is shared and the translation of the library's events, which is where a wrong tree would
 * otherwise live.
 */
import assert from "node:assert/strict";
import { test } from "vitest";
import { ENTRIES, pendingDownloads } from "./loader.ts";
import { treeExpandedChanges, treeExpandedIds, treeOpenedId, treeRowKey, treeRowPress } from "./tree.ts";

test("the tree registers through its own lazy entry", () => {
  assert.equal(typeof ENTRIES.tree, "function");
  // The entry is a download, not a module: calling it here would define elements and needs a DOM.
  assert.equal(pendingDownloads.has("tree"), false, "nothing is downloaded until a tree is seen");
});

test("the branches that changed are the ones the two expanded lists disagree on", () => {
  assert.deepEqual(treeExpandedChanges(["a", "b"], ["a"]), ["b"], "opening a branch");
  assert.deepEqual(treeExpandedChanges(["a"], ["a", "b"]), ["b"], "closing a branch");
  assert.deepEqual(treeExpandedChanges(["a", "b"], ["b", "a"]), [], "the same branches in another order did not change");
  assert.deepEqual(treeExpandedChanges([], []), []);
});

test("the library's expanded payload is read as the branch ids it holds", () => {
  assert.deepEqual(treeExpandedIds({ detail: { value: ["a", "b"] } } as unknown as Event), ["a", "b"]);
  assert.deepEqual(treeExpandedIds({ detail: { value: "a" } } as unknown as Event), [], "a single value is not a list");
  assert.deepEqual(treeExpandedIds({} as unknown as Event), []);
});

/** An `action` event with the press that ran it, as the library reports both. */
function action(value: string, trigger?: { type?: string; defaultPrevented?: boolean; target?: unknown }): Event {
  return { detail: { value, event: trigger } } as unknown as Event;
}

test("a row opens when its own link is pressed, or from the keyboard, and never twice", () => {
  const link = { type: "click", defaultPrevented: false, target: { closest: (selector: string) => selector === "a[href]" ? {} : null } };
  assert.equal(treeOpenedId(action("s1", link)), "s1", "the link's own press opens the row through the tree");
  assert.equal(treeOpenedId(action("s1", { type: "click", defaultPrevented: true })), undefined, "the link's handler already opened it");
  assert.equal(treeOpenedId(action("s1", { type: "keydown" })), "s1", "Enter on a focused row opens it");
  const box = { type: "click", defaultPrevented: false, target: { closest: () => null } };
  assert.equal(treeOpenedId(action("s1", box)), undefined, "the box around the link never opened a session before");
  assert.equal(treeOpenedId({ detail: {} } as unknown as Event), undefined);
});

/** A press on a row control, and one on the row itself. */
function press(selector: string | null, key = "Enter"): { event: KeyboardEvent; stopped: boolean } {
  const event = {
    key,
    target: { closest: (candidate: string) => selector && candidate === "[data-hui-tree-actions]" ? {} : null },
    stopPropagation: () => { result.stopped = true; },
  };
  const result = { event: event as unknown as KeyboardEvent, stopped: false };
  return result;
}

test("the tree never answers a key or a press meant for a row's own control", () => {
  const control = press("[data-hui-tree-actions]");
  treeRowKey(control.event);
  assert.equal(control.stopped, true, "Enter on the toggle or the actions button is the button's");
  const row = press(null);
  treeRowKey(row.event);
  assert.equal(row.stopped, false, "Enter on the row itself is the tree's");
  const letter = press("[data-hui-tree-actions]", "a");
  treeRowKey(letter.event);
  assert.equal(letter.stopped, true, "a letter is the library's typeahead, so a row control keeps it too");
  const other = press("[data-hui-tree-actions]", "F5");
  treeRowKey(other.event);
  assert.equal(other.stopped, false, "a key the tree does not answer is left alone");

  let pressed = 0;
  const event = { target: { closest: () => ({}) }, stopPropagation: () => { pressed += 1; } } as unknown as Event;
  treeRowPress(event);
  assert.equal(pressed, 1, "a click on a row control is not a press on the row");
  const onRow = { target: { closest: () => null }, stopPropagation: () => { pressed += 1; } } as unknown as Event;
  treeRowPress(onRow);
  assert.equal(pressed, 1, "a click on the row reaches the tree");
});
