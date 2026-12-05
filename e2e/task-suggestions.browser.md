# Suggested tasks browser verification

Verified on 2026-09-25 with the OpenClaw Browser tool against the real HUI
gateway (Vite, port 5311), real PI and two local fixtures: the deterministic
Anthropic-protocol provider (`e2e/fixtures/pi-provider-fixture.mjs`, also the utility
model) and the Jira REST v3 subset (`e2e/fixtures/jira-fixture.mjs`, port 43332). No
operator transcript, credential or Atlassian account was used.

## Reproduce

1. Create a fresh `/tmp/hui-suggest-e2e-*` root with `workspace`, `agent`,
   `sessions`, `xdg/hui` and `browser`. Configure `hui-e2e/fixture` in
   `agent/models.json` pointing at `http://127.0.0.1:43331`, and seed
   `xdg/hui/settings.json` with `models.primary` and `models.utility` set to it.
2. Seed `xdg/hui/sessions.json` with one session *Terminal polish* (group `HUI`,
   `cwd` = the workspace) and `xdg/hui/jira.json` (mode 600) for site
   `http://127.0.0.1:43332`, `e2e@hui.test` / `e2e-token`, default project `CI`.
3. Start the provider (`HUI_E2E_PROVIDER_PORT=43331`), the Jira fixture
   (`HUI_E2E_JIRA_PORT=43332`) and Vite with `HOME`, `XDG_CONFIG_HOME`,
   `PI_CODING_AGENT_DIR`, `PI_AGENT_DIR`, `PI_CODING_AGENT_SESSION_DIR` under the
   root, `PI_OFFLINE=1`, `HUI_JIRA_TEST_ORIGIN=http://127.0.0.1:43332`, and HTTP
   proxy variables unset (`NO_PROXY=127.0.0.1,localhost`).
4. Drive a browser at 1440×900, then 390×844.

## Observed

- Sending `E2E_SUGGEST_TASK` made the fixture call `suggest_task` twice. A
  *Suggested task · in workspace* card appeared in the transcript's top-right
  gutter (450px wide), stacked with `1/2`, newest first (*Document the
  suggest_task lifecycle*). The raw tool calls stayed in the activity
  disclosure. A page reload kept both cards (gateway memory).
- *Next suggestion* showed `2/2` (*Replace native terminal switcher…*);
  *Show instructions* revealed the directory and the self-contained prompt.
- *Create Jira task* opened the Jira dialog: "From a suggested task · linked
  to “Terminal polish”", project CI, summary = card title, description = tldr +
  `## Instructions` + prompt, parent `CI-1` marked *suggested* by the utility
  model. *Create* closed it, showed "Created Jira work item CI-41." and removed
  that card. The fixture received CI-41 with parent CI-1 and an ADF
  paragraph/heading/paragraph built from the card.
- *Start in a new session* on the remaining card created and opened
  *Document the suggest_task lifecycle* in group HUI with the card's prompt as
  its first user turn (fixture replied). Returning to *Terminal polish* after a
  reload showed no cards.
- A second `E2E_SUGGEST_TASK` turn produced two new cards; *Dismiss
  suggestion* removed the shown one and the stack counter disappeared.
- At 390×844 the card spanned 18–372px, both actions fit on one row and the
  page had no horizontal overflow. No page errors.

## Problem / proposed fix format (2026-09-25 follow-up)

Cards now carry `problem` and optional `fix` instead of an instruction prompt.
With the updated fixture, *Show details* rendered Markdown **Problem** and
**Proposed fix** sections (inline code as chips); the second card, recorded
without `fix`, showed *Proposed fix — Not known yet.* *Create Jira task* on it
prefilled only `## Problem`, and the fixture received that ADF plus parent
CI-1 and assignee. *Start in a new session* on the first card sent
`# <title>`, `## Problem` and `## Proposed fix` as the first user turn. At
390×844 the expanded card spanned 18–372px with no horizontal overflow and no
page errors.

