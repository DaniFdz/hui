/**
 * Getting a remote ready through nothing but its connect command, whichever shell it answers with.
 *
 * A POSIX remote is every step's default: `<command> sh -s` with a POSIX script on stdin, which works the same for
 * `ssh host`, `docker exec -i box` or `kubectl exec -i pod --`: no quoting survives two shells, nothing is assumed
 * about the remote login shell, and no secret ever travels in argv.
 *
 * A Windows remote answers with `powershell.exe` (PowerShell 5.1, which every Windows 11 has; PowerShell 7's `pwsh` is
 * a later option, not probed for). Every Windows script sets `[Console]::OutputEncoding` to UTF-8 before anything else,
 * so the `HUI_*` markers reach `runScript`'s UTF-8 decode whatever the user's code page is, then sets
 * `$ErrorActionPreference='Stop'`, ends with an explicit `exit`, and prints the same `HUI_*` markers the POSIX scripts
 * print, so `markers()` reads both.
 *
 * Which shell a remote has is detected per connection (`detectShellKind`, used by `workers.ts`) and never written down:
 * the scripts are built for a `ShellKind` handed in, never for the platform of the machine building them.
 *
 * A script travels in argv while the whole command line fits Windows' 32,767-character CreateProcess limit, as
 * `-EncodedCommand` (base64 of its UTF-16LE bytes) so no shell in front of it can quote it wrong; nothing then touches
 * stdin, which the connect step must leave to the bridge. A script too long for that — the release install, whose
 * bundle is megabytes — travels on stdin through `-Command -`, which has no such bound. The connect step never falls
 * back to stdin: it either fits in argv or it is an error.
 */
import { spawn } from "node:child_process";
import { releaseBundle, type WorkerRelease } from "./release.ts";
import { shellQuote } from "./workers.ts";

export type ConnectCommand = readonly string[];

/** Which shell a remote answers with. Detected on open and kept for that connection only. */
export type ShellKind = "posix" | "windows";

/** One script handed to a remote: what to spawn, and the script on stdin (`""` when it travelled in argv). */
export type ScriptStep = { argv: string[]; stdin: string };

export class BootstrapError extends Error {
  override name = "BootstrapError";
  readonly output: string;
  /** Why the script failed: the remote answered and refused it (`shell`), never answered it (`timeout`), or could not be
   * spawned at all (`spawn`). Shell detection retries PowerShell only when the remote could not find `sh` at all, never
   * after a refusal: a machine that will not answer in 90 seconds will not answer PowerShell either, and a connect
   * command that asks for a password would ask twice. */
  readonly reason: BootstrapFailure;
  /** The exit status of the command that refused the script, when there was one: `undefined` for a `HUI_ERROR` marker,
   * a timeout or a spawn failure. `detectShellKind` reads it to tell a missing `sh` from a shell that ran and failed. */
  readonly code?: number;
  constructor(message: string, output = "", reason: BootstrapFailure = "shell", code?: number) {
    super(message);
    this.output = output;
    this.reason = reason;
    if (code !== undefined) this.code = code;
  }
}

export type BootstrapFailure = "timeout" | "spawn" | "shell";

const PRELUDE = `D="\${XDG_DATA_HOME:-$HOME/.local/share}/hui-worker"
hui_node() {
  for n in "$D/node/bin/node" "$(command -v node 2>/dev/null)" "$HOME/.local/bin/node" /usr/local/bin/node /usr/bin/node /opt/homebrew/bin/node $(ls -d "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.volta/bin/node 2>/dev/null | sort -r); do
    if [ -n "$n" ] && [ -x "$n" ] && [ -x "$(dirname "$n")/npm" ] && "$n" -e 'process.exit(parseInt(process.versions.node)>=24?0:1)' >/dev/null 2>&1; then
      echo "$n"; return 0
    fi
  done
  return 1
}
`;

export function probeScript(release: WorkerRelease): string {
  return `${PRELUDE}
N="$(hui_node || true)"
echo "HUI_NODE=$N"
echo "HUI_OS=$(uname -s) $(uname -m)"
if [ -f "$D/releases/${release.id}/.ready" ]; then echo "HUI_RELEASE=ready"; else echo "HUI_RELEASE=missing"; fi
echo "HUI_DIR=$D"
`;
}

