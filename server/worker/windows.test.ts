/**
 * A Windows remote, checked without one: the layout its data directory and named pipe take, the PowerShell every step
 * is written in, how a script travels to it, and the endpoint steps a pipe does not need. Nothing here runs Windows —
 * it asserts the text and the branch a real Windows host would act on.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import {
  CREATE_PROCESS_LIMIT, connectStep, connectScript, encodedCommand, markers, nodeInstallStep, nodeInstallScript, probeStep, probeScript,
  releaseInstallScript, releaseInstallStep, windowsConnectScript, windowsNodeInstallScript, windowsProbeScript, windowsReleaseInstallScript,
  type ScriptStep,
} from "./bootstrap.ts";
import { endpointFile, workerPaths } from "./paths.ts";
import type { WorkerRelease } from "./release.ts";
import { npmCommand } from "./sync-apply.ts";

const { prepareEndpoint } = await import("./host.ts");

/** A release small enough to keep this file quick; only the install script carries a bundle at all. */
const release: WorkerRelease = {
  id: "0.2.2-0123456789ab",
  entry: "server/worker/main.ts",
  root: "/package",
  files: [{ path: "package.json", mode: 0o644, data: Buffer.from("{}\n") }],
};

const WINDOWS_ENV = { USERPROFILE: "C:\\Users\\dani", LOCALAPPDATA: "C:\\Users\\dani\\AppData\\Local" };

const windowsPaths = () => workerPaths(WINDOWS_ENV, undefined, "win32");
const posixPaths = () => workerPaths({ HOME: "/home/dani" }, undefined, "linux");

test("a Windows remote keeps its data in local app data and reaches its host through a named pipe", () => {
  const paths = windowsPaths();
  assert.equal(paths.home, "C:\\Users\\dani");
  assert.equal(paths.dataDir, "C:\\Users\\dani\\AppData\\Local\\hui-worker");
  assert.equal(paths.stateDir, "C:\\Users\\dani\\AppData\\Local\\hui-worker\\state");
  assert.deepEqual(
    [paths.mirrorDir, paths.agentDir, paths.providersDir, paths.attachmentsDir],
    [
      "C:\\Users\\dani\\AppData\\Local\\hui-worker\\mirror",
      "C:\\Users\\dani\\AppData\\Local\\hui-worker\\mirror\\agent",
      "C:\\Users\\dani\\AppData\\Local\\hui-worker\\mirror\\hui\\providers",
      "C:\\Users\\dani\\AppData\\Local\\hui-worker\\attachments",
    ],
    "everything below the data directory keeps the POSIX layout",
  );
  // PI resolves its own agent directory, and does so with the separator of the machine it runs on: the remote's.
  assert.match(paths.fallbackAgentDir, /[\\/]\.pi[\\/]agent$/u);
  assert.match(paths.socket, /^\\\\\.\\pipe\\hui-worker-[0-9a-f]{16}$/u);
  assert.equal(paths.socketIsPipe, true);
  assert.equal(endpointFile(paths), undefined, "a pipe is not a file to unlink");
  assert.equal(paths.socket.includes("/tmp") || paths.socket.includes("host.sock"), false, "no socket file and no /tmp fallback");
});

test("the pipe is named after the data directory, so two data directories never share one", () => {
  assert.equal(windowsPaths().socket, windowsPaths().socket, "the same machine asks for the same pipe");
  const other = workerPaths({ ...WINDOWS_ENV, LOCALAPPDATA: "D:\\Local" }, undefined, "win32");
  assert.notEqual(other.socket, windowsPaths().socket);
  assert.equal(other.dataDir, "D:\\Local\\hui-worker");
});

test("a Windows remote falls back to the user's profile for local app data, and ignores XDG_DATA_HOME", () => {
  const paths = workerPaths({ USERPROFILE: "C:\\Users\\dani", XDG_DATA_HOME: "/ignored" }, undefined, "win32");
  assert.equal(paths.dataDir, "C:\\Users\\dani\\AppData\\Local\\hui-worker");
});