## Start menu (2026-09-25 follow-up)

As in OpenClaw, the chevron beside *Start in a new session* opens *Start in a
new session*, *Start in a new worktree* and *Start in this session*. With the
workspace initialized as a Git repository: *Start in this session* sent
`# <title>` / `## Problem` / `## Proposed fix` as a new user turn in the same
conversation (no navigation) and removed the card. *Start in a new worktree*
created `feature/replace-native-terminal-switcher-select-with-hui` under HUI's
worktree root (`git worktree list` showed it), opened that session with the
card as its first turn, and removed the card. At 390×844 the menu stayed
inside the 18–372px card with no horizontal overflow; no page errors.
Menu items reuse the session-menu classes but match the card's own 12px
actions: 12px labels, 26px rows on desktop, 36px touch rows at 390×844.

## Inline folded rows (2026-12-05 follow-up)

Each `suggest_task` is now a folded `<details class="chat-suggestion"
data-testid="suggested-task">` at the end of `.chat-thread-inner`, after the
question card: oldest first, one row per suggestion, no pager and no *Show
details*. The summary holds the flag, *Suggested task*, the title and a
chevron; opening it draws, in place, the full title (so a summary that
ellipsizes at phone width stays readable), the directory chip, *Problem* and
*Proposed fix* as Markdown (*Not known yet.* when the agent gave no fix), the
*Copy task* / *Dismiss suggestion* controls and the action row (*Add to
backlog*, or *Create Jira task* with *More filing options* once Jira is
connected; *Start in a new session* with *More start options*). The
transcript's top-right gutter and its `1/2` counter are gone: several rows all
read at once. The session header gained a flag button whose name and count read
*2 suggested tasks*, then *1 suggested task*, and is gone with the last row;
tapping it scrolls back to the live edge.

Geometry, measured on 2026-12-05 at `a3ae133c` (Chromium 1440×900 and
390×844, and the android WebView):

- 1440×900: the transcript column is 768 px wide at x=443. A folded row is
  768×36; an opened row is 768×248. The composer starts 30 px below the
  folded rows and 72 px below the opened row. The header flag is 28×28.
- 390×844: the column is 374 px wide at x=8. A folded row is 374×36; an opened
  row is 374×284. The action pair stays on one line inside the row (Add to
  backlog 126 px, Start in a new session plus its chevron 200 px). The composer
  starts 30 px below the folded rows and 72 px below the opened row.
- 390×844 folded titles ellipsize; the opened body shows the same title whole
  on one line (352 px), which is why it repeats there.
- Neither page has horizontal overflow and no control clips. No page errors.
- 844×390: the opened row (248 px) is taller than the 260 px transcript, so its
  summary can sit above the scroller's top; the body and actions stay visible
  and the start menu opens upward inside the viewport.

The header flag's scroll-back was driven by hand at 390×844: with the rows
scrolled out of view the flag brought them back and hid *Scroll to latest*.
The same run started a task in a new session (its first turn rendered the
row's Markdown) and kept two pending rows across a reload.

Automated: the shared suite's five task-suggestion tests passed on `web`; the
android target passed AGENT-045, AGENT-046 and AGENT-050 in the app's
WebView.

## Proof gap

The managed browser profile exited mid-run (attach-only), so the remainder ran
in a headless Brave on the same CDP port. The gateway-restart drop of pending
cards is covered by design (in-memory store) and was not exercised in the
browser.

The 2026-12-05 run could not launch `webkit-phone`: Playwright's WebKit on this
host is missing `libatk-1.0.so.0` and the rest of its GTK stack, so the
iPhone-engine layout of the rows is unproven here; the browser captures are
Chromium and the touch proof is the android WebView. The launcher's provider
is scripted, so the transcript wording is fixture text, and no Jira fixture was
started, so *Create Jira task* was not driven by hand in that run (the shared
suite's `suggestion-jira` and `jira-backlog-*` tests cover it). The clipboard's
content is not readable through the Browser tool; the shared test asserts it.