/** Installs the gateway's own Node version into the HUI data directory. */
export function nodeInstallScript(version: string): string {
  return `set -e
${PRELUDE}
case "$(uname -s)" in Linux) os=linux ;; Darwin) os=darwin ;; *) echo "HUI_ERROR=Unsupported operating system $(uname -s)"; exit 1 ;; esac
# nodejs.org builds need glibc; Alpine and other musl systems bring their own.
if [ "$os" = linux ] && { ls /lib/ld-musl-* >/dev/null 2>&1 || ldd --version 2>&1 | grep -qi musl; }; then
  echo "HUI_ERROR=This remote uses musl (Alpine Linux), where HUI cannot install Node.js. Install Node.js 24 or newer and npm there (for example apk add nodejs npm) and connect again"; exit 1
fi
case "$(uname -m)" in x86_64|amd64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) echo "HUI_ERROR=Unsupported CPU $(uname -m)"; exit 1 ;; esac
url="https://nodejs.org/dist/${version}/node-${version}-$os-$arch.tar.gz"
mkdir -p "$D"
tmp="$D/.node.$$"
rm -rf "$tmp"; mkdir -p "$tmp"
if command -v curl >/dev/null 2>&1; then curl -fsSL "$url" -o "$tmp/node.tgz"
elif command -v wget >/dev/null 2>&1; then wget -q "$url" -O "$tmp/node.tgz"
else echo "HUI_ERROR=Install Node.js 24 or newer, or curl or wget so HUI can install it"; exit 1; fi
tar -xzf "$tmp/node.tgz" -C "$tmp" --strip-components=1
rm -f "$tmp/node.tgz"
rm -rf "$D/node"; mv "$tmp" "$D/node"
echo "HUI_NODE=$D/node/bin/node"
`;
}

const UNPACK = `const fs=require("fs"),path=require("path"),zlib=require("zlib");const root=path.resolve(process.argv[1]);for(const f of JSON.parse(zlib.gunzipSync(Buffer.from(fs.readFileSync(0,"utf8"),"base64")))){const p=path.resolve(root,f.path);if(!p.startsWith(root+path.sep))throw new Error("bad path");fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,Buffer.from(f.data,"base64"),{mode:f.mode});}`;

/** The same unpacking, reading the bundle from the file named in `process.argv[2]`: on Windows nothing multi-megabyte
 * crosses a pipe whose encoding PowerShell would choose. */
const UNPACK_FILE = `const fs=require("fs"),path=require("path"),zlib=require("zlib");const root=path.resolve(process.argv[1]);for(const f of JSON.parse(zlib.gunzipSync(Buffer.from(fs.readFileSync(process.argv[2],"utf8"),"base64")))){const p=path.resolve(root,f.path);if(!p.startsWith(root+path.sep))throw new Error("bad path");fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,Buffer.from(f.data,"base64"),{mode:f.mode});}`;

/** Unpacks the release and installs its npm dependencies, atomically. */
export function releaseInstallScript(release: WorkerRelease, node: string): string {
  const bundle = releaseBundle(release).replace(/.{1,76}/gu, "$&\n");
  return `set -e
${PRELUDE}
N=${shellQuote(node)}
R="$D/releases/${release.id}"
if [ -f "$R/.ready" ]; then echo "HUI_RELEASE=ready"; exit 0; fi
T="$D/releases/.${release.id}.$$"
rm -rf "$T"; mkdir -p "$T"
cat > "$T/.bundle" <<'__HUI_BUNDLE__'
${bundle}__HUI_BUNDLE__
"$N" -e ${shellQuote(UNPACK)} "$T" < "$T/.bundle"
rm -f "$T/.bundle"
cd "$T"
PATH="$(dirname "$N"):$PATH" "$(dirname "$N")/npm" install --omit=dev --no-audit --no-fund --loglevel=error >&2
touch .ready
cd "$D"
if [ -f "$R/.ready" ]; then rm -rf "$T"; else rm -rf "$R"; mv "$T" "$R"; fi
# Keep the three newest releases and the one the running host was started from.
cur="$(cat "$D/state/release" 2>/dev/null || true)"
ls -1dt "$D"/releases/*/ 2>/dev/null | tail -n +4 | while read -r old; do [ "$old" = "$D/releases/$cur/" ] || rm -rf "$old"; done
echo "HUI_RELEASE=ready"
`;
}

