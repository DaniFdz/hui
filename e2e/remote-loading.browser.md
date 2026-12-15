# Remote access over a slow link

Date: 2026-10-07. Linux, Node 24, headless Brave (Chrome 153), HUI 0.1.3 at the
branch's HEAD, production build served by the built gateway (not Vite).

Proves what a phone on mobile data through Tailscale sees: how soon something
paints, how soon the app and a long conversation are usable, and that a
conversation that fails to load says so and offers a retry.

## Reproduce

1. `npm ci && npm run build`.
2. Seed one long Durable session (160 turns, a 1.96 MB transcript) into fresh
   state, then start the built gateway on that state:

   ```sh
   D=$(mktemp -d); export XDG_CONFIG_HOME=$D/config XDG_DATA_HOME=$D/data XDG_CACHE_HOME=$D/cache \
     PI_CODING_AGENT_DIR=$D/agent PI_OFFLINE=1 HUI_PI_BACKEND=sdk HUI_E2E_WORKSPACE=$D/workspace
   mkdir -p $D/agent && node e2e/fixtures/long-session-fixture.ts
   node bin/hui.mjs gateway run --host 127.0.0.1 --port 43331
   ```
3. In another shell, put a slow link in front of it (300 ms round trip,
   1.6 Mbit/s down, 800 kbit/s up; `--rtt-ms 600 --down-kbps 300` for a bad one):

   ```sh
   node e2e/fixtures/slow-link-proxy.mjs --target 127.0.0.1:43331 --port 43432
   ```
4. With the Browser tool, open `http://localhost:43432/sessions/e2e-long-session`
   in a new labeled tab (a port not visited before, so nothing is cached). Read
   `performance` paint and resource entries and wait for *Step 160* in the
   transcript. Capture the boot screen early, the conversation loading state and
   the loaded conversation, at 1440×900 and 390×844.
5. Boot screen colours: on a fresh origin it paints HUI's light (`#faf9f7`)
   or dark (`#0e1015`) background for the system preference, never bare white.
   Switch the theme (for example Catppuccin with a custom accent), load the app
   once, then reload over a slow link: the boot screen paints in that theme's
   background, text and accent (remembered per device in `localStorage`).
6. Failure path: with the app loaded on Home, stop the gateway, select *Long
   remote session*: the transcript area shows *Could not load this
   conversation* with the reason and *Try again*, never an empty chat. Start the
   gateway again on the same state and press *Try again*: the conversation loads.

## Observed

| 300 ms / 1.6 Mbit/s | main | this branch |
| --- | --- | --- |
| First paint | 6.7 s, blank page | 1.8 s, boot screen |
| App painted, sessions requested | 23.0 s | 5.8 s |
| Long conversation | open aborted after 5 s: *The user aborted a request.* toast over an empty *Start a conversation* | painted at 7.0 s |
| Bytes for the open answer | 1,957,957 | 39,343 |

At 600 ms / 300 kbit/s the branch shows the boot screen, then *Still loading —
the connection is slow* after 6 s, and the conversation arrives intact.

## Cold offline-cache and event-stream measurement (2026-10-29)

Native Chrome 156 loaded the packaged production build at `0b0bab57` with
Pi Durable 1.4.0 and the same 160-turn fixture. Each run used a fresh browser
profile and origin. The slow link used 300 ms RTT, 1.6 Mbit/s down and
800 kbit/s up. Chrome's Network recording started on both the page and its
service worker before either executed. The app registered its worker normally.

| Measurement | Direct | Slow link |
| --- | ---: | ---: |
| Worker HTTP encoded bytes | 8,452,763 | 8,452,763 |
| Page HTTP encoded bytes | 856,290 | 1,205,277 |
| Complete cache first observed after navigation | 3.54 s | 103.62 s |
| Session-list event stream observed after HTTP 200 | 47.27 s | 95.98 s |
| Heartbeats received / recorded stream failures | 3 / 0 | 6 / 0 |

Each worker fetched its inventory and 529 files. Both caches completed with
530 entries, including the completion marker. Byte totals sum completed HTTP
requests' `Network.loadingFinished.encodedDataLength`. They exclude open event
streams and WebSocket traffic, and are not total wire bytes. Cache completion
is the first passive poll that saw its marker, not the exact completion time.