test("the POSIX layout stays exactly as it was", () => {
  const paths = posixPaths();
  assert.deepEqual(paths, {
    home: "/home/dani",
    dataDir: "/home/dani/.local/share/hui-worker",
    stateDir: "/home/dani/.local/share/hui-worker/state",
    socket: "/home/dani/.local/share/hui-worker/state/host.sock",
    socketIsPipe: false,
    mirrorDir: "/home/dani/.local/share/hui-worker/mirror",
    agentDir: "/home/dani/.local/share/hui-worker/mirror/agent",
    providersDir: "/home/dani/.local/share/hui-worker/mirror/hui/providers",
    attachmentsDir: "/home/dani/.local/share/hui-worker/attachments",
    fallbackAgentDir: "/home/dani/.pi/agent",
  });
  assert.equal(endpointFile(paths), paths.socket, "a socket file is removed by main.ts and by close()");
  // A data directory too deep for a socket path keeps its short, per-directory socket in /tmp, as before.
  const deep = workerPaths({ HOME: "/home/dani", XDG_DATA_HOME: `/tmp/${"d".repeat(120)}` }, undefined, "linux");
  assert.match(deep.socket, /^\/tmp\/hui-worker-[0-9a-f]{16}\/host\.sock$/u);
  assert.equal(deep.socket, workerPaths({ HOME: "/home/dani", XDG_DATA_HOME: `/tmp/${"d".repeat(120)}` }, undefined, "linux").socket);
});

test("every Windows script stops on the first error, exits explicitly and prints the POSIX markers", () => {
  const scripts = {
    probe: windowsProbeScript(release),
    node: windowsNodeInstallScript("v24.10.0"),
    release: windowsReleaseInstallScript(release, "C:\\Users\\dani\\AppData\\Local\\hui-worker\\node\\node.exe"),
    connect: windowsConnectScript(release, "C:\\Users\\dani\\AppData\\Local\\hui-worker\\node\\node.exe"),
  };
  assert.ok(scripts.probe.includes("HUI_NODE=") && scripts.probe.includes("HUI_OS=Windows ") && scripts.probe.includes("HUI_RELEASE=")
    && scripts.probe.includes("HUI_DIR=") && scripts.probe.includes("HUI_RELEASE=missing") && scripts.probe.includes("HUI_RELEASE=ready"));
  for (const [name, script] of Object.entries(scripts)) {
    assert.ok(script.startsWith("$ErrorActionPreference='Stop'\n"), `${name} stops at the first error`);
    assert.match(script, /\nexit [\d$][^\n]*\n?$/u, `${name} ends with an explicit exit`);
    assert.ok(script.includes("$D = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'hui-worker' }"), `${name} finds its data directory the same way`);
    assert.ok(script.includes("$env:USERPROFILE"), `${name} falls back to the user's profile`);
  }
  assert.ok(scripts.node.includes("HUI_ERROR=Unsupported CPU "), "a CPU with no nodejs.org build says so");
  assert.ok(scripts.release.includes("HUI_ERROR=Could not install HUI on the remote: "), "a failed install names itself in a marker");
  assert.equal(markers("HUI_NODE=C:\\node\\node.exe\r\nHUI_OS=Windows AMD64\r\n").NODE, "C:\\node\\node.exe", "the markers a Windows remote prints are read by the same parser");
  assert.equal(markers("HUI_NODE=C:\\node\\node.exe\r\nHUI_OS=Windows AMD64\r\n").OS, "Windows AMD64", "CRLF line endings are trimmed");
});

test("the Node install downloads nodejs.org's Windows zip for this machine's CPU", () => {
  const script = windowsNodeInstallScript("v24.10.0");
  assert.ok(script.includes("$arch = switch ($env:PROCESSOR_ARCHITECTURE) { 'AMD64' { 'x64' } 'ARM64' { 'arm64' }"));
  assert.ok(script.includes("$url = 'https://nodejs.org/dist/v24.10.0/node-v24.10.0-win-' + $arch + '.zip'"));
  assert.ok(script.includes("Expand-Archive"), "the zip is unpacked the way PowerShell 5.1 can");
  assert.ok(script.includes("$tmp = Join-Path $D ('.node.' + $PID)"), "the download lands in a temporary directory under the data directory");
  assert.ok(script.includes("Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue"), "and that directory is cleaned up, on failure too");
  assert.ok(script.includes("Write-Output ('HUI_NODE=' + (Join-Path (Join-Path $D 'node') 'node.exe'))"));
});

