# Dictation: a microphone in the composer

Designed, not built: nothing in this note exists yet. Checked against `main` at `9eebc764`
on 2026-12-03.

Part of [the Bot HQ parity notes](bot-hq-parity-notes.md).

## What the operator asked and why

The operator wants a microphone in the chat composer: speak a prompt, have it
transcribed, and get the text where they would have typed it. Bot HQ does this,
and the operator's own reason is speed on a phone and on a long prompt, not
voice as a product. They asked for browser recording, a gateway that proxies an
OpenAI-compatible `/v1/audio/transcriptions` on a provider that is already
connected, and an optional local `whisper.cpp` when the machine has one. No new
npm dependency. The open question they left is the gesture: hold to talk, or tap
to start and stop, and whether the operator sees partial text while speaking.

## Current state in HUI

The composer is a rich ProseMirror surface with a hidden Markdown field, not a
`textarea`:

- `src/views/home.ts:1851` is the chat's composer shell, `:1885-1886` its
  editing surface, `:1920` its action row and `:1924-1939` its send button.
  `:853-900` is the New Session composer, the same surface with a different
  hidden field name.
- `src/lib/composer/rich/editor.ts:81-96` is `ComposerControl`, the one place
  that can edit the draft. `:89` is `replaceRange(from, to, insert, caret)`, one
  transaction at the caret, which is exactly what a transcript needs. `:90-91`
  are `focus()` and `caretAtEnd()`.
- `src/controllers/composer-controller.ts:51` owns the draft, attachments, the
  slash and mention menus and the send. `:103` persists the draft per session.
- `src/lib/composer/drafts.ts:1-5` keeps drafts in this browser's IndexedDB,
  bounded by count and age, and they never leave the browser.

There is no microphone and no transcription anywhere:

- `getUserMedia` exists once, at `src/lib/voice/live-call-platform.ts:52`, for a
  call's audio, and `MediaRecorder` does not appear in `src/` or `server/` at
  all.
- No route accepts audio bytes. Attachments are the nearest precedent: base64
  inside a JSON body, checked for canonical base64, capped at 12 MB each and
  16 MB total (`server/sessions/attachments.ts:15-17`, `:76-84`, `:110`).
- The word "whisper" appears only as the name of the language list calls use
  (`src/lib/voice/languages.ts:1-4`, a copy of `server/bots/voice-languages.ts`).
  Nothing transcribes.
- Two tests assert the absence and would have to change on purpose:
  `src/views/home.test.ts:236` (`doesNotMatch(source, /aria-label="Dictate"/)`)
  and `src/views/bots.test.ts:227` ("no microphone in the composer").

The gateway holds what a transcription needs: provider base URLs come from PI's
`models.json` (`server/pi/local-providers.ts:150`, `:173`) and credentials
through `ProviderAccounts` and `credentialStore`
(`server/pi/provider-accounts.ts:17`, `:32`).

## Proposed design

**Ownership.** The browser records and the gateway transcribes. Audio goes to the
gateway only because the provider credential is the gateway's, and the browser
must never hold one. New modules:

| Layer | Module | Owns |
| --- | --- | --- |
| Contract | `server/api/transcriptions.ts` | `TranscriptionStatus`, `TranscriptionRequest`, `TranscriptionResult` and the route schemas |
| Route | `server/routes/transcriptions.ts` | Body cap, mime allowlist, status codes, the `x-hui` guard |
| Service | `server/transcriptions/service.ts` | Choosing a provider for a request, calling upstream, mapping failures |
| Provider | `server/transcriptions/openai-compatible.ts` | One `POST {baseUrl}/audio/transcriptions` with the operator's key |
| Local | `server/transcriptions/whisper-cpp.ts` | Running a detected `whisper-cli` over a temp file, deleting it |
| Client | `src/api/transcriptions.ts` | The only `fetch` (map R5) |
| Recorder | `src/lib/dictation/recorder.ts` | `MediaRecorder` lifecycle, mime preference, chunk assembly |
| Rules | `src/lib/dictation/state.ts` | Pure rules: which mime to ask for, when the button is available and why, short-press discard |
| Controller | `src/controllers/dictation-controller.ts` | Start, stop, cancel, one retry, insert through `ComposerControl` |

