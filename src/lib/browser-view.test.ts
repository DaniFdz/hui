import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import type { BrowserHandoff, BrowserViewState } from "../api/schema/browser.ts";
import {
  browserPreviewBadge, browserPreviewDisplay, browserStepIcon, browserTabOptions, browserViewBadge,
  browserViewEmptyMessage, browserViewStatus, COMPUTER_USE_CARD_PADDING, COMPUTER_USE_CHROME_HEIGHT, COMPUTER_USE_MAX_WIDTH,
  COMPUTER_USE_MIN_WIDTH, COMPUTER_USE_PICKER_HEIGHT, drivingActivity, drivingLabel, fitComputerUseCard, frameRatio,
  handoffNotice, insertableText, operatorDriving, operatorKey, operatorPoint, pointPosition, relativeTime,
  takeoverAvailable, touchMoved, touchWheel,
} from "./browser-view.ts";

const state: BrowserViewState = {
  running: true, mode: "headless",
  tabs: [{ id: "t1", title: "Fixture", url: "http://127.0.0.1:5173/" }, { id: "t4", title: "", url: "https://example.com/docs" }],
  current: "t1", watching: "t1", following: true,
  handoff: null,
};

const chatFrame = { tabId: "t1", title: "Fixture", pageUrl: "http://127.0.0.1:5173/" };

test("takeover is blocked only for the watched quarantined tab", () => {
  const quarantined = { ...state, tabs: [{ ...state.tabs[0]!, quarantined: true }, state.tabs[1]!] };
  assert.equal(takeoverAvailable(quarantined, "live"), false);
  assert.equal(takeoverAvailable({ ...quarantined, watching: "t4" }, "live"), true);
  assert.equal(takeoverAvailable(state, "live"), true);
});

