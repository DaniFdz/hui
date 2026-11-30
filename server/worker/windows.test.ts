/**
 * A Windows remote, checked without one: the layout its data directory and named pipe take, the PowerShell every step
 * is written in, how a script travels to it, how a connection decides it is talking to one, the PATH a Windows host
 * hands its children, and the endpoint steps a pipe does not need. Nothing here runs Windows — it asserts the text and
 * the branch a real Windows host would act on.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import {
  BootstrapError, CREATE_PROCESS_LIMIT, connectStep, connectScript, detectShellKind, encodedCommand, markers, nodeInstallStep, nodeInstallScript, probeStep,
  probeScript, releaseInstallScript, releaseInstallStep, windowsConnectScript, windowsNodeInstallScript, windowsProbeScript, windowsReleaseInstallScript,
  type ScriptStep, type ShellKind,
} from "./bootstrap.ts";
import { nodeFirst, pathEntry } from "./environment.ts";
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
    assert.ok(script.startsWith("try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }\n$ErrorActionPreference='Stop'\n"),
      `${name} decodes its output as UTF-8 first, without failing a console-less session, then stops at the first error`);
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
  assert.ok(script.includes("$cpu = if ($env:PROCESSOR_ARCHITECTURE -eq 'x86' -and $env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }"),
    "a 32-bit shell on 64-bit Windows reports x86 and hides the real CPU in PROCESSOR_ARCHITEW6432");
  assert.ok(script.includes("$arch = switch ($cpu) { 'AMD64' { 'x64' } 'ARM64' { 'arm64' }"));
  assert.ok(script.includes("if (-not $arch) { Write-Output (\"HUI_ERROR=Unsupported CPU \" + $cpu); exit 1 }"), "and the message names the CPU it actually saw");
  assert.ok(script.includes("$ProgressPreference = 'SilentlyContinue'"), "a non-interactive download draws no progress bars");
  assert.ok(script.indexOf("$ProgressPreference = 'SilentlyContinue'") < script.indexOf("Invoke-WebRequest"), "set before the download");
  assert.ok(script.includes("$url = 'https://nodejs.org/dist/v24.10.0/node-v24.10.0-win-' + $arch + '.zip'"));
  assert.ok(script.includes("Expand-Archive"), "the zip is unpacked the way PowerShell 5.1 can");
  assert.ok(script.includes("$tmp = Join-Path $D ('.node.' + $PID)"), "the download lands in a temporary directory under the data directory");
  assert.ok(script.includes("Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue"), "and that directory is cleaned up, on failure too");
  assert.ok(script.includes("Write-Output ('HUI_NODE=' + (Join-Path (Join-Path $D 'node') 'node.exe'))"));
});

test("the Node version gate reads only the exit code, so a captured stderr cannot fail every candidate", () => {
  const prelude = windowsProbeScript(release);
  const saved = prelude.indexOf("$saved = $ErrorActionPreference");
  const relaxed = prelude.indexOf("$ErrorActionPreference = 'Continue'");
  const gate = prelude.indexOf("try { & $n -e");
  const restored = prelude.indexOf("finally { $ErrorActionPreference = $saved }");
  const verdict = prelude.indexOf("if ($LASTEXITCODE -eq 0) { return $n }");
  assert.ok(saved >= 0 && saved < relaxed && relaxed < gate && gate < restored && restored < verdict, "the gate saves, relaxes, runs, restores, then reads $LASTEXITCODE");
  assert.ok(prelude.includes("*> $null"), "a stray stderr goes nowhere, as a terminating NativeCommandError it would fail every candidate");
  assert.equal(/catch \{[^}]*\$ok/u.test(prelude), false, "no catch turns a candidate into a verdict");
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
  assert.ok(script.includes("$raw = Get-Content -LiteralPath $releaseFile -Raw; if ($raw) { $current = $raw.Trim() }"),
    "an empty state\\release is not a name: Get-Content -Raw answers $null there, and $null.Trim() would stop the script after the swap");
  assert.equal(script.includes("-Raw).Trim()"), false, "nothing trims what may be $null");
});

test("a non-ASCII Node path travels base64-encoded, so a script decoded by a console code page stays ASCII", () => {
  const node = "C:\\Users\\Dani López\\AppData\\Local\\hui-worker\\node\\node.exe";
  for (const script of [windowsReleaseInstallScript(release, node), windowsConnectScript(release, node)]) {
    assert.equal(/[^\x20-\x7E\n]/u.test(script), false, "every byte of the script is printable ASCII");
    const literal = /\$N = \[Text\.Encoding\]::UTF8\.GetString\(\[Convert\]::FromBase64String\('([A-Za-z0-9+/=]*)'\)\)/u.exec(script);
    assert.ok(literal, "the script decodes its own Node path");
    assert.equal(Buffer.from(literal[1]!, "base64").toString("utf8"), node, "and gets that path back byte for byte");
  }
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

test("a connect step too long for a command line is an error, never a script on the bridge's stdin", () => {
  const command = Array.from({ length: 40 }, (_, index) => `x${index}`.padEnd(1_000, "y"));
  assert.throws(
    () => connectStep("windows", command, release, "C:\\hui\\node.exe"),
    (error: unknown) => error instanceof BootstrapError && /carries the session bridge/u.test(error.message),
    "stdin of the connect command belongs to the session bridge, so an oversized line cannot fall back to it",
  );
  // The install step is the one allowed to use stdin, and it still does.
  assert.deepEqual(releaseInstallStep("windows", command, release, "C:\\hui\\node.exe").argv.slice(-2), ["-Command", "-"]);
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

test("npm on Windows runs Node with npm-cli.js, and a Node without it is an error the sync reports", () => {
  assert.deepEqual(npmCommand("win32", "C:\\Program Files\\nodejs\\node.exe", () => true), ["C:\\Program Files\\nodejs\\node.exe", "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js"]);
  // `execFile` refuses a `.cmd` without a shell on Node 20.12 and newer, so there is no shim to fall back to.
  assert.throws(() => npmCommand("win32", "C:\\Program Files\\nodejs\\node.exe", () => false),
    /npm was not found beside node\.exe on this Windows machine; install Node\.js with npm\./u);
  assert.deepEqual(npmCommand("linux", "/home/dani/.local/share/hui-worker/node/bin/node", () => true), ["/home/dani/.local/share/hui-worker/node/bin/npm"]);
  assert.deepEqual(npmCommand("linux", "/usr/bin/node", () => false), ["npm"]);
  assert.deepEqual(npmCommand("darwin", "/usr/local/bin/node", () => false), ["npm"]);
});

test("HUI's Node goes in front of the PATH a Windows host already has, under the spelling Windows used", () => {
  const env: NodeJS.ProcessEnv = { Path: "C:\\Windows\\system32;C:\\Program Files\\Git\\cmd", USERPROFILE: "C:\\Users\\dani" };
  assert.equal(pathEntry(env), "Path", "Windows writes Path, and that is the entry a process inherits");
  nodeFirst(env, "C:\\Program Files\\nodejs", "win32");
  assert.equal(env["Path"], "C:\\Program Files\\nodejs;C:\\Windows\\system32;C:\\Program Files\\Git\\cmd", "git, cmd and the rest stay on it");
  assert.equal(env["PATH"], undefined, "and no second spelling shadows it, which would drop PATH for the host and everything it starts");
  nodeFirst(env, "C:\\Program Files\\nodejs", "win32");
  assert.equal(env["Path"], "C:\\Program Files\\nodejs;C:\\Windows\\system32;C:\\Program Files\\Git\\cmd", "a Node already first is not added twice");
  const none: NodeJS.ProcessEnv = { USERPROFILE: "C:\\Users\\dani" };
  nodeFirst(none, "C:\\node", "win32");
  assert.equal(none["PATH"], "C:\\node", "a Windows environment with no PATH gets only the Node directory, no POSIX default");
  assert.equal(none["PATH"].endsWith(";"), false, "and no trailing separator, which Windows reads as the current directory");
  assert.equal(none["PATH"].split(";").includes(""), false, "no empty entry either, for the same reason");
  const empty: NodeJS.ProcessEnv = { Path: "", USERPROFILE: "C:\\Users\\dani" };
  nodeFirst(empty, "C:\\node", "win32");
  assert.equal(empty["Path"], "C:\\node", "an empty PATH is no PATH: the entry Windows spelled is the one written, and nothing follows it");
});

test("the POSIX login PATH is exactly what it has always been", () => {
  const host = "/home/dani/.local/share/hui-worker/node/bin";
  const login: NodeJS.ProcessEnv = { PATH: "/usr/local/bin:/usr/bin:/bin", SHELL: "/bin/zsh" };
  nodeFirst(login, host, "linux");
  assert.equal(login["PATH"], `${host}:/usr/local/bin:/usr/bin:/bin`);
  const none: NodeJS.ProcessEnv = { SHELL: "/bin/sh" };
  nodeFirst(none, host, "linux");
  assert.equal(none["PATH"], `${host}:/usr/bin:/bin`, "the POSIX fallback stays for an environment with no PATH");
  const first: NodeJS.ProcessEnv = { PATH: `${host}:/usr/bin` };
  nodeFirst(first, host, "linux");
  assert.equal(first["PATH"], `${host}:/usr/bin`, "a Node already first is left alone");
});

const refusal = (message: string, output = "", code?: number): BootstrapError => new BootstrapError(message, output, "shell", code);

test("a POSIX shell answers for a POSIX machine, and nothing else is asked", async () => {
  const asked: ShellKind[] = [];
  const detected = await detectShellKind(async (kind) => {
    asked.push(kind);
    return { NODE: "/usr/bin/node", OS: "Linux x86_64" };
  });
  assert.equal(detected.kind, "posix");
  assert.equal(detected.probe["NODE"], "/usr/bin/node");
  assert.deepEqual(asked, ["posix"], "one question, not two");
});

test("a POSIX shell on a Windows kernel is a Windows machine: Git Bash, MSYS or Cygwin is not a Linux box", async () => {
  for (const os of ["MINGW64_NT-10.0-19045 x86_64", "MSYS_NT-10.0-19045 x86_64", "CYGWIN_NT-10.0-19045 x86_64"]) {
    const asked: ShellKind[] = [];
    const detected = await detectShellKind(async (kind): Promise<Record<string, string>> => {
      asked.push(kind);
      return kind === "posix" ? { OS: os } : { NODE: "C:\\Users\\dani\\AppData\\Local\\hui-worker\\node\\node.exe" };
    });
    assert.equal(detected.kind, "windows", `${os} is asked again as PowerShell, so its setup is the Windows one`);
    assert.equal(detected.probe["NODE"], "C:\\Users\\dani\\AppData\\Local\\hui-worker\\node\\node.exe");
    assert.deepEqual(asked, ["posix", "windows"]);
  }
  // PowerShell failing there is the machine's own failure: there is no POSIX answer to fall back on.
  await assert.rejects(
    detectShellKind(async (kind): Promise<Record<string, string>> => {
      if (kind === "posix") return { OS: "MSYS_NT-10.0-19045 x86_64" };
      throw refusal("powershell.exe exited with code 1.");
    }),
    /powershell\.exe exited with code 1\./u,
  );
});

test("a POSIX shell that is not on the remote is retried with PowerShell, a timeout or spawn failure is not", async () => {
  // `sh` missing: POSIX's 127, cmd.exe's 9009, and 9009 truncated to the 8 bits an exit status has.
  for (const code of [127, 9009, 49]) {
    const asked: ShellKind[] = [];
    const detected = await detectShellKind(async (kind) => {
      asked.push(kind);
      if (kind === "posix") throw refusal("sh exited with code 127.", "", code);
      return { NODE: "C:\\Users\\dani\\AppData\\Local\\hui-worker\\node\\node.exe" };
    });
    assert.equal(detected.kind, "windows", `${code} is a shell that was not found, so PowerShell is asked`);
    assert.deepEqual(asked, ["posix", "windows"]);
  }

  // A machine that will not answer in 90 seconds will not answer PowerShell either, and the user must not wait twice.
  for (const reason of ["timeout", "spawn"] as const) {
    const only: ShellKind[] = [];
    await assert.rejects(
      detectShellKind(async (kind) => {
        only.push(kind);
        throw new BootstrapError(reason === "timeout" ? "The remote did not answer in time." : "Could not run ssh: ENOENT", "", reason);
      }),
      (error: unknown) => error instanceof BootstrapError && error.reason === reason,
    );
    assert.deepEqual(only, ["posix"], `${reason} is asked once, never twice`);
  }
});

test("a POSIX shell that runs and fails is not retried, so its own message reaches the user alone", async () => {
  // 1 is a connect command that ran and failed (`false`), 255 is ssh's own auth or connection failure: neither says the
  // remote has no `sh`, so PowerShell would only add a clause and a second prompt in front of the POSIX answer.
  for (const code of [1, 255]) {
    const asked: ShellKind[] = [];
    await assert.rejects(
      detectShellKind(async (kind) => {
        asked.push(kind);
        throw refusal(`false exited with code ${code}.`, "Host key verification failed.", code);
      }),
      (error: unknown) => {
        assert.ok(error instanceof BootstrapError, "the POSIX failure itself, not a second attempt's summary");
        assert.equal(error.message, `false exited with code ${code}.`, "its message is exactly what the connect command said");
        assert.equal(error.output, "Host key verification failed.", "and its output is passed on unchanged");
        assert.equal(error.code, code, "with the status it failed with");
        assert.equal(error.reason, "shell");
        return true;
      },
    );
    assert.deepEqual(asked, ["posix"], `${code} is asked once, never twice`);
  }
  // A refusal that carries no status at all — a `HUI_ERROR` marker, say — is not a missing shell either.
  const asked: ShellKind[] = [];
  await assert.rejects(
    detectShellKind(async (kind) => {
      asked.push(kind);
      throw refusal("HUI_ERROR=Unsupported operating system FreeBSD");
    }),
    /Unsupported operating system FreeBSD/u,
  );
  assert.deepEqual(asked, ["posix"], "no status is no evidence of a missing sh");
});

test("with the POSIX shell missing and PowerShell failing too, the error carries both attempts' texts", async () => {
  await assert.rejects(
    detectShellKind(async (kind) => {
      if (kind === "posix") throw refusal("sh exited with code 127.", "posix stderr", 127);
      throw refusal("HUI_ERROR=Unsupported CPU x86", "windows stderr");
    }),
    (error: unknown) => {
      assert.ok(error instanceof BootstrapError, "a BootstrapError, so the row shows it as a setup failure");
      assert.ok(error.message.includes("sh exited with code 127."), "the POSIX attempt, whose text says what the connect command did");
      assert.ok(error.message.includes("Unsupported CPU x86"), "and PowerShell's own cause, which would otherwise be lost");
      assert.ok(error.message.indexOf("sh exited") < error.message.indexOf("Unsupported CPU"), "POSIX first");
      assert.ok(error.output.includes("posix stderr") && error.output.includes("windows stderr"), "both stderrs are kept too");
      assert.equal(error.reason, "shell", "two refusals are still a refusal, never a timeout or a spawn failure a caller would treat differently");
      return true;
    },
  );
});