/** `exec` hands the rest of stdin to the bridge; the gateway sends nothing
 * until the bridge prints its ready line, so `sh` cannot read ahead into it. */
export function connectScript(release: WorkerRelease, node: string): string {
  return `${PRELUDE}exec ${shellQuote(node)} "$D/releases/${release.id}/${release.entry}" connect\n`;
}

/** PowerShell 5.1, as `powershell.exe`: nothing here is interactive and nothing may read the user's profile, which
 * could change what the script sees. */
const POWERSHELL = "powershell.exe";
const POWERSHELL_FLAGS = ["-NoLogo", "-NoProfile", "-NonInteractive"];
/** Windows' own limit on a command line, in UTF-16 code units. */
export const CREATE_PROCESS_LIMIT = 32_767;

/** The first statement of every Windows script: PowerShell writes a pipe as UTF-16 by default and this process decodes
 * stdout as UTF-8, so a non-ASCII character — in a path, above all — would corrupt the `HUI_*` lines it is read by.
 * Setting it is best effort: with no console attached, as under sshd, PowerShell raises a non-terminating
 * `IOException` ("The handle is invalid"), which `$ErrorActionPreference='Stop'` would then turn into a failed script. */
const WINDOWS_UTF8 = "try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }\n";

/** Where a Windows remote keeps HUI's data, as the first lines of every Windows script: `%LOCALAPPDATA%\hui-worker`,
 * this user's profile as the fallback. The XDG variables a POSIX remote honours mean nothing there. */
const WINDOWS_DATA_DIR = `$D = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'hui-worker' } elseif ($env:USERPROFILE) { Join-Path $env:USERPROFILE 'AppData\\Local\\hui-worker' } else { $null }
if (-not $D) { Write-Output 'HUI_ERROR=HUI could not find the local application data directory of this Windows user'; exit 1 }
`;

/** The data directory plus `Find-HuiNode`, which answers what the POSIX prelude's `hui_node` answers: a Node 24 or
 * newer with npm beside it. On Windows npm is not a sibling of `node.exe` but `node_modules\npm\bin\npm-cli.js`. */
const WINDOWS_PRELUDE = `${WINDOWS_DATA_DIR}function Find-HuiNode {
  $candidates = @(Join-Path $D 'node\\node.exe')
  $onPath = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($onPath) { $candidates += $onPath.Source }
  $roots = @($env:ProgramFiles, $env:ProgramW6432)
  if ($env:LOCALAPPDATA) { $roots += (Join-Path $env:LOCALAPPDATA 'Programs') }
  foreach ($root in $roots) { if ($root) { $candidates += (Join-Path (Join-Path $root 'nodejs') 'node.exe') } }
  foreach ($n in $candidates) {
    if (-not $n -or -not (Test-Path -LiteralPath $n)) { continue }
    if (-not (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $n) 'node_modules\\npm\\bin\\npm-cli.js'))) { continue }
    # A Node older than 24 says so on stderr, which a native command raises as a terminating error under 'Stop': the
    # exit code is the answer, so the gate runs under 'Continue' and reads only that.
    $saved = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { & $n -e "process.exit(parseInt(process.versions.node)>=24?0:1)" *> $null } finally { $ErrorActionPreference = $saved }
    if ($LASTEXITCODE -eq 0) { return $n }
  }
  return $null
}
`;

/** A path as base64, so it is ASCII whatever characters it holds: a script that travels on stdin is decoded by a
 * Windows console with its own code page, and one non-ASCII character in `%LOCALAPPDATA%` would arrive as something
 * else. `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(…))` puts it back byte for byte. */
function asciiPath(value: string): string {
  return Buffer.from(value, "utf8").toString("base64");
}

/** A PowerShell script as `-EncodedCommand` takes it: base64 of its UTF-16LE bytes, which survives any shell in front
 * of it unquoted and unaltered. */
