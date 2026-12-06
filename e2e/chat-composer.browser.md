# Browser journey: chat and composer

This journey uses the real installed PI RPC process with a deterministic local
Anthropic-compatible provider. It requires no external credential or network
access and never reads the operator's PI/HUI directories.

## Isolated setup

Create a disposable root and the PI configuration below (replace `<ROOT>` and
`<PORT>` literally with the chosen values):

```bash
HUI_E2E_ROOT="$(mktemp -d /tmp/hui-e2e-hui04.XXXXXX)"
mkdir -p "$HUI_E2E_ROOT/home" "$HUI_E2E_ROOT/xdg" \
  "$HUI_E2E_ROOT/pi-agent/extensions" "$HUI_E2E_ROOT/pi-sessions" \
  "$HUI_E2E_ROOT/workspace"
printf 'fixture contents\n' > "$HUI_E2E_ROOT/workspace/fixture.txt"
cp e2e/fixtures/question-extension.ts "$HUI_E2E_ROOT/pi-agent/extensions/question-extension.ts"
```

Create `$HUI_E2E_ROOT/pi-agent/models.json`:

```json
{"providers":{"hui-e2e":{"baseUrl":"http://127.0.0.1:43127","api":"anthropic-messages","apiKey":"e2e-not-a-secret","models":[{"id":"fixture","name":"HUI E2E Fixture","reasoning":true,"input":["text","image"],"contextWindow":32000,"maxTokens":4096,"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0}}]}}}
```

Create `$HUI_E2E_ROOT/pi-agent/settings.json`:

```json
{"defaultProvider":"hui-e2e","defaultModel":"fixture","defaultThinkingLevel":"high"}
```

Start the provider, then the gateway in separate terminals:

```bash
HUI_E2E_WORKSPACE="$HUI_E2E_ROOT/workspace" \
HUI_E2E_PROVIDER_LOG="$HUI_E2E_ROOT/provider.jsonl" \
HUI_E2E_PROVIDER_PORT=43127 \
node e2e/fixtures/pi-provider-fixture.mjs
```

```bash
HOME="$HUI_E2E_ROOT/home" \
XDG_CONFIG_HOME="$HUI_E2E_ROOT/xdg" \
PI_AGENT_DIR="$HUI_E2E_ROOT/pi-agent" \
PI_CODING_AGENT_DIR="$HUI_E2E_ROOT/pi-agent" \
PI_CODING_AGENT_SESSION_DIR="$HUI_E2E_ROOT/pi-sessions" \
PI_OFFLINE=1 \
node bin/hui.mjs gateway
```

Open the printed URL in a new managed Browser tab. Clear requests, console and
page errors before starting. Use fresh snapshots after every rerender.

## Visible-control journey

The shared tests in `e2e/tests/chat/` cover the attachment limits (CHAT-014), a reload
mid-turn (CHAT-015), the run error card (CHAT-020), Sending… (CHAT-066), a send the
gateway rejects (CHAT-012), Copy response (CHAT-030), and the composer's Slack-marked
Markdown blocks with the Markdown shortcuts (CHAT-091, CHAT-092), so their steps are gone
from here. The composer's own Enter is theirs to prove: it sends from prose, and inside a
fence, a list item or a quote it edits instead, with Shift+Enter on a block's empty last
line leaving the block.

