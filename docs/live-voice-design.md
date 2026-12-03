# Live voice: an ambient live mode beside the composer

Designed, not built: nothing in this note exists yet. Checked against `main` at `9eebc764`
on 2026-12-03.

Part of [the Bot HQ parity notes](bot-hq-parity-notes.md).

## What the operator asked and why

Calls already work. The operator wants them to stop being a room you enter: an
ambient live mode started from the composer's microphone, with the same button
doing two jobs (hold to dictate, tap to go live), a compact strip that keeps the
bot's face and live captions in sight while the operator keeps working, the
ability to mix typing and talking in one conversation, and hands-free barge-in.
They also asked for an honest note on what a live path without a ChatGPT login
would cost.

## Current state in HUI

**What exists.** One GPT-Live call at a time, over the operator's ChatGPT login:

- `src/controllers/voice-controller.ts:1-6` owns "the one call": a call outlives
  navigating away from its bot, and its bar stays in sight. `:8-24` are the type
  surface (`CallBot`, `ActiveCall`, `CallSession`).
- `src/lib/voice/live-call.ts:1-12` is the state machine and its own honest
  header: full-duplex speech over WebRTC, `connecting → listening ⇄ hearing ⇄
  speaking`, "GPT-Live hears while it speaks and handles interruptions itself:
  the call adds no barge-in of its own", every finished turn becomes a line of the
  bot's chat, and a delegated task becomes a real bot turn whose reply comes back
  on the speakable channel.
- `src/lib/voice/live-call-platform.ts:52` opens the microphone with echo
  cancellation, noise suppression and automatic gain, and carries the WebRTC
  connection and the data channel. `:405-428` is `LiveCallPlatform`, the injected
  seam that makes the call testable.
- `src/lib/voice/level.ts:1-6` turns an analyser's frames into the microphone and
  voice levels the bot's face moves with.
- Captions read `state.you` and `state.bot`; `captions` are bounded by
  `boundText` (`src/lib/voice/calls.ts`).
- The minimized bar already survives navigation and shows the bot's name, the
  status, the elapsed time, a pulse and the microphone and hang-up controls:
  `src/views/bot-voice.ts:114-123`.
- A finished call leaves one record, drawn as a card with the utility model's
  summary and the whole transcript: `src/views/chat-call.ts:1-7`.

**The routes** (`server/routes/calls.ts:5-15`): `GET /__hui/calls`,
`POST /__hui/bots/:id/calls`, `.../:callId/lines`, `.../delegations`,
`.../tasks/:task`, `.../heartbeat` and `DELETE .../:callId`. `:id` is a bot's id
or handle, so a call is bot-scoped by construction.

**The gate.** `CallsStatus.chatgpt.signedIn`
(`server/api/calls.ts:5-16`) decides whether Call is offered at all, and the
sentence when it is not is "Sign in to ChatGPT in Settings → Models → OpenAI →
ChatGPT account to call bots with GPT-Live."
(`server/bots/calls.ts:440`). A 401 during a call becomes "ChatGPT refused the
login. Sign in to ChatGPT again in Settings → Models." (`:262`). The model is
`gpt-live-1-codex` (`server/calls-format.ts:23`).

**What is missing.**

1. **No entry point from the composer.** A call is started from a bot's own Call
   control, not from the microphone the operator is already looking at.
2. **No ambient density.** The bar shows status and controls, not the newest
   caption line, so an operator working in the chat cannot read what is being
   said without opening the call.
3. **A live model cannot hear what the operator types.**
   `sessionAppends` (`src/lib/voice/live-call.ts:122-124`) sends a note on two
   channels, `speakable` and `commentary`; nothing sends the operator's typed
   text as a user turn. A message typed during a call becomes an ordinary bot
   turn in the chat, and the voice model never learns of it.
4. **A live mode exists only for bots.** The instructions, memory slice and
   identity are built from a bot's SOUL.md, OptChat view and handle
   (`buildCallInstructions`, `buildCallSession` in `server/bots/calls.ts`), so a
   coding conversation has no way into it.
5. **No speech output outside a call.** `speechSynthesis` and any TTS path are
   absent from `src/` and `server/`; the only voice the operator hears is the
   call's remote WebRTC stream.

## Proposed design

**The gesture.** One microphone in the composer: hold to dictate
([dictation-design.md](dictation-design.md)), tap to go live. A tap is a second
meaning only where a live session exists.

