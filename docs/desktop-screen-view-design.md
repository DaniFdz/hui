# Desktop screen view: read-only capture in a Work pane

Designed, not built: nothing in this note exists yet. Checked against `main` at `9eebc764`
on 2026-12-03.

Part of [the Bot HQ parity notes](bot-hq-parity-notes.md).

## What the operator asked and why

The operator wants to see their own desktop inside HUI, in a Work-pane view, so
they can watch what is happening on the machine while an agent works on it, and
so an agent can see native apps no browser tab reaches. Read-only first: looking,
not clicking. They asked for capture on the gateway (macOS `screencapture` or
ScreenCaptureKit through the Electron shell where available, Linux `grim` or
`ffmpeg x11grab`, Windows `ffmpeg gdigrab`), streamed over the same ticket and
WebSocket pattern the browser pane uses. Four things had to be covered honestly:
capture only while someone watches with no persisted frames, the macOS Screen
Recording permission, what works in the plain web app versus only in the desktop
shell, and that a per-bot Linux desktop is a product bet rather than a refactor.
Input injection is explicitly a separate, opt-in step.

## Current state in HUI

**No capture exists.** `grep -rn 'screencapture|x11grab|gdigrab|ScreenCaptureKit'
src server cli desktop` and `grep -rn getDisplayMedia src server` both return
nothing. There is no route, no module and no view.

**The desktop shell is a window, not a capture agent.** `desktop/` is an Electron
shell: `main.cjs` (488 lines), `preload.cjs` (24), `policy.cjs` (148),
`launch.mjs`, `install.mjs`, `icon.mjs`.

- `desktop/main.cjs:20` requires `app, BrowserWindow, dialog, ipcMain, Menu,
  nativeTheme, session, shell, Notification`. `desktopCapturer` and
  `systemPreferences` are **not** among them.
- `desktop/main.cjs:1-5` says what it does: it starts or reuses the gateway
  through the installed CLI, shows one sandboxed window on this device's
  gateways, and hands other links to the system browser. Closing the window never
  stops the gateway.
- `desktop/preload.cjs` is the page's only way to talk to the shell, with five
  channels: `reportThemeMode`, `reportGateways`, `openGateway`, `appearanceSeed`
  and `markAppearanceSeedConsumed`. The page keeps its sandbox, its context
  isolation and no Node.
- `desktop/policy.cjs:1-4` keeps the URL decisions pure: which links stay in the
  window, which open externally, which addresses may be a gateway.

Found while checking: `docs/api.md:114-117` says "a sandboxed preload exposes
only `huiDesktop.reportThemeMode(mode)`, `huiDesktop.appearanceSeed()` and
`huiDesktop.markAppearanceSeedConsumed()`", while `desktop/preload.cjs` exposes
five channels including `reportGateways` and `openGateway` (the gateway switch,
`SPEC.md:852`). The document is behind the code.

**What the pattern to copy already looks like.** The managed browser is the
closest thing: a ticket minted by a guarded POST (`POST
/__hui/sessions/:id/browser/connect`, `server/api/browser.ts`), a single-use
ticket that expires after 15 seconds (`server/browser/transport.ts:21`, `:27`),
an upgrade that also enforces same-origin and the allowed Host
(`server/terminals/transport.ts`, `validTerminalOrigin`), binary frames with a
`u32` header length and a JSON header (`encodeBrowserFrame`,
`server/browser/transport.ts:161-168`), a slow client that skips to the newest
frame (`:23-25`), and a viewer set that starts frames when the first view watches
and stops when the last goes away (`server/browser/manager.ts`, the viewer
notifications at `:1796-1804`).

**The Work pane already knows how to hold a streaming view.** `WorkViewKind`
(`src/lib/work-pane.ts:43`) carries `kind`, `label`, `icon`, `shortcut`,
`unavailable`, `create(sessionId)` and `key(ref)`; the browser kind is a model
to copy (`src/views/work/browser.ts:22`) and is registered at
`src/controllers/work-layout-controller.ts:137`.

**Where a screen tool would register.** Agent tools are dispatched on the
gateway at `server/services.ts:960-964` (the `browser` action, beside
`terminal`, `watcher` and the rest), reached from the PI tool bridge
(`server/agent-tools/bridge.ts:43`).

**Where the browser runs when a session is on a worker.** On the worker host, not
the gateway (`server/worker/gateway-tools.ts:1-8`, `HOST_BROWSER_FEATURE` at
`:17`). That single fact decides most of this note's worker section.

