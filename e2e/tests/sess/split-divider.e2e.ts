/**
 * A split divider is a real separator over real panes: it names the pane before it with `aria-controls`, a press inside
 * the crossing where a row and a column divider meet resizes one of them, Escape puts a drag back on either path, the pair
 * it draws adds no sideways scroll to the workspace, and moving off a divider leaves the page's own cursor behind rather
 * than a page-wide rule the UI SDK's resizable group installed while it was hovered.
 * The second test holds the group's own download: a divider is never swapped out from under a pointer, the drag the
 * fallback was carrying is still saved, Escape cancels one on HUI's own divider, and a focused one keeps the focus when
 * the group takes over (SESS-084).
 */
import { expect, type Locator } from "e2e";
import { test } from "../../fixtures/hui.ts";

/** The group's own chunk, which a test can hold to see HUI's divider still drawing it. */
const RESIZABLE_CHUNK = /\/assets\/resizable-[\w-]+\.js$/u;
/** The library's parts are defined once this rule is in the page: the marker a held download has landed. */
const groupLoaded = async (hui: { pageStyles(): Promise<string[]> }) => (await hui.pageStyles()).some((css) => css.includes("ui-resizable-panel"));

test("a divider names the pane before it, a crossing press moves one divider, Escape puts a drag back, and hovering it leaves the page's cursor", { tags: ["SESS-084"], platforms: ["web"] }, async ({ screen, hui }) => {
  const panes = screen.getByTestId("session-pane");
  const paneId = async (index: number) => (await panes.nth(index).getAttribute("data-session-pane"))!;
  const share = async (target: Locator) => Number(await target.getAttribute("aria-valuenow"));
  const boxes = async () => Promise.all([0, 1, 2].map(async (index) => {
    const box = (await panes.nth(index).boundingBox())!;
    return { width: Math.round(box.width), height: Math.round(box.height) };
  }));
  const heights = async () => (await boxes()).map(({ height }) => height);
  /** The one divider drawn in an orientation, whichever path draws it today. */
  const divider = async (orientation: "vertical" | "horizontal"): Promise<Locator> => {
    for (const candidate of await screen.getByTestId("pane-divider").all()) {
      if (await candidate.getAttribute("aria-orientation") === orientation) return candidate;
    }
    throw new Error(`no ${orientation} divider is drawn`);
  };
  /**
   * The pane a focused divider says it controls: the id of the pane drawn before it, which resolves to that cell and is
   * never a measurement panel (`hui-divider-…-before`, which the group lays out but the page never reads).
   */
  const controlsOf = async (target: Locator, before: number) => {
    await target.focus();
    await expect(target).toBeFocused();
    // The group writes the attribute again after every layout of its own, so the read retries rather than racing it.
    const cell = `hui-pane-${await paneId(before)}`;
    await expect(target).toHaveAttribute("aria-controls", cell);
    expect(await panes.nth(before).getAttribute("id")).toBe(cell);
    expect(await hui.drawn(`#${cell}`)).toBe(true);
  };
  /** The library's page-wide cursor rule, as the page carries it right now (its own text drops the `*` on the pseudos). */
  const cursorRule = async () => (await hui.pageStyles()).filter((css) => /\*,\s*(?:\*)?::before,\s*(?:\*)?::after\s*\{[^}]*cursor\s*:/u.test(css));

  await hui.wideScreen(2200);
  const left = await hui.createSession({ title: "Crossing left" });
  await hui.createSession({ title: "Crossing right" });
  await hui.createSession({ title: "Crossing below" });
  await hui.open(`/sessions/${left.id}`);
  await hui.sessionList();
  await (await hui.sessionMenu("Crossing right")).getByText("Open in split pane", { visible: true }).tap();
  await expect(panes).toHaveCount(2);

  // A row under the first pane makes the crossing: the third session is dropped on that pane's bottom band.
  await hui.sessionList();
  const row = screen.getByTestId("session-row").filter({ hasText: "Crossing below" });
  const rowBox = (await row.boundingBox())!;
  const paneBox = (await panes.nth(0).boundingBox())!;
  await hui.dragBy(row, { dx: paneBox.x + paneBox.width / 2 - (rowBox.x + rowBox.width / 2), dy: paneBox.y + paneBox.height - 24 - (rowBox.y + rowBox.height / 2) }, async () => {
    await expect(screen.getByText("Split", { exact: true, visible: true })).toBeVisible();
  });
  await expect(panes).toHaveCount(3);

  // The cells are drawn in pane-id order: the first is the top-left pane (above the row divider) and the third is the
  // bottom-left one, the last pane of its column, which the column divider follows.
  const rowDivider = await divider("horizontal");
  const columnDivider = await divider("vertical");
  await expect(panes.nth(0).getByTestId("session-title")).toHaveText("Crossing left");
  await expect(panes.nth(2).getByTestId("session-title")).toHaveText("Crossing below");
  await controlsOf(rowDivider, 0);
  await controlsOf(columnDivider, 2);

  // The crossing is the group's own band, so both boxes are read once the group is the divider on screen: HUI's fallback
  // draws a six-pixel host inside a wider band of its own, which is another thing to press.
  await expect.poll(() => hui.drawn("ui-resizable-handle")).toBe(true);
  expect(await hui.drawn("resizable-divider")).toBe(false);

  // A press on the column divider's fourteen-pixel band is the column's alone. The drag moves both axes, so a row handle
  // that took the press too would move the row's share as well; it must not.
  // The point is the band's first whole pixel, read off the column handle, which the row's inset never moves: a pointer
  // coordinate is a whole pixel, so it is rounded up into the band rather than left of it. Measured from the row handle's
  // own end instead, the press would slide right with the handle once the inset was gone, landing outside it and proving
  // nothing.
  const columnBounds = (await columnDivider.boundingBox())!;
  const rowBounds = (await rowDivider.boundingBox())!;
  const crossing = { x: Math.ceil(columnBounds.x), y: Math.round(rowBounds.y + rowBounds.height / 2) };
  expect(crossing.x - columnBounds.x).toBeLessThan(1);
  const before = { column: await share(columnDivider), row: await share(rowDivider), heights: await heights() };
  await screen.swipe({ from: crossing, to: { x: crossing.x + 60, y: crossing.y + 60 } });
  await expect.poll(() => share(columnDivider)).toBeGreaterThan(before.column);
  expect(await share(rowDivider)).toBe(before.row);
  expect(await heights()).toEqual(before.heights);
  // The same crossing for a pointer this target cannot press with: the library counts a handle's own edge as a hit, and
  // adds five pixels either side of a handle for a finger or a pen, so the two handles must also stay more than ten
  // pixels apart. The row handle's fifteen pixels of inset leave eleven.
  expect(columnBounds.x - (rowBounds.x + rowBounds.width)).toBeGreaterThan(10);

  // The group spans the pair it draws: once the SDK handle is on screen and a drag has moved it, the workspace has no
  // sideways scroll range of its own.
  const workspace = await hui.textOverflow(".chat-split-view");
  expect(workspace).not.toBeNull();
  expect(workspace!.scrollWidth).toBe(workspace!.clientWidth);

  // Escape during a drag puts the split back where it started, before the pointer even lifts.
  const started = await share(rowDivider);
  const startHeights = await heights();
  await hui.dragBy(rowDivider, { dx: 0, dy: 60 }, async () => {
    await expect.poll(() => share(rowDivider)).toBeGreaterThan(started);
    await hui.keyboard.down("Escape");
    await hui.keyboard.up("Escape");
  });
  await expect.poll(() => share(rowDivider)).toBe(started);
  expect(await heights()).toEqual(startHeights);

  // Hovering a divider is the library's page-wide cursor; leaving it puts the page's own cursor back, on the body and in
  // the transcript, and takes the rule out of the page with it. The drag ended on the row divider, whose hover still holds
  // the library's page-wide rule, so the page's own cursor is read once the pointer has left it.
  const transcript = screen.getByTestId("transcript").first();
  await hui.peek(transcript);
  await expect.poll(async () => (await cursorRule()).length).toBe(0);
  const bodyCursor = await hui.cursorOf("body");
  const transcriptCursor = await hui.cursorOf("[data-testid=\"transcript\"]");
  expect(bodyCursor).not.toBeNull();
  expect(transcriptCursor).not.toBeNull();
  await rowDivider.hover();
  await expect.poll(() => hui.cursorOf("body")).not.toBe(bodyCursor);
  expect((await cursorRule()).length).toBeGreaterThan(0);
  await hui.peek(transcript);
  await expect.poll(() => hui.cursorOf("body")).toBe(bodyCursor);
  await expect.poll(() => hui.cursorOf("[data-testid=\"transcript\"]")).toBe(transcriptCursor);
  await expect.poll(async () => (await cursorRule()).length).toBe(0);
});