**Slice 1: the composer starts the call, and the bar becomes a strip.**

- In a bot's chat, tapping the microphone starts the call through the existing
  route, exactly as the bot's Call control does, and the view minimizes into the
  strip at once: the operator never has to enter the full call view to talk.
- In any other conversation, a tap says "Live voice is a bot's conversation for
  now." and does nothing else. Saying so is better than an entry point that
  fails later.
- The strip is the existing bar (`src/views/bot-voice.ts:114-123`) plus one line:
  the newest caption, from `state.bot` while it speaks and `state.you` while the
  operator does. One component, two densities, no new store.
- Hold still dictates, and the two gestures are exclusive by construction: while
  a call runs the composer's microphone is the call's, and dictation is refused
  with the sentence the dictation note already proposes.

**Slice 2: typing reaches the live model.**

- A new append helper beside `sessionAppends`
  (`src/lib/voice/live-call.ts:122-124`), sending the operator's typed text as a
  user turn on the call's data channel, so a mixed sentence ("look at the third
  one") has something to refer to.
- The operator's typed text also appears in the call's record, where the
  transcript already lives, so the record stays the truth of the conversation.
- Nothing crosses the gateway for this: the data channel is browser to ChatGPT.
  That is why slice 2 needs no route and no schema, and it is worth stating
  plainly rather than adding an API for symmetry.

**Slice 3: live voice for any conversation.** This is the expensive one and it
needs its own decision before code.

- `POST /__hui/sessions/:id/live` starts a live session for a conversation,
  alongside the existing bot routes, which stay for compatibility.
- The instructions come from the session's own context (its prompt, its recent
  transcript, its working directory) instead of a bot's SOUL.md and memory, and a
  delegation becomes an ordinary turn in that session through the same
  `prompt`/`queue` path the composer uses (`docs/api.md`, session actions).
- The platform's two bot-shaped capabilities, `delegate` and `waitTask`
  (`src/lib/voice/live-call-platform.ts:416-418`), gain a session-shaped
  implementation. The rest of the seam is already generic.
- One live session at a time in the app stays the rule
  (`src/controllers/voice-controller.ts:1-6`), and starting one ends a bot call
  with a sentence that says so, because there is one microphone.

**Barge-in is inherited, not built.** GPT-Live already hears while it speaks and
handles interruptions itself (`src/lib/voice/live-call.ts:3-10`). Ambient mode
does not add voice-activity detection or a cancellation protocol; it removes the
push-to-talk that a call view's microphone button implies by keeping the
microphone open and unmuted. That is the whole change.

**Failure and reconnect: nothing new.** A call that fails shows its own sentence
in the strip and can be retried; the record is written at the end, not during
(`server/routes/calls.ts:5-15`, `DELETE .../:callId`); a page that goes away
hangs up cleanly (`live-call.ts:774`).

## SPEC decision proposal

Proposed for `SPEC.md`, under `## Decisions`. Not applied.

```markdown
### One microphone: hold to dictate, tap to go live (2026-12-03)

A conversation has one microphone in its composer and it means two things. Holding
it dictates; tapping it starts a live session where one can start. Both are input
the operator is giving, not a surface they are granting.

- **One microphone, one owner.** A live session holds the microphone; dictation
  is refused while it runs, and starting a live session while another is up ends
  the first with a sentence that says so. There is never a second capture.
- **In sight, not in the way.** A live session shows a strip with the bot's face,
  its status and the newest caption, so the operator can keep reading and typing
  in the conversation. The full call view stays for when they want it.
- **Talking and typing are the same conversation.** What the operator types during
  a live session reaches the live model, and both reach the session's own record.
- **Barge-in is the model's, not HUI's.** The audio path is full duplex and the
  model handles interruptions; HUI adds no push-to-talk, no wake word and no
  voice-activity gate.
- **No approval surface.** The browser's microphone prompt is the only prompt. A
  login gate is a credential check, not an approval.
```

## docs/api.md delta proposal

**Slices 1 and 2: no API change at all.** Slice 1 reuses
`POST /__hui/bots/:id/calls` unchanged; slice 2 speaks over the call's data
channel, which is ChatGPT's protocol and not HUI's contract, so it is not
documented in `docs/api.md` and adds no schema. `npm run api:schema` output is
unchanged by both. The only document that changes is `SPEC.md`.