## Proposed design

**Ownership.** Capture belongs to the gateway, because the browser cannot capture
a desktop (map R1: no filesystem, no child process in `src/`) and because the
view has to reach the page through `/__hui/` like everything else. New modules:

| Layer | Module | Owns |
| --- | --- | --- |
| Contract | `server/api/screen.ts` | `ScreenStatus`, `ScreenControl`, `ScreenViewState`, `ScreenViewConnection` and the route schemas |
| Route | `server/routes/screen.ts` | Status, start/stop, the ticket mint, the guards |
| Capture | `server/screen/capture.ts` | Choosing a backend, one frame at a time, bounding the output |
| Backends | `server/screen/backends.ts` | `screencapture` (macOS), `grim` (Wayland), `ffmpeg -f x11grab` (X11), `ffmpeg -f gdigrab` (Windows) |
| Viewers | `server/screen/manager.ts` | Who is watching, the capture loop's lifetime, dedupe, the frame cap |
| Socket | `server/screen/transport.ts` | Ticket, upgrade guards, binary frames, skip-to-newest |
| Client | `src/api/screen.ts` | The only `fetch` and `WebSocket` (map R5) |
| Rules | `src/lib/screen.ts` | Pure rules: which status line to show, the permission sentence, whether Start is offered |
| Component | `src/components/screen-pane.ts` | The Work view: fit the frame, stop streaming while hidden |
| View kind | `src/views/work/screen.ts` | Kind, label, icon, availability |
| Tool | `server/agent-tools/screen.ts` | The `screen` tool's parameters and result |

`server/screen/` is a new source directory, so `docs/map.md` gains its row in the
same slice.

**Routes.**

- `GET /__hui/screen` answers `ScreenStatus`: `{ available, backend?, permission,
  reason?, display?: { width, height }, maxWidth, intervalMs }`. `backend` is
  `"screencapture" | "grim" | "x11grab" | "gdigrab"`, `permission` is
  `"granted" | "denied" | "unknown"` only where the platform can report it
  (macOS), `reason` is the sentence to show when nothing can capture.
- `POST /__hui/screen` takes `ScreenControl` `{ action: "start" | "stop" }`, like
  `POST /__hui/browser`. Stopping is idempotent.
- `POST /__hui/screen/connect` answers `ScreenViewConnection`
  `{ url: "/__hui/screen-stream?ticket=…" }`.
- `WS /__hui/screen-stream` sends `ScreenViewState`
  `{ type: "state", capturing, backend?, permission, display?, intervalMs, viewers }`
  when it changes, then binary frames in the browser's own layout: a big-endian
  `u32` header length, a JSON header `{ width, height, seq, at }` and the JPEG
  bytes. No client control messages: the view is read-only, and the socket dies
  with the tab.

There is no `:id` in these paths, deliberately: a screen has no conversation.

**Capture, bounded.** One frame at a time, never two children. macOS runs
`screencapture -x -t jpg` into a `mkdtemp` file, reads it and unlinks it in a
`finally`; Linux and Windows read JPEG bytes from `ffmpeg`'s stdout, or
`grim -t jpeg -`. `execFile`, never a shell, with a timeout and a bounded
`maxBuffer`, the pattern at `server/vscode/providers.ts:57`. A backend that fails
is reported once and the loop backs off instead of spinning. Frames are downscaled
to at most 1280 px wide before encoding and sent only when a hash of the bytes
changed, with a floor of 250 ms and a ceiling of 4 frames a second, so a screen
that is not changing costs nothing. The transport skips to the newest frame for a
slow client, as the browser stream does, so a phone on a bad link loses frames,
never time. Nothing is persisted: frames live in one in-memory slot per view, no
temp file survives a frame, and no frame, hash or path enters a session, a log or
a transcript. The loop starts on the first viewer and stops on the last, on
gateway shutdown, or on `POST /__hui/screen` with `{"action":"stop"}`.

**The view.** A `Screen` Work view beside `Browser`, one per conversation, with
the same toolbar shape: a status line, the frame fitted without upscaling, and a
Start or Stop control. It streams only while visible, the same rule the browser
pane follows (`src/components/browser-pane.ts:46-49`). Since the capture is
device-wide, every open Screen view shows the same screen; one capture loop
serves all of them.
**The `screen` tool.** `screen` with `{ }` (a still) or
`{ waitMs }` to wait for a change, answering a JPEG the model can see plus
`{ width, height, capturedAt, backend }`. Offered only while `Settings →
Tools → Screen` is on, default off, which is the rule the managed browser
already follows for `browser.enabled`. A tool call is a viewer: it starts the
loop and stops it when the call ends.