export function encodedCommand(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

export function windowsProbeScript(release: WorkerRelease): string {
  return `${WINDOWS_UTF8}$ErrorActionPreference='Stop'
${WINDOWS_PRELUDE}$N = Find-HuiNode
Write-Output "HUI_NODE=$N"
Write-Output ("HUI_OS=Windows " + $env:PROCESSOR_ARCHITECTURE)
if (Test-Path -LiteralPath (Join-Path $D 'releases\\${release.id}\\.ready')) { Write-Output 'HUI_RELEASE=ready' } else { Write-Output 'HUI_RELEASE=missing' }
Write-Output "HUI_DIR=$D"
exit 0
`;
}

/** Installs the gateway's own Node version into the HUI data directory, from nodejs.org's Windows zip. */
export function windowsNodeInstallScript(version: string): string {
  return `${WINDOWS_UTF8}$ErrorActionPreference='Stop'
${WINDOWS_DATA_DIR}# A 32-bit shell on a 64-bit Windows reports x86 and hides the real one in PROCESSOR_ARCHITEW6432.
$cpu = if ($env:PROCESSOR_ARCHITECTURE -eq 'x86' -and $env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
$arch = switch ($cpu) { 'AMD64' { 'x64' } 'ARM64' { 'arm64' } default { '' } }
if (-not $arch) { Write-Output ("HUI_ERROR=Unsupported CPU " + $cpu); exit 1 }
$url = 'https://nodejs.org/dist/${version}/node-${version}-win-' + $arch + '.zip'
New-Item -ItemType Directory -Force -Path $D | Out-Null
$tmp = Join-Path $D ('.node.' + $PID)
Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
# Nothing here has a console to draw a progress bar on, and a 30 MB download draws many.
$ProgressPreference = 'SilentlyContinue'
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile (Join-Path $tmp 'node.zip')
  Expand-Archive -LiteralPath (Join-Path $tmp 'node.zip') -DestinationPath (Join-Path $tmp 'unpacked') -Force
  $node = Join-Path $D 'node'
  Remove-Item -Recurse -Force -LiteralPath $node -ErrorAction SilentlyContinue
  Move-Item -LiteralPath (Join-Path (Join-Path $tmp 'unpacked') ('node-${version}-win-' + $arch)) -Destination $node
} catch {
  Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue
  Write-Output ("HUI_ERROR=Could not install Node.js ${version}: " + $_.Exception.Message)
  exit 1
}
Remove-Item -Recurse -Force -LiteralPath $tmp -ErrorAction SilentlyContinue
Write-Output ('HUI_NODE=' + (Join-Path (Join-Path $D 'node') 'node.exe'))
exit 0
`;
}

/** Unpacks the release and installs its npm dependencies, atomically. The bundle rides in this script as one literal,
 * so the script is far past the CreateProcess limit and travels on stdin; npm runs as `node npm-cli.js`, never as a
 * `.cmd` shim. */
export function windowsReleaseInstallScript(release: WorkerRelease, node: string): string {
  return `${WINDOWS_UTF8}$ErrorActionPreference='Stop'
${WINDOWS_PRELUDE}$N = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${asciiPath(node)}'))
$npm = Join-Path (Split-Path -Parent $N) 'node_modules\\npm\\bin\\npm-cli.js'
$R = Join-Path $D 'releases\\${release.id}'
if (Test-Path -LiteralPath (Join-Path $R '.ready')) { Write-Output 'HUI_RELEASE=ready'; exit 0 }
$T = Join-Path $D ('releases\\.${release.id}.' + $PID)
try {
  Remove-Item -Recurse -Force -LiteralPath $T -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path $T | Out-Null
  [IO.File]::WriteAllText((Join-Path $T '.bundle'), '${releaseBundle(release)}')
  & $N -e '${UNPACK_FILE}' $T (Join-Path $T '.bundle')
  if ($LASTEXITCODE -ne 0) { throw 'The release could not be unpacked.' }
  Remove-Item -LiteralPath (Join-Path $T '.bundle') -Force
  Push-Location -LiteralPath $T
  try { & $N $npm install --omit=dev --no-audit --no-fund --loglevel=error } finally { Pop-Location }
  if ($LASTEXITCODE -ne 0) { throw 'npm install failed.' }
  New-Item -ItemType File -Force -Path (Join-Path $T '.ready') | Out-Null
  if (Test-Path -LiteralPath (Join-Path $R '.ready')) { Remove-Item -Recurse -Force -LiteralPath $T }
  else {
    if (Test-Path -LiteralPath $R) { Remove-Item -Recurse -Force -LiteralPath $R }
    Move-Item -LiteralPath $T -Destination $R
  }
} catch {
  Remove-Item -Recurse -Force -LiteralPath $T -ErrorAction SilentlyContinue
  Write-Output ('HUI_ERROR=Could not install HUI on the remote: ' + $_.Exception.Message)
  exit 1
}
# Keep the three newest releases and the one the running host was started from. An empty file is not a release name:
# Get-Content -Raw answers $null for it, and a Trim() on $null would stop this script after the swap.
$current = ''
$releaseFile = Join-Path $D 'state\\release'
if (Test-Path -LiteralPath $releaseFile) { $raw = Get-Content -LiteralPath $releaseFile -Raw; if ($raw) { $current = $raw.Trim() } }
$releases = Join-Path $D 'releases'
if (Test-Path -LiteralPath $releases) {
  Get-ChildItem -LiteralPath $releases -Directory | Where-Object { $_.Name -notlike '.*' -and $_.Name -ne $current } | Sort-Object LastWriteTime -Descending | Select-Object -Skip 3 | ForEach-Object { Remove-Item -Recurse -Force -LiteralPath $_.FullName -ErrorAction SilentlyContinue }
}
Write-Output 'HUI_RELEASE=ready'
exit 0
`;
}

/** Hands the rest of stdin to the bridge, as the POSIX `exec` does: PowerShell cannot replace itself with a child, so
 * it waits for it and reports its exit code. Nothing here reads stdin, which is why this travels in argv. */
export function windowsConnectScript(release: WorkerRelease, node: string): string {
  return `${WINDOWS_UTF8}$ErrorActionPreference='Stop'
${WINDOWS_DATA_DIR}$N = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${asciiPath(node)}'))
& $N (Join-Path $D 'releases\\${release.id}\\${release.entry.split("/").join("\\")}') connect
exit $LASTEXITCODE
`;
}

function posixStep(command: ConnectCommand, script: string): ScriptStep {
  return { argv: [...command, "sh", "-s"], stdin: script };
}

/** How a Windows script reaches the remote: `argv` travels as `-EncodedCommand` and falls back to stdin when the line is
 * too long, `argv-only` is the connect step, whose stdin belongs to the bridge and which is therefore an error when it
 * does not fit, and `stdin` is the release install, whose bundle is megabytes. */
type Transfer = "argv" | "argv-only" | "stdin";

function windowsStep(command: ConnectCommand, script: string, transfer: Transfer): ScriptStep {
  const viaStdin: ScriptStep = { argv: [...command, POWERSHELL, ...POWERSHELL_FLAGS, "-Command", "-"], stdin: script };
  if (transfer === "stdin") return viaStdin;
  const encoded = [...command, POWERSHELL, ...POWERSHELL_FLAGS, "-EncodedCommand", encodedCommand(script)];
  if (encoded.join(" ").length <= CREATE_PROCESS_LIMIT) return { argv: encoded, stdin: "" };
  if (transfer === "argv-only") {
    throw new BootstrapError(`The Windows connect command is longer than the ${CREATE_PROCESS_LIMIT} characters Windows allows, and stdin of that command carries the session bridge. Shorten the worker's connect command.`);
  }
  return viaStdin;
}

export function probeStep(kind: ShellKind, command: ConnectCommand, release: WorkerRelease): ScriptStep {
  return kind === "windows" ? windowsStep(command, windowsProbeScript(release), "argv") : posixStep(command, probeScript(release));
}

export function nodeInstallStep(kind: ShellKind, command: ConnectCommand, version: string): ScriptStep {
  return kind === "windows" ? windowsStep(command, windowsNodeInstallScript(version), "argv") : posixStep(command, nodeInstallScript(version));
}

export function releaseInstallStep(kind: ShellKind, command: ConnectCommand, release: WorkerRelease, node: string): ScriptStep {
  return kind === "windows" ? windowsStep(command, windowsReleaseInstallScript(release, node), "stdin") : posixStep(command, releaseInstallScript(release, node));
}

export function connectStep(kind: ShellKind, command: ConnectCommand, release: WorkerRelease, node: string): ScriptStep {
  return kind === "windows" ? windowsStep(command, windowsConnectScript(release, node), "argv-only") : posixStep(command, connectScript(release, node));
}

export function markers(output: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of output.split("\n")) {
    const match = /^HUI_([A-Z]+)=(.*)$/u.exec(line.trim());
    if (match) result[match[1]!] = match[2]!;
  }
  return result;
}

