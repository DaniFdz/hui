# HUI user guide

Reference material for installing and operating HUI beyond the
[quick start](../README.md#quick-start).

## Nix and NixOS

The flake provides `packages.hui` / `packages.default` (web),
`packages.hui-desktop` (web + Electron), `apps.default`, `apps.desktop`,
`devShells.default`, `nixosModules.default` and isolated checks. It targets `x86_64-linux`
and `aarch64-linux`; the automated build runs on x86-64. Nix supplies Node.js and
runtime tools, so a separate Node/npm installation is not required.

From a checkout of this repository:

```sh
nix build
nix run . -- --version
nix run . -- gateway start
nix run . -- ui --no-open
nix run .#desktop              # launch the Electron window
# Optional: install the CLI in your Nix profile.
nix profile add .#hui          # or .#hui-desktop, including its desktop entry
```

Enable the `nix-command` and `flakes` experimental features in your Nix settings,
or pass `--extra-experimental-features 'nix-command flakes'` to each command.
For a remote public checkout:

```sh
nix run 'github:DaniFdz/hui' -- --help
```

### Configure the package or NixOS service

Package overrides work in any consuming flake:

```nix
inputs.hui.packages.${system}.hui.override {
  withDesktop = true;
  gatewayHost = "127.0.0.1";
  gatewayPort = 5180;
  # electronPackage = pkgs.electron_44; # optional runtime override
}
```

For NixOS, import the module in your configuration (with `inputs` supplied by
your flake), then choose the options you need:

```nix
imports = [ inputs.hui.nixosModules.default ];
services.hui = {
  enable = true;                 # systemd gateway service
  user = "hui";                  # must already exist in users.users
  host = "127.0.0.1";            # or a specific IP / "tailnet"
  port = 5180;
  desktop.enable = true;          # install Electron + application-menu entry
  autoStart = true;
  openFirewall = false;
  # environment.PI_CODING_AGENT_DIR = "/home/hui/.pi/agent";
  # environmentFile = "/run/secrets/hui-env";
  # vscode.package = pkgs.openvscode-server;  # VS Code view's server on the service PATH
};
```

`desktop.enable` is independent of `enable`: GUI-only installations do not need
a service account. Other service options are `package`, `group`,
`workingDirectory` (defaults to the selected account's home), `environment`,
`environmentFile` and `vscode.package`, which puts a VS Code server (nixpkgs'
`openvscode-server`) on the service's `PATH` for the Work pane's VS Code view:
the generic builds that view can download run on NixOS only with nix-ld. The service uses the selected user's normal HUI/PI state;
no user or transcript directory is created or migrated by the module. Keep
secrets in a runtime environment file, never literal Nix values. A custom
`package` is used as supplied; ensure it includes Electron if desktop is enabled.

The package's host/port defaults also apply when Electron starts the gateway.
Explicit `--host` / `--port` flags take precedence over `HUI_GATEWAY_HOST` /
`HUI_GATEWAY_PORT`, which override the package defaults. `--allow-host <name>`
(repeatable, remembered with the binding) or `HUI_GATEWAY_ALLOWED_HOSTS` grants
extra `Host` names, which is what a reverse proxy in front of the loopback
gateway presents. With no configured
values, the original `127.0.0.1:4173` behavior remains. An already-running gateway
is reused; restart it to apply a new binding. NixOS service arguments are fixed
by `services.hui.host` / `port`, or `environment.HUI_GATEWAY_ALLOWED_HOSTS` for
granted proxy names. Wildcard addresses remain unsupported.

Use `systemctl start|stop|restart hui` and `journalctl -u hui` for a module-managed
gateway, rather than starting a second detached CLI gateway. Systemd stop/restart
skips HUI's active-work check: Pi Durable runs resume afterwards, but sessions
still on PI's SDK worker, queued follow-ups and terminals are interrupted. The
desktop app reuses the service when launched as the same user with matching
HUI/PI/XDG directories. Custom service-only environment
variables are not automatically added to a graphical login session.

Electron is supplied by the pinned nixpkgs (`electron_44` by default), not npm's
binary downloader. Its patch version can differ from the npm package; the major
version is aligned and tested. Both package variants retain the browser UI.
User configuration and PI state remain outside the Nix store. Update through
Nix, not `hui update`: update the source/flake input and rebuild, or use
`nix profile list` and `nix profile upgrade <name>` for an installed remote flake.
Restart an already-running gateway to use the new build. A profile installed
from `.` follows that local checkout, not remote `main`.

## Desktop app and Spotlight (macOS)

The Electron app renders the same production UI and uses the existing managed
gateway. A global npm install registers **`~/Applications/HUI.app`** with its
own icon for Finder, Spotlight (**⌘Space → HUI**) and the Dock. `npm pack`
builds the archive; it does not register an application itself.

If npm blocks unreviewed install scripts, authorize the **absolute tarball
path**, not the package name (verified with npm 11.19):

```sh
npm install -g --prefix ~/.local --allow-scripts="$(pwd)/hui-0.1.0.tgz" ./hui-0.1.0.tgz
```

If HUI is missing from Spotlight, npm skipped the install script. Register it
explicitly (safe to rerun; it only replaces an HUI-owned bundle):

```sh
hui install-app
hui desktop          # open the app and return the terminal
```

The app starts or reuses the identity-checked gateway through the installed CLI,
including its active release selection. Closing the window or quitting Electron
**does not stop sessions or terminals**. Reopen the app or choose **HUI → Show
HUI** to restore the window; use `hui gateway stop` for normal gateway shutdown.
`hui desktop` opens the registered `HUI.app` on macOS (otherwise Electron
directly) and exits immediately. Without `HUI.app`, the window runs Electron from
the release that was active when it opened. Updates can delete that release
later, so restart the window after updating. The window follows the Appearance
color mode this device stored in the page; with **System** (the default) both the
page and the native title bar track the OS live. The page reports the mode to the
shell, which keeps the last one it heard in Electron's `userData` so the next
launch paints its window in that mode before the page exists. The shell never
asks the gateway.
External web and mail links open in the default browser. A link to a gateway this
device knows opens in the HUI window instead: switching gateway from the sidebar
footer or Settings → Gateway keeps the window, a link to another gateway you
added or to one on your own network opens there too, and View → Back returns to
the one you left. The renderer is sandboxed without Node integration.
Browser-local drafts have a separate Electron profile; HUI/PI storage remains
shared through the existing gateway. The [phone app](#install-the-phone-app) keeps
its own rule: switching rebuilds the app's bridge on the chosen gateway, and a
link to another gateway opens in the phone's browser.

The app also claims the `hui://` scheme, so a chat can be handed to it. A link
carrying `?open=app`, which bots can mint, asks the gateway to open that chat in
the app, and the page falls back to an **Open in HUI** button when the app is not
installed. A browser cannot start another program without a click, so the page
asks the gateway (`POST /__hui/app/open`), which opens HUI itself. Other
platforms and phones never ask and keep the chat in the browser.

Installation is per-user, without sudo, and downloads the platform's Electron
runtime. Reinstallation replaces only an HUI-owned bundle, never an unrelated
`HUI.app`. `hui update` reinstalls the app when it runs an older release than
HUI does, and the window you have open keeps the app it started with until you
quit and reopen HUI. Set `HUI_SKIP_APP_INSTALL=1` during npm
installation to opt out. Local checkout installs do not register an application.
The bundle is locally ad-hoc signed, not Apple-notarized. It records the npm
installation path, Node executable and PATH, never shell credentials. It depends
on that installation; rerun `hui install-app` if Node moves. Custom environment
overrides must be available to the graphical app. After npm uninstall, move the
remaining launcher to Trash manually; user data is not removed.

System-app registration currently supports macOS only. CLI desktop launching is
also available on ordinary Linux and Windows, but native execution is not proved
on this NixOS host. **macOS signature, Spotlight, Dock and native-window behavior
still need on-device verification**; see [desktop proof](../e2e/desktop-package.browser.md).

## Install the phone app

HUI has an Android app and an iPhone/iPad app. Both are the same shell around the
web UI of **your** gateway: they bundle only the "Connect to HUI" page, ask for
the gateway's address and, optionally, the name every client sees, and then load
that gateway's own UI. There is no store
account and no copy of the UI in the app, so updating the gateway updates what the
phone shows. The app needs a gateway it can reach: `https://` through
`tailscale serve` is the supported setup, and plain `http://` works only for
`127.0.0.1` and `10.0.2.2` (the emulator's host). On Android 17 and iOS 14 and
later, the first connection to a gateway on your Wi-Fi asks for local-network
access; allow it, or the app cannot reach that address.

Every release publishes the phone app beside the CLI archive: the APK, the IPA,
a SideStore source file and a `.sha256` for each, from the same commit as
`hui-<version>.tgz`. The rolling `nightly` prerelease carries the same files; its
IPA and SideStore source are attached when the macOS build finishes a few minutes
after the archive, so a macOS runner outage delays only them, and until they land
the nightly SideStore address returns nothing.

Sharing from another app is the quickest way to start a session on the phone:
choose HUI in the Share sheet and New Session opens with the shared text already
in the message box, ready to edit and send. A link becomes one sentence naming
the site it came from, `Look this post in X https://x.com/…` (Reddit, YouTube and
Instagram too, and any other site by its own host), while a text with no link
arrives as you wrote it. Nothing starts until you press **Start session**, a
draft you had already typed in New Session stays below the shared text, and a
share longer than 8 000 characters is cut there. On iOS a share that is only a
file cannot be opened, and HUI asks for the post's link instead. On iOS the share
asks the system to open HUI, and when the system refuses it uses the extension's
own way of opening the app; if neither opens HUI, Copy keeps the text.

### Android

Download `hui-<version>.apk` from the release's assets and open it; Android asks
once to allow installs from the app you downloaded it with. To check the
download, compare it with its checksum (`sha256sum -c hui-<version>.apk.sha256`
in the folder that holds both). The APK is signed with HUI's release key, so a
newer release installs over the old app, and an APK signed by anyone else is
refused.

[Obtainium](https://github.com/ImranR98/Obtainium) installs the updates for you:

- **Stable:** add `https://github.com/DaniFdz/hui` as an app and let it track the
  repository's releases.
- **Nightly:** the same app with **Include prereleases** on, so it installs the
  rolling `nightly` prerelease instead.

Obtainium keeps the signature it installed with and refuses an APK signed by a
different key, which is what makes taking updates automatically safe.

### iOS

Apple lets an app signed with a free Apple ID run for seven days, so HUI
publishes its IPA **unsigned** and [SideStore](https://sidestore.io) signs it with
your own account. A paid Apple Developer account is not needed; TestFlight
distribution is not set up.

1. Set up SideStore on the device. Its own guide covers the pairing file and the
   Apple ID sign-in.
2. Add one HUI source under **Sources**:
   - **Stable:** `https://github.com/DaniFdz/hui/releases/latest/download/hui-sidestore.json`
   - **Nightly:** `https://github.com/DaniFdz/hui/releases/download/nightly/hui-sidestore.json`
3. Install HUI from that source, open it and enter the gateway's address.
   If the gateway is another machine on your Wi-Fi, iOS asks once whether HUI
   may access the local network; allow it, or the Connect page cannot reach that
   address.

The source names the IPA's own version, so a new release shows up as an update.
The stable source is the channel to use: the nightly one follows the rolling
prerelease, whose version carries its build stamp
(`0.2.0-nightly.202611091200.g1a2b3c4`), so treat it as a preview.

**Without waiting for a release, and without a Mac.** Dispatch the Mobile workflow on the branch that has the app and
ask it for the IPA:

```sh
gh workflow run mobile.yml --repo DaniFdz/hui --ref <branch> -f ios_ipa=true
gh run download <run-id> --repo DaniFdz/hui -n ios-ipa -D /tmp/hui-ipa
```

That job archives the app for a device on a macOS runner, unsigned, and uploads
`hui-<version>-unsigned.ipa` with its checksum. In SideStore open **+** and import
that file: SideStore signs it with your Apple ID as it would a release. The same
seven-day limit applies. Building from a checkout on a Mac works too: `npm ci`,
`npm run mobile:build`, `npx cap sync ios`, then Run in Xcode with your team
selected.

The seven days are Apple's limit for a free Apple ID, not HUI's. SideStore
re-signs HUI for another seven days whenever it refreshes it, and a refresh needs
the device to be online; you can also start one in SideStore yourself at any
time. If no refresh happens before the certificate expires, HUI stops launching
until SideStore signs it again: open SideStore, refresh HUI, and it starts
normally. Nothing is lost when it lapses, because sessions, bots and settings
live on the gateway, not on the phone.

## Desktop notifications (macOS)

The HUI app can show macOS notifications that open their chat when you click
them. **Settings → Notifications** chooses HUI's own:

- **A run finishes**, off by default: a run you started has ended, and its chat
  is waiting for you.
- **A run fails**, on by default: a run you started has stopped with an error.
- **A chat needs your input**, on by default: a chat is waiting for you to answer
  a question, give a secret, allow access or confirm something. The same switch
  covers the Software Factory: a decision or a pending draft plays a sound, and
  a lane that finishes or fails arrives silently.
- **Show a popover**, on by default: while HUI is open, a card grows out of the
  Agents, Bots or Factory rail icon for a new needs-input item, until you click
  it to open the item, click elsewhere, press Escape or a newer one replaces
  it. It is in-app only and independent of push delivery; the rail counts work
  either way.

Subagents, bot routines and triggers never send a finished notification. The
chat that is in front in the HUI window gets no banner, and a Factory banner for
a lane already in front (or a draft with the Control Room in front) is skipped
too. A Factory banner opens the exact decision card, draft or lane it names.

The rail also counts what waits on you from any page: Agents for waiting
sessions, Bots for bots waiting on a question (its number replaces the old
unread dot) and Factory for open decisions and pending drafts. A count shows
only when it is above zero; the Dashboard entry carries none. A new needs-input
item also opens a popover beside its destination's rail icon with a primary
**Open** button and a **Dismiss** cross; **Open** (or the card) opens the chat,
decision, draft or lane, and **Dismiss**, a click elsewhere or Escape closes it
for good; a newer item replaces it, a reload keeps a dismissed one away, and an
item whose page is already in front stays quiet.

Agents can send their own with the `notify_user` tool once **Settings → Tools →
Notifications → Notification tool** is on; it is off by default and applies from
each session's next request (a session on a remote worker once it reopens). An agent picks
a title, an optional subtitle and message, and a priority: low is silent, normal
plays a sound, and high also bounces HUI's Dock icon until you open HUI.

The first time the app opens, macOS asks whether HUI may send notifications. If
you said no, allow them in **System Settings → Notifications → HUI**. They need
the managed gateway and the current app: `hui update` reinstalls an app left on
an older version, and a window that was already open needs quitting and
reopening. Quitting HUI clears its notifications from Notification Center.

## Notifications on your phone (ntfy)

The phone app holds the gateway's page while it is open. iOS and Android stop
that page soon after you leave the app, so a notification for a run that
finishes later cannot come from the app itself. HUI instead publishes each
notification to [ntfy](https://ntfy.sh), and the ntfy app on your phone shows
it while HUI is closed, locked or in the background.

1. Install **ntfy** on the phone (App Store or Play Store), or run your own ntfy
   server.
2. In HUI, open **Settings → Notifications → Phone (ntfy)**. Leave the server at
   `https://ntfy.sh` (or set your own), press **Generate** for a long random
   topic, then **Save**. **Opens in** picks what a tap on the notification does:
   the **Browser** (the default: the gateway's address, which every device can
   open), **HUI on my phone** or **HUI on my desktop** (see below).
3. In the ntfy app, add a subscription to the address HUI shows under the
   fields (`https://ntfy.sh/<topic>`). **Copy address** copies it.
4. Press **Send test** in HUI: the phone should show the test notification.

After that, the three switches above cover both the macOS app and the phone, and
`notify_user` alerts reach both as well. Tapping a notification opens its chat on
the gateway. Clear the topic to turn phone notifications off; an empty topic
sends nothing.

**Opens in** decides where the tap lands. The default, **Browser**, sends the
gateway's own address (`http://<gateway>/sessions/<id>`), which opens the web app
on any device, whatever is installed on it. **HUI on my phone** sends the phone
app's deep link instead — `hui://open?path=/sessions/<id>`, which opens the chat
in the HUI app rather than in Safari or Chrome. **HUI on my desktop** sends the
desktop app's link, `hui://sessions/<id>`. An app link carries no gateway
address, by design: the app opens the chat on the gateway it is already
connected to, so it only follows a notification from that same gateway, and a
device without the app does nothing when tapped. The phone app needs the gateway
over HTTPS (see "Run your own ntfy server" for the tailnet way).

The address is the password: anyone who knows the topic can read its
notifications. HUI never prints it in an error or a diagnostic. Chat names,
their `Finished`/`Run failed`/`Needs your input` subtitle and a waiting chat's
first question go to the ntfy server; nothing else from the transcript does. A
protected ntfy server reads its bearer token from `HUI_NTFY_TOKEN` in the
gateway's environment, never from settings.

### Run your own ntfy server

`https://ntfy.sh` is the public instance. The server field takes your own, and
then no notification leaves your network. ntfy is one process: install the
`ntfy` package or run the `binwiederhier/ntfy` container with `serve` as its
command, and set `listen-http: :2586` in `server.yml` so it needs neither root
nor port 80.

The phone has to reach that address. On a tailnet, publish the relay with
`tailscale serve` (`tailscale serve --bg 2586`) and use the
`https://<machine>.<tailnet>.ts.net` address it prints, both in HUI and in the
ntfy app; Tailscale supplies the certificate and keeps the traffic inside the
tailnet. Without a tailnet, put HTTPS in front of it (Caddy, nginx) or configure
ntfy's own TLS: iOS wants HTTPS for a server that is not loopback.

Then set that address under **Phone (ntfy)**, generate a topic, save it, and
subscribe the ntfy app to `<address>/<topic>` as above. The topic stays the
password on your own server too; a protected one reads its bearer token from
`HUI_NTFY_TOKEN` in the gateway's environment.

## Shell completion

`hui` completes its commands, its subcommands and its flags in bash and zsh.
Tab on a flag it validates, such as `--shape`, `--thinking` or `--color`, also
lists the values that flag takes; flags taking a path, such as `--from` and
`--out`, keep the shell's own file names.

Each Tab asks the CLI itself for the words it accepts (`hui __complete <words…>`),
so completion never goes stale: a command added by an update is completable at
once, and an old release does not advertise one it lacks.

A global npm install writes the programs into the prefix it installed into, and
the Nix package does the same for its own store path:

```
<prefix>/share/bash-completion/completions/hui
<prefix>/share/zsh/site-functions/_hui
```

bash-completion loads its directory on demand, so bash needs nothing else.
zsh finds the file through `fpath`; when the prefix is not already in `fpath`
(for example `~/.local`), put the directory there in `~/.zshrc` before
`compinit`:

```sh
fpath=("$HOME/.local/share/zsh/site-functions" $fpath)
```

An installation that had no writable prefix, or a shell you configure yourself,
can take the program directly instead. In bash it is one line in `~/.bashrc`; in
zsh the line goes **after** `compinit`, because `compinit` resets earlier
registrations:

```sh
eval "$(hui completion bash)"   # ~/.bashrc

# ~/.zshrc
autoload -Uz compinit && compinit
eval "$(hui completion zsh)"
```

`hui completion bash` and `hui completion zsh` print the program, and
`HUI_SKIP_COMPLETIONS=1` keeps the npm postinstall from writing them.

## Remote access through a reverse proxy

[Security and data](../README.md#security-and-data) covers binding the gateway
to a tailnet address. Reaching the loopback gateway through a reverse proxy instead (for example
`tailscale serve`) keeps the gateway on loopback and names the proxy's own host,
which the gateway refuses until it is listed. To keep the name across updates,
reboots and desktop launches, list it in `~/.config/hui/gateway/config.json`
(or `$XDG_CONFIG_HOME/hui/gateway/config.json`), which the gateway reads on
every start:

```json
{ "allowHosts": ["tailnet", "proxy.example.ts.net"] }
```

`"tailnet"` is this machine's Tailscale DNS name, looked up on each start and
skipped while Tailscale is down. A malformed file stops the gateway from
starting. For a one-off grant, `hui gateway restart --allow-host
laptop.example.ts.net` (repeatable) or the comma-separated
`HUI_GATEWAY_ALLOWED_HOSTS` last only until the gateway fully stops.

## Remote workers

A worker is another machine HUI runs sessions on. **Settings → Workers** takes a
name and a connect command — any argv prefix that opens a shell on that machine,
such as `ssh devbox`, `docker exec -i box` or `kubectl exec -i pod --` — and HUI
installs itself there through that command, starts its host and mirrors your PI
setup. The same worker from a terminal:

```sh
hui workers add --name winbox --command "ssh -o BatchMode=yes winbox"
```

HUI asks each connection which shell the machine answers with, a POSIX one first
and PowerShell second — either because the POSIX probe was refused at all, or
because the shell that answered is Git Bash, MSYS or Cygwin on a Windows kernel
— so a Windows machine needs nothing declared and nothing is written down: the
answer is asked again on the next connect. [Bots on a worker](#bots-on-a-worker)
covers running a bot there. The rest of this section is the Windows runbook.

### A Windows worker

Nothing below has been run against Windows hardware: it follows the code and
Windows' own documentation, so each verification step is the check to run, not a
result already obtained.

Windows 11 answers HUI with PowerShell 5.1 — the worker's setup step reads
*Windows remote detected: running its commands with PowerShell* — and HUI keeps
everything under `%LOCALAPPDATA%\hui-worker` on that machine. HUI itself keeps
running here: there is no Windows gateway, and nothing is installed as a Windows
service or scheduled task. Your connect command starts the host, and it stops
once it has been idle for thirty minutes with nothing to run.

1. **Enable OpenSSH Server.** In an elevated PowerShell on the Windows machine:

   ```powershell
   Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
   Start-Service sshd
   Set-Service -Name sshd -StartupType Automatic
   New-NetFirewallRule -Name sshd -DisplayName 'OpenSSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22
   ```

   Installing the capability normally creates that firewall rule already:
   `Get-NetFirewallRule -Name *ssh*` shows it, and `New-NetFirewallRule` then
   fails saying it exists, which is fine. `Get-Service sshd` reads `Running`,
   and still does after a reboot.

2. **Install Git for Windows** from <https://git-scm.com/download/win> with the
   default options. A session's `bash` tool and its Git worktrees need it: Pi
   Durable looks for `%ProgramFiles%\Git\bin\bash.exe`, then
   `%ProgramFiles(x86)%\Git\bin\bash.exe`, then `bash.exe` on `PATH`, and says
   what is missing when none of them is there. HUI's own setup steps need only
   the PowerShell Windows ships.

3. **Make key-only SSH work from this machine.** HUI never asks for a password,
   so `ssh <user>@<host>` has to log in with a key alone. Create one here if you
   have none, and take its public line to the Windows machine:

   ```sh
   ssh-keygen -t ed25519 -f ~/.ssh/hui-winbox   # skip if you already have a key
   cat ~/.ssh/hui-winbox.pub                    # the line to install there
   ```

   On the Windows machine, in an elevated PowerShell, paste that line in place
   of `ssh-ed25519 AAAA…`:

   ```powershell
   $key = 'ssh-ed25519 AAAA… you@this-machine'
   # An administrator account, as on most single-account PCs, reads this file:
   Add-Content -Path C:\ProgramData\ssh\administrators_authorized_keys -Value $key
   icacls C:\ProgramData\ssh\administrators_authorized_keys /inheritance:r /grant 'Administrators:F' /grant 'SYSTEM:F'
   # A standard account reads its own file instead:
   # New-Item -ItemType Directory -Force -Path "$env:USERPROFILE\.ssh" | Out-Null
   # Add-Content -Path "$env:USERPROFILE\.ssh\authorized_keys" -Value $key
   ```

   Then prove it from this machine, with `BatchMode` so that a password or
   passphrase question fails instead of hanging:

   ```sh
   ssh -o BatchMode=yes -o IdentitiesOnly=yes -i ~/.ssh/hui-winbox <user>@<host> "echo ok"
   ```

   It must print `ok`. Give HUI the same options, or name the machine in
   `~/.ssh/config` and give HUI `ssh -o BatchMode=yes winbox`.

4. **Add the worker.** **Settings → Workers**, name `winbox`, that connect
   command, **Add worker**. The row reads **Connecting** with the step it is on:
   *Checking the remote*, then *Windows remote detected: running its commands
   with PowerShell*, *Installing Node.js on the remote* when that machine has no
   Node.js 24+ with npm, *Installing the HUI worker on the remote*, *Starting the
   worker host*, and **Connected** with that machine's hostname, platform
   `win32`, Node version and home (`C:\Users\<user>`). HUI downloads the Node.js
   build this gateway runs from nodejs.org as a Windows zip and unpacks it under
   `%LOCALAPPDATA%\hui-worker\node`, so nothing has to be installed there first:
   the machine needs HTTPS to nodejs.org and to the npm registry, and an x64 or
   ARM64 processor (anything else stops with *Unsupported CPU*).

5. **Verify it**, in this order, because each step fails for its own reason:

   - **It is connected.** Settings → Workers reads **Connected** with a
     *Configuration* line summarising the mirrored files, and `hui workers list`
     agrees.
   - **Its resources arrive.** `worker_stats` in a chat, or the Dashboard, shows
     that machine's CPU, memory and disk. Network, GPU and swap are absent and
     the load average reads zero: HUI has no reader for them on Windows.
   - **A session runs there.** **New Session**, **Run on** `winbox`,
     **Directory** `~/projects` (a folder in that machine's profile, where `~/x`
     is `C:\Users\<user>\x`). Ask the agent to run `bash -lc 'uname -s'` and
     `git --version`: the first proves the agent's shell found Git Bash, the
     second that Git is on that shell's `PATH`. A path typed as `C:\Users\…`,
     or a folder on another drive, is refused with *A remote directory must be
     absolute or start with ~/*, because that check reads POSIX paths: use
     `~/…`.
   - **A terminal opens there.** The Work pane's **+** → **New terminal** on that
     session opens the shell your connect command opens on the Windows machine.
     The gateway tells it to change to the session's folder by typing
     `cd '<directory>'`, which is POSIX quoting: with PowerShell as sshd's
     default shell the pane starts in the folder, and with the default `cmd.exe`
     the shell opens but that line fails. To make PowerShell the default shell,
     in an elevated PowerShell on that machine:

     ```powershell
     New-ItemProperty -Path 'HKLM:\SOFTWARE\OpenSSH' -Name DefaultShell -Value 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -PropertyType String -Force
     ```

     Nothing else in the setup depends on that setting, detection included: it
     does not change which shell HUI finds there, because HUI runs
     `powershell.exe` itself and reads the answer of the command it runs, not of
     a login shell.
   - **The browser tool loads a page there.** Ask that session to open a local
     page: the worker host runs its own browser from that machine's Edge, Chrome,
     Brave or Chromium, with its profile under `%LOCALAPPDATA%\hui-worker`.
   - **A restart comes back.** Restart the Windows machine while the worker is
     connected: the row and its sessions read **Reconnecting to winbox…**, the
     worker reconnects by itself, and a session reattaches with its transcript. A
     Durable run the restart interrupted resumes when the host starts again.
     Liveness there is `state\host.pid` plus a pid check, and HUI cannot read a
     command line on Windows, so a pid Windows has since given to another
     process is not caught.
   - **The host outlives the session.** Ask a session there to start a slow run,
     then close the SSH client on this machine — or `exit` from the session's
     terminal, or sleep the laptop long enough for the connection to drop. On
     the Windows machine, `Get-Process node` in a PowerShell you open there still
     lists the host, and `Get-Process -Id (Get-Content
     "$env:LOCALAPPDATA\hui-worker\state\host.pid")` finds it by pid. Reconnect
     the worker: the row is **Connected** again and the session reattaches with
     the run's output, so the run finished while nothing was attached. **This
     step has not been run.** The POSIX host is detached from its connect
     command's process group and provably outlives it; whether Windows keeps
     this one alive after the SSH session ends is what this step settles. If the
     pid file names a pid Windows no longer has, the host died with the session
     and a worker only stays up while its connect command does. To keep one up on
     its own there, start the host from a shell you control on that machine — its
     console, not a scheduled task — with the release HUI installed there and its
     documented `--serve` flag, and accept that shorter guarantee until this is
     understood:

     ```powershell
     $root = "$env:LOCALAPPDATA\hui-worker"
     $id = (Get-Content "$root\state\release" -Raw).Trim()
     node "$root\releases\$id\build\server\worker\main.js" daemon --serve
     ```

     A host started that way keeps serving with no gateway attached, which is
     what a trigger listener on that machine needs.

**Three things change how the machine is detected.** HUI asks POSIX first and
retries with PowerShell whenever that probe is refused at all — a Windows sshd
answers HUI with PowerShell whether its `DefaultShell` is `cmd.exe` or
`powershell.exe`, which reports `1` for a missing `sh` rather than the `127` or
`9009` the other shells report — while a timeout and a connect command that
cannot be started fail once instead of making you wait twice. A POSIX `sh` that
does answer on a Windows kernel — Git's own `bin`,
Cygwin or MSYS2 on that SSH session's `PATH` — is taken as the Windows machine
it is, so its setup stays the Windows one; the default Git for Windows install
adds only `Git\cmd` to `PATH`, so this does not happen by itself. And WSL is a
POSIX machine only through a command that opens the shell inside it (one ending
in `wsl`, say): `sh -s` runs through your command, so it has to land in Linux to
be detected as POSIX. To run sessions on Linux under WSL, add it as a second
worker with such a command. When both shells fail, the row shows the POSIX
error alone — that attempt is the one that says what the connect command did —
and PowerShell's own cause goes to **Logs** instead, as `worker_shell_failed`,
with its message and the last lines of its stderr.

## Offline reading

A production build prepares its offline files in the background on HTTPS or
localhost. A plain-HTTP tailnet address cannot install them. Use an HTTPS
address for offline reload; HUI does not change your gateway's network settings.
The first visit must finish downloading the files before a reload can work
without the gateway.

HUI keeps reading copies of up to ten opened conversations on this device for
seven days. Each holds up to 200 recent complete rows within 2 MiB. Large copies
say **Only recent messages are saved**. They include message and tool-output
text, not attachments, tool arguments, questions or queued actions. Text can
contain sensitive information, so use **Forget saved conversations** in the
saved-copy notice to remove it. This does not remove your drafts or the runtime's
history. Browser storage may be unavailable or evicted.

A saved copy is labelled **Saved conversation**. You can edit a draft, but
sending and runtime controls wait for a live connection. Reconnecting never
sends the draft. A gateway update may offer **Reload HUI** before live controls
can return; drafts survive that reload too.

## Model providers

Open **Settings → Models** and choose **Connect a provider**. The wizard moves through five steps: the provider,
the way you sign in, the provider's own sign-in, the model you want to start with, and a check of that model with
a real reply. HUI stores these connections under `~/.config/hui/providers/` (or
`$XDG_CONFIG_HOME/hui/providers/`), separately from PI, along with `models-store.json`, the pi.dev model catalog
HUI fetched so a model released upstream appears without a HUI release; for HUI-managed providers such as OpenCode
Go, HUI also overlays the provider's own display name, limits and cost onto models pi.dev already lists. Credentials
are not returned by status/config APIs.

**ChatGPT.** Choose **OpenAI** and then one of its two connections:

- **ChatGPT account** signs in with your ChatGPT subscription and gives you the Codex models, Calls with GPT-Live,
  and the subscription's usage limits.
- **ChatGPT account · all GPT models** signs in with the same account and gives you every GPT model OpenAI lists. It
  has no Calls and no usage limits.

Either one signs in with your ChatGPT account; pick the first when you want Calls and usage limits, the second when
you want every model. OpenAI also offers **API key**, which pays per use instead of using a subscription.

**Claude.** Choose **Claude** and then **Claude Pro / Max** to sign in with your Claude subscription, or **API key**
to pay per use with an Anthropic API key. OpenCode Go and Mistral are API-key connections; OpenCode Go asks for an
account name first because it reports neither a name nor an email, and the other sign-ins accept an optional label for
an account whose email the provider does not report.

**Signing in.** HUI shows the provider's page with **Open sign-in** (or **Copy link** to open it elsewhere) and
waits. Which sign-in starts follows the address you opened HUI at, not which machine runs it: `localhost` or
`127.0.0.1` gets the browser sign-in, so the provider sends you back to HUI directly and the wizard finishes on its
own, while any other address — a phone, another machine, or this Mac reached by its network name — starts the
provider's code flow. If the page does not load (the browser could not reach HUI's local address, or you
signed in on another device), open **Use manual entry** and paste what the provider shows: for **ChatGPT account ·
all GPT models**, the whole callback address — the complete address, starting with `http://localhost`, is required
and a partial one is refused; for the other sign-ins, the code or address works.

**Use a code instead** switches the ChatGPT account or Claude sign-in to its code flow, and **Sign in in this browser
instead** switches back. ChatGPT shows a short device code with **Copy code** and its remaining minutes; Claude asks
for the code its page displays. Continue only when you started that sign-in yourself: a code someone else gave you is
how an account gets taken over.

**Choosing and checking the model.** Once the provider confirms, the wizard says **Account connected**, preselects one
model from the provider's catalog and lets you pick another by name or model ID. **Check model** asks that account for
a real one-word reply through the connection itself and ends on **Connection verified** with how long the reply took,
or on the reason it failed with the next thing to try. Leaving the model step saves the model it holds: a new
connection saves exactly that one, and reconnecting a provider keeps the models it already had and adds the one you
checked. A failed save keeps the wizard open with its error, and a provider whose catalog is empty saves no selection.

**What a verified model changes.** HUI fills the **primary** and **utility** models under **HUI model routing** on the
same page when they are still empty, and never replaces a choice you saved. New sessions then start on the primary
model, and the utility model does the quick work below; **Start chatting** opens New Session and **Stay in settings**
returns to Models. Every choice stays editable there afterwards.

Use PI's `models.json` for custom endpoints/providers. HUI merges those with its
own selections; adding a built-in to HUI overrides only that provider ID. Model
rows show context and maximum output, while subscription usage reports supported
provider quota windows and reset times. Unsupported quotas are labeled explicitly.
Reopen existing sessions after changing connections; new sessions use the updated
configuration. HUI-managed connections require the default PI SDK backend.

### Local model servers

A local model can run on another machine that is normally asleep. Define the
provider once in PI's `models.json` with its `baseUrl` and models, then open
**Settings → Models → Model providers → Local model servers**. The group is
folded; opening it shows one compact row per custom provider from that file, with
its reachability and one **Start command**. **Set up start command** opens a
dialog for the command, health URL and timeout. The command is yours: for
example, send a wake-on-LAN packet, wait, then start the server over SSH. Use SSH keys or another non-interactive
method; the command runs as your user on the machine that runs the gateway and
is never given input.

Press **Start server** before using the model. HUI keeps a **Starting…** state
until the server answers. The health check uses the optional **Health URL**, or
the provider's `baseUrl` from `models.json` when you leave it empty; any HTTP
answer counts as ready except 502, 503 and 504. **Ready timeout** (three minutes
by default) bounds both the command and that wait. Without a health URL the
command still runs, but HUI reports **Unknown** because it cannot confirm that
the server is ready. If a chat sends while a start is still running, its model
request waits and the conversation shows **Waiting for … to start…**; a failed
start fails that request with the reason. HUI never starts a machine because a
model request arrived, and it never stops the server: stop it on the machine
when you are done.

The command is stored in HUI's own `providers/local-providers.json`, not in PI's
configuration. It is not sent to model providers; the gateway's provider status
never includes PI's `baseUrl` or credentials.

Each row also has **Metrics**. It opens HUI's measurements for that provider over
the last 24 hours: generation speed, time to first token, an estimated prompt
throughput, token counts, averages and a short trend. The composer's context
ring opens the latest completed request's decode speed and time to first token
with the full measurement, and the finished turn's own metrics line reads both.
HUI takes these numbers itself from each request's stream, so
prompt throughput includes queueing and prefill and is an estimate, not the
model server's own prefill counter. The last 5,000 requests are kept in
`~/.config/hui/model-metrics.jsonl` (mode 0600).

Settings → Models names three roles. The **primary model** does the real work:
choose the smartest model you have, speed doesn't matter. The **utility model**
does the quick work (session and branch names, Jira drafts, `/btw`, and for bots
their memory summaries, quick answers on calls and call summaries): choose the
fastest you have, ideally a cheap one. **GPT-Live** (Settings → Models → Calls)
talks on calls with bots: it is made for phone calls and quick to respond. Calls
are with bots only.

**Provider retries** sets how many times a failed model request is retried on the
same model before the error reaches the run (default 3). Retries keep the model
and its cached context, and wait for the provider's retry hint, so a capacity
error does not immediately reload the context. There is no second model to hand
the turn to: the **Fallback model** row shows the primary, read-only, and a failed
turn ends as an error in the chat rather than running somewhere else.

**Default reasoning** on the same page is the effort new sessions and new bots
start with: one of PI's levels through Maximum, or **Use PI default** to follow
PI's own setting. New Session opens on it (you can still change the level there
for one launch), and a model that supports fewer levels uses the closest one it
has. HUI's Ultra is chosen per session from the composer's Effort slider, not
saved as a default.

**Subagent routes** sit under the same page. Choose **Add route** to open a
form for its name, one-line description, model and optional reasoning level.
The model starts on **Inherit the caller's model**, and thinking inherits
the parent's level. **Add route** saves the completed form; **Cancel** or Escape
closes it without adding anything. A failed save keeps the form for retry.
Saved routes show a brief summary of their description, model and thinking level.
A route without a model runs its subagent on the caller's model and reasoning
level, so it follows your primary model as that changes.
Choose **Edit** to open the same form with the current values. **Save changes**
applies the edit; Cancel or Escape leaves the saved configuration unchanged.
**Remove** stays beside Edit. An agent that spawns a subagent can pass the name
to `sessions_spawn` instead of a model id.
The prompt lists your names and descriptions. Raw model ids remain supported;
routes do not restrict which models the tool can use. A spawn without a route or
model inherits its parent's model and reasoning level. Its own `thinking`
overrides the route's level. Routes apply to new subagents as soon as you save
them. Local Durable sessions refresh the list in their prompt on the next turn.
Remote Durable sessions list changes after their next settings sync; older PI
SDK workers refresh that list when they relaunch. Routes offer PI reasoning
levels through Maximum, not HUI's Ultra delegation mode.

The composer's **Effort** slider offers the reasoning levels the session's model
has, up to **Maximum** (PI's `max` level) where the model supports it, then
**Ultra**, as in OpenClaw: the model's highest level plus an instruction to plan
the work, make easy or reversible choices without asking (it still asks before
anything hard to undo or that reaches other people), hand independent parts to
subagents running in parallel, and check the result before replying. Ultra
spends more and starts subagents on its own; switch back to Maximum to stop
that.

For Claude Opus 5 and 4.8 and for OpenAI GPT and o-series models the Effort
popup also shows **Speed**: **Fast** asks the provider for its fast mode
(Anthropic's fast output, OpenAI's priority tier), which costs more. Both
choices are kept per session and apply to its next model request; a proxy that
does not support fast mode serves the request at standard speed or refuses it.

Under Speed, **Autonomy** chooses how much the session decides on its own: **Off** or
**Autonomous**, in the composer of an open session. New Session's form
carries the same two modes as a small switch beside the group and checkout picks
instead, and its model chip draws no Autonomy group, so the mode it will start on is on
screen before you open the chip and one tap changes it. Autonomous
makes the session drive its task to a draft pull request at whatever Effort you
picked, and it follows the staff pack's own `chief-mode` skill in its own checkout.
It investigates, states its plan in its own reply and carries on: nothing waits for
your approval, and there is no plan card to answer. The plan takes the form that
explains the change: a before/after card for
a screen or control change, a diagram for an architecture or flow change, a table or
chart for numbers, and a short text plan when nothing visual helps; a session its
chief started writes it in its reply, because the chief reads
text.
It
gives every step to a subagent, one task each, and the subagents work in the
session's own checkout, so the branch and the pull request are the session's and a
fix round sees what the change before it did. A fresh verifier runs the checks and
a reviewer tries to break the diff. From there it stops only on a blocker it cannot
decide or on its report, when the draft pull request is tested and verified.

Pull requests stay drafts. The session never marks one ready for review, merges it
or deploys it. You decide when it leaves draft.

Who it reports to depends on who started it. A session you start reports in its
own chat, and HUI notifies you when its run ends. A session a Chief of Staff starts
runs Autonomous by default and reports to that chief, which brings you only the
decisions it cannot take. Your own messages always come first in either case.
Switch to Off while the session is idle to take it over: the chief HUI chose for it
stops watching it, unless the gateway restarted since. HUI's supervisor keeps a
stalled session moving inside the gateway: it continues one that stopped, answers a
question that is the session's own, and leaves your decisions on the dashboard.
New Session opens on Settings → Tools → Supervisor's **How new sessions start**,
which ships as Off, so no supervisor continues a session you did not make Autonomous.
Autonomous is the other choice there, and the form always offers Off too.

## Bots

A **bot** is a named, persistent agent: a role, a persona it writes with you
(its SOUL.md), its own model, a working directory, and **one chat that never
ends**.
Sessions stay what they were (coding work with worktrees, rewind and
`/compact`); a bot is for the assistant you come back to every day. Its chat is
an ordinary Pi Durable session on this gateway, or on a remote worker if you
[create it there](#bots-on-a-worker), so the chat view, streaming, steering,
follow-ups, questions and model switching work as in any session.

**Models.** A bot's **Model** does its real work: the smartest model you have.
Its **Utility model** does its quick work (the memory's summaries, quick answers
on calls, each call's summary): the fastest you have, ideally a cheap one. Without
one of its own it uses Settings' utility model, then its own model. From a
terminal: `hui bot edit ada --model openai-codex/gpt-6.1-sol --utility-model anthropic/claude-haiku-4-5`
(`--memory-model` is the same flag; `""` goes back to the default).

**Memory.** A bot has three files it keeps itself, each read on every request:
**SOUL.md** (who it is and how it works, up to 20,000 characters), **USER.md**
(what it knows about you: your preferences, corrections, how you like to work) and
**MEMORY.md** (what it chose to keep, by topic, up to 10,000 characters). It
writes them with its own tools when you tell it to, and only your own messages can
make it: a routine's, a trigger's or another bot's turn can't. USER.md and
MEMORY.md never leave with an export. Its chat's **history** is
[OptChat](optchat.md): every message is kept word for word and a cheap model
condenses it into a tree of one-line summaries, so each turn starts fresh from a
bounded view of the whole history (64 to 128 KB) and the bot opens a line (`zoom`)
or searches it (`search_chat`) when it needs the detail. The chat is never
compacted or cleared; while the compactor is summarizing, `hui bot chat` says
"Summarizing memory…", and the turn itself never waits for it. `hui bot memory` shows MEMORY.md, `hui bot user` USER.md,
and `hui bot history` the chat's own history (`--zoom`, `--html`).

**Steve, the bot maker.** A gateway that has never run starts with one bot of
HUI's own: **Steve** (`@steve`), *Bot maker*, in the roster like every other
bot. Tag him with `@steve` and ask for a bot: he asks what it should do, makes
it and writes its SOUL.md, and changes an existing bot's name, profile, soul,
tools or skills later. His chat is the only one offered `bot_admin`, and it
changes a bot on your own message alone: a routine's, a trigger's or another
bot's turn never can. He keeps his own look and SOUL.md as any bot does; his
tools and skills are yours to set in Settings → Bots. HUI seeds him once, on a
machine that has never run: archive or delete him and he stays gone, and the
**+** still makes bots without him.

### The Bots tab

An **Agents | Bots** switch tops the sidebar. **Agents** is the usual sidebar;
**Bots** shows only your bots, most recently active first, with their latest
message, and **+** creates one at once: a bot called *New Bot* whose chat opens
on its greeting, asking what to call it and what you expect from it (the chat
opens on a small note, "New Bot was created", where that first turn began).
A bot's chat opens beside its panel, after OpenAI's Dots. It starts on the
bot's overview: its face, name, role and what it is doing, with **Call** and
**Edit**; its routines and triggers, each with a switch, and **+** to add one;
**Activity**, the latest runs of both; and **Setup**, one row each for who may
tag it, its model, tools and skills, call voice and workspace. Each row opens a page, and the
arrow at the top goes back: **Routines** adds schedules (every few minutes,
hours or days, daily, weekly or once, in your browser's time zone), runs one now
and shows how the last runs went; **Triggers** wakes the bot when a listener of
yours reports something ([Triggers](#triggers)); **Tools & skills** turns the
bot's tools and skills on and off ([Tools and skills](#tools-and-skills));
**Settings** is everything else you can change about the bot
([below](#creating-and-editing)). Drag the panel's left edge to make it wider
or narrower (or click the edge and use the arrow keys); HUI remembers the
width. **Expand** (the arrows at the top) lets the panel fill the bot's view, and
**Esc** or the same button brings the chat back. On a phone the panel opens as a
sheet over the chat. The panel doesn't show the bot's SOUL.md or its memory:
ask the bot what it remembers or tell it what to change, or use `hui bot soul`
and `hui bot memory` from a terminal.
A row's **⋯** menu (also in the bot's chat header) opens its Settings (**Edit
bot…**), hides, archives or deletes the bot; **Show archived** lists archived
bots so you can restore them, or delete one with its trash icon. Deleting asks
first, and takes the bot's chat, routines, memory and folder. Bot chats never
appear among your sessions.

**Faces.** Every bot has an animated face, after OpenAI's Dots: a plush shape
(Blob, Pebble, Triangle, Heart, Cookie, Star, Flower, Cloud, Drop, Ghost, Pill,
Block or Hexagon) in one of six colors, with two dot eyes, and if you like cat,
bear or bunny ears, an antenna, a sprout or horns on top. It shows what the bot is doing: it breathes while idle, squints and
ponders while it thinks, bobs while a tool runs, tilts and hops while it waits
for your answer, gets sleepy while it summarizes its memory, droops after a
failure and does a little hop when a turn ends. In the Bots list a bot with
nothing to do sleeps, eyes closed beside a small *z*. When it finishes
something you haven't read, it wakes with a green dot, which goes once you open
its chat. A bot at work has no badge. On a call it fills the screen
in the bot's color, puffs up as it listens to your voice and stretches with its
own. The large faces (an empty chat, a call) look at your pointer. With
*reduce motion* on in your system settings the faces keep still and change only
their expression. The **Look** on a bot's Settings page chooses **Face** (shape, ears
and color) or **Emoji**; a bot that already had an emoji keeps it until you choose
Face. You can also just tell the bot ("be a ghost with horns"): it changes its own
look, but only when you ask in your own message. Bots you never styled, new ones
included, get a face picked by their id (one of the first five shapes, no ears),
the same on every screen.

### Creating and editing

Setting a bot up works like [Grok Bot](https://docs.x.ai/grok-bot/bots): there
is no form. The **+** above the roster (or **New bot**, which an empty roster
shows) creates a bot at once and opens its chat (with a remote worker, + asks
where: [Bots on a worker](#bots-on-a-worker)). It is called *New Bot* until you
tell it its name: its first message greets you and asks what to call it, and it
renames itself when you answer ([below](#soul-and-the-first-conversation)).
Everything else starts on the defaults: the model and thinking level a new
session gets, Settings' utility model, Settings' call voice, *Auto* for
the language, a private folder of its own and the face its id picks.

**Settings** is the panel's last tab. **Edit bot…** in a bot's roster row's
**⋯** menu, or **Edit** on its panel's overview, opens the bot's chat on it (the docked panel,
or the sheet on a phone), and **Ctrl+Shift+,** (**⇧⌘,** on a Mac) shows or hides
it on a bot's chat. It has:

- **Profile**: the **Name** (its handle under it), the **Title** and the
  **Look**, whose **Change** opens Face (shape, ears and color) or Emoji.
- **Model**: the **Model**, **Thinking** and **Utility model** (below).
  *Gateway default* (and *Default* for the utility model) clears the bot's own
  choice. A change applies from the bot's next turn.
- **Calls**: the bot's **Call voice** (*Default* follows Settings → Models →
  Calls) and the **Language** it speaks on calls
  ([Calls with GPT-Live](#calls-with-gpt-live)). Until HUI has a ChatGPT login,
  the section says *Needs a ChatGPT login*; both still save.
- **Workspace**: the bot's **Directory**, which can change only while the bot
  is idle (the field is locked while it works). While you have a remote worker,
  **Runs on** shows the machine the bot stays on: *Local*, or its worker
  ([below](#bots-on-a-worker)).
- **Manage**: **Archive bot…** and **Delete bot…**, which ask first in the same
  confirmations as the roster row's menu
  ([Archiving and deleting](#archiving-and-deleting)).

Every change saves on its own as you make it; there is no Save button. A row
says *Saving…* while the gateway takes the change and shows the reason if it
refuses one. Typed text (the name, title, emoji or directory) saves on Enter or
when you leave the field, and Escape takes it back.

```sh
hui bot add                      # "New Bot", which asks what to call it
hui bot add --name Ada --title Researcher --model openai/gpt-5.6
hui bot edit ada --thinking high --shape heart --color mint
hui bot edit ada --emoji 🦊      # an emoji instead of the face; --emoji "" goes back to the face
hui bot show ada

# The files it keeps (the bot writes the first three when you tell it to)
hui bot soul ada                 # SOUL.md: who it is
hui bot user ada                 # USER.md: what it knows about you
hui bot memory ada               # MEMORY.md: what it keeps
hui bot bootstrap ada --file onboarding.md   # the first conversation's questions, yours; "" removes it
hui bot history ada --zoom 2184+8 --html memory.html   # its chat's OptChat history
hui bot split ada                # asks it to move an old single-file soul into the three
```

`hui bot memory` used to print the chat's OptChat history; that is
`hui bot history` now (`hui bot memory --zoom`/`--html` still reaches it, with a
note).

The handle (`@ada`) comes from the name: lowercase letters, digits and dashes,
with `-2`, `-3`… when another bot has it. Renaming moves a handle that came from
the old name to the new one (`new-bot` becomes `scout`); a handle you chose
stays. A bot added without a name is "New Bot" until it asks you what to call
it. Every bot
gets a private home folder in HUI's configuration directory, where its
SOUL.md, USER.md, MEMORY.md and (if you wrote one) BOOTSTRAP.md live; without
`--cwd` that folder is also its working directory. Without
`--model` a bot runs on Settings' primary model, as a new session does (PI's
default only while none is set). A model change goes through the chat like the
model picker, and a new working directory
is accepted only while the bot is idle (its chat starts again there; should a
routine start a turn meanwhile, the edit is refused halfway: repeat it once the
bot is idle).
`--shape` (blob, round or pebble, triangle, heart, cookie, star, flower, cloud,
drop, ghost, pill, block, hexagon), `--ears` (cat, bear, bunny, antenna, sprout,
horns) and `--color` (blue, yellow, magenta, mint, coral, lilac or any `#rrggbb`)
style the face; `""` goes back to the shape or color the bot's id picks, and
takes the ears off. `hui bot show` prints the look.
`--memory-model` picks the model that writes the memory's summaries. An empty
value clears a choice: `hui bot edit ada --model "" --thinking ""` puts the chat
back on the model and thinking level a new chat gets (*Gateway default* in the
bot's Settings page), and `--memory-model ""` puts the utility model back on its
default (Settings' utility model, then the chat's own model).

A bot's chat refuses what would shorten or fork it: `/compact`, Compact now, fork
and deleting the session all answer with an explanation instead. `/clear` empties
the chat and its memory, and **Rewind to here** on one of your messages keeps the
bot and its memory to what comes before that message: the abandoned branch is
forgotten by the memory, though it stays stored.

### The staff pack and the Chief of Staff

A fresh gateway seeds one **Chief of Staff** bot from HUI's **staff pack**. It
starts idle: it has a SOUL.md and its skills, and it says nothing until you
message it. Its home folder holds the pack's skills under `skills/`, and the
bot panel's **Tools & skills** tab lists them as *Its own skills*: `chief-mode`
with its playbooks, plus `lead`, `delegate`, `plan`, `investigate`, `review`,
`machines`, `status`, `decision`, `learn`, `lessons`,
`verify`, `ship`, `resume`, `improve`, `arena`, `swarm`,
`figure-it-out`, `writing`, `show-me-your-work`, `statechart` and a
`principles` reference. No other chat loads them.

The same seed adds five **Subagent routes** on Settings → Models: `planner`,
`explorer`, `worker`, `reviewer` and `verifier`. Each inherits the caller's
model until you give it one, so they follow your primary model. The chief uses a
route only for a fast child: a read-only probe, one command, one check, one
reply. A writing task gets a new session with its own worktree and branch. Before the first delegation the chief calls `worker_stats` and states the
machine plan: which machines are in play, their load and running sessions, and
where each piece runs. A session follows its group's New session defaults; when
the group names no machine, the chief picks one from these stats. `machines` says to spread independent sessions, keep
headroom on every machine and never fill one; `local` is the main machine.

The chief uses a subagent only for **fast iteration**: a read-only probe, one
command, one small check, one reply. A child never owns a branch or a pull
request.

Everything else is a **new session**. The chief writes the brief and creates it
with `create_session`; the session follows its group's New session defaults for
directory, machine, Git environment and base ref, and the chief fills in a worker
or worktree only where the group names none. You can open it in the sidebar. The session owns the work; the chief keeps the ledger row and reads the
evidence it reports, not its transcript. It is done when its pull request is
merged and, where the change applies, deployed and validated in production.
You archive the session then; the chief settles the ledger row and never
archives it for you. A **lead** is opt-in inside such a session, or when you
ask for one, not the chief's default.

The session is the **lead** for one PR. HUI adds the PR-lead phase protocol: it runs the phases
end to end, an `explorer` for investigation, a `worker` in a worktree, a fresh `verifier`, then a
`reviewer`; it never creates a second session for a phase. It makes technical choices itself and
stops only for an irreversible action, missing access, an owner-only approval or a material
preference evidence cannot settle. It reports its final evidence; there is no go between phases. Its own model is the
orchestrator; set the route models in Settings to change each phase's model. A model-less
route inherits the lead's model.

| Phase | Route | Model to configure |
| --- | --- | --- |
| Investigation | `explorer` | A strong reasoning model |
| Implementation | `worker` | A coding model |
| Verification | `verifier` | An independent model |
| Review | `reviewer` | A different model family from the implementer |

The chief asks you almost never: implementation, scope, test choice, design, retries and model
routes are decided with a reversible default and recorded. Only an irreversible action, missing
access, an explicit owner-only approval or a material preference evidence cannot settle uses the
`decision` skill: one line, a compact table or diagram, a recommendation and one question.

A status answer uses the `status` skill: one table row per session
(`[title](/sessions/<id>?open=app)`, PR link, status and blockers), then one
question only if it waits on you. A session HUI's supervisor continued uses the same shape.

Each session the chief creates is **watched** by default, which is what lets the
chief read it with `sessions_history` and continue it with `sessions_send`. HUI
continues the session itself while it is **Autonomous**: a run it lost is resumed
mechanically, a technical question is answered by HUI, and a stop that is really
the operator's becomes one card on **/dashboard**. Nothing is written into the
chief's chat, so a stop never costs a bot turn; the chief's watch is how it reads
the session when you ask about it. A generic continue is never sent.

After a task that failed, drifted, or needed a step the pack did not know, the chief adds one evidence-backed entry to its own **`lessons`** skill. It never edits the pack's skills: an edited pack file stops taking pack updates. The `lessons` skill is the bot's, and `hui doctor` reports it.

A chief that spawns a child for every task has the wrong model for the role: give it a strong model and high thinking. Routes without a model inherit whatever the chief uses, so set route models explicitly if fast children should be cheaper.

The chief's chat uses OptChat. Its compactor model defaults to Settings' utility
model; for a chief that lives for months, set a stronger one in the bot's
Settings → Memory. The ledger in `work/` and MEMORY.md are the durable record;
the chat is not.

The pack is versioned, and it reaches every chief: the seeded one and each group's.
On a later start HUI replaces a skill file nobody edited and a SOUL.md it can
prove you did not change, keeps a skill with any edited file or an edited soul
whole, and adds only routes whose names are missing; USER.md, MEMORY.md and
BOOTSTRAP.md are the bot's and yours, and no upgrade writes them. A chief that
got the pack before HUI recorded each bot is adopted the first time: a file that
already matches the pack byte for byte is recorded as pack text, a skill it lacks
is installed, and a skill or SOUL.md that differs is kept and reported, because
HUI cannot tell your edit from older pack text there. `hui doctor` reports, per
chief, a skill or SOUL.md that can take the shipped text, one you edited, one
with no install record, and a skill the pack no longer ships (which you can
delete); `hui doctor --fix` installs the untouched updates and leaves everything
else alone.

A **custom session group** is a project here: the sidebar's **New group** asks for its name, machine, project directory, **Branch** or **New worktree** and base branch, and can create its chief in the same step. Its ⋯ menu also offers **Create Chief of Staff**: one bot named *Chief of Staff · <group>* whose chat works in its own folder, on the machine the group runs on, with its own OptChat memory and its own copy of the pack's skills. The group's directory is where the sessions it creates run, not where the chief's own chat works, and the chief's prompt carries that project's `AGENTS.md` (or the first of `AGENTS.override.md`, `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md`, `CLAUDE.MD` it holds) beside its own folder's. What it starts belongs to the project too: a `create_session` or a `sessions_spawn` lands in the group's directory and on the group's machine. A group with no directory refuses instead of working in the chief's folder: *This group has no project directory. Set it in the group's New session defaults.* Asking again opens that same chief. The seeded default chief stays for work that belongs to no group. A chief created before its chat moved into its own folder is reported by `hui doctor`, which moves it there with `--fix` while the gateway is stopped; the sessions it starts still run in its group's project.

Deleting the Chief of Staff is how you opt out: HUI records the seed in
`staff.json` and does not create another. To get it back, stop the gateway,
delete `staff.json` from HUI's configuration directory, and start it again.

### Soul and the first conversation

A bot's persona is its **SOUL.md**: who it is, what it looks after, how it works
and sounds, when it reaches out to you and its boundaries. You don't fill in a
form for it. A new bot speaks first: as soon as it is created, HUI starts its
first turn, and its opening message is waiting when you open its chat (the chat
shows a small note, "Ada was created", where that turn began). It asks what you
expect from it, one or two questions at a time (a bot still called "New Bot"
first asks what to call it, and renames itself). Once it knows enough, usually
after a few answers, it writes SOUL.md itself (with a tool of its own, so it
needs no file access): only what you told it or agreed to, since it asks rather
than guesses. Then it says so, sums it up and tells you how to change it. If
your first message asks for real work, it does the work first. A bot created
with a name (`hui bot add --name Ada`) never asks about its name. Messages from
routines, triggers and other bots don't count as you.

From then on every turn reads SOUL.md, so a change applies from the next
request. To change it, tell the bot ("be more formal", "don't message me before
nine"): it edits SOUL.md and says so. Only your own messages can make it do
that, as with its name: in a turn that a routine, a trigger or another bot
started, or that took a message from one while it ran, it can't rewrite
SOUL.md, so text from elsewhere never becomes what steers it from then on. Or
edit it yourself in the bot's **Soul** tab, or from a terminal:

```sh
hui bot soul ada                    # print SOUL.md
hui bot soul ada --file soul.md     # replace it (- reads stdin)
hui bot add --name Ada --soul-file soul.md   # start with one: no first conversation
```

An empty file removes SOUL.md, and the bot asks what you expect again at its
next turn. SOUL.md holds up to 20,000 characters; the chat reads only that
much of a longer file and the bot is told to shorten it. Bots created before
SOUL.md had their instructions turned into it once, the first time the gateway
started with this version; a bot that had none starts its first conversation
at its next turn.

### Tools and skills

A bot has every tool and skill a session in its directory has: reading,
writing and editing files, the shell, HUI's tools (the shared terminal,
subagents, the browser, presenting media…), its PI extensions' tools,
messaging other bots, managing its own routines, and the skills PI finds there.
Everything is on until you
turn something off, and whatever appears later (a new extension, a HUI update, a
new skill) is on too. That is the trade-off of everything on by default: a bot
you restricted by hand gains newly installed tools, so look at its Tools & skills
page after installing one.

The bot panel's **Tools** tab shows **Available tools**, grouped as Files,
Shell, HUI, each extension by its source, and Bots, each with a switch and what
it does, then its **Skills** (with a search once there are many). A change
applies from the bot's next request. Some tools are labelled **Powerful**: they
reach past whatever else is off. The shell, the shared terminal and watchers run
commands; writing and editing files can change what other programs load; the
browser opens HUI's own page and local files; spawning, messaging and steering
sessions acts through a session that has every tool. They are on by default
like the rest. Asking you for a secret (**Request secret**, under HUI) is not
powerful: it only shows you a Secret card in the bot's chat, and you decide
whether to answer. Its own tools are always on and listed at the bottom: writing its
SOUL.md, changing its name, title or look, asking for access, loading its skills, and
its memory.

Each skill in the bot's own folder shows **Edit**: the whole `SKILL.md` in a textarea, with **Save skill** and **Cancel**; the files beside it stay. A pack update never overwrites an edited skill, and `hui doctor` reports it. Skills HUI ships or PI provides have no Edit.

```sh
hui bot tools ada                      # what it has, grouped, on or off
hui bot tools ada --deny bash,terminal # turn tools off
hui bot tools ada --allow bash         # and back on
hui bot skills ada --deny release-notes
hui bot add --name Scout --deny-tools bash,write,edit --deny-skills release-notes
```

`--deny-tools` at creation knows the tools every chat has; an extension's tools
can be turned off once the bot exists.

When the bot needs something you turned off, it asks: a question appears in its
chat (and at the top of its Tools & skills page, and in `hui bot chat`) naming what it
wants, marked when it's powerful, and why, with **Allow** and **Deny**. Only you
answer it: a request raised in a turn a routine or another bot started says so,
and still waits for you. Allow turns the items back on from the bot's next step;
Deny leaves them off and the bot carries on without them. It asks for one thing
at a time and can't ask for tools it already has.

A bot without the read tool and the shell still uses its skills, through a tool
of its own that loads them. Turning off a skill removes it from what the bot is
told and from its `/skill:` commands.

**Tools are the boundary, not a sandbox.** With the shell or the read tool a bot
can reach whatever your account can, the files of skills you turned off and
HUI's own API included. Messaging other bots lets it ask a better-equipped bot
to do something for it; turn **Message bots** off to prevent that. To really
isolate a bot, run it on a worker in a container. **Manage its own routines**
is not powerful: it only schedules prompts and scripts for the bot's own chat
([Routines](#routines)); turn it off and the bot keeps only the routines you
give it. **Triggers** beside it is not powerful either: it lists and changes the
triggers of that bot's own chat, never another bot's.

### Bots on a worker

A bot can live on a remote worker (Settings → Workers) instead of this
machine: its chat runs there, and its conversation, memory, folder and SOUL.md
are kept there, so it works next to that machine's files, and a turn it started
keeps going while HUI is away from it. Once you have a worker, the roster's
**+** is a small menu, **New bot on Local** or **New bot on devbox**: a choice
creates *New Bot* there at once and opens its chat, where it greets you, asks
what to call it and what you expect, and writes its SOUL.md on the worker, as
above. From a terminal:

```sh
hui bot add --worker devbox                               # New Bot, in its home folder on devbox
hui bot add --name Rover --worker devbox --cwd ~/src/app  # a folder there: absolute or ~/
```

HUI must be connected to the worker when you create the bot. Where a bot runs
is chosen once: it never moves, and its Settings page shows the machine
(**Workspace → Runs on**) without offering to change it. Its home folder, HUI's
private folder for it under the worker's HUI data directory
(`~/.local/share/hui-worker/bots/<id>`), holds its SOUL.md and is its working
directory unless you choose a folder on the worker (its Settings page suggests
that worker's folders, never this machine's), shown as `devbox:/path`; SOUL.md
never goes in a folder you chose. The roster and the bot's chat show the worker beside its name,
`hui bot list` marks it `on devbox` and `hui bot show` names it.

Everything else works as for a bot here: messages, routines, Stop, its panel,
`hui bot soul` and `hui bot memory`, calls, archiving and deleting, and messages between bots in
both directions (a bot on a worker sees every bot in its list). Its memory's
summaries are written on the worker with its utility model. A secret it asks for
is given in its chat's **Secret** card here, as for any session on a worker, and
the worker writes the file, where its commands run.

**When the worker is offline**, the bot shows it (reconnecting, or
disconnected), its row keeps its latest message, `hui bot soul` and `hui bot memory`
say the worker is offline, and messages to it fail with that reason until HUI is
connected again. Deleting it still takes it off the roster at once: HUI notes
what is left on the worker (its memory and home folder) on this machine and
removes them the next time it connects to the worker; removing the worker first
drops the note.

Its **Tools** tab shows what a bot there can have: the tools of a session on that
worker, its extensions' included, and its skills where the worker keeps them, your
skills by their mirrored copies there (`~/.local/share/hui-worker/mirror/agent/skills`).
It doesn't list the terminal or watchers: they stay on this machine, so the bot
isn't offered them and there is nothing to turn off. What you turn off is
kept and enforced on the worker; when the bot asks for something back, you
answer here, and its Tools & skills page and roster row follow. While the worker is offline
its Tools & skills page says so.

Its **browser** is the worker's own: a separate profile under the worker's data
directory, so pages it signs in to stay on that machine, and no preview or
browser view streamed here. The worker needs a Chromium-family browser for it:
`npx playwright install --with-deps chromium` on that machine is enough (a
Chromium in PATH, Chrome, Brave or Edge are found too), and the tool says when
there is none.

**Limits.** A bot on a worker has the limits of any session on a worker: the
terminal and watchers act on this machine, so it can't use them, and it can't
use worktrees. A worker can't be removed while bots run on it; delete them
first.

### Talking to a bot

`hui bot chat ada` streams the bot's replies as plain text, so it works over
SSH. Typed lines are prompts while the bot is idle and steer the turn while it
works; questions the bot asks are answered inline (a number, `y`/`n`, text or
`/cancel`). A secret it asks for is the exception: `hui bot chat` names it, but
you give it in the **Secret** card of the bot's chat in HUI, so it never shows in
the terminal (`/cancel` still refuses it). What the bot gets from elsewhere
appears as a `> ` line before its
reply: a routine (`> [routine: Standup] …`), another bot (`> [from @bob] …`), a
message typed in the Bots tab or sent with `hui bot send`, so the terminal
shows the same conversation as the Bots tab. The first Ctrl+C stops a running
turn, the next one leaves.

`hui bot send ada "summarize today's PRs"` delivers one message: a prompt when
the bot is idle, a follow-up after its current turn when it is busy. `-` reads
the message from stdin. With `--wait` it prints the reply of the turn that
answers it and exits 0, 1 if that turn fails or `--timeout` (default 300
seconds) passes first (the bot keeps working), and 2 when the bot asks a
question, which you then answer in `hui bot chat` (a secret in its Secret card).

### Routines

Routines are Automation tasks aimed at a bot's chat; they appear in Automations
too. You add them in the bot's panel, in Automations, or from a terminal,
where `hui schedule` manages every scheduled task and `hui bot routine` a bot's:

```sh
hui bot routine add ada --name Standup --prompt "Summarize yesterday's work" --cron "0 9 * * 1-5"
hui bot routine add ada --name Inbox --prompt "Triage new issues" --every 2h
hui bot routine run ada Standup
hui bot routine list ada
hui schedule add --bot ada --name "Watch #82" --prompt "Is PR #82 green yet?" --every 5m --until 2026-10-07T18:00 --runs 12
hui schedule list --bot ada
```

A bot can also schedule its own routines, with a tool of its own: ask it to
"check every 5 minutes until #82 is green" and it adds a **temporary** routine
that ends by itself, at a time (*until 18:00*) and/or after a number of runs
(*3 runs left*), and removes it as soon as it's done, even from that routine's
own turn. A routine is a prompt HUI sends the bot, or a **script** it runs on the
gateway (JavaScript with `tools.bash` and `hui.prompt`, as a script Automation
task is), and the bot may add and change either in any turn. The bot's Routines
page and Automations show who made each one (*made by @ada*) and its limits. A
bot only ever sees and changes the routines of its own chat, can have at most 20
active ones, and never sets one more often than once a minute. Turn **Manage its
own routines** off on its Tools & skills page to stop it.

A routine's message reaches the bot as `[routine: <name>] <prompt>`. A busy bot
takes it as a follow-up instead of skipping it, and the run completes when the
turn answering it ends. If that turn asks you something, the run waits for
your answer in the chat until the routine's timeout (15 minutes unless the task
says otherwise) stops the turn. `--every` takes `30s`, `5m`, `2h` or `1d`; Automation
refuses intervals under a minute. `--cron` uses this machine's time zone unless
`--timezone` names another.

A routine that came due while the gateway was down runs once when the gateway
starts again. A skipped run doesn't count against a temporary routine's runs,
but its end time still comes.

### Schedules from a terminal

`hui schedule` (or `hui schedules`) manages every scheduled task, a session's
or a bot's, through the running gateway, as the Automations page does.
`<schedule>` is a task's id or exact name; `--session` takes a session's id or
exact title, `--bot` a bot's handle, id or name:

```sh
hui schedule list                                  # every schedule: target, next run, maker and limits
hui schedule list --session "Docs cleanup" --json
hui schedule show "Watch #82"
hui schedule add --name "Nightly review" --prompt "Review open work" --cron "0 2 * * *" --session "Docs cleanup"
hui schedule add --name "Release" --prompt "Is v0.2 out?" --every 1h --bot ada --until 2026-10-10T18:00 --runs 24 --timeout 300
hui schedule edit "Nightly review" --cron "30 2 * * *" --timezone Europe/Madrid
hui schedule edit "Watch #82" --session "Docs cleanup"  # moves it
hui schedule edit "Watch #82" --until "" --runs ""       # no longer temporary
hui schedule pause "Nightly review"
hui schedule resume "Nightly review"
hui schedule run "Nightly review"
hui schedule remove "Nightly review"
```

Edit changes only the flags you give. `--every` takes `30s`, `5m`, `2h` or
`1d` (a minute at least), `--cron` five fields in this machine's time zone
unless `--timezone` names another, `--at` one ISO date and time, and
`--timeout` how long one run may take (10–86400 seconds, 15 minutes by
default); `--disabled` creates a schedule paused (or pauses it on edit).

### Triggers

Triggers wake a bot when something happens elsewhere, the way routines wake it
on a schedule. HUI doesn't watch other services itself: a program you run, a
**listener**, watches what you care about (a Slack you reach through its MCP
server, a Jira board, a repo, a queue) and, after every check, tells the
trigger what it found. Each event the trigger lets through wakes the bot once.

Triggers sit in the bot's **Routines** tab, under its routines: each shows what
it lets through, when it last fired, when its listener last reported, its
cooldown and an on/off switch, with **Test** (a sample event, now), **New URL**
and **Delete**; **Add trigger** below them. From a terminal:

```sh
hui bot trigger add ada --name Reviews --match fields.channel=G01ABC --pr-links --cooldown 0 --prompt "Review these PR requests"
hui bot trigger add ada --name Tickets --match summary~ACME --prompt "Triage the new ticket"
hui bot trigger list ada
hui bot trigger test ada Reviews
hui bot trigger remove ada Tickets
```

Adding a trigger shows its URL once: copy it into your listener's settings then
(**New URL** replaces it). The listener POSTs to it from this machine or your
tailnet after every check:

```sh
curl -sS -X POST "$URL" -H 'content-type: application/json' -d '{
  "events": [{
    "id": "G01ABC:1791481674.389319",
    "summary": "@rodrigo in #reviews: acme/web#42",
    "details": "From Rodrigo, in #reviews\n  > could you take a look?",
    "links": ["https://github.com/acme/web/pull/42"],
    "fields": { "channel": "G01ABC" }
  }]
}'
```

An event reaches the bot as `[trigger: <name> · <summary>] <prompt>` with the
event's details, as a routine's message does (a follow-up while it works).
Events within a trigger's cooldown (5 minutes unless you choose another,
`--cooldown`) arrive together, as one message listing them, and a bot takes at
most 12 trigger messages an hour; more wait for the next free slot rather than
being dropped. Each delivery shows under **Latest trigger runs**.

For a bot on a worker (Settings → Workers) the URL the panel shows is on that
machine, `http://127.0.0.1:<port>/__hui/hooks/<token>`: copy that one and run
its listener there, where it reaches the address without the tailnet. The
worker's host hands each report to HUI, and while HUI is away it keeps them, so
that worker should run `daemon --serve` (see
[A host that keeps serving](api.md#a-host-that-keeps-serving)); a daemon HUI started
with `connect` still stops once it has been idle, and reports waiting for HUI
need it up. The panel names the machine beside the address, and says why when
it has none to give (HUI is not connected to the worker, it runs an older
release, or it could not open its endpoint); a bot on this machine keeps the
URL it always had.

- **Each event once.** `id` is the event's own (a Slack message's channel and
  timestamp, an issue key): HUI remembers the last 500 ids it was told, so a
  report sent again, even after a restart, wakes nobody, and an event from
  before the trigger never does. Send `{ "events": [] }` after a check that
  found nothing: it starts no turn, and the trigger shows when the listener last
  reported.
- **When it stops.** A listener that hasn't reported for five minutes, or since
  the gateway started, shows as *No report from the listener…* on its trigger;
  one that hit a problem says so with `"error": "…"` in its report.
- **What wakes the bot.** Every event, unless the trigger narrows it: a field
  (`--match fields.channel=G01ABC`, or `summary~review` for contains), only
  events that link a GitHub pull request (`--pr-links`), and events the listener
  marks `"bot": true` or `"external": true` only with `--allow-bots` or
  `--allow-external`.
- **Linked pull requests.** Each GitHub pull request an event links to is read
  through the gateway's GitHub CLI login (Settings → Integrations → GitHub) as
  the message goes out: title, author, state, base and head, the description,
  the changed files with their additions and deletions, and the diff, each cut
  at a bound that says so (or what `gh` couldn't read).
- **Its own place.** The listener keeps track of what it already read. While
  the trigger is off or its bot archived, HUI answers 409 and keeps nothing, so the listener sends those events again later; `"catchUp": true`
  delivers everything it missed as one message.
- **On your tailnet.** The URL answers only this machine and your tailnet;
  exposing it to the internet with Tailscale Funnel is up to you, and then its
  token is all that guards it. A bot on a worker reports to that machine's own
  loopback instead, never the tailnet.

**Review requests, by a bot without a shell.** Give reviews to a bot that can't
run commands, so what someone writes can't make it act on your machine or on
GitHub as you:

```sh
hui bot add --name Reviewer --deny-tools bash,terminal,watcher,write,edit,browser,sessions_spawn,sessions_send,subagents
hui bot trigger add reviewer --name Reviews --pr-links \
  --prompt "Someone asked me to review this pull request. Review it from the details below: what it changes, what could break, and the comments you'd leave. Don't run commands or change anything; tell me here."
```

Then point a listener that reports the messages asking you for a review at its
URL. The bot reviews from the delivery alone and answers in its chat; nothing is
posted anywhere.

**Its own triggers, in any turn.** A bot's `triggers` tool (Tools & skills page, under
Bots) lists its own triggers and can add one, change it, give it a new URL and
remove it, in any turn: yours, another bot's, a routine's, a trigger's. Testing
a trigger — a sample event sent at once, outside the cooldown and the hourly cap
— stays yours, on its card or with `hui bot trigger test`: a bot able to send one
could wake itself without end. A trigger's URL holds its only secret, so for a
bot whose chat runs on this machine HUI writes the URL to `trigger-hooks.json` in
the bot's own folder (mode 0600, owner-only) instead of showing it in the chat,
where a routine's script reads it with `tools.bash`. Owner-only is per user,
though: any process running as you, a bot with the shell included, can read that
file, so it keeps the token out of the chat and not out of a bot that can run
commands (see *Tools are the boundary, not a sandbox* above). A bot on a worker
keeps its folder on that machine, so there the URL comes back once in the tool's
answer instead.

**From older versions.** HUI used to read GitHub, its own sessions, webhook calls
and Slack for triggers itself. Those triggers no longer run: `hui doctor` lists
them, and `hui doctor --fix` deletes them with what they left
([Triggers](#triggers-1), under `hui doctor`). A listener can watch any of those
for you instead.

### Tagging bots

Agents and bots hand a bot work by tagging it, the way they load a skill. The
**Tagging** section of a bot's Settings page (its panel's Setup → Tagging) holds
**When to tag it**, what agents and bots read to decide (what it does, and when
to bring it in; its title stands in until you write one), and **Who can tag
it**: *Anyone* (whenever a task fits), *Only when @mentioned* (only when your
message names it) or *Nobody*. From a terminal: `hui bot edit ada --description
"…" --tagging mention`.

Every session and every bot knows the bots it may tag and has
a `message_bot` tool. To ask yourself, type `@` in any chat: bots come first in
the list, and `@ada please add this to the release notes` makes that chat's agent
send Ada the request, with the context she needs. The tag arrives in Ada's chat
as `[from agent: <session title> · reply-to agent:<id>] …` from a session or
`[from @bob] …` from a bot. There is no automatic reply, but Ada can send an
update or decision request to the calling agent with
`message_bot({ to: "agent:<id>", message: "…" })`. Only a bot that received that
agent's handoff can use its return address; ordinary sessions cannot message
unrelated sessions this way. An idle agent receives a new turn, and a busy one
receives a queued follow-up. Bots still reply to other bots by handle. Old
handoffs without a return address can only be answered in the bot's chat.
The chats show who wrote what. A message from a bot sits on the left with the
bot's face and name under it, and one from a session with a chat icon and the
session's title; a click on the name opens that bot or session. A routine's or a
trigger's message shows its name the same way, and a subagent's task and
`sessions_send` messages show the session that sent them. What an agent sent a
bot stays in sight as **Sent to Ada**, the message one click away. Only your own
messages are on the right, under *You*.
A tag or reply never counts as you: it can't rewrite the bot's SOUL.md, profile
or routines. To stop loops, a tag sent while answering one is marked `[from @bob · hop 2]` and HUI
refuses to go beyond three hops; a bot's subagents don't tag (the bot does), and
each bot, or session with its subagents, can send at most 30 tags an hour.
Archived bots can neither send nor receive them.

### Memory

```sh
hui bot memory ada                 # status, then the view the next turn starts from
hui bot memory ada --zoom 0+8      # open a view line into the two lines under it
hui bot memory ada --zoom 3+1      # n = 1: message 3, word for word
hui bot memory ada --html ada.html # the whole memory as one page
```

The status line counts the messages, the summaries built and still pending, the
view's size and lines, and what the compactor spent in total (calls, tokens,
cost), across restarts. Every view line is `id+n|text`: `n` messages
from `id`, in one summary; `--zoom id+n` opens it, down to a single message
with `n` = 1. The page lists the view, every message and each level of the
tree; a browser opens it from a link on HUI's own pages, such as the Bots tab
(another site cannot load or frame it).

### Calls with GPT-Live

A bot's chat calls it from the composer's round button, and its panel from its own Call button.
Calls talk to GPT-Live in real time through the ChatGPT login you added in
Settings → Models, so both show once there is one. The call opens over the chat
with the bot's face in its color, a timer, captions of what you said and of the
bot's answer, and **Mute**, **Speaker** and **Hang up**. **Minimize** leaves a
bar above the chat, or at the top of any other page, with Mute and Hang up; it
brings the call back. One call runs at a time.

Settings → Models → **Calls** shows the account calls use (the first one not
waiting for its quota, as model turns choose) and the **default voice**. Each bot
can have its own **Call voice**, one of GPT-Live's voices, and a **Language**,
on its Settings page or from a terminal:

```sh
hui bot edit ada --call-voice ember --language es
hui bot edit ada --call-voice "" --language ""   # back to Settings' voice and Auto
```

**Language.** *Auto (detect)* lets GPT-Live answer in the language you speak. A
bot's language (one of Whisper's, found by its name or code: `es`, `de`, `yue`…)
is the one it speaks on calls; its helper and the call's summary use it too.
Nothing is translated.

The call works like [OpenDots](https://github.com/CopilotKit/OpenDots):

- **It starts with a handoff.** Before the call connects, the bot's utility model
  writes a short handoff note from its soul, its memory, the newest messages of
  its chat and the knowledge you saved: what is active, the last decisions, what
  waits on you and what you may ask about today. The call shows *Connecting…*
  and plays a ringback tone (425 Hz, a second and a half on, three off) until the
  bot answers, while the note is written (at most six seconds); it starts without
  the note if no model answers. GPT-Live speaks from that note, the memory and the
  newest messages of the chat, so a handoff you gave the bot minutes earlier is
  there.
- **GPT-Live talks as the bot.** The greeting it is asked for names the bot, so
  the voice model opens as your bot and not as ChatGPT, and it answers greetings,
  small talk and what the bot's soul, the handoff and recent memory already say,
  about a second after you stop.
- **Quick questions go to the bot's helper.** When GPT-Live needs to know
  something, it asks the bot: a helper on the bot's utility model answers from
  the bot's soul (its SOUL.md), the newest part of its memory, the newest
  messages of its chat and the call so far, in a few seconds. What it cannot
  answer from those (older memory, files, an action) it hands to the bot's chat
  instead of saying it does not know: the bot never tells you it does not know.
  It never waits for the bot's own turn. It has 25 seconds per question; past
  them GPT-Live says it is taking long and offers to hand it off.
- **Real work goes to the bot's chat.** What needs tools, files or current
  information arrives in the chat as a message starting with `[call task]`,
  done by the bot's own model and tools. GPT-Live tells you it is on it, and
  reads you the result if it comes while the call is still up. Otherwise it
  stays in the chat.
- **One card per call.** Nothing lands in the chat line by line. When you hang
  up, the utility model writes a summary in the bot's language: what was
  discussed, what was decided, facts to remember and tasks handed off. The chat
  gets one card with the call's duration, that summary and the whole
  transcript (both sides and the helper's answers), expandable. The bot's
  memory keeps both, so later turns and calls recall the call. A call whose
  page vanishes is summarized after 90 seconds without news from it; if the
  summary fails, the card keeps the transcript and says so.

A call ends after 15 minutes. Every question is answered or handed to the chat
(there is no per-call count: the helper has 25 seconds per question, and the
call's own limit ends the talk), and two calls can run at once on the gateway.
The route is the one ChatGPT's own voice mode
uses, not a public API: it may change, and calls count against your ChatGPT
plan's voice usage.

**Microphone.** Browsers give the microphone only to secure pages: open HUI on
`https://` (Tailscale Serve) or on this machine's `localhost`. HUI's desktop
app does not allow the microphone yet. The microphone opens only when you press
Call, and closes when the call ends.

### Importing and exporting

**+ → Import bot…** makes a bot from another platform's template (an empty
roster offers it beside **New bot**). Pick a file or a folder, paste a Grok Bot
marketplace link, or paste text. HUI reads:

- **Grok Bot** marketplace links (`https://x.ai/bot/marketplace/bots/…`): its name,
  instructions, memories, skills, routines and integrations. HUI fetches the page
  once, when you ask; x.ai can change that page, and if HUI can't read it, copy the
  bot's instructions from it and paste them instead.
- **OpenClaw** workspaces, a folder or a zip: SOUL.md, IDENTITY.md's name, emoji
  and vibe, MEMORY.md and USER.md (both as what it knew, saved in MEMORY.md),
  HEARTBEAT.md (as a routine) and its skills. Its BOOTSTRAP.md is left out: only
  HUI exports carry the operator's onboarding body. AGENTS.md is left out: it is
  OpenClaw's operating manual (memory files, heartbeats, group chats), not the
  bot; copy any rule you want into its soul.
- **Claude Code** subagents (`.claude/agents/<name>.md`): its prompt, description,
  model, color, and its tools list, which keeps only those tools on.
- **Letta** agent files (`.af`): its persona and memory blocks and its tools; the
  message history is skipped.
- **Character cards** (V2 or V3, JSON or the PNG): description, personality,
  scenario and system prompt, its first message, and its lorebook.
- **CrewAI** `agents.yaml`: each agent's role (its title), goal and backstory.
- **HUI** templates (below). Any other text becomes the bot's persona.

Before anything exists you see what the bot will get: its name and handle, its
whole SOUL.md, its MEMORY.md, its onboarding body when the template has one, its
first message, its skills, its routines and their schedules, how each integration
maps to a HUI tool (or that HUI has none), the tools it turns off, its model, and a
list of what was left out and why. **Imported text is untrusted**: read it, then
**Create bot**. A file with several agents lets you pick one. An import never turns
on more than a new bot has: its routines start **disabled** (check them on its
Routines page, then turn them on), a tools list can only turn tools off, and a
model it names is kept only when this gateway has it. What the source bot knew goes
into **MEMORY.md**, marked as reference data, and never into its soul; USER.md is
never seeded from a template, so a new bot starts blank about its new operator. Its
skills are its own: they live in its folder, only it loads them, and they are on
like every skill (turn any off on its Tools & skills page). With a first message,
the bot's chat opens with it.

A bot's **⋯ → Export…** makes it a template someone else can import, without
what is yours. Its **SOUL.md** and, when you wrote one, its **BOOTSTRAP.md** travel.
Its **USER.md** and **MEMORY.md** never do: they describe you and what it learned
here, so a shared bot starts blank about its new owner. HUI first cleans what does
travel: your name (your profile's, your account's, and
a `first.last` user name) becomes `{{user}}` (the new owner's name once imported),
your home folder `~`, and e-mail addresses, keys and tokens,
your machine's and workers' names in paths and links, tailnet names, IP addresses
and Slack IDs `[removed]`. Then Settings' utility model reads each part and sorts
what it finds:

- **Removed**: facts about you and the people around you, private links and ids.
  They never leave.
- **Asked**: your own choices, such as the repositories or channels to watch.
  They become an `[ask: …]` mark, and the new owner gives theirs.
- **Confirmed**: rules that make a good starting point, such as when to approve
  a pull request. They travel, and the bot agrees them with the new owner first.
- **Kept**: everything else, how the bot works.

The dialog shows every change with its reason; move any to another group, leave
out a line of what the bot needs, and open *Files as they will be saved* to read
exactly what the zip holds before **Download**. If the reviewer missed something,
copy the passage from those files into *Missed something?*, pick what happens to it
and what it becomes, and **Add** it; **Undo** takes it back. A script beside a skill is never
edited: it travels as it is, travels for the new owner to check, or stays behind.
Its memory never leaves, nor its handle, paths or triggers' URLs; its triggers and
the files beside its skills do. Without a utility model only the cleanup runs, and
the dialog says so: read the files yourself. If the bot changes before you
download, review it again.

Importing a template shows what it leaves to you under *Not agreed yet* and what it
needs. The new bot starts by going through those points with you, a question or
two at a time, then rewrites its soul; its routines and triggers stay off until you
turn them on, and each trigger gets its URL from **New URL**.

```sh
hui bot import code-reviewer.md                  # prints everything, then asks
hui bot import https://x.ai/bot/marketplace/bots/<slug> --yes
hui bot import ./my-openclaw-workspace --worker devbox
hui bot import agents.yaml --agent researcher
pbpaste | hui bot import -
hui bot export ada                               # prints the review, then asks
hui bot export ada --review <id> --set c1=keep   # saves that review with a change moved
hui bot export ada --add 'remove:ddtool auth token => the token command'  # and a passage it missed
```

### Archiving and deleting

`hui bot remove ada` (or **Archive…** in a bot's roster row's ⋯ menu, or
**Archive bot…** at the end of its panel's Settings) archives the bot: its chat transcript and memory are kept,
a running turn stops, messages still queued for it are withdrawn and its
routines are disabled. `hui bot list --archived` (or **Show archived** in the
Bots tab) shows archived bots and `hui bot restore ada` (or their **Restore**)
brings one back; its routines stay disabled until you turn them on again in
Automations or its Routines panel.

`hui bot delete ada` (or **Delete…** in a bot's roster row's ⋯ menu in the
Bots tab, **Delete bot…** at the end of its panel's Settings, or an archived
bot's trash icon) deletes a bot for good, active or archived, after
asking (`--yes` skips the question, and is needed where it cannot ask): its turn
stops, its chat leaves HUI, and its routines, its memory and its folder go,
SOUL.md and every file in it included. A folder you chose as its workspace is
never touched. Pi Durable cannot delete a conversation yet, so the chat's raw
log stays in its store, where nothing reads it back. Archiving and restoring
keep everything, SOUL.md included.

### Privacy

Bots live in HUI's own files on this machine: `bots.json` (owner-only) in HUI's
configuration directory, each bot's SOUL.md in its home folder beside it
(owner-only), their chats in the Pi Durable store and their memory beside it.
Nothing about a bot leaves the machine except the model requests its chat and
its memory's compactor make to the providers you configured. A
GPT-Live call sends your voice from the browser straight to OpenAI under your
ChatGPT account, and the gateway sends the call's instructions (the bot's
SOUL.md and the newest part of its memory) when it starts the call; the
helper and the summary use the bot's utility model like any other request. The
ChatGPT credential stays in the gateway. HUI stores no audio: what stays is each
call's card (its summary and transcript) in the bot's chat.

## Voice mode

Talk to a session's agent from the microphone beside Send. The first time, open
**Settings → Voice**: it shows the speech service's state and, before the voices'
licence is accepted, **Accept and download 1.1 GB**. That downloads HUI's speech
server and its speech-to-text and text-to-speech models once into HUI's cache;
afterwards the service shows **Running**, with its voices and languages.
Everything runs on this machine's CPU (no GPU), and what you say is transcribed
here and never leaves the machine. **Remove downloaded models** stops the
service and deletes the models again; the next tap asks for the licence again.

Tap the microphone and speak. Each pause (the **Pause before sending** setting)
sends what you said as your message, and the agent's new answers are read aloud
sentence by sentence in the voice, language and speed you chose. While voice
mode is on, the agent is asked to answer in short spoken sentences and to
announce tools before using them. Talking over an answer stops the reading;
saying "stop", "be quiet" or "never mind" stops the agent too. Tap the orb to
stop reading the current answer; tap it again to turn voice mode off. The small
microphone button beside it mutes your microphone while keeping voice mode on.

Voice mode is for sessions on this machine, not remote workers, and it runs in
the web app. For a Pi on a small machine, you can point HUI at a `pi-speech`
server running elsewhere with `HUI_SPEECH_URL` and `HUI_SPEECH_TOKEN`; no local
process or download is used then. The voices are Supertonic 3 (OpenRAIL-M) and
the recognizer is Parakeet (CC BY 4.0); see
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) for their licences and use
restrictions.

## The Work pane

The Work pane to the right of a conversation holds its terminals, browser view,
Files views, VS Code and Diff views. Its shortcuts are Ctrl+Alt+Shift (⌥⇧⌘ on a Mac) plus a
letter, and work from the composer and inside a terminal (not while VS Code has
focus: click the tab strip first):

- **T** new terminal, **B** browser, **F** Files, **C** VS Code, **D** Diff.
- **P** shows or hides the pane.
- **M** maximizes the pane over the chat, or restores the chat beside it. The
  **Maximize** button beside **+** does the same. While maximized, the selector
  above the pane switches between the views and back to the chat (choosing a
  chat restores it); the chat keeps running underneath. Each conversation
  remembers its own choice in this browser.

A **Diff** view shows what changed in the conversation's Git checkout. Choose
what to compare at the top: **Uncommitted changes** (what the agent just changed,
new files included; it opens on this when there are any), **Last commit**,
**Against the previous branch** (the branch this one is stacked on; HUI finds it
and you can pick another) or **Against the default branch** (everything the
branch adds on top of main). The last two include uncommitted changes unless you
untick **Include uncommitted**. Pick a file on the left to see its diff, unified
or **Side by side** when the pane is wide enough; click its name to open it in
Files. The view refreshes by itself when the agent's turn ends.

## Interactive widgets in the chat

Agents and bots can show a small interactive HTML or SVG widget right in the
transcript: a mockup to click through, a simulation, an explorable diagram or a
dashboard of numbers they gathered. Ask for one ("show me this as an interactive
widget") or let the agent decide; it calls the `show_widget` tool and the
bundled `visualize` skill tells it when a widget beats plain text.

- The widget appears as a card with its title. It follows HUI's theme, light or
  dark, as you switch, and the card grows to fit it.
- **Open full screen** (the arrow in the card's corner) gives it the whole
  window without restarting it; Escape or the same control brings it back.
- Links inside a widget open in a new tab when you click them.
- If the widget hits an error, or tries to load something it may not, the card
  shows a notice under it. The agent does not see your clicks or those notices;
  tell it what went wrong.
- Widgets are part of the conversation: they are back after a reload or a
  gateway restart, and go away when you delete the session.

A widget is code the agent wrote, so HUI runs it in a sandbox: it cannot reach
HUI or its API, read the conversation, your cookies or storage, change or
navigate the HUI page, open pop-ups or fetch anything from the network. It may
load scripts, styles and fonts from a few public CDNs (cdnjs, jsDelivr, esm.sh,
unpkg, Google and Bunny fonts), which then see your IP address.
[docs/api.md](api.md#agent-widgets) has the full contract.

## Datadog links in the chat

Paste a Datadog link in a message, or let the agent write one, and HUI shows it
as a card under the message, like Slack does: up to three per message. As with
GitHub, Slack and X links, cards show on your latest message and the agent's
latest reply; older messages keep the plain link.

- **Share links** (`app.datadoghq.com/s/…`, from a widget's *Share* menu) show
  the widget's title and graph straight away; they are public, so no sign-in is
  needed.
- **Dashboard links that point at a widget** (the link you copy while a widget is
  focused or full screen, with `tile_focus=` or `fullscreen_widget=`) show the
  widget's graph for the time range and template variables in the link, so the
  card shows what the sender saw. Without a time range it shows the past hour.
- **Other dashboard links** show the dashboard's title and description.
- Click a graph to open it full size, zoom, copy or save it.

Dashboard links need the org they belong to. HUI reads them through the Datadog
CLI, [pup](https://github.com/DataDog/pup), installed on the machine that runs
HUI. In **Settings → Integrations → Datadog**, **Add org** opens a dialog with
the site already set to `app.datadoghq.com`; pick another Datadog site from the
list (or *Other host…*) if your links use one. The org name is pup's session
name, what you pass to `pup auth login --org <name>`: the field suggests the
logins pup already has for that site, and left empty it means pup's default
session. A link tries the orgs of its site in the order you added them, until
one has the dashboard.

When an org has no pup session yet, or its session has ended, HUI offers **Sign
in**: pup opens Datadog's sign-in page in the browser of the machine running HUI
(Settings also links to it), and once you approve, the cards load
again. **Remove** forgets an org in HUI; pup keeps its session. HUI has pup keep
its tokens in files rather than the system keychain, so a
[remote worker](api.md#remote-workers) can be given the same orgs; a session
signed in before that change reads *Sign in needed* once, and signing in again
is enough.

A worker gets your integration logins as well: `gh` there uses every account
you are signed in to in **Settings → Integrations → GitHub**, `pup` uses the
orgs listed here, and an agent's Atlassian helper reads Jira's token from its
environment. Each sync refreshes them from this machine, so they keep working
while HUI is away from the worker, and an integration you have not signed in to
never reaches it.

To draw a widget, HUI asks Datadog for a snapshot of it, which Datadog keeps at a
long, unguessable link, as it does for its own sharing and its Slack app. HUI
never shows that link. **Settings → Appearance → Chat → Datadog link
previews** turns the cards off, on that device. [docs/api.md](api.md#datadog-link-previews) has
the full contract.

## Custom marks for tool calls

A turn's tool calls show a mark per row. HUI picks it in this order: your icon file, your emoji, the built-in emoji for that CLI or tool, then the tinted SVG mark.

Both maps live in `chat` in the settings file (`HUI_CONFIG_DIR/settings.json`),
and stay on the gateway: the icon files are there, so every device that draws a
tool call reads the same maps. Everything else on the Appearance page is the
device's own.

```json
{
  "chat": {
    "toolIcons": { "git": "github.svg", "kubectl": "kubernetes.svg" },
    "toolMarks": { "pup": "🐶" }
  }
}
```

Icon files go in `HUI_CONFIG_DIR/tool-icons/` and are served read-only at `/__hui/tool-icons/<file>`; the browser only ever draws them in an `<img>`, so an SVG cannot run script. Names are flat file names — no paths — with an `.svg`, `.png`, `.webp`, `.jpg` or `.jpeg` extension, at most 256 KB. Keys are a CLI binary or a tool name, lowercased. Restart the gateway after adding files or editing the maps.

## Gateway extensions

A gateway extension is a small local module that answers JSON routes under
`/__hui/ext/` and may add a sandboxed panel or page, prompt text and agent tools.
You put one in `HUI_CONFIG_DIR/extensions/<id>/` and enable it over HTTP or in
Settings. The extension runs **inside the gateway process** with the gateway's
full access to your machine, credentials and data — the same trust as a PI
extension and no sandbox for that code. Only add code you would run yourself.
[What a gateway extension can and cannot do](extensions.md) is the capability
matrix; the rest of this section is the working guide.

An extension directory holds a manifest and its entry module:

```
HUI_CONFIG_DIR/extensions/hello/
  extension.json
  index.mjs
```

```json
{ "apiVersion": 1, "name": "Hello", "description": "Greets people.", "main": "index.mjs" }
```

```js
// index.mjs: one route per method and path below /__hui/ext/hello/
export const routes = [
  {
    method: "GET",
    path: "hello",
    description: "Greets a name from the query.",
    handle: async ({ query }) => ({ body: { greeting: `hello, ${query.get("name") ?? "world"}` } }),
  },
];
```

An id is a lowercase directory name (letters, digits and `-`, at most 32
characters), `apiVersion` must be `1`, and `main` must stay inside the extension's
directory. A panel is optional: `"ui": { "title": "Hello panel", "entry": "index.html" }`
serves the files under the extension's `ui/` directory at `/__hui/ext-ui/<id>/` and
shows the entry page in a sandboxed Work pane frame that can only call the
extension's own routes through HUI. Its optional `icon` names the Work pane tab's
mark — `package` (the default), `github` or `pull-request`; another name is
refused when the manifest loads. A page is optional too:
`"ui": { "title": "Hello", "page": { "title": "Hello page", "entry": "page.html" } }`
adds a sidebar destination at `/ext/<id>` that renders `ui/page.html` in the same
sandbox; its bridge may also ask HUI to open an allowlisted conversation. A route
can read read-only gateway data through `context.hui` (`github.contributions`
first); no service handles or HUI routes are exposed. An extension can also declare static prompt
sections for Durable conversations and agent tools, whose handlers are exported by
the entry module under the tool's name, and a route can stream events with
`stream: true` (see `e2e/fixtures/extensions/hello`). Panel files are public to anyone who can reach
the gateway, so keep secrets out of them. A route path is one to four clean segments. A handler gets
`{ method, path, query, body, signal, extension }` and returns
`{ status?, body }` where `body` is a JSON object (at most 256 KiB); there are no
response headers, files, redirects or streams, and a request body follows the
ordinary 64 KiB JSON limit. The same `x-hui` gate as every other route applies.

Installed extensions start out off. **Settings → Extensions** lists each one with
its state, its routes and any error, and its switch turns it on or off; **Open
panel** shows an enabled extension's panel in the current conversation's Work pane
(or add it from the Work pane's + menu). The same
is available from a terminal (the gateway must be running; replace the port with
your own):

```sh
curl -sS http://127.0.0.1:5173/__hui/ext -H 'x-hui: 1'
curl -sS -X PUT http://127.0.0.1:5173/__hui/ext/hello \
  -H 'x-hui: 1' -H 'content-type: application/json' -d '{"enabled":true}'
curl -sS 'http://127.0.0.1:5173/__hui/ext/hello/hello?name=Ada' -H 'x-hui: 1'
hui extension list
hui extension enable hello
hui extension disable hello
```

A manifest can set `"mode": "process"` to run in a supervised child process (at most
eight at once): its routes and streams are forwarded, a crash restarts it after 1, 2
and 4 seconds while routes answer 503, and three crashes in five minutes leave it
failed until a reload. That is crash isolation, not a sandbox; tools require the
default in-process mode.

HUI ships some extensions in its package, beside `skills/`; a packaged page
listed in `extensions/defaults.json` is on until `extensions.json` exists. A config
copy with the same id overrides it; `hui extension eject <id>` copies the packaged
source into your config directory without enabling it, so you can edit it and reload.

`hui extension add <path> [--link]` validates a local module and installs it
(copied, or linked with `--link`), enabling it now when the gateway runs and at the
next start otherwise; `hui extension remove <id>` needs it disabled, and only
`--delete` removes its directory. A manifest may carry `version` and `engines.hui`
bounds; a gateway outside them refuses to load it. **Reload** on Settings →
Extensions (or `hui extension reload <id>`) re-imports a changed module. `hui
doctor` reports enabled extensions that cannot load.

The bundled **build-hui-extension** skill walks an agent through this surface,
copies a working reference extension and verifies it against the gateway; turn it
off in Settings → Skills if you do not want it offered.

The choice is saved in `HUI_CONFIG_DIR/extensions.json` (`{ "version": 1,
"enabled": ["hello"] }`) and applies immediately: enabling imports the module,
disabling withdraws its routes at once (Node keeps the module cached). The same
call with `"enabled":false` turns it off. A manifest or import failure answers
200 with `state: "failed"` and an `error`, is listed by the first route above and
is reported once as a gateway diagnostic; other extensions and the rest of HUI keep
working. A changed manifest is read again when the extension is toggled off and
on; changing a module's code takes effect when the gateway restarts. HUI 0.1.5 has
no Settings page for extensions yet; the HTTP surface in the [API contract](api.md)
is the operator interface.

## What tools your sessions have

Every session is offered HUI's own tools — the browser, the screen, codemode, the
notification tool, question cards and VS Code — plus the tools PI's own packages and
extensions register. **Settings → Tools** is where you set the ones HUI owns. It opens
on **At a glance**, one card per tool carrying what that tool is set to right now
(*On · headless*, *Off*, *15 minutes*, *Automatic*), and flipping a switch changes its
card. Open a card and the page scrolls to that tool's section with the section's
heading focused, so a jump lands where you can read it.

**Settings → Tool catalog** lists what sessions get, grouped by the source that ships
it with a count per group: HUI's own tools, PI's built-in ones and each package or
extension that adds some, with every row marked *Default* or *Optional*. Below the
list, **Configured sources** names the global packages and extensions PI will load
(which may add commands or skills without adding a tool), and **HUI default prompt**
opens the prompt HUI gives a session, with its revision — PI's `SYSTEM.md` still
overrides it. **Search tools** keeps the matching rows and hides a source left with
none, and with it that group's count.

**Inspect** reads one session that is already running. Its choice says *Default
catalog · no session* until you pick one; then the page lists the tools that session
holds — **Active** or inactive — with each tool's JSON schema, the errors its
extensions reported while loading, and its assembled prompt under **Effective session
prompt**. A session with no running backend has nothing to inspect and says so:
inspecting never starts a session, and **Refresh tools** reads again after a session
loads an extension or changes the tools it has active. Reading the catalog itself
resolves no packages, runs no extension and creates no transcript.

## Codemode: one script, many tool calls

Sessions can use PI's **codemode** tool: instead of calling tools one at a time,
the agent writes a short JavaScript script that calls them, often several at
once, and gets back only what the script prints. It saves round trips and keeps
large tool output out of the conversation.

- Each script is one card in the chat. Its row lists the tools the script
  called, a **failed** badge if the script failed (or **2 failed** if some of
  its calls failed but the script finished) and how long it took.
- Open the card to see the script, every call it made with its status and
  duration, and the output the agent got. A call that failed shows why under
  its row. When the output was too long for the agent, **Full output** opens the
  whole text in the Files view.
- While the script runs, its calls appear as they start and finish.
- Right-click (or the context-menu key on) the script or the output to copy it.

Codemode is on by default. **Settings → Tools → Codemode** turns it off for
every session from its next request (a session on a remote worker once it
reopens); a script already running finishes. A bot's **Tools** tab can turn it
off for that bot alone. **Stop** ends a script that runs too long. Sessions still on the
older PI worker (before `hui doctor --fix` moved them) never get it.

## When the agent asks you questions

An agent that needs decisions from you asks them in a card at the end of the
transcript, above the composer, where it scrolls with the conversation: up to
four questions, one at a time, with a progress bar and **Back** / **Next**.
A question offers choices (plus a *Type something…* row for your own answer), a
slider for a number such as a budget, or a long text field. Pick, slide or
type, then **Submit**; **Cancel** or Escape declines.
The session shows *Waiting* until you answer, and once you do, the transcript
keeps a short summary of your answers.

By default the agent waits for you as long as it takes. If you step away, set
**Settings → Tools → Questions → Question timeout** to 5, 10, 15, 30 or 60
minutes. A card you have not answered by then closes and the agent carries on
without your answer: HUI tells it to go with the option it recommended, finish
the rest of the work and list the decisions still open for you in its final
reply. The transcript marks the questions as expired, with their options, so
you can see what it asked; reply in the chat to decide. The timeout applies to
questions asked after you change it.

## Dictation

**Settings → Tools → Dictation** says whether the composer's microphone can
transcribe now, and with which model. The recording goes to a provider PI
already holds, and that provider's own retention applies; HUI keeps no copy.
Leave **Provider** blank for Automatic (the first provider with a base URL and a
sign-in), or type a PI provider id. **Model** is blank for `whisper-1`, and
**Language** is *Detect automatically* or one of Whisper's languages. A change
applies to the next recording.

To transcribe on the gateway machine instead, type `whisper-cpp` as the
provider and write the program in **Command**, for example
`whisper-cli -m /path/ggml-base.en.bin -f - -nt`. The recording is the
program's stdin and its stdout is the text; no shell runs the line, and nothing
is converted for it. `whisper-cli` reads WAV while the browser records webm,
ogg or mp4, so point the command at a small script of yours that decodes first
(the recording's type is in `HUI_AUDIO_MIME`). Automatic never picks it.

## When the agent asks you to take over the browser

Some browser steps only a person can finish: a password, a two-factor code, a
passkey, a payment, or a site's bot check. When an agent gets there it hands the
tab to you instead of guessing. The chat's browser preview card says **Your
turn** with the agent's one-line instruction, and **Take over** opens the
conversation's browser view. Once there, the page is yours: click, type, scroll
and paste as you would in any browser, then press **I'm done — continue**. The
agent gets the page as it is then, with fresh element refs, and carries on.

While you have the tab the agent waits and cannot act on the browser, the tab
never closes, and the view says *You have control; the agent waits*. A tab you
leave in another view, or a handoff you never answer, ends by itself after ten
minutes (the agent is told you may be away and gets the tab back); a handoff can
ask for up to thirty. If the tab closes or the browser stops first, the agent is
told that instead. Opening the browser view from the chat's preview card or the
Work pane's **+** menu shows the same view: it stays view-only unless a handoff
is waiting.

## Storing a password an agent can type

Settings → Tools → Browser → **Site secrets** stores a value under a name and
an exact origin, such as `github` on `https://github.com`, in a file only you
can read. The list shows the name and origin — never the value — and **Delete**
removes one. When an agent reaches that site's sign-in form it can type the
stored value into the field without being able to see it: the gateway refuses
unless the field's page is exactly that origin, and the value never appears in
the chat, a tool result or a log. A close-button prompt or one-time code still
needs a **handoff**, and once filled the page itself can read the field, so keep
the origin allowlist narrow. A sign-in form inside an embedded frame works when the browser renders that frame
in the same process; a frame it isolates cannot be reached, and that needs a
handoff.

## How the agent browses

HUI ships a `browser` skill: a short procedure the agent reads when a task
needs a real page. It decides whether a page needs a browser at all (a JSON
API does not), keeps snapshots small, acts only on refs from the latest
snapshot, and after each action reads `snapshot` with `diff: true` so it sees
the lines that changed instead of the whole page.

It also says when to use the rest: `get`/`is` for one property, `steps` for
transient UI, frames, `upload` for a form that takes a file, `console` and
`network` when the DOM does not explain a failure, `performance` for weight
and speed, `secret` for a stored password, and `handoff` only when a person
has to continue. Skills are on unless you turned them off in settings; the
agent still decides per task.

## Limiting where the agent's browser goes

Settings → Tools → Browser → **Allowed origins** is empty by default: the
agent's browser may open any http(s) page. Add one pattern per line to bound
it — `example.com`, `example.com:8443`, `https://app.example.com`, or
`*.example.com` for subdomains only (never the bare domain itself). With a list
set, an agent can only open or navigate to those pages: links, redirects and
popups that leave the list are stopped and the tab is left blank, the tool
result says why, and a local file is refused. A loopback or private address
needs its exact host, and the list follows where a page goes, not what it
loads, so a page on the list can still fetch its own resources.

## Giving a conversation a goal

A goal is one objective a conversation keeps pursuing, for work that outlasts a
single reply: closing out a pull request, reproducing and fixing a bug, or
finishing a docs pass.

- Type `/goal get CI green on PR 12345 and push the fix` in the composer. The
  objective starts the goal and is sent as its first message, so the work
  begins at once.
- A pill above the composer shows the goal: **Pursuing goal**, the objective,
  and pause and clear buttons. Click the pill, or its chevron, to expand it and
  read the whole objective, why it paused or blocked itself, and when it was set.
  The pencil button retypes the objective, and saving starts the goal again with
  the new objective as its next message.
- `/goal pause` keeps the objective but stops the automatic work; `/goal
  resume` picks it up again; `/goal clear` removes it. The pill's buttons do the
  same, and `/goal <new objective>` replaces the current goal.
- While a goal is active, HUI continues the work after a clean turn ends. You
  do not have to say "keep going". Pressing **Stop**, an error, an open
  question or a message you have already queued all end the automatic work
  instead: the next message you send carries the goal again.
- The agent marks the goal **complete** only when the whole objective is
  verified, or **blocked** when the same blocker has held for three turns. It
  still replies to you when it does.
- After ten automatic turns HUI pauses the goal and says so. Resume it to allow
  another ten.
- Goals run where the session runs. A session on a remote worker keeps its own
  state, so goals are not offered there.

## Giving an agent a secret

When an agent needs an API key, a token, a password or a one-time login code,
it asks for it with a **Secret** card at the end of the transcript instead of
asking you to paste it into the chat. The card names the secret and says why the agent
needs it; type or paste the value into the masked field and press **Submit**,
or **Cancel** to refuse. The session shows *Waiting* until you answer, and the
request expires after 15 minutes.

- The value never appears in the conversation, the agent's history or HUI's
  stores. The agent only receives the path of a private temporary file that
  holds it, uses it in its next command and deletes it; HUI deletes it after
  10 minutes in any case, or when it stops (after a crash, when it starts
  again).
- Stopping the agent, or restarting HUI, cancels a request you have not
  answered.
- For a session on a remote worker you answer in the same card; the file is
  written on the worker, where the agent's commands run.

## After an upgrade: `hui doctor`

`hui doctor` reports state that an upgraded HUI needs changed, and
`hui doctor --fix` changes it. The report only reads, so it is safe while the
gateway runs. It exits 0 when nothing is left for `--fix` or for you to do, and 1 otherwise;
`--json` prints the same report for scripts.

```sh
hui doctor
hui gateway stop   # or stop the systemd unit, and any development gateway
hui doctor --fix
hui gateway start
```

`--fix` refuses while a gateway runs: it reads the gateway's state, and the
Durable session store stays locked by any gateway that has it open. It holds the
lifecycle lock, so no gateway starts meanwhile. Run it with the gateway's
environment (`XDG_CONFIG_HOME`, `HUI_DURABLE_DIR`, `PI_CODING_AGENT_DIR`) so it
finds the same state.

### PI sessions

New sessions run on Pi Durable. `hui doctor` lists the sessions still on PI's
SDK worker, and `--fix` moves each one into a new Durable conversation:

- The active branch moves in order: its messages, tool calls and results, each
  compaction summary in place, and the context PI would send next. The session
  continues on its model and thinking level, and its spend moves with it, so
  usage totals do not change.
- PI's transcript is only read, and stays where it was, unchanged. Entries on
  abandoned branches, left by a rewind, remain only there.
- The session registry is copied to `$XDG_CONFIG_HOME/hui/backups/` before its
  first change. Restoring that copy, with the gateway stopped, puts the sessions
  back on PI without anything said on Durable since.
- A session with an interrupted run stays on PI: start the gateway so the run
  finishes, or stop it, then run `--fix` again. A session whose PI file is
  missing stays as it is.
- Running `--fix` again is safe: a session copied before from an unchanged file
  reuses that copy.

### Triggers

HUI's triggers are all listeners' now ([Triggers](#triggers)). `hui doctor`
lists the triggers of the kinds HUI no longer has (GitHub, Sessions, Webhook and
Slack), which no longer run, and the files those kinds left: the GitHub and
Slack poll positions and HUI's own Slack connection, `slack.json`, whose token
nothing reads any more. `--fix` deletes them, the triggers' runs included, and
keeps no copy; listener triggers and everything else stay. Deleting
`slack.json` doesn't revoke its token: remove HUI's app from your Slack
workspace if nothing else uses it. If `bot-triggers.json` itself can't be read,
`hui doctor` says so and leaves it as it is (fix or move it), and still deletes
the other files.

### Bot files

A bot's persona used to be one SOUL.md, with what it knew under *What you already
know*. It now has SOUL.md (who it is), USER.md (what it knows about you), MEMORY.md
(what it keeps) and an optional BOOTSTRAP.md. `hui doctor` lists every bot whose
SOUL.md still holds a memory section; `--fix` moves that section into MEMORY.md and
keeps the rest as its persona (a soul that was only memories goes, so the bot has
its first conversation again). It also lists each bot with an older single-file soul,
because the rest needs judgement: a preference is not a rule. Until each listed bot
is split, the check fails and `hui doctor` exits with status 1. A bot counts as split
once `hui bot split` has asked it, even one you split by hand before: its files can't
show it, since `--fix` writes MEMORY.md itself. A bot created now is split from the
start, and so is one without a SOUL.md once the gateway starts, since its first soul
follows the three files. An archived bot is never asked to split.

```sh
hui gateway start
hui bot split ada
```

`hui bot split` sends the bot a message naming the three files and what belongs in
each; the bot moves what it knows with `update_user` and `update_memory`, rewrites
its soul with `write_soul`, and lists what it moved. It changes nothing else, and it
never invents a preference. Once its message is accepted, HUI marks the bot split in
`bots.json`, so doctor stops listing it; with `--wait`, a turn that fails or runs out
of time leaves it unmarked, so run the command again. A bot on a worker keeps its
home there, and doctor cannot read a worker's files offline: it lists the bot until
you run the same command once the worker is connected.

### Chief of Staff folders

A group's Chief of Staff used to work in its group's project directory. It now works
in its own bot folder (`bots/<bot id>`), and the group's directory is where the
sessions it starts run. `hui doctor` lists each chief whose chat still works
elsewhere, naming both directories; `--fix` moves the chat's conversation, its session
record and its bot record there, as Settings → Workspace does, and copies both
registries to `$XDG_CONFIG_HOME/hui/backups/` before its first change. The bot's
home, the pack, the group and its project stay as they are. A chief with an
interrupted run waits until you start the gateway and let that run finish or stop
it; a chief whose chat lives on a worker is left to that machine, because doctor
does not read a worker's home offline.

### OptChat documents

A bot's chat keeps its OptChat memory across a rewind, which is what made
OptChat's `hui.optchat` document `fork: "current"`
([A document an older HUI wrote](optchat.md#a-document-an-older-hui-wrote)); an
older HUI wrote it `fork: "initial"`, and Durable refuses a document whatever
wrote it did not define that way. A chat whose document is still the older one
said *The runtime could not start* after the update. A gateway adopts the document
when it opens the chat, so the chat starts; `hui doctor` lists the conversations
it has not opened yet, and `--fix` adopts each one while the gateway is stopped.
Only the document's record is rewritten: the chat, the bot and OptChat's memory
files stay as they are, and a bot's settings or its deletion adopt it too.

### Datadog sessions

HUI lets pup keep its Datadog sessions as files in its own directory
(`~/.config/hui/pup`), not in the system keychain, because a worker can only be
given a session as a file ([Datadog link previews](#datadog-link-previews)). A
session signed in before that change stays in the keychain, which HUI does not
read, so every org shows *Sign in needed*. `hui doctor` lists each org with no
session in its own directory, and signing in again in Settings → Integrations →
Datadog fixes it. There is no `--fix` for it, since the sign-in runs in a
browser. Until each org is signed in again, the check fails and `hui doctor`
exits with status 1.

### Kanban

HUI no longer has a Kanban board, so nothing reads the backlog file it kept or the
development stage it stored on a session. `hui doctor` lists a
`~/.config/hui/backlog.json` left behind, with how many local tasks it holds, and
every session record that still carries a stage field (`stage`, `stageSource` or
`stagePullRequests`), naming the first two sessions. `--fix` deletes the file and
rewrites `sessions.json` without those fields, keeping every other field as it
was; it keeps no copy, because there is no backlog to restore the tasks into, and
the board's grouping of Jira work items goes with the file. Jira itself is
untouched: the connection, the work items a session created or linked, and their
cards all stay. A `backlog.json` that can't be read may still hold tasks and notes
of your own, so the check reports it and leaves it for you to inspect and remove;
until then it exits 1.

### Appearance in `settings.json`

Appearance belongs to the device that shows it, so
`settings.json` should not hold a theme, color mode, accent, typeface, text size
or chat preference. One an older HUI wrote still does: `hui doctor` lists each of
those keys and exits 1, and `--fix` rewrites the file without them, keeping every
setting the gateway still owns. The look alone — theme, color mode, accent, the
two typefaces, the terminal font and the text size — is first written to
`~/.config/hui/desktop-appearance.json` for HUI's desktop app, which applies it
to a device that never stored an appearance of its own and then marks it
consumed; the chat preferences stay behind, since they are habits rather than how
a screen looks. Nothing is written when the look is only HUI's defaults. The
seed is written on the gateway's machine, so a desktop app running on another
machine needs that file carried over by hand.

### HUI desktop app

An installed app runs the release it was installed from. `hui update` reinstalls
it, so it stops running an older window shell that refuses the gateway's
notifications. `hui doctor` lists one that an earlier update left behind, and
`--fix` reinstalls it from the release HUI runs. Quit and reopen HUI afterwards:
the window that was open keeps the app it started with.
