# Browser takeover: what remains

Designed, not built: nothing in this note exists yet. Checked against `main` at `9eebc764`
on 2026-12-03.

Part of [the Bot HQ parity notes](bot-hq-parity-notes.md).

Takeover ships. This note exists because the Bot HQ comparison described a
view-only browser pane that HUI no longer has, and because three gaps survive a
close reading of what does ship. If the operator reads the gaps and decides none
of them matter, this workstream is dropped and the other three notes are
unaffected.

## What the operator asked and why

The operator asked to take over the agent's browser, drive it with a pointer and
a keyboard, and hand it back when they are done: a lease, so the agent's
`browser act` refuses while the operator holds control and says why, a fresh
frame after each input, and a faster frame rate while they are in control. They
asked for a truthful line when the takeover happens and for touch support on
phones. They were explicit that this is operator input, not an approval surface,
so it stays inside Full Access.

## Current state in HUI

Everything except the three gaps below is implemented and documented.

**What ships on `9eebc764`:**

| Piece | Where |
| --- | --- |
| Control payloads: `select`, `takeover`, `copy`, `insert`, `pointer` (move/down/up, left/right, `clickCount`), `wheel`, `key`, `continue` | `server/api/browser.ts` `BrowserViewControl` |
| The handoff state a view reads, with `by: "agent" | "operator"` | `server/api/browser.ts` `BrowserHandoff`, `BrowserViewState` |
| The socket, its ticket and the accurate header ("view-only except for a tab the agent handed to the operator or the operator took") | `server/browser/transport.ts:1-12`, ticket at `:21`, `:27` |
| The takeover: stops the run once, keeps the tab, records a line | `server/browser/manager.ts:899-920`, the line at `:918` |
| Input applied only while the tab is the operator's | `server/browser/manager.ts:810-880` |
| The agent refused with a reason while the operator holds the tab | `server/browser/manager.ts:1154-1158` ("The operator has taken over t1. Call handoff to wait for them, or stop and tell the user.", 409) |
| The agent's own wait, with its own bounded timeout | `server/browser/manager.ts:1268-1321`, settling at `:1412-1426` |
| The pane: Take control, Follow agent, pointer, wheel, keys, paste, copy, Continue, one pointer move per animation frame | `src/components/browser-pane.ts:90` (`takeControl`), `:158-171` (one move per frame), `:173-181` (wheel), `:183-197` (keys), `:200-231` (down/up, long press), `:258` (the button), `:270` (Continue) |
| The words: "You have control.", "Your turn.", the activity line and the frame's label | `src/lib/browser-view.ts:115` (`takeoverAvailable`), `:130` (`drivingActivity`), `:162` (`handoffNotice`) |
| The contract in prose | `docs/api.md` §`WS /__hui/browser-stream`, line 5290 |
| Use cases and proof | `e2e/catalogue/agent.ts:587-596` (`AGENT-076`, `web` and `phone` required) and `:599` (`AGENT-077`), `e2e/tests/agent/browser-takeover.e2e.ts:38` |

**The three gaps, with evidence:**

1. **A phone cannot scroll the page it is driving.** The pane turns a wheel
   event into a page wheel (`src/components/browser-pane.ts:173-181`), and a
   touch screen never produces one. The frame deliberately disables native touch
   behaviour so a drag selects text: `src/styles/browser-pane.css:39-40` says "A
   touch drag selects page text instead of scrolling the pane" and sets
   `touch-action: none`. That trade was right when the view was read-only in the
   operator's hands; now that the operator drives it, a phone can click, type and
   select, but not scroll.
2. **The frame rate is flat.** `FRAME_INTERVAL_MS = 100` (`server/browser/manager.ts:118`)
   is the delay before acknowledging a frame, and the ack is the gate Chromium
   waits on (`server/browser/manager.ts:118`, applied at `:1884`). It is the same
   value while the
   operator holds the tab, and no input forces a fresh frame: the operator path
   (`server/browser/manager.ts:810-880`) applies pointer, wheel and key input
   without capturing anything.
3. **IME composition is not guarded.** `operatorKey` (`src/lib/browser-view.ts:175`)
   filters modifier-only, dead and `Process`/`Unidentified` keys (`:166-171`) but
   never reads `event.isComposing`. Other components in the same codebase do
   check it (`src/components/list-filter.ts:19`, `src/controllers/composer-controller.ts:311`,
   `src/components/questionnaire-card.ts:209`), so the omission is an outlier
   rather than a rule. Whether a composing key leaks into a page on Android is
   `(assumption)`; the guard is cheap either way.

**Two stale comments this drift left behind:**

- `src/views/work/browser.ts:3` still says the view "is view-only: the agent
  drives the browser".
- `e2e/catalogue/agent.ts:589` describes `AGENT-076` without the phone's own
  limit, so a reader cannot tell that driving from a phone cannot scroll.

Neither is a behaviour defect. Both would mislead the next person to change this
code.

## Proposed design

Ownership does not change: the pane is presentational, the pure rules live in
`src/lib/browser-view.ts`, the pane reads them, and the gateway's manager applies
input. No new module, no new route, no new directory.

