# Bot HQ parity: four design notes

Designed, not built: nothing here exists yet, and no code is promised by opening this
document. Every claim was checked against `main` at `9eebc764` on 2026-12-03
(`git log --oneline -1 origin/main`).

The four notes are
[dictation](dictation-design.md),
[browser takeover](browser-takeover-design.md),
[desktop screen view](desktop-screen-view-design.md) and
[live voice](live-voice-design.md). Each one proposes a `SPEC.md` decision and a
`docs/api.md` delta as quoted text inside the note. Neither is applied here.

They are design notes rather than a run plan, on purpose: a plan document is
never committed (`AGENTS.md`, "Repository state rules and what enforces them",
checked by `scripts/repository-docs.test.mjs`). What they carry is a contract
awaiting approval, not a ledger of work in flight.

## What the operator asked

The operator compared HUI with [Bot HQ](https://github.com/nickvasilescu/bot-hq)
and named four things HUI should pick up: a microphone in the composer that
dictates a prompt, taking over the agent's browser, seeing the operator's own
desktop inside HUI, and an ambient live-voice mode beside the text composer.
The wanted shape of each is in its note. This document sequences them, states
the rules they all obey, and lists what only the operator can decide.

## A correction these notes record

The comparison was written against a stale checkout (`e793aecc`, 1548 commits
behind `main`). Two premises did not survive contact with `9eebc764`:

| Premise from the comparison | What `9eebc764` actually holds |
| --- | --- |
| The browser pane is view-only; the only client message is `select`. | Takeover, hand back, pointer, wheel, key, paste and copy all ship. `BrowserViewControl` in `server/api/browser.ts` carries `takeover`, `pointer`, `wheel`, `key`, `insert`, `copy` and `continue`; `server/browser/transport.ts:7-11` says so in its header, `server/browser/manager.ts:899` hands the tab over, and `docs/api.md` §`WS /__hui/browser-stream` (line 5290) documents the whole contract. |
| Nothing exists for a composer microphone. | Still true. `getUserMedia` appears only in `src/lib/voice/live-call-platform.ts:52`, inside calls. |

So [the browser note](browser-takeover-design.md) is not a build note. It is a
short list of what is provably still missing, and it may end with no work at
all. The other three notes stand.

One reason the comparison drifted is that the pane's own documentation drifted
with it: `src/views/work/browser.ts:3` still says the view "is view-only: the
agent drives the browser". That comment is wrong today and is one of the things
the takeover note would fix.

## The four notes

| Note | Thesis in one line | Today | Slices |
| --- | --- | --- | --- |
| [Dictation](dictation-design.md) | A microphone in the composer records, the gateway transcribes through a provider it already holds, and the text lands at the caret. | Nothing. No `MediaRecorder`, no transcription route. | 4 |
| [Browser takeover](browser-takeover-design.md) | Takeover already ships; what remains is a phone's way to scroll the page, a faster frame while the operator drives, and an IME guard. | Shipped and documented, with three measurable gaps. | 3 |
| [Desktop screen view](desktop-screen-view-design.md) | Read-only capture of the gateway host's screen, streamed into a Work-pane view over the browser pane's own ticket and socket pattern. | No capture of any kind anywhere: `screencapture`, `x11grab`, `gdigrab`, `ScreenCaptureKit` and `getDisplayMedia` are all absent. | 4 |
| [Live voice](live-voice-design.md) | Start a live session from the composer's mic, keep a compact strip with the bot's face and captions, mix typing with talking. | Calls exist and are full-duplex; they are bot-only, one at a time, behind a ChatGPT login, and reachable only from a bot's chat. | 3 |

## Sequencing and why

1. **Dictation.** The operator's first ask, the smallest new boundary (one
   route, one controller, one recorder), and nothing else depends on it except
   the live-voice note's fallback path. It also proves the gateway can hold and
   forward an audio body before any streaming work starts.
2. **Browser takeover remainder.** Three small, independent fixes with no new
   route and no new module. It does not gate anything, so it can ship in
   parallel; it is listed second because it is the cheapest and it closes a
   documented contradiction.
3. **Live voice.** Reuses the composer gesture and the transcription path from
   step 1, and the call machinery that already exists. It is the note with the
   most product surface and the most operator decisions, so it wants a settled
   composer first.
4. **Desktop screen view.** Last on purpose. It is the only one that adds a new
   capture boundary to the gateway, a new permission, a new Work-pane view kind
   and a new agent tool, and it is the one whose value depends on where the
   gateway runs. Doing it after the other three keeps the risky boundary
   isolated and gives the worker question time to settle.

## What each note lands

- **Dictation**: `POST /__hui/transcriptions`, a gateway transcription service
  over an already configured OpenAI-compatible provider, an optional local
  `whisper.cpp` binary, a composer microphone with hold-to-talk, and the
  dictated text inserted through the editor's existing `replaceRange`.
- **Browser takeover**: a touch gesture that scrolls the agent's page while the
  operator drives it on a phone, a tighter frame interval during a handoff plus
  one fresh frame after each input, an IME composition guard, and the two stale
  comments corrected.
- **Desktop screen view**: `GET /__hui/screen`, `POST /__hui/screen`,
  `POST /__hui/screen/connect`, `WS /__hui/screen-stream`, a gateway capture
  service with per-platform backends, a `Screen` Work view, and an agent
  `screen` tool. Input injection is explicitly not in it.
- **Live voice**: an ambient live session started from the composer, a compact
  strip that survives navigation, typed messages entering a live session, and
  hands-free barge-in. A ChatGPT-login-free path is priced, not promised.

