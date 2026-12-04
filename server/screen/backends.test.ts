import assert from "node:assert/strict";
import { test } from "vitest";
import {
  CAPTURE_SPAWN, FRAME_INTERVAL_MS, MAX_STILL_BYTES, MAX_WIDTH, ScreenCaptureError, STILL_TIMEOUT_MS, detectBackend, ffmpegArgs,
  findExecutable, runStill, x11Screen, type CaptureSource,
} from "./backends.ts";

/** A `PATH` where exactly these names resolve, so no test depends on what this host has installed. */
const only = (...paths: string[]) => (path: string) => paths.includes(path);

const frameRate = String(Math.round(1_000 / FRAME_INTERVAL_MS));

test("X11 capture runs the pinned ffmpeg argv, as an argv and never a shell", () => {
  const detection = detectBackend({ platform: "linux", env: { DISPLAY: ":99", PATH: "/opt/bin:/usr/bin" }, isExecutable: only("/opt/bin/ffmpeg") });
  assert.equal(detection.available, true);
  assert.ok(detection.available);
  assert.equal(detection.permission, "unknown");
  assert.equal(detection.source.backend, "x11grab");
  assert.equal(detection.source.command, "/opt/bin/ffmpeg");
  assert.deepEqual(detection.source.args, [
    "-hide_banner", "-loglevel", "error", "-f", "x11grab", "-framerate", "4", "-i", ":99.0",
    "-vf", "scale='min(1280,iw)':-2", "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "5", "-",
  ]);
  // A still asks the same command for one frame, so it can run under a deadline instead of streaming forever.
  assert.deepEqual(detection.source.stillArgs, [...detection.source.args.slice(0, -1), "-frames:v", "1", "-"]);
  assert.equal(detection.source.env["DISPLAY"], ":99");
  // The whole command is one argv element per flag: nothing here is ever handed to a shell.
  assert.ok(detection.source.args.every((argument) => !/[;&|`$]/u.test(argument)));
  assert.equal(CAPTURE_SPAWN.shell, false);
  assert.equal(CAPTURE_SPAWN.windowsHide, true);
  assert.deepEqual(CAPTURE_SPAWN.stdio, ["ignore", "pipe", "pipe"]);
  assert.ok(STILL_TIMEOUT_MS > 0 && STILL_TIMEOUT_MS <= 60_000);
  assert.ok(MAX_STILL_BYTES >= 1024 * 1024);
  assert.equal(MAX_WIDTH, 1_280);
  assert.equal(frameRate, "4");
});

test("Wayland prefers grim, and X11 is the fallback a Wayland session may still use", () => {
  const wayland = detectBackend({ platform: "linux", env: { WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0", PATH: "/bin" }, isExecutable: only("/bin/grim", "/bin/ffmpeg") });
  assert.ok(wayland.available);
  assert.equal(wayland.source.backend, "grim");
  assert.deepEqual(wayland.source.args, ["-t", "jpeg", "-"]);
  assert.deepEqual(wayland.source.stillArgs, ["-t", "jpeg", "-"]);

  const throughXwayland = detectBackend({ platform: "linux", env: { WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0", PATH: "/bin" }, isExecutable: only("/bin/ffmpeg") });
  assert.ok(throughXwayland.available);
  assert.equal(throughXwayland.source.backend, "x11grab");
  assert.deepEqual(throughXwayland.source.args.slice(0, 8), ["-hide_banner", "-loglevel", "error", "-f", "x11grab", "-framerate", "4", "-i"]);
  assert.equal(throughXwayland.source.args[8], ":0.0");
});

test("a display number is completed, because x11grab needs one", () => {
  assert.equal(x11Screen(":0"), ":0.0");
  assert.equal(x11Screen(":99"), ":99.0");
  assert.equal(x11Screen(":99.0"), ":99.0");
  assert.equal(x11Screen("host:10.1"), "host:10.1");
  assert.equal(x11Screen("localhost:2"), "localhost:2.0");
});

test("Windows captures through gdigrab", () => {
  const detection = detectBackend({ platform: "win32", env: { PATH: "C:\\tools" }, isExecutable: only("C:\\tools\\ffmpeg.exe") });
  assert.ok(detection.available);
  assert.equal(detection.source.backend, "gdigrab");
  assert.equal(detection.source.command, "C:\\tools\\ffmpeg.exe");
  assert.deepEqual(detection.source.args, [
    "-hide_banner", "-loglevel", "error", "-f", "gdigrab", "-framerate", "4", "-i", "desktop",
    "-vf", "scale='min(1280,iw)':-2", "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "5", "-",
  ]);
});

test("nothing to capture says what is missing, and reading it starts nothing", () => {
  const headless = detectBackend({ platform: "linux", env: { PATH: "/bin" }, isExecutable: () => false });
  assert.equal(headless.available, false);
  assert.ok(!headless.available);
  assert.equal(headless.permission, "unknown");
  assert.equal(headless.reason, "This gateway has no display to capture.");

  const noFfmpeg = detectBackend({ platform: "linux", env: { DISPLAY: ":0", PATH: "/bin" }, isExecutable: () => false });
  assert.ok(!noFfmpeg.available);
  assert.equal(noFfmpeg.reason, "The gateway cannot capture its screen: ffmpeg was not found on PATH.");

  const noGrim = detectBackend({ platform: "linux", env: { WAYLAND_DISPLAY: "wayland-0", PATH: "/bin" }, isExecutable: () => false });
  assert.ok(!noGrim.available);
  assert.equal(noGrim.reason, "The gateway cannot capture its screen: grim was not found on PATH.");

  const both = detectBackend({ platform: "linux", env: { WAYLAND_DISPLAY: "wayland-0", DISPLAY: ":0", PATH: "/bin" }, isExecutable: () => false });
  assert.ok(!both.available);
  assert.equal(both.reason, "The gateway cannot capture its screen: grim or ffmpeg was not found on PATH.");

  const windows = detectBackend({ platform: "win32", env: { PATH: "C:\\windows" }, isExecutable: () => false });
  assert.ok(!windows.available);
  assert.equal(windows.reason, "The gateway cannot capture its screen: ffmpeg was not found on PATH.");

  const mac = detectBackend({ platform: "darwin", env: { PATH: "/usr/bin" }, isExecutable: () => false });
  assert.equal(mac.available, false);
  assert.ok(!mac.available);
  assert.equal(mac.reason, "Reading this Mac's screen is not supported yet.");
});

test("a PATH lookup takes the first entry holding the tool", () => {
  assert.equal(findExecutable("ffmpeg", "/first:/second", only("/second/ffmpeg")), "/second/ffmpeg");
  assert.equal(findExecutable("ffmpeg", "/first:/second", only("/first/ffmpeg", "/second/ffmpeg")), "/first/ffmpeg");
  assert.equal(findExecutable("ffmpeg", "/first:", only("/first/ffmpeg")), "/first/ffmpeg");
  assert.equal(findExecutable("ffmpeg", "", only("/first/ffmpeg")), undefined);
});

/** A source running this Node as an arbitrary tiny program: a real child, without needing a capture tool. */
const nodeSource = (script: string, still = script): CaptureSource => ({
  backend: "x11grab", command: process.execPath, args: ["-e", script], stillArgs: ["-e", still], env: process.env,
});

test("a still is a real child's stdout, under a deadline and a byte cap", async () => {
  const still = await runStill(nodeSource('process.stdout.write("picture bytes")'));
  assert.equal(still.toString("utf8"), "picture bytes");

  await assert.rejects(runStill(nodeSource('process.stderr.write("x11grab: no display\\n"); process.exit(3)')), (error: unknown) => {
    assert.ok(error instanceof ScreenCaptureError);
    assert.equal(error.status, 502);
    assert.equal(error.message, "x11grab: no display");
    return true;
  });

  await assert.rejects(runStill(nodeSource('process.stdout.write("x".repeat(4_096))'), { maxBytes: 1_024 }), /more than a still can hold/u);

  // A tool that never answers costs one deadline, then the child is killed rather than left running.
  const started = Date.now();
  await assert.rejects(runStill(nodeSource("setInterval(() => {}, 1_000)"), { timeoutMs: 150 }), (error: unknown) => {
    assert.ok(error instanceof ScreenCaptureError);
    assert.equal(error.status, 504);
    return true;
  });
  assert.ok(Date.now() - started >= 100, "the deadline is what ended the still");
});

test("ffmpeg's argv carries the frame rate and the scale the status route publishes", () => {
  const args = ffmpegArgs(["-f", "x11grab", "-framerate", frameRate, "-i", ":0.0"], false);
  assert.ok(args.some((argument) => argument.includes(`${MAX_WIDTH}`)));
  assert.ok(args.includes("-loglevel"));
  assert.equal(args.at(-1), "-");
});