test("the release install untars beside the data directory, runs npm as a script of Node, and prunes old releases", () => {
  const script = windowsReleaseInstallScript(release, "C:\\hui\\node.exe");
  assert.ok(script.includes("$R = Join-Path $D 'releases\\0.2.2-0123456789ab'"));
  assert.ok(script.includes("$T = Join-Path $D ('releases\\.0.2.2-0123456789ab.' + $PID)"), "the unpack happens beside the release, under the data directory");
  assert.ok(script.includes("if (Test-Path -LiteralPath (Join-Path $R '.ready')) { Write-Output 'HUI_RELEASE=ready'; exit 0 }"), "an installed release is not installed again");
  assert.ok(script.includes("$npm = Join-Path (Split-Path -Parent $N) 'node_modules\\npm\\bin\\npm-cli.js'"));
  assert.ok(script.includes("& $N $npm install --omit=dev --no-audit --no-fund --loglevel=error"), "npm runs as node npm-cli.js, never as a .cmd shim");
  assert.ok(script.includes("Select-Object -Skip 3"), "the three newest releases stay");
  assert.ok(script.includes("$_.Name -ne $current"), "and the one the running host was started from");
});

test("the install script carries its bundle on stdin while the probe and connect scripts ride in argv", () => {
  const command = ["ssh", "winbox"];
  const probe = probeStep("windows", command, release);
  const connect = connectStep("windows", command, release, "C:\\hui\\node.exe");
  const install = releaseInstallStep("windows", command, release, "C:\\hui\\node.exe");
  for (const [name, step, script] of [["probe", probe, windowsProbeScript(release)], ["connect", connect, windowsConnectScript(release, "C:\\hui\\node.exe")]] as const) {
    assert.deepEqual(step.argv.slice(0, 6), ["ssh", "winbox", "powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive"], name);
    assert.equal(step.argv[6], "-EncodedCommand", `${name} travels in argv, so stdin stays the bridge's`);
    assert.equal(step.stdin, "", `${name} writes nothing to stdin`);
    assert.equal(Buffer.from(step.argv[7]!, "base64").toString("utf16le"), script, `${name} decodes back to its script`);
  }
  assert.deepEqual(install.argv, ["ssh", "winbox", "powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"]);
  assert.equal(install.stdin, windowsReleaseInstallScript(release, "C:\\hui\\node.exe"), "the install reads its script from stdin");
  assert.ok(install.stdin.includes("[IO.File]::WriteAllText"), "and carries the bundle as one literal, which no command line could hold");
});

test("the encoded command is UTF-16LE base64 and stays inside the CreateProcess limit", () => {
  const script = windowsProbeScript(release);
  assert.equal(encodedCommand(script), Buffer.from(script, "utf16le").toString("base64"));
  assert.equal(Buffer.from(encodedCommand(script), "base64").toString("utf16le"), script);
  const step = probeStep("windows", ["ssh", "winbox"], release);
  const line = step.argv.join(" ").length;
  assert.ok(line <= CREATE_PROCESS_LIMIT, `${line} characters of command line`);
  assert.ok(encodedCommand(windowsConnectScript(release, "C:\\Users\\dani\\AppData\\Local\\hui-worker\\node\\node.exe")).length < 4_000,
    "a realistic connect script encodes to a few kilobytes, far under the limit");
});

test("a script too long for a command line falls back to stdin", () => {
  const command = Array.from({ length: 40 }, (_, index) => `x${index}`.padEnd(1_000, "y"));
  const step = probeStep("windows", command, release);
  assert.deepEqual(step.argv.slice(-2), ["-Command", "-"], "nothing over the limit reaches the remote in argv");
  assert.equal(step.stdin, windowsProbeScript(release));
});

test("the POSIX steps are the same argv and stdin they have always been", () => {
  const command = ["ssh", "devbox"];
  for (const [step, script] of [
    [probeStep("posix", command, release), probeScript(release)],
    [nodeInstallStep("posix", command, "v24.10.0"), nodeInstallScript("v24.10.0")],
    [releaseInstallStep("posix", command, release, "/home/dani/.local/share/hui-worker/node/bin/node"), releaseInstallScript(release, "/home/dani/.local/share/hui-worker/node/bin/node")],
    [connectStep("posix", command, release, "/home/dani/.local/share/hui-worker/node/bin/node"), connectScript(release, "/home/dani/.local/share/hui-worker/node/bin/node")],
  ] as [ScriptStep, string][]) {
    assert.deepEqual(step.argv, ["ssh", "devbox", "sh", "-s"]);
    assert.equal(step.stdin, script);
  }
});