/** A POSIX `sh` that runs on a Windows machine — Git Bash, MSYS, Cygwin, a common sshd `DefaultShell` — reports itself
 * here, and that machine is Windows whatever shell answered. */
const WINDOWS_KERNEL = /^(?:MINGW|MSYS|CYGWIN)/u;

export type ShellDetection = { kind: ShellKind; probe: Record<string, string> };

/** The exit statuses that mean the remote could not find `sh` at all, which is the one failure PowerShell answers for:
 * `127` is POSIX's "command not found"; `9009` is cmd.exe's "is not recognized as an internal or external command",
 * which is what a Windows sshd's default shell reports; and `49` is `9009 & 0xFF`, which is what a POSIX `ssh` client
 * reports after it truncates that status to the 8 bits an exit status has. UNCONFIRMED: which of the three a real
 * Windows sshd actually returns — none of this has been run against Windows hardware, and the codes are read from
 * Windows' and OpenSSH's documentation. A status outside this set is never retried, whatever it is; that includes a
 * Windows sshd whose `DefaultShell` is PowerShell rather than the default `cmd.exe`, which may report `1` for a missing
 * `sh` and would then be taken for a POSIX refusal. */
const SHELL_NOT_FOUND: readonly number[] = [127, 9009, 49];

/** Which shell a remote answers with: the POSIX probe first, as every worker was one before Windows, and PowerShell only
 * when that shell could not be found there, since a Windows machine has no `sh -s`.
 *
 * Every other failure reaches no second attempt. A machine that timed out or could not be spawned at all would fail the
 * same way there and the user would wait twice; a connect command that ran and refused, such as one whose SSH auth
 * fails with 255 or a `false` command with 1, says what is wrong with the connection, and asking PowerShell would put a
 * second auth prompt in front of a POSIX user and hide that message behind a PowerShell clause. When the shell is
 * missing and PowerShell fails too, the error carries both texts — a Windows box whose install step is broken shows its
 * own cause instead of a POSIX message about a shell it does not have.
 *
 * `ask` is handed in so this is testable without a remote: `workers.ts` runs the probe script, and a test answers. */
