import assert from "node:assert/strict";
import { test } from "vitest";
import type { ScreenStatus, ScreenViewState } from "../api/schema/screen.ts";
import { screenEmptyMessage, screenFrameCaption, screenOffersStart, screenOffersStop, screenPermissionNote, screenStatusText, screenViewerNote } from "./screen.ts";

const unavailable: ScreenStatus = { available: false, permission: "unknown", reason: "This gateway has no display to capture.", maxWidth: 1_280, intervalMs: 250 };
const ready: ScreenStatus = { available: true, backend: "x11grab", permission: "unknown", maxWidth: 1_280, intervalMs: 250 };
const live: ScreenViewState = { type: "state", capturing: true, backend: "x11grab", permission: "unknown", display: { width: 1_280, height: 800 }, maxWidth: 1_280, intervalMs: 250, viewers: 1 };
const idle: ScreenViewState = { ...live, capturing: false };

test("a gateway that cannot capture says why, and offers no control it cannot honour", () => {
  assert.deepEqual(screenStatusText({ connection: "idle", status: unavailable }), { text: unavailable.reason!, tone: "error" });
  assert.equal(screenEmptyMessage(unavailable), unavailable.reason);
  assert.equal(screenOffersStart(unavailable, undefined), false);
  assert.equal(screenOffersStop(unavailable, undefined), false);
  assert.equal(screenEmptyMessage(ready), undefined, "a gateway that can capture has no excuse to show");
});

test("the status line names the backend and the display the frames really have", () => {
  assert.deepEqual(screenStatusText({ connection: "connecting", status: ready }), { text: "Connecting…", tone: "waiting" });
  assert.deepEqual(screenStatusText({ connection: "live", status: ready, state: live }), { text: "Live · X11 · 1280×800", tone: "live" });
  assert.deepEqual(screenStatusText({ connection: "live", status: ready, state: idle }), { text: "Ready · X11 · 1280×800", tone: "idle" });
  assert.deepEqual(screenStatusText({ connection: "disconnected", status: ready, state: live }), { text: "Disconnected · the last frame stays", tone: "error" });
  // A backend that exists but cannot capture says so, instead of looking ready beside the last frame it ever drew.
  assert.deepEqual(screenStatusText({ connection: "live", status: ready, state: { ...idle, reason: "Unknown input format: 'x11grab'" } }), { text: "Unknown input format: 'x11grab'", tone: "error" });
});

test("Start is offered when nothing is captured, Stop while frames run", () => {
  assert.equal(screenOffersStart(ready, idle), true);
  assert.equal(screenOffersStop(ready, idle), false);
  assert.equal(screenOffersStart(ready, live), false);
  assert.equal(screenOffersStop(ready, live), true);
  assert.equal(screenOffersStart(undefined, undefined), false, "a status still being read offers nothing");
  assert.equal(screenOffersStop(undefined, live), false);
});

test("only macOS gates a process, so only macOS carries a permission sentence", () => {
  assert.match(screenPermissionNote("denied")!, /Allow Screen Recording for HUI/u);
  assert.equal(screenPermissionNote("granted"), undefined);
  assert.equal(screenPermissionNote("unknown"), undefined);
});

test("the caption and the viewer count describe a device-wide screen, not a conversation", () => {
  assert.equal(screenFrameCaption(ready), "The gateway host's screen · read only");
  assert.equal(screenFrameCaption(undefined), "The gateway host’s screen");
  assert.equal(screenViewerNote(live), undefined);
  assert.match(screenViewerNote({ ...live, viewers: 3 })!, /3 views/u);
});