`server/transcriptions/` is a new source directory, so `docs/map.md` gains its
row in the same slice.

**Routes.**

- `GET /__hui/transcriptions` answers `TranscriptionStatus`:
  `{ available, provider?: "openai-compatible" | "whisper-cpp", model?: string,
  reason?, maxBytes, languages: string[] }`. `reason` is the sentence the
  composer's tooltip shows when the microphone is disabled, for example
  "No provider can transcribe. Set one in Settings → Tools → Dictation."
- `POST /__hui/transcriptions` takes `TranscriptionRequest`:
  `{ audio: { mimeType, data }, language?, provider? }`, where `data` is
  canonical base64 of at most 2 MB decoded. It answers `TranscriptionResult`:
  `{ text, language?, durationMs? }`.

Two megabytes is roughly two minutes of Opus at 128 kbps, and the recorder stops
itself at two minutes.

**Provider choice.** `auto` picks the first provider that has both a usable
`baseUrl` and a key and that is not the gateway's own local model server
(`server/runtimes/hui-models.ts:112` already special-cases the gateway host).
Explicit choice is a Settings value, not a request parameter the model can set;
the request's `provider` is advisory and is checked against the same list.
Nothing new is stored: the key already lives in PI's credential store.

**Local `whisper.cpp`.** Used only when Settings → Tools → Dictation names a
command, or when detection finds `whisper-cli` or `main` in the usual places,
using the pattern `server/browser/executable.ts:1-6` established for the managed
browser: configured or detected, never downloaded, an unusable configured path
reported instead of silently falling back. The process runs under `execFile`
with a timeout and a bounded `maxBuffer`, the pattern at
`server/vscode/providers.ts:57`. The audio is written to a `mkdtemp` file, read
by the binary and removed in a `finally`, so a local transcription never leaves
a recording behind.

**Lifecycle and failure.**

- Hold the microphone: `pointerdown` asks for the microphone, records, and
  `pointerup` stops and transcribes. A press shorter than 300 ms is discarded,
  which is also what keeps a tap free for the live mode in
  [live-voice-design.md](live-voice-design.md).
- Escape, navigating away or a send while recording cancels and drops the audio.
- While a GPT-Live call runs, the microphone is the call's
  (`src/controllers/voice-controller.ts:1-6`, one call, one platform); the
  dictation button is disabled with "A call is using the microphone."
- A refused microphone reuses the mapping calls already have in
  `src/lib/voice/voice.ts` ("what a microphone error means"), so the sentences
  match the ones the catalogue already proves for calls
  (`e2e/catalogue/call.ts:39-40`).
- One retry on a transport failure, then the audio is dropped and the composer
  says so. Audio lives in memory only, never in a draft, a transcript or a log.
- Insertion: `replaceRange` at the caret, with one leading space when the
  character before the caret is not whitespace, then `focus()`. Multi-line
  results keep their lines; a voice newline is not a send.

## SPEC decision proposal

Proposed for `SPEC.md`, under `## Decisions`, in the established style. Not
applied.

```markdown
### Dictation is the operator's microphone and a provider the gateway already holds (2026-12-03)

A prompt can be spoken instead of typed. The browser records it and the gateway
transcribes it, because the provider credential belongs to the gateway and never
reaches the page. Nothing is stored: the audio lives in memory for the length of
one request, and what survives is the text the operator accepts into the
composer.

- **No new credential and no new dependency.** Transcription uses a provider
  already configured in Settings → Models, or a `whisper.cpp` binary the machine
  already has. HUI downloads neither.
- **The text is the operator's.** A transcript enters the draft, where it can be
  edited and persists as a draft does; it is never sent by itself.
- **One microphone.** While a call runs, dictation is refused, because a call
  already holds the microphone.
- **Full Access, no approval surface.** The browser's microphone prompt is the
  only prompt. No HUI consent gate is added.
```

