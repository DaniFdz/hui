import assert from "node:assert/strict";
import { test } from "vitest";
import type { BrowserViewState } from "../api/schema/browser.ts";
import { browserPreviewDisplay, browserTabOptions, browserViewEmptyMessage, browserViewStatus, drivingActivity, drivingLabel, fitFrame, handoffNotice, insertableText, operatorDriving, operatorKey, operatorPoint, pointPosition, relativeTime, takeoverAvailable, touchMoved, touchWheel } from "./browser-view.ts";

const state: BrowserViewState = {
  running: true, mode: "headless",
  tabs: [{ id: "t1", title: "Fixture", url: "http://127.0.0.1:5173/" }, { id: "t4", title: "", url: "https://example.com/docs" }],
  current: "t1", watching: "t1", following: true,
  handoff: null,
};

test("takeover is blocked only for the watched quarantined tab", () => {
  const quarantined = { ...state, tabs: [{ ...state.tabs[0]!, quarantined: true }, state.tabs[1]!] };
  assert.equal(takeoverAvailable(quarantined, "live"), false);
  assert.equal(takeoverAvailable({ ...quarantined, watching: "t4" }, "live"), true);
  assert.equal(takeoverAvailable(state, "live"), true);
});

test("frames fit the pane without distortion or upscaling, and pointers map onto them", () => {
  assert.deepEqual(fitFrame({ width: 640, height: 900 }, { width: 1280, height: 800 }), { width: 640, height: 400 });
  assert.deepEqual(fitFrame({ width: 2000, height: 300 }, { width: 1280, height: 800 }), { width: 480, height: 300 });
  assert.deepEqual(fitFrame({ width: 3000, height: 3000 }, { width: 1280, height: 800 }), { width: 1280, height: 800 });
  assert.equal(fitFrame({ width: 0, height: 100 }, { width: 1280, height: 800 }), undefined);
  assert.deepEqual(pointPosition({ x: 640, y: 200 }, { width: 1280, height: 800 }), { left: 50, top: 25 });
  assert.deepEqual(pointPosition({ x: -5, y: 900 }, { width: 1280, height: 800 }), { left: 0, top: 100 });
});

test("touch gestures use a strict four-pixel threshold and scaled inverse midpoint displacement", () => {
  const a = { clientX: 10, clientY: 10 }, b = { clientX: 30, clientY: 30 };
  assert.equal(touchMoved(a, { clientX: 14, clientY: 10 }), false);
  assert.equal(touchMoved(a, { clientX: 14, clientY: 11 }), true);
  assert.deepEqual(touchWheel([a, b], [{ clientX: 12, clientY: 14 }, { clientX: 32, clientY: 34 }],
    { left: 0, top: 0, width: 100, height: 100 }, { width: 200, height: 300 }),
    { x: 44, y: 72, deltaX: -4, deltaY: -12 });
});

test("tab options, status and empty states describe what the operator sees", () => {
  assert.deepEqual(browserTabOptions(state), [
    { value: "t1", label: "t1 · Fixture", description: "Agent's tab · http://127.0.0.1:5173/" },
    { value: "t4", label: "t4 · Untitled", description: "https://example.com/docs" },
  ]);
  assert.equal(browserViewStatus(state, "live"), "Live · headless");
  assert.equal(browserViewStatus({ ...state, mode: "windowed", watching: null }, "live"), "Idle · visible window");
  assert.equal(browserViewStatus({ ...state, running: false }, "live"), "Browser stopped");
  assert.equal(browserViewStatus(state, "reconnecting"), "Reconnecting…");
  assert.equal(browserViewStatus(state, "idle"), "Paused");
  assert.equal(browserViewEmptyMessage(state, "idle", true), "The live view is paused.");
  assert.match(browserViewEmptyMessage({ ...state, running: false, tabs: [] }, "live", true), /When the agent opens one, it appears here live/u);
  assert.equal(browserViewEmptyMessage(state, "live", true), "Waiting for the page to paint…");
  assert.match(browserViewEmptyMessage(state, "live", false), /Settings → Tools → Browser/u);
  assert.equal(browserViewEmptyMessage(undefined, "connecting", true), "Connecting to the browser…");
  const now = Date.parse("2026-09-28T09:00:00.000Z");
  assert.equal(relativeTime("2026-09-28T08:59:58.000Z", now), "just now");
  assert.equal(relativeTime("2026-09-28T08:59:30.000Z", now), "30s ago");
  assert.equal(relativeTime("2026-09-28T08:50:00.000Z", now), "10m ago");
  assert.equal(relativeTime("nope", now), "");
});