test("pointers map onto the frame without leaving it", () => {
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
  assert.equal(browserViewStatus(state, "incompatible"), "Incompatible");
  assert.equal(browserViewEmptyMessage(state, "idle", true), "The live view is paused.");
  assert.equal(browserViewEmptyMessage(state, "incompatible", true), "The browser view is incompatible with the gateway.");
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

test("the Work pane's badge names every standing of the live view, its handoff included", () => {
  const wait = { tabId: "t1", message: "Sign in.", since: "2026-09-28T09:00:00.000Z", by: "agent" as const };
  const lease = { ...wait, message: "You took control. The agent is stopped.", by: "operator" as const };
  assert.deepEqual(browserViewBadge(state, "live"), { word: "Live", tone: "info", icon: "dot" });
  assert.deepEqual(browserViewBadge({ ...state, watching: null }, "live"), { word: "Idle", tone: "neutral", icon: "pause" });
  assert.deepEqual(browserViewBadge({ ...state, running: false }, "live"), { word: "Stopped", tone: "danger", icon: "x" });
  assert.deepEqual(browserViewBadge(state, "idle"), { word: "Paused", tone: "neutral", icon: "pause" });
  assert.deepEqual(browserViewBadge(undefined, "connecting"), { word: "Connecting…", tone: "info", icon: "spinner" });
  assert.deepEqual(browserViewBadge(state, "reconnecting"), { word: "Reconnecting…", tone: "info", icon: "spinner" });
  assert.deepEqual(browserViewBadge(state, "disconnected"), { word: "Disconnected", tone: "danger", icon: "x" });
  assert.deepEqual(browserViewBadge(state, "incompatible"), { word: "Incompatible", tone: "danger", icon: "x" });
  // A connection that is not live says how the connection stands, not whose the tab is.
  assert.deepEqual(browserViewBadge({ ...state, handoff: wait }, "connecting"), { word: "Connecting…", tone: "info", icon: "spinner" });
  assert.deepEqual(browserViewBadge({ ...state, handoff: wait }, "live"), { word: "Your turn", tone: "info", icon: "hand" });
  assert.deepEqual(browserViewBadge({ ...state, handoff: lease }, "live"), { word: "You have control", tone: "neutral", icon: "hand" });
  assert.deepEqual(browserViewBadge({ ...state, handoff: wait, watching: "t4" }, "live"), { word: "Live", tone: "info", icon: "dot" },
    "another tab is still the agent's while the wait holds one");
});

test("the chat card's badge follows the preview's own state, and whose turn it is over it", () => {
  const base = { view: state, connection: "live" as const, live: true, pending: false };
  const live = browserPreviewDisplay({ ...base, frame: chatFrame });
  assert.deepEqual(browserPreviewBadge(live), { word: "Working", tone: "info", icon: "spinner" });
  assert.deepEqual(browserPreviewBadge(browserPreviewDisplay({ ...base, frame: chatFrame, connection: "connecting" })), { word: "Connecting…", tone: "info", icon: "spinner" });
  assert.deepEqual(browserPreviewBadge(browserPreviewDisplay({ ...base, frame: chatFrame, live: false })), { word: "Done", tone: "ok", icon: "check" });
  assert.deepEqual(
    browserPreviewBadge(browserPreviewDisplay({ ...base, frame: chatFrame, live: false, view: { ...state, running: false, tabs: [] } })),
    { word: "Closed", tone: "neutral", icon: "x" },
  );
  // A tab waiting for the operator says whose turn it is, whatever the turn itself is doing.
  const wait: BrowserHandoff = { tabId: "t1", message: "Sign in.", since: "2026-09-28T09:00:00.000Z", by: "agent" };
  const lease: BrowserHandoff = { ...wait, message: "You took control. The agent is stopped.", by: "operator" };
  assert.deepEqual(browserPreviewBadge(live, wait), { word: "Your turn", tone: "info", icon: "hand" });
  assert.deepEqual(browserPreviewBadge(live, lease), { word: "You have control", tone: "neutral", icon: "hand" });
  assert.deepEqual(browserPreviewBadge(browserPreviewDisplay({ ...base, frame: chatFrame, live: false }), lease), { word: "You have control", tone: "neutral", icon: "hand" },
    "the turn ending does not hide whose the tab is");
  assert.deepEqual(browserPreviewBadge(live, null), { word: "Working", tone: "info", icon: "spinner" }, "no handoff, the turn's own word");
});

test("every browser action kind names the glyph its footer step draws, unknown kinds landing on the pointer", () => {
  for (const kind of ["open", "navigate", "back", "forward", "reload", "focus", "close"]) assert.equal(browserStepIcon(kind), "open", kind);
  assert.equal(browserStepIcon("click"), "click");
  assert.equal(browserStepIcon("hover"), "click");
  for (const kind of ["type", "press"]) assert.equal(browserStepIcon(kind), "type", kind);
  assert.equal(browserStepIcon("select"), "select");
  assert.equal(browserStepIcon("scroll"), "scroll");
  assert.equal(browserStepIcon("wait"), "wait");
  for (const kind of ["snapshot", "text", "screenshot", "console"]) assert.equal(browserStepIcon(kind), "check", kind);
  for (const kind of [undefined, "", "resize", "teleport"]) assert.equal(browserStepIcon(kind), "pointer", String(kind));
  // Inherited names are not action kinds: without an own-key check they would hand back a function.
  for (const kind of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    assert.equal(browserStepIcon(kind), "pointer", kind);
  }
});

test("the card's page fits the surface it is centred in without cropping or upscaling", () => {
  assert.equal(frameRatio(undefined), 1.6);
  assert.equal(frameRatio({ width: 1000, height: 500 }), 2);
  // Room for the frame: limited by the surface width at 720px, not by its height.
  assert.deepEqual(fitComputerUseCard({ width: 1200, height: 900 }, { width: 1280, height: 800 }), { width: 720, ratio: 1.6, overflows: false });
  // A short surface bounds the page by height instead, so the card's chrome never pushes it out.
  const short = fitComputerUseCard({ width: 800, height: 400 }, { width: 1280, height: 800 });
  assert.ok(short);
  assert.equal(short.ratio, 1.6);
  assert.equal(short.overflows, false, "a page that fits leaves nothing to scroll");
  assert.ok(short.width - COMPUTER_USE_CARD_PADDING <= (400 - COMPUTER_USE_CHROME_HEIGHT) * 1.6, "the page fits the room left under the chrome");
  // A frame smaller than the room keeps its own pixels.
  assert.deepEqual(fitComputerUseCard({ width: 1200, height: 900 }, { width: 300, height: 200 }), { width: 328, ratio: 1.5, overflows: false });
  // A tall phone-shaped page in a short surface stops at the card's narrowest and says the card overflows it.
  const tall = fitComputerUseCard({ width: 800, height: 400 }, { width: 390, height: 844 });
  assert.ok(tall);
  assert.ok(tall.width >= COMPUTER_USE_MIN_WIDTH, `the card stays at least ${COMPUTER_USE_MIN_WIDTH}px wide, got ${tall.width}`);
  assert.equal(tall.width, COMPUTER_USE_MIN_WIDTH, "the narrowest card the head and footer still fit");
  assert.equal(tall.overflows, true, "the stage scrolls instead of clipping the card top and bottom");
  // Too little room for a card at all: the host falls back to CSS.
  assert.equal(fitComputerUseCard({ width: 800, height: 100 }, { width: 1280, height: 800 }), undefined);
  assert.equal(fitComputerUseCard({ width: 20, height: 900 }, { width: 1280, height: 800 }), undefined);
  // A surface narrower than the narrowest card keeps what room there is rather than overflowing sideways.
  const cramped = fitComputerUseCard({ width: 200, height: 900 }, { width: 390, height: 844 });
  assert.ok(cramped && cramped.width === 200, "the card takes the room it has");
  // The Work pane's picker row takes room from the page, not from the footer.
  const picked = fitComputerUseCard({ width: 800, height: 400 }, { width: 1280, height: 800 }, { chrome: COMPUTER_USE_CHROME_HEIGHT + COMPUTER_USE_PICKER_HEIGHT });
  assert.ok(picked && picked.width < short.width, "a card with its picker row is smaller than one without");
});

/** One rule block of the card's stylesheet, whitespace collapsed, to read a declared number back. */
function cssBlock(selector: string): string {
  const css = readFileSync(new URL("../styles/browser-pane.css", import.meta.url), "utf8");
  const at = css.indexOf(`${selector} {`);
  assert.ok(at >= 0, `${selector} is declared in browser-pane.css`);
  const open = css.indexOf("{", at);
  return css.slice(open + 1, css.indexOf("}", open)).replace(/\s+/gu, " ");
}

function cssPx(block: string, property: string): number {
  const found = block.match(new RegExp(`(?:^|[; ])${property}:\\s*([0-9.]+)px`, "u"));
  assert.ok(found, `${property} is a px length in "${block}"`);
  return Number(found[1]);
}

test("the chrome the card subtracts is the height its stylesheet draws", () => {
  const card = cssBlock(".hui-cu");
  const padding = card.match(/padding:\s*([0-9.]+)px\s+([0-9.]+)px/u);
  assert.ok(padding, "the card declares its vertical and horizontal padding");
  assert.equal(Number(padding[2]) * 2, COMPUTER_USE_CARD_PADDING, "the card's own horizontal padding");
  const gap = cssPx(card, "gap");
  // `fitComputerUseCard` is only honest while these are the card's real heights: padding, the head, the two gaps
  // between head, window and footer, the chrome bar and the footer.
  const chrome = Number(padding[1]) * 2 + cssPx(cssBlock(".hui-cu__state"), "height") + 2 * gap
    + cssPx(cssBlock(".hui-cu__bar"), "height") + cssPx(cssBlock(".hui-cu__foot"), "min-height");
  assert.equal(chrome, COMPUTER_USE_CHROME_HEIGHT, "COMPUTER_USE_CHROME_HEIGHT matches the card's CSS");
  assert.equal(cssPx(cssBlock(".hui-cu__pick"), "min-height") + gap, COMPUTER_USE_PICKER_HEIGHT, "COMPUTER_USE_PICKER_HEIGHT matches the picker row and its gap");
  assert.equal(cssPx(cssBlock(".hui-browser-pane__card"), "max-width"), COMPUTER_USE_MAX_WIDTH, "COMPUTER_USE_MAX_WIDTH matches the pane's card");
});