The composer is the control this journey drives most, so its box needs stating. The
visible editor is the labelled `Message` control (New Session's is `What should this
session work on?`): it draws the Slack markers the operator types — `*bold*`,
`_italic_`, `~strike~` and `` `code` `` — as bold, italic, strikethrough and inline code
with the markers hidden, keeps a marker visible and muted on the lines the selection
touches, and leaves a fence, a `- ` bullet, a `> ` quote, an ordered item and a table as
the characters typed. What the box holds is `data-testid="composer-markdown"`, the
hidden input the form submits: the whole Markdown, markers and all. Type through the
labelled control and read the draft back from that test id, so a drawn line and what a
send would carry can be compared instead of assumed.

1. Create `Browser E2E chat and composer` with **Project directory** set to the isolated
   workspace. Wait for `Idle` and model `HUI E2E Fixture`.
2. Send `E2E_RICH`. Assert **Running**, visible thinking, a running then
   completed `read` tool card with `fixture contents`, the final `Tool complete`
   Markdown heading/list/code, then **Idle**.
3. Upload a tiny PNG and `notes.txt` through **Add attachment** → **File**. Assert
   thumbnail/names/removal controls; send `E2E_ATTACHMENTS`. Assert names on the
   user turn and `Attachment received by PI.`. The provider log must contain an
   image block; the stored file must be below the isolated
   `xdg/hui/attachments` tree. Reload after settlement and assert the original
   image/file names remain while neither the immutable path nor the HUI manifest
   appears in the visible message.
4. Send `E2E_ABORT`. Wait for `Abort prefix` and **Stop**, activate Stop, then
   assert **Idle**, no Stop, and an enabled composer. Send one normal message to
   prove the session remains usable.
5. Hold an `E2E_REPLAY` at its barrier. Submit `STEER_QUEUED` as **Steer**
   and `FOLLOWUP_QUEUED` as **Follow up**. Assert both queue rows in the UI,
   release the provider barrier, and verify the provider receives them in that
   order. As each row leaves the queue, assert it appears as a user turn before
   the next blocked response finishes. The queue must empty and the session
   return to `Idle`.
6. Send `/hui-e2e-question`. Assert the modal named **HUI E2E question**, answer
   through its labelled input, and verify it closes, clears the command, returns
   focus to **Message**, and settles to `Idle`. Repeat and cancel with Escape,
   checking the same focus/cleanup behavior.
7. Send `E2E_TOOL_FAILURE`; assert the `read` card is visibly failed and keeps
   its error output.
8. Open the header's model chip (**Model: <name> · Thinking: <level>**), move the
   **Thinking effort** slider in the same popover, and assert the chip names the
   new level without closing the popover. Reload the direct session URL and
   assert the choice persisted. Resize to 390×844 and 844×390; assert document,
   main, header and composer have no horizontal overflow, that the header stays
   one row under 70px, that each header popover opens inside the viewport under
   its own trigger, and that the composer's three controls (the attachment
   picker, the microphone and the one primary action) remain inside the
   viewport. With the draft empty that primary action is the conversation's
   call; typing words turns it into **Send message** and clearing them gives the
   call back.

## Stable selectors

- labels: `Project directory`, `Message`, `Add attachment` (offering `Take photo`,
  `Photo` and `File`), `Search models`, `Thinking effort`, `Context window: …`
- the composer's box: the labelled `Message` control, a multiline combobox once the rich
  surface draws, and the value it submits, `data-testid="composer-markdown"`
- the header's chip: `Model: <name> · Thinking: <level>`, opening the models list
  (the `Model` listbox, and `Providers` with `Back to providers` when the
  catalog has more than one) and the `Reasoning` controls in the same popover
- buttons: `Start session`, `Send message`, `Stop`, `Start a live call`,
  `Copy response`, `Steer`, `Follow up`
- attachment removal: `Remove <filename>`
- tool cards: accessible name `Tool <name>: running|succeeded|failed`
- the composer's one primary action: `data-testid="composer-primary-action"`, whose
  `data-state` reads `live`, `send`, `stop` or `idle`
- question: dialog name `HUI E2E question`
- failures: `role=alert`; copy/connection/queue feedback: `role=status`

## A real input-method composition

The shared suite proves typing, not composing: Playwright's `fill` and `type` send no
input-method composition, and the phone targets have no soft keyboard. A real iOS or
Android keyboard therefore stays unproven here. What is reproducible is the composer's
own side of a composition — the marked text, its commit, and the draft the box ends up
holding — on a Chromium driven over CDP, because the composer is what the keyboard writes
into.

Start the isolated app above. Save this to `/tmp/hui-ime.mjs`, outside the repository,
and run it from the checkout:

```bash
HUI_CHECKOUT="$PWD" node /tmp/hui-ime.mjs http://127.0.0.1:<port>        # rich box already drawn
HUI_CHECKOUT="$PWD" node /tmp/hui-ime.mjs http://127.0.0.1:<port> cold   # composition during the swap
```

On this host Playwright's own WebKit cannot launch; the browser bundle from
`playwright-driver` does, so prefix `PLAYWRIGHT_BROWSERS_PATH=<browsers>` there. The
script launches its own Chromium, opens a fresh session, types a draft with a Slack
marker in it, sends the marked composition a Japanese keyboard sends (`にほん`), then its
commit (`日本`), and prints what the box draws and what the source field holds:

```js
const { chromium } = await import(`${process.env.HUI_CHECKOUT}/node_modules/playwright-core/index.mjs`);

const [base, mode] = process.argv.slice(2);
const cold = mode === "cold";
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const cdp = await context.newCDPSession(page);

// The cold run holds the editor's chunk so the composition starts while the textarea draws.
let release;
const gate = new Promise((resolve) => { release = resolve; });
if (cold) await page.route(/editor-cm/, async (route) => { await gate; await route.continue(); });

const created = await (await fetch(`${base}/__hui/sessions`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-hui": "1" },
  body: JSON.stringify({ cwd: process.env.HUI_WORKSPACE ?? process.cwd(), title: cold ? "IME cold" : "IME warm" }),
})).json();