test("the chat preview shows frames, a placeholder only while the agent browses, and dims closed tabs", () => {
  const frame = { tabId: "t1", title: "Fixture at arrival", pageUrl: "http://127.0.0.1:5173/old" };
  const base = { view: state, connection: "live" as const, live: true, pending: false };
  assert.deepEqual(browserPreviewDisplay({ ...base, frame }), { body: "frame", chip: "live", title: "Fixture", url: "http://127.0.0.1:5173/" }, "live tab values win");
  assert.deepEqual(browserPreviewDisplay({ ...base, frame, connection: "connecting" }).chip, "connecting");
  assert.deepEqual(browserPreviewDisplay({ ...base, frame, live: false }), { body: "frame", title: "Fixture", url: "http://127.0.0.1:5173/" }, "a finished turn keeps the frame without a chip");
  assert.deepEqual(browserPreviewDisplay({ ...base, frame, view: undefined, live: false }), { body: "frame", title: "Fixture at arrival", url: "http://127.0.0.1:5173/old" });
  assert.deepEqual(browserPreviewDisplay({ ...base, frame, view: { ...state, tabs: [state.tabs[1]!], current: "t4", watching: "t4" } }), {
    body: "frame", chip: "closed", title: "Fixture at arrival", url: "http://127.0.0.1:5173/old",
  });
  assert.equal(browserPreviewDisplay({ ...base, frame, live: false, view: { ...state, running: false, tabs: [] } }).chip, "closed");
  assert.deepEqual(browserPreviewDisplay({ ...base, frame: undefined, view: undefined, pending: true, connection: "connecting" }), { body: "loading", chip: "connecting", title: "Browser", url: "" });
  assert.deepEqual(browserPreviewDisplay({ ...base, frame: undefined }), { body: "loading", chip: "live", title: "Fixture", url: "http://127.0.0.1:5173/" });
  assert.equal(browserPreviewDisplay({ ...base, frame: undefined, live: false, pending: true }).body, "none", "history without a frame stays hidden");
  assert.equal(browserPreviewDisplay({ ...base, frame: undefined, view: { ...state, running: false, tabs: [], current: null, watching: null } }).body, "none");
});