These are single runs on a busy machine, not a before/after performance claim.
The direct run preceded the slow run against the same gateway. Both event
streams remained open across several heartbeats. The two earlier Browser-tool
`ERR_INVALID_HTTP_RESPONSE` observations did not recur and remain unexplained.
This loopback HTTP/1.1 probe does not establish real-phone, TLS, HTTP/2 or
Tailscale behavior.

## WebSocket compression measurement (2026-10-28)

Native `ws` per-message deflate now uses zlib level 4. The 1,024-byte threshold,
both no-context-takeover flags and concurrency limit 4 are unchanged. No payload
codec or browser decoder is added.

Measured on Node 24.14.1 / ws 8.21.3 / macOS arm64 with isolated localhost server
and client processes, a discarded warmup and three interleaved repeats. The
synthetic corpus included token/status frames, tool output, mid/large snapshots
and a four-view burst. Every decoded payload matched. Sub-threshold token/status
frames used identical bytes. These are aggregate wire bytes and median **server
process CPU per burst**, not per-snapshot CPU:

| Burst | Default level 6 | Level 4 | Server CPU, level 6 → 4 |
| --- | ---: | ---: | ---: |
| 10 × 75,779-byte snapshots | 180,920 B | 188,350 B (+4.1%) | 27.9 → 13.2 ms |
| 3 × 647,009-byte snapshots | 429,906 B | 455,541 B (+6.0%) | 62.9 → 34.1 ms |
| Four views, 10 mid snapshots each | 723,680 B | 753,400 B (+4.1%) | 102.6 → 62.0 ms |

CPU absolutes varied with host load; compare configurations within a paired
run. Level 1 added 10.2–13.6% bytes for larger CPU savings. Level 4 is the
smaller wire-cost compromise: one mid snapshot adds 743 B (about 6 ms at
1 Mbit/s), and one large snapshot adds 8,545 B (about 68 ms). Loop-lag
measurements did not demonstrate an event-loop responsiveness improvement;
compression already runs off-loop. Uncompressed clients still work.

## Long sessions, subagents and a watcher on a phone (2026-10-21)

macOS, Node 24, headless Chrome 155 with a 430×932 phone viewport, 2× CPU
throttling and DevTools network throttling (4G: 70 ms, 12 Mbit/s; slow:
300 ms, 1.6 Mbit/s), production builds of `origin/main` and the branch, each on
its own copy of one seeded state. Two loads of each; ranges show both.

1. Seed a 900-turn session (a 5.9 MB transcript of bash calls) with 450
   subagent sessions and a watcher that logs every two seconds:

   ```sh
   HUI_E2E_TURNS=900 HUI_E2E_SUBAGENTS=450 HUI_E2E_WATCHER=1 node e2e/fixtures/long-session-fixture.ts
   ```
2. Copy the state for each build, start each built gateway on its copy and
   load `/` (until *Recent chats* lists a row) and
   `/sessions/e2e-long-session` (until the first message paints) in a fresh
   browser profile.
3. With the conversation open, count what its WebSocket receives for a minute
   while the watcher logs, and how busy the main thread is once it has loaded.
4. In the conversation, *Show earlier messages* sits above the latest 50 rows
   and the position rail still has a marker for every message
   ([position-rail.browser.md](position-rail.browser.md)).

| | `origin/main` | branch |
| --- | --- | --- |
| Session list (raw JSON) | 2,206,739 B | 261,654 B |
| Home on 4G, *Recent chats* shown | 2.2–2.3 s, 3,340 KB transferred | 1.3–1.7 s, 795 KB transferred |
| Home elements | 19,242 | 2,829–3,587 |
| Long conversation on 4G / slow, first message shown | 8.7–9.6 s / 41.6–42.1 s | 2.8–3.0 s / 16.7–16.8 s |
| Long tasks while it loads (longest) | 4.3–5.2 s (1.7–2.2 s) | 0.26–0.45 s (0.10–0.16 s) |
| Its elements, JS heap | 141,435, 85 MB | 10,887, 18 MB |
| `POST …/open` answer (raw JSON) | 11,562,882 B (the transcript twice) | 5,694,699 B |
| WebSocket in the first minute | 7 snapshots with the whole transcript, 41 MB of JSON, 16.3 MB on the wire | 7 snapshots without it, 194 KB of JSON, 75 KB on the wire |
| Main thread busy while idle | 5.8 % on average, 25 % at most | 0.2 %, 3 % |

