/** The gateway host's own screen in a Work view (WORK-086): Screen in the + menu opens it, frames arrive through the
 * gateway's real capture path from the fixture display's capture tool, Stop ends the capture and keeps the last frame,
 * Start resumes it, and hiding the view stops streaming. Nothing here takes a pointer, a key or a click. */
import { expect } from "e2e";
import { test } from "../../fixtures/hui.ts";
import { hideWork, openWork, reopenWork } from "./work-views.ts";

test("the screen view streams the gateway host's screen read-only, stops and starts on request", { tags: ["WORK-086"] }, async ({ screen, hui }) => {
  const repository = await hui.repository();
  const session = await hui.createSession({ title: "Watch the screen", cwd: repository.path });
  const pane = screen.getByLabel("Work pane");

  await hui.open(`/sessions/${session.id}`);
  await openWork(screen, "Screen");

  await expect(pane.getByRole("tab", "Screen")).toHaveAttribute("aria-selected", "true");
  await expect(pane.getByText("The gateway host's screen · read only")).toBeVisible();
  // The frame is a real JPEG that crossed the gateway's ticket, transport, parser and this pane: the display's size is
  // the fixture tool's, and it is drawn once the socket delivered it.
  await expect(pane.getByRole("img", "The gateway host's screen")).toBeVisible({ timeout: 30_000 });
  await expect(pane.getByText("Live · X11 · 480×300")).toBeVisible();

  // Stop ends the capture for this device, and the last frame stays on screen.
  await pane.getByRole("button", "Stop").tap();
  await expect(pane.getByText("Ready · X11 · 480×300")).toBeVisible();
  await expect(pane.getByRole("img", "The gateway host's screen")).toBeVisible();

  // Start asks the gateway for the loop again; the same view follows it without a reload.
  await pane.getByRole("button", "Start").tap();
  await expect(pane.getByText("Live · X11 · 480×300")).toBeVisible();

  // A hidden view stops streaming and a shown one opens a fresh socket: the frame comes back.
  await hideWork(screen);
  await reopenWork(screen, "Screen");
  await expect(pane.getByRole("img", "The gateway host's screen")).toBeVisible({ timeout: 30_000 });
});