**1. Two-finger drag scrolls, on touch.** The pane tracks its active pointers. A
one-finger drag keeps its current meaning, which is what `touch-action: none`
protects: selecting text, dragging an element, pressing a field. When two
pointers are down, the pane stops sending `pointer` moves and sends `wheel`
messages instead, one per animation frame, at the midpoint of the two pointers
with the delta since the last move. `touch-action: none` stays. Two-finger drag
is the gesture that reads as "move the view, not the content", and it needs no
new control in a toolbar that is already crowded on a phone.

No payload changes: the existing `{ action: "wheel", tabId, x, y, deltaX, deltaY }`
carries it. The pane's rule (which gesture maps to what) belongs in
`src/lib/browser-view.ts` beside `operatorPoint`, tested without a DOM.

**2. Frames follow the operator.** While the watched tab waits for its operator,
the manager acknowledges at 33 ms instead of 100 ms (about 30 frames a second)
and sends one frame immediately after it applies an input, so a click is visible
before the operator's next thought rather than at the next paint. Bounds, in the
order they apply:

- The ack gate stays the only rate limiter; with no paint there is still no
  frame.
- A forced frame is coalesced: at most one per input batch, and never inside the
  ack window.
- The existing transport already skips to the newest frame for a slow client
  (`server/browser/transport.ts:23-25`, `MAX_BUFFERED_BYTES`, `CATCH_UP_MS`), so a
  phone on a bad link degrades to fewer, newer frames instead of queueing.
- Nothing is persisted. Frames live in memory for the life of the view.

Because this changes what a session streams, it needs the slow-link measurement
`AGENTS.md` requires, in `e2e/remote-loading.browser.md`.

**3. Composition is not input.** `operatorKey` takes `isComposing` and answers
`undefined` while it is true, so a composing keystroke never becomes a page
keystroke. This also protects the paste path: a paste is already the page's own
`insert` (`src/components/browser-pane.ts:97-105`).

**4. Documentation truth.** Correct the two comments above in the same slice that
changes the behaviour they describe.

**Failure and reconnect behaviour: nothing new.** A dropped socket loses the
drive (the pane shows Reconnect, `src/components/browser-pane.ts:297`) and the
lease is released when the tab's viewer goes away
(`server/browser/manager.ts:1046`); the operator takes the tab again. That is
already correct and this note does not change it.

## SPEC decision proposal

The takeover itself needs no new decision: it is documented and proven. The
phone gesture is a new trade and needs one. Proposed for `SPEC.md`, under
`## Decisions`, in the established style. Not applied.

```markdown
### A phone scrolls the agent's page with two fingers while driving (2026-12-03)

The browser view disables the browser's own touch behaviour so a one-finger drag
selects and drags the page rather than panning the pane. That leaves a phone with
no way to scroll the page it is driving, which was invisible while the operator
could only watch. One finger keeps its meaning; two fingers scroll.

- **One gesture, no new control.** A two-finger drag becomes a wheel at the
  pointers' midpoint, on the same socket and the same payload the desktop uses.
  Pinch zoom is not part of it.
- **Input is the operator's, never an approval.** The lease, its words and the
  agent's refusal are unchanged, and no consent gate is added.
- **The frame follows the hand.** While the operator holds the tab, frames come
  at about thirty a second and one frame follows each input, bounded by the
  existing skip-to-newest rule so a slow link loses frames instead of time.
```

## docs/api.md delta proposal

**No JSON-Schema change, and that is the point.** No payload, route or event is
added or altered, so `npm run api:schema` output is unchanged: `docs/api.schema.json`
and the generated browser types stay byte-identical. Only prose changes, in
§`WS /__hui/browser-stream` (line 5290):

```markdown
Frames are binary messages: a big-endian `u32` header length, a JSON header
`{ tabId, width, height, seq }` (`width`/`height` are the viewport in CSS
pixels) and the JPEG bytes. A frame is sent only when the watched page repaints,
at most about every 100 ms, and at most about every 33 ms while the watched tab
waits for its operator, where one more frame follows each input. A slow client
skips frames and then receives the newest. Switching tabs sends that tab's last
frame at once.
```

and, in the paragraph that lists the controls:

```markdown
`{ action: "wheel", tabId, x, y, deltaX, deltaY }` (page CSS pixels, from the
view's scaled frame; on a touch screen a two-finger drag sends these, one per
animation frame, so the page scrolls while one finger still selects)
```

Both go under the existing heading, so the schema coverage check
(`scripts/api-schema.test.ts:94-99`) sees no new route.

## Worker parity

Where the data lives: the managed browser runs on the machine that runs the
session's tools. A gateway runs the browser of its local sessions, and a worker
host runs its own (`server/worker/gateway-tools.ts:1-8`, `HOST_BROWSER_FEATURE`).
What crosses a worker connection today is session events and exits
(`server/workers.ts:508-518`): no browser tab, frame or input does.

Honest gap, and it is pre-existing rather than created by this note: a
conversation running on a worker has no live browser view on the gateway,
because the gateway's manager holds no tabs for it, so the pane shows "No page is
open in this conversation yet" (`src/lib/browser-view.ts:53`). The operator
cannot drive a worker session's browser from the gateway pane until a frame and
input relay is added to the worker protocol. That is a separate note. A pane that
silently claims to show a worker's browser would be worse than this gap, so the
gap is stated rather than papered over.