**Permissions and platforms, honestly.**

- macOS needs Screen Recording for the process that captures. The first attempt
  makes macOS prompt, and the prompt is attributed to the application responsible
  for that process: the terminal that launched the gateway, or the HUI desktop
  app when it started the gateway as its child `(assumption)`. Until it is
  granted, `screencapture` yields the desktop picture with no window contents
  rather than an error `(assumption)`, so the gateway must detect that case and
  the status route must say "Allow Screen Recording for HUI in System Settings →
  Privacy & Security, then restart the gateway." The gateway cannot grant it.
- Linux: `grim` on Wayland (the compositor asks), `ffmpeg -f x11grab` on X11
  (no prompt, the X server decides). A headless gateway has no display, so the
  status route answers `available: false` with that reason.
- Windows: `ffmpeg -f gdigrab`, no prompt for the interactive session. A service
  session may capture nothing.
- **Plain web app versus desktop shell.** Capture is gateway-side, so the plain
  web app works exactly as well as the desktop shell does, and on a phone too.
  The shell adds nothing to slice 1: it would need a new IPC channel to hand
  captured bytes to the gateway, and the shell is not always running.
  ScreenCaptureKit through the shell is therefore a later slice, and it is the
  only way to avoid spawning a process per frame on macOS.

**Failure and reconnect.** A disconnected socket reconnects through a new ticket,
the same way the browser pane does; the pane keeps its last frame with a
"Disconnected" status and offers Reconnect. If the backend dies, the loop backs
off to one attempt every few seconds and the status says why. Nothing retries
forever without telling the operator.

**What is deliberately not here.** Input injection: clicking or typing on the
captured screen. It is a different risk class, because it moves the operator's
real pointer on their real desktop, and it needs its own opt-in, its own note and
its own hazards: macOS Accessibility (`AXIsProcessTrusted`), Linux `xdotool` on
X11 and `ydotool` with `uinput` on Wayland (a daemon, usually root), and Windows
`SendInput`. Nothing in this note adds it, and the SPEC decision below says so,
so a later reader cannot smuggle it in under "screen view".

**A per-bot Linux desktop is not this.** Running Xvfb plus x11vnc or noVNC per
bot would give each bot a private desktop to drive. That is a product bet, not a
view: it changes what a bot is (a machine with a display), it needs image
lifecycle, ports, a VNC client in the pane and a supervisor, and it reworks the
worker bootstrap schedule. It is out of scope and must not be smuggled into this
workstream.

## SPEC decision proposal

Proposed for `SPEC.md`, under `## Decisions`. When the view ships, a
`## Screen view` section carries the detail beside `## Managed browser`, the way
that section sits beside its own decisions. Not applied.

```markdown
### Screen capture belongs to the gateway host, and it never persists (2026-12-03)

HUI can show the machine that runs the gateway: what the operator sees there, and
what an agent working on that machine cannot otherwise see. Capture is the
gateway's, because the browser may not spawn a process and a page cannot capture a
desktop. The view is read-only.

- **The gateway's screen, not the operator's.** The capability sits beside the
  managed browser: the machine that runs a session's tools runs its screen, and a
  session whose tools run elsewhere shows nothing rather than a screen from the
  wrong machine. A worker host streams its own screen only once a relay carries
  frames, which is a separate decision.
- **Capture only while someone watches.** The first viewer starts a loop and the
  last one stops it. Frames live in memory, are never written to a file that
  survives a frame, and never enter a conversation, a log or a transcript.
- **A tool the operator turns on.** The agent's `screen` tool reads a still and
  is offered only while Settings → Tools → Screen is on, off by default.
- **Read-only means read-only.** No pointer, no keys, no clicking the desktop.
  Input injection is a separate opt-in with its own permission model (macOS
  Accessibility, `xdotool` or `ydotool` on Linux, `SendInput` on Windows) and
  needs its own decision.
- **No approval surface.** Viewing is inside the existing Full Access contract.
  The only prompts are the operating system's own: Screen Recording on macOS, the
  compositor's on Wayland.
```

## docs/api.md delta proposal

Four headings under `## Routes`. Not applied.