**Slice 3 adds a route family.** Proposed headings under `## Routes`. Not applied.
The existing call routes resolve `:id` as a bot (`server/routes/calls.ts:3-4`,
whose matcher is `/__hui/bots/([A-Za-z0-9_-]{1,100})/calls`), so a session's call
cannot ride on them: slice 3 needs its own family, and the honest cost is that
the broker behind it is shared while the owner resolver is not.

```markdown
### `POST /__hui/sessions/:id/live`

`LiveSessionRequest` `{ sdp }` → 201 `LiveSessionStarted` `{ sessionId, callId,
answer, model, voice }`: the same GPT-Live call the bot route places, for a
conversation that is not a bot's chat. The gateway builds the live session's
instructions from the conversation's own context instead of a bot's prompt and
memory, keeps the ChatGPT credential to itself, and runs each delegated task as
an ordinary turn of that conversation. The audio goes browser ↔ ChatGPT, exactly
as it does for a bot's call; the gateway never sees it. Without a ChatGPT login,
409 with the same sentence the status route gives.

### `POST /__hui/sessions/:id/live/:callId/lines`, `.../delegations`,
`.../tasks/:task`, `.../heartbeat`, `DELETE .../:callId`

The bot call's own sub-routes, for a session's live call, with the same payloads
and the same status codes: `{ lines }` into the record, `CallDelegationResult`,
`CallTaskResult`, `{ ok: true }`, and the call's end, which writes its record into
that conversation. `:callId` is HUI's id for the call. The broker, its limits and
its heartbeat window are the bot call's; only the owner it resolves differs.
```

**JSON-Schema consequence for slice 3: yes.** `LiveSessionRequest` and
`LiveSessionStarted` join `docs/api.schema.json` and generate browser types, and
the five sub-routes reuse the existing `CallDelegationResult`, `CallTaskResult`,
`CallLinesKept` and `CallEnded` payloads. The regeneration belongs to slice 3.

## Worker parity

Where the data lives: the audio never touches the gateway at all. The gateway
places the call, writes the record into a chat and runs delegated tasks; the
credential and the record are its. So a live session's cost and permission enter
the gateway only at setup and at hang-up.

Honest gaps, in order of how likely they are to bite:

- **Slices 1 and 2 are unaffected.** They reuse the bot call, and a bot's chat
  runs where bots run, on the gateway (`server/bots/calls.ts` and the bot
  service), not on a worker.
- **Slice 3 is unproven on a worker** `(assumption)`. The delegation path would
  hand a task to a conversation whose turns run on a worker, and the reply must
  come back on the speakable channel. That is plausible through the session
  registry, but nothing tests it. Slice 3's own test plan has to prove a live
  session on a worker, or state that it is refused there with a reason.
- **The status route is gateway-wide.** `CALL_LIMITS.concurrent` is two calls for
  the whole gateway (`server/calls-format.ts:28-40`), and a second device can
  hold one. The strip must show that limit as the call view already does, rather
  than discovering it on tap.

## Permissions, privacy and Full Access

- What is read: the microphone, only while a live session runs, released when it
  ends (the catalogue already proves that for calls, `e2e/catalogue/call.ts:30-31`).
- What is stored: the call's lines and the utility model's summary, as one
  passive `hui.call` entry in the conversation (`src/views/chat-call.ts:1-7`).
  Audio is never stored on either side; the gateway does not see it.
- What is streamed: audio browser ↔ ChatGPT, directly, plus text on the call's
  data channel in slice 2.
- Prompts the operator sees: the browser's microphone permission; the ChatGPT
  login gate when no login exists.
- Approval surfaces: **none.** A login check is a credential; a call is operator
  input. No consent gate, no per-turn confirmation, no Agents or Approvals
  surface, and ambient mode does not add one by being always-on: it is started by
  a deliberate tap and stopped by hanging up.

## The honest price of a live path without a ChatGPT login

Two shapes, both real work:

1. **Another realtime provider over an API key.** It needs a second call
   implementation: the offer/answer exchange, the audio codec and the event
   protocol are the provider's, not a variation of the ChatGPT route
   (`server/bots/calls.ts:24-26` is ChatGPT's own route, and its header warns the
   route may change without notice). Plus a realtime model choice per provider and
   a second delegation bridge. The part that carries over is everything except
   the transport.
2. **A pipeline: transcribe, run a turn, speak.** HUI has the first step after
   [dictation-design.md](dictation-design.md) lands, and the middle step already
   exists. The last step does not exist at all: no `speechSynthesis`, no TTS
   provider, no audio-out path besides the call's remote stream. On top of that,
   barge-in would have to be built (voice activity plus cancelling playback
   mid-sentence), and the turn-by-turn latency is worse than a full-duplex model
   by construction.