export async function detectShellKind(ask: (kind: ShellKind) => Promise<Record<string, string>>): Promise<ShellDetection> {
  let posix: Record<string, string>;
  try {
    posix = await ask("posix");
  } catch (error) {
    if (!(error instanceof BootstrapError) || error.reason !== "shell" || !SHELL_NOT_FOUND.includes(error.code ?? -1)) throw error;
    try {
      return { kind: "windows", probe: await ask("windows") };
    } catch (windowsError) {
      if (windowsError instanceof BootstrapError) throw refusedBoth(error, windowsError);
      throw windowsError;
    }
  }
  // A POSIX shell on a Windows kernel is a Windows machine, and its install steps need PowerShell: asking again here is
  // what keeps Git Bash from being set up the Linux way.
  if (!WINDOWS_KERNEL.test(posix["OS"] ?? "")) return { kind: "posix", probe: posix };
  return { kind: "windows", probe: await ask("windows") };
}

/** One error for a shell that was not found and a PowerShell attempt that failed too, POSIX first because it is the
 * attempt that says what the connect command did. */
function refusedBoth(posix: BootstrapError, windows: BootstrapError): BootstrapError {
  const output = [posix.output.trim(), windows.output.trim()].filter(Boolean).join("\n");
  return new BootstrapError(`${posix.message} PowerShell, the other shell this machine could answer with, failed too: ${windows.message}`, output);
}

/** Runs one script to completion through the connect command. A script that travelled in argv leaves stdin alone; one
 * that did not is written to it and closed. */
export function runScript(step: ScriptStep, timeoutMs: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (!step.argv.length) { reject(new BootstrapError("The worker has no connect command.")); return; }
    const child = spawn(step.argv[0]!, step.argv.slice(1), { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => { child.kill(); reject(new BootstrapError("The remote did not answer in time.", stderr, "timeout")); }, timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-16_384); });
    child.on("error", (error) => { clearTimeout(timer); reject(new BootstrapError(`Could not run ${step.argv[0]}: ${error.message}`, "", "spawn")); });
    child.on("close", (code) => {
      clearTimeout(timer);
      const error = markers(stdout)["ERROR"];
      if (error) reject(new BootstrapError(error, stderr));
      else if (code !== 0) reject(new BootstrapError(`${step.argv[0]} exited with code ${code}.`, stderr, "shell", code ?? undefined));
      else resolve({ stdout, stderr });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(step.stdin);
  });
}