test("a divider held by its download is never swapped under a pointer, and a focused one keeps the focus the group takes over", { tags: ["SESS-084"], platforms: ["web"] }, async ({ screen, hui }) => {
  // The group's chunk is held, so HUI's own divider is the one on screen while the download is in flight.
  const held = await hui.intercept("GET", RESIZABLE_CHUNK);
  const panes = screen.getByTestId("session-pane");
  const width = async () => Math.round((await panes.nth(0).boundingBox())!.width);
  await hui.wideScreen(2200);
  const left = await hui.createSession({ title: "Held left" });
  await hui.createSession({ title: "Held right" });
  await hui.open(`/sessions/${left.id}`);
  await hui.sessionList();
  await (await hui.sessionMenu("Held right")).getByText("Open in split pane", { visible: true }).tap();
  const divider = screen.getByTestId("pane-divider").first();
  await expect(divider).toHaveCount(1);
  await held.arrived();
  expect(await hui.drawn("ui-resizable-handle")).toBe(false);
  // HUI's own divider names the pane before it while the group is still held, not only the handle that will replace it:
  // the fallback's separator points at the real pane's cell, and the read retries rather than racing the swap.
  const controlled = `hui-pane-${(await panes.nth(0).getAttribute("data-session-pane"))!}`;
  await expect(divider).toHaveAttribute("aria-controls", controlled);

  // A keyboard operator reaches HUI's divider while the download is still in flight; the focus follows it to the handle.
  await divider.focus();
  await expect(divider).toBeFocused();
  // Escape during a drag puts the split back on this path too, before the pointer even lifts, and commits nothing: the
  // split is the one the drag began at. The chunk is still held, so nothing was swapped out from under the pointer.
  const cancelled = await width();
  const cancelledRatio = (await divider.getAttribute("aria-valuenow"))!;
  await hui.dragBy(divider, { dx: 100, dy: 0 }, async () => {
    await expect.poll(width).toBeGreaterThan(cancelled);
    await hui.keyboard.down("Escape");
    await hui.keyboard.up("Escape");
    await expect.poll(width).toBe(cancelled);
  });
  await expect(divider).toHaveAttribute("aria-valuenow", cancelledRatio);
  expect(await hui.drawn("ui-resizable-handle")).toBe(false);
  // A drag on it is not interrupted when the download lands: the swap waits for the pointer to lift.
  const started = await width();
  await hui.dragBy(divider, { dx: 120, dy: 0 }, async () => {
    await expect.poll(width).toBeGreaterThan(started);
    await held.deliver();
    await expect.poll(() => groupLoaded(hui)).toBe(true);
    expect(await hui.drawn("ui-resizable-handle")).toBe(false);
  });
  await expect.poll(() => hui.drawn("ui-resizable-handle")).toBe(true);
  expect(await width()).toBeGreaterThan(started);
  await expect(divider).toBeFocused();

  // The swap happened after the lift, so the drag the fallback was carrying still ended where it should: the split was
  // saved, and the reload opens it again rather than the 50/50 it would show had `resize-end` been lost with the swap.
  const dragged = await width();
  const ratio = (await divider.getAttribute("aria-valuenow"))!;
  expect(Number(ratio)).toBeGreaterThan(50);
  await hui.reload();
  const reloaded = screen.getByTestId("pane-divider").first();
  await expect(reloaded).toHaveAttribute("aria-valuenow", ratio);
  await expect.poll(width).toBe(dragged);
});