## Rules all four notes obey

These are HUI's existing rules, not new ones. A slice that breaks one is
wrong regardless of what the note says.

- **Ownership.** The browser never reads the filesystem or spawns a process
  (`docs/map.md`, R1). Every new capability crosses a typed `/__hui/` route owned
  by `server/`. Live voice keeps its media in the browser (R5: only `src/api/`
  calls `fetch`, opens a `WebSocket` or an `EventSource`).
- **`/__hui/` only.** No new port, no second server, no shared code between
  `src/` and `server/` (R12, `scripts/boundaries.test.mjs`). A route without a
  schema and a `docs/api.md` heading fails the coverage check.
- **A new source directory is named in `docs/map.md`**, and every new module
  opens with a header comment saying what it owns
  (`scripts/module-headers.test.mjs` checks both).
- **Full Access, no new approval surface.** None of the four notes adds an
  approval, a consent gate or an Agents surface. Dictation is one browser
  permission prompt. Takeover is operator input. Screen view is read-only
  capture, with the permission prompts the operating system owns. Input
  injection, which is not in this plan, is a separate opt-in setting and is
  described as such in its note.
- **A stream costs nothing when nobody watches.** Capture starts on the first
  viewer and stops with the last, frames are never persisted, and no frame ever
  enters a transcript. Screen frames and browser frames draw through the same
  bounded, skip-to-newest transport.
- **The performance rules in `AGENTS.md` apply to anything that streams**:
  no growth with session length, a frame cap, at most one redraw per animation
  frame, and a slow-link measurement in `e2e/remote-loading.browser.md` when
  what opening or streaming a session sends changes.
- **No new npm dependency** in any of the four. Dictation composes browser
  `MediaRecorder` with Node's own `fetch`; screen capture uses an executable the
  machine already has; live voice reuses the WebRTC call that ships.
- **Worker honesty.** Where the pieces run is stated per note. The managed
  browser already runs on the machine that runs the session's tools
  (`server/worker/gateway-tools.ts:1-8`), and no frame of it crosses a worker
  connection today (`server/workers.ts:508-518` carries session events and
  exits). A note that pretends otherwise is wrong.

## How a note becomes code

Opening this pull request changes no behaviour. Each note is a proposal, and
the operator approves it first. After that, one slice per pull request, in the
order the note lists, each one shippable on its own:

1. The contract: the `SPEC.md` decision and the `docs/api.md` rows, verbatim as
   the note quotes them, with the JSON Schema regenerated
   (`npm run api:schema` rewrites `docs/api.schema.json` and the browser's
   payload types).
2. The owning unit, its boundary test at the module that owns the behaviour.
3. The catalogue entry and the shared test under `e2e/tests/`, run on the web
   and, where the note says so, on the phone.
4. The real Browser-tool E2E check through the running app, with screenshots on
   the pull request, as `.agents/skills/hui-visual-verification/SKILL.md`
   requires.

## Decisions only the operator can make

One line each. The notes carry their own full lists; gathered here are the
decisions that decide whether a workstream ships and how.

| # | Decision | Recommendation |
| --- | --- | --- |
| 1 | Dictation gesture: hold the microphone to talk, or tap to start and stop? | Hold to talk, with a latch for long dictation. |
| 2 | Dictation source: a connected OpenAI-compatible provider only, or also a local `whisper.cpp` when it is installed? | Both, provider first, local opt-in. |
| 3 | Do dictated partials matter, or is text at the end enough? | End of utterance only; a level meter is the feedback. |
| 4 | Phone scrolling while driving the agent's browser: two-finger drag, or a held mode? | Two-finger drag scrolls; one finger keeps selecting. |
| 5 | Does the browser pane's frame rate rise from about 10 fps to about 30 fps while the operator drives, on every link? | Yes, with the existing skip-to-newest fallback. |
| 6 | Does the screen view capture the gateway host's screen (and no other machine), accepting that a session on a worker sees nothing? | Yes for the first slice; relays are a later note. |
| 7 | Does a screen view belong to a conversation, or to the device (one view shared by every conversation)? | Device-wide, one stream, since the screen has no owner. |
| 8 | Does the `screen` tool let the agent see the operator's desktop without asking? | Yes under Full Access, behind a Settings toggle that is off by default, read-only, and only while a view or a tool call is open. |
| 9 | Is input injection into the desktop ever acceptable, and behind which setting? | Not in this plan; a separate opt-in note if wanted. |
| 10 | Is a per-bot Linux desktop (Xvfb plus x11vnc) a product direction? | No. It changes what a bot is; keep it out. |
| 11 | Does a live session attach to any conversation, or only to a bot's chat as calls do today? | A bot's chat in slice 1; other conversations only if slice 3 is wanted, because the identity layer is the costly part, not the audio. |
| 12 | Does starting a live session end a bot call already running? | Yes, one microphone means one session; say so before it starts. |
| 13 | Is a ChatGPT-login-free live path worth building? | Not now: it needs a speech-out half HUI does not have. |

## Proof gaps

- No code, schema, catalogue entry or table of contents is changed, so no test,
  check or screenshot proves anything here. `npm test`, `npm run typecheck` and
  the E2E suite were deliberately not run: this is a docs-only change and it
  cannot alter behaviour.
- The four notes were checked by reading `9eebc764`. Two claims that need a
  running app to settle are marked `(assumption)` where they appear: whether
  input that only scrolls a page produces a screencast frame, and whether IME
  composition leaks keystrokes into a driven page on Android.
- Bot HQ was not run while writing these notes. Each note describes the shape
  the operator asked for, not a feature-for-feature copy of that project.