The latest rows look the same in both builds, the watcher's last line keeps
updating, and after a gateway restart the page reconnects with the whole
transcript.

## Phone-shell integration measurement (2026-11-13)

A production build of `b34be6e8f7a03271eb9d39a9a209b98ec78bfcdc`, in a clean isolated checkout with the existing
160-turn fixture, was exercised through the Browser tool. The proxy used 300 ms RTT, 1.6 Mbit/s down and 800 kbit/s
up. Home's **Open Long remote session** led through the loading state to **Step 160**; **Show earlier messages**
kept the same visible Step 145 row at y283 on 1440×900 and y307 on a responsive 390×844 resize, with zero measured
displacement. Both resulting screens wrapped without visible sideways overflow.

| Single cold desktop run | Observed |
| --- | ---: |
| First byte | 373 ms |
| First paint / contentful paint | 1.8 s |
| DOMContentLoaded / load | 2.1 s / 3.9 s |
| POST open duration | 477 ms |
| POST open JSON Content-Length | 541 B |
| POST open Browser-recorded encoded response | 739 B |

All 91 captured HTTP requests answered 200; the Browser console recorded no warnings or errors. Encoded response
counts are not raw JSON or total wire bytes. The transcript arrived through the live connection, whose WebSocket
bytes were not observable. Exact UI-first-ready latency and request-byte totals were not measured. Mobile was a
responsive resize of the same tab, not a cold mobile boot or native-phone test; this is one post-change run, not a
before/after comparison. The fixture used no external inference, and its owned gateway/proxy sockets and processes
were confirmed closed after capture.

## Retained-content repair measurement (2026-11-13)

A fresh clean production checkout at `ca6c7e0d611a61f998d09297b468ca37904eb25a` repeated the existing 160-turn
fixture through the Browser tool, behind the same 300 ms RTT / 1.6 Mbit/s down / 800 kbit/s up proxy. This includes
the retained-text, native-anchoring and quantized-scroll corrections, rather than treating the earlier integration
measurement as proof of those later changes.

Home's **Open Long remote session** loaded **Step 160**. After scrolling to **Show earlier messages**, Step 145's
measured box stayed exactly at `(827, 283, 384, 55)` before and after expansion at 1440×900. After a responsive
390×844 reload, its box stayed exactly at `(53, 307, 329, 76)`. Both resulting screens were inspected and wrapped
without visible sideways overflow.

| Single cold desktop navigation | Observed |
| --- | ---: |
| First byte | 361 ms |
| First paint / contentful paint | 1.9 s |
| DOMContentLoaded / load | 1.9 s / 3.9 s |
| POST open duration | 517 ms |
| POST open JSON Content-Length | 543 B |
| POST open Browser-recorded encoded response | 741 B |

All 91 captured HTTP requests returned 200. The Browser console reported no warnings or errors. The loading state
was observed in the snapshot; the first screenshot had already reached Home and is not labeled as a boot capture.
Mobile was a warm responsive reload of the same origin, not a cold mobile boot or native-phone test. Exact
UI-first-ready latency, WebSocket bytes and total wire bytes were not measured. This is one synthetic post-repair
run, not a before/after comparison; it made no external inference requests. The owned gateway and proxy processes
were confirmed gone and both sockets closed after capture.

## Rendered-pixel boundary measurement (2026-11-13)

A clean production checkout at `03585007866b1d82cce8a1e0ec544a811ffbe563` exercised the same 160-turn fixture and
300 ms / 1.6 Mbit/s down / 800 kbit/s up proxy after the pixel-preserving comparator correction. The real loading
screen was captured this time. Home's **Open Long remote session** reached Step 160, and **Show earlier messages**
was scrolled into view and clicked through the Browser tool.

