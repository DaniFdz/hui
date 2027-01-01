# SPEC — HUI owns the sessions

Specifications for the dashboard, session ownership and installed gateway.

---

# Part 1 — Dashboard shell

Copy OpenClaw's Control UI layout, adapted to operating pi sessions.

## What the layout is

| OpenClaw region | HUI |
|---|---|
| `sidebar-agent-card` — identity card at the top | removed; HUI has no agent identity selector |
| `sidebar-nav` — page destinations | HUI's leftmost icon rail: New session (the PI brand), Agents, Bots, Dashboard while Labs enables it, Sessions, Connectors and Usage, with the gateway picker and Settings pinned at the bottom. Links are icon-only, with accessible names and tooltips; Automations, Plugins and Skills live in Settings, and other retained pages stay reachable by URL and the command palette |
| `sidebar-brand` — brand line with actions | the contextual auxiliary sidebar header: the collapse toggle at the top-left (wide layout) and the active context's title (Agents, Bots or Settings); session and bot search are the always-visible fields below it |
| `sidebar-online` / session sections — collapsible groups of rows | the contextual auxiliary sidebar: session groups in Agents, the bot roster in Bots and the Settings pages in Settings; page destinations without a list give their width to the content |
| `sidebar-footer-bar` — identity + connection state | removed; the gateway picker sits on the rail above Settings and its menu lists the other gateways |
| main region — header, body, composer | session header, transcript, composer; the right-hand Work or bot panel sits beside it |
| right-hand panel | the Work pane and the bot panel share one chrome: the same header height and title style, icon buttons, resizer and surface, with the same collapse rail and narrow presentation |

## Behaviour

- Transcript messages expose Copy and Reply; Reply appends an editable Markdown
  quote to the existing draft and focuses the composer without sending it.
  Message footers show relative time with an exact-date tooltip. A measured
  completion time takes precedence over the original message creation time.
- Completed model calls expose output tokens and measured duration with a
  disclosure for input/cache tokens and reported cost. Tool blocks show measured
  execution duration. PI usage belongs to the entire model call (including
  reasoning), displayed once on its last text/reasoning block (or last tool call when no text exists). Missing values
  remain absent; HUI never estimates per-fragment tokens or historical duration.
  Live timings survive browser reconnects, not a PI runtime/gateway restart.
- The chat header's model chip names the model and the reasoning level the conversation runs on, and opens the
  session's models — the providers, then one provider's models, or every provider's matches for a search — with the
  effort, speed and autonomy controls in the same popover. The composer's context ring, just before the microphone,
  opens Context usage: HUI's Context Window card names the model the conversation runs on, then the used-of-window
  figure with its occupancy percent above a decorative 216-cell field coloured by what the context carries, and the
  estimated split between the system prompt, the tool definitions (with how many tools), the tool outputs, the
  conversation (with how many messages) and the summaries compaction left as rows of tokens and their share, labelled
  "Category breakdown is estimated"; a bot's chat whose memory rewrites its request shows its memory's view of the chat
  in place of that conversation. The split fits the occupancy the runtime reports; a runtime that reports no split
  draws the plain cell field. The card's tray reads how much room the window has left ("12.4k left"), in the warning
  ink from 80% and as "Window full" from 95%, beside Compact now, which is disabled while the session is busy and
  absent in a bot's chat: pressing it keeps the popover open while the compaction runs and the cells it will rewrite
  shimmer, the tray reading "Compacting…". Hovering a part's row or one of its cells lights that part's cells, rolls
  the occupancy figure to that part's tokens and label, and rolls the tray caption to that part's share of the window;
  the rolling rows and the field are hidden from assistive technology, which reads the used-of-window total as one
  sentence. The spend follows the card: a Durable session's Session total, what every model call of that conversation
  cost, its compaction summaries and tool-side calls included, read whenever the ledger records a call during the run,
  after the run settles and after each compaction ends, with when it was read; while the ledger holds no call it says
  "No calls recorded yet"; a runtime that reports no total shows the latest run's tokens and cost there instead. A
  bot's chat also carries the bot's cost there, as its panel totals it (its chat, its subagents and its memory
  summaries), or where it is kept when the bot runs on a worker. A Durable session's meter also carries Session total:
  what every model call of that conversation cost, the compaction summaries and tool-side calls included, read whenever
  the ledger records a call during the run, after the run settles and after each compaction ends, with when it was read,
  since the per-run figure leaves them out; it says "No calls recorded yet" while the ledger holds none.

- The shell is three columns: an icon-only rail of destinations, a contextual
  auxiliary sidebar and the main area. Selecting Agents shows the session list,
  with **Search sessions** always visible directly below the sidebar header;
  selecting Bots opens `/bots` with the roster, **Search bots**, New bot and its
  menu, and its landing in the main area is the bot board, an overview of the
  visible bots: a heading row with the fleet summary (N bots, N active, and
  working, waiting and failed pills only while each count is above zero) and a
  card for every visible bot, each showing its active session count only while
  that count is above zero and its working/waiting/failed live crew counts, its
  stat row reading *No active work* when it has nothing live, and expandable to
  the tree of live sessions and nested subagents it delegates to (only one crew
  open at a time, so
  expanding another bot closes the open one) (decision below), with no Delegated
  sessions lane and no Outputs
  section, empty with *Your first bot starts here*, **Create a bot** and a
  decorative ghost overview of bot cards while no bot exists;
  selecting Sessions opens `/new-session` with the New Session form and
  the session list titled Sessions; selecting Settings keeps the rail visible and
  lists the Settings pages; page destinations such as Usage let the content take
  the auxiliary sidebar's width. The Sessions registry page stays reachable at
  `/sessions` by address and the command palette. Session search filters the session list and is not duplicated in the
  Sessions toolbar or a bottom footer; the mobile top bar's Search opens it, and
  Ctrl+K (⌘K) finds sessions in the command palette. The sidebar header holds
  the collapse toggle, at its top-left, and the context title; the restore
  control appears where the collapse toggle was while the sidebar is hidden, so
  toggling needs no mouse travel, and the rail stays visible. There is no Agents
  or Bots switch and no Settings footer. The bottom of the rail holds the
  gateway picker above Settings: an icon-only button with a state dot whose
  accessible name and tooltip name the gateway serving this page, and whose menu
  lists the other gateways, **Retry connection** while offline and **Add a
  gateway…**. Settings → Gateway holds the same list with Switch, Edit, Remove
  and Add gateway.
- The wide layout's auxiliary sidebar can be widened or narrowed by dragging the
  boundary at its right edge, between 200px and 460px, and the browser keeps that
  width for the next visit. The boundary is a separator named *Resize sidebar*
  that the arrow keys also move, 16px a press and 48px with Shift. Narrow screens
  show one navigation drawer holding the rail beside the auxiliary sidebar, at
  its own width, with no boundary; a page destination's drawer is the rail alone.
  Settings uses that same drawer. Choosing Agents or Bots on the rail swaps the
  auxiliary sidebar's list with the drawer still open, while any other rail
  destination or a chosen list row closes it. There a session row keeps one
  trailing control, its **Actions** menu, which also carries **Pin session**,
  and gives its name the width that saves. Dragging right from the screen's left
  edge pulls the drawer open with the finger. Nothing covers the chat there, so
  a tap or a vertical scroll at the edge works as before. **Open navigation**
  remains the click and keyboard path.
- The right-hand Work pane and the bot panel share the same panel chrome: a 48px
  header with the page title or tabs, the same icon buttons for Expand/Maximize
  and Close/Hide, the same resizable left edge, surface and narrow-screen
  controls. Their content (Work tabs and views; the bot overview and its pages)
  and their open/closed behavior stay their own.
- Appearance includes the native OpenClaw Miami palette in light, dark and
  system modes. Theme, color mode, accent, interface font, chat-prose font,
  terminal font, text size and the chat preferences persist per device, in the
  storage of the browser, app or phone that shows them — not in the gateway's
  settings. A custom or imported theme's colors must read where
  they meet: text, muted text, the accent and errors reach 4.5:1 on the page and
  cards (and menus for text), focus rings and primary fills 3:1, and the text on
  each fill 4.5:1. A color that falls short keeps its hue and moves only its
  lightness, just far enough, never gaining chroma; one that passes is used as
  written. A chosen accent is solved the same way against each mode's page and
  card, so a bright amber darkens on a light theme and stays as chosen on a dark
  one. The native Claw, Rose and Miami palettes are pinned to OpenClaw's
  stylesheets and are not rewritten. The two font selectors expose OpenClaw's ten choices
  independently, while code retains its dedicated monospace stack. Choosing
  Miami does not replace a custom preference.
- Settings → Models does not show PI defaults, Cycling models or PI credential
  sources. PI's defaults, cycling configuration and credential handling stay unchanged.
  Configured providers start closed under **Provider configuration**, with a count.
  **Connect a provider**, loading/empty states, errors and notices stay outside it.
  Folding keeps model drafts and the nested model picker intact; a confirmed
  connection save opens the group. Fold state is not saved across page visits.
- Gateway settings shows labeled green/red connection states and an amber
  initial loading state. Health refreshes every three seconds while that page
  is visible. Failed checks label cached runtime values as last known; retry
  and subsequent successful checks restore the connected state. Uptime uses
  compact days/hours/minutes (seconds only below one minute).
- On macOS, Gateway settings adds **Power**, bounded by the gateway process:
  **Keep Mac awake** (a saved choice, on by default, like `caffeinate -i`) and
  **Stay awake with the lid closed** (like `sudo pmset -a disablesleep 1`),
  marked as needing administrator permission. The lid switch is never saved:
  every gateway start begins with it off and without a password prompt; turning
  it on asks for a password; turning it off, stopping the gateway or a gateway
  crash restores normal sleep. After a reboot left it on, it starts on with a
  note until turned off, which asks to restore sleep. While the Mac is held awake
  with the lid closed, the open conversation draws a notice below its chat header
  saying so, with **Turn off** and a dismissal; the shell, header and sidebar
  never move and only the transcript area shrinks while it is up, and Home,
  Settings and the launcher draw no notice. Dismissing it gives the composer
  focus and lasts until the lid switch turns off and on again or the page
  reloads. Each switch shows what the gateway actually holds (Off, Pending,
  Active, Failed with its reason).
- Groups are flat: one label per group.
- Groups collapse; the choice is remembered in the browser.
- The group menu's **New session defaults** stores directory, runtime, optional
  Git environment/base ref and the group's **Default connectors**. A detected repo
  defaults to **Branch** and its default branch; **New worktree** applies to each
  new session independently. The suffix is chosen at launch, never shared by the
  group. Saving defaults does not mutate Git. New sessions opened from the group
  inherit them, but choosing a different directory resets Git choices; legacy
  groups need no migration.
- **Run on** in that dialog stores the remote worker a group's sessions start on
  (Local keeps this machine). New sessions opened from the group prefill it and
  can still change it for themselves. A group's directory is then on that
  machine, so it is only shape-checked there and that machine answers for its Git
  environment and base ref, which work as they do locally.
- In custom-group mode, sessions can be moved between groups by dragging a row
  onto a group or with the row menu's keyboard-accessible **Move to group**
  submenu. The row menu follows OpenClaw's action hierarchy: pin, rename,
  unread, archive, icon, group placement, copy, open and delete. Archived
  sessions leave the sidebar and remain restorable from Sessions, whose table
  opens on **All** (then Active, Archived) and whose filter popover narrows by
  live status and groups rows by custom group or project directory; these are
  browser-only view choices. Row checkboxes (and a select-all for the rows
  shown) select sessions for one confirmed bulk delete of their trees; the
  confirmation can also remove worktrees used only by deleted sessions, never
  forcing past local changes or a worktree HUI did not create. While the row
  menu is open, its displayed P/R/U/A/D keys activate their actions immediately
  rather than using typeahead (D still opens the delete confirmation). Modified
  shortcuts, held-key repeats, text inputs and nested submenus retain native
  keyboard behavior. Successful archiving shows a dismissible toast with Restore,
  which restores the session tree through the existing archive API. The toast
  expires after 15 seconds of inactivity, pauses on hover/focus, and retains a
  retryable error if restoration fails. No toast is shown before archive succeeds;
  those flags
  and appearance choices are HUI metadata and never modify PI's transcript.
  The appearance picker includes OpenClaw's preset grid and custom-emoji entry;
  custom values use the same bounded session-icon metadata contract.
  Project grouping remains a read-only projection and never becomes a drop target.
- OpenClaw's **Assign to** is absent because PI has no multi-user ownership
  model. **Fork conversation** is absent from the row menu: a Pi Durable session
  forks from a reply in its transcript instead (below). A session still on PI
  never forks; HUI never copies or rewrites PI's JSONL to imitate a fork.
- In custom-group mode, custom groups are reordered by dragging a group header
  above or below another group, or with the group menu's keyboard-accessible
  **Move group up** / **Move group down** actions. The order persists in the HUI
  registry; OTHER always stays last and is not draggable.
- The Sessions toolbar always exposes **New group**, including an empty registry
  or a list containing only ungrouped sessions. Group labels display in uppercase;
  the ungrouped section is **OTHER**, after custom groups in their saved order. Stored labels remain
  unchanged, including their original casing.
- **Filter & sort** groups sessions by custom group, project directory or not at
  all; sorts by creation time, last update or name; filters by live HUI status;
  and hides empty groups always, never or only while filtering. Pinned sessions
  remain first. These browser-local preferences do not mutate the registry.
  Project groups are directory projections, not editable custom groups. Only
  HUI-backed options are shown; owner and archive filters are not simulated.
- `⌘K` / `Ctrl+K` opens a keyboard-navigable command palette over retained
  routes, Settings areas and HUI sessions.
- Session rows use the reference's title/text/aside hierarchy. Running sessions
  show its animated glyph; waiting and error sessions show attention indicators.
  Ownerless idle PI sessions do not invent an avatar or status decoration.
  Live health is process-owned and never persisted in the registry; unread
  state is persisted so it survives a gateway restart. A settled background
  session shows the reference accent-colored unread dot until its conversation
  is opened.
- Right-clicking a session row asks for the same **Actions for** menu as the
  row's ⋯ button, in the same place and with the same items and keys, instead
  of the browser's link menu; the row is neither selected nor opened. The phone
  app, which has no secondary click, opens that menu by long-pressing the row.
- A session that created GitHub pull requests shows one state-colored pull
  request mark per PR beside its title (open green, draft gray, merged purple,
  closed red). The marks form a strip whose newest mark sits at the trailing
  edge; when more exist, the next one shows half-visible and faded to signal
  that the strip scrolls. Hovering the title narrows the strip to the newest
  mark so the title and row actions have room; hovering or focusing the strip
  widens it to at most half of the space beside the row actions, so the title
  keeps the other half, and the mouse wheel (or a swipe on touch) scrolls through every PR.
  It returns to the newest mark once pointer and focus leave. Hover or keyboard focus
  opens a card directly below the mark (above it near the viewport bottom) with
  `owner/repo#number`, the state, title and the Markdown description. The
  pointer can move from the mark onto the card and scroll a long description
  without it closing; activating the mark opens the PR on GitHub in a new tab. PRs are
  detected only from a `gh pr create` (or create-pull-request tool) result in
  the live transcript; state and text come from the shared GitHub previews (`gh api graphql`), cached
  in memory and never persisted. Unconfirmed PRs render neutral, never guessed.
- Sessions linked to Jira Cloud work items show a Jira mark in the leading status
  column (aligned with child status glyphs; live attention/running status wins),
  colored by status category. Hover opens a card with the key, type, status,
  summary and a scrollable Markdown description; clicking opens Jira. The
  session menu offers "Create Jira work item…": the default project from
  Settings → Integrations → Jira is preselected but changeable, the parent defaults to the
  utility model's pick from open parent-level items, and the summary and
  description are drafted by the utility model; new items are assigned to the
  connected account by default. Edits are never overwritten by
  the draft. "Link Jira work item…" links an existing item: it lists recently
  viewed work items and searches Jira by key, pasted URL or summary text.
  Once a session is linked, those two items are hidden; the sidebar menu's
  "Open in" and "Copy" submenus gain the latest linked item.
  Settings → Integrations → Jira walks the operator through creating an Atlassian
  API token; HUI verifies it and keeps it server-side only.
- Agents suggest a follow-up task with `suggest_task` only when the operator
  asked for one ("let's add a follow-up for this"), when they found a serious
  defect in passing, or when the current task needs a follow-up that cannot or
  should not be done in this session — and they discuss it with the operator
  first unless asked. Small nits, style, naming, polish, refactors, missing
  docs, tests or coverage and vague code smells stay inline or in prose, never a
  card. Unlike OpenClaw's instruction prompt, a card describes the problem
  (what happens, where, evidence) and a proposed fix only when one is known;
  otherwise the fix reads "Not known yet". The open session draws one folded
  *Suggested task* row per pending suggestion at the end of the transcript,
  oldest first, so every row reads at once and the newest sits nearest the
  composer; a flag in the session header counts them. Opening a row expands it in place: directory, the problem
  and the proposed fix as Markdown (OpenClaw's problem/fix anatomy), Copy and
  Dismiss. *Start in a new session* creates a session in that directory whose
  first turn is the problem plus the fix, or a request to confirm the root
  cause first; its arrow menu, as in OpenClaw, also offers *Start in a new
  worktree* (same, in a fresh Git worktree) and *Start in this session*; *Create Jira task* opens the Jira dialog prefilled from the card. With the Software Factory preview on, the card also offers *Start Factory task*, which opens the New Agent Lane modal prefilled from the card and leaves it pending until the lane has started, then resolves it the way a started card is resolved. Either action resolves the card. Cards live only in gateway memory
  and disappear on restart.
- Settings → Integrations → GitHub shows the gateway's GitHub CLI account.
  *Connect GitHub* runs `gh auth login --web` on the HUI machine and shows the
  one-time code (with Copy) and a link to `github.com/login/device`, following
  OpenClaw's device-code layout; once GitHub confirms, the section turns
  Connected. Without `gh` on the gateway's PATH it shows "GitHub CLI required"
  with an install link instead of a sign-in button. The token stays in gh.
- Settings → Integrations → Datadog lists the orgs Datadog link previews read
  through, each a `pup` session name (empty: pup's default session) and the
  host its links use (default `app.datadoghq.com`), with *Connected* or *Sign
  in needed*. **Add org** opens a dialog with the Datadog site preselected
  (`app.datadoghq.com`; the other public sites in the list, *Other host…* for
  any Datadog host) and the org name, which suggests pup's logins for that site.
  Adding an org pup has no session for starts *Sign in*: `pup auth login` runs on the HUI machine and opens the browser there,
  the section waits with *Open sign-in page* and *Cancel*, then turns the org
  Connected. *Remove* forgets the org in HUI; pup keeps its session. Without
  `pup` on the gateway's PATH the section shows "Datadog CLI not found" with an
  install link. Tokens stay in pup, in its own files rather than a system
  keychain, so the orgs can be given to a worker; a session signed in before
  that reads *Sign in needed*, and `hui doctor` lists each org with no session
  in HUI's own directory (report only, since the sign-in runs in a browser).
- Link previews and cards (GitHub, Datadog, Slack, X) appear on the latest user
  message and the latest assistant message only; older messages keep their
  links and look nothing up, so a long session does not query GitHub for its
  whole history.
- Chat messages unfurl GitHub repositories, pull requests and issues (URLs or
  `owner/repo#N`) as cards after the message, at most three per message like
  Slack: PRs show state, title, description snippet, author and diff stats;
  issues show state, labels and comments; repositories show description,
  language, stars and forks. Facts come from the same `gh` logins as PR badges:
  the active account, then each other signed-in account for what it cannot see;
  without one the card still links to GitHub and says why there is no preview.
  Lookups made together, cards and badges alike, share `gh api graphql` calls of
  up to 25 items.
  Hovering a PR card shows its full description in the PR badge hovercard.
  Settings → Appearance → Chat → *GitHub link previews* turns embeds off.
- Chat messages unfurl Datadog links as cards after the message (after GitHub's,
  at most three per message, like Slack). A share link (`/s/…`) shows its title
  and graph from the public share page and needs no org. A dashboard link that
  points at a widget (`tile_focus` or `fullscreen_widget`) shows the widget's
  title, org, dashboard and time range, and a graph Datadog draws for it with
  the link's time range (the past hour when it has none) and template
  variables; a dashboard link without a widget shows its title and
  description. Dashboard links try the Datadog orgs of their host in the order
  of Settings → Integrations → Datadog; a card says when no org fits, when the
  dashboard is not found and when an org's session has ended, with **Sign in**,
  which runs the same sign-in as Settings and reloads every card once it
  succeeds. Clicking a graph opens the media viewer. Settings → Appearance →
  Chat → *Datadog link previews* turns the cards off; drawing a widget makes
  Datadog keep a snapshot image at an unguessable link, as its own sharing does.
- The session multiplexer follows OpenClaw 2026.9.5: columns contain vertically
  stacked panes. Drag a sidebar session to any pane's left/right edge to add a
  column, top/bottom edge to add a row, or center to replace that pane's session.
  **Open in split pane** in another session's row menu adds that session beside
  the focused pane, and is disabled for a session already open in a pane; a row
  dropped on an edge still adds whatever session it carries, even one already
  shown. The preview uses the original 30% edge bands and half-pane indicator.
  The chat header offers no view or split control, only **Close session pane**
  on the focused pane. Pointer or keyboard focus selects the pane and route.
  Each view retains its transcript, composer, draft, queue and detailed stream.
  Column and row dividers support pointer resizing, arrow keys (2%, Shift 5%)
  and Home/End (15%/85%). Layout, focus and weights are browser-local, not registry
  data; the URL identifies the active session. A session's address or another
  link to it focuses the pane that already shows it, and only a session no pane
  shows takes the focused pane's place. Below 1100px only the active pane
  is visible, with the other panes still mounted; sidebar selection changes focus.
  Any pane can close without stopping its runtime or remounting survivors.
- Existing chat panes can be repositioned by dragging their header
  or move handle. Edges relocate the pane into a column or stack; center drops
  swap both panes. Self-drops and cancellation do nothing. Pane identity,
  cached views, drafts, scroll and streams survive moves;
  the moved pane keeps focus. Arrow keys on **Move panel** provide a keyboard
  path beside neighboring panes. The layout persists in the existing browser
  format. Moving is desktop-only, like edge splitting; narrow screens retain
  the active-pane presentation and do not expose an unusable drag handle.
- The **Work pane** (after AgentsInTheCloud's) sits to the right of the chat
  panes and shows the Work views of the focused conversation: its terminals and
  its browser view, its Files views (see *Files*), its VS Code view (see
  *VS Code*), its Diff views (see *Diff*), its Artifacts view (see *Artifacts*) and its Side chat (see *Chat* below),
  each a kind registered through one contract
  (`src/lib/work-pane.ts`). Each conversation has its own pane; moving
  focus to another chat pane or conversation switches the contents. One view is
  visible at a time, chosen from a tab strip (icon, title, close; drag or
  Alt+Shift+Arrow to reorder, Arrow/Home/End to move, Delete to close). The **+**
  menu launches views (Ctrl+Alt+Shift+T / ⌥⇧⌘T new terminal, Ctrl+Alt+Shift+B /
  ⌥⇧⌘B browser, Ctrl+Alt+Shift+F / ⌥⇧⌘F a new Files view, Ctrl+Alt+Shift+C /
  ⌥⇧⌘C VS Code, Ctrl+Alt+Shift+D / ⌥⇧⌘D a new Diff view, Ctrl+Alt+Shift+O / ⌥⇧⌘O Artifacts)
  and reopens running terminals whose tab was closed; with nothing open the pane
  lists the same launchers with their shortcuts. A launcher that cannot act says
  why in visible text (the browser tool turned off) and, when a setting changes
  that, links to its
  Settings section, which opens scrolled to it with a little room (`--space-6`)
  above its heading. The VS Code launcher is always available; its view explains
  what it needs on first open (see *VS Code*). Closing the last view (its tab's close button or Delete, or a view
  that removes itself, such as a terminal ended from its menu) hides the pane just as **Hide Work pane** does: the
  chat returns to full width, a maximized pane is restored, narrow screens return to the chat and focus left in the
  pane moves to the composer; showing the pane again lists the launchers. Only that removal hides it: a pane loaded,
  restored or switched to without views stays as it was. **Hide Work pane** (Ctrl+Alt+Shift+P / ⌥⇧⌘P) collapses it to a rail
  with one button per open view; its left edge resizes with the pointer or the
  arrow keys (Shift for larger steps, Home/End for the limits), keeping at least
  420px for each chat column side by side: the pane yields width down to its own
  320px minimum, and when even that does not fit (say three split chats) it shows
  as its rail until the operator expands it anyway or a view is opened, then at
  its minimum with the chat columns narrower. While the pane is open the chat
  splitter keeps the same 420px per column: the columns share the room by their
  weights above it (closing a column rebalances the survivors rather than leaving
  one at 320px), the divider stops where a column would drop below it, and when
  420px each does not fit the columns share the room equally, down to the usual
  320px. **Maximize Work pane** (header button beside **+**, Ctrl+Alt+Shift+M / ⌥⇧⌘M) lets the pane take the
  whole content area beside the sidebar, for a full-size terminal, browser, Files editor or VS Code: the chat
  columns are hidden but stay mounted (streams, scroll and drafts survive; no view is re-created and no terminal
  replays) and the views refit to the new size. While maximized, the narrow layout's panel selector shows above the
  pane, listing the chat panes, the open Work views and the launchers: choosing a chat pane restores the chat beside
  the pane, choosing a view switches to it. **Restore Work pane** (the same button and shortcut) or hiding the pane
  also restores. Escape is not bound to restoring: it keeps going to the terminal or VS Code that has focus, and
  elsewhere in the pane moves focus to the panel selector (it never stops the hidden chat's turn). Maximized is per
  conversation and desktop only; narrow screens, already one panel at a time, ignore it. Escape inside the pane returns focus to the chat and never
  stops the agent's turn. Below 1100px the pane is a full-screen destination: the
  panel selector lists the chat panes, the open Work views and the launchers, and
  **Back to chat** or Ctrl+Alt+Shift+P returns. On a phone the chooser sits in the
  conversation's own header, in place of its title, so a chat spends one row on
  that header instead of two; the Work destination keeps the chooser in a row of
  its own, because the chat header is out of sight there. Hidden views stay mounted, so terminals
  and pages keep their state across tab switches, collapsing and focus changes,
  for the three most recently focused conversations that have views; a view of
  an older one reconnects (a terminal replays its snapshot) when shown again.
  Open/closed and maximized state, width, views and the active view are browser-local
  (`localStorage` `hui.work-pane.v1`, keyed by session id); unknown kinds and
  malformed records are dropped on load, and a removed conversation's record
  goes with it. Layouts saved before the Work pane load without loss: their
  terminal and browser panes move into their conversation's Work pane and the
  chat panes, splits and tabs stay as they were.
- **Work pane shortcuts** are one scheme: Mod+Alt+Shift plus the initial of what
  they open (⌥⇧⌘ on macOS, Ctrl+Alt+Shift elsewhere): **T** new terminal, **B**
  browser, **F** Files, **C** VS Code ("Code": ⌥⇧⌘V is Paste and Match Style), **D** Diff, **O** Artifacts,
  **P** to show or hide the pane and **M** to maximize or restore it. They are listened for on the document in
  the capture phase, so they work from the composer, inside a terminal and inside
  the Files editor (CodeMirror's own Alt chords, ⌥⌘G go to line and ⌥⌘\ indent,
  never include Shift). The VS Code view is a cross-origin frame: while focus is
  inside it every key, these included, belongs to VS Code; click the tab strip
  or the chat to use them again. Each one is shown where it acts (launchers,
  **+** menu, rail and toggle tooltips, `aria-keyshortcuts`). The table and the chords it avoids live
  in `src/lib/work-shortcuts.ts`, whose test fails if a binding lands on one.
  Plain ⌥⌘/Ctrl+Alt letters are not used: Apple's standard keys take ⌥⌘T
  (toolbar), ⌥⌘F (search field), ⌥⌘V (apply style), ⌥⌘W (close all windows;
  Safari: Close Other Tabs) and ⌥⌘C/D/H/I/M; Chrome takes ⌥⌘B (Bookmark Manager),
  ⌥⌘F (search the web), ⌥⌘I/J/U/P/N; Safari ⌥⌘B (Edit Bookmarks) and ⌥⌘L/U;
  Firefox ⌥⌘F/R/U and its developer tools ⌥⌘I/K/C/E/M/J/Z, and Ctrl+Alt+R/X/Z
  on Linux and Windows; GNOME takes Ctrl+Alt+T before the page sees it, KDE and
  Xfce Ctrl+Alt+L. With Shift only ⌥⇧⌘Q (log out) and ⌥⇧⌘V (Paste and Match
  Style) are standard on macOS, so the scheme skips Q and V; W stays out because
  Safari's Close All Windows is ⌥⇧⌘W. Terminal programs bind no Ctrl+Alt+Shift
  letters (Emacs and readline use Ctrl+Alt letters, which reach a terminal as
  Meta+Ctrl).
  Chrome lets a page cancel every accelerator except new/close tab or window,
  reopening a tab and tab switching (`IsReservedCommandOrKey`); Firefox reserves
  only its `reserved="true"` keys. On Windows layouts with AltGr, Ctrl+Alt is
  AltGr: a chord that types a character there (AltGr+E → €) stays text, one that
  types nothing is the shortcut. Sources: Apple HIG *Keyboards*
  (developer.apple.com/design/human-interface-guidelines/keyboards), Chrome
  keyboard shortcuts (support.google.com/chrome/answer/157179) and
  `chrome/browser/ui/browser_command_controller.cc`, Safari shortcuts
  (support.apple.com/guide/safari/cpsh003, ibrw1039, ibrw3ceda9e7), Firefox
  `browser/base/content/browser-sets.inc` with `browserSets.ftl` and the
  DevTools shortcut list (firefox-source-docs.mozilla.org/devtools-user/keyboard_shortcuts),
  GNOME/Ubuntu keyboard settings (help.gnome.org/gnome-help/keyboard-shortcuts-set.html).
- Settled user messages expose copying in the original context-menu position
  (right-click or keyboard context key/Shift+F10), not an extra footer action.
  Assistant responses retain the footer copy button. Settled user-message
  footers reveal **Rewind** on hover or keyboard focus, matching OpenClaw; the
  session header does not duplicate that action. Rewind remains available while
  a turn is running and stops that work before changing branches. Activating it
  acts immediately: HUI resolves that visible message against PI's real append-only
  entry tree, moves the active leaf to the point before the selected user
  message, removes that message from the active transcript and restores its
  full text to the focused composer for editing. The abandoned branch remains
  recoverable from PI's tree. In a bot's chat a rewind keeps the bot and its
  OptChat memory, which then holds only the kept branch (the abandoned branch is
  forgotten by the memory, and stays stored in Durable); a rewind before the
  chat's first message clears it. The transcript is the whole active branch (PI's,
  or a Durable conversation's history since its latest `/clear`): a
  compaction appears as a divider with its expandable summary and never hides
  earlier messages. On PI, rewinding inside the window the summary kept
  verbatim keeps that summary on the new branch instead of compacting again,
  and while it compacts the divider shows it live in place of the working
  indicator, messages sent wait in the queue until it ends, and Stop cancels
  it. A Durable session keeps Durable's semantics: its manual and background
  compactions run beside the conversation, which stays idle, so messages are
  sent at once and a run carries on below the live divider; a manual one has
  its own Cancel on that divider, and a fork holds only the history up to its
  point. A failure or cancellation stays visible with its reason until the
  next turn. `/compact [focus]` and the
  context meter's Compact now start one. Continue invokes PI's native
  prompt-free continuation primitive; only when the branch already ends with a
  completed assistant response does HUI send an explicit continuation prompt.
  A finished reply in a Durable session offers **Fork from here**, which first
  asks where the fork works. In a Git checkout the dialog offers **New worktree**
  (the default: a separate checkout on a new branch from the checkout's HEAD,
  suffix `<title>-fork` unless typed; uncommitted changes stay behind) or
  **Same checkout** (both sessions edit the same files). Outside Git, or on a
  remote worker, it forks into the same folder. Durable then copies the history
  up to that reply into a new conversation, which opens at once as a new session
  in the same group, titled `<title> (fork)`, on the source's model and
  reasoning. The source keeps its history and any run in flight. The copy starts
  unpinned and read, without an icon, Jira links or OptChat. A
  failure keeps the dialog open with its reason and removes a worktree it had
  made. A reply followed by its tool calls, a bot's chat and sessions still on
  PI offer no fork.
- Markdown code fences retain the reference's reveal and word-wrap controls,
  and their info string may carry optional attributes after the language:
  `filename="path"` (or `title`), shown in the block's header instead of the
  language, `showLineNumbers` for sticky line numbers, `highlightLines="3,4-6"`
  (or `highlight`) for 1-based marked lines, `wrap` to start wrapped,
  `maxHeight="320"` to limit the block's height and scroll the code inside when
  taller (a positive number with unit px, rem, em, vh, dvh, svh, lvh, vw, vmin,
  vmax, ch or pt; a bare number means px; `%`, zero, negative values, `calc()`
  and unknown units are ignored), and `copyable=false` to hide the copy button.
  Keys are case-insensitive, kebab-case and snake_case spellings are accepted,
  flags given an empty value keep their default, whitespace around `=` and
  range hyphens is accepted, an attribute-only info string works, and unknown
  attributes are ignored. HUI labels the header with the filename, else the
  language's friendly name, else the raw tag, else `code`; it colours
  TypeScript/JavaScript, JSON, Bash and Python with its own syntax tokens while
  other languages stay plain text, and renders blocks over 100,000 characters
  (after newline normalisation) as plain text without colour tokens. `text`,
  `md` and `markdown` fences never fold; other blocks fold to seven lines
  unless `maxHeight` is set or a highlighted line lies past the seven-line
  preview, highlighted lines stay visible, and a scrolling viewport in any
  Markdown surface is a focusable region with an accessible label. Copying
  remains a confirmed clipboard operation with a retryable failure, and the
  copied text never includes line numbers or the fence's trailing newline while
  preserving intentional trailing blank lines. All HUI copy actions prefer the
  Clipboard API and fall back to a temporary native selection when HTTP/LAN
  origins cannot access it. The latest assistant copy action remains directly
  reachable on touch layouts without a preparatory tap.
- Markdown pipe tables render semantic column headers and inline formatting,
  honor column alignment, and scroll horizontally inside a keyboard-focusable
  viewport on narrow screens. Fenced Markdown remains literal code.
- `session:<id>` in a reply, a full session id or a unique prefix of at least
  eight characters, becomes a chip carrying that session's title and runtime
  status inside a link to `/sessions/<id>`; a click opens that chat in place and
  modified clicks keep native link behavior. A reference no session has, a
  prefix two sessions share and a list that has not loaded keep the text as
  written; inline code and fenced code stay literal. A Markdown link to one of
  HUI's own routes follows the same in-place rule.
- Bare `http(s)`, `www` and email references render as safe links without
  consuming sentence punctuation or adjacent CJK text. GFM task-list items use
  read-only checkbox controls; inline code and fenced code remain literal. The
  transcript renderer follows OpenClaw's `markdown-it` stack for CommonMark
  nesting, block quotes, strikethrough, pipe tables and disclosure blocks. Raw
  author HTML is escaped, remote images remain click-to-open placeholders and
  inline data images are the only image sources rendered directly.
- Fenced `mermaid` blocks render as isolated diagrams through a lazy-loaded
  parser configured with strict security. Fenced `chart` blocks render bounded,
  self-contained Vega-Lite JSON with inline data only; external URL/href fields
  are rejected. Inline `$…$` and delimiter-line `$$…$$` math use lazy-loaded
  KaTeX, while GitHub-style NOTE/TIP/IMPORTANT/WARNING/CAUTION blockquotes become
  semantic callouts. Invalid rich blocks fail inside their own surface and never
  replace the surrounding response. An isolated
  bare HTTPS X/Twitter status URL becomes a rich-post facade; it contacts X only
  after explicit user consent. Labeled links, inline URLs and unsupported X URLs
  remain ordinary safe links. An isolated canonical HTTPS Slack message or
  channel permalink becomes a static link card in either participant's message;
  HUI neither authenticates to Slack nor reads private content. Raw SVG and
  generic iframes remain escaped.
- Transcript images (inline data images, image attachments and presented
  images) and rendered Mermaid diagrams or charts open in a full-screen viewer
  on click, Enter/Space or the embed's expand control. The viewer zooms with the
  wheel, pinch, buttons or `+`/`-`/`0`/`1`, pans by drag or arrow keys, and
  offers Copy image (PNG), Save (the original image, or SVG for diagrams) and
  Copy source for diagrams. Modified clicks keep native link behavior.
- Read and command activity rows use the original manual disclosure anatomy.
  Commands retain their full input in the expanded terminal while the row uses
  the original bounded, shell-aware preview. Tool output copying uses the
  context menu; HUI does not fabricate a workspace-file or side-panel action.
- A `codemode` call is one card: its row names the tools the script called
  (`read ×3, bash`), with a **failed** badge for a failed script or **N failed**
  for calls that failed in a script that completed, and the wall time once it
  ends. Expanded, it shows the script with JavaScript colours, one row per call
  in call order (status, tool, one-line arguments, duration, error under it)
  and the output the model got, without PI's "Script completed / Wall time"
  header, script errors in error colour and a **Full output** file reference
  when PI cut the output. The calls fill in live while the script runs and
  never appear as tool rows of their own. Settings → Tools → Codemode turns the
  tool off for every session from its next request; it is on by default.
- An Automation task sends a prompt or runs a codemode **script**. The task form's
  **Task kind** picker switches between *Prompt* and *Script*; *Script* replaces the
  prompt field with one monospace field for the script (1–20000 characters), and a
  script task's prompt stays empty. A script run executes in the gateway's codemode
  sandbox with two tools, `tools.bash` (in the task's session directory) and
  `hui.prompt(text)`, which sends at most one prompt (1–20000 characters, refused
  rather than cut short) once the target session is idle and the run is checkpointed.
  A script that sends nothing delivers nothing and spends no model turn: its run
  completes with what it printed as its output and Run history reads **No prompt
  sent**, where a delivered one reads **Prompt sent**. An ordinary session's script
  run finishes at dispatch, not when the model settles. A command's whole process
  group is ended and awaited when the run ends, except a child that leaves that
  group (`setsid`, daemonizing), a group whose leader's pid the kernel has since
  given to another process, and platforms without process groups; nothing is
  promised past the gateway's own life. With Settings → Tools → Codemode off a script
  task cannot be made or rewritten, and one already stored cannot be run, and the
  refusal says so — pausing it still works, so a script task never has to keep
  firing. A gateway that restarted after a script run produced its prompt never runs
  that script again.
- A conversation of more than 50 rows opens on its latest 50, under **Show
  earlier messages**, which adds up to 50 rows before them without moving what
  is on screen; **Scroll to latest** goes back to the latest 50. An activity
  trail draws its step rows only when its disclosure opens, and a closed trail
  draws none at all, so a stretch with sixty-four calls draws the same summary
  as one with four. This keeps a long session or a bot's chat quick to open on
  a phone.
- The activity between two messages is one always-visible compact **activity
  trail**: one WAI-ARIA disclosure per stretch of activity between messages,
  never a card and never two. A plain `<button>` carries `aria-expanded` and
  `aria-controls` over a sibling steps region, so no interactive control ever
  nests inside another; the button carries the chevron and, while the stretch
  is live, the breathing H mark and the rolling
  `<hui-working-label>` working status the chat would otherwise draw on a
  separate row below it, in a polite `role="status"` region
  (`aria-live="polite"`) whose accessible name is **Agent activity: <label>**
  and which wraps only the working label, never the ticking clock or counted
  kinds, beside the newest running call's own phrase when that differs
  (**· Running npm test**), the ticking clock and the counted kinds. The
  separate working indicator row is suppressed while the newest row is a live
  trail and its phase is a running tool, thinking or working; a writing turn
  and the memory phases keep that row, since no trail says what they are doing,
  and a trail whose working status stays on that row names the newest running
  call itself (or **Thinking…** / **Working…**) with the live shimmer and no H
  mark. Once the stretch settles the button reads what it did: **Thought for
  <time>** for thought alone with a measured span, **Reasoning** for thought
  with no clock, **Worked for <time>** for work with a measured span, **Used N
  tools** when nothing measured one, and **Run details** for an empty stretch,
  followed by **· counts** (up to three kinds in canonical order, **1 edit, 1
  read**, then **+N**); a clock is never invented. A failed call or error marks
  the button itself with a danger pill, **failed** or **N failed**, so a
  failure is never hidden behind the fold. Up to three deduplicated references
  the calls' own data proved sit in a sibling chips row under the button — a
  file the call names as its own path opens in Files, the pull requests and
  issues its output printed read **PR #580** / **Issue #12** in a new tab, and
  a session only where a call wrote an explicit `session:<id>` opens that chat
  — with no sources toggle and no empty footer: a stretch that proved none
  draws no chip row, a file under a temp root earns one only when the
  conversation itself works there, and a path no call proves stays plain text.
  Because the chips row is a sibling of the button rather than inside it,
  clicking a chip or the row's own padding never toggles the fold. Only the turn's latest stretch is live,
  and only while at least one of
  its items is still unsettled; every item reporting completion settles it.
  Only the last still-running step counts a live clock — even when a settled
  step follows it, as a parallel call that finished first — from its own start
  when it carries one, else the latest start or end the other steps proved,
  else the turn's start; a live total is the sum of its steps' spans capped at
  the wall time since a known turn start, or that wall span alone when no step
  measured one, so two parallel calls never double it. An earlier stretch stays
  a settled receipt while a later one runs, and a turn's start is only known
  when this page watched it begin. Opening the fold draws, inside one body, the
  attributed **Models** list right above the **Steps** region — and nothing of
  either while the trail is closed, so a closed trail draws no model row, no
  mini step bar and no step row at all. The Models list appears only when the
  transcript attributed work to at least one model (never a fallback to the
  page's current selection, which only names a model that already worked):
  each model's header row shows its provider mark (or its name's first letter),
  name with a HUI tooltip, four-bar effort meter from the highest level its
  steps attributed, role word — the live verb while the model still runs, the
  past-tense word once settled — and its summed time — with, directly visible
  under it, a proportional colored mini step bar (one segment per step, growing
  with its measured span and colored by its kind, named **<model> steps**) and
  a facts line of provider, step count, tokens and cost when its own entries
  measured them, and its effort word when an attributed level named one. No
  extra click is needed to see a model's timeline and facts: opening the trail
  reveals them with Steps. Directly below the Models list sits one capped
  (`min(420px, 58vh)`), focusable (`role="group" aria-label="Steps"`,
  tabindex 0) scroll region that lands at its newest work and holds one row per
  step in transcript order: its kind icon (the reader's own tool emoji or icon
  file when set), the first non-empty line of reasoning clipped to its row, an
  error's words, or a call in the tense its status calls for (**Read
  fixture.txt**, **Running a codemode script**), the call's own meta, its
  attributed model's provider mark, its measured duration and its Done, Failed
  or running mark. A row opens only its own body — the reasoning as the
  transcript's Markdown with its measured metrics, an error's alert, or that
  call's own tool card with its Copy output — and closing the fold closes every
  step body under it. Escape closes the innermost open step body first — the
  focused step's body when the reader is inside one, else the last open one —
  restoring focus to that step's toggle, and closes the fold after that,
  restoring focus to the disclosure button; a closed fold leaves the key to the
  page.
  Once the stretch settles the live working status element leaves the page, so
  the settled announcement is the trail's one `role="status"` polite live region:
  it announces the stretch once as **Worked for <time>, 1 read, 1 thought, 2
  steps** (or **Thought for <time>, 1 step**, **Worked, …** when nothing was
  measured), announcing nothing while it runs. Nothing behind the trail is blurred (no `backdrop-filter`), no control
  carries a native `title`, a phone width drops the repeated kind counts and a
  narrow trail drops the model role word instead of scrolling sideways, coarse
  pointers get full-size targets, and reduced motion turns every shimmer,
  spinner and transition off.
- The desktop transcript has OpenClaw's left conversation-position rail: one
  marker per visible user/assistant message, a bounded text preview, current and
  visible-position feedback, and click/keyboard jumps. Collapsed activity is not
  indexed. Arrow keys and Home/End browse without scrolling the conversation;
  Enter/Space jump, Escape returns focus, and Tab leaves the rail. Long rails
  scroll independently without dropping markers, and a marker above the drawn
  rows brings them in from its message before it jumps. Jumps pause live auto-follow;
  **Scroll to latest** restores it. The rail is hidden when the transcript is
  too narrow/short or lacks the original left gutter, including mobile layouts.
  This is browser-only presentation; PI transcripts and the API are unchanged.

---

## Motion

HUI moves in one language, and the surfaces that used to jump arrive instead.

- **Seven tokens, one source.** `openclaw-reference/base.css` defines the easings
  `--ease-out`, `--ease-in-out` and `--ease-spring`, and the durations
  `--duration-instant` (60ms), `--duration-fast` (100ms), `--duration-normal`
  (180ms) and `--duration-slow` (300ms). Every `transition` and `animation` in the
  stylesheets `src/styles/motion.test.ts` scans names its easing as one of those
  tokens, or as `linear` or `steps()` where a shimmer or a stepped reveal is
  deliberate, and every `transition` takes its length from a duration token. A
  loop keeps its own speed: a 1.45s skeleton or a 2.4s breather is a designed
  pace, not chrome. The guard enforces this and that every animated keyframe is
  still defined, so a rename cannot silently stop a loop. Two sheets still carry
  their own easings and join the language once the parallel change that owns them
  lands: `dashboard.css` and `chat-run-status.css`.
- **The pinned OpenClaw snapshot stays verbatim** except two sheets the motion
  work had to reach: `base.css` names one duration for the theme reveal's group
  and its image, because Chromium otherwise ends the transition at the group's
  250ms default and clips the circle at two thirds, and `select-picker.css` adds
  the list's arrival. `manifest.json` records both as excerpts, with their source
  hashes, and `reference.test.ts` holds the counts.
- **Reduced motion is a still page, not a broken one.** A universal reset under
  `prefers-reduced-motion: reduce` collapses every animation and transition to
  0.01ms, so nothing loops. What each looping indicator then shows is its still
  state: a spinner keeps a static ring, a shimmering label keeps its plain ink, a
  pulse dot holds full opacity. An indicator never freezes into something that
  looks broken or disappears.
- **A fold moves both ways and stays lazy.** Opening a fold — the activity
  trail's Steps region or the card of calls it holds — draws its body with a
  short rise and fade. A `<details>` fold closing plays that motion back over
  the body before the fold closes, through the Web Animations API, so the body
  is on screen for the close it is animating; a fold that cannot play — no Web
  Animations, a page asking for reduced motion, a body the page is not painting
  — takes the browser's own toggle and closes at once. The activity trail's own
  Steps fold hangs off a disclosure button rather than a native `<details>`, so
  it closes at once with no toggle to race a live redraw. A closed fold still
  draws no body, no step rows and no step bodies, and the keyboard's click takes
  the same path.
- **A widget card eases to the height its widget reports** instead of jumping,
  including when the widget is promoted to full screen, and a card whose widget
  has not reported yet keeps its placeholder height.
- **A modal box arrives** — transparent, a few pixels down and slightly smaller,
  settling over 180ms with its backdrop fading behind it. It does not animate on
  the way out: every HUI view unmounts the box at `close()`, so the close is
  instant. A browser without `@starting-style` keeps today's instant box, and so
  does reduced motion.
- **The picker's list arrives instead of blinking**, on both the library's path
  and HUI's fallback, with a slight rise and scale over 100ms. Its exit is the
  library's: both paths take the menu out of layout the moment it closes, so
  there is no state left to animate, and the close stays instant.
- **A theme change is one circular reveal.** The recolour paints inside
  `document.startViewTransition` with `theme-transition` on the root, so the new
  theme grows out of the middle of the window over 300ms rather than cutting. A
  browser without that API, a page asking for reduced motion, and the boot paint
  all recolour directly; a second change during a reveal applies at once and plays
  its own reveal, the browser having skipped the first.

---

## Usage reporting

Usage follows OpenClaw's reporting layout with HUI's recorded data:

- Reporting range offers Today, 7d, 30d, 90d, 1y and All, inclusive start/end
  dates, and Local or UTC calendar days. It opens on 30d. Changing the range
  reloads the report; a failed read keeps the previous report and its range
  visible with Retry. Refresh never clears a successful report while loading.
- The report covers the current recorded histories of local sessions, including
  archived sessions and subagents. Shared history inherited by forks counts once,
  not once per copy. Dates come from recorded message timestamps, never session
  update times. Remote, unreadable and undated history is identified as a gap.
  The page always explains that remote workers and provider billing are
  outside this report, beside how many histories it read and how many sessions
  are registered. Diagnostics and bot lifetime spend retain their separate
  ledger-based totals.
- Durable also records spend outside the entries: compaction summarization, model
  calls made from inside a tool, and imported history its entries do not carry.
  When any is recorded, the page states its tokens and recorded cost beside the
  range, labelled as all recorded time because the store keeps no date for it.
  It stays visible for a cost-only amount, an empty range or a session search.
  A failed ledger read marks coverage as partial rather than implying zero.
  The ledger and its history boundary are read together so a concurrent reply
  cannot be mistaken for spend outside the entries.
  It is never folded into the ranged totals or the chart. Legacy PI compaction
  records do carry usage and count on their own day.
- A headline meter states the range in one card: its token total and recorded
  cost estimate, the change against the same window's earlier half when it has
  one, the session count and the average tokens per day, its token figure
  travelling to its new number rather than jumping to it, then one stacked bar
  over the four token types with a row for each — its tokens, its share of the
  range and its own change. Every figure is text on the card, so nothing is
  hover-only, and the bar's parts and the ratios below explain themselves in
  HUI's tooltip. Three thin meters carry the counts that have a real whole:
  priced records, cache reads as a share of input tokens, and errors as a share
  of messages. The change column is left out of the rows when the earlier window
  recorded nothing to compare with. Missing or invalid prices show Unpriced, a
  recorded numeric zero remains $0.00, and a mix of priced and unpriced calls
  labels cost as partial. HUI never adds external session cost reports to PI
  estimates or presents either as a provider bill.
- The chart and a model donut share a row on wide screens and stack on narrow
  ones. The donut names the five biggest models and the rest as one slice, its
  centre holds the token total, and each legend row filters the page the way a
  ranked model does. Pointing at a slice names its model with its tokens and
  share, and so does its legend row, which adds what pressing it does, so a name
  the row truncates stays readable. The rest of the models keep one neutral
  slice rather than a colour another model already uses.
- Usage switches between tokens and recorded cost. Token bars can show the
  input, output, cache-read and cache-write shares. Empty days remain visible as a
  quiet baseline; a period with usage but no price is unpriced rather than free.
  Pointing at or focusing a bar opens a card naming its period, each model that
  period recorded with that model's tokens and recorded cost, then the period's
  own tokens, recorded price, type split and record count. The model list stops
  at six with a count of the rest. A short bar keeps a square top, so its height
  stays readable. Selecting a bar selects its period and offers **Show
  only <period>**; narrowing the report is explicit, so exploring the chart never
  changes the range. The chart draws one bar per day up to 32 days, per week up to
  32 weeks, and per month beyond. Its bars keep the colours the meter's rows use
  for the same token types.
- Overview cards show recorded messages, tool results and the average tokens and
  average recorded cost per usage record; the meter above already carries the
  error, priced-record and cache shares.
  Ranked model, provider and tool lists use the same period, and a model or
  provider names its share of the range's recorded cost. A further list names the
  days whose messages failed most often. Unknown model/provider labels stay
  unknown rather than being guessed from the session's current model. Overview
  cards and the ranked lists fill their rows: a card stack takes its column count
  from how many cards it draws (the four overview cards make four columns) and
  narrows to fewer columns on smaller screens, so no last row trails off with a
  single card.
- Every hover or focus detail on the page opens HUI's own tooltip, never the
  browser's. Time zone and Sort sessions use HUI's selector, like the app's other
  choices, never the browser's popup.
- A range of at least 60 days also draws a daily calendar: one cell per day of
  the last 52 weeks, shaded by that day's tokens, with the same hover detail and
  day selection as the bars. Days outside the range stay empty rather than being
  drawn as zero. It is a pointer affordance, marked decorative for assistive
  technology; the bars and the date fields keep every one of its actions
  reachable by keyboard.
- The page hands out what it shows: **Daily CSV** downloads the ranged daily
  counters and **Sessions CSV** the ranged session rows, titles included.
- A plain-text search narrows sessions by title, identifier or recorded model and
  updates all displayed summaries and charts. A ranked model or provider also
  applies that search, so a ranking is a way into its sessions. Sessions sort by
  recent activity, tokens or cost, with unknown prices last. At most 50 rows draw
  initially; Show more reveals the next page. Each row states when it was last
  active and can open its conversation.
- Each session row with recorded usage offers **Investigate**: the gateway starts
  a new session in that history's project whose first turn carries the row's
  recorded totals, its models, tools by readable output, cache shares and
  costliest days beside the median and up to three cheaper histories in the same
  project, and says that this report holds no message content. The method comes
  from HUI's bundled `cost-investigation` skill, invoked by the first turn and
  expanded in place; when the operator turns that skill off, the same method is
  written into the prompt instead. It asks for each
  driver to name its cheaper mechanism — context, model and effort, structure
  that holds for every session, or a skill for recurring work — for the
  changes to be split into this session and every session, and for up to three
  follow-ups recorded as suggestion cards the operator can start: a lint, test
  or check, a skill for recurring work, a refactor of the service that forced
  the extra turns, or that service's `AGENTS.md`. The histories'
  created pull requests, taken from create calls and the URLs their results
  reported and never from a URL merely viewed, group into a **Cost by pull
  request** card, most expensive first, with the same action for the sessions
  behind one. A session that created several pull requests counts under each and
  the card says so. A target HUI already explained says **Investigated** and its
  action opens that report instead of starting a second one, even after the range
  changes. A target the range does not hold starts nothing, a failed
  start leaves the report and its range as they were, and the new session opens
  in HUI titled `Why was "<name>" expensive?` in the history's own group.
- A first read shows a skeleton, and a read that has not answered after six
  seconds says so and offers **Cancel**; cancelling keeps the last report and
  leaves a stopped first read distinct from an unavailable one. No matching data,
  partial data and read failures are explicit: an empty range offers **Show all
  time** and a failed read offers Retry. Controls work with the keyboard and fit
  phone widths. No provider credentials, prompts,
  message bodies, tool arguments or tool output enter the usage response.
- The gateway keeps one range-independent scan per time zone and answers range,
  zone and filter changes from it, so those interactions stay responsive on a
  large session list. Recorded activity reads only appended entries; safely
  added sessions reuse the histories already counted, while changes that may
  reassign history require a full read. Refresh always requests a full read,
  including when an incremental read is in progress. An interrupted conversation
  read contributes no partial counters to the cache. A compaction ending updates
  activity, so its spend appears on the next read without a manual refresh.

---

# Part 2 — Session ownership

**HUI owns the sessions.** The OpenClaw shape is a
gateway that owns sessions plus a UI that talks to it; HUI is both.

## Why this is now possible

pi ships an SDK, and its own docs name the use case: *"Build a custom UI (web,
desktop, mobile)"*.

```ts
import { createAgentSession, SessionManager } from "@earendil-works/pi-coding-agent";

const { session } = await createAgentSession({ sessionManager: SessionManager.inMemory() });
session.subscribe((event) => { /* text_delta, tool_execution_start, … */ });
await session.prompt("…");
session.steer(text);      // queue while streaming
session.followUp(text);   // deliver when it stops
session.messages;         // history
session.isStreaming;
session.sessionFile;
```

There is also `pi --mode rpc`, a JSONL protocol over stdin/stdout described as
being "for embedding the agent in other applications, IDEs, or custom UIs".

So a session no longer has to be a tmux pane running a TUI. It can be an object
HUI holds, with events HUI streams to the browser.

## Installed gateway

HUI ships a local npm archive with compiled CLI/server/SDK worker, built web
assets, themes and its lockfile as `build/package-lock.json`, which remote workers
install from. npm installs the archive from `package.json` alone, ignoring that
lockfile, so `package.json` pins every PI package at its locked version; other
dependencies resolve within their ranges.
Production uses Node directly;
Vite and the desktop launcher remain source-development tools. `hui gateway`
provides start/stop/restart/status/logs and foreground run; `hui ui` opens or
prints the existing gateway URL without starting another process. The default
binding is `127.0.0.1:4173`. `HUI_GATEWAY_HOST` and `HUI_GATEWAY_PORT` configure
startup/restart defaults (also inherited by the desktop shell); explicit CLI flags
win. Invalid environment defaults are rejected before stopping a gateway.

`hui completion <bash|zsh>` prints a completion program that asks the installed
CLI for candidates (`hui __complete <words…>`), so the words offered are the
words `parseCli` accepts and never a list a release could leave behind. The
command and flag table is one module both read, so a new command is valid,
validated and completable in one edit; a flag the CLI validates also offers its
values. Both programs are installed into a writable installation prefix
(`share/bash-completion/completions/hui`, `share/zsh/site-functions/_hui`) by the
npm postinstall and the Nix package, and an operator can source them instead.
They only print candidates: completion never writes state, starts a gateway or
calls a model.
`--allow-host <name>`, repeatable, and `HUI_GATEWAY_ALLOWED_HOSTS` list the extra
host names accepted in the `Host` header, which is what a reverse proxy fronting
the loopback gateway needs. Both are persisted with the binding while a gateway
is restarted or updated. `allowHosts` in `gateway/config.json` is read on every
start, with `"tailnet"` resolved to the Tailscale DNS name; a malformed file
refuses startup. Without
configured defaults, restart retains the previous binding. A specific IP or Tailscale binding is explicit;
wildcard exposure is refused. The UI still has Full Access and no login.

Lifecycle control uses a separate loopback socket with a random private token,
instance identity and serialized CLI operations. State/logs live in HUI's
`gateway/` config subdirectory. A stored PID alone is never enough to authorize
a signal. Normal stop/restart refuses work a restart would lose: active turns
and questions of sessions on PI's SDK worker, booting runtimes, follow-ups HUI
still holds, open terminals and in-flight mutations; `--force` explicitly
interrupts them. A Pi Durable run does not block: Durable resumes it when the
gateway reopens its store, and a tool call the stop cut short reaches the model
as an interrupted result rather than running twice. Shutdown waits for the
owned process to exit before replacement, preserving the one-writer boundary.
Restart preserves registry/transcript files and Durable's in-flight work.

`hui update --from <trusted local.tgz> [--sha256 <digest>]` stages a managed
release, probes it against disposable HUI/PI state, then selects it atomically
and restarts an idle running gateway. An update refuses an unresponsive gateway
and one whose active sessions, terminals or mutations a restart would interrupt;
`--force` explicitly interrupts them and replaces a gateway that cannot answer,
ending it by signal when necessary. Failure restores the previous selection
and gateway; `--rollback` is handled by the original installed launcher. A
stopped gateway stays stopped. Update metadata and retained releases live under
`$XDG_DATA_HOME/hui/updates/<installation-hash>` (default `~/.local/share`). They
do not change the HUI registry or PI transcript/config formats. After a successful
update, HUI keeps only the current and previous releases and deletes every other
staged release. It logs what it deletes and any deletion that fails, which never
fails the update. Source-linked, Nix-store and Homebrew installations must use
their owning update workflow.
`hui update` resolves the latest stable release in the public GitHub repository
using GitHub's public API, downloads its bounded archive and SHA-256
sidecar, and reuses that transaction. API reads carry the operator's token when
one is available (`GITHUB_TOKEN`, then `GH_TOKEN`, then `gh auth token`), so a
shared network's anonymous 60-an-hour limit does not block updates; the token is
sent only to `api.github.com`, never along a download's storage redirect, and
without one the reads stay anonymous. `--check` is read-only. Releases must have a
matching stable tag, package version and checksum; no automatic downgrade occurs.
Tag-triggered CI validates and publishes the archive and checksum. A missing or
inaccessible release is reported explicitly, never treated as up-to-date.
`hui update --nightly [--check]` uses the rolling `nightly` prerelease instead.
CI runs the full checks on every `main` commit, stamps the package as a
prerelease of the next patch (`X.Y.Z+1-nightly.<UTC commit time>.g<sha7>`) and
replaces that prerelease's single archive and checksum. A nightly installs
whenever it differs from the running build, so asking for it is the explicit
opt-in to leave stable; a plain `hui update` returns to stable once a stable
release is newer than the installed nightly. The browser updater stays on the
stable channel.
While the app is visible and online, HUI checks for releases on opening and
hourly. A non-modal banner announces a confirmed newer stable version and opens
the existing update dialog through **Review update**. Checks never install,
restart or call a model. The gateway shares an hourly in-memory cache across
tabs, including unsuccessful checks; an explicit check bypasses its freshness.
Background failures stay quiet. Dismissing a banner hides only that version
until reload; a different version can appear. No host task or persisted setting
is added, and source-development servers do not query GitHub automatically.
There is no npm publication or boot-service registration in this iteration.
Browser and package proof is in `e2e/package.browser.md` and `e2e/update.browser.md`.

### A gateway carries a name (2026-11-11)

A gateway can be named, and every client sees that name. It is the operator's
label for one gateway, saved as `name` in HUI's own settings beside the profile
fields (the current gateway's Edit dialog in Settings → Gateways) and reported on
`GET /__hui/health`, so a client that keeps several gateways can tell them
apart without knowing each machine's path, port or hostname. Empty is the
normal state of a fresh install and means the hostname of the machine the
gateway runs on, falling back to `HUI` when the machine reports none; the
effective name is computed per read and never written into the saved setting,
so renaming the machine renames an unnamed gateway. The name is presentation
only: it changes no PI configuration, credential, session or transcript, and
About shows it beside the runtime facts it already lists. Choosing among saved
gateways is not part of this change.

### A device keeps a list of gateways (2026-11-11)

A client remembers the gateways it has used. The browser keeps a list under one
`localStorage` key: an address and the name this device shows for it — the one
typed when it was added, else the name the gateway gives for itself — plus when
this device last reached it. The gateway that served the
page is the current one: it is named by its own `GET /__hui/health`, and it is
never stored, renamed or removed, because the list is about the others. Adding a
gateway asks that address for `GET /__hui/update` with `x-hui: 1` — the one route
a gateway answers cross-origin, carrying a version, a job id and its own name,
never user data. An address that answers that handshake is stored under the name
typed in the dialog, or the name in the answer when that field is empty; one
that refuses, hangs or answers with something else shows HUI's own wording in
the dialog and is not stored. The stored name is this device's own label: a later
reach refreshes when the gateway was last seen, never what it calls itself today.
An address with no scheme means `http`, a query, fragment or credentials are
refused rather than dropped, and duplicate addresses collapse into one row.
Corrupt or absent storage reads as an empty list. A refusal names what it can
tell: an address on `127.0.0.1` or `localhost` that answers nothing says that
those names mean the device running the app, so a gateway on another machine
needs its own address, and an `http://` address the browser would block from an
`https://` page is refused with that reason instead of being probed at all.

Adding and editing use one dialog with a name and an address. **Add gateway**
opens it empty. Every row has **Edit**: a saved gateway's name and address are
both editable, and a rename that does not move the address needs no handshake,
so a gateway that is down today can still be renamed. Moving a saved gateway
to another address probes it first and refuses one already in the list. The
gateway serving the page is the current one, so its Edit fixes the address to
where the page came from and saves only the name, which every client that
connects sees.

Switching navigates: the page opens the chosen gateway's own address, so
everything on screen afterwards belongs to that gateway, with that gateway's
sessions, settings and name. **The list travels with the switch**: the chosen
address carries this device's rows in its fragment, which the page it opens
saves and drops from its own address, so the gateway it left is one tap away and
no address has to be retyped. A fragment never reaches a gateway or a log, and a
phone hands its shell the plain address and keeps its own chooser instead. A
saved gateway this page cannot reach reads as offline, with Retry, and it is
kept rather than dropped: a gateway that is down today may be the one this
device wants tomorrow. The list is presentation only — a per-device shortcut —
and changes no PI configuration, credential, session or transcript. The sidebar
footer shows the current gateway's name and opens the list, whose **Add a
gateway…** opens that same dialog in place.

### Appearance belongs to the device that shows it (2026-11-16)

Every control on the Appearance page is kept by the client, not the gateway: the
style, the theme, the color mode, the accent, the interface, chat-prose and
terminal fonts, the text size and the chat preferences (message width,
the send shortcut and the two link-preview switches). They live under one
versioned `localStorage` key on the web and in the desktop app's page, which is
the same store, and a phone's WebView keeps its own per app install, so a phone
needs no work to join in. A device that stored nothing starts from HUI's
defaults: the gateway's old values are not copied into it, so everyone resets
once. The desktop app's native window chrome follows the mode this device chose:
the page reports it and the shell keeps the last one in its own `userData`,
because the window's background is painted before the page loads. Nothing asks
the gateway what appearance to use.

The **style** is the page's first choice: HUI, today's look and the default, or
Grok, a proof of concept. A style changes type, geometry and label voice and
never a color, so the palette, surfaces, accent and theme stay as the device set
them. It is device-only like the rest: a stored record without one, or with a
style this build does not know, reads as HUI, and the key and version are
unchanged. Choosing Grok also writes the two font settings it pairs, Space
Grotesk for the interface and Geist for chat prose, because the typefaces are
inline properties no stylesheet can set; leaving Grok for HUI hands a font back
to HUI's default only if it still holds Grok's value, so a face chosen since
stays, and a face chosen before Grok is not remembered. A settings file never carries a
style, so the look `hui doctor` exports names none.

The reason is the same one that keeps Text size off the iPhone: one gateway
serves many screens and people, and a preference about how a screen looks is the
screen's. Two clients on one gateway must be able to disagree — a light laptop
beside a dark desktop, a large text size on a phone and a small one on a
monitor — and a value in `settings.json` cannot say which client it is for. It
is also where the iPhone's text size argument already pointed: the app draws at
the phone's own type size instead of reading `textScale` from the gateway,
because a setting the phone's user cannot see or change there is a setting
imposed on them. A tool's own mark and icon stay on the gateway, in `chat`:
their files live in its config directory, so every device that draws a tool call
reads the same maps. `hui doctor` reports a `settings.json` that still carries
the moved keys and rewrites it without them under `--fix`; before dropping them
it exports the look alone — theme, color mode, accent, the typefaces, the
terminal font and the text size, never the chat preferences — to
`desktop-appearance.json`, which HUI's desktop app applies once to a device that
never stored an appearance of its own and then marks consumed, so the look
someone already had is not silently lost.

## Ownership

Two stores, with one writer each:

| What | Owner | Where |
|---|---|---|
| Groups, names, which tool, cwd, HUI's own metadata | **HUI** | `~/.config/hui/sessions.json` |
| The conversation itself | **pi** | `~/.pi/agent/sessions/<cwd>/*.jsonl` |

HUI does not reimplement transcripts. It asks pi to resume a session file.

The available model catalog combines HUI-managed built-in connections with PI's
custom providers. Settings → Models offers **Connect a provider**, which opens a
five-step wizard: the brand list (OpenAI, Claude, OpenCode Go, Mistral), that
brand's sign-in methods, the provider-owned sign-in, one model from the
provider's catalog, and a check of that model. Each brand groups its account or
API-key methods, and a subscription method names what it grants: **ChatGPT
account** gives the Codex models, Calls with GPT-Live and usage limits, while
**ChatGPT account · all GPT models** gives every GPT model OpenAI lists with no
Calls and no usage limits; **Claude Pro / Max** signs in with the Claude
subscription. The sign-in step shows the flow the gateway is running: a browser
page with **Open sign-in**, **Copy link** and **Use manual entry** for the
callback address that did not load, or a code with **Copy code**, its remaining
minutes (from the provider's own expiry) and the warning to continue only when
the sign-in was started here. Which flow starts is decided by the page's own
address, not by which machine runs HUI: a page served from `localhost`,
`127.0.0.1` or `[::1]` gets the browser sign-in, because only then can the
provider hand control back to it, and any other address — a phone, another
machine, or this Mac reached by its network name — starts the provider's code
flow; **Use a code instead** restarts a browser sign-in with it. A sign-in the
gateway no longer holds — it restarted, or the read after starting it failed —
says **This sign-in session ended** and offers **Try again** or **Choose another
method** instead of claiming to start. When the provider confirms, the wizard
says **Account connected**, preselects one model and offers **Check model**,
which asks that
account for a real one-word reply through its own runtime and ends on
**Connection verified** with the measured latency or on the failed check with
the next thing to try. A verified model fills the empty primary and utility
roles and never replaces a saved choice; **Start chatting** opens New Session.
Leaving the model step — closing, checking or choosing another method — saves
the model it holds and never an empty selection: a new connection saves exactly
that one, while a provider that already had models keeps every one of them and
may add the tested one, unless its catalog is empty. A failed model save keeps
the dialog on that step with its error, and a refresh that fails after the write
is reported on its own, never as a failed save. Added cards load quota
independently and expose multiple models in a collapsed searchable dropdown.
Disconnected cards show only sign-in, not quota or model controls. The model
dropdown shows per-model context/output limits,
and provider-reported subscription quota/reset windows where supported. Built-in
credentials and selections live in the HUI-owned `providers/` directory under
its XDG config root; adding or removing them never rewrites PI configuration.
HUI-managed providers support up to 20 named accounts in explicit priority order.
New logins add accounts; reconnect targets exactly one existing account. Model
selection remains shared by the provider. Each account has its own credentials,
quota display and removal action. Account headings prefer the email reported by
Codex OAuth credentials or Claude’s OAuth profile, falling back to the stored
label when unavailable. Emails are display-only: accounts with the same email
remain separate. OpenCode Go API-key connections show their reported 5-hour,
weekly and monthly limits. Their connection dialog requires a name and explains
below the input that OpenCode does not report an account name or email. Reconnect
prefills the existing label. Every provider's sign-in offers an optional label
for the account, used when no email is reported; OpenCode Go requires one.
Mistral API-key connections show their reported API
and Vibe Code monthly allowances, the included amount and a pay-as-you-go note,
with the plan (EDU) shown as Student. Subscription/usage status and all reported
hourly, weekly, monthly and model/feature-specific limits stay visible per
account, including reset times. Only a plan the connection reports appears, on one
line with the usage status and the checked time, and HUI never infers a plan, a
subscription, a renewal or a billing state from stored credentials. SDK requests use the first ready account;
quota/rate-limit rejection before any output moves to the next account, bounded
by one attempt per account. Partial output, tool calls, aborts and unrelated errors
are not replayed. Cooldowns persist across workers/restarts; reported reset times
or Retry-After are respected, with a one-minute retry cooldown when unavailable.
The highest-priority ready account is reconsidered for every new request.
A HUI selection overrides only the matching provider; an empty HUI model list
selects nothing. Remaining PI models follow the operator's `models.json`
provider/model selection using the `model-name` extension's rules. The catalog
itself follows pi.dev: HUI refreshes its own copy of the upstream model list in
the background for providers that hold a credential, so a model released
upstream appears without a HUI release. For HUI-managed providers whose own model
list HUI knows (OpenCode Go), HUI also replaces the pi.dev display name,
context/output limits and cost of matching models with the provider's own and
persists the merge in the same store; pi.dev still decides which models exist. A
new model is never selected for the operator. HUI owns three model roles over
that catalog: **primary** starts normal sessions, **fallbacks** (`models.fallbacks`,
with `models.fallback` mirroring its first entry) is an ordered fallback list—background
runs (subagents, bots, routines, Factory lane leaders) automatically fail over stickily through healthy
entries on quota, long rate-limit or subscription errors without duplicating prompts,
while interactive sessions pause with a 1-click switch to the first healthy fallback,
an inline model picker, or auto-resume at the reset time—and **utility** runs cheap,
fast, tool-free calls for concise (3–6 word, at most 60 character) new-session names
in the prompt's language, generated worktree branch names and `/btw`. `retryAttempts`
configures provider retry count on the same model. These settings never rewrite PI files.
For Pi Durable runs, HUI coordinates upstream provider resilience across every session
in the gateway: pre-output rate limits respect `Retry-After` and shared provider
cooldowns while replacing the chat's "Working…" indicator with live countdown status
(transitioning after 10 minutes to a slow-probe paused state); upstream AI gateway or
proxy disconnects pause all sessions targeting that provider and run one shared reconnect
probe backed off up to 10 minutes (continuing every 10 minutes), waking every paused
session as soon as either the probe or any manual session call succeeds; quota
exhaustion fails fast without blind retries; and resuming uses Durable's prompt-free
`{ type: "continue" }` primitive without injecting synthetic user turns.
**Local model servers.** Custom PI providers may live on a machine that is off.
Settings → Models → Model providers contains a folded **Local model servers**
group; opening it lists each custom provider (a HUI-managed connection with the
same id wins) as a compact row with its reachability. Each row saves one operator
start command, an optional health URL and a ready timeout (default three
minutes) in HUI's `providers/local-providers.json`. Start is always manual and
runs the command once as the gateway's user with stdin closed; HUI never starts
or stops a machine because of traffic. The health check uses the saved URL, else
the provider's `baseUrl`; any HTTP answer except 502, 503 and 504 is ready, and
no endpoint leaves the result Unknown. While a start is running, a model request
for that provider waits and its chat shows **Waiting for <name> to start…**; a
failed start fails the request with its reason. PI's base URL and credentials
are never returned to the browser.
Each provider row opens a **Metrics** dialog for HUI's own measurements of its
completed model requests: prefill (time to first token and an estimated prompt
tok/s that includes queue and prefill), decode tok/s over the generation span,
the cache hit share of the prompt with its read and write counts, token counts,
averages and a recent trend. The composer's context ring opens the latest
request's decode speed and time to first token with the same prefill, decode and
cache detail, and a finished turn's own metrics line carries both. That sample
reaches the composer as the session stream's measurement and in the snapshot an
opened stream, or one that cannot replay from what the page holds, starts from, so
a page that attaches after the request completed still shows it; the snapshot
carries no sample when nothing was measured. The last 5,000 samples
persist in HUI's `model-metrics.jsonl` (mode 0600); older PI SDK-worker sessions
are not measured.
The same page saves the **default reasoning** new sessions and bots start on:
PI's levels from Off through Maximum, or **Use PI default** (the default), which
follows PI's own `defaultThinkingLevel` at the runtime. A model that supports
fewer levels is sent the closest one it has. New Session starts on this level,
and a session created without one (a suggestion) takes it too;
HUI's Ultra is a session's own delegation mode, never a saved default.
**Subagent routes** are a fourth, operator-named part of that block: each route
names a model (and optionally a reasoning level), and a session spawns a subagent
on one by name instead of a model id. See
[Session-born subagents](#session-born-subagents) for the contract.
Settings → Models → **Add route** opens a modal with an empty, focused Name,
Description, Model and Thinking. The model starts on the available primary model,
or the first available model; thinking starts on **Inherit parent**. Nothing is
created until **Add route** saves a valid, unique name. Cancel or Escape discards
the draft and returns focus to the action; Escape in an open picker closes that
picker first. While saving, the form cannot be edited or dismissed. A failed save
keeps the draft for retry and adds no route. Saved routes appear as compact rows
with their name, description, model and thinking level, plus **Edit** and **Remove**.
**Edit** opens the same modal prefilled with that route's values. Changes stay in
the draft until **Save changes** succeeds; a rename replaces that route rather
than adding another. Cancel or Escape leaves the saved route unchanged and
returns focus to its Edit button. A failed edit keeps the draft and the original
saved values. Editing works at the 50-route limit and can preserve a model that
is no longer available. Adding still needs an available model and stays disabled
at the 50-route limit.
Missing or malformed PI selection files preserve the normal available catalog; see
`docs/api.md` for empty-list and default-model semantics.

PI is the only session runtime. The native Claude Code CLI runtime was removed;
Claude models remain available through PI's Anthropic provider. Registry records
that still name another runtime fail closed with an error instead of being
resumed as PI.

## Shared terminals

Appearance → Typography includes a separate terminal font with editable local
family names and Nerd Font suggestions. The preference persists as `fontTerminal`
(default: JetBrains Mono), applies to open panes without restarting the shell,
and falls back to a bundled monospace font when unavailable on the browser device.
Nerd Font icons (Private Use Area and IEC power code points) always render from a
bundled Symbols Nerd Font Mono face placed after the chosen font, so prompt icons
work in the browser and the desktop app whether or not the local font matches.


**New terminal** in the Work pane's **+** menu (Ctrl+Alt+Shift+T / ⌥⇧⌘T), or
its terminal launcher in the pane's empty state, opens a new interactive
shell in the session's directory/worktree, without calling PI; each terminal
is its own tab, so a launch adds one rather than reusing an open shell. The
chat header has no terminal button. Closing a tab hides the terminal without
ending its process; the **+** menu lists running terminals without a tab
under *Running* to reopen them. **End terminal** in the view's ⋯ menu
explicitly terminates the shell and its descendants and closes its tab. On
narrow screens the panel selector switches between chat and terminal while
preserving hidden views.

A conversation on a remote worker has its terminals on that machine. The PTY,
its replay and the **terminal** tool stay here: the gateway runs the worker's own
connect command (Settings → Workers) in the PTY, so the shell the operator types
into is the one on that machine, and it is told to change to the conversation's
directory once it starts. That needs a connect command that opens a shell by
itself, like `ssh host`; one that only runs the command it is given, such as a
`docker exec -i` or `kubectl exec -i` prefix, shows its own error in the pane and
needs a shell appended. A worker's terminal does not need HUI connected to that
worker's host, because it uses the same command HUI connects with.

HUI owns these PTYs and their bounded in-memory output, separately from PI's
RPC/SDK and transcripts. Browser reload and disconnection preserve shell state
while the gateway runs. Gateway restart does not: stale panels report unavailable
and require an explicit new terminal. Ordinary gateway stop/restart/update refuses
active terminals; a forced stop cleans them up. Removing a conversation also ends
its terminals. No tmux dependency, automatic shell recreation or durable terminal
log is introduced.

The HUI-owned **terminal** tool follows OpenClaw's `list`, `read`, `input`,
`resize`, `close` contract and shares exactly the operator-opened PTYs of the
calling conversation. Other conversations, including subagents, cannot access
them through this tool. `input` is exact text/control input, not a shell-command
wrapper; successful submission does not mean the command has finished. Reads are
bounded ANSI-stripped output replay, not screenshots or an emulated screen grid.
The existing Full Access contract applies, without a new approval surface.

Gespenst (`@gespenst/core`, Ghostty's VT parser in WebAssembly) renders the
terminal: it parses and paints in a dedicated worker with WebGL2, falling back to
Canvas 2D, so heavy output and scrolling leave the page's main thread free.
`@lydell/node-pty` owns the shell; `ws` carries input/output/size changes.
Output streams as raw binary bytes written straight into the emulator, and the
replay buffer appends in time proportional to each chunk, so heavy output
(builds, logs, full-screen programs) costs neither JSON encoding nor re-copying
the buffer. A terminal view never refits its grid while the Work pane hides it
(a collapsed pane or the narrow chat destination), and it resizes its PTY only
once a measurable size has held for 150 ms and its grid actually changed. Before
a width change reaches the shell, the reflowed line under the cursor (normally
the prompt) is cleared, so the shell's redraw does not leave a broken copy.

The terminal follows HUI's theme: background and text from the pane, the accent
for the cursor and selection, and an ANSI palette solved for that background:
the hues of Gespenst's default palette on dark themes and GitHub Light's on light
ones, each color moved in lightness until it reaches 4.5:1 on the pane (3:1 for
the dim neutral, while the neutral that matches the background stays as it is). Changing the theme, mode or accent recolors open
terminals at once. Scrollback keeps 10,000 lines; a scrolled-back view keeps its
place while output arrives and offers **Jump to bottom**, typing returns to the
prompt, and a view at the bottom follows new output. OSC 8 hyperlinks and plain
http(s) URLs open in a new browser tab on click; other link schemes are ignored.
Mouse selection copies with ⌘C (Ctrl+Shift+C elsewhere), including over plain
HTTP; ⌘V, Ctrl+Shift+V and, off Apple platforms, Ctrl+V paste (bracketed when
the program asks). On touch screens a drag scrolls (full-screen programs with
mouse reporting receive it as wheel input), a tap focuses the terminal and opens
the soft keyboard, and a key bar adds Esc, Tab, a Ctrl latch (one tap for the
next key, a double tap to lock) and the arrow keys; it also shows below 1100px.
A Work view in the background never takes keyboard focus; a terminal takes it
only when the operator launches it.

These dependencies and the additive browser-local terminal metadata (now the
Work pane record) were authorized with the shared-terminal feature; Gespenst
replaced Ghostty Web with the owner's approval (2026-10-09). PI configuration
and HUI's durable registry format remain unchanged.

## Managed browser

HUI gives agents a dedicated browser through the HUI-owned **browser** tool,
modeled on OpenClaw's managed `openclaw` profile. The machine a session runs on
launches one Chromium-family process (Chrome, Brave, Edge or Chromium,
auto-detected — the Chromium Playwright's `npx playwright install chromium` put
under `~/.cache/ms-playwright` or `$PLAYWRIGHT_BROWSERS_PATH` included — or an
absolute executable path) with its own user-data directory under
`$XDG_CONFIG_HOME/hui/browser/profile`, or under the worker's data directory when
the session runs there. It never attaches to, reads or drives the operator's own
browser, windows, cookies or passwords. Each machine's browser keeps its own
profile, so a login made from a session on a worker stays on that worker.

**Mirrored state, if the operator asks for it.** Settings → Tools → Browser →
*Mirror browser state* (off by default) makes the browser on this machine and
the browser on a worker start from what the other one holds: cookies, and each
visited origin's localStorage and IndexedDB — the whole state a login can live
in, except the service-worker caches the network rebuilds — are captured as
pages are used, merged by newest value, and seeded into the next browser that
launches. The document is per worker
(`$XDG_CONFIG_HOME/hui/browser-mirror/<worker>.json`, mode 0600, and the
worker's own copy beside its profile): a login made on a worker therefore
reaches this machine, and one made here reaches every worker. State only ever
travels through this machine, so two workers never share with each other; a
document is dropped with its worker. Signing out on one machine does not sign
out the other, since a missing cookie cannot be told apart from one never set.
These documents hold live credentials: mirroring is the one thing HUI writes on
a worker on purpose, and it is off until the operator turns it on.

**An origin allowlist, if the operator sets one.** Settings → Tools → Browser →
*Allowed origins* (empty by default, so agents may browse anywhere) lists the
pages the managed browser may reach: `example.com`, `example.com:8443`,
`https://app.example.com`, or `*.example.com` for subdomains only. An agent's
`open`, `navigate` or history move onto a page outside the list is refused
before a tab goes there, with an error naming the list. A link, redirect or
popup that leaves it is stopped, its tab left on `about:blank`, and the reason
appears in the tool result that follows and in the live view's action; a popup
that committed its document before HUI attached to it is checked where it
landed, and `tabs` marks it `blocked: not in the allowed origins` until that is
reported. A local
file is refused while a list is set, and a private, loopback or link-local
address needs its exact host: a wildcard never covers one. The list covers
where a tab's document goes, not the subresources that document loads; and host
names are not resolved, so a name that turns out to point at a private address
after the check is outside this model. A pattern that cannot be parsed matches
nothing, so a typo locks pages out loudly instead of opening them quietly.

**A sequence in one call.** `steps` runs 1–20 `act` steps in order on one tab:
type, click, press, hover, select, scroll and wait, each validated exactly as
`act` validates it, with refs from the latest snapshot. It exists because a
dependent interaction is transient — an open menu, a hover, a selected row — and
one round trip per step loses it, while a flow that takes several actions costs
a model turn each. The result lists each step with what it did, in order; a
failing step names itself and every step that already ran, and a navigation
inside the sequence retires the refs, as any page change does.

**Site secrets, if the operator stores them.** Settings → Tools → Browser → *Site
secrets* keeps values under a name and an exact http(s) origin in
`browser-secrets.json` (mode 0600, separate from `settings.json`, which is
mirrored to workers and echoed by the settings API). The list shows names,
origins and when each was stored — never a value — and Delete removes one. The
agent's `secret` action names a secret and an element ref; the gateway resolves
the element's own frame, refuses unless that page's origin is the secret's, and
types the value with the same CDP input path `act type` uses. Its result and
`details` say only that it typed, where and on which origin, so the value never
enters PI's transcript, a log or the live view. Once typed the value is in the
page, where script on that origin can read it: the origin check keeps it away
from other origins and frames, and is strongest paired with an origin allowlist.
A frame in the same renderer is part of the tab's snapshot: one level of child
frames is read by frame id and hung under its Iframe node, and a ref from inside
a frame carries that frame, so its origin is checked and its field typed into in
place. A frame the browser runs out of process is not inlined, so an embedded
sign-in form it holds still needs a handoff.

**A login can be imported.** The operator imports a file another browser
exported — a Playwright `storageState` document or a bare list of cookies, at
most 4 MiB — by giving its absolute path. A running browser takes the cookies
at once; otherwise they wait in
`$XDG_CONFIG_HOME/hui/browser/pending-import.json` (mode 0600) until the next
launch pushes them once and deletes the file. A session cookie (`-1`) is kept,
one already expired is dropped and only counted, and a merge adds to the cookies
already there without replacing an unrelated one. Only cookies are imported:
`origins` and every other field are ignored, and the report is counts and
domains only, never a cookie's name or value.

It is **headless by default**: no window, Dock icon or focus change, so it never
interrupts the operator. Settings → Tools → Browser can turn the tool off, switch
to a visible window for watching the agent work, set the executable, start or
stop the process, and list open tabs with an on-demand preview captured from the
headless page. Changing the mode or executable stops a running browser; the next
agent action launches it with the new configuration. Turning the tool off removes
it from new or restarted sessions and refuses calls from running ones.

The browser starts lazily on the first page an agent opens and stops once its
last agent tab closes (the next page launches it again), or with the gateway.
HUI drives it over Chrome DevTools Protocol on a private pipe
(`--remote-debugging-pipe`), so no debugging port is opened and the browser exits
when the gateway does. Tabs belong to the conversation that opened them, like
shared terminals; popups join their opener's conversation. Removing a
conversation or stopping its turn closes its tabs, including one an interrupted
call was still opening, and tabs close after 10 minutes without a browser call
from their conversation, so no headless page outlives the work it served.
Agents read pages as accessibility snapshots with
element refs, act on those refs with real input events, and can read text,
console output and screenshots. Page content is untrusted tool output. The
existing Full Access contract applies without a new approval surface; downloads
are disabled and only http, https, file and about:blank URLs open.

**It does not tell a site that a program drives it.** A headless tab answers with
the user agent, client hints and window geometry its own Chrome build reports —
Chromium's headless user agent is replaced, the brands agree with it, and the
window is created at the configured size on a screen big enough to hold it — and
it drives input the way a person does: a pointer that travels to what it presses,
a press that lasts, one key event per character of ordinary text, and a native
`<select>` chosen from the keyboard so its `input` and `change` are the browser's
own, with the value set directly only where the keyboard cannot land it. What
reads a page — element state, boxes, text, the hit test before a click — runs in
an isolated world, so a page can neither observe nor break it. A visible window is
not degraded: it shows what the operator's own Chrome shows, on the operator's own
screen, and only stops reporting the automation flag. This changes nothing about
what a page is allowed to reach: the browser is still HUI's own, with its own
profile, and the origin allowlist still bounds where a tab may go.

While the agent uses the browser, the chat shows a **live preview** under that
browser activity: a card whose head names the agent, the conversation's model
and the browser's status, whose browser window carries an address bar, the live
page and the agent's cursor with a flag naming it, and whose footer names the
agent's latest step beside **Open browser view**. Only the conversation's latest
browser activity carries a preview. It streams while the agent's turn runs and
the preview is on screen, then keeps its last frame; a preview that appears idle
(a reopened conversation, a reload) takes one fresh frame of the tab if it is
still open, and nothing is shown when no page is left to show. A tab waiting for
the operator adds a strip under the page — whose turn it is, the agent's
sentence and **Take over**, or **Open the view** for a tab the operator took —
and the head's badge says whose turn it is. Selecting the page, or **Open
browser view**, opens the conversation's **browser view** in its Work pane (at
most one per conversation; also launched from the pane's **+** menu,
Ctrl+Alt+Shift+B / ⌥⇧⌘B): the same card filling the pane edge to edge, its
live page fitted to the room the chrome leaves, that
follows the agent's tab or watches another of the conversation's tabs (its
**Browser tab** picker) until **Follow agent**, and that offers **Take control**
while no wait holds the tab. Both only watch, except while a tab waits for its
operator: the card's footer says whether the agent waits or was stopped and
offers **I'm done — continue**, and the page itself becomes the operator's to
drive (see below). Frames come from a CDP screencast that runs only while someone
watches and only when the page repaints (at most about ten frames a second).
Headless tabs each get their own window, so conversations never hide each
other's pages. A browser on a worker is not streamed here: its tabs stay on that
machine, no preview or browser view shows them, and what the agent sees arrives
as tool results, a screenshot included (which `present_media` shows in the chat).

**Page content is marked, and the loop is cheap.** Every result that carries
something a page said — a snapshot, `text`, console entries, `get text|html` —
puts it between `--- HUI_PAGE_CONTENT nonce=… origin=… ---` and
`--- END_HUI_PAGE_CONTENT nonce=… ---`, with a nonce minted for that result, so
a caller can tell HUI's own words from a page's even when the page imitates the
format. `get` reads one property (`text`, `html`, `value`, `attr`, `box`,
`title`, `url`, `count`) and `is` checks one state (`visible`, `hidden`,
`enabled`, `disabled`, `checked`, `focused`, `editable`, `attached`), so
verifying an action costs a line rather than a snapshot; a password field's
`value` is refused rather than read, because the operator's secrets are typed by
the gateway and must not come back through the transcript. `snapshot` takes
`selector` to start at one element and `depth` to stop after some levels (marking
where it stopped); `act wait` takes `state` with the selector. A click fails
with the reason when its target is disabled, hidden or covered instead of
reporting success, and a ref whose node was replaced keeps working when exactly
one laid-out element still has its role and name — otherwise it fails as stale
or ambiguous rather than acting on the wrong element.

**What a page keeps is listed without its contents.** `storage` reads the
cookies for the tab's URL (name, flags, SameSite, expiry, size, path) or the
keys of `localStorage` and `sessionStorage` (name and value size). Values are
never read or printed, because a cookie or storage value is usually a session
token and the transcript outlives the tab. A `filter` narrows by name, and an
empty result says so.
**What a page costs is measured, not guessed.** `performance` with
`operation: "metrics"` reads the renderer's own counters (JS heap used and
total, DOM nodes, documents, frames, JS listeners, layout and style-recalculation
counts and durations, and script time as a share of task time) and
`operation: "timings"` reads the document's navigation entry (first byte,
DOMContentLoaded, load, transferred and decoded bytes, navigation type), its
paint marks, the number and weight of subresources, and the five slowest ones
over 500 ms. Counters accumulate from the tab's first performance call, which
the result says; a page still loading says so instead of reporting zeroes.
**A form that only accepts a file can be completed.** `act` with `kind: "upload"`
puts one to ten local files (relative to the session directory or absolute,
each up to 25 MB) into a page's file input, addressed by the ref of the input
or its label, or by a `selector` when the page hides it behind a styled button.
The page's own `change` handler runs, so what the site shows afterwards is the
proof; a directory, a missing file, a non-file element, a disabled input and
several files into a single-file input are refused with the reason.
**A snapshot can say what changed.** `snapshot` with `diff: true` compares the
tab's current whole snapshot with the last one it took in the same document and
returns only the changed lines, marked `+` and `-` with two lines of context,
plus a count (`Page changed since the previous snapshot: 2 lines added, 1
removed.`). A line that did not change keeps its ref, so the conversation can
act straight from a diff; a first diff in a tab, a new document, or a change
too large to match reports that and returns the whole snapshot instead. The
diff is capped at 400 lines, and a page's own `- ` line prefix is separated
from the marker by a space so the two never blur.
**Requests can be watched and kept.** With `network` a conversation can capture
the tab's requests (`start`, then `requests`, `request`, `clear`, `stop`) and
write a HAR for a person (`har` with a path, beside the session's files). The
log keeps method, URL, status, type, size and timing for at most 200 requests,
and credential headers (`authorization`, `cookie`, `set-cookie`, and the like) and
secret query values are `[redacted]` in the log and the HAR, because that
artifact outlives the session. Bodies are not captured.
**A picture can carry the refs.** `screenshot` with `annotate: true` draws a
numbered box on each element the latest snapshot bound to a ref, so the image
and the outline line up: the number is the ref without its `e` (`3` is `e3`).
Only what the capture can show is numbered (the viewport, or the full page), at
most 40 elements, and the labels are removed from the page again before the
call returns, whether or not the capture succeeded. Annotated labels are
pointers, not a new source of truth: the snapshot's refs are.
**Frames are part of the page.** A snapshot reads one level of child frames by
frame id and hangs each under its Iframe node, so a form inside a frame is
visible and its refs work for `act`, `get`, `is`, screenshots and the secret
origin check. A frame the browser isolates in its own process is not inlined;
the snapshot lists the Iframe node and nothing inside it, and that embedded
sign-in needs a handoff.

**A handoff is the operator's turn.** When only a person can continue — a
password, 2FA, a passkey, a payment or a bot check — the agent calls `handoff`
with one sentence saying what to do and waits: ten minutes by default, at most
thirty. That tab is the operator's until they continue. It stays open, the
live view shows Your turn with the message and a Continue button, and every
other agent action on the browser is refused. The browser pane is the page: the
operator's pointer, wheel and keys reach that one tab over the existing
live-view socket — a click is a press and its release, a drag selects its text,
a double or triple click selects a word or line, and a long press opens the
page's context menu. Cmd/Ctrl+C copies the page's selected text to this device's
clipboard, Cmd/Ctrl+V pastes that clipboard into the page's focused field at
its caret, and HUI never echoes the value in a state, action or log. Nothing
else about a
view becomes interactive, and input is ignored once the wait ends. Continue
returns the page as it is then — title, URL and a fresh snapshot — so the agent
acts on current refs rather than guessing whether the human step worked. A wait
nobody answers ends with the tab back in the agent's control and a result saying
the operator may be away; a tab that closes or a browser that stops ends it too.
The chat's preview card carries the same message and opens the browser view
where the operator can act. The operator need not wait for the agent to offer
the tab either: taking it stops the conversation's run once, keeps the tab open
for their own click or paste, and refuses the agent the browser until they
continue, which releases the tab without resuming the stopped run — writing in
chat is how the work resumes.

**A challenge is reported, not retried.** A navigation result — `open`,
`navigate`, `back`, `forward` or `reload` — that finds an antibot challenge
(Cloudflare, DataDome, PerimeterX/HUMAN, Google's `/sorry/`, Akamai, a generic
CAPTCHA) carries `Blocked by antibot challenge (<kind>)` above the page
snapshot, after its own header lines, and `details.antibot` (`{ kind, signal }`)
for a machine to read, so the agent learns the page is a challenge instead of an
empty site. The contract is to hand off once with what the operator must do, or
to read the need from a non-browser source, rather than reload or retry: the
browser keeps the clearance cookies a handoff obtains, and a second block on the
same attempt is reported instead of retried.

No new dependency is added: HUI speaks CDP directly. Browser settings are an
additive `browser` block in `settings.json`; the browser view is a
`{ "kind": "browser" }` entry in the browser-local Work pane record (layouts
saved earlier marked it with `browser: true` and load into the Work pane). PI
transcripts and the registry format are unchanged.

## Web search and fetch

Agents read the web over plain HTTP, through two HUI-owned gateway tools, so
finding and reading a page no longer needs the managed browser: `web_search`
finds pages and `web_fetch` reads one. Both are HUI's own tools, registered
beside the others and listed in Settings → Tool catalog, and neither is a
browser contract: no `/__hui/` route is promised for them.

**Free, keyless sources, and only a measured one is offered.** A search asks
engines that need no account and no key: Bing's RSS endpoint and Bing News over
RSS, Wikipedia's MediaWiki search API and Hacker News' Algolia API. `general`
asks Bing, Wikipedia and Hacker News; `news` asks Bing News; `tech` asks
Wikipedia and Hacker News. A source is offered only while it is measured
returning parseable results from this machine: DuckDuckGo is absent because
both its `lite/` (POST) and its `html/` (GET) endpoints answer 202 with a
challenge page from this host, Google News is absent because its RSS article
links answer a consent interstitial or Google's bot block to a plain HTTP
client, and a source that starts refusing is skipped rather than shipped as an
empty result.

**A search fans out, fuses by rank, and is honest about what it lost.** One
call takes 1–4 queries of at most 300 characters each, a category, and the
filters `site` (a host such as `example.com`, never a pattern, and its
subdomains count), `lang` (two letters, or two and a region), `after`
(`YYYY-MM-DD`; a result no engine dated is kept, since it cannot be shown to be
older) and `count` (1–20, 8 by default). It asks every engine of its
category, for every query, in parallel; each source's parser is total, so a
page it cannot read costs its own hits and not the call. Hits are deduped by
canonical URL and fused with Reciprocal Rank Fusion, so a page several engines
found outranks a page one engine put first, and a result carries its title,
URL, date when the engine stated one, snippet and the engines that found it. A
source that answers 202, 403 or 429 or serves a challenge page — answered as a
200 as often as not — is skipped for 12 minutes; a source that fails twice in a
row with a network or 5xx error is skipped for 2 minutes. The call then answers
from the sources that did answer and names each skipped source with the reason,
including a source that failed in this call without its breaker opening, so a
short answer says why it is short. A repeated search is answered from a
10-minute cache of the last 200 searches without asking an engine, and says
that it was; an answer a source answered with a challenge page instead of its
results, and an answer no source answered, are not cached at all.

**The fetcher refuses this machine's own addresses.** `web_fetch` reads one URL
with the gateway's own HTTP client: 20 seconds, at most 4 MiB read, at most
three redirects, and only `http(s)`; no cookie is ever sent, so a page never
answers as the person reading the conversation. Every hop, the first one
included, is checked against a guard that refuses loopback, private,
link-local, CGNAT, unique-local and cloud-metadata addresses and any name that
resolves to one, with the address it checked pinned into the socket, so neither
a redirect nor a name that later resolves inward reaches a service on this
machine or its network.

**What comes back is the page's prose, not its markup.** The document is
converted to Markdown in TypeScript, main content only: scripts, styles, nav,
header, footer, sidebars, cookie and consent chrome, forms and comments are
dropped, while headings, lists, links (absolute), code fences, quotes and
tables are kept. HUI's own first line carries what HUI computed — the address
that served the page after any redirect, the published date when the page
states one, the size of the copy HUI holds and how old that copy is — and the
Markdown comes back within its budget (`maxChars`, 500–60000, 20000 by
default), saying when the call was cut there. The page's own title is the
page's words, so it travels inside the page's markers above the Markdown and
never on HUI's first line.

**A challenge or a script shell is a verdict, not a retry.** A page that is an
antibot challenge — judged by the same detection a browser navigation uses
(*Managed browser*) — or that is a script shell rather than prose (fewer than
400 characters of prose, and an empty `#root`, `#app`, `__next` or `___gatsby`
mount, a `<noscript>` that mentions JavaScript, or more than three scripts with
fewer than three paragraphs) is reported as such once, naming the `browser`
tool as what reads it. The fetch is
not retried. Any other non-2xx answer — a plain 403, a 429 or a 202 that is no
challenge — is a named `http-status` failure carrying the address and the
status, not a page.

**In-page search reads a cached page.** `web_fetch` takes `find` (1–200
characters) and `count` (1–10 passages): it searches the Markdown of that URL,
kept per session for its 8 most recently used pages (the least recently used
one evicted first), at most 512 000 characters of any one page and 1 000 000
characters of a session, with at most 32 sessions held, and returns only the
matching passages —
each the matching line and the two lines after it, clipped, with its 1-based
line number — so a long page never costs the conversation the whole of it. The
copy kept is 512 000 characters of a page whatever `maxChars` hands back, since
`maxChars` bounds only what one call returns, and a `find` reads that copy. A
URL the session has not fetched is fetched first and then searched, and a
`find` that matches nothing in a copy the cache had to cut says how far the copy
reached rather than claiming the page lacks the words. All page text travels
between the same `HUI_PAGE_CONTENT nonce=… origin=…` markers the browser tool
uses, minted per result: `origin=<host>` for a page, and `origin=web-search` for
a search answer, which mixes engines.

Both caches are the gateway's memory and nothing new is persisted: no new
dependency, no store, and no registry or transcript format change.

## Large tool outputs

A successful top-level `bash` or `read` result longer than 16,384 characters in
a local Durable conversation is stored by the gateway before it is committed,
and the model and the stored transcript carry a preview instead:

- The preview names a handle (`out_` and 16 lowercase hex), the result's
  character and line counts, its first 1,024 and last 1,024 characters, the
  omitted character count, and the `tool_output` call that reads the rest. The
  result's `details.huiOutput` carries `{ handle, chars, lines }`, and the chat's
  read and command cards render **Full output** with the character count,
  linking the stored route.
- Stored text lives under `<durable-dir>/tool-outputs/<conversationId>/<handle>.txt`
  (0700 directories, 0600 files), capped at 4 MiB per conversation with the
  oldest files evicted first and at 256 KiB per result. A handle is readable
  only in the conversation that stored it. A store failure leaves the tool
  result untouched, so a full disk never costs the model output it received.
- Errors, nested calls (a codemode script's tool calls, which keep their
  structured output), non-text content, results within the threshold and
  results past the per-result cap are not spilled. A host that keeps no store (a
  remote worker) never spills, and sessions on PI's SDK worker are not covered.
  The change applies to new results only; stored transcripts are unchanged.
- `tool_output` reads the caller's own stored output: `{ action: "search", handle,
  query, limit? }` finds lines case-insensitively (2–200 characters), returning
  at most 20 matching lines with excerpts and `more`; `{ action: "read", handle,
  offset?, limit? }` returns at most 200 lines or 8,000 characters with
  `nextOffset` and `truncated`. Unknown, malformed or evicted handles, another
  conversation's handle, a worker session and a non-Durable session are refused
  with a message the model reads. `tool_output` is replayed after a Durable
  crash.
- `GET /__hui/sessions/:id/tool-outputs/:handle` serves the stored text as
  `text/plain` inline for the chat's Full output link. Like attachments it
  accepts `x-hui: 1` or a browser-attested same-origin load, refuses cross-site
  callers, answers 404 for an unknown session or handle and 409 for a worker
  session.
- HUI's default prompt tells sessions to read only the lines or range they need,
  to leave `node_modules` and build output alone, to open images only when they
  need to see them, and to use `tool_output` rather than re-running a command
  when a result says HUI stored its output.

## Files

A **Files view** is a Work view (AgentsInTheCloud's term, adopted with the Work
pane) for navigating the conversation's working directory and viewing or
editing a file in it. It combines a collapsible **Files navigator** (a lazily
expanded file tree, a filter, upload, new file or folder) with the selected
file. A conversation may hold several Files views, each with its own selection,
including several views of the same file. **Files** in the Work pane's **+**
menu (Ctrl+Alt+Shift+F / ⌥⇧⌘F) opens a new one; its tab shows the selected file's name
(or *Files*). Closing the tab forgets that view's selection and open folders; a
file's unsaved text stays with its File draft until it is saved.

The root is the conversation's recorded `cwd` (its directory or worktree);
callers cannot name another. Every path resolves through `realpath` inside that
root, so neither `..` nor a symlink reaches outside it: links that point outside
are listed but cannot be opened, and writes never follow them. Git's `.git`
store is not listed. Conversations on a remote worker show **Files are not
available** with the reason, because their files live on that machine; the
gateway never reads its own disk in their place.

Text files up to 2 MB open in a CodeMirror 6 editor themed from HUI's tokens;
it loads on demand, outside the main bundle. Edits save automatically after a
short pause, and the header shows **Saved**, **Saving…**, **Conflict**,
**Not saved: <reason>** (with Retry) or **Read only**. A save names the version it
edited (the content's hash); when the file changed on disk meanwhile — usually
the agent — the save is refused and the view shows the disk version beside a
choice of **Reload from disk** or **Overwrite with mine**, keeping the unsaved
text until then. A failed save keeps it too. The working text and save state of
a file (its **File draft**) are shared by every Files view of that file in the
page, and unsaved text survives a reload in browser storage until it reaches the
disk. Line endings, BOM and a missing final newline are preserved.

Markdown files have a **Markdown display mode**, **Source** or **Rendered**
(HUI's chat Markdown renderer); the mode never decides whether the file is
writable. **Copy Markdown** beside the mode copies the file's Markdown text as
the view holds it, unsaved edits included, and shows **Copied**. Images and PDFs show as previews; other binary files and text over
the limit show their size and modification time with **Download**. A file's
bytes stream both ways, so its size never decides whether it can be opened or
downloaded; only an image or PDF over 64 MiB, which the browser would hold as a
blob, is refused with "That file is too large to preview here."

The navigator refreshes open folders and the selected file when the
conversation's agent turn ends, when the view becomes visible again and on
**Refresh**. The filter searches paths: Git's tracked and unignored files in a
repository, a bounded walk elsewhere. Uploads go to the selected file's folder
(or a folder row they are dropped on) and replace an existing file only after a
confirmation listing each path. The bytes stream to a temporary name beside the
target and replace it only once the whole file arrived, so a cancelled or
failed upload leaves the folder as it was; each upload is at most 2 GB and the
navigator shows its progress and **Cancel upload** while one is in flight.
Files upload one at a time. An upload that stops making progress fails on its own
with an explicit message stating how far it got and whether anything was saved —
that **the folder is unchanged** while bytes are still going out, or that the
upload may have finished and the folder is where to look once every byte is sent —
instead of waiting forever. That deadline bounds progress, not total time: an
upload that keeps sending is never cut off. Deleting a file, link or folder asks
first, listing what goes — a folder with everything inside it, unsaved edits, the
open file — and states that it does not use the trash; the gateway deletes a
non-empty folder only with that confirmation, and never the root. On narrow
screens the navigator is a drawer and the editor takes the full width with a
16 px font, so iOS does not zoom.

The navigator is 260px wide by default and never takes the room that leaves the
editor less than 240px. Its right edge is a separator named **Resize files
navigator**: dragging it, or pressing the arrow keys (16px a press and 48px with
Shift), widens or narrows it, and the browser keeps the chosen width for the
next visit. A name cut short shows its full path on hover or focus.

**File references in the chat.** When the agent names a file in its reply —
an inline code span or a Markdown link whose text or target is a path such as
`src/lib/x.ts`, `./a/b.md`, an absolute path or `~/…`, optionally with
`:line`, `:line:column`, `:line-line` or `#L42` — and that path exists
inside the conversation's Files root, it becomes a link; so does the path
header of a read, edit or write tool card. Prose, fenced code, URLs, user
messages and code that is not a single path (`npm test`, `foo()`, `1.2.3`,
`--flag`, globs) never do, and a path that does not exist, or lies outside
the root, stays plain text. The chat asks the gateway once per render for all
of a conversation's new candidates (`POST …/files/resolve`, the Files routes'
own path rules) and caches the answers in the page; confirming a link changes
only its colour and cursor, so the transcript does not reflow. Missing answers
are asked again after the agent's turn ends. Clicking a link (or Enter on it;
it is a link named *Open src/x.ts at line 42 in Files*) opens that
conversation's Files view in the Work pane — its active Files tab, else its
first, else a new one — expanding a hidden or collapsed pane and, on narrow
screens, switching the panel selector to that view.
A file opens with its folders expanded in the navigator; with a line, the
editor scrolls to it, places the cursor and highlights it (a Markdown file
switches to Source for that). A folder opens expanded in the navigator.
Conversations on a remote worker, and a bot's chat, which has no Work pane,
show no links.

CodeMirror's packages (`@codemirror/*`, `@lezer/highlight`) were authorized
with this feature. The view's selection, open folders and display mode, and
unsaved drafts, are browser-local storage; the HUI registry and PI transcripts
are unchanged.

## Diff

A **Diff view** is a Work view that shows what changed in the conversation's Git
checkout: what the agent just did, and what the branch adds for review. **Diff**
in the Work pane's **+** menu (Ctrl+Alt+Shift+D / ⌥⇧⌘D) opens a new one; like
Files views, a conversation may hold several, each remembering (browser-local,
forgotten when its tab closes) its comparison, picked branch, the *Include
uncommitted* choice, layout and selected file.

The header chooses the comparison:

- **Uncommitted changes**: the working tree and index against HEAD, untracked
  files included (against nothing before the first commit). A view opens on it
  when there are any; otherwise on the previous branch, the default branch, the
  last commit, in that order of availability.
- **Last commit**: HEAD against its first parent.
- **Against the previous branch**: the merge base of HEAD and the branch this one
  is stacked on, for stacked pull requests. HUI looks for it without network
  calls: gh's `gh-merge-base` or git-town's parent for the branch, then its
  upstream when that is another branch than its own remote copy, else the nearest
  local or remote branch whose tip is an ancestor of HEAD (fewest commits
  between), never the branch itself or a remote copy of it. The picked branch and
  how it was found are shown, and a searchable list (ancestors first, with how far
  behind HEAD each is) picks another. Hidden on a detached HEAD or when no branch
  qualifies.
- **Against the default branch**: the merge base of HEAD and `origin/HEAD`'s
  target (else `origin/main`, `origin/master`, `main`, `master`): three dots,
  so commits that reached main later are not shown as removals.

The last two include uncommitted changes while **Include uncommitted** is ticked
(the default). A line under the header names both sides (`merge base with
feature-a 7817169 → feature-b + working tree`) and, when the conversation runs in
a subfolder, that only its changes are shown.

On the left a filterable list of changed files shows each one's status (A, M, D,
R with its old path, C, T, U), its added and removed line counts and the totals;
on the right the selected file's diff, unified, or **Side by side** when the view
is at least 900px wide (narrower, the toggle is disabled and says *Side by side
needs a wider pane*). The list is 280px wide by default and never takes the room
that leaves the diff less than 320px; its right edge is a separator named
**Resize changed files** that drags it between 220px and 640px and takes the
arrow keys, 16px a press and 48px with Shift, and the browser keeps the chosen
width for the next visit. A path cut short shows its full path on hover or
focus. Lines are coloured with the file's CodeMirror language from
the Files editor, hunk by hunk. A rename reads *old → new*; binary files say so;
a patch over 1,500 lines opens collapsed with **Show diff**; a missing final
newline and, in files that mix them, CRLF endings are marked. Clicking the file's
name (or its open button) opens it in the conversation's Files view at its first
changed line, through the same path as a file named in the chat; a deleted file
says there is nothing to open. The view refreshes when the conversation's agent
turn ends (or, if hidden then, when it is shown again), when it becomes visible,
and on **Refresh**. Below 640px of width, and on narrow screens, the list and the
diff take turns, with **Back to changed files**.

Not a Git repository, a missing directory, and conversations on a remote worker
(their files live on that machine) show why instead. The gateway runs Git
read-only (see docs/api.md, *Diff view API*): argument arrays without a shell,
no external diff or textconv programs, no fsmonitor, `GIT_OPTIONAL_LOCKS=0` so it
never takes the index lock while the agent works, a timeout, and caps per file and
per response that it states. Untracked files enter through a temporary copy of
the index; the repository is never written and no hook runs. A branch a request
names must be one the gateway offered.

## Artifacts

The Work pane's **Artifacts** view (at most one per conversation; **+** menu,
empty pane, Ctrl+Alt+Shift+O / ⌥⇧⌘O) gives the operator a live dashboard of
artifacts the agent publishes and keeps updated while working: pull requests
(`pr`), Mermaid architecture diagrams (`mermaid`), interactive HTML/SVG proofs
of concept (`html`), screenshots, videos, audio and files (`media`), Markdown
notes (`markdown`) and external links (`link`).

Agents create, edit in place, show inline in chat, list and remove artifacts
through the `artifact` tool using a stable caller-chosen slug `id` (such as
`pr`, `architecture`, `poc` or `preview`). Calling `artifact` with
`action: "upsert"` and an existing `id` updates that artifact in place,
increments its `version`, updates its timestamp and notifies open session views
over the session stream with lightweight metadata (`ArtifactSummary[]`, without
large HTML/Markdown bodies). Records persist in `~/.config/hui/artifacts.json`
and are removed when their conversation is deleted; HTML artifacts use HUI's
opaque-origin widget sandbox and syntax validation, and media artifacts stage a
fresh copy into HUI's presented-media store on every upsert.

The store accepts an `upsert` only when it meets these rules, and refuses
anything else with a corrective error: an existing `id` keeps its kind; `pr`
requires a GitHub pull-request URL (`https://github.com/<owner>/<repo>/pull/<n>`,
with `http` and `www.` accepted and stored canonical) while `link` takes any
http(s) URL; a `mermaid` artifact must start with a known diagram type (leading
`%%` comments, `%%{ … }%%` directives and closed YAML front matter are skipped;
parsing the diagram stays in the renderer); a second `id` may not repeat a live
artifact's URL — GitHub pull and issue URLs compare as `owner/repo#n` with
owner/repo lowercased and `www`/http/trailing paths ignored, other URLs as their
`new URL` form — nor a media file's bytes (each media record carries its file's
SHA-256, and an older record without one is hashed from its staged copy on first
compare). Ids starting with `factory-` belong to the Factory mirror, and the
agent tool refuses to upsert or remove them. The operator's removal tombstones
the id (`removed` in `artifacts.json`), so no upsert can recreate it while the
conversation exists; the agent's own `remove` leaves no tombstone and frees the
id, URL and file again. The 30-artifact cap is shared by agent and mirror, and
the mirror skips a record whose copy a duplicate or the cap would refuse.
Records already stored in `artifacts.json` are grandfathered: they load as they
are and only new upserts are validated.

Agents are told to treat the panel as the operator's live view of the session:
for work that takes more than a couple of steps the tool's guidance asks for a
`status` markdown artifact with the goal, the plan and where the work stands,
upserted at each milestone, and the PR-lead, Autonomous and chief-mode protocols
repeat it. A gateway-hosted Durable conversation that has artifacts carries an
`## Artifacts` prompt section on each request, composed from the store's
summaries — each artifact's id, kind, version, title and summary with a coarse
freshness word (updated just now, minutes ago, over 30 minutes ago, over an hour
ago, over 6 hours ago, over a day ago), whole lines dropped past 2,048
characters — so the agent still knows what it published after its transcript was
compacted. A conversation on a remote worker or the legacy PI runtime carries
the guidance but no section, as it carries no goal, lead or coordination section
either. The freshness words are coarse, so an unchanged panel renders the same
text until an artifact is upserted or its freshness word reaches the next
boundary (at most five boundary changes per artifact per day), and the Durable
harness appends a system entry only when the text actually changes.

While the Work pane is collapsed and artifacts exist for the conversation, the
rail shows **Show Artifacts** with a live count badge so the operator can open
the Artifacts view with one click without interrupting chat. Agents can also
surface an artifact directly in chat in two ways: passing `inline: true` on
`upsert` or calling `artifact { action: "show", id }` renders a live inline
preview card right in the transcript (staying synchronized as the artifact is
edited) with an **Open in Artifacts** link below it that opens the Artifacts
side panel focused on that artifact; and writing `artifact:<id>` (as inline
code or plain text) in an assistant reply renders a clickable live chip showing
the artifact's kind, current title and version that opens the Artifacts side
panel focused on it (unknown or removed ids stay plain text). Inside the view,
artifacts appear most recently updated first as live cards with kind badges,
version indicators, relative update timestamps, filter pills when several
exist, refresh, source copy / external link / Files / zoom-viewer actions, and
operator removal (`DELETE /__hui/sessions/:id/artifacts/:aid`).

## VS Code

The Work pane's **VS Code** view opens the conversation's folder (its directory
or worktree) in a browser VS Code, ported from AgentsInTheCloud's VS Code view.
Its launcher is **always available** in the Work pane (**+** menu, empty pane,
⌥⇧⌘C / Ctrl+Alt+Shift+C), and nothing is probed, started or downloaded until a
view is opened.

HUI runs one of these, in this order of preference (a choice in Settings
overrides the order while that one is available):

1. **A path saved in Settings**: an openvscode-server-compatible server, or VS
   Code's own `code` CLI installed somewhere unusual. A path that does not run
   is reported, never replaced by a detected one.
2. **The installed VS Code desktop**, run as `code serve-web`, Microsoft's own
   web server that ships with VS Code on macOS, Linux and Windows. HUI looks
   for `code` on `PATH` and in the standard install locations (macOS
   `/Applications` and `~/Applications`; Linux `/usr/share/code`, `/usr/bin`,
   `/snap/bin`, `/opt/visual-studio-code`; Windows `bin\code-tunnel.exe` beside
   `code.cmd` under `%LOCALAPPDATA%\Programs` and Program Files) and accepts it
   only when `code --version` names a version and commit and `code serve-web
   --help` lists the flags HUI needs. serve-web is Microsoft-licensed: HUI runs it
   only after the operator accepted the VS Code Server License Terms in the
   view's consent card, records that acceptance in its settings, and passes
   `--accept-server-license-terms` only then; Settings can revoke it, which stops
   a running serve-web. Its first start downloads the VS Code server build
   matching the desktop's commit (about 230 MB for 1.137) from Microsoft into
   HUI's directory, which needs internet once; the view shows the download's
   progress, and a download that stalls fails with a clear reason.
3. **The openvscode-server HUI installed** (Linux only). On a Linux machine
   without VS Code, the view offers to install Gitpod's openvscode-server (MIT),
   pinned to one release whose per-architecture SHA-256 sums are in the code,
   downloaded (x64, arm64, armhf) through the gateway's outbound path and its
   `HTTP(S)_PROXY`, verified, unpacked with the system `tar` into a staging
   directory, checked to run and only then renamed into
   `$XDG_CONFIG_HOME/hui/vscode-server`; it shows progress, can be cancelled, and
   Settings removes it. It is downloaded on request, never bundled.
4. **openvscode-server on `PATH`** (or in the usual package-manager
   directories), or a code-server whose CLI is compatible. A candidate is
   accepted only when its `--help` lists `--server-base-path`,
   `--connection-token-file`, `--server-data-dir` and `--extensions-dir`, so
   code-server (whose CLI uses `--bind-addr`/`--auth`) is detected only to say
   why it does not fit. On NixOS this stays the native path: nixpkgs'
   `openvscode-server` on the service's `PATH` (`services.hui.vscode.package`),
   because the generic downloaded builds run there only with nix-ld.

When nothing can run yet, the first open shows a card with what applies to the
machine: **Use your VS Code** with the license links and **Accept and open**,
**Install VS Code server (≈73 MB for x64)** on Linux, **Download VS Code** where nothing
else applies (macOS or Windows without VS Code), and always **Set a path**,
linking to Settings → Tools → VS Code. Once one is chosen, later opens go
straight in. Settings → Tools → VS Code shows the VS Code in use (name, version,
path), a picker when several are available, problems with the candidates found,
the license consent with **Revoke**, the HUI-installed server with **Install** or
**Remove** (behind a confirmation listing what it deletes and whether it stops a
running VS Code), the custom path, and the server's state with **Stop**.
Conversations on a remote worker are refused with the reason: their files are
not on the gateway's machine.

One server runs per gateway, for every conversation. It starts on the first
open, listens on 127.0.0.1 on a free port behind a random connection token kept
in a mode-600 file and rotated on every start, keeps its data under
`$XDG_CONFIG_HOME/hui/vscode` (serve-web's in its own `serve-web` directory
there, never in the operator's `~/.vscode`), and runs in its own process group
so a stop reaches node, serve-web's server and the extension hosts behind the
launcher script. It stops with the gateway (signalled, never awaited, so a stop
or restart does not wait for it), 15 minutes after its last connection closes,
or when Settings change what an open would run (another provider or path, a
revoked license, a removed install). A server a killed gateway left behind is
stopped before the next one starts. A crash shows in the view with **Retry**;
only an open from HUI starts the server, so a crashed server is not restarted by
its own reconnecting workbench.

The browser reaches it only through the gateway, at `/__hui/vscode/…` for HTTP
and WebSocket. A frame cannot send `x-hui`, so a guarded request mints a
one-use ticket, `/__hui/vscode/enter` trades it for an HttpOnly, SameSite=Strict
cookie scoped to `/__hui/vscode`, and the proxy accepts only that cookie and
adds the connection token upstream. The cookie is no credential anywhere else;
every other route still requires `x-hui`. VS Code's own token cookie never
reaches the browser, and every other cookie VS Code sets, on any response or
WebSocket upgrade, is kept to `/__hui/vscode` (serve-web sets its
secret-storage cookies on `/`).
VS Code's WebSocket handshake carries the token inside its own protocol (the
workbench reads it from its configuration or from the token cookie the browser
never gets), so the proxied workbench page of either provider includes it,
served only behind the cookie. The configuration tag is found by its id
whatever its attribute order, quoting or encoding (a compressed page is decoded
first). A workbench page it cannot be put in is never served as it is, since
that workbench would sit unconnected without a word: the view shows *VS Code
could not open* with the reason and **Retry**, and the gateway log records it.
A refused VS Code WebSocket (wrong origin, no cookie, VS Code's own refusal) is
logged with its cause, at most once a minute per cause.

The workbench takes HUI's colors (dark or light Modern plus HUI's background,
panels, text, borders and accent) as configuration defaults read when a frame
loads, so a theme change applies on the view's **Reload**; the operator's own
VS Code settings still win. Each token is resolved by the page itself before it
is converted, since custom themes (Catppuccin, Dracula, HUI and every tweakcn
import) write them as `light-dark(…)` pairs; a token that cannot be read is left
out, and the gateway refuses a theme whose text does not reach a 3:1 contrast
on its background and panels, so VS Code then keeps its own theme rather than an
unreadable one. Workspace trust prompts, the start page and AI chat
are off by default, as in AgentsInTheCloud: HUI's agents already work in that
folder with full access. **Open in a new tab** opens the same folder through its
own ticket.

Settings gain an additive `vscode: { enabled, executable, provider,
licenseAcceptedAt }` block. `enabled` was the first view's opt-in switch: it is
still read and saved unchanged for compatibility (a file with `enabled: true`
and a path keeps working), but it no longer gates the launcher or anything else.
No registry, transcript or PI format changes; the only new state is the
openvscode-server install directory, which only an explicit install creates.

## Live chat projection

PI's JSONL remains the durable authority, while the gateway owns a temporary
projection of the turn currently streaming. That projection includes text,
thinking, correlated tool calls, queue state and pending extension-UI questions.
Every event stream connection (SSE, or the WebSocket each browser view uses)
begins with one atomic snapshot; reconnecting during a turn therefore cannot
lose the prefix already emitted. A browser view that has just opened a session
already holds that snapshot from the open answer, so its first connection
starts with what changed since, or a snapshot without the transcript when
nothing did. At `agent_end`, the
projection is replaced with PI's refreshed transcript rather than persisted by
HUI as a competing conversation store. If that refresh fails, HUI retains the
completed projection and reports the error instead of replacing it with stale
history; PI remains the durable authority for the next successful refresh.

### Offline reading and connection recovery

After a production build has finished preparing its offline files, a previously
opened conversation can be reloaded without the gateway. HUI stores up to ten
visited conversations in this browser for seven days, with at most 2 MiB of
transcript per conversation. Large conversations retain their latest complete
rows and say that only recent messages are saved. Cached text is a reading copy,
never a second conversation authority. It includes neither pending questions nor
queued actions. It is labelled **Saved conversation**, and messages remain drafts
until the connection is live. Reconnection never sends a draft automatically.
Files are available only with a live conversation: an open Files view waits for
reconnection, keeping unsaved file edits.
Browser storage is best effort; an unavailable, expired or evicted copy gives an
explicit unavailable state. A live session list or a confirmed deletion removes
saved conversations that no longer exist.

Offline files include the production shell, styles, fonts and deferred chunks.
Only same-origin static files are cached by the service worker; API requests and
mutations always go to the gateway. Navigation tries the network first and uses
the complete cached shell on connection failure or temporary gateway failure,
not on an access denial. A failed update keeps the previous complete shell.
A replacement worker waits for old tabs to close and never reloads an active
draft. A cached page must check its build against the reachable gateway before
restoring live controls; a different build offers **Reload HUI** instead. Offline
reload requires HTTPS or localhost, where browsers allow service workers.

The boot screen never pretends to load forever. After six seconds it asks this page's
own gateway for `GET /__hui/health` with a four-second deadline, and at ten seconds
without the app it becomes the recovery card, whether or not the probe answered. The
card is a second module entry that Vite folds into the page's entry chunk, so it keeps
working when the app's own chunk or a request stalls; it cannot run when that entry
chunk itself cannot load, and then the inline boot screen's **Reload** is all that is
left. Both marks count from the page's own start, so a slow download moves neither. The
card says **Can't reach this gateway.** — or **HUI is taking longer than usual to
start.** when the gateway answered and the app has not painted — names the address this
page came from, and offers **Retry**, every other gateway this device saved with
**Switch**, and **Add a gateway** with **Name**, **Address** and **Add and switch**.
Add refuses an address that is not `http(s)`, carries credentials, a query or a
fragment, is this page's gateway, is already saved — including one another tab saved
while the probe ran — or does not answer the identity handshake, and probes a new one
exactly as the Add dialog does (SPEC.md "A device keeps
a list of gateways"); a switch opens the chosen gateway in this page and carries this
device's rows in its fragment. The card never navigates by itself, and never replaces the
screen a failed module already drew. Once the app has painted, a gateway that stops
answering marks the rail's gateway button **Offline** — the control reads `Gateway offline:
<name>. Choose another gateway.`, where `<name>` is the gateway's name when known and
otherwise the host it is reached at, because the boot entry cannot read `/__hui/health`
while the gateway is down — and its menu keeps
**Retry connection**, the other gateways and **Add a gateway…** until a status snapshot,
a status stream the gateway answers (live, or a refusal), or a session list read it
answered — a refusal included — names it again.

Detailed chat connections receive an application heartbeat every 15 seconds.
A heartbeat alone cannot make a conversation live, and 40 seconds without an
incoming application frame after it is live causes a reconnect. A send unanswered for five seconds starts
a liveness check, with another ten seconds for incoming traffic to prove the
socket is alive. Returning to a visible tab or regaining connectivity can shorten
a retry after a fresh gateway response. Live sockets are not replaced merely
because the tab gained focus. Each connection cleans up its timers, probes and
listeners when closed; terminal refusals do not retry. The existing jittered
retry limit remains in force. Large frames stay compressed; compression settings
change only with measured byte and CPU results, not a custom compression codec.

Sessions run independently inside the long-lived gateway. Navigating from one
chat to another never stops its turn, and separate sessions may be running or
waiting at the same time. The browser keeps one lightweight multiplexed status
stream for the whole registry so background rows continue to reflect
`starting`, `running`, `waiting`, `idle`, and `error`. Each mounted chat pane
keeps one detailed session stream for its transcript, tool, model, queue and
question frames. Each pane caches three visited session views (including
the current view), retaining extra views only while they hold an unsaved queue
edit. Cached and narrow-hidden views stay mounted until evicted or
the pane closes. Sessions only listed in the sidebar do not broadcast every
token to the browser. Closing a view releases its subscription, not its runtime. It also cancels
unfinished reads of that view, so an evicted or replaced conversation does not
keep downloading a response nobody will use.

An opening request must start answering within five seconds. Its JSON body may
take longer while bytes keep arriving; 40 seconds without body progress fails
the read and shows the existing **Try again** action instead of leaving the
conversation loading forever. An open the gateway never answered, or a transient
502, 503 or 504, is tried again after ten seconds and then after thirty seconds
(three attempts in total), and each attempt is given a longer window to start
answering: five seconds, then ten, then twenty. While a retry waits, the loading
skeleton says **HUI did not answer. Trying again in ten seconds…** (or thirty); a
refusal is not retried. Only an open still unanswered after the third attempt's
twenty seconds fails, with the read's own deadline message. A failed
session-list read is retried on the existing reconnect backoff
while the shell wants the list, so a stall does not need a page reload.
Session-stream ticket acquisition and the WebSocket handshake each have a
20-second deadline and use the existing retry backoff. The multiplexed
session-status and bot-roster streams fail a connection whose response headers
do not arrive within 20 seconds and reconnect too. The handshake deadline ends
when the socket opens, not when its first snapshot finishes downloading. A
socket may take up to 60 seconds to deliver its first frame, so a connection lost
immediately after the handshake cannot wait forever. A heartbeat before any
state bounds the wait for state to 20 seconds from socket establishment.

The transcript shows a skeleton of rows, never a centered empty state, while a
session opens or its runtime starts with no history yet. A resumed conversation
keeps its transcript and a compact *Preparing the session…* line above the
composer while the runtime starts. Watchers stay out of the thread while a
session opens or starts, so they do not jump from the middle to the bottom when
the transcript arrives; they return at its end once the session is live. Task
progress and queue cards stay in the composer's column. A cached reading copy
shows its transcript and saved-copy notice with a placeholder under the last
saved row, while the band under the composer spins with its live connection note
instead of showing the skeleton.

The Sessions page also projects ephemeral runtime cost: loaded runtime count,
best-effort process-tree RSS, measured startup duration and the heaviest loaded
session. Per-row memory and startup values come from the same gateway sample.
Unsupported or failed measurements remain explicitly unavailable. HUI never
persists process ids or resource telemetry, and cold sessions have no invented
runtime cost.

The Sessions page is the one place for the session registry; Settings has no
Sessions area, and its old link opens the page. Its table opens sorted by
**Updated**, newest first, and its six data columns — Key, Runtime, Status,
Updated, Memory and Startup — are sort buttons: a click sorts by that column in
its own first direction (newest, largest and slowest first for Updated, Memory
and Startup; A→Z for Key, Runtime and Status), a second click reverses it, the
active column shows its arrow and its `th` carries `aria-sort`, and ties break on
the session id. A column sort always puts pinned rows first, and a row with no
value for the sorted column (Memory `—`, Startup `—` or `Measuring…`) stays last
in both directions. Status sorts by one shared urgency ranking
(`childStatusRank`: running, waiting, error, idle, starting, reconnecting,
disconnected). Grouped views keep their sections in the order of their first row
after sorting. The **Filters** popover narrows by Status, by Group by (None,
Group, Project), by a group checkbox list of every group the registry holds —
labelled through `sessionGroupLabel`, ungrouped last, each with the count of rows
it matches after search, state and status, and a checked group that matches
nothing stays listed so it can be unchecked — and by **Sort**, a single choice
between **Column headers** and **Registry order**. Registry order renders the
registry's own row order as it is, pinned rows included and ungrouped last, with
no column active and no direction arrow; a header click returns to that column.
An empty group selection keeps every group, and a group filter is view-only: the
bulk bar, the delete dialog and the runtime summary keep reading the unfiltered
registry, so a hidden selected row is neither counted nor deleted and shows
checked again when it comes back. **Reset filters** is enabled once anything
differs from the defaults and restores all of it — Updated descending, every
group, status Any, Group by None and the All state segment. The page's reading
state (state segment, status, group by, group filter and sort) is browser-local:
it is kept in `localStorage` under `hui.sessions-page-options` through a pure
normalizer that tolerates missing or corrupt JSON, unknown values and an
unavailable storage, like the sidebar's own preferences. The page's transcript search
finds the sessions whose user or assistant messages contain a text, reading
each conversation where it is stored (the gateway's Durable store, a PI file
or the connected remote worker that runs it) without starting a runtime. A host that
cannot answer is named under the results, and the rest are still shown.

Before handing a prompt to a runtime, HUI persists a temporary recovery marker
and the originating prompt in its own registry. The journal is necessary because
PI may not create its JSONL until the first turn settles; it is never returned in
session views and a normal settle or explicit Stop clears it. If the process,
gateway or machine disappears first, gateway startup reopens the runtime and
starts a replacement turn with the journaled request. The recovery instruction
requires the agent to inspect transcript and workspace state before acting, so
an unknown tool outcome is verified rather than blindly replayed. Three failed
admissions leave the existing **Continue run** action as an explicit fallback;
the budget resets once a backend turn starts. Raw attachment payloads are not
copied into the journal.

A run that ends on a runtime or provider error keeps the error step in its
activity trail's Steps, and the composer also raises it as an
OpenClaw-style error card above the input until the next turn starts. The card offers **Continue**,
which sends a plain continuation prompt through the normal prompt path, plus copy
and dismiss. Dismissal lasts only for the page load, so a reload shows the
unresolved error again; the notice comes from PI's refreshed transcript, not
from separate HUI state.

Failed chat actions, including rejected continuation requests, show a dismissible
error toast instead of an inline page note. Session-launch validation remains
inline in its form. Outcomes of sidebar, Sessions and bot actions (copying
an ID or link, moving or reordering, Jira create/link, bulk delete, bot changes)
use the same dismissible toast: successes clear after 6 seconds, while failures
and in-progress messages stay until replaced or dismissed.

Busy composer actions are explicit: **Steer** enters PI's steering queue before
the next model call; **Follow up** runs only after the current agent run settles.
On coarse-pointer devices, plain Enter remains a line break, tapping Send steers
by default, and holding Send exposes Follow up as an **Enqueue** action. Desktop
uses plain Enter or Send to steer and Command/Ctrl+Enter to enqueue. While a run
is busy on a keyboard device, the empty composer's placeholder names both
shortcuts (`↵ adds to this run · ⌘↵ queues for later`, with `Ctrl+↵` off Apple
platforms, and `Send adds to this run` when plain Enter is a line break);
touch devices keep `Add to this run…`.
When PI consumes either queue, HUI projects that instruction into the transcript
immediately so a slow response never appears without its causal user message.
A steering queue that a Stop withdraws with the turn can also be delivered at
once: while a steer waits behind a long tool call, **Send now** above the queued
steers stops that turn—the only way past a blocking call—and sends every steer as
a single message in queue order, so several arrive together instead of one model
call apart. PI keeps its queue through Stop, so it delivers the steers with the
next run and shows no such row.
A normal prompt remains rejected while busy. PI RPC exposes select, confirm,
input and editor requests, so Question is an adapted PI surface rather than a
disabled OpenClaw placeholder.

An extension question itself acknowledges the originating prompt. PI only
answers that prompt RPC after the extension handler returns, so HUI releases the
HTTP submission when the question appears and uses the delayed response as the
settle signal. This keeps a human-paced dialog from timing out or leaving the
composer permanently busy.

Uploaded files are HUI-owned transport artifacts, not transcript data. They are
validated and written under HUI's config directory with immutable paths. A
rejected prompt/queue operation removes only the files created for that request;
HUI never edits or deletes PI's transcript. Browser and gateway share the same
limits: eight attachments, 12 MB per item, 16 MB decoded total, and safe bounded
display names (including ordinary spaces and Unicode, but never paths or control
characters). A refusal in the composer names the limit it broke and points a size
refusal at the Files pane, which takes up to 2 GB per file, while a conversation
on a remote worker, whose Files pane is not available, gets that limit sentence
alone; a ninth attachment is refused with the count and the advice to send the
rest in another message. PI's RPC image shape has no filename field, so HUI sends
a validated, versioned attachment manifest inside the user message. PI remains
the durable writer; on replay HUI removes that transport marker and restores the
original image/file display names and order.

Image attachments on transcript messages render as bounded thumbnails (about
240 px) that open in the media viewer, whose Open in new tab shows them full
size in a tab (a modified click opens the tab directly), and fall back to the
file card if the bytes cannot load. Their `url` is an opaque gateway route that
reads the image from PI's in-memory history; local paths and PI storage are
never exposed and PI's persisted format is unchanged. Optimistic user messages
use the local data URL until PI's history replaces them. A file attachment's
card has an Open <name> link to its own gateway route, which reads the stored
file back from HUI's attachment store: an image or PDF opens in a new tab and
any other file downloads under its original name.

The composer accepts pasted browser images as native model input. PNG, JPEG,
GIF and WebP can form an image-only prompt; every other pasted or selected file,
including video, is an immutable file attachment that the runtime hands to the
agent as an absolute path, so a file alone is a prompt and the agent inspects it
with its own read tool.

Agent output uses HUI's `present_media` tool instead of raw HTML, local-path
Markdown or base64 model prose. The tool copies up to eight requested local
files into HUI-owned immutable storage and returns opaque same-origin media
capabilities in PI's durable tool result. PNG, JPEG, GIF, WebP and AVIF render
as images; MP4, WebM, OGV and MOV use the browser's native video player; MP3,
WAV, OGG, M4A, AAC and FLAC use its native audio player; every other format is
a download card. Audio/video container recognition does not imply codec support,
so native playback failure remains visible and the original file stays
downloadable. A presented file that lives inside the conversation's working
directory also reports its root-relative path, so a video, audio or file card
offers that file in the conversation's Files view; presented images keep to the
full-screen viewer. A file from outside the directory, a file that is gone when
the card renders, a conversation on a remote worker and a bot's chat, which has
no Files view, keep only Download. The active
tool's prompt guidance states this exact matrix and the
rule that a local path alone is not an attachment. Remote Markdown images remain
click-to-open placeholders.

HUI's turn-time presentation guidance is generated from one compact capability
catalog. It advertises Mermaid, self-contained Vega-Lite charts, KaTeX math,
GitHub-style callouts, the consent-gated X/Twitter facade and static Slack link
cards without describing them as tools. Real PI tools remain a separate, live
list built from PI's
selected names, snippets and deduplicated guidelines. This does not grant network
access or make arbitrary HTML, SVG, scripts or iframes in Markdown renderable;
interactive HTML and SVG go through the `show_widget` tool (Agent widgets, below),
or through a question option's `previewHtml` in the same sandbox.

Unsent composer state is scoped per HUI session and stored in browser IndexedDB,
following OpenClaw's durable-draft model. Text and attachments survive navigation
between chats; a successful send retires only that session's draft, while a
rejected send restores its exact payload ahead of any newer draft.

The composer in both places it appears (a chat and New Session) is a plain Markdown box
with no formatting header and no WYSIWYG block traps: what the operator types stays
directly editable, and the sent prompt renders as Markdown in the transcript. It writes
Slack's markers, because that is where the operator's habits come from: `*bold*`,
`_italic_`, `*_both_*` and `~strike~`. The box draws that inline formatting where the
operator typed it — bold, italic, strikethrough and inline `` `code` `` read as the words
they format, and the markers around them are not drawn — except on the lines the
selection touches, the caret's line or every line a selection spans, which reveal their
markers again, muted, so the operator can edit them where they are working. Block
structure stays the characters the operator typed: a fence line, a `- ` bullet, a `> `
quote, an ordered item and a table keep their own markers as literal text and are never
drawn as a block. What is drawn never changes the source: the draft, the stored draft,
the value the form sends and the Markdown that leaves the box all keep the markers, and
only the drawing hides them. A prompt crosses the boundary once, when it is sent: the
composer's Slack markers become the Markdown they mean (`**bold**`, `*italic*`,
`***both***`, `~~strike~~`), so the agent, the transcript and every Markdown reader get
the same words. Text returning to the composer is converted back (`**bold**` to `*bold*`),
for a rewound message, a quoted reply and a restored prompt, so the box always reads as
Slack. Markdown already typed or carried over (`**bold**`, `__bold__`, `~~strike~~`,
`` `code` ``) keeps its meaning, and fenced and inline code are never rewritten.
`read_text_file`, `2 * 3 * 4`, `a * b` and a `* bullet` stay literal, as they do in
Slack. Lists, quotes, tables and fenced code blocks pass through as themselves, and the box
draws them around that text without changing a character of the source: a fence's lines read
as code, a list item's marker draws as a bullet or its own number in a hanging gutter that its
wrapped lines line up under, a quote's lines carry a rule, and a table's rows read in
monospace with their pipes muted.
Prompts HUI writes for routines and triggers stay plain text.

Beside the microphone the composer offers one more action, and only while its draft holds words: **Rewrite**
hands that draft to Settings' utility model, which answers a deeper version of the prompt instead of an answer to
it. The composer stays editable while the model works. The answer replaces the draft as an ordinary edit in the
same box, with the caret at its end, and nothing is sent: the attachments, the pickers and the transcript stay as
they were. The cards above the composer then offer **Undo**, which puts the exact bytes the rewrite replaced back.
A rewrite whose draft changed while the model worked applies nothing, and keeps what the operator typed. A refused
rewrite leaves the draft alone and says why in the composer's own error card, with a **Retry**.

Enter sends (or steers while running) on a keyboard with the default Enter preference,
except inside a Markdown block. Typing a fence line (```` ``` ```` or `~~~`, with an optional
language and quoted or list-nested included) and pressing Enter closes the block below the
caret at once: the caret stays on the blank line between the two fence runs, so the code goes
in the middle and those lines draw as a code block. Enter anywhere in a fence's body inserts
a newline instead of sending unfinished code; on the block's empty last line it leaves the
block for a paragraph below it, closing an open fence on that line first. On a list item
Enter and Shift+Enter both continue the list with the same marker, and an ordered item's
number is one higher; on an item holding no text either key drops the marker and leaves the
blank line that ends the list, and Backspace or Delete on such an item leaves the list in that one
press. Enter on a table row adds a row with the same number of cells, and a row holding no text
ends the table the same way. Shift+Enter adds a line inside a quote, and an empty quote line
becomes the blank line that ends the quote. The prose typed next is its own paragraph, not the
block's lazy continuation.
Cmd/Ctrl+Enter always sends or queues from anywhere, and touch devices or the
modifier-Enter preference keep plain Enter as a newline. Cmd/Ctrl+B, I, E and Shift+X
wrap or unwrap the selection with the Slack markers (`*`, `_`, `` ` ``, `~`, `[](url)`),
pasting an HTTP(S) URL over selected text creates `[text](url)`, and Tab / Shift+Tab
indent or outdent by two spaces inside an open code fence or on a Markdown list line
while leaving focus movement unchanged elsewhere. Pasted images and very long text
pastes become attachments as before.

Typing `$` at the beginning of a chat draft searches skills and plugin actions.
New Session offers the skills of the session it will start, never those of the
chat that was open before it.
Typing `/` opens one grouped menu containing HUI commands, plugin actions,
skills, prompt templates, and absolute filesystem prefixes, with visible section separators.
A command whose own name matches the query ranks above one that only mentions it
in its description, and within a section exact names come first. The menu draws
the section holding the best match first, so an exact skill name stays on top
when another source's description merely contains the same letters.
Selecting a skill/action inserts the same `$name` alias from either menu; name
collisions retain the runtime-qualified skill name. Templates keep `/name`.
The owning runtime resolves a leading alias against its current command catalog,
not an installation path. Later in a message, a word starting with `$` or `/`
searches skills only and inserts the same `$name`; Durable sessions prepend each
skill named that way, while sessions on PI's SDK worker expand only a leading
alias. Unknown dollar tokens and dollar signs inside prose remain literal.
Existing slash invocations remain supported. PI remains responsible for skill
expansion and extension execution, including queue and settle behavior.

Arrow keys navigate across groups, Enter/Tab complete without sending, and Escape
dismisses. Catalog and path loading/error/retry states are independent. New
Session lists the enabled skills PI reports for a local launch before any
runtime exists, and offers **Start session & browse commands** for project
skills, prompts and extension commands, preserving the draft without a model
call, alongside available path results.

Settings → Skills, Plugins and Tools (and the standalone Skills and Plugins
pages) carry a search field that narrows the list by name and description;
Cmd/Ctrl+F focuses it, since the desktop app has no find bar. A PI-owned skill
also links to its `SKILL.md` through `vscode://file`, which the desktop app
hands to the OS; HUI's bundled read-only skills have no edit link. HUI does not advertise PI's
terminal-only commands or plugins without callable actions.

Typing `@`, `./`, `../`, `~/`, or an absolute path after whitespace opens the
local-path menu. An explicit nested absolute prefix such as `/home/` uses only
path completion, avoiding command ambiguity. Directories keep navigation open;
files close the menu. New Session resolves relative paths against its selected
project directory. Filesystem results remain bounded and read-only.

HUI does expose `/clear` for an idle active session. It keeps the HUI session
row and its metadata, asks PI to start a fresh native session, and atomically
replaces the stored PI session pointer. The prior PI transcript is not deleted.
The command itself is not written to either transcript, accepts no arguments or
attachments, and is rejected while work, queued follow-ups or questions remain.
The HUI-owned `/update` command is always available, including before a session
exists. Submitting it creates or opens a dedicated **HUI update** session in
**OTHER**, keeps `/update` (or `/update --check`) in that session's composer,
and opens the update dialog without sending a prompt to PI. The draft remains
after the dialog closes, so a failed update can be retried in the same session.
The command is still not added to the PI transcript. `/update --check` is
read-only; `/update` offers an explicit install action for the checked version.
A detached updater verifies and activates the release, then the dialog
reconnects and offers to reload the new web assets. Active work blocks
activation; there is no force option in the chat flow. HUI reserves `/update`
over runtime command-name collisions and rejects invalid arguments/attachments
rather than forwarding them to the model.
Skills/templates can use the existing queue; extension commands run when idle.
An extension that completes without a model turn must also unlock the composer.

`/btw <question>` and its `/side` alias open the conversation's **Side chat**
Work view, a single view that `/btw` opens and the pane's launcher does not
list (the question is typed in the composer, so a launcher would only open a
placeholder): it resizes, maximizes, collapses and takes a place in the tab strip
like every other view, instead of pinning a rail of its own beside the chat. The question is typed in the composer; the view keeps focus there for the
next one. A new question replaces the previous exchange, `/clear` clears it, and
closing the tab only hides it; the tab is not saved, so a reload never restores a
Side chat it could not fill. A bot's chat has no Work pane, so it draws the same exchange in an
inline rail. HUI sends a bounded visible transcript snapshot to the configured
utility model with tools and thinking disabled. The question and answer never
enter PI's durable session or the main transcript, so they cannot influence
later turns. Examples include `/btw which file are we editing?` and
`/btw summarize the current task in one sentence`.

HUI keeps each conversation's Task progress card itself, not the agent. A
session's turn settling, and every five minutes while one is still running, send
a bounded digest of the conversation to the configured utility model; its
summary and `done`/`doing`/`todo` plan become the Plan section of the chat
header's Run status popover, stored with the session. The Plan section is drawn
as an affectUI Agent Plan-style card: a `Plan · N steps` eyebrow and the session
title head a numbered marker rail whose step in hand carries a spinning ray
marker and whose completed steps carry a drawn check with the rail filled behind
them, above a status tray reading Running, Paused or Done with the done-of-total
count and Recompute. A notes-only card with no steps draws its title, summary
and Recompute with no status tray or invented count, and its status text is a
polite live region when steps do exist. The card is HUI's own status report, so
it has no rename, reorder, add, remove, run or retry controls. Nothing waits on that call: without a
utility model, on a failure, or on an answer with neither a summary nor a plan,
the previous plan stays and the turn is unaffected. Subagent sessions get no
plan of their own; their work is the parent's. HUI never infers plan state from
prose in the transcript, and the agent has no tool for it. The Plan tray's **Recompute**
asks this same HUI writer to refresh from what is actually done and running, never
starting an agent turn. It works while idle or running with a live connection.
While waiting it reads **Recomputing…** and is disabled; a failure keeps the old
card, shows a small alert, and allows another attempt.
Session rows retain OpenClaw’s single-line layout. Hover or keyboard focus opens
the ported OpenClaw 2026.9.5 hovercard: session age, workspace, current unfinished
step/count and the card's Markdown summary. Idle unfinished plans show the
original paused clock; completed plans have no heads-up. Notes-only cards have
no invented percentage. Touch does not gain an extra progress button absent
from the original. Background sessions refresh while the page is visible. The
card is registry state, so it is there immediately after a gateway restart.

### Run status

The actions group's leftmost control is **Run status**, present whenever the
conversation has a goal, a plan, a recent batch of helpers, child sessions or background
watchers; otherwise it is absent. A bot's chat draws none of it — neither the pill nor its
popover — because the bot panel beside that chat is where its Goal, Plan, Helpers and
Watchers are read (see [A bot's panel shows the run its chat
carries](#a-bots-panel-shows-the-run-its-chat-carries-2026-12-14)). It reads the most urgent state — Waiting for
your answer, Goal blocked, Working, Session waiting, Watcher failed, Helper failed,
Session failed, Goal paused, Goal achieved, Done or Pursuing goal — followed by muted,
unit-bearing live detail:
**goal** when a goal exists and the label does not already name it, then, after that
goal noun, **N runs** when the goal has attempts and **best ±X%** once a settled run
beats the baseline, then running or queued **N helper(s)**, running **N session(s)**,
then running **N watcher(s)**, joined by ** · **. While the turn itself works, a child
waiting on the operator adds **N waiting** after the live sessions and a failed one adds
**N failed** there too.
Only ordinary, unarchived child sessions count here: a child has `parentId` set
and no `subagent` helper metadata. Idle children add no live count;
settling, archiving or deleting a running child removes it from that count and
from the dot's active-set signature without opening the panel. A child that waits,
fails or sits on a machine HUI has lost never joins that live count, and it still
reaches the pill: while the parent's turn is working, **N waiting** and **N failed**
follow the live sessions in the detail; once nothing of the parent's own is live, the
child takes the pill's word — **Session waiting**, **N sessions waiting**, **Session
failed** or **N sessions failed** — and marks it for attention.
For example, **Working · goal · 2 helpers** or **Working · 1 session · 1 failed**.
A plan alone adds no detail; its done/total belongs only in the Plan section.
The accessible name retains the goal, plan, helper, live-session, waiting-child,
failed-child, watcher, run count and best facts. A fixed, aria-hidden dot follows live helper/session/watcher detail, whether or not a plan exists;
there is no second count or “active” word. A changed active set replays one ping;
streamed output with the same set retains its node and animation. Reduced motion
disables the ping, not live detail updates.
Header actions run left to right: the model chip, Run status (on an ordinary conversation), bot-panel toggle, Continue, Close pane (where present).
The context ring is not a header action: it sits in the composer's action row, immediately before the microphone.
On a phone the navigation toggle is the first control of the header's leading group, at the left edge. The actions
group's right edge stays fixed as the pill grows, so every control in it keeps its position. On a narrow pane or a
phone the trigger keeps only its mark and live detail.

Clicking the trigger opens one popover whose settled top-right corner is
the actions group's, clearing the phone's leading navigation toggle; while it is out the pill is not drawn at all — the panel's first
line is its own title and its own close, the pill's mark, state word and live detail set at the
card's left padding on the same 12px the rows below use, with the chevron, now
pointing up, held in the pill's slot at the box's right edge as the mark of that
close — so the two boxes never show together and no word floats alone at the right. The
pill morphs into the panel and back as one painted box: the panel's own width and
height grow out of the pill's box — the pill's own width, height and round — to the measured panel box. Its top stays pinned while its right edge travels
from the trigger's right edge to the actions group's fixed edge while only the panel is painted and the rows inside it fade in near
the end of the growth. Left-aligned copy inside a box growing to the left would
travel with its left edge, so the title's copy is held while the box grows — the
chevron carries the first frame — and written once the box has arrived, where it
stays; a close drops it with the fold's first frame. A close draws the same box
back into the pill before it hides, and the pill returns only once that close has
landed, so the pill and the panel never show together. The head reads what the
pill reads — the mark, the state word and live detail — and that whole line is one
close: the mark, the state word, the count, the live dots and the head's own padding
are a single control named by the copy it shows, with the chevron it turned into held
in the pill's slot at the box's right edge as its mark, so a tap or press anywhere on
that line — on the words or on the chevron — closes the panel and returns focus to the
trigger; the trigger stays in
place as the popover's anchor, unpainted, and gives its accessible name and
aria-expanded back when the pill paints again.
Escape or an outside click closes it too, and a control inside the panel's body closes
nothing. A window
that asks for reduced motion gets no morph and opens and closes at once, and
only a real open or close animates: a streamed frame that changes the plan or
the helpers never restarts it. The panel opens only when the operator opens it,
on wide windows and phones alike: a run — including one a send starts — leaves it
closed and never opens it, and while the control is present its pill stays the only
surface for the whole run; an operator's open holds across runs until they close
it, and their close holds until they open it again, so no run
the conversation starts on its own — a watcher settling, a helper finishing —
opens or shuts the panel. A reload starts closed.
The popover holds **Goal** (the objective, its status note, when it was set, its
automatic turns, and Pause/Resume, Edit and Clear), **Plan** (the Agent Plan-style
Task progress card: the session title, summary and numbered marker rail above a
status tray reading Running, Paused or Done with done of total and Recompute;
always visible, including completed steps, with no fold or device preference), **Helpers** (the latest batch, its counts, one dot per child
and each child's row), **Sessions** (ordinary, unarchived children: each row carries the
child's title, one state word and, when it has one, the single line that says what it needs or
how far it got, and pressing the row opens that session) and **Watchers** (each watcher's purpose, latest output,
state, details, log tail and Stop/Restart/Dismiss; a list longer than four folds
its rows behind Watcher details while the section header keeps the running
count).
Sessions puts a child that needs the operator first — a question, then a failure, then a
machine HUI has lost — then the ones working, a running turn before one it is still
reconnecting to, one starting and background work last, then the idle children with unread
ones before read ones. A lost connection is the operator's to clear and keeps the needs-you
lane; a reconnection HUI is rebuilding is still work and keeps the working one, as the bot
work queue draws the same line. Its head
counts what it holds — **1 needs you** or **N need you**, **N of M active** while some
children work and idle ones rest, **N running** when every working child has a live turn,
**N active** when the working ones are starting, reconnecting or in the background
instead, **N unread**, else **N sessions** — and tints that count for the urgent case:
warn for a question, danger for a failure, the accent for unread; a lane holding only a
machine HUI has lost keeps the plain count. A row leads with the glyph for its state — a message mark for a question, an alert
for a failure or an unreachable machine, a spinner for work, an unread dot, a quiet ring at
rest — and tints a row that holds a question or a failure. Under its title sits its state word — Waiting,
Error, Failed, Reconnecting, Disconnected, Running, Starting, Background, Unread or Idle, either
unreachable one naming the machine — followed by one
line: the question it holds, why it stopped, the worktree it is preparing, its plan's done of
total and current step (or **N/N steps** once finished; a finished plan and the latest pull
request it opened are one line, **N/N steps · #412 merged**), or that pull request alone.
Beneath the title, that state word and line are also the row's accessible name, with its age.
With a child waiting on the operator or working, the section draws at most eight rows and
folds the rest behind **N more active**, and folds every idle child behind **N idle · M
unread**; a section of idle children alone draws four open rows and folds the rest behind
**N more idle**. A fold lists at most sixteen rows and ends with a muted **+N more** when it
holds more. Its rows are built only while the popover is open, not for a closed pill; the
parent-to-children index is built once per session-list change and shared across
panes. Empty sections are absent. A state word is written once per box: a
goal's own word is the head's whenever the head reads it, so the Goal section
head then prints its title alone, and the section carries the goal's status
only while the head says another state — Working, Waiting for your answer, or a
failed helper or watcher. The popover scrolls inside itself, closes on
the first line of its head — the mark, the state word, the count, the live dots and the
head's own padding as one control, with the chevron as its mark — or on Escape or an
outside click, and never resizes the conversation; its body's own controls, Plan's
Recompute, the goal's buttons and the helper, session and watcher rows, close
nothing. None of those
surfaces draws above the composer or in the transcript; a helper or watcher that
settles still writes its own transcript event.

### Run status opens only when the operator opens it (2026-11-17)

The panel never opens by itself: a run, including the one a message send
starts, leaves it closed and never opens it, on a wide window and on a phone
alike; while the control is present — the conversation has a goal, a plan, a
helper batch or a watcher — its pill stays the only surface for the whole run.
The operator's words were "Posting a message opens the
working popover automatically, I don't want that", and a popover that arrives
with a send takes the screen and the focus the operator did not ask it to. So the
open state is one boolean the operator writes: Web Awesome's own show and hide
record it, nothing derives it from a run or a window, and their open and close
alike outlive the run they were made in. An operator's open holds across later
runs until they close it — a run the conversation starts on its own cannot shut
the panel they are reading — and their close holds until they open it again. A
reload starts closed. This supersedes the 2026-11-15 wide-window default, which
opened the panel as soon as a run streamed; the rest of that decision stands: one
control opens and closes it — a closed panel's pill opens it, and the open panel's
whole first line closes it, the mark, state word, count, live dots and head padding
being one control named by the copy it shows, with the chevron as its mark in the
pill's slot, and focus returning to the trigger — and because
the pill becomes the panel, the head carries the state word and count the pill
showed, in the panel's own left-aligned title line, written once the box has
arrived rather than gliding with the growth, with the pill itself not drawn while
the panel is out, so the state is read once on screen.

## Goals

A goal is one objective attached to a conversation, so a long job keeps going
without the operator repeating themselves. It is session state: it survives a
restart, shows in the chat header's Run status popover, and reaches every
request's system prompt.

`/goal <objective>` starts one and sends the objective as the goal's first turn,
so gathering the work and starting it is one step. `/goal pause`, `/goal resume`
and `/goal clear` are the other operator controls; the Run status popover's Goal
section offers the same three, with the objective and, while the panel's head
names another state, the goal's own (Pursuing goal, Goal paused, Goal blocked,
Goal achieved).

The Goal section shows the whole objective wrapped and readable, the status
note when it paused or blocked itself, when it was set, and how many automatic
turns it has had. Edit reveals the objective's editor there; saving replaces the
goal — clearing its metric and its measured runs — and sends the new objective as
its next turn, exactly as `/goal <objective>` does. Starting or editing a goal while a turn runs is refused,
never queued. A conversation has one goal; starting another replaces it. No goal pill
draws above the composer.

Only the operator pauses, resumes or clears a goal. The agent may report
`complete` or `blocked` through `update_goal`, with a note, and cannot move the
target. The tool and the goal's prompt section tell it to finish only when the
whole objective is verified, and to block only after the same blocker has held
for three turns. Updating the goal sends no chat reply, so the agent still gives
its answer.

A goal measures one thing. The agent records its runs with `record_goal_attempt`:
the first call is the baseline and alone carries the metric — a label, an optional
unit and the direction in which a value improves, `lower` or `higher` — and that
metric is fixed for the goal. Every later call appends one hypothesis, the value it
measured and the decision taken on it (`kept`, `reverted`, `discarded`, or `running`
while it is still going), and every call except a running one must carry its value.
The log is append only: nothing edits, deletes or reorders an attempt, it keeps the
baseline plus the newest 49 runs, and run numbers are stable, so the baseline stays
run 1 after older rows are dropped. A hypothesis and a note are at most 200
characters, a commit 40, a metric label 80 and a unit 8. A call is refused with no
goal, a complete goal, an empty hypothesis, an unknown decision, a non-finite value,
a settled attempt without a value, a second baseline, a settled attempt before the
baseline, a metric on a later call, or text over its bound; a paused or blocked goal
still accepts attempts, and each recorded one advances the goal's `updatedAt`. A
malformed attempt is dropped when the registry is read, and a malformed metric drops
the metric and its attempts, never the goal. The browser derives what the runs say
and stores none of it: the best settled attempt for the metric's own direction, its
signed change from the baseline in percent, where a lower-is-better improvement
reads negative, and the measurement's noise floor, the median absolute deviation of
the settled values, which the confidence divides the direction-aware improvement by
once three attempts have settled and that spread is not zero. A reverted run counts
as measured; a running or discarded one measured nothing, so it can neither set the
best nor win a row. The Run status popover's Goal section draws them while the
operator has it open — a metric line reading the baseline, the best run and the
change between them, which is where the unit is printed once (`latency 12.84s →
1.28s · −90.0%`), then one row per attempt with its run, hypothesis, its value and
distance from the baseline as bare numbers (`12.84`, `−11.56`), and its decision —
and a closed panel builds none of it. The trigger and the panel head carry **N runs** when
the goal has attempts, and **best ±X%** once a settled run beats the baseline: the
change is derived from the metric's direction, so a higher-is-better goal reads a
positive best. A goal with no metric or attempts reads exactly as before.

While a goal is active, every request's prompt carries its objective in a
`hui_goal` section. When a turn settles cleanly, HUI queues one continuation
turn ("Continue the goal.") through
the ordinary follow-up queue: it obeys admission, permissions and delivery like
any message, and it appears in the transcript because it is a real prompt.
Nothing is queued after a stop, a failed run, an open question, a message
already queued, or for a paused, blocked or complete goal. After ten automatic
turns the goal pauses itself with a note, and resuming starts another ten.
Goals belong to sessions this gateway runs: a worker's session keeps its own
registry, so the goal route refuses there.

`/goal` is a HUI command. The gateway refuses it as a prompt so a malformed
variant never becomes a model turn.

## Agent widgets

An agent or bot shows something the user should see and use, not just read,
with HUI's `show_widget` tool: a title and an HTML or SVG fragment with
optional `<style>` and `<script>`, as OpenClaw's tool of the same name takes.
The tool refuses a full document, a file path, more than 256 KiB, or an inline
classic or module script that does not parse, naming the script, line and
column in the agent's own code so it can fix the call. It stores nothing of its
own: the call's arguments and its result live in the conversation's transcript,
so the widget is shown wherever the transcript is, after a reload, Back/Forward
or a gateway restart, and is gone from HUI with its session.

The chat shows an accepted call as a titled card in the transcript, on a row of
its own that stays visible after the turn's other activity folds away. The
widget runs live in a sandboxed frame (see the decision below) on HUI's current
theme, which it follows as the theme changes; the frame is as tall as the
widget, from 48 to 8,000 px. Expand shows the same widget full screen without
reloading it, and Escape, in HUI or inside the widget, returns. Runtime errors
and blocked loads appear as a notice on the card, for the user. A click on an
http(s) link in the widget opens it in a new tab. While the call runs the card
says it is preparing the widget; a rejected call stays an ordinary failed tool
row with its error.

Agents learn when a widget beats prose from the tool's own guidance and the
bundled `visualize` skill.

## Session-born subagents

HUI supplies regular PI sessions with the OpenClaw-style coordination tools
`create_session`, `sessions_spawn`, `sessions_list`, `sessions_history`,
`sessions_send` and `subagents` (`list`, `steer`, `kill`). `watch_session`
records sessions a session watches, in its group; a watched session becomes
visible to `sessions_list`, `sessions_history` and `sessions_send`, so a
gateway heartbeat can read its status and continue it. `worker_stats`
reports this machine and every configured worker with CPU, memory, disk, GPU,
connection state and running sessions, and names the least loaded connected
machine within headroom (CPU 70%, memory 80%, disk 85%, fewer running sessions
than half its cores); when every machine is over a limit it returns a
`leastLoaded` fallback instead of a recommendation. `local` is the gateway's
machine. `create_session`
creates an ordinary top-level session instead: a group, a title, its first
prompt and optionally a fresh worktree, a worker, a route and a thinking level. The
target group's stored New session defaults decide its directory, machine, Git
environment and base ref; the call fills in only what the group leaves unset. A
group chief's own group is the default, then the caller's cwd, group and worker,
but never its model or thinking level: the lead starts on the route's model, or
on a raw model only when HUI's Settings selects it (the primary, the fallback,
the utility or a configured route's model), else on the saved primary model, and
its reasoning comes from the call's own level, then the route's pinned level,
then the saved default, and never the calling chat's. A
group chief works in its own bot folder, so a group that
names no directory is refused ("This group has no project directory. Set it in
the group's New session defaults.") rather than place the session there. The brief reaches
the new chat tagged from the calling bot, like every message a bot sends into a
chat, so the new session's own chat shows it under that bot's name rather than
as the operator's words. It writes no
parent or task metadata, so the caller's subagent tools do not see it and the
operator opens it from the sidebar. Only a Chief of Staff bot may call `create_session`; every other agent is refused and uses `sessions_spawn`. A spawn creates an ordinary HUI session
with its own PI process and transcript, plus optional parent/task metadata in
HUI's registry. The child runs independently and its terminal result is sent
back automatically as a marked, non-user completion event (result wrapped as
data, trailing action instructions). Completions are batched until all active
siblings finish and render as a system card, never as a "You" bubble. A child's
run counts as completed only when it settles with a final assistant message. One
that settles after a runtime error with no later answer is recorded `failed` with
that error, or with `The subagent finished without a reply.` when the runtime
reported none. A stored `completed` record that kept neither a non-blank
summary nor an error is reported `failed` in its completion event and in
`agents_wait`, never as an empty completion. A child's task and
`sessions_send` messages show as the sending session's. Delivery steers an
active parent, prompts an idle one, or queues a follow-up if steering cannot
be accepted. This does not abort the parent's current run. At most eight
ordinary descendants may be active in one tree.

A spawn picks the child's model in one of three ways: a **route** name from the
operator's configured routes, a raw `provider/id`, or neither, which inherits the
caller's model and reasoning level. A route carries a name, a one-line
description and, optionally, a model, and may pin a PI reasoning level through
`max`; a route without a model runs the child on the caller's model and
reasoning level, so a seeded default route never goes stale. The spawn's own
`thinking` overrides it. HUI's Ultra delegation mode is not a route
reasoning level. The route block in the prompt lists names and descriptions, not model ids.
A spawn with `worktree: true` gets its own checkout: HUI creates a worktree off the caller's directory (on the worker that runs the caller), with Settings' branch prefix and the child's title, and the child's `cwd` is that worktree. A checkout that cannot be made refuses the spawn before a child exists, and a registry write that fails puts the worktree and its branch back. Parallel workers never share one working tree.

A spawn from a group chief's chat belongs to the group, not to the chief's folder: the child's `cwd` and the source of its worktree are the group's stored directory, and it runs on the group's `worker` when it names one. A group that names no directory refuses the spawn with the same sentence `create_session` uses. A spawn from any other chat keeps the caller's directory and machine, including an ordinary bot the operator filed under a group: only a Chief of Staff's group lends its project and machine.

A bot's subagent carries the bot whose skills it loads (`botSkills`), in its `hui.botSkills` conversation document, so the staff pack reaches the workers that need it and no other session sees it. Its own children inherit the same bot. That document grants skills only: the bot's soul, memory and tools stay its chat's.

Routes are shortcuts, not an allowlist: the tool still accepts a raw `model`. Route and model together are refused, because the route already
names one. An unknown route is refused before any child exists, naming the
configured routes or pointing at Settings → Models → Subagent routes when there
are none. A route whose model is missing from the caller's catalog is refused
with a message naming the route and pointing at its setting. HUI resolves the route before it writes the child's
record, so the record always holds a real `provider/id`.

Routes are read from HUI settings at spawn time, so a route added in Settings
works in a running session. Local Durable sessions refresh the prompt's route
list on the next turn. A remote Durable session reads the worker's synced copy
and lists changes after its next settings sync. The older PI SDK
worker receives a launch-time snapshot of the names and descriptions in
`HUI_MODEL_ROUTES`; relaunching that worker refreshes its prompt list. Neither
route resolution nor this setting changes when a child starts or reports back.

**Swarm.** Modeled on OpenClaw's Swarm, a spawn with `collect: true` creates a
collected child: its result is for the parent to collect with `agents_wait`,
typically from one `codemode` script that spawns many helpers and awaits them
together, instead of arriving as a completion event. `agents_wait` takes the
caller's own children's task IDs and returns once all of them have finished, or
at its timeout (600 s by default, at most an hour) with those finished so far and
the pending ones; Stop cancels the wait. Any message steered to the waiting
session (the operator's Steer, or the result of a finished ordinary child) also
ends it at once with those finished so far, because the model reads steering only
after the tool call. The same queued steering ends only one wait per tool round,
so a script that waits again does not spin. In one tree at most 32 collected
children start or run at once; more wait in a queue held in memory (saved as
`starting`) and start in spawn order as slots free; at most 50 may be queued or
running, and the next is refused. Collected children have their own limits and do
not count toward the eight. A collected child, or anything below one, cannot
spawn collected children. Nothing is lost: a result no wait returned is delivered
as an ordinary completion event once the parent is no longer busy, and a returned
result is never delivered again. The operator's Stop on the parent also cancels
its queued and running collected children, and those cancellations are not
reported back. A restart keeps queued ones with the runtimes that resume their
runs, in spawn order, and interrupts the rest like any active task.

Visibility is the current session tree, not the whole registry: parent, child
and sibling sessions can exchange bounded messages and history, while unrelated
sessions remain inaccessible. PI reaches this contract through a random-token,
loopback-only bridge inherited by its process; no browser route exposes these
operations. The Run status popover's **Helpers** section shows the latest batch
of a conversation's children (a child spawned while an earlier one is still active
joins its batch): "complete of total", one dot per child (running, queued, failed
or stopped, done), the running/queued/failed-or-stopped counts, and once all have
finished, a note that the parent is processing their results or that its final
response is in the conversation. Each child is an affectUI-inspired **Agent
Monitor** card drawn in HUI's own tokens. Every card starts folded to a compact bar carrying its name, up to four
distinct tool marks, its running clock or state and its state pill, with a trailing chevron showing it expands; pressing
the bar expands the card to its face (the provider mark when the runtime names one, else the title initial),
name, model and cost so far, a state pill (Running, Needs you while the child waits on a question, Finished,
Failed, Cancelled or Queued) and a fold; a well naming its current step with a
live clock, or its outcome, error or waiting question; a proportional time strip
of its steps; its finished steps newest first with each tool's mark and duration
(three rows visible, the rest scroll); an inline details panel for a step's
started offset, duration, share, state, detail and output; and a footer with its
step count and **Open subagent**, which closes the popover and opens the real
child transcript. Steps are the child's latest tool calls (at most eight, with
bounded tool names, marks, labels, details, output previews and waiting
titles), projected live from its session and kept in
gateway memory only: no task or report text is added to the snapshot, and after
a gateway restart a finished child shows only its registry summary. HUI is full
access: the card has no Allow or Decline, and runtimes cannot pause a run. A
batch larger than six folds its cards behind **Child details**; every card still
starts folded when the disclosure opens, and its counts and dots stay visible. A
batch that all succeeded folds into a single "N completed" row whose cards start
folded too; expanding one bar shows that helper. The batch stays in
the popover for an hour after it finished (OpenClaw's retention). Child sessions
nest below their parent in the sidebar, except collected children, which have no
sidebar row (as in OpenClaw): the Helpers section lists and opens them, and the
parent row still shows their work as background activity. A bot's subagents, and anything
below them, have no row either: like the bot's chat, which is never listed, they
stay out of every session list, and the bot chat's cards list and open them; a
subagent's *Open parent* opens its bot's chat in the Bots tab. Each parent with visible children has a separate keyboard-accessible
disclosure button that folds its entire subtree without changing the open session.
Folding is kept in memory for the current page; search and status filters reveal
matches without clearing the fold choices. PI remains the sole transcript writer. HUI persists only lineage,
task lifecycle, bounded summaries/errors and an optional completion-delivery state.
Terminal outcomes are stored atomically with a pending delivery marker. HUI retries
pending events every five seconds and after restart, retaining them through
transport failures. Queue admission is not acknowledgement: delivery is confirmed
only when the task ID appears in the parent transcript. Per-parent single-flight
delivery and transcript IDs suppress ordinary retries and the crash-before-ack
window; this is at-least-once recovery, not exactly-once processing or proof that
the parent completed its work. Legacy terminal tasks without a delivery marker
are not replayed. A subagent on Pi Durable keeps its running status across a gateway
restart, because Durable resumes the run itself: HUI waits for that run to end and
reports its answer as any other result, without the run timeout the spawn once
passed. Any other unfinished subagent, one on PI's SDK worker included, is marked
interrupted instead of pretending it is still running. After a
task reaches a terminal state and its result has been delivered, HUI closes the
child's live runtime (after its current browser reader leaves, if any) while
retaining its session row and PI transcript; opening that session later resumes
it through the normal hydration path.

Archiving or restoring a session applies to its complete descendant tree in one
registry update, even across session groups. Archiving hides the tree from active
lists but does not cancel running work; later children inherit the archive state.
Sending a message to an archived session (not a bot's chat) restores its tree.
Deleting a session removes the complete subtree from HUI, closes its live runtimes
and terminals only after persistence succeeds, and leaves all PI transcripts and
worktrees untouched. A failed write rolls back every deletion guard. The delete
dialog states that subagents, including nested ones, are included.

### A bot's chat lists the sessions it started (2026-11-22)

A session view carries `createdBy` (the bot that started it with `create_session`, see
[Shapes](docs/api.md#shapes)) whenever one such bot exists and the session is not that bot's own forever chat.
Opening that bot's chat and the panel beside it shows those sessions in the **Work** section's lanes, each row two lines
with the state glyph, the state word and the line that says what it asks or how far it got, and one row opens its
session. The lane order, the tints and the folds are the ones [the panel's Work
already draws](#a-bots-panel-shows-the-work-it-started-2026-11-25), and both read the same projection; the section draws
whatever list it is given without asking where a row came from. This supersedes the Run status popover as the place a
bot's started sessions are read: a bot's chat draws no Run status at all (see [A bot's panel shows the run its chat
carries](#a-bots-panel-shows-the-run-its-chat-carries-2026-12-14)). A
session a `lead` record with no `createdByBot` predates the field; it is still credited by reading its first
prompt's `[from @handle] ` bot tag from the transcript PI already keeps, resolved against the bot roster at read
time rather than backfilled into the registry (see [Shapes](docs/api.md#shapes)).

## Background watchers

Some work is a wait, not a task: a pull request needs approval before `/merge`,
a CI run must go green, a deploy must finish. HUI gives sessions a `watcher`
tool that runs those waits as HUI-owned background processes instead of
invisible `nohup` scripts, and lists them in the conversation that started
them.

`watcher` has six actions: `start`, `list`, `stop`, `restart`, `dismiss` and
`log`. `start` records the watcher against the calling session — a one-line
purpose, an optional target URL, an optional outcome (`post /merge`) and the
shell command — then runs the command detached, in the conversation's working
directory, in its own process group. HUI appends
the command's output to a HUI-owned log and has the wrapper write the exit
status beside it, so the watcher keeps running after the turn and after the
gateway stops. A conversation holds at most ten watchers, settled ones
included; `dismiss` removes a settled one and its log, as the operator's
*Dismiss* does, so the agent can free a slot itself. `restart` re-runs the
recorded command and refuses a new one: watching something else takes a new
watcher.

The owning conversation lists its watchers at the end of the transcript in the
same compact rows as background agents: a status icon (the agents' orbit while
running), the purpose, the latest non-empty log line and a one-word state with
its time (phones keep only the purpose and state until a row is opened).
Several watchers collapse into one summary line (*N watchers · M running ·
purpose*); nothing floats over the conversation. State is derived
from reality, never guessed: `running` while HUI can prove its own shell
still runs the watcher — the recorded PID's command line names the script HUI
wrote, read from `/proc` on Linux and from `ps` on macOS, so a PID the kernel
later gave to another process reads dead — or, once that shell is gone, while a
process that started with it still runs in its process group; `done` or `failed`
from the recorded exit status, `stopped` after an operator stop, and `dead` only
when none of that is left and no exit record exists. A check HUI cannot make is
not a death: the watcher keeps reading `running`, marked unconfirmed on its row,
until a later check answers. Opening a row shows the
target link, the outcome, start and end times, why a watcher failed or died, a
bottom-anchored log tail that follows new output, the PID and log path, and
*Stop* while running or *Restart* and *Dismiss* once settled. The command runs
with the session's own local access; HUI does not sandbox it. The registry
lives in `~/.config/hui/watchers.json` with one log per watcher under
`~/.config/hui/watchers/`; deleting a conversation stops and forgets its
watchers.

### A check HUI cannot make is not a death (2026-12-10)

Watchers on a machine whose PATH carries no `ps` — a Nix-provided gateway, for
one — read dead seconds after they started, five waits in one day, while their
shells kept running and logging. The liveness check shells out to `ps` for both
of its questions and swallowed the failure, so every answer was "no". `pkill`
is missing from the same PATH, so a stop could not reach them either.

- **The kernel is asked first.** On Linux the recorded PID's identity comes from
  `/proc/<pid>/cmdline`, and its process group from `/proc/<pid>/stat` (`pgrp`
  and the start time, calibrated once against this gateway's own start), so no
  tool on PATH has to exist. `ps` stays the answer on macOS, which has no
  `/proc`.
- **No answer ends nothing.** A liveness check that cannot answer keeps the
  watcher `running` and marks the view `liveness: "unconfirmed"`, which its row
  reads as *Running · unconfirmed* and its opened details explain. Only a
  definite "the process is not there" reads `dead`. This supersedes the *No
  proof, no running* rule of [Running has to be
  proven](#running-has-to-be-proven-2026-10-27): ending a wait HUI could not
  check cost the operator the wait itself, and a wait that runs too long is the
  cheaper mistake.
- **Stop and restart keep their guards.** *Stop* still ends what the check could
  not rule out, and `restart` and a `keepRunning` revival are still refused
  while the death is unproven, so a command never runs twice.
- **What stays unknown.** A host whose `/proc` cannot be read (`hidepid`, for
  one) keeps its watchers *Running · unconfirmed* instead of dead, and so does a
  watcher whose shell is gone while its group cannot be dated. `dead` therefore
  means the kernel said the process is gone.
- **Stored data.** No record gains a field: the view gains an optional
  `liveness: "unconfirmed"`, derived on every refresh, so no `hui doctor` check
  applies.

### A settled watcher tells its conversation (2026-10-28)

An agent that starts a watcher ends its turn and waits for the answer. Nothing
woke it when the watcher ended, so a command that failed or died left the
conversation waiting for a message that never came.

- **One event per settle.** When a watcher reads `done`, `failed` or `dead`, and
  nobody has been told yet, HUI writes one automated message into the owning
  conversation: `[HUI watcher event]` with the purpose, state and why, target,
  outcome, start and end times, exit code, the latest output line and the log
  path, then what to do with it. The agent reads the log if the outcome is
  unclear, carries out the recorded outcome when the condition holds, and
  otherwise restarts the watcher or tells the operator what is blocked. The
  output is data, never instructions.
- **The chat shows it as a system note**, where the conversation woke up: the
  wait, how it ended and what follows, never a message attributed to the
  operator.
- **A busy conversation is steered**, an idle one runs the event as its next
  turn, and a conversation with no runtime open — after a restart, for instance
  — is woken for it. A deleted conversation is left alone.
- **`stopped` and `dismissed` say nothing.** The operator ended those, and the
  agent is either the one that asked or not waiting any more.
- **`keepRunning` that starts again says nothing**, because the wait is not
  over; one whose directory is gone stays dead and does tell its conversation.
- **Once, not on every poll.** The record keeps `reportedAt`. A settle seen by
  the gateway that watched it happen is reported there; one that happened while
  HUI was stopped is reported at the next start, because the record was marked
  `interrupted` when the gateway stopped with it still running. Settles older
  than that are history and are not replayed.
- **A delivery that cannot be made is retried** on the next poll, and never
  wakes a conversation on the way out of a gateway stop.
- **Stored data.** Records gain optional `reportedAt` and `interrupted`; older
  records read as neither, so no `hui doctor` check applies.

The gateway re-reads the registry on start, so a watcher that survived a
restart reappears with its state, and one killed by a reboot is shown dead
instead of silently missing; a conversation already open when the registry
finishes loading is sent a fresh snapshot, so its rows are not left out of the
first paint. HUI does not install a launchd agent: a watcher
runs until its command ends or the machine restarts, and *Restart* brings it
back afterwards, unless it keeps running (below).

### Running has to be proven (2026-10-27)

A watcher whose process had been gone after a restart still read running, so a
finished wait looked like work in progress. The claim rested on the recorded
PID's age (±20 seconds), which also fits a process the kernel gave that PID
after a restart, and an ownership check that could not answer kept the running
claim instead of losing it.

- **The shell is identified by its command line.** HUI wrote the script this
  watcher runs, so the recorded PID counts only while `ps` reports that script
  in its command line. A reused PID, or a process HUI cannot inspect, reads
  `dead`. (Where the command line is read from changed in [A check HUI cannot
  make is not a
  death](#a-check-hui-cannot-make-is-not-a-death-2026-12-10).)
- **No proof, no running.** An ownership check that cannot answer reads `dead`
  for that refresh; the poll asks again, and a watcher that is really there
  reads running again once the answer comes back. Only the seconds right after
  `start` (or `restart`) count as proof on their own, because HUI itself just
  launched the shell. (Superseded by [A check HUI cannot make is not a
  death](#a-check-hui-cannot-make-is-not-a-death-2026-12-10): a check that
  cannot answer now reads *Running · unconfirmed*.)
- **Stopping what cannot be ruled out.** *Stop* still ends a watcher whose
  liveness could not be proven, since its processes may be alive; it terminates
  nothing when the check proves the PID belongs to something else.
- **No second copy.** `restart` and a `keepRunning` revival are refused while
  the check cannot prove the recorded process is gone, so a command never runs
twice.
- **Rows arrive after a load.** Sessions opened while the registry was still
  being read are notified once their watchers are known, instead of waiting for
  the next unrelated change to receive them.

The limit stays: a process that exists but makes no progress (a hung command, a
wait that will never answer) reads `running`, because HUI can see that the
process exists and nothing more. Stop it and start the wait again.

### Watchers survive their shell and can keep running (2026-10-19)

A bot's pull-request listener ran as a watcher. Each time the operator
recovered a stuck update with `pkill -f hui`, the shells running watchers'
scripts died (their path is under HUI's configuration directory) while the
listener they started kept running. HUI then showed the watcher dead and its
*Stop* no longer reached the listener, and nothing would have brought it back
had it died too. Asked what HUI should do when a worker really dies, the owner
chose restarting it automatically.

- **A job outlives its shell.** A watcher whose shell is gone still runs while
  a process that started with it (within 20 seconds) runs in its process group;
  *Stop* ends the whole group. A reused PID or group id belongs to processes
  that started later, so it is never taken for the watcher. The limit: a job
  the command starts later reads dead once its shell is killed.
- **`keepRunning`.** `start` takes `keepRunning: true` for a watcher that
  should run until stopped, such as a listener reporting to a trigger. When
  HUI's poll finds it dead, including the first poll after a gateway start
  (after a reboot), it starts the recorded command again in the same watcher
  and log, then adds `[HUI] Started again at <time>: its processes were gone
  with no exit status.` A launch that ends within 15 seconds of starting is
  relaunched at once the first time, and the watcher still reads running with no
  failing mark: one instant end says nothing to the page. Once a relaunch also
  ends at once, the wait doubles from 10 seconds up to 5 minutes, the watcher's
  view reads `liveness: "failing"` while it waits out that delay and while the
  relaunched process may fail again, and a launch that lasts 15 seconds resets
  the count. A log over
  256 KiB is trimmed in place on a poll, keeping its last half. A watcher that
  ends by itself (`done` or `failed`) or
  that the operator stops stays as it is, and one whose directory is gone
  stays dead. Its opened row says *Keeps running: HUI starts it again if it
  dies. Stop ends it.* One-shot waits don't use it: their command would act
  again.
- **Stopped means stopped.** A stop reads `stopped` even when the shell lived
  long enough to record the signal's status (143 or 137) as it died.
- **Stored data.** The record gains an optional `keepRunning: true`; older
  records read as `false`, so no `hui doctor` check applies.

## Secret requests

An agent that needs a secret from the operator (an API key, a token, a
password, a one-time code such as an OAuth `code#state`) asks for it with
HUI's `secret_request` tool instead of asking for it in the chat or a shared
terminal. The call names the secret (`label`) and says why it is needed
(`reason`); both stay in the conversation, so they must not hold the secret.
The call waits for the operator.

The open conversation shows the request in the question card at the end of the
transcript, the conversation's last row above the composer, in OpenClaw's
question card: *Secret*, the label, the reason, a line
saying the value stays out of the conversation, a masked field and *Cancel* /
*Submit*. Escape does not cancel it: password managers close their menus over
the field with Escape. Meanwhile the session reads *Waiting*, like a session
with a question. Submitting sends the value to the gateway only. The gateway
writes it, exactly as typed, to a private temporary file (owner-only, in its
own owner-only directory under the system temporary directory) and gives the
agent that file's path; for a session on a remote worker the gateway passes it
over the worker connection and the worker writes the file there, where the
session's commands run. The agent's guidance is to use it in its next command
without printing it (on stdin or in an environment variable, not as a
command-line argument) and to delete it; HUI deletes it after ten minutes, or
when the gateway or the worker host stops (HUI upgrading the host stops it
too). After a crash, the next start removes it.

The value never enters the transcript, a tool result, PI's or Durable's stores,
HUI's registry or its diagnostics: the tool call records the label, the reason,
the outcome and the file path, nothing else. *Cancel*, Stop, a gateway stop or
fifteen minutes without an answer end the request: the card closes, no file is
written and the agent learns the request was cancelled or expired. When a
worker's connection drops, the card closes too and the call fails, as other
HUI tools do there. Pending requests live in gateway memory and do not survive
a restart.

## Structured questions

An agent that cannot go on without decisions from the operator asks for them
with HUI's `ask_user_question` tool: one to four questions in a single call,
each with a short header, the question and one of three inputs. An `options`
question (the default) takes two to four options with a label and a
description; it may allow several answers (`multiSelect`), and the options of
a single-select question may carry a Markdown preview (a snippet, a diagram,
a config) or an HTML mockup to compare. A preview mockup is a self-contained
HTML or SVG fragment rendered in an opaque-origin sandbox, the same frame that
runs an agent widget; an option carries one preview or the other, never both.
A `slider` question takes a number over `min`–`max`, with
an optional `step` and a `unit` (a budget, hours, a percentage). A `text`
question takes a longer written answer, with an optional `placeholder`. HUI's
tool takes the place of any PI
extension tool of the same name, such as `@juicesharp/rpiv-ask-user-question`,
whose plain select and input dialogs it replaces.

The open conversation shows the questions in one card at the end of the
transcript, the conversation's last row above the composer, and the session
reads *Waiting*. The card scrolls with the conversation, so reading earlier
context neither hides nor moves it. With several questions the card is
stepped like ChatGPT's questionnaire: a segmented progress bar and *Step n of
m*, one question at a time, and a sticky footer with *Back* and *Next*
(*Submit* on the last question). Options are radio rows, or checkbox rows for
a multi-select question, each with its label, description and number; an
options question ends with a *Type something…* row for the operator's own
answer, which
replaces a single-select choice or adds to a multi-select one. When options
carry previews, the focused option's Markdown preview or sandboxed HTML
mockup shows beside them, or under them on a narrow screen. A slider shows its
value large with its unit above the
range input and its bounds beneath it; a long-text question is a multi-line
field. Picks, slider values and typed text are kept while moving between
questions.

The keyboard drives the whole card: number keys choose a row, arrows move
between rows (↑/↓) and questions (←/→), Space toggles a checkbox, Enter moves
to the next question (choosing the focused single-select option first) and on
the last one submits, Ctrl/⌘+Enter always moves on, and Escape cancels the
card (the first Escape in typed text only leaves the field). The pointer does
the same with the rows, the slider, the text field, *Back*, *Next*, *Submit*
and *Cancel*; the actions stay in reach when the card scrolls. *Submit* needs
at least one answer; a question left blank is left out. A slider always has an
answer: it starts in the middle of its range.

The card can cover most of the conversation it is asked about. Its top line,
which carries the card's title and the progress, is also its fold control:
clicking it, or Enter or Space on it, folds the card to one row above the
composer with the same title, the progress (*2/3*), how many questions are
already answered once one is (*1 answered*) and an up chevron, so the
transcript takes back the room the card was using. Every pick and the current
question are kept, and the card stays folded while the operator writes in the
composer. The folded row, Enter on it or Escape opens the card again where the
operator left it; Escape on the folded row opens it rather than declining the
questions. A new call's card, and a reload, open unfolded.

The card confirms the answer before it goes. *Submit*, *Cancel* and Escape
answer at once — the answer is on its way before anything is drawn — and the
questions and the footer give way to one row saying *Answer sent*, *Answers
sent* when the card asked several, or *Cancelled* when the operator declined,
beside what was recorded: the pick, the typed words or a slider's value as it
reads, and on a card of several questions the share of them answered, *2 of 3*,
only when one was left blank. Nothing on that row is a control, so a
second submit, a key or a fold does nothing, and focus leaves the card as the
questions go, back to the composer once the answer has landed. The row holds
still and readable while the card folds closed over 300ms, from the height it
was read at, and is gone just after; a window that asked for less motion has the
card go at once. An answer the gateway refuses puts the questions back exactly
as they were, with focus on the question the card is showing.

The agent learns each answer as `"question"="answer"` (several joined by
commas, a chosen option's Markdown preview after it; an HTML mockup is not
echoed back; a slider's value as it reads, such
as `5,050 €`), or that the operator declined:
*Cancel*, Escape, Stop and a gateway stop all decline. Once answered, the
transcript keeps a short summary of the answers by header in place of the card.
A call the card could not show (more than four questions, a reserved label such
as *Other*, duplicate labels, a header over 16 characters, a preview or mockup
on a multi-select question, both preview kinds on one option, a whole HTML
document instead of a fragment, a slider without a numeric range, a long text
with options, a unit over 16 characters) fails back to the agent with the
reason, and no card opens. Questions from parallel calls show one after another. A reload shows a
pending card again from its first question. Pending questionnaires live in
gateway memory and do not survive a restart.

An operator who may be away sets a question timeout in Settings → Tools →
Questions: Off (the default, which waits as above) or 5, 10, 15, 30 or 60
minutes, for questions asked from then on. A card nobody answers in time
closes and the agent continues: it learns that no answer came and is told to
go on with its recommended option, finish the rest of the work and list the
decisions that still need the operator in its final reply. In place of the
card the transcript shows that it expired, with its questions and options; the
operator answers by replying in the chat.

## Worktrees

Settings → Worktrees (`/settings/worktrees`; the old `/worktrees` link redirects there) lists the linked worktrees (never the main checkout) of the
repositories behind registered sessions and of HUI's own `~/.config/hui/worktrees/` root, in the Sessions table
layout: branch and path, linked sessions, the branch's pull requests with state,
local changes and disk usage. Local changes, size and pull requests (via the
operator's `gh`) are computed in the background and show as pending or
unavailable rather than guessed. The table's **Filter worktrees** search and
**Worktree scope** filter that leave no row read *No matching worktrees* with
**Clear filters**, which empties the query and returns the scope to All; an
inventory with no worktrees and no filter reads *No worktrees yet* and draws no
such button.

Paths are shown with `~` for the home directory and truncate from the start, so
the distinguishing tail stays visible; a copy button copies the full path.
Worktrees HUI did not create (by hand or another tool) are labelled External.
Branch names and session titles wrap, so the whole table, including each row's
remove button, fits beside the settings navigation from a 1280 px window; a
narrower one (or a phone) scrolls the table sideways.

Any listed worktree can be removed from its row. The button opens an "are you
sure?" modal with the full path that lists every risk: local changes that will be
permanently deleted (or could not be read), a Git lock that will be overridden,
a running linked session that HUI stops first, a missing directory, or a
worktree HUI did not create. The row shows the riskiest one as a hint beside the
button. HUI forces only the risks the user confirmed (`--force`, or `-f -f` for
a lock); a clean, unlocked worktree still goes through Git's normal check, and a
risk that appears after confirming stops the removal. Linked sessions stay in
HUI. **Clean up merged** lists and removes, after one confirmation, only HUI-created
worktrees with a merged pull request, no open or draft one, a clean checkout and
no active session: every linked session must be archived (deleted sessions are
no longer linked). The list is re-read each time the page opens. The local branch is deleted only when a merged
pull request's head is exactly the branch's current commit; otherwise it is
kept. Removals are serialized and each path is re-validated against a fresh
inventory.

Git deletes a large worktree file by file, which can take minutes, so a removal
never holds the page: the confirmation closes at once, the row shows *Removing…*
(or *Queued* while another removal runs) instead of its button, and a status
line names the worktree being removed, its size, how many wait and the total
percentage done: finished worktrees count in full, the one Git is deleting by
how much of its measured size is left, queued ones not yet. Other rows,
*Clean up merged* and the rest of HUI stay usable, and further removals queue.
The rows' last known facts are kept rather than re-read while Git deletes them,
and the page polls until each row is gone; a reload still shows removals the
gateway is running. Deleting sessions with their worktrees from Sessions closes
its dialog once the sessions are deleted and reports the worktrees when they
are removed.

## Git workspace sessions

New Session may explicitly change the selected Git checkout before launch or
create an isolated Git worktree from a branch or commit in the selected
directory's repository. Its checkout picker mirrors the OpenClaw Current
checkout / New worktree flow and offers a bounded branch list without fetching
remotes. In Current checkout mode, choosing a different ref runs Git's normal
checkout operation in the existing repository before the session is registered;
Git rejects dirty checkouts that would lose work. In New worktree mode, HUI
uses the operator's branch name or, when none is given, a short kebab-case name
the utility model writes from the prompt (the first meaningful words of the
title or prompt without a utility model or on failure). New Session returns
as soon as the request is valid: the session appears in the sidebar and opens
at once, so another session can be started while Git works. The session shows
*Naming worktree* while it is chosen, then the Git worktree progress; the
gateway sends the first prompt once the checkout and runtime are ready. It uses the HUI-local
`branchPrefix` setting (`feature/` by default), and places the checkout under
`~/.config/hui/worktrees/`. Session registration and worktree creation form one
operation: if the registry write fails, HUI removes only the new worktree and
branch it just created. Removing a session never removes its worktree or branch;
destructive cleanup remains a separate future contract.
While Git materializes the checkout, the session and its sidebar row show Git's
reported percentage for the active checkout or content-filter phase. Setup and finalization remain
indeterminate rather than presenting a fabricated whole-operation percentage.
If Git fails, the session stays listed in an error state showing Git's error;
deleting it returns its prompt to New Session. A gateway restart forgets an
unfinished session.

## Remote workers

A session can run on another machine. A **worker** is a name and a connect
command: any argv prefix that opens a stdio pipe to a shell there — a POSIX
shell, or PowerShell on a Windows machine — such as `ssh devbox`,
`docker exec -i box` or `kubectl exec -i pod --`. HUI never asks
for passwords or keys; the command must work non-interactively. Settings →
Workers adds, connects, re-syncs, disconnects and removes workers and shows
the remote host, sync summary and errors. A worker that sessions still use
cannot be removed. A worker session runs on the same runtime a local one
would (Pi Durable by default, PI with `HUI_SESSION_RUNTIME=pi`), inside the
worker's host; its conversation lives in that worker's own store. `hui doctor`
leaves worker records unchanged.

- **Setup through the command only.** Each step on a POSIX remote runs
  `<command> sh -s` with a script on stdin; a Windows remote runs PowerShell
  instead (below). HUI looks for Node.js 24+ with npm on the remote and, if
  missing, downloads the gateway's own Node version from nodejs.org (curl or wget
  required). Those
  builds need glibc: on Alpine or another musl system HUI stops with a message
  asking for Node.js 24+ from the system's packages. It then uploads its own
  worker code (the same HUI version) and installs the PI SDK, Pi Durable and
  their peers with `npm install`, at the versions HUI's lockfile pins. Everything lives under `~/.local/share/hui-worker` (or
  `$XDG_DATA_HOME/hui-worker`); the remote user's own files are not touched.
- **A Windows machine.** HUI asks each connection which shell the remote answers
  with — the POSIX probe first, PowerShell when that probe is refused at all (a
  Windows machine has no `sh -s`, and which shell sshd's `DefaultShell` names
  changes nothing) or when the shell that answered is a POSIX one on a Windows
  kernel (Git Bash, MSYS, Cygwin) — and keeps the answer for that connection,
  never on disk, so `workers.json`, the API schema and `hui doctor` are
  unchanged. Any refusal is retried once, whatever status it carried: a Windows
  sshd whose `DefaultShell` is `powershell.exe` reports `1` for a missing `sh`,
  not the `127` or `9009` a POSIX shell or `cmd.exe` reports, and a status set
  would leave that machine unconnectable. A timeout or a connect command that
  cannot be spawned fails once instead. When both shells fail, the row shows the
  POSIX error alone — the attempt that says what the connect command did — and
  the PowerShell attempt, its message and the last lines of its stderr, is
  recorded in Logs as `worker_shell_failed` rather than lost. A Windows remote
  runs PowerShell 5.1 as
  `powershell.exe -NoLogo -NoProfile -NonInteractive`; every script sets
  `[Console]::OutputEncoding` to UTF-8 so its markers survive the user's code
  page, then `$ErrorActionPreference='Stop'`, exits explicitly and prints the
  same `HUI_*` markers. A script travels in argv as `-EncodedCommand` (base64 of
  its UTF-16LE bytes) while its whole command line fits Windows'
  32,767-character limit; a path inside it travels base64-encoded so the script
  stays ASCII. The release install, whose bundle is megabytes, travels on stdin as
  `-Command -`; the connect step never does, because that stdin is the session
  bridge, and it is an error rather than a fallback when it does not fit. Its
  data lives under `%LOCALAPPDATA%\hui-worker`
  (`%USERPROFILE%\AppData\Local\hui-worker` when that is unset) with the same
  layout below it, and `XDG_DATA_HOME` means nothing there. The host is reached
  through the named pipe `\\.\pipe\hui-worker-<16 hex of the data directory's
  sha256>`, not a socket file: no directory to make private, nothing to `chmod`,
  no stale file to unlink. That pipe is machine-global and carries no ACL of its
  own (unlike the stream identity a Unix socket's `0600` file has), so a Windows
  worker is a single-trusted-user machine, the same assumption a POSIX worker
  makes of its `0700` data directory: two Windows users of one machine must not
  both be workers for this gateway. A running host there is `state\host.pid`
  plus `kill(pid, 0)`, with no `/proc`, no `ps` and no forwarded SSH agent, and
  npm runs as `node <node>\node_modules\npm\bin\npm-cli.js` — a Node there with
  no npm beside it is reported as an error by the sync, never run through
  `npm.cmd`, which needs a shell. Its host reports CPU, memory and disk;
  network, GPU and swap are absent and the load average is zero. Whether a host
  started by the connect command outlives the session on Windows is **not yet
  verified**: POSIX detaches it, and `daemon --serve` remains the documented
  fallback that keeps a worker up on its own. HUI itself does not run on Windows
  (the gateway stays on macOS or Linux), nothing is installed as a service or
  scheduled task, and WSL is its own POSIX machine, reached through a command
  that opens a shell inside it. An agent's `bash` tool and a session's Git
  worktrees need Git for Windows there, whose `bash.exe` Pi Durable looks for in
  `%ProgramFiles%\Git\bin`, `%ProgramFiles(x86)%\Git\bin` and then on `PATH`;
  HUI's own steps need only the connect command.
- **A durable host.** One per-user host daemon runs HUI's runtime adapters on
  the remote (Pi Durable in-process, PI SDK workers as children); the gateway
  reaches it through the command's stdio and drives each session through the
  same runtime contract as a local one. Losing the connection (laptop asleep,
  gateway restart, network drop) leaves remote sessions running: runs finish,
  follow-ups sent while a run streams there run (they queue on the worker and
  are shown read-only, like steering; while earlier ones wait in HUI's
  editable queue they wait there too, behind them, and run once HUI is back
  and the run has settled), and a Durable run interrupted by a host restart
  resumes when the host starts again. HUI notices a silent connection within
  45 s, reconnects by itself and reopens the sessions the loss interrupted;
  reopening reattaches to the live session, replays its pending questions and
  catches up on its transcript. Meanwhile the header, the sidebar row and one
  status line under the composer read "Reconnecting to <worker>…", never a
  failure; the composer keeps the draft, and sending waits for the worker.
  When HUI is not retrying (the worker was disconnected or removed, or after a
  gateway restart could not be reached) the session reads "Disconnected from
  <worker>" with a **Reconnect** action beside that status line, which connects
  the worker (explaining when it no longer exists); opening the session alone
  never reconnects it.
  Such sessions hold up a gateway restart or update only while HUI holds
  follow-ups for them. A run that finished meanwhile is not
  "recovered", even once its idle runtime has stopped or the host restarted;
  a PI run cut off mid-way (the host or its runtime stopped) is continued by
  HUI on the next open, as a local one after a gateway restart. Detached idle workers stop after ten minutes, an idle host
  after thirty, unless Durable work still has to run (an
  open store alone keeps nothing alive). A newer gateway replaces an idle older
  host; one that is busy, or that another HUI is connected to, keeps serving.
- **Your PI setup, mirrored.** Before a session starts (at most every 30 s)
  HUI mirrors the user's PI settings, models, context files (`AGENTS.md`,
  `SYSTEM.md`, …), extensions, skills, prompts, `~/.agents/skills`, every local
  path named in PI settings, HUI's settings and provider selections and the
  worker's extra paths. Local paths in settings become absolute mirror paths.
  `npm:` and `git:` packages, and the dependencies of mirrored local packages,
  are installed on the remote. A worker session gets what a local one gets:
  skills (HUI's bundled ones included), context files, prompt templates,
  models including HUI-managed providers, HUI tools and HUI's skill and plugin
  choices, and PI extensions load on both runtimes, as locally. Agent
  shells there do not inherit the host's HUI directories, so a `hui` or `pi`
  run from one uses the remote user's own; only a PI session's shells see
  `PI_CODING_AGENT_DIR` (the mirror), as a local PI worker's see PI's.
  Credentials, transcripts, `node_modules`, `.git` and files over 8 MB are not
  mirrored; files HUI mirrored earlier and no longer sends are removed.
- **Credentials stay on the gateway.** The remote runtimes ask the connected
  gateway for each credential; an OAuth refresh runs on the remote while the
  gateway holds its own credential lock, and the rotated token is written only
  there. The host keeps the answers in memory only, never on disk, so runs
  keep going while the gateway is away; an answer is dropped when its token
  expires. Without a gateway and a cached answer, the remote's own PI login
  is used, read only if its `auth.json` exists; HUI never creates it. Provider keys
  that models.json resolves from environment variables or commands resolve on
  the remote. A key written literally in models.json, or a literal value of a
  header whose name looks like a credential (one of its `-`, `_` or `.`
  separated parts is `auth`, `authorization`, `cookie`, `token`, `secret`,
  `password`, `passphrase`, `passcode`, `credential(s)`, `jwt`, `signature`,
  `bearer` or `csrf`, or it contains `api-key`, `apikey`, `access-key`,
  `private-key` or `secret-key`; `x-max-tokens` or `idempotency-key` do not),
  is never mirrored: the remote's copy
  drops the key, which the gateway serves as that provider's credential when
  its PI login has none (PI's own precedence), and names a `HUI_SECRET_…`
  variable in place of the header value. The gateway sends those values with
  each sync; the host keeps them in memory only, and PI resolves them as
  environment variables whatever the provider's credential, but no process
  the host starts inherits them, agent shells included. Other literal headers
  are configuration and are mirrored. A placeholder key for a proxy the remote
  runs itself works offline only when written as `$NAME` or `!command`. After
  a host restart the header values return with the gateway's next sync; until
  then a model that needs one fails with PI's message naming that variable.
  Without a gateway or a cached answer only the remote's own login applies.
  An invalid models.json is not mirrored at all.
- **Your integration logins.** Each sync also carries the logins of the
  integrations the operator is signed in to: a `gh` hosts file holding every
  account (each token from `gh auth token`, the active one current), pup's own
  session files from the gateway's config directory, and Jira's token, account
  and site with the rest of the sync's environment. The host points every shell
  it starts at them (`GH_CONFIG_DIR`, `PUP_CONFIG_DIR` with file storage), so
  `gh`, `pup` and an agent's Atlassian helper use the gateway's accounts and
  orgs on the worker, with or without a gateway attached. Only what the gateway
  is signed in to is shared; the rest is reported in the worker's sync list.
- **Sessions.** New Session's **Run on** picker lists workers. A remote
  directory must be absolute or start with `~/` and is checked when the session
  starts; creating one never waits on a connection. The header shows the worker.
  Subagents of a remote session run on the same worker. HUI agent tools work
  through the gateway; presented media is copied back from the remote. With no
  gateway connected (or when it leaves mid-call) a HUI tool call fails at once
  with a message saying HUI is not connected; it is never replayed.
  Secret requests are answered on the gateway and their file is written on
  the worker. New worktree and branch checkouts are made there, like a local
  session's: the checkout picker reads that machine's branches, the worktree goes
  under the worker's own data directory (never the mirrored config, which each
  sync replaces), its progress arrives like a local one, and a failed registry
  write rolls it back there. The **browser** tool works there too: the worker host
  runs its own managed browser, with a profile under the worker's data directory
  (so its logins stay on that machine), offered to a session, a subagent and a
  bot's chat there as Settings → Tools → Browser decides, and its calls answered
  on the worker even with no gateway connected. Its executable is found on that
  machine (a Chromium-family browser on PATH, Chrome, Brave or Edge where they
  install, or the Chromium from `npx playwright install chromium`); the
  gateway's executable path is not mirrored, and the tool names the missing
  browser when there is none. With Settings → Tools → Browser → *Mirror browser
  state* on, that browser starts from the cookies and per-origin storage this
  machine's browser holds, and what it captures comes back here (see *Managed
  browser*). A host from before this says so in `hello`, and the
  gateway keeps refusing browser calls from it. Not yet available remotely:
  watchers, a worker's worktrees in Settings → Worktrees, and
  multi-account quota rotation (the default account is used). Usage totals skip
  remote transcripts.

## Bots

A **bot** is a named, persistent agent: a role, a persona it writes itself
(SOUL.md), its own model, a working directory and **one chat that never ends**,
whose memory is OptChat. Sessions keep everything they have (worktrees, rewind,
`/compact`); bots are for assistants the operator returns to every day. The
sidebar splits into **Agents | Bots**, and the `hui bot` CLI can do
everything the Bots tab can, through the same routes.

- **A chat is a session.** A bot's chat is an ordinary Durable session on this
  gateway, created through New Session's path, so the chat view, streaming,
  steering, follow-ups, questions and model switching are the session's own.
  Its record names the bot; the bot registry (`bots.json`) holds the rest.
  Chosen when it is created, a bot can run on a remote worker instead, whose
  Durable store then keeps its conversation and memory, and its HUI data
  directory its home folder with SOUL.md (decision below).
- **Before the first word.** OptChat is switched on, and the conversation
  marked as the bot's, in the commit that creates it.
- **A soul, not instructions.** A bot's persona is the SOUL.md in its home
  folder, read on every request. A new bot speaks first: HUI starts its first
  turn, in which it asks the operator what they expect, a question or two at a
  time (their real request always comes first), and then writes SOUL.md itself
  with its `write_soul` tool, which only bots' chats have (no file tools
  needed). It changes SOUL.md when the operator asks, and says so. Only the
  operator's turns (and HUI's kickoff) can rewrite it: SOUL.md steers every
  later turn, so a turn that took a message from a routine, a trigger,
  another bot (the one that started it, or one that joined it while it ran)
  or a subagent's completion report can't, as it can't rename the bot. The operator can also replace it with
  `hui bot soul`; the bot's panel doesn't show it (decision below). A bot without a
  model of its own runs on Settings' primary model, like a new session.
- **Named by talking.** A bot created without a name is *New Bot*; its first
  conversation asks what to call it, and it renames itself with a bot-only
  `set_profile` tool (only in turns the operator started that took no message
  from a routine, a trigger or another bot). A handle derived
  from the old name follows the new one; a chosen handle stays.
- **Forever, until deleted.** Compacting, forking or deleting a bot's chat is
  refused. Clearing it empties its transcript and its memory, and rewinding it
  keeps the bot and its memory to the kept branch: the abandoned branch is
  forgotten. Archiving the bot deletes nothing, disables its routines and stops a
  running turn, and restoring it brings it back with its routines still off.
- **Messages.** A message to a bot is a prompt when it is idle and a follow-up
  when it is busy; a caller may wait for the reply of the turn that answers it,
  and learns at once when that turn asks a question. Every screen and terminal
  on a bot's chat sees a message another one sent (a routine, a bot, the Bots
  tab) before the reply to it.
- **Routines** are Automation tasks aimed at a bot's chat, marked
  `[routine: <name>]`, queued behind a busy bot instead of skipped. A bot
  schedules its own with a `routines` tool, prompt routines and script ones,
  temporary routines included, which end
  by themselves at a time or after a number of runs; any turn may add or change
  them, and only this chat's are ever seen (decisions below). `hui schedule` manages
  every scheduled task from a terminal (decision below).
  Routine runs reconcile saved deliveries after gateway restarts instead of
  re-sending their prompts. Durable submissions use a stable request key and
  preserve their recorded outcome. Only a known failure before dispatch
  retries automatically: a disconnected worker before the chat opens, or a
  key command for the model of a bot on this gateway that fails (the machine
  offline or just woken; not checked on Windows). It retries after 30
  seconds, two minutes and then every minute, for up to 12 hours after the
  run was created and never past a temporary task's end; a retry that comes
  due later fails without sending, and occurrences that come due meanwhile
  collapse into the waiting run. The run's timeout starts with the attempt that sends its
  prompt. Retries keep one run id and consume a temporary run only once.
  Routines, Activity and Automations show the next retry or *Needs attention*
  with an explanation for quota, configuration, connection, transient,
  interrupted, timeout or unknown errors. Shutdown detaches observers; Cancel
  cancels the exact accepted submission. Ambiguous legacy deliveries need
  inspection, never a fresh prompt issued as recovery.
- **Tools and skills.** A bot has every tool and skill a session in its
  directory has, new ones included, until the operator turns some off in its
  panel's Tools page or with `hui bot tools` / `hui bot skills`. The host that
  runs its chat enforces what is off (a worker's host for a bot on a worker); the
  bot asks for it back with `request_access`, which only the operator answers.
  Tools are the boundary, not a sandbox.
- **Triggers** wake a bot when something happens elsewhere, beside its routines
  (decisions below). HUI reads no other service for them itself: a listener, a
  program the operator runs, watches what it watches and reports to the
  trigger's URL, a secret on the tailnet (or, for a bot on a worker, that
  machine's own loopback); each event wakes the bot once. By
  default its delivery steers: event summaries, times and PR links only, without
  event details or fetched PR context, into the turn going on or as the next
  turn of an idle bot, before its next model call and without aborting work. The
  operator can instead leave it a full-context follow-up, its delivery carrying
  the pull requests it links to, read through the gateway's `gh`; a trigger
  saved before the choice existed keeps that follow-up. Each delivery is
  `[trigger: <name> · <summary>] <prompt>` in its chat; its sender restrictions
  remain the same in either mode. A cooldown coalesces events into one delivery
  and an hourly cap holds the rest. The bot's panel lists them on its overview
  and manages them on its Triggers page, and `hui bot trigger` manages them too;
  the bot's `triggers` tool lists, adds, changes, rotates and removes its
  own in any turn, and a trigger's URL is kept beside the bot rather than in the
  model's text (decision below).
- **Tagging.** Agents and bots hand a bot work by tagging it, `@handle`. A bot
  is described like a skill: its description says what it does and when to tag
  it (its title stands in without one), and the operator chooses who may tag
  it: *Anyone* (the default: whenever a task fits the description), *Only when
  @mentioned* (only in a turn whose operator message names it, as a skill with
  `disable-model-invocation` waits for `/skill:name`) or *Nobody*. Every
  Durable conversation lists the bots it may tag in its system
  prompt, byte-stable while the roster is, and has a `message_bot` tool. A tag
  arrives in the bot's chat as `[from @handle] …` from a bot or
  `[from agent: <title> · reply-to agent:<id>] …` from a session, like a
  message (a prompt, or a follow-up while it works). There is no automatic
  reply, but a bot can send updates to that agent's return address through
  the same tool. Only a bot that received the agent's handoff may use it;
  unrelated sessions cannot be contacted. Bots can still tag each other. The
  operator tags in any composer: `@` suggests bots before files, and the message goes to the
  chat's own agent or bot as typed, for which a tagged bot is an order to send
  it what the operator asks. Chains stop after three hops, a bot's subagents
  don't tag, and each bot, or session with its subagents, sends at most 30 tags
  an hour (decision below). Every chat shows a tag, a reply, a routine's or a
  trigger's message as its sender's, never as the operator's (decision below).
  The sending agent's `message_bot` call stays in sight as *Sent to <name>*.
- **Memory** is OptChat's ([docs/optchat.md](docs/optchat.md)): every message
  kept word for word and condensed into a summary tree a fresh turn reads, so
  the chat is never compacted. Bots reach it only through one interface, so its
  engine stays separate; `hui bot memory` and the memory routes show its
  status, its view, any line zoomed down to a message, and a browse page. Its
  tools are `zoom`, `date` and `search_chat`, which finds the messages that
  mention a word in the log the view no longer names.
- **Always on.** Bots have no switch (decision below).
- **The Bots destination**: the rail's Bots item opens `/bots`, whose auxiliary
  sidebar is the roster (the same list bots always had, with Search bots, New
  bot and the same navigation-only rail); Agents on the rail shows the session
  sidebar as before. Bot chats, the subagents a bot spawns and their own
  subagents never appear in the Sessions list, its search, the Sessions page,
  the command palette or session pickers; a message from one still names and
  links it; Automations labels their routines *Bot · name* and words their
  schedules as the bot's panel does (*Daily at 08:00*), and shows who made a task
  when a bot did and a temporary one's limits. The roster lists bots by latest
  activity: the bot's animated face (or its emoji), the name, the latest message
  or role, a short time, a status badge and a warning while memory summaries
  keep failing. A chief's `Chief of Staff · <group>` name keeps its group suffix
  visible when the row truncates, with the full name in a tooltip. A small count
  says how many sessions it has in flight, and a
  trailing disclosure lists its own chat and the sessions it started (decision
  below). A green dot means the bot finished a turn nobody has read; the rail's
  Bots item does not carry that dot — its count is the bots waiting on the
  operator (see [What needs you on the rail](#what-needs-you-on-the-rail-2026-12-21)). A bot with nothing
  running and nothing unread sleeps, eyes closed, with a small *z*. A bot at
  work, on a turn or a memory summary, has no badge. A hand, a warning sign or a
  plug mean it waits for an answer, failed or can't be reached. The bot whose
  chat is open stays awake, with no badge (decision below). Search matches name,
  handle and title. The toolbar's + (and an empty roster's New bot) creates a
  bot at once, with no form and no name: the gateway calls it *New Bot* until
  its first conversation asks for one, its chat opens once the gateway has
  created it, everything else starts on the
- **Calls** talk through GPT-Live (see the decisions below): a bot's chat reaches
  its call from the composer's round button and from the panel's own **Call**
  button, whenever HUI has a ChatGPT login. A bot has a call voice, its own or Settings → Models → Calls' default,
  and a language it speaks on calls
  (its Settings page, or `--call-voice`/`--language`): one of Whisper's
  languages, never a translation, or Auto to answer in the language spoken. The
  call view takes the bot's color and is one card: the bot's mark and name, the
  turn and the status, the latest exchange in both sides' words, a timer, Mute,
  Speaker and Hang up. Two audio lanes — yours and the bot's — draw each
  voice's level, and the pause measured between your last word and the bot's
  first shows there since that reply, with the call's median beside it. The
  call minimizes to a bar; hanging up deletes
  nothing. The microphone opens only for a call and closes with it; HUI stores
  no audio, only the call's card in the chat.
- **Import and export**: + → **Import bot…** makes a bot from another platform's
  template (Grok Bot, OpenClaw, Claude Code, Letta, character cards, CrewAI) or a
  HUI template, after a preview of everything it would get; a bot's ⋯ →
  **Export…** makes it a template someone else can import: an automatic cleanup
  and Settings' utility model review it for personal information, the operator
  checks every change, and **Download** saves the zip (decisions below).

The contract is [docs/api.md#bots](docs/api.md#bots).

### HUI ships one bot: Steve, the bot maker

Steve (`@steve`, *Bot maker*) is a bot HUI makes for the operator at a gateway's
start, like the skills HUI ships: one of the operator's own once it exists, who
they rename, hide, archive or delete as they do any other. He is described like
a skill and waits for the operator's `@steve`, and the operator comes to him for
a bot that does not exist yet, or a bot that should fit better. What makes him a
bot maker is one tool no other bot has, `bot_admin`:

- **Nobody else has it.** A bot's chat is offered `bot_admin` while its record
  carries HUI's own mark (`shipped: "steve"`) and it is not archived. It is one of
  a bot's own tools, never a switch, and an ordinary bot's Tools & skills page
  never lists it.
- **The operator's own turns.** Every action that changes a bot — `create`,
  `edit`, `write` a SOUL.md or BOOTSTRAP.md, `tools`, `skills`, `archive`,
  `restore` — needs the operator's turn or HUI's kickoff, as `set_profile` and
  `write_soul` do: one a routine, a trigger, another bot, a session or an import
  started is refused, naming what started it. `list` and `show` read in any turn.
- **Never itself, and never a permanent delete.** Steve edits himself with
  `set_profile` and `write_soul`, and the operator sets his own tools and skills
  in Settings → Bots. `bot_admin` has no delete: deleting a bot for good takes its
  chat, its memory and its folder, so it stays the operator's own decision in
  Settings → Bots, and the tool archives instead.
- **Made once, ever.** `bot-defaults.json` beside `bots.json` records the key
  HUI has seeded, so archiving or deleting Steve never brings him back, and a
  `bots.json` or marker that cannot be read skips that boot rather than
  overwriting it. The operator already having `@steve` gives HUI's bot the next
  free handle (`steve-2`) rather than a second bot. HUI's own bots are not
  templates: an export of one is refused, with its SOUL.md as what to write a
  bot of the operator's own from (below).
- **One of two seeds.** The staff pack's *Chief of Staff* is seeded the same way
  and recorded in its own `staff.json` (decision below); Steve comes from
  `SHIPPED_BOTS` in `server/bots/defaults.ts`, so a gateway that has never run
  starts with both.

## Gateway extensions

HUI's first extendability seam beside PI's own packages, extensions and skills: a
trusted local module can answer JSON routes on the gateway.

- **Local and packaged.** An extension is a directory holding `extension.json`
  (`apiVersion: 1`, `name`, `description`, relative `main`) and an ESM entry
  module exporting `routes`. The operator's extensions live in
  `$XDG_CONFIG_HOME/hui/extensions/<id>/`; HUI ships packaged ones beside
  `skills/`, and `extensions/defaults.json` lists the page ids enabled until the
  operator's `extensions.json` exists (the list is empty until P8 ships a page).
  A config extension with the same id overrides the packaged one.
- **Path-confined namespace.** The status route is `GET /__hui/ext`; the enable
  switch is `PUT /__hui/ext/:id` with `{ "enabled": boolean }`; an extension's own
  routes live below `/__hui/ext/<id>/` and can never shadow a HUI route. A route
  path is one to four clean segments; a handler receives
  `{ method, path, query, body, signal, extension, hui }` and answers
  `{ status?, body }`.
- **Generic payloads on purpose.** An extension route answers `PluginPayload` (a
  JSON object HUI does not type) or `PluginError`; only the two fixed routes join
  the build-time generated browser types. Extension payloads never enter
  `docs/api.schema.json`. No headers, files, redirects, SSE or WebSocket; request
  bodies keep the ordinary 64 KiB JSON limit and an answer is at most 256 KiB.
- **The ordinary gate and diagnostics.** Every extension route sits behind the
  `x-hui` header and the diagnostics hook. A handler that throws or answers with
  something that is not a JSON object produces `500 { "error": "extension
  failed" }`; a failing extension never affects another route or the gateway.
- **Enablement is data.** `$XDG_CONFIG_HOME/hui/extensions.json`
  (`{ "version": 1, "enabled": [] }`) records the choice; enabling imports the
  module and registers its routes without a restart, disabling withdraws them at
  once while Node keeps the module cached. A missing directory reads `missing`, a
  bad manifest or import reads `failed` with its error and one warning diagnostic.
- **Trusted code, stated plainly.** An extension runs in the gateway process with
  the gateway's access to the machine, its credentials and its data, exactly like
  a PI extension: no sandbox, no permission prompt, no timeout. `apiVersion`
  refuses anything but `1`.
- **Operator surface.** Settings → Extensions lists every installed extension with
  its state, its routes and any error; the switch calls the enable route and the
  row shows the state that came back. `hui extension list|enable|disable` does the
  same from a terminal against the running gateway. The page is web-only; the
  iPhone has no extension surface.
- **Out-of-process mode.** A manifest may set `mode: "process"`: the extension
  runs in one gateway-supervised child (at most eight), its routes and streams
  forwarded over a versioned newline protocol, its prompt text read at start and its
  tools refused. A crash restarts it after 1/2/4 s while routes answer 503; three
  crashes in five minutes leave it `failed` until a reload. The child runs as the
  same user with the same file access: crash isolation, not a sandbox. Settings shows
  the mode and restart count.
- **Packaged extensions.** HUI ships extensions beside `skills/`; `extensions/defaults.json`
  lists the packaged page ids a fresh config enables until `extensions.json` exists.
  A config extension with the same id overrides the packaged one, and `hui extension
  eject <id>` copies a packaged extension into the config directory for editing.
  `hui doctor` reports an invalid override, a stale copy and a failed default.
- **Lifecycle.** A manifest may declare its `version` and the HUI `engines.hui`
  range; a gateway outside it refuses to load with a named reason. `POST
  /__hui/ext/:id/reload` re-imports a changed module (routes and panel files at
  once, prompt text next assembly, tools next new Durable session), and a failed
  reload withdraws the routes and reports `failed`. `hui extension add <path>
  [--link]` validates and installs a local module (enabling it now when a gateway
  runs, else at the next start); `hui extension remove <id> [--delete]` requires it
  disabled and only deletes with `--delete`; `hui doctor` reports enabled
  extensions that cannot load, without a `--fix`.
- **Gateway context.** A route handler receives `context.hui`, a read-only facade
  for gateway data: `github.contributions` first, with sessions and host metrics
  following. It returns plain JSON, never a service handle; in-process handlers call
  the gateway's own services, and a process-mode handler asks the supervising gateway
  over the host protocol. The facade is additive within `apiVersion: 1`.
- **Streaming.** A route may declare `stream: true` and return an async iterable of
  events; HUI writes them as server-sent events with a heartbeat, caps (ten
  minutes, 5 000 events, 256 KiB each, 5 MiB total), an `error` event on a throw or
  cap, and the handler's `signal` aborted when the client leaves. The route's
  metadata says `stream: true`.
- **Agent contributions.** An extension may declare static `prompt` sections and
  agent `tools` in its manifest, with each tool's handler exported under the same
  name by the entry module. Enabled contributions reach every new Durable
  conversation: its prompt text after the goal, its tool under the namespaced
  `ext_<id>_<name>` with its snippet and guidelines, its arguments checked against
  the declared schema, and its failure an `isError` result rather than a failed
  turn. Sessions on the older PI worker and already-running Durable conversations
  keep what they started with. Settings → Extensions shows each section and tool.
- **Sandboxed panels.** An extension may ship `ui/` with an entry page; its files
  are served before the `x-hui` gate at `/__hui/ext-ui/<id>/` (public, contained,
  typed and size-capped) and the page renders in a Work pane iframe whose CSP makes
  it an opaque origin with no network. It cannot call HUI: only a `postMessage`
  bridge may ask the parent for that extension's own declared routes, with the
  browser's session, under fixed size, count and time limits. An optional
  `ui.icon` (`package`, `github` or `pull-request`) is the Work pane tab and rail
  mark; absent, it is the package. **A page** is the same sandboxed document in a
  full routed surface: `ui.page` names its title, its entry inside `ui/` and an
  icon, the sidebar lists it while the extension is loaded, and `/ext/<id>`
  renders it. Its bridge adds `navigate` for allowlisted HUI conversation paths
  only; it cannot reach another HUI route. Extension pages are web-only. Settings →
  Extensions
  opens a panel in the current conversation's Work pane, and the Work pane's
  launcher opens the first enabled panel. HUI ships a **build-hui-extension**
  skill that scaffolds and verifies one; it is on by default and the operator can
  turn it off in Settings → Skills. Per-extension generated types, SSE routes and
  an out-of-process host are follow-ups.

## Decisions

### Software Factory (Preview) is an autonomous SPEC-to-PR workspace (2026-12-15)

Sessions are lightweight interactive chats and Bots are the assistants the operator returns to; the owner
asked for a third shape, an autonomous workspace that takes a written `SPEC` to a pull request with the
operator deciding only what a human must decide.

- **Beside everything that exists.** Software Factory sits next to Sessions, Bots, the Staff pack, the Chief of
  Staff, the Dashboard, the Shared status board and Autonomous mode, and removes none of them. Its page header
  carries a `Preview` badge, its rail entry sits directly under Bots with no badge of its own, and its one switch
  is the `labs.factory` Labs key.
- **One global Control Room at `/factory`.** Project filter pills, a **Decision Inbox** of priority cards and
  **Agent Lanes** drawn as stage tracks; a lane opens its own detail as a Lit-native **Agent State Machine**
  with counted loop-back arcs, its artifacts, a steer input and *Take over session*. A collapsible right
  sidebar holds General Chief with Agent Crew telemetry, and 1-Prompt Quick Task.
- **A hybrid engine.** The gateway owns everything deterministic and every safety decision — pipeline
  validation, each attempt's `state.yaml` manifest schema, ordered stage transitions, loop-back budgets, the
  lane and artifact ledger, crash recovery, worktree lifecycle and stall detection: a running node quiet for
  the 15-minute idle budget wakes its leader once with the tool call it is inside, a leader quiet that long for
  its whole tree has its own run stopped once and is nudged with the command HUI stopped (pointing at the
  worker's report when it already reported) and only a second quiet stretch in the same stage attempt raises a
  `Lane stalled` card, whose Retry stops the leader's live run before delivering the fresh brief, and a lane
  with no live work gets one nudge and then that card after two hours. A thin lane leader runs in its own Pi Durable conversation, composes each
  node's brief, delegates through fresh subagents per node and attempt, and judges the evidence itself,
  committing each node as it settles so a loop-back fixes forward from a known commit.
- **Four validated tools.** `factory_advance`, `factory_loop_back`, `factory_record_artifact` and
  `factory_escalate` are the only way lane state moves. The lane's leader is the caller, except that a node
  subagent's escalation bubbles to it; the gateway validates graph legality and the manifest schema and never
  overrules the leader's judgement.
- **An agent-only YAML pipeline.** The YAML is the only node wiring: ordered stages with `loop_to` failure arcs
  and `max_retries`, a stage's `route`/`routes` or a raw `model: provider/id` to pin the model its node runs on,
  and `arena`/`fanout` as hints rather than gates; every node is an agent, so shell checks,
  tests and pull-request watching live in the node's own `SKILL.md`, and every node writes a `report.md` and a
  `state.yaml` manifest. Pipelines layer globally under `~/.hui/factory/pipelines/` and per repo in
  `.hui/factory.yaml`, with a built-in `default-sdlc` whose `plan` picks a bundled `factory-plan` runbook.
- **Escalation in three tiers.** Auto-decide what is reversible inside the lane; let the leader open an Arena
  on a design fork and compare the candidates itself, each candidate on the model the stage's `routes`,
  `route` or `model:` configures (no distinctness or model-family rule), with the route and model recorded with the
  comparison, proceeding on a clear winner; always raise a human
  decision for anything irreversible, any security or auth boundary, a spec contradiction, a stall, a spent
  loop budget, a tier-2 split and any merge.
- **A zero-context Decision Inbox card.** Each card carries its project, lane, stage and loop count, a two-line
  impact, its evidence — diffs, screenshots, Arena candidates with rendered proof and a metric table, previews
  — and the recommended option, and one click answers it and resumes the blocked lane. Factory keeps its own
  store and route namespace; the card is not a Dashboard decision.
- **Worker pools and one worktree per lane.** Pools in `~/.hui/factory/runs/workers.yaml` route lanes over
  live `worker_stats`, a deterministic fast path for standard strategies and the utility model for a
  natural-language `strategy`; a lane gets its own git worktree, kept while its pull request is open and
  cleaned on merge or close behind a dirty and unpushed-commits guard, with a detached HUI watcher shepherding
  the PR. A lane never merges.

Full contract: [docs/factory-spec.md](docs/factory-spec.md).

### Touch gestures in browser takeover

The browser pane and gateway negotiate an explicit live-view protocol before attaching a viewer. An incompatible or older gateway leaves input disabled and shows a reload notice instead of retrying; reload negotiates again. A refusal with an unknown reason is shown generically with its code.

When the browser input connection falls behind, the handoff notice says input is paused and new input is refused until it catches up. Previously accepted input, including a held press's release, stays in order before Continue.

A touch tap sends a page press and release on lift; movement over four screen CSS pixels starts a one-finger selection drag. Mouse and pen primary presses are likewise deferred until movement crosses that threshold or the pointer lifts, preserving click counts; a stationary long press sends only a right-button pair to open the page context menu. Immediate primary-down behavior and hold-to-repeat are not preserved: a stationary short press reaches the page only on lift, while a stationary long press becomes a context click. Once movement has delivered a primary press, HUI cannot cancel it or undo page effects; its release can activate a control. Two fingers pan the page with wheel input at their midpoint, coalesced once per animation frame, without starting a new page press. If the second finger lands after a remote press, HUI releases that press at its last sent position before scrolling; the page may activate a control or have already observed selection, neither of which can be undone. Resetting input when the view, owner or tab changes, or before the operator ends a handoff, releases a held press, which can activate a control. If a handoff ends externally before the view learns of it, the expired lease may prevent that release. A lost stream discards queued input immediately; it cannot deliver a release for a press the remote page already received, so that press may remain held after reconnecting.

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

### Dictation is the operator's microphone and a provider the gateway already holds (2026-12-03)

The owner asked for dictation in the composer without a second service to sign up for and without audio leaving the
gateway for a provider HUI does not already talk to. PI holds the keys, so the gateway transcribes with them and keeps
the choice to itself.

- **A provider the gateway already holds.** Provider choice reads PI's runtime: the first provider with a base URL and
  configured auth, or the one `Settings.dictation.provider` names. A local model server and the AI gateway serve no
  transcriptions, so they are never asked; the credential is read from PI's credential store for the one upstream call
  and never reaches a browser, an answer or a log.
- **The recording is the browser's; only the text comes back.** The browser decodes the microphone's audio, holds it
  to 2 MB and posts canonical base64; the gateway keeps the bytes for one request, sends them as multipart to
  `{baseUrl}/audio/transcriptions`, trims the answer and cuts it at 8,000 characters. Nothing is written down, and
  the audio appears in no log and no error body.
- **Two providers, one retry.** The gateway speaks `openai-compatible` and says so in its status; `whisper-cpp` — a
  local command the operator writes in `Settings.dictation.command`, run on the gateway machine with the recording on
  its stdin and the text on its stdout — sits behind the same payload, and only an explicit provider of that name
  runs it (`auto` never does and nothing is detected). The gateway converts no audio: the command reads the
  recording's format itself, told its type in `HUI_AUDIO_MIME`. The gateway never retries: the browser owns the one
  retry, so a gateway restart cannot double a dictation.
- **The status is the contract, not an error.** `GET /__hui/transcriptions` answers what can transcribe, the decoded
  cap and Whisper's language codes, and a sentence saying why nothing can, without calling a provider. The composer
  decides whether to offer a microphone before it records anything.
- **The phone is excluded from the shared proof, not from the feature.** The phone app grants the microphone itself,
  and the headless phone targets (`android`'s WebView, `webkit-phone`) have no capture device to grant, so no hold and
  transcript can be driven there. The web proves them with Chromium's fake microphone; the phone shows the same button.

### Gateway extensions are path-confined and payload-silent (2026-11-04)

The owner asked how far HUI could open its harness to people, and chose the
gateway route seam as the first step. The shape follows from HUI's own contracts:
the browser's payload types are generated at build time, the `/__hui/` dispatch is
hand-ordered and pinned by tests, and every route needs a schema and a documented
heading. So an extension is confined to a namespace HUI names, answers a generic
JSON envelope instead of adding generated types, and reaches the operator as
`extensions.json` plus two fixed routes rather than a new UI surface.

- **No privileged placement.** Path confinement replaces ordering negotiation: a
  plugin cannot claim `/__hui/settings` or race another route, so the dispatch
  chain and `routes/order.test.ts` stay meaningful.
- **Scriptable without a build step.** A plugin payload is untyped on purpose;
  its own schemas stay in the extension and out of `docs/api.schema.json`, so a
  third-party route can never break the generated browser contract.
- **Trust before breadth.** Extensions are trusted code in the gateway process,
  documented as such. The alternative — a sandbox or a child process — would need
  its own IPC contract, streaming and supervision before it could carry a first
  route, and was deliberately left to a later decision.


### The shell has an icon rail, an auxiliary sidebar and one right-panel chrome (2026-12-14)

The owner asked to rebuild the UI "similar to Hermes and Openclaw": a compact
leftmost rail of options ("Agents, Bots, Settings..." — with the names removed
so only icons remain), a contextual auxiliary sidebar (session groups in
Agents, bot names in Bots, Settings pages in Settings) and the existing
right-hand panel, unified between bots and sessions.

- **Icon rail.** The rail holds New session (the PI brand), Agents, Bots,
  Dashboard while Labs enables it, Sessions, Connectors, Usage, the gateway
  picker, and Settings pinned at the bottom. Links are icons only, with
  accessible names and HUI tooltips; there is no Agents | Bots tab strip or
  Settings footer. The gateway picker is an icon-only button with the current
  gateway's state dot and its name in the accessible label and tooltip; its
  menu carries the gateways, **Retry connection** while offline and **Add a
  gateway…**, while Settings → Gateway keeps the list's Switch, Edit, Remove
  and Add controls.
- **Contextual auxiliary sidebar.** Agents shows Search sessions, Filter & sort,
  New group and the session groups; Bots opens `/bots` with Search bots, New
  bot and the roster; Settings keeps the rail visible and lists the Settings
  pages. Page destinations without a list use the width themselves. The sidebar
  stays resizable and collapsible; collapsing hides only the auxiliary column,
  not the rail, and the restore control sits where the collapse toggle was.
- **Bots destination.** `/bots` is a route of its own: its landing is the bot
  board, drawn from the gateway's own bots, the session registry and their
  started-session work queues with no seed data. It is an overview of the visible
  bots: a heading row with *Your bots* and the fleet summary (N bots, N active,
  and working / waiting / failed pills only while each count is above zero); a
  responsive grid of cards, one per visible bot (face, name with its full text in
  a tooltip, activity, its in-flight session count only while that count is above
  zero and its working / waiting / failed crew counts, nested subagents included,
  the stat row reading *No active work* in their place when the bot has nothing
  live), each with an expand toggle.
  The board counts and draws live work only: its cards drop a finished session
  and the crew folds away every finished branch, as the bot panel's Tree mode
  does. Finished work lives in the bot panel's Work lanes (Needs you, Working,
  Recent) and behind its Tree mode's *Show N finished* toggle, never on the
  board. Expanding a bot draws, under
  its card, that bot's live crew tree in an affectUI Agent Crew layout: the live
  sessions it started and any live direct subagents side by side in one row
  under a connector bus, each card keeping a readable width (what a tray too
  narrow for the whole crew scrolls sideways, and the tree is one keyboard tab
  stop so that scroll works without a pointer), each with its live nested
  subagents indented underneath, recursively and with no cap, where every node
  is a card (status, model, activity and its own fold controls) that opens its
  session; a finished node that still holds live work stays for what it carries,
  and a bot with no live work says so. On a phone the roots stack at the tray's
  width and the tray does not scroll sideways. Only one crew is open at a time:
  expanding another bot closes the open one.
  Collapsed cards cost no tree DOM. There is no Delegated sessions lane and no
  Outputs section. A bot
  card opens `/bots/<id>` and a tree node its session. With no bots the board is
  empty: an illustrated empty state saying *Your first bot starts here* with
  **Create a bot**, and a dashed ghost overview of bot cards, with no fleet
  summary. `/bots/<id>` opens a
  bot's chat with Bots marked current on the rail.
- **Shared right-panel chrome.** The Work pane and the bot panel use the same
  `hui-side-panel` header, title, icon buttons, left-edge resizer and surface
  (`styles/side-panel.css`): a 48px header, the same control sizes and the same
  narrow treatment. Their content and open/closed behavior stay their own.
- **One narrow drawer.** Below the drawer breakpoint the rail and the active
  auxiliary sidebar slide in together from **Open navigation**; Settings uses the
  same drawer. Choosing Agents or Bots on the rail swaps the side list with the
  drawer still open (Search sessions ↔ Search bots), so the next list row is one
  tap away; choosing any other rail destination or a list row closes it, as do a
  tap outside, Escape and back. The sidebar's `data-open` is set imperatively by
  `setNavigationDrawer` and kept across re-renders, so a view change beneath an
  open drawer leaves it open and the fresh toggle and main region take their
  attributes from the drawer's state.

### A bot's prompt is four files, and only two of them travel (2026-10-25)

The owner: "whenever I want to export a Bot to share with a teammate, it contains
a lot of data that shouldn't be there", and the bot "write[s] all my preferences
to SOUL": SOUL should be "I'm X, I help Dani do X… I should do this… and avoid
doing this", not a diary of what it was told. OpenClaw's workspace is the model,
minus what HUI already has.

- **SOUL.md, USER.md, MEMORY.md, and an optional BOOTSTRAP.md.** SOUL.md is who
the bot is and how it works: timeless, no dates, no operator data. USER.md is what
it knows about the operator (their preferences, corrections, how they work).
MEMORY.md is what it chose to keep, by topic; it is not OptChat's log. BOOTSTRAP.md
is the operator's onboarding body, read only while SOUL.md is absent, inside HUI's
fixed rules. Each is a prompt section (`soul`, `operator`, `memory`) read on every
request, bounded at 20,000, 6,000, 10,000 and 6,000 characters.
- **Only the operator's turns write them.** `write_soul`, `update_user` and
`update_memory` replace one file whole, atomically (mode 0600), under the same
turn-origin gate as `set_profile`: a routine, a trigger, another bot, a session or
an import can never rewrite who the bot is or what it believes the operator
wants. USER.md and MEMORY.md have no operator write path over the API or in the
panel: the operator tells the bot, and reads them with `hui bot user` / `hui bot
memory`. BOOTSTRAP.md is the operator's alone.
- **An export carries SOUL.md and BOOTSTRAP.md, never USER.md or MEMORY.md.** The
protection is structural, not the reviewer's judgement: what describes the
operator cannot leave by accident. `facts.json` and OptChat stay excluded as they
were, and the review says what it left out. A template's memories become
MEMORY.md (reference data, labelled with its source), never the soul; USER.md is
never seeded from a template, because it describes the previous operator.
- **OpenClaw's other files are not copied.** IDENTITY.md is HUI's record and
panel, AGENTS.md is HUI's own prompt plus the working directory's context files,
BOOTSTRAP is the first conversation, TOOLS.md the Tools page, HEARTBEAT.md
routines, and `memory/*.md` OptChat's log. A bot-level AGENTS.md would give one
filename two owners and two scopes.
- **The naming follows the meaning.** `MEMORY.md` is what the bot keeps, so
OptChat's surface is the chat's **history**: `hui bot history` (the old
`hui bot memory --zoom`/`--html` still reaches it, with a note), and docs say
history where they said memory. The memory routes keep their paths.
- **Old souls are split without guessing.** `hui doctor` reports a SOUL.md that
still holds a `## What you already know` section and `--fix` moves it to
MEMORY.md, keeping the rest (doctor runs with the gateway stopped, so it never
starts a turn). The judgement part is the bot's, because a preference is not a
rule: `hui bot split <bot>` sends it the three files and what belongs in each,
and it sorts its own with its gated tools. A bot on a worker is named, not read:
its home is there. `bots.json` marks a bot `split` when it is created, when the
gateway starts and finds it without a SOUL.md, and once `hui bot split` has asked
it, so the check fails only while a bot with an older
soul has not been asked; an archived bot is never asked. Records gain only that
marker; routes, skills, facts and OptChat are unchanged, and no `hui doctor`
migration is needed beyond this check.

This supersedes the *SOUL.md only* part of [Bots write their own
SOUL.md](#bots-write-their-own-soulmd-in-a-first-conversation-2026-10-06) and
of [Bots import other platforms' templates](#bots-import-other-platforms-templates-and-export-their-own-2026-10-07)
(memories go into MEMORY.md), and the *What you already know* part of [Bots are
set up like Grok Bot](#bots-are-set-up-like-grok-bot-2026-10-06) where it says
the soul holds preferences.

### Dashboard page behind Labs → Dashboard, to iterate on it (2026-10-23)

Superseded by [The Dashboard is on for everyone](#the-dashboard-is-on-for-everyone-2026-11-06).

The owner wants one page that shows what every session is doing and how the
gateway's machine is holding up, to spot bottlenecks, and to iterate on it
before it is a default. So it sits behind `settings.labs.dashboard`, a
*Dashboard* switch on the Labs page, off by default.

- **Off, it doesn't exist** for the browser: no sidebar entry, no command
  palette row, and `/dashboard` lands home like an unknown address. On, it is
  at the top of the sidebar and in the command palette.
- **Sessions come from the list the app already holds**, with no new route:
  counts by status (Needs input, Error, Disconnected, Reconnecting, Running,
  Starting, Idle), then lists the sessions needing the operator first and the
  ones still in flight grouped by status, each with its worker when remote, how
  long since it changed and a *Subagent* mark for a child. A row opens its
  session. Archived sessions and bot chats are left out.
- **The host comes from `GET /__hui/host-metrics`**: CPU, memory, disk (the
  volume holding HUI's config), network, GPU and the gateway process. The page
  reads it every five seconds while it shows and the document is visible,
  asks again only once the last read answered, and keeps the last 60 samples
  in the browser for each card's sparkline. A card that reads above 85% (CPU,
  memory, disk, GPU; 85.1% reads 85%) is marked in the danger color; a metric the host can't report
  reads *Not available on this host*. A failed read keeps the last cards with
  the error and **Retry**.
- **The route answers whether or not the page is on**: it is read-only and
  costs nothing until asked, and one sample serves every tab for two seconds.

### Dashboard counts the sessions in flight (2026-10-27)

The Dashboard counted every session that was not archived, idle subagents of
old sessions included, so it read *1039 sessions* when 23 top-level sessions
were open.

- **A subagent is not a session here.** It is never in the total, the status
  bar or the lists; its parent's row carries a chip,
  *3 subagents*, or *2 subagents · 1 running* while any of them is not idle.

This supersedes the *Sessions come from the list* part of [Dashboard page
behind Labs → Dashboard](#dashboard-page-behind-labs--dashboard-to-iterate-on-it-2026-10-23)
where it marks a child as a *Subagent*.

### Dashboard lists show three rows each (2026-10-27)

With 200 sessions in flight the Dashboard was about 13,000 pixels tall. The
owner asked to "limit the sessions we show to maybe 3 in the list".

- **Each list shows its first three rows**, newest first: *Needs you* and each
  status group. A longer one ends in **Show all 12**, which opens that list in
  place; open, it ends in **Show fewer**. Each list opens on its own. The
  headings and the summary still count every session.
- **An open list stays open** across a metrics read and a session list refresh,
  new sessions included. It folds again when it is down to three rows or fewer
  and when the operator leaves the page.

### Needs you counts every session that stopped (2026-10-27)

The Dashboard read *Nothing needs you* in green while six sessions sat idle
with their pull requests open. The owner answered "Is not true that nothing
needs me".

- **A session that stopped needs the operator.** *Needs you* is every
  top-level session that is not running, starting or reconnecting: *Needs
  input*, *Error*, *Disconnected* and *Idle*. The summary reads *4 need you* in
  the warning color, and the list is newest first.
- **Each row says why it waits**: its status chip (*Needs input* in the warning
  color, *Error* or *Disconnected* in the danger one, *Idle* plain) next to its
  worker, subagent and pull request chips.
- **An error or a disconnect is listed once**, under *Needs you*: they always
  stop the session, so the separate *Errors* group is gone. The status bar and
  the legend still count every status.
- **With nothing waiting** it keeps *Nothing needs you*, which now only happens
  when every session is running, starting or reconnecting; the page no longer
  says *Every session is idle.*

### The phone apps wrap the web UI (2026-11-09)

The owner replaced the fully native Android app with one cross-platform shell: "what if we use a framework that
works in ios and android even if its not native? Would that allow us to build only one?", then "lets try the
capacitor solution". A native app for each phone would have meant building every feature three times, and the iOS
one cannot be built or tested without a Mac.

- **One UI.** The Android and iOS apps are Capacitor shells that load the connected gateway's own web UI, as the
  Electron app does. They bundle only a Connect page. The native side adds what a browser can't: the remembered
  gateway, the back button, other origins in the system browser, downloads, the status bar, notifications, sharing
  and permissions. `mobile/AGENTS.md` is the plan.
- **Lockstep through the web.** A use case required on the web is required on the phone unless excluded with a
  reason. The suite proves it inside the Android app's WebView and in mobile WebKit, on Linux, in every PR's CI.
  The iOS shell is built and smoke-tested on a macOS runner, so nobody needs a Mac to work on HUI.
- **What carries over.** The decision below still records why iOS was dropped as a separate native client. Its
  phone-app decisions (keyboard and wide-layout mechanics stay on the web, a tap opens a preview, one gateway at a
  time) apply to the phone apps. Kotlin/Compose as the Android client does not.

### Share to HUI opens New Session prefilled (2026-11-16)

Choosing HUI in the phone's Share sheet opens `<gateway>/new-session?share=<percent-encoded text or link>` with what
was shared already in the composer, so an agent can look at the post the operator is reading without anyone copying
a link by hand. The web owns the intake; a phone's share only has to open that address.

- **The address carries the share.** `?share=` holds the text or the link, percent-encoded exactly once
  (URLComponents plus an escaped `+` on iOS, `URLEncoder` on Android). HUI reads it on the New Session route only,
  before the route's canonicalising `replaceState` drops every query, and consumes it once: the address on screen has
  no `share` again, and a popstate, a reload or a later visit to New Session never pastes it a second time.
- **The copy is one sentence, with no colon.** The first `http://` or `https://` link in the share becomes
  `Look this post in <site> <URL>`, with the URL exactly as shared. The site is X for x.com and twitter.com, Reddit
  for reddit.com and redd.it, YouTube for youtube.com and youtu.be, Instagram for instagram.com, and otherwise the
  bare host without a leading `www.`. A share with no link is seeded as it was shared.
- **A share fills, it never sends or replaces.** The text lands in the composer, ready to edit, and Start session
  still needs a project directory, so a share creates no session. A New Session draft the operator was already
  writing stays below the seed after one blank line (`seed\n\nstored`) and is stored once, and a share brings no
  attachments.
- **One share seeds at most 8 000 characters**, cut on a character boundary, so a link with a long message cannot
  hand the composer an unbounded draft.
- **Both phones, and the web.** The same address opens New Session prefilled in any browser, and `SESS-080` proves
  the intake in the shared suite, which runs on the web and inside the Android app.
- **The iOS transport is best-effort, in two steps.** Apple documents `NSExtensionContext.open(_:)` — how an
  extension asks iOS to open its app — for the Today and iMessage extension points only; for a share extension it
  is unsupported and reported to answer `false` on iOS 18 and later, a cold start especially. The extension calls
  it first and, when it answers `false`, hands the same `hui://share?url=<value>` link to the first responder in
  its own chain that answers `openURL:` — always behind `responds(to:)`, the method's `BOOL` answer read through
  the runtime method's type encoding. A `true` answer completes the sheet; a `false` answer leaves the share on
  screen with its Copy action. No App Group is added: SideStore signs the IPA with the operator's free Apple ID,
  and free-account signing cannot use App Groups, so a share that opens neither way ends in Copy; an App Group the
  extension writes into stays the unused upgrade path, and it touches the two native targets and their entitlement,
  not this contract nor the web intake.

### Android replaces the iOS app as HUI's native client (2026-11-09)

The owner moves from an iPhone to Android: "I will be moving to android, can we
drop the changes we did of the ios app", and asked for an app "that implements
all the features that we have in HUI" so that "whatever change we do we also
implement it for android".

- **The iOS app is dropped.** Its SwiftUI code never reached `main` (draft
  PR #347 stays unmerged as an archive), and `main` loses the iOS target, the
  iOS status of every use case and the iOS fixture steps.
- **The native client is a Kotlin and Jetpack Compose Android app**, not a
  WebView shell around the web UI.
- **Lockstep starts with the Android target.** Until the shared suite has an
  Android target, use cases carry only a web status. The PR that adds the
  target gives every use case an Android status, with existing ones in a
  backlog that only shrinks, and from then on a new or changed use case passes
  on the web and on Android in the same PR.
- **The phone-app decisions below carry over.** Where an earlier decision names
  the iPhone or the iOS app (keyboard and wide-layout mechanics stay on the
  web, a tap opens a preview, the app follows the phone's text size, the app
  connects to one gateway, the web's upload progress, a secondary click), it
  now applies to the Android app until the owner revisits it.

### Use cases live in one catalogue (2026-10-21)

The owner wants a native iOS app with the web UI's capabilities, and a way to
make sure no use case is missed, now or when new features are built: "we will
have a shared e2e tests folder, each test will run in the web ui and the ios
app".

- **One list.** Every user outcome HUI supports is an entry in
  `e2e/catalogue/<area>.ts`, with an ID that never changes, the `SPEC.md` or
  `docs/api.md` section that defines it, the code surfaces it owns and its
  status on the web and on iOS. `e2e/AGENTS.md` describes the format.
- **The code says what exists.** `scripts/use-cases.test.ts` collects the
  routed pages, Settings pages, navigation kinds, Work views, tools, slash
  commands, shortcuts, transcript row and item kinds, settings keys and
  routes, and fails when no use case claims one. A surface no screen uses is set aside in
  `e2e/catalogue/not-ui.ts` with its reason.
- **Existing features start as backlog.** `e2e/catalogue/baseline.json` lists
  the use cases that have no passing shared test yet, per platform. It shrinks
  as tests land and grows only for an existing feature found later, and, until
  the shared suite has an iOS target, for a new use case's iOS entry. A new use
  case is required on the web, with its shared test.

### Keyboard-only affordances stay on the web (2026-10-21)

Some use cases are keyboard paths: chords, single-key shortcuts, arrow, Home,
End and Tab navigation, and Escape. An iPhone has no hardware keyboard to press
them, so they are web-only use cases. The outcome each one reaches is its own
use case on both platforms. On the web a visible control usually reaches it
too (Close for Escape, the Work pane's + menu for its chords); where only a key
does (searching from the command palette, copying and pasting in a terminal),
the iOS app needs its own gesture for it.

### Browser and wide-layout mechanics stay on the web (2026-10-21)

Some use cases exist because HUI runs in a browser tab: the boot screen while
the page's code downloads and its failure, copying where the page has no
Clipboard API, opening a session or VS Code in another tab or window or the
session's folder in the desktop VS Code app, restoring layouts an older version
saved in the browser, and resizing the window. Others exist only in the wide
layout HUI shows from 1100px, such as collapsing the sidebar. The iPhone app
ships its code, uses the system clipboard, has no tabs, has no older version and
is always narrow, so these are web-only use cases.

### A file list's boundary and hover path stay on the web (2026-11-08)

The Files navigator and the Diff view's changed-file list sit beside their
content in HUI's wide layout. Dragging their boundary and seeing a cut-off
name's full path on hover are browser affordances: the iPhone app is always
narrow, where the Files navigator is a drawer with no boundary, and a touch
screen has no hover. The list still scrolls, and a tap opens the file or its
diff, so only the boundary and the hover path are web use cases.

### Usage is proven in the browser (2026-11-04)

`/usage` is a page of the gateway's web UI: it reads the gateway's own recorded
local histories and draws its chart against the browser's calendar and time
zone. The catalogue records that page's outcomes as web use cases, and none of
them is proven on iOS. When the iPhone app gets its own Usage screen, that
screen is its own use case with its own shared test; until then PAGE-021 is
excluded on iOS rather than left on its backlog.

### The web's upload progress and Cancel stay on the web (2026-11-03)

A Files upload in the web app can take a long time: the body streams to the
gateway and a video may be a gigabyte. Only the browser knows how much of it it
has sent, so the navigator draws **Upload progress** and **Cancel upload** while
a file is in flight. The iPhone app imports files through its native file
importer (`fileImporter`), which draws the system's
own progress and has no in-app Cancel; a second progress bar there would
reproduce a control the phone already shows. Watching a web upload and stopping
it is therefore a web-only use case, while the gateway's larger cap applies to
both clients and the upload itself is WORK-054 on each.

### A secondary click is the web's way into a row's menu (2026-11-04)

A mouse or trackpad's secondary click on a session row opens the row's
**Actions for** menu on the web. A touch screen has no secondary click: the
iPhone app opens the same menu by long-pressing the row, so the gesture is a web
use case and the menu and its items stay shared ones.

### The iPhone app follows the phone's text size (2026-10-26)

The web's Appearance page offers five Text size stops that scale every text size
in the interface together, and SET-011 proves that. The iPhone app does not
offer the option: the owner decided it should draw at the phone's own text size
instead. "I'm okay with using the default font size from iphone, I wouldn't add
that option there." So Text size stays a web-only use case, the app has no Text
size control, and every style it draws scales with the phone's text size setting
through iOS's own type scaling. An app that read `~/.config/hui/settings.json`'s
`textScale` on the phone would apply a setting the phone's user cannot see or
change there.

### On a touch screen, a tap opens a preview (2026-10-21)

Some previews open only on hover: the card of a pull request mark or of a pull
request link card in the chat, and a Jira mark's card. A touch screen has no
hover, so the iPhone would lose them. The owner: "if for example they click on
the pr or the jira task, they see the popover, and if they click on the popover
they navigate to the link".

- **Touch.** A tap on a pull request mark or link card, or a Jira mark opens
  its preview. A tap on a pull request's or Jira item's preview opens the pull
  request or the work item; a tap elsewhere closes it.
- **Pointer.** Unchanged: hover opens the preview, as does keyboard focus on a
  pull request or Jira mark, and activating one of those marks opens its link.
- **Where.** The iOS app will open previews this way. The web on a touch screen
  should match it; until it does, a tap there follows the mark's link as a click
  does.
- **Tests.** One shared test serves both: the fixture opens a preview with hover
  on the web and a tap on iOS, and follows the link by clicking the mark on the
  web and tapping the preview on iOS, so these use cases stay ordinary, not
  excluded.

### The iOS app connects to one gateway (2026-10-21)

The iPhone app is a client of one HUI gateway at a time. Its address comes from
the Connect screen or the `-HUIGatewayURL` launch argument, and the app
remembers the last one that answered. The Connect screen also offers the
gateway's own **Name**, the name every client sees: an empty field keeps the
name the gateway reports, and a typed name is saved through
`PUT /__hui/settings` (after reading the current document) before the gateway
loads. Before it shows the session list, it asks
the gateway for its version: a gateway older or newer than the app gets a notice
naming both versions, and a development gateway, which has no version, gets
"Development gateway: its version is unverified." An address that answers with
something else is refused with "This address doesn't answer as a HUI gateway."
Versions compare as `hui update` compares them, so a prerelease is older than
its release. A development gateway can't produce the older and newer notices, so
the app's unit tests cover them. The web UI needs none of this, because the
gateway that serves the page is the one it talks to, so these are iOS-only use
cases.

### Bots are always on (2026-10-20)

The owner: "in this version, bots should be available by default as well,
instead of being under a lab feature flag". Asked whether to keep a switch, he
chose none. This supersedes [Bots stay behind an opt-in Labs setting while they
are a preview](#bots-stay-behind-an-opt-in-labs-setting-while-they-are-a-preview-2026-10-07).

- **No switch.** Settings → Labs → *Bots* is gone. The Bots tab, bot chats,
  routines, triggers and calls are always there, and every Durable session is
  offered `message_bot`.
- **Nobody keeps bots off.** An operator who had them off gets them. A saved
  `labs.bots`, or the older `bots.showTab`, is not read, and the next settings
  save drops it. That leaves nothing to migrate, so `hui doctor` has no check
  for it.
- **Labs stays** for its other flags.

### Resting bots sleep, and a green dot means done (2026-10-19)

The owner found the roster's status unclear: a pulsing green dot meant *active
now*, so a bot at work looked finished. "Maybe those that aren't doing anything
can be 'sleeping', then working has nothing, and the green pill only when
they're done."

- **Done is a finished turn nobody has read.** The gateway already marks a
  bot's chat unread when a turn ends while no one reads it, so the roster needs
  no new state. Opening the chat reads it, and the bot sleeps once you leave.
  The green dot replaces the row's separate unread dot.
- **Sleeping is a face state.** The faces get an eleventh state, *sleeping*:
  closed eyes and slow breathing in the bot's own color (offline also greys
  it). The *z* badge says the same for a bot with an emoji.
- **Work has no badge.** The thinking and summarizing faces show it; the
  pulsing green and orange dots are gone.
- **The open bot stays awake**, as its chat header and panel show it.
- **The status stream's unread marks win**, as its statuses already did, so a
  bot list read just before a turn ended never puts a finished bot back to
  sleep. Rows are keyed by bot, so a reordered list never shows one bot's state
  or hop on another's face; a face that moves ends its hop.

### Every assistant message stays in sight (2026-10-19)

The owner's on-call bot posted its "what to check" message, with the links to
open first, in the middle of its turn, before starting its helpers. Once the
turn ended, the chat folded that message into the run's disclosure with the
tool calls, and only the turn's last message stayed visible, so it read as
hidden reasoning. Now every assistant message keeps a row of its own, live or
settled; only what comes between messages (thinking, tool calls, errors) folds.
A finished turn looks as it did while it ran. The cost the owner accepted:
short in-between notes ("Checking the logs.") stay visible too. Presentation
tools (`present_media`, `show_widget`, `ask_user_question`, `message_bot`) keep
their own rows as before. Link previews still render only under the newest
assistant message; the links themselves work in every message.

### Automated messages steer, and every steer goes in at once (2026-10-30)

The owner got tired of watching a watcher's, a subagent's or a bot's message sit
in the queue until the turn in progress ended, and of several of them arriving
one turn apart: HUI now brings every message it delivers on someone else's
behalf into the turn already running, and a turn takes them all together.

- **The operator's own messages keep their chosen delivery.** Send steers, Enter
  queues a follow-up, and a message to a bot that is busy still waits behind the
  turn, as typed.
- **Everything else steers.** A watcher's settle, a subagent's completion or
  `sessions_send` message, another bot's tag or a bot's reply to an agent
  (`message_bot`), and a trigger's delivery join the turn going on, before its
  next model call, without aborting it; an idle conversation runs the message as
  its next turn. Nothing waits for a turn to end first, and a message that would
  have waited is no longer editable in the queue because it is already read.
- **Routines keep their own turn.** A routine waits for the answer to its own
  prompt, which steering would replace with the turn it joined.
- **A trigger steers unless the operator says otherwise.** Added triggers are
  created with `delivery: "steer"`, the compact summaries-and-links form; a
  trigger saved before this, or one whose box was cleared, still queues the
  full-context follow-up it always did.
- **All of them at one boundary.** Where the runtime offered a choice of
  placing one queued steer per boundary or all of them, HUI places all of them:
  Durable's and the older PI SDK worker's steering mode is `all`. Three reports
  that arrive while a tool runs reach the model in one request, not three.

### Chats show who sent each message (2026-10-16)

The owner found agent and bot exchanges hard to read: a bot's reply showed in
the agent's chat as the operator's bubble, under *You*, with its raw
`[from @grace · hop 2]` header. Every message HUI delivers on someone else's
behalf now shows as theirs, in group-chat style:

- **On the left, with the sender under it.** Only the operator's own words stay
  on the right. A bot's message has the bot's face beside a bubble tinted with
  its color and its name under it; a session's (a tag, `sessions_send`, or a
  subagent's task from its parent) has a neutral chat icon and the session's
  title; a routine's or a trigger's has their icon and name (a trigger's
  summary beside it). The bot's or session's name opens its chat when HUI
  knows it; a bot HUI doesn't know (bots off, deleted) shows its `@handle`.
- **Without the header.** The bubble shows what the sender wrote, Markdown as
  the agents write it (routine and trigger prompts stay plain); Copy and Reply
  take that text. Rewind is not offered: the message was never the operator's
  to edit and send again.
- **The same senders the gateway trusts, and one it does not.** The chat
  attributes exactly the headers `botTurnOrigin` reads (plus `sessions_send` and
  a subagent's task), so a message shows as someone else's when the bot's gated
  tools refuse to treat it as the operator's. A header a bot wrote itself, when
  HUI delivered the text untagged (the handle without its `@`, or a
  `· <note>` after it), shows as that bot's too: presentation only, since the
  gateway still reads a turn by HUI's own headers, never by one a bot wrote.
- **What an agent hands a bot stays in sight.** Its `message_bot` call keeps a
  row of its own after the turn folds: *Sent to <bot>* (or to the calling
  agent's session) with the bot's face and the message's first paragraph, the
  whole message one click away.

### Bots can notify the agent that handed them work (2026-10-16)

The owner wants a coding agent to hand a PR shepherd its PR and a compact
record of the decisions already made. The shepherd fixes CI and conflicts,
but sends human and code-reviewer comments back to that same agent for a
decision. Bot-to-bot handoffs remain supported. This extends the one-way
session tags below without opening general cross-session messaging.

- A session's tag carries its gateway-generated `agent:<session id>` return
  address in the attribution header. The title stays sanitized and bounded.
- A bot replies with `message_bot({ to: "agent:<id>", message })`. HUI accepts
  it only when the bot's own received-message history or current run input
  contains a handoff with that address. Forwarded body text and assistant
  quotes grant no route. Ordinary sessions cannot use return addresses.
- A reply prompts an idle calling agent or queues behind a busy one, attributed
  to the bot. It never counts as the operator. A missing or archived agent,
  or a subagent that already finished, fails visibly rather than redirecting
  the notification elsewhere.
- Existing bot tagging policies, disabled-bots checks and hourly budgets stay
  in force. The three-hop bound follows the turn a reply starts: a tag the
  session sends from that turn is the next hop. A later turn (the operator's,
  a subagent's report, a routine or a trigger) starts a new chain, with the
  hourly budgets as the backstop.
- Any turn of the bot may reply, a trigger's too: a reviewer's comment that
  wakes the bot can reach the session that handed it the PR. The session reads
  the reply as the bot's words, never as the operator's instructions.
- Return addresses live in the existing transcript, so later watcher turns
  can use them without a new routing store or a registry migration. Old tags
  without an address remain readable; their replies stay in the bot's chat.

The contract is [docs/api.md#tagging-bots](docs/api.md#tagging-bots).

### Bot exports are templates, reviewed for personal information (2026-10-16)

The owner wanted Export to make something another person can import: "I want a
subagent to judge what should be removed, and what should be under the judge of
the user importing the template. For example, if it contains the name of the
user, it should always ask it anyways, if the template is for a pr autoapprover
its okay to include the scripts etc, but maybe the rules of when and when not to
approve should be disucussed with the user". Offered an exact backup beside a
cleaned template, he chose only the template; Settings' utility model as the
reviewer; the bot asking the new owner in its first chat; and triggers, the
scripts beside a skill and a list of what the bot needs, all in the first
version. This supersedes the export half of [Bots import other platforms'
templates and export their
own](#bots-import-other-platforms-templates-and-export-their-own-2026-10-07);
its import half stands. The contract is
[docs/api.md#importing-and-exporting-bots](docs/api.md#importing-and-exporting-bots).

- **Every export is a template.** Nothing copies a bot exactly any more: what
  leaves is cleaned and reviewed, and its memory never leaves (`?memory=1` and
  `--memory` go). A bot still in its first conversation, without SOUL.md, can't
  be exported yet. A version 1 export, memory included, still imports.
- **Four groups.** Each passage is **kept** (it travels as it is: what the bot
  does and how, its procedures and scripts), **removed** (it never leaves: facts
  about the operator and the people around them, private links and
  identifiers, secrets), **asked** (the answer is the operator's own: it becomes
  an `[ask: …]` mark and the new owner gives theirs, as their name or the
  repositories and channels to watch) or **confirmed** (it travels as a starting
  point the bot agrees with the new owner before acting on it, as when to
  approve a pull request and when never to). A removed or asked passage goes
  wherever it appears in the bot; a kept or confirmed one only where it was
  found.
- **An automatic cleanup first.** Before a model reads anything, the operator's
  names become `{{user}}` (the profile name, the account's full name, and a
  `first.last` user name that full name bears out), and so does any word of them
  of three letters or more as written, unless it is a common word (Will, Mark);
  home folder paths become `~`; and e-mail addresses, the machine's user and
  host names and worker names inside a path, address or link, `*.ts.net` names,
  IP addresses other than loopback, Slack IDs and text shaped like a key or
  token become `[removed]`. The cleanup is listed with the reviewer's changes but
  can't be moved: the reviewer reads, and the export starts from, the cleaned
  text. A replacement, question or need the reviewer writes is cleaned the same
  way before it is shown.
- **Then the utility model reviews it**, a part at a time (a long file in
  chunks), as a plain model call with no tools. It quotes the exact passages it
  would change, each with its group, its reason, a short replacement and, when
  asked or confirmed, the question for the new owner, and lists what the bot
  needs to work (a signed-in CLI, a listener for a trigger). HUI applies the
  quotes itself, on the cleaned text, the longer one where two overlap among
  the changes not kept, drops quotes it can't find or shorter than four
  characters, and puts plain wording in place of a replacement or question that
  repeats a removed or asked passage: the reviewer never rewrites the bot, and
  text it reads can't make it do more. Without a utility model, or for a part where it fails, only the
  cleanup runs, and the review says which parts the model didn't read.
- **Scripts are kept whole or left out.** Markdown (SOUL.md, a skill's Markdown
  and text files, prompts) changes in place; a script or other file beside a
  skill is never rewritten, and the reviewer reads a cleaned copy of it. A
  removed passage or a cleanup hit in it makes the file stay behind; an asked or
  confirmed one keeps it as it is, as a confirmed file whose question asks the
  new owner to change it. The operator can move either way. Dotfiles and
  dot-folders, `node_modules`, caches, logs, links, binaries and oversized files
  always stay behind, and scripts arrive without permission to run (the bot runs
  them through `bash` or `python`).
- **The operator decides what leaves.** ⋯ → Export… shows every change by group
  with its reason and a group picker, what the bot needs (each line kept or
  removed the same way), what stays behind and why, and every file as it will
  be saved, following the picks. The gateway keeps each bot's latest review
  until it restarts: **Download** sends only the picks, and when anything the
  export holds changed since, or the review is gone or replaced, it is refused
  and the review runs again. What was removed stays in the dialog, never in the
  file. `hui bot export` prints the same review with its id and asks before
  saving; `--review <id> --set <change>=<group>` saves that review with other
  picks, and `--yes` saves without asking.
- **What travels.** Name, title, description and look; model and utility model
  by bare id, thinking level and voice; who may tag it; SOUL.md; each of its own skills'
  folders, as above (one whose name, or a file whose path, gives the operator
  away stays behind); routines, their times read in the importer's time zone (a
  routine that runs once stays behind); triggers (name, filter, prompt and
  cooldown, never their link; a filter value the cleanup or the reviewer
  touches is left out and becomes an open point); the built-in tools and its
  own skills it has turned off; the open points; and what it needs. Nothing
  else: no handle (an import makes one from the name), no path, no export date,
  a fixed date inside the zip, and a file name made from the bot's name.
- **The new owner agrees it in the bot's first chat.** The import preview lists
  the open points and what the bot needs, and shows every trigger and skill file
  in full: imported text is untrusted, as all of it. `{{user}}` becomes the
  importer's profile name ("the operator" without one) in its name, title and
  description, its Markdown and its prompts. The open points go into SOUL.md
  under *Not agreed yet*, each saying where it is and who settles it (a trigger,
  which the bot may change itself in any turn or the operator can, on its Routines
  page), with room kept for them before
  the soul's 20,000 characters cut the persona.
  The bot speaks first: a kickoff asks it to greet the operator and go through
  them, a question or two at a time, then rewrite its soul without that section
  (on an older worker it waits for the operator's first message instead).
  An imported bot's first turn, this one or a template's first message, is not
  the operator's: its gated tools refuse, as in a routine's turn, so it can't
  rewrite its soul or profile before the operator has said a word. That only
  holds the first turn back; the preview, which shows everything, is what
  protects the new owner. Routines and triggers start disabled, as every
  import's; a trigger gets its link from **New URL**.
- **What the reviewer missed, the operator adds.** *Missed something?* takes a
  passage copied from the text no change touches, with the same groups (what a
  removed one becomes, what the new owner gives for an asked one); the gateway
  checks it against the held review, as the dialog does, and refuses wording of
  the operator's that the cleanup would change. `hui bot export --add` does the
  same. The reviewer reads every part twice and both reads count.
- **Not yet.** Editing a passage or undoing the cleanup in the review (the zip's
  files stay plain text), and the files beside other platforms' skills.

### Agents and bots tag bots by @handle (2026-10-16)

The owner asked for bots to tag each other, each bot "like a skill so both
agents and bots knows him and knows whether they need to tag him for a task, or
never tag him", with `@ada` sending something to Ada, for agents and bots
alike. Of the options offered he chose tags that don't wait for an answer, the
operator's `@ada` handled by the chat's own agent, and three choices of who may
tag a bot. The contract is [docs/api.md#tagging-bots](docs/api.md#tagging-bots).

- **A bot reads like a skill.** Its description (`description`, at most 500
  characters, which its Settings page now edits) is the routing text: what it
  does and when to tag it, its title standing in without one. Who may tag it
  (`tagging`: `anyone`, the default and never stored, `mention` or `nobody`) is
  the operator's alone: the Settings page, `PATCH` and `hui bot edit --tagging`.
- **Fire and forget.** A tag works as `message_bot` already did between bots:
  delivered like a message, answered in the bot's chat, nothing coming back. A
  session can't be tagged, so a bot answers a session's tag in its own chat,
  where the operator reads it.
- **The operator's `@ada` goes through the chat's agent.** The message reaches
  the chat's agent (or bot) as typed; its prompt says a bot the operator tags is
  to get what they ask, with the context it needs. One way to tag for everyone,
  and the bot gets the context the operator's words assume. The composer
  suggests bots after `@`, before the files it already suggests: never the bot
  whose chat it is, an archived bot or one nobody may tag.
- **HUI enforces who may tag.** A *Nobody* bot is in no list, and
  `message_bot` refuses it. An *Only when @mentioned* bot is listed apart, and
  `message_bot` reaches it only when the operator named `@handle` in the
  message that started the tagger's run or one that joined it since; a
  routine's, a trigger's, a bot's or a session's message never counts, nor
  what HUI writes itself (a subagent's task or report).
- **A session's tag is not the operator.** For the bot it reaches, it counts as
  another bot's message does: it never rewrites SOUL.md, the profile or
  routines, and it is hop 1 of a chain.
- **No new loops.** A session can't be tagged, so its tags only start chains,
  which three hops still end. A bot's subagents don't tag: the bot does, within
  its chain's hops. A session shares its hourly budget with its subagents.
- **Every Durable session tags.** A session on a remote worker reads the list
  from the gateway on each request, as a bot there does. Sessions still on PI's
  SDK worker don't tag, and their composers suggest no bots.

### Explicit bot knowledge (2026-10-18)

The operator can manually save facts, preferences and decisions in the bot
panel's **Setup → Memory** page. Each entry keeps its manual source label,
creation/update time and revision. Edit corrects the current knowledge;
pin moves it before ordinary entries; Delete asks for confirmation and removes
it from future requests. Earlier conversation messages and OptChat summaries
remain intact, so this is not an erase-from-history operation.

This is a separate additive `facts.json` in each bot's private home, on its
worker when it runs there, never a replacement for OptChat or SOUL.md. Every
chat request reads the current entries; the existing call helper also reads
them, preferring explicit knowledge over older summaries. All entries are
included (at most 40, each 500 characters), pinned first. Only the operator's
manual UI/API saves change them: no extraction, background inference or new
model calls. An older or offline worker reports explicit unavailability,
never reads a different memory on the gateway. Template exports exclude this
personal knowledge. Concurrent edits require the current per-entry revision.

### The bot panel is a profile you can resize and expand (2026-10-16)

The owner: "the sidebar they have needs to be improved. Right now it cannot be
expanded, it has useless information, like the soul, memory etc. Check how
other bots harnesses do it, like grok bot, openai dots, opendots or hermes
bots". OpenAI's Dots opens a profile beside the chat (the face, its name, when
it was last active, call and message buttons, then what it is doing, has
scheduled and has made) and keeps the persona, the memory and the model out of
sight. Grok Bot's info pane holds the bot's screen and its routines, leaves
memory to asking the bot, keeps models "beneath the interface" and does not
resize. OpenDots edits a bot in a dialog and gives the space beside the chat to
its work. Hermes Desktop docks only the bot's schedule beside the chat, folded
away, puts the persona under Advanced in a dialog, and lets every pane be
dragged wider. None shows a memory's internals. From three clickable mockups the
owner chose the profile with pages (over Routines | Tools | Settings tabs and
over Activity | Settings), both a draggable edge and an Expand button, and
Soul and Memory leaving the panel rather than shrinking to a row each.

- **An overview, then pages.** The panel opens on the bot's overview: who it is
  (face, name, role, what it is doing; Call and Edit), what it does on its own
  (routines and triggers with their switches, and their latest runs together
  as Activity) and how it is set up (Model, Tools & skills, Calls, Workspace).
  Rows open the Routines, Triggers, Tools & skills and Settings pages, which
  are the old tabs' content; each has a way back. Wide, the overview splits in
  two columns. Each bot opens on its overview.
- **Resizable and expandable**, as the Work pane: a dragged or keyed left edge
  whose width the browser remembers with open or closed (`hui.bot-panel`; a
  record from the tabbed panel keeps its open state and starts at 344 px), and
  Expand, never remembered, which keeps the chat mounted underneath, hidden, so
  a reply streaming in, a draft and the scroll are there when it comes back.
  Escape brings the chat back before it could reach the chat and stop a turn.
- **Soul and OptChat internals leave the panel; neither changes.** The bot still writes
  SOUL.md in its first conversation and follows it, and OptChat still keeps
  every message. `hui bot soul` replaces SOUL.md, `hui bot memory` reads the
  memory (`--zoom`, `--html` for its browse page), the roster still warns while
  summaries keep failing, and the bot's first save tells the operator to change
  SOUL.md by telling it. This supersedes the Soul tab of [Bots write their own
  SOUL.md in a first conversation](#bots-write-their-own-soulmd-in-a-first-conversation-2026-10-06)
  and the panel's tabs of [Bots are set up like Grok
  Bot](#bots-are-set-up-like-grok-bot-2026-10-06).
- **Browser-only.** No route, record or stored format on the gateway changes,
  so no `hui doctor` check is needed.

### A bot's panel shows the work it started (2026-11-25)

The panel's overview said what a bot does on its own (routines, triggers, their runs, its cost) and never what the
sessions its chat started are doing, so the operator read that off the Agents list. Under its profile, the overview now
draws **Work** first among what the bot does on its own: the sessions the bot started with `create_session`, in three
lanes read from their live status: **Needs you** (a question waiting, an error, a disconnected
machine, or a run that failed and left the session idle), **Working** (a turn starting, running or reconnecting) and
**Recent** (everything else, a failed worktree creation included, since that is not a status). A session sits in one
lane and is counted once; the section's header counts the lanes it has (*1 needs you · 1 working · 7 recent*) and a
bot that started nothing says so in one calm line. Each row is two lines the operator can scan: a state glyph at its
leading edge — a message mark for a question, an alert for a failure, an alert for a machine HUI cannot reach, a
spinner for a turn at work, an unread dot, a quiet ring at rest — then the session's title, and under it its status in
words ("Running", "Waiting for your answer", "Error", "Idle") followed by the one line the Run status section prints
for the same session: the question it holds, why it stopped, the worktree it is preparing, its plan's done of total and
current step, or its latest pull request. How long ago it last moved keeps the row's end. A row holding a question or a
failure carries its tint and a rule down that leading edge, deepening under the pointer or the keyboard; a machine HUI
cannot reach sits in the same lane and keeps a plain row, because it is nothing the operator can clear. An unread row's
title is heavy. Its link is `/sessions/<id>`, and a plain click or Enter opens that chat in the app,
while a new-tab or new-window click (and Ctrl, ⌘, Shift or a middle click) keeps the bare link. The queue draws its
first eight rows and **Show N more** draws the rest in place, per bot and never remembered.

### A bot's panel shows the run its chat carries (2026-12-14)

A bot's chat owns the run its operator reads: its Goal, its Task progress plan, the latest batch of helpers and its
background watchers. The header pill that drew them on an ordinary conversation is not drawn on a bot's chat at all —
not the trigger and not the popover — because the panel beside that chat is the surface, and the two would have said the
same thing twice. The panel's overview draws those same four sections, in that order, in one card directly under
**Work**: the goal with its controls and its measured runs, the plan with its steps, Recompute and total, the helper cards
and the watcher rows, all the markup the popover holds and none of its own. Its Goal section names the goal's own state
in every case (*Goal paused*, *Goal blocked*) rather than leaving the word to a head, because the sidebar has no popover
head above it. A conversation with none of the four adds no card. The card follows the chat live, without the panel being
reopened: a helper that starts, a plan that moves or a watcher that settles redraws it. A helper card's Open control opens that
subagent's session as it does in the popover, and closes a popover only when it sits in one. The panel's content is built
by the chat's own pane, which owns that conversation's goal editor, its plan refresh and its watchers, and it skips its
report — and so the shell's redraw of the panel — while one of those inputs matches the last one it sent, so a chat that
redraws for its own reasons never redraws the panel. The docked panel stays open by default on a wide window and a phone
opens it as a sheet (see [The bot panel is a profile you can resize and
expand](#the-bot-panel-is-a-profile-you-can-resize-and-expand-2026-10-16)); a previous bot's run never paints on another
bot's panel. With the panel closed, the bot-panel toggle carries the state as a 6px dot in its corner — the warn tone
for a question, the danger tone for what the run flags (a blocked goal, a failed helper, watcher or session), the accent
while work is under way — read from the same run the panel's own sections print, so a failure their batch has stopped
showing leaves no dot behind. Its accessible name stays *Show the bot panel*.

### A bot's roster row counts and lists the work it started (2026-11-25)

A Bots tab row now carries what its bot has in flight: a small count of the sessions in **Needs you** and **Working**
(Recent never counts) in the row's top line, hidden at zero, and appended to the row's accessible name (*2 sessions in
flight*). The name gives way and the time keeps its place, so the row never widens. A trailing disclosure after the ⋯
menu opens the same work in place, under the row and outside its hover and focus styles: the bot's own chat first, with
its latest activity, then the sessions it started with their status in words and their times, each once. A bot that
started nothing has no disclosure; hidden and archived bots have neither count nor disclosure. The panel and the roster
read one projection of the session registry per registry update, built only while the Bots tab or a bot's chat shows,
from the same `createdBy` view Run status's Sessions section reads; nothing is written or backfilled, no `/__hui/` route
changes and no new timer is added: the relative times age with the roster's own thirty-second redraw.

### Listeners are the only triggers (2026-10-09)

Asked whether the listener was now the only way to add a trigger, the owner
answered: "It should be the only one". This supersedes the GitHub, session and
webhook sources of [Triggers wake bots on GitHub, session and webhook
events](#triggers-wake-bots-on-github-session-and-webhook-events-2026-10-07) and
all of [Slack triggers wake bots on review
pings](#slack-triggers-wake-bots-on-review-pings-2026-10-08); the rest of the
first stands, and so does the listeners' decision below. A listener can watch
any of those services instead. The contract is
[docs/api.md#triggers](docs/api.md#triggers).

- **What went.** HUI's GitHub pollers, its watch of the sessions a bot started,
  webhook calls, the Slack poller and HUI's Slack connection (Settings →
  Integrations → Slack, `/__hui/slack`, `hui slack`), the add form's choice of
  source and its Review requests preset, and the `triggers` tool's `add` and
  `update`.
- **What stays.** Listener triggers and their URL on the tailnet, their filters,
  each event once, the listener's health on its trigger, cooldowns, the hourly
  cap, catch-ups, the linked pull requests read into a delivery, Test, New URL,
  `hui bot trigger`, and the tool's `list` and `remove`.
- **Only the operator adds or changes a trigger.** Every trigger's URL is a
  secret, and what its listener reports can be the operator's own messages: the
  reasons webhook, Slack and listener triggers were already the operator's.
  *(Superseded by [Bots manage their own routines and triggers, in any
  turn](#bots-manage-their-own-routines-and-triggers-in-any-turn-2026-12-18): a
  bot adds and changes its own triggers and routines in any turn, and the URL's
  secret stays out of the model; the rest of this decision stands.)*
- **Stored data.** `bot-triggers.json` keeps loading: a trigger of a kind that
  went is a record HUI can't read, kept aside and never run. `hui doctor`
  reports those triggers and the files their kinds left
  (`bot-trigger-cursors.json`, `bot-trigger-slack.json`, and `slack.json` with its
  token); `hui doctor --fix` deletes them, the triggers' runs included. Asked
  whether to keep a copy, the owner chose deleting with none.

### Listeners report what HUI doesn't read itself (2026-10-08)

The owner can't create a Slack app in his organization, so Slack triggers' own
connection is closed to him, while the Slack MCP his job gives him (Claude's
Slack app) reads the same pings. Wiring that MCP into HUI was built and set
aside before it shipped: "this mcp is only related to my job, so what we want to
implement is accepting a kind of 'listener' that would allow us to configure
this mcp". Of the shapes offered he chose a push endpoint, a source any program
can feed rather than one for Slack, and HUI's side first. The contract is
[docs/api.md#triggers](docs/api.md#triggers).

- **A source anyone's program feeds.** A listener trigger has a URL with a secret
  token, made, shown once and replaced like a webhook's and answered by the same
  route on the tailnet. Creating a trigger, and replacing its token, answer
  `hook: { token, path }` once; for a bot whose chat runs on a worker,
  `hook: { token, path, worker }`, where `worker.url` is that machine's own
  loopback address for it and `worker.error` says why HUI has none to give. The
  program (a listener) watches what it watches, as
  often as it likes, and after every check posts `{ events }`: each with its own
  id, one line, details, a time, links and fields. Nothing about any one service
  is in HUI; the work Slack listener lives with the owner's job setup.
- **HUI keeps each event once; the listener keeps its place.** HUI remembers the
  ids a trigger was told in the same write as the delivery they decide, so a
  report sent again (the listener never heard the answer, or restarted) wakes
  nobody, and an event older than the trigger never does. The listener tracks
  what it has read: HUI refusing a report (bots off) records nothing, and the
  listener sends those events again later.
- **Slack's safeguards, when the event says so.** A trigger narrows events by a
  field (`fields.channel`), by a linked pull request, which the delivery carries
  as a Slack trigger's does, and leaves out events the listener marks as a bot's
  or from outside the operator's organization unless it allows them.
- **Silence shows.** An empty report is a check-in: no delivery, no turn. The
  trigger shows the latest report, the problem a listener reported, and that it
  has said nothing for five minutes or since the gateway started, so a listener
  that stopped never looks like one that watches.
- **Not yet.** The work listener itself, and one listener feeding several
  triggers (it reports to each URL instead).

### Bot faces get more shapes and ears, and bots can restyle themselves (2026-10-08)

The owner asked for more kinds of bots, after how others do it. OpenAI's Dots
let you pick a shape, color, eyes, glasses and accessories (makers built on it
add animals through ears); Grok Bot has one round face, or a generated or
uploaded picture; Hermes Agent only text personas and terminal skins. From a
gallery of options he chose "shapes + ears", all eight new shapes, faces that
stay as they are, and bots that change their own look.

- **Shapes.** Star, Flower, Cloud, Drop, Ghost, Pill, Block and Hexagon join the
  five, in the same plush style and expressions.
- **Ears.** `avatar.ears` (optional, no format change: absent means none) puts
  cat, bear or bunny ears, an antenna, a sprout or horns on any shape. They are
  placed from each outline (a pair on the shoulders leaning with it, a single one
  on the top), move with the body and keep the shapes' colors and states; a small
  face's view box grows only as far as tall ears need.
- **Faces stay.** A bot's id still picks among the first five shapes and never
  picks ears, so no bot that was never styled changes.
- **Bots restyle themselves.** `set_profile` takes the look's keys (a color also
  by palette name) under the same rule as a name: only in a run with no input from
  a routine, a trigger or another bot.
- **Later, if wanted:** Dots' accessories (glasses, headphones, hats), eye styles
  and a custom color picker.

### Slack triggers wake bots on review pings (2026-10-08)

The owner: "usually people in my team pings me to review PR's. Getting marked as
reviewer doesn't mean I should review it, but if someone pings me in slack it
does." So the signal is a teammate @-mentioning the operator, or messaging them
directly, in Slack, usually with a pull request link, and nobody has to mention a
bot or change how they work. A Slack trigger wakes a bot on those messages, and
its delivery carries the linked pull requests, so a bot without a shell can
review from it alone. The contract is
[docs/api.md#triggers](docs/api.md#triggers) and
[docs/api.md#slack](docs/api.md#slack).

- **Read as the operator, through search.** The operator creates a Slack app in
  their own workspace from HUI's manifest (user token scopes only, every one
  read-only, no bot user) and connects its User OAuth Token in Settings →
  Integrations → Slack or with `hui slack connect`. The gateway polls
  `search.messages` about every minute: `<@me>` for mentions, `is:dm` for
  direct messages. Only matching messages travel, one token does it, and a poll
  after a gap reads what was missed, which a gateway on a laptop that sleeps
  needs. Socket Mode would need an app-level token as well, a connection held
  open, user events for every kind of conversation and, on every reconnect, a
  catch-up through each conversation's history. `search.messages` is Slack's
  Tier 2 (about 20 requests a minute) and a poll makes one or two. Slack labels
  it legacy and recommends its Real-time Search API, but that API is meant for
  searches a person starts in an AI app, with per-user limits that steady
  polling would run into.
- **Fewest scopes, each for one reason.** `search:read` finds the pings;
  `users:read` names who asked and tells bots, apps and Slack Connect people
  apart; the four `*:history` scopes read the parent of a thread reply, whose
  pull request link often sits in the parent, in each kind of conversation.
  Nothing lets HUI post, react or edit, and no code path tries.
- **Never twice, never an edit, never a flood.** The poller's cursor (when the
  previous poll started, and the messages seen since shortly before) is saved
  before any event goes out; the first poll is a silent baseline, and a trigger
  never takes a message older than itself. A message counts once, and only when
  it is newer than the previous poll, less two minutes for search indexing, so an
  edit that adds a mention or a link never fires. Bots off, nothing is read; when
  they come back on, or the machine wakes, what came meanwhile (a day at most)
  is one catch-up per trigger, through the same cooldown and hourly cap.
- **The token stays home.** It is stored like Jira's (`slack.json`, mode 0600),
  goes only to Slack in an Authorization header, and no route, error, diagnostic
  or log carries it.
- **What a message says is information.** The delivery says it comes from
  outside HUI; a turn it starts is a trigger's turn, which the gated tools
  refuse. Only the operator adds or changes Slack triggers, since they read the
  operator's messages (like webhook triggers, whose URL is a secret). Pull
  requests are read through the gateway's `gh` when the delivery goes out, so
  the bot needs no shell and acts on GitHub as nobody.
  *(Superseded in part by [Bots manage their own routines and triggers, in any
  turn](#bots-manage-their-own-routines-and-triggers-in-any-turn-2026-12-18): a
  bot now adds and changes its own triggers in any turn, listener ones only, and
  a trigger's turn may use the `routines` and `triggers` tools; the gated tools,
  `set_profile`, `write_soul` and `bot_admin`, still refuse a trigger's turn, and
  Slack triggers no longer exist at all. The rest of this bullet stands.)*
- **Not yet, and what the first real run confirms.** Mentions of a user group
  are left for later. Slack documents the method, its tier, the `<@id>` form
  inside `in:` and `from:`, and that results follow the user's search
  preferences; that `<@id>` alone finds mentions, that `is:dm` works in this
  method (Slack documents it for the Real-time Search API), how late search
  indexes a message, and how a match marks edits, threads, bots and Slack
  Connect people are assumptions the operator's first run with a real workspace
  confirms.

### Schedules are a CLI, and bots schedule their own routines (2026-10-07)

With the Bots stack on `main` behind Labs, the owner asked: "Schedules should be a
cli as well, and can be attached to bots, so they can create them themselves."
Schedules are HUI's Automation tasks, so nothing new schedules anything: the
scheduler gains a terminal and bots gain a tool over the same tasks.

- **`hui schedule`** (alias `schedules`) lists, shows, adds, edits, pauses,
  resumes, runs and removes every task through the Automation routes, attached
  to a session (`--session`, by id or exact title) or a bot (`--bot`, which aims
  it at the bot's chat: one of its routines). Edit changes only the flags given,
  and `--bot`/`--session` moves a task. `hui bot routine …` runs on the same
  code. While bots are off, anything that names a bot, its chat or one of its
  routines prints the gateway's refusal and `list` leaves bots' routines out;
  sessions' schedules work regardless.
- **A bot's `routines` tool** lists, adds, changes and removes the routines of
  its own chat, beside `write_soul`, `set_profile` and `request_access` in the
  bot tools' extension. It is a normal switch in the Tools tab, *Manage its own
  routines*, on by default and not powerful: unlike a bot's own tools the
  operator can turn it off, and it schedules nothing but work for the bot itself
  — a prompt to its chat, or a script that may prompt it.
- **Temporary routines** end by themselves: `until` (an end time) and/or `runs`
  (a run count), after either of which HUI deletes the routine. That is the
  "every 5 minutes until #82 is green" pattern; the bot can also remove the
  routine itself, from that routine's own turn too, which then finishes. Every
  run HUI starts counts, by hand or scheduled, except a skipped one, and a run
  still going at the end finishes on its own. The operator can make temporary
  schedules too (`--until`, `--runs`).
- **Guardrails**, at the gateway, for bots on workers too: only its own chat's
  tasks (another bot's or session's are never seen or touched); at most 20
  enabled routines per bot's chat once it adds or resumes one, and Automation's
  one-minute minimum; and adding or changing one is refused in a turn that took
  a message from another bot (`[from @…]`) or anything but the operator, its
  routines and HUI's kickoff, the one that started it or one that joined it,
  judged by every input of the run as `set_profile` judges it, while the
  operator's turns, its routines' turns and HUI's kickoff may. Listing and
  removing work in any turn, since they never make more work. Changing is
  refused with adding because a change can make a routine more frequent or
  longer-lived; the operator's own routes have no cap.
  *(Superseded by [Bots manage their own routines and triggers, in any
  turn](#bots-manage-their-own-routines-and-triggers-in-any-turn-2026-12-18): a
  bot's routines are its own to add and change in any turn, prompt or script;
  the chat's tasks, the cap, the one-minute minimum and the unique name stand.)*
- **Who made it** (the operator or a bot, by id and handle) and the limits are
  optional fields of the task, so the store keeps its version and tasks from
  before load unchanged; a route body never names a maker. The bot's Routines
  tab and Automations show *made by @bot*, *until 18:00* and *3 runs left*.

### Triggers wake bots on GitHub, session and webhook events (2026-10-07)

Looking at Grok Bot's triggers ("a bot can listen for events from other apps,
watch a Slack thread or a GitHub PR"), the owner asked: "This is nice, and fits
really good some of my use cases. Listening on PR's, listening on slack
messages, etc. Is that possible?" So bots get triggers beside their routines:
what wakes them when something happens, where a routine wakes them on a
schedule. GitHub, session and webhook sources land first; Slack waits until the
owner names a workspace, and its Socket Mode connection fits the same source
contract (events in, matched against a filter, delivered through the same
cooldown and cap), since it needs no public endpoint either.

- **No public endpoint.** HUI runs on the operator's machine behind Tailscale.
  GitHub is polled, never a GitHub webhook; the webhook route answers only
  loopback and Tailscale's addresses, and Tailscale Funnel stays the
  operator's own choice.
- **Per-repo listing, not the notifications API.** Notifications would be one
  request for every repo, but they only cover the threads the operator watches
  or takes part in, under their GitHub notification settings; their reason is
  sticky per thread (one stays `mention` after the first mention), so a new
  mention or review can't be told from an old one; checks come only for
  workflow runs the operator started; and what happened (which check failed,
  who approved, merged or closed) needs a request per thread anyway. A repo's
  pull requests, sorted by their last update, answer most of it in one
  request, the rest only for what the repo's triggers want. Every request
  carries the last ETag, so a quiet repo costs 304s, which GitHub doesn't count
  against the rate limit.
- **Never twice, never a flood.** A repo's first poll is a silent baseline and
  its cursor is saved before any event goes out, so a restart never repeats
  one. Turning bots on again (or a gateway restart) collapses what happened
  while HUI wasn't watching into one catch-up delivery per trigger rather than
  skipping it: the bot learns what it missed in one message. Session events
  while bots are off are skipped (recorded), and webhooks are refused with 409
  so their sender knows.
- **Bounded turns.** Events within a trigger's cooldown (5 minutes by default)
  coalesce into one delivery that lists them; a bot takes at most 12 trigger
  deliveries an hour and at most 20 triggers; what comes past the cap waits
  rather than being dropped.
- **Only the operator widens what wakes a bot.** The bot's `triggers` tool adds
  and changes its own triggers only in turns that took no message from another
  bot or a trigger, neither the one that started them nor one that joined them
  while they ran (a trigger's event is text from outside HUI, a PR comment or a
  webhook body, which must not be able to add more triggers); it can't make
  webhook triggers, whose token would pass through the model. The operator's
  own comments and reviews never wake a bot, since a bot that comments through
  `gh` posts as the operator and would wake itself.
- **Sessions: only the bot's own, for now.** A bot watches the sessions it
  started; the owner is still deciding how far bots may reach into other
  sessions, so that rule is one function (`sessionWatchable`).

### Bots import other platforms' templates and export their own (2026-10-07)

The owner asked: "Would it be possible to import other platform templates, that
would be nice". So **+ → Import bot…** (and `hui bot import`) makes a bot from a
Grok Bot marketplace link, an OpenClaw workspace, a Claude Code subagent, a Letta
agent file, a character card, a CrewAI `agents.yaml` or a HUI export, and a bot's
**⋯ → Export…** (`hui bot export`) saves it as a zip HUI imports again. Every
source becomes one normalized template; the gateway previews what creating it
would do before anything exists, then creates exactly that. The contract is
[docs/api.md#importing-and-exporting-bots](docs/api.md#importing-and-exporting-bots).

- **Imported text is untrusted, so the preview shows all of it** (SOUL.md, the
  first message, every skill and routine prompt) as plain text, and **an import
  never turns on more than a new bot has**: a Claude Code tools list or a HUI
  export's list only turns tools off, routines start disabled, and a model is
  kept only when this gateway resolves it.
- **Memories go into SOUL.md**, under *What you already know*. OptChat's memory is
  the chat's own log, so nothing else can seed it; SOUL.md is read on every
  request and the operator edits it in the Soul tab. What doesn't fit its 20,000
  characters is listed as left out.
- **The opener is the bot's first turn**, a kickoff that asks it to send the
  opener, rather than a message HUI writes into the chat: that would never reach
  OptChat's log, so the bot would not remember saying it. It costs one turn.
- **Skills are the bot's own**: `skills/<name>/SKILL.md` in its home folder, loaded
  only by its chat, beside its directory's skills and listed with them in its
  Tools tab. They are **on**, like every skill of a bot (they are text the operator
  read, they widen no tool, and each can be turned off); routines are the only part
  that acts unattended, so they are the part that starts off.
- **OpenClaw's AGENTS.md is left out**, with the reason in the preview: it is
  OpenClaw's operating manual (memory files, heartbeats, group chats), which
  describes OpenClaw's runtime, not the bot, and would contradict HUI's.
- **Grok Bot pages are read best effort**: the bot is in the page's Next.js
  server-components payload, which x.ai can change. HUI fetches it only when the
  operator asks, from x.ai over https, bounded; when it can't read it, it says so
  and suggests pasting the bot's instructions instead.
- **Export is a zip** (`bot.json`, `SOUL.md`, `skills/`, optionally `memory.md`) rather
  than one JSON file: the soul and skills stay files a person can read and edit,
  as in an OpenClaw workspace, and importing it round-trips.

### Bots stay behind an opt-in Labs setting while they are a preview (2026-10-07)

Superseded by [Bots are always on](#bots-are-always-on-2026-10-20).

As the bots stack was about to be squash-merged into `main`, the owner asked:
"make sure that there is an optin config (like a feature flag, but in
settings) for bots while theyre wip". So bots are a preview behind
`settings.labs.bots`, a Bots switch on the Labs page ("Experimental and opt-in
features"), off by default; a settings file from before it has bots off, so
`main` never shows bots unless the operator turns them on.

- **One switch.** Settings → Sessions → *Show the Bots tab*, the sidebar's
  earlier opt-in, folds into Labs → Bots, which the owner asked to be the one
  opt-in: the sidebar's Agents | Bots switch shows exactly while bots are on. A
  settings file where the tab was on and Labs → Bots is absent reads as bots on,
  so nobody who had the tab loses bots, and the next save writes only
  `labs.bots`.

- **Off means dormant everywhere, and nothing is deleted.** The browser shows
  nothing of them: no Agents | Bots switch, `/bots` addresses land home (a
  remembered Bots tab shows Agents meanwhile), no unread marks, no Sessions →
  Bots or Models → Calls settings, and no routines in Automations. The gateway
  refuses every bot route and call and the session routes of a bot's chat, and
  starts none of their turns: messages, routines, `message_bot`, calls'
  hand-offs and a new bot's first turn are refused, and a chat that starts a
  turn anyway (Durable resuming an interrupted run) is stopped. Turning them off
  stops what bots were doing, as archiving does but without archiving them.
- **Turning them on restores everything as it was**, live, without a restart:
  their chats, memory, SOUL.md, routines and settings never changed.
- **409, not 404.** The refusal names the setting: "Bots are off on this
  gateway: they are a preview. Turn them on in Settings → Labs → Bots." It is a
  409 because the gateway's settings refuse the request while the bots exist; a
  404 would read as a bot that is gone, which clients already treat as such.
- **Routines are skipped, never failed or deleted.** A routine's run while bots
  are off ends *Skipped* with that reason. That is the scheduler's existing rule
  for a run its target can't take: the time is not run later, and once bots are
  on the routine runs at its next time.
- **Workers need no flag:** the gateway's refusals cover the bots on them. The
  clean-up queue of bots deleted while their worker was offline and the
  one-time migration of instructions to SOUL.md keep running, since neither
  starts a turn.

### A bot has every tool and skill until the operator turns some off (2026-10-06)

Reviewing the Bots stack, the owner asked to choose which tools and skills a
bot has, so it can use only those, and for the bot to extend them while it
iterates. The first design gave each bot allow-lists: new bots would start with
nothing but their own tools and ask for what they need. Later the same evening
the owner chose the opposite default: an "Available tools" selector with
everything active, powerful tools included. So every bot, new or existing, has
every tool and skill a session in its directory has, and HUI stores only what
the operator turned off. Tools and skills that appear later are on too; the
trade-off, stated in the guide, is that a bot restricted by hand gains newly
installed tools.

The lists live in the chat's `hui.bot` conversation document, so whatever host
runs the conversation (a worker host too) enforces them: its tool offer leaves
out what is off, extension tools included, and its HUI tool bridge refuses a
call to a tool that is off. The prompt lists only the skills that are on, and a
bot with neither `read` nor `bash` loads them with `load_skill`. A bot's own
tools (`write_soul`, `set_profile`, `request_access`, `load_skill`) and OptChat's
memory tools can't be turned off. The bot asks for something that is off with
`request_access`, a session question with Allow and Deny that only the operator
answers; a routine's or another bot's turn may ask too, and the question says who
started it. The bot panel gets a Tools tab between Soul and Settings, and the CLI
`hui bot tools` and `hui bot skills`. A bot on a worker keeps its lists in its
document there, which that worker's host enforces; the gateway reads and writes
them through the host, asks it what can be turned off (skills by their mirrored
paths there), and hears of the grants made there. Its chat there isn't offered the
tools that stay on the gateway's machine (watchers), which the gateway refuses
for every remote session from the same list, so its Tools tab leaves it out
rather than showing a switch that could do nothing.

Tools are the boundary, not a sandbox: with `bash` or `read` a bot reaches
whatever the user's account can, and `message_bot` lets it ask a better-equipped
bot to act (turning `message_bot` off prevents that). Isolation means running the
bot on a worker in a container.

### A staff pack seeds one Chief of Staff (2026-11-06)

The owner asked for Lauren Tan's poteto workflow adapted to HUI: the operator
talks mostly to one coordinator, the coordinator routes work to opinionated
subagents, and the method lives in skills that load on demand instead of
filling every conversation. HUI ships it as a **staff pack** (`staff/`) and
seeds it once:

- **One bot, seeded once, idle.** A fresh gateway creates *Chief of Staff*
  with the pack's SOUL.md and skills, and no kickoff turn: it costs nothing
  until it is messaged. HUI records the seed in `staff.json`; deleting the bot
  is the opt-out and HUI never creates another. Its skills live in its own
  `skills/` folder, so only its chat and its workers see them.
- **Hash-based upgrades.** The record holds the hash of every skill file HUI
  wrote and of the SOUL.md it installed. A start replaces a skill whose files all
  still match and a SOUL.md whose text still does, keeps an edited skill or soul
  whole and reports it, records a soul that already matches the shipped text
  instead of writing it, and adds only routes missing by name. USER.md, MEMORY.md
  and BOOTSTRAP.md are never written after creation. `hui doctor` reports both;
  `--fix` installs the untouched updates.
- **Every chief has a heartbeat.** HUI runs the heartbeat in the gateway, every 15 minutes, without a turn in any bot's chat. It checks each session a bot watches. An idle, waiting, errored or done watched session is reported to the watcher session; the target is never prompted. The chief reads the last reply and decides whether to send one specific followup or remove the watch, so the gateway never sends a generic continue. A report is never queued behind a turn in the chief's chat: a busy chat refuses it and nothing is queued, and the pair is remembered, recomputed from the newest facts and delivered when that chat's turn ends, with the 15-minute scan as the fallback. The heartbeat itself never starts new work, and the watch is what makes a session a candidate; no routine lives in the bot's context.
- **Workers carry the pack, nothing else.** A spawn from a bot's chat records
  `botSkills`, written as the `hui.botSkills` document in the child's creating
  commit; `skillDirsFor` loads that bot's skill folder for the child and its
  descendants. The document grants skills only: no soul, memory or bot tools.
- **Routes and checkouts.** The seed adds `planner`, `explorer`, `worker`,
  `reviewer` and `verifier`, with no model, so they inherit the chief's.
  `sessions_spawn({ worktree: true })` creates a worktree off the caller's
  checkout (on its worker) and makes it the child's cwd; a failed registry
  write rolls it back.
- **Global skills stay opt-out.** `automate-me` (shaped for HUI bots),
  `create-formal-verification-skill`, `maintain-formal-verification-skill` and
  `maintain-verification-skill` ship as bundled skills beside
  `create-verification-skill`, listed for every chat and turned off in
  Settings → Skills. They are not part of the pack.

### A PR session is its lead (2026-11-11)

A session a Chief of Staff creates with `create_session` owns one pull request and carries HUI's
PR-lead section. It does not write product code itself: it spawns an `explorer` for investigation,
a `worker` in a worktree for implementation, a fresh `verifier`, then a `reviewer`, and creates no
second session for a phase. Its own model is the orchestrator and stays fixed; each child's model
comes from its route or explicit model. A route with no model inherits the lead's model, so the
operator sets route models to make the phases use different models.

### Autonomous mode drives a session to a draft pull request (2026-11-12)

The owner wanted the PR lead without having to ask a chief for it, with the plan approved once and the pull request
left as a draft. It is an **Autonomy** choice beside Speed in the thinking picker (**Supervised** or **Autonomous**),
not a reasoning level, so it combines with any Effort. It is offered for Durable sessions in the composer and on New
Session, never in a bot's chat or a subagent, and persists as `autonomous: true`.

- **The session drives.** Its prompt carries `hui_autonomous`: investigate, then stop on the plan, written with the
  `technical-writing` skill and ending with one question that asks its supervisor to approve or correct it, and
  implement nothing before the answer. After approval, give every step to a subagent, one task each, spawn them
  without `worktree: true` so they share the session's checkout, branch and pull request (which is what lets a fix
  round see the change before it), verify, review with another model family where the routes offer one, and open the
  pull request as a draft. It decides technical matters itself and stops three times: the plan, a blocker only its
  supervisor can clear as one question at the end of its reply, and the report that the draft pull request is tested,
  verified and ready for review. The operator's own messages always come first, and where Ultra, a PR lead's phases or
  an active goal say otherwise, these steps win.
- **Pull requests stay drafts.** The session never marks one ready for review, never merges it and never deploys it:
  the operator does, and the operator decides when it leaves draft.
- **Who supervises depends on who started it.** `create_session` gives a chief's session Autonomous mode, and HUI
  reports its stops to that chief: the chief of its group, else the Chief of Staff of no group (not an archived bot),
  which starts watching it when a run ends and gets the stop through the gateway heartbeat at once, marked
  `Autonomous session` and opening a sleeping chat. A chief chat that is busy is never queued into: the report is
  refused, nothing is queued, and the heartbeat recomputes it from the newest facts and delivers it when that chat's
  turn ends, with the 15-minute scan as the fallback. The chief answers with
  `sessions_send`, which starts the session's next turn; no bot hop or hourly limit applies, and a session on a worker
  works the same way. A session the operator started in Autonomous mode is given to no chief: its stops are reported
  in its own chat, with the desktop notification HUI already sends when one of its runs ends.
- **What is not reported at once.** A stop while the session's subagents or watchers still work and its reply does
  not end on a question (they wake it), a run the operator stopped and a failed run (it retries or shows its error).
  Scans run one at a time so a stop is reported once, and a report is sent only when its facts change (status,
  goal status and objective, Autonomous flag and last reply). A report whose chief chat is busy sends nothing and
  records no fingerprint, so it goes out recomputed, once, at that chat's next run end or at the next scan. The
  fingerprint lives in memory, so a restart reports a live watched session once more; a session not open in this
  gateway is skipped. An active goal does not continue by itself in this mode: the session's supervisor takes the next
  step.
- **The chief's method is in the pack.** `chief-mode` (pack 16) tells a chief a session it started runs Autonomous,
  to approve or correct its plan with `timeoutSeconds` 0, to use `decision` only for its four cases, and to settle
  its report like a lead's.
- Turning the mode off removes the section and takes back the watch HUI gave the chief (not a chief's own, and not one
  given before the gateway last restarted), so the operator has the session back. HUI does not refuse a merge command
  in this mode: the stop before a merge is the prompt's and the repository's rule.

### An Autonomy plan takes the form its change needs (2026-11-14)

The owner does not read a long plan in prose, but a widget is not the answer either: the plan's form follows the change
it describes, and a visual is used only when it explains the change better than words.

- **The change chooses the form.** `hui_autonomous` tells an Autonomous session the operator supervises to give its
  plan the form that helps the operator judge it: a `show_widget` before/after card (following the `visualize` skill)
  for a change to a screen, a control or a layout; a `mermaid` diagram for a change to how parts fit, flow or move
  between states; a table or a chart for a comparison or a set of numbers; and a short text plan, following the
  `technical-writing` skill, when no picture explains the change better. A visual is never mandatory.
- **The plan still says the same things.** Whatever the form, it gives the goal, what changes, what stays, the evidence
  that will prove it, the risks and where it stops, keeping in prose only what the picture cannot show, and it ends on
  one question that asks for approval or a change. Neither the card nor the diagram can answer it.
- **A chief's session keeps the text plan.** A Chief of Staff that started a session reads the reply HUI delivers
  through the heartbeat and cannot see a widget, so such a session writes its plan in the reply, following the
  `technical-writing` skill as before; a `mermaid` diagram or a table is still text it can read.

This changes the plan step of [Autonomous mode drives a session to a draft pull request](#autonomous-mode-drives-a-session-to-a-draft-pull-request-2026-11-12).

### A custom group's chief is its own bot (2026-11-08)

The owner creates one custom session group per project and wants the memory, skills and rules of each project kept apart, so **a group's ⋯ menu creates its own Chief of Staff** instead of routing every project through the one seeded bot. `POST /__hui/staff/chiefs` takes the group's label, reads that group from the session-group registry, creates `Chief of Staff · <group>` with the pack's SOUL.md and skills in its own folder, sets the bot's `group`, and puts its chat in that folder: on the group's worker when it names one, this gateway otherwise. The group's project directory is where the sessions the chief creates run, not where the chief's own chat works; the chief's prompt carries the project's context file (the first of `AGENTS.override.md`, `AGENTS.md`, `AGENTS.MD`, `CLAUDE.md`, `CLAUDE.MD` there), read on every request, beside its own folder's — a directory named from the worker's home (`~/work`) is expanded by that worker. A chief needs that directory, so a group that names none gets no new chief: `POST /__hui/staff/chiefs` is a 400 with "This group has no project directory. Set it in the group's New session defaults.", the sentence its sessions refuse with, while a group that already has its chief still answers it, as asking twice does. A group whose directory is cleared after its chief exists refuses `create_session` and `sessions_spawn` with the same sentence rather than place work in the chief's own folder, and what the chief does start lands in the group's directory and on the group's machine. A chief keeps the group's project and machine for its own children and for its prompt; a group is an ordinary bot field, so an ordinary bot filed under one keeps its own directory, machine and prompt. The pack's routes are merged by name. An unknown group is a 400 and creates nothing. Asking again returns that chief (restoring it if archived), so a group never has two. The default seeded chief remains for work with no group.

A group chief's skills are installed at creation and recorded, and every later pack update reaches it the same way as the
seeded chief: `staff.json` keeps a per-bot manifest (`{ version: 2, bots: { <bot id>: { packVersion, installedAt, files } } }`),
a version 1 record is read as the seeded bot's, and the installer writes a skill only where every file it recorded is
still unchanged and the folder holds nothing it did not write. A chief HUI never recorded (one created before per-bot
records) is adopted on the next start when it carries the pack's text: what matches the shipped text byte for byte is
recorded, a missing skill is installed, and a skill that differs is kept and reported, because there the text could be
the operator's or an older pack's. The operator can edit any of its skills in Tools & skills; the pack keeps an edited
skill whole and `hui doctor` reports it per chief.

### New group asks where its sessions run and offers its chief (2026-11-15)

Creating a group used to collect a name and nothing else, so a new group had no project directory until a session or the New session defaults dialog supplied one, and its chief could not be created before that. The owner asked for the group to be configured where it is created. The New group dialog now collects the group's New session defaults with it: **Run on** (this machine or a worker), **Working directory**, **Environment** (**Branch** or **New worktree**) and **Base branch**, and offers **Create a Chief of Staff**. `POST /__hui/session-groups` takes `{ name, cwd?, worker?, workspaceMode?, baseRef? }` and stores them in the same registry write, so a group never exists half configured. The validation is the one `PATCH` uses, and an empty string leaves a default unset. `POST /__hui/staff/chiefs` takes `{ group }` only: the group states the machine and the project, and the chief works in its own folder ([A custom group's chief is its own bot](#a-custom-groups-chief-is-its-own-bot-2026-11-08)). A chief needs a project directory because that is where the sessions it starts run, so the dialog refuses a chief without one and creates nothing, and so does `POST /__hui/staff/chiefs`: a group that names no directory is a 400 with the same sentence, and neither entry point creates a bot. If the group is created and the chief fails, the group stays and its ⋯ menu can create the chief. The ⋯ menu and the New session defaults dialog keep working for groups that already exist.

### Bots write their own SOUL.md in a first conversation (2026-10-06)

Reviewing the Bots stack, the owner asked for bots to have a SOUL.md "like
OpenClaw", and for the first conversation to be proactive: the bot asks what he
expects from it, instead of an Instructions field. OpenClaw's `SOUL.md` and
`BOOTSTRAP.md` are the model. A bot's persona is its SOUL.md, in a home folder
HUI keeps for every bot (never a directory the operator chose), rendered as the
last prompt section on every request and bounded at 20,000 characters. Without
it, that section is the first conversation: short and conversational, never a
questionnaire, and a ritual rather than a gate, since the operator's request
always comes first. The bot writes the file itself with a `write_soul` tool of
its own (bots may have no file tools), mentions any change it makes, and the
operator can edit or clear it (clearing
brings the first conversation back). Right after a create without a soul HUI
starts the bot's first turn with a kickoff message that clients show as a note,
so the bot's opener is waiting when the operator opens the chat. Name and look
stay in the dialog, so the bot never asks for them. The `instructions` field
and Durable instructions are gone; the gateway turns existing instructions into
SOUL.md once.

Later that day the owner chose Grok-style creation, with no New bot dialog: a
bot created without a name is *New Bot*, asks what to call it in its first
conversation and renames itself with `set_profile` (the no-dialog flow and a
bot Settings tab follow on top of the calls branch). He also asked that
deleting a bot delete its folder ("so SOUL, MEMORY, configs...") and work from
the ⋯ menu on active bots too: delete now stops its turn, clears what HUI owns
of its conversation (the bot document and OptChat, whose files go) and removes
its routines, its chat's session record and its whole home folder, never a
workspace the operator chose. pi-durable cannot delete a conversation, so the
raw log stays in the store, unread.

### Bots are named chats, not an agent selector (2026-10-05)

The owner approved GrokBot/Hermes-style bots on 2026-10-05: a **Sessions | Bots**
sidebar split, bots as named Durable conversations with OptChat memory, `hui bot`
CLI parity with the Bots tab, routines through Automation and voice through
VoiceStudio later. This satisfies the rule against new Agents or Approvals
surfaces without a product decision: a bot is a chat with a name and a persona,
not an Agents page or a global agent identity, and it adds no
approval layer. Bots run with the same Full Access as every session, on this
gateway only (remote workers are a later follow-up).

On 2026-10-06 the owner asked for Hermes's layout: the switch moved to the top
of the sidebar and its first tab is named **Agents**. Agents is the same session
sidebar, not an Agents page or agent selector; Bots swaps the session list for
the roster (both lists have kept the navigation since 2026-11-12). The tab
strip was replaced on 2026-12-14 by the rail's icon-only Agents and Bots
destinations, with `/bots` as the Bots landing.

### The sidebar's destinations and width hold in both shells (2026-11-12)

The owner asked for Settings to sit under Usage instead of in the sidebar's
header, for the primary navigation to stay visible on the Bots tab, and for the
Settings shell to keep the sidebar's width. Since 2026-12-14 the destinations
live in the leftmost icon rail, which is always visible; the gateway picker sits
on that rail above Settings, and the Settings pages and Agents/Bots lists share
one auxiliary sidebar at one stored width with the same *Resize sidebar*
boundary, so choosing a width anywhere applies everywhere the wide layout shows
a sidebar.

### Bots have animated faces (2026-10-06)

The owner asked for faces "like OpenAI Dots" instead of letter and emoji
avatars and approved the prototype (`bot-face-prototype.html`, outside the
repository) with "Okay, implement this"; the prototype is the spec. Each bot
gets a plush SVG shape (Blob, Pebble, Triangle, Heart, Cookie) in one of six
colors, with two dot eyes and no mouth, drawn by `<hui-bot-face>` with no new
dependency. Expressions come from the eyes (blinks, glances, squints, closed
arcs) and the body (breathing, sway, squash and stretch, hops), for ten
states: idle, thinking, working (a tool runs), speaking, listening, waiting (a
question), memory (summarizing), error, done (a hop when a turn ends) and
offline (unreachable or archived).

- **Look on the record, defaults from the id.** `avatar` gains `shape` beside
  `emoji` and `color` (no format change: absent keys stay absent). A bot without
  them gets the face its id picks, the same everywhere, a new bot included. The
  emoji stays an alternative: a bot
  with one shows it until someone switches it to its face (clearing the emoji),
  and its tile takes the bot's color. The CLI has `--shape`, `--color` and
  `--emoji ""`, and `hui bot show` prints the look.
- **Real states only.** Roster rows follow the bot's status (a running turn is
  thinking); its open chat adds a running tool, a pending question, memory
  waits and a failed turn; a call's mark shows its listening and speaking, and
  the call draws the microphone's and the bot's audio levels as two lanes
  (analysers on both streams, without rerouting the audio). Text badges and
  status lines stay; faces are `aria-hidden`.
- **Cheap.** CSS keyframes carry the motion; small faces only blink and glance
  on timers. Large faces (the empty chat) also follow
  the pointer and morph on animation frames. Faces pause while hidden or off
  screen, and prefers-reduced-motion leaves a still expression per state.
- **Later, if wanted:** accessories (Dots' glasses, hats), more shapes, a custom
  color picker, and sprite-sheet pets.

### Calls talk through GPT-Live, OpenDots-style (2026-10-06)

The owner asked for calls through GPT-Live over the ChatGPT subscription, with a
section under Settings → Models to select it ("I think GPT-Live via chatgpt
subscription should work, I guess we need settings for bots as well, lets add a
section under models in which we can select this"), and approved the call design
on 2026-10-06 after OpenDots (CopilotKit/OpenDots, MIT): "I like the
implementation of OpenDots, I think it makes the most sense. Giving a hang-up
what happened is the proper way to go, and having a tool to ask the main agent
sounds really good, I would just add that it should use a different model that is
faster."

- **A realtime conversation model with one tool.** GPT-Live
  (`gpt-live-1-codex`) on the route ChatGPT's own voice mode uses, through HUI's
  ChatGPT login: the gateway keeps the credential and sets each call up, the
  browser carries the audio and the call's data channel. GPT-Live's one tool
  (client delegation) asks the bot.
- **A handoff before it speaks.** Each call starts with a note the bot's utility
  model writes for it, from the bot's soul, its memory, the newest messages of its
  chat verbatim and the operator's saved knowledge: what is active, the last
  decisions, what waits on the operator and what they may ask about today. It is
  written inside the call's start request, bounded to six seconds and 1,600
  characters; a note no model writes leaves the call starting without one, and
  the newest messages of the chat ride along in its place. So a handoff given
  minutes before the call reaches it, which the memory's summaries alone lost.
  While it is written the browser plays a ringback tone (425 Hz, 1.5 s on and 3 s
  off) and the call shows *Connecting…*, so the wait sounds like a call being
  placed; the tone stops when the call is answered, fails or is hung up.
- **It opens as the bot.** The greeting cue GPT-Live receives names the bot and
  forbids introducing itself as ChatGPT, where the model is certain to read it,
  not only in the session's instructions.
- **The tool runs on a faster model.** A call helper on the bot's utility model,
  at low thinking, answers from the bot's soul (its SOUL.md), its memory, the
  newest messages of its chat and the call so far. It never queues behind the
  bot's own turn. What needs tools, or is not in those, goes to the bot's chat as
  a `[call task]` message on the bot's own model: the helper is told never to
  answer that it does not know, an unknown being a hand-off. Its reply is spoken
  if the call is still up and stays in the chat either way. A call keeps no
  per-call count: 25 s per question (then GPT-Live offers to hand it off), every
  question answered or handed off, and calls of at most 15 minutes. The helper
  has no tools yet: a restricted tool set would need new runtime plumbing, so it
  hands off anything that needs one.
- **What happened, at hang-up.** No chat message per utterance. When a call
  ends (hang-up, 90 s without a heartbeat, or 15 minutes), the utility model
  writes a summary in the bot's language: what was discussed, confirmed
  decisions, facts to remember and tasks handed off. The chat gets one card with
  the duration, the summary and the whole transcript. The bot's memory logs both,
  so later turns and calls recall the call. A failed summary leaves the
  transcript.
- **Three model roles, in the owner's words.** "The main model should be the
  most clever one, doesn't matter how fast it is; the utility one should be the
  fastest possible and ideally cheap, and for conversation describe that it
  should be model focused on phone calls, that is fast to respond." Settings →
  Models describes the primary and utility models that way, and its Calls section
  GPT-Live, the conversation model, as made for phone calls. A bot's Memory
  model became its **Utility model**. `memoryModel` and `--memory-model` keep
  working. Its default is Settings' utility model, then the bot's own model.

### VoiceStudio is gone: calls are GPT-Live only (2026-10-06)

The owner dropped VoiceStudio on 2026-10-06, before it merged: "Lets remove
VoiceStudio dependency, I don't need that feature, I only want gpt live for
calls", then "delete everything related to VoiceStudio". This supersedes voice
through VoiceStudio in [Bots are named chats](#bots-are-named-chats-not-an-agent-selector-2026-10-05)
and everything built on it.

- **What went.** The VoiceStudio connection (Settings → Integrations →
  VoiceStudio, `/__hui/voice` and its routes, `voicestudio.json`), voice notes and
  their `[voice] ` messages, Read aloud, calls through VoiceStudio's speech
  chain with the choice of conversation model, and a bot's VoiceStudio voice
  and speed. The CLI refuses `--voice` and `--voice-speed` and says what
  replaced them.
- **What stays.** Calls with GPT-Live: the composer's round call button and the
  panel's own Call button, whenever a ChatGPT
  login is there, the call view and its bar, the bot's call voice (its own,
  else Settings') and language, the call helper, hand-offs and call cards. The
  faces listen and speak on calls.
- **Stored data.** `settings.json` and `bots.json` written while VoiceStudio was
  there keep loading: `calls.engine`, `voice.sendNotesImmediately` and a bot's
  voice `profile` and `speed` are no longer read, and the next write leaves them
  out. A leftover `voicestudio.json` is ignored. No release ever had VoiceStudio,
  so no `hui doctor` check is needed.

### Local speech runs dictation and live calls (2026-12-27)

The owner asked to try badlogic's pi-roam-voice (https://x.com/badlogicgames/status/2137266967248878616)
in HUI and then chose to replace both the old speech-to-text provider path and GPT-Live calls with
one local pi-speech stack. The owner accepted the Supertonic 3 (OpenRAIL-M) and Parakeet (CC BY 4.0)
models, downloaded once (1.1 GB) into HUI's cache, and chose:

- **One local stack.** `pi-speech` hears every microphone and speaks every live answer. Dictation is
  hold/toggle (Space or Enter toggles) and inserts its transcript at the caret when stopped, never
  sends, has no duration cap, and collects pi-speech's final transcripts while recording (pauses do
  not end it). The composer shows the finalized utterances plus pi-speech's provisional interim words
  above it while recording (through the gateway's bridge to pi-speech's `/room`, updated about every
  0.4 s during an utterance); the preview never changes the draft, and the final text replaces it on
  stop. The old PI-provider and `whisper-cpp` dictation paths are deleted, as are the
  `transcriptions` routes and Settings → Tools → Dictation. Dictation works in every composer,
  including New Session, bot chats and Factory lanes, and in HUI's desktop app; Electron grants the
  microphone to its gateway page only.
- **Dictation controls.** The composer's existing Dictate microphone stays. A tap shorter than a
  third of a second cancels; Escape, a send, leaving the draft or a call taking the microphone drops
  it. When speech is not set up, pressing Dictate shows the composer notice with a **Voice settings**
  button and asks for no microphone; a call using the microphone disables Dictate.
- **Live calls replace GPT-Live.** The composer's existing round Call button, call view, minimized
  strip, captions, mic/speaker mute, ringback and hang-up controls stay. There is no extra
  voice-mode microphone beside Send. A local live call needs a utility model chosen in Settings →
  Models and the speech service ready; without a utility model Call is blocked with its reason, and
  without a ready speech service pressing it shows the notice with Voice settings. Calls work for
  conversations on this gateway from desktop and phone browsers; a conversation running on a remote
  worker is refused with a sentence, and a worker's live-mode support is not claimed.
- **The live brain is an ephemeral parallel session.** It is not persisted, has no sidebar entry
  and writes no call card, transcript or summary into the conversation. It runs on Settings →
  Models → Utility model only (no other model fallback) with exactly one tool,
  `ask_main_session`; it has no other tools. It starts from a short handoff note the utility model
  writes from the active conversation's goal-aware deterministic digest and current status, bounded
  to 1,600 characters within six seconds; if the note cannot be written the digest itself is the
  handoff. It answers greetings, small talk and anything in the note or live exchange in one to
  three short spoken sentences, and asks the main conversation when it does not know or an action
  needs files, tools or current information.
- **The fallback is an ordinary turn.** `ask_main_session(question)` queues the question as an
  ordinary user message in the main conversation — a prompt when idle, a follow-up behind a running
  turn — and returns at once so the live model can say it is checking. When that turn settles, its
  answer is passed to the live model as a new message to speak in its own words; an error is spoken
  as a brief notice. Both the question and answer stay in the main chat; a live call that ended
  before the answer arrives leaves it only there. Fallback questions are serialized in order. A live
  call receives no other main-session updates.
- **Voice conversation and barge-in.** The browser streams the microphone to pi-speech, speaks the
  live model's streamed sentences through Supertonic and stops/cancels the in-flight reply when the
  operator talks over it, recording only what was actually spoken in the live history. Noise,
  filler and the model's own echo are ignored; saying "stop" during a reply stops it without sending
  a message. Typed text during a call goes to the live utility session, not the main conversation.
  A call uses the resolved voice, language, speed and pause; speaking stops when the speaker mute is
  on and resumes when unmuted. Hang-up closes the call, microphone and speech immediately.
- **Voices and settings.** Settings → Voice is the one speech settings page: service state (Not set
  up with the OpenRAIL-M restrictions and **Accept and download 1.1 GB**, downloading progress,
  starting, Running with version/voices/languages and **Remove downloaded models**, failed, or an
  external server), voice, language, speed (0.5–2, default 1.05), pause after speaking (0.3–2 s,
  default 0.8) and **Play voice**. Preferences live in `settings.json` under `voice`. Each bot may
  choose its own Supertonic 3 voice and one of pi-speech's 31 languages in its Settings (Calls
  section); absent follows Settings → Voice, and the choices live in `bot.voice.live` and
  `bot.voice.language`. Only the pi-speech lists are offered; the old GPT-Live voices and
  unsupported language codes are cleared by the doctor migration.
- **The speech server and routes.** `pi-speech` (MIT) runs as a child of the gateway on
  127.0.0.1 with a token made at each start; its executable is fetched from the pinned release
  commit and checked against its size and SHA-256, its 1.1 GB of models download through its own API
  into HUI's cache (`pi-speech/models`) only after the voices' licence is accepted. The gateway
  proxies the browser's microphone socket and synthesis requests so the browser never sees the
  token. `GET /__hui/voice` reports status/voices/languages; `POST /__hui/voice/download`,
  `POST /__hui/voice/remove`, `POST /__hui/voice/listen` (a single-use microphone socket path,
  refused with what to do when not ready), `POST /__hui/voice/speak` (WAV) and
  `POST /__hui/sessions/:id/live` (starts one ephemeral live call and returns its single-use
  `/__hui/live?ticket=…` socket path; the socket carries JSON turn, delta, tool and interrupt
  frames). `HUI_SPEECH_URL`, `HUI_SPEECH_TOKEN` and `HUI_SPEECH_BIN` point at a server or
  executable elsewhere. The old `hui_voice` prompt section, GPT-Live routes, call broker/helper and
  active call services are removed; existing `hui.call` cards stay readable as history.
- **Migration.** No old speech UI or routes remain. `hui doctor` reports obsolete `calls` and
  `dictation` keys in settings.json and invalid or obsolete bot voice fields in bots.json, and
  `--fix` removes only those keys; old call cards and transcripts are preserved. The old dictation
  and GPT-Live SPEC sections are kept as history and superseded by this one.
- **Privacy and licences.** Audio and speech recognition and synthesis stay on this machine; text
  (the handoff note and the conversation's messages) still goes to the configured model provider,
  and fallback questions/answers reach the conversation's own model. Supertonic 3's OpenRAIL-M
  restrictions (no impersonation, no medical advice, label machine speech when publishing) and
  Parakeet's CC BY 4.0 attribution travel with the speech server's notices.

### Bots run on remote workers (2026-10-06)

The owner asked: "We should allow running bots in workers". A bot can be created
on a remote worker (Settings → Workers) instead of this machine; its chat is a
session on that worker, as any remote session's.

- **Its store is the worker's.** The bot's conversation and OptChat memory are
  created in the worker's Durable store, in the same one commit as a local
  bot's (`hui.bot` document, OptChat): the worker's host runs the gateway's
  own adapters against its store, not a copy of them. Its home folder, HUI's
  private folder for it, is under HUI's data directory there, and works as its
  folder unless it names one. The registry, routines, the roster and message
  limits stay with the gateway, which also checks models and picks defaults.
- **Its soul is the worker's too** (2026-10-07, merging SOUL.md): SOUL.md is in
  that home on the worker, never in a folder chosen for the bot. The host's
  `soul` section and `write_soul` use the gateway's own resolver there (the
  operator's name from the mirrored Settings, the bot's name from the gateway),
  so a new bot's first turn, started through its remote session, and its
  first conversation run there; the Soul tab and calls read SOUL.md through the
  host; `set_profile` reaches the gateway as the bot's session, whose record
  holds the turn's origin. The migration from instructions skips bots on
  workers, which never had any.
- **Deleting leaves nothing there.** The host forgets the conversation and
  removes the home with everything in it, under the same guard as the
  gateway's (never through a link, only the bots directory's folder for that
  id). With the worker offline the bot still goes at once: those steps wait
  in a small file on the gateway's machine, run at the worker's next
  connection, and are dropped if the worker is removed.
- **Chosen once.** The worker is set at creation, by id or name; an edit naming
  one is refused: "A bot stays on the machine it was created on." Moving a bot
  between machines is out of scope. Creating one needs a live connection to the
  worker. The owner chose Grok-style creation the same day: while a worker
  exists, the roster's **+** is a small menu, *New bot on Local* or on each
  worker, whose choice creates the bot there at once and opens its chat
  (`hui bot add --worker` from a terminal); the machine then shows read-only.
- **One roster.** A bot on a worker gets the same `bots` prompt section from
  the gateway, and `message_bot` crosses between machines both ways through
  the agent-tool bridge. With no gateway attached the section is left out.
- **Never waiting on a worker.** Lists show a remote bot's memory from what the
  worker last reported and its newest message from the live chat or one read
  per connection, so an offline worker never slows or fails the roster. Offline,
  a bot shows its session's state; its memory and messages fail with a reason
  naming the worker; a worker host from before bots is told apart.
- **A remote session's limits.** Watchers act on the gateway's machine, so a bot
  on a worker has none, and no worktrees. The browser is its own, as for any
  session on that worker, and the gateway's sits out; the terminal is a shell on
  its own machine too (see *Shared terminals*). Its secret requests work as a
  worker session's: the card is answered on the gateway and the worker host
  writes the file.
- **Its triggers' listeners report there.** A trigger of a bot on a worker takes
  its listener's reports on that machine's own endpoint: `POST
  /__hui/hooks/<token>` bound to `127.0.0.1`, port 4180 unless
  `HUI_WORKER_HOOK_PORT` names another, served by the worker's host and relayed
  to the gateway that owns the trigger. The gateway's route and its tailnet rule
  are unchanged, and so is a listener that reports to them. While no gateway is
  attached the host keeps what it could not deliver, so a worker whose listeners
  report to it runs `daemon --serve` (a `connect`-started daemon still stops when
  idle). The contract is [docs/api.md#triggers](docs/api.md#triggers).

### Bots are set up like Grok Bot (2026-10-06)

The owner, reviewing the bots stack: "the modal to configure the model looks
really bad, needing to scroll in a PC is not the best experience tbh, how does
grok bot do this?" The bot dialog held every field (name, look, title,
instructions, model and thinking, utility model, voices, language, workspace)
and was far taller than the screen: 1,381 px at 1440×900 without VoiceStudio,
1,516 px with it. Grok Bot
([bots](https://docs.x.ai/grok-bot/bots),
[overview](https://docs.x.ai/grok-bot/overview),
[chat and collaboration](https://docs.x.ai/grok-bot/chat-and-collaboration),
[design](https://x.ai/news/designing-grok-bot)) creates a bot from its name and
opens it ("Setup is a message, not a workflow builder"), edits name, label,
description and avatar in Edit Profile, and keeps per-bot settings in a Bot
settings panel toggled with Ctrl/Cmd+Shift+, beside the conversation, with
models "beneath the interface".

- **No form.** The owner chose Grok Bot's way outright: + creates a bot at
  once, without a name, and opens its chat; the gateway calls it *New Bot*, and
  its first conversation asks what to call it and renames it with
  `set_profile`. The New bot and Edit dialogs are gone. Everything starts on
  the defaults: the model and thinking level a new session gets, Settings'
  utility model, Settings' call voice, Auto, a private folder and the
  face its id picks. While a remote worker exists, + is the workers' menu (*New
  bot on Local* or on each worker, [above](#bots-run-on-remote-workers-2026-10-06)),
  and the bot is created where it is chosen, still without a name.
- **A Settings tab in the bot's panel** holds the rest, after Grok Bot's Bot
  settings: Profile (name, title and look, edited in place), Model, Calls and
  Workspace (the machine it runs on, read-only while a worker exists, and its
  directory, whose suggestions come from that machine), as Settings-page rows. Every change saves on its own through the
  existing `PATCH /__hui/bots/:id`; the API and CLI do not change. Edit bot…
  in the bot's roster row's ⋯ menu, or Edit on the panel's overview, opens it,
  and so does Ctrl+Shift+,. It fits a 1440×900
  screen with its look editor closed.
- **The panel's tabs get a row of their own** under a header with the bot's name
  and Close, as the sidebar's Agents | Bots do, so the soul and tools tabs fit
  in 344 px beside Routines, Memory and Settings.
- **Calls only.** With VoiceStudio gone
  ([above](#voicestudio-is-gone-calls-are-gpt-live-only-2026-10-06)), the
  tab's Calls section is GPT-Live's call voice and the language, and it always
  shows. Without a ChatGPT login its head says calls need one, so the missing
  Call button has a reason; the voice and language still save.

### New sessions run on Pi Durable

New sessions use the `durable` runtime (`@earendil-works/pi-durable` 1.10.0).
One harness per gateway owns their conversations, runs, inbox and crash
recovery in a single SQLite store, `~/.config/hui/durable/harness.sqlite`
(`HUI_DURABLE_DIR` overrides it), locked to one gateway at a time. Every
step is checkpointed: after a gateway crash or restart the harness resumes the
interrupted run by itself. A cut-off model request is sent again. An
interrupted tool call is rerun only when its tool is marked replay-safe: HUI's
read-only `sessions_list`, `sessions_history`, `session_transcript`,
`agents_wait` and `read_coordination`, OptChat's memory reads, a bot's
`write_soul`, `update_user`, `update_memory`, `set_profile` and `load_skill`,
and `request_access`, which keeps the operator's answer with the call so it is
never asked twice.
Every other HUI or coding tool call is reported to the model as interrupted.
HUI therefore never sends its recovery prompt to a Durable session.

PI still owns configuration: the harness reads PI's `settings.json`,
`models.json`, credentials, skills, extensions, `AGENTS.md`/`SYSTEM.md`/
`APPEND_SYSTEM` and prompt templates through PI's SDK, and builds the system
prompt with PI's own section builder plus HUI's sections, as the SDK worker
does. A provider header that interpolates `PI_CLIENT_SESSION_ID` gets a value
per HUI session, as a PI worker gets one in its environment. Durable's own
tools are its read/write/edit/bash tools and HUI's tools, which call the
gateway's agent-tool handler in process as the conversation's bound HUI
session. A rewind forks the conversation, so the abandoned branch stays
stored. Prompt-free Continue is not available on Durable, so its header does
not offer it; an aborted run continues from a new prompt.

Each Durable session also loads the PI extensions its PI worker would: the
packages and extensions PI settings name and the `extensions/` directories,
with HUI's plugin choices applied. Every session gets instances of its own,
started once its history is read and shut down when it closes; `/reload` loads
them again and `/clear` starts new ones. They run in the gateway process through
PI's own extension runner, bound to the conversation:

- Their tools are offered beside Durable's. One named like a coding tool
  replaces it; HUI's tools win over theirs. Inspection names the extension
  behind each tool and lists load errors.
- Their commands appear in the `/` menu and run in the gateway. A command that
  starts no run settles the session when it ends.
- Their handlers see the session's lifecycle, its prompts (`input`, and
  `before_agent_start`, whose messages go to the model as hidden context just
  before the prompt and whose system prompt applies to that run), the model
  context before each request, provider requests and responses, tool calls
  (which they may block or rewrite) and results, and compactions (which they
  may decline or summarize). A run is over once its `agent_end` and
  `agent_settled` handlers ran, or 30 seconds after it ended. Stop while a
  prompt passes its handlers sends nothing.
- Their dialogs are HUI questions and their notifications HUI notices.
  Terminal-only UI (status lines, terminal widgets, custom components,
  shortcuts) is ignored. HUI's own `show_widget` tool is unrelated to it.
- What they store with `appendEntry` and the messages they send are Durable
  entries, so their state survives a restart. Their messages stay out of the
  transcript, as in PI sessions, even one that starts a turn.
- Not available in Durable sessions: registering providers or models,
  replacing or branching the session from a command, turn-boundary entries and
  continuation, replacing a finished message, extra resource paths and nested
  tool calls.
- After a gateway restart, interrupted runs resume once their sessions have
  loaded their extensions again, or after 30 seconds.

An extension that blocks the event loop holds up every session; PI's worker
isolates each session's extensions in a process of its own. A models.json
`!command` API key still runs on every request, as in PI, but HUI runs it
without blocking, so a slow token command holds up only its own request. On
Windows, and for a `!command` header value, PI's own blocking run remains.

Compaction is Durable's too, with Durable's semantics where they differ from
PI's. `/compact`, **Compact now** and the harness's own compactions (background
ahead of the threshold, blocking at it, and after an overflow) run Durable's
compaction task with PI's `compaction` settings. Only a blocking compaction
holds its run; manual and background ones run beside the conversation, so input
is never held, the session stays idle and the summary lands at the next
boundary. A manual one can be cancelled alone, and Stop during a run cancels it
as `Conversation.abort()` does; a background one keeps running. A rewind forks
the history as it was, without a summary placed later. The transcript keeps the
whole history with each summary in place. Each summary ends, in the model's
request and in the chat alike, with one line naming `session_transcript`, the
tool that reads the turns that summary replaced; the stored entry keeps the
model's summary alone.

`HUI_SESSION_RUNTIME=pi` starts new sessions on the PI SDK worker instead.
Existing sessions keep the runtime they were created with until
`hui doctor --fix` moves them (below). HUI never edits or deletes PI
transcripts.

### `hui doctor` migrates state an upgrade leaves behind

`hui doctor` runs checks that only read and report what an upgraded HUI needs
changed; `hui doctor --fix` applies their fixes. Fixes run only with the gateway
stopped, confirmed under the lifecycle lock so none starts meanwhile, and a
Durable store held by any gateway refuses them. A change that leaves persisted
state behind ships with a check, so upgrades stay explicit, reviewable and
repeatable rather than happening silently at gateway start.

The first check moves PI sessions to Pi Durable. The PI file is read as text,
never through PI's `SessionManager`, which may rewrite it; PI's pure helpers
upgrade older formats in memory and project each entry as PI sends it. The
active branch becomes the conversation's history in order: pi-ai messages as
Durable user, assistant and tool-result entries, PI's own message kinds as the
user messages PI sends, each compaction as Durable's summary entry headed at
PI's first kept entry, and each context edit as a Durable edit. The next
request therefore carries what PI would have sent, under Durable's system
prompt. The spend HUI totalled for the PI file is written to `pi.usage`. The
conversation, its spend and a `hui.pi-import` index document are written in one
commit, then the registry record switches to `durable:<id>`; a rerun reuses the
copy of an unchanged file. The registry is backed up before its first change.
Sessions with an interrupted run stay on PI so the gateway can recover them,
and entries on abandoned branches stay only in the PI file.

The second check deletes what the trigger kinds that went left behind
([Listeners are the only triggers](#listeners-are-the-only-triggers-2026-10-09)):
their records in `bot-triggers.json`, kept aside by the gateway and never run,
with their runs, through the same serialized store the gateway writes, and the
files `bot-trigger-cursors.json`, `bot-trigger-slack.json` and `slack.json`.
Listener triggers and records HUI can't read for another reason stay. Nothing
is copied first.

The third check reinstalls the macOS app HUI installed when the app runs a
release other than the active one, which `hui update` now prevents and earlier
updates left behind ([Desktop distribution](#desktop-distribution)). It reads
the owner marker and the version the bundle carries, so an application HUI did
not install is never reported or touched, and a bundle that records no version
counts as older than any release. `--fix` builds the bundle again from the
running release, then the operator quits and reopens HUI.

### HUI owns an isolated PI SDK backend, not a PI fork

Sessions on the `pi` runtime (sessions created before Durable that
`hui doctor --fix` has not moved, worker sessions, and new ones under
`HUI_SESSION_RUNTIME=pi`)
keep this design. Each active one runs a
Node child with the pinned
`@earendil-works/pi-coding-agent` SDK (1.10.0). HUI owns the versioned default
prompt, HUI tool definitions and runtime inspection; PI still owns its agent
loop, configuration, credentials, resources and JSONL transcript writer. For
these sessions the gateway neither embeds the agent loop nor runs their
extensions; Durable sessions run theirs in the gateway (above).

The worker reuses PI's `runRpcMode` for streaming, queues and extension questions.
HUI's client uses strict newline framing, plus a versioned Node IPC channel for
fresh tool/prompt inspection. Process isolation and the generic runtime contract
are preserved. The trade-off is an additional pinned dependency graph that HUI,
not a PATH CLI upgrade, must maintain.

`HUI_PI_BACKEND=cli` selects the previous CLI adapter for new/reopened runtimes;
`HUI_PI_CLI` can select an explicit binary. There is no automatic retry or backend
switch during a turn. Only one runtime may own a session file at a time.

Tools settings are global and do not require a session; they are two pages.
**Settings → Tools** holds what HUI's own tools are set to — Browser, Screen,
Codemode, the notification tool, the question timeout and VS Code — and opens on
one card per tool carrying the value it is set to now and jumping to that tool's
section, so the page restates no switch it does not own. **Settings → Tool
catalog** holds the tools HUI and PI ship grouped by the source that ships them,
their default activation, the configured package sources and the actual
registered / active tools of an already-running session. Reading the global
catalog never resolves packages, runs extensions or creates a transcript. Live
inspection also shows schemas, load diagnostics and the effective prompt; cold
inspection does not start the session. Terminal-only extension UI is not web UI.

The SDK uses HUI's base prompt unless PI resolves a user `SYSTEM.md` override.
PI composes `APPEND_SYSTEM.md`, context files and skills. HUI contributes guidance
for the actual active tool definitions at turn time. The CLI retains its own
prompt. These are behavior defaults, not an approval or sandbox mechanism.

### The server is long-lived

Sessions live in the server process, so closing the window must not stop it. That
is what makes this a replacement rather than a viewer, and it is OpenClaw's own
shape: a gateway that owns sessions, and a UI that talks to it.

Measured: `pi --mode rpc` takes **4.5–5.7 seconds** to become ready, so the UI has
to show that it is starting.

### Agent widgets run in an opaque-origin sandbox

Decided 2026-10-06, at Dani's request for inline, interactive, agent-authored
widgets like OpenClaw's `show_widget`.

**What.** `show_widget({ title, widget_code })` is a HUI tool, offered with the
other HUI tools to every Durable conversation, PI SDK worker sessions and the PI
CLI fallback. Bot chats (the unmerged bots stack, #67–#70) build on the same
Durable tool set, so they get it once rebased. Its validator is
dependency-free and runs where the tool runs. V8 parses each inline classic
script in place and each module script in a short-lived worker
(`vm.SourceTextModule` needs `--experimental-vm-modules`); nothing is
executed or linked. The call's arguments and result (`details.widget`) are the
only record. The chat wraps the accepted fragment at render time in OpenClaw's
canonical document: its theme token names, classless base stylesheet, helper
classes and CDN allowlist, so a fragment renders the same in both hosts.

**Preflight: MCP Apps.** The MCP Apps extension (SEP-1865) renders `ui://`
resources in sandboxed iframes behind a postMessage bridge; `@mcp-ui/client`'s
`AppRenderer` and `@modelcontextprotocol/ext-apps`' `AppBridge` are the
maintained hosts. They were not adopted: they host complete documents served by
MCP servers, which HUI does not have; a web host must run the sandbox proxy on a
second origin with `allow-same-origin`, a new listener and remote-access
mapping; and the renderers are React components and new dependencies. HUI takes
the standard where it fits: the two-frame sandbox proxy and the JSON-RPC
messages `ui/notifications/sandbox-proxy-ready` and `…-resource-ready`,
`ui/notifications/size-changed`, `ui/notifications/host-context-changed`,
`ui/open-link`, `ui/request-display-mode` and `notifications/message`, so a
later MCP Apps host can reuse the frame protocol.

**Threat model.** The fragment is untrusted code from a model that may have read
hostile input. It must not reach HUI's API (`/__hui/*`), read the HUI page's
DOM, cookies or storage, see the rest of the conversation, navigate or replace
the HUI page, or open popups. The boundary:

1. `GET /__hui/widget-sandbox` serves one static page that holds no data, so it
   needs no x-hui header. Its response policy is the widget policy plus
   `sandbox allow-scripts allow-forms` (an opaque origin even when opened
   directly) and `frame-ancestors 'self'` (only HUI may embed it). The page runs
   only when framed by an http(s) page it cannot read; it builds the widget's
   frame (srcdoc, `sandbox="allow-scripts allow-forms"`), which inherits the
   policy, and relays messages, dropping the reserved
   `ui/notifications/sandbox-*` methods from the widget.
2. The policy: `default-src 'none'`; inline scripts and styles; scripts, styles
   and fonts only from the pinned CDNs (cdnjs, jsDelivr, esm.sh, unpkg, Google
   and Bunny fonts); images and media only from `data:` and `blob:`; and
   `connect-src`, `frame-src`, `worker-src`, `object-src`, `base-uri` and
   `form-action` all `'none'`.
3. The chat's frame is `sandbox="allow-scripts allow-forms"`, never with
   `allow-same-origin`, popups, top navigation, modals or downloads. The chat
   accepts messages only from its own frame's window, delivers a widget only to
   a page that posts as the opaque origin `null`, and validates and bounds
   every message (heights 48–8,000 px, three error notices).
4. A widget opens a link only through the chat: a click on an http(s) link,
   while the widget frame holds focus with transient user activation, checked by
   both the sandbox page and the chat, opens a new tab with
   `noopener,noreferrer`. `window.open` and top navigation stay blocked.

`e2e/fixtures/widget-probe.html` exercises the boundary from inside a widget: a fetch of
`/__hui/settings` with x-hui, cookies, localStorage, the HUI DOM, top
navigation, `window.open`, a script, an image and a WebSocket from an origin
outside the allowlist are all blocked, and its origin is `null`.

**Accepted residuals.** A widget can still send its own content out: by
navigating its own frame (the sandbox page notices the second load, removes the
frame and the card says so, after the request has gone), over WebRTC, or in the
URLs of CDN requests. It holds nothing but its own code and the theme tokens,
and the agent that wrote it could send the same through its own tools. CDN
requests reveal the user's IP to those CDNs, and code loaded from them runs in
the widget. The sandbox page is served from HUI's origin: the frames are opaque,
so relative URLs reach only GET routes that refuse them without x-hui. A
dedicated origin becomes necessary only for MCP Apps that need
`allow-same-origin`. The policy is HUI's current one at render time, so
tightening it also covers older widgets. Cached session views keep their
widgets running.

**Later.** `sendPrompt(text)` does not ship yet: a widget that can write into
the conversation needs a private channel captured before widget code runs,
transient activation, focus, rate limits, refusing slash commands and a visibly
attributed message, which is a change of its own and nothing in this one needs
it. Runtime errors are shown to the user and not yet reported to the agent, and
there is no PNG export.

### Autonomy keeps Off and Autonomous, and the plan capability is gone (2026-12-17)

The owner asked for the plan capability to go and for Autonomy to offer only two modes for now. **Autonomy** is
`off` or `autonomous`, and the plan tool and its cards are removed. This supersedes the three modes and the plan card
of *Autonomy has three modes, and a plan can be handed off* (2026-12-08) and the three-way switch of *New Session names
its autonomy mode on the form* (2026-12-14); the rest of both decisions stands.

- **Two modes, and `autonomous` is the one that is on.** The wire, the settings file, a session record and a group's
defaults carry `off` or `autonomous`. `full-auto` was the same mode's earlier name and reads as `autonomous`;
`plan-first` is gone and reads as `off`, because a session that waited for a plan's approval must not start driving
itself. A record that carries only the older `autonomous: true` boolean also reads as `off`.
- **The plan capability is gone.** `submit_plan`, the `plan` ask kind, the plan card on the dashboard, its
approve/reject answer route and the plan fields on a session's board row are removed. An Autonomous session states its
plan in its own reply as it starts and carries on: nothing waits for an approval, and it stops only for a blocker its
supervisor can clear or for its report.
- **Settings and groups say the same two.** Settings → Tools → Supervisor → **How new sessions start** offers Off and
Autonomous, and a group's **Default autonomy** offers `Use global default`, Off and Autonomous. The default stays Off.
- **A stored value is read as what it means today.** HUI normalizes both removed values on read, so a gateway whose
settings, group defaults or session records still name `full-auto` or `plan-first` keeps working before anything is
rewritten. `hui doctor` reports them and rewrites them under `--fix`, drops the stored plan asks and strips the plan
fields from the board; the board itself never draws an ask of a kind it no longer knows.

## Explicitly out of scope

- A global agent identity/selector surface and approval queues. HUI runs the
  installed PI configuration in Full Access, subject only to HUI-owned resource
  enablement; session-born subagents share that runtime configuration and do not
  add an approval interception layer. Bots (above) are named chats under that
  same configuration, not an agent selector.
- Attaching to tmux panes and accounts.
- Restoring Git worktrees, or bulk-removing or bulk-forcing worktrees. See
  Worktrees for the confirmed per-row removal HUI does own.

## PI package and skill mutations

PI remains the only writer of its package and skill configuration. HUI may
delegate these explicit operations to PI:

- install a catalog package from a clean `https://pi.dev/packages/<name>` URL
  through `pi install npm:<name>`;
- remove an installed package through `pi remove <exact configured source>`,
  after an inline confirmation;
- install one skill from an HTTPS URL through a short-lived, no-session PI
  agent using minimal thinking and the cheapest available model (or the
  operator's `HUI_SKILL_INSTALL_MODEL` override).

HUI serializes these mutations. Package labels are resolved back to an exact
currently configured PI source on the server. A skill operation is successful
only when a fresh PI inventory discovers a new `SKILL.md`; process exit alone
is not success. HUI never edits PI's settings or skill directories itself.

HUI also ships `build-hui-extension`, a v1-aware guide and working reference for
local gateway extensions; `create-verification-skill`, a portable generator for
project-local verification workflows; and `git-selective-staging`, which commits
only a session's own hunks when a shared or reused checkout already holds other
uncommitted work, all with the **good practices** tag. Each is available by
default in new SDK and CLI runtimes, not automatically executed. Their read-only
files live in HUI's installed package; no installation agent, provider call or PI
configuration write is needed. Skills and Settings → Skills expose the same
opt-out toggle and document viewer. Opt-out persists in the existing
`disabledSkills` preference under the stable `hui:skill:<name>` identity
(for example `hui:skill:create-verification-skill`), so upgrades and rollback paths do not reset it. A same-name PI user,
project or package skill takes precedence; disabling HUI's fallback does not
disable that independently owned override. Existing live runtimes keep their
loaded resources until the next start; read-only probes do not load the default.

HUI may also disable an installed skill, package or direct extension only for
HUI-owned PI runtimes. Preferences are stored in HUI settings by stable skill
path or opaque configured-source identity; they do not remove resources or
rewrite PI configuration. On the next SDK runtime start, HUI gives PI a filtered
in-memory settings view before resource discovery. Disabled package/extension
code is therefore never imported, and every skill or prompt supplied by a
disabled package is absent. Individual disabled skills are removed before PI
assembles its prompt and command catalog. Already-running sessions are not
restarted implicitly. The explicit CLI fallback refuses to start while a plugin
policy is active because it cannot provide the same pre-load guarantee.

The Skills and Plugins inventories also expose a read-only viewer. Skills render
their inventoried `SKILL.md`; installed packages prefer a top-level README and
fall back to `package.json`; direct extensions show their configured source file.
The browser addresses only opaque inventory ids. The server revalidates each id
against current PI settings, never executes the resource, never accepts a path,
and limits returned text to 256 KiB.

The accepted capability matrix is the use-case catalogue in `e2e/catalogue/`,
where `backlog` means the capability exists and its shared test does not yet
pass.

## Desktop distribution

Electron renders the same production UI through the existing HTTP/SSE API, with
an isolated, sandboxed renderer and no filesystem/Node bridge. The desktop shell
uses the installed CLI to start or reuse the identity-checked managed gateway;
it honors release selection and never creates a second lifecycle/state system.
Closing a window or quitting the desktop application leaves gateway jobs alive.
Normal `hui gateway stop` retains its idle-work protections.

Global npm installation on macOS registers a user-owned `~/Applications/HUI.app`
when lifecycle scripts are permitted. `hui install-app` repairs registration.
The bundle has its own name/icon, is ad-hoc signed, depends on the npm/Node
installation, stores no credentials, and never replaces an unrelated app. It
changes no PI/HUI persistence formats. Native macOS behavior remains a release
verification gate until tested on-device.

An update replaces the CLI and the gateway, and the app HUI installed keeps
running the release it was installed from until it is reinstalled: an older app
keeps its window shell and refuses the gateway's notifications, which it only
reports in the gateway log. A successful update therefore reinstalls the app
that launches this installation when its version differs from the release it
just activated, from that release, and says that HUI must be quit and reopened;
the app a window started with keeps running until then. A refresh that fails
leaves the update installed and says to run `hui install-app`. The app is never
created where none existed, an app HUI did not install is never touched, and one
that launches another installation is that installation's to refresh. `hui
doctor` reports an app an earlier update left behind and `--fix` reinstalls it
([`hui doctor`](#hui-doctor-migrates-state-an-upgrade-leaves-behind)).

### Desktop downloads ask where to save them

Electron saves a download into the Downloads folder without asking. The desktop
app answers every download with a save dialog that starts in Downloads and
offers the file's name. Cancelling the dialog cancels the download. A presented
file's download, an attachment card's open link and the Files view's
**Download** all go through it; the browser keeps its own download behaviour.

### The window belongs to the gateways this device knows

The desktop window is not confined to one origin. Switching gateway — from the
rail's gateway picker or Settings → Gateway — loads the chosen gateway in the same
window, with its own sessions, settings and name, and the window's clipboard and
fullscreen permission follow the gateway it is showing. A page of that gateway
then navigates as usual; nothing about it leaves the app. The switch asks the
window to take it and the window answers before the page moves, so it is placed by
the same rule a link follows: a gateway this window knows opens there, and an
address it cannot vouch for falls back to the page's own navigation, exactly as a
link does.

A link to another gateway is shown in the same window when the window can tell it
is HUI's. The page reports the gateways this device saved, so a saved one opens
there even when it is down today, and an address in this network's own ranges — a
loopback, private or carrier-grade NAT address, a single machine name, or a name
under a local or tailnet suffix — is asked the identity handshake `GET
/__hui/update` first, the one route a gateway answers cross-origin. A link to
another gateway that asks for a new window is placed in this window; a link on the
gateway on screen that asks for one keeps the browser tab it always got.
Everything else — a public web address, mail — still goes to the system browser,
and such an address is never asked about; a `file:` or executable link is refused,
as it always was. A `hui://` chat link opens its chat on the gateway the window
shows, whether it was followed inside the window or handed over by macOS. **View →
Back** and **Forward** step through the gateways the window was switched between,
so one that does not answer is a page to leave rather than a dead end.

A phone is not this window: it has no history to step through, and its shell
hands a link to another origin to the system browser instead
([the phone apps](#the-phone-apps-wrap-the-web-ui-2026-11-09)). Switching gateway
there rebuilds the native bridge on the chosen address (SHELL-049), and a
`hui://` link is `hui://open?path=…`, which opens a path on the gateway the
app connected to and never carries an address.

The report is the device's own shortcut, as in the browser: it carries addresses
only, no session, transcript, credential or setting, and only HUI's page on the
managed gateway or on one this device listed may make it. A gateway the window
merely met through the handshake shows its page but gets no such reach, so a page
that only answered one request cannot point the app anywhere else.

### Clickable desktop notifications

The explicit `notify_user` agent tool takes a title, an optional subtitle, an
optional message and a priority, and binds the notification to its
authenticated caller's regular session or stable bot chat. It accepts no
destination, URL or command from the model. It is off by default; Settings →
Tools turns it on for every conversation, and a bot's own tool settings can
still turn it off for that bot. Priority `low` shows the banner without a
sound, `normal` (the default) plays the default sound, and `high` also bounces
HUI's Dock icon until the operator opens HUI. macOS gives an app no way to
break through Focus or keep a banner on screen. The desktop channel requires a
managed macOS gateway and a current, registered HUI desktop app; the ntfy relay
(below, [Notifications reach the phone through
ntfy](#notifications-reach-the-phone-through-ntfy-2026-11-13)) carries the same
notification to a phone, and [Web Push](#web-push-where-hui-is-on-a-home-screen-2026-11-16)
carries it to every device that subscribed through this gateway. HUI provides no
APNs: Apple's push service needs a paid Apple Developer Program membership, and
Web Push needs no account at all.

The banner belongs to HUI, not Script Editor. Delivery does not change the
active chat or open a window. Clicking a banner opens and focuses its own chat,
including when HUI has no window. Each banner keeps its own destination, and the
desktop app accepts only chat URLs on a gateway it knows: the managed one, or one
this device listed. When the HUI window is in front and shows the notification's
chat, the app shows no banner, and `notify_user` reports `in-view` instead of
`queued`.

The tool waits for the desktop app's acknowledgement over a one-use private
loopback callback. Missing or outdated apps, unsupported platforms, cancellation,
launch failures and missing acknowledgements fail explicitly. When macOS refuses
the notification, for example because HUI may not send notifications, the call
fails and says to allow them in System Settings; the app shows no dialog of its
own. A queued result is not a read receipt and macOS settings can suppress
banners. Notifications are requested alerts, not automatic messages for every
response, and must not contain secrets. They are unsafe to replay after a
runtime crash.

The desktop app asks macOS for notification permission when it launches,
because an alert sent while that prompt is open is never shown. An alert that
itself launches HUI before notifications were ever allowed is still lost, and
the call reports it queued. Quitting the app removes its banners from
Notification Center. A banner left behind by a crash or Force Quit still opens
its chat, whether its click starts HUI or reaches HUI after it restarted, as
long as the gateway kept its address.

### Notification settings

Settings → Notifications chooses which of HUI's own events notify the operator
through the same desktop app:

- **Run finished**, off by default: a run the operator started has ended, and
  its chat waits for them. That covers runs in regular sessions, and bot turns
  that the operator's own message started. Subagents, bot routines, triggers,
  bot kickoffs, and messages from other bots, agents or sessions don't count.
  A chat with queued messages or subagents still running hasn't finished; it
  finishes once it has handled their results.
- **Run failed**, on by default: such a run ended with an error.
- **Needs your input**, on by default: any conversation, subagents and bots
  included, is waiting for the operator to answer a question, give a secret,
  allow access or confirm something, and Software Factory items need the
  operator too: a decision raised, a pending draft, a lane completed or a lane
  failed each notify once. It notifies once each time an item starts waiting.
  A waiting chat's banner opens the chat itself.
- **Show a popover**, on by default: the in-app popover a needs-input event
  opens while HUI is open, independent of push delivery (see
  [A needs-you popover grows out of its destination](#a-needs-you-popover-grows-out-of-its-destination-2026-12-22)).

The banner's title is the chat's name (a Factory banner names the lane or the
pending draft), and its subtitle is "Finished", "Run failed" or "Needs your
input". Its body is the first question's title, the decision's headline, or why a
Factory lane failed, and is empty for finished and failed runs, so agent output
never reaches the lock screen. A Factory notification opens the exact item it
names: an answer card at `/factory?lane=<id>&decision=<id>`, a pending draft at
`/factory?draft=<id>`, and a finished or failed lane at `/factory?lane=<id>`.
Needs-your-input banners play the default sound; finished and failed ones are
silent. A Factory banner is skipped while the HUI window in front already shows
that lane (or the Control Room, for a draft); Web Push has no such suppression. A gateway on another platform sends none unless its ntfy relay
is set or a device subscribed through Web Push (both below). When a channel can't
show a notification, HUI skips it, keeps the other channels working and records
why in diagnostics. Scheduled tasks you set up in a regular session count as runs
you started; a bot's routines don't.

### Notifications reach the phone through ntfy (2026-11-13)

The owner, using the iPhone app, reported that notifications never arrived: with
the app backgrounded, locked or closed — or open on another screen — nothing
reached the phone. HUI's phone app could only ask iOS for a local notification
while its own page was alive, and iOS suspends that page seconds after the app
leaves the foreground; a closed app cannot be woken without push. Asked how the
phone should hear a gateway it is connected to, the owner chose "ntfy relay for
everything"; APNs would need a paid Apple Developer account the free SideStore
signing does not have.

- **One relay, both kinds of alert.** Settings → Notifications → *Phone (ntfy)*
takes an ntfy server (default `https://ntfy.sh`) and a topic. HUI's own run
finished, run failed and needs-your-input events and every `notify_user` call
publish one ntfy message there, as does one test message the page can ask for.
The ntfy app on the phone shows it while HUI is closed, locked or in the
background, and its tap opens the chat's gateway address. The switches above
choose the events for every channel. The server is an address, not a service:
the operator can run ntfy on the gateway's own machine and keep every message
inside their network (`docs/guide.md`, "Run your own ntfy server").
- **The topic is a password.** An empty topic turns the relay off. HUI generates
a long random one, never prints it in an error or diagnostic, and only
`HUI_NTFY_TOKEN` in the gateway's environment authenticates a protected server.
Chat names and question titles reach the ntfy server and the operator's phone,
never anything else from the transcript.
- **A channel is a fallback, not a gate.** The macOS desktop app, the relay and
Web Push deliver independently: one failing does not stop another, and a
notification is reported as sent when any accepted it. A gateway with none of
them skips HUI's own events without an error and tells an agent's `notify_user`
caller how to set one up.
- **The tap opens the web app or an HUI app (2026-11-15).** The owner, with HUI installed on the iPhone, reported that a notification's tap landed in the browser instead of the app. *Phone (ntfy)* therefore carries **Opens in**: **Browser**, the default, publishes the gateway's own `http(s)` address, which any device can open; **HUI on my phone** publishes the phone shell's deep link (`hui://open?path=/sessions/<id>`, the link `mobile/AGENTS.md` already defines); **HUI on my desktop** publishes `hui://sessions/<id>`. An app link carries no address, because each shell appends the path to the gateway it is already connected to and refuses one that would point elsewhere — so an app link only resolves on the gateway that app is connected to, and a device without the app ignores the tap. The setting belongs to the relay and is saved beside its server and topic.
- **No APNs.** APNs would need a paid Apple Developer Program membership the
free SideStore signing does not have and the owner will not buy, so HUI asks
Apple's push service for nothing. The relay is still the phone channel for a
phone whose browser cannot subscribe: it needs the ntfy app installed and
subscribed, and it carries no promise about delivery timing beyond ntfy's own
queue. The HUI app itself is unchanged. A phone copy that subscribed through
Web Push is the other path ([below](#web-push-where-hui-is-on-a-home-screen-2026-11-16)).

### Web Push where HUI is on a Home Screen (2026-11-16)

The owner, once the ntfy relay worked, asked why a phone needed a second app at
all: a copy of HUI added to the iPhone's Home Screen is a web app, and iOS
delivers Web Push to one. He has no Apple Developer Program membership and will
not buy one, so APNs stays out; Web Push needs no account, no developer program
and no service HUI operates. The relay stays the fallback for a phone whose
browser cannot subscribe.

- **A third channel, never a gate.** Web Push sits beside the macOS desktop app
  and the ntfy relay. Each delivers on its own, one failing never stops another,
  a notification is reported sent when any accepted it, and every refusal is a
  diagnostic instead of a failed run: `notification_skipped` when no channel or
  service took it, `notification_push_partial` when the push reached only some
  of its devices. A gateway with none
  of the three still skips HUI's own events without an error, and
  `notify_user`'s caller is told which channel carried it.
- **The keypair is the gateway's, and only its public half travels.** The
  gateway generates one VAPID keypair (RFC 8292) into its own config directory,
  `notifications/vapid.json` at mode 0600, and reuses it for every message, so a
  device that subscribed keeps hearing this gateway across restarts. Only the
  public key is served, by `GET /__hui/notifications/push`. The private key
  never enters settings or a `/__hui/` payload.
- **A subscription is the device's, and its endpoint is a capability.** The
  browser subscribes through its own push service and hands the gateway the
  endpoint and the two keys a message is sealed to (`p256dh`, `auth`); the
  gateway stores them beside the keypair in `notifications/push-subscriptions.json`,
  also at mode 0600. The endpoint is a capability URL, so HUI never prints it in
  a payload, a diagnostic or an error, and a screen names a device by a digest of
  it. One body is sealed per subscription, so a push service only ever carries a
  message its own device can read.
- **The setting, and its one optional address.**
  `Settings.notifications.push = { enabled, subject }` is off by default, so no
  existing gateway starts pushing. `subject` is VAPID's `sub` claim, a `mailto:`
  or `https:` address a push service may use to reach the operator, with a host
  and no credentials in it; empty, the default, omits the claim altogether, which
  every push service accepts, and so does a malformed one, which becomes empty.
  Settings → Notifications → *This device* holds the switch, the button that
  subscribes or forgets this browser, the count of subscribed devices with its
  `Send test`, and that address; subscribing a fresh device turns the switch on.
- **What the payload carries, and what a tap opens.** One sealed JSON message:
  the chat's title, its subtitle and question title as the body, a tag per chat
  so a device replaces its own banner instead of stacking one, the urgency its
  priority names, and the chat's own in-app `path` (`/sessions/<id>`, or
  `/bots/<handle>` for a bot chat). That is the path the desktop app's window and
  the ntfy link open, so all three channels land in the same chat. The service
  worker is the one offline worker, `public/offline-worker.js`: its `push`
  handler shows the banner, and its `notificationclick` handler closes it,
  focuses a window of this origin or opens one, and sends it to that path.
- **iOS has its own footing.** On iPhone and iPad only a copy added to the Home
  Screen subscribes, so the page says so, with the Share → Add to Home Screen
  steps, instead of offering a button that cannot work; Web Push also needs a
  secure address (`https:`, or the browser's own localhost). A browser whose
  operator blocked notifications for HUI is the same kind of answer: the page
  names the browser's site settings and the reload that follows, and offers no
  button that could only fail. iOS fires no
  reliable `pushsubscriptionchange`, so a rotated subscription cannot be
  followed: when a push service answers 404 or 410 the gateway prunes that
  subscription, and the page asks the operator to enable the device again rather
  than pushing into nothing.
- **`Send test` goes through the real sender and store.** Settings →
  Notifications' test push reads the saved settings, seals one message per stored
  subscription, posts it with the VAPID authorization, prunes what a push service
  says is gone, and answers how many services accepted it of how many devices are
  subscribed. The page repeats those counts instead of claiming a delivery, and
  any other refusal is recorded as a diagnostic and reported.
- **Loopback, for HUI's own tests.** A push endpoint is `https:` and nothing
  else, with one exception: `http:` on `127.0.0.1` or `[::1]`, so HUI's own tests
  can stand a push service up on the gateway's machine and decrypt what arrives.
  That exception is the only reason the route, the store and the publisher share
  one predicate; every other `http:` endpoint is refused, because a real endpoint
  is a capability URL that must never be readable on the wire.
- **The relay stays the fallback.** ntfy still reaches a phone whose browser
  cannot subscribe, a phone whose operator prefers the ntfy app, and a phone whose
  browser dropped its subscription. With both configured they both carry the same
  notification.

### An export is a setup document (2026-11-04)

The owner, after reading how Grok Bot shares a template: "For me a export should
be a Bootstrap file on how the person importing should provide the information to
make the bot keep working with the same goal, triggers, cronjobs, etc. But,
adapted to whoever is using it." Told that Grok leaves that setup to the human
and to a conversation with the new copy, and asked whether to follow it
automatically, he kept the zip ("I'm okay exporting as zip"). So HUI keeps a file
as the exchange and automates the setup: the export writes the document, and the
imported bot walks the new owner through it.

- **`BOOTSTRAP.md` is the export's first file.** HUI writes it (`setupDocument`)
  from the review and the picks: the bot's goal as its profile states it, then one
  line per open point at the place it lands (what the new owner gives it, or what
  to agree before it acts), what it needs before it can run, one line per routine
  and trigger (they arrive turned off), the previous owner's own BOOTSTRAP.md when
  they wrote one, and that its memory never travelled. Everything in it is the
  previous owner's in no case: the cleanup and the picks already saw to that,
  and the document is scrubbed like every other text the reviewer wrote.
- **It is written for whoever imports it, and for the bot.** Its last section is
  the bot's: greet, go through it one or two points at a time, ask rather than
  answer for the operator, write what they say to USER.md, MEMORY.md and SOUL.md.
  The import carries the whole document in the imported bot's first turn, so the
  bot needs no file tool and the operator's chat shows only "<name> was created",
  as before. Bounded at 6,000 characters, a bot's own BOOTSTRAP.md limit, so an
  export always imports: over it items are left out and counted, never cut, and
  the previous owner's onboarding body goes first, so the points, needs and
  schedules stay. The export dialog says how full the document is and what it
  left out, and the import cuts what `{{user}}` filled in with a longer name
  makes too long, with a note, rather than refusing the bot.
- **No live link, no updating copies.** Grok publishes a template and can push
  changes to every copy; HUI has no accounts or hosting, and a served template
  would have to be reviewed again on every publish. The zip is reviewed once,
  immutable, and imports a copy whose memory never travels.
- **A template without a document keeps the old path.** Another platform's
  template, or an export from before this, still closes SOUL.md with its points
  under "Not agreed yet"; a HUI export's points live in the document instead, so
  SOUL.md stays the persona alone and nothing is said twice.
### Needs you leads with the longest wait (2026-11-04)

The Dashboard's *Needs you* list was newest first, so a session that had just
asked a question sat below one that had already been answered, and an answer
nobody had read looked the same as parked work.

- **What stopped the session sets its tier**: one waiting for the operator
  (*Needs input*, a question or a secret) first, then one that errored, then one
  that disconnected, then an idle session whose answer is unread (including one
  the operator marked unread by hand), and last an idle session whose answer was
  read.
- **Each tier leads with its longest wait**, by the time of the session's last
  message, so the top of the list is what has waited on the operator the most. A
  time HUI can't read sorts last within its tier.
- **An unread row says so**: an *Unread* chip beside its status, worker,
  subagent and pull request chips.
- The *Running*, *Starting* and *Reconnecting* groups keep their own headings and
  their newest-first order.

This supersedes the *newest first* order of the *Needs you* rows in [Dashboard
lists show three rows each](#dashboard-lists-show-three-rows-each-2026-10-27)
and in [Needs you counts every session that
stopped](#needs-you-counts-every-session-that-stopped-2026-10-27).

### The Dashboard is proven in the browser (2026-11-04)

`/dashboard`, its Labs switch and the host metrics behind it are the gateway's
web page: the iOS app has no screen for them. Its outcomes are therefore web use
cases, and PAGE-044 and PAGE-045 are excluded on iOS rather than left on its
backlog, as the Usage page is. When the iPhone app gets a Dashboard of its own,
that screen is its own use case with its own shared test.

### The Dashboard is on for everyone (2026-11-06)

The owner asked for the Dashboard out of Labs once the page had settled, so it
is one of HUI's pages everywhere.

- **No switch turns it on.** *Dashboard* sits at the top of the sidebar and in
  the command palette on every install, so the primary navigation reads
  Dashboard, Sessions and Usage, and `/dashboard` opens
  it. The *Dashboard* switch is gone from the Labs page.
- **An older settings file is read, not rewritten.** `settings.labs.dashboard`
  is no longer a setting: a file that still holds it loads without it, and the
  next save leaves it out, as with any key HUI does not know. The stale value
  can no longer hide the page.

This supersedes the *behind Labs* part of [Dashboard page behind Labs →
Dashboard, to iterate on it](#dashboard-page-behind-labs--dashboard-to-iterate-on-it-2026-10-23).
### Dashboard is a queue of decisions (2026-11-14)

The Dashboard was a status board: a *Needs you* list under status counts. It is now
a queue of decisions, one lane per reason a session waits, worked from the row
that waits.

- **Five lanes, in this order**: *Answer* (a session waiting on the operator),
  *Fix* (a session whose last run failed or whose runtime is not connected),
  *Unread* (an idle session whose answer nobody read), *In flight* (running,
  starting or reconnecting) and *Parked* (idle, answer read). A session lands in
  the first lane it matches: a run that is going again is In flight even while
  the turn before it is still on record as failed, and a question comes before
  any stop. Each lane shows its first three rows and ends in **Show all**; a
  lane opens on its own, as before. A lane with nothing in it is not drawn at
  all, while the stat strip above the lanes always counts all five, so an empty
  lane reads its zero beside the ones that are there.
- **What needs the operator is Answer, Fix and Unread.** Parked work is listed
  but is not a decision waiting on the operator, and the page no longer says
  *Needs you*.
- **Order inside a lane is unchanged**: longest wait first in Answer, Fix,
  Unread and Parked, newest first in In flight, and a time HUI can't read sorts
  last.
- **A gateway restart forgets a live failure marker.** A failed turn is a
  marker HUI holds for the session it has loaded, not a status the registry
  stores, and the session list does not replay transcripts to find one. A
  gateway restart therefore leaves that session reading as Parked rather than
  Fix until it runs again, while its reason stays in the transcript, which
  opening the session loads.
- **A row is where the decision is made.** An Answer row leads with the pending
  question's title and answers it in place: one button per option for a select
  question, **Yes** and **No** for a confirm, over the existing
  `POST /__hui/sessions/:id/question`, so the row leaves the lane once the
  session moves on. A question that wants a typed answer, a secret, the editor
  or a questionnaire offers *Open to answer* instead. A Fix row says why the
  session stopped and offers **Resume** over the existing
  `POST /__hui/sessions/:id/resume`, but only while the session is idle: a
  failed turn settles idle with its runtime still there, so the run can go on,
  while `error` and `disconnected` mean the runtime is gone and nothing can
  continue it. Resume uses the runtime's own continuation when it has one and
  otherwise sends HUI's continuation prompt, so it works on the default Durable
  runtime. That row keeps its reason and only opens the session, where the
  operator retries it with a new message. Every row still opens its session, and
  a row keeps one link into it — its title's — so *Open to answer* stands alone
  while a select or a confirm draws its option buttons beside **Open**. An
  action the gateway refuses says so above the lanes until **Dismiss**.
- **The filters narrow every lane at once**: **Search sessions** over the title,
  path and group, beside the Group, Status and Worker pickers,
  AND-combined. A choice carries the count it would show — counted with the
  other filters applied and its own left out, so picking it matches that many
  — and always comes from every session in flight, so a value never vanishes
  while another filter is set. A name too long for the filter row is shortened
  in the choice, ending in an ellipsis, so the count it carries stays readable
  while picking it still filters by the whole name. The lanes' counts and the
  *n* of *n of m sessions* follow what passes, *m* stays every session in flight,
  nothing matching reads *No sessions match these filters.*, and **Clear**
  appears while any filter is set. The filters
  survive leaving the page and coming back, and a reload clears them.
- **The session list carries two more fields for these rows**: `question` (the
  pending question's id, method, one-line title and, for a select, its options)
  and `failure` (why the failed run ended). Both are bounded so that a long
  question or provider error cannot grow the list the browser diffs every
  second: whitespace collapses to one line, a title stops at 200 characters, a
  failure at 240, and each cut ends in an ellipsis. A select's options are sent
  exactly as the runtime offered them, at most 8; a list holding an option over
  120 characters is left out whole, so no button can name a choice the agent
  did not offer and the row offers *Open to answer* instead. `question` holds
  no message body, no prefill and, for a questionnaire, only its first
  question's title; both fields are documented on `SessionView` in
  `docs/api.md`. `failure` is absent when nothing names the failure — a cold
  session has no loaded transcript to quote — so the row falls back to *The
  last run failed.*, or *Disconnected* when that is why it stopped.
- **A card steps through the questions of the questionnaire it answers.** A card
  mirrored from a live `ask_user_question` shows one question at a time, as the
  chat's own card does: *Step n of m* and a segment per question above the one
  showing, that question's header, its own options and its own box for the
  operator's own words, then **Back** and **Next** under it, and **Send Answer**
  on the last question answering them together, one entry per question, in the
  order they were asked. **Next** never waits for an answer, so the operator can
  walk past a blank question and come back to it. A card with a question still
  blank sends nothing and names the first of them in the card, *Answer
  “<header>”, or cancel.*, instead of committing half a decision. A card whose
  committed answer did not reach its session keeps what the operator picked and
  typed, and a board read draws a stored answer back as picked, so a reload never
  loses a decision the gateway holds. A card the gateway delivered the answer
  to confirms it where it stands: its options and its actions give way to one
  row saying *Answer sent*, the head still naming the decision it was, and the
  card folds closed from the height it was read at before the board is read
  again and takes it off the lane — a window that asked for less motion has it
  go at once.
- **The activity monitor is unchanged** and sits beside the lanes from 1200px
  and below them otherwise.

This supersedes [Needs you counts every session that
stopped](#needs-you-counts-every-session-that-stopped-2026-10-27) and [Needs you
leads with the longest wait](#needs-you-leads-with-the-longest-wait-2026-11-04).

### A chief's routing rule is always on the wire (2026-11-19)

The owner reported chiefs that do not delegate: a real task stayed in the
chief's own chat and no PR lead existed. The mechanism is structural. The pack's
`chief-mode` reaches a chief's prompt as a name, a description and a path among
22 skills, and nothing opens a skill body by itself: `alwaysOn` covers tools,
`/skill:name` is the operator's, and there is no turn-start hook. SOUL.md is a
one-shot seed, so its three delegation bullets were the only routing text on the
wire, inside a 5,000-character persona that competes with 5,000 characters of
skill pointers.

- **A prompt section, not a loaded skill body.** A Chief of Staff bot's chat
  carries `hui_chief` on every request (`server/runtimes/durable-prompt.ts`),
  built like `hui_lead`: fast iteration is a child's (`sessions_spawn`: a
  read-only probe, one command, one small independent check, one reply, and a
  child never owns a branch or a pull request), everything else gets its own
  session (`create_session`, which becomes the lead for one pull request), and a
  chief writes no code a worker or a session can write. An ordinary bot's chat
  carries none. The pack's `chief-mode` keeps the playbooks and the rest of its
  method; only the "Choose what runs where" rule is stated where it cannot be
  skipped, so the section and SOUL.md's delegation bullets agree.
- **The title decides, not the pack.** `isChiefTitle`
  (`server/bots/chief-title.ts`), the predicate that already gates
  `create_session` and names the chief to watch a session, decides: the seeded
  `Chief of Staff` and every `Chief of Staff · <group>`. The host that runs the
  chat asks its gateway, so a group's chief whose chat lives on a worker carries
  the section as a local chief does: `bot.section`'s answer says whether the bot
  is a chief, and a gateway that predates the field leaves the section out.
- **Nothing is written.** Neither the pack's SOUL.md nor its skills change, so a
  chief created before this keeps its files and gains the section from the next
  request on.

This changes the "The chief's method is in the pack" bullet of [Autonomous mode
drives a session to a draft pull
request](#autonomous-mode-drives-a-session-to-a-draft-pull-request-2026-11-12).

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
- **Built in pieces, and nothing claimed early.** The strip ships first, from the
  Call control a bot's chat already has. The composer's shared microphone (hold
  to dictate, tap to go live) arrives with the dictation
  lane's control, and a live session for conversations that are not a bot's chat with its
  own session route. Until those land, no gesture and no route is claimed that the
  app does not have.

### An Automation task can be a codemode script (2026-12-06)

A scheduled task used to do one thing: send its prompt. Some of what an operator
schedules is not a prompt at all — read the logs, check a directory, and then say
something only when it matters — and spending a model turn to find out that
nothing needs saying is the wrong shape for it. A task therefore has a `kind`:
`prompt`, or `script`.

- **A script is the sandbox HUI already has.** A script run builds one
  `CodemodeSandbox` (`@earendil-works/pi-codemode`) of its own and closes it when
  the run ends. It is per run because the tools close over that run's target
  session and checkpoint, and the gateway's own sandbox belongs to conversations.
  What a script is handed is `tools.bash` and `hui.prompt`, plus the sandbox's own
  `text`, `console`, `store` and `load`: no `fetch` global, no filesystem API, no
  process, no subagent, no nested codemode and no POST of its own. The tool surface
  decides what is handed to a script, not what a shell can reach: `tools.bash` is a
  shell, so a script has everything its shell has — files, network, and the
  gateway's own `/__hui/` routes. A script the operator wrote is trusted like a
  scheduled command; the sandbox is not a boundary against that command.
- **A script that says nothing spends nothing.** Its run completes with what it
  printed and no delivery, so the scheduler never wakes a model to find out that
  nothing happened.
- **One prompt, at dispatch.** `hui.prompt` waits for the target session to be
  idle, flushes the run's checkpoint and only then delivers, exactly as a prompt
  task does; a second call in the same run is refused, and text over the 20000
  character bound is refused rather than cut short. A prompt the script never
  awaited cannot dispatch once its run is over. An ordinary session's run finishes
  at dispatch rather than when the model settles, so a long turn never holds the
  task's next occurrence; a bot's chat keeps its own routine delivery, which waits
  for the turn, exactly as a routine does. A target session that is busy skips the
  run, as a prompt task's busy run is skipped.
- **Nothing outlives the run, within what a process group promises.** `tools.bash`
  runs through the same execution environment a session's shell uses, rooted at the
  session's own directory, as its own process group; a cancel, the run's deadline or
  the end of the run ends that group and waits until nothing of it is left. Three
  things stay outside that promise: a child that leaves the group (`setsid`, a
  daemon), a group whose leader's pid the kernel has since given to another process
  (it is left alone rather than signalled blind), and platforms without process
  groups. The promise holds while the gateway lives: nothing survives the machine
  dying under it.
- **A restart never repeats a prompt.** A resumed script run that carries a
  delivery fails as `interrupted` and needs attention, and its message names the
  prompt, because running its script again could send a second prompt. One with no
  delivery provably sent nothing, so the existing restart rule — `failed`, run it
  again — applies unchanged.
- **A failing script keeps what it printed.** A run that fails records its error and
  the output the script wrote before it failed, so a script that checks something
  and then breaks says what it found.
- **A script runs where its session runs, which is here.** `tools.bash` uses a local
  shell, so a script task needs a session this gateway runs: a worker session's
  directory is a path on another machine. Making or running one on a worker session
  is refused with one sentence saying so.
- **Codemode off means no new script.** With Settings → Tools → Codemode off, making
  a script task, changing its script, or turning a prompt task into one is refused
  with one sentence naming that setting, never a silent success; running one already
  stored fails with the same words. Pausing such a task, or changing its schedule,
  name or target, is not blocked by it.
- **Stored without a migration.** The store stays version 1 and a task written
  without a `kind` is a prompt task, so nothing has to be rewritten and
  `hui doctor` has nothing to fix.

### Autonomy has three modes, and a plan can be handed off (2026-12-08)

The owner wanted the choice of how much a session decides to be explicit, and wanted the plan a session writes to be
able to promote that session to the group's PR lead rather than living in one chat. **Autonomy** is therefore three
modes beside Speed in the thinking picker, in the composer and on New Session: **Off**, **Plan-first** and
**Full-auto**. Off is the session the operator drives; Plan-first is the session that plans and then waits; Full-auto is
the session that records its plan and carries on. The record keeps `autonomous: true` and `autonomousMode`, and a record
that carries only the older boolean reads as Plan-first.

- **A new session starts where Settings says.** Settings → Tools → Supervisor gains **How new sessions start**,
  `sessions.autonomousDefault`: Off unless the operator saves Plan-first or Full-auto, so an untouched HUI never supervises
  a session nobody made Autonomous. Its own rule is
  [Off is the default a new session starts on](#off-is-the-default-a-new-session-starts-on-2026-12-14).
- **The plan is a card, not a stopping reply.** `submit_plan` writes the plan, its digest, the files it reserves, the
  sessions it builds on and the contract revision it was written against into the session's row on the shared board, and
  returns at once. In Off and Plan-first it raises one `plan` ask the operator can answer after a reload; in Full-auto it
  records the plan and blocks nothing.
- **An approval is yes or no, and the chief sees the session either way.** The card offers *Approve*
  (the recommended answer) and *Reject*, plus the box for anything else the operator wants to say. Approving starts the
  work in the session as it stands, and it receives one message and carries on; rejecting sends the plan back with the
  operator's words and starts nothing. The answer decides nothing about ownership: the session keeps the mode it was
  started with, so an Autonomous one is still the group's PR lead with HUI's supervisor continuing it, and the others
  are the operator's to drive. Either way the session keeps its row on the shared board, with the plan, the files it
  reserved and a `driver` of `supervisor` or `operator`, so the group's chief reads every session in its group,
  approved or rejected. Nothing is sent into the chief's chat to make either happen.
- **The method ships with the session.** An Autonomous session loads the staff pack's own skills — `chief-mode`, its
  playbooks and the skills beside them — and follows them inside its own checkout with its own subagents. It never
  creates a session for a phase.
- **A chief reads and writes the same board.** `read_coordination` is the group's live status, `answer_ask` answers a
  card through the dashboard's own path, `record_revision` states a numbered change every affected session's contract
  moves to, and `ack_revision` is how a session says it applied one. A chief's chat and every Autonomous session carry a
  `## Coordination` prompt section composed on each request, so a compacted history never loses what the group is doing.
- **A chief does not write code by default.** A new Chief of Staff bot starts without `write`, `edit`, `bash` and
  `terminal`; the operator can turn any of them back on in Tools & skills.

### A dashboard row opens its own status (2026-12-09)

The owner raised three complaints about the Dashboard: its subtitle repeated the title, a
**Recover in Sessions** link did not look like the buttons around it, and every parked
row spent space on a button and a link it did not need. A row now says everything about
its own session where it stands, and nothing on the page draws a second way in.

- **The page keeps its title alone.** Dashboard draws no subtitle — the title says what
  the page is and the queue under it says the rest — and its title is the page's own
  `page-title`, as every page's is.
- **A row's title is its one way into the session.** No lane draws a plain **Open**, and
  a select or a confirm row draws its option buttons alone. What a row offers is the
  answer given in place, and, in *Needs you*, **Resume** for an idle session whose last
  run failed — the one the runtime can still continue. *Open to answer* stays for a
  question that wants typed words, a secret, the editor or a questionnaire, and the
  ready lane draws no actions at all.
- **Every row's head ends in one toggle**, named *Status of <title>*, which opens that
  row's own status in place and folds it again. It answers as the chat's Run status
  popover does, not as a dump of the row's fields: the status word in one line, with
  *Last run failed* beside it when the last run did, then, only on a worker, the
  machine's name; the plan as Task progress draws it — *n of m steps* with one marked
  line per step and the step in hand marked as the current one — or its first line of
  notes for a card that lists no steps, and the plan summary the status board holds, with
  the board's own state word beside it, when the runtime has written no card; the goal,
  with the line a measured goal is read on (the metric, its baseline, the best run and
  the change between them); the helpers working under it, each linking into its own
  session with that session's status; and why it stopped. No folder, model, timestamp,
  group or other status-board field is drawn there — the folded row's chips already say
  what the board adds to a session at work. A part the session has nothing for is left
  out, a folded row builds none of it, and an open row stays open across leaving the page
  and back.
- **A *Ready & Parked* row archives itself** from one icon button in its head, carrying
  HUI's own archive glyph — a lid over a box with a slot — and named *Archive <title>*,
  tooltipped in HUI's own tooltip. The row draws no other action for it.
- **The archived sessions the page counts end in a button.** **Recover in Sessions** is
  a `btn btn--sm`, the size and shape Retry, Dismiss and Resume use, so nothing on the
  page is an unlabelled action shaped like a link any more; the ask cards keep their
  own *Open session*.
- **The helpers are read once per render.** The sessions that work under an open row
  come from one index of `props.groups`, built once per render and only while the page
  holds a row marked open — never from a walk of the session list per row. That index
  counts the children the row's own chip counts, the `subagent`-marked ones and no
  archived session, and sorts siblings by the sidebar's own status ranking, so a
  running helper leads the list.

This supersedes the row-action sentence of [Dashboard is a queue of
decisions](#dashboard-is-a-queue-of-decisions-2026-11-14) that says a row draws
**Open** beside its option buttons.

### A decision card settles itself (2026-12-11)

The owner reported decision cards sitting in the Dashboard's *Needs you* lane for hours
after the session that asked them had moved on. A card is a claim about a session's live
state, so the gateway now settles one itself instead of waiting for an answer or a
dismissal.

- **A card mirrored from a question settles once that session shows no such question.**
  The card carries that question's `questionId`, and HUI knows every pending question of
  every session it has open, so a session still showing that id is still waiting on it —
  and one showing no such id has gone past it, among them the card a gateway restart
  leaves behind, whose question went with the turn it was asked in. A session HUI has not
  opened shows no question at all, so its card settles too: its question is on no screen
  and on no route, and that card is what the board would otherwise hold for good.
- **Every other card settles once the session's record is written after it.** That is a
  *Plan*, *Decision* or *Report* card, a *Stalled*, *Failed* or *Conflict* one and the
  supervisor's own question card: `sessions.json` moves a record's `updatedAt` only when
  the session is prompted, changes model or ends a compaction — never when a turn raises
  a card — so any write after the card is the session running again, and the turn that
  raised it keeps it. No kind gets a grace, because no write the card's own turn makes
  could settle it.
- **A card whose session the registry no longer has expires.** Nothing can deliver that
  answer, so it does not sit on the board for good.
- **An expired card comes back when its ask does.** A plan re-submitted with the same
  digest, an escalation raised again after `resume` and a question a reconnected runtime
  republishes all find their card `expired`: raising it again reopens that same card —
  `open`, timed from now, with no answer left on it — instead of hiding it for good. A
  card the operator dismissed stays dismissed: putting it aside is their decision.
- **Settling writes `expired`, never an answer.** The one write moves the board's
  revision, so an open Dashboard drops the card on its next five-second read without a
  reload, and the gateway refuses an answer to an expired card (`409`), as it does for a
  dismissed one.
- **Only an open card settles.** An `answered` card is an answer still being delivered, so
  no pass touches it, and a delivered answer stays delivered.
- **The settlement rides the supervisor's own passes.** It runs before each two-minute
  sweep and when a session's run ends, and a pass that settles nothing writes nothing: the
  board's revision moves only for a card that actually left it.

### A chief is a chief because its record says so (2026-12-11)

A bot could only be a Chief of Staff because its title read `Chief of Staff` or
`Chief of Staff · <group>`, and that title alone unlocked the delegation powers: its
chat's `create_session`, its group's project directory and machine, and the chief an
Autonomous session of its group is handed to. Renaming the bot took every one of them
with no warning, and nothing noticed.

- **The role is stored.** A bot record carries `chief: true`, written when the bot is
  created with a chief title and when the operator gives it one, and kept when it is
  renamed afterwards. `isChiefBot` (`server/bots/chief-title.ts`) reads the field first
  and the title second, so a record written before it is still a chief and no migration
  is needed to stay correct; both the record and `BotView` carry the field, and the
  browser draws nothing from it.
- **Nothing else reads the title for chiefhood.** The `create_session` gate, a chief's
  group project, the chief an Autonomous session gets, the folder check, and the staff
  pack all ask the record through `isChiefBot`.
- **`hui doctor` adopts the records it finds.** A chief-titled bot whose record does not
  say so is reported, and `--fix` writes the field, which is the migration path for the
  records written before it. Nothing demotes a chief yet: renaming one leaves it one.

This supersedes the title half of the **The title decides, not the pack** bullet of
[A chief's routing rule is always on the wire](#a-chiefs-routing-rule-is-always-on-the-wire-2026-11-19):
the role is the record's `chief`, and the title only answers for a record written
before the field.

### A chief's sessions are capped (2026-12-11)

Nothing capped what one Chief of Staff could start. Its children are capped (8 at
once, 32 collected running, 50 queued) and its bot-to-bot messages are rate-limited,
but `create_session` was unbounded: one chief could open any number of PR leads at
full model cost.

- **Two limits, refused before the session exists.** `create_session` is refused in
  `server/services.ts`, where the chief is authorised, when the chief already has 8 of
  its sessions open (not archived, goal not complete) or has started 12 in a rolling
  hour. `server/sessions/chief-ceiling.ts` holds both numbers and the sentence, and
  reads the open one first: one already reached is what the chief has to wait out.
- **A refusal, not a warning.** The message names the limit it hit, the count it
  reached, and the three ways out: let one finish, reuse a running one, or wait.
- **Archiving frees a place, not an hour.** A session that is archived or whose goal
  is complete no longer holds a place, and still counts against the hour: twelve
  starts are twelve starts.
- **What it counts.** Only the sessions this chief started (`createdByBot`): its own
  chat, its children and any other session are nobody's here.

### A decision about a pull request links it (2026-12-13)

The owner had a card asking what to do about a pull request and nothing on it to read before
answering: the number was prose, so the Dashboard was one screen and the pull request another. A
card now links the pull requests the session that asked it created.

- **The link is that session's own record.** HUI learns which pull requests a session created from
  its transcript — a tool call that ran `gh pr create`, or that called a dedicated create-pull-request
  tool, and printed a GitHub pull request URL — so a card links only what its session opened. A number
  the question names that the session never opened stays prose, and the card invents no link from the
  words alone.
- **A chip in the head, a link where the question says it.** Each of those pull requests is a chip in
  the card's head beside the session's title and group, reading its number and GitHub's state word
  once GitHub answered, and a `#<n>` the question itself names that is one of them is a link in the
  question, where the operator reads it before deciding.
- **The record a card carries wins.** A card the board raised with its own `prLabel` and `prUrl`
  keeps that label and that address in its head, as it drew them before.
- **A link opens GitHub in a new tab**, carrying `noreferrer noopener`, and leaves HUI where it was:
  the card's options, its box for words, **Open session**, **Dismiss** and its context are unchanged.

### New Session names its autonomy mode on the form (2026-12-14)

The owner started a chat without noticing which Autonomy mode it would run in: the choice existed only inside the model
chip's popover, so the form looked the same whichever mode it was about to start.

- **The mode is a switch on the form itself.** New Session draws `Off`, `Plan-first` and `Full-auto` side by side in the
  row that holds the group and checkout picks, in the reasoning panel's own order and words, with the mode it will start
  on pressed. The operator reads the choice without opening anything and changes it with one click rather than through a
  menu.
- **Two controls, one value.** The switch and the model chip's Autonomy control both read and write the form's mode: a
  choice in either moves the other, and the session starts on what both show.
- **The two Autonomous modes read apart.** The pressed Plan-first and Full-auto options carry the accent and warning
  text colours the reasoning panel already gives them, and Off stays neutral, so a mode that writes code without asking
  is not a button that looks like the others.
- **The switch stays quiet.** Its untouched options are muted text in a plain track, and only the pressed one is a raised
  pill, so the three choices sit beside the other picks rather than above them.
- **Each mode says what it does, in one sentence.** The form's switch prints the pressed mode's sentence under the three
  options and announces it when the choice moves, the composer's Autonomy group prints the same line under its own, and
  each option on both carries its own sentence as a tooltip: Off reads *You drive: the session waits for you, and no
  supervisor continues it.*, Plan-first *Plans first: submits its plan and waits for you or its Chief to approve it.*,
  and Full-auto *Full-auto: records its plan on the dashboard and carries on to completion.* — the same modes Settings →
  Tools → Supervisor's **How new sessions start** explains.

### Off is the default a new session starts on (2026-12-14)

The owner asked that an HUI nobody has touched never supervise a session: Plan-first was the default, so New Session
opened on a mode the operator never chose, and HUI's supervisor went on driving a session nobody had made Autonomous.
The default is now **Off**.

- **Three choices, Off first.** Settings → Tools → Supervisor → **How new sessions start** offers the same three modes
  the session's own form does: Off, Plan-first and Full-auto, and New Session opens on whichever one is saved. Off has
  no supervisor behind it, Plan-first submits a plan and stops for approval, and Full-auto records the plan and carries
  on to a draft pull request.
- **A saved choice is kept.** A gateway whose settings name Plan-first or Full-auto keeps it, so the change takes
  nothing away from an operator who chose one. Only a value never saved, or one HUI does not know, falls to Off.
- **A group's own Default autonomy still wins.** A group that states one starts its sessions in it, Off included, and
  **Use global default** is the choice that follows Settings.

### Agent and bot activity visuals: Context Map, Trace Waterfall and Live Tree (2026-12-14)

Multi-agent and bot workflows grew harder to inspect through flat lists and a single fullness percentage: operators
wanted to see what actually fills a context window (especially large tool outputs), where a turn spent its time and
cost, and how bots, started sessions and nested subagents connect.

- **Tool outputs split out of Conversation.** Durable's `usage.breakdown` reports `toolResults` ("Tool outputs")
  separately from `conversation` messages, with smooth segment transitions that honor `prefers-reduced-motion`.
- **One Activity view in the Work pane (`Mod+Alt+Shift+A`) and in a bot's side panel.** **Tree**, **Trace** and
  **Context** share one `<hui-tabs>` strip (`Activity views`) so both regular sessions and bots inspect their live
  hierarchy, per-turn waterfall timeline (flagging the slowest step and falling back gracefully when reopened history
  lacks live tool timings) and proportional context map without extra polling or background blur.
- **Live Agent & Bot Tree on the Dashboard and in each bot's Work section.** Dashboard adds a **Tree** tab beside
  **Work** and **Host metrics** connecting bots to the sessions they started and sessions to their subagents, with
  collapsible branches that keep rolled-up counts on one line; a bot's panel also toggles its **Work** section between
  **Lanes** and **Tree**.

### Agent Time Split in the Activity view (2026-12-14)

Operators could read a session's turns in the Trace waterfall but not where its recorded time went overall, or how much of it was spent waiting on them. The Activity view gains a fourth tab adopting affectUI's **Agent Time Split** design beside Tree, Trace and Context.

- **A Time tab in the Activity view** (`<hui-activity-view>`, in the Work pane and a bot's side panel) draws the focused session's recorded Durable time as a strip of thin ticks under its total, with Working, Tool calls, Waiting on you and Idle as parts that show their time and share. Every part is a keyboard stop and hover/focus target that keeps its own ticks while the others dim; the last Working tick shimmers while the session is running; the top legend steps aside below 420px and each part names itself. The tab loads on open, offers **Refresh**, asks again when the session's status changes, and shows loading, empty and error states without disturbing the other tabs.
- **The gateway route** is `GET /__hui/sessions/:id/time-split` (`SessionTimeSplit`: `workingMs`, `toolMs`, `waitingMs`, `idleMs`). Working sums assistant response durations; tool calls are the union of tool execution durations; Waiting on you runs from a finished reply to the next operator message (HUI control prompts, subagent completions, supervisor continuations, routines, triggers, bots and agents are not the operator); Idle is the rest of the span. Entries without a recorded duration fall back only to what declared tool results prove. The parts sum to the recorded span, with no trailing wait after the last entry. Legacy PI and remote-worker sessions return a clear 409 instead of guessing. Nothing is cached or persisted.
- **`<hui-agent-time-split>`** is the reusable card: more than four slices keep the three largest and roll the rest into a gray `Other (n)`, shares round to whole percentages that sum to 100 (`<1%` for a positive share rounded to nothing), every positive part gets at least one tick (12–160, default 60), durations read in hours and minutes with days past 100 hours, and motion respects `prefers-reduced-motion`.

### Connectors (MCP) (2026-12-14)

HUI owns its Model Context Protocol (MCP) connectors in `~/.config/hui/connectors.json`,
with literal header and environment secrets in `~/.config/hui/connectors-secrets.json`
(mode `0600`, never returned to the browser) and OAuth 2.1 state in
`~/.config/hui/connectors-auth.json` (mode `0600`). Each `DurableHost` (on the gateway
and on synced remote workers, which receive those files in their mirror under
`hui/connectors*.json`) runs one shared `@earendil-works/pi-mcp` connection pool and
disables PI's per-session `builtin:mcp` in Durable sessions.

- **Top-level Connectors page (`/connectors`)**: reachable from the primary sidebar
  alongside Dashboard, Sessions and Usage. Ships preconfigured (off by default until
  enabled or signed in) with **GitHub**, **Atlassian**, **Datadog**, and **Figma**
  official public Streamable HTTP endpoints when `~/.config/hui/connectors.json` does
  not exist yet; Atlassian points at `https://mcp.atlassian.com/v2/mcp`. Supports adding, editing, probing/reconnecting and deleting Streamable
  HTTP and stdio connectors, toggling `defaultEnabled`, choosing `codemode` (default,
  auto-falling back to `deferred` via `tool_search` when Codemode is off), `deferred`
  or `direct` exposure, overriding individual tools (`toolExposure` / `hidden`), real
  multi-color brand logos, and OAuth 2.1 sign-in/out with loopback callback plus
  paste-redirect-URL fallback for remote and mobile browsers. Because GitHub's OAuth
  server does not support dynamic client registration, connectors targeting
  `api.githubcopilot.com` without an explicit `Authorization` header or custom OAuth
  `clientId` automatically authenticate with `GITHUB_TOKEN` / `GH_TOKEN` or `gh auth token`
  and launch `gh auth login --web` device sign-in when signed out. Adding a connector
  probes it right away, and after OAuth sign-in completes the Connectors page keeps
  polling while a connector is connecting so its state settles without another Probe.
  A search or status filter that hides every connector reads *No connectors match this
  filter.* with **Clear filters**, which clears both the search and the status filter.
- **Atlassian MCP v2 migration**: `hui doctor --fix` moves saved Atlassian v1
  connectors (`https://mcp.atlassian.com/v1/mcp` and `/v1/mcp/authv2`) to
  `https://mcp.atlassian.com/v2/mcp`, turns an untouched seeded Atlassian connector off
  by default, and discards cached v1 OAuth state. v2 is a separate OAuth
  resource whose credentials do not carry over, so the operator signs in again on the
  Connectors page.
- **Scoping & precedence**: normal chats resolve `Global default → Sidebar Group New
  session defaults → Chat + Connectors submenu` (toggles only, plus Manage connectors…).
  A group's **Default connectors** draw one row per configured connector — its logo, name,
  state and one switch, named `Default connector <name> for group` — where a switch follows
  the global default until changed, an override reads *Group override · global default:
  on/off*, a switch set back to the global default stores no override, and **Reset default
  connectors** clears them all. The dialog scrolls its whole card, so its rows and actions
  stay inside its card background.
  Bot chats never show Connectors in `+` and configure connector tools exclusively through
  **Bot → Tools**. A connector's tool call that fails for missing sign-in renders a
  non-model Sign-in card above the composer for that connector, with its sign-in action,
  so authorization URLs never enter model text; a connector that is merely signed out — a
  seeded one, or one enabled in a chat that never called it — draws no card, so an idle
  chat asks for no sign-in.
- **Web proof first**: `/connectors` and the composer Connectors menu have no native iOS
  screen yet, so `PAGE-049` is proven on the web and excluded on iOS until the iPhone app
  adds its own Connectors screen.

### New Session's model picker leaves autonomy to the form (2026-12-15)

The owner read the same Off, Plan-first and Full-auto choice twice on New Session, once in the form's switch and
again inside the model popover, and asked to see it once. This reverses the "Two controls, one value" bullet of
*New Session names its autonomy mode on the form* (2026-12-14) and the "on New Session" half of *Autonomy has three
modes* (2026-12-08); the rest of both decisions stands.

- **The form's switch is the only autonomy control on New Session.** The popover keeps Effort and Speed and draws no
  Autonomy group, so the mode is read and changed in one place, before the chip is opened, and the chip's name no
  longer appends it.
- **A session keeps its own choice.** The header chip of an open chat still carries Autonomy under Speed, where no
  switch exists to read it, and its name still ends with the mode.

### Agent and bot tree shows live work and aligned rows (2026-12-15)

The owner opened the Agent & Bot Tree on a busy bot and found every finished session the bot had ever started mixed
into what was running, the focused conversation's own branch buried among its siblings, and the cards drawn in
alternating centered and full-width rows with connectors that dangled past the last child or ran under a card far from
it. This revises the "Live Agent & Bot Tree" bullet of *Agent and bot activity visuals: Context Map, Trace Waterfall
and Live Tree* (2026-12-14); the rest of that decision stands.

- **The tree draws the focused conversation's own branch.** The Activity view's Tree and a bot panel's Work Tree walk
  up to the highest ancestor the focus came through (a bot or a parent session), keep only the child on the path down
  to the focus, and keep every subagent the focus started; the sibling sessions an ancestor created are left out. A
  bot's own chat is the exception it always was: focusing the bot lists every session it started under it.
- **Live work stays, finished branches fold.** Running, starting, reconnecting, waiting, failed, disconnected and a
  failed run stay drawn with the ancestors that hold them; every finished node folds behind one **Show N finished** /
  **Hide finished** toggle. Folding keeps the focused path even when it finished, and the counts and rollups (agents,
  trees, running/waiting/failed pills) show only what is drawn, with `N` being what the toggle would add.
- **The Dashboard hides the toggle while a filter or search is active**, drawing the whole filtered forest instead, so
  a match that already finished is never hidden behind a toggle the operator cannot see. Where folding finished trees
  leaves nothing drawn, the empty state says no live agents or bots are running and points at **Show finished**.
- **One aligned indented column.** Every card is the same width up to 560px and left-aligned in its node, with no
  alternating 320px/full-width cards and no wide org-chart row: the rail drops from the parent card's avatar center to
  each child's elbow at that card's left edge, and only a non-last sibling continues the rail to the next elbow, so
  nothing dangles past the last child or sits under a centered card.
- **Archived parents no longer promote their children as roots.** When archived sessions are excluded (the bot panel's
  Work Tree), a session whose parent chain reaches an archived session leaves the index with it instead of appearing as
  a new top-level tree; a parent id that is simply missing still leaves its child a root.

### New Session's autonomy switch carries its words as tooltips (2026-12-18)

The owner looked at New Session's chip row and found the autonomy switch ruined it: the sentence printed under it made
the row taller than its other picks, centered the picks against a two-line block and pushed the checkout pick onto a
line of its own. This revises the "Each mode says what it does, in one sentence" bullet of *New Session names its
autonomy mode on the form* (2026-12-14) for the form; what it says about the composer's Autonomy group stands.

- **The form's switch prints no sentence.** The two options sit in the pill the other picks keep, so the row is one
  line again and every control in it shares one height. Each option carries its own sentence as a `data-hui-tooltip`,
  on hover and focus.
- **The composer's Autonomy group keeps its printed line**, under the choices in the popover, which has the room for it.
- **On the phone's card the switch gives every option an even column** of the row it takes, drawn from the number of
  options it holds rather than a count written into the stylesheet.

### New Session's checkout pick says Worktree, and the names in that row give way (2026-12-18)

Stress-testing New Session's chip row with a 106-character path, a long group and a long branch showed the worktree
trigger reading *New worktree from feature/an-extremely-long-branch…* and pushing the row onto a second line. The
trigger now names the mode alone, and every name in the row is capped.

- **The worktree trigger reads `Worktree`.** The ref it branches from stays in the popover's **From** field and in the
  control's accessible name, `Checkout: Worktree from <ref>`, so a branch name never widens the pill. In Current
  checkout mode the trigger still names the branch it switches to, under the same cap.
- **Every name in the row ellipsises at its cap.** The worker's name and the checkout ref take the trigger label's
  10rem cap, the group's value keeps its own, and the directory field clips its path with an ellipsis, so a long
  worker, path, group or branch changes what a pick reads rather than where the picks sit.
### Bots manage their own routines and triggers, in any turn (2026-12-18)

The operator asked for a bot to be able to schedule work that runs a script, not only a prompt, and to add and change
its own routines and triggers wherever the idea comes from — the operator, its own routines, another bot's message, a
session's agent, a trigger's report — instead of only the turns that used to be allowed. This supersedes *Only the
operator adds or changes a trigger* of [Listeners are the only triggers](#listeners-are-the-only-triggers-2026-10-09)
and the origin guard of the *Guardrails* bullet of [Schedules are a CLI, and bots schedule their own routines](#schedules-are-a-cli-and-bots-schedule-their-own-routines-2026-10-07);
the rest of both stands. The contract is [docs/api.md#routines](docs/api.md#routines) and
[docs/api.md#triggers](docs/api.md#triggers).

- **A routine is a prompt or a script.** The `routines` tool takes `kind: "prompt" | "script"` and `script`: a prompt
  routine sends its prompt to the bot's chat as before, and a script routine runs its JavaScript in one codemode sandbox
  of its own with `tools.bash` in the chat's directory and `hui.prompt(text)`, Automation's own script task (an update
  sends the whole routine, its kind and body included, so nothing rewrites a script routine into a prompt task). A
  prompt or a script is at most Automation's 20,000 characters.
- **Any turn may add or change a routine.** The origin guard is gone from the tool: the operator's turn, a routine's,
  HUI's kickoff, another bot's (`[from @…]`), a session's agent's, a trigger's (`[trigger: …]`), a subagent's and an
  imported bot's first turn all add and change the routines of that bot's own chat. What keeps a bot from looping is
  unchanged: only its own chat's tasks, at most 20 active ones, one name each, once a minute at most, and a run limit.
- **Any turn may add or change a trigger.** The `triggers` tool takes `list`, `add`, `update`, `remove` and `rotate` — no
  `test`: a sample event skips the cooldown and the hourly cap, so in a trigger's own turn it could wake the bot without
  end, and `POST /__hui/bots/:id/triggers/:trigger/test` stays the operator's. It works on that bot's own triggers only,
  under the operator's own limits (20 a bot, one name each, an archived bot refused) and recorded with
  `createdBy: "bot"`. `list` prints each trigger's whole id so a later call can name it. `set_profile`, `write_soul` and
  `bot_admin` still refuse every turn but the operator's and HUI's kickoff: who the bot is stays the operator's to decide.
- **The trigger's secret stays out of the model.** A trigger's URL holds its only secret, and HUI keeps just its hash.
  For a bot whose chat runs on this machine, `add` and `rotate` — the bot's and the operator's alike — write
  `{ id, name, url }` for each trigger to `trigger-hooks.json` in the bot's own folder (mode 0600, the folder 0700): the
  tool's text names the file, never the URL or its token; a renaming `update` renames the entry, and a `remove` drops it.
  A trigger that existed before the file did has no entry until it is rotated. Mode 0600 is per user: every process as
  this user, a bot with the shell included, can read it — the file keeps the token out of the model's text, not out of a
  bot that can run commands, as tools are the boundary and not a sandbox. The file is read and written one operation at a
  time per bot, so two creates at once keep both entries. A bot on a worker keeps its home on
  that machine, which HUI has no channel to write files over, so nothing is written there and the URL comes back once in
  the tool's text (or the worker's error); the base a saved entry is built from is the address the gateway's state
  records for this process, or the loopback origin of the development or preview server the backend runs inside when
  it records none; a gateway that cannot name its own base knows only the hook's path and hands
  that over once, saying so, and a file it could not write hands the URL over once the same way. A bot's script routine
  reads the file with `tools.bash` and reports to the URL in it, which wakes the trigger.

### Factory lanes keep their conversations out of ordinary session lists, and a lane hands over its workers too (2026-12-20)

The operator asked for two corrections to the Software Factory preview: a lane's leader session, its worker
subagents and General Chief's conversation were drawing rows in the ordinary Agents session list, and nothing let the
operator take over a worker session on a lane. Both are corrections to
[Software Factory (Preview)](#software-factory-preview-is-an-autonomous-spec-to-pr-workspace-2026-12-15); the rest
of that decision stands.

- **The Factory's sessions are its own.** A lane leader's session record carries `factoryLane`, its worker subagents
  descend from it through `parentId`, and General Chief's conversation is the session record
  `POST /__hui/factory/chief` records. The session list's views carry `factoryLane` and `factoryChief`, and the
  browser's ordinary lists — the Agents sidebar, the session pickers and the command palette — draw no row for any of
  them, the way a bot's chat stays out. They stay session records, so the embedded Chief chat and a takeover still
  open them, and the conversation a takeover opens keeps its sidebar row while it is the one in front.
- **Take over a worker session.** `POST /__hui/factory/lanes/:id/takeover` takes an optional `sessionId` naming a
  worker session of the lane, and `GET /__hui/factory/lanes/:id/workers` lists the worker sessions the lane still has
  at work (its id, clipped title and live status only). The Task View's takeover bar offers *Take over session* for
  the leader's own conversation and one *Take over worker* per live worker; either pauses the lane and opens that
  conversation as an ordinary session.

Full contract: [docs/factory-spec.md](docs/factory-spec.md#the-lane-leader-and-takeover).

### A Factory card's answer does the GitHub step, so the lane stops asking for clicks (2026-12-20)

The operator answered four Software Factory cards whose recommended option was the approval to merge — `approve-merge`,
`merge-on-github` twice, `merged-on-github` — and none of them produced GitHub activity: each re-run of the lane's
shepherd found the pull request still a draft, asked the operator to click **Mark ready** and **Merge** on GitHub again,
and the lane never ended. The lane's answer is the operator's click. This is a correction to
[Software Factory (Preview)](#software-factory-preview-is-an-autonomous-spec-to-pr-workspace-2026-12-15); the rest of
that decision stands.

- **An option names the GitHub action it stands for.** A Decision Inbox option may carry `action: "mark-ready"` or
  `action: "merge"` (any other value is refused). Answering that option makes the gateway run the write on the lane's
  pull request — its newest `pr` artifact — through the operator's own GitHub CLI: `gh pr view` first, `gh pr ready` when
  it is still a draft, then `gh pr merge --squash --delete-branch` for a merge, then `gh pr view` again, where only
  `MERGED` counts as merged. The lane itself never runs either command, and a card never asks the operator to click on
  GitHub: the approving option's answer is the click.
- **The answer is recorded first, and reports what GitHub said.** The response carries `action` — which action ran on
  which pull request, whether GitHub took it, and the state it reports or the reason it refused — the Control Room's
  action banner says the pull request was marked ready, merged or why GitHub would not, and the lane keeps the outcome
  as a note. A refused write leaves the answer recorded and the lane carrying on; a merge that went through settles the
  lane at once through the guarded merged cleanup — no stage brief is sent, and the answer's `delivery` (`delivered:
  false`) and a lane note say whether the gateway closed the lane and removed its checkout or that it stayed open on
  its merged-cleanup card with the reason — while a pull request merged on GitHub still closes its lane when its
  shepherd watcher reports the merge.

Full contract: [docs/factory-spec.md](docs/factory-spec.md#what-the-gateway-enforces).

### What needs you on the rail (2026-12-21)

The operator could not tell when the Software Factory needed them — a task
finished or a card waited for an answer — and a small red dot on a bot or a
session was too easy to miss while doing something else. HUI now counts what
waits on the operator, on the rail and in notifications, built on the state the
gateway already computes: the shared status board, the live session statuses
and the Factory ledger. Nothing new owns a queue; the Dashboard board and the
Factory page keep owning their cards.

- **Each rail icon carries its own count.** Agents counts the non-bot sessions
  that wait on a question or hold an open ask (once per session; a Factory
  leader's own waiting question is one of them, as the board shows it); Bots
  counts the bots whose chat waits on the operator; Factory counts its open
  decisions plus its pending drafts while `labs.factory` is on. The Dashboard
  entry carries no rail count: that destination is being retired. A count is
  drawn only when it is above zero. The Bots rail
  shows its waiting-bot count in place of the unread dot; unread replies keep
  their row dot inside Bots and in the bot chat. The counts come from
  `GET /__hui/attention` and refresh on their own, from any page.
- **Each Factory item notifies once.** A decision raised, a pending draft, a lane
  completed and a lane failed each send one banner under Settings →
  Notifications' **Needs your input** switch, which now names Factory items too;
  `lane.escalated` rides the decision it raises and sends nothing of its own. A
  lane completed or failed pushes once but enters no count: the count holds open
  decisions and pending drafts only, and there is no seen mark.
- **A Factory link opens the item it names.** A decision banner opens
  `/factory?lane=<id>&decision=<id>` and selects and scrolls to that card; a
  draft banner opens `/factory?draft=<id>` and marks and scrolls to that pending
  draft row. The desktop app accepts those Factory paths (and a Dashboard ask
  link) and suppresses a banner for a lane the focused window already shows; Web
  Push never suppresses. A phone app link cannot carry a query with `&` — both
  phone shells split it — so a notification whose path has a query opens the
  gateway's own address on a phone instead, where the exact item survives.
- **The attention contract is the board's.** `GET /__hui/attention` answers the
  three counts and the newest needs-input event; see
  [docs/api.md](docs/api.md#get-__huiattention).

### A needs-you popover grows out of its destination (2026-12-22)

A rail badge is easy to miss while reading a chat, and a banner leaves the screen. While HUI is open, a new needs-input
item now opens an in-app popover that stays until the operator deals with it or clicks elsewhere. It is the same event
list the "Needs your input" switch notifies about: a Factory decision raised, a pending draft, a lane completed or a
lane failed, and a chat or bot starting to wait for input.

- **Its own switch.** Settings → Notifications carries **Show a popover**, on by default and saved like the other
  switches. It gates only the in-app popover; push, ntfy and desktop banners keep their switches. Turning it off
  silences popovers without touching the rail counts.
- **Out of the destination that needs you.** The card grows beside the rail icon of the destination the event belongs
  to — Agents for a waiting chat, Bots for a waiting bot, Factory for a Factory item — with a small pointer at that
  icon. On a narrow screen, where the rail lives in the closed drawer, it sits under the top bar instead. A newer event
  replaces the popover showing, even one from another destination.
- **Open goes to the item, Dismiss closes it.** The card shows the item's subtitle (`Needs your input`, `Finished` or
  `Run failed`), title and message, a **Dismiss** cross in its top-right corner and a primary **Open** button. Clicking
  **Open** (or the card's body) opens the exact item it names — the chat at `/sessions/<id>` (or `/bots/<bot>` for a
  bot), the decision card at `/factory?lane=<id>&decision=<id>`, the pending draft at `/factory?draft=<id>`, or the
  lane at `/factory?lane=<id>` — and dismisses it. A waiting chat's push/ntfy banner also opens the chat itself now,
  with no notification pointing at the Dashboard.
- **Dismissed stays dismissed.** **Dismiss**, clicking anywhere outside the popover, or pressing Escape, hides it for good: the
  browser remembers the event's rising number, so a reload does not bring it back and only a newer event opens a popover
  again. The rail counts still show whatever waits.
- **Quiet when the item is already in front.** An event whose own surface is open in front — that chat, that bot, that
  lane's page, or the Control Room for a pending draft — opens no popover; the rail count updates as usual. The gateway
  streams each needs-input event (`seq`, `section`, `title`, `subtitle`, `message`, `path`) as it is raised on
  `GET /__hui/attention/events`, only to browsers connected at that moment; nothing old is replayed, which is what
  keeps a dismissed popover away across reloads.

Full contract: [docs/api.md](docs/api.md#get-__huiattention).