```markdown
### `GET /__hui/screen`

`ScreenStatus` `{ available, backend?, permission, reason?, display?, maxWidth,
intervalMs }`: whether this gateway can capture its own screen and with which
backend (`screencapture`, `grim`, `x11grab` or `gdigrab`), the platform's
permission where it can be read (`granted`, `denied` or `unknown`; macOS only),
the sentence to show when it cannot capture (`reason`), the captured display's
size, the width frames are scaled to, and the shortest interval between them.
Nothing is started by reading it.

### `POST /__hui/screen`

`ScreenControl` `{ action: "start" | "stop" }` → `ScreenStatus`. `start` starts
the capture loop if a viewer is connected and is a no-op otherwise; `stop` ends it
for every viewer and is idempotent. An unavailable backend is 409 with the same
`reason` the status route gives.

### `POST /__hui/screen/connect`

`ScreenViewConnection` `{ url: "/__hui/screen-stream?ticket=…" }`: a single-use
ticket that expires after 15 seconds, bound to no conversation, because a screen
belongs to the device.

### `WS /__hui/screen-stream`

The upgrade checks same-origin and the allowed Host, like terminal and browser
streams. The server sends only `ScreenViewState`
`{ type: "state", capturing, backend?, permission, display?, intervalMs, viewers }`,
on connect and whenever it changes, then binary frames: a big-endian `u32`
header length, a JSON header `{ width, height, seq, at }` and the JPEG bytes. A
frame is sent only when the screen changed, at most every `intervalMs` (250 ms)
and at most four times a second, scaled to at most `maxWidth` (1280 px). A slow
client skips frames and then receives the newest. The client sends nothing; a
read-only view has no control messages. Frames are never stored.
```

**JSON-Schema consequence: yes.** Four new named payloads and a new area name
`screen`, so `npm run api:schema` rewrites `docs/api.schema.json` and
generates `src/api/schema/screen.ts`. Slice 1 owns that regeneration.

**One prose fix in the same document, needed either way:** §`Desktop shell
boundary` (lines 114-117) lists three preload channels while `desktop/preload.cjs`
exposes five. Correcting that sentence belongs in whichever slice next touches
the shell, or in a one-line docs fix on its own.

## Worker parity

Where the data lives: on the machine that captures. A local session's screen is
the gateway host's. A worker session runs its tools on that worker
(`server/worker/gateway-tools.ts:1-8`), which is why the managed browser runs
there, and a screen view must follow the same rule.

Honest gap, and it is the whole of slice 1's limits: **no frame crosses a worker
connection today**. `server/workers.ts:508-518` carries session events and exits
and nothing else. So a conversation running on a worker gets
`available: false, reason: "The screen view shows the gateway's machine; this
conversation runs on <worker>."` and the `screen` tool is refused there with the
same sentence. The alternative, silently showing the gateway's screen to a
session whose commands run elsewhere, would be a lie with a screenshot attached.

Closing that gap needs a new frame and control op on the worker protocol, the
same work the browser live view needs for its own worker case
([browser-takeover-design.md](browser-takeover-design.md), worker parity). Both
should be one later note, not two.

## Permissions, privacy and Full Access

- What is read: the pixels of the gateway host's display, only while a viewer or
  a tool call is open.
- What is stored: nothing. No frame file survives a frame; no history, no replay,
  no cache.
- What is streamed: JPEG frames to the operator's own view over the same origin,
  and one JPEG per `screen` tool result to the model that asked for it. That
  second path is the one to state plainly: a still can end up in a conversation,
  because that is what a tool result is. The Settings copy says so.
- Prompts the operator sees: macOS Screen Recording, a Wayland compositor's own
  prompt, and nothing else.
- Approval surfaces: **none.** No consent gate per frame, no confirmation per
  tool call, no Agents or Approvals surface. The opt-in is a Settings toggle that
  the operator set once, which is a preference, not an approval.
- **Input injection is not in this note.** If it is ever built it is a separate
  opt-in setting, off by default, with its own SPEC decision naming the
  Accessibility, `xdotool`/`ydotool` and `SendInput` hazards. Its absence is
  stated in the SPEC decision so it cannot be added quietly as a "screen" feature.

## Test plan