test("a named pipe endpoint skips the socket file's directory, privacy check and chmod", async () => {
  const calls: string[] = [];
  const ops = {
    mkdir: async (path: string) => { calls.push(`mkdir ${path}`); },
    chmod: async (path: string) => { const mode = 0; calls.push(`chmod ${path} ${mode}`); },
    lstat: async (path: string) => { calls.push(`lstat ${path}`); return { uid: process.getuid?.() ?? 0, mode: 0o700 }; },
  };
  const pipe = windowsPaths();
  calls.length = 0;
  await prepareEndpoint(pipe, ops);
  assert.deepEqual(calls, [`mkdir ${pipe.stateDir}`], "a pipe has no directory to create or check, and nothing to chmod");

  // A socket file in a shared directory: every step, and the privacy check refuses one that is not this user's.
  const socket = { ...posixPaths(), socket: "/tmp/hui-worker-shared/host.sock" };
  calls.length = 0;
  await prepareEndpoint(socket, ops);
  assert.deepEqual(calls, [`mkdir ${socket.stateDir}`, `chmod ${socket.stateDir} 0`, "mkdir /tmp/hui-worker-shared", "lstat /tmp/hui-worker-shared"]);
  const foreign = { ...ops, lstat: async () => ({ uid: (process.getuid?.() ?? 0) + 1, mode: 0o700 }) };
  await assert.rejects(prepareEndpoint(socket, foreign), /not private to this user/u);
});

test("a host whose endpoint is a pipe neither chmods nor unlinks the endpoint it binds", async (t) => {
  // A Unix socket stands in for the pipe: what this proves is the branch a pipe takes in `listen`, which is the same on
  // every platform, plus that the host serves a client and closes cleanly. The `close()` half is asserted purely, by
  // `endpointFile` below and in the test above: libuv removes a Unix socket file when its server closes, so a real
  // socket cannot show that nothing was unlinked.
  const root = await mkdtemp(join(tmpdir(), "hui-worker-pipe-endpoint-"));
  t.onTestFinished(() => rm(root, { recursive: true, force: true }));
  const umask = process.umask(0o022);
  t.onTestFinished(() => { process.umask(umask); });
  const hookPort = process.env["HUI_WORKER_HOOK_PORT"];
  process.env["HUI_WORKER_HOOK_PORT"] = "0";
  t.onTestFinished(() => { if (hookPort === undefined) delete process.env["HUI_WORKER_HOOK_PORT"]; else process.env["HUI_WORKER_HOOK_PORT"] = hookPort; });
  const { WorkerHost } = await import("./host.ts");
  const { attachPeer } = await import("./protocol.ts");
  const { connect } = await import("node:net");
  const paths = { ...workerPaths({ HOME: join(root, "home") }, undefined, "linux"), socketIsPipe: true };
  const host = new WorkerHost(paths);
  t.onTestFinished(() => host.close());
  await host.listen();
  const info = await stat(paths.socket);
  assert.equal(info.mode & 0o777, 0o755, "a socket endpoint is chmodded to 0600; a pipe endpoint keeps what the bind gave it");
  const socket = connect(paths.socket);
  const peer = attachPeer(socket, socket);
  assert.equal((await peer.request<{ home: string }>("hello")).home, paths.home, "the host serves a client over the endpoint it bound");
  socket.destroy();
  await host.close();
  assert.equal(endpointFile(paths), undefined, "and a stop has no endpoint file to remove, where a socket's is unlinked");
});

test("npm on Windows runs Node with npm-cli.js, and only falls back to npm.cmd without it", () => {
  assert.deepEqual(npmCommand("win32", "C:\\Program Files\\nodejs\\node.exe", () => true), ["C:\\Program Files\\nodejs\\node.exe", "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js"]);
  assert.deepEqual(npmCommand("win32", "C:\\Program Files\\nodejs\\node.exe", () => false), ["npm.cmd"], "a Node without npm-cli.js has only the shim");
  assert.deepEqual(npmCommand("linux", "/home/dani/.local/share/hui-worker/node/bin/node", () => true), ["/home/dani/.local/share/hui-worker/node/bin/npm"]);
  assert.deepEqual(npmCommand("linux", "/usr/bin/node", () => false), ["npm"]);
  assert.deepEqual(npmCommand("darwin", "/usr/local/bin/node", () => false), ["npm"]);
});