So a login-free live mode is not a configuration change. It is either a second
realtime transport or a new speech-out capability plus turn-taking logic, and
neither is in this plan. If the login is the blocker, the honest sequence is a
TTS note first, then a pipeline, and only then an ambient mode that sounds like
the current call.

## Test plan

- **Unit, at the owning boundary**
  - `src/lib/voice/live-call.test.ts` (already 617 lines): the new user append is
    sent on the data channel once, bounded, and in order with the existing appends.
  - `src/controllers/voice-controller.test.ts`: a tap starts a call, a second tap
    while one runs is refused with the sentence, and starting a live session ends
    a running one.
  - `src/views/bots.test.ts`: the strip shows the newest caption, and falls back to
    status when there is none.
- **Catalogue**: `CALL-031`, "Start a live session from the composer's
  microphone" (call.ts ends at `CALL-030`), `web: "required"`, `phone: "backlog"`
  to match every other microphone call use case
  (`e2e/catalogue/call.ts:29-48`: `CALL-003` and `CALL-004` are required on the
  web and backlog on the phone). `CALL-032`, "Type into a live session", arrives
  with slice 2. No entry is added by this pull request.
- **Shared test**: `e2e/tests/call/composer-live.e2e.ts`, tagged `CALL-031`,
  following the shape the call suite already uses: the gateway's `GET /__hui/calls`
  is stubbed as signed in and a headless engine has no microphone, so the test
  proves the entry point, the strip and the sentences, and states what it cannot
  prove (real audio). `e2e/tests/call/one-call.e2e.ts` and `microphone.e2e.ts` are
  the precedent, and they say the same thing in their headers.
- **Real Browser-tool E2E**: tap the microphone in a bot's chat in the running
  app, see the strip with the newest caption, mute and unmute from it, hang up
  from it, and confirm the chat is unchanged and the call's card arrives. With a
  ChatGPT login available, one real call; without one, the gate's sentence.
  Screenshots on the pull request.
- **Performance**: no growth with session length. The strip draws one caption,
  bounded by `boundText`, and the call's record is written once at the end. Audio
  is WebRTC and never passes through a `/__hui/` stream, so
  `e2e/remote-loading.browser.md` gets no new measurement; the caption line is
  the only per-frame DOM work and it redraws at the call's existing rate.

## Slices

1. **The composer's microphone starts the call, and the bar becomes a strip.**
   The composer gesture, the bot-chat check with its sentence, the caption line in
   `src/views/bot-voice.ts`, `CALL-031`, the shared test, and the SPEC decision.
   Reuses the call routes unchanged. Depends on the dictation note's slice 2 for
   the shared button.
2. **Typing reaches the live model.** The user append helper and its test,
   `CALL-032`, and the record keeping both sides. Depends on 1.
3. **Live voice for any conversation.** `POST /__hui/sessions/:id/live` and its
   sub-routes, the session-shaped instructions, the platform's session
   implementation, its schemas, and a worker parity check. Depends on 1 and 2, and
   needs the operator's answer to decision 1 below before any of it is written.

Deliberately out of scope: a wake word, always-listening detection, voice
selection for the operator's own voice, transcribing the call after the fact
beyond the record that already exists, group calls, and any speech output outside
a call.

## Open decisions

Only these are the operator's to make.

1. **Which conversations get a live session.** A bot's chat only for now, or any
   conversation? *Recommendation: a bot's chat in slice 1, and slice 3 only if
   the operator wants to talk to a coding session, because the identity layer is
   the costly part, not the audio.*
2. **One live session, and what a second tap does.** End the running one with a
   sentence, or refuse the new one? *Recommendation: end it, because the operator
   tapped the microphone wanting to talk now.*
3. **Does a ChatGPT login stay the only way to go live?** *Recommendation: yes for
   now; a login-free path is a second transport or a new speech-out capability,
   and neither belongs in this plan.*
4. **Ambient by default, or only when asked?** *Recommendation: only when asked: a
   tap starts it and hanging up ends it, so nothing listens without a deliberate
   action.*
5. **How much of the call view survives.** Keep the full view as it is, or fold it
   into the strip entirely? *Recommendation: keep both. The strip answers "what is
   being said"; the view answers "what was said".*