- **Unit, at the owning boundary**
  - `server/screen/backends.test.ts`: the right argv per platform, no shell, a
    timeout, a `maxBuffer` cap, and a missing binary reported as
    `available: false` with a reason rather than a crash.
  - `server/screen/manager.test.ts`: the loop starts on the first viewer and stops
    on the last, an unchanged frame is not sent, the interval floor is respected,
    and a failing backend backs off instead of spinning.
  - `server/screen/transport.test.ts`: a single-use ticket, an expired ticket
    refused, a foreign `Origin` refused, and skip-to-newest for a slow client.
  - `server/routes/screen.test.ts`: status shape, `start` and `stop`
    idempotence, 409 with the reason when nothing can capture, and the `x-hui`
    guard.
  - `src/lib/screen.test.ts`: the status and permission sentences, and when Start
    is offered.
- **Catalogue**: `WORK-086`, "Watch the gateway's screen in a Work view"
  (work.ts ends at `WORK-085`), `web: "required"`, `phone: "required"` (a phone
  can view a screen), excluded on neither. The `screen` tool gets `AGENT-079`.
  No entry is added by this pull request.
- **Shared test**: `e2e/tests/work/screen-view.e2e.ts`, tagged `WORK-086`, run
  against a fixture capture backend that emits a generated frame, because no CI
  machine has a screen. The fixture replaces only the executable, never the
  route, the transport or the pane, so the test still proves the real path from
  the view to a JPEG.
- **Real Browser-tool E2E**: open the Screen view in the running app on a machine
  with a display, confirm frames arrive and stop when the view closes, watch the
  macOS permission sentence on a machine without the grant, and take a `screen`
  tool still from a fixture session. Desktop and phone screenshots on the pull
  request.
- **Performance**: it streams, so all four checks apply. No growth with session
  length (one frame slot per view, replaced, never appended). A frame cap (4 a
  second, 250 ms floor, 1280 px). At most one redraw per animation frame in the
  pane, which draws the newest frame and drops the rest. A slow-link measurement
  in `e2e/remote-loading.browser.md`, because open JPEG frames are the heaviest
  thing HUI would ever send and the numbers decide the cap, not this note.

## Slices

1. **Contract and gateway capture.** `server/api/screen.ts`,
   `server/routes/screen.ts`, `server/screen/`, the schema regeneration, the SPEC
   decision and the `docs/api.md` rows, and the server tests. Shippable: the
   status route answers and a capture backend is proven by test. Depends on
   nothing.
2. **The view.** `src/api/screen.ts`, `src/lib/screen.ts`,
   `src/components/screen-pane.ts`, `src/views/work/screen.ts`, its registration
   and shortcut, `WORK-086`, the shared test with the fixture backend, and the
   screenshots. Depends on 1.
3. **The `screen` tool.** `server/agent-tools/screen.ts`, the dispatch at
   `server/services.ts:960`, the Settings → Tools → Screen toggle, `AGENT-079`,
   and the still-versus-wait behaviour. Depends on 1; independent of 2.
4. **macOS through the shell, and the docs fix.** A `hui:screen-permission` IPC
   channel, the ScreenCaptureKit path where the app is running, and the
   `docs/api.md` §`Desktop shell boundary` correction. Depends on 2 being in use;
   may be dropped without loss.

Deliberately out of scope: input injection, a per-bot Linux desktop (Xvfb plus
x11vnc or noVNC), screen recording to a file, audio capture from the desktop, a
multi-display picker beyond one display, and any relay that would show a worker's
screen through this gateway.

## Open decisions

Only these are the operator's to make.

1. **Which machine's screen.** The gateway host's only, accepting that a worker
   session sees nothing? *Recommendation: yes for the first slice; a relay is a
   later note, and showing the wrong machine's screen would be worse than an
   absence.*
2. **Device-wide or per conversation.** One stream shared by every Screen view, or
   one per conversation? *Recommendation: device-wide, because a screen has no
   owner and two loops would double the cost for the same picture.*
3. **The agent's `screen` tool.** Off by default behind a Settings toggle, or on
   with the rest of Full Access? *Recommendation: off by default, following
   `browser.enabled`, because a tool that can photograph a desktop deserves one
   deliberate switch.*
4. **A still in a transcript.** May a `screen` tool result's image stay in the
   conversation it was taken in? *Recommendation: yes, like any presented image,
   with the Settings copy saying so, rather than inventing an ephemeral image
   type for one tool.*
5. **Input injection.** Never, or as a later opt-in note? *Recommendation: not in
   this plan; if wanted, one note that starts from the three permission models
   and the fact that the agent would be moving the operator's own pointer.*
6. **A per-bot Linux desktop.** A direction worth exploring, or out? *Recommendation:
   out. It is a different product (a machine per bot, not a view), and it would
   rework the worker bootstrap rather than reuse it.*
