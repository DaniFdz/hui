/**
 * A split divider is a real separator over real panes: it names the pane before it with `aria-controls`, a press exactly
 * where a row and a column divider cross resizes one of them, Escape puts a drag back, and moving off a divider leaves the
 * page's own cursor behind rather than a page-wide rule the UI SDK's resizable group installed while it was hovered.
 * The second test holds the group's own download: a divider is never swapped out from under a pointer, and a focused one
 * keeps the focus when the group takes over (SESS-084).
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
  const heights = async () => Promise.all([0, 1, 2].map(async (index) => Math.round((await panes.nth(index).boundingBox())!.height)));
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
    const controls = await target.getAttribute("aria-controls");
    expect(controls).toBe(await panes.nth(before).getAttribute("id"));
    expect(controls).toBe(`hui-pane-${await paneId(before)}`);
    expect(await hui.drawn(`#${controls}`)).toBe(true);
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
  // The group is laid out exactly over the pair: the divider adds no sideways scroll range to the workspace it sits in.
  const workspace = await hui.textOverflow(".chat-split-view");
  expect(workspace).not.toBeNull();
  expect(workspace!.scrollWidth).toBe(workspace!.clientWidth);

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

  // A press exactly where the two lines cross moves the column divider only: the row's handle stops short of it.
  const columnBox = (await columnDivider.boundingBox())!;
  const rowBounds = (await rowDivider.boundingBox())!;
  const crossing = { x: columnBox.x + columnBox.width / 2, y: rowBounds.y + rowBounds.height / 2 };
  const before = { column: await share(columnDivider), row: await share(rowDivider), heights: await heights() };
  await screen.swipe({ from: crossing, to: { x: crossing.x + 80, y: crossing.y } });
  await expect.poll(() => share(columnDivider)).toBeGreaterThan(before.column);
  expect(await share(rowDivider)).toBe(before.row);
  expect(await heights()).toEqual(before.heights);

  // Escape during a drag puts the split back where it started, before the pointer even lifts.
  await hui.dragBy(rowDivider, { dx: 0, dy: 60 }, async () => {
    await expect.poll(() => share(rowDivider)).toBeGreaterThan(before.row);
    await hui.keyboard.down("Escape");
    await hui.keyboard.up("Escape");
  });
  await expect.poll(() => share(rowDivider)).toBe(before.row);
  expect(await heights()).toEqual(before.heights);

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

  // A keyboard operator reaches HUI's divider while the download is still in flight; the focus follows it to the handle.
  await divider.focus();
  await expect(divider).toBeFocused();
  // A drag on it is not interrupted when the download lands: the swap waits for the pointer to lift.
  const before = await width();
  await hui.dragBy(divider, { dx: 120, dy: 0 }, async () => {
    await expect.poll(width).toBeGreaterThan(before);
    await held.deliver();
    await expect.poll(() => groupLoaded(hui)).toBe(true);
    expect(await hui.drawn("ui-resizable-handle")).toBe(false);
  });
  await expect.poll(() => hui.drawn("ui-resizable-handle")).toBe(true);
  expect(await width()).toBeGreaterThan(before);
  await expect(divider).toBeFocused();
});