## Permissions, privacy and Full Access

- What is read: the operator's pointer positions, wheel deltas, keys and pasted
  text, only while they hold the tab, only from the conversation that owns it
  (`server/browser/manager.ts:810-818`).
- What is stored: the handoff's tab, message and start time, in memory. Typed
  text is never echoed back in a state or action message (`docs/api.md`, the
  `insert` clause), and the transcript line records only "You took control of tab
  t1" (`server/browser/manager.ts:918`).
- What is streamed: JPEG frames of the page the agent already has open, at the
  rate above, to the operator's own view only.
- Prompts: none beyond the clipboard the operating system already owns.
- **Approval surfaces: none, deliberately.** Takeover is operator input under the
  existing Full Access contract, not a request the operator grants to the agent.
  There is no consent gate, no per-action confirmation and no Approvals surface,
  and the note says so in the SPEC decision so a later reader cannot add one by
  accident. The one thing that resembles a prompt, the agent's `handoff` tool
  waiting for a person, is a tool call with a timeout, not an approval.

## Test plan

- **Unit, at the owning boundary**
  - `src/lib/browser-view.test.ts`: a two-finger state produces a wheel at the
    midpoint and no `pointer` move; one finger produces a `pointer` move; no
    wheel is produced for a single touch.
  - `src/lib/browser-view.test.ts`: `operatorKey` answers `undefined` while
    `isComposing`, and still maps `Enter`, `Tab`, `Backspace` and `Control+a`.
  - `server/browser/manager.test.ts`: the ack delay is the shorter one while the
    watched tab waits for its operator, and an applied input sends one frame that
    is coalesced with the next, not queued behind it.
- **Catalogue**: `AGENT-078`, "Scroll the agent's page from a phone while
  driving it" (agent.ts ends at `AGENT-077`), `web: "required"`, `phone:
  "required"` because `AGENT-076` is required on both and this is the same
  journey completed. The slice also reconciles `AGENT-076`'s own test: its entry
  is required on the phone (`e2e/catalogue/agent.ts:595-596`) while its shared
  test declares `platforms: ["web"]` (`e2e/tests/agent/browser-takeover.e2e.ts:38`),
  so either the test gains the phone or the entry's phone status changes with a
  reason. Pick one in the slice rather than leaving both.
- **Shared test**: `e2e/tests/agent/browser-scroll.e2e.ts`, tagged `AGENT-078`,
  on both targets, plus a touch case in the existing takeover test.
- **Real Browser-tool E2E**: take control in the running app, scroll with two
  fingers by driving a touch viewport, type into a field with an IME-like
  composition, and confirm the agent's next `browser act` is refused with its
  reason. Screenshots on the pull request.
- **Performance**: this is the one slice that changes what a session streams, so
  it needs all four checks. No growth with session length (frames are replaced,
  never appended). A frame cap (33 ms while driving, 100 ms otherwise). At most
  one redraw per animation frame (the pane already coalesces moves at
  `src/components/browser-pane.ts:158-171`; the two-finger wheel joins it). A
  slow-link measurement in `e2e/remote-loading.browser.md`, before and after,
  because the frame rate for a driven tab changes on every link.

## Slices

1. **The IME guard and the two comments.** `src/lib/browser-view.ts:175`, its
   test, `src/views/work/browser.ts:3`, `e2e/catalogue/agent.ts:589`. Shippable
   alone and depends on nothing.
2. **Two fingers scroll.** The gesture rule, the pane's pointer bookkeeping,
   `AGENT-078`, the shared test, the `AGENT-076` reconciliation, the `docs/api.md`
   wheel sentence and the SPEC decision. Depends on 1 only for the comment it
   corrects.
3. **Frames follow the operator.** The shorter ack window while driving, the
   coalesced frame after input, the manager tests, the `docs/api.md` frame
   sentence, and the slow-link measurement. Depends on 2 for a phone to be worth
   measuring on.

Deliberately out of scope: pinch zoom, a keyboard toolbar above the page, driving
from the chat's inline browser preview rather than the Work view, touch
handwriting or gesture navigation, and a frame and input relay so a worker
session's browser can be driven from the gateway.

## Open decisions

Only these are the operator's to make.

1. **Phone scrolling gesture.** Two-finger drag, or a scroll mode chosen from the
   toolbar? *Recommendation: two-finger drag, since it needs no new control and
   keeps one-finger selection, which is why `touch-action: none` exists.*
2. **Frame rate while driving.** Raise it from about 10 to about 30 frames a
   second on every link? *Recommendation: yes, because the transport already
   skips to the newest frame, so the cost of a slow link is fewer frames rather
   than a longer queue.*
3. **Is this workstream wanted at all?** The three gaps are real but small, and
   nothing else in the plan depends on them. *Recommendation: take slice 1
   whatever happens, since a wrong comment and a missing composition guard cost
   nothing to fix; decide 2 and 3 on their own merits.*