test("the operator's view takes the tab only while its handoff waits", () => {
  const handoff = { tabId: "t1", message: "Sign in.", since: "2026-09-28T09:00:00.000Z", by: "agent" as const };
  const lease = { tabId: "t1", message: "You took control. The agent is stopped.", since: "2026-09-28T09:00:00.000Z", by: "operator" as const };
  assert.equal(operatorDriving({ ...state, handoff }), true);
  assert.equal(operatorDriving({ ...state, handoff: lease }), true, "a tab the operator took is theirs to drive too");
  assert.equal(operatorDriving({ ...state, handoff, watching: "t4" }), false, "another tab stays view-only");
  assert.equal(operatorDriving({ ...state, handoff: lease, watching: "t4" }), false);
  assert.equal(operatorDriving(state), false);
  assert.equal(browserViewStatus({ ...state, handoff }, "live"), "Your turn");
  assert.equal(browserViewStatus({ ...state, handoff: lease }, "live"), "You have control", "a taken tab is no longer the agent's turn");

  // The view is scaled; input has to land on the page coordinate under the pointer.
  const rect = { left: 100, top: 50, width: 640, height: 400 };
  assert.deepEqual(operatorPoint({ clientX: 420, clientY: 250 }, rect, { width: 1280, height: 800 }), { x: 640, y: 400 });
  assert.deepEqual(operatorPoint({ clientX: 90, clientY: 40 }, rect, { width: 1280, height: 800 }), { x: 0, y: 0 });
  assert.deepEqual(operatorPoint({ clientX: 900, clientY: 600 }, rect, { width: 1280, height: 800 }), { x: 1280, y: 800 });
  assert.equal(operatorPoint({ clientX: 10, clientY: 10 }, { ...rect, width: 0 }, { width: 1280, height: 800 }), undefined);

  assert.equal(operatorKey({ key: "Enter" }), "Enter");
  assert.equal(operatorKey({ key: "a" }), "a");
  assert.equal(operatorKey({ key: "A" }), "A", "Shift is already in the character");
  assert.equal(operatorKey({ key: "a", ctrlKey: true }), "Control+a");
  assert.equal(operatorKey({ key: "ArrowLeft", metaKey: true }), "Meta+ArrowLeft");
  assert.equal(operatorKey({ key: " " }), " ");
  for (const key of ["Shift", "Control", "Meta", "AltGraph", "Dead", "Unidentified"]) assert.equal(operatorKey({ key }), undefined);
});

test("composing keys are left to the input method, including copy chords", () => {
  for (const event of [
    { key: "a", isComposing: true },
    { key: "Enter", isComposing: true },
    { key: "c", ctrlKey: true, isComposing: true },
    { key: "c", metaKey: true, isComposing: true },
  ]) assert.equal(operatorKey(event), undefined);
  assert.equal(operatorKey({ key: "a", isComposing: false }), "a");
  assert.equal(operatorKey({ key: "c", ctrlKey: true, isComposing: false }), "Control+c");
});

test("a tab is the operator's to take, and each kind of wait has its own words", () => {
  const wait = { tabId: "t1", message: "Sign in.", since: "2026-09-28T09:00:00.000Z", by: "agent" as const };
  const lease = { ...wait, message: "You took control. The agent is stopped.", by: "operator" as const };
  assert.equal(takeoverAvailable(state, "live"), true);
  assert.equal(takeoverAvailable({ ...state, following: false, watching: "t4" }, "live"), true, "a pinned tab can be taken too");
  assert.equal(takeoverAvailable({ ...state, handoff: wait }, "live"), false, "a wait already holds the tab");
  assert.equal(takeoverAvailable({ ...state, handoff: lease }, "live"), false);
  assert.equal(takeoverAvailable({ ...state, running: false }, "live"), false, "a stopped browser has no tab to take");
  assert.equal(takeoverAvailable({ ...state, watching: null }, "live"), false);
  assert.equal(takeoverAvailable(undefined, "live"), false);
  for (const connection of ["idle", "connecting", "reconnecting", "disconnected"] as const) {
    assert.equal(takeoverAvailable(state, connection), false, `a ${connection} view has no tab to take`);
  }

  assert.deepEqual(handoffNotice(wait), { lead: "Your turn.", detail: "Sign in." }, "an agent's own words while it waits");
  assert.deepEqual(handoffNotice(lease), { lead: "You have control.", detail: "The agent is stopped." }, "the server's message is not the one for a lease");
  assert.deepEqual(drivingActivity(wait), { line: "You have control; the agent waits.", tooltip: "You have control of this tab; the agent waits." });
  assert.deepEqual(drivingActivity(lease), { line: "You have control; the agent is stopped.", tooltip: "You have control of this tab; the agent is stopped." });
  assert.equal(drivingLabel(wait), "Your turn: the agent is waiting");
  assert.equal(drivingLabel(lease), "You have control of the page");

  assert.equal(insertableText("hello"), "hello");
  assert.equal(insertableText(" "), " ", "a space is text the page may need");
  assert.equal(insertableText(""), undefined, "an empty paste sends nothing");
  assert.equal(insertableText("a".repeat(2_000)), "a".repeat(1_024), "one insert carries at most 1024 code units");
});