At 1440×900, Step 145 stayed at `(827, 283, 384, 55)`. On a warm responsive 390×844 reload, the first retained tool
card stayed at `(9, 122, 372, 46)`. Its following Step 145 bubble measured `(53, 307, 329, 76)` before and
`(53, 306, 329, 76)` after; a second mobile observation reproduced both results. This proves the first retained
content's rendered pixel, not identical rounded boxes for every following row. Raw fractional coordinates were not
measured. Both resulting screens were inspected, with wrapped text and no apparent sideways overflow.

| Single cold desktop navigation | Observed |
| --- | ---: |
| First byte | 376 ms |
| First paint / contentful paint | 1.9 s |
| DOMContentLoaded / load | 2.1 s / 3.9 s |
| POST open duration | 629 ms |
| POST open JSON Content-Length | 531 B |
| POST open Browser-recorded encoded response | 729 B |

All 94 desktop HAR HTTP entries returned 200, and the final Browser console reported no errors or warnings. This is
one synthetic desktop run with responsive mobile follow-up, not a performance comparison, cold mobile/native boot,
exact UI-first-ready or total wire/WebSocket-byte measurement. No external inference was requested. The owned gateway
and proxy processes were confirmed gone, both sockets closed and the Browser tab closed after capture.

## Browser frame receipt during takeover

An isolated headless Chrome 157 compared baseline `987c013` with the current
`proto2` implementation through the slow-link proxy (300 ms RTT, 1.6 Mbit/s
down, 800 kbit/s up). Each phase—before, during and after takeover—had three
8-second windows. The runs were sequential, not randomized.

| Receipt measurement | Baseline | `proto2` |
| --- | ---: | ---: |
| During takeover: frames received / s | 23.5 | 5.75 |
| During takeover: median / p95 receipt age | 10,896 / 11,647 ms | 208 / 221 ms |
| Last window: frames received / s | 23.75 | 5.88 |
| Last window: median / p95 receipt age | 19,846 / 20,605 ms | 238 / 280 ms |
| Frame payload rate | ~199–201 kB/s | ~47–50 kB/s |
| Frame header | ~61–63 B | ~54–55 B |
| Frames generated around handoff | ~10 | ~30 |

The `proto2` run had two frames in flight and acknowledgements at 46–53 B/s.
These are frame receipt measurements, not capture or paint latency. The proxy
buffers as an intermediary, so this does not prove behavior over a real TCP
link or on a phone; neither path should be described as bypassing the proxy.

## Limits

The proxy models latency and one shared bandwidth budget over HTTP/1.1 to
loopback; Tailscale serve speaks HTTP/2 to the phone and adds its own TLS
handshakes and DERP relays. A real phone on mobile data was not part of this run,
and CPU throttling of a Mac core stands in for a phone's.

## Session switching and stalled responses

Use the isolated launcher from `.agents/skills/hui-visual-verification/SKILL.md`.
The `session-load-proxy.mjs` fixture models a busy or interrupted gateway
response, not whole-machine CPU saturation. It affects only the first open of
one named session; every other request and WebSocket passes through.

1. Launch the intended branch and run doctor. From the receipt, set
   `HUI_E2E_URL` to its `url` and `HUI_E2E_WORKSPACE` to its `workspace`. Create
   four disposable sessions as setup:

   ```sh
   node --input-type=module <<'JS'
   const sessions = [];
   for (const name of ["A", "B", "C", "D"]) {
     const response = await fetch(`${process.env.HUI_E2E_URL}/__hui/sessions`, {
       method: "POST", headers: { "x-hui": "1", "content-type": "application/json" },
       body: JSON.stringify({ cwd: process.env.HUI_E2E_WORKSPACE, title: `Load probe ${name}`, group: "Load probe" }),
       signal: AbortSignal.timeout(20_000),
     });
     if (!response.ok) throw new Error(`Session setup failed: ${response.status}`);
     sessions.push((await response.json()).session);
   }
   console.log(JSON.stringify(sessions.map(({ id, title }) => ({ id, title }))));
   JS
   ```

2. Through the real UI, open A and B and send each a message. Observe the
   fixture replies so both have history. Record A's id as `SESSION_A`.