await page.goto(`${base}/sessions/${created.session.id}`);
const box = page.locator('[aria-label="Message"]').first();
await box.waitFor();
if (!cold) await page.waitForTimeout(1200);
await box.click();
await page.keyboard.type("keep *bold* and ");
const before = await page.locator('[data-testid="composer-markdown"]').first().inputValue();

await cdp.send("Input.imeSetComposition", { text: "にほん", selectionStart: 3, selectionEnd: 3 });
await page.waitForTimeout(cold ? 1200 : 150);
const during = await page.locator('[data-testid="composer-markdown"]').first().inputValue();
const drawnDuring = (await page.locator(".cm-content").count())
  ? await page.locator(".cm-content").innerText()
  : "(textarea)";
if (cold) release();
await cdp.send("Input.insertText", { text: "日本" });
await page.waitForTimeout(1500);

const wire = await page.locator('[data-testid="composer-markdown"]').first().inputValue();
const drawn = (await page.locator(".cm-content").count())
  ? await page.locator(".cm-content").innerText()
  : "(textarea)";
console.log(JSON.stringify({
  before, during, drawnDuring, wire, drawn,
  formerWordCopies: wire.split("日本").length - 1,
  preEditLeftBehind: wire.includes("にほん"),
  doubled: ["にほん日本", "日本日本", "にほんにほん"].filter((value) => wire.includes(value) || drawn.includes(value)),
}, null, 1));
await browser.close();
```

The commit must land once: `formerWordCopies` 1, `preEditLeftBehind` false, `doubled`
empty, and `before` (the draft's own words and marker) still at the front. In `cold`, the
swap may only happen after `compositionend`, so the same numbers must come out.

Run on 2026-12-06 against `b77dd856` (Chromium 156, WebKit 27.2), both modes:

```text
warm: {"before":"keep *bold* and ","during":"keep *bold* and にほん","drawnDuring":"keep *bold* and にほん","wire":"keep *bold* and 日本","drawn":"keep *bold* and 日本","formerWordCopies":1,"preEditLeftBehind":false,"doubled":[]}
cold: {"before":"keep *bold* and ","during":"keep *bold* and にほん","drawnDuring":"(textarea)","wire":"keep *bold* and 日本","drawn":"keep *bold* and 日本","formerWordCopies":1,"preEditLeftBehind":false,"doubled":[]}
```

A `wire` that is empty, holds the pre-edit text, or holds the commit twice means the
composition was taken away, left behind or reported twice. What none of this proves is a
real iOS or Android soft keyboard: no device here sends one, so that stays a proof gap in
every PR that changes this box.

## Diagnostics and cleanup

Assert no page errors or JavaScript console errors in a stable final pass. SSE
disconnect errors are expected only while deliberately restarting/HMR-reloading
the gateway. The provider returns the deliberate `E2E_ERROR` 500 to PI; HUI
surfaces it over SSE while its own prompt/control endpoints remain 2xx, with no
model-409 loop.
Stop gateway/provider, close only the disposable tab, and move the recorded root
to trash. Never remove paths that were not printed as `$HUI_E2E_ROOT`.

## Verified evidence — 2026-09-22

The Browser-tool run used PI 0.73.1, the fixture above and one stable direct
session tab. It proved:

- streamed thinking, Markdown and correlated `read` progress/output/failure;
- copy feedback, image + file transport, immutable stored paths and 12 MB guard;
- abort followed by a usable normal prompt;
- reload during `E2E_REPLAY` with one prefix and one suffix;
- Unicode attachment names surviving settle and reload with transport metadata
  hidden from the visible transcript;
- a delayed prompt acknowledgement locking the composer, followed by exact
  text/attachment recovery when that acknowledgement is rejected;
- visible Steer/Follow up queue rows, promotion into the live transcript, and
  provider delivery in that order;
- a Follow up with a Unicode-named attachment showing only its user text while
  queued, then surviving settlement and reload with the original display name
  and no absolute path or HUI manifest exposed;
- Question answer and Escape cancellation with draft cleanup, focus restoration
  and `Idle` settlement;
- a durable provider error after reload and persisted thinking level;
- zero page errors and zero horizontal overflow at 390×844 and 844×390.

The only console/network failures during the long development trace were the
expected SSE disconnects from deliberate gateway restarts. A fresh final tab
then loaded the direct session in `Idle` with persisted `low` thinking, zero
page/console errors, zero overflow, and ten HUI bootstrap requests all returning
200.