When the UI ships, a `## Dictation` section carries the detail, the way
`## Managed browser` sits beside its decisions.

## docs/api.md delta proposal

Two rows under `## Routes`, in the established style. Not applied.

```markdown
### `GET /__hui/transcriptions`

`TranscriptionStatus` `{ available, provider?, model?, reason?, maxBytes,
languages }`: whether a dictation can be answered right now, which provider
would answer it (`openai-compatible` or `whisper-cpp`), its model, the sentence
to show when it cannot (`reason`), the largest accepted body and the language
codes the provider accepts. `reason` is null when `available` is true. This
route never starts a process and never calls a provider.

### `POST /__hui/transcriptions`

`TranscriptionRequest` `{ audio: { mimeType, data }, language?, provider? }` →
`TranscriptionResult` `{ text, language?, durationMs? }`. `data` is canonical
base64, at most 2 MB decoded, of `audio/webm`, `audio/ogg`, `audio/mp4`,
`audio/mpeg` or `audio/wav`. `language` is one of the status route's codes;
`provider` may only name a provider the status route offered, and `auto` is
what the browser sends. Malformed input, non-canonical base64 or an unlisted
mime is 400; a body over the cap is 413; no usable provider is 409 with the
reason; a provider that refuses is 502 carrying its own message, never the
credential and never the audio. The audio is not stored and does not appear in
any log or error. `text` is trimmed, at most 8 000 characters.
```

Both routes join the schema coverage check: `scripts/api-schema.test.ts:94-99`
reads `docs/api.md` and fails on any route without a heading, so the headings
and the schemas land in the same slice.

**JSON-Schema consequence: yes.** Three new named payloads, a new area name
`transcriptions`, `docs/api.schema.json` regenerated by `npm run api:schema`, and
a generated `src/api/schema/transcriptions.ts` for the browser. That regeneration
is part of slice 1, not a later cleanup.

## Worker parity

Where the data lives: the browser calls the gateway, and the gateway calls the
provider. A session running on a worker changes none of that, because the
microphone, the composer and the route are all on the gateway's side of the
worker line. Dictation is therefore identical for a worker session, which is
worth stating because it is the exception among these four notes.

Honest gap: a local `whisper.cpp` binary is used where the **gateway** runs, not
where the session runs. If the gateway is on a laptop and the session is on a
worker, the laptop's binary is what transcribes. Nothing in this note proposes
detecting a binary on a worker.

## Permissions, privacy and Full Access

- What is read: the microphone's audio, while the operator holds the button.
- What is stored: nothing on the gateway. The page keeps the decoded result as
  composer text, and drafts persist in IndexedDB as they already do
  (`src/lib/composer/drafts.ts:1-5`).
- What is streamed: one base64 body to the gateway over the same origin, and the
  gateway forwards the bytes to the provider the operator configured. The
  provider's own retention applies, and the note says so in the Settings copy.
- Prompts the operator sees: the browser's microphone permission, once per
  origin, and the operating system's microphone indicator while recording.
- Approval surfaces: none. No consent gate, no per-request confirmation, no
  Agents or Approvals surface. This sits inside the existing Full Access
  decision, exactly as calls do (`docs/api.md` call section, `SPEC.md`
  "Ownership").

## Test plan

- **Unit, at the boundary that owns the behaviour**
  - `server/transcriptions/service.test.ts`: provider choice including `auto`
    skipping the gateway's own server, the mime allowlist, the 2 MB cap, an
    upstream refusal becoming a 502 with its message and no credential, and one
    retry only.
  - `server/routes/transcriptions.test.ts`: 400 for malformed or non-canonical
    base64, 413 over the cap, 409 with the reason when no provider is usable,
    and the route answering only with `x-hui: 1`.
  - `src/lib/dictation/state.test.ts`: mime preference (`audio/webm;codecs=opus`
    then `audio/mp4`), the short-press discard, and the disabled reason.
  - `src/controllers/dictation-controller.test.ts`: start, stop, cancel, one
    retry, insertion through a fake `ComposerControl.replaceRange`, and a refused
    microphone keeping the draft untouched.
