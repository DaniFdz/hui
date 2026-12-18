/**
 * Real X11 capture against a real X protocol server: Xvfb provides a display, an `ffmpeg` with `x11grab` provides the
 * frames, and the still comes back through this module's own parser. It skips, with the reason, on a machine without
 * either — a gateway with no display never pretends to capture one — and it never stands in a fixture for a capture.
 *
 * What it proves is X11 against Xvfb, not a physical session, and not Wayland: a compositor grants a client its
 * screen at connect time and there is none on this host.
 */
import assert from "node:assert/strict";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { detectBackend } from "./backends.ts";
import { captureStill, jpegSize } from "./capture.ts";
import { waitFor } from "../test-support/wait-for.ts";

const XVFB = "/run/current-system/sw/bin/Xvfb";
const CHROMIUM = "/nix/store/5iyrnmahv0zkpr5b9gy7ynan71p74isk-chromium-157.0.8103.50/bin/chromium";
/** Real ffmpeg builds on this host that carry the XCB grabber; the headless 9.0.x builds here do not. */
const FFMPEG_CANDIDATES = [
  "/nix/store/vlsmir42xjc0naikp69iqfsa7ihxpld1-jellyfin-ffmpeg-8.1.2-5-bin/bin/ffmpeg",
  "/nix/store/m6xbz1q7m302mdfjbdi2nr77rrghq9rv-jellyfin-ffmpeg-7.1.4-3-bin/bin/ffmpeg",
  "/run/current-system/sw/bin/ffmpeg",
];

/** An ffmpeg that can actually grab X11, or the sentence that says why this host cannot prove it. */
function findX11Grabber(): string | undefined {
  const candidates = [process.env["HUI_SCREEN_TEST_FFMPEG"], ...FFMPEG_CANDIDATES].filter((path): path is string => Boolean(path));
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const formats = execFileSync(candidate, ["-hide_banner", "-formats"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      if (formats.includes("x11grab")) return candidate;
    } catch {
      // Not an ffmpeg this test can use; try the next one.
    }
  }
  return undefined;
}

const grabber = findX11Grabber();
const skipReason = !existsSync(XVFB)
  ? `Xvfb is not installed at ${XVFB}, so this host has no X server to capture.`
  : grabber === undefined
    ? "No ffmpeg on this host was built with the x11grab input, so X11 capture cannot be proven here."
    : undefined;

test("X11 capture against Xvfb returns this display's real pixels", { timeout: 120_000 }, async (t) => {
  if (skipReason) {
    t.skip(skipReason);
    return;
  }
  const directory = await mkdtemp(join(tmpdir(), "hui-screen-x11-"));
  const bin = join(directory, "bin");
  await mkdir(bin);
  // The product finds `ffmpeg` on PATH, so the proof hands it one by name rather than by a special case in its code.
  await symlink(grabber!, join(bin, "ffmpeg"));
  let displayNumber = 90;
  while (existsSync(`/tmp/.X11-unix/X${displayNumber}`)) displayNumber += 1;
  const display = `:${displayNumber}`;
  const previousDisplay = process.env["DISPLAY"];
  const previousPath = process.env["PATH"];
  const children: ChildProcess[] = [];
  const stop = () => {
    for (const child of children.splice(0)) child.kill("SIGTERM");
    if (previousDisplay === undefined) delete process.env["DISPLAY"];
    else process.env["DISPLAY"] = previousDisplay;
    if (previousPath === undefined) delete process.env["PATH"];
    else process.env["PATH"] = previousPath;
  };
  t.onTestFinished(async () => {
    stop();
    // Chromium writes into its profile as it goes; the retries let its last write land before the directory goes.
    await rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  children.push(spawn(XVFB, [display, "-screen", "0", "1280x800x24", "-nolisten", "tcp"], { stdio: "ignore" }));
  await waitFor(`the Xvfb display ${display}`, () => existsSync(`/tmp/.X11-unix/X${displayNumber}`));
  process.env["DISPLAY"] = display;
  process.env["PATH"] = `${bin}:${previousPath ?? ""}`;

  const detection = detectBackend();
  assert.ok(detection.available, "an X11 display and an ffmpeg on PATH are a capture");
  assert.equal(detection.source.backend, "x11grab");
  assert.equal(detection.source.command, join(bin, "ffmpeg"));

  const still = await captureStill();
  assert.deepEqual(jpegSize(still.bytes), { width: 1_280, height: 800 }, "the frame is the display's own size");
  assert.equal(still.width, 1_280);
  assert.equal(still.height, 800);
  assert.deepEqual([...still.bytes.subarray(0, 2)], [0xff, 0xd8], "a JPEG starts with its own marker");
  assert.deepEqual([...still.bytes.subarray(-2)], [0xff, 0xd9]);
  assert.ok(still.bytes.length > 1_000, "real pixels, not an empty frame");

  // A second still is a second capture, and a screen nobody painted is still the same picture.
  const unchanged = await captureStill();
  assert.deepEqual(Buffer.from(unchanged.bytes), Buffer.from(still.bytes));

  if (!existsSync(CHROMIUM)) return;
  // Chromium is a real X client: once it paints, the next capture is a different picture.
  children.push(spawn(CHROMIUM, [
    "--no-sandbox", `--user-data-dir=${join(directory, "chromium")}`, "--no-first-run", "--disable-gpu",
    "--window-position=0,0", "--window-size=1280,800",
    "--app=data:text/html,<body style='margin:0;background:%23c00'><h1 style='font:64px sans-serif;color:%23fff'>X11 capture proof</h1></body>",
  ], { stdio: "ignore", env: { ...process.env, DISPLAY: display } }));
  const painted = await waitFor("the painted desktop", async () => {
    const next = await captureStill();
    return Buffer.from(next.bytes).equals(Buffer.from(still.bytes)) ? undefined : next;
  }, { timeoutMs: 60_000 });
  assert.notDeepEqual(Buffer.from(painted.bytes), Buffer.from(still.bytes), "a change on the display reaches the next frame");
});