3. Start the controlled proxy in its own foreground process:

   ```sh
   node e2e/fixtures/session-load-proxy.mjs "$HUI_E2E_URL" "$SESSION_A" stall
   ```

   Open its printed URL with the Browser tool. Select A and observe
   *Loading the conversation…*. Switch to B and confirm its transcript and
   composer work. Return to retained A. After 40 seconds without body bytes,
   A must show *Could not load this conversation*, the no-progress reason and
   **Try again**, not an empty chat. Press **Try again** and observe A's history
   and a successful follow-up reply.
4. With a fresh `stall` proxy, open A, then B, C and D. The three-view cache
   evicts A. Read `GET /__load-probe/stats` on the proxy: `abandoned` must be 1
   after eviction, before the 40-second body deadline. `abandonedAfterMs`
   records the actual connection-close time. Confirm D remains usable. Closing
   the browser view must not stop any agent turn.
5. With a fresh proxy in `progress` mode, open A. The fixture sends its JSON in
   six parts ten seconds apart. Switch only between A and B so A stays in the
   three-view cache while it downloads. A must load intact after fifty seconds, without a timeout or
   empty-chat state. This proves the guard measures silence, not total time.
6. Repeat the load failure, Retry and session switching at 390×844. Exercise
   the navigation drawer at 844×390. Inspect the screens and console, record
   expected errors from the deliberately interrupted connection separately,
   and capture final-HEAD desktop/mobile evidence outside Git. Stop every owned
   proxy and clean up the launcher.

The native HTTP/WebSocket checks in `src/api/sessions.test.ts` additionally
hold the ticket response or socket handshake, verify retry after twenty
seconds, and permit a slow first snapshot on an established connection. The
handshake guard ends when the socket opens. A separate 60-second first-message
allowance bounds a socket that sends nothing after opening. The browser's
WebSocket API does not expose incoming-byte progress, so that allowance is
fixed, not progress-aware. It does not limit a progressing HTTP download.

## Code block rendering (2026-12-14)

The Markdown code-block format adds token spans and optional line spans inside
the browser; the session API and WebSocket still carry only the original
Markdown source, so slow-link page and session bytes are unchanged. A Node 24
local measurement of `renderCodeBlock` on a 180-line, 7,026-byte TypeScript
snippet (200 runs on the same host):

| Rendering | HTML bytes | Median | p95 |
| --- | ---: | ---: | ---: |
| Plain fence | 29,975 | 0.40 ms | 0.72 ms |
| Line numbers and highlighted lines | 54,749 | 0.50 ms | 0.86 ms |

The transcript memoises rendered Markdown per source in
`src/lib/markdown/markdown.ts`, so the cost is paid once per message or stream
update, not per redraw.

## Agent Monitor facts on a slow link (2026-12-14)

Linux, Node 24, headless Playwright Chromium 1248, the production build served
by the visual-verification launcher, and a fresh browser context at 390×844
over `slow-link-proxy.mjs` (300 ms RTT, 1.6 Mbit/s down, 800 kbit/s up). The
gateway's deterministic provider ran two collected helpers, each holding one
`read_file` or `fixture_echo` call, so each helper's Monitor card had one
running step, its model and its cost.

| Measurement | Without monitor facts | With monitor facts | Added |
| --- | ---: | ---: | ---: |
| `POST /__hui/sessions/:id/open` response | 4,421 B | 4,847 B | 426 B |
| Parent state snapshot frame (transcript omitted) | 4,137 B | 4,563 B | 426 B |

The 426 B is the two helpers' model and cost keys plus their two one-step JSON
arrays; the latest-batch filter keeps older batches out, and each child's steps
are capped at eight with bounded strings, so this is the representative cost of
a two-helper monitor, not a per-transcript cost. Over the same slow link,
opening the session URL from a fresh context to the conversation visible took
12.3 s, and opening Run status to the first card visible took 95 ms with zero
network requests (the card facts arrived in the session snapshot before the
click). Once the popover's morph settled, the panel measured 316 px wide and
the card 294 px, with matching client and scroll widths, so the card adds no
sideways scroll. One local run; not a native-phone network measurement.