- **Catalogue**: `CHAT-101`, "Dictate a prompt with the microphone" (chat.ts
  currently ends at `CHAT-100`), `web: "required"` and `phone: "backlog"`. That
  phone status follows the microphone precedent honestly: the call microphone
  use cases are `web: "required"`, `phone: "backlog"`
  (`e2e/catalogue/call.ts:29-48`, `CALL-003` and `CALL-004`), so no phone
  microphone journey is proven in a shared test yet. No entry is added by this
  pull request; the note proposes the ID so the slice does not collide.
- **Shared test**: `e2e/tests/chat/dictation.e2e.ts`, tagged `CHAT-101`. The
  fixture provider gains a transcription endpoint that answers fixed text, so the
  test proves the journey without a real model.
- **Real Browser-tool E2E**: hold the microphone in the running app, speak (a
  fake capture device), watch the text land at the caret, edit it, send it, and
  see the turn. Screenshots on the pull request, per
  `.agents/skills/hui-visual-verification/SKILL.md`.
- **Proof risk, stated now**: a headless browser has no microphone. The test
  needs either Chromium's fake capture device flags in the E2E launcher or a
  test-only seam in the recorder. The first is honest and proves more; the second
  weakens the claim. Settle this before slice 2 is written, not after.
- **Performance**: nothing streams and nothing grows with session length. The
  body is capped at 2 MB, the recorded chunks are dropped after the request, and
  no frame or interval runs while the button is idle. This note does not change
  what opening or streaming a session sends, so `e2e/remote-loading.browser.md`
  gets no new measurement.

## Slices

1. **Contract and gateway.** `server/api/transcriptions.ts`,
   `server/routes/transcriptions.ts`, `server/transcriptions/`, the settings key,
   the schema regeneration, the `SPEC.md` decision and the `docs/api.md` rows,
   and the two server test files. Shippable: a file can be transcribed with
   `curl`. Depends on nothing.
2. **The microphone.** Recorder, rules, controller, the button in the chat
   composer, `CHAT-101`, the shared test, the fake capture device decision, and
   the two existing absence assertions updated on purpose
   (`src/views/home.test.ts:236`, `src/views/bots.test.ts:227`). Depends on 1.
3. **Settings and polish.** Settings → Tools → Dictation (provider, model,
   language, "send on stop"), the disabled reason, the New Session composer, and
   the draft interaction. Depends on 2.
4. **Local `whisper.cpp`.** Detection, the command setting, the temp-file path,
   and its tests. Independent of 2 and 3; ships whenever it is wanted.

Deliberately out of scope: partial or streaming transcripts (there is no
streaming recognizer in the plan), transcribing an audio file the operator
attaches, reading replies aloud (HUI has no speech output at all:
`speechSynthesis` and any TTS path are absent), dictation in a bot's call view,
and diarization.

## Open decisions

Only these are the operator's to make.

1. **Gesture.** Hold to talk, or tap to start and stop? *Recommendation: hold to
   talk, because it needs no second control and it leaves tap free for the live
   mode in [live-voice-design.md](live-voice-design.md).*
2. **Local binary.** Provider only, or also `whisper.cpp` when it is installed?
   *Recommendation: both, provider first and local opt-in, since the local path
   is the only one that keeps audio on the machine.*
3. **Partials.** Does the operator need text appearing while they speak?
   *Recommendation: no for now; the level meter from `src/lib/voice/level.ts` is
   the feedback, and partials need a streaming recognizer HUI does not have.*
4. **Send on stop.** Should a finished dictation send, or only insert?
   *Recommendation: insert, always; an optional setting can send, but the
   default must leave the operator's hand on the message.*
